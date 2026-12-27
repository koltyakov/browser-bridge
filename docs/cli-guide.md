# CLI Guide

This is the practical day-to-day guide for the `bbx` command. For install and
agent wiring, see [manual-setup.md](./manual-setup.md).

## Setup and diagnostics

Hosts with a code sandbox can export generated callable bindings without
connecting to a browser:

```sh
bbx protocol adapter javascript > browser-bridge.mjs
bbx protocol adapter declarations > browser-bridge.d.mts
```

See the [Code Mode adapter guide](./code-mode.md) for host integration,
cancellation, routing and safety rules.

```bash
bbx install
bbx install --browser chrome
bbx install --browser edge
bbx install --browser brave
bbx install --browser chromium
bbx install --browser arc
bbx install --all
bbx doctor
bbx status
bbx restart
bbx update
bbx update check
bbx update status
bbx logs
bbx tabs
bbx tab-activate <tabId>
bbx skill
bbx uninstall
```

Use these first when Browser Bridge is not connected, the wrong tab is routed,
or you want to see the available runtime presets. `bbx install` detects the
extension in supported browsers and refreshes existing native registrations.
If nothing is detected, it falls back to Chromium on Linux or Chrome on
macOS/Windows. Use `--browser` to select Chrome or a specific channel such as
`chrome-beta`, `chrome-dev`, `chrome-canary`, or `chrome-for-testing`. Edge, Brave,
Chromium, Arc, Vivaldi, and Opera also have targets. Use `--all` to register all
targets regardless of detection. For a custom browser user-data directory, use
`bbx install --browser chrome --user-data-dir "/absolute/path/to/browser-data"`.

Installation target names and runtime browser selectors are different. Chrome
channels normally identify as `chrome` at runtime. When several channels are
open, select a connection with `--extension <connectionId>` from
`connectedExtensions` in `bbx call health.ping`. Do not assume `--browser chrome-canary` selects
a live Canary connection.

Use `bbx tabs` to preview tabs in the enabled window, then
`bbx tab-activate <tabId>` to bring one of them to the foreground when the
wrong tab is routed. The tab ID must be an integer from `bbx tabs` output.

Use `bbx tabs 'release notes'` or `bbx call tabs.list '{"query":"example.com/docs"}'`
to find a tab by a case-insensitive literal substring of its title or URL.
Several words form one phrase, joined by single spaces: `bbx tabs ARVO SharePoint`
does not match the title `ARVO | SharePoint`, because the words are not searched
separately. Counts and offsets apply to matches only. Keep the same query on
subsequent pages.

The preview shows up to 30 tabs and reports total, returned, and omitted counts
in `pagination`. MCP tab discovery also defaults to 30 tabs. Follow
`pagination.nextOffset` until it is null before concluding a requested URL is
not open. Raw `bbx call tabs.list` still returns all tabs by default. For bounded pages use
`bbx call tabs.list '{"limit":25,"offset":10}'`, then follow `pagination.nextOffset`
until it is null. Limits are 1 to 100; offset alone uses a page size of 30.
Pages put working or active tabs first. Tab changes between requests can shift
offsets, so rediscover before acting on a tab.

With multiple browser profiles connected, choose a connection before listing or
acting on tabs. `bbx call health.ping` returns connection IDs in
`connectedExtensions`. Reuse the selected ID and tab ID on each raw call:

```bash
bbx call --extension <connectionId> tabs.list '{}'
bbx call --extension <connectionId> --tab <tabId> page.get_state '{}'
bbx call --profile <profileLabel> --tab <tabId> page.get_text '{}'
bbx batch '[{"method":"page.get_state","extensionId":"<connectionId>","tabId":123}]'
```

`profileLabel` is the generated `profile_...` value that `health.ping` lists for
each connection. It is not the Chrome profile name, but unlike the connection ID
it survives a reconnect. `--browser` takes the listed `browserName`. Both work
only when they uniquely match a connection. Tab IDs
are profile-local, so `--tab` alone cannot select a profile. Ambiguous calls
fail before reaching a page. Never disable unrelated windows to fix routing,
and rediscover connection IDs after a reconnect. Unscoped MCP `tabs.list`
discovers tabs across enabled profiles automatically. Its default page has up to
30 matches, including in `browser_call` data mode. On a partial result, counts
include only profiles that were listed successfully. Check the profile or
destination errors before treating a missing match as evidence that a tab is
closed. CLI calls require an explicit selector when more than one connection matches.

Generated profile labels persist across browser restarts. Existing session labels
are migrated automatically. Labels do not grant access, and connection IDs still
need rediscovery after reconnecting.

`bbx uninstall` removes native host manifests, Browser Bridge runtime files,
and managed MCP/skill installs from the local machine. It takes no arguments.

`bbx doctor` is consolidated but intentionally local-only: it checks local
transport/authentication, native host manifests, extension/profile connections,
enabled-window active-tab routing, protocol versions, debugger/capture state,
daemon metrics, process-local recovery telemetry, setup status, and recent
redacted event metadata. Recovery output is limited to fixed category counters,
rates, timestamps, and active-loop flags; it contains no page data, URLs,
selectors, payloads, error text, or internal grouping identifiers. Configured
remotes are counted but reported as `not_probed_local_only` with credentials
`unverified`; use `bbx remote test <name>` for an explicit remote probe. Doctor
does not include page content, expressions, storage/form values, network
secrets, authentication tokens, or full request payloads.

Use `bbx restart` when you want to force the local daemon and running Browser
Bridge MCP servers to reload after a CLI update, or recover from a stuck local
bridge process. MCP servers exit cleanly so their owning agents can relaunch the
current installed version.

For npm installations, upgrade with `npm install -g @browserbridge/bbx@latest`,
then run `bbx restart`. The npm version does not constrain the native version.
Exact native selectors such as `BBX_VERSION=2.2.2` remain pinned.

The native updater discovers versioned GitHub releases without a separate feed.
The newest installed extension selects the `major.minor` line; extension
reconnects and periodic daemon checks install the latest stable patch in that
line. `bbx update status` reports configuration and integrity.
`bbx config set auto-update off` disables automatic updates.

For an immediate manual update, run `bbx update`, then `bbx restart` if the
result reports `restartRequired: true`. The bare command defaults to `apply`,
ignores the automatic check throttle, and works with automatic updates off.
Use `bbx update check` to check without installing.

Existing binaries with an unconfigured updater need a one-time manual native
upgrade to a release containing this support. Updating the extension alone does
not upgrade them. See [native CLI](./native-cli.md#automatic-native-updates).

When upgrading from a Browser Bridge version that predates coordinated MCP
restart, restart the agent once. MCP processes launched afterward register for
future `bbx restart` requests automatically.

## Inspect the page

```bash
bbx call page.get_state
bbx dom-query main
bbx describe .hero
bbx text .hero-title 1000
bbx html .hero
bbx attrs .hero id,class,data-state
bbx a11y-tree 80 4
```

These commands are usually enough to understand what rendered without dumping a
large screenshot or the whole DOM.

`dom.query` responses include `registrySize` and may include `_registryPruned:
true` when older element refs were evicted. If you see that flag, re-query
instead of reusing old refs.

## Inspect styles and layout

```bash
bbx styles .hero display,gap,padding,margin
bbx matched-rules .hero
bbx box .hero
bbx call layout.hit_test '{"x":640,"y":280}'
```

Use `styles` and `box` together when a layout bug is unclear. `matched-rules`
currently returns only the element ref, class list, and inline style; despite the
legacy name, it does not inspect stylesheet rules, specificity, or cascade order.

## Read runtime state

```bash
bbx console error
bbx network 20
bbx page-text 4000
bbx storage local authToken featureFlag # key/presence metadata only
bbx storage indexeddb                   # IndexedDB metadata per frame, never records
bbx call sensitive.read '{"source":"local_storage","key":"authToken"}'
bbx perf
bbx eval 'window.location.href'
```

Use `sensitive.read` only when the exact value is necessary. It is sequential,
non-retryable, logged as Sensitive access, and returns the value whole or fails
without a partial result. `bbx perf` is a raw CDP counter point sample with
browser-defined names and units, not Web Vitals or a Browser Bridge page-load
measurement. Reach for `eval` only when structured reads are not enough.

## Navigate and interact

```bash
bbx navigate https://example.com
bbx reload
bbx back
bbx forward
bbx click button[type="submit"]
bbx type input[name="email"] person@example.com
bbx press-key Enter
bbx cdp-press-key --tab 123 Escape
bbx hover .menu-trigger
bbx call input.scroll_into_view '{"target":{"selector":".menu-trigger"}}'
bbx call input.click '{"target":{"selector":"button[type=submit]"},"executionMode":"cdp"}'
bbx call page.wait_for_load_state '{"url":"/complete","urlMatch":"contains","waitForLoad":false}'
bbx scroll 800
bbx resize 1440 900
```

Use `input.scroll_into_view` before a hover, click, or capture when the target
is off-screen or inside a nested scroller.

Targeted click, focus, type, fill, press-key, checked-state, option-selection,
hover, and drag calls reject missing, hidden, disabled, inert, ambiguous, or
obscured targets with structured errors, and return target-resolution plus
DOM/CDP execution metadata. `cdp_press_key` and `scroll_into_view` use separate
contracts. `executionMode` accepts `dom` or `cdp` and defaults to `dom`; CDP
supports click, hover, drag, type, and fill. This is separate from
`input.fill.mode` (`auto`, `setter`, `keystrokes`), which chooses the DOM fill
strategy. Stale recovery remains off by default; advanced callers can opt into
one strict same-document recovery with `recoverStale: true`. Recovery fails with
`ELEMENT_AMBIGUOUS` and `reason: "scan_incomplete"` rather than accepting a
match when more than 100 same-tag candidates prevent proof of uniqueness.

Always verify after input. Browser Bridge can report that an event was
dispatched, but it cannot generically guarantee the application accepted the
intended state change.

Explicit dialog handling also uses the raw path:

```bash
dialog_json=$(bbx call page.handle_dialog '{"action":"inspect"}')
dialog_id=$(printf '%s' "$dialog_json" | jq -r '.result.dialogId')
bbx call page.handle_dialog "$(jq -cn --arg id "$dialog_id" '{action:"dismiss",expectedDialogId:$id}')"
```

Never auto-accept or auto-dismiss. `expectedDialogId` is checked just before
dispatch, but Chrome cannot atomically bind the command to it; inspect again on
`DIALOG_ACTION_CONFLICT` instead of replaying the action.

## Patch the live page

```bash
bbx patch-style .hero gap=24px padding=32px
bbx patch-text .hero-title "Preview heading"
bbx patches
bbx rollback <patchId>
```

Patches keep rollback records in the current document. Use them to prove a fix
visually before editing source, then roll them back. Disabling access or
switching the enabled window triggers best-effort rollback; navigation/document
replacement invalidates page-side patch IDs. `patch.commit_session_baseline`
keeps current live changes while discarding their rollback history; it does not
write source or create a persistent browser session.

## Use the raw RPC path

Shortcuts cover the common cases. For exact methods or advanced parameters:

```bash
bbx call dom.query '{"selector":".card","maxNodes":5}'
bbx call --tab 123 page.get_state
bbx call input.scroll_into_view '{"target":{"selector":"[data-testid=\"checkout-summary\"]"}}'
bbx screenshot --format webp --quality 80 '#hero' ./tmp/hero.webp
bbx call screenshot.capture_full_page '{"format":"jpeg","quality":75}'
bbx call --tab 123 cdp.dispatch_key_event '{"key":"Escape"}'
bbx page.get_state
bbx batch '[{"method":"page.get_state"},{"method":"page.get_console","params":{"level":"warn"}}]'
```

`bbx call` prints the bare result on success. On failure it writes
`CODE: message` to stderr, exits 1, and prints `{ok, error, recovery}`. `meta`
appears only for warnings, truncation, continuation hints, a non-current
protocol version, or the tab a call without `tabId` ran in. Shortcuts print
`{ok, summary, evidence}` and `timing`, omitting zero `preparationMs` and
`queueMs` and `scheduled: false`. They add `transportTokens` when the raw
result exceeds 250 transport units. The bridge counts one unit per four
serialized UTF-8 bytes, rounding up once for the entire payload, including
inline image data. `token_budget` uses the same units.

Use `bbx call` when you need the full protocol surface. Use `bbx batch` when
you want up to 20 parallel reads with one CLI round trip. Batch preserves call
order, executes at most five calls concurrently, and rejects clears, navigation,
input, patches, interception changes, tab mutations, and sensitive reads.

Each batch item has `method`, `tabId`, `ok`, `summary`, `evidence`, and
`durationMs`. `approxTokens` estimates the final item's text with the offline
`o200k_base` tokenizer. It excludes the counter itself and the enclosing array.
Private results omit the estimate. Failed items add `error` and `recovery`.
`response` holds the raw result only when `evidence` is a bounded view of it,
such as long page text or large DOM and accessibility reads. `meta` appears
only for warnings, truncation, continuation hints, or the tab a call without
`tabId` ran in.

Activity shows estimated result text tokens for CLI and MCP calls. For CLI
shortcuts it measures the printed summary and evidence. For MCP it measures
compact JSON containing the text blocks, structured content and any error
flag, before adding the estimate itself. MCP reports `deliveredTokens` and
`tokenEstimate: "o200k_base"` above 1,000 estimated text tokens. A client
may pass only part of the result to a model. Provider billing also depends
on the model and the rest of the conversation.

Inline screenshots use a separate `estimatedImageTokens` estimate:
`ceil(width / 32) × ceil(height / 32)`, capped at 1,536 per image, using
captured pixels. The estimate is omitted when dimensions are unknown.
Saved files and artifact references have no inline image cost. Encoded
image data and binary chunks from artifacts and recording journals are
excluded from text estimates.
Those bytes can still use model context if a client sends them as text.

The Activity chart counts only reported text estimates. Image estimates
appear separately and transport units are in the call details. Older
clients, internal reads and failed deliveries can leave gaps. Each connection
tracks up to 128 pending reports for up to ten minutes. A busy bridge can
drop reports to keep browser requests moving. If MCP replaces an oversized
single result with an error, Activity counts the error text. Discarded batch
items receive no estimate.

Activity excludes sensitive reads, page evaluation, WebMCP and dialog
contents from result estimates. Dialog diagnostics use redacted fields.

Both commands accept `--preset quick|normal|deep` to apply the shared budget
presets (the same ones the MCP server exposes and `bbx skill` lists). A preset
only fills gaps such as `maxNodes`, `maxDepth`, `textBudget`, or `limit`;
explicit params in the JSON always win:

```bash
bbx call --preset quick dom.query '{"selector":".card"}'
bbx batch --preset deep '[{"method":"page.get_state"},{"method":"dom.query","params":{"selector":"main","maxNodes":50}}]'
```

`page.get_console` and `page.get_network` also return `dropped` when hot pages
overflow their 200-entry buffers.

The `bbx network` shortcut reads low-cost fetch/XHR instrumentation. Entries are
in capture order and contain `method`, `url`, `status`, `duration`, `type`, `ts`,
and `size`. For all-resource metadata, explicitly arm CDP before reproduction:

```bash
bbx call page.get_network '{"source":"cdp","capture":"start"}'
# reproduce the issue
bbx call page.get_network '{"source":"cdp","capture":"read","limit":50}'
bbx call page.get_network '{"source":"cdp","capture":"stop"}'
```

This holds debugger ownership and is more expensive. CDP results expose capture
state and bounded resource/redirect/failure metadata, redact credentials,
fragments, and query values from URLs, and exclude bodies, cookies,
authorization values, and complete headers.

Export a HAR during the same explicitly armed capture:

```bash
bbx call page.get_network '{"source":"cdp","capture":"start"}'
# reproduce the issue
bbx har --limit 100 --url-pattern /api/ ./tmp/reproduction.har
bbx call page.get_network '{"source":"cdp","capture":"stop"}'
```

`bbx har` never starts, stops, or clears capture. Its `--delivery` option accepts
`auto` (default), `inline`, or `artifact`; output must end in `.har`. The command
uses the same connected client to download an owner-scoped artifact, verifies
its length and SHA-256 plus the HAR structure, deletes it, and atomically writes
the result on the CLI host. Artifact descriptors have a five-minute lifetime
and expose no browser-host path.

The metadata-only HAR keeps sanitized hosts, paths, and query names while
removing credentials/fragments and redacting query values. It contains no
headers, cookies, bodies, or authorization data. Unsupported sizes and
send/wait/receive timing phases are `-1`; observed redirects, failures, cache,
and service-worker state remain in entry metadata. Inline bounds remove whole
oldest entries. Check `truncation`, `dropped`, `abandoned`, and `inflight`: the
latter is unfinished activity and is not exported as an entry.

## Intercept network requests

```bash
bbx intercept add '*/api/search*' --respond '{"results":[]}' --status 200
bbx intercept add '*/tracker.js*' --block
bbx intercept list
bbx intercept remove <ruleId>
bbx intercept clear
```

`bbx intercept add <urlPattern>` registers a request interception rule through
the CDP Fetch domain. The pattern must match the whole request URL, including
the origin and query string, and is case-sensitive: `*` matches any run of
characters and `?` matches at most one, so a bare path such as `/api/search`
matches nothing. Wrap a path in `*` to match it on any origin and with any query.
Without options the action is `continue` (observe the
request without changing it). `--block` fails matching requests, and
`--respond <body>` fulfills them locally with the given body plus an optional
`--status <code>` (100-599, default 200). Each option may be given at most
once. All four subcommands accept `--tab <id>` before the subcommand arguments
to target a specific tab.

`bbx intercept list` returns the active rule IDs and patterns;
`bbx intercept remove <ruleId>` deletes one rule; `bbx intercept clear`
removes every rule and disables interception. Interception holds debugger
ownership on the tab while any rule is active, so clear rules when the
reproduction is done. All rules on a tab expire 10 minutes after the last one
was added.

A fulfilled response has only the headers you give it. When the page calls an
API on another origin, include the CORS headers the real API would send, or the
browser blocks the response. Pass headers through the raw method:

```bash
bbx call network.intercept.add '{"urlPattern":"https://api.example.com/users*","action":"fulfill","statusCode":200,"body":"[]","headers":{"Content-Type":"application/json","Access-Control-Allow-Origin":"https://app.example.com"}}'
```

## Investigate efficiently

When the task is open-ended, treat CLI inspection as a structured-first
investigation loop:

```bash
bbx batch '[
  {"method":"page.get_state"},
  {"method":"dom.query","params":{"selector":"main","maxNodes":20,"maxDepth":4,"textBudget":600}},
  {"method":"page.get_text","params":{"textBudget":4000}}
]'
```

Add `styles.get_computed`, `layout.get_box_model`, `page.get_console`, or
`page.get_network` only when they directly help answer the question. Escalate
to screenshots after that, not before.
