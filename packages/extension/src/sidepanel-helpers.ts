import { normalizeBridgeCaller } from '../../../protocol/src/caller.js';

export type VersionMismatchView = {
  key: string;
  message: string;
  /** Shell commands shown apart from the prose so they read as copyable code. */
  commands?: string[];
  advisory?: true;
};

export function getAgentTabsInlineHeight(
  availableHeight: number,
  contentHeight: number
): number | null {
  if (!Number.isFinite(availableHeight) || !Number.isFinite(contentHeight) || contentHeight <= 0)
    return null;
  // Keep at least two tab rows usable when the rest of the list needs scrolling.
  const minimumHeight = Math.min(contentHeight, 2 * 32 + 13);
  return availableHeight >= minimumHeight ? Math.min(availableHeight, contentHeight) : null;
}

export function formatTabActivityAge(lastActivityAt: number | undefined, now = Date.now()): string {
  if (
    lastActivityAt == null ||
    !Number.isFinite(lastActivityAt) ||
    lastActivityAt <= 0 ||
    !Number.isFinite(now)
  ) {
    return '';
  }
  const elapsedSeconds = Math.floor(Math.max(0, now - lastActivityAt) / 1000);
  if (elapsedSeconds < 60) return '<1m';
  return `${Math.floor(elapsedSeconds / 60)}m ${elapsedSeconds % 60}s`;
}

export type IntervalScheduler = (
  handler: () => void,
  timeout?: number
) => ReturnType<typeof setInterval>;
export type SidepanelCurrentTab = {
  tabId: number;
  windowId: number;
  title: string;
  url: string;
  enabled: boolean;
  accessScope?: 'tab';
  accessRequested: boolean;
  restricted: boolean;
  accessRequestContext?: import('./background-state.js').AccessRequestContext | null;
};

export type McpClientInstallState = {
  configured: boolean;
};

export type McpClientSetupState = {
  key: string;
  label: string;
  detected: boolean;
  configPath: string;
  configured: boolean;
  stale?: boolean;
};

export type SkillInstallState = {
  exists: boolean;
  managed?: boolean;
};

export type SkillTargetInstallState = {
  skills: SkillInstallState[];
};

export type SkillTargetSetupState = {
  key: string;
  label: string;
  detected: boolean;
  basePath: string;
  installed: boolean;
  managed: boolean;
  installedVersion: string | null;
  currentVersion: string | null;
  updateAvailable: boolean;
  skills: SkillInstallState[];
};

export type SetupStatusInstallState = {
  scope?: 'global' | 'local';
  mcpClients: Array<McpClientInstallState | McpClientSetupState>;
  skillTargets: Array<SkillTargetInstallState | SkillTargetSetupState>;
};

export type SetupMatrixRow = {
  key: string;
  label: string;
  mcpClient: McpClientSetupState | null;
  skillTarget: SkillTargetSetupState | null;
};

export type SetupContextAction = {
  kind: 'mcp' | 'skill';
  target: string;
  copyLabel: string;
  copyText: string;
  reinstallLabel?: string;
  uninstallLabel?: string;
};

export type SetupMatrixCellState =
  | {
      kind: 'muted';
      text: string;
    }
  | {
      kind: 'badge';
      label: string;
      ok: boolean;
      title: string;
      contextAction?: SetupContextAction;
    }
  | {
      kind: 'button';
      setupKind: 'mcp' | 'skill';
      target: string;
      pending: boolean;
      variant: 'install' | 'update';
      label: string;
      pendingLabel: string;
      title?: string;
      contextAction?: SetupContextAction;
    };

export type SetupStatusViewState = {
  summaryNote: string;
  summaryHidden: boolean;
  note: string;
  noteHidden: boolean;
  placeholder: string | null;
  rows: SetupMatrixRow[];
  autoExpandHostSetup: boolean;
};

export type SidepanelCurrentTabViewState = {
  buttonLabel: string;
  buttonDisabled: boolean;
  buttonEnabled: boolean;
  attention: boolean;
  errorMessage: string | null;
};

export type SidepanelAgentStatusViewState = {
  title: string;
  detail: string;
  disclosureHidden: boolean;
};

const MANAGED_CLIENT_PACKAGE = '@browserbridge/bbx';
import { PUBLISHED_EXTENSION_ID } from './install-targets.js';
export { PUBLISHED_EXTENSION_ID };

export function getNpmInstallCommand(version: string): string {
  const versionMatch = /^(\d+\.\d+)(?:\.|$)/u.exec(version);
  return `npm install -g ${MANAGED_CLIENT_PACKAGE}${versionMatch ? `@${versionMatch[1]}` : ''}`;
}

export function getStandaloneInstallView(
  version: string,
  platform: { os: string; arch: string },
  runtimeId: string
): { label: string; command: string } | null {
  if (!/^\d+\.\d+\.\d+(?:\.\d+)?$/u.test(version) || !/^[a-z]{32}$/u.test(runtimeId)) {
    return null;
  }
  const arch =
    platform.arch === 'arm' || platform.arch === 'arm64'
      ? 'arm64'
      : platform.arch === 'x86-64'
        ? 'x64'
        : null;
  if (!arch) return null;
  const scriptsUrl = 'https://raw.githubusercontent.com/koltyakov/browser-bridge/main/scripts';
  const customExtension = runtimeId !== PUBLISHED_EXTENSION_ID;
  if (platform.os === 'win' && arch === 'x64') {
    const extensionOption = customExtension ? ` -ExtensionId '${runtimeId}'` : '';
    return {
      label: 'Windows x64 · Run in PowerShell',
      command: customExtension
        ? `& ([scriptblock]::Create((irm '${scriptsUrl}/install.ps1')))${extensionOption}`
        : `irm ${scriptsUrl}/install.ps1 | iex`,
    };
  }
  if (platform.os !== 'mac' && platform.os !== 'linux') return null;
  const extensionOption = customExtension ? ` BBX_EXTENSION_ID=${runtimeId}` : '';
  return {
    label: `${platform.os === 'mac' ? 'macOS' : 'Linux'} ${arch} · Run in Terminal`,
    command: `curl -fsSL ${scriptsUrl}/install.sh |${extensionOption} sh`,
  };
}

/** Minor drift is advisory, never a connection or access gate. Only recommend
the update command when the host explicitly advertises feed-free support. */
export function getVersionMismatchView(
  extensionVersion: string | null | undefined,
  cliVersion: string | null | undefined,
  update: { nativeUpdateSupported?: boolean; installCommand?: string | null } = {}
): VersionMismatchView | null {
  const extensionMajor = getMajorVersion(extensionVersion);
  const cliMajor = getMajorVersion(cliVersion);
  if (!extensionMajor || !cliMajor) {
    return null;
  }
  if (extensionMajor === cliMajor) {
    const extensionMinor = Number(extensionVersion?.split('.')[1]);
    const cliMinor = Number(cliVersion?.split('.')[1]);
    // Patch differences and a newer native host require no binary upgrade.
    if (extensionMinor <= cliMinor) return null;
    const [recommendation, commands] = update.nativeUpdateSupported
      ? ['Update and restart BBX:', ['bbx update', 'bbx restart']]
      : update.installCommand
        ? ['Run the native installer script:', [update.installCommand]]
        : ['Run the native installer script shown in Host Setup.', []];
    return {
      key: `${extensionVersion}:${cliVersion}:${update.nativeUpdateSupported ? 'update' : 'installer'}`,
      advisory: true,
      message: `BBX v${cliVersion} is older than extension v${extensionVersion}. The major versions match, so Browser Bridge can keep working. Updating the BBX binary is recommended. ${recommendation}`,
      ...(commands.length ? { commands } : {}),
    };
  }

  return {
    key: `${extensionVersion}:${cliVersion}`,
    message: `CLI v${cliVersion} and extension v${extensionVersion} use different protocol versions. Update the CLI and extension to compatible releases.`,
  };
}

function getMajorVersion(version: string | null | undefined): string | null {
  const match = typeof version === 'string' ? /^(\d+)\.(\d+)(?:\.|$)/u.exec(version) : null;
  return match ? match[1] : null;
}

function getSetupInstallState(setupStatus: SetupStatusInstallState): {
  hasConfiguredMcp: boolean;
  hasInstalledCliSkill: boolean;
} {
  const hasConfiguredMcp = setupStatus.mcpClients.some((client) => client.configured);
  const hasInstalledCliSkill = setupStatus.skillTargets.some((target) =>
    target.skills.some((skill) => skill.exists)
  );
  return { hasConfiguredMcp, hasInstalledCliSkill };
}

/** Auto-expand Host Setup when the panel opens into a completely unconfigured
machine: no MCP clients configured and no CLI skill present anywhere. */
export function shouldAutoExpandHostSetup(setupStatus: SetupStatusInstallState | null): boolean {
  if (!setupStatus) {
    return false;
  }

  const { hasConfiguredMcp, hasInstalledCliSkill } = getSetupInstallState(setupStatus);
  if (hasConfiguredMcp) {
    return false;
  }
  return !hasInstalledCliSkill;
}

/** Pick which prompt-example set to show in the side panel.

- `mcp`: MCP is installed, CLI skill is not.
- `cli`: CLI skill is installed, MCP is not.
- `grouped`: neither is installed, or both are installed. */
export function getPromptExamplesMode(
  setupStatus: SetupStatusInstallState | null
): 'mcp' | 'cli' | 'grouped' {
  if (!setupStatus) {
    return 'grouped';
  }

  const { hasConfiguredMcp, hasInstalledCliSkill } = getSetupInstallState(setupStatus);
  if (hasConfiguredMcp && !hasInstalledCliSkill) {
    return 'mcp';
  }
  if (hasInstalledCliSkill && !hasConfiguredMcp) {
    return 'cli';
  }
  return 'grouped';
}

/** Pick the explicit activity source tag to display in the side panel. */
export function getActivitySourceTag(
  source: string | null | undefined,
  mcpEra: string | null | undefined
): '' | 'CLI' | 'MCP' | 'MCP Legacy' | 'MCP Modern' {
  if (source === 'cli') return 'CLI';
  if (source !== 'mcp') return '';
  if (mcpEra === 'legacy') return 'MCP Legacy';
  if (mcpEra === 'modern') return 'MCP Modern';
  return 'MCP';
}

/** Split MCP activity metadata into compact source and version pills. */
export function getActivitySourcePills(
  source: string | null | undefined,
  mcpEra: string | null | undefined
): { source: '' | 'CLI' | 'MCP'; version: '' | 'v1' | 'v2' } {
  if (source === 'cli') return { source: 'CLI', version: '' };
  if (source !== 'mcp') return { source: '', version: '' };
  if (mcpEra === 'legacy') return { source: 'MCP', version: 'v1' };
  if (mcpEra === 'modern') return { source: 'MCP', version: 'v2' };
  return { source: 'MCP', version: '' };
}

/** Caller details stay in the existing source pill's native hover tooltip. */
export function getActivityCallerTooltip(value: unknown): string {
  const caller = normalizeBridgeCaller(value);
  if (!caller) return '';
  const lines = [caller.name];
  if (caller.version) lines.push(`Version: ${caller.version}`);
  if (caller.source === 'mcp') {
    lines.push('Detected with MCP client');
  } else if (caller.source === 'explicit') {
    lines.push('Reported by BBX_AGENT');
  } else {
    lines.push('Detected via env var');
  }
  return lines.join('\n');
}

export function getSetupStatusView(
  setupStatus: SetupStatusInstallState | null,
  pending: boolean,
  error: string | null,
  installError: string | null
): SetupStatusViewState {
  if (!setupStatus && pending) {
    return {
      summaryNote: '',
      summaryHidden: true,
      note: 'Checking global host setup…',
      noteHidden: false,
      placeholder: 'Checking detected clients…',
      rows: [],
      autoExpandHostSetup: false,
    };
  }

  if (!setupStatus) {
    return {
      summaryNote: '',
      summaryHidden: true,
      note: installError || error || 'Global host setup is unavailable.',
      noteHidden: false,
      placeholder: 'No host setup status yet.',
      rows: [],
      autoExpandHostSetup: false,
    };
  }

  const noteParts: string[] = [];
  if (installError) {
    noteParts.push(`Last install failed: ${installError}`);
  } else if (error) {
    noteParts.push(error);
  }

  const rows = buildSetupMatrixRows(setupStatus);
  return {
    summaryNote:
      setupStatus.scope === 'local' ? '* Project installs only' : '* Global installs only',
    summaryHidden: false,
    note: noteParts.join(' '),
    noteHidden: noteParts.length === 0,
    placeholder: rows.length ? null : 'No supported clients or agents were detected.',
    rows,
    autoExpandHostSetup: shouldAutoExpandHostSetup(setupStatus),
  };
}

export function buildSetupMatrixRows(setupStatus: SetupStatusInstallState): SetupMatrixRow[] {
  const rowsByKey: Map<string, SetupMatrixRow> = new Map();
  // The native agent registry owns ordering. Include hidden entries when
  // ranking so a skill-only row keeps its registry position after filtering.
  const rank = new Map<string, number>();
  for (const entry of [...setupStatus.mcpClients, ...setupStatus.skillTargets]) {
    if ('key' in entry && typeof entry.key === 'string' && !rank.has(entry.key)) {
      rank.set(entry.key, rank.size);
    }
  }

  for (const entry of setupStatus.mcpClients) {
    if (!isMcpClientSetupState(entry) || !shouldRenderMcpClientRow(entry)) {
      continue;
    }
    if (!rowsByKey.has(entry.key)) {
      rowsByKey.set(entry.key, {
        key: entry.key,
        label: entry.label,
        mcpClient: entry,
        skillTarget: null,
      });
    } else {
      const row = rowsByKey.get(entry.key);
      if (row) {
        row.mcpClient = entry;
      }
    }
  }

  for (const entry of setupStatus.skillTargets) {
    if (!isSkillTargetSetupState(entry) || !shouldRenderSkillTargetRow(entry)) {
      continue;
    }
    if (!rowsByKey.has(entry.key)) {
      rowsByKey.set(entry.key, {
        key: entry.key,
        label: entry.label,
        mcpClient: null,
        skillTarget: entry,
      });
    } else {
      const row = rowsByKey.get(entry.key);
      if (row) {
        row.skillTarget = entry;
      }
    }
  }

  return [...rowsByKey.entries()]
    .sort(([leftKey], [rightKey]) => (rank.get(leftKey) ?? 0) - (rank.get(rightKey) ?? 0))
    .map(([, row]) => row);
}

export function getMcpSetupCellState(
  row: SetupMatrixRow,
  installPendingKey: string | null
): SetupMatrixCellState {
  const entry = row.mcpClient;
  if (!entry) {
    if (row.key === 'agents') {
      return {
        kind: 'button',
        setupKind: 'mcp',
        target: row.key,
        pending: installPendingKey === getInstallKey('mcp', row.key),
        variant: 'install',
        label: 'Install',
        pendingLabel: '...',
        title: 'Install Browser Bridge MCP for generic agents',
      };
    }
    return { kind: 'muted', text: '-' };
  }

  if (entry.configured && !entry.stale) {
    return {
      kind: 'badge',
      label: 'Installed',
      ok: true,
      title: entry.configPath,
      contextAction: {
        kind: 'mcp',
        target: row.key,
        copyLabel: 'Copy MCP config path',
        copyText: entry.configPath,
        reinstallLabel: 'Re-install MCP',
        uninstallLabel: 'Uninstall MCP',
      },
    };
  }

  return {
    kind: 'button',
    setupKind: 'mcp',
    target: row.key,
    pending: installPendingKey === getInstallKey('mcp', row.key),
    variant: 'install',
    label: 'Install',
    pendingLabel: '...',
    title: entry.configPath,
  };
}

export function getSkillSetupCellState(
  row: SetupMatrixRow,
  installPendingKey: string | null
): SetupMatrixCellState {
  const entry = row.skillTarget;
  if (!entry) {
    return { kind: 'muted', text: '-' };
  }

  const reinstallLabel = getSkillReinstallLabel(entry);
  const uninstallLabel = getSkillUninstallLabel(entry);

  const installable = entry.skills.every((skill) => !skill.exists || skill.managed);
  if (!installable) {
    return {
      kind: 'badge',
      label: 'Custom',
      ok: false,
      title: entry.basePath,
      contextAction: {
        kind: 'skill',
        target: row.key,
        copyLabel: 'Copy CLI skill folder path',
        copyText: entry.basePath,
      },
    };
  }

  const contextAction: SetupContextAction = {
    kind: 'skill',
    target: row.key,
    copyLabel: 'Copy CLI skill folder path',
    copyText: entry.basePath,
    reinstallLabel,
    uninstallLabel,
  };

  if (entry.installed && entry.managed && !entry.updateAvailable) {
    return {
      kind: 'badge',
      label: 'Installed',
      ok: true,
      title: createSkillCellTitle(entry),
      contextAction,
    };
  }

  if (entry.installed && entry.managed && entry.updateAvailable) {
    return {
      kind: 'button',
      setupKind: 'skill',
      target: row.key,
      pending: installPendingKey === getInstallKey('skill', row.key),
      variant: 'update',
      label: 'Update',
      pendingLabel: 'Updating…',
      title: createSkillCellTitle(entry),
      contextAction,
    };
  }

  return {
    kind: 'button',
    setupKind: 'skill',
    target: row.key,
    pending: installPendingKey === getInstallKey('skill', row.key),
    variant: 'install',
    label: 'Install',
    pendingLabel: '...',
    title: entry.basePath,
  };
}

export function shouldPollSetupStatus(
  connected: boolean,
  installationHidden: boolean,
  installationOpen: boolean
): boolean {
  return connected && !installationHidden && installationOpen;
}

export type PromptExamplesGroup = {
  title: string | null;
  prompts: readonly string[];
};

export type PromptExampleItem = {
  copyPrompt: string;
  copyLabel: string;
};

export type PromptExamplesRenderGroup = {
  title: string | null;
  prompts: PromptExampleItem[];
};

export type SidepanelNativeStatusView = {
  hidden: boolean;
  installCommand: string;
  skillCommand: string;
  mcpCommand: string;
  label: string;
  diagnosticCommand: string;
  diagnosticMessage: string;
};

function getNativeDiagnosticMessage(error: string | undefined, installCommand: string): string {
  const originalError = typeof error === 'string' ? error : '';
  const normalizedError = originalError.trim();
  if (!normalizedError) {
    return `Native host not connected. Install Browser Bridge with npm or a standalone binary, then run ${installCommand} to register this browser.`;
  }

  if (
    /native messaging host not found|specified native messaging host not found|forbidden/i.test(
      normalizedError
    )
  ) {
    return `Native host not connected. Run ${installCommand} to register this browser. Details: ${normalizedError}`;
  }

  if (/bridge\.sock|ENOENT|ECONNREFUSED|daemon/i.test(normalizedError)) {
    return `Native host unreachable for 10s. Last error: ${normalizedError} Run: bbx-daemon or bbx doctor`;
  }

  if (/\b(?:native )?host (?:has )?exited\b/i.test(normalizedError)) {
    return `The native host exited or failed to start. Possible causes include launcher failures, permissions, or browser confinement. Browser error: ${originalError}`;
  }

  return `Native host unreachable for 10s. Last error: ${normalizedError} Run: bbx doctor`;
}

export function normalizeSidepanelToggleError(errorMessage: string): string {
  const friendly = errorMessage.replace(/^CONTENT_SCRIPT_UNAVAILABLE:\s*/i, '');
  if (friendly === 'TAB_MISMATCH') {
    return 'This tab is no longer available. Switch to an open tab and try again.';
  }
  if (friendly === 'ACCESS_DENIED') {
    return 'Browser Bridge is off for this window.';
  }
  return friendly;
}

export function getSidepanelCurrentTabView(
  currentTab: SidepanelCurrentTab | null
): SidepanelCurrentTabViewState {
  if (!currentTab) {
    return {
      buttonLabel: 'Window Access Unavailable',
      buttonDisabled: true,
      buttonEnabled: false,
      attention: false,
      errorMessage: null,
    };
  }

  if (currentTab.restricted && currentTab.enabled) {
    return {
      buttonLabel:
        currentTab.accessScope === 'tab' ? 'Disable tab access' : 'Disable window access',
      buttonDisabled: false,
      buttonEnabled: true,
      attention: false,
      errorMessage:
        'This page cannot be interacted with. Switch to a normal web page to inspect and interact.',
    };
  }

  return {
    buttonLabel: currentTab.enabled
      ? currentTab.accessScope === 'tab'
        ? 'Disable tab access'
        : 'Disable window access'
      : 'Enable window access',
    buttonDisabled: !currentTab.url,
    buttonEnabled: currentTab.enabled,
    attention: currentTab.accessRequested && !currentTab.enabled,
    errorMessage: null,
  };
}

export function getSidepanelAgentStatusView(
  currentTab: SidepanelCurrentTab | null
): SidepanelAgentStatusViewState {
  if (!currentTab) {
    return {
      title: 'Window access unavailable',
      detail: 'Open a normal web page in this browser window to enable Browser Bridge.',
      disclosureHidden: false,
    };
  }

  if (currentTab.enabled && currentTab.restricted) {
    return {
      title: 'Window access enabled',
      detail:
        'This page cannot be interacted with. Switch to a normal web page to use Browser Bridge.',
      disclosureHidden: false,
    };
  }

  if (currentTab.enabled) {
    return {
      title: currentTab.accessScope === 'tab' ? 'Tab access enabled' : 'Window access enabled',
      detail:
        currentTab.accessScope === 'tab'
          ? 'Agents can access this tab and tabs they create.'
          : 'Agents can access every tab in this window.',
      disclosureHidden: true,
    };
  }

  if (currentTab.accessRequested) {
    const context = currentTab.accessRequestContext;
    const source = getActivitySourceTag(context?.source, context?.mcpEra) || 'A connected agent';
    const intent = context?.intent === 'general' || !context?.intent ? 'use' : context.intent;
    return {
      title: 'Window access requested',
      detail: `${source} requested access to ${intent} pages in this browser window.`,
      disclosureHidden: false,
    };
  }

  return {
    title: 'Window access',
    detail: 'Allow agents to inspect and interact with the tabs.',
    disclosureHidden: true,
  };
}

export function getPromptExamplesGroups(
  setupStatus: SetupStatusInstallState | null,
  cliPromptExamples: readonly string[],
  mcpPromptExamples: readonly string[]
): PromptExamplesGroup[] {
  const mode = getPromptExamplesMode(setupStatus);
  if (mode === 'cli') {
    return [{ title: null, prompts: cliPromptExamples }];
  }
  if (mode === 'mcp') {
    return [{ title: null, prompts: mcpPromptExamples }];
  }
  return [
    { title: 'CLI skill', prompts: cliPromptExamples },
    { title: 'MCP', prompts: mcpPromptExamples },
  ];
}

export function getPromptExamplesRenderGroups(
  setupStatus: SetupStatusInstallState | null,
  cliPromptExamples: readonly string[],
  mcpPromptExamples: readonly string[]
): PromptExamplesRenderGroup[] {
  return getPromptExamplesGroups(setupStatus, cliPromptExamples, mcpPromptExamples).map(
    (group) => ({
      title: group.title,
      prompts: group.prompts.map((prompt) => ({
        copyPrompt: prompt,
        copyLabel: `Copy prompt: ${prompt}`,
      })),
    })
  );
}

/** Prompt for an agent missing from the Connect agent list. The agent wires
Browser Bridge into itself: managed MCP if bbx knows it, custom MCP next, and
the generic CLI skill only when it cannot use MCP. */
export const AGENT_CONNECT_PROMPT = [
  'Connect yourself to Browser Bridge (bbx). It is installed on this computer and connected to my browser; `bbx status` confirms it.',
  '',
  '1. Run `bbx call setup.get_status` to list supported clients (`mcpClients[].key` and `label`). If you are one of them, run `bbx install-mcp <key>` and stop.',
  '2. If you support MCP, add a stdio server named "browser-bridge" to your user config. Command: the absolute path of the bbx executable (not npx or a shim). Args: ["mcp", "serve"]. Examples: https://github.com/koltyakov/browser-bridge/blob/main/docs/manual-setup.md#4-custom-agent-mcp-wiring',
  '3. Otherwise, run `bbx install-skill agents` and load the skill it writes to ~/.agents/skills/browser-bridge.',
  '',
  'Set up one, not both. Show me config edits before saving, and tell me if you need a restart.',
].join('\n');

/** Diagnostic shown when the native host connection keeps dropping and
reconnecting (crash-looping daemon) instead of being merely offline. */
export function getUnstableConnectionDiagnostic(): string {
  return 'Connection to the local host keeps dropping - the bridge daemon appears to be restarting repeatedly. Run `bbx doctor` in a terminal for the cause and fix steps.';
}

export function getSidepanelNativeStatusView({
  connected,
  error,
  runtimeId,
  publishedExtensionId,
}: {
  connected: boolean;
  error?: string;
  runtimeId: string;
  publishedExtensionId: string;
}): SidepanelNativeStatusView {
  const installCommand =
    runtimeId === publishedExtensionId ? 'bbx install' : `bbx install ${runtimeId}`;
  return {
    hidden: connected,
    installCommand,
    skillCommand: 'bbx install-skill',
    mcpCommand: 'bbx install-mcp',
    label: connected ? 'Native host connected' : error || 'Native host disconnected',
    diagnosticCommand: installCommand,
    diagnosticMessage: getNativeDiagnosticMessage(connected ? undefined : error, installCommand),
  };
}

export function syncSetupStatusPolling({
  connected,
  installationHidden,
  installationOpen,
  currentTimer,
  pollMs,
  refresh,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
}: {
  connected: boolean;
  installationHidden: boolean;
  installationOpen: boolean;
  currentTimer: ReturnType<typeof setInterval> | null;
  pollMs: number;
  refresh: () => void;
  setIntervalFn?: IntervalScheduler;
  clearIntervalFn?: typeof clearInterval;
}): ReturnType<typeof setInterval> | null {
  const shouldPoll = shouldPollSetupStatus(connected, installationHidden, installationOpen);

  if (!shouldPoll) {
    if (currentTimer) {
      clearIntervalFn(currentTimer);
    }
    return null;
  }

  if (currentTimer) {
    return currentTimer;
  }

  // Only refresh immediately when polling first starts to avoid sync loops.
  refresh();
  return setIntervalFn(() => {
    refresh();
  }, pollMs);
}

export function getInstallKey(kind: 'mcp' | 'skill', target: string): string {
  return `${kind}:${target}`;
}

export function createSetupInstallMessage(
  kind: 'mcp' | 'skill',
  target: string,
  action: 'install' | 'uninstall' = 'install'
): {
  type: 'setup.install';
  action: 'install' | 'uninstall';
  kind: 'mcp' | 'skill';
  target: string;
} {
  return {
    type: 'setup.install',
    action,
    kind,
    target,
  };
}

function isMcpClientSetupState(
  entry: McpClientInstallState | McpClientSetupState
): entry is McpClientSetupState {
  return 'key' in entry;
}

function shouldRenderMcpClientRow(entry: McpClientSetupState): boolean {
  return entry.detected || entry.configured || entry.key === 'agents';
}

function isSkillTargetSetupState(
  entry: SkillTargetInstallState | SkillTargetSetupState
): entry is SkillTargetSetupState {
  return 'key' in entry;
}

function shouldRenderSkillTargetRow(entry: SkillTargetSetupState): boolean {
  return entry.detected || entry.installed || entry.skills.some((skill) => skill.exists);
}

function createSkillCellTitle(entry: SkillTargetSetupState): string {
  if (entry.installedVersion && entry.currentVersion) {
    return `${entry.basePath}\nInstalled with ${MANAGED_CLIENT_PACKAGE} ${entry.installedVersion}\nCurrent ${MANAGED_CLIENT_PACKAGE} ${entry.currentVersion}`;
  }
  if (entry.currentVersion) {
    return `${entry.basePath}\nCurrent ${MANAGED_CLIENT_PACKAGE} ${entry.currentVersion}`;
  }
  return entry.basePath;
}

function getSkillUninstallLabel(_entry: SkillTargetSetupState): string {
  return 'Uninstall CLI skill';
}

function getSkillReinstallLabel(_entry: SkillTargetSetupState): string {
  return 'Re-install CLI skill';
}
