// Pure frontend logic extracted from app.js into public/assets/desk-logic.js.
// Loaded as a classic browser script (window.CadDeskLogic) and exercised here in a VM.
import test from 'node:test';
import assert from 'node:assert/strict';
// The file is a classic browser script; importing it as an ES module executes the
// same code in this realm and publishes the API on globalThis (no module/exports in ESM).
await import('../public/assets/desk-logic.js');
const L = globalThis.CadDeskLogic;

class MemoryStorage {
  constructor() { this.data = new Map(); this.failWrites = false; }
  getItem(k) { return this.data.has(k) ? this.data.get(k) : null; }
  setItem(k, v) { if (this.failWrites) { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; } this.data.set(k, String(v)); }
  removeItem(k) { this.data.delete(k); }
}

test('drafts persist per conversation with timestamps, survive reload, and prune only the oldest beyond the cap', () => {
  assert.equal(typeof L.loadDrafts, 'function');
  const s = new MemoryStorage();
  const drafts = new Map([['mac:a', '给 Mac 的长指令\n第二行'], ['win:cc:b', '  ']]);
  const at = new Map([['mac:a', 100], ['win:cc:b', 200]]);
  assert.equal(L.saveDrafts(s, drafts, at, 300), true);
  let got = L.loadDrafts(s);
  assert.deepEqual([...got.drafts], [['mac:a', '给 Mac 的长指令\n第二行'], ['win:cc:b', '  ']], 'whitespace-only drafts are still the user\'s text');
  assert.equal(got.at.get('mac:a'), 100);
  assert.equal(got.at.get('win:cc:b'), 200);
  // Clearing a draft and saving removes it from disk; a later reload cannot resurrect it.
  drafts.delete('mac:a');
  assert.equal(L.saveDrafts(s, drafts, at, 400), true);
  assert.deepEqual([...L.loadDrafts(s).drafts], [['win:cc:b', '  ']]);
  // Over the entry cap: the most recently touched drafts win.
  const many = new Map(), manyAt = new Map();
  for (let i = 0; i < 130; i++) { many.set(`mac:k${i}`, `草稿 ${i}`); manyAt.set(`mac:k${i}`, 1000 + i); }
  assert.equal(L.saveDrafts(s, many, manyAt, 9999), true);
  got = L.loadDrafts(s);
  assert.equal(got.drafts.size, L.LIMITS.MAX_DRAFTS);
  assert.ok(got.drafts.has('mac:k129') && got.drafts.has('mac:k30'));
  assert.ok(!got.drafts.has('mac:k0') && !got.drafts.has('mac:k29'));
  assert.equal(got.at.get('mac:k129'), 1129, 'timestamps are persisted, not replaced by save time');
});

test('draft persistence never throws on quota errors or corrupt/foreign storage', () => {
  const s = new MemoryStorage();
  s.data.set(L.STORAGE.drafts, '{not json');
  assert.deepEqual([...L.loadDrafts(s).drafts], []);
  s.data.set(L.STORAGE.drafts, JSON.stringify({ v: 1, items: { 'mac:ok': { text: '保留', updatedAt: 5 }, 'mac:bad': { text: 42 }, 'mac:empty': { text: '' } } }));
  assert.deepEqual([...L.loadDrafts(s).drafts], [['mac:ok', '保留']]);
  s.failWrites = true;
  assert.equal(L.saveDrafts(s, new Map([['mac:a', 'x']]), null, 1), false);
  assert.equal(s.failWrites, true);
  // Reading from a throwing storage also degrades to empty instead of breaking startup.
  const broken = { getItem() { throw new Error('SecurityError'); }, setItem() { throw new Error('SecurityError'); } };
  assert.deepEqual([...L.loadDrafts(broken).drafts], []);
  assert.equal(L.saveDrafts(broken, new Map([['mac:a', 'x']])), false);
  assert.deepEqual([...L.loadRestorable(broken)], []);
  assert.deepEqual([...L.loadSubmitted(broken)], []);
  assert.equal(L.saveRestorable(broken, new Map([['mac:a', ['x']]]), 1), false);
  assert.equal(L.saveSubmitted(broken, new Map([['mac:a', { id: 'j1', text: 'x' }]]), 1), false);
});

test('recalled and paused originals, and accepted-but-unconfirmed messages, persist across reloads', () => {
  const s = new MemoryStorage();
  const rest = new Map([['mac:a', ['被撤回的第一条', '被暂停的原文']], ['win:ds:c', ['Windows 暂存']]]);
  assert.equal(L.saveRestorable(s, rest, 1000), true);
  const gotR = L.loadRestorable(s);
  assert.deepEqual([...gotR], [...rest]);
  // Empty buckets are not written and malformed entries are dropped.
  assert.equal(L.saveRestorable(s, new Map([['mac:a', []], ['mac:b', ['ok', 5, '']]]), 2000), true);
  assert.deepEqual([...L.loadRestorable(s)], [['mac:b', ['ok']]]);

  const sub = new Map([['win:cc:c', [{ id: 'job-1', text: '已经受理但还没确认完成的原文' }]]]);
  assert.equal(L.saveSubmitted(s, sub, 3000), true);
  assert.deepEqual([...L.loadSubmitted(s)], [...sub]);
  assert.equal(L.saveSubmitted(s, new Map([['win:cc:c', [{ id: null, text: 'no id' }, { id: 'j2', text: '' }]]]), 4000), true);
  assert.deepEqual([...L.loadSubmitted(s)], [], 'entries without an id or text are never restored');
});

test('accepted-but-unconfirmed snapshots are kept per job: an older turn finishing or being restored never erases a newer one', () => {
  const s = new MemoryStorage();
  // Older single-object entries from the first release still load as a one-item list.
  s.data.set(L.STORAGE.submitted, JSON.stringify({ v: 1, items: { 'mac:old': { id: 'legacy-job', text: '旧版保存的原文' } } }));
  assert.deepEqual([...L.loadSubmitted(s)], [['mac:old', [{ id: 'legacy-job', text: '旧版保存的原文' }]]]);

  const map = new Map();
  assert.equal(L.rememberSubmitted(map, 'mac:a', { id: 'job-1', text: '第一份原文' }), true);
  assert.equal(L.rememberSubmitted(map, 'mac:a', { id: 'job-2', text: '第二份原文\n第二行' }), true);
  assert.deepEqual(map.get('mac:a').map(e => e.id), ['job-1', 'job-2']);
  assert.equal(L.saveSubmitted(s, map, 100), true);
  let loaded = L.loadSubmitted(s);
  assert.deepEqual(loaded.get('mac:a'), [{ id: 'job-1', text: '第一份原文' }, { id: 'job-2', text: '第二份原文\n第二行' }]);
  // job-1 completes (or is paused and restored) while job-2 is still unconfirmed.
  assert.deepEqual(L.consumeSubmitted(map, 'mac:a', 'job-1'), { id: 'job-1', text: '第一份原文' });
  assert.equal(L.submittedFor(map, 'mac:a', 'job-1'), null);
  assert.equal(L.submittedFor(map, 'mac:a', 'job-2').text, '第二份原文\n第二行');
  assert.equal(L.consumeSubmitted(map, 'mac:a', 'job-1'), null, 'a missing/already-consumed job is a no-op');
  assert.equal(L.saveSubmitted(s, map, 200), true);
  assert.deepEqual([...L.loadSubmitted(s)], [['mac:a', [{ id: 'job-2', text: '第二份原文\n第二行' }]]]);
  // Restoring job-2 consumes only it and removes the empty bucket.
  assert.equal(L.consumeSubmitted(map, 'mac:a', 'job-2').text, '第二份原文\n第二行');
  assert.equal(map.has('mac:a'), false);
  // Re-remembering the same job id replaces its text instead of duplicating it.
  L.rememberSubmitted(map, 'mac:a', { id: 'job-2', text: '第一次' });
  L.rememberSubmitted(map, 'mac:a', { id: 'job-3', text: '别的' });
  L.rememberSubmitted(map, 'mac:a', { id: 'job-2', text: '修正后的文字' });
  assert.deepEqual(map.get('mac:a').map(e => [e.id, e.text]), [['job-3', '别的'], ['job-2', '修正后的文字']]);
  // Malformed entries are refused without touching valid ones.
  assert.equal(L.rememberSubmitted(map, 'mac:a', { id: '', text: 'x' }), false);
  assert.equal(L.rememberSubmitted(map, 'mac:a', { id: 'x'.repeat(81), text: 'x' }), false);
  assert.equal(L.rememberSubmitted(map, 'mac:a', { id: 'job-4', text: '   ' }), false);
  assert.equal(L.rememberSubmitted(null, 'mac:a', { id: 'job-5', text: 'x' }), false);
  assert.deepEqual(map.get('mac:a').map(e => e.id), ['job-3', 'job-2']);
});

test('submitted snapshot storage stays bounded per conversation and in total without losing the newest entries', () => {
  const s = new MemoryStorage();
  const map = new Map();
  for (let i = 0; i < 12; i++) L.rememberSubmitted(map, 'mac:a', { id: `a-${i}`, text: `A ${i}` });
  assert.equal(map.get('mac:a').length, L.LIMITS.MAX_SUBMITTED_PER_KEY);
  assert.equal(map.get('mac:a')[0].id, 'a-4');
  L.rememberSubmitted(map, 'mac:b', { id: 'b-1', text: 'B 1' });
  for (let i = 0; i < 20; i++) L.rememberSubmitted(map, `mac:x${i}`, { id: `x-${i}`, text: `X ${i}` });
  L.rememberSubmitted(map, 'win:cc:c', { id: 'c-1', text: 'C 1' });
  assert.ok([...map.values()].reduce((n, list) => n + list.length, 0) > L.LIMITS.MAX_SUBMITTED, 'the in-memory map exceeded the storage cap');
  assert.equal(L.saveSubmitted(s, map, 1), true);
  const loaded = L.loadSubmitted(s);
  const total = [...loaded.values()].reduce((n, list) => n + list.length, 0);
  assert.equal(total, L.LIMITS.MAX_SUBMITTED);
  assert.equal(loaded.get('win:cc:c')[0].id, 'c-1', 'the newest snapshot survives the global cap');
  assert.deepEqual(loaded.get('mac:a').map(e => e.id), ['a-10', 'a-11'], 'only the oldest snapshots are dropped');
  // Foreign or malformed lists are dropped on load; the stored value is an array per conversation.
  s.data.set(L.STORAGE.submitted, JSON.stringify({ v: 1, items: { 'mac:a': [{ id: 'ok', text: '保留' }, { id: 'bad', text: 5 }, 42], 'mac:b': 'not-a-list', 'mac:c': [] } }));
  assert.deepEqual([...L.loadSubmitted(s)], [['mac:a', [{ id: 'ok', text: '保留' }]]]);
  assert.equal(L.saveSubmitted(broken(), map, 1), false);
});
function broken() { return { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } }; }

test('the status-bar recall button targets the newest parked message, never a newer instruction that is already running', () => {
  assert.equal(typeof L.recallTarget, 'function');
  // Pause happened, then a fresh instruction was submitted and is now running; two older messages are parked.
  const queue = [
    { id: 'held-a', state: 'waiting', held: true, canRecall: true, text: '暂存甲' },
    { id: 'held-b', state: 'waiting', held: true, canRecall: true, text: '暂存乙' },
    { id: 'fresh', state: 'running', held: false, canRecall: false, text: '暂停后新发的指令' },
  ];
  assert.equal(L.recallTarget(queue).id, 'held-b');
  // Only undelivered items whose backend explicitly marks them recallable are eligible.
  assert.equal(L.recallTarget([{ id: 'fresh', state: 'running', held: false, canRecall: true, text: '正在送入窗口' }]).id, 'fresh');
  assert.equal(L.recallTarget([{ id: 'running', state: 'running', canRecall: false, text: '已送进窗口' }]), null);
  assert.equal(L.recallTarget([{ id: 'old', state: 'waiting', canRecall: false }, { id: 'queued', state: 'queued', canRecall: true, held: false }]).id, 'queued');
  assert.equal(L.recallTarget([]), null);
  assert.equal(L.recallTarget(null), null);
});

test('taking a queued item back for editing fills an empty draft, or is kept beside an existing draft without overwriting it', () => {
  assert.equal(typeof L.placeForEdit, 'function');
  assert.deepEqual(L.placeForEdit({ draft: '', restorable: [], text: '取回编辑的原文\r\n第二行' }), { draft: '取回编辑的原文\n第二行', restorable: [], mode: 'editing' });
  const editingWithOlderOriginals = L.placeForEdit({ draft: '   ', restorable: ['早先的', '更早的原文'], text: '新取回' });
  assert.equal(editingWithOlderOriginals.mode, 'editing');
  assert.equal(editingWithOlderOriginals.draft, '新取回');
  assert.deepEqual(editingWithOlderOriginals.restorable, ['早先的', '更早的原文'], 'taking a new item into the composer never discards originals already kept for 放回原文');
  const kept = L.placeForEdit({ draft: '我正在写的草稿', restorable: ['早先的'], text: '取回的原文' });
  assert.equal(kept.mode, 'kept');
  assert.equal(kept.draft, '我正在写的草稿');
  assert.deepEqual(kept.restorable, ['早先的', '取回的原文']);
  const blank = L.placeForEdit({ draft: 'abc', restorable: [], text: ' \n ' });
  assert.equal(blank.mode, 'none'); assert.equal(blank.draft, 'abc');
});

const conv = (key, status, extra = {}) => ({ key, title: `会话${key}`, live: true, status, updatedAt: 100, ...extra });

test('status ranking puts windows waiting on a human choice first, then running, then idle, then closed', () => {
  assert.equal(typeof L.attentionRank, 'function');
  const list = [conv('closed', 'idle', { live: false }), conv('idle', 'idle'), conv('busy', 'busy'), conv('wait', 'waiting'), conv('ask', 'busy', { prompt: { kind: 'ask', question: '选哪个？' } })];
  const sorted = [...list].sort((a, b) => L.attentionRank(a) - L.attentionRank(b));
  assert.deepEqual(sorted.map(c => c.key), ['wait', 'ask', 'busy', 'idle', 'closed']);
  assert.deepEqual(L.needsYou(list).map(c => c.key).sort(), ['ask', 'wait']);
  assert.equal(L.needsYou([conv('x', 'idle'), conv('y', 'waiting', { live: false })]).length, 0);
  assert.equal(L.statusOf(conv('ask', 'busy', { prompt: { kind: 'ask' } })), 'waiting');
  assert.equal(L.statusOf({ key: 'idle-external', live: true, status: 'idle' }), 'idle');
  assert.equal(L.statusOf(null), 'idle');
});

test('attention transitions: waiting for a choice and finished turns are announced once; initial load is silent', () => {
  assert.equal(typeof L.buildAttention, 'function');
  // First observation only records a baseline.
  let r = L.buildAttention([conv('a', 'busy'), conv('b', 'waiting'), conv('c', 'idle')], new Map(), { now: 10 });
  assert.deepEqual(r.events, []);
  assert.equal(r.states.get('a'), 'busy'); assert.equal(r.states.get('b'), 'waiting');
  // Next poll: nothing changed → no repeat notification.
  r = L.buildAttention([conv('a', 'busy'), conv('b', 'waiting'), conv('c', 'idle')], r.states, { now: 20 });
  assert.deepEqual(r.events, []);
  // a asks a question; c starts running. Only the question is notified.
  r = L.buildAttention([conv('a', 'waiting', { prompt: { kind: 'ask', question: '用 A 还是 B？' } }), conv('b', 'waiting'), conv('c', 'busy')], r.states, { now: 30 });
  assert.deepEqual(r.events.map(e => [e.type, e.key]), [['waiting', 'a']]);
  assert.equal(r.events[0].question, '用 A 还是 B？');
  assert.equal(r.events[0].title, '会话a');
  // Still waiting on the next poll → still only once.
  const r2 = L.buildAttention([conv('a', 'waiting'), conv('b', 'waiting'), conv('c', 'busy')], r.states, { now: 40 });
  assert.deepEqual(r2.events, []);
  // c finishes → done. b was answered elsewhere and idle → no done/error claim for b.
  r = L.buildAttention([conv('a', 'waiting'), conv('b', 'idle'), conv('c', 'idle')], r.states, { now: 50 });
  assert.deepEqual(r.events.map(e => [e.type, e.key]), [['done', 'c']]);
  // a's waiting menu was answered then it ran and finished: waiting→busy→idle yields only done at the end.
  r = L.buildAttention([conv('a', 'waiting'), conv('b', 'idle'), conv('c', 'idle')], r.states, { now: 60 });
  r = L.buildAttention([conv('a', 'busy'), conv('b', 'idle'), conv('c', 'idle')], r.states, { now: 70 });
  assert.deepEqual(r.events, []);
  r = L.buildAttention([conv('a', 'idle'), conv('b', 'idle'), conv('c', 'idle')], r.states, { now: 80 });
  assert.deepEqual(r.events.map(e => [e.type, e.key]), [['done', 'a']]);
  // A brand-new window that is already waiting is baseline, not a transition.
  r = L.buildAttention([conv('a', 'idle'), conv('b', 'idle'), conv('c', 'idle'), conv('new', 'waiting')], r.states, { now: 90 });
  assert.deepEqual(r.events, []);
  assert.equal(r.states.get('new'), 'waiting');
});

test('a running or waiting window that closes or disappears is reported as stopped, while idle windows closing is not', () => {
  let r = L.buildAttention([conv('a', 'busy'), conv('b', 'waiting'), conv('c', 'idle'), conv('d', 'busy')], new Map(), { now: 1 });
  // a closed (still listed, not live), b vanished from the list, c idle closed, d still running.
  r = L.buildAttention([conv('a', 'idle', { live: false }), conv('c', 'idle', { live: false }), conv('d', 'busy')], r.states, { now: 2 });
  assert.deepEqual(r.events.map(e => [e.type, e.key]).sort(), [['error', 'a'], ['error', 'b']]);
  assert.ok(r.events.every(e => e.at === 2));
  // No repeated error for the same disappearance.
  r = L.buildAttention([conv('a', 'idle', { live: false }), conv('c', 'idle', { live: false }), conv('d', 'busy')], r.states, { now: 3 });
  assert.deepEqual(r.events, []);
  // d finishes normally, then its idle window is closed: the completion is announced once and the close is silent.
  r = L.buildAttention([conv('d', 'idle')], r.states, { now: 4 });
  assert.deepEqual(r.events.map(e => [e.type, e.key]), [['done', 'd']]);
  r = L.buildAttention([conv('d', 'idle', { live: false })], r.states, { now: 5 });
  assert.deepEqual(r.events, []);
  // Malformed rows never crash a poll.
  assert.deepEqual(L.buildAttention([null, { status: 'busy' }], r.states, { now: 6 }).events, []);
});

test('notification copy is plain language with a stable per-kind tag and a safe preview', () => {
  assert.equal(typeof L.describeEvent, 'function');
  const ask = L.describeEvent({ type: 'waiting', key: 'mac:a', title: '整理桌面', question: '要删除这 3 个文件吗？' });
  assert.match(ask.title, /^需要你选择 · 整理桌面$/);
  assert.equal(ask.body, '要删除这 3 个文件吗？');
  assert.equal(ask.tag, 'cad-wait:mac:a');
  const genericAsk = L.describeEvent({ type: 'waiting', key: 'win:cc:b', title: '长标题'.repeat(30) });
  assert.match(genericAsk.body, /等你/);
  assert.ok(Array.from(genericAsk.title).length < 60, 'long titles are clipped for notification headers');
  const longQ = L.describeEvent({ type: 'waiting', key: 'k', title: 't', question: '问'.repeat(400) });
  assert.ok(Array.from(longQ.body).length <= 140);
  const done = L.describeEvent({ type: 'done', key: 'mac:a', title: '修好了' });
  assert.match(done.title, /完成/); assert.equal(done.tag, 'cad-done:mac:a'); assert.ok(done.short);
  const err = L.describeEvent({ type: 'error', key: 'mac:a', title: '修好了' });
  assert.match(err.title, /停/); assert.equal(err.tag, 'cad-stopped:mac:a'); assert.match(err.body, /没有完成|可能/);
  const unknown = L.describeEvent({ type: 'weird', key: 'k' });
  assert.ok(unknown && typeof unknown.title === 'string');
});
