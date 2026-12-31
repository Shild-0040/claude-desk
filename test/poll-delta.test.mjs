import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { PollDeltaTracker, messageFingerprint } from '../src/poll-delta.mjs';
import { LocalVault } from '../src/local-store.mjs';
import { createDesk } from '../src/server.mjs';
import { hashPasscode } from '../src/auth.mjs';

await import('../public/assets/desk-logic.js');
const L = globalThis.CadDeskLogic;

// ───────────────────────────── pure tracker ─────────────────────────────

const msg = (role, extra = {}) => ({ role, content: '', ts: 1, ...extra });

test('PollDeltaTracker reports only the messages that changed since the client version', () => {
  const t = new PollDeltaTracker();
  const key = 'mac:s1';
  const v1 = [msg('user', { content: '你好' }), msg('assistant', { content: '先看看', model: 'm' }), msg('tool', { id: 't1', name: 'Bash', input: { command: 'ls' }, output: '', images: [], pending: true, isError: false })];

  // No earlier version known: caller must send a complete payload. Recording still happens.
  assert.equal(t.changedSince(key, '1:100', v1, undefined), null);
  assert.equal(t.changedSince(key, '1:100', v1, 'unknown'), null);

  // Nothing visible changed under a new version (e.g. telemetry was appended): empty change set.
  assert.deepEqual(t.changedSince(key, '2:200', v1, '1:100'), []);

  // An assistant bubble grows and a new message is appended; the pending tool is untouched.
  const v3 = [...v1.slice(0, 2), { ...v1[2] }, msg('assistant', { content: '处理中', model: 'm' })];
  v3[1] = { ...v3[1], content: v3[1].content + '\n继续' };
  assert.deepEqual(t.changedSince(key, '3:300', v3, '2:200'), [1, 3]);
  // The tool result fills in later at an already-existing index.
  const v4 = v3.map((m, i) => (i === 2 ? { ...m, output: 'file-a\nfile-b\n', pending: false } : m));
  assert.deepEqual(t.changedSince(key, '4:400', v4, '3:300'), [2]);
  // Delta between non-adjacent remembered versions still lists every difference.
  assert.deepEqual(t.changedSince(key, '5:500', v4, '1:100'), [1, 2, 3]);
  // Conversations are tracked independently.
  assert.equal(t.changedSince('mac:s2', '1:1', v1, '1:100'), null);
});

test('PollDeltaTracker falls back to a full payload for unknown, evicted, or shrunken history', () => {
  const a = [msg('user', { content: 'one' })];

  const shrinking = new PollDeltaTracker();
  assert.equal(shrinking.changedSince('k', 'v1', [msg('user', { content: 'one' }), msg('user', { content: 'two' })], null), null);
  assert.equal(shrinking.changedSince('k', 'v2', a, 'v1'), null, 'fewer messages than the client holds cannot be expressed as a delta');

  const fewVersions = new PollDeltaTracker({ maxVersions: 2 });
  assert.equal(fewVersions.changedSince('k', 'v1', a, null), null);
  assert.deepEqual(fewVersions.changedSince('k', 'v2', a, 'v1'), []);
  assert.deepEqual(fewVersions.changedSince('k', 'v3', a, 'v2'), []);
  assert.equal(fewVersions.changedSince('k', 'v4', a, 'v1'), null, 'the oldest version was evicted');

  const fewConversations = new PollDeltaTracker({ maxConversations: 2 });
  assert.equal(fewConversations.changedSince('k1', 'v1', a, null), null);
  assert.equal(fewConversations.changedSince('k2', 'v1', a, null), null);
  assert.equal(fewConversations.changedSince('k3', 'v1', a, null), null);
  assert.equal(fewConversations.history.size, 2);
  assert.equal(fewConversations.history.has('k1'), false, 'least recently used conversation is dropped');
  assert.equal(fewConversations.changedSince('k1', 'v2', a, 'v1'), null);
  assert.equal(fewConversations.history.size, 2);
  // remember() is also bounded.
  const only = new PollDeltaTracker({ maxVersions: 1 });
  only.remember('k', 'v1', a); only.remember('k', 'v2', a);
  assert.equal(only.history.get('k').has('v1'), false);
});

test('messageFingerprint notices every visible mutation and ignores irrelevant ones', () => {
  const assistant = msg('assistant', { content: 'hello', model: 'm', ts: 5 });
  const same = (x, y) => assert.equal(messageFingerprint(x), messageFingerprint(y));
  const differs = (x, y, why) => assert.notEqual(messageFingerprint(x), messageFingerprint(y), why);
  same(assistant, { ...assistant });
  differs(assistant, { ...assistant, content: 'hello!' });
  differs(assistant, { ...assistant, model: 'other' });
  differs(assistant, { ...assistant, ts: 6 });
  differs(assistant, { ...assistant, truncated: true, fullLength: 9 });
  differs(assistant, { ...assistant, fullLength: 12 });

  const user = msg('user', { content: 'q', ts: 2 });
  differs(user, { ...user, content: 'q2' });
  differs(user, { ...user, ts: 3 });
  differs(user, { ...user, truncated: true, fullLength: 5 });
  const notice = msg('notice', { subtype: 'compact', content: 'note', ts: 3 });
  same(notice, { ...notice });
  differs(notice, { ...notice, subtype: 'interrupt' });
  differs(notice, { ...notice, content: 'note!' });

  const tool = msg('tool', { id: 't1', name: 'Read', ts: 4, pending: true, isError: false, output: '', images: [], input: { file_path: '/x' } });
  same(tool, { ...tool, input: { file_path: '/changed-but-write-once' } });
  differs(tool, { ...tool, pending: false, output: 'x' }, 'pending flips when the result arrives');
  differs(tool, { ...tool, pending: false, output: 'x' }, tool);
  const running = { ...tool, pending: false, output: 'partial' };
  differs(running, { ...running, output: 'partial and more' });
  differs(running, { ...running, isError: true });
  differs(running, { ...running, images: [{ id: 'a'.repeat(24), mime: 'image/png' }] });
  differs(running, { ...running, ts: 9 });
  differs(running, { ...running, name: 'Bash' });
  differs(running, { ...running, truncated: true, fullLength: 900 });
  differs(running, { ...running, orphan: true });
  same(running, { ...running, images: [] });

  // Long strings: appends and head/tail/mid changes are detected; short ones compare exactly.
  const long = 'a'.repeat(100) + 'MIDDLE' + 'z'.repeat(100);
  const base = msg('assistant', { content: long, model: 'm', ts: 1 });
  differs(base, { ...base, content: long + 'x' }, 'append');
  differs(base, { ...base, content: 'b' + long.slice(1) }, 'head');
  differs(base, { ...base, content: long.slice(0, -1) + 'y' }, 'tail');
  const mid = Math.floor(long.length / 2);
  differs(base, { ...base, content: long.slice(0, mid) + (long[mid] === 'Q' ? 'R' : 'Q') + long.slice(mid + 1) }, 'middle sample');
  const short = msg('user', { content: 'short text' });
  differs(short, { ...short, content: 'short texT' }, 'short strings are compared in full');

  // Unknown shapes degrade to JSON instead of pretending to be unchanged.
  const custom = { role: 'widget', value: 1 };
  differs(custom, { ...custom, value: 2 });
  assert.equal(messageFingerprint(null), '');
});

test('applyConversationDelta rebuilds the full message list or refuses cleanly', () => {
  const old = { version: 'v1', title: 't', messages: [{ role: 'user', content: 'a', idx: 0 }, { role: 'assistant', content: 'b', idx: 1 }] };
  const payload = { version: 'v2', title: 't2', live: true, delta: { base: 'v1', version: 'v2', count: 3, set: [{ role: 'assistant', content: 'b2', idx: 1 }, { role: 'assistant', content: 'c', idx: 2 }] } };
  const out = L.applyConversationDelta(old, 'v1', payload);
  assert.deepEqual(out.messages, [{ role: 'user', content: 'a', idx: 0 }, { role: 'assistant', content: 'b2', idx: 1 }, { role: 'assistant', content: 'c', idx: 2 }]);
  assert.equal(out.version, 'v2'); assert.equal(out.title, 't2'); assert.equal(out.live, true); assert.equal('delta' in out, false);
  assert.equal(old.messages.length, 2, 'input conversation is not mutated');
  assert.equal(payload.messages, undefined);

  // A shorter count truncates; a longer one may only grow through explicit entries.
  assert.deepEqual(L.applyConversationDelta(old, 'v1', { delta: { base: 'v1', count: 1, set: [] } }).messages, [old.messages[0]]);
  assert.equal(L.applyConversationDelta(old, 'v1', { delta: { base: 'v1', count: 4, set: [{ role: 'assistant', content: 'd', idx: 3 }] } }), null, 'missing index 2 is a hole');
  assert.notEqual(L.applyConversationDelta(old, 'v1', { delta: { base: 'v1', count: 4, set: [{ role: 'assistant', content: 'c', idx: 2 }, { role: 'assistant', content: 'd', idx: 3 }] } }), null);

  const bad = (p, base = 'v1') => assert.equal(L.applyConversationDelta(old, base, p), null);
  bad({ version: 'v2' });
  bad({ delta: { base: 'v0', count: 2, set: [] } });
  bad({ delta: { base: 'v1', count: 2, set: [] } }, '');
  bad({ delta: { base: 'v1', count: 2.5, set: [] } });
  bad({ delta: { base: 'v1', count: '2', set: [] } });
  bad({ delta: { base: 'v1', count: 2, set: 'nope' } });
  bad({ delta: { base: 'v1', count: 2, set: [{ role: 'user', idx: 2 }] } });
  bad({ delta: { base: 'v1', count: 2, set: [{ role: 'user', idx: -1 }] } });
  bad({ delta: { base: 'v1', count: 2, set: [{ role: 'user', idx: 0.5 }] } });
  bad({ delta: { base: 'v1', count: 2, set: [{ role: 'user', idx: '0' }] } });
  bad({ delta: { base: 'v1', count: 2, set: [null] } });
  assert.equal(L.applyConversationDelta({ messages: [] }, 'v1', payload), null, 'first load has no base to apply to');
  assert.equal(L.applyConversationDelta({}, 'v1', { delta: { base: 'v1', count: 0, set: [] } }), null);
});

// ───────────────────────────── HTTP integration ─────────────────────────────

const SID = 'dddddddd-1111-4222-8333-444444444444';
const TS = (s) => `2026-12-31T08:00:${String(s).padStart(2, '0')}.000Z`;
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';

async function boot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cad-delta-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const projects = path.join(dir, 'projects'), registry = path.join(dir, 'registry'), proj = path.join(projects, '-Users-test-proj');
  fs.mkdirSync(proj, { recursive: true }); fs.mkdirSync(registry, { recursive: true });
  const file = path.join(proj, `${SID}.jsonl`);
  fs.writeFileSync(file, jsonl([
    { type: 'ai-title', aiTitle: '增量轮询测试', sessionId: SID },
    { type: 'user', uuid: 'u1', timestamp: TS(0), cwd: dir, message: { role: 'user', content: '跑一下命令' } },
    { type: 'assistant', uuid: 'a1', timestamp: TS(1), message: { id: 'm1', model: 'claude-sonnet-5-6', content: [{ type: 'text', text: '先看输出。' }, { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } }] } },
  ]));
  const vault = new LocalVault({ projectsDir: projects, registryDir: registry, assetsDir: path.join(dir, 'assets'), cacheDir: path.join(dir, 'cache') });
  await vault.init();
  const remote = { loaded: false, error: null, listMeta: () => [], refreshLists: async () => {}, warmLiveModels() {} };
  const secrets = { passHash: hashPasscode('delta-fixture-pass-1'), sessionSecret: crypto.randomBytes(48).toString('base64') };
  const desk = await createDesk({ root: dir, secrets, vault, remote, remotePollMs: 0, assetsDir: path.join(dir, 'assets'), cacheDir: path.join(dir, 'cache'), titleFile: path.join(dir, 'titles.json'), outbox: null });
  const addr = await desk.start(0, '127.0.0.1');
  t.after(() => desk.close());
  const cookie = `cd_session=${desk.tokens.issue()}`;
  const get = async (query = '') => {
    const r = await fetch(`http://127.0.0.1:${addr.port}/api/conversation/mac/${SID}${query}`, { headers: { cookie, 'accept-encoding': 'identity' } });
    assert.equal(r.status, 200);
    return r.json();
  };
  const append = (row) => fs.appendFileSync(file, JSON.stringify(row) + '\n');
  return { get, append };
}

test('HTTP: delta polling sends only changed messages, and every other client still gets the full payload', async (t) => {
  const { get, append } = await boot(t);

  const first = await get();
  assert.ok(typeof first.version === 'string' && first.version.length > 0, 'local vault versions come from the file stamp');
  assert.deepEqual(first.messages.map((m) => m.role), ['user', 'assistant', 'tool']);
  assert.equal(first.messages[2].pending, true);
  assert.equal(first.delta, undefined);
  const ver1 = await get('?delta=1'); // no v: opted in but nothing to diff against → complete response
  assert.ok(Array.isArray(ver1.messages));
  assert.equal(ver1.delta, undefined);
  const version1 = ver1.version;

  // 1) A new assistant message is appended while the tool stays pending.
  append({ type: 'assistant', uuid: 'a2', timestamp: TS(2), message: { id: 'm2', model: 'claude-sonnet-5-6', content: [{ type: 'text', text: '正在执行…' }] } });
  const p2 = await get(`?v=${encodeURIComponent(version1)}&delta=1`);
  assert.ok(p2.delta, 'second poll is incremental');
  assert.equal(p2.messages, undefined, 'delta payload carries no full transcript');
  assert.equal(p2.delta.base, version1);
  assert.equal(p2.delta.count, 4);
  assert.deepEqual(p2.delta.set.map((m) => m.idx), [3]);
  assert.equal(p2.delta.set[0].content, '正在执行…');
  let client = L.applyConversationDelta(ver1, version1, p2);
  let truth = await get();
  assert.deepEqual(client.messages, truth.messages, 'assistant append applied to the client equals the full projection');
  assert.equal(client.version, truth.version);

  // 2) The tool result fills an earlier, already-delivered message; nothing is appended.
  append({ type: 'user', uuid: 'u2', timestamp: TS(3), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'file-a\nfile-b\n' }] } });
  const p3 = await get(`?v=${encodeURIComponent(client.version)}&delta=1`);
  assert.equal(p3.delta.base, client.version);
  assert.equal(p3.delta.count, 4);
  assert.deepEqual(p3.delta.set.map((m) => m.idx), [2]);
  assert.equal(p3.delta.set[0].pending, false);
  assert.equal(p3.delta.set[0].output, 'file-a\nfile-b\n');
  client = L.applyConversationDelta(client, truth.version, p3);
  truth = await get();
  assert.deepEqual(client.messages, truth.messages, 'in-place tool completion applied to the client equals the full projection');

  // 3) Telemetry-only append: the version moves but no visible message does.
  append({ type: 'api-request-blob', huge: 'telemetry '.repeat(400) });
  const p4 = await get(`?v=${encodeURIComponent(client.version)}&delta=1`);
  assert.ok(p4.delta, 'metadata-only change is still a delta');
  assert.deepEqual(p4.delta.set, []);
  assert.equal(p4.delta.count, 4);
  assert.notEqual(p4.version, version1, 'the file stamp moved');
  client = L.applyConversationDelta(client, truth.version, p4);
  truth = await get();
  assert.deepEqual(client.messages, truth.messages);
  assert.equal(client.version, truth.version, 'version advances with the delta');

  // 4) Same version again: the cheap unchanged reply, as before.
  const same = await get(`?v=${encodeURIComponent(client.version)}&delta=1`);
  assert.deepEqual(same, { unchanged: true, version: client.version, outbox: null });

  // 5) Old clients (no delta opt-in) keep receiving the whole payload.
  const legacy = await get(`?v=${encodeURIComponent(client.version)}`);
  assert.equal(legacy.messages, undefined, 'v matches the current version → unchanged');
  append({ type: 'assistant', uuid: 'a3', timestamp: TS(4), message: { id: 'm3', model: 'claude-sonnet-5-6', content: [{ type: 'text', text: '完成了' }] } });
  const oldClient = await get(`?v=${encodeURIComponent(client.version)}`);
  assert.equal(oldClient.delta, undefined);
  assert.equal(oldClient.messages.length, 5);
  assert.equal(oldClient.messages[4].content, '完成了');

  // 6) Unknown base version, or an explicit full-output request: complete payload, no delta.
  const unknown = await get('?v=stale-version&delta=1');
  assert.equal(unknown.delta, undefined);
  assert.equal(unknown.messages.length, 5);
  const withFull = await get(`?v=${encodeURIComponent(client.version)}&delta=1&full=0`);
  assert.equal(withFull.delta, undefined);
  assert.equal(withFull.messages.length, 5);

  // 7) The upgraded delta from the older client state is correct too (history spans several versions).
  const catchUp = await get(`?v=${encodeURIComponent(version1)}&delta=1`);
  assert.ok(catchUp.delta);
  const rebuilt = L.applyConversationDelta(ver1, version1, catchUp);
  const latest = await get();
  assert.deepEqual(rebuilt.messages, latest.messages);
});
