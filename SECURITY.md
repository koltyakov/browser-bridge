# Security Policy

Browser Bridge gives coding agents structured access to a real browser profile. The daemon,
native messaging host, Chrome extension, CLI, and MCP server are all part of the trusted
path between an agent and the user's browser, so security reports are taken seriously.

## Supported Versions

Only the latest version published to npm (`@browserbridge/bbx`) and the Chrome Web Store
receives security fixes. Older versions are not patched retroactively; upgrade to the
latest release before reporting.

The default `compatible` native auto-update policy follows the newest installed
extension's `major.minor` line for both npm and standalone installations. It
discovers only stable versioned releases in the fixed
`koltyakov/browser-bridge` GitHub repository and never downgrades. Downloads verify
the versioned `checksums.txt`, exact size, SHA-256, and executable self-test.
This trusts GitHub repository ownership and TLS, not an independent publisher
signature. Cached local integrity records permit offline startup and rollback;
they do not protect against a compromised local account. Legacy signed records
still require their original signatures. Exact native version pins and an
explicit `auto-update off` opt out. An older selected extension line may
intentionally select an older release than the latest security-supported version.

## Reporting a Vulnerability

Please do **not** open a public GitHub issue for security vulnerabilities.

Report privately via GitHub's security advisory form:
<https://github.com/koltyakov/browser-bridge/security/advisories/new>

Include the affected component (daemon, native host, extension, CLI, MCP server), a
reproduction, and the impact you believe it has. Reports are acknowledged as quickly as
possible; fixes for confirmed vulnerabilities are prioritized over regular development.

## Scope

In scope:

- The bridge daemon: transport auth (socket permissions, TCP auth token), request routing,
  and the opt-in proxy/remote mode.
- The native messaging host and its manifest installation.
- The Chrome extension (MV3 service worker, content scripts, CDP usage).
- The `bbx` CLI and MCP server, including config/skill installation paths.

Out of scope:

- Vulnerabilities in Chrome, Node.js, or other dependencies (report upstream).
- Issues requiring an already-compromised machine or browser profile.
- The inherent capability of the tool itself: an agent authorized to use Browser Bridge
  can, by design, read and manipulate pages in the connected browser profile. See
  [PRIVACY.md](https://github.com/koltyakov/browser-bridge/blob/main/PRIVACY.md) and
  [docs/agent-permissions.md](https://github.com/koltyakov/browser-bridge/blob/main/docs/agent-permissions.md)
  for the intended trust model.

## Design Notes

- By default the daemon listens on a user-owned Unix socket (mode `0700` directory) or,
  on Windows, a named pipe / localhost TCP.
- Any TCP listener requires random 256-bit credentials stored with mode `0600`.
  Agents and the Chrome native host use distinct credentials, so a remote agent
  token cannot register an extension-role socket. Registration without the
  role-appropriate credential is rejected and comparison is constant-time.
- Setup mutation is accepted only from the local socket or authenticated native
  host. A TCP agent remains non-local even when its peer address is loopback,
  preventing SSH port forwarding from turning remote access into local control.
- Daemon connections, registration time, malformed input, pending requests, and
  per-client pending requests are bounded to limit resource exhaustion.
- File staging and artifact access use daemon-issued connection identities.
  Copying a client ID or agent session label does not grant access to another
  connection's file data. Artifacts are deleted on disconnect. Staged uploads
  become inaccessible on disconnect and expire within five minutes.
- Artifact ingress checks the requesting connection, routed extension, request
  ID, artifact kind, chunk order, declared size, and SHA-256 checksum. File writes
  account for partial writes and abort on failure before acknowledging progress.
- TCP authentication does not encrypt traffic. Use SSH or another encrypted
  tunnel for remote connections. The default proxy listener is loopback-only;
  exposing plaintext TCP requires an explicit unsafe option.
- Proxy mode (LAN exposure) is opt-in via `bbx proxy enable` and always provisions a
  token; an invalid `bindHost` in the config rejects the config rather than widening
  the bind address.
- Incidental persisted activity and daemon logs recursively redact sensitive keys,
  URL credentials/fragments/query values, and local path prefixes.
- Ordinary Web Storage reads return key/presence metadata only. The separate
  `sensitive.read` method requires one exact key, is excluded from batches and
  automatic retries, and returns a value whole or fails atomically.
- `sensitive.read` response bodies additionally require the user's
  `allowResponseBodyReads` setting (default off) and a CDP capture on the same
  tab that opted in with `bodies`. Reads are limited to that capture's recorded
  requests, capped at 256 KiB inline, and never written to logs, HAR, or
  artifacts. Over the remote proxy the daemon refuses them unless the browser
  machine sets `--remote-sensitive-reads allow`.
- Activity recordings that ask for response bodies (`session.start` with
  `bodies`) need the same setting and get the same remote refusal. Turning the
  setting off during a recording stops further body collection. Recorded bodies
  are part of the exported evidence and, with `durable`, of the private journal.
  WebSocket and server-sent event payloads (`messages`) are a separate recording
  option that this setting does not cover.
- IndexedDB records require `allowIndexedDBReads` (default off) and follow the same remote refusal. IndexedDB is read in the owning frame's document,
  opening only existing databases without a version and closing on
  `versionchange`, so BBX never creates, upgrades, or blocks a database.
  IndexedDB metadata (`page.get_storage`) never includes values or
  records, and the action log keeps no database, store, or key names.
- Fetch/XHR and console capture run in the inspected page's main JavaScript
  world. Results are therefore marked `integrity: "untrusted"`, copied through
  strict bounded schemas, and never treated as daemon or extension authority.
- Request interception rules are bounded per tab; patterns, bodies, and headers
  have protocol-level size limits and URL matchers are compiled once per rule.
