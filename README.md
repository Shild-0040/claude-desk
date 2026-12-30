<div align="center">

# Claude Desk

**Your terminal agents, in your pocket — without moving them off your computer.**

A self-hosted, mobile-first web console that reads and drives the real Claude Code
windows already running in your terminal, keeps your history private, and stays
reachable through a fixed-address Cloudflare Worker relay.

English · [简体中文](README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

</div>

---

## Why this exists

Most "remote Claude Code" tools wrap the CLI in a new session manager, so the
agent you actually use in Terminal is not the one you control from your phone.
Claude Desk takes the opposite route: it observes the transcripts and live
processes that Claude Code already writes on your Mac, and types your phone
messages back into those same terminal windows. Nothing is forked, migrated or
re-hosted.

The original way to reach it from outside the home network was an anonymous
Cloudflare Quick Tunnel. Those hostnames rotate and connections drop. Claude
Desk now ships its own tiny relay instead:

- **Cloudflare Worker + one SQLite-backed Durable Object** (`relay/worker`),
  giving you a stable `https://<worker>.<subdomain>.workers.dev` address.
- **One outbound WebSocket** from each computer (`scripts/relay-connector.mjs`);
  no inbound ports, no port-forwarding, no third-party tunnel daemon.
- **The relay is only a pipe.** Login, cookies, CSP, permissions and every
  feature stay in the local server. Tokens never travel in URLs.

## Features

- **One inbox for every live agent** — Claude Code sessions on this Mac,
  optional DeepSeek Harness sessions, optional windows on a Windows bridge, and
  archived conversations, merged into a single overview with online/busy
  indicators.
- **Talk to the original window** — messages are delivered one-to-one into the
  real interactive process. Existing macOS Terminal-hosted windows are targeted
  in place when possible; phone-started windows run inside a private `tmux`
  server that Claude Desk supervises.
- **Open new native windows from your phone** — choose Claude Code or
  DeepSeek, pick an allow-listed workspace, and the window appears on the
  desktop as a normal terminal you can also walk over to and type in.
- **A phone outbox that does not lose messages** — send while a turn is
  running and your text queues durably; withdraw a queued message, pause and
  park work, or resume it later. An in-flight turn is never silently replayed
  after a crash or restart.
- **Readable names and explicit close** — auto-generated CLI codes become
  folder-and-time titles or the first prompt; you can rename any window. Names
  live in a private overlay and never touch Claude Code's files. Closing a
  window requires confirmation and refuses to interrupt work unless you
  explicitly confirm.
- **Rich, private transcripts** — Markdown, syntax highlighting and sanitised
  HTML rendered entirely client-side; images and large tool results are served
  from your own cache. There is no telemetry and no analytics script.
- **Installable PWA, zero build step** — a vanilla JS/CSS front end served by a
  dependency-free Node.js backend.
- **Security by default** — scrypt-hashed passcode, HMAC-signed `HttpOnly`
  session cookies (`SameSite=Strict`, `Secure` behind TLS), strict CSP and
  security headers, per-IP login throttling, constant-time relay token checks,
  separate Windows-role token support, and server-held bridge cookies.
- **Optional extras** — an opt-in Unix-socket DeskLink native bridge and a
  legacy Quick Tunnel supervisor for networks where a fixed relay is not an
  option.

> [!WARNING]
> Claude Desk can type into agents that are allowed to run shell commands and
> edit files. Phone-started windows deliberately launch with the agent's
> unattended presets (`--dangerously-skip-permissions` for Claude Code,
> `danger-full-access` with approval policy `never` for the DeepSeek adapter).
> Anyone who has your passcode effectively has that power. Read
> [SECURITY.md](SECURITY.md) before exposing an instance.

## Architecture

```text
  Phone / tablet / laptop browser
        │  HTTPS  (passcode login → HttpOnly session cookie)
        ▼
  ┌──────────────────────────────────────────────────────────┐
  │ Cloudflare Worker  "claude-desk-relay"      (relay/worker) │
  │   Durable Object "gateway" — one SQLite-backed instance   │
  │   /__desk_relay/tunnel   authenticated connector socket   │
  │   /__desk_relay/status   public liveness metadata         │
  │   /__win/*  → routed to the Windows-role connector        │
  └──────────────────────────▲───────────────────────────────┘
                             │  outbound WSS; first frame = AUTH(token, role)
             ┌───────────────┴────────────────┐
             │                                │
   scripts/relay-connector.mjs        scripts/relay-connector.mjs
   role = "mac"                       role = "win"   (optional)
             │ HTTP to 127.0.0.1:8787           │ HTTP to your Windows bridge
             ▼                                ▼
  ┌─────────────────────────┐      ┌──────────────────────────────┐
  │ Claude Desk local server │      │ Windows bridge (external,    │
  │  auth · API · PWA assets │      │ not part of this repository) │
  └───────────┬─────────────┘      └──────────────────────────────┘
              │
     tmux + Terminal.app windows · ~/.claude transcripts (read-only)
     optional DeepSeek Harness adapter · private data/ dir
```

The connector protocol multiplexes HTTP requests over one WebSocket with a
compact binary framing (`relay/shared/protocol.mjs`): one small response per
frame when it fits, chunked frames up to 48 MiB otherwise. Heartbeats are plain
text `ping`/`pong`, answered automatically by the Durable Object even while it
is hibernating. See [relay/README.md](relay/README.md) for the protocol and
operational details.

## Repository layout

```text
server.mjs                    executable entry point (sets a private umask)
src/
  server.mjs                  HTTP server, routes, static files, auth wiring
  auth.mjs                    scrypt passcode hash, HMAC sessions, login throttle
  local-store.mjs, local.mjs  read-only catalogue of local Claude Code transcripts
  dsh.mjs                     optional DeepSeek Harness adapter (macOS)
  window-host.mjs             tmux-hosted windows & Terminal.app targeting
  runner.mjs                  MacOutbox: durable queue, withdraw, pause, resume
  remote.mjs, present.mjs     optional Windows bridge client & unified overview
  titles.mjs                  readable titles + private rename overlay
  native-bridge.mjs           opt-in DeskLink Unix-socket adapter
  env.mjs                     clean environment for spawned terminals
public/                       PWA: HTML/CSS/JS, service worker, vendored renderers
scripts/
  relay-connector.mjs         Worker relay connector (Node ≥ 22)
  tunnel*.mjs                 optional legacy Quick Tunnel supervisor
relay/
  shared/protocol.mjs         frames shared by Worker and connector
  worker/src/index.js         Worker + Relay Durable Object
  worker/wrangler.jsonc       deployment definition
  claude-desk-relay.plist.example   launchd template for the macOS connector
bin/deepseek1214.mjs          optional interactive DeepSeek Harness launcher
config/*.example.json         configuration templates (copy, never commit real ones)
test/                         148 tests on the built-in node:test runner
```

## Requirements

- **Node.js 22 or newer** (`.nvmrc` pins 22). No global frameworks.
- **macOS** for the local backend: Claude Code's data under
  `~/.claude/projects` and `~/.claude/sessions`, `tmux` for steering/new
  windows, and Terminal.app for in-place delivery to existing windows. Viewing
  history works without `tmux`; sending and opening windows need it.
- A **Cloudflare account** (the free plan is sufficient for light personal use,
  subject to Cloudflare's current limits) only if you want the fixed public
  relay. Local-only use needs no account.
- Optional: a Windows machine running a compatible bridge, the DeepSeek
  Harness CLI, or `cloudflared` for the legacy Quick Tunnel script.

## Quick start (local, macOS)

```bash
git clone https://github.com/Shild-0040/claude-desk.git
cd claude-desk
npm ci

# 1. Create your private configuration.
mkdir -p config && chmod 700 config
cp config/secrets.example.json config/secrets.json

# 2. Put a real passcode hash into passHash.
node -e "import('./src/auth.mjs').then(m => console.log(m.hashPasscode(process.argv[1])))" 'choose-a-long-unique-passcode'

# 3. Put a random secret into sessionSecret (64 hex chars).
openssl rand -hex 32

# 4. Edit config/secrets.json with those two values, then lock it down.
chmod 600 config/secrets.json

# 5. Start the server.
npm start
```

Open <http://127.0.0.1:8787> and sign in with the passcode you hashed. Runtime
state is created under `data/` and is private to your account. Keep the
terminal running; for an always-on setup use your preferred supervisor
(`launchd`, `tmux`, `systemd`, etc.).

`config/secrets.json` fields:

| Field | Required | Meaning |
| --- | --- | --- |
| `passHash` | yes | Output of `hashPasscode` (`scrypt$N$r$p$salt$hash`). Never store the plain passcode. |
| `sessionSecret` | yes | Key for signing session cookies, at least 32 characters. Rotate to sign everyone out. |
| `port` | no | Local port; default `8787`. `PORT` overrides it. |
| `remoteBaseUrl` | no | Base URL of an optional Windows bridge or its relay route (`…/__win`). `CW_BASE_URL` overrides it. |
| `remoteCookie` | no | Session cookie for that bridge, held only on the server and never sent to browsers. |

Useful environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` / `HOST` | `8787` / `127.0.0.1` | Local listen address. Keep it on loopback. |
| `CW_BASE_URL` | — | Overrides the Windows bridge URL from secrets. |
| `CLAUDE_DESK_DSH_DIR` | `data/ds` | Where the normalized DeepSeek projection lives. |
| `CLAUDE_DESK_DSH_BIN` | `~/.local/bin/deepseek1214` (interactive); `~/.local/bin/dsh` (headless) | Override the DeepSeek launcher/runtime path. |
| `DSH_GATEWAY_URL` | — (required for turns) | OpenAI-compatible gateway base URL used by the DeepSeek adapter. |
| `DSH_CREDENTIALS_FILE` | `~/.config/deepseek-harness/profiles/<DSH_PROFILE>/credentials.json` | JSON file of the form `{ "manual_key": { "key": "…" } }`. |
| `DSH_PROFILE` | `prod` | Gateway profile name. |
| `DESKLINK_NATIVE_SOCKET` | unset (disabled) | Enables the opt-in DeskLink Unix-domain-socket bridge. |

> The project ships **no** credentials, passcodes or model-gateway URLs. If a
> gateway variable is missing, only the optional DeepSeek path reports
> unavailable; Claude Code sessions are unaffected.

## Public access with the fixed relay

This is the recommended way to reach Claude Desk from your phone. Full steps,
templates and troubleshooting live in [relay/README.md](relay/README.md); the
short version:

```bash
# 1. Deploy the Worker to your own Cloudflare account.
cd relay/worker
npm ci --include=dev
npx wrangler login                 # opens your browser for OAuth
npx wrangler secret put RELAY_TOKEN       # paste a fresh secret, e.g. openssl rand -hex 32
npx wrangler secret put WIN_RELAY_TOKEN   # optional, only for a Windows connector
npx wrangler deploy                # prints https://claude-desk-relay.<subdomain>.workers.dev

# 2. Configure and start the Mac connector.
cd ../..
cp config/relay.example.json config/relay.json
# edit url + token (the same value you stored as RELAY_TOKEN), then:
chmod 600 config/relay.json
npm run relay
```

Open your `https://…workers.dev` address on your phone: it is served by the
same local server through the relay, so sign in with the same passcode.
`GET https://…/__desk_relay/status` should report `connectors.mac.online: true`.

For an always-on connector on macOS, copy
[`relay/claude-desk-relay.plist.example`](relay/claude-desk-relay.plist.example),
replace the `__PLACEHOLDERS__`, install it in `~/Library/LaunchAgents/` and
bootstrap it with `launchctl`. The connector keeps `data/relay-state.json`
updated, and with `"publish": true` also writes `data/public_url.txt` and
`data/tunnel-state.json` for scripts that look for the current address.

The legacy `scripts/tunnel.mjs` supervisor (Quick Tunnel / opt-in localtunnel)
is kept for reference and fallback only. Its hostname rotates on every restart
and free tunnels throttle browsers; prefer the relay.

## Optional integrations

### DeepSeek Harness (macOS, experimental)

`src/dsh.mjs` adds an interactive terminal front end for a separately installed
DeepSeek Harness runtime and projects its sessions into the same overview. It
is off the critical path: without the runtime and a configured gateway the rest
of the app works normally. To try it, set `DSH_GATEWAY_URL`, provide a
credentials file (or place it at the default path above), keep the external
`dsh` CLI available, and launch through `bin/deepseek1214.mjs` (symlink it as
`~/.local/bin/deepseek1214` or point `CLAUDE_DESK_DSH_BIN` at it). This adapter
runs with full access and no approval prompts. Interfaces of third-party
runtimes change; treat it as a reference integration.

### Windows bridge

The Mac server can merge windows from a separate Windows bridge that speaks the
JSON endpoints under `/api/…` and stores its session in `remoteCookie`. The
relay's `win` role forwards `/__win/*` to a connector running on that machine.
The author's Windows bridge implementation is **not** distributed in this
repository; the client code, role routing and configuration templates are
provided so a compatible bridge can be connected. With no bridge configured,
Windows simply shows as offline and all local features work.

### DeskLink native bridge

Setting `DESKLINK_NATIVE_SOCKET` enables an in-process Unix-domain-socket JSON
RPC server for a native host such as the author's DeskLink. Token verification
can use `DESKLINK_NATIVE_TOKEN_FILE` or `DESKLINK_NATIVE_TOKEN_SHA256`. It is
dormant unless the socket variable is present.

## Testing

```bash
npm test                                  # 148 tests, Node's built-in runner
cd relay/worker && npm ci --include=dev
npx wrangler deploy --dry-run --outdir dist   # bundles the Worker locally
```

Tests use isolated temporary directories and fake bridges; they do not read
your real `~/.claude`, need Cloudflare credentials, or modify your running
instance. A GitHub Actions workflow is included as
[`.github/ci.yml.template`](.github/ci.yml.template): it runs the suite on macOS
with Node 22 and 24 and validates the Worker bundle on Linux. GitHub only
accepts workflow files from credentials that carry the `workflow` scope, so to
activate it in your fork copy the template to `.github/workflows/ci.yml` (or
rename it) and push with such a credential — for the `gh` CLI,
`gh auth refresh -h github.com -s workflow` grants it.

## Security, privacy and limitations

- **Single-owner tool.** There are no user accounts or roles: one passcode
  guards everything and every signed-in device has full control.
- **Data location.** Transcripts, caches, extracted images, titles and outbox
  state stay in `data/` on your machine. The relay forwards traffic in memory
  and stores no prompts or responses; Cloudflare still terminates TLS and
  carries the bytes, as with any reverse proxy.
- **Public status metadata.** `/__desk_relay/status` and `/health` on the relay
  are unauthenticated liveness endpoints. Do not put personal details in the
  connector `label`.
- **Free-tier reality.** The relay uses one Durable Object per gateway, small
  frames and hibernatable WebSockets to be frugal, but Cloudflare's free plan
  has no SLA and its allowances can change. Self-host or upgrade if you need an
  uptime commitment.
- **Large payloads are slower.** Big transcripts and images may take seconds
  through the relay, and individual responses above 48 MiB or requests above
  512 KiB are rejected by design.
- **Language.** The web interface is currently written in Simplified Chinese.
  Code, comments and these documents are in English.
- **No warranty.** This is a personal project shared in the hope it is useful.
  It has not been independently audited; see [SECURITY.md](SECURITY.md) for the
  threat model and how to report issues privately.

## Contributing

Issues and pull requests are welcome. Start with
[CONTRIBUTING.md](CONTRIBUTING.md), follow the
[Code of Conduct](CODE_OF_CONDUCT.md), and never paste real secrets or
transcripts into a public thread. Third-party components are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md); release notes are in
[CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE) © 2026 Shild-0040 and Claude Desk contributors.

Claude, Claude Code and Anthropic are trademarks or products of Anthropic.
DeepSeek is a product of its respective owner. Cloudflare, Workers and Durable
Objects are trademarks or products of Cloudflare, Inc. This project is
independent and is not affiliated with, endorsed by or sponsored by them.
