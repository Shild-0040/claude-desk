import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalVault } from '../src/local-store.mjs';

const TS = (s) => `2026-12-31T09:00:${String(s).padStart(2, '0')}.000Z`;
const user = (text, s) => JSON.stringify({ type: 'user', uuid: `u-${s}`, timestamp: TS(s), cwd: '/Users/test/proj', message: { role: 'user', content: text } }) + '\n';
const reply = (text, s) => JSON.stringify({ type: 'assistant', uuid: `a-${s}`, timestamp: TS(s), message: { id: `m-${s}`, model: 'claude-sonnet-5-6', content: [{ type: 'text', text }] } }) + '\n';

function setup(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cad-scan-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const projects = path.join(base, 'projects'), registry = path.join(base, 'sessions'), proj = path.join(projects, '-Users-test-proj');
  fs.mkdirSync(proj, { recursive: true }); fs.mkdirSync(registry, { recursive: true });
  const vault = new LocalVault({ projectsDir: projects, registryDir: registry, cacheDir: path.join(base, 'cache'), assetsDir: path.join(base, 'assets'), throttleMs: 0 });
  return { base, projects, registry, proj, vault };
}

/** Run `fn` while recording every directory the vault lists under `root`. */
async function listingsUnder(root, fn) {
  const original = fs.readdirSync, seen = [];
  fs.readdirSync = function (dir, ...rest) { if (String(dir).startsWith(root)) seen.push(String(dir)); return original.call(this, dir, ...rest); };
  try { await fn(); } finally { fs.readdirSync = original; }
  return seen;
}

test('LocalVault reuses directory listings for unchanged folders and still notices new, nested, and removed transcripts', async (t) => {
  const { projects, proj, vault } = setup(t);
  const fileA = path.join(proj, 'session-a.jsonl');
  fs.writeFileSync(fileA, user('第一问', 0) + reply('第一答', 1));
  await vault.init();
  assert.deepEqual(vault.listMeta().map((m) => m.id), ['session-a']);
  assert.equal(vault.diagnostics.rebuilt, 1);

  // Warm scan with nothing changed: no project directory is listed again.
  const quiet = await listingsUnder(projects, () => vault.refresh({ force: true }));
  assert.deepEqual(quiet, []);
  assert.equal(vault.diagnostics.incremental, 0);
  assert.equal(vault.diagnostics.rebuilt, 1);

  // An unchanged conversation keeps its memoised metadata object.
  const metaBefore = vault.metas.get('session-a');
  await vault.refresh({ force: true });
  assert.strictEqual(vault.metas.get('session-a'), metaBefore);

  // Appending to a transcript does not change its folder's mtime → still no listing,
  // and the tail cursor picks up the new record.
  fs.appendFileSync(fileA, user('继续', 2));
  const afterAppend = await listingsUnder(projects, () => vault.refresh({ force: true }));
  assert.deepEqual(afterAppend, []);
  assert.equal(vault.diagnostics.incremental, 1);
  assert.equal(vault.getConversation('session-a').messages.length, 3);
  assert.deepEqual(vault.getConversation('session-a').messages[2].content, '继续');

  // A brand-new file inside an existing project folder: only that folder is re-listed.
  fs.writeFileSync(path.join(proj, 'session-b.jsonl'), user('另一个会话', 3) + reply('好', 4));
  const afterNew = await listingsUnder(projects, () => vault.refresh({ force: true }));
  assert.deepEqual(afterNew, [proj]);
  assert.deepEqual(vault.listMeta().map((m) => m.id).sort(), ['session-a', 'session-b']);

  // A transcript in a newly created nested folder is discovered, and later additions
  // inside that existing nested folder are discovered without re-listing its parent.
  const nested = path.join(proj, 'subagents');
  fs.mkdirSync(nested);
  fs.writeFileSync(path.join(nested, 'nested-1.jsonl'), user('嵌套一', 5));
  await vault.refresh({ force: true });
  assert.ok(vault.metas.has('nested-1'));
  fs.writeFileSync(path.join(nested, 'nested-2.jsonl'), user('嵌套二', 6));
  const afterNested = await listingsUnder(projects, () => vault.refresh({ force: true }));
  assert.deepEqual(afterNested, [nested]);
  assert.deepEqual(vault.listMeta().map((m) => m.id).sort(), ['nested-1', 'nested-2', 'session-a', 'session-b']);

  // A new project folder is picked up from the root listing.
  const other = path.join(projects, '-Users-test-other');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'session-c.jsonl'), user('新项目', 7));
  await vault.refresh({ force: true });
  assert.ok(vault.metas.has('session-c'));

  // Removing files and whole folders drops them from the catalogue.
  fs.rmSync(path.join(proj, 'session-b.jsonl'));
  fs.rmSync(other, { recursive: true });
  await vault.refresh({ force: true });
  assert.deepEqual(vault.listMeta().map((m) => m.id).sort(), ['nested-1', 'nested-2', 'session-a']);
  assert.equal(vault.getConversation('session-b'), null);
});

test('cached conversations keep message bodies on disk until first opened, and a damaged body is rebuilt', async (t) => {
  const { projects, registry, proj, vault } = setup(t);
  const id = 'cached-1';
  fs.writeFileSync(path.join(proj, `${id}.jsonl`), user('缓存问题', 0) + reply('缓存回答', 1));
  await vault.init();
  vault.persistDirty();
  const cacheDir = path.join(path.dirname(projects), 'cache');
  const fresh = () => new LocalVault({ projectsDir: projects, registryDir: registry, cacheDir, assetsDir: path.join(path.dirname(projects), 'assets'), throttleMs: 0 });

  const warm = fresh();
  await warm.init();
  assert.equal(warm.diagnostics.fromCache, 1);
  assert.equal(warm.diagnostics.rebuilt, 0);
  assert.equal(warm.convs.has(id), false, 'no message body was parsed during startup');
  assert.ok(warm.metas.has(id), 'metadata is available immediately for the overview');
  assert.equal(warm._lazy.has(id), true);
  const opened = warm.getConversation(id);
  assert.deepEqual(opened.messages.map((m) => m.content), ['缓存问题', '缓存回答']);
  assert.equal(warm.convs.has(id), true, 'opened body is kept in memory');
  assert.equal(warm._lazy.has(id), false, 'the lazy marker is consumed once');

  // Corrupt the cached body behind the metadata commit marker: the first open
  // returns nothing while a rebuild from the transcript is scheduled, then works.
  fs.writeFileSync(path.join(cacheDir, `${id}.json`), '{not json');
  const damaged = fresh();
  await damaged.init();
  assert.equal(damaged.diagnostics.fromCache, 1);
  assert.equal(damaged.getConversation(id), null);
  let recovered = null;
  for (let i = 0; i < 100 && !recovered; i++) { await new Promise((r) => setTimeout(r, 10)); recovered = damaged.convs.get(id) ? damaged.getConversation(id) : null; }
  assert.ok(recovered, 'conversation is rebuilt from the source-of-truth transcript');
  assert.deepEqual(recovered.messages.map((m) => m.content), ['缓存问题', '缓存回答']);
  assert.ok(damaged.diagnostics.rebuilt >= 1);
});

test('LocalVault tracks a live registry state change without re-reading unchanged transcripts', async (t) => {
  const { projects, registry, proj, vault } = setup(t);
  const sid = '11111111-2222-4333-8444-555555555555';
  fs.writeFileSync(path.join(proj, `${sid}.jsonl`), user('在吗', 0));
  const regFile = path.join(registry, `${process.pid}.json`);
  fs.writeFileSync(regFile, JSON.stringify({ sessionId: sid, pid: process.pid, cwd: '/Users/test/proj', status: 'busy', name: 'agent-1e', startedAt: Date.now() }));
  await vault.init();
  let meta = vault.metas.get(sid);
  const before = meta;
  assert.equal(meta.live, true); assert.equal(meta.status, 'busy');

  // Registry status changes are reflected on the next scan, with no directory listing and no rebuild.
  fs.writeFileSync(regFile, JSON.stringify({ sessionId: sid, pid: process.pid, cwd: '/Users/test/proj', status: 'waiting', waitingFor: 'AskUserQuestion', name: '修复导航栏', startedAt: Date.now() }));
  const listed = await listingsUnder(projects, () => vault.refresh({ force: true }));
  assert.deepEqual(listed, []);
  meta = vault.metas.get(sid);
  assert.equal(meta.status, 'waiting'); assert.equal(meta.waitingFor, 'AskUserQuestion'); assert.equal(meta.title, '修复导航栏');
  assert.notStrictEqual(meta, before, 'changed live fields produce a fresh metadata object');
  assert.strictEqual(vault.metas.get(sid), vault._live.get(sid).meta, 'and that object is what later scans reuse');

  // A dead pid closes the window.
  fs.writeFileSync(regFile, JSON.stringify({ sessionId: sid, pid: 999999999, cwd: '/Users/test/proj', status: 'busy' }));
  await vault.refresh({ force: true });
  meta = vault.metas.get(sid);
  assert.equal(meta.live, false); assert.equal(meta.status, 'closed'); assert.equal(meta.title, '在吗');
});
