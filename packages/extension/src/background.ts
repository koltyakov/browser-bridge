import {
  BridgeError,
  ARTIFACT_CHUNK_BYTES,
  ARTIFACT_TTL_MS,
  MAX_ARTIFACT_BYTES,
  ERROR_CODES,
  createFailure,
  createRuntimeContext,
  createSuccess,
  normalizeNetworkInterceptAddParams,
  normalizeAccessWaitForChangeParams,
  normalizeTabCloseParams,
  normalizeTabCreateParams,
  DEFAULT_AGENT_TAB_IDLE_TTL_MS,
  RecoveryTelemetryCollector,
} from '../../../protocol/src/index.js';
import { createIndexedDbRecordReader } from './background-indexeddb.js';
import {
  getErrorMessage,
  normalizeRuntimeErrorMessage,
  shouldLogAction,
} from './background-helpers.js';
import { isRestrictedAutomationUrl } from './background-routing.js';
import {
  captureWindowGrant,
  getAccessStatus,
  isGrantedTab,
  sameWindowGrant,
} from './background-access.js';
import { createAccessSettingsController } from './background-access-settings.js';
import {
  getAccessPolicyDenial,
  getAccessSettingsSnapshot,
  isNavigationAllowed,
} from './access-settings.js';
import {
  createNativeConnectionController,
  sendAccessUpdate as sendAccessUpdateNative,
  sendActivityUpdate as sendActivityUpdateNative,
} from './background-native.js';
import {
  createSetupController,
  getSetupActionErrorSummary,
  getSetupActionMethodLabel,
  getSetupActionStartSummary,
  getSetupActionSuccessSummary,
  getSetupActionTargetLabel,
  getSetupInstallKey,
  normalizeSetupInstallAction,
} from './background-setup.js';
import {
  broadcastUi as broadcastUiUi,
  emitUiState as emitUiStateUi,
  emitUiStateForPort as emitUiStateForPortUi,
  getRequestedAccessPopupPlacement as getRequestedAccessPopupPlacementUi,
  getUiSurfaceFromPortName as getUiSurfaceFromPortNameUi,
  handleUiMessage as handleUiMessageUi,
  openRequestedAccessUi as openRequestedAccessUiUi,
  openSidePanelForTab as openSidePanelForTabUi,
} from './background-ui.js';
import {
  isTabEnabled as isTabEnabledBadge,
  isAccessRequestedTab as isAccessRequestedTabBadge,
  refreshActionIndicators as refreshActionIndicatorsBadge,
  syncGlobalBadgeToActiveTab as syncGlobalBadgeToActiveTabBadge,
  updateActionIndicatorForTab as updateActionIndicatorForTabBadge,
} from './background-badge.js';
import { createRuntimeMessageListener } from './background-runtime.js';
import { notifyFrameWaits } from './background-frame-wait.js';
import { getVersionNegotiationPayload } from './background-versioning.js';
import { handleNavigationRequest as executeNavigationRequest } from './background-navigation.js';
import { handlePageEvaluate as executePageEvaluate } from './background-evaluate.js';
import { executeInputPerform } from './background-perform.js';
import { outlineSnapshots } from './background-outline-snapshots.js';
import { createMutationGate } from './background-mutation-gate.js';
import {
  handleCreateTab as executeCreateTab,
  handleListTabs as executeListTabs,
  tabLimitReached,
} from './background-tabs.js';
import { TabDebuggerCoordinator, probeOwnedDebuggerAttachment } from './debugger-coordinator.js';
import { NavigationWaitCoordinator } from './navigation-wait.js';
import {
  createExtensionState,
  setExtensionState,
  CONTENT_SCRIPT_TIMEOUT_MS,
  SIDEPANEL_PATH,
  DEBUGGER_IDLE_DETACH_MS,
  DEBUGGER_PROTOCOL_VERSION,
  ACCESS_DENIED_WINDOW_OFF,
  ACCESS_DENIED_TAB_CLOSE,
  KEEPALIVE_ALARM_NAME,
  NATIVE_SETUP_RETRY_ALARM,
  getActiveNativePort,
  isNumber,
  normalizeActionLogSource,
  normalizeActionLogEntry,
  isWindowEnabled,
  isAccessRequestedWindow,
  clearRequestedAccessWindow,
  clearRequestedAccessPopupWindow,
  toFailureResponse,
  isWindowAccessDeniedResponse,
  reportAsyncError,
  getStateForTest,
} from './background-state.js';
import {
  disableNetworkInterceptor,
  ensureNetworkInterceptor,
  readNetworkBuffer,
} from './background-network.js';
import { createFetchInterceptor } from './background-fetch-intercept.js';
import { createCdpNetworkCapture } from './background-cdp-network.js';
import {
  assertSensitiveDataReadsAllowed,
  createSensitiveReadController,
  decodeResponseBody,
  isGatedSensitiveRequest,
} from './background-sensitive-read.js';
import {
  createContentScriptBridge,
  isRestrictedScriptingError,
} from './background-content-script.js';
import { createWindowSessionController } from './background-window-session.js';
import { createWindowActionsController } from './background-window-actions.js';
import {
  readConsoleBuffer,
  disableConsoleInterceptor,
  forgetCapturingTab,
  getCapturingTabs,
  isRecoverableInstrumentationError,
  primeTabConsoleCapture,
} from './background-console.js';
import { createSourceResolver, readTabLoadedScripts } from './background-source-maps.js';
import { handleScreenshot } from './background-screenshots.js';
import { captureVisualBaseline, invalidateVisualBaselines } from './background-visual-baselines.js';
import {
  createTabCleanupController,
  createTabMoveCleanupController,
} from './background-tab-cleanup.js';
import { createActionLogController, enrichBridgeResponse } from './background-action-log.js';
import { createAccessRequestController } from './background-access-request.js';
import { createPageRequestController } from './background-page.js';
import { createBackgroundInputController, isNativeInputRelease } from './background-input.js';
import { discoverRuntimeCapabilities } from './background-capabilities.js';
import {
  getContentScriptTimeout,
  handleTabBoundRequest as executeTabBoundRequest,
  isTabBoundMethod,
} from './background-tab-bound.js';
import { createDomBaselineController } from './background-dom-baselines.js';
import { createDomBaselineRequestHandler } from './background-dom-baseline-requests.js';
import { createAgentTabLeaseStore, normalizeAgentSession } from './background-agent-tabs.js';
import { createFocusReturnTracker } from './background-focus-return.js';
import { createIdleTabSweeper, idleCloseLogEntry } from './background-idle-tabs.js';
import { createAgentTabGroupController } from './background-agent-groups.js';
import { createWebMcpController } from './background-webmcp.js';
import { createEmulationController } from './background-emulation.js';
import { DEVELOPMENT_AUTO_RELOAD, SOURCE_DIGEST } from './build-info.js';
import {
  createDevelopmentReloadController,
  DEVELOPMENT_RELOAD_ALARM,
} from './background-development.js';
import { createRecordingController } from './background-recording.js';
import { createDownloadController } from './background-downloads.js';
import { createJournalTransport } from './recording-journal.js';
import { pageRecorder } from './page-recorder.js';
import { createFileStaging } from './background-files.js';
import { cancelPageResources } from './background-resource.js';
import { settlesWithin } from './background-scripting.js';
import { createFileRequestHandler } from './background-file-requests.js';
import { createRecordingRequestHandler } from './background-recording-requests.js';
import { requestLifetimes } from './background-request-lifetime.js';
import { createExtensionUpdateController } from './background-extension-update.js';
import { createArtifactTransport } from './background-artifact-transport.js';

export type EnabledWindowState = import('./background-state.js').EnabledWindowState;
export type ResolvedTabTarget = import('./background-state.js').ResolvedTabTarget;
export type ActionLogEntry = import('./background-state.js').ActionLogEntry;
export type CurrentTabState = import('./background-state.js').CurrentTabState;
export type UiPortState = import('./background-state.js').UiPortState;
export type ExtensionState = import('./background-state.js').ExtensionState;
export type BridgeRequest = import('../../../protocol/src/types.js').BridgeRequest;
export type BridgeResponse = import('../../../protocol/src/types.js').BridgeResponse;
export type ErrorCode = import('../../../protocol/src/types.js').ErrorCode;
export type SetupStatus = import('../../../protocol/src/types.js').SetupStatus;

const chrome: typeof globalThis.chrome = globalThis.chrome;

const state: ExtensionState = createExtensionState();
setExtensionState(state);
const accessSettings = createAccessSettingsController(state, chrome, {
  onChanged() {
    sendAccessUpdate(Boolean(state.enabledWindow));
    void emitUiState().catch(reportAsyncError);
  },
});
const accessSettingsInitialization = accessSettings.restore().catch(reportAsyncError);
const domBaselines = createDomBaselineController();
const sourceResolver = createSourceResolver({
  fetch: (url, init) => fetch(url, init),
  readLoadedScripts: (tabId) => readTabLoadedScripts(tabId, chrome),
});
const stagedFiles = createFileStaging();
const loadedBuild = Object.freeze({
  sourceDigest: SOURCE_DIGEST,
  workerId: crypto.randomUUID(),
  startedAt: new Date().toISOString(),
});

const resourceFetches: Set<number> = new Set();

const dataRequestOwners: Map<string, string> = new Map();

const disconnectedDataRequests: Set<string> = new Set();

const resourceOwners: Map<number, string> = new Map();
const agentTabs = createAgentTabLeaseStore({
  storage: chrome.storage?.session ?? null,
});
const focusReturn = createFocusReturnTracker();
const reportedSettingsRevisions = new Map<string, string>();
let pendingTabAccess: Promise<void> = Promise.resolve();
const agentGroups = createAgentTabGroupController(chrome, {
  async getActivity() {
    await pendingTabAccess;
    const windowId = state.enabledWindow?.windowId ?? null;
    const tabs = await agentTabs.listRecentTabs();
    const inherited = Object.keys(state.inheritedTabs)
      .map(Number)
      .filter((tabId) => windowId !== null && isGrantedTab(state, tabId, windowId));
    return {
      windowId,
      sharedTabId: state.enabledWindow?.tabId ?? null,
      tabIds: new Set([
        ...tabs.filter((tab) => tab.windowId === windowId).map((tab) => tab.tabId),
        ...inherited,
      ]),
    };
  },
});

const tabRoutingByRequestId: Map<string, import('./background-page.js').TabRouting> = new Map();
const MAX_TRACKED_TAB_ROUTINGS = 256;

/** Remember which tab a request was routed to so the response can report it. */
function recordTabRouting(
  requestId: string,
  routing: import('./background-page.js').TabRouting
): void {
  noteTabActivity(requestId, routing.tabId);
  // input.perform steps run as `parent#step` on the parent's fixed target.
  // Only the parent's response reports routing, and nothing would ever take
  // step entries out again, so long sequences evicted live requests.
  if (requestId.includes('#')) return;
  tabRoutingByRequestId.set(requestId, mutationGate.routing(requestId, routing));
  if (tabRoutingByRequestId.size > MAX_TRACKED_TAB_ROUTINGS) {
    const oldest = tabRoutingByRequestId.keys().next().value;
    if (oldest !== undefined) tabRoutingByRequestId.delete(oldest);
  }
  void syncWorkingTabIndicators().catch(reportAsyncError);
}

/** Refresh the cached working-tab set and repaint badges whose state changed. */
let workingIndicatorsPending: Promise<void> | null = null;
let workingIndicatorsDirty = false;
function syncWorkingTabIndicators(): Promise<void> {
  workingIndicatorsDirty = true;
  workingIndicatorsPending ??= Promise.resolve().then(async () => {
    try {
      while (workingIndicatorsDirty) {
        workingIndicatorsDirty = false;
        await refreshWorkingTabIndicators();
      }
    } finally {
      workingIndicatorsPending = null;
    }
  });
  return workingIndicatorsPending;
}

async function refreshWorkingTabIndicators(): Promise<void> {
  void agentGroups.sync().catch(reportAsyncError);
  const next = await agentTabs.getWorkingTabIds();
  const previous = state.workingTabIds ?? new Set();
  const changed = new Set(
    [...previous, ...next].filter((tabId) => previous.has(tabId) !== next.has(tabId))
  );
  state.workingTabIds = next;
  for (const tabId of changed) {
    await updateActionIndicatorForTab(tabId).catch(() => {});
  }
  if (changed.size) {
    await syncGlobalBadgeToActiveTab();
    await emitUiState();
  }
}
const recoveryTelemetry = new RecoveryTelemetryCollector();
/** The native port senders use, including one inside its stability window. */
const activeNativePort = () => getActiveNativePort(state);

const tabDebugger = new TabDebuggerCoordinator({
  attach: (target, protocolVersion) => chrome.debugger.attach(target, protocolVersion),
  detach: (target) => chrome.debugger.detach(target),
  ownsAttachment: (target) => probeOwnedDebuggerAttachment(target, sendDebuggerCommand),
  initialize: async (target) => {
    await sendDebuggerCommand(target, 'Page.enable', {});
  },
  protocolVersion: DEBUGGER_PROTOCOL_VERSION,
  recordReattach: (outcome) => recoveryTelemetry.record('debugger_reattach', outcome),
  // Chrome sends no onDetach for a detach the bridge requests itself.
  onSessionDiscarded: (tabId) => reconcileDebuggerOwnersAfterDetach(tabId),
  // Every attach and detach toggles Chrome's debugging infobar in all windows,
  // resizing unrelated pages. One-shot reads (screenshots, AX trees) keep the
  // session as long as other work, so agent pauses do not toggle it.
  burstIdleMs: DEBUGGER_IDLE_DETACH_MS,
  releaseLingerMs: DEBUGGER_IDLE_DETACH_MS,
});

function sendDebuggerCommand(
  target: chrome.debugger.Debuggee,
  method: string,
  params?: object
): Promise<unknown> {
  return tabDebugger.untilDetached(target, () =>
    chrome.debugger.sendCommand(target, method, params)
  );
}

/** Send a command for a feature that keeps the session between requests. */
function sendOwnerCommand(
  target: { tabId: number },
  method: string,
  params?: object
): Promise<unknown> {
  return tabDebugger.runOwnerCommand(target, () =>
    chrome.debugger.sendCommand(target, method, params)
  );
}

const cdpNetworkCapture = createCdpNetworkCapture({
  acquireDebugger: (tabId) => tabDebugger.acquire(tabId),
  releaseDebugger: (tabId) => tabDebugger.release(tabId),
  assertDebuggerAvailable: (tabId) => tabDebugger.assertCanStart(tabId),
  sendCommand: sendOwnerCommand,
});

const emulation = createEmulationController({
  acquire: (tabId) => tabDebugger.acquire(tabId),
  release: (tabId) => tabDebugger.release(tabId),
  send: (tabId, method, params) => sendOwnerCommand({ tabId }, method, params),
});

const journals = createJournalTransport(() => activeNativePort());
const artifactTransport = createArtifactTransport(() => activeNativePort());
const recordings = createRecordingController({
  bodyReadsAllowed: () => state.accessSettings.allowResponseBodyReads === true,
  acquireReplay: (tabId) => tabDebugger.acquire(tabId),
  releaseReplay: (tabId) => tabDebugger.release(tabId),
  page: async (tabId, action, sessionId, durationMs) => {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func: pageRecorder,
      args: [action, sessionId, durationMs ?? 300000],
    });
    if (!result?.result) throw new Error('Page recorder unavailable.');
    return result.result;
  },
  childTabs: async (tabId) => {
    const root = await chrome.tabs.get(tabId);
    return (await chrome.tabs.query({ windowId: root.windowId }))
      .filter((tab) => typeof tab.id === 'number' && !isRestrictedAutomationUrl(tab.url ?? ''))
      .map((tab) => ({ id: tab.id as number, openerTabId: tab.openerTabId }));
  },
  assertTab: async (tabId) => {
    const tab = await chrome.tabs.get(tabId);
    if (
      !state.enabledWindow ||
      !isGrantedTab(state, tabId, tab.windowId) ||
      isRestrictedAutomationUrl(tab.url ?? '')
    )
      throw new BridgeError(ERROR_CODES.ACCESS_DENIED, 'Child tab is outside the enabled window.');
  },
  startNetwork: async (tabId) => {
    const existing = await cdpNetworkCapture.read(tabId);
    if (existing.armed)
      throw new BridgeError(
        ERROR_CODES.INVALID_REQUEST,
        'Stop the existing CDP network capture before recording a network session.'
      );
    return cdpNetworkCapture.start(tabId);
  },
  stopNetwork: (tabId) => cdpNetworkCapture.stop(tabId),
  // The recorder gives up on a slow body by itself; that is no reason to end
  // the recording's session.
  send: (tabId, method, params) =>
    (method === 'Network.getResponseBody' ? sendDebuggerCommand : sendOwnerCommand)(
      { tabId },
      method,
      params
    ),
  captureFrame: (tabId) =>
    tabDebugger.run(
      tabId,
      async (target) => {
        const metrics = (await sendDebuggerCommand(target, 'Page.getLayoutMetrics')) as {
          cssVisualViewport?: {
            pageX?: number;
            pageY?: number;
            clientWidth?: number;
            clientHeight?: number;
          };
        };
        const viewport = metrics.cssVisualViewport ?? {};
        const result = (await sendDebuggerCommand(target, 'Page.captureScreenshot', {
          format: 'jpeg',
          quality: 45,
          clip: {
            x: Math.max(0, viewport.pageX ?? 0),
            y: Math.max(0, viewport.pageY ?? 0),
            width: Math.max(1, Math.min(1600, viewport.clientWidth ?? 800)),
            height: Math.max(1, Math.min(1200, viewport.clientHeight ?? 600)),
            scale: 0.5,
          },
          captureBeyondViewport: false,
        })) as { data: string };
        return result.data;
      },
      { releaseAfterRun: true }
    ),
});
const downloads = createDownloadController({
  downloads: chrome.downloads,
  storage: chrome.storage.session,
});

/** Mark every CDP owner of a tab as detached, so network capture, emulation,
fetch interception and recordings do not report a dead session as armed. */
function reconcileDebuggerOwnersAfterDetach(tabId: number): void {
  emulation.detached(tabId);
  recordings.handleDetach(tabId);
  void cdpNetworkCapture.handleDetach(tabId);
  // Drop interception rules for the dead session so list reflects reality
  // (covers infobar cancel, tab close, and external debugger takeover).
  fetchInterceptor.handleDetach(tabId);
}

chrome.debugger.onDetach.addListener((source, reason) => {
  if (typeof source.tabId === 'number') {
    tabDebugger.handleDetach(source.tabId, reason);
    reconcileDebuggerOwnersAfterDetach(source.tabId);
  }
});

// CDP Fetch-domain request interception (declarative rule engine)

const fetchEventFilters: Map<number, (method: string, params: unknown) => void> = new Map();
chrome.debugger.onEvent.addListener((source, method, params) => {
  if (typeof source.tabId === 'number') {
    tabDebugger.handleEvent(source.tabId, method, params);
    cdpNetworkCapture.handleEvent(source.tabId, method, params);
    recordings.handleNetwork(source.tabId, method, params);
    fetchEventFilters.get(source.tabId)?.(method, params);
  }
});
const fetchInterceptor = createFetchInterceptor({
  acquireDebugger: (tabId, init) => tabDebugger.acquire(tabId, init),
  releaseDebugger: (tabId) => tabDebugger.release(tabId),
  assertDebuggerAvailable: (tabId) => tabDebugger.assertCanStart(tabId),
  sendCommand: sendOwnerCommand,
  addEventFilter: (tabId, handler) => fetchEventFilters.set(tabId, handler),
  removeEventFilter: (tabId) => fetchEventFilters.delete(tabId),
});

const {
  sendTabMessage,
  sendFrameMessage,
  listFrames,
  getFrameForRef,
  injectContentScriptsForWindow,
  ensureContentScript,
  getCleanupFrames,
  listPatchFrames,
  knownPatchFrames,
  queuePatchRollback,
  clearCleanupFrames,
  invalidateFrames,
  installNavigationSignals,
  uninstallNavigationSignals,
  installActivitySignals,
  uninstallActivitySignals,
} = createContentScriptBridge(chrome, {
  contentScriptTimeoutMs: CONTENT_SCRIPT_TIMEOUT_MS,
  isRestrictedAutomationUrl,
  recordReinjection: (outcome, group) =>
    recoveryTelemetry.record('content_script_reinjection', outcome, group),
});

const navigationWaits = new NavigationWaitCoordinator({
  getTab: (tabId) => chrome.tabs.get(tabId),
  hasWindowAccess: (windowId) => state.enabledWindow?.windowId === windowId,
  installSignals: installNavigationSignals,
  uninstallSignals: uninstallNavigationSignals,
});

const tabCleanupController = createTabCleanupController(chrome, {
  ensureContentScript,
  sendTabMessage,
  listFrames: getCleanupFrames,
  knownFrames: knownPatchFrames,
  clearFrames: clearCleanupFrames,
  queuePatchRollback,
  sendFrameMessage,
  disableConsoleInterceptor,
  disableNetworkInterceptor,
  beginDebuggerCleanup: (tabId) => tabDebugger.beginCleanup(tabId),
  commitDebuggerCleanup: async (tabId) => {
    if (!(await tabDebugger.commitCleanup(tabId))) return;
    // Chrome reports no detach for a session the extension closes itself.
    emulation.detached(tabId);
    fetchInterceptor.handleDetach(tabId);
    await cdpNetworkCapture.handleDetach(tabId);
  },
  clearFetchInterception: (tabId) => fetchInterceptor.clearAllRules(tabId),
  discardFetchInterception: (tabId) => fetchInterceptor.handleDetach(tabId),
  stopCdpNetworkCapture: (tabId) => cdpNetworkCapture.stop(tabId),
  discardCdpNetworkCapture: (tabId) => cdpNetworkCapture.handleDetach(tabId),
  getCapturingTabs,
  forgetCapturingTab,
  hasLostAccess: (tabId) => hasLostAccess(tabId),
  cancelNavigationWaitsForWindow: (windowId) => navigationWaits.cancelWindow(windowId),
  resources: [
    {
      name: 'visual baselines',
      clear: (tabId) => invalidateVisualBaselines(activeNativePort(), tabId),
    },
    { name: 'DOM baselines', clear: (tabId) => domBaselines.clearTab(tabId) },
    { name: 'outline snapshots', clear: (tabId) => outlineSnapshots.clearTab(tabId) },
    { name: 'recordings', clear: (tabId, detached) => recordings.clear(tabId, detached) },
    { name: 'WebMCP', clear: (tabId) => webmcp.clearTab(tabId) },
    {
      name: 'emulation',
      clear: async (tabId, detached) => {
        await detached;
        await emulation.reset(tabId);
      },
      removed: (tabId) => emulation.detached(tabId),
    },
    { name: 'downloads', clear: (tabId) => downloads.clear(tabId) },
    { name: 'staged files', clear: (tabId) => stagedFiles.clearTab(tabId) },
    {
      name: 'resource fetches',
      clear: async (tabId) => {
        if (resourceFetches.has(tabId))
          await settlesWithin(
            chrome.scripting.executeScript({ target: { tabId }, func: cancelPageResources })
          );
      },
    },
  ],
  isRecoverableInstrumentationError,
  isRestrictedAutomationUrl,
});

const clearTabBridgeState = async (
  tabId: number,
  shouldContinue?: (() => Promise<boolean>) | undefined
) => {
  await tabCleanupController.clearTabBridgeState(tabId, shouldContinue);
};

const clearWindowBridgeState = async (
  windowId: number,
  grant?: import('./background-access.js').EnabledWindowState
) => {
  requestLifetimes.disconnect();
  domBaselines.clearWindow(windowId);
  sourceResolver.clear();
  await agentGroups.clearWindow(windowId).catch(reportAsyncError);
  await agentTabs.clear();
  await agentGroups.sync().catch(reportAsyncError);
  void syncWorkingTabIndicators().catch(reportAsyncError);
  const tabIds =
    grant?.tabId !== undefined
      ? new Set([
          grant.tabId,
          ...Object.entries({ ...state.aiCreatedTabs, ...state.inheritedTabs })
            .filter(
              ([, owner]) => owner.windowId === windowId && owner.enabledAt === grant.enabledAt
            )
            .map(([id]) => Number(id)),
        ])
      : undefined;
  const errors: unknown[] = [];
  try {
    await tabCleanupController.clearWindowBridgeState(windowId, tabIds);
  } catch (error) {
    errors.push(error);
  }
  try {
    await accessSettings.closeWhenDone(windowId);
  } catch (error) {
    errors.push(new Error('Could not close BBX-created tabs', { cause: error }));
  }
  if (errors.length) throw new AggregateError(errors, `Window ${windowId} cleanup failed`);
};
const rollbackAllPatchesForTab = tabCleanupController.rollbackAllPatchesForTab;

async function hasLostAccess(tabId: number): Promise<boolean> {
  try {
    return getTabGrant(tabId, (await chrome.tabs.get(tabId)).windowId) === null;
  } catch {
    return true;
  }
}

const tabMoveCleanup = createTabMoveCleanupController({
  getTabGrant: (tabId, windowId) => getTabGrant(tabId, windowId),
  mayHoldCapture: (windowId) => mayHoldCapture(windowId),
  hasLostAccess,
  cancelNavigationWaitsForMove: (tabId) =>
    navigationWaits.cancelTab(
      tabId,
      new BridgeError(
        ERROR_CODES.ACCESS_DENIED,
        'Tab moved outside the enabled window while waiting for URL'
      )
    ),
  cancelNavigationWaitsForRemoval: (tabId) => navigationWaits.handleTabRemoved(tabId),
  clearDialogState: (tabId) => tabDebugger.clearDialogState(tabId),
  disableTabInstrumentation: async (tabId) => {
    await Promise.allSettled([
      disableConsoleInterceptor(tabId, chrome),
      disableNetworkInterceptor(tabId, chrome),
    ]);
  },
  startTabInstrumentation: (tabId, mayStart, grant) =>
    primeTabConsoleCapture(tabId, chrome, 'when-stopped', mayStart, grant),
  clearTabBridgeState,
  endTabAccess: tabCleanupController.endTabAccess,
  clearRemovedTabState: tabCleanupController.clearRemovedTabState,
});

const {
  restoreEnabledWindow,
  restoreEnabledWindowAfterUpdate,
  clearEnabledWindowOnBrowserStartup,
  primeEnabledWindowInstrumentation,
  clearEnabledWindowIfGone,
  getCurrentTabState,
  getTabState,
  setCurrentWindowEnabled,
  setWindowEnabled,
  disableWindowAccess,
  getTabGrant,
  mayHoldCapture,
  handleTabDetached,
  handleTabAttached,
  handleTabUpdated,
  handleTabRemoved,
} = createWindowSessionController(state, chrome, {
  sendAccessUpdate,
  injectContentScriptsForWindow,
  primeTabConsoleCapture,
  ensureContentScript,
  clearWindowBridgeState,
  clearStrayTabs: tabCleanupController.clearStrayTabs,
  cancelNavigationWaitsForWindow: (windowId) => navigationWaits.cancelWindow(windowId),
  appendActionLogEntry: (entry) => appendActionLogEntry(entry),
  refreshActionIndicators,
  updateActionIndicatorForTab,
  emitUiState,
  isRestrictedAutomationUrl,
});

const windowActions = createWindowActionsController(state, chrome, { disableWindowAccess });

const {
  resolveRequestTarget: resolvePageRequestTarget,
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
} = createPageRequestController(state, chrome, {
  clearEnabledWindowIfGone,
  primeTabConsoleCapture: (tabId) =>
    primeTabConsoleCapture(tabId, chrome, false, undefined, state.enabledWindow),
  readConsoleBuffer: (tabId, clear) => readConsoleBuffer(tabId, clear, chrome, state.enabledWindow),
  resolveConsoleSources: (tabId, entries) => sourceResolver.resolve(tabId, entries),
  ensureNetworkInterceptor: (tabId) => ensureNetworkInterceptor(tabId, chrome, state.enabledWindow),
  readNetworkBuffer: (tabId, clear) =>
    readNetworkBuffer(tabId, clear, chrome, false, null, state.enabledWindow),
  startCdpNetworkCapture: (tabId, bodies) => {
    // Buffering bodies is pointless unless they may be read; deny up front.
    if (bodies) assertSensitiveDataReadsAllowed(state, 'response_body');
    return cdpNetworkCapture.start(tabId, { bodies });
  },
  clearCdpNetworkCapture: (tabId) => cdpNetworkCapture.clear(tabId),
  readCdpNetworkCapture: (tabId, clear) => cdpNetworkCapture.read(tabId, clear),
  stopCdpNetworkCapture: (tabId) => cdpNetworkCapture.stop(tabId),
  readCdpHarEvidence: (tabId) => cdpNetworkCapture.readHar(tabId),
  storeHarArtifact: (requestId, bytes) =>
    storeByteArtifact(requestId, bytes, { kind: 'har', mimeType: 'application/json' }),
  runWithDebugger: (tabId, operation, options) => tabDebugger.run(tabId, operation, options),
  runForDialog: (tabId, operation, options) => tabDebugger.runForDialog(tabId, operation, options),
  sendCommand: sendDebuggerCommand,
  sendTabMessage: (tabId, message, timeoutMs) => sendTabMessage(tabId, message, timeoutMs),
  contentScriptTimeoutMs: CONTENT_SCRIPT_TIMEOUT_MS,
  waitForDialog: (tabId, timeoutMs) => tabDebugger.waitForDialog(tabId, timeoutMs),
  getDialogObservation: (tabId) => tabDebugger.getDialogObservation(tabId),
  getDialogStatus: (tabId) => tabDebugger.getDialogStatus(tabId),
  clearDialog: (tabId, dialogId) => tabDebugger.clearDialog(tabId, dialogId),
  waitForUrl: (tabId, windowId, params, requestId) =>
    navigationWaits.wait(tabId, windowId, params, requestId),
  agentTabs,
  onRequestRouted: recordTabRouting,
});

async function resolveRequestTarget(
  request: BridgeRequest,
  options?: Parameters<typeof resolvePageRequestTarget>[1]
): Promise<ResolvedTabTarget> {
  const assertActive = requestLifetimes.guard(request.id, request.meta?.deadline_ms);
  assertActive();
  const target = await resolvePageRequestTarget(request, options);
  assertActive();
  noteTabActivity(request.id, target.tabId);
  return target;
}

/** Any request that reaches a tab counts as agent activity on it. */
function noteTabActivity(requestId: string, tabId: number): void {
  idleTabs.touch(tabId);
  requestTabs.set(requestId, tabId);
}

/** Requests by tab, so idle cleanup never closes a tab with work in flight. */
const requestTabs = new Map<string, number>();

/** Drop a finished request and its sub-requests (`id#n`) from requestTabs. */
function forgetRequestTabs(requestId: string): void {
  for (const id of requestTabs.keys())
    if (id === requestId || id.startsWith(`${requestId}#`)) requestTabs.delete(id);
}

function isTabBusy(tabId: number): boolean {
  let busy = false;
  for (const [requestId, requestTab] of requestTabs) {
    if (!requestLifetimes.isActive(requestId)) requestTabs.delete(requestId);
    else if (requestTab === tabId) busy = true;
  }
  return busy;
}

const idleTabs = createIdleTabSweeper({
  getOwnedTabs: () => state.aiCreatedTabs,
  getEnabledWindowId: () => state.enabledWindow?.windowId ?? null,
  isBusy: isTabBusy,
  getTab: (tabId) => chrome.tabs.get(tabId).catch(() => null),
  closeTab: (tabId) => chrome.tabs.remove(tabId),
  onClosed: (tabId, idleMs) => {
    void appendActionLogEntry(idleCloseLogEntry(tabId, idleMs)).catch(reportAsyncError);
  },
  persistActivity: (tabId, at) => {
    void accessSettings.noteActivity(tabId, at).catch(reportAsyncError);
  },
  defaultTtlMs: DEFAULT_AGENT_TAB_IDLE_TTL_MS,
});

const mutationGate = createMutationGate({
  // Peek: the dispatched handler resolves the pinned tab again and binds it.
  resolveTarget: async (request) => {
    let via: import('./background-page.js').TabRoutingVia | undefined;
    const target = await resolveRequestTarget(request, {
      peek: true,
      onRouted: (routing) => {
        via = routing.via;
      },
    });
    return { ...target, via };
  },
  captureAccess: () => captureWindowGrant(state),
  snapshot: async (tabId, scope) => {
    tabDebugger.assertNoDialog(tabId);
    if (scope === 'tab') {
      const tab = await chrome.tabs.get(tabId);
      return { documentId: '', url: tab.url ?? '' };
    }
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => location.href,
    });
    const result = results[0];
    if (!result?.documentId || typeof result.result !== 'string')
      throw new BridgeError(ERROR_CODES.TAB_MISMATCH, 'Mutation target has no committed document.');
    return { documentId: result.documentId, url: result.result };
  },
  send: (message) => {
    const port = activeNativePort();
    if (!port)
      throw new BridgeError(
        ERROR_CODES.EXTENSION_DISCONNECTED,
        'Native connection disappeared while scheduling.'
      );
    port.postMessage(message);
  },
});

const domBaselineRequests = createDomBaselineRequestHandler(domBaselines, {
  resolveRequestTarget,
  ensureContentScript,
  sendTabMessage,
  contentScriptTimeoutMs: CONTENT_SCRIPT_TIMEOUT_MS,
});

const dataRequestDependencies = {
  state,
  disconnectedDataRequests,
  resolveRequestTarget,
  resolvePageRequestTarget,
  storeByteArtifact,
};
const handleRecordingRequest = createRecordingRequestHandler({
  ...dataRequestDependencies,
  recordings,
  journals,
  assertBodyReadsAllowed: () => assertSensitiveDataReadsAllowed(state, 'response_body'),
});
const handleFileRequest = createFileRequestHandler({
  ...dataRequestDependencies,
  chrome,
  stagedFiles,
  downloads,
  tabDebugger,
  ensureContentScript,
  getFrameForRef,
  sendTabMessage,
  resourceFetches,
  resourceOwners,
});

const webMcpConnections: WeakMap<chrome.runtime.Port, string> = new WeakMap();
const webmcp = createWebMcpController(chrome, {
  resolveRequestTarget,
  getSessionKey() {
    const window = state.enabledWindow;
    const port = activeNativePort();
    if (!window || !port) return null;
    let connection = webMcpConnections.get(port);
    if (!connection) {
      connection = crypto.randomUUID();
      webMcpConnections.set(port, connection);
    }
    return `${window.windowId}:${window.enabledAt}:${connection}`;
  },
});

const {
  appendActionLogEntry,
  trackEstimate,
  handleEstimate,
  disconnectEstimates,
  getActionContext,
  logBridgeAction,
  restoreActionLog,
  clearActionLog,
  clearActionLogForTab,
} = createActionLogController(state, chrome, {
  emitUiState,
  getCurrentTabState,
  // A lookup for the log is not agent activity on the tab.
  resolveRequestTarget: resolvePageRequestTarget,
});

const { handleNativeInput } = createBackgroundInputController({
  captureAccess: () => captureWindowGrant(state),
  getTab: (tabId) => chrome.tabs.get(tabId),
  contentScriptTimeoutMs: CONTENT_SCRIPT_TIMEOUT_MS,
  runWithDebugger: (tabId, operation) => tabDebugger.runGuarded(tabId, operation),
  assertCommandActive: (target, method, params) => {
    if (!isNativeInputRelease(method, params)) tabDebugger.assertTaskActive(target);
  },
  sendCommand: sendDebuggerCommand,
  sendTabMessage: (tabId, message, timeoutMs = CONTENT_SCRIPT_TIMEOUT_MS, signal) =>
    sendTabMessage(tabId, message, timeoutMs, signal),
});

const { clearSetupStatus, handleHostStatusMessage, handleSetupInstallAction, refreshSetupStatus } =
  createSetupController(state, {
    appendActionLogEntry,
    emitUiState,
  });

const { handleAccessRequest, requestEnableFromAgentSide } = createAccessRequestController(state, {
  getTab: (tabId) => chrome.tabs.get(tabId),
  queryTabs: (queryInfo) => chrome.tabs.query(queryInfo),
  getLastFocusedWindow: () => chrome.windows.getLastFocused(),
  getAccessStatus: () =>
    getAccessStatus({
      chrome,
      state,
      clearEnabledWindowIfGone,
      isRestrictedAutomationUrl,
    }),
  appendActionLogEntry,
  refreshActionIndicators,
  emitUiState,
  openRequestedAccessUi,
});

const developmentReload = createDevelopmentReloadController(chrome, {
  enabled: DEVELOPMENT_AUTO_RELOAD,
  sourceDigest: SOURCE_DIGEST,
});
const extensionUpdates = createExtensionUpdateController(chrome, {
  enabled: !DEVELOPMENT_AUTO_RELOAD,
  send: (message) => {
    const port = activeNativePort();
    if (!port) return false;
    try {
      port.postMessage(message);
      return true;
    } catch {
      return false;
    }
  },
  isBusy: () => state.setupInstallPendingRequestId !== null,
  reportError: reportAsyncError,
});

const {
  connectNative,
  scheduleNativeReconnect,
  retryNativeConnection,
  syncNativeReconnectSchedule,
} = createNativeConnectionController(state, chrome, {
  extensionUpdateChecks: !DEVELOPMENT_AUTO_RELOAD,
  scheduleIdleReconnect: (delayMs) => {
    void chrome.alarms
      .create(NATIVE_SETUP_RETRY_ALARM, { delayInMinutes: delayMs / 60_000 })
      .catch(reportAsyncError);
  },
  clearIdleReconnect: () => {
    void chrome.alarms.clear(NATIVE_SETUP_RETRY_ALARM).catch(reportAsyncError);
  },
  checkDevelopmentUpdate: developmentReload.checkForUpdate,
  appendActionLogEntry,
  broadcastUi,
  clearSetupStatus,
  emitUiState,
  handleBridgeRequest,
  handleHostStatusMessage: (message) => {
    if (handleEstimate(message)) return true;
    if (extensionUpdates.handleMessage(message)) return true;
    if (mutationGate.handle(message)) return true;
    if (
      message &&
      typeof message === 'object' &&
      'type' in message &&
      message.type === 'host.request_cancelled'
    ) {
      if ('requestId' in message && typeof message.requestId === 'string')
        requestLifetimes.cancel(message.requestId);
      return true;
    }
    if (
      message &&
      typeof message === 'object' &&
      'type' in message &&
      message.type === 'host.owner_disconnected'
    ) {
      const ownerId =
        'ownerId' in message && typeof message.ownerId === 'string' ? message.ownerId : '';
      if (!/^[a-f0-9-]{36}$/u.test(ownerId)) return true;
      requestLifetimes.cancelOwner(ownerId);
      for (const [id, owner] of dataRequestOwners)
        if (owner === ownerId) disconnectedDataRequests.add(id);
      stagedFiles.clearTransportOwner(ownerId);
      void recordings.clearTransportOwner(ownerId);
      for (const [tabId, owner] of resourceOwners)
        if (owner === ownerId)
          void chrome.scripting
            .executeScript({ target: { tabId }, func: cancelPageResources })
            .catch(() => {});
      return true;
    }
    return (
      artifactTransport.handle(message) ||
      journals.handle(message) ||
      windowActions.handleMessage(message) ||
      handleHostStatusMessage(message)
    );
  },
  refreshActionIndicators,
  refreshSetupStatus,
  reply,
  handleDestinationDisconnect: () => {
    disconnectEstimates();
    extensionUpdates.disconnect();
    requestLifetimes.disconnect();
    artifactTransport.disconnect();
    journals.disconnect();
    for (const tabId of recordings.tabIds()) void recordings.clear(tabId).catch(reportAsyncError);
    domBaselines.clearAll();
    outlineSnapshots.clearAll();
    stagedFiles.clearAll();
    for (const tabId of resourceFetches)
      void chrome.scripting
        .executeScript({ target: { tabId }, func: cancelPageResources })
        .catch(() => {});
    windowActions.disconnect();
  },
  recordReconnect: (outcome) => recoveryTelemetry.record('native_host_reconnect', outcome),
});

async function storeScreenshotArtifact(
  requestId: string,
  data: string,
  metadata: { mimeType: string; byteLength: number }
): Promise<import('../../../protocol/src/types.js').ArtifactDescriptor<'screenshot'>> {
  return storeByteArtifact(requestId, base64ToBytes(data), {
    kind: 'screenshot',
    mimeType: metadata.mimeType,
  });
}

async function storeByteArtifact<K extends import('../../../protocol/src/types.js').ArtifactKind>(
  requestId: string,
  bytes: Uint8Array,
  metadata: { kind: K; mimeType: string }
): Promise<import('../../../protocol/src/types.js').ArtifactDescriptor<K>> {
  const port = activeNativePort();
  const assertActive = requestLifetimes.guard(requestId);
  const send = async (message: Record<string, unknown>) => {
    assertActive();
    if (activeNativePort() !== port)
      throw new BridgeError(ERROR_CODES.EXTENSION_DISCONNECTED, 'Artifact destination changed.');
    if (requestLifetimes.acknowledgesArtifacts(requestId)) await artifactTransport.send(message);
    else {
      // Older daemons do not acknowledge chunks. Yield between bounded frames
      // rather than enqueueing an entire artifact in one worker turn.
      port?.postMessage(message);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    assertActive();
  };
  if (!activeNativePort()) {
    throw new BridgeError(ERROR_CODES.EXTENSION_DISCONNECTED, 'Native host is disconnected.');
  }
  if (bytes.byteLength > MAX_ARTIFACT_BYTES) {
    throw new BridgeError(
      ERROR_CODES.RESULT_TOO_LARGE,
      `Artifact exceeds the artifact limit (${bytes.byteLength} bytes).`,
      { byteLength: bytes.byteLength, maxArtifactBytes: MAX_ARTIFACT_BYTES }
    );
  }
  const random = crypto.getRandomValues(new Uint8Array(32));
  const artifactId = `art_${bytesToBase64(random).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '')}`;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)));
  const sha256 = [...digest].map((value) => value.toString(16).padStart(2, '0')).join('');
  const createdAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + ARTIFACT_TTL_MS).toISOString();
  const chunkCount = Math.ceil(bytes.byteLength / ARTIFACT_CHUNK_BYTES);
  const descriptor = {
    artifactId,
    kind: metadata.kind,
    mimeType: metadata.mimeType,
    byteLength: bytes.byteLength,
    sha256,
    chunkSize: ARTIFACT_CHUNK_BYTES,
    chunkCount,
    createdAt,
    expiresAt,
  };
  await send({
    type: 'host.artifact.begin',
    artifact: { ...descriptor, requestId },
  });
  for (let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex += 1) {
    const chunk = bytes.subarray(
      chunkIndex * ARTIFACT_CHUNK_BYTES,
      Math.min(bytes.byteLength, (chunkIndex + 1) * ARTIFACT_CHUNK_BYTES)
    );
    await send({
      type: 'host.artifact.chunk',
      artifact: { requestId },
      artifactId,
      chunkIndex,
      data: bytesToBase64(chunk),
    });
  }
  await send({
    type: 'host.artifact.commit',
    artifact: { requestId },
    artifactId,
  });
  return descriptor;
}

function base64ToBytes(value: string) {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function bytesToBase64(value: Uint8Array) {
  let binary = '';
  for (let offset = 0; offset < value.length; offset += 32768)
    binary += String.fromCharCode(...value.subarray(offset, offset + 32768));
  return btoa(binary);
}

/** Auto execution mode: use debugger (trusted) input only when the target
likely ignores synthetic events (file pickers, media, new-window links, rich
editors). Otherwise stay on DOM events, which work in background tabs. The
choice depends on the target alone, not on whether a debugger session
happens to be attached, so the same action behaves the same cold and warm. */
async function chooseInputExecutionMode(
  tabId: number,
  method: string,
  params: Record<string, unknown>
): Promise<{ mode: 'dom' | 'cdp'; reason: string }> {
  try {
    const hint = (await sendTabMessage(
      tabId,
      {
        type: 'bridge.execute',
        method: 'input.trust_hint',
        params: { method, target: params.target ?? params.source ?? null },
      },
      CONTENT_SCRIPT_TIMEOUT_MS
    )) as { needsTrusted?: boolean; reason?: string } | null;
    if (hint?.needsTrusted && typeof hint.reason === 'string') {
      return { mode: 'cdp', reason: hint.reason };
    }
  } catch {
    // Fall back to DOM input when the hint is unavailable.
  }
  return { mode: 'dom', reason: 'synthetic-dom-default' };
}

/** Recently created tabs with their opener, for input effects.newTabs. */
const recentlyOpenedTabs: Array<{ tabId: number; openerTabId: number; url: string; at: number }> =
  [];

function rememberOpenedTab(tab: chrome.tabs.Tab): void {
  if (typeof tab.id !== 'number' || typeof tab.openerTabId !== 'number') return;
  recentlyOpenedTabs.push({
    tabId: tab.id,
    openerTabId: tab.openerTabId,
    url: tab.pendingUrl || tab.url || '',
    at: Date.now(),
  });
  if (recentlyOpenedTabs.length > 32) recentlyOpenedTabs.splice(0, recentlyOpenedTabs.length - 32);
}

function tabsOpenedBy(tabId: number, sinceMs: number): Array<{ tabId: number; url: string }> {
  return recentlyOpenedTabs
    .filter((entry) => entry.openerTabId === tabId && entry.at >= sinceMs)
    .map((entry) => ({ tabId: entry.tabId, url: entry.url }));
}

const sensitiveReads = createSensitiveReadController({
  state,
  resolveRequestTarget: (request) => resolveRequestTarget(request),
  isTargetStillGranted: async ({ tabId, windowId }) => {
    const current = await chrome.tabs.get(tabId).catch(() => null);
    return current?.windowId === windowId && isGrantedTab(state, tabId, windowId);
  },
  captureAccess: () => captureWindowGrant(state),
  readers: {
    response_body: async (target, params) =>
      decodeResponseBody(
        await cdpNetworkCapture.readBody(target.tabId, params.requestId),
        params.encoding,
        params.maxBytes
      ),
    indexeddb: createIndexedDbRecordReader({
      ensureContentScript,
      frames: { listFrames, sendFrameMessage },
    }),
  },
});

const tabBoundRequestDependencies: Parameters<typeof executeTabBoundRequest>[1] = {
  captureAccess: () => captureWindowGrant(state),
  tabsOpenedBy,
  contentScriptTimeoutMs: CONTENT_SCRIPT_TIMEOUT_MS,
  assertNoDialog: (tabId) => tabDebugger.assertNoDialog(tabId),
  runWithDialogGuard: (tabId, operation) => tabDebugger.runGuarded(tabId, operation),
  chooseInputExecutionMode,
  ensureContentScript,
  handleScreenshot: (target, method, params, requestId) =>
    (method.startsWith('screenshot.baseline.') ? captureVisualBaseline : handleScreenshot)(
      target,
      method,
      params,
      {
        chrome,
        contentScriptTimeoutMs: CONTENT_SCRIPT_TIMEOUT_MS,
        ensureContentScript,
        sendTabMessage,
        frames: { listFrames, getFrameForRef, sendFrameMessage },
        tabDebugger,
        storeArtifact: storeScreenshotArtifact,
      },
      requestId
    ),
  handleNativeInput,
  resolveRequestTarget,
  sendTabMessage: (tabId, message, timeoutMs = CONTENT_SCRIPT_TIMEOUT_MS) =>
    sendTabMessage(tabId, message, timeoutMs),
  toFailureResponse,
  recordStaleRecovery: (outcome, group) =>
    recoveryTelemetry.record('stale_ref_recovery', outcome, group),
  frames: { listFrames, getFrameForRef, sendFrameMessage, listPatchFrames },
  activitySignals: { install: installActivitySignals, uninstall: uninstallActivitySignals },
};

let accessStateReady = false;
const accessStateInitialization = accessSettingsInitialization
  .then(restoreEnabledWindow)
  .catch(reportAsyncError)
  .then(() => {
    accessStateReady = true;
  });
function afterAccessRestore(run: () => void): void {
  if (accessStateReady) run();
  else void accessStateInitialization.then(run).catch(reportAsyncError);
}
void initializeState().catch(reportAsyncError);
connectNative();
if (DEVELOPMENT_AUTO_RELOAD) {
  void chrome.alarms
    .create(DEVELOPMENT_RELOAD_ALARM, { periodInMinutes: 1 })
    .catch(reportAsyncError);
}

chrome.runtime.onInstalled.addListener((details) => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(reportAsyncError);
  if (details.reason === 'update') {
    void accessStateInitialization.then(restoreEnabledWindowAfterUpdate).catch(reportAsyncError);
  }
});

chrome.runtime.onStartup.addListener(() => {
  void clearEnabledWindowOnBrowserStartup().catch(reportAsyncError);
  void clearActionLog().then(emitUiState).catch(reportAsyncError);
});

chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  focusReturn.observeActivated(tabId, windowId);
  void agentGroups.sync().catch(reportAsyncError);
  sendActivityUpdate();
  void updateActionIndicatorForTab(tabId).catch(reportAsyncError);
  void syncGlobalBadgeToActiveTab().catch(reportAsyncError);
  void emitUiState().catch(reportAsyncError);
});

chrome.windows.onFocusChanged.addListener((windowId) => {
  if (typeof windowId === 'number' && windowId >= 0) {
    sendActivityUpdate();
  }
});

chrome.tabs.onCreated.addListener((tab) => {
  rememberOpenedTab(tab);
  const captureGrant = () => (state.enabledWindow ? { ...state.enabledWindow } : null);
  const grant = accessStateReady
    ? Promise.resolve(captureGrant())
    : accessStateInitialization.then(captureGrant);
  pendingTabAccess = pendingTabAccess
    .then(() => grant)
    .then((captured) => accessSettings.inherit(tab, captured))
    .catch(reportAsyncError);
  void pendingTabAccess
    .then(async () => {
      if (tab.id === undefined || !isGrantedTab(state, tab.id, tab.windowId)) return;
      await agentGroups.sync();
      const current = await chrome.tabs.get(tab.id).catch(() => null);
      if (!current || !isGrantedTab(state, tab.id, current.windowId)) return;
      await Promise.allSettled([
        ensureContentScript(tab.id),
        primeTabConsoleCapture(tab.id, chrome, false, undefined, state.enabledWindow),
      ]);
      await updateActionIndicatorForTab(tab.id);
      await syncGlobalBadgeToActiveTab();
      await emitUiState();
    })
    .catch(reportAsyncError);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (typeof changeInfo.groupId === 'number' || typeof changeInfo.pinned === 'boolean') {
    void agentGroups.sync().catch(reportAsyncError);
  }
  if (changeInfo.status === 'loading' || typeof changeInfo.url === 'string') {
    invalidateFrames(tabId);
    mutationGate.invalidate(tabId);
    domBaselines.invalidateNavigation(tabId);
    invalidateVisualBaselines(activeNativePort(), tabId);
    void webmcp.clearTab(tabId).catch(reportAsyncError);
  }
  navigationWaits.handleTabUpdated(tabId, changeInfo, tab);
  void handleTabUpdated(tabId, changeInfo, tab).catch(reportAsyncError);
});

chrome.tabs.onDetached?.addListener((tabId, detachInfo) => {
  invalidateVisualBaselines(activeNativePort(), tabId);
  mutationGate.invalidate(tabId);
  void webmcp.clearTab(tabId).catch(reportAsyncError);
  // Chrome may start the worker for this move, before the grant is restored.
  afterAccessRestore(() => {
    handleTabDetached(tabId);
    tabMoveCleanup.handleDetached(tabId, detachInfo);
  });
});

chrome.tabs.onMoved?.addListener(() => {
  void agentGroups.sync().catch(reportAsyncError);
  void emitUiState().catch(reportAsyncError);
});

chrome.tabs.onAttached?.addListener((tabId, attachInfo) => {
  const owner = state.aiCreatedTabs[String(tabId)];
  const inherited = state.inheritedTabs[String(tabId)];
  if (
    (owner && owner.windowId !== attachInfo.newWindowId) ||
    (inherited && inherited.windowId !== attachInfo.newWindowId)
  )
    void accessSettings.forget(tabId).catch(reportAsyncError);
  navigationWaits.handleTabMoved(tabId, attachInfo.newWindowId);
  void agentTabs
    .handleTabMoved(tabId, attachInfo.newWindowId)
    .then(() => syncWorkingTabIndicators())
    .catch(reportAsyncError);
  afterAccessRestore(() => {
    const prepared = handleTabAttached(tabId, attachInfo.newWindowId);
    void tabMoveCleanup.handleAttached(tabId, attachInfo, prepared).catch(reportAsyncError);
  });
});

chrome.tabs.onRemoved.addListener((tabId, removeInfo) => {
  if (state.aiCreatedTabs[String(tabId)] || state.inheritedTabs[String(tabId)])
    void accessSettings.forget(tabId).catch(reportAsyncError);
  mutationGate.invalidate(tabId);
  void webmcp.clearTab(tabId).catch(reportAsyncError);
  domBaselines.clearTab(tabId);
  outlineSnapshots.clearTab(tabId);
  invalidateVisualBaselines(activeNativePort(), tabId);
  void clearActionLogForTab(tabId)
    .finally(() => emitUiState())
    .catch(reportAsyncError);
  void agentTabs
    .handleTabRemoved(tabId)
    .then(() => syncWorkingTabIndicators())
    .catch(reportAsyncError);
  void tabMoveCleanup
    .handleRemoved(tabId)
    .catch(reportAsyncError)
    .finally(() => tabDebugger.forgetTab(tabId));
  // Like a move, this may be what started the worker.
  afterAccessRestore(() => {
    void handleTabRemoved(tabId, removeInfo).catch(reportAsyncError);
  });
});

chrome.windows.onRemoved.addListener((windowId) => {
  webmcp.handleWindowRemoved(windowId);
  clearRequestedAccessPopupWindow(windowId);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === NATIVE_SETUP_RETRY_ALARM) {
    connectNative();
    return;
  }
  if (alarm.name === DEVELOPMENT_RELOAD_ALARM) {
    void developmentReload.checkForUpdate();
  }
  if (alarm.name === KEEPALIVE_ALARM_NAME) {
    domBaselines.pruneExpired();
    // This alarm can wake a suspended worker. Until the grant is restored,
    // access looks off, and clearing the alarm then would end idle cleanup.
    void accessStateInitialization
      .then(async () => {
        if (!state.enabledWindow) await chrome.alarms.clear(KEEPALIVE_ALARM_NAME);
        // Close agent-opened tabs past their idle TTL, then regroup: user tabs
        // leave the BBX group once agent activity on them goes idle.
        await idleTabs.sweep();
        await syncWorkingTabIndicators();
      })
      .catch(reportAsyncError);
  }
});

chrome.runtime.onConnect.addListener((port) => {
  const surface = getUiSurfaceFromPortName(port.name);
  if (surface) {
    state.uiPorts.set(port, { scopeTabId: null, surface });
    connectNative();
    port.onMessage.addListener((message) => {
      void handleUiMessage(port, message).catch(reportAsyncError);
    });
    port.onDisconnect.addListener(() => {
      state.uiPorts.delete(port);
      syncNativeReconnectSchedule();
    });
    void emitUiStateForPort(port);
  }
});

chrome.runtime.onMessage.addListener(
  createRuntimeMessageListener({
    openSidePanelForTab,
    onFrameTreeChanged: (tabId) => {
      invalidateFrames(tabId);
      notifyFrameWaits(tabId);
    },
    onWebMcpApproval: webmcp.handleMessage,
    onNavigationSignal: (tabId, kind, channel) => {
      domBaselines.invalidateNavigation(tabId);
      invalidateVisualBaselines(activeNativePort(), tabId);
      void webmcp.clearTab(tabId).catch(reportAsyncError);
      navigationWaits.handleSpaSignal(tabId, kind, channel);
    },
  })
);

/** Notify the daemon that this browser/profile was recently active so untargeted
access prompts can be routed to one browser instead of broadcasting. */
function sendActivityUpdate(port: chrome.runtime.Port | null = activeNativePort()): void {
  sendActivityUpdateNative(port);
}

/** Notify the daemon whether this extension currently has access enabled. */
function sendAccessUpdate(enabled: boolean): void {
  sendAccessUpdateNative(
    enabled,
    activeNativePort(),
    state.enabledWindow,
    getAccessSettingsSnapshot(state)
  );
}

/** Restore persisted window access state when the service worker starts so the
current browser-run grant survives worker restarts. */
async function initializeState(): Promise<void> {
  await accessStateInitialization;
  if (state.enabledWindow && activeNativePort()) {
    sendAccessUpdate(true);
  }
  await restoreActionLog();
  await emitUiState();
  await primeEnabledWindowInstrumentation();
  await refreshActionIndicators();
  await syncWorkingTabIndicators();
}

/** Route a validated bridge request to the extension capability that should
satisfy it. */
async function handleBridgeRequest(request: BridgeRequest): Promise<void> {
  const finish = extensionUpdates.beginRequest();
  try {
    await handleActiveBridgeRequest(request);
  } finally {
    finish();
  }
}

async function handleActiveBridgeRequest(request: BridgeRequest): Promise<void> {
  let finish: () => void;
  // Register before the first await. The port already delivers cancellations
  // and owner disconnects while access state is still loading.
  try {
    finish = requestLifetimes.begin(request);
  } catch (error) {
    reply(toFailureResponse(request, error));
    return;
  }
  try {
    trackEstimate(request);
    if (
      typeof request.meta?.transport_owner === 'string' &&
      /^(?:files\.|session\.|download\.|input\.(?:set_files|paste_image)$)/u.test(request.method)
    )
      dataRequestOwners.set(request.id, request.meta.transport_owner);
    await accessStateInitialization;
    // Capture the log context beside the command instead of before it: the
    // lookup is read-only and starts first, so it still sees the prior page.
    const actionContext = shouldLogAction(request.method)
      ? getActionContext(request).catch((error: unknown) => {
          reportAsyncError(error);
          return null;
        })
      : Promise.resolve(null);

    let response: BridgeResponse;

    try {
      if (!requestLifetimes.isActive(request.id))
        throw new BridgeError(
          ERROR_CODES.TIMEOUT,
          'The request was canceled or expired before it started. Nothing was dispatched.',
          { dispatched: false }
        );
      request = await mutationGate.prepare(request);
      response = await dispatchBridgeRequest(request);
    } catch (error) {
      response = toFailureResponse(request, error);
    }

    if (isWindowAccessDeniedResponse(response)) {
      try {
        response = (await requestEnableFromAgentSide(request)) ?? response;
      } catch (error) {
        reportAsyncError(error);
      }
    }
    response = attachTabRouting(request, response);
    const settingsSession = `${String(request.meta?.transport_owner ?? 'default')}:${normalizeAgentSession(request.meta?.agent_session)}`;
    if (reportedSettingsRevisions.get(settingsSession) !== state.accessSettingsRevision) {
      reportedSettingsRevisions.set(settingsSession, state.accessSettingsRevision);
      if (reportedSettingsRevisions.size > 128)
        reportedSettingsRevisions.delete(reportedSettingsRevisions.keys().next().value!);
      if (request.method !== 'health.ping' && request.method !== 'access.wait_for_change')
        response = {
          ...response,
          meta: { ...response.meta, access_settings: getAccessSettingsSnapshot(state) },
        };
    }
    response = enrichBridgeResponse(request, response);
    if (request.method === 'sensitive.read') {
      const loggedResponse = response;
      void actionContext
        .then((context) => logBridgeAction(request, loggedResponse, context))
        .catch(reportAsyncError);
      reply(response);
      return;
    }
    reply(response);
    dataRequestOwners.delete(request.id);
    disconnectedDataRequests.delete(request.id);
    // The log writes two storage areas. Release the request slot and the
    // tab's mutation turn first, so the next action does not wait on storage.
    const loggedResponse = response;
    void actionContext
      .then((context) => logBridgeAction(request, loggedResponse, context))
      .catch(reportAsyncError);
  } finally {
    finish();
    forgetRequestTabs(request.id);
    mutationGate.release(request.id);
    dataRequestOwners.delete(request.id);
    disconnectedDataRequests.delete(request.id);
  }
}

/** Add the calling session's working tab to an access status. */
async function withWorkingTab<T extends { enabled: boolean; windowId?: number | null }>(
  request: BridgeRequest,
  access: T
): Promise<T & { workingTabId?: number }> {
  if (!access.enabled) return access;
  const lease = await agentTabs.get(normalizeAgentSession(request.meta?.agent_session));
  return lease && !lease.closed && lease.windowId === access.windowId
    ? { ...access, workingTabId: lease.tabId }
    : access;
}

/** Report where a tab-bound request ran. `active_tab_id` is included only when
the agent's working tab differs from the user's active tab, which is the
case agents need to notice. */
function attachTabRouting(request: BridgeRequest, response: BridgeResponse): BridgeResponse {
  const routing = tabRoutingByRequestId.get(request.id);
  if (!routing) return response;
  tabRoutingByRequestId.delete(request.id);
  return {
    ...response,
    meta: {
      ...response.meta,
      tab_id: routing.tabId,
      tab_routing: routing.via,
      ...(routing.activeTabId !== null && routing.activeTabId !== routing.tabId
        ? { active_tab_id: routing.activeTabId }
        : {}),
    },
  };
}

/** Resolve one bridge request into a structured response. */
async function dispatchBridgeRequest(request: BridgeRequest): Promise<BridgeResponse> {
  requestLifetimes.guard(request.id, request.meta?.deadline_ms)();
  if (request.method === 'viewport.resize') {
    const target = await resolveRequestTarget(request);
    if (emulation.status(target.tabId).pendingReset.includes('device'))
      throw new BridgeError(
        ERROR_CODES.INVALID_REQUEST,
        'Device emulation owns viewport metrics. Update emulation.apply.device or reset emulation before resizing.'
      );
  }
  if (request.method === 'page.get_network' && request.params.capture !== 'read') {
    const target = await resolveRequestTarget(request);
    if (recordings.has(target.tabId))
      throw new BridgeError(
        ERROR_CODES.INVALID_REQUEST,
        'A recording owns network capture on this tab. Stop it through session.stop first.'
      );
  }
  switch (request.method) {
    case 'protocol.capabilities': {
      const result = await discoverRuntimeCapabilities(request, {
        resolveTarget: (candidate) =>
          resolveRequestTarget(candidate, { peek: true, requireScriptable: false }),
        captureAccess: () => {
          const assertGrant = captureWindowGrant(state);
          const port = activeNativePort();
          return (target) => {
            assertGrant();
            if (activeNativePort() !== port || !isGrantedTab(state, target.tabId, target.windowId))
              throw new BridgeError(ERROR_CODES.ACCESS_DENIED, 'Capability scope changed.', {
                reason: 'access_scope_changed',
              });
          };
        },
        assertActive: requestLifetimes.guard(request.id, request.meta?.deadline_ms),
        getTab: (tabId) => chrome.tabs.get(tabId),
        probeFrame: async (tabId, frameId) => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            const results = await Promise.race([
              chrome.scripting.executeScript({
                target: { tabId, frameIds: [frameId] },
                func: () => {
                  const context = (
                    document as Document & {
                      modelContext?: { getTools?: unknown; executeTool?: unknown };
                    }
                  ).modelContext;
                  return {
                    webmcp:
                      typeof context?.getTools === 'function' &&
                      typeof context?.executeTool === 'function',
                  };
                },
              }),
              new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => reject(new Error('Capability probe timed out.')), 1500);
              }),
            ]);
            const result = results.find((entry) => entry.frameId === frameId)?.result;
            if (!result || typeof result.webmcp !== 'boolean')
              throw new Error('Frame probe unavailable.');
            return result;
          } finally {
            clearTimeout(timer);
          }
        },
        settings: () => getAccessSettingsSnapshot(state),
        tabLimitReached: (windowId) => tabLimitReached(state, windowId),
        ownsTab: (tabId) => {
          const owner = state.aiCreatedTabs[String(tabId)];
          return Boolean(
            owner &&
            owner.windowId === state.enabledWindow?.windowId &&
            owner.enabledAt === state.enabledWindow?.enabledAt
          );
        },
        restoresFocus: (tabId) =>
          state.enabledWindow !== null &&
          focusReturn.canRestore({
            session: normalizeAgentSession(request.meta?.agent_session),
            windowId: state.enabledWindow.windowId,
            enabledAt: state.enabledWindow.enabledAt,
            tabId,
          }),
        debuggerReason: (tabId) => {
          if (typeof chrome.debugger?.attach !== 'function') return 'debugger_api_unavailable';
          try {
            tabDebugger.assertCanStart(tabId);
            return null;
          } catch (error) {
            return error instanceof BridgeError ? error.code.toLowerCase() : 'debugger_unavailable';
          }
        },
        downloadsAvailable: typeof chrome.downloads?.download === 'function',
      });
      return createSuccess(request.id, result, { method: request.method });
    }
    case 'session.start':
    case 'session.status':
    case 'session.read':
    case 'session.stop':
    case 'session.export':
    case 'session.release':
      return handleRecordingRequest(request);
    case 'files.stage':
    case 'files.release':
    case 'input.set_files':
    case 'input.paste_image':
    case 'download.resource':
    case 'download.start':
    case 'download.status':
    case 'download.pause':
    case 'download.resume':
    case 'download.cancel':
    case 'download.release':
      return handleFileRequest(request);
    case 'emulation.apply':
    case 'emulation.status':
    case 'emulation.reset': {
      const target = await resolveRequestTarget(request);
      const access = state.enabledWindow;
      const port = activeNativePort();
      const assertAccess = async () => {
        if (!sameWindowGrant(access, state.enabledWindow) || activeNativePort() !== port)
          throw new BridgeError(
            ERROR_CODES.ACCESS_DENIED,
            'Emulation access or transport changed.'
          );
        await resolveRequestTarget({ ...request, tab_id: target.tabId });
      };
      const result =
        request.method === 'emulation.apply'
          ? await emulation.apply(target.tabId, request.params, assertAccess)
          : request.method === 'emulation.reset'
            ? await emulation.reset(target.tabId)
            : emulation.status(target.tabId);
      return createSuccess(request.id, result, { method: request.method });
    }
    case 'webmcp.list_tools':
    case 'webmcp.get_tool':
    case 'webmcp.execute_tool':
      return webmcp.handle(request);
    case 'health.ping': {
      const access = await withWorkingTab(
        request,
        await getAccessStatus({
          chrome,
          state,
          clearEnabledWindowIfGone,
          isRestrictedAutomationUrl,
        })
      );
      const { routeUrl, ...routing } = access;
      const result = {
        extension: 'ok',
        extensionVersion: chrome.runtime.getManifest().version,
        accessSettings: getAccessSettingsSnapshot(state),
        access: routing,
        ...getVersionNegotiationPayload(request.meta?.protocol_version),
      };
      if (request.params.diagnostics !== true) {
        return createSuccess(request.id, result, { method: request.method });
      }
      const debuggerDiagnostics = tabDebugger.getDiagnostics();
      const cdpCaptureDiagnostics = cdpNetworkCapture.getDiagnostics();
      const interceptionDiagnostics = fetchInterceptor.getDiagnostics();
      return createSuccess(
        request.id,
        {
          ...result,
          access: { ...routing, routeUrl },
          loadedBuild,
          debugger: debuggerDiagnostics,
          capture: {
            state:
              cdpCaptureDiagnostics.status === 'stop_failed'
                ? 'stop_failed'
                : cdpCaptureDiagnostics.status === 'armed'
                  ? 'armed'
                  : interceptionDiagnostics.status === 'active'
                    ? 'active'
                    : 'stopped',
            activeTabCount: cdpCaptureDiagnostics.activeTabCount,
            ownershipCount: cdpCaptureDiagnostics.ownershipCount,
            inflightCount: cdpCaptureDiagnostics.inflightCount,
            interceptionActiveTabCount: interceptionDiagnostics.activeTabCount,
            interceptionRuleCount: interceptionDiagnostics.ruleCount,
          },
          domBaselines: domBaselines.metrics(),
          recovery: recoveryTelemetry.snapshot('routedExtension'),
        },
        { method: request.method }
      );
    }
    case 'access.request':
      return handleAccessRequest(request);
    case 'access.wait_for_change': {
      const params = normalizeAccessWaitForChangeParams(request.params);
      const result = await accessSettings.waitForChange(
        params.revision,
        params.timeoutMs,
        (cancel) => requestLifetimes.track(request.id, cancel)
      );
      return createSuccess(request.id, result, { method: request.method });
    }
    case 'dom.baseline.create':
    case 'dom.baseline.compare':
    case 'dom.baseline.describe':
    case 'dom.baseline.release':
      return domBaselineRequests.handle(request);
    case 'skill.get_runtime_context':
      return createSuccess(request.id, createRuntimeContext(), {
        method: request.method,
      });
    case 'tabs.list':
      return handleListTabs(request);
    case 'tabs.create':
      return handleCreateTab(request);
    case 'tabs.close':
      return handleCloseTab(request);
    case 'tabs.activate':
      return handleActivateTab(request);
    case 'page.evaluate':
      return handlePageEvaluate(request);
    case 'page.get_console':
      return handlePageGetConsole(request);
    case 'page.get_state':
      return handlePageGetState(request);
    case 'page.handle_dialog':
      return handlePageDialog(request);
    case 'page.wait_for_load_state':
      return handleWaitForLoadState(request);
    case 'dom.get_accessibility_tree':
      // The DOM outline runs in the content script and needs no debugger.
      return request.params?.source === 'dom'
        ? executeTabBoundRequest(request, tabBoundRequestDependencies)
        : handleAccessibilityTree(request);
    case 'page.get_network':
      return handleGetNetwork(request);
    case 'network.export_har':
      return handleExportHar(request);
    case 'network.intercept.add':
    case 'network.intercept.remove':
    case 'network.intercept.list':
    case 'network.intercept.clear':
      return handleFetchInterceptRequest(request);
    case 'viewport.resize':
      return handleViewportResize(request);
    case 'performance.get_metrics':
      return handlePerformanceMetrics(request);
    case 'navigation.navigate':
    case 'navigation.reload':
    case 'navigation.go_back':
    case 'navigation.go_forward':
      return handleNavigationRequest(request);
    case 'cdp.get_document':
    case 'cdp.get_dom_snapshot':
    case 'cdp.get_box_model':
    case 'cdp.get_computed_styles_for_node':
    case 'cdp.dispatch_key_event':
      return handleCdpRequest(request);
    case 'input.perform':
      return executeInputPerform(request, {
        captureAccess: () => captureWindowGrant(state),
        resolveRequestTarget,
        armNetwork: (tabId) => ensureNetworkInterceptor(tabId, chrome, state.enabledWindow),
        readNetwork: (tabId, after) =>
          readNetworkBuffer(tabId, false, chrome, true, after, state.enabledWindow),
        getTabStatus: async (tabId) => (await chrome.tabs.get(tabId)).status,
        dispatch: async (step) => {
          const endStep = requestLifetimes.beginStep(step.id);
          try {
            // Input steps own their guard. Guard waits and reads too, so an
            // alert scheduled after an edit cannot strand the remaining flow.
            return await (step.method.startsWith('input.') || typeof step.tab_id !== 'number'
              ? dispatchBridgeRequest(step)
              : tabDebugger.runGuarded(step.tab_id, () => dispatchBridgeRequest(step)));
          } catch (error) {
            return toFailureResponse(step, error);
          } finally {
            endStep();
          }
        },
      });
    case 'sensitive.read':
      // Gated sources never reach the content script's Web Storage reader;
      // IndexedDB records go through the gate before a frame is asked.
      return isGatedSensitiveRequest(request)
        ? sensitiveReads.handle(request)
        : executeTabBoundRequest(request, tabBoundRequestDependencies);
    default:
      if (isTabBoundMethod(request.method)) {
        return executeTabBoundRequest(request, tabBoundRequestDependencies);
      }
      return createFailure(
        request.id,
        ERROR_CODES.INVALID_REQUEST,
        `Unhandled method ${request.method}`
      );
  }
}

/** Summarize the currently open tabs in the enabled window so the client can
inspect or explicitly target them. */
async function handleListTabs(request: BridgeRequest): Promise<BridgeResponse> {
  const lease = await agentTabs.get(normalizeAgentSession(request.meta?.agent_session));
  const workingTabId = lease && !lease.closed ? lease.tabId : null;
  const response = await executeListTabs(
    request,
    { ...state, workingTabId },
    {
      queryTabs: (query) => chrome.tabs.query(query),
    },
    ACCESS_DENIED_WINDOW_OFF
  );
  if (!response.ok) return response;
  const result = response.result as { tabs: Array<Record<string, unknown>> };
  return {
    ...response,
    result: {
      ...result,
      ...(workingTabId !== null ? { workingTabId } : {}),
      tabs: result.tabs.map((tab) =>
        tab.tabId === workingTabId ? { ...tab, working: true } : tab
      ),
    },
  };
}

/** Make one tab the calling agent session's working tab. */
async function bindWorkingTab(
  request: BridgeRequest,
  tabId: number,
  windowId: number
): Promise<void> {
  await agentTabs.bind(normalizeAgentSession(request.meta?.agent_session), tabId, windowId);
  await syncWorkingTabIndicators();
}

/** Execute a tab-level navigation action and optionally wait for the next load
cycle to complete. */
async function handleNavigationRequest(request: BridgeRequest): Promise<BridgeResponse> {
  return executeNavigationRequest(request, {
    captureAccess: () => captureWindowGrant(state),
    assertNavigationAllowed: (target, url) => {
      if (!isNavigationAllowed(target.url, url, state.accessSettings.allowOffDomainNavigation)) {
        throw new BridgeError(
          ERROR_CODES.ACCESS_DENIED,
          'Navigating to a different domain is disabled in access settings.',
          getAccessPolicyDenial(state, 'allowOffDomainNavigation')
        );
      }
    },
    resolveRequestTarget,
    updateTab: (tabId, properties) => chrome.tabs.update(tabId, properties),
    reloadTab: (tabId) => chrome.tabs.reload(tabId),
    goBack: (tabId) => chrome.tabs.goBack(tabId),
    goForward: (tabId) => chrome.tabs.goForward(tabId),
    waitForTabComplete,
    getTab: (tabId) => chrome.tabs.get(tabId),
    emitUiState,
  });
}

/** Evaluate a JavaScript expression in the page's main context using the
Chrome DevTools Protocol, avoiding content-script CSP restrictions. */
async function handlePageEvaluate(request: BridgeRequest): Promise<BridgeResponse> {
  return executePageEvaluate(request, {
    resolveRequestTarget,
    runWithDebugger: (tabId, operation, options) =>
      tabDebugger.runGuarded(tabId, operation, options),
    sendCommand: sendDebuggerCommand,
    abandonDebuggerSession: (debugTarget) => tabDebugger.abandon(debugTarget),
  });
}

/** Close a tab whose creation request failed, unless the user has moved it to
another window in the meantime. It is theirs then. */
async function discardCreatedTab(tabId: number, windowId: number): Promise<void> {
  const current = await chrome.tabs.get(tabId).catch(() => null);
  if (!current) return;
  if (current.windowId === windowId) await chrome.tabs.remove(tabId).catch(() => {});
  else await accessSettings.forget(tabId).catch(reportAsyncError);
}

/** Create a new tab with an optional URL. */
async function handleCreateTab(request: BridgeRequest): Promise<BridgeResponse> {
  const grant = state.enabledWindow;
  const assertAccess = captureTabMutation(request);
  const { idleTtlMs } = normalizeTabCreateParams(request.params);
  const response = await executeCreateTab(
    request,
    state,
    {
      createTab: async (properties, reservation) => {
        const fromTabId =
          properties.active && grant ? await getActiveTabId(grant.windowId) : undefined;
        assertAccess();
        const focus = properties.active ? focusReturn.begin() : null;
        let tab: chrome.tabs.Tab;
        try {
          tab = await chrome.tabs.create(properties);
        } catch (error) {
          focus?.abort();
          throw error;
        }
        try {
          assertAccess();
          if (grant && typeof tab.id === 'number') {
            reservation.tabId = tab.id;
            await accessSettings.track(tab.id, grant, idleTtlMs);
            idleTabs.touch(tab.id);
          }
          assertAccess();
          if (focus && grant && typeof tab.id === 'number' && fromTabId !== undefined) {
            focus.commitSwitch({
              session: normalizeAgentSession(request.meta?.agent_session),
              windowId: grant.windowId,
              enabledAt: grant.enabledAt,
              fromTabId,
              toTabId: tab.id,
            });
          } else {
            focus?.abort();
          }
          return tab;
        } catch (error) {
          focus?.abort();
          if (typeof tab.id === 'number') await discardCreatedTab(tab.id, tab.windowId);
          throw error;
        }
      },
    },
    ACCESS_DENIED_WINDOW_OFF
  );
  if (!response.ok) return response;
  const created = response.result as { tabId?: unknown };
  if (typeof created.tabId === 'number' && state.enabledWindow) {
    await bindWorkingTab(request, created.tabId, state.enabledWindow.windowId);
    // Tell the agent when the tab closes on its own, so it can pick a
    // different TTL or close the tab itself.
    return { ...response, result: { ...created, working: true, idleTtlMs } };
  }
  return response;
}

/** Close a tab by tabId. */
async function handleCloseTab(request: BridgeRequest): Promise<BridgeResponse> {
  const assertAccess = captureTabMutation(request);
  const params = normalizeTabCloseParams(request.params);
  if (!state.enabledWindow) {
    return createFailure(request.id, ERROR_CODES.ACCESS_DENIED, ACCESS_DENIED_WINDOW_OFF, null, {
      method: request.method,
    });
  }
  let tab;
  try {
    tab = await chrome.tabs.get(params.tabId);
  } catch {
    return createFailure(
      request.id,
      ERROR_CODES.TAB_MISMATCH,
      `Tab ${params.tabId} not found.`,
      null,
      { method: request.method }
    );
  }
  assertAccess();
  if (tab.windowId !== state.enabledWindow.windowId) {
    return createFailure(request.id, ERROR_CODES.ACCESS_DENIED, ACCESS_DENIED_TAB_CLOSE, null, {
      method: request.method,
    });
  }
  if (!isGrantedTab(state, params.tabId, tab.windowId)) {
    return createFailure(
      request.id,
      ERROR_CODES.ACCESS_DENIED,
      'Access is not enabled for this tab.',
      null,
      { method: request.method }
    );
  }
  if (!state.accessSettings.allowClosingUserTabs && !state.aiCreatedTabs[String(params.tabId)]) {
    return createFailure(
      request.id,
      ERROR_CODES.ACCESS_DENIED,
      'Closing user tabs is disabled in access settings.',
      getAccessPolicyDenial(state, 'allowClosingUserTabs'),
      { method: request.method }
    );
  }
  await chrome.tabs.remove(params.tabId);
  return createSuccess(
    request.id,
    { closed: true, tabId: params.tabId },
    { method: request.method }
  );
}

/**
 * Dispatch network.intercept.* methods to the fetch interceptor.
 * Resolves the target tab from the request, then delegates to the rule engine.
 */

async function handleFetchInterceptRequest(request: BridgeRequest) {
  const target = await resolveRequestTarget(request);
  const params = request.params ?? {};
  const method = request.method;

  if (method === 'network.intercept.add') {
    const ruleParams = normalizeNetworkInterceptAddParams(params);
    if (state.enabledWindow?.windowId !== target.windowId) {
      return createFailure(
        request.id,
        ERROR_CODES.ACCESS_DENIED,
        'Enabled window changed before the interception rule could be added.',
        null,
        { method }
      );
    }
    const rule = await fetchInterceptor.addRule(target.tabId, ruleParams);
    return createSuccess(request.id, rule, { method });
  }

  if (method === 'network.intercept.remove') {
    const removed = await fetchInterceptor.removeRule(target.tabId, String(params.ruleId ?? ''));
    return createSuccess(request.id, { removed }, { method });
  }

  if (method === 'network.intercept.list') {
    return createSuccess(
      request.id,
      { rules: fetchInterceptor.listRules(target.tabId) },
      { method }
    );
  }

  if (method === 'network.intercept.clear') {
    const count = await fetchInterceptor.clearAllRules(target.tabId);
    return createSuccess(request.id, { cleared: count }, { method });
  }

  return createFailure(
    request.id,
    ERROR_CODES.INVALID_REQUEST,
    `Unknown intercept method: ${method}`,
    null,
    { method }
  );
}

/**
 * Bring a tab to the foreground (make it the active tab in its window).
 * Agents activate only when the user asks or a step needs the foreground, and
 * switch back afterward; the skill's tab focus rules carry that guidance.
 * With allowSwitchingActiveTabs off, only agent-created tabs can be activated,
 * plus the tab this agent moved focus away from while the user has not
 * changed tabs since. Tab-targeted operations do not normally require activation.
 */

/** Check again right before changing a tab: the lookups that come first can
outlast the request, its connection, or its access. */
function captureTabMutation(request: BridgeRequest): () => void {
  const assertGrant = captureWindowGrant(state);
  const assertActive = requestLifetimes.guard(request.id, request.meta?.deadline_ms);
  return () => {
    assertActive();
    assertGrant();
  };
}

async function getActiveTabId(windowId: number): Promise<number | undefined> {
  const [active] = await chrome.tabs.query({ active: true, windowId });
  return typeof active?.id === 'number' ? active.id : undefined;
}

async function handleActivateTab(request: BridgeRequest) {
  const assertAccess = captureTabMutation(request);
  const tabId = request.params?.tabId;
  if (typeof tabId !== 'number' || !Number.isFinite(tabId)) {
    return createFailure(request.id, ERROR_CODES.INVALID_REQUEST, 'tabId is required.', null, {
      method: request.method,
    });
  }
  if (!state.enabledWindow) {
    return createFailure(request.id, ERROR_CODES.ACCESS_DENIED, ACCESS_DENIED_WINDOW_OFF, null, {
      method: request.method,
    });
  }
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return createFailure(request.id, ERROR_CODES.TAB_MISMATCH, `Tab ${tabId} not found.`, null, {
      method: request.method,
    });
  }
  assertAccess();
  if (!isGrantedTab(state, tabId, tab.windowId)) {
    return createFailure(
      request.id,
      ERROR_CODES.ACCESS_DENIED,
      'Tab does not belong to the enabled window.',
      null,
      { method: request.method }
    );
  }
  const grant = state.enabledWindow;
  const session = normalizeAgentSession(request.meta?.agent_session);
  const activeTabId = tab.active ? tabId : await getActiveTabId(tab.windowId);
  assertAccess();
  // Switching back to the tab this agent moved focus away from, while the
  // user has not changed tabs since.
  const restoring =
    !tab.active &&
    activeTabId !== undefined &&
    focusReturn.canRestore({
      session,
      windowId: grant.windowId,
      enabledAt: grant.enabledAt,
      tabId,
      activeTabId,
    });
  // An already-active tab only moves the agent's routing; it takes no focus.
  if (
    !state.accessSettings.allowSwitchingActiveTabs &&
    !tab.active &&
    !state.aiCreatedTabs[String(tabId)] &&
    !restoring
  ) {
    return createFailure(
      request.id,
      ERROR_CODES.ACCESS_DENIED,
      'Switching to user tabs is disabled in access settings.',
      getAccessPolicyDenial(state, 'allowSwitchingActiveTabs'),
      { method: request.method }
    );
  }
  const focus = tab.active ? null : focusReturn.begin();
  try {
    await chrome.tabs.update(tabId, { active: true });
  } catch (error) {
    focus?.abort();
    throw error;
  }
  if (focus && restoring) {
    focus.commitRestore();
  } else if (focus && activeTabId !== undefined) {
    focus.commitSwitch({
      session,
      windowId: grant.windowId,
      enabledAt: grant.enabledAt,
      fromTabId: activeTabId,
      toTabId: tabId,
    });
  } else {
    focus?.abort();
  }
  await bindWorkingTab(request, tabId, tab.windowId);
  await emitUiState();
  return createSuccess(
    request.id,
    { activated: true, working: true, tabId, title: tab.title ?? '', url: tab.url ?? '' },
    { method: request.method }
  );
}

const badgeDependencies = {
  getErrorMessage,
  isRestrictedAutomationUrl,
  normalizeRuntimeErrorMessage,
};

async function isTabEnabled(tabId: number): Promise<boolean> {
  return isTabEnabledBadge(tabId, state, chrome);
}

/** Refresh the extension action badge and title across the currently open tabs. */
async function refreshActionIndicators(): Promise<void> {
  await refreshActionIndicatorsBadge(state, chrome, badgeDependencies);
}

/** Set the global badge (no tabId) to match the active tab in the last-focused
window. This forces browsers that batch per-tab badge updates (e.g. Edge) to
immediately repaint the toolbar icon. */
async function syncGlobalBadgeToActiveTab(): Promise<void> {
  await syncGlobalBadgeToActiveTabBadge(state, chrome, badgeDependencies);
}

/** Update the action badge and title for one tab so enabled windows are visibly
marked from the Chrome toolbar. */
async function updateActionIndicatorForTab(tabId: number): Promise<void> {
  await updateActionIndicatorForTabBadge(tabId, state, chrome, badgeDependencies);
}

async function isAccessRequestedTab(tabId: number): Promise<boolean> {
  return isAccessRequestedTabBadge(tabId, state, chrome);
}

async function openRequestedAccessUi(target: ResolvedTabTarget): Promise<void> {
  await openRequestedAccessUiUi(target, state, chrome, {
    getCurrentTabState,
    getTabState,
  });
}

async function getRequestedAccessPopupPlacement(
  targetWindowId: number,
  popupWidth: number
): Promise<Pick<chrome.windows.UpdateInfo, 'left' | 'top'> | null> {
  return getRequestedAccessPopupPlacementUi(targetWindowId, popupWidth, chrome);
}

function getUiSurfaceFromPortName(portName: string): 'popup' | 'sidepanel' | null {
  return getUiSurfaceFromPortNameUi(portName);
}

/** Forward a response to the connected native host if it is present. Falls back
to the still-stabilizing port so requests that arrive right after a
(re)connect are answered instead of silently dropped. */
function reply(response: BridgeResponse): void {
  const port = activeNativePort();
  if (!port) {
    return;
  }
  try {
    port.postMessage(response);
  } catch (error) {
    reportAsyncError(error);
  }
}

/** Broadcast a UI event to all connected extension surfaces. */
function broadcastUi(message: Record<string, unknown>): void {
  broadcastUiUi(state, message);
}

/** Publish the current connection/session snapshot to the popup and side panel. */
async function emitUiState(): Promise<void> {
  await accessStateInitialization;
  await emitUiStateUi(state, {
    refreshSetupStatus,
    getTabState,
    getCurrentTabState,
    setWindowEnabled,
    setCurrentWindowEnabled,
    handleSetupInstallAction,
    getAgentTabState,
    moveAgentToTab,
  });
}

/** Publish the current connection and tab snapshot to one UI surface. */
async function emitUiStateForPort(port: chrome.runtime.Port): Promise<void> {
  await accessStateInitialization;
  await emitUiStateForPortUi(state, port, {
    refreshSetupStatus,
    getTabState,
    getCurrentTabState,
    setWindowEnabled,
    setCurrentWindowEnabled,
    handleSetupInstallAction,
    getAgentTabState,
    moveAgentToTab,
  });
}

/** Handle commands coming from the popup or side panel. */
async function handleUiMessage(
  port: chrome.runtime.Port,
  message: Record<string, unknown>
): Promise<void> {
  await accessStateInitialization;
  await handleUiMessageUi(state, port, message, {
    retryNativeConnection,
    refreshSetupStatus,
    getTabState,
    getCurrentTabState,
    setWindowEnabled,
    setCurrentWindowEnabled,
    handleSetupInstallAction,
    getAgentTabState,
    moveAgentToTab,
    requestWindowAction: windowActions.request,
    clearActionLogForTab,
    updateAccessSettings: accessSettings.update,
  });
}

/** Describe recently targeted tabs in their left-to-right browser window order. */
async function getAgentTabState(
  windowId: number,
  currentTabId: number
): Promise<import('./background-ui.js').AgentTabUiState[]> {
  const leases = await agentTabs.listRecentTabs();
  const tabIds = [
    ...new Set(leases.filter((entry) => entry.windowId === windowId).map((entry) => entry.tabId)),
  ];
  const lastActivityByTab = new Map(leases.map((entry) => [entry.tabId, entry.lastUsedAt]));

  const actionCounts: Map<number, number> = new Map();
  for (const entry of state.actionLog) {
    if (entry.tabId !== null && entry.method !== 'health.ping') {
      actionCounts.set(entry.tabId, (actionCounts.get(entry.tabId) ?? 0) + 1);
    }
  }
  const tabs = await Promise.all(
    tabIds.map(async (tabId) => {
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab.windowId !== windowId) return null;
        return { ...tab, id: tabId };
      } catch {
        return null;
      }
    })
  );
  return tabs
    .filter((tab) => tab !== null)
    .sort(
      (left, right) =>
        (left.index ?? Number.MAX_SAFE_INTEGER) - (right.index ?? Number.MAX_SAFE_INTEGER) ||
        left.id - right.id
    )
    .map((tab) => ({
      tabId: tab.id,
      title: tab.title ?? '',
      ...(tab.favIconUrl ? { favIconUrl: tab.favIconUrl } : {}),
      isCurrent: tab.id === currentTabId,
      actionCount: actionCounts.get(tab.id) ?? 0,
      lastActivityAt: lastActivityByTab.get(tab.id) ?? 0,
    }));
}

/** Redirect every agent session in the tab's window to that tab. This is the
user's explicit way to point an agent somewhere else, since merely switching
tabs no longer moves it. */
async function moveAgentToTab(tabId: number): Promise<void> {
  if (!state.enabledWindow) return;
  const tab = await chrome.tabs.get(tabId);
  if (!isGrantedTab(state, tabId, tab.windowId)) return;
  await agentTabs.rebindWindow(tab.windowId, tabId);
  await syncWorkingTabIndicators();
  await agentGroups.sync();
  await emitUiState();
}

/** Configure and open the side panel for a single tab so the panel is attached
to the current tab instead of acting like a window-global surface. */
async function openSidePanelForTab(tabId: number, windowId: number): Promise<void> {
  await openSidePanelForTabUi(tabId, windowId, chrome, SIDEPANEL_PATH);
}

export {
  clearEnabledWindowIfGone,
  clearTabBridgeState,
  clearWindowBridgeState,
  disableWindowAccess,
  enrichBridgeResponse,
  getContentScriptTimeout,
  getCurrentTabState,
  getRequestedAccessPopupPlacement,
  getTabState,
  getUiSurfaceFromPortName,
  getStateForTest,
  isAccessRequestedTab,
  isAccessRequestedWindow,
  isTabEnabled,
  isWindowEnabled,
  normalizeActionLogEntry,
  normalizeActionLogSource,
  normalizeSetupInstallAction,
  isNumber,
  isRecoverableInstrumentationError,
  isRestrictedScriptingError,
  clearRequestedAccessPopupWindow,
  clearRequestedAccessWindow,
  getSetupInstallKey,
  getSetupActionMethodLabel,
  getSetupActionTargetLabel,
  getSetupActionStartSummary,
  getSetupActionSuccessSummary,
  getSetupActionErrorSummary,
  reportAsyncError,
  rollbackAllPatchesForTab,
  scheduleNativeReconnect,
  toFailureResponse,
  updateActionIndicatorForTab,
};
