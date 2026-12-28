import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getAccessStatus,
  sameWindowGrant,
  normalizeStoredEnabledWindow,
  restoreEnabledWindowState,
} from '../src/background-access.js';

type AccessChrome = Parameters<typeof getAccessStatus>[0]['chrome'];

test('access grants survive title updates but reject revocation and replacement grants', () => {
  const captured = { windowId: 7, title: 'Root', enabledAt: 123 };
  assert.equal(sameWindowGrant(captured, { ...captured, title: 'Child' }), true);
  assert.equal(sameWindowGrant(captured, null), false);
  assert.equal(sameWindowGrant(null, null), false);
  assert.equal(sameWindowGrant(captured, { ...captured, enabledAt: 124 }), false);
  assert.equal(sameWindowGrant(captured, { ...captured, windowId: 8 }), false);
});

test('restoreEnabledWindow rehydrates state from chrome.storage', async () => {
  const state = {
    enabledWindow: null,
  };
  const accessUpdates: boolean[] = [];

  await restoreEnabledWindowState({
    chrome: {
      storage: {
        session: {
          async get(key) {
            assert.equal(key, 'enabledWindow');
            return {
              enabledWindow: {
                windowId: '7',
                title: 'Workspace',
                enabledAt: 123,
              },
            };
          },
        },
      },
    },
    state,
    storageKey: 'enabledWindow',
    sendAccessUpdate(enabled) {
      accessUpdates.push(enabled);
    },
  });

  assert.deepEqual(state.enabledWindow, {
    windowId: 7,
    title: 'Workspace',
    enabledAt: 123,
  });
  assert.deepEqual(accessUpdates, [true]);
});

test('restoreEnabledWindow clears invalid stored state without sending an access update', async () => {
  const state = {
    enabledWindow: {
      windowId: 4,
      title: 'Old',
      enabledAt: 99,
    },
  };
  const accessUpdates: boolean[] = [];

  await restoreEnabledWindowState({
    chrome: {
      storage: {
        session: {
          async get() {
            return {
              enabledWindow: {
                windowId: 'not-a-number',
              },
            };
          },
        },
      },
    },
    state,
    storageKey: 'enabledWindow',
    sendAccessUpdate(enabled) {
      accessUpdates.push(enabled);
    },
  });

  assert.equal(state.enabledWindow, null);
  assert.deepEqual(accessUpdates, []);
});

test('normalizeStoredEnabledWindow fills defaults for optional fields', () => {
  assert.deepEqual(
    normalizeStoredEnabledWindow({ windowId: 9 }, () => 456),
    {
      windowId: 9,
      title: '',
      enabledAt: 456,
    }
  );
});

test('getAccessStatus reports access_disabled when no window is enabled', async () => {
  const status = await getAccessStatus({
    chrome: {
      windows: {
        async get() {
          throw new Error('should not be called');
        },
      },
      tabs: {
        async query() {
          throw new Error('should not be called');
        },
      },
    } as unknown as AccessChrome,
    state: { enabledWindow: null },
    async clearEnabledWindowIfGone() {
      return false;
    },
    isRestrictedAutomationUrl() {
      return false;
    },
  });

  assert.deepEqual(status, {
    enabled: false,
    windowId: null,
    routeTabId: null,
    routeReady: false,
    routeUrl: '',
    reason: 'access_disabled',
  });
});

test('getAccessStatus reports enabled_window_missing when the enabled window is gone', async () => {
  let clearedCalls = 0;
  const status = await getAccessStatus({
    chrome: {
      windows: {
        async get() {
          throw new Error('window missing');
        },
      },
      tabs: {
        async query() {
          throw new Error('should not query tabs after clearing');
        },
      },
    } as unknown as AccessChrome,
    state: {
      enabledWindow: {
        windowId: 7,
        title: 'Workspace',
        enabledAt: 1,
      },
    },
    async clearEnabledWindowIfGone() {
      clearedCalls += 1;
      return true;
    },
    isRestrictedAutomationUrl() {
      return false;
    },
  });

  assert.equal(clearedCalls, 1);
  assert.deepEqual(status, {
    enabled: false,
    windowId: null,
    routeTabId: null,
    routeReady: false,
    routeUrl: '',
    reason: 'enabled_window_missing',
  });
});

test('getAccessStatus reports no_routable_active_tab when the active tab lacks a routable target', async () => {
  const queries: Array<{ active: boolean; windowId: number }> = [];
  const status = await getAccessStatus({
    chrome: {
      windows: {
        async get(windowId: number) {
          assert.equal(windowId, 7);
        },
      },
      tabs: {
        async query(query: { active: boolean; windowId: number }) {
          queries.push(query);
          return [{ url: 'https://example.com' }];
        },
      },
    } as unknown as AccessChrome,
    state: {
      enabledWindow: {
        windowId: 7,
        title: 'Workspace',
        enabledAt: 1,
      },
    },
    async clearEnabledWindowIfGone() {
      return false;
    },
    isRestrictedAutomationUrl() {
      return false;
    },
  });

  assert.deepEqual(queries, [{ active: true, windowId: 7 }]);
  assert.deepEqual(status, {
    enabled: true,
    windowId: 7,
    routeTabId: null,
    routeReady: false,
    routeUrl: '',
    reason: 'no_routable_active_tab',
  });
});

test('getAccessStatus reports restricted_page when the active tab cannot be automated', async () => {
  const status = await getAccessStatus({
    chrome: {
      windows: {
        async get() {},
      },
      tabs: {
        async query() {
          return [{ id: 9, url: 'chrome://extensions' }];
        },
      },
    } as unknown as AccessChrome,
    state: {
      enabledWindow: {
        windowId: 7,
        title: 'Workspace',
        enabledAt: 1,
      },
    },
    async clearEnabledWindowIfGone() {
      return false;
    },
    isRestrictedAutomationUrl(url) {
      return url.startsWith('chrome://');
    },
  });

  assert.deepEqual(status, {
    enabled: true,
    windowId: 7,
    routeTabId: 9,
    routeReady: false,
    routeUrl: 'chrome://extensions',
    reason: 'restricted_page',
  });
});

test('getAccessStatus reports enabled when the active tab is routable', async () => {
  let clearedCalls = 0;
  const status = await getAccessStatus({
    chrome: {
      windows: {
        async get() {
          throw new Error('transient window lookup failure');
        },
      },
      tabs: {
        async query() {
          return [{ id: 12, url: 'https://example.com' }];
        },
      },
    } as unknown as AccessChrome,
    state: {
      enabledWindow: {
        windowId: 7,
        title: 'Workspace',
        enabledAt: 1,
      },
    },
    async clearEnabledWindowIfGone() {
      clearedCalls += 1;
      return false;
    },
    isRestrictedAutomationUrl() {
      return false;
    },
  });

  assert.equal(clearedCalls, 1);
  assert.deepEqual(status, {
    enabled: true,
    windowId: 7,
    routeTabId: 12,
    routeReady: true,
    routeUrl: 'https://example.com',
    reason: 'enabled',
  });
});

test('getAccessStatus reports access that ended during the window lookup', async () => {
  for (const found of [true, false]) {
    const state: Parameters<typeof getAccessStatus>[0]['state'] = {
      enabledWindow: { windowId: 7, title: 'Workspace', enabledAt: 1 },
    };
    const status = await getAccessStatus({
      chrome: {
        windows: {
          async get() {
            state.enabledWindow = null;
            if (!found) throw new Error('No window with id: 7.');
          },
        },
        tabs: { query: async () => [] },
      } as unknown as AccessChrome,
      state,
      clearEnabledWindowIfGone: async () => false,
      isRestrictedAutomationUrl: () => false,
    });
    assert.equal(status.enabled, false);
    assert.equal(status.reason, 'access_disabled');
  }
});

test('getAccessStatus never describes a tab that access moved on from', async () => {
  const grant = (tabId: number | undefined, enabledAt: number) => ({
    windowId: 7,
    title: 'Workspace',
    enabledAt,
    ...(tabId === undefined ? {} : { tabId }),
  });
  for (const { from, to, expected } of [
    { from: grant(41, 1), to: grant(42, 2), expected: { enabled: true, routeTabId: 42 } },
    { from: grant(undefined, 1), to: grant(42, 2), expected: { enabled: true, routeTabId: 42 } },
    { from: grant(41, 1), to: null, expected: { enabled: false, routeTabId: null } },
    // Access that keeps changing has no tab worth naming.
    { from: grant(41, 1), to: 'again', expected: { enabled: true, routeTabId: null } },
  ] as const) {
    const state: Parameters<typeof getAccessStatus>[0]['state'] = { enabledWindow: from };
    let queries = 0;
    const status = await getAccessStatus({
      chrome: {
        windows: { get: async () => ({}) },
        tabs: {
          async query({ active }: { active?: boolean }) {
            queries += 1;
            state.enabledWindow = to === 'again' ? grant(41, 1 + queries) : to;
            return [41, 42]
              .slice(0, active ? 1 : 2)
              .map((id) => ({ id, url: `https://example.com/${id}` }));
          },
        },
      } as unknown as AccessChrome,
      state,
      clearEnabledWindowIfGone: async () => false,
      isRestrictedAutomationUrl: () => false,
    });
    assert.deepEqual({ enabled: status.enabled, routeTabId: status.routeTabId }, expected);
    assert(queries <= 3);
  }
});
