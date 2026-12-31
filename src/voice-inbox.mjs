// Durable, private store for the voice "idea inbox" and the recordings behind it.
//
// Text is the part that must never be lost: every change is one JSON line appended to
// inbox.jsonl before the API answers. A crash can only tear the last line, which is
// ignored on load; everything acknowledged earlier is still there. Audio files are
// written next to it and removed when their entry is deleted.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** Entry ids double as audio file names, so the shape is strict. */
export const VOICE_ID_RE = /^v_[0-9a-f]{16}$/;
export const VOICE_CALL_RE = /^c_[0-9a-f]{8,24}$/;
export const VOICE_SPEAKERS = Object.freeze(['you', 'claude', 'note']);
export const VOICE_TEXT_LIMIT = 50000;

const AUDIO_EXT = new Map([
  ['.wav', 'audio/wav'], ['.webm', 'audio/webm'], ['.ogg', 'audio/ogg'],
  ['.m4a', 'audio/mp4'], ['.mp3', 'audio/mpeg'],
]);
const AUDIO_NAME_RE = /^v_[0-9a-f]{16}\.(wav|webm|ogg|m4a|mp3)$/;

export function newVoiceId() { return `v_${crypto.randomBytes(8).toString('hex')}`; }

function cleanText(raw, { max = VOICE_TEXT_LIMIT } = {}) {
  if (typeof raw !== 'string') return null;
  // Normalise line endings and drop control characters other than newline and tab.
  let text = raw.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (!text) return null;
  let truncated = false;
  const chars = Array.from(text);
  if (chars.length > max) { text = chars.slice(0, max).join(''); truncated = true; }
  return { text, truncated };
}

function cleanSession(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const key = typeof raw.key === 'string' ? raw.key.slice(0, 200) : '';
  const title = typeof raw.title === 'string' ? raw.title.slice(0, 200) : '';
  if (!key) return null;
  return { key, title };
}

export class VoiceInbox {
  constructor({ dir, now = () => Date.now(), logger = null } = {}) {
    if (!dir) throw new Error('VoiceInbox needs a directory');
    this.dir = dir;
    this.audioDir = path.join(dir, 'audio');
    this.ttsDir = path.join(dir, 'tts');
    this.tmpDir = path.join(dir, 'tmp');
    this.file = path.join(dir, 'inbox.jsonl');
    this.now = now;
    this.logger = logger;
    this.entries = [];
    this.byId = new Map();
    for (const d of [dir, this.audioDir, this.ttsDir, this.tmpDir]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    this._load();
  }

  get count() { return this.entries.length; }

  /** Totals for the badge: the owner's captured ideas versus everything kept (including Claude's replies). */
  counts() {
    let you = 0, claude = 0, note = 0;
    for (const e of this.entries) { if (e.speaker === 'claude') claude++; else if (e.speaker === 'note') note++; else you++; }
    return { count: this.entries.length, total: this.entries.length, you, claude, note, mine: you + note };
  }

  _load() {
    let raw = '';
    try { raw = fs.readFileSync(this.file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') this.logger?.('voice inbox unreadable'); return; }
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; /* a torn final line is expected after a crash */ }
      if (!ev || typeof ev !== 'object') continue;
      try {
        if (ev.op === 'add' && ev.entry && VOICE_ID_RE.test(ev.entry.id) && typeof ev.entry.text === 'string') {
          const e = { ...ev.entry };
          if (!this.byId.has(e.id)) { this.entries.push(e); this.byId.set(e.id, e); }
        } else if (ev.op === 'edit' && VOICE_ID_RE.test(ev.id) && typeof ev.text === 'string') {
          const e = this.byId.get(ev.id);
          if (e) {
            // A saved edit means the owner reviewed the text; it is no longer an unreviewed machine guess.
            e.text = ev.text; e.editedAt = Number(ev.at) || this.now();
            delete e.truncated; delete e.uncertain; delete e.uncertainReason; delete e.confidence;
          }
        } else if (ev.op === 'delete' && VOICE_ID_RE.test(ev.id)) {
          const e = this.byId.get(ev.id);
          if (e) { this.byId.delete(ev.id); this.entries = this.entries.filter(x => x.id !== ev.id); }
        }
      } catch { /* skip a malformed event, keep the rest */ }
    }
  }

  _append(ev) {
    fs.appendFileSync(this.file, JSON.stringify(ev) + '\n', { encoding: 'utf8', mode: 0o600 });
  }

  _view(e) {
    const out = { ...e };
    if (out.audio) out.audioUrl = `/api/voice/audio/${out.id}`;
    return out;
  }

  get(id) { const e = VOICE_ID_RE.test(String(id)) ? this.byId.get(id) : null; return e ? this._view(e) : null; }

  /** Newest first. `limit` counts from the newest entry. */
  list({ limit = 1000, speaker = null, callId = null } = {}) {
    const max = Math.max(1, Math.min(5000, Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : 1000));
    const out = [];
    for (let i = this.entries.length - 1; i >= 0 && out.length < max; i--) {
      const e = this.entries[i];
      if (speaker && e.speaker !== speaker) continue;
      if (callId && e.callId !== callId) continue;
      out.push(this._view(e));
    }
    return out;
  }

  add({ id = null, text, speaker = 'you', source = 'manual', callId = null, session = null, audio = null, durationMs = null, at = null, uncertain = false, uncertainReason = null, confidence = null } = {}) {
    if (id != null && !VOICE_ID_RE.test(String(id))) return { error: 'bad_id' };
    if (speaker != null && !VOICE_SPEAKERS.includes(speaker)) return { error: 'bad_speaker' };
    const clean = cleanText(text);
    if (!clean) return { error: 'empty_text' };
    if (id && this.byId.has(id)) return { entry: this.get(id), duplicate: true };
    if (audio != null && !(typeof audio === 'string' && AUDIO_NAME_RE.test(audio) && audio.startsWith(`${id}.`))) return { error: 'bad_audio' };
    if (callId != null && !(typeof callId === 'string' && VOICE_CALL_RE.test(callId))) callId = null;
    const ts = Number.isFinite(at) ? at : this.now();
    const entry = {
      id: id || newVoiceId(), at: ts, speaker, source: String(source || 'manual').slice(0, 24), text: clean.text,
      callId, session: cleanSession(session), audio: audio || null,
      durationMs: Number.isFinite(durationMs) && durationMs > 0 ? Math.round(durationMs) : null,
    };
    if (clean.truncated) entry.truncated = true;
    // A weak or repetitive transcript is still kept with its recording, but flagged as a guess to review.
    if (uncertain === true) {
      entry.uncertain = true;
      entry.uncertainReason = ['uncertain', 'repeat', 'filler'].includes(uncertainReason) ? uncertainReason : 'uncertain';
      if (typeof confidence === 'number' && Number.isFinite(confidence)) entry.confidence = Math.round(Math.min(1, Math.max(0, confidence)) * 1000) / 1000;
    }
    this._append({ op: 'add', entry });
    this.entries.push(entry); this.byId.set(entry.id, entry);
    return { entry: this._view(entry), duplicate: false };
  }

  edit(id, rawText) {
    const e = VOICE_ID_RE.test(String(id)) ? this.byId.get(id) : null;
    if (!e) return { error: 'not_found' };
    const clean = cleanText(rawText, { max: 20000 });
    if (!clean) return { error: 'empty_text' };
    const at = this.now();
    this._append({ op: 'edit', id: e.id, text: clean.text, at });
    e.text = clean.text; e.editedAt = at; delete e.truncated; delete e.uncertain; delete e.uncertainReason; delete e.confidence;
    return { entry: this._view(e) };
  }

  delete(id) {
    const e = VOICE_ID_RE.test(String(id)) ? this.byId.get(id) : null;
    if (!e) return { error: 'not_found' };
    this._append({ op: 'delete', id: e.id, at: this.now() });
    this.byId.delete(e.id); this.entries = this.entries.filter(x => x.id !== e.id);
    if (e.audio) { try { fs.unlinkSync(path.join(this.audioDir, e.audio)); } catch { /* already gone */ } }
    return { ok: true, id: e.id };
  }

  /** Persist the original recording for an entry. Returns the stored file name. */
  saveAudio(id, ext, buffer) {
    if (!VOICE_ID_RE.test(String(id))) throw new Error('bad_id');
    const safeExt = AUDIO_EXT.has(String(ext)) ? String(ext) : '.wav';
    const name = `${id}${safeExt}`;
    const file = path.join(this.audioDir, name);
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, buffer, { mode: 0o600 });
    fs.renameSync(tmp, file);
    return name;
  }

  audioFile(id) {
    const e = VOICE_ID_RE.test(String(id)) ? this.byId.get(id) : null;
    if (!e || !e.audio) return null;
    if (!AUDIO_NAME_RE.test(e.audio)) return null;
    const file = path.join(this.audioDir, e.audio);
    return { file, mime: AUDIO_EXT.get(path.extname(e.audio)) || 'application/octet-stream' };
  }
}
