import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createChromeEvent,
  createChromeFake,
  createStorageArea,
  type FakeChromeEvent,
} from '../../../tests/_helpers/chromeFake.ts';
import { loadBackground, type LoadedBackground } from '../../../tests/_helpers/loadBackground.ts';
import { createMessagePortPair } from '../../../tests/_helpers/messagePort.ts';
import { createRequest, createSuccess } from '../../../protocol/src/index.js';
import { DEFAULT_ACCESS_SETTINGS } from '../src/access-settings.js';

type SetupStatus = {
  mcpClients?: unknown[];
  skillTargets?: unknown[];
};

type NativePort = {
  postMessage: (message: unknown) => void;
  disconnect: () => void;
  onMessage: FakeChromeEvent;
  onDisconnect: FakeChromeEvent;
  name: string;
};

type HostBridgeRequestMessage = {
  type?: string;
  request?: {
    id?: string;
    method?: string;
  };
};

type SetupInstallRequestMessage = {
  type: 'host.bridge_request';
  request: {
    id: string;
    method: 'setup.install';
    params: {
      action: string;
      kind: string;
      target: string;
    };
  };
};

type ActionLogEntry = {
  id: string;
  at: number;
  method: string;
  source: string;
  tabId: number | null;
  url: string;
  ok: boolean;
  summary: string;
  responseBytes: number;
  approxTokens: number;
  imageApproxTokens: number;
  costClass: string;
  imageBytes: number;
  summaryBytes: number;
  summaryTokens: number;
  summaryCostClass: string;
  debuggerBacked: boolean;
  overBudget: boolean;
  hasScreenshot: boolean;
  nodeCount: number | null;
  continuationHint: string | null;
};

type StateSyncMessage = {
  type: 'state.sync';
  state: Record<string, unknown> & {
    setupInstallPendingKey?: string | null;
    setupInstallError?: string | null;
    actionLog: ActionLogEntry[];
  };
};

type TestBackgroundState = {
  nativePort: NativePort | null;
  nativeUpdateSupported?: boolean;
  uiPorts: Map<object, { scopeTabId?: number }>;
  actionLog: ActionLogEntry[];
  setupStatus: { mcpClients: unknown[]; skillTargets: unknown[] } | null;
  setupStatusPending: boolean;
  setupStatusPendingRequestId: string | null;
  setupStatusUpdatedAt: number;
  setupStatusError: string | null;
  setupInstallPendingRequestId: string | null;
  setupInstallPendingAction: { action: string; kind: string; target: string } | null;
  setupInstallPendingKey: string | null;
  setupInstallError: string | null;
  enabledWindow: { windowId: number; title: string; enabledAt: number } | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function getBackgroundState(loaded: LoadedBackground): TestBackgroundState {
  return loaded.module.getStateForTest() as unknown as TestBackgroundState;
}

function getRuntimeOnConnect(loaded: LoadedBackground): FakeChromeEvent {
  return loaded.chrome.runtime.onConnect as unknown as FakeChromeEvent;
}

function createNativePort(
  messages: unknown[],
  setupStatus: SetupStatus = {},
  healthResultExtras: Record<string, unknown> = {}
): NativePort {
  const onMessage = createChromeEvent();
  return {
    postMessage(message: unknown) {
      messages.push(message);
      const candidate: HostBridgeRequestMessage = isRecord(message) ? message : {};
      const request = candidate.request;
      if (
        candidate.type === 'host.bridge_request' &&
        request?.method === 'setup.get_status' &&
        typeof request.id === 'string'
      ) {
        const requestId = request.id;
        queueMicrotask(() => {
          onMessage.dispatch({
            type: 'host.setup_status.response',
            requestId,
            status: {
              mcpClients: setupStatus.mcpClients ?? [],
              skillTargets: setupStatus.skillTargets ?? [],
            },
          });
        });
      }
      if (
        candidate.type === 'host.bridge_request' &&
        request?.method === 'health.ping' &&
        typeof request.id === 'string'
      ) {
        const requestId = request.id;
        queueMicrotask(() => {
          onMessage.dispatch({
            type: 'host.bridge_response',
            response: createSuccess(
              requestId,
              {
                daemon: 'ok',
                daemonVersion: '1.2.0',
                extensionConnected: true,
                ...healthResultExtras,
              },
              {
                method: 'health.ping',
              }
            ),
          });
        });
      }
    },
    disconnect() {},
    onMessage,
    onDisconnect: createChromeEvent(),
    name: 'native',
  };
}

async function flushAsyncWork(count = 8): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await Promise.resolve();
  }
  await new Promise((resolve) => setImmediate(resolve));
}

function isStateSyncMessage(message: unknown): message is StateSyncMessage {
  return isRecord(message) && message.type === 'state.sync' && isRecord(message.state);
}

function getStateSyncMessages(messages: unknown[]): StateSyncMessage[] {
  return messages.filter(isStateSyncMessage);
}

function isSetupInstallRequestMessage(message: unknown): message is SetupInstallRequestMessage {
  return (
    isRecord(message) &&
    message.type === 'host.bridge_request' &&
    'request' in message &&
    isRecord(message.request) &&
    'id' in message.request &&
    typeof message.request.id === 'string' &&
    'method' in message.request &&
    message.request.method === 'setup.install' &&
    'params' in message.request &&
    isRecord(message.request.params)
  );
}

function createActionLogEntry(
  id: string,
  tabId: number | null,
  summary: string,
  url: string
): ActionLogEntry {
  return {
    id,
    at: 1,
    method: 'navigation.navigate',
    source: 'cli',
    tabId,
    url,
    ok: true,
    summary,
    responseBytes: 0,
    approxTokens: 0,
    imageApproxTokens: 0,
    costClass: 'cheap',
    imageBytes: 0,
    summaryBytes: 0,
    summaryTokens: 0,
    summaryCostClass: 'cheap',
    debuggerBacked: false,
    overBudget: false,
    hasScreenshot: false,
    nodeCount: null,
    continuationHint: null,
  };
}

test('background UI port syncs current state and updates scoped tab state on request', async () => {
  const nativeMessages: unknown[] = [];
  const nativePort = createNativePort(nativeMessages);
  const portPair = createMessagePortPair<unknown, unknown>({
    leftName: 'ui-popup',
    rightName: 'agent',
  });
  const chrome = createChromeFake({
    runtime: {
      connectNative() {
        return nativePort;
      },
    },
    tabs: {
      async query(queryInfo: chrome.tabs.QueryInfo = {}) {
        if (queryInfo.active && queryInfo.lastFocusedWindow) {
          return [
            {
              id: 31,
              windowId: 8,
              title: 'Focused tab',
              url: 'https://example.com/current',
              status: 'complete',
            },
          ];
        }
        return [];
      },
      async get(tabId: number) {
        if (tabId === 31) {
          return {
            id: 31,
            windowId: 8,
            title: 'Focused tab',
            url: 'https://example.com/current',
            status: 'complete',
          };
        }
        assert.equal(tabId, 41);
        return {
          id: 41,
          windowId: 8,
          title: 'Scoped tab',
          url: 'https://example.com/scoped',
          status: 'complete',
        };
      },
    },
  });
  const loaded = await loadBackground({
    chrome,
    query: `test-background-ui-port-state-${Date.now()}-${Math.random()}`,
  });

  const state = getBackgroundState(loaded);
  state.actionLog.push(
    createActionLogEntry('entry-31', 31, 'Current tab action', 'https://example.com/current'),
    createActionLogEntry('entry-41', 41, 'Scoped tab action', 'https://example.com/scoped')
  );

  getRuntimeOnConnect(loaded).dispatch(portPair.left.port);
  await flushAsyncWork();

  const initialSync = getStateSyncMessages(portPair.left.postedMessages).at(-1);
  assert.deepEqual(initialSync, {
    type: 'state.sync',
    state: {
      nativeConnected: true,
      nativeUnstable: false,
      nativeHostVersion: '1.2.0',
      daemonProxy: null,
      accessSettings: DEFAULT_ACCESS_SETTINGS,
      otherEnabledWindows: [],
      currentTab: {
        tabId: 31,
        windowId: 8,
        title: 'Focused tab',
        url: 'https://example.com/current',
        enabled: false,
        accessRequested: false,
        restricted: false,
      },
      setupStatus: {
        mcpClients: [],
        skillTargets: [],
      },
      setupStatusPending: false,
      setupStatusError: null,
      setupInstallPendingKey: null,
      setupInstallError: null,
      actionLog: [state.actionLog[0]],
    },
  });

  portPair.left.dispatchMessage({ type: 'state.request', scopeTabId: 41 });
  await flushAsyncWork();

  const scopedSync = getStateSyncMessages(portPair.left.postedMessages).at(-1);
  assert.equal(state.uiPorts.get(portPair.left.port)?.scopeTabId, 41);
  assert.deepEqual(scopedSync, {
    type: 'state.sync',
    state: {
      nativeConnected: true,
      nativeUnstable: false,
      nativeHostVersion: '1.2.0',
      daemonProxy: null,
      accessSettings: DEFAULT_ACCESS_SETTINGS,
      otherEnabledWindows: [],
      currentTab: {
        tabId: 41,
        windowId: 8,
        title: 'Scoped tab',
        url: 'https://example.com/scoped',
        enabled: false,
        accessRequested: false,
        restricted: false,
      },
      setupStatus: {
        mcpClients: [],
        skillTargets: [],
      },
      setupStatusPending: false,
      setupStatusError: null,
      setupInstallPendingKey: null,
      setupInstallError: null,
      actionLog: [state.actionLog[1]],
    },
  });
  state.nativeUpdateSupported = true;
  portPair.left.dispatchMessage({ type: 'state.request', scopeTabId: 41 });
  await flushAsyncWork();
  assert.equal(
    getStateSyncMessages(portPair.left.postedMessages).at(-1)?.state.nativeUpdateSupported,
    true
  );
  state.nativeUpdateSupported = false;
  portPair.left.dispatchMessage({ type: 'state.request', scopeTabId: 41 });
  await flushAsyncWork();
  assert.equal(
    getStateSyncMessages(portPair.left.postedMessages).at(-1)?.state.nativeUpdateSupported,
    undefined
  );
});

test('sidepanel clear persists across reconnects and preserves other tabs and later calls', async () => {
  const tabs = [31, 41].map((id) => ({
    id,
    windowId: 8,
    title: 'Test',
    url: 'https://example.com/',
  }));
  const local = createStorageArea();
  const session = createStorageArea();
  const chrome = createChromeFake({
    storage: { local, session },
    tabs: {
      async query() {
        return tabs;
      },
      async get(id: number) {
        return tabs.find((tab) => tab.id === id)!;
      },
    },
  });
  const loaded = await loadBackground({ chrome });
  const state = getBackgroundState(loaded);
  const connect = async () => {
    const { left } = createMessagePortPair({ leftName: 'ui-sidepanel' });
    getRuntimeOnConnect(loaded).dispatch(left.port);
    left.dispatchMessage({ type: 'state.request', scopeTabId: 31 });
    await flushAsyncWork();
    return left;
  };
  const tab = createActionLogEntry('seen', 31, 'Visible', tabs[0].url);
  const other = createActionLogEntry('other', 41, 'Sibling', tabs[1].url);
  const later = { ...tab, id: 'later' };
  state.actionLog.push({ ...tab, id: 'older' }, other, tab);
  const panel = await connect();
  panel.dispatchMessage({ type: 'activity.clear', tabId: 41, throughId: 'other' });
  await flushAsyncWork();
  assert.equal(state.actionLog.length, 3);
  state.actionLog.push(later);
  panel.dispatchMessage({ type: 'activity.clear', tabId: 31, throughId: 'seen' });
  await flushAsyncWork();
  assert.deepEqual(getStateSyncMessages(panel.postedMessages).at(-1)?.state.actionLog, [later]);
  panel.dispatchMessage({ type: 'activity.clear', tabId: 31, throughId: 'later' });
  await flushAsyncWork();
  assert.deepEqual(local.snapshot().actionLog, [other]);
  assert.deepEqual(session.snapshot().actionLog, [other]);
  panel.port.disconnect();
  const reopened = await connect();
  assert.deepEqual(getStateSyncMessages(reopened.postedMessages).at(-1)?.state.actionLog, []);
});

test('background UI port waits for persisted window access to be restored before syncing', async () => {
  let releaseStorageRead = () => {};
  const storageRead = new Promise<void>((resolve) => {
    releaseStorageRead = resolve;
  });
  const sessionStorage = createStorageArea({
    enabledWindow: {
      windowId: 8,
      title: 'Enabled window',
      enabledAt: 123,
    },
  });
  const readStoredState = sessionStorage.get.bind(sessionStorage);
  sessionStorage.get = async (keys) => {
    await storageRead;
    return readStoredState(keys);
  };
  const portPair = createMessagePortPair<unknown, unknown>({
    leftName: 'ui-popup',
    rightName: 'agent',
  });
  const chrome = createChromeFake({
    storage: {
      session: sessionStorage,
    },
    tabs: {
      async query(queryInfo: chrome.tabs.QueryInfo = {}) {
        if (queryInfo.active && queryInfo.lastFocusedWindow) {
          return [
            {
              id: 31,
              windowId: 8,
              title: 'Focused tab',
              url: 'https://example.com/current',
              status: 'complete',
            },
          ];
        }
        return [];
      },
    },
  });
  const loaded = await loadBackground({
    chrome,
    flushMicrotasks: false,
    query: `test-background-ui-port-restored-access-${Date.now()}-${Math.random()}`,
  });

  getRuntimeOnConnect(loaded).dispatch(portPair.left.port);
  await flushAsyncWork();
  assert.equal(getStateSyncMessages(portPair.left.postedMessages).length, 0);

  releaseStorageRead();
  await flushAsyncWork(20);

  const sync = getStateSyncMessages(portPair.left.postedMessages).at(-1);
  assert.equal((sync?.state.currentTab as { enabled?: boolean } | null | undefined)?.enabled, true);
});

test('background UI port carries daemon proxy status only when the local daemon reports it', async () => {
  const nativeMessages: unknown[] = [];
  const nativePort = createNativePort(
    nativeMessages,
    {},
    { proxy: { enabled: true, endpoint: '0.0.0.0:9223' } }
  );
  const portPair = createMessagePortPair<unknown, unknown>({
    leftName: 'ui-sidepanel',
    rightName: 'agent',
  });
  const chrome = createChromeFake({
    runtime: {
      connectNative() {
        return nativePort;
      },
    },
  });
  const loaded = await loadBackground({
    chrome,
    query: `test-background-ui-port-proxy-${Date.now()}-${Math.random()}`,
  });

  getRuntimeOnConnect(loaded).dispatch(portPair.left.port);
  await flushAsyncWork();

  const sync = getStateSyncMessages(portPair.left.postedMessages).at(-1);
  assert.deepEqual(sync?.state.daemonProxy, { enabled: true, endpoint: '0.0.0.0:9223' });
});

test('background UI port prunes disconnected UI ports when sync posting throws', async () => {
  const loaded = await loadBackground({
    query: `test-background-ui-port-prune-${Date.now()}-${Math.random()}`,
  });
  const failingPort = {
    name: 'ui-sidepanel',
    onMessage: createChromeEvent(),
    onDisconnect: createChromeEvent(),
    postMessage() {
      throw new Error('Port is closed');
    },
    disconnect() {},
  };

  getRuntimeOnConnect(loaded).dispatch(failingPort);
  await flushAsyncWork();

  assert.equal(getBackgroundState(loaded).uiPorts.size, 0);
});

test('background UI port refresh clears setup status when the native host is unavailable', async () => {
  const nativeMessages: unknown[] = [];
  const nativePort = createNativePort(nativeMessages);
  const portPair = createMessagePortPair<unknown, unknown>({
    leftName: 'ui-sidepanel',
    rightName: 'agent',
  });
  const loaded = await loadBackground({
    chrome: createChromeFake({
      runtime: {
        connectNative() {
          return nativePort;
        },
      },
    }),
    query: `test-background-ui-port-refresh-${Date.now()}-${Math.random()}`,
  });

  getRuntimeOnConnect(loaded).dispatch(portPair.left.port);
  await flushAsyncWork();

  const state = getBackgroundState(loaded);
  state.nativePort = null;
  state.setupStatus = {
    mcpClients: [{ configured: true }],
    skillTargets: [],
  };
  state.setupStatusPending = true;
  state.setupStatusPendingRequestId = 'status-request';
  state.setupStatusUpdatedAt = 123;
  state.setupStatusError = 'stale';
  state.setupInstallPendingRequestId = 'install-request';
  state.setupInstallPendingAction = {
    action: 'install',
    kind: 'skill',
    target: 'cursor',
  };
  state.setupInstallPendingKey = 'skill:cursor';
  state.setupInstallError = 'bad state';
  portPair.left.postedMessages.length = 0;

  portPair.left.dispatchMessage({ type: 'setup.status.refresh' });
  await flushAsyncWork();

  assert.equal(state.setupStatus, null);
  assert.equal(state.setupStatusPending, false);
  assert.equal(state.setupStatusPendingRequestId, null);
  assert.equal(state.setupStatusUpdatedAt, 0);
  assert.equal(state.setupStatusError, null);
  assert.equal(state.setupInstallPendingRequestId, null);
  assert.equal(state.setupInstallPendingAction, null);
  assert.equal(state.setupInstallPendingKey, null);
  assert.equal(state.setupInstallError, null);
  assert.deepEqual(getStateSyncMessages(portPair.left.postedMessages).at(-1), {
    type: 'state.sync',
    state: {
      nativeConnected: false,
      nativeUnstable: false,
      nativeHostVersion: null,
      daemonProxy: null,
      accessSettings: DEFAULT_ACCESS_SETTINGS,
      otherEnabledWindows: [],
      currentTab: null,
      setupStatus: null,
      setupStatusPending: false,
      setupStatusError: null,
      setupInstallPendingKey: null,
      setupInstallError: null,
      actionLog: [],
    },
  });
});

test('background UI port broadcasts setup install start and success state', async () => {
  const nativeMessages: unknown[] = [];
  const nativePort = createNativePort(nativeMessages);
  const portPair = createMessagePortPair<unknown, unknown>({
    leftName: 'ui-popup',
    rightName: 'agent',
  });
  const loaded = await loadBackground({
    chrome: createChromeFake({
      runtime: {
        connectNative() {
          return nativePort;
        },
      },
    }),
    query: `test-background-ui-port-setup-success-${Date.now()}-${Math.random()}`,
  });

  getRuntimeOnConnect(loaded).dispatch(portPair.left.port);
  await flushAsyncWork();
  nativeMessages.length = 0;
  portPair.left.postedMessages.length = 0;

  portPair.left.dispatchMessage({
    type: 'setup.install',
    action: 'install',
    kind: 'skill',
    target: 'cursor',
  });
  await flushAsyncWork();

  const installRequestMessage = nativeMessages.find(isSetupInstallRequestMessage);
  if (!installRequestMessage) {
    assert.fail('Expected setup.install request to be posted to the native host.');
  }
  assert.deepEqual(installRequestMessage.request.params, {
    action: 'install',
    kind: 'skill',
    target: 'cursor',
  });

  const pendingSync = getStateSyncMessages(portPair.left.postedMessages).at(-1);
  assert.equal(pendingSync?.state.setupInstallPendingKey, 'skill:cursor');
  assert.equal(pendingSync?.state.setupInstallError, null);
  assert.equal(pendingSync?.state.actionLog.length, 1);
  assert.equal(pendingSync?.state.actionLog[0].summary, 'Installing SKILL for cursor…');

  nativePort.onMessage.dispatch({
    type: 'host.bridge_response',
    response: createSuccess(installRequestMessage.request.id, { installed: true }),
  });
  await flushAsyncWork();

  const state = getBackgroundState(loaded);
  assert.equal(state.setupInstallPendingRequestId, null);
  assert.equal(state.setupInstallPendingAction, null);
  assert.equal(state.setupInstallPendingKey, null);
  assert.equal(state.setupInstallError, null);
  const successSync = getStateSyncMessages(portPair.left.postedMessages).at(-1);
  assert.equal(successSync?.state.actionLog.length, 2);
  assert.equal(successSync?.state.actionLog[0].summary, 'Installed SKILL for cursor.');
  assert.equal(successSync?.state.actionLog[1].summary, 'Installing SKILL for cursor…');
});

test('background UI port broadcasts setup install transport errors', async () => {
  const nativeMessages: unknown[] = [];
  const nativePort = createNativePort(nativeMessages);
  const portPair = createMessagePortPair<unknown, unknown>({
    leftName: 'ui-popup',
    rightName: 'agent',
  });
  const loaded = await loadBackground({
    chrome: createChromeFake({
      runtime: {
        connectNative() {
          return nativePort;
        },
      },
    }),
    query: `test-background-ui-port-setup-error-${Date.now()}-${Math.random()}`,
  });

  getRuntimeOnConnect(loaded).dispatch(portPair.left.port);
  await flushAsyncWork();
  nativeMessages.length = 0;
  portPair.left.postedMessages.length = 0;

  portPair.left.dispatchMessage({
    type: 'setup.install',
    action: 'uninstall',
    kind: 'mcp',
    target: 'cursor',
  });
  await flushAsyncWork();

  const installRequestMessage = nativeMessages.find(isSetupInstallRequestMessage);
  if (!installRequestMessage) {
    assert.fail('Expected setup.install request to be posted to the native host.');
  }

  nativePort.onMessage.dispatch({
    type: 'host.bridge_error',
    requestId: installRequestMessage.request.id,
    error: { message: 'No daemon' },
  });
  await flushAsyncWork();

  const state = getBackgroundState(loaded);
  assert.equal(state.setupInstallPendingRequestId, null);
  assert.equal(state.setupInstallPendingAction, null);
  assert.equal(state.setupInstallPendingKey, null);
  assert.equal(state.setupInstallError, 'No daemon');
  const errorSync = getStateSyncMessages(portPair.left.postedMessages).at(-1);
  assert.equal(errorSync?.state.setupInstallError, 'No daemon');
  assert.equal(errorSync?.state.actionLog.length, 2);
  assert.equal(
    errorSync?.state.actionLog[0].summary,
    'Removal failed for MCP on cursor: No daemon'
  );
  assert.equal(errorSync?.state.actionLog[1].summary, 'Removing MCP for cursor…');
});

test('background UI port broadcasts logged bridge actions to connected surfaces', async () => {
  const nativeMessages: unknown[] = [];
  const nativePort = createNativePort(nativeMessages);
  const portPair = createMessagePortPair<unknown, unknown>({
    leftName: 'ui-popup',
    rightName: 'agent',
  });
  const updateCalls: Array<{ tabId: number; properties: { url: string } }> = [];
  const chrome = createChromeFake({
    runtime: {
      connectNative() {
        return nativePort;
      },
    },
    tabs: {
      async query(queryInfo: chrome.tabs.QueryInfo = {}) {
        if (queryInfo.active && queryInfo.lastFocusedWindow) {
          return [
            {
              id: 31,
              windowId: 7,
              title: 'Current page',
              url: 'https://example.com/current',
              active: true,
              status: 'complete',
            },
          ];
        }
        if (queryInfo.active && queryInfo.windowId === 7) {
          return [
            {
              id: 31,
              windowId: 7,
              title: 'Current page',
              url: 'https://example.com/current',
              active: true,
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
          windowId: 7,
          title: 'Current page',
          url: 'https://example.com/current',
          active: true,
          status: 'complete',
        };
      },
      async update(tabId: number, properties: { url: string }) {
        updateCalls.push({ tabId, properties });
        return {
          id: tabId,
          windowId: 7,
          title: 'Current page',
          url: properties.url,
          active: true,
          status: 'complete',
        };
      },
      async reload() {},
      async goBack() {},
      async goForward() {},
    },
    windows: {
      async get(windowId: number) {
        return { id: windowId };
      },
    },
  });
  const loaded = await loadBackground({
    chrome,
    query: `test-background-ui-port-action-log-${Date.now()}-${Math.random()}`,
  });

  getBackgroundState(loaded).enabledWindow = {
    windowId: 7,
    title: 'Enabled Window',
    enabledAt: Date.now(),
  };

  getRuntimeOnConnect(loaded).dispatch(portPair.left.port);
  await flushAsyncWork();
  portPair.left.postedMessages.length = 0;

  const response = await loaded.dispatch(
    createRequest({
      id: 'ui-port-navigation-log',
      method: 'navigation.navigate',
      params: {
        url: 'https://example.com/next',
        waitForLoad: false,
      },
      meta: {
        source: 'cli',
      },
    })
  );
  await flushAsyncWork();

  if (!response.ok) {
    assert.fail(response.error.message);
  }
  assert.deepEqual(updateCalls, [{ tabId: 31, properties: { url: 'https://example.com/next' } }]);
  const actionLogEntry = getBackgroundState(loaded).actionLog.at(-1);
  assert.equal(actionLogEntry?.method, 'navigation.navigate');
  assert.equal(actionLogEntry?.source, 'cli');
  assert.equal(actionLogEntry?.tabId, 31);
  assert.equal(actionLogEntry?.url, 'https://example.com/current');

  const broadcastSync = getStateSyncMessages(portPair.left.postedMessages).find(
    (message) => message.state.actionLog[0]?.method === 'navigation.navigate'
  );
  if (!broadcastSync) {
    assert.fail('Expected a state.sync broadcast with the logged navigation action.');
  }
  assert.equal(broadcastSync.state.actionLog[0].source, 'cli');
  assert.equal(broadcastSync.state.actionLog[0].tabId, 31);
});
