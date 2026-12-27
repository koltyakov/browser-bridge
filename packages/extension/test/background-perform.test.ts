import test from 'node:test';
import assert from 'node:assert/strict';

import { executeInputPerform } from '../src/background-perform.js';
import {
  createFailure,
  createRequest,
  createSuccess,
  getUtf8ByteLength,
  MAX_PERFORM_RESULT_BYTES,
} from '../../../protocol/src/index.js';
import type { BridgeRequest, BridgeResponse, PerformResult } from '../../../protocol/src/types.js';
import { captureWindowGrant } from '../src/background-access.js';
import { requestLifetimes } from '../src/background-request-lifetime.js';
import type { EnabledWindowContainer } from '../src/background-access.js';

type StepHandler = (request: BridgeRequest, at: number) => BridgeResponse;

/**
 * Drive executeInputPerform with a virtual clock: sleeping advances time, and
 * each dispatched step costs `stepCostMs`.
 */
function createHarness(handler?: StepHandler, stepCostMs = 5) {
  let clock = 1_000;
  const dispatched: Array<{ request: BridgeRequest; at: number }> = [];
  const dependencies = {
    now: () => clock,
    sleep: async (ms: number) => {
      clock += ms;
    },
    resolveRequestTarget: async () => ({ tabId: 42 }),
    dispatch: async (request: BridgeRequest) => {
      const at = clock - 1_000;
      dispatched.push({ request, at });
      clock += stepCostMs;
      return handler
        ? handler(request, at)
        : createSuccess(request.id, { clicked: true }, { method: request.method });
    },
  };
  return { dependencies, dispatched };
}

function performRequest(params: Record<string, unknown>): BridgeRequest {
  return createRequest({ id: 'seq', method: 'input.perform', params });
}

const click = (selector: string) => ({
  method: 'input.click',
  params: { target: { selector } },
});

test('capture and choose route one declared action by complete text and retain intermediate evidence', async () => {
  const choose = {
    method: 'choose',
    from: 'status',
    cases: { Draft: click('#review'), Returned: click('#resubmit') },
  };
  const capture = { method: 'capture', selector: '#status', as: 'status' };
  for (const status of ['Draft', 'Returned', 'New', '__proto__', 'too long']) {
    const { dependencies, dispatched } = createHarness((request) =>
      createSuccess(
        request.id,
        request.method === 'dom.get_text'
          ? { value: status, length: status.length, truncated: status === 'too long' }
          : { clicked: true }
      )
    );
    const response = await executeInputPerform(
      performRequest({ steps: [capture, choose] }),
      dependencies
    );
    if (status === 'Draft' || status === 'Returned') {
      assert.equal(response.ok, true);
      assert.deepEqual((response.result as PerformResult).captures, { status });
      assert.equal(dispatched.length, 2);
      assert.equal(dispatched[1].request.method, 'input.click');
      assert.equal(
        (dispatched[1].request.params.target as { selector: string }).selector,
        status === 'Draft' ? '#review' : '#resubmit'
      );
    } else {
      assert.equal(response.ok, false);
      assert.equal(
        response.error.code,
        status === 'too long' ? 'RESULT_TRUNCATED' : 'OUTCOME_NOT_MET'
      );
      assert.equal(response.error.recovery?.retry, false);
      assert.equal(dispatched.length, 1);
    }
  }
});

test('capture assertion stops before later writes and reports observed values on failure', async () => {
  const { dependencies, dispatched } = createHarness((request) =>
    createSuccess(request.id, { value: 'Returned', length: 8, truncated: false })
  );
  const response = await executeInputPerform(
    performRequest({
      steps: [
        { method: 'capture', selector: '#state', as: 'state', equals: 'Draft' },
        click('#save'),
      ],
    }),
    dependencies
  );
  assert.equal(response.ok, false);
  assert.equal(response.error.code, 'OUTCOME_NOT_MET');
  assert.deepEqual((response.error.details as { captures: Record<string, string> }).captures, {
    state: 'Returned',
  });
  assert.equal(dispatched.length, 1);
});

const statusCapture = { method: 'capture', selector: '#status', as: 'status' };
const textResponse = (id: string, value: string) =>
  createSuccess(id, { value, length: value.length, truncated: false });

test('changed takes its baseline before select and waits for the asynchronous quote', async () => {
  for (const wait of [false, true]) {
    let selectedAt = Infinity;
    const { dependencies, dispatched } = createHarness((request, at) => {
      if (request.method === 'input.select_option') {
        selectedAt = at;
        return createSuccess(request.id, {});
      }
      return textResponse(request.id, at >= selectedAt + 180 ? '20 USD' : '10 USD');
    }, 0);
    const response = await executeInputPerform(
      performRequest({
        steps: [
          { method: 'select', selector: '#region', labels: ['East'] },
          {
            method: 'capture',
            selector: '#quote',
            as: 'quote',
            ...(wait ? { until: 'changed' } : {}),
          },
        ],
      }),
      dependencies
    );
    assert.equal(response.ok, true);
    assert.deepEqual((response.result as PerformResult).captures, {
      quote: wait ? '20 USD' : '10 USD',
    });
    assert.deepEqual(
      dispatched.map(({ request, at }) => [request.method, at]),
      wait
        ? [
            ['dom.get_text', 0],
            ['input.select_option', 0],
            ['dom.get_text', 0],
            ['dom.get_text', 100],
            ['dom.get_text', 200],
          ]
        : [
            ['input.select_option', 0],
            ['dom.get_text', 0],
          ]
    );
  }
});

test('changed treats an absent or truncated baseline as different from any complete value', async () => {
  for (const missing of [true, false]) {
    const { dependencies, dispatched } = createHarness((request) => {
      if (request.id.endsWith(':baseline'))
        return missing
          ? createFailure(request.id, 'ELEMENT_NOT_FOUND', 'Missing')
          : createSuccess(request.id, { value: 'a', length: 1000, truncated: true });
      return textResponse(request.id, '');
    });
    const response = await executeInputPerform(
      performRequest({ steps: [click('#refresh'), { ...statusCapture, until: 'changed' }] }),
      dependencies
    );
    assert.equal(response.ok, true);
    assert.deepEqual((response.result as PerformResult).captures, { status: '' });
    assert.equal(dispatched.length, 3);
  }
});

test('changed refreshes its baseline when the preceding action is dispatched on a new document', async () => {
  let quote = 'old page',
    readyAt = Infinity;
  const { dependencies, dispatched } = createHarness((request, at) => {
    if (request.id === 'seq#1') return createFailure(request.id, 'ELEMENT_NOT_FOUND', 'Navigating');
    if (request.method === 'page.wait_for_load_state') quote = 'new page';
    if (request.id === 'seq#1:retry1') readyAt = at + 220;
    return textResponse(request.id, at < readyAt ? quote : 'updated quote');
  }, 0);
  const response = await executeInputPerform(
    performRequest({
      steps: [click('#navigate'), click('#refresh'), { ...statusCapture, until: 'changed' }],
    }),
    { ...dependencies, getTabStatus: async () => (quote === 'old page' ? 'loading' : 'complete') }
  );
  assert.equal(response.ok, true);
  assert.deepEqual((response.result as PerformResult).captures, { status: 'updated quote' });
  assert.deepEqual(dispatched.map(({ request }) => request.id).slice(1, 6), [
    'seq#1:baseline',
    'seq#1',
    'seq#1:load',
    'seq#1:retry1:baseline',
    'seq#1:retry1',
  ]);
});

test('nonEmpty retries an absent, stale, or unavailable element, but stops on other failures or truncation', async () => {
  for (const code of [
    'ELEMENT_NOT_FOUND',
    'ELEMENT_STALE',
    'CONTENT_SCRIPT_UNAVAILABLE',
    'ACCESS_DENIED',
    'RESULT_TRUNCATED',
  ] as const) {
    const { dependencies, dispatched } = createHarness((request, at) => {
      if (at === 0)
        return code === 'RESULT_TRUNCATED'
          ? createSuccess(request.id, { value: 'a', length: 900, truncated: true })
          : createFailure(request.id, code, 'Read failed.');
      return textResponse(request.id, at === 100 ? '\t ' : 'Ready');
    }, 0);
    const response = await executeInputPerform(
      performRequest({ steps: [{ ...statusCapture, timeoutMs: 300 }] }),
      dependencies
    );
    if (code === 'ACCESS_DENIED' || code === 'RESULT_TRUNCATED') {
      assert.equal(response.error?.code, code);
      assert.equal(dispatched.length, 1);
    } else {
      assert.equal(response.ok, true);
      assert.deepEqual((response.result as PerformResult).captures, { status: 'Ready' });
      assert.deepEqual(
        dispatched.map(({ at }) => at),
        [0, 100, 200]
      );
    }
  }
});

test('a capture timeout retains earlier evidence and reports only the last comparison in failedStep', async () => {
  for (const observed of [null, 'LOADING']) {
    const { dependencies, dispatched } = createHarness((request) => {
      if (request.id === 'seq#0') return textResponse(request.id, 'Earlier');
      return observed === null
        ? createFailure(request.id, 'ELEMENT_NOT_FOUND', 'Missing')
        : textResponse(request.id, ' Loading\t');
    }, 0);
    const response = await executeInputPerform(
      performRequest({
        timeoutMs: 250,
        steps: [
          { ...statusCapture, as: 'prior' },
          {
            ...statusCapture,
            atMs: 100,
            until: 'expected',
            equals: 'Draft',
            match: 'caseInsensitive',
            timeoutMs: 240,
          },
          click('#never'),
        ],
      }),
      dependencies
    );
    assert.equal(response.ok, false);
    assert.equal(response.error.code, 'TIMEOUT');
    assert.match(response.error.message, /status.*expected/);
    // The message names the planned step, not the dom.get_text reads it dispatched.
    assert.match(response.error.message, /^Step 1 \(capture\) failed:/);
    assert.equal(response.error.recovery?.retry, false);
    const progress = response.error.details as {
      elapsedMs: number;
      captures: unknown;
      failedStep: { method: string; details: unknown };
    };
    assert.equal(progress.elapsedMs, 250);
    assert.deepEqual(progress.captures, { prior: 'Earlier' });
    assert.equal(progress.failedStep.method, 'capture');
    assert.deepEqual(progress.failedStep.details, {
      as: 'status',
      until: 'expected',
      timeoutMs: 240,
      observed,
    });
    assert.deepEqual(
      dispatched.map(({ at }) => at),
      [0, 100, 200]
    );
  }
});

test('expected waits past Loading and chooses by a later case with original spelling', async () => {
  const { dependencies, dispatched } = createHarness((request, at) =>
    textResponse(request.id, at < 150 ? 'Loading…' : 'DRAFT')
  );
  const response = await executeInputPerform(
    performRequest({
      returnLastResult: true,
      steps: [
        { ...statusCapture, until: 'expected', match: 'caseInsensitive' },
        { method: 'choose', from: 'status', cases: { Draft: click('#submit') } },
      ],
    }),
    dependencies
  );
  assert.equal(response.ok, true);
  assert.deepEqual((response.result as PerformResult).captures, { status: 'DRAFT' });
  assert.equal((response.result as PerformResult).lastResult?.case, 'Draft');
  assert.deepEqual(
    dispatched.map(({ request }) => request.method),
    ['dom.get_text', 'dom.get_text', 'dom.get_text', 'input.click']
  );
});

test('changed ignores equivalent text and checks equals only after a change', async () => {
  for (const changed of [false, true]) {
    const { dependencies, dispatched } = createHarness((request) => {
      if (request.id.endsWith(':baseline')) return textResponse(request.id, 'Draft\n review');
      return textResponse(request.id, changed ? 'Changed!' : 'DRAFT\tREVIEW');
    }, 0);
    const response = await executeInputPerform(
      performRequest({
        steps: [
          click('#refresh'),
          {
            ...statusCapture,
            until: 'changed',
            match: 'caseInsensitive',
            equals: 'Approved',
            timeoutMs: 150,
          },
          click('#never'),
        ],
      }),
      dependencies
    );
    assert.equal(response.ok, false);
    assert.equal(response.error.code, changed ? 'OUTCOME_NOT_MET' : 'TIMEOUT');
    const progress = response.error.details as {
      captures?: unknown;
      failedStep: { details?: { observed: unknown } };
    };
    if (changed) assert.deepEqual(progress.captures, { status: 'Changed!' });
    else {
      assert.equal(progress.captures, undefined);
      assert.equal(progress.failedStep.details?.observed, 'DRAFT REVIEW');
    }
    assert.equal(dispatched.filter(({ request }) => request.method === 'input.click').length, 1);
  }
});

test('an unanswered capture read cannot hold the sequence past its deadline', async () => {
  const { dependencies } = createHarness();
  let reads = 0;
  const response = await executeInputPerform(
    performRequest({ steps: [{ ...statusCapture, timeoutMs: 10 }, click('#never')] }),
    {
      ...dependencies,
      dispatch: async () => {
        reads++;
        return new Promise<BridgeResponse>(() => {});
      },
    }
  );
  assert.equal(response.ok, false);
  assert.equal(response.error.code, 'TIMEOUT');
  assert.match(response.error.message, /^Step 0 \(capture\) failed:/);
  assert.deepEqual(
    (response.error.details as { failedStep: { details: unknown } }).failedStep.details,
    { as: 'status', until: 'nonEmpty', timeoutMs: 10, observed: null }
  );
  assert.equal(reads, 1);
});

test('capture and choose apply the selected whitespace and case rules', async () => {
  for (const [match, raw, key, stored, chosen] of [
    ['normalized', 'Draft\n  review', 'Draft review', 'Draft review', true],
    ['normalized', 'DRAFT', 'Draft', 'DRAFT', false],
    ['caseInsensitive', 'STRAẞE', 'straẞe', 'STRAẞE', true],
    ['caseInsensitive', 'STRASSE\n\t ready', 'Straße\u00a0ready', 'STRASSE ready', true],
    ['exact', 'Draft\nreview', 'Draft review', 'Draft\nreview', false],
    ['exact', 'Draft\nreview', 'Draft\nreview', 'Draft\nreview', true],
  ] as const) {
    const { dependencies, dispatched } = createHarness((request) => textResponse(request.id, raw));
    const response = await executeInputPerform(
      performRequest({
        returnLastResult: true,
        steps: [
          { ...statusCapture, match, ...(chosen ? { equals: key } : {}) },
          { method: 'choose', from: 'status', cases: { [key]: click('#submit') } },
        ],
      }),
      dependencies
    );
    assert.equal(response.ok, chosen);
    if (response.ok) {
      assert.deepEqual((response.result as PerformResult).captures, { status: stored });
      assert.equal((response.result as PerformResult).lastResult?.case, key);
    } else {
      assert.equal(response.error.code, 'OUTCOME_NOT_MET');
      assert.deepEqual((response.error.details as { captures: unknown }).captures, {
        status: stored,
      });
    }
    assert.equal(dispatched.length, chosen ? 2 : 1);
  }
});

test('input.perform verifies only explicit postconditions, independently of input observation status', async () => {
  for (const outcome of ['none', 'matched', 'missing'] as const) {
    const { dependencies, dispatched } = createHarness((request) =>
      createSuccess(
        request.id,
        request.method === 'dom.wait_for'
          ? { found: outcome === 'matched' }
          : {
              clicked: true,
              postMutation: { verified: true, status: 'read-back' },
              aftermath: {
                dispatch: 'completed',
                observation: { status: 'failed', reason: 'finish_failed' },
                verification: 'not_requested',
              },
            }
      )
    );
    const response = await executeInputPerform(
      performRequest({
        steps: [click('#save')],
        ...(outcome === 'none'
          ? {}
          : { outcomes: [{ kind: 'dom', selector: '#saved', text: 'Saved' }] }),
      }),
      dependencies
    );
    assert.equal(dispatched.filter((entry) => entry.request.method === 'input.click').length, 1);
    if (outcome === 'missing') {
      assert.equal(response.ok, false);
      const details = response.error?.details as { verified: boolean };
      assert.equal(details.verified, false);
      assert.equal(response.error?.recovery?.retry, false);
    } else {
      assert.equal(response.ok, true);
      assert.equal(
        (response.result as PerformResult).verified,
        outcome === 'matched' ? true : undefined
      );
    }
  }
});

test('input.perform verifies DOM and URL conditions in the same call', async () => {
  const { dependencies, dispatched } = createHarness((request) =>
    createSuccess(
      request.id,
      request.method === 'dom.wait_for' ? { found: true, elementRef: 'el_done' } : {}
    )
  );
  const response = await executeInputPerform(
    performRequest({
      steps: [click('#save')],
      outcomes: [
        { kind: 'dom', selector: '[role="status"]', text: 'Saved' },
        { kind: 'url', url: '/done', urlMatch: 'contains' },
      ],
    }),
    dependencies
  );
  assert.equal(response.ok, true);
  const result = response.result as PerformResult;
  assert.equal(result.verified, true);
  assert.deepEqual(
    result.outcomes?.map((outcome) => outcome.status),
    ['matched', 'matched']
  );
  assert.deepEqual(
    dispatched.map((entry) => entry.request.method),
    ['input.click', 'dom.wait_for', 'page.wait_for_load_state']
  );
});

test('input.perform arms response capture before input and reports application failure without replay', async () => {
  let acted = false;
  let armed = false;
  const { dependencies, dispatched } = createHarness((request) => {
    assert.equal(armed, true);
    acted = true;
    return createSuccess(request.id, {});
  });
  const response = await executeInputPerform(
    performRequest({
      timeoutMs: 1000,
      steps: [click('#save')],
      outcomes: [{ kind: 'network', urlPattern: '/api/save', method: 'POST' }],
    }),
    {
      ...dependencies,
      armNetwork: async () => {
        armed = true;
      },
      readNetwork: async () => ({
        cursor: { epoch: 'document', nextSequence: acted ? 1 : 0, generation: 0 },
        dropped: 0,
        entries: acted
          ? [{ sequence: 0, method: 'POST', url: 'https://example.test/api/save', status: 503 }]
          : [],
      }),
    }
  );
  assert.equal(response.ok, false);
  assert.equal(response.error?.code, 'OUTCOME_NOT_MET');
  assert.equal(response.error?.recovery?.retry, false);
  assert.equal(dispatched.length, 1);
  const details = response.error?.details as {
    outcomeUncertain: boolean;
    outcomes: Array<{ status: string }>;
  };
  assert.equal(details.outcomeUncertain, false);
  assert.equal(details.outcomes[0].status, 'failed');
});

test('input.perform excludes old network responses and does not claim success after capture gaps', async () => {
  for (const gap of [false, true]) {
    let reads = 0;
    const { dependencies } = createHarness();
    const response = await executeInputPerform(
      performRequest({
        timeoutMs: 100,
        steps: [click('#save')],
        outcomes: [{ kind: 'network', urlPattern: '/api/save' }],
      }),
      {
        ...dependencies,
        armNetwork: async () => {},
        readNetwork: async () => ({
          cursor: {
            epoch: gap && reads++ > 0 ? 'new-document' : 'document',
            nextSequence: 1,
            generation: 0,
          },
          dropped: 0,
          entries: [{ sequence: 0, method: 'POST', url: '/api/save', status: 200 }],
        }),
      }
    );
    assert.equal(response.ok, false);
    const details = response.error?.details as {
      outcomeUncertain: boolean;
      outcomes: Array<{ status: string }>;
    };
    assert.equal(details.outcomeUncertain, true);
    assert.equal(details.outcomes[0].status, gap ? 'interrupted' : 'timeout');
  }
});

test('input.perform never starts input when required network evidence cannot be armed', async () => {
  const { dependencies, dispatched } = createHarness();
  await assert.rejects(
    executeInputPerform(
      performRequest({
        steps: [click('#save')],
        outcomes: [{ kind: 'network', urlPattern: '/api/save' }],
      }),
      dependencies
    ),
    /unavailable/
  );
  assert.equal(dispatched.length, 0);
});

test('unmet outcomes retain requested final action evidence without replay', async () => {
  const final = { clicked: true, effects: { changed: true, target: { expanded: false } } };
  const { dependencies, dispatched } = createHarness((request) =>
    createSuccess(request.id, request.method === 'dom.wait_for' ? { found: false } : final)
  );
  const response = await executeInputPerform(
    performRequest({
      returnLastResult: true,
      steps: [click('#accordion')],
      outcomes: [{ kind: 'dom', selector: '#accordion[aria-expanded="true"]', timeoutMs: 100 }],
    }),
    dependencies
  );
  assert.equal(response.ok, false);
  assert.equal(response.error?.code, 'OUTCOME_NOT_MET');
  const details = response.error?.details as { lastResult: { index: number; result: unknown } };
  assert.equal(details.lastResult.index, 0);
  assert.deepEqual(details.lastResult.result, final);
  assert.equal(dispatched.filter((entry) => entry.request.method === 'input.click').length, 1);
});

test('failed sequences retain bounded evidence of the last completed step only when requested', async () => {
  for (const returnLastResult of [false, true]) {
    for (const oversized of [false, true]) {
      const final = { text: oversized ? '界'.repeat(MAX_PERFORM_RESULT_BYTES) : 'Saved' };
      const { dependencies } = createHarness((request) =>
        request.id === 'seq#1'
          ? createFailure(request.id, 'ELEMENT_NOT_FOUND', 'Missing next control.')
          : createSuccess(request.id, final)
      );
      const response = await executeInputPerform(
        performRequest({ returnLastResult, steps: [click('#save'), click('#next')] }),
        dependencies
      );
      assert.equal(response.ok, false);
      const details = response.error?.details as {
        lastResult?: { index: number; truncated: boolean; result?: unknown };
      };
      assert.equal(Boolean(details.lastResult), returnLastResult);
      if (returnLastResult) {
        assert.equal(details.lastResult?.index, 0);
        assert.equal(details.lastResult?.truncated, oversized);
        assert.deepEqual(details.lastResult?.result, oversized ? undefined : final);
      }
    }
  }
});

test('input.perform schedules atMs steps from the sequence start without drift', async () => {
  const { dependencies, dispatched } = createHarness();
  const response = await executeInputPerform(
    performRequest({
      steps: [
        { ...click('[data-midi="60"]'), atMs: 0 },
        { ...click('[data-midi="62"]'), atMs: 400 },
        { ...click('[data-midi="64"]'), atMs: 800 },
      ],
    }),
    dependencies
  );

  assert.equal(response.ok, true);
  assert.deepEqual(
    dispatched.map((entry) => entry.at),
    [0, 400, 800]
  );
  assert.deepEqual(response.result, {
    performed: true,
    completed: 3,
    total: 3,
    elapsedMs: 805,
    startedAtMs: [0, 400, 800],
    failures: [],
  });
  assert.deepEqual(
    dispatched.map((entry) => [entry.request.id, entry.request.tab_id]),
    [
      ['seq#0', 42],
      ['seq#1', 42],
      ['seq#2', 42],
    ]
  );
});

test('input.perform delayMs waits after the previous step and applies the sequence executionMode', async () => {
  const { dependencies, dispatched } = createHarness();
  const response = await executeInputPerform(
    performRequest({
      executionMode: 'cdp',
      steps: [
        click('#a'),
        { ...click('#b'), delayMs: 100 },
        { method: 'input.focus', params: { target: { selector: '#c' } }, delayMs: 10 },
      ],
    }),
    dependencies
  );

  assert.equal(response.ok, true);
  assert.deepEqual(
    dispatched.map((entry) => entry.at),
    [0, 105, 120]
  );
  assert.equal(dispatched[0].request.params.executionMode, 'cdp');
  assert.equal(dispatched[2].request.params.executionMode, 'dom', 'focus has no CDP path');
});

test('input.perform stops at the first failed step and reports progress', async () => {
  const { dependencies, dispatched } = createHarness((request) =>
    request.id === 'seq#1'
      ? createFailure(request.id, 'ELEMENT_NOT_FOUND', 'Input target was not found.', {
          selector: '#missing',
        })
      : createSuccess(request.id, { clicked: true })
  );
  const response = await executeInputPerform(
    performRequest({ steps: [click('#a'), click('#missing'), click('#c')] }),
    dependencies
  );

  assert.equal(response.ok, false);
  assert.equal(dispatched.length, 2);
  assert.equal(response.error?.code, 'ELEMENT_NOT_FOUND');
  assert.match(response.error?.message ?? '', /^Step 1 \(input\.click\) failed:/);
  assert.deepEqual(response.error?.details, {
    completed: 1,
    total: 3,
    elapsedMs: 10,
    startedAtMs: [0, 5],
    failedStep: {
      index: 1,
      method: 'input.click',
      code: 'ELEMENT_NOT_FOUND',
      message: 'Input target was not found.',
      details: { selector: '#missing' },
    },
  });
});

test('input.perform continueOnError records failures, including unmet dom.wait_for conditions', async () => {
  const { dependencies, dispatched } = createHarness((request) =>
    request.method === 'dom.wait_for'
      ? createSuccess(request.id, { found: false, duration: 250 })
      : createSuccess(request.id, { clicked: true })
  );
  const response = await executeInputPerform(
    performRequest({
      continueOnError: true,
      timeoutMs: 1_000,
      steps: [
        { method: 'dom.wait_for', params: { selector: '.ready', timeoutMs: 5_000 } },
        click('#after'),
      ],
    }),
    dependencies
  );

  assert.equal(response.ok, true);
  assert.equal(dispatched.length, 2);
  assert.equal(dispatched[0].request.params.timeoutMs, 1_000, 'waits are capped by the budget');
  const result = response.result as { failures: Array<Record<string, unknown>> };
  assert.deepEqual(result.failures, [
    {
      index: 0,
      method: 'dom.wait_for',
      code: 'TIMEOUT',
      message: 'Condition not met within 250ms.',
    },
  ]);
});

for (const code of ['DIALOG_BLOCKED', 'REQUEST_CANCELED'] as const) {
  test(`input.perform stops on ${code} even with continueOnError`, async () => {
    const { dependencies, dispatched } = createHarness((request) =>
      createFailure(request.id, code, 'Interrupted', { outcomeUncertain: true })
    );
    const response = await executeInputPerform(
      performRequest({ continueOnError: true, steps: [click('#edit'), click('#save')] }),
      dependencies
    );
    assert.equal(response.ok, false);
    assert.equal(response.error?.code, code);
    assert.equal(response.error?.recovery?.retry, false);
    assert.equal(dispatched.length, 1);
  });
}

test('input.perform fails with TIMEOUT when a step is scheduled past the budget', async () => {
  const { dependencies, dispatched } = createHarness();
  const response = await executeInputPerform(
    performRequest({
      timeoutMs: 500,
      steps: [
        { ...click('#a'), atMs: 0 },
        { ...click('#b'), atMs: 500 },
      ],
    }),
    dependencies
  );

  assert.equal(response.ok, false);
  assert.equal(response.error?.code, 'TIMEOUT');
  assert.equal(dispatched.length, 1);
  assert.equal(response.error?.recovery?.retry, false);
  assert.match(response.error?.recovery?.hint ?? '', /do not replay/);
  assert.deepEqual(response.error?.details, {
    completed: 1,
    total: 2,
    elapsedMs: 5,
    startedAtMs: [0],
  });
});

test('input.perform does not dispatch an overdue atMs step after a slow action', async () => {
  const { dependencies, dispatched } = createHarness(undefined, 200);
  const response = await executeInputPerform(
    performRequest({
      timeoutMs: 100,
      steps: [
        { ...click('#first'), atMs: 0 },
        { ...click('#second'), atMs: 1 },
      ],
    }),
    dependencies
  );
  assert.equal(response.ok, false);
  assert.equal(response.error?.code, 'TIMEOUT');
  assert.equal(dispatched.length, 1);
  const details = response.error?.details as { completed?: number } | undefined;
  assert.equal(details?.completed, 1);
});

test('input.perform rechecks the deadline after a delayed timer wakes up', async () => {
  let clock = 0;
  let dispatches = 0;
  const response = await executeInputPerform(
    performRequest({ timeoutMs: 100, steps: [{ ...click('#late'), atMs: 50 }] }),
    {
      now: () => clock,
      sleep: async () => {
        clock = 200;
      },
      resolveRequestTarget: async () => ({ tabId: 42 }),
      dispatch: async (request) => {
        dispatches += 1;
        return createSuccess(request.id, {});
      },
    }
  );
  assert.equal(response.ok, false);
  assert.equal(response.error?.code, 'TIMEOUT');
  assert.equal(dispatches, 0);
});

test('input.perform does not continue under a replacement grant after a delay', async () => {
  const { dependencies, dispatched } = createHarness();
  const state: EnabledWindowContainer = {
    enabledWindow: { windowId: 5, enabledAt: 1, title: 'First grant' },
  };
  const response = await executeInputPerform(
    performRequest({ steps: [click('#first'), { ...click('#second'), delayMs: 10 }] }),
    {
      ...dependencies,
      captureAccess: () => captureWindowGrant(state),
      sleep: async (ms) => {
        await dependencies.sleep(ms);
        state.enabledWindow = { windowId: 5, enabledAt: 2, title: 'Replacement grant' };
      },
    }
  );
  assert.equal(response.ok, false);
  assert.equal(response.error?.code, 'ACCESS_DENIED');
  assert.equal(dispatched.length, 1);
});

test('input.perform retains progress when access changes during outcome verification', async () => {
  const state: EnabledWindowContainer = {
    enabledWindow: { windowId: 5, enabledAt: 1, title: 'First grant' },
  };
  const { dependencies, dispatched } = createHarness((request) => {
    if (request.method === 'dom.wait_for') {
      state.enabledWindow = null;
      return createSuccess(request.id, { found: true });
    }
    return createSuccess(request.id, { clicked: true });
  });
  const response = await executeInputPerform(
    performRequest({
      steps: [click('#save')],
      outcomes: [{ kind: 'dom', selector: '[role="status"]', text: 'Saved' }],
    }),
    { ...dependencies, captureAccess: () => captureWindowGrant(state) }
  );
  assert.equal(response.ok, false);
  assert.equal(response.error?.code, 'ACCESS_DENIED');
  assert.equal(response.error?.recovery?.retry, false);
  const details = response.error?.details as {
    completed: number;
    verified: boolean;
    outcomeUncertain: boolean;
    startedAtMs: number[];
    outcomes: Array<{ status: string }>;
  };
  assert.equal(details.completed, 1);
  assert.deepEqual(details.startedAtMs, [0]);
  assert.equal(details.verified, false);
  assert.equal(details.outcomeUncertain, true);
  assert.equal(details.outcomes[0].status, 'matched');
  assert.equal(dispatched.length, 2);
});

test('input.perform uses real timers by default', async () => {
  const { dependencies } = createHarness();
  const started = performance.now();
  const response = await executeInputPerform(
    performRequest({ steps: [click('#a'), { ...click('#b'), delayMs: 20 }] }),
    {
      resolveRequestTarget: dependencies.resolveRequestTarget,
      dispatch: async (request: BridgeRequest) => createSuccess(request.id, { clicked: true }),
    }
  );
  assert.equal(response.ok, true);
  assert.ok(performance.now() - started >= 15);
});

test('input.perform returns only the final read and preserves routing and request metadata', async () => {
  const finalResult = { text: 'Saved', truncated: false };
  const { dependencies, dispatched } = createHarness((request) =>
    createSuccess(request.id, request.method === 'dom.get_text' ? finalResult : { clicked: true })
  );
  const request = performRequest({
    returnLastResult: true,
    steps: [
      click('#save'),
      { method: 'dom.wait_for', params: { text: 'Saved' } },
      { method: 'dom.get_text', params: { target: { selector: '#status' }, textBudget: 200 } },
    ],
  });
  const response = await executeInputPerform(request, dependencies);
  assert.equal(response.ok, true);
  assert.deepEqual((response.result as PerformResult).lastResult, {
    index: 2,
    method: 'dom.get_text',
    byteLength: getUtf8ByteLength(JSON.stringify(finalResult)),
    truncated: false,
    result: finalResult,
  });
  for (const entry of dispatched) {
    assert.equal(entry.request.tab_id, 42);
    const { deadline_ms: deadline, ...meta } = entry.request.meta;
    assert.equal(typeof deadline, 'number');
    assert.deepEqual(meta, request.meta);
  }
});

test('input.perform can return final action effects without an extra read', async () => {
  const finalResult = {
    clicked: true,
    effects: { messages: [{ role: 'status', text: 'Saved' }] },
  };
  const { dependencies, dispatched } = createHarness((request) =>
    createSuccess(request.id, finalResult)
  );
  const response = await executeInputPerform(
    performRequest({
      returnLastResult: true,
      steps: [{ method: 'input.click', params: { target: { label: 'Save' }, observe: true } }],
    }),
    dependencies
  );
  const lastResult = (response.result as PerformResult).lastResult;
  assert.equal(lastResult?.truncated, false);
  if (lastResult && !lastResult.truncated) assert.deepEqual(lastResult.result, finalResult);
  assert.deepEqual(dispatched[0].request.params.observe, { settleMs: 500 });
});

test('input.perform bounds each step by the remaining sequence and parent deadline', async () => {
  const request = createRequest({
    id: 'step-deadline',
    method: 'input.perform',
    params: {
      timeoutMs: 5000,
      steps: [{ method: 'input.click' }],
    },
    meta: { deadline_ms: Date.now() + 2000 },
  });
  let stepDeadline = 0;
  await executeInputPerform(request, {
    resolveRequestTarget: async () => ({ tabId: 1 }),
    dispatch: async (step) => {
      stepDeadline = Number(step.meta.deadline_ms);
      return createSuccess(step.id, { clicked: true });
    },
  });
  // Steps end early enough for the sequence's own reply to reach the daemon.
  const parent = Number(request.meta.deadline_ms);
  assert(stepDeadline <= parent - 450, `${parent - stepDeadline}ms before the parent`);
  assert(stepDeadline > parent - 1000);
});

test('input.perform bounds final evidence by UTF-8 JSON bytes without replaying steps', async () => {
  // Multibyte text fits in the character limit, but exceeds the byte limit.
  const finalResult = { text: '界'.repeat(Math.floor(MAX_PERFORM_RESULT_BYTES / 2)) };
  const { dependencies, dispatched } = createHarness((request) =>
    createSuccess(request.id, finalResult)
  );
  const response = await executeInputPerform(
    performRequest({
      returnLastResult: true,
      steps: [click('#save'), { method: 'page.get_text', params: { textBudget: 20_000 } }],
    }),
    dependencies
  );
  assert.equal(response.ok, true);
  assert.equal(dispatched.length, 2);
  assert.deepEqual((response.result as PerformResult).lastResult, {
    index: 1,
    method: 'page.get_text',
    byteLength: getUtf8ByteLength(JSON.stringify(finalResult)),
    truncated: true,
    maxBytes: MAX_PERFORM_RESULT_BYTES,
  });
});

test('input.perform retains final evidence exactly at the byte limit', async () => {
  const finalResult = { text: 'x'.repeat(MAX_PERFORM_RESULT_BYTES - '{"text":""}'.length) };
  const { dependencies } = createHarness((request) => createSuccess(request.id, finalResult));
  const response = await executeInputPerform(
    performRequest({ returnLastResult: true, steps: [{ method: 'page.get_text' }] }),
    dependencies
  );
  const lastResult = (response.result as PerformResult).lastResult;
  assert.equal(lastResult?.truncated, false);
  assert.equal(lastResult?.byteLength, MAX_PERFORM_RESULT_BYTES);
});

test('input.perform never substitutes an earlier success for a failed final step', async () => {
  for (const continueOnError of [false, true]) {
    const { dependencies } = createHarness((request) =>
      request.id === 'seq#1'
        ? createFailure(request.id, 'ACCESS_DENIED', 'Read capability denied.')
        : createSuccess(request.id, { clicked: true })
    );
    const response = await executeInputPerform(
      performRequest({
        returnLastResult: true,
        continueOnError,
        steps: [click('#save'), { method: 'page.get_text' }],
      }),
      dependencies
    );
    assert.equal(response.ok, continueOnError);
    if (response.ok) {
      assert.equal((response.result as PerformResult).lastResult, undefined);
      assert.equal((response.result as PerformResult).failures[0].code, 'ACCESS_DENIED');
    } else {
      assert.equal(response.error.code, 'ACCESS_DENIED');
    }
  }
});

test('input.perform caps its sequence budget at the request deadline left after queueing', async () => {
  const { dependencies, dispatched } = createHarness();
  const response = await executeInputPerform(
    createRequest({
      id: 'seq-queued',
      method: 'input.perform',
      params: {
        timeoutMs: 30_000,
        steps: [click('#first'), { ...click('#second'), delayMs: 2_000 }],
      },
      meta: { deadline_ms: Date.now() + 1_500 },
    }),
    dependencies
  );
  assert.equal(response.ok, false);
  if (response.ok) return;
  assert.equal(response.error.code, 'TIMEOUT');
  assert.match(
    response.error.message,
    /request deadline left \d+ms of sequence timeoutMs \(30000\)/
  );
  assert.equal((response.error.details as { completed: number }).completed, 1);
  assert.deepEqual(
    dispatched.map((entry) => (entry.request.params.target as { selector?: string }).selector),
    ['#first']
  );
});

test('input.perform runs no steps when queueing consumed the request deadline', async () => {
  const { dependencies, dispatched } = createHarness();
  const response = await executeInputPerform(
    createRequest({
      id: 'seq-expired',
      method: 'input.perform',
      params: { steps: [click('#save')], outcomes: [{ kind: 'url', url: '/done' }] },
      meta: { deadline_ms: Date.now() + 100 },
    }),
    dependencies
  );
  assert.equal(response.ok, false);
  if (response.ok) return;
  assert.equal(response.error.code, 'TIMEOUT');
  assert.equal((response.error.details as { dispatched: boolean }).dispatched, false);
  assert.equal(dispatched.length, 0);
});

test('input.perform reads after an action wait for the next document', async () => {
  let status = 'complete';
  let missing = 2;
  const { dependencies, dispatched } = createHarness((request) => {
    if (request.method === 'input.click') status = 'loading';
    if (request.method === 'page.wait_for_load_state') status = 'complete';
    if (request.method === 'dom.get_text' && status === 'complete' && missing-- > 0) {
      return createFailure(request.id, 'ELEMENT_NOT_FOUND', 'No element matched.');
    }
    return createSuccess(request.id, { text: 'Welcome' });
  });
  const response = await executeInputPerform(
    performRequest({
      returnLastResult: true,
      steps: [
        click('#submit'),
        { method: 'dom.get_text', params: { target: { selector: '#flash' } } },
      ],
    }),
    { ...dependencies, getTabStatus: async () => status }
  );
  assert.equal(response.ok, true);
  const methods = dispatched.map((entry) => entry.request.method);
  assert.deepEqual(methods.slice(0, 2), ['input.click', 'page.wait_for_load_state']);
  assert.equal(methods.filter((method) => method === 'dom.get_text').length, 3);
  const lastResult = (response.result as PerformResult).lastResult;
  assert.deepEqual(lastResult && 'result' in lastResult ? lastResult.result : null, {
    text: 'Welcome',
  });
});

test('input.perform retries a missing action target only after a navigation', async () => {
  for (const navigates of [false, true]) {
    let status = 'complete';
    const { dependencies, dispatched } = createHarness((request) => {
      if (request.id === 'seq#0' && navigates) status = 'loading';
      if (request.method === 'page.wait_for_load_state') status = 'complete';
      return request.id === 'seq#1'
        ? createFailure(request.id, 'ELEMENT_NOT_FOUND', 'Input target was not found.')
        : createSuccess(request.id, { clicked: true });
    });
    const response = await executeInputPerform(
      performRequest({ steps: [click('#a'), click('#b')] }),
      { ...dependencies, getTabStatus: async () => status }
    );
    assert.equal(response.ok, navigates);
    assert.deepEqual(
      dispatched.map((entry) => entry.request.id),
      navigates ? ['seq#0', 'seq#1', 'seq#1:load', 'seq#1:retry1'] : ['seq#0', 'seq#1']
    );
  }
});

test('input.perform waits survive the document an action navigated away from', async () => {
  let unloaded = true;
  const { dependencies, dispatched } = createHarness((request) => {
    if (request.method === 'dom.wait_for' && unloaded) {
      unloaded = false;
      return createFailure(
        request.id,
        'CONTENT_SCRIPT_UNAVAILABLE',
        'The page navigated before the content script answered.',
        { reason: 'document_unloaded' }
      );
    }
    return createSuccess(request.id, request.method === 'dom.wait_for' ? { found: true } : {});
  });
  const response = await executeInputPerform(
    performRequest({
      steps: [click('#login'), { method: 'dom.wait_for', params: { text: 'Welcome' } }],
    }),
    dependencies
  );
  assert.equal(response.ok, true);
  assert.deepEqual(
    dispatched.map((entry) => entry.request.id),
    ['seq#0', 'seq#1', 'seq#1:retry1']
  );
});

test('input.perform never retries an action whose document unloaded mid-dispatch', async () => {
  let status = 'complete';
  const { dependencies, dispatched } = createHarness((request) => {
    if (request.id === 'seq#0') status = 'loading';
    return request.id === 'seq#1'
      ? createFailure(request.id, 'CONTENT_SCRIPT_UNAVAILABLE', 'The page navigated.', {
          reason: 'document_unloaded',
          outcomeUncertain: true,
        })
      : createSuccess(request.id, {});
  });
  const response = await executeInputPerform(
    performRequest({ steps: [click('#a'), click('#b')] }),
    { ...dependencies, getTabStatus: async () => status }
  );
  assert.equal(response.ok, false);
  assert.deepEqual(
    dispatched.map((entry) => entry.request.id),
    ['seq#0', 'seq#1']
  );
});

test('canceling a sequence ends a step delay instead of sleeping through it', async () => {
  const { dependencies, dispatched } = createHarness();
  const request = performRequest({ steps: [{ ...click('#later'), delayMs: 20_000 }] });
  const finish = requestLifetimes.begin(request);
  try {
    const startedAt = performance.now();
    const running = executeInputPerform(request, {
      resolveRequestTarget: dependencies.resolveRequestTarget,
      dispatch: dependencies.dispatch,
    });
    setTimeout(() => requestLifetimes.cancel(request.id), 20);
    await running.then(
      (response) => assert.equal(response.ok, false),
      (error) => assert.match(String(error), /canceled or expired/)
    );
    assert.ok(performance.now() - startedAt < 5_000);
    assert.equal(dispatched.length, 0);
  } finally {
    finish();
  }
});

test('a last step that overruns the sequence limit is not a success', async () => {
  const { dependencies } = createHarness(undefined, 600);
  const late = await executeInputPerform(
    performRequest({ steps: [click('#a'), click('#b')], timeoutMs: 1000, returnLastResult: true }),
    dependencies
  );
  assert.equal(late.ok, false);
  assert.equal(late.error?.code, 'TIMEOUT');
  assert.match(late.error?.message ?? '', /All steps ran, but the last one finished after/);
  const details = late.error?.details as Record<string, unknown>;
  assert.equal(details.completed, 2);
  assert.ok(details.lastResult, 'the evidence of the last step is kept');
  assert.equal(late.error?.recovery?.retry, false);
});
