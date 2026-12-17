import test from 'node:test';
import assert from 'node:assert/strict';

import {
  connectSidepanelPort,
  createSidepanelMessageHandler,
  readRequestedTabId,
  hasSidepanelAgentWork,
  type ActionLogEntry,
} from '../src/sidepanel-runtime.js';
import { createMessagePortPair } from '../../../tests/_helpers/messagePort.ts';

type SidepanelPort = ReturnType<Parameters<typeof connectSidepanelPort>[0]['connect']>;
type SidepanelRenderCall = [string, ...unknown[]];

test('sidepanel runtime reads a valid requested tab id from search params', () => {
  assert.equal(readRequestedTabId('?tabId=17'), 17);
  assert.equal(readRequestedTabId('?tabId=0'), null);
  assert.equal(readRequestedTabId('?tabId=abc'), null);
});

test('sidepanel runtime connects the port, posts a state request, and schedules reconnects', () => {
  const connectCalls: chrome.runtime.ConnectInfo[] = [];
  const reconnects: Array<{ callback: () => void; delayMs: number }> = [];
  let reconnectCount = 0;
  const portPair = createMessagePortPair();
  const onMessage = () => {};

  const connection = connectSidepanelPort({
    connect: (connectInfo) => {
      connectCalls.push(connectInfo);
      return portPair.left.port as unknown as SidepanelPort;
    },
    onMessage,
    scheduleReconnect: (callback, delayMs) => {
      reconnects.push({ callback, delayMs });
    },
    onReconnect: () => {
      reconnectCount += 1;
    },
  });

  assert.equal(connection, portPair.left.port);
  assert.deepEqual(connectCalls, [{ name: 'ui-sidepanel' }]);
  assert.deepEqual(portPair.left.postedMessages, [{ type: 'state.request' }]);
  assert.deepEqual(portPair.left.onMessageListeners, [onMessage]);
  assert.equal(portPair.left.onDisconnectListeners.length, 1);

  portPair.left.dispatchDisconnect();

  assert.equal(reconnects.length, 1);
  assert.equal(reconnects[0].delayMs, 500);
  assert.equal(typeof reconnects[0].callback, 'function');

  reconnects[0].callback();
  assert.equal(reconnectCount, 1);
});

test('sidepanel runtime message handler routes native status, sync, and toggle errors', () => {
  const calls: SidepanelRenderCall[] = [];
  const state = {
    nativeConnected: true,
    nativeHostVersion: null,
    daemonProxy: null,
    currentTab: null,
    setupStatus: null,
    setupStatusPending: false,
    setupStatusError: null,
    setupInstallPendingKey: null,
    setupInstallError: null,
    actionLog: [],
  };

  const handler = createSidepanelMessageHandler({
    renderNativeStatus: (connected, error) => calls.push(['native', connected, error ?? null]),
    renderState: (nextState) => calls.push(['state', nextState]),
    renderToggleError: (errorMessage) => calls.push(['error', errorMessage]),
    renderWindowActionResult: (message) => calls.push(['window', message]),
  });

  handler({ type: 'native.status', connected: false, error: 'bridge down' });
  handler({ type: 'state.sync', state });
  handler({ type: 'toggle.error', error: 'No access' });
  handler({
    type: 'windows.action.result',
    action: 'disable',
    ok: false,
    error: 'Other browser disconnected',
  });

  assert.deepEqual(calls, [
    ['native', false, 'bridge down'],
    ['state', state],
    ['error', 'No access'],
    [
      'window',
      {
        type: 'windows.action.result',
        action: 'disable',
        ok: false,
        error: 'Other browser disconnected',
      },
    ],
  ]);
});

test('connection checks and setup events do not skip agent setup', () => {
  const entry: ActionLogEntry = {
    id: 'entry-1',
    at: 1,
    method: 'tabs.list',
    source: 'cli',
    tabId: 4,
    url: 'https://example.com/',
    ok: true,
    summary: 'Listed tabs',
    responseBytes: 10,
    approxTokens: 2,
    imageApproxTokens: 0,
    costClass: 'cheap',
    imageBytes: 0,
    summaryBytes: 10,
    summaryTokens: 2,
    summaryCostClass: 'cheap',
    debuggerBacked: false,
    overBudget: false,
    hasScreenshot: false,
    nodeCount: null,
    continuationHint: null,
  };

  const ping = { ...entry, method: 'health.ping' };
  assert.equal(hasSidepanelAgentWork({ actionLog: [] }), false);
  assert.equal(
    hasSidepanelAgentWork({ actionLog: [ping, { ...entry, method: 'Host setup: install' }] }),
    false
  );
  assert.equal(hasSidepanelAgentWork({ actionLog: [ping, entry] }), true);
});

test('sidepanel runtime message handler forwards the unstable connection flag', () => {
  const nativeCalls: Array<[boolean, string | undefined, boolean | undefined]> = [];

  const handler = createSidepanelMessageHandler({
    renderNativeStatus: (connected, error, unstable) =>
      nativeCalls.push([connected, error, unstable]),
    renderState: () => {},
    renderToggleError: () => {},
  });

  handler({ type: 'native.status', connected: false, unstable: true, error: 'gone' });
  handler({ type: 'native.status', connected: true });

  assert.deepEqual(nativeCalls, [
    [false, 'gone', true],
    [true, undefined, false],
  ]);
});
