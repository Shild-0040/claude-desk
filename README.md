<div align="center">

# Claude Desk

**See what your Claude Code windows are doing — and answer them — from your phone.**

Self-hosted and open source. Your sessions stay on your own computer.

English · [简体中文](README.zh-CN.md)

[![CI](https://github.com/Shild-0040/claude-desk/actions/workflows/ci.yml/badge.svg)](https://github.com/Shild-0040/claude-desk/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Shild-0040/claude-desk)](https://github.com/Shild-0040/claude-desk/releases)
[![Node](https://img.shields.io/badge/node-%E2%89%A522-brightgreen)](package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

</div>

![Claude Desk on a laptop and on two phones: the session list, and a running task with its tool calls](docs/images/hero.png)

## What is this?

Claude Code runs in a terminal window on your computer. As soon as you leave the
desk you lose sight of it: you cannot see how far a task has got, and when it
stops to ask a question, the question waits until you come back.

Claude Desk is a small web app that runs on that same computer and shows those
terminal windows in a browser on your phone.

- **Watch.** Every session, running or archived, in one list, with tool calls,
  results and Markdown appearing as they happen.
- **Answer.** When Claude Code asks you to choose, the options show up as
  buttons. Tap one and it is typed into the window.
- **Send.** Give the next instruction, or start a new task in a new terminal
  window on the desktop, without getting up.

It does not make a second copy of your work. Claude Desk reads the transcript
files that Claude Code already writes, and types into the same windows you use
when you sit at the desk.

<table>
  <tr>
    <th width="33%"><img src="docs/images/phone-list.png" alt="Phone screen showing every session, with the one that needs an answer at the top" ></th>
    <th width="33%"><img src="docs/images/phone-progress.png" alt="Phone screen showing a running task: the request, the files Claude Code read and edited, and the command it is running now" ></th>
    <th width="33%"><img src="docs/images/phone-answer.png" alt="Phone screen showing a question from Claude Code with two tappable options" ></th>
  </tr>
  <tr>
    <th align="center">Every window at a glance</th>
    <th align="center">Watch a task run</th>
    <th align="center">Answer where it stopped</th>
  </tr>
</table>

The screens above show sample data. The web interface is currently written in
Simplified Chinese.

## How it works

![Diagram: a phone connects to a Cloudflare Worker relay, which forwards each request to the Claude Desk server on the computer](docs/images/architecture.svg)

- **On your computer**, a small Node.js server reads Claude Code's local
  transcripts (read-only) and types into terminal windows through `tmux` and
  Terminal.app.
- **From anywhere else**, a Cloudflare Worker that you deploy in your own
  account gives the console a fixed HTTPS address and forwards each request to
  your computer. The computer opens one outbound connection and no inbound
  ports.
- **On the same computer**, simply open <http://127.0.0.1:8787>. No relay is
  needed.

Sign-in, cookies and every feature live in the local server. The relay only
moves bytes and stores no conversations. See [relay/README.md](relay/README.md)
for the protocol and operational notes.

> [!WARNING]
> Claude Desk types into an agent that can run shell commands and edit files.
> Windows started from the phone deliberately launch with the agent's
> unattended presets (`--dangerously-skip-permissions` for Claude Code;
> `danger-full-access` with approval policy `never` for the DeepSeek adapter).
> **Anyone who has your passcode has that power.** Read
> [SECURITY.md](SECURITY.md) before exposing an instance.

## Quick start

You need macOS, Node.js 22 or newer, and Claude Code installed. `tmux` is
optional for a first look, but required to send messages or open windows
(`brew install tmux`).

```bash
git clone https://github.com/Shild-0040/claude-desk.git
cd claude-desk
npm ci
npm run setup      # creates config/secrets.json and shows your passcode once
npm start
```

Open <http://127.0.0.1:8787> and sign in with that passcode. Sessions that
already exist on the computer show up in the list.

`npm run setup` asks you to type a passcode or generates one for you, stores
only its scrypt hash together with a random session secret, and writes
`config/secrets.json` with owner-only permissions. To script it, or to replace
the file later:

```bash
npm run setup -- --passcode "a long passcode of your own"
npm run setup -- --force          # new passcode and session secret; signs every device out
```

Keep the terminal running. For an always-on setup, use the supervisor you
prefer (`launchd`, `tmux`, and so on). If `config/secrets.json` is missing or
broken when the server starts, it says so and points to `npm run setup`.

## Use it from your phone

The server listens on `127.0.0.1` only, and that is where it should stay. To
reach it from a phone, put the relay in front of it:

```bash
# 1. Deploy the Worker to your own Cloudflare account.
cd relay/worker
npm ci --include=dev
npx wrangler login                            # opens your browser
npx wrangler secret put RELAY_TOKEN           # paste a fresh secret, e.g. openssl rand -hex 32
npx wrangler secret put WIN_RELAY_TOKEN       # optional, only for a Windows connector
npx wrangler deploy                           # prints https://claude-desk-relay.<subdomain>.workers.dev

# 2. Configure and start the connector on the computer.
cd ../..
cp config/relay.example.json config/relay.json
# edit "url" and "token" (the same value you stored as RELAY_TOKEN), then:
chmod 600 config/relay.json
npm run relay
```

Open the `workers.dev` address on your phone and sign in with the same
passcode. The address stays the same across restarts, so you can add the page
to your home screen like an app.

The full steps, an optional `launchd` template for the connector and
troubleshooting are in [relay/README.md](relay/README.md). `scripts/tunnel.mjs`
is an older alternative based on a Cloudflare Quick Tunnel. It needs no
account, but its address changes on every restart and free tunnels throttle
browsers, so treat it as a fallback.

## Features

- **One list for every session.** Claude Code sessions on this Mac and archived
  conversations, plus optional DeepSeek Harness sessions and windows from a
  Windows bridge. Each shows whether it is running, waiting for you, idle or
  closed.
- **Messages go to the real window.** Existing Terminal windows are used in
  place when possible. Windows started from the phone run in a private `tmux`
  server, and you can walk over and type into them too.
- **Open a new window from the phone.** Choose Claude Code or DeepSeek and an
  allow-listed workspace, and a normal terminal window appears on the desktop.
- **An outbox that does not lose text.** Messages typed while a task is running
  are queued on the computer and sent when the window is free. Withdraw a
  queued message, pause a running task, resume later. A message that is already
  being handled is never replayed after a crash or restart.
- **Talk instead of typing (optional, local).** Dictate into the composer, or
  start a hands-free call with the selected Claude Code session: each thing you
  say is transcribed by whisper.cpp on the Mac and sent as a normal message,
  Claude's replies are read aloud with macOS `say`, and every sentence is kept
  in a private idea inbox — including a voice message to a chosen option when
  Claude asks a question. See [Voice: dictation, calls and the idea inbox](#voice-dictation-calls-and-the-idea-inbox).
- **Readable names.** Auto-generated CLI codes become folder-and-time titles or
  the first prompt. Rename any window. Names live in a private overlay and
  never touch Claude Code's files. Closing a window asks for confirmation and
  refuses to interrupt work unless you insist.
- **A nudge when you are needed.** With the page open in a tab, the browser can
  notify you when a window finishes or is waiting for your answer. Allow
  notifications from the "需要你选择" badge.
- **Rendered locally.** Markdown, syntax highlighting and sanitised HTML are
  rendered in the browser. Images and large tool results are served from the
  local cache. There is no telemetry and no analytics script.
- **No build step.** A vanilla JS and CSS front end served by a Node.js
  backend whose only runtime dependency is used by an optional legacy tunnel.
- **Defensive defaults.** Scrypt-hashed passcode, HMAC-signed `HttpOnly`
  session cookies, strict Content Security Policy, per-IP login throttling and
  constant-time token checks.

<details>
<summary>More screens</summary>

The same console in a desktop browser:

![Claude Desk in a desktop browser: session list on the left, the selected conversation on the right](docs/images/desktop.png)

Starting a new window from the phone. The notice about unattended mode is part of the dialog:

![Phone screen showing the new-window dialog with a warning that new windows run without per-item approval](docs/images/phone-new-window.png)

</details>

## Voice: dictation, calls and the idea inbox

Voice is off the typing path on purpose: text still works exactly as before
if you never install a speech engine. Beside the composer there are two small
buttons for the microphone and the telephone; they dim and explain what is
missing until the engines are ready. A **想法** (ideas) button in the top bar
opens the inbox and shows how many thoughts you have saved.

- **Dictation.** Tap the microphone, speak, tap again. The sentence is
  transcribed locally and inserted at the cursor in the composer, where you
  can correct it and send it like typed text. Nothing is sent until you press
  send, and a normal dictation is not added to the inbox. **When recognition is
  doubtful, the guess is not inserted into the composer:** the guess and its
  original recording are kept as **识别存疑 · 待核对** (doubtful, awaiting
  review) in the idea inbox for you to replay and correct.
- **Hands-free call.** Tap the telephone button next to a writable Claude Code
  session. The call listens until you stop talking, sends the sentence to that
  session, and reads Claude's new reply aloud. While it speaks you can
  interrupt and say the next thing. Minimizing leaves a small bar above the
  composer with the live state; ending or switching conversations ends the
  call. If Claude asks a multiple-choice question, the choices are read out
  and your spoken choice (the label or the number) is sent as the answer. The
  call only uses the conversation's normal message queue and answer button;
  the browser does not call any model API itself.
- **Idea inbox.** Every sentence from a call, with its original recording and
  timestamp, and every reply Claude gave, is written to the Mac as it happens,
  whether or not Claude is busy or the transcription has a typo. Open **想法**
  to replay the recording, edit the text, add a typed note, delete an entry,
  filter to your own words or send a saved idea into the selected session
  later. The current list can be exported as Markdown. A doubtful guess is
  kept here too, but **a call does not forward it to Claude or treat it as your
  spoken choice**; it asks you to say the sentence again. To confirm a draft,
  choose edit, replay it, correct the wording and save; that explicit save
  lifts the review hold on sending it from the inbox.

The phone screens below come from a demo instance with made-up data; the
microphone was fed synthesized speech, so the words in the screenshots are
what the real local engine recognised.

<table>
  <tr>
    <th width="33%"><img src="docs/images/phone-dictation.png" alt="Phone composer showing a Chinese sentence transcribed locally into the draft by voice dictation"></th>
    <th width="33%"><img src="docs/images/phone-call.png" alt="Hands-free call screen: the words you spoke and Claude's reply, with an interrupt button and a hang-up button"></th>
    <th width="33%"><img src="docs/images/phone-inbox.png" alt="The idea inbox on a phone: a spoken thought from the call with its original recording player, next to a typed note"></th>
  </tr>
  <tr>
    <th align="center">Dictate into the composer</th>
    <th align="center">Talk, hear the reply, interrupt anytime</th>
    <th align="center">Every sentence kept with its recording</th>
  </tr>
</table>

### What you need

Everything runs on the Mac that already runs Claude Desk. No audio, text or
model is sent to a speech service.

```bash
brew install whisper-cpp ffmpeg            # whisper-cli and ffmpeg
mkdir -p ~/Library/Caches/claude-desk/models
curl -L -o ~/Library/Caches/claude-desk/models/ggml-large-v3-turbo-q5_0.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin
```

- **Speech to text:** `whisper-cli` from whisper.cpp plus a ggml model. The
  first choice is `ggml-large-v3-turbo-q5_0.bin` (about 570 MB; the model is
  not bundled or downloaded by this repository); any `.bin` model in the
  search folders is accepted. Installing the tools above and placing the
  model is enough for the command-line fallback. `ffmpeg` prepares audio that
  is not already 16 kHz mono PCM.
- **Resident recognition (less waiting between sentences):** when
  `whisper-server` sits beside `whisper-cli` (Homebrew's whisper.cpp normally
  installs both), Claude Desk keeps one copy of the model in memory behind a
  loopback-only port. Every following sentence reuses that process instead
  of loading the model again. This costs extra memory while the server runs
  (several hundred MB in testing here; it varies by machine and model). If
  the binary is missing or cannot start, transcription falls back to
  `whisper-cli`. Use `warmServer: false` or `serverBin` to configure it, or
  `CD_VOICE_WARM=0` to turn it off.
- **Text to speech:** macOS `say`. The default voice is `Tingting` (Mandarin);
  synthesized replies are cached as WAV files. Only the opening of a long
  reply is read out, with a spoken note that you should read the rest on
  screen. Fenced code is replaced by a short sentence saying there is code to
  look at; links, tables and Markdown marks are cleaned up for listening. The
  full reply stays on screen and in the transcript.

The status line in the inbox and the tooltips on the two buttons tell you
which engine is missing. Until both are ready the voice buttons are dimmed and
explain why; nothing else in Claude Desk changes.

### Using it from your phone

Open Claude Desk over **HTTPS** (the Worker address) or on `localhost`.
Browsers only allow microphone access in a secure context, and the first use
asks for microphone permission. In Claude Desk the page sends
`Permissions-Policy: microphone=(self)` (camera and location stay off) and the
Content-Security-Policy allows audio only from this origin and short
`blob:` clips for playback. On iPhone, check whether the silent switch or
another audio device is taking the sound; the call screen has a retry button
for when playback is blocked.

### Limits and choices

Defaults are deliberately small for a phone connection and can be changed in
`config/voice.json` (optional; create it by hand) or with environment
variables:

| Setting | Default | Notes |
| --- | --- | --- |
| utterance length | 12 s | recording stops and is sent at the limit |
| `maxAudioSeconds` | 15 | longest accepted upload |
| `maxAudioBytes` | 384 KiB | about 12 s of 16 kHz mono 16-bit WAV; fits the relay's 512 KiB request limit |
| `maxSpeakChars` | 600 | spoken characters before the "read on screen" note |
| `language` | `zh` | whisper language code |
| `threads` | 4 | whisper.cpp threads |
| `warmServer` | `true` | keep `whisper-server` resident when it is found beside the CLI; `false` starts `whisper-cli` for each sentence |
| `serverBin` / `serverPort` | auto / `0` | resident recogniser executable (must be trusted); port `0` picks a free loopback port per start |
| `warmTimeoutMs` | 30000 | how long first warm-up may take; timeout or early exit falls back to the CLI |
| `ttsVoice` / `ttsRate` | `Tingting` / 200 | any voice shown by `say -v '?'` |
| `enabled` | `true` | `false` turns the voice routes off |

Environment overrides: `CD_VOICE_DISABLED=1`, `CD_VOICE_WARM=0` (disable the
resident recogniser), `CD_WHISPER_BIN`, `CD_FFMPEG_BIN`, `CD_VOICE_MODEL`
(file), `CD_VOICE_MODEL_DIR` (folder), `CD_VOICE_TTS`, `CD_SAY_BIN`,
`CD_VOICE_DIR` (where recordings live; default `data/voice`). All keys in
`config/voice.json` are optional; the most useful ones are shown here, the
rest use their defaults:

```json
{
  "ttsVoice": "Tingting",
  "ttsRate": 200,
  "maxSpeakChars": 600,
  "language": "zh",
  "maxAudioSeconds": 15,
  "maxAudioBytes": 393216,
  "warmServer": true,
  "warmTimeoutMs": 30000
}
```

Recordings, transcripts, the inbox journal and the speech cache are stored in
`data/voice/` on the Mac. They are served only through the signed-in API, with
`Cache-Control: private, no-store`, and deleting an entry removes its audio
file. They are listed in the Data and privacy section below.

**One honest limitation.** A recording captured in the browser is uploaded to
the local server for transcription. Over the Worker relay those bytes travel
through Cloudflare like every other request; they are not sent anywhere else,
and the engine never uploads anything by itself (resident recognition talks
only to a loopback port on the Mac). If that matters for what you are about
to say, use the local address on the Mac.

**On accuracy.** The resident engine scores transcription tokens and uses
weak scores, repeated loops and common boilerplate phrases to withhold
obviously doubtful results. The command-line fallback has no probability
scores and gets only the repetition checks. This is a conservative guard,
not an accuracy guarantee: a fluent but misheard sentence may still be sent,
and a real hesitation or accent may be asked to repeat. Follow the prompt or
replay the original in the inbox when a result is doubtful. Real accuracy
depends on the microphone, the room and the chosen model.

Calls only start when the selected session is writable and idle, and when both
engines report ready. A recording that fails to upload is kept for a retry of
that one sentence, using the same id so it is never recorded twice. **When a
transcription is doubtful the call holds that sentence instead of sending it,
plays a short local retry hint and keeps listening; the guess and its
recording wait in the inbox for review.** If a transcribed sentence cannot be
delivered, it is already in the inbox and can be
retried from the call screen; each sentence becomes one normal message, not a
live audio stream, so a long remark should be split into natural sentences.
Claude's replies stay in the conversation's transcript as usual; the inbox is
the durable spoken log with playback, not a replacement for it.

## Claude Code already has Remote Control

It does. [Remote
Control](https://code.claude.com/docs/en/remote-control) mirrors a session that
runs on your computer to claude.ai and the Claude mobile app. If that fits the
way you work, it takes less setup than this project.

Claude Desk was written for the cases where it is not available or not wanted.
According to Claude Code's documentation at the time of writing, Remote Control
requires a Claude subscription sign-in and sends the conversation through
Anthropic's servers. Claude Desk takes a different route:

- **It does not call Claude.** It reads the transcript files Claude Code
  already writes and types into the terminal. So it works with however Claude
  Code is signed in: a subscription, API keys, a cloud provider or a custom
  gateway.
- **It runs on your hardware.** The server is on your computer and the relay is
  deployed in your own Cloudflare account. Conversation history is stored only
  on your machine.
- **It lists other terminal agents too.** DeepSeek Harness sessions appear
  next to Claude Code through an experimental adapter.
- **It is built for typing on a phone.** Text sent while a task is running
  waits in a queue and can be withdrawn. Questions become buttons.

The trade-offs are real. You run and secure the server and the relay yourself.
The interface is Simplified Chinese only for now. And because Claude Desk
relies on Claude Code's terminal interface and local file layout, a Claude Code
update can break it until it is adapted.

## Security and privacy

- **Single-owner tool.** There are no accounts or roles. One passcode guards
  everything, and every signed-in device has full control.
- **Your data stays on your computer.** Transcripts, caches, extracted images,
  window names and queued messages live in the `data/` directory on your
  machine. Claude Desk has no cloud backend of its own: it sends them only to
  a browser that has signed in.
- **Voice is local.** Speech recognition runs in whisper.cpp on this Mac and
  spoken replies come from macOS `say`. Recordings, transcripts and the speech
  cache live under `data/voice/`. They are not sent to a speech provider; the
  only copy that leaves the Mac is the one your own signed-in browser uploads
  to the server, and that request passes through Cloudflare when you use the
  relay. The microphone is allowed for this origin only; camera and location
  stay disabled.
- **The relay is a pipe.** It forwards traffic in memory and stores no prompts
  or responses. Cloudflare still carries the bytes and terminates TLS, as with
  any reverse proxy. If that is not acceptable for some work, do not send that
  work through it.
- **Two public endpoints.** `/__desk_relay/status` and `/health` on the relay
  answer without a sign-in and reveal whether each computer is online. Keep
  personal details out of the connector `label`.
- **No independent audit.** This is a personal project shared in the hope that
  it is useful. The full threat model, a hardening checklist and how to report
  a problem privately are in [SECURITY.md](SECURITY.md).

## Limitations

- **macOS only.** The backend relies on Terminal.app, `tmux` and the way Claude
  Code stores sessions on a Mac. Windows windows can be merged in through a
  separate bridge program that is not part of this repository. Without one,
  Windows simply shows as offline and everything else works.
- **Simplified Chinese interface.** Code, comments and these documents are in
  English. Help with translations is welcome.
- **Not a supported API.** Claude Code's terminal interface and local files are
  not a stable interface for other tools, so updates to Claude Code may need a
  fix here.
- **Large content is slower.** Big transcripts and images can take a few
  seconds through the relay. Responses above 48 MiB and requests above 512 KiB
  are rejected by design.
- **Voice needs two local tools and a microphone.** Without `whisper-cli`, a
  ggml model and `ffmpeg`, dictation and calls stay disabled and typing keeps
  working. A normal utterance fits through the relay; increasing the
  microphone byte limit beyond about 512 KiB needs a direct connection or a
  relay with a larger request limit. Calls work with writable Claude Code
  sessions; DeepSeek sessions keep dictation only. A call sends one message
  per utterance, not a real-time audio stream, so keep a long thought in
  natural sentences.
- **No service guarantee.** The relay is sized for one person. Cloudflare's
  plan limits and terms can change; read them before you depend on it.

## Questions people ask

**Do my sessions have to be moved or restarted?**
No. Claude Desk reads what Claude Code already writes and types into the
windows that already exist. Nothing is forked, migrated or re-hosted.

**Does voice send my recordings to a cloud service?**
No. whisper.cpp and `say` run on the Mac. What you say during a call is
uploaded to your own Claude Desk server as a WAV file for that local
recognition; like any other request from your phone it crosses the relay when
you are away from home. The text is never sent to a third-party speech API.
The words you say still become ordinary messages to Claude, so the model you
chose receives them exactly as it receives typed text.

**Can I use it with API keys or a custom gateway?**
Yes. Claude Desk does not talk to Claude at all. Whatever setup Claude Code
itself uses on that computer keeps working.

**What happens to a message I send while a task is still running?**
It waits in the queue on the computer and goes out when the window is free.
Until then you can take it back.

**Can several people share one console?**
Not safely. The passcode gives full control over every connected window, and
there is no way to give someone read-only access.

**Is there an English interface?**
Not yet. The interface is Simplified Chinese. English documentation is
complete, and translation help is welcome.

<details>
<summary>Configuration reference</summary>

`config/secrets.json` is created by `npm run setup` and has these fields:

| Field | Required | Meaning |
| --- | --- | --- |
| `passHash` | yes | Output of `hashPasscode` (`scrypt$N$r$p$salt$hash`). Never store the plain passcode. |
| `sessionSecret` | yes | Key for signing session cookies, at least 32 characters. Rotate to sign everyone out. |
| `port` | no | Local port; default `8787`. `PORT` overrides it. |
| `remoteBaseUrl` | no | Base URL of an optional Windows bridge or its relay route (`…/__win`). `CW_BASE_URL` overrides it. |
| `remoteCookie` | no | Session cookie for that bridge, held only on the server and never sent to browsers. |

Environment variables:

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

The project ships no credentials, passcodes or model-gateway URLs. If a
gateway variable is missing, only the optional DeepSeek path reports
unavailable; Claude Code sessions are unaffected.

Optional integrations:

- **DeepSeek Harness (macOS, experimental).** `src/dsh.mjs` adds a terminal
  front end for a separately installed DeepSeek Harness runtime and lists its
  sessions in the same overview. It is off the critical path: without the
  runtime and a configured gateway the rest of the app works normally. To try
  it, set `DSH_GATEWAY_URL`, provide a credentials file (or place it at the
  default path above), keep the external `dsh` CLI available, and launch
  through `bin/deepseek1214.mjs`. This adapter runs with full access and no
  approval prompts. Interfaces of third-party runtimes change, so treat it as a
  reference integration.
- **Windows bridge.** The Mac server can merge windows from a separate Windows
  bridge that speaks the JSON endpoints under `/api/…` and stores its session
  in `remoteCookie`. The relay's `win` role forwards `/__win/*` to a connector
  running on that machine. The author's Windows bridge implementation is not
  distributed in this repository; the client code, role routing and
  configuration templates are provided so a compatible bridge can be connected.
- **DeskLink native bridge.** Setting `DESKLINK_NATIVE_SOCKET` enables an
  in-process Unix-domain-socket JSON RPC server for a native host such as the
  author's DeskLink. Token verification can use `DESKLINK_NATIVE_TOKEN_FILE`
  or `DESKLINK_NATIVE_TOKEN_SHA256`. It stays dormant unless the socket
  variable is present.

</details>

## Development

```bash
npm test                                         # Node's built-in test runner
cd relay/worker && npm ci --include=dev
npx wrangler deploy --dry-run --outdir dist      # bundles the Worker locally, no deploy
```

Tests use isolated temporary directories and fake bridges. They do not read
your real `~/.claude`, need Cloudflare credentials or touch a running instance.
The voice tests use fake recognisers and a local `say` stand-in, so the suite
passes on machines without Homebrew speech tools; a browser smoke run against
real whisper.cpp and `say` is described in the changelog for the voice release.
CI runs the suite on macOS with Node 24 and validates the Worker bundle on
Linux. The project layout, coding style and test conventions are in
[CONTRIBUTING.md](CONTRIBUTING.md).

## Contributing

Issues and pull requests are welcome. Start with
[CONTRIBUTING.md](CONTRIBUTING.md), follow the [Code of Conduct](CODE_OF_CONDUCT.md),
and never paste real secrets or transcripts into a public thread. Third-party
components are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md);
release notes are in [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE) © 2026 Shild-0040 and Claude Desk contributors.

Claude, Claude Code and Anthropic are trademarks or products of Anthropic.
DeepSeek is a product of its respective owner. Cloudflare, Workers and Durable
Objects are trademarks or products of Cloudflare, Inc. This project is
independent and is not affiliated with, endorsed by or sponsored by them.
