// Live, read-only catalogue of every Claude Code transcript on this Mac.
// Transcript files stay where Claude Code puts them; we only cache a normalized
// projection inside our own data directory for fast restarts.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { FORMAT_VERSION, rebuildTranscriptCursor } from './local.mjs';
import { isAutoTitle, readableTitle } from './titles.mjs';
import { rebuildTranscriptsInParallel } from './parse-pool.mjs';

/**
 * Worker threads for the cold-start parse pool. Measured on a 10-core Apple
 * Silicon Mac, six workers plus the main thread was the sweet spot: more workers
 * (8 or 10) only added memory-bandwidth contention and ran slower. Small
 * machines keep one core for the HTTP server and the live-session reader.
 */
function defaultParallelWorkers() {
  try {
    const cores = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
    return Math.max(0, Math.min(6, cores - 1));
  } catch { return 0; }
}

/**
 * Recursive discovery of *.jsonl transcripts that remembers each directory's
 * listing until the directory itself changes. A project folder can hold dozens
 * of sessions, and re-reading every folder on every poll dominated the warm
 * scan; a directory's mtime changes whenever an entry is added or removed, so
 * the cached listing is reused and only the files themselves are re-stat'ed.
 */
class TranscriptWalker {
  constructor(root) { this.root = root; this.dirs = new Map(); this.diagnostics = { listed: 0, reused: 0 }; }

  list() {
    const out = [];
    this._walk(this.root, out);
    return out;
  }

  _walk(dir, out) {
    let st;
    try { st = fs.statSync(dir); } catch { this.dirs.delete(dir); return; }
    const stamp = `${st.ino}:${st.mtimeMs}:${st.ctimeMs}`;
    let entry = this.dirs.get(dir);
    if (!entry || entry.stamp !== stamp) {
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { /* raced with a removal */ }
      const files = [], subdirs = [];
      for (const e of entries) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) subdirs.push(p);
        else if (e.isFile() && e.name.endsWith('.jsonl')) files.push(p);
      }
      entry = { stamp, files, subdirs };
      this.dirs.set(dir, entry);
      this.diagnostics.listed++;
    } else {
      this.diagnostics.reused++;
    }
    for (const f of entry.files) out.push(f);
    // Subdirectories are always visited (their own mtime decides whether they
    // are re-listed), so a new transcript in an existing nested folder is seen.
    for (const d of entry.subdirs) this._walk(d, out);
  }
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
  constructor({
    projectsDir, registryDir, cacheDir, assetsDir, throttleMs = 700, persistDelayMs = 5000, persistThreshold = 48,
    // Cold start only: files at least this large in total are rebuilt on a worker pool.
    // Set parallelWorkers to 0 to keep every parse on the main thread.
    parallelWorkers = defaultParallelWorkers(), parallelMinBytes = 4 * 1024 * 1024,
  } = {}) {
    const home = os.homedir();
    this.projectsDir = projectsDir || path.join(home, '.claude', 'projects');
    this.registryDir = registryDir || path.join(home, '.claude', 'sessions');
    this.cacheDir = cacheDir;
    this.assetsDir = assetsDir;
    this.throttleMs = throttleMs;
    this.persistDelayMs = persistDelayMs;
    this.persistThreshold = persistThreshold;
    this.parallelWorkers = parallelWorkers;
    this.parallelMinBytes = parallelMinBytes;
    this._parallelTried = false;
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
    this._lazy = new Map(); // id -> { bodyPath, meta } : verified cache entry whose message body is read on first open
    this._walker = new TranscriptWalker(this.projectsDir);
    this._live = new Map(); // id -> memoised live metadata (see _applyLive)
    this.diagnostics = { rebuilt: 0, parallelRebuilt: 0, fromCache: 0, incremental: 0, tailBytesRead: 0, tailFallbacks: 0, failed: 0, persisted: 0, persistFailed: 0 };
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
    for (const p of this._walker.list()) found.set(path.basename(p, '.jsonl'), p);
    this.files = found;
    for (const id of [...this.metas.keys()]) if (!found.has(id)) { this.metas.delete(id); this.convs.delete(id); this._tails.delete(id); this._live.delete(id); this._lazy.delete(id); this._forgetDirty(id); }
    for (const id of this._live.keys()) if (!this._base.has(id)) this._live.delete(id);
    // First scan of this instance with no in-memory state: inactive transcripts go
    // to the worker pool, while the main thread handles live sessions (and any
    // cache hits) at the same time. Both sides work on disjoint ids.
    let cold = null;
    if (!this._parallelTried && this._base.size === 0 && this._lazy.size === 0 && this.convs.size === 0) {
      this._parallelTried = true;
      cold = this._beginColdParallel(found);
    }
    for (const [id, file] of found) {
      if (cold?.ids.has(id)) continue;
      await this._refreshOne(id, file);
    }
    if (cold) {
      await cold.promise;
      // A file a worker could not finish, or that changed while it was parsed, is
      // rebuilt here on the main thread. The pool can cost time, never coverage.
      for (const id of cold.ids) if (!this.metas.has(id)) await this._refreshOne(id, found.get(id));
    }
  }

  /** Bring one transcript's metadata up to date: tail-append, cached metadata, or full rebuild. */
  async _refreshOne(id, file) {
    let st;
    try { st = fs.statSync(file); } catch { return; }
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
    if (!base) return;
    this.metas.set(id, this._applyLive(base));
  }

  /** A cache entry whose metadata matches `version`, or null when missing, stale or corrupt. */
  _cachedMeta(id, version) {
    const metaPath = path.join(this.cacheDir, `${id}.meta.json`);
    const msgPath = path.join(this.cacheDir, `${id}.json`);
    try {
      if (!fs.existsSync(metaPath) || !fs.existsSync(msgPath)) return null;
      const disk = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      if (disk.format === FORMAT_VERSION && disk.version === version) return { disk, msgPath };
    } catch { /* corrupt cache → rebuild from source-of-truth transcript */ }
    return null;
  }

  /**
   * First-ever start on a large corpus: parse inactive transcripts in parallel.
   * Workers write the cache themselves and hand back only metadata, so the main
   * thread stores a lazy entry and never holds those message bodies until opened.
   * Sessions with a live registry entry stay on the main thread below, because an
   * in-memory tail cursor is what makes their frequent appends cheap to follow.
   * Any file a worker could not finish (or that changed mid-parse) is simply left
   * for the ordinary scan, which rebuilds it on the main thread.
   */
  _beginColdParallel(found) {
    if (!(this.parallelWorkers > 0) || found.size < 3) return null;
    const jobs = [];
    let totalBytes = 0;
    for (const [id, file] of found) {
      if (this._registry.has(id)) continue; // live sessions stay with the main thread's tail cursors
      let st;
      try { st = fs.statSync(file); } catch { continue; }
      const version = `${st.size}:${Math.round(st.mtimeMs)}`;
      if (this._cachedMeta(id, version)) continue; // valid cache entries are picked up as lazy hits by _refreshOne
      jobs.push({ id, file, size: st.size, version });
      totalBytes += st.size;
    }
    if (jobs.length < 2 || totalBytes < this.parallelMinBytes) return null;
    const ids = new Set(jobs.map((job) => job.id));
    const promise = (async () => {
      let results;
      try {
        results = await rebuildTranscriptsInParallel(jobs, { cacheDir: this.cacheDir, assetsDir: this.assetsDir, workers: Math.min(this.parallelWorkers, jobs.length) });
      } catch { return; /* the main-thread scan is the fallback for every file */ }
      for (const job of jobs) {
        const result = results.get(job.id);
        if (!result?.ok || !result.meta || result.meta.version !== job.version) continue;
        let current;
        try { current = fs.statSync(job.file); } catch { continue; }
        if (`${current.size}:${Math.round(current.mtimeMs)}` !== job.version) continue; // grew while parsing: rebuild on the main thread
        const base = { ...result.meta };
        delete base.live; delete base.status; delete base.pid; delete base.name;
        this._base.set(job.id, base);
        this._lazy.set(job.id, { bodyPath: path.join(this.cacheDir, `${job.id}.json`), meta: base });
        this.metas.set(job.id, this._applyLive(base));
        this.diagnostics.rebuilt++;
        this.diagnostics.parallelRebuilt++;
      }
    })();
    return { ids, promise };
  }

  async _loadOrRebuild(id, file, st) {
    const version = `${st.size}:${Math.round(st.mtimeMs)}`;
    const cached = this._cachedMeta(id, version);
    if (cached) {
      // Metadata is enough to list a conversation. Reading and parsing every
      // cached message body up front cost seconds on large histories; the body
      // is verified and projected on first open instead. Its format marker and
      // metadata version were written together as the commit record.
      this.convs.delete(id);
      this._lazy.set(id, { bodyPath: cached.msgPath, meta: cached.disk });
      this.diagnostics.fromCache++;
      return cached.disk;
    }
    return this._rebuild(id, file, st);
  }

  /** Materialise a cached conversation body on first use. Returns null if it is unreadable. */
  _hydrate(id) {
    const pending = this._lazy.get(id);
    if (!pending) return null;
    this._lazy.delete(id);
    try {
      const body = JSON.parse(fs.readFileSync(pending.bodyPath, 'utf8'));
      if (body.format !== FORMAT_VERSION || !Array.isArray(body.messages)) throw new Error('cache_body_invalid');
      const base = { ...pending.meta };
      delete base.live; delete base.status; delete base.pid; delete base.name;
      const conv = { ...base, messages: body.messages };
      this.convs.set(id, conv);
      return conv;
    } catch {
      // A damaged body is not trusted: rebuild from the authoritative transcript.
      const file = this.files.get(id);
      try { if (file) this._rebuild(id, file, fs.statSync(file)).catch(() => {}); } catch { /* file vanished */ }
      return null;
    }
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
    this._lazy.delete(id);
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

  /**
   * Project stored metadata plus the live registry state. The result is cached
   * per (base object, registry fields) so an unchanged conversation keeps the
   * same metadata object across scans instead of being rebuilt and re-titled on
   * every poll.
   */
  _applyLive(base) {
    const r = this._registry.get(base.id);
    const stamp = r ? `${r.pid}\u0000${r.status}\u0000${r.waitingFor || ''}\u0000${r.name || ''}\u0000${r.cwd || ''}` : '';
    const memo = this._live.get(base.id);
    if (memo && memo.base === base && memo.stamp === stamp) return memo.meta;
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
    this._live.set(base.id, { base, stamp, meta: m });
    return m;
  }

  /** Shallow copies: callers decorate overview entries (custom titles, managed flags). */
  listMeta() { return [...this.metas.values()].map((m) => ({ ...m })); }

  /** Live registry entry for one session (pid, cwd, busy state), if its process is alive. */
  getRegistry(id) { return this._registry.get(id) || null; }

  /** Every live Claude Code registry entry on this scan, including windows with no transcript yet. */
  listRegistry() { return [...this._registry.entries()].map(([id, r]) => ({ id, ...r })); }

  getConversation(id) {
    const m = this.metas.get(id);
    if (!m) return null;
    const c = this.convs.get(id) || this._hydrate(id);
    if (!c) return null;
    return { ...c, title: m.title, cwd: m.cwd, updatedAt: m.updatedAt, createdAt: m.createdAt, live: m.live, status: m.status, waitingFor: m.waitingFor || null, pid: m.pid, version: m.version, stale: false };
  }
}
