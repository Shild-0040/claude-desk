// Live, read-only catalogue of every Claude Code transcript on this Mac.
// Transcript files stay where Claude Code puts them; we only cache a normalized
// projection inside our own data directory for fast restarts.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { FORMAT_VERSION, rebuildTranscriptCursor } from './local.mjs';
import { isAutoTitle, readableTitle } from './titles.mjs';

function walkJsonl(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkJsonl(p, out);
    else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

function atomicWrite(dest, data) {
  fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
  const tmp = `${dest}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, dest);
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

export class LocalVault {
  constructor({ projectsDir, registryDir, cacheDir, assetsDir, throttleMs = 700, persistDelayMs = 5000, persistThreshold = 48 } = {}) {
    const home = os.homedir();
    this.projectsDir = projectsDir || path.join(home, '.claude', 'projects');
    this.registryDir = registryDir || path.join(home, '.claude', 'sessions');
    this.cacheDir = cacheDir;
    this.assetsDir = assetsDir;
    this.throttleMs = throttleMs;
    this.persistDelayMs = persistDelayMs;
    this.persistThreshold = persistThreshold;
    this._dirty = new Map(); // id -> latest {base, messages} awaiting a coalesced cache write
    this._persistTimer = null;
    this.convs = new Map();
    this.metas = new Map();
    this._base = new Map();
    this.files = new Map(); // id -> absolute path
    this._refreshing = null;
    this._lastScan = 0;
    this._registry = new Map();
    this._tails = new Map(); // id -> TranscriptCursor for append-only refresh
    this.diagnostics = { rebuilt: 0, fromCache: 0, incremental: 0, tailBytesRead: 0, tailFallbacks: 0, failed: 0, persisted: 0, persistFailed: 0 };
  }

  _readRegistry() {
    const reg = new Map();
    let names = [];
    try { names = fs.readdirSync(this.registryDir); } catch { return reg; }
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      try {
        const d = JSON.parse(fs.readFileSync(path.join(this.registryDir, name), 'utf8'));
        if (!d || typeof d.sessionId !== 'string' || !pidAlive(d.pid)) continue;
        reg.set(d.sessionId, {
          pid: d.pid, cwd: d.cwd || null, startedAt: d.startedAt ?? null,
          // Claude Code reports "waiting" while an interactive question is open; that is not idle.
          status: d.status === 'busy' ? 'busy' : d.status === 'waiting' ? 'waiting' : 'idle',
          waitingFor: typeof d.waitingFor === 'string' ? d.waitingFor.slice(0, 80) : null,
          name: typeof d.name === 'string' ? d.name : null,
          version: d.version || null,
          kind: typeof d.kind === 'string' ? d.kind : null, entrypoint: typeof d.entrypoint === 'string' ? d.entrypoint : null,
        });
      } catch { /* registry can be mid-write; try again next tick */ }
    }
    return reg;
  }

  async init() {
    fs.mkdirSync(this.cacheDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.assetsDir, { recursive: true, mode: 0o700 });
    await this.refresh({ force: true });
    return this;
  }

  async refresh({ force = false } = {}) {
    if (this._refreshing) return this._refreshing;
    const now = Date.now();
    if (!force && now - this._lastScan < this.throttleMs) return;
    this._lastScan = now;
    // Always clear the in-flight marker in the caller's finally. When nothing
    // needed rebuilding, the scan below finishes without suspending; clearing
    // inside it would run before `task` is assigned and could leave a settled
    // promise behind that short-circuits every later refresh.
    const task = this._scan();
    this._refreshing = task;
    try { return await task; } finally { if (this._refreshing === task) this._refreshing = null; }
  }

  async _scan() {
    this._registry = this._readRegistry();
    const found = new Map();
    for (const p of walkJsonl(this.projectsDir)) found.set(path.basename(p, '.jsonl'), p);
    this.files = found;
    for (const id of [...this.metas.keys()]) if (!found.has(id)) { this.metas.delete(id); this.convs.delete(id); this._tails.delete(id); this._forgetDirty(id); }
    for (const [id, file] of found) {
      let st;
      try { st = fs.statSync(file); } catch { continue; }
      const version = `${st.size}:${Math.round(st.mtimeMs)}`;
      let base = this._base.get(id);
      if (!base || base.version !== version) {
        // Fast path: the file only grew and our cursor can prove the consumed
        // prefix is unchanged. Parse just the appended complete lines.
        const cursor = base ? this._tails.get(id) : null;
        let tail = null;
        if (cursor) {
          const readBefore = cursor.bytesRead;
          try { tail = cursor.tryAppend(st); } catch { tail = null; }
          if (tail) {
            this.diagnostics.incremental++;
            this.diagnostics.tailBytesRead += Math.max(0, cursor.bytesRead - readBefore);
            // Large active transcripts change while a turn streams. Keep the
            // in-memory projection exact immediately, but coalesce their cache
            // rewrites so a poll never pays for serialising the whole history.
            this._adopt(id, tail.conv, tail.meta, { defer: tail.conv.messages.length >= this.persistThreshold });
            base = tail.meta;
            this._base.set(id, base);
          } else {
            this._tails.delete(id);
            this.diagnostics.tailFallbacks++;
          }
        }
        if (!tail) {
          base = await this._loadOrRebuild(id, file, st);
          if (base) this._base.set(id, base);
        }
      }
      if (!base) continue;
      this.metas.set(id, this._applyLive(base));
    }
  }

  async _loadOrRebuild(id, file, st) {
    const metaPath = path.join(this.cacheDir, `${id}.meta.json`);
    const msgPath = path.join(this.cacheDir, `${id}.json`);
    const version = `${st.size}:${Math.round(st.mtimeMs)}`;
    try {
      if (fs.existsSync(metaPath) && fs.existsSync(msgPath)) {
        const disk = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        if (disk.format === FORMAT_VERSION && disk.version === version) {
          const body = JSON.parse(fs.readFileSync(msgPath, 'utf8'));
          if (body.format === FORMAT_VERSION && Array.isArray(body.messages)) {
            const base = { ...disk };
            delete base.live; delete base.status; delete base.pid; delete base.name;
            this.convs.set(id, { ...base, messages: body.messages });
            this.diagnostics.fromCache++;
            return disk;
          }
        }
      }
    } catch { /* corrupt cache → rebuild from source-of-truth transcript */ }
    return this._rebuild(id, file, st);
  }

  _writeCache(id, messages, base) {
    // Body first, metadata last: metadata.version is the commit marker. A crash
    // between the two leaves a stale version that triggers a clean rebuild
    // instead of pairing a new version with old messages.
    atomicWrite(path.join(this.cacheDir, `${id}.json`), JSON.stringify({ format: FORMAT_VERSION, id, messages }));
    atomicWrite(path.join(this.cacheDir, `${id}.meta.json`), JSON.stringify(base));
  }

  _forgetDirty(id) {
    this._dirty.delete(id);
    if (!this._dirty.size && this._persistTimer) { clearTimeout(this._persistTimer); this._persistTimer = null; }
  }

  /** Write every pending cache entry now. Safe to call at shutdown or from tests. */
  persistDirty() {
    if (this._persistTimer) { clearTimeout(this._persistTimer); this._persistTimer = null; }
    const dirty = [...this._dirty.values()];
    this._dirty.clear();
    for (const d of dirty) {
      try { this._writeCache(d.id, d.messages, d.base); this.diagnostics.persisted++; }
      catch { this.diagnostics.persistFailed++; /* cache is best-effort; the transcript stays authoritative */ }
    }
    return dirty.length;
  }

  async flush() { return this.persistDirty(); }

  _schedulePersist() {
    if (this._persistTimer || !this.persistDelayMs) { if (!this.persistDelayMs) this.persistDirty(); return; }
    this._persistTimer = setTimeout(() => { this._persistTimer = null; this.persistDirty(); }, this.persistDelayMs);
    this._persistTimer.unref?.();
  }

  /** Adopt a projection; large incremental updates may defer their disk mirror. */
  _adopt(id, conv, base, { defer = false } = {}) {
    if (defer) {
      this._dirty.set(id, { id, base, messages: conv.messages });
      this._schedulePersist();
    } else {
      this._forgetDirty(id);
      this._writeCache(id, conv.messages, base);
      this.diagnostics.persisted++;
    }
    this.convs.set(id, { ...conv, messages: conv.messages });
  }

  async _rebuild(id, file, st) {
    try {
      const { cursor, result } = await rebuildTranscriptCursor(file, { assetsDir: this.assetsDir, stat: st });
      const { conv, meta } = result;
      // Store the registry-independent base metadata; live fields are applied on every scan.
      const base = { ...meta };
      delete base.live; delete base.status; delete base.pid; delete base.name;
      this._adopt(id, conv, base);
      this._tails.set(id, cursor);
      this.diagnostics.rebuilt++;
      return base;
    } catch (e) {
      this.diagnostics.failed++;
      this.lastError = String(e?.message || e);
      this._tails.delete(id);
      return this._base.get(id) || null;
    }
  }

  _applyLive(base) {
    const r = this._registry.get(base.id);
    const m = { ...base };
    if (r) {
      m.live = true; m.status = r.status; m.pid = r.pid; m.waitingFor = r.waitingFor || null;
      // Claude Code registers brand-new windows under an auto code such as "agent-1e".
      // Never let that code hide the real title (generated title or first prompt);
      // only a meaningful registry name may take precedence.
      if (r.name && !isAutoTitle(r.name)) m.title = r.name;
      if (r.cwd) { m.cwd = r.cwd; m.project = r.cwd; }
    } else { m.live = false; m.status = 'closed'; m.pid = null; }
    m.title = readableTitle(m.title, { cwd: m.cwd, startedAt: m.createdAt });
    return m;
  }

  listMeta() { return [...this.metas.values()]; }

  /** Live registry entry for one session (pid, cwd, busy state), if its process is alive. */
  getRegistry(id) { return this._registry.get(id) || null; }

  /** Every live Claude Code registry entry on this scan, including windows with no transcript yet. */
  listRegistry() { return [...this._registry.entries()].map(([id, r]) => ({ id, ...r })); }

  getConversation(id) {
    const m = this.metas.get(id);
    const c = this.convs.get(id);
    if (!m || !c) return null;
    return { ...c, title: m.title, cwd: m.cwd, updatedAt: m.updatedAt, createdAt: m.createdAt, live: m.live, status: m.status, waitingFor: m.waitingFor || null, pid: m.pid, version: m.version, stale: false };
  }
}
