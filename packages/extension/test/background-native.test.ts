import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createChromeEvent,
  createChromeFake,
  createStorageArea,
  type ChromeFake,
  type FakeChromeEvent,
} from '../../../tests/_helpers/chromeFake.ts';
import {
  loadBackground,
  type FakeRuntimePort,
  type LoadedBackground,
} from '../../../tests/_helpers/loadBackground.ts';
import { createMessagePortPair } from '../../../tests/_helpers/messagePort.ts';
import {
  ERROR_CODES,
  createFailure,
  createRequest,
  createSuccess,
  getSupportedProtocolVersions,
} from '../../../protocol/src/index.js';
import type { SetupStatus } from '../../../protocol/src/types.js';
import {
  createNativeConnectionController,
  clearSetupStatus,
  handleHostStatusMessage,
  refreshSetupStatus,
  sendIdentity,
} from '../src/background-native.js';
import { createExtensionState, NATIVE_SETUP_RETRY_ALARM } from '../src/background-state.js';
import type { ExtensionState } from '../src/background-state.js';
import { DEFAULT_ACCESS_SETTINGS, getAccessSettingsSnapshot } from '../src/access-settings.js';
import { getErrorMessageWithCauses } from '../src/background-helpers.js';

type ScheduledTimer = {
  handle: ReturnType<typeof setTimeout>;
  callback: () => void;
  delay: number;
};
type NativeRequestMessage = {
  type?: string;
  request?: { id?: string; method?: string; params?: Record<string, unknown> };
};
type NativeTestPort = FakeRuntimePort & { name: string };
type ExecuteScriptDetails = chrome.scripting.ScriptInjection<unknown[], unknown> & {
  args?: unknown[];
};
type ExecuteScriptCall = { tabId: number | undefined; args: unknown[] | null };
type NetworkExecuteScriptCall = {
  target: chrome.scripting.InjectionTarget | undefined;
  world: string | undefined;
  args: unknown[] | null;
};
type ClearBufferExecuteScriptCall = {
  tabId: number | undefined;
  clear: unknown;
  source: string;
};
type SendMessageCall = { tabId: number; type: string; method: string | undefined };
type ClassifiedExecuteScriptCall = {
  tabId: number | undefined;
  kind: 'inject' | 'console' | 'network' | 'other';
  files?: string[];
};
type NativeBackgroundModule = {
  getStateForTest: () => ExtensionState;
  scheduleNativeReconnect: (
    reason: string,
    options: {
      method: string;
      summaryPrefix: string;
      updateDisconnectedUi: boolean;
    }
  ) => void;
  clearTabBridgeState: (tabId: number) => Promise<void>;
};
type StateSyncMessage = { type: 'state.sync'; state: Record<string, unknown> };

test('native identity advertises store-update checks only when enabled and available', async () => {
  const messages: Record<string, unknown>[] = [];
  const chromeObj = {
    runtime: {
      id: 'a'.repeat(32),
      getManifest: () => ({ version: '2.3.0' }),
      requestUpdateCheck: async () => ({ status: 'no_update' }),
    },
    storage: { local: createStorageArea(), session: createStorageArea() },
  };
  const port = {
    postMessage(message: Record<string, unknown>) {
      messages.push(message);
    },
  };
  sendIdentity(port, chromeObj);
  await waitForCondition(() => messages.length === 1);
  assert.equal(messages.at(-1)?.extensionUpdateChecks, true);
  sendIdentity(port, chromeObj, false);
  await waitForCondition(() => messages.length === 2);
  assert.equal(messages.at(-1)?.extensionUpdateChecks, undefined);
});

test('native identity waits for Brave and uses brand hints before falling back to unknown', async () => {
  const priorNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let resolveBrave: (value: boolean) => void = () => {};
  const brave = {
    isBrave() {
      return new Promise<boolean>((resolve) => {
        resolveBrave = resolve;
      });
    },
  };
  const userAgent = 'Mozilla/5.0 Chrome/157.0.0.0 Safari/537.36';
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { userAgent, brave, userAgentData: { brands: [{ brand: 'Google Chrome' }] } },
  });
  try {
    const messages: unknown[] = [];
    const port = createNativePort(messages);
    const chromeObj = {
      runtime: { id: 'store-extension', getManifest: () => ({ version: '2.2.1' }) },
      storage: {
        local: createStorageArea({ bb_profile_label: 'profile_existing' }),
        session: createStorageArea(),
      },
    };
    sendIdentity(port, chromeObj);
    await flushAsyncWork();
    assert.equal(findMessage(messages, 'host.identity'), undefined);
    resolveBrave(true);
    await flushAsyncWork();
    assert.deepEqual(findMessage(messages, 'host.identity'), {
      type: 'host.identity',
      extensionVersion: '2.2.1',
      nativeUpdateNotifications: true,
      supported_versions: getSupportedProtocolVersions(),
      browserName: 'brave',
      profileLabel: 'profile_existing',
      browserExtensionId: 'store-extension',
      windowAccessUpdates: true,
      windowActions: true,
      mutationScheduling: true,
      tokenEstimates: true,
    });
    for (const [brand, expected] of [
      ['Microsoft Edge', 'edge'],
      ['Google Chrome', 'chrome'],
      ['Chromium', 'unknown'],
    ]) {
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { userAgent, userAgentData: { brands: [{ brand }] } },
      });
      messages.length = 0;
      sendIdentity(port, chromeObj);
      await flushAsyncWork();
      assert.equal(findMessage(messages, 'host.identity')?.browserName, expected);
    }
  } finally {
    if (priorNavigator) Object.defineProperty(globalThis, 'navigator', priorNavigator);
    else Reflect.deleteProperty(globalThis, 'navigator');
  }
});

function createNativePort(
  messages: unknown[],
  healthMetadata: Record<string, unknown> = {}
): NativeTestPort {
  const onMessage = createChromeEvent();
  return {
    postMessage(message: unknown) {
      messages.push(message);
      const candidate = toNativeRequestMessage(message);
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
              mcpClients: [],
              skillTargets: [],
            },
          });
        });
      }
      if (
        candidate.type === 'host.bridge_request' &&
        request?.method === 'health.ping' &&
        typeof request.id === 'string'
      ) {
        assert.deepEqual(request.params, { diagnostics: true });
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
                ...healthMetadata,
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

async function flushAsyncWork(count = 8) {
  for (let index = 0; index < count; index += 1) {
    await Promise.resolve();
  }
}

test('native host version prefers the development label and falls back for older daemons', async () => {
  for (const daemonVersionName of ['1.2.0-dev.a1b2c3d4', undefined, null, 42, '']) {
    const nativePort = createNativePort([], { daemonVersionName });
    const loaded = await loadBackground({
      chrome: createChromeFake({ runtime: { connectNative: () => nativePort } }),
      query: `test-native-version-name-${String(daemonVersionName)}`,
    });
    await flushAsyncWork();
    assert.equal(
      getNativeModule(loaded).getStateForTest().nativeHostVersion,
      typeof daemonVersionName === 'string' && daemonVersionName ? daemonVersionName : '1.2.0'
    );
  }
});

test('native updater support requires an explicit health capability and resets on disconnect', async () => {
  for (const supported of [undefined, false, 'true', 1, true]) {
    const nativePort = createNativePort([], { nativeUpdateSupported: supported });
    const loaded = await loadBackground({
      chrome: createChromeFake({ runtime: { connectNative: () => nativePort } }),
      query: `test-native-update-capability-${typeof supported}-${String(supported)}`,
    });
    await flushAsyncWork();
    const state = getNativeModule(loaded).getStateForTest();
    assert.equal(state.nativeUpdateSupported, supported === true);
    clearSetupStatus(state);
    assert.equal(state.nativeUpdateSupported, false);
  }
});

test('native updater capability changes refresh the UI even at the same host version', async () => {
  const state = createExtensionState();
  state.nativeHostVersion = '2.2.1';
  state.nativeHostVersionRequestId = 'version-check';
  let emissions = 0;
  const deps = {
    async appendActionLogEntry() {},
    async emitUiState() {
      emissions++;
    },
    getSetupActionMethodLabel() {
      return '';
    },
    getSetupActionSuccessSummary() {
      return '';
    },
    getSetupActionErrorSummary() {
      return '';
    },
    refreshSetupStatus() {},
  };
  assert.equal(
    handleHostStatusMessage(
      {
        type: 'host.bridge_response',
        response: createSuccess('version-check', {
          daemonVersion: '2.2.1',
          nativeUpdateSupported: true,
        }),
      },
      state,
      deps
    ),
    true
  );
  await flushAsyncWork();
  assert.equal(state.nativeUpdateSupported, true);
  assert.equal(emissions, 1);
  assert.equal(handleHostStatusMessage({ type: 'host.native_update_failed' }, state, deps), true);
  assert.equal(state.nativeUpdateFailed, true);
  assert.equal(emissions, 2);
  clearSetupStatus(state);
  assert.equal(state.nativeUpdateFailed, false);
});

async function waitForCondition(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (predicate()) {
      return;
    }
    await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(predicate(), true);
}

function installManualTimers(): {
  scheduled: ScheduledTimer[];
  cleared: ReturnType<typeof setTimeout>[];
  restore: () => void;
} {
  const savedSetTimeout = globalThis.setTimeout;
  const savedClearTimeout = globalThis.clearTimeout;
  const scheduled: ScheduledTimer[] = [];
  const cleared: ReturnType<typeof setTimeout>[] = [];

  Reflect.set(globalThis, 'setTimeout', ((
    callback: TimerHandler,
    delay?: number,
    ...args: unknown[]
  ) => {
    const handle = {
      id: `timer-${scheduled.length}`,
    } as unknown as ReturnType<typeof setTimeout>;
    scheduled.push({
      handle,
      delay: Number(delay ?? 0),
      callback: () => {
        if (typeof callback === 'function') {
          callback(...args);
        }
      },
    });
    return handle;
  }) as unknown as typeof setTimeout);
  Reflect.set(globalThis, 'clearTimeout', ((handle?: ReturnType<typeof setTimeout>) => {
    if (handle) {
      cleared.push(handle);
    }
  }) as typeof clearTimeout);

  return {
    scheduled,
    cleared,
    restore() {
      Reflect.set(globalThis, 'setTimeout', savedSetTimeout);
      Reflect.set(globalThis, 'clearTimeout', savedClearTimeout);
    },
  };
}

function createConnectionControllerForTest(
  state: ExtensionState,
  connect: () => chrome.runtime.Port,
  lastError?: { message: string }
) {
  return createNativeConnectionController(
    state,
    {
      runtime: { connectNative: connect, lastError },
      storage: { local: createStorageArea(), session: createStorageArea() },
    },
    {
      async appendActionLogEntry() {},
      broadcastUi() {},
      clearSetupStatus() {},
      async emitUiState() {},
      async handleBridgeRequest() {},
      handleHostStatusMessage: () => false,
      async refreshActionIndicators() {},
      refreshSetupStatus() {},
      reply() {},
    }
  );
}

test('missing native registrations check only every five minutes while the UI is closed', () => {
  for (const error of [
    'Specified native messaging host not found.',
    'Access to the specified native messaging host is forbidden.',
  ]) {
    const timers = installManualTimers();
    try {
      const state = createExtensionState();
      const controller = createConnectionControllerForTest(state, () => {
        throw new Error(error);
      });
      controller.connectNative();
      for (let attempt = 0; attempt < 6; attempt++) timers.scheduled.at(-1)?.callback();
      assert.deepEqual(
        timers.scheduled.map((timer) => timer.delay),
        Array.from({ length: 7 }, () => 300000)
      );
      assert.equal(state.nativeUnstable, false);
      assert.deepEqual(state.nativeDisconnectTimes, []);
    } finally {
      timers.restore();
    }
  }
});

test('Chrome asynchronous missing-host disconnects check every ten seconds only while setup is open', () => {
  const timers = installManualTimers();
  try {
    const state = createExtensionState();
    const uiPort = createNativePort([]) as unknown as chrome.runtime.Port;
    state.uiPorts.set(uiPort, { surface: 'sidepanel', scopeTabId: null });
    const ports: NativeTestPort[] = [];
    const controller = createConnectionControllerForTest(
      state,
      () => {
        const port = createNativePort([]);
        ports.push(port);
        return port as unknown as chrome.runtime.Port;
      },
      { message: 'Specified native messaging host not found.' }
    );
    controller.connectNative();
    for (let attempt = 0; attempt < 5; attempt++) {
      ports.at(-1)?.onDisconnect.dispatch();
      assert.equal(state.pendingNativePort, null);
      assert.equal(state.nativePort, null);
      assert.equal(state.nativeUnstable, false);
      assert.equal(timers.scheduled.at(-1)?.delay, 10000);
      if (attempt < 4) timers.scheduled.at(-1)?.callback();
    }
    const retry = timers.scheduled.at(-1);
    state.uiPorts.clear();
    controller.syncNativeReconnectSchedule();
    assert.ok(retry && timers.cleared.includes(retry.handle));
    assert.equal(timers.scheduled.at(-1)?.delay, 300000);
    const attempts = ports.length;
    retry?.callback();
    assert.equal(
      ports.length,
      attempts,
      'a cancelled timer must not launch another host after setup closes'
    );
  } finally {
    timers.restore();
  }
});

test('closed setup uses a five-minute Chrome alarm and cancels it when the panel opens or the host connects', async () => {
  let installed = false;
  let attempts = 0;
  const created: Array<{ name: string; delay?: number }> = [];
  const cleared: string[] = [];
  const nativePort = createNativePort([]);
  const pair = createMessagePortPair({ leftName: 'ui-sidepanel', rightName: 'agent' });
  const loaded = await loadBackground({
    chrome: createChromeFake({
      runtime: {
        connectNative() {
          attempts++;
          if (!installed) throw new Error('Specified native messaging host not found.');
          return nativePort;
        },
      },
      alarms: {
        async create(name: string, info: chrome.alarms.AlarmCreateInfo) {
          created.push({ name, delay: info.delayInMinutes });
        },
        async clear(name: string) {
          cleared.push(name);
          return true;
        },
      },
    }),
    query: `test-native-idle-alarm-${Date.now()}`,
  });
  const alarms = loaded.chrome.alarms as { onAlarm: FakeChromeEvent };
  const idleAlarms = () => created.filter((entry) => entry.name === NATIVE_SETUP_RETRY_ALARM);
  assert.deepEqual(idleAlarms(), [{ name: NATIVE_SETUP_RETRY_ALARM, delay: 5 }]);
  assert.equal(attempts, 1);
  const timers = installManualTimers();
  try {
    alarms.onAlarm.dispatch({ name: NATIVE_SETUP_RETRY_ALARM });
    assert.equal(attempts, 2);
    assert.equal(idleAlarms().length, 2);
    assert.equal(timers.scheduled.length, 0, 'idle retries must not rely on worker-local timers');
    getRuntimeOnConnect(loaded.chrome).dispatch(pair.left.port);
    assert.equal(attempts, 3);
    assert.equal(timers.scheduled.at(-1)?.delay, 10000);
    assert.ok(cleared.includes(NATIVE_SETUP_RETRY_ALARM));
    const panelRetry = timers.scheduled.at(-1);
    pair.left.dispatchDisconnect();
    assert.ok(panelRetry && timers.cleared.includes(panelRetry.handle));
    assert.equal(idleAlarms().length, 3);
    installed = true;
    alarms.onAlarm.dispatch({ name: NATIVE_SETUP_RETRY_ALARM });
    assert.equal(attempts, 4);
    assert.equal(timers.scheduled.at(-1)?.delay, 500);
    timers.scheduled.at(-1)?.callback();
    await flushAsyncWork();
    assert.equal(getNativeModule(loaded).getStateForTest().nativePort, nativePort);
    alarms.onAlarm.dispatch({ name: NATIVE_SETUP_RETRY_ALARM });
    assert.equal(attempts, 4, 'an established connection must not launch another native host');
    assert.equal(idleAlarms().length, 3);
  } finally {
    timers.restore();
  }
});

test('opening setup retries immediately and discovers a newly installed host on the next ten-second check', async () => {
  let installed = false;
  let calls = 0;
  const nativePort = createNativePort([]);
  const pair = createMessagePortPair({ leftName: 'ui-sidepanel', rightName: 'agent' });
  const loaded = await loadBackground({
    chrome: createChromeFake({
      runtime: {
        connectNative() {
          calls++;
          if (!installed) throw new Error('Specified native messaging host not found.');
          return nativePort;
        },
      },
    }),
    query: `test-native-install-discovery-${Date.now()}`,
  });
  assert.equal(calls, 1);
  const timers = installManualTimers();
  try {
    getRuntimeOnConnect(loaded.chrome).dispatch(pair.left.port);
    assert.equal(calls, 2, 'opening the panel must bypass the existing backoff');
    for (let attempt = 0; attempt < 20; attempt++) {
      assert.equal(timers.scheduled.at(-1)?.delay, 10000);
      timers.scheduled.at(-1)?.callback();
    }
    const state = getNativeModule(loaded).getStateForTest();
    assert.equal(state.nativeUnstable, false);
    installed = true;
    timers.scheduled.at(-1)?.callback();
    assert.equal(state.pendingNativePort, nativePort);
    assert.equal(timers.scheduled.at(-1)?.delay, 500);
    timers.scheduled.at(-1)?.callback();
    await flushAsyncWork();
    assert.equal(state.nativePort, nativePort);
    assert.equal(state.nativeUnstable, false);
    assert.ok(
      pair.left.postedMessages.some(
        (message) => hasMessageType(message, 'native.status') && message.connected === true
      )
    );
  } finally {
    timers.restore();
  }
});

test('copying an installation command boosts retries for one minute and closing setup cancels the boost', (t) => {
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const timers = installManualTimers();
  try {
    const state = createExtensionState();
    const uiPort = createNativePort([]) as unknown as chrome.runtime.Port;
    state.uiPorts.set(uiPort, { surface: 'sidepanel', scopeTabId: null });
    let attempts = 0;
    const controller = createConnectionControllerForTest(state, () => {
      attempts++;
      throw new Error('Specified native messaging host not found.');
    });
    controller.connectNative();
    const initial = timers.scheduled.at(-1);
    assert.equal(initial?.delay, 10000);
    controller.retryNativeConnection({ installationCopied: true });
    assert.equal(attempts, 2);
    assert.ok(initial && timers.cleared.includes(initial.handle));
    assert.equal(timers.scheduled.at(-1)?.delay, 2000);
    now += 59_000;
    timers.scheduled.at(-1)?.callback();
    assert.equal(timers.scheduled.at(-1)?.delay, 2000);
    now += 1_000;
    timers.scheduled.at(-1)?.callback();
    assert.equal(timers.scheduled.at(-1)?.delay, 10000);
    controller.retryNativeConnection();
    assert.equal(
      timers.scheduled.at(-1)?.delay,
      10000,
      'manual checks must not extend the post-copy boost'
    );
    controller.retryNativeConnection({ installationCopied: true });
    const boosted = timers.scheduled.at(-1);
    assert.equal(boosted?.delay, 2000);
    state.uiPorts.clear();
    controller.syncNativeReconnectSchedule();
    assert.ok(boosted && timers.cleared.includes(boosted.handle));
    state.uiPorts.set(uiPort, { surface: 'sidepanel', scopeTabId: null });
    controller.connectNative();
    assert.equal(
      timers.scheduled.at(-1)?.delay,
      10000,
      'reopening setup must not revive an old boost'
    );
  } finally {
    timers.restore();
  }
});

test('connection retries reuse pending and connected ports instead of opening duplicate native hosts', () => {
  const timers = installManualTimers();
  try {
    const state = createExtensionState();
    const port = createNativePort([]) as unknown as chrome.runtime.Port;
    let calls = 0;
    const controller = createConnectionControllerForTest(state, () => {
      calls++;
      return port;
    });
    controller.connectNative();
    controller.connectNative();
    assert.equal(calls, 1);
    assert.equal(state.pendingNativePort, port);
    timers.scheduled.at(-1)?.callback();
    controller.connectNative();
    assert.equal(state.nativePort, port);
    assert.equal(calls, 1);
  } finally {
    timers.restore();
  }
});

test('refreshSetupStatus ignores a stale timer and expires the current request', async () => {
  const state = createExtensionState();
  const messages: unknown[] = [];
  let emittedStates = 0;
  state.nativePort = {
    postMessage(message: unknown) {
      messages.push(message);
    },
  } as unknown as chrome.runtime.Port;

  const timers = installManualTimers();
  try {
    refreshSetupStatus(state, {
      async emitUiState() {
        emittedStates += 1;
      },
    });
    const firstRequestId = state.setupStatusPendingRequestId;
    const firstTimer = timers.scheduled[0];

    state.setupStatusPending = false;
    state.setupStatusPendingRequestId = null;
    refreshSetupStatus(
      state,
      {
        async emitUiState() {
          emittedStates += 1;
        },
      },
      true
    );
    const secondRequestId = state.setupStatusPendingRequestId;
    const secondTimer = timers.scheduled[1];

    assert.equal(messages.length, 2);
    assert.equal(timers.scheduled.length, 2);
    assert.deepEqual(
      timers.scheduled.map((timer) => timer.delay),
      [5000, 5000]
    );
    assert.ok(firstRequestId);
    assert.ok(secondRequestId);
    assert.notEqual(firstRequestId, secondRequestId);
    assert.deepEqual(timers.cleared, [firstTimer.handle]);

    firstTimer.callback();
    await flushAsyncWork();
    assert.equal(state.setupStatusPending, true);
    assert.equal(state.setupStatusPendingRequestId, secondRequestId);
    assert.equal(state.setupStatusError, null);
    assert.equal(emittedStates, 0);

    secondTimer.callback();
    await flushAsyncWork();
    assert.equal(state.setupStatusPending, false);
    assert.equal(state.setupStatusPendingRequestId, null);
    assert.equal(state.setupStatusError, 'Host setup request timed out.');
    assert.equal(state.setupStatusTimeoutId, null);
    assert.equal(emittedStates, 1);
  } finally {
    timers.restore();
  }
});

test('native reconnect telemetry settles on disconnect or the existing stability timer', async () => {
  const state = createExtensionState();
  const messages: unknown[] = [];
  const firstPort = createNativePort(messages);
  const secondPort = createNativePort(messages);
  const thirdPort = createNativePort(messages);
  const ports = [firstPort, secondPort, thirdPort];
  const outcomes: Array<'success' | 'failure'> = [];
  let developmentChecks = 0;
  const chromeObj = {
    runtime: {
      id: 'abcdefghijklmnopabcdefghijklmnop',
      connectNative() {
        const port = ports.shift();
        if (!port) throw new Error('no test port');
        return port;
      },
      lastError: undefined,
    },
    storage: {
      local: createStorageArea(),
      session: createStorageArea(),
    },
  } as unknown as typeof chrome;
  const timers = installManualTimers();
  try {
    const controller = createNativeConnectionController(state, chromeObj, {
      async appendActionLogEntry() {},
      broadcastUi() {},
      clearSetupStatus() {},
      async emitUiState() {},
      async handleBridgeRequest() {},
      handleHostStatusMessage: () => false,
      async refreshActionIndicators() {},
      refreshSetupStatus() {},
      reply() {},
      recordReconnect: (outcome) => outcomes.push(outcome),
      async checkDevelopmentUpdate() {
        developmentChecks += 1;
      },
    });

    controller.scheduleNativeReconnect('first disconnect');
    timers.scheduled[0].callback();
    assert.equal(developmentChecks, 1);
    firstPort.onDisconnect.dispatch();
    assert.deepEqual(outcomes, ['failure']);

    timers.scheduled[2].callback();
    assert.equal(developmentChecks, 2);
    timers.scheduled[3].callback();
    await flushAsyncWork();
    assert.deepEqual(outcomes, ['failure', 'success']);

    secondPort.onDisconnect.dispatch();
    assert.deepEqual(outcomes, ['failure', 'success']);
    timers.scheduled[5].callback();
    assert.equal(developmentChecks, 3);
    timers.scheduled[6].callback();
    await flushAsyncWork();
    assert.deepEqual(outcomes, ['failure', 'success', 'success']);
  } finally {
    timers.restore();
  }
});

function classifyExecuteScript(
  details: ExecuteScriptDetails
): 'inject' | 'console' | 'network' | 'other' {
  if (Array.isArray(details.files)) {
    return 'inject';
  }
  const source = String(details.func);
  if (source.includes('__bb_console_buffer')) {
    return 'console';
  }
  if (source.includes('__bb_network_buffer')) {
    return 'network';
  }
  return 'other';
}

function findMessage(messages: unknown[], type: string): Record<string, unknown> | undefined {
  return messages.find((message): message is Record<string, unknown> =>
    hasMessageType(message, type)
  );
}

function getStateSyncMessages(messages: unknown[]): StateSyncMessage[] {
  return messages.filter((message): message is StateSyncMessage =>
    hasMessageType(message, 'state.sync')
  );
}

function hasMessageType(message: unknown, type: string): message is Record<string, unknown> {
  return (
    typeof message === 'object' && message !== null && 'type' in message && message.type === type
  );
}

function toNativeRequestMessage(message: unknown): NativeRequestMessage {
  if (typeof message === 'object' && message !== null) {
    return message as unknown as NativeRequestMessage;
  }
  return {};
}

function getNativeModule(loaded: LoadedBackground): NativeBackgroundModule {
  return loaded.module as unknown as NativeBackgroundModule;
}

function getRuntimeOnConnect(chrome: ChromeFake): FakeChromeEvent {
  return chrome.runtime.onConnect as unknown as FakeChromeEvent;
}

function getTabsOnUpdated(chrome: ChromeFake): FakeChromeEvent {
  return chrome.tabs.onUpdated as unknown as FakeChromeEvent;
}

function createSetupStatus(overrides: Partial<SetupStatus> = {}): SetupStatus {
  return {
    scope: 'global',
    mcpClients: [],
    skillTargets: [],
    ...overrides,
  };
}

function getBridgeRequestMethod(message: Record<string, unknown> | undefined): string | undefined {
  const request = message?.request;
  if (typeof request === 'object' && request !== null && 'method' in request) {
    return typeof request.method === 'string' ? request.method : undefined;
  }
  return undefined;
}

test('background native enable flow primes console capture and swallows recoverable tab errors', async () => {
  const nativeMessages: unknown[] = [];
  const executeScriptCalls: ExecuteScriptCall[] = [];
  const nativePort = createNativePort(nativeMessages);
  const portPair = createMessagePortPair({ leftName: 'ui-popup', rightName: 'agent' });
  const tabsById = new Map([
    [
      31,
      {
        id: 31,
        windowId: 8,
        title: 'Current Window',
        url: 'https://example.com/current',
        status: 'complete',
      },
    ],
    [
      32,
      {
        id: 32,
        windowId: 8,
        title: 'Restricted Tab',
        url: 'chrome://settings',
        status: 'complete',
      },
    ],
  ]);
  const loaded = await loadBackground({
    chrome: createChromeFake({
      runtime: {
        connectNative() {
          return nativePort;
        },
      },
      tabs: {
        async query(queryInfo: chrome.tabs.QueryInfo = {}) {
          if (queryInfo.active && queryInfo.lastFocusedWindow) {
            return [tabsById.get(31)];
          }
          if (queryInfo.windowId === 8) {
            return [tabsById.get(31), tabsById.get(32), { id: null, windowId: 8 }];
          }
          return [];
        },
        async get(tabId: number) {
          const tab = tabsById.get(tabId);
          if (!tab) {
            throw new Error(`No tab with id: ${tabId}.`);
          }
          return tab;
        },
        async sendMessage(_tabId: number, message: Record<string, unknown>) {
          if (message.type === 'bridge.ping') {
            return { ok: true };
          }
          return null;
        },
      },
      scripting: {
        async executeScript(details: ExecuteScriptDetails) {
          executeScriptCalls.push({
            tabId: details.target?.tabId,
            args: Array.isArray(details.args) ? details.args : null,
          });
          if (details.target?.tabId === 32) {
            throw new Error('Cannot access contents of url "chrome://settings".');
          }
          if (Array.isArray(details.args)) {
            return [
              { result: { entries: [{ level: 'log', args: ['stale'], ts: 1 }], dropped: 1 } },
            ];
          }
          return [];
        },
      },
    }),
    query: `test-background-native-console-prime-${Date.now()}-${Math.random()}`,
  });

  getRuntimeOnConnect(loaded.chrome).dispatch(portPair.left.port);
  await flushAsyncWork();
  portPair.left.postedMessages.length = 0;

  portPair.left.dispatchMessage({ type: 'scope.set_enabled', enabled: true });
  await flushAsyncWork();
  await waitForCondition(() => executeScriptCalls.length === 3);

  const state = getNativeModule(loaded).getStateForTest();
  assert.equal(state.enabledWindow?.windowId, 8);
  assert.equal(
    portPair.left.postedMessages.some(
      (message) =>
        typeof message === 'object' &&
        message !== null &&
        'type' in message &&
        message.type === 'toggle.error'
    ),
    false
  );
  assert.deepEqual(executeScriptCalls, [
    { tabId: 31, args: [executeScriptCalls[0].args?.[0]] },
    { tabId: 32, args: [executeScriptCalls[0].args?.[0]] },
    { tabId: 31, args: [true, executeScriptCalls[0].args?.[0]] },
  ]);
  assert.deepEqual(findMessage(nativeMessages, 'host.access_update'), {
    type: 'host.access_update',
    accessEnabled: true,
    accessSettings: getAccessSettingsSnapshot(getNativeModule(loaded).getStateForTest()),
    enabledWindow: getNativeModule(loaded).getStateForTest().enabledWindow,
  });
});

test('background native connect syncs restored enabled access after startup', async () => {
  const nativeMessages: unknown[] = [];
  const nativePort = createNativePort(nativeMessages);
  const loaded = await loadBackground({
    chrome: createChromeFake({
      runtime: {
        connectNative() {
          return nativePort;
        },
      },
      storage: {
        session: createStorageArea({
          enabledWindow: {
            windowId: 8,
            title: 'Restored Window',
            enabledAt: 123,
          },
        }),
      },
    }),
    query: `test-background-native-restored-access-${Date.now()}-${Math.random()}`,
  });

  await flushAsyncWork();
  await waitForCondition(() => Boolean(findMessage(nativeMessages, 'host.access_update')));

  assert.deepEqual(getNativeModule(loaded).getStateForTest().enabledWindow, {
    windowId: 8,
    title: 'Restored Window',
    enabledAt: 123,
  });
  assert.deepEqual(findMessage(nativeMessages, 'host.access_update'), {
    type: 'host.access_update',
    accessEnabled: true,
    accessSettings: getAccessSettingsSnapshot(getNativeModule(loaded).getStateForTest()),
    enabledWindow: { windowId: 8, title: 'Restored Window', enabledAt: 123 },
  });
});

test('background native tab updates log non-recoverable console priming failures', async () => {
  const loggedErrors: Error[] = [];
  const savedConsoleError = console.error;
  const loaded = await loadBackground({
    chrome: createChromeFake({
      tabs: {
        async get(tabId: number) {
          return {
            id: tabId,
            windowId: 8,
            title: 'Current Window',
            url: 'https://example.com/current',
            status: 'complete',
          };
        },
      },
      scripting: {
        async executeScript() {
          throw new Error('console priming failed');
        },
      },
    }),
    query: `test-background-native-console-prime-error-${Date.now()}-${Math.random()}`,
  });

  console.error = (error: unknown) => {
    loggedErrors.push(error instanceof Error ? error : new Error(String(error)));
  };

  try {
    getNativeModule(loaded).getStateForTest().enabledWindow = {
      windowId: 8,
      title: 'Current Window',
      enabledAt: Date.now(),
    };

    getTabsOnUpdated(loaded.chrome).dispatch(
      31,
      { status: 'complete' },
      {
        id: 31,
        windowId: 8,
        title: 'Current Window',
        url: 'https://example.com/current',
        status: 'complete',
      }
    );
    await flushAsyncWork();
  } finally {
    console.error = savedConsoleError;
  }

  assert.equal(loggedErrors.length, 1);
  assert.equal(loggedErrors[0]?.message, 'console priming failed');
});

test('background native scheduleNativeReconnect backs off and clears the prior reconnect timer', async () => {
  const nativeMessages: unknown[] = [];
  const nativePort = createNativePort(nativeMessages);
  const loaded = await loadBackground({
    chrome: createChromeFake({
      runtime: {
        connectNative() {
          return nativePort;
        },
      },
    }),
    query: `test-background-native-backoff-${Date.now()}-${Math.random()}`,
  });

  const timers = installManualTimers();
  try {
    const nativeModule = getNativeModule(loaded);
    const state = nativeModule.getStateForTest();
    const staleStatusTimer = { id: 'status-timeout' } as unknown as ReturnType<typeof setTimeout>;
    state.setupStatus = createSetupStatus();
    state.setupStatusPending = true;
    state.setupStatusPendingRequestId = 'pending-status';
    state.setupStatusUpdatedAt = 123;
    state.setupStatusError = 'stale';
    state.setupStatusTimeoutId = staleStatusTimer;

    nativeModule.scheduleNativeReconnect('bridge down', {
      method: 'native.disconnect',
      summaryPrefix: 'Native host disconnected',
      updateDisconnectedUi: false,
    });
    nativeModule.scheduleNativeReconnect('still down', {
      method: 'native.disconnect',
      summaryPrefix: 'Native host disconnected',
      updateDisconnectedUi: false,
    });
    await waitForCondition(
      () =>
        state.actionLog.at(-1)?.summary ===
        'Native host disconnected (attempt 2): still down. Reconnecting in 4000ms.'
    );

    assert.equal(state.nativeReconnectAttempts, 2);
    assert.equal(state.setupStatus, null);
    assert.equal(state.setupStatusPending, false);
    assert.equal(state.setupStatusPendingRequestId, null);
    assert.equal(state.setupStatusUpdatedAt, 0);
    assert.equal(state.setupStatusError, 'still down');
    assert.equal(state.setupStatusTimeoutId, null);
    assert.deepEqual(
      timers.scheduled.map((entry) => entry.delay),
      [2000, 4000]
    );
    assert.deepEqual(timers.cleared, [staleStatusTimer, timers.scheduled[0].handle]);
    assert.equal(
      state.actionLog.at(-1)?.summary,
      'Native host disconnected (attempt 2): still down. Reconnecting in 4000ms.'
    );
  } finally {
    timers.restore();
  }
});

test('background native marks the connection unstable after repeated disconnects and keeps the backoff', async () => {
  const nativeMessages: unknown[] = [];
  const nativePort = createNativePort(nativeMessages);
  const portPair = createMessagePortPair({ leftName: 'ui-popup', rightName: 'agent' });
  const loaded = await loadBackground({
    chrome: createChromeFake({
      runtime: {
        connectNative() {
          return nativePort;
        },
      },
    }),
    query: `test-background-native-unstable-${Date.now()}-${Math.random()}`,
  });

  getRuntimeOnConnect(loaded.chrome).dispatch(portPair.left.port);
  await flushAsyncWork();
  portPair.left.postedMessages.length = 0;

  const timers = installManualTimers();
  try {
    const nativeModule = getNativeModule(loaded);
    const state = nativeModule.getStateForTest();

    for (let attempt = 0; attempt < 3; attempt += 1) {
      nativeModule.scheduleNativeReconnect('daemon exited', {
        method: 'native.disconnect',
        summaryPrefix: 'Native host disconnected',
        updateDisconnectedUi: true,
      });
    }
    await flushAsyncWork();

    assert.equal(state.nativeUnstable, true);
    assert.equal(state.nativeDisconnectTimes.length, 3);
    const lastStatus = portPair.left.postedMessages
      .filter(
        (message): message is { type: string; connected: boolean; unstable: boolean } =>
          typeof message === 'object' &&
          message !== null &&
          'type' in message &&
          message.type === 'native.status'
      )
      .at(-1);
    assert.equal(lastStatus?.unstable, true);

    // Reconnect and let the stability window close: the connection stays
    // flagged unstable and the reconnect backoff is not reset.
    const reconnectTimer = timers.scheduled.at(-1);
    reconnectTimer?.callback();
    const stabilityTimer = timers.scheduled.at(-1);
    assert.equal(stabilityTimer?.delay, 500);
    stabilityTimer?.callback();
    await flushAsyncWork();

    assert.equal(state.nativeUnstable, true);
    assert.equal(state.nativeError, 'daemon exited', 'the notice keeps its cause');
    assert.notEqual(state.nativeReconnectAttempts, 0);
    const connectedStatus = portPair.left.postedMessages
      .filter(
        (message): message is { type: string; connected: boolean; unstable: boolean } =>
          typeof message === 'object' &&
          message !== null &&
          'type' in message &&
          message.type === 'native.status' &&
          'connected' in message &&
          message.connected === true
      )
      .at(-1);
    assert.equal(connectedStatus?.unstable, true);

    const unstableRecheckTimer = timers.scheduled.find((entry) => entry.delay > 50_000);
    assert.equal(
      typeof unstableRecheckTimer?.delay === 'number' && unstableRecheckTimer.delay > 500,
      true
    );
    const now = Date.now();
    state.nativeDisconnectTimes = [now - 70_000, now - 65_000, now - 61_000];
    unstableRecheckTimer?.callback();
    await flushAsyncWork();

    assert.equal(state.nativeUnstable, false);
    assert.equal(state.nativeError, null);
    assert.equal(state.nativeReconnectAttempts, 0);
    const recoveredStatus = portPair.left.postedMessages
      .filter(
        (message): message is { type: string; connected: boolean; unstable: boolean } =>
          typeof message === 'object' &&
          message !== null &&
          'type' in message &&
          message.type === 'native.status' &&
          'unstable' in message &&
          message.unstable === false
      )
      .at(-1);
    assert.equal(recoveredStatus?.connected, true);
  } finally {
    timers.restore();
  }
});

test('background native surfaces bootstrap failures before the native port disconnects', async () => {
  const nativeMessages: unknown[] = [];
  const nativePort = createNativePort(nativeMessages);
  const portPair = createMessagePortPair({ leftName: 'ui-sidepanel', rightName: 'agent' });
  const timers = installManualTimers();

  try {
    const loaded = await loadBackground({
      chrome: createChromeFake({
        runtime: {
          connectNative() {
            return nativePort;
          },
        },
      }),
      query: `test-background-native-bootstrap-failure-${Date.now()}-${Math.random()}`,
    });

    getRuntimeOnConnect(loaded.chrome).dispatch(portPair.left.port);
    await flushAsyncWork();
    portPair.left.postedMessages.length = 0;

    const nativeModule = getNativeModule(loaded);
    const state = nativeModule.getStateForTest();
    nativePort.onMessage.dispatch({
      type: 'host.bridge_response',
      response: createFailure(
        'native_bootstrap',
        ERROR_CODES.NATIVE_HOST_UNAVAILABLE,
        'Permission denied'
      ),
    });
    await flushAsyncWork();

    assert.equal(state.pendingNativePort, null);
    assert.equal(state.nativeReconnectAttempts, 1);
    assert.equal(
      state.actionLog.at(-1)?.summary,
      'Native host startup failed (attempt 1): Permission denied. Reconnecting in 2000ms.'
    );
    assert.deepEqual(findMessage(portPair.left.postedMessages, 'native.status'), {
      type: 'native.status',
      connected: false,
      unstable: false,
      error: 'Permission denied',
    });

    nativePort.onDisconnect.dispatch();
    await flushAsyncWork();
    assert.equal(state.nativeReconnectAttempts, 1);
  } finally {
    timers.restore();
  }
});

test('background native scheduleNativeReconnect broadcasts disconnect state and logs reconnect recovery', async () => {
  const firstPortMessages: unknown[] = [];
  const secondPortMessages: unknown[] = [];
  const firstNativePort = createNativePort(firstPortMessages);
  const secondNativePort = createNativePort(secondPortMessages);
  const connectedPorts = [firstNativePort, secondNativePort];
  let connectCalls = 0;
  const portPair = createMessagePortPair({ leftName: 'ui-popup', rightName: 'agent' });
  const loaded = await loadBackground({
    chrome: createChromeFake({
      runtime: {
        connectNative() {
          const port = connectedPorts[connectCalls];
          connectCalls += 1;
          if (!port) {
            throw new Error('Unexpected connectNative call');
          }
          return port;
        },
      },
    }),
    query: `test-background-native-reconnect-${Date.now()}-${Math.random()}`,
  });

  getRuntimeOnConnect(loaded.chrome).dispatch(portPair.left.port);
  await flushAsyncWork();
  portPair.left.postedMessages.length = 0;

  const timers = installManualTimers();
  try {
    const nativeModule = getNativeModule(loaded);
    const state = nativeModule.getStateForTest();
    state.setupStatus = createSetupStatus();

    nativeModule.scheduleNativeReconnect('native host exited', {
      method: 'native.disconnect',
      summaryPrefix: 'Native host disconnected',
      updateDisconnectedUi: true,
    });
    await flushAsyncWork();

    assert.equal(state.nativePort, null);
    assert.equal(state.nativeReconnectAttempts, 1);
    assert.deepEqual(findMessage(portPair.left.postedMessages, 'native.status'), {
      type: 'native.status',
      connected: false,
      unstable: false,
      error: 'native host exited',
    });
    assert.deepEqual(portPair.left.postedMessages.at(-1), {
      type: 'state.sync',
      state: {
        nativeConnected: false,
        nativeUnstable: false,
        nativeError: 'native host exited',
        nativeHostVersion: null,
        daemonProxy: null,
        accessSettings: DEFAULT_ACCESS_SETTINGS,
        currentTab: null,
        otherEnabledWindows: [],
        setupStatus: null,
        setupStatusPending: false,
        setupStatusError: null,
        setupInstallPendingKey: null,
        setupInstallError: null,
        actionLog: [state.actionLog[0]],
      },
    });
    assert.equal(timers.scheduled[0]?.delay, 2000);

    timers.scheduled[0].callback();
    assert.equal(connectCalls, 2);
    assert.equal(timers.scheduled[1]?.delay, 500);
    assert.deepEqual(secondPortMessages, [
      { type: 'host.identity', mutationScheduling: true, tokenEstimates: true },
    ]);

    timers.scheduled[1].callback();
    await flushAsyncWork();

    assert.equal(state.nativePort, secondNativePort);
    assert.equal(state.nativeReconnectAttempts, 0);
    assert.deepEqual(findMessage(portPair.left.postedMessages, 'native.status'), {
      type: 'native.status',
      connected: false,
      unstable: false,
      error: 'native host exited',
    });
    assert.equal(
      portPair.left.postedMessages.some(
        (message) =>
          typeof message === 'object' &&
          message !== null &&
          'type' in message &&
          message.type === 'native.status' &&
          'connected' in message &&
          message.connected === true
      ),
      true
    );
    assert.equal(findMessage(secondPortMessages, 'host.activity')?.type, 'host.activity');
    const identity = findMessage(secondPortMessages.slice(1), 'host.identity');
    assert.equal(identity?.browserExtensionId, 'test-extension-id');
    assert.equal(identity?.tokenEstimates, true);
    assert.equal(
      getBridgeRequestMethod(findMessage(secondPortMessages, 'host.bridge_request')),
      'setup.get_status'
    );
    assert.equal(
      state.actionLog.at(-2)?.summary,
      'Native host disconnected (attempt 1): native host exited. Reconnecting in 2000ms.'
    );
    assert.equal(state.actionLog.at(-1)?.summary, 'Native host reconnected after 1 attempt.');
  } finally {
    timers.restore();
  }
});

test('background native replies to bridge requests that arrive before the stability window closes', async () => {
  const firstPortMessages: unknown[] = [];
  const secondPortMessages: unknown[] = [];
  const firstNativePort = createNativePort(firstPortMessages);
  const secondNativePort = createNativePort(secondPortMessages);
  const connectedPorts = [firstNativePort, secondNativePort];
  let connectCalls = 0;
  const loaded = await loadBackground({
    chrome: createChromeFake({
      runtime: {
        connectNative() {
          const port = connectedPorts[connectCalls];
          connectCalls += 1;
          if (!port) {
            throw new Error('Unexpected connectNative call');
          }
          return port;
        },
      },
    }),
    query: `test-background-native-early-reply-${Date.now()}-${Math.random()}`,
  });

  const timers = installManualTimers();
  try {
    const nativeModule = getNativeModule(loaded);
    const state = nativeModule.getStateForTest();

    nativeModule.scheduleNativeReconnect('native host exited', {
      method: 'native.disconnect',
      summaryPrefix: 'Native host disconnected',
      updateDisconnectedUi: true,
    });
    await flushAsyncWork();

    timers.scheduled[0].callback();
    assert.equal(connectCalls, 2);
    assert.equal(state.nativePort, null);
    assert.equal(state.pendingNativePort, secondNativePort);
    assert.equal(findMessage(firstPortMessages, 'host.identity')?.tokenEstimates, true);
    assert.equal(findMessage(secondPortMessages, 'host.identity')?.tokenEstimates, true);

    secondNativePort.onMessage.dispatch(
      createRequest({ id: 'early-request', method: 'skill.get_runtime_context' })
    );
    await flushAsyncWork();

    const earlyResponse = secondPortMessages.find(
      (message): message is Record<string, unknown> =>
        typeof message === 'object' &&
        message !== null &&
        'id' in message &&
        (message as { id?: unknown }).id === 'early-request'
    );
    assert.equal(earlyResponse?.ok, true);

    const stabilityTimer = timers.scheduled.find((entry) => entry.delay === 500);
    assert.notEqual(stabilityTimer, undefined);
    stabilityTimer?.callback();
    await flushAsyncWork();

    assert.equal(state.nativePort, secondNativePort);
    assert.equal(state.pendingNativePort, null);
  } finally {
    timers.restore();
  }
});

test('background native enable flow broadcasts synced UI state and posts an access update', async () => {
  const nativeMessages: unknown[] = [];
  const nativePort = createNativePort(nativeMessages);
  const popupPort = createMessagePortPair({ leftName: 'ui-popup', rightName: 'agent' });
  const sidePanelPort = createMessagePortPair({ leftName: 'ui-sidepanel', rightName: 'agent' });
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
      async sendMessage() {
        return { ok: true };
      },
    },
    alarms: {
      async create() {},
      async clear() {
        return true;
      },
    },
    scripting: {
      async executeScript() {
        return [{ result: { entries: [], dropped: 0 } }];
      },
    },
  });
  const loaded = await loadBackground({
    chrome,
    query: `test-background-native-access-update-${Date.now()}-${Math.random()}`,
  });

  getRuntimeOnConnect(loaded.chrome).dispatch(popupPort.left.port);
  getRuntimeOnConnect(loaded.chrome).dispatch(sidePanelPort.left.port);
  await flushAsyncWork();
  popupPort.left.postedMessages.length = 0;
  sidePanelPort.left.postedMessages.length = 0;

  popupPort.left.dispatchMessage({ type: 'scope.set_enabled', enabled: true });
  await flushAsyncWork();
  await waitForCondition(() => getStateSyncMessages(popupPort.left.postedMessages).length > 0);

  const state = getNativeModule(loaded).getStateForTest();
  assert.equal(state.enabledWindow?.windowId, 8);

  const popupSync = getStateSyncMessages(popupPort.left.postedMessages).at(-1);
  const sidePanelSync = getStateSyncMessages(sidePanelPort.left.postedMessages).at(-1);
  assert.deepEqual(popupSync, {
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
        title: 'Current Window',
        url: 'https://example.com/current',
        enabled: true,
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
      actionLog: [],
    },
  });
  assert.deepEqual(sidePanelSync, popupSync);
  await waitForCondition(() => Boolean(findMessage(nativeMessages, 'host.access_update')));
  assert.deepEqual(findMessage(nativeMessages, 'host.access_update'), {
    type: 'host.access_update',
    accessEnabled: true,
    accessSettings: getAccessSettingsSnapshot(state),
    enabledWindow: state.enabledWindow,
  });
});

test('background native page.get_network falls back to an empty buffer when the page read returns no result', async () => {
  const executeScriptCalls: NetworkExecuteScriptCall[] = [];
  const activeTab = {
    id: 75,
    windowId: 7,
    active: true,
    title: 'Network buffer page',
    url: 'https://example.com/network-buffer',
    status: 'complete',
  } as chrome.tabs.Tab;
  const loaded = await loadBackground({
    chrome: createChromeFake({
      tabs: {
        async query(queryInfo: chrome.tabs.QueryInfo = {}) {
          if (queryInfo.active && queryInfo.windowId === activeTab.windowId) {
            return [activeTab];
          }
          if (queryInfo.active && queryInfo.lastFocusedWindow) {
            return [];
          }
          return [];
        },
        async get(tabId: number) {
          assert.equal(tabId, activeTab.id);
          return activeTab;
        },
      },
      windows: {
        async get(windowId: number) {
          return { id: windowId };
        },
      },
      scripting: {
        async executeScript(details: ExecuteScriptDetails) {
          executeScriptCalls.push({
            target: details.target,
            world: details.world,
            args: Array.isArray(details.args) ? details.args : null,
          });
          return [];
        },
      },
    }),
    query: `test-background-native-network-empty-${Date.now()}-${Math.random()}`,
  });

  getNativeModule(loaded).getStateForTest().enabledWindow = {
    windowId: activeTab.windowId,
    title: 'Enabled Window',
    enabledAt: Date.now(),
  };

  const response = await loaded.dispatch(
    createRequest({
      id: 'native-page-network-empty',
      method: 'page.get_network',
    })
  );

  if (!response.ok) {
    assert.fail(response.error.message);
  }
  assert.equal(response.meta?.method, 'page.get_network');
  assert.deepEqual(response.result, {
    entries: [],
    count: 0,
    total: 0,
    filteredTotal: 0,
    dropped: 0,
    abandoned: 0,
    source: 'fetch-xhr',
    capture: null,
    armed: true,
    armedDuringCapture: true,
    captureState: 'instrumented',
    startedAt: null,
    inflight: 0,
    ownershipHeld: false,
    provenance: 'page_main_world',
    integrity: 'untrusted',
    truncated: false,
    truncation: { reason: null, limit: 50, omitted: 0 },
  });
  assert.deepEqual(executeScriptCalls, [
    {
      target: { tabId: 75 },
      world: 'MAIN',
      args: [executeScriptCalls[0].args?.[0], executeScriptCalls[0].args?.[1]],
    },
    {
      target: { tabId: 75 },
      world: 'MAIN',
      args: [false, executeScriptCalls[0].args?.[0], false],
    },
  ]);
});

test('background native clearTabBridgeState surfaces unexpected network buffer read failures', async () => {
  const executeScriptCalls: ClearBufferExecuteScriptCall[] = [];
  const loaded = await loadBackground({
    chrome: createChromeFake({
      tabs: {
        async sendMessage(_tabId: number, message: Record<string, unknown>) {
          if (message.type === 'bridge.ping') {
            return { ok: true };
          }

          if (message.type === 'bridge.execute' && message.method === 'patch.list') {
            return { patches: [] };
          }

          return null;
        },
      },
      scripting: {
        async executeScript(details: ExecuteScriptDetails) {
          const source = String(details.func);
          executeScriptCalls.push({
            tabId: details.target?.tabId,
            clear: details.args?.[0],
            source,
          });
          if (source.includes('__bb_console_buffer')) {
            return [{ result: { entries: [], dropped: 0 } }];
          }
          if (source.includes('__bb_network_buffer')) {
            throw new Error('network buffer exploded');
          }
          return [];
        },
      },
    }),
    query: `test-background-native-network-error-${Date.now()}-${Math.random()}`,
  });

  await assert.rejects(getNativeModule(loaded).clearTabBridgeState(91), (error: unknown) => {
    assert(error instanceof AggregateError);
    assert.match(
      getErrorMessageWithCauses(error),
      /Could not stop network capture for tab 91: network buffer exploded/
    );
    return true;
  });
  assert.deepEqual(
    executeScriptCalls.map((call) => ({
      tabId: call.tabId,
      clear: call.clear,
      source: call.source.includes('__bb_console_buffer')
        ? 'console'
        : call.source.includes('__bb_network_buffer')
          ? 'network'
          : 'other',
    })),
    [
      {
        tabId: 91,
        clear: true,
        source: 'console',
      },
      {
        tabId: 91,
        clear: true,
        source: 'network',
      },
      { tabId: 91, clear: undefined, source: 'other' },
    ]
  );
});

test('background native enable flow injects content scripts after ping timeouts and skips restricted tabs', async () => {
  const nativeMessages: unknown[] = [];
  const sendMessageCalls: SendMessageCall[] = [];
  const executeScriptCalls: ClassifiedExecuteScriptCall[] = [];
  const nativePort = createNativePort(nativeMessages);
  const portPair = createMessagePortPair({ leftName: 'ui-popup', rightName: 'agent' });
  const tabsById = new Map([
    [
      41,
      {
        id: 41,
        windowId: 8,
        title: 'Scriptable Tab',
        url: 'https://example.com/scriptable',
        status: 'complete',
      },
    ],
    [
      42,
      {
        id: 42,
        windowId: 8,
        title: 'Restricted Tab',
        url: 'chrome://settings',
        status: 'complete',
      },
    ],
  ]);
  const loaded = await loadBackground({
    chrome: createChromeFake({
      runtime: {
        connectNative() {
          return nativePort;
        },
      },
      tabs: {
        async query(queryInfo: chrome.tabs.QueryInfo = {}) {
          if (queryInfo.active && queryInfo.lastFocusedWindow) {
            return [tabsById.get(41)];
          }
          if (queryInfo.windowId === 8) {
            return [tabsById.get(41), tabsById.get(42)];
          }
          return [];
        },
        async get(tabId: number) {
          const tab = tabsById.get(tabId);
          if (!tab) {
            throw new Error(`No tab with id: ${tabId}.`);
          }
          return tab;
        },
        async sendMessage(tabId: number, message: Record<string, unknown>) {
          sendMessageCalls.push({
            tabId,
            type: String(message.type),
            method: typeof message.method === 'string' ? message.method : undefined,
          });
          if (message.type === 'bridge.ping' && tabId === 41) {
            return new Promise(() => {});
          }
          return { ok: true };
        },
      },
      scripting: {
        async executeScript(details: ExecuteScriptDetails) {
          executeScriptCalls.push({
            tabId: details.target?.tabId,
            kind: classifyExecuteScript(details),
            files: Array.isArray(details.files) ? details.files.map(String) : undefined,
          });
          if (details.target?.tabId === 42) {
            throw new Error('Cannot access contents of url "chrome://settings".');
          }
          if (Array.isArray(details.args)) {
            return [{ result: { entries: [], dropped: 0 } }];
          }
          return [];
        },
      },
    }),
    query: `test-background-native-content-script-timeout-${Date.now()}-${Math.random()}`,
  });

  getRuntimeOnConnect(loaded.chrome).dispatch(portPair.left.port);
  await flushAsyncWork();
  portPair.left.postedMessages.length = 0;

  const timers = installManualTimers();
  try {
    portPair.left.dispatchMessage({ type: 'scope.set_enabled', enabled: true });
    await flushAsyncWork();
    await waitForCondition(() => timers.scheduled.length === 1);

    assert.equal(timers.scheduled.length, 1);
    // The timer covers the time left until a deadline, so a clock tick between
    // computing the deadline and arming the timer shortens it slightly.
    const pingDelay = timers.scheduled[0]?.delay ?? Number.NaN;
    assert.ok(pingDelay > 4900 && pingDelay <= 5000, `unexpected ping timeout ${pingDelay}`);

    timers.scheduled[0].callback();
    await flushAsyncWork();

    assert.deepEqual(sendMessageCalls, [
      {
        tabId: 41,
        type: 'bridge.ping',
        method: undefined,
      },
    ]);
    assert.deepEqual(
      executeScriptCalls.filter((call) => call.kind === 'inject'),
      [
        {
          tabId: 41,
          kind: 'inject',
          files: [
            'src/content-script-helpers.js',
            'src/content-dom-baseline.js',
            'src/content-element-registry.js',
            'src/content-dom-query.js',
            'src/content-input.js',
            'src/content-patch.js',
            'src/content-script.js',
          ],
        },
      ]
    );
    assert.equal(
      portPair.left.postedMessages.some(
        (message) =>
          typeof message === 'object' &&
          message !== null &&
          'type' in message &&
          message.type === 'toggle.error'
      ),
      false
    );
  } finally {
    timers.restore();
  }
});

test('background native clearTabBridgeState swallows restricted content script cleanup failures', async () => {
  const sendMessageCalls: SendMessageCall[] = [];
  const executeScriptCalls: ClassifiedExecuteScriptCall[] = [];
  const loaded = await loadBackground({
    chrome: createChromeFake({
      tabs: {
        async sendMessage(tabId: number, message: Record<string, unknown>) {
          sendMessageCalls.push({
            tabId,
            type: String(message.type),
            method: typeof message.method === 'string' ? message.method : undefined,
          });
          throw new Error('Receiving end does not exist.');
        },
      },
      scripting: {
        async executeScript(details: ExecuteScriptDetails) {
          executeScriptCalls.push({
            tabId: details.target?.tabId,
            kind: classifyExecuteScript(details),
          });
          throw new Error('Cannot access contents of url "chrome://settings".');
        },
      },
    }),
    query: `test-background-native-content-script-restricted-${Date.now()}-${Math.random()}`,
  });

  await assert.doesNotReject(getNativeModule(loaded).clearTabBridgeState(92));
  assert.deepEqual(sendMessageCalls, [
    {
      tabId: 92,
      type: 'bridge.ping',
      method: undefined,
    },
  ]);
  assert.deepEqual(executeScriptCalls, [
    {
      tabId: 92,
      kind: 'console',
    },
    {
      tabId: 92,
      kind: 'network',
    },
    {
      tabId: 92,
      kind: 'inject',
    },
  ]);
});

test('background native reports registration and relay failures from the native host', async () => {
  for (const [id, summary] of [
    [
      'native_register',
      'Native host startup failed (attempt 1): Token rejected. Reconnecting in 2000ms.',
    ],
    ['native_relay', 'Native host disconnected (attempt 1): Token rejected. Reconnecting in 50ms.'],
  ]) {
    const nativePort = createNativePort([]);
    const timers = installManualTimers();
    try {
      const loaded = await loadBackground({
        chrome: createChromeFake({ runtime: { connectNative: () => nativePort } }),
        query: `test-background-${id}-${Date.now()}-${Math.random()}`,
      });
      await flushAsyncWork();
      const state = getNativeModule(loaded).getStateForTest();
      nativePort.onMessage.dispatch({
        type: 'host.bridge_response',
        response: createFailure(id, ERROR_CODES.NATIVE_HOST_UNAVAILABLE, 'Token rejected'),
      });
      nativePort.onDisconnect.dispatch();
      await flushAsyncWork();
      assert.equal(state.nativeReconnectAttempts, 1, `${id} schedules one reconnect`);
      assert.equal(state.pendingNativePort, null);
      assert.equal(state.actionLog.at(-1)?.summary, summary);
      // The panel may open later, so the reason is part of its state.
      const panel = createMessagePortPair({ leftName: 'ui-sidepanel', rightName: 'agent' });
      getRuntimeOnConnect(loaded.chrome).dispatch(panel.left.port);
      await flushAsyncWork();
      const [sync] = getStateSyncMessages(panel.left.postedMessages);
      assert.equal(sync?.state.nativeError, 'Token rejected', id);
    } finally {
      timers.restore();
    }
  }
});

test('background native cancels requests when a port drops before it is stable', async () => {
  const state = createExtensionState();
  const port = createNativePort([]);
  let disconnects = 0;
  const timers = installManualTimers();
  try {
    const controller = createNativeConnectionController(
      state,
      {
        runtime: { id: 'a'.repeat(32), connectNative: () => port, lastError: undefined },
        storage: { local: createStorageArea(), session: createStorageArea() },
      } as unknown as typeof chrome,
      {
        async appendActionLogEntry() {},
        broadcastUi() {},
        clearSetupStatus() {},
        async emitUiState() {},
        async handleBridgeRequest() {},
        handleHostStatusMessage: () => false,
        async refreshActionIndicators() {},
        refreshSetupStatus() {},
        reply() {},
        handleDestinationDisconnect: () => void (disconnects += 1),
      }
    );
    controller.connectNative();
    assert.equal(state.pendingNativePort, port, 'the stability timer has not fired');
    port.onDisconnect.dispatch();
    assert.equal(disconnects, 1);
    assert.equal(state.pendingNativePort, null);
  } finally {
    timers.restore();
  }
});
