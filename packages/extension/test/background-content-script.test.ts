import test from 'node:test';
import assert from 'node:assert/strict';

import { createRequest, ERROR_CODES } from '../../../protocol/src/index.js';
import {
  createContentScriptBridge,
  isDocumentUnloadedError,
} from '../src/background-content-script.js';
import { requestLifetimes } from '../src/background-request-lifetime.js';
import { createChromeFake } from '../../../tests/_helpers/chromeFake.ts';

for (const frameId of [0, 7]) {
  for (const succeeds of [false, true]) {
    test(`frame ${frameId} retains a timed-out mutation until its command ${succeeds ? 'resolves' : 'rejects'}`, async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const request = createRequest({
        id: `timeout-${frameId}-${succeeds}`,
        method: 'input.click',
        meta: { deadline_ms: Date.now() + 30_000 },
      });
      const finish = requestLifetimes.begin(request);
      let resolveCommand!: (value: unknown) => void;
      let rejectCommand!: (error: Error) => void;
      const command = new Promise((resolve, reject) => {
        resolveCommand = resolve;
        rejectCommand = reject;
      });
      const messages: Array<{ message: Record<string, unknown>; frameId: number }> = [];
      const chromeFake = createChromeFake({
        tabs: {
          sendMessage: async (
            _tabId: number,
            message: Record<string, unknown>,
            options: { frameId: number }
          ) => {
            messages.push({ message, frameId: options.frameId });
            return message.type === 'bridge.execute' ? command : {};
          },
        },
      });
      const bridge = createContentScriptBridge(chromeFake as unknown as typeof chrome, {
        contentScriptTimeoutMs: 100,
        isRestrictedAutomationUrl: () => false,
      });
      try {
        let settled = false;
        const response = bridge
          .sendFrameMessage(
            8,
            frameId,
            {
              type: 'bridge.execute',
              requestId: request.id,
              deadlineMs: request.meta.deadline_ms,
              method: request.method,
            },
            100
          )
          .finally(() => {
            settled = true;
          });
        const rejected = assert.rejects(response, { code: ERROR_CODES.TIMEOUT });
        await Promise.resolve();
        assert(Number(messages[0].message.deadlineMs) < Number(request.meta.deadline_ms));
        t.mock.timers.tick(100);
        await Promise.resolve();
        assert.equal(settled, false, 'timeout must not release the mutation turn');
        assert.deepEqual(messages[1], {
          message: { type: 'bridge.cancel', requestId: request.id },
          frameId,
        });
        requestLifetimes.cancel(request.id);
        assert.equal(messages.length, 2, 'cancellation is idempotent');
        if (succeeds) resolveCommand({ clicked: true });
        else rejectCommand(new Error('The frame was removed.'));
        await rejected;
        assert.equal(settled, true);
      } finally {
        resolveCommand({});
        finish();
      }
    });
  }
}

test('a timed-out mutation releases its turn after the grace period when the page never settles', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const request = createRequest({
    id: 'timeout-unsettled',
    method: 'input.click',
    meta: { deadline_ms: Date.now() + 30_000 },
  });
  const finish = requestLifetimes.begin(request);
  const chromeFake = createChromeFake({
    tabs: {
      sendMessage: async (_tabId: number, message: Record<string, unknown>) =>
        message.type === 'bridge.execute' ? new Promise(() => {}) : {},
    },
  });
  const bridge = createContentScriptBridge(chromeFake as unknown as typeof chrome, {
    contentScriptTimeoutMs: 100,
    unsettledCommandGraceMs: 1_000,
    isRestrictedAutomationUrl: () => false,
  });
  try {
    let settled = false;
    const response = bridge
      .sendTabMessage(
        8,
        { type: 'bridge.execute', requestId: request.id, method: request.method },
        100
      )
      .finally(() => {
        settled = true;
      });
    const rejected = assert.rejects(response, { code: ERROR_CODES.TIMEOUT });
    const flush = async () => {
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
    };
    await flush();
    t.mock.timers.tick(100);
    await flush();
    t.mock.timers.tick(999);
    await flush();
    assert.equal(settled, false, 'the turn is held during the grace period');
    t.mock.timers.tick(1);
    await rejected;
    assert.equal(settled, true);
  } finally {
    finish();
  }
});

test('read-only content timeouts cancel without waiting for renderer settlement', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let resolveCommand!: (value: unknown) => void;
  const command = new Promise((resolve) => {
    resolveCommand = resolve;
  });
  const messages: Array<Record<string, unknown>> = [];
  const chromeFake = createChromeFake({
    tabs: {
      sendMessage: async (_tabId: number, message: Record<string, unknown>) => {
        messages.push(message);
        return message.type === 'bridge.execute' ? command : {};
      },
    },
  });
  const bridge = createContentScriptBridge(chromeFake as unknown as typeof chrome, {
    contentScriptTimeoutMs: 100,
    isRestrictedAutomationUrl: () => false,
  });
  const response = bridge.sendTabMessage(8, { type: 'bridge.execute', method: 'dom.query' }, 100);
  const rejected = assert.rejects(response, { code: ERROR_CODES.TIMEOUT });
  await Promise.resolve();
  t.mock.timers.tick(100);
  await rejected;
  assert.equal(typeof messages[0].requestId, 'string');
  assert.equal(typeof messages[0].deadlineMs, 'number');
  assert.deepEqual(messages[1], {
    type: 'bridge.cancel',
    requestId: messages[0].requestId,
  });
  resolveCommand({});
});

test('already canceled content requests never dispatch or reinject', async () => {
  const request = createRequest({ id: 'canceled-before-send', method: 'input.click' });
  const finish = requestLifetimes.begin(request);
  const chromeFake = createChromeFake({
    tabs: { sendMessage: async () => assert.fail('must not dispatch') },
    scripting: { executeScript: async () => assert.fail('must not reinject') },
  });
  const bridge = createContentScriptBridge(chromeFake as unknown as typeof chrome, {
    contentScriptTimeoutMs: 100,
    isRestrictedAutomationUrl: () => false,
  });
  try {
    requestLifetimes.cancel(request.id);
    await assert.rejects(
      bridge.sendTabMessage(
        8,
        { type: 'bridge.execute', requestId: request.id, method: request.method },
        100
      ),
      { code: ERROR_CODES.TIMEOUT }
    );
  } finally {
    finish();
  }
});

function createHarness(failMain = false) {
  const injections: Array<Record<string, unknown>> = [];
  const recoveryOutcomes: Array<{ outcome: 'success' | 'failure'; group: string }> = [];
  const chromeObj = {
    tabs: {
      async sendMessage() {
        throw new Error('Could not establish connection. Receiving end does not exist.');
      },
      async query() {
        return [];
      },
    },
    scripting: {
      async executeScript(details: Record<string, unknown>) {
        injections.push(details);
        if (failMain && details.world === 'MAIN' && injections.length === 2) {
          throw new Error('MAIN injection failed');
        }
        return [];
      },
    },
  } as unknown as typeof chrome;
  return {
    injections,
    bridge: createContentScriptBridge(chromeObj, {
      contentScriptTimeoutMs: 1_000,
      isRestrictedAutomationUrl: () => false,
      recordReinjection: (outcome, group) => recoveryOutcomes.push({ outcome, group }),
    }),
    recoveryOutcomes,
  };
}

test('concurrent frame discovery shares enumeration and child injection per tab', async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reads = new Map<number, number>();
  const injections: unknown[] = [];
  const chromeFake = createChromeFake({
    scripting: {
      executeScript: async (details: {
        target: { tabId: number; frameIds?: number[] };
        files?: string[];
      }) => {
        const tabId = details.target.tabId;
        if (details.files) {
          injections.push(details.target);
          return [];
        }
        const count = (reads.get(tabId) ?? 0) + 1;
        reads.set(tabId, count);
        await pending;
        return [
          { frameId: 0, result: 'top0' },
          { frameId: 7, result: count === 1 ? null : 'pay7' },
        ];
      },
    },
  });
  const bridge = createContentScriptBridge(chromeFake as unknown as typeof chrome, {
    contentScriptTimeoutMs: 1_000,
    isRestrictedAutomationUrl: () => false,
  });
  const lookups = [
    ...Array.from({ length: 16 }, (_, index) => bridge.listFrames(8, { refresh: index % 2 === 0 })),
    bridge.listFrames(9),
  ];
  assert.deepEqual(
    [...reads],
    [
      [8, 1],
      [9, 1],
    ]
  );
  release();
  const results = await Promise.all(lookups);
  assert(results.every((frames) => frames[1].tag === 'pay7'));
  assert.deepEqual(
    [...reads],
    [
      [8, 2],
      [9, 2],
    ]
  );
  assert.deepEqual(injections, [
    { tabId: 8, frameIds: [7] },
    { tabId: 9, frameIds: [7] },
  ]);
  await Promise.all(Array.from({ length: 16 }, () => bridge.getFrameForRef(8, 'el_pay7_1')));
  assert.equal(reads.get(8), 2, 'ref routing reuses cached discovery');
  await Promise.all(Array.from({ length: 16 }, () => bridge.listFrames(8, { refresh: true })));
  assert.equal(reads.get(8), 3, 'explicit refresh shares one new enumeration');
});

test('frame discovery clears pending work after a failed enumeration', async () => {
  let attempts = 0;
  const chromeFake = createChromeFake({
    scripting: {
      executeScript: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('Frame removed');
        return [{ frameId: 0, result: 'new0' }];
      },
    },
  });
  const bridge = createContentScriptBridge(chromeFake as unknown as typeof chrome, {
    contentScriptTimeoutMs: 1_000,
    isRestrictedAutomationUrl: () => false,
  });
  const results = await Promise.all(Array.from({ length: 16 }, () => bridge.listFrames(8)));
  assert(results.every((frames) => frames[0].tag === null));
  assert.equal(attempts, 1);
  assert.deepEqual(await bridge.listFrames(8, { refresh: true }), [{ frameId: 0, tag: 'new0' }]);
  assert.equal(attempts, 2);
});

test('cleanup prevents old frame discovery from replacing or clearing a newer lookup', async () => {
  const releases: Array<(results: Array<{ frameId: number; result: string }>) => void> = [];
  const chromeFake = createChromeFake({
    scripting: {
      executeScript: () =>
        new Promise<Array<{ frameId: number; result: string }>>((resolve) => {
          releases.push(resolve);
        }),
    },
  });
  const bridge = createContentScriptBridge(chromeFake as unknown as typeof chrome, {
    contentScriptTimeoutMs: 1_000,
    isRestrictedAutomationUrl: () => false,
  });
  const old = bridge.listFrames(8);
  bridge.clearCleanupFrames(8);
  const current = bridge.listFrames(8);
  releases[0]([{ frameId: 0, result: 'old0' }]);
  await old;
  const joined = bridge.listFrames(8);
  assert.equal(releases.length, 2, 'old completion must not clear newer pending work');
  releases[1]([{ frameId: 0, result: 'new0' }]);
  assert.deepEqual(await joined, [{ frameId: 0, tag: 'new0' }]);
  await current;
  assert.deepEqual(await bridge.listFrames(8), [{ frameId: 0, tag: 'new0' }]);
  bridge.clearCleanupFrames(8);
  const invalidated = bridge.listFrames(8);
  bridge.clearCleanupFrames(8);
  releases[2]([{ frameId: 0, result: 'old1' }]);
  await invalidated;
  const fresh = bridge.listFrames(8);
  assert.equal(releases.length, 4, 'invalidated discovery must not repopulate the cache');
  releases[3]([{ frameId: 0, result: 'new1' }]);
  await fresh;
});

test('general content-script injection does not install navigation listeners or MAIN hooks', async () => {
  const { bridge, injections } = createHarness();

  await bridge.ensureContentScript(8);

  assert.equal(injections.length, 1);
  assert.deepEqual(injections[0].target, { tabId: 8 });
  assert.equal(injections[0].world, undefined);
  assert.ok(Array.isArray(injections[0].files));
  assert.deepEqual(injections[0].files, [
    'src/content-script-helpers.js',
    'src/content-dom-baseline.js',
    'src/content-element-registry.js',
    'src/content-dom-query.js',
    'src/content-input.js',
    'src/content-patch.js',
    'src/content-script.js',
  ]);
  assert.equal(injections[0].func, undefined);
});

test('concurrent content-script checks share one ping per tab without caching readiness', async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pings: number[] = [];
  const chromeFake = createChromeFake({
    tabs: {
      sendMessage: async (tabId: number) => {
        pings.push(tabId);
        await pending;
        return { ok: true };
      },
    },
    scripting: { executeScript: async () => assert.fail('ready tabs must not reinject') },
  });
  const bridge = createContentScriptBridge(chromeFake as unknown as typeof chrome, {
    contentScriptTimeoutMs: 1_000,
    isRestrictedAutomationUrl: () => false,
  });
  const checks = [
    ...Array.from({ length: 16 }, () => bridge.ensureContentScript(8)),
    bridge.ensureContentScript(9),
  ];
  try {
    await Promise.resolve();
    assert.deepEqual(pings, [8, 9]);
  } finally {
    release();
    await Promise.all(checks);
  }
  await bridge.ensureContentScript(8);
  assert.deepEqual(pings, [8, 9, 8], 'later requests recheck the current document');
});

for (const fails of [false, true]) {
  test(`concurrent content-script checks share injection ${fails ? 'failure' : 'success'} and clear pending work`, async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    let injections = 0;
    const outcomes: string[] = [];
    const chromeFake = createChromeFake({
      tabs: {
        sendMessage: async () => {
          throw new Error('Could not establish connection. Receiving end does not exist.');
        },
      },
      scripting: {
        executeScript: async () => {
          injections += 1;
          await pending;
          if (fails) throw new Error('Injection failed');
          return [];
        },
      },
    });
    const bridge = createContentScriptBridge(chromeFake as unknown as typeof chrome, {
      contentScriptTimeoutMs: 1_000,
      isRestrictedAutomationUrl: () => false,
      recordReinjection: (outcome) => outcomes.push(outcome),
    });
    const checks = Promise.allSettled(
      Array.from({ length: 16 }, () => bridge.ensureContentScript(8))
    );
    release();
    const results = await checks;
    assert.equal(injections, 1);
    assert.deepEqual(outcomes, [fails ? 'failure' : 'success']);
    assert(results.every((result) => result.status === (fails ? 'rejected' : 'fulfilled')));
    if (fails) await assert.rejects(bridge.ensureContentScript(8), /Injection failed/);
    else await bridge.ensureContentScript(8);
    assert.equal(injections, 2, 'settled setup must not suppress later injections');
  });
}

test('preflight and missing-receiver recovery share injection but not command results', async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const injecting = new Promise<void>((resolve) => {
    started = resolve;
  });
  let ready = false;
  let injections = 0;
  const attempts = new Map<string, number>();
  const chromeFake = createChromeFake({
    tabs: {
      sendMessage: async (_tabId: number, message: Record<string, unknown>) => {
        if (message.type === 'bridge.execute') {
          const id = String(message.requestId);
          attempts.set(id, (attempts.get(id) ?? 0) + 1);
        }
        if (!ready)
          throw new Error('Could not establish connection. Receiving end does not exist.');
        return message.method;
      },
    },
    scripting: {
      executeScript: async () => {
        injections += 1;
        started();
        await pending;
        ready = true;
        return [];
      },
    },
  });
  const bridge = createContentScriptBridge(chromeFake as unknown as typeof chrome, {
    contentScriptTimeoutMs: 1_000,
    isRestrictedAutomationUrl: () => false,
  });
  const check = bridge.ensureContentScript(8);
  await injecting;
  const commands = ['page.get_state', 'page.get_text'].map((method) =>
    bridge.sendTabMessage(8, { type: 'bridge.execute', requestId: method, method }, 1_000)
  );
  try {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    assert.equal(injections, 1);
  } finally {
    release();
    await check;
    assert.deepEqual(await Promise.all(commands), ['page.get_state', 'page.get_text']);
  }
  assert.deepEqual(
    [...attempts],
    [
      ['page.get_state', 2],
      ['page.get_text', 2],
    ]
  );
});

test('restricted content-script injection returns a typed non-retryable error', async () => {
  const recoveryOutcomes: Array<{ outcome: 'success' | 'failure'; group: string }> = [];
  const chromeObj = {
    tabs: {
      async sendMessage() {
        throw new Error('Could not establish connection. Receiving end does not exist.');
      },
      async query() {
        return [];
      },
    },
    scripting: {
      async executeScript() {
        throw new Error('Cannot access contents of url "chrome://settings".');
      },
    },
  } as unknown as typeof chrome;
  const bridge = createContentScriptBridge(chromeObj, {
    contentScriptTimeoutMs: 1_000,
    isRestrictedAutomationUrl: () => false,
    recordReinjection: (outcome, group) => recoveryOutcomes.push({ outcome, group }),
  });

  await assert.rejects(
    () => bridge.ensureContentScript(8),
    (error: { code?: string }) => error.code === ERROR_CODES.CONTENT_SCRIPT_UNAVAILABLE
  );
  assert.deepEqual(recoveryOutcomes, [{ outcome: 'failure', group: '8' }]);
});

test('missing content-script recovery records injection separately from replay', async () => {
  const { bridge, recoveryOutcomes } = createHarness();
  await assert.rejects(
    bridge.sendTabMessage(8, { type: 'bridge.execute' }, 100),
    /Receiving end does not exist/u
  );
  assert.deepEqual(recoveryOutcomes, [{ outcome: 'success', group: '8' }]);
});

test('URL wait signal instrumentation installs and uninstalls both worlds on demand', async () => {
  const { bridge, injections } = createHarness();

  await bridge.installNavigationSignals(7, 'channel-1');
  await bridge.uninstallNavigationSignals(7, 'channel-1');

  assert.equal(injections.length, 4);
  assert.deepEqual(
    injections.map((call) => ({ target: call.target, world: call.world, args: call.args })),
    [
      { target: { tabId: 7 }, world: undefined, args: ['channel-1'] },
      { target: { tabId: 7 }, world: 'MAIN', args: ['channel-1'] },
      { target: { tabId: 7 }, world: 'MAIN', args: ['channel-1'] },
      { target: { tabId: 7 }, world: undefined, args: ['channel-1'] },
    ]
  );
});

test('failed MAIN-world installation rolls back the isolated half', async () => {
  const { bridge, injections } = createHarness(true);

  await assert.rejects(bridge.installNavigationSignals(9, 'channel-2'), /MAIN injection failed/);

  assert.equal(injections.length, 4);
  assert.deepEqual(
    injections.slice(2).map((call) => call.world),
    ['MAIN', undefined]
  );
});

test('late tabs receive independent signal channels only when their waits request them', async () => {
  const { bridge, injections } = createHarness();

  await bridge.installNavigationSignals(10, 'late-10');
  await bridge.installNavigationSignals(11, 'late-11');

  assert.deepEqual(
    injections.map((call) => ({
      tabId: (call.target as { tabId: number }).tabId,
      args: call.args,
    })),
    [
      { tabId: 10, args: ['late-10'] },
      { tabId: 10, args: ['late-10'] },
      { tabId: 11, args: ['late-11'] },
      { tabId: 11, args: ['late-11'] },
    ]
  );
});

test('navigation invalidates a cached frame list so new child frames are probed', async () => {
  let document = 'old';
  let reads = 0;
  const chromeFake = createChromeFake({
    scripting: {
      executeScript: async (details: { files?: string[] }) => {
        if (details.files) return [];
        reads += 1;
        return [
          { frameId: 0, result: `${document}0` },
          { frameId: document === 'old' ? 3 : 9, result: `${document}f` },
        ];
      },
    },
  });
  const bridge = createContentScriptBridge(chromeFake as unknown as typeof chrome, {
    contentScriptTimeoutMs: 1_000,
    isRestrictedAutomationUrl: () => false,
  });
  assert.deepEqual(
    (await bridge.listFrames(8)).map((frame) => frame.frameId),
    [0, 3]
  );
  document = 'new';
  assert.deepEqual(
    (await bridge.listFrames(8)).map((frame) => frame.frameId),
    [0, 3],
    'the cache serves the old document until invalidated'
  );
  bridge.invalidateFrames(8);
  assert.deepEqual(
    (await bridge.listFrames(8)).map((frame) => frame.frameId),
    [0, 9]
  );
  assert.equal(reads, 2);
});

test('document unload errors are recognized separately from missing receivers', () => {
  for (const message of [
    'The page keeping the extension port is moved into back/forward cache, so the message channel is closed.',
    'A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received',
    'The message port closed before a response was received.',
  ]) {
    assert.equal(isDocumentUnloadedError(new Error(message)), true, message);
  }
  assert.equal(
    isDocumentUnloadedError(
      new Error('Could not establish connection. Receiving end does not exist.')
    ),
    false
  );
});

test('a hung content-script injection times out and clears the shared check', async () => {
  let injections = 0;
  const chromeFake = createChromeFake({
    tabs: {
      sendMessage: async () => {
        throw new Error('Could not establish connection. Receiving end does not exist.');
      },
    },
    scripting: {
      executeScript: async () => {
        injections += 1;
        // A hung renderer: Chrome never answers the first injection.
        if (injections === 1) return new Promise(() => {});
        return [];
      },
    },
  });
  const bridge = createContentScriptBridge(chromeFake as unknown as typeof chrome, {
    contentScriptTimeoutMs: 20,
    scriptInjectionTimeoutMs: 20,
    isRestrictedAutomationUrl: () => false,
  });
  const shared = [bridge.ensureContentScript(5), bridge.ensureContentScript(5)];
  for (const check of shared) {
    await assert.rejects(check, (error: { code?: string }) => error.code === ERROR_CODES.TIMEOUT);
  }
  await bridge.ensureContentScript(5);
  assert.equal(injections, 2, 'a later request retries instead of joining the hung injection');
});

test('a queued patch rollback restores newest first and survives a refused frame', async () => {
  const targets: unknown[] = [];
  const restored: string[] = [];
  Reflect.set(globalThis, '__BBX_CONTENT_PATCH__', {
    listPatches: () => [{ patchId: 'first' }, { patchId: 'broken' }, { patchId: 'last' }],
    rollbackPatch(patchId: string) {
      if (patchId === 'broken') throw new Error('element is gone');
      restored.push(patchId);
    },
  });
  try {
    const chromeFake = createChromeFake({
      scripting: {
        executeScript: async (config: { target: { allFrames?: boolean }; func: () => void }) => {
          targets.push(config.target);
          if (config.target.allFrames) throw new Error('Cannot access a chrome-extension:// URL');
          config.func();
          return [];
        },
      },
    });
    const bridge = createContentScriptBridge(chromeFake as unknown as typeof chrome, {
      contentScriptTimeoutMs: 100,
      isRestrictedAutomationUrl: () => false,
    });
    bridge.queuePatchRollback(5);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(targets, [
      { tabId: 5, allFrames: true },
      { tabId: 5, frameIds: [0] },
    ]);
    assert.deepEqual(restored, ['last', 'first']);
  } finally {
    Reflect.deleteProperty(globalThis, '__BBX_CONTENT_PATCH__');
  }
});

test('a queued patch rollback hands over its frames and never touches newer patches', async (t) => {
  const reported = t.mock.method(console, 'error', () => {});
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const rollbacks: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
  const chromeFake = createChromeFake({
    scripting: {
      executeScript: (config: { func?: { name: string } }) =>
        config.func?.name === 'rollbackFramePatches'
          ? new Promise((resolve, reject) => {
              rollbacks.push({ resolve: () => resolve([]), reject });
            })
          : Promise.resolve([{ frameId: 0, result: true }]),
    },
    tabs: { sendMessage: async () => ({ ok: true }) },
  });
  const bridge = createContentScriptBridge(chromeFake as unknown as typeof chrome, {
    contentScriptTimeoutMs: 100,
    isRestrictedAutomationUrl: () => false,
  });
  const patch = (tabId: number) =>
    bridge.sendTabMessage(tabId, { type: 'bridge.execute', method: 'patch.apply_styles' }, 100);

  // Only 64 tabs may hold patches at once, so finished ones must make room.
  for (let tabId = 1; tabId <= 64; tabId++) {
    await patch(tabId);
    bridge.queuePatchRollback(tabId);
    rollbacks.at(-1)?.resolve();
  }
  await settle();
  await patch(65);
  assert.deepEqual(bridge.knownPatchFrames(65), [{ frameId: 0 }]);

  // Access came back and the tab was patched again before the refusal arrived.
  bridge.queuePatchRollback(65);
  assert.deepEqual(bridge.knownPatchFrames(65), []);
  await patch(65);
  let sent = rollbacks.length;
  rollbacks.at(-1)?.reject(new Error('Cannot access a chrome-extension:// URL'));
  await settle();
  assert.equal(rollbacks.length, sent, 'no second rollback');
  assert.equal(reported.mock.callCount(), 1);
  assert.deepEqual(bridge.knownPatchFrames(65), [{ frameId: 0 }]);

  // Any other failure is not retried. It keeps the frame for the next cleanup.
  bridge.queuePatchRollback(65);
  sent = rollbacks.length;
  rollbacks.at(-1)?.reject(new Error('unexpected'));
  await settle();
  assert.equal(rollbacks.length, sent);
  assert.equal(reported.mock.callCount(), 2);
  assert.deepEqual(bridge.knownPatchFrames(65), [{ frameId: 0 }]);

  // A page that is gone took its patches along.
  bridge.queuePatchRollback(65);
  rollbacks.at(-1)?.reject(new Error('Frame with ID 0 was removed.'));
  await settle();
  assert.equal(reported.mock.callCount(), 2);
  assert.deepEqual(bridge.knownPatchFrames(65), []);
});

test('frame discovery ranks answered frames first and routes refs past the fan-out cap', async () => {
  const frames = Array.from({ length: 20 }, (_, index) => index);
  const tagged = new Map([
    [0, 'top0'],
    [19, 'kid9'],
  ]);
  const injected: number[] = [];
  const chromeFake = createChromeFake({
    scripting: {
      executeScript: async (config: { target: { frameIds?: number[] }; files?: string[] }) => {
        if (config.files) {
          injected.push(config.target.frameIds?.length ?? 0);
          return [];
        }
        return frames.map((frameId) => ({ frameId, result: tagged.get(frameId) ?? null }));
      },
    },
  });
  const bridge = createContentScriptBridge(chromeFake as unknown as typeof chrome, {
    contentScriptTimeoutMs: 100,
    isRestrictedAutomationUrl: () => false,
  });
  const listed = await bridge.listFrames(3);
  assert.equal(listed.length, 12);
  assert.deepEqual(
    listed.slice(0, 2).map((frame) => frame.frameId),
    [0, 19]
  );
  assert.deepEqual(injected, [12], 'injection is bounded');
  assert.equal(await bridge.getFrameForRef(3, 'el_kid9_1'), 19);
});

test('a read interrupted by navigation is retried once on the new document', async () => {
  let sends = 0;
  let injections = 0;
  const chromeFake = createChromeFake({
    tabs: {
      sendMessage: async () => {
        sends += 1;
        if (sends === 1)
          throw new Error(
            'The page keeping the extension port is moved into back/forward cache, so the message channel is closed.'
          );
        return { value: 'fresh' };
      },
    },
    scripting: {
      executeScript: async () => {
        injections += 1;
        return [];
      },
    },
  });
  const bridge = createContentScriptBridge(chromeFake as unknown as typeof chrome, {
    contentScriptTimeoutMs: 100,
    isRestrictedAutomationUrl: () => false,
  });
  const result = await bridge.sendTabMessage(
    4,
    { type: 'bridge.execute', method: 'page.get_text', params: {} },
    1_000
  );
  assert.deepEqual(result, { value: 'fresh' });
  assert.equal(sends, 2);
  assert.equal(injections, 1);
});

test('another extension frame does not hide the known child frames', async () => {
  let round = 0;
  const chromeFake = createChromeFake({
    scripting: {
      executeScript: async (config: {
        target: { allFrames?: boolean; frameIds?: number[] };
        files?: string[];
      }) => {
        if (config.files) return [];
        if (config.target.allFrames) {
          round += 1;
          if (round > 1)
            throw new Error('Cannot access a chrome-extension:// URL of different extension');
          return [
            { frameId: 0, result: 'top0' },
            { frameId: 4, result: 'kid4' },
          ];
        }
        const [frameId] = config.target.frameIds ?? [];
        return [{ frameId, result: frameId === 0 ? 'top0' : 'kid4' }];
      },
    },
  });
  const bridge = createContentScriptBridge(chromeFake as unknown as typeof chrome, {
    contentScriptTimeoutMs: 100,
    isRestrictedAutomationUrl: () => false,
  });
  assert.equal((await bridge.listFrames(6)).length, 2);
  const again = await bridge.listFrames(6, { refresh: true });
  assert.deepEqual(
    again.map((frame) => frame.frameId),
    [0, 4]
  );
});

test('repeated discovery keeps the same frames on a page with many of them', async () => {
  // Chrome lists the lowest frame ID last.
  const order = [0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 1];
  const tagged = new Set([0]);
  const chromeFake = createChromeFake({
    scripting: {
      executeScript: async (config: { target: { frameIds?: number[] }; files?: string[] }) => {
        if (config.files) {
          for (const frameId of config.target.frameIds ?? []) tagged.add(frameId);
          return [];
        }
        return order.map((frameId) => ({
          frameId,
          result: tagged.has(frameId) ? `t${frameId}` : null,
        }));
      },
    },
  });
  const bridge = createContentScriptBridge(chromeFake as unknown as typeof chrome, {
    contentScriptTimeoutMs: 100,
    isRestrictedAutomationUrl: () => false,
  });
  const ids = async () =>
    (await bridge.listFrames(3, { refresh: true })).map((frame) => frame.frameId);
  const first = await ids();
  assert.deepEqual(first, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.deepEqual(await ids(), first);
});

test('patch discovery reports what it cannot read instead of an empty page', async () => {
  const outcomes: Array<Error | Array<{ frameId: number; result: boolean }>> = [];
  const chromeFake = createChromeFake({
    tabs: { sendMessage: async () => ({ applied: true }) },
    scripting: {
      executeScript: async () => {
        const outcome = outcomes.length > 1 ? outcomes.shift() : outcomes[0];
        if (outcome instanceof Error) throw outcome;
        return outcome;
      },
    },
  });
  const bridge = createContentScriptBridge(chromeFake as unknown as typeof chrome, {
    contentScriptTimeoutMs: 100,
    isRestrictedAutomationUrl: () => false,
  });
  const removed = new Error('Frame with ID 9 was removed.');
  outcomes.push(removed, [{ frameId: 7, result: true }]);
  assert.deepEqual(await bridge.listPatchFrames(1), [{ frameId: 7 }], 'read again');

  outcomes.splice(0, outcomes.length, removed);
  await assert.rejects(bridge.listPatchFrames(1), /was removed/);
  assert.deepEqual(await bridge.getCleanupFrames(1), [], 'cleanup stays best effort');

  // Another extension's frame blocks the read every time.
  await bridge.sendFrameMessage(1, 7, { type: 'bridge.execute', method: 'patch.apply_dom' }, 100);
  outcomes.splice(
    0,
    outcomes.length,
    new Error('Cannot access a chrome-extension:// URL of different extension')
  );
  await assert.rejects(bridge.listPatchFrames(1), { code: 'CONTENT_SCRIPT_UNAVAILABLE' });
  assert.deepEqual(bridge.knownPatchFrames(1), [{ frameId: 7 }]);
});

test('patch discovery that never answers ends', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const chromeFake = createChromeFake({
    scripting: { executeScript: () => new Promise(() => {}) },
  });
  const bridge = createContentScriptBridge(chromeFake as unknown as typeof chrome, {
    contentScriptTimeoutMs: 100,
    isRestrictedAutomationUrl: () => false,
  });
  const lost = [bridge.listPatchFrames(1), bridge.getCleanupFrames(1)].map((frames) =>
    assert.rejects(frames, { code: 'TIMEOUT' })
  );
  t.mock.timers.tick(10_000);
  await Promise.all(lost);
});

test('patch discovery propagates site access errors', async () => {
  const chromeFake = createChromeFake({
    scripting: {
      executeScript: async () => {
        throw new Error('Cannot access contents of url "https://policy.example/".');
      },
    },
  });
  const bridge = createContentScriptBridge(chromeFake as unknown as typeof chrome, {
    contentScriptTimeoutMs: 100,
    isRestrictedAutomationUrl: () => false,
  });
  await assert.rejects(bridge.listPatchFrames(1), /Cannot access contents/);
});

test('a failed read after injection does not hide or reorder the frames that work', async () => {
  // Frame 1 answers late in one case and cannot be scripted in the other.
  // Frames 2 to 12 already run the content script.
  for (const scriptable of [true, false]) {
    const ids = Array.from({ length: 13 }, (_, index) => index);
    const tagged = new Set(ids.filter((id) => id !== 1));
    let failures = 0;
    const chromeFake = createChromeFake({
      scripting: {
        executeScript: async (config: { target: { frameIds?: number[] }; files?: string[] }) => {
          if (config.files) {
            assert.deepEqual(config.target.frameIds, [1]);
            if (scriptable) tagged.add(1);
            failures = 1;
            return [];
          }
          if (failures > 0 && !config.target.frameIds) {
            failures -= 1;
            throw new Error('Frame with ID 40 was removed.');
          }
          return (config.target.frameIds ?? ids).map((frameId) => ({
            frameId,
            result: tagged.has(frameId) ? 'tag0' : null,
          }));
        },
      },
    });
    const bridge = createContentScriptBridge(chromeFake as unknown as typeof chrome, {
      contentScriptTimeoutMs: 100,
      isRestrictedAutomationUrl: () => false,
    });
    const expected = scriptable ? ids.slice(0, 12) : ids.filter((id) => id !== 1);
    for (const page of ['first', 'second'])
      assert.deepEqual(
        (await bridge.listFrames(3, { refresh: true })).map(({ frameId }) => frameId),
        expected,
        `scriptable: ${scriptable}, ${page} page`
      );
  }
});

/** A tab whose child frames can be replaced. Removed frames refuse messages. */
function createFrameTab() {
  const live = new Map<number, string | null>([
    [0, 'top0'],
    [3, 'old3'],
  ]);
  const busy = new Set<number>();
  const counts = { reads: 0 };
  const chromeFake = createChromeFake({
    tabs: {
      sendMessage: async (_tabId: number, _message: unknown, options: { frameId: number }) => {
        if (busy.has(options.frameId)) return new Promise(() => {});
        if (!live.get(options.frameId))
          throw new Error('Could not establish connection. Receiving end does not exist.');
        return { ok: true };
      },
    },
    scripting: {
      executeScript: async (config: { target: { frameIds?: number[] }; files?: string[] }) => {
        if (config.files) {
          for (const frameId of config.target.frameIds ?? []) live.set(frameId, `new${frameId}`);
          return [];
        }
        counts.reads += 1;
        return [...live].map(([frameId, result]) => ({ frameId, result }));
      },
    },
  });
  const bridge = createContentScriptBridge(chromeFake as unknown as typeof chrome, {
    contentScriptTimeoutMs: 100,
    isRestrictedAutomationUrl: () => false,
  });
  return { bridge, live, busy, counts };
}

test('replaced child frames are found at once instead of after the cache expires', async () => {
  const { bridge, live, counts } = createFrameTab();
  await bridge.listFrames(8);
  await bridge.listFrames(8);
  assert.equal(counts.reads, 1, 'an unchanged page keeps using the cached list');

  live.delete(3);
  live.set(9, null);
  assert.deepEqual(
    (await bridge.listFrames(8, { keepCached: true })).map(({ frameId }) => frameId),
    [0, 3],
    'a continued read keeps its frames'
  );
  assert.deepEqual(await bridge.listFrames(8), [
    { frameId: 0, tag: 'top0' },
    { frameId: 9, tag: 'new9' },
  ]);
  const reads = counts.reads;
  await bridge.listFrames(8);
  assert.equal(counts.reads, reads, 'the new list is cached again');
});

test('a busy child frame stays listed, so its reads are reported as incomplete', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { bridge, busy, counts } = createFrameTab();
  await bridge.listFrames(8);
  busy.add(3);
  const listed = bridge.listFrames(8);
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  t.mock.timers.tick(250);
  assert.deepEqual(
    (await listed).map(({ frameId }) => frameId),
    [0, 3]
  );
  assert.equal(counts.reads, 1);
});

for (const [frameId, waiter] of [
  [0, 'content script response'],
  [7, 'frame 7'],
] as const) {
  test(`a timeout in frame ${frameId} names the wait that ended, not the longer configured one`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
    const chromeFake = createChromeFake({
      tabs: { sendMessage: () => new Promise(() => {}) },
    });
    const bridge = createContentScriptBridge(chromeFake as unknown as typeof chrome, {
      contentScriptTimeoutMs: 100,
      isRestrictedAutomationUrl: () => false,
    });
    for (const [deadlineMs, waited] of [
      [1_001_500, 1_500],
      [undefined, 7_500],
    ] as const) {
      const rejected = assert.rejects(
        bridge.sendFrameMessage(
          8,
          frameId,
          { type: 'bridge.execute', method: 'page.get_text', params: {}, deadlineMs },
          7_500
        ),
        { code: ERROR_CODES.TIMEOUT, message: `Timed out waiting for ${waiter} after ${waited}ms.` }
      );
      t.mock.timers.tick(waited);
      await rejected;
      t.mock.timers.setTime(1_000_000);
    }
  });
}
