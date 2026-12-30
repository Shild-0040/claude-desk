import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeTranscript, fallbackTitle, locateAsset } from '../src/local.mjs';
import { LocalVault } from '../src/local-store.mjs';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const jsonl = (rows) => rows.map(r => typeof r === 'string' ? r : JSON.stringify(r)).join('\n') + '\n';
const user = (text, extra = {}) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: '2026-12-27T08:00:00.000Z', cwd: '/Users/test/proj', uuid: `u-${Math.random()}`, ...extra });
const asst = (uuid, id, blocks, model = 'claude-opus-5-6', ts = '2026-12-27T08:00:01.000Z') => ({ type: 'assistant', uuid, message: { id, role: 'assistant', model, content: blocks }, timestamp: ts, cwd: '/Users/test/proj', version: '2.1.358' });

test('normalizeTranscript projects human text, assistant text, tools, images and notices; drops private telemetry', async () => {
  const dir = tmp('cad-local-');
  const assets = path.join(dir, 'assets');
  const file = path.join(dir, 'session-fixture.jsonl');
  const rows = [
    { type: 'ai-title', aiTitle: '旧标题', sessionId: 'session-fixture' },
    { type: 'api-request-blob', sessionId: 'session-fixture', message: { content: 'telemetry that must be skipped' } },
    user('请修复登录 bug', { origin: { kind: 'human' }, promptSource: 'typed' }),
    asst('a1', 'msg_1', [{ type: 'thinking', thinking: 'PRIVATE_CHAIN_OF_THOUGHT', signature: 'sig' }]),
    asst('a1b', 'msg_1', [{ type: 'text', text: '**先看代码。**' }]),
    asst('a1c', 'msg_1', [{ type: 'text', text: '**先看代码。**' }]), // replayed block within the same API message
    asst('a2', 'msg_1', [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'echo ok' } }]),
    asst('a3', 'msg_1', [{ type: 'tool_use', id: 'toolu_2', name: 'Read', input: { file_path: '/tmp/pic.png' } }]),
    { type: 'user', timestamp: '2026-12-27T08:00:02.000Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok output', is_error: false }] } },
    { type: 'user', timestamp: '2026-12-27T08:00:03.000Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_2', content: [{ type: 'text', text: '这是图片' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }], is_error: false }] } },
    user('内部提醒不应显示', { isMeta: true }),
    { type: 'user', timestamp: '2026-12-27T08:01:00.000Z', isCompactSummary: true, message: { role: 'user', content: 'This session is being continued from a previous conversation. Summary here.' } },
    user('<task-notification>\n<task-id>x</task-id>\n finished\n</task-notification>', { origin: { kind: 'task-notification' }, promptSource: 'system' }),
    user('<command-name>/autocompact</command-name>\n<command-message>autocompact</command-message>', {}),
    user('继续', { origin: { kind: 'human' }, promptSource: 'typed', timestamp: '2026-12-27T08:02:00.000Z' }),
    asst('a4', 'msg_2', [{ type: 'text', text: '收到。\n\n```js\nconst x = 1;\n```' }], 'claude-fable-5-2', '2026-12-27T08:02:01.000Z'),
    '{"type":"user", broken',
    { type: 'ai-title', aiTitle: '最终标题', sessionId: 'session-fixture' },
  ];
  fs.writeFileSync(file, jsonl(rows));
  const { conv, meta, diagnostics } = await normalizeTranscript(file, { assetsDir: assets });
  assert.equal(meta.title, '最终标题');
  assert.equal(meta.model, 'claude-fable-5-2');
  assert.equal(meta.cwd, '/Users/test/proj');
  assert.equal(meta.transcriptVersion, '2.1.358');
  assert.equal(meta.automated, false);
  assert.deepEqual(meta.stats, { turns: 2, replies: 2, tools: 2, notices: 3 });
  assert.equal(diagnostics.badLines, 1);
  assert.equal(diagnostics.compactCount, 1);
  const roles = conv.messages.map(m => m.role);
  assert.deepEqual(roles, ['user', 'assistant', 'tool', 'tool', 'notice', 'notice', 'notice', 'user', 'assistant']);
  const text = JSON.stringify(conv);
  assert.ok(!text.includes('PRIVATE_CHAIN_OF_THOUGHT'), 'thinking blocks must never be projected');
  assert.ok(!text.includes('telemetry that must be skipped'));
  assert.ok(!text.includes('内部提醒不应显示'));
  const [, a, t1, t2] = conv.messages;
  assert.equal(a.content, '**先看代码。**'); // duplicate text is not concatenated twice
  assert.equal(a.model, 'claude-opus-5-6');
  assert.equal(t1.name, 'Bash'); assert.deepEqual(t1.input, { command: 'echo ok' });
  assert.equal(t1.output, 'ok output'); assert.equal(t1.pending, false); assert.equal(t1.isError, false);
  assert.equal(t2.output, '这是图片'); assert.equal(t2.pending, false);
  assert.equal(t2.images.length, 1); assert.equal(t2.images[0].mime, 'image/png');
  const saved = locateAsset(assets, t2.images[0].id);
  assert.ok(saved && saved.mime === 'image/png');
  assert.deepEqual(fs.readFileSync(saved.path), Buffer.from(PNG, 'base64'));
  assert.equal(fs.statSync(saved.path).mode & 0o777, 0o600);
  const notices = conv.messages.filter(m => m.role === 'notice');
  assert.deepEqual(notices.map(n => n.subtype), ['compact', 'task', 'command']);
  assert.match(conv.messages.at(-1).content, /const x = 1/);
  assert.equal(meta.updatedAt, Math.round(fs.statSync(file).mtimeMs));
  assert.equal(meta.version, `${fs.statSync(file).size}:${meta.updatedAt}`);
});

test('normalizeTranscript handles SDK probes, interrupts, orphan tools, errors and pending tools', async () => {
  const dir = tmp('cad-local-edge-');
  const file = path.join(dir, 'edge.jsonl');
  const rows = [
    asst('x1', 'msg_x', [{ type: 'tool_use', id: 't-pending', name: 'Bash', input: { command: 'sleep 99' } }], 'claude-opus-5-6', '2026-12-27T08:00:00.000Z'),
    { type: 'user', timestamp: '2026-12-27T08:00:01.000Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't-orphan', content: [{ type: 'text', text: 'orphan output' }], is_error: true }] } },
    { type: 'user', timestamp: '2026-12-27T08:00:02.000Z', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } },
    user('Reply with exactly: ok', { origin: undefined, promptSource: 'sdk', timestamp: '2026-12-27T08:00:03.000Z' }),
    { type: 'assistant', uuid: 'x2', timestamp: '2026-12-27T08:00:04.000Z', message: { id: 'synthetic1', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'No response requested.' }] } },
    user('   ', {}),
  ];
  fs.writeFileSync(file, jsonl(rows));
  const { conv, meta } = await normalizeTranscript(file, { stat: fs.statSync(file), registry: { name: '注册表名称', cwd: '/override', startedAt: 123 } });
  assert.equal(meta.model, 'claude-opus-5-6', 'tool-only records still carry the live model');
  assert.equal(meta.title, '注册表名称');
  assert.equal(meta.cwd, '/override');
  assert.equal(meta.createdAt, 123);
  assert.equal(meta.automated, true, 'all prompts from SDK → marked as automated probe');
  const tool1 = conv.messages.find(m => m.id === 't-pending');
  assert.equal(tool1.pending, true); assert.equal(tool1.output, '');
  const orphan = conv.messages.find(m => m.id === 't-orphan');
  assert.equal(orphan.orphan, true); assert.equal(orphan.isError, true); assert.equal(orphan.output, 'orphan output'); assert.equal(orphan.name, 'Tool');
  const interrupt = conv.messages.find(m => m.role === 'notice');
  assert.equal(interrupt.subtype, 'interrupt'); assert.equal(interrupt.content, '[Request interrupted by user]');
  assert.equal(conv.messages.filter(m => m.role === 'user').length, 1);
  assert.equal(meta.model, 'claude-opus-5-6', 'a real tool-only assistant record advertises its model; the later synthetic record is ignored');
  assert.notEqual(meta.model, '<synthetic>');
  assert.equal(conv.messages.find(m => m.content === 'No response requested.').model, '<synthetic>');
});

test('fallbackTitle makes compact readable titles', () => {
  assert.equal(fallbackTitle(null), '未命名会话');
  assert.equal(fallbackTitle('  ## Hello **world**  '), 'Hello world');
  assert.equal(fallbackTitle('only line'), 'only line');
  assert.equal(Array.from(fallbackTitle('# ' + '长'.repeat(40))).length, 31); // 30 chars + ellipsis
  assert.ok(fallbackTitle('   ').length > 0);
});

test('LocalVault discovers nested transcripts, applies live registry status and refreshes on append/delete', async () => {
  const base = tmp('cad-vault-');
  const projects = path.join(base, 'projects'), registry = path.join(base, 'sessions');
  fs.mkdirSync(path.join(projects, '-Users-test-nested', 'sub'), { recursive: true });
  fs.mkdirSync(registry, { recursive: true });
  const liveFile = path.join(projects, '-Users-test', 'live-1.jsonl');
  const nestedFile = path.join(projects, '-Users-test-nested', 'sub', 'closed-2.jsonl');
  fs.mkdirSync(path.dirname(liveFile));
  fs.writeFileSync(liveFile, jsonl([user('第一句'), asst('l1', 'm1', [{ type: 'text', text: '第一答' }])]));
  fs.writeFileSync(nestedFile, jsonl([user('嵌套目录里的会话')]));
  const regFile = path.join(registry, `${process.pid}.json`);
  fs.writeFileSync(regFile, JSON.stringify({ pid: process.pid, sessionId: 'live-1', cwd: '/Users/test', name: '实时窗口名称', status: 'busy', startedAt: 1700000000000 }));
  fs.writeFileSync(path.join(registry, '999999.json'), JSON.stringify({ pid: 999999, sessionId: 'live-1', name: 'stale', status: 'busy' }));
  const vault = new LocalVault({ projectsDir: projects, registryDir: registry, cacheDir: path.join(base, 'cache'), assetsDir: path.join(base, 'assets'), throttleMs: 0 });
  await vault.init();
  assert.equal(vault.listMeta().length, 2, 'recursive scan finds nested project transcripts');
  const live = vault.metas.get('live-1');
  assert.equal(live.live, true); assert.equal(live.status, 'busy'); assert.equal(live.pid, process.pid); assert.equal(live.title, '实时窗口名称');
  const closed = vault.metas.get('closed-2');
  assert.equal(closed.live, false); assert.equal(closed.status, 'closed');
  assert.equal(vault.getConversation('closed-2').messages[0].content, '嵌套目录里的会话');
  assert.equal(vault.getConversation('does-not-exist'), null);

  // A refresh where nothing changed must settle cleanly and not strand the in-flight marker.
  await vault.refresh({ force: true }); await vault.refresh({ force: true });
  assert.equal(vault._refreshing, null);
  assert.equal(vault.diagnostics.rebuilt, 2, 'cache hits are not rebuilds');

  // Append a turn and flip registry status: a forced refresh must see both.
  fs.appendFileSync(liveFile, jsonl([user('第二句'), asst('l2', 'm2', [{ type: 'text', text: '第二答' }], 'claude-fable-5-2')]));
  fs.writeFileSync(regFile, JSON.stringify({ pid: process.pid, sessionId: 'live-1', cwd: '/Users/test', name: '实时窗口名称', status: 'idle', startedAt: 1700000000000 }));
  await vault.refresh({ force: true });
  const updated = vault.getConversation('live-1');
  assert.equal(updated.stats.turns, 2); assert.equal(updated.model, 'claude-fable-5-2'); assert.equal(updated.status, 'idle'); assert.equal(updated.live, true);
  assert.equal(updated.messages.at(-1).content, '第二答');

  // Claude Code reports "waiting" while an interactive question is open. It must never be collapsed to idle.
  fs.writeFileSync(regFile, JSON.stringify({ pid: process.pid, sessionId: 'live-1', cwd: '/Users/test', name: '实时窗口名称', status: 'waiting', waitingFor: 'input needed', startedAt: 1700000000000 }));
  await vault.refresh({ force: true });
  const waiting = vault.getConversation('live-1');
  assert.equal(waiting.status, 'waiting'); assert.equal(waiting.live, true); assert.equal(waiting.waitingFor, 'input needed');
  assert.equal(vault.getRegistry('live-1').status, 'waiting');
  const unknownStatus = JSON.parse(fs.readFileSync(regFile, 'utf8')); unknownStatus.status = 'something-new';
  fs.writeFileSync(regFile, JSON.stringify(unknownStatus)); await vault.refresh({ force: true });
  assert.equal(vault.getConversation('live-1').status, 'idle', 'unknown registry values fall back to idle, not busy');

  // Process gone → closed. A second vault instance should reuse normalized disk caches.
  fs.unlinkSync(regFile);
  await vault.refresh({ force: true });
  assert.equal(vault.metas.get('live-1').live, false);
  const vault2 = new LocalVault({ projectsDir: projects, registryDir: registry, cacheDir: path.join(base, 'cache'), assetsDir: path.join(base, 'assets'), throttleMs: 0 });
  await vault2.init();
  assert.equal(vault2.diagnostics.fromCache, 2);
  assert.equal(vault2.getConversation('live-1').messages.length, 4);

  fs.unlinkSync(nestedFile);
  await vault2.refresh({ force: true });
  assert.equal(vault2.metas.has('closed-2'), false);
  assert.equal(vault2.listMeta().length, 1);
});
