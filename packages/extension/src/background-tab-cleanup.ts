/** Both are called as soon as cleanup starts, so that they pick what to clear
 * before anything newer can take its place. `detached` settles once the debugger
 * has let go of the tab. */
export type TabCleanupResource = {
  name: string;
  clear: (tabId: number, detached: Promise<void>) => void | Promise<unknown>;
  removed?: (tabId: number, detached: Promise<void>) => void | Promise<unknown>;
};

export type TabCleanupControllerDeps = {
  ensureContentScript: (tabId: number) => Promise<void>;
  sendTabMessage: (
    tabId: number,
    message: Record<string, unknown>,
    timeoutMs: number
  ) => Promise<unknown>;
  listFrames?: (tabId: number) => Promise<Array<{ frameId: number }>>;
  /** Frames to clean up when listing them fails. */
  knownFrames?: (tabId: number) => Array<{ frameId: number }>;
  clearFrames?: (tabId: number) => void;
  /** Roll back patches once a page that cannot answer now runs scripts again. */
  queuePatchRollback?: (tabId: number) => void;
  sendFrameMessage?: (
    tabId: number,
    frameId: number,
    message: Record<string, unknown>,
    timeoutMs: number
  ) => Promise<unknown>;
  disableConsoleInterceptor?: (tabId: number, chrome: typeof globalThis.chrome) => Promise<void>;
  disableNetworkInterceptor?: (tabId: number, chrome: typeof globalThis.chrome) => Promise<void>;
  readConsoleBuffer?: (
    tabId: number,
    clear: boolean,
    chrome: typeof globalThis.chrome
  ) => Promise<unknown>;
  readNetworkBuffer?: (
    tabId: number,
    clear: boolean,
    chrome: typeof globalThis.chrome
  ) => Promise<unknown>;
  beginDebuggerCleanup: (tabId: number) => Promise<() => void>;
  commitDebuggerCleanup: (tabId: number) => Promise<unknown>;
  clearFetchInterception: (tabId: number) => Promise<number>;
  discardFetchInterception: (tabId: number) => void;
  stopCdpNetworkCapture: (tabId: number) => Promise<unknown>;
  discardCdpNetworkCapture: (tabId: number) => Promise<unknown>;
  /** Tabs that were sent capture and not told to stop since. */
  getCapturingTabs?: () => number[];
  forgetCapturingTab?: (tabId: number) => void;
  hasLostAccess?: (tabId: number) => Promise<boolean>;
  cancelNavigationWaitsForWindow: (windowId: number) => void;
  isRecoverableInstrumentationError: (error: unknown) => boolean;
  isRestrictedAutomationUrl: (url: string) => boolean;
  resources?: readonly TabCleanupResource[];
};
import { sameWindowGrant } from './background-access.js';
import { isScriptingTimeout, settlesWithin } from './background-scripting.js';
import { CONTENT_SCRIPT_TIMEOUT_MS, isNumber, reportAsyncError } from './background-state.js';

/** Isolate tab/window cleanup so the background worker stays focused on request
orchestration instead of patch/buffer teardown details. */
export function createTabCleanupController(
  chrome: typeof globalThis.chrome,
  deps: TabCleanupControllerDeps
): {
  clearTabBridgeState: (tabId: number, shouldContinue?: () => Promise<boolean>) => Promise<void>;
  clearWindowBridgeState: (windowId: number, tabIds?: ReadonlySet<number>) => Promise<void>;
  clearStrayTabs: () => Promise<void>;
  clearRemovedTabState: (tabId: number) => Promise<void>;
  endTabAccess: (tabId: number) => Promise<void>;
  rollbackAllPatchesForTab: (tabId: number) => Promise<void>;
} {
  /** Close the debugger session and clear what the tab holds now. */
  async function detachAndClearResources(
    tabId: number,
    errors: unknown[],
    removed = false
  ): Promise<void> {
    // Hard cancellation must precede resources whose release is queued behind
    // a command paused by a JavaScript dialog.
    const detached = deps.commitDebuggerCleanup(tabId).then(
      () => {},
      (error: unknown) => {
        errors.push(new Error(`Could not detach the debugger for tab ${tabId}`, { cause: error }));
      }
    );
    const cleared = (deps.resources ?? []).map(async (resource) => {
      const clear = removed ? (resource.removed ?? resource.clear) : resource.clear;
      try {
        await clear(tabId, detached);
      } catch (error) {
        errors.push(
          new Error(`Could not clear ${resource.name} for tab ${tabId}`, { cause: error })
        );
      }
    });
    await Promise.all([detached, ...cleared]);
  }

  async function clearDebuggerState(
    tabId: number,
    errors: unknown[],
    removed = false
  ): Promise<void> {
    const endCleanup = await deps.beginDebuggerCleanup(tabId);
    try {
      await detachAndClearResources(tabId, errors, removed);
      for (const clear of [
        deps.clearFetchInterception,
        deps.stopCdpNetworkCapture,
        deps.discardCdpNetworkCapture,
      ]) {
        try {
          await clear(tabId);
        } catch (error) {
          errors.push(error);
        }
      }
    } finally {
      endCleanup();
    }
  }

  /** End whatever works without the page, such as debugger capture. It would
go on for as long as a sleeping page keeps the rest of the cleanup waiting. */
  async function endTabAccess(tabId: number): Promise<void> {
    const errors: unknown[] = [];
    await clearDebuggerState(tabId, errors);
    if (errors.length) throw new AggregateError(errors, `Tab ${tabId} cleanup failed`);
  }

  async function clearRemovedTabState(tabId: number): Promise<void> {
    const errors: unknown[] = [];
    await clearDebuggerState(tabId, errors, true);
    deps.forgetCapturingTab?.(tabId);
    deps.clearFrames?.(tabId);
    if (errors.length) throw new AggregateError(errors, `Tab ${tabId} cleanup failed`);
  }
  /** Roll back all reversible patches currently tracked in one tab. */
  async function rollbackAllPatchesForTab(
    tabId: number,
    shouldContinue = async () => true
  ): Promise<void> {
    try {
      if (!(await shouldContinue())) return;
      await deps.ensureContentScript(tabId);
      if (!(await shouldContinue())) return;
      // A page too busy to be searched must not keep the patches we know of.
      let unlisted: { reason: unknown } | null = null;
      const childFrames = await Promise.resolve(deps.listFrames?.(tabId) ?? []).catch((reason) => {
        unlisted = { reason };
        return deps.knownFrames?.(tabId) ?? [];
      });
      const frames = [{ frameId: 0 }, ...childFrames.filter((frame) => frame.frameId !== 0)];
      const results = await Promise.allSettled(
        frames.map(async ({ frameId }) => {
          if (!(await shouldContinue())) return;
          const send = (message: Record<string, unknown>) =>
            frameId !== 0 && deps.sendFrameMessage
              ? deps.sendFrameMessage(tabId, frameId, message, CONTENT_SCRIPT_TIMEOUT_MS)
              : deps.sendTabMessage(tabId, message, CONTENT_SCRIPT_TIMEOUT_MS);
          // Outline snapshots hold only refs and hashes; dropping them is best
          // effort and must not block patch rollback.
          await Promise.resolve()
            .then(() => send({ type: 'bridge.execute', method: 'dom.outline.clear', params: {} }))
            .catch(() => {});
          const listed = await send({
            type: 'bridge.execute',
            method: 'patch.list',
            params: {},
          });
          const patches = Array.isArray(listed)
            ? listed
            : listed && typeof listed === 'object' && 'patches' in listed
              ? listed.patches
              : undefined;
          if (!Array.isArray(patches)) {
            return;
          }
          for (const patch of [...patches].reverse()) {
            if (!(await shouldContinue())) return;
            const patchId =
              patch && typeof patch === 'object'
                ? (patch as Record<string, unknown>).patchId
                : null;
            if (typeof patchId !== 'string' || !patchId) {
              continue;
            }
            await send({
              type: 'bridge.execute',
              method: 'patch.rollback',
              params: { patchId },
            });
          }
        })
      );
      const errors = [
        ...results.filter((result) => result.status === 'rejected'),
        ...(unlisted ? [unlisted as { reason: unknown }] : []),
      ].filter(({ reason }) => !deps.isRecoverableInstrumentationError(reason));
      if (errors.length === 1) throw errors[0].reason;
      if (errors.length)
        throw new AggregateError(
          errors.map((result) => result.reason),
          'Frame patch cleanup failed'
        );
      deps.clearFrames?.(tabId);
    } catch (error) {
      if (!deps.isRecoverableInstrumentationError(error)) {
        throw error;
      }
    }
  }

  /** Clear bridge buffers and roll back active patches for one tab. */
  async function clearTabBridgeState(
    tabId: number,
    shouldContinue = async () => true
  ): Promise<void> {
    if (!(await shouldContinue())) return;

    const instrumentationErrors: unknown[] = [];
    const endCleanup = await deps.beginDebuggerCleanup(tabId);
    try {
      if (!(await shouldContinue())) return;
      await detachAndClearResources(tabId, instrumentationErrors);
      // Capture in a page that has access again is not ours to stop.
      if (!(await shouldContinue())) {
        if (instrumentationErrors.length > 0) throw instrumentationErrors[0];
        return;
      }
      const disableConsole =
        deps.disableConsoleInterceptor ??
        (async (id, chromeObj) => {
          await deps.readConsoleBuffer?.(id, true, chromeObj);
        });
      const disableNetwork =
        deps.disableNetworkInterceptor ??
        (async (id, chromeObj) => {
          await deps.readNetworkBuffer?.(id, true, chromeObj);
        });
      // Send both at once: Chrome holds them for a page that is asleep or busy
      // and runs them when it responds, so cleanup need not wait for that.
      let waiting = true;
      const pageResponded = await settlesWithin(
        Promise.all(
          (
            [
              ['console capture', disableConsole],
              ['network capture', disableNetwork],
            ] as const
          ).map(async ([name, disable]) => {
            try {
              await disable(tabId, chrome);
            } catch (error) {
              if (deps.isRecoverableInstrumentationError(error)) return;
              const failure = new Error(`Could not stop ${name} for tab ${tabId}`, {
                cause: error,
              });
              if (waiting) instrumentationErrors.push(failure);
              // A page that is still asleep has not failed.
              else if (!isScriptingTimeout(error)) reportAsyncError(failure);
            }
          })
        )
      );
      waiting = false;
      if (!(await shouldContinue())) {
        if (instrumentationErrors.length > 0) throw instrumentationErrors[0];
        return;
      }
      if (!(await shouldContinue())) return;
      try {
        if (await shouldContinue()) {
          try {
            await deps.clearFetchInterception(tabId);
          } catch (error) {
            instrumentationErrors.push(
              new Error(`Could not clear network interception for tab ${tabId}`, { cause: error })
            );
          }
        } else {
          deps.discardFetchInterception(tabId);
        }
        if (await shouldContinue()) {
          await deps.stopCdpNetworkCapture(tabId).catch(() => {});
        }
      } finally {
        try {
          await deps.discardCdpNetworkCapture(tabId);
        } catch (error) {
          instrumentationErrors.push(
            new Error(`Could not discard network capture for tab ${tabId}`, { cause: error })
          );
        }
      }
      if (!(await shouldContinue())) return;
      try {
        if (pageResponded || !deps.queuePatchRollback)
          await rollbackAllPatchesForTab(tabId, shouldContinue);
        else deps.queuePatchRollback(tabId);
      } catch (error) {
        if (!deps.isRecoverableInstrumentationError(error)) {
          instrumentationErrors.push(
            new Error(`Could not roll back page changes for tab ${tabId}`, { cause: error })
          );
        }
      }
      if (instrumentationErrors.length > 0)
        throw new AggregateError(instrumentationErrors, `Tab ${tabId} cleanup failed`);
    } finally {
      endCleanup();
    }
  }

  /** Clear tab-local bridge state for all tabs in one window. */
  async function clearWindowBridgeState(
    windowId: number,
    tabIds?: ReadonlySet<number>
  ): Promise<void> {
    deps.cancelNavigationWaitsForWindow(windowId);
    const tabs = await chrome.tabs.query({ windowId });
    const results = await Promise.allSettled(
      tabs.map((tab) => {
        if (!isNumber(tab.id)) return Promise.resolve();
        const tabId = tab.id;
        if (tabIds && !tabIds.has(tabId)) return Promise.resolve();
        return tab.url && !deps.isRestrictedAutomationUrl(tab.url)
          ? clearTabBridgeState(tabId)
          : clearRestrictedTabDebuggerState(tabId);
      })
    );
    const failures = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected'
    );
    if (failures.length)
      throw new AggregateError(
        failures.map((result) => result.reason),
        `Window ${windowId} cleanup failed`
      );
  }

  /** Clear tabs that were sent capture and have no access, wherever they are.
A window cleanup misses those that left before Chrome reported their move. Tabs
that Chrome refused to stop get a second try. */
  async function clearStrayTabs(): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt += 1)
      await Promise.all(
        (deps.getCapturingTabs?.() ?? []).map((tabId) =>
          clearTabBridgeState(tabId, async () => (await deps.hasLostAccess?.(tabId)) ?? true).catch(
            reportAsyncError
          )
        )
      );
  }

  async function clearRestrictedTabDebuggerState(tabId: number) {
    const errors: unknown[] = [];
    await clearDebuggerState(tabId, errors);
    deps.forgetCapturingTab?.(tabId);
    deps.clearFrames?.(tabId);
    if (errors.length) throw new AggregateError(errors, `Tab ${tabId} cleanup failed`);
  }

  return {
    clearTabBridgeState,
    clearWindowBridgeState,
    clearStrayTabs,
    clearRemovedTabState,
    endTabAccess,
    rollbackAllPatchesForTab,
  };
}

type TabGrant = import('./background-access.js').EnabledWindowState;

/** Resume a tab dropped back under the same grant and clean up departures.
Other arrivals wait for window preparation, a completed load or a request.

A tab can move on before the last move is dealt with. Moves of one tab are
handled in order, only the latest one decides, and access is checked when it is
needed rather than when the move began. */
export function createTabMoveCleanupController(deps: {
  /** The access a tab has in this window, or is about to get. */
  getTabGrant: (tabId: number, windowId: number) => TabGrant | null;
  /** Also true for a window whose access is only just being turned on or off. */
  mayHoldCapture: (windowId: number) => boolean;
  hasLostAccess: (tabId: number) => Promise<boolean>;
  cancelNavigationWaitsForMove: (tabId: number) => void;
  cancelNavigationWaitsForRemoval: (tabId: number) => void;
  clearDialogState: (tabId: number) => void;
  disableTabInstrumentation: (tabId: number) => Promise<void>;
  /** `mayStart` is checked right before the page gets the script. */
  startTabInstrumentation: (
    tabId: number,
    mayStart: () => boolean,
    grant: TabGrant
  ) => Promise<void>;
  /** End what works without the page, whether or not the page answers. */
  endTabAccess: (tabId: number) => Promise<void>;
  clearTabBridgeState: (tabId: number, shouldContinue?: () => Promise<boolean>) => Promise<void>;
  clearRemovedTabState: (tabId: number) => Promise<void>;
}): {
  handleDetached: (tabId: number, detachInfo: { oldWindowId: number }) => void;
  handleAttached: (
    tabId: number,
    attachInfo: { newWindowId: number },
    prepared?: TabGrant | null
  ) => Promise<void>;
  handleRemoved: (tabId: number) => Promise<void>;
} {
  /** Tabs that left a window with access and are not dealt with yet, with the
  grant they had there. It is null once that access has ended for them. */
  const departures = new Map<number, TabGrant | null>();
  const latestMoves = new Map<number, symbol>();
  const instrumentationPauses: Map<number, Promise<void>> = new Map();
  const settling = new Map<number, Promise<void>>();

  function handleDetached(tabId: number, { oldWindowId }: { oldWindowId: number }) {
    latestMoves.set(tabId, Symbol('move'));
    if (!deps.mayHoldCapture(oldWindowId)) return;
    departures.set(tabId, deps.getTabGrant(tabId, oldWindowId));
    deps.cancelNavigationWaitsForMove(tabId);
    const pause = deps.disableTabInstrumentation(tabId).finally(() => {
      if (instrumentationPauses.get(tabId) === pause) instrumentationPauses.delete(tabId);
    });
    instrumentationPauses.set(tabId, pause);
  }

  async function handleAttached(
    tabId: number,
    { newWindowId }: { newWindowId: number },
    prepared: TabGrant | null = null
  ) {
    const move = latestMoves.get(tabId);
    const isLatest = () => latestMoves.get(tabId) === move;
    const previous = settling.get(tabId);
    let ended: Promise<void> | undefined;
    const grant = departures.get(tabId);
    // Only a tab dropped back under the grant it had may carry anything on.
    if (grant !== undefined && !sameWindowGrant(grant, deps.getTabGrant(tabId, newWindowId))) {
      departures.set(tabId, null);
      ended = deps.endTabAccess(tabId).catch(reportAsyncError);
    }
    const work = (async () => {
      await previous?.catch(() => {});
      await ended;
      await settleMove(tabId, newWindowId, isLatest, prepared);
    })();
    settling.set(tabId, work);
    try {
      await work;
    } finally {
      if (settling.get(tabId) === work) settling.delete(tabId);
      if (isLatest()) latestMoves.delete(tabId);
    }
  }

  async function settleMove(
    tabId: number,
    windowId: number,
    isLatest: () => boolean,
    prepared: TabGrant | null
  ) {
    const hasAccess = () => deps.getTabGrant(tabId, windowId) !== null;
    await instrumentationPauses.get(tabId);
    if (!isLatest()) return;
    if (departures.has(tabId) && !hasAccess()) {
      await deps.clearTabBridgeState(
        tabId,
        async () => isLatest() && (await deps.hasLostAccess(tabId))
      );
      if (!isLatest()) return;
    }
    // A tab prepared for a pending grant may have gone out and back while
    // another page was asleep. Its debugger access still ended on departure.
    const grant = departures.get(tabId) ?? prepared;
    departures.delete(tabId);
    if (!grant) return;
    const mayResume = () => isLatest() && sameWindowGrant(grant, deps.getTabGrant(tabId, windowId));
    if (mayResume()) await deps.startTabInstrumentation(tabId, mayResume, grant);
  }

  async function handleRemoved(tabId: number) {
    latestMoves.delete(tabId);
    departures.delete(tabId);
    instrumentationPauses.delete(tabId);
    deps.cancelNavigationWaitsForRemoval(tabId);
    deps.clearDialogState(tabId);
    await deps.clearRemovedTabState(tabId);
  }

  return { handleDetached, handleAttached, handleRemoved };
}
