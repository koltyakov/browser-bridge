import test from 'node:test';
import assert from 'node:assert/strict';

import { createChromeFake } from '../../../tests/_helpers/chromeFake.ts';
import { finish, useVirtualTime } from '../../../tests/_helpers/virtualTime.ts';
import { getCaptureOwner, normalizeStoredEnabledWindow } from '../src/background-access.js';
import { createExtensionState, setExtensionState } from '../src/background-state.js';
import {
  createWindowSessionController,
  type WindowSessionControllerDeps,
} from '../src/background-window-session.js';

type Deferred = {
  promise: Promise<void>;
  resolve: () => void;
};

function createDeferred(): Deferred {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(predicate(), true);
}

function createUpdateHarness() {
  const windows = new Set([7, 8]);
  const chromeObj = createChromeFake({
    windows: {
      async get(windowId: number) {
        if (!windows.has(windowId)) throw new Error('No window');
        return { id: windowId };
      },
    },
    tabs: {
      get: async (id: number) => ({ id, windowId: 7, url: 'https://example.com/' }),
    },
  }) as unknown as typeof chrome;
  const updates: boolean[] = [];
  const injected: number[] = [];
  const deps: WindowSessionControllerDeps = {
    sendAccessUpdate(enabled) {
      updates.push(enabled);
    },
    async injectContentScriptsForWindow(windowId) {
      injected.push(windowId);
    },
    async primeTabConsoleCapture() {},
    async clearWindowBridgeState() {},
    cancelNavigationWaitsForWindow() {},
    async appendActionLogEntry() {},
    async refreshActionIndicators() {},
    async updateActionIndicatorForTab() {},
    async emitUiState() {},
    isRestrictedAutomationUrl() {
      return false;
    },
  };
  function startWorker() {
    const state = createExtensionState();
    setExtensionState(state);
    return { state, controller: createWindowSessionController(state, chromeObj, deps) };
  }
  return { chromeObj, windows, updates, injected, deps, startWorker, ...startWorker() };
}

test('tab-only grants instrument and enable only the selected tab and survive worker restore', async () => {
  const { chromeObj, controller, state, deps, injected, startWorker } = createUpdateHarness();
  const primed: number[] = [];
  const scripts: number[] = [];
  chromeObj.tabs.get = async (id) =>
    ({ id, windowId: 7, url: 'https://example.com/', title: 'Example' }) as chrome.tabs.Tab;
  chromeObj.tabs.query = async () =>
    [41, 43].map((id) => ({ id, windowId: 7, url: 'https://example.com/' }) as chrome.tabs.Tab);
  deps.ensureContentScript = async (id) => {
    scripts.push(id);
  };
  deps.primeTabConsoleCapture = async (id) => {
    primed.push(id);
  };
  await controller.setWindowEnabled(7, 'Example', true, {
    tabId: 41,
    url: 'https://example.com/',
    scope: 'tab',
  });
  assert.equal(state.enabledWindow?.tabId, 41);
  assert.equal((await controller.getTabState(41))?.enabled, true);
  assert.equal((await controller.getTabState(43))?.enabled, false);
  assert.deepEqual(injected, []);
  assert.deepEqual(primed, [41]);
  assert.deepEqual(scripts, [41]);
  const restarted = startWorker();
  await restarted.controller.restoreEnabledWindow();
  assert.deepEqual(restarted.state.enabledWindow, state.enabledWindow);
  await restarted.controller.primeEnabledWindowInstrumentation();
  assert.deepEqual(primed, [41, 41]);
  let cleaned = 0;
  deps.clearWindowBridgeState = async (_windowId, grant) => {
    cleaned++;
    assert.equal(grant?.tabId, 41);
  };
  await restarted.controller.handleTabRemoved(41, { windowId: 7, isWindowClosing: false });
  assert.equal(restarted.state.enabledWindow, null);
  assert.equal(cleaned, 1);
});

test('cleanup failures finish revocation and never grant access to a replacement window', async () => {
  for (const mode of ['disable', 'switch', 'startup', 'closed'] as const) {
    const { chromeObj, controller, state, deps, updates, windows, injected } =
      createUpdateHarness();
    const alarms: string[] = [];
    const ui: string[] = [];
    chromeObj.alarms.clear = async (name) => {
      if (typeof name === 'string') alarms.push(name);
      return true;
    };
    await controller.setWindowEnabled(7, 'Workspace', true);
    deps.clearWindowBridgeState = async () => {
      throw new Error('cleanup fixture');
    };
    deps.refreshActionIndicators = async () => {
      ui.push('badge');
    };
    deps.emitUiState = async () => {
      ui.push('state');
    };
    windows.delete(7);
    const operation =
      mode === 'disable'
        ? controller.setWindowEnabled(7, 'Workspace', false)
        : mode === 'switch'
          ? controller.setWindowEnabled(8, 'Other', true)
          : mode === 'startup'
            ? controller.clearEnabledWindowOnBrowserStartup()
            : controller.clearEnabledWindowIfGone();
    if (mode === 'closed') {
      // The caller may be what cleanup waits for, so it only learns the outcome.
      assert.equal(await operation, true);
      await waitFor(() => alarms.includes('bb-keepalive'));
    } else await assert.rejects(operation);
    assert.equal(state.enabledWindow, null, mode);
    assert.equal(
      (await chromeObj.storage.session.get('enabledWindow')).enabledWindow,
      undefined,
      mode
    );
    assert.equal(
      (await chromeObj.storage.local.get('enabledWindow')).enabledWindow,
      undefined,
      mode
    );
    assert.equal(updates.at(-1), false, mode);
    assert(alarms.includes('bb-keepalive'), mode);
    assert.deepEqual(injected, [7], mode);
    if (mode !== 'closed') assert.deepEqual(ui, ['badge', 'state'], mode);
  }
});

test('extension updates restore only the previously enabled window and preserve its grant', async () => {
  const { chromeObj, controller, state, startWorker, injected } = createUpdateHarness();
  await controller.setWindowEnabled(7, 'Workspace', true);
  const grant = state.enabledWindow;
  await chromeObj.storage.session.clear();
  const updated = startWorker();
  await updated.controller.restoreEnabledWindow();
  assert.equal(
    updated.state.enabledWindow,
    null,
    'ordinary worker startup cannot read local grants'
  );
  await updated.controller.restoreEnabledWindowAfterUpdate();
  assert.deepEqual(updated.state.enabledWindow, grant);
  assert.deepEqual((await chromeObj.storage.session.get('enabledWindow')).enabledWindow, grant);
  assert.deepEqual(injected, [7, 7]);
  await updated.controller.setWindowEnabled(7, 'Workspace', false);
  await chromeObj.storage.session.clear();
  const disabled = startWorker();
  await disabled.controller.restoreEnabledWindowAfterUpdate();
  assert.equal(disabled.state.enabledWindow, null, 'disable removes the update backup');
});

test('updates do not restore a closed window and browser startup clears the local grant', async () => {
  const { chromeObj, controller, startWorker, windows } = createUpdateHarness();
  await controller.setWindowEnabled(7, 'Workspace', true);
  await chromeObj.storage.session.clear();
  windows.delete(7);
  const updated = startWorker();
  await updated.controller.restoreEnabledWindowAfterUpdate();
  assert.equal(updated.state.enabledWindow, null);
  assert.equal((await chromeObj.storage.local.get('enabledWindow')).enabledWindow, undefined);
  await updated.controller.setWindowEnabled(8, 'Other', true);
  await chromeObj.storage.session.clear();
  const restarted = startWorker();
  await restarted.controller.restoreEnabledWindow();
  assert.equal(restarted.state.enabledWindow, null);
  await restarted.controller.clearEnabledWindowOnBrowserStartup();
  await restarted.controller.restoreEnabledWindowAfterUpdate();
  assert.equal(restarted.state.enabledWindow, null);
  assert.equal((await chromeObj.storage.local.get('enabledWindow')).enabledWindow, undefined);
  assert.equal((await chromeObj.storage.session.get('enabledWindow')).enabledWindow, undefined);
});

test('browser startup cancels an in-flight update restore before access is advertised', async () => {
  const { chromeObj, controller, startWorker, updates } = createUpdateHarness();
  await controller.setWindowEnabled(7, 'Workspace', true);
  await chromeObj.storage.session.clear();
  updates.length = 0;
  const gate = createDeferred();
  let readStarted = false;
  chromeObj.windows.get = (async () => {
    readStarted = true;
    await gate.promise;
    return { id: 7, focused: true, alwaysOnTop: false, incognito: false };
  }) as typeof chromeObj.windows.get;
  const updated = startWorker();
  const restore = updated.controller.restoreEnabledWindowAfterUpdate();
  await waitFor(() => readStarted);
  const startup = updated.controller.clearEnabledWindowOnBrowserStartup();
  gate.resolve();
  await Promise.all([restore, startup]);
  assert.equal(updated.state.enabledWindow, null);
  assert.equal(updates.includes(true), false);
  assert.equal((await chromeObj.storage.local.get('enabledWindow')).enabledWindow, undefined);
});

test('window closure removes both session and update access copies', async () => {
  const { chromeObj, controller, state } = createUpdateHarness();
  await controller.setWindowEnabled(7, 'Workspace', true);
  await controller.handleTabRemoved(31, { windowId: 7, isWindowClosing: true });
  assert.equal(state.enabledWindow, null);
  assert.equal((await chromeObj.storage.local.get('enabledWindow')).enabledWindow, undefined);
  assert.equal((await chromeObj.storage.session.get('enabledWindow')).enabledWindow, undefined);
});

test('enabled-window switches revoke access, tear down the prior window, and serialize', async () => {
  const state = createExtensionState();
  setExtensionState(state);
  state.enabledWindow = { windowId: 1, title: 'One', enabledAt: 1 };
  const firstClear = createDeferred();
  const secondClear = createDeferred();
  const clearedWindows: number[] = [];
  const injectedWindows: number[] = [];
  const accessUpdates: boolean[] = [];
  const cancelledWindows: number[] = [];
  const chromeObj = createChromeFake() as unknown as typeof globalThis.chrome;
  const controller = createWindowSessionController(state, chromeObj, {
    sendAccessUpdate(enabled) {
      accessUpdates.push(enabled);
    },
    async injectContentScriptsForWindow(windowId) {
      injectedWindows.push(windowId);
    },
    async primeTabConsoleCapture() {},
    async clearWindowBridgeState(windowId) {
      clearedWindows.push(windowId);
      if (windowId === 1) await firstClear.promise;
      if (windowId === 2) await secondClear.promise;
    },
    cancelNavigationWaitsForWindow(windowId) {
      cancelledWindows.push(windowId);
    },
    async appendActionLogEntry() {},
    async refreshActionIndicators() {},
    async updateActionIndicatorForTab() {},
    async emitUiState() {},
    isRestrictedAutomationUrl() {
      return false;
    },
  });

  const switchToTwo = controller.setWindowEnabled(2, 'Two', true);
  const switchToThree = controller.setWindowEnabled(3, 'Three', true);
  await waitFor(() => clearedWindows.length === 1);

  assert.equal(state.enabledWindow, null);
  assert.deepEqual(clearedWindows, [1]);
  assert.deepEqual(cancelledWindows, [1]);
  assert.deepEqual(injectedWindows, []);
  assert.deepEqual(accessUpdates, [false]);

  firstClear.resolve();
  await waitFor(() => clearedWindows.length === 2);
  assert.equal(state.enabledWindow, null);
  assert.deepEqual(clearedWindows, [1, 2]);
  assert.deepEqual(cancelledWindows, [1, 2]);
  assert.deepEqual(injectedWindows, [2]);

  secondClear.resolve();
  await Promise.all([switchToTwo, switchToThree]);
  const finalEnabledWindow = state.enabledWindow as { windowId: number } | null;
  assert.equal(finalEnabledWindow?.windowId, 3);
  assert.deepEqual(injectedWindows, [2, 3]);
  assert.deepEqual(accessUpdates, [false, true, false, true]);

  await controller.setWindowEnabled(3, 'Three', false);
  assert.equal(state.enabledWindow, null);
  assert.deepEqual(clearedWindows, [1, 2, 3]);
  assert.deepEqual(cancelledWindows, [1, 2, 3]);
  assert.deepEqual(accessUpdates, [false, true, false, true, false]);
});

test('enabling a requested window records a scoped access confirmation activity', async () => {
  const state = createExtensionState();
  setExtensionState(state);
  state.requestedAccessWindowId = 7;
  const activities: Array<{
    method: string;
    tabId?: number | null;
    url?: string;
    ok: boolean;
    summary: string;
  }> = [];
  const chromeObj = createChromeFake() as unknown as typeof globalThis.chrome;
  const controller = createWindowSessionController(state, chromeObj, {
    sendAccessUpdate() {},
    async injectContentScriptsForWindow() {},
    async primeTabConsoleCapture() {},
    async clearWindowBridgeState() {},
    cancelNavigationWaitsForWindow() {},
    async appendActionLogEntry(entry) {
      activities.push(entry);
    },
    async refreshActionIndicators() {},
    async updateActionIndicatorForTab() {},
    async emitUiState() {},
    isRestrictedAutomationUrl() {
      return false;
    },
  });

  await controller.setWindowEnabled(7, 'Requested window', true, {
    tabId: 31,
    url: 'https://example.com/requested',
  });

  assert.deepEqual(activities, [
    {
      method: 'access.confirmed',
      tabId: 31,
      url: 'https://example.com/requested',
      ok: true,
      summary: 'Window access request confirmed.',
    },
  ]);

  await controller.setWindowEnabled(7, 'Requested window', false);
  await controller.setWindowEnabled(7, 'Requested window', true, {
    tabId: 31,
    url: 'https://example.com/requested',
  });
  assert.equal(activities.length, 1);
});

test('UI revocation is serialized, rejects a newer grant, and preserves another window access prompt', async () => {
  const state = createExtensionState();
  setExtensionState(state);
  state.enabledWindow = { windowId: 7, title: 'Original', enabledAt: 123 };
  const chromeObj = createChromeFake() as unknown as typeof chrome;
  const cleared: number[] = [];
  const updates: boolean[] = [];
  const controller = createWindowSessionController(state, chromeObj, {
    sendAccessUpdate(enabled) {
      updates.push(enabled);
    },
    async injectContentScriptsForWindow() {},
    async primeTabConsoleCapture() {},
    async clearWindowBridgeState(windowId) {
      cleared.push(windowId);
    },
    cancelNavigationWaitsForWindow() {},
    async appendActionLogEntry() {},
    async refreshActionIndicators() {},
    async updateActionIndicatorForTab() {},
    async emitUiState() {},
    isRestrictedAutomationUrl() {
      return false;
    },
  });
  const reenabled = controller.setWindowEnabled(7, 'New grant', true);
  const staleDisable = controller.disableWindowAccess(7, 123);
  const staleAssertion = assert.rejects(staleDisable, /access changed/);
  await reenabled;
  await staleAssertion;
  assert.equal(state.enabledWindow?.windowId, 7);
  assert.equal(cleared.length, 0);
  state.requestedAccessWindowId = 8;
  const access = state.enabledWindow!;
  await controller.disableWindowAccess(access.windowId, access.enabledAt);
  assert.equal(state.enabledWindow, null);
  assert.equal(state.requestedAccessWindowId, 8, 'another panel access prompt is unaffected');
  assert.deepEqual(cleared, [7]);
  assert.deepEqual(updates, [true, false]);
  await controller.disableWindowAccess(access.windowId, access.enabledAt);
  assert.deepEqual(cleared, [7], 'already revoked grants are idempotent');
});

test('a restored grant recreates a lost keepalive alarm without resetting a live one', async () => {
  const { chromeObj, controller, startWorker } = createUpdateHarness();
  await controller.setWindowEnabled(7, 'Test', true);
  const created: string[] = [];
  let existing: chrome.alarms.Alarm | undefined;
  chromeObj.alarms.get = (async () => existing) as unknown as typeof chrome.alarms.get;
  chromeObj.alarms.create = (async (name: string) => {
    created.push(name);
  }) as unknown as typeof chrome.alarms.create;

  await startWorker().controller.restoreEnabledWindow();
  assert.equal(created.length, 1);
  existing = { name: created[0] } as chrome.alarms.Alarm;
  await startWorker().controller.restoreEnabledWindow();
  assert.equal(created.length, 1);
});

test('a sleeping tab does not keep access from turning on, off or being restored', async (t) => {
  useVirtualTime(t);
  const { chromeObj, controller, state, deps, updates, startWorker } = createUpdateHarness();
  // Chrome never settles a script sent to a tab the browser put to sleep.
  chromeObj.tabs.query = async () => [{ id: 41, windowId: 7 } as chrome.tabs.Tab];
  deps.primeTabConsoleCapture = () => new Promise(() => {});

  await finish(controller.setWindowEnabled(7, 'Workspace', true));
  assert.equal(state.enabledWindow?.windowId, 7);
  await finish(
    controller.setWindowEnabled(7, 'Workspace', true, {
      tabId: 41,
      url: 'https://example.com/',
      scope: 'tab',
    })
  );
  assert.equal(state.enabledWindow?.tabId, 41);
  await finish(controller.setWindowEnabled(7, 'Workspace', false));
  assert.equal(state.enabledWindow, null);
  assert.deepEqual(updates, [true, false, true, false]);

  await finish(controller.setWindowEnabled(7, 'Workspace', true));
  await chromeObj.storage.session.clear();
  const updated = startWorker();
  await finish(updated.controller.restoreEnabledWindowAfterUpdate());
  assert.equal(updated.state.enabledWindow?.windowId, 7);
  await finish(updated.controller.setWindowEnabled(7, 'Workspace', false));
  assert.equal(updated.state.enabledWindow, null, 'later transitions are not stuck behind it');
});

test('capture never starts after the access it belongs to has ended', async (t) => {
  useVirtualTime(t);
  for (const scope of ['tab', 'window'] as const) {
    const { chromeObj, controller, deps, startWorker } = createUpdateHarness();
    chromeObj.tabs.get = async (id) =>
      ({ id, windowId: 7, url: 'https://example.com/' }) as chrome.tabs.Tab;
    chromeObj.tabs.query = async () => [
      { id: 41, windowId: 7, url: 'https://example.com/' } as chrome.tabs.Tab,
    ];
    await finish(
      controller.setWindowEnabled(
        7,
        'Workspace',
        true,
        scope === 'tab' ? { tabId: 41, url: 'https://example.com/', scope } : undefined
      )
    );

    // After a worker restart the page is asleep: Chrome holds its scripts.
    const sent: string[] = [];
    const checks: Array<((tabId: number) => boolean) | undefined> = [];
    const capture = async (
      _id: number,
      _chrome: typeof chrome,
      _reset?: boolean,
      mayStart?: (tabId: number) => boolean
    ) => {
      checks.push(mayStart);
      if (mayStart?.(41)) sent.push('start capture');
      await new Promise(() => {});
    };
    deps.primeTabConsoleCapture = capture;
    deps.ensureContentScript = () => new Promise(() => {});
    deps.injectContentScriptsForWindow = () => new Promise(() => {});
    deps.clearWindowBridgeState = async () => {
      sent.push('stop capture');
    };
    const restarted = startWorker();
    await restarted.controller.restoreEnabledWindow();
    const priming = restarted.controller.primeEnabledWindowInstrumentation();
    await waitFor(() => sent.length > 0);
    assert.equal(checks.at(-1)?.(41), true);
    await finish(restarted.controller.setWindowEnabled(7, 'Workspace', false));
    assert.deepEqual(sent, ['start capture', 'stop capture'], scope);
    // Work that was still on its way when access ended must not go through.
    assert.equal(checks.at(-1)?.(41), false);
    await finish(priming);

    // Turning access on gives up on a sleeping page after a moment. A reset
    // that comes later would drop output the new grant has already collected.
    await finish(
      restarted.controller.setWindowEnabled(
        7,
        'Workspace',
        true,
        scope === 'tab' ? { tabId: 41, url: 'https://example.com/', scope } : undefined
      )
    );
    assert.equal(sent.at(-1), 'start capture');
    assert.equal(checks.at(-1)?.(41), false);
  }
});

test('preparation does not start capture in a tab that left meanwhile', async (t) => {
  useVirtualTime(t);
  const { chromeObj, controller, deps, state } = createUpdateHarness();
  chromeObj.tabs.query = async () => [{ id: 42, windowId: 7 } as chrome.tabs.Tab];
  let mayStart: ((tabId: number) => boolean) | undefined;
  deps.primeTabConsoleCapture = async (_tabId, _chrome, _reset, check) => {
    mayStart = check;
    await new Promise(() => {});
  };
  const enabling = controller.setWindowEnabled(7, 'Workspace', true);
  await waitFor(() => mayStart !== undefined);
  assert.equal(state.enabledWindow, null);
  assert.equal(controller.getTabGrant(42, 7)?.windowId, 7);
  assert.equal(controller.getTabGrant(42, 8), null);
  assert.equal(controller.mayHoldCapture(7), true);
  assert.equal(controller.mayHoldCapture(8), false);
  controller.handleTabDetached(41);
  controller.handleTabAttached(41, 8);
  controller.handleTabDetached(42);
  assert.equal(controller.handleTabAttached(42, 7)?.windowId, 7);
  assert.equal(controller.handleTabAttached(51, 7), null);
  assert.equal(controller.getTabGrant(51, 7), null);
  assert.equal(mayStart?.(41), false);
  assert.equal(mayStart?.(42), true);
  await finish(enabling);
  assert.equal(controller.handleTabAttached(42, 7), null);
  assert.equal(mayStart?.(42), false);
  await controller.setWindowEnabled(7, 'Workspace', false);
  assert.equal(controller.getTabGrant(42, 7), null);
  assert.equal(controller.mayHoldCapture(7), false);
});

test('an extension update restores access only once it is stored and its tab still there', async () => {
  for (const during of ['nothing', 'tab closes', 'write fails', 'browser starts'] as const) {
    for (const scope of ['tab', 'window'] as const) {
      const { chromeObj, windows, updates, controller, startWorker } = createUpdateHarness();
      await controller.setWindowEnabled(
        7,
        'Workspace',
        true,
        scope === 'tab' ? { tabId: 41, url: 'https://example.com/', scope } : undefined
      );
      const { local, session } = chromeObj.storage;
      await session.clear();
      updates.length = 0;
      const { state, controller: updated } = startWorker();
      const set = session.set.bind(session) as (items: Record<string, unknown>) => Promise<void>;
      let event: Promise<void> | undefined;
      Reflect.set(session, 'set', async (items: Record<string, unknown>) => {
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(state.enabledWindow, null, 'nothing can use access that is not stored yet');
        if (during === 'write fails') throw new Error('Storage is full');
        if (during === 'tab closes') {
          chromeObj.tabs.get = async () => Promise.reject(new Error('No tab'));
          windows.delete(7);
          event = updated.handleTabRemoved(41, { windowId: 7, isWindowClosing: true });
        }
        if (during === 'browser starts') event = updated.clearEnabledWindowOnBrowserStartup();
        await set(items);
      });
      const restored = updated.restoreEnabledWindowAfterUpdate();
      if (during === 'write fails') await assert.rejects(restored, /Storage is full/u);
      else await restored;
      await event;

      const what = `${during}, ${scope}`;
      assert.equal(state.enabledWindow !== null, during === 'nothing', what);
      assert.equal(updates.includes(true), during === 'nothing', what);
      const stored = await session.get('enabledWindow');
      assert.equal(stored.enabledWindow !== undefined, during === 'nothing', what);
      // After a failed write, the next update can still restore it.
      const kept = await local.get('enabledWindow');
      const mayRestore = during === 'nothing' || during === 'write fails';
      assert.equal(kept.enabledWindow !== undefined, mayRestore, what);
    }
  }
});

test('pages record for the same owner until access ends or its target changes', async () => {
  for (const scope of ['tab', 'window'] as const) {
    const { chromeObj, controller, deps, state } = createUpdateHarness();
    chromeObj.tabs.query = async () => [{ id: 41, windowId: 7 } as chrome.tabs.Tab];
    const prepared: Array<number | null> = [];
    deps.primeTabConsoleCapture = async (_tabId, _chrome, _reset, _mayStart, grant) => {
      prepared.push(grant ? getCaptureOwner(grant) : null);
    };
    const other = scope === 'tab' ? 'window' : 'tab';
    const enable = async (target: 'tab' | 'window') => {
      const context = { tabId: 41, url: 'https://example.com/', scope: 'tab' as const };
      await controller.setWindowEnabled(
        7,
        'Workspace',
        true,
        target === 'tab' ? context : undefined
      );
      assert(state.enabledWindow);
      const owner = getCaptureOwner(state.enabledWindow);
      assert.equal(prepared.at(-1), owner);
      const { enabledWindow } = await chromeObj.storage.session.get('enabledWindow');
      const restored = normalizeStoredEnabledWindow(enabledWindow);
      assert.deepEqual(restored, state.enabledWindow);
      return { owner, enabledAt: state.enabledWindow.enabledAt };
    };
    const first = await enable(scope);
    const renewed = await enable(scope);
    const again = await enable(scope);
    assert(first.enabledAt < renewed.enabledAt && renewed.enabledAt < again.enabledAt);
    assert.deepEqual([renewed.owner, again.owner], [first.owner, first.owner]);

    // A renewal that fails leaves the access that was on, and its owner.
    const get = { tabs: chromeObj.tabs.get, windows: chromeObj.windows.get };
    const gone = async () => {
      throw new Error('gone');
    };
    Object.assign(chromeObj.tabs, { get: gone });
    Object.assign(chromeObj.windows, { get: gone });
    await assert.rejects(enable(scope), /closed or moved/u);
    assert.equal(prepared.at(-1), first.owner);
    assert.equal(state.enabledWindow && getCaptureOwner(state.enabledWindow), first.owner);
    Object.assign(chromeObj.tabs, { get: get.tabs });
    Object.assign(chromeObj.windows, { get: get.windows });

    const switched = await enable(other);
    const back = await enable(scope);
    await controller.setWindowEnabled(7, 'Workspace', false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const anew = await enable(scope);
    assert.equal(new Set([first, switched, back, anew].map(({ owner }) => owner)).size, 4);
  }
});

test('a target that closes while Chrome is still answering for it gets no access', async () => {
  for (const scope of ['tab', 'window'] as const) {
    for (const update of [false, true]) {
      for (const closing of ['target', 'another'] as const) {
        const { chromeObj, updates, controller, startWorker } = createUpdateHarness();
        const context =
          scope === 'tab' ? { tabId: 41, url: 'https://example.com/', scope } : undefined;
        if (update) await controller.setWindowEnabled(7, 'Workspace', true, context);
        const { local, session } = chromeObj.storage;
        await session.clear();
        updates.length = 0;
        const worker = startWorker();
        const answer = createDeferred();
        let asked = false;
        const lookup = async (id: number) => {
          asked = true;
          await answer.promise;
          return { id, windowId: 7, url: 'https://example.com/' };
        };
        if (scope === 'tab') chromeObj.tabs.get = lookup as never;
        else chromeObj.windows.get = lookup as never;
        const operation = update
          ? worker.controller.restoreEnabledWindowAfterUpdate()
          : worker.controller.setWindowEnabled(7, 'Workspace', true, context);
        const refused = closing === 'target' && !update;
        const outcome = refused ? assert.rejects(operation, /closed or moved/u) : operation;
        await waitFor(() => asked);
        // Another tab of the same window, or another window.
        const other =
          scope === 'tab'
            ? { tabId: 42, windowId: 7, isWindowClosing: false }
            : { tabId: 51, windowId: 8, isWindowClosing: true };
        const { tabId, ...removal } =
          closing === 'target'
            ? { tabId: 41, windowId: 7, isWindowClosing: scope === 'window' }
            : other;
        await worker.controller.handleTabRemoved(tabId, removal);
        answer.resolve();
        await outcome;

        const what = `${scope}, ${update ? 'update' : 'enable'}, ${closing}`;
        const on = closing === 'another';
        assert.equal(worker.state.enabledWindow !== null, on, what);
        assert.equal(updates.includes(true), on, what);
        for (const area of [local, session])
          assert.equal((await area.get('enabledWindow')).enabledWindow !== undefined, on, what);
      }
    }
  }
});

test('a missing window ends its own access, never that of another window', async () => {
  for (const mode of ['switched before', 'switch queued', 'switched after'] as const) {
    const { chromeObj, controller, state, deps, updates } = createUpdateHarness();
    const alarms: string[] = [];
    chromeObj.alarms.create = (async (name: string) => void alarms.push(`create ${name}`)) as never;
    chromeObj.alarms.clear = (async (name: string) => void alarms.push(`clear ${name}`)) as never;
    await controller.setWindowEnabled(7, 'Workspace', true);
    const lookup = createDeferred();
    const cleanup = createDeferred();
    const cleaned: number[] = [];
    deps.clearWindowBridgeState = async (windowId) => {
      cleaned.push(windowId);
      if (mode === 'switched after') await cleanup.promise;
    };
    const get = chromeObj.windows.get.bind(chromeObj.windows);
    chromeObj.windows.get = (async (windowId: number) => {
      if (windowId !== 7) return get(windowId);
      await lookup.promise;
      throw new Error('No window with id: 7.');
    }) as never;
    const cleared = controller.clearEnabledWindowIfGone();
    const enableOther = () => controller.setWindowEnabled(8, 'Other', true);

    if (mode === 'switched before') {
      await enableOther();
      lookup.resolve();
      assert.equal(await cleared, false);
    } else if (mode === 'switch queued') {
      // Storing a new title keeps the switch waiting while the window is found gone.
      const { session } = chromeObj.storage;
      const titleStored = createDeferred();
      const removed = createDeferred();
      const set = session.set.bind(session) as (items: unknown) => Promise<void>;
      const remove = session.remove.bind(session) as (key: string) => Promise<void>;
      Reflect.set(session, 'set', async (items: unknown) => {
        const stored = set(items);
        await titleStored.promise;
        await stored;
      });
      Reflect.set(session, 'remove', async (key: string) => {
        const done = remove(key);
        await removed.promise;
        await done;
      });
      const tab = { id: 41, windowId: 7, active: true } as chrome.tabs.Tab;
      const titled = controller.handleTabUpdated(41, { title: 'New title' }, tab);
      const switched = enableOther();
      lookup.resolve();
      await waitFor(() => state.enabledWindow === null);
      titleStored.resolve();
      await titled;
      await switched;
      removed.resolve();
      assert.equal(await cleared, true);
    } else {
      lookup.resolve();
      assert.equal(await cleared, true);
      const switched = enableOther();
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(state.enabledWindow, null, 'the cleanup is still running');
      cleanup.resolve();
      await switched;
    }
    // Runs after everything queued so far.
    await controller.disableWindowAccess(7, 1).catch(() => {});
    assert.equal(state.enabledWindow?.windowId, 8, mode);
    assert.equal(
      ((await chromeObj.storage.session.get('enabledWindow')).enabledWindow as { windowId: number })
        .windowId,
      8,
      mode
    );
    assert.equal(updates.at(-1), true, mode);
    assert.deepEqual(cleaned, [7], mode);
    assert.equal(alarms.at(-1), 'create bb-keepalive', mode);
  }
});
