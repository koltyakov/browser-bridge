import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequest } from '../../../protocol/src/index.js';
import type { BridgeMethod } from '../../../protocol/src/types.js';
import { createChromeFake } from '../../../tests/_helpers/chromeFake.ts';
import { finish, pass, useVirtualTime } from '../../../tests/_helpers/virtualTime.ts';
import { createExtensionState } from '../src/background-state.js';
import { createFileStaging } from '../src/background-files.js';
import { createDownloadController } from '../src/background-downloads.js';
import { createRecordingController } from '../src/background-recording.js';
import { TabDebuggerCoordinator } from '../src/debugger-coordinator.js';
import { resolveDataRequestScope, type StoreByteArtifact } from '../src/background-data-scope.js';
import { createFileRequestHandler } from '../src/background-file-requests.js';
import { createRecordingRequestHandler } from '../src/background-recording-requests.js';
import { captureWindowGrant } from '../src/background-access.js';
import { requestLifetimes } from '../src/background-request-lifetime.js';
import { handleTabBoundRequest } from '../src/background-tab-bound.js';
import { createBackgroundInputController } from '../src/background-input.js';

function setup() {
  const state = createExtensionState();
  state.enabledWindow = { windowId: 5, enabledAt: 1, title: 'Enabled' };
  const disconnectedDataRequests = new Set<string>();
  const resolve = async () => ({
    tabId: 21,
    windowId: 5,
    title: 'Test',
    url: 'https://example.com',
  });
  const scope = {
    state,
    disconnectedDataRequests,
    resolveRequestTarget: resolve,
    resolvePageRequestTarget: resolve,
  };
  const artifacts: Array<{ bytes: Uint8Array; mimeType: string }> = [];
  const storeByteArtifact: StoreByteArtifact = async (_id, bytes, options) => {
    artifacts.push({ bytes, mimeType: options.mimeType });
    return {
      artifactId: 'art_' + 'a'.repeat(32),
      kind: options.kind,
      mimeType: options.mimeType,
      byteLength: bytes.length,
      sha256: 'a'.repeat(64),
      chunkSize: 196608,
      chunkCount: 1,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 10000).toISOString(),
    };
  };
  const request = (
    method: BridgeMethod,
    params: Record<string, unknown> = {},
    session = 'session'
  ) =>
    createRequest({
      id: 'data-request',
      method,
      tabId: 21,
      params,
      meta: { transport_owner: 'connection', agent_session: session },
    });
  return { state, scope, request, artifacts, storeByteArtifact };
}

test('data scope rejects grant and transport changes during resolution and later checks', async () => {
  for (const change of ['revoke', 'replace', 'disconnect', 'transport'] as const) {
    const { state, scope, request } = setup();
    const mutate = () => {
      if (change === 'revoke') state.enabledWindow = null;
      else if (change === 'replace')
        state.enabledWindow = { windowId: 5, enabledAt: 2, title: 'New grant' };
      else if (change === 'disconnect') scope.disconnectedDataRequests.add('data-request');
      else state.nativePort = {} as chrome.runtime.Port;
    };
    const original = scope.resolveRequestTarget;
    scope.resolveRequestTarget = async () => {
      mutate();
      return original();
    };
    await assert.rejects(
      resolveDataRequestScope(request('session.status', { sessionId: 'test' }), scope),
      {
        code: 'ACCESS_DENIED',
      }
    );
  }
  const { state, scope, request } = setup();
  const captured = await resolveDataRequestScope(
    request('session.status', { sessionId: 'test' }),
    scope
  );
  scope.resolveRequestTarget = async () => {
    state.enabledWindow = null;
    return captured.target;
  };
  await assert.rejects(captured.assertAccess(), { code: 'ACCESS_DENIED' });
  const missingOwner = request('session.status', { sessionId: 'test' });
  delete missingOwner.meta.transport_owner;
  await assert.rejects(resolveDataRequestScope(missingOwner, scope), { code: 'ACCESS_DENIED' });
});

test('lasting recording checks never register synthetic requests as tab activity', async () => {
  const { scope, request } = setup();
  const tracked: string[] = [];
  const start = request('session.start', { activity: true });
  const { assertLastingAccess } = await resolveDataRequestScope(start, {
    ...scope,
    resolveRequestTarget: async (target) => {
      tracked.push(target.id);
      return scope.resolveRequestTarget();
    },
  });
  assert.deepEqual(tracked, [start.id]);
  tracked.length = 0;
  await assertLastingAccess();
  await assertLastingAccess();
  assert.deepEqual(tracked, []);
});

function filesHarness() {
  const harness = setup();
  const chrome = createChromeFake() as unknown as typeof globalThis.chrome;
  const stagedFiles = createFileStaging();
  const resourceFetches = new Set<number>();
  const resourceOwners = new Map<number, string>();
  const deps = {
    ...harness.scope,
    chrome,
    stagedFiles,
    downloads: createDownloadController({
      downloads: chrome.downloads,
      storage: chrome.storage.session,
    }),
    tabDebugger: new TabDebuggerCoordinator({
      attach: async () => {},
      detach: async () => {},
      burstIdleMs: 0,
    }),
    ensureContentScript: async () => {},
    getFrameForRef: async () => 3,
    sendTabMessage: async () => ({ focused: true, elementRef: 'el_test_1' }),
    storeByteArtifact: harness.storeByteArtifact,
    resourceFetches,
    resourceOwners,
  };
  return {
    ...harness,
    deps,
    handle: createFileRequestHandler(deps),
    resourceFetches,
    resourceOwners,
  };
}

test('file request handler stages, assigns in the owning frame, and releases files', async () => {
  const { handle, request, deps } = filesHarness();
  const staged = await handle(
    request('files.stage', {
      name: 'test.txt',
      size: 1,
      offset: 0,
      data: 'YQ==',
      mimeType: 'text/plain',
    })
  );
  assert.equal(staged.ok, true);
  const transferId = (staged.result as { transferId: string }).transferId;
  const injected: unknown[] = [];
  deps.chrome.scripting.executeScript = async (injection) => {
    injected.push(injection);
    return [{ frameId: 3, documentId: 'document', result: { assigned: 1 } }];
  };
  const assigned = await handle(
    request('input.set_files', { target: { elementRef: 'el_test_1' }, files: [transferId] })
  );
  assert.equal(assigned.ok, true);
  assert.deepEqual((injected[0] as { target: unknown }).target, { tabId: 21, frameIds: [3] });
  const released = await handle(request('files.release', { transferId }));
  assert.equal(released.ok, true);
});

test('pooled conversations cannot continue, assign, paste or release foreign staged files', async () => {
  const { handle, request, deps } = filesHarness();
  const owner = `mcp_${'a'.repeat(64)}`;
  const other = `mcp_${'b'.repeat(64)}`;
  const staged = await handle(
    request('files.stage', { name: 'a.txt', size: 2, data: 'YQ==' }, owner)
  );
  const { transferId } = staged.result as { transferId: string };
  await assert.rejects(
    handle(request('files.stage', { transferId, offset: 1, data: 'Yg==' }, other)),
    { code: 'ARTIFACT_NOT_FOUND' }
  );
  assert.equal(
    (await handle(request('files.stage', { transferId, offset: 1, data: 'Yg==' }, owner))).ok,
    true
  );
  let injections = 0;
  deps.chrome.scripting.executeScript = async () => {
    injections += 1;
    return [{ frameId: 3, documentId: 'document', result: { assigned: 1 } }];
  };
  for (const [method, params] of [
    ['input.set_files', { target: { selector: '#file' }, files: [transferId] }],
    ['input.paste_image', { transferId, target: { selector: '#editor' } }],
    ['files.release', { transferId }],
  ] as const) {
    await assert.rejects(handle(request(method, params, other)), { code: 'ARTIFACT_NOT_FOUND' });
  }
  assert.equal(injections, 0, 'Foreign requests must fail before browser dispatch.');
  assert.equal((await handle(request('files.release', { transferId }, owner))).ok, true);
});

test('file assignment does not inject after revocation during content-script setup', async () => {
  const { handle, request, deps, state } = filesHarness();
  const staged = await handle(
    request('files.stage', {
      name: 'test.txt',
      size: 1,
      offset: 0,
      data: 'YQ==',
      mimeType: 'text/plain',
    })
  );
  const transferId = (staged.result as { transferId: string }).transferId;
  deps.ensureContentScript = async () => {
    state.enabledWindow = null;
  };
  let injected = false;
  deps.chrome.scripting.executeScript = async () => {
    injected = true;
    return [];
  };
  await assert.rejects(
    handle(request('input.set_files', { target: { selector: 'input' }, files: [transferId] })),
    { code: 'ACCESS_DENIED' }
  );
  assert.equal(injected, false);
  deps.stagedFiles.clearTab(21);
});

test('resource fetch releases admission on success, errors, and transport changes', async () => {
  for (const outcome of ['success', 'error', 'disconnect'] as const) {
    const { handle, request, deps, state, artifacts, resourceFetches, resourceOwners } =
      filesHarness();
    deps.chrome.scripting.executeScript = async () => {
      if (outcome === 'error') throw new Error('fetch failed');
      if (outcome === 'disconnect') state.nativePort = {} as chrome.runtime.Port;
      return [
        {
          frameId: 0,
          documentId: 'document',
          result: { data: 'YQ==', mimeType: 'text/plain', status: 200 },
        },
      ];
    };
    const pending = handle(request('download.resource', { url: 'https://example.com/test.txt' }));
    if (outcome === 'success') {
      assert.equal((await pending).ok, true);
      assert.deepEqual([...artifacts[0].bytes], [97]);
    } else {
      await assert.rejects(pending);
      assert.equal(artifacts.length, 0);
    }
    assert.equal(resourceFetches.size, 0);
    assert.equal(resourceOwners.size, 0);
  }
});

test('recording handler dispatches lifecycle calls and JSON/HTML export with consistent ownership', async (t) => {
  const { scope, request, artifacts, storeByteArtifact } = setup();
  const recordings = createRecordingController({
    bodyReadsAllowed: () => true,
    page: async () => ({ epoch: 'document', active: true, events: [], dropped: 0 }),
    captureFrame: async () => 'YQ==',
    startNetwork: async () => ({}),
    stopNetwork: async () => ({}),
    send: async () => ({}),
  });
  t.after(() => recordings.clear(21));
  const handle = createRecordingRequestHandler({
    ...scope,
    assertBodyReadsAllowed: () => {},
    recordings,
    storeByteArtifact,
    journals: {
      begin: async () => {
        throw new Error('unexpected durable journal');
      },
    },
  });
  const started = await handle(request('session.start', { network: true, durationMs: 1000 }));
  assert.equal(started.ok, true);
  const sessionId = (started.result as { sessionId: string }).sessionId;
  for (const method of ['session.status', 'session.read', 'session.stop'] as const) {
    assert.equal(
      (
        await handle(
          request(
            method,
            method === 'session.read'
              ? { sessionId, cursor: 0, limit: 10, waitMs: 0 }
              : { sessionId }
          )
        )
      ).ok,
      true
    );
  }
  for (const format of ['json', 'html']) {
    assert.equal((await handle(request('session.export', { sessionId, format }))).ok, true);
  }
  assert.deepEqual(
    artifacts.map((artifact) => artifact.mimeType),
    ['application/json', 'text/html']
  );
  assert.equal((await handle(request('session.release', { sessionId }))).ok, true);
});

test('pooled conversations cannot inspect, stop, export or release foreign recordings', async (t) => {
  const { scope, request, artifacts, storeByteArtifact } = setup();
  const recordings = createRecordingController({
    bodyReadsAllowed: () => true,
    page: async () => ({ epoch: 'document', active: true, events: [], dropped: 0 }),
    captureFrame: async () => '',
    startNetwork: async () => ({}),
    stopNetwork: async () => ({}),
    send: async () => ({}),
  });
  t.after(() => recordings.clear(21));
  const handle = createRecordingRequestHandler({
    ...scope,
    assertBodyReadsAllowed: () => {},
    recordings,
    storeByteArtifact,
    journals: {
      begin: async () => {
        throw new Error('unexpected journal');
      },
    },
  });
  const owner = `mcp_${'a'.repeat(64)}`;
  const other = `mcp_${'b'.repeat(64)}`;
  const started = await handle(
    request('session.start', { network: true, durationMs: 60000 }, owner)
  );
  const { sessionId } = started.result as { sessionId: string };
  for (const method of [
    'session.status',
    'session.read',
    'session.stop',
    'session.export',
    'session.release',
  ] as const) {
    await assert.rejects(
      handle(
        request(
          method,
          {
            sessionId,
            ...(method === 'session.read' ? { cursor: 0, limit: 10, waitMs: 0 } : {}),
            ...(method === 'session.export' ? { format: 'json' } : {}),
          },
          other
        )
      ),
      { code: 'ARTIFACT_NOT_FOUND' }
    );
  }
  const status = await handle(request('session.status', { sessionId }, owner));
  assert.equal((status.result as { active: boolean }).active, true);
  assert.deepEqual(artifacts, []);
  assert.equal((await handle(request('session.release', { sessionId }, owner))).ok, true);
});

test('durable recording startup cannot continue after its journal await revokes access', async () => {
  const { scope, state, request, storeByteArtifact } = setup();
  let starts = 0;
  const recordings = createRecordingController({
    bodyReadsAllowed: () => true,
    page: async () => {
      starts += 1;
      return { epoch: 'document', active: true, events: [], dropped: 0 };
    },
    captureFrame: async () => '',
    startNetwork: async () => ({}),
    stopNetwork: async () => ({}),
    send: async () => ({}),
  });
  const handle = createRecordingRequestHandler({
    ...scope,
    assertBodyReadsAllowed: () => {},
    recordings,
    storeByteArtifact,
    journals: {
      begin: async () => {
        state.enabledWindow = null;
        return { journalId: 'journal-test', append: async () => {} };
      },
    },
  });
  await assert.rejects(handle(request('session.start', { durable: true })), {
    code: 'ACCESS_DENIED',
  });
  assert.equal(starts, 0);
  assert.equal(recordings.tabIds().length, 0);
});

test('DOM actions recheck access after instrumentation and after the debugger queue', async () => {
  for (const phase of ['instrumentation', 'debugger'] as const) {
    const { state, scope, request } = setup();
    let dispatched = false;
    await assert.rejects(
      handleTabBoundRequest(request('input.click', { target: { selector: '#save' } }), {
        resolveRequestTarget: scope.resolveRequestTarget,
        captureAccess: () => captureWindowGrant(state),
        ensureContentScript: async () => {
          if (phase === 'instrumentation') state.enabledWindow = null;
        },
        runWithDialogGuard: async (_tabId, operation) => {
          state.enabledWindow = null;
          return operation();
        },
        sendTabMessage: async () => {
          dispatched = true;
          return {};
        },
        handleScreenshot: async () => ({}),
        handleNativeInput: async () => ({}),
        toFailureResponse: () => {
          throw new Error('not a content failure');
        },
        contentScriptTimeoutMs: 5000,
      }),
      { code: 'ACCESS_DENIED' }
    );
    assert.equal(dispatched, false);
  }
});

test('native input cannot start when access is revoked while waiting for the debugger', async () => {
  const { state, request } = setup();
  let commands = 0;
  const native = createBackgroundInputController({
    captureAccess: () => captureWindowGrant(state),
    getTab: async () => ({ active: true }),
    runWithDebugger: async (_tabId, operation) => {
      state.enabledWindow = null;
      return operation({ tabId: 21 });
    },
    sendCommand: async () => {
      commands += 1;
      return {};
    },
    sendTabMessage: async () => ({}),
    contentScriptTimeoutMs: 5000,
  });
  const input = request('input.click', { target: { selector: '#save' }, executionMode: 'cdp' });
  await assert.rejects(
    native.handleNativeInput(
      input,
      { tabId: 21, windowId: 5, url: 'https://example.com', title: 'Test' },
      input.params
    ),
    { code: 'ACCESS_DENIED' }
  );
  assert.equal(commands, 0);
});

test('a recording with bodies is refused before it starts when body reads are off', async () => {
  const { scope, request, storeByteArtifact } = setup();
  const started: unknown[] = [];
  const recordings = createRecordingController({
    bodyReadsAllowed: () => false,
    page: async (...args) => {
      started.push(args);
      return { epoch: 'document', active: true, events: [], dropped: 0 };
    },
    captureFrame: async () => '',
    startNetwork: async (...args) => {
      started.push(args);
      return {};
    },
    stopNetwork: async () => ({}),
    send: async () => ({}),
  });
  const handle = createRecordingRequestHandler({
    ...scope,
    assertBodyReadsAllowed: () => {
      throw new Error('body reads are off');
    },
    recordings,
    storeByteArtifact,
    journals: {
      begin: async () => {
        started.push('journal');
        throw new Error('unexpected journal');
      },
    },
  });
  await assert.rejects(
    handle(request('session.start', { network: true, bodies: true, durable: true })),
    /body reads are off/
  );
  assert.deepEqual(started, []);
  const metadata = await handle(request('session.start', { network: true, durationMs: 1000 }));
  assert.equal(metadata.ok, true);
  await recordings.clear(21);
});

/** A recording handler over a page that never changes. */
function recordingHarness() {
  const harness = setup();
  const peeks: unknown[] = [];
  const recordings = createRecordingController({
    bodyReadsAllowed: () => true,
    page: async () => ({ epoch: 'document', active: true, events: [], dropped: 0 }),
    captureFrame: async () => 'YQ==',
    startNetwork: async () => ({}),
    stopNetwork: async () => ({}),
    send: async () => ({}),
  });
  const resolve = harness.scope.resolveRequestTarget;
  const handle = createRecordingRequestHandler({
    ...harness.scope,
    resolvePageRequestTarget: async (target, options) => {
      // Like the real resolver, refuse a request that ended.
      requestLifetimes.guard(target.id, target.meta?.deadline_ms)();
      peeks.push(options?.peek === true);
      return resolve();
    },
    assertBodyReadsAllowed: () => {},
    recordings,
    storeByteArtifact: harness.storeByteArtifact,
    journals: { begin: async () => assert.fail('unexpected durable journal') },
  });
  let count = 0;
  const call = async (
    method: BridgeMethod,
    params: Record<string, unknown>,
    lifetimeMs = 30_000
  ) => {
    const request = {
      ...harness.request(method, params),
      id: `recording-${(count += 1)}-${Math.random()}`,
    };
    request.meta = { ...request.meta, deadline_ms: Date.now() + lifetimeMs };
    const finish = requestLifetimes.begin(request);
    const reply = handle(request).finally(finish);
    return { id: request.id, reply };
  };
  return { ...harness, recordings, call, peeks };
}

test('a recording outlives the request that started it', async (t) => {
  useVirtualTime(t);
  const { recordings, call, state, peeks } = recordingHarness();
  t.after(() => recordings.clear(21));
  const started = await (
    await call('session.start', { activity: true, network: true, durationMs: 60_000 }, 60)
  ).reply;
  const { sessionId } = started.result as { sessionId: string };
  peeks.length = 0;
  // Past the deadline of session.start, and past one collection round.
  await pass(620);
  assert.ok(peeks.length > 0, 'the recorder checked access on its own');
  assert.ok(
    peeks.every((peek) => peek === true),
    'recorder checks must not move the working tab'
  );
  const status = await (await call('session.status', { sessionId })).reply;
  assert.equal((status.result as { active: boolean }).active, true);
  const read = await (
    await call('session.read', { sessionId, cursor: 0, limit: 10, waitMs: 0 })
  ).reply;
  assert.equal(read.ok, true);

  // Access still ends it.
  state.enabledWindow = { windowId: 5, enabledAt: 2, title: 'New grant' };
  await assert.rejects((await call('session.status', { sessionId })).reply, {
    code: 'ACCESS_DENIED',
  });
});

test('a canceled recording read frees its place at once', async (t) => {
  const { recordings, call } = recordingHarness();
  t.after(() => recordings.clear(21));
  const started = await (await call('session.start', { network: true, durationMs: 60_000 })).reply;
  const { sessionId, nextCursor } = started.result as { sessionId: string; nextCursor: number };
  const params = { sessionId, cursor: nextCursor, limit: 10, waitMs: 25_000 };
  const waiting = await Promise.all([0, 1, 2, 3].map(() => call('session.read', params)));
  await new Promise((resolve) => setTimeout(resolve, 5));
  await assert.rejects((await call('session.read', params)).reply, /At most four pending reads/);
  const ended = waiting.map(({ reply }) => assert.rejects(reply, { code: 'TIMEOUT' }));
  const canceledAt = performance.now();
  for (const { id } of waiting) requestLifetimes.cancel(id);
  await Promise.all(ended);
  assert.ok(performance.now() - canceledAt < 5_000, 'the reads waited out their 25 s');
  const next = await (await call('session.read', { ...params, waitMs: 1 })).reply;
  assert.equal(next.ok, true);
});

test('a recording whose start request was canceled does not keep running', async () => {
  const harness = setup();
  let hold!: (value: unknown) => void;
  const calls: string[] = [];
  const recordings = createRecordingController({
    bodyReadsAllowed: () => true,
    page: async (_tabId, action) => {
      calls.push(`page.${action}`);
      return { epoch: 'document', active: true, events: [], dropped: 0 };
    },
    captureFrame: async () => 'YQ==',
    startNetwork: async () => ({}),
    stopNetwork: async () => void calls.push('stopNetwork'),
    acquireReplay: async () => {},
    releaseReplay: async () => void calls.push('releaseReplay'),
    send: (_tabId, method) =>
      method === 'Page.startScreencast'
        ? new Promise((resolve) => {
            hold = resolve;
          })
        : Promise.resolve({}),
  });
  const handle = createRecordingRequestHandler({
    ...harness.scope,
    assertBodyReadsAllowed: () => {},
    recordings,
    storeByteArtifact: harness.storeByteArtifact,
    journals: { begin: async () => assert.fail('unexpected durable journal') },
  });
  const params = { activity: true, network: true, replay: true, durationMs: 60_000 };
  const request = { ...harness.request('session.start', params), id: 'canceled-start' };
  const finish = requestLifetimes.begin(request);
  const reply = assert.rejects(handle(request).finally(finish), { code: 'TIMEOUT' });
  while (!hold) await new Promise((resolve) => setTimeout(resolve, 1));
  requestLifetimes.cancel(request.id);
  hold({});
  await reply;
  assert.deepEqual(calls, ['page.start', 'releaseReplay', 'page.stop', 'stopNetwork']);
  // The tab is free for another recording.
  const again = harness.request('session.start', { network: true, durationMs: 1_000 });
  assert.equal((await handle(again)).ok, true);
  await recordings.clear(21);
});

test('a slow journal does not end a recording that started', async (t) => {
  useVirtualTime(t);
  const harness = setup();
  let answered = false;
  const recordings = createRecordingController({
    bodyReadsAllowed: () => true,
    page: async () => ({ epoch: 'document', active: true, events: [], dropped: 0 }),
    captureFrame: async () => 'YQ==',
    startNetwork: async () => ({}),
    stopNetwork: async () => ({}),
    send: async () => ({}),
  });
  t.after(() => recordings.clear(21));
  const resolve = harness.scope.resolveRequestTarget;
  const handle = createRecordingRequestHandler({
    ...harness.scope,
    resolvePageRequestTarget: async (target) => {
      const assertActive = requestLifetimes.guard(target.id, target.meta?.deadline_ms);
      // A lookup by the recorder that is still pending when the request ends.
      if (journaling) while (!answered) await new Promise((next) => setTimeout(next, 5));
      assertActive();
      return resolve();
    },
    assertBodyReadsAllowed: () => {},
    recordings,
    storeByteArtifact: harness.storeByteArtifact,
    journals: {
      begin: async () => ({
        journalId: 'journal',
        // The header takes longer than one collection round.
        append: async () => {
          journaling = true;
          await new Promise((next) => setTimeout(next, 300));
          journaling = false;
        },
      }),
    },
  });
  let journaling = false;
  const params = { activity: true, durable: true, durationMs: 60_000 };
  const request = { ...harness.request('session.start', params), id: 'slow-journal' };
  const end = requestLifetimes.begin(request);
  const started = await finish(handle(request).finally(end));
  answered = true;
  await pass(50);
  const { sessionId } = started.result as { sessionId: string };
  const status = await handle(harness.request('session.status', { sessionId }));
  assert.equal((status.result as { active: boolean }).active, true);
  await finish(recordings.clear(21));
});

test('a recording keeps its time limit and first screenshot while its journal starts', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const advance = async (ms: number) => {
    for (let elapsed = 0; elapsed < ms; elapsed += 50) {
      t.mock.timers.tick(50);
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  };
  for (const { journalMs, durationMs, frames, active } of [
    { journalMs: 750, durationMs: 1_000, frames: 0, active: false },
    { journalMs: 300, durationMs: 2_500, frames: 1, active: true },
    // Ready just before the end: the screenshot was due during startup.
    { journalMs: 1_100, durationMs: 2_500, frames: 1, active: true },
  ]) {
    const captured: number[] = [];
    const recordings = createRecordingController({
      bodyReadsAllowed: () => true,
      page: async () => ({ epoch: 'document', active: true, events: [], dropped: 0 }),
      captureFrame: async () => {
        captured.push(Date.now());
        return 'YQ==';
      },
      startNetwork: async () => ({}),
      stopNetwork: async () => ({}),
      send: async () => ({}),
    });
    const options = {
      activity: false,
      network: true,
      bodies: false,
      messages: false,
      visual: true,
      durationMs,
      followTabs: false,
      durable: true,
      replay: false,
    };
    const starting = recordings.start(21, 'owner', options, async () => {}, {
      journalId: 'journal',
      // The header and the start event take this long each.
      append: () => new Promise((resolve) => setTimeout(resolve, journalMs)),
    });
    await advance(1_200);
    recordings.handleNetwork(21, 'Network.requestWillBeSent', {
      requestId: 'late',
      type: 'Fetch',
      request: { url: 'https://example.com/late', method: 'GET' },
    });
    recordings.handleNetwork(21, 'Network.responseReceived', {
      requestId: 'late',
      response: { url: 'https://example.com/late', status: 200, headers: {} },
    });
    recordings.handleNetwork(21, 'Network.loadingFinished', { requestId: 'late' });
    // The header and the start event are written one after the other.
    await advance(Math.max(0, 2 * journalMs - 1_200) + 50);
    const started = await starting;
    assert.equal(started.active, active);
    if (!active) assert.equal(started.reason, 'duration');
    await advance(8_000);
    const recording = await recordings.exportSession(21, 'owner', started.sessionId);
    assert.equal(JSON.stringify(recording).includes('example.com/late'), active);
    assert.equal(captured.length, frames);
    await recordings.clear(21);
  }
});

test('a recording that lost its tab while starting is not reported as started', async () => {
  for (const [cause, durationMs] of [
    ['cleared', 60_000],
    ['cleared after its time limit', 20],
    ['debugger detached', 60_000],
  ] as const) {
    let release = () => {};
    const recordings = createRecordingController({
      bodyReadsAllowed: () => true,
      page: async () => ({ epoch: 'document', active: true, events: [], dropped: 0 }),
      captureFrame: async () => 'YQ==',
      startNetwork: async () => ({}),
      stopNetwork: async () => ({}),
      send: async () => ({}),
    });
    const options = {
      activity: false,
      network: true,
      bodies: false,
      messages: false,
      visual: false,
      durationMs,
      followTabs: false,
      durable: true,
      replay: false,
    };
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const starting = assert.rejects(
      // The grant stays valid, as when a tab leaves the window and comes back.
      recordings.start(21, 'owner', options, async () => {}, {
        journalId: 'journal',
        append: () => held,
      }),
      /cancelled during startup/,
      cause
    );
    await new Promise((resolve) => setTimeout(resolve, 40));
    const cleared = cause === 'debugger detached' ? null : recordings.clear(21);
    if (!cleared) recordings.handleDetach(21);
    release();
    await starting;
    await cleared;
    // Nothing is left that would block another recording.
    const next = await recordings.start(
      21,
      'owner',
      { ...options, durable: false },
      async () => {}
    );
    assert.equal(next.active, true);
    await recordings.clear(21);
  }
});
