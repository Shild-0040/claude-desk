// DeskLink native adapter (P2) — opt-in, in-process, Unix-domain-socket only.
//
// This module is deliberately independent of the HTTP listener: it never opens
// a TCP port and is never mounted on the browser router. When explicitly
// enabled by the operator, createDesk() hands it the *existing* closures by way
// of an in-process invoke function that calls the same handler/instances the
// browser uses. There is no second vault, remote, MacOutbox or TitleStore.
//
// Wire format: NDJSON over a private Unix socket.
//   request : {"v":1,"id":"1","method":"...","params":{...}}
//   response: {"v":1,"id":"1","ok":true,"result":...}
//             {"v":1,"id":"1","ok":false,"error":{"code","message","backend"?,"retryable"}}
//   event   : {"v":1,"event":"...","seq":N,"data":{...}}
// A raw Unix socket has no HTTP headers, so the per-install capability is sent
// in the first request frame: method "auth", params {"capability":"..."}.
// It is compared in constant time against the configured hash/token file and
// is never logged.
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable, Writable } from 'node:stream';

export const NATIVE_PROTOCOL_VERSION = 1;
export const DEFAULT_MAX_FRAME_BYTES = 16 * 1024 * 1024; // 16 MiB per NDJSON frame
export const DEFAULT_MAX_OUTBOUND_BYTES = 16 * 1024 * 1024; // buffered outbound data per stream
export const NATIVE_SCOPE = 'console';
const SID_RE = /^[A-Za-z0-9._-]{1,128}$/;
const MEDIA_ID_RE = /^[a-f0-9]{24}$/;
const MIN_TOKEN_CHARS = 32;
const MAX_TOKEN_CHARS = 1024;

// ───────────────────────────── configuration ─────────────────────────────

export class NativeConfigError extends Error {
  constructor(code) { super(code); this.code = code; }
}

function expandHome(p) {
  if (typeof p !== 'string') return p;
  if (p === '~') return process.env.HOME || p;
  if (p.startsWith('~/')) return path.join(process.env.HOME || '~', p.slice(2));
  return p;
}

/** Resolve opt-in settings from the environment. Returns null when disabled (the default). */
export function nativeConfigFromEnv(env = process.env) {
  const rawSocket = typeof env?.DESKLINK_NATIVE_SOCKET === 'string' ? env.DESKLINK_NATIVE_SOCKET.trim() : '';
  if (!rawSocket) return null;
  const socketPath = path.resolve(expandHome(rawSocket));
  const rawHash = typeof env.DESKLINK_NATIVE_TOKEN_SHA256 === 'string' ? env.DESKLINK_NATIVE_TOKEN_SHA256.trim() : '';
  const rawTokenFile = typeof env.DESKLINK_NATIVE_TOKEN_FILE === 'string' ? env.DESKLINK_NATIVE_TOKEN_FILE.trim() : '';
  if (rawHash && rawTokenFile) throw new NativeConfigError('ambiguous_token_configuration');
  if (rawHash) {
    if (!/^[a-fA-F0-9]{64}$/.test(rawHash)) throw new NativeConfigError('invalid_token_hash');
    return { socketPath, tokenHash: rawHash.toLowerCase() };
  }
  const tokenFile = rawTokenFile ? path.resolve(expandHome(rawTokenFile)) : `${socketPath}.token`;
  return { socketPath, tokenFile };
}

// ───────────────────────────── private filesystem ─────────────────────────────

function ownUid(st) {
  return typeof process.getuid !== 'function' || st.uid === process.getuid();
}

function ensurePrivateDir(dir) {
  let st = null;
  try { st = fs.lstatSync(dir); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (!st) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(dir, 0o700); } catch { /* checked below */ }
    st = fs.lstatSync(dir);
  }
  if (st.isSymbolicLink() || !st.isDirectory()) throw new NativeConfigError('insecure_directory');
  if (!ownUid(st) || (st.mode & 0o077) !== 0 || (st.mode & 0o700) !== 0o700) throw new NativeConfigError('insecure_directory');
}

function validateTokenFile(st) {
  if (st.isSymbolicLink() || !st.isFile()) throw new NativeConfigError('insecure_token_file');
  if (!ownUid(st) || (st.mode & 0o077) !== 0 || (st.mode & 0o400) === 0) throw new NativeConfigError('insecure_token_file');
}

function tokenFromFile(file) {
  let st;
  try { st = fs.lstatSync(file); } catch (e) { throw new NativeConfigError(e.code === 'ENOENT' ? 'token_file_missing' : 'token_file_unreadable'); }
  validateTokenFile(st);
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { throw new NativeConfigError('token_file_unreadable'); }
  const token = raw.replace(/[\r\n]+$/g, '');
  if (token.length < MIN_TOKEN_CHARS || token.length > MAX_TOKEN_CHARS || /\s/.test(token)) throw new NativeConfigError('invalid_token_file');
  return token;
}

/** Create the per-install random capability file (mode 0600) when absent; reuse it when present. */
function ensureTokenFile(file) {
  ensurePrivateDir(path.dirname(file));
  let st = null;
  try { st = fs.lstatSync(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (!st) {
    const token = crypto.randomBytes(32).toString('base64url'); // 256-bit capability
    try {
      fs.writeFileSync(file, `${token}\n`, { mode: 0o600, flag: 'wx' });
      fs.chmodSync(file, 0o600);
    } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  return sha256(tokenFromFile(file));
}

function sha256(value) { return crypto.createHash('sha256').update(String(value), 'utf8').digest(); }

function hashFromConfig(tokenHash) {
  const hex = typeof tokenHash === 'string' ? tokenHash.trim().toLowerCase() : '';
  if (!/^[a-f0-9]{64}$/.test(hex)) throw new NativeConfigError('invalid_token_hash');
  return Buffer.from(hex, 'hex');
}

async function prepareSocketPath(socketPath) {
  let st;
  try { st = fs.lstatSync(socketPath); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
  if (!st.isSocket()) throw new NativeConfigError('socket_path_not_a_socket');
  const active = await new Promise((resolve) => {
    const probe = net.connect({ path: socketPath });
    let done = false;
    const finish = (v) => { if (done) return; done = true; try { probe.destroy(); } catch {} resolve(v); };
    probe.once('connect', () => finish(true));
    probe.once('error', () => finish(false));
    probe.setTimeout(750, () => finish(false));
  });
  if (active) throw new NativeConfigError('socket_already_in_use');
  try { fs.unlinkSync(socketPath); } catch (e) { if (e.code !== 'ENOENT') throw e; }
}

// ───────────────────────────── in-process HTTP invoke ─────────────────────────────

class CaptureResponse extends Writable {
  constructor() {
    super();
    this.statusCode = 200;
    this.headers = Object.create(null);
    this.headersSent = false;
    this.shouldKeepAlive = false;
    this._chunks = [];
  }
  setHeader(name, value) { this.headers[String(name).toLowerCase()] = value; }
  getHeader(name) { return this.headers[String(name).toLowerCase()]; }
  removeHeader(name) { delete this.headers[String(name).toLowerCase()]; }
  hasHeader(name) { return String(name).toLowerCase() in this.headers; }
  writeHead(status, reasonOrHeaders, maybeHeaders) {
    this.statusCode = status;
    this.headersSent = true;
    const hs = reasonOrHeaders && typeof reasonOrHeaders === 'object' ? reasonOrHeaders : maybeHeaders;
    if (hs && typeof hs === 'object') for (const [k, v] of Object.entries(hs)) if (v !== undefined) this.headers[String(k).toLowerCase()] = v;
    return this;
  }
  _write(chunk, encoding, callback) {
    try { this._chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding)); callback(); }
    catch (e) { callback(e); }
  }
}

/**
 * Drive the existing createDesk handler in-process with a synthetic request and
 * capture its response. Authentication uses a signed session minted in memory
 * by the same SessionTokens instance; nothing is read from config/secrets.json
 * and no browser cookie is consulted. No TCP/UDP socket is involved.
 */
export function createInProcessHttpInvoke({ handler, tokens } = {}) {
  if (typeof handler !== 'function') throw new TypeError('createInProcessHttpInvoke requires handler');
  if (!tokens || typeof tokens.issue !== 'function') throw new TypeError('createInProcessHttpInvoke requires tokens');
  let internalSession = null;
  // A browser signs in again when its cookie expires. The in-process adapter
  // has no browser, so it mints a fresh session before an expired/revoked one
  // would make every native method fail as not_authorized.
  const session = () => {
    if (!internalSession || (typeof tokens.verify === 'function' && !tokens.verify(internalSession))) {
      internalSession = tokens.issue();
    }
    return internalSession;
  };
  return async function invoke(method, urlPath, jsonBody) {
    const bodyBuf = jsonBody === undefined ? null : Buffer.from(JSON.stringify(jsonBody ?? {}), 'utf8');
    const req = Readable.from(bodyBuf ? [bodyBuf] : []);
    req.method = method;
    req.url = urlPath;
    req.headers = {
      host: 'localhost', cookie: `cd_session=${session()}`, 'x-claude-desk': 'send',
      'content-type': 'application/json', 'accept-encoding': 'identity',
    };
    if (bodyBuf) req.headers['content-length'] = String(bodyBuf.length);
    req.socket = { remoteAddress: '127.0.0.1' };
    const res = new CaptureResponse();
    return await new Promise((resolve, reject) => {
      let settled = false;
      const fail = (e) => { if (settled) return; settled = true; reject(e); };
      res.once('finish', () => {
        if (settled) return; settled = true;
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(res._chunks) });
      });
      res.once('error', fail);
      req.once('error', fail);
      Promise.resolve().then(() => handler(req, res)).catch(fail);
    });
  };
}

// ───────────────────────────── wire helpers ─────────────────────────────

class NativeError extends Error {
  constructor(code, message, { retryable = false, backend = null } = {}) {
    super(message);
    this.native = { code, message, ...(backend ? { backend } : {}), retryable: !!retryable };
  }
}

const invalid = (message) => new NativeError('invalid_params', message);

function toBuffer(body) {
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  return Buffer.alloc(0);
}

function responseHeader(res, name) {
  const want = String(name).toLowerCase();
  const h = res?.headers;
  if (!h) return '';
  if (typeof h.get === 'function') return h.get(want) || '';
  if (typeof h === 'object') {
    for (const [k, v] of Object.entries(h)) if (k.toLowerCase() === want) return Array.isArray(v) ? v.join(', ') : String(v ?? '');
  }
  return '';
}

/** Map a backend HTTP failure to the stable native error enum (§2 of BRIDGE.md). */
export function mapBackendFailure(status, body) {
  let parsed = null;
  try { parsed = JSON.parse(toBuffer(body).toString('utf8')); } catch { /* non-JSON */ }
  const backendError = parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.error === 'string' && parsed.error ? parsed.error : null;
  if (!backendError) {
    return { code: 'backend_error', message: 'invalid_response', backend: { httpStatus: status, error: 'invalid_response' }, retryable: false };
  }
  let code;
  if (status === 400 || status === 415) code = 'invalid_params';
  else if (status === 401) code = 'not_authorized';
  else if (status === 403) code = 'forbidden';
  else if (status === 404) code = 'not_found';
  else if (status === 409) code = 'conflict';
  else if (status === 413) code = 'too_large';
  else if (status === 429) code = 'rate_limited';
  else if (status === 405 || status === 501) code = 'unsupported';
  else if (status === 502 || status === 503) code = 'backend_unavailable';
  else if (status === 504) code = 'backend_timeout';
  else code = 'backend_error';
  return { code, message: backendError, backend: { httpStatus: status, error: backendError }, retryable: status === 429 || status === 502 || status === 503 || status === 504 };
}

// ───────────────────────────── keys ─────────────────────────────

/** Parse mac:<sid> | win:cc:<sid> | win:ds:<sid> | web:<sid>; null when invalid. */
export function parseNativeKey(key) {
  if (typeof key !== 'string' || key.length > 140) return null;
  let m = /^mac:([A-Za-z0-9._-]{1,128})$/.exec(key);
  if (m && SID_RE.test(m[1])) return { key, source: 'mac', kind: null, sid: m[1] };
  m = /^win:(cc|ds):([A-Za-z0-9._-]{1,128})$/.exec(key);
  if (m && SID_RE.test(m[2])) return { key, source: 'win', kind: m[1], sid: m[2] };
  m = /^web:([A-Za-z0-9._-]{1,128})$/.exec(key);
  if (m && SID_RE.test(m[1])) return { key, source: 'web', kind: 'web', sid: m[1] };
  return null;
}

function conversationPath(k) {
  if (k.source === 'mac') return `/api/conversation/mac/${encodeURIComponent(k.sid)}`;
  if (k.source === 'win') return `/api/conversation/win/${k.kind}/${encodeURIComponent(k.sid)}`;
  return `/api/conversation/web/${encodeURIComponent(k.sid)}`;
}

// ───────────────────────────── event snapshot comparisons ─────────────────────────────

// buildOverview stamps generatedAt/lastSuccess/latencyMs on every poll. Those
// are transport timing, not catalogue changes, so they must not wake clients.
function overviewFingerprint(ov) {
  try {
    if (!ov || typeof ov !== 'object') return JSON.stringify(ov);
    const copy = { ...ov };
    delete copy.generatedAt;
    if (Array.isArray(copy.devices)) {
      copy.devices = copy.devices.map((d) => {
        if (!d || typeof d !== 'object') return d;
        const out = { ...d };
        if (out.sync && typeof out.sync === 'object') out.sync = { state: out.sync.state, cached: !!out.sync.cached, error: out.sync.error ?? null };
        return out;
      });
    }
    return JSON.stringify(copy);
  } catch { return ''; }
}

function errorForEvent(err) {
  const e = err && typeof err === 'object' ? err : {};
  return {
    code: typeof e.code === 'string' ? e.code : 'backend_error',
    message: typeof e.message === 'string' ? e.message : 'backend_error',
    retryable: !!e.retryable,
  };
}

// ───────────────────────────── bridge factory ─────────────────────────────

export function createNativeBridge({
  socketPath, tokenFile = null, tokenHash = null, invoke, scopes = [NATIVE_SCOPE], queueFor = null,
  maxFrameBytes = DEFAULT_MAX_FRAME_BYTES, maxOutboundBytes = DEFAULT_MAX_OUTBOUND_BYTES, authTimeoutMs = 5000,
  defaultIntervalMs = 1000, minIntervalMs = 500, maxIntervalMs = 60000, maxBackoffMs = 30000,
  maxSubscriptionsPerStream = 16, maxSubscriptions = 128, maxKeysPerSubscription = 64,
  logger = null,
} = {}) {
  if (typeof socketPath !== 'string' || !socketPath || !path.isAbsolute(socketPath)) throw new NativeConfigError('invalid_socket_path');
  if (typeof invoke !== 'function') throw new TypeError('createNativeBridge requires invoke');
  if (!Array.isArray(scopes) || scopes.some((s) => typeof s !== 'string')) throw new NativeConfigError('invalid_scopes');
  if (tokenFile && tokenHash) throw new NativeConfigError('ambiguous_token_configuration');
  if (!tokenFile && !tokenHash) throw new NativeConfigError('missing_token_configuration');
  if (!(maxFrameBytes > 0)) throw new NativeConfigError('invalid_max_frame_bytes');
  if (!Number.isFinite(maxOutboundBytes) || !(maxOutboundBytes > 0)) throw new NativeConfigError('invalid_max_outbound_bytes');
  const maxOutboundFrameBytes = Math.min(maxOutboundBytes, DEFAULT_MAX_FRAME_BYTES);
  const grantScopes = Object.freeze([...scopes]);
  const tokenFileMode = !!tokenFile;
  const tokenFilePath = tokenFileMode ? tokenFile : null;
  let server = null;
  let boundIdentity = null; // {dev, ino} of the socket inode this instance actually bound
  let started = false;
  let closing = false;
  let tokenDigest = tokenFileMode ? null : hashFromConfig(tokenHash);
  const sockets = new Set();
  const streams = new Set();

  const log = (entry) => { if (typeof logger === 'function') { try { logger(entry); } catch { /* logging must never affect the bridge */ } } };

  // ── backend invocation ──
  async function callHttp(method, urlPath, jsonBody) {
    let res;
    try { res = await invoke(method, urlPath, jsonBody); }
    catch (e) {
      const timeout = e?.code === 'ETIMEDOUT' || e?.name === 'TimeoutError';
      throw new NativeError(timeout ? 'backend_timeout' : 'backend_unavailable', timeout ? 'backend_timeout' : 'backend_unavailable', { retryable: true });
    }
    if (!res || typeof res.status !== 'number') throw new NativeError('backend_error', 'invalid_response', { backend: { httpStatus: 0, error: 'invalid_response' } });
    return res;
  }
  function throwBackendFailure(res) {
    const mapped = mapBackendFailure(res.status, res.body);
    throw new NativeError(mapped.code, mapped.message, { retryable: mapped.retryable, backend: mapped.backend });
  }
  async function callJson(method, urlPath, jsonBody, expectedStatus) {
    const res = await callHttp(method, urlPath, jsonBody);
    if (res.status < 200 || res.status >= 300) throwBackendFailure(res);
    if (res.status !== expectedStatus) throw new NativeError('backend_error', 'unexpected_status', { backend: { httpStatus: res.status, error: 'unexpected_status' } });
    let data;
    try { data = JSON.parse(toBuffer(res.body).toString('utf8')); } catch { throw new NativeError('backend_error', 'invalid_response', { backend: { httpStatus: res.status, error: 'invalid_response' } }); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new NativeError('backend_error', 'invalid_response', { backend: { httpStatus: res.status, error: 'invalid_response' } });
    return data;
  }

  // ── parameter helpers ──
  function keyOf(params, allowedSources) {
    const k = parseNativeKey(params.key);
    if (!k) throw invalid('invalid_key');
    if (allowedSources && !allowedSources.includes(k.source)) throw invalid('unsupported_key');
    return k;
  }

  // ── event hub (instance-wide coalesced polling) ──
  const hubSubs = new Set();
  let hubTimer = null;
  let hubTicking = false;
  let hubClosed = false;

  function hubSchedule() {
    if (hubClosed || hubTicking) return;
    if (hubTimer) { clearTimeout(hubTimer); hubTimer = null; }
    let earliest = Infinity;
    for (const s of hubSubs) {
      if (s.closed) continue;
      const at = Number.isFinite(s.nextDue) ? s.nextDue : 0;
      if (at < earliest) earliest = at;
    }
    if (!Number.isFinite(earliest)) return;
    hubTimer = setTimeout(() => { hubTimer = null; hubTick(); }, Math.max(0, earliest - Date.now()));
    hubTimer.unref?.();
  }
  function hubAdd(sub) {
    if (hubClosed || sub.closed) return;
    sub.nextDue = 0;
    hubSubs.add(sub);
    hubSchedule();
  }
  function hubRemove(sub) {
    sub.closed = true;
    hubSubs.delete(sub);
    if (!hubClosed && !hubTicking) hubSchedule();
  }
  function hubTick() {
    if (hubClosed || hubTicking) return;
    const now = Date.now();
    const due = [...hubSubs].filter((s) => !s.closed && s.nextDue <= now);
    if (!due.length) { hubSchedule(); return; }
    hubTicking = true;
    // One poll per unique key and one overview per tick, shared by every due subscription.
    const planned = new Map();
    for (const s of due) {
      for (const key of s.keys) {
        if (!planned.has(key)) planned.set(key, { versions: new Set() });
        const v = s.lastVersion.has(key) ? s.lastVersion.get(key) : null;
        planned.get(key).versions.add(typeof v === 'string' && v.length ? v : null);
      }
    }
    const wrap = (fn) => {
      let p = null;
      return () => {
        if (!p) p = Promise.resolve().then(fn).then((data) => ({ ok: true, data }), (err) => ({ ok: false, error: err instanceof NativeError ? err.native : { code: 'backend_error', message: 'internal_error', retryable: false } }));
        return p;
      };
    };
    const overview = wrap(() => callJson('GET', '/api/overview', undefined, 200));
    const keyGetters = new Map();
    for (const [key, plan] of planned) {
      const parsed = parseNativeKey(key);
      const versions = [...plan.versions];
      // Conditional polling only when every due subscriber knows the same opaque version.
      const conditional = versions.length === 1 && typeof versions[0] === 'string';
      const url = conversationPath(parsed) + (conditional ? `?v=${encodeURIComponent(versions[0])}` : '');
      keyGetters.set(key, wrap(() => callJson('GET', url, undefined, 200)));
    }
    Promise.allSettled(due.map((s) => hubPollSub(s, overview, keyGetters))).finally(() => {
      hubTicking = false;
      if (!hubClosed) hubSchedule();
    });
  }

  async function hubPollSub(sub, overview, keyGetters) {
    let hadError = false;
    const report = (err) => {
      const e = errorForEvent(err);
      const sig = `${e.code}\n${e.message}`;
      if (sub.lastErrorSig === sig) return;
      sub.lastErrorSig = sig;
      emitEvent(sub.stream, 'subscription.error', { subscriptionId: sub.id, error: e });
    };
    try {
      if (sub.includeOverview) {
        const r = await overview();
        if (sub.closed) return;
        if (r.ok) {
          const fp = overviewFingerprint(r.data);
          if (!sub.overviewSeen || fp !== sub.overviewFp) {
            emitEvent(sub.stream, 'desk.overview.changed', { overview: r.data });
            sub.overviewSeen = true; sub.overviewFp = fp;
          }
        } else { hadError = true; report(r.error); }
      }
      for (const key of sub.keys) {
        if (sub.closed) return;
        const r = await keyGetters.get(key)();
        if (sub.closed) return;
        if (!r.ok) {
          if (r.error.code === 'not_found') {
            // Only a key that was previously present can be removed. 502/504/stale are not removals.
            if (sub.seen.has(key)) {
              emitEvent(sub.stream, 'conversation.removed', { key });
              sub.seen.delete(key); sub.lastVersion.delete(key); sub.queueSeen.delete(key);
              sub.queueSig.delete(key); sub.detailSig.delete(key);
            }
          } else { hadError = true; report(r.error); }
          continue;
        }
        const data = r.data;
        if (!data || typeof data !== 'object' || Array.isArray(data)) { hadError = true; report({ code: 'backend_error', message: 'invalid_response', retryable: false }); continue; }
        const isWeb = key.startsWith('web:');
        const version = typeof data.version === 'string' ? data.version : null;
        if (data.unchanged === true) {
          if (version !== null) sub.lastVersion.set(key, version);
          if (!isWeb && sub.seen.has(key)) queueChanged(sub, key, version, data.outbox ?? null, Array.isArray(data.queue) ? data.queue : []);
          continue;
        }
        const prevSeen = sub.seen.has(key);
        const prevVersion = sub.lastVersion.has(key) ? sub.lastVersion.get(key) : null;
        let changed = false;
        let detailSig = null;
        if (!prevSeen) changed = true;
        else if (version !== null || prevVersion !== null) changed = version !== prevVersion;
        else { detailSig = JSON.stringify(data); changed = detailSig !== sub.detailSig.get(key); }
        if (changed) {
          emitEvent(sub.stream, 'conversation.changed', { key, detail: data });
          sub.seen.add(key);
        }
        sub.lastVersion.set(key, version);
        if (version === null) { if (detailSig === null) detailSig = JSON.stringify(data); sub.detailSig.set(key, detailSig); }
        else sub.detailSig.delete(key);
        if (!isWeb) queueChanged(sub, key, version, data.outbox ?? null, Array.isArray(data.queue) ? data.queue : []);
      }
    } catch (e) {
      hadError = true;
      report(e instanceof NativeError ? e.native : { code: 'backend_error', message: 'internal_error', retryable: false });
    } finally {
      if (!sub.closed) {
        if (hadError) {
          sub.failures = Math.min((sub.failures || 0) + 1, 10);
          sub.nextDue = Date.now() + Math.min(maxBackoffMs, Math.max(1, sub.intervalMs) * Math.pow(2, sub.failures));
        } else {
          sub.failures = 0;
          sub.lastErrorSig = null;
          sub.nextDue = Date.now() + sub.intervalMs;
        }
      }
    }
  }

  function queueChanged(sub, key, version, outbox, queue) {
    const ob = outbox ?? null;
    let sig;
    try { sig = `${JSON.stringify(ob)}\n${JSON.stringify(queue)}`; } catch { sig = ''; }
    if (sub.queueSeen.has(key) && sub.queueSig.get(key) === sig) return;
    emitEvent(sub.stream, 'conversation.queue.changed', { key, version, outbox: ob, queue });
    sub.queueSeen.add(key); sub.queueSig.set(key, sig);
  }

  // ── methods ──
  const methods = {
    'desk.overview': {
      scope: NATIVE_SCOPE,
      handler: async () => await callJson('GET', '/api/overview', undefined, 200),
    },
    'conversation.get': {
      scope: NATIVE_SCOPE,
      handler: async (params) => {
        const k = keyOf(params);
        if (params.version !== undefined && (typeof params.version !== 'string' || params.version.length > 512)) throw invalid('invalid_version');
        const full = [];
        if (params.full !== undefined) {
          if (!Array.isArray(params.full) || params.full.length > 24) throw invalid('invalid_full');
          const seen = new Set();
          for (const n of params.full) {
            if (!Number.isInteger(n) || n < 0 || n > 9999999) throw invalid('invalid_full');
            if (!seen.has(n)) { seen.add(n); full.push(n); }
          }
        }
        const query = [];
        if (typeof params.version === 'string' && params.version.length) query.push(`v=${encodeURIComponent(params.version)}`);
        if (full.length) query.push(`full=${full.join(',')}`);
        return await callJson('GET', conversationPath(k) + (query.length ? `?${query.join('&')}` : ''), undefined, 200);
      },
    },
    'queue.get': {
      scope: NATIVE_SCOPE,
      handler: async (params) => {
        const k = keyOf(params, ['mac', 'win']);
        const detail = await callJson('GET', conversationPath(k), undefined, 200);
        return {
          version: typeof detail.version === 'string' ? detail.version : null,
          outbox: detail.outbox ?? null,
          queue: Array.isArray(detail.queue) ? detail.queue : [],
        };
      },
    },
    'prompt.get': {
      scope: NATIVE_SCOPE,
      handler: async (params) => {
        const k = keyOf(params, ['mac', 'win']);
        return await callJson('GET', `${conversationPath(k)}/prompt`, undefined, 200);
      },
    },
    'media.get': {
      scope: NATIVE_SCOPE,
      handler: async (params) => {
        if (typeof params.id !== 'string' || !MEDIA_ID_RE.test(params.id)) throw invalid('invalid_media_id');
        const res = await callHttp('GET', `/api/media/${params.id}`);
        if (res.status !== 200) {
          if (res.status >= 200 && res.status < 300) throw new NativeError('backend_error', 'unexpected_status', { backend: { httpStatus: res.status, error: 'unexpected_status' } });
          throwBackendFailure(res);
        }
        const buf = toBuffer(res.body);
        const mime = responseHeader(res, 'content-type') || 'application/octet-stream';
        return { id: params.id, mime, size: buf.length, encoding: 'base64', data: buf.toString('base64') };
      },
    },
    'message.send': {
      scope: NATIVE_SCOPE,
      handler: async (params) => {
        const k = keyOf(params, ['mac', 'win']);
        // Normalisation is authoritative in runner.normalizePrompt via the existing route.
        return await callJson('POST', `${conversationPath(k)}/messages`, { message: params.message }, 202);
      },
    },
    'queue.recall': {
      scope: NATIVE_SCOPE,
      handler: async (params) => {
        const k = keyOf(params, ['mac', 'win']);
        let body = {};
        if (params.id !== undefined) {
          if (typeof params.id !== 'string') throw invalid('invalid_job_id');
          body = { id: params.id };
        }
        return await callJson('POST', `${conversationPath(k)}/recall`, body, 200);
      },
    },
    'queue.recallAll': {
      scope: NATIVE_SCOPE,
      handler: async (params) => {
        const k = keyOf(params, ['mac', 'win']);
        return await callJson('POST', `${conversationPath(k)}/recall`, { all: true }, 200);
      },
    },
    'turn.pause': {
      scope: NATIVE_SCOPE,
      handler: async (params) => {
        const k = keyOf(params, ['mac', 'win']);
        const data = await callJson('POST', `${conversationPath(k)}/interrupt`, {}, 200);
        if (k.source !== 'win') return data;
        // The backend's Windows /interrupt response currently reports a Mac-keyed
        // queue. Never relay it: re-read the authoritative win:<kind>:<sid>
        // conversation, falling back to the same in-process runner queue.
        let queue = null;
        try {
          const fresh = await callJson('GET', conversationPath(k), undefined, 200);
          if (Array.isArray(fresh.queue)) queue = fresh.queue;
        } catch { /* fall through to the shared runner view below */ }
        if (!queue) queue = typeof queueFor === 'function' ? queueFor(k.key) : [];
        if (!Array.isArray(queue)) queue = [];
        return { ...data, queue };
      },
    },
    'queue.resume': {
      scope: NATIVE_SCOPE,
      handler: async (params) => {
        const k = keyOf(params, ['mac', 'win']);
        return await callJson('POST', `${conversationPath(k)}/resume`, {}, 200);
      },
    },
    'prompt.answer': {
      scope: NATIVE_SCOPE,
      handler: async (params) => {
        const k = keyOf(params, ['mac', 'win']);
        if (typeof params.action !== 'string') throw invalid('invalid_action');
        if (params.index !== undefined && params.index !== null && !Number.isInteger(params.index)) throw invalid('invalid_index');
        if (typeof params.fingerprint !== 'string' || !params.fingerprint || params.fingerprint.length > 256) throw invalid('invalid_fingerprint');
        return await callJson('POST', `${conversationPath(k)}/answer`, { action: params.action, index: params.index ?? null, fingerprint: params.fingerprint }, 200);
      },
    },
    'conversation.rename': {
      scope: NATIVE_SCOPE,
      handler: async (params) => {
        const k = keyOf(params, ['mac', 'win']);
        // Empty/whitespace titles reset to automatic inside TitleStore; cleaning stays server-side.
        return await callJson('POST', `${conversationPath(k)}/title`, { title: params.title }, 200);
      },
    },
    'window.create': {
      scope: NATIVE_SCOPE,
      handler: async (params) => {
        if (params.target !== 'mac' && params.target !== 'win') throw invalid('invalid_target');
        const body = {};
        if (params.kind !== undefined) body.kind = params.kind;
        if (params.cwd !== undefined) body.cwd = params.cwd;
        if (params.target === 'mac') return await callJson('POST', '/api/windows/mac', body, 200);
        return await callJson('POST', '/api/windows/win', body, 201);
      },
    },
    'window.close': {
      scope: NATIVE_SCOPE,
      handler: async (params) => {
        const k = keyOf(params, ['mac']);
        // Consent is the literal JSON boolean true and nothing else. Any other
        // value is downgraded to the ordinary guarded close; never auto-escalate.
        const force = params.force === true;
        return await callJson('POST', `${conversationPath(k)}/close`, { force }, 200);
      },
    },
    'events.subscribe': {
      scope: NATIVE_SCOPE,
      handler: async (params, ctx) => {
        let keys = [];
        if (params.keys !== undefined) {
          if (!Array.isArray(params.keys)) throw invalid('invalid_keys');
          if (params.keys.length > maxKeysPerSubscription) throw invalid('too_many_keys');
          const seen = new Set();
          for (const key of params.keys) {
            const parsed = parseNativeKey(key);
            if (!parsed) throw invalid('invalid_key');
            if (!seen.has(key)) { seen.add(key); keys.push(key); }
          }
        }
        if (params.includeOverview !== undefined && typeof params.includeOverview !== 'boolean') throw invalid('invalid_include_overview');
        let intervalMs = defaultIntervalMs;
        if (params.intervalMs !== undefined) {
          if (typeof params.intervalMs !== 'number' || !Number.isFinite(params.intervalMs)) throw invalid('invalid_interval');
          intervalMs = Math.max(minIntervalMs, Math.min(maxIntervalMs, Math.round(params.intervalMs)));
        }
        // An idle subscription would poll nothing yet occupy a per-stream and
        // instance-wide quota slot. Require it to watch at least one thing.
        // (Checked after the other parameters so existing validation precedence holds.)
        if (keys.length === 0 && params.includeOverview !== true) throw invalid('empty_subscription');
        const stream = ctx.stream;
        if (stream.subs.size >= maxSubscriptionsPerStream || hubSubs.size >= maxSubscriptions) {
          throw new NativeError('rate_limited', 'subscription_limit', { retryable: false });
        }
        const subscriptionId = `sub_${crypto.randomBytes(12).toString('base64url')}`;
        const sub = {
          id: subscriptionId, stream, keys, includeOverview: params.includeOverview === true, intervalMs,
          closed: false,
          failures: 0, lastErrorSig: null, nextDue: 0,
          seen: new Set(), lastVersion: new Map(), detailSig: new Map(),
          queueSeen: new Set(), queueSig: new Map(),
          overviewSeen: false, overviewFp: null,
        };
        stream.subs.set(subscriptionId, sub);
        // Deliver the response first; the baseline snapshot follows immediately.
        setImmediate(() => { if (!sub.closed && !stream.closed && !hubClosed && !closing) hubAdd(sub); });
        return { subscriptionId, intervalMs, keys: [...keys] };
      },
    },
    'events.unsubscribe': {
      scope: NATIVE_SCOPE,
      handler: async (params, ctx) => {
        if (typeof params.subscriptionId !== 'string' || !params.subscriptionId || params.subscriptionId.length > 128) throw invalid('invalid_subscription_id');
        const sub = ctx.stream.subs.get(params.subscriptionId);
        if (!sub) throw new NativeError('not_found', 'unknown_subscription');
        ctx.stream.subs.delete(params.subscriptionId);
        hubRemove(sub);
        return { ok: true };
      },
    },
  };

  // ── socket framing ──
  // Output is bounded per stream. `outboundPending` counts bytes handed to the
  // socket whose write callback has not fired yet (not yet flushed to the
  // kernel). A single frame may never exceed the 16 MiB protocol ceiling.
  // A slow or suspended reader that would push the stream past its budget is
  // disconnected so it can reconnect and resynchronise from fresh snapshots;
  // buffering events or responses without limit is never an option.
  function abortSlowStream(stream, reason) {
    if (!stream || stream.closed) return;
    stream.closed = true;
    stream.closing = true;
    cleanupStream(stream);
    try { stream.socket.destroy(); } catch { /* already gone */ }
    log({ event: 'stream_closed', code: reason });
  }
  function writeLine(stream, line, bytes) {
    const socket = stream.socket;
    if (!socket || stream.closed || stream.closing || socket.destroyed || socket.writableEnded) return false;
    if (bytes > maxOutboundFrameBytes) {
      abortSlowStream(stream, 'outbound_frame_too_large');
      return false;
    }
    if (stream.outboundPending + bytes > maxOutboundBytes) {
      abortSlowStream(stream, 'outbound_buffer_full');
      return false;
    }
    stream.outboundPending += bytes;
    try {
      socket.write(line, () => {
        stream.outboundPending = Math.max(0, stream.outboundPending - bytes);
      });
      return true;
    } catch {
      stream.outboundPending = Math.max(0, stream.outboundPending - bytes);
      abortSlowStream(stream, 'write_failed');
      return false;
    }
  }
  function sendLine(stream, line) {
    return writeLine(stream, line, Buffer.byteLength(line, 'utf8'));
  }
  function sendResult(stream, id, result) {
    let line;
    try { line = `${JSON.stringify({ v: NATIVE_PROTOCOL_VERSION, id, ok: true, result })}\n`; }
    catch {
      sendError(stream, id, { code: 'backend_error', message: 'unserializable_result', retryable: false });
      return;
    }
    const bytes = Buffer.byteLength(line, 'utf8');
    if (bytes > maxOutboundFrameBytes) {
      // The request may have succeeded, but its result cannot be represented
      // within the frame contract. Report that explicitly instead of sending a
      // frame the client must reject or closing a healthy stream.
      sendError(stream, id, { code: 'too_large', message: 'response_too_large', retryable: false });
      return;
    }
    writeLine(stream, line, bytes);
  }
  function sendError(stream, id, error) {
    const e = error && typeof error === 'object' ? error : { code: 'backend_error', message: 'internal_error', retryable: false };
    const shape = { code: e.code, message: e.message, ...(e.backend ? { backend: e.backend } : {}), retryable: !!e.retryable };
    sendLine(stream, `${JSON.stringify({ v: NATIVE_PROTOCOL_VERSION, id: id ?? null, ok: false, error: shape })}\n`);
  }
  function emitEvent(stream, event, data) {
    if (!stream || stream.closed || stream.closing || stream.socket.destroyed || stream.socket.writableEnded) return;
    stream.seq += 1;
    let line;
    try { line = `${JSON.stringify({ v: NATIVE_PROTOCOL_VERSION, event, seq: stream.seq, data })}\n`; } catch { return; }
    // Overflow disconnects the stream (see writeLine); never buffer without bound.
    writeLine(stream, line, Buffer.byteLength(line, 'utf8'));
  }
  function endStream(stream) {
    if (stream.closing || stream.closed) return;
    stream.closing = true;
    try { stream.socket.end(); } catch { /* already gone */ }
    const t = setTimeout(() => { try { stream.socket.destroy(); } catch { /* gone */ } }, 1500);
    t.unref?.();
  }
  function cleanupStream(stream) {
    for (const sub of stream.subs.values()) { sub.closed = true; hubSubs.delete(sub); }
    stream.subs.clear();
    if (!hubClosed && !hubTicking) hubSchedule();
  }

  function verifyCapability(candidate) {
    if (typeof candidate !== 'string' || !candidate || candidate.length > MAX_TOKEN_CHARS) return false;
    let expected = tokenDigest;
    if (tokenFileMode) {
      // Re-read on each authentication so replacing/rotating the private token file
      // takes effect for new connections without a restart.
      try { expected = sha256(tokenFromFile(tokenFilePath)); tokenDigest = expected; } catch { return false; }
    }
    if (!expected) return false;
    const got = sha256(candidate);
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
  }

  function handleAuth(stream, frame, id) {
    if (stream.authed) { sendError(stream, id, { code: 'bad_request', message: 'already_authenticated', retryable: false }); return; }
    const params = frame.params;
    const capability = params && typeof params === 'object' && !Array.isArray(params) ? params.capability : undefined;
    if (typeof capability !== 'string' || !capability) {
      log({ event: 'auth', ok: false, code: 'not_authorized' });
      sendError(stream, id, { code: 'not_authorized', message: 'capability_required', retryable: false });
      endStream(stream);
      return;
    }
    if (!verifyCapability(capability)) {
      log({ event: 'auth', ok: false, code: 'not_authorized' });
      sendError(stream, id, { code: 'not_authorized', message: 'invalid_capability', retryable: false });
      endStream(stream);
      return;
    }
    stream.authed = true;
    stream.scopes = [...grantScopes];
    stream.socket.setTimeout(0);
    log({ event: 'auth', ok: true });
    sendResult(stream, id, { authenticated: true, protocol: NATIVE_PROTOCOL_VERSION, scopes: [...grantScopes], methods: Object.keys(methods) });
  }

  function handleOversized(stream) {
    stream.parts = []; stream.pendingLen = 0;
    sendError(stream, null, { code: 'too_large', message: 'frame_too_large', retryable: false });
    endStream(stream);
  }

  function handleLine(stream, lineBuf) {
    let frame;
    try { frame = JSON.parse(lineBuf.toString('utf8')); }
    catch {
      sendError(stream, null, { code: 'bad_request', message: 'malformed_json', retryable: false });
      if (!stream.authed) endStream(stream);
      return;
    }
    if (!frame || typeof frame !== 'object' || Array.isArray(frame)) {
      sendError(stream, null, { code: 'bad_request', message: 'invalid_frame', retryable: false });
      if (!stream.authed) endStream(stream);
      return;
    }
    const rawId = typeof frame.id === 'string' && frame.id.length >= 1 && frame.id.length <= 64 && !/[\u0000-\u001f\u007f]/.test(frame.id) ? frame.id : null;
    if (frame.v !== NATIVE_PROTOCOL_VERSION) {
      sendError(stream, rawId, { code: 'unsupported', message: 'unsupported_version', retryable: false });
      if (!stream.authed) endStream(stream);
      return;
    }
    if (rawId === null) {
      sendError(stream, null, { code: 'bad_request', message: 'invalid_id', retryable: false });
      if (!stream.authed) endStream(stream);
      return;
    }
    const id = rawId;
    if (typeof frame.method !== 'string' || !frame.method || frame.method.length > 128) {
      sendError(stream, id, { code: 'bad_request', message: 'invalid_method', retryable: false });
      if (!stream.authed) endStream(stream);
      return;
    }
    if (frame.method === 'auth') { handleAuth(stream, frame, id); return; }
    if (!stream.authed) {
      log({ method: frame.method, ok: false, code: 'not_authorized' });
      sendError(stream, id, { code: 'not_authorized', message: 'authentication_required', retryable: false });
      endStream(stream);
      return;
    }
    const method = Object.prototype.hasOwnProperty.call(methods, frame.method) ? methods[frame.method] : null;
    if (!method) { sendError(stream, id, { code: 'unsupported', message: 'unknown_method', retryable: false }); return; }
    let params = frame.params;
    if (params === undefined) params = {};
    if (!params || typeof params !== 'object' || Array.isArray(params)) { sendError(stream, id, { code: 'invalid_params', message: 'params_must_be_object', retryable: false }); return; }
    if (stream.pending.has(id)) { sendError(stream, id, { code: 'bad_request', message: 'duplicate_request_id', retryable: false }); return; }
    if (!stream.scopes.includes(method.scope)) {
      log({ method: frame.method, ok: false, code: 'forbidden' });
      sendError(stream, id, { code: 'forbidden', message: 'insufficient_scope', retryable: false });
      return;
    }
    stream.pending.add(id);
    const startedAt = Date.now();
    Promise.resolve()
      .then(() => method.handler(params, { stream }))
      .then((result) => {
        if (!stream.closed) sendResult(stream, id, result);
        log({ method: frame.method, ok: true, durationMs: Date.now() - startedAt });
      }, (err) => {
        if (err instanceof NativeError) {
          if (!stream.closed) sendError(stream, id, err.native);
          log({ method: frame.method, ok: false, code: err.native.code, durationMs: Date.now() - startedAt });
        } else {
          if (!stream.closed) sendError(stream, id, { code: 'backend_error', message: 'internal_error', retryable: false });
          log({ method: frame.method, ok: false, code: 'internal_error', durationMs: Date.now() - startedAt });
        }
      })
      .finally(() => { stream.pending.delete(id); });
  }

  function onData(stream, chunk) {
    if (stream.closing || stream.closed) return;
    let off = 0;
    while (off < chunk.length) {
      if (stream.closing || stream.closed) return;
      const nl = chunk.indexOf(0x0a, off);
      if (nl === -1) {
        const seg = chunk.subarray(off);
        if (stream.pendingLen + seg.length > maxFrameBytes) { handleOversized(stream); return; }
        if (seg.length) { stream.parts.push(Buffer.from(seg)); stream.pendingLen += seg.length; }
        return;
      }
      const seg = chunk.subarray(off, nl);
      const total = stream.pendingLen + seg.length;
      if (total > maxFrameBytes) { handleOversized(stream); return; }
      let lineBuf;
      if (stream.pendingLen === 0) lineBuf = seg;
      else { stream.parts.push(seg); lineBuf = Buffer.concat(stream.parts, total); }
      stream.parts = []; stream.pendingLen = 0;
      off = nl + 1;
      if (lineBuf.length && lineBuf[lineBuf.length - 1] === 0x0d) lineBuf = lineBuf.subarray(0, lineBuf.length - 1);
      if (!lineBuf.length) continue;
      handleLine(stream, lineBuf);
    }
  }

  function onConnection(socket) {
    if (closing) { socket.destroy(); return; }
    sockets.add(socket);
    const stream = {
      socket, seq: 0, authed: false, scopes: [], closing: false, closed: false,
      pending: new Set(), subs: new Map(), parts: [], pendingLen: 0, outboundPending: 0,
    };
    streams.add(stream);
    socket.setNoDelay?.(true);
    socket.setTimeout(authTimeoutMs);
    socket.on('timeout', () => {
      if (stream.authed) { socket.setTimeout(0); return; }
      log({ event: 'auth', ok: false, code: 'not_authorized' });
      sendError(stream, null, { code: 'not_authorized', message: 'authentication_timeout', retryable: false });
      endStream(stream);
    });
    socket.on('data', (chunk) => onData(stream, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      stream.closed = true;
      sockets.delete(socket);
      streams.delete(stream);
      cleanupStream(stream);
    };
    socket.on('close', cleanup);
    socket.on('error', cleanup);
  }

  async function start() {
    if (started) return { socketPath };
    if (closing) throw new NativeConfigError('bridge_closing');
    ensurePrivateDir(path.dirname(socketPath));
    if (tokenFileMode) tokenDigest = ensureTokenFile(tokenFilePath);
    await prepareSocketPath(socketPath);
    const srv = net.createServer({ allowHalfOpen: false }, onConnection);
    server = srv;
    await new Promise((resolve, reject) => {
      const onError = (e) => { srv.off('listening', onListening); server = null; reject(e); };
      const onListening = () => { srv.off('error', onError); resolve(); };
      srv.once('error', onError);
      srv.once('listening', onListening);
      srv.listen(socketPath);
    });
    try {
      fs.chmodSync(socketPath, 0o600);
      const st = fs.lstatSync(socketPath);
      if (!st.isSocket()) throw new NativeConfigError('socket_path_not_a_socket');
      boundIdentity = { dev: st.dev, ino: st.ino };
    } catch (e) {
      try { srv.close(); } catch { /* not listening */ }
      server = null;
      throw e;
    }
    srv.on('error', () => { /* per-connection faults are handled on the socket */ });
    started = true;
    closing = false;
    log({ event: 'listening', transport: 'unix', auth: tokenFileMode ? 'token_file' : 'hash' });
    return { socketPath };
  }

  async function close() {
    closing = true;
    hubClosed = true;
    if (hubTimer) { clearTimeout(hubTimer); hubTimer = null; }
    for (const sub of hubSubs) sub.closed = true;
    hubSubs.clear();
    for (const stream of streams) {
      stream.closing = true; stream.closed = true;
      for (const sub of stream.subs.values()) sub.closed = true;
      stream.subs.clear();
    }
    for (const socket of sockets) { try { socket.destroy(); } catch { /* gone */ } }
    sockets.clear(); streams.clear();
    const srv = server;
    const ownedIdentity = boundIdentity;
    server = null;
    boundIdentity = null;
    if (srv && started) await new Promise((resolve) => { try { srv.close(() => resolve()); } catch { resolve(); } });
    started = false;
    // Only remove the socket pathname if this instance bound it and it still
    // refers to the same inode. A second instance whose start() failed with
    // socket_already_in_use must never unlink the live owner's socket.
    if (ownedIdentity) {
      try {
        const st = fs.lstatSync(socketPath);
        if (st.isSocket() && st.dev === ownedIdentity.dev && st.ino === ownedIdentity.ino) fs.unlinkSync(socketPath);
      } catch { /* already removed or replaced */ }
    }
  }

  return {
    start, close,
    socketPath,
    get listening() { return started; },
    get subscriptionCount() { return hubSubs.size; },
    get streamCount() { return streams.size; },
    _methods: Object.keys(methods),
  };
}
