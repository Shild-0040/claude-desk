// Outbox for window-level control.
//
// Mac: a message is pasted into the one managed interactive `claude` process that
// owns the conversation (tmux on a private socket). A closed normal conversation
// is first reopened in a managed window under its original session id, so the
// phone and the Mac terminal share one live process rather than two writers.
//
// Windows: the existing Windows bridge delivers text to a live local window.
// This module only relays to that documented endpoint and follows the transcript.
//
// Job snapshots never contain prompt text, model output, stderr or credentials.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { planAskKeys, parseAskPrompt } from './window-host.mjs';
import { isDshSessionId, defaultDshDir, dshSocketPath, sendDshPrompt, sendDshInterrupt } from './dsh.mjs';
import { readableTitle } from './titles.mjs';

export const MAX_PROMPT_CHARS = 32000;
export const MAX_PENDING_PER_SESSION = 8;
const ACTIVE = new Set(['queued', 'waiting', 'running']);
const FORBIDDEN_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/; // ESC, NUL and other terminal controls; tab/LF allowed

export class OutboxError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const countRole = (messages, role) => (Array.isArray(messages) ? messages : []).reduce((n, m) => n + (m && m.role === role ? 1 : 0), 0);
export function normalizePrompt(text) {
  if (typeof text !== 'string') throw new OutboxError(400, 'invalid_message');
  const prompt = text.replace(/\r\n?/g, '\n').trim();
  if (!prompt) throw new OutboxError(400, 'empty_message');
  if (Array.from(prompt).length > MAX_PROMPT_CHARS) throw new OutboxError(413, 'message_too_long');
  if (FORBIDDEN_CHARS.test(prompt)) throw new OutboxError(400, 'invalid_characters');
  return prompt;
}

export class MacOutbox {
  constructor({
    vault, host = null, remote = null, readyPollMs = 240, winPollMs = 420,
    timeoutMs = 30 * 60 * 1000, noChangeTimeoutMs = 12000, windowStartTimeoutMs = 20000,
    keepFinishedMs = 5 * 60 * 1000, maxConcurrent = 2, maxJobs = 200, dshDir = defaultDshDir(), stateFile = null,
    windowRefreshTtlMs = 2500,
  } = {}) {
    if (!vault) throw new Error('MacOutbox requires a vault');
    this.vault = vault; this.host = host; this.remote = remote; this.dshDir = dshDir;
    this.readyPollMs = readyPollMs; this.winPollMs = winPollMs; this.timeoutMs = timeoutMs;
    this.noChangeTimeoutMs = noChangeTimeoutMs; this.windowStartTimeoutMs = windowStartTimeoutMs;
    this.keepFinishedMs = keepFinishedMs; this.maxConcurrent = maxConcurrent; this.maxJobs = maxJobs;
    this.jobs = []; this.queues = new Map(); this._writing = 0; this._closed = false;
    this._finishSeq = 0; // monotonic terminal-job order; Date.now() alone can tie within one millisecond
    this._waitTimer = null; this._pumpScheduled = false; this._pumping = false;
    this.promptCache = new Map(); // key -> { prompt, at }
    this._closing = new Set(); // Mac session ids whose managed window is being closed right now
    this._tracked = new Set(); this._watching = false; // delivered Mac turns, followed together by _watchMacTurns()
    this.held = new Map(); // key -> Set<job id> parked by pause; never a whole-conversation gate // key -> paused-at: undelivered phone messages stay parked until the owner resumes or sends again
    this.stateFile = stateFile || null; // optional private JSON snapshot so queued work survives a backend restart
    this.persistError = null;
    this.restoredCount = 0;
    // Listing the tmux server spawns a subprocess (~25 ms). Every phone poll asks for
    // the window state, so the pane map is reused for a short window; actions that
    // change windows refresh the host directly and never depend on this cache.
    this.windowRefreshTtlMs = windowRefreshTtlMs;
    this._windowsAt = 0;
    this._restorePersisted();
  }

  // ───────────────────────────── restart-safe queue snapshot ─────────────────────────────
  // Only undelivered work and recovery notices are written. A job is marked `running`
  // on disk BEFORE any text is handed to a window: after a crash such a job is reported
  // as outcome-unknown and is never auto-resent (at-most-once for uncertain turns).
  _isRestartNotice(j) { return !!j && j.state === 'error' && j.error === 'service_restarted'; }
  _persistSnapshot() {
    const jobs = [];
    for (const j of this.jobs) {
      const active = ACTIVE.has(j.state);
      const recovery = this._isRestartNotice(j);
      if (!active && !recovery) continue;
      // Only genuinely undelivered jobs (queued/waiting) need their text on disk. Once a job starts running its prompt
      // stays in memory only: after a crash it is reported outcome-unknown and never re-injected, so the disk snapshot
      // must not keep a possibly-delivered prompt around. The browser keeps the owner's own recovery copy locally.
      const keepText = active && j.state !== 'running';
      jobs.push({
        id: j.id, key: j.key, platform: j.platform, kind: j.kind || null, sid: j.sid, text: keepText ? j.text : '', cwd: j.cwd || '',
        state: j.state, error: j.error || null, createdAt: j.createdAt, startedAt: j.startedAt ?? null, endedAt: j.endedAt ?? null,
      });
    }
    const held = [];
    for (const [key, ids] of this.held) held.push([key, [...ids]]);
    return { version: 1, savedAt: Date.now(), held, jobs };
  }

  _persistNow() {
    if (!this.stateFile) return false;
    const tmp = `${this.stateFile}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true, mode: 0o700 });
      fs.writeFileSync(tmp, JSON.stringify(this._persistSnapshot()), { mode: 0o600 });
      fs.renameSync(tmp, this.stateFile);
      this.persistError = null;
      return true;
    } catch (e) {
      this.persistError = e?.code || 'write_failed';
      try { fs.unlinkSync(tmp); } catch { /* nothing to clean */ }
      return false;
    }
  }

  _restorePersisted() {
    if (!this.stateFile) return;
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(this.stateFile, 'utf8')); } catch { return; } // missing or corrupt: start clean
    if (!raw || raw.version !== 1 || !Array.isArray(raw.jobs)) return;
    const now = Date.now(), seen = new Set(), restored = [];
    for (const r of raw.jobs) {
      if (restored.length >= this.maxJobs) break;
      if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !r.id || r.id.length > 80 || seen.has(r.id)) continue;
      if (typeof r.sid !== 'string' || !r.sid || r.sid.length > 256 || typeof r.text !== 'string') continue;
      let platform, kind, key;
      if (r.platform === 'mac') { if (r.kind !== 'cc' && r.kind !== 'ds') continue; platform = 'mac'; kind = r.kind; key = `mac:${r.sid}`; }
      else if (r.platform === 'win' && (r.kind === 'cc' || r.kind === 'ds')) { platform = 'win'; kind = r.kind; key = `win:${kind}:${r.sid}`; }
      else continue;
      if (r.key !== key) continue;
      let state = r.state, error = r.error || null, endedAt = Number.isFinite(r.endedAt) ? r.endedAt : null, _done = false;
      if (state === 'running') { state = 'error'; error = 'service_restarted'; endedAt = now; _done = true; }
      else if (state === 'error') { if (error !== 'service_restarted') continue; _done = true; }
      else if (state === 'queued' || state === 'waiting') { if (!r.text.trim()) continue; } // undelivered work must still have its text
      else continue;
      if (_done) error = 'service_restarted';
      const createdAt = Number.isFinite(r.createdAt) ? r.createdAt : now;
      const startedAt = Number.isFinite(r.startedAt) ? r.startedAt : null;
      // Older snapshots may still contain running text; discard it on recovery so a possibly-delivered prompt is not kept.
      const job = { id: r.id, key, platform, kind, sid: r.sid, text: _done ? '' : r.text, cwd: typeof r.cwd === 'string' ? r.cwd : '', state, error, createdAt, startedAt, endedAt, _done };
      if (_done) job._finishSeq = ++this._finishSeq;
      seen.add(job.id); restored.push(job);
    }
    if (!restored.length) return;
    this.restoredCount = restored.filter(j => ACTIVE.has(j.state)).length;
    const rawHeld = Array.isArray(raw.held) ? raw.held : [];
    const held = new Map();
    for (const entry of rawHeld) {
      if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || !Array.isArray(entry[1])) continue;
      const [key, ids] = entry;
      const activeIds = new Set(restored.filter(j => j.key === key && ACTIVE.has(j.state)).map(j => j.id));
      const parked = ids.filter(id => typeof id === 'string' && activeIds.has(id));
      if (parked.length) held.set(key, new Set(parked));
    }
    this.jobs = restored;
    this._prune();
    for (const job of this.jobs) {
      if (!ACTIVE.has(job.state)) continue;
      const q = this.queues.get(job.key) || []; q.push(job); this.queues.set(job.key, q);
    }
    for (const [key, ids] of held) {
      const active = new Set(this.jobs.filter(j => j.key === key && ACTIVE.has(j.state)).map(j => j.id));
      const keep = new Set([...ids].filter(id => active.has(id)));
      if (keep.size) this.held.set(key, keep);
    }
    this._persistNow(); // rewrite any running→recovery conversion and drop expired notices
    let runnable = false;
    for (const [key, q] of this.queues) {
      // Restored undelivered work stays on disk and in the queue, but an outcome-unknown turn in the same conversation
      // blocks it until the person acknowledges (starts new work). Otherwise the later turn would hide the uncertainty.
      if (this.jobs.some(j => j.key === key && this._isRestartNotice(j))) continue;
      const parked = this.held.get(key); if (q.some(j => !(parked && parked.has(j.id)))) { runnable = true; break; }
    }
    if (runnable) this._pumpSoon();
  }

  _cachePrompt(key, prompt) {
    if (prompt && prompt.kind === 'ask') this.promptCache.set(key, { prompt, at: Date.now() });
    else this.promptCache.delete(key);
  }
  /** Freshly observed interactive menu for this window, if any (used to avoid typing into a menu). */
  _promptOpen(key) {
    const e = this.promptCache.get(key);
    if (!e) return false;
    if (Date.now() - e.at > 8000) { this.promptCache.delete(key); return false; }
    return true;
  }

  /** Refresh which live Mac processes are managed windows and which own addressable Terminal tabs.
   *  `force` bypasses the short pane-map TTL when a caller needs an immediate process listing. */
  async refreshWindows({ force = false } = {}) {
    if (force || Date.now() - this._windowsAt >= this.windowRefreshTtlMs) {
      if (this.host?.refresh) await this.host.refresh();
      this._windowsAt = Date.now();
    }
    if (!this.host?.refreshDirect) return;
    // Querying Terminal.app through AppleScript costs ~0.35 s. It is only needed
    // when there is a live registered process that the private tmux manager does
    // not already own; managed windows never use the direct tty map. With no such
    // candidate, drop any stale map so the next candidate is looked up afresh.
    let needDirect = true;
    try {
      if (typeof this.vault?.listRegistry === 'function' && typeof this.host.isManaged === 'function') {
        needDirect = (this.vault.listRegistry() || []).some(r => r && r.pid && !this.host.isManaged(r.id));
      }
    } catch { needDirect = true; }
    if (needDirect) await this.host.refreshDirect();
    else this.host.clearDirect?.();
  }
  isManaged(sid) { return !!this.host?.isManaged?.(sid); }
  /** Mac window kinds this installation can actually launch right now. */
  macLaunchKinds() { return ['cc', ...(this.host?.dsAvailable?.() ? ['ds'] : [])]; }
  /** A live DeepSeek terminal process owns a private per-session control socket. */
  canControlDs(sid) {
    if (!isDshSessionId(sid)) return false;
    try { return fs.existsSync(dshSocketPath(sid, this.dshDir)); } catch { return false; }
  }
  /** A Terminal.app-hosted foreground process can be addressed by its exact tty without replacing it. */
  canDirect(sid, pid) { return !!this.host?.canDirect?.(sid, pid); }
  workspaces() { return this.host?.workspaceList?.() || []; }
  canOpenIn(cwd) { return typeof this.host?.canOpen === 'function' ? this.host.canOpen(cwd) : true; }

  /** An interactive window that has registered with Claude Code but has no transcript yet.
   *  New windows have no transcript file until the first prompt: our managed pane's pid,
   *  or an original Terminal tab mapped directly by pid, is the source of truth while empty. */
  windowConversation(sid) {
    const conv = this.vault.getConversation(sid);
    if (conv) return conv;
    const pane = this.host?.paneFor?.(sid);
    let r = null; try { r = this.vault.getRegistry?.(sid) || null; } catch {}
    if (!r) return null;
    const managed = !!(pane && r.pid === pane.pid);
    // A CLI window the user opened in Terminal has no transcript until its first prompt.
    // It is still a real, addressable live window; non-interactive registrations are excluded.
    const external = !managed && r.kind === 'interactive' && this.canDirect(sid, r.pid);
    if (!managed && !external) return null;
    const now = Date.now();
    const startedAt = Number.isFinite(r.startedAt) ? r.startedAt : now;
    return {
      key: `mac:${sid}`, id: sid, source: 'mac', kind: 'cc', device: 'mac',
      // Before the first prompt there is no transcript title; "agent-1e" is not a name a person can use.
      title: readableTitle(r.name, { cwd: r.cwd || '', startedAt }),
      cwd: r.cwd || '', project: r.cwd || '', model: null, models: [], automated: false, updatedAt: now,
      createdAt: startedAt, lastMessageAt: null,
      live: true, status: r.status === 'busy' ? 'busy' : r.status === 'waiting' ? 'waiting' : 'idle', waitingFor: r.waitingFor || null, pid: r.pid,
      stats: null, version: null, sizeBytes: 0, stale: false, error: null, messages: [], _pending: true,
    };
  }
  /** Registry-only live windows (managed or directly addressable) to show alongside transcripts in the overview. */
  pendingWindows() {
    const out = [], seen = new Set();
    let ids = [];
    try { ids = [...(this.host?.panes?.keys?.() || this.host?.managed || [])]; } catch {}
    try { for (const r of this.vault.listRegistry?.() || []) ids.push(r.id); } catch {}
    for (const sid of ids) {
      if (seen.has(sid) || this.vault.metas?.has?.(sid)) continue;
      seen.add(sid);
      const c = this.windowConversation(sid);
      if (c?._pending) out.push(c);
    }
    return out;
  }

  _enqueue(job) {
    const key = job.key;
    const active = this.jobs.filter(j => j.key === key && ACTIVE.has(j.state));
    if (active.length >= MAX_PENDING_PER_SESSION) throw new OutboxError(429, 'queue_full');
    // New work in this conversation acknowledges an older restart notice; it is no longer the current outcome.
    this.jobs = this.jobs.filter(j => !(j.key === key && this._isRestartNotice(j)));
    job.id = crypto.randomUUID();
    job.state = 'queued'; job.createdAt = Date.now(); job.startedAt = null; job.endedAt = null;
    job.error = null; job._done = false;
    this.jobs.push(job);
    const q = this.queues.get(key) || [];
    q.push(job); this.queues.set(key, q);
    this._persistNow();
    this._prune(); this._pumpSoon();
    // `outbox.id` is the job currently moving (it may be an older one still running). The caller needs the id of the
    // job it just enqueued so an accepted-but-unconfirmed snapshot can be matched to the right turn on restart.
    return { ...this.stateFor(key), enqueuedId: job.id };
  }

  /** Queue text for a Mac conversation: inject into its managed window, reopening closed history there if needed. */
  submit(sid, text) {
    if (this._closed) throw new OutboxError(503, 'service_stopping');
    const prompt = normalizePrompt(text);
    if (!this.host) throw new OutboxError(503, 'send_unavailable');
    if (this._closing.has(sid)) throw new OutboxError(409, 'window_busy');
    // A brand-new managed window is registry-only until its first prompt; an old
    // closed conversation must never be accepted here until its reopened pid matches.
    const conv = this.windowConversation(sid);
    if (!conv) throw new OutboxError(404, 'not_found');
    if (conv.automated) throw new OutboxError(403, 'read_only_session');
    if (conv.kind === 'ds' || isDshSessionId(sid)) {
      // DeepSeek Harness is driven through the control socket of its single live
      // terminal process. Its stdout is rendered by that process; input never
      // travels through argv or a shell.
      if (conv.live && !this.canControlDs(sid)) {
        if (this.host.isManaged(sid)) throw new OutboxError(503, 'window_unavailable');
        throw new OutboxError(403, 'unmanaged_window');
      }
      if (!conv.live && !this.canOpenIn(conv.cwd || '')) {
        let exists = false; try { exists = fs.statSync(conv.cwd || '').isDirectory(); } catch {}
        throw new OutboxError(exists ? 403 : 404, exists ? 'cwd_not_allowed' : 'cwd_missing');
      }
      return this._enqueue({ key: `mac:${sid}`, platform: 'mac', kind: 'ds', sid, text: prompt, cwd: conv.cwd || '' });
    }
    if (conv.live && !this.host.isManaged(sid) && !this.canDirect(sid, conv.pid)) throw new OutboxError(403, 'unmanaged_window');
    if (!conv.live && !this.canOpenIn(conv.cwd || '')) {
      let exists = false; try { exists = fs.statSync(conv.cwd || '').isDirectory(); } catch {}
      throw new OutboxError(exists ? 403 : 404, exists ? 'cwd_not_allowed' : 'cwd_missing');
    }
    if (conv.live && this._promptOpen(`mac:${sid}`)) throw new OutboxError(409, 'prompt_waiting');
    // A fresh instruction is delivered as its own turn. Older messages parked by pause stay parked
    // (and visible in the queue) until the owner explicitly resumes or withdraws them.
    return this._enqueue({ key: `mac:${sid}`, platform: 'mac', kind: 'cc', sid, text: prompt, cwd: conv.cwd || '' });
  }

  /** Queue text for a live Windows Claude Code or DeepSeek terminal window through the old bridge's input route. */
  submitWindows(kind, sid, text) {
    if (this._closed) throw new OutboxError(503, 'service_stopping');
    if (kind !== 'cc' && kind !== 'ds') throw new OutboxError(400, 'bad_kind');
    const prompt = normalizePrompt(text);
    if (!this.remote?.sendInput) throw new OutboxError(503, 'send_unavailable');
    const key = `win:${kind}:${sid}`;
    const conv = this.remote.details?.get?.(key)?.conv || this.remote.listMeta?.().find(x => x.key === key);
    if (!conv) throw new OutboxError(404, 'not_found');
    if (conv.stale || conv.error === 'remote_unreachable' || conv.error === 'remote_timeout') throw new OutboxError(503, 'remote_unavailable');
    if (!conv.live) throw new OutboxError(409, 'window_closed');
    if (this._promptOpen(key)) throw new OutboxError(409, 'prompt_waiting');
    return this._enqueue({ key, platform: 'win', kind, sid, text: prompt, cwd: conv.cwd || '' });
  }

  // ───────────────────────────── pause / resume / recall ─────────────────────────────
  /** Whether the phone could interrupt the turn currently running in this Mac window. */
  interruptSupportMac(sid) {
    const no = (reason) => ({ available: false, reason });
    if (this._closed) return no('service_stopping');
    if (!this.host) return no('send_unavailable');
    let conv = null; try { conv = this.windowConversation(sid); } catch {}
    if (!conv) return no('not_found');
    if (conv.automated) return no('read_only_session');
    if (!conv.live) return no('window_closed');
    if (conv.kind === 'ds' || isDshSessionId(sid)) {
      if (this.canControlDs(sid)) return { available: true, reason: null };
      if (this.host.isManaged?.(sid) && typeof this.host.signalChild === 'function') return { available: true, reason: null };
      return no('window_unavailable');
    }
    if (this.host.isManaged?.(sid)) return { available: true, reason: null };
    if (this.canDirect(sid, conv.pid)) return { available: true, reason: null };
    return no('unmanaged_window');
  }
  /** The Windows bridge exposes a whitelisted-key route for Claude Code windows only; DeepSeek CLI has none. */
  interruptSupportWin(kind, sid) {
    const no = (reason) => ({ available: false, reason });
    if (this._closed) return no('service_stopping');
    if (kind !== 'cc' && kind !== 'ds') return no('bad_kind');
    if (kind !== 'cc') return no('interrupt_unsupported');
    if (typeof this.remote?.sendKeys !== 'function') return no('send_unavailable');
    const key = `win:${kind}:${sid}`;
    const conv = this.remote.details?.get?.(key)?.conv || this.remote.listMeta?.().find(x => x.key === key);
    if (!conv) return no('not_found');
    if (conv.stale || conv.error === 'remote_unreachable' || conv.error === 'remote_timeout') return no('remote_unavailable');
    if (!conv.live) return no('window_closed');
    return { available: true, reason: null };
  }

  /** Record that the window accepted an interrupt: the running phone job becomes `paused` (terminal),
   *  and every message still queued behind it stays parked under `held` until resume/new submit. */
  _completeInterrupt(key, runningJob) {
    const active = this.jobs.filter(j => j.key === key && ACTIVE.has(j.state));
    const keep = active.filter(j => j.state !== 'running');
    this.promptCache.delete(key);
    if (keep.length) this.held.set(key, new Set(keep.map(j => j.id))); else this.held.delete(key);
    const target = runningJob || active.find(j => j.state === 'running') || null;
    let paused = null;
    if (target) { paused = { id: target.id, text: target.text }; this._finish(target, 'paused'); }
    this._persistNow(); // parked ids must be durable even when there was no phone job to finish
    return { outbox: this.stateFor(key), paused };
  }

  /** Interrupt the turn running in a Mac window (managed Claude Code, original Terminal tab, or DeepSeek). */
  async interruptMac(sid) {
    if (this._closed) throw new OutboxError(503, 'service_stopping');
    const key = `mac:${sid}`;
    let conv = null; try { conv = this.windowConversation(sid); } catch {}
    if (!conv) throw new OutboxError(404, 'not_found');
    if (conv.automated) throw new OutboxError(403, 'read_only_session');
    if (!this.host) throw new OutboxError(503, 'send_unavailable');
    if (!conv.live) throw new OutboxError(409, 'window_closed');
    const runningJob = this.jobs.find(j => j.key === key && j.state === 'running') || null;
    const windowBusy = conv.status === 'busy' || conv.status === 'waiting';
    if (conv.kind === 'ds' || isDshSessionId(sid)) return await this._interruptDs(sid, key, conv, runningJob, windowBusy);
    const managed = !!this.host.isManaged?.(sid);
    const direct = !managed && this.canDirect(sid, conv.pid);
    if (!managed && !direct) throw new OutboxError(403, 'unmanaged_window');
    if (!runningJob && !windowBusy) throw new OutboxError(409, 'not_running');
    try {
      if (managed) {
        if (typeof this.host.interruptManaged !== 'function') throw Object.assign(new Error('interrupt_unsupported'), { code: 'interrupt_unsupported' });
        await this.host.interruptManaged(sid);
      } else {
        if (typeof this.host.interruptDirect !== 'function') throw Object.assign(new Error('interrupt_unsupported'), { code: 'interrupt_unsupported' });
        await this.host.interruptDirect(sid, conv.pid);
      }
    } catch (e) {
      const code = e?.code;
      if (code === 'unmanaged_window') throw new OutboxError(403, 'unmanaged_window');
      if (code === 'window_closed') throw new OutboxError(409, 'window_closed');
      if (code === 'interrupt_unsupported') throw new OutboxError(501, 'interrupt_unsupported');
      throw new OutboxError(502, 'window_write_failed');
    }
    return this._completeInterrupt(key, runningJob);
  }

  async _interruptDs(sid, key, conv, runningJob, windowBusy) {
    const controllable = this.canControlDs(sid) || (this.host.isManaged?.(sid) && typeof this.host.signalChild === 'function');
    if (!controllable) throw new OutboxError(403, 'unmanaged_window');
    if (!runningJob && !windowBusy) throw new OutboxError(409, 'not_running');
    let unsupported = false, interrupted = false;
    try { const r = await sendDshInterrupt({ sid, dir: this.dshDir }); interrupted = !!r?.interrupted; }
    catch (e) {
      const code = e?.code || '';
      if (code === 'unsupported' || code === 'bad_prompt') unsupported = true;
      else if (code === 'window_closed') throw new OutboxError(409, 'window_closed');
      else if (code === 'not_running') throw new OutboxError(409, 'not_running');
      else if (code === 'dsh_control_timeout') throw new OutboxError(504, 'window_interrupt_timeout');
      else throw new OutboxError(502, 'window_write_failed');
    }
    if (!unsupported && !interrupted) throw new OutboxError(409, 'not_running');
    if (unsupported) {
      // Terminals launched before this release predate the interrupt RPC. Their only child is the
      // active headless turn; signalling it is the same stop path the terminal uses for Ctrl+C/SIGTERM.
      if (typeof this.host.signalChild !== 'function') throw new OutboxError(501, 'interrupt_unsupported');
      let signalled = 0;
      try { signalled = await this.host.signalChild(conv.pid, 'SIGTERM'); } catch { signalled = 0; }
      if (!signalled) throw new OutboxError(409, 'not_running');
    }
    return this._completeInterrupt(key, runningJob);
  }

  /** Interrupt the turn running in a live Windows Claude Code window using the bridge's Esc key. */
  async interruptWin(kind, sid) {
    if (this._closed) throw new OutboxError(503, 'service_stopping');
    if (kind !== 'cc' && kind !== 'ds') throw new OutboxError(400, 'bad_kind');
    if (kind !== 'cc') throw new OutboxError(501, 'interrupt_unsupported');
    if (typeof this.remote?.sendKeys !== 'function') throw new OutboxError(503, 'send_unavailable');
    const key = `win:${kind}:${sid}`;
    let conv = null;
    try { conv = await this.remote.getConversation(kind, sid, { force: true }); }
    catch (e) {
      if (e?.code === 'remote_http_404' || e?.message === 'remote_http_404') throw new OutboxError(404, 'not_found');
      if (e?.code === 'remote_auth_expired') throw new OutboxError(502, 'remote_auth_expired');
      throw new OutboxError(503, 'remote_unavailable');
    }
    if (!conv || conv.stale || conv.error === 'remote_unreachable' || conv.error === 'remote_timeout') throw new OutboxError(503, 'remote_unavailable');
    if (!conv.live) throw new OutboxError(409, 'window_closed');
    const runningJob = this.jobs.find(j => j.key === key && j.state === 'running') || null;
    const windowBusy = conv.status === 'busy' || conv.status === 'waiting';
    if (!runningJob && !windowBusy) throw new OutboxError(409, 'not_running');
    try { await this.remote.sendKeys(kind, sid, ['escape']); }
    catch (e) {
      const code = e?.code;
      if (code === 'window_closed') throw new OutboxError(409, 'window_closed');
      if (code === 'remote_auth_expired') throw new OutboxError(502, 'remote_auth_expired');
      if (code === 'remote_timeout') throw new OutboxError(504, 'remote_timeout');
      if (code === 'remote_unreachable' || code === 'remote_unavailable') throw new OutboxError(503, 'remote_unreachable');
      if (code === 'bad_kind' || code === 'bad_keys') throw new OutboxError(400, 'bad_kind');
      throw new OutboxError(502, 'remote_error');
    }
    return this._completeInterrupt(key, runningJob);
  }

  /** Release messages parked by the last pause. Only undelivered queue items are affected; the paused turn is over. */
  resume(key) {
    if (this._closed) throw new OutboxError(503, 'service_stopping');
    if (!this.held.has(key)) return this.stateFor(key);
    this.held.delete(key);
    this._persistNow(); // the release is on disk before anything can be delivered
    this._pumpSoon();
    return this.stateFor(key);
  }

  /** Withdraw an undelivered message from the in-memory queue and hand its text back for editing.
   *  Without an id the newest still-undelivered job is chosen. Anything already handed to a window is final. */
  recall(key, id = null) {
    if (this._closed) throw new OutboxError(503, 'service_stopping');
    const undelivered = (j) => ACTIVE.has(j.state) && !j._injecting && !j._delivered;
    const mine = this.jobs.filter(j => j.key === key);
    let job = null;
    if (id != null) {
      if (typeof id !== 'string' || id.length > 80) throw new OutboxError(400, 'bad_job_id');
      job = mine.find(j => j.id === id) || null;
      if (!job) throw new OutboxError(404, 'not_found');
      if (!undelivered(job)) {
        if (job.state === 'running' || job._injecting || job._delivered || job.state === 'paused' || job.state === 'done') throw new OutboxError(409, 'already_delivered');
        throw new OutboxError(409, 'not_recallable');
      }
    } else {
      const candidates = mine.filter(undelivered);
      job = candidates[candidates.length - 1] || null;
      if (!job) {
        if (mine.some(j => j.state === 'running' || j.state === 'paused')) throw new OutboxError(409, 'already_delivered');
        throw new OutboxError(404, 'nothing_to_recall');
      }
    }
    const text = job.text;
    this._finish(job, 'recalled');
    if (this.held.has(key) && !this.jobs.some(j => j.key === key && ACTIVE.has(j.state))) this.held.delete(key);
    return { id: job.id, text };
  }

  /** Withdraw every message of this conversation that has not yet been injected into its window.
   *  Delivered turns are never touched, and nothing is released or sent as a side effect. */
  recallAll(key) {
    if (this._closed) throw new OutboxError(503, 'service_stopping');
    const undelivered = (j) => ACTIVE.has(j.state) && !j._injecting && !j._delivered;
    const mine = this.jobs.filter(j => j.key === key);
    const targets = mine.filter(undelivered);
    if (!targets.length) {
      if (mine.some(j => j.state === 'running' || j._injecting || j._delivered || j.state === 'paused' || j.state === 'done')) throw new OutboxError(409, 'already_delivered');
      throw new OutboxError(404, 'nothing_to_recall');
    }
    return targets.map(j => { const text = j.text; this._finish(j, 'recalled'); return { id: j.id, text }; });
  }

  /** Authenticated, per-conversation queue view: only still-active jobs, in delivery order.
   *  Kept separate from the small `outbox` status snapshot so status polling never leaks text by accident. */
  queueFor(key) {
    const ids = this.held.get(key) || null;
    return this.jobs.filter(j => j.key === key && ACTIVE.has(j.state)).map(j => ({
      id: j.id, state: j.state, text: j.text, createdAt: j.createdAt,
      held: !!(ids && ids.has(j.id)),
      canRecall: !j._injecting && !j._delivered,
    }));
  }

  /** Ask the Windows companion bridge to open a real Claude Code or DeepSeek window. */
  async openRemoteWindow(kind, cwd) {
    if (this._closed) throw new OutboxError(503, 'service_stopping');
    if (kind !== 'cc' && kind !== 'ds') throw new OutboxError(400, 'bad_kind');
    if (!this.remote || typeof this.remote.createWindow !== 'function') throw new OutboxError(503, 'launch_unavailable');
    try { if (this.remote.launchInfo) await this.remote.launchInfo(); } catch { /* the call below decides availability */ }
    if (typeof this.remote.canLaunchIn === 'function' && !this.remote.canLaunchIn(kind, cwd)) throw new OutboxError(403, 'cwd_not_allowed');
    let made;
    try { made = await this.remote.createWindow(kind, cwd); }
    catch (e) {
      const code = ['cwd_invalid', 'remote_auth_expired', 'remote_timeout', 'remote_unreachable', 'remote_unavailable', 'launch_failed'].includes(e?.code) ? e.code : 'launch_failed';
      const status = code === 'cwd_invalid' ? 400 : code === 'remote_timeout' ? 504 : code === 'launch_failed' || code === 'remote_auth_expired' ? 502 : 503;
      throw new OutboxError(status, code);
    }
    // Registration may land just after the bridge responds. Refresh the catalogue so the
    // phone can immediately show and follow the newly created live window.
    for (let i = 0; i < 8; i++) {
      try { await this.remote.refreshLists?.(); } catch { /* reported when opening */ }
      try {
        const found = await this.remote.getConversation?.(kind, made.id, { force: true });
        if (found && found.live && !found.stale) break;
      } catch { /* retry briefly */ }
      await sleep(Math.max(30, this.readyPollMs));
    }
    return { id: made.id, kind, cwd: made.cwd || cwd, pid: made.pid ?? null, terminalOpened: true };
  }

  /** Open a brand-new interactive window on this Mac and wait until its session is registered. */
  async openWindow(cwd, kind = 'cc') {
    if (this._closed) throw new OutboxError(503, 'service_stopping');
    if (kind !== 'cc' && kind !== 'ds') throw new OutboxError(400, 'bad_kind');
    if (!this.host) throw new OutboxError(503, 'send_unavailable');
    if (kind === 'ds' && this.host.dsAvailable && !this.host.dsAvailable()) throw new OutboxError(503, 'launch_unavailable');
    let opened;
    try { opened = await this.host.openWindow(kind === 'ds' ? { cwd, show: true, kind: 'ds' } : { cwd, show: true }); }
    catch (e) { throw new OutboxError(Number(e?.status) || 502, this._hostCode(e)); }
    try {
      const conv = await this._waitReady(opened.id);
      const base = { id: opened.id, cwd: opened.cwd || conv.cwd, pid: conv.pid ?? null, terminalOpened: !!opened.shown };
      return kind === 'ds' ? { ...base, kind: 'ds' } : base;
    } catch (e) {
      try { await this.host.kill?.(opened.id); } catch {}
      throw new OutboxError(Number(e?.status) || 504, this._hostCode(e, 'window_start_timeout'));
    }
  }
  async showWindow(sid) {
    if (!this.host?.showWindow) return false;
    try { return await this.host.showWindow(sid); } catch { return false; }
  }

  /** Settle every phone job belonging to a window that has just been closed. A running turn becomes a visible
   *  `terminated` outcome (its original is handed back in `released`); undelivered/queued originals are withdrawn the
   *  same way as recall, so no queued work can reopen the window the person just closed. */
  _releaseWindowJobs(key) {
    const active = this.jobs.filter(j => j.key === key && ACTIVE.has(j.state));
    const released = active.map(j => ({ id: j.id, text: j.text, outcome: j.state === 'running' ? 'interrupted' : 'recalled' }));
    // Finish undelivered jobs first and the running turn last: the visible outbox then reports the interrupted turn,
    // while the owner still gets every withdrawn follow-up back in original queue order.
    for (const j of active) if (j.state !== 'running') this._finish(j, 'recalled');
    for (const j of active) if (j.state === 'running') this._finish(j, 'error', 'terminated');
    return released;
  }

  /**
   * Close one console-managed Mac window (the private tmux session owned by this service).
   * Original Terminal windows the console did not open are never closed here and the transcript stays on disk.
   * Unconfirmed calls never kill a busy/waiting window; `{ force: true }` is the owner's explicit manual decision to
   * interrupt it. Force never relaxes ownership or read-only checks, and it releases phone originals for recovery.
   */
  async closeWindow(sid, { force = false } = {}) {
    if (this._closed) throw new OutboxError(503, 'service_stopping');
    if (!this.host?.kill) throw new OutboxError(503, 'send_unavailable');
    if (this._closing.has(sid)) throw new OutboxError(409, 'window_busy');
    this._closing.add(sid);
    try {
      try { await this.host.refresh?.(); } catch { /* a stale map is re-read below */ }
      try { await this.vault.refresh({ force: true }); } catch { /* best effort */ }
      if (!this.host.isManaged(sid)) {
        const known = this.vault.getConversation(sid) || this.windowConversation(sid);
        if (!known) throw new OutboxError(404, 'not_found');
        if (known.live) throw new OutboxError(403, 'unmanaged_window');
        throw new OutboxError(409, 'window_closed');
      }
      const conv = this.vault.getConversation(sid) || this.windowConversation(sid);
      if (conv?.automated) throw new OutboxError(403, 'read_only_session');
      const key = `mac:${sid}`;
      const guarded = !!((conv && (conv.status === 'busy' || conv.status === 'waiting')) || this.jobs.some(j => j.key === key && ACTIVE.has(j.state)));
      if (guarded && force !== true) throw new OutboxError(409, 'window_busy'); // unconfirmed callers never interrupt work or a pending human choice
      try { await this.host.kill(sid); }
      catch { throw new OutboxError(502, 'window_close_failed'); }
      let gone = false;
      for (let i = 0; i < 24; i++) {
        try { await this.host.refresh?.(); } catch { /* reported below */ }
        if (!this.host.isManaged(sid)) { gone = true; break; }
        await sleep(50);
      }
      if (!gone) throw new OutboxError(502, 'window_close_failed');
      try { await this.vault.refresh({ force: true }); } catch { /* the next scan reflects it */ }
      this.promptCache.delete(key);
      if (force !== true) return { id: sid };
      const released = this._releaseWindowJobs(key);
      return { id: sid, outbox: this.stateFor(key), released };
    } finally { this._closing.delete(sid); }
  }

  /** Safe, browser-facing snapshot for one conversation. */
  stateFor(key) {
    // An unresolved "did the restart lose this turn?" notice outranks ordinary status for the conversation. Restored
    // queued work behind it is held by _pump until acknowledged, so this stays the honest current status.
    let notice = null;
    for (const j of this.jobs) if (j.key === key && this._isRestartNotice(j) && (!notice || j._finishSeq > notice._finishSeq)) notice = j;
    if (notice) return { id: notice.id, state: 'error', createdAt: notice.createdAt, startedAt: notice.startedAt ?? null, pending: 0, error: 'service_restarted' };
    const active = this.jobs.filter(j => j.key === key && ACTIVE.has(j.state));
    const parkedIds = this.held.get(key) || null;
    const parked = parkedIds ? active.filter(j => parkedIds.has(j.id)) : [];
    if (parked.length && parked.length === active.length) {
      // Nothing is runnable: the turn that was running has ended and its parked messages wait for an explicit resume.
      const head = parked[0];
      return { id: head.id, state: 'paused', createdAt: head.createdAt, startedAt: head.startedAt ?? null, pending: parked.length, error: null, held: true };
    }
    if (!active.length) {
      // The most recently *finished* job is the current outcome, not whichever was enqueued last
      // (a later recalled/paused job may have ended before an earlier one completed).
      // Actual finish order, not timestamps: a turn completing in the same millisecond as a recall
      // or pause is still the latest outcome and must not be hidden by the earlier withdrawn job.
      let recent = null;
      for (const j of this.jobs) {
        if (j.key !== key) continue;
        if (!recent || j._finishSeq > recent._finishSeq) recent = j;
      }
      if (!recent) return null;
      return { id: recent.id, state: recent.state, createdAt: recent.createdAt, startedAt: recent.startedAt, pending: 0, error: recent.error || null };
    }
    // A fresh instruction may run while older paused messages remain parked. The live status reflects the
    // runnable work; parked items stay visible through queueFor() and heldCount, never silently released.
    const moving = active.filter(j => !(parkedIds && parkedIds.has(j.id)));
    const job = moving.find(j => j.state === 'running') || moving.find(j => j.state === 'waiting') || moving[0];
    const snap = {
      id: job.id, state: job.state, createdAt: job.createdAt, startedAt: job.startedAt,
      pending: moving.filter(j => j.state === 'queued' || j.state === 'waiting').length,
    };
    if (parked.length) snap.heldCount = parked.length;
    return snap;
  }

  _prune() {
    const cutoff = Date.now() - this.keepFinishedMs;
    const active = [], terminals = [];
    for (const j of this.jobs) {
      if (ACTIVE.has(j.state)) active.push(j);
      // A service_restarted notice is not an ordinary finished job: it must stay visible until the person acknowledges it
      // with new work (or it is superseded), never silently age out after keepFinishedMs while they are away.
      else if (this._isRestartNotice(j) || (j.endedAt || j.createdAt) > cutoff) terminals.push(j);
    }
    // Bound terminal history only; queued/running work is never evicted to make room. Unresolved restart notices
    // take priority over ordinary finished history, so a busy desk cannot silently bury a turn whose outcome is unknown.
    const budget = Math.max(0, this.maxJobs - active.length);
    const notices = terminals.filter(j => this._isRestartNotice(j)).sort((a, b) => b._finishSeq - a._finishSeq);
    const ordinary = terminals.filter(j => !this._isRestartNotice(j)).sort((a, b) => b._finishSeq - a._finishSeq);
    const kept = notices.slice(0, budget).concat(ordinary.slice(0, Math.max(0, budget - Math.min(budget, notices.length))));
    const keep = new Set(kept);
    this.jobs = this.jobs.filter(j => ACTIVE.has(j.state) || keep.has(j));
  }
  _pumpSoon() {
    if (this._pumpScheduled || this._closed) return;
    this._pumpScheduled = true;
    setImmediate(() => { this._pumpScheduled = false; this._pump(); });
  }
  // The concurrency limit covers only the moment a window is being opened or written to. Following the turn that
  // follows merely reads state and never holds a slot: long turns in other windows must not keep a message waiting
  // for a window that is free right now.
  _takeWriteSlot(job) { job._slot = true; this._writing++; }
  _releaseWriteSlot(job) {
    if (!job._slot) return;
    job._slot = false; this._writing = Math.max(0, this._writing - 1);
    this._pumpSoon(); // anything that waited for this slot goes out now, not when the turn ends
  }
  _armWait() {
    if (this._waitTimer || this._closed) return;
    this._waitTimer = setTimeout(async () => {
      this._waitTimer = null;
      if (this._closed) return;
      await this._syncWaiting();
      this._pump();
    }, this.readyPollMs);
    this._waitTimer.unref?.();
  }
  async _syncWaiting() {
    if (this._closed) return;
    try { await this.vault.refresh({ force: false }); } catch {}
    try { await this.host?.refresh?.(); } catch {}
    const winActive = this.jobs.filter(j => ACTIVE.has(j.state) && j.platform === 'win');
    if (!winActive.length || !this.remote) return;
    try { await this.remote.refreshLists?.(); } catch {}
    const keys = new Set(winActive.filter(j => j.state !== 'running').map(j => j.key));
    for (const key of keys) {
      const [, kind, ...rest] = key.split(':'); const sid = rest.join(':');
      try { await this.remote.getConversation(kind, sid, { force: true }); } catch {}
    }
  }

  async _pump() {
    if (this._closed || this._pumping) return;
    this._pumping = true;
    let recheck = false;
    try {
      for (const [key, q] of [...this.queues]) {
        // Never send newer queued turns in a conversation whose previous in-flight turn has an unknown outcome.
        if (this.jobs.some(j => j.key === key && this._isRestartNotice(j))) continue;
        const parkedIds = this.held.get(key) || null;
        // Parked jobs are skipped individually: a newer explicit instruction can run without flushing them.
        const job = q.find(j => !(parkedIds && parkedIds.has(j.id)));
        if (!job || job.state === 'running') continue;
        if (this._writing >= this.maxConcurrent) continue;
        if (job.platform === 'mac') recheck = (await this._considerMac(job)) || recheck;
        else recheck = (await this._considerWin(job)) || recheck;
      }
    } finally { this._pumping = false; }
    if (recheck) this._armWait();
  }
  _timedOutWaiting(job) {
    if (this._promptOpen(job.key)) return false; // waiting on a human choice is not a stuck job
    if (Date.now() - job.createdAt <= this.timeoutMs) return false;
    this._finish(job, 'error', 'timeout'); return true;
  }
  /** DeepSeek Harness windows are real Mac terminal processes with their own control socket. */
  async _considerMacDs(job) {
    let conv = null; try { conv = this.vault.getConversation(job.sid); } catch {}
    if (!conv) { this._finish(job, 'error', 'not_found'); return false; }
    if (conv.automated) { this._finish(job, 'error', 'read_only_session'); return false; }
    if (!this.host) { this._finish(job, 'error', 'send_unavailable'); return false; }
    if (conv.live) {
      if (conv.status === 'busy' || conv.status === 'waiting') { job.state = 'waiting'; return !this._timedOutWaiting(job); }
      if (!this.canControlDs(job.sid)) { this._finish(job, 'error', 'unmanaged_window'); return false; }
    }
    job.state = 'running'; job.startedAt = Date.now(); job.cwd = conv.cwd || job.cwd; this._takeWriteSlot(job);
    this._persistNow(); // outcome-unknown if the process dies from here on; never auto-resent
    this._runMacDs(job, conv).catch(() => { if (!job._done && !this._closed) this._finish(job, 'error', 'internal_error'); });
    return false;
  }

  async _runMacDs(job, conv) {
    let target = conv;
    if (!target.live) {
      const cwd = target.cwd || job.cwd;
      let ok = false; try { ok = fs.statSync(cwd).isDirectory(); } catch {}
      if (!ok) { this._finish(job, 'error', 'cwd_missing'); return; }
      try {
        await this.host.openWindow({ cwd, resumeSid: job.sid, show: true, kind: 'ds' });
        target = await this._waitReady(job.sid);
      } catch (e) {
        if (!job._done) this._finish(job, 'error', this._hostCode(e, 'window_start_timeout'));
        return;
      }
    }
    if (job._done || this._closed) return;
    const current = target || this.vault.getConversation(job.sid);
    if (!current || !current.live) { if (!job._done) this._finish(job, 'error', 'terminated'); return; }
    job.cwd = current.cwd || job.cwd; job._targetPid = current.pid ?? null;
    const before = { version: current.version, replies: countRole(current.messages, 'assistant'), error: current.lastError || null };
    try { job._injecting = true; await sendDshPrompt({ sid: job.sid, text: job.text, dir: this.dshDir }); job._delivered = true; job._injecting = false; }
    catch (e) {
      job._injecting = false;
      const code = e?.code === 'window_closed' ? 'window_closed' : e?.code === 'dsh_control_timeout' ? 'window_write_timeout' : 'window_write_failed';
      if (!job._done) this._finish(job, 'error', code);
      return;
    }
    job._injectedAt = Date.now();
    this._releaseWriteSlot(job);
    const st = { t0: Date.now(), sawBusy: false, lastChange: 0 };
    this._trackMacTurn(job, () => this._stepMacDsTurn(job, before, st));
  }

  /** One observation of a delivered DeepSeek turn. Runs inside the shared scan of _watchMacTurns(). */
  async _stepMacDsTurn(job, before, st) {
    const c = this.vault.getConversation(job.sid);
    if (!c) { this._finish(job, 'error', 'terminated'); return; }
    const busy = c.live && (c.status === 'busy' || c.status === 'waiting'); if (busy) st.sawBusy = true;
    const changed = c.version !== before.version; if (changed) st.lastChange = Date.now();
    const replied = countRole(c.messages, 'assistant') > before.replies;
    const failed = !!(c.lastError && c.lastError !== before.error);
    if (c.live && c.status === 'idle' && (replied || failed)) {
      if (c.lastError === 'interrupted') this._finish(job, 'paused');
      else if (c.lastError) this._finish(job, 'error', String(c.lastError)); else this._finish(job, 'done');
      return;
    }
    if (!c.live) { this._finish(job, replied && !c.lastError ? 'done' : 'error', replied && !c.lastError ? null : (c.lastError || 'terminated')); return; }
    const now = Date.now();
    if (now - st.t0 > this.timeoutMs) { this._finish(job, 'error', 'timeout'); return; }
    if (!st.sawBusy && !changed && now - st.t0 > this.noChangeTimeoutMs) { this._finish(job, 'error', 'no_result'); return; }
    if (changed && !busy && !replied && !failed && st.lastChange && now - st.lastChange > 4000 && now - st.t0 > this.noChangeTimeoutMs) { this._finish(job, 'error', 'no_result'); return; }
  }

  /** Start following a delivered Mac turn. All followed turns share one scan per tick (see _watchMacTurns()),
   *  so many long turns in different windows cost no more than one. */
  _trackMacTurn(job, step) {
    if (job._done || this._closed) return; // finished or withdrawn while it was being written: nothing left to follow
    job._step = step;
    this._tracked.add(job);
    this._armWatcher();
  }
  _armWatcher() {
    if (this._watching || this._closed || !this._tracked.size) return;
    this._watching = true;
    this._watchMacTurns().catch(() => {}).finally(() => { this._watching = false; this._armWatcher(); });
  }
  /** Re-read the registry and transcripts once, then let every followed Mac turn look at the same fresh state. */
  async _watchMacTurns() {
    while (!this._closed && this._tracked.size) {
      await sleep(this.readyPollMs);
      if (this._closed) break;
      try { await this.host.refresh(); } catch {}
      try { await this.vault.refresh({ force: true }); } catch {}
      for (const job of [...this._tracked]) {
        if (job._done) { this._tracked.delete(job); continue; }
        if (this._closed) break;
        try { await job._step(job); }
        catch { if (!job._done && !this._closed) this._finish(job, 'error', 'internal_error'); }
      }
    }
  }

  async _considerMac(job) {
    if (job.kind === 'ds') return await this._considerMacDs(job);
    let conv = null; try { conv = this.windowConversation(job.sid); } catch {}
    if (!conv) { this._finish(job, 'error', 'not_found'); return false; }
    if (conv.automated) { this._finish(job, 'error', 'read_only_session'); return false; }
    if (!this.host) { this._finish(job, 'error', 'send_unavailable'); return false; }
    if (conv.live) {
      if (!this.host.isManaged(job.sid) && !this.canDirect(job.sid, conv.pid)) { this._finish(job, 'error', 'unmanaged_window'); return false; }
      if (conv.status === 'busy' || conv.status === 'waiting') { job.state = 'waiting'; return !this._timedOutWaiting(job); }
      if (this.host.isManaged(job.sid)) {
        const prompt = await this.promptFor(job.sid);
        if (job._done || this._closed) return false;
        if (prompt) { job.state = 'waiting'; return !this._timedOutWaiting(job); }
      }
    }
    job.state = 'running'; job.startedAt = Date.now(); job.cwd = conv.cwd || job.cwd; this._takeWriteSlot(job);
    this._persistNow();
    this._runMac(job, conv).catch(() => { if (!job._done && !this._closed) this._finish(job, 'error', 'internal_error'); });
    return false;
  }

  /** Read the structured interactive prompt (if any) from a managed Mac window. */
  async promptFor(sid) {
    if (isDshSessionId(sid)) { this._cachePrompt(`mac:${sid}`, null); return null; }
    if (!this.host?.readPrompt) return null;
    let prompt = null;
    try { prompt = await this.host.readPrompt(sid); } catch { prompt = null; }
    this._cachePrompt(`mac:${sid}`, prompt);
    return prompt;
  }

  /** Tap an option in the live Mac terminal menu. Never queues arbitrary terminal keys. */
  async answerMac(sid, payload = {}) {
    if (this._closed) throw new OutboxError(503, 'service_stopping');
    if (isDshSessionId(sid)) throw new OutboxError(409, 'prompt_gone');
    if (!this.host?.answerPrompt) throw new OutboxError(503, 'send_unavailable');
    const conv = this.windowConversation(sid);
    if (!conv) throw new OutboxError(404, 'not_found');
    if (conv.automated) throw new OutboxError(403, 'read_only_session');
    if (!this.host.isManaged?.(sid)) throw new OutboxError(403, 'unmanaged_window');
    try { return await this.host.answerPrompt(sid, payload); }
    catch (e) {
      const known = new Set(['bad_answer_action', 'bad_option', 'not_multi_select', 'use_toggle', 'no_submit', 'prompt_gone', 'prompt_changed', 'prompt_unknown_cursor', 'unmanaged_window', 'bad_keys']);
      const code = known.has(e?.code) ? e.code : 'window_write_failed';
      const status = code === 'bad_answer_action' || code === 'bad_option' || code === 'not_multi_select' || code === 'use_toggle' ? 400 : code === 'unmanaged_window' ? 403 : code === 'window_write_failed' ? 502 : 409;
      throw new OutboxError(status, code);
    }
  }

  /** Same validated tap flow, but for a Windows window whose menu was read from its terminal screen. */
  async answerWin(kind, sid, payload = {}) {
    if (this._closed) throw new OutboxError(503, 'service_stopping');
    if (kind !== 'cc' && kind !== 'ds') throw new OutboxError(400, 'bad_kind');
    if (!this.remote?.sendKeys) throw new OutboxError(503, 'send_unavailable');
    let prompt = null;
    if (!Array.isArray(payload.keys)) {
      prompt = await this.promptForWin(kind, sid);
      if (!prompt) throw new OutboxError(409, 'prompt_gone');
      if (!payload.fingerprint || payload.fingerprint !== prompt.fingerprint) throw new OutboxError(409, 'prompt_changed');
    }
    let keys = payload.keys || null;
    if (!keys) {
      try { keys = planAskKeys(prompt, { action: payload.action, index: payload.index }); }
      catch (e) {
        const c = e?.code || 'bad_answer_action';
        const status = c === 'prompt_gone' || c === 'no_submit' || c === 'prompt_unknown_cursor' ? 409 : 400;
        throw new OutboxError(status, c);
      }
    }
    try {
      await this.remote.sendKeys(kind, sid, keys);
      await sleep(220);
      return await this.promptForWin(kind, sid);
    }
    catch (e) {
      const code = ['bad_keys', 'window_closed', 'remote_auth_expired', 'remote_timeout', 'remote_unreachable', 'remote_error'].includes(e?.code) ? e.code : 'remote_error';
      const status = code === 'bad_keys' ? 400 : code === 'window_closed' ? 409 : code === 'remote_auth_expired' ? 502 : code === 'remote_timeout' ? 504 : code === 'remote_error' ? 502 : 503;
      throw new OutboxError(status, code);
    }
  }
  _hostCode(e, fallback = 'window_failed') {
    const known = new Set(['cwd_missing', 'cwd_not_allowed', 'window_exists', 'window_spawn_failed', 'window_closed', 'window_write_failed', 'window_exited', 'window_start_timeout', 'window_unavailable', 'bad_session_id', 'unmanaged_window']);
    const c = String(e?.code || e?.message || '');
    return known.has(c) ? c : (e?.code === 'tmux_timeout' ? 'window_unavailable' : fallback);
  }
  _mapRemoteError(e) {
    const known = new Set(['window_closed', 'window_busy', 'remote_unavailable', 'remote_timeout', 'remote_auth_expired', 'remote_unreachable', 'remote_error', 'remote_send_rejected']);
    const c = String(e?.code || '');
    return known.has(c) ? c : 'remote_error';
  }

  async _waitReady(sid) {
    const end = Date.now() + this.windowStartTimeoutMs;
    while (Date.now() < end && !this._closed) {
      try { await this.host.refresh(); } catch {}
      try { await this.vault.refresh({ force: true }); } catch {}
      const pane = this.host.paneFor?.(sid);
      if (!pane) throw Object.assign(new Error('window_exited'), { status: 502, code: 'window_exited' });
      const conv = this.vault.getConversation(sid);
      if (conv && conv.live && conv.pid === pane.pid) return conv;
      const fresh = this.windowConversation(sid);
      if (fresh && fresh.live && fresh.pid === pane.pid) return fresh;
      await sleep(this.readyPollMs);
    }
    throw Object.assign(new Error('window_start_timeout'), { status: 504, code: 'window_start_timeout' });
  }

  async _runMac(job, conv) {
    let target = conv;
    if (!conv.live) {
      const cwd = conv.cwd || job.cwd;
      let ok = false; try { ok = fs.statSync(cwd).isDirectory(); } catch {}
      if (!ok) { this._finish(job, 'error', 'cwd_missing'); return; }
      try {
        await this.host.openWindow({ cwd, resumeSid: job.sid, show: true });
        target = await this._waitReady(job.sid);
      } catch (e) {
        if (!job._done) this._finish(job, 'error', this._hostCode(e, 'window_start_timeout'));
        return;
      }
    }
    if (job._done || this._closed) return;
    const current = target || this.windowConversation(job.sid);
    if (!current) { if (!job._done) this._finish(job, 'error', 'terminated'); return; }
    const before = { version: current.version, assist: countRole(current.messages, 'assistant') };
    job.cwd = current.cwd || job.cwd; job._targetPid = current.pid ?? null;
    try { job._injecting = true; await this.host.sendText(job.sid, job.text, current.pid ?? null); job._delivered = true; job._injecting = false; }
    catch (e) { job._injecting = false; if (!job._done) this._finish(job, 'error', this._hostCode(e, 'window_write_failed')); return; }
    job._injectedAt = Date.now();
    this._releaseWriteSlot(job);
    const st = { t0: Date.now(), sawBusy: false, lastChange: 0 };
    this._trackMacTurn(job, () => this._stepMacTurn(job, before, st));
  }

  /** One observation of a delivered Claude Code turn in a Mac window. Runs inside the shared scan of _watchMacTurns(). */
  async _stepMacTurn(job, before, st) {
    const pane = this.host.paneFor?.(job.sid);
    const c = this.vault.getConversation(job.sid);
    if (!c) {
      // Empty window: no transcript exists until the first prompt is accepted. It may be
      // one of our managed panes or an original Terminal tab we just wrote to directly.
      let r = null; try { r = this.vault.getRegistry?.(job.sid); } catch {}
      const managed = !!(pane && r && r.pid === pane.pid);
      const external = !!(r && r.kind === 'interactive' && r.pid === job._targetPid && this.canDirect(job.sid, r.pid));
      if (!managed && !external) { this._finish(job, 'error', 'terminated'); return; }
      if (r.status === 'busy' || r.status === 'waiting') st.sawBusy = true;
      const now = Date.now();
      if (now - st.t0 > this.timeoutMs) { this._finish(job, 'error', 'timeout'); return; }
      if (!st.sawBusy && now - st.t0 > this.noChangeTimeoutMs) { this._finish(job, 'error', 'no_result'); }
      return;
    }
    const busy = c.live && (c.status === 'busy' || c.status === 'waiting'); if (busy) st.sawBusy = true;
    const changed = c.version !== before.version; if (changed) st.lastChange = Date.now();
    const replied = countRole(c.messages, 'assistant') > before.assist;
    if (!busy && c.live) {
      const prompt = await this.promptFor(job.sid);
      if (job._done || this._closed) return;
      // An open question keeps the turn alive and restarts its clock: waiting on a person is not a stuck job.
      if (prompt) { st.sawBusy = true; st.lastChange = Date.now(); st.t0 = Date.now(); return; }
    }
    if (replied && c.live && !busy) { this._finish(job, 'done'); return; }
    if (!c.live) { this._finish(job, replied ? 'done' : 'error', replied ? null : 'terminated'); return; }
    const now = Date.now();
    if (!this._promptOpen(job.key) && now - st.t0 > this.timeoutMs) { this._finish(job, 'error', 'timeout'); return; }
    if (!st.sawBusy && !changed && now - st.t0 > this.noChangeTimeoutMs) { this._finish(job, 'error', 'no_result'); return; }
    if (changed && !busy && !replied && st.lastChange && now - st.lastChange > 4000) { this._finish(job, 'error', 'no_result'); return; }
  }

  async _considerWin(job) {
    const conv = this.remote?.details?.get?.(job.key)?.conv || this.remote?.listMeta?.().find(x => x.key === job.key);
    if (!conv) { this._finish(job, 'error', 'not_found'); return false; }
    if (conv.stale || conv.error === 'remote_unreachable' || conv.error === 'remote_timeout') { job.state = 'waiting'; return !this._timedOutWaiting(job); }
    if (!conv.live) { this._finish(job, 'error', 'window_closed'); return false; }
    if (conv.status === 'busy' || conv.status === 'waiting') { job.state = 'waiting'; return !this._timedOutWaiting(job); }
    if (conv.kind === 'cc') {
      const prompt = await this.promptForWin(conv.kind, job.sid);
      if (job._done || this._closed) return false;
      if (prompt) { job.state = 'waiting'; return !this._timedOutWaiting(job); }
    }
    job.state = 'running'; job.startedAt = Date.now(); this._takeWriteSlot(job);
    this._persistNow();
    this._runWin(job).catch(() => { if (!job._done && !this._closed) this._finish(job, 'error', 'remote_error'); });
    return false;
  }

  /** Read the structured interactive prompt (if any) from a live Windows window. */
  async promptForWin(kind, sid) {
    if (!this.remote?.getScreen) return null;
    let prompt = null;
    try {
      const raw = await this.remote.getScreen(kind, sid);
      if (raw && typeof raw.text === 'string') {
        const parsed = parseAskPrompt(raw.text);
        if (parsed) prompt = { ...parsed, source: 'windows', canAnswer: true };
      }
    } catch { prompt = null; }
    this._cachePrompt(`win:${kind}:${sid}`, prompt);
    return prompt;
  }

  async _runWin(job) {
    let base;
    try { base = await this.remote.getConversation(job.kind, job.sid, { force: true }); }
    catch (e) { if (!job._done && !this._closed) this._finish(job, 'error', this._mapRemoteError(e)); return; }
    if (job._done || this._closed) return;
    if (!base || base.stale || base.error === 'remote_unreachable' || base.error === 'remote_timeout') { this._finish(job, 'error', 'remote_unavailable'); return; }
    if (!base.live) { this._finish(job, 'error', 'window_closed'); return; }
    if (base.status === 'busy' || base.status === 'waiting') {
      // Became busy between polling and sending: put the job back to waiting without spawning anything.
      job.state = 'waiting'; job.startedAt = null; this._releaseWriteSlot(job); this._persistNow(); this._armWait(); return;
    }
    const before = { version: base.version, assist: countRole(base.messages, 'assistant') };
    try { job._injecting = true; await this.remote.sendInput(job.kind, job.sid, job.text); job._delivered = true; job._injecting = false; }
    catch (e) { job._injecting = false; if (!job._done) this._finish(job, 'error', this._mapRemoteError(e)); return; }
    job._injectedAt = Date.now();
    this._releaseWriteSlot(job);
    await this._awaitWinTurn(job, before);
  }

  async _awaitWinTurn(job, before) {
    let t0 = Date.now(); let sawBusy = false; let lastChange = 0;
    while (!job._done && !this._closed) {
      await sleep(this.winPollMs);
      if (job._done || this._closed) return;
      let c;
      try { c = await this.remote.getConversation(job.kind, job.sid, { force: true }); } catch { continue; }
      if (!c || c.stale) continue;
      const busy = c.live && (c.status === 'busy' || c.status === 'waiting'); if (busy) sawBusy = true;
      const changed = c.version !== before.version; if (changed) lastChange = Date.now();
      const replied = countRole(c.messages, 'assistant') > before.assist;
      if (!busy && c.live && job.kind === 'cc') {
        const prompt = await this.promptForWin(job.kind, job.sid);
        if (job._done || this._closed) return;
        if (prompt) { sawBusy = true; lastChange = Date.now(); t0 = Date.now(); continue; }
      }
      if (replied && (!c.live || !busy)) { this._finish(job, 'done'); return; }
      if (!c.live) { this._finish(job, replied ? 'done' : 'error', replied ? null : 'terminated'); return; }
      const now = Date.now();
      if (!this._promptOpen(job.key) && now - t0 > this.timeoutMs) { this._finish(job, 'error', 'timeout'); return; }
      if (!sawBusy && !changed && now - t0 > this.noChangeTimeoutMs) { this._finish(job, 'error', 'no_result'); return; }
      if (changed && !busy && !replied && lastChange && now - lastChange > 4000) { this._finish(job, 'error', 'no_result'); return; }
    }
  }

  _finish(job, state, error = null) {
    if (job._done) return;
    job._done = true;
    this._releaseWriteSlot(job); this._tracked.delete(job);
    job.state = state; job.error = error; job.endedAt = Date.now(); job._finishSeq = ++this._finishSeq;
    const parkedIds = this.held.get(job.key);
    if (parkedIds) { parkedIds.delete(job.id); if (!parkedIds.size) this.held.delete(job.key); }
    const q = this.queues.get(job.key);
    if (q) { const at = q.indexOf(job); if (at >= 0) q.splice(at, 1); if (!q.length) this.queues.delete(job.key); }
    this._persistNow(); // terminal states are dropped from disk before the next job can start
    this._prune(); this._pumpSoon();
  }

  shutdown() {
    this._closed = true;
    this._persistNow(); // keep undelivered work and parked ids for the next process
    clearTimeout(this._waitTimer); this._waitTimer = null;
    // Interactive windows and remote turns are not killed on restart; only our polling stops.
  }
}
