# Changelog

## [2.9.x] - 2026-12

- **Activity** shows which CLI and MCP calls returned the most text, measured
  in estimated tokens. It reports gaps in coverage and estimates inline images
  separately. Your provider's bill also depends on the model and conversation.
- **Help** compares the extension and daemon versions. If the major versions
  differ, it tells you which component to update.
- You can read older calls without losing your place as new activity arrives.
- Unresponsive tabs, such as ones Edge has put to sleep, no longer keep window
  access from turning on or off.
- You can turn off access or switch windows during a network recording without a
  cleanup error, and emulation works again afterwards.
- Console and network capture stop when you move a tab to a window without
  access, even if the tab is unresponsive or access is changing at that moment.

## [2.8.x] - 2026-12

- First-run setup lists detected agents and lets you choose MCP or the CLI
  skill. You can manage connections later in **Agents**.
- Filter **Activity** to find a call or clear the current tab's history.
  Clearing includes entries hidden by filters and leaves other tabs alone.
- The side panel offers 13 example prompts you can copy to try tasks such as
  testing a form or investigating a page error.
- Automatic updates refresh BBX-managed skills while preserving local edits.
- macOS releases are signed and notarized for Apple silicon and Intel.

## [2.7.x] - 2026-12

- **Max open BBX tabs** limits agents to 10 open tabs per window by default.
  You can change the limit. Tabs you open don't count.
- When several browser profiles are connected, BBX identifies which one
  answered a health check and explains why a request couldn't reach a tab.
- On pages that keep changing, content extraction returns the last snapshot
  captured before the timeout.

## [2.6.x] - 2026-11 to 2026-12

- Setup supports Claude Desktop chat and Cowork. Cursor and Grok Build share
  the `cursor` target. For other agents, try **Copy setup prompt**.
- Turn off **Allow switching active tabs** to keep agents from bringing your
  background tabs forward. They can still switch between tabs they opened.
- Agents can search tabs by title or URL, find controls across frames and
  read only what changed on a page since the last snapshot.
- A sequence can now choose its next action based on text on the page and
  stop if the value is unexpected.
- Console errors can now point to the original source file and line.
- Separate permissions let agents inspect a captured response body or a single
  IndexedDB record. Both are off by default.

## [2.5.x] - 2026-11

- BBX closes temporary agent tabs after 15 idle minutes. It leaves active,
  pinned and busy tabs alone, along with tabs you opened or asked to keep.
- Form filling checks whether the field kept the value and reports what the
  page accepted.
- Console capture starts at page load, so agents can investigate startup errors.

## [2.4.x] - 2026-11

- Agents can submit a form, wait for navigation and read the result in one call.
- Agents find controls by nearby labels and can select options by visible text.
  Clicks work more reliably in background tabs on pages with smooth scrolling.
- Shorter MCP instructions and results leave more context for the task.

## [2.3.x] - 2026-11

- Page extraction produces cleaner Markdown and reports incomplete scans on
  large pages.
- Updates follow the newest installed extension's release line. `bbx update`
  runs immediately and respects pinned versions. Older installations without
  an update source need a one-time upgrade.

## [2.2.x] - 2026-11

- Setup detects browser profiles, repairs registrations and supports Chrome
  for Testing, Vivaldi, Opera and custom profile folders.
- OpenCode conversations can share an MCP connection while working in
  separate tabs. Tab access extends to links opened in new tabs.
- After an interruption, agents can see which steps ran and which results
  the page confirmed before deciding how to continue.

## [2.1.x] - 2026-11

- You can grant access to one tab and tabs the agent creates. Closing the
  original tab ends access.
- By default, agents can't close your tabs or directly navigate an existing
  page to a different hostname. Links and redirects still work.
- BBX runs natively on Windows ARM64.

## [2.0.x] - 2026-11

- Standalone installers for macOS, Linux and Windows set up BBX without
  Node.js. The npm package now launches the native app and no longer exports
  a JavaScript client library.
- Agents can verify a page change, URL or network request after an action
  and compare screenshots to show exactly which areas changed.
- BBX queues edits to the same tab so concurrent actions can't overlap.
- Scripts that parse CLI output need to handle shorter errors and omitted
  size, cost and timing fields.

## [1.15.x] - 2026-11

- Existing npm installations can upgrade to v2 once the extension reaches
  v2. Compatible updates are on by default unless you opted out.
- Window access survives extension updates and ends when you restart the
  browser or disable access.

## [1.12.x] - 2026-10

- Agents can target a browser profile and stay on their working tab while
  you switch tabs. Closing that tab stops work from moving to another one.
- The side panel shows which tabs agents are using and lets you revoke
  access across enabled windows.
- Agents can find controls by label or role and wait until they're ready
  to use, including inside embedded frames.

## [1.11.x] - 2026-10

- Agents can run timed sequences of actions and wait for the page to respond
  between steps.
- Interaction tests can cover long presses, multi-finger gestures and dragging
  sliders or items in a list.

## [1.10.x] - 2026-07

- MCP loads specialized tools on demand to reduce startup context. This
  replaces tool profiles and the `BBX_MCP_TOOLSET` setting.
- After a disconnect, MCP can retry a read once without repeating page edits.

## [1.9.x] - 2026-07

- Export a HAR to investigate failed requests and redirects. It omits headers,
  cookies and bodies and redacts URL query values.
- Storage listings show keys only. Reading a specific value requires a
  separate request that appears in Activity.
- Agents can compare page snapshots to identify what changed after an action.

## [1.8.x] - 2026-07

- Agents can extract page content as text or Markdown and capture an element,
  a region or a full page.
- Agents can inspect and respond to browser dialogs. BBX stops when a click
  target is ambiguous or covered.

## [1.7.x] - 2026-07

- The CLI and MCP can reach a browser on another machine through a tunnel.
  Page changes require an explicitly selected destination.
- This release requires Node.js 20 or newer.

## [1.6.x] - 2026-06

- Block requests or supply test responses to see how a page handles failures.
- Form filling triggers the events React, Vue and Angular expect.

## [1.5.x] - 2026-05

- Managed MCP connections start even when the agent can't find `bbx` on its
  shell path.
- Agents can find controls whose accessible name comes from another element.

## [1.4.x] - 2026-05

- Local TCP connections require authentication.
- MCP retries only operations that are safe to repeat, reducing the risk of
  duplicate submissions.

## [1.3.x] - 2026-05

- Agents can preview a CSS class change and restore the element's original
  classes without editing source files.

## [1.2.x] - 2026-05

- Health checks flag version mismatches after upgrades.
- Screenshots now consistently capture the tab selected with `--tab`.

## [1.1.x] - 2026-05

- Added Windows support and `bbx restart` to recover a stuck connection.

## [1.0.x] - 2026-04

- Browser Bridge connects coding agents to your existing Chrome session
  through MCP or the CLI. You choose which window to enable.
- Agents can test browser workflows, inspect console and network activity,
  and preview reversible layout changes before editing source files.
