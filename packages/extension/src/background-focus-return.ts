/**
 * Remembers the tab an agent moved focus away from, so it can switch back
 * even when "Allow switching active tabs" is off. Any tab activation in that
 * window other than the agent's own switch counts as the user moving and
 * forgets the record. State is memory-only: a service-worker restart forgets
 * it, which denies a later restore rather than allowing one.
 */

export interface FocusSwitch {
  session: string;
  windowId: number;
  enabledAt: number;
  /** Tab that was active before the agent's first uninterrupted switch. */
  fromTabId: number;
  /** Tab the agent brought forward most recently. */
  toTabId: number;
}

export interface FocusRestoreQuery {
  session: string;
  windowId: number;
  enabledAt: number;
  tabId: number;
  /** Current active tab when known; it must still be the agent's tab. */
  activeTabId?: number;
}

export interface FocusOperation {
  /** The agent moved focus to entry.toTabId. */
  commitSwitch(entry: FocusSwitch): void;
  /** The agent switched back to the remembered tab. */
  commitRestore(): void;
  /** The focus change did not happen. */
  abort(): void;
}

export interface FocusReturnTracker {
  /** Start an agent focus change. Activations seen until it settles are judged afterward. */
  begin(): FocusOperation;
  observeActivated(tabId: number, windowId: number): void;
  canRestore(query: FocusRestoreQuery): boolean;
  current(): Readonly<FocusSwitch> | null;
}

export function createFocusReturnTracker(): FocusReturnTracker {
  let record: FocusSwitch | null = null;
  let open = 0;
  // Chrome may report an agent's own activation before the API call resolves,
  // or before the new tab ID is known. Hold activations until the change
  // settles, then ignore only the tabs the agent itself brought forward.
  let buffered: Array<{ tabId: number; windowId: number }> = [];
  let agentActivated = new Set<number>();

  const apply = (tabId: number, windowId: number) => {
    if (record && record.windowId === windowId && tabId !== record.toTabId) record = null;
  };

  const settle = () => {
    open -= 1;
    if (open > 0) return;
    for (const activation of buffered) {
      if (!agentActivated.has(activation.tabId)) apply(activation.tabId, activation.windowId);
    }
    buffered = [];
    agentActivated = new Set();
  };

  const recordSwitch = (entry: FocusSwitch) => {
    if (entry.fromTabId === entry.toTabId) return;
    const continues =
      record !== null &&
      record.session === entry.session &&
      record.windowId === entry.windowId &&
      record.enabledAt === entry.enabledAt &&
      record.toTabId === entry.fromTabId;
    // Hopping between the agent's own tabs keeps the user's original tab.
    const fromTabId = continues && record ? record.fromTabId : entry.fromTabId;
    record = fromTabId === entry.toTabId ? null : { ...entry, fromTabId };
  };

  return {
    begin() {
      open += 1;
      let settled = false;
      const finish = (change: () => void) => {
        if (settled) return;
        settled = true;
        change();
        settle();
      };
      return {
        commitSwitch: (entry) =>
          finish(() => {
            agentActivated.add(entry.toTabId);
            recordSwitch(entry);
          }),
        commitRestore: () =>
          finish(() => {
            if (record) agentActivated.add(record.fromTabId);
            record = null;
          }),
        abort: () => finish(() => {}),
      };
    },
    observeActivated(tabId, windowId) {
      if (open > 0) buffered.push({ tabId, windowId });
      else apply(tabId, windowId);
    },
    canRestore(query) {
      return Boolean(
        record &&
        record.session === query.session &&
        record.windowId === query.windowId &&
        record.enabledAt === query.enabledAt &&
        record.fromTabId === query.tabId &&
        (query.activeTabId === undefined || query.activeTabId === record.toTabId)
      );
    },
    current: () => (record ? { ...record } : null),
  };
}
