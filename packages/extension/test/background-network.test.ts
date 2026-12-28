import test from 'node:test';
import assert from 'node:assert/strict';

import {
  disableConsoleInterceptor,
  ensureConsoleInterceptor,
  readConsoleBuffer,
} from '../src/background-console.js';
import {
  disableNetworkInterceptor,
  ensureNetworkInterceptor,
  readNetworkBuffer,
} from '../src/background-network.js';

type NetworkEntry = {
  method: string;
  url: string;
  status: number;
  duration: number;
  type: string;
  ts: number;
  size: number;
};
type NetworkInjection = chrome.scripting.ScriptInjection<unknown[], unknown> & { args?: unknown[] };
type NetworkGlobalKey =
  | 'fetch'
  | 'Request'
  | 'performance'
  | 'XMLHttpRequest'
  | '__bb_network_installed'
  | '__bb_network_buffer'
  | '__bb_network_dropped';
type GlobalDescriptorSnapshot = Partial<Record<NetworkGlobalKey, PropertyDescriptor>>;
type HeaderStub = { get: (name: string) => string | null };
type FetchStub = (
  input: string | URL,
  init?: { method?: string }
) => Promise<{ status: number; headers: HeaderStub }>;
type InstalledNetworkGlobal = Record<string, unknown> & {
  fetch: FetchStub;
  XMLHttpRequest: new () => FakeXMLHttpRequest;
  __bb_network_installed?: unknown;
  __bb_network_buffer?: unknown;
  __bb_network_dropped?: unknown;
};
type ExecuteScriptCall = {
  target: chrome.scripting.InjectionTarget | undefined;
  world: string | undefined;
  args: unknown[] | undefined;
};

class FakeRequest {
  method: string;
  url: string;

  constructor(input: string | URL, init: { method?: string } = {}) {
    this.method = init.method ?? 'GET';
    this.url = String(input);
  }
}

class FakeXMLHttpRequest extends EventTarget {
  status: number;
  responseHeaderValue: string | null;
  openArgs: unknown[] | null;
  sendArgs: unknown[] | null;

  constructor() {
    super();
    this.status = 0;
    this.responseHeaderValue = null;
    this.openArgs = null;
    this.sendArgs = null;
  }

  open(method: string, url: string | URL, ...rest: unknown[]) {
    this.openArgs = [method, String(url), ...rest];
    return 'opened';
  }

  send(...args: unknown[]) {
    this.sendArgs = args;
    return 'sent';
  }

  getResponseHeader(name: string) {
    return name === 'content-length' ? this.responseHeaderValue : null;
  }

  dispatch(type: string) {
    this.dispatchEvent(new Event(type));
  }
}

function snapshotGlobalDescriptors() {
  return {
    fetch: Object.getOwnPropertyDescriptor(globalThis, 'fetch'),
    Request: Object.getOwnPropertyDescriptor(globalThis, 'Request'),
    performance: Object.getOwnPropertyDescriptor(globalThis, 'performance'),
    XMLHttpRequest: Object.getOwnPropertyDescriptor(globalThis, 'XMLHttpRequest'),
    __bb_network_installed: Object.getOwnPropertyDescriptor(globalThis, '__bb_network_installed'),
    __bb_network_buffer: Object.getOwnPropertyDescriptor(globalThis, '__bb_network_buffer'),
    __bb_network_dropped: Object.getOwnPropertyDescriptor(globalThis, '__bb_network_dropped'),
  };
}

function restoreGlobalDescriptors(snapshot: GlobalDescriptorSnapshot) {
  for (const key of Object.getOwnPropertyNames(globalThis)) {
    if (key.startsWith('__bbx_instrumentation_')) Reflect.deleteProperty(globalThis, key);
  }
  for (const [key, descriptor] of Object.entries(snapshot)) {
    if (descriptor) {
      Object.defineProperty(globalThis, key, descriptor);
      continue;
    }
    Reflect.deleteProperty(globalThis, key);
  }
}

function createHeaders(contentLength: string | null): HeaderStub {
  return {
    get(name: string) {
      return name === 'content-length' ? contentLength : null;
    },
  };
}

async function captureInstallInjection() {
  const calls: NetworkInjection[] = [];
  await ensureNetworkInterceptor(17, {
    scripting: {
      async executeScript(details: NetworkInjection) {
        calls.push(details);
        return [];
      },
    },
  });
  assert.equal(calls.length, 1);
  return calls[0];
}

test('ensureNetworkInterceptor wraps fetch once and trims buffered entries', async () => {
  const snapshot = snapshotGlobalDescriptors();
  const originalDateNow = Date.now;
  let perfNow = 0;
  let wallClock = 1_000;
  let fetchCallCount = 0;

  Object.defineProperty(globalThis, 'Request', {
    configurable: true,
    writable: true,
    value: FakeRequest,
  });
  Object.defineProperty(globalThis, 'performance', {
    configurable: true,
    writable: true,
    value: {
      now() {
        perfNow += 5;
        return perfNow;
      },
    },
  });
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    writable: true,
    value: async () => {
      fetchCallCount += 1;
      if (fetchCallCount === 1) {
        return {
          status: 201,
          headers: createHeaders('321'),
        };
      }
      if (fetchCallCount === 2) {
        throw new Error('fetch failed');
      }
      return {
        status: 204,
        headers: createHeaders(null),
      };
    },
  });
  Object.defineProperty(globalThis, 'XMLHttpRequest', {
    configurable: true,
    writable: true,
    value: class FakeXMLHttpRequest {
      open() {}
      send() {}
    },
  });
  Date.now = () => {
    wallClock += 1;
    return wallClock;
  };

  try {
    const injection = await captureInstallInjection();
    assert.equal(injection.target.tabId, 17);
    assert.equal(injection.world, 'MAIN');
    assert.equal(typeof injection.func, 'function');
    const install = injection.func as () => void;

    install();
    const mutableGlobal = globalThis as unknown as InstalledNetworkGlobal;
    const wrappedFetch = mutableGlobal.fetch;
    const installedBuffer = mutableGlobal.__bb_network_buffer as NetworkEntry[];

    assert.equal(mutableGlobal.__bb_network_installed, true);
    assert.ok(Array.isArray(installedBuffer));

    install();
    assert.equal(mutableGlobal.fetch, wrappedFetch);
    assert.equal(mutableGlobal.__bb_network_buffer, installedBuffer);

    const successResponse = await mutableGlobal.fetch('https://example.com/users', {
      method: 'POST',
    });
    assert.equal(successResponse.status, 201);
    await assert.rejects(() => mutableGlobal.fetch('https://example.com/fail'), /fetch failed/);

    assert.equal(installedBuffer.length, 2);
    assert.deepEqual(
      installedBuffer.map((entry) => ({
        method: entry.method,
        url: entry.url,
        status: entry.status,
        duration: entry.duration,
        type: entry.type,
        size: entry.size,
      })),
      [
        {
          method: 'POST',
          url: 'https://example.com/users',
          status: 201,
          duration: 5,
          type: 'fetch',
          size: 321,
        },
        {
          method: 'GET',
          url: 'https://example.com/fail',
          status: 0,
          duration: 5,
          type: 'fetch',
          size: 0,
        },
      ]
    );
    assert.equal(typeof installedBuffer[0].ts, 'number');
    assert.equal(typeof installedBuffer[1].ts, 'number');

    mutableGlobal.__bb_network_dropped = 'invalid';
    for (let index = 0; index < 200; index += 1) {
      await mutableGlobal.fetch(`https://example.com/request-${index}`);
    }

    assert.equal(installedBuffer.length, 200);
    assert.equal(mutableGlobal.__bb_network_dropped, 2);
    assert.equal(installedBuffer[0].url, 'https://example.com/request-0');
    assert.equal(installedBuffer.at(-1)?.url, 'https://example.com/request-199');
  } finally {
    Date.now = originalDateNow;
    restoreGlobalDescriptors(snapshot);
  }
});

test('ensureNetworkInterceptor passes Request inputs through without cloning them', async () => {
  const snapshot = snapshotGlobalDescriptors();
  let requestConstructions = 0;

  Object.defineProperty(globalThis, 'Request', {
    configurable: true,
    writable: true,
    value: class CountingRequest {
      constructor() {
        requestConstructions += 1;
      }
    },
  });
  Object.defineProperty(globalThis, 'performance', {
    configurable: true,
    writable: true,
    value: { now: () => 0 },
  });
  const seenInputs: unknown[] = [];
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    writable: true,
    value: async (...args: unknown[]) => {
      seenInputs.push(args[0]);
      return { status: 200, headers: createHeaders('7') };
    },
  });
  Object.defineProperty(globalThis, 'XMLHttpRequest', {
    configurable: true,
    writable: true,
    value: class LocalXMLHttpRequest {
      open() {}
      send() {}
    },
  });

  try {
    const injection = await captureInstallInjection();
    const install = injection.func as () => void;
    install();

    const mutableGlobal = globalThis as unknown as InstalledNetworkGlobal;
    const requestInput = {
      url: 'https://example.com/submit',
      method: 'post',
      body: 'payload',
    };
    await (mutableGlobal.fetch as unknown as (input: unknown) => Promise<unknown>)(requestInput);

    assert.equal(requestConstructions, 0);
    assert.equal(seenInputs[0], requestInput);

    const buffer = mutableGlobal.__bb_network_buffer as NetworkEntry[];
    assert.equal(buffer.length, 1);
    assert.equal(buffer[0].method, 'POST');
    assert.equal(buffer[0].url, 'https://example.com/submit');
    assert.equal(buffer[0].status, 200);
    assert.equal(buffer[0].size, 7);
  } finally {
    restoreGlobalDescriptors(snapshot);
  }
});

test('ensureNetworkInterceptor records xhr entries with captured and default metadata', async () => {
  const snapshot = snapshotGlobalDescriptors();
  const originalDateNow = Date.now;
  let perfNow = 0;
  let wallClock = 2_000;

  Object.defineProperty(globalThis, 'Request', {
    configurable: true,
    writable: true,
    value: FakeRequest,
  });
  Object.defineProperty(globalThis, 'performance', {
    configurable: true,
    writable: true,
    value: {
      now() {
        perfNow += 7;
        return perfNow;
      },
    },
  });
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    writable: true,
    value: async () => ({ status: 200, headers: createHeaders(null) }),
  });
  Object.defineProperty(globalThis, 'XMLHttpRequest', {
    configurable: true,
    writable: true,
    value: FakeXMLHttpRequest,
  });
  Date.now = () => {
    wallClock += 1;
    return wallClock;
  };

  try {
    const injection = await captureInstallInjection();
    assert.equal(typeof injection.func, 'function');
    const install = injection.func as () => void;
    install();

    const mutableGlobal = globalThis as unknown as InstalledNetworkGlobal;
    const xhr = new mutableGlobal.XMLHttpRequest();
    xhr.status = 204;
    xhr.responseHeaderValue = '88';

    assert.equal(xhr.open('PATCH', 'https://example.com/upload', true), 'opened');
    assert.equal(xhr.send('payload'), 'sent');
    xhr.dispatch('loadend');

    const defaultXhr = new mutableGlobal.XMLHttpRequest();
    defaultXhr.status = 503;
    assert.equal(defaultXhr.send(), 'sent');
    defaultXhr.dispatch('loadend');

    mutableGlobal.__bb_network_dropped = 'invalid';
    for (let index = 0; index < 200; index += 1) {
      const overflowXhr = new mutableGlobal.XMLHttpRequest();
      overflowXhr.status = 200;
      overflowXhr.open('GET', `https://example.com/xhr-${index}`);
      overflowXhr.send();
      overflowXhr.dispatch('loadend');
    }

    assert.deepEqual(
      (mutableGlobal.__bb_network_buffer as NetworkEntry[]).map((entry) => ({
        method: entry.method,
        url: entry.url,
        status: entry.status,
        duration: entry.duration,
        type: entry.type,
        size: entry.size,
      })),
      [
        ...Array.from({ length: 200 }, (_, index) => ({
          method: 'GET',
          url: `https://example.com/xhr-${index}`,
          status: 200,
          duration: 7,
          type: 'xhr',
          size: 0,
        })),
      ]
    );
    assert.equal(mutableGlobal.__bb_network_dropped, 2);
  } finally {
    Date.now = originalDateNow;
    restoreGlobalDescriptors(snapshot);
  }
});

test('reused XHR objects record each completion once and discard failed-send listeners', async () => {
  const snapshot = snapshotGlobalDescriptors();
  class ReusedXMLHttpRequest extends FakeXMLHttpRequest {
    failSend = false;
    override send(...args: unknown[]) {
      if (this.failSend) throw new Error('send failed');
      return super.send(...args);
    }
  }
  Object.defineProperty(globalThis, 'XMLHttpRequest', {
    configurable: true,
    writable: true,
    value: ReusedXMLHttpRequest,
  });
  try {
    const injection = await captureInstallInjection();
    const install = injection.func as () => void;
    install();
    const page = globalThis as unknown as InstalledNetworkGlobal;
    const xhr = new ReusedXMLHttpRequest();
    xhr.failSend = true;
    xhr.open('POST', 'https://example.test/failed');
    assert.throws(() => xhr.send(), /send failed/);
    xhr.failSend = false;
    for (let index = 0; index < 3; index++) {
      xhr.open('GET', `https://example.test/request-${index}`);
      xhr.status = 200 + index;
      xhr.send();
      xhr.dispatch('loadend');
    }
    xhr.dispatch('loadend');
    const entries = page.__bb_network_buffer as Array<NetworkEntry & { sequence: number }>;
    assert.deepEqual(
      entries.map(({ url, status, sequence }) => ({ url, status, sequence })),
      [0, 1, 2].map((index) => ({
        url: `https://example.test/request-${index}`,
        status: 200 + index,
        sequence: index + 1,
      }))
    );
  } finally {
    restoreGlobalDescriptors(snapshot);
  }
});

test('readNetworkBuffer returns copied entries and clears the page state on request', async () => {
  const snapshot = snapshotGlobalDescriptors();
  const executeScriptCalls: ExecuteScriptCall[] = [];
  const entry: NetworkEntry = {
    method: 'GET',
    url: 'https://user:pass@example.com/api?token=secret#fragment',
    status: 200,
    duration: 9,
    type: 'fetch',
    ts: 123,
    size: 456,
  };

  const pageBuffer = [entry];
  Object.defineProperty(globalThis, '__bb_network_buffer', {
    configurable: true,
    writable: true,
    value: pageBuffer,
  });
  Object.defineProperty(globalThis, '__bb_network_dropped', {
    configurable: true,
    writable: true,
    value: 3,
  });

  try {
    const chrome = {
      scripting: {
        async executeScript(details: NetworkInjection) {
          executeScriptCalls.push({
            target: details.target,
            world: details.world,
            args: details.args,
          });
          assert.equal(typeof details.func, 'function');
          const readBuffer = details.func as (shouldClear: boolean) => unknown;
          return [{ result: readBuffer(details.args?.[0] === true) }];
        },
      },
    };

    const firstRead = await readNetworkBuffer(29, false, chrome);
    assert.deepEqual(firstRead, {
      entries: [
        {
          ...entry,
          url: 'https://example.com/api?token=%5Bredacted%5D',
        },
      ],
      dropped: 3,
      provenance: 'page_main_world',
      integrity: 'untrusted',
    });
    assert.notEqual(
      firstRead.entries,
      (globalThis as unknown as InstalledNetworkGlobal).__bb_network_buffer
    );
    assert.strictEqual(
      (globalThis as unknown as InstalledNetworkGlobal).__bb_network_buffer,
      pageBuffer
    );
    firstRead.entries.push({
      method: 'POST',
      url: 'https://example.com/mutated',
      status: 201,
      duration: 4,
      type: 'xhr',
      ts: 124,
      size: 10,
    });
    assert.deepEqual((globalThis as unknown as InstalledNetworkGlobal).__bb_network_buffer, [
      entry,
    ]);
    assert.equal((globalThis as unknown as InstalledNetworkGlobal).__bb_network_dropped, 3);

    const secondRead = await readNetworkBuffer(29, true, chrome);
    assert.deepEqual(secondRead, {
      entries: [
        {
          ...entry,
          url: 'https://example.com/api?token=%5Bredacted%5D',
        },
      ],
      dropped: 3,
      provenance: 'page_main_world',
      integrity: 'untrusted',
    });
    assert.strictEqual(
      (globalThis as unknown as InstalledNetworkGlobal).__bb_network_buffer,
      pageBuffer
    );
    assert.deepEqual(pageBuffer, []);
    assert.equal((globalThis as unknown as InstalledNetworkGlobal).__bb_network_dropped, 0);
    assert.deepEqual(executeScriptCalls, [
      {
        target: { tabId: 29 },
        world: 'MAIN',
        args: [false, executeScriptCalls[0].args?.[1], false],
      },
      {
        target: { tabId: 29 },
        world: 'MAIN',
        args: [true, executeScriptCalls[0].args?.[1], false],
      },
    ]);
  } finally {
    restoreGlobalDescriptors(snapshot);
  }
});

test('readNetworkBuffer falls back to empty state when page globals are absent', async () => {
  const snapshot = snapshotGlobalDescriptors();
  Reflect.deleteProperty(globalThis, '__bb_network_buffer');
  Reflect.deleteProperty(globalThis, '__bb_network_dropped');

  try {
    const result = await readNetworkBuffer(31, false, {
      scripting: {
        async executeScript(details: NetworkInjection) {
          assert.equal(typeof details.func, 'function');
          const readBuffer = details.func as (shouldClear: boolean) => unknown;
          return [{ result: readBuffer(false) }];
        },
      },
    });

    assert.deepEqual(result, {
      entries: [],
      dropped: 0,
      provenance: 'page_main_world',
      integrity: 'untrusted',
    });
  } finally {
    restoreGlobalDescriptors(snapshot);
  }
});

test('readNetworkBuffer bounds page-replaced buffers before returning them', async () => {
  const snapshot = snapshotGlobalDescriptors();
  const entries = Array.from({ length: 205 }, (_, index) => ({
    method: 'GET',
    url: `https://example.com/${index}`,
    status: 200,
    duration: 1,
    type: 'fetch',
    ts: index,
    size: 1,
  }));
  Object.defineProperty(globalThis, '__bb_network_buffer', {
    configurable: true,
    writable: true,
    value: entries,
  });
  Object.defineProperty(globalThis, '__bb_network_dropped', {
    configurable: true,
    writable: true,
    value: 0,
  });

  try {
    const result = await readNetworkBuffer(31, false, {
      scripting: {
        async executeScript(details: NetworkInjection) {
          assert.equal(typeof details.func, 'function');
          const readBuffer = details.func as (...args: unknown[]) => unknown;
          return [{ result: readBuffer(...(details.args ?? [])) }];
        },
      },
    });
    assert.equal(result.entries.length, 200);
    assert.equal(result.dropped, 5);
    assert.equal(result.entries[0].url, 'https://example.com/5');
  } finally {
    restoreGlobalDescriptors(snapshot);
  }
});

test('readNetworkBuffer strips forged fields and bounds main-world values', async () => {
  const result = await readNetworkBuffer(32, false, {
    scripting: {
      async executeScript() {
        return [
          {
            result: {
              entries: [
                {
                  method: 'M'.repeat(40),
                  url: 'https://user:pass@example.com/api?token=secret',
                  status: -1,
                  duration: Number.POSITIVE_INFINITY,
                  type: 'forged',
                  ts: 1_700_000_000_000,
                  size: 9_999_999,
                  daemon: 'ok',
                },
              ],
              dropped: 9_999_999,
            },
          },
        ];
      },
    },
  });

  assert.deepEqual(result, {
    entries: [
      {
        method: 'M'.repeat(32),
        url: 'https://example.com/api?token=%5Bredacted%5D',
        status: 0,
        duration: 0,
        type: 'fetch',
        ts: 1_700_000_000_000,
        size: 9_999_999,
      },
    ],
    dropped: 1_000_000,
    provenance: 'page_main_world',
    integrity: 'untrusted',
  });
  assert.equal('daemon' in result.entries[0], false);
});

test('disableNetworkInterceptor restores hooks and drops in-flight disabled-period records', async () => {
  const snapshot = snapshotGlobalDescriptors();
  let resolveFetch: (response: { status: number; headers: HeaderStub }) => void = () => {};
  const pendingResponse = new Promise<{ status: number; headers: HeaderStub }>((resolve) => {
    resolveFetch = resolve;
  });
  const originalFetch: FetchStub = async () => pendingResponse;
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    writable: true,
    value: originalFetch,
  });
  Object.defineProperty(globalThis, 'performance', {
    configurable: true,
    writable: true,
    value: { now: () => 1 },
  });
  Object.defineProperty(globalThis, 'XMLHttpRequest', {
    configurable: true,
    writable: true,
    value: FakeXMLHttpRequest,
  });
  const chrome = {
    scripting: {
      async executeScript(details: NetworkInjection) {
        return [{ result: details.func?.(...(details.args ?? [])) }];
      },
    },
  };

  try {
    await ensureNetworkInterceptor(44, chrome);
    const mutableGlobal = globalThis as unknown as InstalledNetworkGlobal;
    const request = mutableGlobal.fetch('https://example.com/pending');
    await disableNetworkInterceptor(44, chrome);
    assert.strictEqual(mutableGlobal.fetch, originalFetch);

    resolveFetch({ status: 200, headers: createHeaders('10') });
    await request;
    assert.deepEqual(mutableGlobal.__bb_network_buffer, []);

    await ensureNetworkInterceptor(44, chrome);
    assert.deepEqual(mutableGlobal.__bb_network_buffer, []);
    const pageReplacement: FetchStub = async () => ({
      status: 204,
      headers: createHeaders(null),
    });
    mutableGlobal.fetch = pageReplacement;
    await disableNetworkInterceptor(44, chrome);
    await disableNetworkInterceptor(44, chrome);
    assert.strictEqual(mutableGlobal.fetch, pageReplacement);
  } finally {
    restoreGlobalDescriptors(snapshot);
  }
});

test('neither the network nor the console log of a page passes from one grant to the next', async (t) => {
  const snapshot = snapshotGlobalDescriptors();
  const answers: Array<() => void> = [];
  const listeners = ['addEventListener', 'removeEventListener'] as const;
  const kept = listeners.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
  t.mock.method(console, 'log', () => {});
  Object.defineProperty(globalThis, 'XMLHttpRequest', {
    configurable: true,
    writable: true,
    value: FakeXMLHttpRequest,
  });
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    writable: true,
    value: async (url: string) => {
      if (url.includes('slow')) await new Promise<void>((resolve) => answers.push(resolve));
      return { status: 200, headers: createHeaders(null) };
    },
  });
  for (const name of listeners)
    Object.defineProperty(globalThis, name, { configurable: true, value: () => {} });
  const chrome = {
    scripting: {
      async executeScript(details: NetworkInjection) {
        return [{ result: details.func?.(...(details.args ?? [])) }];
      },
    },
  };
  const tabId = 47;
  type Grant = NonNullable<Parameters<typeof ensureNetworkInterceptor>[2]>;
  const grant = (enabledAt: number): Grant => ({ windowId: 7, title: 'Example', enabledAt });
  const visit = async (name: string) => {
    console.log(name);
    await (globalThis as unknown as InstalledNetworkGlobal).fetch(`https://example.com/${name}`);
  };
  /** Start a fetch and an XHR and return what makes both complete. */
  const request = (name: string) => {
    const page = globalThis as unknown as InstalledNetworkGlobal;
    const fetched = page.fetch(`https://example.com/slow-fetch-${name}`);
    const answer = answers.pop();
    const xhr = new page.XMLHttpRequest();
    xhr.open('GET', `https://example.com/slow-xhr-${name}`);
    xhr.send();
    return async () => {
      answer?.();
      await fetched;
      xhr.dispatch('loadend');
    };
  };
  const read = async (owner: Grant) => {
    const messages = await readConsoleBuffer(tabId, false, chrome, owner);
    const requests = await readNetworkBuffer(tabId, false, chrome, true, null, owner);
    return {
      console: messages.entries.map((entry) => entry.args[0]),
      network: requests.entries.map((entry) => entry.url.replace(/.*\//u, '')),
      cursor: requests.cursor,
    };
  };
  const start = {
    console: (owner: Grant) => ensureConsoleInterceptor(tabId, chrome, { grant: owner }),
    network: (owner: Grant) => ensureNetworkInterceptor(tabId, chrome, owner),
  };
  try {
    let time = 0;
    let last = grant(++time);
    for (const order of [
      ['console', 'network'],
      ['network', 'console'],
    ] as const) {
      for (const script of order) await start[script](last);
      await visit('allowed');
      const before = await read(last);
      assert.equal(before.console.at(-1), 'allowed');
      assert.equal(before.network.at(-1), 'allowed');

      // Access ends, but Chrome refuses both stops, so the page records on.
      const pending = [request('allowed')];
      await visit('outside');
      pending.push(request('outside'));
      const next = grant(++time);
      const unprepared = await read(next);
      assert.deepEqual([unprepared.console, unprepared.network], [[], []]);
      for (const script of order) await start[script](next);
      const empty = await read(next);
      assert.deepEqual([empty.console, empty.network], [[], []], String(order));
      assert.notEqual(empty.cursor?.generation, before.cursor?.generation);
      await visit('new');
      // What the earlier access left unanswered completes only now.
      for (const complete of pending) await complete();
      for (const script of order) await start[script](next);
      const after = await read(next);
      assert.deepEqual([after.console, after.network], [['new'], ['new']], String(order));

      // Renewal keeps both logs, whether it succeeds or not.
      const renewed = { ...grant(++time), captureOwner: next.enabledAt };
      const spanning = request('spanning');
      await visit('renewed');
      for (const owner of [renewed, next, renewed]) {
        for (const script of order) await start[script](owner);
        const logs = await read(owner);
        assert.deepEqual(logs.console, ['new', 'renewed']);
        assert.deepEqual(logs.network, ['new', 'renewed']);
      }
      await spanning();
      const all = ['new', 'renewed', 'slow-fetch-spanning', 'slow-xhr-spanning'];
      assert.deepEqual((await read(renewed)).network, all);

      // Clearing the log is not a new start, stopping capture is.
      const cleared = request('cleared');
      await readNetworkBuffer(tabId, true, chrome, false, null, renewed);
      await cleared();
      assert.deepEqual((await read(renewed)).network, ['slow-fetch-cleared', 'slow-xhr-cleared']);
      const stopped = request('stopped');
      await disableNetworkInterceptor(tabId, chrome);
      last = grant(++time);
      for (const script of order) await start[script](last);
      await stopped();
      assert.deepEqual((await read(last)).network, []);
    }
    // Without access nothing is started or read.
    const scripts = t.mock.method(chrome.scripting, 'executeScript');
    await ensureNetworkInterceptor(tabId, chrome, null);
    await ensureConsoleInterceptor(tabId, chrome, { grant: null });
    assert.deepEqual((await readNetworkBuffer(tabId, false, chrome, true, null, null)).entries, []);
    assert.deepEqual((await readConsoleBuffer(tabId, false, chrome, null)).entries, []);
    assert.equal(scripts.mock.callCount(), 0);
    scripts.mock.restore();
    await disableNetworkInterceptor(tabId, chrome);
    await disableConsoleInterceptor(tabId, chrome);
  } finally {
    restoreGlobalDescriptors(snapshot);
    listeners.forEach((name, index) => {
      const descriptor = kept[index];
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
});

test('network outcome cursors distinguish request start, ordinary reads, and capture resets', async () => {
  const snapshot = snapshotGlobalDescriptors();
  const completions: Array<() => void> = [];
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    writable: true,
    value: () =>
      new Promise((resolve) =>
        completions.push(() => resolve({ status: 200, headers: createHeaders(null) }))
      ),
  });
  Object.defineProperty(globalThis, 'XMLHttpRequest', {
    configurable: true,
    writable: true,
    value: FakeXMLHttpRequest,
  });
  const chrome = {
    scripting: {
      async executeScript(details: NetworkInjection) {
        return [{ result: details.func?.(...(details.args ?? [])) }];
      },
    },
  };
  try {
    await ensureNetworkInterceptor(44, chrome);
    const page = globalThis as unknown as InstalledNetworkGlobal;
    const old = page.fetch('https://example.test/api/save');
    const baseline = await readNetworkBuffer(44, false, chrome, true);
    assert.equal(baseline.cursor?.nextSequence, 1);
    const fresh = page.fetch('https://example.test/api/save');
    completions.forEach((complete) => complete());
    await Promise.all([old, fresh]);
    const evidence = await readNetworkBuffer(44, false, chrome, true);
    assert.deepEqual(
      evidence.entries.map((entry) => entry.sequence),
      [0, 1]
    );
    assert.equal(evidence.cursor?.epoch, baseline.cursor?.epoch);
    assert.equal(evidence.cursor?.nextSequence, 2);
    const ordinary = await readNetworkBuffer(44, false, chrome);
    assert.equal(ordinary.cursor, undefined);
    assert.equal('sequence' in ordinary.entries[0], false);
    const cleared = await readNetworkBuffer(44, true, chrome, true);
    assert.equal(cleared.cursor?.generation, (baseline.cursor?.generation ?? -1) + 1);
    await disableNetworkInterceptor(44, chrome);
  } finally {
    restoreGlobalDescriptors(snapshot);
  }
});

test('network outcome cursors report the newest evicted sequence, not routine trimming', async () => {
  const snapshot = snapshotGlobalDescriptors();
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    writable: true,
    value: async () => ({ status: 200, headers: createHeaders(null) }),
  });
  Object.defineProperty(globalThis, 'XMLHttpRequest', {
    configurable: true,
    writable: true,
    value: FakeXMLHttpRequest,
  });
  const chrome = {
    scripting: {
      async executeScript(details: NetworkInjection) {
        return [{ result: details.func?.(...(details.args ?? [])) }];
      },
    },
  };
  try {
    await ensureNetworkInterceptor(45, chrome);
    const page = globalThis as unknown as InstalledNetworkGlobal;
    for (let index = 0; index < 200; index += 1) await page.fetch(`https://example.test/${index}`);
    const full = await readNetworkBuffer(45, false, chrome, true);
    assert.equal(full.cursor?.evictedThrough, -1);

    await page.fetch('https://example.test/fresh');
    const trimmed = await readNetworkBuffer(45, false, chrome, true);
    assert.equal(trimmed.dropped, 1);
    assert.equal(trimmed.cursor?.evictedThrough, 0);
    assert.ok((trimmed.cursor?.evictedThrough ?? Infinity) < (full.cursor?.nextSequence ?? 0));

    for (let index = 0; index < 200; index += 1) await page.fetch(`https://example.test/n${index}`);
    const overrun = await readNetworkBuffer(45, false, chrome, true);
    assert.ok((overrun.cursor?.evictedThrough ?? -1) >= (full.cursor?.nextSequence ?? Infinity));
    await disableNetworkInterceptor(45, chrome);
  } finally {
    restoreGlobalDescriptors(snapshot);
  }
});

test('outcome reads return only requests completed since the previous read', async () => {
  const snapshot = snapshotGlobalDescriptors();
  const completions = new Map<string, () => void>();
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    writable: true,
    value: (url: string) =>
      new Promise((resolve) =>
        completions.set(url, () => resolve({ status: 200, headers: createHeaders(null) }))
      ),
  });
  Object.defineProperty(globalThis, 'XMLHttpRequest', {
    configurable: true,
    writable: true,
    value: FakeXMLHttpRequest,
  });
  const chrome = {
    scripting: {
      async executeScript(details: NetworkInjection) {
        return [{ result: details.func?.(...(details.args ?? [])) }];
      },
    },
  };
  const finish = async (url: string, pending: Promise<unknown>) => {
    completions.get(url)?.();
    await pending;
  };
  try {
    await ensureNetworkInterceptor(46, chrome);
    const page = globalThis as unknown as InstalledNetworkGlobal;
    await finish('https://example.test/before', page.fetch('https://example.test/before'));
    // Started before arming, completes after it: excluded by sequence.
    const straddling = page.fetch('https://example.test/straddling');
    const armed = await readNetworkBuffer(46, false, chrome, true);
    assert.equal(armed.cursor?.completed, 1);
    const baseline = armed.cursor?.nextSequence ?? -1;

    const slow = page.fetch('https://example.test/slow');
    await finish('https://example.test/fast', page.fetch('https://example.test/fast'));
    await finish('https://example.test/straddling', straddling);
    const first = await readNetworkBuffer(46, false, chrome, true, {
      sequence: baseline,
      order: armed.cursor?.completed ?? -1,
    });
    assert.deepEqual(
      first.entries.map((entry) => entry.url),
      ['https://example.test/fast']
    );

    // A request that started earlier but completed later is still returned.
    await finish('https://example.test/slow', slow);
    const second = await readNetworkBuffer(46, false, chrome, true, {
      sequence: baseline,
      order: first.cursor?.completed ?? -1,
    });
    assert.deepEqual(
      second.entries.map((entry) => entry.url),
      ['https://example.test/slow']
    );
    const idle = await readNetworkBuffer(46, false, chrome, true, {
      sequence: baseline,
      order: second.cursor?.completed ?? -1,
    });
    assert.deepEqual(idle.entries, []);
    assert.equal((await readNetworkBuffer(46, false, chrome, true)).entries.length, 4);
    await disableNetworkInterceptor(46, chrome);
  } finally {
    restoreGlobalDescriptors(snapshot);
  }
});
