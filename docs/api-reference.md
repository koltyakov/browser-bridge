# CLI and Wire API Reference

Browser Bridge exposes browser methods through the Go CLI, MCP server, and
authenticated daemon wire protocol. The npm package bootstraps and launches
the Go executable; it does not export a JavaScript client API.

For host-side code orchestration, the native CLI exports a dependency-free
[Code Mode adapter](./code-mode.md) with generated parameter types. It delegates
to the host's existing `browser_call`; it does not replace the Go runtime.

If you are setting up Browser Bridge for normal end-user agent usage, start with
[quickstart](./quickstart.md) or [manual setup](./manual-setup.md) instead.

## Raw CLI calls

```bash
npm install -g @browserbridge/bbx
bbx call health.ping '{}'
bbx protocol describe dom.query
```

Discover connections and tabs, then reuse the selected connection ID and tab ID:

```bash
bbx call tabs.list '{}'
bbx call --extension '<connection ID>' --tab 123 --preset quick dom.query '{"selector":"h1","maxNodes":5}'
```

`bbx call` prints the raw bridge response. Shortcuts such as `bbx dom-query`
print `{ok, summary, evidence}`. For automation, parse JSON stdout and check
`ok`; keep diagnostics on stderr separate. Use `bbx batch` for independent
reads and `input.perform` for ordered browser actions. See [CLI guide](./cli-guide.md).

## Searchable RPC discovery

```sh
bbx call protocol.describe '{"query":"fill editable","limit":5}'
bbx call protocol.describe '{"query":"read","group":"session","limit":5,"offset":0}'
bbx call protocol.describe '{"method":"input.fill"}'
bbx protocol.describe '{"query":"input.fill","limit":1}'
```

The last form searches the local executable's catalog without a browser or daemon.

Search matches literal case-insensitive terms against trusted method names,
descriptions and groups. Exact names rank first. `limit` is 1..20, default 5;
follow `pagination.nextOffset`. Queries are nonblank and at most 256 UTF-8 bytes.
Search returns generated RPC signatures and the `browser_call` invocation name,
not executable code or invented host tool paths. An exact method read adds its
input schema and an example when one is maintained. Group indexes omit schemas
and signatures.

Signatures come from `BridgeMethodParams` in `protocol/types.ts` and the
parameter selection in `protocol/src/registry.ts`. Generation fails if any
method or exposed parameter lacks a canonical type binding. This describes the
current Go runtime, not proof that an older connected extension implements a
method.

## Runtime capability discovery

```sh
bbx call --extension '<connection ID>' --tab 123 protocol.capabilities \
  '{"executionMode":"cdp","frameId":0,"calls":[{"method":"input.fill"},{"method":"input.type","params":{"clear":false,"submit":false}}]}'
```

Request 1..32 calls. `executionMode` defaults to `dom`; each call may override it.
`frameId` defaults to the top document, 0. For child-frame actions, continue to
use frame-owned refs or the ordinary locator routing. Discovery does not add a
new frame-targeting option to action methods.

Results include the selected tab, frame, activity, grant/settings revision and
an operation status with an explicit reason:

- `available` means eligible under the observed restrictions, not action success.
- `unavailable` reports a known blocker, such as inactive native keyboard input,
  native iframe input, a disabled policy, or an unavailable browser API.
- `unknown` means discovery could not establish support, for example a failed
  frame probe, target-dependent auto mode, or a sequence needing per-step checks.

The snapshot is advisory and can become stale immediately. It does not validate
all arguments, target actionability, staged handles or resource ownership.
Dispatch still checks access, activity, frame support and operation-specific
conditions. Discovery never grants access, changes the working-tab lease,
activates a tab, injects content modules, attaches a debugger, or runs a requested
operation. It may execute a bounded, content-free feature probe in an already
authorized frame. A revoked or changed grant invalidates the snapshot.

On MV3 restart, a debugger attachment may outlive its coordinator. Recovery
resets such a session only after a read-only command proves this extension
still owns it. Another debugger's attachment is neither detached nor adopted;
input is not replayed.

If Chrome detaches during a debugger command, BBX releases that tab's queue
without waiting for the command timeout. An in-flight action can already have
taken effect: `REQUEST_CANCELED` carries `outcomeUncertain: true`. Inspect the
page before retrying. Requests already queued for that session cannot reattach
after the user cancels it.

## Daemon wire protocol

The Go transport implementation lives in `internal/bridge/client.go` and
`wire.go`. Canonical message types live in [`protocol/types.ts`](../protocol/types.ts).
Messages are newline-delimited JSON over the configured local socket, TCP
connection, or Windows named pipe. Native Messaging uses a separate four-byte
little-endian length prefix between Chrome and the native host.

Register an agent before sending requests. The following shows message shapes;
replace the credential placeholder with the configured agent token:

```json
{"type":"register","role":"agent","clientId":"my-tool-session","authToken":"<agent credential>"}
```

Wait for `{"type":"registered","role":"agent"}` before sending an
`agent.request`. Use a unique request ID and correlate it with the response ID.
The wire field is `tab_id`; CLI and MCP adapters accept their documented tab selectors.

```json
{
  "type": "agent.request",
  "request": {
    "id": "req_health_1",
    "method": "health.ping",
    "params": {},
    "tab_id": null,
    "meta": {"protocol_version": "1.14", "token_budget": null}
  }
}
```

The example version is illustrative; use the installed runtime's major-minor
version. A successful response has this shape (result fields vary by method):

```json
{
  "type": "agent.response",
  "response": {
    "id": "req_health_1",
    "ok": true,
    "result": {"daemon": "ok", "extensionConnected": false},
    "error": null,
    "meta": {}
  }
}
```

Failures set `ok: false`, `result: null`, and an `error` object containing
`code`, `message`, optional `details`, and optional `recovery`. Transport loss
or timeout after dispatch does not establish whether a mutation happened.
Inspect postconditions before sending it again; the Go client does not
automatically replay requests.

The optional `estimateId` on `agent.response` lets the CLI and MCP server
report the final result size to Activity. A client can ignore it. After
successfully writing an eligible result, the client can send one message on
the same connection, using `estimateId` as `requestId`:

```json
{"type":"agent.estimate","requestId":"<estimateId>","estimatedTextTokens":85,"estimatedImageTokens":0}
```

Send only numeric estimates and the receipt. Use `o200k_base` for the
compacted text. Set `estimatedImageTokens` to zero when there are no inline
images or their dimensions are unknown. See the [CLI guide](./cli-guide.md#use-the-raw-rpc-path)
for the image formula, privacy exclusions and transport budget units.

### Local configuration

`BROWSER_BRIDGE_HOME` overrides the runtime data directory. Defaults are:

| Platform | Directory |
| --- | --- |
| macOS | `~/Library/Application Support/Browser Bridge` |
| Linux | `$XDG_DATA_HOME/browser-bridge`, or `~/.local/share/browser-bridge` |
| Windows | `%LOCALAPPDATA%\Browser Bridge` |

macOS and Linux default to `bridge.sock` inside that directory. Windows defaults
to TCP at `127.0.0.1:9223`; an explicit bridge home without a TCP override uses
an isolated named pipe. `BBX_TCP_PORT` selects TCP; `BBX_TCP_HOST` defaults to
`127.0.0.1`. Agent credentials come from `BBX_AUTH_TOKEN`, `BBX_AUTH_TOKEN_FILE`,
or `daemon.auth` in the bridge home. The native host uses a separate extension
credential. See [remote access](./remote-proxy.md) for configured remote destinations.

## Available methods

Every method, grouped by domain. Parameters live in
[`protocol/src/registry.ts`](../protocol/src/registry.ts) and in
`bbx protocol describe <method>`.

### System

| Method                      | Description                                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------------- |
| `access.request`            | Request Browser Bridge access for the focused window. Do not repeat while access is pending       |
| `access.wait_for_change`    | Wait up to 25 seconds for a user access-setting revision change, without replaying an action      |
| `protocol.describe`         | Return compact method or registry-group parameters and metadata locally                           |
| `protocol.capabilities`     | Advisory eligibility for 1..32 calls under the selected tab, mode, frame and grant                |
| `skill.get_runtime_context` | Return runtime method groups, budgets, and limits                                                 |
| `setup.get_status`          | Return MCP and skill setup status                                                                 |
| `setup.install`             | Install or uninstall MCP or skill integration targets                                             |
| `log.tail`                  | Tail recent bridge log entries                                                                    |
| `health.ping`               | Check daemon, extension, and access-routing health                                                |
| `daemon.metrics`            | Daemon health and performance metrics                                                             |

### Tabs

| Method          | Description                                       |
| --------------- | ------------------------------------------------- |
| `tabs.list`     | List tabs in the enabled window; `query` filters title or URL before `limit` and `offset` |
| `tabs.create`   | Create a background tab in the enabled window; `active` defaults to `false`. Closes after `idleTtlMs` (default 15 minutes) without agent requests; `0`, for tabs the user asked for, never closes |
| `tabs.close`    | Close a tab in the enabled window                 |
| `tabs.activate` | Bring a tab to the foreground in the enabled window |

Targeting a tab does not activate it. Reads, input, navigation, and screenshots can run in background tabs while the user works elsewhere. Agents activate a tab only when the user asks, or when a step needs the tab in front, such as an SPA that ignores input while hidden. They note the active tab before switching and switch back when the step is done. If the user switches tabs in the meantime, agents leave focus where the user put it and do not take it back. These rules apply to `tabs.activate`, `active:true`, and equivalent focus APIs. `working:true` in `tabs.list` identifies routing, not ownership or foreground focus.

The side panel's **Allow switching active tabs** setting (`allowSwitchingActiveTabs`, on by default) controls whether agents may bring user tabs forward at all. When it is off, `tabs.activate` on a background user tab fails with `ACCESS_DENIED` and `details.reason=policy_setting_disabled` before anything is dispatched. Agents can still activate tabs they created, open a new tab with `active:true`, and call `tabs.activate` on the tab that is already active to move their working tab there. An agent can also switch back to the tab that was active before its own switch, if the user has not changed tabs since. Any user tab change, even back to the agent's tab, cancels that return. The extension keeps this in memory only, so a service-worker restart also cancels it. Agents should switch back before closing the tab they brought forward.

### Page

| Method                    | Description                                                              |
| ------------------------- | ------------------------------------------------------------------------ |
| `page.get_state`          | Get URL, title, origin, and ready-state for the active page              |
| `page.evaluate`           | Evaluate JavaScript in the page context                                  |
| `page.get_console`        | Read buffered console output and error stacks; optionally resolve them through source maps |
| `page.handle_dialog`      | Inspect or explicitly act on the current JavaScript dialog               |
| `page.wait_for_load_state` | Wait for truthful tab-complete state and/or an event-aware URL condition |
| `page.get_storage`        | Read local/session storage keys or IndexedDB metadata; never values |
| `page.get_text`           | Read bounded visible text from the page                                  |
| `page.extract_content`    | Extract bounded semantic page content as text or Markdown without returning source HTML |
| `page.get_network`        | Read buffered fetch/XHR activity or explicitly manage bounded all-resource CDP capture |

### Sensitive

| Method           | Description                                              |
| ---------------- | -------------------------------------------------------- |
| `sensitive.read` | Deliberately read one exact local/session storage value, or one captured CDP response body or IndexedDB record (gated by `allowResponseBodyReads` or `allowIndexedDBReads`, respectively) |

### Network

| Method                    | Description                                                              |
| ------------------------- | ------------------------------------------------------------------------ |
| `network.export_har`      | Export bounded captured network evidence as a HAR 1.2 document, inline or as a daemon-owned artifact |
| `network.intercept.add`   | Add a request interception rule (CDP Fetch domain)                       |
| `network.intercept.remove` | Remove a request interception rule by ID                                |
| `network.intercept.list`  | List active interception rules                                           |
| `network.intercept.clear` | Remove all interception rules and disable interception                   |

Fetch/XHR and console buffers originate in the inspected page's MAIN world.
Their responses include `provenance: "page_main_world"` and
`integrity: "untrusted"`; entries are schema-filtered and bounded, but a page
can still forge telemetry about itself. Request interception accepts at most 32
rules per tab, with a 2,048-character URL pattern, 256 KiB body, 64 headers,
8 KiB per header value, and 64 KiB of headers in total.

### Navigation

| Method                  | Description                          |
| ----------------------- | ------------------------------------ |
| `navigation.navigate`   | Navigate the current tab to a URL    |
| `navigation.reload`     | Reload the current tab               |
| `navigation.go_back`    | Navigate backward in tab history     |
| `navigation.go_forward` | Navigate forward in tab history      |

### DOM

| Method                      | Description                                                              |
| --------------------------- | ------------------------------------------------------------------------ |
| `dom.query`                 | Query a DOM subtree and return compact node summaries                    |
| `dom.baseline.create`       | Create a short-lived compact semantic DOM baseline for later comparison  |
| `dom.baseline.compare`      | Compare the current DOM with a retained semantic baseline                |
| `dom.baseline.describe`     | Describe a retained semantic DOM baseline and its scope                  |
| `dom.baseline.release`      | Release a retained semantic DOM baseline                                 |
| `dom.describe`              | Describe one element by elementRef                                       |
| `dom.get_text`              | Read bounded text for one element                                        |
| `dom.get_attributes`        | Read selected attributes for one element                                 |
| `dom.wait_for`              | Wait for a selector or text condition in the DOM                         |
| `dom.find_by_text`          | Find elements by visible text                                            |
| `dom.find_by_role`          | Find elements by ARIA role and optional name                             |
| `dom.get_html`              | Read inner or outer HTML for one element                                 |
| `dom.get_accessibility_tree` | Read a depth-limited accessibility tree with optional compact or interactive filtering |

#### Scoped DOM outline search

The default CDP source is unchanged. With `source: "dom"`, opt into a
document-local outline or tree using `scope: "auto"`, `"modal"`, `"main"` or
`"document"`. Auto chooses one visible modal dialog, otherwise one visible main.
Multiple candidates, missing requested landmarks, or incomplete scope discovery
fall back to the document with an explicit `scope.fallbackReason`. A plain
non-modal dialog does not hide the rest of the page. Main scope excludes global
header controls outside main.

An explicit `selector` overrides scope and retains existing selector routing,
including routing to a matching child frame. An explicit scope or selector searches
only its resolved document. With neither, `find` searches child frames too; matches
across frames take priority over context under one `maxNodes` budget (minimum 1 for search).

```json
{
  "source": "dom",
  "scope": "auto",
  "find": "Save profile",
  "context": 1,
  "maxNodes": 30,
  "maxDepth": 6
}
```

`find` is a literal, case-insensitive substring of an eligible node's role or
accessible name, not a regex, selector or search of input values. It must be
nonblank and at most 200 characters. `context` requires `find`, defaults to 1,
and accepts 0 through 3. Zero returns only matching nodes; otherwise include
that many semantic siblings on each side plus ancestors. Context never searches
outside scope. Matching nodes take priority when the result budget is exhausted.
Tree nodes identify matches with `matched`; text outlines append `[match]`.

Opt-in responses include `scope`, optional `search`, and `completeness`.
`scope.boundary` is `"document"` with `frameId` for one document, or `"tab"` for
a merged search, where `scope.scanned` totals the frames that answered.
Unreadable frames appear in `incompleteFrames`.
Scope discovery and outline traversal are each capped at 20,000 candidates.
Existing node/depth limits still apply. Search counts are observed counts, not
exact totals when incomplete. Never treat zero matches as proof of absence when
`completeness.complete` is false.
Name inspection is bounded to 2,000 source characters with bounded label
references; reaching that limit adds `nameLimit`, even when the displayed name
is shorter. A separately returned scope root reserves one of the 5,000 reference
slots, so a capacity-sized result may contain 4,999 nodes plus that root.

Compact CLI and MCP results retain this metadata in `evidenceMeta`. Formatter
clipping adds `deliveryLimit` and updates delivered counts rather than claiming
complete evidence. MCP text clipping keeps whole lines and actionable refs.
If an explicit bridge token budget cannot hold the scoped result, the bridge
returns `RESULT_TOO_LARGE` instead of generically shrinking refs or completeness
metadata. Narrow the read or increase the budget.
These reads create no `dom.baseline.*` handle; outline snapshots, below, are
separate.

#### DOM outline deltas

Every `source: "dom"` read returns a `snapshotId`. Pass it as `since` on the
next read of the same tab with the same `selector`, `scope`, `find`, `context`,
`maxNodes`, `maxDepth` and `interactiveOnly`. The response has a new
`snapshotId` and one of three shapes:

| Shape | Meaning |
| --- | --- |
| `unchanged: true` | Nothing in the outline changed; the earlier lines and refs still apply. |
| `delta: {added, changed, removed, removedFrames?}` | `added` and `changed` are ordinary outline lines (nodes with `format: "tree"`), in document order. `removed` lists refs. Child-frame lines sit under their `- iframe [frame N]` line, as in a full read. `removedFrames` lists child frames whose earlier lines are all gone; their current lines are in `added`. |
| Full outline plus `deltaUnavailable` | No usable base. See the reasons below. |

A line is changed when its role, name, states, depth, parent or position among
its siblings changed. `count` is always the number of lines in the current
outline.

| `deltaUnavailable` | Cause |
| --- | --- |
| `navigated` | The base belongs to another document: the page navigated or reloaded, or the ID came from another tab. |
| `expired` | The base is older than five minutes, or unknown to the extension. |
| `evicted` | A tab keeps four snapshots; this one was the oldest. |
| `scope_changed` | Different read params, a different scope root (such as a modal opening under `scope: "auto"`), or a selector that now matches in another frame. |
| `base_truncated` | The base or this read hit `maxNodes` or the scan limit, so a delta would report lines crossing the cut. |
| `refs_pruned` | The element registry dropped refs since the base. |
| `delta_too_large` | The delta would cost more than about 60% of the outline. |

Snapshots stay in the page's content script, one store per frame document, as
refs and line hashes; no page text is retained. Navigation discards them, and
ending window access clears them. A `since` from another tab never reaches a
content script. Comparisons walk the current outline so changes to computed
visibility and control state are included even without a DOM mutation.

`input.perform` accepts `dom.get_accessibility_tree` as a step (always
`source: "dom"`), so an action and the resulting delta take one call:

```json
{
  "returnLastResult": true,
  "steps": [
    { "method": "input.click", "params": { "target": { "role": "button", "name": "Add" } } },
    { "method": "dom.get_accessibility_tree", "params": { "since": "ol_k3v9x2m4q8w1" } }
  ]
}
```

A result without `snapshotId` comes from an extension that predates snapshots;
read the full outline as before.

### Layout and styles

| Method                    | Description                                                              |
| ------------------------- | ------------------------------------------------------------------------ |
| `layout.get_box_model`    | Read the box model for one element                                       |
| `layout.hit_test`         | Resolve the topmost element at a viewport point                          |
| `styles.get_computed`     | Read requested computed styles; omission returns display, position, width, height, and color |
| `styles.get_matched_rules` | Read element classes and inline style context (not stylesheet cascade data) |

### Viewport

| Method            | Description                              |
| ----------------- | ---------------------------------------- |
| `viewport.scroll` | Scroll the document, an explicit target, or a dominant nested container; ambiguous panels require a target |
| `viewport.resize` | Resize or reset the tab viewport         |

### Input

| Method                  | Description                                                              |
| ----------------------- | ------------------------------------------------------------------------ |
| `input.click`           | Actionability-check and click an element through DOM or optional CDP input; `holdMs` keeps the button pressed |
| `input.focus`           | Actionability-check and focus an element through DOM input               |
| `input.type`            | Actionability-check and type through DOM or optional CDP text input      |
| `input.fill`            | Fill an editable target using a DOM strategy or optional CDP text input; verify afterward |
| `input.press_key`       | Send a key press to the page or an element through DOM or optional CDP input; `holdMs` keeps the key down |
| `input.set_checked`     | Set checkbox or radio checked state                                      |
| `input.select_option`   | Select options in a select element                                       |
| `input.hover`           | Actionability-check and hover through DOM or optional CDP pointer input  |
| `input.drag`            | Actionability-check and drag through DOM or optional CDP pointer input   |
| `input.touch`           | Press 1-10 touch points at the same time (chords, taps, swipes, pinches) |
| `input.perform`         | Run ordered input, wait, and bounded read steps in one call, with optional final evidence |
| `input.scroll_into_view` | Scroll an element into the visible viewport                             |

### Capture

| Method                        | Description                                       |
| ----------------------------- | ------------------------------------------------- |
| `screenshot.capture_region`   | Capture a screenshot of a viewport region         |
| `screenshot.capture_element`  | Capture a screenshot of one element               |
| `screenshot.capture_full_page` | Capture a full-page screenshot beyond the viewport |

#### Visual baselines

| Method                        | Description                                                                             |
| ----------------------------- | --------------------------------------------------------------------------------------- |
| `screenshot.baseline.create`  | Opt-in scoped visual reference when DOM diffs are insufficient; memory-only, sequential |
| `screenshot.baseline.compare` | Exact Go comparison, context-expanded before/after evidence; sequential                 |
| `screenshot.baseline.release` | Idempotently release visual pixels; sequential                                          |

### Artifacts

| Method           | Description                                    |
| ---------------- | ---------------------------------------------- |
| `artifact.read`  | Read one bounded chunk from a daemon-owned artifact |
| `artifact.delete` | Delete one daemon-owned artifact              |

### Patch

| Method                          | Description                                                   |
| ------------------------------- | ------------------------------------------------------------- |
| `patch.apply_styles`            | Apply a reversible inline style patch                         |
| `patch.apply_dom`               | Apply a reversible DOM patch                                  |
| `patch.list`                    | List active reversible patches                                |
| `patch.rollback`                | Rollback one reversible patch                                 |
| `patch.commit_session_baseline` | Keep current document mutations and discard their rollback history |

### CDP

| Method                          | Description                                                  |
| ------------------------------- | ------------------------------------------------------------ |
| `cdp.get_document`              | Read the CDP DOM document tree                               |
| `cdp.get_dom_snapshot`          | Read a CDP DOM snapshot                                      |
| `cdp.get_box_model`             | Read a CDP box model for a node                              |
| `cdp.get_computed_styles_for_node` | Read CDP computed styles for a node                       |
| `cdp.dispatch_key_event`        | Dispatch a key press through Chrome DevTools Protocol input  |

### Performance

| Method                    | Description                                                              |
| ------------------------- | ------------------------------------------------------------------------ |
| `performance.get_metrics` | Read a raw Chrome/CDP counter point sample; names and units vary, and BBX measures no navigation window, LCP, CLS, or INP |

### Emulation

| Method             | Description                                                    |
| ------------------ | -------------------------------------------------------------- |
| `emulation.apply`  | Emulate device, network, CPU, locale, timezone, or geolocation |
| `emulation.status` | Applied emulation settings and pending cleanup                 |
| `emulation.reset`  | Remove the emulation settings this tool applied                |

### Files and downloads

| Method              | Description                                                                    |
| ------------------- | ------------------------------------------------------------------------------ |
| `files.stage`       | Stage file bytes on the browser machine in ordered chunks                      |
| `files.release`     | Release one staged file                                                        |
| `input.set_files`   | Assign staged files, or browser-machine `paths` (CDP), to a file input         |
| `input.paste_image` | Paste a staged PNG with trusted input; overwrites the clipboard, never retried |
| `download.resource` | Fetch a URL in the page context into a chunked artifact, up to 16 MiB          |
| `download.start`    | Start a browser-native download; returns a `downloadId`                        |
| `download.status`   | Progress of one download started by Browser Bridge                             |
| `download.pause`    | Pause that download                                                            |
| `download.resume`   | Resume that download                                                           |
| `download.cancel`   | Cancel that download                                                           |
| `download.release`  | Release a finished download handle; the file stays                             |

### Recording

| Method                   | Description                                                             |
| ------------------------ | ----------------------------------------------------------------------- |
| `session.start`          | Start a bounded recording; `bodies` needs the response-body setting     |
| `session.status`         | Recorder health, counters, and gaps                                     |
| `session.read`           | Page through recorded events with `cursor`; `waitMs` waits for new ones |
| `session.stop`           | Stop and drain a recording; evidence stays for five minutes             |
| `session.export`         | Stop, then export JSON or HTML as an artifact                           |
| `session.release`        | Stop and discard a recording                                            |
| `session.journal_read`   | Read a durable recording journal by its secret `journalId`              |
| `session.journal_delete` | Delete a durable recording journal                                      |

### WebMCP

| Method                | Description                                                               |
| --------------------- | ------------------------------------------------------------------------- |
| `webmcp.list_tools`   | Bounded top-document website tool summaries; optional query/pagination    |
| `webmcp.get_tool`     | Complete atomic schema by document/session-bound toolRef                  |
| `webmcp.execute_tool` | Exact-argument extension approval; never batched or automatically retried |

## Error codes

| Code                      | Retryable | Meaning                                           |
| ------------------------- | --------- | ------------------------------------------------- |
| `ACCESS_DENIED`           | No        | Browser Bridge is disabled for this window        |
| `EXTENSION_DISCONNECTED`  | Reads (3 s) | Extension not connected to daemon               |
| `TIMEOUT`                 | Reads (1 s) | Extension did not respond in time               |
| `CONTENT_SCRIPT_UNAVAILABLE` | No       | Page is restricted or cannot host the content script |
| `DOM_BASELINE_NOT_FOUND`  | No        | Baseline expired, was released/evicted, or does not exist |
| `DOM_BASELINE_INVALIDATED` | No       | Navigation, document, or access scope changed       |
| `DOM_BASELINE_QUOTA_EXCEEDED` | No     | Snapshot or retained-state quota was exceeded       |
| `ARTIFACT_NOT_FOUND`      | No        | Artifact is expired, deleted, missing, or owned by another client |
| `ARTIFACT_QUOTA_EXCEEDED` | No        | Artifact size or owner/global quota is exhausted |
| `ARTIFACT_TRANSFER_INVALID` | No      | Artifact chunk ordering, size, or checksum is invalid |
| `ELEMENT_STALE`           | No        | Element was removed from the DOM                  |
| `ELEMENT_AMBIGUOUS`       | No        | Multiple equally actionable targets matched       |
| `ELEMENT_NOT_ACTIONABLE`  | No        | Target is hidden, disabled, inert, or zero-sized   |
| `ELEMENT_OBSCURED`        | No        | Another element blocks the pointer target          |
| `ELEMENT_NOT_FOUND`       | No        | No element matched the target selector             |
| `INPUT_UNSUPPORTED`       | No        | Execution path does not support the input method   |
| `INPUT_INVALID_TARGET`    | No        | Target/control is incompatible with the input      |
| `INPUT_FOCUS_CHANGED`     | No        | Native text target lost focus before dispatch      |
| `INPUT_VALUE_REJECTED`    | No        | Field did not keep the filled value                |
| `EVALUATION_FAILED` | No | Expression threw in the page |
| `REQUEST_CANCELED` | No | Request canceled before it finished |
| `BRIDGE_BUSY` | Yes | Bridge at capacity; nothing was dispatched |
| `DAEMON_UNAVAILABLE` | Yes | Daemon not reachable; nothing was sent |
| `DIALOG_BLOCKED`          | No        | Native dialog blocked an action; inspect before responding or acting again |
| `DIALOG_NOT_OPEN`         | No        | No current dialog is observable                    |
| `DIALOG_ACTION_CONFLICT`  | No        | Dialog observation changed around dispatch         |
| `TAB_MISMATCH`            | No        | Tab closed or not found                           |
| `INVALID_REQUEST`         | No        | Malformed method or params                        |
| `INTERNAL_ERROR`          | Reads (1 s) | Unexpected extension-side error                 |
| `DAEMON_OFFLINE`          | No        | Daemon not running - start with `bbx-daemon`      |
| `CONNECTION_LOST`         | Yes       | Socket dropped mid-request - retry                |
| `BRIDGE_TIMEOUT`          | Yes (1 s) | Extension took too long - retry with simpler call |
| `NATIVE_HOST_UNAVAILABLE` | No        | Run `bbx doctor` to diagnose                      |
| `RESULT_TOO_LARGE`        | No        | Exact sensitive value exceeds the atomic limit    |
| `SENSITIVE_TARGET_NOT_FOUND` | No     | Requested exact storage key, response body or IndexedDB record is unavailable; see `details.reason` |

**Reads** means only reads are safe to repeat. An action that ends with one of
these codes may already have run, so its response has `recovery.retry: false`
and `details.outcomeUncertain: true`; inspect the page before acting again.
`details.dispatched: false` means the action never reached the page and can be
retried.

## Interaction contracts

Targeted `input.click`, `focus`, `type`, `fill`, `press_key`, `set_checked`,
`select_option`, `hover`, and `drag` calls return bounded `resolution` metadata
(strategy, candidate counts, scroll/hit-test state, and optional stale recovery)
plus `execution` metadata (requested/actual `dom` or `cdp` path, debugger use,
and coordinates). `cdp.dispatch_key_event`/MCP `cdp_press_key` and
`input.scroll_into_view` have separate response contracts. Explicit refs retain
identity; selectors are ranked only when the first match is not actionable, and
ambiguous or obscured targets fail safely.

`executionMode` accepts `dom`, `cdp`, or `auto` and defaults to `dom`. `auto`
uses `cdp` only for targets that are likely to ignore synthetic events. CDP supports click,
hover, drag, type, fill, press_key, and touch. DOM events follow real device
event order but are untrusted, so gesture-gated features such as audio may need CDP.
`input.fill.mode` separately selects the DOM fill strategy: `auto`, `setter`,
or `keystrokes`.

`input.perform` runs known multi-step flows inside the extension without a model
round-trip per action. It accepts input and wait steps plus `page.get_state`,
`page.get_text`, `dom.query`, `dom.get_text`, and DOM-outline
`dom.get_accessibility_tree`. Set `returnLastResult: true` to
receive the final successful step as `lastResult.result`, bounded to 16384 UTF-8
JSON bytes. Larger results are omitted with `lastResult.truncated: true`; narrow
the read instead of replaying mutations. Sequence actions observe only when
their step requests `observe: true`. Stop at decisions requiring new evidence or
approval, and inspect partial progress after failure before continuing.
Use a `capture` step to keep text that a later action will replace. For example,
`{"method":"capture","as":"state","selector":"#status"}` returns the visible text
under `captures.state`. Add `"equals":"Draft"` to stop on a mismatch. A `choose`
step can run one predefined action for each expected value; an unrecognized
value stops the sequence before that action. Both require `continueOnError: false`,
the default. See the [interaction reference](../skills/browser-bridge/references/interaction.md#intermediate-reads-and-conditional-steps)
for a complete example and limits.

Captures default to `match:"normalized"`: trim and collapse whitespace, preserving
case. `caseInsensitive` also compares uppercase forms but keeps original case in
`captures`. `match:"exact"` reproduces the byte-for-byte comparison of earlier builds.
`until:"expected"` waits for `equals` or any later case key for that capture.
`until:"changed"` takes one extra read immediately before the preceding non-capture
step; an unchanged value times out. `until:"nonEmpty"` waits for nonempty comparison
text. Set `timeoutMs` from 1 to the sequence timeout (default 5000 ms, capped by
the sequence budget). By itself `timeoutMs` implies `nonEmpty`; omit both to read
once. On `TIMEOUT`, `failedStep.details.observed` holds the last comparison text
or null if missing. The capture is absent from `captures`.

Extensions predating `match`, `until`, and `timeoutMs` reject these capture keys
with `INVALID_REQUEST` during preflight, before any step runs. A final `choose`
reports the matched key in `lastResult.case` when requested. Go MCP shapes older
results without `case` using the captured value.

Stale recovery is off by default; `recoverStale: true` is same-document, unchanged-URL, and
requires one strong unique semantic descriptor. Recovery evaluates at most 100
same-tag candidates and returns `ELEMENT_AMBIGUOUS` with
`details.reason: "scan_incomplete"` whenever more candidates exist and
uniqueness cannot be proven.

Input dispatch does not prove an application accepted the intended change.
Verify with a targeted wait or structured read.

## Dialog, URL, AX, and network contracts

- `page.handle_dialog` never auto-accepts or auto-dismisses. `expectedDialogId`
  is a pre-dispatch stale-decision check, not an atomic Chrome binding; inspect
  again after `DIALOG_ACTION_CONFLICT` rather than replaying the mutation.
- `page.wait_for_load_state` supports exact, contains, and restricted-regex URL
  conditions across full and SPA navigation. `waitForLoad` means Chrome tab
  status `complete`, not `networkidle`.
- AX results may filter `compact` or `interactiveOnly` before `maxNodes` and
  report partial-topology metadata when incomplete. CDP `maxDepth` counts raw
  AX edges before filtering, including ignored wrapper nodes. The unscoped root
  is depth 0; filtering wrappers out of the result does not recover depth.
  Semantic interactivity is not current actionability.
  Incremental large-page reads report `truncation.reason: "timeBudget"` when
  their traversal time budget expires, not `"maxNodes"`. `truncation.reasons`
  also includes `"maxDepth"` if a depth boundary was encountered. Counts then
  describe only the nodes read. Narrow the selector or use `source: "dom"`
  rather than increasing `maxNodes` to address time-budget exhaustion.
- `page.get_network` defaults to fetch/XHR entries
  `{method,url,status,duration,type,ts,size}` in capture order. `source: "cdp"`
  requires explicit start/read/clear/stop lifecycle, captures broader resource
  metadata, holds debugger ownership while armed, redacts URL secrets, and
  excludes bodies, cookies, authorization values, and complete headers.
  CDP entries carry `bodyAvailable`.

### Response bodies

Response bodies are read one at a time with `sensitive.read`, never through
`page.get_network` or HAR export. A recording started with
`session.start {network: true, bodies: true}` also collects them, behind the
same setting and remote-proxy refusal.

1. The user turns on **Allow reading response bodies**
   (`accessSettings.settings.allowResponseBodyReads`, default off). Otherwise
   both steps below, and `session.start` with `bodies`, return `ACCESS_DENIED`
   with `details.reason: "policy_setting_disabled"`.
2. Start capture with `page.get_network {source: "cdp", capture: "start",
   bodies: {urlPattern, maxResourceBytes}}`. Without `bodies`, Chrome's
   buffers stay at zero. With it, Chrome buffers up to `maxResourceBytes`
   (default and maximum 5 MiB) per resource and 50 MiB per tab; request bodies
   are never buffered. `urlPattern` is a case-sensitive glob matched against
   the full request URL, and only matching bodies are readable.
3. Read `sensitive.read {source: "response_body", requestId, encoding?}` for an
   entry with `bodyAvailable: true`. The result is
   `{source, requestId, body, encoding, mimeType, bytes, exact: true}`, whole,
   at most 262,144 decoded bytes, inline only. Binary bodies need
   `encoding: "base64"`; otherwise `INVALID_REQUEST` with
   `details.reason: "unsupported_encoding"`, `mimeType`, and `bytes`.

Only requests recorded by the same tab's current capture are readable.
Restarting, `capture: "clear"`, `capture: "stop"`, the 10-minute expiry, or a
debugger detach makes earlier `requestId` values unreadable. Failures use
`SENSITIVE_TARGET_NOT_FOUND` with `details.reason` of `capture_not_armed`,
`bodies_not_enabled`, `request_unknown`, `request_other_tab`,
`body_not_matched`, `body_pending`, `request_failed`, `body_evicted`,
`body_unavailable`, or `capture_stopped`. Over a remote proxy the daemon refuses
the read with `ACCESS_DENIED` and `details.reason:
"remote_sensitive_reads_disabled"` unless the browser machine opted in with
`bbx proxy enable --remote-sensitive-reads allow`.

### IndexedDB

Metadata is listed with `page.get_storage`, like Web Storage keys: window access
is enough and values are never returned.

- `{type: "indexeddb"}` runs in each frame's own document and reports
  `frames[] = {frameId, origin, available, databases, total, incomplete}`,
  never merged across frames. Databases are opened only by names
  `indexedDB.databases()` reports, without a version, closed at once and on
  `versionchange`, so BBX never creates, upgrades, or blocks one. The walk is
  bounded at 2 s, 20 databases, and 50 stores per frame; `incomplete` names the
  bound that hit, and a `count` past the time bound is `null`.

Values are read one at a time with `sensitive.read`, with `allowIndexedDBReads` enabled. The same remote-proxy restrictions apply as for response bodies:

- `{source: "indexeddb", database, store, key, frameId?}` returns
  `{source, frameId, database, store, value, described, bytes, exact: true}`
  from the frame named by `frameId` (default 0, the top document). `key` is a
  string, a finite number, `{type: "date", value: <epoch ms>}`, or a one-level
  array of those; anything else is `INVALID_REQUEST`, `reason:
  "unsupported_key_type"`. Non-JSON values, wherever nested, become
  `{"$bbxType": "<type>", ...}` with a size or printable value; binary contents
  are never returned. A missing database, store, or key is
  `SENSITIVE_TARGET_NOT_FOUND` with `database_not_found`, `store_not_found`, or
  `key_not_found`; an unknown `frameId` is `frame_not_found`; a blocked open is
  `TIMEOUT`, `reason: "open_timeout"`.

Both are whole or rejected whole at 262,144 bytes, never batched, and never
retried.

### HAR export

`network.export_har` reads only an already armed explicit CDP capture. The
required lifecycle is `page.get_network` start, reproduce, `network.export_har`,
then `page.get_network` stop. Export never starts, stops, or clears capture.

Parameters are `limit` (1-200, default 50), `urlPattern` (substring match
against the sanitized URL), and `delivery` (`auto` default, `inline`, or
`artifact`). The newest matching entries survive the count limit. Inline byte
or token bounds remove complete oldest entries and report `omittedBySize`; HAR
fields are never shortened to fit. `auto` returns an artifact when the complete
bounded document exceeds 256 KiB, while explicit `artifact` always returns an
opaque descriptor. Artifacts expire after five minutes, are owner-scoped to the
client that requested them, and expose no browser-host path. Read them in
bounded chunks with `artifact.read`, verify `byteLength` and `sha256`, then call
`artifact.delete`.

The HAR preserves sanitized scheme/host/path and query names, with credentials,
fragments, and query values removed. It has no request/response headers,
cookies, bodies, or authorization data. Unsupported header/body/content sizes
and send/wait/receive phases are `-1`; `entry.time` is the observed total
duration. Redirects are emitted as observed entries, while failures and cache,
disk-cache, prefetch-cache, and service-worker observations appear in `_bbx`.
Result metadata reports `dropped` retained-buffer loss, `abandoned` unfinished
activity discarded by capture lifecycle/bounds, and currently unfinished
`inflight` requests, which are not HAR entries.

### Console stacks and source maps

`page.get_console` entries are `{level, args, ts, stack?}`. `stack` is present
for uncaught exceptions, unhandled rejections whose reason has a stack, and
`console.error` or `console.warn` calls that pass an `Error`. It holds at most
eight `{function?, url, line, column}` frames parsed from at most 1,500
characters of V8 stack text. Lines and columns are 1-based. Frame URLs are
sanitized like other incidental URLs, so query values are redacted. `eval` and
`new Function` frames report the call site that created the evaluated code. The
page controls this text completely: frames are parsed defensively and anything
malformed is dropped.

`resolveSources: true` (default `false`) maps each returned frame through the
script's source map. Each frame then gains either
`source: {file, path, line, column, name?}` or `sourceUnavailable: "<reason>"`.
`file` is the source as the map names it; bundler URLs such as `webpack://`
are kept as written and relative sources are resolved against the map URL.
`path` is `file` without its scheme, bundler namespace, or leading `./`.
`sourcesContent` is never returned. File and symbol names are bounded and
stripped of control and bidirectional formatting characters. A failed
resolution never fails the read; the frame keeps its generated position.

Resolution makes network requests from the extension service worker. It
fetches the script and then its map, found through the `SourceMap` (or
`X-SourceMap`) response header or the last `sourceMappingURL` comment. Limits:

- Only frames whose URL exactly matches a script the tab's top document
  loaded are resolved. A `script` resource timing entry must have a visible
  successful response status in the extension's isolated world. Missing
  entries and cross-origin loads with a hidden status do not qualify.
  Any other URL gets `not_a_loaded_script` and no request is made.
- A page on the public web cannot point resolution at the user's machine or
  network. A cross-origin script on a loopback, private, link-local, or
  carrier-grade NAT address, a single-label host, or a private suffix such as
  `.local` or `.internal` gets `local_network_script` and no request, unless
  the document itself is on such a host. A public name that resolves to a
  private address is not detected.
- Only `http:` and `https:` scripts. The map must be same-origin with its
  script, or an inline `data:` URL, which is decoded without a request.
- `GET` only, no redirects, no referrer, a 5-second timeout per request, and
  10 MiB per script and 20 MiB per map, enforced while the body streams.
  Maps are limited to 100,000 decoded lines, including gaps from section offsets.
- Credentials are sent only when the script is same-origin with the tab's
  document; otherwise they are omitted.
- At most eight distinct scripts and eight seconds per read. Frames beyond
  that get `budget_exhausted`.
- Decoded maps are cached in service-worker memory by script URL and response
  validator (`ETag` or `Last-Modified`). Without either, the script and map
  are read again after the entry expires. An entry is reused without a
  request for 60 seconds, then revalidated. The cache holds at most 16 maps,
  is lost whenever the worker stops, and is cleared when window access ends.

`sourceUnavailable` reasons: `unsupported_scheme`,
`loaded_scripts_unavailable`, `not_a_loaded_script`, `ambiguous_script`,
`local_network_script`,
`budget_exhausted`, `fetch_timeout`, `script_fetch_failed`,
`script_too_large`, `no_source_map`, `invalid_map_url`, `unsupported_map_url`,
`cross_origin_map`, `map_fetch_failed`, `map_too_large`, `malformed_map`,
`no_mapping`, and `resolution_failed`.

### Recovery telemetry

Recovery summaries are process-local five-minute windows built from fixed
five-second buckets. Three failures in the same internal group within 60 seconds
set the category and summary `activeLoop` flags. Public output contains only the
six fixed categories `automatic_mcp_retry`, `stale_ref_recovery`,
`debugger_reattach`, `content_script_reinjection`, `native_host_reconnect`, and
`request_outcome`, with counts, rates, timestamps, saturation, and loop flags.
It contains no page data, URLs, selectors, payloads, errors, or internal group
names.

`health.ping` with `diagnostics: true` returns daemon and, when routed, extension summaries;
`daemon.metrics` returns the daemon summary. `bbx doctor` combines them and adds
fixed category-specific guidance for active loops. Stop repeated attempts and
follow that guidance rather than feeding the loop. Extension telemetry resets
when the service worker restarts; daemon telemetry resets when the daemon
restarts.

Routine `health.ping` calls omit build identity, debugger/capture status, DOM
baseline metrics, transport/proxy details, and recovery telemetry. Connectivity,
version compatibility fields, access readiness, and `connectedExtensions` remain
available. Use `bbx call health.ping '{"diagnostics":true}'` for the full report,
or pass `diagnostics: true` to MCP `browser_health`.

### Performance metrics

`performance.get_metrics` returns `{metrics, measurement}` from CDP
`Performance.getMetrics`. It is a browser-maintained point sample whose names,
availability, and units vary by Chrome version. Browser Bridge establishes no
navigation observation window and does not measure LCP, CLS, or INP; do not
interpret these counters as Web Vitals or page-load measurements.

## One-off calls

Each CLI invocation opens and closes its own transport connection:

```bash
bbx call --extension '<connection ID>' --tab 123 page.get_state '{}'
```

MCP keeps an agent connection for the process lifetime. Owner-scoped resources
such as artifacts need that same connection for follow-up reads. CLI helpers
such as `bbx screenshot` and `bbx har` perform capture, download, verification,
and deletion in one process.
