// P0 trust fixes for the window outbox: never close a window while a human
// choice is pending, and survive a backend restart without losing or duplicating
// undelivered phone messages.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { MacOutbox, OutboxError } from '../src/runner.mjs';

const sleep = (ms = 12) => new Promise(r => setTimeout(r, ms));
async function waitUntil(fn, ms = 2500, what = 'condition') { const t = performance.now(); while (!fn()) { if (performance.now() - t > ms) throw new Error(`timed out waiting for ${what}`); await sleep(6); } }
async function rejectsCode(fn, code, status) { await assert.rejects(async () => fn(), e => { assert.ok(e instanceof OutboxError, String(e)); assert.equal(e.code, code); if (status) assert.equal(e.status, status); return true; }); }

function makeVault(seeds) {
  const convs = new Map(); let seq = 0;
  for (const c of seeds) convs.set(c.id, { title: c.id, messages: [{ role: 'user', content: 'seed question' }, { role: 'assistant', content: 'seed answer' }], version: 'v0', live: false, status: 'closed', pid: null, automated: false, cwd: '/tmp', ...c });
  const bump = (c) => { c.version = `v${++seq}-${c.messages.length}`; };
  return {
    convs,
    getConversation(id) { const c = convs.get(id); return c ? { ...c, messages: c.messages.map(m => ({ ...m })) } : null; },
    async refresh() {},
    setIdle(id, reply) { const c = convs.get(id); if (reply != null) c.messages.push({ role: 'assistant', content: reply }); c.status = 'idle'; bump(c); },
    setStatus(id, status) { const c = convs.get(id); c.status = status; bump(c); },
    injectText(id, text) { const c = convs.get(id); c.messages.push({ role: 'user', content: text }); c.status = 'busy'; bump(c); },
  };
}
function makeHost(vault) {
  const host = { managed: new Set(), sends: [], opened: [], killed: [], interrupted: [], canOpen: () => true, isManaged: (sid) => host.managed.has(sid), async refresh() {}, workspaceList: () => [{ path: '/tmp', name: 'tmp' }], paneFor: (sid) => host.managed.has(sid) ? { sid, pid: vault.convs.get(sid)?.pid } : null };
  host.openWindow = async ({ cwd, resumeSid, show } = {}) => {
    const sid = resumeSid || `new-${host.opened.length + 1}`;
    host.opened.push({ cwd, resumeSid, sid, show });
    vault.convs.set(sid, { title: sid, messages: [], version: 'v-new', live: true, status: 'idle', pid: 7000 + host.opened.length, automated: false, cwd });
    host.managed.add(sid); return { id: sid, cwd, shown: true };
  };
  host.sendText = async (sid, text) => { host.sends.push({ sid, text }); vault.injectText(sid, text); };
  host.kill = async (sid) => { host.killed.push(sid); host.managed.delete(sid); };
  host.interruptManaged = async (sid) => { if (!host.managed.has(sid)) throw new Error('unmanaged'); host.interrupted.push(sid); };
  return host;
}
function makeRunner(vault, host, opts = {}) {
  return new MacOutbox({ vault, host, remote: null, readyPollMs: 7, winPollMs: 7, timeoutMs: 4000, noChangeTimeoutMs: 70, windowStartTimeoutMs: 500, keepFinishedMs: 60000, maxConcurrent: 2, ...opts });
}
function stateFileFor(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cad-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, file: path.join(dir, 'outbox-state.json') };
}

test('closeWindow refuses a managed window that is waiting for the person to answer, and still closes it once idle', async (t) => {
  const vault = makeVault([{ id: 's1', live: true, status: 'waiting', pid: 11 }]);
  const host = makeHost(vault); host.managed.add('s1');
  const runner = makeRunner(vault, host); t.after(() => runner.shutdown());
  await rejectsCode(() => runner.closeWindow('s1'), 'window_busy', 409);
  assert.deepEqual(host.killed, [], 'a window waiting on a human choice is never killed');
  assert.equal(host.managed.has('s1'), true);
  vault.setStatus('s1', 'busy');
  await rejectsCode(() => runner.closeWindow('s1'), 'window_busy', 409);
  assert.deepEqual(host.killed, []);
  vault.setStatus('s1', 'idle');
  assert.deepEqual(await runner.closeWindow('s1'), { id: 's1' });
  assert.deepEqual(host.killed, ['s1']);
});

test('explicit manual close may interrupt a busy window, returns every phone original, and never auto-reopens it', async (t) => {
  const vault = makeVault([{ id: 's1', live: true, status: 'idle', pid: 81 }, { id: 'auto', live: true, status: 'idle', pid: 82, automated: true }]);
  const host = makeHost(vault); host.managed.add('s1'); host.managed.add('auto');
  const runner = makeRunner(vault, host); t.after(() => runner.shutdown());
  const firstText = '已经交给窗口、正在执行的第一条', secondText = '还在排队、尚未送出的第二条', thirdText = '排在最后、尚未送出的第三条';
  const a = runner.submit('s1', firstText);
  await waitUntil(() => host.sends.length === 1 && runner.stateFor('mac:s1').state === 'running', 2000, 'first running');
  const b = runner.submit('s1', secondText), c = runner.submit('s1', thirdText);
  assert.equal(runner.stateFor('mac:s1').id, a.id); assert.equal(runner.stateFor('mac:s1').pending, 2);
  // Without the explicit force flag the ordinary guard still refuses to touch work.
  await rejectsCode(() => runner.closeWindow('s1'), 'window_busy', 409);
  assert.deepEqual(host.killed, []);
  const result = await runner.closeWindow('s1', { force: true });
  assert.equal(result.id, 's1');
  assert.deepEqual(result.released, [
    { id: a.id, text: firstText, outcome: 'interrupted' },
    { id: b.enqueuedId, text: secondText, outcome: 'recalled' },
    { id: c.enqueuedId, text: thirdText, outcome: 'recalled' },
  ], 'the running prompt and every undelivered follow-up come back to the owner in order');
  assert.deepEqual(result.outbox, { id: a.id, state: 'error', createdAt: result.outbox.createdAt, startedAt: result.outbox.startedAt, pending: 0, error: 'terminated' });
  assert.deepEqual(host.killed, ['s1']); assert.equal(host.managed.has('s1'), false);
  assert.deepEqual(runner.queueFor('mac:s1'), []);
  assert.equal(runner.jobs.some(j => j.key === 'mac:s1' && ['queued', 'waiting', 'running'].includes(j.state)), false);
  await sleep(70);
  assert.equal(host.sends.length, 1, 'nothing is resent and no queued follow-up reopens the closed window');
  assert.equal(host.opened.length, 0);
  // Force never overrides ownership boundaries.
  await rejectsCode(() => runner.closeWindow('auto', { force: true }), 'read_only_session', 403);
  assert.deepEqual(host.killed, ['s1']); assert.equal(host.managed.has('auto'), true);
});

test('queued phone messages survive a backend restart and are delivered once when the window becomes free', async (t) => {
  const { file } = stateFileFor(t);
  const vault = makeVault([{ id: 's1', live: true, status: 'busy', pid: 21 }]);
  const host = makeHost(vault); host.managed.add('s1');
  const first = makeRunner(vault, host, { stateFile: file }); t.after(() => first.shutdown());
  const queued = first.submit('s1', '重启后也要送达：第一步');
  await waitUntil(() => first.stateFor('mac:s1').state === 'waiting' && first.queueFor('mac:s1').length === 1, 2000, 'waiting');
  first.shutdown();
  assert.equal(host.sends.length, 0, 'nothing was handed to the busy window before restart');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'queue file is private to the owner');

  // A new process starts while the window is still busy.
  const second = makeRunner(vault, host, { stateFile: file }); t.after(() => second.shutdown());
  await waitUntil(() => second.stateFor('mac:s1')?.state === 'waiting', 2000, 'restored waiting');
  let view = second.queueFor('mac:s1');
  assert.deepEqual(view.map(q => [q.id, q.text, q.state, q.canRecall]), [[queued.id, '重启后也要送达：第一步', 'waiting', true]]);
  assert.ok(!JSON.stringify(second.stateFor('mac:s1')).includes('重启后也要送达'));
  await sleep(60);
  assert.equal(host.sends.length, 0, 'a busy window is still left alone after restart');

  vault.setIdle('s1', '上一轮完成了');
  await waitUntil(() => host.sends.length === 1, 2000, 'delivery after restart');
  assert.deepEqual(host.sends[0], { sid: 's1', text: '重启后也要送达：第一步' });
  assert.equal(second.stateFor('mac:s1').state, 'running');
  vault.setIdle('s1', '收到并完成');
  await waitUntil(() => second.stateFor('mac:s1').state === 'done', 2000, 'done');
  await sleep(60);
  assert.equal(host.sends.length, 1, 'never delivered twice');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(raw.jobs, [], 'finished jobs leave no text behind on disk');
});

test('messages parked by pause stay parked across a restart until the owner explicitly resumes', async (t) => {
  const { file } = stateFileFor(t);
  const vault = makeVault([{ id: 's1', live: true, status: 'idle', pid: 31 }]);
  const host = makeHost(vault); host.managed.add('s1');
  const first = makeRunner(vault, host, { stateFile: file }); t.after(() => first.shutdown());
  first.submit('s1', '第一轮：跑一个很长的任务');
  await waitUntil(() => host.sends.length === 1 && first.stateFor('mac:s1').state === 'running', 2000, 'first running');
  first.submit('s1', '暂存：等主人点头再发'); first.submit('s1', '暂存：第二条也等着');
  await waitUntil(() => first.queueFor('mac:s1').length === 3 && first.stateFor('mac:s1').pending === 2, 2000, 'queued behind running');
  const paused = await first.interruptMac('s1');
  assert.equal(paused.outbox.state, 'paused'); assert.equal(paused.outbox.pending, 2); assert.equal(paused.paused.text, '第一轮：跑一个很长的任务');
  assert.ok(first.held.get('mac:s1')?.size === 2);
  first.shutdown();
  vault.setIdle('s1'); // the interrupted turn is over; the window is free again
  await sleep(40);
  assert.equal(host.sends.length, 1);

  const second = makeRunner(vault, host, { stateFile: file }); t.after(() => second.shutdown());
  await sleep(90);
  assert.equal(host.sends.length, 1, 'parked messages are NOT auto-released by a restart');
  const snap = second.stateFor('mac:s1');
  assert.equal(snap.state, 'paused'); assert.equal(snap.pending, 2); assert.equal(snap.held, true);
  view: {
    const view = second.queueFor('mac:s1');
    assert.deepEqual(view.map(q => [q.text, q.held, q.canRecall]), [['暂存：等主人点头再发', true, true], ['暂存：第二条也等着', true, true]]);
  }
  // Withdrawing one parked message by id survives and leaves the other parked.
  const withdrawn = second.recall('mac:s1', second.queueFor('mac:s1')[0].id);
  assert.equal(withdrawn.text, '暂存：等主人点头再发');
  second.resume('mac:s1');
  await waitUntil(() => host.sends.length === 2, 2000, 'resume sends the remaining parked message');
  assert.deepEqual(host.sends[1], { sid: 's1', text: '暂存：第二条也等着' });
  vault.setIdle('s1', '第二轮完成');
  await waitUntil(() => second.stateFor('mac:s1').state === 'done', 2000, 'done');
  await sleep(50);
  assert.equal(host.sends.length, 2, 'the withdrawn message and the pre-restart turn were never re-sent');
});

test('a turn that was already being handed to a window when the backend stopped is reported, never auto-resent', async (t) => {
  const { file } = stateFileFor(t);
  const vault = makeVault([{ id: 's1', live: true, status: 'idle', pid: 41 }]);
  const host = makeHost(vault); host.managed.add('s1');
  let releaseReply;
  const first = makeRunner(vault, host, { stateFile: file });
  const sent = first.submit('s1', '已经送进窗口、结果未知的那一轮');
  await waitUntil(() => host.sends.length === 1 && first.stateFor('mac:s1').state === 'running', 2000, 'running');
  first.shutdown(); // crash-like: no graceful finish of the running turn

  const second = makeRunner(vault, host, { stateFile: file }); t.after(() => second.shutdown());
  await sleep(100);
  assert.equal(host.sends.length, 1, 'the possibly delivered prompt is never injected again');
  const snap = second.stateFor('mac:s1');
  assert.equal(snap.id, sent.id); assert.equal(snap.state, 'error'); assert.equal(snap.error, 'service_restarted'); assert.equal(snap.pending, 0);
  assert.ok(!JSON.stringify(snap).includes('结果未知'), 'status snapshot never carries prompt text');
  assert.deepEqual(second.queueFor('mac:s1'), []);
  // It is terminal: cannot be recalled as if it were pending.
  await rejectsCode(() => second.recall('mac:s1', sent.id), 'not_recallable', 409);
  // The outcome stays visible for the owner (and for another restart) without resending.
  second.shutdown();
  const third = makeRunner(vault, host, { stateFile: file }); t.after(() => third.shutdown());
  await sleep(60);
  assert.equal(host.sends.length, 1);
  assert.equal(third.stateFor('mac:s1').error, 'service_restarted');
  // New work after acknowledging the uncertainty still runs normally.
  third.resume('mac:s1');
  vault.setIdle('s1', '后续回复');
  const acceptedAgain = third.submit('s1', '重新确认后再发的新指令');
  // The superseded uncertainty notice is retired immediately; only the newly accepted turn remains.
  assert.equal(third.jobs.length, 1);
  assert.equal(third.jobs[0].id, acceptedAgain.enqueuedId);
  assert.notEqual(acceptedAgain.enqueuedId, sent.id);
  await waitUntil(() => host.sends.length === 2, 2000, 'new job delivered');
  assert.equal(host.sends[1].text, '重新确认后再发的新指令');
  assert.equal(third.jobs.length, 1);
  vault.setIdle('s1', '完成');
  await waitUntil(() => third.stateFor('mac:s1').state === 'done', 2000, 'done');
});

test('a corrupt or foreign state file is ignored safely and a missing one starts clean', async (t) => {
  const { dir, file } = stateFileFor(t);
  for (const bad of ['not json {', 'null', '[]', '{"version":99,"jobs":[{"state":"queued"}]}']) {
    fs.writeFileSync(file, bad, { mode: 0o600 });
    const vault = makeVault([{ id: 's1' }]); const host = makeHost(vault);
    const runner = makeRunner(vault, host, { stateFile: file });
    assert.equal(runner.stateFor('mac:s1'), null);
    assert.deepEqual(runner.queueFor('mac:s1'), []);
    runner.shutdown();
  }
  // Structurally valid envelope but malformed jobs are skipped, good ones kept.
  fs.writeFileSync(file, JSON.stringify({ version: 1, held: ['ghost', 'good'], jobs: [
    { id: 'bad', key: 'mac:x', platform: 'mac', kind: 'cc', sid: 'x', text: 42, state: 'waiting' },
    { id: 'good', key: 'win:cc:w1', platform: 'win', kind: 'cc', sid: 'w1', text: '保留', state: 'error', error: 'service_restarted', createdAt: 1, endedAt: Date.now() },
    { id: 'ghost', key: 'mac:ghost', state: 'running', text: '状态可疑' },
  ] }), { mode: 0o600 });
  const vault = makeVault([{ id: 'w1' }]); const host = makeHost(vault);
  const runner = makeRunner(vault, host, { stateFile: file }); t.after(() => runner.shutdown());
  assert.equal(runner.jobs.length, 1);
  assert.equal(runner.jobs[0].id, 'good');
  assert.ok(!runner.held.has('win:cc:w1'));
  assert.equal(runner.stateFor('win:cc:w1').error, 'service_restarted');
  assert.equal(fs.existsSync(path.join(dir, 'outbox-state.json.tmp')), false);
});

test('an outcome-unknown notice stays until the person acts on it and never keeps the original prompt on disk', async (t) => {
  const { file } = stateFileFor(t);
  const vault = makeVault([{ id: 's1', live: true, status: 'idle', pid: 51 }, { id: 's2', live: true, status: 'idle', pid: 52 }]);
  const host = makeHost(vault); host.managed.add('s1'); host.managed.add('s2');
  const first = makeRunner(vault, host, { stateFile: file });
  const sent = first.submit('s1', '这一段原文只应该留在我的浏览器里');
  await waitUntil(() => host.sends.length === 1 && first.stateFor('mac:s1').state === 'running', 2000, 'running');
  // While actively running the text is needed only in memory; even the pre-injection snapshot must not retain it.
  let onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(onDisk.jobs[0].state, 'running');
  assert.equal(onDisk.jobs[0].text, '', 'an in-flight prompt is not written back to disk in plain text');
  first.shutdown();

  const second = makeRunner(vault, host, { stateFile: file, keepFinishedMs: 25 }); t.after(() => second.shutdown());
  onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(onDisk.jobs[0].id, sent.id); assert.equal(onDisk.jobs[0].state, 'error'); assert.equal(onDisk.jobs[0].error, 'service_restarted');
  assert.equal(onDisk.jobs[0].text, '', 'the recovered notice carries no prompt text');
  assert.ok(!JSON.stringify(onDisk).includes('这一段原文'));
  assert.equal(second.stateFor('mac:s1').error, 'service_restarted');

  // Let the normal finished-job window expire, then finish unrelated work so pruning and persistence definitely run.
  await sleep(45);
  second.submit('s2', '另一个会话的正常指令');
  await waitUntil(() => host.sends.length === 2, 2000, 'second session delivered');
  vault.setIdle('s2', '完成');
  await waitUntil(() => second.stateFor('mac:s2').state === 'done', 2000, 'second session done');
  await sleep(45);
  second._prune(); second._persistNow();
  assert.equal(second.stateFor('mac:s1').state, 'error', 'the notice is not aged out like a normal completed job');
  assert.equal(second.stateFor('mac:s1').error, 'service_restarted');
  assert.equal(second.stateFor('mac:s1').id, sent.id);
  onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(onDisk.jobs.some(j => j.id === sent.id && j.state === 'error' && j.error === 'service_restarted' && j.text === ''), 'still on disk for another restart');
  assert.ok(!onDisk.jobs.some(j => j.id === sent.id && j.text), 'no original prompt on disk');
  assert.equal(host.sends.filter(s => s.text.includes('原文只应该')).length, 1, 'still never auto-resent');

  // Starting new work in that conversation is an explicit acknowledgement; it also retires the old notice.
  // By now the window has finished the uncertain turn, so new work can actually be handed over.
  vault.setIdle('s1', '窗口已完成');
  const acknowledged = second.submit('s1', '确认后再发的新指令');
  assert.equal(acknowledged.state, 'queued');
  assert.match(acknowledged.enqueuedId, /^[0-9a-f-]{36}$/);
  assert.notEqual(acknowledged.enqueuedId, sent.id);
  assert.equal(second.stateFor('mac:s1').id, acknowledged.enqueuedId);
  await waitUntil(() => second.stateFor('mac:s1').state === 'running', 2000, 'new s1 job running');
  await waitUntil(() => host.sends.length === 3, 2000, 'new s1 job delivered');
  vault.setIdle('s1', '新回复'); vault.setIdle('s2', '再次空闲');
  await waitUntil(() => second.stateFor('mac:s1').state === 'done', 2000, 'new s1 done');
  assert.equal(second.jobs.some(j => j.id === sent.id), false, 'the superseded notice is gone from memory');
  await sleep(35);
  second._prune(); second._persistNow();
  onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(onDisk.jobs.some(j => j.id === sent.id), false);
  assert.ok(!fs.existsSync(`${file}.${process.pid}.tmp`), 'atomic write leaves no temporary file behind');
});

test('after restart, queued turns behind an uncertain one wait for acknowledgement and then run in order exactly once', async (t) => {
  const { file } = stateFileFor(t);
  const vault = makeVault([{ id: 's1', live: true, status: 'idle', pid: 61 }]);
  const host = makeHost(vault); host.managed.add('s1');
  const first = makeRunner(vault, host, { stateFile: file });
  const a = first.submit('s1', '第一轮：重启前已经交给窗口的原文');
  await waitUntil(() => host.sends.length === 1 && first.stateFor('mac:s1').state === 'running', 2000, 'first running');
  const b = first.submit('s1', '第二轮：重启前还在排队、尚未送出的原文');
  assert.equal(b.id, a.id, 'the moving turn is still the reported outbox job');
  assert.notEqual(b.enqueuedId, a.id, 'the accepted but still-queued turn has its own id');
  assert.equal(b.pending, 1);
  let onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  const diskA = onDisk.jobs.find(j => j.id === a.id), diskB = onDisk.jobs.find(j => j.id === b.enqueuedId);
  assert.equal(diskA.state, 'running'); assert.equal(diskA.text, '', 'in-flight prompt is never stored on disk');
  assert.equal(diskB.state, 'queued'); assert.equal(diskB.text, '第二轮：重启前还在排队、尚未送出的原文', 'undelivered turn stays durable');
  first.shutdown();

  const second = makeRunner(vault, host, { stateFile: file, keepFinishedMs: 25 }); t.after(() => second.shutdown());
  await sleep(150);
  assert.equal(host.sends.length, 1, 'the queued follow-up must not run behind the person while the earlier outcome is unknown');
  const snap = second.stateFor('mac:s1');
  assert.equal(snap.id, a.id); assert.equal(snap.state, 'error'); assert.equal(snap.error, 'service_restarted');
  const q = second.queueFor('mac:s1');
  assert.ok(q.some(j => j.id === b.enqueuedId && j.state === 'queued' && j.text === '第二轮：重启前还在排队、尚未送出的原文'), 'the follow-up is still queued, not lost or marked sent');
  await sleep(40);
  onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(onDisk.jobs.some(j => j.id === a.id && j.state === 'error' && j.error === 'service_restarted' && j.text === ''));
  assert.ok(onDisk.jobs.some(j => j.id === b.enqueuedId && j.state === 'queued' && j.text === '第二轮：重启前还在排队、尚未送出的原文'));

  // Sending new work is the acknowledgement: the notice is retired and earlier queued work resumes ahead of it.
  // The window has finished the uncertain turn by now, so the restored follow-up can be handed over.
  vault.setIdle('s1', '第一轮其实已在窗口里完成');
  const c = second.submit('s1', '第三轮：确认后新发的指令');
  assert.equal(c.id, b.enqueuedId, 'restored follow-up is first in line');
  assert.equal(c.state, 'queued');
  assert.equal(c.pending, 2);
  assert.equal(second.jobs.some(j => j.id === a.id), false, 'notice retired on acknowledgement');
  await waitUntil(() => host.sends.length === 2 && second.stateFor('mac:s1').id === b.enqueuedId && second.stateFor('mac:s1').state === 'running', 2000, 'restored second turn delivered');
  assert.equal(host.sends[1].text, '第二轮：重启前还在排队、尚未送出的原文');
  vault.setIdle('s1', '第二轮完成');
  await waitUntil(() => host.sends.length === 3 && second.stateFor('mac:s1').id === c.enqueuedId && second.stateFor('mac:s1').state === 'running', 2000, 'new third turn delivered');
  assert.equal(host.sends[2].text, '第三轮：确认后新发的指令');
  vault.setIdle('s1', '第三轮完成');
  await waitUntil(() => second.stateFor('mac:s1').id === c.enqueuedId && second.stateFor('mac:s1').state === 'done', 2000, 'done');
  await sleep(60);
  assert.deepEqual(host.sends.map(x => x.text), ['第一轮：重启前已经交给窗口的原文', '第二轮：重启前还在排队、尚未送出的原文', '第三轮：确认后新发的指令'], 'each accepted turn is delivered once, in order; the uncertain one never again');
});

test('a busy desk cannot age out or evict an unresolved restart notice; only ordinary finished history is bounded', async (t) => {
  const { file } = stateFileFor(t);
  const vault = makeVault([{ id: 's1', live: true, status: 'idle', pid: 71 }, { id: 's2', live: true, status: 'idle', pid: 72 }, { id: 's3', live: true, status: 'idle', pid: 73 }]);
  const host = makeHost(vault); for (const id of ['s1', 's2', 's3']) host.managed.add(id);
  const first = makeRunner(vault, host, { stateFile: file });
  const sent = first.submit('s1', '结果未知的那一轮不能在忙碌后被挤掉');
  await waitUntil(() => host.sends.length === 1 && first.stateFor('mac:s1').state === 'running', 2000, 'running');
  first.shutdown();
  const second = makeRunner(vault, host, { stateFile: file, maxJobs: 2, keepFinishedMs: 60000 }); t.after(() => second.shutdown());
  assert.equal(second.stateFor('mac:s1').error, 'service_restarted');
  let lastId = null;
  for (const [sid, text] of [['s2', '另一会话正常完成的第二轮'], ['s3', '第三个会话正常完成的第三轮']]) {
    lastId = second.submit(sid, text).enqueuedId;
    await waitUntil(() => host.sends.some(s => s.text === text), 2000, sid + ' delivered');
    vault.setIdle(sid, '正常回复');
    await waitUntil(() => second.stateFor('mac:' + sid).state === 'done', 2000, sid + ' done');
    await sleep(25);
  }
  second._prune();
  assert.equal(second.jobs.length, 2, 'ordinary terminal history is still bounded by maxJobs');
  const notice = second.stateFor('mac:s1');
  assert.equal(notice.id, sent.id); assert.equal(notice.state, 'error'); assert.equal(notice.error, 'service_restarted');
  assert.equal(second.jobs.some(j => j.id === sent.id), true, 'recovery notice outlives newer ordinary completions');
  assert.equal(second.jobs.some(j => j.id === lastId), true, 'newest ordinary outcome is kept alongside the notice');
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(onDisk.jobs.map(j => [j.id, j.state, j.error, j.text]), [[sent.id, 'error', 'service_restarted', '']]);
});

test('Windows queued messages are also persisted and delivered once after restart', async (t) => {
  const { file } = stateFileFor(t);
  class FakeWindows {
    constructor() { this.conv = { source: 'win', cwd: 'C:\\proj', messages: [], version: 'wv0', live: true, status: 'busy', kind: 'cc', id: 'w1', title: 'Win', stats: null }; this.details = new Map([['win:cc:w1', { conv: this.conv }]]); this.sent = []; }
    listMeta() { return [this.conv]; }
    async refreshLists() {}
    async getConversation() { return { ...this.conv, messages: this.conv.messages.map(m => ({ ...m })) }; }
    async sendInput(kind, sid, text) { this.sent.push({ kind, sid, text }); this.conv.messages.push({ role: 'user', content: text }); this.conv.status = 'busy'; this.conv.version = `wv${this.sent.length}`; return { ok: true }; }
    reply(text) { this.conv.messages.push({ role: 'assistant', content: text }); this.conv.status = 'idle'; this.conv.version = `wv-reply-${text}`; }
  }
  const vault = makeVault([{ id: 's1' }]); const host = makeHost(vault); const remote = new FakeWindows();
  const first = makeRunner(vault, host, { stateFile: file, remote });
  first.submitWindows('cc', 'w1', 'Windows 排队指令');
  await waitUntil(() => first.stateFor('win:cc:w1').state === 'waiting', 2000, 'win waiting');
  first.shutdown();
  remote.conv.status = 'idle'; remote.conv.version = 'wv-free';
  const second = makeRunner(vault, host, { stateFile: file, remote }); t.after(() => second.shutdown());
  await waitUntil(() => remote.sent.length === 1, 2000, 'win delivery after restart');
  assert.deepEqual(remote.sent[0], { kind: 'cc', sid: 'w1', text: 'Windows 排队指令' });
  remote.reply('好了');
  await waitUntil(() => second.stateFor('win:cc:w1').state === 'done', 2000, 'win done');
  await sleep(50);
  assert.equal(remote.sent.length, 1);
});
