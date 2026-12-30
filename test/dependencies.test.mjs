// Regression guard for the optional legacy localtunnel provider.
// localtunnel@2.0.2 pins axios 0.21.4, which is affected by a long list of
// axios advisories. package.json overrides that transitive dependency to the
// patched 0.36.x line; this test makes sure the override is present and that
// the one axios call localtunnel makes (GET host/?new with responseType json)
// still works against a local stand-in for the tunnel service.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

test('dependencies: localtunnel resolves a patched axios and still fetches tunnel metadata', async (t) => {
  const axiosVersion = require('axios/package.json').version;
  const [major, minor] = axiosVersion.split('.').map(Number);
  assert.ok(major > 0 || minor >= 36, `axios ${axiosVersion} is older than the first patched 0.36.0 release`);

  let seen = null;
  const server = http.createServer((req, res) => {
    seen = { method: req.method, url: req.url, accept: req.headers.accept };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      id: 'dependency-probe', ip: '127.0.0.1', port: 1,
      url: 'https://dependency-probe.loca.lt', cached_url: 'https://dependency-probe.loca.lt', max_conn_count: 2,
    }));
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const host = `http://127.0.0.1:${server.address().port}`;

  const Tunnel = require('localtunnel/lib/Tunnel');
  const tunnel = new Tunnel({ host, port: 8787, local_host: '127.0.0.1' });
  tunnel._establish = function probeEstablish(info) { this.emit('url', info.url); };

  const info = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('localtunnel _init timed out')), 5000);
    tunnel._init((err, value) => { clearTimeout(timer); if (err) reject(err); else resolve(value); });
  });
  assert.deepEqual(seen && { method: seen.method, url: seen.url }, { method: 'GET', url: '/?new' });
  assert.equal(info.name, 'dependency-probe');
  assert.equal(info.url, 'https://dependency-probe.loca.lt');
  assert.equal(info.remote_host, '127.0.0.1');
  assert.equal(info.max_conn, 2);
});
