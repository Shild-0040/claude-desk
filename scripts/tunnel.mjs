#!/usr/bin/env node
// Keeps a public HTTPS address pointed at the local Claude Desk server.
//
// Providers are tried in order until one publishes a URL and keeps answering
// the public /api/health probe:
//   1. cloudflare-named — a Cloudflare named tunnel, only when its token and
//                        public hostname are explicitly configured through
//                        CLOUDFLARE_TUNNEL_TOKEN/CLOUDFLARE_TUNNEL_URL or the
//                        private file config/cloudflare-tunnel.json
//                        ({"token":"…","url":"https://desk.example.com"}).
//   2. cloudflare       — Cloudflare Quick Tunnel via the cloudflared binary at
//                        bin/cloudflared (or CLOUDFLARED_BIN). This is the default
//                        public entry; it is convenient but its hostname changes
//                        whenever the tunnel restarts.
//   3. localtunnel      — kept only as an explicit rollback opt-in through
//                        TUNNEL_PROVIDERS=localtunnel; never selected by default.
//                        Free localtunnel gives browsers a confirmation page
//                        and intermittent 502s, so it is not a supported entry.
// The active address is published in data/public_url.txt and the provider
// state in data/tunnel-state.json. Logs contain lifecycle lines, URL changes,
// and short error categories only — never credentials or request bodies.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { probePublicEndpoint } from './tunnel-health.mjs';

process.umask(0o077);
const SCRIPTS = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPTS, '..');
const DATA = path.join(ROOT, 'data');
const LOG_DIR = path.join(ROOT, 'logs');
// Optional overrides let a second supervisor (for example a phone-only fallback
// running beside the fixed worker relay) keep its own address/state/log files.
const URL_FILE = process.env.TUNNEL_URL_FILE || path.join(DATA, 'public_url.txt');
const STATE_FILE = process.env.TUNNEL_STATE_FILE || path.join(DATA, 'tunnel-state.json');
const LOG_FILE = process.env.TUNNEL_LOG_FILE || path.join(LOG_DIR, 'tunnel.log');
const envNumber = (name, fallback, min) => {
  const value = Number(process.env[name]);
  return process.env[name] !== undefined && Number.isFinite(value) ? Math.max(min, value) : fallback;
};
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const SAFE_CODE = /^[a-z0-9_]{1,40}$/;
const safeCode = value => {
  const code = String(value || 'error').toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 40);
  return SAFE_CODE.test(code) ? code : 'error';
};
fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
fs.mkdirSync(LOG_DIR, { recursive: true, mode: 0o700 });

function log(msg) {
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 1024 * 1024) {
      fs.renameSync(LOG_FILE, `${LOG_FILE}.1`);
      fs.chmodSync(`${LOG_FILE}.1`, 0o600);
    }
  } catch { /* rotation is best effort */ }
  try { fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} [tunnel-watch] ${msg}\n`, { mode: 0o600 }); } catch { /* ignore */ }
}

function writeFileAtomic(file, content) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------
const ORIGIN = process.env.DESK_ORIGIN || 'http://127.0.0.1:8787';
const CLOUDFLARE_BIN = process.env.CLOUDFLARED_BIN || path.join(ROOT, 'bin', 'cloudflared');
const RESERVED = new Set(['api', 'www', 'developers', 'docs', 'blog', 'community', 'support']);

// A named tunnel is optional: without a token and its public hostname this
// returns null and the supervisor uses the Quick Tunnel. The token is
// only passed to the child through its environment, never written to logs.
function loadNamedCloudflare() {
  let token = typeof process.env.CLOUDFLARE_TUNNEL_TOKEN === 'string' ? process.env.CLOUDFLARE_TUNNEL_TOKEN.trim() : '';
  let url = typeof process.env.CLOUDFLARE_TUNNEL_URL === 'string' ? process.env.CLOUDFLARE_TUNNEL_URL.trim() : '';
  if (!token || !url) {
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'cloudflare-tunnel.json'), 'utf8'));
      if (!token && cfg && typeof cfg.token === 'string') token = cfg.token.trim();
      if (!url && cfg && typeof cfg.url === 'string') url = cfg.url.trim();
    } catch { /* no private named-tunnel configuration present */ }
  }
  if (!token || !url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || !parsed.hostname) return null;
    return { token, url: parsed.origin };
  } catch { return null; }
}
const NAMED_CLOUDFLARE = loadNamedCloudflare();

const PROVIDERS = {
  cloudflare: {
    name: 'cloudflare',
    command: CLOUDFLARE_BIN,
    args: ['tunnel', '--no-autoupdate', '--url', ORIGIN],
    startTimeoutMs: envNumber('CLOUDFLARE_START_TIMEOUT_MS', 30000, 1000),
    graceMs: envNumber('CLOUDFLARE_GRACE_MS', envNumber('TUNNEL_WATCH_GRACE_MS', 45000, 1000), 1000),
    // A freshly issued Quick Tunnel hostname can take a while to appear in public
    // DNS even though the connector is registered. NXDOMAIN inside this window is
    // treated as propagation, not as a dead tunnel: recycle only if DNS is still
    // missing after this deadline.
    dnsGraceMs: envNumber('CLOUDFLARE_DNS_GRACE_MS', 1800000, 1000),
    intervalMs: envNumber('TUNNEL_WATCH_INTERVAL_MS', 15000, 1000),
    failLimit: Math.floor(envNumber('TUNNEL_WATCH_FAILURES', 3, 1)),
    probeAttempts: 1,
    probeTimeoutMs: 8000,
    onLine(line, ctx) {
      // eslint-disable-next-line no-control-regex
      const clean = line.replace(/\x1b\[[0-9;]*m/g, '');
      if (/ERR |FTL |failed to|error/i.test(clean) && clean.includes('trycloudflare.com')) {
        log('cloudflared reported a tunnel error');
      }
      for (const m of clean.matchAll(/https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.trycloudflare\.com\b/gi)) {
        if (!RESERVED.has(m[1].toLowerCase())) ctx.onUrl(`https://${m[1].toLowerCase()}.trycloudflare.com`);
      }
    },
  },
  localtunnel: {
    name: 'localtunnel',
    command: process.execPath,
    args: [path.join(SCRIPTS, 'tunnel-localtunnel-runner.mjs')],
    env: {
      TUNNEL_LOCAL_PORT: String(new URL(ORIGIN).port || 80),
      LOCALTUNNEL_HOST: process.env.LOCALTUNNEL_HOST || 'https://localtunnel.me',
      LOCALTUNNEL_SUBDOMAIN: process.env.LOCALTUNNEL_SUBDOMAIN || '',
      LOCALTUNNEL_CONNECTIONS: process.env.LOCALTUNNEL_CONNECTIONS || '2',
    },
    startTimeoutMs: envNumber('LOCALTUNNEL_START_TIMEOUT_MS', 30000, 1000),
    graceMs: envNumber('LOCALTUNNEL_GRACE_MS', 8000, 500),
    intervalMs: envNumber('LOCALTUNNEL_INTERVAL_MS', 15000, 500),
    failLimit: Math.floor(envNumber('LOCALTUNNEL_FAILURES', 3, 1)),
    probeAttempts: 2,
    probeTimeoutMs: 8000,
    onLine(line, ctx) {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.event === 'url' && typeof msg.url === 'string') {
        try {
          const parsed = new URL(msg.url);
          if (parsed.protocol === 'https:' && parsed.hostname.endsWith('.loca.lt')) ctx.onUrl(msg.url);
        } catch { /* ignore malformed */ }
      } else if (msg.event === 'error' || msg.event === 'fatal' || msg.event === 'subdomain_unavailable') {
        log(`localtunnel connector reported ${msg.event} (${safeCode(msg.code)})`);
      }
    },
  },
};

// Named tunnel first when the owner has provisioned one. Publication waits for
// cloudflared to register a real connection; the public hostname comes from
// configuration because a token-run connector does not print its route.
if (NAMED_CLOUDFLARE) {
  PROVIDERS['cloudflare-named'] = {
    name: 'cloudflare-named',
    command: CLOUDFLARE_BIN,
    args: ['tunnel', '--no-autoupdate', 'run'],
    env: { TUNNEL_TOKEN: NAMED_CLOUDFLARE.token },
    startTimeoutMs: envNumber('CLOUDFLARE_NAMED_START_TIMEOUT_MS', 30000, 1000),
    graceMs: envNumber('TUNNEL_WATCH_GRACE_MS', 45000, 1000),
    intervalMs: envNumber('TUNNEL_WATCH_INTERVAL_MS', 15000, 1000),
    failLimit: Math.floor(envNumber('TUNNEL_WATCH_FAILURES', 3, 1)),
    probeAttempts: 1,
    probeTimeoutMs: 8000,
    onLine(line, ctx) {
      const clean = line.replace(/\x1b\[[0-9;]*m/g, '');
      if (/Registered tunnel connection/i.test(clean)) ctx.onUrl(NAMED_CLOUDFLARE.url);
    },
  };
}

const DEFAULT_ORDER = [...(NAMED_CLOUDFLARE ? ['cloudflare-named'] : []), 'cloudflare'];
const CONFIGURED_ORDER = (process.env.TUNNEL_PROVIDERS || DEFAULT_ORDER.join(','))
  .split(',').map(s => s.trim()).filter(name => Object.hasOwn(PROVIDERS, name));
const ORDER = CONFIGURED_ORDER.length ? [...new Set(CONFIGURED_ORDER)] : [...DEFAULT_ORDER];
const COOLDOWN_BASE_MS = envNumber('TUNNEL_COOLDOWN_MS', 10000, 1000);
const COOLDOWN_MAX_MS = envNumber('TUNNEL_COOLDOWN_MAX_MS', 300000, COOLDOWN_BASE_MS);
const CLOUDFLARE_PREFLIGHT_COOLDOWN_MS = envNumber('CLOUDFLARE_PREFLIGHT_COOLDOWN_MS', 45000, 1000);
const LAST_RESORT_AFTER_FAILURES = Math.floor(envNumber('TUNNEL_LAST_RESORT_AFTER_FAILURES', 2, 1));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

let current = null; // { provider, url, since }
let stopping = false;
let activeFinish = null;
let cloudflarePreflightBlockedUntil = 0;
const providerFailures = new Map();
const cooldownUntil = new Map();

function publish(url, provider) {
  if (current && current.url === url && current.provider === provider) return;
  current = { provider, url, since: new Date().toISOString() };
  writeFileAtomic(URL_FILE, `${url}\n`);
  writeFileAtomic(STATE_FILE, `${JSON.stringify({ active: true, ...current, pid: process.pid, updatedAt: new Date().toISOString() })}\n`);
  providerFailures.set(provider, 0);
  log(`published ${url} via ${provider}`);
}

function unpublish() {
  if (!current) return;
  const { provider, url } = current;
  current = null;
  try { fs.unlinkSync(URL_FILE); } catch { /* already gone */ }
  try {
    writeFileAtomic(STATE_FILE, `${JSON.stringify({ active: false, lastProvider: provider, lastUrl: url, pid: process.pid, updatedAt: new Date().toISOString() })}\n`);
  } catch { /* best effort */ }
  log(`unpublished ${url} via ${provider}`);
}

function recordFailure(name) {
  const count = (providerFailures.get(name) || 0) + 1;
  providerFailures.set(name, count);
  const wait = clamp(COOLDOWN_BASE_MS * 2 ** (count - 1), COOLDOWN_BASE_MS, COOLDOWN_MAX_MS);
  cooldownUntil.set(name, Date.now() + wait);
  log(`${name} cooling down ${Math.round(wait / 1000)}s after failure ${count}`);
}

function cloudflareReachable(timeoutMs = 4000) {
  return new Promise(resolve => {
    let settled = false;
    const socket = net.connect({ host: 'api.trycloudflare.com', port: 443 });
    const finish = ok => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.destroy(); } catch { /* already closed */ }
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

async function orderForRound() {
  const order = [...ORDER];
  if (order[0] === 'cloudflare' && order.length > 1) {
    const ok = await cloudflareReachable();
    if (!ok) {
      // Do not spawn cloudflared that is certain to time out; re-check later.
      cloudflarePreflightBlockedUntil = Date.now() + CLOUDFLARE_PREFLIGHT_COOLDOWN_MS;
      cooldownUntil.set('cloudflare', Math.max(cooldownUntil.get('cloudflare') || 0, cloudflarePreflightBlockedUntil));
      order.push(order.shift());
      log('cloudflare api unreachable; trying HTTPS tunnel providers first');
    }
  }
  return order;
}

async function pickProvider(order) {
  while (!stopping) {
    const now = Date.now();
    const preferred = order.filter(name => !PROVIDERS[name].lastResort);
    const fallbacks = order.filter(name => PROVIDERS[name].lastResort);
    // A provider blocked by the cheap preflight does not count as a candidate.
    const candidates = preferred.filter(name => !(name === 'cloudflare' && cloudflarePreflightBlockedUntil > now));
    const ready = candidates.find(name => (cooldownUntil.get(name) || 0) <= now);
    if (ready) return ready;
    // localtunnel shows real browsers a confirmation page, so only hand over
    // to it after every other usable provider has failed repeatedly, or when
    // it is the only provider configured.
    const fallbackReady = fallbacks.find(name => (cooldownUntil.get(name) || 0) <= now);
    if (fallbackReady && (candidates.length === 0 || candidates.every(name => (providerFailures.get(name) || 0) >= LAST_RESORT_AFTER_FAILURES))) {
      if (candidates.length) log('preferred providers keep failing; falling back to last-resort localtunnel');
      return fallbackReady;
    }
    const waitingFor = candidates.length ? candidates : order;
    const next = Math.min(...waitingFor.map(name => cooldownUntil.get(name) || now + 250));
    await sleep(Math.max(50, Math.min(1000, next - now)));
  }
  return null;
}

// Run one provider child until it fails to publish, exits, or stops passing
// the public health probe. Resolves { reason } after cleaning up.
function runProvider(name) {
  return new Promise(resolve => {
    const cfg = PROVIDERS[name];
    let done = false;
    let publishedUrl = null;
    let publishedAt = 0;
    let dnsPendingLogged = false;
    let healthFailures = 0;
    let healthConfirmed = false;
    let startTimer = null;
    let watchTimer = null;
    let generation = 0;
    let child = null;

    const finish = outcome => {
      if (done) return;
      done = true;
      activeFinish = null;
      generation++;
      if (startTimer) clearTimeout(startTimer);
      if (watchTimer) clearTimeout(watchTimer);
      if (child && child.exitCode === null && child.signalCode === null) {
        try { child.kill('SIGTERM'); } catch { /* already gone */ }
        const hardStop = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 4000);
        hardStop.unref();
        child.once('exit', () => clearTimeout(hardStop));
      }
      if (publishedUrl) unpublish();
      if (outcome.reason !== 'signal') log(`provider ${name} ended (${outcome.reason})`);
      resolve(outcome);
    };
    activeFinish = finish;

    const onUrl = url => {
      if (done || publishedUrl) return;
      publishedUrl = url;
      publishedAt = Date.now();
      if (startTimer) { clearTimeout(startTimer); startTimer = null; }
      publish(url, name);
      const myGeneration = ++generation;
      healthFailures = 0;
      healthConfirmed = false;
      watchTimer = setTimeout(() => checkHealth(myGeneration), cfg.graceMs);
    };

    const checkHealth = async myGeneration => {
      watchTimer = null;
      if (done || myGeneration !== generation || !publishedUrl) return;
      let ok = false;
      let lastReason = 'probe_error';
      for (let attempt = 0; attempt < cfg.probeAttempts; attempt++) {
        if (done || myGeneration !== generation) return;
        try {
          const result = await probePublicEndpoint(publishedUrl, { timeout: cfg.probeTimeoutMs });
          if (result.ok) { ok = true; break; }
          lastReason = result.reason;
        } catch { lastReason = 'probe_error'; }
      }
      if (done || myGeneration !== generation || !publishedUrl) return;
      if (ok) {
        if (healthFailures > 0) log(`public endpoint reachable again after ${healthFailures} failed check(s)`);
        else if (!healthConfirmed) log('public endpoint verified reachable');
        healthFailures = 0;
        dnsPendingLogged = false;
        healthConfirmed = true;
      } else if (cfg.dnsGraceMs && /^dns_/.test(lastReason) && Date.now() - publishedAt < cfg.dnsGraceMs) {
        // The tunnel is registered; only Cloudflare's DNS record for the new hostname is late.
        // Keep this connector and hostname alive instead of resetting the propagation clock.
        if (!dnsPendingLogged) {
          log(`public hostname not in DNS yet (${safeCode(lastReason)}); keeping tunnel alive up to ${Math.round(cfg.dnsGraceMs / 60000)} min for Cloudflare to publish it`);
          dnsPendingLogged = true;
        }
        watchTimer = setTimeout(() => checkHealth(myGeneration), cfg.intervalMs);
        return;
      } else {
        healthFailures++;
        log(`public endpoint check failed (${healthFailures}/${cfg.failLimit}, ${safeCode(lastReason)})`);
        if (healthFailures >= cfg.failLimit) { finish({ reason: 'unhealthy' }); return; }
      }
      watchTimer = setTimeout(() => checkHealth(myGeneration), cfg.intervalMs);
    };

    log(`starting ${name} tunnel to ${ORIGIN}`);
    try {
      child = spawn(cfg.command, cfg.args, {
        cwd: ROOT,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, NO_COLOR: '1', ...(cfg.env || {}) },
      });
    } catch (error) {
      log(`${name} spawn failed: ${safeCode(error?.code || error?.name)}`);
      finish({ reason: 'spawn_failed' });
      return;
    }

    startTimer = setTimeout(() => {
      if (done || publishedUrl) return;
      log(`${name} did not publish an address within ${Math.round(cfg.startTimeoutMs / 1000)}s`);
      finish({ reason: 'start_timeout' });
    }, cfg.startTimeoutMs);

    for (const stream of [child.stdout, child.stderr]) {
      if (!stream) continue;
      let buf = '';
      stream.setEncoding('utf8');
      stream.on('data', chunk => {
        if (done) return;
        buf += chunk;
        let at;
        while ((at = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, at).trim();
          buf = buf.slice(at + 1);
          if (line) { try { cfg.onLine(line, { onUrl }); } catch { /* ignore malformed output */ } }
        }
        if (buf.length > 65536) buf = buf.slice(-4096);
      });
    }
    child.on('error', error => {
      log(`${name} process error: ${safeCode(error?.code || error?.name)}`);
      finish({ reason: 'spawn_error' });
    });
    child.on('exit', (code, signal) => {
      log(`${name} process exited (code=${code ?? 'null'} signal=${signal ?? 'none'})`);
      finish({ reason: publishedUrl ? 'exited' : 'exited_without_url' });
    });
  });
}

function stop(signal) {
  if (stopping) return;
  stopping = true;
  log(`received ${signal}; stopping`);
  if (activeFinish) activeFinish({ reason: 'signal' });
  // runProvider cleanup is synchronous up to its resolve; leave a moment for
  // the child's SIGTERM, then make sure launchd sees a clean exit.
  setTimeout(() => process.exit(0), 800);
}
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));
process.on('exit', () => { if (current) unpublish(); });
process.on('uncaughtException', error => {
  log(`supervisor error (${safeCode(error?.code || error?.name)})`);
  process.exit(1);
});
process.on('unhandledRejection', error => {
  log(`supervisor rejection (${safeCode(error?.code || error?.name)})`);
  process.exit(1);
});

async function main() {
  log(`supervisor started (pid ${process.pid}, providers ${ORDER.join(' > ')})`);
  while (!stopping) {
    const order = await orderForRound();
    if (stopping) break;
    const name = await pickProvider(order);
    if (!name || stopping) break;
    const outcome = await runProvider(name);
    if (stopping) break;
    if (outcome.reason === 'signal') break;
    recordFailure(name);
  }
}

main().catch(error => {
  log(`supervisor fatal (${safeCode(error?.code || error?.name)})`);
  process.exit(1);
});
