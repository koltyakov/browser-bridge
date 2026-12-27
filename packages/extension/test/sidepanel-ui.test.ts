import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extensionFile } from '../../../tests/_helpers/extensionBuild.ts';

import { createChromeFake } from '../../../tests/_helpers/chromeFake.ts';
import { withDocument } from '../../../tests/_helpers/dom.ts';
import { createMessagePortPair } from '../../../tests/_helpers/messagePort.ts';
import type { SetupStatus } from '../../../protocol/src/types.js';

const MISSING = Symbol('missing');
const SIDEPANEL_HTML_URL = extensionFile('ui/sidepanel.html');
const SIDEPANEL_SCRIPT_URL = extensionFile('ui/sidepanel.js');

type SidepanelStateSync = {
  type: 'state.sync';
  state: {
    nativeConnected: true;
    nativeHostVersion: string | null;
    nativeUpdateSupported?: boolean;
    nativeUpdateFailed?: boolean;
    currentTab: SidepanelCurrentTab | null;
    accessSettings?: import('../src/access-settings.js').AccessSettings;
    agentTabs?: import('../src/background-ui.js').AgentTabUiState[];
    otherEnabledWindows?: import('../../../protocol/src/window-access.js').BrowserWindowAccess[];
    setupStatus: SetupStatus | null;
    setupStatusPending: boolean;
    setupStatusError: string | null;
    setupInstallPendingKey: string | null;
    setupInstallError: string | null;
    actionLog: ActionLogEntry[];
  };
};
type SidepanelCurrentTab = {
  tabId: number;
  windowId: number;
  title: string;
  url: string;
  enabled: boolean;
  accessScope?: 'tab';
  accessRequested: boolean;
  restricted: boolean;
};
type ActionLogEntry = {
  id: string;
  at: number;
  method: string;
  pingKind?: 'diagnostic' | 'lightweight';
  source: string;
  mcpEra?: 'legacy' | 'modern' | null;
  caller?: import('../../../protocol/src/types.js').BridgeCaller;
  tabId: number | null;
  url: string;
  ok: boolean;
  summary: string;
  responseBytes: number;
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
    source: 'local_storage' | 'session_storage';
    category: 'storage_value';
    keyLength: number;
  } | null;
};

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

async function importFreshSidepanelScript(): Promise<void> {
  await import(`${SIDEPANEL_SCRIPT_URL.href}?case=${Date.now()}-${Math.random()}`);
}

function restoreGlobal(key: string, savedValue: unknown): void {
  if (savedValue === MISSING) {
    Reflect.deleteProperty(globalThis, key);
    return;
  }

  Reflect.set(globalThis, key, savedValue);
}

function createSidepanelStateSync(
  enabled: boolean,
  setupStatus: SetupStatus | null = null,
  nativeHostVersion: string | null = null,
  actionLog: ActionLogEntry[] = [],
  stateOverrides: Partial<SidepanelStateSync['state']> = {}
): SidepanelStateSync {
  const state: SidepanelStateSync['state'] = {
    nativeConnected: true,
    nativeHostVersion,
    currentTab: {
      tabId: 41,
      windowId: 7,
      title: 'Example page',
      url: 'https://example.com/',
      enabled,
      accessRequested: false,
      restricted: false,
    },
    setupStatus,
    setupStatusPending: false,
    setupStatusError: null,
    setupInstallPendingKey: null,
    setupInstallError: null,
    actionLog,
  };

  return {
    type: 'state.sync',
    state: { ...state, ...stateOverrides },
  };
}

function createUnconfiguredSetupStatus(): SetupStatus {
  return {
    scope: 'global',
    mcpClients: [
      {
        key: 'cursor',
        label: 'Cursor / Grok Build',
        detected: true,
        configPath: '/configs/cursor.json',
        configExists: false,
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
}

function createRichSetupStatus(): SetupStatus {
  return {
    scope: 'global',
    mcpClients: [
      {
        key: 'claude',
        label: 'Claude',
        detected: true,
        configPath: '/configs/claude.json',
        configExists: true,
        configured: true,
      },
      {
        key: 'cursor',
        label: 'Cursor / Grok Build',
        detected: true,
        configPath: '/configs/cursor.json',
        configExists: false,
        configured: false,
      },
      {
        key: 'agents',
        label: 'Generic Agents',
        detected: false,
        configPath: '/configs/agents.json',
        configExists: false,
        configured: false,
      },
    ],
    skillTargets: [
      {
        key: 'claude',
        label: 'Claude',
        detected: true,
        basePath: '/skills/claude',
        installed: true,
        managed: true,
        installedVersion: '1.0.0',
        currentVersion: '1.0.0',
        updateAvailable: false,
        skills: [
          {
            name: 'browser-bridge',
            path: '/skills/claude/browser-bridge',
            exists: true,
            managed: true,
            version: '1.0.0',
          },
        ],
      },
      {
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
        skills: [
          {
            name: 'browser-bridge',
            path: '/skills/cursor/browser-bridge',
            exists: true,
            managed: true,
            version: '1.0.0',
          },
        ],
      },
      {
        key: 'opencode',
        label: 'OpenCode',
        detected: true,
        basePath: '/skills/opencode',
        installed: true,
        managed: false,
        installedVersion: null,
        currentVersion: null,
        updateAvailable: false,
        skills: [
          {
            name: 'browser-bridge',
            path: '/skills/opencode/browser-bridge',
            exists: true,
            managed: false,
            version: null,
          },
        ],
      },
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
    ],
  };
}

function getSetupContextMenuButtons(menu: HTMLElement): HTMLButtonElement[] {
  return [...menu.querySelectorAll('button')].filter(
    (button): button is HTMLButtonElement => button instanceof HTMLButtonElement
  );
}

function createActionLogEntry(
  id: string,
  method: string,
  approxTokens: number,
  overrides: Partial<ActionLogEntry> = {}
): ActionLogEntry {
  const costClass =
    approxTokens > 3000
      ? 'extreme'
      : approxTokens > 1000
        ? 'heavy'
        : approxTokens > 250
          ? 'moderate'
          : 'cheap';
  return {
    id,
    at: Date.now(),
    method,
    source: 'cli',
    tabId: 41,
    url: 'https://example.com/',
    ok: true,
    summary: `Ran ${method}`,
    responseBytes: approxTokens * 4,
    approxTokens,
    estimatedTextTokens: approxTokens || undefined,
    estimatedImageTokens: 0,
    costClass,
    imageBytes: 0,
    summaryBytes: 80,
    summaryTokens: approxTokens,
    summaryCostClass: costClass,
    debuggerBacked: false,
    overBudget: false,
    hasScreenshot: false,
    nodeCount: null,
    continuationHint: null,
    ...overrides,
  };
}

test('startup loading covers the first retry and reveals setup only after twelve seconds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const html = await readFile(SIDEPANEL_HTML_URL, 'utf8');
  const savedChrome = Reflect.get(globalThis, 'chrome') ?? MISSING;
  const savedSetInterval = globalThis.setInterval;
  const savedClearInterval = globalThis.clearInterval;
  t.after(() => {
    restoreGlobal('chrome', savedChrome);
    restoreGlobal('setInterval', savedSetInterval);
    restoreGlobal('clearInterval', savedClearInterval);
  });
  Reflect.set(globalThis, 'setInterval', (() => 0) as unknown as typeof setInterval);
  Reflect.set(globalThis, 'clearInterval', (() => {}) as typeof clearInterval);
  for (const connected of [true, false]) {
    const pairs = [createMessagePortPair(), createMessagePortPair()];
    let connections = 0;
    Reflect.set(
      globalThis,
      'chrome',
      createChromeFake({
        runtime: {
          connect() {
            return pairs[connections++].left.port;
          },
        },
      })
    );
    await withDocument(html, async ({ window }) => {
      Reflect.set(window, 'location', new URL('https://example.com/sidepanel.html'));
      const loading = document.getElementById('native-loading') as HTMLElement;
      const setup = document.getElementById('native-setup') as HTMLElement;
      const control = document.getElementById('control-section') as HTMLElement;
      assert.equal(
        loading.hidden,
        false,
        'the first paint must show loading rather than install instructions'
      );
      assert.equal(loading.getAttribute('role'), 'status');
      assert.equal(setup.hidden, true);
      assert.equal(control.hidden, true);
      await importFreshSidepanelScript();
      await flushMicrotasks();
      pairs[0].left.dispatchMessage({ type: 'native.status', connected: false });
      t.mock.timers.tick(500);
      assert.equal(loading.hidden, false);
      assert.equal(
        setup.hidden,
        true,
        'an early disconnected snapshot must not bypass startup loading'
      );
      if (connected) {
        t.mock.timers.tick(10000);
        assert.equal(loading.hidden, false);
        assert.equal(
          setup.hidden,
          true,
          'loading must cover the first ten-second connection retry'
        );
        pairs[0].left.dispatchMessage({ type: 'native.status', connected: true });
        assert.equal(loading.hidden, true);
        assert.equal(setup.hidden, true);
        assert.equal(control.hidden, false);
        t.mock.timers.tick(12000);
        assert.equal(
          setup.hidden,
          true,
          'the cancelled startup timer must not reveal setup after connection'
        );
        pairs[0].left.dispatchDisconnect();
        assert.equal(loading.hidden, false, 'a restarted extension worker must show loading again');
        assert.equal(control.hidden, true);
        t.mock.timers.tick(500);
        await flushMicrotasks();
        pairs[1].left.dispatchMessage({ type: 'native.status', connected: true });
        assert.equal(loading.hidden, true);
        assert.equal(setup.hidden, true);
        assert.equal(control.hidden, false);
      } else {
        t.mock.timers.tick(11499);
        pairs[0].left.dispatchMessage({ type: 'native.status', connected: false });
        assert.equal(loading.hidden, false);
        t.mock.timers.tick(1);
        assert.equal(loading.hidden, true);
        assert.equal(
          setup.hidden,
          false,
          'repeated disconnected snapshots must not extend the grace period'
        );
        assert.equal(document.getElementById('native-diagnostic'), null);
        pairs[0].left.dispatchMessage({ type: 'native.status', connected: true });
        assert.equal(setup.hidden, true, 'a late connection still replaces setup immediately');
        assert.equal(control.hidden, false);
      }
      window.dispatchEvent(new window.Event('beforeunload'));
    });
  }
});

test('sidepanel UI smoke test flips the action label between enable and disable states', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sidepanelHtml = await readFile(SIDEPANEL_HTML_URL, 'utf8');
  const savedChrome = Object.prototype.hasOwnProperty.call(globalThis, 'chrome')
    ? globalThis.chrome
    : MISSING;
  const savedSetInterval = globalThis.setInterval;
  const savedClearInterval = globalThis.clearInterval;
  t.after(() => {
    restoreGlobal('chrome', savedChrome);
    restoreGlobal('setInterval', savedSetInterval);
    restoreGlobal('clearInterval', savedClearInterval);
  });

  const intervalCalls: Array<{ delay: number | undefined }> = [];
  const portPair = createMessagePortPair();

  Reflect.set(globalThis, 'setInterval', ((callback: TimerHandler, delay?: number) => {
    intervalCalls.push({ delay });
    void callback;
    return { id: 'sidepanel-interval' } as unknown as ReturnType<typeof setInterval>;
  }) as unknown as typeof setInterval);
  Reflect.set(globalThis, 'clearInterval', (() => {}) as typeof clearInterval);
  Reflect.set(
    globalThis,
    'chrome',
    createChromeFake({
      runtime: {
        id: 'a'.repeat(32),
        async getPlatformInfo() {
          return { os: 'mac', arch: 'arm64' };
        },
        connect(connectInfo: chrome.runtime.ConnectInfo) {
          assert.deepEqual(connectInfo, { name: 'ui-sidepanel' });
          return portPair.left.port as unknown as chrome.runtime.Port;
        },
      },
    })
  );

  await withDocument(sidepanelHtml, async ({ window }) => {
    Reflect.set(window, 'location', new URL('https://example.com/sidepanel.html?tabId=41'));
    await importFreshSidepanelScript();
    await flushMicrotasks();

    assert.match(
      document.querySelector('#native-setup .control-detail')?.textContent ?? '',
      /Run this command in Terminal/
    );
    assert.match(
      document.getElementById('native-setup')?.textContent ?? '',
      /npm install -g @browserbridge\/bbx/
    );
    assert.equal(
      document.getElementById('setup-npm-cmd')?.textContent,
      'npm install -g @browserbridge/bbx@1.8'
    );
    const colored = (id: string) =>
      [...document.querySelectorAll(`#${id} span`)].map((token) => [
        token.className,
        token.textContent,
      ]);
    assert.deepEqual(colored('setup-npm-cmd'), [
      ['code-command', 'npm'],
      ['code-option', '-g'],
      ['code-string', '@browserbridge/bbx@1.8'],
    ]);
    assert.deepEqual(colored('setup-agent-prompt'), [], 'a prompt is not a command');
    const standaloneCommand = document.getElementById('setup-native-cmd');
    assert.equal(standaloneCommand?.hidden, false);
    assert.ok(standaloneCommand?.textContent?.includes('/main/scripts/install.sh'));
    assert.doesNotMatch(standaloneCommand?.textContent ?? '', /BBX_VERSION=/);
    assert.ok(standaloneCommand?.textContent?.includes(`BBX_EXTENSION_ID=${'a'.repeat(32)} sh`));
    assert.equal(
      document.getElementById('setup-native-hint')?.textContent,
      'macOS arm64 · Run in Terminal'
    );
    const clipboardWrites: string[] = [];
    Reflect.set(navigator, 'clipboard', {
      async writeText(text: string) {
        clipboardWrites.push(text);
      },
    });
    const nativeCopy = document.querySelector<HTMLButtonElement>('[data-copy="setup-native-cmd"]');
    assert.ok(nativeCopy && !nativeCopy.hidden);
    nativeCopy.click();
    await flushMicrotasks();
    assert.deepEqual(clipboardWrites, [standaloneCommand?.textContent]);
    t.mock.timers.tick(1500);
    const nativeTab = document.getElementById('setup-native-tab') as HTMLButtonElement;
    const npmTab = document.getElementById('setup-npm-tab') as HTMLButtonElement;
    const agentTab = document.getElementById('setup-agent-tab') as HTMLButtonElement;
    const nativePanel = document.getElementById('setup-native-panel') as HTMLElement;
    const npmPanel = document.getElementById('setup-npm-panel') as HTMLElement;
    const agentPanel = document.getElementById('setup-agent-panel') as HTMLElement;
    const agentPrompt = document.getElementById('setup-agent-prompt') as HTMLButtonElement;
    const npmCommand = document.getElementById('setup-npm-cmd') as HTMLElement;
    const registrationCommand = document.getElementById('setup-install-cmd') as HTMLElement;
    const tabs = [nativeTab, npmTab, agentTab];
    const panels = [nativePanel, npmPanel, agentPanel];
    function assertSelectedTab(index: number): void {
      for (const [i, tab] of tabs.entries()) {
        assert.equal(tab.getAttribute('role'), 'tab');
        assert.equal(tab.getAttribute('aria-controls'), panels[i].id);
        assert.equal(tab.getAttribute('aria-selected'), String(index === i));
        assert.equal(tab.getAttribute('tabindex'), index === i ? '0' : '-1');
        assert.equal(panels[i].hidden, index !== i);
        assert.equal(panels[i].getAttribute('role'), 'tabpanel');
        assert.equal(panels[i].getAttribute('aria-labelledby'), tab.id);
      }
      assert.equal(registrationCommand.closest('[role="tabpanel"]'), null);
      assert.equal(registrationCommand.hidden, false);
    }
    assertSelectedTab(0);
    assert.equal(standaloneCommand?.closest('[role="tabpanel"]'), nativePanel);
    assert.equal(npmCommand.closest('[role="tabpanel"]'), npmPanel);
    assert.equal(
      document.getElementById('setup-releases-link')?.closest('[role="tabpanel"]'),
      nativePanel
    );
    npmTab.click();
    assertSelectedTab(1);
    npmCommand.click();
    await flushMicrotasks();
    assert.equal(clipboardWrites.at(-1), 'npm install -g @browserbridge/bbx@1.8');
    t.mock.timers.tick(1500);
    agentTab.click();
    assertSelectedTab(2);
    assert.equal(agentPrompt.closest('[role="tabpanel"]'), agentPanel);
    assert.equal(agentPrompt.type, 'button');
    assert.equal(agentPrompt.getAttribute('aria-label'), 'Copy BBX installation prompt');
    const skillUrl =
      'https://raw.githubusercontent.com/koltyakov/browser-bridge/main/docs/troubleshooting-skill.md';
    assert.ok(agentPrompt.textContent?.includes(skillUrl));
    assert.ok(agentPrompt.textContent?.includes('install or repair BBX on this computer'));
    assert.ok(agentPrompt.textContent?.includes('Extension version: 1.8.0'));
    assert.ok(agentPrompt.textContent?.includes(`Extension ID: ${'a'.repeat(32)}.`));
    assert.ok(agentPrompt.textContent?.includes('bbx doctor and bbx status'));
    assert.ok(agentPrompt.textContent?.includes('Ask me before changing agent configuration'));
    const skillLink = agentPanel.querySelector('a');
    assert.equal(skillLink?.getAttribute('href'), skillUrl);
    assert.equal(skillLink?.getAttribute('target'), '_blank');
    assert.equal(skillLink?.getAttribute('rel'), 'noopener noreferrer');
    agentPrompt.click();
    await flushMicrotasks();
    assert.equal(clipboardWrites.at(-1), agentPrompt.textContent);
    assert.equal(agentPrompt.classList.contains('copied'), true);
    t.mock.timers.tick(1500);
    assert.equal(agentPrompt.classList.contains('copied'), false);
    let focusedTab: HTMLButtonElement | undefined;
    for (const tab of tabs)
      Reflect.set(tab, 'focus', () => {
        focusedTab = tab;
      });
    for (const [source, key, expected] of [
      [2, 'ArrowRight', 0],
      [0, 'ArrowLeft', 2],
      [2, 'Home', 0],
      [0, 'End', 2],
      [2, 'ArrowLeft', 1],
      [1, 'ArrowLeft', 0],
      [0, 'ArrowRight', 1],
      [1, 'ArrowRight', 2],
    ] as const) {
      const event = new window.Event('keydown', { bubbles: true, cancelable: true });
      Reflect.set(event, 'key', key);
      tabs[source].dispatchEvent(event);
      assert.equal(event.defaultPrevented, true);
      assertSelectedTab(expected);
      assert.equal(focusedTab, tabs[expected]);
    }
    const escape = new window.Event('keydown', { bubbles: true, cancelable: true });
    Reflect.set(escape, 'key', 'Escape');
    npmTab.dispatchEvent(escape);
    assert.equal(escape.defaultPrevented, false);
    assertSelectedTab(2);
    nativeTab.click();
    assertSelectedTab(0);
    assert.doesNotMatch(
      document.getElementById('native-setup')?.textContent ?? '',
      /Standalone binary|No Node\.js required/
    );
    const releasesLink = document.getElementById('setup-releases-link');
    assert.equal(
      releasesLink?.getAttribute('href'),
      'https://github.com/koltyakov/browser-bridge/releases/latest'
    );
    assert.equal(releasesLink?.getAttribute('target'), '_blank');
    assert.deepEqual(
      [...document.querySelectorAll('#native-setup .setup-cmd')].map((element) => element.id),
      ['setup-native-cmd', 'setup-npm-cmd', 'setup-agent-prompt', 'setup-install-cmd']
    );
    assert.doesNotMatch(document.getElementById('native-setup')?.textContent ?? '', /Manual setup/);
    assert.equal(npmTab.textContent, 'npm');
    const recovery = document.getElementById('setup-recovery');
    assert.equal(recovery?.hidden, true);
    document.getElementById('setup-recover')?.click();
    assert.equal(recovery?.hidden, false);
    assert.equal(document.getElementById('setup-install')?.hidden, true);
    assert.doesNotMatch(
      document.getElementById('native-setup')?.textContent ?? '',
      /npm wrapper|Requires Node\.js 20\+/
    );
    assert.equal(document.getElementById('setup-install-cmd')?.hidden, false);
    assert.equal(
      document.getElementById('native-indicator')?.closest('#native-setup'),
      document.getElementById('native-setup')
    );

    assert.deepEqual(intervalCalls, [{ delay: 5_000 }]);
    assert.deepEqual(portPair.left.postedMessages, [
      { type: 'state.request', scopeTabId: 41, scopeWindowId: 1 },
      { type: 'native.retry', installationCopied: true },
      { type: 'native.retry', installationCopied: true },
      { type: 'native.retry', installationCopied: true },
    ]);
    registrationCommand.click();
    await flushMicrotasks();
    assert.deepEqual(portPair.left.postedMessages.at(-1), {
      type: 'native.retry',
      installationCopied: true,
    });
    t.mock.timers.tick(1500);
    document.getElementById('setup-back')?.click();
    assert.equal(recovery?.hidden, true);
    assert.equal(document.getElementById('setup-install')?.hidden, false);
    const copiedMessages = portPair.left.postedMessages.length;
    Reflect.set(navigator, 'clipboard', {
      async writeText() {
        throw new Error('Clipboard denied');
      },
    });
    npmCommand.click();
    await flushMicrotasks();
    assert.equal(
      portPair.left.postedMessages.length,
      copiedMessages,
      'failed copies must not speed up connection checks'
    );
    assert.equal(portPair.left.onMessageListeners.length, 1);

    const button = document.getElementById('bridge-toggle') as HTMLButtonElement | null;
    assert.ok(button, 'sidepanel toggle button should be present');

    portPair.left.dispatchMessage(createSidepanelStateSync(false));
    assert.equal(button.textContent, 'Enable window access');
    assert.equal(button.dataset.enabled, 'false');
    assert.equal(button.disabled, false);
    assert.match(
      document.getElementById('agent-status-detail')?.textContent ?? '',
      /until you disable it, close the window or restart your browser/
    );
    assert.equal(document.getElementById('agent-disclosure'), null);

    portPair.left.dispatchMessage(createSidepanelStateSync(true));
    assert.equal(button.textContent, 'Disable window access');
    assert.equal(button.dataset.enabled, 'true');
    assert.equal(button.disabled, false);

    portPair.left.dispatchMessage(createSidepanelStateSync(false));
    assert.equal(button.dataset.enabled, 'false');
    portPair.left.dispatchMessage({ type: 'native.status', connected: false });
    assert.equal(document.getElementById('native-loading')?.hidden, false);
    t.mock.timers.tick(12000);
    assert.equal(document.getElementById('native-setup')?.hidden, false);
    assert.equal(recovery?.hidden, false, 'connection loss opens registration recovery');
    document.getElementById('setup-native-retry')?.click();
    assert.deepEqual(portPair.left.postedMessages.at(-1), { type: 'native.retry' });
    portPair.left.dispatchMessage({ type: 'native.status', connected: true });
    assert.equal(document.getElementById('native-setup')?.hidden, true);
    window.dispatchEvent(new window.Event('beforeunload'));
  });
});

test('wildlife sightings use weighted rolls and stop when the scene cannot animate', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const savedChrome = Reflect.get(globalThis, 'chrome') ?? MISSING;
  const savedMedia = Reflect.get(globalThis, 'matchMedia') ?? MISSING;
  t.after(() => {
    restoreGlobal('chrome', savedChrome);
    restoreGlobal('matchMedia', savedMedia);
  });
  const pair = createMessagePortPair();
  Reflect.set(
    globalThis,
    'chrome',
    createChromeFake({ runtime: { connect: () => pair.left.port } })
  );
  await withDocument(await readFile(SIDEPANEL_HTML_URL, 'utf8'), async ({ window }) => {
    Reflect.set(window, 'location', new URL('https://example.com/sidepanel.html'));
    const motion = Object.assign(new window.EventTarget(), { matches: true });
    Reflect.set(window, 'matchMedia', () => motion);
    const active = new Set<Element>();
    for (const part of document.querySelectorAll('.wildlife *')) {
      Reflect.set(part, 'animate', () => {
        active.add(part);
        return { cancel: () => active.delete(part) };
      });
    }
    await importFreshSidepanelScript();
    try {
      let roll = 0.5;
      t.mock.method(Math, 'random', () => roll);
      const sync = createSidepanelStateSync(true);
      pair.left.dispatchMessage(sync);
      t.mock.timers.tick(7000);
      pair.left.dispatchMessage(sync);
      assert.equal(active.size, 0);
      t.mock.timers.tick(7000);
      assert.ok(active.has(document.querySelector('.fish')!));
      assert.ok(active.has(document.querySelector('.splash ellipse')!));
      roll = 0.05;
      t.mock.timers.tick(14000);
      assert.ok(active.has(document.querySelector('.shark')!));
      assert.ok(!active.has(document.querySelector('.fish')!));
      roll = 0.005;
      t.mock.timers.tick(9500);
      assert.ok(active.has(document.querySelector('.nessie')!));
      assert.ok(active.has(document.querySelector('.nessie .swimmer')!));
      assert.equal([...active].filter((part) => part.matches('.nessie .hump')).length, 2);

      motion.matches = false;
      motion.dispatchEvent(new window.Event('change'));
      assert.equal(active.size, 0);
      t.mock.timers.tick(20000);
      assert.equal(active.size, 0);
      motion.matches = true;
      motion.dispatchEvent(new window.Event('change'));
      t.mock.timers.tick(10000);
      assert.ok(active.size > 0);
      Reflect.set(document, 'hidden', true);
      document.dispatchEvent(new window.Event('visibilitychange'));
      t.mock.timers.tick(20000);
      assert.equal(active.size, 0);
      Reflect.set(document, 'hidden', false);
      document.dispatchEvent(new window.Event('visibilitychange'));
      sync.state.currentTab!.restricted = true;
      pair.left.dispatchMessage(sync);
      t.mock.timers.tick(20000);
      assert.equal(active.size, 0);
    } finally {
      window.dispatchEvent(new window.Event('beforeunload'));
    }
  });
});

test('inline views retain navigation and inspect selected activity without changing totals', async (t) => {
  const html = await readFile(SIDEPANEL_HTML_URL, 'utf8');
  const savedChrome = Reflect.get(globalThis, 'chrome') ?? MISSING;
  const savedSetInterval = globalThis.setInterval;
  const savedClearInterval = globalThis.clearInterval;
  t.after(() => {
    restoreGlobal('chrome', savedChrome);
    restoreGlobal('setInterval', savedSetInterval);
    restoreGlobal('clearInterval', savedClearInterval);
  });
  Reflect.set(globalThis, 'setInterval', (() => 0) as unknown as typeof setInterval);
  Reflect.set(globalThis, 'clearInterval', (() => {}) as typeof clearInterval);
  const pair = createMessagePortPair();
  Reflect.set(
    globalThis,
    'chrome',
    createChromeFake({
      runtime: {
        connect() {
          return pair.left.port as unknown as chrome.runtime.Port;
        },
      },
    })
  );
  await withDocument(html, async ({ window }) => {
    Reflect.set(window, 'location', new URL('https://example.com/sidepanel.html'));
    await importFreshSidepanelScript();
    await flushMicrotasks();

    const choose = (name: string) =>
      document.querySelector<HTMLButtonElement>(`.views [data-view="${name}"]`)!.click();
    const now = Math.floor(Date.now() / 30000) * 30000 + 15000;
    const url = `https://example.com/mail/inbox/${'a'.repeat(120)}?id=123%3D`;
    const events = [
      createActionLogEntry('current', 'dom.query', 100, { at: now, overBudget: true }),
      createActionLogEntry('earlier', 'page.get_storage', 200, {
        url,
        at: now - 60000,
        ok: false,
        summary: 'Session storage read failed: SENSITIVE_TARGET_NOT_FOUND.',
        sensitiveAccess: { category: 'storage_value', source: 'session_storage', keyLength: 10 },
      }),
    ];
    const sync = createSidepanelStateSync(true, null, '2.7.1', events);
    pair.left.dispatchMessage(sync);
    choose('help');
    assert.equal(document.getElementById('activity-section')?.hidden, true);
    assert.equal(document.querySelector('.versions #daemon-build')?.textContent, 'v2.7.1');
    assert.ok(document.querySelector('.versions .native-signal'));
    choose('examples');
    let copied = '';
    Reflect.set(navigator, 'clipboard', {
      writeText: async (text: string) => {
        copied = text;
      },
    });
    const prompts = document.querySelectorAll<HTMLButtonElement>('#examples-section .example-cmd');
    assert.ok(prompts.length > 0);
    for (const prompt of prompts) {
      const illustration = prompt.querySelector('img');
      assert.ok(illustration);
      illustration.click();
      assert.equal(copied, prompt.querySelector('code')?.textContent);
      assert.equal(prompt.querySelector('code span'), null, 'a prompt is not a command');
      assert.match(copied, /BBX|Browser Bridge/);
      assert.doesNotMatch(copied, /CLI|MCP/);
    }
    pair.left.dispatchMessage(sync);
    assert.equal(document.getElementById('examples-section')?.hidden, false);
    const escape = new window.Event('keydown', { bubbles: true });
    Reflect.set(escape, 'key', 'Escape');
    document.dispatchEvent(escape);
    assert.equal(document.getElementById('activity-section')?.hidden, false);
    const filter = (n: number) =>
      document.querySelectorAll<HTMLButtonElement>('.filters button')[n].click();
    assert.equal(document.querySelector<HTMLElement>('.filters')?.hidden, false);
    assert.equal(document.getElementById('activity-count')?.hidden, true);
    filter(3);
    assert.equal(document.querySelectorAll('.activity-card').length, 1);
    const call = document.querySelector<HTMLButtonElement>('.call')!;
    call.click();
    assert.equal(call.getAttribute('aria-expanded'), 'true');
    assert.match(
      document.querySelector('.inspect')?.textContent ?? '',
      /Session storage · value omitted/
    );
    assert.equal(document.querySelector('.inspect dd')?.textContent, events[1].summary);
    document.querySelector<HTMLButtonElement>('.copy-summary')!.click();
    assert.equal(copied, `page.get_storage: ${events[1].summary} (200 estimated text tokens)`);
    document.querySelector<HTMLButtonElement>('.page-address')!.click();
    assert.equal(copied, url);
    pair.left.dispatchMessage(sync);
    assert.equal(document.querySelector('.call')?.getAttribute('aria-expanded'), 'true');
    filter(2);
    assert.equal(document.querySelector('.activity-method')?.textContent, 'dom.query');
    assert.equal(document.getElementById('activity-summary-tokens')?.textContent, '≈300 text tok');
    filter(0);
    const slider = document.querySelector<HTMLInputElement>('#interval')!;
    slider.value = '17';
    const enter = new window.Event('keydown', { bubbles: true });
    Reflect.set(enter, 'key', 'Enter');
    slider.dispatchEvent(enter);
    assert.equal(document.querySelector('.activity-method')?.textContent, 'page.get_storage');
    slider.dispatchEvent(escape);
    assert.equal(document.querySelectorAll('.activity-card').length, 2);
    filter(3);
    document.getElementById('activity-clear')?.click();
    assert.deepEqual(
      pair.left.postedMessages.at(-1),
      {
        type: 'activity.clear',
        tabId: 41,
        throughId: 'current',
      },
      'clear includes entries outside the active filter'
    );
    pair.left.dispatchMessage(createSidepanelStateSync(true));
    assert.equal(document.querySelector('#action-log')?.textContent, 'No history');
    pair.left.dispatchMessage(sync);
    assert.equal(document.querySelectorAll('.activity-card').length, 2);
    const restricted = createSidepanelStateSync(true);
    restricted.state.currentTab!.restricted = true;
    pair.left.dispatchMessage(restricted);
    assert.ok(document.querySelector('#control-section.restricted .restricted-label'));
    assert.match(document.querySelector('.quiet')?.textContent ?? '', /regular website/);
    pair.left.dispatchMessage(
      createSidepanelStateSync(true, null, null, [createActionLogEntry('ping', 'health.ping', 487)])
    );
    assert.equal(document.querySelector('.activity-method')?.textContent, 'health.ping');
    assert.equal(
      document.querySelector('.activity-summary > span:last-child')?.getAttribute('title'),
      'Ran health.ping'
    );
    window.dispatchEvent(new window.Event('beforeunload'));
  });
});

test('access options show defaults, update settings and enable only this tab', async (t) => {
  const html = await readFile(SIDEPANEL_HTML_URL, 'utf8');
  const savedChrome = globalThis.chrome;
  const savedSetInterval = globalThis.setInterval;
  const savedClearInterval = globalThis.clearInterval;
  t.after(() => {
    restoreGlobal('chrome', savedChrome);
    restoreGlobal('setInterval', savedSetInterval);
    restoreGlobal('clearInterval', savedClearInterval);
  });
  Reflect.set(globalThis, 'setInterval', (() => 0) as unknown as typeof setInterval);
  Reflect.set(globalThis, 'clearInterval', (() => {}) as typeof clearInterval);
  const pair = createMessagePortPair();
  Reflect.set(
    globalThis,
    'chrome',
    createChromeFake({
      runtime: {
        connect() {
          return pair.left.port as unknown as chrome.runtime.Port;
        },
      },
    })
  );
  await withDocument(html, async ({ window }) => {
    Reflect.set(window, 'location', new URL('https://example.com/sidepanel.html?tabId=41'));
    await importFreshSidepanelScript();
    await flushMicrotasks();
    pair.left.dispatchMessage(createSidepanelStateSync(false));
    const options = document.getElementById('access-options') as HTMLDetailsElement;
    const create = document.getElementById('allow-creating-tabs') as HTMLInputElement;
    const limit = document.getElementById('max-ai-tabs') as HTMLInputElement;
    const close = document.getElementById('allow-closing-user-tabs') as HTMLInputElement;
    const switching = document.getElementById('allow-switching-active-tabs') as HTMLInputElement;
    const cleanup = document.getElementById('close-ai-tabs-when-done') as HTMLInputElement;
    const offDomain = document.getElementById('allow-off-domain-navigation') as HTMLInputElement;
    const sensitive = document.getElementById('allow-response-body-reads') as HTMLInputElement;
    assert.equal(options.previousElementSibling?.id, 'bridge-toggle');
    assert.equal(document.getElementById('enable-tab-access')?.textContent, 'Enable tab access');
    assert.equal(options.querySelectorAll('svg circle[cy="9"]').length, 3);
    assert.equal(create.checked, true);
    assert.equal(limit.parentElement?.hidden, false);
    assert.equal(limit.value, '10');
    assert.equal(close.checked, false);
    assert.equal(switching.checked, true, 'tab switching defaults on');
    assert.equal(switching.parentElement?.textContent?.trim(), 'Allow switching active tabs');
    assert.equal(
      close.parentElement?.nextElementSibling,
      switching.parentElement,
      'switching follows the close setting'
    );
    assert.equal(cleanup.checked, true);
    assert.equal(offDomain.checked, false);
    assert.equal(sensitive.checked, false, 'sensitive data reads default off');
    const indexedDB = document.getElementById('allow-indexeddb-reads') as HTMLInputElement;
    assert.equal(indexedDB.checked, false);
    assert.equal(sensitive.parentElement?.textContent?.trim(), 'Allow reading response bodies');
    assert.match(sensitive.parentElement?.getAttribute('title') ?? '', /response bodies/);
    options.open = true;
    close.checked = true;
    close.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.equal(options.open, true);
    assert.deepEqual(pair.left.postedMessages.at(-1), {
      type: 'access.settings.update',
      settings: {
        allowCreatingTabs: true,
        maxAiTabs: 10,
        allowClosingUserTabs: true,
        allowSwitchingActiveTabs: true,
        closeAiTabsWhenDone: true,
        allowOffDomainNavigation: false,
        allowResponseBodyReads: false,
        allowIndexedDBReads: false,
      },
    });
    limit.value = '3';
    limit.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.equal(
      (pair.left.postedMessages.at(-1) as { settings: { maxAiTabs: number } }).settings.maxAiTabs,
      3
    );
    limit.value = '0';
    limit.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.equal(limit.value, '3');
    create.checked = false;
    create.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.equal(limit.parentElement?.hidden, true);
    create.checked = true;
    create.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.equal(limit.parentElement?.hidden, false);
    switching.checked = false;
    switching.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.equal(
      (pair.left.postedMessages.at(-1) as { settings: { allowSwitchingActiveTabs: boolean } })
        .settings.allowSwitchingActiveTabs,
      false
    );
    switching.checked = true;
    switching.dispatchEvent(new window.Event('change', { bubbles: true }));
    sensitive.checked = true;
    sensitive.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.deepEqual(pair.left.postedMessages.at(-1), {
      type: 'access.settings.update',
      settings: {
        allowCreatingTabs: true,
        maxAiTabs: 3,
        allowClosingUserTabs: true,
        allowSwitchingActiveTabs: true,
        closeAiTabsWhenDone: true,
        allowOffDomainNavigation: false,
        allowIndexedDBReads: false,
        allowResponseBodyReads: true,
      },
    });
    const settings = {
      allowCreatingTabs: false,
      maxAiTabs: 6,
      allowClosingUserTabs: true,
      allowSwitchingActiveTabs: false,
      closeAiTabsWhenDone: false,
      allowOffDomainNavigation: true,
      allowIndexedDBReads: true,
      allowResponseBodyReads: true,
    };
    pair.left.dispatchMessage(
      createSidepanelStateSync(false, null, null, [], { accessSettings: settings })
    );
    assert.equal(create.checked, false);
    assert.equal(limit.parentElement?.hidden, true);
    assert.equal(limit.value, '6');
    assert.equal(switching.checked, false);
    assert.equal(cleanup.checked, false);
    assert.equal(offDomain.checked, true);
    assert.equal(sensitive.checked, true);
    assert.equal(indexedDB.checked, true);
    document.body.dispatchEvent(new window.Event('click', { bubbles: true }));
    assert.equal(options.open, false);
    options.open = true;
    const escape = new window.Event('keydown', { bubbles: true });
    Reflect.set(escape, 'key', 'Escape');
    document.dispatchEvent(escape);
    assert.equal(options.open, false);
    options.open = true;
    (document.getElementById('enable-tab-access') as HTMLButtonElement).click();
    assert.deepEqual(pair.left.postedMessages.at(-1), {
      type: 'scope.set_enabled',
      tabId: 41,
      enabled: true,
      scope: 'tab',
    });
    assert.equal(options.open, false);
    const sync = createSidepanelStateSync(true);
    assert.ok(sync.state.currentTab);
    sync.state.currentTab.accessScope = 'tab';
    pair.left.dispatchMessage(sync);
    assert.equal(document.getElementById('bridge-toggle')?.textContent, 'Disable tab access');
    assert.equal(document.getElementById('agent-status')?.textContent, 'Tab access enabled');
    assert.equal(
      (document.getElementById('enable-tab-access') as HTMLButtonElement).disabled,
      true
    );
    window.dispatchEvent(new window.Event('beforeunload'));
  });
});

test('other enabled windows counter shows safe details and closes when access disappears', async (t) => {
  const html = await readFile(SIDEPANEL_HTML_URL, 'utf8');
  const savedChrome = Object.prototype.hasOwnProperty.call(globalThis, 'chrome')
    ? globalThis.chrome
    : MISSING;
  const savedSetInterval = globalThis.setInterval;
  const savedClearInterval = globalThis.clearInterval;
  t.after(() => {
    restoreGlobal('chrome', savedChrome);
    restoreGlobal('setInterval', savedSetInterval);
    restoreGlobal('clearInterval', savedClearInterval);
  });
  Reflect.set(globalThis, 'setInterval', (() => 0) as unknown as typeof setInterval);
  Reflect.set(globalThis, 'clearInterval', (() => {}) as typeof clearInterval);
  const pair = createMessagePortPair();
  Reflect.set(
    globalThis,
    'chrome',
    createChromeFake({
      runtime: {
        connect() {
          return pair.left.port as unknown as chrome.runtime.Port;
        },
      },
    })
  );
  await withDocument(html, async ({ window }) => {
    Reflect.set(window, 'location', new URL('https://example.com/sidepanel.html?tabId=41'));
    await importFreshSidepanelScript();
    await flushMicrotasks();
    const details = document.getElementById('other-windows') as HTMLDetailsElement;
    const summary = document.getElementById('other-windows-count') as HTMLElement;
    const list = document.getElementById('other-windows-list') as HTMLElement;
    assert.equal(details.closest('.control-heading')?.firstElementChild?.id, 'agent-status');
    pair.left.dispatchMessage(createSidepanelStateSync(true));
    assert.equal(details.hidden, true);
    const title = '<img src=x onerror=alert(1)>';
    const otherEnabledWindows = [
      {
        extensionId: 'edge',
        browserName: 'edge',
        profileLabel: 'Work',
        canControl: true,
        window: { windowId: 7, title, enabledAt: 1 },
      },
    ];
    pair.left.dispatchMessage(
      createSidepanelStateSync(false, null, null, [], { otherEnabledWindows })
    );
    assert.equal(details.hidden, false, 'warn even when this window is disabled');
    assert.equal(summary.textContent, '1 other');
    assert.equal(summary.getAttribute('aria-label'), '1 other enabled window');
    assert.equal(summary.getAttribute('title'), null);
    assert.equal(list.querySelector('.other-window-browser')?.textContent, 'Edge · Work');
    assert.equal(list.querySelector('.other-window-browser')?.getAttribute('title'), null);
    assert.equal(list.querySelector('.other-window-detail')?.textContent, `${title} · Window 7`);
    assert.equal(list.querySelector('.other-window-detail')?.getAttribute('title'), null);
    assert.equal(
      details.querySelector('[title]'),
      null,
      'the counter and dropdown have no tooltips'
    );
    assert.equal(document.querySelector('.other-windows-note'), null);
    assert.equal(list.querySelector('img'), null);
    const hoveredDetail = list.querySelector('.other-window-detail');
    const hoveredBrowser = list.querySelector('.other-window-browser');
    const counterText = summary.firstChild;
    pair.left.dispatchMessage(
      createSidepanelStateSync(true, null, null, [], { otherEnabledWindows })
    );
    assert.equal(
      list.querySelector('.other-window-detail'),
      hoveredDetail,
      'unrelated state updates preserve dropdown rows'
    );
    assert.equal(list.querySelector('.other-window-browser'), hoveredBrowser);
    assert.equal(summary.firstChild, counterText);
    const focusButton = list.querySelector('.other-window-button') as HTMLButtonElement;
    const disableAll = document.getElementById('other-windows-disable') as HTMLButtonElement;
    const error = document.getElementById('other-windows-error') as HTMLElement;
    assert.equal(focusButton.disabled, false);
    assert.match(focusButton.getAttribute('aria-label') ?? '', /Focus Edge/);
    details.open = true;
    focusButton.click();
    assert.deepEqual(pair.left.postedMessages.at(-1), {
      type: 'windows.focus',
      extensionId: 'edge',
      windowId: 7,
      enabledAt: 1,
    });
    assert.equal(disableAll.disabled, true);
    assert.equal(focusButton.disabled, true);
    const pendingMessageCount = pair.left.postedMessages.length;
    disableAll.click();
    assert.equal(
      pair.left.postedMessages.length,
      pendingMessageCount,
      'pending actions cannot be submitted twice'
    );
    pair.left.dispatchMessage({
      type: 'windows.action.result',
      action: 'focus',
      ok: false,
      error: 'Window closed',
    });
    assert.equal(error.hidden, false);
    assert.equal(error.textContent, 'Window closed');
    assert.equal(details.open, true);
    assert.equal(focusButton.disabled, false);
    focusButton.click();
    pair.left.dispatchMessage({ type: 'windows.action.result', action: 'focus', ok: true });
    assert.equal(details.open, false);
    assert.equal(error.hidden, true);
    details.open = true;
    disableAll.click();
    assert.deepEqual(pair.left.postedMessages.at(-1), { type: 'windows.disable_others' });
    assert.equal(disableAll.textContent, 'Disabling…');
    assert.equal(disableAll.disabled, true);
    pair.left.dispatchMessage({
      type: 'windows.action.result',
      action: 'disable',
      ok: false,
      error: '1 window could not be disabled',
    });
    assert.equal(disableAll.textContent, 'Disable other windows');
    assert.equal(disableAll.disabled, false);
    assert.equal(error.textContent, '1 window could not be disabled');
    assert.equal(details.querySelector('[title]'), null, 'new controls must not add tooltips');
    details.open = true;
    pair.left.dispatchMessage(
      createSidepanelStateSync(true, null, null, [], {
        otherEnabledWindows: [
          ...otherEnabledWindows,
          { extensionId: 'local', browserName: null, profileLabel: null, window: null },
          {
            extensionId: 'legacy',
            browserName: 'unknown',
            profileLabel: null,
            window: { windowId: 8, title: '', enabledAt: 1 },
          },
        ],
      })
    );
    assert.equal(summary.textContent, '3 other');
    assert.equal(details.open, true, 'state updates preserve an open dropdown');
    assert.match(list.textContent ?? '', /This browser/);
    assert.match(list.textContent ?? '', /Window details unavailable/);
    assert.match(list.textContent ?? '', /Unknown browser · Unknown profile/);
    assert.match(list.textContent ?? '', /Untitled window/);
    const buttons = list.querySelectorAll<HTMLButtonElement>('.other-window-button');
    assert.equal(buttons[1].disabled, true, 'unknown windows cannot be focused');
    assert.equal(buttons[2].disabled, true, 'legacy peers do not advertise control support');
    const profileLabel = 'profile_a79419ac-de92-4004-ada6-1be6be7a8ee7';
    pair.left.dispatchMessage(
      createSidepanelStateSync(true, null, null, [], {
        otherEnabledWindows: [{ ...otherEnabledWindows[0], profileLabel }],
      })
    );
    const browser = list.querySelector<HTMLElement>('.other-window-browser');
    assert.equal(browser?.textContent, 'Edge · Profile a79419ac');
    assert.equal(browser?.title, `Edge · ${profileLabel}`);
    document.querySelector<HTMLButtonElement>('.other-windows-dropdown .back')!.click();
    assert.equal(details.open, false);
    details.open = true;
    summary.dispatchEvent(new window.Event('click', { bubbles: true }));
    assert.equal(details.open, true, 'inside clicks do not dismiss the dropdown');
    document.body.dispatchEvent(new window.Event('click', { bubbles: true }));
    assert.equal(details.open, false);
    details.open = true;
    const escape = new window.Event('keydown', { bubbles: true });
    Reflect.set(escape, 'key', 'Escape');
    summary.dispatchEvent(escape);
    assert.equal(details.open, false);
    details.open = true;
    pair.left.dispatchMessage(createSidepanelStateSync(true));
    assert.equal(details.hidden, true);
    assert.equal(details.open, false);
    assert.equal(list.children.length, 0);
    pair.left.dispatchMessage(
      createSidepanelStateSync(true, null, null, [], { otherEnabledWindows })
    );
    pair.left.dispatchMessage({ type: 'native.status', connected: false });
    assert.equal(details.hidden, true);
    assert.equal(list.children.length, 0);
    pair.left.dispatchMessage({ type: 'native.status', connected: true });
    pair.left.dispatchMessage(
      createSidepanelStateSync(true, null, null, [], { otherEnabledWindows })
    );
    assert.equal(list.children.length, 1, 'reconnecting restores unchanged window details');
    window.dispatchEvent(new window.Event('beforeunload'));
  });
});

test('agent tab card shows sibling work and preserves the chosen view', async (t) => {
  const sidepanelHtml = await readFile(SIDEPANEL_HTML_URL, 'utf8');
  const savedChrome = Object.prototype.hasOwnProperty.call(globalThis, 'chrome')
    ? globalThis.chrome
    : MISSING;
  const savedSetInterval = globalThis.setInterval;
  const savedClearInterval = globalThis.clearInterval;
  const savedDateNow = Date.now;
  const ageTicks: Array<() => void> = [];
  t.after(() => {
    restoreGlobal('chrome', savedChrome);
    restoreGlobal('setInterval', savedSetInterval);
    restoreGlobal('clearInterval', savedClearInterval);
    Date.now = savedDateNow;
  });
  Reflect.set(globalThis, 'setInterval', ((callback: TimerHandler, delay?: number) => {
    if (delay === 1000 && typeof callback === 'function') ageTicks.push(() => callback());
    return 0;
  }) as unknown as typeof setInterval);
  Reflect.set(globalThis, 'clearInterval', (() => {}) as typeof clearInterval);
  const pair = createMessagePortPair();
  const tabUpdates: Array<{ tabId: number; properties: chrome.tabs.UpdateProperties }> = [];
  let failTabUpdate = false;
  Reflect.set(
    globalThis,
    'chrome',
    createChromeFake({
      tabs: {
        async update(tabId: number, properties: chrome.tabs.UpdateProperties) {
          tabUpdates.push({ tabId, properties });
          if (failTabUpdate) throw new Error('Tab was closed');
          return { id: tabId };
        },
      },
      runtime: {
        connect() {
          return pair.left.port as unknown as chrome.runtime.Port;
        },
      },
    })
  );
  await withDocument(sidepanelHtml, async ({ window }) => {
    Reflect.set(window, 'location', new URL('https://example.com/sidepanel.html?tabId=41'));
    await importFreshSidepanelScript();
    await flushMicrotasks();
    const card = document.getElementById('agent-tab-row') as HTMLDetailsElement | null;
    const list = document.getElementById('agent-tabs-list');
    const examples = document.getElementById('examples-section') as HTMLDetailsElement | null;
    assert.ok(card instanceof HTMLElement && list instanceof HTMLElement);
    assert.ok(examples instanceof HTMLElement);
    assert.equal(card.parentElement, document.querySelector('main'));
    assert.equal(document.getElementById('control-section')?.contains(card), false);
    assert.equal(document.getElementById('agent-tab-move'), null);
    assert.equal(card.tagName, 'DETAILS');
    assert.equal(card.hasAttribute('open'), false);
    assert.equal(document.getElementById('agent-tabs-heading')?.textContent, 'Other active tabs');

    pair.left.dispatchMessage(createSidepanelStateSync(true));
    assert.equal(card.hidden, true);
    document.querySelector<HTMLButtonElement>('.views [data-view=examples]')!.click();
    for (const source of ['', 'cli', 'mcp']) {
      pair.left.dispatchMessage(
        createSidepanelStateSync(true, null, null, [
          createActionLogEntry(`ping-${source}`, 'health.ping', 10, { source }),
        ])
      );
      assert.equal(examples.hidden, false, 'pings alone must not hide prompt examples');
      assert.ok(
        document.querySelector('#action-log .activity-card'),
        'ping history remains visible'
      );
    }
    pair.left.dispatchMessage(
      createSidepanelStateSync(true, null, null, [], {
        agentTabs: [{ tabId: 41, title: 'Current page', isCurrent: true }],
      })
    );
    assert.equal(card.hidden, true, 'current-tab work alone should not show the agent-tabs card');
    assert.equal(examples.hidden, false, 'agent work does not interrupt the selected view');
    document.querySelector<HTMLButtonElement>('.views [data-view=activity]')!.click();
    assert.equal(
      document.getElementById('agent-status-detail')?.textContent,
      'Agents can access every tab in this window.'
    );
    const longTitle = '<img src=x onerror=alert(1)> ' + 'Long page title '.repeat(30);
    const agentTabs = [
      { tabId: 41, title: 'Current page', isCurrent: true, actionCount: 99 },
      {
        tabId: 42,
        title: longTitle,
        favIconUrl: 'https://example.com/favicon.ico',
        isCurrent: false,
        actionCount: 5,
      },
    ];
    let stableButton: HTMLButtonElement | null = null;
    for (let index = 0; index < 4; index += 1) {
      pair.left.dispatchMessage(
        createSidepanelStateSync(
          true,
          null,
          null,
          [
            createActionLogEntry(`action-${index}`, 'dom.query', 10),
            createActionLogEntry(`ping-${index}`, 'health.ping', 10),
          ],
          {
            agentTabs: agentTabs.map((tab) => ({
              ...tab,
              actionCount: tab.tabId === 42 ? index + 1 : 99,
            })),
          }
        )
      );
      assert.equal(card.hidden, false);
      assert.equal(document.getElementById('agent-tabs-total')?.textContent, '1 tab');
      assert.equal(
        document.getElementById('agent-tabs-actions')?.textContent,
        `${index + 1} ${index === 0 ? 'action' : 'actions'}`
      );
      assert.equal(
        document.getElementById('agent-tabs-summary')?.getAttribute('aria-label'),
        `Active tabs: 1, ${index + 1} ${index === 0 ? 'action' : 'actions'}`
      );
      assert.equal(examples.hidden, true);
      assert.equal(list.children.length, 1);
      assert.equal(list.querySelector<HTMLElement>('.agent-tab-recency')?.hidden, true);
      assert.equal(list.textContent?.includes('Current page'), false);
      assert.equal(list.querySelector('.agent-tab-name')?.textContent, longTitle);
      assert.equal(list.lastElementChild?.getAttribute('title'), longTitle);
      const chip: HTMLElement | null = list.querySelector('.agent-tab-count');
      assert.equal(chip?.textContent, `${index + 1} ${index === 0 ? 'action' : 'actions'}`);
      assert.equal(
        chip?.classList.contains('activity-tokens'),
        true,
        'action counts reuse token chip styling'
      );
      assert.equal(
        chip?.getAttribute('aria-label'),
        `${index + 1} recent ${index === 0 ? 'action' : 'actions'}`
      );
      const rowButton: HTMLButtonElement | null = list.querySelector('.agent-tab-button');
      assert.ok(rowButton instanceof HTMLButtonElement);
      if (stableButton) {
        assert.equal(rowButton, stableButton, 'activity updates preserve tab-switcher rows');
        assert.equal(card.open, true, 'activity updates do not close the tab switcher');
      } else {
        assert.equal(card.open, false, 'new sibling work does not open the switcher');
        stableButton = rowButton;
        card.open = true;
        card.dispatchEvent(new window.Event('toggle'));
      }
      assert.equal(rowButton.type, 'button');
      assert.equal(rowButton.getAttribute('aria-label'), `Switch to tab: ${longTitle}`);
      assert.ok(chip?.nextElementSibling?.classList.contains('glyph'));
      assert.equal(list.querySelector('.agent-tab-name img'), null, 'titles remain plain text');
      const icon: HTMLImageElement | null = list.querySelector('.agent-tab-icon');
      assert.ok(icon);
      assert.equal(icon.getAttribute('src'), 'https://example.com/favicon.ico');
      assert.equal(icon.alt, '');
      assert.equal(icon.getAttribute('aria-hidden'), 'true');
      assert.equal(icon.referrerPolicy, 'no-referrer');
      assert.equal(rowButton.firstElementChild, icon);
    }
    const icon: HTMLImageElement | null = list.querySelector('.agent-tab-icon');
    assert.ok(icon);
    icon.dispatchEvent(new window.Event('error'));
    assert.equal(icon.getAttribute('src'), '../assets/tab-fallback.svg');
    pair.left.dispatchMessage(createSidepanelStateSync(true, null, null, [], { agentTabs }));
    assert.equal(list.querySelector('.agent-tab-icon'), icon);
    assert.equal(
      icon.getAttribute('src'),
      '../assets/tab-fallback.svg',
      'failed icons stay cached'
    );
    pair.left.dispatchMessage(
      createSidepanelStateSync(true, null, null, [], {
        agentTabs: agentTabs.map((tab) => ({ ...tab, favIconUrl: 'https://example.com/new.ico' })),
      })
    );
    assert.equal(icon.getAttribute('src'), 'https://example.com/new.ico');
    pair.left.dispatchMessage(
      createSidepanelStateSync(true, null, null, [], {
        currentTab: {
          tabId: 42,
          windowId: 7,
          title: longTitle,
          url: 'https://example.com/other',
          enabled: true,
          accessRequested: false,
          restricted: false,
        },
        agentTabs,
      })
    );
    assert.equal(list.children.length, 1);
    assert.equal(
      list.querySelector('.agent-tab-name')?.textContent,
      'Current page',
      'exclude the panel tab by ID even if a current-tab flag is stale'
    );
    pair.left.dispatchMessage(
      createSidepanelStateSync(true, null, null, [], {
        agentTabs: [{ tabId: 42, title: '', isCurrent: false }],
      })
    );
    assert.equal(list.querySelector('.agent-tab-name')?.textContent, 'Tab 42');
    assert.equal(
      list.querySelector('.agent-tab-icon')?.getAttribute('src'),
      '../assets/tab-fallback.svg',
      'tabs without favicons use the generic icon'
    );
    assert.equal(list.querySelector('.agent-tab-count')?.textContent, '0 actions');
    const switchButton: HTMLButtonElement | null = list.querySelector('.agent-tab-button');
    assert.ok(switchButton instanceof HTMLButtonElement);
    switchButton.click();
    await flushMicrotasks();
    assert.deepEqual(tabUpdates.at(-1), { tabId: 42, properties: { active: true } });
    assert.equal(card.open, false, 'a successful switch closes the switcher');
    const countChip: HTMLElement | null = switchButton.querySelector('.agent-tab-count');
    assert.ok(countChip instanceof HTMLElement);
    countChip.click();
    await flushMicrotasks();
    assert.equal(tabUpdates.length, 2, 'clicking the chip also activates the row tab');
    failTabUpdate = true;
    card.open = true;
    switchButton.click();
    await flushMicrotasks();
    assert.equal(switchButton.title, 'Could not switch to this tab. Try again.');
    assert.equal(card.open, true, 'failed switches keep the switcher available');
    assert.equal(
      pair.left.postedMessages.some(
        (message) => (message as { type: string }).type === 'agent.move_here'
      ),
      false,
      'switching browser tabs must not move agent sessions'
    );
    pair.left.dispatchMessage(
      createSidepanelStateSync(true, null, null, [], {
        agentTabs: [
          { tabId: 42, title: 'Other', isCurrent: false },
          { tabId: 43, title: 'Third', isCurrent: false },
        ],
      })
    );
    assert.equal(list.children.length, 2);
    Date.now = () => 1_061_000;
    const manyTabs = Array.from({ length: 50 }, (_, index) => ({
      tabId: index + 42,
      title: `Page ${index + 1}`,
      isCurrent: false,
      actionCount: index + 1,
      lastActivityAt: 1_000_000 - index * 1000,
    }));
    pair.left.dispatchMessage(
      createSidepanelStateSync(true, null, null, [], { agentTabs: manyTabs })
    );
    assert.equal(document.getElementById('agent-tabs-total')?.textContent, '50 tabs');
    assert.equal(
      document.getElementById('agent-tabs-actions')?.textContent,
      `${(1275).toLocaleString()} actions`
    );
    assert.equal(list.children.length, 50, 'all tabs remain available behind the disclosure');
    assert.equal(list.querySelector('.agent-tab-recency')?.textContent, '1m 1s');
    Date.now = () => 1_062_000;
    assert.ok(ageTicks.length > 0, 'the open switcher updates ages every second');
    ageTicks.at(-1)?.();
    assert.equal(list.querySelector('.agent-tab-recency')?.textContent, '1m 2s');
    const firstTab = list.firstElementChild;
    pair.left.dispatchMessage(
      createSidepanelStateSync(true, null, null, [], {
        agentTabs: manyTabs.map((tab, index) => ({
          ...tab,
          lastActivityAt: 1_000_000 + index * 1000,
        })),
      })
    );
    assert.equal(list.firstElementChild, firstTab, 'new activity does not reorder window tabs');
    pair.left.dispatchMessage(
      createSidepanelStateSync(true, null, null, [], { agentTabs: [...manyTabs].reverse() })
    );
    assert.equal(
      list.firstElementChild?.getAttribute('data-tab-id'),
      '91',
      'the list follows the browser order supplied by the background'
    );
    assert.equal(list.lastElementChild, firstTab, 'browser reordering reuses existing tab rows');
    document.body.dispatchEvent(new window.Event('click', { bubbles: true }));
    assert.equal(card.open, false, 'outside clicks dismiss the tab switcher');
    card.open = true;
    const escape = new window.Event('keydown', { bubbles: true });
    Reflect.set(escape, 'key', 'Escape');
    document.dispatchEvent(escape);
    assert.equal(card.open, false, 'Escape dismisses the tab switcher');
    card.open = true;
    pair.left.dispatchMessage(
      createSidepanelStateSync(true, null, null, [
        createActionLogEntry('history-only', 'dom.query', 10),
      ])
    );
    assert.equal(card.hidden, true);
    assert.equal(card.open, false, 'the switcher closes when there are no sibling targets');
    assert.equal(examples.hidden, true);
    pair.left.dispatchMessage(createSidepanelStateSync(false));
    assert.equal(card.hidden, true);
    window.dispatchEvent(new window.Event('beforeunload'));
  });
});

test('sidepanel UI shows the global host CLI and harness version', async (t) => {
  const sidepanelHtml = await readFile(SIDEPANEL_HTML_URL, 'utf8');
  const savedChrome = Object.prototype.hasOwnProperty.call(globalThis, 'chrome')
    ? globalThis.chrome
    : MISSING;
  const savedSetInterval = globalThis.setInterval;
  const savedClearInterval = globalThis.clearInterval;
  t.after(() => {
    restoreGlobal('chrome', savedChrome);
    restoreGlobal('setInterval', savedSetInterval);
    restoreGlobal('clearInterval', savedClearInterval);
  });

  const portPair = createMessagePortPair();

  Reflect.set(globalThis, 'setInterval', (() => {
    return { id: 'sidepanel-version-interval' } as unknown as ReturnType<typeof setInterval>;
  }) as unknown as typeof setInterval);
  Reflect.set(globalThis, 'clearInterval', (() => {}) as typeof clearInterval);
  Reflect.set(
    globalThis,
    'chrome',
    createChromeFake({
      runtime: {
        connect(connectInfo: chrome.runtime.ConnectInfo) {
          assert.deepEqual(connectInfo, { name: 'ui-sidepanel' });
          return portPair.left.port as unknown as chrome.runtime.Port;
        },
        getManifest() {
          return { version: '1.2.9', version_name: '1.2.9-dev.105eaf9c' };
        },
      },
    })
  );

  await withDocument(sidepanelHtml, async ({ window }) => {
    Reflect.set(window, 'location', new URL('https://example.com/sidepanel.html'));
    await importFreshSidepanelScript();
    await flushMicrotasks();

    portPair.left.dispatchMessage(createSidepanelStateSync(true, null, '1.2.0-dev.b22768cd'));
    assert.equal(document.getElementById('extension-build')?.textContent, 'v1.2.9-dev');
    assert.equal(document.getElementById('daemon-build')?.textContent, 'v1.2.0-dev');
    const difference = document.querySelector('.versions #version-difference');
    assert.ok(difference instanceof HTMLElement);
    assert.equal(difference.hidden, false);
    assert.equal(difference.dataset.kind, 'patch');
    assert.equal(difference.querySelector('strong')?.textContent, 'Versions aligned');
    assert.equal(difference.querySelector('code')?.textContent, 'v1.2.x = v1.2.x');
    assert.equal(document.getElementById('setup-host-version'), null);
    assert.equal(
      document.getElementById('extension-version')?.textContent,
      'Extension: v1.2.9-dev.105eaf9c\nHarness: v1.2.0-dev.b22768cd'
    );
    assert.doesNotMatch(
      document.getElementById('installation-section')?.textContent ?? '',
      /Daemon version:/
    );

    const mismatchBanner = document.getElementById('version-mismatch-banner');
    const mismatchMessage = document.getElementById('version-mismatch-message');
    const dismissMismatch = document.getElementById('version-mismatch-dismiss');
    assert.ok(mismatchBanner instanceof HTMLElement);
    assert.ok(mismatchMessage instanceof HTMLElement);
    assert.ok(dismissMismatch instanceof HTMLButtonElement);
    assert.equal(mismatchBanner.hidden, true, 'patch-only differences should remain compatible');

    portPair.left.dispatchMessage(createSidepanelStateSync(true, null, '1.3.0'));
    assert.equal(mismatchBanner.hidden, true, 'minor-only differences remain compatible');
    assert.equal(difference.dataset.kind, 'minor');
    assert.equal(difference.querySelector('strong')?.textContent, 'Minor versions differ');
    assert.equal(difference.querySelector('code')?.textContent, 'v1.2.x ≠ v1.3.x');
    portPair.left.dispatchMessage(createSidepanelStateSync(true, null, '1.1.9'));
    assert.equal(difference.querySelector('code')?.textContent, 'v1.2.x ≠ v1.1.x');
    assert.equal(mismatchBanner.hidden, false, 'an older minor gets an advisory');
    assert.equal(mismatchBanner.getAttribute('role'), 'status');
    assert.match(mismatchMessage.textContent ?? '', /works with extension/);
    assert.match(mismatchMessage.textContent ?? '', /native installer/);
    assert.doesNotMatch(mismatchMessage.textContent ?? '', /bbx update/);
    assert.equal(document.getElementById('activity-section')?.hidden, false);
    portPair.left.dispatchMessage(
      createSidepanelStateSync(true, null, '1.1.9', [], { nativeUpdateSupported: true })
    );
    assert.equal(mismatchBanner.hidden, true, 'an automatic update has not failed yet');
    portPair.left.dispatchMessage(
      createSidepanelStateSync(true, null, '1.1.9', [], {
        nativeUpdateSupported: true,
        nativeUpdateFailed: true,
      })
    );
    assert.match(mismatchMessage.textContent ?? '', /Automatic update failed/);
    const mismatchCommands = document.getElementById('version-mismatch-commands');
    assert.ok(mismatchCommands instanceof HTMLElement);
    assert.equal(mismatchCommands.hidden, false);
    assert.deepEqual(
      [...mismatchCommands.querySelectorAll('button code')].map((node) => node.textContent),
      ['bbx update', 'bbx restart']
    );
    assert.equal(mismatchCommands.querySelectorAll('code .code-command').length, 2);
    assert.doesNotMatch(mismatchMessage.textContent ?? '', /bbx update/);
    dismissMismatch.click();
    portPair.left.dispatchMessage(
      createSidepanelStateSync(true, null, '1.1.9', [], {
        nativeUpdateSupported: true,
        nativeUpdateFailed: true,
      })
    );
    assert.equal(mismatchBanner.hidden, true, 'advisories remain dismissible');
    portPair.left.dispatchMessage(createSidepanelStateSync(true, null, '2.0.0'));
    assert.equal(mismatchBanner.hidden, false);
    assert.equal(mismatchBanner.getAttribute('role'), 'alert');
    assert.equal(mismatchCommands.hidden, true);
    assert.equal(
      mismatchMessage.textContent,
      'CLI v2.0.0 and extension v1.2.9 use different protocol versions. Update the extension to v2.x.'
    );
    assert.equal(difference.dataset.kind, 'major');
    assert.equal(difference.querySelector('strong')?.textContent, 'Major versions differ');
    assert.equal(difference.querySelector('code')?.textContent, 'v1.x ≠ v2.x');
    assert.equal(difference.querySelector('span')?.textContent, 'Update the extension to v2.x.');

    dismissMismatch.click();
    assert.equal(mismatchBanner.hidden, true);
    portPair.left.dispatchMessage(createSidepanelStateSync(true, null, '2.0.0'));
    assert.equal(mismatchBanner.hidden, true, 'dismissal should survive state refreshes');

    portPair.left.dispatchMessage(createSidepanelStateSync(true, null, '3.0.0'));
    assert.equal(mismatchBanner.hidden, false, 'a different mismatch should be visible');
    assert.equal(difference.querySelector('span')?.textContent, 'Update the extension to v3.x.');
    portPair.left.dispatchMessage(createSidepanelStateSync(true, null, '1.2.9-dev.105eaf9c'));
    assert.equal(difference.hidden, true, 'matching versions need no indicator');
    assert.equal(difference.textContent, '');
    portPair.left.dispatchMessage(createSidepanelStateSync(true, null, '1.2.8'));
    assert.equal(difference.hidden, false);
    assert.equal(difference.querySelector('span'), null, 'old guidance is cleared');
    portPair.left.dispatchMessage(createSidepanelStateSync(true, null, null));
    assert.equal(difference.hidden, true, 'no comparison without a daemon version');
    window.dispatchEvent(new window.Event('beforeunload'));
  });
});

test('sidepanel UI groups consecutive pings with a repeat count and combined tokens', async (t) => {
  const html = await readFile(SIDEPANEL_HTML_URL, 'utf8');
  const savedChrome = Reflect.get(globalThis, 'chrome') ?? MISSING;
  const savedSetInterval = globalThis.setInterval;
  const savedClearInterval = globalThis.clearInterval;
  t.after(() => {
    restoreGlobal('chrome', savedChrome);
    restoreGlobal('setInterval', savedSetInterval);
    restoreGlobal('clearInterval', savedClearInterval);
  });
  Reflect.set(globalThis, 'setInterval', (() => 0) as unknown as typeof setInterval);
  Reflect.set(globalThis, 'clearInterval', (() => {}) as typeof clearInterval);
  const pair = createMessagePortPair();
  Reflect.set(
    globalThis,
    'chrome',
    createChromeFake({ runtime: { connect: () => pair.left.port } })
  );
  await withDocument(html, async ({ window }) => {
    Reflect.set(window, 'location', new URL('https://example.com/sidepanel.html'));
    await importFreshSidepanelScript();
    await flushMicrotasks();

    const entries = [
      createActionLogEntry('ping-3', 'health.ping', 300, {
        caller: { name: 'OpenCode', source: 'environment', signal: 'OPENCODE' },
      }),
      createActionLogEntry('ping-2', 'health.ping', 200, { source: '' }),
      createActionLogEntry('ping-1', 'health.ping', 100, {
        source: 'mcp',
        caller: { name: 'Claude Code', source: 'mcp', version: '2.1.0' },
      }),
      createActionLogEntry('query-2', 'dom.query', 10),
      createActionLogEntry('query-1', 'dom.query', 10),
      createActionLogEntry('separate-ping', 'health.ping', 50, {
        source: 'mcp',
        mcpEra: 'legacy',
        caller: { name: 'Codex (OpenAI)', source: 'mcp', version: '0.0.0' },
      }),
      createActionLogEntry('failed-ping', 'health.ping', 20, { ok: false }),
      createActionLogEntry('changed-summary', 'health.ping', 10, { summary: 'Access required' }),
    ];
    pair.left.dispatchMessage(createSidepanelStateSync(true, null, null, entries));
    const cards = [...document.querySelectorAll('#action-log .activity-card')];
    assert.equal(cards.length, 6);
    const counter = cards[0].querySelector('.activity-repeat-count');
    assert.equal(counter?.textContent, '×3');
    assert.equal(counter?.previousElementSibling?.textContent, 'health.ping');
    assert.equal(counter?.nextElementSibling?.textContent, 'CLI');
    assert.equal(
      counter?.nextElementSibling?.querySelector('.activity-source-tag')?.getAttribute('title'),
      'OpenCode\nDetected via env var\n\nClaude Code\nVersion: 2.1.0\nDetected with MCP client'
    );
    assert.equal(cards[0].querySelector('.activity-tokens')?.textContent, '≈600 text tok');
    cards[0].querySelector<HTMLButtonElement>('.call')!.click();
    assert.deepEqual(
      [...cards[0].querySelectorAll('.inspect dd')].map((field) => field.firstChild?.textContent),
      [
        'example.com/',
        'OpenCode · CLI, Claude Code 2.1.0 · MCP',
        '≈600 text tokens (o200k_base)',
        'Transport: 2,400 bytes · ≈600 budget units',
      ]
    );
    assert.equal(
      cards[3].querySelector('.activity-source-tag')?.getAttribute('title'),
      'Codex (OpenAI)\nDetected with MCP client'
    );
    assert.equal(
      cards[3].querySelector('.inspect dt[title="Caller"] + dd')?.textContent,
      'Codex (OpenAI) · MCP v1'
    );
    assert.equal(
      cards[0].querySelector('.activity-time')?.textContent,
      new Date(entries[0].at).toLocaleTimeString()
    );
    assert.equal(document.querySelectorAll('.activity-repeat-count').length, 1);
    assert.ok(cards[4].querySelector('.activity-summary-error'));
    assert.equal(document.getElementById('activity-summary-tokens')?.textContent, '≈700 text tok');

    pair.left.dispatchMessage(
      createSidepanelStateSync(true, null, null, [
        createActionLogEntry('ping-4', 'health.ping', 400),
        ...entries,
      ])
    );
    assert.equal(document.querySelectorAll('#action-log .activity-card').length, 6);
    assert.equal(document.querySelector('.activity-repeat-count')?.textContent, '×4');
    assert.equal(
      document.querySelector('#action-log .activity-tokens')?.textContent,
      '≈1,000 text tok'
    );

    pair.left.dispatchMessage(createSidepanelStateSync(true, null, null, [entries[0]]));
    assert.equal(document.querySelector('.activity-repeat-count'), null);
    assert.equal(document.querySelector('.activity-ping-kind'), null);

    const diagnosticPings = [
      createActionLogEntry('diagnostic-2', 'health.ping', 500, { pingKind: 'diagnostic' }),
      createActionLogEntry('diagnostic-1', 'health.ping', 600, { pingKind: 'diagnostic' }),
    ];
    const lightweightPings = [
      createActionLogEntry('lightweight-2', 'health.ping', 90, { pingKind: 'lightweight' }),
      createActionLogEntry('lightweight-1', 'health.ping', 100, { pingKind: 'lightweight' }),
    ];
    pair.left.dispatchMessage(
      createSidepanelStateSync(true, null, null, [
        ...diagnosticPings,
        ...lightweightPings,
        createActionLogEntry('failed-diagnostic', 'health.ping', 20, {
          pingKind: 'diagnostic',
          ok: false,
        }),
        createActionLogEntry('failed-lightweight', 'health.ping', 20, {
          pingKind: 'lightweight',
          ok: false,
        }),
        entries[3],
      ])
    );
    const separatedCards = [...document.querySelectorAll('#action-log .activity-card')];
    assert.equal(separatedCards.length, 5);
    assert.deepEqual(
      separatedCards.map((card) => card.querySelector('.activity-ping-kind')?.textContent),
      ['Diagnostic', undefined, 'Diagnostic', undefined, undefined]
    );
    assert.deepEqual(
      separatedCards.map((card) => card.querySelector('.activity-repeat-count')?.textContent),
      ['×2', '×2', undefined, undefined, undefined]
    );
    assert.equal(
      separatedCards[0].querySelector('.activity-tokens')?.textContent,
      '≈1,100 text tok'
    );
    assert.equal(separatedCards[1].querySelector('.activity-tokens')?.textContent, '≈190 text tok');
    window.dispatchEvent(new window.Event('beforeunload'));
  });
});

test('connection progress has a static reduced-motion state', async () => {
  const css = await readFile(extensionFile('ui/ui.css'), 'utf8');
  assert.match(
    css,
    /@media \(prefers-reduced-motion: no-preference\)\s*\{\s*\.native-signal\s*\{[^}]*animation:/u
  );
});

test('section headings use uppercase', async () => {
  const css = await readFile(extensionFile('ui/ui.css'), 'utf8');
  assert.match(css, /\.eyebrow\s*\{[^}]*text-transform:\s*uppercase/u);
});

test('sidepanel clears grouped and filtered activity and shows new events', async (t) => {
  const html = await readFile(SIDEPANEL_HTML_URL, 'utf8');
  const savedChrome = Reflect.get(globalThis, 'chrome') ?? MISSING;
  const savedSetInterval = globalThis.setInterval;
  const savedClearInterval = globalThis.clearInterval;
  t.after(() => {
    restoreGlobal('chrome', savedChrome);
    restoreGlobal('setInterval', savedSetInterval);
    restoreGlobal('clearInterval', savedClearInterval);
  });
  Reflect.set(globalThis, 'setInterval', (() => 0) as unknown as typeof setInterval);
  Reflect.set(globalThis, 'clearInterval', (() => {}) as typeof clearInterval);
  const pair = createMessagePortPair();
  Reflect.set(
    globalThis,
    'chrome',
    createChromeFake({ runtime: { connect: () => pair.left.port } })
  );
  const entries = [
    createActionLogEntry('ping-2', 'health.ping', 200),
    createActionLogEntry('ping-1', 'health.ping', 100),
    createActionLogEntry('query-1', 'dom.query', 50),
  ];
  const snapshot = createSidepanelStateSync(true, null, null, entries);
  const empty = createSidepanelStateSync(true);

  await withDocument(html, async ({ window }) => {
    Reflect.set(window, 'location', new URL('https://example.com/sidepanel.html'));
    await importFreshSidepanelScript();
    await flushMicrotasks();
    const clear = document.getElementById('activity-clear') as HTMLButtonElement;
    const log = document.getElementById('action-log') as HTMLElement;
    const summary = document.getElementById('activity-summary-tokens') as HTMLElement;
    const histogram = document.getElementById('activity-histogram') as HTMLElement;
    assert.equal(clear.disabled, true);
    assert.equal(clear.hidden, true);
    clear.click();
    pair.left.dispatchMessage(snapshot);
    assert.equal(clear.disabled, false);
    assert.equal(clear.hidden, false);
    assert.equal(log.querySelectorAll('.activity-card').length, 2);
    assert.equal(summary.textContent, '≈350 text tok');
    const count = document.getElementById('activity-count')!;
    assert.equal(count.hidden, false);
    assert.equal(count.textContent, '(3)', 'count calls before grouping repeated pings');
    assert.equal(document.querySelector<HTMLElement>('.filters')?.hidden, true);
    log.scrollTop = 100;
    clear.click();
    assert.deepEqual(pair.left.postedMessages.at(-1), {
      type: 'activity.clear',
      tabId: 41,
      throughId: 'ping-2',
    });
    pair.left.dispatchMessage(empty);
    assert.equal(log.querySelectorAll('.activity-card').length, 0);
    assert.equal(log.textContent, 'No history');
    assert.equal(count.hidden, true);
    assert.equal(log.scrollTop, 0);
    assert.equal(clear.disabled, true);
    assert.equal(clear.hidden, true);
    assert.equal(summary.hidden, true);
    assert.equal(histogram.hidden, true);
    pair.left.dispatchMessage(empty);
    assert.equal(log.textContent, 'No history');
    pair.left.dispatchMessage(
      createSidepanelStateSync(true, null, null, [
        // Even events with the same timestamp as cleared entries are new by ID.
        createActionLogEntry('ping-3', 'health.ping', 75, { at: entries[0].at }),
      ])
    );
    assert.equal(log.querySelectorAll('.activity-card').length, 1);
    assert.equal(log.querySelector('.activity-repeat-count'), null);
    assert.equal(summary.textContent, '≈75 text tok');
    assert.equal(histogram.hidden, false);
    assert.equal(clear.disabled, false);
    assert.equal(clear.hidden, false);
    clear.click();
    pair.left.dispatchMessage(empty);
    assert.equal(log.querySelectorAll('.activity-card').length, 0);
    window.dispatchEvent(new window.Event('beforeunload'));
  });
});

test('sidepanel UI renders activity summaries, histogram families, and repeat warnings', async (t) => {
  const sidepanelHtml = await readFile(SIDEPANEL_HTML_URL, 'utf8');
  const savedChrome = Object.prototype.hasOwnProperty.call(globalThis, 'chrome')
    ? globalThis.chrome
    : MISSING;
  const savedSetInterval = globalThis.setInterval;
  const savedClearInterval = globalThis.clearInterval;
  const savedDateNow = Date.now;
  t.after(() => {
    restoreGlobal('chrome', savedChrome);
    restoreGlobal('setInterval', savedSetInterval);
    restoreGlobal('clearInterval', savedClearInterval);
    Date.now = savedDateNow;
  });

  const baseTime = 1_800_000;
  Date.now = () => baseTime;
  const intervalCallbacks: Array<() => void> = [];
  const clearedIntervals: unknown[] = [];
  const portPair = createMessagePortPair();

  Reflect.set(globalThis, 'setInterval', ((callback: TimerHandler, delay?: number) => {
    assert.equal(delay, 5_000);
    intervalCallbacks.push(() => {
      if (typeof callback === 'function') callback();
    });
    return { id: `sidepanel-activity-${intervalCallbacks.length}` } as unknown as ReturnType<
      typeof setInterval
    >;
  }) as unknown as typeof setInterval);
  Reflect.set(globalThis, 'clearInterval', ((timer: unknown) => {
    clearedIntervals.push(timer);
  }) as typeof clearInterval);
  Reflect.set(
    globalThis,
    'chrome',
    createChromeFake({
      runtime: {
        connect(connectInfo: chrome.runtime.ConnectInfo) {
          assert.deepEqual(connectInfo, { name: 'ui-sidepanel' });
          return portPair.left.port as unknown as chrome.runtime.Port;
        },
      },
    })
  );

  await withDocument(sidepanelHtml, async ({ window }) => {
    Reflect.set(window, 'location', new URL('https://example.com/sidepanel.html'));
    Reflect.set(window, 'innerWidth', 900);
    Reflect.set(window, 'innerHeight', 700);
    await importFreshSidepanelScript();
    await flushMicrotasks();

    const summaryTokens = document.getElementById('activity-summary-tokens');
    const histogram = document.getElementById('activity-histogram');
    const bars = document.getElementById('activity-histogram-bars');
    const actionLog = document.getElementById('action-log');
    assert.ok(summaryTokens instanceof HTMLElement);
    assert.ok(histogram instanceof HTMLElement);
    assert.ok(bars instanceof HTMLElement);
    assert.ok(actionLog instanceof HTMLElement);

    portPair.left.dispatchMessage(
      createSidepanelStateSync(true, null, null, [createActionLogEntry('cheap', 'dom.query', 100)])
    );
    assert.equal(summaryTokens.textContent, '≈100 text tok');
    assert.equal(summaryTokens.dataset.costClass, 'cheap');

    portPair.left.dispatchMessage(
      createSidepanelStateSync(true, null, null, [
        createActionLogEntry('moderate', 'page.get_text', 500),
      ])
    );
    assert.equal(summaryTokens.dataset.costClass, 'cheap');

    portPair.left.dispatchMessage(
      createSidepanelStateSync(true, null, null, [
        createActionLogEntry('heavy', 'layout.get_box_model', 1_500),
      ])
    );
    assert.equal(summaryTokens.textContent, '≈1.5k text tok');
    assert.equal(summaryTokens.dataset.costClass, 'cheap');
    assert.equal(
      actionLog.querySelector<HTMLElement>('.activity-tokens')?.dataset.costClass,
      'cheap'
    );

    for (const [tokens, costClass] of [
      [1_076, 'cheap'],
      [4_999, 'cheap'],
      [5_000, 'moderate'],
      [5_001, 'moderate'],
      [9_999, 'moderate'],
      [10_000, 'extreme'],
      [10_001, 'extreme'],
    ] as const) {
      portPair.left.dispatchMessage(
        createSidepanelStateSync(true, null, null, [
          createActionLogEntry('single', 'page.get_text', tokens),
        ])
      );
      assert.equal(
        actionLog.querySelector<HTMLElement>('.activity-tokens')?.dataset.costClass,
        costClass,
        `single call tokens: ${tokens}`
      );

      portPair.left.dispatchMessage(
        createSidepanelStateSync(true, null, null, [
          createActionLogEntry('image', 'screenshot.capture_element', 1_000, {
            estimatedImageTokens: tokens - 1_000,
          }),
        ])
      );
      assert.equal(
        actionLog.querySelector<HTMLElement>('.activity-tokens')?.dataset.costClass,
        'cheap',
        `image tokens do not change the text cost class: ${tokens}`
      );

      portPair.left.dispatchMessage(
        createSidepanelStateSync(true, null, null, [
          createActionLogEntry('ping-2', 'health.ping', Math.ceil(tokens / 2)),
          createActionLogEntry('ping-1', 'health.ping', Math.floor(tokens / 2)),
        ])
      );
      assert.equal(actionLog.querySelector('.activity-repeat-count')?.textContent, '×2');
      assert.equal(
        actionLog.querySelector<HTMLElement>('.activity-tokens')?.dataset.costClass,
        costClass,
        `grouped call tokens: ${tokens}`
      );
    }

    for (const [totalTokens, costClass] of [
      [49_999, 'cheap'],
      [50_000, 'moderate'],
      [50_001, 'moderate'],
      [99_999, 'moderate'],
      [100_000, 'extreme'],
      [100_001, 'extreme'],
    ] as const) {
      portPair.left.dispatchMessage(
        createSidepanelStateSync(true, null, null, [
          createActionLogEntry('text', 'page.get_text', totalTokens),
          createActionLogEntry('image', 'screenshot.capture_element', 0, {
            estimatedImageTokens: 1_000,
          }),
        ])
      );
      assert.equal(summaryTokens.dataset.costClass, costClass, `total tokens: ${totalTokens}`);
    }

    const activityEntries = [
      createActionLogEntry('access-requested', 'access.requested', 0, {
        source: 'mcp',
        mcpEra: 'modern',
        summary: 'Window access requested; waiting for confirmation.',
      }),
      createActionLogEntry('legacy-mcp', 'dom.query', 0, {
        source: 'mcp',
        mcpEra: 'legacy',
        caller: { name: 'Claude Code', version: '2.1.0', source: 'mcp' },
      }),
      createActionLogEntry('access-confirmed', 'access.confirmed', 0, {
        source: '',
        summary: 'Window access request confirmed.',
      }),
      createActionLogEntry('sensitive-success', 'sensitive.read', 0, {
        severity: 'warning',
        summary: 'Sensitive local storage read succeeded.',
        sensitiveAccess: {
          source: 'local_storage',
          category: 'storage_value',
          keyLength: 13,
        },
      }),
      createActionLogEntry('sensitive-failure', 'sensitive.read', 0, {
        ok: false,
        severity: 'warning',
        summary: 'Sensitive session storage read failed: SENSITIVE_TARGET_NOT_FOUND.',
        sensitiveAccess: {
          source: 'session_storage',
          category: 'storage_value',
          keyLength: 7,
        },
      }),
      createActionLogEntry('repeat-extreme-1', 'dom.describe', 10, {
        costClass: 'heavy',
        summaryTokens: 0,
      }),
      createActionLogEntry('repeat-extreme-2', 'dom.describe', 10, {
        costClass: 'extreme',
        summaryTokens: 0,
      }),
      createActionLogEntry('repeat-extreme-3', 'dom.describe', 10, {
        costClass: 'extreme',
        summaryTokens: 0,
      }),
      createActionLogEntry('repeat-1', 'cdp.get_document', 1_200, { debuggerBacked: true }),
      createActionLogEntry('repeat-2', 'cdp.get_document', 1_100, { debuggerBacked: true }),
      createActionLogEntry('repeat-3', 'cdp.get_document', 1_050, { debuggerBacked: true }),
      createActionLogEntry('dom', 'dom.query', 800, {
        caller: { name: 'OpenCode', source: 'environment', signal: 'OPENCODE' },
      }),
      createActionLogEntry('page', 'page.get_text', 700),
      createActionLogEntry('layout', 'layout.get_box_model', 650),
      createActionLogEntry('style', 'styles.get_computed', 600),
      createActionLogEntry('input', 'input.click', 550),
      createActionLogEntry('navigation', 'navigation.navigate', 500),
      createActionLogEntry('viewport', 'viewport.scroll', 450),
      createActionLogEntry('patch', 'patch.apply_styles', 400),
      createActionLogEntry('screenshot', 'screenshot.capture_element', 350, {
        hasScreenshot: true,
        imageBytes: 2048,
      }),
      createActionLogEntry('hint', 'dom.get_html', 0, {
        continuationHint: 'Use maxLength to continue reading the HTML.',
        estimatedImageTokens: 20,
        imageBytes: 512,
        nodeCount: 3,
        overBudget: true,
      }),
      createActionLogEntry('medium-image', 'screenshot.capture_region', 0, {
        estimatedImageTokens: 40,
        imageBytes: 20 * 1024,
      }),
      createActionLogEntry('large-image', 'screenshot.capture_full_page', 0, {
        estimatedImageTokens: 40,
        imageBytes: 2 * 1024 * 1024,
      }),
      createActionLogEntry('no-token', 'dom.query', 0),
      createActionLogEntry('invalid-time', 'dom.query', 100, { at: Number.NaN }),
      createActionLogEntry('performance', 'performance.get_metrics', 300),
      createActionLogEntry('other', 'health.ping', 3_400, {
        summary: 'Connection check completed; window access is disabled.',
      }),
    ];
    portPair.left.dispatchMessage(createSidepanelStateSync(true, null, null, activityEntries));

    assert.equal(summaryTokens.textContent, '≈12k text · ≈100 image');
    assert.equal(summaryTokens.dataset.costClass, 'cheap');
    assert.equal(histogram.hidden, false);
    assert.equal(bars.childElementCount, 20);
    const segmentFamilies = new Set(
      [...bars.querySelectorAll('.activity-histogram-segment')].map(
        (segment) => (segment as HTMLElement).dataset.family
      )
    );
    assert.deepEqual(
      [...segmentFamilies].sort(),
      ['capture', 'dom', 'input', 'layout', 'other', 'page', 'patch', 'style'].sort()
    );
    assert.match(actionLog.textContent ?? '', /Repeat/);
    assert.match(actionLog.textContent ?? '', /Image/);
    assert.match(actionLog.textContent ?? '', /Debugger/);
    assert.match(actionLog.textContent ?? '', /Truncated/);
    assert.doesNotMatch(actionLog.textContent ?? '', /Sensitive access/);
    assert.match(actionLog.textContent ?? '', /Sensitive local storage read succeeded/);
    assert.equal(actionLog.querySelectorAll('.activity-summary-error').length >= 1, true);
    assert.doesNotMatch(actionLog.textContent ?? '', /private-token|secret-value/);
    assert.match(actionLog.textContent ?? '', /access\.requested/);
    const modernTag = actionLog.querySelector('.activity-version-tag[data-version="v2"]');
    assert.equal(
      modernTag?.getAttribute('title'),
      'Modern stateless MCP (protocol revision 2026-07-28)'
    );
    assert.equal(modernTag?.textContent, 'v2');
    assert.equal(
      modernTag?.parentElement?.querySelector('.activity-source-tag')?.textContent,
      'MCP'
    );
    const legacyTag = actionLog.querySelector('.activity-version-tag[data-version="v1"]');
    assert.equal(
      legacyTag?.getAttribute('title'),
      'Legacy MCP (protocol revision 2025-11-25 or earlier)'
    );
    assert.equal(legacyTag?.textContent, 'v1');
    assert.equal(
      legacyTag?.parentElement?.querySelector('.activity-source-tag')?.getAttribute('title'),
      'Claude Code\nVersion: 2.1.0\nDetected with MCP client'
    );
    const callerTag = [...actionLog.querySelectorAll('.activity-source-tag')].find(
      (tag) => tag.getAttribute('title') === 'OpenCode\nDetected via env var'
    );
    assert.equal(callerTag?.textContent, 'CLI');
    assert.equal(
      modernTag?.parentElement?.querySelector('.activity-source-tag')?.getAttribute('title'),
      null
    );
    assert.ok(
      [...actionLog.querySelectorAll('.inspect')].some((detail) =>
        detail.textContent?.includes('OpenCode')
      )
    );
    assert.match(
      actionLog.textContent ?? '',
      /Window access requested; waiting for confirmation\./
    );
    assert.match(actionLog.textContent ?? '', /access\.confirmed/);
    assert.match(actionLog.textContent ?? '', /Window access request confirmed\./);
    assert.match(actionLog.textContent ?? '', /Connection checked\. Access is off\./);
    assert.match(actionLog.textContent ?? '', /Use maxLength to continue reading the HTML\./);
    assert.match(actionLog.textContent ?? '', /3n/);
    assert.match(actionLog.textContent ?? '', /512 B img/);
    assert.match(actionLog.textContent ?? '', /20 KB img/);
    assert.match(actionLog.textContent ?? '', /2 MB img/);

    assert.equal(intervalCallbacks.length, 1);
    intervalCallbacks[0]();
    assert.equal(summaryTokens.dataset.costClass, 'cheap');

    portPair.left.dispatchMessage(
      createSidepanelStateSync(true, null, null, [
        createActionLogEntry('recent', 'dom.query', 100),
        createActionLogEntry('older', 'screenshot.capture_element', 150, {
          at: baseTime - 700_000,
          estimatedImageTokens: 500,
          approxTokens: 100_000,
          responseBytes: 400_000,
        }),
      ])
    );
    assert.equal(summaryTokens.textContent, '≈250 text · ≈500 image');
    assert.match(actionLog.textContent ?? '', /≈150 text · ≈500 image/);
    assert.match(actionLog.textContent ?? '', /400,000 bytes · ≈100,000 budget units/);
    assert.match(summaryTokens.title, /o200k_base/);
    assert.equal(bars.querySelectorAll('.activity-histogram-segment').length, 1);
    Date.now = () => baseTime + 700_000;
    intervalCallbacks[0]();
    assert.equal(histogram.hidden, true);
    assert.equal(summaryTokens.hidden, false);
    assert.equal(summaryTokens.textContent, '≈250 text · ≈500 image');
    portPair.left.dispatchMessage(
      createSidepanelStateSync(true, null, null, [
        createActionLogEntry('legacy', 'dom.query', 50_000, {
          estimatedTextTokens: undefined,
          debuggerBacked: true,
          nodeCount: 7,
        }),
        createActionLogEntry('private', 'page.evaluate', 0),
        createActionLogEntry('local', 'access.confirmed', 0, { source: '' }),
        createActionLogEntry('current', 'dom.query', 37),
      ])
    );
    assert.equal(summaryTokens.textContent, '≈37 text tok');
    assert.match(
      document.getElementById('activity-estimate-coverage')?.textContent ?? '',
      /1 of 2/
    );
    assert.match(actionLog.textContent ?? '', /Text estimate unavailable/);
    assert.match(actionLog.textContent ?? '', /7n · cdp/);
    assert.match(actionLog.textContent ?? '', /Excluded for privacy/);

    Date.now = () => Number.NaN;
    portPair.left.dispatchMessage(
      createSidepanelStateSync(true, null, null, [
        createActionLogEntry('empty-histogram', 'dom.query', 0, { at: Number.NaN }),
      ])
    );
    assert.equal(histogram.hidden, true);
    assert.equal(summaryTokens.hidden, true);

    window.dispatchEvent(new Event('beforeunload'));
    assert.equal(clearedIntervals.length, 1);
  });
});

test('sidepanel UI handles setup matrix actions, context menus, diagnostics, and toggles', async (t) => {
  const sidepanelHtml = await readFile(SIDEPANEL_HTML_URL, 'utf8');
  const savedChrome = Object.prototype.hasOwnProperty.call(globalThis, 'chrome')
    ? globalThis.chrome
    : MISSING;
  const savedSetInterval = globalThis.setInterval;
  const savedClearInterval = globalThis.clearInterval;
  const savedSetTimeout = globalThis.setTimeout;
  const savedClearTimeout = globalThis.clearTimeout;
  t.after(() => {
    restoreGlobal('chrome', savedChrome);
    restoreGlobal('setInterval', savedSetInterval);
    restoreGlobal('clearInterval', savedClearInterval);
    restoreGlobal('setTimeout', savedSetTimeout);
    restoreGlobal('clearTimeout', savedClearTimeout);
  });

  type SidepanelPostedMessage = { type: string; [key: string]: unknown };
  type SidepanelReceivedMessage =
    | SidepanelStateSync
    | { type: 'native.status'; connected: boolean; error?: string }
    | { type: 'toggle.error'; error: string };
  const portPairs = [
    createMessagePortPair<SidepanelPostedMessage, SidepanelReceivedMessage>(),
    createMessagePortPair<SidepanelPostedMessage, SidepanelReceivedMessage>(),
  ];
  let connectCalls = 0;
  const intervalCalls: Array<{ callback: () => void; delay: number | undefined; token: object }> =
    [];
  const timeoutCalls: Array<{ callback: () => void; delay: number | undefined; token: object }> =
    [];
  const clearedIntervals: unknown[] = [];
  const clearedTimeouts: unknown[] = [];
  const clipboardWrites: string[] = [];
  const firedTimeouts = new Set<object>();

  function runNextTimeout(delay: number): object {
    const timeoutCall = timeoutCalls.find(
      (call) =>
        call.delay === delay &&
        !clearedTimeouts.includes(call.token) &&
        !firedTimeouts.has(call.token)
    );
    assert.ok(timeoutCall, `expected pending timeout with delay ${delay}`);
    firedTimeouts.add(timeoutCall.token);
    timeoutCall.callback();
    return timeoutCall.token;
  }

  function createPointerEvent(type: string, clientX = 0, clientY = 0): Event {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Reflect.set(event, 'clientX', clientX);
    Reflect.set(event, 'clientY', clientY);
    return event;
  }

  function createKeyEvent(key: string): Event {
    const event = new Event('keydown', { bubbles: true, cancelable: true });
    Reflect.set(event, 'key', key);
    return event;
  }

  Reflect.set(globalThis, 'setInterval', ((callback: TimerHandler, delay?: number) => {
    const token = { id: `sidepanel-setup-interval-${intervalCalls.length}` };
    intervalCalls.push({
      callback: typeof callback === 'function' ? () => callback() : () => {},
      delay,
      token,
    });
    return token as unknown as ReturnType<typeof setInterval>;
  }) as unknown as typeof setInterval);
  Reflect.set(globalThis, 'clearInterval', ((timer: unknown) => {
    clearedIntervals.push(timer);
  }) as typeof clearInterval);
  Reflect.set(globalThis, 'setTimeout', ((callback: TimerHandler, delay?: number) => {
    const token = { id: `sidepanel-setup-timeout-${timeoutCalls.length}` };
    timeoutCalls.push({
      callback: typeof callback === 'function' ? () => callback() : () => {},
      delay,
      token,
    });
    return token as unknown as ReturnType<typeof setTimeout>;
  }) as unknown as typeof setTimeout);
  Reflect.set(globalThis, 'clearTimeout', ((timer: unknown) => {
    clearedTimeouts.push(timer);
  }) as typeof clearTimeout);
  Reflect.set(
    globalThis,
    'chrome',
    createChromeFake({
      runtime: {
        connect(connectInfo: chrome.runtime.ConnectInfo) {
          assert.deepEqual(connectInfo, { name: 'ui-sidepanel' });
          const portPair = portPairs[Math.min(connectCalls, portPairs.length - 1)];
          connectCalls += 1;
          return portPair.left.port as unknown as chrome.runtime.Port;
        },
      },
    })
  );

  await withDocument(sidepanelHtml, async ({ window }) => {
    Reflect.set(window, 'location', new URL('https://example.com/sidepanel.html'));
    Reflect.set(window, 'innerWidth', 320);
    Reflect.set(window, 'innerHeight', 620);
    Reflect.set(navigator, 'clipboard', {
      async writeText(text: string) {
        clipboardWrites.push(text);
      },
    });
    const exampleChip = document.createElement('code');
    exampleChip.className = 'setup-cmd example-cmd';
    exampleChip.textContent = 'Do not attach the global copy listener';
    document.body.append(exampleChip);

    await importFreshSidepanelScript();
    await flushMicrotasks();

    const button = document.getElementById('bridge-toggle') as HTMLButtonElement | null;
    const installationSection = document.getElementById(
      'installation-section'
    ) as HTMLDetailsElement | null;
    const examplesSection = document.getElementById(
      'examples-section'
    ) as HTMLDetailsElement | null;
    const setupStatusMatrix = document.getElementById('setup-status-matrix');
    const setupInstallCmd = document.getElementById('setup-install-cmd');
    const contextMenu = document.querySelector('.setup-context-menu');
    assert.ok(button, 'sidepanel toggle button should be present');
    assert.ok(installationSection, 'host setup details should be present');
    assert.ok(examplesSection, 'prompt examples details should be present');
    assert.ok(setupStatusMatrix instanceof HTMLElement);
    assert.ok(setupInstallCmd instanceof HTMLElement);
    assert.ok(contextMenu instanceof HTMLElement);

    portPairs[0].left.dispatchMessage(
      createSidepanelStateSync(false, null, null, [], { setupStatusPending: true })
    );
    assert.equal(document.getElementById('native-loading')?.hidden, false);
    assert.equal(document.getElementById('control-section')?.hidden, true);
    const unconfigured = createUnconfiguredSetupStatus();
    unconfigured.mcpClients.unshift({
      ...unconfigured.mcpClients[0],
      key: 'codex',
      label: 'Codex',
      detected: false,
    });
    portPairs[0].left.dispatchMessage(createSidepanelStateSync(false, unconfigured));
    const chooser = document.getElementById('agent-setup');
    assert.equal(chooser?.hidden, false);
    const targets = () =>
      [...document.querySelectorAll<HTMLButtonElement>('#setup-clients button')].map(
        (item) => item.dataset.target
      );
    assert.deepEqual(targets(), ['cursor']);
    const all = document.getElementById('setup-all-clients') as HTMLInputElement;
    all.checked = true;
    all.dispatchEvent(new window.Event('change'));
    assert.deepEqual(targets(), ['codex', 'cursor']);
    assert.equal(installationSection.hidden, true);
    assert.equal(examplesSection.hidden, true);
    assert.equal(
      intervalCalls.some((call) => call.delay === 15_000),
      true
    );
    assert.deepEqual(portPairs[0].left.postedMessages.at(-1), { type: 'setup.status.refresh' });

    document.getElementById('agent-back')?.click();
    assert.equal(chooser?.hidden, true);
    assert.equal(document.getElementById('native-setup')?.hidden, false);
    document.getElementById('setup-native-retry')?.click();
    assert.equal(chooser?.hidden, false);
    chooser?.querySelector<HTMLButtonElement>('[data-kind="skill"]')?.click();
    const install = document.querySelector<HTMLButtonElement>('#setup-clients button');
    assert.ok(install);
    install.click();
    assert.deepEqual(portPairs[0].left.postedMessages.at(-1), {
      type: 'setup.install',
      action: 'install',
      kind: 'skill',
      target: 'cursor',
    });
    const failed = createSidepanelStateSync(
      false,
      createUnconfiguredSetupStatus(),
      null,
      [createActionLogEntry('attempt', 'Host setup: Skills', 100)],
      { setupInstallError: 'Read-only directory' }
    );
    portPairs[0].left.dispatchMessage(failed);
    assert.equal(chooser?.hidden, false);
    assert.match(chooser?.textContent ?? '', /Read-only directory/);
    assert.equal(
      document.querySelector<HTMLButtonElement>('#setup-clients button')?.disabled,
      false
    );
    portPairs[0].left.dispatchMessage(createSidepanelStateSync(false, createRichSetupStatus()));
    assert.equal(chooser?.hidden, true);
    assert.equal(installationSection.hidden, true);
    assert.equal(button.dataset.enabled, 'false');
    assert.ok(
      !portPairs[0].left.postedMessages.some((message) => message.type === 'scope.set_enabled')
    );
    setupInstallCmd.click();
    await flushMicrotasks();
    assert.equal(clipboardWrites.at(-1), 'bbx install');
    assert.equal(setupInstallCmd.classList.contains('copied'), true);
    runNextTimeout(1500);
    assert.equal(setupInstallCmd.classList.contains('copied'), false);

    document.querySelector<HTMLButtonElement>('.views [data-view=agents]')!.click();
    assert.equal(installationSection.hidden, false);
    assert.equal(examplesSection.hidden, true);

    portPairs[0].left.dispatchMessage(createSidepanelStateSync(false, createRichSetupStatus()));
    const connectPrompt = document.getElementById('setup-connect-prompt');
    const connectPromptStatus = document.getElementById('setup-connect-prompt-status');
    assert.ok(connectPrompt instanceof HTMLButtonElement);
    assert.ok(connectPromptStatus instanceof HTMLElement);
    const promptParagraph = connectPrompt.closest('.setup-status-guidance');
    assert.ok(promptParagraph?.closest('#installation-section'));
    assert.match(promptParagraph?.textContent ?? '', /^\s*Agent not listed\?\s+Copy setup prompt/);
    assert.match(
      installationSection.querySelector('.setup-status-guidance')?.textContent ?? '',
      /Details ↗\s*$/
    );
    assert.equal(promptParagraph?.tagName, 'FOOTER');
    assert.equal(promptParagraph?.previousElementSibling, setupStatusMatrix);
    // Both labels stay mounted, so the copied state keeps the link width.
    const idleLabel = connectPrompt.querySelector('.setup-copy-link-idle');
    const doneLabel = connectPrompt.querySelector('.setup-copy-link-done');
    assert.equal(idleLabel?.textContent, 'Copy setup prompt');
    assert.equal(doneLabel?.getAttribute('aria-hidden'), 'true');
    connectPrompt.click();
    await flushMicrotasks();
    assert.match(clipboardWrites.at(-1) ?? '', /^Connect yourself to Browser Bridge \(bbx\)\./);
    assert.equal(connectPrompt.dataset.copied, 'true');
    assert.equal(doneLabel?.textContent, 'Copied ✓');
    assert.equal(idleLabel?.textContent, 'Copy setup prompt');
    assert.equal(connectPromptStatus.textContent, 'Copied ✓');
    runNextTimeout(1500);
    assert.equal(connectPrompt.dataset.copied, 'false');
    assert.equal(connectPromptStatus.textContent, '');
    assert.match(setupStatusMatrix.textContent ?? '', /Devin Desktop/);
    assert.doesNotMatch(setupStatusMatrix.textContent ?? '', /\(beta\)/);
    assert.match(setupStatusMatrix.textContent ?? '', /Custom/);
    assert.equal(
      setupStatusMatrix.querySelector('button[data-kind="skill"][data-target="cursor"]')
        ?.textContent,
      'Retry'
    );

    const cursorMcpInstall = setupStatusMatrix.querySelector(
      'button[data-kind="mcp"][data-target="cursor"]'
    );
    assert.ok(cursorMcpInstall instanceof HTMLButtonElement);
    cursorMcpInstall.click();
    assert.deepEqual(portPairs[0].left.postedMessages.at(-1), {
      type: 'setup.install',
      action: 'install',
      kind: 'mcp',
      target: 'cursor',
    });
    assert.equal(cursorMcpInstall.disabled, true);

    const claudeMcpBadge = setupStatusMatrix.querySelector(
      '[data-context-kind="mcp"][data-context-target="claude"]'
    );
    assert.ok(claudeMcpBadge instanceof HTMLElement);
    Reflect.set(contextMenu, 'getBoundingClientRect', () => ({ width: 160, height: 110 }));
    claudeMcpBadge.dispatchEvent(createPointerEvent('contextmenu', 240, 180));
    assert.equal(contextMenu.hidden, false);
    assert.equal(contextMenu.style.left, '80px');
    assert.equal(contextMenu.style.top, '180px');
    assert.deepEqual(
      getSetupContextMenuButtons(contextMenu).map((menuButton) => menuButton.textContent),
      ['Copy MCP config path', 'Re-install MCP', 'Uninstall MCP']
    );

    getSetupContextMenuButtons(contextMenu)[0].click();
    await flushMicrotasks();
    assert.equal(clipboardWrites.at(-1), '/configs/claude.json');
    assert.equal(contextMenu.hidden, true);

    claudeMcpBadge.dispatchEvent(createPointerEvent('contextmenu', 260, 580));
    assert.equal(contextMenu.style.left, '100px');
    assert.equal(contextMenu.style.top, '470px');
    getSetupContextMenuButtons(contextMenu)[1].click();
    assert.deepEqual(portPairs[0].left.postedMessages.at(-1), {
      type: 'setup.install',
      action: 'install',
      kind: 'mcp',
      target: 'claude',
    });

    claudeMcpBadge.dispatchEvent(createPointerEvent('contextmenu', 20, 20));
    assert.equal(contextMenu.style.left, '20px');
    assert.equal(contextMenu.style.top, '20px');
    getSetupContextMenuButtons(contextMenu)[2].click();
    assert.deepEqual(portPairs[0].left.postedMessages.at(-1), {
      type: 'setup.install',
      action: 'uninstall',
      kind: 'mcp',
      target: 'claude',
    });

    const opencodeSkillBadge = setupStatusMatrix.querySelector(
      '[data-context-kind="skill"][data-context-target="opencode"]'
    );
    assert.ok(opencodeSkillBadge instanceof HTMLElement);
    opencodeSkillBadge.dispatchEvent(createPointerEvent('contextmenu', 20, 20));
    assert.deepEqual(
      getSetupContextMenuButtons(contextMenu).map((menuButton) => menuButton.textContent),
      ['Copy CLI skill folder path']
    );
    document.dispatchEvent(createPointerEvent('click'));
    assert.equal(contextMenu.hidden, true);

    opencodeSkillBadge.dispatchEvent(createPointerEvent('contextmenu', 20, 20));
    document.dispatchEvent(createKeyEvent('Escape'));
    assert.equal(contextMenu.hidden, true);

    const postCountBeforeToggle = portPairs[0].left.postedMessages.length;
    button.click();
    assert.equal(button.dataset.pending, 'true');
    assert.equal(button.textContent, 'Enabling…');
    assert.deepEqual(portPairs[0].left.postedMessages.at(-1), {
      type: 'scope.set_enabled',
      tabId: 41,
      enabled: true,
    });
    button.click();
    assert.equal(portPairs[0].left.postedMessages.length, postCountBeforeToggle + 1);

    portPairs[0].left.dispatchMessage(createSidepanelStateSync(true, createRichSetupStatus()));
    assert.equal(button.dataset.pending, 'false');
    assert.equal(button.textContent, 'Disable window access');

    button.click();
    portPairs[0].left.dispatchMessage({
      type: 'toggle.error',
      error: 'CONTENT_SCRIPT_UNAVAILABLE: TAB_MISMATCH',
    });
    assert.equal(button.dataset.pending, 'false');
    assert.match(document.body.textContent ?? '', /This tab is no longer available/);
    runNextTimeout(6_000);

    Reflect.set(chrome.runtime, 'id', 'jjjkmmcdkpcgamlopogicbnnhdgebhie');
    portPairs[0].left.dispatchMessage({
      type: 'native.status',
      connected: false,
      error: 'daemon crashed',
    });
    assert.equal(setupInstallCmd.textContent, 'bbx install');
    assert.equal(setupInstallCmd.querySelector('.code-command')?.textContent, 'bbx');
    assert.equal(
      setupInstallCmd.hidden,
      false,
      'manual registration stays available for the Web Store extension'
    );
    runNextTimeout(12_000);
    runNextTimeout(10_000);
    const diagnostic = document.getElementById('native-diagnostic');
    assert.ok(diagnostic instanceof HTMLElement);
    assert.match(diagnostic.textContent ?? '', /daemon crashed/);

    portPairs[0].left.dispatchMessage({
      type: 'native.status',
      connected: false,
      error: 'Native host has exited.',
    });
    runNextTimeout(10_000);
    const hostExitDiagnostic = document.getElementById('native-diagnostic');
    assert.ok(hostExitDiagnostic instanceof HTMLElement);
    assert.equal(
      hostExitDiagnostic.textContent,
      'The native host exited or failed to start. Possible causes include launcher failures, permissions, or browser confinement. Browser error: Native host has exited.'
    );
    assert.doesNotMatch(hostExitDiagnostic.textContent ?? '', /bbx-daemon/);
    portPairs[0].left.dispatchMessage({ type: 'native.status', connected: true });
    assert.equal(document.getElementById('native-diagnostic'), null);
    assert.equal(clearedTimeouts.length > 0, true);

    portPairs[0].left.dispatchDisconnect();
    runNextTimeout(500);
    await flushMicrotasks();
    assert.equal(connectCalls, 2);
    assert.deepEqual(portPairs[1].left.postedMessages, [
      { type: 'state.request', scopeWindowId: 1 },
    ]);

    window.dispatchEvent(new Event('beforeunload'));
    assert.equal(clearedIntervals.length >= 2, true);
  });
});
