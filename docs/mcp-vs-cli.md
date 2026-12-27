# MCP vs CLI

This document compares the two Browser Bridge integration paths:
**MCP (Model Context Protocol)** and the **CLI skill**.

Short version:

- Choose MCP when your agent supports it.
- Choose the CLI skill when shell-native `bbx` control is the point.
- Do not install both by default unless you have a clear reason.

## Overview

| Aspect                    | MCP                                                | CLI Skill                        |
| ------------------------- | -------------------------------------------------- | -------------------------------- |
| **Integration Type**      | Native tool protocol                               | Shell command execution          |
| **Primary Use Case**      | Agents with MCP support                            | Shell-capable agents             |
| **Discovery**             | Auto-discovered tools and instructions             | Skill documentation              |
| **Invocation**            | Tool calls                                         | `bbx` commands                   |
| **Sandbox Compatibility** | Excellent (no shell required)                      | Variable (requires shell access) |

## Capability Matrix

### Core Bridge Operations

| Capability | MCP Tool | CLI Command | Notes |
|------------|----------|-------------|-------|
| Health check | `browser_status`, `browser_health` | `bbx status`, `bbx doctor` | Ping is compact by default; `diagnostics: true` or Doctor adds recovery summaries. Doctor is local-only |
| Request access | `browser_access` | `bbx access-request` | Surfaces Enable prompt in extension UI |
| Setup status | `browser_setup` | `bbx doctor` | Check MCP/skill installation |
| Request logs | `browser_logs` | `bbx logs` | Equivalent |
| Runtime presets | `browser_skill` | `bbx skill` | Equivalent |
| Heuristic investigation | `browser_investigate` | `bbx batch` / `bbx call` sequence | MCP has a dedicated read-only tool; CLI uses scripted structured reads |

### Tab Management

| Capability     | MCP Tool                      | CLI Command             | Notes                                 |
| -------------- | ----------------------------- | ----------------------- | ------------------------------------- |
| List tabs      | `browser_tabs` (list)         | `bbx tabs`              | Equivalent                            |
| Create tab     | `browser_tabs` (create)       | `bbx tab-create [url]`  | CLI shortcut                          |
| Close tab      | `browser_tabs` (close)        | `bbx tab-close <tabId>` | CLI shortcut                          |
| Tab activation | `browser_tabs` (activate)     | `bbx tab-activate <tabId>` | Equivalent                         |

### DOM Inspection

| Capability         | MCP Tool                           | CLI Command                   | Notes        |
| ------------------ | ---------------------------------- | ----------------------------- | ------------ |
| Query DOM          | `browser_dom` (query)              | `bbx dom-query [selector]`    | Equivalent   |
| Create DOM baseline | `browser_dom` (baseline_create)    | `bbx call dom.baseline.create` | Sequential stateful operation |
| Compare DOM baseline | `browser_dom` (baseline_compare)  | `bbx call dom.baseline.compare` | Read-only and batch-safe |
| Describe DOM baseline | `browser_dom` (baseline_describe) | `bbx call dom.baseline.describe` | Exact descriptor metadata |
| Release DOM baseline | `browser_dom` (baseline_release)  | `bbx call dom.baseline.release` | Sequential and idempotent |
| Describe element   | `browser_dom` (describe)           | `bbx describe <ref>`          | Equivalent   |
| Get text content   | `browser_dom` (text)               | `bbx text <ref>`              | Equivalent   |
| Get HTML           | `browser_dom` (html)               | `bbx html <ref>`              | Equivalent   |
| Get attributes     | `browser_dom` (attributes)         | `bbx attrs <ref> [attr1,...]` | CLI shortcut |
| Wait for element   | `browser_dom` (wait)               | `bbx wait <selector>`         | Equivalent   |
| Find by text       | `browser_dom` (find_text)          | `bbx find <text>`             | Equivalent   |
| Find by ARIA role  | `browser_dom` (find_role)          | `bbx find-role <role>`        | Equivalent   |
| Accessibility tree | `browser_dom` (accessibility_tree) | `bbx a11y-tree`               | Equivalent   |

### Styles & Layout

| Capability        | MCP Tool                                | CLI Command                | Notes             |
| ----------------- | --------------------------------------- | -------------------------- | ----------------- |
| Computed styles   | `browser_styles_layout` (computed)      | `bbx styles <ref> [props]` | Equivalent        |
| Class/inline context | `browser_styles_layout` (matched_rules) | `bbx matched-rules <ref>`  | Legacy name; no stylesheet cascade data |
| Box model         | `browser_styles_layout` (box_model)     | `bbx box <ref>`            | Equivalent        |
| Hit test          | `browser_styles_layout` (hit_test)      | `bbx call layout.hit_test` | CLI uses raw call |

### Page State

| Capability          | MCP Tool                       | CLI Command                         | Notes             |
| ------------------- | ------------------------------ | ----------------------------------- | ----------------- |
| Page state          | `browser_page` (state)         | `bbx call page.get_state`           | CLI uses raw call |
| JavaScript evaluate | `browser_page` (evaluate)      | `bbx eval <expression>`             | Equivalent        |
| Console output      | `browser_page` (console)       | `bbx console [level] [--resolve]`   | Equivalent        |
| Handle JS dialog    | `browser_page` (handle_dialog) | `bbx call page.handle_dialog`       | Explicit inspect/accept/dismiss; debugger-backed |
| Wait for load/URL   | `browser_page` (wait_for_load) | `bbx call page.wait_for_load_state` | Full and SPA navigation; truthful tab complete state |
| Storage metadata    | `browser_page` (storage)       | `bbx storage [type] [keys]`         | Equivalent        |
| Exact storage value | `browser_sensitive_read`       | `bbx call sensitive.read '{...}'`   | Sequential/high-risk |
| Page text           | `browser_page` (text)          | `bbx page-text [budget]`            | Equivalent        |
| Network requests    | `browser_page` (network)       | `bbx network [limit]`               | Fetch/XHR shortcut; raw calls expose CDP lifecycle |
| HAR 1.2 export      | `browser_page` (har)           | `bbx har [options] [outPath]`       | Requires an already armed CDP capture; export does not change capture state |
| Request intercept add | `browser_intercept` (add)    | `bbx intercept add <pattern> [--block] [--status N] [--respond <body>]` | CDP Fetch rules; block/fulfill/continue |
| Request intercept list/remove/clear | `browser_intercept` (list/remove/clear) | `bbx intercept <list|remove|clear>` | Rules last until removed or cleared, at most 10 minutes after the last add |
| Raw Chrome/CDP counters | `browser_page` (performance)   | `bbx perf`                          | Point sample; names/units vary; no BBX navigation window or LCP/CLS/INP measurement |

### Navigation

| Capability      | MCP Tool                          | CLI Command               | Notes        |
| --------------- | --------------------------------- | ------------------------- | ------------ |
| Navigate to URL | `browser_navigation` (navigate)   | `bbx navigate <url>`      | Equivalent   |
| Reload page     | `browser_navigation` (reload)     | `bbx reload`              | CLI shortcut |
| Go back         | `browser_navigation` (go_back)    | `bbx back`                | CLI shortcut |
| Go forward      | `browser_navigation` (go_forward) | `bbx forward`             | CLI shortcut |
| Scroll viewport | `browser_navigation` (scroll)     | `bbx scroll <top> [left]` | CLI shortcut |
| Resize viewport | `browser_navigation` (resize)     | `bbx resize <w> <h>`      | Equivalent   |

### Input & Interaction

| Capability              | MCP Tool                           | CLI Command                       | Notes             |
| ----------------------- | ---------------------------------- | --------------------------------- | ----------------- |
| Click element           | `browser_input` (click)            | `bbx click <ref> [button]`        | DOM default; raw call can request CDP |
| Focus element           | `browser_input` (focus)            | `bbx focus <ref>`                 | Equivalent        |
| Type text               | `browser_input` (type)             | `bbx type <ref> <text>`           | DOM default; raw call can request CDP |
| Press key               | `browser_input` (press_key)        | `bbx press-key <key> [ref]`       | Equivalent        |
| Set checked             | `browser_input` (set_checked)      | `bbx call input.set_checked`      | CLI uses raw call |
| Select option           | `browser_input` (select_option)    | `bbx call input.select_option`    | CLI uses raw call |
| Hover                   | `browser_input` (hover)            | `bbx hover <ref>`                 | DOM dispatches synthetic pointer/mouse events; optional CDP moves the native pointer |
| Drag                    | `browser_input` (drag)             | `bbx call input.drag`             | DOM events or optional native pointer path |
| Scroll target into view | `browser_input` (scroll_into_view) | `bbx call input.scroll_into_view` | CLI uses raw call |

### Patching

| Capability        | MCP Tool                          | CLI Command                         | Notes                          |
| ----------------- | --------------------------------- | ----------------------------------- | ------------------------------ |
| Apply style patch | `browser_patch` (apply_styles)    | `bbx patch-style <ref> prop=val...` | Equivalent                     |
| Apply DOM patch   | `browser_patch` (apply_dom)       | `bbx patch-text <ref> <text>`       | CLI has text-specific shortcut |
| List patches      | `browser_patch` (list)            | `bbx patches`                       | Equivalent                     |
| Rollback patch    | `browser_patch` (rollback)        | `bbx rollback <patchId>`            | Equivalent                     |
| Commit baseline   | `browser_patch` (commit_baseline) | `bbx call patch.commit_session_baseline` | Keeps live changes, discards rollback records |

### Capture & Screenshots

| Capability           | MCP Tool                                | CLI Command                                 | Notes             |
| -------------------- | --------------------------------------- | ------------------------------------------- | ----------------- |
| Element screenshot   | `browser_capture` (element)             | `bbx screenshot <ref> [outPath]`            | MCP defaults to size-aware `auto`; CLI downloads the artifact locally |
| Region screenshot    | `browser_capture` (region)              | `bbx call screenshot.capture_region`        | Raw CLI calls must use inline delivery; standalone invocations cannot resume owner-scoped artifacts |
| Full-page screenshot | `browser_capture` (full_page)           | `bbx call screenshot.capture_full_page`     | Raw CLI calls must use inline delivery; standalone invocations cannot resume owner-scoped artifacts |
| CDP document         | `browser_capture` (cdp_document)        | `bbx call cdp.get_document`                 | CLI uses raw call |
| CDP DOM snapshot     | `browser_capture` (cdp_dom_snapshot)    | `bbx call cdp.get_dom_snapshot`             | CLI uses raw call |
| CDP box model        | `browser_capture` (cdp_box_model)       | `bbx call cdp.get_box_model`                | CLI uses raw call |
| CDP computed styles  | `browser_capture` (cdp_computed_styles) | `bbx call cdp.get_computed_styles_for_node` | CLI uses raw call |
| CDP key event        | `browser_input` (cdp_press_key)         | `bbx cdp-press-key --tab 123 Escape`        | Targeted tab, no foreground focus |

### Advanced & Raw Protocol

| Capability | MCP Tool | CLI Command | Notes |
|------------|----------|-------------|-------|
| Raw protocol call | `browser_call` | `bbx call <method> '{...}'` | Equivalent |
| Ordered batch calls | `browser_batch` | `bbx batch '[{...}]'` | Both preserve request order and return per-call `durationMs` / `approxTokens` |
| Bounded artifact read/delete | `browser_artifact` (read/delete) | Use `bbx screenshot` / `bbx har` | Five-minute handles are owner-scoped to one MCP or CLI process and contain no browser-host path; MCP reads pages until `nextOffset` is null |
| Batch parallel reads | `browser_batch` | `bbx batch '[{...}]'` | Equivalent |
| Install manifest | N/A | `bbx install` | CLI-only (setup) |
| Install MCP config | N/A | `bbx install-mcp [client]` | CLI-only (setup) |
| Install skill | N/A | `bbx install-skill [client]` | CLI-only (setup) |
| Uninstall | N/A | `bbx uninstall` | CLI-only (setup) |

## Tool Discovery by Protocol Era

Every enabled MCP tool ships its full JSON schema to the agent on `tools/list`, and that
payload stays in context for the whole connection. Browser Bridge uses a compact six-tool
surface at about **7.5 KB (~1.8k schema tokens)** instead of exposing all 21 typed schemas at
roughly **50 KB (~12k tokens)**.

Legacy MCP clients receive `browser_call`, `browser_batch`, `browser_status`, `browser_health`,
`browser_access`, and `browser_toolset`. The other 15 typed tools remain registered but disabled.
When one becomes useful, the agent loads that exact tool through `browser_toolset`:

```json
{ "tool": "browser_dom" }
```

This enables only `browser_dom`; the SDK then emits `tools/list_changed`, and the next
`tools/list` includes its schema. Repeating the call is idempotent. Other examples are
`browser_input`, `browser_page`, `browser_capture`, and `browser_patch`. The
`browser_toolset` input enum is the discoverable list of every loadable tool.

Modern stateless MCP clients receive a fixed surface with `browser_skill` in place of
`browser_toolset`. Revision `2026-07-28` does not permit `tools/list` to change as a side effect
of another request on the connection, so progressive loading is intentionally unavailable in
that era. `browser_skill` returns runtime method groups, presets, and limits without changing the
tool list.

Nothing becomes unreachable before loading a typed tool: `browser_call` dispatches any bridge
method by name in both eras, including legacy clients that ignore `tools/list_changed`. Before guessing
unfamiliar parameters, call `protocol.describe` through `browser_call` with a `method` or
`group`; with neither it returns a compact group index. This loads method knowledge without
adding another MCP tool schema.

There are no tool-surface profiles or profile configuration. `BBX_MCP_TOOLSET` is ignored, and
`bbx install-mcp` does not accept `--profile`. Reinstalling Browser Bridge MCP
config removes a stale selector from the managed server entry.

## Code mode and shared MCP connections

Clients with Streamable HTTP support can explicitly use the optional
[daemon-hosted MCP HTTP endpoint](./mcp-http.md) instead of launching stdio
subprocesses. Managed installations continue to default to stdio.

OpenCode can discover Browser Bridge's MCP tools and call them inside its host
`execute` runtime. Use the exact tool paths returned by the host's search tool.
Browser Bridge does not need an embedded JavaScript engine for this composition.
`page.evaluate` runs page JavaScript, `browser_batch` runs independent reads, and
`input.perform` runs a known sequence. None of these calls other MCP servers.

For method-level discovery, call `browser_call` with
`method:"protocol.describe"` and `params:{query:"fill editable",limit:5}`.
Results contain generated RPC signatures and pagination, without adding every RPC
to the startup tool list. Load `params:{method:"input.fill"}` for the full input
schema. Signatures describe RPCs, not additional callable host tools. Continue
using the exact host-discovered `browser_call` path and preserve browser/tab
selectors. Query matching is literal and uses trusted catalog metadata only.

Call `protocol.capabilities` with a bounded `calls` array to inspect eligibility
under the selected tab, mode, frame and grant. `unknown` is not support, and
`available` is not permission or a guarantee that the target remains actionable.
All dispatch-time checks remain in force. See [discovery contracts](./api-reference.md#runtime-capability-discovery).

Keep the selected `destinationId`, `extensionId`, and `tabId` on follow-up calls.
Inspect structured results and individual batch failures rather than assuming
that a fulfilled tool call proves the browser task succeeded. Hosts may wrap MCP
results differently, so inspect the host's returned value before using an example
that assumes a particular result shape. Bound concurrent calls; BBX allows at most
16 active MCP calls and uses five workers for a read-only batch.

OpenCode supplies the invoking conversation in
`tools/call.params._meta["ai.opencode/sessionID"]`, for both direct and code-mode
calls. BBX derives an opaque request-local identity from that value, a random MCP
server-instance namespace, and the connection's session namespace. Interleaved
conversations therefore retain separate working-tab leases and session-owned
files, active recordings and WebMCP references without opening separate daemon connections.
Nested batches, profile discovery and ordered actions retain that request identity.

The recognized host ID must be a nonblank string of at most 1024 UTF-8 bytes without
control characters. BBX preserves its exact value when hashing, never forwards the
raw host ID, and rejects malformed recognized metadata before dispatch. Unrelated
metadata fields do not select a conversation. Without host session metadata, the
existing per-connection identity remains unchanged, including an explicit
`BBX_SESSION`. With host metadata, `BBX_SESSION` supplies a namespace rather than
merging conversations. A new MCP server instance derives different identities.

These IDs are self-reported routing data, not authentication or access grants.
They do not isolate callers that can impersonate each other's metadata. Staged
files and recordings still require their current transport and access scope;
reconnecting does not recover transport-owned handles. Artifacts remain owned by
the agent transport, so conversations sharing that transport can use a known
artifact ID. Semantic and pixel baseline handles remain transferable secret
capabilities within their authorized browser, access, tab and document scope.
Recovery journal IDs remain secret capabilities for reconnect/restart recovery,
rather than conversation-bound recording-session handles.

See [OpenCode's MCP context contract](https://opencode.ai/docs/mcp-servers/#context)
for host metadata and code-mode configuration.

To verify shared-conversation routing against an already enabled browser, set
`BBX_LIVE_EXTENSION_ID`, `BBX_LIVE_TAB_ID`, and `BBX_LIVE_SECOND_TAB_ID` to one
profile and two different authorized tabs, then run `make test-mcp-live`.
The test uses the workspace Go executable over MCP in both protocol eras. It only
reads page state and tab metadata; it does not create, activate or navigate tabs.
This checks real MCP/browser routing, not OpenCode's result adapter or discovery.

## Feature Comparison

### MCP Advantages

| Feature                       | Description                                                                           |
| ----------------------------- | ------------------------------------------------------------------------------------- |
| **Auto-discovery**            | Tools are automatically registered and discovered by MCP clients                      |
| **Schema validation**         | Input parameters validated via Zod schemas before execution                           |
| **Structured responses**      | Consistent tool result format with content blocks                                     |
| **No shell dependency**       | Works in sandboxed environments without shell access                                  |
| **Tool grouping**             | Related actions grouped logically (e.g., `browser_dom` with multiple actions)         |
| **Type safety**               | Strong typing via input schemas                                                       |
| **Client-native**             | Integrated into agent's tool system natively                                          |
| **Self-contained guidance**   | Server instructions provide MCP-native workflow guidance                              |
| **Delegation hints**          | `browser_investigate` can tell orchestrators to use a smaller, cheaper subagent first |

### CLI Advantages

| Feature                        | Description                                                                                                    |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| **Batch execution**            | `bbx batch` executes up to 20 read-only calls with five-call concurrency and reports per-call duration/token estimates |
| **Request logging**            | `bbx logs` shows recent bridge request history                                                                 |
| **Setup commands**             | Built-in install, uninstall, doctor commands                                                                   |
| **Shell scripting**            | Can be used in scripts, pipes, and CI workflows                                                                |
| **Direct output**              | JSON output can be piped to other tools                                                                        |
| **Shortcut commands**          | Convenient aliases for common operations                                                                       |
| **Raw protocol access**        | Direct `bbx call` for any method with full parameter control                                                   |
| **Interactive flows**          | `bbx doctor` for guided troubleshooting                                                                        |
| **Stdin support**              | `bbx eval -` reads expression from stdin                                                                       |
| **Manual investigation loops** | `bbx batch` makes the same structured-first investigation pattern easy to script                               |

## Ergonomics Comparison

### MCP Tool Invocation

```
Tool: browser_dom
Parameters: { "action": "query", "selector": ".sidebar", "maxNodes": 20 }
```

### CLI Command Invocation

```bash
bbx dom-query .sidebar
# or with full control:
bbx call dom.query '{"selector": ".sidebar", "maxNodes": 20}'
```

### Open-Ended Investigation

MCP has a dedicated `browser_investigate` tool for "find out why this is broken" style requests. It is read-only and can carry delegation metadata for a smaller, cheaper subagent.

CLI does not have a separate `bbx investigate` command. The equivalent is a structured-first sequence, usually via one `bbx batch` call:

```bash
bbx batch '[
  {"method":"page.get_state"},
  {"method":"dom.query","params":{"selector":"main","maxNodes":20,"maxDepth":4,"textBudget":600}},
  {"method":"page.get_text","params":{"textBudget":4000}}
]'
```

Escalate to `bbx screenshot`, `screenshot.capture_region`, or `screenshot.capture_full_page` only when those structured reads are insufficient.

### Key Differences

| Aspect | MCP | CLI |
|--------|-----|-----|
| Parameter format | JSON object | CLI args or JSON string |
| Output format | Tool result content | `{ok, summary, evidence}` JSON |
| Error handling | Tool error response | JSON with `ok: false` |
| Version drift warnings | Returned in health/status output and surfaced automatically after connect | Returned in summaries and raw response metadata after connect |
| Access routing | Follows active tab in enabled window by default | Follows active tab in enabled window by default |
| Explicit targeting | `tabId` on grouped tools | `bbx call --tab <tabId> ...` |
| Concurrency | Multiple tool calls | `batch` command or parallel shells |

The underlying targeted-input safety contract is identical in both paths for
click, focus, type, fill, press-key, checked-state, option-selection, hover, and
drag: explicit refs retain identity; selector candidates are actionability-
checked; ambiguous, obscured, disabled, or stale targets fail with structured
details; and results report resolution/execution metadata. `cdp_press_key` and
`scroll_into_view` use separate contracts. `executionMode` (`dom` or `cdp`) is
separate from `input.fill.mode` (`auto`, `setter`, `keystrokes`). Stale recovery
is strict, same-document, opt-in, and bounded to 100 same-tag candidates; an
incomplete scan fails rather than claiming uniqueness. Both paths should verify
application state after dispatch.

For CDP network capture, both paths require `start` before reproduction, then
`read` or HAR export, and `stop`; no read is retrospective. HAR export never
starts, stops, or clears capture. For dialog mutations, both paths
treat `expectedDialogId` as a pre-dispatch check rather than an atomic Chrome
binding and must not auto-repeat conflicts.

MCP `browser_page` with `action: "har"` returns inline HAR content or an opaque
artifact descriptor according to `delivery`. Inline bounds remove complete
oldest entries. `bbx har` handles either delivery through one client connection:
it downloads owner-scoped chunks when needed, verifies length/SHA-256 and HAR
shape, deletes the artifact, and atomically writes the file on the CLI host.
Neither path receives a browser-host filesystem path.

## Use Case Recommendations

### Prefer MCP When:

- Your agent has native MCP support (Claude Code, Cursor, Copilot, etc.)
- Running in sandboxed environments (GitHub Copilot, containerized agents)
- You want automatic tool discovery and schema validation
- You prefer grouped, semantic tool interfaces
- Integration with IDE tool systems is important

### Prefer CLI When:

- Your agent runs shell commands reliably
- You need shell-native batch execution of multiple reads
- You want access to setup/install commands
- You're debugging the bridge itself (`bbx logs`, `bbx doctor`)
- You're writing scripts or CI workflows
- You need stdin/stdout piping
- You prefer direct protocol access

## Client Compatibility Matrix

| Client              | MCP Support              | CLI Skill Support | Recommended Path             |
| ------------------- | ------------------------ | ----------------- | ---------------------------- |
| Claude Code         | Yes                      | Yes               | MCP preferred                |
| Codex (OpenAI)      | Yes (TOML config)        | Yes               | MCP preferred                |
| OpenCode            | Yes (local type)         | Yes               | MCP preferred                |
| Cursor / Grok Build | Yes                      | Yes (desktop app) | MCP preferred                |
| GitHub Copilot      | Yes (VS Code)            | Limited (sandbox) | **MCP required**             |
| Antigravity         | Yes                      | Yes               | MCP preferred                |
| Gemini CLI          | Yes                      | Yes               | MCP preferred                |
| Devin Desktop       | Yes                      | Yes               | MCP preferred                |
| Cline               | Yes (user scope)         | Yes               | MCP preferred                |
| Zed                 | Yes (native agent)       | Yes               | MCP preferred (native agent) |
| Amp                 | Yes                      | Yes               | MCP preferred                |
| Factory Droid       | Yes                      | Yes               | MCP preferred                |
| Generic agents      | Yes (`.agents/mcp.json`) | `.agents/skills/` | MCP preferred when available |

## Summary

Both MCP and CLI paths provide full access to Browser Bridge capabilities. The choice depends primarily on your agent's architecture:

1. **MCP** is the recommended path for agents with native MCP support, offering better integration, validation, and sandbox compatibility.

2. **CLI Skill** is ideal for shell-capable agents, scripting scenarios, and when you need shell-native batch operations or setup commands.

The underlying protocol is identical: both paths communicate with the same
native host and extension. Use `browser_call` (MCP) or `bbx call` (CLI) when
you need method-specific fields not exposed by the grouped tools or shortcut
commands.
