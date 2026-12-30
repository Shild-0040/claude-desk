import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { MacOutbox } from '../src/runner.mjs';
import { WindowHostError } from '../src/window-host.mjs';
import { createDesk } from '../src/server.mjs';
import { hashPasscode } from '../src/auth.mjs';
import { LocalVault } from '../src/local-store.mjs';
import { RemoteWindows } from '../src/remote.mjs';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const PASS = 'fixture-pass-9f3Kx!';
const REMOTE_SECRET = 'REMOTE_SECRET_UNDER_TEST_71c2';
const SID = '11111111-2222-4333-8444-555555555555';
const AUTO_SID = '22222222-3333-4444-8555-666666666666';
const BIG = '起点' + '0123456789abcdef'.repeat(1900) + '终点'; // 30,404 chars, longer than the presentation clip limit

function fixture(root) {
  const projects = path.join(root, 'projects'), registry = path.join(root, 'registry');
  const proj = path.join(projects, '-Users-test-proj'); fs.mkdirSync(proj, { recursive: true });
  const rows = [
    { type: 'ai-title', aiTitle: '集成测试会话', sessionId: SID },
    { type: 'user', uuid: 'u1', timestamp: '2026-12-27T08:00:00.000Z', cwd: root, message: { role: 'user', content: '帮我看下这个文件' } },
    { type: 'assistant', uuid: 'a1', timestamp: '2026-12-27T08:00:01.000Z', cwd: root, message: { id: 'm1', role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'thinking', thinking: 'HIDDEN_REASONING_STRING' }, { type: 'text', text: '好的，先读取文件。' }] } },
    { type: 'assistant', uuid: 'a2', timestamp: '2026-12-27T08:00:02.000Z', message: { id: 'm1', role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'tool_use', id: 't_big', name: 'Read', input: { file_path: '/Users/test/proj/big.txt' } }] } },
    { type: 'user', uuid: 'u2', timestamp: '2026-12-27T08:00:03.000Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't_big', content: BIG }] } },
    { type: 'assistant', uuid: 'a3', timestamp: '2026-12-27T08:00:04.000Z', message: { id: 'm1', role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'tool_use', id: 't_img', name: 'Read', input: { file_path: '/Users/test/proj/pic.png' } }] } },
    { type: 'user', uuid: 'u3', timestamp: '2026-12-27T08:00:05.000Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't_img', content: [{ type: 'text', text: '图示' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }] }] } },
    { type: 'assistant', uuid: 'a4', timestamp: '2026-12-27T08:00:06.000Z', message: { id: 'm2', role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text: '读完了。' }] } },
  ];
  fs.writeFileSync(path.join(proj, `${SID}.jsonl`), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  return { projects, registry, rawFile: path.join(proj, `${SID}.jsonl`) };
}

function mockRemote(calls) {
  const cc = [{ session_id: 'win-cc-1', title: 'Windows 项目', cwd: 'C:\\Users\\dev\\proj', updated: '2026-12-27 16:38', mtime: 1798360680.25, live: true, status: 'busy', pid: 4242 }];
  const ds = [{ session_id: 'win-ds-1', title: 'DeepSeek 对话', cwd: 'c:\\users\\dev', updated: '2026-12-27 15:00', mtime: 1798360680.0, live: false, status: 'closed', pid: null }];
  const web = [{ id: 'web-1', title: '旧网页对话', updated: '2026-12-27 14:54' }];
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
  return async (url, opts) => {
    calls.push({ url: String(url), method: opts?.method || 'GET', cookie: opts?.headers?.Cookie });
    if (url.endsWith('/api/cc/sessions')) return json(cc);
    if (url.endsWith('/api/ds/sessions')) return json(ds);
    if (url.endsWith('/api/sessions')) return json(web);
    if (url.endsWith('/api/cc/sessions/win-cc-1')) return json({ session_id: 'win-cc-1', title: 'Windows 项目', cwd: 'C:\\Users\\dev\\proj', live: true, status: 'busy', pid: 4242, version: 'rv1', messages: [{ role: 'user', content: '在 Windows 上运行' }, { role: 'assistant', content: '正在运行。' }, { role: 'tool', id: 'w1', name: 'PowerShell', input: { command: 'Get-Date' }, output: '2026-12-27' }] });
    if (url.endsWith('/api/ds/sessions/win-ds-1')) return json({ session_id: 'win-ds-1', title: 'DeepSeek 对话', cwd: 'c:\\users\\dev', updated: '2026-12-27 15:00', live: false, status: 'closed', version: 'dv1', messages: [{ role: 'user', content: 'DeepSeek 你好' }, { role: 'assistant', content: 'DeepSeek 回复' }] });
    if (url.endsWith('/api/sessions/web-1')) return json({ id: 'web-1', title: '旧网页对话', updated: '2026-12-27 14:54', version: 'wv1', messages: [{ role: 'user', content: '旧对话' }, { role: 'assistant', content: '旧回复' }] });
    return new Response('not found', { status: 404 });
  };
}

async function boot(t, { remote, makeOutbox } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cad-srv-'));
  const { projects, registry, rawFile } = fixture(dir);
  const assetsDir = path.join(dir, 'assets'), cacheDir = path.join(dir, 'cache');
  const vault = new LocalVault({ projectsDir: projects, registryDir: registry, assetsDir, cacheDir: path.join(cacheDir, 'local') });
  await vault.init();
  const calls = [];
  if (!remote) remote = new RemoteWindows({ baseUrl: 'https://windows.invalid', cookie: `cw_token=${REMOTE_SECRET}`, fetchImpl: mockRemote(calls), ttl: { live: 60000, closed: 60000, web: 60000 } });
  await remote.refreshLists();
  const secrets = { passHash: hashPasscode(PASS), sessionSecret: crypto.randomBytes(48).toString('base64') };
  const titleFile = path.join(dir, 'titles.json');
  // Always inject an outbox rooted in this test's temp dir. createDesk's default runner is the production one: it
  // persists to <repo>/data/outbox-state.json, so letting tests construct it would read/rewrite the live queue.
  let runner;
  if (makeOutbox) runner = makeOutbox(vault, { dir, rawFile, registry });
  else {
    runner = new MacOutbox({ vault, host: { canOpen: () => false }, remote, readyPollMs: 4, winPollMs: 4, timeoutMs: 4000, noChangeTimeoutMs: 500, stateFile: path.join(dir, 'outbox-state.json') });
    t.after(() => runner.shutdown());
  }
  const desk = await createDesk({ secrets, vault, remote, remotePollMs: 0, assetsDir, cacheDir, titleFile, outbox: runner });
  const addr = await desk.start(0, '127.0.0.1');
  t.after(async () => { await desk.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { base: `http://127.0.0.1:${addr.port}`, desk, vault, remote, calls, dir, assetsDir, rawFile, titleFile, secrets };
}

async function login(base, pass = PASS, headers = {}) {
  const r = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ password: pass }) });
  const sc = r.headers.getSetCookie();
  return { r, body: await r.json(), setCookie: sc, cookie: sc[0]?.split(';')[0] };
}

test('HTTP: gate keeps every private route behind the passcode; login sets hardened cookie; logout revokes', async (t) => {
  const { base } = await boot(t);
  const health = await fetch(`${base}/api/health`); assert.equal(health.status, 200); assert.deepEqual(await health.json(), { ok: true, service: 'claude-desk' });
  assert.deepEqual(await (await fetch(`${base}/api/session`)).json(), { authed: false });

  const loginPage = await fetch(`${base}/`); const html = await loginPage.text();
  assert.equal(loginPage.status, 200); assert.match(html, /id="loginForm"/); assert.ok(!html.includes('集成测试会话'));
  assert.match(loginPage.headers.get('content-security-policy'), /default-src 'self'/);
  assert.match(loginPage.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(loginPage.headers.get('x-frame-options'), 'DENY'); assert.equal(loginPage.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(loginPage.headers.get('cache-control'), 'no-store');

  for (const [m, p] of [['GET', '/api/overview'], ['GET', `/api/conversation/mac/${SID}`], ['GET', '/api/conversation/win/cc/win-cc-1'], ['GET', '/api/conversation/web/web-1'], ['GET', '/api/media/' + 'a'.repeat(24)], ['POST', `/api/conversation/mac/${SID}`], ['POST', `/api/conversation/mac/${SID}/messages`], ['POST', '/api/overview']]) {
    const r = await fetch(`${base}${p}`, { method: m, ...(m === 'POST' ? { body: '{"input":"should never arrive","message":"should never be sent"}', headers: { 'content-type': 'application/json', 'x-claude-desk': 'send' } } : {}) });
    assert.equal(r.status, 401, `${m} ${p} without a session`);
    assert.deepEqual(await r.json(), { error: 'unauthorized' });
  }
  // Unsupported verbs are refused outright, whether or not a session is present.
  assert.equal((await fetch(`${base}/api/overview`, { method: 'DELETE' })).status, 405);
  // Forged / malformed cookies are rejected as well.
  for (const cookie of ['cd_session=', 'cd_session=abc.def', 'cd_session=' + crypto.randomBytes(32).toString('base64url'), 'other=1']) {
    assert.equal((await fetch(`${base}/api/overview`, { headers: { cookie } })).status, 401);
  }

  const wrong = await login(base, 'not-the-passcode');
  assert.equal(wrong.r.status, 401); assert.deepEqual(wrong.body, { error: 'invalid_passcode' }); assert.equal(wrong.setCookie.length, 0);
  for (const password of [null, 42, ['x'], '']) {
    const r = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }) });
    assert.equal(r.status, 401, `password ${JSON.stringify(password)}`);
  }
  const badJson = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"password":' });
  assert.equal(badJson.status, 400); assert.equal((await badJson.json()).error, 'bad_json');

  const plain = await login(base);
  assert.equal(plain.r.status, 200); assert.deepEqual(plain.body, { ok: true });
  assert.equal(plain.setCookie.length, 1);
  assert.match(plain.setCookie[0], /^cd_session=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000$/);
  assert.ok(!plain.setCookie[0].includes(PASS)); assert.ok(!plain.setCookie[0].includes(REMOTE_SECRET));
  assert.equal((await fetch(`${base}/api/session`, { headers: { cookie: plain.cookie } }).then(r => r.json())).authed, true);
  const app = await fetch(`${base}/`, { headers: { cookie: plain.cookie } }); const appHtml = await app.text();
  assert.match(appHtml, /Claude Desk/); assert.match(appHtml, /id="transcript"/); assert.match(app.headers.get('content-security-policy'), /script-src 'self'/);
  assert.ok(!appHtml.includes(PASS));

  // Cloudflare terminates TLS and forwards these headers: the cookie must then carry Secure.
  const secure = await login(base, PASS, { 'x-forwarded-proto': 'https', 'cf-visitor': '{"scheme":"https"}', 'cf-connecting-ip': '198.51.100.44' });
  assert.equal(secure.r.status, 200); assert.match(secure.setCookie[0], /; Secure$/);

  const out = await fetch(`${base}/api/logout`, { method: 'POST', headers: { cookie: plain.cookie } });
  assert.equal(out.status, 200); assert.match(out.headers.getSetCookie()[0], /Max-Age=0/);
  assert.equal((await fetch(`${base}/api/overview`, { headers: { cookie: plain.cookie } })).status, 401, 'server-side revocation');
  assert.equal((await fetch(`${base}/api/overview`, { headers: { cookie: secure.cookie } })).status, 200, 'other sessions stay valid');
});

test('HTTP: login brute-force is throttled per client and oversized bodies get 413', async (t) => {
  const { base } = await boot(t);
  const ip = { 'cf-connecting-ip': '203.0.113.9' };
  for (let i = 0; i < 6; i++) { const w = await login(base, 'wrong-guess', ip); assert.equal(w.r.status, 401); }
  const blocked = await login(base, PASS, ip);
  assert.equal(blocked.r.status, 429); assert.equal(blocked.body.error, 'rate_limited'); assert.ok(Number(blocked.r.headers.get('retry-after')) > 0); assert.equal(blocked.setCookie.length, 0);
  const other = await login(base, PASS, { 'cf-connecting-ip': '203.0.113.10' });
  assert.equal(other.r.status, 200, 'other clients are not locked out');
  const huge = await login(base, 'x'.repeat(6000), { 'cf-connecting-ip': '203.0.113.11' });
  assert.equal(huge.r.status, 413); assert.equal(huge.body.error, 'body_too_large'); assert.equal(huge.setCookie.length, 0);
});

test('HTTP: authenticated API aggregates both machines, keeps the Windows cookie server-side, and exposes per-window write capabilities', async (t) => {
  const { base, calls } = await boot(t);
  const { cookie } = await login(base);
  const H = { cookie };
  const before = calls.length;
  assert.equal(before, 3, 'list fixture');

  // gzip negotiation with a tiny manual client so the raw wire bytes are visible.
  const raw = await new Promise((resolve, reject) => {
    http.get(`${base}/api/overview`, { headers: { ...H, 'accept-encoding': 'gzip' } }, res => {
      const bufs = []; res.on('data', d => bufs.push(d)); res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(bufs) }));
    }).on('error', reject);
  });
  assert.equal(raw.headers['content-encoding'], 'gzip'); assert.equal(raw.headers['cache-control'], 'no-store');
  const ov = JSON.parse((await promisify(zlib.gunzip)(raw.body)).toString('utf8'));
  const mac = ov.devices.find(d => d.id === 'mac'), win = ov.devices.find(d => d.id === 'win'), web = ov.devices.find(d => d.id === 'web');
  assert.equal(mac.total, 1); assert.equal(mac.online, true); assert.equal(mac.sync.state, 'live');
  assert.equal(win.total, 2); assert.equal(win.claude, 1); assert.equal(win.deepseek, 1); assert.equal(win.live, 1); assert.equal(win.busy, 1); assert.equal(win.sync.state, 'ok');
  assert.equal(win.host, 'dev'); assert.equal(web.total, 1);
  assert.deepEqual(ov.conversations.map(c => c.key).sort(), [`mac:${SID}`, 'web:web-1', 'win:cc:win-cc-1', 'win:ds:win-ds-1']);
  assert.ok(!JSON.stringify(ov).includes(REMOTE_SECRET)); assert.ok(!JSON.stringify(ov).includes(PASS));
  // One cached launch-capability read joins the three list polls; input is never touched.
  assert.equal(calls.length, 4, 'catalogue, launch capabilities and detail reads only; never /input');
  assert.deepEqual(calls.map(c => new URL(c.url).pathname), ['/api/cc/sessions', '/api/ds/sessions', '/api/sessions', '/api/launch/workspaces']);

  // Local transcript: clipped by default, conditional polling, full tool output on demand.
  const r1 = await fetch(`${base}/api/conversation/mac/${SID}`, { headers: H }); const c1 = await r1.json();
  assert.equal(r1.status, 200); assert.equal(c1.title, '集成测试会话'); assert.equal(c1.live, false); assert.equal(c1.mediaBase, '/api/media/');
  assert.deepEqual(c1.messages.map(m => m.role), ['user', 'assistant', 'tool', 'tool', 'assistant']);
  assert.deepEqual(c1.write, { enabled: false, reason: 'cwd_unavailable', maxChars: 32000, mode: 'window' }); assert.equal(c1.outbox, null);
  assert.ok(!JSON.stringify(c1).includes('HIDDEN_REASONING_STRING'));
  const tool = c1.messages[2];
  assert.equal(tool.truncated, true); assert.equal(tool.output.length, 24000); assert.equal(tool.fullLength, BIG.length); assert.equal(tool.output, BIG.slice(0, 24000));
  assert.ok(c1.version);
  const poll = await fetch(`${base}/api/conversation/mac/${SID}?v=${encodeURIComponent(c1.version)}`, { headers: H });
  assert.deepEqual(await poll.json(), { unchanged: true, version: c1.version, outbox: null, queue: [] });
  const full = await (await fetch(`${base}/api/conversation/mac/${SID}?v=${encodeURIComponent(c1.version)}&full=2`, { headers: H })).json();
  assert.equal(full.messages[2].output, BIG); assert.equal(full.messages[2].truncated, undefined);
  assert.equal(full.messages[3].output, '图示'); assert.equal(full.messages[3].truncated, undefined, 'small outputs are untouched'); assert.equal(full.messages[3].images.length, 1);
  assert.ok(!JSON.stringify(full.messages[2]).includes('HIDDEN_REASONING_STRING'));
  assert.equal((await fetch(`${base}/api/conversation/mac/does-not-exist`, { headers: H })).status, 404);
  assert.equal((await fetch(`${base}/api/conversation/mac/bad$sid`, { headers: H })).status, 400);

  // Content-addressed image: authenticated, correct type and bytes, private caching.
  const imgId = full.messages[3].images[0].id; assert.match(imgId, /^[a-f0-9]{24}$/);
  assert.equal(calls.length, 4, 'remote never contacted for local data');
  const media = await fetch(`${base}${full.mediaBase}${imgId}`, { headers: H });
  assert.equal(media.status, 200); assert.equal(media.headers.get('content-type'), 'image/png'); assert.match(media.headers.get('cache-control'), /^private,/);
  assert.equal(Buffer.from(await media.arrayBuffer()).toString('base64'), PNG);
  assert.equal((await fetch(`${base}/api/media/${imgId}`)).status, 401);
  assert.equal((await fetch(`${base}/api/media/${'0'.repeat(24)}`, { headers: H })).status, 404);
  assert.equal((await fetch(`${base}/api/media/..%2F..%2Fconfig%2Fsecrets`, { headers: H })).status, 404);

  // Remote Claude/DeepSeek/web: same shape for the frontend, proxy reads only.
  const w = await (await fetch(`${base}/api/conversation/win/cc/win-cc-1`, { headers: H })).json();
  assert.equal(w.key, 'win:cc:win-cc-1'); assert.equal(w.source, 'win'); assert.equal(w.live, true); assert.equal(w.status, 'busy'); assert.equal(w.version, 'rv1');
  assert.deepEqual(w.messages.map(m => m.role), ['user', 'assistant', 'tool']); assert.equal(w.messages[2].output, '2026-12-27'); assert.equal(w.cwd, 'C:\\Users\\dev\\proj');
  assert.deepEqual(w.write, { enabled: true, reason: null, maxChars: 32000, mode: 'window' }); assert.equal(w.outbox, null);
  assert.ok(!JSON.stringify(w).includes(REMOTE_SECRET));
  assert.deepEqual(await (await fetch(`${base}/api/conversation/win/cc/win-cc-1?v=rv1`, { headers: H })).json(), { unchanged: true, version: 'rv1', outbox: null, queue: [] });
  const d = await (await fetch(`${base}/api/conversation/win/ds/win-ds-1`, { headers: H })).json();
  assert.deepEqual(d.write, { enabled: false, reason: 'window_closed', maxChars: 32000, mode: 'window' });
  assert.equal(d.key, 'win:ds:win-ds-1'); assert.equal(d.kind, 'ds'); assert.equal(d.title, 'DeepSeek 对话'); assert.equal(d.live, false); assert.equal(d.version, 'dv1'); assert.deepEqual(d.messages.map(m => m.content), ['DeepSeek 你好', 'DeepSeek 回复']); assert.ok(!JSON.stringify(d).includes(REMOTE_SECRET));
  const wb = await (await fetch(`${base}/api/conversation/web/web-1`, { headers: H })).json();
  assert.equal(wb.key, 'web:web-1'); assert.equal(wb.source, 'web'); assert.deepEqual(wb.messages.map(m => m.content), ['旧对话', '旧回复']);
  const upstream = calls.filter(c => !c.url.includes('/sessions') || /\/sessions\/[^/]+$/.test(c.url));
  assert.ok(calls.every(c => c.method === 'GET' && c.cookie === `cw_token=${REMOTE_SECRET}`), 'upstream only ever receives GET with its own cookie');
  assert.ok(!calls.some(c => c.url.includes('/input') || c.url.includes('/attach')));
  assert.equal((await fetch(`${base}/api/conversation/win/xx/win-cc-1`, { headers: H })).status, 404);

  // Every other write-shaped request is still refused even with a valid session.
  const upstreamBefore = calls.length;
  const sendHeaders = { ...H, 'content-type': 'application/json', 'x-claude-desk': 'send' };
  for (const [p, body] of [[`/api/conversation/mac/${SID}`, JSON.stringify({ input: 'malicious' })], ['/api/conversation/web/web-1/messages', JSON.stringify({ message: 'run something' })], ['/api/windows/win/extra', JSON.stringify({ kind: 'cc' })], ['/api/windows/mac/delete', '{}'], ['/api/overview', '{}'], ['/api/logout/extra', '{}']]) {
    const r = await fetch(`${base}${p}`, { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body });
    assert.equal(r.status, 405, p); assert.deepEqual(await r.json(), { error: 'method_not_allowed' });
  }
  assert.equal((await fetch(`${base}/api/overview`, { method: 'PUT', headers: H, body: '{}' })).status, 405);
  assert.equal((await fetch(`${base}/api/overview`, { method: 'DELETE', headers: H })).status, 405);
  assert.equal(calls.length, upstreamBefore, 'no request reached Windows for rejected writes');
  assert.equal((await fetch(`${base}/api/conversation/mac/${SID}/messages`, { method: 'PUT', headers: sendHeaders, body: '{"message":"x"}' })).status, 405);
  assert.equal((await fetch(`${base}/api/conversation/mac/${SID}`, { method: 'HEAD', headers: H })).status, 200);

  // Static assets: allow-listed, traversal-safe, no secrets directory reachable.
  assert.equal((await fetch(`${base}/assets/app.js`)).status, 200);
  assert.equal((await fetch(`${base}/vendor/marked.umd.js`)).status, 200);
  // Notification-only service worker must be reachable at the root scope and never carry a fetch/cache handler.
  const sw = await fetch(`${base}/sw.js`);
  assert.equal(sw.status, 200);
  assert.match(sw.headers.get('content-type') || '', /javascript/);
  const swText = await sw.text();
  assert.match(swText, /addEventListener\('notificationclick'/);
  assert.doesNotMatch(swText, /addEventListener\(['"](fetch|cache|message)/);
  for (const p of ['/config/secrets.json', '/data/cache/local/x.json', '/assets/../../config/secrets.json', '/assets/%2e%2e/%2e%2e/config/secrets.json', '/server.mjs', '/src/server.mjs', '/api/media/../../../config/secrets.json']) {
    const r = await fetch(`${base}${p}`, { headers: H }); assert.ok([400, 401, 403, 404].includes(r.status), `${p} → ${r.status}`); assert.ok(!(await r.text()).includes('passHash'));
  }
});

test('HTTP: upstream auth expiry and outage surface as read-only errors without leaking details', async (t) => {
  let mode = 'expired'; const seen = [];
  const remote = new RemoteWindows({ baseUrl: 'https://windows.invalid', cookie: 'cw_token=SECRET_NEVER_LEAK', fetchImpl: async (url) => { seen.push(url); if (mode === 'expired') return new Response('', { status: 401 }); if (mode === 'redirect') return new Response('', { status: 302, headers: { location: 'https://evil.example/login' } }); throw new Error('ECONNREFUSED 10.0.0.5:443'); } });
  await remote.refreshLists();
  const { base, calls } = await boot(t, { remote });
  const { cookie } = await login(base); const H = { cookie };
  const ov = await (await fetch(`${base}/api/overview`, { headers: H })).json();
  const win = ov.devices.find(d => d.id === 'win');
  assert.equal(win.sync.state, 'offline'); assert.equal(win.online, false); assert.equal(win.sync.error, 'remote_auth_expired'); assert.equal(win.host, '另一台设备');
  let r = await fetch(`${base}/api/conversation/win/cc/win-cc-1`, { headers: H }); let txt = await r.text();
  assert.equal(r.status, 502); assert.deepEqual(JSON.parse(txt), { error: 'remote_auth_expired' });
  mode = 'redirect'; r = await fetch(`${base}/api/conversation/web/web-1`, { headers: H }); txt = await r.text();
  assert.equal(r.status, 502); assert.ok(!txt.includes('evil.example'));
  mode = 'down'; r = await fetch(`${base}/api/conversation/win/cc/win-cc-1`, { headers: H }); txt = await r.text();
  assert.equal(r.status, 504); assert.deepEqual(JSON.parse(txt), { error: 'remote_unavailable' }); assert.ok(!txt.includes('10.0.0.5') && !txt.includes('SECRET_NEVER_LEAK'));
  // Local data remains fully usable while Windows is down.
  const ov2 = await (await fetch(`${base}/api/overview`, { headers: H })).json();
  assert.equal(ov2.devices.find(d => d.id === 'win').sync.error, 'remote_unreachable');
  assert.equal(ov2.devices.find(d => d.id === 'mac').total, 1);
  assert.equal((await fetch(`${base}/api/conversation/mac/${SID}`, { headers: H })).status, 200);
  assert.ok(seen.every(u => !String(u).includes('/input')));
});


async function waitUntil(fn, ms = 2500) {
  const start = Date.now();
  while (!await fn()) { if (Date.now() - start > ms) throw new Error('timed out waiting for condition'); await new Promise(r => setTimeout(r, 8)); }
}

// A real LocalVault + real MacOutbox driven by a simulated interactive window host.
// sendText marks the process busy; finish() appends an assistant row and returns it to idle.
function makeWindowLab(vault, { dir, rawFile, registry }) {
  const lab = { vault, opened: [], sends: [], sent: [], rawFile, dir, registry, failNext: null, rows: 0, registryOnly: false };
  const setReg = (sid, status, name = null) => { fs.mkdirSync(registry, { recursive: true }); fs.writeFileSync(path.join(registry, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: sid, cwd: dir, status, startedAt: Date.now(), kind: 'interactive', entrypoint: 'cli', ...(name ? { name } : {}) })); };
  lab.setReg = setReg;
  const fileFor = (sid) => sid === SID ? rawFile : path.join(path.dirname(rawFile), `${sid}.jsonl`);
  const append = (rows, file = rawFile) => fs.appendFileSync(file, rows.map(x => JSON.stringify(x)).join('\n') + '\n');
  lab.append = append;
  lab.emitUser = (text, sid = SID) => {
    if (sid !== SID && !fs.existsSync(fileFor(sid))) append([{ type: 'system', subtype: 'init', uuid: `new-${sid}`, timestamp: new Date().toISOString(), cwd: dir, sessionId: sid }], fileFor(sid));
    append([{ type: 'user', uuid: `phone-u${++lab.rows}`, timestamp: new Date().toISOString(), cwd: dir, promptSource: 'typed', entrypoint: 'cli', sessionId: sid, message: { role: 'user', content: text } }], fileFor(sid));
  };
  lab.finish = (text, sid = SID) => { append([{ type: 'assistant', uuid: `phone-a${++lab.rows}`, timestamp: new Date().toISOString(), cwd: dir, entrypoint: 'cli', sessionId: sid, message: { id: `phone-m${lab.rows}`, role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text }] } }], fileFor(sid)); setReg(sid, 'idle'); };
  lab.host = {
    managed: new Set(), canOpen: (cwd) => { try { return fs.realpathSync(cwd) === fs.realpathSync(dir); } catch { return false; } },
    async refresh() {}, isManaged(sid) { return this.managed.has(sid); }, workspaceList: () => [{ path: dir, name: 'fixture' }],
    paneFor(sid) { return this.managed.has(sid) ? { sid, pid: process.pid } : null; },
    async openWindow({ cwd, resumeSid }) { lab.opened.push({ cwd, resumeSid }); const sid = resumeSid || crypto.randomUUID(); this.managed.add(sid); if (!resumeSid && !lab.registryOnly) fs.writeFileSync(path.join(path.dirname(rawFile), `${sid}.jsonl`), JSON.stringify({ type: 'system', subtype: 'init', uuid: `new-${sid}`, timestamp: new Date().toISOString(), cwd, sessionId: sid }) + '\n'); setReg(sid, 'idle'); return { id: sid, cwd, shown: true }; },
    async sendText(sid, text) { if (lab.failNext) { const c = lab.failNext; lab.failNext = null; throw new WindowHostError(502, c); } lab.sends.push({ sid, text }); setReg(sid, 'busy'); },
    async kill(sid) { this.managed.delete(sid); }, async showWindow() { return true; },
  };
  lab.outbox = new MacOutbox({ vault, host: lab.host, readyPollMs: 8, winPollMs: 8, timeoutMs: 4000, noChangeTimeoutMs: 900, keepFinishedMs: 60000, maxConcurrent: 2 });
  return lab;
}
async function writableBoot(t) {
  const labs = [];
  const ctx = await boot(t, { makeOutbox: (vault, fixtureFiles) => { const lab = makeWindowLab(vault, fixtureFiles); labs.push(lab); return lab.outbox; } });
  return { ...ctx, lab: labs[0] };
}

test('HTTP send: requires auth + send header + JSON, validates input, and keeps automated sessions read-only', async (t) => {
  const { base, lab } = await writableBoot(t);
  const { cookie } = await login(base);
  const url = (sid = SID) => `${base}/api/conversation/mac/${sid}/messages`;
  const headers = { cookie, 'content-type': 'application/json', 'x-claude-desk': 'send' };
  const post = (body, { sid = SID, h = headers } = {}) => fetch(url(sid), { method: 'POST', headers: h, body: typeof body === 'string' ? body : JSON.stringify(body) });

  for (const auth of [{ 'content-type': 'application/json', 'x-claude-desk': 'send', 'x-forwarded-for': '203.0.113.9' }, { 'content-type': 'application/json', 'x-claude-desk': 'send', cookie: 'cd_session=forged.value', 'x-forwarded-for': '203.0.113.9' }]) {
    const r = await fetch(url(), { method: 'POST', headers: auth, body: '{"message":"must not arrive"}' }); assert.equal(r.status, 401); await r.text();
  }
  let r = await post({ message: 'no custom header' }, { h: { cookie, 'content-type': 'application/json' } });
  assert.equal(r.status, 403); assert.deepEqual(await r.json(), { error: 'send_header_required' });
  r = await post({ message: 'wrong header value' }, { h: { ...headers, 'x-claude-desk': 'yes' } }); assert.equal(r.status, 403); await r.text();
  r = await post({ message: 'form encoded' }, { h: { cookie, 'x-claude-desk': 'send', 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(r.status, 415); assert.deepEqual(await r.json(), { error: 'json_required' });
  r = await post('message=text', { h: { ...headers, 'content-type': 'text/plain' } }); assert.equal(r.status, 415); await r.text();
  for (const bad of ['bad%24sid', 'bad%2Fsid', '%E0%A4%A']) { r = await post({ message: 'x' }, { sid: bad }); assert.equal(r.status, 400, bad); assert.deepEqual(await r.json(), { error: 'bad_session_id' }); }
  r = await post('{"message":'); assert.equal(r.status, 400); assert.deepEqual(await r.json(), { error: 'bad_json' });
  for (const [body, error, status] of [[{}, 'invalid_message', 400], [{ message: 42 }, 'invalid_message', 400], [{ message: ['x'] }, 'invalid_message', 400], [{ message: ' \n\t ' }, 'empty_message', 400], [{ message: 'x'.repeat(28000) + '😀'.repeat(4001) }, 'message_too_long', 413], [{ message: 'echo \u001b[2J' }, 'invalid_characters', 400]]) {
    r = await post(body); assert.equal(r.status, status, error); assert.deepEqual(await r.json(), { error });
  }
  r = await post({ message: 'a'.repeat(192 * 1024 + 100) }); assert.equal(r.status, 413); assert.equal((await r.json()).error, 'body_too_large');
  r = await post({ message: 'unknown session' }, { sid: '33333333-3333-4333-8444-555555555555' }); assert.equal(r.status, 404); assert.deepEqual(await r.json(), { error: 'not_found' });

  const autoRows = [
    { type: 'user', uuid: 'su1', timestamp: '2026-12-27T09:00:00.000Z', cwd: lab.dir, promptSource: 'sdk', message: { role: 'user', content: 'automated SDK probe' } },
    { type: 'assistant', uuid: 'sa1', timestamp: '2026-12-27T09:00:01.000Z', cwd: lab.dir, message: { id: 'sm1', role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'probe reply' }] } },
  ];
  fs.writeFileSync(path.join(lab.dir, 'projects', '-Users-test-proj', `${AUTO_SID}.jsonl`), autoRows.map(x => JSON.stringify(x)).join('\n') + '\n');
  const auto = await (await fetch(`${base}/api/conversation/mac/${AUTO_SID}`, { headers: { cookie } })).json();
  assert.equal(auto.key, `mac:${AUTO_SID}`); assert.equal(auto.automated, true);
  assert.deepEqual(auto.write, { enabled: false, reason: 'automated', maxChars: 32000, mode: 'window' }); assert.equal(auto.outbox, null);
  r = await post({ message: 'should be refused for an automated probe' }, { sid: AUTO_SID });
  assert.equal(r.status, 403); assert.deepEqual(await r.json(), { error: 'read_only_session' });
  await new Promise(r => setTimeout(r, 30));
  assert.equal(lab.opened.length, 0, 'no rejected request ever opened a window'); assert.equal(lab.sends.length, 0); assert.equal(lab.outbox.jobs.length, 0);
  const normal = await (await fetch(`${base}/api/conversation/mac/${SID}`, { headers: { cookie } })).json();
  assert.deepEqual(normal.write, { enabled: true, reason: null, maxChars: 32000, mode: 'reopen' }); assert.equal(normal.outbox, null);
});

test('HTTP send: phone text reaches the same reopened window, queues FIFO while it runs, and returns the live transcript', async (t) => {
  const { base, lab } = await writableBoot(t);
  const { cookie } = await login(base);
  const H = { cookie };
  const headers = { cookie, 'content-type': 'application/json', 'x-claude-desk': 'send' };
  const url = `${base}/api/conversation/mac/${SID}/messages`;
  const post = (message) => fetch(url, { method: 'POST', headers, body: JSON.stringify({ message }) });
  const get = async (query = '') => (await fetch(`${base}/api/conversation/mac/${SID}${query}`, { headers: H })).json();

  const first = await get();
  assert.deepEqual(first.write, { enabled: true, reason: null, maxChars: 32000, mode: 'reopen' }); assert.equal(first.outbox, null); assert.ok(first.version);
  const promptOne = '  第一行：检查测试 ✅\r\n第二行 $(echo not-a-shell) `tick` "quoted"  \r\n';
  let r = await post(promptOne); let body = await r.json();
  assert.equal(r.status, 202); assert.equal(body.ok, true);
  assert.equal(body.outbox.state, 'queued'); assert.equal(body.outbox.pending, 1); assert.equal(body.outbox.startedAt, null); assert.match(body.outbox.id, /^[0-9a-f-]{36}$/);
  assert.ok(!JSON.stringify(body).includes('检查测试') && !JSON.stringify(body).includes('not-a-shell'), 'prompt is never echoed in the job snapshot');
  const normalized = '第一行：检查测试 ✅\n第二行 $(echo not-a-shell) `tick` "quoted"';
  await waitUntil(() => lab.sends.length === 1);
  assert.deepEqual(lab.opened, [{ cwd: lab.dir, resumeSid: SID }], 'closed history resumes in one managed interactive window under its original id');
  assert.deepEqual(lab.sends[0], { sid: SID, text: normalized });

  let snap = await get('?v=' + encodeURIComponent(first.version));
  assert.deepEqual(Object.keys(snap).sort(), ['outbox', 'queue', 'unchanged', 'version']);
  assert.deepEqual(snap.queue.map(q => [q.text, q.state, q.canRecall]), [[normalized, 'running', false]]);
  assert.equal(snap.unchanged, true); assert.equal(snap.outbox.id, body.outbox.id); assert.equal(snap.outbox.state, 'running'); assert.equal(snap.outbox.pending, 0); assert.ok(snap.outbox.startedAt >= body.outbox.createdAt);

  r = await post('第二条：等第一条完成'); body = await r.json();
  assert.equal(r.status, 202); assert.equal(body.outbox.state, 'running'); assert.equal(body.outbox.pending, 1); assert.equal(body.outbox.id, snap.outbox.id); assert.equal(body.outbox.enqueuedId, lab.outbox.jobs[1].id, 'the response names the job just accepted, not only the one still running'); assert.notEqual(body.outbox.enqueuedId, body.outbox.id); assert.ok(!JSON.stringify(body).includes('第二条'));
  await new Promise(r => setTimeout(r, 35)); assert.equal(lab.sends.length, 1, 'one writer per conversation; second message waits'); assert.equal(lab.outbox.jobs[1].state, 'queued');

  // The same interactive process writes the user turn; the panel sees it before the reply finishes.
  lab.emitUser(normalized);
  let full = await get('?v=' + encodeURIComponent(first.version));
  assert.equal(full.unchanged, undefined); assert.notEqual(full.version, first.version);
  assert.equal(full.messages.at(-1).role, 'user'); assert.equal(full.messages.at(-1).content, normalized);
  assert.equal(full.outbox.state, 'running'); assert.equal(full.outbox.pending, 1); assert.deepEqual(full.write, { enabled: true, reason: null, maxChars: 32000, mode: 'window', managed: true });

  // Finishing the first reply in that window releases the second instruction to the same window.
  lab.finish('手机指令已收到，这是第一条回复。');
  await waitUntil(() => lab.sends.length === 2);
  assert.equal(lab.outbox.jobs[0].state, 'done'); assert.deepEqual(lab.sends[1], { sid: SID, text: '第二条：等第一条完成' }); assert.equal(lab.opened.length, 1, 'no second process was opened');
  const mid = await get();
  assert.equal(mid.outbox.state, 'running'); assert.equal(mid.outbox.pending, 0); assert.equal(mid.messages.at(-1).content, '手机指令已收到，这是第一条回复。');
  snap = await get('?v=' + encodeURIComponent(mid.version));
  assert.equal(snap.unchanged, true); assert.equal(snap.version, mid.version); assert.deepEqual(snap.outbox, mid.outbox);
  // The owner-visible queue now carries undelivered/running smartphone text, but still never assistant transcript or tool output.
  assert.deepEqual(snap.queue.map(q => [q.text, q.state, q.held]), [['第二条：等第一条完成', 'running', false]]);
  assert.ok(!JSON.stringify(snap).includes('第一条回复'), 'status polling never carries assistant text');
  lab.emitUser('第二条：等第一条完成'); lab.finish('第二条也处理完了。');
  await waitUntil(() => lab.outbox.jobs[1].state === 'done');
  full = await get();
  assert.equal(full.messages.at(-1).content, '第二条也处理完了。'); assert.equal(full.messages.filter(m => m.role === 'user' && String(m.content).includes('第二条')).length, 1);
  assert.deepEqual(full.outbox, { id: lab.outbox.jobs[1].id, state: 'done', createdAt: lab.outbox.jobs[1].createdAt, startedAt: lab.outbox.jobs[1].startedAt, pending: 0, error: null });

  // A write that cannot be pasted is reported only as a stable code; prompt and internals never appear.
  lab.failNext = 'window_write_failed';
  r = await post('第三条：这次会失败'); assert.equal(r.status, 202);
  await waitUntil(() => lab.outbox.jobs[2].state === 'error');
  const failed = await get();
  assert.equal(failed.outbox.state, 'error'); assert.equal(failed.outbox.error, 'window_write_failed'); assert.equal(failed.outbox.pending, 0);
  const txt = JSON.stringify(failed); assert.ok(!txt.includes('第三条：这次会失败')); assert.ok(!txt.includes('window_write_failed    internal'));
  assert.equal(lab.opened.length, 1); assert.equal(lab.sends.length, 2);
});

test('HTTP new window: authenticated + custom header + JSON only; creates a Mac window through the runner', async (t) => {
  const { base, lab } = await writableBoot(t);
  const { cookie } = await login(base);
  const url = `${base}/api/windows/mac`;
  const headers = { cookie, 'content-type': 'application/json', 'x-claude-desk': 'send' };
  assert.equal((await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-claude-desk': 'send' }, body: '{}' })).status, 401);
  assert.equal((await fetch(url, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{}' })).status, 403);
  assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, 'content-type': 'text/plain' }, body: '{}' })).status, 415);
  const get = await fetch(url, { headers: { cookie } }); assert.equal(get.status, 405); await get.text();
  const ov = await (await fetch(`${base}/api/overview`, { headers: { cookie } })).json();
  assert.deepEqual(ov.launch.mac, { available: true, workspaces: [{ path: lab.dir, name: 'fixture' }] }); assert.equal(ov.launch.win.available, false);
  const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ cwd: lab.dir }) });
  const data = await r.json(); assert.equal(r.status, 200, JSON.stringify(data)); assert.equal(data.ok, true); assert.match(data.window.id, /^[0-9a-f-]{36}$/); assert.equal(data.window.cwd, lab.dir); assert.equal(data.window.terminalOpened, true);
  assert.deepEqual(lab.opened.at(-1), { cwd: lab.dir, resumeSid: undefined });
  assert.equal(lab.host.isManaged(data.window.id), true);
  const bad = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ cwd: 42 }) }); assert.equal(bad.status, 400); assert.deepEqual(await bad.json(), { error: 'cwd_required' });
});

test('HTTP new window: {kind, cwd} alone opens the requested trusted folder; path is only an alias and trust is never widened', async (t) => {
  const { base, lab } = await writableBoot(t);
  const { cookie } = await login(base);
  const url = `${base}/api/windows/mac`;
  const headers = { cookie, 'content-type': 'application/json', 'x-claude-desk': 'send' };
  const post = body => fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  // The lightweight fixture host accepts anything; wrap it with the same existence/trust gate as TerminalHost.
  const allowed = fs.realpathSync(lab.dir);
  const openFixture = lab.host.openWindow.bind(lab.host);
  lab.host.openWindow = async (opts) => {
    let real = null; try { real = fs.realpathSync(opts.cwd); } catch { /* missing */ }
    if (!real || !fs.statSync(real).isDirectory()) throw new WindowHostError(404, 'cwd_missing');
    if (real !== allowed) throw new WindowHostError(403, 'cwd_not_allowed');
    return openFixture(opts);
  };

  // The reported shape: exactly {kind, cwd}, no `path` and no other field.
  let r = await post({ kind: 'cc', cwd: lab.dir });
  let data = await r.json(); assert.equal(r.status, 200, JSON.stringify(data)); assert.equal(data.ok, true); assert.equal(data.window.cwd, lab.dir);
  assert.deepEqual(lab.opened.at(-1), { cwd: lab.dir, resumeSid: undefined });

  // Same result for a default cc window and for a pasted path with accidental surrounding whitespace.
  r = await post({ cwd: lab.dir }); data = await r.json(); assert.equal(r.status, 200, JSON.stringify(data));
  r = await post({ kind: 'cc', cwd: `  ${lab.dir}\n` }); data = await r.json(); assert.equal(r.status, 200, JSON.stringify(data)); assert.equal(data.window.cwd, lab.dir);

  // Compatibility alias: when cwd is absent, path names the same folder. An explicit bad cwd never falls back to path.
  r = await post({ kind: 'cc', path: lab.dir }); data = await r.json(); assert.equal(r.status, 200, JSON.stringify(data));
  const opened = lab.opened.length;
  r = await post({ kind: 'cc', cwd: '/etc', path: lab.dir }); assert.equal(r.status, 403); assert.deepEqual(await r.json(), { error: 'cwd_not_allowed' });
  r = await post({ kind: 'cc', cwd: '/definitely/not/a/workspace', path: lab.dir }); assert.equal(r.status, 404); assert.deepEqual(await r.json(), { error: 'cwd_missing' });
  r = await post({ kind: 'cc', path: 42 }); assert.equal(r.status, 400); assert.deepEqual(await r.json(), { error: 'cwd_required' });
  r = await post({ kind: 'cc', cwd: '   ' }); assert.equal(r.status, 400); assert.deepEqual(await r.json(), { error: 'cwd_required' });
  assert.equal(lab.opened.length, opened, 'rejected requests never spawn a window, even when a valid path alias is present');
});

test('HTTP: a new window with no transcript yet is listed and usable; its first turn promotes it to a normal transcript entry', async (t) => {
  const { base, lab, vault } = await writableBoot(t); lab.registryOnly = true;
  const { cookie } = await login(base); const H = { cookie };
  const headers = { ...H, 'content-type': 'application/json', 'x-claude-desk': 'send' };
  const made = await (await fetch(`${base}/api/windows/mac`, { method: 'POST', headers, body: JSON.stringify({ cwd: lab.dir }) })).json();
  const sid = made.window.id; assert.equal(vault.getConversation(sid), null);
  let ov = await (await fetch(`${base}/api/overview`, { headers: H })).json();
  let row = ov.conversations.find(c => c.key === `mac:${sid}`);
  assert.ok(row, 'empty new window appears in the overview'); assert.equal(row.live, true); assert.equal(row.managed, true); assert.match(row.title, /^cad-srv-[A-Za-z0-9]+ · 新窗口 \d\d:\d\d$/); assert.equal(row.titleCustom, false); assert.equal(row.pid, process.pid);
  assert.equal(ov.devices.find(d => d.id === 'mac').live, 1); assert.equal(ov.devices.find(d => d.id === 'mac').total, 2);
  const detail = await (await fetch(`${base}/api/conversation/mac/${sid}`, { headers: H })).json();
  assert.equal(detail.key, `mac:${sid}`); assert.equal(detail.live, true); assert.deepEqual(detail.messages, []); assert.equal(detail.version, null);
  assert.deepEqual(detail.write, { enabled: true, reason: null, maxChars: 32000, mode: 'window', managed: true }); assert.equal(detail.outbox, null);
  const sent = await fetch(`${base}/api/conversation/mac/${sid}/messages`, { method: 'POST', headers, body: JSON.stringify({ message: '  新窗口的第一条  ' }) });
  const accepted = await sent.json(); assert.equal(sent.status, 202, JSON.stringify(accepted)); assert.equal(accepted.outbox.state, 'queued');
  await waitUntil(() => lab.sends.length === 1); assert.deepEqual(lab.sends[0], { sid, text: '新窗口的第一条' });
  const running = await (await fetch(`${base}/api/conversation/mac/${sid}`, { headers: H })).json(); assert.equal(running.outbox.state, 'running'); assert.deepEqual(running.messages, []);
  lab.emitUser('新窗口的第一条', sid); lab.finish('收到第一条', sid);
  await waitUntil(async () => (await (await fetch(`${base}/api/conversation/mac/${sid}?v=`, { headers: H })).json()).outbox?.state === 'done');
  const done = await (await fetch(`${base}/api/conversation/mac/${sid}`, { headers: H })).json();
  assert.equal(done.live, true); assert.equal(done.pid, process.pid); assert.deepEqual(done.messages.map(m => m.role), ['user', 'assistant']); assert.ok(done.version); assert.equal(done.outbox.state, 'done'); assert.equal(done.outbox.error, null);
  ov = await (await fetch(`${base}/api/overview`, { headers: H })).json(); assert.equal(ov.conversations.filter(c => c.key === `mac:${sid}`).length, 1, 'promoted entry is not duplicated');
});

test('HTTP direct Mac window: a live Terminal-hosted process is writable in place and labelled direct; unsupported processes stay read-only', async (t) => {
  const { base, lab } = await writableBoot(t);
  lab.host.canDirect = (sid, pid) => pid === process.pid;
  lab.setReg(SID, 'idle'); await lab.vault.refresh({ force: true });
  const { cookie } = await login(base); const H = { cookie };
  const headers = { cookie, 'content-type': 'application/json', 'x-claude-desk': 'send' };
  const get = async () => (await fetch(`${base}/api/conversation/mac/${SID}`, { headers: H })).json();
  let ov = await (await fetch(`${base}/api/overview`, { headers: H })).json();
  let row = ov.conversations.find(c => c.id === SID);
  assert.equal(row.live, true); assert.equal(row.pid, process.pid); assert.equal(row.managed, false, 'not a console-created tmux window');
  let detail = await get();
  assert.deepEqual(detail.write, { enabled: true, reason: null, maxChars: 32000, mode: 'direct', managed: false, direct: true });
  let r = await fetch(`${base}/api/conversation/mac/${SID}/messages`, { method: 'POST', headers, body: JSON.stringify({ message: '  直接发给原来的终端  ' }) });
  let body = await r.json(); assert.equal(r.status, 202, JSON.stringify(body)); assert.equal(body.outbox.state, 'queued');
  await waitUntil(() => lab.sends.length === 1);
  assert.deepEqual(lab.sends[0], { sid: SID, text: '直接发给原来的终端' }); assert.equal(lab.opened.length, 0, 'never closes or replaces the original process');
  lab.emitUser('直接发给原来的终端'); lab.finish('原始终端已回复');
  await waitUntil(async () => (await get()).outbox?.state === 'done');
  detail = await get(); assert.equal(detail.live, true); assert.equal(detail.messages.at(-1).content, '原始终端已回复');
  assert.equal(detail.write.direct, true);
  // Once the process is no longer addressable the same session immediately falls back to read-only.
  lab.host.canDirect = () => false;
  detail = await get(); assert.deepEqual(detail.write, { enabled: false, reason: 'unmanaged_window', maxChars: 32000, mode: 'window' });
  r = await fetch(`${base}/api/conversation/mac/${SID}/messages`, { method: 'POST', headers, body: JSON.stringify({ message: '不能再发' }) });
  assert.equal(r.status, 403); assert.deepEqual(await r.json(), { error: 'unmanaged_window' });
  assert.equal(lab.sends.length, 1);
});

test('HTTP Windows launch: authenticated JSON-only route opens native Claude Code and DeepSeek windows, then the existing composer reaches them', async (t) => {
  const rows = { cc: [{ session_id: 'existing-cc', title: 'Existing', cwd: 'C:\\Users\\dev', updated: '2026-12-28 09:00', mtime: 1798458000.25, live: true, status: 'idle', pid: 111 }], ds: [] };
  const contents = new Map(); const calls = []; let seq = 0; let failNext = null;
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl = async (url, opts = {}) => {
    const pathname = new URL(url).pathname, method = opts.method || 'GET', body = typeof opts.body === 'string' ? JSON.parse(opts.body) : null;
    calls.push({ pathname, method, body, cookie: opts.headers?.Cookie });
    if (pathname === '/api/launch/workspaces') return json({ workspaces: [{ path: 'C:\\Users\\dev', name: '个人目录' }, { path: 'C:\\Users\\dev\\proj', name: 'proj' }, { path: 'C:\\Users\\dev\\', name: 'duplicate' }], kinds: ['cc', 'ds', 'web'] });
    if (pathname === '/api/sessions') return json([]);
    let m;
    if ((m = /^\/api\/(cc|ds)\/sessions$/.exec(pathname))) return json(rows[m[1]].map(r => ({ ...r })));
    if ((m = /^\/api\/(cc|ds)\/sessions\/new$/.exec(pathname)) && method === 'POST') {
      if (failNext) { const f = failNext; failNext = null; if (f === 'timeout') throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); if (f === 'down') throw new TypeError('fetch failed SECRET network'); return new Response('SECRET upstream detail', { status: Number(f), headers: f === '302' ? { location: 'https://evil.example/' } : {} }); }
      const kind = m[1], id = `${kind}-native-${++seq}`, row = { session_id: id, title: '新会话', cwd: body.cwd, updated: '2026-12-28 10:00', mtime: 1798461600 + seq, live: true, status: 'idle', pid: 5000 + seq };
      rows[kind].push(row); contents.set(`${kind}:${id}`, []); return json({ ok: true, kind, session_id: id, pid: row.pid, cwd: body.cwd, title: '' }, 201);
    }
    if ((m = /^\/api\/(cc|ds)\/sessions\/([^/]+)\/input$/.exec(pathname)) && method === 'POST') {
      const [, kind, id] = m, row = rows[kind].find(r => r.session_id === id); if (!row || !row.live) return json({ detail: 'not found' }, 404);
      const box = contents.get(`${kind}:${id}`); box.push({ role: 'user', content: body.text }); row.status = 'busy'; row.mtime += 0.001;
      setTimeout(() => { box.push({ role: 'assistant', content: `工作区回复：${body.text}` }); row.status = 'idle'; row.mtime += 0.001; }, 22);
      return json({ ok: true });
    }
    if ((m = /^\/api\/(cc|ds)\/sessions\/([^/]+)$/.exec(pathname))) {
      const [, kind, id] = m, row = rows[kind].find(r => r.session_id === id); if (!row) return json({ detail: 'not found' }, 404);
      return json({ ...row, version: `${row.mtime}:${contents.get(`${kind}:${id}`).length}`, messages: contents.get(`${kind}:${id}`) });
    }
    return json({ detail: 'not found' }, 404);
  };
  const remote = new RemoteWindows({ baseUrl: 'https://win.example', cookie: 'cw_token=SECRET_BRIDGE_COOKIE', fetchImpl });
  let outbox = null;
  const { base } = await boot(t, { remote, makeOutbox: (vault) => { outbox = new MacOutbox({ vault, host: null, remote, readyPollMs: 4, winPollMs: 4, timeoutMs: 4000, noChangeTimeoutMs: 500 }); return outbox; } });
  t.after(() => outbox.shutdown());
  const { cookie } = await login(base); const H = { cookie };
  const url = `${base}/api/windows/win`, headers = { cookie, 'content-type': 'application/json', 'x-claude-desk': 'send' };
  const post = (body, h = headers) => fetch(url, { method: 'POST', headers: h, body: typeof body === 'string' ? body : JSON.stringify(body) });

  let r = await post({ kind: 'cc', cwd: 'C:\\Users\\dev' }, { 'content-type': 'application/json', 'x-claude-desk': 'send' }); assert.equal(r.status, 401); await r.text();
  r = await post({ kind: 'cc', cwd: 'C:\\Users\\dev' }, { cookie, 'content-type': 'application/json' }); assert.equal(r.status, 403); assert.deepEqual(await r.json(), { error: 'send_header_required' });
  r = await post('kind=cc', { ...headers, 'content-type': 'application/x-www-form-urlencoded' }); assert.equal(r.status, 415); assert.deepEqual(await r.json(), { error: 'json_required' });
  r = await post('{"kind":'); assert.equal(r.status, 400); assert.deepEqual(await r.json(), { error: 'bad_json' });
  assert.equal((await fetch(url, { headers: H })).status, 405);
  assert.equal((await fetch(url, { method: 'PUT', headers, body: '{}' })).status, 405);

  const ov = await (await fetch(`${base}/api/overview`, { headers: H })).json();
  assert.deepEqual(ov.launch.win, { available: true, kinds: ['cc', 'ds'], workspaces: [{ path: 'C:\\Users\\dev', name: '个人目录' }, { path: 'C:\\Users\\dev\\proj', name: 'proj' }], reason: null });
  assert.ok(!JSON.stringify(ov).includes('SECRET_BRIDGE_COOKIE') && !JSON.stringify(ov).includes('cw_token'));
  const beforeBad = calls.length;
  for (const body of [{}, { kind: 'web' }, { kind: 'CC' }, { kind: 42 }, { kind: ['cc'] }, { kind: null }]) { r = await post(body); assert.equal(r.status, 400); assert.deepEqual(await r.json(), { error: 'bad_kind' }); }
  for (const cwd of [42, '', ['C:\\Users\\dev'], 'C:\\Users\\dev\u0000', 'C:\\' + 'x'.repeat(5000)]) { r = await post({ kind: 'cc', cwd }); assert.equal(r.status, 400); assert.deepEqual(await r.json(), { error: 'cwd_required' }); }
  for (const cwd of ['C:\\Windows', 'D:\\Users\\dev', 'C:\\Users\\dev\\other', 'C:\\Users\\dev\\..\\HP', 'Users\\HP', '\\\\evil\\share', '/Users/dev']) { r = await post({ kind: 'cc', cwd }); assert.equal(r.status, 403, cwd); assert.deepEqual(await r.json(), { error: 'cwd_not_allowed' }); }
  assert.equal(calls.slice(beforeBad).filter(c => c.pathname.endsWith('/sessions/new')).length, 0, 'validation rejects every bad request before any native process is launched');

  let expectedSeq = 0;
  for (const [kind, cwd, pid] of [['cc', 'C:\\Users\\dev', 5001], ['ds', 'C:\\Users\\dev\\proj', 5002]]) {
    r = await post({ kind, cwd }); const data = await r.json(); const expectedId = `${kind}-native-${++expectedSeq}`;
    assert.equal(r.status, 201, JSON.stringify(data)); assert.equal(data.ok, true);
    assert.deepEqual(data.window, { id: expectedId, kind, cwd, pid, terminalOpened: true });
    assert.ok(!JSON.stringify(data).includes('SECRET') && !JSON.stringify(data).includes('cw_token'));
    const detail = await (await fetch(`${base}/api/conversation/win/${kind}/${expectedId}`, { headers: H })).json();
    assert.equal(detail.live, true); assert.equal(detail.status, 'idle'); assert.equal(detail.pid, pid); assert.equal(detail.cwd, cwd); assert.equal(detail.write.enabled, true);
    const msg = `来自手机的 ${kind} 指令`;
    r = await fetch(`${base}/api/conversation/win/${kind}/${expectedId}/messages`, { method: 'POST', headers, body: JSON.stringify({ message: `  ${msg}  ` }) });
    const accepted = await r.json(); assert.equal(r.status, 202, JSON.stringify(accepted)); assert.equal(accepted.outbox.state, 'queued');
    let done = null; for (let i = 0; i < 80; i++) { await new Promise(x => setTimeout(x, 12)); done = await (await fetch(`${base}/api/conversation/win/${kind}/${expectedId}`, { headers: H })).json(); if (done.outbox?.state === 'done' || done.outbox?.state === 'error') break; }
    assert.equal(done.outbox?.state, 'done', JSON.stringify(done.outbox)); assert.deepEqual(done.messages.map(m => [m.role, m.content]), [['user', msg], ['assistant', `工作区回复：${msg}`]]);
    const ov2 = await (await fetch(`${base}/api/overview`, { headers: H })).json(); const row = ov2.conversations.find(c => c.key === `win:${kind}:${expectedId}`); assert.ok(row, 'new native window is in the unified list'); assert.equal(row.live, true); assert.equal(row.pid, pid);
  }
  const posts = calls.filter(c => c.pathname.endsWith('/sessions/new')); assert.equal(posts.length, 2);
  for (const c of posts) { assert.equal(c.method, 'POST'); assert.deepEqual(Object.keys(c.body), ['cwd']); assert.equal(c.cookie, 'cw_token=SECRET_BRIDGE_COOKIE'); }
  assert.deepEqual(calls.filter(c => c.pathname.endsWith('/input')).map(c => [c.pathname, c.body]), [['/api/cc/sessions/cc-native-1/input', { text: '来自手机的 cc 指令' }], ['/api/ds/sessions/ds-native-2/input', { text: '来自手机的 ds 指令' }]]);

  for (const [mode, status, code] of [['401', 502, 'remote_auth_expired'], ['302', 502, 'remote_auth_expired'], ['400', 400, 'cwd_invalid'], ['404', 400, 'cwd_invalid'], ['500', 502, 'launch_failed'], ['timeout', 504, 'remote_timeout'], ['down', 503, 'remote_unreachable']]) {
    failNext = mode; r = await post({ kind: 'cc', cwd: 'C:\\Users\\dev' }); const txt = await r.text();
    assert.equal(r.status, status, `${mode}: ${txt}`); assert.deepEqual(JSON.parse(txt), { error: code }); assert.ok(!txt.includes('SECRET') && !txt.includes('evil.example'));
  }
  assert.equal(calls.filter(c => c.pathname.endsWith('/sessions/new') && c.method === 'POST').length, 9, 'each failure came from one real bridge attempt, none was retried or fell back to another kind');
  assert.equal(rows.cc.length + rows.ds.length, 3, 'failed launches created no phantom rows');
});

test('HTTP direct Mac window: a freshly opened external Terminal session with no transcript yet is listed, writable, and followed across its first turn', async (t) => {
  const FRESH = '44444444-5555-4666-8777-888888888888';
  const { base, lab } = await writableBoot(t);
  lab.host.canDirect = (sid, pid) => pid === process.pid;
  lab.setReg(FRESH, 'idle', 'agent-98'); await lab.vault.refresh({ force: true });
  assert.equal(lab.vault.getConversation(FRESH), null, 'Claude has not written a transcript for this window yet');
  const { cookie } = await login(base); const H = { cookie }, headers = { ...H, 'content-type': 'application/json', 'x-claude-desk': 'send' };
  let ov = await (await fetch(`${base}/api/overview`, { headers: H })).json();
  let row = ov.conversations.find(c => c.id === FRESH);
  assert.ok(row, 'the live original window is visible before its first turn'); assert.equal(row.live, true); assert.equal(row.status, 'idle'); assert.equal(row.managed, false); assert.equal(row.pid, process.pid); assert.match(row.title, /^cad-srv-[A-Za-z0-9]+ · 新窗口 \d\d:\d\d$/); assert.ok(!row.title.includes('agent-98'), 'the CLI auto code is not shown as a title');
  let detail = await (await fetch(`${base}/api/conversation/mac/${FRESH}`, { headers: H })).json();
  assert.equal(detail.live, true); assert.deepEqual(detail.messages, []); assert.deepEqual(detail.write, { enabled: true, reason: null, maxChars: 32000, mode: 'direct', managed: false, direct: true });
  const prompt = '第一条：在全新原始终端里发送';
  let r = await fetch(`${base}/api/conversation/mac/${FRESH}/messages`, { method: 'POST', headers, body: JSON.stringify({ message: prompt }) });
  let accepted = await r.json(); assert.equal(r.status, 202, JSON.stringify(accepted)); assert.equal(accepted.outbox.state, 'queued');
  await waitUntil(() => lab.sends.length === 1); assert.deepEqual(lab.sends[0], { sid: FRESH, text: prompt }); assert.equal(lab.opened.length, 0);
  await new Promise(x => setTimeout(x, 55));
  assert.equal(lab.outbox.jobs.at(-1).state, 'running', 'registry-only wait does not misread a missing transcript as a dead window');
  lab.emitUser(prompt, FRESH); lab.finish('新窗口第一次回复', FRESH);
  let done = null; for (let i = 0; i < 120; i++) { await new Promise(x => setTimeout(x, 15)); done = await (await fetch(`${base}/api/conversation/mac/${FRESH}`, { headers: H })).json(); if (done.outbox?.state === 'done' || done.outbox?.state === 'error') break; }
  assert.equal(done.live, true); assert.equal(done.outbox.state, 'done', JSON.stringify(done.outbox)); assert.equal(done.outbox.error, null);
  assert.deepEqual(done.messages.map(m => [m.role, String(m.content).slice(0, 30)]), [['user', prompt], ['assistant', '新窗口第一次回复']]);
  ov = await (await fetch(`${base}/api/overview`, { headers: H })).json(); assert.equal(ov.conversations.filter(c => c.id === FRESH).length, 1, 'promoted to a normal transcript entry without duplication');
  assert.equal(ov.conversations.find(c => c.id === FRESH).live, true); assert.equal(ov.conversations.find(c => c.id === FRESH).managed, false);
});

// ───────────── readable titles, owner renames, closing managed windows ─────────────

test('HTTP rename (Mac): owner names are validated, persisted in a private overlay, survive restart, and never edit Claude files', async (t) => {
  const ctx = await writableBoot(t); const { base, lab, rawFile, titleFile, vault, remote, assetsDir, secrets } = ctx;
  const beforeRaw = fs.readFileSync(rawFile, 'utf8');
  const { cookie } = await login(base); const H = { cookie };
  const headers = { ...H, 'content-type': 'application/json', 'x-claude-desk': 'send' };
  const detailUrl = `${base}/api/conversation/mac/${SID}`;
  const titleUrl = `${base}/api/conversation/mac/${SID}/title`;
  const post = (body, h = headers) => fetch(titleUrl, { method: 'POST', headers: h, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const overview = async () => (await (await fetch(`${base}/api/overview`, { headers: H })).json()).conversations;

  // Same guards as every other write route.
  let r = await post({ title: 'x' }, { 'content-type': 'application/json', 'x-claude-desk': 'send' }); assert.equal(r.status, 401); await r.text();
  r = await post({ title: 'x' }, { cookie, 'content-type': 'application/json' }); assert.equal(r.status, 403); assert.deepEqual(await r.json(), { error: 'send_header_required' });
  r = await post('title=x', { cookie, 'x-claude-desk': 'send', 'content-type': 'application/x-www-form-urlencoded' }); assert.equal(r.status, 415); assert.deepEqual(await r.json(), { error: 'json_required' });
  r = await fetch(titleUrl, { method: 'PUT', headers, body: '{}' }); assert.equal(r.status, 405); await r.text();
  r = await fetch(titleUrl, { method: 'DELETE', headers }); assert.equal(r.status, 405); await r.text();
  r = await fetch(titleUrl, { headers: H }); assert.equal(r.status, 404); await r.text();
  assert.equal(fs.existsSync(titleFile), false, 'rejected requests wrote nothing');

  let before = await (await fetch(detailUrl, { headers: H })).json();
  assert.equal(before.title, '集成测试会话'); assert.equal(before.titleCustom, false);
  assert.equal(before.outbox, null, 'no window is running');
  assert.equal(lab.opened.length + lab.sends.length, 0);

  // Rename: whitespace is tidied, every visible surface updates, nothing else in the conversation changes.
  r = await post({ title: '  周报\n核对\t第二轮  ' });
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true, key: `mac:${SID}`, title: '周报 核对 第二轮', custom: true });
  let row = (await overview()).find(c => c.key === `mac:${SID}`);
  assert.equal(row.title, '周报 核对 第二轮'); assert.equal(row.titleCustom, true);
  let after = await (await fetch(detailUrl, { headers: H })).json();
  assert.equal(after.title, '周报 核对 第二轮'); assert.equal(after.titleCustom, true);
  assert.deepEqual({ ...after, title: before.title, titleCustom: before.titleCustom }, before, 'messages and every other field are untouched');
  assert.equal(fs.readFileSync(rawFile, 'utf8'), beforeRaw, 'the Claude transcript is not edited');
  assert.equal(fs.statSync(titleFile).mode & 0o777, 0o600, 'the overlay is private to the owner');
  let disk = JSON.parse(fs.readFileSync(titleFile, 'utf8'));
  assert.deepEqual(Object.keys(disk.titles), [`mac:${SID}`]); assert.equal(disk.titles[`mac:${SID}`].title, '周报 核对 第二轮');
  assert.deepEqual(fs.existsSync(lab.registry) ? fs.readdirSync(lab.registry) : [], [], 'no Claude registry file was created or touched');
  assert.equal(lab.opened.length + lab.sends.length, 0, 'renaming never opens, restarts or types into a window');

  // 48 characters is the limit, counted as people see them (emoji count once).
  const emoji = '😀'.repeat(48);
  r = await post({ title: emoji }); assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true, key: `mac:${SID}`, title: emoji, custom: true });
  for (const [body, status, error] of [
    [{ title: emoji + '😀' }, 400, 'title_too_long'], [{ title: '字'.repeat(49) }, 400, 'title_too_long'],
    [{}, 400, 'invalid_title'], [{ title: 42 }, 400, 'invalid_title'], [{ title: null }, 400, 'invalid_title'], [{ title: ['x'] }, 400, 'invalid_title'], [[], 400, 'invalid_title'],
    ['{"title":', 400, 'bad_json'], [{ title: 'x'.repeat(9000) }, 413, 'body_too_large'],
  ]) {
    r = await post(body); assert.equal(r.status, status, JSON.stringify(body).slice(0, 40)); const err = await r.json(); assert.equal(err.error, error, JSON.stringify(body).slice(0, 40));
  }
  assert.equal((await (await fetch(detailUrl, { headers: H })).json()).title, emoji, 'rejected input keeps the saved name');

  // Unknown or malformed ids are refused and write nothing.
  r = await fetch(`${base}/api/conversation/mac/33333333-3333-4333-8444-555555555555/title`, { method: 'POST', headers, body: JSON.stringify({ title: '幽灵' }) });
  assert.equal(r.status, 404); assert.deepEqual(await r.json(), { error: 'not_found' });
  r = await fetch(`${base}/api/conversation/mac/bad%24sid/title`, { method: 'POST', headers, body: JSON.stringify({ title: '幽灵' }) });
  assert.equal(r.status, 400); assert.deepEqual(await r.json(), { error: 'bad_session_id' });
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(titleFile, 'utf8')).titles), [`mac:${SID}`]);

  // An empty title removes the overlay and restores the automatic one.
  r = await post({ title: '   ' });
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true, key: `mac:${SID}`, title: '集成测试会话', custom: false });
  row = (await overview()).find(c => c.key === `mac:${SID}`);
  assert.equal(row.title, '集成测试会话'); assert.equal(row.titleCustom, false);
  after = await (await fetch(detailUrl, { headers: H })).json();
  assert.equal(after.title, '集成测试会话'); assert.equal(after.titleCustom, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(titleFile, 'utf8')).titles, {});

  // Saved names belong to the desk data, not to one process: a fresh desk reads them back.
  r = await post({ title: '重启后还在的名字' }); assert.equal(r.status, 200); await r.text();
  const desk2 = await createDesk({ secrets, vault, remote, remotePollMs: 0, assetsDir, titleFile, outbox: lab.outbox });
  const addr2 = await desk2.start(0, '127.0.0.1');
  try {
    const base2 = `http://127.0.0.1:${addr2.port}`;
    const second = await login(base2); assert.equal(second.r.status, 200);
    const ov2 = await (await fetch(`${base2}/api/overview`, { headers: { cookie: second.cookie } })).json();
    const row2 = ov2.conversations.find(c => c.key === `mac:${SID}`);
    assert.equal(row2.title, '重启后还在的名字'); assert.equal(row2.titleCustom, true);
    const d2 = await (await fetch(`${base2}/api/conversation/mac/${SID}`, { headers: { cookie: second.cookie } })).json();
    assert.equal(d2.title, '重启后还在的名字'); assert.equal(d2.titleCustom, true);
  } finally { await desk2.close(); }
});

test('HTTP rename (Mac): a registry auto code never hides a real title, and a window without a transcript yet can be named, reset, and shows a readable default', async (t) => {
  const { base, lab, vault, titleFile } = await writableBoot(t); lab.registryOnly = true;
  const { cookie } = await login(base); const H = { cookie };
  const headers = { ...H, 'content-type': 'application/json', 'x-claude-desk': 'send' };
  const overview = async () => (await (await fetch(`${base}/api/overview`, { headers: H })).json()).conversations;

  // Claude registered the existing, titled session under a CLI code: the real title still wins.
  lab.setReg(SID, 'idle', 'agent-1e'); await vault.refresh({ force: true });
  let row = (await overview()).find(c => c.key === `mac:${SID}`);
  assert.equal(row.title, '集成测试会话'); assert.notEqual(row.title, 'agent-1e');

  // A brand-new managed window with no transcript yet.
  const made = await (await fetch(`${base}/api/windows/mac`, { method: 'POST', headers, body: JSON.stringify({ cwd: lab.dir }) })).json();
  const sid = made.window.id; assert.equal(vault.getConversation(sid), null);
  lab.setReg(sid, 'idle', 'agent-84');
  row = (await overview()).find(c => c.key === `mac:${sid}`);
  const auto = row.title; assert.match(auto, /^cad-srv-[A-Za-z0-9]+ · 新窗口 \d\d:\d\d$/); assert.equal(row.titleCustom, false); assert.equal(row.managed, true);
  let detail = await (await fetch(`${base}/api/conversation/mac/${sid}`, { headers: H })).json();
  assert.equal(detail.title, auto); assert.equal(detail.titleCustom, false); assert.deepEqual(detail.messages, []); assert.equal(detail.write.managed, true);
  const tr = path.join(lab.dir, 'projects', '-Users-test-proj', `${sid}.jsonl`); assert.equal(fs.existsSync(tr), false, 'the window has not written anything yet');

  r: {
    let r = await fetch(`${base}/api/conversation/mac/${sid}/title`, { method: 'POST', headers, body: JSON.stringify({ title: '给新窗口起个名字' }) });
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true, key: `mac:${sid}`, title: '给新窗口起个名字', custom: true });
  }
  row = (await overview()).find(c => c.key === `mac:${sid}`);
  assert.equal(row.title, '给新窗口起个名字'); assert.equal(row.titleCustom, true); assert.equal(row.live, true); assert.equal(row.managed, true);
  detail = await (await fetch(`${base}/api/conversation/mac/${sid}`, { headers: H })).json();
  assert.equal(detail.title, '给新窗口起个名字'); assert.equal(detail.titleCustom, true); assert.deepEqual(detail.messages, []); assert.equal(detail.live, true);
  assert.equal(fs.existsSync(tr), false, 'naming a pending window does not create or touch its future transcript');
  assert.equal(lab.sends.length + lab.opened.length, 1, 'only the original openWindow happened');

  // Reset returns the same readable default the console would have shown on its own.
  let r = await fetch(`${base}/api/conversation/mac/${sid}/title`, { method: 'POST', headers, body: JSON.stringify({ title: '' }) });
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true, key: `mac:${sid}`, title: auto, custom: false });
  row = (await overview()).find(c => c.key === `mac:${sid}`);
  assert.equal(row.title, auto); assert.equal(row.titleCustom, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(titleFile, 'utf8')).titles, {});

  // The existing archived session can be renamed too.
  r = await fetch(`${base}/api/conversation/mac/${SID}/title`, { method: 'POST', headers, body: JSON.stringify({ title: '归档里的会话' }) });
  assert.equal(r.status, 200); await r.text();
  assert.equal((await overview()).find(c => c.key === `mac:${SID}`).title, '归档里的会话');
});

test('HTTP rename (Windows): names are stored locally for display only and never reach the Windows bridge', async (t) => {
  const { base, calls, remote } = await boot(t);
  const { cookie } = await login(base); const H = { cookie };
  const headers = { ...H, 'content-type': 'application/json', 'x-claude-desk': 'send' };
  const overview = async () => (await (await fetch(`${base}/api/overview`, { headers: H })).json()).conversations;
  const rename = (kind, sid, body) => fetch(`${base}/api/conversation/win/${kind}/${sid}/title`, { method: 'POST', headers, body: JSON.stringify(body) });

  const ccBefore = await (await fetch(`${base}/api/conversation/win/cc/win-cc-1`, { headers: H })).json();
  assert.equal(ccBefore.title, 'Windows 项目'); assert.equal(ccBefore.titleCustom, false);
  calls.length = 0;

  let r = await rename('cc', 'win-cc-1', { title: '  Windows 上的项目  ' });
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true, key: 'win:cc:win-cc-1', title: 'Windows 上的项目', custom: true });
  assert.equal(calls.length, 0, 'renaming made no request at all to the Windows bridge');
  assert.equal(remote.details.get('win:cc:win-cc-1').conv.title, 'Windows 项目', 'the bridge-side conversation was not altered');

  let rows = await overview();
  assert.equal(rows.find(c => c.key === 'win:cc:win-cc-1').title, 'Windows 上的项目'); assert.equal(rows.find(c => c.key === 'win:cc:win-cc-1').titleCustom, true);
  let ccAfter = await (await fetch(`${base}/api/conversation/win/cc/win-cc-1`, { headers: H })).json();
  assert.equal(ccAfter.title, 'Windows 上的项目'); assert.equal(ccAfter.titleCustom, true);
  assert.deepEqual({ ...ccAfter, title: ccBefore.title, titleCustom: ccBefore.titleCustom }, ccBefore);
  assert.equal(remote.details.get('win:cc:win-cc-1').conv.title, 'Windows 项目', 'even after re-reading the detail the bridge copy is untouched');

  // Closed DeepSeek history can be renamed as well.
  r = await rename('ds', 'win-ds-1', { title: 'DeepSeek 旧对话整理' });
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true, key: 'win:ds:win-ds-1', title: 'DeepSeek 旧对话整理', custom: true });
  rows = await overview();
  assert.equal(rows.find(c => c.key === 'win:ds:win-ds-1').title, 'DeepSeek 旧对话整理'); assert.equal(rows.find(c => c.key === 'win:ds:win-ds-1').live, false);
  let ds = await (await fetch(`${base}/api/conversation/win/ds/win-ds-1`, { headers: H })).json();
  assert.equal(ds.title, 'DeepSeek 旧对话整理'); assert.equal(ds.titleCustom, true);

  // Validation and unknown targets.
  for (const [body, status, error] of [[{ title: '字'.repeat(49) }, 400, 'title_too_long'], [{ title: 9 }, 400, 'invalid_title'], [{}, 400, 'invalid_title']]) {
    r = await rename('cc', 'win-cc-1', body); assert.equal(r.status, status); assert.deepEqual(await r.json(), { error });
  }
  assert.equal((await (await fetch(`${base}/api/conversation/win/cc/win-cc-1`, { headers: H })).json()).title, 'Windows 上的项目', 'rejected input keeps the saved name');
  r = await rename('cc', 'win-cc-999', { title: '幽灵' }); assert.equal(r.status, 404); assert.deepEqual(await r.json(), { error: 'not_found' });
  r = await rename('ds', 'win-cc-1', { title: '幽灵' }); assert.equal(r.status, 404); assert.deepEqual(await r.json(), { error: 'not_found' });
  r = await fetch(`${base}/api/conversation/win/web/web-1/title`, { method: 'POST', headers, body: JSON.stringify({ title: '幽灵' }) }); assert.equal(r.status, 405); await r.text();
  r = await fetch(`${base}/api/conversation/win/cc/win-cc-1/title`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ title: 'x' }) }); assert.equal(r.status, 403); await r.text();
  r = await rename('cc', 'win-cc-1', { title: 'x' }); assert.equal(r.status, 200); await r.text(); // still works afterwards

  // Clearing goes back to what the bridge calls it.
  r = await rename('cc', 'win-cc-1', { title: '' });
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true, key: 'win:cc:win-cc-1', title: 'Windows 项目', custom: false });
  r = await rename('ds', 'win-ds-1', { title: '' });
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true, key: 'win:ds:win-ds-1', title: 'DeepSeek 对话', custom: false });
  rows = await overview();
  assert.equal(rows.find(c => c.key === 'win:cc:win-cc-1').title, 'Windows 项目'); assert.equal(rows.find(c => c.key === 'win:ds:win-ds-1').title, 'DeepSeek 对话');
  assert.ok(calls.every(c => c.method === 'GET'), 'no write verb was ever sent to the bridge');
});

test('HTTP close: idle managed window closes with confirmation, keeps its history, and reopens by id; guards refuse everything else', async (t) => {
  const { base, lab, vault, rawFile } = await writableBoot(t);
  const beforeRaw = fs.readFileSync(rawFile, 'utf8');
  const { cookie } = await login(base); const H = { cookie };
  const headers = { ...H, 'content-type': 'application/json', 'x-claude-desk': 'send' };
  const overview = async () => (await (await fetch(`${base}/api/overview`, { headers: H })).json()).conversations;
  const detailOf = async (sid) => (await (await fetch(`${base}/api/conversation/mac/${sid}`, { headers: H })).json());
  const closeUrl = (sid = SID) => `${base}/api/conversation/mac/${sid}/close`;
  const close = (sid = SID, h = headers, body = '{}') => fetch(closeUrl(sid), { method: 'POST', headers: h, body });

  const killed = [];
  const realKill = lab.host.kill.bind(lab.host);
  // The fake terminal removes its pane; also drop the live registration, as a real tmux kill makes the process (and registry entry) dead.
  const liveKill = async (sid) => { killed.push(sid); await realKill(sid); try { fs.unlinkSync(path.join(lab.registry, `${process.pid}.json`)); } catch { /* none */ } };
  lab.host.kill = liveKill;
  lab.host.managed.add(SID); lab.setReg(SID, 'idle'); await vault.refresh({ force: true });

  // Missing header / non-JSON never reach the runner.
  for (const [h, status, error] of [
    [{ 'content-type': 'application/json', 'x-claude-desk': 'send' }, 401, 'unauthorized'],
    [{ cookie, 'content-type': 'application/json' }, 403, 'send_header_required'],
    [{ cookie, 'x-claude-desk': 'send', 'content-type': 'text/plain' }, 415, 'json_required'],
  ]) {
    const r = await close(SID, h); assert.equal(r.status, status); assert.deepEqual(await r.json(), { error });
  }
  for (const method of ['PUT', 'DELETE', 'PATCH']) { const r = await fetch(closeUrl(), { method, headers }); assert.equal(r.status, 405); await r.text(); }
  let r = await fetch(closeUrl(), { headers: H }); assert.equal(r.status, 404); await r.text();
  r = await close('bad%24sid'); assert.equal(r.status, 400); assert.deepEqual(await r.json(), { error: 'bad_session_id' });
  r = await close(SID, headers, '{not json'); assert.equal(r.status, 400); assert.deepEqual(await r.json(), { error: 'bad_json' });
  r = await close(SID, headers, JSON.stringify({ pad: 'a'.repeat(4000) })); assert.equal(r.status, 413); assert.equal((await r.json()).error, 'body_too_large');
  assert.deepEqual(killed, [], 'none of the rejected requests touched the window'); assert.equal(lab.host.managed.has(SID), true);

  // A window that reports it is working is never killed.
  lab.setReg(SID, 'busy'); await vault.refresh({ force: true });
  assert.equal((await detailOf(SID)).status, 'busy');
  r = await close(); assert.equal(r.status, 409); assert.deepEqual(await r.json(), { error: 'window_busy' });
  assert.deepEqual(killed, []); assert.equal(lab.host.managed.has(SID), true);

  // Idle: one confirmation closes the managed window.
  lab.setReg(SID, 'idle'); await vault.refresh({ force: true });
  assert.equal((await detailOf(SID)).live, true); assert.equal((await overview()).find(c => c.key === `mac:${SID}`).managed, true);
  r = await close(); assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true, closed: true, id: SID });
  assert.deepEqual(killed, [SID]); assert.equal(lab.host.managed.has(SID), false);
  let row = (await overview()).find(c => c.key === `mac:${SID}`);
  assert.ok(row, 'closed window stays in the list as history'); assert.equal(row.live, false); assert.ok(!row.managed); assert.equal(row.title, '集成测试会话');
  let hist = await detailOf(SID);
  assert.equal(hist.live, false); assert.equal(hist.status, 'closed'); assert.deepEqual(hist.messages, beforeRaw ? hist.messages : null); assert.ok(hist.messages.length >= 4, 'history messages remain readable');
  assert.equal(fs.readFileSync(rawFile, 'utf8'), beforeRaw, 'closing never deletes or rewrites the transcript on disk');
  assert.equal(lab.sends.length, 0, 'closing did not send anything into the session');

  // Closing an already-closed window is a conflict, not a second kill.
  r = await close(); assert.equal(r.status, 409); assert.deepEqual(await r.json(), { error: 'window_closed' });
  assert.deepEqual(killed, [SID]);

  // History can still be reopened by sending a message; the same id comes back as a managed window.
  r = await fetch(`${base}/api/conversation/mac/${SID}/messages`, { method: 'POST', headers, body: JSON.stringify({ message: '关窗后再写一句' }) });
  let accepted = await r.json(); assert.equal(r.status, 202, JSON.stringify(accepted)); assert.equal(accepted.outbox.state, 'queued');
  await waitUntil(() => lab.sends.length === 1); assert.deepEqual(lab.sends[0], { sid: SID, text: '关窗后再写一句' });
  assert.equal(lab.opened.at(-1).resumeSid, SID, 'reopened the archived conversation, not a fresh one'); assert.equal(lab.host.managed.has(SID), true);
  lab.emitUser('关窗后再写一句', SID); lab.finish('回来了', SID);
  let done = null; for (let i = 0; i < 160; i++) { await new Promise(x => setTimeout(x, 15)); done = await detailOf(SID); if (done.outbox?.state === 'done' || done.outbox?.state === 'error') break; }
  assert.equal(done.outbox?.state, 'done', JSON.stringify(done.outbox)); assert.equal(done.live, true);
  assert.equal((await overview()).find(c => c.key === `mac:${SID}`).managed, true);

  // External, original Terminal windows are never managed, closed, or killed.
  const EXT = '44444444-5555-4666-8777-888888888888';
  lab.host.managed.delete(SID); killed.length = 0;
  lab.host.canDirect = (sid, pid) => pid === process.pid;
  lab.setReg(EXT, 'idle', 'agent-98'); await vault.refresh({ force: true });
  row = (await overview()).find(c => c.key === `mac:${EXT}`);
  assert.equal(row.live, true); assert.equal(row.managed, false);
  r = await close(EXT); assert.equal(r.status, 403); assert.deepEqual(await r.json(), { error: 'unmanaged_window' });
  assert.deepEqual(killed, [], 'the runner refused before any kill call'); assert.equal(lab.host.isManaged(EXT), false);

  // Automated probe sessions are read-only here as everywhere else.
  const autoRows = [
    { type: 'user', uuid: 'cu1', timestamp: '2026-12-27T09:00:00.000Z', cwd: lab.dir, promptSource: 'sdk', message: { role: 'user', content: 'automated SDK probe' } },
    { type: 'assistant', uuid: 'ca1', timestamp: '2026-12-27T09:00:01.000Z', cwd: lab.dir, message: { id: 'cm1', role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'probe reply' }] } },
  ];
  fs.writeFileSync(path.join(lab.dir, 'projects', '-Users-test-proj', `${AUTO_SID}.jsonl`), autoRows.map(x => JSON.stringify(x)).join('\n') + '\n');
  lab.host.managed.add(AUTO_SID);
  r = await close(AUTO_SID); assert.equal(r.status, 403); assert.deepEqual(await r.json(), { error: 'read_only_session' });
  assert.equal(lab.host.isManaged(AUTO_SID), true); assert.deepEqual(killed, []);
  lab.host.managed.delete(AUTO_SID);

  // Unknown ids are not found.
  r = await close('33333333-3333-4333-8444-555555555555'); assert.equal(r.status, 404); assert.deepEqual(await r.json(), { error: 'not_found' });

  // A pane that will not die is reported as a failure rather than silently marked closed.
  lab.host.managed.add(SID); lab.setReg(SID, 'idle'); await vault.refresh({ force: true });
  lab.host.kill = async () => { /* pretends to kill */ };
  r = await close(); assert.equal(r.status, 502); assert.deepEqual(await r.json(), { error: 'window_close_failed' });
  assert.equal(lab.host.isManaged(SID), true);
  lab.host.kill = async () => { throw new Error('tmux gone'); };
  r = await close(); assert.equal(r.status, 502); assert.deepEqual(await r.json(), { error: 'window_close_failed' });
  lab.host.kill = liveKill;
  r = await close(); assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true, closed: true, id: SID });
});

test('HTTP close: a window with a queued or running task from the phone is not closed until that turn finishes', async (t) => {
  const { base, lab, vault } = await writableBoot(t);
  const { cookie } = await login(base); const H = { cookie };
  const headers = { ...H, 'content-type': 'application/json', 'x-claude-desk': 'send' };
  const detailOf = async (sid) => (await (await fetch(`${base}/api/conversation/mac/${sid}`, { headers: H })).json());
  const close = (sid = SID) => fetch(`${base}/api/conversation/mac/${sid}/close`, { method: 'POST', headers, body: '{}' });
  const killed = [];
  const realKill = lab.host.kill.bind(lab.host);
  lab.host.kill = async (sid) => { killed.push(sid); await realKill(sid); try { fs.unlinkSync(path.join(lab.registry, `${process.pid}.json`)); } catch { /* none */ } };
  lab.host.managed.add(SID); lab.setReg(SID, 'idle'); await vault.refresh({ force: true });

  const prompt = '接着把这件事做完';
  let r = await fetch(`${base}/api/conversation/mac/${SID}/messages`, { method: 'POST', headers, body: JSON.stringify({ message: prompt }) });
  let accepted = await r.json(); assert.equal(r.status, 202, JSON.stringify(accepted));
  await waitUntil(() => lab.sends.length === 1); assert.equal(lab.outbox.jobs.at(-1).state, 'running');
  // Even if the CLI registry still claims idle, an active outbox job protects the window.
  lab.setReg(SID, 'idle'); await vault.refresh({ force: true });
  let d = await detailOf(SID); assert.equal(d.status, 'idle'); assert.equal(d.outbox.state, 'running'); assert.equal(d.write.enabled, true);
  r = await close(); assert.equal(r.status, 409); assert.deepEqual(await r.json(), { error: 'window_busy' });
  assert.deepEqual(killed, []); assert.equal(lab.host.isManaged(SID), true);

  // Once the turn is finished the same window can be closed.
  lab.emitUser(prompt, SID); lab.finish('做完了', SID);
  let done = null; for (let i = 0; i < 200; i++) { await new Promise(x => setTimeout(x, 15)); done = await detailOf(SID); if (done.outbox?.state === 'done' || done.outbox?.state === 'error') break; }
  assert.equal(done.outbox?.state, 'done', JSON.stringify(done.outbox));
  r = await close(); assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true, closed: true, id: SID });
  assert.deepEqual(killed, [SID]); assert.equal(lab.host.isManaged(SID), false);
  const hist = await detailOf(SID); assert.equal(hist.live, false); assert.ok(hist.messages.some(m => String(m.content).includes('做完了')), 'the finished answer is part of the preserved history');
});

test('HTTP close: an explicit manual confirmation may interrupt a busy window and returns every unsent phone original without auto-reopening it', async (t) => {
  const { base, lab, vault } = await writableBoot(t);
  const { cookie } = await login(base); const H = { cookie };
  const headers = { ...H, 'content-type': 'application/json', 'x-claude-desk': 'send' };
  const url = `${base}/api/conversation/mac/${SID}`;
  const close = (body = '{}') => fetch(`${url}/close`, { method: 'POST', headers, body });
  const detailOf = async () => (await (await fetch(url, { headers: H })).json());
  const killed = []; const realKill = lab.host.kill.bind(lab.host);
  lab.host.kill = async (sid) => { killed.push(sid); await realKill(sid); try { fs.unlinkSync(path.join(lab.registry, `${process.pid}.json`)); } catch { /* none */ } };
  lab.host.managed.add(SID); lab.setReg(SID, 'idle'); await vault.refresh({ force: true });
  const promptA = '手动关窗时正在跑的第一轮', promptB = '手动关窗时还在排队的第二轮';
  let r = await fetch(`${url}/messages`, { method: 'POST', headers, body: JSON.stringify({ message: promptA }) });
  const first = await r.json(); assert.equal(r.status, 202);
  await waitUntil(() => lab.sends.length === 1 && lab.outbox.jobs.at(-1).state === 'running');
  const firstId = lab.outbox.jobs.at(-1).id;
  r = await fetch(`${url}/messages`, { method: 'POST', headers, body: JSON.stringify({ message: promptB }) });
  const second = await r.json(); assert.equal(r.status, 202);
  assert.equal(second.outbox.id, firstId, 'first turn is still the moving job'); assert.equal(second.outbox.pending, 1);
  const secondId = second.outbox.enqueuedId;
  assert.equal(lab.sends.length, 1);

  // Ordinary API calls and malformed force values keep the guard. Only an explicit JSON boolean true is consent.
  for (const body of ['{}', JSON.stringify({ force: 'yes' }), JSON.stringify({ force: 1 })]) {
    r = await close(body); assert.equal(r.status, 409, body); assert.deepEqual(await r.json(), { error: 'window_busy' });
  }
  assert.deepEqual(killed, [], 'no window was touched without explicit consent'); assert.equal(lab.host.isManaged(SID), true);

  r = await close(JSON.stringify({ force: true })); const body = await r.json();
  assert.equal(r.status, 200, JSON.stringify(body)); assert.equal(body.ok, true); assert.equal(body.closed, true); assert.equal(body.id, SID);
  assert.deepEqual(body.released, [
    { id: firstId, text: promptA, outcome: 'interrupted' },
    { id: secondId, text: promptB, outcome: 'recalled' },
  ], 'the running turn and every not-yet-delivered follow-up are handed back to the owner, in order');
  assert.equal(body.outbox.id, firstId); assert.equal(body.outbox.state, 'error'); assert.equal(body.outbox.error, 'terminated'); assert.equal(body.outbox.pending, 0);
  assert.deepEqual(killed, [SID]); assert.equal(lab.host.isManaged(SID), false);
  assert.deepEqual(lab.outbox.queueFor(`mac:${SID}`), []);
  await new Promise(x => setTimeout(x, 120));
  assert.equal(lab.sends.length, 1, 'forced close neither resends nor delivers the parked follow-up');
  assert.equal(lab.opened.length, 0, 'no closed window was automatically reopened by queued work');
  const hist = await detailOf();
  assert.equal(hist.live, false); assert.equal(hist.status, 'closed');
  assert.equal(hist.outbox.id, firstId); assert.equal(hist.outbox.state, 'error'); assert.equal(hist.outbox.error, 'terminated');
  assert.ok(fs.readFileSync(lab.rawFile, 'utf8').includes('帮我看下这个文件'), 'closing force does not erase the transcript');
});

test('HTTP send: a message for a free window goes out at once while phone-started turns are still running in two other windows', async (t) => {
  const { base, lab, vault } = await writableBoot(t);
  const { cookie } = await login(base); const H = { cookie };
  const headers = { ...H, 'content-type': 'application/json', 'x-claude-desk': 'send' };
  const others = [crypto.randomUUID(), crypto.randomUUID()];
  // Three live managed windows at once. The shared lab helper keeps one registry file for its process, so this
  // test registers each window under its own file, the way three separate Claude Code processes would.
  fs.mkdirSync(lab.registry, { recursive: true });
  try { fs.unlinkSync(path.join(lab.registry, `${process.pid}.json`)); } catch { /* none */ }
  const setLive = (sid, status) => fs.writeFileSync(path.join(lab.registry, `${sid}.json`), JSON.stringify({ pid: process.pid, sessionId: sid, cwd: lab.dir, status, startedAt: Date.now(), kind: 'interactive', entrypoint: 'cli' }));
  const fileOf = (sid) => path.join(path.dirname(lab.rawFile), `${sid}.jsonl`);
  const finish = (sid, text) => {
    lab.append([{ type: 'assistant', uuid: `free-a${sid}`, timestamp: new Date().toISOString(), cwd: lab.dir, entrypoint: 'cli', sessionId: sid, message: { id: `free-m${sid}`, role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text }] } }], fileOf(sid));
    setLive(sid, 'idle');
  };
  for (const sid of [...others, SID]) { lab.host.managed.add(sid); lab.emitUser('窗口里已经在进行的一轮', sid); setLive(sid, 'idle'); }
  lab.host.sendText = async (sid, text) => { lab.sends.push({ sid, text }); setLive(sid, 'busy'); };
  await vault.refresh({ force: true });
  const post = async (sid, message) => { const r = await fetch(`${base}/api/conversation/mac/${sid}/messages`, { method: 'POST', headers, body: JSON.stringify({ message }) }); return { status: r.status, body: await r.json() }; };
  const detailOf = async (sid) => (await (await fetch(`${base}/api/conversation/mac/${sid}`, { headers: H })).json());

  for (const sid of others) assert.equal((await post(sid, '另一个窗口里的长任务')).status, 202);
  await waitUntil(() => lab.sends.length === 2);
  // Two windows are inside turns that have not ended. The third window is free, so its message must not queue behind them.
  assert.equal((await post(SID, '发给空闲窗口的指令')).status, 202);
  await waitUntil(() => lab.sends.length === 3);
  assert.deepEqual(lab.sends.map(x => x.sid), [...others, SID]);
  const seen = [await detailOf(others[0]), await detailOf(others[1]), await detailOf(SID)];
  assert.deepEqual(seen.map(x => x.outbox.state), ['running', 'running', 'running']);
  assert.deepEqual(seen.map(x => x.status), ['busy', 'busy', 'busy']);
  assert.ok(!JSON.stringify(seen.map(x => x.outbox)).includes('指令'), 'status snapshots never carry the message text');
  for (const sid of [...others, SID]) finish(sid, '这一轮已完成');
  await waitUntil(() => lab.outbox.jobs.every(j => j.state === 'done'));
  assert.deepEqual([await detailOf(others[0]), await detailOf(others[1]), await detailOf(SID)].map(x => x.outbox.state), ['done', 'done', 'done']);
  assert.equal(lab.outbox._writing, 0, 'no write slot is left held');
});

test('HTTP pause/recall/resume: authenticated phone requests withdraw queued text, interrupt the running Mac turn, restore the text and release parked messages', async (t) => {
  const { base, lab } = await writableBoot(t);
  const { cookie } = await login(base);
  const headers = { cookie, 'content-type': 'application/json', 'x-claude-desk': 'send' };
  const interrupted = [];
  // Pretend this fixture window is a managed Claude Code tmux window owned by the outbox's host.
  lab.host.managed.add(SID); lab.setReg(SID, 'idle');
  lab.host.interruptManaged = async (sid) => { interrupted.push(sid); };
  const url = `${base}/api/conversation/mac/${SID}`;
  const post = (action, body = {}) => fetch(`${url}/${action}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const get = async () => (await fetch(url, { headers: { cookie } })).json();

  const first = await get();
  assert.equal(first.live, true); assert.equal(first.write.enabled, true);
  assert.equal(first.control.interrupt.available, true); assert.equal(first.control.interrupt.reason, null);
  assert.equal(first.outbox, null);
  // Same authentication and anti-CSRF gates as every other write route.
  let r = await fetch(`${url}/interrupt`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{}' }); assert.equal(r.status, 403); assert.equal((await r.json()).error, 'send_header_required');
  r = await fetch(`${url}/interrupt`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-claude-desk': 'send' }, body: '{}' }); assert.equal(r.status, 401);
  r = await fetch(`${url}/interrupt`, { method: 'POST', headers: { cookie, 'content-type': 'text/plain', 'x-claude-desk': 'send' }, body: '{}' }); assert.equal(r.status, 415);
  r = await post('interrupt'); assert.equal(r.status, 409); assert.equal((await r.json()).error, 'not_running');
  r = await post('recall'); assert.equal(r.status, 404); assert.equal((await r.json()).error, 'nothing_to_recall');
  assert.equal(interrupted.length, 0);

  r = await fetch(`${url}/messages`, { method: 'POST', headers, body: JSON.stringify({ message: '第一轮：请执行一个很长的任务' }) });
  let body = await r.json(); assert.equal(r.status, 202); assert.equal(body.outbox.state, 'queued');
  const firstId = body.outbox.id;
  await waitUntil(() => lab.sends.length === 1 && lab.outbox.stateFor(`mac:${SID}`).state === 'running');
  lab.emitUser('第一轮：请执行一个很长的任务');
  // A turn already handed to the window cannot be recalled: the honest answer is 409; pause is the tool for it.
  r = await post('recall'); assert.equal(r.status, 409); assert.deepEqual(await r.json(), { error: 'already_delivered' });
  r = await fetch(`${url}/messages`, { method: 'POST', headers, body: JSON.stringify({ message: '第二条：暂停后先别自动发' }) }); let second = await r.json(); assert.equal(second.outbox.pending, 1);
  r = await fetch(`${url}/messages`, { method: 'POST', headers, body: JSON.stringify({ message: '第三条：还不想发，撤回' }) }); let third = await r.json(); assert.equal(third.outbox.pending, 2);
  // Recall newest undelivered message: its text comes back for editing, never as part of a job snapshot.
  r = await post('recall'); assert.equal(r.status, 200); let recalled = await r.json();
  assert.equal(recalled.ok, true); assert.equal(recalled.recalled.text, '第三条：还不想发，撤回'); assert.match(recalled.recalled.id, /^[0-9a-f-]{36}$/);
  assert.equal(recalled.outbox.state, 'running'); assert.equal(recalled.outbox.pending, 1); assert.ok(!JSON.stringify(recalled.outbox).includes('第三条'));
  const listed = await get(); assert.ok(!JSON.stringify(listed.outbox).includes('第三条')); assert.equal(listed.outbox.pending, 1);
  // Pause: window receives the interrupt, running job becomes paused, paused text is returned, queued message is held.
  r = await post('interrupt'); assert.equal(r.status, 200); let paused = await r.json();
  assert.deepEqual(interrupted, [SID]); assert.equal(paused.ok, true);
  assert.equal(paused.outbox.state, 'paused'); assert.equal(paused.outbox.pending, 1); assert.equal(paused.outbox.held, true); assert.equal(paused.outbox.error, null);
  assert.deepEqual(paused.paused, { id: firstId, text: '第一轮：请执行一个很长的任务' });
  lab.setReg(SID, 'idle'); await new Promise(r => setTimeout(r, 90));
  assert.equal(lab.sends.length, 1, 'held message does not go out after the paused turn returns to idle');
  const afterPause = await get(); assert.equal(afterPause.outbox.state, 'paused'); assert.equal(afterPause.outbox.pending, 1); assert.equal(afterPause.control.interrupt.available, true);
  // Resume: only the held message is released; the withdrawn one stays gone.
  r = await post('resume'); assert.equal(r.status, 200); assert.equal((await r.json()).ok, true);
  await waitUntil(() => lab.sends.length === 2); assert.deepEqual(lab.sends[1], { sid: SID, text: '第二条：暂停后先别自动发' });
  lab.emitUser('第二条：暂停后先别自动发'); lab.finish('第二轮完成');
  let done = null; for (let i = 0; i < 120; i++) { await new Promise(x => setTimeout(x, 15)); done = await get(); if (done.outbox?.state === 'done' || done.outbox?.state === 'error') break; }
  assert.equal(done.outbox.state, 'done', JSON.stringify(done.outbox)); assert.equal(lab.sends.length, 2);
  // The paused text can be sent again after editing, using the ordinary send route.
  r = await fetch(`${url}/messages`, { method: 'POST', headers, body: JSON.stringify({ message: paused.paused.text + '（改短一点）' }) }); body = await r.json(); assert.equal(r.status, 202);
  await waitUntil(() => lab.sends.length === 3); assert.equal(lab.sends[2].text, '第一轮：请执行一个很长的任务（改短一点）'); lab.emitUser(lab.sends[2].text); lab.finish('改短后的第二轮完成');
  for (let i = 0; i < 120; i++) { await new Promise(x => setTimeout(x, 15)); done = await get(); if (done.outbox?.state === 'done') break; } assert.equal(done.outbox.state, 'done');
});

test('HTTP Windows pause: only Claude Code windows advertise interrupt and the Escape key goes through the bridge route with server-held cookie', async (t) => {
  const calls = []; const baseFetch = mockRemote(calls); const keyPosts = [];
  const fetchImpl = async (url, opts) => {
    if (String(url).endsWith('/api/cc/sessions/win-cc-1/keys')) { keyPosts.push({ url: String(url), method: opts.method, cookie: opts.headers.Cookie, body: JSON.parse(opts.body) }); return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }); }
    return baseFetch(url, opts);
  };
  const remote = new RemoteWindows({ baseUrl: 'https://windows.invalid', cookie: `cw_token=${REMOTE_SECRET}`, fetchImpl, ttl: { live: 60000, closed: 60000, web: 60000 } });
  const { base } = await boot(t, { remote });
  const { cookie } = await login(base);
  const H = { cookie }; const headers = { cookie, 'content-type': 'application/json', 'x-claude-desk': 'send' };
  // make sure a runner with Windows support is present for these routes (boot without makeOutbox uses the default remote-backed outbox only when runner undefined)
  let d = await (await fetch(`${base}/api/conversation/win/cc/win-cc-1`, { headers: H })).json();
  assert.equal(d.control.interrupt.available, true); assert.equal(d.control.interrupt.reason, null);
  let r = await fetch(`${base}/api/conversation/win/ds/win-ds-1/interrupt`, { method: 'POST', headers, body: '{}' }); assert.equal(r.status, 501); assert.equal((await r.json()).error, 'interrupt_unsupported');
  r = await fetch(`${base}/api/conversation/win/cc/win-cc-1/interrupt`, { method: 'POST', headers, body: '{}' }); let body = await r.json(); assert.equal(r.status, 200, JSON.stringify(body));
  assert.equal(body.ok, true); assert.equal(body.outbox, null); assert.equal(body.paused, null);
  assert.deepEqual(keyPosts.map(x => ({ url: x.url, method: x.method, body: x.body })), [{ url: 'https://windows.invalid/api/cc/sessions/win-cc-1/keys', method: 'POST', body: { keys: ['escape'] } }]);
  assert.ok(keyPosts[0].cookie.includes(REMOTE_SECRET), 'the Windows cookie stays server-side and is attached only by the service');
  r = await fetch(`${base}/api/conversation/win/cc/win-cc-1/recall`, { method: 'POST', headers, body: '{}' }); assert.equal(r.status, 404);
  r = await fetch(`${base}/api/conversation/win/cc/win-cc-1/resume`, { method: 'POST', headers, body: '{}' }); assert.equal(r.status, 200); body = await r.json(); assert.equal(body.ok, true); assert.equal(body.outbox, null);
});
