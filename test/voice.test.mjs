// Voice backend: pure text helpers, the durable idea inbox, the whisper/say
// service (driven by fake executables so CI needs no speech tools) and the HTTP API.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { VoiceInbox, VOICE_ID_RE, newVoiceId } from '../src/voice-inbox.mjs';
import { VoiceService, VoiceError, normalizeTranscript, speakableText, resolveVoiceConfig, voiceModelDirs, assessTranscript } from '../src/voice.mjs';
import { createDesk } from '../src/server.mjs';
import { hashPasscode } from '../src/auth.mjs';

const tmp = (t, prefix = 'cad-voice-') => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ } }); return d; };
const wavFixture = () => { const b = Buffer.alloc(44 + 320); b.write('RIFF', 0); b.writeUInt32LE(36 + 320, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(320, 40); return b; };

// ───────────────────────────── pure helpers ─────────────────────────────

test('normalizeTranscript keeps the words, drops whisper timestamps and sound-only annotations, and joins segments naturally', () => {
  assert.equal(normalizeTranscript(''), '');
  assert.equal(normalizeTranscript(null), '');
  assert.equal(normalizeTranscript('[00:00:00.000 --> 00:00:02.100] 你好,世界?这是语音识别测试.\n[BLANK_AUDIO]\n(音乐)\n♪\n'), '你好，世界？这是语音识别测试。');
  assert.equal(normalizeTranscript('first line\nsecond line\n'), 'first line second line');
  assert.equal(normalizeTranscript('把语音变成文字\n全部记录下来，\n'), '把语音变成文字全部记录下来，');
  assert.equal(normalizeTranscript('用 Claude Code 写\nDeepSeek 也行'), '用 Claude Code 写 DeepSeek 也行');
  assert.equal(normalizeTranscript('版本 1.3.0 很好用\n'), '版本 1.3.0 很好用');
  assert.equal(normalizeTranscript('[Music]\n（掌声）\nUm, hello there.\n'), 'Um, hello there.');
  assert.equal(normalizeTranscript('   \n\n'), '');
});

test('speakableText reads prose, skips code fences with a short note, and never speaks raw markdown syntax', () => {
  const note = speakableText('## 你好\n\n1. **第一步**：打开 `config.json`\n2. 参考 [文档](https://example.com/a)\n\n- 结束');
  assert.equal(note.text, '你好\n第一步：打开 config.json\n参考 文档\n结束');
  assert.equal(note.truncated, false);
  const table = speakableText('| 项目 | 状态 |\n|---|---|\n| 语音 | 完成 |\n| 记录 | 已保存 |');
  assert.equal(table.text, '项目，状态\n语音，完成\n记录，已保存');
  const code = speakableText('先说结论。\n\n```js\nconst secret = 1;\n```\n\n然后这样做。');
  assert.ok(!code.text.includes('const secret'), 'code is not read aloud');
  assert.ok(code.text.includes('先说结论。') && code.text.includes('然后这样做。'));
  assert.ok(code.text.includes('代码'));
  assert.equal(speakableText('```\nonly code\n```').text, '这里有一段代码或命令，请看屏幕。');
  assert.deepEqual([speakableText('').text, speakableText('   \n').originalChars], ['', 4]);
  assert.equal(speakableText('**粗体**、*斜体*、~~删除~~、<b>标签</b>、https://example.com/x').text, '粗体、斜体、删除、标签、（链接）');
  assert.ok(!speakableText('看这个 ![图](data:image/png;base64,AAAA) 就好').text.includes('base64'));
  const long = '第一句话。'.repeat(50) + '结尾没有标点的一段很长文字';
  const cut = speakableText(long, { maxChars: 60 });
  assert.equal(cut.truncated, true);
  assert.ok(cut.spokenChars <= 60 && cut.spokenChars >= 36);
  assert.ok(cut.text.endsWith('……先读到这里，完整内容请看屏幕。'));
  assert.ok(cut.text.startsWith('第一句话。') && !cut.text.includes('结尾没有标点'));
  assert.equal(speakableText('短句', { maxChars: 60 }).truncated, false);
  const noBoundary = speakableText('字'.repeat(100), { maxChars: 40 });
  assert.equal(noBoundary.truncated, true);
  assert.ok(noBoundary.text.startsWith('字'.repeat(40) + '……'));
});

test('resolveVoiceConfig applies defaults, clamps unsafe numbers and honours explicit overrides', () => {
  const home = '/home/tester';
  const d = resolveVoiceConfig({}, { home, env: { PATH: '' } });
  assert.equal(d.language, 'zh'); assert.equal(d.ttsVoice, 'Tingting'); assert.equal(d.ttsRate, 200);
  // A full 12 s utterance at 16 kHz mono s16 (44-byte header + 384000 bytes) must still fit one relay request (512 KiB).
  assert.equal(d.maxAudioBytes, 384 * 1024);
  assert.ok(44 + 12 * 16000 * 2 <= d.maxAudioBytes);
  assert.equal(resolveVoiceConfig({ maxAudioBytes: 1 }, { home, env: {} }).maxAudioBytes, 64 * 1024);
  assert.ok(d.modelDirs.includes('/home/tester/Library/Caches/claude-desk/models'));
  assert.ok(d.modelDirs.includes('/home/tester/.cache/claude-desk/models'));
  const c = resolveVoiceConfig({ enabled: true, ttsRate: 9999, threads: 0, maxSpeakChars: 1, maxAudioSeconds: 9999, language: 'zh-CN!' }, { home, env: { XDG_CACHE_HOME: '/x/cache' } });
  assert.equal(c.ttsRate, 300); assert.equal(c.threads, 1); assert.equal(c.maxSpeakChars, 60); assert.equal(c.maxAudioSeconds, 60);
  assert.equal(c.language, 'zh', 'unsafe language values fall back');
  assert.ok(c.modelDirs.includes('/x/cache/claude-desk/models'));
  assert.equal(resolveVoiceConfig({ enabled: false }).enabled, false);
  assert.equal(resolveVoiceConfig({}, { env: { CD_VOICE_DISABLED: '1' } }).enabled, false);
  assert.equal(resolveVoiceConfig({ prompt: null }).prompt, '');
  assert.ok(voiceModelDirs({ home, env: { CD_VOICE_MODEL_DIR: '~/models' } }).includes('/home/tester/models'));
});

// ───────────────────────────── durable inbox ─────────────────────────────

test('idea inbox appends every entry durably, reloads after a crash, and ignores only a torn final line', (t) => {
  const dir = tmp(t);
  let clock = 1000;
  const inbox = new VoiceInbox({ dir, now: () => ++clock });
  const a = inbox.add({ text: '  第一个想法：\n把语音全部记下来  ', callId: 'c_0123456789', session: { key: 'mac:s1', title: '产品讨论' }, durationMs: 1800.4 });
  assert.equal(a.duplicate, false);
  assert.match(a.entry.id, VOICE_ID_RE);
  assert.equal(a.entry.text, '第一个想法：\n把语音全部记下来');
  assert.equal(a.entry.speaker, 'you'); assert.equal(a.entry.source, 'manual'); assert.equal(a.entry.durationMs, 1800);
  assert.deepEqual(a.entry.session, { key: 'mac:s1', title: '产品讨论' });
  const b = inbox.add({ id: 'v_0123456789abcdef', text: '第二个想法', speaker: 'claude', source: 'reply', callId: 'c_0123456789' });
  assert.equal(b.entry.id, 'v_0123456789abcdef');
  assert.equal(b.entry.callId, 'c_0123456789');
  const again = inbox.add({ id: 'v_0123456789abcdef', text: '不应覆盖原文' });
  assert.equal(again.duplicate, true); assert.equal(again.entry.text, '第二个想法');
  assert.equal(inbox.count, 2);
  // A crash mid-append leaves half a JSON line; everything acknowledged before it survives.
  fs.appendFileSync(inbox.file, '{"op":"add","entry":{"id":"v_dead');
  const reloaded = new VoiceInbox({ dir });
  assert.deepEqual(reloaded.list().map(e => e.text), ['第二个想法', '第一个想法：\n把语音全部记下来']);
  assert.deepEqual(reloaded.list({ speaker: 'you' }).map(e => e.text), ['第一个想法：\n把语音全部记下来']);
  assert.equal(reloaded.list({ callId: 'c_0123456789' }).length, 2);
  assert.deepEqual(reloaded.list({ limit: 1 }).map(e => e.text), ['第二个想法']);
  assert.deepEqual(reloaded.get('v_0123456789abcdef').text, '第二个想法');
});

test('idea inbox edits and deletes are persisted, validated, and deleting an entry removes its recording', (t) => {
  const dir = tmp(t);
  const inbox = new VoiceInbox({ dir });
  const id = 'v_aaaaaaaaaaaaaaaa';
  const audioName = inbox.saveAudio(id, '.wav', wavFixture());
  assert.equal(audioName, `${id}.wav`);
  assert.equal(inbox.add({ id, text: '原话', speaker: 'you', audio: audioName }).duplicate, false);
  assert.equal(inbox.get(id).audioUrl, `/api/voice/audio/${id}`);
  // audioFile only serves files that belong to a live entry, with a strict name shape.
  assert.equal(inbox.audioFile(id).mime, 'audio/wav');
  assert.equal(inbox.audioFile('v_ffffffffffffffff'), null);
  assert.throws(() => inbox.saveAudio('../escape', '.wav', Buffer.from('x')));
  assert.equal(inbox.saveAudio('v_bbbbbbbbbbbbbbbb', '.exe', Buffer.from('x')), 'v_bbbbbbbbbbbbbbbb.wav');

  const good = new VoiceInbox({ dir, now: () => 5000 });
  const edited = good.edit(id, '  改过的想法  ');
  assert.equal(edited.entry.text, '改过的想法'); assert.equal(edited.entry.editedAt, 5000); assert.equal(edited.entry.audio, `${id}.wav`);
  assert.equal(good.edit(id, '   ').error, 'empty_text');
  assert.equal(good.edit('v_ffffffffffffffff', 'x').error, 'not_found');
  assert.equal(good.edit('../x', 'x').error, 'not_found');
  const reloaded = new VoiceInbox({ dir });
  assert.equal(reloaded.get(id).text, '改过的想法');
  assert.equal(reloaded.get(id).audio, `${id}.wav`);
  assert.equal(fs.existsSync(path.join(dir, 'audio', `${id}.wav`)), true);

  const removed = reloaded.delete(id);
  assert.deepEqual(removed, { ok: true, id });
  assert.equal(reloaded.get(id), null);
  assert.equal(reloaded.audioFile(id), null);
  assert.equal(fs.existsSync(path.join(dir, 'audio', `${id}.wav`)), false, 'recording is deleted with its entry');
  assert.equal(reloaded.delete(id).error, 'not_found');
  const finalReload = new VoiceInbox({ dir });
  assert.equal(finalReload.count, 0);
  assert.equal(finalReload.add({ text: 'a\u0000b\u0007c\u001b' }).entry.text, 'abc');
  assert.equal(finalReload.add({ id: '../evil', text: 'x' }).error, 'bad_id');
  assert.equal(finalReload.add({ text: 'x', speaker: 'robot' }).error, 'bad_speaker');
  assert.equal(finalReload.add({ text: '   ' }).error, 'empty_text');
  assert.equal(finalReload.add({ id: newVoiceId(), text: 'x', audio: 'other.wav' }).error, 'bad_audio');
  assert.equal(finalReload.add({ text: 'x', callId: 'not-a-call' }).entry.callId, null);
  assert.equal(finalReload.add({ text: 'x'.repeat(60000) }).entry.truncated, true);
  assert.equal(Array.from(finalReload.list()[0].text).length, 50000);
  assert.equal(finalReload.get(newVoiceId()), null);
});

test('idea inbox keeps a doubtful transcript as a flagged guess with its recording, and a saved edit clears the flag durably', (t) => {
  const dir = tmp(t);
  const inbox = new VoiceInbox({ dir });
  const id = 'v_cccccccccccccccc';
  const audio = inbox.saveAudio(id, '.wav', wavFixture());
  const added = inbox.add({ id, text: '幻的鱼、幻的鱼、幻的鱼。', speaker: 'you', source: 'call', audio, uncertain: true, uncertainReason: 'repeat', confidence: 0.6224 });
  assert.equal(added.duplicate, false);
  assert.equal(added.entry.uncertain, true); assert.equal(added.entry.uncertainReason, 'repeat'); assert.equal(added.entry.confidence, 0.622); assert.equal(added.entry.audio, audio);
  // Reason and confidence are constrained before they reach the append-only journal.
  const odd = inbox.add({ text: '一个猜测', uncertain: true, uncertainReason: 'made-up', confidence: 9 });
  assert.equal(odd.entry.uncertainReason, 'uncertain'); assert.equal(odd.entry.confidence, 1);
  const normal = inbox.add({ text: '一句确认过的话', uncertain: false, uncertainReason: 'repeat', confidence: 0.2 });
  assert.equal('uncertain' in normal.entry, false); assert.equal('confidence' in normal.entry, false);
  const reopened = new VoiceInbox({ dir });
  assert.equal(reopened.get(id).uncertain, true); assert.equal(reopened.get(id).confidence, 0.622);
  // Saving the owner's corrected wording (even unchanged wording) is an explicit review.
  const reviewed = reopened.edit(id, '幻的鱼、幻的鱼、幻的鱼。');
  assert.equal(reviewed.entry.text, '幻的鱼、幻的鱼、幻的鱼。'); assert.equal(reviewed.entry.uncertain, undefined); assert.equal(reviewed.entry.uncertainReason, undefined); assert.equal(reviewed.entry.confidence, undefined);
  assert.equal(fs.existsSync(path.join(inbox.audioDir, audio)), true, 'review keeps the original recording');
  const again = new VoiceInbox({ dir });
  assert.equal(again.get(id).uncertain, undefined); assert.equal(again.get(id).confidence, undefined); assert.ok(again.get(id).editedAt > 0);
  assert.equal(again.get(odd.entry.id).uncertain, true, 'other drafts are unaffected');
});

test('assessTranscript sends clear speech on, but keeps weak scores in the draft for review', () => {
  const scored = (raw, probs, avgLogprob = -0.1) => assessTranscript(raw, {
    words: probs.map((probability, i) => ({ word: '词' + i, probability })), segments: [{ avg_logprob: avgLogprob, no_speech_prob: 0.02 }],
  });
  const clear = scored('今天下午我们讨论语音延迟。', [0.98, 0.96, 0.95, 0.97, 0.98, 0.99, 0.94, 0.96]);
  assert.equal(clear.text, '今天下午我们讨论语音延迟。'); assert.equal(clear.reliable, true); assert.equal(clear.reason, null); assert.equal(clear.scored, true);
  assert.ok(Math.abs(clear.meanWordProb - 0.96625) < 1e-9); assert.equal(clear.words, 8); assert.equal(clear.minWordProb, 0.94); assert.equal(clear.avgLogprob, -0.1);
  // Weak word scores alone are enough to withhold it, even without repetition.
  const guess = scored('嗯那个东西', [0.55, 0.62, 0.7, 0.62], -0.41);
  assert.equal(guess.reliable, false); assert.equal(guess.reason, 'uncertain'); assert.equal(guess.scored, true); assert.ok(Math.abs(guess.meanWordProb - 0.6225) < 1e-9);
  // Whisper's segment score can disagree with the token scores; either low signal withholds the guess.
  assert.equal(scored('可能的词语', [0.91, 0.93, 0.9, 0.92, 0.96], -1.2).reason, 'uncertain');
  assert.equal(scored('可能的词语', [0.98, 0.96, 0.97, 0.99, 0.95], -0.01).reliable, true);
  // Missing scores (the CLI fallback) still works, but is explicitly unscored.
  const plain = assessTranscript('  今天的想法，先记下来。\n', {});
  assert.equal(plain.text, '今天的想法，先记下来。'); assert.equal(plain.reliable, true); assert.equal(plain.scored, false); assert.equal(plain.words, 0);
  assert.equal(assessTranscript('，。', {}).reason, 'empty'); assert.equal(assessTranscript('', {}).confidence, null);
});

test('assessTranscript flags phantom boilerplate and repeated loops without needing confidence scores', () => {
  const high = (raw) => assessTranscript(raw, { words: [{ word: '词', probability: 0.99 }], segments: [{ avg_logprob: -0.01 }] });
  const loop = high('幻的鱼、幻的鱼、幻的鱼、幻的鱼。');
  assert.equal(loop.reliable, false); assert.equal(loop.reason, 'repeat'); assert.equal(loop.text, '幻的鱼、幻的鱼、幻的鱼、幻的鱼。');
  assert.equal(high('的鱼'.repeat(6)).reason, 'repeat');
  assert.equal(assessTranscript('幻的鱼、幻的鱼、幻的鱼、幻的鱼。', {}).reason, 'repeat', 'plain CLI output gets the same repetition screen');
  assert.equal(high('请不吝点赞 订阅 转发 打赏支持明镜与点点栏目').reason, 'filler');
  assert.equal(assessTranscript('谢谢观看！', {}).reason, 'filler');
  // Ordinary prose, including a repeated idea word, is not mistaken for a decoding loop.
  for (const s of ['嗯，其实我想先做核心体验，再把界面做得更漂亮。', '今天先记下这一点，明天再补充另一点。', '这个方案我觉得不错，就用它。', 'Hello, this is a normal English sentence.']) {
    assert.equal(high(s).reliable, true, s);
  }
  // The raw text stays available as a clearly flagged draft; the assessment never silently rewrites it.
  const mixed = high('第一点要快，第二点要准，第三点要好用。'); assert.equal(mixed.reliable, true); assert.equal(mixed.text, '第一点要快，第二点要准，第三点要好用。');
});

// ───────────────────────────── service ─────────────────────────────

function fakeBin(dir, name, body) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
}

test('VoiceService reports availability honestly and transcribes a WAV through whisper.cpp without touching the network', async (t) => {
  const dir = tmp(t);
  const model = path.join(dir, 'ggml-fake.bin'); fs.writeFileSync(model, 'model');
  const log = path.join(dir, 'whisper.log');
  const whisper = fakeBin(dir, 'fake-whisper', `echo "$@" >> '${log}'\nprintf '你好,世界?这是语音测试.\\n[BLANK_AUDIO]\\n'`);
  const inbox = new VoiceInbox({ dir: path.join(dir, 'inbox') });
  const svc = new VoiceService({ inbox, config: { whisperBin: whisper, modelPath: model, sayBin: '/nonexistent/say', ffmpegBin: '/nonexistent/ffmpeg', language: 'zh', threads: 3, prompt: '测试提示' } });
  t.after(() => svc.close());
  const st = svc.status();
  assert.equal(st.stt.available, true); assert.equal(st.stt.model, 'ggml-fake.bin'); assert.equal(st.stt.ffmpeg, false);
  assert.equal(st.tts.available, false); assert.equal(st.tts.reason, 'tts_unavailable');
  assert.equal(st.ready, false);
  const wav = path.join(dir, 'in.wav'); fs.writeFileSync(wav, wavFixture());
  const r = await svc.transcribeFile(wav, { ext: '.wav' });
  assert.equal(r.text, '你好，世界？这是语音测试。');
  const args = fs.readFileSync(log, 'utf8');
  assert.ok(args.includes(`-m ${model}`) && args.includes(`-f ${wav}`) && args.includes('-l zh') && args.includes('-t 3') && args.includes('-nt') && args.includes('-np'));
  assert.ok(args.includes('--prompt 测试提示'));
  // Non-WAV uploads need ffmpeg; its absence is a clear, actionable error, not a crash.
  await assert.rejects(() => svc.transcribeFile(wav, { ext: '.webm' }), (e) => e instanceof VoiceError && e.code === 'ffmpeg_missing' && e.status === 503);
  // A failing recogniser is reported without leaking process output.
  const bad = fakeBin(dir, 'bad-whisper', 'echo boom >&2; exit 3');
  const svc2 = new VoiceService({ inbox, config: { whisperBin: bad, modelPath: model, sayBin: '/nonexistent/say', ffmpegBin: '/nonexistent/ffmpeg' } });
  t.after(() => svc2.close());
  await assert.rejects(() => svc2.transcribeFile(wav, { ext: '.wav' }), (e) => e instanceof VoiceError && e.code === 'transcribe_failed' && e.status === 502);
});

function fakeWarmServer(dir, name, reply) {
  const log = path.join(dir, name + '.log');
  const js = path.join(dir, name + '.mjs');
  fs.writeFileSync(js, [
    "import http from 'node:http'; import fs from 'node:fs';",
    'const args = process.argv.slice(2); const get = (k) => args[args.indexOf(k) + 1];',
    'const port = Number(get("--port"));',
    `fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ event: "start", args }) + "\\n");`,
    `const reply = ${JSON.stringify(reply)};`,
    "const server = http.createServer((req, res) => {",
    "  if (req.url === '/health') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{\"status\":\"ok\"}'); return; }",
    "  if (req.method === 'POST' && req.url === '/inference') { const body = []; req.on('data', (d) => body.push(d)); req.on('end', () => {",
    `    fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ event: "infer", raw: Buffer.concat(body).toString("utf8") }) + "\\n");`,
    "    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(reply));",
    '  }); return; }',
    "  res.writeHead(404); res.end();",
    '});',
    "server.listen(port, '127.0.0.1', () => process.stderr.write('whisper server is listening on 127.0.0.1:' + port + '\\n'));",
    "process.on('SIGTERM', () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 100); });",
  ].join('\n'));
  const sh = path.join(dir, name);
  fs.writeFileSync(sh, `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, { mode: 0o755 });
  return { bin: sh, log };
}

const waitUntil = async (fn, ms = 5000) => { const until = Date.now() + ms; while (Date.now() < until) { if (fn()) return true; await new Promise((r) => setTimeout(r, 20)); } return !!fn(); };

test('VoiceService keeps whisper-server warm on loopback, reads scored transcripts from memory, and actually reuses the process', async (t) => {
  const dir = tmp(t);
  const model = path.join(dir, 'ggml-fake.bin'); fs.writeFileSync(model, 'model');
  const cliLog = path.join(dir, 'cli.log');
  const cli = fakeBin(dir, 'fake-whisper', `echo "$@" >> '${cliLog}'\nprintf '不应走到命令行\\n'`);
  const words = ['今天', '的', '想法', '，', '先', '记', '下来', '。'].map((word, i) => ({ word, probability: [0.98, 0.97, 0.96, 0.01, 0.99, 0.95, 0.98, 0.01][i] }));
  const reply = { text: '今天的想法，先记下来。', segments: [{ avg_logprob: -0.08, no_speech_prob: 0.02, words }] };
  const server = fakeWarmServer(dir, 'fake-whisper-server', reply);
  const logs = [];
  const inbox = new VoiceInbox({ dir: path.join(dir, 'inbox') });
  const svc = new VoiceService({ inbox, logger: (m) => logs.push(m), config: { whisperBin: cli, serverBin: server.bin, modelPath: model, sayBin: '/nonexistent/say', ffmpegBin: '/nonexistent/ffmpeg', threads: 2, language: 'zh', prompt: '测试提示' } });
  t.after(() => svc.close());
  assert.equal(await waitUntil(() => svc.status().stt.warmState === 'ready'), true, 'boot starts the recogniser in the background');
  assert.equal(svc.status().stt.warm, true); assert.equal(svc.status().stt.available, true);
  assert.ok(logs.some((m) => /warm recogniser ready on loopback :\d+/.test(m)));
  const wav = path.join(dir, 'in.wav'); fs.writeFileSync(wav, wavFixture());
  const first = await svc.transcribeFile(wav, { ext: '.wav' });
  assert.equal(first.text, '今天的想法，先记下来。'); assert.equal(first.reliable, true); assert.equal(first.reason, null);
  assert.ok(Math.abs(first.confidence - ((0.98 + 0.97 + 0.96 + 0.99 + 0.95 + 0.98) / 6)) < 1e-9, 'punctuation probabilities are ignored'); assert.equal(first.timing.engine, 'whisper-server'); assert.equal(first.timing.converted, false); assert.ok(first.timing.decodeMs >= 0 && first.timing.totalMs >= first.timing.decodeMs);
  const second = await svc.transcribeFile(wav, { ext: '.wav' });
  assert.equal(second.text, first.text); assert.equal(second.reliable, true); assert.equal(fs.existsSync(cliLog), false, 'warm path must not launch the CLI');
  const entries = fs.readFileSync(server.log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const starts = entries.filter((e) => e.event === 'start'), calls = entries.filter((e) => e.event === 'infer');
  assert.equal(starts.length, 1, 'one resident process serves both utterances'); assert.equal(calls.length, 2);
  const args = starts[0].args;
  assert.equal(args[args.indexOf('--host') + 1], '127.0.0.1'); assert.ok(Number(args[args.indexOf('--port') + 1]) > 0, 'uses an ephemeral loopback port by default');
  assert.equal(args[args.indexOf('-m') + 1], model); assert.equal(args[args.indexOf('-t') + 1], '2'); assert.equal(args[args.indexOf('-l') + 1], 'zh'); assert.ok(args.includes('-nt') && args.includes('-sns'));
  for (const c of calls) {
    assert.ok(c.raw.includes('name="file"') && c.raw.includes('utterance.wav') && c.raw.includes('RIFF'), 'sends the WAV in memory'); assert.ok(c.raw.includes('name="response_format"') && c.raw.includes('verbose_json'));
    assert.ok(c.raw.includes('name="temperature"') && c.raw.includes('0.0') && c.raw.includes('name="temperature_inc"') && c.raw.includes('name="prompt"'));
  }
  assert.deepEqual(fs.readdirSync(inbox.tmpDir), [], 'warm requests write no temporary audio');
  svc.close();
  assert.equal(svc.status().stt.warmState, 'fallback', 'closing stops the recogniser');
});

test('VoiceService flags a low-confidence warm transcript instead of calling it reliable', async (t) => {
  const dir = tmp(t);
  const model = path.join(dir, 'ggml-fake.bin'); fs.writeFileSync(model, 'model');
  const cli = fakeBin(dir, 'fake-whisper', "printf '不应走到命令行\\n'");
  const words = ['嗯', '那个', '东西', '。'].map((word, probability) => ({ word, probability }));
  words[0].probability = 0.55; words[1].probability = 0.62; words[2].probability = 0.7; words[3].probability = 0.01;
  const reply = { text: '嗯那个东西。', segments: [{ avg_logprob: -0.41, no_speech_prob: 0.18, words }] };
  const server = fakeWarmServer(dir, 'fake-weak-server', reply);
  const inbox = new VoiceInbox({ dir: path.join(dir, 'inbox') });
  const svc = new VoiceService({ inbox, config: { whisperBin: cli, serverBin: server.bin, modelPath: model, sayBin: '/nonexistent/say', ffmpegBin: '/nonexistent/ffmpeg' } });
  t.after(() => svc.close());
  const wav = path.join(dir, 'in.wav'); fs.writeFileSync(wav, wavFixture());
  const r = await svc.transcribeFile(wav, { ext: '.wav' });
  assert.equal(r.text, '嗯那个东西。'); assert.equal(r.reliable, false); assert.equal(r.reason, 'uncertain'); assert.equal(r.timing.engine, 'whisper-server');
  assert.ok(Math.abs(r.confidence - ((0.55 + 0.62 + 0.7) / 3)) < 1e-9, 'punctuation tokens are not counted as spoken words');
});

test('VoiceService falls back to whisper-cli when the resident engine cannot start, and can opt out of warming', async (t) => {
  const dir = tmp(t);
  const model = path.join(dir, 'ggml-fake.bin'); fs.writeFileSync(model, 'model');
  const cliLog = path.join(dir, 'cli.log');
  const cli = fakeBin(dir, 'fake-whisper', `echo "$@" >> '${cliLog}'\nprintf '这是备用识别,仍能记下想法.\\n'`);
  const dead = fakeBin(dir, 'fake-broken-server', 'echo "boom" >&2; exit 1');
  const inbox = new VoiceInbox({ dir: path.join(dir, 'inbox') });
  const svc = new VoiceService({ inbox, config: { whisperBin: cli, serverBin: dead, modelPath: model, sayBin: '/nonexistent/say', ffmpegBin: '/nonexistent/ffmpeg', threads: 1 } });
  t.after(() => svc.close());
  const wav = path.join(dir, 'in.wav'); fs.writeFileSync(wav, wavFixture());
  const r = await svc.transcribeFile(wav, { ext: '.wav' });
  assert.equal(r.text, '这是备用识别，仍能记下想法。'); assert.equal(r.reliable, true); assert.equal(r.reason, null); assert.equal(r.confidence, null); assert.equal(r.timing.engine, 'whisper-cli');
  assert.ok(fs.readFileSync(cliLog, 'utf8').includes(`-f ${wav}`), 'fallback runs the real CLI against the upload');
  assert.ok(['fallback', 'starting'].includes(svc.status().stt.warmState));

  const cliLog2 = path.join(dir, 'cli2.log');
  const cli2 = fakeBin(dir, 'fake-whisper-2', `echo "$@" >> '${cliLog2}'\nprintf '手动关闭常驻.\\n'`);
  const good = fakeWarmServer(dir, 'fake-unused-server', { text: '不应被调用', segments: [] });
  const plain = new VoiceService({ inbox, config: { whisperBin: cli2, serverBin: good.bin, modelPath: model, warmServer: false, sayBin: '/nonexistent/say', ffmpegBin: '/nonexistent/ffmpeg' } });
  t.after(() => plain.close());
  assert.equal(plain.status().stt.warm, false); assert.equal(plain.status().stt.warmState, 'off');
  const r2 = await plain.transcribeFile(wav, { ext: '.wav' });
  assert.equal(r2.text, '手动关闭常驻。'); assert.equal(r2.timing.engine, 'whisper-cli'); assert.equal(fs.existsSync(good.log), false, 'opt-out never launches the resident server');
  assert.ok(fs.existsSync(cliLog2));
});

test('VoiceService explains missing model or binaries instead of pretending voice is ready', async (t) => {
  const dir = tmp(t);
  const inbox = new VoiceInbox({ dir: path.join(dir, 'inbox') });
  const offline = new VoiceService({ inbox, config: { whisperBin: '/nonexistent/whisper-cli', modelDirs: [], sayBin: '/nonexistent/say', ffmpegBin: '/nonexistent/ffmpeg' } });
  assert.equal(offline.status().stt.reason, 'whisper_missing');
  const noModel = new VoiceService({ inbox, config: { whisperBin: '/bin/echo', modelPath: '/nonexistent/model.bin', modelDirs: [], sayBin: '/nonexistent/say' } });
  assert.equal(noModel.status().stt.reason, 'model_missing');
  await assert.rejects(() => noModel.transcribeFile('/tmp/none.wav'), (e) => e instanceof VoiceError && e.code === 'model_missing');
  const disabled = new VoiceService({ inbox, config: { enabled: false } });
  assert.equal(disabled.status().enabled, false); assert.equal(disabled.status().reason, undefined); assert.equal(disabled.status().stt.reason, 'disabled'); assert.equal(disabled.status().tts.reason, 'disabled');
  await assert.rejects(() => disabled.speak('你好'), (e) => e.code === 'disabled');
  for (const s of [offline, noModel, disabled]) s.close();
});

test('VoiceService speaks through say, caches by voice+rate+text, truncates long replies and surfaces voice failures', async (t) => {
  const dir = tmp(t);
  const inbox = new VoiceInbox({ dir: path.join(dir, 'inbox') });
  const fixture = wavFixture();
  const fixed = path.join(dir, 'say-output.wav'); fs.writeFileSync(fixed, fixture);
  const log = path.join(dir, 'say.log');
  const say = path.join(dir, 'fake-say');
  fs.writeFileSync(say, `#!/bin/sh\necho "$@" >> '${log}'\nout=""\nwhile [ $# -gt 0 ]; do\n  case "$1" in -o) shift; out="$1";; esac\n  shift\ndone\ncp '${fixed}' "$out"\n`, { mode: 0o755 });
  const svc = new VoiceService({ inbox, config: { sayBin: say, whisperBin: '/nonexistent/w', modelDirs: [], ttsVoice: 'Tingting', ttsRate: 200, maxSpeakChars: 60, ttsCacheMax: 2 } });
  t.after(() => svc.close());
  assert.equal(svc.status().tts.available, true); assert.equal(svc.status().tts.voice, 'Tingting');
  assert.equal(svc.status().stt.available, false);
  const longText = '第一句。'.repeat(30);
  const r1 = await svc.speak(longText);
  assert.equal(r1.cached, false); assert.equal(r1.truncated, true); assert.equal(r1.voice, 'Tingting'); assert.equal(r1.rate, 200);
  assert.equal(r1.mime, 'audio/wav'); assert.equal(fs.statSync(r1.file).size, fixture.length);
  assert.ok(r1.spokenChars <= 60 && r1.spokenChars >= 36);
  assert.ok(r1.truncated && r1.originalChars === 120);
  const said = fs.readFileSync(log, 'utf8');
  assert.ok(said.includes('-v Tingting') && said.includes('-r 200') && said.includes('--file-format=WAVE') && said.includes('-f '));
  const r2 = await svc.speak(longText);
  assert.equal(r2.cached, true); assert.equal(r2.file, r1.file);
  assert.equal(fs.readFileSync(log, 'utf8'), said, 'a cache hit does not invoke say again');
  const r3 = await svc.speak(longText, { voice: 'Meijia', rate: 500 });
  assert.equal(r3.rate, 300); assert.equal(r3.voice, 'Meijia'); assert.notEqual(r3.file, r1.file);
  assert.ok(fs.readFileSync(log, 'utf8').includes('-v Meijia -r 300'));
  // A flag-looking voice name is ignored rather than passed to say.
  const r4 = await svc.speak('短句', { voice: '--evil' });
  assert.equal(r4.voice, 'Tingting');
  // Cache is pruned to its bound.
  const kept = fs.readdirSync(inbox.ttsDir).filter(n => /^[0-9a-f]{32}\.wav$/.test(n));
  assert.equal(kept.length, 2);
  await assert.rejects(() => svc.speak('   '), (e) => e instanceof VoiceError && e.code === 'nothing_to_speak' && e.status === 422);
  await assert.rejects(() => svc.speak('![only](image.png)'), (e) => e.code === 'nothing_to_speak');
  // say reporting an unknown voice becomes a 503 the browser can explain.
  const badSay = fakeBin(dir, 'bad-say', 'echo "Voice not found" >&2; exit 1');
  const svc2 = new VoiceService({ inbox, config: { sayBin: badSay, whisperBin: '/nonexistent/w', modelDirs: [] } });
  t.after(() => svc2.close());
  await assert.rejects(() => svc2.speak('你好'), (e) => e instanceof VoiceError && e.status === 503 && e.code === 'tts_voice_missing');
});

// ───────────────────────────── HTTP API ─────────────────────────────

function fakeVoiceFor(dir, { maxAudioBytes = 256 } = {}) {
  const inbox = new VoiceInbox({ dir });
  const fixture = wavFixture();
  const service = {
    inbox, config: { maxAudioBytes, maxAudioSeconds: 15, maxSpeakChars: 20 }, calls: { transcribe: 0, speak: 0 }, nextText: '帮我记一下：语音想法收件箱要能离线保存', failSpeak: false,
    status() { return { ok: true, enabled: true, stt: { available: true, engine: 'whisper.cpp', reason: null, model: 'fake.bin' }, tts: { available: true, engine: 'macos-say', reason: null, voice: 'Tingting' }, limits: { maxAudioSeconds: 15, maxSpeakChars: 20 }, inbox: { count: inbox.count }, ready: true }; },
    async transcribeFile(file, { ext }) { service.calls.transcribe++; assert.ok(fs.existsSync(file), 'upload is on disk while transcribing'); return { text: service.nextText, ...(service.nextResult || {}) }; },
    async speak(text, { voice = null, rate = null } = {}) {
      service.calls.speak++;
      if (service.failSpeak) throw new VoiceError(503, 'tts_unavailable');
      const info = speakableText(text, { maxChars: 20 });
      if (!info.text) throw new VoiceError(422, 'nothing_to_speak');
      const file = path.join(dir, `spoken-${service.calls.speak}.wav`); fs.writeFileSync(file, fixture);
      return { file, mime: 'audio/wav', voice: voice || 'Tingting', rate: rate || 200, truncated: info.truncated, originalChars: info.originalChars, spokenChars: info.spokenChars };
    },
    close() {},
  };
  return service;
}

async function bootVoiceDesk(t, opts = {}) {
  const dir = tmp(t, 'cad-voice-http-');
  const voice = fakeVoiceFor(path.join(dir, 'inbox'), opts);
  const cacheDir = path.join(dir, 'cache');
  const PASS = 'voice-test-pass-4kQ!';
  const secrets = { passHash: hashPasscode(PASS), sessionSecret: crypto.randomBytes(48).toString('base64') };
  const vault = { listMeta: () => [], refresh: async () => {}, getConversation: () => null, listRegistry: () => [] };
  const remote = { loaded: false, error: null, listMeta: () => [], refreshLists: async () => {}, warmLiveModels() {}, exportLists: () => null };
  const desk = await createDesk({ root: path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), secrets, vault, remote, remotePollMs: 0, assetsDir: path.join(dir, 'assets'), cacheDir, titleFile: path.join(dir, 'titles.json'), outbox: null, voice });
  const addr = await desk.start(0, '127.0.0.1');
  t.after(async () => { await desk.close(); });
  const base = `http://127.0.0.1:${addr.port}`;
  const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: PASS }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const api = async (p, { method = 'GET', body = undefined, headers = {}, raw = false } = {}) => {
    const res = await fetch(base + p, { method, headers: { Cookie: cookie, ...headers }, body: raw ? body : (body === undefined ? undefined : JSON.stringify(body)) });
    const type = res.headers.get('content-type') || '';
    const data = type.includes('application/json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { res, data, status: res.status };
  };
  const jsonHeaders = { 'Content-Type': 'application/json', 'X-Claude-Desk': 'send', Accept: 'application/json' };
  return { dir, base, voice, api, jsonHeaders, cookie };
}

test('voice routes stay behind login and the HTML page now allows only same-origin microphone and blob media', async (t) => {
  const { base, api, cookie } = await bootVoiceDesk(t);
  const anon = await fetch(base + '/api/voice/status'); assert.equal(anon.status, 401);
  const anonInbox = await fetch(base + '/api/voice/inbox'); assert.equal(anonInbox.status, 401);
  const anonUpload = await fetch(base + '/api/voice/transcribe', { method: 'POST', headers: { 'Content-Type': 'audio/wav', 'X-Claude-Desk': 'voice' }, body: Buffer.from('x') }); assert.equal(anonUpload.status, 401);
  const anonSpeak = await fetch(base + '/api/voice/speak', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Claude-Desk': 'send' }, body: '{"text":"hi"}' }); assert.equal(anonSpeak.status, 401);
  const page = await fetch(base + '/', { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  assert.match(page.headers.get('permissions-policy'), /microphone=\(self\)/);
  assert.match(page.headers.get('permissions-policy'), /camera=\(\)/);
  const csp = page.headers.get('content-security-policy');
  assert.ok(csp.includes("media-src 'self' blob: data:"));
  assert.ok(csp.includes("script-src 'self'") && csp.includes("connect-src 'self'"));
  const st = await api('/api/voice/status');
  assert.equal(st.status, 200); assert.equal(st.data.ok, true); assert.equal(st.data.ready, true); assert.equal(st.data.inbox.count, 0);
});

test('voice upload: validates headers/type/size, transcribes once, stores audio + inbox entry, and retries are idempotent', async (t) => {
  const { voice, api, jsonHeaders } = await bootVoiceDesk(t, { maxAudioBytes: 256 });
  const audio = wavFixture().subarray(0, 100);
  const upload = (query = '', body = audio, headers = { 'Content-Type': 'audio/wav', 'X-Claude-Desk': 'voice' }) => api('/api/voice/transcribe' + query, { method: 'POST', body, headers, raw: true });
  assert.equal((await upload('', audio, { 'Content-Type': 'audio/wav' })).data.error, 'voice_header_required');
  assert.equal((await upload('', audio, { 'Content-Type': 'audio/wav', 'X-Claude-Desk': 'send' })).status, 403);
  assert.equal((await upload('', Buffer.from('{}'), { 'Content-Type': 'application/json', 'X-Claude-Desk': 'voice' })).data.error, 'audio_required');
  assert.equal((await upload('', Buffer.alloc(0))).data.error, 'empty_audio');
  assert.equal((await upload('', Buffer.alloc(300))).data.error, 'audio_too_large');
  assert.equal((await upload('', Buffer.from('x'), { 'Content-Type': 'audio/flac', 'X-Claude-Desk': 'voice' })).data.error, 'unsupported_audio_type');
  assert.equal((await upload('?id=../../etc/passwd')).data.error, 'bad_voice_id');
  assert.equal(voice.calls.transcribe, 0, 'rejected uploads never reach the recogniser');

  const id = 'v_0123456789abcdef';
  const q = `?id=${id}&call=c_0123456789&dur=1234.6&skey=${encodeURIComponent('mac:s1')}&stitle=${encodeURIComponent('产品想法')}`;
  const first = await upload(q);
  assert.equal(first.status, 200);
  assert.equal(first.data.ok, true); assert.equal(first.data.saved, true); assert.equal(first.data.duplicate, false);
  assert.equal(first.data.text, voice.nextText); assert.equal(first.data.id, id); assert.equal(first.data.speaker, 'you');
  assert.equal(first.data.source, 'call'); assert.equal(first.data.callId, 'c_0123456789'); assert.equal(first.data.durationMs, 1235);
  assert.deepEqual(first.data.session, { key: 'mac:s1', title: '产品想法' });
  assert.equal(first.data.audioUrl, `/api/voice/audio/${id}`);
  assert.equal(voice.calls.transcribe, 1);
  // The original recording is served back byte-for-byte, privately.
  const got = await api(`/api/voice/audio/${id}`);
  assert.equal(got.status, 200); assert.equal(got.res.headers.get('content-type'), 'audio/wav'); assert.deepEqual(got.data, audio);
  // no-store: once a recording is deleted the phone browser must not replay a cached copy.
  assert.equal(got.res.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(fs.readdirSync(path.join(voice.inbox.tmpDir)), [], 'temporary upload is cleaned up');
  // Lost response + retry with the same id returns the recorded entry without transcribing again.
  const retry = await upload(q, Buffer.concat([audio, Buffer.from('different-bytes')]));
  assert.equal(retry.status, 200); assert.equal(retry.data.duplicate, true); assert.equal(retry.data.id, id); assert.equal(retry.data.text, voice.nextText);
  assert.equal(voice.calls.transcribe, 1); assert.equal(voice.inbox.count, 1);
  // Dictation (save=0) returns text only and leaves no entry or recording.
  const dict = await upload('?save=0&id=v_1111111111111111');
  assert.equal(dict.status, 200); assert.equal(dict.data.text, voice.nextText); assert.equal(dict.data.saved, false); assert.equal(dict.data.id, null);
  assert.equal(voice.calls.transcribe, 2); assert.equal(voice.inbox.count, 1);
  assert.equal((await api('/api/voice/audio/v_1111111111111111')).status, 404);
  // Silence / noise produces no entry, so the inbox only holds real ideas.
  voice.nextText = '';
  const silent = await upload('?id=v_2222222222222222');
  assert.equal(silent.status, 200); assert.equal(silent.data.noSpeech, true); assert.equal(silent.data.saved, false); assert.equal(silent.data.text, '');
  assert.equal(voice.inbox.count, 1);
  assert.equal((await api('/api/voice/audio/v_2222222222222222')).status, 404);
  // A recogniser failure is a JSON error with a stable code.
  voice.nextText = '恢复后的文字'; const orig = voice.transcribeFile;
  voice.transcribeFile = async () => { throw new VoiceError(503, 'model_missing'); };
  const failed = await upload('?id=v_3333333333333333');
  assert.equal(failed.status, 503); assert.equal(failed.data.error, 'model_missing'); assert.equal(voice.inbox.count, 1);
  assert.deepEqual(fs.readdirSync(path.join(voice.inbox.tmpDir)), [], 'temporary upload is cleaned up on failure too');
  voice.transcribeFile = orig;
});

test('voice replies: JSON + custom header only, returns speakable WAV bytes, and reports empty text or TTS outages cleanly', async (t) => {
  const { voice, api, jsonHeaders } = await bootVoiceDesk(t);
  assert.equal((await api('/api/voice/speak', { method: 'POST', body: { text: '你好' } })).data.error, 'send_header_required');
  assert.equal((await api('/api/voice/speak', { method: 'POST', body: 'text=你好', raw: true, headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Claude-Desk': 'send' } })).data.error, 'json_required');
  assert.equal((await api('/api/voice/speak', { method: 'POST', body: { text: '   ' }, headers: jsonHeaders })).data.error, 'text_required');
  const long = '这是一段很长的回复。'.repeat(6);
  const ok = await api('/api/voice/speak', { method: 'POST', body: { text: long }, headers: jsonHeaders });
  assert.equal(ok.status, 200); assert.equal(ok.res.headers.get('content-type'), 'audio/wav');
  assert.deepEqual(ok.data, wavFixture());
  assert.equal(ok.res.headers.get('x-desk-spoken-truncated'), '1');
  assert.ok(Number(ok.res.headers.get('x-desk-spoken-chars')) <= 20);
  assert.equal(ok.res.headers.get('x-desk-spoken-original'), String(Array.from(long).length));
  assert.match(ok.res.headers.get('cache-control'), /private/);
  voice.failSpeak = true;
  const down = await api('/api/voice/speak', { method: 'POST', body: { text: '你好' }, headers: jsonHeaders });
  assert.equal(down.status, 503); assert.equal(down.data.error, 'tts_unavailable');
  voice.failSpeak = false;
  assert.equal((await api('/api/voice/speak', { method: 'POST', body: { text: '![only](x.png)' }, headers: jsonHeaders })).data.error, 'nothing_to_speak');
});

test('voice upload keeps a weak or repetitive transcript as a reviewable draft with its recording, even for dictation', async (t) => {
  const { voice, api, jsonHeaders } = await bootVoiceDesk(t, { maxAudioBytes: 1024 });
  const audio = wavFixture();
  const upload = (query = '', body = audio) => api('/api/voice/transcribe' + query, { method: 'POST', body, headers: { 'Content-Type': 'audio/wav', 'X-Claude-Desk': 'voice' }, raw: true });
  voice.nextText = '幻的鱼、幻的鱼、幻的鱼、幻的鱼。';
  voice.nextResult = { reliable: false, reason: 'repeat', confidence: 0.6224, timing: { engine: 'whisper-server', decodeMs: 612, totalMs: 638, converted: false } };
  const id = 'v_0123456789abcdea', q = `?id=${id}&call=c_0123456789&dur=12032&skey=${encodeURIComponent('mac:s1')}&stitle=${encodeURIComponent('想法')}`;
  const weak = await upload(q);
  assert.equal(weak.status, 200); assert.equal(weak.data.ok, true); assert.equal(weak.data.saved, true); assert.equal(weak.data.duplicate, false);
  assert.equal(weak.data.reliable, false); assert.equal(weak.data.uncertain, true); assert.equal(weak.data.uncertainReason, 'repeat'); assert.equal(weak.data.confidence, 0.622); assert.equal(weak.data.reason, 'repeat');
  assert.equal(weak.data.text, voice.nextText); assert.equal(weak.data.id, id); assert.equal(weak.data.audioUrl, `/api/voice/audio/${id}`);
  assert.deepEqual(weak.data.timing, { engine: 'whisper-server', decodeMs: 612, totalMs: 638, converted: false });
  const original = await api(`/api/voice/audio/${id}`); assert.equal(original.status, 200); assert.deepEqual(original.data, audio);
  const saved = (await api('/api/voice/inbox')).data.entries; assert.equal(saved.length, 1); assert.equal(saved[0].uncertain, true); assert.equal(saved[0].confidence, 0.622);
  // A retried upload with the same id stays a flagged draft and is not transcribed or stored twice.
  const retry = await upload(q, Buffer.concat([audio, Buffer.from('retry')]));
  assert.equal(retry.status, 200); assert.equal(retry.data.duplicate, true); assert.equal(retry.data.saved, true); assert.equal(retry.data.reliable, false); assert.equal(retry.data.uncertain, true);
  assert.equal(voice.calls.transcribe, 1); assert.equal(voice.inbox.count, 1);

  // Temporary dictation is normally discarded. An unreliable guess instead keeps both guess and audio for checking.
  voice.nextText = '嗯那个东西';
  voice.nextResult = { reliable: false, reason: 'uncertain', confidence: 0.62, timing: { engine: 'whisper-server', decodeMs: 604, totalMs: 607, converted: false } };
  const dictId = 'v_1111111111111111';
  const dict = await upload(`?save=0&id=${dictId}`);
  assert.equal(dict.status, 200); assert.equal(dict.data.text, '嗯那个东西'); assert.equal(dict.data.saved, true); assert.equal(dict.data.id, dictId); assert.equal(dict.data.audioUrl, `/api/voice/audio/${dictId}`);
  assert.equal(dict.data.reliable, false); assert.equal(dict.data.uncertain, true); assert.equal(dict.data.uncertainReason, 'uncertain'); assert.equal(dict.data.source, 'note'); assert.equal(dict.data.confidence, 0.62);
  assert.equal(voice.inbox.count, 2); assert.equal(voice.calls.transcribe, 2);
  const kept = await api(`/api/voice/audio/${dictId}`); assert.equal(kept.status, 200); assert.deepEqual(kept.data, audio);
  assert.deepEqual(fs.readdirSync(path.join(voice.inbox.tmpDir)), [], 'no temporary files left behind');

  // Unknown reasons fall back to uncertain and confidence is clamped; a confident temporary transcript still leaves no trace.
  voice.nextText = '一个猜测'; voice.nextResult = { reliable: false, reason: '<script>', confidence: 7 };
  const odd = await upload('?save=0&id=v_2222222222222222');
  assert.equal(odd.data.uncertainReason, 'uncertain'); assert.equal(odd.data.reason, 'uncertain', 'an arbitrary reason is never echoed; it is normalised');
  assert.equal(odd.data.confidence, 1); assert.equal(odd.data.uncertain, true); assert.equal(voice.inbox.count, 3);
  voice.nextText = '一句听清了的话'; voice.nextResult = { reliable: true, reason: null, confidence: 0.98, timing: { engine: 'whisper-server', decodeMs: 511, totalMs: 515, converted: false } };
  const clear = await upload('?save=0&id=v_3333333333333333');
  assert.equal(clear.status, 200); assert.equal(clear.data.text, '一句听清了的话'); assert.equal(clear.data.saved, false); assert.equal(clear.data.id, null); assert.equal(clear.data.reliable, true); assert.equal(clear.data.timing.decodeMs, 511);
  assert.equal(clear.data.uncertain, undefined); assert.equal(voice.inbox.count, 3); assert.equal((await api('/api/voice/audio/v_3333333333333333')).status, 404);
  // Only the original guess is reviewed here; the API never marks anything reviewed on its own.
  const beforeReview = voice.inbox.get(dictId); assert.equal(beforeReview.uncertain, true); assert.ok(beforeReview.confidence > 0);
  const reviewed = await api('/api/voice/inbox/edit', { method: 'POST', body: { id: dictId, text: '唉，那个东西' }, headers: jsonHeaders });
  assert.equal(reviewed.status, 200); assert.equal(reviewed.data.entry.text, '唉，那个东西'); assert.equal(reviewed.data.entry.uncertain, undefined); assert.equal(reviewed.data.entry.confidence, undefined);
  const reopened = new VoiceInbox({ dir: voice.inbox.dir }); assert.equal(reopened.get(dictId).uncertain, undefined); assert.equal(reopened.get(id).uncertain, true);
});

test('idea inbox API: manual notes and Claude replies are saved, listed newest-first, editable, deletable and searchable by call', async (t) => {
  const { voice, api, jsonHeaders } = await bootVoiceDesk(t);
  const add = (body) => api('/api/voice/inbox/add', { method: 'POST', body, headers: jsonHeaders });
  assert.equal((await api('/api/voice/inbox/add', { method: 'POST', body: { text: '没有头' } })).status, 403);
  const a = await add({ text: '  手动写下的想法  ' });
  assert.equal(a.status, 200); assert.equal(a.data.entry.text, '手动写下的想法'); assert.equal(a.data.entry.speaker, 'you'); assert.equal(a.data.entry.source, 'manual');
  const b = await add({ text: 'Claude 的回答', speaker: 'claude', source: 'reply', callId: 'c_0123456789', session: { key: 'mac:s1', title: '产品想法' } });
  assert.equal(b.data.entry.speaker, 'claude'); assert.equal(b.data.entry.callId, 'c_0123456789');
  assert.equal((await add({ text: '   ' })).data.error, 'empty_text');
  assert.equal((await add({ text: 'x', speaker: 'robot' })).data.error, 'bad_speaker');
  assert.equal((await add({ id: '../bad', text: 'x' })).data.error, 'bad_id');
  const c = await add({ id: 'v_aaaaaaaaaaaaaaaa', text: '带编号的笔记', speaker: 'you' });
  assert.equal(c.data.entry.id, 'v_aaaaaaaaaaaaaaaa');
  const dup = await add({ id: 'v_aaaaaaaaaaaaaaaa', text: '想覆盖' });
  assert.equal(dup.data.duplicate, true); assert.equal(dup.data.entry.text, '带编号的笔记');

  const all = await api('/api/voice/inbox');
  assert.equal(all.status, 200); assert.equal(all.data.total, 3); assert.deepEqual(all.data.entries.map(e => e.text), ['带编号的笔记', 'Claude 的回答', '手动写下的想法']);
  const onlyClaude = await api('/api/voice/inbox?speaker=claude');
  assert.deepEqual(onlyClaude.data.entries.map(e => e.speaker), ['claude']);
  const oneCall = await api('/api/voice/inbox?call=c_0123456789');
  assert.deepEqual(oneCall.data.entries.map(e => e.text), ['Claude 的回答']);
  assert.equal((await api('/api/voice/inbox?limit=1')).data.entries.length, 1);
  assert.equal((await api('/api/voice/inbox?speaker=robot')).status, 400);
  assert.equal((await api('/api/voice/inbox?call=evil')).status, 400);
  assert.equal((await api('/api/voice/inbox?limit=abc')).status, 400);
  assert.equal((await api('/api/voice/inbox?limit=0')).status, 400);

  const edit = (body) => api('/api/voice/inbox/edit', { method: 'POST', body, headers: jsonHeaders });
  const edited = await edit({ id: a.data.entry.id, text: '  修改后的想法  ' });
  assert.equal(edited.status, 200); assert.equal(edited.data.entry.text, '修改后的想法'); assert.ok(edited.data.entry.editedAt > 0);
  assert.equal((await edit({ id: a.data.entry.id, text: '' })).data.error, 'empty_text');
  assert.equal((await edit({ id: 'v_ffffffffffffffff', text: 'x' })).status, 404);
  assert.equal((await api('/api/voice/inbox/edit', { method: 'POST', body: { id: a.data.entry.id, text: 'x' } })).status, 403);

  const del = await api('/api/voice/inbox/delete', { method: 'POST', body: { id: a.data.entry.id }, headers: jsonHeaders });
  assert.deepEqual(del.data, { ok: true, id: a.data.entry.id });
  assert.equal((await api('/api/voice/inbox')).data.total, 2);
  assert.equal((await api('/api/voice/inbox/delete', { method: 'POST', body: { id: a.data.entry.id }, headers: jsonHeaders })).status, 404);
  assert.equal((await api('/api/voice/inbox/delete', { method: 'POST', body: { id: '../x' }, headers: jsonHeaders })).status, 404);
  assert.equal((await api('/api/voice/nope')).status, 404);
  assert.equal((await api('/api/voice/status', { method: 'POST', body: {}, headers: jsonHeaders })).status, 405);
  assert.equal((await api('/api/voice/transcribe')).status, 404);
  // Everything survives a server restart because it lives in the inbox journal on disk.
  const reopened = new VoiceInbox({ dir: voice.inbox.dir });
  assert.deepEqual(reopened.list().map(e => e.text), ['带编号的笔记', 'Claude 的回答']);
  assert.equal(reopened.get(a.data.entry.id), null, 'deletion is durable');
});

test('a desk without voice support still answers truthfully and keeps existing routes working', async (t) => {
  const dir = tmp(t);
  const PASS = 'voice-off-pass-8kL!';
  const secrets = { passHash: hashPasscode(PASS), sessionSecret: crypto.randomBytes(48).toString('base64') };
  const vault = { listMeta: () => [], refresh: async () => {}, getConversation: () => null, listRegistry: () => [] };
  const remote = { loaded: false, error: null, listMeta: () => [], refreshLists: async () => {}, warmLiveModels() {}, exportLists: () => null };
  const desk = await createDesk({ root: path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), secrets, vault, remote, remotePollMs: 0, assetsDir: path.join(dir, 'assets'), cacheDir: path.join(dir, 'cache'), titleFile: path.join(dir, 'titles.json'), outbox: null, voice: false, voiceConfig: { enabled: false } });
  const addr = await desk.start(0, '127.0.0.1');
  t.after(async () => { await desk.close(); });
  const base = `http://127.0.0.1:${addr.port}`;
  const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: PASS }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const st = await (await fetch(base + '/api/voice/status', { headers: { Cookie: cookie } })).json();
  assert.equal(st.enabled, false); assert.equal(st.ready, false); assert.equal(st.stt.reason, 'disabled'); assert.equal(st.tts.reason, 'disabled');
  const up = await fetch(base + '/api/voice/transcribe', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'audio/wav', 'X-Claude-Desk': 'voice' }, body: wavFixture() });
  assert.equal(up.status, 503); assert.equal((await up.json()).error, 'disabled');
  assert.equal(desk.voice.config.enabled, false);
});
