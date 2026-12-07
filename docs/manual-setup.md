# Manual Setup

Use this guide when the side panel setup flow is not enough, when you want
project-local config instead of global config, or when you are wiring Browser
Bridge into a custom agent.

## Prerequisites

- Google Chrome or a supported Chromium-based browser on the same machine as the agent
- Node.js 20 or newer
- The Browser Bridge extension installed in Chrome or the target Chromium-based browser

## 1. Install the CLI and native host

```bash
npm install -g @browserbridge/bbx
bbx install
```

`bbx install` writes the native messaging manifest so the extension can talk to
the local host. Use `bbx install <extension-id>` only for unpacked or custom
extension builds.

By default, `bbx install` detects the extension across profiles in supported
browsers and refreshes existing native registrations. If nothing is detected,
it falls back to Chromium on Linux or Chrome on macOS/Windows.
To register only one supported browser, pass `--browser`:

```bash
bbx install --browser chrome    # Google Chrome
bbx install --browser chrome-beta    # Chrome Beta
bbx install --browser chrome-dev     # Chrome Dev
bbx install --browser chrome-canary  # Chrome Canary
bbx install --browser chrome-for-testing  # Chrome for Testing
bbx install --browser edge      # Microsoft Edge
bbx install --browser brave     # Brave
bbx install --browser chromium  # Chromium
bbx install --browser vivaldi   # Vivaldi
bbx install --browser opera     # Opera
bbx install --browser arc       # Arc
bbx install --all               # All supported browsers
```

On Linux, Browser Bridge writes a user-specific native messaging manifest under
the selected browser's profile config directory, such as
`~/.config/chromium/NativeMessagingHosts` for Chromium or
`~/.config/google-chrome/NativeMessagingHosts` for Google Chrome. It also honors
`CHROME_CONFIG_HOME` and `XDG_CONFIG_HOME`, and uses the snap Chromium profile
path when that profile exists.

Ubuntu's default Chromium package is usually a strict snap, and Flatpak Chromium
is similarly sandboxed. Those builds can use different native messaging manifest
paths and may still be unable to launch Browser Bridge's Go native host
because the host lives outside the browser sandbox. If `bbx status` shows
`Daemon: ok. Extension: disconnected` after installing for Chromium, use Google
Chrome, Brave, or Edge from a non-sandboxed package and run the matching
`bbx install --browser <browser>` command.

## 2. Verify the local bridge first

Run these before involving an agent:

```bash
bbx doctor
bbx status
```

Then open Chrome, enable Browser Bridge for the current window, and verify tab
routing:

```bash
bbx tabs
bbx call page.get_state
```

If these commands do not work locally, the agent setup will not work either.

Run `bbx doctor` first because it consolidates local manifest/launcher,
transport/authentication, daemon, extension/profile, enabled-window routing,
protocol, debugger/capture, setup, and redacted recent-event diagnostics.
`bbx status` is the smaller follow-up health view. Doctor intentionally does not
probe configured remotes and reports their credentials as unverified; use
`bbx remote test <name>` separately when needed.

## 3. Managed setup for supported clients

Supported managed targets are kept in this order across the project:
`claude`, `codex`, `opencode`, `cursor`, `copilot`, `antigravity`,
`gemini`, `muse`, `windsurf`, `cline`, `zed`, `amp`, `droid`, `pi`, `kilo`,
`qwen`, `goose`, `openhands`, `agents`.

The `windsurf` target is Devin Desktop, formerly Windsurf. Its target key and existing configuration paths remain supported for compatibility.

The `cursor` target, shown as Cursor / Grok Build, covers Cursor and both Grok Build surfaces:

- The Grok Build desktop app (Agents Window) is the renamed Cursor app and reads `~/.cursor/mcp.json` and `~/.cursor/skills`.
- The Grok Build terminal UI (`grok`) loads Cursor's `.cursor/mcp.json` below its own `config.toml`, so the Cursor MCP entry reaches it. xAI documents this for `~/.cursor/mcp.json`; check `grok inspect` before relying on a project-scope entry. It does not read `.cursor/skills`; use MCP with the TUI, or install the CLI skill for a target whose folder it reads, such as `claude` or `agents` (user scope).

`grok` was a separate target before. It is still accepted by `bbx install-mcp`, `bbx install-skill`, and `BBX_AGENT`, and resolves to `cursor`. BBX no longer writes `~/.grok/config.toml` or `~/.grok/skills`; entries an earlier version wrote there are left in place, and the TUI prefers its own `config.toml` entry over Cursor's. Remove `[mcp_servers.browser-bridge]` from `~/.grok/config.toml` and `~/.grok/skills/browser-bridge` manually if you no longer want them. Detection recognizes `Cursor.app`, `Grok Build.app`, the `cursor` and `grok-build` launchers, the official `@xai-official/grok` package, and the native `~/.grok/bin/grok` install.

### MCP setup

Use MCP when your agent supports it:

```bash
bbx install-mcp
bbx install-mcp codex
bbx install-mcp copilot --local
bbx install-mcp gemini,cline,zed,amp,droid
bbx install-mcp pi,kilo,qwen,goose,openhands,muse
```

Managed MCP config paths:

- `codex`: `~/.codex/config.toml` or `./.codex/config.toml`
- `claude`: `~/.claude.json` or `./.mcp.json`
- `opencode`: `~/.config/opencode/opencode.json` or `./opencode.json`
- `copilot`: `~/.copilot/mcp-config.json` or `./.vscode/mcp.json`
- `cursor`: `~/.cursor/mcp.json` or `./.cursor/mcp.json`
- `windsurf`: `~/.codeium/windsurf/mcp_config.json` or `./.windsurf/mcp_config.json`
- `antigravity`: `~/.gemini/antigravity/mcp_config.json` or `./.agents/mcp_config.json`
- `gemini`: `~/.gemini/settings.json` or `./.gemini/settings.json`, under `mcpServers`
- `cline`: `~/.cline/data/settings/cline_mcp_settings.json`, under `mcpServers`; user scope only
- `zed`: `~/.config/zed/settings.json` on macOS/Linux, `%APPDATA%\Zed\settings.json` on Windows, or `./.zed/settings.json`, under `context_servers`
- `amp`: `~/.config/amp/settings.json` or `./.amp/settings.json`, under the literal key `amp.mcpServers`; existing `.jsonc` files are reused
- `droid`: `~/.factory/mcp.json` or `./.factory/mcp.json`, under `mcpServers`
- `pi`: `~/.pi/agent/mcp.json` or `./.pi/mcp.json`, under `mcpServers`
- `kilo`: `~/.config/kilo/kilo.jsonc` or `./.kilo/kilo.jsonc`, under `mcp`; local commands are arrays
- `qwen`: `~/.qwen/settings.json` or `./.qwen/settings.json`, under `mcpServers`
- `goose`: `~/.config/goose/config.yaml`, or `%APPDATA%\Block\goose\config\config.yaml` on Windows, under `extensions`; user scope only
- `openhands`: `~/.openhands/mcp.json`, under `mcpServers`; user scope only
- `muse`: `~/.config/muse/settings.json`, under `mcp_servers`, with `schema_version: 1` and string `transport: "stdio"`; user scope only
- `agents`: `~/.agents/mcp.json` or `./.agents/mcp.json`

Cline, Goose, OpenHands, and Muse have user-only managed MCP setup. Selecting one explicitly with `--local` fails without writing, while `bbx install-mcp all --local` skips them. Amp setup refuses to choose silently when both `settings.json` and `settings.jsonc` exist in the same scope. Configuration updates preserve comments, environment variables, disabled settings, and tool policy. Existing remote or legacy command-object entries for the new clients require explicit migration instead of silent conversion; Cline's nested stdio transport is updated in place.

Kilo reuses existing `kilo.json[c]`, `opencode.json[c]`, or `config.json` files. Project `.kilo` files take priority over project-root candidates. Setup updates an existing Browser Bridge entry wherever found and refuses duplicate definitions across merged files. Explicit removal checks all these candidates. It does not write legacy extension-only `mcpServers` settings.

Goose YAML edits preserve comments and policy values but may normalize whitespace. Duplicate keys, multiple documents, and aliases or merge keys on the edited path require manual resolution. Only `config.yaml` is edited, never secrets or permission files. Muse adds optional mode for new entries and preserves existing mode and disabled state. Muse MCP tools run outside its sandbox; setup does not grant approval or project trust.

`GEMINI_CLI_HOME` changes Gemini's user home root, so `/custom/home` resolves to `/custom/home/.gemini/settings.json`. Cline honors `CLINE_MCP_SETTINGS_PATH`, then `CLINE_DATA_DIR`, then `CLINE_DIR`. Linux Zed honors `FLATPAK_XDG_CONFIG_HOME` before `XDG_CONFIG_HOME`; macOS uses `~/.config/zed`. Runtime-only profile flags such as Zed's `--user-data-dir` and Amp's `--settings-file` are not inferred by BBX; configure those custom files manually.

Pi honors `PI_CODING_AGENT_DIR`, Qwen honors `QWEN_HOME`, and OpenHands honors `OPENHANDS_PERSISTENCE_DIR`. These replace their agent directories, not the OS home. Goose accepts absolute `GOOSE_PATH_ROOT`, using `<root>/config/config.yaml` and `<root>/.agents/skills`. Muse uses `$XDG_CONFIG_HOME/muse` when set. These user overrides do not redirect project paths. Current Pi has native MCP; older releases may require an MCP extension. Use `/reload` after changing Pi settings or skills; restart other clients if their tools or skills do not refresh.

### CLI skill setup

Use the CLI skill when you want the agent to invoke `bbx` directly:

```bash
bbx install-skill
bbx install-skill codex
bbx install-skill agents --project .
```

Managed skill paths:

- `codex`: `~/.codex/skills/browser-bridge` or `./.codex/skills/browser-bridge`
- `claude`: `~/.claude/skills/browser-bridge` or `./.claude/skills/browser-bridge`
- `opencode`: `~/.opencode/skills/browser-bridge` or `./.opencode/skills/browser-bridge`
- `copilot`: `~/.copilot/skills/browser-bridge` or `./.github/skills/browser-bridge`
- `cursor`: `~/.cursor/skills/browser-bridge` or `./.cursor/skills/browser-bridge`
- `windsurf`: `~/.codeium/windsurf/skills/browser-bridge` or `./.windsurf/skills/browser-bridge`
- `antigravity`: `~/.gemini/antigravity/skills/browser-bridge` or `./.agents/skills/browser-bridge`
- `gemini`: `~/.gemini/skills/browser-bridge` or `./.gemini/skills/browser-bridge`; user home follows `GEMINI_CLI_HOME`
- `cline`: `~/.cline/skills/browser-bridge` or `./.cline/skills/browser-bridge`; the CLI user root follows `CLINE_DIR`
- `zed`: `~/.agents/skills/browser-bridge` or `./.agents/skills/browser-bridge`
- `amp`: `~/.config/amp/skills/browser-bridge` or `./.agents/skills/browser-bridge`
- `droid`: `~/.factory/skills/browser-bridge` or `./.factory/skills/browser-bridge`
- `pi`: `~/.pi/agent/skills/browser-bridge` or `./.pi/skills/browser-bridge`
- `kilo`: `~/.kilo/skills/browser-bridge` or `./.kilo/skills/browser-bridge`
- `qwen`: `~/.qwen/skills/browser-bridge` or `./.qwen/skills/browser-bridge`
- `goose`: `~/.agents/skills/browser-bridge` or `./.agents/skills/browser-bridge`
- `openhands`: `~/.agents/skills/browser-bridge` or `./.agents/skills/browser-bridge`
- `muse`: `~/.config/muse/skills/browser-bridge` or `./.agents/skills/browser-bridge`
- `agents`: `~/.agents/skills/browser-bridge` or `./.agents/skills/browser-bridge`

The installer copies the complete BBX skill bundle, not just `SKILL.md`. Shared `.agents` destinations are deduplicated and record selected target ownership; removing one target preserves another target's managed bundle. User-edited and unmanaged files remain protected. A generic shared skill by itself does not make other agents appear installed.

Skill precedence is agent-specific. Gemini prefers shared `.agents` skills within the same scope; Cline's user skills can override project copies; Amp's shared user skills can override its native user and project copies. BBX does not overwrite unrelated shadowing skills or change disabled-skill settings. Check discovery in the agent after installation. Zed's launcher is an editor CLI, not a separate coding agent; the BBX CLI skill runs through the native agent's terminal tool. ACP external agents and cloud executors require their own setup.

New-client detection uses passive executable/package, native-install, or Cline/Kilo extension fingerprints, not retained configuration folders. It verifies OpenHands' Python distribution and entrypoint, and Muse's official launcher markers. The official Grok Build TUI package, `@xai-official/grok`, counts toward the `cursor` target; a bare `grok` command or retained `~/.grok` folder doesn't, so community Grok clients are not matched. Goose's documented native path is checked without executing it, and Go build metadata excludes the unrelated SQL migration tool. `GOOSE_BIN_DIR`, `MUSE_INSTALL_DIR`, and `GROK_BIN_DIR` affect native installation hints, not configuration locations. Custom installs can be missed; explicit setup remains available. Detection is a setup hint, never proof of an active caller or authorization. See [the fingerprint catalog](./agent-fingerprints.json) and [setup research](./agent-support-research.md) for upstream evidence and scope limits.

## 4. Custom-agent MCP wiring

If your client supports MCP but is not one of the managed targets above, it
must be able to launch:

```bash
bbx mcp serve
```

Managed setup records the native Go binary's absolute path. For a custom client, replace `/absolute/path/to/bbx` below with that binary's actual path, not an npm/npx command, Node entrypoint, or package-manager shim. Most JSON-based MCP clients use a config block like this:

```json
{
  "mcpServers": {
    "browser-bridge": {
      "type": "stdio",
      "command": "/absolute/path/to/bbx",
      "args": ["mcp", "serve"],
      "env": {}
    }
  }
}
```

Two common exceptions:

- Codex uses TOML with `[mcp_servers."browser-bridge"]`
- OpenCode uses an `"mcp"` block with `"type": "local"` and a command array

## 5. Custom-agent CLI skill wiring

For generic agent runners that load skills from a project directory:

```bash
bbx install-skill agents --project .
```

That writes the Browser Bridge skill into `./.agents/skills/browser-bridge`.
Your agent still needs shell access to run `bbx`.

## 6. Recommended validation flow

After wiring the agent, validate the smallest useful path:

1. Ask the agent to check Browser Bridge status.
2. Ask it to read page state from the current tab.
3. Ask it to query one visible element.
4. Ask it to read one computed style or console entry.

If that works, the rest of the bridge surface is usually available too.
