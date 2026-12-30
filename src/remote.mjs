// Read-only client for the existing Windows "Claude Web Harness".
// The browser never receives the Windows session cookie; this process holds it.
import { readableTitle, firstUserPrompt, isAutoTitle } from './titles.mjs';
const KINDS = new Set(['cc', 'ds', 'web']);
const DEFAULT_TTL = { live: 1800, closed: 5 * 60 * 1000, web: 5 * 60 * 1000, launch: 60 * 1000 };
const REMOTE_ID = /^[A-Za-z0-9._-]{1,128}$/;

function wallClockMs(s) {
  if (typeof s !== 'string') return null;
  // The Windows bridge reports local wall-clock strings without an offset.
  const n = Date.parse(s.includes('T') ? s : s.replace(' ', 'T'));
  return Number.isFinite(n) ? n : null;
}

function stringifyOutput(v) {
  if (typeof v === 'string') return v;
  if (v == null) return '';
  if (Array.isArray(v)) {
    if (v.every(x => typeof x === 'string')) return v.join('\n');
  }
  try { return JSON.stringify(v, null, 2); } catch { return String(v); }
}

export function normalizeRemoteDetail(kind, data, fallbackMeta = {}) {
  const raw = Array.isArray(data?.messages) ? data.messages : [];
  const messages = [];
  for (const m of raw) {
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'user' || m.role === 'assistant') {
      let content = m.content;
      if (typeof content !== 'string') content = stringifyOutput(content);
      // Some bridges emit empty assistant placeholders while a turn is being written.
      if (!content && m.role === 'assistant') continue;
      const model = typeof m.model === 'string' && m.model && m.model !== '<synthetic>' ? m.model.slice(0, 120) : null;
      const item = { role: m.role, content, ts: m.ts ?? null };
      if (model) item.model = model;
      messages.push(item);
    } else if (m.role === 'tool') {
      messages.push({
        role: 'tool',
        id: m.id || `remote-tool-${messages.length}`,
        name: m.name || 'tool',
        input: m.input ?? null,
        output: stringifyOutput(m.output),
        images: Array.isArray(m.images) ? m.images : [],
        isError: !!m.is_error,
        pending: !!m.awaiting_user,
        ts: m.ts ?? null,
      });
    }
  }
  const stats = { turns: 0, replies: 0, tools: 0, notices: 0 };
  for (const m of messages) {
    if (m.role === 'user') stats.turns++;
    else if (m.role === 'assistant') stats.replies++;
    else if (m.role === 'tool') stats.tools++;
  }
  const live = !!(data?.live ?? fallbackMeta.live);
  const status = data?.status || (live ? 'idle' : 'closed');
  const updatedAt = typeof data?.mtime === 'number' ? Math.round(data.mtime * 1000)
    : wallClockMs(data?.updated) ?? fallbackMeta.updatedAt ?? 0;
  const cwd = data?.cwd || fallbackMeta.cwd || '';
  // New native windows report codes such as "worker-8e" until a title exists; show the first prompt or folder + time instead.
  const title = readableTitle(data?.title || fallbackMeta.title || '', { cwd, startedAt: updatedAt || null, firstPrompt: firstUserPrompt(messages) });
  const version = String(data?.version || `${data?.updated || ''}:${messages.length}:${messages[messages.length - 1]?.content?.length || 0}`);
  let model = typeof data?.model === 'string' && data.model && data.model !== '<synthetic>' ? data.model.slice(0, 120) : null;
  if (!model) for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'assistant' && messages[i].model) { model = messages[i].model; break; }
  return {
    id: data?.session_id || fallbackMeta.id || data?.id || '',
    source: 'win',
    kind,
    device: 'win',
    title,
    cwd,
    updatedAt,
    createdAt: null,
    model,
    stats,
    live,
    status,
    waitingFor: typeof data?.waiting_for === 'string' ? data.waiting_for.slice(0, 80) : typeof data?.waitingFor === 'string' ? data.waitingFor.slice(0, 80) : null,
    pid: data?.pid ?? fallbackMeta.pid ?? null,
    linkedId: data?.linked_id || null,
    version,
    messages,
  };
}

export function normalizeWebDetail(data, fallbackMeta = {}) {
  const msgs = [];
  for (const m of Array.isArray(data?.messages) ? data.messages : []) {
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'user' || m.role === 'assistant') {
      const content = typeof m.content === 'string' ? m.content : stringifyOutput(m.content);
      if (content || m.role === 'user') msgs.push({ role: m.role, content, ts: m.ts ?? null });
    }
  }
  const stats = { turns: 0, replies: 0, tools: 0, notices: 0 };
  for (const m of msgs) { if (m.role === 'user') stats.turns++; else if (m.role === 'assistant') stats.replies++; }
  const updatedAt = wallClockMs(data?.updated) ?? fallbackMeta.updatedAt ?? 0;
  const version = `${data?.updated || ''}:${msgs.length}:${msgs.at(-1)?.content?.length || 0}`;
  return {
    id: data?.id || fallbackMeta.id || '',
    source: 'web', kind: 'web', device: 'web',
    title: data?.title || fallbackMeta.title || '未命名会话',
    cwd: '', updatedAt, createdAt: null, model: null, stats,
    live: false, status: 'closed', pid: null, linkedId: data?.cc_session_id || null, version, messages: msgs,
  };
}

export class RemoteWindows {
  constructor({ baseUrl, cookie, fetchImpl = globalThis.fetch, timeoutMs = 22000, ttl = DEFAULT_TTL }) {
    if (!baseUrl) throw new Error('RemoteWindows requires baseUrl');
    this.baseUrl = String(baseUrl).replace(/\/+$/, '');
    this.cookie = cookie || '';
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.ttl = { ...DEFAULT_TTL, ...ttl };
    this.lists = { cc: [], ds: [], web: [] };
    this.details = new Map();
    this.loaded = false;
    this.lastAttempt = 0;
    this.lastSuccess = 0;
    this.latencyMs = null;
    this.error = null;
    this._refreshing = null;
    this._detailInFlight = new Map();
    this._warmTried = new Map();
    this._warming = null;
    this.launch = { loaded: false, error: null, workspaces: [], kinds: [], lastAttempt: 0, lastSuccess: 0 };
  }

  async _json(path, timeoutMs = this.timeoutMs) {
    if (!this.cookie) { const e = new Error('remote_not_configured'); e.code = e.message; throw e; }
    let res;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        headers: { Cookie: this.cookie, Accept: 'application/json', 'User-Agent': 'claude-desk/1.0' },
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const err = new Error(e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'remote_timeout' : 'remote_unreachable');
      err.code = err.message;
      throw err;
    }
    if (res.status === 401 || res.status === 403) { const e = new Error('remote_auth_expired'); e.code = e.message; throw e; }
    // Manual redirects are not followed: an auth redirect must never be parsed as data.
    if (res.status >= 300 && res.status < 400) { const e = new Error('remote_auth_expired'); e.code = e.message; throw e; }
    if (!res.ok) { const e = new Error(`remote_http_${res.status}`); e.code = e.message; throw e; }
    try { return await res.json(); } catch { const e = new Error('remote_bad_json'); e.code = e.message; throw e; }
  }

  /** Send text to a live local terminal window through the old Windows bridge. */
  async sendInput(kind, sid, text) {
    if (kind !== 'cc' && kind !== 'ds') { const e = new Error('bad_kind'); e.code = e.message; throw e; }
    if (!this.cookie) { const e = new Error('remote_not_configured'); e.code = e.message; throw e; }
    let res;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/api/${kind}/sessions/${encodeURIComponent(sid)}/input`, {
        method: 'POST',
        headers: { Cookie: this.cookie, 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'claude-desk/1.0' },
        body: JSON.stringify({ text: String(text) }), redirect: 'manual', signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      const err = new Error(e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'remote_timeout' : 'remote_unreachable');
      err.code = err.message; throw err;
    }
    if (res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400)) { const e = new Error('remote_auth_expired'); e.code = e.message; throw e; }
    if (res.status === 404) { const e = new Error('window_closed'); e.code = e.message; throw e; }
    if (res.status === 409) { const e = new Error('window_busy'); e.code = e.message; throw e; }
    if (!res.ok) { const e = new Error('remote_error'); e.code = e.message; e.httpStatus = res.status; throw e; }
    let data = null; try { data = await res.json(); } catch { /* an empty 2xx is accepted by some bridge versions */ }
    if (data && data.ok === false) { const e = new Error('remote_send_rejected'); e.code = e.message; throw e; }
    return { ok: true };
  }

  /** Read the visible terminal screen of a live Windows Claude Code window (read-only). */
  async getScreen(kind, sid) {
    if (kind !== 'cc') return null;
    if (!this.cookie) { const e = new Error('remote_not_configured'); e.code = e.message; throw e; }
    let res;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/api/cc/sessions/${encodeURIComponent(sid)}/screen`, {
        headers: { Cookie: this.cookie, Accept: 'application/json', 'User-Agent': 'claude-desk/1.0' },
        redirect: 'manual', signal: AbortSignal.timeout(Math.min(this.timeoutMs, 8000)),
      });
    } catch (e) {
      const err = new Error(e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'remote_timeout' : 'remote_unreachable');
      err.code = err.message; throw err;
    }
    if (res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400)) { const e = new Error('remote_auth_expired'); e.code = e.message; throw e; }
    if (res.status === 404 || res.status === 405 || res.status === 501) return null;
    if (!res.ok) { const e = new Error('remote_error'); e.code = e.message; throw e; }
    let data; try { data = await res.json(); } catch { const e = new Error('remote_error'); e.code = e.message; throw e; }
    if (!data || data.ok !== true || typeof data.text !== 'string') return null;
    return { text: data.text.slice(0, 64000) };
  }

  /** Send a short whitelisted navigation sequence to a live Windows Claude Code window. */
  async sendKeys(kind, sid, keys) {
    if (kind !== 'cc' && kind !== 'ds') { const e = new Error('bad_kind'); e.code = e.message; throw e; }
    const allowed = new Set(['up', 'down', 'left', 'right', 'space', 'enter', 'escape', 'tab', 'backspace']);
    const clean = Array.isArray(keys) ? keys.map(k => String(k).toLowerCase()) : [];
    if (!clean.length || clean.length > 32 || clean.some(k => !allowed.has(k))) { const e = new Error('bad_keys'); e.code = e.message; throw e; }
    if (!this.cookie) { const e = new Error('remote_not_configured'); e.code = e.message; throw e; }
    let res;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/api/${kind}/sessions/${encodeURIComponent(sid)}/keys`, {
        method: 'POST',
        headers: { Cookie: this.cookie, 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'claude-desk/1.0' },
        body: JSON.stringify({ keys: clean }), redirect: 'manual', signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      const err = new Error(e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'remote_timeout' : 'remote_unreachable');
      err.code = err.message; throw err;
    }
    if (res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400)) { const e = new Error('remote_auth_expired'); e.code = e.message; throw e; }
    if (res.status === 404) { const e = new Error('window_closed'); e.code = e.message; throw e; }
    if (res.status === 400) { const e = new Error('bad_keys'); e.code = e.message; throw e; }
    if (!res.ok) { const e = new Error('remote_error'); e.code = e.message; throw e; }
    let data = null; try { data = await res.json(); } catch { /* empty 2xx */ }
    if (data && data.ok === false) { const e = new Error('remote_error'); e.code = e.message; throw e; }
    return { ok: true };
  }

  /** Workspaces and native-window kinds advertised by the Windows companion bridge. */
  async launchInfo({ force = false } = {}) {
    const now = Date.now();
    if (!force && this.launch.lastAttempt && now - this.launch.lastAttempt < this.ttl.launch) return { ...this.launch };
    this.launch.lastAttempt = now;
    try {
      const data = await this._json('/api/launch/workspaces', Math.min(this.timeoutMs, 10000));
      const workspaces = [], seen = new Set();
      for (const item of Array.isArray(data?.workspaces) ? data.workspaces : []) {
        const raw = typeof item?.path === 'string' ? item.path.trim() : '';
        if (!raw || raw.length > 4096 || /[\u0000-\u001f\u007f]/.test(raw) || !/^(?:[A-Za-z]:[\\/]|\\\\)/.test(raw)) continue;
        // Keep drive roots such as C:\ intact; drop cosmetic trailing separators elsewhere.
        const p = raw.length > 3 ? raw.replace(/[\\/]+$/, '') : raw;
        const id = p.toLowerCase();
        if (seen.has(id)) continue;
        seen.add(id);
        const name = typeof item?.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 120) : p;
        workspaces.push({ path: p, name });
      }
      const kinds = [...new Set((Array.isArray(data?.kinds) ? data.kinds : []).filter(k => k === 'cc' || k === 'ds'))];
      this.launch = { loaded: true, error: null, workspaces, kinds, lastAttempt: now, lastSuccess: now };
    } catch (e) {
      this.launch = { ...this.launch, error: e.code || e.message || 'remote_error' };
    }
    return { ...this.launch };
  }

  canLaunchIn(kind, cwd) {
    if (!this.launch.loaded || !this.launch.kinds.includes(kind) || typeof cwd !== 'string') return false;
    const want = cwd.replace(/[\\/]+$/, '').toLowerCase();
    return this.launch.workspaces.some(w => w.path.replace(/[\\/]+$/, '').toLowerCase() === want);
  }

  /** Ask the Windows bridge to open a real native terminal window. Returns only a sanitized descriptor. */
  async createWindow(kind, cwd) {
    if (kind !== 'cc' && kind !== 'ds') { const e = new Error('bad_kind'); e.code = e.message; throw e; }
    if (!this.cookie) { const e = new Error('remote_not_configured'); e.code = e.message; throw e; }
    if (!this.canLaunchIn(kind, cwd)) { const e = new Error('cwd_invalid'); e.code = e.message; throw e; }
    let res;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/api/${kind}/sessions/new`, {
        method: 'POST',
        headers: { Cookie: this.cookie, 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'claude-desk/1.0' },
        body: JSON.stringify({ cwd }), redirect: 'manual', signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      const err = new Error(e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'remote_timeout' : 'remote_unreachable');
      err.code = err.message; throw err;
    }
    if (res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400)) { const e = new Error('remote_auth_expired'); e.code = e.message; throw e; }
    if (res.status === 400 || res.status === 404) { const e = new Error('cwd_invalid'); e.code = e.message; throw e; }
    if (!res.ok) { const e = new Error('launch_failed'); e.code = e.message; throw e; }
    let data; try { data = await res.json(); } catch { const e = new Error('launch_failed'); e.code = e.message; throw e; }
    if (!data || data.ok !== true || data.kind !== kind || typeof data.session_id !== 'string' || !REMOTE_ID.test(data.session_id)) {
      const e = new Error('launch_failed'); e.code = e.message; throw e;
    }
    return {
      ok: true, id: data.session_id, kind,
      pid: Number.isInteger(data.pid) && data.pid > 0 ? data.pid : null,
      cwd: typeof data.cwd === 'string' && data.cwd ? data.cwd : cwd,
      title: typeof data.title === 'string' ? data.title.slice(0, 200) : '',
    };
  }

  async refreshLists() {
    if (this._refreshing) return this._refreshing;
    this._refreshing = (async () => {
      const started = Date.now();
      this.lastAttempt = started;
      const [cc, ds, web] = await Promise.allSettled([
        this._json('/api/cc/sessions'), this._json('/api/ds/sessions'), this._json('/api/sessions'),
      ]);
      const anyOk = [cc, ds, web].some(r => r.status === 'fulfilled');
      if (cc.status === 'fulfilled' && Array.isArray(cc.value)) this.lists.cc = cc.value;
      if (ds.status === 'fulfilled' && Array.isArray(ds.value)) this.lists.ds = ds.value;
      if (web.status === 'fulfilled' && Array.isArray(web.value)) this.lists.web = web.value;
      if (anyOk) {
        this.loaded = true;
        this.lastSuccess = Date.now();
        this.latencyMs = Date.now() - started;
        const failed = [cc, ds, web].filter(r => r.status === 'rejected');
        this.error = failed.length ? (failed[0].reason?.code || 'remote_partial') : null;
      } else {
        this.error = cc.reason?.code || cc.reason?.message || 'remote_unreachable';
      }
      this._refreshing = null;
      return this.loaded;
    })();
    return this._refreshing;
  }

  /** Snapshot lists for persistence / fallback when the Windows tunnel is resting. */
  exportLists() { return { savedAt: Date.now(), cc: this.lists.cc, ds: this.lists.ds, web: this.lists.web }; }
  /** Best-effort: learn the real model behind each live native window so the overview can show it.
   *  The bridge list has no model column, only the detail endpoint does. Missing models are retried
   *  at most once per interval and never block a request. */
  warmLiveModels({ maxAgeMs = 30000, concurrency = 3 } = {}) {
    if (this._warming) return this._warming;
    const now = Date.now();
    const todo = [];
    for (const kind of ['cc', 'ds']) {
      for (const item of this.lists[kind] || []) {
        if (!item?.live || !item?.session_id) continue;
        const key = `win:${kind}:${item.session_id}`;
        if (this.details.get(key)?.conv?.model) continue;
        if (now - (this._warmTried.get(key) || 0) < maxAgeMs) continue;
        this._warmTried.set(key, now);
        todo.push([kind, item.session_id]);
      }
    }
    if (!todo.length) return Promise.resolve();
    this._warming = (async () => {
      let next = 0;
      const worker = async () => {
        while (next < todo.length) {
          const [kind, sid] = todo[next++];
          try { await this.getConversation(kind, sid, { force: true }); } catch { /* listed later as unknown */ }
        }
      };
      try { await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, worker)); }
      finally { this._warming = null; }
    })();
    return this._warming;
  }
  importLists(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return;
    for (const k of ['cc', 'ds', 'web']) if (Array.isArray(snapshot[k])) this.lists[k] = snapshot[k];
    if (snapshot.savedAt) { this.lastSuccess = snapshot.savedAt; this.loaded = true; }
  }

  listMeta() {
    const out = [];
    const statsFor = (key) => this.details.get(key)?.conv?.stats || null;
    for (const kind of ['cc', 'ds']) {
      for (const item of this.lists[kind]) {
        if (!item?.session_id) continue;
        const key = `win:${kind}:${item.session_id}`;
        const mtimeMs = typeof item.mtime === 'number' && Number.isFinite(item.mtime) ? Math.round(item.mtime * 1000) : wallClockMs(item.updated) || 0;
        const cwd = item.cwd || '';
        const detail = this.details.get(key)?.conv || null;
        // The list only carries the CLI title (often "worker-8e"); when a cached detail exists, borrow the first prompt from it.
        const title = readableTitle(item.title || detail?.title || '', {
          cwd, startedAt: mtimeMs || null,
          firstPrompt: detail && isAutoTitle(item.title || '') ? firstUserPrompt(detail.messages) : null,
        });
        out.push({
          key, id: item.session_id, source: 'win', kind, device: 'win',
          title, cwd, project: item.project || '',
          updatedAt: mtimeMs, createdAt: null, sizeBytes: typeof item.size === 'number' ? item.size : null,
          model: this.details.get(key)?.conv?.model || (typeof item.model === 'string' && item.model !== '<synthetic>' ? item.model.slice(0, 120) : null), automated: false, live: !!item.live, status: item.status || (item.live ? 'idle' : 'closed'),
          pid: item.pid ?? null, stats: statsFor(key), version: null,
        });
      }
    }
    for (const item of this.lists.web) {
      if (!item?.id) continue;
      out.push({
        key: `web:${item.id}`, id: item.id, source: 'web', kind: 'web', device: 'web',
        title: item.title || '未命名会话', cwd: '', project: '', updatedAt: wallClockMs(item.updated) || 0,
        createdAt: null, sizeBytes: null, model: null, automated: false, live: false, status: 'closed', pid: null, stats: statsFor(`web:${item.id}`), version: null,
      });
    }
    return out;
  }

  async getConversation(kind, sid, { force = false } = {}) {
    if (!KINDS.has(kind)) { const e = new Error('bad_kind'); e.code = e.message; throw e; }
    const key = kind === 'web' ? `web:${sid}` : `win:${kind}:${sid}`;
    const now = Date.now();
    const cached = this.details.get(key);
    const ttl = kind === 'web' ? this.ttl.web : cached?.conv.live ? this.ttl.live : this.ttl.closed;
    if (!force && cached && now - cached.fetchedAt < ttl) return { ...cached.conv, stale: false, fromCache: true };
    if (this._detailInFlight.has(key)) return this._detailInFlight.get(key);
    const p = (async () => {
      try {
        const data = await this._json(kind === 'web' ? `/api/sessions/${encodeURIComponent(sid)}` : `/api/${kind}/sessions/${encodeURIComponent(sid)}`);
        const fb = cached?.conv || this.listMeta().find(x => x.key === key) || { id: sid };
        let conv;
        if (kind === 'web') conv = normalizeWebDetail(data, fb);
        else {
          conv = normalizeRemoteDetail(kind, data, fb);
          // The detail endpoint is authoritative for live state; refresh list item too.
          const list = this.lists[kind];
          const at = list.findIndex(x => x.session_id === sid);
          if (at >= 0) {
            const merged = { ...list[at], title: conv.title, live: conv.live, status: conv.status, pid: conv.pid, updated: data?.updated || list[at].updated };
            if (typeof data?.mtime === 'number') merged.mtime = data.mtime;
            list[at] = merged;
          }
        }
        conv.fetchedAt = Date.now();
        this.details.set(key, { conv, fetchedAt: Date.now() });
        return { ...conv, stale: false, fromCache: false };
      } catch (e) {
        const code = e.code || e.message || 'remote_unreachable';
        this.error = code; // let the overview reflect the most recent failed contact
        if (cached) return { ...cached.conv, stale: true, fromCache: true, error: code };
        throw e;
      } finally { this._detailInFlight.delete(key); }
    })();
    this._detailInFlight.set(key, p);
    return p;
  }
}
