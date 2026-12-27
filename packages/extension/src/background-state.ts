import {
  BridgeError,
  ERROR_CODES,
  createFailure,
  normalizeBridgeCaller,
  sanitizeIncidentalText,
  sanitizeIncidentalUrl,
  sanitizeIncidentalValue,
} from '../../../protocol/src/index.js';
import {
  getErrorMessage,
  getErrorMessageWithCauses,
  normalizeRuntimeErrorMessage,
} from './background-helpers.js';
import { DEFAULT_ACCESS_SETTINGS } from './access-settings.js';
import { transportTokens } from '../../../protocol/src/payload-cost.js';
import { canReportEstimates, normalizeTokenEstimate } from './activity-estimates.js';

export type BridgeRequest = import('../../../protocol/src/types.js').BridgeRequest;
export type BridgeResponse = import('../../../protocol/src/types.js').BridgeResponse;
export type ErrorCode = import('../../../protocol/src/types.js').ErrorCode;

export type EnabledWindowState = import('./background-access.js').EnabledWindowState;

export type ResolvedTabTarget = {
  tabId: number;
  windowId: number;
  title: string;
  url: string;
};

export type AccessRequestContext = {
  windowId: number;
  tabId: number;
  source: 'cli' | 'mcp' | null;
  mcpEra?: import('../../../protocol/src/types.js').McpProtocolEra | null;
  intent: import('../../../protocol/src/types.js').AccessIntent;
  title: string;
  origin: string | null;
};

export type ActionLogEntry = {
  id: string;
  at: number;
  method: string;
  pingKind?: 'diagnostic' | 'lightweight';
  source: string;
  mcpEra?: import('../../../protocol/src/types.js').McpProtocolEra | null;
  caller?: import('../../../protocol/src/types.js').BridgeCaller;
  tabId: number | null;
  url: string;
  ok: boolean;
  summary: string;
  responseBytes: number;
  /** Transport units only, including inline bytes. */
  approxTokens: number;
  estimatedTextTokens?: number;
  estimatedImageTokens?: number;
  costClass: 'cheap' | 'moderate' | 'heavy' | 'extreme';
  imageBytes: number;
  summaryBytes: number;
  summaryTokens: number;
  summaryCostClass: 'cheap' | 'moderate' | 'heavy' | 'extreme';
  debuggerBacked: boolean;
  overBudget: boolean;
  hasScreenshot: boolean;
  nodeCount: number | null;
  continuationHint: string | null;
  severity?: 'info' | 'warning';
  sensitiveAccess?: {
    source: 'local_storage' | 'session_storage' | 'response_body' | 'indexeddb';
    category: 'storage_value' | 'response_body' | 'indexeddb_record';
    keyLength: number;
  } | null;
};

export type CurrentTabState = {
  tabId: number;
  windowId: number;
  title: string;
  url: string;
  enabled: boolean;
  accessScope?: 'tab';
  accessRequested: boolean;
  restricted: boolean;
  accessRequestContext?: AccessRequestContext;
};

export type TabChangeInfo = {
  status?: string;
  title?: string;
  url?: string;
};

export type UiPortState = {
  scopeTabId: number | null;
  scopeWindowId?: number | null;
  surface: 'popup' | 'sidepanel';
};

export type SetupInstallAction = {
  action?: 'install' | 'uninstall';
  kind: 'mcp' | 'skill';
  target: string;
};

export type DaemonProxyStatus = {
  enabled: boolean;
  endpoint: string | null;
};

export type ExtensionState = {
  nativePort: chrome.runtime.Port | null;
  pendingNativePort: chrome.runtime.Port | null;
  nativeHostVersion: string | null;
  nativeUpdateSupported?: boolean;
  nativeUpdateFailed?: boolean;
  nativeHostVersionRequestId: string | null;
  daemonProxy: DaemonProxyStatus | null;
  enabledWindow: EnabledWindowState | null;
  accessSettings: import('./access-settings.js').AccessSettings;
  accessSettingsRevision: string;
  /** Tabs created through tabs.create, with their idle TTL (0: the user asked for the tab; never auto-closed). */
  aiCreatedTabs: Record<string, import('./background-idle-tabs.js').OwnedTabRecord>;
  pendingTabCreations: Set<import('./background-tabs.js').TabReservation>;
  inheritedTabs: Record<string, { windowId: number; enabledAt: number }>;
  otherEnabledWindows?: import('../../../protocol/src/window-access.js').BrowserWindowAccess[];
  requestedAccessWindowId: number | null;
  requestedAccessContext?: AccessRequestContext | null;
  requestedAccessPopupWindowId: number | null;
  nativeReconnectAttempts: number;
  nativeDisconnectTimes: number[];
  nativeUnstable: boolean;
  /** Why the native host last disconnected, until a connection is stable again. */
  nativeError: string | null;
  actionLog: ActionLogEntry[];
  uiPorts: Map<chrome.runtime.Port, UiPortState>;
  setupStatus: SetupStatus | null;
  setupStatusPending: boolean;
  setupStatusPendingRequestId: string | null;
  setupStatusUpdatedAt: number;
  setupStatusError: string | null;
  setupStatusTimeoutId: ReturnType<typeof setTimeout> | null;
  setupInstallPendingRequestId: string | null;
  setupInstallPendingAction: SetupInstallAction | null;
  setupInstallPendingKey: string | null;
  setupInstallError: string | null;
  workingTabIds?: Set<number>;
};

export type SetupStatus = import('../../../protocol/src/types.js').SetupStatus;

/** The port bridge replies and mutations go to: the stable port, or the one
still inside its 500 ms stability window. Replies already use the pending
port, so every sender must too, or work fails right after a reconnect. */
export function getActiveNativePort(state: {
  nativePort: chrome.runtime.Port | null;
  pendingNativePort: chrome.runtime.Port | null;
}): chrome.runtime.Port | null {
  return state.nativePort ?? state.pendingNativePort;
}

export function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export { NATIVE_APP_NAME } from './install-targets.js';
export const CONTENT_SCRIPT_TIMEOUT_MS = 5_000;
// Each tab owns this many entries; activity elsewhere must not evict its history.
export const MAX_ACTION_LOG_ENTRIES = 50;
export const ENABLED_WINDOW_STORAGE_KEY = 'enabledWindow';
export const ACTION_LOG_STORAGE_KEY = 'actionLog';
export const SIDEPANEL_PATH = 'ui/sidepanel.html';
export const POPUP_PATH = 'ui/popup.html';
export const ENABLED_BADGE_TEXT = 'AI';
export const ACCESS_REQUEST_BADGE_TEXT = '!';
export const RESTRICTED_BADGE_TEXT = '!';
export const WORKING_BADGE_TEXT = 'AI';
export const DEBUGGER_PROTOCOL_VERSION = '1.3';
/** Idle time before a tab's debugger session detaches. Chrome shows or hides its
debugging infobar in every window on each attach and detach, which resizes the
viewports of unrelated pages, so sessions outlive the pauses between agent steps. */
export const DEBUGGER_IDLE_DETACH_MS = 60_000;
export const SETUP_STATUS_STALE_MS = 30_000;
export const SETUP_STATUS_TIMEOUT_MS = 5_000;
export const ACCESS_DENIED_WINDOW_OFF = 'Browser Bridge is off for this window.';
export const ACCESS_DENIED_REASON_WINDOW_OFF = 'window_access_off';
export const ACCESS_DENIED_REASON_WINDOW_GONE = 'window_access_gone';
export const ACCESS_DENIED_TAB_CLOSE = 'tabs.close only works inside the enabled window.';
export const KEEPALIVE_ALARM_NAME = 'bb-keepalive';
export const NATIVE_RECONNECT_BASE_MS = 2_000;
/** First reconnect after a stable connection: almost immediate. */
export const NATIVE_RECONNECT_IMMEDIATE_MS = 50;
export const NATIVE_RECONNECT_MAX_MS = 30_000;
export const NATIVE_SETUP_POLL_MS = 10_000;
export const NATIVE_SETUP_IDLE_POLL_MS = 5 * 60_000;
export const NATIVE_SETUP_RETRY_ALARM = 'bb-native-setup-retry';
export const NATIVE_SETUP_COPY_BOOST_MS = 60_000;
export const NATIVE_FLAP_WINDOW_MS = 60_000;
export const NATIVE_FLAP_THRESHOLD = 3;

/** Create a fresh extension state object. Called once by the background
orchestrator so each dynamic import in tests gets its own state. */
export function createExtensionState(): ExtensionState {
  return {
    nativePort: null,
    pendingNativePort: null,
    nativeHostVersion: null,
    nativeUpdateSupported: false,
    nativeHostVersionRequestId: null,
    daemonProxy: null,
    enabledWindow: null,
    accessSettings: { ...DEFAULT_ACCESS_SETTINGS },
    accessSettingsRevision: crypto.randomUUID(),
    aiCreatedTabs: {},
    pendingTabCreations: new Set(),
    inheritedTabs: {},
    otherEnabledWindows: [],
    requestedAccessWindowId: null,
    requestedAccessContext: null,
    requestedAccessPopupWindowId: null,
    nativeReconnectAttempts: 0,
    nativeDisconnectTimes: [],
    nativeUnstable: false,
    nativeError: null,
    actionLog: [],
    uiPorts: new Map(),
    setupStatus: null,
    setupStatusPending: false,
    setupStatusPendingRequestId: null,
    setupStatusUpdatedAt: 0,
    setupStatusError: null,
    setupStatusTimeoutId: null,
    setupInstallPendingRequestId: null,
    setupInstallPendingAction: null,
    setupInstallPendingKey: null,
    setupInstallError: null,
    workingTabIds: new Set(),
  };
}

let _state: ExtensionState | null = null;

/** Return the shared extension state, initializing it on first access.
The background orchestrator should call {@link setExtensionState} during
startup so the module-level functions (appendActionLogEntry, etc.) operate
on the correct state instance. */
export function getExtensionState(): ExtensionState {
  if (!_state) {
    _state = createExtensionState();
  }
  return _state;
}

/** Install the extension state singleton. Called once by the background
orchestrator after creating a fresh state via {@link createExtensionState}. */
export function setExtensionState(newState: ExtensionState) {
  _state = newState;
}

export function normalizeActionLogSource(source: unknown): string {
  return source === 'cli' || source === 'mcp' ? source : '';
}

export function normalizeActionLogMcpEra(
  source: unknown,
  mcpEra: unknown
): import('../../../protocol/src/types.js').McpProtocolEra | null {
  return source === 'mcp' && (mcpEra === 'legacy' || mcpEra === 'modern') ? mcpEra : null;
}

export function normalizeActionLogEntry(entry: unknown): ActionLogEntry | null {
  if (!entry || typeof entry !== 'object') {
    return null;
  }

  const candidate = entry as Record<string, unknown>;
  if (typeof candidate.id !== 'string' || typeof candidate.method !== 'string') {
    return null;
  }
  const source = normalizeActionLogSource(candidate.source);
  const caller = source ? normalizeBridgeCaller(candidate.caller) : undefined;
  const responseBytes = Number(candidate.responseBytes) || 0;

  return {
    id: candidate.id,
    at: Number(candidate.at) || 0,
    method: candidate.method,
    ...(candidate.method === 'health.ping' &&
    (candidate.pingKind === 'diagnostic' || candidate.pingKind === 'lightweight')
      ? { pingKind: candidate.pingKind }
      : {}),
    source,
    mcpEra: normalizeActionLogMcpEra(source, candidate.mcpEra),
    ...(caller ? { caller } : {}),
    tabId:
      typeof candidate.tabId === 'number' &&
      Number.isSafeInteger(candidate.tabId) &&
      candidate.tabId > 0
        ? candidate.tabId
        : null,
    url: typeof candidate.url === 'string' ? sanitizeIncidentalUrl(candidate.url) : '',
    ok: candidate.ok === true,
    summary: typeof candidate.summary === 'string' ? sanitizeIncidentalText(candidate.summary) : '',
    responseBytes,
    approxTokens: transportTokens(responseBytes),
    ...(canReportEstimates(candidate.method) && !candidate.sensitiveAccess
      ? normalizeTokenEstimate(candidate)
      : null),
    costClass:
      candidate.costClass === 'moderate' ||
      candidate.costClass === 'heavy' ||
      candidate.costClass === 'extreme'
        ? candidate.costClass
        : 'cheap',
    imageBytes: Number(candidate.imageBytes) || 0,
    summaryBytes: Number(candidate.summaryBytes) || 0,
    summaryTokens: Number(candidate.summaryTokens) || 0,
    summaryCostClass:
      candidate.summaryCostClass === 'moderate' ||
      candidate.summaryCostClass === 'heavy' ||
      candidate.summaryCostClass === 'extreme'
        ? candidate.summaryCostClass
        : 'cheap',
    debuggerBacked: candidate.debuggerBacked === true,
    overBudget: candidate.overBudget === true,
    hasScreenshot: candidate.hasScreenshot === true,
    nodeCount: typeof candidate.nodeCount === 'number' ? candidate.nodeCount : null,
    continuationHint:
      typeof candidate.continuationHint === 'string' ? candidate.continuationHint : null,
    severity: candidate.severity === 'warning' ? 'warning' : 'info',
    sensitiveAccess:
      candidate.sensitiveAccess && typeof candidate.sensitiveAccess === 'object'
        ? normalizeSensitiveAccess(candidate.sensitiveAccess)
        : null,
  };
}

function normalizeSensitiveAccess(value: object) {
  const candidate = value as Record<string, unknown>;
  if (candidate.source === 'response_body') {
    return {
      source: 'response_body' as const,
      category: 'response_body' as const,
      keyLength: 0,
    };
  }
  if (candidate.source === 'indexeddb')
    return { source: 'indexeddb' as const, category: 'indexeddb_record' as const, keyLength: 0 };
  if (candidate.source !== 'local_storage' && candidate.source !== 'session_storage') {
    return null;
  }
  return {
    source: candidate.source as 'local_storage' | 'session_storage',
    category: 'storage_value' as 'storage_value',
    keyLength:
      typeof candidate.keyLength === 'number' && Number.isFinite(candidate.keyLength)
        ? Math.max(0, Math.trunc(candidate.keyLength))
        : 0,
  };
}

/** Check whether the user explicitly enabled bridge communication for a given
window. */
export function isWindowEnabled(windowId: number): boolean {
  return getExtensionState().enabledWindow?.windowId === windowId;
}

export function isAccessRequestedWindow(windowId: number): boolean {
  return getExtensionState().requestedAccessWindowId === windowId;
}

export function clearRequestedAccessWindow(windowId: number | null = null): void {
  const state = getExtensionState();
  if (windowId == null || state.requestedAccessWindowId === windowId) {
    state.requestedAccessWindowId = null;
    state.requestedAccessContext = null;
  }
}

export function clearRequestedAccessPopupWindow(windowId: number | null = null): void {
  const state = getExtensionState();
  if (windowId == null || state.requestedAccessPopupWindowId === windowId) {
    state.requestedAccessPopupWindowId = null;
  }
}

/** Map thrown runtime errors to structured bridge failures. */
export function toFailureResponse(request: BridgeRequest, error: unknown): BridgeResponse {
  if (error instanceof BridgeError) {
    return createFailure(
      request.id,
      error.code,
      sanitizeIncidentalText(error.message),
      sanitizeIncidentalValue(error.details),
      {
        method: request.method,
      }
    );
  }

  if (error && typeof error === 'object') {
    const structured = error as { code?: unknown; message?: unknown; details?: unknown };
    const knownErrorCodes = Object.values(ERROR_CODES) as string[];
    if (
      typeof structured.code === 'string' &&
      knownErrorCodes.includes(structured.code) &&
      typeof structured.message === 'string'
    ) {
      return createFailure(
        request.id,
        structured.code as ErrorCode,
        sanitizeIncidentalText(structured.message),
        sanitizeIncidentalValue(structured.details ?? null),
        { method: request.method }
      );
    }
  }

  const message = normalizeRuntimeErrorMessage(getErrorMessage(error));
  const knownErrorCodes = Object.values(ERROR_CODES) as string[];

  const code: ErrorCode = knownErrorCodes.includes(message)
    ? (message as ErrorCode)
    : message === 'Element reference is stale.'
      ? ERROR_CODES.ELEMENT_STALE
      : ERROR_CODES.INTERNAL_ERROR;

  return createFailure(request.id, code, sanitizeIncidentalText(message), null, {
    method: request.method,
  });
}

export function isWindowAccessDeniedResponse(response: BridgeResponse): boolean {
  if (response.ok || response.error.code !== ERROR_CODES.ACCESS_DENIED) {
    return false;
  }
  if (response.error.message === ACCESS_DENIED_WINDOW_OFF) {
    return true;
  }
  const details = response.error.details;
  if (!details || typeof details !== 'object') {
    return false;
  }
  const reason = Reflect.get(details, 'reason');
  return reason === ACCESS_DENIED_REASON_WINDOW_OFF || reason === ACCESS_DENIED_REASON_WINDOW_GONE;
}

/** Keep fire-and-forget async listener failures out of the browser's uncaught
promise surface so extension errors stay actionable and structured. */
export function reportAsyncError(error: unknown): void {
  if (normalizeRuntimeErrorMessage(getErrorMessage(error)) === ERROR_CODES.TAB_MISMATCH) {
    return;
  }
  console.error(sanitizeIncidentalText(getErrorMessageWithCauses(error)));
}

/** Expose the live module state to tests that need to seed or inspect routing,
access-request, or instrumentation state directly. */
export function getStateForTest(): ExtensionState {
  return getExtensionState();
}
