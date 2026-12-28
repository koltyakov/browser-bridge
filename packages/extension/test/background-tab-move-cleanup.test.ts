import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createTabCleanupController,
  createTabMoveCleanupController,
} from '../src/background-tab-cleanup.js';
import { createPageRequestController } from '../src/background-page.js';
import { TabDebuggerCoordinator } from '../src/debugger-coordinator.js';
import { finish, useVirtualTime } from '../../../tests/_helpers/virtualTime.ts';
import { BridgeError, createRequest, ERROR_CODES } from '../../../protocol/src/index.js';
import type { ExtensionState } from '../src/background-state.js';

const grantFor = (windowId: number) => ({ windowId, title: 'Example', enabledAt: 1 });

test('resource cleanup attempts every resource after failures, including removed and restricted tabs', async () => {
  for (const mode of ['tab', 'removed', 'window'] as const) {
    const calls: string[] = [];
    const controller = createTabCleanupController(
      {
        tabs: {
          async query() {
            return [{ id: 7, url: 'chrome://settings' }];
          },
        },
      } as unknown as typeof chrome,
      {
        resources: [
          {
            name: 'downloads',
            async clear() {
              calls.push('downloads');
              throw new Error('storage failed');
            },
          },
          {
            name: 'staged files',
            clear() {
              calls.push('files');
            },
          },
          {
            name: 'recordings',
            async clear() {
              calls.push('recordings');
            },
          },
          {
            name: 'emulation',
            async clear() {
              calls.push('reset');
            },
            removed() {
              calls.push('detached');
            },
          },
        ],
        async ensureContentScript() {},
        async sendTabMessage() {
          return { patches: [] };
        },
        async beginDebuggerCleanup() {
          calls.push('begin');
          return () => {
            calls.push('end');
          };
        },
        async commitDebuggerCleanup() {
          calls.push('commit');
          throw new Error('commit failed');
        },
        async clearFetchInterception() {
          calls.push('fetch');
          throw new Error('fetch failed');
        },
        discardFetchInterception() {},
        async stopCdpNetworkCapture() {
          calls.push('stop');
        },
        async discardCdpNetworkCapture() {
          calls.push('discard');
        },
        cancelNavigationWaitsForWindow() {},
        isRecoverableInstrumentationError: () => false,
        isRestrictedAutomationUrl: () => true,
      }
    );
    const operation =
      mode === 'tab'
        ? controller.clearTabBridgeState
        : mode === 'removed'
          ? controller.clearRemovedTabState
          : controller.clearWindowBridgeState;
    await assert.rejects(operation(7), AggregateError);
    for (const expected of [
      'downloads',
      'files',
      'recordings',
      'commit',
      'fetch',
      'stop',
      'discard',
      'end',
    ])
      assert(calls.includes(expected), `${mode}: skipped ${expected}`);
    assert(calls.includes(mode === 'removed' ? 'detached' : 'reset'));
  }
});

test('tabs that lost access are cleaned up wherever they are, others are left alone', async () => {
  const capturing = new Set([41, 42, 43, 44]);
  const cleaned: number[] = [];
  const forget = (tabId: number) => void capturing.delete(tabId);
  const controller = createTabCleanupController(
    {
      tabs: { query: async () => [{ id: 44, url: 'chrome://settings' }] },
    } as unknown as typeof chrome,
    {
      getCapturingTabs: () => [...capturing],
      forgetCapturingTab: forget,
      // Another window was given access before this cleanup began.
      hasLostAccess: async (tabId) => tabId !== 42,
      disableConsoleInterceptor: async (tabId) => {
        cleaned.push(tabId);
        forget(tabId);
      },
      disableNetworkInterceptor: async () => {},
      async ensureContentScript() {},
      sendTabMessage: async () => ({ patches: [] }),
      beginDebuggerCleanup: async () => () => {},
      async commitDebuggerCleanup() {},
      clearFetchInterception: async () => 0,
      discardFetchInterception() {},
      async stopCdpNetworkCapture() {},
      async discardCdpNetworkCapture() {},
      cancelNavigationWaitsForWindow() {},
      isRecoverableInstrumentationError: () => false,
      isRestrictedAutomationUrl: (url) => url.startsWith('chrome:'),
    }
  );
  // Neither a closed tab nor one that shows a restricted page has capture left to stop.
  await controller.clearRemovedTabState(43);
  await controller.clearWindowBridgeState(7);
  assert.deepEqual([...capturing], [41, 42]);
  await controller.clearStrayTabs();
  assert.deepEqual(cleaned, [41]);
  assert.deepEqual([...capturing], [42]);
});

test('tab move cleanup clears state only after a tab leaves the enabled window', async () => {
  let enabledWindowId: number | null = 1;
  let tabWindowId = 1;
  const calls: string[] = [];
  const controller = createTabMoveCleanupController({
    getTabGrant: (_tabId, windowId) => (windowId === enabledWindowId ? grantFor(windowId) : null),
    mayHoldCapture: (windowId) => windowId === enabledWindowId,
    hasLostAccess: async () => tabWindowId !== enabledWindowId,
    cancelNavigationWaitsForMove: () => calls.push('cancel-move'),
    cancelNavigationWaitsForRemoval: () => calls.push('cancel-remove'),
    clearDialogState: () => calls.push('clear-dialog'),
    disableTabInstrumentation: async () => {},
    startTabInstrumentation: async () => {},
    endTabAccess: async () => {},
    clearTabBridgeState: async (_tabId, shouldContinue) => {
      assert.equal(await shouldContinue?.(), true);
      calls.push('clear-tab');
    },
    clearRemovedTabState: async () => {
      calls.push('clear-removed');
    },
  });

  controller.handleDetached(7, { oldWindowId: 1 });
  assert.deepEqual(calls, ['cancel-move']);
  tabWindowId = 2;
  await controller.handleAttached(7, { newWindowId: 2 });
  assert.deepEqual(calls, ['cancel-move', 'clear-tab']);

  calls.length = 0;
  tabWindowId = 1;
  controller.handleDetached(8, { oldWindowId: 1 });
  await controller.handleAttached(8, { newWindowId: 1 });
  assert.deepEqual(calls, ['cancel-move']);

  calls.length = 0;
  controller.handleDetached(9, { oldWindowId: 3 });
  tabWindowId = 4;
  await controller.handleAttached(9, { newWindowId: 4 });
  assert.deepEqual(calls, []);

  enabledWindowId = 4;
  await controller.handleRemoved(10);
  assert.deepEqual(calls, ['cancel-remove', 'clear-dialog', 'clear-removed']);
});

test('tab bridge cleanup finishes debugger ownership cleanup when a tab re-enters access', async () => {
  const calls: string[] = [];
  let checks = 0;
  const chromeObj = {
    tabs: {
      async query() {
        return [];
      },
    },
  } as unknown as typeof chrome;
  const cleanup = createTabCleanupController(chromeObj, {
    async ensureContentScript() {
      calls.push('ensure-content');
    },
    async sendTabMessage() {
      return { patches: [] };
    },
    async readConsoleBuffer() {
      calls.push('clear-console');
      return {};
    },
    async readNetworkBuffer() {
      calls.push('clear-network');
      return {};
    },
    async clearFetchInterception() {
      calls.push('clear-fetch');
      return 1;
    },
    discardFetchInterception() {
      calls.push('discard-fetch');
    },
    async stopCdpNetworkCapture() {
      calls.push('stop-cdp-network');
    },
    async discardCdpNetworkCapture() {
      calls.push('discard-cdp-network');
    },
    async beginDebuggerCleanup() {
      calls.push('begin-cleanup');
      return () => calls.push('end-cleanup');
    },
    async commitDebuggerCleanup() {
      calls.push('commit-cleanup');
    },
    cancelNavigationWaitsForWindow() {},
    isRecoverableInstrumentationError: () => false,
    isRestrictedAutomationUrl: () => false,
  });

  await cleanup.clearTabBridgeState(11, async () => {
    checks += 1;
    return checks < 2;
  });

  assert.deepEqual(calls, ['begin-cleanup', 'end-cleanup']);
  assert.equal(checks, 2);
});

test('tab move cleanup revalidates destination before beginning destructive cleanup', async () => {
  let enabledWindowId: number | null = 1;
  let tabWindowId = 1;
  const calls: string[] = [];
  const controller = createTabMoveCleanupController({
    getTabGrant: (_tabId, windowId) => (windowId === enabledWindowId ? grantFor(windowId) : null),
    mayHoldCapture: (windowId) => windowId === enabledWindowId,
    hasLostAccess: async () => tabWindowId !== enabledWindowId,
    cancelNavigationWaitsForMove: () => calls.push('cancel'),
    cancelNavigationWaitsForRemoval() {},
    clearDialogState: () => calls.push('clear-dialog'),
    disableTabInstrumentation: async () => {},
    startTabInstrumentation: async () => {},
    endTabAccess: async () => {},
    clearTabBridgeState: async () => {
      calls.push('clear-tab');
    },
    async clearRemovedTabState() {},
  });

  controller.handleDetached(12, { oldWindowId: 1 });
  tabWindowId = 2;
  const attached = controller.handleAttached(12, { newWindowId: 2 });
  enabledWindowId = 2;
  await attached;

  assert.deepEqual(calls, ['cancel']);
});

test('move re-entry abort preserves an observed dialog for page.handle_dialog', async () => {
  let tabWindowId = 2;
  let outsideChecks = 0;
  let resumeInitialCleanupCheck: (value?: void | PromiseLike<void>) => void = () => {};
  let signalInitialCleanupCheck: (value?: void | PromiseLike<void>) => void = () => {};
  const initialCleanupCheck = new Promise<void>((resolve) => {
    signalInitialCleanupCheck = resolve;
  });
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {},
    detach: async () => {},
    burstIdleMs: 10_000,
  });
  await coordinator.run(7, async () => {});
  coordinator.handleEvent(7, 'Page.javascriptDialogOpening', {
    type: 'confirm',
    message: 'still open',
  });
  const dialogId = coordinator.getDialog(7)?.dialogId;

  const chromeObj = {
    windows: {
      async get() {
        return { id: 1 };
      },
    },
    tabs: {
      async get(tabId: number) {
        return {
          id: tabId,
          windowId: tabWindowId,
          title: 'Dialog tab',
          url: 'https://example.com/dialog',
          status: 'complete',
        };
      },
      async query() {
        return [
          {
            id: 7,
            windowId: tabWindowId,
            title: 'Dialog tab',
            url: 'https://example.com/dialog',
            status: 'complete',
          },
        ];
      },
    },
  } as unknown as typeof chrome;
  const cleanup = createTabCleanupController(chromeObj, {
    async ensureContentScript() {},
    async sendTabMessage() {
      return { patches: [] };
    },
    async readConsoleBuffer() {
      return {};
    },
    async readNetworkBuffer() {
      return {};
    },
    beginDebuggerCleanup: (tabId) => coordinator.beginCleanup(tabId),
    commitDebuggerCleanup: (tabId) => coordinator.commitCleanup(tabId),
    async clearFetchInterception() {
      return 0;
    },
    discardFetchInterception() {},
    async stopCdpNetworkCapture() {},
    async discardCdpNetworkCapture() {},
    cancelNavigationWaitsForWindow() {},
    isRecoverableInstrumentationError: () => false,
    isRestrictedAutomationUrl: () => false,
  });
  const move = createTabMoveCleanupController({
    getTabGrant: (_tabId, windowId) => (windowId === 1 ? grantFor(windowId) : null),
    mayHoldCapture: (windowId) => windowId === 1,
    async hasLostAccess() {
      outsideChecks += 1;
      if (outsideChecks === 1) return true;
      if (outsideChecks === 2) {
        signalInitialCleanupCheck();
        await new Promise<void>((resolve) => {
          resumeInitialCleanupCheck = resolve;
        });
      }
      return tabWindowId !== 1;
    },
    cancelNavigationWaitsForMove() {},
    cancelNavigationWaitsForRemoval() {},
    clearDialogState: (tabId) => coordinator.clearDialogState(tabId),
    disableTabInstrumentation: async () => {},
    startTabInstrumentation: async () => {},
    endTabAccess: async () => {},
    clearTabBridgeState: cleanup.clearTabBridgeState,
    async clearRemovedTabState() {},
  });

  move.handleDetached(7, { oldWindowId: 1 });
  const moved = move.handleAttached(7, { newWindowId: 2 });
  await initialCleanupCheck;
  tabWindowId = 1;
  resumeInitialCleanupCheck();
  await moved;

  assert.equal(coordinator.getDialog(7)?.dialogId, dialogId);
  const state = {
    enabledWindow: { windowId: 1, title: 'Enabled', enabledAt: 1 },
  } as ExtensionState;
  const page = createPageRequestController(state, chromeObj, {
    async clearEnabledWindowIfGone() {
      return false;
    },
    async primeTabConsoleCapture() {},
    async readConsoleBuffer() {
      return { entries: [], dropped: 0 };
    },
    async ensureNetworkInterceptor() {},
    async readNetworkBuffer() {
      return { entries: [], dropped: 0 };
    },
    async startCdpNetworkCapture() {
      return {};
    },
    async clearCdpNetworkCapture() {
      return {};
    },
    async readCdpNetworkCapture() {
      return {};
    },
    async stopCdpNetworkCapture() {
      return {};
    },
    async readCdpHarEvidence() {
      return {};
    },
    async storeHarArtifact() {
      throw new Error('HAR artifact storage was not expected');
    },
    runWithDebugger: (tabId, operation, options) => coordinator.run(tabId, operation, options),
    runForDialog: (tabId, operation, options) =>
      coordinator.runForDialog(tabId, operation, options),
    async sendCommand(_target, method) {
      if (method === 'Page.handleJavaScriptDialog') {
        coordinator.handleEvent(7, 'Page.javascriptDialogClosed', {});
      }
      return {};
    },
    async sendTabMessage() {
      return {};
    },
    contentScriptTimeoutMs: 5_000,
    waitForDialog: (tabId, timeoutMs) => coordinator.waitForDialog(tabId, timeoutMs),
    getDialogObservation: (tabId) => coordinator.getDialogObservation(tabId),
    getDialogStatus: (tabId) => coordinator.getDialogStatus(tabId),
    clearDialog: (tabId, expectedDialogId) => coordinator.clearDialog(tabId, expectedDialogId),
    async waitForUrl() {
      throw new Error('waitForUrl was not expected');
    },
  });

  const inspected = await page.handlePageDialog(
    createRequest({ id: 'move-dialog-inspect', method: 'page.handle_dialog', tabId: 7 })
  );
  assert.equal((inspected.result as Record<string, unknown>).dialogId, dialogId);
  const dismissed = await page.handlePageDialog(
    createRequest({
      id: 'move-dialog-dismiss',
      method: 'page.handle_dialog',
      tabId: 7,
      params: { action: 'dismiss', expectedDialogId: dialogId },
    })
  );
  assert.equal((dismissed.result as Record<string, unknown>).action, 'dismiss');
  assert.equal(coordinator.getDialog(7), null);
  await coordinator.discard(7);
});

test('tab cleanup hard-discards serialized CDP capture ownership after stop failure', async () => {
  const calls: string[] = [];
  const cleanup = createTabCleanupController(
    {
      tabs: {
        async query() {
          return [];
        },
      },
    } as unknown as typeof chrome,
    {
      async ensureContentScript() {},
      async sendTabMessage() {
        return { patches: [] };
      },
      async readConsoleBuffer() {
        return {};
      },
      async readNetworkBuffer() {
        return {};
      },
      async clearFetchInterception() {
        calls.push('clear-fetch');
        return 0;
      },
      discardFetchInterception() {
        calls.push('discard-fetch');
      },
      async stopCdpNetworkCapture() {
        calls.push('stop-network');
        throw new Error('disable failed');
      },
      async beginDebuggerCleanup() {
        calls.push('begin-cleanup');
        return () => calls.push('end-cleanup');
      },
      async commitDebuggerCleanup() {
        calls.push('commit-cleanup');
      },
      async discardCdpNetworkCapture() {
        calls.push('discard-network-state');
      },
      cancelNavigationWaitsForWindow() {},
      isRecoverableInstrumentationError: () => false,
      isRestrictedAutomationUrl: () => false,
    }
  );

  await cleanup.clearTabBridgeState(42);
  assert.deepEqual(calls.slice(0, 4), [
    'begin-cleanup',
    'commit-cleanup',
    'clear-fetch',
    'stop-network',
  ]);
  assert.equal(calls.includes('discard-network-state'), true);
  assert.equal(calls.at(-1), 'end-cleanup');
});

test('cleanup of a page that cannot answer is queued instead of awaited', async (t) => {
  useVirtualTime(t);
  const reported = t.mock.method(console, 'error', () => {});
  for (const asleep of [true, false]) {
    const late: Array<(error: Error) => void> = [];
    const calls: string[] = [];
    const capture = (name: string) => () => {
      calls.push(name);
      return asleep
        ? new Promise<void>((_resolve, reject) => late.push(reject))
        : Promise.resolve();
    };
    const cleanup = createTabCleanupController(
      {
        tabs: {
          async query() {
            return [{ id: 7, url: 'https://example.com/' }];
          },
        },
      } as unknown as typeof chrome,
      {
        async ensureContentScript() {
          calls.push('message page');
        },
        async sendTabMessage() {
          return { patches: [] };
        },
        disableConsoleInterceptor: capture('stop console'),
        disableNetworkInterceptor: capture('stop network'),
        queuePatchRollback: (tabId) => calls.push(`queue rollback ${tabId}`),
        beginDebuggerCleanup: async () => () => calls.push('end'),
        async commitDebuggerCleanup() {},
        async clearFetchInterception() {
          return 0;
        },
        discardFetchInterception() {},
        async stopCdpNetworkCapture() {},
        async discardCdpNetworkCapture() {},
        cancelNavigationWaitsForWindow() {},
        isRecoverableInstrumentationError: () => false,
        isRestrictedAutomationUrl: () => false,
      }
    );
    await finish(cleanup.clearWindowBridgeState(1));
    assert.deepEqual(calls, [
      'stop console',
      'stop network',
      asleep ? 'queue rollback 7' : 'message page',
      'end',
    ]);
    if (!asleep) continue;
    // Still asleep is expected. Any other late failure must not get lost.
    late[0](new BridgeError(ERROR_CODES.TIMEOUT, 'still asleep'));
    late[1](new Error('unexpected'));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reported.mock.callCount(), 1);
    assert.match(String(reported.mock.calls[0].arguments[0]), /network capture for tab 7/u);
  }
});

test('moves of one tab are settled in order and the last window decides', async () => {
  for (const last of [1, 3]) {
    const calls: string[] = [];
    let tabWindowId = 2;
    let finishCleanup: () => void = () => {};
    const controller = createTabMoveCleanupController({
      getTabGrant: (_tabId, windowId) => (windowId === 1 ? grantFor(windowId) : null),
      mayHoldCapture: (windowId) => windowId === 1,
      hasLostAccess: async () => tabWindowId !== 1,
      cancelNavigationWaitsForMove() {},
      cancelNavigationWaitsForRemoval() {},
      clearDialogState() {},
      disableTabInstrumentation: async () => {},
      endTabAccess: async () => {},
      startTabInstrumentation: async (_tabId, mayStart) => {
        calls.push(`start ${mayStart()}`);
      },
      clearTabBridgeState: async (_tabId, shouldContinue) => {
        calls.push('clear');
        if (calls.length === 1)
          await new Promise<void>((resolve) => {
            finishCleanup = resolve;
          });
        calls.push(`continue ${await shouldContinue?.()}`);
      },
      async clearRemovedTabState() {},
    });
    controller.handleDetached(7, { oldWindowId: 1 });
    const first = controller.handleAttached(7, { newWindowId: 2 });
    await new Promise((resolve) => setImmediate(resolve));

    // The tab moves on while the cleanup of its first move is still running.
    controller.handleDetached(7, { oldWindowId: 2 });
    tabWindowId = last;
    const second = controller.handleAttached(7, { newWindowId: last });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, ['clear'], 'the second move waits for the first');
    finishCleanup();
    await Promise.all([first, second]);
    assert.deepEqual(
      calls,
      last === 1
        ? ['clear', 'continue false']
        : ['clear', 'continue false', 'clear', 'continue true']
    );
  }
});

test('only a tab dropped back under the grant it had keeps debugger capture and resumes console capture', async () => {
  const first = { windowId: 1, title: 'First', enabledAt: 1 };
  const renewed = { ...first, enabledAt: 2 };
  const other = { windowId: 2, title: 'Other', enabledAt: 3 };
  const retitled = { ...first, title: 'New title' };
  for (const { grant, to, ends, later } of [
    { grant: first, to: 1, ends: false },
    // Access changes hands before the page has answered.
    { grant: first, to: 1, ends: false, later: renewed },
    { grant: first, to: 1, ends: false, later: null },
    { grant: retitled, to: 1, ends: false },
    { grant: renewed, to: 1, ends: true },
    { grant: other, to: 2, ends: true },
    { grant: null, to: 1, ends: true },
    { grant: first, to: 2, ends: true },
  ]) {
    let current: typeof first | null = first;
    const calls: string[] = [];
    const controller = createTabMoveCleanupController({
      getTabGrant: (_tabId, windowId) => (current?.windowId === windowId ? current : null),
      mayHoldCapture: (windowId) => windowId === current?.windowId,
      hasLostAccess: async () => true,
      cancelNavigationWaitsForMove() {},
      cancelNavigationWaitsForRemoval() {},
      clearDialogState() {},
      // The page is asleep.
      disableTabInstrumentation: () => asleep,
      startTabInstrumentation: async (_tabId, mayStart) => {
        if (mayStart()) calls.push('resume');
      },
      endTabAccess: async () => {
        calls.push('end');
      },
      clearTabBridgeState: async () => {},
      async clearRemovedTabState() {},
    });
    let wake = () => {};
    const asleep = new Promise<void>((resolve) => (wake = resolve));
    controller.handleDetached(7, { oldWindowId: 1 });
    current = grant;
    const attached = controller.handleAttached(7, { newWindowId: to });
    assert.deepEqual(calls, ends ? ['end'] : [], JSON.stringify({ grant, to }));
    if (later !== undefined) current = later;
    wake();
    await attached;
    const expected = ends ? ['end'] : later === undefined ? ['resume'] : [];
    assert.deepEqual(calls, expected, JSON.stringify({ grant, to, later }));
  }
});

test('cleanup clears what a tab holds when it begins, not what comes later', async () => {
  for (const mode of ['tab', 'access', 'removed'] as const) {
    const held = new Map([[7, 'old']]);
    const events: string[] = [];
    let detach = () => {};
    let running = true;
    const controller = createTabCleanupController({} as unknown as typeof chrome, {
      resources: [
        { name: 'files', clear: (tabId) => void held.delete(tabId) },
        {
          name: 'emulation',
          async clear(_tabId, detached) {
            await detached;
            events.push('emulation');
          },
        },
      ],
      async ensureContentScript() {},
      sendTabMessage: async () => ({ patches: [] }),
      beginDebuggerCleanup: async () => () => {},
      commitDebuggerCleanup: () =>
        new Promise<void>((resolve) => {
          detach = () => {
            events.push('detached');
            resolve();
          };
        }),
      clearFetchInterception: async () => 0,
      discardFetchInterception() {},
      stopCdpNetworkCapture: async () => 0,
      async discardCdpNetworkCapture() {},
      disableConsoleInterceptor: async () => void events.push('console off'),
      disableNetworkInterceptor: async () => {},
      cancelNavigationWaitsForWindow() {},
      isRecoverableInstrumentationError: () => false,
      isRestrictedAutomationUrl: () => false,
    });
    const cleanup =
      mode === 'tab'
        ? controller.clearTabBridgeState(7, async () => running)
        : mode === 'access'
          ? controller.endTabAccess(7)
          : controller.clearRemovedTabState(7);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(held.has(7), false, mode);
    held.set(7, 'new');
    // The tab has access again, so its page capture is not to be stopped either.
    running = false;
    detach();
    await cleanup;
    assert.equal(held.get(7), 'new', mode);
    assert.deepEqual(events, ['detached', 'emulation'], mode);
  }
});
