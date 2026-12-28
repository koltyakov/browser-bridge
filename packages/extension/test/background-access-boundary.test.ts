import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createChromeEvent,
  createChromeFake,
  type FakeChromeEvent,
} from '../../../tests/_helpers/chromeFake.ts';
import { loadBackground } from '../../../tests/_helpers/loadBackground.ts';
import { loadExtensionModule } from '../../../tests/_helpers/extensionBuild.ts';
import { createRequest } from '../../../protocol/src/index.js';
import type { BridgeMethod, BridgeRequest } from '../../../protocol/src/types.js';
import type { EnabledWindowState, ExtensionState } from '../src/background-state.js';

const HOME = 7;
const OTHER = 8;

async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 6_000;
  while (!condition()) {
    assert(Date.now() < deadline, `Timed out waiting until ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

type Script = { target: { tabId: number }; args?: unknown[]; func?: unknown };
type ConsoleModule = typeof import('../src/background-console.js');
type KeyModule = typeof import('../src/background-main-world-instrumentation.js');

/** Only the entry point is loaded anew for each browser, so reset what the
 * modules it shares remember of the last one. */
async function forgetLastBrowser(): Promise<void> {
  const capture = await loadExtensionModule<ConsoleModule>('src/background-console.js');
  for (const tabId of capture.getCapturingTabs()) capture.forgetCapturingTab(tabId);
  const key = await loadExtensionModule<KeyModule>('src/background-main-world-instrumentation.js');
  key.resetMainWorldInstrumentationKeyForTest();
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 50));

/** The shipped worker with two windows. Chrome holds the scripts of a sleeping
 * tab, such as 43, and runs them in order when it wakes. `capturing` holds the
 * tabs whose page has console capture running. */
async function openBrowser(
  stored?: EnabledWindowState,
  beforeRestore?: (user: {
    move: (tabId: number, windowId: number) => void;
    close: (tabId: number) => void;
  }) => void
) {
  await forgetLastBrowser();
  const tabs = new Map(
    [
      { id: 41, windowId: HOME },
      { id: 42, windowId: HOME },
      { id: 43, windowId: HOME },
      { id: 51, windowId: OTHER },
    ].map((tab) => [
      tab.id,
      { ...tab, url: 'https://example.com/', title: 'Example', active: true, status: 'complete' },
    ])
  );
  const capturing = new Set<number>(stored ? [41, 42] : []);
  const output = new Map<number, string[]>();
  /** What the load-time hook kept in a page that has no access. */
  const early = new Map([[51, ['logged without access']]]);
  const rolledBack = new Set<number>();
  const registered = new Set<string>();
  const attached = new Set<number>();
  /** Lets a test decide when Chrome answers. */
  const slow: {
    detach?: Promise<void>;
    missingWindow?: Promise<void>;
    list?: Promise<void>;
    storage?: Promise<void>;
  } = {};
  /** Why Chrome refuses to list the tabs of a window or to close a debugger
   * session, and how often it refuses to list tabs or to stop capture. */
  const broken: { list?: string; detach?: string; lists: number; stops: Map<number, number> } = {
    lists: 0,
    stops: new Map(),
  };
  const commands: string[] = [];
  /** Closed windows, with the number of lookups that still find them. */
  const goneWindows = new Map<number, number>();
  let lateLookups = 0;
  /** Tabs Chrome fails to find, with the number of lookups that still do. */
  const missedTabs = new Map<number, number>();
  const asleep = new Map<number, Array<() => void>>([[43, []]]);
  const messages: Array<{ type: string; error?: string }> = [];
  const chromeObj = createChromeFake({
    tabs: {
      query: async ({ windowId, active }: { windowId?: number; active?: boolean }) => {
        if (windowId !== undefined && !active) {
          await slow.list;
          if (broken.list || broken.lists-- > 0)
            throw new Error(broken.list ?? 'Tabs cannot be queried right now');
        }
        return [...tabs.values()]
          .filter((tab) => windowId === undefined || tab.windowId === windowId)
          .map((tab) => ({ ...tab }));
      },
      get: async (id: number) => {
        const found = missedTabs.get(id) ?? Infinity;
        missedTabs.set(id, found - 1);
        const tab = found > 0 ? tabs.get(id) : undefined;
        if (!tab) throw new Error(`No tab with id: ${id}.`);
        return { ...tab };
      },
      sendMessage: async (id: number, message: { method?: string }) => {
        if (message.method === 'patch.list') rolledBack.add(id);
        return { ok: true, patches: [] };
      },
    },
    windows: {
      get: async (id: number) => {
        const found = goneWindows.get(id) ?? Infinity;
        goneWindows.set(id, found - 1);
        if (found > 0) return { id };
        lateLookups += 1;
        await slow.missingWindow;
        throw new Error(`No window with id: ${id}.`);
      },
    },
    scripting: {
      executeScript: ({ target, args, func }: Script) =>
        new Promise((resolve, reject) => {
          const { tabId } = target;
          const run = () => {
            if (!tabs.has(tabId)) return reject(new Error(`No tab with id: ${tabId}`));
            const [first, second] = args ?? [];
            if (String(first).startsWith('__bbx_instrumentation_')) {
              if (second === true || !capturing.has(tabId)) output.delete(tabId);
              if (!second)
                output.set(tabId, [...(output.get(tabId) ?? []), ...(early.get(tabId) ?? [])]);
              early.delete(tabId);
              capturing.add(tabId);
            } else if (
              first === true &&
              String(second).startsWith('__bbx_instrumentation_') &&
              String(func).includes('consoleRecord')
            ) {
              const refusals = broken.stops.get(tabId) ?? 0;
              broken.stops.set(tabId, refusals - 1);
              if (refusals > 0) return reject(new Error('Internal error'));
              capturing.delete(tabId);
              output.delete(tabId);
            }
            const result = { epoch: 'page', active: true, events: [], dropped: 0 };
            resolve([{ frameId: 0, result }]);
          };
          const held = asleep.get(tabId);
          if (held) held.push(run);
          else run();
        }),
      registerContentScripts: async (scripts: Array<{ id: string }>) => {
        for (const { id } of scripts) registered.add(id);
      },
      unregisterContentScripts: async ({ ids }: { ids: string[] }) => {
        for (const id of ids) registered.delete(id);
      },
      getRegisteredContentScripts: async () => [...registered].map((id) => ({ id })),
    },
    debugger: {
      attach: async ({ tabId }: { tabId: number }) => void attached.add(tabId),
      detach: async ({ tabId }: { tabId: number }) => {
        await slow.detach;
        if (broken.detach) throw new Error(broken.detach);
        attached.delete(tabId);
      },
      sendCommand: async ({ tabId }: { tabId: number }, method: string) => {
        if (!attached.has(tabId))
          throw new Error(`Debugger is not attached to the tab with id: ${tabId}.`);
        commands.push(method);
        return {};
      },
    },
  });
  const storage = chromeObj.storage as typeof chrome.storage;
  if (stored) await storage.session.set({ enabledWindow: stored });
  const read = storage.session.get.bind(storage.session) as (keys?: unknown) => Promise<unknown>;
  Reflect.set(storage.session, 'get', async (keys?: unknown) => {
    if (keys === 'mainWorldInstrumentationKey') await slow.storage;
    return read(keys);
  });

  /** Returns what makes Chrome report the move, which can be a little later. */
  function drag(tabId: number, windowId: number) {
    const tab = tabs.get(tabId);
    assert(tab);
    const oldWindowId = tab.windowId;
    tab.windowId = windowId;
    return () => {
      (chromeObj.tabs.onDetached as FakeChromeEvent).dispatch(tabId, { oldWindowId });
      (chromeObj.tabs.onAttached as FakeChromeEvent).dispatch(tabId, { newWindowId: windowId });
    };
  }

  const move = (tabId: number, windowId: number) => drag(tabId, windowId)();

  function close(tabId: number) {
    const tab = tabs.get(tabId);
    assert(tab);
    tabs.delete(tabId);
    capturing.delete(tabId);
    (chromeObj.tabs.onRemoved as FakeChromeEvent).dispatch(tabId, {
      windowId: tab.windowId,
      isWindowClosing: false,
    });
  }

  if (beforeRestore) {
    // Dispatch as soon as the listeners exist, while the grant is still being read.
    const get = storage.session.get.bind(storage.session) as (keys?: unknown) => Promise<unknown>;
    let dispatched = false;
    Reflect.set(storage.session, 'get', async (keys?: unknown) => {
      const value = await get(keys);
      if (!dispatched) {
        dispatched = true;
        await new Promise<void>((resolve) => setImmediate(resolve));
        beforeRestore({ move, close });
      }
      return value;
    });
  }
  const loaded = await loadBackground({ chrome: chromeObj });
  const state = loaded.module.getStateForTest() as ExtensionState;
  const onMessage = createChromeEvent();
  (chromeObj.runtime.onConnect as FakeChromeEvent).dispatch({
    name: 'ui-sidepanel',
    onMessage,
    onDisconnect: createChromeEvent(),
    postMessage: (message: { type: string; error?: string }) => void messages.push(message),
  });
  return {
    storage,
    state,
    capturing,
    move,
    complete(tabId: number) {
      const tab = tabs.get(tabId);
      assert(tab);
      early.delete(tabId);
      (chromeObj.tabs.onUpdated as FakeChromeEvent).dispatch(
        tabId,
        { status: 'complete' },
        { ...tab }
      );
    },
    close,
    attached,
    slow,
    broken,
    commands,
    rename(tabId: number, title: string) {
      const tab = tabs.get(tabId);
      assert(tab);
      tab.title = title;
      (chromeObj.tabs.onUpdated as FakeChromeEvent).dispatch(tabId, { title }, { ...tab });
    },
    drag,
    missedTabs,
    goneWindows,
    allowNewTabs: (allowed: boolean) =>
      onMessage.dispatch({
        type: 'access.settings.update',
        settings: { allowCreatingTabs: allowed },
      }),
    lateLookups: () => lateLookups,
    registered,
    rolledBack,
    output,
    log(tabId: number, message: string) {
      if (capturing.has(tabId)) output.set(tabId, [...(output.get(tabId) ?? []), message]);
    },
    /** A finished page request as Chrome reports it to whoever holds the debugger. */
    request(tabId: number, url: string) {
      const { onEvent } = chromeObj.debugger as { onEvent: FakeChromeEvent };
      const events = {
        requestWillBeSent: { type: 'Fetch', request: { url, method: 'GET' } },
        responseReceived: { type: 'Fetch', response: { url, status: 200, mimeType: 'text/html' } },
        loadingFinished: { encodedDataLength: 10 },
      };
      for (const [name, details] of Object.entries(events))
        onEvent.dispatch({ tabId }, `Network.${name}`, {
          requestId: url,
          timestamp: 1,
          ...details,
        });
    },
    sleep: (tabId: number) => void asleep.set(tabId, []),
    wake(tabId: number) {
      const held = asleep.get(tabId) ?? [];
      asleep.delete(tabId);
      for (const run of held) run();
    },
    setAccess: (tabId: number, enabled: boolean, scope?: 'tab') =>
      onMessage.dispatch({ type: 'scope.set_enabled', tabId, enabled, scope }),
    errors: () => messages.flatMap((message) => (message.type === 'toggle.error' ? [message] : [])),
    async call(method: BridgeMethod, params: Record<string, unknown>) {
      const request = createRequest({
        id: `test-${method}-${Math.random()}`,
        method,
        tabId: 41,
        params,
      }) as BridgeRequest;
      request.meta.transport_owner = 'agent';
      const response = await loaded.dispatch(request);
      assert(response.ok, JSON.stringify(response));
      return response.result as Record<string, unknown>;
    },
  };
}

test('a tab that leaves while access is being turned on is not left with running capture', async () => {
  const browser = await openBrowser();
  browser.setAccess(42, true);
  await until(() => browser.capturing.has(41), 'capture was sent to the window');
  assert.equal(browser.state.enabledWindow, null, 'the sleeping tab still delays the grant');
  browser.move(41, OTHER);
  await until(() => browser.state.enabledWindow !== null, 'access is on');
  assert.deepEqual([...browser.capturing], [42]);
  browser.setAccess(42, false);
  await until(() => !browser.capturing.size, 'capture has ended');
  assert.deepEqual(browser.errors(), []);
});

test('a tab that leaves while access is being turned off is still cleaned up', async () => {
  const browser = await openBrowser();
  browser.setAccess(42, true);
  await until(() => browser.state.enabledWindow !== null, 'access is on');
  assert.deepEqual([...browser.capturing].sort(), [41, 42]);

  // The tab goes after access was taken away, but before cleanup lists the tabs.
  const { local } = browser.storage;
  const remove = local.remove.bind(local) as (keys: string) => Promise<void>;
  Reflect.set(local, 'remove', async (keys: string) => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (browser.state.enabledWindow === null) browser.move(41, OTHER);
    return remove(keys);
  });
  browser.setAccess(42, false);
  await until(() => !browser.capturing.size, 'capture has ended everywhere');
});

test('a move that starts the worker is judged by the restored grant', async () => {
  const browser = await openBrowser(
    { windowId: HOME, title: 'Example', enabledAt: 100 },
    ({ move }) => move(41, OTHER)
  );
  await until(() => browser.state.enabledWindow !== null, 'the grant is restored');
  await until(() => !browser.capturing.has(41), 'the tab that left stopped capturing');
  assert.equal(browser.capturing.has(42), true);
});

test('closing the granted tab ends its access even when that starts the worker', async () => {
  let closed = false;
  const browser = await openBrowser(
    { windowId: HOME, title: 'Example', enabledAt: 100, tabId: 41 },
    ({ close }) => {
      close(41);
      closed = true;
    }
  );
  await until(() => closed && browser.state.enabledWindow === null, 'access has ended');
  await pause();
  assert.equal(browser.state.enabledWindow, null);
});

test('a prepared tab can return while access is being turned on, a new arrival waits', async () => {
  const browser = await openBrowser();
  browser.setAccess(42, true);
  await until(() => browser.capturing.has(41), 'capture was sent to the window');
  browser.move(41, HOME);
  await pause();
  assert(browser.capturing.has(41));
  browser.move(41, OTHER);
  browser.move(41, HOME);
  await pause();
  assert(browser.capturing.has(41));
  // The same again with time for the first move to be cleaned up in between.
  browser.move(41, OTHER);
  await until(() => !browser.capturing.has(41), 'capture stopped in the other window');
  await pause();
  browser.move(41, HOME);
  await until(() => browser.capturing.has(41), 'capture is back again');
  browser.move(51, HOME);
  browser.move(51, OTHER);
  browser.move(51, HOME);
  browser.move(51, HOME);
  assert.equal(browser.state.enabledWindow, null, 'the sleeping tab still delays the grant');
  await until(() => browser.state.enabledWindow !== null, 'access is on');
  assert.deepEqual([...browser.capturing].sort(), [41, 42]);
});

test('a sleeping tab dragged to and fro during a switch ends up without capture', async () => {
  const browser = await openBrowser();
  browser.setAccess(42, true);
  await until(() => browser.state.enabledWindow !== null, 'access is on');
  browser.sleep(41);
  browser.setAccess(51, true);
  await until(() => browser.state.enabledWindow === null, 'the switch has begun');
  browser.move(41, OTHER);
  browser.move(41, HOME);
  await until(() => browser.state.enabledWindow?.windowId === OTHER, 'the switch is done');
  browser.wake(41);
  await until(() => !browser.capturing.has(41), 'the page ran its cleanup');
  await pause();
  assert.deepEqual([...browser.capturing], [51]);

  // The switch has finished. Arriving after the listing does not start capture.
  browser.sleep(41);
  browser.move(41, OTHER);
  browser.move(41, HOME);
  browser.move(41, OTHER);
  browser.wake(41);
  await pause();
  assert(!browser.capturing.has(41));
  browser.complete(41);
  await until(() => browser.capturing.has(41), 'the next load starts capture');
  browser.setAccess(51, false);
  await until(() => !browser.capturing.size, 'capture has ended everywhere');
});

test('access is not turned on for a tab that closed or left meanwhile', async () => {
  for (const leave of ['close', 'move'] as const) {
    for (const switching of [false, true]) {
      const browser = await openBrowser();
      if (switching) {
        browser.setAccess(51, true);
        await until(() => browser.state.enabledWindow !== null, 'the first window has access');
      }
      browser.sleep(41);
      browser.setAccess(41, true, 'tab');
      await until(() => browser.state.enabledWindow === null, 'the change has begun');
      await pause();
      if (leave === 'close') browser.close(41);
      else browser.move(41, OTHER);
      await until(() => browser.errors().length > 0, 'the user is told');
      assert.match(String(browser.errors()[0].error), /tab or window closed or moved/u);
      assert.equal(browser.state.enabledWindow, null);
      const stored = await browser.storage.session.get('enabledWindow');
      assert.equal(stored.enabledWindow ?? null, null);
      if (leave === 'move') browser.wake(41);
      await until(() => !browser.capturing.size, 'nothing captures');

      // The next click works.
      browser.setAccess(42, true, 'tab');
      await until(() => browser.state.enabledWindow?.tabId === 42, 'access is on');
    }
  }
});

test('a tab-only grant captures only in its tab, and only while that tab is there', async () => {
  const browser = await openBrowser();
  browser.setAccess(41, true, 'tab');
  await until(() => browser.state.enabledWindow !== null, 'access is on');
  assert.equal(browser.state.enabledWindow?.tabId, 41);
  assert.deepEqual([...browser.capturing], [41]);
  // A sibling without access is dragged out of its window and dropped back.
  browser.move(42, HOME);
  await pause();
  assert.deepEqual([...browser.capturing], [41]);
  browser.move(41, HOME);
  await until(() => browser.capturing.has(41), 'the granted tab resumed');
  browser.move(41, OTHER);
  await until(() => !browser.capturing.has(41), 'the granted tab stopped capturing');
  await pause();
  assert.deepEqual([...browser.capturing], []);
});

test('access moves on from a tab that is recorded and emulated', async () => {
  const browser = await openBrowser();
  browser.setAccess(41, true, 'tab');
  await until(() => browser.state.enabledWindow !== null, 'access is on');
  await browser.call('emulation.apply', { timezoneId: 'Europe/Paris' });
  await browser.call('session.start', { network: true, activity: true, durationMs: 60_000 });

  browser.setAccess(51, true);
  await until(() => browser.state.enabledWindow?.windowId === OTHER, 'the other window has access');
  assert.deepEqual(browser.errors(), []);

  // Nothing of the closed debugger session is mistaken for a live one.
  browser.setAccess(41, true, 'tab');
  await until(() => browser.state.enabledWindow?.windowId === HOME, 'access is back');
  assert.equal((await browser.call('emulation.status', {})).active, false);
  await browser.call('emulation.apply', { timezoneId: 'Europe/Paris' });
  await browser.call('session.start', { network: true, activity: true, durationMs: 60_000 });
  assert.deepEqual(browser.errors(), []);
});

test('debugger capture ends with the access it was started under', async () => {
  const network = { source: 'cdp' };
  for (const returns of [false, true]) {
    const browser = await openBrowser();
    browser.setAccess(41, true);
    await until(() => browser.state.enabledWindow !== null, 'access is on');
    await browser.call('page.get_network', { ...network, capture: 'start' });

    // Dropping the tab back into its window is not a loss of access.
    browser.move(41, HOME);
    await pause();
    browser.request(41, 'https://example.com/allowed');
    let read = await browser.call('page.get_network', network);
    assert.equal(read.armed, true);
    assert.match(JSON.stringify(read), /allowed/u);

    browser.sleep(41);
    browser.move(41, OTHER);
    if (returns) browser.move(41, HOME);
    else browser.setAccess(51, true, 'tab');
    // The page has not answered yet, and may not for hours.
    await until(() => !browser.attached.has(41), 'the debugger let go of the tab');
    browser.request(41, 'https://example.com/secret');
    if (!returns) {
      await until(() => browser.state.enabledWindow?.tabId === 51, 'another tab has access');
      browser.rolledBack.clear();
      browser.wake(41);
      await until(() => browser.rolledBack.has(41), 'its page changes are undone too');
      browser.setAccess(51, false);
      await until(() => browser.state.enabledWindow === null, 'access is off');
      browser.request(41, 'https://example.com/secret');
      browser.setAccess(41, true, 'tab');
      await until(() => browser.state.enabledWindow?.tabId === 41, 'the tab has access again');
    } else {
      browser.wake(41);
      await pause();
    }
    read = await browser.call('page.get_network', network);
    assert.equal(read.armed, false);
    assert.doesNotMatch(JSON.stringify(read), /secret|allowed/u);

    // A new capture is a real one.
    const started = await browser.call('page.get_network', { ...network, capture: 'start' });
    assert.equal(started.armed, true);
    assert.equal(browser.attached.has(41), true);
  }
});

test('output of a tab that moved along with access is not dropped afterwards', async () => {
  const browser = await openBrowser();
  browser.setAccess(42, true);
  await until(() => browser.state.enabledWindow !== null, 'access is on');
  browser.sleep(41);
  browser.setAccess(51, true);
  await until(() => browser.state.enabledWindow === null, 'the switch has begun');
  browser.move(41, OTHER);
  await until(() => browser.state.enabledWindow?.windowId === OTHER, 'the switch is done');
  browser.wake(41);
  browser.log(41, 'right after waking');
  await pause();
  assert.equal(browser.capturing.has(41), true);
  assert.deepEqual(browser.output.get(41), ['right after waking']);
});

test('no way of ending access leaves the load-time console hook registered', async () => {
  const endings: Record<string, (browser: Awaited<ReturnType<typeof openBrowser>>) => void> = {
    disable: (browser) => browser.setAccess(41, false),
    'close the tab': (browser) => browser.close(41),
    'switch to a tab that closes': (browser) => {
      browser.sleep(51);
      browser.setAccess(51, true, 'tab');
      setTimeout(() => browser.close(51), 100);
    },
  };
  for (const [name, end] of Object.entries(endings)) {
    const browser = await openBrowser();
    browser.setAccess(41, true, 'tab');
    await until(() => browser.state.enabledWindow !== null, 'access is on');
    await until(() => browser.registered.size === 1, 'the hook is registered');
    end(browser);
    await until(() => browser.registered.size === 0, `the hook is gone after: ${name}`);
    await until(() => browser.state.enabledWindow === null, 'access is off');
  }
});

test('a tab that arrives after preparation waits for its next load or request', async () => {
  const browser = await openBrowser();
  browser.setAccess(42, true);
  await until(() => browser.state.enabledWindow !== null, 'access is on');
  browser.move(51, HOME);
  await pause();
  assert(!browser.capturing.has(51));
  browser.log(51, 'before load');
  browser.complete(51);
  await until(() => browser.capturing.has(51), 'the tab captures');
  browser.log(51, 'logged with access');
  assert.deepEqual(browser.output.get(51), ['logged with access']);
});

test('cleanup that Chrome delays spares a recording started after the tab came back', async () => {
  const browser = await openBrowser();
  browser.setAccess(41, true);
  await until(() => browser.state.enabledWindow !== null, 'access is on');
  await browser.call('emulation.apply', { timezoneId: 'Europe/Paris' });
  const old = await browser.call('session.start', { activity: true, durationMs: 60_000 });

  let detached = () => {};
  browser.slow.detach = new Promise((resolve) => (detached = resolve));
  browser.move(41, OTHER);
  browser.move(41, HOME);
  await pause();
  // The old recording ends with the access it had, also if it is still being cleaned up.
  await assert.rejects(browser.call('session.start', { activity: true, durationMs: 60_000 }));
  detached();
  await until(() => !browser.attached.has(41), 'the debugger let go of the tab');
  await pause();
  await assert.rejects(browser.call('session.status', { sessionId: old.sessionId }));

  await browser.call('emulation.apply', { timezoneId: 'Europe/Paris' });
  browser.slow.detach = new Promise((resolve) => (detached = resolve));
  browser.move(41, OTHER);
  browser.move(41, HOME);
  await pause();
  const { sessionId } = await browser.call('session.start', {
    activity: true,
    durationMs: 60_000,
  });
  detached();
  await until(() => !browser.attached.has(41), 'the debugger let go of the tab');
  await pause();
  assert.equal((await browser.call('session.status', { sessionId })).active, true);
  await browser.call('session.release', { sessionId });
});

test('finding out late that a window is gone does not end access to another one', async () => {
  const browser = await openBrowser();
  browser.wake(43);
  browser.setAccess(51, true);
  await until(() => browser.state.enabledWindow !== null, 'access is on');
  let answered = () => {};
  browser.slow.missingWindow = new Promise((resolve) => (answered = resolve));
  browser.goneWindows.set(OTHER, 0);
  const health = browser.call('health.ping', {});
  await pause();
  browser.setAccess(41, true);
  await until(() => browser.state.enabledWindow?.windowId === HOME, 'access has moved on');
  await browser.call('page.get_network', { source: 'cdp', capture: 'start' });
  answered();
  const { access } = await health;
  assert.equal((access as { windowId: number }).windowId, HOME);
  assert.equal(browser.state.enabledWindow?.windowId, HOME);
  assert.equal(browser.attached.has(41), true);
  assert.equal(
    ((await browser.storage.session.get('enabledWindow')).enabledWindow as EnabledWindowState)
      .windowId,
    HOME
  );
});

test('work that finds its window gone never holds up access to another window', async () => {
  const work: Record<string, (browser: Awaited<ReturnType<typeof openBrowser>>) => unknown> = {
    recording: () => {},
    download: (browser) => browser.call('download.start', { url: 'https://example.com/file' }),
    emulation: (browser) => browser.call('emulation.apply', { timezoneId: 'Europe/Paris' }),
  };
  for (const [name, begin] of Object.entries(work)) {
    // Checks run both before and inside the work that cleanup waits for.
    for (const found of name === 'recording' ? [0] : [0, 1, 2]) {
      for (const answer of ['before', 'with', 'during'] as const) {
        const what = `${name} after ${found} lookups, ${answer} the switch`;
        const browser = await openBrowser();
        browser.wake(43);
        browser.setAccess(41, true);
        await until(() => browser.state.enabledWindow !== null, 'access is on');
        if (name === 'recording')
          await browser.call('session.start', { activity: true, durationMs: 60_000 });
        let answered = () => {};
        browser.slow.missingWindow = new Promise((resolve) => (answered = resolve));
        browser.goneWindows.set(HOME, found);
        const working = Promise.resolve(begin(browser)).catch(() => {});
        await until(() => browser.lateLookups() > 0, `the window is missed by ${what}`);
        if (answer !== 'during') answered();
        // Cleanup may already be waiting for the work that asked for it.
        if (answer === 'before') await pause();
        browser.setAccess(51, true);
        if (answer === 'during')
          await until(() => browser.state.enabledWindow?.windowId !== HOME, 'the switch has begun');
        answered();
        await until(() => browser.state.enabledWindow?.windowId === OTHER, `access moves: ${what}`);
        await working;
        browser.setAccess(51, false);
        await until(() => browser.state.enabledWindow === null, `access ends: ${what}`);
        assert.deepEqual(browser.errors(), [], what);
      }
    }
  }
});

test('a window found gone ends its access at once, for the daemon and for every request', async () => {
  for (const during of ['nothing', 'title update'] as const) {
    const browser = await openBrowser();
    browser.wake(43);
    browser.setAccess(41, true);
    await until(() => browser.state.enabledWindow !== null, 'access is on');
    await pause();
    await browser.call('page.get_network', { source: 'cdp', capture: 'start' });
    const sent: Array<Record<string, unknown>> = [];
    const port = browser.state.nativePort;
    assert(port);
    const post = port.postMessage.bind(port);
    port.postMessage = (message: Record<string, unknown>) => {
      sent.push(message);
      post(message);
    };

    // Storing the new title keeps other access changes waiting.
    let stored = () => {};
    const held = new Promise<void>((resolve) => (stored = resolve));
    const { session } = browser.storage;
    const set = session.set.bind(session) as (items: unknown) => Promise<void>;
    const remove = session.remove.bind(session) as (key: string) => Promise<void>;
    Reflect.set(session, 'remove', async (key: string) => {
      await pause();
      await remove(key);
    });
    if (during !== 'nothing') {
      Reflect.set(session, 'set', async (items: Record<string, unknown>) => {
        if (items.enabledWindow) await held;
        await set(items);
      });
      browser.rename(41, 'New title');
      await pause();
    }
    browser.goneWindows.set(HOME, 0);
    const { access } = await browser.call('health.ping', {});
    assert.equal((access as { enabled: boolean }).enabled, false, during);
    const updates = () => sent.filter((message) => message.type === 'host.access_update');
    assert.equal(updates().at(-1)?.accessEnabled, false, during);

    // The lookup may have failed for a window that is still there.
    browser.goneWindows.delete(HOME);
    browser.request(41, 'https://example.com/secret');
    await assert.rejects(browser.call('page.get_network', { source: 'cdp' }), /ACCESS_DENIED/u);
    // Announces the current access again.
    const before = updates().length;
    browser.allowNewTabs(false);
    await until(() => updates().length > before, 'the new setting is announced');
    assert(!updates().some((message) => message.accessEnabled), during);
    stored();
    await until(() => !browser.attached.has(41), 'the debugger let go of the tab');
    await pause();
    assert(!updates().some((message) => message.accessEnabled), during);

    browser.setAccess(41, true);
    await until(() => browser.state.enabledWindow !== null, 'access is on again');
    const read = await browser.call('page.get_network', { source: 'cdp' });
    assert.equal(read.armed, false);
    assert.doesNotMatch(JSON.stringify(read), /secret/u);
    assert.equal(updates().at(-1)?.accessEnabled, true, during);
  }
});

test('access that fails to turn on leaves no page capturing', async () => {
  type Browser = Awaited<ReturnType<typeof openBrowser>>;
  const failures: Record<string, (browser: Browser) => Promise<void> | void> = {
    'window not found': (browser) => {
      browser.goneWindows.set(OTHER, 0);
      browser.setAccess(51, true);
    },
    'window not found after a tab arrived': async (browser) => {
      browser.sleep(51);
      browser.goneWindows.set(OTHER, 0);
      browser.setAccess(51, true);
      await pause();
      browser.move(42, OTHER);
      await pause();
      assert(!browser.capturing.has(42));
    },
    // The first lookups are for the panel that asks.
    'tab not found': (browser) => {
      browser.missedTabs.set(51, 1);
      browser.setAccess(51, true, 'tab');
    },
    'tab moved, reported late': async (browser) => {
      browser.sleep(51);
      browser.setAccess(51, true, 'tab');
      await pause();
      const report = browser.drag(51, HOME);
      await until(() => browser.errors().length > 0, 'access is refused');
      report();
    },
  };
  for (const switching of [false, true]) {
    for (const [name, fail] of Object.entries(failures)) {
      const browser = await openBrowser();
      browser.wake(43);
      if (switching) {
        browser.setAccess(41, true);
        await until(() => browser.state.enabledWindow !== null, 'access is on');
      }
      await fail(browser);
      await until(() => browser.errors().length > 0, `access is refused: ${name}`);
      assert.match(String(browser.errors()[0].error), /not turned on/u);
      browser.wake(51);
      await pause();
      assert.equal(browser.state.enabledWindow, null, name);
      assert.deepEqual([...browser.capturing], [], name);
      assert.equal(browser.registered.size, 0, name);

      browser.goneWindows.clear();
      browser.missedTabs.clear();
      browser.setAccess(42, true);
      await until(() => browser.state.enabledWindow !== null, `access works again after: ${name}`);
      assert.equal(browser.capturing.has(42), true, name);
    }
  }
});

test('a failed attempt to renew access keeps the access there was', async () => {
  const browser = await openBrowser();
  browser.wake(43);
  browser.setAccess(41, true);
  await until(() => browser.state.enabledWindow !== null, 'access is on');
  const access = browser.state.enabledWindow;
  browser.goneWindows.set(HOME, 0);
  browser.setAccess(41, true);
  await until(() => browser.errors().length > 0, 'the renewal failed');
  await pause();
  assert.equal(browser.state.enabledWindow, access);
  assert.deepEqual([...browser.capturing].sort(), [41, 42, 43]);
});

test('capture ends with access in tabs whose move Chrome reports late', async () => {
  type Browser = Awaited<ReturnType<typeof openBrowser>>;
  const THIRD = 9;
  const endings: Record<string, (browser: Browser) => void> = {
    disable: (browser) => browser.setAccess(42, false),
    switch: (browser) => browser.setAccess(51, true),
    'tab list fails': (browser) => {
      browser.broken.list = 'Tabs cannot be queried right now';
      browser.setAccess(42, false);
    },
    'window found gone': (browser) => {
      browser.goneWindows.set(HOME, 0);
      browser.allowNewTabs(false);
      void browser.call('health.ping', {});
    },
  };
  for (const [name, end] of Object.entries(endings)) {
    const browser = await openBrowser();
    browser.wake(43);
    browser.setAccess(42, true);
    await until(() => browser.state.enabledWindow !== null, 'access is on');
    // One tab was there all along, the other one only came by.
    browser.move(51, HOME);
    browser.complete(51);
    await until(() => browser.capturing.has(51), 'the new tab captures');
    await browser.call('page.get_network', { source: 'cdp', capture: 'start' });
    const report = [browser.drag(51, THIRD), browser.drag(41, THIRD)];
    if (name === 'switch') browser.move(43, OTHER);
    end(browser);
    const still = name === 'switch' ? [43] : [];
    const target = name === 'switch' ? OTHER : undefined;
    if (name === 'switch') browser.setAccess(43, true);
    await until(() => browser.state.enabledWindow?.windowId === target, `access ended: ${name}`);
    await until(() => browser.capturing.size === still.length, `capture ended: ${name}`);
    assert.deepEqual([...browser.capturing], still, name);
    assert.equal(browser.attached.has(41), false, name);
    for (const run of report) run();
    await pause();
    assert.deepEqual([...browser.capturing], still, name);
  }
});

test('capture that began while access was being turned on ends when that fails', async () => {
  const browser = await openBrowser();
  browser.goneWindows.set(HOME, 0);
  browser.setAccess(42, true);
  await until(() => browser.capturing.has(42), 'preparation has begun');
  browser.move(51, HOME);
  await pause();
  assert(!browser.capturing.has(51));
  const report = browser.drag(42, 9);
  await until(() => browser.errors().length > 0, 'access is refused');
  report();
  await pause();
  assert.deepEqual([...browser.capturing], []);
});

test('a debugger session that Chrome does not close is released command by command', async () => {
  for (const end of ['disable', 'switch', 'move'] as const) {
    for (const reason of ['Internal error', 'Debugger is not attached to the tab with id: 41.']) {
      const browser = await openBrowser();
      browser.wake(43);
      browser.setAccess(41, true);
      await until(() => browser.state.enabledWindow !== null, 'access is on');
      await browser.call('page.get_network', { source: 'cdp', capture: 'start' });
      await browser.call('emulation.apply', { timezoneId: 'Europe/Paris' });
      await browser.call('network.intercept.add', { urlPattern: '*', action: 'continue' });
      browser.commands.length = 0;
      browser.broken.detach = reason;
      if (end === 'disable') browser.setAccess(41, false);
      else if (end === 'switch') browser.setAccess(51, true);
      else browser.move(41, OTHER);
      await until(() => !browser.capturing.has(41), 'the page was cleaned up');
      await pause();
      const released = ['Emulation.setTimezoneOverride', 'Fetch.disable', 'Network.disable'];
      assert.deepEqual(
        released.filter((command) => browser.commands.includes(command)),
        reason === 'Internal error' ? released : [],
        `${end}: ${reason}`
      );
    }
  }
});

test('the tab the user picks is prepared without looking it up in its window', async () => {
  for (const trouble of ['fails', 'slow'] as const) {
    const browser = await openBrowser();
    let answer = () => {};
    if (trouble === 'fails') browser.broken.list = 'Tabs cannot be queried right now';
    else browser.slow.list = new Promise((resolve) => (answer = resolve));
    browser.setAccess(41, true, 'tab');
    await until(() => browser.capturing.has(41), 'capture has started');
    answer();
    await until(() => browser.state.enabledWindow?.tabId === 41, 'access is on');
    assert.deepEqual([...browser.capturing], [41]);

    // Renewing it, successfully or not, keeps what the tab has logged.
    browser.log(41, 'before');
    const { enabledAt } = browser.state.enabledWindow as EnabledWindowState;
    browser.setAccess(41, true, 'tab');
    await until(() => browser.state.enabledWindow?.enabledAt !== enabledAt, 'access is renewed');
    assert.deepEqual(browser.output.get(41), ['before']);
  }
});

test('slow storage does not cost a new grant its console capture', async () => {
  for (const scope of ['tab', undefined] as const) {
    const browser = await openBrowser();
    browser.wake(43);
    browser.slow.storage = new Promise((resolve) => setTimeout(resolve, 1_200));
    browser.setAccess(41, true, scope);
    await until(() => browser.state.enabledWindow !== null, 'access is on');
    assert.deepEqual([...browser.capturing].sort(), scope === 'tab' ? [41] : [41, 42, 43]);
  }
});

test('one failed tab list does not cost a window its console capture', async () => {
  const browser = await openBrowser();
  browser.wake(43);
  browser.broken.lists = 1;
  browser.setAccess(41, true);
  await until(() => browser.state.enabledWindow !== null, 'access is on');
  assert.deepEqual([...browser.capturing].sort(), [41, 42, 43]);
});

test('capture that Chrome refuses to stop is stopped at the next opportunity', async () => {
  for (const place of ['in the window', 'on its way out', 'moved out'] as const) {
    for (const refusals of [1, Infinity]) {
      const browser = await openBrowser();
      browser.wake(43);
      browser.setAccess(42, true);
      await until(() => browser.state.enabledWindow !== null, 'access is on');
      browser.move(51, HOME);
      browser.complete(51);
      await until(() => browser.capturing.has(51), 'the new tab captures');

      browser.broken.stops.set(51, refusals);
      if (place === 'on its way out') browser.drag(51, OTHER);
      if (place === 'moved out') browser.move(51, OTHER);
      await pause();
      browser.setAccess(42, false);
      await until(() => browser.state.enabledWindow === null, 'access is off');
      await until(() => browser.capturing.size === (refusals === 1 ? 0 : 1), `cleaned: ${place}`);
      await pause();
      assert.deepEqual([...browser.capturing], refusals === 1 ? [] : [51], place);

      // The end of any later access tries again.
      browser.broken.stops.clear();
      browser.setAccess(41, true, 'tab');
      await until(() => browser.state.enabledWindow?.tabId === 41, 'another tab has access');
      browser.setAccess(41, false);
      await until(() => !browser.capturing.size, `capture ended everywhere: ${place}`);
    }
  }
});
