import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { MacOutbox, OutboxError } from '../src/runner.mjs';
import { WindowHostError, TerminalHost } from '../src/window-host.mjs';
import { DshVault, InteractiveDshSession, startDshControlServer, sendDshInterrupt, dshSocketPath } from '../src/dsh.mjs';

const sleep = (ms = 12) => new Promise(r => setTimeout(r, ms));
async function waitUntil(fn, ms = 2500) { const t = performance.now(); while (!fn()) { if (performance.now() - t > ms) throw new Error('timed out waiting for condition'); await sleep(6); } }
async function rejectsCode(fn, code, status) { await assert.rejects(async () => fn(), e => { assert.ok(e instanceof OutboxError, String(e)); assert.equal(e.code, code); if (status) assert.equal(e.status, status); return true; }); }

function makeVault(seeds) {
  const convs = new Map(); let seq = 0;
  for (const c of seeds) convs.set(c.id, { title: c.id, messages: [{ role: 'user', content: 'seed question' }, { role: 'assistant', content: 'seed answer' }], version: 'v0', live: false, status: 'closed', pid: null, automated: false, cwd: '/tmp', ...c });
  const bump = (c) => { c.version = `v${++seq}-${c.messages.length}`; };
  return {
    convs, getConversation(id) { const c = convs.get(id); return c ? { ...c, messages: c.messages.map(m => ({ ...m })) } : null; },
    async refresh() {},
    register(c) { const x = { title: c.id, messages: [], version: 'v-new', live: true, status: 'idle', pid: null, automated: false, cwd: '/tmp', ...c }; convs.set(c.id, x); bump(x); return x; },
    setBusy(id) { const c = convs.get(id); c.status = 'busy'; bump(c); },
    setIdle(id, reply) { const c = convs.get(id); if (reply != null) c.messages.push({ role: 'assistant', content: reply }); c.status = 'idle'; bump(c); },
    injectText(id, text) { const c = convs.get(id); c.messages.push({ role: 'user', content: text }); c.status = 'busy'; bump(c); },
  };
}
function makeHost(vault) {
  const host = { managed: new Set(), sends: [], opened: [], interrupted: [], failInterrupt: null, canOpen: () => true, isManaged: (sid) => host.managed.has(sid), async refresh() {}, workspaceList: () => [{ path: '/tmp', name: 'tmp' }], paneFor: (sid) => host.managed.has(sid) ? { sid, pid: vault.convs.get(sid)?.pid } : null };
  host.openWindow = async ({ cwd, resumeSid, show } = {}) => {
    const sid = resumeSid || `new-${host.opened.length + 1}-${crypto.randomUUID()}`;
    host.opened.push({ cwd, resumeSid, sid, show });
    if (host.delayOpen) await host.delayOpen(resumeSid);
    const old = vault.convs.get(sid);
    if (old) { old.live = true; old.status = 'idle'; old.pid = 7000 + host.opened.length; } else vault.register({ id: sid, cwd, live: true, status: 'idle', pid: 7000 + host.opened.length });
    host.managed.add(sid); return { id: sid, cwd, shown: true };
  };
  host.sendText = async (sid, text) => { host.sends.push({ sid, text }); vault.injectText(sid, text); };
  host.kill = async (sid) => { host.managed.delete(sid); };
  host.interruptManaged = async (sid) => {
    if (host.failInterrupt) { const c = host.failInterrupt; host.failInterrupt = null; throw new WindowHostError(c === 'unmanaged_window' ? 409 : 502, c); }
    if (!host.managed.has(sid)) throw new WindowHostError(409, 'unmanaged_window');
    host.interrupted.push({ sid, how: 'managed' });
  };
  host.interruptDirect = async (sid, pid) => {
    if (host.failInterrupt) { const c = host.failInterrupt; host.failInterrupt = null; throw new WindowHostError(c === 'unmanaged_window' ? 409 : 502, c); }
    host.interrupted.push({ sid, pid, how: 'direct' });
  };
  return host;
}
function setup(opts = {}) {
  const vault = opts.vault || makeVault(opts.seeds || [{ id: 's1' }]); const host = opts.host || makeHost(vault); const remote = opts.remote || null;
  const runner = new MacOutbox({ vault, host, remote, readyPollMs: 7, winPollMs: 7, timeoutMs: 4000, noChangeTimeoutMs: 70, windowStartTimeoutMs: 500, keepFinishedMs: 60000, maxConcurrent: opts.maxConcurrent || 2 });
  return { vault, host, remote, runner };
}

class FakeWindows {
  constructor(rows) {
    this.rows = rows; this.details = new Map(); this.lists = { cc: [], ds: [], web: [] }; this.sent = []; this.keys = []; this.errorOnSend = null; this.errorOnKeys = null;
    for (const r of rows) this.details.set(`win:${r.kind}:${r.sid}`, { conv: { source: 'win', cwd: 'C:\\proj', messages: [], version: 'wv0', live: true, status: 'idle', kind: r.kind, id: r.sid, title: 'Win', stats: null, ...r } });
  }
  listMeta() { return [...this.details.values()].map(x => x.conv).filter(c => this.rows.some(r => r.sid === c.id)); }
  _bump(c) { c.version = `wv-${Date.now()}-${c.messages.length}-${Math.random()}`; }
  async refreshLists() {}
  async getConversation(kind, sid) { const c = this.details.get(`win:${kind}:${sid}`)?.conv; if (!c) throw Object.assign(new Error('remote_http_404'), { code: 'remote_http_404' }); return { ...c, messages: c.messages.map(m => ({ ...m })) }; }
  async sendInput(kind, sid, text) { if (this.errorOnSend) throw Object.assign(new Error(this.errorOnSend), { code: this.errorOnSend }); this.sent.push({ kind, sid, text }); const c = this.details.get(`win:${kind}:${sid}`).conv; c.messages.push({ role: 'user', content: text }); c.status = 'busy'; this._bump(c); return { ok: true }; }
  async sendKeys(kind, sid, keys) { if (this.errorOnKeys) throw Object.assign(new Error(this.errorOnKeys), { code: this.errorOnKeys }); const c = this.details.get(`win:${kind}:${sid}`)?.conv; if (!c || !c.live) throw Object.assign(new Error('window_closed'), { code: 'window_closed' }); this.keys.push({ kind, sid, keys: [...keys] }); return { ok: true }; }
  reply(kind, sid, text) { const c = this.details.get(`win:${kind}:${sid}`).conv; c.messages.push({ role: 'assistant', content: text }); c.live = true; c.status = 'idle'; this._bump(c); }
}

test('recall withdraws only messages not yet handed to the window, newest first or by id, and returns their text to the caller', async (t) => {
  const { runner, host, vault } = setup({ seeds: [{ id: 's1', live: true, status: 'busy', pid: 11 }] });
  host.managed.add('s1'); t.after(() => runner.shutdown());
  const a = runner.submit('s1', '  第一条：还没发出去  ');
  runner.submit('s1', '第二条：也还在排队');
  await waitUntil(() => runner.stateFor('mac:s1').state === 'waiting' && runner.stateFor('mac:s1').pending === 2);
  assert.equal(host.sends.length, 0);
  const newest = runner.jobs.find(j => j.text === '第二条：也还在排队');
  // Newest undelivered message is withdrawn without needing its id.
  const r1 = runner.recall('mac:s1');
  assert.deepEqual(r1, { id: newest.id, text: '第二条：也还在排队' });
  assert.equal(runner.stateFor('mac:s1').state, 'waiting'); assert.equal(runner.stateFor('mac:s1').pending, 1);
  // A specific older message can be withdrawn by id; the snapshot never carries the text.
  const r2 = runner.recall('mac:s1', a.id);
  assert.deepEqual(r2, { id: a.id, text: '第一条：还没发出去' });
  const snap = runner.stateFor('mac:s1'); assert.equal(snap.state, 'recalled'); assert.equal(snap.pending, 0); assert.ok(!JSON.stringify(snap).includes('第一条'));
  await rejectsCode(() => runner.recall('mac:s1'), 'nothing_to_recall', 404);
  await rejectsCode(() => runner.recall('mac:s1', 'no-such-job'), 'not_found', 404);
  // The window becomes free: recalled instructions must never leak into it later.
  vault.setIdle('s1', '原本那一轮结束了'); await sleep(70);
  assert.equal(host.sends.length, 0);
  // Subsequent new instructions still work normally.
  runner.submit('s1', '撤回之后重新发的'); await waitUntil(() => host.sends.length === 1); assert.equal(host.sends[0].text, '撤回之后重新发的');
  vault.setIdle('s1', '新回复'); await waitUntil(() => runner.jobs.at(-1).state === 'done');
});

test('recall can cancel a job that is still preparing its window, but refuses once text is being or has been injected', async (t) => {
  const { runner, host, vault } = setup({ seeds: [{ id: 'cold' }, { id: 'hot', live: true, status: 'idle', pid: 21 }] });
  host.managed.add('hot'); t.after(() => runner.shutdown());
  let release; host.delayOpen = () => new Promise(r => { release = r; });
  const cold = runner.submit('cold', '窗口还在唤起时撤回');
  await waitUntil(() => runner.stateFor('mac:cold').state === 'running' && typeof release === 'function');
  assert.ok(host.opened.length === 1 && host.sends.length === 0, 'the text is not in the window yet');
  const withdrawn = runner.recall('mac:cold');
  assert.deepEqual(withdrawn, { id: cold.id, text: '窗口还在唤起时撤回' });
  assert.equal(runner.stateFor('mac:cold').state, 'recalled');
  release(); await sleep(60);
  assert.equal(host.sends.length, 0, 'a recalled job never pastes after its window finishes opening');
  host.delayOpen = null;
  // Once delivered to the interactive window it is out of recall's hands.
  runner.submit('hot', '已经送进窗口的正文'); await waitUntil(() => host.sends.length === 1);
  assert.equal(runner.stateFor('mac:hot').state, 'running');
  await rejectsCode(() => runner.recall('mac:hot'), 'already_delivered', 409);
  await rejectsCode(() => runner.recall('mac:hot', runner.jobs.at(-1).id), 'already_delivered', 409);
  assert.equal(runner.stateFor('mac:hot').state, 'running');
  vault.setIdle('hot', '照常完成'); await waitUntil(() => runner.jobs.at(-1).state === 'done');
  await rejectsCode(() => runner.recall('mac:hot', runner.jobs.at(-1).id), 'already_delivered', 409);
});

test('pause interrupts the running Mac turn, returns its text, and holds queued follow-ups until explicitly resumed', async (t) => {
  const { runner, host, vault } = setup({ seeds: [{ id: 's1', live: true, status: 'idle', pid: 31 }] });
  host.managed.add('s1'); t.after(() => runner.shutdown());
  const first = runner.submit('s1', '第一轮：跑一个很长的任务');
  await waitUntil(() => host.sends.length === 1 && runner.stateFor('mac:s1').state === 'running');
  runner.submit('s1', '排队：接着做第二步'); runner.submit('s1', '排队：再做第三步');
  await waitUntil(() => runner.stateFor('mac:s1').pending === 2);
  const third = runner.jobs.find(j => j.text === '排队：再做第三步');
  const snap = await runner.interruptMac('s1');
  assert.deepEqual(host.interrupted, [{ sid: 's1', how: 'managed' }]);
  assert.equal(snap.outbox.state, 'paused'); assert.equal(snap.outbox.pending, 2); assert.equal(snap.outbox.error, null);
  assert.deepEqual(snap.paused, { id: first.id, text: '第一轮：跑一个很长的任务' });
  assert.equal(runner.jobs.find(j => j.id === first.id).state, 'paused');
  // Claude/registry returns to idle after the Esc; none of the parked messages may fire by themselves.
  vault.setIdle('s1'); await sleep(80);
  assert.equal(host.sends.length, 1, 'queued messages stay held after pause');
  assert.equal(runner.stateFor('mac:s1').state, 'paused'); assert.equal(runner.stateFor('mac:s1').pending, 2);
  // Withdraw the newest held message; the older held one remains parked.
  const back = runner.recall('mac:s1'); assert.deepEqual(back, { id: third.id, text: '排队：再做第三步' });
  assert.equal(runner.stateFor('mac:s1').state, 'paused'); assert.equal(runner.stateFor('mac:s1').pending, 1);
  await sleep(50); assert.equal(host.sends.length, 1);
  // Resume releases the held message only.
  runner.resume('mac:s1');
  await waitUntil(() => host.sends.length === 2);
  assert.deepEqual(host.sends[1], { sid: 's1', text: '排队：接着做第二步' });
  assert.equal(runner.stateFor('mac:s1').state, 'running'); assert.equal(runner.stateFor('mac:s1').pending, 0);
  vault.setIdle('s1', '第二步完成'); await waitUntil(() => runner.stateFor('mac:s1').state === 'done');
  assert.equal(host.sends.length, 2, 'the recalled third message was not delivered by resume');
});

test('pause also stops a task the window was already running before the phone queued anything', async (t) => {
  const { runner, host, vault } = setup({ seeds: [{ id: 's1', live: true, status: 'busy', pid: 41 }] });
  host.managed.add('s1'); t.after(() => runner.shutdown());
  const queued = runner.submit('s1', '等电脑上那轮结束再发');
  await waitUntil(() => runner.stateFor('mac:s1').state === 'waiting' && runner.stateFor('mac:s1').pending === 1);
  const snap = await runner.interruptMac('s1');
  assert.equal(snap.paused, null, 'no phone turn was running, so there is no phone text to restore');
  assert.equal(snap.outbox.state, 'paused'); assert.equal(snap.outbox.pending, 1); assert.equal(host.interrupted.length, 1);
  vault.setIdle('s1'); await sleep(80);
  assert.equal(host.sends.length, 0, 'the waiting message does not fire after the external task is interrupted');
  // A fresh instruction runs by itself; it must NOT silently release messages parked by pause.
  runner.submit('s1', '暂停后重新给的新指令');
  await waitUntil(() => host.sends.length === 1 && runner.jobs.find(j => j.text === '暂停后重新给的新指令')._delivered === true);
  assert.equal(host.sends[0].text, '暂停后重新给的新指令');
  let snapNow = runner.stateFor('mac:s1'); assert.equal(snapNow.state, 'running'); assert.equal(snapNow.pending, 0); assert.equal(snapNow.heldCount, 1);
  let view = runner.queueFor('mac:s1');
  assert.deepEqual(view.map(q => [q.text, q.state, q.held, q.canRecall]), [
    ['等电脑上那轮结束再发', 'waiting', true, true],
    ['暂停后重新给的新指令', 'running', false, false],
  ]);
  vault.setIdle('s1', '第一轮'); await waitUntil(() => runner.jobs.find(j => j.text === '暂停后重新给的新指令').state === 'done');
  await sleep(70);
  assert.equal(host.sends.length, 1, 'finishing the fresh turn still does not release the older parked message');
  snapNow = runner.stateFor('mac:s1'); assert.equal(snapNow.state, 'paused'); assert.equal(snapNow.pending, 1); assert.equal(snapNow.held, true);
  assert.deepEqual(runner.queueFor('mac:s1').map(q => [q.id, q.text, q.held]), [[queued.id, '等电脑上那轮结束再发', true]]);
  // Only the explicit resume releases it.
  runner.resume('mac:s1');
  await waitUntil(() => host.sends.length === 2); assert.equal(host.sends[1].text, '等电脑上那轮结束再发');
  vault.setIdle('s1', '第二轮'); await waitUntil(() => runner.queueFor('mac:s1').length === 0);
  assert.equal(runner.jobs.find(j => j.id === queued.id).state, 'done');
  assert.equal(host.sends.length, 2);
});

test('queue view exposes each active message in order and recall-all withdraws only undelivered items without releasing anything', async (t) => {
  // Desktop clocks can be coarse enough for a recall and the running turn's completion to share a millisecond.
  // Pin Date.now to make that tie deterministic; waits below use the monotonic clock and real timers still run.
  const realNow = Date.now, pinnedNow = realNow(), restoreClock = () => { Date.now = realNow; };
  Date.now = () => pinnedNow; t.after(restoreClock);
  const { runner, host, vault } = setup({ seeds: [{ id: 's1', live: true, status: 'idle', pid: 61 }] });
  host.managed.add('s1'); t.after(() => runner.shutdown());
  const first = runner.submit('s1', '正在跑：先做第一步');
  runner.submit('s1', '待发：第二步'); runner.submit('s1', '待发：第三步');
  await waitUntil(() => host.sends.length === 1 && runner.stateFor('mac:s1').pending === 2 && runner.jobs.find(j => j.id === first.id)._delivered === true);
  let view = runner.queueFor('mac:s1');
  assert.deepEqual(view.map(q => [q.text, q.state, q.held, q.canRecall]), [
    ['正在跑：先做第一步', 'running', false, false],
    ['待发：第二步', 'queued', false, true],
    ['待发：第三步', 'queued', false, true],
  ]);
  assert.ok(view.every(q => typeof q.id === 'string' && q.createdAt > 0));
  // Withdraw everything still undelivered while the first turn is delivered: only the two queued items go, nothing is sent.
  const taken = runner.recallAll('mac:s1');
  assert.deepEqual(taken.map(x => x.text), ['待发：第二步', '待发：第三步']);
  assert.equal(runner.jobs.find(j => j.id === first.id).state, 'running');
  assert.deepEqual(runner.queueFor('mac:s1').map(q => q.text), ['正在跑：先做第一步']);
  assert.equal(runner.stateFor('mac:s1').state, 'running'); assert.equal(runner.stateFor('mac:s1').pending, 0);
  await rejectsCode(() => runner.recallAll('mac:s1'), 'already_delivered', 409);
  vault.setIdle('s1', '第一步完成');
  try { await waitUntil(() => runner.stateFor('mac:s1').state === 'done'); }
  catch (e) { throw new Error(`${e.message}; state=${JSON.stringify(runner.stateFor('mac:s1'))}; jobs=${JSON.stringify(runner.jobs.filter(j => j.key === 'mac:s1').map(j => ({ id: j.id.slice(0, 8), state: j.state, error: j.error, delivered: !!j._delivered, createdAt: j.createdAt, endedAt: j.endedAt })))}; running=${runner._running}; sends=${host.sends.length}; vaultStatus=${vault.convs.get('s1').status}; replies=${vault.convs.get('s1').messages.filter(m => m.role === 'assistant').length};`, { cause: e }); }
  assert.equal(runner.stateFor('mac:s1').state, 'done', 'a same-millisecond recall must not hide the completed running turn');
  restoreClock();
  await sleep(60); assert.equal(host.sends.length, 1, 'recalled queue items never leak after the running turn ends');
  assert.equal(runner.queueFor('mac:s1').length, 0);
  // Pause with two parked messages, then recall-all them: still parked/none delivered, resume is a safe no-op, and fresh work runs alone.
  runner.submit('s1', '第四轮：又一个大任务'); await waitUntil(() => host.sends.length === 2 && runner.jobs.at(-1)._delivered === true);
  runner.submit('s1', '暂存甲'); runner.submit('s1', '暂存乙'); await waitUntil(() => runner.stateFor('mac:s1').pending === 2);
  await runner.interruptMac('s1'); vault.setIdle('s1'); await sleep(60);
  view = runner.queueFor('mac:s1');
  assert.deepEqual(view.map(q => [q.text, q.held, q.canRecall]), [['暂存甲', true, true], ['暂存乙', true, true]]);
  assert.deepEqual(runner.recallAll('mac:s1').map(x => x.text), ['暂存甲', '暂存乙']);
  let snap = runner.stateFor('mac:s1'); assert.equal(snap.state, 'recalled'); assert.equal(snap.pending, 0); assert.deepEqual(runner.queueFor('mac:s1'), []);
  runner.resume('mac:s1'); await sleep(70); assert.equal(host.sends.length, 2, 'resume after recalling every parked item sends nothing');
  runner.submit('s1', '删干净后重新发'); await waitUntil(() => host.sends.length === 3); assert.equal(host.sends.at(-1).text, '删干净后重新发');
  vault.setIdle('s1', '完成'); await waitUntil(() => runner.stateFor('mac:s1').state === 'done'); assert.equal(host.sends.length, 3);
  // A Windows queue follows the same per-job parking rule; a fresh instruction does not flush the parked item.
  const remote = new FakeWindows([{ kind: 'cc', sid: 'wq', status: 'busy', live: true }]);
  const wr = new MacOutbox({ vault: makeVault([]), host: null, remote, readyPollMs: 7, winPollMs: 7, timeoutMs: 4000, noChangeTimeoutMs: 200 }); t.after(() => wr.shutdown());
  wr.submitWindows('cc', 'wq', 'Windows 暂存旧消息'); await waitUntil(() => wr.stateFor('win:cc:wq').state === 'waiting');
  await wr.interruptWin('cc', 'wq'); remote.reply('cc', 'wq', '（外部轮结束）');
  wr.submitWindows('cc', 'wq', 'Windows 新指令'); await waitUntil(() => remote.sent.length === 1);
  assert.deepEqual(remote.sent.map(x => x.text), ['Windows 新指令']);
  assert.deepEqual(wr.queueFor('win:cc:wq').map(q => [q.text, q.held]), [['Windows 暂存旧消息', true], ['Windows 新指令', false]]);
  remote.reply('cc', 'wq', '新指令完成'); await sleep(80); assert.equal(remote.sent.length, 1, 'Windows parked message is not flushed by finishing fresh work');
});

test('pause fails closed with stable codes: idle window, unmanaged window, or failed interrupt never pretends the task stopped', async (t) => {
  const { runner, host, vault } = setup({ seeds: [{ id: 'idle', live: true, status: 'idle', pid: 51 }, { id: 'ext', live: true, status: 'busy', pid: 52 }, { id: 'auto', live: true, status: 'busy', pid: 53, automated: true }, { id: 'gone', live: false }] });
  host.managed.add('idle'); t.after(() => runner.shutdown());
  await rejectsCode(() => runner.interruptMac('missing'), 'not_found', 404);
  await rejectsCode(() => runner.interruptMac('auto'), 'read_only_session', 403);
  await rejectsCode(() => runner.interruptMac('idle'), 'not_running', 409);
  await rejectsCode(() => runner.interruptMac('ext'), 'unmanaged_window', 403);
  await rejectsCode(() => runner.interruptMac('gone'), 'window_closed', 409);
  assert.equal(host.interrupted.length, 0);
  // Direct Terminal windows can be paused by the exact pid/tty route.
  host.canDirect = (sid, pid) => pid === 52;
  const directSnap = await runner.interruptMac('ext'); assert.equal(directSnap.outbox, null); assert.equal(directSnap.paused, null);
  assert.deepEqual(host.interrupted.at(-1), { sid: 'ext', pid: 52, how: 'direct' });
  // A failed key delivery leaves the running turn claimed by the outbox and does not park anything.
  runner.submit('idle', '不能被假暂停'); await waitUntil(() => host.sends.length === 1 && runner.stateFor('mac:idle').state === 'running');
  const later = runner.submit('idle', '后面的正常排队'); await waitUntil(() => runner.stateFor('mac:idle').pending === 1);
  host.failInterrupt = 'window_write_failed';
  await rejectsCode(() => runner.interruptMac('idle'), 'window_write_failed', 502);
  assert.equal(runner.stateFor('mac:idle').state, 'running'); assert.equal(runner.jobs.find(j => j.id === later.id).state !== 'paused', true);
  vault.setIdle('idle', '第一轮照常完成'); await waitUntil(() => host.sends.length === 2); assert.equal(host.sends[1].text, '后面的正常排队');
  vault.setIdle('idle', '第二轮完成'); await waitUntil(() => runner.stateFor('mac:idle').state === 'done');
});

test('Windows Claude Code can be paused with the bridge Escape key; queued messages stay parked; Windows DeepSeek advertises no unsupported pause', async (t) => {
  const remote = new FakeWindows([{ kind: 'cc', sid: 'w1', live: true, status: 'idle' }, { kind: 'ds', sid: 'd1', live: true, status: 'busy' }]);
  const vault = makeVault([]); const runner = new MacOutbox({ vault, host: null, remote, readyPollMs: 7, winPollMs: 7, timeoutMs: 4000, noChangeTimeoutMs: 80 }); t.after(() => runner.shutdown());
  assert.deepEqual(runner.interruptSupportWin('cc', 'w1'), { available: true, reason: null });
  assert.equal(runner.interruptSupportWin('ds', 'd1').available, false);
  await rejectsCode(() => runner.interruptWin('ds', 'd1'), 'interrupt_unsupported', 501);
  await rejectsCode(() => runner.interruptWin('cc', 'w1'), 'not_running', 409);
  assert.equal(remote.keys.length, 0);
  const first = runner.submitWindows('cc', 'w1', 'Windows 第一轮'); await waitUntil(() => remote.sent.length === 1 && runner.stateFor('win:cc:w1').state === 'running' && runner.jobs[0]._delivered === true);
  // The first turn is already delivered (not recallable), but pause can interrupt it.
  await rejectsCode(() => runner.recall('win:cc:w1'), 'already_delivered', 409);
  // A second message queued behind it, however, can be withdrawn before delivery; a third stays parked through pause.
  runner.submitWindows('cc', 'w1', 'Windows 第二条：撤回'); await waitUntil(() => runner.stateFor('win:cc:w1').pending === 1);
  const secondId = runner.jobs.find(j => j.text === 'Windows 第二条：撤回').id;
  assert.deepEqual(runner.recall('win:cc:w1', secondId), { id: secondId, text: 'Windows 第二条：撤回' });
  runner.submitWindows('cc', 'w1', 'Windows 排队消息'); await waitUntil(() => runner.stateFor('win:cc:w1').pending === 1);
  const paused = await runner.interruptWin('cc', 'w1');
  assert.deepEqual(remote.keys, [{ kind: 'cc', sid: 'w1', keys: ['escape'] }]);
  assert.equal(paused.outbox.state, 'paused'); assert.equal(paused.outbox.pending, 1); assert.deepEqual(paused.paused, { id: first.id, text: 'Windows 第一轮' });
  remote.reply('cc', 'w1', '（预览）'); await sleep(80);
  assert.equal(remote.sent.length, 1, 'held Windows message is not sent after pause');
  runner.resume('win:cc:w1'); await waitUntil(() => remote.sent.length === 2); assert.deepEqual(remote.sent[1], { kind: 'cc', sid: 'w1', text: 'Windows 排队消息' });
  assert.equal(runner.stateFor('win:cc:w1').state, 'running');
  // Withdraw while running but before the bridge accepted the second delivery is covered by the queue; once delivered only pause applies.
  remote.reply('cc', 'w1', 'Windows 第二轮完成'); await waitUntil(() => runner.stateFor('win:cc:w1').state === 'done');
  // Bridge failures are stable and do not fake a pause.
  runner.submitWindows('cc', 'w1', '桥失败测试'); await waitUntil(() => remote.sent.length === 3 && runner.stateFor('win:cc:w1').state === 'running');
  remote.errorOnKeys = 'remote_unreachable'; await rejectsCode(() => runner.interruptWin('cc', 'w1'), 'remote_unreachable', 503);
  assert.equal(runner.stateFor('win:cc:w1').state, 'running');
  remote.reply('cc', 'w1', '仍然完成'); await waitUntil(() => runner.stateFor('win:cc:w1').state === 'done');
});

test('TerminalHost.interruptManaged sends exactly one Escape key to the managed pane and refuses unknown windows', async (t) => {
  const dir = fs.mkdtempSync(path.join('/tmp', 'cad-int-unit-')); const sock = path.join(dir, 'private', 'tmux.sock'); const out = path.join(dir, 'keys.bin');
  const bin = path.join(dir, 'raw-reader.mjs');
  fs.writeFileSync(bin, `#!/usr/bin/env node\nimport fs from 'node:fs';\nprocess.stdin.setRawMode(true); process.stdin.resume();\nprocess.stdin.on('data', d => fs.appendFileSync(${JSON.stringify(out)}, Buffer.from(d)));\nsetTimeout(() => process.exit(0), 8000);\n`, { mode: 0o700 });
  const host = new TerminalHost({ socketPath: sock, binary: bin, workspaces: [{ path: dir, name: 'unit' }], openTerminal: false, pasteSettleMs: 120, commandTimeoutMs: 4000 });
  const sid = crypto.randomUUID(); t.after(async () => { try { await host.kill(sid); } catch {} try { await host._run(['kill-server']); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });
  await assert.rejects(() => host.interruptManaged(sid), e => e.code === 'unmanaged_window' && e.status === 409);
  await host.openWindow({ cwd: dir, resumeSid: sid, show: false }); await host.refresh();
  await sleep(500); // let the real pty reader enter raw mode
  await host.interruptManaged(sid);
  await waitUntil(() => fs.existsSync(out) && fs.readFileSync(out).includes(0x1b), 1800);
  assert.deepEqual([...fs.readFileSync(out)], [0x1b], 'only Esc is written, no Enter or Ctrl+C');
});

test('TerminalHost.interruptDirect sends one raw Esc byte through a private temp file to the exact Terminal tty and cleans it up', async (t) => {
  const dir = fs.mkdtempSync(path.join('/tmp', 'cad-int-direct-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const host = new TerminalHost({ socketPath: path.join(dir, 'priv', 'tmux.sock'), workspaces: [{ path: dir, name: 'unit' }], openTerminal: false });
  const seen = [];
  host.ttyForPid = async (pid) => pid === 6060 ? '/dev/ttys042' : null;
  host.terminalTabsFresh = async () => new Set(['/dev/ttys042', '/dev/ttys007']);
  host._capture = async (binary, args) => {
    assert.equal(binary, '/usr/bin/osascript'); assert.equal(args[1], '/dev/ttys042');
    const payloadFile = args[2]; assert.ok(payloadFile.startsWith(host.launcherDir));
    assert.equal(fs.statSync(payloadFile).mode & 0o777, 0o600);
    seen.push({ bytes: [...fs.readFileSync(payloadFile)], file: payloadFile }); return 'sent\n';
  };
  await host.interruptDirect('ext-sid', 6060);
  assert.deepEqual(seen.map(x => x.bytes), [[0x1b]]);
  assert.equal(fs.existsSync(seen[0].file), false, 'private payload file is removed after delivery');
  await assert.rejects(() => host.interruptDirect('ext-sid', 9999), e => e.code === 'unmanaged_window' && e.status === 409);
  host.ttyForPid = async () => '/dev/ttys042'; host.terminalTabsFresh = async () => new Set(['/dev/ttys999']);
  await assert.rejects(() => host.interruptDirect('ext-sid', 6060), e => e.code === 'unmanaged_window' && e.status === 409);
});


test('Mac DeepSeek turn: the terminal control socket interrupts the active turn, marks pending tools paused, and parks queued messages until resume', async (t) => {
  const dir = fs.mkdtempSync(path.join('/tmp', 'cds-intr-')); const cwd = path.join(dir, 'project'); fs.mkdirSync(cwd);
  const id = `session-${crypto.randomUUID()}`; const sock = dshSocketPath(id, dir);
  let session = new InteractiveDshSession({ id, cwd, dir, pid: process.pid }); let active = false; let timer = null; const prompts = [];
  const finishTurn = (text) => { session.appendAssistant(`回复:${text}`); session.endTurn(); active = false; };
  const server = await startDshControlServer({ sockPath: sock, onInterrupt: () => {
    if (!active) return { interrupted: false };
    clearTimeout(timer); session.interruptTurn(); session.endTurn(); active = false; return { interrupted: true };
  }, onPrompt: (text) => {
    prompts.push(text); session.beginTurn(text); active = true;
    if (text.includes('长任务')) { session.addToolCall({ callId: 'call_slow', tool: 'bash', input: { command: 'sleep 60' } }); /* stays active until interrupted */ }
    else { timer = setTimeout(() => finishTurn(text), 25); timer.unref?.(); }
  } });
  session.markLive('idle');
  const vault = new DshVault({ dir }); await vault.refresh({ force: true });
  const host = { managed: new Set([id]), dsAvailable: () => true, isManaged(s) { return this.managed.has(s); }, canOpen: () => true, async refresh() {}, workspaceList: () => [{ path: cwd, name: 'fake' }], paneFor(s) { return this.managed.has(s) ? { sid: s, pid: session.record.pid } : null; }, async openWindow() { throw new Error('must not reopen a live terminal'); }, async kill() {} };
  const runner = new MacOutbox({ vault, host, dshDir: dir, readyPollMs: 8, timeoutMs: 5000, noChangeTimeoutMs: 400, windowStartTimeoutMs: 800 });
  t.after(async () => { runner.shutdown(); clearTimeout(timer); await new Promise(r => server.close(r)); try { fs.unlinkSync(sock); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });
  assert.deepEqual(runner.interruptSupportMac(id), { available: true, reason: null });
  const first = runner.submit(id, '第一问：一个长任务'); await waitUntil(() => active && runner.stateFor(`mac:${id}`).state === 'running');
  runner.submit(id, '排队：暂停后先别发'); await waitUntil(() => runner.stateFor(`mac:${id}`).pending === 1);
  const paused = await runner.interruptMac(id);
  assert.equal(active, false); assert.equal(paused.outbox.state, 'paused'); assert.equal(paused.outbox.pending, 1); assert.deepEqual(paused.paused, { id: first.id, text: '第一问：一个长任务' });
  await vault.refresh({ force: true }); let c = vault.getConversation(id);
  assert.equal(c.live, true); assert.equal(c.status, 'idle'); assert.equal(c.lastError, 'interrupted');
  const notice = c.messages.find(m => m.role === 'notice'); assert.ok(notice && notice.content.includes('已暂停'));
  const tool = c.messages.find(m => m.role === 'tool'); assert.equal(tool.pending, false); assert.equal(tool.isError, true);
  await sleep(80); assert.deepEqual(prompts, ['第一问：一个长任务'], 'queued message is parked after pause');
  assert.equal(runner.stateFor(`mac:${id}`).state, 'paused'); assert.equal(runner.stateFor(`mac:${id}`).pending, 1);
  runner.resume(`mac:${id}`); await waitUntil(() => prompts.length === 2); assert.equal(prompts[1], '排队：暂停后先别发');
  await waitUntil(() => runner.stateFor(`mac:${id}`).state === 'done');
  c = vault.getConversation(id); assert.equal(c.messages.at(-1).content, '回复:排队：暂停后先别发'); assert.equal(c.lastError, null);
  // After the pause the same terminal accepts the next interrupted-or-not instruction normally.
  runner.submit(id, '再来一个长任务'); await waitUntil(() => prompts.length === 3 && active && runner.stateFor(`mac:${id}`).state === 'running');
  const again = await runner.interruptMac(id); assert.equal(again.outbox.state, 'paused'); assert.equal(active, false);
});

test('Older DeepSeek terminals without the interrupt RPC are paused through their active headless child and the unsupported code stays stable', async (t) => {
  const dir = fs.mkdtempSync(path.join('/tmp', 'cds-oldu-')); const cwd = path.join(dir, 'project'); fs.mkdirSync(cwd);
  const id = `session-${crypto.randomUUID()}`; const sock = dshSocketPath(id, dir);
  let session = new InteractiveDshSession({ id, cwd, dir, pid: process.pid }); let active = false;
  const server = await startDshControlServer({ sockPath: sock, onPrompt: () => { session.beginTurn('旧版终端任务'); active = true; } }); // no onInterrupt: behaves like a pre-update wrapper
  session.markLive('idle');
  const vault = new DshVault({ dir }); await vault.refresh({ force: true });
  const signalled = [];
  const host = { managed: new Set([id]), dsAvailable: () => true, isManaged(s) { return this.managed.has(s); }, canOpen: () => true, async refresh() {}, workspaceList: () => [{ path: cwd, name: 'fake' }], paneFor(s) { return this.managed.has(s) ? { sid: s, pid: session.record.pid } : null; }, async kill() {},
    async signalChild(pid, signal) { signalled.push({ pid, signal }); if (!active) return 0; session.interruptTurn(); session.endTurn(); active = false; return 1; } };
  const runner = new MacOutbox({ vault, host, dshDir: dir, readyPollMs: 8, timeoutMs: 5000, noChangeTimeoutMs: 400, windowStartTimeoutMs: 800 });
  t.after(async () => { runner.shutdown(); await new Promise(r => server.close(r)); try { fs.unlinkSync(sock); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });
  await assert.rejects(() => sendDshInterrupt({ sid: id, dir }), e => e.code === 'unsupported');
  await rejectsCode(() => runner.interruptMac(id), 'not_running', 409);
  const job = runner.submit(id, '旧版：长任务'); await waitUntil(() => active && runner.stateFor(`mac:${id}`).state === 'running');
  const paused = await runner.interruptMac(id);
  assert.deepEqual(signalled, [{ pid: process.pid, signal: 'SIGTERM' }]);
  assert.equal(paused.outbox.state, 'paused'); assert.deepEqual(paused.paused, { id: job.id, text: '旧版：长任务' }); assert.equal(active, false);
  await vault.refresh({ force: true }); const c = vault.getConversation(id); assert.equal(c.status, 'idle'); assert.equal(c.lastError, 'interrupted');
  // A wrapper whose socket is gone but which exposes no child fallback cannot be paused.
  await new Promise(r => server.close(r)); try { fs.unlinkSync(sock); } catch {}
  runner.held.clear(); delete host.signalChild;
  await rejectsCode(() => runner.interruptMac(id), 'unmanaged_window', 403);
});
