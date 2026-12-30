// Presentation layer: shapes the API payloads sent to the browser.
import os from 'node:os';

export const LIMITS = { output: 24000, text: 120000 };

function clipString(s, limit) {
  if (typeof s !== 'string' || s.length <= limit) return { value: s, truncated: false, fullLength: s?.length ?? 0 };
  let end = limit;
  const code = s.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--; // don't split a surrogate pair
  return { value: s.slice(0, end), truncated: true, fullLength: s.length };
}

/** Copy only browser-safe fields; clip very long tool outputs unless explicitly requested in full. */
export function projectMessages(messages, fullIndexes = new Set()) {
  const out = new Array(messages.length);
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    const c = { ...m, idx: i };
    if (m.role === 'tool') {
      if (!Array.isArray(c.images)) c.images = [];
      if (!Array.isArray(c.input) && c.input && typeof c.input === 'object') c.input = m.input; // shared read-only
      if (typeof c.output === 'string' && !fullIndexes.has(i)) {
        const r = clipString(c.output, LIMITS.output);
        c.output = r.value;
        if (r.truncated) { c.truncated = true; c.fullLength = r.fullLength; }
      }
    } else if (typeof c.content === 'string' && !fullIndexes.has(i)) {
      const r = clipString(c.content, LIMITS.text);
      c.content = r.value;
      if (r.truncated) { c.truncated = true; c.fullLength = r.fullLength; }
    }
    out[i] = c;
  }
  return out;
}

export function projectConversation(conv, { full = [], includeMessages = true } = {}) {
  const fullSet = new Set(full);
  const payload = {
    key: `${conv.source === 'mac' ? 'mac' : conv.source === 'web' ? 'web' : `win:${conv.kind}`}:${conv.id}`,
    id: conv.id, source: conv.source, kind: conv.kind, device: conv.device,
    title: conv.title, cwd: conv.cwd || '', model: conv.model || null, automated: !!conv.automated,
    updatedAt: conv.updatedAt || 0, createdAt: conv.createdAt || null,
    live: !!conv.live, status: conv.status || (conv.live ? 'idle' : 'closed'), waitingFor: conv.waitingFor || null, pid: conv.pid ?? null,
    stats: conv.stats || null, version: conv.version || null,
    stale: !!conv.stale, error: conv.error || null,
  };
  if (includeMessages) payload.messages = projectMessages(conv.messages || [], fullSet);
  return payload;
}

function displayHost() {
  try { return os.hostname().replace(/\.local$/i, ''); } catch { return 'Mac'; }
}

/** Unified catalogue across this Mac, the Windows bridge, and legacy web chats. */
export function buildOverview(local, remote, { now = Date.now(), localExtra = [] } = {}) {
  const localList = [...local.listMeta(), ...localExtra];
  const remoteList = remote.listMeta();
  const conversations = [...localList, ...remoteList].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  const countLive = (arr) => arr.filter(x => x.live).length;
  const countBusy = (arr) => arr.filter(x => x.live && x.status === 'busy').length;
  const countWaiting = (arr) => arr.filter(x => x.live && x.status === 'waiting').length;
  const cc = remoteList.filter(x => x.kind === 'cc');
  const ds = remoteList.filter(x => x.kind === 'ds');
  const web = remoteList.filter(x => x.kind === 'web');
  let winUser = '';
  for (const x of cc) { const m = /^[A-Za-z]:\\Users\\([^\\]+)/i.exec(x.cwd || ''); if (m) { winUser = m[1]; break; } }

  // Privacy: never include the cookie or origin credentials. Only health/error codes.
  const remoteUp = remote.loaded && !remote.error;
  const localClaude = localList.filter(x => x.kind !== 'ds');
  const localDeepSeek = localList.filter(x => x.kind === 'ds');
  const devices = [
    {
      id: 'mac', name: '这台 Mac', host: displayHost(), os: 'macOS', kinds: ['cc', 'ds'],
      total: localList.length, live: countLive(localList), busy: countBusy(localList), waiting: countWaiting(localList), online: true,
      claude: localClaude.length, deepseek: localDeepSeek.length,
      sync: { state: 'live', lastSuccess: now, latencyMs: null, error: null },
    },
    {
      id: 'win', name: 'Windows', host: winUser || '另一台设备', os: 'Windows', kinds: ['cc', 'ds'],
      total: cc.length + ds.length, claude: cc.length, deepseek: ds.length,
      live: countLive(cc) + countLive(ds), busy: countBusy(cc) + countBusy(ds), waiting: countWaiting(cc) + countWaiting(ds), online: remoteUp,
      sync: {
        state: remoteUp ? 'ok' : remote.loaded ? 'degraded' : 'offline',
        lastSuccess: remote.lastSuccess || null, latencyMs: remote.latencyMs, error: remote.error || null, cached: !remoteUp && remote.loaded,
      },
    },
    {
      id: 'web', name: '网页对话', host: '旧版网页聊天记录', os: 'Web', kinds: ['web'],
      total: web.length, live: 0, busy: 0, waiting: 0, online: remoteUp,
      sync: { state: remoteUp ? 'ok' : remote.loaded ? 'degraded' : 'offline', lastSuccess: remote.lastSuccess || null, error: remote.error || null },
    },
  ];
  return { generatedAt: now, devices, conversations };
}
