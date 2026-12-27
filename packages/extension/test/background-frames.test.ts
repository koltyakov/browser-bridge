import test from 'node:test';
import assert from 'node:assert/strict';

import { handleTabBoundRequest } from '../src/background-tab-bound.js';
import { notifyFrameWaits } from '../src/background-frame-wait.js';
import { enrichBridgeResponse } from '../src/background-action-log.js';
import { createFailure, createRequest, BridgeError } from '../../../protocol/src/index.js';
import { requestLifetimes } from '../src/background-request-lifetime.js';
import type { BridgeMethod, BridgeRequest } from '../../../protocol/src/types.js';

type FrameMessage = { frameId: number; method: string; params: Record<string, unknown> };

/**
 * Top frame (0) holds the page; frame 7 is a payment iframe with a "Pay now"
 * button and its own ref tag.
 */
function createDependencies(
  childHasMatch = true,
  read?: (frameId: number, method: string, params: Record<string, unknown>) => unknown
) {
  const sent: FrameMessage[] = [];
  const reply = (frameId: number, method: string, params: Record<string, unknown>) => {
    const overridden = read?.(frameId, method, params);
    if (overridden !== undefined) return overridden;
    const target = (params.target ?? {}) as Record<string, unknown>;
    if (method === 'dom.probe_target') {
      const wantsPay = target.text === 'Pay now' || target.selector === '#pay';
      return { found: frameId === 7 ? wantsPay && childHasMatch : !wantsPay };
    }
    if (method === 'dom.find_by_text') {
      const match = frameId === 7 && params.text === 'Pay now' && childHasMatch;
      return {
        found: match,
        nodes: match ? [{ elementRef: 'el_pay7_1', tag: 'button' }] : [],
        count: match ? 1 : 0,
        scanned: 5,
        truncated: false,
        truncationReason: null,
      };
    }
    if (method === 'dom.get_accessibility_tree') {
      return {
        source: 'dom',
        format: 'outline',
        outline:
          frameId === 7 ? '- button "Pay now" [el_pay7_1]' : '- heading "Checkout" [el_top0_1]',
        count: 1,
        scanned: 3,
        truncated: false,
      };
    }
    return { clicked: true, elementRef: 'el_pay7_1', frameSeen: frameId };
  };
  const dependencies = {
    contentScriptTimeoutMs: 1000,
    async resolveRequestTarget() {
      return { tabId: 5, windowId: 1, title: 'Checkout', url: 'https://shop.test/' };
    },
    async ensureContentScript() {},
    async handleScreenshot() {
      return {};
    },
    async handleNativeInput() {
      return {};
    },
    async sendTabMessage(_tabId: number, message: Record<string, unknown>) {
      sent.push({
        frameId: 0,
        method: String(message.method),
        params: message.params as Record<string, unknown>,
      });
      return reply(0, String(message.method), message.params as Record<string, unknown>);
    },
    toFailureResponse: (request: BridgeRequest, error: unknown) =>
      createFailure(request.id, 'INTERNAL_ERROR', String(error)),
    frames: {
      async listFrames() {
        return [
          { frameId: 0, tag: 'top0' },
          { frameId: 7, tag: 'pay7' },
        ];
      },
      async getFrameForRef(_tabId: number, elementRef: string) {
        return elementRef.startsWith('el_pay7_') ? 7 : 0;
      },
      async sendFrameMessage(_tabId: number, frameId: number, message: Record<string, unknown>) {
        sent.push({
          frameId,
          method: String(message.method),
          params: message.params as Record<string, unknown>,
        });
        return reply(frameId, String(message.method), message.params as Record<string, unknown>);
      },
    },
  };
  return { dependencies, sent };
}

function request(method: BridgeMethod, params: Record<string, unknown>) {
  return createRequest({ id: `frames-${method}-${Math.random()}`, method, params });
}

test('dialog interruption cancels a waiting content operation before it can dispatch later', async () => {
  const { dependencies } = createDependencies();
  const input = request('input.click', { target: { selector: '#save' }, observe: true });
  const finish = requestLifetimes.begin(input);
  let canceled = false;
  let release = () => {};
  let running: Promise<unknown> | undefined;
  let clicks = 0;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const untrack = requestLifetimes.track(input.id, () => {
    canceled = true;
  });
  dependencies.sendTabMessage = async () => {
    await waiting;
    if (canceled) throw new BridgeError('TIMEOUT', 'Content was canceled.');
    clicks += 1;
    return { clicked: true };
  };
  const guarded = {
    ...dependencies,
    runWithDialogGuard: async (_tab: number, operation: () => Promise<unknown>) => {
      running = operation().catch(() => {});
      await Promise.resolve();
      throw new BridgeError('DIALOG_BLOCKED', 'Dialog interrupted input.', { actionStarted: true });
    },
  };
  try {
    await assert.rejects(handleTabBoundRequest(input, guarded as never), (error: unknown) => {
      assert(error instanceof BridgeError);
      const details = error.details as {
        aftermath: { dispatch: string; observation: { status: string } };
        outcomeUncertain: boolean;
      };
      assert.equal(details.aftermath.dispatch, 'uncertain');
      assert.equal(details.aftermath.observation.status, 'interrupted');
      assert.equal(details.outcomeUncertain, true);
      return true;
    });
    assert.equal(canceled, true);
    release();
    await running;
    assert.equal(clicks, 0);
  } finally {
    release();
    untrack();
    finish();
  }
});

test('locator inputs not found in the top frame run in the iframe that has them', async () => {
  const { dependencies, sent } = createDependencies();
  const response = await handleTabBoundRequest(
    request('input.click', { target: { text: 'Pay now' } }),
    dependencies as never
  );
  assert.equal(response.ok, true);
  const click = sent.find((message) => message.method === 'input.click');
  assert.equal(click?.frameId, 7);
  if (response.ok) assert.equal((response.result as { frameId?: number }).frameId, 7);
});

test('element refs route to the frame that minted them', async () => {
  const { dependencies, sent } = createDependencies();
  await handleTabBoundRequest(
    request('input.click', { target: { elementRef: 'el_pay7_1' } }),
    dependencies as never
  );
  assert.deepEqual(
    sent.map((message) => [message.method, message.frameId]),
    [['input.click', 7]]
  );
});

test('cdp input is rejected for iframe targets instead of clicking wrong coordinates', async () => {
  const { dependencies } = createDependencies();
  await assert.rejects(
    handleTabBoundRequest(
      request('input.click', { target: { elementRef: 'el_pay7_1' }, executionMode: 'cdp' }),
      dependencies as never
    ),
    /does not support targets inside iframes/
  );
});

test('finders fan out to child frames when the top frame has no match', async () => {
  const { dependencies } = createDependencies();
  const response = await handleTabBoundRequest(
    request('dom.find_by_text', { text: 'Pay now' }),
    dependencies as never
  );
  assert.equal(response.ok, true);
  if (response.ok) {
    const result = response.result as { found: boolean; nodes: Array<Record<string, unknown>> };
    assert.equal(result.found, true);
    assert.deepEqual(result.nodes, [{ elementRef: 'el_pay7_1', tag: 'button', frameId: 7 }]);
  }
});

test('the DOM outline includes iframe sections', async () => {
  const { dependencies } = createDependencies();
  const outlineRequest = request('dom.get_accessibility_tree', { source: 'dom' });
  const response = await handleTabBoundRequest(outlineRequest, dependencies as never);
  assert.equal(response.ok, true);
  assert.equal(response.meta.debugger_backed, false);
  assert.equal(enrichBridgeResponse(outlineRequest, response).meta.debugger_backed, false);
  if (response.ok) {
    assert.equal(
      (response.result as { outline: string }).outline,
      '- heading "Checkout" [el_top0_1]\n- iframe [frame 7]\n  - button "Pay now" [el_pay7_1]'
    );
  }
});

test('finder shell matches do not hide iframe controls and share one result budget', async () => {
  for (const method of ['dom.find_by_text', 'dom.find_by_role'] as const) {
    for (const maxResults of [1, 2]) {
      const { dependencies } = createDependencies(true, (frameId, readMethod) =>
        readMethod === method
          ? {
              found: true,
              nodes: [{ elementRef: frameId === 0 ? 'el_top0_1' : 'el_pay7_1' }],
              count: 1,
              scanned: 5,
              truncated: false,
            }
          : undefined
      );
      const response = await handleTabBoundRequest(
        request(method, { text: 'Close', role: 'button', name: 'Close', maxResults }),
        dependencies as never
      );
      assert.equal(response.ok, true);
      const result = response.result as {
        nodes: Array<{ elementRef: string; frameId?: number }>;
        count: number;
        scanned: number;
        truncated: boolean;
      };
      assert.equal(result.count, maxResults);
      assert.equal(result.scanned, 10);
      assert.equal(result.truncated, maxResults === 1);
      assert.deepEqual(result.nodes[0], { elementRef: 'el_top0_1' });
      if (maxResults === 2)
        assert.deepEqual(result.nodes[1], { elementRef: 'el_pay7_1', frameId: 7 });
    }
  }
});

test('selector-scoped DOM outlines route to the owning child frame', async () => {
  const { dependencies, sent } = createDependencies();
  const response = await handleTabBoundRequest(
    request('dom.get_accessibility_tree', { source: 'dom', selector: '#pay' }),
    dependencies as never
  );
  assert.equal(response.ok, true);
  assert.deepEqual(
    sent
      .filter((entry) => entry.method === 'dom.get_accessibility_tree')
      .map((entry) => entry.frameId),
    [7]
  );
  assert.equal((response.result as { frameId: number }).frameId, 7);
});

test('explicit outline scopes never merge or inspect unrelated frames, including during search', async () => {
  for (const params of [
    { scope: 'auto' },
    { scope: 'document' },
    { scope: 'document', find: 'Pay now' },
  ]) {
    const { dependencies, sent } = createDependencies();
    dependencies.frames.listFrames = async () => {
      throw new Error('scoped read discovered unrelated frames');
    };
    const response = await handleTabBoundRequest(
      request('dom.get_accessibility_tree', { source: 'dom', ...params }),
      dependencies as never
    );
    assert.equal(response.ok, true);
    assert.deepEqual(
      sent.map((entry) => [entry.method, entry.frameId]),
      [['dom.get_accessibility_tree', 0]]
    );
    assert.doesNotMatch(JSON.stringify(response), /Pay now/);
  }
});

test('unscoped find reserves slots for child matches before top-frame context', async () => {
  for (const format of ['outline', 'tree']) {
    const { dependencies } = createDependencies(true, (frameId, method) => {
      if (method !== 'dom.get_accessibility_tree') return;
      const nodes =
        frameId === 0
          ? [
              { ref: 'el_top0_2', matched: false },
              { ref: 'el_top0_1', matched: true },
            ]
          : [{ ref: 'el_pay7_1', matched: true }];
      return {
        format,
        count: nodes.length,
        scanned: 4,
        truncated: false,
        scope: { requested: 'document', resolved: 'document', boundary: 'document', scanned: 0 },
        completeness: { complete: true, reasons: [] },
        search: { query: 'Pay', context: 1, matchCount: 1, returnedMatches: 1 },
        ...(format === 'tree'
          ? { nodes }
          : {
              outline: nodes
                .map((n) => `- button [${n.ref}]${n.matched ? ' [match]' : ''}`)
                .join('\n'),
            }),
      };
    });
    const response = await handleTabBoundRequest(
      request('dom.get_accessibility_tree', { source: 'dom', find: 'Pay', format, maxNodes: 2 }),
      dependencies
    );
    const result = response.result as Record<string, unknown>;
    assert.deepEqual(result.search, {
      query: 'Pay',
      context: 1,
      matchCount: 2,
      returnedMatches: 2,
    });
    assert.deepEqual(result.completeness, { complete: false, reasons: ['maxNodes'] });
    assert.match(JSON.stringify(result), /el_pay7_1/);
    assert.doesNotMatch(JSON.stringify(result), /el_top0_2/);
  }
});

test('a tab-wide search totals scope.scanned over answering frames only', async () => {
  const scanned: Record<number, number> = { 0: 3, 7: 5, 9: 11, 11: 13 };
  for (const format of ['outline', 'tree']) {
    const { dependencies } = createDependencies(true, (frameId, method) => {
      if (method !== 'dom.get_accessibility_tree') return;
      // Frame 11 predates outline search metadata and cannot join the merge.
      if (frameId === 11)
        return { format, count: 1, scanned: 2, truncated: false, outline: '- button [el_11_1]' };
      const node = { ref: `el_f${frameId}_1`, role: 'button', name: 'Pay', matched: true };
      return {
        format,
        count: 1,
        scanned: 20 + frameId,
        truncated: false,
        scope: {
          requested: 'document',
          resolved: 'document',
          boundary: 'document',
          scanned: scanned[frameId],
        },
        completeness: { complete: true, reasons: [] },
        search: { query: 'Pay', context: 0, matchCount: 1, returnedMatches: 1 },
        ...(format === 'tree'
          ? { nodes: [node] }
          : { outline: `- button "Pay" [${node.ref}] [match]` }),
      };
    });
    dependencies.frames.listFrames = async () =>
      [0, 7, 9, 11].map((frameId) => ({ frameId, tag: `f${frameId}` }));
    const response = await handleTabBoundRequest(
      request('dom.get_accessibility_tree', { source: 'dom', find: 'Pay', format, context: 0 }),
      dependencies
    );
    assert.equal(response.ok, true, JSON.stringify(response.error));
    const result = response.result as Record<string, unknown>;
    assert.deepEqual(result.scope, {
      requested: 'document',
      resolved: 'document',
      boundary: 'tab',
      scanned: 3 + 5 + 11,
    });
    assert.equal(result.scanned, 20 + 27 + 29, 'traversal totals stay separate from scope');
    assert.equal(result.frames, 2);
    assert.deepEqual(result.incompleteFrames, [11]);
    assert.deepEqual(result.completeness, { complete: false, reasons: ['frameUnavailable'] });
    assert.equal((result.search as { matchCount: number }).matchCount, 3);
  }
});

test('a selector overrides autoscope routing and pins search metadata to the owning frame', async () => {
  const { dependencies, sent } = createDependencies(true, (frameId, method) =>
    method === 'dom.get_accessibility_tree'
      ? {
          source: 'dom',
          format: 'outline',
          outline: '- button "Pay" [el_pay7_1] [match]',
          count: 1,
          scanned: 1,
          truncated: false,
          scope: {
            requested: 'auto',
            resolved: 'selector',
            boundary: 'document',
            selector: '#pay',
            scanned: 0,
          },
          search: { query: 'Pay', context: 0, matchCount: 1, returnedMatches: 1 },
          completeness: { complete: true, reasons: [] },
          seen: frameId,
        }
      : undefined
  );
  const response = await handleTabBoundRequest(
    request('dom.get_accessibility_tree', {
      source: 'dom',
      scope: 'auto',
      selector: '#pay',
      find: 'Pay',
      context: 0,
    }),
    dependencies as never
  );
  assert.equal(response.ok, true);
  const result = response.result as {
    scope: { frameId: number };
    frameId: number;
    completeness: { complete: boolean };
  };
  assert.equal(result.scope.frameId, 7);
  assert.equal(result.frameId, 7);
  assert.equal(result.completeness.complete, true);
  assert.deepEqual(
    sent
      .filter((entry) => entry.method === 'dom.get_accessibility_tree')
      .map((entry) => entry.frameId),
    [7]
  );
});

test('the timer fallback discovers a child when no frame-change hint arrives', async () => {
  const { dependencies, sent } = createDependencies(true, (frameId, method) =>
    method === 'dom.wait_for'
      ? { found: frameId === 7, elementRef: 'el_pay7_1', duration: 0 }
      : undefined
  );
  let discoveries = 0;
  dependencies.frames.listFrames = async (_tabId?: number, options?: { refresh?: boolean }) => {
    assert.equal(options?.refresh, true);
    discoveries += 1;
    return discoveries === 1
      ? [{ frameId: 0, tag: 'top0' }]
      : [
          { frameId: 0, tag: 'top0' },
          { frameId: 7, tag: 'pay7' },
        ];
  };
  const response = await handleTabBoundRequest(
    request('dom.wait_for', { selector: '#pay', state: 'visible', timeoutMs: 1000 }),
    dependencies as never
  );
  assert.equal(response.ok, true);
  const result = response.result as { found: boolean; frameId: number; duration: number };
  assert.equal(result.found, true);
  assert.equal(result.frameId, 7);
  assert(result.duration >= 90);
  assert.deepEqual(
    sent.filter((entry) => entry.method === 'dom.wait_for').map((entry) => entry.frameId),
    [0, 7]
  );
});

test('attachment during discovery coalesces into one fresh enumeration before the fallback', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  const { dependencies, sent } = createDependencies(true, (id) => ({ found: id === 7 }));
  let discoveries = 0;
  let release!: () => void;
  dependencies.frames.listFrames = async () => {
    if (++discoveries === 1) {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return [{ frameId: 0, tag: 'top' }];
    }
    return [
      { frameId: 0, tag: 'top' },
      { frameId: 7, tag: 'child' },
    ];
  };
  const result = handleTabBoundRequest(request('dom.wait_for', { selector: '#pay' }), dependencies);
  await flush();
  t.mock.timers.tick(0);
  await flush();
  notifyFrameWaits(5);
  notifyFrameWaits(5);
  t.mock.timers.tick(100);
  assert.equal(discoveries, 1);
  release();
  await flush();
  t.mock.timers.tick(50);
  await flush();
  assert.equal(discoveries, 2);
  assert.equal((await result).ok, true);
  assert.deepEqual(
    sent.map((m) => m.frameId),
    [0, 7]
  );
  notifyFrameWaits(5);
  t.mock.timers.tick(1000);
  assert.equal(discoveries, 2);
});

test('text waits select the matching frame rather than the first wildcard selector', async () => {
  const { dependencies, sent } = createDependencies(true, (frameId, method, params) => {
    assert.equal(method, 'dom.wait_for');
    assert.equal(params.text, 'Pay now');
    return { found: frameId === 7, elementRef: frameId === 7 ? 'el_pay7_1' : null, duration: 0 };
  });
  const response = await handleTabBoundRequest(
    request('dom.wait_for', { text: 'Pay now', timeoutMs: 1000 }),
    dependencies as never
  );
  assert.equal(response.ok, true);
  assert.equal((response.result as { frameId: number }).frameId, 7);
  assert.equal(sent.length, 2);
});

test('DOM waits report timeout with a single watcher per document', async () => {
  const { dependencies, sent } = createDependencies(false);
  const response = await handleTabBoundRequest(
    request('dom.wait_for', { selector: '#pay', timeoutMs: 100 }),
    dependencies as never
  );
  assert.equal(response.ok, true);
  const result = response.result as { found: boolean; duration: number };
  assert.equal(result.found, false);
  assert(result.duration >= 90);
  assert.deepEqual(
    sent.map(({ frameId, method }) => [frameId, method]),
    [
      [0, 'dom.wait_for'],
      [7, 'dom.wait_for'],
    ]
  );
});

test('a navigation hint replaces only the navigated watcher; stale matches cannot win', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  const { dependencies } = createDependencies();
  let discoveries = 0;
  const aborted: number[] = [];
  const pending = handleTabBoundRequest(
    request('dom.wait_for', { selector: '#pay', timeoutMs: 2000 }),
    {
      ...dependencies,
      frames: {
        ...dependencies.frames,
        listFrames: async () => [
          { frameId: 0, tag: 'top' },
          { frameId: 7, tag: ++discoveries === 1 ? 'old' : 'new' },
        ],
        sendFrameMessage: async (_tab, frame, _msg, _ms, signal) => {
          if (frame === 7 && discoveries > 1) return { found: true, elementRef: 'new' };
          return new Promise((resolve) =>
            signal?.addEventListener('abort', () => {
              aborted.push(frame);
              resolve({ found: true, elementRef: 'stale' });
            })
          );
        },
      },
    }
  );
  await flush();
  t.mock.timers.tick(0);
  await flush();
  notifyFrameWaits(99);
  t.mock.timers.tick(100);
  assert.equal(discoveries, 1, 'a hint from an unrelated tab must not wake this wait');
  notifyFrameWaits(5);
  t.mock.timers.tick(50);
  await flush();
  assert.equal(discoveries, 2);
  const response = await pending;
  assert.equal((response.result as { elementRef: string }).elementRef, 'new');
  assert.deepEqual(aborted, [7, 0]);
});

test('canceling the parent stops outstanding frame waits and ignores late discovery', async () => {
  const { dependencies } = createDependencies();
  const req = request('dom.wait_for', { selector: '#late', timeoutMs: 3000 });
  const release = requestLifetimes.begin(req);
  const started: number[] = [];
  const stopped: number[] = [];
  let publish!: (frames: Array<{ frameId: number; tag: string }>) => void;
  let discovering!: () => void;
  const ready = new Promise<void>((resolve) => {
    discovering = resolve;
  });
  try {
    const result = handleTabBoundRequest(req, {
      ...dependencies,
      frames: {
        ...dependencies.frames,
        sendFrameMessage: async (_tab, frame, _msg, _ms, signal) => {
          started.push(frame);
          return new Promise((resolve) =>
            signal?.addEventListener('abort', () => {
              stopped.push(frame);
              resolve({ found: false });
            })
          );
        },
        listFrames: () =>
          new Promise((resolve) => {
            publish = resolve;
            discovering();
          }),
      },
    });
    await ready;
    requestLifetimes.cancel(req.id);
    await assert.rejects(result, /canceled or expired/);
    publish([{ frameId: 7, tag: 'late' }]);
    await Promise.resolve();
    assert.deepEqual(started, [0]);
    assert.deepEqual(stopped, [0]);
  } finally {
    release();
  }
});

test('page text includes child frames without exceeding the combined text budget', async () => {
  const childText = 'Dashboard widgets '.repeat(10).trim();
  const { dependencies } = createDependencies(true, (frameId, method) =>
    method === 'page.get_text'
      ? {
          value: frameId === 0 ? 'Shell' : childText,
          length: frameId === 0 ? 5 : childText.length,
          omitted: 0,
          truncated: false,
        }
      : undefined
  );
  for (const textBudget of [100, 300]) {
    const response = await handleTabBoundRequest(
      request('page.get_text', { textBudget }),
      dependencies as never
    );
    assert.equal(response.ok, true);
    const result = response.result as {
      value: string;
      length: number;
      omitted: number;
      truncated: boolean;
    };
    const full = `Shell\n[frame 7]\n${childText}`;
    assert.equal(result.value, full.slice(0, textBudget));
    assert.equal(result.length, full.length);
    assert.equal(result.omitted, Math.max(0, full.length - textBudget));
    assert.equal(result.truncated, full.length > textBudget);
  }
});

test('unscoped DOM outlines share a node budget in both formats', async () => {
  for (const format of ['tree', 'outline']) {
    const { dependencies } = createDependencies(true, (frameId, method) => {
      if (method !== 'dom.get_accessibility_tree') return undefined;
      const nodes = Array.from({ length: 8 }, (_, index) => ({
        ref: `el_${frameId}_${index}`,
        role: 'button',
      }));
      return {
        format,
        source: 'dom',
        nodes,
        outline: nodes.map((node) => `- button [${node.ref}]`).join('\n'),
        count: 8,
        scanned: 10,
        truncated: false,
      };
    });
    const response = await handleTabBoundRequest(
      request('dom.get_accessibility_tree', { source: 'dom', format, maxNodes: 10 }),
      dependencies as never
    );
    const result = response.result as {
      nodes: unknown[];
      outline: string;
      count: number;
      truncated: boolean;
    };
    assert.equal(result.count, 10);
    assert.equal(result.truncated, true);
    if (format === 'tree') assert.equal(result.nodes.length, 10);
    else
      assert.equal(
        result.outline.split('\n').filter((line) => line.includes('- button')).length,
        10
      );
  }
});

test('failed child reads are reported as incomplete rather than silently complete', async () => {
  const { dependencies } = createDependencies(true, (frameId, method) =>
    frameId === 7 && method === 'dom.find_by_text' ? { error: { code: 'TIMEOUT' } } : undefined
  );
  const response = await handleTabBoundRequest(
    request('dom.find_by_text', { text: 'Pay now' }),
    dependencies as never
  );
  assert.equal(response.ok, true);
  const result = response.result as { truncated: boolean; incompleteFrames: number[] };
  assert.equal(result.truncated, true);
  assert.deepEqual(result.incompleteFrames, [7]);
});

test('only the first page of tab text looks for replaced frames; later pages report them', async () => {
  const { dependencies } = createDependencies(true, (frameId, method) =>
    method !== 'page.get_text'
      ? undefined
      : frameId === 7
        ? { error: { code: 'CONTENT_SCRIPT_UNAVAILABLE' } }
        : { value: '', length: 40, truncated: false }
  );
  const listed: unknown[] = [];
  const { listFrames } = dependencies.frames;
  Object.assign(dependencies.frames, {
    listFrames: (_tabId: number, options: unknown) => {
      listed.push(options);
      return listFrames();
    },
  });
  await handleTabBoundRequest(request('page.get_text', {}), dependencies as never);
  const later = await handleTabBoundRequest(
    request('page.get_text', { offset: 40 }),
    dependencies as never
  );
  assert.deepEqual(listed, [{}, { keepCached: true }]);
  assert.equal(later.ok, true);
  const result = later.result as { truncated: boolean; incompleteFrames: number[] };
  assert.equal(result.truncated, true);
  assert.deepEqual(result.incompleteFrames, [7]);
});
