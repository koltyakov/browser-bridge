export type PageRequestControllerDependencies = {
  clearEnabledWindowIfGone: () => Promise<boolean>;
  primeTabConsoleCapture: (tabId: number) => Promise<void>;
  readConsoleBuffer: (
    tabId: number,
    clear: boolean
  ) => Promise<{
    entries: import('../../../protocol/src/types.js').ConsoleEntry[];
    dropped: number;
    provenance?: 'page_main_world';
    integrity?: 'untrusted';
  }>;
  /** Map stack frames through source maps. Never rejects for a resolution
  problem; frames carry sourceUnavailable instead. */
  resolveConsoleSources?: (
    tabId: number,
    entries: import('../../../protocol/src/types.js').ConsoleEntry[]
  ) => Promise<import('../../../protocol/src/types.js').ConsoleEntry[]>;
  ensureNetworkInterceptor: (tabId: number) => Promise<void>;
  readNetworkBuffer: (
    tabId: number,
    clear: boolean
  ) => Promise<{
    entries: Array<{ url: string } & Record<string, unknown>>;
    dropped: number;
    provenance?: 'page_main_world';
    integrity?: 'untrusted';
  }>;
  startCdpNetworkCapture: (
    tabId: number,
    bodies: import('../../../protocol/src/types.js').NormalizedNetworkBodyCaptureParams | null
  ) => Promise<Record<string, unknown>>;
  clearCdpNetworkCapture: (tabId: number) => Promise<Record<string, unknown>>;
  readCdpNetworkCapture: (tabId: number, clear: boolean) => Promise<Record<string, unknown>>;
  stopCdpNetworkCapture: (tabId: number) => Promise<Record<string, unknown>>;
  readCdpHarEvidence: (tabId: number) => Promise<Record<string, unknown>>;
  storeHarArtifact: (
    requestId: string,
    bytes: Uint8Array
  ) => Promise<import('../../../protocol/src/types.js').ArtifactDescriptor<'har'>>;
  runWithDebugger: (
    tabId: number,
    operation: (debugTarget: chrome.debugger.Debuggee) => Promise<BridgeResponse>,
    options?: import('./debugger-coordinator.js').DebuggerRunOptions
  ) => Promise<BridgeResponse>;
  runForDialog: (
    tabId: number,
    operation: (debugTarget: chrome.debugger.Debuggee) => Promise<BridgeResponse>,
    options?: { retryDetached?: boolean }
  ) => Promise<BridgeResponse>;
  sendCommand: (
    target: chrome.debugger.Debuggee,
    method: string,
    params: Record<string, unknown>
  ) => Promise<unknown>;
  sendTabMessage: (
    tabId: number,
    message: Record<string, unknown>,
    timeoutMs: number
  ) => Promise<unknown>;
  contentScriptTimeoutMs: number;
  waitForDialog: (
    tabId: number,
    timeoutMs?: number
  ) => Promise<{
    dialogId: string;
    type: string;
    message: string;
    defaultPrompt: string;
    messageTruncated: boolean;
    defaultPromptTruncated: boolean;
    openedAt: number;
  } | null>;
  getDialogObservation: (tabId: number) => {
    dialog: {
      dialogId: string;
      type: string;
      message: string;
      defaultPrompt: string;
      messageTruncated: boolean;
      defaultPromptTruncated: boolean;
      openedAt: number;
    } | null;
    eventSequence: number;
    lastOpenedDialogId: string | null;
  };
  getDialogStatus: (tabId: number) => Record<string, unknown>;
  clearDialog: (tabId: number, dialogId: string) => boolean;
  waitForUrl: (
    tabId: number,
    windowId: number,
    params: import('../../../protocol/src/types.js').NormalizedWaitForLoadStateParams
  ) => Promise<{ tab: chrome.tabs.Tab; elapsedMs: number; observedNavigationKind: string }>;
  agentTabs?: import('./background-agent-tabs.js').AgentTabLeaseStore | null;
  onRequestRouted?: (requestId: string, routing: TabRouting) => void;
};
import {
  BridgeError,
  ERROR_CODES,
  MAX_ARTIFACT_BYTES,
  MAX_NATIVE_MESSAGE_BYTES,
  createFailure,
  createSuccess,
  estimateJsonPayloadCost,
  normalizeAccessibilityTreeParams,
  normalizeConsoleParams,
  normalizeHandleDialogParams,
  normalizeNetworkParams,
  normalizeViewportResizeParams,
  normalizeWaitForLoadStateParams,
} from '../../../protocol/src/index.js';
import * as protocolConstants from '../../../protocol/src/index.js';
import type { ConsoleStackFrame } from '../../../protocol/src/types.js';
import {
  assertNativeKeyboardTargetActive,
  createCdpKeyPressEventPair,
  matchesConsoleLevel,
  summarizeTabResult,
} from './background-helpers.js';
import {
  buildAccessibilityTree,
  fetchBoundedAXNodes,
  formatAccessibilityOutline,
  scopeAccessibilityNodes,
} from './background-accessibility.js';
import { buildHar } from './background-har.js';
import { resolveWindowScopedTab, selectRequestTabCandidate } from './background-routing.js';
import { normalizeAgentSession } from './background-agent-tabs.js';
import { captureWindowGrant, isGrantedTab } from './background-access.js';
import {
  ACCESS_DENIED_REASON_WINDOW_GONE,
  ACCESS_DENIED_REASON_WINDOW_OFF,
} from './background-state.js';

export type BridgeRequest = import('../../../protocol/src/types.js').BridgeRequest;
export type BridgeResponse = import('../../../protocol/src/types.js').BridgeResponse;
export type ExtensionState = import('./background-state.js').ExtensionState;
export type ResolvedTabTarget = import('./background-state.js').ResolvedTabTarget;
export type TabChangeInfo = import('./background-state.js').TabChangeInfo;
export type HarEvidenceEntry = import('../../../protocol/src/types.js').HarEvidenceEntry;
export type CdpPerformanceMetric = import('../../../protocol/src/types.js').CdpPerformanceMetric;
export type TabRoutingVia = 'explicit' | 'working' | 'active';
export type TabRouting = { tabId: number; via: TabRoutingVia; activeTabId: number | null };

/** Materialize a selector-scoped AX subtree. Chrome's partial-tree response
includes relatives and only a shallow child expansion, so fetch each selected
descendant layer explicitly before applying the existing local depth filter. */
async function expandAccessibilitySubtree(
  debugTarget: chrome.debugger.Debuggee,
  sendCommand: PageRequestControllerDependencies['sendCommand'],
  partialNodes: Array<Record<string, unknown>>,
  backendNodeId: number,
  maxDepth: number
): Promise<Array<Record<string, unknown>>> {
  const nodesById = new Map<string, Record<string, unknown>>();
  for (const node of partialNodes) {
    const nodeId = String(node.nodeId ?? '');
    if (nodeId) nodesById.set(nodeId, node);
  }

  const target = partialNodes.find((node) => Number(node.backendDOMNodeId) === backendNodeId);
  const targetId = String(target?.nodeId ?? '');
  if (!targetId) return [...nodesById.values()];

  let frontier = [targetId];
  const expanded = new Set<string>();
  for (let depth = 0; depth < maxDepth && frontier.length > 0; depth += 1) {
    const next = new Set<string>();
    for (const nodeId of frontier) {
      if (expanded.has(nodeId)) continue;
      expanded.add(nodeId);
      const childResult = (await sendCommand(debugTarget, 'Accessibility.getChildAXNodes', {
        id: nodeId,
      })) as { nodes?: Array<Record<string, unknown>> };
      for (const child of childResult.nodes ?? []) {
        const childId = String(child.nodeId ?? '');
        if (!childId) continue;
        nodesById.set(childId, child);
        if (!expanded.has(childId)) next.add(childId);
      }
    }
    frontier = [...next];
  }

  return [...nodesById.values()];
}

const BOUNDED_AX_ELEMENT_THRESHOLD = 5_000;
/** How long a load wait on an already-complete tab waits for a navigation
that a just-dispatched click or submit has not started yet. */
const LOAD_WAIT_ARMING_MS = 150;

/** Bind page-target resolution plus debugger-backed request handlers to the
worker's shared state and Chrome APIs. */
export function createPageRequestController(
  state: ExtensionState,
  chromeObj: typeof globalThis.chrome,
  dependencies: PageRequestControllerDependencies
): {
  resolveRequestTarget: (
    request: BridgeRequest,
    options?: {
      requireScriptable?: boolean;
      peek?: boolean;
      onRouted?: (routing: TabRouting) => void;
    }
  ) => Promise<ResolvedTabTarget>;
  waitForTabComplete: (tabId: number, timeoutMs: number) => Promise<chrome.tabs.Tab>;
  handlePageGetConsole: (request: BridgeRequest) => Promise<BridgeResponse>;
  handlePageGetState: (request: BridgeRequest) => Promise<BridgeResponse>;
  handlePageDialog: (request: BridgeRequest) => Promise<BridgeResponse>;
  handleAccessibilityTree: (request: BridgeRequest) => Promise<BridgeResponse>;
  handleGetNetwork: (request: BridgeRequest) => Promise<BridgeResponse>;
  handleExportHar: (request: BridgeRequest) => Promise<BridgeResponse>;
  handleViewportResize: (request: BridgeRequest) => Promise<BridgeResponse>;
  handlePerformanceMetrics: (request: BridgeRequest) => Promise<BridgeResponse>;
  handleWaitForLoadState: (request: BridgeRequest) => Promise<BridgeResponse>;
  handleCdpRequest: (request: BridgeRequest) => Promise<BridgeResponse>;
} {
  const harAutoInlineConstant = Reflect.get(protocolConstants, 'HAR_AUTO_INLINE_BYTES');
  const HAR_AUTO_INLINE_BYTES_FALLBACK = 262_144;
  const harAutoInlineBytes =
    typeof harAutoInlineConstant === 'number' && Number.isFinite(harAutoInlineConstant)
      ? harAutoInlineConstant
      : HAR_AUTO_INLINE_BYTES_FALLBACK;
  const harMaxInlineResponseBytes = MAX_NATIVE_MESSAGE_BYTES - 4_096;
  /** Resolve the tab a request should operate on. Requests may explicitly target
one tab via `tab_id`. Otherwise each agent session stays on its working tab
(the tab it last resolved to) even after the user activates another tab, and
only an unbound or idle-expired session follows the active tab. */
  async function resolveRequestTarget(
    request: BridgeRequest,
    options: {
      requireScriptable?: boolean;
      peek?: boolean;
      allowPendingUrl?: boolean;
      /** Receives the routing decision, including for a peek. */
      onRouted?: (routing: TabRouting) => void;
    } = {}
  ): Promise<ResolvedTabTarget> {
    const requireScriptable = options.requireScriptable !== false;
    const routingOptions = { requireScriptable, allowPendingUrl: options.allowPendingUrl };
    const peek = options.peek === true;
    if (!state.enabledWindow) {
      throw new BridgeError(
        ERROR_CODES.ACCESS_DENIED,
        'No window is currently enabled for bridge access',
        { reason: ACCESS_DENIED_REASON_WINDOW_OFF }
      );
    }

    const grant = { ...state.enabledWindow };
    const assertGrant = captureWindowGrant(state);
    const assertActive = requestLifetimes.guard(request.id, request.meta?.deadline_ms);
    const assertAccess = () => {
      assertActive();
      assertGrant();
    };
    const enabledWindowId = grant.windowId;
    const agentTabs = dependencies.agentTabs ?? null;
    const session = normalizeAgentSession(request.meta?.agent_session);
    const hasExplicitTab = typeof request.tab_id === 'number' && Number.isFinite(request.tab_id);

    // These reads are independent browser round trips. Issue them together,
    // then apply the checks in their original order.
    const settle = <T>(promise: Promise<T>) =>
      promise.then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error })
      );
    const windowRead = settle(chromeObj.windows.get(grant.windowId));
    const explicitRead = hasExplicitTab
      ? settle(chromeObj.tabs.get(request.tab_id as number))
      : null;
    const activeRead = settle(chromeObj.tabs.query({ active: true, windowId: enabledWindowId }));

    if (!(await windowRead).ok) {
      assertAccess();
      const cleared = await dependencies.clearEnabledWindowIfGone();
      if (cleared) {
        throw new BridgeError(ERROR_CODES.ACCESS_DENIED, 'Enabled window no longer exists', {
          reason: ACCESS_DENIED_REASON_WINDOW_GONE,
        });
      }
    }
    assertAccess();

    let explicitTab: chrome.tabs.Tab | null = null;
    if (explicitRead) {
      const read = await explicitRead;
      if (!read.ok) throw read.error;
      explicitTab = read.value;
      assertAccess();
    }
    const active = await activeRead;
    if (!active.ok) throw active.error;
    const [activeTab] = active.value;
    assertAccess();
    const activeTabId = typeof activeTab?.id === 'number' ? activeTab.id : null;

    const finish = async (
      resolved: ResolvedTabTarget,
      via: TabRoutingVia
    ): Promise<ResolvedTabTarget> => {
      assertAccess();
      if (!isGrantedTab(state, resolved.tabId, resolved.windowId)) {
        throw new BridgeError(ERROR_CODES.ACCESS_DENIED, 'Access is not enabled for this tab.', {
          reason: 'tab_outside_access_scope',
          tabId: resolved.tabId,
          grantedTabId: grant.tabId ?? null,
          dispatched: false,
        });
      }
      const routing = { tabId: resolved.tabId, via, activeTabId };
      if (!peek) {
        if (agentTabs) await agentTabs.bind(session, resolved.tabId, resolved.windowId);
        assertAccess();
        dependencies.onRequestRouted?.(request.id, routing);
      }
      options.onRouted?.(routing);
      return resolved;
    };

    if (hasExplicitTab || !agentTabs) {
      const initialTab =
        !hasExplicitTab && grant.tabId !== undefined
          ? await chromeObj.tabs.get(grant.tabId)
          : activeTab;
      const tab = selectRequestTabCandidate(request.tab_id, explicitTab, initialTab ?? null);
      return finish(
        resolveWindowScopedTab(tab, enabledWindowId, routingOptions),
        hasExplicitTab ? 'explicit' : 'active'
      );
    }

    const lease = await agentTabs.get(session);
    assertAccess();
    if (lease && lease.windowId === enabledWindowId) {
      if (!lease.closed) {
        let leaseTab: chrome.tabs.Tab | null = null;
        try {
          leaseTab = await chromeObj.tabs.get(lease.tabId);
        } catch {
          leaseTab = null;
        }
        assertAccess();
        if (leaseTab && leaseTab.windowId === enabledWindowId) {
          return finish(
            resolveWindowScopedTab(leaseTab, enabledWindowId, routingOptions),
            lease.tabId === activeTabId ? 'active' : 'working'
          );
        }
        if (!peek) await agentTabs.markClosed(session);
      }
      throw new BridgeError(
        ERROR_CODES.TAB_MISMATCH,
        `Working tab ${lease.tabId} was closed or moved out of the enabled window. Browser Bridge will not silently switch to the user's active tab${activeTabId !== null ? ` (${activeTabId})` : ''}; pass tabId to choose a tab, or call tabs.create.`,
        { reason: 'working_tab_closed', workingTabId: lease.tabId, activeTabId }
      );
    }

    const initialTab =
      grant.tabId !== undefined ? await chromeObj.tabs.get(grant.tabId) : activeTab;
    return finish(resolveWindowScopedTab(initialTab, enabledWindowId, routingOptions), 'active');
  }

  /** Wait for a tab to reach the `complete` status after a navigation-like action. */
  async function waitForTabComplete(
    tabId: number,
    timeoutMs: number,
    options: { armingMs?: number } = {}
  ): Promise<chrome.tabs.Tab> {
    return new Promise((resolve, reject) => {
      let finished = false;
      let armingId: ReturnType<typeof setTimeout> | undefined;
      const timeoutId = setTimeout(() => {
        cleanup();
        reject(
          new BridgeError(
            ERROR_CODES.TIMEOUT,
            `Timed out waiting for tab ${tabId} to finish loading after ${timeoutMs}ms.`
          )
        );
      }, timeoutMs);

      function cleanup(): void {
        if (finished) {
          return;
        }
        finished = true;
        clearTimeout(timeoutId);
        clearTimeout(armingId);
        chromeObj.tabs.onUpdated.removeListener(onUpdated);
        chromeObj.tabs.onRemoved.removeListener(onRemoved);
      }

      function onUpdated(
        updatedTabId: number,
        changeInfo: TabChangeInfo,
        tab: chrome.tabs.Tab
      ): void {
        if (updatedTabId !== tabId) return;
        // A navigation started inside the arming window: wait for its load.
        if (changeInfo.status === 'loading') clearTimeout(armingId);
        if (changeInfo.status !== 'complete') return;
        cleanup();
        resolve(tab);
      }

      function onRemoved(removedTabId: number): void {
        if (removedTabId !== tabId) {
          return;
        }
        cleanup();
        reject(new BridgeError(ERROR_CODES.TAB_MISMATCH, 'Tab was closed while waiting for load'));
      }

      chromeObj.tabs.onUpdated.addListener(onUpdated);
      chromeObj.tabs.onRemoved.addListener(onRemoved);

      void chromeObj.tabs.get(tabId).then(
        (tab) => {
          if (finished || tab.status !== 'complete') {
            return;
          }
          const armingMs = options.armingMs ?? 0;
          if (armingMs <= 0) {
            cleanup();
            resolve(tab);
            return;
          }
          // Right after a click the old document is still complete and its
          // navigation may not have started. Give it a moment to begin.
          armingId = setTimeout(() => {
            if (finished) return;
            cleanup();
            resolve(tab);
          }, armingMs);
        },
        (error) => {
          if (finished) {
            return;
          }
          cleanup();
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      );
    });
  }

  /** Install a console interceptor on the page and retrieve buffered messages.
Uses chrome.scripting.executeScript in the MAIN world. */
  async function handlePageGetConsole(request: BridgeRequest): Promise<BridgeResponse> {
    const target = await resolveRequestTarget(request);
    const params = normalizeConsoleParams(request.params);

    await dependencies.primeTabConsoleCapture(target.tabId);
    const capture = await dependencies.readConsoleBuffer(target.tabId, params.clear);
    const { entries, dropped } = capture;
    const filtered =
      params.level === 'all'
        ? entries
        : entries.filter((entry) => matchesConsoleLevel(params.level, entry.level));
    let limited = filtered.slice(-params.limit);
    if (params.resolveSources && dependencies.resolveConsoleSources) {
      // Resolve only the entries being returned, so the work stays bounded
      // by limit. A failed resolution must not fail the console read.
      try {
        limited = await dependencies.resolveConsoleSources(target.tabId, limited);
      } catch {
        const markUnavailable = (frame: ConsoleStackFrame): ConsoleStackFrame => ({
          ...frame,
          sourceUnavailable: 'resolution_failed',
        });
        limited = limited.map((entry) => ({
          ...entry,
          ...(entry.stack && { stack: entry.stack.map(markUnavailable) }),
          ...(entry.exceptionLocation && {
            exceptionLocation: markUnavailable(entry.exceptionLocation),
          }),
        }));
      }
    }

    return createSuccess(
      request.id,
      {
        entries: limited,
        count: limited.length,
        total: entries.length,
        dropped,
        provenance: capture.provenance ?? 'page_main_world',
        integrity: capture.integrity ?? 'untrusted',
      },
      { method: request.method }
    );
  }

  /** Read detailed state from the content script when possible, while retaining
a tabs-backed fallback for restricted or temporarily unscriptable pages.
Dialog state never includes message or prompt text. */
  async function handlePageGetState(request: BridgeRequest): Promise<BridgeResponse> {
    const target = await resolveRequestTarget(request, { requireScriptable: false });
    const dialog = dependencies.getDialogStatus(target.tabId);
    try {
      const result = await dependencies.sendTabMessage(
        target.tabId,
        {
          type: 'bridge.execute',
          requestId: request.id,
          deadlineMs: request.meta?.deadline_ms,
          method: request.method,
          params: {},
        },
        dependencies.contentScriptTimeoutMs
      );
      const pageState =
        result && typeof result === 'object' ? (result as Record<string, unknown>) : {};
      if (pageState.error) throw new Error(String(pageState.error));
      return createSuccess(request.id, { ...pageState, dialog }, { method: request.method });
    } catch {
      // Restricted pages, document replacement, and modal dialogs can all make
      // the content script unavailable. Tab metadata remains safe and useful.
      const tab = await chromeObj.tabs.get(target.tabId);
      return createSuccess(
        request.id,
        {
          url: tab.url ?? target.url,
          origin: getUrlOrigin(tab.url ?? target.url),
          title: tab.title ?? target.title,
          readyState: tab.status === 'complete' ? 'complete' : 'loading',
          contentAvailable: false,
          dialog,
        },
        { method: request.method, background_fallback: true }
      );
    }
  }

  /** Inspect or explicitly handle a dialog observed through Page domain events.
Mutating actions disable detached-session replay. */
  async function handlePageDialog(request: BridgeRequest): Promise<BridgeResponse> {
    const target = await resolveRequestTarget(request, { requireScriptable: false });
    const params = normalizeHandleDialogParams(request.params);
    return dependencies.runForDialog(
      target.tabId,
      async (debugTarget) => {
        const dialog = await dependencies.waitForDialog(target.tabId);
        if (!dialog) {
          throw new BridgeError(
            ERROR_CODES.DIALOG_NOT_OPEN,
            'No observable JavaScript dialog is open in the target tab.'
          );
        }
        if (params.action === 'inspect') {
          return createSuccess(
            request.id,
            {
              open: true,
              dialogId: dialog.dialogId,
              type: dialog.type,
              message: dialog.message,
              defaultPrompt: dialog.defaultPrompt,
              messageTruncated: dialog.messageTruncated,
              defaultPromptTruncated: dialog.defaultPromptTruncated,
              openedAt: dialog.openedAt,
            },
            { method: request.method, debugger_backed: true }
          );
        }
        const preDispatch = dependencies.getDialogObservation(target.tabId);
        const currentDialog = preDispatch.dialog;
        if (!currentDialog) {
          throw new BridgeError(
            ERROR_CODES.DIALOG_NOT_OPEN,
            'No observable JavaScript dialog is open in the target tab.'
          );
        }
        if (
          params.expectedDialogId !== null &&
          currentDialog.dialogId !== params.expectedDialogId
        ) {
          throw new BridgeError(
            ERROR_CODES.DIALOG_ACTION_CONFLICT,
            'The current dialog no longer matches the optional pre-dispatch observation check.',
            { phase: 'before_dispatch', commandDispatched: false }
          );
        }

        const commandParams: Record<string, unknown> = { accept: params.action === 'accept' };
        if (params.action === 'accept' && params.promptText !== null) {
          commandParams.promptText = params.promptText;
        }
        try {
          await dependencies.sendCommand(debugTarget, 'Page.handleJavaScriptDialog', commandParams);
        } catch (error) {
          await drainDialogEvents();
          const afterFailure = dependencies.getDialogObservation(target.tabId);
          if (dialogObservationChanged(preDispatch, currentDialog.dialogId, afterFailure)) {
            throw createDialogActionConflict();
          }
          const message = error instanceof Error ? error.message : String(error);
          if (/no (?:javascript )?dialog|no dialog is showing/i.test(message)) {
            dependencies.clearDialog(target.tabId, currentDialog.dialogId);
            throw new BridgeError(
              ERROR_CODES.DIALOG_NOT_OPEN,
              'No observable JavaScript dialog is open in the target tab.'
            );
          }
          throw error;
        }
        await drainDialogEvents();
        const afterDispatch = dependencies.getDialogObservation(target.tabId);
        if (dialogObservationChanged(preDispatch, currentDialog.dialogId, afterDispatch)) {
          throw createDialogActionConflict();
        }
        dependencies.clearDialog(target.tabId, currentDialog.dialogId);
        return createSuccess(
          request.id,
          {
            commandDispatched: true,
            action: params.action,
            type: currentDialog.type,
            dialogId: currentDialog.dialogId,
            expectedDialogIdChecked: params.expectedDialogId !== null,
            atomicDialogBinding: false,
            replacementObserved: false,
          },
          { method: request.method, debugger_backed: true }
        );
      },
      { retryDetached: params.action === 'inspect' }
    );
  }

  /** Whether a whole-page AX read should walk the tree incrementally. A full
fetch is one round trip and fastest on ordinary pages, but Chrome serializes
every node, which costs seconds on pages with tens of thousands of elements. */
  async function isLargeDocument(debugTarget: chrome.debugger.Debuggee): Promise<boolean> {
    try {
      const evaluated = (await dependencies.sendCommand(debugTarget, 'Runtime.evaluate', {
        expression: 'document.getElementsByTagName("*").length',
        returnByValue: true,
        silent: true,
      })) as { result?: { value?: unknown } };
      const count = Number(evaluated?.result?.value);
      return Number.isFinite(count) && count > BOUNDED_AX_ELEMENT_THRESHOLD;
    } catch {
      return false;
    }
  }

  /** Return a full or selector-scoped accessibility tree for the target tab via
CDP. Returns a pruned, token-efficient tree with roles, names,
descriptions, and interactive states. */
  async function handleAccessibilityTree(request: BridgeRequest): Promise<BridgeResponse> {
    const target = await resolveRequestTarget(request);
    const params = normalizeAccessibilityTreeParams(request.params);
    return dependencies.runWithDebugger(
      target.tabId,
      async (debugTarget) => {
        await dependencies.sendCommand(debugTarget, 'Accessibility.enable', {});
        try {
          let result;
          let bounded: Awaited<ReturnType<typeof fetchBoundedAXNodes>> | null = null;
          if (params.selector) {
            const documentResult = (await dependencies.sendCommand(debugTarget, 'DOM.getDocument', {
              depth: 0,
              pierce: false,
            })) as { root?: { nodeId?: number } };
            const rootNodeId = Number(documentResult.root?.nodeId);
            if (!Number.isFinite(rootNodeId) || rootNodeId <= 0) {
              throw new BridgeError(
                ERROR_CODES.INTERNAL_ERROR,
                'CDP did not return a DOM root node.'
              );
            }
            let queryResult;
            try {
              queryResult = (await dependencies.sendCommand(debugTarget, 'DOM.querySelectorAll', {
                nodeId: rootNodeId,
                selector: params.selector,
              })) as { nodeIds?: number[] };
            } catch (error) {
              throw new BridgeError(
                ERROR_CODES.INVALID_REQUEST,
                'Accessibility tree selector is invalid.',
                {
                  selector: params.selector,
                  reason:
                    error instanceof Error
                      ? error.message.slice(0, 300)
                      : String(error).slice(0, 300),
                }
              );
            }
            const nodeIds = Array.isArray(queryResult.nodeIds) ? queryResult.nodeIds : [];
            if (nodeIds.length === 0) {
              throw new BridgeError(
                ERROR_CODES.ELEMENT_NOT_FOUND,
                'Accessibility tree selector did not match an element.',
                { selector: params.selector, candidateCount: 0 }
              );
            }
            if (nodeIds.length > 1) {
              throw new BridgeError(
                ERROR_CODES.ELEMENT_AMBIGUOUS,
                'Accessibility tree selector matched multiple elements.',
                { selector: params.selector, candidateCount: nodeIds.length }
              );
            }
            const described = (await dependencies.sendCommand(debugTarget, 'DOM.describeNode', {
              nodeId: nodeIds[0],
              depth: 0,
            })) as { node?: { backendNodeId?: number } };
            const backendNodeId = Number(described.node?.backendNodeId);
            if (!Number.isFinite(backendNodeId) || backendNodeId <= 0) {
              throw new BridgeError(
                ERROR_CODES.INTERNAL_ERROR,
                'CDP did not resolve the accessibility target backend node.'
              );
            }
            const partialResult = await dependencies.sendCommand(
              debugTarget,
              'Accessibility.getPartialAXTree',
              { backendNodeId, fetchRelatives: true }
            );
            const partial = partialResult as { nodes?: Array<Record<string, unknown>> };
            const expandedNodes = await expandAccessibilitySubtree(
              debugTarget,
              dependencies.sendCommand,
              partial.nodes ?? [],
              backendNodeId,
              params.maxDepth
            );
            result = {
              nodes: scopeAccessibilityNodes(expandedNodes, backendNodeId, params.maxDepth),
            };
          } else if (await isLargeDocument(debugTarget)) {
            bounded = await fetchBoundedAXNodes(
              (method, commandParams) =>
                dependencies.sendCommand(debugTarget, method, commandParams),
              params
            );
            result = { nodes: bounded.nodes };
          } else {
            result = await dependencies.sendCommand(debugTarget, 'Accessibility.getFullAXTree', {
              depth: params.maxDepth,
            });
          }
          const cdpResult = result as { nodes?: Array<Record<string, unknown>> };
          const rawNodes = cdpResult.nodes || [];
          const tree = buildAccessibilityTree(rawNodes, params);
          const timeLimited = bounded?.stopReason === 'timeBudget';
          const nodeLimited = tree.truncated || bounded?.stopReason === 'maxNodes';
          const depthHint =
            params.maxDepth < 20
              ? 'retry with a larger maxDepth to inspect potentially omitted descendants'
              : 'narrow the selector to inspect potentially omitted descendants';
          const depthLimited = bounded ? bounded.depthLimited : tree.missingChildCount > 0;
          const truncated = timeLimited || nodeLimited || depthLimited;
          const continuationHint = timeLimited
            ? 'The AX traversal exhausted its time budget; total counts only the nodes read. Narrow the selector or use source "dom".'
            : nodeLimited
              ? bounded && !bounded.complete
                ? `The AX result reached maxNodes ${params.maxNodes}; this large page was read incrementally, so total counts only the nodes read. Retry with a larger maxNodes, a selector, or source "dom".`
                : `The AX result reached maxNodes ${params.maxNodes}; retry with a larger maxNodes or ${depthHint}.`
              : depthLimited
                ? `The AX source was depth-limited to ${params.maxDepth}; ${depthHint}.`
                : null;
          return createSuccess(
            request.id,
            {
              ...(params.format === 'outline'
                ? {
                    format: 'outline',
                    outline: formatAccessibilityOutline(tree.nodes, tree.rootIds),
                  }
                : { nodes: tree.nodes, rootIds: tree.rootIds }),
              count: tree.nodes.length,
              total: tree.filteredCount,
              rawTotal: tree.rawCount,
              source: 'cdp-accessibility',
              compact: params.compact,
              interactiveOnly: params.interactiveOnly,
              truncated,
              truncation: {
                reason: timeLimited
                  ? 'timeBudget'
                  : nodeLimited
                    ? 'maxNodes'
                    : depthLimited
                      ? 'maxDepth'
                      : null,
                reasons: [
                  ...(timeLimited ? ['timeBudget'] : []),
                  ...(nodeLimited ? ['maxNodes'] : []),
                  ...(depthLimited ? ['maxDepth'] : []),
                ],
                maxNodes: params.maxNodes,
                maxDepth: params.maxDepth,
                omitted: tree.omitted,
                missingChildCount: tree.missingChildCount,
                partialTopology: truncated,
              },
              continuationHint,
            },
            {
              method: request.method,
              debugger_backed: true,
              result_truncated: truncated,
              continuation_hint: continuationHint,
            }
          );
        } finally {
          await dependencies.sendCommand(debugTarget, 'Accessibility.disable', {}).catch(() => {});
        }
      },
      { retryDetached: true, releaseAfterRun: true }
    );
  }

  /** Install a network interceptor and retrieve buffered request/response entries
via chrome.scripting.executeScript in the MAIN world, capturing fetch/XHR. */
  async function handleGetNetwork(request: BridgeRequest): Promise<BridgeResponse> {
    const target = await resolveRequestTarget(request);
    const params = normalizeNetworkParams(request.params);

    if (params.source === 'fetch-xhr') {
      await dependencies.ensureNetworkInterceptor(target.tabId);
    }
    const captureResult =
      params.source === 'fetch-xhr'
        ? await dependencies.readNetworkBuffer(target.tabId, params.clear)
        : params.capture === 'start'
          ? await dependencies.startCdpNetworkCapture(target.tabId, params.bodies)
          : params.capture === 'clear'
            ? await dependencies.clearCdpNetworkCapture(target.tabId)
            : params.capture === 'stop'
              ? await dependencies.stopCdpNetworkCapture(target.tabId)
              : await dependencies.readCdpNetworkCapture(target.tabId, params.clear);
    const capture = captureResult as {
      entries?: Array<{ url: string } & Record<string, unknown>>;
      dropped?: number;
      abandoned?: number;
      armed?: boolean;
      armedDuringCapture?: boolean;
      ownershipHeld?: boolean;
      captureState?: string;
      startedAt?: number | null;
      inflight?: number;
      bodyCapture?: import('../../../protocol/src/types.js').NormalizedNetworkBodyCaptureParams;
      provenance?: 'page_main_world';
      integrity?: 'untrusted';
    };
    const entries = capture.entries ?? [];
    const dropped = capture.dropped ?? 0;
    const urlPattern = typeof params.urlPattern === 'string' ? params.urlPattern : null;
    const filtered = urlPattern
      ? entries.filter((entry) => entry.url.includes(urlPattern))
      : entries;
    const limited = filtered.slice(-params.limit);

    return createSuccess(
      request.id,
      {
        entries: limited,
        count: limited.length,
        total: entries.length,
        filteredTotal: filtered.length,
        dropped,
        abandoned: capture.abandoned ?? 0,
        source: params.source,
        capture: params.source === 'cdp' ? params.capture : null,
        armed: params.source === 'cdp' ? capture.armed === true : true,
        armedDuringCapture: params.source === 'cdp' ? capture.armedDuringCapture === true : true,
        captureState:
          params.source === 'cdp' ? (capture.captureState ?? 'stopped') : 'instrumented',
        startedAt: params.source === 'cdp' ? (capture.startedAt ?? null) : null,
        inflight: params.source === 'cdp' ? (capture.inflight ?? 0) : 0,
        ownershipHeld: params.source === 'cdp' ? capture.ownershipHeld === true : false,
        ...(params.source === 'cdp' && capture.bodyCapture
          ? { bodyCapture: capture.bodyCapture }
          : {}),
        provenance:
          params.source === 'fetch-xhr'
            ? (capture.provenance ?? 'page_main_world')
            : 'chrome_devtools_protocol',
        integrity:
          params.source === 'fetch-xhr' ? (capture.integrity ?? 'untrusted') : 'browser_observed',
        truncated: filtered.length > limited.length,
        truncation: {
          reason: filtered.length > limited.length ? 'limit' : null,
          limit: params.limit,
          omitted: Math.max(0, filtered.length - limited.length),
        },
      },
      {
        method: request.method,
        debugger_backed:
          params.source === 'cdp' &&
          (capture.armed === true || capture.armedDuringCapture === true),
      }
    );
  }

  /** Export metadata-only evidence from an explicitly armed CDP capture. Export
is a read: it never changes debugger ownership or Network domain state. */
  async function handleExportHar(request: BridgeRequest): Promise<BridgeResponse> {
    const target = await resolveRequestTarget(request, { requireScriptable: false });
    const params =
      request.params as import('../../../protocol/src/types.js').NormalizedHarExportParams;
    const capture = (await dependencies.readCdpHarEvidence(target.tabId)) as {
      entries?: HarEvidenceEntry[];
      dropped?: number;
      abandoned?: number;
      armed?: boolean;
      captureState?: string;
      startedAt?: number | null;
      inflight?: number;
    };
    if (capture.armed !== true) {
      throw new BridgeError(
        ERROR_CODES.INVALID_REQUEST,
        'HAR export requires an armed explicit CDP network capture.',
        {
          guidance:
            'Start CDP capture, reproduce the network activity, export the HAR, then stop capture.',
          steps: ['start', 'reproduce', 'export', 'stop'],
        }
      );
    }

    const evidence = capture.entries ?? [];
    const buildOptions = {
      limit: params.limit,
      urlPattern: params.urlPattern,
      creatorVersion: chromeObj.runtime.getManifest().version,
    };
    const artifactBuild = buildHar(evidence, {
      ...buildOptions,
      maxBytes: MAX_ARTIFACT_BYTES,
    });
    if (!artifactBuild.fits) {
      throw createHarTooLargeError(artifactBuild.byteLength, MAX_ARTIFACT_BYTES);
    }
    const useArtifact =
      params.delivery === 'artifact' ||
      (params.delivery === 'auto' && artifactBuild.byteLength > harAutoInlineBytes);
    if (useArtifact) {
      const artifact = await dependencies.storeHarArtifact(request.id, artifactBuild.bytes);
      return createSuccess(
        request.id,
        createHarResult(artifactBuild, capture, 'artifact', artifact),
        { method: request.method, debugger_backed: true }
      );
    }

    const requestedBudget = request.meta?.token_budget;
    const responseLimit =
      typeof requestedBudget === 'number' && Number.isFinite(requestedBudget) && requestedBudget > 0
        ? Math.min(harMaxInlineResponseBytes, Math.max(128, Math.floor(requestedBudget * 4)))
        : harMaxInlineResponseBytes;
    let inlineBuild = buildHar(evidence, { ...buildOptions, maxBytes: responseLimit });
    let inlineResult = createHarResult(inlineBuild, capture, 'inline');
    let resultBytes = estimateJsonPayloadCost(inlineResult).bytes;
    while (resultBytes > responseLimit && inlineBuild.count > 0) {
      const overflow = resultBytes - responseLimit;
      inlineBuild = buildHar(evidence, {
        ...buildOptions,
        maxBytes: Math.max(0, inlineBuild.byteLength - overflow - 1),
      });
      inlineResult = createHarResult(inlineBuild, capture, 'inline');
      resultBytes = estimateJsonPayloadCost(inlineResult).bytes;
    }
    if (!inlineBuild.fits || resultBytes > responseLimit) {
      throw createHarTooLargeError(resultBytes, responseLimit);
    }
    return createSuccess(request.id, inlineResult, {
      method: request.method,
      debugger_backed: true,
    });
  }

  /** Resize the browser viewport via CDP Emulation.setDeviceMetricsOverride
or reset to natural size when width/height are 0. */
  async function handleViewportResize(request: BridgeRequest): Promise<BridgeResponse> {
    const assertActive = requestLifetimes.guard(request.id);
    const target = await resolveRequestTarget(request);
    const params = normalizeViewportResizeParams(request.params);
    return dependencies.runWithDebugger(target.tabId, async (debugTarget) => {
      assertActive();
      if (params.reset || (params.width === 0 && params.height === 0)) {
        await dependencies.sendCommand(debugTarget, 'Emulation.clearDeviceMetricsOverride', {});
      } else {
        await dependencies.sendCommand(debugTarget, 'Emulation.setDeviceMetricsOverride', {
          width: params.width,
          height: params.height,
          deviceScaleFactor: params.deviceScaleFactor,
          mobile: params.width < 768,
          // Emulate layout metrics without resizing the underlying render
          // widget. Otherwise desktop -> mobile -> reset can leave Chrome at
          // the previous desktop override instead of the natural tab size.
          dontSetVisibleSize: true,
        });
      }
      return createSuccess(
        request.id,
        {
          resized: true,
          width: params.width,
          height: params.height,
          deviceScaleFactor: params.deviceScaleFactor,
          reset: params.reset,
        },
        { method: request.method }
      );
    });
  }

  /** Return a raw point sample of Chrome-maintained CDP performance counters. */
  async function handlePerformanceMetrics(request: BridgeRequest): Promise<BridgeResponse> {
    const target = await resolveRequestTarget(request);
    return dependencies.runWithDebugger(
      target.tabId,
      async (debugTarget) => {
        await dependencies.sendCommand(debugTarget, 'Performance.enable', {
          timeDomain: 'timeTicks',
        });
        try {
          const result = await dependencies.sendCommand(debugTarget, 'Performance.getMetrics', {});
          const cdpResult = result as { metrics?: CdpPerformanceMetric[] };
          const metrics = (cdpResult.metrics || []).reduce(
            (acc, metric) => {
              acc[metric.name] = metric.value;
              return acc;
            },
            {} as Record<string, number>
          );

          const performanceResult: import('../../../protocol/src/types.js').PerformanceMetricsResult =
            {
              metrics,
              measurement: {
                source: 'cdp.Performance.getMetrics',
                kind: 'raw_cdp_counters',
                sampledAt: new Date().toISOString(),
                timeDomain: 'timeTicks',
                observation: 'browser_maintained_point_sample',
                webVitals: 'not_measured',
              },
            };
          return createSuccess(request.id, performanceResult, { method: request.method });
        } finally {
          await dependencies.sendCommand(debugTarget, 'Performance.disable', {}).catch(() => {});
        }
      },
      { retryDetached: true, releaseAfterRun: true }
    );
  }

  /** Wait for the tab to reach the 'complete' load state. */
  async function handleWaitForLoadState(request: BridgeRequest): Promise<BridgeResponse> {
    const target = await resolveRequestTarget(request, { allowPendingUrl: true });
    const params = normalizeWaitForLoadStateParams(request.params);
    if (params.url && params.urlMatch) {
      const matched = await dependencies.waitForUrl(target.tabId, target.windowId, params);
      return createSuccess(
        request.id,
        {
          ...summarizeTabResult(matched.tab, request.method),
          finalUrl: matched.tab.url ?? '',
          urlMatch: params.urlMatch,
          elapsedMs: matched.elapsedMs,
          observedNavigationKind: matched.observedNavigationKind,
        },
        { method: request.method }
      );
    }
    const tab = params.waitForLoad
      ? await waitForTabComplete(target.tabId, params.timeoutMs, {
          armingMs: Math.min(LOAD_WAIT_ARMING_MS, params.timeoutMs),
        })
      : await chromeObj.tabs.get(target.tabId);
    return createSuccess(request.id, summarizeTabResult(tab, request.method), {
      method: request.method,
    });
  }

  /** Execute a restricted Chrome DevTools Protocol request against the enabled
tab. */
  async function handleCdpRequest(request: BridgeRequest): Promise<BridgeResponse> {
    const assertActive = requestLifetimes.guard(request.id);
    if (
      request.method === 'cdp.get_box_model' ||
      request.method === 'cdp.get_computed_styles_for_node'
    ) {
      const nodeId = request.params?.nodeId;
      if (typeof nodeId !== 'number' || !Number.isFinite(nodeId)) {
        return createFailure(
          request.id,
          ERROR_CODES.INVALID_REQUEST,
          'nodeId must be a finite number.',
          null,
          { method: request.method }
        );
      }
    }

    const target = await resolveRequestTarget(request);
    const retryDetached = request.method !== 'cdp.dispatch_key_event';
    if (!retryDetached) {
      await assertNativeKeyboardTargetActive(target.tabId, (tabId) => chromeObj.tabs.get(tabId));
    }
    return dependencies.runWithDebugger(
      target.tabId,
      async (debugTarget) => {
        if (request.method === 'cdp.dispatch_key_event') {
          const events = createCdpKeyPressEventPair(request.params ?? {});
          for (const event of events) {
            // Once pressed, the physical release must survive tab changes or
            // cancellation. Never activate a tab or replay the press.
            if (event.type !== 'keyUp') {
              assertActive();
              await assertNativeKeyboardTargetActive(target.tabId, (tabId) =>
                chromeObj.tabs.get(tabId)
              );
              assertActive();
            }
            await dependencies.sendCommand(debugTarget, 'Input.dispatchKeyEvent', event);
          }
          return createSuccess(
            request.id,
            {
              method: 'Input.dispatchKeyEvent',
              pressed: true,
              key: events[0]?.key ?? '',
              code: events[0]?.code ?? '',
              dispatched: events.map((event) => event.type),
            },
            { method: request.method }
          );
        }

        let command;

        let params: Record<string, unknown> = {};
        if (request.method === 'cdp.get_document') {
          command = 'DOM.getDocument';
          params = { depth: 2, pierce: false };
        } else if (request.method === 'cdp.get_dom_snapshot') {
          command = 'DOMSnapshot.captureSnapshot';
          params = { computedStyles: request.params?.computedStyles ?? [] };
        } else if (request.method === 'cdp.get_box_model') {
          const nodeId = request.params?.nodeId;
          if (typeof nodeId !== 'number' || !Number.isFinite(nodeId)) {
            return createFailure(
              request.id,
              ERROR_CODES.INVALID_REQUEST,
              'nodeId must be a finite number.',
              null,
              { method: request.method }
            );
          }
          command = 'DOM.getBoxModel';
          params = { nodeId };
        } else {
          const nodeId = request.params?.nodeId;
          if (typeof nodeId !== 'number' || !Number.isFinite(nodeId)) {
            return createFailure(
              request.id,
              ERROR_CODES.INVALID_REQUEST,
              'nodeId must be a finite number.',
              null,
              { method: request.method }
            );
          }
          command = 'CSS.getComputedStyleForNode';
          params = { nodeId };
        }

        const result = await dependencies.sendCommand(debugTarget, command, params);
        return createSuccess(request.id, result, { method: request.method });
      },
      retryDetached ? { retryDetached: true } : undefined
    );
  }

  return {
    resolveRequestTarget,
    waitForTabComplete,
    handlePageGetConsole,
    handlePageGetState,
    handlePageDialog,
    handleAccessibilityTree,
    handleGetNetwork,
    handleExportHar,
    handleViewportResize,
    handlePerformanceMetrics,
    handleWaitForLoadState,
    handleCdpRequest,
  };
}

/** Give debugger event delivery one task turn to preserve ordering around the
command response before deciding whether a replacement was observed. */
function drainDialogEvents(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function dialogObservationChanged(
  before: { eventSequence: number; lastOpenedDialogId: string | null },
  dispatchedDialogId: string,
  after: { eventSequence: number; lastOpenedDialogId: string | null }
): boolean {
  return (
    after.eventSequence < before.eventSequence ||
    (after.lastOpenedDialogId !== null && after.lastOpenedDialogId !== dispatchedDialogId)
  );
}

function createDialogActionConflict(): BridgeError {
  return new BridgeError(
    ERROR_CODES.DIALOG_ACTION_CONFLICT,
    'A replacement dialog was observed during CDP dispatch, so the action outcome is uncertain.',
    { phase: 'during_dispatch', commandDispatched: true, actionOutcome: 'uncertain' }
  );
}

function getUrlOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

function createHarResult(
  build: ReturnType<typeof buildHar>,
  capture: {
    dropped?: number;
    abandoned?: number;
    captureState?: string;
    startedAt?: number | null;
    inflight?: number;
  },
  delivery: 'inline' | 'artifact',
  artifact?: import('../../../protocol/src/types.js').ArtifactDescriptor<'har'>
) {
  const omitted = build.omittedByLimit + build.omittedBySize;
  const base = {
    delivery,
    format: 'har' as 'har',
    harVersion: '1.2' as '1.2',
    mimeType: 'application/json',
    byteLength: build.byteLength,
    entryCount: build.count,
    totalEntries: build.filteredTotal,
    dropped: capture.dropped ?? 0,
    abandoned: capture.abandoned ?? 0,
    inflight: capture.inflight ?? 0,
    startedAt: capture.startedAt ?? null,
    captureState: capture.captureState ?? 'armed',
    truncated: build.truncated,
    truncation: {
      reason: build.omittedBySize > 0 ? 'inline_bytes' : build.omittedByLimit > 0 ? 'limit' : null,
      limit: build.limit,
      omitted,
      omittedByLimit: build.omittedByLimit,
      omittedBySize: build.omittedBySize,
    },
  };
  return delivery === 'inline' ? { ...base, har: build.har } : { ...base, artifact };
}

function createHarTooLargeError(byteLength: number, maxBytes: number) {
  return new BridgeError(
    ERROR_CODES.RESULT_TOO_LARGE,
    `HAR export is too large to return without truncating fields (${byteLength} bytes).`,
    {
      byteLength,
      maxBytes,
      guidance: 'Use a smaller limit or a narrower urlPattern.',
    }
  );
}
import { requestLifetimes } from './background-request-lifetime.js';
