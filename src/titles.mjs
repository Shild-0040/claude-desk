// Display titles for the console.
//
// Claude Code (and some spawned terminals) register a brand-new session under an
// auto-generated code such as "agent-1e" or "worker-8e" until a real title exists.
// Those codes are useless on a phone. This module turns them into a readable
// default, and stores an optional owner-chosen name as a local overlay. The
// overlay never touches Claude Code's transcript or registry files.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fallbackTitle } from './local.mjs';

export const MAX_TITLE_CHARS = 48;
const GENERIC = new Set(['新会话', '新窗口', '未命名会话', '未命名', '新对话', 'untitled', 'untitled session', 'new chat', 'new session']);
// Suffix is exactly two lowercase hex characters, e.g. agent-1e / worker-8e / bot-2f.
const AUTO_CODE = /^[a-z0-9][a-z0-9._-]{0,30}-[0-9a-f]{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_RE = /^(mac|win:(cc|ds)|web):[A-Za-z0-9._:-]{1,160}$/;

/** True when a raw title carries no meaning a person could recognise. */
export function isAutoTitle(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return true;
  if (GENERIC.has(s.toLowerCase()) || /^新会话\s*[0-9]*$/.test(s)) return true;
  if (UUID.test(s)) return true;
  if (AUTO_CODE.test(s)) return true;
  return false;
}

const badTitle = (code) => Object.assign(new Error(code), { code });

/** Validate and tidy a title typed by the owner. Empty string means "back to automatic". */
export function cleanTitleInput(raw) {
  if (typeof raw !== 'string') throw badTitle('invalid_title');
  let s = raw.normalize('NFC').replace(/[\r\n\t]+/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f]/g, '');
  s = s.replace(/[\u200b-\u200d\u2060\ufeff]/g, '').replace(/\s+/g, ' ').trim();
  if (Array.from(s).length > MAX_TITLE_CHARS) throw badTitle('title_too_long');
  return s;
}

/** A short folder label for a working directory, on either computer. */
export function folderLabel(cwd) {
  const p = typeof cwd === 'string' ? cwd.trim() : '';
  if (!p) return '';
  if (/^\/(?:Users|home)\/[^/]+\/?$/.test(p) || /^[A-Za-z]:[\\/]Users[\\/][^\\/]+[\\/]?$/i.test(p)) return '个人目录';
  const parts = p.split(/[\\/]+/).filter(Boolean);
  return parts.at(-1) || '';
}

function clockLabel(ts) {
  if (!Number.isFinite(ts)) return '';
  const d = new Date(ts);
  if (!Number.isFinite(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Readable stand-in for a window whose CLI name is still an auto code. */
export function defaultWindowTitle({ cwd, startedAt } = {}) {
  const folder = folderLabel(cwd);
  const clock = clockLabel(startedAt);
  const core = `新窗口${clock ? ' ' + clock : ''}`;
  return folder ? `${folder} · ${core}` : core;
}

/** First real user prompt in a normalized message list, if any. */
export function firstUserPrompt(messages) {
  if (!Array.isArray(messages)) return null;
  for (const m of messages) {
    if (!m || m.role !== 'user') continue;
    let text = m.content;
    if (Array.isArray(text)) text = text.map((b) => (b && typeof b.text === 'string' ? b.text : '')).filter((t) => t.trim()).join(' ');
    if (typeof text !== 'string' || !text.trim()) continue;
    return text;
  }
  return null;
}

/**
 * Pick what a person should see: any meaningful title wins; an auto code is
 * replaced by a summary of the first prompt, or by folder + time before one exists.
 */
export function readableTitle(rawTitle, { cwd = '', startedAt = null, firstPrompt = null } = {}) {
  const raw = typeof rawTitle === 'string' ? rawTitle.trim() : '';
  if (raw && !isAutoTitle(raw)) return raw;
  if (typeof firstPrompt === 'string' && firstPrompt.trim()) {
    const fromPrompt = fallbackTitle(firstPrompt);
    if (fromPrompt && !isAutoTitle(fromPrompt)) return fromPrompt;
  }
  return defaultWindowTitle({ cwd, startedAt });
}

function atomicWrite(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Owner-chosen display names, persisted privately in data/titles.json. */
export class TitleStore {
  constructor({ file = null } = {}) {
    this.file = file;
    this.map = new Map(); // conversation key -> { title, updatedAt }
    if (file) this._load();
  }
  _load() {
    let body;
    try { body = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return; }
    const entries = body && typeof body === 'object' && body.titles && typeof body.titles === 'object' ? body.titles : null;
    if (!entries) return;
    for (const [key, value] of Object.entries(entries)) {
      if (!KEY_RE.test(key)) continue;
      const raw = value && typeof value === 'object' ? value.title : value;
      let title;
      try { title = cleanTitleInput(raw); } catch { continue; }
      if (!title) continue;
      const updatedAt = value && typeof value === 'object' && Number.isFinite(value.updatedAt) ? value.updatedAt : 0;
      this.map.set(key, { title, updatedAt });
    }
  }
  _serialize() {
    const titles = {};
    for (const [key, v] of this.map) titles[key] = { title: v.title, updatedAt: v.updatedAt };
    return JSON.stringify({ format: 1, titles }, null, 2);
  }
  _save() { if (this.file) atomicWrite(this.file, this._serialize()); }
  get(key) { return this.map.get(key)?.title || null; }
  isCustom(key) { return this.map.has(key); }
  /** Custom name if one is set, otherwise the automatic title unchanged. */
  apply(key, autoTitle) { return this.get(key) || autoTitle; }
  /** Save an empty title to remove the overlay and return to automatic naming. */
  set(key, rawTitle) {
    if (typeof key !== 'string' || !KEY_RE.test(key)) throw badTitle('invalid_key');
    const title = cleanTitleInput(rawTitle);
    const prev = this.map.get(key);
    if (title) this.map.set(key, { title, updatedAt: Date.now() });
    else this.map.delete(key);
    try { this._save(); }
    catch (e) {
      if (prev) this.map.set(key, prev); else this.map.delete(key);
      throw e;
    }
    return { title: title || null, custom: !!title };
  }
}
