# Contributing to Claude Desk

Thanks for your interest. Claude Desk is a small, dependency-light Node.js
project; the fastest way to help is to keep changes focused, tested and free of
personal or confidential data.

## Ground rules

1. **Never commit secrets or real user data.** That includes passcodes, scrypt
   hashes from your own config, `sessionSecret`, relay tokens, cookies, Wrangler
   credential files, transcripts, extracted images, `data/`, `logs/`, backups
   and local absolute paths. Scrub logs before pasting them into issues.
2. **Security reports go through [SECURITY.md](SECURITY.md)**, not public issues.
3. Be respectful; see [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
4. By contributing, you agree that your contribution is licensed under the
   repository's [MIT License](LICENSE).

## Development setup

Requirements: Node.js 22 or newer (`.nvmrc` pins 22) and npm. macOS is the
primary platform for the local backend; the relay Worker and connector are
cross-platform.

```bash
npm ci
npm test
```

`npm test` runs `node --test test/*.test.mjs` — the built-in Node test runner,
no test framework. On a healthy checkout all tests pass without network access
and without touching the real `~/.claude` directory; tests create fixtures in
temporary directories.

To run your own instance, create the local configuration with `npm run setup`
(start it with `npm start`). Tests never need your production config.

### Relay Worker

```bash
cd relay/worker
npm ci --include=dev        # wrangler is a devDependency
npx wrangler deploy --dry-run --outdir dist
```

The dry run bundles the Worker locally and needs no Cloudflare login. Deploying
for real is described in [relay/README.md](relay/README.md). Do not commit
`.dev.vars`, `.wrangler/` or `dist/`.

## Project layout

| Path | Purpose |
| --- | --- |
| `server.mjs`, `src/server.mjs` | HTTP server, auth, API routes, static files |
| `src/local-store.mjs`, `src/local.mjs` | Read-only projection of local Claude Code transcripts |
| `src/parse-pool.mjs`, `src/transcript-worker.mjs` | Worker pool that rebuilds inactive transcripts on the first cold start |
| `src/dsh.mjs` | Optional DeepSeek Harness adapter on macOS |
| `src/window-host.mjs` | tmux-hosted terminal windows and Terminal.app targeting |
| `src/runner.mjs` | Durable phone outbox: queue, withdraw, pause, resume |
| `src/remote.mjs`, `src/present.mjs` | Optional Windows bridge client and unified view models |
| `src/wire.mjs`, `src/poll-delta.mjs` | Response encoding (zstd/gzip) and incremental poll fingerprints |
| `src/titles.mjs` | Readable default titles and the private rename overlay |
| `src/voice.mjs`, `src/voice-setup.mjs` | Optional local voice: whisper.cpp transcription, `say` replies, engine status |
| `src/voice-inbox.mjs` | Append-only idea inbox journal, original recordings and speech cache |
| `src/native-bridge.mjs` | Opt-in Unix-socket DeskLink bridge |
| `src/auth.mjs` | Passcode hashing, HMAC session cookies, login throttle |
| `public/` | Vanilla-JS mobile-first PWA; no build step (`public/assets/voice-logic.js` and `voice-pcm-worklet.js` hold the voice helpers and capture worklet) |
| `relay/shared/protocol.mjs` | Binary framing shared by Worker and connector |
| `relay/worker/` | Cloudflare Worker + SQLite-backed Durable Object |
| `scripts/relay-connector.mjs` | Outbound connector that links the Worker to the local server |
| `scripts/setup.mjs` | First-run helper that writes `config/secrets.json` |
| `scripts/tunnel*.mjs` | Legacy Quick Tunnel supervisor (optional, unstable) |
| `test/` | Node test-runner suites mirroring the modules above |

## Coding style

- ESM only, Node.js standard library first. The local backend has one runtime
  dependency (`localtunnel`) and it is used only by the optional legacy tunnel.
- Two-space indentation, single quotes in server code, semicolons as in the
  surrounding file. Match local style rather than reformatting whole files.
- Keep logs to short, stable error codes. Never log tokens, cookies, prompts,
  response bodies or filesystem paths you would not show a user.
- Anything that parses or executes phone input is security sensitive: validate
  types, lengths and allow-lists, and add a negative test.
- UI copy is currently Simplified Chinese. If you add user-facing strings,
  keep them short and plain; internationalisation work is welcome as its own
  change set.

## Tests

- Add or update a test in `test/` for every behaviour change and bug fix. Use
  the existing fixtures and temporary directories (`os.tmpdir()` /
  `/tmp/cd-…`), never real home directories.
- Prefer neutral example values (`dev`, `example.test`, `agent-1e`,
  `worker-8e`) over anything that looks like a real host, domain or token.
- Run the full suite before opening a pull request. On macOS every file should
  pass. Tests for the Worker protocol live in `test/relay-protocol.test.mjs`.

## Pull requests

- Keep each pull request focused and describe **what changed, why, and how you
  verified it** (commands and results).
- Note any user-visible change, configuration change or migration.
- Update `README.md`, `README.zh-CN.md`, `relay/README.md` and `CHANGELOG.md`
  when behaviour or setup steps change.
- By opening a pull request you confirm you did not include third-party code
  without a compatible license and attribution.

## Ideas that fit well

- Reliability and observability of the relay (without increasing free-tier cost).
- Tests around reconnect, backoff and partial writes.
- Additional read-only projections of local agent transcripts.
- Accessibility and mobile UX improvements.
- Documentation, translations and reproducible setup guides.
