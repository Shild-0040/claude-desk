# Changelog

All notable changes to Claude Desk are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.1.0] - 2026-12-31

A first-run helper, clearer startup errors and a README rewritten for people
who are new to the project. No change to how running sessions are read or
steered.

### Added

- `npm run setup` (`scripts/setup.mjs`): a first-run helper that asks for a
  passcode or generates a six-word one, stores only its scrypt hash with a
  random `sessionSecret`, and writes `config/secrets.json` with owner-only
  permissions. Non-interactive use: `npm run setup -- --passcode TEXT`;
  `--force` replaces an existing file and keeps its other keys.
- Clear startup messages. When `config/secrets.json` is missing, unreadable as
  JSON or lacks a valid `passHash` / `sessionSecret`, the server now names the
  problem and points to `npm run setup` instead of printing a bare error code.

### Changed

- README (English and Simplified Chinese) rewritten around what a new visitor
  needs first: a short explanation, real screenshots of the interface (with
  sample data), a diagram of how the phone, relay and computer connect, a
  three-command quick start, an honest note on how the project relates to
  Claude Code's own Remote Control, and a FAQ. Configuration tables and the
  optional integrations moved into collapsible reference sections; the
  repository layout lives in `CONTRIBUTING.md`.
- Login page: replaced two security claims that the deployment does not make
  ("end-to-end protected", "never shared with any third party") with an
  accurate description (passcode-protected; served by your own computer). The
  relay terminates TLS at Cloudflare, as `SECURITY.md` already documents.
- CI: upgrade `actions/checkout` from v4 to v7 and `actions/setup-node` from v4
  to v7 (Dependabot PRs #1 and #2). No runtime code or package contents
  changed.
- Test suite is now 157 tests.

### Security

- Override the `ws` dependency that `relay/worker`'s dev toolchain pulls in via
  `wrangler → miniflare` (miniflare pins the exact vulnerable `8.23.1`) to the
  patched **8.23.4** release. This clears two high-severity Dependabot alerts
  against the worker lockfile: GHSA-w7p6-25gg-jppr (uncaught `TypeError` while
  parsing WebSocket frames) and GHSA-25qv-j4h4-x525 (event-loop blocking on
  many tiny buffered chunks). `ws` is a dev-only, build-time dependency of the
  local Wrangler toolchain; the deployed Worker bundle does not include it, and
  no runtime code changed.
- Add `test/relay-worker-dependencies.test.mjs`: it asserts the worker override
  and lockfile stay on a patched `ws`, and that both lockfiles resolve packages
  only from the public npm registry.

## [1.0.1] - 2026-12-30

Patch release for a dependency security advisory in the optional legacy tunnel
provider. The local server, PWA, relay Worker and connector are unchanged.

### Security

- Override the transitive `axios` dependency of `localtunnel@2.0.2` from
  0.21.4 to the patched 0.36.0 release via npm `overrides`. localtunnel is only
  loaded by the opt-in legacy Quick Tunnel fallback; the main server and Worker
  never import axios. `npm audit` now reports zero vulnerabilities for both the
  root package and `relay/worker`, and the 24 Dependabot alerts on the original
  lockfile are resolved.
- Add `test/dependencies.test.mjs`: it asserts the resolved axios version and
  exercises localtunnel's real tunnel-metadata request against a local HTTP
  stand-in, guarding compatibility with the override.

### Changed

- Test suite is now 149 tests; CI runs it on macOS with Node 24 and bundle-checks
  the Worker on Linux.

## [1.0.0] - 2026-12-30

First public release, packaged as a standalone open-source repository.

### Added

- **Cloudflare Worker relay** (`relay/worker`) with a single SQLite-backed
  Durable Object: one outbound authenticated WebSocket per computer, fixed
  `*.workers.dev` address, automatic `ping`/`pong` heartbeats, request
  multiplexing, chunked responses up to 48 MiB, `/__win/*` role routing and a
  public liveness endpoint.
- **Relay connector** (`scripts/relay-connector.mjs`) for Node.js 22+: first-frame
  token authentication, outbound-only WSS connection, exponential reconnect,
  heartbeat watchdog, local state file and optional `public_url.txt` publication.
- **Shared wire protocol** (`relay/shared/protocol.mjs`) with tests for framing,
  chunking, authentication encoding and configuration validation.
- Example configuration files, a launchd template for the macOS connector,
  MIT license, contributor and security policies, issue/PR templates and a
  GitHub Actions CI workflow (tests on macOS with Node 24, Worker bundle check on Linux).
- English and Simplified Chinese documentation.

### Changed for the public release

- Model-gateway settings for the optional DeepSeek Harness adapter are now
  explicit environment variables (`DSH_GATEWAY_URL`, `DSH_CREDENTIALS_FILE`,
  `DSH_PROFILE`); the adapter no longer ships a default gateway URL.
- The optional Windows bridge base URL now defaults to `http://127.0.0.1:8000`
  and is overridden by `CW_BASE_URL` or `config/secrets.json`.
- Tests use neutral example paths, hostnames and auto-title codes.
- Lockfiles are generated against the public npm registry.
- Removed the deprecated, machine-specific bridge watcher and personal
  operational notes; the fixed-address relay supersedes rotating Quick Tunnels.

### Core features carried into the release

- Unified overview of live and historical Claude Code sessions, optional
  DeepSeek Harness sessions and optional remote Windows windows.
- One-to-one message delivery to real interactive terminal windows, including
  in-place input to existing Terminal-hosted processes.
- Durable phone outbox with queueing, withdrawal, pause/park and resume;
  in-flight turns are never silently replayed after a restart.
- Open new native terminal windows from the phone, with workspace allow-listing.
- Readable default titles and a private rename overlay that never edits agent
  transcript files; explicit close with confirmation.
- Passcode login with scrypt hashing, HMAC-SHA-256 stateless session cookies
  (`HttpOnly`, `SameSite=Strict`, `Secure` behind TLS), per-IP login throttling,
  strict security headers and server-held credentials for the Windows bridge.
- Dependency-free mobile-first PWA with Markdown rendering, syntax
  highlighting and HTML sanitisation using vendored libraries.
- Optional opt-in DeskLink native bridge over a Unix domain socket.
- Optional legacy Quick Tunnel supervisor (`scripts/tunnel*.mjs`).

[Unreleased]: https://github.com/Shild-0040/claude-desk/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/Shild-0040/claude-desk/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/Shild-0040/claude-desk/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/Shild-0040/claude-desk/releases/tag/v1.0.0
