import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { MacOutbox, OutboxError, MAX_PROMPT_CHARS, MAX_PENDING_PER_SESSION, normalizePrompt } from '../src/runner.mjs';
import { cleanChildEnv } from '../src/env.mjs';
import { RemoteWindows } from '../src/remote.mjs';
import { TerminalHost, WindowHostError, discoverWorkspaces } from '../src/window-host.mjs';

const sleep = (ms = 12) => new Promise(r => setTimeout(r, ms));
async function waitUntil(fn, ms = 2500) { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('timed out waiting for condition'); await sleep(6); } }
async function rejectsCode(fn, code, status) { await assert.rejects(async () => fn(), e => { assert.ok(e instanceof OutboxError, String(e)); assert.equal(e.code, code); if (status) assert.equal(e.status, status); return true; }); }

function makeVault(seeds) {
  const convs = new Map(); let seq = 0;
  for (const c of seeds) convs.set(c.id, { title: c.id, messages: [{ role: 'user', content: 'seed question' }, { role: 'assistant', content: 'seed answer' }], version: 'v0', live: false, status: 'closed', pid: null, automated: false, cwd: '/tmp', ...c });
  const bump = (c) => { c.version = `v${++seq}-${c.messages.length}`; };
  return {
    convs,
    getConversation(id) { const c = convs.get(id); return c ? { ...c, messages: c.messages.map(m => ({ ...m })) } : null; },
    async refresh() {},
    register(c) { const x = { title: c.id, messages: [], version: 'v-new', live: true, status: 'idle', pid: null, automated: false, cwd: '/tmp', ...c }; convs.set(c.id, x); bump(x); return x; },
    setBusy(id) { const c = convs.get(id); c.status = 'busy'; bump(c); },
    setIdle(id, reply) { const c = convs.get(id); if (reply != null) c.messages.push({ role: 'assistant', content: reply }); c.status = 'idle'; bump(c); },
    injectText(id, text) { const c = convs.get(id); c.messages.push({ role: 'user', content: text }); c.status = 'busy'; bump(c); },
    close(id) { const c = convs.get(id); c.live = false; c.status = 'closed'; c.pid = null; bump(c); },
  };
}
function makeHost(vault, { allow = () => true } = {}) {
  const host = { managed: new Set(), sends: [], opened: [], killed: [], canOpen: allow, isManaged: (sid) => host.managed.has(sid), async refresh() {}, workspaceList: () => [{ path: '/tmp', name: 'tmp' }], paneFor: (sid) => host.managed.has(sid) ? { sid, pid: vault.convs.get(sid)?.pid } : null };
  host.openWindow = async ({ cwd, resumeSid, show } = {}) => {
    const sid = resumeSid || `new-${host.opened.length + 1}-${crypto.randomUUID()}`;
    host.opened.push({ cwd, resumeSid, sid, show });
    const old = vault.convs.get(sid);
    if (old) { old.live = true; old.status = 'idle'; old.pid = 7000 + host.opened.length; } else vault.register({ id: sid, cwd, live: true, status: 'idle', pid: 7000 + host.opened.length });
    host.managed.add(sid); return { id: sid, cwd, shown: true };
  };
  host.sendText = async (sid, text) => { if (host.failNext) { const c = host.failNext; host.failNext = null; throw new WindowHostError(502, c); } host.sends.push({ sid, text }); if (host.markBusy !== false) vault.injectText(sid, text); };
  host.kill = async (sid) => { host.killed.push(sid); host.managed.delete(sid); };
  return host;
}
function setup(opts = {}) {
  const vault = makeVault(opts.seeds || [{ id: 's1' }]); const host = opts.host || makeHost(vault, opts); const remote = opts.remote || null;
  const runner = new MacOutbox({ vault, host, remote, readyPollMs: 7, winPollMs: 7, timeoutMs: 4000, noChangeTimeoutMs: 70, windowStartTimeoutMs: 120, keepFinishedMs: 60000, maxConcurrent: opts.maxConcurrent || 2 });
  return { vault, host, remote, runner };
}

test('managed Mac window: a closed conversation is reopened under the same id and text is pasted into that one interactive process', async (t) => {
  const { runner, host, vault } = setup(); t.after(() => runner.shutdown());
  const prompt = '  第一行：检查窗口 ✅\r\n第二行 $(echo not-a-shell) `tick` "quoted"\n\n  ';
  const snap = runner.submit('s1', prompt);
  assert.equal(snap.state, 'queued'); assert.equal(snap.pending, 1); assert.equal(snap.startedAt, null); assert.match(snap.id, /^[0-9a-f-]{36}$/);
  assert.ok(!JSON.stringify(snap).includes('检查窗口'));
  await waitUntil(() => host.opened.length === 1 && host.sends.length === 1);
  assert.deepEqual(host.opened[0], { cwd: '/tmp', resumeSid: 's1', sid: 's1', show: true });
  assert.equal(host.sends[0].sid, 's1'); assert.equal(host.sends[0].text, '第一行：检查窗口 ✅\n第二行 $(echo not-a-shell) `tick` "quoted"');
  assert.equal(runner.stateFor('mac:s1').state, 'running'); assert.equal(runner.stateFor('mac:s1').pending, 0);
  vault.setIdle('s1', '窗口已回复');
  await waitUntil(() => runner.jobs[0].state === 'done');
  assert.equal(runner.jobs[0].error, null);
  assert.equal(vault.getConversation('s1').messages.at(-1).content, '窗口已回复');
  assert.deepEqual(Object.keys(runner.stateFor('mac:s1')).sort(), ['createdAt', 'error', 'id', 'pending', 'startedAt', 'state']);
  assert.ok(!JSON.stringify(runner.stateFor('mac:s1')).includes('窗口已回复'));
  assert.equal(host.opened.length, 1, 'never opens a second writer');
});

test('Mac eligibility and input validation: automated/unmanaged/unknown sessions are refused; control characters and oversize input rejected', async (t) => {
  const denied = fs.mkdtempSync(path.join(os.tmpdir(), 'cad-denied-')); t.after(() => fs.rmSync(denied, { recursive: true, force: true }));
  const vault = makeVault([{ id: 's1' }, { id: 'auto', automated: true }, { id: 'old', live: true, status: 'idle', cwd: denied }]); const host = makeHost(vault, { allow: c => c !== denied }); host.managed.add('s1'); // s1 is a managed idle window
  const runner = new MacOutbox({ vault, host, readyPollMs: 7, timeoutMs: 50 }); t.after(() => runner.shutdown());
  await rejectsCode(() => runner.submit('nope', 'x'), 'not_found', 404);
  await rejectsCode(() => runner.submit('auto', 'x'), 'read_only_session', 403);
  await rejectsCode(() => runner.submit('old', 'x'), 'unmanaged_window', 403);
  for (const bad of [null, 42, ['x'], {}]) await rejectsCode(() => runner.submit('s1', bad), 'invalid_message', 400);
  for (const blank of ['', '  \n\t ']) await rejectsCode(() => runner.submit('s1', blank), 'empty_message', 400);
  await rejectsCode(() => runner.submit('s1', 'x'.repeat(MAX_PROMPT_CHARS + 1)), 'message_too_long', 413);
  await rejectsCode(() => runner.submit('s1', 'ok\u001b[31mred'), 'invalid_characters', 400);
  await rejectsCode(() => runner.submit('s1', 'ok\u0000'), 'invalid_characters', 400);
  assert.equal(Array.from(normalizePrompt('😀'.repeat(MAX_PROMPT_CHARS))).length, MAX_PROMPT_CHARS, 'limit counts code points, not UTF-16 units');
  assert.equal(normalizePrompt(' a\t b\r\nc '), 'a\t b\nc');
  assert.equal(host.opened.length + host.sends.length, 0);
  // Closed history in a non-trusted directory is not auto-opened.
  vault.convs.set('closed-old', { id: 'closed-old', cwd: denied, live: false, status: 'closed', automated: false, messages: [], version: 'v0' });
  await rejectsCode(() => runner.submit('closed-old', 'x'), 'cwd_not_allowed', 403);
  // Queue cap counts queued jobs while the managed window is busy.
  Object.assign(vault.convs.get('s1'), { live: true, status: 'busy', pid: 19 });
  for (let i = 0; i < MAX_PENDING_PER_SESSION; i++) runner.submit('s1', `queued ${i}`);
  await rejectsCode(() => runner.submit('s1', 'one too many'), 'queue_full', 429);
});

test('busy managed window is left alone, per-conversation FIFO holds, and a free window is never held up by turns elsewhere', async (t) => {
  const { runner, host, vault } = setup({ seeds: [{ id: 's1', live: true, status: 'busy', pid: 11 }, { id: 's2', live: true, status: 'idle', pid: 12 }, { id: 's3', live: true, status: 'idle', pid: 13 }], maxConcurrent: 2 });
  for (const id of ['s1', 's2', 's3']) host.managed.add(id);
  t.after(() => runner.shutdown());
  const a = runner.submit('s1', '第一条'); assert.equal(a.state, 'queued'); await waitUntil(() => runner.stateFor('mac:s1').state === 'waiting'); await sleep(35); assert.equal(host.sends.length, 0, 'busy original window is not interrupted');
  const b = runner.submit('s1', '第二条'); assert.equal(b.pending, 2); await waitUntil(() => runner.stateFor('mac:s1').state === 'waiting');
  vault.setIdle('s1', 'r1'); await waitUntil(() => host.sends.length === 1);
  assert.equal(host.sends[0].text, '第一条'); assert.equal(runner.jobs[0].state, 'running'); assert.equal(runner.jobs[1].state, 'queued');
  await sleep(35); assert.equal(host.sends.length, 1, 'the second message waits for the first turn to finish');
  vault.setIdle('s1', 'r1-final'); await waitUntil(() => runner.jobs[0].state === 'done' && host.sends.length === 2);
  assert.equal(host.sends[1].text, '第二条'); assert.equal(runner.jobs[1].state, 'running');
  vault.setIdle('s1', 'r2'); await waitUntil(() => runner.jobs[1].state === 'done');
  // The turns in s2 and s3 are still running; neither holds up s4, whose window is free. The global limit covers
  // only the moment a window is written to, never the time spent waiting for a reply.
  vault.convs.set('s4', { id: 's4', title: 's4', cwd: '/tmp', messages: [], version: 'v0', live: true, status: 'idle', pid: 14, automated: false }); host.managed.add('s4');
  runner.submit('s2', 'B'); runner.submit('s3', 'C'); runner.submit('s4', 'D');
  await waitUntil(() => host.sends.length === 5); await sleep(25);
  assert.deepEqual(host.sends.slice(2).map(x => x.text), ['B', 'C', 'D']);
  assert.deepEqual(['B', 'C', 'D'].map(text => runner.jobs.find(j => j.text === text).state), ['running', 'running', 'running']);
  vault.setIdle('s2', 'rb'); vault.setIdle('s3', 'rc'); vault.setIdle('s4', 'rd');
  await waitUntil(() => runner.jobs.filter(j => j.state === 'running').length === 0);
});

test('an idle window never waits behind turns still running in other windows, and every followed turn shares one scan per tick', async (t) => {
  const ids = ['long-a', 'long-b', 'long-c', 'free'];
  const vault = makeVault(ids.map((id, i) => ({ id, live: true, status: 'idle', pid: 30 + i }))); const host = makeHost(vault);
  for (const id of ids) host.managed.add(id);
  const runner = new MacOutbox({ vault, host, readyPollMs: 40, winPollMs: 40, timeoutMs: 4000, noChangeTimeoutMs: 600, windowStartTimeoutMs: 120, keepFinishedMs: 60000, maxConcurrent: 2 });
  t.after(() => runner.shutdown());
  let scans = 0; const refresh = vault.refresh.bind(vault); vault.refresh = async (o) => { scans++; return refresh(o); };
  for (const id of ids.slice(0, 3)) runner.submit(id, `${id} 的长任务`);
  runner.submit('long-a', '同一窗口里排在后面的跟进');
  await waitUntil(() => host.sends.length === 3);
  assert.deepEqual(host.sends.map(x => x.sid), ids.slice(0, 3));
  assert.equal(runner.stateFor('mac:long-a').state, 'running'); assert.equal(runner.stateFor('mac:long-a').pending, 1, 'a follow-up for the same busy window still waits its turn');
  // Three windows are inside long turns. A message for the fourth, free window goes out now instead of waiting
  // for one of them to finish (which used to take as long as the longest turn, up to half an hour).
  runner.submit('free', '发给空闲窗口的指令');
  await waitUntil(() => host.sends.length === 4);
  assert.equal(host.sends[3].sid, 'free'); assert.equal(host.sends[3].text, '发给空闲窗口的指令');
  assert.equal(runner.stateFor('mac:free').state, 'running');
  // Following four turns reads the registry and transcripts once per tick, not once per turn.
  const before = scans; await sleep(520); const used = scans - before;
  assert.ok(used >= 7 && used <= 22, `one scan per tick for four followed turns, saw ${used}`);
  for (const id of ids.slice(0, 3)) vault.setIdle(id, `${id} 已完成`);
  await waitUntil(() => host.sends.length === 5);
  assert.equal(host.sends[4].sid, 'long-a'); assert.equal(host.sends[4].text, '同一窗口里排在后面的跟进', 'the follow-up leaves as soon as its own window is free');
  vault.setIdle('free', '空闲窗口已回复'); vault.setIdle('long-a', '跟进已完成');
  await waitUntil(() => runner.jobs.every(j => j.state === 'done'));
  assert.deepEqual(ids.map(id => runner.stateFor(`mac:${id}`).state), ['done', 'done', 'done', 'done']);
  assert.equal(runner._writing, 0, 'no write slot is left held'); assert.equal(runner._tracked.size, 0, 'nothing is still followed once every turn ended');
});

test('the write limit itself still holds: a third window waits only until one of two writes in progress has landed', async (t) => {
  const ids = ['w1', 'w2', 'w3'];
  const { runner, host, vault } = setup({ seeds: ids.map((id, i) => ({ id, live: true, status: 'idle', pid: 40 + i })) });
  for (const id of ids) host.managed.add(id);
  t.after(() => runner.shutdown());
  const gates = []; const write = host.sendText.bind(host);
  host.sendText = async (sid, text) => { await new Promise(r => { gates.push(r); }); await write(sid, text); };
  for (const id of ids) runner.submit(id, `${id} 的指令`);
  await waitUntil(() => gates.length === 2); await sleep(30);
  assert.equal(gates.length, 2, 'only two windows are written to at the same time');
  assert.equal(runner.stateFor('mac:w3').state, 'queued'); assert.equal(runner.queueFor('mac:w3')[0].canRecall, true, 'the waiting message stays withdrawable');
  gates[0](); // the first write has landed: its slot is free again although that window's turn has only just begun
  await waitUntil(() => gates.length === 3);
  assert.equal(runner.jobs.find(j => j.key === 'mac:w1').state, 'running', 'the first window is still inside its turn');
  gates[1](); gates[2]();
  await waitUntil(() => host.sends.length === 3);
  assert.deepEqual(host.sends.map(x => x.sid), ids);
  for (const id of ids) vault.setIdle(id, `${id} 完成`);
  await waitUntil(() => runner.jobs.every(j => j.state === 'done'));
  assert.equal(runner._writing, 0, 'no write slot is left held');
});

test('Windows: turns still running in two windows never hold up a message for a third window that is free', async (t) => {
  const remote = new FakeWindows(['w1', 'w2', 'w3'].map(sid => ({ kind: 'cc', sid, live: true, status: 'idle' })));
  const vault = makeVault([]); const runner = new MacOutbox({ vault, host: null, remote, readyPollMs: 7, winPollMs: 7, timeoutMs: 4000, noChangeTimeoutMs: 80, maxConcurrent: 2 }); t.after(() => runner.shutdown());
  runner.submitWindows('cc', 'w1', '第一个窗口'); runner.submitWindows('cc', 'w2', '第二个窗口');
  await waitUntil(() => remote.sent.length === 2);
  runner.submitWindows('cc', 'w3', '发给空闲的第三个窗口');
  await waitUntil(() => remote.sent.length === 3);
  assert.deepEqual(remote.sent.map(x => [x.sid, x.text]), [['w1', '第一个窗口'], ['w2', '第二个窗口'], ['w3', '发给空闲的第三个窗口']]);
  assert.deepEqual(['w1', 'w2', 'w3'].map(s => runner.stateFor(`win:cc:${s}`).state), ['running', 'running', 'running']);
  for (const s of ['w1', 'w2', 'w3']) remote.reply('cc', s, '好了');
  await waitUntil(() => runner.jobs.every(j => j.state === 'done'));
  assert.equal(runner._writing, 0, 'no write slot is left held');
});

test('window failures are stable codes; a timed-out turn leaves the user window alive', async (t) => {
  const { runner, host, vault } = setup(); t.after(() => runner.shutdown());
  host.failNext = 'window_write_failed'; runner.submit('s1', '不可投递的私密正文');
  await waitUntil(() => runner.jobs[0].state === 'error');
  assert.equal(runner.jobs[0].error, 'window_write_failed'); assert.ok(!JSON.stringify(runner.stateFor('mac:s1')).includes('不可投递的私密正文'));
  // Paste did not produce a transcript change.
  vault.setIdle('s1'); host.markBusy = false; runner.submit('s1', '没有回音的正文');
  await waitUntil(() => runner.jobs[1].state === 'error', 2500); assert.equal(runner.jobs[1].error, 'no_result');
  // Timeout is a job error only: the window and its in-flight turn are not killed.
  host.markBusy = true; const r2 = new MacOutbox({ vault, host, readyPollMs: 7, timeoutMs: 55, noChangeTimeoutMs: 5000 }); t.after(() => r2.shutdown());
  r2.submit('s1', '慢慢来'); await waitUntil(() => host.sends.at(-1).text === '慢慢来'); await waitUntil(() => r2.jobs[0].state === 'error');
  assert.equal(r2.jobs[0].error, 'timeout'); assert.ok(host.managed.has('s1')); assert.equal(host.killed.length, 0); assert.equal(vault.getConversation('s1').status, 'busy');
  assert.equal(r2.stateFor('mac:s1').state, 'error'); assert.equal(r2.stateFor('mac:s1').pending, 0);
});

test('creating a new Mac window returns the registered session id and cwd', async (t) => {
  const { runner, host } = setup(); t.after(() => runner.shutdown());
  const win = await runner.openWindow('/tmp');
  assert.equal(win.cwd, '/tmp'); assert.equal(win.terminalOpened, true); assert.match(win.id, /^new-1-/); assert.ok(runner.isManaged(win.id));
  assert.equal(runner.workspaces()[0].path, '/tmp');
  host.openWindow = async () => { throw new WindowHostError(403, 'cwd_not_allowed'); };
  await rejectsCode(() => runner.openWindow('/etc'), 'cwd_not_allowed', 403);
});

test('a brand-new interactive window is usable before Claude writes any transcript: registry-only readiness, listed, accepts first prompt, then follows the transcript', async (t) => {
  const vault = makeVault([]); const registry = new Map(); vault.getRegistry = id => registry.get(id) || null;
  let nextPid = 8100; const sends = [];
  const host = {
    panes: new Map(), async refresh() {}, isManaged: sid => host.panes.has(sid), canOpen: () => true,
    workspaceList: () => [{ path: '/tmp', name: 'tmp' }], paneFor: sid => host.panes.get(sid) || null,
    async openWindow({ cwd, show }) {
      const sid = crypto.randomUUID(), pid = nextPid++;
      host.panes.set(sid, { sid, pid }); registry.set(sid, { pid, cwd, status: 'idle', startedAt: Date.now(), name: null });
      return { id: sid, cwd, shown: show };
    },
    async sendText(sid, text) { sends.push({ sid, text }); registry.get(sid).status = 'busy'; },
    async kill(sid) { host.panes.delete(sid); registry.delete(sid); },
  };
  const runner = new MacOutbox({ vault, host, readyPollMs: 6, timeoutMs: 3000, noChangeTimeoutMs: 5000, windowStartTimeoutMs: 90 }); t.after(() => runner.shutdown());
  const win = await runner.openWindow('/tmp');
  assert.equal(win.cwd, '/tmp'); assert.equal(win.terminalOpened, true); assert.equal(win.pid, 8100);
  assert.equal(vault.getConversation(win.id), null, 'no transcript exists yet');
  assert.deepEqual(runner.pendingWindows().map(c => [c.id, c.pid, c.live, c.version]), [[win.id, 8100, true, null]]);
  const ghost = runner.windowConversation(win.id); assert.match(ghost.title, /^tmp · 新窗口 \d\d:\d\d$/); assert.deepEqual(ghost.messages, []);
  // A same-id registry entry belonging to a different pid is never treated as this window.
  registry.get(win.id).pid = 1; assert.equal(runner.windowConversation(win.id), null); registry.get(win.id).pid = 8100;

  const snap = runner.submit(win.id, '  第一条指令：只回一个字  '); assert.equal(snap.state, 'queued');
  await waitUntil(() => sends.length === 1); assert.deepEqual(sends[0], { sid: win.id, text: '第一条指令：只回一个字' });
  assert.equal(runner.stateFor(`mac:${win.id}`).state, 'running');
  await sleep(25); assert.equal(runner.jobs[0].state, 'running', 'still working before a transcript exists');
  // First turn appears on disk: now the real transcript becomes the baseline for completion.
  vault.register({ id: win.id, pid: 8100, cwd: '/tmp', live: true, status: 'busy' });
  vault.setIdle(win.id, '好');
  await waitUntil(() => runner.jobs[0].state === 'done');
  assert.equal(vault.getConversation(win.id).messages.at(-1).content, '好'); assert.deepEqual(runner.pendingWindows(), []);
  assert.ok(!JSON.stringify(runner.stateFor(`mac:${win.id}`)).includes('第一条指令'));

  // If an empty window dies before accepting anything, the waiter notices instead of hanging.
  host.sendText = async () => {}; const second = await runner.openWindow('/tmp'); runner.submit(second.id, '不会送达');
  await waitUntil(() => runner.jobs[1]?.state === 'running'); host.panes.delete(second.id); registry.delete(second.id);
  await waitUntil(() => runner.jobs[1].state === 'error'); assert.equal(runner.jobs[1].error, 'terminated');
  // A pane that never registers is closed and reported as a start timeout.
  host.openWindow = async ({ cwd, show }) => { const sid = crypto.randomUUID(); host.panes.set(sid, { sid, pid: 8999 }); return { id: sid, cwd, shown: show }; };
  await rejectsCode(() => runner.openWindow('/tmp'), 'window_start_timeout', 504);
  assert.deepEqual([...host.panes.keys()], [win.id], 'only the unregistered window is closed; the healthy first window stays');
});

class FakeWindows {
  constructor(rows) { this.rows = rows; this.details = new Map(); this.lists = { cc: [], ds: [], web: [] }; this.sent = []; this.errorOnSend = null;
    for (const r of rows) this.details.set(`win:${r.kind}:${r.sid}`, { conv: { source: 'win', cwd: 'C:\\proj', messages: [], version: 'wv0', live: true, status: 'idle', kind: r.kind, id: r.sid, title: 'Win', stats: null, ...r } }); }
  listMeta() { return [...this.details.values()].map(x => x.conv).filter(c => this.rows.some(r => r.sid === c.id)); }
  _bump(c) { c.version = `wv-${Date.now()}-${c.messages.length}`; }
  async refreshLists() {}
  async getConversation(kind, sid) { const c = this.details.get(`win:${kind}:${sid}`)?.conv; if (!c) throw Object.assign(new Error('remote_http_404'), { code: 'remote_http_404' }); return { ...c, messages: c.messages.map(m => ({ ...m })) }; }
  async sendInput(kind, sid, text) { if (this.errorOnSend) throw Object.assign(new Error(this.errorOnSend), { code: this.errorOnSend }); this.sent.push({ kind, sid, text }); const c = this.details.get(`win:${kind}:${sid}`).conv; c.messages.push({ role: 'user', content: text }); c.status = 'busy'; this._bump(c); return { ok: true }; }
  reply(kind, sid, text) { const c = this.details.get(`win:${kind}:${sid}`).conv; c.messages.push({ role: 'assistant', content: text }); c.live = true; c.status = 'idle'; this._bump(c); }
}
test('Windows live windows: sends through bridge input, waits while busy, follows transcript to done; refuses closed windows', async (t) => {
  const remote = new FakeWindows([{ kind: 'cc', sid: 'w1', live: true, status: 'idle' }, { kind: 'ds', sid: 'd1', live: true, status: 'busy' }, { kind: 'cc', sid: 'closed', live: false, status: 'closed' }]); const vault = makeVault([]); const runner = new MacOutbox({ vault, host: null, remote, readyPollMs: 7, winPollMs: 7, timeoutMs: 4000, noChangeTimeoutMs: 80 }); t.after(() => runner.shutdown());
  await rejectsCode(() => runner.submitWindows('web', 'x', 'hi'), 'bad_kind', 400);
  await rejectsCode(() => runner.submitWindows('cc', 'closed', 'hi'), 'window_closed', 409);
  await rejectsCode(() => runner.submitWindows('cc', 'missing', 'hi'), 'not_found', 404);
  await rejectsCode(() => runner.submitWindows('cc', 'w1', 'bad\u001b'), 'invalid_characters', 400);
  const a = runner.submitWindows('cc', 'w1', '  你好 Windows\r\n第二行  '); assert.equal(a.state, 'queued'); assert.ok(!JSON.stringify(a).includes('Windows'));
  await waitUntil(() => remote.sent.length === 1); assert.deepEqual(remote.sent[0], { kind: 'cc', sid: 'w1', text: '你好 Windows\n第二行' }); assert.equal(runner.stateFor('win:cc:w1').state, 'running');
  remote.reply('cc', 'w1', 'Windows 窗口已回复'); await waitUntil(() => runner.jobs[0].state === 'done');
  assert.equal(remote.details.get('win:cc:w1').conv.messages.at(-1).content, 'Windows 窗口已回复'); assert.ok(!JSON.stringify(runner.stateFor('win:cc:w1')).includes('Windows 窗口'));
  // Busy DeepSeek terminal: queued at the bridge until idle.
  runner.submitWindows('ds', 'd1', '等窗口空闲'); await sleep(30); assert.equal(remote.sent.length, 1); assert.equal(runner.stateFor('win:ds:d1').state, 'waiting');
  remote.details.get('win:ds:d1').conv.status = 'idle'; await waitUntil(() => remote.sent.length === 2); assert.deepEqual(remote.sent[1], { kind: 'ds', sid: 'd1', text: '等窗口空闲' }); remote.reply('ds', 'd1', '好了'); await waitUntil(() => runner.jobs[1].state === 'done');
  // Bridge failure is reported as a code without raw details or prompt.
  remote.errorOnSend = 'remote_unreachable'; runner.submitWindows('cc', 'w1', '私密重试正文'); await waitUntil(() => runner.jobs[2].state === 'error');
  assert.equal(runner.jobs[2].error, 'remote_unreachable'); assert.ok(!JSON.stringify(runner.stateFor('win:cc:w1')).includes('私密重试正文'));
});

test('RemoteWindows.sendInput posts JSON text only to live-window input routes with the server-held cookie and maps errors', async () => {
  const seen = []; let reply = { status: 200, body: { ok: true } };
  const fetchImpl = async (url, opts) => { seen.push({ url, opts }); return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json' } }); };
  const r = new RemoteWindows({ baseUrl: 'https://win.example', cookie: 'cw_token=SECRET', fetchImpl });
  assert.deepEqual(await r.sendInput('cc', 'sid/x', '第一行\n第二行'), { ok: true });
  assert.equal(seen[0].url, 'https://win.example/api/cc/sessions/sid%2Fx/input'); assert.equal(seen[0].opts.method, 'POST'); assert.deepEqual(JSON.parse(seen[0].opts.body), { text: '第一行\n第二行' }); assert.match(seen[0].opts.headers.Cookie, /SECRET/); assert.equal(seen[0].opts.redirect, 'manual');
  await r.sendInput('ds', 'd1', 'x'); assert.match(seen[1].url, /\/api\/ds\/sessions\/d1\/input$/);
  for (const [status, code] of [[404, 'window_closed'], [409, 'window_busy'], [401, 'remote_auth_expired'], [403, 'remote_auth_expired'], [302, 'remote_auth_expired'], [500, 'remote_error']]) { reply = { status, body: { ok: false } }; await assert.rejects(() => r.sendInput('cc', 's', 'x'), e => e.code === code); }
  reply = { status: 200, body: { ok: false, error: 'SECRET_DETAIL' } }; await assert.rejects(() => r.sendInput('cc', 's', 'x'), e => e.code === 'remote_send_rejected' && !e.message.includes('SECRET'));
  const down = new RemoteWindows({ baseUrl: 'https://win.example', cookie: 'x', fetchImpl: async () => { throw Object.assign(new Error('x'), { name: 'TimeoutError' }); } }); await assert.rejects(() => down.sendInput('cc', 's', 'x'), e => e.code === 'remote_timeout');
  await assert.rejects(() => down.sendInput('web', 's', 'x'), e => e.code === 'bad_kind');
  await assert.rejects(() => new RemoteWindows({ baseUrl: 'https://win.example', cookie: '', fetchImpl }).sendInput('cc', 's', 'x'), e => e.code === 'remote_not_configured');
});

test('environment for a fresh terminal strips nested Claude/TMUX markers while keeping user auth and a usable PATH', () => {
  const env = cleanChildEnv({ PATH: '/usr/bin', HOME: '/Users/test', ANTHROPIC_API_KEY: 'kept', ANTHROPIC_AUTH_TOKEN: 'kept-auth', CLAUDE_CONFIG_DIR: '/tmp/config', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/x.sock', CLAUDE_CODE_SESSION_ID: 'parent', CLAUDE_CODE_CHILD_SESSION: 'parent', CLAUDE_CODE_CHILD_NOTES_DIR: '/tmp/notes', CLAUDE_CODE_EXECPATH: '/tmp/claude', CLAUDE_CODE_SESSION_ATTENDED: '1', CLAUDE_PID: '123', CLAUDE_EFFORT: 'high', CLAUDE_CODE_AGENT_LIST_IN_MESSAGES: '1', TMUX: '/tmp/x,1,0', TMUX_PANE: '%0' }, { terminal: true });
  assert.deepEqual(Object.keys(env).sort(), ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CONFIG_DIR', 'HOME', 'LANG', 'PATH', 'TERM']);
  assert.equal(env.ANTHROPIC_API_KEY, 'kept'); assert.equal(env.ANTHROPIC_AUTH_TOKEN, 'kept-auth'); assert.equal(env.CLAUDE_CONFIG_DIR, '/tmp/config'); assert.ok(env.PATH.startsWith('/usr/bin:/opt/homebrew/bin')); assert.ok(!env.PATH.split(':').includes('/usr/bin') === false);
  assert.equal(env.TERM, 'xterm-256color');
});

test('TerminalHost drives a real private tmux pty with literal bracketed-paste input and can list it by session id', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cad-tmux-unit-')); const bin = path.join(dir, 'echo-bin.sh'); const sock = path.join(dir, 'private', 'tmux.sock');
  fs.writeFileSync(bin, '#!/bin/sh\nexec /bin/cat\n', { mode: 0o700 });
  const host = new TerminalHost({ socketPath: sock, binary: bin, workspaces: [{ path: dir, name: 'unit' }], openTerminal: false, pasteSettleMs: 120, commandTimeoutMs: 4000 });
  const sid = crypto.randomUUID(); t.after(async () => { try { await host.kill(sid); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });
  const opened = await host.openWindow({ cwd: dir, resumeSid: sid, show: false });
  assert.equal(opened.id, sid); assert.equal(opened.shown, false); assert.equal(host.paneFor(sid).name, `cad-${sid}`);
  await host.refresh(); assert.equal(host.isManaged(sid), true);
  const token = `window-probe-${crypto.randomUUID()}`; await host.sendText(sid, token);
  let pane = '';
  for (let i = 0; i < 30 && !pane.includes(token); i++) { await sleep(40); pane = await host._run(['capture-pane', '-p', '-t', host.paneFor(sid).paneId]); }
  assert.ok(pane.includes(token), 'text is delivered to the real pty owned by tmux');
  await assert.rejects(() => host.openWindow({ cwd: dir, resumeSid: sid, show: false }), e => e.code === 'window_exists');
  await assert.rejects(() => host.openWindow({ cwd: '/definitely/missing', show: false }), e => e.code === 'cwd_missing');
  fs.mkdirSync(path.join(dir, 'not-allowed')); await assert.rejects(() => host.openWindow({ cwd: path.join(dir, 'not-allowed'), show: false }), e => e.code === 'cwd_not_allowed');
  await host.kill(sid); await host.refresh(); assert.equal(host.isManaged(sid), false); let gone = false; for (let i = 0; i < 30; i++) { try { await host._run(['has-session', '-t', '=' + `cad-${sid}`]); } catch { gone = true; break; } await sleep(30); } assert.equal(gone, true, 'the killed window is gone'); // kill any remaining private daemon left by this test
  try { await host._run(['kill-server']); } catch {}
});

test('Mac original Terminal windows: direct input is addressed to the exact pid/tty, busy waits, and unsupported windows stay read-only', async (t) => {
  const { runner, host, vault } = setup({ seeds: [
    { id: 'ext', live: true, status: 'idle', pid: 4242 },
    { id: 'busy-ext', live: true, status: 'busy', pid: 4343 },
    { id: 'auto', live: true, status: 'idle', pid: 4444, automated: true },
  ] });
  t.after(() => runner.shutdown());
  const direct = new Set([4242, 4343, 4444]);
  host.canDirect = (sid, pid) => direct.has(pid);
  const delivered = []; const originalSend = host.sendText;
  host.sendText = async (sid, text, pid) => { delivered.push({ sid, text, pid }); await originalSend(sid, text); };
  assert.equal(runner.canDirect('ext', 4242), true); assert.equal(runner.canDirect('ext', 9999), false);

  const snap = runner.submit('ext', '  直连原终端\r\n第二行  '); assert.equal(snap.state, 'queued'); assert.ok(!JSON.stringify(snap).includes('直连原终端'));
  await waitUntil(() => delivered.length === 1);
  assert.deepEqual(delivered[0], { sid: 'ext', text: '直连原终端\n第二行', pid: 4242 });
  assert.equal(host.opened.length, 0, 'the existing process is written to in place, never reopened as a second writer');
  assert.equal(runner.jobs[0].state, 'running');
  vault.setIdle('ext', '原终端已回复'); await waitUntil(() => runner.jobs[0].state === 'done');

  runner.submit('busy-ext', '等它空闲'); await sleep(30);
  assert.equal(delivered.length, 1, 'a busy original window is left alone while it works'); assert.equal(runner.stateFor('mac:busy-ext').state, 'waiting');
  vault.setIdle('busy-ext'); await waitUntil(() => delivered.length === 2);
  assert.deepEqual(delivered[1], { sid: 'busy-ext', text: '等它空闲', pid: 4343 });
  vault.setIdle('busy-ext', '处理完了'); await waitUntil(() => runner.jobs[1].state === 'done');

  await rejectsCode(() => runner.submit('auto', '不能发送'), 'read_only_session', 403);
  direct.delete(4242); await rejectsCode(() => runner.submit('ext', '窗口已不受支持'), 'unmanaged_window', 403);
  assert.equal(delivered.length, 2); assert.equal(host.opened.length, 0);
  assert.equal(runner.canDirect('ext', 4242), false, 'a process without a Terminal-hosted tty is not treated as addressable');
});

test('RemoteWindows.launchInfo reads the launcher catalogue with the server-held cookie, sanitizes it, and caches it', async () => {
  const calls = []; const payload = {
    workspaces: [
      { path: '  C:\\Users\\dev  ', name: ' 个人目录 ' }, { path: 'C:\\Users\\dev\\sample-bot\\', name: '' },
      { path: 'c:\\users\\dev', name: 'duplicate' }, { path: 'relative\\dir', name: 'bad' }, { path: '/etc', name: 'unix' },
      { path: 'C:\\bad\u001b[2J', name: 'ctrl' }, { path: 'C:\\' + 'x'.repeat(4100), name: 'long' },
      { path: '\\\\server\\share', name: 42 }, null, 'C:\\not-an-object',
    ],
    kinds: ['cc', 'ds', 'web', 'cc', 7, 'DS'],
  };
  const fetchImpl = async (url, opts) => { calls.push({ url: String(url), opts }); return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } }); };
  const r = new RemoteWindows({ baseUrl: 'https://win.example/', cookie: 'cw_token=SECRET_LAUNCH', fetchImpl, ttl: { launch: 60000 } });
  assert.equal(r.canLaunchIn('cc', 'C:\\Users\\dev'), false, 'nothing is launchable before the catalogue is loaded');
  const info = await r.launchInfo();
  assert.equal(info.loaded, true); assert.equal(info.error, null); assert.equal(info.lastAttempt, info.lastSuccess); assert.ok(info.lastAttempt > 0);
  assert.deepEqual(info.kinds, ['cc', 'ds']);
  assert.deepEqual(info.workspaces, [
    { path: 'C:\\Users\\dev', name: '个人目录' }, { path: 'C:\\Users\\dev\\sample-bot', name: 'C:\\Users\\dev\\sample-bot' },
    { path: '\\\\server\\share', name: '\\\\server\\share' },
  ]);
  assert.equal(calls.length, 1); assert.equal(calls[0].url, 'https://win.example/api/launch/workspaces');
  assert.equal(calls[0].opts.method || 'GET', 'GET'); assert.equal(calls[0].opts.headers.Cookie, 'cw_token=SECRET_LAUNCH'); assert.equal(calls[0].opts.redirect, 'manual');
  assert.ok(!JSON.stringify(info).includes('SECRET_LAUNCH'));
  for (const [kind, cwd, want] of [['cc', 'C:\\Users\\dev', true], ['ds', 'c:\\users\\dev\\', true], ['ds', 'C:\\Users\\dev\\sample-bot', true], ['cc', 'C:\\Users\\dev\\sample-bot\\\\', true], ['cc', 'C:\\Users\\dev\\other', false], ['web', 'C:\\Users\\dev', false], ['cc', 'C:\\Users', false], ['cc', '', false], ['cc', null, false], ['cc', 'C:\\Users\\dev\u0000', false]]) assert.equal(r.canLaunchIn(kind, cwd), want, `${kind} ${JSON.stringify(cwd)}`);
  await r.launchInfo(); assert.equal(calls.length, 1, 'the catalogue is cached between polls');
  await r.launchInfo({ force: true }); assert.equal(calls.length, 2, 'force performs a fresh read');
});

test('RemoteWindows.launchInfo and createWindow fail closed with stable codes and never leak upstream bodies', async () => {
  const noCookie = new RemoteWindows({ baseUrl: 'https://win.example', cookie: '', fetchImpl: async () => { throw new Error('must not fetch'); } });
  assert.deepEqual(await noCookie.launchInfo(), { loaded: false, error: 'remote_not_configured', workspaces: [], kinds: [], lastAttempt: noCookie.launch.lastAttempt, lastSuccess: 0 });
  await assert.rejects(() => noCookie.createWindow('cc', 'C:\\Users\\dev'), e => e.code === 'remote_not_configured');
  const cases = [
    [async () => { throw Object.assign(new Error('x'), { name: 'TimeoutError' }); }, 'remote_timeout', false],
    [async () => { throw new Error('ECONNREFUSED 10.0.0.5'); }, 'remote_unreachable', false],
    [async () => new Response('SECRET upstream failure', { status: 500 }), 'remote_http_500', false],
    [async () => new Response('', { status: 401 }), 'remote_auth_expired', false],
    [async () => new Response('', { status: 302, headers: { location: 'https://evil.example/' } }), 'remote_auth_expired', false],
    [async () => new Response('<html>not json</html>', { status: 200 }), 'remote_bad_json', false],
  ];
  for (const [fetchImpl, code, loaded] of cases) {
    const r = new RemoteWindows({ baseUrl: 'https://win.example', cookie: 'cw_token=SECRET', fetchImpl });
    const info = await r.launchInfo(); assert.equal(info.loaded, loaded); assert.equal(info.error, code); assert.deepEqual(info.workspaces, []); assert.ok(!JSON.stringify(info).includes('SECRET'));
    await assert.rejects(() => r.createWindow('cc', 'C:\\Users\\dev'), e => e.code === 'cwd_invalid' && !String(e.message).includes('SECRET'));
  }
});

test('RemoteWindows.createWindow requests the selected real native window with JSON only and maps every failure class', async () => {
  const calls = []; let reply = null; let throwMode = null;
  const fetchImpl = async (url, opts) => {
    calls.push({ url: String(url), opts });
    if (throwMode) throw Object.assign(new Error('network detail SECRET'), { name: throwMode });
    if (String(url).endsWith('/api/launch/workspaces')) return new Response(JSON.stringify({ workspaces: [{ path: 'C:\\Users\\dev', name: '个人目录' }], kinds: ['cc', 'ds'] }), { status: 200 });
    if (reply) return reply();
    return new Response('{}', { status: 500 });
  };
  const r = new RemoteWindows({ baseUrl: 'https://win.example', cookie: 'cw_token=SECRET_INPUT', fetchImpl });
  await r.launchInfo();
  const cc = '831e1807-e1d3-4936-b889-a1fc43865c1a', ds = '8bd6f5cd-776e-4419-a2bd-f5adce252bed';
  reply = () => new Response(JSON.stringify({ ok: true, kind: 'cc', session_id: cc, pid: 11284, cwd: 'C:\\Users\\dev', title: 'Desk 验收 · Claude', extra: 'not forwarded' }), { status: 201 });
  assert.deepEqual(await r.createWindow('cc', 'c:\\users\\dev\\'), { ok: true, id: cc, kind: 'cc', pid: 11284, cwd: 'C:\\Users\\dev', title: 'Desk 验收 · Claude' });
  let sent = calls.at(-1); assert.equal(sent.url, 'https://win.example/api/cc/sessions/new'); assert.equal(sent.opts.method, 'POST'); assert.deepEqual(JSON.parse(sent.opts.body), { cwd: 'c:\\users\\dev\\' });
  assert.equal(sent.opts.headers.Cookie, 'cw_token=SECRET_INPUT'); assert.match(sent.opts.headers['Content-Type'], /^application\/json/); assert.equal(sent.opts.redirect, 'manual');
  reply = () => new Response(JSON.stringify({ ok: true, kind: 'ds', session_id: ds, pid: null, title: 'x'.repeat(300) }), { status: 201 });
  const madeDs = await r.createWindow('ds', 'C:\\Users\\dev'); assert.equal(calls.at(-1).url, 'https://win.example/api/ds/sessions/new'); assert.deepEqual(JSON.parse(calls.at(-1).opts.body), { cwd: 'C:\\Users\\dev' });
  assert.equal(madeDs.kind, 'ds'); assert.equal(madeDs.id, ds); assert.equal(madeDs.pid, null); assert.equal(madeDs.cwd, 'C:\\Users\\dev'); assert.equal(madeDs.title.length, 200);

  const before = calls.length;
  for (const [kind, cwd, code] of [['web', 'C:\\Users\\dev', 'bad_kind'], ['cc', 'C:\\Windows', 'cwd_invalid'], ['cc', 'C:\\Users\\dev\u0000', 'cwd_invalid'], ['ds', 'D:\\other', 'cwd_invalid']]) await assert.rejects(() => r.createWindow(kind, cwd), e => e.code === code);
  assert.equal(calls.length, before, 'disallowed kinds and directories never reach the network');

  for (const [status, code] of [[401, 'remote_auth_expired'], [403, 'remote_auth_expired'], [302, 'remote_auth_expired'], [400, 'cwd_invalid'], [404, 'cwd_invalid'], [500, 'launch_failed'], [409, 'launch_failed'], [422, 'launch_failed']]) {
    reply = () => new Response('SECRET upstream failure', { status, headers: status === 302 ? { location: 'https://evil.example/' } : {} });
    await assert.rejects(() => r.createWindow('cc', 'C:\\Users\\dev'), e => e.code === code && !String(e.message).includes('SECRET'));
  }
  for (const bad of [() => new Response('<html>', { status: 201 }), () => new Response('null', { status: 201 }), () => new Response(JSON.stringify({ ok: false, kind: 'cc', session_id: cc }), { status: 201 }), () => new Response(JSON.stringify({ ok: true, kind: 'ds', session_id: cc }), { status: 201 }), () => new Response(JSON.stringify({ ok: true, kind: 'cc', session_id: '../../bad' }), { status: 201 }), () => new Response(JSON.stringify({ ok: true, kind: 'cc', session_id: '' }), { status: 201 })]) {
    reply = bad; await assert.rejects(() => r.createWindow('cc', 'C:\\Users\\dev'), e => e.code === 'launch_failed');
  }
  throwMode = 'TimeoutError'; await assert.rejects(() => r.createWindow('cc', 'C:\\Users\\dev'), e => e.code === 'remote_timeout');
  throwMode = 'TypeError'; await assert.rejects(() => r.createWindow('cc', 'C:\\Users\\dev'), e => e.code === 'remote_unreachable');
});

test('Windows creation end to end: both native kinds are launched through the bridge, listed as live, then accept and finish queued phone input', async (t) => {
  const rows = { cc: [{ session_id: 'existing-cc', title: 'Existing', cwd: 'C:\\Users\\dev', updated: '2026-12-28 09:00', mtime: 1798458000.25, live: true, status: 'idle', pid: 111 }], ds: [] };
  const contents = new Map(); let seq = 0; const calls = [];
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl = async (url, opts = {}) => {
    const pathname = new URL(url).pathname, method = opts.method || 'GET', body = typeof opts.body === 'string' ? JSON.parse(opts.body) : null;
    calls.push({ pathname, method, body });
    if (pathname === '/api/launch/workspaces') return json({ workspaces: [{ path: 'C:\\Users\\dev', name: '个人目录' }, { path: 'C:\\Users\\dev\\proj', name: 'proj' }], kinds: ['cc', 'ds'] });
    if (pathname === '/api/sessions') return json([]);
    let m;
    if ((m = /^\/api\/(cc|ds)\/sessions$/.exec(pathname))) return json(rows[m[1]].map(r => ({ ...r })));
    if ((m = /^\/api\/(cc|ds)\/sessions\/new$/.exec(pathname)) && method === 'POST') {
      const kind = m[1], id = `${kind}-native-${++seq}`, row = { session_id: id, title: '新会话', cwd: body.cwd, updated: '2026-12-28 10:00', mtime: 1798461600 + seq, live: true, status: 'idle', pid: 5000 + seq };
      rows[kind].push(row); contents.set(`${kind}:${id}`, []); return json({ ok: true, kind, session_id: id, pid: row.pid, cwd: body.cwd, title: '' }, 201);
    }
    if ((m = /^\/api\/(cc|ds)\/sessions\/([^/]+)\/input$/.exec(pathname)) && method === 'POST') {
      const [, kind, id] = m, row = rows[kind].find(r => r.session_id === id); if (!row || !row.live) return json({ detail: 'not found' }, 404);
      const box = contents.get(`${kind}:${id}`); box.push({ role: 'user', content: body.text }); row.status = 'busy'; row.mtime += 0.001;
      setTimeout(() => { box.push({ role: 'assistant', content: `回复：${body.text}` }); row.status = 'idle'; row.mtime += 0.001; }, 18);
      return json({ ok: true });
    }
    if ((m = /^\/api\/(cc|ds)\/sessions\/([^/]+)$/.exec(pathname))) {
      const [, kind, id] = m, row = rows[kind].find(r => r.session_id === id); if (!row) return json({ detail: 'not found' }, 404);
      return json({ ...row, version: `${row.mtime}:${contents.get(`${kind}:${id}`).length}`, messages: contents.get(`${kind}:${id}`) });
    }
    return json({ detail: 'not found' }, 404);
  };
  const remote = new RemoteWindows({ baseUrl: 'https://win.example', cookie: 'cw_token=SECRET_BRIDGE', fetchImpl });
  const runner = new MacOutbox({ vault: makeVault([]), host: null, remote, readyPollMs: 4, winPollMs: 4, timeoutMs: 4000, noChangeTimeoutMs: 400 }); t.after(() => runner.shutdown());
  await rejectsCode(() => runner.openRemoteWindow('cc', 'C:\\Windows'), 'cwd_not_allowed', 403);
  assert.equal(calls.filter(c => c.pathname.endsWith('/sessions/new')).length, 0, 'a directory outside the advertised allowlist is refused before Windows is contacted');
  await rejectsCode(() => runner.openRemoteWindow('web', 'C:\\Users\\dev'), 'bad_kind', 400);

  const made = [];
  for (const kind of ['cc', 'ds']) {
    const win = await runner.openRemoteWindow(kind, 'C:\\Users\\dev');
    assert.equal(win.kind, kind); assert.match(win.id, new RegExp(`^${kind}-native-\\d+$`)); assert.equal(win.cwd, 'C:\\Users\\dev'); assert.equal(win.terminalOpened, true); assert.ok(Number.isInteger(win.pid));
    made.push(win);
    const conv = await remote.getConversation(kind, win.id, { force: true }); assert.equal(conv.live, true); assert.equal(conv.status, 'idle'); assert.equal(conv.pid, win.pid);
    const snap = runner.submitWindows(kind, win.id, `  手机发的 ${kind} 指令  `); assert.equal(snap.state, 'queued');
    await waitUntil(() => runner.jobs.at(-1).state === 'done' || runner.jobs.at(-1).state === 'error');
    const job = runner.jobs.at(-1); assert.equal(job.state, 'done', `${kind}: ${job.error}`); assert.equal(job.error, null); assert.equal(job.key, `win:${kind}:${win.id}`);
    assert.equal(rows[kind].find(r => r.session_id === win.id).status, 'idle');
  }
  assert.notEqual(made[0].id, made[1].id);
  const created = calls.filter(c => c.pathname.endsWith('/sessions/new')); assert.deepEqual(created.map(c => c.pathname), ['/api/cc/sessions/new', '/api/ds/sessions/new']);
  for (const c of created) { assert.equal(c.method, 'POST'); assert.deepEqual(c.body, { cwd: 'C:\\Users\\dev' }, 'only the chosen directory crosses to the launcher'); }
  const inputs = calls.filter(c => c.pathname.endsWith('/input')); assert.deepEqual(inputs.map(c => [c.pathname, c.body]), [['/api/cc/sessions/cc-native-1/input', { text: '手机发的 cc 指令' }], ['/api/ds/sessions/ds-native-2/input', { text: '手机发的 ds 指令' }]]);
  for (const [kind, win] of [['cc', made[0]], ['ds', made[1]]]) { const done = await remote.getConversation(kind, win.id, { force: true }); assert.deepEqual(done.messages.map(m => [m.role, m.content]), [['user', `手机发的 ${kind} 指令`], ['assistant', `回复：手机发的 ${kind} 指令`]]); }
  assert.ok(!JSON.stringify(runner.jobs.map(j => runner.stateFor(j.key))).includes('手机发的'));
});

test('a window closed from the phone while its message is still being written leaves nothing followed and frees its slot', async (t) => {
  const ids = ['c1', 'c2'];
  const { runner, host, vault } = setup({ seeds: ids.map((id, i) => ({ id, live: true, status: 'idle', pid: 60 + i })) });
  for (const id of ids) host.managed.add(id);
  t.after(() => runner.shutdown());
  const gates = []; const write = host.sendText.bind(host);
  host.sendText = async (sid, text) => { await new Promise(r => { gates.push(r); }); await write(sid, text); };
  runner.submit('c1', '写入途中窗口被关闭');
  await waitUntil(() => gates.length === 1);
  await runner.closeWindow('c1', { force: true });
  assert.equal(runner.stateFor('mac:c1').state, 'error'); assert.equal(runner.stateFor('mac:c1').error, 'terminated');
  gates[0](); // the write finishes afterwards: the finished turn must not be followed, and the slot is free for other windows
  runner.submit('c2', '发给另一个空闲窗口');
  await waitUntil(() => gates.length === 2, 2500); // the second write starts at once: the closed window no longer holds a slot
  gates[1]();
  await waitUntil(() => host.sends.some(x => x.sid === 'c2'));
  await sleep(60);
  assert.deepEqual([...runner._tracked].map(j => j.key), ['mac:c2'], 'only the live turn is followed');
  assert.equal(runner._writing, 0, 'no write slot is left held');
  assert.deepEqual(runner.queueFor('mac:c1'), []);
  vault.setIdle('c2', '完成');
  await waitUntil(() => runner.jobs.find(j => j.key === 'mac:c2').state === 'done');
  assert.equal(runner._tracked.size, 0);
});
