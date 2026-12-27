import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequest } from '../../../protocol/src/index.js';
import type { BridgeResponse } from '../../../protocol/src/types.js';
import { KEEPALIVE_ALARM_NAME } from '../src/background-state.js';
import {
  createChromeEvent,
  createChromeFake,
  createStorageArea,
  type FakeChromeEvent,
} from '../../../tests/_helpers/chromeFake.ts';
import { loadBackground, type FakeRuntimePort } from '../../../tests/_helpers/loadBackground.ts';

/** A worker whose storage reads, and with them its access state, stay pending
 * until released. */
async function loadWithHeldStorage() {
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
  const clearedAlarms: string[] = [];
  const onAlarm = createChromeEvent();
  const chrome = createChromeFake({
    storage: { local, session: createStorageArea() },
    runtime: { connectNative: () => port },
    tabs: { query: async () => [] },
    alarms: {
      async get() {
        return undefined;
      },
      async create() {},
      async clear(name: string) {
        if (name === KEEPALIVE_ALARM_NAME) clearedAlarms.push(name);
        return true;
      },
      onAlarm,
    },
  });
  await loadBackground({ chrome, flushMicrotasks: false });
  const release = () => {
    holdReads = false;
    for (const read of heldReads.splice(0)) read();
  };
  const waitForReply = async (id: string) => {
    const find = () =>
      posted.find(
        (message): message is BridgeResponse =>
          !!message &&
          typeof message === 'object' &&
          'id' in message &&
          message.id === id &&
          'ok' in message
      );
    for (let attempt = 0; attempt < 200 && !find(); attempt += 1) await settle();
    return find();
  };
  return { chrome, port, release, waitForReply, onAlarm, clearedAlarms };
}

function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

test('a request canceled while access state loads is never dispatched', async () => {
  const { port, release, waitForReply } = await loadWithHeldStorage();
  port.onMessage.dispatch(createRequest({ id: 'startup-canceled', method: 'tabs.create' }));
  port.onMessage.dispatch({ type: 'host.request_cancelled', requestId: 'startup-canceled' });
  release();
  const reply = await waitForReply('startup-canceled');
  assert.ok(reply && !reply.ok);
  assert.equal(reply.error.code, 'TIMEOUT');
  assert.equal((reply.error.details as { dispatched?: boolean }).dispatched, false);
});

test('the keepalive alarm is judged only after the grant is restored', async () => {
  const { onAlarm, release, clearedAlarms } = await loadWithHeldStorage();
  onAlarm.dispatch({ name: KEEPALIVE_ALARM_NAME });
  await settle();
  assert.deepEqual(clearedAlarms, [], 'the alarm survives while the grant is still loading');
  release();
  for (let attempt = 0; attempt < 200 && !clearedAlarms.length; attempt += 1) await settle();
  assert.deepEqual(clearedAlarms, [KEEPALIVE_ALARM_NAME], 'no grant means no keepalive');
});

test('browser startup before access settings load does not stall bridge requests', async () => {
  // Chrome dispatches onStartup right after the worker script runs, while the
  // storage reads started by top-level initialization are still in flight.
  const { chrome, port, release, waitForReply } = await loadWithHeldStorage();
  (chrome.runtime.onStartup as FakeChromeEvent).dispatch();
  release();

  port.onMessage.dispatch(createRequest({ id: 'startup-ping', method: 'health.ping' }));
  const reply = await waitForReply('startup-ping');
  assert.ok(reply, 'health.ping received no reply after browser startup');
  assert.equal(reply.ok, true);
});
