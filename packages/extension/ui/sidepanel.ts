import { copyCommand, icon as panelIcon, renderCommand, versionLabel } from './panel-controls.js';
import { createPanelActivity } from './panel-activity.js';
import { createWildlife } from './panel-wildlife.js';
import { renderExamples } from './panel-examples.js';
import type {
  SidePanelCurrentTab,
  UiSnapshot,
  DaemonProxyStatus,
} from '../src/sidepanel-runtime.js';
import {
  AGENT_CONNECT_PROMPT,
  PUBLISHED_EXTENSION_ID,
  createSetupInstallMessage,
  formatTabActivityAge,
  getSidepanelAgentStatusView,
  getSidepanelCurrentTabView,
  getSidepanelNativeStatusView,
  getUnstableConnectionDiagnostic,
  getVersionDifference,
  getVersionMismatchView,
  getMcpSetupCellState,
  getNpmInstallCommand,
  getSetupStatusView,
  getSkillSetupCellState,
  getStandaloneInstallView,
  normalizeSidepanelToggleError,
  syncSetupStatusPolling as syncSetupStatusPollingState,
} from '../src/sidepanel-helpers.js';
import { createAgentSetup } from './agent-setup.js';
import { formatBrowserName, getBrowserDisplayName } from '../src/background-browser.js';
import {
  connectSidepanelPort as connectSidepanelRuntimePort,
  createSidepanelMessageHandler,
  hasSidepanelAgentWork,
  readRequestedTabId,
} from '../src/sidepanel-runtime.js';
import {
  DEFAULT_ACCESS_SETTINGS,
  isValidTabLimit,
  normalizeAccessSettings,
} from '../src/access-settings.js';

export type McpClientStatus = import('../../../protocol/src/types.js').McpClientStatus;
export type SkillInstallationStatus =
  import('../../../protocol/src/types.js').SkillInstallationStatus;
export type SkillTargetStatus = import('../../../protocol/src/types.js').SkillTargetStatus;
export type SetupStatus = import('../../../protocol/src/types.js').SetupStatus;
export type SetupContextAction = import('../src/sidepanel-helpers.js').SetupContextAction;
export type SetupMatrixCellState = import('../src/sidepanel-helpers.js').SetupMatrixCellState;
export type SetupMatrixRow = import('../src/sidepanel-helpers.js').SetupMatrixRow;

const SETUP_STATUS_POLL_MS = 15_000;
const DEFAULT_TAB_ICON = '../assets/tab-fallback.svg';
const browserLabels = document.querySelectorAll('[data-browser-name]');
let browserName: string | null = null;
void getBrowserDisplayName().then((name) => {
  if (!name) return;
  browserName = name;
  for (const label of browserLabels) label.textContent = name;
  if (latestState) renderAccessCopy(latestState.currentTab);
});
const nativeIndicator = document.getElementById('native-indicator') as HTMLSpanElement;
const extensionVersion = document.getElementById('extension-version') as HTMLSpanElement;
const manifest = chrome.runtime.getManifest();
extensionVersion.textContent = `Extension: v${manifest.version_name ?? manifest.version}\nHarness: disconnected`;
const toggleButton = document.getElementById('bridge-toggle') as HTMLButtonElement;
const accessOptions = document.getElementById('access-options') as HTMLDetailsElement;
const accessOptionsToggle = document.getElementById('access-options-toggle') as HTMLElement;
const enableTabAccess = document.getElementById('enable-tab-access') as HTMLButtonElement;
const tabLimit = document.getElementById('tab-limit') as HTMLLabelElement;
const maxAiTabsInput = document.getElementById('max-ai-tabs') as HTMLInputElement;
let maxAiTabs = DEFAULT_ACCESS_SETTINGS.maxAiTabs;
maxAiTabsInput.value = String(maxAiTabs);
const accessSettingInputs = {
  allowCreatingTabs: document.getElementById('allow-creating-tabs') as HTMLInputElement,
  allowClosingUserTabs: document.getElementById('allow-closing-user-tabs') as HTMLInputElement,
  allowSwitchingActiveTabs: document.getElementById(
    'allow-switching-active-tabs'
  ) as HTMLInputElement,
  closeAiTabsWhenDone: document.getElementById('close-ai-tabs-when-done') as HTMLInputElement,
  allowOffDomainNavigation: document.getElementById(
    'allow-off-domain-navigation'
  ) as HTMLInputElement,
  allowResponseBodyReads: document.getElementById('allow-response-body-reads') as HTMLInputElement,
  allowIndexedDBReads: document.getElementById('allow-indexeddb-reads') as HTMLInputElement,
};
const setupSection = document.getElementById('native-setup') as HTMLElement;
const setupInstall = document.getElementById('setup-install') as HTMLElement;
const setupRecovery = document.getElementById('setup-recovery') as HTMLElement;
const setupDiagnostics = document.getElementById('setup-diagnostics') as HTMLDetailsElement;
const setupFooter = document.getElementById('setup-footer') as HTMLElement;
const setupRetry = document.getElementById('setup-native-retry') as HTMLButtonElement;
const setupIntro = document.getElementById('setup-intro') as HTMLElement;
const setupRecover = document.getElementById('setup-recover') as HTMLButtonElement;
const setupCheckHint = document.getElementById('setup-check-hint') as HTMLElement;
const setupCopyButtons = setupSection.querySelectorAll<HTMLButtonElement>('[data-copy]');
const installInstructions = [
  setupIntro.textContent,
  'Run this command in your terminal to install BBX globally and register this browser.',
  'Paste this prompt into a coding agent that can run commands on this computer.',
];
function showRecovery(recover: boolean): void {
  setupInstall.hidden = recover;
  setupRecovery.hidden = !recover;
  setupDiagnostics.hidden = !recover;
}
setupRecover.addEventListener('click', () => showRecovery(true));
document.getElementById('setup-back')?.addEventListener('click', () => showRecovery(false));
const nativeLoading = document.getElementById('native-loading') as HTMLElement;
const setupInstallCmd = document.getElementById('setup-install-cmd') as HTMLElement;
const setupNpmCmd = document.getElementById('setup-npm-cmd') as HTMLElement;
renderCommand(setupNpmCmd, getNpmInstallCommand(manifest.version));
const setupAgentPrompt = document.getElementById('setup-agent-prompt') as HTMLButtonElement;
setupAgentPrompt.textContent =
  'Read https://raw.githubusercontent.com/koltyakov/browser-bridge/main/docs/troubleshooting-skill.md ' +
  'and use it to install or repair BBX on this computer and connect my Browser Bridge extension. ' +
  `Extension version: ${manifest.version_name ?? manifest.version}. Extension ID: ${chrome.runtime.id}. ` +
  'Check the existing installation and preserve diagnostic evidence before making changes. ' +
  'Verify the connection with bbx doctor and bbx status. Ask me before changing agent configuration or restarting the browser.';
const setupInstallTabs = [
  {
    button: document.getElementById('setup-native-tab') as HTMLButtonElement,
    panel: document.getElementById('setup-native-panel') as HTMLElement,
  },
  {
    button: document.getElementById('setup-npm-tab') as HTMLButtonElement,
    panel: document.getElementById('setup-npm-panel') as HTMLElement,
  },
  {
    button: document.getElementById('setup-agent-tab') as HTMLButtonElement,
    panel: document.getElementById('setup-agent-panel') as HTMLElement,
  },
];
for (const [index, tab] of setupInstallTabs.entries()) {
  tab.button.addEventListener('click', () => selectSetupInstallTab(index));
  tab.button.addEventListener('keydown', (event) => {
    let next: number;
    switch (event.key) {
      case 'ArrowRight':
        next = (index + 1) % setupInstallTabs.length;
        break;
      case 'ArrowLeft':
        next = (index + setupInstallTabs.length - 1) % setupInstallTabs.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = setupInstallTabs.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    selectSetupInstallTab(next);
    setupInstallTabs[next].button.focus();
  });
}
let standaloneInstallCommand: string | null = null;
void renderStandaloneInstall();
const controlSection = document.getElementById('control-section') as HTMLElement;
const sky = controlSection.querySelector<HTMLElement>('.sky')!;
const wildlife = createWildlife(sky);
const motion = window.matchMedia?.('(prefers-reduced-motion: no-preference)');
const installationSection = document.getElementById('installation-section') as HTMLElement;
const setupStatusNote = document.getElementById('setup-status-note') as HTMLParagraphElement;
const proxyStatusEl = document.getElementById('proxy-connection') as HTMLDetailsElement;
const versionMismatchBanner = document.getElementById('version-mismatch-banner') as HTMLDivElement;
const versionMismatchMessage = document.getElementById(
  'version-mismatch-message'
) as HTMLParagraphElement;
const versionMismatchCommands = document.getElementById(
  'version-mismatch-commands'
) as HTMLDivElement;
const versionMismatchDismiss = document.getElementById(
  'version-mismatch-dismiss'
) as HTMLButtonElement;
const setupStatusMatrix = document.getElementById('setup-status-matrix') as HTMLDivElement;
const setupConnectPrompt = document.getElementById('setup-connect-prompt') as HTMLButtonElement;
setupConnectPrompt.querySelector('.setup-copy-link-idle')!.prepend(panelIcon('copy'));
const setupConnectPromptDone = setupConnectPrompt.querySelector(
  '.setup-copy-link-done'
) as HTMLSpanElement;
const setupConnectPromptStatus = document.getElementById(
  'setup-connect-prompt-status'
) as HTMLSpanElement;
let setupConnectPromptResetTimer: ReturnType<typeof setTimeout> | null = null;
const activitySection = document.getElementById('activity-section') as HTMLElement;
const agentStatus = document.getElementById('agent-status') as HTMLDivElement;
const agentStatusDetail = document.getElementById('agent-status-detail') as HTMLParagraphElement;
const agentTabRow = document.getElementById('agent-tab-row') as HTMLDetailsElement;
const agentTabsSummary = document.getElementById('agent-tabs-summary') as HTMLElement;
const agentTabsTotal = document.getElementById('agent-tabs-total') as HTMLSpanElement;
const agentTabsActions = document.getElementById('agent-tabs-actions') as HTMLSpanElement;
const agentTabsList = document.getElementById('agent-tabs-list') as HTMLUListElement;
const otherWindows = document.getElementById('other-windows') as HTMLDetailsElement;
const otherWindowsCount = document.getElementById('other-windows-count') as HTMLElement;
const otherWindowsList = document.getElementById('other-windows-list') as HTMLUListElement;
const otherWindowsDisable = document.getElementById('other-windows-disable') as HTMLButtonElement;
const disableLabel = otherWindowsDisable.querySelector('span')!;
const disableText = disableLabel.textContent;
const otherWindowsError = document.getElementById('other-windows-error') as HTMLParagraphElement;
const examplesSection = document.getElementById('examples-section') as HTMLElement;
const helpSection = document.getElementById('help-section') as HTMLElement;
const panel = document.querySelector('main')!;
const views = document.querySelector<HTMLElement>('.views')!;
const sections = {
  activity: activitySection,
  agents: installationSection,
  examples: examplesSection,
  help: helpSection,
};
type View = keyof typeof sections;
const glyphs = { activity: 'pulse', agents: 'agents', examples: 'prompts', help: 'help' } as const;
let selectedView: View = 'activity';
function syncViews(): void {
  panel.dataset.view = selectedView;
  for (const button of views.querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(selectedView === button.dataset.view));
  }
  for (const [name, section] of Object.entries(sections)) {
    section.hidden = views.hidden || selectedView !== name;
  }
}

function selectView(view: View): void {
  selectedView = view;
  syncViews();
  syncSetupStatusPolling();
  views.querySelector<HTMLButtonElement>(`[data-view="${view}"]`)?.focus();
}
for (const button of views.querySelectorAll('button')) {
  const view = button.dataset.view as View;
  button.prepend(panelIcon(glyphs[view]));
  button.addEventListener('click', () => selectView(view));
}
renderExamples(examplesSection);
const flowToggle = installationSection.querySelector<HTMLButtonElement>('.flow-toggle')!;
flowToggle.addEventListener('click', () => {
  const paused = flowToggle.closest('figure')!.classList.toggle('paused');
  flowToggle.title = paused ? 'Play animation' : 'Pause animation';
  flowToggle.setAttribute('aria-label', flowToggle.title);
});
const daemonBuild = document.getElementById('daemon-build')!;
const versionDifference = document.getElementById('version-difference')!;
versionDifference.after(nativeLoading.querySelector('svg')!.cloneNode(true));
document.getElementById('extension-build')!.textContent = versionLabel(
  manifest.version_name ?? manifest.version
);
document.querySelector('.restricted-label')!.prepend(panelIcon('sensitive'));
const proxySummary = proxyStatusEl.querySelector('summary')!;
proxySummary.prepend(panelIcon('network'));
proxySummary.append(panelIcon('down'));
proxyStatusEl.append(copyCommand('bbx proxy disable'));
const activity = createPanelActivity(
  () => selectView('examples'),
  (tabId, throughId) => port.postMessage({ type: 'activity.clear', tabId, throughId })
);

for (const trigger of [accessOptions, otherWindows]) {
  const body = document.querySelector<HTMLElement>(`.${trigger.id}-dropdown`)!;
  const back = body.querySelector<HTMLButtonElement>('.back')!;
  const summary = trigger.querySelector('summary')!;
  back.addEventListener('click', () => {
    trigger.open = false;
    summary.focus();
  });
  trigger.addEventListener('toggle', () => {
    if (trigger.open && summary.matches(':focus-visible')) back.focus({ preventScroll: true });
    if (!trigger.open) body.scrollTop = 0;
  });
}

function selectSetupInstallTab(selectedIndex: number): void {
  setupIntro.textContent = installInstructions[selectedIndex];
  for (const [index, tab] of setupInstallTabs.entries()) {
    const selected = index === selectedIndex;
    tab.button.setAttribute('aria-selected', String(selected));
    tab.button.tabIndex = selected ? 0 : -1;
    tab.panel.hidden = !selected;
  }
}

async function renderStandaloneInstall(): Promise<void> {
  try {
    const platform = await chrome.runtime.getPlatformInfo();
    const view = getStandaloneInstallView(manifest.version, platform, chrome.runtime.id);
    if (!view) return;
    const command = document.getElementById('setup-native-cmd') as HTMLElement;
    const hint = document.getElementById('setup-native-hint') as HTMLElement;
    const pathHint = document.getElementById('setup-native-path-hint') as HTMLElement;
    renderCommand(command, view.command);
    // The same platform-specific script repairs legacy hosts that cannot
    // update themselves. Re-render if a version snapshot arrived first.
    standaloneInstallCommand = view.command;
    renderVersionMismatch(latestState?.nativeHostVersion ?? null);
    command.hidden = false;
    const copy = setupSection.querySelector<HTMLButtonElement>('[data-copy="setup-native-cmd"]');
    if (copy) copy.hidden = false;
    const shell = platform.os === 'win' ? 'PowerShell' : 'Terminal';
    installInstructions[0] = `This extension needs BBX to connect to your coding agent. Run this command in ${shell}.`;
    if (!setupInstallTabs[0].panel.hidden) setupIntro.textContent = installInstructions[0];
    hint.textContent = view.label;
    hint.hidden = false;
    pathHint.textContent =
      platform.os === 'win'
        ? 'Open a new terminal to use bbx after installation.'
        : 'Keep ~/.local/bin on your PATH for future terminals.';
    pathHint.hidden = false;
  } catch {
    // Keep the release and setup guide links available if platform detection fails.
  }
}

let currentTabState: SidePanelCurrentTab | null = null;

let latestState: UiSnapshot | null = null;

let currentOtherWindowsKey: string | null = null;
let windowActionPending = false;
let agentTabAgeTimer: ReturnType<typeof setInterval> | null = null;

let setupStatusPollTimer: ReturnType<typeof setInterval> | null = null;
const agentSetup = createAgentSetup(
  (kind, target) => port.postMessage(createSetupInstallMessage(kind, target)),
  () => {
    syncConnectedSectionsVisibility();
    syncSetupStatusPolling();
  }
);

let nativeDiagnosticTimer: ReturnType<typeof setTimeout> | null = null;
let nativeStartupTimer: ReturnType<typeof setTimeout> | null = null;
let nativeStartupPending = true;
let latestNativeStatus: { connected: boolean; error?: string; unstable: boolean } = {
  connected: false,
  unstable: false,
};

let pendingToggleTimer: ReturnType<typeof setTimeout> | null = null;

let toggleErrorTimer: ReturnType<typeof setTimeout> | null = null;

let currentVersionMismatchKey: string | null = null;

let dismissedVersionMismatchKey: string | null = null;
const NATIVE_DIAGNOSTIC_DELAY_MS = 10_000;
const NATIVE_STARTUP_GRACE_MS = 12_000;
const TOGGLE_PENDING_TIMEOUT_MS = 10_000;
const TOGGLE_ERROR_DISPLAY_MS = 6_000;

const toggleErrorEl = document.createElement('p');
toggleErrorEl.className = 'toggle-error';
toggleErrorEl.hidden = true;
document.querySelector('.access-actions')?.insertAdjacentElement('afterend', toggleErrorEl);
const setupContextMenu = document.createElement('div');
setupContextMenu.className = 'setup-context-menu';
setupContextMenu.hidden = true;
document.body.append(setupContextMenu);

for (const button of setupCopyButtons) {
  button.addEventListener('click', () => {
    const cmd = document.getElementById(button.dataset.copy ?? '');
    if (cmd) copySetupText(cmd, cmd.textContent?.trim() ?? '');
  });
}
for (const cmd of document.querySelectorAll('.setup-cmd') as NodeListOf<HTMLElement>) {
  if (cmd.classList.contains('example-cmd')) {
    continue;
  }
  cmd.addEventListener('click', () => {
    copySetupText(cmd, cmd.textContent?.trim() ?? '');
  });
}

function copySetupText(target: HTMLElement, text: string): void {
  if (!text) {
    return;
  }
  const setupCopy = [...setupCopyButtons].find((button) => button.dataset.copy === target.id);
  const copyButton = setupCopy ?? target.querySelector<HTMLButtonElement>('.example-copy-button');
  if (copyButton?.disabled) return;
  function feedback(copied: boolean): void {
    const original = copyButton?.textContent;
    if (copyButton) {
      copyButton.textContent = copied ? (setupCopy ? 'Copied' : '✓') : 'Copy failed';
      copyButton.disabled = true;
    }
    target.classList.toggle('copied', copied);
    setTimeout(() => {
      target.classList.remove('copied');
      if (copyButton) {
        copyButton.textContent = original ?? '';
        copyButton.disabled = false;
      }
    }, 1500);
  }
  navigator.clipboard
    .writeText(text)
    .then(() => {
      feedback(true);
      if (setupCopy) {
        try {
          port.postMessage({ type: 'native.retry', installationCopied: true });
        } catch {
          // A lost extension connection must not turn a successful copy into a failure.
        }
      }
    })
    .catch(() => {
      feedback(false);
    });
}

// Both labels share one grid cell, so the swap never changes the link width.
function flashSetupConnectPromptLabel(label: string): void {
  setupConnectPromptDone.textContent = label;
  setupConnectPromptStatus.textContent = label;
  setupConnectPrompt.dataset.copied = 'true';
  if (setupConnectPromptResetTimer !== null) clearTimeout(setupConnectPromptResetTimer);
  setupConnectPromptResetTimer = setTimeout(() => {
    setupConnectPromptResetTimer = null;
    setupConnectPrompt.dataset.copied = 'false';
    setupConnectPromptStatus.textContent = '';
  }, 1500);
}

setupConnectPrompt.addEventListener('click', () => {
  navigator.clipboard.writeText(AGENT_CONNECT_PROMPT).then(
    () => flashSetupConnectPromptLabel('Copied ✓'),
    () => flashSetupConnectPromptLabel('Copy failed')
  );
});

let port: chrome.runtime.Port;

setupRetry.addEventListener('click', () => {
  if (latestNativeStatus.connected && agentSetup.reviewingInstall) {
    agentSetup.resume();
    return;
  }
  try {
    port.postMessage({ type: 'native.retry' });
    setupRetry.disabled = true;
    setupRetry.textContent = 'Checking…';
    setTimeout(() => {
      setupRetry.disabled = false;
      setupRetry.textContent = latestNativeStatus.connected ? 'Continue' : 'Check connection';
    }, 1500);
  } catch {
    showSidepanelDiagnostic(
      'Extension connection lost. Reopen the side panel to check the local daemon.'
    );
  }
});

const handleSidepanelMessage = createSidepanelMessageHandler({
  renderNativeStatus,
  renderState,
  renderToggleError,
  renderWindowActionResult,
});

const requestedTabId: number | null = readRequestedTabId(window.location.search);

async function connectSidepanelPort(): Promise<void> {
  const panelWindow = await chrome.windows.getCurrent();
  port = connectSidepanelRuntimePort({
    scopeTabId: requestedTabId,
    scopeWindowId: panelWindow.id,
    connect: (connectInfo) => chrome.runtime.connect(connectInfo),
    onMessage: handleSidepanelMessage,
    scheduleReconnect: (callback, delayMs) => {
      if (nativeIndicator.dataset.connected === 'true') {
        startNativeConnectionCheck();
        renderNativeStatus(false);
      }
      setTimeout(callback, delayMs);
    },
    onReconnect: () => {
      void connectSidepanelPort();
    },
  }) as chrome.runtime.Port;
}

startNativeConnectionCheck();
void connectSidepanelPort();

function setAccess(scope?: 'tab'): void {
  if (!currentTabState || toggleButton.dataset.pending === 'true') {
    return;
  }

  const pendingEnabled = scope === 'tab' || !currentTabState.enabled;
  accessOptions.open = false;
  toggleButton.dataset.pending = 'true';
  toggleButton.textContent = pendingEnabled ? 'Enabling\u2026' : 'Disabling\u2026';

  if (pendingToggleTimer) {
    clearTimeout(pendingToggleTimer);
  }
  pendingToggleTimer = setTimeout(() => {
    toggleButton.dataset.pending = 'false';
    if (currentTabState) {
      toggleButton.textContent = getSidepanelCurrentTabView(currentTabState).buttonLabel;
    }
    pendingToggleTimer = null;
  }, TOGGLE_PENDING_TIMEOUT_MS);

  port.postMessage({
    type: 'scope.set_enabled',
    tabId: currentTabState.tabId,
    enabled: pendingEnabled,
    ...(scope ? { scope } : {}),
  });
}

toggleButton.addEventListener('click', () => setAccess());
enableTabAccess.addEventListener('click', () => setAccess('tab'));
function saveAccessSettings(): void {
  tabLimit.hidden = !accessSettingInputs.allowCreatingTabs.checked;
  port.postMessage({
    type: 'access.settings.update',
    settings: {
      ...Object.fromEntries(
        Object.entries(accessSettingInputs).map(([key, element]) => [key, element.checked])
      ),
      maxAiTabs,
    },
  });
}
for (const input of Object.values(accessSettingInputs)) {
  input.addEventListener('change', saveAccessSettings);
}
maxAiTabsInput.addEventListener('change', () => {
  const limit = Number(maxAiTabsInput.value);
  if (isValidTabLimit(limit) && limit !== maxAiTabs) {
    maxAiTabs = limit;
    saveAccessSettings();
  }
  maxAiTabsInput.value = String(maxAiTabs);
});

otherWindowsDisable.prepend(panelIcon('power'));
otherWindowsDisable.addEventListener('click', () => {
  startWindowAction('disable', { type: 'windows.disable_others' });
});

function startWindowAction(
  action: import('../../../protocol/src/window-access.js').WindowAction,
  message: Record<string, unknown>
): void {
  if (windowActionPending || otherWindows.hidden) return;
  windowActionPending = true;
  otherWindowsError.hidden = true;
  if (action === 'disable') disableLabel.textContent = 'Disabling…';
  syncOtherWindowButtons();
  try {
    port.postMessage(message);
  } catch {
    renderWindowActionResult({
      action,
      ok: false,
      error: 'Extension connection lost. Reopen the side panel.',
    });
  }
}

function syncOtherWindowButtons(): void {
  otherWindowsDisable.disabled = windowActionPending || Boolean(otherWindows.hidden);
  for (const button of otherWindowsList.querySelectorAll(
    '.other-window-button'
  ) as NodeListOf<HTMLButtonElement>) {
    button.disabled = windowActionPending || button.dataset.controllable !== 'true';
  }
}

function renderWindowActionResult(
  message: import('../../../protocol/src/window-access.js').WindowActionUiResult
): void {
  windowActionPending = false;
  disableLabel.textContent = disableText;
  otherWindowsError.textContent = message.ok
    ? ''
    : message.error || 'Window action failed. Try again.';
  otherWindowsError.hidden = message.ok;
  syncOtherWindowButtons();
  if (message.ok && message.action === 'focus') otherWindows.open = false;
}

agentTabRow.addEventListener('toggle', () => {
  updateAgentTabAges();
  syncAgentTabAgeTimer();
});

setupStatusMatrix.addEventListener('contextmenu', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) {
    return;
  }
  const actionTarget = target.closest('[data-context-kind][data-context-target]');
  if (!(actionTarget instanceof HTMLElement)) {
    hideSetupContextMenu();
    return;
  }

  const kind = actionTarget.dataset.contextKind;
  const targetKey = actionTarget.dataset.contextTarget;
  const copyLabel = actionTarget.dataset.contextCopyLabel;
  const copyText = actionTarget.dataset.contextCopyText;
  const reinstallLabel = actionTarget.dataset.contextReinstallLabel;
  const uninstallLabel = actionTarget.dataset.contextUninstallLabel;
  if ((kind !== 'mcp' && kind !== 'skill') || !targetKey || !copyLabel || !copyText) {
    hideSetupContextMenu();
    return;
  }

  event.preventDefault();
  showSetupContextMenu(event.clientX, event.clientY, {
    kind,
    target: targetKey,
    copyLabel,
    copyText,
    reinstallLabel: reinstallLabel || undefined,
    uninstallLabel: uninstallLabel || undefined,
  });
});

document.addEventListener('click', (event) => {
  hideSetupContextMenu();
  if (event.target instanceof Element && event.target.closest('.access-page')) return;
  if (event.target instanceof Node && !accessOptions.contains(event.target))
    accessOptions.open = false;
  if (event.target instanceof Node && !otherWindows.contains(event.target))
    otherWindows.open = false;
  if (event.target instanceof Node && !agentTabRow.contains(event.target)) agentTabRow.open = false;
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    if (!setupContextMenu.hidden) {
      hideSetupContextMenu();
    } else if (accessOptions.open) {
      accessOptions.open = false;
      accessOptionsToggle.focus();
    } else if (otherWindows.open) {
      otherWindows.open = false;
      otherWindowsCount.focus();
    } else if (proxyStatusEl.open) {
      proxyStatusEl.open = false;
      proxySummary.focus();
    } else if (agentTabRow.open) {
      agentTabRow.open = false;
      agentTabsSummary.focus();
    } else if (!views.hidden && selectedView !== 'activity') {
      selectView('activity');
    }
  }
});

versionMismatchDismiss.addEventListener('click', () => {
  dismissedVersionMismatchKey = currentVersionMismatchKey;
  versionMismatchBanner.hidden = true;
});

function syncWildlife(): void {
  wildlife.setAutomatic(
    !!motion?.matches &&
      !document.hidden &&
      !controlSection.hidden &&
      !controlSection.classList.contains('restricted')
  );
}

let skyTimer: ReturnType<typeof setTimeout>;
function updateSky(): void {
  clearTimeout(skyTimer);
  if (document.hidden) return;

  const now = new Date();
  const hour = now.getHours() + now.getMinutes() / 60;
  const night = hour < 6 || hour >= 18;
  sky.dataset.phase = night ? 'night' : hour < 8 ? 'dawn' : hour < 16 ? 'day' : 'dusk';

  // The sun and moon each cross the 600 × 154 viewBox in twelve local hours.
  const progress = ((hour + 6) % 12) / 12;
  const elevation = Math.sin(Math.PI * progress);
  sky.style.setProperty('--sun-x', `${80 + 440 * progress}px`);
  sky.style.setProperty('--sun-y', `${94 - 58 * elevation}px`);
  sky.style.setProperty('--reflection', String(Math.min(0.8, 3 * elevation)));
  skyTimer = setTimeout(updateSky, 60_000 - (now.getTime() % 60_000));
}
updateSky();
document.addEventListener('visibilitychange', updateSky);
document.addEventListener('visibilitychange', syncWildlife);
motion?.addEventListener('change', syncWildlife);

window.addEventListener('beforeunload', () => {
  clearTimeout(skyTimer);
  document.removeEventListener('visibilitychange', updateSky);
  document.removeEventListener('visibilitychange', syncWildlife);
  motion?.removeEventListener('change', syncWildlife);
  wildlife.setAutomatic(false);
  if (nativeStartupTimer !== null) clearTimeout(nativeStartupTimer);
  if (nativeDiagnosticTimer !== null) clearTimeout(nativeDiagnosticTimer);
  stopSetupStatusPolling();
  activity.dispose();
  if (agentTabAgeTimer !== null) clearInterval(agentTabAgeTimer);
});

function renderState(state: UiSnapshot): void {
  const settings = normalizeAccessSettings(state.accessSettings);
  tabLimit.hidden = !settings.allowCreatingTabs;
  if (maxAiTabs !== settings.maxAiTabs) {
    maxAiTabs = settings.maxAiTabs;
    maxAiTabsInput.value = String(maxAiTabs);
  }
  for (const key of Object.keys(accessSettingInputs) as Array<keyof typeof accessSettingInputs>) {
    accessSettingInputs[key].checked = settings[key];
  }
  latestState = state;
  agentSetup.update(state, hasSidepanelAgentWork(state));
  renderHostVersion(state.nativeHostVersion);
  renderProxyStatus(state.daemonProxy);
  hideSetupContextMenu();
  renderNativeStatus(state.nativeConnected, state.nativeError, state.nativeUnstable === true);
  renderCurrentTab(state.currentTab);
  renderAgentStatus(state);
  renderSetupStatus(
    state.setupStatus,
    state.setupStatusPending,
    state.setupStatusError,
    state.setupInstallPendingKey,
    state.setupInstallError
  );
  syncConnectedSectionsVisibility();
  syncSetupStatusPolling();
  activity.render(state);
}

function renderCurrentTab(currentTab: SidePanelCurrentTab | null): void {
  currentTabState = currentTab;
  toggleButton.dataset.pending = 'false';
  toggleErrorEl.hidden = true;

  if (pendingToggleTimer) {
    clearTimeout(pendingToggleTimer);
    pendingToggleTimer = null;
  }

  if (toggleErrorTimer) {
    clearTimeout(toggleErrorTimer);
    toggleErrorTimer = null;
  }

  const view = getSidepanelCurrentTabView(currentTab);
  enableTabAccess.disabled =
    !currentTab ||
    currentTab.restricted ||
    view.buttonDisabled ||
    (currentTab.enabled && currentTab.accessScope === 'tab');
  toggleButton.textContent = view.buttonLabel;
  toggleButton.disabled = view.buttonDisabled;
  toggleButton.dataset.enabled = String(view.buttonEnabled);
  controlSection.classList.toggle('attention', view.attention);
}

function renderToggleError(errorMessage: string): void {
  toggleButton.dataset.pending = 'false';

  if (pendingToggleTimer) {
    clearTimeout(pendingToggleTimer);
    pendingToggleTimer = null;
  }

  if (currentTabState) {
    toggleButton.textContent = getSidepanelCurrentTabView(currentTabState).buttonLabel;
  }

  const friendly = normalizeSidepanelToggleError(errorMessage);
  toggleErrorEl.textContent = friendly;
  toggleErrorEl.hidden = false;

  if (toggleErrorTimer) {
    clearTimeout(toggleErrorTimer);
  }
  toggleErrorTimer = setTimeout(() => {
    toggleErrorEl.hidden = true;
    toggleErrorTimer = null;
  }, TOGGLE_ERROR_DISPLAY_MS);
}

function renderAccessCopy(tab: SidePanelCurrentTab | null): void {
  const view = getSidepanelAgentStatusView(tab, browserName);
  controlSection.classList.toggle('restricted', !!tab?.restricted);
  agentStatus.textContent = view.title;
  agentStatusDetail.textContent = view.detail;
}

function renderAgentStatus(state: UiSnapshot): void {
  renderAccessCopy(state.currentTab);
  renderAgentTabs(state);
  renderOtherWindows(state);
}

function renderOtherWindows(state: UiSnapshot): void {
  const windows = state.otherEnabledWindows ?? [];
  otherWindows.hidden = !state.nativeConnected || windows.length === 0;
  if (otherWindows.hidden) otherWindows.open = false;
  syncOtherWindowButtons();
  // Preserve focus on a window across unrelated activity updates.
  const key = JSON.stringify(windows);
  if (key === currentOtherWindowsKey) return;
  currentOtherWindowsKey = key;
  const label = `${windows.length} other enabled ${windows.length === 1 ? 'window' : 'windows'}`;
  otherWindowsCount.textContent = `${windows.length} other`;
  otherWindowsCount.dataset.unit = windows.length === 1 ? 'window' : 'windows';
  otherWindowsCount.setAttribute('aria-label', label);
  otherWindowsList.replaceChildren(
    ...windows.map((entry) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'other-window-button';
      const canControl = Boolean(
        entry.window && (entry.extensionId === 'local' || entry.canControl)
      );
      button.dataset.controllable = String(canControl);
      button.disabled = windowActionPending || !canControl;
      const browser = document.createElement('span');
      browser.className = 'other-window-browser';
      const fullBrowser =
        entry.extensionId === 'local'
          ? 'This browser'
          : [
              formatBrowserName(entry.browserName) ?? 'Unknown browser',
              entry.profileLabel || 'Unknown profile',
            ].join(' · ');
      browser.textContent = fullBrowser.replace(
        /profile_([a-f0-9]{8})-[a-f0-9-]{27}$/iu,
        'Profile $1'
      );
      if (browser.textContent !== fullBrowser) browser.title = fullBrowser;
      const detail = document.createElement('span');
      detail.className = 'other-window-detail';
      detail.textContent = entry.window
        ? `${entry.window.title || 'Untitled window'} · Window ${entry.window.windowId}`
        : "Window details unavailable. Update this browser's extension and native host.";
      button.setAttribute('aria-label', `Focus ${fullBrowser}: ${detail.textContent}`);
      button.addEventListener('click', () => {
        if (!button.disabled && entry.window)
          startWindowAction('focus', {
            type: 'windows.focus',
            extensionId: entry.extensionId,
            windowId: entry.window.windowId,
            enabledAt: entry.window.enabledAt,
          });
      });
      button.append(browser, detail);
      if (canControl) button.append(panelIcon('switch'));
      item.append(button);
      return item;
    })
  );
}

function renderAgentTabs(state: UiSnapshot): void {
  const tabs = (state.agentTabs ?? []).filter((tab) => tab.tabId !== state.currentTab?.tabId);
  agentTabRow.hidden = !state.nativeConnected || !state.currentTab?.enabled || tabs.length === 0;
  if (agentTabRow.hidden) agentTabRow.open = false;
  const totalActions = tabs.reduce((total, tab) => total + (tab.actionCount ?? 0), 0);
  agentTabsTotal.textContent = `${tabs.length} ${tabs.length === 1 ? 'tab' : 'tabs'}`;
  agentTabsActions.textContent = `${totalActions.toLocaleString()} ${totalActions === 1 ? 'action' : 'actions'}`;
  agentTabsSummary.setAttribute(
    'aria-label',
    `Active tabs: ${tabs.length}, ${agentTabsActions.textContent}`
  );
  const existingItems = new Map(
    [...agentTabsList.children].map((item) => [(item as HTMLElement).dataset.tabId, item])
  );
  for (const [index, tab] of tabs.entries()) {
    const key = String(tab.tabId);
    let item = existingItems.get(key) as HTMLLIElement | undefined;
    existingItems.delete(key);
    if (!item) {
      item = document.createElement('li');
      item.dataset.tabId = key;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'agent-tab-button';
      const icon = document.createElement('img');
      icon.className = 'agent-tab-icon';
      icon.alt = '';
      icon.setAttribute('aria-hidden', 'true');
      icon.referrerPolicy = 'no-referrer';
      icon.addEventListener('error', () => {
        if (icon.getAttribute('src') !== DEFAULT_TAB_ICON) icon.src = DEFAULT_TAB_ICON;
      });
      const name = document.createElement('span');
      name.className = 'agent-tab-name';
      button.addEventListener('click', () => {
        // This is a user tab switch, not an agent request or lease rebind.
        void chrome.tabs.update(tab.tabId, { active: true }).then(
          () => {
            agentTabRow.open = false;
          },
          () => {
            button.title = 'Could not switch to this tab. Try again.';
          }
        );
      });
      const chip = document.createElement('span');
      chip.className = 'agent-tab-count activity-tokens';
      const recency = document.createElement('span');
      recency.className = 'agent-tab-recency';
      button.append(icon, name, recency, chip);
      button.append(panelIcon('switch'));
      item.append(button);
    }
    const button = item.querySelector('button') as HTMLButtonElement;
    const icon = item.querySelector('.agent-tab-icon') as HTMLImageElement;
    const iconUrl = tab.favIconUrl || '';
    // Do not reload failed icons on every activity update. Retry when the URL changes.
    if (icon.dataset.faviconUrl !== iconUrl) {
      icon.dataset.faviconUrl = iconUrl;
      icon.src = iconUrl || DEFAULT_TAB_ICON;
    }
    const name = item.querySelector('.agent-tab-name') as HTMLSpanElement;
    const chip = item.querySelector('.agent-tab-count') as HTMLSpanElement;
    const recency = item.querySelector('.agent-tab-recency') as HTMLSpanElement;
    recency.dataset.lastActivityAt = String(tab.lastActivityAt ?? '');
    name.textContent = tab.title || `Tab ${tab.tabId}`;
    item.title = name.textContent;
    button.title = name.textContent;
    button.setAttribute('aria-label', `Switch to tab: ${name.textContent}`);
    const count = tab.actionCount ?? 0;
    chip.textContent = `${count} ${count === 1 ? 'action' : 'actions'}`;
    chip.title = `${count} recent ${count === 1 ? 'action' : 'actions'}`;
    chip.setAttribute('aria-label', chip.title);
    if (agentTabsList.children[index] !== item) {
      agentTabsList.insertBefore(item, agentTabsList.children[index] ?? null);
    }
  }
  for (const item of existingItems.values()) item.remove();
  agentTabsList.hidden = tabs.length === 0;
  updateAgentTabAges();
  syncAgentTabAgeTimer();
}

function updateAgentTabAges(): void {
  const now = Date.now();
  for (const recency of agentTabsList.querySelectorAll<HTMLElement>('.agent-tab-recency')) {
    const age = formatTabActivityAge(Number(recency.dataset.lastActivityAt), now);
    recency.textContent = age;
    recency.hidden = !age;
    recency.title = age ? `Last active ${age} ago` : '';
  }
}

function syncAgentTabAgeTimer(): void {
  if (!agentTabRow.hidden && agentTabRow.open) {
    if (agentTabAgeTimer === null) agentTabAgeTimer = setInterval(updateAgentTabAges, 1000);
  } else if (agentTabAgeTimer !== null) {
    clearInterval(agentTabAgeTimer);
    agentTabAgeTimer = null;
  }
}

function startNativeConnectionCheck(): void {
  if (nativeStartupTimer !== null) return;
  nativeStartupPending = true;
  nativeStartupTimer = setTimeout(() => {
    nativeStartupTimer = null;
    nativeStartupPending = false;
    renderNativeStatus(
      latestNativeStatus.connected,
      latestNativeStatus.error,
      latestNativeStatus.unstable
    );
  }, NATIVE_STARTUP_GRACE_MS);
}

function renderNativeStatus(
  connected: boolean,
  error?: string | undefined,
  unstable: boolean = false
): void {
  latestNativeStatus = { connected, error, unstable };
  if (connected) {
    nativeStartupPending = false;
    if (nativeStartupTimer !== null) {
      clearTimeout(nativeStartupTimer);
      nativeStartupTimer = null;
    }
  } else if (nativeIndicator.dataset.connected === 'true') {
    showRecovery(true);
    startNativeConnectionCheck();
  }
  const loading = nativeStartupPending && !connected;
  const view = getSidepanelNativeStatusView({
    connected,
    error,
    runtimeId: chrome.runtime.id,
    publishedExtensionId: PUBLISHED_EXTENSION_ID,
  });
  nativeIndicator.dataset.connected = String(connected);
  nativeIndicator.title = view.label;
  nativeIndicator.setAttribute('aria-label', view.label);

  if (!connected) {
    renderCommand(setupInstallCmd, view.installCommand);
    agentTabRow.hidden = true;
    agentTabRow.open = false;
    syncAgentTabAgeTimer();
    otherWindows.hidden = true;
    otherWindows.open = false;
    otherWindowsList.replaceChildren();
    currentOtherWindowsKey = null;
    windowActionPending = false;
    disableLabel.textContent = disableText;
    otherWindowsDisable.disabled = true;
    renderHostVersion(null);
    renderProxyStatus(null);
    hideSetupContextMenu();
  }
  syncConnectedSectionsVisibility();
  if (!connected) stopSetupStatusPolling();

  if (loading) {
    if (nativeDiagnosticTimer !== null) {
      clearTimeout(nativeDiagnosticTimer);
      nativeDiagnosticTimer = null;
    }
    hideSidepanelDiagnostic();
    return;
  }
  if (unstable) {
    // A flapping connection reconnects before the offline diagnostic delay
    // elapses, so surface the crash-loop hint immediately and keep it visible
    // across the connected/disconnected flips.
    if (nativeDiagnosticTimer) {
      clearTimeout(nativeDiagnosticTimer);
      nativeDiagnosticTimer = null;
    }
    showSidepanelDiagnostic(getUnstableConnectionDiagnostic(error ?? latestState?.nativeError));
    return;
  }

  if (connected) {
    if (nativeDiagnosticTimer) {
      clearTimeout(nativeDiagnosticTimer);
      nativeDiagnosticTimer = null;
    }
    hideSidepanelDiagnostic();
  } else if (!nativeDiagnosticTimer) {
    nativeDiagnosticTimer = setTimeout(() => {
      nativeDiagnosticTimer = null;
      showSidepanelDiagnostic(view.diagnosticMessage);
    }, NATIVE_DIAGNOSTIC_DELAY_MS);
  }
}

function renderHostVersion(hostVersion: string | null): void {
  extensionVersion.textContent = `Extension: v${manifest.version_name ?? manifest.version}\nHarness: ${hostVersion ? `v${hostVersion}` : 'disconnected'}`;
  const label = versionLabel(hostVersion);
  if (daemonBuild.textContent !== label) {
    daemonBuild.textContent = label;
    renderVersionDifference(hostVersion);
  }
  renderVersionMismatch(hostVersion);
}

function renderVersionDifference(hostVersion: string | null): void {
  const difference = getVersionDifference(manifest.version, hostVersion);
  versionDifference.hidden = !difference;
  versionDifference.replaceChildren();
  if (!difference) return;

  const [icon, label] = {
    patch: ['aligned', 'Versions aligned'],
    minor: ['warning', 'Minor versions differ'],
    major: ['critical', 'Major versions differ'],
  }[difference.kind];
  const heading = document.createElement('strong');
  heading.append(panelIcon(icon), label);
  const comparison = document.createElement('code');
  comparison.textContent = difference.comparison;
  versionDifference.dataset.kind = difference.kind;
  versionDifference.append(heading, comparison);
  if (difference.kind === 'major') {
    const guidance = document.createElement('span');
    guidance.textContent = difference.guidance;
    versionDifference.append(guidance);
  }
}

function renderVersionMismatch(cliVersion: string | null): void {
  const extensionVersion =
    typeof chrome.runtime.getManifest === 'function' ? chrome.runtime.getManifest().version : null;
  const view = getVersionMismatchView(extensionVersion, cliVersion, {
    nativeUpdateSupported: latestState?.nativeUpdateSupported === true,
    installCommand: standaloneInstallCommand,
  });
  const failed = view?.advisory && latestState?.nativeUpdateFailed;
  currentVersionMismatchKey = view ? `${view.key}:${failed ? 'failed' : 'advisory'}` : null;
  if (
    !view ||
    currentVersionMismatchKey === dismissedVersionMismatchKey ||
    (view.advisory && latestState?.nativeUpdateSupported && !failed)
  ) {
    versionMismatchBanner.hidden = true;
    versionMismatchMessage.textContent = '';
    versionMismatchCommands.replaceChildren();
    versionMismatchCommands.hidden = true;
    return;
  }

  versionMismatchMessage.textContent = view.message;
  if (failed) {
    const heading = document.createElement('strong');
    heading.append(panelIcon('update'), 'Automatic update failed');
    versionMismatchMessage.prepend(heading);
  }
  const commands = view.commands ?? [];
  versionMismatchCommands.replaceChildren(
    ...commands.map((text, index) => copyCommand(text, commands.length > 1 ? index + 1 : undefined))
  );
  versionMismatchCommands.hidden = commands.length === 0;
  versionMismatchBanner.setAttribute('role', view.advisory ? 'status' : 'alert');
  versionMismatchBanner.hidden = false;
}

function renderProxyStatus(proxy: DaemonProxyStatus | null): void {
  proxyStatusEl.hidden = !proxy?.enabled;
  if (proxyStatusEl.hidden) proxyStatusEl.open = false;
  document.getElementById('proxy-endpoint')!.textContent = proxy?.endpoint ?? '';
}

function showSidepanelDiagnostic(message: string): void {
  let el = document.getElementById('native-diagnostic');
  if (!el) {
    el = document.createElement('div');
    el.id = 'native-diagnostic';
    el.style.cssText =
      'padding:8px 12px;margin:8px 0;background:var(--status-badge-bg,#fef3cd);color:var(--text-primary,#856404);border-radius:6px;font-size:12px;line-height:1.4';
    setupSection.after(el);
  }
  el.textContent = message;
  el.hidden = false;
}

function hideSidepanelDiagnostic() {
  const el = document.getElementById('native-diagnostic');
  if (el) {
    el.remove();
  }
}

function syncConnectedSectionsVisibility(): void {
  const connected = nativeIndicator.dataset.connected === 'true';
  // Keep the connecting view until the first setup response selects a screen.
  const loading = connected ? agentSetup.checking : nativeStartupPending;
  nativeLoading.hidden = !loading;
  const configured = connected && !loading && !agentSetup.active;
  agentSetup.show(connected);
  if (connected) showRecovery(false);
  setupSection.hidden = connected ? !agentSetup.reviewingInstall : nativeStartupPending;
  setupRecover.hidden = connected;
  setupCheckHint.hidden = connected;
  setupFooter.hidden = configured || loading;
  if (!setupRetry.disabled) setupRetry.textContent = connected ? 'Continue' : 'Check connection';
  controlSection.hidden = !configured;
  syncWildlife();
  views.hidden = !configured;
  if (!configured) {
    accessOptions.open = false;
    otherWindows.open = false;
  }
  syncViews();
}

function syncSetupStatusPolling(): void {
  setupStatusPollTimer = syncSetupStatusPollingState({
    connected: nativeIndicator.dataset.connected === 'true',
    installationHidden: installationSection.hidden && !agentSetup.active,
    installationOpen: agentSetup.active || !installationSection.hidden,
    currentTimer: setupStatusPollTimer,
    pollMs: SETUP_STATUS_POLL_MS,
    refresh: requestSetupStatusRefresh,
  });
}

function stopSetupStatusPolling(): void {
  if (!setupStatusPollTimer) {
    return;
  }
  clearInterval(setupStatusPollTimer);
  setupStatusPollTimer = null;
}

function requestSetupStatusRefresh(): void {
  port.postMessage({ type: 'setup.status.refresh' });
}

function renderSetupStatus(
  setupStatus: SetupStatus | null,
  pending: boolean,
  error: string | null,
  installPendingKey: string | null,
  installError: string | null
): void {
  const view = getSetupStatusView(setupStatus, pending, error, installError);
  setupStatusNote.textContent = view.note;
  setupStatusNote.hidden = view.noteHidden;

  if (view.placeholder) {
    setupStatusMatrix.replaceChildren(createStatusPlaceholder(view.placeholder));
    return;
  }

  setupStatusMatrix.replaceChildren(renderSetupMatrix(view.rows, installPendingKey));
}

function renderSetupMatrix(rows: SetupMatrixRow[], installPendingKey: string | null): HTMLElement {
  const table = document.createElement('table');
  table.className = 'setup-status-matrix';

  const thead = document.createElement('thead');
  const headerRow = document.createElement('tr');
  for (const heading of ['Client', 'MCP', 'CLI']) {
    const th = document.createElement('th');
    th.textContent = heading;
    headerRow.append(th);
  }
  thead.append(headerRow);

  const tbody = document.createElement('tbody');
  for (const row of rows) {
    const tr = document.createElement('tr');

    const labelCell = document.createElement('td');
    labelCell.className = 'setup-matrix-client';
    labelCell.textContent = row.label;

    const mcpCell = document.createElement('td');
    mcpCell.append(renderMcpMatrixCell(row, installPendingKey));

    const skillCell = document.createElement('td');
    skillCell.append(renderSkillMatrixCell(row, installPendingKey));

    tr.append(labelCell, mcpCell, skillCell);
    tbody.append(tr);
  }

  table.append(thead, tbody);
  return table;
}

function renderMcpMatrixCell(row: SetupMatrixRow, installPendingKey: string | null): HTMLElement {
  return renderSetupMatrixCell(getMcpSetupCellState(row, installPendingKey));
}

function renderSkillMatrixCell(row: SetupMatrixRow, installPendingKey: string | null): HTMLElement {
  return renderSetupMatrixCell(getSkillSetupCellState(row, installPendingKey));
}

function renderSetupMatrixCell(cellState: SetupMatrixCellState): HTMLElement {
  if (cellState.kind === 'muted') {
    return createMatrixMutedValue(cellState.text);
  }

  if (cellState.kind === 'badge') {
    return createMatrixBadge(
      cellState.label,
      cellState.ok,
      cellState.title,
      cellState.contextAction ?? null
    );
  }

  const button = createSetupActionButton(
    cellState.setupKind,
    cellState.target,
    cellState.pending,
    cellState.variant,
    cellState.label,
    cellState.pendingLabel
  );
  if (cellState.title) {
    button.title = cellState.title;
  }
  if (cellState.contextAction) {
    assignSetupContext(button, cellState.contextAction);
  }
  return button;
}

function createSetupActionButton(
  kind: 'mcp' | 'skill',
  target: string,
  pending: boolean,
  variant: 'install' | 'update',
  label: string,
  pendingLabel: string
): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'setup-install-button';
  button.dataset.action = 'setup-install';
  button.dataset.kind = kind;
  button.dataset.target = target;
  button.dataset.variant = variant;
  button.disabled = pending;
  button.textContent = pending ? pendingLabel : label;
  button.addEventListener('click', () => {
    if (button.disabled) {
      return;
    }
    hideSetupContextMenu();
    button.disabled = true;
    button.textContent = pendingLabel;
    port.postMessage(createSetupInstallMessage(kind, target));
  });
  return button;
}

function createMatrixBadge(
  label: string,
  ok: boolean,
  title: string,
  contextAction: SetupContextAction | null = null
): HTMLElement {
  const badge = document.createElement('span');
  badge.className = 'setup-status-badge';
  badge.dataset.ok = String(ok);
  badge.textContent = label;
  badge.title = title;
  if (contextAction) {
    assignSetupContext(badge, contextAction);
  }
  return badge;
}

function createMatrixMutedValue(text: string): HTMLElement {
  const value = document.createElement('span');
  value.className = 'setup-matrix-muted';
  value.textContent = text;
  return value;
}

function assignSetupContext(element: HTMLElement, contextAction: SetupContextAction): void {
  element.dataset.contextKind = contextAction.kind;
  element.dataset.contextTarget = contextAction.target;
  element.dataset.contextCopyLabel = contextAction.copyLabel;
  element.dataset.contextCopyText = contextAction.copyText;
  if (contextAction.reinstallLabel) {
    element.dataset.contextReinstallLabel = contextAction.reinstallLabel;
  } else {
    delete element.dataset.contextReinstallLabel;
  }
  if (contextAction.uninstallLabel) {
    element.dataset.contextUninstallLabel = contextAction.uninstallLabel;
  } else {
    delete element.dataset.contextUninstallLabel;
  }
}

function showSetupContextMenu(
  clientX: number,
  clientY: number,
  contextAction: SetupContextAction
): void {
  setupContextMenu.replaceChildren();

  const copyButton = document.createElement('button');
  copyButton.type = 'button';
  copyButton.className = 'setup-context-menu-item';
  copyButton.textContent = contextAction.copyLabel;
  copyButton.addEventListener(
    'click',
    () => {
      navigator.clipboard.writeText(contextAction.copyText).catch(() => {
        // Ignore clipboard failures; the menu still exposes the path in the title.
      });
      hideSetupContextMenu();
    },
    { once: true }
  );
  setupContextMenu.append(copyButton);

  if (contextAction.reinstallLabel) {
    const reinstallButton = document.createElement('button');
    reinstallButton.type = 'button';
    reinstallButton.className = 'setup-context-menu-item';
    reinstallButton.textContent = contextAction.reinstallLabel;
    reinstallButton.addEventListener(
      'click',
      () => {
        port.postMessage(createSetupInstallMessage(contextAction.kind, contextAction.target));
        hideSetupContextMenu();
      },
      { once: true }
    );
    setupContextMenu.append(reinstallButton);
  }

  if (contextAction.uninstallLabel) {
    const uninstallButton = document.createElement('button');
    uninstallButton.type = 'button';
    uninstallButton.className = 'setup-context-menu-item';
    uninstallButton.dataset.destructive = 'true';
    uninstallButton.textContent = contextAction.uninstallLabel;
    uninstallButton.addEventListener(
      'click',
      () => {
        port.postMessage(
          createSetupInstallMessage(contextAction.kind, contextAction.target, 'uninstall')
        );
        hideSetupContextMenu();
      },
      { once: true }
    );
    setupContextMenu.append(uninstallButton);
  }

  setupContextMenu.hidden = false;
  const { width, height } = setupContextMenu.getBoundingClientRect();
  setupContextMenu.style.left = `${menuOffset(clientX, width, window.innerWidth)}px`;
  setupContextMenu.style.top = `${menuOffset(clientY, height, window.innerHeight)}px`;
}

/** Keep a corner at the pointer, flipping each axis independently near an edge. */
function menuOffset(pointer: number, size: number, viewport: number): number {
  const inset = 8;
  const end = viewport - inset - size;
  if (pointer <= end) return Math.max(inset, pointer);
  if (pointer - size >= inset) return pointer - size;
  return pointer < viewport / 2 ? Math.max(inset, end) : inset;
}

function hideSetupContextMenu(): void {
  setupContextMenu.hidden = true;
  setupContextMenu.replaceChildren();
}

function createStatusPlaceholder(text: string): HTMLElement {
  const row = document.createElement('div');
  row.className = 'setup-status-placeholder';
  row.textContent = text;
  return row;
}
