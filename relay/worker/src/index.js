// Claude Desk fixed-address relay — Cloudflare Worker + Durable Object.
//
//   browser/phone ──HTTPS──▶ Worker ──▶ Durable Object (single "gateway")
//                                            │  one authenticated WebSocket
//                                            ▼
//                                   local connector ──HTTP──▶ 127.0.0.1:8787
//
// The Worker and Durable Object only forward bytes. Login, cookies, CSP and all
// Claude Desk features stay in the local server. The connector authenticates with
// RELAY_TOKEN as its first WebSocket message; the token never appears in a URL.
//
// Roles: the default connector serves the Mac backend. A connector that
// authenticates with role "win" serves requests under /__win/* (the prefix is
// stripped before forwarding), so the Windows bridge can use the same relay.

import {
  FRAME, PROTOCOL_VERSION, MAX_REQUEST_BODY, MAX_RESPONSE_BODY,
  decodeFrame, encodeFrame, encodeMetaFrame, encodeResponseFrames,
} from '../../shared/protocol.mjs';

const PREFIX = '/__desk_relay';
const ROLES = new Set(['mac', 'win']);
const WIN_PREFIX = '/__win';
const REQUEST_TIMEOUT_MS = 75000;

// Never forwarded in either direction.
const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer',
  'transfer-encoding', 'upgrade', 'host', 'content-length', 'accept-encoding', 'expect',
]);

const encoder = new TextEncoder();

function timingSafeEqual(a, b) {
  const x = encoder.encode(String(a ?? ''));
  const y = encoder.encode(String(b ?? ''));
  // Compare in constant time over the longer length so the loop count does not
  // depend on how many leading characters matched.
  const n = Math.max(x.length, y.length);
  let diff = x.length ^ y.length;
  for (let i = 0; i < n; i++) diff |= (x[i % (x.length || 1)] ?? 0) ^ (y[i % (y.length || 1)] ?? 0);
  return diff === 0 && x.length > 0;
}

function concatChunks(chunks, total) {
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

function offlineResponse(url, role) {
  const wantsJson = url.pathname.startsWith('/api/') || url.pathname.startsWith('/__win/api/');
  const headers = new Headers({ 'Cache-Control': 'no-store', 'Retry-After': '3' });
  if (wantsJson) {
    headers.set('Content-Type', 'application/json; charset=utf-8');
    return new Response(JSON.stringify({ error: 'relay_connector_offline', role }), { status: 503, headers });
  }
  headers.set('Content-Type', 'text/html; charset=utf-8');
  const who = role === 'win' ? 'Windows 桥' : 'Mac';
  const html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<meta http-equiv="refresh" content="3"><title>Claude Desk · 正在重连</title>'
    + '<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#101214;color:#e8eaed;font:16px/1.7 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}'
    + 'main{max-width:22rem;padding:2rem;text-align:center}h1{font-size:1.15rem;margin:0 0 .6rem}p{margin:.3rem 0;color:#9aa0a6}</style></head>'
    + '<body><main><h1>Claude Desk 正在重连</h1><p>中继地址正常，' + who + ' 连接器暂时离线。</p><p>页面每 3 秒自动重试，无需手动刷新。</p></main></body></html>';
  return new Response(html, { status: 503, headers });
}

export class Relay {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.pending = new Map();
    this.nextId = 1;
    // Answer heartbeats even while hibernating, so an idle relay costs almost nothing.
    try { this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong')); } catch { /* older runtime */ }
  }

  // ---- connector registry -------------------------------------------------

  attachment(ws) {
    try { return ws.deserializeAttachment() || {}; } catch { return {}; }
  }

  connectors() {
    const out = [];
    for (const ws of this.ctx.getWebSockets()) {
      const a = this.attachment(ws);
      if (a.authed) out.push({ ws, att: a });
    }
    return out;
  }

  activeConnector(role) {
    let best = null;
    for (const c of this.connectors()) {
      if (c.att.role !== role) continue;
      if (!best || (c.att.connectedAt || 0) >= (best.att.connectedAt || 0)) best = c;
    }
    return best;
  }

  async handleTunnel(request) {
    if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    try { server.serializeAttachment({ authed: false }); } catch { /* not fatal */ }
    return new Response(null, { status: 101, webSocket: client });
  }

  // ---- WebSocket events from the connector --------------------------------

  async webSocketMessage(ws, message) {
    if (typeof message === 'string') {
      // Normally handled by the runtime auto-response above; this fallback covers
      // runtimes where the handler still sees the heartbeat while active.
      if (message === 'ping') { try { ws.send('pong'); } catch { /* ignore */ } }
      return;
    }
    let frame;
    try { frame = decodeFrame(message); } catch { return; }
    let att = this.attachment(ws);

    if (frame.type === FRAME.AUTH) {
      const meta = frame.meta || {};
      const role = ROLES.has(meta.role) ? meta.role : 'mac';
      // Least privilege: the Windows connector uses its own token when one is configured,
      // so the more sensitive Mac token never has to leave the Mac.
      const expected = role === 'win' ? (this.env.WIN_RELAY_TOKEN || this.env.RELAY_TOKEN) : this.env.RELAY_TOKEN;
      if (meta.v !== PROTOCOL_VERSION || !timingSafeEqual(meta.token, expected)) {
        try { ws.close(1008, 'relay_auth_failed'); } catch { /* already closed */ }
        return;
      }
      // A fresh authenticated connector supersedes any older one for the same role.
      for (const other of this.ctx.getWebSockets()) {
        if (other === ws) continue;
        const oa = this.attachment(other);
        if (oa.authed && oa.role === role) {
          this.failPendingFor(other, 'relay_replaced');
          try { other.close(4001, 'replaced'); } catch { /* already closed */ }
        }
      }
      att = {
        authed: true, role,
        label: typeof meta.label === 'string' ? meta.label.slice(0, 80) : '',
        version: meta.v, connectedAt: Date.now(),
      };
      try { ws.serializeAttachment(att); } catch { /* not fatal */ }
      try { ws.send('ready'); } catch { /* close event will follow */ }
      return;
    }

    if (!att.authed) { try { ws.close(1008, 'relay_auth_required'); } catch { /* ignore */ } return; }
    const p = this.pending.get(frame.id);
    if (!p || p.ws !== ws) return;

    if (frame.type === FRAME.RES) {
      const meta = frame.meta || {};
      p.meta = meta;
      const chunk = frame.body && frame.body.length ? frame.body.slice() : new Uint8Array(0);
      if (chunk.length) { p.chunks.push(chunk); p.total += chunk.length; }
      if (p.total > MAX_RESPONSE_BODY) { this.failPending(frame.id, 'relay_response_too_large'); return; }
      if (!meta.more) this.finishPending(frame.id);
      return;
    }
    if (frame.type === FRAME.RES_CHUNK) {
      if (!p.meta) return;
      const chunk = frame.payload.length ? frame.payload.slice() : new Uint8Array(0);
      if (chunk.length) { p.chunks.push(chunk); p.total += chunk.length; }
      if (p.total > MAX_RESPONSE_BODY) this.failPending(frame.id, 'relay_response_too_large');
      return;
    }
    if (frame.type === FRAME.RES_END) {
      if (p.meta) this.finishPending(frame.id);
      return;
    }
    if (frame.type === FRAME.RES_ERROR) {
      let why = 'relay_upstream_error';
      try { why = String(frame.meta?.error || why).slice(0, 80); } catch { /* keep default */ }
      this.failPending(frame.id, why);
    }
  }

  async webSocketClose(ws, code, reason) {
    this.failPendingFor(ws, 'relay_disconnected');
  }

  async webSocketError(ws, error) {
    this.failPendingFor(ws, 'relay_disconnected');
  }

  // ---- pending HTTP requests ---------------------------------------------

  finishPending(id) {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    clearTimeout(p.timer);
    try {
      const status = Number.isInteger(p.meta.status) && p.meta.status >= 200 && p.meta.status <= 599 ? p.meta.status : 502;
      const headers = new Headers();
      for (const pair of Array.isArray(p.meta.headers) ? p.meta.headers : []) {
        if (!Array.isArray(pair) || pair.length !== 2) continue;
        try { headers.append(String(pair[0]), String(pair[1])); } catch { /* skip invalid header */ }
      }
      const noBody = p.method === 'HEAD' || status === 204 || status === 205 || status === 304;
      const body = noBody || p.total === 0 ? null : concatChunks(p.chunks, p.total);
      p.resolve(new Response(body, { status, statusText: typeof p.meta.statusText === 'string' ? p.meta.statusText : '', headers }));
    } catch (e) {
      p.resolve(new Response(JSON.stringify({ error: 'relay_bad_upstream_response' }), { status: 502, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } }));
    }
  }

  failPending(id, code) {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    clearTimeout(p.timer);
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '2' };
    p.resolve(new Response(JSON.stringify({ error: code }), { status: 502, headers }));
  }

  failPendingFor(ws, code) {
    for (const [id, p] of [...this.pending]) {
      if (p.ws === ws) this.failPending(id, code);
    }
  }

  // ---- status -------------------------------------------------------------

  status() {
    const connectors = {};
    for (const role of ROLES) {
      const c = this.activeConnector(role);
      connectors[role] = c ? { online: true, connectedAt: c.att.connectedAt, label: c.att.label || '', version: c.att.version } : { online: false };
    }
    return { ok: true, service: 'claude-desk-relay', protocol: PROTOCOL_VERSION, connectors, pending: this.pending.size, now: Date.now() };
  }

  // ---- HTTP proxying ------------------------------------------------------

  async handleProxy(request, url) {
    let role = 'mac';
    let forwardPath = url.pathname;
    if (url.pathname === WIN_PREFIX || url.pathname.startsWith(`${WIN_PREFIX}/`)) {
      role = 'win';
      forwardPath = url.pathname.slice(WIN_PREFIX.length) || '/';
    }
    const conn = this.activeConnector(role);
    if (!conn) return offlineResponse(url, role);

    let body = null;
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const buf = await request.arrayBuffer();
      if (buf.byteLength > MAX_REQUEST_BODY) {
        return new Response(JSON.stringify({ error: 'relay_request_too_large' }), { status: 413, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
      }
      body = buf.byteLength ? new Uint8Array(buf) : null;
    }

    const headers = [];
    for (const [name, value] of request.headers) {
      const k = name.toLowerCase();
      if (HOP_BY_HOP.has(k) || k.startsWith('cf-') || k.startsWith('x-forwarded-') || k.startsWith('x-real-ip')) continue;
      headers.push([k, value]);
    }
    headers.push(['accept-encoding', 'identity']);
    headers.push(['x-forwarded-proto', 'https']);
    headers.push(['x-forwarded-host', url.host]);
    const ip = request.headers.get('cf-connecting-ip');
    if (ip) headers.push(['cf-connecting-ip', ip]);

    const id = this.nextId;
    this.nextId = (this.nextId + 1) >>> 0 || 1;
    const meta = { method: request.method, path: forwardPath + url.search, headers, role };

    return new Promise((resolve) => {
      const timer = setTimeout(() => this.failPending(id, 'relay_timeout'), REQUEST_TIMEOUT_MS);
      this.pending.set(id, { ws: conn.ws, resolve, timer, chunks: [], total: 0, meta: null, method: request.method });
      try {
        conn.ws.send(encodeMetaFrame(FRAME.REQ, id, meta, body));
      } catch (e) {
        this.failPending(id, 'relay_send_failed');
      }
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === `${PREFIX}/tunnel`) return this.handleTunnel(request);
    if (url.pathname === `${PREFIX}/status` || url.pathname === `${PREFIX}/health`) {
      return new Response(JSON.stringify(this.status(), null, 2), { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
    }
    if (url.pathname.startsWith(`${PREFIX}/`)) return new Response('Not found', { status: 404 });
    return this.handleProxy(request, url);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!env.RELAY) return new Response('Relay binding missing', { status: 500 });
    if (url.pathname === `${PREFIX}/tunnel` && (request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }
    const id = env.RELAY.idFromName('gateway');
    return env.RELAY.get(id).fetch(request);
  },
};
