# Security Policy

Claude Desk is a remote-control surface for real terminal sessions. It is built
to be exposed only through an authenticated reverse relay, but it is a
self-hosted project maintained on a best-effort basis and it has not undergone
a formal third-party security audit. Review the threat model below before you
put it on the public internet.

## Reporting a vulnerability

Please **do not open a public issue** for a suspected vulnerability.

Use GitHub's private vulnerability reporting for this repository
(**Security → Report a vulnerability**, or the "Report a vulnerability" button
on the Security tab). Include:

- the affected version or commit;
- the component (local server, web UI, relay Worker, connector, adapter);
- reproduction steps or a proof of concept that does not contain real
  credentials or other people's data;
- the impact you believe it has.

If private reporting is unavailable to you, open an issue that contains **no
details** and asks the maintainer to enable a private channel. The maintainer
will acknowledge reports as time allows and coordinate disclosure in good
faith. There is no bug bounty.

## Supported versions

| Version | Supported |
| --- | --- |
| 1.x (latest `main`) | Yes, security fixes land on `main` |
| Older snapshots / forks | No |

## Threat model in one page

**Assets.** The passcode and its scrypt hash, `sessionSecret`, `remoteCookie`,
the relay tokens (`RELAY_TOKEN`, `WIN_RELAY_TOKEN`), the transcripts and media
cached under `data/`, the voice recordings, transcripts, inbox journal and
speech cache under `data/voice/`, and — most importantly — the ability to type
into an interactive coding agent that can run commands and modify files.

**Trust boundaries.**

1. **Phone/browser → Cloudflare relay.** TLS ends at Cloudflare. Anyone who
   knows the `*.workers.dev` address can reach the relay, but every request is
   forwarded to the local server, which enforces the passcode login and session
   cookies. The relay itself performs no authentication of browsers.
2. **Relay → local connector.** The connector opens an outbound WebSocket and
   authenticates with a token in the first binary frame. Tokens never appear in
   URLs. The Worker compares tokens in constant time. A `win` connector uses
   `WIN_RELAY_TOKEN` when that secret is configured and never needs the Mac
   token.
3. **Local server → terminal.** Once a request is authenticated, the server can
   paste text into existing terminal processes and, with explicit user action,
   open new ones. There is no separate approval step inside the desktop agent
   for content typed from the phone.

**What the relay can see.** The relay is a byte pipe: it forwards HTTP
requests and responses and buffers them in memory for the lifetime of a
request. It does not persist prompts, responses, cookies or tokens. Cloudflare
as the platform operator can in principle observe traffic and connection
metadata under its own policies; the project cannot change that. Do not use it
for data you are unwilling to send through Cloudflare.

**Voice boundary.** Microphones are captured only by the browser page and
only for this origin (`Permissions-Policy: microphone=(self)`). Recordings are
uploaded to the local server as raw audio for local whisper.cpp processing;
nothing is sent to a third-party speech service. When you use the relay, the
audio is forwarded through Cloudflare in memory like any other request. The
optional `whisper-server` receives in-memory WAVs and returns scores only on
the loopback interface. Speech-to-text output is untrusted text: it is
always shown as escaped text and never executed. A clear call transcript is
sent automatically to the selected session when a call is active; a
transcript scored as doubtful is kept with its recording for review and is
not forwarded or used as an answer. Sending a doubtful note from the inbox
requires an explicit saved edit confirming it. The voice APIs require the same
session cookie as the rest of the console; write calls also require the
`X-Claude-Desk` header and a JSON or audio content type. Recordings are served
with `Cache-Control: private, no-store` so deleted audio is not replayed from a
browser cache. Doubtful guesses retain `uncertain: true` with a constrained
reason and rounded confidence until the owner saves a review. Fake engine
tests use only temporary directories and loopback ports; no recordings or
real inbox data are part of the test suite. `config/voice.json` is local
configuration and is ignored by git. Without the optional local tools, the
voice routes report themselves as unavailable and the rest of the console is
unchanged.

**Public metadata.** `GET /__desk_relay/status` and `/__desk_relay/health` on
the Worker are intentionally unauthenticated. They reveal whether each role is
online, the connector's `label`, its connection timestamp, protocol version and
the number of in-flight requests. Do not put secrets or personal identifiers in
`label`. Everything else on the Worker hostname requires a valid local session.

## Hardening checklist

- Use a long, unique passcode. Only its scrypt hash is stored in
  `config/secrets.json`.
- Generate `sessionSecret` and relay tokens with a CSPRNG, for example
  `openssl rand -hex 32`. `npm run setup` does this for `config/secrets.json`
  and stores only the scrypt hash of the passcode.
- Keep `config/` at mode `0700` and its files at `0600`. The server sets a
  restrictive umask so runtime files are private by default. Never commit real
  configuration; only `*.example.json` files belong in Git.
- Bind the local server to `127.0.0.1` (the default). Do not port-forward it
  directly; the relay exists so that you do not need to.
- Give the Windows connector its own `WIN_RELAY_TOKEN`. If that secret is
  absent, the Worker falls back to `RELAY_TOKEN` for the `win` role — convenient
  for a single-machine setup, but it means the Windows host holds the Mac token.
- Rotate a token immediately if a machine holding it is lost or a config file
  leaks: run `npx wrangler secret put RELAY_TOKEN` again, update the connector,
  and restart it. Rotate `sessionSecret` to invalidate all browser sessions.
- Use private browsing windows and sign out (`/api/logout`) on shared phones.
  Sessions are stateless HMAC cookies valid for 30 days; logout revokes the
  token in memory on the local server, so a server restart forgets revocations
  until the cookie expires. Rotating `sessionSecret` is the durable kill switch.
- Do not expose the relay behind a URL that embeds credentials. The connector
  rejects plain `http:` only in production documentation; prefer `https://` +
  `wss://` everywhere.
- Review what you send. Prompts typed into Claude Code, DeepSeek Harness or a
  Windows bridge run with the permissions those tools were launched with.

## Risky behaviours you opt into

Launching windows from the console intentionally starts agents without
per-item approval, matching the upstream tools' own presets:

- Claude Code windows are opened with `--dangerously-skip-permissions`.
- The optional macOS DeepSeek Harness adapter uses `danger-full-access` and
  approval policy `never`.
- A compatible Windows bridge may launch its native DeepSeek window with
  `--yolo`-style automatic approval.

Any authenticated user who can reach the console can therefore cause commands,
file edits, network requests and deletions on the connected machines, within
the workspaces the bridge or terminal host is willing to open. Protect the
passcode accordingly. The maintainers do not recommend exposing this tool to
untrusted users.

## Out of scope

- Vulnerabilities in Claude Code, DeepSeek Harness, Cloudflare, tmux, marked,
  highlight.js, DOMPurify, localtunnel or other upstream software. Report them
  upstream.
- Findings that require a compromised local account, physical access to an
  unlocked machine, or a malicious browser extension.
- Missing security headers on the `*.workers.dev` error pages, clickjacking of
  pages that already send `X-Frame-Options: DENY`, or self-XSS requiring the
  victim to paste code into their own console.
- Denial of service against a self-hosted instance that is already reachable
  by the attacker, unless it also exposes data or privileges.
- The Windows bridge and DeskLink native host, which are separate components
  not distributed in this repository.

## Deployment notes

- The Worker and connector run on Cloudflare's and your machines'
  infrastructure under your accounts; you are responsible for their
  configuration, quotas and logs.
- The in-memory login throttle is per client IP as reported by the proxy
  headers. It slows online guessing; it is not a substitute for a strong
  passcode or for Cloudflare's own rate limiting/WAF options.
- Desktop terminals and the relay can be slower than a local connection,
  especially for large transcripts or images. Treat timeouts as a quality-of-
  service issue unless they bypass authentication or cross a boundary described
  above.
