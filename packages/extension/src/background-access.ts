import { BridgeError, ERROR_CODES } from '../../../protocol/src/index.js';

/** Capture authorization before an await; title-only updates keep it valid. */
export function captureWindowGrant(state: EnabledWindowContainer): () => void {
  const captured = state.enabledWindow ? { ...state.enabledWindow } : null;
  return () => {
    if (!sameWindowGrant(captured, state.enabledWindow)) {
      throw new BridgeError(
        ERROR_CODES.ACCESS_DENIED,
        'Window access changed during the operation.',
        {
          reason: 'window_access_changed',
        }
      );
    }
  };
}

/** Metadata updates preserve a grant; revocation or re-enabling does not. */
export function sameWindowGrant(
  captured: EnabledWindowState | null,
  current: EnabledWindowState | null
) {
  return Boolean(
    captured &&
    current &&
    captured.windowId === current.windowId &&
    captured.tabId === current.tabId &&
    captured.enabledAt === current.enabledAt
  );
}

export type EnabledWindowState = {
  windowId: number;
  title: string;
  enabledAt: number;
  tabId?: number;
  /** Kept when access is renewed, which changes `enabledAt`. */
  captureOwner?: number;
};

/** Identifies the uninterrupted access that pages record for. */
export function getCaptureOwner(grant: EnabledWindowState): number {
  return grant.captureOwner ?? grant.enabledAt;
}

export function isGrantedTab(
  state: {
    enabledWindow: { windowId: number; enabledAt?: number; tabId?: number } | null;
    aiCreatedTabs?: Record<string, { windowId: number; enabledAt: number }>;
    inheritedTabs?: Record<string, { windowId: number; enabledAt: number }>;
  },
  tabId: number,
  windowId: number
): boolean {
  const grant = state.enabledWindow;
  if (!grant || grant.windowId !== windowId) return false;
  if (grant.tabId === undefined || grant.tabId === tabId) return true;
  return [state.aiCreatedTabs?.[String(tabId)], state.inheritedTabs?.[String(tabId)]].some(
    (owner) => owner?.windowId === windowId && owner.enabledAt === grant.enabledAt
  );
}

export type EnabledWindowContainer = { enabledWindow: EnabledWindowState | null };

export type AccessStatus = {
  enabled: boolean;
  windowId: number | null;
  routeTabId: number | null;
  routeReady: boolean;
  routeUrl: string;
  reason:
    | 'enabled'
    | 'access_disabled'
    | 'enabled_window_missing'
    | 'no_routable_active_tab'
    | 'restricted_page';
};

export function normalizeStoredEnabledWindow(
  value: unknown,
  now: () => number = Date.now
): EnabledWindowState | null {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const candidate = value as Record<string, unknown>;
  const windowId = Number(candidate.windowId);
  if (!Number.isFinite(windowId) || windowId <= 0) {
    return null;
  }
  if (
    candidate.tabId !== undefined &&
    (!Number.isSafeInteger(candidate.tabId) || Number(candidate.tabId) <= 0)
  )
    return null;

  return {
    windowId,
    title: typeof candidate.title === 'string' ? candidate.title : '',
    enabledAt: Number(candidate.enabledAt) || now(),
    ...(Number.isSafeInteger(candidate.tabId) && Number(candidate.tabId) > 0
      ? { tabId: Number(candidate.tabId) }
      : {}),
    ...(Number.isSafeInteger(candidate.captureOwner)
      ? { captureOwner: Number(candidate.captureOwner) }
      : {}),
  };
}

/** Restore a previously-enabled window from session storage. */
export async function restoreEnabledWindowState({
  chrome,
  state,
  storageKey,
  sendAccessUpdate,
  now = Date.now,
}: {
  chrome: { storage: { session: { get: (key: string) => Promise<Record<string, unknown>> } } };
  state: EnabledWindowContainer;
  storageKey: string;
  sendAccessUpdate: (enabled: boolean) => void;
  now?: () => number;
}): Promise<void> {
  const stored = await chrome.storage.session.get(storageKey);
  const enabledWindow = normalizeStoredEnabledWindow(stored[storageKey], now);
  state.enabledWindow = enabledWindow;
  if (enabledWindow) {
    sendAccessUpdate(true);
  }
}

/** Build a compact access-status payload for health and doctor flows. */
export async function getAccessStatus({
  chrome,
  state,
  clearEnabledWindowIfGone,
  isRestrictedAutomationUrl,
}: {
  chrome: {
    windows: { get: (windowId: number) => Promise<unknown> };
    tabs: {
      query: (query: {
        active?: boolean;
        windowId: number;
      }) => Promise<Array<{ id?: number; url?: unknown }>>;
    };
  };
  state: EnabledWindowContainer;
  clearEnabledWindowIfGone: () => Promise<boolean>;
  isRestrictedAutomationUrl: (url: string) => boolean;
}): Promise<AccessStatus> {
  const off = (reason: 'access_disabled' | 'enabled_window_missing') => ({
    enabled: false,
    windowId: null,
    routeTabId: null,
    routeReady: false,
    routeUrl: '',
    reason,
  });
  const on = (windowId: number) => ({
    enabled: true,
    windowId,
    routeTabId: null,
    routeReady: false,
    routeUrl: '',
    reason: 'no_routable_active_tab' as const,
  });
  // Access may end or change during a lookup. Start over then, so that an answer
  // never describes a tab that access has moved on from.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const access = state.enabledWindow;
    if (!access) return off('access_disabled');
    try {
      await chrome.windows.get(access.windowId);
    } catch {
      if (await clearEnabledWindowIfGone()) return off('enabled_window_missing');
    }
    if (!sameWindowGrant(access, state.enabledWindow)) continue;
    const tabs = await chrome.tabs.query({
      ...(access.tabId === undefined ? { active: true } : {}),
      windowId: access.windowId,
    });
    if (!sameWindowGrant(access, state.enabledWindow)) continue;

    const tab = access.tabId === undefined ? tabs[0] : tabs.find((tab) => tab.id === access.tabId);
    if (!tab?.id || typeof tab.url !== 'string') return on(access.windowId);
    const restricted = isRestrictedAutomationUrl(tab.url);
    return {
      enabled: true,
      windowId: access.windowId,
      routeTabId: tab.id,
      routeReady: !restricted,
      routeUrl: tab.url,
      reason: restricted ? 'restricted_page' : 'enabled',
    };
  }
  return state.enabledWindow ? on(state.enabledWindow.windowId) : off('access_disabled');
}
