import {
  BridgeError,
  createFailure,
  createSuccess,
  ERROR_CODES,
  normalizeEvaluateParams,
} from '../../../protocol/src/index.js';
import { requestLifetimes } from './background-request-lifetime.js';

export type BridgeRequest = import('../../../protocol/src/types.js').BridgeRequest;
export type BridgeResponse = import('../../../protocol/src/types.js').BridgeResponse;

export type ResolvedTabTarget = {
  tabId: number;
  windowId: number;
  title: string;
  url: string;
};

export type PageEvaluateDependencies = {
  resolveRequestTarget: (
    request: BridgeRequest,
    options?: { requireScriptable?: boolean }
  ) => Promise<ResolvedTabTarget>;
  runWithDebugger: (
    tabId: number,
    operation: (debugTarget: chrome.debugger.Debuggee) => Promise<BridgeResponse>,
    options?: { timeoutMs?: number }
  ) => Promise<BridgeResponse>;
  /** Mark this evaluation's debugger session abandoned. Its lane fences the
   * target and detaches before the next request on the tab starts. */
  abandonDebuggerSession?: (debugTarget: chrome.debugger.Debuggee) => void;
  sendCommand: (
    target: chrome.debugger.Debuggee,
    method: string,
    params: {
      expression: string;
      returnByValue: boolean;
      awaitPromise: boolean;
      timeout: number;
      userGesture: boolean;
      generatePreview: boolean;
    }
  ) => Promise<unknown>;
};

/** Evaluate a JavaScript expression in the page's main context using the
Chrome DevTools Protocol, avoiding content-script CSP restrictions. */
export async function handlePageEvaluate(
  request: BridgeRequest,
  dependencies: PageEvaluateDependencies
): Promise<BridgeResponse> {
  const params = normalizeEvaluateParams(request.params);
  if (!params.expression) {
    return createFailure(request.id, ERROR_CODES.INVALID_REQUEST, 'expression is required.', null, {
      method: request.method,
    });
  }
  const target = await dependencies.resolveRequestTarget(request);
  const assertActive = requestLifetimes.guard(request.id);
  // Runtime.evaluate's own timeout stops synchronous execution only; a promise
  // that never settles would hold the tab's debugger lane forever. Bound the
  // whole command, and release it when the request is canceled.
  const laneTimeoutMs = params.timeoutMs + EVALUATE_GRACE_MS;
  let stopTracking = () => {};
  try {
    return await dependencies.runWithDebugger(
      target.tabId,
      async (debugTarget) => {
        assertActive();
        const command = dependencies.sendCommand(debugTarget, 'Runtime.evaluate', {
          expression: params.expression,
          returnByValue: params.returnByValue,
          awaitPromise: params.awaitPromise,
          timeout: params.timeoutMs,
          userGesture: true,
          generatePreview: false,
        });
        const canceled = new Promise<never>((_resolve, reject) => {
          stopTracking = requestLifetimes.track(request.id, () => {
            // Still inside this request's debugger turn: only its own target
            // is fenced, and the session is detached before the turn ends.
            dependencies.abandonDebuggerSession?.(debugTarget);
            reject(
              new BridgeError(
                ERROR_CODES.TIMEOUT,
                'page.evaluate was canceled before the page answered; the debugger session was released.',
                { stage: 'Runtime.evaluate', outcomeUncertain: true }
              )
            );
          });
        });
        command.catch(() => {});
        const result = await Promise.race([command, canceled]);
        return toEvaluateResponse(request, result);
      },
      { timeoutMs: laneTimeoutMs }
    );
  } finally {
    stopTracking();
  }
}

const TOP_LEVEL_AWAIT_HINT =
  'Expressions cannot use top-level await. Drop it and pass awaitPromise: true, or wrap the code in (async () => { ... })().';

/** Slack over the expression timeout for CDP round trips and serialization. */
const EVALUATE_GRACE_MS = 2_000;

function toEvaluateResponse(request: BridgeRequest, result: unknown): BridgeResponse {
  const cdpResult = result as {
    result?: { type?: string; value?: unknown; unserializableValue?: string };
    exceptionDetails?: { text?: string; exception?: { description?: string } };
  };
  if (cdpResult.exceptionDetails) {
    const errText =
      cdpResult.exceptionDetails.exception?.description ||
      cdpResult.exceptionDetails.text ||
      'Evaluation failed.';
    const hint = /^SyntaxError: await is only valid/u.test(errText) ? TOP_LEVEL_AWAIT_HINT : null;
    // A page exception is the expression's outcome, not a bridge fault.
    return createFailure(
      request.id,
      ERROR_CODES.EVALUATION_FAILED,
      errText.slice(0, 2000),
      { exception: errText.slice(0, 2000), ...(hint ? { hint } : {}) },
      { method: request.method }
    );
  }
  const type = cdpResult.result?.type ?? 'undefined';
  // JSON has no NaN, Infinity, -0 or BigInt. Chrome sends their source text
  // apart from `value`; null would be indistinguishable from a real null.
  const literal = cdpResult.result?.unserializableValue;
  return createSuccess(
    request.id,
    typeof literal === 'string'
      ? { value: literal, type, unserializable: true }
      : { value: cdpResult.result?.value ?? null, type },
    { method: request.method }
  );
}
