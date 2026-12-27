import test from 'node:test';
import assert from 'node:assert/strict';

import { BridgeError, ERROR_CODES } from '../../../protocol/src/index.js';
import type { BridgeRequest, BridgeResponse } from '../../../protocol/src/types.js';
import { handlePageEvaluate } from '../src/background-evaluate.js';
import { requestLifetimes } from '../src/background-request-lifetime.js';
import { TabDebuggerCoordinator } from '../src/debugger-coordinator.js';
import { makeRequest } from '../../../tests/_helpers/protocolFactories.ts';

type ResolvedTarget = {
  tabId: number;
  windowId: number;
  title: string;
  url: string;
};

type PageEvaluateDependencies = {
  resolveRequestTarget: (
    request: BridgeRequest,
    options?: { requireScriptable?: boolean }
  ) => Promise<ResolvedTarget>;
  runWithDebugger: (
    tabId: number,
    operation: (debugTarget: chrome.debugger.Debuggee) => Promise<BridgeResponse>,
    options?: { timeoutMs?: number }
  ) => Promise<BridgeResponse>;
  abandonDebuggerSession?: (debugTarget: chrome.debugger.Debuggee) => void;
  sendCommand: (
    target: chrome.debugger.Debuggee,
    method: string,
    params: Record<string, unknown>
  ) => Promise<unknown>;
};

type DebuggerRun = { tabId: number; debugTarget: chrome.debugger.Debuggee | null };
type DebuggerCommand = {
  target: chrome.debugger.Debuggee;
  method: string;
  params: Record<string, unknown>;
};

type TestDependencies = PageEvaluateDependencies & {
  runs: DebuggerRun[];
  commands: DebuggerCommand[];
};

function createDependencies(overrides: Partial<PageEvaluateDependencies> = {}): TestDependencies {
  const runs: DebuggerRun[] = [];
  const commands: DebuggerCommand[] = [];

  const dependencies: TestDependencies = {
    runs,
    commands,
    async resolveRequestTarget() {
      return {
        tabId: 21,
        windowId: 7,
        title: 'Example',
        url: 'https://example.com',
      };
    },
    async runWithDebugger(tabId: number, operation) {
      const debugTarget = { tabId } as chrome.debugger.Debuggee;
      runs.push({ tabId, debugTarget });
      return operation(debugTarget);
    },
    async sendCommand(
      target: chrome.debugger.Debuggee,
      method: string,
      params: Record<string, unknown>
    ) {
      commands.push({ target, method, params });
      return {
        result: {
          type: 'number',
          value: 42,
        },
      };
    },
    ...overrides,
  };

  return dependencies;
}

test('handlePageEvaluate forwards normalized timeoutMs to Runtime.evaluate', async () => {
  const dependencies = createDependencies();

  const response = await handlePageEvaluate(
    makeRequest('page.evaluate', {
      id: 'req-eval-1',
      params: {
        expression: '2 + 2',
        timeoutMs: 12_345,
        awaitPromise: true,
        returnByValue: true,
      },
    }),
    dependencies
  );

  assert.deepEqual(dependencies.runs, [
    {
      tabId: 21,
      debugTarget: { tabId: 21 },
    },
  ]);
  assert.deepEqual(dependencies.commands, [
    {
      target: { tabId: 21 },
      method: 'Runtime.evaluate',
      params: {
        expression: '2 + 2',
        returnByValue: true,
        awaitPromise: true,
        timeout: 12_345,
        userGesture: true,
        generatePreview: false,
      },
    },
  ]);
  assert.equal(response.ok, true);
  assert.deepEqual(response.result, {
    value: 42,
    type: 'number',
  });
});

test('handlePageEvaluate rejects returnByValue=false before resolving a tab', async () => {
  const dependencies = createDependencies();

  await assert.rejects(
    () =>
      handlePageEvaluate(
        {
          id: 'req-eval-remote-object',
          method: 'page.evaluate',
          tab_id: null,
          params: {
            expression: 'window',
            returnByValue: false,
          },
          meta: { protocol_version: 'test', token_budget: null },
        } as BridgeRequest,
        dependencies
      ),
    (error) =>
      error instanceof BridgeError &&
      error.code === ERROR_CODES.INVALID_REQUEST &&
      /returnByValue=false/.test(error.message)
  );

  assert.deepEqual(dependencies.runs, []);
  assert.deepEqual(dependencies.commands, []);
});

test('handlePageEvaluate returns INVALID_REQUEST when expression is blank', async () => {
  const dependencies = createDependencies();

  const response = await handlePageEvaluate(
    makeRequest('page.evaluate', {
      id: 'req-eval-2',
      params: {
        expression: '',
      },
    }),
    dependencies
  );

  assert.deepEqual(dependencies.runs, []);
  assert.deepEqual(dependencies.commands, []);
  assert.equal(response.ok, false);
  assert.equal(response.error.code, ERROR_CODES.INVALID_REQUEST);
  assert.equal(response.error.message, 'expression is required.');
});

test('handlePageEvaluate maps CDP exception details into an EVALUATION_FAILED response', async () => {
  const commands: DebuggerCommand[] = [];
  const dependencies = createDependencies({
    async sendCommand(
      target: chrome.debugger.Debuggee,
      method: string,
      params: Record<string, unknown>
    ) {
      commands.push({ target, method, params });
      return {
        exceptionDetails: {
          exception: {
            description: 'ReferenceError: missingValue is not defined',
          },
        },
      };
    },
  });

  const response = await handlePageEvaluate(
    makeRequest('page.evaluate', {
      id: 'req-eval-3',
      params: {
        expression: 'missingValue',
      },
    }),
    dependencies
  );

  assert.equal(response.ok, false);
  assert.equal(response.error.code, ERROR_CODES.EVALUATION_FAILED);
  assert.equal(response.error.message, 'ReferenceError: missingValue is not defined');
  assert.equal(commands.length, 1);
});

test('handlePageEvaluate falls back through CDP exception text and default error copy', async () => {
  const textDependencies = createDependencies({
    async sendCommand() {
      return {
        exceptionDetails: {
          text: 'SyntaxError',
        },
      };
    },
  });
  const textResponse = await handlePageEvaluate(
    makeRequest('page.evaluate', {
      id: 'req-eval-text-error',
      params: { expression: 'bad(' },
    }),
    textDependencies
  );

  assert.equal(textResponse.ok, false);
  assert.equal(textResponse.error.message, 'SyntaxError');

  const defaultDependencies = createDependencies({
    async sendCommand() {
      return {
        exceptionDetails: {},
      };
    },
  });
  const defaultResponse = await handlePageEvaluate(
    makeRequest('page.evaluate', {
      id: 'req-eval-default-error',
      params: { expression: 'bad(' },
    }),
    defaultDependencies
  );

  assert.equal(defaultResponse.ok, false);
  assert.equal(defaultResponse.error.message, 'Evaluation failed.');
});

test('handlePageEvaluate defaults missing CDP result fields', async () => {
  const dependencies = createDependencies({
    async sendCommand() {
      return {};
    },
  });

  const response = await handlePageEvaluate(
    makeRequest('page.evaluate', {
      id: 'req-eval-missing-result',
      params: { expression: 'undefined' },
    }),
    dependencies
  );

  assert.equal(response.ok, true);
  assert.deepEqual(response.result, {
    value: null,
    type: 'undefined',
  });
});

test('a canceled evaluation discards only its own session before a queued request runs', async () => {
  const events: string[] = [];
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {
      events.push('attach');
    },
    detach: async () => {
      events.push('detach');
    },
    onSessionDiscarded: () => events.push('discarded'),
  });
  let evaluation: Promise<unknown> | null = null;
  let issued!: () => void;
  const commandIssued = new Promise<void>((resolve) => {
    issued = resolve;
  });
  const request = makeRequest('page.evaluate', {
    id: `req-eval-abandon-${crypto.randomUUID()}`,
    params: { expression: 'new Promise(() => {})', awaitPromise: true },
  });
  const finish = requestLifetimes.begin(request);
  try {
    const response = assert.rejects(
      handlePageEvaluate(request, {
        ...createDependencies(),
        runWithDebugger: (tabId, operation, options) => coordinator.run(tabId, operation, options),
        abandonDebuggerSession: (debugTarget) => coordinator.abandon(debugTarget),
        sendCommand(target) {
          // Like the service worker: every command is fenced by its target.
          evaluation = coordinator.untilDetached(target, () => new Promise<never>(() => {}));
          evaluation.catch(() => {});
          issued();
          return evaluation;
        },
      }),
      { code: ERROR_CODES.TIMEOUT, message: /canceled before the page answered/ }
    );
    await commandIssued;
    // Another agent's request on the same tab waits behind the evaluation.
    const queued = coordinator.run(21, async (target) => {
      events.push('queued');
      return coordinator.untilDetached(target, async () => 'fresh');
    });
    requestLifetimes.cancel(request.id);
    await response;
    assert.equal(await queued, 'fresh');
    assert.deepEqual(events, ['attach', 'detach', 'discarded', 'attach', 'queued']);
    assert(evaluation);
    await assert.rejects(evaluation, { code: ERROR_CODES.REQUEST_CANCELED });
  } finally {
    finish();
  }
});

test('handlePageEvaluate returns values JSON cannot carry as marked text', async () => {
  for (const [type, unserializableValue] of [
    ['number', 'NaN'],
    ['number', '-Infinity'],
    ['number', '-0'],
    ['bigint', '9007199254740993n'],
  ]) {
    const response = await handlePageEvaluate(
      makeRequest('page.evaluate', { id: 'req-eval-literal', params: { expression: 'value' } }),
      createDependencies({ sendCommand: async () => ({ result: { type, unserializableValue } }) })
    );
    assert.equal(response.ok, true);
    assert.deepEqual(response.result, { value: unserializableValue, type, unserializable: true });
  }
  const empty = await handlePageEvaluate(
    makeRequest('page.evaluate', { id: 'req-eval-null', params: { expression: 'null' } }),
    createDependencies({ sendCommand: async () => ({ result: { type: 'object', value: null } }) })
  );
  assert.equal(empty.ok, true);
  assert.deepEqual(empty.result, { value: null, type: 'object' });
});

test('handlePageEvaluate explains how to await instead of using top-level await', async () => {
  const fail = async (description: string) =>
    handlePageEvaluate(
      makeRequest('page.evaluate', { id: 'req-eval-await', params: { expression: 'await x' } }),
      createDependencies({
        sendCommand: async () => ({
          result: { type: 'object' },
          exceptionDetails: { text: 'Uncaught', exception: { description } },
        }),
      })
    );
  const hinted = await fail(
    'SyntaxError: await is only valid in async functions and the top level bodies of modules'
  );
  assert.equal(hinted.ok, false);
  assert.match(String((hinted.error.details as { hint?: string }).hint), /awaitPromise: true/);
  const plain = await fail('ReferenceError: x is not defined');
  assert.equal(plain.ok, false);
  assert.equal((plain.error.details as { hint?: string }).hint, undefined);
});
