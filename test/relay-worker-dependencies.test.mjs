// Regression guard for the relay Worker's dev toolchain.
// wrangler → miniflare pins ws exactly to 8.23.1, which is affected by two
// high-severity WebSocket frame-parsing denial-of-service advisories
// (GHSA-w7p6-25gg-jppr patched in 8.23.2, GHSA-25qv-j4h4-x525 patched in
// 8.23.4). relay/worker/package.json overrides that transitive dependency to
// the patched 8.23.x line. These checks are static so they also run in CI,
// where only the root package's dependencies are installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const workerDir = path.join(root, 'relay', 'worker');

function parseVersion(text) {
  return text.split('.').map(Number);
}

function atLeast(actual, minimum) {
  const a = parseVersion(actual);
  const b = parseVersion(minimum);
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return true;
}

test('relay worker: ws override resolves to a patched 8.23.x release', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(workerDir, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(workerDir, 'package-lock.json'), 'utf8'));
  const pinned = manifest.overrides && manifest.overrides.ws;
  assert.match(String(pinned), /^8\.23\.\d+$/, 'relay/worker/package.json must override ws on the 8.23.x line');
  assert.ok(atLeast(pinned, '8.23.4'), `ws override ${pinned} is older than the first release patched for both advisories`);

  const copies = Object.entries(lock.packages)
    .filter(([key]) => key === 'node_modules/ws' || key.endsWith('/node_modules/ws'));
  assert.ok(copies.length > 0, 'the worker lockfile should still contain ws');
  for (const [key, entry] of copies) {
    assert.ok(atLeast(entry.version, '8.23.4'), `${key} is pinned to vulnerable ws ${entry.version}`);
    assert.equal(entry.dev, true, `${key} is expected to stay a dev-only dependency`);
  }

  // miniflare itself still declares the exact vulnerable pin; the override is
  // what keeps the installed tree patched, so make sure it is present.
  const miniflare = lock.packages['node_modules/miniflare'];
  assert.ok(miniflare, 'wrangler should still pull in miniflare');
  assert.equal(miniflare.dependencies.ws, '8.23.1');
});

test('lockfiles resolve only from the public npm registry', () => {
  for (const rel of ['package-lock.json', path.join('relay', 'worker', 'package-lock.json')]) {
    const lock = JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
    for (const [key, entry] of Object.entries(lock.packages)) {
      if (!entry.resolved) continue;
      assert.ok(entry.resolved.startsWith('https://registry.npmjs.org/'), `${rel} → ${key || '(root)'} resolved from ${entry.resolved}`);
    }
  }
});
