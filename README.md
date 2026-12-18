# Browser Bridge (BBX)

Browser Bridge lets your coding agent inspect and interact with a tab you already have open. You can debug a problem while you're still signed in, with the same form entries and feature flags. You choose which tab or window to share.

[Chrome Web Store](https://chromewebstore.google.com/detail/browser-bridge/jjjkmmcdkpcgamlopogicbnnhdgebhie) · [Quickstart](https://github.com/koltyakov/browser-bridge/blob/main/docs/quickstart.md) · [Documentation](https://github.com/koltyakov/browser-bridge/blob/main/docs/index.md)

> Use BBX to find out what's blocking the checkout button. Try a temporary CSS fix, verify it works, then undo it and show me the code change.

<p align="center">
  <img src="https://raw.githubusercontent.com/koltyakov/browser-bridge/main/assets/activity.png" width="48%" alt="Activity in light mode: a blocked click, layout checks, a temporary style patch and estimated token use" />
  <img src="https://raw.githubusercontent.com/koltyakov/browser-bridge/main/assets/examples.png" width="48%" alt="Examples in dark mode: copyable prompts for testing, documentation, dashboards, access reviews and research" />
</p>

## Setup

1. Install [Browser Bridge from the Chrome Web Store](https://chromewebstore.google.com/detail/browser-bridge/jjjkmmcdkpcgamlopogicbnnhdgebhie) in Chrome, Edge, Brave or another [supported browser](https://github.com/koltyakov/browser-bridge/blob/main/docs/browser-compatibility.md).
2. Install `bbx` on the same computer. Choose one command:

   **macOS or Linux**

   ```sh
   curl -fsSL https://raw.githubusercontent.com/koltyakov/browser-bridge/main/scripts/install.sh | sh
   ```

   **Windows x64 (PowerShell)**

   ```powershell
   irm https://raw.githubusercontent.com/koltyakov/browser-bridge/main/scripts/install.ps1 | iex
   ```

   **Or use npm** with Node.js 20 or later:

   ```sh
   npm install -g @browserbridge/bbx
   ```

   The standalone installers don't need Node.js. They try to remove any existing global `@browserbridge/bbx` npm installation. See [installer options](https://github.com/koltyakov/browser-bridge/blob/main/docs/native-cli.md#install-without-nodejs).

3. Open the extension. Under **Connect your agent**, pick one method: **MCP** (recommended) or the **CLI skill**. Select your agent and restart it if Browser Bridge doesn't appear.
4. Open the page you want to work on. Select **Enable window access** to share all supported tabs in that window. For narrower access, choose **… → Enable tab access**. This includes the current tab, tabs opened from it and tabs the agent creates.
5. Ask your agent: *Use BBX to tell me the title and main heading of this tab.* Open **Activity** to see the request and its estimated token use.

If the extension can't connect, run `bbx install` to register it again, then `bbx doctor` to check the connection. See [Troubleshooting](https://github.com/koltyakov/browser-bridge/blob/main/docs/troubleshooting.md) or the [v1 to v2 migration guide](https://github.com/koltyakov/browser-bridge/blob/main/docs/migration-v1-to-v2.md).

## Features

![Browser Bridge feature map](https://raw.githubusercontent.com/koltyakov/browser-bridge/main/assets/mindmap.svg)

## Use cases

Open **Examples** in the side panel to copy a prompt, or try one of these in your agent.

| Task | Prompt |
| --- | --- |
| Test a web app | Use BBX to walk through checkout with test data. Stop before payment and write a regression test for the steps you verified. |
| Write documentation | Use BBX to follow the setup flow in this tab. Write a guide with a screenshot and the exact button label for each step. |
| Build a dashboard | Use BBX to create a dashboard for this service. Chart request volume, p95 latency and error rate over the last 24 hours. |
| Review access | Use BBX to check which workspace admins haven't signed in for 90 days. Show me the list without changing any roles. |
| Research a change | Use BBX to compare the two versions of our API docs in my open tabs. List breaking changes and link to each source. |
| Fill out forms | Use BBX to fill in my expense report from these receipts. Flag missing fields and leave the report as a draft. |
| Check layouts | Use BBX to test this page at phone, tablet and desktop widths. Take screenshots only where content overlaps or gets cut off. |
| Debug a failed save | Use BBX to watch network requests while I reproduce the bug. Identify the failed request and explain the error. |

## How it works

Your agent sends a request through MCP or the CLI. The local BBX service passes it to the browser extension, which works in the tab you shared and returns the result.

<p align="center">
  <img src="https://raw.githubusercontent.com/koltyakov/browser-bridge/main/assets/agent-flow.gif" width="460" alt="An agent asks how many buttons are in a tab. The request travels through MCP or the CLI, the BBX daemon and the native host to the extension. The answer, 3 buttons, returns along the same path." />
</p>

For a layout bug, the agent can read the page structure, computed styles and element positions directly. It can also inspect console errors, take screenshots, interact with forms and try reversible changes on the live page.

## Supported Agents

Open [Agents](https://raw.githubusercontent.com/koltyakov/browser-bridge/main/assets/agents.png) in the side panel to manage connections. If your agent isn't listed, select **Copy setup prompt** below the table and paste it into your agent.

BBX supports Claude Code and Claude Desktop, Codex (OpenAI), OpenCode, Cursor / Grok Build, GitHub Copilot, Antigravity, Gemini CLI, Muse Code, Devin Desktop (formerly Windsurf), Cline, Zed, Amp, Factory Droid, Pi, Kilo Code, Qwen Code, Goose, OpenHands and generic `.agents` layouts. See [setup options by agent](https://github.com/koltyakov/browser-bridge/blob/main/docs/manual-setup.md#3-managed-setup-for-supported-clients).

<table align="center">
  <tr>
    <td align="center" width="140">
      <a href="https://claude.com/product/claude-code">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="https://unpkg.com/@lobehub/icons-static-png@latest/dark/claude.png" />
          <img src="https://unpkg.com/@lobehub/icons-static-png@latest/light/claude.png" alt="Claude Code" style="width: 44px; height: 44px; object-fit: contain;" />
        </picture>
      </a>
    </td>
    <td align="center" width="140">
      <a href="https://openai.com/codex/">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="https://unpkg.com/@lobehub/icons-static-png@latest/dark/codex.png" />
          <img src="https://unpkg.com/@lobehub/icons-static-png@latest/light/codex.png" alt="OpenAI Codex" style="width: 44px; height: 44px; object-fit: contain;" />
        </picture>
      </a>
    </td>
    <td align="center" width="140">
      <a href="https://opencode.ai/">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="https://unpkg.com/@lobehub/icons-static-png@latest/dark/opencode.png" />
          <img src="https://unpkg.com/@lobehub/icons-static-png@latest/light/opencode.png" alt="OpenCode" style="width: 44px; height: 44px; object-fit: contain;" />
        </picture>
      </a>
    </td>
    <td align="center" width="140">
      <a href="https://cursor.com/">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="https://unpkg.com/@lobehub/icons-static-png@latest/dark/cursor.png" />
          <img src="https://unpkg.com/@lobehub/icons-static-png@latest/light/cursor.png" alt="Cursor" style="width: 44px; height: 44px; object-fit: contain;" />
        </picture>
      </a>
    </td>
  </tr>
  <tr>
    <td align="center">Claude Code</td>
    <td align="center">OpenAI Codex</td>
    <td align="center">OpenCode</td>
    <td align="center">Cursor / Grok Build</td>
  </tr>
  <tr>
    <td align="center" width="140">
      <a href="https://github.com/features/copilot">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="https://unpkg.com/@lobehub/icons-static-png@latest/dark/githubcopilot.png" />
          <img src="https://unpkg.com/@lobehub/icons-static-png@latest/light/githubcopilot.png" alt="GitHub Copilot" style="width: 44px; height: 44px; object-fit: contain;" />
        </picture>
      </a>
    </td>
    <td align="center" width="140">
      <a href="https://antigravity.google/">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="https://unpkg.com/@lobehub/icons-static-png@latest/dark/antigravity.png" />
          <img src="https://unpkg.com/@lobehub/icons-static-png@latest/light/antigravity.png" alt="Antigravity" style="width: 44px; height: 44px; object-fit: contain;" />
        </picture>
      </a>
    </td>
    <td align="center" width="140">
      <a href="https://windsurf.com/">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="https://unpkg.com/@lobehub/icons-static-png@latest/dark/windsurf.png" />
          <img src="https://unpkg.com/@lobehub/icons-static-png@latest/light/windsurf.png" alt="Windsurf" style="width: 44px; height: 44px; object-fit: contain;" />
        </picture>
      </a>
    </td>
    <td align="center" width="140">
      <a href="https://github.com/koltyakov/browser-bridge/blob/main/docs/manual-setup.md#3-managed-setup-for-supported-clients"><strong>…</strong></a>
    </td>
  </tr>
  <tr>
    <td align="center">GitHub Copilot</td>
    <td align="center">Antigravity</td>
    <td align="center">Windsurf</td>
    <td align="center">And more...</td>
  </tr>
</table>

## Documentation

- [Installation and updates](https://github.com/koltyakov/browser-bridge/blob/main/docs/native-cli.md) · [Unpacked extension](https://github.com/koltyakov/browser-bridge/blob/main/docs/unpacked-extension.md) · [Agent permissions](https://github.com/koltyakov/browser-bridge/blob/main/docs/agent-permissions.md)
- [MCP vs CLI](https://github.com/koltyakov/browser-bridge/blob/main/docs/mcp-vs-cli.md) · [CLI commands](https://github.com/koltyakov/browser-bridge/blob/main/docs/cli-guide.md) · [More examples](https://github.com/koltyakov/browser-bridge/blob/main/docs/usage-scenarios.md)
- [File transfers](https://github.com/koltyakov/browser-bridge/blob/main/skills/browser-bridge/references/files.md) · [Recording](https://github.com/koltyakov/browser-bridge/blob/main/skills/browser-bridge/references/recording.md) · [Remote browsers](https://github.com/koltyakov/browser-bridge/blob/main/docs/remote-proxy.md)
- [API reference](https://github.com/koltyakov/browser-bridge/blob/main/docs/api-reference.md) · [Code Mode](https://github.com/koltyakov/browser-bridge/blob/main/docs/code-mode.md) · [WebMCP](https://github.com/koltyakov/browser-bridge/blob/main/docs/webmcp.md) · [Development](https://github.com/koltyakov/browser-bridge/blob/main/docs/development.md)

## Privacy

BBX runs locally by default and has no cloud service. If you configure a remote browser, results travel over your own connection. Your agent or IDE may send page data to its provider. See the [privacy policy](https://github.com/koltyakov/browser-bridge/blob/main/PRIVACY.md).

## Responsible Use

Use BBX on sites you own, control or have explicit permission to test. Do not scrape sites, collect data without authorization or impersonate other users. See the [Responsible Use Agreement](https://github.com/koltyakov/browser-bridge/blob/main/RESPONSIBLE_USE.md).

## License

MIT. See [LICENSE](https://github.com/koltyakov/browser-bridge/blob/main/LICENSE).
