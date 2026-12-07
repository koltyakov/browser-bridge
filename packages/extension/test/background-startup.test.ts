import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequest } from '../../../protocol/src/index.js';
import {
  createChromeEvent,
  createChromeFake,
  createStorageArea,
  type FakeChromeEvent,
} from '../../../tests/_helpers/chromeFake.ts';
import { loadBackground, type FakeRuntimePort } from '../../../tests/_helpers/loadBackground.ts';

test('browser startup before access settings load does not stall bridge requests', async () => {
  // Chrome dispatches onStartup right after the worker script runs, while the
  // storage reads started by top-level initialization are still in flight.
  const local = createStorageArea();
  const readLocal = local.get.bind(local);
  const heldReads: Array<() => void> = [];
  let holdReads = true;
  local.get = (keys) =>
    holdReads
      ? new Promise((resolve) => heldReads.push(() => void readLocal(keys).then(resolve)))
      : readLocal(keys);
  const posted: unknown[] = [];
  const port: FakeRuntimePort = {
    postMessage(message) {
      posted.push(message);
    },
    disconnect() {},
    onMessage: createChromeEvent(),
    onDisconnect: createChromeEvent(),
    name: 'native',
  };
  const chrome = createChromeFake({
    storage: { local, session: createStorageArea() },
    runtime: { connectNative: () => port },
    tabs: { query: async () => [] },
  });
  await loadBackground({ chrome, flushMicrotasks: false });
  (chrome.runtime.onStartup as FakeChromeEvent).dispatch();
  holdReads = false;
  for (const release of heldReads.splice(0)) release();

  port.onMessage.dispatch(createRequest({ id: 'startup-ping', method: 'health.ping' }));
  const findReply = () =>
    posted.find(
      (message): message is { id: string; ok: boolean } =>
        !!message &&
        typeof message === 'object' &&
        'id' in message &&
        message.id === 'startup-ping' &&
        'ok' in message
    );
  for (let attempt = 0; attempt < 200 && !findReply(); attempt += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  const reply = findReply();
  assert.ok(reply, 'health.ping received no reply after browser startup');
  assert.equal(reply.ok, true);
});
