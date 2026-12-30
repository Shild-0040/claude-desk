import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TerminalHost, WindowHostError, discoverWorkspaces } from '../src/window-host.mjs';

function tempHost(t, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cad-direct-unit-'));
  const logs = [];
  const host = new TerminalHost({ socketPath: path.join(dir, 'private', 'tmux.sock'), directInput: true, osascriptBinary: '/fake/osascript', psBinary: '/fake/ps', logger: m => logs.push(m), workspaces: [{ path: dir, name: 'unit' }], ...opts });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { host, logs, dir };
}

test('TerminalHost maps only live processes on tabs owned by Terminal.app; a failed lookup fails closed', async (t) => {
  const { host, logs } = tempHost(t); const seen = []; let osFails = false;
  host._capture = async (binary, args, opts = {}) => {
    seen.push({ binary, args, input: opts.input });
    if (binary === '/fake/osascript') { if (osFails) throw Object.assign(new Error('tmux_exit'), { code: 'tmux_exit', exitCode: 1, stderr: 'SECRET authorization detail' }); return '/dev/ttys001\n/dev/ttys002\n/dev/tty003\n/dev/ttys004\n'; }
    if (binary === '/fake/ps') return '  101 ttys001\n  202 /dev/ttys002\n  303 ttys099\n  404 ??\n  junk line\n  505 ttys001 extra\n  606 /dev/tty003\n  707 ttys004\n';
    throw new Error('unexpected binary');
  };
  await host.refreshDirect({ force: true });
  assert.deepEqual([...host.pidToTty.entries()].sort((a, b) => a[0] - b[0]), [[101, '/dev/ttys001'], [202, '/dev/ttys002'], [606, '/dev/tty003'], [707, '/dev/ttys004']]);
  assert.equal(host.canDirect('any', 101), true); assert.equal(host.canDirect('any', 707), true);
  for (const pid of [303, 404, 505, 0, -1, 101.5, '101', null, undefined]) assert.equal(host.canDirect('any', pid), false, String(pid));
  assert.equal(seen.length, 2); assert.equal(seen[1].binary, '/fake/ps'); assert.deepEqual(seen[1].args, ['ax', '-o', 'pid=,tty=']); assert.equal(seen[1].input, undefined);
  assert.deepEqual(seen[0].args, ['-']); assert.match(seen[0].input, /tty of t/); assert.match(seen[0].input, /tell application "Terminal"/);
  await host.refreshDirect(); assert.equal(seen.length, 2, 'within the throttle window the cached map is reused');
  osFails = true; await host.refreshDirect({ force: true });
  assert.equal(host.pidToTty.size, 0); assert.equal(host.canDirect('any', 101), false); assert.equal(host.terminalTtys.size, 0);
  assert.equal(logs.at(-1), 'direct_refresh_failed tmux_exit'); assert.ok(!logs.join('\n').includes('SECRET'));
});

test('TerminalHost.sendText pastes bracketed UTF-8 through a private temp file into exactly one tty; failures use stable codes only', async (t) => {
  const { host, logs, dir } = tempHost(t); let mode = 'ok'; let captured = null;
  host._capture = async (binary, args, opts) => {
    if (binary === '/fake/ps') return args[1] === '4242' ? 'ttys009\n' : args[1] === '8888' ? 'ttys099\n' : '??\n';
    if (args.length === 1) return '/dev/ttys009\n/dev/ttys010\n';
    const payloadFile = args[2];
    captured = { binary, args, input: opts.input, payloadFile, content: fs.readFileSync(payloadFile, 'utf8'), stat: fs.statSync(payloadFile) };
    if (mode === 'send_fails') throw Object.assign(new Error('tmux_exit'), { code: 'tmux_exit', exitCode: 1, stderr: 'SECRET native error' });
    if (mode === 'missing') return 'missing\n';
    return 'sent\n';
  };
  const text = '第一行 alpha $HOME `echo nope` "$(id)"; "quote" \'apos\' \\back 🚀\n第二行 <tag> & end';
  assert.equal(host.paneFor('external'), null);
  await host.sendText('external', text, 4242);
  assert.equal(captured.binary, '/fake/osascript'); assert.equal(captured.args.length, 3); assert.equal(captured.args[0], '-'); assert.equal(captured.args[1], '/dev/ttys009');
  assert.equal(path.dirname(captured.args[2]), path.join(dir, 'private', 'launchers')); assert.match(path.basename(captured.args[2]), /^direct-[0-9a-f-]{36}\.txt$/);
  assert.equal(captured.payloadFile, captured.args[2]); assert.equal(captured.stat.mode & 0o777, 0o600);
  assert.equal(captured.content, `\x1b[200~${text}\x1b[201~`, 'bracketed paste keeps newlines inside one draft; AppleScript appends the submitting CR');
  assert.ok(!captured.args.join(' ').includes('alpha') && !captured.input.includes('alpha') && !captured.input.includes('🚀'), 'prompt text is never placed in an argument or the script source');
  assert.match(captured.input, /if \(tty of t as text\) is target then/); assert.match(captured.input, /do script payload in t/); assert.match(captured.input, /«class utf8»/);
  await new Promise(r => setImmediate(r)); assert.equal(fs.existsSync(captured.payloadFile), false, 'private payload file is removed after sending');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'private', 'launchers')), []);

  for (const pid of [7777, 8888]) await assert.rejects(() => host.sendText('external', 'hello', pid), e => e instanceof WindowHostError && e.status === 409 && e.code === 'unmanaged_window');
  captured = null; mode = 'send_fails';
  await assert.rejects(() => host.sendText('external', '这次发送会失败', 4242), e => e instanceof WindowHostError && e.status === 502 && e.code === 'window_write_failed');
  assert.ok(captured); await new Promise(r => setImmediate(r)); assert.equal(fs.existsSync(captured.payloadFile), false, 'failed sends also clean up their temp file');
  mode = 'missing'; captured = null;
  await assert.rejects(() => host.sendText('external', '目标标签被关掉', 4242), e => e instanceof WindowHostError && e.status === 409 && e.code === 'unmanaged_window');
  await new Promise(r => setImmediate(r)); assert.equal(fs.existsSync(captured.payloadFile), false);
  assert.ok(logs.includes('direct_send_failed tmux_exit')); assert.ok(!logs.join('\n').includes('SECRET') && !logs.join('\n').includes('这次发送'));
});

test('discoverWorkspaces advertises only directories the user explicitly trusted; an untrusted home never launches', async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cad-trust-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home'), project = path.join(root, 'project'), rejected = path.join(root, 'rejected'), missing = path.join(root, 'gone'), cfg = path.join(root, 'config.json');
  for (const d of [home, project, rejected]) fs.mkdirSync(d);
  const writeCfg = (projects) => fs.writeFileSync(cfg, JSON.stringify({ projects }));
  const names = (list) => list.map(x => x.name);

  writeCfg({ [home]: { hasTrustDialogAccepted: false }, [project]: { hasTrustDialogAccepted: true }, [rejected]: { hasTrustDialogAccepted: 'true' }, [missing]: { hasTrustDialogAccepted: true } });
  assert.deepEqual(discoverWorkspaces({ home, configPath: cfg }), [{ path: project, name: 'project' }], 'false, truthy strings and deleted paths are not evidence of consent');
  writeCfg({ [home]: { hasTrustDialogAccepted: true } });
  assert.deepEqual(discoverWorkspaces({ home, configPath: cfg }), [{ path: home, name: '个人目录' }]);
  fs.rmSync(cfg); assert.deepEqual(discoverWorkspaces({ home, configPath: cfg }), [], 'missing settings fail closed even for the home folder');
  fs.writeFileSync(cfg, '{broken'); assert.deepEqual(discoverWorkspaces({ home, configPath: cfg }), [], 'unreadable settings fail closed');
});

test('TerminalHost picks up changed folder trust without restart and refuses to spawn in an untrusted directory', async (t) => {
  const { host, dir } = tempHost(t);
  delete host._workspaceOverride; // use a mutable opt-in catalogue, not this fixture allowlist
  let trusted = [];
  host._discover = () => trusted;
  host.workspaces = host._discover();
  const spawned = []; host.spawnImpl = (...args) => { spawned.push(args); throw new Error('must not spawn'); };
  await assert.rejects(() => host.openWindow({ cwd: dir, show: false }), e => e instanceof WindowHostError && e.status === 403 && e.code === 'cwd_not_allowed');
  assert.equal(spawned.length, 0, 'no tmux or CLI process is started for a directory that lacks persisted consent');
  assert.deepEqual(host.workspaceList(), []);
  trusted = [{ path: dir, name: 'unit' }];
  assert.deepEqual(host.workspaceList(), [{ path: dir, name: 'unit' }], 'a trust choice accepted after service start is visible on the next refresh');
});

test('every console-launched Mac Claude window uses official bypass mode for new and resumed sessions, while live originals are untouched', async (t) => {
  const { host, dir } = tempHost(t);
  let pane = null, launched = null, listed = 0;
  host._run = async (args) => {
    if (args[0] === 'list-panes') { listed++; return pane ? `${pane.name}\t%9\t4242\t/dev/ttys099\t0\n` : ''; }
    if (args.includes('new-session')) { launched = args; pane = { name: args[args.indexOf('-s') + 1] }; return ''; }
    throw Object.assign(new Error('unexpected tmux call'), { code: 'tmux_exit' });
  };
  const fresh = await host.openWindow({ cwd: dir, show: false });
  assert.ok(launched.includes('--dangerously-skip-permissions'));
  assert.deepEqual(launched.slice(launched.indexOf('--')), ['--', host.binary, '--dangerously-skip-permissions', '--session-id', fresh.id]);
  assert.equal(launched.includes('--resume'), false); assert.equal(fresh.shown, false); assert.ok(listed >= 2);

  pane = null; launched = null; host.panes.clear(); // let the fixture present another not-yet-running session
  const oldSid = '11111111-2222-4333-8444-555555555555';
  const resumed = await host.openWindow({ cwd: dir, resumeSid: oldSid, show: false });
  assert.equal(resumed.id, oldSid);
  assert.deepEqual(launched.slice(launched.indexOf('--')), ['--', host.binary, '--dangerously-skip-permissions', '--resume', oldSid]);
  assert.equal(launched.includes('--allow-dangerously-skip-permissions'), false, 'without an explicit flag interactive Claude bypasses approval prompts rather than merely offering it');
});

test('parseAskPrompt reads real Claude Code single- and multi-select menus, ignoring ordinary terminal output', async () => {
  const { parseAskPrompt, planAskKeys } = await import('../src/window-host.mjs');
  assert.equal(parseAskPrompt('just some shell output\n❯ prompt\n'), null);
  assert.equal(parseAskPrompt('Ask · incomplete\nno options yet'), null);
  const single = `  Ask · 单选
  请选择水果？
  ❯ 1. 苹果
       选苹果
    2. 香蕉
       选香蕉
    3. 橙子
       选橙子
    4. Type something else
  ↑/↓ to navigate · enter to select · esc to cancel`;
  const s = parseAskPrompt(single);
  assert.equal(s.kind, 'ask'); assert.equal(s.header, '单选'); assert.equal(s.question, '请选择水果？'); assert.equal(s.multiSelect, false);
  assert.deepEqual(s.options.map(o => [o.index, o.label, o.description, o.cursor, o.other]), [[1, '苹果', '选苹果', true, false], [2, '香蕉', '选香蕉', false, false], [3, '橙子', '选橙子', false, false], [4, 'Type something else', '', false, true]]);
  assert.equal(s.submit, null); assert.equal(s.options[1].checked, null);
  assert.deepEqual(planAskKeys(s, { action: 'select', index: 2 }), ['Down', 'Enter']);
  assert.deepEqual(planAskKeys(s, { action: 'select', index: 1 }), ['Enter']);
  assert.throws(() => planAskKeys(s, { action: 'toggle', index: 1 }), e => e.code === 'not_multi_select');
  assert.throws(() => planAskKeys(s, { action: 'select', index: 99 }), e => e.code === 'bad_option');
  assert.throws(() => planAskKeys(s, { action: 'submit' }), e => e.code === 'no_submit');
  const multi = `  Ask · 多选
  请选择要启用的功能？
  ❯ 1. [✔] 日志
           启用日志
    2. [ ] 缓存
           启用缓存
    3. [✔] 通知
           启用通知
    4. [ ] Type something else
       Submit
  ↑/↓ to navigate · enter to confirm · esc to cancel`;
  const m = parseAskPrompt(multi);
  assert.equal(m.multiSelect, true); assert.equal(m.header, '多选'); assert.equal(m.question, '请选择要启用的功能？');
  assert.deepEqual(m.options.map(o => [o.index, o.label, o.checked, o.cursor]), [[1, '日志', true, true], [2, '缓存', false, false], [3, '通知', true, false], [4, 'Type something else', false, false]]);
  assert.deepEqual(m.submit, { cursor: false });
  assert.deepEqual(planAskKeys(m, { action: 'toggle', index: 2 }), ['Down', 'Space']);
  assert.deepEqual(planAskKeys(m, { action: 'toggle', index: 1 }), ['Space']);
  assert.deepEqual(planAskKeys(m, { action: 'submit' }), ['Down', 'Down', 'Down', 'Down', 'Enter']);
  assert.deepEqual(planAskKeys(m, { action: 'cancel' }), ['Escape']);
  assert.throws(() => planAskKeys(m, { action: 'select', index: 1 }), e => e.code === 'use_toggle');
  const atSubmit = parseAskPrompt(multi.replace('  ❯ 1. [✔] 日志', '    1. [✔] 日志').replace('       Submit', '  ❯    Submit'));
  assert.deepEqual(atSubmit.submit, { cursor: true });
  assert.deepEqual(planAskKeys(atSubmit, { action: 'submit' }), ['Enter']);
  assert.deepEqual(planAskKeys(atSubmit, { action: 'toggle', index: 3 }), ['Up', 'Up', 'Space']);
  // After moving down to option 3, submitting must walk two rows further to Submit.
  const moved = parseAskPrompt(multi.replace('  ❯ 1. [✔] 日志', '    1. [✔] 日志').replace('    3. [✔] 通知', '  ❯ 3. [✔] 通知'));
  assert.deepEqual(planAskKeys(moved, { action: 'submit' }), ['Down', 'Down', 'Enter']);
  assert.ok(s.fingerprint && s.fingerprint !== m.fingerprint);
});

test('TerminalHost.answerPrompt sends only bounded keys for the current screen and rejects stale taps', async (t) => {
  const { host } = tempHost(t, { pasteSettleMs: 10 });
  const sid = 'probe-question'; const paneId = '%7';
  host.panes.set(sid, { sid, paneId, pid: 4242 });
  let screen = `  Ask · 测试\n  请选择一个颜色？\n  ❯ 1. 红色\n       选红色\n    2. 绿色\n       选绿色\n    3. 蓝色\n       选蓝色\n  ↑/↓ to navigate · enter to select · esc to cancel`;
  const sent = [];
  host._run = async (args) => {
    if (args[0] === 'capture-pane') return screen;
    if (args[0] === 'send-keys') { sent.push(args.slice(3)); return ''; }
    throw new Error('unexpected tmux args ' + args.join(' '));
  };
  const before = await host.readPrompt(sid);
  assert.equal(before.canAnswer, true); assert.equal(before.options.length, 3);
  await assert.rejects(() => host.answerPrompt(sid, { action: 'select', index: 2, fingerprint: 'stale' }), e => e instanceof WindowHostError && e.status === 409 && e.code === 'prompt_changed');
  assert.equal(sent.length, 0, 'a stale tap never touches the terminal');
  await host.answerPrompt(sid, { action: 'select', index: 3, fingerprint: before.fingerprint });
  assert.deepEqual(sent, [['Down', 'Down', 'Enter']]);
  sent.length = 0;
  screen = `  Ask · 测试\n  第二个问题？\n  ❯ 1. 是\n       选是\n    2. 否\n       选否\n  ↑/↓ to navigate · enter to select · esc to cancel`;
  await assert.rejects(() => host.answerPrompt(sid, { action: 'select', index: 1, fingerprint: before.fingerprint }), e => e.code === 'prompt_changed');
  assert.equal(sent.length, 0, 'an old fingerprint cannot answer the next question');
  screen = '  Ask · 多选\n  请选择要启用的功能？\n  ❯ 1. [ ] 日志\n           启用日志\n    2. [ ] 缓存\n           启用缓存\n    3. [ ] 通知\n           启用通知\n    4. [ ] Type something else\n       Submit\n  ↑/↓ to navigate · space to toggle · esc to cancel';
  const multi = await host.readPrompt(sid);
  await host.answerPrompt(sid, { action: 'toggle', index: 3, fingerprint: multi.fingerprint });
  assert.deepEqual(sent, [['Down', 'Down', 'Space']]);
  sent.length = 0;
  screen = screen.replace('  ❯ 1. [ ] 日志', '    1. [ ] 日志').replace('    3. [ ] 通知', '  ❯ 3. [ ] 通知');
  const moved = await host.readPrompt(sid);
  await host.answerPrompt(sid, { action: 'submit', fingerprint: moved.fingerprint });
  assert.deepEqual(sent, [['Down', 'Down', 'Enter']]);
  screen = '  Ask · 测试\n  still there?\n  ❯ 1. 是\n  ↑/↓ to navigate · enter to select · esc to cancel';
  const ask = await host.readPrompt(sid);
  await host.answerPrompt(sid, { action: 'cancel', fingerprint: ask.fingerprint });
  assert.deepEqual(sent.at(-1), ['Escape']);
  host.panes.delete(sid);
  assert.equal(await host.readPrompt(sid), null);
  await assert.rejects(() => host.answerPrompt(sid, { action: 'select', index: 1, fingerprint: ask.fingerprint }), e => e.code === 'unmanaged_window');
});
