# Fixed-address relay

`relay/` contains everything needed to expose a local Claude Desk server through
a stable HTTPS address without opening any inbound port at home:

| Piece | Path | Runs on |
| --- | --- | --- |
| Relay Worker + Durable Object | `relay/worker/src/index.js`, `relay/shared/protocol.mjs` | Cloudflare (your account) |
| Outbound connector | `scripts/relay-connector.mjs`, `relay/shared/protocol.mjs` | The Mac (Node.js ≥ 22) and optionally Windows |
| launchd template | `relay/claude-desk-relay.plist.example` | macOS |

The browser talks HTTPS to the Worker. The connector dials **out** to the Worker
over WSS and authenticates in its first frame. The Durable Object multiplexes
each browser request onto that socket; the connector performs the equivalent
local HTTP request against `http://127.0.0.1:8787` and streams the answer back.
Nothing about login, cookies, CSP or application logic is reimplemented at the
edge — the relay only moves bytes.

## Deploy the Worker

Prerequisites: a Cloudflare account with Workers and Durable Objects available
on your plan, Node.js 22+, and a checkout of this repository. SQLite-backed
Durable Objects are what the free plan offers at the time of writing; check
Cloudflare's current limits before relying on free allowances.

```bash
cd relay/worker
npm ci --include=dev          # wrangler is a devDependency; --include=dev also works when NODE_ENV=production
npx wrangler login            # completes OAuth in your browser
npx wrangler secret put RELAY_TOKEN       # paste a fresh random secret (e.g. openssl rand -hex 32)
# Optional — only if a Windows-role connector will connect:
npx wrangler secret put WIN_RELAY_TOKEN   # paste a different fresh random secret
npm run deploy                # npx wrangler deploy
```

`wrangler.jsonc` defines a Worker named `claude-desk-relay` with one Durable
Object binding `RELAY` → class `Relay` (migration `v1`, `new_sqlite_classes`).
After deployment Wrangler prints the URL, normally
`https://claude-desk-relay.<your-subdomain>.workers.dev`. If that name is
already taken on your account, change `"name"` in `wrangler.jsonc` to your own
and deploy again.

Notes:

- Tokens are **Worker secrets**, never variables in `wrangler.jsonc`. Use at
  least 16 characters; 32 random bytes rendered as hex is a good default.
- `npm run dev` starts local `wrangler dev`. Create `relay/worker/.dev.vars`
  with `RELAY_TOKEN=…` (and optionally `WIN_RELAY_TOKEN=…`) for local testing.
  `.dev.vars`, `.wrangler/` and `dist/` are git-ignored. Never reuse production
  secrets in development files.
- `npm run tail` (or `npx wrangler tail`) streams Worker logs during debugging.
- Redeploying after code changes: `npm run deploy`. Existing secrets remain.

Verify the deployment from any machine:

```bash
curl -s https://claude-desk-relay.<your-subdomain>.workers.dev/__desk_relay/status
```

With no connector it returns `connectors.mac.online: false`. A browser opening
the root path while the Mac connector is offline receives a small auto-refreshing
503 page; API paths receive `503 {"error":"relay_connector_offline","role":"mac"}`.

## Configure and run the connector

```bash
cp config/relay.example.json config/relay.json
# edit "url" and "token", then:
chmod 600 config/relay.json
npm run relay                 # node scripts/relay-connector.mjs
# or: node scripts/relay-connector.mjs --config /path/to/relay.json
```

| Field | Required | Meaning |
| --- | --- | --- |
| `url` | yes | Base URL of your Worker, e.g. `https://claude-desk-relay.<subdomain>.workers.dev`. The connector derives `wss://…/__desk_relay/tunnel`. |
| `token` | yes | The secret stored on the Worker. `RELAY_TOKEN` for the Mac; `WIN_RELAY_TOKEN` for a Windows connector when that secret exists. |
| `origin` | no | Local server the connector forwards to. Default `http://127.0.0.1:8787`; use `http://127.0.0.1:8000` for the `win` role. |
| `role` | no | `mac` (default) or `win`. |
| `label` | no | Short display name shown by the status endpoint. **Public metadata** — do not use personal identifiers. |
| `publish` | no | When `true` on the Mac role, atomically writes `data/public_url.txt` and `data/tunnel-state.json` (`provider: "worker-relay"`). |

Configuration sources are merged in this order: command-line `--key value`
arguments, then environment variables, then the JSON file. The file is
`--config`, `RELAY_CONFIG`, or `config/relay.json` relative to the repository
root. Environment variables: `RELAY_URL`, `RELAY_TOKEN`, `RELAY_ORIGIN`,
`RELAY_ROLE`, `RELAY_LABEL`, `RELAY_PUBLISH` (`true`/`1`), `RELAY_STATE_DIR`
(default `data/`, where `relay-state.json` is written) and `RELAY_LOG_FILE`
(default `logs/relay.log`). Equivalent flags include `--state-dir` and `--log`.

The connector writes only lifecycle lines and short error codes to its log — never
the token, cookies, prompts or response bodies. It prints nothing to stdout in
normal operation. Validate your config before launch with `npm test` (the
protocol/config tests use fake tokens), or start it in the foreground and watch
`logs/relay.log`:

```text
… [relay-connector] starting (pid 1234, role mac, origin http://127.0.0.1:8787)
… [relay-connector] connected to claude-desk-relay.<subdomain>.workers.dev, authenticating as mac
… [relay-connector] relay ready as mac (my-mac)
… [relay-connector] connection closed (relay_closed)
… [relay-connector] reconnecting in 1043ms (attempt 1, relay_closed)
… [relay-connector] relay ready as mac (my-mac)
```

The token itself is never logged, only short error categories such as
`relay_auth_failed`, `relay_ready_timeout` or `relay_heartbeat_timeout`.

### Keep it running on macOS (launchd)

1. Find your Node binary: `command -v node` (for example `/opt/homebrew/bin/node`).
2. Copy `relay/claude-desk-relay.plist.example` to
   `~/Library/LaunchAgents/<your.label>.plist`.
3. Replace every `__PLACEHOLDER__` with absolute paths on your machine:
   `__NODE_BIN__`, `__CHECKOUT__` (repository directory), `__HOME__`, and
   optionally rename the `Label` from `com.example.claudedesk.relay`.
4. Load it:

```bash
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/<your.label>.plist
launchctl kickstart -k gui/$(id -u)/<your.label>     # restart after config changes
launchctl bootout gui/$(id -u)/<your.label>          # stop and unload
```

The template sets `RunAtLoad`, `KeepAlive`, a 10-second throttle, background
process type and a restrictive `Umask` (63 octal = `077`, so logs and state
default to `0600`). Logs go to `logs/relay.out.log`, `logs/relay.err.log` and
`logs/relay.log`. The connector never exits while connected; if the socket dies
it reconnects with exponential backoff (about 1 s up to 30 s with jitter), and
launchd restarts the process if it is killed. Re-read your edited config by
restarting the job or process.

### Windows-role connector (optional)

A `win` connector is just the same script with a different config:

```jsonc
{
  "url": "https://claude-desk-relay.<your-subdomain>.workers.dev",
  "token": "<the WIN_RELAY_TOKEN value>",
  "origin": "http://127.0.0.1:8000",
  "role": "win",
  "label": "my-windows-pc",
  "publish": false
}
```

Run it with Node 22+ on the Windows machine. If you copy files instead of
cloning the repository, keep the relative layout intact:

```text
<root>\scripts\relay-connector.mjs
<root>\relay\shared\protocol.mjs
<root>\config\relay-win.json
```

For example, register a Task Scheduler job at logon whose program is
`C:\Program Files\nodejs\node.exe` with arguments
`C:\path\to\claude-desk\scripts\relay-connector.mjs --config C:\path\to\claude-desk\config\relay-win.json`.
Use a startup wrapper (VBScript `WScript.Shell.Run` with window style 0, a
service manager, or NSSM) if you do not want a console window. The connector
reconnects by itself, so no restart loop is required.

The relay does not contain the Windows bridge itself: `origin` must point at a
compatible bridge listening locally on that machine. On the Mac side, set
`config/secrets.json` → `"remoteBaseUrl": "https://<your-worker>/__win"` and
`"remoteCookie"` to the bridge session cookie (or set `CW_BASE_URL`). The
Worker strips the `/__win` prefix before forwarding; every other path,
including `/api/*` and static assets, goes to the `mac` connector.

Some corporate or filtered networks resolve or block `*.workers.dev`
unexpectedly. Check DNS from that machine first. If the network does not permit
the address, use a custom domain you control on Cloudflare or another network
that allows it; do not hard-code third-party IP addresses.

## Wire protocol (version 1)

Defined in `relay/shared/protocol.mjs` and covered by
`test/relay-protocol.test.mjs`.

```text
Every binary frame:  [type:1][id:uint32 big-endian] …
Meta frames:         [type][id][metaLen:uint32 BE][meta JSON UTF-8][raw body bytes]
Payload-only frames: [type][id][payload bytes]
Heartbeat:           WebSocket text frames "ping" / "pong"
```

| Type | Name | Direction | Meta / payload |
| --- | --- | --- | --- |
| `0x10` | `AUTH` | connector → Worker | `{ v: 1, token, role, label? }`; must be the first frame. Worker replies text `ready`. |
| `0x01` | `REQ` | Worker → connector | `{ method, path, headers, role }` plus optional request body. |
| `0x02` | `RES` | connector → Worker | `{ status, statusText, headers, more? }` plus first body bytes. `more: true` announces chunks. |
| `0x03` | `RES_CHUNK` | connector → Worker | raw payload bytes. |
| `0x04` | `RES_END` | connector → Worker | ends a chunked response. |
| `0x05` | `RES_ERROR` | connector → Worker | `{ error }`; the pending HTTP request fails with 502 and that code. |

Request ids are 32-bit unsigned integers chosen by the Durable Object; multiple
requests may be in flight at once. The connector strips hop-by-hop headers and
forces `accept-encoding: identity` toward the local server so the relay deals in
plain bytes, returning upstream `Set-Cookie` headers intact and rewriting
absolute `Location` redirects to relative ones so they stay on the public
origin. The Worker adds `x-forwarded-proto: https`, `x-forwarded-host` and the
`cf-connecting-ip` it received, which is how the local server knows to mark
cookies `Secure` and how it throttles logins per client.

| Limit | Value |
| --- | --- |
| Inline response threshold (`INLINE_LIMIT`) | 192 KiB |
| Maximum payload per frame (`CHUNK_SIZE`) | 192 KiB |
| Maximum request body (`MAX_REQUEST_BODY`) | 512 KiB → `413 relay_request_too_large` |
| Maximum buffered response (`MAX_RESPONSE_BODY`) | 48 MiB → `relay_response_too_large` |
| Connector heartbeat interval (`HEARTBEAT_MS`) | 25 s text `ping` |
| Connector dead-peer deadline (`DEAD_AFTER_MS`) | 70 s without `pong` → reconnect |
| Ready handshake timeout (`READY_TIMEOUT_MS`) | 15 s → `relay_ready_timeout` |
| Connector upstream timeout (`UPSTREAM_TIMEOUT_MS`) | 70 s → `relay_upstream_timeout` |
| Worker request timeout (`REQUEST_TIMEOUT_MS`) | 75 s → `relay_timeout` |

The Durable Object registers `ping`/`pong` as a WebSocket auto-response pair, so
even an idle or hibernating instance answers heartbeats without waking for every
beat. Small responses are packed into a single `RES` frame to keep Durable
Object request counts low.

## Authentication, roles and failure modes

- **Mac role** presents `RELAY_TOKEN`. **Windows role** presents
  `WIN_RELAY_TOKEN` when configured; otherwise it falls back to `RELAY_TOKEN`.
  A Mac-role connector can never authenticate with only the Windows token.
- Tokens are compared in constant time by the Worker. They are sent inside the
  authenticated TLS WebSocket as the first binary frame — never as a query
  parameter, header visible in URLs, or cookie.
- A bad, empty or cross-role token closes the socket with code `1008`
  (`relay_auth_failed`). A binary frame before successful `AUTH` closes with
  `1008 relay_auth_required`.
- A newly authenticated connector for a role replaces the older one for that
  role: the old socket is closed with `4001 replaced` and its pending requests
  fail with `relay_replaced`. Rolling reconnects therefore converge quickly to
  one active connector per role.
- If the connector drops, pending requests fail with `relay_disconnected`; new
  ones receive the offline 503 until a connector is ready again.
- Other stable error codes you may see in JSON responses: `relay_send_failed`,
  `relay_bad_upstream_response`, `relay_upstream_error`,
  `relay_heartbeat_timeout`, `relay_closed`. They are diagnostic categories, not
  stack traces.

`GET /__desk_relay/status` (alias `/health`) returns JSON similar to:

```json
{
  "ok": true,
  "service": "claude-desk-relay",
  "protocol": 1,
  "connectors": {
    "mac": { "online": true, "connectedAt": 1790000000000, "label": "my-mac", "version": 1 },
    "win": { "online": false }
  },
  "pending": 0,
  "now": 1790000060000
}
```

It is unauthenticated by design so you can use it as an uptime probe. It reveals
only liveness, labels, timestamps, pending count and protocol version.

## Troubleshooting

| Symptom | Likely cause | What to check |
| --- | --- | --- |
| Browser shows "正在重连"，API returns `relay_connector_offline` | No authenticated connector for that role | `/__desk_relay/status`; connector log in `logs/relay.log`; is launchd/Task Scheduler running? |
| Connector log shows `relay_auth_failed` | Token mismatch or wrong role/token pairing | Re-paste the secret value; ensure `RELAY_TOKEN` for `mac`, `WIN_RELAY_TOKEN` for `win`; redeploy secrets if unsure and restart connector. |
| `relay_ready_timeout` or repeated disconnects | Network path to `*.workers.dev` broken, TLS interception, or Worker not deployed | `curl` status URL from the same machine; `npx wrangler tail`; try another permitted network. |
| `offline` page appears although Mac works | Connector busy/restarting or Worker instance replaced it | Status timestamp `connectedAt` should advance after reconnect; only one active connector per role is kept. |
| 502 with `relay_timeout` / `relay_upstream_timeout` | Local server took longer than the budget | Check the local server is healthy on `127.0.0.1:8787`; large sessions can be slow to rebuild after start. |
| 413 or failed huge transcript | Payload above protocol limits | Limits above are intentional; reduce request size or inspect the local server cache. |
| Login keeps returning to sign-in page on a custom proxy | Proxy is not sending `X-Forwarded-Proto: https` or `CF-Visitor` | With this relay no action is needed; it sets the headers itself. |

Rotating a token: `cd relay/worker && npx wrangler secret put RELAY_TOKEN`,
update `config/relay.json`, restart the connector. Rotating the Windows token is
the same with `WIN_RELAY_TOKEN` and the Windows config. Removing a secret does
not remove the deployed Worker; use `npx wrangler delete` only if you really
want to take the whole relay offline.

## Cost and reliability notes

- One Durable Object (`idFromName('gateway')`) handles every request, so the
  relay is horizontally simple but not a high-availability, multi-region design.
- Heartbeats are auto-answered; idle connectors need not keep the object awake.
- Cloudflare's free plan has request/CPU/duration allowances, can change, and
  offers no SLA. This repository is frugal by construction but cannot promise a
  particular monthly request budget. Watch usage in your Cloudflare dashboard.
- Latency is approximately your phone → Cloudflare → your home uplink → local
  server and back. Large transcripts and media serialise over a single
  connector socket per role; concurrent large downloads may queue behind each
  other.
- The older `scripts/tunnel.mjs` Quick Tunnel supervisor remains in the repo as
  a legacy fallback. Its random `trycloudflare.com` hostname changes on restart
  and free tunnels may throttle or challenge browsers, which is exactly why the
  relay exists. The deprecated auto-rotating bridge watcher from earlier
  personal setups is not part of this repository.
