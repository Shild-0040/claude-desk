#!/usr/bin/env node
// Child process used by scripts/tunnel.mjs when Cloudflare Quick Tunnel is
// unreachable from the current network. It opens a localtunnel HTTPS endpoint
// to the local Claude Desk server and reports only the public URL as one JSON
// line on stdout. All lifecycle logging is done by the supervisor.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const localtunnel = require('localtunnel');
// The free localtunnel server advertises max_conn_count=2, and the upstream
// client opens only that many sockets. Under real browser concurrency those
// two channels saturate or one half-closes, and the edge answers "502 Bad
// Gateway" after ~10 s. The server accepts more sockets on the same tunnel
// port, so the client-side pool can be raised (range 2–24, default 2).
const LT_CONNECTIONS = clampInt(process.env.LOCALTUNNEL_CONNECTIONS, 2, 2, 24);
const Tunnel = require('localtunnel/lib/Tunnel');
const originalGetInfo = Tunnel.prototype._getInfo;
Tunnel.prototype._getInfo = function patchedGetInfo(body) {
  const info = originalGetInfo.call(this, body);
  info.max_conn = Math.max(info.max_conn || 1, LT_CONNECTIONS);
  return info;
};

const emit = obj => {
  try { process.stdout.write(`${JSON.stringify(obj)}\n`); } catch { /* supervisor gone */ }
};
function clampInt(value, fallback, min, max) {
  const n = Number(value);
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback;
}
const safeCode = error => String(error?.code || error?.name || 'error').toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 40);

const port = Number(process.env.TUNNEL_LOCAL_PORT || 8787);
const host = process.env.LOCALTUNNEL_HOST || 'https://localtunnel.me';
const subdomain = (process.env.LOCALTUNNEL_SUBDOMAIN || '').trim().toLowerCase();
const baseOptions = { port, host, local_host: '127.0.0.1' };

process.on('uncaughtException', error => { emit({ event: 'fatal', code: safeCode(error) }); process.exit(1); });
process.on('unhandledRejection', error => { emit({ event: 'fatal', code: safeCode(error) }); process.exit(1); });

async function open(options) {
  const tunnel = await localtunnel(options);
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    try { tunnel.close(); } catch { /* already closed */ }
    setTimeout(() => process.exit(0), 150).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  tunnel.on('error', error => {
    // The connector reopens dead sockets on its own, but a remote refusal
    // usually means the session is gone. Exit so the supervisor gets a fresh
    // endpoint (and publishes whatever address it receives).
    emit({ event: 'error', code: safeCode(error) });
    setTimeout(() => process.exit(1), 100).unref();
  });
  return tunnel;
}

async function main() {
  let tunnel = null;
  if (subdomain) {
    try {
      tunnel = await open({ ...baseOptions, subdomain });
    } catch (error) {
      emit({ event: 'subdomain_unavailable', code: safeCode(error) });
    }
  }
  if (!tunnel) tunnel = await open(baseOptions);
  if (!tunnel.url) throw Object.assign(new Error('no url'), { code: 'no_url' });
  emit({ event: 'url', url: tunnel.url });
}

main().catch(error => { emit({ event: 'fatal', code: safeCode(error) }); process.exit(2); });
