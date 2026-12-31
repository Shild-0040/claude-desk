// HTTP server for Claude Desk. Built only on Node's standard library.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { LocalVault } from './local-store.mjs';
import { DshVault, CombinedMacVault } from './dsh.mjs';
import { RemoteWindows } from './remote.mjs';
import { projectConversation, buildOverview } from './present.mjs';
import { locateAsset } from './local.mjs';
import { parseCookies, SessionTokens, LoginThrottle, verifyPasscode, sessionCookie } from './auth.mjs';
import { MacOutbox, OutboxError, MAX_PROMPT_CHARS } from './runner.mjs';
import { TerminalHost } from './window-host.mjs';
import { TitleStore } from './titles.mjs';
import { createNativeBridge, nativeConfigFromEnv, createInProcessHttpInvoke } from './native-bridge.mjs';
import { encodeJson } from './wire.mjs';
import { PollDeltaTracker } from './poll-delta.mjs';
import crypto from 'node:crypto';
import { VoiceError } from './voice.mjs';
import { createVoice } from './voice-setup.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png', '.woff2': 'font/woff2', '.ico': 'image/x-icon',
};
// Optional Windows bridge. Override with CW_BASE_URL or config.secrets.remoteBaseUrl.
export const DEFAULT_REMOTE = 'http://127.0.0.1:8000';
const CSP = "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

class HttpError extends Error { constructor(status, code, extra = {}) { super(code); this.status = status; this.code = code; this.extra = extra; } }

function baseHeaders(res, isHtml = false) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  // The microphone is only for the voice features on this origin; camera and location stay off.
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
  if (isHtml) res.setHeader('Content-Security-Policy', CSP);
}

async function sendJson(req, res, status, obj) {
  const { headers, body } = await encodeJson(req, obj);
  res.writeHead(status, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

async function readJson(req, limit = 16 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; let done = false; const chunks = [];
    req.on('data', c => {
      if (done) return;
      size += c.length;
      if (size > limit) {
        // Stop buffering at once, but keep draining so a clear 413 can still be delivered.
        done = true; chunks.length = 0;
        reject(new HttpError(413, 'body_too_large', { close: true }));
        req.resume();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (done) return; done = true;
      if (!size) return resolve({});
      try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8')); resolve(v && typeof v === 'object' ? v : {}); }
      catch { reject(new HttpError(400, 'bad_json')); }
    });
    req.on('error', (e) => { if (!done) { done = true; reject(e); } });
  });
}

/** Read a raw binary request body (voice recordings) up to `limit` bytes. */
async function readBody(req, limit, code = 'body_too_large') {
  return new Promise((resolve, reject) => {
    let size = 0; let done = false; const chunks = [];
    req.on('data', c => {
      if (done) return;
      size += c.length;
      if (size > limit) {
        done = true; chunks.length = 0;
        reject(new HttpError(413, code, { close: true }));
        req.resume();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => { if (done) return; done = true; resolve(Buffer.concat(chunks)); });
    req.on('error', (e) => { if (!done) { done = true; reject(e); } });
  });
}

function parseFull(query) {
  const raw = query.get('full');
  if (!raw) return [];
  const out = [];
  for (const p of raw.split(',').slice(0, 24)) {
    if (/^\d{1,7}$/.test(p)) out.push(Number(p));
  }
  return [...new Set(out)];
}
const SID_RE = /^[A-Za-z0-9._-]{1,128}$/;

/** Normalise the directory a caller asks to open on this Mac before it is authorised.
 *  Shell-style `~` / `~/…` and surrounding whitespace are what a person or script types,
 *  not a different directory: expand them so realpath can match the trusted workspace.
 *  This grants nothing — the expanded path still has to be an existing, trusted directory. */
export function normalizeRequestedCwd(raw, home = os.homedir()) {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  if (trimmed === '~') return home;
  if (trimmed.startsWith('~/')) return path.join(home, trimmed.slice(2));
  return trimmed;
}

export async function createDesk({
  root = ROOT, secrets, vault, remote, outbox: runner, remoteBaseUrl = DEFAULT_REMOTE, remotePollMs = 8000,
  projectsDir, registryDir, assetsDir, cacheDir, terminalHost: host, titleFile = null, native = null,
  voice = null, voiceConfig = null, voiceDir = null,
} = {}) {
  if (!secrets?.passHash || !secrets?.sessionSecret) throw new Error('Missing auth secrets');
  const dataDir = path.join(root, 'data');
  assetsDir = assetsDir || path.join(dataDir, 'assets');
  cacheDir = cacheDir || path.join(dataDir, 'cache');
  // Owner-chosen display names live in our own private data dir, never in Claude Code's files.
  const titles = new TitleStore({ file: titleFile || path.join(dataDir, 'titles.json') });
  // Voice: local whisper.cpp transcription, macOS `say` replies and a private idea inbox.
  // Tests can inject a ready service (or `false` to model a machine without voice support).
  const voiceLog = msg => console.error(`[claude-desk] ${msg}`);
  const voiceStore = voiceDir || process.env.CD_VOICE_DIR || path.join(path.dirname(cacheDir), 'voice');
  if (voice === null) voice = createVoice({ root, dataDir, voiceDir: voiceStore, config: voiceConfig, logger: voiceLog });
  else if (voice === false) voice = createVoice({ root, dataDir, voiceDir: voiceStore, config: { enabled: false }, logger: voiceLog });
  const voiceInbox = voice.inbox;
  if (!vault) {
    const ccVault = new LocalVault({
      projectsDir, registryDir, cacheDir: path.join(cacheDir, 'local'), assetsDir,
    });
    vault = new CombinedMacVault([ccVault, new DshVault()]);
    await vault.init();
  }
  if (!remote) {
    remote = new RemoteWindows({ baseUrl: remoteBaseUrl, cookie: secrets.remoteCookie || '' });
    if (remotePollMs > 0) {
      try {
        const snapPath = path.join(cacheDir, 'remote', 'list-snapshot.json');
        if (fs.existsSync(snapPath)) remote.importLists(JSON.parse(fs.readFileSync(snapPath, 'utf8')));
      } catch { /* ignore corrupt snapshot */ }
      await remote.refreshLists();
      try { remote.warmLiveModels?.(); } catch { /* best effort, fills in model names shortly */ }
    }
  }
  // Window-level control: Mac messages are pasted into real interactive terminal
  // processes hosted by our private tmux server; Windows goes through the bridge.
  // Tests can inject a fake runner/host, or pass outbox:null to disable sending.
  if (runner === undefined) {
    if (!host) host = new TerminalHost({ socketPath: path.join(dataDir, 'windows', 'tmux.sock'), logger: msg => console.error(`[claude-desk] ${msg}`) });
    // Undelivered phone messages and messages parked by pause survive a restart; in-flight turns are never auto-resent.
    runner = new MacOutbox({ vault, host, remote, stateFile: path.join(dataDir, 'outbox-state.json') });
  }
  if (runner?.refreshWindows) { try { await runner.refreshWindows(); } catch { /* reported per conversation */ } }
  const tokens = new SessionTokens({ secret: secrets.sessionSecret });
  const throttle = new LoginThrottle();
  const timers = [];
  const wireDeltas = new PollDeltaTracker();

  /**
   * Send a projected conversation. A client that already holds version `v` and
   * opts in with `delta=1` receives only the messages that changed since then
   * (payload.delta.set, payload.delta.count); every other client receives the
   * complete payload exactly as before. Titles and live fields always travel in
   * full because they are small and can change without the transcript changing.
   */
  const sendConversation = (req, res, payload, conv, { v, wantsDelta, fullOutputs = false }) => {
    const version = typeof conv.version === 'string' && conv.version ? conv.version : null;
    const messages = payload.messages;
    if (version && Array.isArray(messages)) {
      if (wantsDelta && v && v !== version) {
        const changed = wireDeltas.changedSince(payload.key, version, messages, v);
        if (changed) {
          delete payload.messages;
          payload.delta = { base: v, version, count: messages.length, set: changed.map(i => messages[i]) };
        }
      } else if (!fullOutputs) {
        // Fingerprints describe the ordinary clipped projection only; a `full=` reply
        // carries different bytes for the requested indexes and must not seed them.
        wireDeltas.remember(payload.key, version, messages);
      }
    }
    return sendJson(req, res, 200, payload);
  };

  const cookieSecure = (req) => {
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
    if (proto === 'https') return true;
    try { return JSON.parse(req.headers['cf-visitor'] || '{}').scheme === 'https'; } catch { return false; }
  };
  const clientIp = (req) => (req.headers['cf-connecting-ip'] || req.socket.remoteAddress || 'local').toString().slice(0, 80);
  const authed = (req) => {
    const token = parseCookies(req.headers.cookie).cd_session;
    return token ? tokens.verify(token) : null;
  };
  const requireAuth = (req) => { if (!authed(req)) throw new HttpError(401, 'unauthorized'); };
  const requireWriteHeaders = (req) => {
    // Same-origin custom header + JSON only: blocks form-based cross-site posts even beyond SameSite=Strict.
    if (req.headers['x-claude-desk'] !== 'send') throw new HttpError(403, 'send_header_required');
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) throw new HttpError(415, 'json_required');
  };
  const decodeSid = (raw) => { let sid; try { sid = decodeURIComponent(raw); } catch { throw new HttpError(400, 'bad_session_id'); } if (!SID_RE.test(sid)) throw new HttpError(400, 'bad_session_id'); return sid; };
  const throwOutbox = (e) => { if (e instanceof OutboxError) throw new HttpError(e.status, e.code); throw e; };
  const runnerReady = (name) => { if (!runner || typeof runner[name] !== 'function') throw new HttpError(503, 'send_unavailable'); };
  const macWrite = (conv) => {
    const base = { enabled: false, reason: null, maxChars: MAX_PROMPT_CHARS, mode: 'window' };
    if (!runner) return { ...base, reason: 'disabled' };
    if (conv.automated) return { ...base, reason: 'automated' };
    if (conv.kind === 'ds') {
      // Mac DeepSeek Harness windows: live sessions are reached directly through
      // that terminal's private control socket. Closed history reopens a managed
      // DeepSeek window with the same id (and its native DSH session for resume).
      if (conv.live) {
        if (!runner.canControlDs?.(conv.id)) return { ...base, reason: 'unmanaged_window' };
        const managed = !!runner.isManaged?.(conv.id);
        return { ...base, enabled: true, managed, direct: !managed, control: true };
      }
      if (!(runner.macLaunchKinds?.() || ['cc']).includes('ds')) return { ...base, reason: 'launch_unavailable' };
      if (runner.canOpenIn && !runner.canOpenIn(conv.cwd || '')) return { ...base, reason: 'cwd_unavailable' };
      return { ...base, enabled: true, mode: 'reopen' };
    }
    if (conv.live) {
      if (runner.isManaged && runner.isManaged(conv.id)) return { ...base, enabled: true, managed: true };
      if (typeof runner.canDirect === 'function' && runner.canDirect(conv.id, conv.pid)) return { ...base, enabled: true, managed: false, direct: true, mode: 'direct' };
      return { ...base, reason: 'unmanaged_window' };
    }
    if (runner.canOpenIn && !runner.canOpenIn(conv.cwd || '')) return { ...base, reason: 'cwd_unavailable' };
    return { ...base, enabled: true, mode: 'reopen' };
  };
  const winWrite = (conv) => {
    const base = { enabled: false, reason: null, maxChars: MAX_PROMPT_CHARS, mode: 'window' };
    if (!runner || typeof runner.submitWindows !== 'function') return { ...base, reason: 'disabled' };
    if (conv.stale) return { ...base, reason: 'unavailable' };
    if (!conv.live) return { ...base, reason: 'window_closed' };
    return { ...base, enabled: true };
  };
  // True interruption capability for the running turn, advertised separately from "can send".
  const macControl = (conv) => ({
    interrupt: runner && typeof runner.interruptSupportMac === 'function' ? runner.interruptSupportMac(conv.id) : { available: false, reason: 'disabled' },
  });
  const winControl = (kind, conv) => ({
    interrupt: runner && typeof runner.interruptSupportWin === 'function' ? runner.interruptSupportWin(kind, conv.id) : { available: false, reason: 'disabled' },
  });

  const serveStatic = (req, res, rel, { allowMissing = false } = {}) => {
    const base = path.join(root, 'public');
    const full = path.normalize(path.join(base, rel));
    if (!full.startsWith(base + path.sep)) throw new HttpError(403, 'forbidden');
    let st;
    try { st = fs.statSync(full); } catch { if (allowMissing) return false; throw new HttpError(404, 'not_found'); }
    if (!st.isFile()) throw new HttpError(404, 'not_found');
    const ext = path.extname(full).toLowerCase();
    const isHtml = ext === '.html';
    baseHeaders(res, isHtml);
    const cache = isHtml ? 'no-store' : rel.startsWith('vendor/') ? 'public, max-age=86400' : 'no-cache';
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': cache });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(full).pipe(res);
    return true;
  };

  const saveSnapshot = () => {
    if (!(remotePollMs > 0) || !remote.exportLists) return;
    try {
      if (!remote.loaded) return;
      const dir = path.join(cacheDir, 'remote'); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const dest = path.join(dir, 'list-snapshot.json'); const tmp = `${dest}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(remote.exportLists()), { mode: 0o600 }); fs.renameSync(tmp, dest);
    } catch { /* snapshot is only an offline convenience */ }
  };

  // ───────────────────────────── voice ─────────────────────────────
  const VOICE_AUDIO_EXT = new Map([
    ['audio/wav', '.wav'], ['audio/x-wav', '.wav'], ['audio/wave', '.wav'],
    ['audio/webm', '.webm'], ['audio/ogg', '.ogg'], ['audio/mp4', '.m4a'], ['audio/m4a', '.m4a'], ['audio/x-m4a', '.m4a'], ['audio/mpeg', '.mp3'], ['audio/mp3', '.mp3'],
  ]);
  const asHttp = (e) => { if (e instanceof VoiceError) throw new HttpError(e.status, e.code, e.extra); throw e; };
  const voiceLimit = () => Number(voice?.config?.maxAudioBytes) || 384 * 1024;

  const handleVoiceTranscribe = async (req, res, url) => {
    if (req.headers['x-claude-desk'] !== 'voice') throw new HttpError(403, 'voice_header_required');
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!type.startsWith('audio/')) throw new HttpError(415, 'audio_required');
    const buf = await readBody(req, voiceLimit(), 'audio_too_large');
    if (!buf.length) throw new HttpError(400, 'empty_audio');
    const idParam = url.searchParams.get('id');
    if (idParam !== null && !/^v_[0-9a-f]{16}$/.test(idParam)) throw new HttpError(400, 'bad_voice_id');
    // Retrying the same utterance (same id) must not transcribe or record it twice.
    const existing = idParam ? voiceInbox.get(idParam) : null;
    if (existing) return sendJson(req, res, 200, { ok: true, duplicate: true, saved: true, noSpeech: false, reliable: !existing.uncertain, ...existing });
    const ext = VOICE_AUDIO_EXT.get(type);
    if (!ext) throw new HttpError(415, 'unsupported_audio_type');
    const save = url.searchParams.get('save') !== '0';
    const callRaw = url.searchParams.get('call');
    const callId = typeof callRaw === 'string' && /^c_[0-9a-f]{8,24}$/.test(callRaw) ? callRaw : null;
    const durRaw = Number(url.searchParams.get('dur'));
    const durationMs = Number.isFinite(durRaw) && durRaw > 0 ? Math.min(durRaw, (Number(voice?.config?.maxAudioSeconds) || 15) * 1000 + 2000) : null;
    const skey = url.searchParams.get('skey') || '';
    const session = skey ? { key: skey.slice(0, 200), title: (url.searchParams.get('stitle') || '').slice(0, 200) } : null;
    // Dictation is temporary text for the composer unless the caller explicitly asks to keep it.
    const keep = save || url.searchParams.get('save') === '1';
    const tmp = path.join(voiceInbox.tmpDir, `up-${process.pid}-${crypto.randomBytes(6).toString('hex')}${ext}`);
    fs.writeFileSync(tmp, buf, { mode: 0o600 });
    let result;
    try { result = await voice.transcribeFile(tmp, { ext }); }
    catch (e) { asHttp(e); }
    finally { try { fs.unlinkSync(tmp); } catch { /* moved or already gone */ } }
    const text = result.text || '';
    if (!text) return sendJson(req, res, 200, { ok: true, id: null, text: '', noSpeech: true, saved: false });
    // Older test doubles omit the verdict; only an explicit unreliable result changes behaviour.
    const reliable = result.reliable !== false;
    const reason = reliable ? null : (['uncertain', 'repeat', 'filler'].includes(result.reason) ? result.reason : 'uncertain');
    const confidence = typeof result.confidence === 'number' && Number.isFinite(result.confidence) ? Math.round(Math.min(1, Math.max(0, result.confidence)) * 1000) / 1000 : null;
    const timing = result.timing && typeof result.timing === 'object' ? result.timing : null;
    if (!keep && reliable) return sendJson(req, res, 200, { ok: true, id: null, text, noSpeech: false, saved: false, reliable: true, confidence, timing });
    // Dictation normally leaves no trace. A guess must not be typed into the composer, so keep both the
    // recording and the guess for review even when the caller asked for a temporary transcript.
    const id = idParam || `v_${crypto.randomBytes(8).toString('hex')}`;
    let audio;
    try { audio = voiceInbox.saveAudio(id, ext, buf); } catch { throw new HttpError(500, 'voice_store_failed'); }
    const added = voiceInbox.add({ id, text, speaker: 'you', source: callId ? 'call' : 'note', callId, session, audio, durationMs, uncertain: !reliable, uncertainReason: reason, confidence });
    if (added.error) throw new HttpError(500, 'voice_store_failed');
    return sendJson(req, res, 200, { ok: true, saved: true, noSpeech: false, duplicate: !!added.duplicate, reliable, reason, confidence, timing, ...added.entry });
  };

  const handleVoiceSpeak = async (req, res) => {
    requireWriteHeaders(req);
    const body = await readJson(req, 64 * 1024);
    if (typeof body.text !== 'string' || !body.text.trim()) throw new HttpError(400, 'text_required');
    let result;
    try { result = await voice.speak(body.text, { voice: body.voice ?? null, rate: body.rate ?? null }); }
    catch (e) { asHttp(e); }
    let st; try { st = fs.statSync(result.file); } catch { throw new HttpError(500, 'tts_failed'); }
    res.writeHead(200, {
      'Content-Type': result.mime || 'audio/wav', 'Content-Length': st.size, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
      'X-Desk-Spoken-Chars': String(result.spokenChars ?? 0), 'X-Desk-Spoken-Truncated': result.truncated ? '1' : '0', 'X-Desk-Spoken-Original': String(result.originalChars ?? 0),
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(result.file).pipe(res);
  };

  const voiceInboxJson = async (req, fn) => {
    requireWriteHeaders(req);
    const body = await readJson(req, 480 * 1024);
    return fn(body);
  };
  const voiceInboxError = (code) => {
    if (code === 'not_found') throw new HttpError(404, 'not_found');
    if (code === 'empty_text') throw new HttpError(400, 'empty_text');
    if (code === 'bad_id' || code === 'bad_speaker' || code === 'bad_audio') throw new HttpError(400, code);
    throw new HttpError(500, 'voice_store_failed');
  };

  const handler = async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const p = url.pathname;
    const m = req.method || 'GET';
    try {
      if (p === '/api/health' && (m === 'GET' || m === 'HEAD')) return sendJson(req, res, 200, { ok: true, service: 'claude-desk' });
      if (p === '/api/session' && (m === 'GET' || m === 'HEAD')) return sendJson(req, res, 200, { authed: !!authed(req) });
      if (p === '/api/login' && m === 'POST') {
        const ip = clientIp(req);
        const wait = throttle.retryAfter(ip);
        if (wait > 0) { res.setHeader('Retry-After', String(wait)); return sendJson(req, res, 429, { error: 'rate_limited', retryAfter: wait }); }
        const body = await readJson(req, 4096);
        const password = typeof body.password === 'string' ? body.password : '';
        if (!password || password.length > 512 || !verifyPasscode(password, secrets.passHash)) {
          throttle.fail(ip);
          return sendJson(req, res, 401, { error: 'invalid_passcode' });
        }
        throttle.reset(ip);
        const token = tokens.issue();
        res.setHeader('Set-Cookie', sessionCookie(token, { secure: cookieSecure(req) }));
        return sendJson(req, res, 200, { ok: true });
      }
      if (p === '/api/logout' && m === 'POST') {
        const token = parseCookies(req.headers.cookie).cd_session;
        if (token) tokens.revoke(token);
        res.setHeader('Set-Cookie', sessionCookie('', { secure: cookieSecure(req), maxAge: 0 }));
        return sendJson(req, res, 200, { ok: true });
      }
      if (p.startsWith('/api/')) {
        if (!['GET', 'HEAD', 'POST'].includes(m)) throw new HttpError(405, 'method_not_allowed');
        requireAuth(req);
        if (m === 'POST') {
          // Voice routes: raw audio upload and JSON control calls have their own content rules.
          if (p === '/api/voice/transcribe') return await handleVoiceTranscribe(req, res, url);
          if (p === '/api/voice/speak') return await handleVoiceSpeak(req, res);
          if (p === '/api/voice/inbox/add') return await voiceInboxJson(req, (body) => {
            const speaker = body.speaker === undefined ? 'you' : body.speaker;
            const added = voiceInbox.add({
              id: body.id ?? null, text: body.text, speaker,
              source: typeof body.source === 'string' && body.source ? body.source : (speaker === 'claude' ? 'reply' : 'manual'),
              callId: body.callId ?? null, session: body.session ?? null,
            });
            if (added.error) voiceInboxError(added.error);
            return sendJson(req, res, 200, { ok: true, entry: added.entry, duplicate: !!added.duplicate });
          });
          if (p === '/api/voice/inbox/edit') return await voiceInboxJson(req, (body) => {
            const r = voiceInbox.edit(body.id, body.text);
            if (r.error) voiceInboxError(r.error);
            return sendJson(req, res, 200, { ok: true, entry: r.entry });
          });
          if (p === '/api/voice/inbox/delete') return await voiceInboxJson(req, (body) => {
            const r = voiceInbox.delete(body.id);
            if (r.error) voiceInboxError(r.error);
            return sendJson(req, res, 200, { ok: true, id: r.id });
          });
          if (p.startsWith('/api/voice/')) throw new HttpError(405, 'method_not_allowed');
          // Authenticated write routes. Every other POST on /api remains 405.
          const send = /^\/api\/conversation\/mac\/([^/]+)\/messages$/.exec(p);
          const answerMac = /^\/api\/conversation\/mac\/([^/]+)\/answer$/.exec(p);
          const wsend = /^\/api\/conversation\/win\/(cc|ds)\/([^/]+)\/messages$/.exec(p);
          const answerWin = /^\/api\/conversation\/win\/(cc|ds)\/([^/]+)\/answer$/.exec(p);
          const createMac = p === '/api/windows/mac';
          const createWin = p === '/api/windows/win';
          const renameMac = /^\/api\/conversation\/mac\/([^/]+)\/title$/.exec(p);
          const renameWin = /^\/api\/conversation\/win\/(cc|ds)\/([^/]+)\/title$/.exec(p);
          const closeMac = /^\/api\/conversation\/mac\/([^/]+)\/close$/.exec(p);
          const stopMac = /^\/api\/conversation\/mac\/([^/]+)\/interrupt$/.exec(p);
          const stopWin = /^\/api\/conversation\/win\/(cc|ds)\/([^/]+)\/interrupt$/.exec(p);
          const resumeMac = /^\/api\/conversation\/mac\/([^/]+)\/resume$/.exec(p);
          const resumeWin = /^\/api\/conversation\/win\/(cc|ds)\/([^/]+)\/resume$/.exec(p);
          const recallMac = /^\/api\/conversation\/mac\/([^/]+)\/recall$/.exec(p);
          const recallWin = /^\/api\/conversation\/win\/(cc|ds)\/([^/]+)\/recall$/.exec(p);
          if (!send && !wsend && !answerMac && !answerWin && !createMac && !createWin && !renameMac && !renameWin && !closeMac && !stopMac && !stopWin && !resumeMac && !resumeWin && !recallMac && !recallWin) throw new HttpError(405, 'method_not_allowed');
          requireWriteHeaders(req);
          const saveTitle = (key, autoTitle, rawTitle) => {
            try {
              const saved = titles.set(key, rawTitle);
              return sendJson(req, res, 200, { ok: true, key, title: saved.custom ? saved.title : autoTitle, custom: saved.custom });
            } catch (e) {
              if (e?.code === 'title_too_long' || e?.code === 'invalid_title' || e?.code === 'invalid_key') throw new HttpError(400, e.code);
              throw e;
            }
          };
          if (renameMac) {
            const sid = decodeSid(renameMac[1]);
            const body = await readJson(req, 8 * 1024);
            await vault.refresh({ force: true });
            if (runner?.refreshWindows) await runner.refreshWindows();
            const conv = vault.getConversation(sid) || (runner?.windowConversation ? runner.windowConversation(sid) : null);
            if (!conv) throw new HttpError(404, 'not_found');
            return saveTitle(`mac:${sid}`, conv.title, body.title);
          }
          if (renameWin) {
            const kind = renameWin[1], sid = decodeSid(renameWin[2]);
            const body = await readJson(req, 8 * 1024);
            const key = `win:${kind}:${sid}`;
            let known = null;
            try { known = remote.details?.get?.(key)?.conv || remote.listMeta?.().find(x => x.key === key) || null; } catch { /* treated as unknown */ }
            if (!known) throw new HttpError(404, 'not_found');
            return saveTitle(key, known.title, body.title);
          }
          if (closeMac) {
            runnerReady('closeWindow');
            const sid = decodeSid(closeMac[1]);
            const body = await readJson(req, 1024);
            // Only an explicit boolean true from the confirmation dialog authorizes interrupting work. Omitted or
            // malformed values keep the ordinary guarded close.
            const force = body && body.force === true;
            try {
              const closed = await runner.closeWindow(sid, force ? { force: true } : undefined);
              return sendJson(req, res, 200, { ok: true, closed: true, ...closed });
            } catch (e) { throwOutbox(e); }
          }
          if (stopMac) {
            runnerReady('interruptMac');
            const sid = decodeSid(stopMac[1]);
            await readJson(req, 1024);
            try { await vault.refresh({ force: true }); } catch { /* eligibility is decided by the runner */ }
            if (runner.refreshWindows) { try { await runner.refreshWindows(); } catch { /* reported by interrupt */ } }
            try {
              const r = await runner.interruptMac(sid);
              return sendJson(req, res, 200, { ok: true, outbox: r.outbox, paused: r.paused || null, queue: typeof runner.queueFor === 'function' ? runner.queueFor(`mac:${sid}`) : [] });
            } catch (e) { throwOutbox(e); }
          }
          if (stopWin) {
            runnerReady('interruptWin');
            const kind = stopWin[1], sid = decodeSid(stopWin[2]);
            await readJson(req, 1024);
            try {
              const r = await runner.interruptWin(kind, sid);
              return sendJson(req, res, 200, { ok: true, outbox: r.outbox, paused: r.paused || null, queue: typeof runner.queueFor === 'function' ? runner.queueFor(`mac:${sid}`) : [] });
            } catch (e) { throwOutbox(e); }
          }
          if (resumeMac || resumeWin) {
            runnerReady('resume');
            const m = resumeMac || resumeWin;
            const body = await readJson(req, 1024);
            const key = resumeMac ? `mac:${decodeSid(m[1])}` : `win:${m[1]}:${decodeSid(m[2])}`;
            try { return sendJson(req, res, 200, { ok: true, outbox: runner.resume(key), queue: typeof runner.queueFor === 'function' ? runner.queueFor(key) : [] }); }
            catch (e) { throwOutbox(e); }
          }
          if (recallMac || recallWin) {
            runnerReady('recall');
            const m = recallMac || recallWin;
            const body = await readJson(req, 2048);
            const key = recallMac ? `mac:${decodeSid(m[1])}` : `win:${m[1]}:${decodeSid(m[2])}`;
            try {
              const queue = () => typeof runner.queueFor === 'function' ? runner.queueFor(key) : [];
              if (body.all === true) {
                const recalled = runner.recallAll(key);
                return sendJson(req, res, 200, { ok: true, recalled, outbox: runner.stateFor(key), queue: queue() });
              }
              const recalled = runner.recall(key, typeof body.id === 'string' ? body.id : null);
              return sendJson(req, res, 200, { ok: true, recalled, outbox: runner.stateFor(key), queue: queue() });
            } catch (e) { throwOutbox(e); }
          }
          if (answerMac) {
            runnerReady('answerMac');
            const sid = decodeSid(answerMac[1]);
            const body = await readJson(req, 16 * 1024);
            await vault.refresh({ force: false });
            if (runner.refreshWindows) await runner.refreshWindows();
            try { return sendJson(req, res, 200, { ok: true, prompt: await runner.answerMac(sid, {
              action: body.action, index: body.index ?? null, fingerprint: body.fingerprint || null,
            }) }); }
            catch (e) { throwOutbox(e); }
          }
          if (answerWin) {
            runnerReady('answerWin');
            const kind = answerWin[1], sid = decodeSid(answerWin[2]);
            const body = await readJson(req, 16 * 1024);
            try {
              const prompt = await runner.answerWin(kind, sid, {
                action: body.action, index: body.index ?? null, fingerprint: body.fingerprint || null,
              });
              return sendJson(req, res, 200, { ok: true, prompt });
            }
            catch (e) { throwOutbox(e); }
          }
          if (send) {
            runnerReady('submit');
            const sid = decodeSid(send[1]);
            const body = await readJson(req, 192 * 1024);
            await vault.refresh({ force: true });
            if (runner.refreshWindows) await runner.refreshWindows();
            try { return sendJson(req, res, 202, { ok: true, outbox: runner.submit(sid, body.message) }); }
            catch (e) { throwOutbox(e); }
          }
          if (wsend) {
            runnerReady('submitWindows');
            const kind = wsend[1], sid = decodeSid(wsend[2]);
            const body = await readJson(req, 192 * 1024);
            let target;
            try { await remote.refreshLists(); target = await remote.getConversation(kind, sid, { force: true }); }
            catch (e) {
              if (e.code === 'remote_auth_expired') throw new HttpError(502, 'remote_auth_expired');
              if (e.message === 'remote_http_404') throw new HttpError(404, 'not_found');
              throw new HttpError(504, 'remote_unavailable');
            }
            if (target.stale) throw new HttpError(503, 'remote_unavailable');
            try { return sendJson(req, res, 202, { ok: true, outbox: runner.submitWindows(kind, sid, body.message) }); }
            catch (e) { throwOutbox(e); }
          }
          if (createWin) {
            runnerReady('openRemoteWindow');
            if (!remote || typeof remote.launchInfo !== 'function' || typeof remote.createWindow !== 'function') throw new HttpError(503, 'launch_unavailable');
            const body = await readJson(req, 16 * 1024);
            const kind = body.kind;
            if (kind !== 'cc' && kind !== 'ds') throw new HttpError(400, 'bad_kind');
            let info;
            try { info = await remote.launchInfo({ force: true }); }
            catch { info = { loaded: false, error: 'remote_unavailable', workspaces: [], kinds: [] }; }
            if (!info || !info.loaded || (info.error && !info.workspaces?.length)) throw new HttpError(503, 'remote_unavailable');
            if (!Array.isArray(info.kinds) || !info.kinds.includes(kind)) throw new HttpError(503, 'launch_unavailable');
            const list = Array.isArray(info.workspaces) ? info.workspaces : [];
            if (!list.length) throw new HttpError(503, 'no_workspace');
            const cwd = body.cwd === undefined || body.cwd === null ? list[0].path : body.cwd;
            if (typeof cwd !== 'string' || !cwd || cwd.length > 4096 || cwd.includes('\0')) throw new HttpError(400, 'cwd_required');
            if (typeof remote.canLaunchIn !== 'function' || !remote.canLaunchIn(kind, cwd)) throw new HttpError(403, 'cwd_not_allowed');
            try { return sendJson(req, res, 201, { ok: true, window: await runner.openRemoteWindow(kind, cwd) }); }
            catch (e) { throwOutbox(e); }
          }
          runnerReady('openWindow');
          if (typeof req.headers['content-type'] !== 'string' || !/^application\/json\b/i.test(req.headers['content-type'])) throw new HttpError(415, 'json_required');
          const body = await readJson(req, 16 * 1024);
          const fallback = runner.workspaces?.()[0]?.path || '';
          // Documented shape is {kind?, cwd?}. Older/other callers sometimes send the folder as
          // `path`; accept it only when `cwd` is absent. `{kind, cwd}` alone is the normal path.
          const requestedCwd = body.cwd === undefined || body.cwd === null
            ? (body.path === undefined || body.path === null ? fallback : body.path)
            : body.cwd;
          const cwd = normalizeRequestedCwd(requestedCwd);
          const macKind = body.kind === undefined || body.kind === null ? 'cc' : body.kind;
          if (macKind !== 'cc' && macKind !== 'ds') throw new HttpError(400, 'bad_kind');
          if (typeof cwd !== 'string' || !cwd || cwd.length > 4096 || cwd.includes('\0')) throw new HttpError(400, 'cwd_required');
          if (macKind === 'ds' && !(typeof runner.macLaunchKinds === 'function' && runner.macLaunchKinds().includes('ds'))) throw new HttpError(503, 'launch_unavailable');
          try {
            const window = macKind === 'ds' ? await runner.openWindow(cwd, 'ds') : await runner.openWindow(cwd);
            return sendJson(req, res, 200, { ok: true, window });
          }
          catch (e) { throwOutbox(e); }
        }
        if (p === '/api/windows/mac' || p === '/api/windows/win') throw new HttpError(405, 'method_not_allowed');
        if (p === '/api/voice/status') return sendJson(req, res, 200, { ...voice.status(), inbox: voiceInbox.counts() });
        if (p === '/api/voice/inbox') {
          const speaker = url.searchParams.get('speaker');
          if (speaker !== null && !['you', 'claude', 'note'].includes(speaker)) throw new HttpError(400, 'bad_speaker');
          const callId = url.searchParams.get('call');
          if (callId !== null && !/^c_[0-9a-f]{8,24}$/.test(callId)) throw new HttpError(400, 'bad_call');
          const rawLimit = url.searchParams.get('limit');
          const limit = rawLimit === null ? 1000 : Number(rawLimit);
          if (!Number.isFinite(limit) || limit < 1) throw new HttpError(400, 'bad_limit');
          return sendJson(req, res, 200, { ok: true, entries: voiceInbox.list({ limit, speaker: speaker || null, callId: callId || null }), total: voiceInbox.count });
        }
        const voiceAudioMatch = /^\/api\/voice\/audio\/(v_[0-9a-f]{16})$/.exec(p);
        if (voiceAudioMatch) {
          const asset = voiceInbox.audioFile(voiceAudioMatch[1]);
          if (!asset) throw new HttpError(404, 'not_found');
          let st; try { st = fs.statSync(asset.file); } catch { throw new HttpError(404, 'not_found'); }
          // Deleted recordings must stop being served at once, including copies already cached by a phone browser.
          res.writeHead(200, { 'Content-Type': asset.mime, 'Content-Length': st.size, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
          if (m === 'HEAD') return res.end();
          return fs.createReadStream(asset.file).pipe(res);
        }
        if (p.startsWith('/api/voice/')) throw new HttpError(404, 'not_found');
        if (p === '/api/overview') {
          await vault.refresh();
          if (runner?.refreshWindows) { try { await runner.refreshWindows(); } catch {} }
          const ov = buildOverview(vault, remote, { localExtra: runner?.pendingWindows?.() || [] });
          for (const c of ov.conversations) {
            if (c.source === 'mac' && c.live) c.managed = !!runner?.isManaged?.(c.id);
            c.title = titles.apply(c.key, c.title);
            c.titleCustom = titles.isCustom(c.key);
          }
          const workspaces = typeof runner?.workspaces === 'function' ? runner.workspaces() : [];
          let winLaunch = { available: false, reason: 'native_window_creation_unavailable', workspaces: [], kinds: [] };
          if (remote && typeof remote.launchInfo === 'function') {
            let info = null; try { info = await remote.launchInfo(); } catch { /* shown as unavailable below */ }
            const kinds = Array.isArray(info?.kinds) ? info.kinds.filter(k => k === 'cc' || k === 'ds') : [];
            const winWs = Array.isArray(info?.workspaces) ? info.workspaces : [];
            const available = !!(info?.loaded && kinds.length && winWs.length);
            let reason = null;
            if (!available) {
              if (!info?.loaded) reason = info?.error ? 'remote_unavailable' : 'native_window_creation_unavailable';
              else if (!kinds.length || !winWs.length) reason = info?.error ? 'remote_degraded' : 'no_workspace';
              else reason = 'remote_degraded';
            }
            winLaunch = { available, kinds: available ? kinds : [], workspaces: available ? winWs : [], reason };
          }
          const macLaunch = { available: !!runner && typeof runner.openWindow === 'function' && workspaces.length > 0, workspaces };
          const macKinds = typeof runner?.macLaunchKinds === 'function' ? runner.macLaunchKinds() : ['cc'];
          // Kept omitted for Claude-only runners so older clients/tests see the
          // original payload; the browser treats a missing list as ['cc'].
          if (macKinds.includes('ds')) macLaunch.kinds = macKinds.filter(k => k === 'cc' || k === 'ds');
          ov.launch = {
            mac: macLaunch,
            win: winLaunch,
          };
          return sendJson(req, res, 200, ov);
        }
        let mt;
        if ((mt = /^\/api\/conversation\/mac\/([^/]+)\/prompt$/.exec(p))) {
          const sid = decodeURIComponent(mt[1]);
          if (!SID_RE.test(sid)) throw new HttpError(400, 'bad_session_id');
          if (runner?.refreshWindows) { try { await runner.refreshWindows(); } catch {} }
          const prompt = runner?.promptFor ? await runner.promptFor(sid) : null;
          return sendJson(req, res, 200, { ok: true, prompt: prompt || null });
        }
        if ((mt = /^\/api\/conversation\/win\/(cc|ds)\/([^/]+)\/prompt$/.exec(p))) {
          const kind = mt[1], sid = decodeURIComponent(mt[2]);
          if (!SID_RE.test(sid)) throw new HttpError(400, 'bad_session_id');
          const prompt = runner?.promptForWin ? await runner.promptForWin(kind, sid) : null;
          return sendJson(req, res, 200, { ok: true, prompt: prompt || null });
        }
        if ((mt = /^\/api\/conversation\/mac\/([^/]+)$/.exec(p))) {
          const sid = decodeURIComponent(mt[1]);
          if (!SID_RE.test(sid)) throw new HttpError(400, 'bad_session_id');
          await vault.refresh({ force: true });
          if (runner?.refreshWindows) { try { await runner.refreshWindows(); } catch {} }
          const conv = vault.getConversation(sid) || (runner?.windowConversation?.(sid)?.pid ? runner.windowConversation(sid) : null);
          if (!conv) throw new HttpError(404, 'not_found');
          const full = parseFull(url.searchParams);
          const v = url.searchParams.get('v');
          const outbox = runner ? runner.stateFor(`mac:${sid}`) : null;
          const queue = runner && typeof runner.queueFor === 'function' ? runner.queueFor(`mac:${sid}`) : null;
          if (v && v === conv.version && !full.length) return sendJson(req, res, 200, { unchanged: true, version: conv.version, outbox, ...(queue ? { queue } : {}) });
          const payload = projectConversation(conv, { full });
          payload.mediaBase = '/api/media/';
          payload.outbox = outbox;
          if (queue) payload.queue = queue;
          payload.write = macWrite(conv);
          payload.control = macControl(conv);
          payload.title = titles.apply(payload.key, payload.title);
          payload.titleCustom = titles.isCustom(payload.key);
          return sendConversation(req, res, payload, conv, { v, wantsDelta: !full.length && url.searchParams.get('delta') === '1', fullOutputs: full.length > 0 });
        }
        if ((mt = /^\/api\/conversation\/win\/(cc|ds)\/([^/]+)$/.exec(p))) {
          const kind = mt[1], sid = decodeURIComponent(mt[2]);
          if (!SID_RE.test(sid)) throw new HttpError(400, 'bad_session_id');
          let conv;
          try { conv = await remote.getConversation(kind, sid); }
          catch (e) { if (e.code === 'remote_auth_expired') throw new HttpError(502, 'remote_auth_expired'); throw new HttpError(504, 'remote_unavailable'); }
          const full = parseFull(url.searchParams);
          const v = url.searchParams.get('v');
          const outbox = runner ? runner.stateFor(`win:${kind}:${sid}`) : null;
          const queue = runner && typeof runner.queueFor === 'function' ? runner.queueFor(`win:${kind}:${sid}`) : null;
          if (v && v === conv.version && !full.length) return sendJson(req, res, 200, { unchanged: true, version: conv.version, outbox, ...(queue ? { queue } : {}) });
          const payload = projectConversation(conv, { full });
          payload.outbox = outbox;
          if (queue) payload.queue = queue;
          payload.write = winWrite(conv);
          payload.control = winControl(kind, conv);
          payload.title = titles.apply(payload.key, payload.title);
          payload.titleCustom = titles.isCustom(payload.key);
          return sendConversation(req, res, payload, conv, { v, wantsDelta: !full.length && url.searchParams.get('delta') === '1', fullOutputs: full.length > 0 });
        }
        if ((mt = /^\/api\/conversation\/web\/([^/]+)$/.exec(p))) {
          const sid = decodeURIComponent(mt[1]);
          if (!SID_RE.test(sid)) throw new HttpError(400, 'bad_session_id');
          let conv;
          try { conv = await remote.getConversation('web', sid); }
          catch (e) { if (e.code === 'remote_auth_expired') throw new HttpError(502, 'remote_auth_expired'); throw new HttpError(504, 'remote_unavailable'); }
          const full = parseFull(url.searchParams);
          const v = url.searchParams.get('v');
          if (v && v === conv.version && !full.length) return sendJson(req, res, 200, { unchanged: true, version: conv.version });
          const webPayload = projectConversation(conv, { full });
          webPayload.title = titles.apply(webPayload.key, webPayload.title);
          webPayload.titleCustom = titles.isCustom(webPayload.key);
          return sendConversation(req, res, webPayload, conv, { v, wantsDelta: !full.length && url.searchParams.get('delta') === '1', fullOutputs: full.length > 0 });
        }
        if ((mt = /^\/api\/media\/([a-f0-9]{24})$/.exec(p))) {
          const asset = locateAsset(assetsDir, mt[1]);
          if (!asset) throw new HttpError(404, 'not_found');
          const st = fs.statSync(asset.path);
          res.writeHead(200, {
            'Content-Type': asset.mime, 'Content-Length': st.size, 'Cache-Control': 'private, max-age=604800, immutable',
            'ETag': `"${mt[1]}"`, 'X-Content-Type-Options': 'nosniff',
          });
          if (m === 'HEAD') return res.end();
          return fs.createReadStream(asset.path).pipe(res);
        }
        throw new HttpError(404, 'not_found');
      }

      if (m !== 'GET' && m !== 'HEAD') throw new HttpError(405, 'method_not_allowed');
      if (p === '/' || p === '/index.html') {
        baseHeaders(res, true);
        res.setHeader('Cache-Control', 'no-store');
        const file = path.join(root, 'public', authed(req) ? 'index.html' : 'login.html');
        const buf = fs.readFileSync(file);
        res.writeHead(200, { 'Content-Type': MIME['.html'], 'Content-Length': buf.length });
        return res.end(m === 'HEAD' ? undefined : buf);
      }
      if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }
      if (p === '/favicon.svg') return serveStatic(req, res, 'favicon.svg');
      if (p === '/manifest.webmanifest') { authed(req); return serveStatic(req, res, 'manifest.webmanifest'); }
      // Notification-only service worker. It must live at the origin root to control "/" and, like the other static assets, carries no data.
      if (p === '/sw.js') return serveStatic(req, res, 'sw.js');
      if (/^\/(assets|vendor)\/[A-Za-z0-9._\/-]+$/.test(p)) {
        // /vendor/x is an alias for /assets/vendor/x to keep URLs tidy.
        const rel = p.startsWith('/vendor/') ? `vendor/${p.slice('/vendor/'.length)}` : p.slice(1).replace(/^assets\/vendor\//, 'vendor/');
        if (serveStatic(req, res, rel, { allowMissing: true })) return;
      }
      throw new HttpError(404, 'not_found');
    } catch (e) {
      if (res.headersSent) { try { res.end(); } catch {} return; }
      if (e instanceof HttpError) {
        if (e.extra?.close) { res.shouldKeepAlive = false; res.setHeader('Connection', 'close'); }
        if (p.startsWith('/api/')) return sendJson(req, res, e.status, { error: e.code, ...e.extra });
        baseHeaders(res, true); res.writeHead(e.status, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end(e.status === 404 ? 'Not found' : 'Error');
      }
      console.error(`[claude-desk] ${m} ${p} failed: ${String(e?.code || e?.name || 'internal')}`);
      if (p.startsWith('/api/')) return sendJson(req, res, 500, { error: 'internal_error' });
      baseHeaders(res, true); res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Internal error');
    }
  };

  // sendJson yields while compressing; surface a rejected handler as a clean 500
  // instead of an unhandled rejection.
  const server = http.createServer((req, res) => {
    handler(req, res).catch((e) => {
      console.error(`[claude-desk] request failed: ${String(e?.code || e?.name || 'internal')}`);
      try { if (!res.headersSent) { baseHeaders(res); res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Internal error'); } else res.end(); } catch { /* socket already gone */ }
    });
  });
  server.requestTimeout = 60000;
  server.headersTimeout = 30000;

  // Opt-in DeskLink native bridge (P2): dormant unless the caller explicitly
  // passes a native configuration resolved from DESKLINK_NATIVE_SOCKET. It is a
  // separate Unix-domain socket, never reachable through the HTTP handler or a
  // tunnel, and it reuses this same vault/remote/runner/titles closure through
  // in-process calls to the existing handler. No public HTTP route is added.
  let nativeBridge = null;
  if (native) {
    nativeBridge = createNativeBridge({
      socketPath: native.socketPath,
      tokenFile: native.tokenFile ?? null,
      tokenHash: native.tokenHash ?? null,
      invoke: createInProcessHttpInvoke({ handler, tokens }),
      scopes: native.scopes || ['console'],
      queueFor: (key) => (runner && typeof runner.queueFor === 'function' ? runner.queueFor(key) : []),
      ...(native.maxFrameBytes !== undefined ? { maxFrameBytes: native.maxFrameBytes } : {}),
      ...(native.authTimeoutMs !== undefined ? { authTimeoutMs: native.authTimeoutMs } : {}),
      ...(native.minIntervalMs !== undefined ? { minIntervalMs: native.minIntervalMs } : {}),
      ...(native.defaultIntervalMs !== undefined ? { defaultIntervalMs: native.defaultIntervalMs } : {}),
      ...(native.maxIntervalMs !== undefined ? { maxIntervalMs: native.maxIntervalMs } : {}),
      ...(native.maxBackoffMs !== undefined ? { maxBackoffMs: native.maxBackoffMs } : {}),
      ...(typeof native.logger === 'function' ? { logger: native.logger } : {}),
    });
  }
  const startNative = async () => {
    if (!nativeBridge) { const e = new Error('native_disabled'); e.code = 'native_disabled'; throw e; }
    return await nativeBridge.start();
  };

  if (remotePollMs > 0) {
    const timer = setInterval(async () => {
      try { await remote.refreshLists(); saveSnapshot(); remote.warmLiveModels?.(); } catch { /* health is reported via overview */ }
    }, remotePollMs);
    timer.unref?.();
    timers.push(timer);
  }

  const start = (port, host = '127.0.0.1') => new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => { server.off('error', reject); resolve(server.address()); });
  });
  const close = async () => {
    try { await nativeBridge?.close(); } catch { /* native listener is best-effort on shutdown */ }
    try { voice?.close?.(); } catch { /* voice children are best-effort on shutdown */ }
    runner?.shutdown?.();
    // Mirror the latest in-memory projections before exit; large live sessions
    // coalesce these cache writes during normal operation.
    try { for (const v of vault?.vaults || [vault]) v?.persistDirty?.(); } catch { /* cache is best-effort */ }
    for (const t of timers) clearInterval(t);
    await new Promise((resolve) => server.close(() => resolve()));
    server.closeAllConnections?.();
  };
  return { server, vault, remote, outbox: runner, titles, tokens, throttle, start, close, handler, native: nativeBridge, startNative, voice };
}

const invalidSecrets = (detail) => Object.assign(new Error(`config/secrets.json ${detail}. Re-run "npm run setup -- --force" to create a valid file.`), { code: 'secrets_invalid' });

export async function loadSecrets(root = ROOT) {
  const file = path.join(root, 'config', 'secrets.json');
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (e) {
    // A plain ENOENT gives a first-time user nothing to act on; name the fix instead.
    if (e.code === 'ENOENT') throw Object.assign(new Error('config/secrets.json not found. Run "npm run setup" to create it.'), { code: 'secrets_missing' });
    throw e;
  }
  let s;
  try { s = JSON.parse(raw); } catch { throw invalidSecrets('is not valid JSON'); }
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw invalidSecrets('must contain a JSON object');
  if (typeof s.passHash !== 'string' || !s.passHash || typeof s.sessionSecret !== 'string' || s.sessionSecret.length < 32) {
    throw invalidSecrets('needs a passHash and a sessionSecret of at least 32 characters');
  }
  return { ...s, remoteBaseUrl: process.env.CW_BASE_URL || s.remoteBaseUrl || DEFAULT_REMOTE };
}

export async function main() {
  const root = ROOT;
  // Native bridge is opt-in: absent DESKLINK_NATIVE_SOCKET this is null and nothing below changes.
  const nativeConfig = nativeConfigFromEnv(process.env);
  const secrets = await loadSecrets(root);
  const port = Number(process.env.PORT || secrets.port || 8787);
  const host = process.env.HOST || '127.0.0.1';
  const ccVault = new LocalVault({ cacheDir: path.join(root, 'data', 'cache', 'local'), assetsDir: path.join(root, 'data', 'assets') });
  const dshVault = new DshVault();
  const vault = new CombinedMacVault([ccVault, dshVault]);
  const t0 = Date.now();
  await vault.init();
  const remote = new RemoteWindows({ baseUrl: secrets.remoteBaseUrl, cookie: secrets.remoteCookie || '' });
  const snap = path.join(root, 'data', 'cache', 'remote', 'list-snapshot.json');
  try { if (fs.existsSync(snap)) remote.importLists(JSON.parse(fs.readFileSync(snap, 'utf8'))); } catch {}
  const desk = await createDesk({ root, secrets, vault, remote, native: nativeConfig });
  // run one more scan so the initial remote snapshot is persisted
  await remote.refreshLists();
  try { fs.mkdirSync(path.dirname(snap), { recursive: true, mode: 0o700 }); fs.writeFileSync(snap, JSON.stringify(remote.exportLists()), { mode: 0o600 }); } catch {}
  await desk.start(port, host);
  if (nativeConfig) {
    await desk.startNative();
    console.error(`[claude-desk] native adapter listening on unix socket ${nativeConfig.socketPath}`);
  }
  const local = vault.listMeta();
  console.error(`[claude-desk] ready http://${host}:${port} | mac.cc=${local.filter(x => x.kind !== 'ds').length} mac.ds=${local.filter(x => x.kind === 'ds').length} live=${local.filter(x => x.live).length} | win.cc=${remote.lists.cc.length} win.ds=${remote.lists.ds.length} web=${remote.lists.web.length} remote=${remote.error || 'ok'} | init=${Date.now() - t0}ms`);
  const stop = async () => { await desk.close(); process.exit(0); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
  return desk;
}
