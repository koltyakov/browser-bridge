# Interaction Patterns

## Input Methods

| Method                   | CLI Shortcut                          | Purpose                                                     |
| ------------------------ | ------------------------------------- | ----------------------------------------------------------- |
| `input.click`            | `click <ref> [button]`                | Auto-waiting, actionability-aware click with observed `effects`; locator targets; optional CDP; `holdMs` |
| `input.focus`            | `focus <ref>`                         | Focus an element                                            |
| `input.type`             | `type <ref> <text>`                   | DOM key sequence; optional CDP native text insertion        |
| `input.fill`             | `fill <ref> <value>`                  | DOM fill strategy; optional CDP clear and text insertion    |
| `input.press_key`        | `press-key <key> [ref]`               | Send keyboard key (Enter, Backspace, etc.); optional CDP; `holdMs` |
| `cdp.dispatch_key_event` | `cdp-press-key --tab <id> <key>`      | CDP keyDown/keyUp without focusing the target tab           |
| `input.set_checked`      | `call input.set_checked '{...}'`      | Toggle checkbox/radio                                       |
| `input.select_option`    | `call input.select_option '{...}'`    | Select native `<select>` by value/label/index               |
| `input.hover`            | `hover <ref>`                         | DOM hover events or optional CDP pointer move               |
| `input.drag`             | `call input.drag '{...}'`             | HTML5 drag for draggable sources, pointer drag otherwise; optional CDP |
| `input.touch`            | `call input.touch '{...}'`            | One or more simultaneous touch points: chords, taps, swipes, pinches |
| `input.perform`          | `call input.perform '{...}'`          | Ordered, timed sequence of input steps run inside the browser |
| `input.scroll_into_view` | `call input.scroll_into_view '{...}'` | Ensure a target is visible before inspect/capture           |

## Intermediate reads and conditional steps

Inside `input.perform`, `capture` reads one element's visible text using `dom.get_text` targeting and frame routing. Name up to 16 captures with distinct identifiers. Each must fit in 512 UTF-16 code units, without truncation. Values survive subsequent page changes and appear in `result.captures`, or `error.details.captures` on a later step failure.

```json
{"steps":[
  {"method":"capture","as":"item","selector":"#item-id","equals":"AC-42"},
  {"method":"capture","as":"status","selector":"#status","until":"expected","match":"caseInsensitive"},
  {"method":"choose","from":"status","cases":{
    "Draft":{"method":"click","target":{"role":"button","name":"Submit for review"}},
    "Returned":{"method":"click","target":{"role":"button","name":"Resubmit"}}
  }}
],"outcomes":[{"kind":"dom","selector":"#status","text":"In review"}]}
```

By default, `match:"normalized"` trims text and replaces each run of whitespace with one space. `match:"caseInsensitive"` also compares uppercase forms, so a CSS-uppercase badge can match `"Draft"`. Both store the normalized text in its original case. `match:"exact"` reproduces the byte-for-byte comparison of earlier builds. The same rule applies to `equals`, wait conditions, and all choices from that capture.

Without `until` or `timeoutMs`, capture reads once after navigation settles. Use `until:"changed"` after an action that updates text asynchronously: it makes one extra read just before the preceding non-capture step runs. If the old and new quotes compare equal, it times out. A missing or truncated baseline differs from any complete value. `until:"nonEmpty"` waits for text; `until:"expected"` waits for `equals` or a case key from a later `choose`. A wait defaults to 5000 ms or the remaining sequence budget, whichever is shorter. Set `timeoutMs` to an integer from 1 to the sequence timeout; by itself it implies `nonEmpty`. On `TIMEOUT`, inspect `failedStep.details.observed` (null if missing). The unsatisfied value is not in `captures`.

`choose` runs one predefined step. An unknown captured value or failed `equals` stops the sequence with `OUTCOME_NOT_MET`. Each choice allows 1..8 distinct, reachable keys; cases cannot nest or run with `continueOnError:true`. Capture near the decision: it records what was visible without locking the page. Stop for user input when the choice hasn't been authorized.

Extensions predating `match`, `until`, and `timeoutMs` reject those capture keys with `INVALID_REQUEST` during preflight, before any step runs. `lastResult.case` identifies the matched key; Go MCP also accepts older results without it.

## Native JavaScript dialogs

Input and evaluation calls return `DIALOG_BLOCKED` when a native alert, confirm,
prompt, or beforeunload dialog blocks the operation. Do not retry the action or
sequence. `input.perform` stops even with `continueOnError: true`.

Inspect with `page.handle_dialog` using `action: "inspect"`, then explicitly
accept or dismiss using the returned `dialogId` as `expectedDialogId`. Supply
`promptText` only when accepting a prompt. The interrupted operation may already
have taken effect and may finish after the dialog closes. Inspect postconditions
before deciding on the next action. Dialog messages are only returned by explicit
inspection, not in the blocking error. Dialogs that opened before debugger
attachment may still be unobservable.

## Navigation

```bash
bbx navigate 'https://localhost:3000/dashboard'
bbx call navigation.navigate '{"url":"https://example.com","waitForLoad":true}'
bbx call navigation.reload '{"waitForLoad":true}'
bbx call navigation.go_back
bbx call navigation.go_forward
```

- `waitForLoad` defaults `true`; set `false` for long-lived pages.
- If navigation times out, inspect `page.get_state` or use the read-only `page.wait_for_load_state` for the expected URL. Navigation may already have happened; do not automatically repeat navigate, reload, back, or forward.

For a navigation or SPA route caused by input, use event-aware URL conditions instead of polling:

```bash
bbx call page.wait_for_load_state '{"url":"/dashboard","urlMatch":"contains","waitForLoad":false,"timeoutMs":10000}'
```

The current URL is checked first. The wait then observes full navigation, tab URL/status updates, `pushState`, `replaceState`, `popstate`, and hash changes. It returns the final URL, elapsed time, and observed navigation kind. `waitForLoad: true` means Chrome tab status `complete`, not `networkidle`. Regex mode is deliberately restricted to a bounded linear subset without grouping, alternation, quantifiers, or backreferences.

## Viewport

```bash
bbx call viewport.scroll '{"top":640,"behavior":"smooth"}'
bbx call viewport.scroll '{"target":{"elementRef":"el_123"},"top":200}'
```

Scrolls the document when it can scroll. On document-locked layouts, a dominant
visible nested scroll container is detected automatically. `page.get_state`
reports `scroll.container` with its reference, position, and limits. Comparable
panels produce `scroll.ambiguous` and candidate references; an untargeted scroll
fails with `ELEMENT_AMBIGUOUS` without mutation. Choose a candidate explicitly.

### Resize Viewport

Set device viewport dimensions (useful for responsive testing):

```bash
bbx resize 375 812                           # iPhone-size
bbx resize 1024 768                          # tablet
bbx call viewport.resize '{"reset":true}'    # restore original
```

Uses CDP device emulation - the page re-renders at the new size immediately.

## Tab Management

**IMPORTANT: Prefer existing tabs.** Never create new tabs unless:

- The user explicitly requests opening a new page
- The task requires a clean/fresh page state (e.g., testing initial load)
- You need to compare multiple pages simultaneously

Always start with `tabs.list` to find an appropriate existing tab before considering `tabs.create`.

Reads, input, navigation, and screenshots can target background tabs by `tabId`. New tabs open in the background by default. A tab you open for your own work is a scratch tab: when the user's "Close BBX tabs when done" setting is on (`closeAiTabsWhenDone` in `health.ping` `accessSettings.settings`, on by default), close it with `tabs.close` as soon as you finish the work it was for. Whatever the setting, BBX closes a tab you opened after 15 minutes without your calls to it, as cleanup for tabs left behind; pass `idleTtlMs` to `tabs.create` for another timeout (`300000` to `86400000`). When the user asks you to open a tab, they mean to keep it: pass `idleTtlMs: 0`, which BBX never closes, and do not close it yourself. The result echoes `idleTtlMs`. Idle cleanup leaves open a tab with a running request, that the user is viewing, or that the user pinned. Tabs the user opened are never closed, even ones you worked in; they leave the BBX tab group after 15 idle minutes. Track opened tabs from your own `tabs.create` results. `working:true` identifies routing, not ownership or foreground focus.

Activate a tab (`tabs.activate`, `active:true`, or an equivalent focus API) only when the user asks or the step actually needs the tab in front, such as an SPA that ignores input while hidden. Try background options first; a timeout or a different `active_tab_id` alone does not justify activation. Note the active tab in `tabs.list` before switching, and switch back to it when the step is done unless the user has since moved to another tab. If the user switches tabs while you work, continue in the background and do not take focus back. Details: [tab focus](access-and-recovery.md#tab-focus).

```bash
bbx tabs                                 # list available tabs (start here)
bbx tab-create https://example.com       # open new tab (avoid unless necessary)
bbx tab-create                           # open blank tab (avoid unless necessary)
bbx tab-close 12345                      # close tab by ID
bbx tab-activate 12345                   # bring forward under the tab focus rules above
bbx call tabs.create '{"url":"https://example.com","active":false}'
```

Typical workflow - compare two pages (only when comparison is required):

1. `tabs.list` to see current tabs
2. `tabs.create` with second URL
3. Inspect both tabs (`--tab <id>` or MCP `tabId` only when you need the non-active tab)
4. `tabs.close` each tab you opened once you are done, when `closeAiTabsWhenDone` is on

## Accessibility Outline

For a page overview you can act on, use the DOM outline. It needs no debugger, covers shadow DOM and iframes, and every line carries a ref that input methods accept directly:

```bash
bbx call dom.get_accessibility_tree '{"source":"dom","interactiveOnly":true}'
# - textbox "Email address" [el_k7q2_3] required
# - button "Place order" [el_k7q2_4]
# - iframe [frame 7]
#   - button "Pay now" [el_m2xa_1]
bbx call input.click '{"target":{"elementRef":"el_m2xa_1"}}'
```

Usually you can skip the overview and act with a locator in one call: `{"target":{"role":"button","name":"Pay now"}}`.

Finders search child frames even when the outer shell has matches. `maxResults`
is a combined limit, and child matches include `frameId`. Use a returned ref
when shell and app controls share a name. `page.get_text` includes labeled child
frame sections under one `textBudget`. Unavailable frames are reported through
`incompleteFrames` and `truncated`, not silently treated as complete reads.

For an embedded app, scope the DOM outline to a unique app selector. The selector
is resolved in its owning frame, so the result excludes unrelated shell controls.
Unscoped outlines share one `maxNodes` budget across frames.
Attached/visible DOM waits rediscover frames that appear during loading, and
text conditions participate in frame selection instead of matching the shell's
wildcard selector. The wait retains one timeout budget across discovery and
the final frame-local condition.

The default `source: "cdp"` returns Chrome's AX tree through the debugger. Use it for accessibility audits (`compact`, `interactiveOnly`, `maxDepth`, `format: "outline"`); its nodes have no refs.

CDP `maxDepth` counts raw AX edges before `compact` or `interactiveOnly`
filtering, including ignored wrappers. The unscoped root is depth 0. A control
behind ignored wrappers and table containers can be deeper than the default
6 even when the filtered result looks shallow. Check depth-truncation metadata
before treating a low control count as complete, then deliberately widen
`maxDepth` if needed. The default and depth semantics do not change with filtering.

An incremental large-page AX read that runs out of traversal time returns
`truncation.reason: "timeBudget"`; `truncation.reasons` can also include
`"maxDepth"`. Counts cover only the nodes read. Narrow the selector or use
`source: "dom"` instead of increasing `maxNodes` for a time-budget limit.

## Multi-Tab Workflows

Access is window-scoped. Your first call binds your session to the active tab in the enabled window, which becomes your working tab, and later calls stay there even when the user switches tabs. Responses include `meta.tab_id`; when the user is looking at a different tab, the summary names both. `tabs.list` marks your tab with `working: true`. Passing `tabId`, `tabs.create`, or `tabs.activate` moves your working tab. A closed working tab fails with `TAB_MISMATCH` (`working_tab_closed`) rather than switching to whatever tab is active.

```bash
# The first page call binds to the active tab; later calls keep that working tab:
bbx tabs
bbx page-text

# Explicit non-active tab targeting when needed:
bbx call --tab 100 page.get_text
bbx call --tab 200 dom.query '{"selector":"main"}'
```

Open a new tab programmatically:

```bash
bbx tab-create https://example.com   # creates a new tab in the enabled window
bbx call --tab <new-tabId> page.get_state
```

**Note:** `tabs.list`, `tabs.create`, and `tabs.close` do not require a routed tab.

## Scroll

Scroll the viewport or a scrollable element:

```bash
bbx scroll 640              # scroll down 640px
bbx scroll 0 200            # scroll right 200px
bbx scroll 0                # scroll to top (top=0)
bbx call viewport.scroll '{"top":640,"behavior":"smooth"}'
bbx call viewport.scroll '{"target":{"elementRef":"el_123"},"top":200}'
```

Explicit `target: { elementRef }` or `target: { selector }` always takes precedence
over automatic nested-container detection. Window scroll coordinates in page
state remain unchanged; nested coordinates are under `scroll.container`.

### Scroll target into view

Use this when the page has nested containers or when you want the target centered before a screenshot or hover:

```bash
bbx call input.scroll_into_view '{"target":{"elementRef":"el_123"}}'
bbx call input.scroll_into_view '{"target":{"selector":"[data-testid=\"submit-button\"]"}}'
```

## Network Monitoring

```bash
bbx call page.get_console '{"clear":true}' # install capture and clear old console entries
bbx call page.get_network '{"clear":true}' # install capture and clear old network entries
# reproduce the interaction here
bbx network 50                           # newly captured requests
bbx console error                        # newly captured errors
```

Default fetch/XHR entries are retained in capture order and contain `method`, `url`, `status`, `duration`, `type`, `ts`, and `size`.

Typical workflow - debug API calls:

1. Prime and clear `page.get_console` and `page.get_network`
2. Reproduce the interaction
3. Read and filter `page.get_network` by URL pattern or status code
4. Cross-reference with `page.get_console` for errors
5. Use `page.evaluate` only if lighter evidence cannot expose the needed response state

For document, script, stylesheet, image, WebSocket, WebTransport, and other resource metadata, explicitly arm CDP before reproducing:

```bash
bbx call page.get_network '{"source":"cdp","capture":"start"}'
# reproduce activity
bbx call page.get_network '{"source":"cdp","capture":"read","limit":50}'
bbx call page.get_network '{"source":"cdp","capture":"stop"}'
```

This holds debugger ownership and is more expensive than default instrumentation. A plain read cannot recover events from before `start`. CDP results report armed/ownership/inflight/drop state and redact URL credentials, fragments, and query values; bodies, cookies, authorization values, and complete headers are excluded.

## Network Interception

Block, stub, or modify matching requests via CDP (debugger-backed). Patterns are case-sensitive globs for the whole URL: `*` matches any characters, `?` matches at most one.

```bash
bbx intercept add '*/api/users*' --respond '{"users":[]}' --status 200
bbx intercept add '*analytics*' --block      # fail matching requests
bbx intercept list                           # active rules
bbx intercept remove intercept_1
bbx intercept clear                          # remove all rules, detach debugger
```

Caveats:

- Rules are **in-memory and per-tab**. They drop silently if the debugger detaches (user dismisses the infobar, tab closes, extension service worker restarts). Verify with `bbx intercept list` before relying on them.
- All rules on a tab expire 10 minutes after the last add.
- A fulfilled response has only the headers you give it. For a cross-origin API, add CORS headers through the raw method, or the page sees a network error: `bbx call network.intercept.add '{"urlPattern":"https://api.example.com/users*","action":"fulfill","body":"[]","headers":{"Content-Type":"application/json","Access-Control-Allow-Origin":"https://app.example.com"}}'`.
- Always `bbx intercept clear` when finished so the page returns to normal traffic.

## Form Controls

**Checkbox/radio:**

```bash
bbx call input.set_checked '{"target":{"elementRef":"el_123"},"checked":true}'
```

**Select dropdown:**

```bash
bbx call input.select_option '{"target":{"elementRef":"el_456"},"values":["us"]}'
```

Select by value, label, or index. Multiple values for multi-select.

**Text fields - `fill` vs `type`:**

```bash
bbx fill el_123 hello@example.com        # set value instantly (preferred for forms)
bbx type el_123 hello                    # simulate per-character keystrokes
```

Prefer `fill` for setting form values: it uses the native prototype setter plus `input`/`change`/`blur` events, which React, Vue, and Angular pick up reliably. `mode` defaults to `auto` (setter first, keystroke fallback if the value did not stick); pass `"mode":"keystrokes"` via `bbx call input.fill` for components that only react to per-key events. Use `type` when page logic depends on individual key events (autocomplete, masked inputs). `type` fires `change` when it changed the value and leaves focus in the field.

`fill` checks that the field kept the value. Date, time, month, week, number, range, and color inputs take their wire format (`YYYY-MM-DD`, `HH:MM`, `#rrggbb`, a plain number); unambiguous human values such as `March 5, 2026`, `3:05 PM`, `1,234`, or `blue` are converted, and the result reports `normalizedValue`. A value the input cannot hold, or one a field silently drops, fails with `INPUT_VALUE_REJECTED` and `details.actual`. Masked text fields pass when every letter and digit survives in order, so `5551234567` filled as `(555) 123-4567` succeeds.

`mode` is not `executionMode`. The latter accepts `dom`, `cdp`, or `auto`, defaults to `dom` for compatibility, and selects the dispatch path. `auto` uses CDP only for targets that are likely to ignore synthetic events. CDP execution is available for click, hover, drag, type, fill, press_key, and touch; unsupported combinations fail with `INPUT_UNSUPPORTED` instead of silently changing paths.

## DOM vs CDP Input

DOM mode dispatches the same event sequence a real device produces, so most pages cannot tell the difference:

- **Clicks**: `pointerover`/`pointerenter`/`mouseover`/`mouseenter` (only when the virtual pointer moves onto a new element), `pointermove`/`mousemove`, `pointerdown`/`mousedown`, focus, optional hold, `pointerup`/`mouseup`, then `click` (`contextmenu` for right, `auxclick` for middle) carrying coordinates, modifiers, `detail`, and `pointerType`. A canceled `pointerdown` suppresses the mouse events; a canceled `mousedown` keeps focus where it was. Leaving an element fires `pointerout`/`mouseout`/`leave` on it.
- **Keys**: `keydown` with `key`, `code`, and `keyCode`, `keypress` for character keys, the default action, then `keyup`. A canceled `keydown` suppresses the default action, as in browsers. Default actions: text edits at the caret (contenteditable edits go through the browser's editing commands, so markup survives); Space activates buttons, checkboxes, radios, and summaries on release; Enter activates buttons, links, and summaries and submits forms from text fields; Tab and Shift+Tab move focus in sequential order; arrows, Home, and End move the caret, change a select or radio group, and step number and range inputs; Ctrl+A or Meta+A selects the field's contents.
- **Limits**: synthetic events do not start IME composition (`compositionstart`/`compositionend`) and do not apply CSS `:hover` or `:active` styles, which only real pointer and keyboard input set. Use `executionMode: "cdp"` for `:hover` menus and composition-sensitive editors, or `input.type` text that needs no composition.

DOM events are still untrusted (`isTrusted: false`) and do not count as a user gesture, so Chrome may refuse what a page gates on one: starting audio or media (unless the site already has autoplay engagement), popups, clipboard writes, and fullscreen. When a page needs a real gesture, use `executionMode: "cdp"`, which dispatches trusted input through Chrome. If a DOM click appears ineffective, inspect media/application state before another deliberate action. Silence or `changed: false` alone does not establish that the click had no effect; do not automatically replay it through CDP.

Native CDP key events require an active tab. This includes `cdp.dispatch_key_event`, `input.press_key`,
`input.fill`, and `input.type` with `clear: true` or `submit: true`. Inactive
targets fail before dispatch with `INPUT_UNSUPPORTED` and reason
`inactive_native_keyboard_target`. Plain native text insertion without clearing
or submit remains available in the background. The bridge never activates a tab
to satisfy this check. Prefer DOM input; if the step truly needs trusted input,
follow the [tab focus](access-and-recovery.md#tab-focus) rules and switch back
afterward.

Native replacement also reads the exact target after clearing, before inserting
text. If the read-back is missing, belongs to another target, or is nonempty,
replacement and submit stop. A nonempty or malformed read-back reports
`INPUT_UNSUPPORTED` with reason `native_clear_not_confirmed`; clearing may
already have changed the field, so the failure is not automatically retryable.
Stale targets retain their existing unverified post-mutation result without
inserting into a replacement element.

## Press and Hold

`holdMs` (0-10000) keeps a mouse button or key pressed between down and up:

```bash
bbx call input.click '{"target":{"selector":"[data-midi=\"60\"]"},"holdMs":400}'
bbx call input.press_key '{"key":"q","holdMs":400,"executionMode":"cdp"}'
```

Use it for long-press menus, sustained notes, and buttons that act while pressed.

## Input aftermath

Click, focus, type/fill, key, checkbox, select, hover, and drag results include `aftermath` separately from existing `effects`. CDP touch includes it too:

- `dispatch: "completed"` means the input routine returned, not that the application task succeeded. `"not_started"` means dispatch did not begin. `"uncertain"` means input, or the focus change that prepares it, may have reached the page before interruption.
- `observation.status` is `"not_requested"`, `"completed"`, `"unavailable"`, `"interrupted"`, or `"failed"`. Observation startup or finish failure does not fail acknowledged input. Missing observation is not evidence of navigation or an unchanged page.
- `verification: "not_requested"` applies to individual inputs. Effects and local value read-back do not verify application postconditions. Use explicit `input.perform` outcomes for `verified` and per-condition evidence.

Only observed `pagehide` reports `effects.navigation: "unloading"`. A `beforeunload` signal alone reports interrupted observation with reason `"navigation_signal"`, because the user may cancel navigation. Older observations without status metadata are unavailable; their navigation and changed claims are omitted.

Input failures with possible dispatch report `retry: false`. Inspect postconditions before another deliberate action. Do not replay input to recover missing observation.

Timeouts, internal errors, cancellation, and lost connections do not prove that
input failed to execute. Local MCP failures without a confirmed bridge result
report `outcomeUncertain: true` and forbid automatic retry without inventing
dispatch state or completed-step counts. Inspect confirmed partial progress when
available, then read current state. A sequence with `completed: 0` may still have
partially executed its first step. Only explicit evidence that the whole operation
was undispatched permits a deliberate retry after resolving the blocker and
revalidating access and target. See the [retry rules](../SKILL.md#troubleshooting).

If a debugger guard interrupts observation after native input returned, the action stays successful with interrupted observation. Its `interruption` reports an error code and, for a dialog, its opaque `dialogId`, never dialog text. Inspect the dialog explicitly with `page.handle_dialog`; do not replay the acknowledged action.

## Multi-step flows

Use `input.perform` when the next authorized steps are known. Form filling, opening a menu and choosing a known item, or navigating and checking an expected result do not need a model round-trip per action. Semantic input targets auto-wait for actionability, so skip separate find and pre-action wait calls. Wait for the expected application outcome when needed.

```bash
bbx call input.perform '{
  "returnLastResult": true,
  "steps": [
    {"method":"input.fill","params":{"target":{"label":"Email"},"value":"user@example.com"}},
    {"method":"input.click","params":{"target":{"role":"button","name":"Save"}}},
    {"method":"dom.wait_for","params":{"selector":"[role=status]","text":"Saved","state":"visible"}},
    {"method":"dom.get_text","params":{"target":{"selector":"[role=status]"},"textBudget":200}}
  ]
}'
```

On success, `returnLastResult: true` returns `lastResult` with `index`, `method`, `byteLength`, `truncated`, and `result` from the final step. It never returns all intermediate results. At most 16384 UTF-8 JSON bytes are retained. Larger results are omitted with `truncated: true` and `maxBytes`; inspect with a narrower read, never replay the actions just to recover evidence. If `continueOnError` allows a failed final step, no earlier result is substituted in the success response.

On a failed sequence, `error.details.lastResult` retains the last completed
step's bounded result when requested. Its index identifies exactly what ran.
This also preserves final action effects when outcomes fail, such as an
accordion ending collapsed instead of expanded. It does not make the sequence
successful or authorize replay.

For an action as the final step, set its `observe: true` to receive effects without a separate read. Observation remains opt-in for every sequence step, preserving timed schedules. For asynchronous outcomes, include a specific wait before reading. Completed steps alone do not prove application success.

Stop the sequence at any decision that requires new evidence or user approval. Keep `continueOnError` off for dependent steps. On failure, inspect progress and postconditions before deciding what to do next; mutations are not rolled back and must not be blindly retried.

For native widget editors, open the editor and read one scoped DOM outline to
discover controls and their expanded/checked states. Do not blindly toggle
accordions: applications may remember the previous widget's open sections.
Then batch known edits with `input.perform`, use idempotent `input.set_checked`
for radios and switches, and verify the actual checked values with outcomes.
Close the editor, reload after the app saves, and reopen settings to verify
persistence. A dispatched click or changed DOM alone does not prove a save.

### Verify outcomes in the same call

Add `outcomes` to require up to eight final conditions. All must match; `continueOnError: true` is not allowed with outcomes.

```bash
bbx call input.perform '{
  "timeoutMs":10000,
  "steps":[
    {"method":"input.fill","params":{"target":{"label":"Name"},"value":"Ada"}},
    {"method":"input.click","params":{"target":{"role":"button","name":"Save"}}}
  ],
  "outcomes":[
    {"kind":"network","urlPattern":"/api/profile","method":"POST","statusMin":200,"statusMax":299},
    {"kind":"dom","selector":"[role=status]","text":"Saved","state":"visible"}
  ]
}'
```

- `dom` uses the existing selector/text/state wait. `url` uses a `url` condition and `urlMatch: "exact" | "contains" | "regex"`. These check state after the steps, so an already-satisfied condition is not proof of causation.
- `network` arms the default top-document fetch/XHR interceptor before any steps. It matches the first completed response for a request started after arming. `urlPattern` is a literal substring of the sanitized URL, not a regex. Captured query values are redacted, so give a path that may end at one parameter name (`/api/items?id=`); patterns with query values, several parameters, or a fragment are rejected. The path is percent-encoded and the scheme and host lowercased to match capture. `method` is optional, and status bounds default to 200..299. No bodies, headers, or debugger capture are enabled.
- Network metadata comes from the page's main world and remains untrusted. Matching traffic is evidence, not proof it was caused by the action. Use a narrow path and method, and combine it with application-state checks.
- Time spent queued behind other mutations on the tab counts against the request deadline. The sequence budget is the smaller of `timeoutMs` and what remains, so a long queue wait shortens it; a sequence that cannot start in time fails with `TIMEOUT` and `dispatched: false`.
- Successful verification returns `verified: true` and bounded `outcomes`. Each condition reports `matched`, `failed`, `timeout`, or `interrupted`. A buffer clear, dropped capture, or document replacement cannot be silently reported as verified.
- Unmet conditions return `OUTCOME_NOT_MET`, completed-step progress, outcomes, and an uncertainty flag. The sequence is never automatically replayed. Inspect application postconditions before another deliberate mutation.

### Concurrent agents

With a scheduling-capable daemon and extension, page mutations are scheduled per browser connection and resolved tab. An entire `input.perform` holds one slot; other tabs can proceed independently. The extension pins implicit working tabs and rejects queued actions after navigation, document replacement, tab movement, or access-grant replacement.

Reads remain concurrent and may observe intermediate state. Scheduling does not authorize parallel input tool calls, take focus, or make application changes transactional. Caller cancellation does not free a running slot until the extension reports that execution settled. `health.ping.connectedExtensions[].mutationScheduling` identifies supporting connections; older components retain their previous behavior.

Response `timing` reports `executionMs` and `totalMs`, plus `preparationMs` and `queueMs` when nonzero and `scheduled: true` for a scheduled mutation. Execution includes transport and browser work, not only DOM CPU time. `daemon.metrics` includes queue occupancy and fixed-histogram timing summaries; percentile fields are upper bounds rather than exact samples.

## Timed sequences

Every tool call costs an agent round-trip, so steps sent one call at a time arrive seconds apart, and steps sent as parallel tool calls all land at once. When timing matters (music, games, animations, gestures, quick reactions), send the whole schedule as one `input.perform`:

```bash
bbx call input.perform '{
  "executionMode": "cdp",
  "steps": [
    {"method":"input.click","params":{"target":{"selector":"[data-midi=\"60\"]"},"holdMs":350},"atMs":0},
    {"method":"input.click","params":{"target":{"selector":"[data-midi=\"62\"]"},"holdMs":350},"atMs":400},
    {"method":"input.touch","params":{"points":[{"target":{"selector":"[data-midi=\"60\"]"}},{"target":{"selector":"[data-midi=\"64\"]"}},{"target":{"selector":"[data-midi=\"67\"]"}}],"holdMs":700},"atMs":800}
  ]
}'
```

- Each step is `{ method, params, atMs | delayMs }`; `params` are exactly what the method takes on its own.
- Allowed step methods: `input.click`, `input.focus`, `input.type`, `input.fill`, `input.press_key`, `input.set_checked`, `input.select_option`, `input.hover`, `input.drag`, `input.touch`, `input.scroll_into_view`, `viewport.scroll`, `dom.wait_for`, `page.wait_for_load_state`, `page.get_state`, `page.get_text`, `dom.query`, `dom.get_text`, `dom.get_accessibility_tree` (DOM outline only), `navigation.navigate`. Steps may also use the flat shorthand `{action: "fill", target, value}`. Evaluation, sensitive reads, WebMCP execution, and dialog handling are not allowed in sequences.
- `atMs` is the earliest start measured from the sequence start, so delays never accumulate; `delayMs` waits after the previous step finished. Steps always run in order, so a step whose `atMs` has already passed starts immediately.
- A top-level `executionMode` applies to every step that supports it unless the step sets its own.
- Add `dom.wait_for` steps to react to the page without a round-trip, e.g. click, wait for `.menu`, click the item. A wait that times out counts as a failed step.
- The sequence stops at the first failure with that step's error code and `details.failedStep`, `completed`, and `startedAtMs`. Set `continueOnError: true` to run every step and collect `failures`.
- `timeoutMs` (default 30000, max 120000) bounds the whole sequence, and waiting steps are capped to the remaining budget. At most 200 steps.
- The result reports `startedAtMs` (actual start of every step), so you can verify the rhythm without a screenshot. Then verify application state as usual.

## Touch and Multi-Finger Input

A mouse is one pointer, so it cannot press two things at once. `input.touch` puts every point down together, holds them for `holdMs` (default 50), and lifts them together:

```bash
# Three-finger chord
bbx call input.touch '{"points":[{"target":{"selector":"#c4"}},{"target":{"selector":"#e4"}},{"target":{"selector":"#g4"}}],"holdMs":600,"executionMode":"cdp"}'
# Swipe, and pinch-out with viewport coordinates
bbx call input.touch '{"points":[{"x":300,"y":400,"to":{"x":60,"y":400}}],"holdMs":250}'
bbx call input.touch '{"points":[{"x":200,"y":300,"to":{"x":120,"y":300}},{"x":240,"y":300,"to":{"x":320,"y":300}}],"holdMs":300,"moveSteps":12}'
```

- Each point is either `target` (`elementRef`/`selector`, actionability-checked at its center) or viewport `x`/`y`, plus an optional `to` end position. Up to 10 points.
- Points with `to` move in `moveSteps` (default 10) interpolated steps spread across `holdMs`.
- DOM mode fires per-finger `pointerdown`/`pointermove`/`pointerup` (`pointerType: "touch"`, distinct `pointerId`, first finger primary) and `touchstart`/`touchmove`/`touchend` with accurate `touches`. A single-finger tap without movement also produces the compatibility `mousedown`/`mouseup`/`click`.
- CDP mode sends trusted `Input.dispatchTouchEvent` events; fingers are always lifted, even after an error. Pages that only enable touch handlers after feature-detecting a touch screen may still ignore desktop touch input.
- Result: `pointCount`, per-point `elementRef` and coordinates, and in DOM mode `canceled` (the page called `preventDefault`) and `clicked`.

## Actionability And Stale Refs

Input selectors preserve the first match when it is actionable. Otherwise Browser Bridge evaluates at most 25 candidates and proceeds only when one is uniquely preferable. It scrolls the selected target as needed, then rechecks rendered bounds, hidden/disabled/inert state, and pointer hit testing. Expect structured `ELEMENT_NOT_FOUND`, `ELEMENT_NOT_ACTIONABLE`, `ELEMENT_OBSCURED`, or `ELEMENT_AMBIGUOUS` errors rather than best-effort retargeting.

Successful targeted click, focus, type, fill, press-key, checked-state, option-selection, hover, and drag results report `resolution` and `execution` metadata. `cdp_press_key` and `scroll_into_view` use separate contracts. Explicit refs preserve exact identity. Stale refs fail by default; `recoverStale: true` allows a single same-document, unchanged-URL recovery only from a strong unique semantic descriptor, and reports old/new refs and matched fields. The recovery scan evaluates at most 100 same-tag candidates and returns `ELEMENT_AMBIGUOUS` with `reason: "scan_incomplete"` whenever additional candidates make uniqueness unprovable. Prefer a fresh query unless this strict recovery contract clearly applies.

After any DOM or CDP input, verify the intended application outcome with a targeted wait or structured read. Event dispatch alone is not proof that application state changed.

## JavaScript Dialogs

Dialogs are never accepted or dismissed automatically:

```bash
bbx call page.handle_dialog '{"action":"inspect"}'
bbx call page.handle_dialog '{"action":"accept","expectedDialogId":"00000000-0000-4000-8000-000000000000:1"}' # replace with inspected dialogId
bbx call page.handle_dialog '{"action":"dismiss","expectedDialogId":"00000000-0000-4000-8000-000000000000:1"}' # replace with inspected dialogId
```

`expectedDialogId` is checked immediately before the CDP command, but Chrome cannot atomically bind that command to the observation. A successful mutation reports `commandDispatched: true` and `atomicDialogBinding: false`. On `DIALOG_ACTION_CONFLICT`, inspect again and do not automatically repeat the mutation. Dialog text is returned only to the caller and is excluded from persisted action logs.

## Hover

Dispatch mouse events to trigger CSS `:hover` rules, tooltip display, dropdown menus, etc.

```bash
bbx hover el_abc123
bbx call input.hover '{"target":{"elementRef":"el_abc123"}}'
```

**Hold hover for inspection:** set `duration` (ms) to wait after hovering before the call returns. The pointer stays over the element until a later input moves it elsewhere, which then fires `mouseout`/`mouseleave`:

```bash
bbx call input.hover '{"target":{"elementRef":"el_abc123"},"duration":2000}'
```

Typical workflow - inspect a tooltip:

1. `dom.query` to find the trigger element → `elementRef`
2. `input.hover` with `duration: 2000`
3. While hover holds, `dom.query` for tooltip content (e.g. `[role="tooltip"]`)
4. `styles.get_computed` on tooltip to verify positioning

## Drag and Drop

Full drag-and-drop requires source and destination element refs:

```bash
bbx call input.drag '{"source":{"elementRef":"el_src"},"destination":{"elementRef":"el_dst"}}'
```

With pixel offsets for precise positioning:

```bash
bbx call input.drag '{"source":{"elementRef":"el_src"},"destination":{"elementRef":"el_dst"},"offsetX":5,"offsetY":5}'
```

DOM mode picks the sequence a browser would use:

- **Draggable sources** (`draggable="true"`, links, images): `pointerdown → mousedown → dragstart → pointercancel → drag → dragenter → dragover → drop → dragend`. `drop` only fires when the destination cancels `dragover`, as real drop zones must; otherwise it gets `dragleave`.
- **Other sources** (sortable lists, sliders, canvases, and other pointer-driven UIs): `pointerdown/mousedown`, ten interpolated `pointermove/mousemove` steps with the button held across whatever elements lie under the path (with over/out transitions), then `pointerup/mouseup` at the destination.

The result's `strategy` reports `html5` or `pointer`. CDP mode drives a real pointer drag either way.

Typical workflow - reorder a list:

1. `dom.query` to find draggable items → get source and destination `elementRef` values
2. `input.drag` from source to destination
3. `dom.wait_for` to confirm the DOM updated
4. `dom.query` to verify new order

## Finding Elements

### By text content

Find elements matching visible text. Faster than `dom.query` when you know the label:

```bash
bbx find 'Submit Order'
bbx call dom.find_by_text '{"text":"Add to Cart","selector":"button","exact":false}'
```

- `selector`: optional CSS selector to narrow search (e.g. `"button"`, `".sidebar"`)
- `exact`: `true` for exact match, `false` (default) for substring/case-insensitive

### By ARIA role

Find elements by explicit `role` attribute or implicit HTML role (e.g. `<nav>` → `navigation`):

```bash
bbx find-role button 'Save'
bbx call dom.find_by_role '{"role":"navigation"}'
bbx call dom.find_by_role '{"role":"heading","name":"Dashboard"}'
```

## Waiting

### Wait for DOM condition

```bash
bbx wait '.success-message' 10000
bbx call dom.wait_for '{"selector":".modal","state":"visible","timeoutMs":10000}'
bbx call dom.wait_for '{"selector":".spinner","state":"detached","timeoutMs":5000}'
```

- `state`: `attached` (exists in DOM), `detached` (removed), `visible` (non-zero size), `hidden`
- Uses MutationObserver + 250 ms polling fallback
- Returns `{found, elementRef, duration}` - NOT an error on timeout

### Wait for page load

```bash
bbx call page.wait_for_load_state '{"timeoutMs":10000}'
```

Use after clicking navigation links.

## Raw `bbx call` for Interaction Methods

Targeted DOM input methods require the target wrapped in a `target` object; `input.press_key` may omit it to use the active element. Do not pass `ref` or `elementRef` at the top level. `cdp.dispatch_key_event` targets the tab, while `input.scroll_into_view` accepts `target` but does not return actionability/execution metadata:

```bash
# CORRECT
bbx call input.click '{"target":{"elementRef":"el_xxx"}}'
bbx call input.click '{"target":{"elementRef":"el_xxx"},"button":"right"}'
bbx call input.type  '{"target":{"elementRef":"el_xxx"},"text":"hello"}'
bbx call input.focus '{"target":{"selector":"#search-input"}}'

# WRONG -- "Target not found"
bbx call input.click '{"ref":"el_xxx"}'
bbx call input.click '{"elementRef":"el_xxx"}'
```

The CLI shortcuts (`bbx click el_xxx`) handle this wrapping automatically, but `bbx call` passes params as-is.

## Interaction Flow

1. **Find target**: `dom.find_by_text`, `dom.find_by_role`, or `dom.query` → get `elementRef`
2. **Focus** if needed: `input.focus` (for keyboard input)
3. **Act**: `click`, `type`, `press_key`, `hover`, `drag`, `scroll_into_view`, etc.
4. **Inspect metadata**: confirm resolution strategy, hit test, stale recovery, and actual execution path
5. **Wait**: use `dom.wait_for` or an event-aware URL wait if the action triggers async updates
6. **Verify**: `dom.describe`, `styles.get_computed`, `page.get_state`, or `page.get_console`; never infer app success from dispatch alone

## Action rules in detail

Full text of the core skill's action rules.

16. **Act on what you can name** - when you know the label but not the selector, put a locator straight into the input target (`{"role":"button","name":"Save"}`, `{"label":"Email"}`, `{"text":"Load more"}`, `{"placeholder":"Search"}`, `{"testId":"submit"}`; add `nth` to pick among matches). Use `dom.find_by_text` / `dom.find_by_role` only when you need to look before acting. A locator must prove uniqueness over the scanned document, so on very large pages (thousands of rows) it can fail with `RESULT_TRUNCATED`; add `selector` with a narrow container-scoped CSS selector (for example `{"label":"Email","selector":"form input"}`) or use the `elementRef` from a scoped read instead of retrying the same locator. Locators and finders search shadow DOM and iframes, use real accessible names (`<label for>`, wrapping labels, `aria-*`, `alt`), and skip hidden matches (`hiddenMatches` counts them; `includeHidden: true` lists them).
21. **Read the effects before reading the page** - click, press_key, set_checked, select_option, and submitting type/fill return `effects` after a short settle: same-document `url` changes, `navigation: "unloading"`, newly opened `dialogs`, alert/status/live-region `messages`, the `focused` element, `dom` churn, the target's new state (`value`, `checked`, `expanded`, `removed`), and `newTabs` (`[{tabId, url}]`) when the action opened a popup or a `target=_blank` link; continue in that `tabId` instead of re-reading the opener. The summary digests them (`Effects: URL → /done; alert: "Saved"`). Only follow up with a read when the effects do not answer the question; `changed: false` does not prove the action did not execute. Pass `observe: true` to other actions, or `observe: false` to skip the settle. The settle waits for fetch/XHR requests the action started, then about 75 ms of DOM quiet (150 ms on pages where requests cannot be tracked), up to 500 ms. An observed click usually costs 100-250 ms versus under 10 ms with `observe: false`; skip it in scripted loops that verify outcomes another way.
22. **Let actions wait** - targeted actions wait up to `timeoutMs` (default 2500, max 15000, `0` disables) for the target to appear, become enabled/visible/unobscured, and stop animating. Do not add a separate `dom.wait_for` before an action. Honor the errors that remain after the wait, plus `resolution.waitedMs`. `cdp_press_key` and `scroll_into_view` use separate contracts; `input.fill.mode: auto` is a separate DOM setter/keystroke strategy.
23. **Stale recovery stays opt-in** - prefer re-querying. Use `recoverStale: true` once only when the same document/URL and a strong unique semantic descriptor should still identify the target; inspect `recovered`, old/new refs, and matched fields. A scan with more than 100 same-tag candidates fails as `ELEMENT_AMBIGUOUS`/`scan_incomplete` because uniqueness is not provable.
24. **Dialogs are explicit** - inspect first, then accept or dismiss only when intended. `expectedDialogId` is a pre-dispatch stale-decision check, not an atomic CDP binding; never auto-repeat `DIALOG_ACTION_CONFLICT`.
27. **Keep known steps inside the browser** - use one `input.perform` for authorized multi-step flows, such as fill fields, click, wait for success, then read the result. Set `returnLastResult: true` to get bounded final-step evidence without another tool call. For rhythm, games, or gestures, add `atMs` from the sequence start or `delayMs` after the previous step. Never issue input as parallel tool calls. Stop at decisions requiring new evidence or user approval, leave `continueOnError` off, and never blindly replay a partially completed flow.
28. **Use trusted input when the page needs a user gesture** - DOM-mode events are untrusted, so Chrome may refuse audio or media start, popups, clipboard writes, and fullscreen. `executionMode: "auto"` picks debugger input only for file inputs, media, `target=_blank` links, rich-text editors, or when the debugger is already attached (`execution.selectionReason` says why). Use `executionMode: "cdp"` to force it (click, hover, drag, type, fill, press_key, touch); `input.perform` accepts it once for every step. If a DOM click appears ineffective, inspect application state first. `changed: false` alone does not justify repeating it through CDP; choose another deliberate action only when new evidence establishes it is still needed. CDP input is not available for targets inside iframes.
29. **Simultaneous presses need touch** - a mouse has one pointer. For chords or multi-finger gestures use `input.touch` with several `points` (optionally `to` end positions for swipes and pinches); add `holdMs` to `input.click`/`input.press_key` when the press must last.

### Accessibility tree limits

`bbx a11y-tree` and `dom.get_accessibility_tree` are sensitive to `maxDepth` and `maxNodes`. Shallow runs can undercount interactive nodes on real pages, so widen those limits before treating a low interactive count as a bug.

For control discovery, prefer `compact: true` or `interactiveOnly: true`, then use role/name with `dom.find_by_role` to obtain an input ref. AX `interactive` means semantic/focusable, not currently visible, unobscured, or otherwise actionable; AX results are depth-limited partial topology and include truncation metadata even when `maxNodes` was not reached.
