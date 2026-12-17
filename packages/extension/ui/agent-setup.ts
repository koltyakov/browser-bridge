import {
  buildSetupMatrixRows,
  getMcpSetupCellState,
  getSkillSetupCellState,
  needsAgentSetup,
} from '../src/sidepanel-helpers.js';
import type { UiSnapshot } from '../src/sidepanel-runtime.js';

/** First-run chooser. The regular panel remains available for manual connections. */
export function createAgentSetup(
  install: (kind: 'mcp' | 'skill', target: string) => void,
  onChange: () => void
) {
  const section = document.getElementById('agent-setup') as HTMLElement;
  const scope = document.getElementById('agent-setup-scope') as HTMLElement;
  const error = document.getElementById('agent-setup-error') as HTMLElement;
  const list = document.getElementById('setup-clients') as HTMLElement;
  const all = document.getElementById('setup-all-clients') as HTMLInputElement;
  const methods = section.querySelectorAll<HTMLButtonElement>('[data-kind]');
  let kind: 'mcp' | 'skill' = 'mcp';
  let state: UiSnapshot | null = null;
  let page: 'initial' | 'choose' | 'back' | 'done' = 'initial';

  function renderClients(): void {
    if (!state?.setupStatus) return;
    const rows = buildSetupMatrixRows(state.setupStatus, all.checked);
    const buttons: HTMLButtonElement[] = [];
    for (const row of rows) {
      const cell =
        kind === 'mcp'
          ? getMcpSetupCellState(row, state.setupInstallPendingKey)
          : getSkillSetupCellState(row, state.setupInstallPendingKey);
      if (cell.kind !== 'button') continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.target = cell.target;
      button.disabled = Boolean(state.setupInstallPendingKey);
      const action = document.createElement('span');
      action.textContent = cell.pending
        ? 'Installing…'
        : `Install ${kind === 'mcp' ? 'MCP' : 'CLI skill'}`;
      button.append(row.label, action);
      button.addEventListener('click', () => {
        if (button.disabled) return;
        for (const item of buttons) item.disabled = true;
        action.textContent = 'Installing…';
        install(cell.setupKind, cell.target);
      });
      buttons.push(button);
    }
    const focused = list.contains(document.activeElement)
      ? (document.activeElement as HTMLButtonElement).dataset.target
      : undefined;
    list.replaceChildren(...buttons);
    if (!buttons.length)
      list.textContent = all.checked
        ? 'No installs available for this method.'
        : 'No agents detected. Select “Show all supported agents” to choose one.';
    if (focused)
      buttons.find((button) => button.dataset.target === focused)?.focus({ preventScroll: true });
  }

  for (const method of methods) {
    method.addEventListener('click', () => {
      kind = method.dataset.kind === 'skill' ? 'skill' : 'mcp';
      for (const item of methods) item.setAttribute('aria-pressed', String(item === method));
      renderClients();
    });
  }
  all.addEventListener('change', renderClients);
  document.getElementById('agent-skip')?.addEventListener('click', () => {
    page = 'done';
    onChange();
  });
  document.getElementById('agent-back')?.addEventListener('click', () => {
    page = 'back';
    onChange();
  });

  return {
    update(snapshot: UiSnapshot, hasAgentWork: boolean): void {
      state = snapshot;
      if (!snapshot.nativeConnected || page === 'done') return;
      // An access request or an existing grant always takes precedence over setup.
      if (
        hasAgentWork ||
        snapshot.currentTab?.enabled ||
        snapshot.currentTab?.accessRequested ||
        snapshot.otherEnabledWindows?.length ||
        snapshot.nativeUnstable
      ) {
        page = 'done';
        return;
      }
      if (!snapshot.setupStatus) {
        if (!snapshot.setupStatusPending) page = 'initial';
        return;
      }
      if (!needsAgentSetup(snapshot.setupStatus)) {
        page = 'done';
        return;
      }
      if (page === 'initial') page = 'choose';
      scope.textContent =
        snapshot.setupStatus.scope === 'local' ? 'this project' : 'your user account';
      error.textContent = snapshot.setupInstallError || snapshot.setupStatusError || '';
      error.hidden = !error.textContent;
      renderClients();
    },
    show(connected: boolean): void {
      section.hidden = !connected || page !== 'choose';
    },
    get checking(): boolean {
      return page === 'initial' && state?.setupStatusPending === true && !state.setupStatus;
    },
    get active() {
      return page === 'choose' || page === 'back';
    },
    get reviewingInstall() {
      return page === 'back';
    },
    resume(): void {
      page = 'choose';
      onChange();
    },
  };
}
