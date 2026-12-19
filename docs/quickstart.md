# Quickstart

Browser Bridge lets your coding agent inspect and patch the real Chrome or Chromium-based browser tab you already have open - DOM, styles, console, network, and more - without screenshots or raw HTML dumps.

Already using v1? Follow the [v1 to v2 migration guide](./migration-v1-to-v2.md) before updating your runtime and agent configuration.

> **Requires:** A supported Chromium-based browser such as Chrome, Edge, or Brave, and Browser Bridge on your computer. Install through npm with Node.js 20 or later, or use a standalone binary without Node.js. Remote-only agents need an explicitly configured remote connection.
>
> **Privacy:** The extension and native host communicate on the browser machine, and local clients are the default. Explicitly configured authenticated remote destinations can carry results over your own tunnel or network route. Your chosen agent or IDE may also forward tool results under its own policy. See [`PRIVACY.md`](../PRIVACY.md).

## 1. Install the extension

Install [Browser Bridge from the Chrome Web Store](https://chromewebstore.google.com/detail/browser-bridge/jjjkmmcdkpcgamlopogicbnnhdgebhie).

## 2. Install Browser Bridge

With npm, using Node.js 20 or later:

```bash
npm install -g @browserbridge/bbx
```

The npm package is a bootstrap and launcher with zero runtime npm dependencies. It downloads the latest stable Go executable for your platform from GitHub Releases, verifies its release SHA-256 checksum, then registers the native messaging host for a global install. The npm version does not constrain the binary version. Set `BBX_VERSION` during installation to your extension's release line, such as `2.0`, to select its newest stable patch, or to an exact native version. Supported platforms are macOS arm64/x64, Linux arm64/x64, and Windows x64.

MCP setup records the absolute path to the Go binary. Neither MCP startup nor native messaging invokes npm, npx, Node, or package-manager shims.

Alternatively, [download a standalone binary](https://github.com/koltyakov/browser-bridge/releases/latest) and follow the [manual installation steps](./native-cli.md#install-without-nodejs). This path does not require Node.js or npm.

A local dependency install downloads the executable without registering a browser. If npm install scripts were skipped, the first `bbx` command downloads it; run `bbx install` to register the native host. Source checkouts skip this bootstrap during development. See the [native CLI guide](./native-cli.md).

Update an npm-managed installation with:

```bash
npm install -g @browserbridge/bbx@latest
```

The npm package selects a native release independently of its own version. Set `BBX_VERSION` during installation to select a release line or exact native version. Binaries with the GitHub updater automatically install the latest stable patch in the newest installed extension's `major.minor` line, on extension reconnect and periodic checks. Exact version pins opt out. Older unconfigured binaries need a [one-time native upgrade](./native-cli.md#one-time-upgrade-for-unconfigured-installations); updating the extension alone cannot enable their updater.

If the extension does not connect itself during setup, run:

```bash
bbx install
```

`bbx install` detects Browser Bridge across profiles in supported browsers and
refreshes existing native registrations. If nothing is detected, it falls back
to Chromium on Linux or Chrome on macOS/Windows. To register only one browser,
pass `--browser`:

```bash
bbx install --browser chrome    # Google Chrome
bbx install --browser chrome-beta    # Chrome Beta
bbx install --browser chrome-dev     # Chrome Dev
bbx install --browser chrome-canary  # Chrome Canary
bbx install --browser chrome-for-testing  # Chrome for Testing
bbx install --browser edge      # Microsoft Edge
bbx install --browser brave     # Brave
bbx install --browser chromium  # Chromium
bbx install --browser arc       # Arc
bbx install --browser vivaldi   # Vivaldi
bbx install --browser opera     # Opera
bbx install                    # Detect browsers with Browser Bridge installed
bbx install --all               # All supported browsers, regardless of detection
```

On Windows, fresh installs keep separate browser manifests under
`%LOCALAPPDATA%\Browser Bridge\NativeMessagingHosts\<browser>\`, or under
`BROWSER_BRIDGE_HOME` when set. Existing registered paths and legacy
browser-directory manifests remain supported, including Node 1.15 installations.
Reinstalling without an explicit extension ID preserves custom allowlists.
Diagnostics and uninstall support both layouts.

Chrome Stable, Beta, Dev, and Canary share Chrome's native-host registry key on
Windows. Brave, Chromium, Arc, Chrome for Testing, Vivaldi, and Opera use the
Chromium key, which they query before falling back to Chrome's key.
BBX reuses the registered manifest, preserves other registered browsers'
extension origins, and removes the host only after its last registered consumer
is uninstalled. Opera profile discovery uses roaming application data.

On macOS and Linux, Chrome channels have separate user-data directories.
Installing only for stable Chrome does not register Canary or Beta on these
platforms. Automatic detection includes each channel.

If you launch a browser with a custom `--user-data-dir`, register that same
directory explicitly:

```bash
bbx install --browser chrome-canary --user-data-dir "/absolute/path/to/browser-data"
```

Use the user-data root, not its `Default` or `Profile 1` subdirectory. This option
requires one explicit `--browser`. Windows keeps using the shared registry.
Browsers with fixed native-host locations, including Brave and macOS Opera,
keep their normal host lookup even when their browser profile is elsewhere.
Add `--uninstall` with the same options to remove that registration.

On macOS, [Brave uses Chrome's native-host lookup directory](https://github.com/brave/brave-core/blob/master/app/brave_main_delegate.cc),
`~/Library/Application Support/Google/Chrome/NativeMessagingHosts`, independently
of its own browser profile directory. `bbx install --browser brave` migrates a
legacy Brave-only registration there. Chrome and Brave share one manifest, so
scoped installs preserve existing origins and record both registered consumers.
Opera also uses this shared macOS directory. Uninstalling one consumer preserves
the host until the last registered consumer is removed.
An existing shared host pointing to a different installation is not redirected by
a Brave install. Use the same bridge home for both browsers.

Reinstalling through npm or the standalone installer refreshes registrations.
Use `bbx install --browser brave` to repair native-host discovery.

On Ubuntu, the default Chromium package is usually a strict snap, and Flatpak
Chromium is similarly sandboxed. If Chromium still reports the extension as
disconnected after install, use a non-sandboxed Chromium-based browser such as
Google Chrome, Brave, or Edge and install the manifest for that browser.

## 3. Connect your agent

There are two integration paths. Pick the one that matches how your agent works:

Supported clients: Claude Code and the Claude desktop app's chat and Cowork modes (`claude`; MCP only for the desktop app, added once it has created its `claude_desktop_config.json` folder), Codex (OpenAI) (`codex`), OpenCode (`opencode`), Cursor / Grok Build desktop app and TUI (`cursor`), GitHub Copilot (`copilot`), Antigravity (`antigravity`), Gemini CLI (`gemini`), Muse Code (`muse`), Devin Desktop, formerly Windsurf (`windsurf`), Cline (`cline`), Zed (`zed`), Amp (`amp`), Factory Droid (`droid`), Pi (`pi`), Kilo Code (`kilo`), Qwen Code (`qwen`), Goose (`goose`), OpenHands (`openhands`), and generic `.agents` MCP/skill layouts (`agents`).

Cline, Goose, OpenHands, and Muse MCP configuration is user-scope only; their CLI skills support projects too. Zed support configures the native agent, not every ACP agent it can host. Gemini CLI is a separate target from Antigravity. The Grok Build desktop app is the renamed Cursor app, and the Grok Build TUI loads Cursor's MCP config, so both use the `cursor` target. `grok` is still accepted as a target name and resolves to `cursor`. See [manual setup](./manual-setup.md#3-managed-setup-for-supported-clients) for paths, overrides, and shared-skill behavior.

Devin Desktop retains the `windsurf` setup target and existing configuration paths for compatibility:

```bash
bbx install-mcp windsurf
bbx install-skill windsurf
```

Once the extension connects to BBX, choose **MCP** or **CLI skill** under **Connect your agent**. Select **Show all supported agents** if yours was not detected. If you configured your agent manually, select **My agent is already connected**.

To manage connections later, open **Agents** in the side panel. If your agent is missing, click **Copy setup prompt** below the table and paste it into the agent. It connects over MCP or installs the CLI skill if it cannot use MCP.

With compatible updates enabled, the daemon refreshes outdated BBX-managed user skills at startup. If an update fails, check for local edits and select **Retry** in the CLI column.

You can also run `bbx install-mcp` or `bbx install-skill` in a terminal. With no target argument, the CLI prompts in interactive shells. In non-interactive shells it prefers already configured or detected clients before falling back to all supported clients.

> **Recommendation:** MCP and the CLI skill are not meant to be installed together by default. If your agent supports both, start with MCP. The bridge protocol and browser data are the same either way; the difference is integration style. MCP fits agent tool systems better because it is structured, validated, and does not depend on shell access. Choose the CLI skill when you specifically want direct `bbx` control for shell-driven workflows such as setup, debugging, scripting, or raw protocol calls. If CLI mode is unreliable because the agent runs in a sandboxed shell, such as GitHub Copilot, use MCP instead.

**MCP** - the default path for agents with native MCP tool support. Prefer this when your agent can use either mode. It gives the agent structured tools and server instructions without relying on shell execution, and it is the best fallback when CLI mode is blocked by sandboxing. Write the config directly into each client's settings file:

```bash
bbx install-mcp                  # prompt/select detected clients
bbx install-mcp all              # all supported clients
bbx install-mcp codex            # Pick a supported target listed above
bbx install-mcp pi,kilo,qwen,goose,openhands,muse
bbx install-mcp copilot --local  # scope to current project instead of global
```

Configs are written globally by default. For GitHub Copilot, that means `~/.copilot/mcp-config.json`; project installs still use `.vscode/mcp.json`. Browser Bridge also writes the older VS Code `User/mcp.json` locations as compatibility fallbacks.

All MCP clients receive Browser Bridge tools and startup instructions. Modern clients that support Skills over MCP can also discover `skill://browser-bridge/SKILL.md` and load its references on demand, without installing a skill or connecting to Chrome. The `browser_skill` tool returns runtime limits and method metadata separately.

Permission prompts are client-owned and MCP instructions cannot grant permissions by themselves. In permission-ask hosts, Browser Bridge tells the agent to use the generic `browser_call` MCP tool by default so the user can approve one BBX tool instead of separate `browser_status`, `browser_page`, `browser_dom`, `browser_input`, and patch tools. See [Agent permissions](./agent-permissions.md) for wildcard/server-wide allow rules by client.

The same stdio command supports both MCP protocol eras. Legacy clients start with six common tools and can load a specialized typed tool through `browser_toolset`. Modern stateless clients receive a fixed six-tool surface with `browser_skill` in place of `browser_toolset`, because modern tool lists cannot change as a side effect of another request. `browser_call` reaches every bridge method in both eras, and method `protocol.describe` loads method or group parameters without adding another tool schema. See [MCP vs CLI](./mcp-vs-cli.md#tool-discovery-by-protocol-era) for details.

**Skill + CLI** - for agents that can reliably run shell commands and where direct `bbx` control is the better fit than MCP tools. Use this path for shell-driven agent flows, setup and doctor flows, scripting, logs, or raw protocol access. Install the Browser Bridge skill so your agent knows how to drive `bbx`:

```bash
bbx install-skill                  # prompt/select detected clients
bbx install-skill all              # all supported clients
bbx install-skill codex            # Pick a supported target listed above
bbx install-skill pi,kilo,qwen,goose,openhands,muse --local
bbx install-skill agents --project .
```

Use `bbx install-skill` for shell-driven workflows or clients that load skills from disk.

Activity keeps the same CLI/MCP tags. Hover a tag to see the calling client and version when known. MCP uses the client's reported identity; CLI calls recognize active OpenCode, Claude Code, Codex, Cursor, and Gemini CLI environment markers. If markers are missing or conflicting, set `BBX_AGENT=opencode` or another client name in the calling process's environment. This is display-only attribution, not authentication. Marker values and model identities are not collected.

Shortcut commands cover the common cases. Advanced protocol fields stay available through `bbx call <method> '{...}'` when you need the full bridge surface, and exact bridge methods can also be invoked directly for the raw path, for example `bbx page.get_state`.

If Browser Bridge does not appear immediately after `bbx install-mcp` or `bbx install-skill`, restart the agent so it reloads MCP config or skill definitions.

> The paths are independent. MCP clients use MCP tools; CLI skill clients use `bbx`. You do not need both. For normal agent use, start with MCP if it is available; choose the CLI skill when shell-native control is the point.

## 4. Enable a window

1. Open the page you want your agent to inspect.
2. Click the Browser Bridge toolbar icon or open the side panel.
3. If needed, finish MCP or CLI skill setup from **Connect your agent**.
4. Click **Enable window access**. Access stays on across requests until you disable it, close the window, or restart your browser.

Your agent can now inspect and patch the active tab in that enabled window, or other tabs in the same window when explicitly targeted.

The side panel shows an **N other windows** counter (**N other** in a narrow panel) beside the window access heading when access is also enabled elsewhere. Open it to see the browser, session profile label, and window details. It includes other browsers and profiles connected to the same local daemon, not separate daemons or machines. Each browser profile allows one enabled window at a time.

Click an entry to focus its existing browser window, restoring it if minimized. This does not launch a browser or rebind an agent's working tab. **Disable other windows** at the bottom of the dropdown revokes access in all other listed windows, including other browsers and profiles. The side panel's current window stays unchanged. The dropdown reports failures instead of claiming that every window was disabled.

Agents do not need to disable other windows to choose a target. In MCP, `tabs.list` discovers tabs across enabled profiles. Reuse the selected tab's `extensionId` and `tabId` on each call, plus `destinationId` when remote. `health.ping` also lists connection IDs in `connectedExtensions`; its access status describes only the profile that answered. CLI users can target a connection with `bbx call --extension <connectionId> --tab <tabId> page.get_state '{}'`. Calls matching multiple profiles fail before touching any page. Rediscover connection IDs after a reconnect.

Restart the daemon and reload the extension in each browser after updating. Older connected extensions still count when enabled, but their window details or focus and disable controls may be unavailable.

Tabs with agent activity are marked with **BBX** tab groups. A group is blue, and turns orange
while it holds the window's active tab. Adjacent active tabs share a group;
separated tabs use separate groups to preserve tab order. Pinned tabs and existing groups are
left alone. Browser Bridge removes its groups after 15 idle minutes or when access is disabled.

With **Close BBX tabs when done** on (the default), agents close the scratch tabs they opened as
soon as they finish with them. Whatever the setting, a tab an agent opened on its own and left
behind closes after 15 minutes without agent requests; active, pinned, and busy tabs stay open.
A tab you ask an agent to open stays until you close it, and tabs you opened are never closed.

Agents work in background tabs. They bring a tab to the front only when you ask or when a page
needs it, such as an app that ignores input while hidden, and then switch back to the tab you
were on. If you switch tabs yourself, they leave your choice alone. **Allow switching active
tabs** is on by default. Turn it off to stop agents from bringing tabs you opened to the front;
they can still switch to tabs they opened themselves, and back to the tab you were on if you
haven't changed tabs since.

## 5. Use it

**MCP mode** - tools are auto-discovered by the client. Just ask naturally:

You can refer to it as `BB MCP` or `Browser Bridge MCP`; both should work.

> _"Why is the sidebar layout broken on this page?"_
> _"Use BBX MCP to inspect why the sidebar layout is broken."_
> _"Check the CSS on the hero section and fix the spacing."_
> _"Does my latest change actually render correctly in the browser?"_

**Skill + CLI mode** - reference the skill explicitly so the agent knows to use `bbx`:

> _"Use the browser-bridge skill to check why the sidebar layout is broken."_
> _"Using browser-bridge skill, verify the hero section spacing and fix it."_

For GitHub Copilot, invoke the skill by name, for example `/browser-bridge`.
`bbx` is the Browser Bridge CLI command, not a guaranteed Copilot skill alias.

In both cases the agent reads live DOM, styles, console, and network state from your real tab. Targeted input actions report how the target was resolved and whether DOM or optional native CDP dispatch was used; `cdp_press_key` and `scroll_into_view` use separate response contracts. The agent should still verify the application outcome with a wait or structured read. Patches keep rollback history in the current document, and Browser Bridge attempts best-effort rollback when access is disabled or switched while the document remains available. When visual confirmation is still needed after structured reads, prefer a partial element screenshot or a tight region crop instead of a larger page capture before writing the fix back to source.

For open-ended inspection in MCP mode, start with `browser_investigate`. It is read-only and intended to be delegated to a smaller, lower-cost subagent when the client supports delegation. For explicit parallel MCP reads use `browser_batch`; `batch` is not a valid method for `browser_call`. The CLI-skill equivalent is to start with `bbx batch` or `bbx call` using `page.get_state`, `dom.query`, and `page.get_text` before escalating to screenshots.

## 6. Need more detail?

Use the focused guides instead of stretching quickstart into a manual:

## Remote VM / private network

Remote browser access is opt-in. Enable loopback proxy mode on the machine that has Chrome and the Browser Bridge extension:

```bash
bbx proxy enable --port 9223
```

The command prints a token and an SSH local-forward command. On your dev machine, open the tunnel, save the token in a private file, and register the tunnel endpoint:

```bash
ssh -N -L 9223:127.0.0.1:9223 user@browser-machine
# In another shell:
bbx remote add remote-bbx 127.0.0.1:9223 --token-file <token-file>
```

Port `9223` is used by default when omitted. The SSH tunnel is recommended because Browser Bridge
raw TCP is unencrypted. Direct non-loopback binding is available only with an explicit
`--unsafe-plaintext` acknowledgement; see the remote proxy guide.

Your local MCP server still talks to the local browser by default. Discovery tools such as `browser_status` and `browser_tabs` list local and remote destinations; pass `destinationId`, for example `vm-private`, to route a specific MCP call to the remote browser. On the CLI, add `--remote <name>` to any bridge command (or set `BBX_REMOTE=<name>` for the whole session).

See the [Remote proxy guide](./remote-proxy.md) for the full flow, security notes, and troubleshooting.

- [Documentation index](./index.md)
- [Manual setup](./manual-setup.md) for custom agents, exact config locations, and project-local installs
- [Usage scenarios](./usage-scenarios.md) for concrete debugging and patching workflows
- [CLI guide](./cli-guide.md) for command-oriented usage
- [MCP vs CLI](./mcp-vs-cli.md) if you are deciding between integration paths
- [Troubleshooting](./troubleshooting.md) when setup or access fails
