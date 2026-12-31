import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalVault } from '../src/local-store.mjs';
import { normalizeTranscript } from '../src/local.mjs';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const TS = (s) => `2026-12-31T11:00:${String(s).padStart(2, '0')}.000Z`;
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';

function transcript(id, question) {
  return jsonl([
    { type: 'ai-title', aiTitle: `标题 ${id}` },
    { type: 'user', uuid: 'u1', timestamp: TS(0), cwd: '/Users/test/proj', message: { role: 'user', content: question } },
    { type: 'assistant', uuid: 'a1', timestamp: TS(1), message: { id: 'm1', model: 'claude-sonnet-5-6', content: [{ type: 'text', text: '先读一下。' }, { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: '/Users/test/proj/a.txt' } }] } },
    { type: 'user', uuid: 'u2', timestamp: TS(2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: '文件内容' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }] }] } },
    { type: 'assistant', uuid: 'a2', timestamp: TS(3), message: { id: 'm2', model: 'claude-sonnet-5-6', content: [{ type: 'text', text: '读完了。' }] } },
  ]);
}

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cad-parallel-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const projects = path.join(base, 'projects'), registry = path.join(base, 'sessions'), assets = path.join(base, 'assets'), cache = path.join(base, 'cache');
  const dirs = ['-Users-test-one', '-Users-test-two'].map((name) => { const d = path.join(projects, name); fs.mkdirSync(d, { recursive: true }); return d; });
  const files = {};
  for (const [i, id] of ['idle-1', 'idle-2', 'idle-3'].entries()) { files[id] = path.join(dirs[i % 2], `${id}.jsonl`); fs.writeFileSync(files[id], transcript(id, `问题 ${id}`)); }
  files.live = path.join(dirs[0], 'live-1.jsonl'); fs.writeFileSync(files.live, transcript('live-1', '活跃问题'));
  fs.mkdirSync(registry, { recursive: true });
  fs.writeFileSync(path.join(registry, `${process.pid}.json`), JSON.stringify({ sessionId: 'live-1', pid: process.pid, cwd: '/Users/test/proj', status: 'busy', name: '正在工作的窗口', startedAt: Date.now() }));
  return { base, projects, registry, assets, cache, files };
}

const vaultFor = (f, extra = {}) => new LocalVault({ projectsDir: f.projects, registryDir: f.registry, cacheDir: f.cache, assetsDir: f.assets, throttleMs: 0, ...extra });

test('cold start rebuilds inactive transcripts on the worker pool, keeps live ones on the main thread, and the cache is identical to a full parse', async (t) => {
  const f = fixture(t);
  const vault = vaultFor(f, { parallelWorkers: 2, parallelMinBytes: 0 });
  await vault.init();

  assert.equal(vault.diagnostics.rebuilt, 4);
  assert.equal(vault.diagnostics.parallelRebuilt, 3, 'three inactive transcripts were rebuilt by workers');
  assert.equal(vault.diagnostics.fromCache, 0);
  assert.equal(vault.metas.size, 4);

  // Worker-built inactive sessions are listed from metadata but hold no body yet.
  for (const id of ['idle-1', 'idle-2', 'idle-3']) {
    assert.equal(vault._lazy.has(id), true, `${id} is lazy`);
    assert.equal(vault.convs.has(id), false, `${id} body was not parsed on the main thread`);
    assert.equal(vault._tails.has(id), false);
  }
  // The live session stayed on the main thread so its tail cursor exists from the start.
  assert.equal(vault._tails.has('live-1'), true);
  assert.equal(vault.convs.has('live-1'), true);
  assert.equal(vault.metas.get('live-1').live, true);
  assert.equal(vault.metas.get('live-1').title, '正在工作的窗口');

  // Bodies written by workers are byte-for-byte the projection a full parse yields.
  for (const id of ['idle-1', 'idle-2', 'idle-3']) {
    const full = await normalizeTranscript(f.files[id], { stat: fs.statSync(f.files[id]), assetsDir: f.assets });
    const opened = vault.getConversation(id);
    assert.ok(opened, `${id} opens from its worker-written cache`);
    assert.deepEqual(opened.messages, full.conv.messages);
    for (const k of ['title', 'model', 'stats', 'updatedAt', 'automated', 'lastMessageAt', 'transcriptVersion', 'cwd', 'createdAt']) assert.deepEqual(opened[k], full.conv[k], `${id}.${k}`);
    assert.equal(opened.version, full.meta.version);
    assert.equal(vault._lazy.has(id), false, 'opening consumes the lazy marker');
  }
  assert.deepEqual(vault.getConversation('idle-1').messages.map((m) => m.role), ['user', 'assistant', 'tool', 'assistant']);
  assert.equal(vault.getConversation('idle-1').messages[2].images.length, 1);
  assert.equal(vault.getConversation('idle-1').messages[2].images[0].mime, 'image/png');
  // Both workers extracted the same shared image; unique temp names leave one valid asset.
  const assets = fs.readdirSync(f.assets).filter((n) => !n.endsWith('.tmp'));
  assert.equal(assets.length, 1, 'content-addressed image written once, no temp files left behind');

  // A fresh instance warm-starts from the worker-written cache without rebuilding anything.
  const warm = vaultFor(f);
  await warm.init();
  assert.equal(warm.diagnostics.fromCache, 4);
  assert.equal(warm.diagnostics.rebuilt, 0);
  assert.deepEqual(warm.getConversation('idle-2').messages.map((m) => m.content ?? m.name), ['问题 idle-2', '先读一下。', 'Read', '读完了。']);
});

test('after a parallel cold start, live appends stay incremental and a dormant session rebuilds once then tails', async (t) => {
  const f = fixture(t);
  const vault = vaultFor(f, { parallelWorkers: 2, parallelMinBytes: 0 });
  await vault.init();
  const liveBefore = vault.diagnostics.incremental;
  fs.appendFileSync(f.files.live, JSON.stringify({ type: 'assistant', uuid: 'a3', timestamp: TS(4), message: { id: 'm3', model: 'claude-sonnet-5-6', content: [{ type: 'text', text: '活跃会话的增量回复' }] } }) + '\n');
  await vault.refresh({ force: true });
  assert.equal(vault.diagnostics.incremental, liveBefore + 1, 'live session tails without re-parsing');
  assert.equal(vault.getConversation('live-1').messages.at(-1).content, '活跃会话的增量回复');

  // An inactive session wakes up (its transcript grows). It has no cursor yet, so the
  // first change re-parses it once on the main thread and installs one.
  const rebuiltBefore = vault.diagnostics.rebuilt;
  fs.appendFileSync(f.files['idle-1'], JSON.stringify({ type: 'user', uuid: 'u9', timestamp: TS(5), cwd: '/Users/test/proj', message: { role: 'user', content: '又回来了' } }) + '\n');
  await vault.refresh({ force: true });
  assert.equal(vault.diagnostics.rebuilt, rebuiltBefore + 1);
  assert.equal(vault.diagnostics.incremental, liveBefore + 1);
  assert.equal(vault._tails.has('idle-1'), true);
  assert.equal(vault.getConversation('idle-1').messages.at(-1).content, '又回来了');

  fs.appendFileSync(f.files['idle-1'], JSON.stringify({ type: 'assistant', uuid: 'a10', timestamp: TS(6), message: { id: 'm10', model: 'claude-sonnet-5-6', content: [{ type: 'text', text: '后续就是增量了' }] } }) + '\n');
  await vault.refresh({ force: true });
  assert.equal(vault.diagnostics.incremental, liveBefore + 2);
  assert.equal(vault.getConversation('idle-1').messages.at(-1).content, '后续就是增量了');
});

test('small or single-file corpora stay on the main thread, and parallel work can be disabled', async (t) => {
  const f = fixture(t);
  // Default 4 MiB threshold: these tiny fixtures never start worker threads.
  const byDefault = vaultFor(f);
  await byDefault.init();
  assert.equal(byDefault.diagnostics.parallelRebuilt, 0);
  assert.equal(byDefault.diagnostics.rebuilt, 4);

  // Explicitly disabled: same result even with thresholds that would otherwise qualify.
  const f2 = fixture(t);
  const disabled = vaultFor(f2, { parallelWorkers: 0, parallelMinBytes: 0 });
  await disabled.init();
  assert.equal(disabled.diagnostics.parallelRebuilt, 0);
  assert.equal(disabled.diagnostics.rebuilt, 4);
  assert.equal(disabled._lazy.size, 0, 'everything was rebuilt eagerly on the main thread');
});
