import test from 'node:test';
import assert from 'node:assert/strict';

import { createChromeEvent } from '../../../tests/_helpers/chromeFake.ts';
import { createRequest, ERROR_CODES, getProtocolVersion } from '../../../protocol/src/index.js';
import type {
  BridgeRequest,
  BridgeResponse,
  ConsoleEntry,
  ConsoleResult,
} from '../../../protocol/src/types.js';
import type { ArtifactDescriptor } from '../../../protocol/src/types.js';
import type { AccessibilityTreeResult } from '../../../protocol/src/types.js';
import type { ExtensionState } from '../src/background-state.js';
import {
  createPageRequestController,
  type PageRequestControllerDependencies,
} from '../src/background-page.js';
import type { DebuggerRunOptions } from '../src/debugger-coordinator.js';
import { createAgentTabLeaseStore } from '../src/background-agent-tabs.js';
import { handleNavigationRequest } from '../src/background-navigation.js';

type DebuggerCommand = {
  method: string;
  params: Record<string, unknown>;
};

function createController(
  options: {
    getTab?: (tabId: number, updatedListenerCount: number) => Promise<Record<string, unknown>>;
    dialog?: Record<string, unknown> | null;
    dialogStatus?: Record<string, unknown>;
    sendTabMessage?: () => Promise<unknown>;
    waitForUrl?: () => Promise<{
      tab: chrome.tabs.Tab;
      elapsedMs: number;
      observedNavigationKind: string;
    }>;
    waitForDialog?: () => Promise<Record<string, unknown> | null>;
    sendCommandError?: (method: string) => Error | null;
    sendCommandResult?: (method: string, params: Record<string, unknown>) => unknown;
    onSendCommand?: (
      method: string,
      setDialog: (value: Record<string, unknown> | null) => void
    ) => void;
    harCapture?: Record<string, unknown>;
    consoleEntries?: ConsoleEntry[];
    resolveConsoleSources?: PageRequestControllerDependencies['resolveConsoleSources'];
    storeHarArtifact?: (requestId: string, bytes: Uint8Array) => Promise<ArtifactDescriptor<'har'>>;
    agentTabs?: ReturnType<typeof createAgentTabLeaseStore>;
  } = {}
) {
  const onUpdated = createChromeEvent();
  const onRemoved = createChromeEvent();
  const commands: DebuggerCommand[] = [];
  const debuggerOptions: Array<DebuggerRunOptions | undefined> = [];
  let dialog = options.dialog ?? null;
  let dialogEventSequence = dialog ? 1 : 0;
  let lastOpenedDialogId = dialog && typeof dialog.dialogId === 'string' ? dialog.dialogId : null;
  function setDialog(value: Record<string, unknown> | null) {
    dialog = value;
    dialogEventSequence += 1;
    if (value && typeof value.dialogId === 'string') lastOpenedDialogId = value.dialogId;
  }
  const state = {
    enabledWindow: {
      windowId: 5,
      title: 'Enabled',
      enabledAt: 1,
    },
  } as ExtensionState;
  const chromeObj = {
    runtime: {
      getManifest() {
        return { version: '1.0.0' };
      },
    },
    windows: {
      async get() {
        return { id: 5 };
      },
    },
    tabs: {
      onUpdated,
      onRemoved,
      async get(tabId: number) {
        if (options.getTab) {
          return options.getTab(tabId, onUpdated.listeners.length);
        }
        return {
          id: tabId,
          active: true,
          windowId: 5,
          title: 'Loading tab',
          url: 'https://example.com/loading',
          status: 'loading',
        };
      },
      async query() {
        return [
          {
            id: 21,
            windowId: 5,
            title: 'Active tab',
            url: 'https://example.com/active',
            status: 'complete',
          },
        ];
      },
    },
  } as unknown as typeof chrome;
  const controller = createPageRequestController(state, chromeObj, {
    async clearEnabledWindowIfGone() {
      return false;
    },
    async primeTabConsoleCapture() {},
    async readConsoleBuffer() {
      return { entries: options.consoleEntries ?? [], dropped: 0 };
    },
    resolveConsoleSources: options.resolveConsoleSources,
    async ensureNetworkInterceptor() {},
    async readNetworkBuffer() {
      return { entries: [], dropped: 0 };
    },
    async startCdpNetworkCapture() {
      return {};
    },
    async clearCdpNetworkCapture() {
      return {};
    },
    async readCdpNetworkCapture() {
      return {};
    },
    async stopCdpNetworkCapture() {
      return {};
    },
    async readCdpHarEvidence() {
      return options.harCapture ?? {};
    },
    storeHarArtifact:
      options.storeHarArtifact ??
      (async () => {
        throw new Error('HAR artifact storage was not expected');
      }),
    async runWithDebugger(tabId, operation, runOptions) {
      debuggerOptions.push(runOptions);
      return operation({ tabId });
    },
    async runForDialog(tabId, operation, runOptions) {
      debuggerOptions.push(runOptions);
      return operation({ tabId });
    },
    async sendCommand(_target, method, params) {
      commands.push({ method, params });
      options.onSendCommand?.(method, setDialog);
      const commandError = options.sendCommandError?.(method);
      if (commandError) throw commandError;
      return options.sendCommandResult?.(method, params) ?? { ok: true };
    },
    sendTabMessage: options.sendTabMessage ?? (async () => ({})),
    contentScriptTimeoutMs: 5_000,
    async waitForDialog() {
      const value = options.waitForDialog ? await options.waitForDialog() : dialog;
      if (options.waitForDialog && value !== dialog) setDialog(value);
      return value as {
        dialogId: string;
        type: string;
        message: string;
        defaultPrompt: string;
        messageTruncated: boolean;
        defaultPromptTruncated: boolean;
        openedAt: number;
      } | null;
    },
    getDialogObservation() {
      return {
        dialog: dialog as {
          dialogId: string;
          type: string;
          message: string;
          defaultPrompt: string;
          messageTruncated: boolean;
          defaultPromptTruncated: boolean;
          openedAt: number;
        } | null,
        eventSequence: dialogEventSequence,
        lastOpenedDialogId,
      };
    },
    getDialogStatus() {
      return options.dialogStatus ?? { status: 'unknown', observable: false };
    },
    clearDialog(_tabId, dialogId) {
      if ((dialog as { dialogId?: string } | null)?.dialogId !== dialogId) return false;
      dialog = null;
      return true;
    },
    waitForUrl:
      options.waitForUrl ??
      (async () => {
        throw new Error('waitForUrl was not expected');
      }),
    agentTabs: options.agentTabs,
  });

  return {
    controller,
    state,
    chromeObj,
    onUpdated,
    onRemoved,
    commands,
    debuggerOptions,
    getDialog: () => dialog,
  };
}

test('a failed console resolver marks the rethrow site and creation stack independently', async () => {
  const throwSite = { url: 'https://example.com/rethrow.js', line: 7, column: 5 };
  const creation = { url: 'https://example.com/create.js', line: 2, column: 11, function: 'make' };
  const caller = { url: 'https://example.com/main.js', line: 1, column: 24 };
  const exception = { level: 'exception', ts: 1, args: ['Uncaught Error'] };
  const log = { level: 'log', ts: 2, args: ['ready'] };
  const { controller } = createController({
    consoleEntries: [
      { ...exception, exceptionLocation: throwSite, stack: [creation, caller] },
      { ...exception, stack: [creation] },
      log,
    ],
    async resolveConsoleSources() {
      throw new Error('resolver unavailable');
    },
  });
  const response = await controller.handlePageGetConsole(
    createRequest({
      id: 'console-resolution-failure',
      method: 'page.get_console',
      tabId: 21,
      params: { resolveSources: true },
    })
  );
  assert(response.ok);
  const sourceUnavailable = 'resolution_failed';
  const result = response.result as ConsoleResult;
  assert.deepEqual(result.entries, [
    {
      ...exception,
      exceptionLocation: { ...throwSite, sourceUnavailable },
      stack: [
        { ...creation, sourceUnavailable },
        { ...caller, sourceUnavailable },
      ],
    },
    { ...exception, stack: [{ ...creation, sourceUnavailable }] },
    log,
  ]);
});

for (const phase of ['window', 'tab', 'query', 'lease', 'bind'] as const) {
  for (const change of ['revoke', 'replace'] as const) {
    test(`routing rejects ${change} access during ${phase} lookup before navigation`, async () => {
      const agentTabs = createAgentTabLeaseStore();
      const { controller, state, chromeObj } = createController({ agentTabs });
      const changeGrant = () => {
        state.enabledWindow =
          change === 'revoke' ? null : { windowId: 5, title: 'New grant', enabledAt: 2 };
      };
      if (phase === 'window') {
        chromeObj.windows.get = async () => {
          changeGrant();
          return { id: 5 } as chrome.windows.Window;
        };
      } else if (phase === 'tab') {
        const get = chromeObj.tabs.get;
        chromeObj.tabs.get = async (tabId) => {
          changeGrant();
          return get(tabId);
        };
      } else if (phase === 'query') {
        const query = chromeObj.tabs.query;
        chromeObj.tabs.query = async (options) => {
          changeGrant();
          return query(options);
        };
      } else if (phase === 'lease') {
        agentTabs.get = async () => {
          changeGrant();
          return null;
        };
      } else {
        const bind = agentTabs.bind;
        agentTabs.bind = async (...args) => {
          const result = await bind(...args);
          changeGrant();
          return result;
        };
      }
      let dispatched = false;
      await assert.rejects(
        handleNavigationRequest(
          createRequest({
            id: 'revocation',
            method: 'navigation.navigate',
            tabId: phase === 'lease' ? null : 21,
            params: { url: 'https://example.com/next' },
          }),
          {
            resolveRequestTarget: controller.resolveRequestTarget,
            updateTab: async () => {
              dispatched = true;
            },
            reloadTab: async () => {},
            goBack: async () => {},
            goForward: async () => {},
            waitForTabComplete: async () => {
              throw new Error('navigation must not start');
            },
            getTab: chromeObj.tabs.get,
            emitUiState: async () => {},
          }
        ),
        { code: 'ACCESS_DENIED' }
      );
      assert.equal(dispatched, false);
    });
  }
}

test('routing permits title-only updates to the captured grant', async () => {
  const { controller, state, chromeObj } = createController();
  const query = chromeObj.tabs.query;
  chromeObj.tabs.query = async (options) => {
    state.enabledWindow = { windowId: 5, enabledAt: 1, title: 'Updated title' };
    return query(options);
  };
  assert.equal(
    (
      await controller.resolveRequestTarget(
        createRequest({ id: 'title-update', method: 'page.get_state' })
      )
    ).tabId,
    21
  );
});

test('routing issues its independent browser reads together and keeps their check order', async () => {
  const { controller, chromeObj } = createController();
  const issued: string[] = [];
  let releaseWindow!: () => void;
  const windowGate = new Promise<void>((resolve) => {
    releaseWindow = resolve;
  });
  const getWindow = chromeObj.windows.get;
  const getTab = chromeObj.tabs.get;
  const query = chromeObj.tabs.query;
  chromeObj.windows.get = (async (windowId: number) => {
    issued.push('window');
    await windowGate;
    return getWindow(windowId);
  }) as typeof chrome.windows.get;
  chromeObj.tabs.get = (async (tabId: number) => {
    issued.push('tab');
    throw new Error(`No tab with id: ${tabId}`);
  }) as typeof chrome.tabs.get;
  chromeObj.tabs.query = (async (options: chrome.tabs.QueryInfo) => {
    issued.push('active');
    return query(options);
  }) as typeof chrome.tabs.query;
  const resolved = controller.resolveRequestTarget(
    createRequest({ id: 'parallel-reads', method: 'page.get_state', tabId: 99 })
  );
  await Promise.resolve();
  assert.deepEqual(issued, ['window', 'tab', 'active']);
  releaseWindow();
  await assert.rejects(resolved, /No tab with id: 99/);
  chromeObj.tabs.get = getTab;
});

test('a peek reports its routing without binding the working tab', async () => {
  const agentTabs = createAgentTabLeaseStore();
  let binds = 0;
  const bind = agentTabs.bind;
  agentTabs.bind = async (...args) => {
    binds += 1;
    return bind(...args);
  };
  const { controller } = createController({ agentTabs });
  const routed: unknown[] = [];
  const request = createRequest({ id: 'peek-routing', method: 'input.click' });
  const target = await controller.resolveRequestTarget(request, {
    peek: true,
    onRouted: (routing) => routed.push(routing),
  });
  assert.equal(target.tabId, 21);
  assert.deepEqual(routed, [{ tabId: 21, via: 'active', activeTabId: 21 }]);
  assert.equal(binds, 0);
  await controller.resolveRequestTarget(request);
  assert.equal(binds, 1);
});

test('page request controller waits for matching load completion and ignores unrelated events', async () => {
  const { controller, onUpdated, onRemoved } = createController();
  const pending = controller.waitForTabComplete(21, 1_000);
  await Promise.resolve();

  onUpdated.dispatch(22, { status: 'complete' }, { id: 22 });
  onUpdated.dispatch(21, { status: 'loading' }, { id: 21 });
  onRemoved.dispatch(22);
  onUpdated.dispatch(21, { status: 'complete' }, { id: 21, status: 'complete' });

  assert.deepEqual(await pending, { id: 21, status: 'complete' });
});

test('page request controller rechecks load status after listeners are registered', async () => {
  const { controller } = createController({
    async getTab(tabId, updatedListenerCount) {
      return {
        id: tabId,
        windowId: 5,
        status: updatedListenerCount > 0 ? 'complete' : 'loading',
      };
    },
  });

  const tab = await controller.waitForTabComplete(21, 1_000);

  assert.equal(tab.status, 'complete');
});

test('page request controller rejects when a loading tab is removed', async () => {
  const { controller, onRemoved } = createController();
  const pending = controller.waitForTabComplete(21, 1_000);
  await Promise.resolve();

  onRemoved.dispatch(21);

  await assert.rejects(pending, {
    code: ERROR_CODES.TAB_MISMATCH,
    message: 'Tab was closed while waiting for load',
  });
});

test('page request controller reports load timeouts with the TIMEOUT code', async () => {
  const { controller } = createController();

  await assert.rejects(controller.waitForTabComplete(21, 1), {
    code: ERROR_CODES.TIMEOUT,
    message: 'Timed out waiting for tab 21 to finish loading after 1ms.',
  });
});

test('load-state wait accepts a new tab before its first URL commits', async () => {
  const url = 'https://example.com/new';
  const { controller } = createController({
    async getTab(tabId, updatedListenerCount) {
      return {
        id: tabId,
        windowId: 5,
        url: updatedListenerCount > 0 ? url : '',
        pendingUrl: updatedListenerCount > 0 ? undefined : url,
        status: updatedListenerCount > 0 ? 'complete' : 'loading',
      };
    },
  });
  const response = await controller.handleWaitForLoadState(
    createRequest({
      id: 'pending-load',
      method: 'page.wait_for_load_state',
      tabId: 21,
      params: { timeoutMs: 100 },
    })
  );
  assert.equal(response.ok, true);
  assert.equal((response.result as { url: string }).url, url);
});

test('URL wait routes a pending tab to the navigation coordinator', async () => {
  const url = 'https://example.com/new';
  let waited = false;
  const { controller } = createController({
    async getTab(tabId) {
      return { id: tabId, windowId: 5, url: '', pendingUrl: url, status: 'loading' };
    },
    async waitForUrl() {
      waited = true;
      return {
        tab: { id: 21, windowId: 5, url, status: 'complete' } as chrome.tabs.Tab,
        elapsedMs: 10,
        observedNavigationKind: 'full-navigation',
      };
    },
  });
  const response = await controller.handleWaitForLoadState(
    createRequest({
      id: 'pending-url',
      method: 'page.wait_for_load_state',
      tabId: 21,
      params: { url, urlMatch: 'exact', timeoutMs: 100 },
    })
  );
  assert.equal(response.ok, true);
  assert.equal(waited, true);
});

test('page request controller handles CDP computed-style validation and dispatches valid requests', async () => {
  const { controller, commands } = createController();
  const invalid = await controller.handleCdpRequest({
    id: 'req-invalid-computed-style',
    method: 'cdp.get_computed_styles_for_node',
    tab_id: null,
    params: {},
    meta: { protocol_version: getProtocolVersion(), token_budget: null },
  } as BridgeRequest);

  assert.equal(invalid.ok, false);
  assert.equal(invalid.error.code, ERROR_CODES.INVALID_REQUEST);
  assert.equal(invalid.error.message, 'nodeId must be a finite number.');

  const valid = (await controller.handleCdpRequest(
    createRequest({
      id: 'req-valid-computed-style',
      method: 'cdp.get_computed_styles_for_node',
      params: { nodeId: 42 },
    })
  )) as BridgeResponse;

  assert.equal(valid.ok, true);
  assert.deepEqual(commands, [
    {
      method: 'CSS.getComputedStyleForNode',
      params: { nodeId: 42 },
    },
  ]);
});

test('page request controller can return current tab state without waiting for load', async () => {
  const { controller } = createController();

  const response = await controller.handleWaitForLoadState(
    createRequest({
      id: 'req-no-wait-load-state',
      method: 'page.wait_for_load_state',
      params: {
        waitForLoad: false,
      },
    })
  );

  assert.equal(response.ok, true);
  assert.deepEqual(response.result, {
    method: 'page.wait_for_load_state',
    tabId: 21,
    windowId: 5,
    url: 'https://example.com/loading',
    title: 'Loading tab',
    status: 'loading',
  });
});

test('page dialog inspect returns bounded tracked details without handling it', async () => {
  const { controller, commands, debuggerOptions } = createController({
    dialog: {
      dialogId: 'dialog-1',
      type: 'prompt',
      message: 'Question?',
      defaultPrompt: 'default',
      messageTruncated: false,
      defaultPromptTruncated: false,
      openedAt: 123,
    },
  });
  const response = await controller.handlePageDialog(
    createRequest({ id: 'dialog-inspect', method: 'page.handle_dialog', params: {} })
  );

  assert.equal(response.ok, true);
  assert.deepEqual(response.result, {
    open: true,
    dialogId: 'dialog-1',
    type: 'prompt',
    message: 'Question?',
    defaultPrompt: 'default',
    messageTruncated: false,
    defaultPromptTruncated: false,
    openedAt: 123,
  });
  assert.deepEqual(commands, []);
  assert.deepEqual(debuggerOptions, [{ retryDetached: true }]);
});

test('page dialog accept sends prompt text once with mutation replay disabled', async () => {
  const { controller, commands, debuggerOptions } = createController({
    dialog: {
      dialogId: 'dialog-2',
      type: 'prompt',
      message: 'Secret question',
      defaultPrompt: '',
      messageTruncated: false,
      defaultPromptTruncated: false,
      openedAt: 123,
    },
  });
  const response = await controller.handlePageDialog(
    createRequest({
      id: 'dialog-accept',
      method: 'page.handle_dialog',
      params: { action: 'accept', promptText: 'answer', expectedDialogId: 'dialog-2' },
    })
  );

  assert.equal(response.ok, true);
  assert.deepEqual(response.result, {
    commandDispatched: true,
    action: 'accept',
    type: 'prompt',
    dialogId: 'dialog-2',
    expectedDialogIdChecked: true,
    atomicDialogBinding: false,
    replacementObserved: false,
  });
  assert.deepEqual(commands, [
    { method: 'Page.handleJavaScriptDialog', params: { accept: true, promptText: 'answer' } },
  ]);
  assert.deepEqual(debuggerOptions, [{ retryDetached: false }]);
});

test('page dialog dismiss does not send prompt text and no-dialog calls fail clearly', async () => {
  const dismiss = createController({
    dialog: {
      dialogId: 'dialog-3',
      type: 'confirm',
      message: 'Continue?',
      defaultPrompt: '',
      messageTruncated: false,
      defaultPromptTruncated: false,
      openedAt: 123,
    },
  });
  const dismissed = await dismiss.controller.handlePageDialog(
    createRequest({
      id: 'dialog-dismiss',
      method: 'page.handle_dialog',
      params: { action: 'dismiss' },
    })
  );
  assert.equal(dismissed.ok, true);
  assert.equal((dismissed.result as Record<string, unknown>).expectedDialogIdChecked, false);
  assert.deepEqual(dismiss.commands[0], {
    method: 'Page.handleJavaScriptDialog',
    params: { accept: false },
  });

  const missing = createController();
  await assert.rejects(
    missing.controller.handlePageDialog(
      createRequest({ id: 'dialog-missing', method: 'page.handle_dialog' })
    ),
    { code: ERROR_CODES.DIALOG_NOT_OPEN }
  );

  const stale = createController({
    dialog: {
      dialogId: 'dialog-4',
      type: 'alert',
      message: 'Already closed',
      defaultPrompt: '',
      messageTruncated: false,
      defaultPromptTruncated: false,
      openedAt: 123,
    },
    sendCommandError(method) {
      return method === 'Page.handleJavaScriptDialog' ? new Error('No dialog is showing') : null;
    },
  });
  await assert.rejects(
    stale.controller.handlePageDialog(
      createRequest({
        id: 'dialog-stale',
        method: 'page.handle_dialog',
        params: { action: 'dismiss', expectedDialogId: 'dialog-4' },
      })
    ),
    { code: ERROR_CODES.DIALOG_NOT_OPEN }
  );
});

test('page dialog waits for attachment-time opening events and rejects stale identities', async () => {
  let resolveOpening: (value: Record<string, unknown>) => void = () => {};
  const opening = new Promise<Record<string, unknown>>((resolve) => {
    resolveOpening = resolve;
  });
  const delayed = createController({ waitForDialog: async () => opening });
  const inspected = delayed.controller.handlePageDialog(
    createRequest({ id: 'dialog-delayed', method: 'page.handle_dialog' })
  );
  resolveOpening({
    dialogId: 'attachment-dialog',
    type: 'alert',
    message: 'ready',
    defaultPrompt: '',
    messageTruncated: false,
    defaultPromptTruncated: false,
    openedAt: 456,
  });
  assert.equal(((await inspected).result as Record<string, unknown>).dialogId, 'attachment-dialog');

  const stale = createController({
    dialog: {
      dialogId: 'current-dialog',
      type: 'confirm',
      message: 'new',
      defaultPrompt: '',
      messageTruncated: false,
      defaultPromptTruncated: false,
      openedAt: 789,
    },
  });
  await assert.rejects(
    stale.controller.handlePageDialog(
      createRequest({
        id: 'dialog-stale-identity',
        method: 'page.handle_dialog',
        params: { action: 'accept', expectedDialogId: 'old-dialog' },
      })
    ),
    { code: ERROR_CODES.DIALOG_ACTION_CONFLICT }
  );
  assert.deepEqual(stale.commands, []);
});

test('page dialog reports a conflict instead of claiming a replaced generation was handled', async () => {
  const replacement = {
    dialogId: 'dialog-new',
    type: 'alert',
    message: 'replacement-secret-value',
    defaultPrompt: '',
    messageTruncated: false,
    defaultPromptTruncated: false,
    openedAt: 999,
  };
  const harness = createController({
    dialog: {
      dialogId: 'dialog-old',
      type: 'alert',
      message: 'old-secret-value',
      defaultPrompt: '',
      messageTruncated: false,
      defaultPromptTruncated: false,
      openedAt: 998,
    },
    onSendCommand(method, setDialog) {
      if (method === 'Page.handleJavaScriptDialog') setDialog(replacement);
    },
  });

  await assert.rejects(
    harness.controller.handlePageDialog(
      createRequest({
        id: 'dialog-generation-race',
        method: 'page.handle_dialog',
        params: { action: 'dismiss', expectedDialogId: 'dialog-old' },
      })
    ),
    (error: unknown) => {
      const conflict = error as { code?: string; details?: Record<string, unknown> };
      assert.equal(conflict.code, ERROR_CODES.DIALOG_ACTION_CONFLICT);
      assert.deepEqual(conflict.details, {
        phase: 'during_dispatch',
        commandDispatched: true,
        actionOutcome: 'uncertain',
      });
      assert.doesNotMatch(JSON.stringify(conflict), /replacement-secret-value|old-secret-value/);
      return true;
    }
  );
  assert.deepEqual(harness.getDialog(), replacement);

  const staleFailure = createController({
    dialog: {
      dialogId: 'dialog-stale',
      type: 'alert',
      message: 'stale',
      defaultPrompt: '',
      messageTruncated: false,
      defaultPromptTruncated: false,
      openedAt: 1_000,
    },
    onSendCommand(method, setDialog) {
      if (method === 'Page.handleJavaScriptDialog') setDialog(replacement);
    },
    sendCommandError(method) {
      return method === 'Page.handleJavaScriptDialog' ? new Error('No dialog is showing') : null;
    },
  });
  await assert.rejects(
    staleFailure.controller.handlePageDialog(
      createRequest({
        id: 'dialog-generation-error-race',
        method: 'page.handle_dialog',
        params: { action: 'dismiss', expectedDialogId: 'dialog-stale' },
      })
    ),
    { code: ERROR_CODES.DIALOG_ACTION_CONFLICT }
  );
  assert.deepEqual(staleFailure.getDialog(), replacement);

  const openedAndClosed = createController({
    dialog: {
      dialogId: 'dialog-initial',
      type: 'alert',
      message: 'initial',
      defaultPrompt: '',
      messageTruncated: false,
      defaultPromptTruncated: false,
      openedAt: 1_001,
    },
    onSendCommand(method, setDialog) {
      if (method !== 'Page.handleJavaScriptDialog') return;
      setDialog(replacement);
      setDialog(null);
    },
  });
  await assert.rejects(
    openedAndClosed.controller.handlePageDialog(
      createRequest({
        id: 'dialog-replacement-opened-and-closed',
        method: 'page.handle_dialog',
        params: { action: 'accept' },
      })
    ),
    { code: ERROR_CODES.DIALOG_ACTION_CONFLICT }
  );
});

test('page state adds non-sensitive dialog status to content and background fallback results', async () => {
  const dialogStatus = { status: 'open', observable: true, type: 'alert', openedAt: 12 };
  const content = createController({
    dialogStatus,
    sendTabMessage: async () => ({
      url: 'https://example.com/active',
      origin: 'https://example.com',
      title: 'Page',
      readyState: 'complete',
    }),
  });
  const contentResponse = await content.controller.handlePageGetState(
    createRequest({ id: 'state-content', method: 'page.get_state' })
  );
  assert.equal(contentResponse.ok, true);
  assert.deepEqual((contentResponse.result as Record<string, unknown>).dialog, dialogStatus);

  const fallback = createController({
    dialogStatus,
    sendTabMessage: async () => {
      throw new Error('CONTENT_SCRIPT_UNAVAILABLE: Cannot access contents of the page');
    },
  });
  const fallbackResponse = await fallback.controller.handlePageGetState(
    createRequest({ id: 'state-fallback', method: 'page.get_state' })
  );
  assert.equal(fallbackResponse.ok, true);
  assert.deepEqual(fallbackResponse.result, {
    url: 'https://example.com/loading',
    origin: 'https://example.com',
    title: 'Loading tab',
    readyState: 'loading',
    contentAvailable: false,
    dialog: dialogStatus,
  });
  assert.equal(fallbackResponse.meta.background_fallback, true);
  assert.doesNotMatch(JSON.stringify(fallbackResponse.result), /Question|Secret/);

  const blockedByDialog = createController({
    dialogStatus,
    sendTabMessage: async () => {
      throw new Error('Timed out waiting for content script response after 5000ms.');
    },
  });
  const blockedResponse = await blockedByDialog.controller.handlePageGetState(
    createRequest({ id: 'state-dialog-blocked', method: 'page.get_state' })
  );
  assert.equal(blockedResponse.ok, true);
  assert.equal(blockedResponse.meta.background_fallback, true);
  assert.deepEqual((blockedResponse.result as Record<string, unknown>).dialog, dialogStatus);
});

test('page URL wait returns final URL, elapsed time, match mode, and observed kind', async () => {
  const { controller } = createController({
    waitForUrl: async () => ({
      tab: {
        id: 21,
        windowId: 5,
        title: 'Final',
        url: 'https://example.com/final',
        status: 'complete',
      } as chrome.tabs.Tab,
      elapsedMs: 42,
      observedNavigationKind: 'replaceState',
    }),
  });
  const response = await controller.handleWaitForLoadState(
    createRequest({
      id: 'wait-url',
      method: 'page.wait_for_load_state',
      params: { url: '/final', urlMatch: 'contains' },
    })
  );

  assert.equal(response.ok, true);
  assert.deepEqual(response.result, {
    method: 'page.wait_for_load_state',
    tabId: 21,
    windowId: 5,
    title: 'Final',
    url: 'https://example.com/final',
    status: 'complete',
    finalUrl: 'https://example.com/final',
    urlMatch: 'contains',
    elapsedMs: 42,
    observedNavigationKind: 'replaceState',
  });
});

test('HAR export requires an armed capture and never starts or attaches capture', async () => {
  const { controller, commands, debuggerOptions } = createController();

  await assert.rejects(
    controller.handleExportHar(
      createRequest({ id: 'har-unarmed', method: 'network.export_har', params: {} })
    ),
    (error: unknown) => {
      const bridgeError = error as { code?: string; details?: Record<string, unknown> };
      assert.equal(bridgeError.code, ERROR_CODES.INVALID_REQUEST);
      assert.match(String(bridgeError.details?.guidance), /Start.*reproduce.*export.*stop/i);
      return true;
    }
  );
  assert.deepEqual(commands, []);
  assert.deepEqual(debuggerOptions, []);
});

test('CDP key presses reject inactive tabs before debugger attachment', async () => {
  const { controller, commands, debuggerOptions } = createController({
    getTab: async (tabId) => ({ id: tabId, active: false }),
  });
  await assert.rejects(
    controller.handleCdpRequest(
      createRequest({
        id: 'inactive-cdp-key',
        method: 'cdp.dispatch_key_event',
        params: { key: 'Enter' },
      })
    ),
    (error: unknown) => {
      assert(error instanceof Error);
      assert.equal((error as { code?: string }).code, ERROR_CODES.INPUT_UNSUPPORTED);
      assert.equal(
        (error as { details?: { reason?: string } }).details?.reason,
        'inactive_native_keyboard_target'
      );
      return true;
    }
  );
  assert.deepEqual(commands, []);
  assert.deepEqual(debuggerOptions, []);
});

test('CDP key presses recheck activity after debugger queueing', async () => {
  let checks = 0;
  const { controller, commands, debuggerOptions } = createController({
    getTab: async (tabId) => ({ id: tabId, active: ++checks === 1 }),
  });
  await assert.rejects(
    controller.handleCdpRequest(
      createRequest({
        id: 'deactivated-cdp-key',
        method: 'cdp.dispatch_key_event',
        params: { key: 'Enter' },
      })
    ),
    { code: ERROR_CODES.INPUT_UNSUPPORTED }
  );
  assert.equal(checks, 2);
  assert.equal(debuggerOptions.length, 1);
  assert.deepEqual(commands, []);
});

test('CDP key release survives losing tab activity after keyDown', async () => {
  let active = true;
  const { controller, commands } = createController({
    getTab: async (tabId) => ({ id: tabId, active }),
    onSendCommand: () => {
      active = false;
    },
  });
  await controller.handleCdpRequest(
    createRequest({
      id: 'release-cdp-key',
      method: 'cdp.dispatch_key_event',
      params: { key: 'Enter' },
    })
  );
  assert.deepEqual(
    commands.map(({ params }) => params.type),
    ['keyDown', 'keyUp']
  );
});

test('debugger replay is opt-in only for proven page and CDP reads', async () => {
  const { controller, debuggerOptions } = createController();

  await controller.handleViewportResize(
    createRequest({
      id: 'resize-no-replay',
      method: 'viewport.resize',
      params: { width: 800, height: 600 },
    })
  );
  await controller.handleCdpRequest(
    createRequest({
      id: 'key-no-replay',
      method: 'cdp.dispatch_key_event',
      params: { key: 'a', code: 'KeyA' },
    })
  );
  await controller.handleCdpRequest(
    createRequest({ id: 'document-read-replay', method: 'cdp.get_document', params: {} })
  );
  await controller.handlePerformanceMetrics(
    createRequest({ id: 'performance-read-replay', method: 'performance.get_metrics', params: {} })
  );
  await controller.handleAccessibilityTree(
    createRequest({
      id: 'accessibility-read-replay',
      method: 'dom.get_accessibility_tree',
      params: {},
    })
  );

  assert.deepEqual(debuggerOptions, [
    undefined,
    undefined,
    { retryDetached: true },
    { retryDetached: true, releaseAfterRun: true },
    { retryDetached: true, releaseAfterRun: true },
  ]);
});

for (const limit of ['maxNodes', 'timeBudget'] as const) {
  test(`selector-scoped AX traversal stops at ${limit}`, async (t) => {
    let now = 0;
    t.mock.method(Date, 'now', () => now);
    const rows = Array.from({ length: 1000 }, (_, index) => ({
      nodeId: `row${index}`,
      role: { value: 'button' },
      childIds: index === 0 && limit === 'timeBudget' ? ['late'] : [],
    }));
    const { controller, commands } = createController({
      sendCommandResult(method, params) {
        if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
        if (method === 'DOM.querySelectorAll') return { nodeIds: [7] };
        if (method === 'DOM.describeNode') return { node: { backendNodeId: 42 } };
        if (method === 'Accessibility.getPartialAXTree') {
          return {
            nodes: [
              { nodeId: 'root', childIds: ['table', 'other'] },
              { nodeId: 'table', backendDOMNodeId: 42, childIds: rows.map((row) => row.nodeId) },
              { nodeId: 'other', role: { value: 'button' } },
            ],
          };
        }
        if (method === 'Accessibility.getChildAXNodes') {
          if (params.id === 'table') return { nodes: rows };
          if (params.id === 'row0' && limit === 'timeBudget') {
            now = 2001;
            return { nodes: [{ nodeId: 'late', role: { value: 'button' } }] };
          }
          assert.fail(`Unexpected child lookup for ${String(params.id)}`);
        }
        return {};
      },
    });
    const response = await controller.handleAccessibilityTree(
      createRequest({
        id: `scoped-${limit}`,
        method: 'dom.get_accessibility_tree',
        params: { selector: '#table', maxDepth: 3, maxNodes: 10, interactiveOnly: true },
      })
    );
    assert(response.ok);
    const result = response.result as AccessibilityTreeResult;
    assert.equal(result.truncation.reason, limit);
    assert.deepEqual(result.truncation.reasons, [limit]);
    assert.deepEqual(
      result.nodes.map((node) => node.nodeId),
      rows.slice(0, limit === 'maxNodes' ? 10 : 1).map((row) => row.nodeId)
    );
    assert.equal(result.rawTotal, limit === 'maxNodes' ? 13 : 3);
    assert.equal(commands.at(-1)?.method, 'Accessibility.disable');
  });
}

for (const maxDepth of [2, 20]) {
  test(`AX time-budget responses preserve partial evidence and depth metadata at depth ${maxDepth}`, async (t) => {
    let now = 0;
    t.mock.method(Date, 'now', () => now);
    const raw = (nodeId: string, role: string, childIds: string[] = []) => ({
      nodeId,
      role: { value: role },
      childIds,
    });
    const all = [
      raw('root', 'RootWebArea', ['save', 'group', 'slow']),
      raw('save', 'button'),
      raw('group', 'group', ['cut']),
      raw('cut', 'group', ['below']),
      raw('below', 'generic'),
      raw('slow', 'group', ['late']),
      raw('late', 'button'),
    ];
    const byId = new Map(all.map((node) => [node.nodeId, node]));
    const { controller, commands } = createController({
      sendCommandResult(method, params) {
        if (method === 'Runtime.evaluate') return { result: { value: 10000 } };
        if (method === 'Accessibility.getRootAXNode') return { node: all[0] };
        if (method === 'Accessibility.getChildAXNodes') {
          if (params.id === 'slow') now = 2001;
          return {
            nodes: (byId.get(String(params.id))?.childIds ?? []).map((id) => byId.get(id)),
          };
        }
        return {};
      },
    });
    const response = await controller.handleAccessibilityTree(
      createRequest({
        id: `ax-time-budget-${maxDepth}`,
        method: 'dom.get_accessibility_tree',
        params: { interactiveOnly: true, maxNodes: 50, maxDepth },
      })
    );
    assert(response.ok);
    const result = response.result as AccessibilityTreeResult;
    assert.deepEqual(
      result.nodes.map((node) => node.nodeId),
      ['save']
    );
    assert.equal(result.count, 1);
    assert.equal(result.total, 1);
    assert.equal(result.truncated, true);
    assert.equal(result.truncation.reason, 'timeBudget');
    assert.deepEqual(result.truncation.reasons, [
      'timeBudget',
      ...(maxDepth === 2 ? ['maxDepth'] : []),
    ]);
    assert.equal(result.truncation.omitted, 0);
    assert.equal(result.truncation.partialTopology, true);
    assert.match(result.continuationHint, /time budget/);
    assert.match(result.continuationHint, /only the nodes read/);
    assert.match(result.continuationHint, /selector.*source "dom"/);
    assert.doesNotMatch(result.continuationHint, /reached maxNodes|larger maxNodes/);
    assert.equal(response.meta?.result_truncated, true);
    assert.equal(response.meta?.continuation_hint, result.continuationHint);
    assert.equal(commands.at(-1)?.method, 'Accessibility.disable');
    assert.equal(
      commands.some(({ method }) => method === 'Accessibility.getFullAXTree'),
      false
    );
  });
}

test('bounded AX responses still identify genuine maxNodes exhaustion', async () => {
  const buttons = Array.from({ length: 12 }, (_, index) => ({
    nodeId: `button-${index}`,
    role: { value: 'button' },
    childIds: [],
  }));
  const { controller } = createController({
    sendCommandResult(method) {
      if (method === 'Runtime.evaluate') return { result: { value: 10000 } };
      if (method === 'Accessibility.getRootAXNode')
        return {
          node: {
            nodeId: 'root',
            role: { value: 'RootWebArea' },
            childIds: buttons.map((node) => node.nodeId),
          },
        };
      return { nodes: buttons };
    },
  });
  const response = await controller.handleAccessibilityTree(
    createRequest({
      id: 'ax-node-budget',
      method: 'dom.get_accessibility_tree',
      params: { interactiveOnly: true, maxNodes: 10 },
    })
  );
  assert(response.ok);
  const result = response.result as AccessibilityTreeResult;
  assert.equal(result.count, 10);
  assert.equal(result.truncated, true);
  assert.equal(result.truncation.reason, 'maxNodes');
  assert.deepEqual(result.truncation.reasons, ['maxNodes']);
  assert.equal(result.truncation.omitted, 1);
  assert.match(result.continuationHint, /reached maxNodes 10/);
  assert.doesNotMatch(result.continuationHint, /time budget/);
});

test('HAR export returns inline HAR without mutating capture lifecycle', async () => {
  const { controller, commands, debuggerOptions } = createController({
    harCapture: {
      armed: true,
      captureState: 'armed',
      startedAt: 1_700_000_000_000,
      dropped: 2,
      abandoned: 1,
      inflight: 3,
      entries: [
        {
          url: 'https://example.test/api?token=%5Bredacted%5D',
          method: 'GET',
          resourceType: 'Fetch',
          status: 200,
          mimeType: 'application/json',
          protocol: 'h2',
          fromCache: false,
          fromDiskCache: false,
          fromServiceWorker: false,
          fromPrefetchCache: false,
          failureReason: '',
          redirectURL: '',
          duration: 25,
          startedAt: 1_700_000_000_100,
        },
      ],
    },
  });

  const response = await controller.handleExportHar(
    createRequest({
      id: 'har-inline',
      method: 'network.export_har',
      params: { limit: 10, delivery: 'inline' },
    })
  );
  assert.equal(response.ok, true);
  const result = response.result as Record<string, unknown> & {
    har: { log: { entries: unknown[] } };
  };
  assert.equal(result.delivery, 'inline');
  assert.equal(result.format, 'har');
  assert.equal(result.harVersion, '1.2');
  assert.equal(result.entryCount, 1);
  assert.equal(result.totalEntries, 1);
  assert.equal(result.dropped, 2);
  assert.equal(result.abandoned, 1);
  assert.equal(result.inflight, 3);
  assert.equal(result.har.log.entries.length, 1);
  assert.equal(result.byteLength, Buffer.byteLength(JSON.stringify(result.har), 'utf8'));
  assert.deepEqual(commands, []);
  assert.deepEqual(debuggerOptions, []);
});

test('HAR export honors token budgets by removing whole entries', async () => {
  const entries = Array.from({ length: 20 }, (_, index) => ({
    url: `https://example.test/api/${index}/${'x'.repeat(300)}`,
    method: 'GET',
    resourceType: 'Fetch',
    status: 200,
    mimeType: 'application/json',
    protocol: 'h2',
    fromCache: false,
    fromDiskCache: false,
    fromServiceWorker: false,
    fromPrefetchCache: false,
    failureReason: '',
    redirectURL: '',
    duration: 5,
    startedAt: 1_700_000_000_000 + index,
  }));
  const { controller } = createController({
    harCapture: { armed: true, captureState: 'armed', entries },
  });
  const request = createRequest({
    id: 'har-token-budget',
    method: 'network.export_har',
    params: { limit: 20, delivery: 'inline' },
  });
  request.meta.token_budget = 500;
  const response = await controller.handleExportHar(request);
  assert.equal(response.ok, true);
  const result = response.result as Record<string, unknown> & {
    har: { log: { entries: unknown[] } };
  };
  assert.ok(Buffer.byteLength(JSON.stringify(result), 'utf8') <= 2_000);
  assert.ok(result.har.log.entries.length < entries.length);
  assert.equal(result.truncated, true);
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(result.har)));
});

test('HAR auto delivery uploads UTF-8 JSON bytes as a HAR artifact', async () => {
  let stored: { requestId: string; bytes: Uint8Array } | null = null;
  const artifact: ArtifactDescriptor<'har'> = {
    artifactId: `art_${'h'.repeat(43)}`,
    kind: 'har',
    mimeType: 'application/json',
    byteLength: 0,
    sha256: 'a'.repeat(64),
    chunkSize: 196_608,
    chunkCount: 1,
    createdAt: '2026-07-23T00:00:00.000Z',
    expiresAt: '2026-07-23T00:05:00.000Z',
  };
  const entries = Array.from({ length: 100 }, (_, index) => ({
    url: `https://example.test/${index}/${'x'.repeat(3_500)}`,
    method: 'GET',
    resourceType: 'Fetch',
    status: 200,
    mimeType: 'text/plain',
    protocol: 'h2',
    fromCache: false,
    fromDiskCache: false,
    fromServiceWorker: false,
    fromPrefetchCache: false,
    failureReason: '',
    redirectURL: '',
    duration: 1,
    startedAt: 1_700_000_000_000 + index,
  }));
  const { controller, commands, debuggerOptions } = createController({
    harCapture: {
      armed: true,
      captureState: 'armed',
      entries,
    },
    async storeHarArtifact(requestId, bytes) {
      stored = { requestId, bytes };
      return { ...artifact, byteLength: bytes.byteLength };
    },
  });

  const response = await controller.handleExportHar(
    createRequest({
      id: 'har-artifact',
      method: 'network.export_har',
      params: { limit: 100, delivery: 'auto' },
    })
  );
  assert.equal(response.ok, true);
  const result = response.result as Record<string, unknown> & {
    artifact: ArtifactDescriptor<'har'>;
  };
  assert.equal(result.delivery, 'artifact');
  assert.equal(result.artifact.kind, 'har');
  const storedArtifact = stored as { requestId: string; bytes: Uint8Array } | null;
  assert.ok(storedArtifact);
  assert.equal(storedArtifact.requestId, 'har-artifact');
  assert.equal(storedArtifact.bytes.byteLength, result.byteLength);
  assert.doesNotThrow(() => JSON.parse(new TextDecoder().decode(storedArtifact.bytes)));
  assert.deepEqual(commands, []);
  assert.deepEqual(debuggerOptions, []);
});
