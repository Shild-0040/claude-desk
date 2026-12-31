# Changelog

All notable changes to Claude Desk are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.4.1] - 2026-12-31

A follow-up to the first phone trial of voice: less waiting in the parts Claude
Desk controls, and doubtful recognition is no longer sent as if it were what
you said. This is a latency and reliability improvement, not a claim that every
misheard sentence is fixed; the chosen local model is unchanged.

### Changed

- **Resident speech recognition.** When `whisper-server` is available beside
  `whisper-cli`, one instance is started on a free loopback port at boot and
  reused for each sentence instead of loading the model again for every
  recognition job. It requests `verbose_json` WAV in memory so each transcript
  can be scored. If the server is missing, times out, exits or rejects a
  request, the same model falls back to `whisper-cli`; non-WAV audio is still
  prepared with `ffmpeg`. `warmServer: false`, `serverBin`, `serverPort`,
  `warmTimeoutMs` and `CD_VOICE_WARM=0` control the behaviour. Closing Claude
  Desk stops the child recogniser. Status reports `stt.warm` and `warmState`
  (`off`, `idle`, `starting`, `ready`, `fallback`).
- **Shorter natural-pause hangover.** Calls close a sentence after 800 ms of
  silence instead of 900 ms; dictation uses 800 ms instead of 950 ms. The
  320 ms pre-roll, 350 ms minimum and 12 s upload cap are unchanged. Replaying
  real phone recordings showed that the periodic pulses in the noisy second
  recording can keep a purely pitch-based gate open too; the shipped
  endpointer therefore keeps its energy gate with a bounded hysteresis.
- **Doubtful text waits for you.** The transcription route now returns
  `reliable`, a constrained `reason` and `confidence` when available.
  Weak token scores (mean below 0.70 or average log-probability below -0.75),
  phantom boilerplate and repeated loops are marked as guesses. A guess from
  dictation is never inserted into the composer or silently thrown away:
  its original recording and flagged text are kept in the inbox. A call speaks
  a short local retry hint and keeps listening instead of forwarding the guess
  to Claude or using it as a multiple-choice answer. The inbox shows
  **识别存疑 · 待核对**, explains that nothing was sent, disables sending and
  clears the hold only after an explicit saved review. The CLI fallback has no
  scores and only receives the textual screens, not a confidence guarantee.

### Added

- `assessTranscript` pure helper and optional inbox fields `uncertain`,
  `uncertainReason`, `confidence`; retries with the same upload id keep the
  draft and verdict, and edits, deletions and reloads preserve the review state.
- Backend tests with fake executables and a fake loopback server covering
  process reuse, scoring, fallback and opt-out, plus HTTP and browser checks
  of withheld dictation, inbox review and recovery to a clear call turn.

## [1.4.0] - 2026-12-31

A voice pass. Claude Desk could already watch and steer Claude Code windows
from a phone; now you can also speak to them. The whole speech path is
optional and local to the Mac: no speech provider, no new dependency and no
new service to deploy.

### Added

- **Dictation.** A microphone button beside the composer records a sentence in
  the browser, sends the WAV to the Mac and inserts the recognised text at the
  cursor. It is ordinary editable draft text and is not stored in the inbox.
- **Hands-free calls.** A telephone button opens a call with the selected,
  writable, idle Claude Code session. Speech is cut at natural pauses with an
  energy endpointer, transcribed by whisper.cpp, sent through the existing
  message queue, and Claude's new reply is read aloud by macOS `say`. You can
  interrupt playback, minimize to a live status bar above the composer, retry a
  failed upload of just that sentence, and recover from a blocked playback.
  When Claude asks a multiple-choice question the options are read out and an
  unambiguous spoken label, number or "skip" answers it through the same answer
  endpoint as the buttons.
- **Idea inbox.** An append-only JSONL journal (`src/voice-inbox.mjs`) in
  `data/voice/` keeps every sentence you said, its original recording, time,
  session and call id, plus Claude's replies. The inbox dialog lists records
  newest first, shows which call and session each came from, plays back
  recordings, supports editing, deleting (with confirmation; the audio file is
  removed too), manual notes and Markdown export, and can send a saved idea
  into the currently open session. The tab counts and the badge in the top bar
  show how many thoughts you have recorded.
- **Local engines (`src/voice.mjs`, `src/voice-setup.mjs`).** `whisper-cli`
  with a ggml model and `ffmpeg` handle recognition; `say` synthesises replies
  with a small content-addressed WAV cache. The status check reports which
  executable or model is missing without failing startup. Replies are tidied
  for listening: fenced code and Markdown marks are not read aloud, and only
  the opening of a very long reply is spoken before a note that the rest is on
  screen.
- **Browser capture (`public/assets/voice-logic.js`,
  `public/assets/voice-pcm-worklet.js`).** An AudioWorklet captures PCM,
  resamples to 16 kHz and encodes WAV; a ScriptProcessor path is kept for
  browsers without AudioWorklet. The resampler, VAD, choice matcher and reply
  extractor are pure functions covered by unit tests. Capture startup is
  bounded and a watchdog reports a microphone that opens but delivers no audio.
- **Endpoints.** `POST /api/voice/transcribe` (raw audio, `X-Claude-Desk:
  voice`, idempotent per entry id), `POST /api/voice/speak` (streams WAV),
  `GET /api/voice/status`, `GET /api/voice/inbox`, `GET|HEAD
  /api/voice/audio/<id>`, and `POST /api/voice/inbox/{add,edit,delete}`. All
  require the normal session; write routes also require JSON and the custom
  header. Audio responses are `private, no-store`, so a deleted recording
  cannot be replayed from browser cache.
- **Configuration.** Optional `config/voice.json` (git-ignored) or environment
  variables `CD_VOICE_DISABLED`, `CD_WHISPER_BIN`, `CD_FFMPEG_BIN`,
  `CD_VOICE_MODEL`, `CD_VOICE_MODEL_DIR`, `CD_VOICE_TTS`, `CD_SAY_BIN` and
  `CD_VOICE_DIR`. README (both languages) documents installation, privacy and
  limits.
- **Tests.** `test/voice.test.mjs` and `test/voice-logic.test.mjs` add 22
  tests (195 total), covering config clamping, cleanup and choice matching,
  resampling/VAD, upload validation and idempotency, inbox CRUD, speech cache
  and truncation, unavailable engines and route auth.

### Changed

- The Content-Security-Policy allows `media-src 'self' blob: data:` for
  reply playback and `Permissions-Policy` is `microphone=(self)` (camera and
  geolocation stay off).
- The default accepted recording is 384 KiB, enough for the 12-second
  utterance limit and within the bundled relay's 512 KiB request limit.

### Compatibility

- Voice is additive. Without `whisper-cli`, a model and `ffmpeg`, or without
  the optional tools at all, the server starts as before and the voice buttons
  explain what is unavailable. Existing transcripts, drafts, outbox jobs,
  relay protocol and connector are unchanged.
- Audio is forwarded by the existing relay as a raw request body; no Worker
  or connector upgrade is needed for the default settings. Moving audio out of
  the browser's secure context is not attempted: the one-time sound used to
  unlock mobile playback is generated locally and never sent.

## [1.3.0] - 2026-12-31

A cold-start pass. The first launch on a large transcript corpus used to parse
every file one after another on the main thread. Inactive transcripts are now
rebuilt in parallel on a small worker pool while the main thread handles live
sessions and cache hits at the same time.

### Added

- `src/parse-pool.mjs`, `src/transcript-worker.mjs`: a bounded worker pool for
  the first-ever scan (`LocalVault.parallelWorkers`, default `min(6, cores - 1)`;
  `0` disables it; `parallelMinBytes` defaults to 4 MiB). Workers parse a
  transcript, write its cache body and metadata themselves, and return only the
  small metadata object, so message bodies never cross the thread boundary and
  the main thread keeps lazy entries instead of every body. Jobs are handed out
  largest first; a per-file error is reported and retried on the main thread,
  and a fatal worker failure stops the pool and returns what finished, so the
  pool can cost time but never coverage. Small corpora and warm restarts never
  start threads.
- `LocalVault.diagnostics.parallelRebuilt` counts the sessions rebuilt by
  workers.
- `test/parallel-rebuild.test.mjs`: worker-written cache equals a full parse
  (including a shared extracted image), live sessions keep their tail cursors,
  appends stay incremental, dormant sessions re-parse once then tail, small
  corpora stay on the main thread, and the pool can be disabled.

### Changed

- **Faster first start.** On the 368-transcript, 1.9 GB corpus used for
  development, cold init fell from 19.75 s to 6.3–6.8 s (about 3×). The pool
  rebuilt 361 inactive sessions; the 7 sessions with a live registry entry
  stayed on the main thread so their frequent appends remain incrementally
  tailed. More workers were not better: 8 or 10 threads measured slower than 6
  because of memory-bandwidth contention, which is why the default is capped.
- `saveBase64Asset` now uses a random temporary file name, so several rebuild
  workers extracting the same image concurrently cannot collide.
- Test suite is now 173 tests (was 170).

## [1.2.0] - 2026-12-31

A performance pass over the local server and its polling protocol. No change
to what is stored, who can access it, or how sessions are steered. Cold
first-ever parsing of a large transcript corpus is unchanged; every later
operation measured here is faster.

### Added

- Incremental conversation polling. A browser that already holds version `v`
  asks with `v=…&delta=1` and receives only the messages that changed since,
  plus the small live fields (title, stats, outbox state). Messages that grow
  in place, pending tool results that fill in, and appended records are all
  detected by per-message fingerprints (`src/poll-delta.mjs`). Clients that do
  not opt in, requests for `full=` output, and unknown or evicted base
  versions still receive the complete payload, so the HTTP contract stays
  backward compatible. The browser applies a delta through
  `CadDeskLogic.applyConversationDelta` and falls back to a full fetch on any
  mismatch.
- `src/wire.mjs`: JSON responses use **zstd** (level 3) when the client
  advertises it; the gzip fallback runs asynchronously off the main thread.
  Compression failures degrade to plain JSON.

### Changed

- **Faster polls.** On a private copy of a 249 MB live transcript (747
  projected messages, 521 KB gzip), a poll made while a new assistant message
  arrived took 107–149 ms and 521 KB before. It now takes 12–16 ms and about
  0.55 KB: roughly 950× fewer bytes on the wire and 7–12× lower latency. A
  first, complete response is 417 KB with zstd instead of 521 KB with gzip
  (88 ms vs 139 ms in the same run).
- **Faster warm scans.** `LocalVault` remembers each project folder's listing
  until the folder's mtime changes and memoises live metadata per unchanged
  conversation. A forced warm scan of the 368-transcript corpus on the
  development Mac fell from 37.4 ms to about 9 ms median. New, nested and
  removed transcripts and live registry changes are still picked up (covered
  by `test/vault-scan.test.mjs`).
- **Faster restarts from cache.** Verified cache entries now load metadata
  only; a conversation's message body is read and validated on first open
  instead of during startup. Warm restart fell from 2.41 s to 0.19 s on the
  same corpus. A damaged body is rebuilt from the transcript. Cold first-ever
  parse of all transcripts is unchanged (about 23 s for 1.9 GB there).
- **Fewer subprocesses.** `MacOutbox.refreshWindows` reuses the tmux pane
  listing for 2.5 s (`windowRefreshTtlMs`) instead of spawning
  `tmux list-panes` (about 25 ms) on every overview and conversation poll.
  Window-opening and closing actions still refresh the host directly;
  `refreshWindows({ force: true })` bypasses the TTL.
- Test suite is now 170 tests (was 157).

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

[Unreleased]: https://github.com/Shild-0040/claude-desk/compare/v1.4.1...HEAD
[1.4.1]: https://github.com/Shild-0040/claude-desk/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/Shild-0040/claude-desk/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/Shild-0040/claude-desk/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/Shild-0040/claude-desk/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/Shild-0040/claude-desk/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/Shild-0040/claude-desk/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/Shild-0040/claude-desk/releases/tag/v1.0.0
