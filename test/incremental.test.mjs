import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeTranscript } from '../src/local.mjs';
import { LocalVault } from '../src/local-store.mjs';
import { DshVault, DSH_MODEL } from '../src/dsh.mjs';

const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const jsonl = (rows) => rows.map(r => typeof r === 'string' ? r : JSON.stringify(r)).join('\n') + '\n';
const TS = (s) => `2026-12-28T06:00:${String(s).padStart(2, '0')}.000Z`;
const user = (text, s = 0, extra = {}) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: TS(s), cwd: '/Users/test/proj', uuid: `u-${s}`, ...extra });
const asst = (uuid, id, blocks, s = 1, model = 'claude-opus-5-6') => ({ type: 'assistant', uuid, message: { id, role: 'assistant', model, content: blocks }, timestamp: TS(s), cwd: '/Users/test/proj', version: '2.1.358' });

function fixture() {
  const base = tmp('cad-incr-');
  const projects = path.join(base, 'projects');
  fs.mkdirSync(projects, { recursive: true });
  const registry = path.join(base, 'sessions');
  fs.mkdirSync(registry, { recursive: true });
  return { base, projects, registry, assets: path.join(base, 'assets'), cache: path.join(base, 'cache') };
}
function vaultFor(f, extra = {}) {
  return new LocalVault({ projectsDir: f.projects, registryDir: f.registry, cacheDir: f.cache, assetsDir: f.assets, throttleMs: 0, ...extra });
}
async function expectSameAsFull(vault, file, id) {
  const full = await normalizeTranscript(file, { stat: fs.statSync(file) });
  const got = vault.getConversation(id);
  assert.deepEqual(got.messages, full.conv.messages, 'incremental projection must equal a fresh full parse');
  for (const k of ['title', 'model', 'models', 'stats', 'updatedAt', 'automated', 'firstMessageAt', 'lastMessageAt', 'transcriptVersion', 'cwd', 'createdAt']) {
    assert.deepEqual(got[k], full.conv[k], `field ${k} must match full parse`);
  }
  assert.deepEqual(vault.metas.get(id).stats, full.meta.stats);
  assert.equal(got.version, full.meta.version, 'version must match full parse');
  assert.equal(vault.metas.get(id).version, full.meta.version);
}

test('LocalVault incrementally tails appended records without losing pending-tool or same-message updates', async () => {
  const f = fixture();
  const file = path.join(f.projects, 'grow-1.jsonl');
  const id = 'grow-1';
  const initial = jsonl([
    { type: 'api-request-blob', huge: 'telemetry '.repeat(2000) },
    user('第一问', 0),
    asst('a1', 'msg_1', [{ type: 'text', text: '先看工具。' }, { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'echo ok' } }]),
  ]);
  fs.writeFileSync(file, initial);
  const vault = vaultFor(f);
  await vault.init();
  assert.equal(vault.diagnostics.rebuilt, 1);
  assert.equal(vault.getConversation(id).messages[1].pending, undefined);
  assert.equal(vault.getConversation(id).messages[2].pending, true);

  // 1) Same API message continues with another text block: an existing item changes.
  const wire = asst('a1b', 'msg_1', [{ type: 'text', text: '继续说明。' }], 2);
  const line1 = JSON.stringify(wire) + '\n';
  fs.appendFileSync(file, line1);
  await vault.refresh({ force: true });
  assert.equal(vault.diagnostics.incremental, 1);
  assert.equal(vault.diagnostics.rebuilt, 1);
  assert.equal(vault.diagnostics.tailBytesRead, Buffer.byteLength(line1));
  assert.equal(vault.diagnostics.tailFallbacks, 0);
  assert.equal(vault.getConversation(id).messages[1].content, '先看工具。\n继续说明。');
  await expectSameAsFull(vault, file, id);

  // 2) Tool result fills the earlier pending tool; model and stats update.
  const resultLine = JSON.stringify({ type: 'user', timestamp: TS(3), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok output', is_error: false }] } }) + '\n';
  fs.appendFileSync(file, resultLine);
  await vault.refresh({ force: true });
  assert.equal(vault.diagnostics.incremental, 2);
  assert.equal(vault.getConversation(id).messages[2].pending, false);
  assert.equal(vault.getConversation(id).messages[2].output, 'ok output');
  await expectSameAsFull(vault, file, id);

  // 3) New prompt + CRLF answer + final auto title update.
  fs.appendFileSync(file, JSON.stringify(user('第二问', 4)) + '\r\n');
  fs.appendFileSync(file, JSON.stringify(asst('a2', 'msg_2', [{ type: 'text', text: '第二答' }], 5, 'claude-fable-5-2')) + '\n');
  fs.appendFileSync(file, JSON.stringify({ type: 'ai-title', aiTitle: '最终标题' }) + '\n');
  await vault.refresh({ force: true });
  assert.equal(vault.diagnostics.incremental, 3, 'one refresh consumed all three appended records as a single tail update');
  assert.equal(vault.diagnostics.rebuilt, 1);
  const conv = vault.getConversation(id);
  assert.equal(conv.title, '最终标题');
  assert.equal(conv.model, 'claude-fable-5-2');
  assert.deepEqual(conv.stats, { turns: 2, replies: 2, tools: 1, notices: 0 });
  assert.equal(conv.messages.at(-1).content, '第二答');
  await expectSameAsFull(vault, file, id);
});

test('LocalVault holds a half-written trailing line until its newline arrives, then emits it exactly once', async () => {
  const f = fixture();
  const file = path.join(f.projects, 'partial-1.jsonl');
  const id = 'partial-1';
  fs.writeFileSync(file, jsonl([user('开始', 0)]));
  const vault = vaultFor(f);
  await vault.init();
  const wire = JSON.stringify(asst('p1', 'msg_partial', [{ type: 'text', text: '半行之后完整出现' }], 2));
  fs.appendFileSync(file, wire.slice(0, Math.floor(wire.length / 2)));
  await vault.refresh({ force: true });
  let conv = vault.getConversation(id);
  assert.equal(vault.diagnostics.incremental, 1, 'partial bytes are read but not projected');
  assert.equal(conv.messages.length, 1);
  assert.equal(vault.metas.get(id).stats.replies, 0);

  fs.appendFileSync(file, wire.slice(Math.floor(wire.length / 2)) + '\n');
  await vault.refresh({ force: true });
  assert.equal(vault.diagnostics.incremental, 2);
  assert.equal(vault.diagnostics.rebuilt, 1);
  conv = vault.getConversation(id);
  assert.equal(conv.messages.length, 2);
  assert.equal(conv.messages[1].content, '半行之后完整出现');
  assert.equal(conv.stats.replies, 1);
  await expectSameAsFull(vault, file, id);

  // The cursor must now be exactly at EOF; another append continues cleanly.
  fs.appendFileSync(file, jsonl([user('后续', 3), asst('p2', 'msg_p2', [{ type: 'text', text: '正常' }], 4)]));
  await vault.refresh({ force: true });
  assert.equal(vault.diagnostics.incremental, 3);
  assert.equal(vault.getConversation(id).messages.length, 4);
  await expectSameAsFull(vault, file, id);
});

test('LocalVault falls back to a full rebuild when the consumed prefix is rewritten or truncated', async () => {
  const f = fixture();
  const file = path.join(f.projects, 'rewrite-1.jsonl');
  const id = 'rewrite-1';
  fs.writeFileSync(file, jsonl([user('原问题', 0), asst('r1', 'm1', [{ type: 'text', text: '原回答' }], 1)]));
  const vault = vaultFor(f);
  await vault.init();
  fs.appendFileSync(file, jsonl([user('追加', 2)]));
  await vault.refresh({ force: true });
  assert.equal(vault.diagnostics.incremental, 1);

  // Rewrite in place to a *larger* file with different content. Inode and size
  // alone look append-like; the prefix anchors must reject it.
  const rewritten = jsonl([
    asst('new-a', 'new-m', [{ type: 'text', text: '这不是原文件前缀'.repeat(40) }], 1),
    user('重写后的唯一问题', 2),
    asst('new-b', 'new-m2', [{ type: 'tool_use', id: 'tool-new', name: 'Read', input: { file_path: '/tmp/x' } }], 3),
  ]);
  assert.ok(Buffer.byteLength(rewritten) > fs.statSync(file).size);
  fs.writeFileSync(file, rewritten);
  await vault.refresh({ force: true });
  assert.equal(vault.diagnostics.tailFallbacks, 1, 'rewrite was not accepted as an append');
  assert.equal(vault.diagnostics.rebuilt, 2);
  let conv = vault.getConversation(id);
  assert.ok(!JSON.stringify(conv.messages).includes('原回答'));
  assert.equal(conv.messages.at(-1).id, 'tool-new');
  await expectSameAsFull(vault, file, id);

  // Truncation to an older-looking smaller file also rebuilds.
  fs.writeFileSync(file, jsonl([user('只剩这一句', 9)]));
  await vault.refresh({ force: true });
  assert.equal(vault.diagnostics.rebuilt, 3);
  conv = vault.getConversation(id);
  assert.equal(conv.messages.length, 1);
  assert.equal(conv.messages[0].content, '只剩这一句');
  await expectSameAsFull(vault, file, id);

  // Rotation (unlink + new file at the same path) is a new inode and rebuilds too.
  fs.unlinkSync(file);
  fs.writeFileSync(file, jsonl([user('新文件', 10), asst('z1', 'zm', [{ type: 'text', text: '新回答' }], 11)]));
  await vault.refresh({ force: true });
  assert.equal(vault.diagnostics.rebuilt, 4);
  await expectSameAsFull(vault, file, id);
});

test('large incremental cache writes are coalesced and flushed explicitly for a warm restart', async () => {
  const f = fixture();
  const file = path.join(f.projects, 'persist-1.jsonl');
  const id = 'persist-1';
  const rows = [user('持久化', 0)];
  for (let i = 0; i < 60; i++) rows.push(asst(`u${i}`, `m${i}`, [{ type: 'text', text: `回答 ${i}` }], i % 60));
  fs.writeFileSync(file, jsonl(rows));
  const vault = vaultFor(f, { persistDelayMs: 60000, persistThreshold: 10 });
  await vault.init();
  assert.equal(vault.diagnostics.persisted, 1, 'initial rebuild writes immediately');
  const metaPath = path.join(f.cache, `${id}.meta.json`);
  const before = fs.readFileSync(metaPath, 'utf8');
  fs.appendFileSync(file, jsonl([user('新的一轮', 2), asst('late', 'mlate', [{ type: 'text', text: '新回答' }], 3)]));
  await vault.refresh({ force: true });
  assert.equal(vault.diagnostics.incremental, 1);
  assert.equal(vault._dirty.size, 1, 'incremental cache write is pending');
  assert.equal(fs.readFileSync(metaPath, 'utf8'), before, 'poll path did not rewrite the cache synchronously');
  assert.equal(vault.getConversation(id).messages.at(-1).content, '新回答', 'memory is exact immediately');
  await expectSameAsFull(vault, file, id);

  assert.equal(await vault.flush(), 1);
  assert.equal(vault._dirty.size, 0);
  const vault2 = vaultFor(f, { persistDelayMs: 60000, persistThreshold: 10 });
  await vault2.init();
  assert.equal(vault2.diagnostics.fromCache, 1, 'flushed cache is reusable on restart');
  assert.equal(vault2.diagnostics.rebuilt, 0);
  assert.equal(vault2.getConversation(id).messages.at(-1).content, '新回答');
  assert.deepEqual(vault2.getConversation(id).version, vault.getConversation(id).version);
  await vault.flush(); await vault2.flush();
});

test('DshVault reuses parsed records until the normalized file actually changes', async () => {
  const base = tmp('cad-dsh-cache-');
  const dir = path.join(base, 'ds');
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'run'), { recursive: true });
  const id = 'session-11111111-2222-4333-8444-555555555555';
  const record = (title, rev = 1) => ({ format: 1, id, source: 'mac', kind: 'ds', title, cwd: '/tmp', pid: process.pid, rev, updatedAt: 1000 + rev, live: true, status: 'idle', stats: { turns: 0, replies: 0, tools: 0, notices: 0 }, messages: [{ role: 'assistant', content: 'hello', ts: 1 }] });
  const file = path.join(dir, 'sessions', `${id}.json`);
  fs.writeFileSync(file, JSON.stringify(record('第一条')));
  const vault = new DshVault({ dir, throttleMs: 0 });
  await vault.init();
  assert.equal(vault.diagnostics.parsed, 1);
  assert.equal(vault.diagnostics.reused, 0);
  assert.equal(vault.listMeta()[0].model, DSH_MODEL);
  const first = vault.getConversation(id);
  await vault.refresh({ force: true });
  await vault.refresh({ force: true });
  assert.equal(vault.diagnostics.parsed, 1, 'unchanged files are not re-parsed');
  assert.equal(vault.diagnostics.reused, 2);
  assert.equal(vault.getConversation(id).updatedAt, first.updatedAt);

  // Same path rewritten with a new rev/title must be read again.
  await new Promise(r => setTimeout(r, 3));
  fs.writeFileSync(file, JSON.stringify(record('第二条', 2)));
  await vault.refresh({ force: true });
  assert.equal(vault.diagnostics.parsed, 2);
  assert.equal(vault.getConversation(id).title, '第二条');
  assert.equal(vault.getConversation(id).updatedAt, 1002);
});
