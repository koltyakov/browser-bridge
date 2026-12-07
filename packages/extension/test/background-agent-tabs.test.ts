import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AGENT_TAB_STORAGE_KEY,
  DEFAULT_AGENT_SESSION,
  createAgentTabLeaseStore,
  normalizeAgentSession,
} from '../src/background-agent-tabs.js';
import { createChromeFake, createStorageArea } from '../../../tests/_helpers/chromeFake.ts';
import type { FakeChromeEvent } from '../../../tests/_helpers/chromeFake.ts';
import { loadBackground } from '../../../tests/_helpers/loadBackground.ts';
import {
  createRequest,
  ERROR_CODES,
  summarizeBridgeResponse,
} from '../../../protocol/src/index.js';
import type { BridgeMethod, BridgeResponse } from '../../../protocol/src/types.js';
import type { ExtensionState } from '../src/background-state.js';
import type { AgentTabUiState } from '../src/background-ui.js';
import { createMessagePortPair } from '../../../tests/_helpers/messagePort.ts';

type LoadedBackground = Awaited<ReturnType<typeof loadBackground>>;

test('normalizeAgentSession keeps safe ids and falls back to the shared default', () => {
  assert.equal(normalizeAgentSession('mcp_1234-abcd'), 'mcp_1234-abcd');
  assert.equal(normalizeAgentSession('  cli:agent.1  '), 'cli:agent.1');
  assert.equal(normalizeAgentSession(''), DEFAULT_AGENT_SESSION);
  assert.equal(normalizeAgentSession('has spaces'), DEFAULT_AGENT_SESSION);
  assert.equal(normalizeAgentSession('x'.repeat(129)), DEFAULT_AGENT_SESSION);
  assert.equal(normalizeAgentSession(42), DEFAULT_AGENT_SESSION);
});

test('agent tab leases bind, refresh, and expire after idle time', async () => {
  let now = 1_000;
  const store = createAgentTabLeaseStore({ now: () => now, idleMs: 100 });
  assert.equal(await store.get('a'), null);

  await store.bind('a', 11, 7);
  now += 60;
  await store.touch('a');
  now += 60;
  assert.equal((await store.get('a'))?.tabId, 11);

  now += 101;
  assert.equal(await store.get('a'), null);
});

test('agent tab leases close on removal, close on move out, and reopen on move back', async () => {
  const store = createAgentTabLeaseStore();
  await store.bind('a', 11, 7);
  await store.bind('b', 12, 7);

  assert.deepEqual(await store.handleTabMoved(11, 8), ['a']);
  assert.equal((await store.get('a'))?.closed, true);
  assert.deepEqual(await store.handleTabMoved(11, 7), ['a']);
  assert.equal((await store.get('a'))?.closed, false);

  assert.deepEqual(await store.handleTabRemoved(12), ['b']);
  assert.equal((await store.get('b'))?.closed, true);
  assert.deepEqual([...(await store.getWorkingTabIds())], [11]);

  await store.bind('b', 13, 7);
  assert.equal((await store.get('b'))?.closed, false);
});

test('agent tab leases persist across worker restarts', async () => {
  const storage = createStorageArea();
  const first = createAgentTabLeaseStore({ storage });
  await first.bind('mcp_a', 21, 7);
  assert.ok(storage.snapshot()[AGENT_TAB_STORAGE_KEY]);

  const second = createAgentTabLeaseStore({ storage });
  assert.equal((await second.get('mcp_a'))?.tabId, 21);
});

test('agent tab leases rebind a window and evict the least recently used session', async () => {
  let now = 0;
  const store = createAgentTabLeaseStore({ now: () => (now += 1), maxLeases: 2 });
  assert.equal(await store.rebindWindow(7, 30), 1);
  assert.equal((await store.get(DEFAULT_AGENT_SESSION))?.tabId, 30);

  await store.bind('a', 31, 7);
  await store.bind('b', 32, 7);
  assert.equal(await store.get(DEFAULT_AGENT_SESSION), null);
  assert.equal(await store.rebindWindow(7, 33), 2);
  assert.deepEqual(
    (await store.list()).map((lease) => [lease.session, lease.tabId]),
    [
      ['a', 33],
      ['b', 33],
    ]
  );
});

test('recent agent targets survive alternating explicit tabs and worker restarts without changing default routing', async () => {
  const storage = createStorageArea();
  let now = 100;
  const store = createAgentTabLeaseStore({ storage, now: () => now, idleMs: 50 });
  await store.bind('a', 11, 7);
  now = 110;
  await store.bind('a', 12, 7);
  now = 120;
  await store.bind('a', 11, 7);
  assert.equal((await store.get('a'))?.tabId, 11);
  assert.deepEqual((await store.listRecentTabs()).map((tab) => tab.tabId).sort(), [11, 12]);
  const restarted = createAgentTabLeaseStore({ storage, now: () => now, idleMs: 50 });
  assert.deepEqual(await restarted.listRecentTabs(), await store.listRecentTabs());
  now = 165;
  assert.deepEqual(
    (await restarted.listRecentTabs()).map((tab) => tab.tabId),
    [11]
  );
  await restarted.rebindWindow(7, 13);
  assert.deepEqual(
    (await restarted.listRecentTabs()).map((tab) => tab.tabId),
    [13]
  );
});

test('recent targets deduplicate sessions and remove closed or moved tabs independently', async () => {
  const store = createAgentTabLeaseStore({ now: () => 100 });
  await store.bind('a', 11, 7);
  await store.bind('a', 12, 7);
  await store.bind('b', 11, 7);
  assert.equal((await store.listRecentTabs()).length, 2);
  await store.handleTabRemoved(11);
  assert.deepEqual(
    (await store.listRecentTabs()).map((tab) => tab.tabId),
    [12]
  );
  await store.handleTabMoved(12, 8);
  assert.deepEqual(await store.listRecentTabs(), []);
  await store.handleTabMoved(12, 7);
  assert.deepEqual(
    (await store.listRecentTabs()).map((tab) => tab.tabId),
    [12]
  );
  await store.markClosed('a');
  assert.deepEqual(await store.listRecentTabs(), []);
});

test('older stored leases become recent targets and malformed target data is ignored', async () => {
  const storage = createStorageArea({
    [AGENT_TAB_STORAGE_KEY]: {
      legacy: { tabId: 11, windowId: 7, boundAt: 100, lastUsedAt: 100, closed: false },
      malformed: {
        tabId: 12,
        windowId: 7,
        boundAt: 100,
        lastUsedAt: 100,
        recentTabs: [
          null,
          'invalid',
          { tabId: NaN, windowId: 7, lastUsedAt: 100 },
          { tabId: 13, windowId: 8, lastUsedAt: 100 },
          { tabId: 14, windowId: 7, lastUsedAt: 100 },
        ],
      },
    },
  });
  const store = createAgentTabLeaseStore({ storage, now: () => 100 });
  assert.deepEqual(
    (await store.listRecentTabs()).map((tab) => tab.tabId),
    [11, 14]
  );
});

test('recent targets have no tab-count cap, follow window rebinding, and clear with access', async () => {
  const store = createAgentTabLeaseStore({ now: () => 100 });
  for (let tabId = 1; tabId <= 20; tabId += 1) {
    await store.bind('a', tabId, 7);
  }
  const tabs = await store.listRecentTabs();
  assert.deepEqual(
    tabs.map((tab) => tab.tabId),
    Array.from({ length: 20 }, (_, index) => index + 1)
  );
  await store.bind('a', 50, 8);
  assert.deepEqual(await store.listRecentTabs(), [{ tabId: 50, windowId: 8, lastUsedAt: 100 }]);
  await store.clear();
  assert.deepEqual(await store.listRecentTabs(), []);
});

test('all recent targets survive worker restarts and revisits without truncation or duplication', async () => {
  const storage = createStorageArea();
  const store = createAgentTabLeaseStore({ storage, now: () => 100 });
  const ids = Array.from({ length: 64 }, (_, index) => index + 1);
  for (const tabId of ids) await store.bind('a', tabId, 7);
  await store.bind('a', 1, 7);
  const expected = [...ids.slice(1), 1];
  assert.deepEqual(
    (await store.listRecentTabs()).map((tab) => tab.tabId),
    expected
  );
  assert.equal((await store.get('a'))?.tabId, 1);

  const restarted = createAgentTabLeaseStore({ storage, now: () => 100 });
  assert.deepEqual(
    (await restarted.listRecentTabs()).map((tab) => tab.tabId),
    expected
  );
  assert.equal((await restarted.get('a'))?.tabId, 1);
});

/**
 * Two tabs in enabled window 7: the agent's page (81) and the user's mail (82).
 */
async function loadTwoTabBackground(label: string, options: { emitActivated?: boolean } = {}) {
  // Like Chrome, report activation while tabs.update/create is still pending.
  let emitActivated: (tabId: number) => void = () => {};
  const tabs = new Map<number, chrome.tabs.Tab>([
    [81, { id: 81, index: 0, windowId: 7, active: true, title: 'App', url: 'https://app.test/' }],
    [
      82,
      { id: 82, index: 1, windowId: 7, active: false, title: 'Mail', url: 'https://mail.test/' },
    ],
  ] as Array<[number, chrome.tabs.Tab]>);
  const reloads: number[] = [];
  const updates: Array<{ tabId: number; properties: chrome.tabs.UpdateProperties }> = [];
  const windowUpdates: Array<{ windowId: number; properties: chrome.windows.UpdateInfo }> = [];
  const chrome = createChromeFake({
    tabs: {
      async create(properties: chrome.tabs.CreateProperties) {
        const tabId = Math.max(...tabs.keys()) + 1;
        const tab = { id: tabId, title: 'New', ...properties } as chrome.tabs.Tab;
        if (tab.active) {
          for (const existing of tabs.values()) existing.active = false;
        }
        tabs.set(tabId, tab);
        if (tab.active) emitActivated(tabId);
        return { ...tab };
      },
      async update(tabId: number, properties: chrome.tabs.UpdateProperties) {
        updates.push({ tabId, properties });
        const tab = tabs.get(tabId);
        if (!tab) throw new Error(`No tab with id: ${tabId}.`);
        if (properties.active) {
          for (const existing of tabs.values()) existing.active = existing.id === tabId;
        }
        Object.assign(tab, properties);
        if (properties.active) emitActivated(tabId);
        return { ...tab };
      },
      async query(queryInfo: chrome.tabs.QueryInfo = {}) {
        const all = [...tabs.values()].map((tab) => ({ ...tab }));
        if (queryInfo.active) {
          return all.filter((tab) => tab.active && tab.windowId === queryInfo.windowId);
        }
        return all.filter(
          (tab) => queryInfo.windowId === undefined || tab.windowId === queryInfo.windowId
        );
      },
      async get(tabId: number) {
        const tab = tabs.get(tabId);
        if (!tab) throw new Error(`No tab with id: ${tabId}.`);
        return { ...tab };
      },
      async reload(tabId: number) {
        reloads.push(tabId);
      },
    },
    windows: {
      async update(windowId: number, properties: chrome.windows.UpdateInfo) {
        windowUpdates.push({ windowId, properties });
        return { id: windowId, ...properties };
      },
      async get(windowId: number) {
        return { id: windowId };
      },
    },
  });
  const loaded = await loadBackground({ chrome, query: `${label}-${Date.now()}` });
  const state = loaded.module.getStateForTest() as {
    enabledWindow: { windowId: number; title: string; enabledAt: number } | null;
  };
  state.enabledWindow = { windowId: 7, title: 'Enabled', enabledAt: Date.now() };
  if (options.emitActivated) {
    const onActivated = (
      loaded.chrome as unknown as {
        tabs: { onActivated: { dispatch: (...args: unknown[]) => void } };
      }
    ).tabs.onActivated;
    emitActivated = (tabId) => onActivated.dispatch({ tabId, windowId: 7 });
  }

  /** The user brings a tab forward. */
  const activate = (tabId: number) => {
    for (const tab of tabs.values()) tab.active = tab.id === tabId;
    emitActivated(tabId);
  };
  const remove = (tabId: number) => {
    tabs.delete(tabId);
    (
      loaded.chrome as unknown as {
        tabs: { onRemoved: { dispatch: (...args: unknown[]) => void } };
      }
    ).tabs.onRemoved.dispatch(tabId, { windowId: 7, isWindowClosing: false });
  };
  return { loaded, tabs, reloads, updates, windowUpdates, activate, remove };
}

let requestCounter = 0;

/**
 * @param {LoadedBackground} loaded
 */
function call(
  loaded: LoadedBackground,
  method: BridgeMethod,
  options: { session?: string; tabId?: number; params?: Record<string, unknown> } = {}
): Promise<BridgeResponse> {
  requestCounter += 1;
  return loaded.dispatch(
    createRequest({
      id: `agent-tabs-${requestCounter}`,
      method,
      tabId: options.tabId ?? null,
      params: options.params ?? (method === 'navigation.reload' ? { waitForLoad: false } : {}),
      meta: options.session ? { agent_session: options.session } : {},
    })
  );
}

test('agent keeps working without taking focus after the user activates another tab', async () => {
  const { loaded, tabs, reloads, updates, windowUpdates, activate } =
    await loadTwoTabBackground('agent-tabs-sticky');

  const first = await call(loaded, 'navigation.reload');
  assert.equal(first.ok, true);
  assert.equal(first.meta.tab_routing, 'active');
  assert.equal(first.meta.tab_id, 81);

  activate(82);
  const second = await call(loaded, 'navigation.reload');
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.deepEqual(reloads, [81, 81]);
  assert.equal(second.meta.tab_routing, 'working');
  assert.equal(second.meta.active_tab_id, 82);
  assert.match(
    summarizeBridgeResponse(second, 'navigation.reload').summary,
    /working tab 81; the user's active tab is 82/
  );
  const navigated = await call(loaded, 'navigation.navigate', {
    tabId: 81,
    params: { url: 'https://app.test/report', waitForLoad: false },
  });
  assert.equal(navigated.ok, true);
  assert.deepEqual(updates, [{ tabId: 81, properties: { url: 'https://app.test/report' } }]);
  assert.deepEqual(windowUpdates, []);
  assert.equal(tabs.get(81)?.active, false);
  assert.equal(tabs.get(82)?.active, true);
});

test('scheduled mutations report how the gate chose their implicit tab', async () => {
  const { loaded, reloads, activate } = await loadTwoTabBackground('agent-tabs-scheduled');
  const port = loaded.module.getStateForTest().nativePort as unknown as {
    postMessage: (message: unknown) => void;
    onMessage: FakeChromeEvent;
  };
  const post = port.postMessage.bind(port);
  port.postMessage = (message) => {
    const ready = message as { type?: string; requestId?: string };
    if (ready?.type === 'host.mutation_ready')
      queueMicrotask(() =>
        port.onMessage.dispatch({ type: 'host.mutation_granted', requestId: ready.requestId })
      );
    post(message);
  };
  const scheduled = (id: string) =>
    loaded.dispatch(
      createRequest({
        id,
        method: 'navigation.reload',
        params: { waitForLoad: false },
        meta: { mutation_schedule: true, deadline_ms: Date.now() + 5_000 },
      })
    );

  const first = await scheduled('scheduled-active');
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.meta.tab_routing, 'active');
  activate(82);
  const second = await scheduled('scheduled-working');
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(second.meta.tab_routing, 'working');
  assert.equal(second.meta.active_tab_id, 82);
  assert.deepEqual(reloads, [81, 81]);
});

test('creating a working tab preserves user focus unless activation is explicit', async () => {
  const { loaded, tabs, reloads, activate } = await loadTwoTabBackground('agent-tabs-create');
  activate(82);
  const created = await call(loaded, 'tabs.create', { params: { url: 'https://app.test/new' } });
  assert.equal(created.ok, true);
  assert.equal(tabs.get(83)?.active, false);
  assert.equal(tabs.get(82)?.active, true);
  assert.equal((await call(loaded, 'navigation.reload')).ok, true);
  assert.deepEqual(reloads, [83]);

  const foreground = await call(loaded, 'tabs.create', {
    params: { url: 'https://app.test/foreground', active: true },
  });
  assert.equal(foreground.ok, true);
  assert.equal(tabs.get(84)?.active, true);
  assert.equal(tabs.get(83)?.active, false);
  assert.equal(tabs.get(82)?.active, false);
});

test('a closed working tab fails loudly instead of hijacking the active tab', async () => {
  const { loaded, reloads, activate, remove } = await loadTwoTabBackground('agent-tabs-closed');

  assert.equal((await call(loaded, 'navigation.reload')).ok, true);
  activate(82);
  remove(81);
  await new Promise((resolve) => setTimeout(resolve, 0));

  const blocked = await call(loaded, 'navigation.reload');
  assert.equal(blocked.ok, false);
  if (!blocked.ok) {
    assert.equal(blocked.error.code, ERROR_CODES.TAB_MISMATCH);
    assert.deepEqual(blocked.error.details, {
      reason: 'working_tab_closed',
      workingTabId: 81,
      activeTabId: 82,
    });
  }
  assert.deepEqual(reloads, [81]);

  const explicit = await call(loaded, 'navigation.reload', { tabId: 82 });
  assert.equal(explicit.ok, true);
  assert.equal(explicit.meta.tab_routing, 'explicit');
  const followUp = await call(loaded, 'navigation.reload');
  assert.equal(followUp.ok, true);
  assert.deepEqual(reloads, [81, 82, 82]);
});

test('agent sessions keep separate working tabs and tabs.list marks the caller tab', async () => {
  const { loaded, reloads, activate } = await loadTwoTabBackground('agent-tabs-sessions');

  assert.equal((await call(loaded, 'navigation.reload', { session: 'agent-a' })).ok, true);
  activate(82);
  assert.equal((await call(loaded, 'navigation.reload', { session: 'agent-b' })).ok, true);
  assert.equal((await call(loaded, 'navigation.reload', { session: 'agent-a' })).ok, true);
  assert.deepEqual(reloads, [81, 82, 81]);

  const listed = await call(loaded, 'tabs.list', { session: 'agent-b' });
  assert.equal(listed.ok, true);
  if (listed.ok) {
    const result = listed.result as { workingTabId: number; tabs: Array<Record<string, unknown>> };
    assert.equal(result.workingTabId, 82);
    assert.deepEqual(
      result.tabs.map((tab) => [tab.tabId, tab.working === true]),
      [
        [81, false],
        [82, true],
      ]
    );
  }
});

test('opaque pooled-conversation IDs keep explicit reads and implicit actions on separate tabs', async () => {
  const { loaded, reloads, activate } = await loadTwoTabBackground('agent-tabs-conversations');
  const first = `mcp_${'a'.repeat(64)}`;
  const second = `mcp_${'b'.repeat(64)}`;
  for (const [session, tabId] of [
    [first, 81],
    [second, 82],
  ] as const) {
    assert.equal(normalizeAgentSession(session), session);
    assert.equal((await call(loaded, 'page.get_state', { session, tabId })).ok, true);
  }
  activate(82);
  for (const session of [first, second, first]) {
    assert.equal((await call(loaded, 'navigation.reload', { session })).ok, true);
  }
  assert.deepEqual(reloads, [81, 82, 81]);
  const state = loaded.module.getStateForTest() as ExtensionState;
  state.enabledWindow = null;
  for (const session of [first, second]) {
    const denied = await call(loaded, 'navigation.reload', { session });
    assert.equal(denied.ok, false, 'Conversation identity never grants browser access.');
  }
  assert.deepEqual(reloads, [81, 82, 81]);
});

test('tabs.activate moves the calling agent to the activated tab', async () => {
  const { loaded, tabs, reloads, updates } = await loadTwoTabBackground('agent-tabs-activate');

  assert.equal((await call(loaded, 'navigation.reload')).ok, true);
  const activated = await call(loaded, 'tabs.activate', { params: { tabId: 82 } });
  assert.equal(activated.ok, true);
  assert.deepEqual(updates, [{ tabId: 82, properties: { active: true } }]);
  assert.equal(tabs.get(82)?.active, true);
  assert.equal((await call(loaded, 'navigation.reload')).ok, true);
  assert.deepEqual(reloads, [81, 82]);
});

test('tabs.activate respects the switching setting for user tabs only', async () => {
  const { loaded, tabs, updates } = await loadTwoTabBackground('agent-tabs-activate-policy');
  const state = loaded.module.getStateForTest() as ExtensionState;
  state.accessSettings.allowSwitchingActiveTabs = false;

  const denied = await call(loaded, 'tabs.activate', { params: { tabId: 82 } });
  assert.equal(denied.ok, false);
  assert.equal(denied.error?.code, 'ACCESS_DENIED');
  const details = denied.error?.details as Record<string, unknown>;
  assert.equal(details.reason, 'policy_setting_disabled');
  assert.equal(details.setting, 'allowSwitchingActiveTabs');
  assert.equal(details.dispatched, false);
  assert.deepEqual(updates, [], 'a denied switch never touches the tab');
  assert.equal(tabs.get(81)?.active, true);

  // The user's current tab is already in front, so binding to it takes no focus.
  assert.equal((await call(loaded, 'tabs.activate', { params: { tabId: 81 } })).ok, true);

  const created = await call(loaded, 'tabs.create', { params: { url: 'https://app.test/next' } });
  assert.equal(created.ok, true);
  const createdTabId = (created.result as { tabId: number }).tabId;
  assert.equal(tabs.get(createdTabId)?.active, false);
  const switched = await call(loaded, 'tabs.activate', { params: { tabId: createdTabId } });
  assert.equal(switched.ok, true, 'agents can still switch to tabs they created');
  assert.equal(tabs.get(createdTabId)?.active, true);
  assert.equal(tabs.get(82)?.active, false);
});

function assertSwitchingDenied(response: BridgeResponse, message: string) {
  assert.equal(response.ok, false, message);
  const details = response.error?.details as Record<string, unknown>;
  assert.equal(details.reason, 'policy_setting_disabled', message);
  assert.equal(details.setting, 'allowSwitchingActiveTabs', message);
}

test('with switching off, an agent can switch back to the tab it moved focus from', async () => {
  const { loaded, tabs } = await loadTwoTabBackground('agent-tabs-focus-restore', {
    emitActivated: true,
  });
  const state = loaded.module.getStateForTest() as ExtensionState;
  state.accessSettings.allowSwitchingActiveTabs = false;
  const session = 'focus-agent';

  const first = await call(loaded, 'tabs.create', {
    session,
    params: { url: 'https://app.test/one', active: true },
  });
  assert.equal(first.ok, true);
  const second = await call(loaded, 'tabs.create', {
    session,
    params: { url: 'https://app.test/two' },
  });
  assert.equal(second.ok, true);
  const secondTabId = (second.result as { tabId: number }).tabId;
  // Hopping between the agent's own tabs keeps tab 81 as the place to return to.
  assert.equal(
    (await call(loaded, 'tabs.activate', { session, params: { tabId: secondTabId } })).ok,
    true
  );

  assertSwitchingDenied(
    await call(loaded, 'tabs.activate', { session, params: { tabId: 82 } }),
    'other user tabs stay restricted'
  );
  assertSwitchingDenied(
    await call(loaded, 'tabs.activate', { session: 'other-agent', params: { tabId: 81 } }),
    'another agent cannot use this switch'
  );
  assert.equal(tabs.get(secondTabId)?.active, true);

  const restored = await call(loaded, 'tabs.activate', { session, params: { tabId: 81 } });
  assert.equal(restored.ok, true);
  assert.equal(tabs.get(81)?.active, true);

  assertSwitchingDenied(
    await call(loaded, 'tabs.activate', { session, params: { tabId: 82 } }),
    'a restore does not open other user tabs'
  );
});

test('with switching off, a user tab change cancels the switch back', async () => {
  const {
    loaded,
    tabs,
    activate: userActivates,
  } = await loadTwoTabBackground('agent-tabs-focus-user-moved', { emitActivated: true });
  const state = loaded.module.getStateForTest() as ExtensionState;
  state.accessSettings.allowSwitchingActiveTabs = false;
  const session = 'focus-agent';

  const created = await call(loaded, 'tabs.create', {
    session,
    params: { url: 'https://app.test/one', active: true },
  });
  assert.equal(created.ok, true);
  const agentTabId = (created.result as { tabId: number }).tabId;

  // The user looks at another tab, then comes back to the agent's tab.
  userActivates(82);
  userActivates(agentTabId);
  assertSwitchingDenied(
    await call(loaded, 'tabs.activate', { session, params: { tabId: 81 } }),
    'the user changed tabs after the agent switched'
  );
  assert.equal(tabs.get(agentTabId)?.active, true, 'focus stays where the user left it');
});

test('panel shows both targets for one alternating agent and stays scoped to its own tab', async () => {
  const { loaded, remove, tabs } = await loadTwoTabBackground('agent-tabs-panel');
  const faviconTab = tabs.get(82);
  assert.ok(faviconTab);
  faviconTab.favIconUrl = 'https://app.test/favicon.ico';
  const state = loaded.module.getStateForTest() as ExtensionState;
  const pair = createMessagePortPair();
  const port = pair.left.port as unknown as chrome.runtime.Port;
  (loaded.chrome.runtime.onConnect as unknown as FakeChromeEvent).dispatch(port);
  state.uiPorts.set(port, { surface: 'sidepanel', scopeTabId: 81 });
  const emit = async () => {
    pair.left.dispatchMessage({ type: 'state.request', scopeTabId: 81 });
    await new Promise((resolve) => setImmediate(resolve));
  };
  const latest = () => {
    const messages = pair.left.postedMessages as Array<{
      type: string;
      state: { agentTabs?: AgentTabUiState[] };
    }>;
    return messages.filter((message) => message.type === 'state.sync').at(-1)?.state.agentTabs;
  };
  await call(loaded, 'navigation.reload', { session: 'a', tabId: 81 });
  await call(loaded, 'navigation.reload', { session: 'a', tabId: 82 });
  await emit();
  const expected = latest();
  assert.deepEqual(
    expected?.map((tab) => tab.favIconUrl),
    [undefined, 'https://app.test/favicon.ico']
  );
  assert.ok(
    expected?.every((tab) => Number.isFinite(tab.lastActivityAt) && (tab.lastActivityAt ?? 0) > 0)
  );
  assert.deepEqual(
    expected?.map((tab) => [tab.tabId, tab.isCurrent]),
    [
      [81, true],
      [82, false],
    ]
  );
  assert.deepEqual(
    expected?.map((tab) => tab.actionCount),
    [1, 1]
  );
  await call(loaded, 'navigation.reload', { session: 'a', tabId: 81 });
  await call(loaded, 'navigation.reload', { session: 'b', tabId: 82 });
  await emit();
  assert.deepEqual(
    latest()?.map((tab) => [tab.tabId, tab.title, tab.isCurrent]),
    expected?.map((tab) => [tab.tabId, tab.title, tab.isCurrent])
  );
  assert.deepEqual(
    latest()?.map((tab) => tab.actionCount),
    [2, 2]
  );
  const ping = state.actionLog.find((entry) => entry.tabId === 82);
  assert.ok(ping);
  state.actionLog.push({ ...ping, id: 'sibling-ping', method: 'health.ping' });
  await emit();
  assert.deepEqual(
    latest()?.map((tab) => tab.actionCount),
    [2, 2],
    'pings do not inflate action counts'
  );
  const app = tabs.get(81);
  const mail = tabs.get(82);
  assert.ok(app && mail);
  app.index = 1;
  mail.index = 0;
  (loaded.chrome.tabs.onMoved as unknown as FakeChromeEvent).dispatch(81, {
    windowId: 7,
    fromIndex: 0,
    toIndex: 1,
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    latest()?.map((tab) => tab.tabId),
    [82, 81],
    'dragging a tab refreshes browser order'
  );
  await call(loaded, 'navigation.reload', { session: 'a', tabId: 81 });
  await emit();
  assert.deepEqual(
    latest()?.map((tab) => tab.tabId),
    [82, 81],
    'new activity does not change window order'
  );
  remove(82);
  await new Promise((resolve) => setImmediate(resolve));
  await emit();
  assert.deepEqual(
    latest()?.map((tab) => [tab.tabId, tab.isCurrent]),
    [[81, true]]
  );
});
