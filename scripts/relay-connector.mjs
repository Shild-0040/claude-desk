#!/usr/bin/env node
// Claude Desk relay connector.
//
// Holds one outbound WebSocket to the Claude Desk relay Worker and forwards the
// HTTP requests that arrive on it to the local Claude Desk server. The public
// address is fixed (https://claude-desk-relay.<account>.workers.dev); this
// process only has to keep the outbound connection alive.
//
// Config (first found): --config <file>, RELAY_CONFIG, <root>/config/relay.json
//   { "url": "https://…workers.dev", "token": "…", "origin": "http://127.0.0.1:8787",
//     "role": "mac", "label": "office-mac", "publish": true }
// Environment overrides: RELAY_URL, RELAY_TOKEN, RELAY_ORIGIN, RELAY_ROLE,
//   RELAY_LABEL, RELAY_PUBLISH, RELAY_STATE_DIR, RELAY_LOG_FILE.
//
// Logs and state contain lifecycle lines and short error codes only — never the
// token, cookies, prompts or responses.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  FRAME, PROTOCOL_VERSION, MAX_RESPONSE_BODY, decodeFrame, encodeAuth, encodeMetaFrame, encodeResponseFrames,
} from '../relay/shared/protocol.mjs';

process.umask(0o077);
const SCRIPTS = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPTS, '..');

const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer',
  'transfer-encoding', 'upgrade', 'host', 'content-length', 'accept-encoding', 'expect',
]);
const STRIP_RESPONSE = new Set([...HOP_BY_HOP, 'content-encoding', 'content-length']);
const HEARTBEAT_MS = 25000;
const DEAD_AFTER_MS = 70000;
const READY_TIMEOUT_MS = 15000;
const UPSTREAM_TIMEOUT_MS = 70000;

const SAFE_CODE = /^[a-z0-9_]{1,48}$/;
const safeCode = (v) => { const s = String(v || 'error').toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 48); return SAFE_CODE.test(s) ? s : 'error'; };

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = true; else { out[key] = next; i++; }
  }
  return out;
}

export function loadConfig(args = {}, env = process.env) {
  const file = args.config || env.RELAY_CONFIG || path.join(ROOT, 'config', 'relay.json');
  let cfg = {};
  if (fs.existsSync(file)) {
    cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  const pick = (k, e) => (args[k] !== undefined ? args[k] : env[e] !== undefined && env[e] !== '' ? env[e] : cfg[k]);
  const url = String(pick('url', 'RELAY_URL') || '').trim().replace(/\/+$/, '');
  const token = String(pick('token', 'RELAY_TOKEN') || '').trim();
  const origin = String(pick('origin', 'RELAY_ORIGIN') || 'http://127.0.0.1:8787').trim().replace(/\/+$/, '');
  const role = String(pick('role', 'RELAY_ROLE') || 'mac').trim();
  const label = String(pick('label', 'RELAY_LABEL') || '').trim().slice(0, 80);
  const publishRaw = pick('publish', 'RELAY_PUBLISH');
  const publish = publishRaw === true || publishRaw === 'true' || publishRaw === '1' || (publishRaw === undefined && cfg.publish === true);
  const stateDir = String(args['state-dir'] || env.RELAY_STATE_DIR || path.join(ROOT, 'data'));
  const logFile = String(args.log || env.RELAY_LOG_FILE || path.join(ROOT, 'logs', 'relay.log'));
  return { file, url, token, origin, role, label, publish, stateDir, logFile };
}

export function validateConfig(cfg) {
  const errors = [];
  if (!cfg.url) errors.push('missing_url'); else {
    try {
      const u = new URL(cfg.url);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') errors.push('bad_url_scheme');
    } catch { errors.push('bad_url'); }
  }
  if (!cfg.token || cfg.token.length < 16) errors.push('missing_or_short_token');
  if (!['mac', 'win'].includes(cfg.role)) errors.push('bad_role');
  try { const o = new URL(cfg.origin); if (!['http:', 'https:'].includes(o.protocol)) errors.push('bad_origin'); } catch { errors.push('bad_origin'); }
  return errors;
}

function wsUrl(base) {
  const u = new URL(base);
  u.protocol = u.protocol === 'https:' ? 'wss:' : u.protocol === 'http:' ? 'ws:' : u.protocol;
  u.pathname = '/__desk_relay/tunnel';
  u.search = '';
  u.hash = '';
  return u.toString();
}

function makeLogger(file) {
  try { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); } catch { /* ignore */ }
  return (msg) => {
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > 1024 * 1024) {
        fs.renameSync(file, `${file}.1`); fs.chmodSync(`${file}.1`, 0o600);
      }
    } catch { /* rotation is best effort */ }
    try { fs.appendFileSync(file, `${new Date().toISOString()} [relay-connector] ${msg}\n`, { mode: 0o600 }); } catch { /* ignore */ }
  };
}

function writeAtomic(file, content) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function upstreamErrorCode(e) {
  const name = String(e?.name || '');
  const code = String(e?.code || e?.cause?.code || '');
  if (name === 'TimeoutError' || name === 'AbortError') return 'relay_upstream_timeout';
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'EHOSTUNREACH' || code === 'ENOTFOUND') return 'relay_upstream_unreachable';
  return 'relay_upstream_error';
}

/**
 * Create a connector. Exported for tests; the CLI below calls start().
 * options: resolved config + { log?, WebSocketImpl?, now? }.
 */
export function createConnector(cfg, { log = makeLogger(cfg.logFile), WebSocketImpl = globalThis.WebSocket } = {}) {
  const origin = new URL(cfg.origin).origin;
  let ws = null;
  let stopped = false;
  let ready = false;
  let attempts = 0;
  let reconnects = 0;
  let connectedAt = null;
  let lastPongAt = 0;
  let lastError = null;
  let reconnectTimer = null;
  let heartbeatTimer = null;
  let watchdogTimer = null;
  let readyTimer = null;
  const inflight = new Set();

  const stateFile = path.join(cfg.stateDir, 'relay-state.json');
  const urlFile = path.join(cfg.stateDir, 'public_url.txt');

  function writeState(extra = {}) {
    try {
      fs.mkdirSync(cfg.stateDir, { recursive: true, mode: 0o700 });
      const state = {
        ok: ready, role: cfg.role, url: cfg.url, pid: process.pid,
        connectedAt, lastPongAt: lastPongAt || null, reconnects, inflight: inflight.size,
        lastError, updatedAt: new Date().toISOString(), ...extra,
      };
      writeAtomic(stateFile, `${JSON.stringify(state)}\n`);
    } catch { /* state is informational */ }
  }

  function publish() {
    if (!cfg.publish || cfg.role !== 'mac') return;
    try {
      fs.mkdirSync(cfg.stateDir, { recursive: true, mode: 0o700 });
      writeAtomic(urlFile, `${cfg.url}\n`);
      writeAtomic(path.join(cfg.stateDir, 'tunnel-state.json'), `${JSON.stringify({ active: true, provider: 'worker-relay', url: cfg.url, since: new Date(connectedAt).toISOString(), pid: process.pid, updatedAt: new Date().toISOString() })}\n`);
    } catch { /* ignore */ }
  }

  function sendFrame(wsock, frame) {
    if (!wsock || wsock.readyState !== 1) return false;
    try { wsock.send(frame); return true; } catch { return false; }
  }

  async function handleRequest(wsock, id, meta, body) {
    const token = id;
    inflight.add(token);
    try {
      const p = String(meta?.path || '/');
      if (!p.startsWith('/') || p.includes('\r') || p.includes('\n')) throw Object.assign(new Error('bad_path'), { code: 'relay_bad_request' });
      const method = String(meta.method || 'GET').toUpperCase();
      if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(method)) throw Object.assign(new Error('bad_method'), { code: 'relay_bad_request' });
      const headers = new Headers();
      for (const pair of Array.isArray(meta.headers) ? meta.headers : []) {
        if (!Array.isArray(pair) || pair.length !== 2) continue;
        const k = String(pair[0]).toLowerCase();
        if (HOP_BY_HOP.has(k)) continue;
        try { headers.append(String(pair[0]), String(pair[1])); } catch { /* skip invalid */ }
      }
      headers.set('accept-encoding', 'identity');
      let requestBody;
      if (method !== 'GET' && method !== 'HEAD' && body && body.length) requestBody = Buffer.from(body);
      const res = await fetch(`${origin}${p}`, {
        method, headers, body: requestBody, redirect: 'manual', signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      if (method === 'HEAD' || res.status === 204 || res.status === 205 || res.status === 304) {
        await res.body?.cancel?.().catch(() => {});
      }
      const buf = method === 'HEAD' || res.status === 204 || res.status === 205 || res.status === 304 ? Buffer.alloc(0) : Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_RESPONSE_BODY) throw Object.assign(new Error('too_large'), { code: 'relay_response_too_large' });
      const outHeaders = [];
      for (const [k, v] of res.headers) {
        const lk = k.toLowerCase();
        if (STRIP_RESPONSE.has(lk) || lk === 'set-cookie') continue;
        let value = v;
        if (lk === 'location' && (value === origin || value.startsWith(`${origin}/`))) value = value.slice(origin.length) || '/';
        outHeaders.push([lk, value]);
      }
      for (const c of res.headers.getSetCookie?.() || []) outHeaders.push(['set-cookie', c]);
      const outMeta = { status: res.status, statusText: res.statusText || '', headers: outHeaders, more: false };
      for (const frame of encodeResponseFrames(id, outMeta, buf)) {
        if (!sendFrame(wsock, frame)) break;
      }
    } catch (e) {
      const code = e?.code && SAFE_CODE.test(e.code) ? e.code : upstreamErrorCode(e);
      sendFrame(wsock, encodeMetaFrame(FRAME.RES_ERROR, id, { error: code }));
    } finally {
      inflight.delete(token);
    }
  }

  function clearTimers() {
    clearInterval(heartbeatTimer); heartbeatTimer = null;
    clearInterval(watchdogTimer); watchdogTimer = null;
    clearTimeout(readyTimer); readyTimer = null;
  }

  function scheduleReconnect() {
    if (stopped || reconnectTimer) return;
    attempts++;
    reconnects++;
    const base = Math.min(30000, 1000 * 2 ** Math.min(attempts - 1, 5));
    const delay = Math.round(base * (0.8 + Math.random() * 0.4));
    writeState({ ok: false, lastError });
    log(`reconnecting in ${delay}ms (attempt ${attempts}, ${safeCode(lastError)})`);
    reconnectTimer = setTimeout(() => { reconnectTimer = null; connect(); }, delay);
  }

  function connect() {
    if (stopped) return;
    let wsock;
    try { wsock = new WebSocketImpl(wsUrl(cfg.url)); } catch (e) { lastError = 'relay_bad_url'; scheduleReconnect(); return; }
    ws = wsock;
    ready = false;
    try { wsock.binaryType = 'arraybuffer'; } catch { /* ignore */ }
    let closed = false;
    const onClosed = (why) => {
      if (closed) return; closed = true;
      clearTimers();
      if (ws === wsock) ws = null;
      if (ready) log(`connection closed (${safeCode(why)})`);
      ready = false; connectedAt = null;
      if (!stopped) { lastError = why; scheduleReconnect(); }
    };
    readyTimer = setTimeout(() => { if (!ready) { lastError = 'relay_ready_timeout'; try { wsock.close(4002, 'ready_timeout'); } catch { /* ignore */ } onClosed('relay_ready_timeout'); } }, READY_TIMEOUT_MS);

    wsock.addEventListener('open', () => {
      log(`connected to ${new URL(cfg.url).host}, authenticating as ${cfg.role}`);
      sendFrame(wsock, encodeAuth({ token: cfg.token, role: cfg.role, version: PROTOCOL_VERSION, label: cfg.label }));
    });
    wsock.addEventListener('message', (ev) => {
      const data = ev.data;
      if (typeof data === 'string') {
        if (data === 'ready' && !ready) {
          clearTimeout(readyTimer); readyTimer = null;
          ready = true; attempts = 0; lastError = null; connectedAt = Date.now(); lastPongAt = Date.now();
          log(`relay ready as ${cfg.role}${cfg.label ? ` (${cfg.label})` : ''}`);
          writeState({ ok: true });
          publish();
          heartbeatTimer = setInterval(() => { if (wsock.readyState === 1) { try { wsock.send('ping'); } catch { /* ignore */ } } }, HEARTBEAT_MS);
          watchdogTimer = setInterval(() => { if (ready && Date.now() - lastPongAt > DEAD_AFTER_MS) { lastError = 'relay_heartbeat_timeout'; try { wsock.close(4003, 'heartbeat_timeout'); } catch { /* ignore */ } onClosed('relay_heartbeat_timeout'); } }, 5000);
          return;
        }
        if (data === 'pong') { lastPongAt = Date.now(); writeState({ ok: true }); return; }
        return;
      }
      if (!ready) return;
      let bytes;
      if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
      else if (ArrayBuffer.isView(data)) bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      else return; // Blob is never requested (binaryType = arraybuffer)
      let frame;
      try { frame = decodeFrame(bytes); } catch { return; }
      if (frame.type === FRAME.REQ) {
        // handleRequest is async; errors are converted into RES_ERROR frames internally.
        handleRequest(wsock, frame.id, frame.meta, frame.body).catch(() => {});
      }
    });
    wsock.addEventListener('close', (ev) => { onClosed(`ws_close_${ev?.code ?? 0}`); });
    wsock.addEventListener('error', () => { if (!ready) lastError = lastError || 'relay_connect_failed'; /* close follows */ });
  }

  return {
    start() {
      stopped = false;
      const errors = validateConfig(cfg);
      if (errors.length) { log(`invalid config: ${errors.join(',')}`); throw new Error(`relay config: ${errors.join(',')}`); }
      log(`starting (pid ${process.pid}, role ${cfg.role}, origin ${origin})`);
      writeState({ ok: false, lastError: null });
      connect();
    },
    stop() {
      stopped = true;
      clearTimers();
      clearTimeout(reconnectTimer); reconnectTimer = null;
      try { ws?.close(1000, 'shutdown'); } catch { /* ignore */ }
      ws = null; ready = false; connectedAt = null;
      writeState({ ok: false, stopped: true });
    },
    status() { return { ready, connectedAt, reconnects, inflight: inflight.size, lastError }; },
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cfg = loadConfig(args, process.env);
  const log = makeLogger(cfg.logFile);
  const connector = createConnector(cfg, { log });
  try { connector.start(); } catch { process.exit(2); }
  const shutdown = () => { log('stopping'); connector.stop(); setTimeout(() => process.exit(0), 50).unref(); };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  // Never exit while connected; KeepAlive/LaunchAgent or this loop brings it back.
  setInterval(() => {}, 1 << 30);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(() => { process.exit(1); });
}
