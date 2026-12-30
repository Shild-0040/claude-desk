// Passcode hashing and signed session cookies. No third-party auth packages.
import crypto from 'node:crypto';

const SCRYPT = { N: 32768, r: 8, p: 1, keylen: 48, maxmem: 128 * 1024 * 1024 };

export function hashPasscode(passcode, salt = crypto.randomBytes(16)) {
  const derived = crypto.scryptSync(String(passcode), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: SCRYPT.maxmem });
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), derived.toString('base64')].join('$');
}

export function verifyPasscode(passcode, stored) {
  try {
    const [alg, n, r, p, saltB64, hashB64] = String(stored).split('$');
    if (alg !== 'scrypt') return false;
    const expected = Buffer.from(hashB64, 'base64');
    const salt = Buffer.from(saltB64, 'base64');
    const got = crypto.scryptSync(String(passcode), salt, expected.length, { N: Number(n), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem });
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
  } catch { return false; }
}

export function parseCookies(header) {
  const out = {};
  if (typeof header !== 'string') return out;
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at < 1) continue;
    const k = part.slice(0, at).trim();
    const v = part.slice(at + 1).trim();
    if (k && !(k in out)) { try { out[k] = decodeURIComponent(v); } catch { out[k] = v; } }
  }
  return out;
}

const b64u = (buf) => Buffer.from(buf).toString('base64url');

export class SessionTokens {
  constructor({ secret, ttlSeconds = 30 * 24 * 3600 }) {
    if (!secret || String(secret).length < 32) throw new Error('SessionTokens needs a strong secret');
    this.key = crypto.createHash('sha256').update(String(secret)).digest();
    this.ttlSeconds = ttlSeconds;
    this.revoked = new Map(); // jti -> exp (ms)
  }
  _mac(payload) { return crypto.createHmac('sha256', this.key).update(payload).digest(); }
  issue(nowMs = Date.now()) {
    const payload = b64u(JSON.stringify({ exp: nowMs + this.ttlSeconds * 1000, iat: nowMs, jti: crypto.randomBytes(12).toString('hex') }));
    return `${payload}.${this._mac(payload).toString('base64url')}`;
  }
  verify(token, nowMs = Date.now()) {
    if (typeof token !== 'string' || token.length > 512) return null;
    const at = token.indexOf('.');
    if (at <= 0) return null;
    const payload = token.slice(0, at), sig = token.slice(at + 1);
    let got;
    try { got = Buffer.from(sig, 'base64url'); } catch { return null; }
    const want = this._mac(payload);
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
    let data;
    try { data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { return null; }
    if (!data || typeof data.exp !== 'number' || data.exp <= nowMs || typeof data.jti !== 'string') return null;
    if (this.revoked.has(data.jti)) return null;
    return data;
  }
  revoke(token) {
    const data = this.verify(token);
    if (data) this.revoked.set(data.jti, data.exp);
    if (this.revoked.size > 500) {
      const now = Date.now();
      for (const [jti, exp] of this.revoked) if (exp <= now) this.revoked.delete(jti);
    }
  }
}

export function sessionCookie(token, { secure = false, maxAge = 30 * 24 * 3600 } = {}) {
  const parts = [`cd_session=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAge}`];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

/** Small in-memory, per-IP login throttle. */
export class LoginThrottle {
  constructor({ maxFailures = 6, windowMs = 10 * 60 * 1000, blockMs = 2 * 60 * 1000 } = {}) {
    this.maxFailures = maxFailures; this.windowMs = windowMs; this.blockMs = blockMs; this.entries = new Map();
  }
  _entry(ip, now) {
    let e = this.entries.get(ip);
    if (!e || now - e.start > this.windowMs && now >= (e.until || 0)) e = null;
    return e || null;
  }
  retryAfter(ip, now = Date.now()) {
    const e = this._entry(ip, now);
    if (e?.until && e.until > now) return Math.ceil((e.until - now) / 1000);
    return 0;
  }
  fail(ip, now = Date.now()) {
    let e = this._entry(ip, now);
    if (!e) { e = { start: now, count: 0, until: 0 }; this.entries.set(ip, e); }
    e.count++;
    if (e.count >= this.maxFailures) { e.until = now + this.blockMs * Math.min(8, Math.pow(2, Math.floor((e.count - this.maxFailures) / 2))); }
    if (this.entries.size > 2000) { for (const [k, v] of this.entries) if (now - v.start > this.windowMs && now >= (v.until || 0)) this.entries.delete(k); }
  }
  reset(ip) { this.entries.delete(ip); }
}
