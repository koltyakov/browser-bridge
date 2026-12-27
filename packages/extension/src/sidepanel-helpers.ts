import { normalizeBridgeCaller } from '../../../protocol/src/caller.js';

export type VersionMismatchView = {
  key: string;
  message: string;
  /** Shell commands shown apart from the prose so they read as copyable code. */
  commands?: string[];
  advisory?: true;
};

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
  autoUpdateFailed?: boolean;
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
};

export type SidepanelCurrentTabViewState = {
  buttonLabel: string;
  buttonDisabled: boolean;
  buttonEnabled: boolean;
  attention: boolean;
};

export type SidepanelAgentStatusViewState = {
  title: string;
  detail: string;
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
  if (platform.os === 'win') {
    const extensionOption = customExtension ? ` -ExtensionId '${runtimeId}'` : '';
    return {
      label: `Windows ${arch} · Run in PowerShell`,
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

export type CommandToken = {
  text: string;
  kind: 'command' | 'option' | 'string' | 'variable' | 'operator' | null;
};

/** Split a command for syntax highlighting. This covers the shell and PowerShell
commands the panel shows, not either grammar. The texts always join back to the
command, because the setup buttons copy what is displayed. */
export function tokenizeCommand(command: string): CommandToken[] {
  const tokens: CommandToken[] = [];
  let expectsCommand = true;
  for (const [text] of command.matchAll(
    /\s+|'[^']*'|"[^"]*"|[|&;()]|[A-Z_][A-Z0-9_]*=|[^\s|&;()'"]+|['"]/gu
  )) {
    let kind: CommandToken['kind'] = null;
    if (/^[|&;()]/u.test(text)) {
      kind = 'operator';
      expectsCommand = text !== ')';
    } else if (/^['"]/u.test(text) || (tokens.at(-1)?.kind === 'variable' && text.trim())) {
      kind = 'string';
    } else if (/^[A-Z_][A-Z0-9_]*=$/u.test(text)) {
      kind = 'variable';
    } else if (text.trim()) {
      if (expectsCommand) kind = 'command';
      else if (text.startsWith('-')) kind = 'option';
      else if (text.includes('/')) kind = 'string';
      expectsCommand = false;
    }
    tokens.push({ text, kind });
  }
  return tokens;
}

function parseRelease(version: string | null | undefined) {
  // Compare release numbers, ignoring Chrome's fourth component and dev build IDs.
  const match = /^(\d+)\.(\d+)(?:\.(\d+)(?:\.\d+)?)?(?:[-+][\w.+-]+)?$/u.exec(version ?? '');
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: match[3] === undefined ? null : Number(match[3]),
  };
}

export function getVersionDifference(
  extensionVersion: string | null | undefined,
  daemonVersion: string | null | undefined
) {
  const extension = parseRelease(extensionVersion);
  const daemon = parseRelease(daemonVersion);
  if (!extension || !daemon) return null;

  if (extension.major !== daemon.major) {
    const older = extension.major < daemon.major ? 'extension' : 'daemon';
    return {
      kind: 'major',
      comparison: `v${extension.major}.x ≠ v${daemon.major}.x`,
      guidance: `Update the ${older} to v${Math.max(extension.major, daemon.major)}.x.`,
    } as const;
  }
  const line = `v${extension.major}.${extension.minor}.x`;
  if (extension.minor !== daemon.minor) {
    return {
      kind: 'minor',
      comparison: `${line} ≠ v${daemon.major}.${daemon.minor}.x`,
      daemonOlder: daemon.minor < extension.minor,
    } as const;
  }
  if (extension.patch === null || daemon.patch === null || extension.patch === daemon.patch) {
    return null;
  }
  return { kind: 'patch', comparison: `${line} = ${line}` } as const;
}

/** Minor drift is advisory, never a connection or access gate. Only recommend
the update command when the host explicitly advertises feed-free support. */
export function getVersionMismatchView(
  extensionVersion: string | null | undefined,
  cliVersion: string | null | undefined,
  update: { nativeUpdateSupported?: boolean; installCommand?: string | null } = {}
): VersionMismatchView | null {
  const difference = getVersionDifference(extensionVersion, cliVersion);
  if (!difference || difference.kind === 'patch') return null;
  if (difference.kind === 'minor') {
    if (!difference.daemonOlder) return null;
    const [recommendation, commands] = update.nativeUpdateSupported
      ? ['To update BBX, run these commands in order:', ['bbx update', 'bbx restart']]
      : update.installCommand
        ? ['Run the native installer script:', [update.installCommand]]
        : ['To update BBX, run the native installer from GitHub Releases.', []];
    return {
      key: `${extensionVersion}:${cliVersion}:${update.nativeUpdateSupported ? 'update' : 'installer'}`,
      advisory: true,
      message: `BBX v${cliVersion} works with extension v${extensionVersion}. ${recommendation}`,
      ...(commands.length ? { commands } : {}),
    };
  }

  return {
    key: `${extensionVersion}:${cliVersion}`,
    message: `CLI v${cliVersion} and extension v${extensionVersion} use different protocol versions. ${difference.guidance}`,
  };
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

export function needsAgentSetup(setupStatus: SetupStatusInstallState): boolean {
  const { hasConfiguredMcp, hasInstalledCliSkill } = getSetupInstallState(setupStatus);
  return !hasConfiguredMcp && !hasInstalledCliSkill;
}

/** Pick the explicit activity source tag to display in the side panel. */
export function getActivitySourceTag(
  source: string | null | undefined,
  mcpEra: string | null | undefined
): string {
  const pills = getActivitySourcePills(source, mcpEra);
  return [pills.source, pills.version].filter(Boolean).join(' ');
}

/** Window grants are not limited to the requesting page. */
export function getAccessRequestDetail(
  context: SidepanelCurrentTab['accessRequestContext']
): string {
  const source = getActivitySourceTag(context?.source, context?.mcpEra);
  const agent = source ? `An agent using ${source}` : 'A connected agent';
  const action = {
    inspect: 'inspect every supported tab',
    interact: 'interact with pages',
    capture: 'capture pages',
    navigate: 'navigate between pages',
    debugger: 'use the debugger',
    general: 'use pages',
  }[context?.intent ?? 'general'];
  return `${agent} requested permission to ${action} in this window.`;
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

export function getActivityCaller(value: unknown) {
  const caller = normalizeBridgeCaller(value);
  // Treat Claude Desktop's 1.0.0 as a placeholder alongside the common 0.0.0.
  if (
    caller?.version === '0.0.0' ||
    (caller?.name === 'Claude Desktop' && caller.version === '1.0.0')
  ) {
    delete caller.version;
  }
  return caller;
}

export function getActivityCallerTooltip(value: unknown): string {
  const caller = getActivityCaller(value);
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
    };
  }

  const noteParts: string[] = [];
  if (installError) {
    noteParts.push(`Last install failed: ${installError}`);
  } else if (error) {
    noteParts.push(error);
  } else if (
    setupStatus.skillTargets.some(
      (entry) => isSkillTargetSetupState(entry) && entry.updateAvailable && entry.autoUpdateFailed
    )
  ) {
    noteParts.push('Could not update the CLI skill. Retry the affected installation below.');
  }

  const rows = buildSetupMatrixRows(setupStatus);
  return {
    summaryNote: setupStatus.scope === 'local' ? 'Project installs only' : 'Global installs only',
    summaryHidden: false,
    note: noteParts.join(' '),
    noteHidden: noteParts.length === 0,
    placeholder: rows.length ? null : 'No supported clients or agents were detected.',
    rows,
  };
}

export function buildSetupMatrixRows(
  setupStatus: SetupStatusInstallState,
  includeUndetected = false
): SetupMatrixRow[] {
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
    if (!isMcpClientSetupState(entry) || (!includeUndetected && !shouldRenderMcpClientRow(entry))) {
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
    if (
      !isSkillTargetSetupState(entry) ||
      (!includeUndetected && !shouldRenderSkillTargetRow(entry))
    ) {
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

  if (entry.installed && entry.managed && !(entry.updateAvailable && entry.autoUpdateFailed)) {
    return {
      kind: 'badge',
      label: 'Installed',
      ok: true,
      title: createSkillCellTitle(entry),
      contextAction,
    };
  }

  if (entry.installed && entry.managed) {
    return {
      kind: 'button',
      setupKind: 'skill',
      target: row.key,
      pending: installPendingKey === getInstallKey('skill', row.key),
      variant: 'update',
      label: 'Retry',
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
    };
  }

  if (currentTab.restricted && currentTab.enabled) {
    return {
      buttonLabel:
        currentTab.accessScope === 'tab' ? 'Disable tab access' : 'Disable window access',
      buttonDisabled: false,
      buttonEnabled: true,
      attention: false,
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
  };
}

export function getSidepanelAgentStatusView(
  currentTab: SidepanelCurrentTab | null,
  browserName: string | null = null
): SidepanelAgentStatusViewState {
  if (!currentTab) {
    return {
      title: 'Window access unavailable',
      detail: 'Open a normal web page in this browser window to enable Browser Bridge.',
    };
  }

  if (currentTab.restricted && !currentTab.accessRequested) {
    return {
      title: !currentTab.enabled
        ? 'Window access off'
        : currentTab.accessScope === 'tab'
          ? 'Tab access enabled'
          : 'Window access enabled',
      detail: `${browserName ?? 'Your browser'} blocks automation on this page.`,
    };
  }

  if (currentTab.enabled) {
    return {
      title: currentTab.accessScope === 'tab' ? 'Tab access enabled' : 'Window access enabled',
      detail:
        currentTab.accessScope === 'tab'
          ? 'Agents can access this tab, tabs opened from it and tabs they create.'
          : 'Agents can access every tab in this window.',
    };
  }

  if (currentTab.accessRequested) {
    return {
      title: 'Window access requested',
      detail: getAccessRequestDetail(currentTab.accessRequestContext),
    };
  }

  return {
    title: 'Window access off',
    detail: `Enabling access lets agents inspect and interact with every supported tab in this window. Access stays on until you disable it, close the window or restart ${browserName ?? 'your browser'}.`,
  };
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
reconnecting instead of being merely offline. The host's own last error names
the cause; Chrome's says only that the process ended, which suggests a
crash-looping daemon. */
export function getUnstableConnectionDiagnostic(lastError?: string | null): string {
  const error = lastError?.trim().replace(/\.$/u, '');
  if (!error || /\bhost (?:has )?(?:exited|disconnected)\b/iu.test(error)) {
    return 'Connection to the local host keeps dropping - the bridge daemon appears to be restarting repeatedly. Run `bbx doctor` in a terminal for the cause and fix steps.';
  }
  return `Connection to the local host keeps failing. Last error: ${error}. Run \`bbx doctor\` in a terminal for fix steps.`;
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
