import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AGENT_CONNECT_PROMPT,
  buildSetupMatrixRows,
  createSetupInstallMessage,
  formatTabActivityAge,
  getActivitySourcePills,
  getActivityCallerTooltip,
  getActivitySourceTag,
  getInstallKey,
  getMcpSetupCellState,
  getNpmInstallCommand,
  getSidepanelAgentStatusView,
  getSidepanelCurrentTabView,
  getSidepanelNativeStatusView,
  getSetupStatusView,
  getSkillSetupCellState,
  getStandaloneInstallView,
  getUnstableConnectionDiagnostic,
  getVersionDifference,
  getVersionMismatchView,
  normalizeSidepanelToggleError,
  shouldPollSetupStatus,
  needsAgentSetup,
  syncSetupStatusPolling,
  tokenizeCommand,
} from '../src/sidepanel-helpers.js';

type SetupStatus = NonNullable<Parameters<typeof getSetupStatusView>[0]>;

test('generic agent setup prompt is short and orders managed MCP, custom MCP, then the CLI skill', () => {
  const prompt = AGENT_CONNECT_PROMPT;
  // The read-only status call lists every supported client before any install.
  const list = prompt.indexOf('`bbx call setup.get_status`');
  const managed = prompt.indexOf('`bbx install-mcp <key>`');
  assert.ok(list > 0 && list < managed, prompt);
  const custom = prompt.indexOf('["mcp", "serve"]');
  const skill = prompt.indexOf('`bbx install-skill agents`');
  assert.ok(managed > 0 && managed < custom && custom < skill, prompt);
  assert.match(prompt, /`bbx status`/);
  assert.match(prompt, /not npx or a shim/);
  assert.match(prompt, /manual-setup\.md#4-custom-agent-mcp-wiring/);
  assert.match(prompt, /Set up one, not both\./);
  assert.ok(prompt.length < 800, `prompt grew to ${prompt.length} characters`);
});

test('npm setup targets the extension major-minor release line', () => {
  assert.equal(getNpmInstallCommand('2.3.4'), 'npm install -g @browserbridge/bbx@2.3');
  assert.equal(getNpmInstallCommand('2.3'), 'npm install -g @browserbridge/bbx@2.3');
  assert.equal(getNpmInstallCommand('0.8.1.4'), 'npm install -g @browserbridge/bbx@0.8');
  assert.equal(getNpmInstallCommand('invalid'), 'npm install -g @browserbridge/bbx');
});

test('standalone setup selects the GitHub installer without a version argument and preserves custom IDs', () => {
  const runtimeId = 'a'.repeat(32);
  for (const [os, arch, label] of [
    ['mac', 'arm64', 'macOS arm64 · Run in Terminal'],
    ['mac', 'arm', 'macOS arm64 · Run in Terminal'],
    ['mac', 'x86-64', 'macOS x64 · Run in Terminal'],
    ['linux', 'arm', 'Linux arm64 · Run in Terminal'],
    ['linux', 'arm64', 'Linux arm64 · Run in Terminal'],
    ['linux', 'x86-64', 'Linux x64 · Run in Terminal'],
    ['win', 'x86-64', 'Windows x64 · Run in PowerShell'],
    ['win', 'arm64', 'Windows arm64 · Run in PowerShell'],
  ]) {
    const view = getStandaloneInstallView('2.3.4', { os, arch }, runtimeId);
    assert.ok(view);
    assert.equal(view.label, label);
    if (os === 'win') {
      assert.equal(
        view.command,
        `& ([scriptblock]::Create((irm 'https://raw.githubusercontent.com/koltyakov/browser-bridge/main/scripts/install.ps1'))) -ExtensionId '${runtimeId}'`
      );
    } else {
      assert.equal(
        view.command,
        `curl -fsSL https://raw.githubusercontent.com/koltyakov/browser-bridge/main/scripts/install.sh | BBX_EXTENSION_ID=${runtimeId} sh`
      );
    }
  }
});

test('command highlighting marks each part and never changes the command', () => {
  const id = 'a'.repeat(32);
  const published = 'jjjkmmcdkpcgamlopogicbnnhdgebhie';
  const url = 'https://raw.githubusercontent.com/koltyakov/browser-bridge/main/scripts/install';
  const install = (os: string, runtimeId: string) =>
    getStandaloneInstallView('2.3.4', { os, arch: 'arm64' }, runtimeId)?.command ?? '';
  for (const [command, expected] of [
    [
      install('mac', id),
      [
        ['curl', 'command'],
        ['-fsSL', 'option'],
        [`${url}.sh`, 'string'],
        ['|', 'operator'],
        ['BBX_EXTENSION_ID=', 'variable'],
        [id, 'string'],
        ['sh', 'command'],
      ],
    ],
    [
      install('win', published),
      [
        ['irm', 'command'],
        [`${url}.ps1`, 'string'],
        ['|', 'operator'],
        ['iex', 'command'],
      ],
    ],
    [
      install('win', id),
      [
        ['&', 'operator'],
        ['(', 'operator'],
        ['[scriptblock]::Create', 'command'],
        ['(', 'operator'],
        ['(', 'operator'],
        ['irm', 'command'],
        [`'${url}.ps1'`, 'string'],
        [')', 'operator'],
        [')', 'operator'],
        [')', 'operator'],
        ['-ExtensionId', 'option'],
        [`'${id}'`, 'string'],
      ],
    ],
    [
      getNpmInstallCommand('2.3.4'),
      [
        ['npm', 'command'],
        ['install', null],
        ['-g', 'option'],
        ['@browserbridge/bbx@2.3', 'string'],
      ],
    ],
    [
      'bbx proxy disable',
      [
        ['bbx', 'command'],
        ['proxy', null],
        ['disable', null],
      ],
    ],
  ] as const) {
    const tokens = tokenizeCommand(command);
    assert.equal(tokens.map(({ text }) => text).join(''), command);
    assert.deepEqual(
      tokens.filter(({ text }) => text.trim()).map(({ text, kind }) => [text, kind]),
      expected
    );
  }
  // Nothing may be lost, also in input the panel does not produce.
  for (const command of ['', ' ', "it's", 'A= b "c', "x  --y='z' && (q; r)\n"])
    assert.equal(
      tokenizeCommand(command)
        .map(({ text }) => text)
        .join(''),
      command
    );
});

test('standalone setup falls back to links for unsupported or invalid inputs', () => {
  const id = 'b'.repeat(32);
  for (const platform of [
    { os: 'win', arch: 'x86-32' },
    { os: 'linux', arch: 'x86-32' },
    { os: 'cros', arch: 'x86-64' },
  ]) {
    assert.equal(getStandaloneInstallView('2.3.4', platform, id), null);
  }
  assert.equal(getStandaloneInstallView('invalid', { os: 'mac', arch: 'arm64' }, id), null);
  assert.equal(getStandaloneInstallView('2.3.4', { os: 'mac', arch: 'arm64' }, "';bad"), null);
});

test('standalone setup omits the extension override for the Chrome Web Store installation', () => {
  const publishedId = 'jjjkmmcdkpcgamlopogicbnnhdgebhie';
  for (const os of ['mac', 'linux']) {
    const view = getStandaloneInstallView('2.3.4', { os, arch: 'x86-64' }, publishedId);
    assert.equal(
      view?.command,
      'curl -fsSL https://raw.githubusercontent.com/koltyakov/browser-bridge/main/scripts/install.sh | sh'
    );
  }
  const windows = getStandaloneInstallView('2.3.4', { os: 'win', arch: 'x86-64' }, publishedId);
  assert.equal(
    windows?.command,
    'irm https://raw.githubusercontent.com/koltyakov/browser-bridge/main/scripts/install.ps1 | iex'
  );
});

test('tab activity age uses compact minute/second labels and handles missing timestamps', () => {
  const at = 1_000_000;
  assert.equal(formatTabActivityAge(at, at), '<1m');
  assert.equal(formatTabActivityAge(at, at + 1_999), '<1m');
  assert.equal(formatTabActivityAge(at, at + 59_999), '<1m');
  assert.equal(formatTabActivityAge(at, at + 60_000), '1m 0s');
  assert.equal(formatTabActivityAge(at, at + 61_000), '1m 1s');
  assert.equal(formatTabActivityAge(at, at + 3_661_000), '61m 1s');
  assert.equal(formatTabActivityAge(at, at - 1_000), '<1m');
  assert.equal(formatTabActivityAge(undefined, at), '');
  assert.equal(formatTabActivityAge(0, at), '');
  assert.equal(formatTabActivityAge(Number.NaN, at), '');
  assert.equal(formatTabActivityAge(at, Number.NaN), '');
  assert.equal(formatTabActivityAge(Date.now()), '<1m');
});

test('Help compares numeric release components and ignores build IDs and missing versions', () => {
  assert.equal(getVersionDifference('2.8.1', '2.8.1'), null);
  assert.equal(getVersionDifference('2.8.1.4', '2.8.1-dev.abc123'), null);
  assert.equal(getVersionDifference('2.8.1', '2.8'), null);
  assert.equal(getVersionDifference('2.8.1', '2.8.invalid'), null);
  assert.equal(getVersionDifference('2.8.1', null), null);
  assert.deepEqual(getVersionDifference('2.8.1', '2.8.3'), {
    kind: 'patch',
    comparison: 'v2.8.x = v2.8.x',
  });
  assert.deepEqual(getVersionDifference('10.1.2', '9.9.9'), {
    kind: 'major',
    comparison: 'v10.x ≠ v9.x',
    guidance: 'Update the daemon to v10.x.',
  });
});

test('getVersionMismatchView accepts patch differences and a newer native minor, and warns on major drift', () => {
  assert.equal(getVersionMismatchView('1.8.1', '1.8.9'), null);
  assert.equal(getVersionMismatchView('1.8', '1.8.0'), null);
  assert.equal(getVersionMismatchView('invalid', '1.8.0'), null);
  assert.equal(getVersionMismatchView('1.8.1', '1.9.0'), null);
  assert.deepEqual(getVersionMismatchView('2.0.0', '1.8.1'), {
    key: '2.0.0:1.8.1',
    message:
      'CLI v1.8.1 and extension v2.0.0 use different protocol versions. Update the daemon to v2.x.',
  });
});

test('older native minors get a non-blocking recommendation based on explicit updater support', () => {
  const legacy = getVersionMismatchView('2.3.0', '2.2.1');
  assert.equal(legacy?.advisory, true);
  assert.match(legacy?.message ?? '', /works with extension/);
  assert.match(legacy?.message ?? '', /native installer.*GitHub Releases/);
  assert.doesNotMatch(legacy?.message ?? '', /bbx update/);
  // A newer version number alone does not establish updater support.
  assert.doesNotMatch(getVersionMismatchView('2.9.0', '2.8.0')?.message ?? '', /bbx update/);
  const supported = getVersionMismatchView('2.3.0', '2.2.1', { nativeUpdateSupported: true });
  assert.equal(supported?.advisory, true);
  assert.deepEqual(supported?.commands, ['bbx update', 'bbx restart']);
  assert.doesNotMatch(supported?.message ?? '', /bbx update/);
  assert.equal(legacy?.commands, undefined);
  assert.notEqual(supported?.key, legacy?.key);
  for (const os of ['mac', 'linux', 'win']) {
    const script = getStandaloneInstallView(
      '2.3.0',
      { os, arch: 'x86-64' },
      'jjjkmmcdkpcgamlopogicbnnhdgebhie'
    );
    assert.ok(script);
    const view = getVersionMismatchView('2.3.0', '2.2.1', { installCommand: script.command });
    assert.deepEqual(view?.commands, [script.command]);
    assert.ok(!view?.message.includes(script.command), 'commands stay out of the prose');
    assert.match(view?.message ?? '', /native installer script:$/);
  }
});

test('getSetupStatusView renders loading and unavailable setup states', () => {
  assert.deepEqual(getSetupStatusView(null, true, null, null), {
    summaryNote: '',
    summaryHidden: true,
    note: 'Checking global host setup…',
    noteHidden: false,
    placeholder: 'Checking detected clients…',
    rows: [],
  });

  assert.deepEqual(getSetupStatusView(null, false, 'native unavailable', 'install failed'), {
    summaryNote: '',
    summaryHidden: true,
    note: 'install failed',
    noteHidden: false,
    placeholder: 'No host setup status yet.',
    rows: [],
  });
});

test('getSetupStatusView summarizes scope and install errors', () => {
  const setupStatus: SetupStatus = {
    scope: 'local',
    mcpClients: [
      {
        key: 'cursor',
        label: 'Cursor / Grok Build',
        detected: true,
        configPath: '/configs/cursor.json',
        configured: false,
      },
    ],
    skillTargets: [
      {
        key: 'cursor',
        label: 'Cursor / Grok Build',
        detected: true,
        basePath: '/skills/cursor',
        installed: false,
        managed: false,
        installedVersion: null,
        currentVersion: null,
        updateAvailable: false,
        skills: [],
      },
    ],
  };

  assert.deepEqual(getSetupStatusView(setupStatus, false, 'ignored', 'permission denied'), {
    summaryNote: 'Project installs only',
    summaryHidden: false,
    note: 'Last install failed: permission denied',
    noteHidden: false,
    placeholder: null,
    rows: [
      {
        key: 'cursor',
        label: 'Cursor / Grok Build',
        mcpClient: setupStatus.mcpClients[0],
        skillTarget: setupStatus.skillTargets[0],
      },
    ],
  });
});

test('buildSetupMatrixRows filters unsupported entries and preserves native registry order', () => {
  assert.deepEqual(
    buildSetupMatrixRows({
      mcpClients: [
        {
          key: 'antigravity',
          label: 'Antigravity',
          detected: true,
          configPath: '/configs/antigravity.json',
          configured: false,
        },
        {
          key: 'cursor',
          label: 'Cursor / Grok Build',
          detected: true,
          configPath: '/configs/cursor.json',
          configured: false,
        },
        {
          key: 'copilot',
          label: 'GitHub Copilot',
          detected: true,
          configPath: '/configs/copilot.json',
          configured: false,
        },
        {
          key: 'opencode',
          label: 'OpenCode',
          detected: true,
          configPath: '/configs/opencode.json',
          configured: false,
        },
        {
          key: 'zzz',
          label: 'ZZZ',
          detected: true,
          configPath: '/configs/zzz.json',
          configured: false,
        },
        {
          key: 'claude',
          label: 'Claude',
          detected: true,
          configPath: '/configs/claude.json',
          configured: true,
        },
        {
          key: 'hidden',
          label: 'Hidden',
          detected: false,
          configPath: '/configs/hidden.json',
          configured: false,
        },
      ],
      skillTargets: [
        {
          key: 'windsurf',
          label: 'Devin Desktop',
          detected: true,
          basePath: '/skills/windsurf',
          installed: false,
          managed: false,
          installedVersion: null,
          currentVersion: null,
          updateAvailable: false,
          skills: [],
        },
        {
          key: 'hidden-skill',
          label: 'Hidden Skill',
          detected: false,
          basePath: '/skills/hidden',
          installed: false,
          managed: false,
          installedVersion: null,
          currentVersion: null,
          updateAvailable: false,
          skills: [],
        },
      ],
    }).map((row) => row.key),
    ['antigravity', 'cursor', 'copilot', 'opencode', 'zzz', 'claude', 'windsurf']
  );
});

test('agent setup rows use the native registry order without a separate client list', () => {
  const keys = [
    'claude',
    'codex',
    'opencode',
    'cursor',
    'copilot',
    'antigravity',
    'gemini',
    'muse',
    'windsurf',
    'cline',
    'zed',
    'amp',
    'droid',
    'pi',
    'kilo',
    'qwen',
    'goose',
    'openhands',
    'agents',
  ];
  const rows = buildSetupMatrixRows({
    mcpClients: keys.map((key) => ({
      key,
      label: key,
      detected: true,
      configPath: `/configs/${key}.json`,
      configured: false,
    })),
    skillTargets: [],
  });
  assert.deepEqual(
    rows.map((row) => row.key),
    keys
  );
});

test('skill-only rows retain the native order even when MCP rows are hidden', () => {
  const keys = ['future-agent', 'other-agent', 'agents'];
  const rows = buildSetupMatrixRows({
    mcpClients: keys.map((key) => ({
      key,
      label: key,
      detected: false,
      configPath: '',
      configured: false,
    })),
    skillTargets: [...keys].reverse().map((key) => ({
      key,
      label: key,
      detected: true,
      basePath: `/skills/${key}`,
      installed: false,
      managed: false,
      installedVersion: null,
      currentVersion: null,
      updateAvailable: false,
      skills: [],
    })),
  });
  assert.deepEqual(
    rows.map((row) => row.key),
    keys
  );
});

test('getMcpSetupCellState covers agents fallback, installed badges, and pending installs', () => {
  assert.deepEqual(
    getMcpSetupCellState(
      {
        key: 'agents',
        label: 'Generic Agents',
        mcpClient: null,
        skillTarget: null,
      },
      getInstallKey('mcp', 'agents')
    ),
    {
      kind: 'button',
      setupKind: 'mcp',
      target: 'agents',
      pending: true,
      variant: 'install',
      label: 'Install',
      pendingLabel: '...',
      title: 'Install Browser Bridge MCP for generic agents',
    }
  );

  assert.deepEqual(
    getMcpSetupCellState(
      {
        key: 'cursor',
        label: 'Cursor / Grok Build',
        mcpClient: {
          key: 'cursor',
          label: 'Cursor / Grok Build',
          detected: true,
          configPath: '/configs/cursor.json',
          configured: true,
        },
        skillTarget: null,
      },
      null
    ),
    {
      kind: 'badge',
      label: 'Installed',
      ok: true,
      title: '/configs/cursor.json',
      contextAction: {
        kind: 'mcp',
        target: 'cursor',
        copyLabel: 'Copy MCP config path',
        copyText: '/configs/cursor.json',
        reinstallLabel: 'Re-install MCP',
        uninstallLabel: 'Uninstall MCP',
      },
    }
  );
});

test('getSkillSetupCellState covers custom, installed, update, and install variants', () => {
  const baseRow = {
    key: 'cursor',
    label: 'Cursor / Grok Build',
    mcpClient: null,
  };

  assert.deepEqual(
    getSkillSetupCellState(
      {
        ...baseRow,
        skillTarget: {
          key: 'cursor',
          label: 'Cursor / Grok Build',
          detected: true,
          basePath: '/skills/custom',
          installed: true,
          managed: false,
          installedVersion: null,
          currentVersion: null,
          updateAvailable: false,
          skills: [{ exists: true, managed: false }],
        },
      },
      null
    ),
    {
      kind: 'badge',
      label: 'Custom',
      ok: false,
      title: '/skills/custom',
      contextAction: {
        kind: 'skill',
        target: 'cursor',
        copyLabel: 'Copy CLI skill folder path',
        copyText: '/skills/custom',
      },
    }
  );

  assert.deepEqual(
    getSkillSetupCellState(
      {
        ...baseRow,
        skillTarget: {
          key: 'cursor',
          label: 'Cursor / Grok Build',
          detected: true,
          basePath: '/skills/cursor',
          installed: true,
          managed: true,
          installedVersion: '1.0.0',
          currentVersion: '1.2.0',
          updateAvailable: true,
          skills: [{ exists: true, managed: true }],
        },
      },
      null
    ),
    {
      kind: 'badge',
      label: 'Installed',
      ok: true,
      title:
        '/skills/cursor\nInstalled with @browserbridge/bbx 1.0.0\nCurrent @browserbridge/bbx 1.2.0',
      contextAction: {
        kind: 'skill',
        target: 'cursor',
        copyLabel: 'Copy CLI skill folder path',
        copyText: '/skills/cursor',
        reinstallLabel: 'Re-install CLI skill',
        uninstallLabel: 'Uninstall CLI skill',
      },
    }
  );

  assert.deepEqual(
    getSkillSetupCellState(
      {
        ...baseRow,
        skillTarget: {
          key: 'cursor',
          label: 'Cursor / Grok Build',
          detected: true,
          basePath: '/skills/cursor',
          installed: true,
          managed: true,
          installedVersion: '1.0.0',
          currentVersion: '1.2.0',
          updateAvailable: true,
          autoUpdateFailed: true,
          skills: [{ exists: true, managed: true }],
        },
      },
      getInstallKey('skill', 'cursor')
    ),
    {
      kind: 'button',
      setupKind: 'skill',
      target: 'cursor',
      pending: true,
      variant: 'update',
      label: 'Retry',
      pendingLabel: 'Updating…',
      title:
        '/skills/cursor\nInstalled with @browserbridge/bbx 1.0.0\nCurrent @browserbridge/bbx 1.2.0',
      contextAction: {
        kind: 'skill',
        target: 'cursor',
        copyLabel: 'Copy CLI skill folder path',
        copyText: '/skills/cursor',
        reinstallLabel: 'Re-install CLI skill',
        uninstallLabel: 'Uninstall CLI skill',
      },
    }
  );

  assert.deepEqual(
    getSkillSetupCellState(
      {
        ...baseRow,
        skillTarget: {
          key: 'cursor',
          label: 'Cursor / Grok Build',
          detected: true,
          basePath: '/skills/cursor',
          installed: false,
          managed: false,
          installedVersion: null,
          currentVersion: null,
          updateAvailable: false,
          skills: [],
        },
      },
      null
    ),
    {
      kind: 'button',
      setupKind: 'skill',
      target: 'cursor',
      pending: false,
      variant: 'install',
      label: 'Install',
      pendingLabel: '...',
      title: '/skills/cursor',
    }
  );
});

test('sidepanel install and polling helpers normalize action messages and refresh conditions', () => {
  assert.equal(shouldPollSetupStatus(true, false, true), true);
  assert.equal(shouldPollSetupStatus(false, false, true), false);
  assert.equal(shouldPollSetupStatus(true, true, true), false);
  assert.equal(shouldPollSetupStatus(true, false, false), false);

  assert.equal(getInstallKey('mcp', 'cursor'), 'mcp:cursor');
  assert.deepEqual(createSetupInstallMessage('skill', 'cursor'), {
    type: 'setup.install',
    action: 'install',
    kind: 'skill',
    target: 'cursor',
  });
  assert.deepEqual(createSetupInstallMessage('mcp', 'cursor', 'uninstall'), {
    type: 'setup.install',
    action: 'uninstall',
    kind: 'mcp',
    target: 'cursor',
  });
});

test('needsAgentSetup returns true when no MCP or CLI skill is installed', () => {
  assert.equal(
    needsAgentSetup({
      mcpClients: [{ configured: false }, { configured: false }],
      skillTargets: [{ skills: [{ exists: false }, { exists: false }] }, { skills: [] }],
    }),
    true
  );
});

test('needsAgentSetup returns false when an unknown MCP client is configured', () => {
  assert.equal(
    needsAgentSetup({
      mcpClients: [{ configured: false }, { configured: true }],
      skillTargets: [{ skills: [{ exists: false }] }],
    }),
    false
  );
});

test('needsAgentSetup returns false when an unknown CLI skill exists', () => {
  assert.equal(
    needsAgentSetup({
      mcpClients: [{ configured: false }],
      skillTargets: [{ skills: [{ exists: false }] }, { skills: [{ exists: true }] }],
    }),
    false
  );
});

test('getActivitySourceTag prefers explicit source metadata', () => {
  assert.equal(getActivitySourceTag('mcp', null), 'MCP');
  assert.equal(getActivitySourceTag('mcp', 'legacy'), 'MCP v1');
  assert.equal(getActivitySourceTag('mcp', 'modern'), 'MCP v2');
  assert.equal(getActivitySourceTag('cli', 'modern'), 'CLI');
});

test('caller tooltips show known details without inventing an identity', () => {
  assert.equal(getActivityCallerTooltip(undefined), '');
  assert.equal(getActivityCallerTooltip({ name: '<unsafe>', source: 'mcp' }), '');
  assert.equal(
    getActivityCallerTooltip({ name: 'Claude Code', version: '2.1.0', source: 'mcp' }),
    'Claude Code\nVersion: 2.1.0\nDetected with MCP client'
  );
  assert.equal(
    getActivityCallerTooltip({ name: 'OpenCode', source: 'environment', signal: 'OPENCODE' }),
    'OpenCode\nDetected via env var'
  );
  assert.equal(
    getActivityCallerTooltip({ name: 'Codex', source: 'explicit' }),
    'Codex\nReported by BBX_AGENT'
  );
  assert.equal(
    getActivityCallerTooltip({ name: 'Agent', source: 'environment' }),
    'Agent\nDetected via env var'
  );
});

test('activity treats 1.0.0 as a placeholder only for Claude Desktop', () => {
  assert.equal(
    getActivityCallerTooltip({ name: 'Claude Desktop', version: '1.0.0', source: 'mcp' }),
    'Claude Desktop\nDetected with MCP client'
  );
  assert.equal(
    getActivityCallerTooltip({ name: 'Claude Desktop', version: '19.28495.1', source: 'mcp' }),
    'Claude Desktop\nVersion: 19.28495.1\nDetected with MCP client'
  );
  assert.equal(
    getActivityCallerTooltip({ name: 'Claude Code', version: '1.0.0', source: 'mcp' }),
    'Claude Code\nVersion: 1.0.0\nDetected with MCP client'
  );
});

test('getActivitySourcePills splits MCP source and protocol version', () => {
  assert.deepEqual(getActivitySourcePills('mcp', null), { source: 'MCP', version: '' });
  assert.deepEqual(getActivitySourcePills('mcp', 'legacy'), { source: 'MCP', version: 'v1' });
  assert.deepEqual(getActivitySourcePills('mcp', 'modern'), { source: 'MCP', version: 'v2' });
  assert.deepEqual(getActivitySourcePills('cli', 'modern'), { source: 'CLI', version: '' });
  assert.deepEqual(getActivitySourcePills('other', 'modern'), { source: '', version: '' });
});

test('getActivitySourceTag leaves missing source metadata unlabelled', () => {
  assert.equal(getActivitySourceTag('', null), '');
});

test('getActivitySourceTag ignores an era without an MCP source', () => {
  assert.equal(getActivitySourceTag('other', 'modern'), '');
});

test('getActivitySourceTag does not guess unknown source values', () => {
  assert.equal(getActivitySourceTag('', null), '');
  assert.equal(getActivitySourceTag('', 'modern'), '');
});

test('normalizeSidepanelToggleError maps known toggle failures to user-visible messages', () => {
  assert.equal(
    normalizeSidepanelToggleError(
      'CONTENT_SCRIPT_UNAVAILABLE: Content script not available on this page'
    ),
    'Content script not available on this page'
  );
  assert.equal(
    normalizeSidepanelToggleError('TAB_MISMATCH'),
    'This tab is no longer available. Switch to an open tab and try again.'
  );
  assert.equal(
    normalizeSidepanelToggleError('ACCESS_DENIED'),
    'Browser Bridge is off for this window.'
  );
  assert.equal(normalizeSidepanelToggleError('Something went wrong.'), 'Something went wrong.');
});

test('getSidepanelCurrentTabView returns unavailable, restricted, and attention states', () => {
  assert.deepEqual(getSidepanelCurrentTabView(null), {
    buttonLabel: 'Window Access Unavailable',
    buttonDisabled: true,
    buttonEnabled: false,
    attention: false,
  });

  assert.deepEqual(
    getSidepanelCurrentTabView({
      tabId: 10,
      windowId: 2,
      title: 'Chrome Web Store',
      url: 'https://chromewebstore.google.com',
      enabled: true,
      accessRequested: false,
      restricted: true,
    }),
    {
      buttonLabel: 'Disable window access',
      buttonDisabled: false,
      buttonEnabled: true,
      attention: false,
    }
  );

  assert.deepEqual(
    getSidepanelCurrentTabView({
      tabId: 11,
      windowId: 3,
      title: 'Example',
      url: 'https://example.com',
      enabled: false,
      accessRequested: true,
      restricted: false,
      accessRequestContext: {
        windowId: 5,
        tabId: 13,
        source: 'cli',
        intent: 'capture',
        title: 'Pending',
        origin: 'https://example.com',
      },
    }),
    {
      buttonLabel: 'Enable window access',
      buttonDisabled: false,
      buttonEnabled: false,
      attention: true,
    }
  );
});

test('getSidepanelAgentStatusView covers unavailable, enabled, requested, and default states', () => {
  assert.deepEqual(getSidepanelAgentStatusView(null), {
    title: 'Window access unavailable',
    detail: 'Open a normal web page in this browser window to enable Browser Bridge.',
  });

  assert.deepEqual(
    getSidepanelAgentStatusView({
      tabId: 12,
      windowId: 4,
      title: 'Example',
      url: 'https://example.com',
      enabled: true,
      accessRequested: false,
      restricted: false,
    }),
    {
      title: 'Window access enabled',
      detail: 'Agents can access every tab in this window.',
    }
  );

  assert.deepEqual(
    getSidepanelAgentStatusView({
      tabId: 13,
      windowId: 5,
      title: 'Pending',
      url: 'https://example.com',
      enabled: false,
      accessRequested: true,
      restricted: false,
      accessRequestContext: {
        windowId: 5,
        tabId: 13,
        source: 'cli',
        intent: 'capture',
        title: 'Pending',
        origin: 'https://example.com',
      },
    }),
    {
      title: 'Window access requested',
      detail: 'An agent using CLI requested permission to capture pages in this window.',
    }
  );

  assert.deepEqual(
    getSidepanelAgentStatusView({
      tabId: 13,
      windowId: 5,
      title: 'Pending',
      url: 'https://example.com',
      enabled: false,
      accessRequested: true,
      restricted: false,
      accessRequestContext: {
        windowId: 5,
        tabId: 13,
        source: 'mcp',
        mcpEra: 'legacy',
        intent: 'inspect',
        title: 'Pending',
        origin: 'https://example.com',
      },
    }),
    {
      title: 'Window access requested',
      detail:
        'An agent using MCP v1 requested permission to inspect every supported tab in this window.',
    }
  );

  assert.deepEqual(
    getSidepanelAgentStatusView({
      tabId: 14,
      windowId: 6,
      title: 'Disabled',
      url: 'https://example.com',
      enabled: false,
      accessRequested: false,
      restricted: false,
    }),
    {
      title: 'Window access off',
      detail:
        'Enabling access lets agents inspect and interact with every supported tab in this window. Access stays on until you disable it, close the window or restart your browser.',
    }
  );
});

test('access-request notices omit page metadata and unavailable-tab fallback text', () => {
  for (const context of [
    undefined,
    { title: '', origin: '' },
    { title: 'Private page', origin: 'https://private.example' },
  ]) {
    const view = getSidepanelAgentStatusView({
      tabId: 13,
      windowId: 5,
      title: 'Private page',
      url: 'https://private.example/path',
      enabled: false,
      accessRequested: true,
      restricted: false,
      ...(context
        ? {
            accessRequestContext: {
              windowId: 5,
              tabId: 13,
              source: 'cli',
              intent: 'general',
              ...context,
            },
          }
        : {}),
    });
    assert.equal(
      view.detail,
      context
        ? 'An agent using CLI requested permission to use pages in this window.'
        : 'A connected agent requested permission to use pages in this window.'
    );
  }
});

test('getSidepanelNativeStatusView derives install commands and disconnected labels', () => {
  assert.deepEqual(
    getSidepanelNativeStatusView({
      connected: false,
      error: 'bridge down',
      runtimeId: 'dev-extension-id',
      publishedExtensionId: 'jjjkmmcdkpcgamlopogicbnnhdgebhie',
    }),
    {
      hidden: false,
      installCommand: 'bbx install dev-extension-id',
      skillCommand: 'bbx install-skill',
      mcpCommand: 'bbx install-mcp',
      label: 'bridge down',
      diagnosticCommand: 'bbx install dev-extension-id',
      diagnosticMessage: 'Native host unreachable for 10s. Last error: bridge down Run: bbx doctor',
    }
  );

  assert.deepEqual(
    getSidepanelNativeStatusView({
      connected: true,
      runtimeId: 'jjjkmmcdkpcgamlopogicbnnhdgebhie',
      publishedExtensionId: 'jjjkmmcdkpcgamlopogicbnnhdgebhie',
    }),
    {
      hidden: true,
      installCommand: 'bbx install',
      skillCommand: 'bbx install-skill',
      mcpCommand: 'bbx install-mcp',
      label: 'Native host connected',
      diagnosticCommand: 'bbx install',
      diagnosticMessage:
        'Native host not connected. Install Browser Bridge with npm or a standalone binary, then run bbx install to register this browser.',
    }
  );
});

test('getSidepanelNativeStatusView points daemon failures at bbx-daemon', () => {
  for (const error of [
    'connect ENOENT C:\\Users\\andrew\\AppData\\Local\\Browser Bridge\\bridge.sock',
    'connect ECONNREFUSED 127.0.0.1:9223',
    'daemon crashed',
    'bridge.sock unavailable',
    'Native host has exited: connect ENOENT /private/bridge.sock',
  ]) {
    assert.equal(
      getSidepanelNativeStatusView({
        connected: false,
        error,
        runtimeId: 'dev-extension-id',
        publishedExtensionId: 'jjjkmmcdkpcgamlopogicbnnhdgebhie',
      }).diagnosticMessage,
      `Native host unreachable for 10s. Last error: ${error} Run: bbx-daemon or bbx doctor`
    );
  }
});

test('host-exit diagnostics explain uncertainty without prescribing a fix or altering the browser error', () => {
  for (const error of [
    'Native host has exited.',
    'native host exited',
    'Host exited',
    'Error: HOST HAS EXITED (EACCES)',
    '  Native host has exited.\n',
  ]) {
    const view = getSidepanelNativeStatusView({
      connected: false,
      error,
      runtimeId: 'dev-extension-id',
      publishedExtensionId: 'jjjkmmcdkpcgamlopogicbnnhdgebhie',
    });
    assert.equal(view.label, error);
    assert.equal(
      view.diagnosticMessage,
      `The native host exited or failed to start. Possible causes include launcher failures, permissions, or browser confinement. Browser error: ${error}`
    );
    assert.doesNotMatch(
      view.diagnosticMessage,
      /bbx-daemon|Run:|reinstall|disable|AppArmor|Snap|crash.loop/i
    );
  }
});

test('missing and forbidden native-host diagnostics still recommend browser registration', () => {
  for (const error of [
    'Specified native messaging host not found.',
    'Access to the specified native messaging host is forbidden.',
  ]) {
    const view = getSidepanelNativeStatusView({
      connected: false,
      error,
      runtimeId: 'dev-extension-id',
      publishedExtensionId: 'jjjkmmcdkpcgamlopogicbnnhdgebhie',
    });
    assert.equal(
      view.diagnosticMessage,
      `Native host not connected. Run bbx install dev-extension-id to register this browser. Details: ${error}`
    );
  }
});

test('syncSetupStatusPolling cancels prior interval when polling should stop', () => {
  const cleared: Array<Parameters<typeof clearInterval>[0]> = [];
  const existingTimer = { id: 'timer-1' } as unknown as ReturnType<typeof setInterval>;

  const nextTimer = syncSetupStatusPolling({
    connected: false,
    installationHidden: false,
    installationOpen: true,
    currentTimer: existingTimer,
    pollMs: 15_000,
    refresh: () => {
      throw new Error('refresh should not run');
    },
    clearIntervalFn: (timer) => {
      cleared.push(timer);
    },
  });

  assert.equal(nextTimer, null);
  assert.deepEqual(cleared, [existingTimer]);
});

test('syncSetupStatusPolling starts polling once and reuses an existing interval', () => {
  const refreshCalls: string[] = [];
  const scheduled: { callback: (() => void) | null; delay: number | null } = {
    callback: null,
    delay: null,
  };
  const createdTimer = { id: 'timer-2' } as unknown as ReturnType<typeof setInterval>;

  const firstTimer = syncSetupStatusPolling({
    connected: true,
    installationHidden: false,
    installationOpen: true,
    currentTimer: null,
    pollMs: 15_000,
    refresh: () => {
      refreshCalls.push('refresh');
    },
    setIntervalFn: (callback: () => void, delay?: number) => {
      scheduled.callback = callback;
      scheduled.delay = delay ?? null;
      return createdTimer;
    },
  });

  assert.equal(firstTimer, createdTimer);
  assert.deepEqual(refreshCalls, ['refresh']);
  assert.equal(scheduled.delay, 15_000);
  assert.ok(typeof scheduled.callback === 'function');

  scheduled.callback?.();
  assert.deepEqual(refreshCalls, ['refresh', 'refresh']);

  const reusedTimer = syncSetupStatusPolling({
    connected: true,
    installationHidden: false,
    installationOpen: true,
    currentTimer: createdTimer,
    pollMs: 15_000,
    refresh: () => {
      refreshCalls.push('unexpected');
    },
    setIntervalFn: () => {
      throw new Error('should not create a second interval');
    },
  });

  assert.equal(reusedTimer, createdTimer);
  assert.deepEqual(refreshCalls, ['refresh', 'refresh']);
});

test('getMcpSetupCellState offers reinstall for a stale MCP entry', () => {
  const mcpClient = {
    key: 'claude',
    label: 'Claude Code',
    detected: true,
    configPath: '/home/user/.claude.json',
    configured: true,
    stale: true,
  };
  const cell = getMcpSetupCellState(
    { key: 'claude', label: 'Claude Code', mcpClient, skillTarget: null },
    null
  );
  assert.equal(cell.kind, 'button');
  assert.equal(
    getMcpSetupCellState(
      {
        key: 'claude',
        label: 'Claude Code',
        mcpClient: { ...mcpClient, stale: false },
        skillTarget: null,
      },
      null
    ).kind,
    'badge'
  );
});

test('the unstable connection notice names the error the native host reported', () => {
  assert.equal(
    getUnstableConnectionDiagnostic('The native host could not register: Token rejected.'),
    'Connection to the local host keeps failing. Last error: The native host could not register: Token rejected. Run `bbx doctor` in a terminal for fix steps.'
  );
  for (const uninformative of [
    undefined,
    null,
    ' ',
    'Native host has exited.',
    'Native host disconnected.',
  ]) {
    assert.match(getUnstableConnectionDiagnostic(uninformative), /restarting repeatedly/);
  }
});
