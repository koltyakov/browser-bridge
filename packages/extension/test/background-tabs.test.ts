import test from 'node:test';
import assert from 'node:assert/strict';

import { ERROR_CODES } from '../../../protocol/src/index.js';
import { enforceTokenBudget } from '../src/background-helpers.js';
import { handleCreateTab, handleListTabs } from '../src/background-tabs.js';
import { makeRequest } from '../../../tests/_helpers/protocolFactories.ts';

const ACCESS_DENIED_WINDOW_OFF = 'Browser Bridge is off for this window.';

type TabQuery = { windowId: number };
type TabCreateProperties = { url: string; active: boolean; windowId: number };
type BridgeErrorLike = Error & { code?: string };

function createChromeTab(overrides: Partial<chrome.tabs.Tab> = {}): chrome.tabs.Tab {
  return {
    id: 1,
    index: 0,
    windowId: 1,
    highlighted: false,
    active: false,
    pinned: false,
    incognito: false,
    selected: false,
    discarded: false,
    autoDiscardable: true,
    groupId: -1,
    frozen: false,
    lastAccessed: Date.now(),
    ...overrides,
  };
}

test('handleListTabs denies access when no window is enabled', async () => {
  let queried = false;

  const response = await handleListTabs(
    makeRequest('tabs.list', {
      id: 'req-list-0',
      params: {},
    }),
    { enabledWindow: null },
    {
      async queryTabs() {
        queried = true;
        return [];
      },
    },
    ACCESS_DENIED_WINDOW_OFF
  );

  assert.equal(queried, false);
  assert.equal(response.ok, false);
  assert.equal(response.error.code, ERROR_CODES.ACCESS_DENIED);
  assert.equal(response.error.message, ACCESS_DENIED_WINDOW_OFF);
});

test('handleListTabs scopes the query to the enabled window and summarizes valid tabs', async () => {
  const queries: TabQuery[] = [];

  const response = await handleListTabs(
    makeRequest('tabs.list', {
      id: 'req-list-1',
      params: {},
    }),
    { enabledWindow: { windowId: 7 } },
    {
      async queryTabs(query) {
        queries.push(query);
        const tabs: chrome.tabs.Tab[] = [
          createChromeTab({
            id: 11,
            windowId: 7,
            active: true,
            title: 'Example',
            url: 'https://example.com/path',
          }),
          createChromeTab({
            id: undefined,
            windowId: 7,
            active: false,
            title: 'Broken',
            url: 'https://example.com/broken',
          }),
          createChromeTab({
            id: 12,
            windowId: 7,
            active: false,
            title: 'Missing URL',
          }),
        ];
        return tabs;
      },
    },
    ACCESS_DENIED_WINDOW_OFF
  );

  assert.deepEqual(queries, [{ windowId: 7 }]);
  assert.equal(response.ok, true);
  assert.deepEqual(response.result, {
    tabs: [
      {
        tabId: 11,
        windowId: 7,
        active: true,
        title: 'Example',
        origin: 'https://example.com',
        url: 'https://example.com/path',
      },
    ],
  });
});

test('handleCreateTab denies access when no window is enabled', async () => {
  let created = false;

  const response = await handleCreateTab(
    makeRequest('tabs.create', {
      id: 'req-create-0',
      params: {},
    }),
    { enabledWindow: null },
    {
      async createTab() {
        created = true;
        return createChromeTab();
      },
    },
    ACCESS_DENIED_WINDOW_OFF
  );

  assert.equal(created, false);
  assert.equal(response.ok, false);
  assert.equal(response.error.code, ERROR_CODES.ACCESS_DENIED);
  assert.equal(response.error.message, ACCESS_DENIED_WINDOW_OFF);
});

test('handleListTabs returns requested pages with explicit omission metadata', async () => {
  const response = await handleListTabs(
    makeRequest('tabs.list', { params: { limit: 12, offset: 10 } }),
    { enabledWindow: { windowId: 7 } },
    {
      async queryTabs() {
        return Array.from({ length: 30 }, (_, index) =>
          createChromeTab({ id: index + 1, windowId: 7, url: 'https://example.com' })
        );
      },
    },
    ACCESS_DENIED_WINDOW_OFF
  );
  assert.equal(response.ok, true);
  const result = response.result as {
    tabs: Array<{ tabId: number }>;
    pagination: { totalCount: number; nextOffset: number };
  };
  assert.equal(result.tabs.length, 12);
  assert.equal(result.tabs[0].tabId, 11);
  assert.equal(result.pagination.totalCount, 30);
  assert.equal(result.pagination.nextOffset, 22);
});

test('tab search matches granted titles and URLs before ranking, counting and paging', async () => {
  const tabs = [
    createChromeTab({ id: 1, title: 'Notes [v2]', url: 'about:blank' }),
    createChromeTab({ id: 2, title: 'Hidden [v2]', url: 'about:blank' }),
    createChromeTab({ id: 3, url: 'https://example.com/[V2]', active: true }),
  ];
  const search = async (query: string, paging: { offset?: number; limit?: number } = {}) => {
    const response = await handleListTabs(
      makeRequest('tabs.list', { params: { query, ...paging } }),
      {
        enabledWindow: { windowId: 1, tabId: 1, enabledAt: 7 },
        aiCreatedTabs: { '3': { windowId: 1, enabledAt: 7 } },
      },
      { queryTabs: async () => tabs },
      ACCESS_DENIED_WINDOW_OFF
    );
    assert.equal(response.ok, true);
    return response.result as {
      filtered: boolean;
      tabs: { tabId: number }[];
      pagination?: { totalCount: number; nextOffset: number | null };
    };
  };
  const raw = await search(' [v2] ');
  assert.equal(raw.filtered, true);
  assert.deepEqual(
    raw.tabs.map((tab) => tab.tabId),
    [1, 3]
  );
  assert.equal(raw.pagination, undefined);
  const first = await search('[V2]', { limit: 1 });
  assert.deepEqual(
    first.tabs.map((tab) => tab.tabId),
    [3]
  );
  assert.equal(first.pagination?.totalCount, 2);
  assert.equal(first.pagination?.nextOffset, 1);
  const last = await search('[V2]', { offset: 1 });
  assert.deepEqual(
    last.tabs.map((tab) => tab.tabId),
    [1]
  );
  assert.equal(last.pagination?.nextOffset, null);
  assert.deepEqual((await search('Hidden')).tabs, []);
});

test('paging a broad tab search fits a budget that rejects all matches', async () => {
  const tabs = Array.from({ length: 250 }, (_, index) =>
    createChromeTab({ id: index + 1, url: `https://example.com/${index}` })
  );
  const search = async (paging: { limit?: number }) => {
    const response = await handleListTabs(
      makeRequest('tabs.list', { params: { query: 'https', ...paging } }),
      { enabledWindow: { windowId: 1 } },
      { queryTabs: async () => tabs },
      ACCESS_DENIED_WINDOW_OFF
    );
    return enforceTokenBudget('tabs.list', response, 500);
  };
  const all = await search({});
  assert.equal(all.ok, false);
  assert.equal(all.error.code, ERROR_CODES.RESULT_TOO_LARGE);

  const page = await search({ limit: 5 });
  assert.equal(page.ok, true);
  const result = page.result as {
    filtered: boolean;
    tabs: { tabId: number }[];
    pagination: { totalCount: number; nextOffset: number };
  };
  assert.equal(result.filtered, true);
  assert.deepEqual(
    result.tabs.map((tab) => tab.tabId),
    [1, 2, 3, 4, 5]
  );
  assert.equal(result.pagination.totalCount, 250);
  assert.equal(result.pagination.nextOffset, 5);
  assert.equal(page.meta?.budget_truncated, false);
});

test('handleCreateTab normalizes the request and creates the tab inside the enabled window', async () => {
  const creates: TabCreateProperties[] = [];

  const response = await handleCreateTab(
    makeRequest('tabs.create', {
      id: 'req-create-1',
      params: {
        url: ' https://example.com/new ',
        active: false,
      },
    }),
    { enabledWindow: { windowId: 9 } },
    {
      async createTab(properties) {
        creates.push(properties);
        return createChromeTab({
          id: 41,
          windowId: properties.windowId,
          active: properties.active,
          title: 'New Tab',
          url: properties.url,
          status: 'complete',
        });
      },
    },
    ACCESS_DENIED_WINDOW_OFF
  );

  assert.deepEqual(creates, [
    {
      url: 'https://example.com/new',
      active: false,
      windowId: 9,
    },
  ]);
  assert.equal(response.ok, true);
  assert.deepEqual(response.result, {
    method: 'tabs.create',
    tabId: 41,
    windowId: 9,
    url: 'https://example.com/new',
    title: 'New Tab',
    status: 'complete',
  });
});

test('concurrent creates share the default ten slots and release failed reservations', async () => {
  const aiCreatedTabs: Record<number, { windowId: number; enabledAt: number }> = {};
  const state = { enabledWindow: { windowId: 9 }, aiCreatedTabs };
  let attempts = 0;
  const create = (id: number) =>
    handleCreateTab(
      makeRequest('tabs.create', { id: String(id), params: {} }),
      state,
      {
        async createTab(_, reservation) {
          attempts++;
          await Promise.resolve();
          if (id === 1) throw new Error('Chrome refused the tab');
          reservation.tabId = id;
          aiCreatedTabs[id] = { windowId: 9, enabledAt: 100 };
          return createChromeTab({ id, windowId: 9 });
        },
      },
      ACCESS_DENIED_WINDOW_OFF
    );
  const results = await Promise.allSettled(Array.from({ length: 11 }, (_, i) => create(i + 1)));
  assert.equal(attempts, 10);
  assert.equal(results[0].status, 'rejected');
  const last = results[10];
  assert.equal(last.status, 'fulfilled');
  assert.equal(last.value.ok, false);
  assert.equal(last.value.error.code, ERROR_CODES.ACCESS_DENIED);
  assert.equal((await create(12)).ok, true);
  assert.equal((await create(13)).ok, false);
});

test('handleCreateTab rejects invalid tab URLs before calling chrome.tabs.create', async () => {
  let created = false;

  await assert.rejects(
    async () => {
      const request = makeRequest('tabs.create', {
        id: 'req-create-2',
        params: {
          url: 'not a url',
        },
      });
      await handleCreateTab(
        request,
        { enabledWindow: { windowId: 9 } },
        {
          async createTab() {
            created = true;
            return createChromeTab();
          },
        },
        ACCESS_DENIED_WINDOW_OFF
      );
    },
    (error: unknown) => {
      assert.equal(error instanceof Error, true);
      const bridgeError = error as BridgeErrorLike;
      assert.equal(bridgeError.code, ERROR_CODES.INVALID_REQUEST);
      assert.match(bridgeError.message, /Invalid tab create URL: not a url/);
      return true;
    }
  );

  assert.equal(created, false);
});
