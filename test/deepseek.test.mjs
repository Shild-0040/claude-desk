import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import {
  DSH_MODEL, DSH_MODEL_NAME, DSH_PERMISSION_MODE, DSH_APPROVAL_POLICY,
  readDshGatewayConfig, buildDshPatch, spawnDshTurn, InteractiveDshSession, DshVault,
  startDshControlServer, sendDshPrompt, dshSocketPath, isDshSessionId,
} from '../src/dsh.mjs';
import { MacOutbox, OutboxError } from '../src/runner.mjs';
import { TerminalHost } from '../src/window-host.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms = 10) => new Promise(r => setTimeout(r, ms));
const shortTmp = (label) => fs.mkdtempSync(path.join('/tmp', `cds-${label}-`));
async function waitUntil(fn, ms = 3500) { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('timed out waiting for condition'); await sleep(8); } }
const cleanup = (dir) => fs.rmSync(dir, { recursive: true, force: true });

test('DeepSeek Harness adapter targets the configured model with a launch-only patch and never writes the key', (t) => {
  const home = shortTmp('home'); t.after(() => cleanup(home));
  const dir = path.join(home, '.config', 'deepseek-harness', 'profiles', 'prod');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const fakeKey = 'unit-test-only-key-not-a-real-credential';
  fs.writeFileSync(path.join(dir, 'credentials.json'), JSON.stringify({ manual_key: { key: fakeKey } }));
  assert.throws(() => readDshGatewayConfig({ home, env: {} }), (e) => e.code === 'dsh_gateway_unavailable', 'no gateway may be assumed');
  const gateway = 'https://gateway.example.test/api';
  const cfg = readDshGatewayConfig({ home, env: { DSH_GATEWAY_URL: gateway } });
  assert.equal(cfg.model, 'deepseek-v4-1-flash-261214'); assert.equal(cfg.model, DSH_MODEL); assert.equal(cfg.modelName, DSH_MODEL_NAME);
  assert.equal(cfg.gateway, gateway); assert.equal(cfg.baseURL, `${gateway}/v1`); assert.equal(cfg.key, fakeKey); assert.equal(cfg.profile, 'prod');
  assert.equal(DSH_PERMISSION_MODE, 'danger-full-access'); assert.equal(DSH_APPROVAL_POLICY, 'never');
  const patch = buildDshPatch(cfg);
  assert.ok(!patch.includes(fakeKey), 'the key must never be serialized into a patch'); assert.ok(patch.includes(`id: ${JSON.stringify(DSH_MODEL)}`));
  assert.ok(patch.includes('apiKeyEnv: DEEPSEEK_API_KEY')); assert.ok(patch.includes(`baseURL: ${JSON.stringify(cfg.baseURL)}`));
  assert.ok(patch.includes('- id: web-search-deepseek\n  disabled: true')); assert.ok(patch.includes('- id: tool-web\n  disabled: true'));
  assert.throws(() => readDshGatewayConfig({ home: path.join(home, 'missing'), env: {} }), (e) => e.code === 'dsh_credentials_unavailable');
  assert.throws(() => readDshGatewayConfig({ home, env: { DSH_GATEWAY_URL: 'ftp://gateway.example.test' } }), (e) => e.code === 'dsh_gateway_unavailable');
  fs.writeFileSync(path.join(dir, 'credentials.json'), JSON.stringify({ session: 'not-a-manual-key' }));
  assert.throws(() => readDshGatewayConfig({ home, env: {} }), (e) => e.code === 'dsh_key_unavailable');
});

test('spawnDshTurn injects credentials only via child env, passes full-access flags, streams events, and removes the patch', async (t) => {
  const tmp = shortTmp('spawn'); t.after(() => cleanup(tmp));
  const fake = path.join(tmp, 'fake-dsh.mjs'); const bin = path.join(tmp, 'fake-dsh'); const capture = path.join(tmp, 'capture.json');
  const nativeId = `session-${crypto.randomUUID()}`; const key = 'unit-test-child-only-secret';
  fs.writeFileSync(fake, [
    `import fs from 'node:fs';`,
    `const a=process.argv.slice(2); const patch=a[a.indexOf('--patch')+1]; const prompt=a[a.indexOf('--')+1];`,
    `const out={args:a.slice(0,-1),prompt,key:process.env.DEEPSEEK_API_KEY,baseURL:process.env.DEEPSEEK_BASE_URL,dshHome:process.env.DSH_HOME,telemetry:process.env.DSH_TELEMETRY_DISABLED,search:process.env.DEEPSEEK_SEARCH_BASE_URL,patch:fs.readFileSync(patch,'utf8'),cwd:process.cwd()};`,
    `fs.writeFileSync(process.env.FAKE_CAPTURE,JSON.stringify(out));`,
    `const emit=(o)=>process.stdout.write(JSON.stringify(o)+'\\n');`,
    `emit({type:'session',sessionId:a.includes('--session-id')?a[a.indexOf('--session-id')+1]:'session-new',cwd:process.cwd()});`,
    `emit({type:'thinking',text:'PRIVATE_REASONING_SHOULD_NOT_APPEAR'});`,
    `emit({type:'tool_call',callId:'call_1',tool:'bash',input:{command:'printf hi'}});`,
    `emit({type:'tool_result',callId:'call_1',status:'completed',result:'hi'});`,
    `emit({type:'text',text:'reply:'+prompt}); emit({type:'final',reason:{kind:'completed'},text:'reply:'+prompt});`,
    `process.stderr.write('diagnostic tail');`,
  ].join('\n'));
  fs.writeFileSync(bin, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fake)} "$@"\n`, { mode: 0o755 });
  const cfg = { key, baseURL: 'https://example.invalid/gateway/v1', profile: 'prod', model: DSH_MODEL };
  const env = { ...process.env, FAKE_CAPTURE: capture, DSH_HOME: path.join(tmp, 'dsh-home') };
  const events = [];
  const r1 = await spawnDshTurn({ config: cfg, prompt: '第一行\nsecond "quoted" ✅', cwd: tmp, binary: bin, env, onEvent: e => events.push(e) });
  assert.equal(r1.code, 0); assert.equal(r1.stderrTail, 'diagnostic tail');
  const seen = JSON.parse(fs.readFileSync(capture, 'utf8'));
  assert.equal(seen.prompt, '第一行\nsecond "quoted" ✅'); assert.equal(seen.key, key); assert.equal(seen.baseURL, cfg.baseURL); assert.equal(seen.cwd, fs.realpathSync(tmp));
  assert.equal(seen.dshHome, env.DSH_HOME); assert.equal(seen.telemetry, '1'); assert.equal(seen.search, 'http://127.0.0.1:9');
  for (const arg of ['--profile', 'headless', '--patch', '--json', '--permission-mode', 'danger-full-access', '--approval-policy', 'never']) assert.ok(seen.args.includes(arg), arg);
  assert.equal(seen.args.includes('--session-id'), false, 'a new native session must not be adopted blindly'); assert.ok(seen.patch.includes(`id: ${JSON.stringify(DSH_MODEL)}`)); assert.ok(!seen.patch.includes(key));
  assert.ok(!fs.existsSync(seen.args[seen.args.indexOf('--patch') + 1]), 'temporary routing patch is removed after exit');
  assert.deepEqual(events.map(e => e.type), ['session', 'thinking', 'tool_call', 'tool_result', 'text', 'final']);
  events.length = 0;
  const r2 = await spawnDshTurn({ config: cfg, nativeId, prompt: 'continue', cwd: tmp, binary: bin, env, onEvent: e => events.push(e) });
  assert.equal(r2.code, 0); const resumed = JSON.parse(fs.readFileSync(capture, 'utf8'));
  assert.ok(resumed.args.includes('--session-id')); assert.equal(resumed.args[resumed.args.indexOf('--session-id') + 1], nativeId);
  assert.equal(resumed.args.at(-1), '--'); assert.equal(resumed.prompt, 'continue'); assert.equal(events[0].sessionId, nativeId);
});

test('InteractiveDshSession normalizes real DSH event shapes and DshVault projects live/closed Mac DeepSeek sessions', async (t) => {
  const dir = shortTmp('vault'); t.after(() => cleanup(dir));
  const id = `session-${crypto.randomUUID()}`;
  const s = new InteractiveDshSession({ id, cwd: '/tmp/project', dir, pid: process.pid });
  s.markLive('idle');
  let v = new DshVault({ dir }); await v.refresh({ force: true });
  let m = v.listMeta()[0]; assert.equal(m.key, `mac:${id}`); assert.equal(m.kind, 'ds'); assert.equal(m.source, 'mac'); assert.equal(m.live, true); assert.equal(m.status, 'idle'); assert.equal(m.model, DSH_MODEL);
  assert.equal(v.getConversation(id).messages.length, 0, 'a new empty terminal is already listable');
  const oldVersion = m.version;
  s.beginTurn('实现一件事\n并测试'); const callId = 'call_abc'; s.addToolCall({ callId, tool: 'bash', input: { command: 'printf ok', description: 'demo' } });
  let c = v.getConversation(id); assert.equal(c.version, oldVersion, 'raw session object is independent of the scanner snapshot');
  await v.refresh({ force: true }); c = v.getConversation(id);
  assert.equal(c.status, 'busy'); assert.equal(c.stats.turns, 1); assert.equal(c.messages[0].role, 'user'); assert.equal(c.messages[0].content, '实现一件事\n并测试');
  assert.equal(c.messages[1].role, 'tool'); assert.equal(c.messages[1].name, 'bash'); assert.equal(c.messages[1].pending, true); assert.equal(c.messages[1].input.command, 'printf ok');
  assert.ok(c.version !== oldVersion); assert.ok(c.title.startsWith('实现一件事')); assert.ok(isDshSessionId(id));
  s.finishTool({ callId, status: 'completed', result: { stdout: 'ok' } }); s.appendAssistant('完成了'); s.endTurn();
  await v.refresh({ force: true }); c = v.getConversation(id);
  assert.equal(c.live, true); assert.equal(c.status, 'idle'); assert.deepEqual(c.messages.map(x => x.role), ['user', 'tool', 'assistant']);
  assert.equal(c.messages[1].pending, false); assert.equal(c.messages[1].isError, false); assert.match(c.messages[1].output, /"stdout": "ok"/);
  assert.equal(c.messages[2].content, '完成了'); assert.equal(c.messages[2].model, DSH_MODEL); assert.deepEqual(c.stats, { turns: 1, replies: 1, tools: 1, notices: 0 });
  assert.ok(!JSON.stringify(c).includes('PRIVATE_REASONING'), 'private thinking is never projected');
  s.markClosed(); await v.refresh({ force: true }); c = v.getConversation(id);
  assert.equal(c.live, false); assert.equal(c.status, 'closed'); assert.equal(c.pid, null);
  // A failed turn is reported without pretending an assistant reply exists.
  s.beginTurn('失败测试'); s.failTurn('dsh_process_failed'); s.endTurn(); s.markClosed(); await v.refresh({ force: true }); c = v.getConversation(id);
  assert.equal(c.lastError, 'dsh_process_failed'); assert.equal(c.stats.replies, 1); assert.equal(c.status, 'closed');
});

test('Mac DeepSeek control socket is private, carries multiline text as JSON, and fails closed when the terminal is gone', async (t) => {
  const dir = shortTmp('sock'); t.after(() => cleanup(dir));
  const id = `session-${crypto.randomUUID()}`; const sockPath = dshSocketPath(id, dir); const got = [];
  const server = await startDshControlServer({ sockPath, onPrompt: text => got.push(text) });
  try {
    assert.equal(fs.statSync(sockPath).mode & 0o777, 0o600); assert.equal(fs.statSync(path.dirname(sockPath)).mode & 0o777, 0o700);
    const text = '第一行\n第二行 "quotes" \\ \t ✅'; const ack = await sendDshPrompt({ sid: id, text, dir });
    assert.deepEqual(ack, { ok: true, queued: true }); assert.deepEqual(got, [text]);
  } finally { await new Promise(resolve => server.close(resolve)); try { fs.unlinkSync(sockPath); } catch {} }
  await assert.rejects(sendDshPrompt({ sid: id, text: 'late', dir, timeoutMs: 300 }), (e) => ['window_closed', 'window_write_failed'].includes(e.code));
  assert.throws(() => dshSocketPath('../escape', dir), (e) => e.code === 'bad_session_id');
});

test('Mac DeepSeek outbox: phone messages reach one terminal, follow busy/tool/idle, and a closed session is reopened under the same id', async (t) => {
  const dir = shortTmp('outbox'); t.after(() => cleanup(dir));
  const id = `session-${crypto.randomUUID()}`; const cwd = path.join(dir, 'project'); fs.mkdirSync(cwd);
  const file = path.join(dir, 'sessions', `${id}.json`);
  let session = new InteractiveDshSession({ id, cwd, dir, pid: process.pid }); let server = null; let timer = null; let opened = [];
  const sock = dshSocketPath(id, dir);
  const openControl = async () => {
    server = await startDshControlServer({ sockPath: sock, onPrompt: (text) => {
      session.beginTurn(text);
      timer = setTimeout(() => {
        const n = session.record.stats.turns; const callId = `call_${n}`;
        session.addToolCall({ callId, tool: 'bash', input: { command: 'printf ok' } }); session.finishTool({ callId, status: 'completed', result: 'ok' });
        session.appendAssistant(`回复:${text}`); session.endTurn();
      }, 35); timer.unref?.();
    } });
  };
  const closeControl = async () => { clearTimeout(timer); if (server) await new Promise(r => server.close(r)); server = null; try { fs.unlinkSync(sock); } catch {} };
  session.markLive('idle'); await openControl();
  const vault = new DshVault({ dir }); await vault.refresh({ force: true });
  const host = {
    managed: new Set([id]), opened,
    dsAvailable: () => true, isManaged(s) { return this.managed.has(s); }, canOpen: () => true, async refresh() {}, workspaceList: () => [{ path: cwd, name: 'fake' }],
    paneFor(s) { return this.managed.has(s) ? { sid: s, pid: session.record.pid } : null; },
    async openWindow(opts) {
      opened.push(opts); const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
      session = new InteractiveDshSession({ id, cwd: opts.cwd, dir, existing: rec }); session.record.nativeId = `session-${crypto.randomUUID()}`; session.markLive('idle'); await openControl(); this.managed.add(id);
      return { id, cwd: opts.cwd, shown: opts.show, kind: 'ds' };
    }, async kill() { this.managed.delete(id); },
  };
  const runner = new MacOutbox({ vault, host, dshDir: dir, readyPollMs: 8, timeoutMs: 5000, noChangeTimeoutMs: 250, windowStartTimeoutMs: 1500 });
  t.after(async () => { runner.shutdown(); await closeControl(); });
  const first = runner.submit(id, '  第一问：测试全权限 ✅\n第二行 $(echo not-a-shell)  ');
  assert.equal(first.state, 'queued'); assert.ok(!JSON.stringify(first).includes('测试全权限'));
  await waitUntil(() => runner.stateFor(`mac:${id}`).state === 'done');
  let c = vault.getConversation(id);
  assert.equal(opened.length, 0, 'a live terminal is used in place, never duplicated'); assert.deepEqual(c.messages.map(x => x.role), ['user', 'tool', 'assistant']);
  assert.equal(c.messages[0].content, '第一问：测试全权限 ✅\n第二行 $(echo not-a-shell)'); assert.equal(c.messages[2].content, '回复:第一问：测试全权限 ✅\n第二行 $(echo not-a-shell)');
  assert.equal(c.stats.tools, 1); assert.equal(c.lastError, null);

  // Live registry but missing control endpoint: refuse instead of spawning a second writer.
  await closeControl(); await vault.refresh({ force: true });
  await assert.rejects(async () => runner.submit(id, 'late'), (e) => e instanceof OutboxError && e.code === 'window_unavailable' && e.status === 503);
  assert.equal(opened.length, 0);

  // The terminal really exits. A later phone message reopens the same id with kind ds, then resumes the task.
  session.markClosed(); await vault.refresh({ force: true });
  assert.equal(vault.getConversation(id).live, false);
  runner.submit(id, '第二问：继续'); await waitUntil(() => runner.jobs.length === 2 && runner.stateFor(`mac:${id}`).state === 'done');
  assert.deepEqual(opened, [{ cwd, resumeSid: id, show: true, kind: 'ds' }]);
  c = vault.getConversation(id); assert.equal(c.live, true); assert.equal(c.pid, process.pid); assert.deepEqual(c.messages.map(x => x.role), ['user', 'tool', 'assistant', 'user', 'tool', 'assistant']);
  assert.equal(c.messages.at(-1).content, '回复:第二问：继续'); assert.equal(c.stats.turns, 2); assert.equal(c.stats.replies, 2); assert.equal(c.stats.tools, 2);
  assert.equal(runner.jobs[1].error, null);
});

test('TerminalHost launches DeepSeek Harness with its own CLI and id namespace while Claude Code keeps official bypass mode', async (t) => {
  const dir = shortTmp('host'); t.after(() => cleanup(dir));
  const cwd = path.join(dir, 'work'); fs.mkdirSync(cwd); fs.writeFileSync(cwd + '/marker', 'x');
  const dsBinary = path.join(dir, 'deepseek1214'); fs.writeFileSync(dsBinary, '#!/bin/sh\n', { mode: 0o755 });
  const host = new TerminalHost({ socketPath: path.join(dir, 'tmux.sock'), binary: '/opt/homebrew/bin/claude', dsBinary, workspaces: [{ path: cwd, name: 'unit' }], openTerminal: false });
  assert.equal(host.dsAvailable(), true);
  let pane = null, launched = null;
  host._run = async (args) => {
    if (args[0] === 'list-panes') return pane ? `${pane.name}\t%9\t4242\t/dev/ttys099\t0\n` : '';
    if (args.includes('new-session')) { launched = args; pane = { name: args[args.indexOf('-s') + 1] }; return ''; }
    throw Object.assign(new Error('unexpected tmux call'), { code: 'tmux_exit' });
  };
  const fresh = await host.openWindow({ cwd, show: false, kind: 'ds' });
  assert.match(fresh.id, /^session-[0-9a-f-]{36}$/); assert.equal(fresh.kind, 'ds');
  let tail = launched.slice(launched.indexOf('--'));
  assert.deepEqual(tail, ['--', dsBinary, '--id', fresh.id]); assert.equal(launched.includes('--dangerously-skip-permissions'), false);
  pane = null; launched = null; host.panes.clear();
  const old = `session-${crypto.randomUUID()}`; const resumed = await host.openWindow({ cwd, resumeSid: old, show: false, kind: 'ds' });
  tail = launched.slice(launched.indexOf('--')); assert.deepEqual(tail, ['--', dsBinary, '--resume', old]); assert.equal(resumed.id, old);
  pane = null; launched = null; host.panes.clear();
  const claude = await host.openWindow({ cwd, show: false });
  tail = launched.slice(launched.indexOf('--')); assert.deepEqual(tail, ['--', '/opt/homebrew/bin/claude', '--dangerously-skip-permissions', '--session-id', claude.id]);
  await assert.rejects(host.openWindow({ cwd, show: false, kind: 'nope' }), (e) => e.code === 'bad_kind');
  // The interactive entry point itself must be wired to the unrestricted runtime preset.
  const source = fs.readFileSync(path.join(ROOT, 'src', 'dsh.mjs'), 'utf8');
  assert.ok(source.includes("DSH_PERMISSION_MODE = 'danger-full-access'")); assert.ok(source.includes("DSH_APPROVAL_POLICY = 'never'"));
  // The repository ships its own launcher; it must stay wired to the interactive runtime entry point.
  const entry = fs.readFileSync(path.join(ROOT, 'bin', 'deepseek1214.mjs'), 'utf8');
  assert.match(entry, /interactiveDshMain/);
});
