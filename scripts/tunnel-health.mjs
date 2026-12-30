// Zero-dependency liveness probe for the public Quick Tunnel endpoint.
// The local system resolver may cache NXDOMAIN, so DNS is asked directly from
// two independent public resolvers. HTTPS then connects to the resolved edge
// address while keeping the public hostname for SNI, certificate validation and
// the Host header. Only an explicit Claude Desk health payload counts as up.
import { Resolver } from 'node:dns/promises';
import https from 'node:https';

const DNS_GROUPS = [['1.1.1.1', '1.0.0.1'], ['8.8.8.8', '8.8.4.4']];
const MAX_BODY = 4096;

function safeCode(value, fallback) {
  return String(value || fallback).toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 40);
}

export function parseHealthResponse(statusCode, body) {
  if (statusCode !== 200) return { ok: false, reason: `http_${statusCode}` };
  let data;
  try { data = JSON.parse(body); } catch { return { ok: false, reason: 'invalid_health_json' }; }
  if (!data || typeof data !== 'object' || data.ok !== true || data.service !== 'claude-desk') {
    return { ok: false, reason: 'bad_health_payload' };
  }
  return { ok: true };
}

export async function resolvePublic(hostname, { ResolverImpl = Resolver, groups = DNS_GROUPS } = {}) {
  let reason = 'dns_error';
  for (const servers of groups) {
    try {
      const resolver = new ResolverImpl({ timeout: 3500, tries: 1 });
      resolver.setServers(servers);
      const addresses = await resolver.resolve4(hostname);
      if (addresses.length) return { ok: true, ip: addresses[0] };
      reason = 'dns_empty';
    } catch (error) {
      reason = `dns_${safeCode(error?.code, 'error')}`;
    }
  }
  return { ok: false, reason };
}

export function httpsHealth(hostname, address, { request = https.request, timeout = 8000 } = {}) {
  return new Promise(resolve => {
    let settled = false;
    const finish = result => { if (!settled) { settled = true; resolve(result); } };
    let req;
    try {
      req = request({
        host: address,
        servername: hostname,
        port: 443,
        path: '/api/health',
        method: 'GET',
        headers: { Host: hostname, Accept: 'application/json', 'User-Agent': 'claude-desk-tunnel-watch/1' },
        timeout,
      }, res => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { if (body.length < MAX_BODY) body += String(chunk); });
        res.on('end', () => finish(parseHealthResponse(res.statusCode, body)));
        res.on('error', error => finish({ ok: false, reason: `http_${safeCode(error?.code, 'response_error')}` }));
      });
      req.on('timeout', () => {
        finish({ ok: false, reason: 'http_timeout' });
        try { req.destroy(Object.assign(new Error('probe timeout'), { code: 'ETIMEOUT' })); } catch { /* already closed */ }
      });
      req.on('error', error => finish({ ok: false, reason: `http_${safeCode(error?.code, 'error')}` }));
      req.end();
    } catch (error) {
      finish({ ok: false, reason: `http_${safeCode(error?.code, 'error')}` });
    }
  });
}

export async function probePublicEndpoint(url, options = {}) {
  let hostname;
  try { hostname = new URL(url).hostname; } catch { return { ok: false, reason: 'bad_url' }; }
  const resolved = await resolvePublic(hostname, options);
  if (!resolved.ok) return resolved;
  return httpsHealth(hostname, resolved.ip, options);
}
