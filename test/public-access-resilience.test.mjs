// Regression tests for the public-access hardening (2026-12-29):
//  - overview retry backoff used by public/assets/app.js when the tunnel drops a request;
//  - Mac new-window cwd normalisation (pure helper used by POST /api/windows/mac).
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRequestedCwd } from '../src/server.mjs';

await import('../public/assets/desk-logic.js');
const L = globalThis.CadDeskLogic;

test('overview retry backoff is 1s/2s/4s then capped at 8s and always returns a usable delay', () => {
  assert.equal(typeof L.overviewRetryDelay, 'function');
  assert.deepEqual([1, 2, 3, 4].map(L.overviewRetryDelay), [1000, 2000, 4000, 8000]);
  assert.equal(L.overviewRetryDelay(5), 8000);
  assert.equal(L.overviewRetryDelay(50), 8000);
  // Malformed counters must never produce NaN/0/negative timers that would spin the retry loop.
  for (const bad of [0, -1, -99, NaN, Infinity, -Infinity, 'nope', undefined, null]) {
    assert.equal(L.overviewRetryDelay(bad), 1000, `counter ${String(bad)}`);
  }
});

test('normalizeRequestedCwd expands only shell-style home paths and trims surrounding whitespace', () => {
  const home = '/Users/example';
  assert.equal(normalizeRequestedCwd(home, home), home);
  assert.equal(normalizeRequestedCwd('~', home), home);
  assert.equal(normalizeRequestedCwd('~/', home), home);
  assert.equal(normalizeRequestedCwd('~/work/demo', home), '/Users/example/work/demo');
  assert.equal(normalizeRequestedCwd('  /Users/dev/desk-app/\n', home), '/Users/dev/desk-app/');
  assert.equal(normalizeRequestedCwd('~otheruser/x', home), '~otheruser/x', 'another user\'s home is not expanded');
  assert.equal(normalizeRequestedCwd('~work', home), '~work');
  assert.equal(normalizeRequestedCwd('/etc', home), '/etc', 'no trust decision is made here');
  assert.equal(normalizeRequestedCwd('', home), '');
  assert.equal(normalizeRequestedCwd('   ', home), '');
  assert.equal(normalizeRequestedCwd(null, home), null);
  assert.equal(normalizeRequestedCwd(undefined, home), undefined);
  assert.equal(normalizeRequestedCwd(42, home), 42);
});

// The browser script is shipped as-is; make sure the retry wiring is really present and the
// old one-shot failure text no longer replaces it.
test('app.js ships automatic overview reconnect wiring', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../public/assets/app.js', import.meta.url), 'utf8');
  assert.match(src, /正在重连/);
  assert.match(src, /overviewRetryDelay\(state\.overviewFailures\)/);
  assert.match(src, /scheduleOverviewRetry\(delay\)/);
  assert.match(src, /if \(!state\.entered\) \{ state\.entered = true; enterWorkspaceFromOverview\(data\); \}/);
  assert.doesNotMatch(src, /请确认 Mac 上的 Claude Desk 服务仍在运行，然后重试。/, 'the dead-end error screen is no longer shown for a first-load failure');
  assert.match(src, /state\.overview && !state\.overviewBusy && !state\.overviewRetryTimer/);
});
