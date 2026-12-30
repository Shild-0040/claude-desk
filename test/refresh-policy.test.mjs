import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MacOutbox } from '../src/runner.mjs';
import { TerminalHost } from '../src/window-host.mjs';

test('refreshWindows skips costly Terminal.app discovery when every live registered session is already tmux-managed', async (t) => {
  const host = {
    managed: new Set(['m1']), directCalls: 0, clears: 0, tmuxRefreshes: 0,
    async refresh() { host.tmuxRefreshes++; },
    isManaged(id) { return host.managed.has(id); },
    async refreshDirect() { host.directCalls++; },
    clearDirect() { host.clears++; },
    canDirect() { return false; },
  };
  let registry = [{ id: 'm1', pid: 101 }];
  const vault = { listRegistry: () => registry };
  const runner = new MacOutbox({ vault, host });
  t.after(() => runner.shutdown());

  await runner.refreshWindows();
  assert.equal(host.tmuxRefreshes, 1, 'private tmux ownership is always refreshed');
  assert.equal(host.directCalls, 0, 'no AppleScript lookup without an unmanaged candidate');
  assert.equal(host.clears, 1, 'stale direct maps are dropped');

  // One externally hosted, registered process appears: direct discovery must run.
  registry = [{ id: 'm1', pid: 101 }, { id: 'ext', pid: 202 }];
  await runner.refreshWindows();
  assert.equal(host.directCalls, 1);

  // Once that session is managed too (or closed and gone from the registry), skip again.
  host.managed.add('ext');
  await runner.refreshWindows();
  assert.equal(host.directCalls, 1);
  assert.equal(host.clears, 2);
  registry = [{ id: 'm1', pid: 101 }];
  await runner.refreshWindows();
  assert.equal(host.directCalls, 1);

  // If registry availability is unknown, fail toward doing the lookup rather than guessing.
  const legacyHost = { directCalls: 0, async refreshDirect() { legacyHost.directCalls++; } };
  const legacy = new MacOutbox({ vault: {}, host: legacyHost });
  t.after(() => legacy.shutdown());
  await legacy.refreshWindows();
  assert.equal(legacyHost.directCalls, 1, 'hosts without registry introspection keep the original behaviour');
});

test('TerminalHost.clearDirect drops cached ttys and restores the next non-forced lookup', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cad-direct-clear-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const host = new TerminalHost({ socketPath: path.join(dir, 'p', 'tmux.sock'), directInput: true, osascriptBinary: '/fake/osascript', psBinary: '/fake/ps', workspaces: [] });
  let calls = 0;
  host._capture = async (binary) => (++calls, binary === '/fake/osascript' ? '/dev/ttys001\n' : '  101 ttys001\n');
  await host.refreshDirect({ force: true });
  assert.equal(host.canDirect('x', 101), true);
  const firstCalls = calls;
  await host.refreshDirect();
  assert.equal(calls, firstCalls, 'inside the throttle window no new lookup runs');
  host.clearDirect();
  assert.equal(host.canDirect('x', 101), false);
  assert.equal(host.terminalTtys.size, 0); assert.equal(host.pidToTty.size, 0);
  await host.refreshDirect();
  assert.ok(calls > firstCalls, 'candidate returning after clear is looked up immediately');
  assert.equal(host.canDirect('x', 101), true);
});
