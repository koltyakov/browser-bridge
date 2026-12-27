import test from 'node:test';
import assert from 'node:assert/strict';

import { BridgeError, ERROR_CODES } from '../../../protocol/src/index.js';
import type { BridgeRequest } from '../../../protocol/src/types.js';
import { handleNavigationRequest } from '../src/background-navigation.js';
import { makeRequest } from '../../../tests/_helpers/protocolFactories.ts';

type NavigationTarget = { tabId: number; windowId: number; title: string; url: string };
type UpdateProperties = { url: string };
type NavigationCalls = {
  update: Array<{ tabId: number; properties: UpdateProperties }>;
  reload: number[];
  goBack: number[];
  goForward: number[];
  wait: Array<{ tabId: number; timeoutMs: number }>;
  get: number[];
  emitUiState: number;
};
type NavigationDependencies = {
  calls: NavigationCalls;
  resolveRequestTarget: (
    request: BridgeRequest,
    options?: { requireScriptable?: boolean }
  ) => Promise<NavigationTarget>;
  updateTab: (tabId: number, properties: UpdateProperties) => Promise<unknown>;
  reloadTab: (tabId: number) => Promise<void>;
  goBack: (tabId: number) => Promise<void>;
  goForward: (tabId: number) => Promise<void>;
  waitForTabComplete: (tabId: number, timeoutMs: number) => Promise<chrome.tabs.Tab>;
  getTab: (tabId: number) => Promise<chrome.tabs.Tab>;
  emitUiState: () => Promise<void>;
};

function tab(fields: Record<string, unknown>): chrome.tabs.Tab {
  return fields as unknown as chrome.tabs.Tab;
}

function createDependencies(
  overrides: Partial<NavigationDependencies> = {}
): NavigationDependencies {
  const calls: NavigationCalls = {
    update: [],
    reload: [],
    goBack: [],
    goForward: [],
    wait: [],
    get: [],
    emitUiState: 0,
  };
  const completedTab = tab({
    id: 17,
    windowId: 4,
    title: 'Example',
    url: 'https://example.com/next',
    status: 'complete',
  });

  return {
    calls,
    async resolveRequestTarget() {
      return {
        tabId: 17,
        windowId: 4,
        title: 'Example',
        url: 'https://example.com/current',
      };
    },
    async updateTab(tabId, properties) {
      calls.update.push({ tabId, properties });
      return completedTab;
    },
    async reloadTab(tabId) {
      calls.reload.push(tabId);
    },
    async goBack(tabId) {
      calls.goBack.push(tabId);
    },
    async goForward(tabId) {
      calls.goForward.push(tabId);
    },
    async waitForTabComplete(tabId, timeoutMs) {
      calls.wait.push({ tabId, timeoutMs });
      return completedTab;
    },
    async getTab(tabId) {
      calls.get.push(tabId);
      return completedTab;
    },
    async emitUiState() {
      calls.emitUiState += 1;
    },
    ...overrides,
  };
}

test('handleNavigationRequest enforces scriptable target resolution before navigation', async () => {
  const dependencies = createDependencies({
    async resolveRequestTarget() {
      throw new BridgeError(ERROR_CODES.ACCESS_DENIED, 'No window enabled');
    },
  });

  await assert.rejects(
    () =>
      handleNavigationRequest(
        makeRequest('navigation.reload', {
          id: 'req-1',
          params: {},
        }),
        dependencies
      ),
    (err) => err instanceof BridgeError && err.code === ERROR_CODES.ACCESS_DENIED
  );

  assert.deepEqual(dependencies.calls.reload, []);
  assert.equal(dependencies.calls.emitUiState, 0);
});

test('handleNavigationRequest rejects unsupported navigation URL schemes', async () => {
  const dependencies = createDependencies();

  await assert.rejects(
    async () => {
      const request = makeRequest('navigation.navigate', {
        id: 'req-2',
        params: { url: 'chrome://settings' },
      });
      await handleNavigationRequest(request, dependencies);
    },
    (error) => {
      const bridgeError = error as Error & { code?: string; message?: string };
      assert.equal(bridgeError.code, ERROR_CODES.INVALID_REQUEST);
      assert.match(String(bridgeError.message), /unsupported protocol/i);
      return true;
    }
  );

  assert.deepEqual(dependencies.calls.update, []);
  assert.equal(dependencies.calls.emitUiState, 0);
});

test('handleNavigationRequest navigates and waits for completion by default', async () => {
  const dependencies = createDependencies();
  const response = await handleNavigationRequest(
    makeRequest('navigation.navigate', {
      id: 'req-3',
      params: { url: 'https://example.com/next', timeoutMs: 999 },
    }),
    dependencies
  );

  assert.deepEqual(dependencies.calls.update, [
    { tabId: 17, properties: { url: 'https://example.com/next' } },
  ]);
  assert.deepEqual(dependencies.calls.wait, [{ tabId: 17, timeoutMs: 999 }]);
  assert.deepEqual(dependencies.calls.get, []);
  assert.equal(dependencies.calls.emitUiState, 1);
  assert.equal(response.ok, true);
  assert.deepEqual(response.result, {
    method: 'navigation.navigate',
    tabId: 17,
    windowId: 4,
    title: 'Example',
    url: 'https://example.com/next',
    status: 'complete',
  });
});

test('handleNavigationRequest can skip waiting and read the tab directly', async () => {
  const dependencies = createDependencies();
  const response = await handleNavigationRequest(
    makeRequest('navigation.go_forward', {
      id: 'req-4',
      params: { waitForLoad: false },
    }),
    dependencies
  );

  assert.deepEqual(dependencies.calls.goForward, [17]);
  assert.deepEqual(dependencies.calls.wait, []);
  assert.deepEqual(dependencies.calls.get, [17]);
  assert.equal(dependencies.calls.emitUiState, 1);
  assert.equal(response.ok, true);
});

test('a load wait ends with the request deadline and can be canceled with it', async () => {
  const waits: Array<{ timeoutMs: number; requestId?: string }> = [];
  const dependencies = createDependencies({
    async waitForTabComplete(_tabId: number, timeoutMs: number, options?: { requestId?: string }) {
      waits.push({ timeoutMs, requestId: options?.requestId });
      return tab({ id: 17, windowId: 4, status: 'complete', url: 'https://example.com/next' });
    },
  });
  const request = makeRequest('navigation.navigate', {
    id: 'req-nav-deadline',
    params: { url: 'https://example.com/next', timeoutMs: 30_000 },
  });
  await handleNavigationRequest(request, dependencies);
  await handleNavigationRequest(
    { ...request, meta: { ...request.meta, deadline_ms: Date.now() + 2_000 } } as BridgeRequest,
    dependencies
  );
  assert.deepEqual(waits[0], { timeoutMs: 30_000, requestId: 'req-nav-deadline' });
  assert.ok(waits[1].timeoutMs > 1_000 && waits[1].timeoutMs <= 2_000, `${waits[1].timeoutMs}`);
});

test('a navigation that settles after its deadline is not reported as a success', async () => {
  for (const waitForLoad of [true, false]) {
    const dependencies = createDependencies({
      updateTab: () => new Promise((resolve) => setTimeout(resolve, 60)),
    });
    const request = makeRequest('navigation.navigate', {
      id: `req-nav-late-${waitForLoad}`,
      params: { url: 'https://example.com/next', waitForLoad },
    });
    await assert.rejects(
      handleNavigationRequest(
        { ...request, meta: { ...request.meta, deadline_ms: Date.now() + 20 } } as BridgeRequest,
        dependencies
      ),
      { code: 'TIMEOUT', details: { outcomeUncertain: true } }
    );
    assert.deepEqual(dependencies.calls.wait, []);
  }
});
