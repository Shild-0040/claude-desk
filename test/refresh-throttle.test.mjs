import test from 'node:test';
import assert from 'node:assert/strict';
import { MacOutbox } from '../src/runner.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('refreshWindows reuses the tmux pane listing within its TTL while direct discovery still runs every call', async (t) => {
  const host = {
    refreshes: 0, direct: 0,
    async refresh() { host.refreshes++; },
    isManaged: () => false,
    async refreshDirect() { host.direct++; },
    clearDirect() {},
  };
  const registry = [{ id: 'ext', pid: 202 }];
  const runner = new MacOutbox({ vault: { listRegistry: () => registry }, host, windowRefreshTtlMs: 80 });
  t.after(() => runner.shutdown());
  assert.equal(runner.windowRefreshTtlMs, 80);

  await runner.refreshWindows();
  assert.equal(host.refreshes, 1); assert.equal(host.direct, 1);

  // Back-to-back polls (overview + conversation fetch, or two tabs) reuse the pane map.
  await runner.refreshWindows();
  await runner.refreshWindows();
  assert.equal(host.refreshes, 1, 'tmux is not spawned again inside the TTL');
  assert.equal(host.direct, 3, 'the cheap registry-based decision still runs on every call');

  // force bypasses the cache for callers that need an immediate listing.
  await runner.refreshWindows({ force: true });
  assert.equal(host.refreshes, 2);
  assert.equal(host.direct, 4);

  // Once the TTL has elapsed the next poll refreshes again.
  await sleep(100);
  await runner.refreshWindows();
  assert.equal(host.refreshes, 3);

  // A host without refreshDirect is supported exactly as before.
  const plain = { refreshes: 0, async refresh() { plain.refreshes++; } };
  const minimal = new MacOutbox({ vault: {}, host: plain, windowRefreshTtlMs: 1000 });
  t.after(() => minimal.shutdown());
  await minimal.refreshWindows();
  await minimal.refreshWindows();
  assert.equal(plain.refreshes, 1);
});

test('the default pane-map TTL is short enough for live status but long enough to cover a phone poll', () => {
  const runner = new MacOutbox({ vault: {}, host: null });
  try {
    assert.ok(runner.windowRefreshTtlMs >= 1500 && runner.windowRefreshTtlMs <= 3000);
  } finally { runner.shutdown(); }
});
