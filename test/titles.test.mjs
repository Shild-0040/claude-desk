import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MAX_TITLE_CHARS, isAutoTitle, cleanTitleInput, folderLabel, defaultWindowTitle,
  firstUserPrompt, readableTitle, TitleStore,
} from '../src/titles.mjs';

test('titles: CLI auto codes and placeholders are recognised, real names are not', () => {
  for (const code of ['agent-1e', 'agent-68', 'agent-b0', 'agent-84', 'agent-cb', 'worker-8e', 'worker-e8', 'bot-2f', 'win-cc-01', 'ci-00']) {
    assert.equal(isAutoTitle(code), true, code);
  }
  for (const empty of ['', '   ', null, undefined, 42, {}, '新会话', '新窗口', '未命名', '新会话 3', '新会话12', 'Untitled', ' untitled session ', 'New chat', 'New Session', '11111111-2222-4333-8444-555555555555']) {
    assert.equal(isAutoTitle(empty), true, JSON.stringify(empty));
  }
  for (const real of ['Claude Code 模型兜底配置', '你好', 'fix-bug', 'agent', '帮我写周报', '修复登录-2F', 'agent-1', 'agent-1e2', '2026 年终总结', 'worker-8e 的升级']) {
    assert.equal(isAutoTitle(real), false, real);
  }
});

test('titles: owner input is tidied, measured in characters, and validated', () => {
  assert.equal(cleanTitleInput('  周报整理  '), '周报整理');
  assert.equal(cleanTitleInput('第一行\n第二行\t第三列'), '第一行 第二行 第三列');
  assert.equal(cleanTitleInput('a\u200bb\u2060c\ufeffd'), 'abcd');
  assert.equal(cleanTitleInput('多个   空格'), '多个 空格');
  assert.equal(cleanTitleInput('e\u0301'), '\u00e9', 'NFC normalisation');
  assert.equal(cleanTitleInput('  x  '), 'x');
  assert.equal(cleanTitleInput(''), '', 'empty means back to automatic');
  assert.equal(cleanTitleInput(' \n\t '), '');
  assert.equal(cleanTitleInput('a\u0000b\u001bc\u007fd'), 'abcd');
  const emoji = '😀'.repeat(MAX_TITLE_CHARS);
  assert.equal(Array.from(cleanTitleInput(emoji)).length, 48, 'emoji count as one character each');
  assert.equal(cleanTitleInput(emoji), emoji);
  assert.equal(cleanTitleInput('字'.repeat(48)), '字'.repeat(48));
  for (const raw of [emoji + '😀', '字'.repeat(49), '  ' + 'a'.repeat(49) + '  ']) {
    assert.throws(() => cleanTitleInput(raw), (e) => e.code === 'title_too_long');
  }
  for (const bad of [null, undefined, 42, ['x'], { title: 'x' }, true]) {
    assert.throws(() => cleanTitleInput(bad), (e) => e.code === 'invalid_title');
  }
});

test('titles: folder labels read the same on both computers', () => {
  assert.equal(folderLabel('/Users/dev'), '个人目录');
  assert.equal(folderLabel('/Users/dev/'), '个人目录');
  assert.equal(folderLabel('/home/ada'), '个人目录');
  assert.equal(folderLabel('/Users/dev/studio/aurora'), 'aurora');
  assert.equal(folderLabel('/tmp'), 'tmp');
  assert.equal(folderLabel('/'), '');
  assert.equal(folderLabel('C:\\Users\\dev'), '个人目录');
  assert.equal(folderLabel('C:\\Users\\dev\\'), '个人目录');
  assert.equal(folderLabel('c:\\users\\dev\\projects\\desk'), 'desk');
  assert.equal(folderLabel('D:\\work'), 'work');
  assert.equal(folderLabel(''), '');
  assert.equal(folderLabel(null), '');
});

test('titles: an unnamed window gets folder + creation clock, and a real title always wins', () => {
  const at = new Date(2026, 11, 28, 9, 5).getTime();
  assert.equal(defaultWindowTitle({ cwd: '/Users/dev/proj', startedAt: at }), 'proj · 新窗口 09:05');
  assert.equal(defaultWindowTitle({ cwd: '/Users/dev', startedAt: at }), '个人目录 · 新窗口 09:05');
  assert.equal(defaultWindowTitle({ cwd: '', startedAt: at }), '新窗口 09:05');
  assert.equal(defaultWindowTitle({ cwd: 'C:\\Users\\dev\\proj' }), 'proj · 新窗口');
  assert.equal(defaultWindowTitle(), '新窗口');

  assert.equal(readableTitle('Claude Code 模型兜底配置', { cwd: '/Users/dev/proj', startedAt: at }), 'Claude Code 模型兜底配置');
  for (const code of ['agent-1e', 'worker-8e', 'bot-2f', '新会话', '', null]) {
    assert.equal(readableTitle(code, { cwd: '/Users/dev/proj', startedAt: at }), 'proj · 新窗口 09:05', String(code));
  }
  // Before the first answer there may be no title yet: summarise the first prompt instead of showing a code.
  assert.equal(readableTitle('agent-1e', { cwd: '/Users/dev/proj', startedAt: at, firstPrompt: '帮我把周报里的数据核对一下，然后发给团队' }),
    readableTitle('', { firstPrompt: '帮我把周报里的数据核对一下，然后发给团队' }));
  assert.ok(!isAutoTitle(readableTitle('agent-1e', { firstPrompt: '帮我写一个脚本' })), 'a prompt-derived title is meaningful');
  // A prompt alone cannot rescue a placeholder result, and an owner title is never replaced by a prompt.
  assert.equal(readableTitle('agent-1e', { cwd: '/tmp', startedAt: at, firstPrompt: '   ' }), 'tmp · 新窗口 09:05');
  assert.equal(readableTitle('我的窗口', { firstPrompt: '第一句话' }), '我的窗口');
  assert.equal(readableTitle('agent-1e', { cwd: '/tmp', startedAt: at, firstPrompt: '   ' }), 'tmp · 新窗口 09:05');
});

test('titles: firstUserPrompt skips assistant, tool-result and empty user entries', () => {
  assert.equal(firstUserPrompt(null), null);
  assert.equal(firstUserPrompt([]), null);
  assert.equal(firstUserPrompt([{ role: 'assistant', content: '回复' }]), null);
  assert.equal(firstUserPrompt([{ role: 'user', content: '   ' }, { role: 'user', content: [{ type: 'tool_result', content: 'x' }] }]), null);
  assert.equal(firstUserPrompt([{ role: 'assistant', content: 'a' }, { role: 'user', content: '真正的第一句' }, { role: 'user', content: '第二句' }]), '真正的第一句');
  assert.equal(firstUserPrompt([{ role: 'user', content: [{ type: 'text', text: '分段' }, { type: 'image' }, { type: 'text', text: '内容' }] }]), '分段 内容');
});

test('titles: TitleStore keeps owner names in a private overlay and rolls back on failure', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cad-titles-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'nested', 'titles.json');
  const store = new TitleStore({ file });
  const key = 'mac:11111111-2222-4333-8444-555555555555';
  assert.equal(store.get(key), null); assert.equal(store.isCustom(key), false);
  assert.equal(store.apply(key, '自动标题'), '自动标题');
  assert.equal(fs.existsSync(file), false, 'nothing is written until the owner names something');

  let saved = store.set(key, '  周报核对  ');
  assert.deepEqual(saved, { title: '周报核对', custom: true });
  assert.equal(store.get(key), '周报核对'); assert.equal(store.isCustom(key), true);
  assert.equal(store.apply(key, '自动标题'), '周报核对');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  let disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(disk.titles), [key]); assert.equal(disk.titles[key].title, '周报核对'); assert.ok(disk.titles[key].updatedAt > 0);

  // A fresh instance (new process) reads the same overlay.
  const reopened = new TitleStore({ file });
  assert.equal(reopened.apply(key, '自动标题'), '周报核对');
  for (const k of ['win:cc:win-cc-1', 'win:ds:win-ds-1', 'web:web-1', 'win:cc:session-577bc759-0000', 'mac:session-fc61942f-1111']) {
    reopened.set(k, `名字 ${k.slice(0, 6)}`);
    assert.equal(reopened.isCustom(k), true, k);
  }
  assert.equal(new TitleStore({ file }).get('win:ds:win-ds-1'), '名字 win:ds');

  // Saving an empty title removes only that entry and returns to automatic naming.
  saved = reopened.set(key, '   ');
  assert.deepEqual(saved, { title: null, custom: false });
  assert.equal(reopened.isCustom(key), false); assert.equal(reopened.apply(key, '自动标题'), '自动标题');
  disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(Object.keys(disk.titles).includes(key), false);
  assert.equal(new TitleStore({ file }).isCustom(key), false);

  // Rejected input leaves the stored name untouched.
  reopened.set(key, '保留我');
  for (const [raw, code] of [['字'.repeat(49), 'title_too_long'], [12, 'invalid_title'], [null, 'invalid_title']]) {
    assert.throws(() => reopened.set(key, raw), (e) => e.code === code);
  }
  assert.equal(reopened.get(key), '保留我');
  assert.equal(new TitleStore({ file }).get(key), '保留我');
  for (const badKey of ['', 'linux:x', 'mac:', 'mac:a/b', 'win:web:x', 'win:cc:a b', null, 7]) {
    assert.throws(() => reopened.set(badKey, '名字'), (e) => e.code === 'invalid_key', String(badKey));
  }
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['titles.json'], 'no temp files left behind');
});

test('titles: TitleStore tolerates missing or corrupt files and rolls back memory when the disk write fails', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cad-titles-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'titles.json');
  const memoryOnly = new TitleStore(); memoryOnly.set('mac:abc', '只在内存'); assert.equal(memoryOnly.get('mac:abc'), '只在内存');

  fs.writeFileSync(file, '{"format":1,"titles":'); assert.equal(new TitleStore({ file }).get('mac:abc'), null, 'truncated file behaves as empty');
  fs.writeFileSync(file, JSON.stringify({ format: 1, titles: { 'mac:ok': { title: '  可用  ', updatedAt: 5 }, 'mac:num': { title: 42 }, 'mac:long': { title: 'x'.repeat(60) }, 'bad key': { title: '忽略' }, 'win:cc:w': '旧格式字符串' } }));
  const store = new TitleStore({ file });
  assert.equal(store.get('mac:ok'), '可用'); assert.equal(store.get('mac:num'), null); assert.equal(store.get('mac:long'), null); assert.equal(store.get('bad key'), null);
  assert.equal(store.get('win:cc:w'), '旧格式字符串');

  // Simulate a full disk / read-only directory: the in-memory state must not claim a name that was not persisted.
  if (process.getuid?.() === 0) return;
  const locked = path.join(dir, 'locked'); fs.mkdirSync(locked); fs.chmodSync(locked, 0o500);
  try {
    const failing = new TitleStore({ file: path.join(locked, 'titles.json') });
    assert.throws(() => failing.set('mac:abc', '写不进去'));
    assert.equal(failing.isCustom('mac:abc'), false);
    assert.equal(failing.apply('mac:abc', '自动'), '自动');
    // A failed update of an existing entry keeps the previous name.
    failing.map.set('mac:abc', { title: '旧名', updatedAt: 1 });
    assert.throws(() => failing.set('mac:abc', '新名'));
    assert.equal(failing.get('mac:abc'), '旧名');
    assert.deepEqual(fs.readdirSync(locked), [], 'no temp file survived the failed write');
  } finally { fs.chmodSync(locked, 0o700); }
});
