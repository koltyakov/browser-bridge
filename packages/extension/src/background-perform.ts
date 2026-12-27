import {
  BridgeError,
  captureComparisonText,
  createFailure,
  createSuccess,
  ERROR_CODES,
  getUtf8ByteLength,
  MAX_PERFORM_RESULT_BYTES,
  MAX_PERFORM_CAPTURE_CHARS,
  normalizeInputPerformParams,
  normalizeWaitForLoadStateParams,
  serializeJsonPayload,
  storedCaptureText,
} from '../../../protocol/src/index.js';
import { requestLifetimes } from './background-request-lifetime.js';
import { armPerformOutcomes } from './background-outcomes.js';

export type BridgeRequest = import('../../../protocol/src/types.js').BridgeRequest;
export type BridgeResponse = import('../../../protocol/src/types.js').BridgeResponse;
export type ErrorCode = import('../../../protocol/src/types.js').ErrorCode;
export type NormalizedPerformStep = import('../../../protocol/src/types.js').NormalizedPerformStep;
export type PerformResult = import('../../../protocol/src/types.js').PerformResult;
export type PerformStepFailure = import('../../../protocol/src/types.js').PerformStepFailure;
export type PerformLastResult = import('../../../protocol/src/types.js').PerformLastResult;
type CaptureParams = import('../../../protocol/src/types.js').NormalizedPerformCaptureParams;

export type PerformDependencies = {
  captureAccess?: () => () => void;
  resolveRequestTarget: (request: BridgeRequest) => Promise<{ tabId: number }>;
  dispatch: (request: BridgeRequest) => Promise<BridgeResponse>;
  /** Current tab load status, used to settle navigation an action started. */
  getTabStatus?: (tabId: number) => Promise<string | undefined>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
} & Pick<import('./background-outcomes.js').OutcomeDependencies, 'armNetwork' | 'readNetwork'>;

/** Leave room for the failure, with progress, to reach the daemon before its
 * own timer answers the caller without it. */
const PERFORM_REPLY_MARGIN_MS = 500;

/** Step methods whose own timeoutMs is capped by the remaining sequence budget. */
const WAITING_STEP_METHODS = new Set(['dom.wait_for', 'page.wait_for_load_state']);

/** Steps that can start a navigation, such as a form submission. */
const ACTION_STEP_METHODS = new Set([
  'input.click',
  'input.press_key',
  'input.fill',
  'input.type',
  'input.select_option',
  'input.set_checked',
  'input.touch',
  'navigation.navigate',
]);

/** Read-only steps that would otherwise observe the document an action is
leaving. They are safe to repeat on the next document. */
/** Actions that commonly start a navigation (links, submit buttons, Enter). */
const NAVIGATING_STEP_METHODS = new Set(['input.click', 'input.press_key']);
/** Pause before re-reading tab status after such an action. */
const NAVIGATION_ARMING_MS = 120;

const READ_STEP_METHODS = new Set([
  'page.get_state',
  'page.get_text',
  'dom.query',
  'dom.get_text',
  'dom.wait_for',
  'dom.get_accessibility_tree',
]);

/** Failures after an action that mean the next document is not ready yet.
Reads retry on any of them. An action retries only when its target was not
found, which means it was never dispatched and cannot repeat an effect. */
const SETTLE_RETRY_CODES = new Set<string>([
  ERROR_CODES.ELEMENT_NOT_FOUND,
  ERROR_CODES.CONTENT_SCRIPT_UNAVAILABLE,
  ERROR_CODES.ELEMENT_STALE,
]);

/** How long a step after an action keeps waiting for its target. */
const SETTLE_WAIT_MS = 5_000;
const SETTLE_POLL_MS = 150;
const CAPTURE_POLL_MS = 100;

function captureReadParams(capture: CaptureParams) {
  return { target: capture.target, textBudget: MAX_PERFORM_CAPTURE_CHARS };
}

function completeCaptureText(response: BridgeResponse): string | null {
  const text = response.result as { value?: unknown; length?: number; truncated?: boolean } | null;
  return response.ok &&
    typeof text?.value === 'string' &&
    text.truncated === false &&
    text.length === text.value.length &&
    text.length <= MAX_PERFORM_CAPTURE_CHARS &&
    !response.meta?.budget_truncated
    ? text.value
    : null;
}

function captureCondition(
  capture: CaptureParams,
  steps: NormalizedPerformStep[],
  baseline: string | null
): (observed: string) => boolean {
  if (capture.until === 'changed') return (observed) => observed !== baseline;
  if (capture.until !== 'expected') return (observed) => observed !== '';
  const expected = new Set<string>();
  if (capture.equals !== undefined)
    expected.add(captureComparisonText(capture.equals, capture.match));
  for (const step of steps) {
    if (step.method === 'choose' && step.params.from === capture.as) {
      for (const key of Object.keys(step.params.cases))
        expected.add(captureComparisonText(key, capture.match));
    }
  }
  return (observed) => expected.has(observed);
}

async function waitForCapture(
  capture: CaptureParams,
  matches: (observed: string) => boolean,
  {
    deadline,
    now,
    sleep,
    read,
    settle,
    id,
  }: {
    deadline: number;
    now: () => number;
    sleep: (ms: number) => Promise<void>;
    read: (suffix: string) => Promise<BridgeResponse>;
    settle: () => Promise<void>;
    id: string;
  }
): Promise<BridgeResponse> {
  let observed: string | null = null;
  const timeout = () =>
    createFailure(
      id,
      ERROR_CODES.TIMEOUT,
      `Capture "${capture.as}" timed out waiting for ${capture.until}.`,
      { as: capture.as, until: capture.until, timeoutMs: capture.timeoutMs, observed }
    );
  let expired = false;
  async function poll() {
    await settle();
    for (let attempt = 0; !expired && now() < deadline; attempt++) {
      const response = await read(attempt ? `:poll${attempt}` : '');
      if (expired) break;
      if (response.ok) {
        const text = completeCaptureText(response);
        if (text === null) return response; // Caller reports RESULT_TRUNCATED.
        observed = captureComparisonText(text, capture.match);
        if (now() <= deadline && matches(observed)) return response;
      } else if (SETTLE_RETRY_CODES.has(response.error.code)) {
        observed = null;
      } else {
        if (response.error.code === ERROR_CODES.TIMEOUT && now() >= deadline) break;
        return response;
      }
      const remaining = deadline - now();
      if (remaining <= 0) break;
      await sleep(Math.min(CAPTURE_POLL_MS, remaining));
    }
    return timeout();
  }
  // A suspended content script can leave even a single read unanswered.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      poll(),
      new Promise<BridgeResponse>((resolve) => {
        timer = setTimeout(
          () => {
            expired = true;
            resolve(timeout());
          },
          Math.max(0, deadline - now())
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Sleep until the timer fires or the request ends. A canceled sequence must
 * not hold its request slot and its tab's turn for the rest of the delay.
 * Callers check access after waking, which stops an ended request. */
function sleepWhileActive(requestId: string, ms: number): Promise<void> {
  return new Promise((resolve) => {
    let untrack = () => {};
    const wake = () => {
      clearTimeout(timer);
      untrack();
      resolve();
    };
    const timer = setTimeout(wake, ms);
    untrack = requestLifetimes.track(requestId, wake);
  });
}

/** Run an input.perform sequence inside the extension so step timing does not
depend on agent round-trips. Steps run strictly in order against the tab
resolved once at the start. A step with atMs starts no earlier than that
offset from the sequence start (no drift across steps); a step with delayMs
starts that long after the previous step finished. */
export async function executeInputPerform(
  request: BridgeRequest,
  dependencies: PerformDependencies
): Promise<BridgeResponse> {
  const assertGrant = dependencies.captureAccess?.() ?? (() => {});
  const assertActive = requestLifetimes.guard(request.id);
  const assertAccess = () => {
    assertActive();
    assertGrant();
  };
  const params = normalizeInputPerformParams(request.params);
  const target = await dependencies.resolveRequestTarget(request);
  const now = dependencies.now ?? (() => performance.now());
  const sleep = dependencies.sleep ?? ((ms: number) => sleepWhileActive(request.id, ms));
  const startedAt = now();
  // Time spent queued behind other mutations on this tab is part of the
  // request deadline, so the sequence cannot keep its full timeoutMs.
  const requestDeadline = request.meta?.deadline_ms;
  const lifetimeMs =
    typeof requestDeadline === 'number' && Number.isFinite(requestDeadline)
      ? requestDeadline - Date.now() - PERFORM_REPLY_MARGIN_MS
      : Infinity;
  const budgetMs = Math.min(params.timeoutMs, lifetimeMs);
  const limitedByRequest = budgetMs < params.timeoutMs;
  const deadline = startedAt + budgetMs;
  const total = params.steps.length;

  const startedAtMs: number[] = [];

  const failures: PerformStepFailure[] = [];
  const captures = new Map<string, string>();
  const captureMatches = new Map<string, CaptureParams['match']>();
  let baseline: string | null = null;
  const capturedEvidence = () => (captures.size ? { captures: Object.fromEntries(captures) } : {});
  let previousMethod = '';

  let lastResult: PerformLastResult | undefined;
  let lastCompletedResult: PerformLastResult | undefined;

  const fail = (
    code: ErrorCode,
    message: string,
    failedStep: PerformStepFailure | null,
    details: Record<string, unknown> = {}
  ): BridgeResponse => {
    const response = createFailure(
      request.id,
      code,
      message,
      {
        completed: startedAtMs.length - (failedStep ? 1 : 0),
        total,
        elapsedMs: Math.round(now() - startedAt),
        startedAtMs,
        ...capturedEvidence(),
        ...(failedStep ? { failedStep } : {}),
        ...(failures.length ? { failures } : {}),
        ...(lastCompletedResult ? { lastResult: lastCompletedResult } : {}),
        ...details,
      },
      { method: request.method }
    );
    if (startedAtMs.length && response.error) {
      const alternativeMethod = response.error.recovery?.alternativeMethod;
      response.error.recovery = {
        retry: false,
        ...(alternativeMethod ? { alternativeMethod } : {}),
        hint: 'Sequence steps may already have changed the page. Inspect partial progress and current state; do not replay input.perform automatically.',
      };
    }
    return response;
  };

  if (budgetMs <= 0)
    return fail(
      ERROR_CODES.TIMEOUT,
      'The request deadline elapsed while this sequence was queued. No steps ran.',
      null,
      { dispatched: false }
    );

  const monitor = params.outcomes
    ? await armPerformOutcomes(
        request,
        target.tabId,
        params.outcomes,
        Math.max(0, deadline - now()),
        dependencies
      )
    : null;
  try {
    for (const [index, planned] of params.steps.entries()) {
      let step = planned;
      const timeout = () =>
        fail(
          ERROR_CODES.TIMEOUT,
          limitedByRequest
            ? `The request deadline left ${Math.round(budgetMs)}ms of sequence timeoutMs (${params.timeoutMs}) after queueing; it elapsed before step ${index} (${step.method}).`
            : `Sequence timeoutMs (${params.timeoutMs}) elapsed before step ${index} (${step.method}).`,
          null
        );
      const scheduledAt = step.atMs !== null ? startedAt + step.atMs : now() + step.delayMs;
      if (now() >= deadline || scheduledAt >= deadline) return timeout();
      const waitMs = scheduledAt - now();
      if (waitMs > 0) await sleep(waitMs);
      const stepStartedAt = now();
      // Timers can resume late after worker suspension or a busy event loop.
      if (stepStartedAt >= deadline) return timeout();
      try {
        assertAccess();
      } catch (error) {
        if (error instanceof BridgeError) return fail(error.code, error.message, null);
        throw error;
      }
      startedAtMs.push(Math.round(stepStartedAt - startedAt));

      const stopStep = (code: ErrorCode, message: string) =>
        fail(code, message, { index, method: planned.method, code, message });
      let caseKey: string | undefined;
      if (planned.method === 'choose') {
        const { from: name, cases } = planned.params;
        const observed = captures.get(name);
        const match = captureMatches.get(name);
        if (observed !== undefined && match) {
          const comparison = captureComparisonText(observed, match);
          caseKey = Object.keys(cases).find(
            (key) => captureComparisonText(key, match) === comparison
          );
        }
        if (caseKey === undefined) {
          return stopStep(
            ERROR_CODES.OUTCOME_NOT_MET,
            `No case matched capture "${name}" at step ${index}. No branch ran.`
          );
        }
        step = cases[caseKey];
      } else if (planned.method === 'capture') {
        step = {
          ...planned,
          method: 'dom.get_text',
          params: captureReadParams(planned.params),
        };
      }

      const waiting = planned.method === 'capture' && planned.params.until ? planned.params : null;
      const stepDeadline =
        waiting?.timeoutMs !== undefined
          ? Math.min(deadline, stepStartedAt + waiting.timeoutMs)
          : deadline;
      const dispatchStep = async (
        method: string,
        stepParams: Record<string, unknown>,
        suffix = ''
      ) => {
        try {
          assertAccess();
        } catch (error) {
          if (error instanceof BridgeError)
            return createFailure(request.id, error.code, error.message);
          throw error;
        }
        const startedMs = now();
        return dependencies.dispatch({
          id: `${request.id}#${index}${suffix}`,
          method: method as BridgeRequest['method'],
          tab_id: target.tabId,
          params: stepParams,
          meta: {
            ...request.meta,
            deadline_ms: Math.min(
              typeof request.meta?.deadline_ms === 'number' ? request.meta.deadline_ms : Infinity,
              Date.now() + Math.max(0, stepDeadline - startedMs)
            ),
          },
        });
      };
      const followsAction = ACTION_STEP_METHODS.has(previousMethod);
      // A read right after an action that started a navigation, such as a
      // submit click, must observe the next document rather than the old one.
      const settleNavigation = async (): Promise<boolean> => {
        if (!dependencies.getTabStatus) return false;
        let status = await dependencies.getTabStatus(target.tabId).catch(() => undefined);
        // A submit's navigation can start a few milliseconds after the click
        // returns, while the old document still reads complete. Look again.
        if (status !== 'loading' && NAVIGATING_STEP_METHODS.has(previousMethod)) {
          await sleep(Math.min(NAVIGATION_ARMING_MS, Math.max(0, stepDeadline - now())));
          status = await dependencies.getTabStatus(target.tabId).catch(() => undefined);
        }
        if (status !== 'loading' || now() >= stepDeadline) return false;
        await dispatchStep(
          'page.wait_for_load_state',
          { ...normalizeWaitForLoadStateParams({ timeoutMs: stepDeadline - now() }) },
          ':load'
        );
        return true;
      };
      const settleBeforeRead = async () => {
        if (followsAction && READ_STEP_METHODS.has(step.method)) await settleNavigation();
      };
      if (!waiting) await settleBeforeRead();

      const next = params.steps[index + 1];
      const runStep = async (suffix = '') => {
        if (next?.method === 'capture' && next.params.until === 'changed') {
          const before = await dispatchStep(
            'dom.get_text',
            captureReadParams(next.params),
            `${suffix}:baseline`
          );
          const text = completeCaptureText(before);
          baseline = text === null ? null : captureComparisonText(text, next.params.match);
          if (now() >= deadline)
            return createFailure(
              request.id,
              ERROR_CODES.TIMEOUT,
              'Sequence deadline elapsed during the capture baseline read.'
            );
        }
        return dispatchStep(step.method, capStepTimeout(step, deadline - now()), suffix);
      };

      let response = waiting
        ? await waitForCapture(waiting, captureCondition(waiting, params.steps, baseline), {
            deadline: stepDeadline,
            now,
            sleep,
            read: (suffix) => dispatchStep(step.method, step.params, suffix),
            settle: settleBeforeRead,
            id: request.id,
          })
        : await runStep();
      let failure = getStepFailure(response, waiting ? planned : step, index);
      if (!waiting && failure && followsAction && SETTLE_RETRY_CODES.has(failure.code)) {
        if (READ_STEP_METHODS.has(step.method)) {
          // Reads do not auto-wait for their target: poll briefly, settling
          // any navigation first.
          const settleUntil = Math.min(deadline, now() + SETTLE_WAIT_MS);
          let attempt = 0;
          while (failure && SETTLE_RETRY_CODES.has(failure.code) && now() < settleUntil) {
            if (!(await settleNavigation())) await sleep(SETTLE_POLL_MS);
            attempt += 1;
            response = await runStep(`:retry${attempt}`);
            failure = getStepFailure(response, step, index);
          }
        } else if (failure.code === ERROR_CODES.ELEMENT_NOT_FOUND && (await settleNavigation())) {
          // An action target already waited; retry once only on the document
          // the previous action navigated to. It was never dispatched.
          response = await runStep(':retry1');
          failure = getStepFailure(response, step, index);
        }
      }
      previousMethod = step.method;
      if (!failure) {
        if (planned.method === 'capture') {
          const text = completeCaptureText(response);
          if (text === null) {
            return stopStep(
              ERROR_CODES.RESULT_TRUNCATED,
              `Capture at step ${index} requires complete text of at most ${MAX_PERFORM_CAPTURE_CHARS} characters. Narrow its target.`
            );
          }
          const { as: name, match, equals } = planned.params;
          captures.set(name, storedCaptureText(text, match));
          captureMatches.set(name, match);
          if (
            equals !== undefined &&
            captureComparisonText(text, match) !== captureComparisonText(equals, match)
          ) {
            return stopStep(
              ERROR_CODES.OUTCOME_NOT_MET,
              `Capture "${name}" did not equal its expected text at step ${index}.`
            );
          }
          // returnLastResult refers to the named capture without repeating it.
          response = createSuccess(response.id, { as: name });
          step = planned;
        }
        if (params.returnLastResult) {
          const byteLength = getUtf8ByteLength(serializeJsonPayload(response.result));
          lastCompletedResult =
            byteLength <= MAX_PERFORM_RESULT_BYTES
              ? {
                  index,
                  method: step.method,
                  byteLength,
                  truncated: false,
                  result: response.result,
                }
              : {
                  index,
                  method: step.method,
                  byteLength,
                  truncated: true,
                  maxBytes: MAX_PERFORM_RESULT_BYTES,
                };
          if (caseKey !== undefined) lastCompletedResult.case = caseKey;
          if (index === total - 1) lastResult = lastCompletedResult;
        }
        continue;
      }
      if (
        !params.continueOnError ||
        failure.code === ERROR_CODES.DIALOG_BLOCKED ||
        failure.code === ERROR_CODES.REQUEST_CANCELED
      ) {
        return fail(
          failure.code as ErrorCode,
          // A waiting capture dispatches dom.get_text reads, but its failure
          // names the planned capture step, as failedStep does.
          `Step ${index} (${failure.method}) failed: ${failure.message}`,
          failure
        );
      }
      failures.push(failure);
    }

    const outcomes = monitor ? await monitor.complete() : undefined;
    try {
      assertAccess();
    } catch (error) {
      if (error instanceof BridgeError) {
        return fail(error.code, error.message, null, {
          ...(outcomes ? { verified: false, outcomes, outcomeUncertain: true } : {}),
        });
      }
      throw error;
    }
    if (outcomes?.some((outcome) => outcome.status !== 'matched')) {
      return fail(
        ERROR_CODES.OUTCOME_NOT_MET,
        'Sequence steps ran, but the expected outcomes were not all verified. Inspect evidence before another action.',
        null,
        {
          verified: false,
          outcomes,
          outcomeUncertain: outcomes.some(
            (outcome) => outcome.status === 'timeout' || outcome.status === 'interrupted'
          ),
        }
      );
    }

    // Verified outcomes already prove the result. Without them, a last step
    // that overran must not make the time limit look respected.
    if (!outcomes && now() > deadline)
      return fail(
        ERROR_CODES.TIMEOUT,
        `All steps ran, but the last one finished after the sequence's ${Math.round(budgetMs)}ms limit.`,
        null
      );

    const result: PerformResult = {
      performed: true,
      completed: startedAtMs.length,
      total,
      elapsedMs: Math.round(now() - startedAt),
      startedAtMs,
      failures,
      ...capturedEvidence(),
      ...(lastResult ? { lastResult } : {}),
      ...(outcomes ? { verified: true, outcomes } : {}),
    };
    return createSuccess(request.id, result, { method: request.method });
  } finally {
    monitor?.stop();
  }
}

/** Keep waiting steps inside the remaining sequence budget. */
function capStepTimeout(step: NormalizedPerformStep, remainingMs: number): Record<string, unknown> {
  if (!WAITING_STEP_METHODS.has(step.method)) return step.params;
  const own = Number(step.params.timeoutMs);
  const remaining = Math.max(100, Math.floor(remainingMs));
  return {
    ...step.params,
    timeoutMs: Number.isFinite(own) && own > 0 ? Math.min(own, remaining) : remaining,
  };
}

/** A step fails on an error response, or when dom.wait_for reports that its
condition never appeared: later steps usually depend on that condition. */
function getStepFailure(
  response: BridgeResponse,
  step: NormalizedPerformStep,
  index: number
): PerformStepFailure | null {
  if (!response.ok) {
    return {
      index,
      method: step.method,
      code: response.error.code,
      message: response.error.message,
      ...(response.error.details != null ? { details: response.error.details } : {}),
    };
  }
  const result =
    response.result && typeof response.result === 'object'
      ? (response.result as Record<string, unknown>)
      : null;
  if (step.method === 'dom.wait_for' && result?.found === false) {
    return {
      index,
      method: step.method,
      code: ERROR_CODES.TIMEOUT,
      message: `Condition not met within ${String(result.duration ?? step.params.timeoutMs)}ms.`,
    };
  }
  return null;
}
