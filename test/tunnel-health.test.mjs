import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  parseHealthResponse,
  resolvePublic,
  httpsHealth,
  probePublicEndpoint,
} from '../scripts/tunnel-health.mjs';

test('health probe accepts only the Claude Desk health payload', () => {
  assert.deepEqual(parseHealthResponse(200, '{"ok":true,"service":"claude-desk"}'), { ok: true });
  for (const [status, body] of [
    [530, '<html>origin unavailable</html>'],
    [502, '{"ok":true,"service":"claude-desk"}'],
    [200, '<html>not json</html>'],
    [200, '{"ok":false,"service":"claude-desk"}'],
    [200, '{"ok":true,"service":"someone-else"}'],
    [200, 'null'],
  ]) {
    const result = parseHealthResponse(status, body);
    assert.equal(result.ok, false, `${status} ${body}`);
    assert.match(result.reason, /^http_|^bad_|^invalid_/);
  }
});

test('public DNS resolution tries both resolvers and reports NXDOMAIN without leaking errors', async () => {
  const seen = [];
  class FakeResolver {
    constructor(options) { this.options = options; }
    setServers(servers) { this.servers = servers; seen.push(servers); }
    async resolve4(host) {
      assert.equal(host, 'example.trycloudflare.com');
      if (this.servers[0] === '1.1.1.1') throw Object.assign(new Error('private detail'), { code: 'ENOTFOUND' });
      return ['104.16.230.132', '104.16.231.132'];
    }
  }
  const result = await resolvePublic('example.trycloudflare.com', { ResolverImpl: FakeResolver });
  assert.deepEqual(result, { ok: true, ip: '104.16.230.132' });
  assert.deepEqual(seen.map(x => x[0]), ['1.1.1.1', '8.8.8.8']);

  const down = await resolvePublic('gone.trycloudflare.com', {
    ResolverImpl: class {
      setServers() {}
      async resolve4() { throw Object.assign(new Error('private detail'), { code: 'ENOTFOUND' }); }
    },
  });
  assert.deepEqual(down, { ok: false, reason: 'dns_enotfound' });

  const empty = await resolvePublic('empty.trycloudflare.com', {
    ResolverImpl: class {
      setServers() {}
      async resolve4() { return []; }
    },
  });
  assert.deepEqual(empty, { ok: false, reason: 'dns_empty' });
});

function fakeHttps({ status = 200, chunks = [], delay = false } = {}) {
  const calls = [];
  function request(options, onResponse) {
    calls.push(options);
    const req = new EventEmitter();
    req.end = () => {
      if (delay) { setImmediate(() => req.emit('timeout')); return; }
      queueMicrotask(() => {
        const res = new EventEmitter();
        res.statusCode = status;
        res.setEncoding = () => {};
        onResponse(res);
        for (const chunk of chunks) res.emit('data', chunk);
        res.emit('end');
      });
    };
    return req;
  }
  return { calls, request };
}

test('HTTPS health check pins the resolved edge IP while keeping the public hostname for SNI and Host', async () => {
  const fake = fakeHttps({ chunks: ['{"ok":true,', '"service":"claude-desk"}'] });
  const result = await httpsHealth('example.trycloudflare.com', '104.16.230.132', { request: fake.request });
  assert.deepEqual(result, { ok: true });
  assert.equal(fake.calls.length, 1);
  const options = fake.calls[0];
  assert.equal(options.host, '104.16.230.132');
  assert.equal(options.servername, 'example.trycloudflare.com');
  assert.equal(options.headers.Host, 'example.trycloudflare.com');
  assert.equal(options.path, '/api/health');
  assert.equal(options.timeout, 8000);
});

test('HTTPS probe classifies edge failures and timeouts as unhealthy', async () => {
  const badEdge = fakeHttps({ status: 530, chunks: ['<html>unavailable</html>'] });
  assert.deepEqual(await httpsHealth('example.trycloudflare.com', '104.16.230.132', { request: badEdge.request }), { ok: false, reason: 'http_530' });

  const timed = fakeHttps({ delay: true });
  const orig = timed.request;
  const request = (options, onResponse) => {
    const req = orig(options, onResponse);
    req.destroy = () => queueMicrotask(() => req.emit('error', Object.assign(new Error('socket destroyed'), { code: 'ETIMEOUT' })));
    return req;
  };
  assert.deepEqual(await httpsHealth('example.trycloudflare.com', '104.16.230.132', { request }), { ok: false, reason: 'http_timeout' });

  const refused = options => {
    const req = new EventEmitter();
    req.end = () => queueMicrotask(() => req.emit('error', Object.assign(new Error('private address'), { code: 'ECONNREFUSED' })));
    return req;
  };
  assert.deepEqual(await httpsHealth('example.trycloudflare.com', '104.16.230.132', { request: refused }), { ok: false, reason: 'http_econnrefused' });
});

test('end-to-end tunnel probe skips HTTPS when public DNS says the hostname is gone', async () => {
  let requested = false;
  const gone = await probePublicEndpoint('https://gone.trycloudflare.com', {
    ResolverImpl: class { setServers() {} async resolve4() { throw Object.assign(new Error('nx'), { code: 'ENOTFOUND' }); } },
    request: () => { requested = true; throw new Error('must not connect'); },
  });
  assert.deepEqual(gone, { ok: false, reason: 'dns_enotfound' });
  assert.equal(requested, false);

  const fake = fakeHttps({ chunks: ['{"ok":true,"service":"claude-desk"}'] });
  const healthy = await probePublicEndpoint('https://demo-tunnel.trycloudflare.com/api/ignored?x=1', {
    ResolverImpl: class { setServers() {} async resolve4() { return ['104.16.230.132']; } },
    request: fake.request,
  });
  assert.deepEqual(healthy, { ok: true });
  assert.equal(fake.calls[0].path, '/api/health');
});
