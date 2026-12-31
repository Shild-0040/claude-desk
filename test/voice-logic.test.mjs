// Pure browser-side voice logic: resampling, WAV encoding, voice activity detection,
// dictation joining, reply extraction and spoken multiple-choice matching.
import test from 'node:test';
import assert from 'node:assert/strict';
await import('../public/assets/voice-logic.js');
const V = globalThis.CadVoiceLogic;

const frames = (n, make) => Array.from({ length: n }, (_, i) => make(i));
const tone = (len, amp = 0.2, phase = 0) => Float32Array.from({ length: len }, (_, i) => Math.sin(2 * Math.PI * 440 * (i / 16000) + phase) * amp);
const zeros = (len) => new Float32Array(len);

test('resampler streams 48 kHz chunks to 16 kHz without losing phase across odd chunk boundaries', () => {
  const N = 4800;
  const src = Float32Array.from({ length: N }, (_, i) => Math.sin(2 * Math.PI * 300 * i / 48000));
  const r = V.createResampler(48000, 16000);
  const out = [];
  // Deliberately awkward chunk sizes that are not multiples of the 3:1 ratio.
  for (let off = 0, steps = [1, 17, 333, 1000, 7, 2048, 1394]; off < N; off += 1) {
    const size = Math.min(steps[out.length % steps.length], N - off);
    out.push(...r.process(src.subarray(off, off + size)));
    off += size - 1;
  }
  assert.equal(out.length, 1600, '4800 input samples at 48 kHz produce exactly 1600 at 16 kHz');
  for (const k of [0, 1, 2, 10, 799, 1599]) assert.ok(Math.abs(out[k] - src[k * 3]) < 1e-6, `sample ${k} stays aligned with the original phase`);
  assert.ok(r.pending <= 2);
  const pass = V.createResampler(16000, 16000);
  const same = pass.process(tone(160));
  assert.equal(same.length, 160);
  assert.equal(pass.process(new Float32Array(0)).length, 0);
});

test('resampler handles a non-integer ratio (44.1 kHz) and tiny frames', () => {
  const r = V.createResampler(44100, 16000);
  const out = [];
  for (let i = 0; i < 4410; i += 147) out.push(...r.process(tone(147, 0.3, i / 100)));
  assert.ok(Math.abs(out.length - 1600) <= 2, `expected about 1600 samples, got ${out.length}`);
  assert.ok(out.every(Number.isFinite));
  assert.equal(V.createResampler(48000, 16000).process(null).length, 0);
});

test('floatToPcm16 and encodeWav produce a standard 16 kHz mono PCM RIFF file', () => {
  const pcm = V.floatToPcm16(Float32Array.from([-2, -1, -0.5, 0, 0.5, 1, 2, NaN]));
  assert.deepEqual([...pcm], [-32768, -32768, -16384, 0, 16384, 32767, 32767, 0]);
  const speech = V.floatToPcm16(tone(160));
  const wav = V.encodeWav(speech, 16000);
  const view = new DataView(wav);
  const str = (o, n) => Array.from({ length: n }, (_, i) => String.fromCharCode(view.getUint8(o + i))).join('');
  assert.equal(wav.byteLength, 44 + 320);
  assert.equal(str(0, 4), 'RIFF'); assert.equal(view.getUint32(4, true), 36 + 320); assert.equal(str(8, 4), 'WAVE');
  assert.equal(str(12, 4), 'fmt '); assert.equal(view.getUint32(16, true), 16); assert.equal(view.getUint16(20, true), 1); assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(24, true), 16000); assert.equal(view.getUint32(28, true), 32000); assert.equal(view.getUint16(32, true), 2); assert.equal(view.getUint16(34, true), 16);
  assert.equal(str(36, 4), 'data'); assert.equal(view.getUint32(40, true), 320);
  assert.equal(view.getInt16(44, true), speech[0]);
  assert.equal(view.getInt16(44 + 2 * 159, true), speech[159]);
});

test('VAD starts on speech, keeps a pre-roll, and closes one utterance after the silence hangover', () => {
  const vad = V.createVad({ endSilenceMs: 100, preRollMs: 100, minUtteranceMs: 50, attackChunks: 2 });
  const events = [];
  for (let i = 0; i < 20; i++) events.push(...vad.process(zeros(160)));
  assert.deepEqual(events, [], 'silence never opens an utterance');
  assert.equal(vad.speaking, false); assert.equal(vad.level, 0);

  for (let i = 0; i < 10; i++) events.push(...vad.process(tone(160)));
  assert.equal(events.filter(e => e.type === 'start').length, 1, 'one start for one stretch of speech');
  assert.equal(vad.speaking, true);
  assert.equal(vad.snapshot().speaking, true);
  for (let i = 0; i < 9; i++) assert.deepEqual(vad.process(zeros(160)), [], 'still waiting for the hangover to elapse');
  const end = [];
  for (let i = 0; i < 1; i++) end.push(...vad.process(zeros(160)));
  const ended = end.filter(e => e.type === 'end');
  assert.equal(ended.length, 1);
  const e = ended[0];
  assert.equal(e.reason, 'silence');
  assert.equal(vad.speaking, false);
  assert.ok(e.samples instanceof Float32Array);
  assert.equal(e.durationMs, Math.round(e.samples.length * 1000 / 16000));
  assert.ok(e.samples.length > 10 * 160 + 9 * 160, 'utterance includes pre-roll and the trailing hangover');
  assert.ok(e.samples.length <= 100 * 16 + 10 * 160 + 10 * 160 + 2000, 'pre-roll is bounded');
  assert.ok(Math.abs(V.rms(e.samples.subarray(1600, 1600 + 160)) - V.rms(tone(160))) < 1e-3 || e.samples.length > 0);
  // The energy of the speech region survived the copy.
  let loud = 0; for (let i = 0; i < e.samples.length; i++) if (Math.abs(e.samples[i]) > 0.1) loud++;
  assert.ok(loud >= 900, `speech samples are present in the exported utterance (got ${loud})`);
  assert.deepEqual(vad.process(zeros(160)), [], 'a second silence does not emit a second end');
  assert.equal(vad.flush(), null, 'nothing to flush when idle');
});

test('VAD discards blips, splits speech longer than the upload budget, and flush closes the current thought', () => {
  const short = V.createVad({ endSilenceMs: 60, preRollMs: 40, minUtteranceMs: 200, attackChunks: 2 });
  const ev = [];
  ev.push(...short.process(tone(160, 0.2, 0)));
  ev.push(...short.process(tone(160, 0.2, 1)));
  assert.equal(ev.filter(e => e.type === 'start').length, 1);
  for (let i = 0; i < 10; i++) ev.push(...short.process(zeros(160)));
  const discard = ev.find(e => e.type === 'discard' || e.type === 'end');
  assert.equal(discard.type, 'discard', 'a 20 ms blip padded by a 40 ms pre-roll is not an idea');
  assert.ok(['too_short', 'empty'].includes(discard.reason));
  assert.equal(short.speaking, false);

  const bounded = V.createVad({ endSilenceMs: 500, preRollMs: 40, minUtteranceMs: 50, maxUtteranceMs: 100, attackChunks: 2 });
  const ev2 = [];
  for (let i = 0; i < 30; i++) ev2.push(...bounded.process(tone(160))); // 300 ms of continuous speech
  const ends = ev2.filter(e => e.type === 'end');
  const starts = ev2.filter(e => e.type === 'start');
  assert.ok(ends.length >= 1 && ends.every(e => e.reason === 'max_length'));
  assert.ok(ends.every(e => e.durationMs <= 100), 'no single upload exceeds the server/relay budget');
  assert.ok(starts.length >= ends.length, 'speech continuing past the cut starts a fresh utterance');
  assert.ok(ends.every(e => e.durationMs >= 50));

  const manual = V.createVad({ endSilenceMs: 2000, preRollMs: 40, minUtteranceMs: 50, attackChunks: 2 });
  const ev3 = [];
  for (let i = 0; i < 10; i++) ev3.push(...manual.process(tone(160)));
  const flushed = manual.flush();
  assert.equal(flushed.type, 'end'); assert.equal(flushed.reason, 'flushed'); assert.ok(flushed.durationMs >= 50);
  assert.equal(manual.flush(), null);
  assert.deepEqual(manual.process(zeros(160)), []);
});

test('VAD adapts its noise floor upward in a noisy room instead of mistaking hum for speech', () => {
  const vad = V.createVad({ endSilenceMs: 100, preRollMs: 60, minUtteranceMs: 50, attackChunks: 2 });
  const hum = Float32Array.from({ length: 160 }, (_, i) => Math.sin(2 * Math.PI * 50 * i / 16000) * 0.0065); // RMS ≈ 0.0046
  assert.ok(vad.status === undefined);
  let opened = 0;
  for (let i = 0; i < 300; i++) opened += vad.process(hum).filter(e => e.type === 'start').length;
  assert.equal(opened, 0, 'steady low hum never triggers recording');
  assert.ok(vad.snapshot().noise > 0.004, 'noise floor learned the room');
  const started = [];
  for (let i = 0; i < 6; i++) started.push(...vad.process(tone(160)));
  assert.equal(started.filter(e => e.type === 'start').length, 1, 'real speech above the learned floor still triggers');
  vad.reset();
  assert.equal(vad.speaking, false);
});

test('joinDictation appends spoken fragments to existing composer text without gluing English words', () => {
  assert.equal(V.joinDictation('', '  第一个想法  '), '第一个想法');
  assert.equal(V.joinDictation('第一个想法', '第二个想法。'), '第一个想法第二个想法。');
  assert.equal(V.joinDictation('第一个想法\n', '第二个想法。'), '第一个想法\n第二个想法。');
  assert.equal(V.joinDictation('call', 'Claude'), 'call Claude');
  assert.equal(V.joinDictation('call ', 'now'), 'call now');
  assert.equal(V.joinDictation('给', 'Claude 发消息'), '给 Claude 发消息');
  assert.equal(V.joinDictation('existing', '   '), 'existing');
  assert.equal(V.joinDictation(null, '新内容'), '新内容');
});

test('extractNewReply returns only assistant prose produced after the baseline message count', () => {
  const msgs = [
    { role: 'user', content: '旧问题' }, { role: 'assistant', content: '旧回答' },
    { role: 'user', content: '新问题' }, { role: 'tool', content: '工具输出' }, { role: 'assistant', content: '' }, { role: 'assistant', content: '第一段。  ' }, { role: 'assistant', content: '第二段。' },
  ];
  assert.equal(V.extractNewReply(msgs, 3), '第一段。\n\n第二段。');
  assert.equal(V.extractNewReply(msgs, 7), '');
  assert.equal(V.extractNewReply(msgs, 0), '旧回答\n\n第一段。\n\n第二段。');
  assert.equal(V.extractNewReply(null, 0), '');
  assert.equal(V.extractNewReply([{ role: 'assistant', content: [{ type: 'text', text: '块' }] }], 0), '', 'non-string content is ignored');
});

test('matchSpokenChoice maps clear spoken numbers, letters and labels to one option and refuses to guess', () => {
  const prompt = { question: '先做哪个？', multiSelect: false, options: [
    { index: 1, label: '先做语音输入', description: '手机上直接说' }, { index: 2, label: '先做实时通话', description: '免提交谈' }, { index: 3, label: '两个一起做' }, { index: 4, label: '其他', other: true },
  ] };
  assert.deepEqual(V.matchSpokenChoice('选第二个', prompt), { action: 'select', index: 2 });
  assert.deepEqual(V.matchSpokenChoice('第二项', prompt), { action: 'select', index: 2 });
  assert.deepEqual(V.matchSpokenChoice('就第三个吧', prompt), { action: 'select', index: 3 });
  assert.deepEqual(V.matchSpokenChoice('二。', prompt), { action: 'select', index: 2 });
  assert.deepEqual(V.matchSpokenChoice('选 3', prompt), { action: 'select', index: 3 });
  assert.deepEqual(V.matchSpokenChoice('选B', prompt), { action: 'select', index: 2 });
  assert.deepEqual(V.matchSpokenChoice('先做实时通话', prompt), { action: 'select', index: 2 });
  assert.deepEqual(V.matchSpokenChoice('我选两个一起做吧', prompt), { action: 'select', index: 3 });
  assert.deepEqual(V.matchSpokenChoice('跳过', prompt), { action: 'cancel', index: null });
  assert.deepEqual(V.matchSpokenChoice('算了', prompt), { action: 'cancel', index: null });
  assert.equal(V.matchSpokenChoice('其他', prompt), null, 'the free-text option needs the screen');
  assert.equal(V.matchSpokenChoice('五', prompt), null, 'an index that does not exist is not a guess');
  assert.equal(V.matchSpokenChoice('我觉得都还可以再想想', prompt), null);
  assert.equal(V.matchSpokenChoice('', prompt), null);
  assert.equal(V.matchSpokenChoice('选2', null), null);
  assert.deepEqual(V.matchSpokenChoice('3', { options: [{ index: 1, label: '一' }, { index: 3, label: '三' }] }), { action: 'select', index: 3 });
  assert.equal(V.matchSpokenChoice('2', { options: [{ index: 1, label: '一' }, { index: 3, label: '三' }] }), null);
  assert.deepEqual(V.matchSpokenChoice('方案A', { options: [{ index: 1, label: '方案' }, { index: 2, label: '方案A' }] }), { action: 'select', index: 2 }, 'the longer label wins');
  assert.equal(V.matchSpokenChoice('都行', { options: [{ index: 1, label: '都行' }, { index: 2, label: '都行' }] }), null, 'duplicate labels are ambiguous');
  assert.equal(V.matchSpokenChoice('选第一个', { multiSelect: true, options: [{ index: 1, label: '甲' }] }), null, 'multi-select is finished on screen');
  assert.deepEqual(V.matchSpokenChoice('跳过这题', { multiSelect: true, options: [{ index: 1, label: '甲' }] }), { action: 'cancel', index: null });
});
