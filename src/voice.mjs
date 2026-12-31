// Voice for Claude Desk: local speech-to-text through whisper.cpp and spoken
// replies through macOS `say`. Nothing here uploads audio or text anywhere; the
// only network is the browser talking to this server.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

export const VOICE_DEFAULT_MODEL = 'ggml-large-v3-turbo-q5_0.bin';
export const VOICE_MODEL_CANDIDATES = Object.freeze([
  VOICE_DEFAULT_MODEL, 'ggml-large-v3-turbo-q8_0.bin', 'ggml-large-v3-turbo-q5_0.bin',
  'ggml-medium.bin', 'ggml-small.bin', 'ggml-base.bin',
]);
export const VOICE_DEFAULT_PROMPT = '以下是普通话的句子，请使用简体中文转写。常见词：Claude Desk、Claude Code、DeepSeek。';

export class VoiceError extends Error {
  constructor(status, code, extra = {}) { super(code); this.status = status; this.code = code; this.extra = extra; }
}

const expandHome = (p, home = os.homedir()) => {
  if (typeof p !== 'string') return p;
  if (p === '~') return home;
  if (p.startsWith('~/')) return path.join(home, p.slice(2));
  return p;
};

/** Directories searched for a ggml whisper model, most preferred first. */
export function voiceModelDirs({ home = os.homedir(), env = process.env } = {}) {
  const dirs = [];
  if (env.CD_VOICE_MODEL_DIR) dirs.push(expandHome(env.CD_VOICE_MODEL_DIR, home));
  dirs.push(path.join(home, 'Library', 'Caches', 'claude-desk', 'models'));
  dirs.push(path.join(env.XDG_CACHE_HOME || path.join(home, '.cache'), 'claude-desk', 'models'));
  dirs.push('/opt/homebrew/share/whisper.cpp/models');
  dirs.push('/usr/local/share/whisper.cpp/models');
  return [...new Set(dirs)];
}

const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const isExec = (p) => { try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; } };

/** Resolve an executable from an explicit path, $PATH, then the usual Homebrew locations. */
export function findExecutable(name, { home = os.homedir(), env = process.env, extraDirs = [] } = {}) {
  if (typeof name !== 'string' || !name) return null;
  if (name.includes('/')) { const p = expandHome(name, home); return isExec(p) ? p : null; }
  const dirs = [...String(env.PATH || '').split(path.delimiter), ...extraDirs, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].filter(Boolean);
  for (const d of new Set(dirs)) { const p = path.join(d, name); if (isExec(p)) return p; }
  return null;
}

/** Pure: turn config / environment into one plain options object. */
export function resolveVoiceConfig(raw = {}, { home = os.homedir(), env = process.env } = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const num = (v, fallback, min, max) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback; };
  // 12 s of 16 kHz mono 16-bit audio is 384 KiB; keeping that as the default means a normal utterance also fits
  // through the bundled relay, whose request limit is 512 KiB.
  const defaultAudioBytes = 384 * 1024;
  return {
    enabled: r.enabled !== false && env.CD_VOICE_DISABLED !== '1',
    whisperBin: r.whisperBin || env.CD_WHISPER_BIN || null,
    ffmpegBin: r.ffmpegBin || env.CD_FFMPEG_BIN || null,
    modelPath: r.modelPath || r.model || env.CD_VOICE_MODEL || null,
    modelDirs: Array.isArray(r.modelDirs) ? r.modelDirs.map(p => expandHome(p, home)) : voiceModelDirs({ home, env }),
    language: typeof r.language === 'string' && /^[a-z]{2,3}$/i.test(r.language) ? r.language : 'zh',
    prompt: r.prompt === null ? '' : (typeof r.prompt === 'string' ? r.prompt : VOICE_DEFAULT_PROMPT),
    threads: Math.round(num(r.threads, 4, 1, 32)),
    transcribeTimeoutMs: Math.round(num(r.transcribeTimeoutMs, 60000, 1000, 300000)),
    sayBin: r.sayBin || env.CD_SAY_BIN || '/usr/bin/say',
    ttsVoice: typeof r.ttsVoice === 'string' && r.ttsVoice.trim() ? r.ttsVoice.trim().slice(0, 60) : (env.CD_VOICE_TTS || 'Tingting'),
    ttsRate: Math.round(num(r.ttsRate, 200, 120, 300)),
    maxSpeakChars: Math.round(num(r.maxSpeakChars, 600, 60, 4000)),
    maxAudioSeconds: Math.round(num(r.maxAudioSeconds, 15, 2, 60)),
    maxAudioBytes: Math.round(num(r.maxAudioBytes, defaultAudioBytes, 64 * 1024, 4 * 1024 * 1024)),
    ttsCacheMax: Math.round(num(r.ttsCacheMax, 80, 2, 500)),
    speakTimeoutMs: Math.round(num(r.speakTimeoutMs, 45000, 1000, 180000)),
  };
}

const HALLUCINATION = /^[\[(（【<]\s*(blank[_\s]?audio|silence|silent|music|音乐|静音|no speech|inaudible|applause|掌声|笑声|laughter|sighs?|coughs?| coughing|clicking|typing|键盘声|敲击声)\s*[\])）】>]$/i;

/** Pure: clean whisper output into the text a person would have typed. */
export function normalizeTranscript(raw) {
  if (typeof raw !== 'string') return '';
  const parts = [];
  for (let line of raw.replace(/\r\n?/g, '\n').split('\n')) {
    line = line.trim();
    if (!line) continue;
    line = line.replace(/^\[\d{2}:\d{2}:\d{2}[.,]\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}[.,]\d{3}\]\s*/, '').trim();
    if (!line || HALLUCINATION.test(line)) continue;
    // Music notes and a line made only of bracketed sound tags carry no words.
    line = line.replace(/[♪♫]+/g, '').trim();
    if (!line) continue;
    const withoutTags = line.replace(/[\[(（【]([^\]）)】]{1,24})[\])）】]/g, (m) => (HALLUCINATION.test(m) ? '' : m)).trim();
    if (!withoutTags) continue;
    parts.push(withoutTags);
  }
  let text = '';
  for (const p of parts) {
    if (!text) { text = p; continue; }
    const a = text.charCodeAt(text.length - 1), b = p.charCodeAt(0);
    const ascii = (c) => c < 0x2e80; // Latin, digits, ASCII punctuation
    const joinWithSpace = (ascii(a) && ascii(b) && /[A-Za-z0-9.,!?;:'")]$/.test(text) && /^[A-Za-z0-9"'(]/.test(p))
      || (/[\u3400-\u9fff]$/.test(text) && /^[A-Za-z0-9]/.test(p)) || (/[A-Za-z0-9]$/.test(text) && /^[\u3400-\u9fff]/.test(p));
    text += joinWithSpace ? ' ' + p : p;
  }
  text = text.replace(/\s+/g, ' ')
    // Whisper writes half-width punctuation after Chinese phrases; use full-width where it belongs.
    .replace(/([\u3400-\u9fff])\s*,\s*/g, '$1，')
    .replace(/([\u3400-\u9fff])\s*\?\s*/g, '$1？')
    .replace(/([\u3400-\u9fff])\s*!\s*/g, '$1！')
    .replace(/([\u3400-\u9fff])\s*:\s*/g, '$1：')
    .replace(/([\u3400-\u9fff])\s*;\s*/g, '$1；')
    .replace(/([\u3400-\u9fff])\s*\.\s*(?=[\u3400-\u9fff]|$)/g, '$1。')
    .replace(/,\s*(?=[\u3400-\u9fff])/g, '，')
    .trim();
  return text;
}

/** Pure: turn a Markdown-heavy reply into short, speakable prose. */
export function speakableText(markdown, { maxChars = 600 } = {}) {
  const originalChars = typeof markdown === 'string' ? Array.from(markdown).length : 0;
  if (typeof markdown !== 'string' || !markdown.trim()) return { text: '', truncated: false, originalChars, spokenChars: 0 };
  let s = markdown.replace(/\r\n?/g, '\n');
  s = s.replace(/```[^\n]*\n?[\s\S]*?```/g, '\n这里有一段代码或命令，请看屏幕。\n').replace(/~~~[\s\S]*?~~~/g, '\n这里有一段代码或命令，请看屏幕。\n');
  s = s.replace(/<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi, '\n');
  // Block-ish markup separates words; inline tags like <b> simply disappear.
  s = s.replace(/<\/?(?:p|div|li|ul|ol|br|tr|td|th|h[1-6]|section|article|blockquote|pre)[^>]*>/gi, ' ').replace(/<[^>\n]+>/g, '');
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, '$1');
  s = s.replace(/https?:\/\/[^\s)>]+/g, '（链接）').replace(/\bwww\.[^\s)>]+/g, '（链接）');
  s = s.replace(/`([^`\n]+)`/g, '$1').replace(/`{1,3}/g, '');
  s = s.replace(/^\s{0,3}(#{1,6}|>+|[-*+]|\d+[.)])\s+/gm, '');
  s = s.replace(/^[ \t]*\|?([ \t]*:?-{2,}:?[ \t]*\|)+[ \t]*:?-{2,}:?[ \t]*\|?[ \t]*$/gm, '');
  // Table rows become one spoken line per row instead of a stream of bars.
  s = s.replace(/^[ \t]*\|.*\|[ \t]*$/gm, (row) => row.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim()).filter(Boolean).join('，'));
  s = s.replace(/\|/g, '，');
  s = s.replace(/(\*\*|__)(.*?)\1/g, '$2').replace(/~~(.*?)~~/g, '$1').replace(/\*([^*\n]+)\*/g, '$1').replace(/(^|[\s(（])_([^_\n]+)_(?=$|[\s)）.，。、；：])/g, '$1$2');
  s = s.replace(/^\s*([-*_]\s*){3,}$/gm, '');
  s = s.replace(/[（(]\s*[)）]/g, '').replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n').trim();
  s = s.replace(/^(这里是|这是)?一段?代码[，,]?请看屏幕[。.]?$/gm, '这里有一段代码，请看屏幕。');
  const chars = Array.from(s);
  if (!chars.length) return { text: '', truncated: false, originalChars, spokenChars: 0 };
  const limit = Math.max(20, Math.floor(Number(maxChars) || 600));
  if (chars.length <= limit) return { text: s, truncated: false, originalChars, spokenChars: chars.length };
  let cut = chars.slice(0, limit).join('');
  // End at a sentence boundary near the limit rather than in the middle of a word.
  const floor = Math.floor(limit * 0.6);
  let best = -1;
  for (let i = cut.length - 1; i >= floor; i--) { if ('。！？!?；;\n.'.includes(cut[i])) { best = i; break; } }
  if (best >= floor) cut = cut.slice(0, best + 1);
  const text = `${cut.trim()}……先读到这里，完整内容请看屏幕。`;
  return { text, truncated: true, originalChars, spokenChars: Array.from(cut.trim()).length };
}

export class VoiceService {
  constructor({ inbox, config = {}, env = process.env, home = os.homedir(), logger = null } = {}) {
    if (!inbox) throw new Error('VoiceService needs an inbox');
    this.inbox = inbox;
    this.env = env; this.home = home; this.logger = logger;
    this.config = resolveVoiceConfig(config, { env, home });
    this.children = new Set();
    this._sttChain = Promise.resolve();
    this._closed = false;
  }

  _resolve() {
    const c = this.config;
    const whisperBin = c.enabled ? (c.whisperBin ? findExecutable(c.whisperBin, { home: this.home, env: this.env }) : findExecutable('whisper-cli', { home: this.home, env: this.env })) : null;
    let modelPath = null;
    if (c.enabled) {
      if (c.modelPath) { const p = expandHome(c.modelPath, this.home); if (isFile(p)) modelPath = p; }
      if (!modelPath) {
        for (const name of VOICE_MODEL_CANDIDATES) {
          for (const dir of c.modelDirs) { const p = path.join(dir, name); if (isFile(p)) { modelPath = p; break; } }
          if (modelPath) break;
        }
      }
      if (!modelPath) for (const dir of c.modelDirs) {
        let names = []; try { names = fs.readdirSync(dir).filter(n => /\.bin$/i.test(n)).sort(); } catch { continue; }
        if (names.length) { modelPath = path.join(dir, names[0]); break; }
      }
    }
    const ffmpegBin = c.enabled ? findExecutable(c.ffmpegBin || 'ffmpeg', { home: this.home, env: this.env }) : null;
    const sayBin = c.enabled ? findExecutable(c.sayBin, { home: this.home, env: this.env }) : null;
    const sttReason = !c.enabled ? 'disabled' : !whisperBin ? 'whisper_missing' : !modelPath ? 'model_missing' : null;
    const ttsReason = !c.enabled ? 'disabled' : !sayBin ? 'tts_unavailable' : null;
    return {
      stt: { available: !sttReason, engine: 'whisper.cpp', reason: sttReason, whisperBin, modelPath, model: modelPath ? path.basename(modelPath) : null, ffmpegBin },
      tts: { available: !ttsReason, engine: 'macos-say', reason: ttsReason, sayBin, voice: c.ttsVoice },
    };
  }

  status() {
    const r = this._resolve();
    const c = this.config;
    return {
      ok: true,
      enabled: c.enabled,
      stt: { available: r.stt.available, engine: r.stt.engine, reason: r.stt.reason, model: r.stt.model, ffmpeg: !!r.stt.ffmpegBin },
      tts: { available: r.tts.available, engine: r.tts.engine, reason: r.tts.reason, voice: r.tts.voice },
      limits: { maxAudioSeconds: c.maxAudioSeconds, maxAudioBytes: c.maxAudioBytes, maxSpeakChars: c.maxSpeakChars },
      inbox: { count: this.inbox.count },
      ready: r.stt.available && r.tts.available,
    };
  }

  _spawn(bin, args, { timeoutMs = 60000, maxStdout = 4 * 1024 * 1024 } = {}) {
    return new Promise((resolve, reject) => {
      if (this._closed) { reject(new VoiceError(503, 'service_stopping')); return; }
      let child;
      try { child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); }
      catch (e) { reject(e); return; }
      this.children.add(child);
      let out = '', err = '', outBytes = 0, settled = false;
      const done = (failure, value) => {
        if (settled) return; settled = true; clearTimeout(timer); this.children.delete(child);
        if (failure) reject(failure); else resolve(value);
      };
      const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } done(new VoiceError(504, 'voice_timeout')); }, timeoutMs);
      timer.unref?.();
      child.stdout.on('data', (d) => { outBytes += d.length; if (outBytes > maxStdout) { try { child.kill('SIGKILL'); } catch { /* gone */ } done(new VoiceError(502, 'voice_output_too_large')); return; } out += d.toString('utf8'); });
      child.stderr.on('data', (d) => { if (err.length < 16000) err += d.toString('utf8'); });
      child.on('error', (e) => done(e));
      child.on('close', (code, signal) => done(null, { code, signal, stdout: out, stderr: err }));
    });
  }

  /** Serialised so one phone call cannot start a pile of whisper processes on the Mac. */
  transcribeFile(inputPath, { ext = '.wav', language = null } = {}) {
    const job = this._sttChain.then(() => this._transcribeNow(inputPath, { ext, language }));
    this._sttChain = job.then(() => {}, () => {});
    return job;
  }

  async _transcribeNow(inputPath, { ext = '.wav', language = null }) {
    const c = this.config;
    const r = this._resolve();
    if (!r.stt.available) throw new VoiceError(503, r.stt.reason || 'stt_unavailable');
    const temps = [];
    const convert = async () => {
      if (!r.stt.ffmpegBin) throw new VoiceError(503, 'ffmpeg_missing');
      const out = path.join(this.inbox.tmpDir, `conv-${process.pid}-${crypto.randomBytes(4).toString('hex')}.wav`);
      temps.push(out);
      const res = await this._spawn(r.stt.ffmpegBin, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', inputPath, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', out], { timeoutMs: 30000 });
      if (res.code !== 0 || !isFile(out)) { if (res.code !== 0 && res.stderr) this.logger?.(`voice ffmpeg failed: ${res.stderr.slice(0, 300)}`); throw new VoiceError(400, 'audio_decode_failed'); }
      return out;
    };
    try {
      let wavPath;
      if (ext === '.wav') wavPath = inputPath; else wavPath = await convert();
      const run = async (file) => {
        const args = ['-m', r.stt.modelPath, '-f', file, '-l', language || c.language, '-t', String(c.threads), '-nt', '-np'];
        if (c.prompt) args.push('--prompt', c.prompt);
        return this._spawn(r.stt.whisperBin, args, { timeoutMs: c.transcribeTimeoutMs });
      };
      let res = await run(wavPath);
      if (res.code !== 0 && ext === '.wav' && r.stt.ffmpegBin && !temps.length) {
        // Not every RIFF/WAVE upload is a layout whisper-cli likes; let ffmpeg normalise once before giving up.
        wavPath = await convert();
        res = await run(wavPath);
      }
      if (res.code !== 0) {
        this.logger?.(`voice whisper failed (${res.code ?? res.signal}): ${String(res.stderr).slice(0, 300).replace(/\s+/g, ' ')}`);
        throw new VoiceError(502, 'transcribe_failed');
      }
      return { text: normalizeTranscript(res.stdout), raw: res.stdout };
    } finally {
      for (const t of temps) { try { fs.unlinkSync(t); } catch { /* already gone */ } }
    }
  }

  async speak(rawText, { voice = null, rate = null } = {}) {
    const c = this.config;
    const r = this._resolve();
    if (!r.tts.available) throw new VoiceError(503, r.tts.reason || 'tts_unavailable');
    const { text, truncated, originalChars, spokenChars } = speakableText(rawText, { maxChars: c.maxSpeakChars });
    if (!text) throw new VoiceError(422, 'nothing_to_speak');
    const wanted = typeof voice === 'string' && /^[A-Za-z0-9][A-Za-z0-9 _().-]{0,59}$/.test(voice) ? voice : c.ttsVoice;
    const spokenRate = rate !== null && rate !== undefined && Number.isFinite(Number(rate)) ? Math.min(300, Math.max(120, Math.round(Number(rate)))) : c.ttsRate;
    const key = crypto.createHash('sha256').update(`${wanted}|${spokenRate}|${text}`).digest('hex').slice(0, 32);
    const final = path.join(this.inbox.ttsDir, `${key}.wav`);
    const meta = { voice: wanted, rate: spokenRate, truncated, originalChars, spokenChars };
    if (isFile(final) && fs.statSync(final).size > 44) {
      try { const now = new Date(); fs.utimesSync(final, now, now); } catch { /* cache touch is best effort */ }
      return { file: final, mime: 'audio/wav', ...meta, cached: true };
    }
    const stamp = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    const txt = path.join(this.inbox.tmpDir, `say-${stamp}.txt`);
    const tmp = path.join(this.inbox.ttsDir, `${key}.${stamp}.tmp.wav`);
    fs.writeFileSync(txt, text, { encoding: 'utf8', mode: 0o600 });
    let res;
    try {
      res = await this._spawn(r.tts.sayBin, ['-v', wanted, '-r', String(spokenRate), '-f', txt, '--file-format=WAVE', '--data-format=LEI16@22050', '-o', tmp], { timeoutMs: c.speakTimeoutMs, maxStdout: 64 * 1024 });
      if (res.code !== 0 || !isFile(tmp) || fs.statSync(tmp).size <= 44) {
        const detail = String(res.stderr || '').replace(/\s+/g, ' ').slice(0, 200);
        this.logger?.(`voice say failed: ${detail || `exit ${res.code ?? res.signal}`}`);
        throw new VoiceError(/voice|voice not found|not found/i.test(detail) ? 503 : 502, /voice/i.test(detail) ? 'tts_voice_missing' : 'tts_failed', detail ? { detail } : {});
      }
      fs.renameSync(tmp, final);
    } finally {
      for (const f of [txt, tmp]) { try { fs.unlinkSync(f); } catch { /* renamed or never created */ } }
    }
    this._pruneTts();
    return { file: final, mime: 'audio/wav', ...meta, cached: false };
  }

  _pruneTts() {
    const max = this.config.ttsCacheMax;
    try {
      const files = fs.readdirSync(this.inbox.ttsDir).filter(n => /^[0-9a-f]{32}\.wav$/.test(n)).map(n => {
        const f = path.join(this.inbox.ttsDir, n); let m = 0; try { m = fs.statSync(f).mtimeMs; } catch { /* raced */ }
        return { f, m };
      }).sort((a, b) => b.m - a.m);
      for (const old of files.slice(max)) { try { fs.unlinkSync(old.f); } catch { /* raced */ } }
    } catch { /* cache pruning is best effort */ }
  }

  close() {
    this._closed = true;
    for (const child of this.children) { try { child.kill('SIGTERM'); } catch { /* gone */ } }
    this.children.clear();
  }
}
