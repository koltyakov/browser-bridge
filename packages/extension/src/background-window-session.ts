import { BridgeError, ERROR_CODES } from '../../../protocol/src/index.js';
import {
  getCaptureOwner,
  isGrantedTab,
  normalizeStoredEnabledWindow,
  restoreEnabledWindowState,
  sameWindowGrant,
} from './background-access.js';
import { syncEarlyConsoleCapture } from './background-console.js';
import { getMainWorldInstrumentationKey } from './background-main-world-instrumentation.js';
import { isScriptingTimeout, settlesWithin } from './background-scripting.js';

/** Chrome clamps alarm periods below 30 seconds in packed extensions. */
const KEEPALIVE_PERIOD_MINUTES = 0.5;
import { getErrorMessage } from './background-helpers.js';
import {
  ENABLED_WINDOW_STORAGE_KEY,
  KEEPALIVE_ALARM_NAME,
  clearRequestedAccessWindow,
  isNumber,
  reportAsyncError,
} from './background-state.js';

export type CurrentTabState = import('./background-state.js').CurrentTabState;
export type ExtensionState = import('./background-state.js').ExtensionState;
export type TabChangeInfo = import('./background-state.js').TabChangeInfo;
type TabRemoval = { windowId: number; isWindowClosing: boolean };

export type WindowSessionControllerDeps = {
  sendAccessUpdate: (enabled: boolean) => void;
  injectContentScriptsForWindow: (windowId: number) => Promise<void>;
  primeTabConsoleCapture: (
    tabId: number,
    chrome: typeof globalThis.chrome,
    resetBuffer?: boolean,
    mayStart?: (tabId: number) => boolean,
    grant?: import('./background-access.js').EnabledWindowState | null
  ) => Promise<void>;
  ensureContentScript?: (tabId: number) => Promise<void>;
  clearWindowBridgeState: (
    windowId: number,
    grant?: import('./background-access.js').EnabledWindowState
  ) => Promise<void>;
  /** Clean up tabs that were sent capture and have no access, wherever they are. */
  clearStrayTabs?: () => Promise<void>;
  cancelNavigationWaitsForWindow: (windowId: number) => void;
  appendActionLogEntry: (entry: {
    method: string;
    tabId?: number | null;
    url?: string;
    ok: boolean;
    summary: string;
  }) => Promise<void>;
  refreshActionIndicators: () => Promise<void>;
  updateActionIndicatorForTab: (tabId: number) => Promise<void>;
  emitUiState: () => Promise<void>;
  isRestrictedAutomationUrl: (url: string) => boolean;
};

/** Keep enabled-window lifecycle and current-tab UI state out of the main
background worker so the worker can focus on request orchestration. */
export function createWindowSessionController(
  state: ExtensionState,
  chrome: typeof globalThis.chrome,
  deps: WindowSessionControllerDeps
): {
  restoreEnabledWindow: () => Promise<void>;
  restoreEnabledWindowAfterUpdate: () => Promise<void>;
  clearEnabledWindowOnBrowserStartup: () => Promise<void>;
  primeEnabledWindowInstrumentation: () => Promise<void>;
  clearEnabledWindowIfGone: () => Promise<boolean>;
  getCurrentTabState: (windowId?: number | null) => Promise<CurrentTabState | null>;
  getTabState: (tabId: number | null) => Promise<CurrentTabState | null>;
  setCurrentWindowEnabled: (enabled: boolean) => Promise<void>;
  disableWindowAccess: (windowId: number, enabledAt: number) => Promise<void>;
  setWindowEnabled: (
    windowId: number,
    title: string,
    enabled: boolean,
    context?: { tabId: number; url: string; scope?: 'tab' }
  ) => Promise<void>;
  /** The access a tab has in this window, or is about to get. */
  getTabGrant: (
    tabId: number,
    windowId: number
  ) => import('./background-access.js').EnabledWindowState | null;
  /** Whether tabs that leave this window may take running capture along. That
   * includes a window access is being turned on or off for. */
  mayHoldCapture: (windowId: number) => boolean;
  /** Keep pending preparation from starting capture in a tab that left. */
  handleTabDetached: (tabId: number) => void;
  /** Return the pending grant only for a tab selected by its preparation. */
  handleTabAttached: (
    tabId: number,
    windowId: number
  ) => import('./background-access.js').EnabledWindowState | null;
  handleTabUpdated: (
    tabId: number,
    changeInfo: TabChangeInfo,
    tab: chrome.tabs.Tab
  ) => Promise<void>;
  handleTabRemoved: (tabId: number, removeInfo: TabRemoval) => Promise<void>;
} {
  let windowTransitionTail: Promise<void> = Promise.resolve();
  let browserStarting = false;
  /** Access being turned on, before it becomes the grant. */
  let pendingAccess: import('./background-access.js').EnabledWindowState | null = null;
  const pendingTabs = new Set<number>();
  /** The window access was just taken from, until its cleanup is done. */
  let clearingWindowId: number | null = null;
  /** Tabs that left a window during each running preparation. */
  const departures = new Map<Set<number>, number>();
  /** Told about every tab that closes while the target of new access is looked up. */
  const lookups = new Set<(tabId: number, removeInfo: TabRemoval) => void>();

  function pendingGrantFor(tabId: number, windowId: number) {
    return pendingAccess?.windowId === windowId && pendingTabs.has(tabId) ? pendingAccess : null;
  }

  function getTabGrant(tabId: number, windowId: number) {
    if (isGrantedTab(state, tabId, windowId)) return state.enabledWindow;
    return pendingGrantFor(tabId, windowId);
  }

  function mayHoldCapture(windowId: number): boolean {
    return (
      windowId === state.enabledWindow?.windowId ||
      windowId === pendingAccess?.windowId ||
      windowId === clearingWindowId
    );
  }

  function handleTabDetached(tabId: number): void {
    for (const departed of departures.keys()) departed.add(tabId);
  }

  function handleTabAttached(tabId: number, newWindowId: number) {
    for (const [departed, windowId] of departures) {
      if (windowId === newWindowId) departed.delete(tabId);
    }
    return pendingGrantFor(tabId, newWindowId);
  }

  /** Take the grant away and clean up after it. Tabs dragged out meanwhile are
missed by the cleanup, so moves out of this window stay tracked until the end. */
  async function endAccess(windowId: number, cleanup: () => Promise<void>): Promise<void> {
    clearingWindowId = windowId;
    state.enabledWindow = null;
    try {
      await cleanup();
    } finally {
      await deps.clearStrayTabs?.();
      clearingWindowId = null;
    }
  }

  /** A missing window can end access at any time, also while a grant is stored. */
  function announceAccess(): void {
    deps.sendAccessUpdate(state.enabledWindow !== null);
  }

  function enqueueWindowTransition(operation: () => Promise<void>): Promise<void> {
    const run = async () => {
      try {
        await operation();
      } finally {
        // However access ended, pages that load later must not record.
        if (!state.enabledWindow) await syncEarlyConsoleCapture(false, chrome);
      }
    };
    const pending = windowTransitionTail.then(run, run);
    windowTransitionTail = pending.catch(() => {});
    return pending;
  }

  async function persistEnabledWindow(): Promise<void> {
    const stored = { [ENABLED_WINDOW_STORAGE_KEY]: state.enabledWindow };
    await Promise.all([chrome.storage.local.set(stored), chrome.storage.session.set(stored)]);
  }

  async function clearStoredEnabledWindow(): Promise<void> {
    await Promise.all([
      chrome.storage.local.remove(ENABLED_WINDOW_STORAGE_KEY),
      chrome.storage.session.remove(ENABLED_WINDOW_STORAGE_KEY),
    ]);
  }

  function buildCurrentTabState(tab: chrome.tabs.Tab | null | undefined): CurrentTabState | null {
    if (!tab?.id || typeof tab.windowId !== 'number' || !tab.url) {
      return null;
    }

    return {
      tabId: tab.id,
      windowId: tab.windowId,
      title: tab.title ?? '',
      url: tab.url,
      enabled: isGrantedTab(state, tab.id, tab.windowId),
      ...(state.enabledWindow?.windowId === tab.windowId && state.enabledWindow.tabId !== undefined
        ? { accessScope: 'tab' as const }
        : {}),
      accessRequested: state.requestedAccessWindowId === tab.windowId,
      restricted: deps.isRestrictedAutomationUrl(tab.url),
      ...(state.requestedAccessWindowId === tab.windowId && state.requestedAccessContext
        ? { accessRequestContext: state.requestedAccessContext }
        : {}),
    };
  }

  async function restoreEnabledWindow(): Promise<void> {
    await enqueueWindowTransition(async () => {
      if (browserStarting) return;
      await restoreEnabledWindowState({
        chrome,
        state,
        storageKey: ENABLED_WINDOW_STORAGE_KEY,
        sendAccessUpdate(enabled) {
          if (!browserStarting) deps.sendAccessUpdate(enabled);
        },
      });
      if (browserStarting) {
        state.enabledWindow = null;
        return;
      }
      if (state.enabledWindow) {
        await persistEnabledWindow();
        // Chrome does not promise to keep alarms, and idle-tab cleanup runs
        // only on this one. Creating it again would restart its period.
        if (!(await chrome.alarms.get(KEEPALIVE_ALARM_NAME)))
          await chrome.alarms.create(KEEPALIVE_ALARM_NAME, {
            periodInMinutes: KEEPALIVE_PERIOD_MINUTES,
          });
      }
    });
  }

  /** Local grants are read only for an extension update, never ordinary startup. */
  async function restoreEnabledWindowAfterUpdate(): Promise<void> {
    await enqueueWindowTransition(async () => {
      if (browserStarting || state.enabledWindow) return;
      const stored = await chrome.storage.local.get(ENABLED_WINDOW_STORAGE_KEY);
      const access = normalizeStoredEnabledWindow(stored[ENABLED_WINDOW_STORAGE_KEY]);
      if (!access || browserStarting) return;
      // Nothing may use the grant before it is stored, nor come between this
      // check and the grant. From then on, handleTabRemoved can end it.
      await chrome.storage.session.set({ [ENABLED_WINDOW_STORAGE_KEY]: access });
      const found = await hasTarget(access);
      if (browserStarting) return;
      if (!found) {
        await clearStoredEnabledWindow();
        return;
      }
      state.enabledWindow = access;
      announceAccess();
      await syncEarlyConsoleCapture(true, chrome);
      await primeEnabledWindowInstrumentation();
      await chrome.alarms.create(KEEPALIVE_ALARM_NAME, {
        periodInMinutes: KEEPALIVE_PERIOD_MINUTES,
      });
      await deps.refreshActionIndicators();
      await deps.emitUiState();
    });
  }

  async function clearEnabledWindowOnBrowserStartup(): Promise<void> {
    // Set synchronously so an overlapping update cannot restore an old grant.
    browserStarting = true;
    try {
      await enqueueWindowTransition(async () => {
        const access = state.enabledWindow;
        const cleanup = async () => {
          deps.sendAccessUpdate(false);
          await clearStoredEnabledWindow();
          await syncEarlyConsoleCapture(false, chrome);
          try {
            if (access) {
              deps.cancelNavigationWaitsForWindow(access.windowId);
              await deps.clearWindowBridgeState(access.windowId, access);
            }
          } finally {
            await chrome.alarms.clear(KEEPALIVE_ALARM_NAME);
          }
        };
        await (access ? endAccess(access.windowId, cleanup) : cleanup());
      });
    } finally {
      // onStartup can run before the startup restore is queued. UI state
      // waits for that restore, which waits for this transition, so awaiting
      // it inside the transition would block every bridge request forever.
      await deps.refreshActionIndicators();
      await deps.emitUiState();
    }
  }

  async function listGrantedTabs({
    windowId,
    tabId,
  }: import('./background-access.js').EnabledWindowState): Promise<number[]> {
    const tabs = await chrome.tabs.query({ windowId }).catch((error: unknown) => {
      reportAsyncError(error);
      return [];
    });
    // A pending window selects its members here. A restored tab grant may
    // already include inherited tabs.
    return tabs.flatMap(({ id }) =>
      isNumber(id) && (tabId === undefined || isGrantedTab(state, id, windowId)) ? id : []
    );
  }

  /** Prepare granted pages so first requests are fast and console output is
kept from now on. Requests prepare their own tab anyway, so one sleeping or hung
tab must not hold up a grant or the transitions queued behind it.

Capture must not start once the wait is over: access may be off by then, and its
cleanup already sent. A script Chrome holds for a sleeping page is safe, because
it runs before any cleanup sent later. */
  async function preparePages(
    access: import('./background-access.js').EnabledWindowState,
    resetBuffer: boolean
  ): Promise<void> {
    let waiting = true;
    const departed = new Set<number>();
    departures.set(departed, access.windowId);
    const mayStart = (tabId: number) =>
      waiting &&
      !departed.has(tabId) &&
      (access === pendingAccess || sameWindowGrant(access, state.enabledWindow));
    const preparations: Array<Promise<void>> = [];
    const track = (preparation: Promise<void> | undefined) => {
      if (!preparation) return;
      preparations.push(
        preparation.catch((error: unknown) => {
          // A page that is still asleep has not failed.
          if (!isScriptingTimeout(error)) reportAsyncError(error);
        })
      );
    };
    if (access.tabId === undefined) track(deps.injectContentScriptsForWindow(access.windowId));
    // Chrome answers these two without the pages, so their time does not count.
    await getMainWorldInstrumentationKey(chrome).catch(() => {});
    // The tab the user picked needs no lookup. One that has left by then keeps
    // access from turning on. Other tabs join a grant only while it is on.
    const tabIds =
      access === pendingAccess && access.tabId !== undefined
        ? [access.tabId]
        : await listGrantedTabs(access);
    for (const tabId of tabIds) {
      if (access === pendingAccess) pendingTabs.add(tabId);
      track(deps.primeTabConsoleCapture(tabId, chrome, resetBuffer, mayStart, access));
      if (access.tabId !== undefined) track(deps.ensureContentScript?.(tabId));
    }
    await settlesWithin(Promise.all(preparations));
    waiting = false;
    departures.delete(departed);
  }

  /** Runs outside the transition queue when the worker starts. */
  async function primeEnabledWindowInstrumentation(): Promise<void> {
    const access = state.enabledWindow;
    // A single tab keeps what it logged while the worker was away.
    if (access) await preparePages(access, access.tabId === undefined);
  }

  async function isWindowGone(windowId: number): Promise<boolean> {
    try {
      await chrome.windows.get(windowId);
      return false;
    } catch (error) {
      const message = getErrorMessage(error).toLowerCase();
      if (
        message.includes('no window') ||
        message.includes('not found') ||
        message.includes('window closed')
      )
        return true;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 300);
    });
    return chrome.windows.get(windowId).then(
      () => false,
      () => true
    );
  }

  /** True when access ended because its window is gone. This takes the grant away
at once instead of in turn, and tells the daemon before the caller answers. It
does not wait for the rest of the cleanup, which may itself be waiting for the
recording, download or emulation whose access check called this. */
  async function clearEnabledWindowIfGone(): Promise<boolean> {
    const access = state.enabledWindow;
    if (!access || !(await isWindowGone(access.windowId))) return false;
    // Another window may have been given access since the lookup began.
    if (!sameWindowGrant(access, state.enabledWindow)) return state.enabledWindow === null;
    state.enabledWindow = null;
    deps.cancelNavigationWaitsForWindow(access.windowId);
    const announced = clearStoredEnabledWindow()
      .catch(reportAsyncError)
      .then(() => {
        deps.sendAccessUpdate(false);
        if (state.enabledWindow) deps.sendAccessUpdate(true);
      });
    const cleanup = announced
      .then(() => deps.clearWindowBridgeState(access.windowId, access))
      .catch(reportAsyncError)
      .then(() => deps.clearStrayTabs?.());
    // Changes that are queued from here on wait for the cleanup.
    void enqueueWindowTransition(async () => {
      await cleanup;
      if (!state.enabledWindow) await chrome.alarms.clear(KEEPALIVE_ALARM_NAME);
    }).catch(reportAsyncError);
    await announced;
    return true;
  }

  async function getCurrentTabState(windowId?: number | null): Promise<CurrentTabState | null> {
    const [activeTab] = await chrome.tabs.query({
      active: true,
      ...(windowId != null ? { windowId } : { lastFocusedWindow: true }),
    });
    return buildCurrentTabState(activeTab);
  }

  async function getTabState(tabId: number | null): Promise<CurrentTabState | null> {
    if (!tabId) {
      return null;
    }

    try {
      return buildCurrentTabState(await chrome.tabs.get(tabId));
    } catch {
      return null;
    }
  }

  async function setCurrentWindowEnabled(enabled: boolean): Promise<void> {
    const currentTab = await getCurrentTabState();
    if (!currentTab?.url) {
      throw new BridgeError(ERROR_CODES.TAB_MISMATCH, 'No active tab available');
    }

    await setWindowEnabled(currentTab.windowId, currentTab.title, enabled, {
      tabId: currentTab.tabId,
      url: currentTab.url,
    });
  }

  async function setWindowEnabled(
    windowId: number,
    title: string,
    enabled: boolean,
    context?: { tabId: number; url: string; scope?: 'tab' }
  ): Promise<void> {
    return enqueueWindowTransition(() =>
      applyWindowEnabledState(windowId, title, enabled, context)
    );
  }

  /** Revoke only the grant the user saw, not a window enabled after the click. */
  async function disableWindowAccess(windowId: number, enabledAt: number): Promise<void> {
    return enqueueWindowTransition(async () => {
      if (!state.enabledWindow) return;
      if (
        state.enabledWindow.windowId !== windowId ||
        state.enabledWindow.enabledAt !== enabledAt
      ) {
        throw new Error('Window access changed. Refresh the list and try again.');
      }
      await applyWindowEnabledState(windowId, state.enabledWindow.title, false, undefined);
    });
  }

  /** The user can close or move the target while its pages are prepared, or even
while Chrome is answering this. */
  async function hasTarget(
    access: import('./background-access.js').EnabledWindowState
  ): Promise<boolean> {
    let closed = false;
    const notice = (tabId: number, { windowId, isWindowClosing }: TabRemoval) => {
      if (windowId === access.windowId && (isWindowClosing || tabId === access.tabId))
        closed = true;
    };
    lookups.add(notice);
    try {
      if (access.tabId === undefined) await chrome.windows.get(access.windowId);
      else if ((await chrome.tabs.get(access.tabId)).windowId !== access.windowId) return false;
      return !closed;
    } catch {
      return false;
    } finally {
      lookups.delete(notice);
    }
  }

  async function applyWindowEnabledState(
    windowId: number,
    title: string,
    enabled: boolean,
    context: { tabId: number; url: string; scope?: 'tab' } | undefined
  ): Promise<void> {
    const confirmsAccessRequest = enabled && state.requestedAccessWindowId === windowId;
    if (enabled || state.requestedAccessWindowId === windowId) clearRequestedAccessWindow();
    const previousAccess = state.enabledWindow;
    const tabId = context?.scope === 'tab' ? context.tabId : undefined;
    const renews = previousAccess?.windowId === windowId && previousAccess.tabId === tabId;
    const access = {
      windowId,
      title,
      enabledAt: Math.max(Date.now(), (previousAccess?.enabledAt ?? 0) + 1),
      ...(tabId === undefined ? {} : { tabId }),
      // Pages go on recording through a renewal, also those it does not reach.
      ...(renews ? { captureOwner: getCaptureOwner(previousAccess) } : {}),
    };
    const previousWindowId = previousAccess?.windowId ?? null;
    const isSwitch = enabled && previousWindowId !== null && !renews;
    const isActiveDisable = !enabled && previousWindowId === windowId;
    const cleanupErrors: unknown[] = [];

    if (previousAccess && (isSwitch || isActiveDisable)) {
      await endAccess(previousAccess.windowId, async () => {
        deps.cancelNavigationWaitsForWindow(previousAccess.windowId);
        await clearStoredEnabledWindow();
        deps.sendAccessUpdate(false);
        if (isActiveDisable) await syncEarlyConsoleCapture(false, chrome);
        try {
          await deps.clearWindowBridgeState(previousAccess.windowId, previousAccess);
        } catch (error) {
          cleanupErrors.push(error);
        }
      });
    }

    if (enabled && cleanupErrors.length === 0) {
      pendingAccess = access;
      // Renewing access to a tab keeps what it logged so far.
      await preparePages(access, access.tabId === undefined || !state.enabledWindow);
      // Nothing may come between this check and the grant, so that closing
      // the target is noticed either here or by handleTabRemoved.
      const found = await hasTarget(access);
      pendingAccess = null;
      pendingTabs.clear();
      if (found) state.enabledWindow = access;
      // Otherwise access is off, unless it was already on for the same target,
      // and the pages that were prepared have to stop capturing.
      else if (!state.enabledWindow) await endAccess(windowId, async () => {});
    }
    const granted = state.enabledWindow === access;

    if (granted) {
      await persistEnabledWindow();
      await syncEarlyConsoleCapture(true, chrome);
      if (confirmsAccessRequest) {
        try {
          await deps.appendActionLogEntry({
            method: 'access.confirmed',
            tabId: context?.tabId ?? null,
            url: context?.url ?? '',
            ok: true,
            summary:
              access.tabId !== undefined
                ? 'Tab access request confirmed.'
                : 'Window access request confirmed.',
          });
        } catch (error) {
          // Activity persistence must never prevent access from being enabled.
          reportAsyncError(error);
        }
      }
    }

    try {
      await deps.refreshActionIndicators();
    } catch (error) {
      /* Badge updates can fail for closed or restricted tabs. */
      reportAsyncError(error);
    }
    await deps.emitUiState();

    if (granted) {
      announceAccess();
      await chrome.alarms.create(KEEPALIVE_ALARM_NAME, {
        periodInMinutes: KEEPALIVE_PERIOD_MINUTES,
      });
      return;
    }

    if (!enabled && !isActiveDisable) return;
    try {
      if (!state.enabledWindow) await chrome.alarms.clear(KEEPALIVE_ALARM_NAME);
    } catch (error) {
      reportAsyncError(error);
    }
    if (cleanupErrors.length) {
      throw new AggregateError(
        cleanupErrors,
        enabled
          ? 'Access remains off because cleanup of the previous session could not finish.'
          : 'Access is disabled, but some cleanup could not finish.'
      );
    }
    if (enabled)
      throw new BridgeError(
        ERROR_CODES.TAB_MISMATCH,
        'Access was not turned on because the tab or window closed or moved. Try again.'
      );
  }

  async function handleTabUpdated(
    tabId: number,
    changeInfo: TabChangeInfo,
    tab: chrome.tabs.Tab
  ): Promise<void> {
    // The window is labelled by its active tab. Background tabs that animate
    // their title (chat counters, timers) must not rewrite storage each tick.
    if (
      typeof changeInfo.title === 'string' &&
      state.enabledWindow &&
      tab.windowId === state.enabledWindow.windowId &&
      tab.active !== false &&
      changeInfo.title !== state.enabledWindow.title
    ) {
      const title = changeInfo.title;
      await enqueueWindowTransition(async () => {
        if (state.enabledWindow?.windowId !== tab.windowId) return;
        state.enabledWindow = { ...state.enabledWindow, title };
        await persistEnabledWindow();
        announceAccess();
      });
    }

    if (
      typeof changeInfo.url === 'string' ||
      typeof changeInfo.title === 'string' ||
      changeInfo.status === 'complete'
    ) {
      if (changeInfo.status === 'complete' && isGrantedTab(state, tabId, tab.windowId)) {
        await deps.primeTabConsoleCapture(tabId, chrome, false, undefined, state.enabledWindow);
      }
      await deps.updateActionIndicatorForTab(tabId);
      await deps.emitUiState();
    }
  }

  async function handleTabRemoved(tabId: number, removeInfo: TabRemoval): Promise<void> {
    for (const notice of lookups) notice(tabId, removeInfo);
    if (
      state.enabledWindow &&
      (removeInfo.isWindowClosing || state.enabledWindow.tabId === tabId) &&
      removeInfo.windowId === state.enabledWindow.windowId
    ) {
      await enqueueWindowTransition(async () => {
        if (state.enabledWindow?.windowId !== removeInfo.windowId) return;
        if (!removeInfo.isWindowClosing && state.enabledWindow.tabId !== tabId) return;
        const access = state.enabledWindow;
        await endAccess(access.windowId, async () => {
          await clearStoredEnabledWindow();
          deps.sendAccessUpdate(false);
          if (!removeInfo.isWindowClosing) {
            deps.cancelNavigationWaitsForWindow(removeInfo.windowId);
            await deps.clearWindowBridgeState(removeInfo.windowId, access);
            await chrome.alarms.clear(KEEPALIVE_ALARM_NAME);
          }
        });
      });
    }
    if (removeInfo.isWindowClosing && removeInfo.windowId === state.requestedAccessWindowId) {
      clearRequestedAccessWindow(removeInfo.windowId);
    }
    await deps.updateActionIndicatorForTab(tabId);
    await deps.emitUiState();
  }

  return {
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
  };
}
