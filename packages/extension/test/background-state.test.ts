import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createChromeEvent,
  createChromeFake,
  createStorageArea,
  type ChromeFake,
  type FakeChromeEvent,
  type FakeStorageArea,
} from '../../../tests/_helpers/chromeFake.ts';
import {
  loadBackground,
  type FakeRuntimePort,
  type LoadBackgroundOptions,
} from '../../../tests/_helpers/loadBackground.ts';
import { createMessagePortPair } from '../../../tests/_helpers/messagePort.ts';
import { BridgeError, createRequest, ERROR_CODES } from '../../../protocol/src/index.js';
import {
  createExtensionState,
  NATIVE_SETUP_RETRY_ALARM,
  normalizeActionLogEntry,
  reportAsyncError,
  setExtensionState,
  toFailureResponse,
} from '../src/background-state.js';
import type { ActionLogEntry } from '../src/background-state.js';
import { DEVELOPMENT_RELOAD_ALARM } from '../src/background-development.js';
import { getErrorMessageWithCauses } from '../src/background-helpers.js';
import { getAccessSettingsSnapshot } from '../src/access-settings.js';

type EnabledWindow = {
  windowId: number;
  title?: string;
  enabledAt: number;
};

type BackgroundState = {
  accessSettings: import('../src/access-settings.js').AccessSettings;
  accessSettingsRevision: string;
  nativePort?: FakeRuntimePort | null;
  enabledWindow: EnabledWindow | null;
  requestedAccessWindowId: number | null;
  requestedAccessPopupWindowId: number | null;
};

type CurrentTabState = {
  tabId: number;
  windowId: number;
  title: string;
  url: string;
  enabled: boolean;
  accessRequested: boolean;
  restricted: boolean;
};

type BackgroundModule = Record<string, unknown> & {
  getStateForTest: () => BackgroundState;
  getCurrentTabState: () => Promise<CurrentTabState | null>;
  getTabState: (tabId: number | null) => Promise<CurrentTabState | null>;
  clearEnabledWindowIfGone: () => Promise<boolean>;
  rollbackAllPatchesForTab: (tabId: number) => Promise<void>;
  clearTabBridgeState: (tabId: number) => Promise<void>;
  clearWindowBridgeState: (windowId: number) => Promise<void>;
  isWindowEnabled: (windowId: number) => boolean;
  isAccessRequestedWindow: (windowId: number) => boolean;
  clearRequestedAccessWindow: (windowId?: number) => void;
  clearRequestedAccessPopupWindow: (windowId?: number) => void;
  isTabEnabled: (tabId: number) => Promise<boolean>;
  isAccessRequestedTab: (tabId: number) => Promise<boolean>;
  updateActionIndicatorForTab: (tabId: number) => Promise<void>;
};

type StateChrome = ChromeFake & {
  runtime: ChromeFake['runtime'] & {
    onConnect: FakeChromeEvent;
  };
  tabs: ChromeFake['tabs'] & {
    onUpdated: FakeChromeEvent;
    onRemoved: FakeChromeEvent;
  };
  windows: Record<string, unknown> & {
    onRemoved: FakeChromeEvent;
  };
  storage: Record<string, unknown> & {
    session: FakeStorageArea;
  };
};

type LoadedStateBackground = {
  chrome: StateChrome;
  module: BackgroundModule;
};

type ExecuteScriptCall = chrome.scripting.ScriptInjection<unknown[], unknown> & {
  args?: unknown[];
};

type BridgeMessage = Record<string, unknown> & {
  params?: Record<string, unknown>;
};

type ActionDetails = Record<string, unknown> & {
  tabId?: number;
  title?: string;
  text?: string;
};

type BufferState = {
  entries: unknown[];
  dropped: number;
};

async function loadStateBackground(
  options: LoadBackgroundOptions = {}
): Promise<LoadedStateBackground> {
  return (await loadBackground(options)) as unknown as LoadedStateBackground;
}

function createNativePort(messages: unknown[]): FakeRuntimePort {
  return {
    postMessage(message: unknown) {
      messages.push(message);
    },
    disconnect() {},
    onMessage: createChromeEvent(),
    onDisconnect: createChromeEvent(),
    name: 'native',
  };
}

test('background state normalizes action log entries and rejects malformed values', () => {
  assert.equal(normalizeActionLogEntry(null), null);
  assert.equal(normalizeActionLogEntry({ id: 'missing-method' }), null);

  assert.deepEqual(
    normalizeActionLogEntry({
      id: 'entry-1',
      at: '12',
      method: 'dom.query',
      source: 'unknown',
      mcpEra: 'modern',
      tabId: '7',
      url: 42,
      ok: false,
      summary: 123,
      responseBytes: '64',
      approxTokens: '12',
      imageApproxTokens: '4',
      costClass: 'extreme',
      imageBytes: '12',
      summaryBytes: '8',
      summaryTokens: '2',
      summaryCostClass: 'heavy',
      debuggerBacked: true,
      overBudget: true,
      hasScreenshot: true,
      nodeCount: '3',
      continuationHint: 99,
    }),
    {
      id: 'entry-1',
      at: 12,
      method: 'dom.query',
      source: '',
      mcpEra: null,
      tabId: null,
      url: '',
      ok: false,
      summary: '',
      responseBytes: 64,
      approxTokens: 16,
      costClass: 'extreme',
      imageBytes: 12,
      summaryBytes: 8,
      summaryTokens: 2,
      summaryCostClass: 'heavy',
      debuggerBacked: true,
      overBudget: true,
      hasScreenshot: true,
      nodeCount: null,
      continuationHint: null,
      severity: 'info',
      sensitiveAccess: null,
    }
  );

  assert.equal(
    normalizeActionLogEntry({
      id: 'entry-modern',
      method: 'dom.query',
      source: 'mcp',
      mcpEra: 'modern',
    })?.mcpEra,
    'modern'
  );
});

test('action log normalization preserves only valid ping kinds on health checks', () => {
  for (const pingKind of ['diagnostic', 'lightweight'] as const) {
    assert.equal(
      normalizeActionLogEntry({ id: 'ping', method: 'health.ping', pingKind })?.pingKind,
      pingKind
    );
  }
  for (const pingKind of [undefined, null, true, 'unknown']) {
    assert.equal(
      normalizeActionLogEntry({ id: 'ping', method: 'health.ping', pingKind })?.pingKind,
      undefined
    );
  }
  assert.equal(
    normalizeActionLogEntry({ id: 'query', method: 'dom.query', pingKind: 'diagnostic' })?.pingKind,
    undefined
  );
});

test('stored activity preserves safe caller attribution and strips incidental fields', () => {
  const entry = { id: 'caller-history', method: 'dom.query', source: 'cli' };
  assert.deepEqual(
    normalizeActionLogEntry({
      ...entry,
      caller: {
        name: 'OpenCode',
        source: 'environment',
        signal: 'OPENCODE',
        token: 'private-secret',
      },
    })?.caller,
    { name: 'OpenCode', source: 'environment', signal: 'OPENCODE' }
  );
  assert.equal(
    normalizeActionLogEntry({ ...entry, caller: { name: '<unsafe>', source: 'mcp' } })?.caller,
    undefined
  );
  assert.equal(
    normalizeActionLogEntry({ ...entry, source: '', caller: { name: 'Agent', source: 'mcp' } })
      ?.caller,
    undefined
  );
});

test('background state maps thrown errors to bridge failures', () => {
  const request = createRequest({ id: 'req-state-failure', method: 'dom.query' });
  const bridgeFailure = toFailureResponse(
    request,
    new BridgeError(ERROR_CODES.ACCESS_DENIED, 'Denied by test', { reason: 'test' })
  );
  const staleFailure = toFailureResponse(request, new Error('Element reference is stale.'));
  const tabMismatchFailure = toFailureResponse(request, new Error('No tab with id: 7.'));

  assert.equal(bridgeFailure.ok, false);
  assert.equal(bridgeFailure.error.code, ERROR_CODES.ACCESS_DENIED);
  assert.deepEqual(bridgeFailure.error.details, { reason: 'test' });
  assert.equal(staleFailure.ok, false);
  assert.equal(staleFailure.error.code, ERROR_CODES.ELEMENT_STALE);
  assert.equal(tabMismatchFailure.ok, false);
  assert.equal(tabMismatchFailure.error.code, ERROR_CODES.TAB_MISMATCH);
});

test('background state reportAsyncError suppresses tab mismatch and logs other errors', () => {
  const originalError = console.error;
  const logged: unknown[] = [];
  console.error = (error?: unknown) => {
    logged.push(error);
  };

  try {
    reportAsyncError(new Error('No tab with id: 9.'));
    reportAsyncError(new Error('unexpected failure'));
  } finally {
    console.error = originalError;
  }

  assert.equal(logged.length, 1);
  assert.match(logged[0] instanceof Error ? logged[0].message : String(logged[0]), /unexpected/);
});

test('background state singleton initializes lazily for direct state helpers', () => {
  const state = createExtensionState();
  state.requestedAccessWindowId = 10;
  state.requestedAccessPopupWindowId = 11;
  setExtensionState(state);

  const moduleState = createExtensionState();
  moduleState.requestedAccessWindowId = 20;
  setExtensionState(moduleState);

  assert.equal(moduleState.requestedAccessWindowId, 20);
});

async function flushAsyncWork(count = 6): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await Promise.resolve();
  }
}

async function waitForCondition(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (predicate()) {
      return;
    }
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.equal(predicate(), true);
}

function createBufferedExecuteScript(
  consoleBuffers: Map<number, BufferState>,
  networkBuffers: Map<number, BufferState>,
  executeScriptCalls: ExecuteScriptCall[]
): (details: ExecuteScriptCall) => Promise<Array<{ result: unknown }>> {
  return async function executeScript(details: ExecuteScriptCall) {
    executeScriptCalls.push(details);
    const tabId = details.target?.tabId;
    const shouldClear = details.args?.[0] === true;
    const source = String(details.func);

    if (typeof tabId !== 'number') {
      return [];
    }

    if (source.includes('__bb_console_buffer')) {
      const state = consoleBuffers.get(tabId) ?? { entries: [], dropped: 0 };
      const result = {
        entries: [...state.entries],
        dropped: state.dropped,
      };
      if (shouldClear) {
        consoleBuffers.set(tabId, { entries: [], dropped: 0 });
      }
      return [{ result }];
    }

    if (source.includes('__bb_network_buffer')) {
      const state = networkBuffers.get(tabId) ?? { entries: [], dropped: 0 };
      const result = {
        entries: [...state.entries],
        dropped: state.dropped,
      };
      if (shouldClear) {
        networkBuffers.set(tabId, { entries: [], dropped: 0 });
      }
      return [{ result }];
    }

    return [];
  };
}

test('background state scope.set_enabled enables and disables the requested current window', async () => {
  const nativeMessages: unknown[] = [];
  const alarmCreates: Record<string, unknown>[] = [];
  const keepaliveCreates = () => alarmCreates.filter((alarm) => alarm.name === 'bb-keepalive');
  const alarmClears: string[] = [];
  const portPair = createMessagePortPair({ leftName: 'ui-sidepanel', rightName: 'agent' });
  const chrome = createChromeFake({
    runtime: {
      connectNative() {
        return createNativePort(nativeMessages);
      },
    },
    tabs: {
      async query(queryInfo: chrome.tabs.QueryInfo = {}) {
        if (queryInfo.active && queryInfo.lastFocusedWindow) {
          return [
            {
              id: 31,
              windowId: 8,
              title: 'Current Window',
              url: 'https://example.com/current',
              status: 'complete',
            },
          ];
        }
        if (queryInfo.windowId === 8) {
          return [
            {
              id: 31,
              windowId: 8,
              title: 'Current Window',
              url: 'https://example.com/current',
              status: 'complete',
            },
          ];
        }
        return [];
      },
      async get(tabId: number) {
        assert.equal(tabId, 31);
        return {
          id: 31,
          windowId: 8,
          title: 'Current Window',
          url: 'https://example.com/current',
          status: 'complete',
        };
      },
      async sendMessage(_tabId: number, message: BridgeMessage) {
        return message.type === 'bridge.ping' ? { ok: true } : { patches: [] };
      },
    },
    alarms: {
      async create(name: string, info: chrome.alarms.AlarmCreateInfo) {
        alarmCreates.push({ name, ...info });
      },
      async clear(name: string) {
        alarmClears.push(name);
        return true;
      },
    },
  });
  const loaded = await loadStateBackground({
    chrome,
    query: `test-background-state-set-current-window-enabled-${Date.now()}`,
  });

  loaded.chrome.runtime.onConnect.dispatch(portPair.left.port);
  await flushAsyncWork();

  const state = loaded.module.getStateForTest();
  state.requestedAccessWindowId = 8;

  portPair.left.dispatchMessage({ type: 'scope.set_enabled', enabled: true });
  await flushAsyncWork();
  await waitForCondition(() => keepaliveCreates().length === 1);

  assert.equal(state.requestedAccessWindowId, null);
  assert.equal(state.enabledWindow?.windowId, 8);
  assert.equal(state.enabledWindow?.title, 'Current Window');
  assert.deepEqual(loaded.chrome.storage.session.snapshot().enabledWindow, state.enabledWindow);
  assert.deepEqual(keepaliveCreates(), [{ name: 'bb-keepalive', periodInMinutes: 0.5 }]);
  assert.equal(
    nativeMessages.some(
      (message) =>
        typeof message === 'object' &&
        message !== null &&
        'type' in message &&
        message.type === 'host.access_update' &&
        'accessEnabled' in message &&
        message.accessEnabled === true
    ),
    true
  );

  const enabledAt = state.enabledWindow?.enabledAt;
  portPair.left.dispatchMessage({ type: 'scope.set_enabled', enabled: true });
  await flushAsyncWork();
  await waitForCondition(() => keepaliveCreates().length === 2);

  assert.equal(state.enabledWindow?.windowId, 8);
  assert.equal(typeof state.enabledWindow?.enabledAt, 'number');
  assert.equal((state.enabledWindow?.enabledAt ?? 0) >= (enabledAt ?? 0), true);
  assert.equal(keepaliveCreates().length, 2);

  portPair.left.dispatchMessage({ type: 'scope.set_enabled', enabled: false });
  await flushAsyncWork();
  await waitForCondition(() => alarmClears.includes('bb-keepalive'));

  assert.equal(state.enabledWindow, null);
  assert.equal(loaded.chrome.storage.session.snapshot().enabledWindow, undefined);
  assert.deepEqual(alarmClears, [NATIVE_SETUP_RETRY_ALARM, 'bb-keepalive']);
  assert.deepEqual(
    alarmCreates.filter((alarm) => alarm.name === DEVELOPMENT_RELOAD_ALARM),
    [{ name: DEVELOPMENT_RELOAD_ALARM, periodInMinutes: 1 }]
  );
  assert.equal(
    nativeMessages.some(
      (message) =>
        typeof message === 'object' &&
        message !== null &&
        'type' in message &&
        message.type === 'host.access_update' &&
        'accessEnabled' in message &&
        message.accessEnabled === false
    ),
    true
  );
});

test('background state scope.set_enabled surfaces tab mismatch and ignores disabling a different window', async () => {
  const nativeMessages: unknown[] = [];
  const alarmClears: string[] = [];
  const portPair = createMessagePortPair({ leftName: 'ui-popup', rightName: 'agent' });
  const chrome = createChromeFake({
    runtime: {
      connectNative() {
        return createNativePort(nativeMessages);
      },
    },
    tabs: {
      async query(queryInfo: chrome.tabs.QueryInfo = {}) {
        if (queryInfo.active && queryInfo.lastFocusedWindow) {
          return [{ id: 45, windowId: 3 }];
        }
        if (queryInfo.windowId === 9) {
          return [
            {
              id: 91,
              windowId: 9,
              title: 'Enabled Window',
              url: 'https://example.com/enabled',
              status: 'complete',
            },
          ];
        }
        return [];
      },
      async get(tabId: number) {
        if (tabId === 45) {
          return {
            id: 45,
            windowId: 3,
            title: 'Different Window',
            url: 'https://example.com/different',
          };
        }
        if (tabId === 91) {
          return {
            id: 91,
            windowId: 9,
            title: 'Enabled Window',
            url: 'https://example.com/enabled',
          };
        }
        throw new Error(`No tab with id: ${tabId}.`);
      },
    },
    alarms: {
      async clear(name: string) {
        alarmClears.push(name);
        return true;
      },
    },
  });
  const loaded = await loadStateBackground({
    chrome,
    query: `test-background-state-set-current-window-error-${Date.now()}`,
  });

  const state = loaded.module.getStateForTest();
  state.enabledWindow = {
    windowId: 9,
    title: 'Enabled Window',
    enabledAt: 12,
  };

  loaded.chrome.runtime.onConnect.dispatch(portPair.left.port);
  await flushAsyncWork();

  portPair.left.dispatchMessage({ type: 'scope.set_enabled', enabled: true });
  await flushAsyncWork();

  assert.deepEqual(portPair.left.postedMessages.at(-1), {
    type: 'toggle.error',
    error: 'No active tab available',
  });
  assert.deepEqual(state.enabledWindow, {
    windowId: 9,
    title: 'Enabled Window',
    enabledAt: 12,
  });

  portPair.left.dispatchMessage({ type: 'scope.set_enabled', tabId: 45, enabled: false });
  await flushAsyncWork();
  await flushAsyncWork();

  assert.deepEqual(state.enabledWindow, {
    windowId: 9,
    title: 'Enabled Window',
    enabledAt: 12,
  });
  assert.deepEqual(alarmClears, [NATIVE_SETUP_RETRY_ALARM]);
  assert.equal(
    nativeMessages.some(
      (message) =>
        typeof message === 'object' &&
        message !== null &&
        'type' in message &&
        message.type === 'host.access_update' &&
        'accessEnabled' in message &&
        message.accessEnabled === false
    ),
    false
  );
});

test('background state getCurrentTabState returns null when the active tab is incomplete', async () => {
  const chrome = createChromeFake({
    tabs: {
      async query(queryInfo: chrome.tabs.QueryInfo = {}) {
        if (Object.keys(queryInfo).length === 0) {
          return [];
        }
        assert.deepEqual(queryInfo, {
          active: true,
          lastFocusedWindow: true,
        });
        return [
          {
            id: 14,
            windowId: 3,
          },
        ];
      },
    },
  });
  const loaded = await loadStateBackground({
    chrome,
    query: `test-background-state-current-tab-null-${Date.now()}`,
  });

  assert.equal(await loaded.module.getCurrentTabState(), null);
});

test('background state getCurrentTabState reflects enabled, requested, and restricted flags', async () => {
  const chrome = createChromeFake({
    tabs: {
      async query(queryInfo: chrome.tabs.QueryInfo = {}) {
        if (Object.keys(queryInfo).length === 0) {
          return [];
        }
        assert.deepEqual(queryInfo, {
          active: true,
          lastFocusedWindow: true,
        });
        return [
          {
            id: 27,
            windowId: 8,
            title: 'Extensions',
            url: 'chrome://extensions',
          },
        ];
      },
    },
  });
  const loaded = await loadStateBackground({
    chrome,
    query: `test-background-state-current-tab-flags-${Date.now()}`,
  });

  const state = loaded.module.getStateForTest();
  state.requestedAccessWindowId = 8;

  assert.deepEqual(await loaded.module.getCurrentTabState(), {
    tabId: 27,
    windowId: 8,
    title: 'Extensions',
    url: 'chrome://extensions',
    enabled: false,
    accessRequested: true,
    restricted: true,
  });
});

test('background state getTabState returns null for missing tab ids and failed lookups', async () => {
  const requestedTabIds: number[] = [];
  const chrome = createChromeFake({
    tabs: {
      async get(tabId: number) {
        requestedTabIds.push(tabId);
        throw new Error(`No tab with id: ${tabId}.`);
      },
    },
  });
  const loaded = await loadStateBackground({
    chrome,
    query: `test-background-state-get-tab-null-${Date.now()}`,
  });

  assert.equal(await loaded.module.getTabState(null), null);
  assert.equal(await loaded.module.getTabState(99), null);
  assert.deepEqual(requestedTabIds, [99]);
});

test('background state getTabState returns the UI shape for a specific tab', async () => {
  const chrome = createChromeFake({
    tabs: {
      async get(tabId: number) {
        assert.equal(tabId, 64);
        return {
          id: 64,
          windowId: 12,
          title: 'Docs',
          url: 'https://example.com/docs',
        };
      },
    },
  });
  const loaded = await loadStateBackground({
    chrome,
    query: `test-background-state-get-tab-shape-${Date.now()}`,
  });

  const state = loaded.module.getStateForTest();
  state.enabledWindow = {
    windowId: 12,
    title: 'Workspace',
    enabledAt: 1,
  };

  assert.deepEqual(await loaded.module.getTabState(64), {
    tabId: 64,
    windowId: 12,
    title: 'Docs',
    url: 'https://example.com/docs',
    enabled: true,
    accessRequested: false,
    restricted: false,
  });
});

test('background state clearEnabledWindowIfGone returns false when no window is enabled', async () => {
  const loaded = await loadStateBackground({
    query: `test-background-state-clear-enabled-window-empty-${Date.now()}`,
  });

  assert.equal(await loaded.module.clearEnabledWindowIfGone(), false);
});

test('background state clearEnabledWindowIfGone keeps the enabled window when it still exists', async () => {
  const requestedWindowIds: number[] = [];
  const chrome = createChromeFake({
    windows: {
      async get(windowId: number) {
        requestedWindowIds.push(windowId);
        return { id: windowId };
      },
    },
  });
  const loaded = await loadStateBackground({
    chrome,
    query: `test-background-state-clear-enabled-window-present-${Date.now()}`,
  });

  const state = loaded.module.getStateForTest();
  state.enabledWindow = {
    windowId: 19,
    title: 'Workspace',
    enabledAt: 5,
  };
  await loaded.chrome.storage.session.set({ enabledWindow: state.enabledWindow });

  assert.equal(await loaded.module.clearEnabledWindowIfGone(), false);
  assert.deepEqual(requestedWindowIds, [19]);
  assert.deepEqual(state.enabledWindow, {
    windowId: 19,
    title: 'Workspace',
    enabledAt: 5,
  });
  assert.deepEqual(loaded.chrome.storage.session.snapshot().enabledWindow, {
    windowId: 19,
    title: 'Workspace',
    enabledAt: 5,
  });
});

test('background state clearEnabledWindowIfGone clears missing windows and sends an access update', async () => {
  const nativeMessages: unknown[] = [];
  const chrome = createChromeFake({
    runtime: {
      connectNative() {
        return createNativePort(nativeMessages);
      },
    },
    windows: {
      async get(windowId: number) {
        assert.equal(windowId, 21);
        throw new Error('No window with id: 21.');
      },
    },
  });
  const loaded = await loadStateBackground({
    chrome,
    query: `test-background-state-clear-enabled-window-missing-${Date.now()}`,
  });

  const state = loaded.module.getStateForTest();
  state.enabledWindow = {
    windowId: 21,
    title: 'Workspace',
    enabledAt: 6,
  };
  await loaded.chrome.storage.session.set({ enabledWindow: state.enabledWindow });

  assert.equal(await loaded.module.clearEnabledWindowIfGone(), true);
  const accessUpdates = () =>
    nativeMessages.filter(
      (message) => (message as { type?: string }).type === 'host.access_update'
    );
  await waitForCondition(() => accessUpdates().length > 0);
  assert.equal(state.enabledWindow, null);
  assert.equal(loaded.chrome.storage.session.snapshot().enabledWindow, undefined);
  assert.deepEqual(accessUpdates().at(-1), {
    type: 'host.access_update',
    accessEnabled: false,
    accessSettings: getAccessSettingsSnapshot(loaded.module.getStateForTest()),
    enabledWindow: null,
  });
});

test('background state clearEnabledWindowIfGone retries transient window lookup failures once', async () => {
  let windowGetCalls = 0;
  const chrome = createChromeFake({
    windows: {
      async get(windowId: number) {
        windowGetCalls += 1;
        assert.equal(windowId, 23);
        if (windowGetCalls === 1) {
          throw new Error('Transient lookup failure');
        }
        return { id: windowId };
      },
    },
  });
  const loaded = await loadStateBackground({
    chrome,
    query: `test-background-state-clear-enabled-window-retry-${Date.now()}`,
  });

  const state = loaded.module.getStateForTest();
  state.enabledWindow = {
    windowId: 23,
    title: 'Workspace',
    enabledAt: 7,
  };
  await loaded.chrome.storage.session.set({ enabledWindow: state.enabledWindow });

  assert.equal(await loaded.module.clearEnabledWindowIfGone(), false);
  assert.equal(windowGetCalls, 2);
  assert.deepEqual(state.enabledWindow, {
    windowId: 23,
    title: 'Workspace',
    enabledAt: 7,
  });
  assert.deepEqual(loaded.chrome.storage.session.snapshot().enabledWindow, {
    windowId: 23,
    title: 'Workspace',
    enabledAt: 7,
  });
});

test('background state rollbackAllPatchesForTab only rolls back tracked patch ids', async () => {
  const sentMessages: Array<{ tabId: number; message: BridgeMessage }> = [];
  const rollbackPatchIds: string[] = [];
  const chrome = createChromeFake({
    tabs: {
      async sendMessage(tabId: number, message: BridgeMessage) {
        sentMessages.push({ tabId, message });

        if (message.type === 'bridge.ping') {
          return { ok: true };
        }

        if (message.type === 'bridge.execute' && message.method === 'patch.list') {
          return {
            patches: [
              { patchId: 'patch-1' },
              { patchId: '' },
              null,
              { patchId: 'patch-2' },
              { patchId: 42 },
            ],
          };
        }

        if (message.type === 'bridge.execute' && message.method === 'patch.rollback') {
          const params = message.params ?? {};
          rollbackPatchIds.push(String(params.patchId));
          return { ok: true };
        }

        return null;
      },
    },
  });
  const loaded = await loadStateBackground({
    chrome,
    query: `test-background-state-rollback-all-patches-${Date.now()}`,
  });

  await loaded.module.rollbackAllPatchesForTab(61);

  assert.deepEqual(rollbackPatchIds, ['patch-2', 'patch-1']);
  assert.deepEqual(
    sentMessages.map(({ tabId, message }) => ({
      tabId,
      type: message.type,
      method: message.method,
    })),
    [
      { tabId: 61, type: 'bridge.ping', method: undefined },
      { tabId: 61, type: 'bridge.execute', method: 'dom.outline.clear' },
      { tabId: 61, type: 'bridge.execute', method: 'patch.list' },
      { tabId: 61, type: 'bridge.execute', method: 'patch.rollback' },
      { tabId: 61, type: 'bridge.execute', method: 'patch.rollback' },
    ]
  );
});

test('background state clearTabBridgeState clears tracked patches and bridge buffers', async () => {
  const patchIdsByTab = new Map([[62, ['patch-a', 'patch-b']]]);
  const consoleBuffers = new Map([
    [
      62,
      {
        entries: [{ level: 'log', args: ['hello'], ts: 1 }],
        dropped: 2,
      },
    ],
  ]);
  const networkBuffers = new Map([
    [
      62,
      {
        entries: [
          {
            method: 'GET',
            url: 'https://example.com/data',
            status: 200,
            duration: 8,
            type: 'fetch',
            ts: 2,
            size: 12,
          },
        ],
        dropped: 1,
      },
    ],
  ]);
  const executeScriptCalls: ExecuteScriptCall[] = [];
  const chrome = createChromeFake({
    tabs: {
      async sendMessage(tabId: number, message: BridgeMessage) {
        if (message.type === 'bridge.ping') {
          return { ok: true };
        }

        if (message.type === 'bridge.execute' && message.method === 'patch.list') {
          return {
            patches: (patchIdsByTab.get(tabId) ?? []).map((patchId) => ({ patchId })),
          };
        }

        if (message.type === 'bridge.execute' && message.method === 'patch.rollback') {
          const params = message.params ?? {};
          const patchId = params.patchId;
          if (typeof patchId === 'string') {
            patchIdsByTab.set(
              tabId,
              (patchIdsByTab.get(tabId) ?? []).filter((candidate) => candidate !== patchId)
            );
          }
          return { ok: true };
        }

        return null;
      },
    },
    scripting: {
      executeScript: createBufferedExecuteScript(
        consoleBuffers,
        networkBuffers,
        executeScriptCalls
      ),
    },
  });
  const loaded = await loadStateBackground({
    chrome,
    query: `test-background-state-clear-tab-bridge-${Date.now()}`,
  });

  await loaded.module.clearTabBridgeState(62);

  assert.deepEqual(patchIdsByTab.get(62), []);
  assert.deepEqual(consoleBuffers.get(62), { entries: [], dropped: 0 });
  assert.deepEqual(networkBuffers.get(62), { entries: [], dropped: 0 });
  assert.deepEqual(
    executeScriptCalls.map((details) => ({
      tabId: details.target?.tabId,
      world: details.world,
      clear: details.args?.[0],
    })),
    [
      { tabId: 62, world: 'MAIN', clear: true },
      { tabId: 62, world: 'MAIN', clear: true },
      { tabId: 62, world: undefined, clear: undefined },
    ]
  );
});

test('background state clearTabBridgeState swallows recoverable instrumentation errors', async () => {
  const executeScriptCalls: ExecuteScriptCall[] = [];
  const chrome = createChromeFake({
    tabs: {
      async sendMessage(_tabId: number, message: BridgeMessage) {
        if (message.type === 'bridge.ping') {
          return { ok: true };
        }

        if (message.type === 'bridge.execute' && message.method === 'patch.list') {
          throw new Error('No tab with id: 63.');
        }

        return null;
      },
    },
    scripting: {
      async executeScript(details: ExecuteScriptCall) {
        executeScriptCalls.push(details);
        const source = String(details.func);
        if (source.includes('__bb_console_buffer')) {
          throw new Error('Cannot access contents of url "chrome://extensions".');
        }
        throw new Error('Cannot script this page');
      },
    },
  });
  const loaded = await loadStateBackground({
    chrome,
    query: `test-background-state-clear-tab-recoverable-${Date.now()}`,
  });

  await assert.doesNotReject(loaded.module.clearTabBridgeState(63));
  assert.deepEqual(
    executeScriptCalls.map((details) => ({
      tabId: details.target?.tabId,
      clear: details.args?.[0],
    })),
    [
      { tabId: 63, clear: true },
      { tabId: 63, clear: true },
      { tabId: 63, clear: undefined },
    ]
  );
});

test('background state clearWindowBridgeState clears sibling tabs before reporting per-tab failures', async () => {
  const patchIdsByTab = new Map([
    [71, ['patch-1']],
    [73, ['patch-3']],
  ]);
  const consoleBuffers = new Map([
    [71, { entries: [{ level: 'log', args: ['tab-71'], ts: 1 }], dropped: 0 }],
    [73, { entries: [{ level: 'warn', args: ['tab-73'], ts: 2 }], dropped: 1 }],
  ]);
  const networkBuffers = new Map([
    [
      71,
      {
        entries: [
          {
            method: 'GET',
            url: 'https://example.com/one',
            status: 200,
            duration: 4,
            type: 'fetch',
            ts: 3,
            size: 10,
          },
        ],
        dropped: 0,
      },
    ],
    [
      73,
      {
        entries: [
          {
            method: 'POST',
            url: 'https://example.com/two',
            status: 500,
            duration: 9,
            type: 'xhr',
            ts: 4,
            size: 20,
          },
        ],
        dropped: 2,
      },
    ],
  ]);
  const executeScriptCalls: ExecuteScriptCall[] = [];
  const chrome = createChromeFake({
    tabs: {
      async query(queryInfo: chrome.tabs.QueryInfo = {}) {
        if (Object.keys(queryInfo).length === 0) {
          return [];
        }
        assert.deepEqual(queryInfo, { windowId: 9 });
        return [
          { id: 71, url: 'https://example.com/one' },
          { id: 72, url: 'chrome://settings' },
          { id: null, url: 'https://example.com/no-id' },
          { id: 73, url: 'https://example.com/two' },
        ];
      },
      async sendMessage(tabId: number, message: BridgeMessage) {
        if (message.type === 'bridge.ping') {
          return { ok: true };
        }

        if (tabId === 73 && message.type === 'bridge.execute' && message.method === 'patch.list') {
          throw new Error('Patch enumeration failed');
        }

        if (message.type === 'bridge.execute' && message.method === 'patch.list') {
          return {
            patches: (patchIdsByTab.get(tabId) ?? []).map((patchId) => ({ patchId })),
          };
        }

        if (message.type === 'bridge.execute' && message.method === 'patch.rollback') {
          const params = message.params ?? {};
          const patchId = params.patchId;
          if (typeof patchId === 'string') {
            patchIdsByTab.set(
              tabId,
              (patchIdsByTab.get(tabId) ?? []).filter((candidate) => candidate !== patchId)
            );
          }
          return { ok: true };
        }

        return null;
      },
    },
    scripting: {
      executeScript: createBufferedExecuteScript(
        consoleBuffers,
        networkBuffers,
        executeScriptCalls
      ),
    },
  });
  const loaded = await loadStateBackground({
    chrome,
    query: `test-background-state-clear-window-bridge-${Date.now()}`,
  });

  await assert.rejects(loaded.module.clearWindowBridgeState(9), (error: unknown) => {
    assert(error instanceof AggregateError);
    assert.match(
      getErrorMessageWithCauses(error),
      /Could not roll back page changes for tab \d+: Patch enumeration failed/
    );
    return true;
  });

  assert.deepEqual(patchIdsByTab.get(71), []);
  assert.deepEqual(consoleBuffers.get(71), { entries: [], dropped: 0 });
  assert.deepEqual(networkBuffers.get(71), { entries: [], dropped: 0 });
  assert.deepEqual(patchIdsByTab.get(73), ['patch-3']);
  assert.deepEqual(consoleBuffers.get(73), { entries: [], dropped: 0 });
  assert.deepEqual(networkBuffers.get(73), { entries: [], dropped: 0 });
  assert.deepEqual(
    executeScriptCalls.map((details) => details.target?.tabId).sort(),
    [71, 71, 71, 73, 73, 73]
  );
});

test('background state persists enabled-window title updates and refreshes action state', async () => {
  const executeScriptCalls: ExecuteScriptCall[] = [];
  const badgeTextCalls: ActionDetails[] = [];
  const titleCalls: ActionDetails[] = [];
  const chrome = createChromeFake({
    tabs: {
      async get(tabId: number) {
        assert.equal(tabId, 41);
        return {
          id: 41,
          windowId: 7,
          title: 'Updated title',
          url: 'https://example.com/page',
          status: 'complete',
        };
      },
    },
    action: {
      async setBadgeText(details: ActionDetails) {
        badgeTextCalls.push(details);
      },
      async setTitle(details: ActionDetails) {
        titleCalls.push(details);
      },
    },
    scripting: {
      async executeScript(details: ExecuteScriptCall) {
        executeScriptCalls.push(details);
        return [];
      },
    },
  });
  const loaded = await loadStateBackground({
    chrome,
    query: `test-background-state-updated-${Date.now()}`,
  });

  const state = loaded.module.getStateForTest();
  state.enabledWindow = {
    windowId: 7,
    title: 'Original title',
    enabledAt: 1,
  };

  loaded.chrome.tabs.onUpdated.dispatch(
    41,
    {
      title: 'Updated title',
      status: 'complete',
    },
    {
      id: 41,
      windowId: 7,
      title: 'Updated title',
      url: 'https://example.com/page',
      status: 'complete',
    }
  );
  await flushAsyncWork();
  await waitForCondition(() => executeScriptCalls.length === 1);
  await waitForCondition(
    () =>
      titleCalls.some(
        (call) => call.tabId === 41 && call.title === 'Browser Bridge is enabled for this window.'
      ) && badgeTextCalls.some((call) => call.tabId === 41 && call.text === 'AI')
  );

  assert.deepEqual(state.enabledWindow, {
    windowId: 7,
    title: 'Updated title',
    enabledAt: 1,
  });
  assert.deepEqual(loaded.chrome.storage.session.snapshot().enabledWindow, {
    windowId: 7,
    title: 'Updated title',
    enabledAt: 1,
  });
  assert.equal(executeScriptCalls.length, 1);
  assert.deepEqual(executeScriptCalls[0].target, { tabId: 41 });
  assert.equal(executeScriptCalls[0].world, 'MAIN');
  assert.equal(
    titleCalls.some(
      (call) => call.tabId === 41 && call.title === 'Browser Bridge is enabled for this window.'
    ),
    true
  );
  assert.equal(
    badgeTextCalls.some((call) => call.tabId === 41 && call.text === 'AI'),
    true
  );
});

test('background state ignores tab updates that do not affect UI state', async () => {
  const executeScriptCalls: ExecuteScriptCall[] = [];
  const badgeTextCalls: ActionDetails[] = [];
  const titleCalls: ActionDetails[] = [];
  const chrome = createChromeFake({
    tabs: {
      async get(tabId: number) {
        assert.equal(tabId, 42);
        return {
          id: 42,
          windowId: 7,
          title: 'Original title',
          url: 'https://example.com/idle',
          status: 'complete',
        };
      },
    },
    action: {
      async setBadgeText(details: ActionDetails) {
        badgeTextCalls.push(details);
      },
      async setTitle(details: ActionDetails) {
        titleCalls.push(details);
      },
    },
    scripting: {
      async executeScript(details: ExecuteScriptCall) {
        executeScriptCalls.push(details);
        return [];
      },
    },
  });
  const loaded = await loadStateBackground({
    chrome,
    query: `test-background-state-ignored-update-${Date.now()}`,
  });

  const state = loaded.module.getStateForTest();
  state.enabledWindow = {
    windowId: 7,
    title: 'Original title',
    enabledAt: 2,
  };

  loaded.chrome.tabs.onUpdated.dispatch(
    42,
    {
      favIconUrl: 'https://example.com/favicon.ico',
    },
    {
      id: 42,
      windowId: 7,
      title: 'Original title',
      url: 'https://example.com/idle',
      status: 'complete',
    }
  );
  await flushAsyncWork();

  assert.deepEqual(state.enabledWindow, {
    windowId: 7,
    title: 'Original title',
    enabledAt: 2,
  });
  assert.equal(loaded.chrome.storage.session.snapshot().enabledWindow, undefined);
  assert.deepEqual(executeScriptCalls, []);
  assert.deepEqual(titleCalls, []);
  assert.deepEqual(badgeTextCalls, []);
});

test('background state clears enabled access and updates the action when the enabled window closes', async () => {
  const nativeMessages: unknown[] = [];
  const badgeTextCalls: ActionDetails[] = [];
  const titleCalls: ActionDetails[] = [];
  const chrome = createChromeFake({
    runtime: {
      connectNative() {
        return createNativePort(nativeMessages);
      },
    },
    tabs: {
      async get() {
        throw new Error('No tab with id: 52.');
      },
    },
    action: {
      async setBadgeText(details: ActionDetails) {
        badgeTextCalls.push(details);
      },
      async setTitle(details: ActionDetails) {
        titleCalls.push(details);
      },
    },
  });
  const loaded = await loadStateBackground({
    chrome,
    query: `test-background-state-removed-${Date.now()}`,
  });

  const state = loaded.module.getStateForTest();
  state.enabledWindow = {
    windowId: 7,
    title: 'Workspace',
    enabledAt: 9,
  };
  state.requestedAccessWindowId = 7;
  await loaded.chrome.storage.session.set({ enabledWindow: state.enabledWindow });

  loaded.chrome.tabs.onRemoved.dispatch(52, {
    windowId: 7,
    isWindowClosing: true,
  });
  await waitForCondition(() => titleCalls.length > 0 && badgeTextCalls.length > 0);

  assert.equal(state.enabledWindow, null);
  assert.equal(state.requestedAccessWindowId, null);
  assert.equal(loaded.chrome.storage.session.snapshot().enabledWindow, undefined);
  assert.deepEqual(titleCalls.at(-1), {
    tabId: 52,
    title: 'Browser Bridge',
  });
  assert.deepEqual(badgeTextCalls.at(-1), { tabId: 52, text: '' });
  const accessUpdates = nativeMessages.filter(
    (message) => (message as { type?: string }).type === 'host.access_update'
  );
  assert.deepEqual(accessUpdates.at(-1), {
    type: 'host.access_update',
    accessEnabled: false,
    accessSettings: getAccessSettingsSnapshot(loaded.module.getStateForTest()),
    enabledWindow: null,
  });
});

test('Chrome tab removal deletes its persisted activity while preserving sibling history', async () => {
  const entries = [7, 8].map((tabId) => {
    const entry = normalizeActionLogEntry({
      id: `tab-${tabId}`,
      tabId,
      method: 'dom.query',
      summary: `History ${tabId}`,
    });
    assert.ok(entry);
    return entry;
  });
  const session = createStorageArea({ actionLog: entries });
  const openTabs = new Set([7, 8]);
  const chrome = createChromeFake({
    storage: { session },
    tabs: {
      async query() {
        return [...openTabs].map((id) => ({ id, windowId: 2, url: 'https://example.test/' }));
      },
      async get(tabId: number) {
        if (!openTabs.has(tabId)) throw new Error('Tab was closed');
        return { id: tabId, windowId: 2, url: 'https://example.test/' };
      },
    },
  });
  const loaded = await loadStateBackground({ chrome });
  const state = loaded.module.getStateForTest() as BackgroundState & {
    actionLog: ActionLogEntry[];
  };
  await waitForCondition(() => state.actionLog.some((entry) => entry.id === 'tab-7'));
  openTabs.delete(7);
  loaded.chrome.tabs.onRemoved.dispatch(7, { windowId: 2, isWindowClosing: false });
  await waitForCondition(() => {
    const persisted = session.snapshot().actionLog;
    return (
      Array.isArray(persisted) && !persisted.some((entry: ActionLogEntry) => entry.tabId === 7)
    );
  });
  assert.equal(
    state.actionLog.some((entry) => entry.tabId === 7),
    false
  );
  assert.ok(state.actionLog.some((entry) => entry.id === 'tab-8'));
  assert.ok(
    (session.snapshot().actionLog as ActionLogEntry[]).some((entry) => entry.id === 'tab-8')
  );
});

test('background state only clears the requested access popup for the matching window', async () => {
  const loaded = await loadStateBackground({
    query: `test-background-state-popup-window-${Date.now()}`,
  });

  const state = loaded.module.getStateForTest();
  state.requestedAccessPopupWindowId = 91;

  loaded.chrome.windows.onRemoved.dispatch(44);
  assert.equal(state.requestedAccessPopupWindowId, 91);

  loaded.chrome.windows.onRemoved.dispatch(91);
  assert.equal(state.requestedAccessPopupWindowId, null);
});

test('background state window and requested-access predicates reflect live state', async () => {
  const loaded = await loadStateBackground({
    query: `test-background-state-predicates-${Date.now()}`,
  });

  const state = loaded.module.getStateForTest();
  state.enabledWindow = {
    windowId: 12,
    title: 'Workspace',
    enabledAt: 3,
  };
  state.requestedAccessWindowId = 34;
  state.requestedAccessPopupWindowId = 55;

  assert.equal(loaded.module.isWindowEnabled(12), true);
  assert.equal(loaded.module.isWindowEnabled(99), false);
  assert.equal(loaded.module.isAccessRequestedWindow(34), true);
  assert.equal(loaded.module.isAccessRequestedWindow(35), false);

  loaded.module.clearRequestedAccessWindow(99);
  assert.equal(state.requestedAccessWindowId, 34);

  loaded.module.clearRequestedAccessWindow(34);
  assert.equal(state.requestedAccessWindowId, null);

  state.requestedAccessWindowId = 88;
  loaded.module.clearRequestedAccessWindow();
  assert.equal(state.requestedAccessWindowId, null);

  loaded.module.clearRequestedAccessPopupWindow(44);
  assert.equal(state.requestedAccessPopupWindowId, 55);

  loaded.module.clearRequestedAccessPopupWindow(55);
  assert.equal(state.requestedAccessPopupWindowId, null);

  state.requestedAccessPopupWindowId = 77;
  loaded.module.clearRequestedAccessPopupWindow();
  assert.equal(state.requestedAccessPopupWindowId, null);
});

test('background state tab-level predicates handle enabled, requested, and missing tabs', async () => {
  const chrome = createChromeFake({
    tabs: {
      async get(tabId: number) {
        if (tabId === 12) {
          return { id: 12, windowId: 7 };
        }
        if (tabId === 20) {
          return { id: 20, windowId: 9 };
        }
        throw new Error(`No tab with id: ${tabId}.`);
      },
    },
  });
  const loaded = await loadStateBackground({
    chrome,
    query: `test-background-state-tab-predicates-${Date.now()}`,
  });

  const state = loaded.module.getStateForTest();
  state.enabledWindow = {
    windowId: 7,
    title: 'Enabled',
    enabledAt: 1,
  };
  state.requestedAccessWindowId = 9;

  assert.equal(await loaded.module.isTabEnabled(12), true);
  assert.equal(await loaded.module.isTabEnabled(20), false);
  assert.equal(await loaded.module.isTabEnabled(404), false);

  assert.equal(await loaded.module.isAccessRequestedTab(20), true);
  assert.equal(await loaded.module.isAccessRequestedTab(12), false);
  assert.equal(await loaded.module.isAccessRequestedTab(404), false);
});

test('background state updateActionIndicatorForTab marks enabled tabs', async () => {
  const badgeBackgroundCalls: ActionDetails[] = [];
  const badgeTextColorCalls: ActionDetails[] = [];
  const badgeTextCalls: ActionDetails[] = [];
  const titleCalls: ActionDetails[] = [];
  const chrome = createChromeFake({
    tabs: {
      async get(tabId: number) {
        assert.equal(tabId, 17);
        return {
          id: 17,
          windowId: 4,
          url: 'https://example.com/app',
        };
      },
    },
    action: {
      async setBadgeBackgroundColor(details: ActionDetails) {
        badgeBackgroundCalls.push(details);
      },
      async setBadgeTextColor(details: ActionDetails) {
        badgeTextColorCalls.push(details);
      },
      async setBadgeText(details: ActionDetails) {
        badgeTextCalls.push(details);
      },
      async setTitle(details: ActionDetails) {
        titleCalls.push(details);
      },
    },
  });
  const loaded = await loadStateBackground({
    chrome,
    query: `test-background-state-action-enabled-${Date.now()}`,
  });

  loaded.module.getStateForTest().enabledWindow = {
    windowId: 4,
    title: 'App',
    enabledAt: 1,
  };

  await loaded.module.updateActionIndicatorForTab(17);

  assert.deepEqual(badgeBackgroundCalls, [{ tabId: 17, color: '#787878' }]);
  assert.deepEqual(badgeTextColorCalls, [{ tabId: 17, color: '#ffffff' }]);
  assert.deepEqual(titleCalls, [
    {
      tabId: 17,
      title: 'Browser Bridge is enabled for this window.',
    },
  ]);
  assert.deepEqual(badgeTextCalls, [{ tabId: 17, text: 'AI' }]);
});

test('background state updateActionIndicatorForTab marks requested restricted tabs and swallows tab mismatch', async () => {
  const badgeBackgroundCalls: ActionDetails[] = [];
  const badgeTextColorCalls: ActionDetails[] = [];
  const badgeTextCalls: ActionDetails[] = [];
  const titleCalls: ActionDetails[] = [];
  const chrome = createChromeFake({
    tabs: {
      async get(tabId: number) {
        if (tabId === 21) {
          return {
            id: 21,
            windowId: 6,
            url: 'chrome://settings',
          };
        }
        if (tabId === 22) {
          return {
            id: 22,
            windowId: 11,
            url: 'https://example.com/request',
          };
        }
        throw new Error(`No tab with id: ${tabId}.`);
      },
    },
    action: {
      async setBadgeBackgroundColor(details: ActionDetails) {
        badgeBackgroundCalls.push(details);
      },
      async setBadgeTextColor(details: ActionDetails) {
        badgeTextColorCalls.push(details);
      },
      async setBadgeText(details: ActionDetails) {
        if (details.tabId === 23) {
          throw new Error('No tab with id: 23');
        }
        badgeTextCalls.push(details);
      },
      async setTitle(details: ActionDetails) {
        titleCalls.push(details);
      },
    },
  });
  const loaded = await loadStateBackground({
    chrome,
    query: `test-background-state-action-requested-restricted-${Date.now()}`,
  });

  const state = loaded.module.getStateForTest();
  state.enabledWindow = {
    windowId: 6,
    title: 'Settings',
    enabledAt: 1,
  };

  await loaded.module.updateActionIndicatorForTab(21);
  assert.deepEqual(badgeBackgroundCalls.at(-1), { tabId: 21, color: '#e07020' });
  assert.deepEqual(badgeTextColorCalls.at(-1), { tabId: 21, color: '#ffffff' });
  assert.deepEqual(titleCalls.at(-1), {
    tabId: 21,
    title: 'Browser Bridge is enabled, but this page cannot be interacted with.',
  });
  assert.deepEqual(badgeTextCalls.at(-1), { tabId: 21, text: '!' });

  state.enabledWindow = null;
  state.requestedAccessWindowId = 11;

  await loaded.module.updateActionIndicatorForTab(22);
  assert.deepEqual(badgeBackgroundCalls.at(-1), { tabId: 22, color: '#f2cf2f' });
  assert.deepEqual(badgeTextColorCalls.at(-1), { tabId: 22, color: '#000000' });
  assert.deepEqual(titleCalls.at(-1), {
    tabId: 22,
    title:
      'Agent requested Browser Bridge access for this window. Click to open Browser Bridge, then click Enable.',
  });
  assert.deepEqual(badgeTextCalls.at(-1), { tabId: 22, text: '!' });

  await assert.doesNotReject(loaded.module.updateActionIndicatorForTab(23));
  assert.equal(
    badgeBackgroundCalls.some((details) => details.tabId === 23),
    true
  );
  assert.equal(
    titleCalls.some((details) => details.tabId === 23 && details.title === 'Browser Bridge'),
    true
  );
  assert.equal(
    badgeTextCalls.some((details) => details.tabId === 23),
    false
  );
});
