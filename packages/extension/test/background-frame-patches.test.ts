import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BridgeError,
  createFailure,
  createRequest,
  ERROR_CODES,
} from '../../../protocol/src/index.js';
import type { BridgeMethod, BridgeRequest } from '../../../protocol/src/types.js';
import { requestLifetimes } from '../src/background-request-lifetime.js';
import { handleTabBoundRequest } from '../src/background-tab-bound.js';
import { createContentScriptBridge } from '../src/background-content-script.js';
import { createChromeFake } from '../../../tests/_helpers/chromeFake.ts';

type Sent = { frameId: number; method: string; requestId?: unknown; deadlineMs?: unknown };
type Fault = Error | { reply: unknown } | Promise<unknown>;

/** A tab whose documents each keep their own patches, like the content script. */
function createTab(
  patches: Record<number, string[]>,
  fail?: (frameId: number, method: string) => Fault | undefined,
  beforeListing: () => Promise<void> | void = () => {}
) {
  const sent: Sent[] = [];
  const answer = (frameId: number, message: Record<string, unknown>): unknown => {
    const method = String(message.method);
    const params = (message.params ?? {}) as { patchId?: string };
    sent.push({
      frameId,
      method,
      requestId: message.requestId,
      deadlineMs: message.deadlineMs,
    });
    const fault = fail?.(frameId, method);
    if (fault instanceof Error) throw fault;
    if (fault instanceof Promise) return fault;
    // The content script answers a failed command with a resolved error reply.
    if (fault) return fault.reply;
    const own = patches[frameId];
    switch (method) {
      case 'patch.list':
        return own.map((patchId) => ({ patchId, kind: 'styles' }));
      case 'patch.rollback': {
        const index = own.indexOf(String(params.patchId));
        if (index < 0) throw new Error(`Unknown patch ${params.patchId}`);
        own.splice(index, 1);
        return { patchId: params.patchId, rolledBack: true };
      }
      case 'patch.commit_session_baseline':
        own.length = 0;
        return { committed: true };
      default:
        throw new Error(`Unexpected ${method}`);
    }
  };
  const dependencies = {
    contentScriptTimeoutMs: 1000,
    resolveRequestTarget: async () => ({
      tabId: 5,
      windowId: 1,
      title: 'Shop',
      url: 'https://shop.test/',
    }),
    ensureContentScript: async () => {},
    handleScreenshot: async () => ({}),
    handleNativeInput: async () => ({}),
    sendTabMessage: async (_tabId: number, message: Record<string, unknown>) => answer(0, message),
    toFailureResponse: (request: BridgeRequest, error: unknown) =>
      createFailure(request.id, 'INTERNAL_ERROR', String(error)),
    frames: {
      listFrames: async () => [],
      getFrameForRef: async () => 0,
      sendFrameMessage: async (_tabId: number, frameId: number, message: Record<string, unknown>) =>
        answer(frameId, message),
      listPatchFrames: async () => {
        await beforeListing();
        return Object.keys(patches)
          .map(Number)
          .filter((frameId) => patches[frameId].length)
          .map((frameId) => ({ frameId }));
      },
    },
  };
  const call = (
    method: BridgeMethod,
    params: Record<string, unknown> = {},
    id = `patches-${method}-${Math.random()}`,
    meta: Record<string, unknown> = {}
  ) =>
    handleTabBoundRequest(
      createRequest({ id, method, params, meta: meta as never }),
      dependencies as never
    );
  return { call, sent };
}

test('patches applied in an iframe are listed, rolled back, and committed there', async () => {
  const patches = { 0: ['top_1'], 7: ['pay_1', 'pay_2'], 9: [] as string[] };
  const { call, sent } = createTab(patches);
  const listed = await call('patch.list');
  assert.equal(listed.ok, true);
  assert.deepEqual(listed.result, [
    { patchId: 'top_1', kind: 'styles' },
    { patchId: 'pay_1', kind: 'styles', frameId: 7 },
    { patchId: 'pay_2', kind: 'styles', frameId: 7 },
  ]);

  assert.equal((await call('patch.rollback', { patchId: 'pay_1' })).ok, true);
  assert.deepEqual(patches, { 0: ['top_1'], 7: ['pay_2'], 9: [] });
  assert.equal((await call('patch.rollback', { patchId: 'top_1' })).ok, true);
  assert.deepEqual(patches, { 0: [], 7: ['pay_2'], 9: [] });

  assert.equal((await call('patch.commit_session_baseline')).ok, true);
  assert.deepEqual(patches, { 0: [], 7: [], 9: [] });
  assert.equal(
    sent.some(({ frameId }) => frameId === 9),
    false,
    'frames without patches are left alone'
  );
});

test('the top document wins when both documents use the same patch ID', async () => {
  const patches = { 0: ['fix'], 7: ['fix'] };
  const { call } = createTab(patches);
  assert.equal((await call('patch.rollback', { patchId: 'fix' })).ok, true);
  assert.deepEqual(patches, { 0: [], 7: ['fix'] });
  assert.equal((await call('patch.rollback', { patchId: 'fix' })).ok, true);
  assert.deepEqual(patches, { 0: [], 7: [] });
});

test('a frame that cannot be searched does not block a rollback in the top document', async () => {
  const patches = { 0: ['top_1'], 7: ['pay_1'] };
  const { call } = createTab(patches, undefined, () => {
    throw new Error('Chrome did not finish patch discovery');
  });
  assert.equal((await call('patch.rollback', { patchId: 'top_1' })).ok, true);
  assert.deepEqual(patches[0], []);
  await assert.rejects(call('patch.rollback', { patchId: 'pay_1' }), /patch discovery/);
});

test('only a frame that navigated away may be missing from the patch list', async () => {
  const gone = createTab({ 0: ['top_1'], 7: ['pay_1'] }, (frameId) =>
    frameId === 7
      ? new Error('Could not establish connection. Receiving end does not exist.')
      : undefined
  );
  assert.deepEqual((await gone.call('patch.list')).result, [{ patchId: 'top_1', kind: 'styles' }]);

  const broken = createTab({ 0: ['top_1'], 7: ['pay_1'] }, (frameId) =>
    frameId === 7 ? new Error('Frame timed out') : undefined
  );
  await assert.rejects(broken.call('patch.list'), /Frame timed out/);
  await assert.rejects(broken.call('patch.rollback', { patchId: 'pay_1' }), /Frame timed out/);
});

const busy = { reply: { error: { code: 'BRIDGE_BUSY', message: 'The page is busy.' } } };

test('an error reply from a child frame fails the patch operation', async () => {
  const patches = { 0: ['top_1'], 7: ['pay_1'] };
  const listing = createTab(patches, (frameId) => (frameId === 7 ? busy : undefined));
  await assert.rejects(listing.call('patch.list'), { code: 'BRIDGE_BUSY' });
  await assert.rejects(listing.call('patch.rollback', { patchId: 'pay_1' }), {
    code: 'BRIDGE_BUSY',
  });
  assert.equal(
    listing.sent.some(({ method }) => method === 'patch.rollback'),
    false,
    'the top document must not receive a rollback meant for the frame'
  );
});

test('a partly failed commit waits for every frame and says what was kept', async () => {
  const patches = { 0: ['top_1'], 7: ['pay_1'], 9: ['ad_1'] };
  let settled = false;
  const slow = new Promise((resolve) =>
    setTimeout(() => {
      settled = true;
      patches[9].length = 0;
      resolve({ committed: true });
    }, 20)
  );
  const { call } = createTab(patches, (frameId, method) =>
    method !== 'patch.commit_session_baseline'
      ? undefined
      : frameId === 7
        ? busy
        : frameId === 9
          ? slow
          : undefined
  );
  await assert.rejects(call('patch.commit_session_baseline'), (error: BridgeError) => {
    // BRIDGE_BUSY would tell the caller that nothing was dispatched.
    assert.equal(error.code, ERROR_CODES.INTERNAL_ERROR);
    assert.match(error.message, /Only part of the page kept its patches: The page is busy\./);
    assert.deepEqual(error.details, {
      committedFrames: [0, 9],
      failedFrames: [7],
      outcomeUncertain: true,
    });
    return true;
  });
  assert.equal(settled, true);
});

test('child frames keep their rollback history when the top document cannot commit', async () => {
  const patches = { 0: ['top_1'], 7: ['pay_1'] };
  const { call, sent } = createTab(patches, (frameId) => (frameId === 0 ? busy : undefined));
  assert.equal((await call('patch.commit_session_baseline')).ok, false);
  assert.deepEqual(
    sent.map(({ frameId }) => frameId),
    [0]
  );
});

test('blocked discovery after a worker restart fails list and commit without losing history', async () => {
  const patches = { 0: ['top_1'], 7: ['pay_1'] };
  const chromeFake = createChromeFake({
    scripting: {
      executeScript: async () => {
        throw new Error('Cannot access a chrome-extension:// URL of different extension');
      },
    },
  });
  const worker = createContentScriptBridge(chromeFake as unknown as typeof chrome, {
    contentScriptTimeoutMs: 100,
    isRestrictedAutomationUrl: () => false,
  });
  const { call, sent } = createTab(patches, undefined, async () => {
    await worker.listPatchFrames(5);
  });
  for (const method of ['patch.list', 'patch.commit_session_baseline'] as const) {
    await assert.rejects(call(method), {
      code: ERROR_CODES.CONTENT_SCRIPT_UNAVAILABLE,
      details: { reason: 'patch_discovery_incomplete', dispatched: false },
    });
  }
  assert.deepEqual(
    sent.map(({ method }) => method),
    ['patch.list']
  );
  assert.deepEqual(patches, { 0: ['top_1'], 7: ['pay_1'] });
});

test('canceling a commit during frame discovery leaves all frames alone', async () => {
  const patches = { 0: ['top_1'], 7: ['pay_1'] };
  const request = createRequest({ id: 'commit-canceled', method: 'patch.commit_session_baseline' });
  const finish = requestLifetimes.begin(request);
  try {
    const { call, sent } = createTab(patches, undefined, () => requestLifetimes.cancel(request.id));
    await assert.rejects(call('patch.commit_session_baseline', {}, request.id), {
      code: 'TIMEOUT',
    });
    assert.deepEqual(patches, { 0: ['top_1'], 7: ['pay_1'] });
    assert.equal(sent.length, 0);
  } finally {
    finish();
  }
});

test('child calls carry the request ID and deadline, and tolerate an unloaded frame', async () => {
  const deadline = Date.now() + 5_000;
  const { call, sent } = createTab({ 0: ['top_1'], 7: ['pay_1'] }, (frameId) =>
    frameId === 7
      ? new BridgeError(ERROR_CODES.CONTENT_SCRIPT_UNAVAILABLE, 'The page navigated.', {
          reason: 'document_unloaded',
        })
      : undefined
  );
  const listed = await call('patch.list', {}, 'list-1', { deadline_ms: deadline });
  assert.deepEqual(listed.result, [{ patchId: 'top_1', kind: 'styles' }]);
  assert.deepEqual(
    sent.map(({ requestId, deadlineMs }) => [requestId, deadlineMs]),
    [
      ['list-1', deadline],
      ['list-1', deadline],
    ]
  );
});
