# Publishing

This is a maintainer document, not an end-user setup guide. End users should
start with [quickstart](./quickstart.md).

This repo publishes three kinds of release artifacts:

1. The Chrome extension ZIP on GitHub Releases and for manual Chrome Web Store submission
2. Six Go executables on the public GitHub `v<version>` release
3. The npm bootstrap/launcher package, which selects native releases at installation

The extension depends on the local native host installed by `bbx install`. npm is the bootstrap and launcher, with zero runtime npm dependencies; the Go executable provides the CLI, native host, daemon, and MCP server. Global npm installation downloads the latest stable binary, or a native version selected with `BBX_VERSION`, and initializes browser registration. Local dependency installation does not register browsers. If scripts were skipped, the first command downloads the binary and the user runs `bbx install` explicitly.

Keep the Chrome Web Store ID in `extensionId` in [protocol/install-targets.json](../protocol/install-targets.json). Add each verified store-assigned ID to `additionalStoreExtensionIds`, keyed by store name, then run `make generate-protocol`. Never add placeholders: each ID grants access to the native host. The Go release selected by npm or the standalone installer must include the new ID for automatic setup to work. Use plain `bbx install` for store builds and `bbx install <extension-id>` for unpacked builds.

## Version source

For local work, edit only `manifest.json.version`. `make sync-version` mirrors it into `package.json` and both root version entries in `package-lock.json`. Extension/native build targets synchronize these files automatically. Packing the npm launcher does not synchronize versions or require native binaries. `make generate-protocol` also refreshes the embedded Go catalog.

In release pipelines, the Git tag is authoritative even when the checkout contains an older version. The workflow resolves `refs/tags/vX.Y.Z`, synchronizes the extension/npm metadata, and regenerates the catalog before checking or building artifacts. Other pipeline systems can supply the same tag through `RELEASE_TAG`. Branch and pull-request refs do not override the manifest.

The combined release workflow labels all artifacts with that resolved version. This naming convention does not bind npm installations to that native version. Tags must use stable `vX.Y.Z` versions compatible with Chrome's numeric manifest version; prerelease suffixes are rejected.

## Release checklist

1. Set the local version in [manifest.json](../manifest.json) and run `make generate-protocol`. Do not edit npm version mirrors independently.
2. Run `npm install` if dependencies changed.
3. Run `make release-check`.
4. In npm package settings, add a GitHub Actions trusted publisher for this repository and workflow file `release.yml`.
5. Verify the [macOS signing setup](#macos-signing-and-rehearsals) before pushing the release tag `v<version>`. GitHub Actions takes the release version from this tag, runs checks, builds all native targets after tests, signs and notarizes both macOS binaries, verifies the GitHub release draft, publishes it, then publishes npm.
6. After the first successful trusted publish, set npm package publishing access to require 2FA and disallow tokens, then revoke any old automation token.
7. Upload the extension ZIP from `dist/browser-bridge-extension-v<version>.zip`.
8. Complete the Chrome Web Store listing, privacy fields, and reviewer instructions.
9. Smoke-test the published extension against the published CLI using `bbx install`.

## macOS signing and rehearsals

Restrict the `macos-signing` GitHub environment to **tags** matching `v*`.
Only trusted maintainers should be able to create these tags. The `macos`
signing step uses all seven settings below. The Ubuntu `notary` step receives
only the P8 key, key ID and issuer ID. Both jobs have read-only repository
access and request no GitHub deployment.

| Kind | Name | Value |
| --- | --- | --- |
| Secret | `APPLE_CERTIFICATE_P12_BASE64` | Base64 of a password-protected Developer ID Application certificate and private key |
| Secret | `APPLE_CERTIFICATE_PASSWORD` | P12 export password, as plain text in the secret field |
| Secret | `APPLE_API_KEY_P8_BASE64` | Base64 of the App Store Connect team key's `.p8` file |
| Variable | `APPLE_SIGNING_IDENTITY` | Full `Developer ID Application: Name (TEAMID)` identity |
| Variable | `APPLE_TEAM_ID` | Ten-character Apple Developer Team ID |
| Variable | `APPLE_API_KEY_ID` | Key ID of the team key with Developer access |
| Variable | `APPLE_API_ISSUER_ID` | App Store Connect issuer UUID |

### Rehearse without publishing

Use a reviewed commit containing **this version** of the workflow. Once the
workflow is on the default branch, create a dedicated tag such as
`v2.7.3-rehearsal` on that commit. The suffix excludes it from release pushes
but matches the environment's `v*` tag rule. Never use a new plain `vX.Y.Z`
tag for testing: pushing one starts publication. Older tags run their own
workflow definitions, which may publish on manual dispatch.

Manually run **Release** on the rehearsal tag. For example, when ready to run
the remote check, use `gh workflow run release.yml --ref v2.7.3-rehearsal`.
The manual job builds both targets with the numeric version from the tag.
Neither mode uploads Actions artifacts, creates a GitHub release, or runs npm
publication. Check the `macos` job log for both architecture checks and the
Apple result. A skipped signing job (for example on a branch) is not a pass.

- **Default, `notarize=false`:** Import the P12 in a disposable keychain, sign
  temporary copies with secure timestamps, and check the certificate identity,
  team, hardened runtime and size. `notarytool history` authenticates the P8,
  Key ID and Issuer ID. Empty history is fine. This contacts Apple but sends no
  binaries and discards both signed copies. It cannot prove Apple will accept
  a submission.
- **Full, `notarize=true`:** Add `-f notarize=true` to the dispatch command.
  This sends **both signed binaries to Apple** in one temporary ZIP and can
  issue real tickets. After submission the Mac exits. Ubuntu checks Apple's
  status every 30 seconds for up to one hour. It requires `Accepted`, the
  submitted ZIP's SHA-256 and a ticket for each code hash in Apple's log.
  Release pushes additionally verify both executables online with `codesign`
  on a fresh Mac before publication. Standalone binaries
  [cannot be stapled](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow).
  After a timeout, **re-run failed jobs** to resume the existing submission.
  Re-running the signing job would create a new submission. Use the logged
  submission ID with `notarytool info` or `notarytool log` for diagnostics.

`make release-check` remains local and credential-free. On a trusted Mac with
the seven settings securely supplied in the environment, `make check-macos-signing`
and `make sign-macos` implement the two modes above on existing release builds.
The latter waits locally and verifies both executables before returning.
Both need the Apple command-line tools, Node, `jq` and `zip`. Test the finalized
`--self-test` on each native architecture with automatic updates disabled,
and check a quarantined first launch and browser-initiated update on clean Macs.

## Build The Extension ZIP

The repo now includes a reproducible packaging step:

```bash
make package-extension
make check-extension-zip
```

That compiles the extension's TypeScript sources, stages browser JavaScript and assets in `dist/ext/`, and writes the upload artifact below. The ZIP excludes TypeScript sources, declarations, and development source maps.

```bash
dist/browser-bridge-extension-v<version>.zip
```

## Publish release assets and npm

The native publishing manifest contract is:

```ts
{
  version: string;
  artifacts: Record<string, { asset: string; sha256: string; bytes: number }>;
}
```

It contains exactly these platform keys and GitHub asset names:

| Platform key | Asset |
| --- | --- |
| `darwin-arm64` | `bbx-darwin-arm64` |
| `darwin-x64` | `bbx-darwin-x64` |
| `linux-arm64` | `bbx-linux-arm64` |
| `linux-x64` | `bbx-linux-x64` |
| `win32-arm64` | `bbx-windows-arm64.exe` |
| `win32-x64` | `bbx-windows-x64.exe` |

The wrapper queries GitHub Releases independently of its npm version. By default it installs the latest stable release. `BBX_VERSION` selects an extension release line such as `2.0`, choosing its highest stable patch, or an exact native version. It downloads `https://github.com/koltyakov/browser-bridge/releases/download/v<nativeVersion>/<asset>`, checks the size from GitHub asset metadata and SHA-256 from that release's `checksums.txt`, then runs an isolated executable self-test.

Run `make package-native-all` after tests, then sign and notarize the two Darwin files before native publishing. Native publishing calls `scripts/prepare-npm.mjs`, which requires all six expected binary files in `dist/cli`, rejects empty files and files at or above 12,000,000 bytes, then hashes the files and atomically writes `packages/npm/native-manifest.json` for release verification. The publisher compares both macOS digests with the signing job's outputs before writing `checksums.txt` or contacting GitHub. Do not commit this generated manifest or bundle it in npm.

Extension ZIPs use sorted paths and fixed metadata so reruns with the pinned
Node version produce the same archive. For older ZIPs made by platform tools,
publishing also accepts identical validated file contents despite timestamp or
compression differences. It reuses the original published ZIP bytes and never
overwrites them. Changed payloads, unsafe ZIP entries, and native binary hash
mismatches still stop publication before any missing assets are uploaded.

The tarball contains only `packages/npm/bin`, `packages/npm/src`, and package metadata/license/docs. Packing requires no native binaries. Go binaries live on GitHub Releases. Shared TypeScript helpers in `protocol/` support browser builds and generation; they are not a published runtime or client library. `npm ci` in a source checkout skips the wrapper bootstrap, so CI does not download a published release during dependency installation.

The release workflow uses Node builtins and `gh` to publish native assets and the extension ZIP. `make publish-release` requires the current version's packaged ZIP and publishes it as `bbx-browser-extension.zip`. It creates a draft if needed, requires the tag to exist, and downloads existing assets to compare their size and digest before uploading missing assets. Uploads never use `--clobber`. A mismatched existing asset fails the release; publish a new version rather than replacing bytes already verified by installations. `checksums.txt` continues to cover only the native binaries, and `make publish-native` remains available for native-only publishing.

An existing draft is resumed without deleting or moving its tag. The publisher
verifies every attached expected asset before uploading anything, rejects unknown
attachments, and uploads only missing assets. It then re-reads the release and
verifies the complete required set before changing only its draft status.
The title, notes, prerelease status, and existing asset bytes are preserved.
Failed uploads or verification leave the draft unpublished for a later rerun.
If publication succeeded but its response was lost, a rerun verifies the public
release without publishing it again. Missing tags and mismatched assets fail
closed; the publisher never recreates a deleted tag.

For a failed publishing job, **re-run failed jobs** in the original push run
to reuse `release-files`, `signed-darwin` and the original job outputs.
Re-signing changes the secure timestamp and digest. Never rebuild or re-sign
to complete a partial release. If the original verified files are unavailable,
stop and use a new version.

For a fresh manual fallback, run checks and build the extension first. On macOS:

```bash
make package-native-all
make sign-macos
```

Supply the `arm64` and `x64` digests printed by `make sign-macos` as
`BBX_SIGNED_ARM64_SHA256` and `BBX_SIGNED_X64_SHA256` respectively in the
publishing environment. Both publication targets require these values.

```bash
make publish-release
make pack-dry-run
make pack
make publish-npm ARGS=--provenance
```

Authenticate `gh` with permission to create releases in `koltyakov/browser-bridge`. The release tag must already exist remotely. `make package-npm` packs only the launcher and does not build or publish native assets. `make publish-npm` selects the resolved version's tarball; override it with `TARBALL=path` if needed.

The tag workflow publishes npm through trusted publishing with OIDC. Only the `publish` job uses the `release` environment and `contents: write` for GitHub assets. A dependent npm job downloads that run's tarball and uses `id-token: write` without an environment, preserving the npm publisher's OIDC identity. The workflow retains the npm tarball and extension ZIP as artifacts.

Trusted publishing requires npm CLI `11.5.1+`. The release workflow upgrades npm explicitly before running `npm publish`; if publish fails with `E404` or authentication issues, verify the workflow still prints an npm version at or above that threshold.

## Native distribution

Native binaries are distributed through versioned GitHub releases. The npm
launcher selects a stable release, verifies its size and SHA-256 checksum, and
runs the executable self-test before installation.

Apple signing credentials are confined to macOS signing. The updater does not
require a separate metadata release or renewal job. Standard binaries discover stable versioned GitHub releases
directly and verify each native asset against that version's `checksums.txt`.
Publish the complete native asset set and checksums before exposing a release
as public. Existing versioned assets remain immutable.

The newest installed extension selects the automatic `major.minor` release
line. Reconnect checks and periodic daemon checks install the latest patch in
that line. Existing binaries without a configured updater need a one-time native
upgrade to a release containing this implementation; an extension update cannot
add the missing native code. See [automatic native updates](./native-cli.md#automatic-native-updates)
and [migration requirements](./native-cli.md#one-time-upgrade-for-unconfigured-installations).

## Chrome Web Store Submission

### Store assets you still need to prepare manually

- At least one real product screenshot
- One 440x280 promotional image
- A privacy policy URL
- Support/contact URL or support email in the developer dashboard

The manifest now includes packaged extension icons, but the promo image and screenshots are store-listing assets, not files inside the extension ZIP.

### Single purpose statement

Use one narrow sentence. Suggested draft:

`Browser Bridge lets a connected developer agent inspect and patch web pages in an explicitly enabled Chrome window through a native messaging bridge on the browser machine.`

The text in this document is guidance only; it is not uploaded automatically. Before every submission, manually compare the Chrome Web Store dashboard listing, privacy answers, and reviewer instructions with this document and the current source behavior, then update both sides together.

### Permission justifications

Use reviewer-facing explanations tied to the product purpose:

- `debugger`: used on demand for Chrome DevTools Protocol reads and page-context evaluation, screenshots, depth-limited accessibility data, native pointer/text dispatch, explicit JavaScript dialog inspection/accept/dismiss, optional bounded all-resource network metadata, and related debugger-backed inspection helpers; Browser Bridge coordinates short operations or explicit capture/interception ownership rather than attaching permanently
- `alarms`: periodically wakes the Manifest V3 service worker while a browser window is explicitly enabled so native messaging and bridge routing remain responsive; the alarm is cleared when access is disabled
- `nativeMessaging`: required to communicate with the local Browser Bridge daemon
- `scripting`: used to inject and coordinate the scoped page instrumentation flow
- `sidePanel`: provides the side panel control surface
- `storage`: persists enabled-window approval, bounded recent action summaries, and setup/UI state for the current browser session
- `tabs`: enumerates tabs and validates that a request stays inside the enabled window
- `host_permissions` on `<all_urls>`: needed because the tool is designed to inspect whichever site the user explicitly approves, not a fixed site list

Reviewers will likely scrutinize `debugger`, `nativeMessaging`, and `<all_urls>`. Keep the listing language narrow and explicit about user approval, the local extension/native-host path, and the separately configured authenticated remote option. Do not describe raw remote TCP as encrypted.

### Privacy fields

Current expected answers with the code as it exists today:

- Remote code: do not default this to `No`. Browser Bridge can execute user-requested expressions in page context through the Chrome Debugger API. Answer this honestly in the dashboard and explain that the extension does not load remote-hosted extension scripts.
- Data collection: disclose the page data the product can access for the enabled window, including browsing/page content, DOM/style/layout and semantic accessibility data, console output, fetch/XHR and optional all-resource network metadata, dialog messages/default prompt text, storage key and IndexedDB metadata and deliberate exact sensitive values when requested (IndexedDB records only with the user's opt-in setting), screenshots when requested, and native pointer/text actions
- Sensitive reads: verify ordinary storage is metadata-only; exact values use a distinct sequential, non-retryable, atomic method with visible warning activity and no value retention in logs/diagnostics
- Network exclusions: CDP network lists and HAR exports omit bodies, cookies, and authorization headers and redact URL credentials, fragments, and query values. Reading a captured response body requires both the user's sensitive-read setting and a capture started with body buffering.
- Cookie access: the extension does not request the `cookies` permission or offer a cookie reader. Explicit page evaluation has the same `document.cookie` access as the page's own scripts.
- Diagnostics and stale recovery: explain that persisted diagnostic summaries exclude dialog text and sensitive payload values, while optional same-document stale recovery keeps bounded in-memory hashed semantic descriptors rather than writing ref attributes into the page
- Data sale: `No`
- Data handling: the extension and native host communicate on the browser machine, and local clients are the default; an explicitly configured authenticated remote destination can receive results over the user's own SSH tunnel or network route, and a connected agent or IDE may still forward data onward under its own policy
- Privacy policy: must clearly state what data the extension can access, that approval is window-scoped, and that Browser Bridge itself does not operate a Browser Bridge cloud service

If product behavior changes, update the privacy answers before submission.

### Reviewer test instructions

Google marks the Test Instructions tab as optional, but Browser Bridge should still provide it because the product depends on local CLI/native-host setup. Suggested draft:

1. Install the published extension from the Chrome Web Store listing.
2. Install Node.js 20+ on the same machine.
3. Run `npm install -g @browserbridge/bbx`.
4. Run `bbx install`.
5. Run `bbx doctor`, then `bbx status`. If the daemon is still unavailable, run `bbx-daemon` and repeat those checks.
6. Open any normal web page in Chrome.
7. Open the Browser Bridge popup or side panel and enable Browser Bridge for the current browser window.
8. Run `bbx tabs`, `bbx page-text`, `bbx call dom.query '{"selector":"body","maxNodes":5}'`, `bbx call styles.get_computed '{"selector":"body"}'`, and `bbx call dom.get_accessibility_tree '{"maxNodes":20,"maxDepth":3,"interactiveOnly":true}'`. Confirm each returns bounded structured data from the enabled window.
9. On a test page with a button and text field, query each element to obtain its ref. Run DOM click/type calls and verify the page state with DOM reads. Repeat with raw `input.click` or `input.type` using `executionMode: "cdp"`, and verify again. Confirm targeted calls include resolution/execution metadata; `cdp_press_key` and `scroll_into_view` use separate contracts. This demonstrates native input without claiming dispatch guarantees application state.
10. Apply a temporary style or text patch, list it, and explicitly roll it back. Apply another temporary patch, disable or switch the enabled window, and confirm Browser Bridge attempts best-effort cleanup while the original document remains available. Do not treat automatic cleanup as guaranteed after navigation or document replacement.
11. On a test page that opens an alert/confirm/prompt, run `bbx call page.handle_dialog '{"action":"inspect"}'`, copy the returned `dialogId` (`<uuid>:<generation>`), then pass that exact value as `expectedDialogId` to an explicit accept or dismiss call. Confirm no dialog is changed by inspection alone and do not automatically repeat a conflict.
12. Run `bbx call page.wait_for_load_state` with a URL condition on a normal or SPA route and confirm `finalUrl` and `observedNavigationKind` are returned.
13. Trigger one fetch/XHR and confirm `bbx network` returns bounded metadata. Then run the CDP network lifecycle in order: `start`, reproduce one page/resource load, `read`, then `stop`. Confirm lifecycle/drop metadata is present and URL query values are redacted. Do not expect events from before `start` or any bodies/cookies/authorization values.
14. Request a tight element or region screenshot and confirm image data is returned only for the enabled window. Check `bbx console` after generating a test console message and confirm bounded console output is returned.
15. Disable access in the popup or side panel and confirm a subsequent tab-bound request returns `ACCESS_DENIED` until access is enabled again.
16. Confirm the packaged `manifest.json` permissions are exactly `alarms`, `debugger`, `downloads`, `nativeMessaging`, `scripting`, `sidePanel`, `storage`, `tabGroups`, and `tabs`, with `<all_urls>` host access. `downloads` enables browser-managed large downloads and progress/control; BBX exposes only downloads it starts.

## Post-Publish Follow-Up

- Update [README.md](../README.md) and [quickstart.md](./quickstart.md) if the Chrome Web Store URL changes.
- Re-run a live flow with `bbx install` after the first published build is available.
