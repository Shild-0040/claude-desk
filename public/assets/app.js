/* global marked, DOMPurify, hljs */
(function () {
  'use strict';

  // Pure helpers (persistence, recall targeting, attention transitions) live in desk-logic.js so they can be unit-tested.
  const L = window.CadDeskLogic;
  const VC = window.CadVoiceLogic;

  // ───────────────────────────── helpers ─────────────────────────────
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
  const enc = encodeURIComponent;
  const pad2 = (n) => String(n).padStart(2, '0');
  const fmtNum = (n) => Number(n || 0).toLocaleString('zh-CN');

  const STROKE = (inner) => `<svg viewBox="0 0 24 24" aria-hidden="true">${inner}</svg>`;
  const IC = {
    check: STROKE('<path d="m5 12.5 4.3 4.3L19 6.9"/>'),
    x: STROKE('<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>'),
    chevron: STROKE('<path d="m6 9 6 6 6-6"/>'),
    right: STROKE('<path d="m9 6 6 6-6 6"/>'),
    clock: STROKE('<circle cx="12" cy="12" r="8.3"/><path d="M12 7.4v5l3.2 1.9"/>'),
    spark: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M12 2.6c.55 5.1 3.15 7.9 8.2 9.4-5.05 1.5-7.65 4.3-8.2 9.4-.55-5.1-3.15-7.9-8.2-9.4 5.05-1.5 7.65-4.3 8.2-9.4Z"/></svg>',
    chat: STROKE('<path d="M20 11.6a7.7 7.7 0 0 1-8 7.6 8.5 8.5 0 0 1-3.3-.7L4 20l1.3-4A7.4 7.4 0 0 1 4 11.6 7.7 7.7 0 0 1 12 4a7.7 7.7 0 0 1 8 7.6Z"/>'),
    folder: STROKE('<path d="M3.8 7.2A2.2 2.2 0 0 1 6 5h3l2 2.3h7A2.2 2.2 0 0 1 20.2 9.5v7.3A2.2 2.2 0 0 1 18 19H6a2.2 2.2 0 0 1-2.2-2.2V7.2Z"/>'),
    copy: STROKE('<rect x="8.5" y="8.5" width="11" height="11" rx="2.2"/><path d="M15.5 8.5v-2a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/>'),
    image: STROKE('<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><circle cx="8.6" cy="9.4" r="1.6"/><path d="m4.2 16.8 4.6-4.3 3.5 3.2 2.8-2.4 4.7 4.2"/>'),
    archive: STROKE('<path d="M4 8.2h16v9.6a1.7 1.7 0 0 1-1.7 1.7H5.7A1.7 1.7 0 0 1 4 17.8V8.2Z"/><path d="M3.2 4.8h17.6v3.4H3.2zM9.5 12h5"/>'),
    bell: STROKE('<path d="M6.3 16.5V11a5.7 5.7 0 0 1 11.4 0v5.5l1.5 2H4.8l1.5-2ZM10 19.8a2.2 2.2 0 0 0 4 0"/>'),
    command: STROKE('<rect x="4" y="4" width="16" height="16" rx="3.5"/><path d="m8.5 9 3 3-3 3M12.6 15h3"/>'),
    expand: STROKE('<path d="M8 3.8H4.8a1 1 0 0 0-1 1V8M16 3.8h3.2a1 1 0 0 1 1 1V8M8 20.2H4.8a1 1 0 0 1-1-1V16M16 20.2h3.2a1 1 0 0 0 1-1V16"/>'),
    collapse: STROKE('<path d="M4.2 8.6h4.4V4.2M19.8 8.6h-4.4V4.2M4.2 15.4h4.4v4.4M19.8 15.4h-4.4v4.4"/>'),
    info: STROKE('<circle cx="12" cy="12" r="8.4"/><path d="M12 11v5.2"/><circle cx="12" cy="7.9" r=".9" fill="currentColor" stroke="none"/>'),
    terminal: STROKE('<path d="m5 7.5 4.2 4.2L5 15.9M11.8 16.4H19"/>'),
    file: STROKE('<path d="M13.5 3.8H7a2 2 0 0 0-2 2v12.4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9.3l-5.5-5.5Z"/><path d="M13.5 3.8v5.5H19M8.8 12.8h6.4M8.8 16h4.4"/>'),
    pencil: STROKE('<path d="m14.8 5.2 4 4M4.5 19.5l1-4.6L16.2 4.2a1.6 1.6 0 0 1 2.3 0l1.3 1.3a1.6 1.6 0 0 1 0 2.3L9.1 18.5l-4.6 1Z"/>'),
    power: STROKE('<path d="M12 3.4v8.4"/><path d="M7.1 6.1a7.3 7.3 0 1 0 9.8 0"/>'),
    more: STROKE('<circle cx="5.2" cy="12" r="1.65" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.65" fill="currentColor" stroke="none"/><circle cx="18.8" cy="12" r="1.65" fill="currentColor" stroke="none"/>'),
    fileplus: STROKE('<path d="M13.5 3.8H7a2 2 0 0 0-2 2v12.4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9.3l-5.5-5.5Z"/><path d="M13.5 3.8v5.5H19M12 11.8v6M9 14.8h6"/>'),
    search: STROKE('<circle cx="10.8" cy="10.8" r="6.4"/><path d="m15.6 15.6 4.3 4.3"/>'),
    globe: STROKE('<circle cx="12" cy="12" r="8.4"/><path d="M3.8 12h16.4M12 3.6c2.2 2.3 3.4 5.1 3.4 8.4S14.2 18.1 12 20.4c-2.2-2.3-3.4-5.1-3.4-8.4S9.8 5.9 12 3.6Z"/>'),
    plug: STROKE('<path d="M9 3.8v4M15 3.8v4M6.5 7.8h11v3.1a5.5 5.5 0 0 1-11 0V7.8ZM12 16.5v3.7"/>'),
    help: STROKE('<circle cx="12" cy="12" r="8.4"/><path d="M9.6 9.3a2.5 2.5 0 1 1 3.7 2.2c-.9.5-1.3 1-1.3 2"/><circle cx="12" cy="16.5" r=".9" fill="currentColor" stroke="none"/>'),
    stop: STROKE('<rect x="6" y="6" width="12" height="12" rx="2.2"/>'),
    layers: STROKE('<path d="m12 3.8 8.5 4.4L12 12.6 3.5 8.2 12 3.8ZM4.2 12l7.8 4.1 7.8-4.1M4.2 15.8 12 19.9l7.8-4.1"/>'),
    tools: STROKE('<path d="M14.2 6.1a4.3 4.3 0 0 0 5.4 5.4l-8 8a2.1 2.1 0 0 1-3-3l8-8a4.3 4.3 0 0 0-2.4-2.4Z"/>'),
    list: STROKE('<path d="M9 6.5h11M9 12h11M9 17.5h11M4.5 6.5h.2M4.5 12h.2M4.5 17.5h.2"/>'),
    lightning: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M13.2 2.5 4.6 13.2h6l-.8 8.3 9.6-11.3h-6.2l.9-7.7Z"/></svg>',
  };
  const DEV_SVG = {
    mac: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="11" rx="2"/><path d="M2 19h20"/></svg>',
    win: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4.5 11 3v8.2H3zM13 2.7 21 1.5v9.7h-8zM3 13.2h8V21l-8-1.2zM13 13.2h8v9.3l-8-1.2z"/></svg>',
    web: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.6"/><path d="M3.6 12h16.8M12 3.4c2.3 2.4 3.5 5.3 3.5 8.6s-1.2 6.2-3.5 8.6c-2.3-2.4-3.5-5.3-3.5-8.6S9.7 5.8 12 3.4Z"/></svg>',
    ds: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3.6 8 4.2-8 4.2-8-4.2 8-4.2ZM4.2 11.8l7.8 4.1 7.8-4.1M4.2 15.8l7.8 4.1 7.8-4.1" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  };
  const ASSISTANT_MARK = '<svg viewBox="0 0 40 40" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M20 6.5v8M20 25.5v8M6.5 20h8M25.5 20h8"/><path d="m10.45 10.45 5.65 5.65M23.9 23.9l5.65 5.65M29.55 10.45 23.9 16.1M16.1 23.9l-5.65 5.65"/></g><circle cx="20" cy="20" r="4.4" fill="currentColor"/></svg>';

  const state = {
    overview: null, ready: false, source: 'all', query: '',
    selectedKey: null, conv: null, version: null, loading: false, pendingConv: null,
    fullIndexes: new Set(), expanded: new Map(), openNotices: new Map(),
    expandedAll: new Map(), requestSeq: 0, overviewBusy: false, overviewPromise: null, manualRefresh: false,
    overviewRetryTimer: null, overviewFailures: 0, entered: false,
    lightboxReturn: null, initialFailed: false, retryConvKey: null,
    drafts: new Map(), submitted: new Map(), notices: new Map(), outbox: null, sendingKey: null, accepted: new Map(), controls: new Map(), restorable: new Map(),
    prompt: null, promptKey: null, promptBusy: false, promptNotice: null, promptFetching: false, promptCancelAt: 0,
    queueOpen: new Map(),
    newWindowBusy: false, newWindowReturn: null, newWindowMachine: null, newWindowKind: 'cc',
    // Owner-chosen display titles: saved names keep an epoch so that responses to requests sent before a rename cannot revert it.
    titleLocal: new Map(), titleEpoch: 0,
    renameKey: null, renameBusy: false, renameReturn: null,
    menuKey: null, menuReturn: null,
    closeKey: null, closeBusy: false, closeForce: false, closeReturn: null,
    // P0: durable notes, attention badge and browser notifications.
    draftAt: new Map(), draftStatus: new Map(), draftTimer: null,
    baseTitle: document.title,
    docTitle: null,
    attention: { prev: new Map(), needs: [], missed: [], registration: null, permission: 'unsupported' },
  };
  const el = {};
  const poll = { timer: null, finalTimer: null, promptTimer: null };
  const OUTBOX_ACTIVE = new Set(['queued', 'waiting', 'running']);

  // ───────────────────────────── durable notes (drafts / originals) ─────────────────────────────
  // Only this browser's localStorage is used; nothing here is sent to the server.
  function draftStorage() { try { return window.localStorage; } catch (_) { return null; } }
  function loadPersistedNotes() {
    if (!L) return;
    const storage = draftStorage();
    const loaded = L.loadDrafts(storage);
    state.drafts = loaded.drafts; state.draftAt = loaded.at;
    for (const key of state.drafts.keys()) state.draftStatus.set(key, 'saved');
    state.restorable = L.loadRestorable(storage);
    state.submitted = L.loadSubmitted(storage);
  }
  function updateDraftIndicator() {
    const node = el.draftSaved; if (!node) return;
    const key = state.selectedKey;
    const has = !!(key && (state.drafts.get(key) || '').length);
    if (!has) { node.hidden = true; node.textContent = ''; node.removeAttribute('title'); node.dataset.state = ''; return; }
    const st = state.draftStatus.get(key) || 'pending';
    node.hidden = false; node.dataset.state = st;
    node.textContent = st === 'saved' ? '草稿已保存' : st === 'local' ? '草稿仅在本页' : '正在保存…';
    node.title = st === 'saved' ? '草稿在这台设备的浏览器里：刷新、切走会话或重启后端都不会丢。' : st === 'local' ? '浏览器的本地存储不可用或已满，这份草稿只保留在当前页面，请不要刷新。' : '正在写入本机草稿…';
  }
  function flushDraftsNow() {
    clearTimeout(state.draftTimer); state.draftTimer = null;
    if (!L) return false;
    const ok = L.saveDrafts(draftStorage(), state.drafts, state.draftAt, Date.now());
    for (const key of state.drafts.keys()) state.draftStatus.set(key, ok ? 'saved' : 'local');
    updateDraftIndicator();
    return ok;
  }
  function scheduleDraftSave() {
    if (state.draftTimer) return;
    state.draftTimer = setTimeout(() => { state.draftTimer = null; flushDraftsNow(); }, 250);
  }
  // The single place that changes a conversation's draft; every path persists it.
  function rememberDraft(key, text) {
    if (typeof text === 'string' && text.length) { state.drafts.set(key, text); state.draftAt.set(key, Date.now()); state.draftStatus.set(key, 'pending'); }
    else { state.drafts.delete(key); state.draftAt.delete(key); state.draftStatus.delete(key); }
    scheduleDraftSave();
  }
  function saveRestorableNow() { if (L) L.saveRestorable(draftStorage(), state.restorable, Date.now()); }
  function saveSubmittedNow() { if (L) L.saveSubmitted(draftStorage(), state.submitted, Date.now()); }

  // ───────────────────────────── formatting ─────────────────────────────
  function formatHM(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (!Number.isFinite(d.getTime())) return '';
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  function formatAbsolute(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (!Number.isFinite(d.getTime())) return '';
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${formatHM(ts)}`;
  }
  function relativeTime(ts) {
    if (!ts) return '时间未知';
    const diff = Date.now() - ts;
    if (diff < 0) return formatAbsolute(ts);
    if (diff < 60000) return '刚刚';
    if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
    if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`;
    if (diff < 172800000) return '昨天';
    if (diff < 2592000000) return `${Math.floor(diff / 86400000)} 天前`;
    const d = new Date(ts);
    return `${d.getMonth() + 1}月${d.getDate()}日`;
  }
  function dayNumber(ts) {
    const d = new Date(ts ?? Date.now());
    return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);
  }
  function rowTime(ts) {
    if (!ts) return '';
    const diff = dayNumber(Date.now()) - dayNumber(ts);
    if (diff <= 0) return formatHM(ts);
    if (diff === 1) return '昨天';
    const d = new Date(ts);
    const sameYear = d.getFullYear() === new Date().getFullYear();
    return sameYear ? `${d.getMonth() + 1}/${d.getDate()}` : `${String(d.getFullYear()).slice(2)}/${d.getMonth() + 1}/${d.getDate()}`;
  }
  function prettyPath(p) {
    if (!p) return '';
    if (p.startsWith('/Users/')) return p.replace(/^\/Users\/[^/]+/, '~');
    return p;
  }
  function projectShort(c) {
    const cwd = c.cwd || '';
    if (!cwd) return c.source === 'web' ? '旧网页存档' : '—';
    if (c.source === 'mac') {
      let p = cwd.replace(/^\/Users\/[^/]+/, '~').replace(/^\/private\/tmp/, '/tmp');
      if (p === '~' || p === '/') return p;
      if (p.startsWith('~/')) return '~/' + p.split('/').filter(Boolean).slice(-2).join('/').replace(/^~\/?/, '');
      return p.split('/').filter(Boolean).slice(-2).join('/') || p;
    }
    if (c.source === 'win') {
      const norm = cwd.replace(/\//g, '\\');
      const m = /^[A-Za-z]:\\Users\\[^\\]+/i.exec(norm);
      if (m) {
        const rest = norm.slice(m[0].length).replace(/^\\+/, '');
        return rest ? rest.split('\\').filter(Boolean).slice(-2).join('\\') : '~';
      }
      return norm.split('\\').filter(Boolean).slice(-2).join('\\') || norm;
    }
    return '旧网页';
  }
  function prettyModel(id) {
    const raw = String(id || '').trim();
    if (!raw) return '';
    const m = /^claude-([a-z]+)-(\d+)-(\d+)(?:$|[-@])/i.exec(raw);
    if (m) return `${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()} ${m[2]}.${m[3]}`;
    if (/^claude-([a-z]+)-(\d+)(?:$|[-@])/i.test(raw)) { const x = /^claude-([a-z]+)-(\d+)/i.exec(raw); return `${x[1][0].toUpperCase()}${x[1].slice(1).toLowerCase()} ${x[2]}`; }
    if (/^deepseek-v4[.-]1-flash-261214$/i.test(raw)) return 'DeepSeek V4.1 Flash · 1214';
    return raw;
  }
  function statusKey(conv) {
    if (!conv || !conv.live) return 'closed';
    if (conv.prompt && conv.prompt.kind === 'ask') return 'waiting';
    return conv.status === 'busy' ? 'busy' : conv.status === 'waiting' ? 'waiting' : 'idle';
  }
  function statusText(conv) {
    const s = statusKey(conv);
    return s === 'busy' ? '正在执行任务' : s === 'waiting' ? '等待你选择' : s === 'idle' ? '在线 · 空闲' : '已关闭';
  }
  function statusShort(conv) {
    const s = statusKey(conv);
    return s === 'busy' ? '执行中' : s === 'waiting' ? '等待选择' : s === 'idle' ? '空闲' : '';
  }
  function sourceInfo(c) {
    if (c.source === 'mac' && c.kind === 'ds') return { device: '这台 Mac', short: 'Mac', cls: 'mac', kind: 'DeepSeek Harness', accent: 'mac', overline: 'MAC · DEEPSEEK HARNESS' };
    if (c.source === 'mac') return { device: '这台 Mac', short: 'Mac', cls: 'mac', kind: 'Claude Code', accent: 'mac', overline: 'MAC · CLAUDE CODE' };
    if (c.source === 'win' && c.kind === 'ds') return { device: 'Windows', short: 'Win', cls: 'win', kind: 'DeepSeek CLI', accent: 'win', overline: 'WINDOWS · DEEPSEEK CLI' };
    if (c.source === 'win') return { device: 'Windows', short: 'Win', cls: 'win', kind: 'Claude Code', accent: 'win', overline: 'WINDOWS · CLAUDE CODE' };
    return { device: '网页对话', short: 'Web', cls: 'web', kind: '网页对话', accent: 'web', overline: 'WEB · 旧版网页对话' };
  }
  function deviceTag(c) {
    const s = sourceInfo(c);
    return `<span class="device-tag ${s.cls}">${DEV_SVG[s.cls]}${s.short}</span>`;
  }
  function timeAgo(ts) { return relativeTime(ts); }

  // ───────────────────────────── markdown ─────────────────────────────
  const HAS_MARKED = typeof window.marked !== 'undefined' && window.marked && typeof window.marked.parse === 'function';
  const HAS_PURIFY = typeof window.DOMPurify !== 'undefined' && window.DOMPurify && typeof window.DOMPurify.sanitize === 'function';
  const HAS_HLJS = typeof window.hljs !== 'undefined' && window.hljs && typeof window.hljs.highlight === 'function';
  if (HAS_MARKED) {
    try { window.marked.setOptions({ gfm: true, breaks: true }); } catch (_) {}
  }
  if (HAS_PURIFY) {
    window.DOMPurify.addHook('afterSanitizeAttributes', (node) => {
      if (node.tagName === 'A') {
        const href = node.getAttribute('href') || '';
        if (/^(https?:|mailto:)/i.test(href)) {
          node.setAttribute('target', '_blank');
          node.setAttribute('rel', 'noopener noreferrer nofollow');
        }
      }
    });
  }
  const MD_PURIFY = {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['style', 'form', 'input', 'textarea', 'select', 'option', 'button', 'iframe', 'object', 'embed', 'video', 'audio', 'source', 'track', 'canvas', 'link', 'meta', 'base', 'dialog'],
    FORBID_ATTR: ['style', 'id', 'name', 'tabindex', 'contenteditable', 'draggable', 'autofocus', 'autoplay', 'srcset', 'formaction'],
    ALLOW_DATA_ATTR: false,
  };
  function renderMarkdown(text) {
    const src = String(text ?? '');
    if (!src) return '';
    if (!HAS_MARKED) {
      return `<p>${esc(src).replace(/\r?\n/g, '<br>')}</p>`;
    }
    try {
      // Call the parser directly so a hostile message can never mutate global options.
      const raw = window.marked.parse(src, { gfm: true, breaks: true, async: false });
      return HAS_PURIFY ? window.DOMPurify.sanitize(raw, MD_PURIFY) : esc(src).replace(/\r?\n/g, '<br>');
    } catch (_) {
      return `<p>${esc(src).replace(/\r?\n/g, '<br>')}</p>`;
    }
  }
  function highlightCode(code, lang) {
    if (!HAS_HLJS) return;
    try {
      const source = code.textContent || '';
      if (source.length > 160000) return; // keep very large pasted code instant
      let language = 'plaintext';
      if (lang && window.hljs.getLanguage(lang)) language = lang;
      const out = window.hljs.highlight(source, { language, ignoreIllegals: true });
      code.innerHTML = out.value;
      code.classList.add('hljs');
    } catch (_) { /* plain text is a perfectly good fallback */ }
  }
  const COPY_SM = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8.5" y="8.5" width="11" height="11" rx="2.2"/><path d="M15.5 8.5v-2a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/></svg>';
  function enhanceMarkdown(root) {
    for (const pre of $$('.md pre', root)) {
      if (pre.parentElement && pre.parentElement.classList.contains('codeblock')) continue;
      const code = pre.querySelector('code');
      if (!code) continue;
      const cls = Array.from(code.classList).find(c => c.startsWith('language-')) || '';
      const lang = cls.slice('language-'.length).toLowerCase();
      const wrap = document.createElement('div');
      wrap.className = 'codeblock';
      const bar = document.createElement('div');
      bar.className = 'codebar';
      bar.innerHTML = `<span class="codebar-lang">${esc(lang || '代码')}</span><button type="button" class="code-copy">${COPY_SM}<span>复制</span></button>`;
      if (lang && lang !== 'text' && lang !== 'plaintext' && lang !== 'txt') highlightCode(code, lang);
      pre.parentNode.insertBefore(wrap, pre);
      wrap.appendChild(bar);
      wrap.appendChild(pre);
      if (!lang) bar.querySelector('.codebar-lang').textContent = '代码';
    }
  }

  // ───────────────────────────── theme & sidebar chrome ─────────────────────────────
  function effectiveTheme() { return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark'; }
  function updateThemeUI() {
    const theme = effectiveTheme();
    const targetLabel = theme === 'dark' ? '浅色' : '深色';
    if (el.themeLabel) el.themeLabel.textContent = targetLabel;
    if (el.themeBtn) el.themeBtn.title = `切换到${targetLabel}外观`;
    if (el.themeColor) el.themeColor.setAttribute('content', theme === 'dark' ? '#171513' : '#f3eee5');
  }
  function toggleTheme() {
    const next = effectiveTheme() === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem('cad.theme', next); } catch (_) {}
    updateThemeUI();
  }
  function isMobile() { return window.matchMedia('(max-width: 920px)').matches; }
  function openSidebarMobile() {
    if (!isMobile()) return;
    el.app.classList.add('sidebar-open');
    el.menuBtn.setAttribute('aria-expanded', 'true');
  }
  function closeSidebarMobile() {
    el.app.classList.remove('sidebar-open');
    if (el.menuBtn) el.menuBtn.setAttribute('aria-expanded', 'false');
  }
  function setCollapsed(collapsed, persist = true) {
    el.app.classList.toggle('side-collapsed', collapsed);
    if (persist) { try { localStorage.setItem('cad.side.collapsed', collapsed ? '1' : '0'); } catch (_) {} }
  }

  // ───────────────────────────── sidebar rendering ─────────────────────────────
  function counts() {
    const d = state.overview ? state.overview.devices : [];
    const by = Object.fromEntries(d.map(x => [x.id, x]));
    const mac = by.mac ? by.mac.total : 0, win = by.win ? by.win.total : 0, web = by.web ? by.web.total : 0;
    return { all: mac + win + web, mac, win, web, by };
  }
  function renderTabs() {
    const c = counts();
    const defs = [['all', '全部', c.all], ['mac', 'Mac', c.mac], ['win', 'Windows', c.win], ['web', '网页', c.web]];
    el.sourceTabs.innerHTML = defs.map(([id, label, n]) => `<button type="button" role="tab" class="source-tab${state.source === id ? ' active' : ''}" data-source="${id}" aria-selected="${state.source === id}">${label}<span class="cnt">${n}</span></button>`).join('');
  }
  function visibleConversations() {
    if (!state.overview) return [];
    const q = state.query.trim().toLowerCase();
    const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
    return state.overview.conversations.filter(c => {
      if (state.source !== 'all' && c.source !== state.source) return false;
      if (!tokens.length) return true;
      const s = sourceInfo(c);
      const hay = `${c.title || ''} ${c.cwd || ''} ${c.model || ''} ${s.device} ${s.kind} ${c.kind === 'ds' ? 'deepseek' : ''}`.toLowerCase();
      return tokens.every(t => hay.includes(t));
    });
  }
  function rowHtml(c, need = false) {
    const live = !!c.live;
    const active = state.selectedKey === c.key;
    let sub = deviceTag(c);
    if (c.kind === 'ds') sub += '<span class="kind-tag">DS</span>';
    if (live) sub += `<span class="run-state ${statusKey(c)}"><i></i>${statusShort(c)}</span>`;
    if (c.model) sub += `<span class="item-model" title="模型">${esc(prettyModel(c.model))}</span>`;
    if (c.cwd) sub += `<span class="item-proj">${esc(projectShort(c))}</span>`;
    if (c.automated) sub += '<span class="tag-auto">自动</span>';
    // The row itself stays a button; the "more" control is a sibling so it is never nested inside it.
    const more = isRenameable(c)
      ? `<button type="button" class="row-more" data-row-more="${esc(c.key)}" aria-haspopup="dialog" aria-controls="rowMenuModal" aria-expanded="${state.menuKey === c.key}" aria-label="「${esc(c.title || '未命名会话')}」的窗口操作：改名或关闭" title="改名或关闭…">${IC.more}</button>`
      : '';
    const question = need && c.prompt && typeof c.prompt.question === 'string' && c.prompt.question.trim() ? `<div class="need-preview">${esc(clip(c.prompt.question, 72))}</div>` : '';
    return `<div class="session-row${more ? ' has-more' : ''}${need ? ' needs-you-row' : ''}"><button type="button" class="session-item${active ? ' active' : ''}" data-key="${esc(c.key)}" aria-current="${active ? 'true' : 'false'}" title="${esc(c.title || '未命名会话')}">
      <div class="item-top"><span class="item-title">${esc(c.title || '未命名会话')}</span>${need ? '<span class="need-flag">等你选择</span>' : ''}<time class="item-time" datetime="${new Date(c.updatedAt || 0).toISOString()}">${esc(rowTime(c.updatedAt))}</time></div>
      <div class="item-sub">${sub}</div>${question}
    </button>${more}</div>`;
  }
  function groupConversations(list) {
    const groups = [];
    const rank = (c) => L ? L.attentionRank(c) : ((statusKey(c) === 'busy' || statusKey(c) === 'waiting') ? 0 : 2);
    const liveItems = list.filter(c => c.live).sort((a, b) => (rank(a) - rank(b)) || (b.updatedAt - a.updatedAt));
    if (liveItems.length) groups.push({ id: 'live', label: '活跃窗口', live: true, items: liveItems });
    const rest = list.filter(c => !c.live);
    const today = dayNumber(Date.now());
    const buckets = new Map([['today', []], ['yesterday', []], ['week', []], ['earlier', []]]);
    for (const c of rest) {
      const diff = today - dayNumber(c.updatedAt);
      if (diff <= 0) buckets.get('today').push(c);
      else if (diff === 1) buckets.get('yesterday').push(c);
      else if (diff < 7) buckets.get('week').push(c);
      else buckets.get('earlier').push(c);
    }
    const names = { today: '今天', yesterday: '昨天', week: '本周', earlier: '更早' };
    for (const [id, items] of buckets) if (items.length) groups.push({ id, label: names[id], live: false, items });
    return groups;
  }
  function renderList() {
    if (!state.overview) return;
    const scrollTop = el.sessionScroll.scrollTop;
    const list = visibleConversations();
    if (!list.length) {
      const search = !!state.query.trim();
      el.sessionList.innerHTML = `<div class="list-empty"><span class="le-ic">${search ? IC.search : IC.archive}</span><strong>${search ? '没有找到相关会话' : '这里还没有会话'}</strong><p>${search ? '换一个更短的关键词，或清除搜索查看全部。' : '换一个来源看看，Mac 上的新对话会自动出现在这里。'}</p>${search || state.source !== 'all' ? `<button type="button" data-empty-action="${search ? 'clear' : 'all'}">${search ? '清除搜索' : '查看全部来源'}</button>` : ''}</div>`;
      el.sessionScroll.scrollTop = 0;
    } else {
      // Windows waiting on a human choice are lifted out of the archive into their own pinned block.
      const needs = L ? L.needsYou(list) : [];
      const needKeys = new Set(needs.map(c => c.key));
      const groups = groupConversations(list.filter(c => !needKeys.has(c.key)));
      const needsHtml = needs.length ? `<div class="needs-you" role="region" aria-label="需要你处理：${needs.length} 个窗口等你选择"><div class="needs-head"><span class="needs-title"><span class="needs-dot" aria-hidden="true"></span>需要你处理</span><span class="needs-count">${needs.length}</span><span class="needs-line" aria-hidden="true"></span></div>${needs.map(c => rowHtml(c, true)).join('')}</div>` : '';
      el.sessionList.innerHTML = needsHtml + groups.map(g => `<div class="session-group"><div class="group-label${g.live ? ' live' : ''}">${g.live ? '<span class="pulse" aria-hidden="true"></span>' : ''}<span>${g.label}</span><span class="g-count">${g.items.length}</span><span class="g-line" aria-hidden="true"></span></div>${g.items.map(c => rowHtml(c)).join('')}</div>`).join('');
      el.sessionScroll.scrollTop = scrollTop;
    }
    const liveCount = list.filter(c => c.live).length;
    const filtered = state.source !== 'all' || !!state.query.trim();
    el.listSummary.textContent = filtered ? `找到 ${list.length} 个会话` : `全部会话 · ${list.length}`;
    el.listLive.innerHTML = liveCount ? `<span class="dot" style="display:inline-block;width:5px;height:5px;border-radius:50%;background:currentColor;margin-right:5px;vertical-align:1px"></span>${liveCount} 个活跃窗口` : '';
  }
  function updateFooter() {
    if (!state.overview) return;
    const win = state.overview.devices.find(d => d.id === 'win');
    if (!el.winSync) return;
    el.winSync.classList.remove('bad');
    let dot = 'ok', text = 'Windows 已连接', title = '';
    if (win) {
      if (win.online) {
        dot = 'ok'; text = 'Windows 已连接';
        title = win.sync && win.sync.latencyMs != null ? `最近一次同步耗时 ${win.sync.latencyMs} ms` : '';
      } else if (win.total > 0) {
        dot = 'bad'; text = 'Windows 暂不可达'; el.winSync.classList.add('bad');
        title = '当前显示上次同步的数据；Mac 本机会话不受影响。';
      } else { dot = 'pending'; text = 'Windows 连接中'; title = ''; }
    }
    el.winSync.innerHTML = `<i class="dot ${dot}"></i><span>${esc(text)}</span>`;
    el.winSync.title = title;
  }
  function renderSidebar() { renderTabs(); renderList(); updateFooter(); }

  // ───────────────────────────── conversation header ─────────────────────────────
  function updateCrumbs(meta) {
    if (!meta) { el.crumbs.innerHTML = '<span class="crumb-name">工作台</span>'; return; }
    const s = sourceInfo(meta);
    el.crumbs.innerHTML = `<span class="crumb-device ${s.cls}"><i></i>${esc(s.device)}</span><svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg><span class="crumb-name">${esc(s.kind)}</span>`;
  }
  function updateLiveChip(conv) {
    if (!conv || (!conv.live && !conv.stale)) { el.liveChip.hidden = true; return; }
    el.liveChip.hidden = false;
    el.liveChip.classList.toggle('warn', !!conv.stale);
    el.liveChip.innerHTML = conv.stale ? '<i></i><span>离线缓存</span>' : '<i></i><span>实时同步</span>';
  }
  function headerHtml(conv) {
    const s = sourceInfo(conv);
    const isLong = Array.from(conv.title || '').length > 24;
    const facts = [];
    facts.push(`<span class="fact" title="最近更新：${esc(formatAbsolute(conv.updatedAt))}">${IC.clock}<span>${esc(relativeTime(conv.updatedAt))}更新</span></span>`);
    if (conv.model && conv.model !== '<synthetic>') facts.push(`<span class="fact model" title="模型 · ${esc(conv.model)}">${IC.spark}<span>${esc(prettyModel(conv.model))}</span></span>`);
    else if (conv.live && conv.kind === 'ds') facts.push(`<span class="fact model pending-model" title="${conv.source === 'win' ? 'DeepSeek 窗口由 Windows 桥提供，当前桥未上报具体模型版本' : '当前 DeepSeek 终端没有上报模型版本'}">${IC.spark}<span>DeepSeek · 版本未上报</span></span>`);
    else if (conv.live) facts.push(`<span class="fact model pending-model" title="模型信息会在首条助手记录写入后显示">${IC.spark}<span>模型待首轮</span></span>`);
    if (conv.stats) {
      const bits = [];
      if (conv.stats.turns) bits.push(`${fmtNum(conv.stats.turns)} 轮提问`);
      if (conv.stats.replies) bits.push(`${fmtNum(conv.stats.replies)} 条回复`);
      if (conv.stats.tools) bits.push(`${fmtNum(conv.stats.tools)} 次工具调用`);
      if (conv.stats.notices && !bits.length) bits.push(`${fmtNum(conv.stats.notices)} 条记录`);
      if (bits.length) facts.push(`<span class="fact">${IC.chat}<span>${esc(bits.join(' · '))}</span></span>`);
    }
    if (conv.live) facts.push(`<span class="pill live status-${statusKey(conv)}"><i></i>${statusText(conv)}</span>`);
    const wr = conv.write || {};
    if (conv.source === 'mac' && !conv.automated) {
      const macProc = conv.kind === 'ds' ? 'DeepSeek Harness' : 'Claude';
      if (wr.enabled && conv.live && wr.managed) facts.push(`<span class="pill managed" title="手机和 Mac 指向同一个交互式 ${macProc} 进程">受管窗口 · 直达</span>`);
      else if (wr.enabled && conv.live && wr.direct && conv.kind === 'ds') facts.push('<span class="pill managed" title="输入会直接送到这个正在运行的 DeepSeek 终端进程，不关闭也不重启它">终端 · 直连</span>');
      else if (wr.enabled && conv.live && wr.direct) facts.push('<span class="pill managed" title="发送时会直接写进这个已在运行的原始终端窗口，不关闭也不重启它">原终端 · 直连</span>');
      else if (conv.live && wr.reason === 'unmanaged_window') facts.push('<span class="pill sealed" title="这个窗口不在受支持的 Terminal 标签页里，无法定向输入">原终端 · 只读</span>');
      else if (wr.enabled && !conv.live) facts.push('<span class="pill managed soft" title="发送时会在受管窗口中按原会话继续">可唤起受管窗口</span>');
    }
    if (conv.source === 'win' && wr.enabled) facts.push('<span class="pill managed" title="输入会送进 Windows 上正在运行的原生窗口">窗口直达</span>');
    if (conv.automated) facts.push('<span class="pill auto">自动探测</span>');
    if (conv.stale) facts.push('<span class="pill stale">Windows 离线 · 缓存</span>');
    const toolsN = (conv.messages || []).filter(m => m.role === 'tool').length;
    const actions = toolsN ? `<div class="header-actions"><button type="button" class="ghost-btn" data-action="expand-tools">${IC.expand}<span>展开全部工具</span></button><button type="button" class="ghost-btn" data-action="collapse-tools">${IC.collapse}<span>全部收起</span></button></div>` : '';
    const loc = conv.cwd ? `<div class="conv-loc"><button type="button" class="cwd-chip" data-copy-cwd="${esc(conv.cwd)}" title="点击复制工作区路径：${esc(conv.cwd)}"><span class="folder">${IC.folder}</span><span class="path">${esc(prettyPath(conv.cwd))}</span>${IC.copy.replace('<svg ', '<svg class="copy-ic" ')}</button>${actions}</div>` : (actions ? `<div class="conv-loc">${actions}</div>` : '');
    // Rename is a display-only overlay (Mac and Windows cc/ds). Closing is offered only for a live managed Mac window.
    let titleActions = '';
    const canRename = isRenameable(conv);
    const canClose = isClosable(conv);
    if (canRename || canClose) {
      const busy = canClose && isWindowBusy(conv);
      // Busy never disables the owner's manual close: it opens the confirmation dialog with an interruption warning.
      titleActions = `<div class="conv-title-actions">${canRename ? `<button type="button" class="title-action" data-action="rename" aria-label="给这个窗口改名" title="改名（只影响手机和网页显示）">${IC.pencil}<span>改名</span></button>` : ''}${canClose ? `<button type="button" class="title-action danger${busy ? ' is-busy' : ''}" data-action="close-window" aria-label="关闭这个窗口" title="${busy ? '正在执行任务或有消息待发；点击后可确认手动中断并关闭' : '关闭这个受管窗口，对话记录会保留'}">${IC.power}<span>关闭窗口</span></button>` : ''}</div>`;
    }
    return `<div class="conv-overline"><i></i>${esc(s.overline)}</div>
      <div class="conv-title-row"><h1 class="conv-title${isLong ? ' long' : ''}">${esc(conv.title || '未命名会话')}</h1>${titleActions}</div>
      <div class="conv-facts">${facts.join('')}</div>
      ${loc}`;
  }

  // ───────────────────────────── messages ─────────────────────────────
  function toolIconName(name) {
    const n = String(name || '').toLowerCase();
    if (n === 'bash' || n === 'bashoutput' || n === 'killshell') return 'terminal';
    if (n === 'read' || n === 'notebookread') return 'file';
    if (n === 'edit' || n === 'multiedit' || n === 'notebookedit') return 'pencil';
    if (n === 'write') return 'fileplus';
    if (n === 'glob' || n === 'grep' || n === 'search' || n === 'websearch') return 'search';
    if (n === 'webfetch' || n === 'web') return 'globe';
    if (n === 'askuserquestion') return 'help';
    if (n === 'taskstop' || n === 'stop') return 'stop';
    if (n === 'skill' || n === 'skillsearch') return 'layers';
    if (n === 'todowrite' || n === 'todoread' || n === 'tasks') return 'list';
    if (n.startsWith('mcp__')) return 'plug';
    return 'tools';
  }
  function toolDisplayName(name) {
    const raw = String(name || 'tool');
    if (raw.startsWith('mcp__')) { const parts = raw.split('__'); return parts[parts.length - 1] || raw; }
    return raw;
  }
  function oneLine(s) { return String(s ?? '').replace(/\s*\n+\s*/g, ' ⏎ ').replace(/\s+/g, ' ').trim(); }
  function clip(s, n) { const arr = Array.from(String(s ?? '')); return arr.length > n ? arr.slice(0, n).join('') + '…' : arr.join(''); }
  function toolSummary(m) {
    let inp = m.input;
    if (typeof inp === 'string') {
      const trimmed = inp.trim();
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) { try { inp = JSON.parse(trimmed); } catch (_) {} }
      if (typeof inp === 'string') return clip(oneLine(inp), 180);
    }
    if (!inp || typeof inp !== 'object') return '';
    const pick = (...keys) => { for (const k of keys) if (typeof inp[k] === 'string' && inp[k].trim()) return inp[k]; return null; };
    const n = String(m.name || '').toLowerCase();
    let v = null;
    if (n === 'askuserquestion' && Array.isArray(inp.questions) && inp.questions[0]) v = inp.questions[0].question || inp.questions[0].header;
    if (!v) v = pick('command', 'file_path', 'notebook_path', 'path', 'pattern', 'query', 'url', 'description', 'skill', 'code', 'prompt', 'subject', 'question');
    if (!v) { for (const val of Object.values(inp)) { if (typeof val === 'string' && val.trim()) { v = val; break; } } }
    if (!v) { try { return clip(oneLine(JSON.stringify(inp)), 160); } catch (_) { return ''; } }
    if (n === 'glob' || n === 'grep') { const where = typeof inp.path === 'string' ? ` · ${inp.path}` : ''; return clip(oneLine(v) + where, 180); }
    return clip(oneLine(v), 180);
  }
  function formatToolInput(tool) {
    let inp = tool.input;
    if (inp == null) return '';
    if (typeof inp === 'string') {
      const trimmed = inp.trim();
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) { try { const parsed = JSON.parse(trimmed); inp = parsed; } catch (_) {} }
      if (typeof inp === 'string') return inp;
    }
    if (typeof inp !== 'object') return String(inp);
    const keys = Object.keys(inp);
    const n = String(tool.name || '').toLowerCase();
    if (keys.length === 1 && typeof inp[keys[0]] === 'string' && ['command', 'code', 'content'].includes(keys[0])) return inp[keys[0]];
    if (n === 'bash' && typeof inp.command === 'string' && keys.every(k => ['command', 'description', 'timeout', 'run_in_background', 'dangerouslyDisableSandbox', 'maxOutputChars'].includes(k))) {
      const extra = keys.filter(k => k !== 'command').map(k => `${k}: ${JSON.stringify(inp[k])}`).join('\n');
      return inp.command + (extra ? `\n\n— ${extra}` : '');
    }
    try { return JSON.stringify(inp, null, 2); } catch (_) { return String(inp); }
  }
  function mediaUrl(img) { const id = typeof img === 'string' ? img : img && img.id; return id ? `/api/media/${enc(id)}` : ''; }
  function toolBodyHtml(m) {
    if (m.pending) return '<p class="tool-note">工具正在执行，输出写入后会自动显示。</p>';
    const chunks = [];
    const inputText = formatToolInput(m);
    if (inputText) chunks.push(`<div class="tool-sec"><div class="tool-sec-head"><span class="tool-sec-label">输入 · INPUT</span><button type="button" class="mini-copy" data-copy-input="${m.idx}">${COPY_SM}<span>复制</span></button></div><pre class="tool-pre input">${esc(inputText)}</pre></div>`);
    const imgs = Array.isArray(m.images) ? m.images.filter(mediaUrl) : [];
    if (imgs.length) chunks.push(`<div class="tool-sec"><div class="tool-sec-head"><span class="tool-sec-label">图片 · ${imgs.length} 张</span></div><div class="tool-images">${imgs.map((img, j) => `<button type="button" class="img-btn" data-img-src="${esc(mediaUrl(img))}" data-img-alt="${esc(`${toolDisplayName(m.name)} 返回的图片 ${j + 1}`)}"><img src="${esc(mediaUrl(img))}" alt="${esc(`${toolDisplayName(m.name)} 返回的图片 ${j + 1}`)}" loading="lazy" decoding="async"></button>`).join('')}</div></div>`);
    if (m.output || !imgs.length) {
      const txt = m.output || '（无文本输出）';
      const copy = m.output ? `<button type="button" class="mini-copy" data-copy-output="${m.idx}">${COPY_SM}<span>复制</span></button>` : '';
      let trunc = '';
      if (m.truncated) trunc = `<div class="tool-trunc"><span>内容较长，仅显示前 ${fmtNum(m.output.length)} 个字符（共 ${fmtNum(m.fullLength)}）</span><button type="button" class="load-full" data-load-full="${m.idx}">加载完整输出</button></div>`;
      chunks.push(`<div class="tool-sec"><div class="tool-sec-head"><span class="tool-sec-label">输出${m.isError ? ' · ERROR' : ''}</span>${copy}</div><pre class="tool-pre${m.isError ? ' is-error' : ''}">${esc(txt)}</pre>${trunc}</div>`);
    }
    return chunks.join('');
  }
  function toolHtml(m, convKey) {
    const id = String(m.id || `idx-${m.idx}`);
    const open = state.expanded.get(convKey)?.has(id);
    const cls = m.pending ? 'pending' : m.isError ? 'err' : 'ok';
    const imgN = Array.isArray(m.images) ? m.images.length : 0;
    const summary = toolSummary(m);
    const stateIcon = cls === 'ok' ? IC.check : cls === 'err' ? IC.x : '';
    const badge = imgN ? `<span class="tool-badge" title="${imgN} 张图片">${IC.image}${imgN}</span>` : '';
    return `<div class="msg msg-tool" data-idx="${m.idx}"><div class="tool ${cls}${open ? ' open' : ''}" data-tool-id="${esc(id)}">
      <button type="button" class="tool-head" aria-expanded="${open ? 'true' : 'false'}" title="${esc(m.name || 'tool')}${summary ? ' — ' + esc(summary) : ''}">
        <span class="tool-ico">${IC[toolIconName(m.name)] || IC.tools}</span>
        <span class="tool-name">${esc(toolDisplayName(m.name))}</span>
        <span class="tool-summary">${esc(summary)}</span>
        ${badge}
        <span class="tool-state">${stateIcon}</span>
        <span class="tool-chev">${IC.chevron}</span>
      </button>
      <div class="tool-body">${open ? toolBodyHtml(m) : ''}</div>
    </div></div>`;
  }
  function truncNote(m) { return m.truncated ? `<div class="tool-trunc"><span>内容较长，仅显示前 ${fmtNum(m.content.length)} 个字符（共 ${fmtNum(m.fullLength)}）</span><button type="button" class="load-full" data-load-full="${m.idx}">加载完整内容</button></div>` : ''; }
  function noticeInfo(m) {
    if (m.subtype === 'compact') return { cls: 'compact', icon: IC.archive, title: '上下文已压缩 · 查看交接摘要', hint: '交接摘要' };
    if (m.subtype === 'task') return { cls: 'task', icon: IC.bell, title: '后台任务通知', hint: '系统事件' };
    if (m.subtype === 'interrupt') return { cls: 'interrupt', icon: IC.stop, title: clip(oneLine(m.content), 80), hint: '已中断' };
    const name = /<command-name>\s*([^<]+?)\s*<\/command-name>/.exec(m.content || '');
    return { cls: 'command', icon: IC.command, title: name ? `终端命令 ${name[1]}` : '本地命令记录', hint: '命令记录' };
  }
  function noticeHtml(m, convKey) {
    const info = noticeInfo(m);
    const open = state.openNotices.get(convKey)?.has(m.idx);
    const body = m.subtype === 'compact' ? `<div class="md notice-body">${renderMarkdown(m.content)}</div>` : `<pre class="notice-raw">${esc(m.content)}</pre>`;
    return `<details class="notice ${info.cls}" data-notice-idx="${m.idx}"${open ? ' open' : ''}><summary><span class="n-ic">${info.icon}</span><span class="n-title">${esc(info.title)}</span><span class="n-hint">${info.hint}</span><span class="n-chev">${IC.chevron}</span></summary>${body}</details>`;
  }
  function messageHtml(m, convKey) {
    const time = m.ts ? `<time datetime="${esc(new Date(m.ts).toISOString())}" title="${esc(formatAbsolute(m.ts))}">${formatHM(m.ts)}</time>` : '';
    if (m.role === 'user') {
      return `<div class="msg msg-user" data-idx="${m.idx}"><div class="msg-label"><span>你</span>${time}</div><div class="user-bubble"><div class="md">${renderMarkdown(m.content)}</div>${truncNote(m)}</div></div>`;
    }
    if (m.role === 'assistant') {
      const isDeepSeek = state.conv && state.conv.kind === 'ds';
      const author = isDeepSeek ? 'DeepSeek' : 'Claude';
      const modelText = m.model && m.model !== '<synthetic>' ? (isDeepSeek ? prettyModel(m.model) : m.model) : '';
      const model = modelText ? `<span class="msg-model">${esc(clip(modelText, 32))}</span>` : '';
      return `<div class="msg msg-assistant" data-idx="${m.idx}"><span class="assistant-mark" aria-hidden="true">${ASSISTANT_MARK}</span><div class="assistant-body"><div class="msg-label"><span class="author">${author}</span>${model}${time}</div><div class="md">${renderMarkdown(m.content)}</div>${truncNote(m)}</div></div>`;
    }
    if (m.role === 'tool') return toolHtml(m, convKey);
    if (m.role === 'notice') return noticeHtml(m, convKey);
    return '';
  }

  // ───────────────────────────── reader rendering ─────────────────────────────
  function resetReaderTransient() { el.stage.scrollTop = 0; hideFloat(); }
  function showBoot() { el.boot.hidden = false; el.fatal.hidden = true; el.reader.hidden = true; el.transcriptEnd.hidden = true; el.liveChip.hidden = true; el.copyLinkBtn.hidden = true; updateCrumbs(null); syncComposer(); }
  function showFatal(title, text, retry) {
    el.boot.hidden = true; el.reader.hidden = true; el.fatal.hidden = false; el.transcriptEnd.hidden = true; el.liveChip.hidden = true; el.copyLinkBtn.hidden = true;
    $('h2', el.fatal).textContent = title; el.fatalText.textContent = text; state.retryConvKey = retry || null;
    syncComposer();
  }
  function renderLoading(key) {
    const meta = state.overview ? state.overview.conversations.find(c => c.key === key) : null;
    const accent = meta ? sourceInfo(meta).accent : 'mac';
    el.boot.hidden = true; el.fatal.hidden = true; el.reader.hidden = false; el.reader.dataset.accent = accent; el.transcriptEnd.hidden = true;
    el.liveChip.hidden = true; el.copyLinkBtn.hidden = true;
    updateCrumbs(meta || { source: key.split(':')[0], kind: 'cc' });
    el.convHeader.innerHTML = `<div class="conv-skel"><div class="sk sk-pill"></div><div class="sk sk-title"></div><div class="sk-facts"><span class="sk"></span><span class="sk"></span><span class="sk"></span></div><div class="sk-rule"></div></div>`;
    el.transcript.innerHTML = `<div class="tskel"><div class="row user"><div class="sk bub"></div></div><div class="row"><div class="sk av"></div><div class="lines"><div class="sk l" style="width:92%"></div><div class="sk l" style="width:84%"></div><div class="sk l" style="width:56%"></div></div></div><div class="toolrow"><div class="sk"></div><div class="sk"></div></div><div class="row"><div class="sk av"></div><div class="lines"><div class="sk l" style="width:88%"></div><div class="sk l" style="width:70%"></div></div></div></div>`;
    resetReaderTransient();
    syncComposer();
    setDocTitle(`${meta ? meta.title : '正在打开'} — Claude Desk`);
  }
  function endTextHtml(conv) {
    if (conv.stale) return `${IC.info}<span>Windows 连接中断，当前显示上次同步的内容</span>`;
    if (conv.live) return `<span class="nc-dot" style="background:var(--conv-accent)"></span><span>${conv.status === 'busy' ? '正在实时镜像，新输出会自动出现' : '已同步至最新，保持在线镜像'}</span>`;
    if (!(conv.messages || []).length) return `<span>这个会话没有可显示的对话内容</span>`;
    return `${IC.check}<span>已到会话末尾 · 记录结束于 ${esc(formatAbsolute(conv.updatedAt))}</span>`;
  }
  function renderConversation({ scrollBottom = true } = {}) {
    const conv = state.conv;
    if (!conv) return;
    const s = sourceInfo(conv);
    el.boot.hidden = true; el.fatal.hidden = true; el.reader.hidden = false; el.reader.dataset.accent = s.accent;
    el.transcriptEnd.hidden = false;
    el.convHeader.innerHTML = headerHtml(conv);
    const key = state.selectedKey;
    el.transcript.innerHTML = (conv.messages || []).map(m => messageHtml(m, key)).join('');
    enhanceMarkdown(el.transcript);
    el.transcriptEnd.innerHTML = `<span class="end-line"></span><span class="end-text">${endTextHtml(conv)}</span><span class="end-line"></span>`;
    updateCrumbs(conv); updateLiveChip(conv); el.copyLinkBtn.hidden = false;
    setDocTitle(`${conv.title || '会话'} — Claude Desk`);
    syncComposer();
    if (scrollBottom) {
      el.stage.scrollTop = el.stage.scrollHeight;
      requestAnimationFrame(() => { if (state.conv === conv) el.stage.scrollTop = el.stage.scrollHeight; hideFloat(); });
    }
  }
  function hideFloat() { el.toBottomBtn.hidden = true; el.newContentBtn.hidden = true; el.toBottomNew.hidden = true; }
  function distBottom() { return el.stage.scrollHeight - el.stage.scrollTop - el.stage.clientHeight; }
  function mergeFullOutputs(next, old, fullSet) {
    if (!old || !fullSet || !fullSet.size) return next;
    for (const i of fullSet) {
      const a = next.messages && next.messages[i], b = old.messages && old.messages[i];
      if (a && b && a.role === 'tool' && b.role === 'tool' && typeof b.output === 'string' && b.output.length >= (a.output || '').length) {
        a.output = b.output; delete a.truncated; delete a.fullLength;
      }
    }
    return next;
  }
  function applyPending() {
    if (!state.pendingConv) return;
    const p = state.pendingConv; state.pendingConv = null; state.conv = p; state.version = p.version; p.outbox = state.outbox;
    p.prompt = state.prompt && state.promptKey === state.selectedKey ? state.prompt : null;
    el.newContentBtn.hidden = true;
    renderConversation({ scrollBottom: true });
    schedulePoll();
  }

  // ───────────────────────────── loading conversations ─────────────────────────────
  function convPath(key) {
    const parts = String(key).split(':');
    if (parts[0] === 'mac') return `/api/conversation/mac/${enc(parts[1])}`;
    if (parts[0] === 'win') return `/api/conversation/win/${enc(parts[1])}/${enc(parts.slice(2).join(':'))}`;
    if (parts[0] === 'web') return `/api/conversation/web/${enc(parts.slice(1).join(':'))}`;
    return '';
  }
  function keyFromHash() {
    const m = /^#\/c\/(.+)$/.exec(location.hash || '');
    if (!m) return null;
    try { return decodeURIComponent(m[1]); } catch (_) { return null; }
  }
  function updateActiveRow() {
    const prev = el.sessionList.querySelector('.session-item.active');
    if (prev) { prev.classList.remove('active'); prev.setAttribute('aria-current', 'false'); }
    if (!state.selectedKey) return;
    for (const b of $$('.session-item', el.sessionList)) if (b.dataset.key === state.selectedKey) { b.classList.add('active'); b.setAttribute('aria-current', 'true'); }
  }
  function errorCopy(code) {
    if (code === 'remote_auth_expired') return 'Windows 站的登录凭据已过期，需要重新授权后再同步。Mac 本机会话不受影响。';
    if (code === 'remote_unavailable') return '暂时联系不上 Windows 工作站。可能是远端隧道正在重连，请稍后再试。';
    if (code === 'not_found') return '找不到这个会话，它可能已被移动或清理。';
    return '请检查 Mac 上的服务是否仍在运行，或稍后再试。';
  }
  async function openConversation(key, { push = true, initial = false } = {}) {
    if (!key) return;
    if (!initial && key === state.selectedKey && state.conv && !state.loading) { if (isMobile()) closeSidebarMobile(); return; }
    // Voice follows the conversation it was started in; leaving ends the call and any dictation so nothing is sent to the wrong window.
    if (key !== state.selectedKey) {
      if (voice.dict.active || voice.dict.starting) stopDictation({ silent: true });
      if (voice.call) endVoiceCall({ reason: 'switched' });
    }
    clearTimeout(poll.timer); clearTimeout(poll.finalTimer); clearTimeout(poll.promptTimer); poll.promptTimer = null;
    const seq = ++state.requestSeq;
    state.selectedKey = key; state.conv = null; state.version = null; state.pendingConv = null; state.fullIndexes = new Set(); state.loading = true; state.outbox = null;
    state.prompt = null; state.promptKey = null; state.promptBusy = false; state.promptNotice = null; state.promptFetching = false; state.promptCancelAt = 0;
    updateActiveRow();
    if (push) { try { history.pushState({ key }, '', '#/c/' + enc(key)); } catch (_) {} }
    if (isMobile()) closeSidebarMobile();
    renderLoading(key);
    const titleEpoch = state.titleEpoch;
    try {
      const res = await fetch(convPath(key), { cache: 'no-store', headers: { Accept: 'application/json' }, credentials: 'same-origin' });
      if (res.status === 401) { window.location.reload(); return; }
      let data = null; try { data = await res.json(); } catch (_) {}
      if (!res.ok) throw new Error((data && data.error) || 'load_failed');
      if (seq !== state.requestSeq) return;
      mergeLocalTitle(data, titleEpoch);
      state.loading = false; state.conv = data; state.version = data.version; state.outbox = data.outbox || null;
      renderConversation({ scrollBottom: true });
      schedulePoll();
      if (promptPollable(data)) ensurePromptPoll(0);
    } catch (e) {
      if (seq !== state.requestSeq) return;
      state.loading = false; state.conv = null;
      showFatal('这个会话暂时打不开', errorCopy(e.message), key);
    }
  }
  async function fetchCurrent({ force = false } = {}) {
    const conv = state.conv, key = state.selectedKey;
    if (!conv || !key) return;
    const seq = state.requestSeq;
    let url = convPath(key);
    if (!force && (conv.live || outboxOngoing(state.outbox)) && state.version) url += '?v=' + enc(state.version) + '&delta=1';
    const titleEpoch = state.titleEpoch;
    try {
      const res = await fetch(url, { cache: 'no-store', headers: { Accept: 'application/json' }, credentials: 'same-origin' });
      if (res.status === 401) { window.location.reload(); return; }
      if (!res.ok) { schedulePoll(); return; }
      let data = await res.json();
      if (seq !== state.requestSeq || state.selectedKey !== key || !state.conv) return;
      // Incremental poll: the server sent only the messages that changed since our
      // version. Rebuild the full list locally; on any mismatch fall back to a full GET.
      if (data && data.delta) {
        const rebuilt = L && typeof L.applyConversationDelta === 'function' ? L.applyConversationDelta(state.conv, state.version, data) : null;
        if (!rebuilt) { state.version = ''; schedulePoll(40); return; }
        data = rebuilt;
      }
      mergeLocalTitle(data, titleEpoch);
      if (data.unchanged) {
        if (data.queue !== undefined) updateQueue(key, data.queue);
        if (data.outbox !== undefined) updateOutbox(key, data.outbox);
        if (force && state.conv && !state.pendingConv) renderConversation({ scrollBottom: false });
        if (force) refreshPrompt(key);
        schedulePoll(); return;
      }
      const wasFollowing = state.conv.live || outboxOngoing(state.outbox);
      const merged = mergeFullOutputs(data, state.conv, state.fullIndexes);
      if (merged.queue !== undefined) updateQueue(key, merged.queue);
      if (merged.outbox !== undefined) updateOutbox(key, merged.outbox);
      const stillHasPrompt = !!(state.prompt && state.promptKey === key && merged.live);
      if (!stillHasPrompt && state.prompt && state.promptKey === key) { state.prompt = null; state.promptBusy = false; state.promptNotice = null; }
      merged.prompt = stillHasPrompt ? state.prompt : null;
      if (!merged.live) { clearTimeout(poll.promptTimer); poll.promptTimer = null; } else ensurePromptPoll();
      const follow = wasFollowing || outboxOngoing(merged.outbox);
      if (!follow) {
        state.pendingConv = null; state.conv = merged; state.version = merged.version;
        renderConversation({ scrollBottom: false });
      } else if (distBottom() < 150 && !state.pendingConv) {
        state.conv = merged; state.version = merged.version; renderConversation({ scrollBottom: true });
      } else {
        state.pendingConv = merged; el.newContentBtn.hidden = false; el.toBottomBtn.hidden = true;
      }
      schedulePoll();
    } catch (_) { schedulePoll(); }
  }
  function schedulePoll(soon) {
    clearTimeout(poll.timer);
    if (!state.conv) return;
    const active = outboxOngoing(state.outbox);
    if (!state.conv.live && !active) return;
    if (state.pendingConv && !active) return;
    const key = state.selectedKey;
    let interval;
    if (typeof soon === 'number') interval = soon;
    else if (active) interval = state.outbox.state === 'running' ? 1000 : 1900;
    else interval = state.conv.source === 'mac' ? 1900 : 3600;
    poll.timer = setTimeout(async () => {
      if (document.hidden) { schedulePoll(); return; }
      if (state.selectedKey === key && state.conv && (state.conv.live || outboxOngoing(state.outbox))) await fetchCurrent();
    }, interval);
  }

  // ───────────────────────────── tool interactions ─────────────────────────────
  function getSet(map, key) { if (!map.has(key)) map.set(key, new Set()); return map.get(key); }
  function toggleTool(head) {
    const card = head.closest('.tool'); if (!card) return;
    const key = state.selectedKey, id = card.dataset.toolId;
    const set = getSet(state.expanded, key);
    const open = !card.classList.contains('open');
    card.classList.toggle('open', open); head.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) { set.add(id); const msg = messageForTool(card); const body = $('.tool-body', card); if (msg && body && !body.dataset.filled) { body.innerHTML = toolBodyHtml(msg); body.dataset.filled = '1'; } }
    else set.delete(id);
  }
  function messageForTool(card) {
    if (!state.conv) return null;
    const idx = Number(card.closest('.msg-tool').dataset.idx);
    return state.conv.messages[idx] || null;
  }
  function setAllTools(open) {
    if (!state.conv) return;
    const key = state.selectedKey; const set = getSet(state.expanded, key);
    for (const card of $$('.msg-tool .tool', el.transcript)) {
      const id = card.dataset.toolId; const head = $('.tool-head', card);
      card.classList.toggle('open', open); if (head) head.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) { set.add(id); const msg = messageForTool(card); const body = $('.tool-body', card); if (msg && body && !body.dataset.filled) { body.innerHTML = toolBodyHtml(msg); body.dataset.filled = '1'; } }
    }
    if (!open) set.clear();
  }
  async function ensureFull(idx, btn) {
    if (!state.conv) return null;
    const m = state.conv.messages[idx];
    if (!m || !m.truncated) return m;
    if (btn) { btn.disabled = true; btn.textContent = '加载中…'; }
    const key = state.selectedKey;
    const wanted = new Set(state.fullIndexes); wanted.add(idx);
    let url = convPath(key) + '?full=' + Array.from(wanted).join(',');
    try {
      const res = await fetch(url, { cache: 'no-store', headers: { Accept: 'application/json' }, credentials: 'same-origin' });
      if (!res.ok) throw new Error('load_failed');
      const data = await res.json();
      if (state.selectedKey !== key || !state.conv) return null;
      const fresh = data.messages && data.messages[idx];
      if (!fresh) throw new Error('load_failed');
      state.fullIndexes.add(idx);
      // Keep any other already-loaded full outputs from this response.
      for (const i of state.fullIndexes) { const fm = data.messages[i]; if (fm && state.conv.messages[i] && typeof fm.output === 'string') { state.conv.messages[i].output = fm.output; delete state.conv.messages[i].truncated; delete state.conv.messages[i].fullLength; } }
      state.conv.messages[idx] = fresh; state.version = data.version || state.version;
      const card = el.transcript.querySelector(`.msg-tool[data-idx="${idx}"] .tool`);
      if (card) { const wasOpen = card.classList.contains('open'); const id = card.dataset.toolId; card.outerHTML = toolHtml(fresh, key); const nc = el.transcript.querySelector(`.msg-tool[data-idx="${idx}"] .tool`); if (nc && wasOpen) { nc.classList.add('open'); const h = $('.tool-head', nc); if (h) h.setAttribute('aria-expanded', 'true'); const b = $('.tool-body', nc); if (b) b.dataset.filled = '1'; } }
      return fresh;
    } catch (_) { if (btn) { btn.disabled = false; btn.textContent = '重试加载'; } toast('完整内容加载失败，请稍后再试', false); return null; }
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(String(text)); return true; } catch (_) {}
    try {
      const ta = document.createElement('textarea'); ta.value = String(text); ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.left = '-9999px'; ta.style.top = '0'; document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok;
    } catch (_) { return false; }
  }
  function markCopied(btn, ok) {
    if (!btn) return;
    const span = btn.querySelector('span');
    if (ok) { btn.classList.add('copied'); if (span) span.textContent = '已复制'; setTimeout(() => { btn.classList.remove('copied'); if (span) span.textContent = '复制'; }, 1600); }
  }
  function toast(text, good = true) {
    const node = document.createElement('div'); node.className = 'toast';
    node.innerHTML = `${good ? IC.check : IC.info}<span>${esc(text)}</span>`;
    el.toasts.appendChild(node);
    setTimeout(() => { node.classList.add('out'); setTimeout(() => node.remove(), 230); }, 2200);
  }

  // ───────────────────────────── window composer ─────────────────────────────
  function outboxActive(o) { return !!o && OUTBOX_ACTIVE.has(o.state); }
  // Paused jobs may still be sitting in Terminal; held messages are parked server-side until resume/recall/new instruction.
  function outboxHeld(o) { return !!o && o.state === 'paused' && Number(o.pending) > 0; }
  function outboxOngoing(o) { return outboxActive(o) || outboxHeld(o); }
  function isCoarsePointer() { try { return window.matchMedia('(hover: none), (pointer: coarse)').matches; } catch (_) { return false; } }
  function canWrite(conv) { return !!(conv && (conv.source === 'mac' || (conv.source === 'win' && (conv.kind === 'cc' || conv.kind === 'ds'))) && conv.id && conv.write && conv.write.enabled); }
  function targetLabel(conv) {
    if (!conv) return '';
    if (conv.live && conv.source === 'win' && conv.kind === 'ds') return 'Windows 上的 DeepSeek 终端';
    if (conv.source === 'mac' && conv.kind === 'ds') return conv.live ? '这台 Mac 上已打开的 DeepSeek 终端' : 'DeepSeek 受管终端（发送时自动唤起）';
    if (conv.source === 'win') return 'Windows 上的 Claude Code 窗口';
    if (conv.live && conv.write && conv.write.direct) return '这台 Mac 的原始终端';
    return conv.live ? '这台 Mac 上已打开的 Claude 窗口' : '这台 Mac 上的受管 Claude 窗口';
  }
  function syncDockHeight() {
    const show = !!(el.composerDock && !el.composerDock.hidden);
    const h = show ? el.composerDock.offsetHeight : 0;
    document.documentElement.style.setProperty('--dock-h', h + 'px');
  }
  function autosizeComposer() {
    const ta = el.composerInput;
    if (!ta || el.composerDock.hidden) return;
    const narrow = window.matchMedia('(max-width: 640px)').matches;
    const min = narrow ? 45 : 44, max = narrow ? 132 : 176;
    ta.style.height = 'auto';
    const want = ta.scrollHeight || min;
    ta.style.height = Math.min(max, Math.max(want, min)) + 'px';
    ta.style.overflowY = want > max + 1 ? 'auto' : 'hidden';
  }

  // ───────────────────────────── interactive question sheet (AskUserQuestion) ─────────────────────────────
  function promptEndpoint(conv) {
    if (!conv) return null;
    if (conv.source === 'mac') return conv.kind === 'ds' ? null : `/api/conversation/mac/${enc(conv.id)}/prompt`;
    if (conv.source === 'win' && conv.kind === 'cc') return `/api/conversation/win/cc/${enc(conv.id)}/prompt`;
    return null;
  }
  function promptPollable(conv) {
    if (!conv || !conv.live || conv.automated) return false;
    if (conv.source === 'mac') return conv.kind !== 'ds' && !!(conv.write && conv.write.enabled && conv.write.managed);
    if (conv.source === 'win' && conv.kind === 'cc') return !!(conv.write && conv.write.enabled) && !conv.stale;
    return false;
  }
  function promptErrorCopy(code) {
    switch (code) {
      case 'prompt_gone': return '窗口里的这道题已经结束了。';
      case 'prompt_changed': return '选项刚刚有变化，已刷新，请重新选择。';
      case 'prompt_unknown_cursor': return '没能识别窗口里的当前光标，请到电脑终端上作答。';
      case 'bad_option': case 'bad_answer_action': case 'use_toggle': case 'not_multi_select': case 'no_submit': return '这一步没被窗口接受，请重新选择，或到电脑终端作答。';
      case 'unmanaged_window': case 'send_unavailable': return '这个窗口暂时不能从手机代选。';
      case 'window_write_failed': return '选择没有送进窗口，请确认窗口仍在运行。';
      case 'window_closed': return '窗口已经关闭。';
      case 'remote_timeout': return 'Windows 窗口响应超时，请稍候再试。';
      case 'remote_unreachable': return '暂时联系不上 Windows 工作站，选择没有送出。';
      case 'remote_auth_expired': return 'Windows 桥的登录已过期，需要续期后才能代选。';
      case 'remote_error': case 'bad_keys': return 'Windows 桥没有接受这次选择。';
      default: return '这次选择没有送出，请再试一次。';
    }
  }
  function renderAskPanel() {
    const panel = el.askPanel;
    if (!panel) return;
    const conv = state.conv;
    const p = (state.prompt && state.promptKey === state.selectedKey && state.prompt.kind === 'ask' && conv && conv.live) ? state.prompt : null;
    if (!p) {
      panel.hidden = true;
      if (panel._cadKey !== '') { panel.innerHTML = ''; panel._cadKey = ''; }
      return;
    }
    const busy = !!state.promptBusy;
    const multi = !!p.multiSelect;
    const opts = (Array.isArray(p.options) ? p.options : []).map((o) => {
      const other = !!o.other;
      const checked = multi && !!o.checked;
      const mark = multi ? (checked ? '✓' : '') : esc(String(o.index));
      const desc = other ? '需在电脑终端输入文字' : (o.description || '');
      const action = multi ? 'toggle' : 'select';
      return `<button type="button" class="ask-opt${checked ? ' checked' : ''}" data-ask-action="${action}" data-ask-index="${Number(o.index)}"${multi ? ` aria-pressed="${checked ? 'true' : 'false'}"` : ''}${(busy || other) ? ' disabled' : ''}><span class="ask-mark" aria-hidden="true">${mark}</span><span class="ask-copy"><strong>${esc(o.label)}</strong>${desc ? `<small>${esc(desc)}</small>` : ''}</span></button>`;
    }).join('');
    const actions = [];
    if (multi && p.submit) actions.push(`<button type="button" class="ask-submit" data-ask-action="submit"${busy ? ' disabled' : ''}>${busy ? '正在送入窗口…' : '提交选择'}</button>`);
    actions.push(`<button type="button" class="ask-skip" data-ask-action="cancel"${busy ? ' disabled' : ''}>跳过这题</button>`);
    const hint = multi ? '可多选：点选项勾选或取消，选好后点「提交选择」。' : '点一个选项就会直接送入窗口，和在本机按键一样。';
    const notice = state.promptNotice ? `<p class="ask-note" role="status">${esc(state.promptNotice)}</p>` : '';
    const html = `<div class="ask-card" role="group" aria-label="Claude Code 正在等待你选择"><div class="ask-head"><span class="ask-kicker">${busy ? '正在送入窗口…' : '需要你选择'}</span>${p.header ? `<span class="ask-header">${esc(p.header)}</span>` : ''}</div><p class="ask-q">${esc(p.question || 'Claude Code 在等你做一个选择')}</p><div class="ask-opts">${opts}</div><p class="ask-note">${esc(hint)}</p>${notice}<div class="ask-actions">${actions.join('')}</div></div>`;
    const sig = `${state.selectedKey}|${p.fingerprint}|${busy ? 1 : 0}|${state.promptNotice || ''}`;
    if (panel._cadKey !== sig) { panel.innerHTML = html; panel._cadKey = sig; }
    panel.hidden = false;
  }
  function applyPrompt(key, prompt) {
    if (key !== state.selectedKey || !state.conv) return;
    const next = (prompt && prompt.kind === 'ask' && Array.isArray(prompt.options) && prompt.options.length) ? prompt : null;
    const prev = state.prompt;
    const changed = (prev && prev.fingerprint || '') !== (next && next.fingerprint || '');
    state.prompt = next; state.promptKey = key;
    if (changed) state.promptNotice = null;
    state.conv.prompt = next;
    if (next && voice.dict.active) stopDictation();
    if (changed) {
      el.convHeader.innerHTML = headerHtml(state.conv);
      if (state.overview) {
        const item = state.overview.conversations.find(c => c.key === key);
        if (item) { item.prompt = next; renderSidebar(); }
      }
    }
    syncComposer();
  }
  async function refreshPrompt(key = state.selectedKey) {
    const conv = state.conv;
    if (!conv || key !== state.selectedKey || state.loading) return;
    if (!promptPollable(conv)) { if (state.prompt && state.promptKey === key) applyPrompt(key, null); return; }
    if (state.promptFetching || state.promptBusy) return;
    const endpoint = promptEndpoint(conv);
    if (!endpoint) return;
    state.promptFetching = true;
    try {
      const res = await fetch(endpoint, { cache: 'no-store', headers: { Accept: 'application/json' }, credentials: 'same-origin' });
      if (res.status === 401) { window.location.reload(); return; }
      if (!res.ok) return;
      let data = null; try { data = await res.json(); } catch (_) { return; }
      if (state.selectedKey !== key || !state.conv || !state.conv.live || state.promptBusy) return;
      const next = (data && data.ok && data.prompt && data.prompt.kind === 'ask') ? data.prompt : null;
      applyPrompt(key, next);
    } catch (_) { /* transient; next poll retries */ }
    finally { state.promptFetching = false; }
  }
  function ensurePromptPoll(soon) {
    const conv = state.conv, key = state.selectedKey;
    if (!conv || !key || !promptPollable(conv)) { clearTimeout(poll.promptTimer); poll.promptTimer = null; return; }
    if (soon == null && poll.promptTimer) return;
    clearTimeout(poll.promptTimer);
    const delay = typeof soon === 'number' ? soon : (state.prompt ? 1300 : (conv.source === 'win' ? 1700 : 1200));
    poll.promptTimer = setTimeout(async () => {
      poll.promptTimer = null;
      if (state.selectedKey !== key || !state.conv) return;
      if (document.hidden) { ensurePromptPoll(); return; }
      if (!promptPollable(state.conv)) return;
      if (!state.promptBusy) await refreshPrompt(key);
      ensurePromptPoll();
    }, delay);
  }
  async function answerPromptAction(action, index = null) {
    const conv = state.conv, key = state.selectedKey, p = state.prompt;
    if (!conv || !p || state.promptKey !== key || !promptPollable(conv) || state.promptBusy) return { ok: false, code: 'not_ready', message: '这道题现在已经不能在这里作答了。' };
    if (!['select', 'toggle', 'submit', 'cancel'].includes(action)) return { ok: false, code: 'bad_action', message: '这一步没有被接受。' };
    if ((action === 'select' || action === 'toggle') && !p.options.some(o => Number(o.index) === Number(index))) return { ok: false, code: 'bad_option', message: promptErrorCopy('bad_option') };
    if (action === 'submit' && !(p.multiSelect && p.submit)) return { ok: false, code: 'bad_action', message: '这一步没有被接受。' };
    state.promptBusy = true; state.promptNotice = null; renderAskPanel(); syncDockHeight();
    const endpoint = conv.source === 'mac'
      ? `/api/conversation/mac/${enc(conv.id)}/answer`
      : `/api/conversation/win/${enc(conv.kind)}/${enc(conv.id)}/answer`;
    let res = null, data = null;
    try {
      res = await fetch(endpoint, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Claude-Desk': 'send' },
        body: JSON.stringify({ action, index: index == null ? null : Number(index), fingerprint: p.fingerprint }),
      });
      if (res.status === 401) { window.location.reload(); return { ok: false, code: 'unauthorized' }; }
      try { data = await res.json(); } catch (_) {}
    } catch (_) {
      if (key === state.selectedKey && state.conv) {
        state.promptBusy = false; state.promptNotice = '网络中断，选择可能没有送达。请看一眼窗口状态再决定是否重试。'; renderAskPanel(); syncDockHeight(); ensurePromptPoll(900);
      }
      return { ok: false, code: 'network', message: '网络中断，选择可能没有送达。请看一眼窗口状态再决定是否重试。' };
    }
    if (key !== state.selectedKey || !state.conv) return { ok: false, code: 'switched' };
    state.promptBusy = false;
    if (res.ok && data && data.ok) {
      state.promptNotice = null;
      if (action === 'cancel') state.promptCancelAt = Date.now();
      applyPrompt(key, data.prompt || null);
      schedulePoll(450);
      ensurePromptPoll(420);
      return { ok: true, prompt: data.prompt || null };
    }
    const code = (data && data.error) || ('http_' + (res ? res.status : 'network'));
    const msg = promptErrorCopy(code);
    if (code === 'prompt_changed' || code === 'prompt_gone') {
      state.promptNotice = msg;
      await refreshPrompt(key);
      if (key === state.selectedKey) {
        if (state.prompt) { state.promptNotice = msg; renderAskPanel(); syncDockHeight(); } else toast(msg, false);
      }
      ensurePromptPoll(500);
      return { ok: false, code, message: msg };
    }
    state.promptNotice = msg; renderAskPanel(); syncDockHeight();
    if (code === 'prompt_unknown_cursor' || code === 'window_write_failed') ensurePromptPoll(500);
    return { ok: false, code, message: msg };
  }
  // Called whenever the visible conversation changes; polling never overwrites a draft.
  function syncComposer() {
    const show = canWrite(state.conv) && !el.reader.hidden;
    el.composerDock.hidden = !show;
    syncVoiceButtons();
    if (!show) { renderAskPanel(); syncDockHeight(); return; }
    const draft = state.drafts.get(state.selectedKey) || '';
    if (el.composerInput.value !== draft) el.composerInput.value = draft;
    const waiting = !!state.prompt && state.prompt.kind === 'ask';
    el.composerInput.placeholder = waiting ? '请先在上方作答，或跳过后再输入…' : `给${targetLabel(state.conv)}发指令…`;
    el.composerInput.setAttribute('aria-label', `给「${state.conv.title || '当前会话'}」发指令`);
    autosizeComposer();
    renderAskPanel();
    updateComposerChrome();
    syncDockHeight();
  }
  function outboxErrorCopy(code) {
    switch (code) {
      case 'service_restarted': return '重启前这条消息可能已经送进窗口，也可能没有。为避免重复发送，没有自动重试；请先确认窗口里的结果，再决定是否重发。';
      case 'timeout': return '窗口在限定时间内没有处理完这一轮；消息不会重复投递。';
      case 'no_result': return '窗口没有产生新的回复，本轮可能没有完成。';
      case 'terminated': return '窗口已关闭，本轮没有完成。';
      case 'unmanaged_window': return '这个窗口目前无法定向写入；只支持受管窗口，或 Terminal 中保持打开的原始终端。';
      case 'window_closed': return '窗口已经关闭，消息没有送达。';
      case 'window_busy': return '窗口正忙，请稍后重试。原文还在，可以放回输入框。';
      case 'window_write_failed': case 'window_failed': return '没能把文字写进 Mac 窗口，请确认窗口仍在运行。';
      case 'window_unavailable': return 'Mac 窗口服务暂时没有响应，请稍后重试。';
      case 'window_start_timeout': return 'Mac 窗口启动超时，没能接着处理这条消息。';
      case 'window_exited': return 'Mac 窗口进程启动后意外退出了。';
      case 'window_exists': return '这个会话已经有一个受管窗口在运行。';
      case 'cwd_not_allowed': return '工作目录尚未被 Claude Code 信任，无法在这个目录启动窗口。';
      case 'cwd_missing': return '会话所在的工作目录已不存在，无法打开窗口。';
      case 'remote_unavailable': return '暂时联系不上 Windows 工作站，消息还在队列里等待重试。';
      case 'remote_timeout': return 'Windows 窗口响应超时，本轮没有确认完成。';
      case 'remote_auth_expired': return 'Windows 桥的登录已过期，需要续期后才能发送。';
      case 'remote_error': case 'remote_send_rejected': return 'Windows 桥没有接受这条指令，本轮没有送达。';
      case 'not_found': return '找不到这个会话，消息没有送达。';
      case 'read_only_session': return '这是自动探测会话，只能阅读，不能发送。';
      case 'invalid_characters': return '消息里有终端控制字符（例如 ESC），不能直接输入交互窗口。原文还在，可以放回输入框修改。';
      default: return '这一轮没有成功完成。';
    }
  }
  function interruptCap(conv) {
    const cap = conv && conv.control && conv.control.interrupt;
    return cap && cap.available ? cap : null;
  }
  function windowBusyNow(conv) {
    if (!conv || !conv.live) return false;
    const s = statusKey(conv);
    return s === 'busy' || s === 'waiting';
  }
  function controlBtn(action, label, { variant = '', disabled = false, title = '', jobId = null } = {}) {
    return `<button type="button" class="status-action control${variant ? ' ' + variant : ''}" data-composer-action="${action}"${jobId ? ` data-job-id="${esc(jobId)}"` : ''}${disabled ? ' disabled' : ''}${title ? ` title="${esc(title)}"` : ''}>${esc(label)}</button>`;
  }
  // Text that was recalled while undelivered, or interrupted by pause, is no longer in the window's queue.
  // Keep it for this conversation on this device (httpOnly cookie auth means only the owner's browser holds it).
  function keepRestorable(key, text) {
    const t = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
    if (!t.trim()) return false;
    const list = state.restorable.get(key) || [];
    list.push(t); state.restorable.set(key, list);
    saveRestorableNow();
    return true;
  }
  function restoreControlTexts(key, { focus = true } = {}) {
    const list = state.restorable.get(key);
    if (!list || !list.length || key !== state.selectedKey || !canWrite(state.conv)) return false;
    if (state.prompt && state.prompt.kind === 'ask') return false;
    // Never overwrite something the person is typing; the original stays available until the draft is empty.
    if ((state.drafts.get(key) || '').trim() || (el.composerInput && el.composerInput.value || '').trim()) return false;
    const text = list.join('\n\n');
    state.restorable.delete(key); saveRestorableNow();
    state.notices.delete(key);
    rememberDraft(key, text); flushDraftsNow();
    el.composerInput.value = text;
    autosizeComposer(); updateComposerChrome(); syncDockHeight();
    if (focus) {
      el.composerInput.focus();
      try { const end = el.composerInput.value.length; el.composerInput.setSelectionRange(end, end); } catch (_) {}
    }
    return true;
  }
  function tryAutoRestore(key) {
    if (key !== state.selectedKey || state.sendingKey === key || state.controls.has(key)) return false;
    return restoreControlTexts(key, { focus: false });
  }
  function controlErrorCopy(action, code) {
    if (code === 'service_stopping') return '服务正在重启，请稍后再试。原文和窗口都没有受影响。';
    if (action === 'recall') {
      switch (code) {
        case 'already_delivered': return '这条已经送进窗口，撤不回来了。要停下正在跑的这一轮，请点旁边的「暂停」。';
        case 'nothing_to_recall': return '没有可撤回的消息了。';
        case 'not_recallable': return '这条已经在处理或已经结束，撤不回来了。';
        case 'not_found': return '找不到这条待发消息，它可能已经发出或被撤回。';
        case 'bad_job_id': return '没能识别要撤回的是哪一条，请刷新后再试。';
        default: return '没能撤回这条待发消息，原文仍保留在队列里或窗口里。';
      }
    }
    if (action === 'resume') {
      if (code === 'not_found') return '找不到这个会话，暂存的消息还在服务里。';
      return '暂时没能继续发送，暂存的消息没有被丢掉，请稍后重试。';
    }
    switch (code) {
      case 'not_running': return '窗口现在已经没有在跑这一轮了，不需要暂停。';
      case 'window_closed': return '窗口已经关闭，没能发送暂停。';
      case 'unmanaged_window': return '这个窗口不是受支持的受管窗口或直连终端，没法从手机暂停。';
      case 'read_only_session': return '这是自动探测会话，只能阅读，不能中断。';
      case 'window_unavailable': return 'Mac 窗口服务暂时联系不上，没能暂停。';
      case 'window_interrupt_timeout': return 'DeepSeek 窗口没有及时回应暂停请求，请稍后看窗口状态再决定是否重试。';
      case 'window_write_failed': return '暂停信号没能送进窗口，任务可能还在运行，请稍后重试。';
      case 'interrupt_unsupported': return '这个窗口没有提供远程中断的通道，暂时只能到电脑前暂停。';
      case 'prompt_waiting': return '窗口正在等你回答选择题，请先作答或跳过这题。';
      case 'remote_unavailable': case 'remote_unreachable': return '暂时联系不上 Windows 工作站，没能发送暂停，请稍后重试。';
      case 'remote_auth_expired': return 'Windows 桥的登录已过期，没能发送暂停。';
      case 'remote_timeout': return 'Windows 桥响应超时，没有确认已经暂停；请稍后看窗口状态。';
      case 'remote_error': case 'bad_kind': case 'bad_keys': return 'Windows 桥没有接受暂停请求，请稍后重试。';
      case 'not_found': return '找不到这个会话，没能暂停。';
      default: return '没能暂停这一轮，任务可能还在运行；请稍后看窗口状态再试。';
    }
  }
  async function runComposerControl(action, jobId = null, { forEdit = false } = {}) {
    const conv = state.conv, key = state.selectedKey;
    const allowed = ['interrupt', 'resume', 'recall', 'recall-all', 'recall-item'];
    if (!conv || !key || state.controls.has(key) || !canWrite(conv) || !allowed.includes(action)) return;
    if (action === 'interrupt' && !interruptCap(conv)) return;
    // A plain "recall" without a named target is deliberately not offered from the composer any more.
    if (action === 'recall') { if (typeof jobId !== 'string' || !jobId) return; action = 'recall-item'; }
    if (action === 'recall-item' && (typeof jobId !== 'string' || !jobId)) return;
    const wire = action === 'recall-all' || action === 'recall-item' ? 'recall' : action;
    const token = action === 'recall-item' ? `recall-item:${jobId}` : action;
    const prefix = conv.source === 'mac' ? `/api/conversation/mac/${enc(conv.id)}` : `/api/conversation/win/${enc(conv.kind)}/${enc(conv.id)}`;
    const payload = action === 'recall-all' ? { all: true } : action === 'recall-item' ? { id: jobId } : {};
    state.controls.set(key, token); state.notices.delete(key);
    updateComposerChrome(); syncDockHeight();
    let res = null, data = null;
    try {
      res = await fetch(`${prefix}/${wire}`, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Claude-Desk': 'send' },
        body: JSON.stringify(payload),
      });
      if (res.status === 401) { window.location.reload(); return; }
      try { data = await res.json(); } catch (_) {}
    } catch (_) {
      if (state.controls.get(key) === token) state.controls.delete(key);
      setComposerNotice(key, { tone: 'warn', kind: 'control', text: wire === 'recall' ? '网络中断，撤回结果未确认。请稍候看队列，再决定是否重试；不要重复操作。' : wire === 'resume' ? '网络中断，恢复结果未确认；请稍候看暂存消息是否已经发出，不要重复操作。' : '网络中断，暂停结果未确认。请稍候看窗口是否已经停下，再决定是否重试。' });
      schedulePoll(450);
      return;
    }
    if (state.controls.get(key) === token) state.controls.delete(key);
    if (!res || !res.ok || !data || !data.ok) {
      const code = (data && data.error) || (res ? 'http_' + res.status : 'network');
      setComposerNotice(key, { tone: code === 'already_delivered' || code === 'not_running' || code === 'nothing_to_recall' ? 'warn' : 'error', kind: 'control', text: controlErrorCopy(wire, code) });
      if (code === 'already_delivered' || code === 'nothing_to_recall' || code === 'not_running' || code === 'window_closed') { clearTimeout(poll.timer); schedulePoll(180); }
      return;
    }
    if (key === state.selectedKey && data.queue !== undefined) updateQueue(key, data.queue);
    if (wire === 'interrupt') {
      if (data.paused && data.paused.text) keepRestorable(key, data.paused.text);
      if (data.paused && data.paused.id && L && L.consumeSubmitted(state.submitted, key, data.paused.id)) saveSubmittedNow();
      if (key === state.selectedKey) updateOutbox(key, data.outbox == null ? null : data.outbox);
      const filled = tryAutoRestore(key);
      if (!data.outbox) setComposerNotice(key, { tone: 'ok', kind: 'control', text: filled ? '已暂停这一轮，原文已放回输入框。' : '已向窗口发送暂停，当前这一轮已中断。' });
    } else if (wire === 'recall') {
      // Withdrawal removes messages from the queue. A plain withdraw keeps the text behind an explicit restore
      // button (never pushed into an empty composer); "取回编辑" is the explicit request to put this one item in the composer.
      const taken = action === 'recall-all' ? (Array.isArray(data.recalled) ? data.recalled : []) : (data.recalled && typeof data.recalled.text === 'string' ? [data.recalled] : []);
      // A withdrawn job will never report an outcome again. Its text is now safely in the draft or 放回原文, so drop
      // only that job's pending-copy snapshot instead of letting recalled jobs crowd out still-unconfirmed ones.
      if (L) {
        let dropped = false;
        for (const item of taken) if (item && typeof item.id === 'string' && L.consumeSubmitted(state.submitted, key, item.id)) dropped = true;
        if (dropped) saveSubmittedNow();
      }
      const edited = forEdit && action === 'recall-item' && taken.length === 1 && typeof taken[0].text === 'string' ? taken[0].text : null;
      if (edited != null && L) {
        const placed = L.placeForEdit({ draft: state.drafts.get(key) || '', restorable: state.restorable.get(key) || [], text: edited });
        if (placed.mode === 'editing') {
          // Older originals stay in 放回原文 while the composer holds this one; once the draft is cleared they are still available.
          state.notices.delete(key);
          rememberDraft(key, placed.draft); flushDraftsNow();
          if (key === state.selectedKey) {
            el.composerInput.value = placed.draft; autosizeComposer();
            try { el.composerInput.focus({ preventScroll: true }); const end = el.composerInput.value.length; el.composerInput.setSelectionRange(end, end); } catch (_) {}
          }
          toast('已取回输入框，改好后再由你发送');
        } else if (placed.mode === 'kept') {
          state.restorable.set(key, placed.restorable); saveRestorableNow();
          toast('输入框里已有草稿，取回的原文先留在「放回原文」里', false);
        }
      } else {
        for (const item of taken) if (typeof item.text === 'string') keepRestorable(key, item.text);
      }
      if (key === state.selectedKey && data.outbox !== undefined) updateOutbox(key, data.outbox);
    } else if (wire === 'resume') {
      if (key === state.selectedKey && data.outbox !== undefined) updateOutbox(key, data.outbox);
    }
    if (key === state.selectedKey) {
      updateComposerChrome(); syncDockHeight(); schedulePoll(220);
    } else schedulePoll();
  }
  /** Reflect the owner-visible, still-active queue for this conversation. Text is shown only to the logged-in page. */
  function updateQueue(key, next) {
    if (key !== state.selectedKey || !state.conv) return;
    const list = Array.isArray(next) ? next : [];
    const before = JSON.stringify(state.conv.queue || []);
    state.conv.queue = list;
    renderQueue();
    if (before !== JSON.stringify(list)) syncDockHeight();
  }
  function renderQueue() {
    const box = el.queueBox, conv = state.conv;
    if (!box) return;
    if (!conv || el.composerDock.hidden || !conv.control) { box.hidden = true; box._cadHtml = ''; return; }
    const key = state.selectedKey;
    const items = Array.isArray(conv.queue) ? conv.queue : [];
    const count = items.length;
    const explicit = state.queueOpen.has(key) ? state.queueOpen.get(key) : null;
    const open = explicit === null ? count > 0 : explicit;
    const busy = state.controls.get(key) || null;
    const parked = items.filter(it => it.held).length;
    const running = items.filter(it => !it.held && it.state === 'running').length;
    const waiting = items.filter(it => !it.held && (it.state === 'queued' || it.state === 'waiting')).length;
    const parts = [];
    if (running) parts.push(`${running} 条处理中`);
    if (waiting) parts.push(`${waiting} 条待发`);
    if (parked) parts.push(`${parked} 条暂停暂存`);
    const summary = count ? parts.join(' · ') || `${count} 条消息` : '空 · 没有待发消息';
    const anyRecall = items.some(it => it.canRecall);
    let body = '';
    if (open) {
      let inner = '';
      if (count) {
        inner = `<ol class="queue-list" id="queueList" aria-label="本会话仍在队列中的消息">` + items.map((it, i) => {
          const held = !!it.held;
          let label = '排队待发', cls = '';
          if (held) { label = '已暂停 · 暂存'; cls = ' parked'; }
          else if (it.state === 'running') { label = it.canRecall ? '正在送入窗口' : '正在处理 · 已送进窗口'; cls = it.canRecall ? '' : ' delivered'; }
          else if (it.state === 'waiting') label = '等待窗口空闲';
          else if (!running && !waiting) label = '待发';
          const itemToken = `recall-item:${it.id}`;
          const working = busy === itemToken;
          const canRecall = it.canRecall === true;
          const action = canRecall ? `<div class="queue-item-foot"><button type="button" class="queue-item-edit" data-queue-action="recall-edit" data-job-id="${esc(it.id)}"${busy ? ' disabled' : ''} title="把这条还没送进窗口的消息取回输入框，改好后再由你发送">${working ? '取回中…' : '取回编辑'}</button><button type="button" class="queue-item-recall" data-queue-action="recall" data-job-id="${esc(it.id)}"${busy ? ' disabled' : ''}>${working ? '处理中…' : '撤回'}</button></div>` : '';
          return `<li class="queue-item${cls}" data-job-id="${esc(it.id)}"><div class="queue-item-head"><span class="queue-index" aria-hidden="true">${i + 1}</span><span class="queue-state">${label}</span>${it.createdAt ? `<span class="queue-time">${esc(formatHM(it.createdAt))}</span>` : ''}</div><p class="queue-text">${esc(it.text)}</p>${action}</li>`;
        }).join('') + `</ol>`;
      } else {
        inner = '<p class="queue-empty">当前没有等待发送的消息。已经送进窗口的那一轮，请点下方状态区的「暂停」。</p>';
      }
      let foot = '';
      if (parked > 0 || anyRecall) {
        const resume = parked > 0 ? `<button type="button" class="queue-resume" data-queue-action="resume"${busy ? ' disabled' : ''}>${busy === 'resume' ? '正在继续…' : '继续发送暂存'}</button>` : '';
        const recallAll = anyRecall ? `<button type="button" class="queue-all-recall" data-queue-action="recall-all"${busy ? ' disabled' : ''}>${busy === 'recall-all' ? '撤回中…' : '全部撤回'}</button>` : '';
        foot = `<div class="queue-foot"><span class="queue-hint">只动还没送进窗口的消息。「取回编辑」会把原文放回输入框，改好后再由你发送；「撤回」只移出队列，原文留在状态区可点「放回原文」。暂存消息只点「继续发送暂存」才释放。</span>${resume}${recallAll}</div>`;
      }
      body = `<div class="queue-panel" id="queuePanel" role="region" aria-label="本会话队列消息">${inner}${foot}</div>`;
    }
    const html = `<button type="button" class="queue-toggle" id="queueToggle" data-queue-action="toggle" aria-expanded="${open}" aria-controls="queuePanel"${count ? ` title="查看本会话正在处理、待发和暂存的消息"` : ''}><span class="queue-heading">${IC.list}<span>本会话队列</span></span><span class="queue-summary" id="queueSummary">${esc(summary)}</span>${count ? `<span class="queue-count" id="queueCount" aria-label="${count} 条">${count}</span>` : ''}<span class="queue-chev" aria-hidden="true">${IC.chevron}</span></button>${body}`;
    box.hidden = false;
    box.dataset.open = open ? 'true' : 'false';
    box.dataset.empty = count ? 'false' : 'true';
    if (box._cadHtml !== html) { box.innerHTML = html; box._cadHtml = html; }
  }
  function renderComposerStatus() {
    const status = el.composerStatus;
    if (!status || !state.conv || el.composerDock.hidden) return;
    const conv = state.conv, key = state.selectedKey;
    const notice = state.notices.get(key);
    const o = state.outbox;
    const active = outboxActive(o);
    const held = outboxHeld(o) || (!!o && Number(o.heldCount) > 0);
    const paused = !!o && o.state === 'paused';
    const busyAction = state.controls.get(key) || null;
    const cap = interruptCap(conv);
    // During a rolling deploy an older backend has no control metadata or routes; degrade to plain send/wait instead of showing dead buttons.
    const controlsApi = !!(conv.control && typeof conv.control === 'object');
    const windowBusy = windowBusyNow(conv);
    const locked = !!(state.prompt && state.prompt.kind === 'ask');
    const lost = state.restorable.get(key) || [];
    const draftEmpty = !((state.drafts.get(key) || '').trim() || (el.composerInput && el.composerInput.value || '').trim());
    const who = conv.source === 'win' ? '窗口' : conv.kind === 'ds' ? 'DeepSeek' : 'Claude';
    let tone = 'idle', html = '';
    if (notice) {
      tone = notice.tone || 'error';
      const ic = tone === 'ok' ? IC.check : tone === 'warn' ? IC.clock : IC.info;
      html = `${ic}<span>${esc(notice.text)}</span>`;
    } else if (locked) {
      tone = 'waiting';
      html = `${IC.help}<span>等待你选择 · 回答后 Claude 会自动继续，不需要再发送消息</span>`;
    } else if (active) {
      tone = 'busy';
      if (o.state === 'running') html = `<span class="outbox-spin" aria-hidden="true"></span><span>${who} 正在处理…${o.pending ? ` · 另有 ${Number(o.pending)} 条排队` : ''}${Number(o.heldCount) > 0 ? ` · ${Number(o.heldCount)} 条暂存未发` : ''}</span>`;
      else if (o.state === 'waiting') html = `${IC.clock}<span>${conv.source === 'mac' && !conv.live ? '正在唤起 Mac 窗口' : '窗口正忙'}，空闲后会自动发送${o.pending > 1 ? `（共 ${Number(o.pending)} 条待发）` : ''}</span>`;
      else {
        const n = Number(o.pending) || 1;
        // The server acknowledges a message before the worker writes it into the window, which takes well under a second in
        // a free window. Do not call that moment "queued": only a message that really has to wait gets the queue wording.
        const fresh = state.accepted.get(key);
        const sending = !windowBusy && !!fresh && fresh.id === o.id && Date.now() - fresh.at < 5000;
        html = sending
          ? `<span class="outbox-spin" aria-hidden="true"></span><span>正在发送到窗口…</span>`
          : `${IC.clock}<span>${n > 1 ? '已排队，前面还有 ${n - 1} 条' : '已排队，稍后自动发送'}</span>`;
      }
    } else if (paused) {
      tone = 'warn';
      const n = Number(o.pending) || 0;
      html = n > 0 ? `${IC.stop}<span>已暂停发送 · 另有 ${n} 条暂存未发，点「继续发送」才会发</span>` : `${IC.stop}<span>已暂停 · 本轮已中断，窗口仍在线</span>`;
    } else if (o && o.state === 'done') {
      tone = 'ok'; html = `${IC.check}<span>已送达，窗口已处理完这一轮</span>`;
    } else if (o && o.state === 'error') {
      tone = 'error';
      const saved = L && typeof o.id === 'string' ? L.submittedFor(state.submitted, key, o.id) : null;
      const canRestore = !!(saved && saved.id && saved.id === o.id && !(state.drafts.get(key) || '').trim() && !(el.composerInput && el.composerInput.value || '').trim());
      html = `${IC.info}<span>${esc(outboxErrorCopy(o.error))}${canRestore ? '原文还在，可以放回输入框重试。' : ''}</span>${canRestore ? '<button type="button" class="status-action" data-composer-action="restore">放回输入框</button>' : ''}`;
    } else if (o && o.state === 'recalled') {
      tone = 'ok'; html = `${IC.check}<span>已撤回 · 没送进窗口的消息已经移出队列，不会发出</span>`;
    } else if (windowBusy) {
      tone = 'busy';
      html = `<span class="outbox-spin" aria-hidden="true"></span><span>${who} 正在处理…</span>`;
    } else {
      const direct = conv.source === 'mac' && conv.write && conv.write.direct;
      const hint = isCoarsePointer() ? (conv.source === 'win' ? '发送后直接输入 Windows 上正在运行的窗口' : direct ? '发送后直接写进这台 Mac 原来的 Terminal 窗口' : conv.live ? `发送后直接输入这台 Mac 上已打开的${conv.kind === 'ds' ? ' DeepSeek 终端' : '窗口'}` : `发送时会先在这台 Mac 上打开${conv.kind === 'ds' ? ' DeepSeek 受管终端' : '受管窗口'}`) : 'Enter 发送 · Shift + Enter 换行';
      html = `<span>${hint}</span>`;
    }
    const actions = [];
    const add = (action, label, opts = {}) => actions.push(controlBtn(action, busyAction === action ? opts.busyLabel || label : label, { ...opts, disabled: !!busyAction || !!opts.disabled }));
    if (controlsApi && (active || held)) {
      if (held) add('resume', '继续发送', { variant: 'go', busyLabel: '正在继续…', title: '释放暂存的排队消息，按原顺序继续发送' });
      // Never call the id-less "newest undelivered" endpoint here: after pause, a fresh instruction may already be
      // running while older messages are parked. Name the exact item the label promises to withdraw.
      const target = L ? L.recallTarget(conv.queue) : null;
      if (target) add('recall', held ? '撤回暂存' : '撤回待发', { busyLabel: '正在撤回…', jobId: target.id, title: `只撤回这一条还没送进窗口的${target.held ? '暂存' : '待发'}消息：「${clip(target.text, 26)}」。原文会保留，可放回输入框编辑；已送进窗口的撤不回` });
    }
    const canPauseNow = !!cap && (paused ? false : (active ? (o.state === 'running' || windowBusy) : windowBusy));
    if (canPauseNow) add('interrupt', '暂停', { variant: 'danger', busyLabel: '正在暂停…', title: '中断当前这一轮，窗口保留；已中断的原文可以放回输入框' });
    const canRestoreLost = lost.length > 0 && draftEmpty && !locked && !busyAction;
    if (canRestoreLost) add('restore', lost.length > 1 ? `放回原文（${lost.length} 条）` : '放回原文', { title: '把撤回或暂停的原文放回输入框，编辑后再由你决定是否发送' });
    let note = '';
    if (lost.length > 0 && !draftEmpty && !busyAction) note = '<span class="status-note">原文已保留，清空输入框后可放回</span>';
    else if (canPauseNow === false && !paused && (active ? o.state === 'running' : windowBusy) && conv.control && conv.control.interrupt && ['interrupt_unsupported', 'unmanaged_window', 'window_unavailable', 'send_unavailable'].includes(conv.control.interrupt.reason)) {
      note = '<span class="status-note">这个窗口暂时不能从手机暂停</span>';
    }
    const full = html + actions.join('') + note;
    status.dataset.tone = tone;
    if (status._cadHtml !== full) { status.innerHTML = full; status._cadHtml = full; }
  }
  function updateComposerChrome() {
    if (!el.composerInput || el.composerDock.hidden || !canWrite(state.conv)) return;
    const key = state.selectedKey;
    const raw = el.composerInput.value;
    const len = Array.from(raw.trim()).length;
    const max = state.conv.write.maxChars || 32000;
    const over = len > max;
    const locked = !!state.prompt && state.prompt.kind === 'ask';
    el.composerInput.disabled = locked;
    el.composerCount.hidden = len < Math.ceil(max * 0.85);
    el.composerCount.textContent = `${fmtNum(len)} / ${fmtNum(max)}`;
    el.composerCount.dataset.tone = over ? 'over' : 'warn';
    const sending = state.sendingKey === key;
    el.composer.classList.toggle('sending', sending);
    el.composerSend.disabled = locked || sending || !raw.trim() || over;
    el.composerSend.setAttribute('aria-busy', sending ? 'true' : 'false');
    el.composerSend.title = locked ? '请先回答上面的选择' : sending ? '正在发送…' : '发送指令';
    updateDraftIndicator();
    renderComposerStatus();
    renderQueue();
  }
  function setComposerNotice(key, notice) {
    if (notice) state.notices.set(key, notice); else state.notices.delete(key);
    if (key === state.selectedKey && state.conv) { updateComposerChrome(); syncDockHeight(); }
  }
  function onComposerInput() {
    if (!canWrite(state.conv)) return;
    const key = state.selectedKey, raw = el.composerInput.value;
    rememberDraft(key, raw);
    if (state.notices.has(key)) state.notices.delete(key);
    autosizeComposer(); updateComposerChrome(); syncDockHeight();
  }
  function onComposerKeydown(e) {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
    const mod = (e.metaKey || e.ctrlKey) && !e.altKey;
    if (mod) { e.preventDefault(); submitComposer(); return; }
    if (e.shiftKey || e.altKey || isCoarsePointer()) return;
    e.preventDefault(); submitComposer();
  }
  function restoreSubmitted(key, jobId = null) {
    if (!L) return;
    if (state.selectedKey !== key || !canWrite(state.conv)) return;
    if ((state.drafts.get(key) || '').trim()) return;
    const id = typeof jobId === 'string' && jobId ? jobId : (state.outbox && typeof state.outbox.id === 'string' ? state.outbox.id : null);
    const saved = L.submittedFor(state.submitted, key, id);
    if (!saved) return;
    // Consume exactly this job's snapshot; a newer or older unconfirmed turn keeps its own copy.
    if (!L.consumeSubmitted(state.submitted, key, id)) return;
    saveSubmittedNow(); state.notices.delete(key);
    rememberDraft(key, saved.text); flushDraftsNow();
    el.composerInput.value = saved.text; autosizeComposer(); updateComposerChrome(); syncDockHeight();
    el.composerInput.focus();
    try { const end = el.composerInput.value.length; el.composerInput.setSelectionRange(end, end); } catch (_) {}
  }
  function sendErrorCopy(code) {
    switch (code) {
      case 'queue_full': return '待发送的指令已有 8 条，请等前面的处理完再发。原文已保留。';
      case 'message_too_long': return '消息太长，最多 32,000 字。原文已保留。';
      case 'empty_message': case 'invalid_message': return '消息内容为空，没有发送。';
      case 'invalid_characters': return '消息里有终端控制字符（例如 ESC），没有发送。请删除后重试。原文已保留。';
      case 'read_only_session': return '这是自动探测会话，只能查看，不能发送。';
      case 'unmanaged_window': return '这个窗口目前不能从网页定向写入；只支持受管窗口，或 Terminal 中保持打开的原始终端。原文已保留。';
      case 'window_closed': return '这个窗口已经关闭，消息没有发出。';
      case 'window_busy': return '窗口正忙，请稍后再发。原文已保留。';
      case 'prompt_waiting': return '窗口正在等你回答上面的选择题，请先作答，或点「跳过这题」。原文已保留。';
      case 'remote_unavailable': case 'remote_timeout': return '暂时联系不上 Windows 工作站。原文已保留，请稍后再试。';
      case 'remote_auth_expired': return 'Windows 桥的登录已过期，需要续期后才能发送。原文已保留。';
      case 'remote_error': case 'remote_send_rejected': return 'Windows 桥没有接受这条指令。原文已保留，请稍后重试。';
      case 'not_found': return '找不到这个会话，消息没有发出。';
      case 'cwd_missing': case 'cwd_not_allowed': return '工作目录不存在或尚未被信任，消息没有发出。原文已保留。';
      case 'bad_kind': return '这种会话不支持发送指令。';
      case 'service_stopping': case 'send_unavailable': return '发送服务暂时不可用，请稍后再试。原文已保留。';
      case 'body_too_large': return '消息太长，超出了单次发送上限。原文已保留。';
      default: return '消息没有被接受，请稍后重试。原文已保留。';
    }
  }
  // Reflect a server outbox snapshot for the visible conversation. Never stores prompt text in the server.
  function updateOutbox(key, next) {
    if (key !== state.selectedKey || !state.conv) return;
    const prev = state.outbox;
    const nextState = next || null;
    state.outbox = nextState; state.conv.outbox = nextState;
    const accepted = state.accepted.get(key);
    if (accepted && (!nextState || nextState.id !== accepted.id || nextState.state !== 'queued')) state.accepted.delete(key);
    // Once the job named by the old snapshot is no longer reported, its pending copy is stale: active work that moved
    // on finished/failed/was withdrawn, and an older error that has been replaced by newer work can no longer be restored
    // from the status bar. Drop only that job's snapshot. A paused snapshot still names a parked, undelivered job — keep it.
    const prevSuperseded = !!prev && typeof prev.id === 'string' && (!nextState || nextState.id !== prev.id);
    if (L && prevSuperseded && ['queued', 'waiting', 'running', 'error'].includes(prev.state) && L.consumeSubmitted(state.submitted, key, prev.id)) saveSubmittedNow();
    // A final done/recalled outcome names exactly the job it belongs to; clear only that job's snapshot.
    if (nextState && ['done', 'recalled'].includes(nextState.state) && L && L.consumeSubmitted(state.submitted, key, nextState.id)) saveSubmittedNow();
    const wasActive = outboxOngoing(prev), nowActive = outboxOngoing(nextState);
    if (outboxActive(nextState)) { const n = state.notices.get(key); if (n && n.kind === 'uncertain') state.notices.delete(key); }
    renderComposerStatus(); syncDockHeight();
    if (wasActive && !nowActive && nextState) {
      // The worker just closed. Pull once more so the final transcript rows appear even if the version did not move.
      clearTimeout(poll.finalTimer);
      poll.finalTimer = setTimeout(() => {
        if (state.selectedKey !== key || !state.conv) return;
        clearTimeout(poll.timer);
        fetchCurrent({ force: true });
      }, 420);
    }
  }
  async function submitComposer() {
    const conv = state.conv;
    if (!canWrite(conv) || state.loading) return;
    const key = state.selectedKey;
    if (state.sendingKey === key) return;
    const raw = el.composerInput.value;
    const trimmed = raw.trim();
    if (!trimmed) return;
    const max = conv.write.maxChars || 32000;
    const len = Array.from(trimmed).length;
    if (len > max) { setComposerNotice(key, { tone: 'error', kind: 'local', text: `消息太长：最多 ${fmtNum(max)} 字，当前 ${fmtNum(len)} 字。` }); return; }
    state.sendingKey = key; state.notices.delete(key);
    updateComposerChrome(); syncDockHeight();
    let res = null, data = null;
    const endpoint = conv.source === 'mac' ? `/api/conversation/mac/${enc(conv.id)}/messages` : `/api/conversation/win/${enc(conv.kind)}/${enc(conv.id)}/messages`;
    try {
      res = await fetch(endpoint, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Claude-Desk': 'send' },
        body: JSON.stringify({ message: raw }),
      });
      if (res.status === 401) { window.location.reload(); return; }
      try { data = await res.json(); } catch (_) {}
    } catch (_) {
      if (state.sendingKey === key) state.sendingKey = null;
      setComposerNotice(key, { tone: 'warn', kind: 'uncertain', text: '网络中断，消息可能没有发出。请刷新会话确认，再决定是否重试。' });
      return;
    }
    if (state.sendingKey === key) state.sendingKey = null;
    if (!res || !res.ok || !data || !data.ok || !data.outbox) {
      const code = (data && data.error) || (res ? `http_${res.status}` : 'network');
      setComposerNotice(key, { tone: 'error', kind: 'submit', text: sendErrorCopy(code) });
      return;
    }
    // Accepted. Clear only the snapshot that was sent; text typed while the request was in flight is kept.
    if ((state.drafts.get(key) || '') === raw || !(state.drafts.get(key) || '').trim()) {
      rememberDraft(key, '');
      if (state.selectedKey === key) { el.composerInput.value = ''; autosizeComposer(); }
    }
    flushDraftsNow(); // the accepted text is no longer an unsent draft
    // data.outbox.id can be an older turn that is still running; enqueuedId names the job this request just accepted.
    const acceptedId = typeof data.outbox.enqueuedId === 'string' && data.outbox.enqueuedId ? data.outbox.enqueuedId : data.outbox.id;
    if (L && typeof acceptedId === 'string' && acceptedId) L.rememberSubmitted(state.submitted, key, { id: acceptedId, text: trimmed.replace(/\r\n?/g, '\n') });
    if (typeof acceptedId === 'string' && acceptedId) {
      state.accepted.set(key, { id: acceptedId, at: Date.now() });
      // If the message really has to wait, the honest queue wording takes over without waiting for the next poll.
      setTimeout(() => { const a = state.accepted.get(key); if (a && a.id === acceptedId && state.selectedKey === key) { renderComposerStatus(); syncDockHeight(); } }, 5200);
    }
    saveSubmittedNow(); // kept per job id (also across reloads) until that turn is confirmed done or restored on error
    state.notices.delete(key);
    if (state.selectedKey === key && state.conv === conv) {
      updateOutbox(key, data.outbox);
      updateComposerChrome(); syncDockHeight();
      clearTimeout(poll.finalTimer);
      el.stage.scrollTop = el.stage.scrollHeight; hideFloat();
      schedulePoll(450);
    }
  }

  // ───────────────────────────── lightbox ─────────────────────────────
  function openLightbox(src, alt) {
    state.lightboxReturn = document.activeElement;
    el.lightboxImg.src = src; el.lightboxImg.alt = alt || '图片'; el.lightboxCap.textContent = alt || '';
    el.lightbox.hidden = false; el.lightboxClose.focus({ preventScroll: true });
  }
  function closeLightbox() {
    if (el.lightbox.hidden) return;
    el.lightbox.hidden = true; el.lightboxImg.removeAttribute('src');
    if (state.lightboxReturn && state.lightboxReturn.focus) { try { state.lightboxReturn.focus({ preventScroll: true }); } catch (_) {} }
  }

  // ───────────────────────────── new window dialog ─────────────────────────────
  const NW_KINDS = {
    cc: { label: 'Claude Code', mark: 'CC', note: '完全接管 · 免审批' },
    ds: { label: 'DeepSeek', mark: 'DS', note: '--yolo 自动批准' },
  };
  function newWindowErrorCopy(code) {
    switch (code) {
      case 'http_504': case 'http_524': return '公网隧道等待电脑响应超时，没有拿到窗口结果。请先刷新会话列表确认窗口是否已打开，再决定是否重试。';
      case 'http_502': return '公网网关没有收到电脑的响应。请稍等片刻，先刷新会话列表确认窗口状态。';
      case 'cwd_not_allowed': return '这个目录尚未被 Claude Code 信任，或不在 Windows 桥的允许列表里。Mac 请先在电脑的 Terminal 中进入该目录运行 claude 并确认信任，然后刷新页面。';
      case 'cwd_invalid': return 'Windows 上找不到或不能使用这个工作目录，请换一个目录再试。';
      case 'cwd_missing': return '这个工作目录已不存在，请换一个目录。';
      case 'cwd_required': return '请选择一个有效的工作目录。';
      case 'window_exists': return '这个会话已经有受管窗口在运行，直接打开它就好。';
      case 'window_spawn_failed': case 'window_failed': return 'Mac 没能启动这个终端窗口，请稍后再试。';
      case 'window_unavailable': case 'launch_unavailable': return '这台 Mac 上对应的终端暂时不可用，请确认安装和模型网关配置后再试。';
      case 'window_start_timeout': return '窗口启动超时，没有注册成功。请稍后重试。';
      case 'launch_failed': return 'Windows 没能启动这个窗口。请确认工作站在线、对应 CLI 能正常打开，然后再试。';
      case 'launch_unavailable': case 'remote_degraded': return 'Windows 桥目前没有提供新建这种窗口的完整能力，可能需要更新或重新登录桥接服务。';
      case 'no_workspace': return 'Windows 桥没有返回任何可用的工作目录，暂时无法新建窗口。';
      case 'remote_unavailable': return '暂时联系不上 Windows 桥，或桥接登录需要续期。请稍后再试。';
      case 'remote_auth_expired': return 'Windows 桥的登录已过期，需要续期后才能新建窗口。';
      case 'remote_timeout': return 'Windows 窗口启动等待超时；它可能仍在启动，请先看会话列表，再决定是否重试。';
      case 'remote_unreachable': return '暂时联系不上 Windows 工作站，请检查隧道后再试。';
      case 'bad_kind': return '这种会话类型暂不支持在电脑上新建窗口。';
      case 'body_too_large': return '请求内容过长，请刷新页面后重试。';
      case 'bad_session_id': return '会话标识无效，请再试一次。';
      case 'service_stopping': case 'send_unavailable': return '窗口服务暂时不可用，请稍后再试。';
      case 'unauthorized': return '登录状态已失效，请刷新页面重新登录。';
      default: return '没能打开新窗口，请检查电脑上的服务后再试。';
    }
  }
  function nwLaunchInfo(machine) {
    const all = (state.overview && state.overview.launch) || {};
    if (machine === 'win') return all.win || { available: false, kinds: [], workspaces: [], reason: 'native_window_creation_unavailable' };
    return all.mac || { available: false, workspaces: [] };
  }
  function nwWinUnavailableText(launch) {
    switch (launch && launch.reason) {
      case 'remote_unavailable': return '暂时联系不上 Windows 桥，或桥接登录需要续期。Mac 上的服务不受影响。';
      case 'remote_degraded': return 'Windows 桥返回的信息不完整，稍后会自动重新同步。';
      case 'no_workspace': return 'Windows 桥没有返回任何可用的工作目录，暂时无法新建窗口。';
      default: return '当前 Windows 桥没有提供新建原生 Claude Code / DeepSeek 窗口的能力，可能仍是旧版本。';
    }
  }
  function nwWinShortNote(launch) {
    switch (launch && launch.reason) {
      case 'remote_unavailable': return '联系不上 Windows 桥或需要续期';
      case 'remote_degraded': return 'Windows 桥返回的信息不完整';
      case 'no_workspace': return 'Windows 没有可用的工作目录';
      default: return '当前 Windows 桥未提供新建窗口能力';
    }
  }
  function renderNewWindowForm({ resetError = true } = {}) {
    const mac = nwLaunchInfo('mac'), win = nwLaunchInfo('win');
    const macWs = Array.isArray(mac.workspaces) ? mac.workspaces : [];
    const winWs = Array.isArray(win.workspaces) ? win.workspaces : [];
    const macKinds = (Array.isArray(mac.kinds) ? mac.kinds : ['cc']).filter(k => NW_KINDS[k]);
    const winKinds = (Array.isArray(win.kinds) ? win.kinds : []).filter(k => NW_KINDS[k]);
    const macOk = !!mac.available && macWs.length > 0 && macKinds.length > 0, winOk = !!win.available && winWs.length > 0 && winKinds.length > 0;
    // Prefer the last explicit choice; if that workstation is unavailable, fall back to one that can launch.
    if (state.newWindowMachine !== 'mac' && state.newWindowMachine !== 'win') state.newWindowMachine = macOk ? 'mac' : (winOk ? 'win' : 'mac');
    if (state.newWindowMachine === 'mac' && !macOk && winOk) state.newWindowMachine = 'win';
    else if (state.newWindowMachine === 'win' && !winOk && macOk) state.newWindowMachine = 'mac';
    const machine = state.newWindowMachine;
    const availableKinds = machine === 'win' ? winKinds : macKinds;
    if (!availableKinds.includes(state.newWindowKind)) state.newWindowKind = availableKinds.includes('cc') ? 'cc' : (availableKinds[0] || 'cc');
    const kind = state.newWindowKind;
    const list = machine === 'win' ? winWs : macWs;
    const can = machine === 'win' ? winOk : macOk;

    el.nwMachineMac.classList.toggle('is-active', machine === 'mac'); el.nwMachineMac.setAttribute('aria-checked', String(machine === 'mac')); el.nwMachineMac.setAttribute('aria-disabled', String(!macOk));
    el.nwMachineWin.classList.toggle('is-active', machine === 'win'); el.nwMachineWin.setAttribute('aria-checked', String(machine === 'win')); el.nwMachineWin.setAttribute('aria-disabled', String(!winOk));
    el.nwMacBadge.hidden = macOk; el.nwMacNote.textContent = macOk ? (macKinds.includes('ds') ? 'Claude Code / DeepSeek · 全权限' : '完全接管 · 新窗口免逐项审批') : '还未授权任何工作目录';
    el.nwWinBadge.hidden = winOk; el.nwWinNote.textContent = winOk ? 'Claude Code 完全接管 · DeepSeek 自动批准' : nwWinShortNote(win);

    // Windows has always offered CC/DS. On this Mac the selector appears only
    // when the DeepSeek terminal is actually installed alongside Claude Code.
    const showKinds = machine === 'win' ? winOk : (macOk && macKinds.length > 1);
    el.nwKindsWrap.hidden = !showKinds;
    if (showKinds) {
      el.nwKinds.innerHTML = availableKinds.map(k => {
        const meta = NW_KINDS[k], on = k === kind;
        const note = k === 'ds' ? (machine === 'mac' ? 'DeepSeek Harness · 全权限' : '--yolo 自动批准') : meta.note;
        return `<button type="button" class="nw-kind${on ? ' is-active' : ''}" data-kind="${k}" role="radio" aria-checked="${on}"><span class="nw-kind-ic ${k}" aria-hidden="true">${meta.mark}</span><span><strong>${meta.label}</strong><small>${note}</small></span></button>`;
      }).join('');
    } else el.nwKinds.innerHTML = '';

    const prev = el.nwCwd.value;
    el.nwCwd.innerHTML = list.map(w => `<option value="${esc(w.path)}">${esc(w.name)} · ${esc(prettyPath(w.path))}</option>`).join('');
    if (prev && list.some(w => w.path === prev)) el.nwCwd.value = prev;
    el.nwCwd.disabled = !list.length || state.newWindowBusy;

    el.nwCreate.disabled = !can || !list.length || state.newWindowBusy;
    el.nwCreate.classList.toggle('busy', state.newWindowBusy);
    const idleLabel = machine === 'win' ? (kind === 'ds' ? '在 Windows 打开 DeepSeek' : '在 Windows 打开 Claude') : (kind === 'ds' ? '在 Mac 上打开 DeepSeek' : '在 Mac 上打开窗口');
    $('.nw-create-label', el.nwCreate).textContent = state.newWindowBusy ? (machine === 'win' ? '正在 Windows 上启动…' : '正在打开窗口…') : idleLabel;

    let hint, tone = 'idle';
    if (machine === 'win') {
      if (can && kind === 'ds') hint = '会在 Windows 上打开一个真实的 DeepSeek 原生终端窗口，沿用 --yolo 自动批准模式；启动通常需要几秒。';
      else if (can) { hint = '会在 Windows 上打开官方 Claude Code 原生窗口，并以「完全接管」免审批模式启动：它可以不经逐项确认运行命令、修改或删除文件、访问网络。'; tone = 'warn'; }
      else { hint = nwWinUnavailableText(win); tone = 'warn'; }
    } else if (can && kind === 'ds') {
      hint = '会在 Mac 上打开 DeepSeek Harness 交互终端，使用已配置的模型网关（deepseek1214，deepseek-v4-1-flash-261214），并以「全权限免审批」启动：它可以不经逐项确认运行命令、修改或删除文件、访问网络。已打开的窗口不受影响。'; tone = 'warn';
    } else if (can) { hint = '会在 Mac 上打开官方 Claude Code 原生窗口，并以「完全接管」免审批模式启动：它可以不经逐项确认运行命令、修改或删除文件、访问网络。已打开的原窗口不受影响。'; tone = 'warn'; }
    else { hint = '这台 Mac 还没有已信任的工作目录。请先在电脑的 Terminal 进入项目目录运行 claude，选择信任后再回来刷新；未确认的目录不会自动启动。'; tone = 'warn'; }
    el.nwHint.textContent = hint; el.nwHint.dataset.tone = tone;
    if (resetError) { el.nwError.hidden = true; el.nwError.textContent = ''; }
  }
  function showNewWindowError(text) { el.nwError.textContent = text; el.nwError.hidden = false; }
  function selectNewWindowMachine(machine) {
    if (state.newWindowBusy) return;
    if (machine === 'win') {
      const win = nwLaunchInfo('win'), kinds = (Array.isArray(win.kinds) ? win.kinds : []).filter(k => NW_KINDS[k]), ws = Array.isArray(win.workspaces) ? win.workspaces : [];
      if (!win.available || !kinds.length || !ws.length) { showNewWindowError(nwWinUnavailableText(win)); return; }
    } else {
      const mac = nwLaunchInfo('mac'), ws = Array.isArray(mac.workspaces) ? mac.workspaces : [];
      const kinds = (Array.isArray(mac.kinds) ? mac.kinds : ['cc']).filter(k => NW_KINDS[k]);
      if (!mac.available || !kinds.length || !ws.length) { showNewWindowError('这台 Mac 还没有已信任的工作目录。请先在电脑的 Terminal 中确认信任，再刷新页面。'); return; }
    }
    state.newWindowMachine = machine;
    renderNewWindowForm();
    const active = machine === 'win' ? el.nwMachineWin : el.nwMachineMac;
    try { active.focus({ preventScroll: true }); } catch (_) {}
  }
  function selectNewWindowKind(kind) {
    if (state.newWindowBusy || !NW_KINDS[kind]) return;
    const machine = state.newWindowMachine === 'win' ? 'win' : 'mac';
    const info = nwLaunchInfo(machine);
    const kinds = machine === 'win' ? (Array.isArray(info.kinds) ? info.kinds : []) : (Array.isArray(info.kinds) ? info.kinds : ['cc']);
    if (!kinds.includes(kind)) return;
    if (machine === 'mac' && kind === 'ds' && !(Array.isArray(info.kinds) && info.kinds.includes('ds'))) return;
    state.newWindowKind = kind;
    renderNewWindowForm();
    try { const btn = el.nwKinds.querySelector(`[data-kind="${kind}"]`); if (btn) btn.focus({ preventScroll: true }); } catch (_) {}
  }
  function openNewWindowModal() {
    if (!el.newWindowModal || state.newWindowBusy) return;
    state.newWindowReturn = document.activeElement;
    state.newWindowMachine = null;
    renderNewWindowForm();
    if (isMobile()) closeSidebarMobile();
    el.newWindowModal.hidden = false;
    syncModalOpen();
    const focusFirst = () => { if (el.newWindowModal.hidden || state.newWindowBusy) return; try { (el.nwCwd.disabled ? el.nwCreate : el.nwCwd).focus({ preventScroll: true }); } catch (_) {} };
    focusFirst();
    requestAnimationFrame(focusFirst);
  }
  function closeNewWindowModal({ restore = true } = {}) {
    if (!el.newWindowModal || el.newWindowModal.hidden || state.newWindowBusy) return;
    el.newWindowModal.hidden = true; syncModalOpen();
    if (restore && state.newWindowReturn && state.newWindowReturn.focus) { try { state.newWindowReturn.focus({ preventScroll: true }); } catch (_) {} }
  }
  async function createNewWindow() {
    if (state.newWindowBusy) return;
    const machine = state.newWindowMachine === 'win' ? 'win' : 'mac';
    const launch = nwLaunchInfo(machine), list = Array.isArray(launch.workspaces) ? launch.workspaces : [];
    if (!launch || !launch.available || !list.length || !el.nwCwd.value) return;
    const availableKinds = machine === 'win' ? (Array.isArray(launch.kinds) ? launch.kinds : []) : (Array.isArray(launch.kinds) ? launch.kinds : ['cc']);
    const kind = state.newWindowKind || 'cc';
    if (!launch || !launch.available || !list.length || !el.nwCwd.value) return;
    if (!availableKinds.includes(kind)) return;
    const cwd = el.nwCwd.value;
    state.newWindowBusy = true; renderNewWindowForm();
    let res = null, data = null;
    try {
      res = await fetch(`/api/windows/${machine}`, { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Claude-Desk': 'send' }, body: JSON.stringify({ kind, cwd }) });
      if (res.status === 401) { window.location.reload(); return; }
      try { data = await res.json(); } catch (_) {}
    } catch (_) {
      state.newWindowBusy = false; renderNewWindowForm();
      showNewWindowError(machine === 'win' ? '网络中断，Windows 上的窗口可能仍在启动。请先看会话列表，再决定是否重试。' : '网络中断，Mac 上的窗口可能仍在启动。请先看会话列表，再决定是否重试。'); return;
    }
    if (!res || !res.ok || !data || !data.ok || !data.window || !data.window.id) {
      const code = (data && data.error) || (res ? `http_${res.status}` : 'network');
      state.newWindowBusy = false; renderNewWindowForm(); showNewWindowError(newWindowErrorCopy(code)); return;
    }
    const win = data.window; const madeKind = win.kind || kind; state.newWindowBusy = false;
    closeNewWindowModal({ restore: false }); syncModalOpen();
    const key = machine === 'win' ? `win:${madeKind}:${win.id}` : `mac:${win.id}`;
    // The newly registered window should appear right away; give the catalogue a few refreshes if a poll raced us.
    for (let i = 0; i < 5; i++) {
      await refreshOverview();
      if (state.overview && state.overview.conversations.some(c => c.key === key)) break;
      await new Promise(r => setTimeout(r, i === 0 ? 60 : 200));
    }
    await openConversation(key, { push: true });
    if (machine === 'mac' && madeKind === 'ds') toast(win.terminalOpened ? 'Mac DeepSeek 终端已打开：deepseek1214 · 全权限免审批，输入会直接进入这个终端' : 'DeepSeek 会话已在 Mac 上启动（deepseek1214）；Terminal 窗口未能前置显示');
    else if (machine === 'mac') toast(win.terminalOpened ? 'Mac 窗口已打开：完全接管已开启，输入会直接进入这个窗口' : '会话已在 Mac 上启动（完全接管）；Terminal 窗口未能前置显示');
    else toast(madeKind === 'ds' ? '已在 Windows 上打开 DeepSeek 原生窗口（--yolo），输入会直接送进这个窗口' : '已在 Windows 上打开 Claude Code 原生窗口：完全接管已开启');
    if (!state.overview || !state.overview.conversations.some(c => c.key === key)) refreshOverview();
  }

  // ───────────────────────────── window actions: rename & close ─────────────────────────────
  const TITLE_MAX = 48;
  function countTitleChars(raw) {
    return Array.from(String(raw ?? '').normalize('NFC').replace(/[\u200b-\u200d\u2060\ufeff]/g, '').replace(/\s+/g, ' ').trim()).length;
  }
  function isRenameable(c) {
    return !!c && (c.source === 'mac' || (c.source === 'win' && (c.kind === 'cc' || c.kind === 'ds')));
  }
  // Only a live managed Mac window can be closed from here. A detail payload carries write.managed;
  // an overview row only carries managed.
  function isClosable(c) {
    if (!c || c.source !== 'mac' || !c.live || c.automated) return false;
    if (c.write) return !!(c.write.enabled && c.write.managed);
    return c.managed === true;
  }
  function isWindowBusy(c) {
    if (!c) return false;
    const s = statusKey(c);
    if (s === 'busy' || s === 'waiting') return true;
    return !!(state.conv && state.conv.key === c.key && outboxOngoing(state.outbox));
  }
  function metaForKey(key) {
    if (!key) return null;
    const fromOv = state.overview ? state.overview.conversations.find(c => c.key === key) : null;
    // The open conversation has the freshest status, outbox and write capabilities.
    if (state.conv && state.conv.key === key && !state.loading) return { ...(fromOv || {}), ...state.conv };
    if (fromOv) return fromOv;
    if (state.pendingConv && state.pendingConv.key === key) return state.pendingConv;
    return null;
  }
  // Locally saved titles act as an overlay on responses to requests that were sent before the save.
  function mergeLocalTitle(obj, startEpoch) {
    if (!obj || !obj.key) return obj;
    const o = state.titleLocal.get(obj.key);
    if (!o) return obj;
    if (o.epoch > startEpoch) { obj.title = o.title; obj.titleCustom = o.custom; return obj; }
    if (typeof obj.title === 'string') { o.title = obj.title; o.custom = !!obj.titleCustom; o.epoch = startEpoch; }
    return obj;
  }
  function recordLocalTitle(key, title, custom) {
    state.titleEpoch += 1;
    state.titleLocal.set(key, { title, custom: !!custom, epoch: state.titleEpoch });
  }
  function redrawTitleHeader() {
    if (!state.conv || state.loading || el.reader.hidden) return;
    el.convHeader.innerHTML = headerHtml(state.conv);
    setDocTitle(`${state.conv.title || '会话'} — Claude Desk`);
    syncComposer();
  }
  function applyTitleLocal(key, title, custom) {
    if (state.overview) for (const c of state.overview.conversations) if (c.key === key) { c.title = title; c.titleCustom = custom; }
    for (const c of [state.conv, state.pendingConv]) if (c && c.key === key) { c.title = title; c.titleCustom = custom; }
    renderSidebar();
    if (state.selectedKey === key) redrawTitleHeader();
  }
  // A name changed on another device arrives through the overview poll; adopt it in the open reader too.
  function adoptOverviewTitles() {
    if (!state.overview || !state.conv) return;
    const check = (c) => {
      if (!c) return false;
      const row = state.overview.conversations.find(x => x.key === c.key);
      if (!row || typeof row.title !== 'string' || !row.title) return false;
      let changed = false;
      if (c.title !== row.title) { c.title = row.title; changed = true; }
      const custom = !!row.titleCustom;
      if (!!c.titleCustom !== custom) { c.titleCustom = custom; changed = true; }
      return changed;
    };
    if (state.pendingConv) check(state.pendingConv);
    if (check(state.conv) && !state.loading && !el.reader.hidden) {
      el.convHeader.innerHTML = headerHtml(state.conv);
      setDocTitle(`${state.conv.title || '会话'} — Claude Desk`);
      syncComposer();
    }
  }

  function syncModalOpen() {
    const anyOpen = ['newWindowModal', 'renameModal', 'closeModal', 'rowMenuModal', 'inboxModal', 'callLayer'].some(id => el[id] && !el[id].hidden);
    document.body.classList.toggle('modal-open', anyOpen);
  }
  function visibleControl(node) {
    return !!(node && node.isConnected && node.getClientRects && node.getClientRects().length);
  }
  function findRowMore(key) {
    for (const b of $$('[data-row-more]', el.sessionList)) if (b.dataset.rowMore === key) return b;
    return null;
  }
  function rowMoreReachable(node) {
    if (!visibleControl(node)) return false;
    if (!isMobile()) return true;
    // On phones the sidebar is off-canvas unless it is open.
    return !!(el.app.classList.contains('sidebar-open') && el.sidebar.contains(node));
  }
  function restoreFocus(ret) {
    if (!ret) return;
    const first = ret.el && ret.el.focus ? ret.el : null;
    const headerButton = () => { if (ret.key !== state.selectedKey) return null; const h = $('[data-action="rename"]', el.convHeader); return visibleControl(h) ? h : null; };
    const candidates = [];
    if (first && visibleControl(first) && (ret.where === 'header' || rowMoreReachable(first))) candidates.push(first);
    // After a successful rename the header is redrawn, so its original button is detached: prefer the fresh one when the action started there.
    if (ret.where === 'header') { const h = headerButton(); if (h) candidates.push(h); }
    if (ret.key) { const more = findRowMore(ret.key); if (more && rowMoreReachable(more)) candidates.push(more); const h = headerButton(); if (h) candidates.push(h); }
    if (el.stage && visibleControl(el.stage)) candidates.push(el.stage);
    for (const node of candidates) { try { node.focus({ preventScroll: true }); return; } catch (_) {} }
  }

  // ── rename dialog ──
  function renameEndpoint(key) {
    const parts = String(key || '').split(':');
    if (parts[0] === 'mac' && parts[1]) return `/api/conversation/mac/${enc(parts[1])}/title`;
    if (parts[0] === 'win' && (parts[1] === 'cc' || parts[1] === 'ds') && parts.length > 2) return `/api/conversation/win/${parts[1]}/${enc(parts.slice(2).join(':'))}/title`;
    return '';
  }
  function renameErrorCopy(code) {
    switch (code) {
      case 'title_too_long': return `最多 ${TITLE_MAX} 个字，请缩短一些再保存。`;
      case 'invalid_title': return '这个名字没法保存，请换一个名称再试。';
      case 'not_found': return '这个会话已经找不到了，名称没有保存。';
      case 'bad_session_id': return '会话标识无效，名称没有保存。';
      case 'body_too_large': return '名称太长了，请缩短一些再保存。';
      case 'send_header_required': case 'json_required': return '请求没有通过校验，名称没有保存。请刷新页面后再试。';
      case 'unauthorized': return '登录状态已失效，请刷新页面重新登录。';
      default: return '名称没有保存，请稍后再试。';
    }
  }
  function showRenameError(text) { el.renameError.textContent = text; el.renameError.hidden = false; }
  function updateRenameChrome() {
    const target = state.renameKey ? metaForKey(state.renameKey) : null;
    const n = countTitleChars(el.renameInput.value);
    const over = n > TITLE_MAX;
    el.renameCount.textContent = `${n} / ${TITLE_MAX}`;
    el.renameCount.classList.toggle('over', over);
    el.renameInput.classList.toggle('over', over);
    el.renameInput.setAttribute('aria-invalid', over ? 'true' : 'false');
    el.renameHint.textContent = over ? `已经 ${n} 个字了，请缩短到 ${TITLE_MAX} 个字以内。` : `最多 ${TITLE_MAX} 个字。留空保存会恢复自动命名。`;
    el.renameHint.dataset.tone = over ? 'over' : '';
    el.renameReset.hidden = !(target && target.titleCustom);
    el.renameReset.disabled = state.renameBusy;
    el.renameSave.disabled = state.renameBusy || over;
    if (over && !el.renameError.hidden) { el.renameError.hidden = true; el.renameError.textContent = ''; }
  }
  function setRenameBusy(busy) {
    state.renameBusy = busy;
    el.renameInput.disabled = busy; el.renameClose.disabled = busy; el.renameCancel.disabled = busy;
    el.renameSave.classList.toggle('busy', busy);
    el.renameSave.setAttribute('aria-busy', busy ? 'true' : 'false');
    el.renameSaveLabel.textContent = busy ? '正在保存…' : '保存名称';
    el.renameReset.disabled = busy;
    el.renameSave.disabled = busy || countTitleChars(el.renameInput.value) > TITLE_MAX;
  }
  function openRenameModal(key, trigger) {
    const target = metaForKey(key);
    if (!el.renameModal || !target || !isRenameable(target) || !renameEndpoint(key)) return;
    if (!el.rowMenuModal.hidden) closeRowMenu({ restore: false });
    const fromHeader = !!(trigger && el.convHeader.contains(trigger));
    state.renameKey = key; state.renameBusy = false;
    const source = trigger || document.activeElement;
    state.renameReturn = { el: source, key, where: fromHeader ? 'header' : (source && el.convHeader.contains(source) ? 'header' : 'row') };
    el.renameInput.value = target.title || '';
    el.renameLead.textContent = target.source === 'win'
      ? '这个名字只保存在控制台里，只影响手机和网页上显示的名称；Windows 电脑上的原窗口名称不会改变。'
      : '只改手机和网页里显示的名称，不会重命名电脑终端里的窗口，也不会动对话内容。';
    el.renameError.hidden = true; el.renameError.textContent = '';
    el.renameInput.disabled = false; el.renameClose.disabled = false; el.renameCancel.disabled = false;
    el.renameSave.classList.remove('busy'); el.renameSave.setAttribute('aria-busy', 'false');
    el.renameSaveLabel.textContent = '保存名称';
    el.renameModal.hidden = false; syncModalOpen();
    updateRenameChrome();
    const focusInput = () => { if (el.renameModal.hidden || state.renameBusy) return; try { el.renameInput.focus({ preventScroll: true }); const n = el.renameInput.value.length; el.renameInput.setSelectionRange(n, n); } catch (_) {} };
    focusInput(); requestAnimationFrame(focusInput);
  }
  function closeRenameModal({ restore = true } = {}) {
    if (!el.renameModal || el.renameModal.hidden || state.renameBusy) return;
    el.renameModal.hidden = true; syncModalOpen();
    const ret = state.renameReturn; state.renameKey = null; state.renameReturn = null;
    if (restore) restoreFocus(ret);
  }
  async function saveRename(raw) {
    const key = state.renameKey;
    if (!key || state.renameBusy) return;
    const target = metaForKey(key);
    if (!target) { closeRenameModal(); return; }
    const rawStr = String(raw ?? '');
    // Unchanged text is not a request; empty on a custom name is handled by the server as "back to automatic".
    if (rawStr === (target.title || '')) { closeRenameModal(); return; }
    if (countTitleChars(rawStr) > TITLE_MAX) { updateRenameChrome(); try { el.renameInput.focus({ preventScroll: true }); } catch (_) {} return; }
    const url = renameEndpoint(key); if (!url) return;
    const wasCustom = !!target.titleCustom;
    el.renameError.hidden = true; el.renameError.textContent = '';
    setRenameBusy(true);
    let res = null, data = null, network = false;
    try {
      res = await fetch(url, { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Claude-Desk': 'send' }, body: JSON.stringify({ title: rawStr }) });
      if (res.status === 401) { window.location.reload(); return; }
      try { data = await res.json(); } catch (_) {}
    } catch (_) { network = true; }
    setRenameBusy(false);
    if (state.renameKey !== key) return;
    if (network) { showRenameError('网络中断，不确定名字有没有保存。请先关掉这个框看看列表里的名称，再决定是否重试。'); return; }
    if (!res || !res.ok || !data || data.ok !== true || typeof data.title !== 'string') { showRenameError(renameErrorCopy((data && data.error) || (res ? `http_${res.status}` : ''))); return; }
    const title = data.title, custom = !!data.custom;
    const ret = state.renameReturn || { el: null, key, where: 'row' };
    recordLocalTitle(key, title, custom);
    applyTitleLocal(key, title, custom);
    closeRenameModal({ restore: false });
    restoreFocus(ret);
    toast(custom ? '名称已保存' : (wasCustom ? '已恢复自动命名' : '正在使用自动命名'));
  }

  // ── row action sheet ("⋯" on a conversation row) ──
  function syncRowMoreExpanded() {
    for (const b of $$('[data-row-more]', el.sessionList)) b.setAttribute('aria-expanded', String(!!state.menuKey && b.dataset.rowMore === state.menuKey));
  }
  function rowMenuNoteFor(target) {
    if (target.source === 'win') return 'Windows 电脑上的原生窗口只能在 Windows 上关闭。这里可以改名，但名字只影响手机和网页显示。';
    if (target.automated) return '自动探测会话只供阅读，不能从这里关闭。';
    if (!target.live) return '这个窗口已经关闭，只剩历史记录。在下方发消息时，会按原会话重新打开受管窗口。';
    return '这是 Mac 上原始终端里打开的窗口，不归控制台管理，不能从这里关闭。';
  }
  function renderRowMenu() {
    const target = metaForKey(state.menuKey);
    if (!target) return false;
    const s = sourceInfo(target);
    el.rowMenuName.textContent = target.title || '未命名会话';
    el.rowMenuMeta.textContent = `${s.device} · ${s.kind} · ${target.live ? statusText(target) : '已关闭'}`;
    const closable = isClosable(target);
    el.rowMenuCloseWin.hidden = !closable;
    el.rowMenuCloseWin.disabled = false;
    el.rowMenuCloseWin.classList.remove('is-blocked');
    if (closable) {
      const busy = isWindowBusy(target);
      // Still available when busy; the next dialog explains the interruption and asks for explicit confirmation.
      el.rowMenuCloseWin.classList.toggle('is-busy', busy);
      el.rowMenuCloseNote.textContent = busy ? '正在执行或还有待发消息 · 点此确认后可手动中断并关闭' : '结束这个受管窗口，对话记录会保留';
      el.rowMenuNote.hidden = true; el.rowMenuNote.textContent = '';
    } else {
      el.rowMenuNote.hidden = false; el.rowMenuNote.textContent = rowMenuNoteFor(target);
    }
    return true;
  }
  function openRowMenu(key, trigger) {
    if (!el.rowMenuModal || !isRenameable(metaForKey(key))) return;
    state.menuKey = key; state.menuReturn = { el: trigger || document.activeElement, key, where: 'row' };
    if (!renderRowMenu()) { state.menuKey = null; state.menuReturn = null; return; }
    el.rowMenuModal.hidden = false; syncModalOpen(); syncRowMoreExpanded();
    const focusFirst = () => { if (el.rowMenuModal.hidden) return; try { el.rowMenuRename.focus({ preventScroll: true }); } catch (_) {} };
    focusFirst(); requestAnimationFrame(focusFirst);
  }
  function closeRowMenu({ restore = true } = {}) {
    if (!el.rowMenuModal || el.rowMenuModal.hidden) return;
    el.rowMenuModal.hidden = true; syncModalOpen();
    const ret = state.menuReturn; state.menuKey = null; state.menuReturn = null; syncRowMoreExpanded();
    if (restore) restoreFocus(ret);
  }
  function onRowMenuRename() {
    const key = state.menuKey, ret = state.menuReturn; if (!key) return;
    el.rowMenuModal.hidden = true; state.menuKey = null; state.menuReturn = null; syncRowMoreExpanded(); syncModalOpen();
    openRenameModal(key, ret && ret.el ? ret.el : null);
  }
  function onRowMenuCloseWin() {
    const key = state.menuKey, ret = state.menuReturn; if (!key) return;
    const target = metaForKey(key);
    if (!target || !isClosable(target)) { renderRowMenu(); return; }
    el.rowMenuModal.hidden = true; state.menuKey = null; state.menuReturn = null; syncRowMoreExpanded(); syncModalOpen();
    openCloseModal(key, ret && ret.el ? ret.el : null);
  }

  // ── close confirmation ──
  function showCloseError(text) { el.closeError.textContent = text; el.closeError.hidden = false; }
  function setCloseBusy(busy) {
    state.closeBusy = busy;
    el.closeConfirm.disabled = busy;
    el.closeConfirm.classList.toggle('busy', busy);
    el.closeConfirm.setAttribute('aria-busy', busy ? 'true' : 'false');
    el.closeConfirmLabel.textContent = busy ? '正在关闭…' : state.closeForce ? '仍然关闭窗口' : '确认关闭窗口';
    el.closeCancel.disabled = busy; el.closeDismiss.disabled = busy;
  }
  function openCloseModal(key, trigger) {
    const target = metaForKey(key);
    if (!el.closeModal || !target || !isClosable(target)) return;
    if (!el.rowMenuModal.hidden) closeRowMenu({ restore: false });
    const source = trigger || document.activeElement;
    const fromHeader = !!(trigger && el.convHeader.contains(trigger));
    // A busy window is never locked shut: the owner may still decide to interrupt it, but the dialog says exactly what
    // will happen and the confirm button changes to an explicit "仍然关闭".
    const risky = isWindowBusy(target);
    const waiting = statusKey(target) === 'waiting';
    state.closeKey = key; state.closeBusy = false; state.closeForce = risky;
    state.closeReturn = { el: source, key, where: fromHeader ? 'header' : 'row' };
    const s = sourceInfo(target);
    el.closeTargetName.textContent = target.title || '未命名会话';
    el.closeTargetMeta.textContent = `${s.device} · ${s.kind} · ${target.live ? statusText(target) : '已关闭'}`;
    el.closeLead.classList.toggle('is-danger', risky);
    el.closeLead.textContent = waiting
      ? '这个窗口正在等你选择。继续关闭会立即结束这一轮，并丢失窗口里尚未提交的选项。'
      : risky
        ? '这个窗口正在执行任务，或还有尚未发送的指令。继续关闭会立即中断当前任务，并撤回尚未送进窗口的消息。原文会保留，可以再放回输入框。'
        : target.kind === 'ds' ? 'DeepSeek 终端会在这台 Mac 上结束并退出，没保存的终端状态可能丢失。' : 'Claude 窗口会在这台 Mac 上结束并退出，没保存的终端状态可能丢失。';
    el.closeError.hidden = true; el.closeError.textContent = '';
    setCloseBusy(false);
    el.closeModal.hidden = false; syncModalOpen();
    const focusSafe = () => { if (el.closeModal.hidden || state.closeBusy) return; try { el.closeCancel.focus({ preventScroll: true }); } catch (_) {} };
    focusSafe(); requestAnimationFrame(focusSafe);
  }
  function dismissCloseModal({ restore = true } = {}) {
    if (!el.closeModal || el.closeModal.hidden || state.closeBusy) return;
    el.closeModal.hidden = true; syncModalOpen();
    const ret = state.closeReturn; state.closeKey = null; state.closeReturn = null; state.closeForce = false;
    if (restore) restoreFocus(ret);
  }
  function markClosedLocally(key) {
    if (!key || !key.startsWith('mac:')) return;
    if (state.overview) for (const c of state.overview.conversations) if (c.key === key) { c.live = false; c.status = 'closed'; c.managed = false; c.pid = null; c.waitingFor = null; }
    for (const c of [state.conv, state.pendingConv]) if (c && c.key === key) { c.live = false; c.status = 'closed'; c.waitingFor = null; c.pid = null; if (c.write) c.write = { ...c.write, managed: false }; }
    if (state.prompt && state.promptKey === key) { state.prompt = null; state.promptKey = null; state.promptBusy = false; state.promptNotice = null; state.promptFetching = false; }
    renderSidebar();
    if (state.conv && state.conv.key === key) { redrawTitleHeader(); updateLiveChip(state.conv); }
  }
  async function settleAfterClose(key) {
    // A poll that was already in flight may still describe the window as open: coalesce, then read once more.
    try { await refreshOverview(); } catch (_) {}
    await new Promise(r => setTimeout(r, 0));
    try { await refreshOverview(); } catch (_) {}
    if (state.selectedKey === key && state.conv && state.conv.key === key) { try { await fetchCurrent({ force: true }); } catch (_) {} }
  }
  async function confirmCloseWindow() {
    const key = state.closeKey;
    if (!key || state.closeBusy) return;
    if (!key.startsWith('mac:')) return;
    const ret = state.closeReturn;
    el.closeError.hidden = true; el.closeError.textContent = '';
    setCloseBusy(true);
    let res = null, data = null, network = false;
    try {
      // This request is only sent after the owner confirmed the close dialog. `force` means that confirmation was explicit;
      // the server still refuses unmanaged/read-only windows and returns every interrupted or undelivered original.
      res = await fetch(`/api/conversation/mac/${enc(key.slice(4))}/close`, { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Claude-Desk': 'send' }, body: '{"force":true}' });
      if (res.status === 401) { window.location.reload(); return; }
      try { data = await res.json(); } catch (_) {}
    } catch (_) { network = true; }
    setCloseBusy(false);
    if (state.closeKey !== key) return;
    if (network) { showCloseError('网络中断，不确定窗口有没有关上。请先关掉这个框并查看窗口状态，再决定是否重试。'); return; }
    const code = (data && data.error) || '';
    if (res && res.ok && data && data.ok === true && data.closed === true) {
      dismissCloseModal({ restore: false });
      markClosedLocally(key);
      // The backend hands back the running turn and every withdrawn follow-up. Move those originals into this
      // browser's durable 「放回原文」 and drop only their pending-copy snapshots, so closing never loses the user's text.
      const released = Array.isArray(data.released) ? data.released : [];
      let kept = 0, consumed = false;
      for (const item of released) {
        if (!item || !L || typeof item.text !== 'string') continue;
        if (!keepRestorable(key, item.text)) continue;
        kept++;
        if (typeof item.id === 'string' && L.consumeSubmitted(state.submitted, key, item.id)) consumed = true;
      }
      if (consumed) saveSubmittedNow();
      if (data.outbox !== undefined) updateOutbox(key, data.outbox == null ? null : data.outbox);
      toast(kept > 0 ? `窗口已关闭；${kept} 条未完成的原文已保留，可在「放回原文」取回` : '窗口已关闭，对话记录已保留');
      await settleAfterClose(key);
      restoreFocus(ret);
      return;
    }
    if (code === 'window_closed') {
      // Another device already closed it: this is the state the owner asked for.
      dismissCloseModal({ restore: false });
      markClosedLocally(key);
      toast('这个窗口已经关闭，记录仍然保留');
      await settleAfterClose(key);
      restoreFocus(ret);
      return;
    }
    if (code === 'window_busy') { showCloseError('这个窗口正在执行任务，现在关闭会打断它。等这一轮结束后再试。'); refreshOverview(); return; }
    if (code === 'unmanaged_window') { showCloseError('这是电脑原始终端里的窗口，不归控制台管理，不能从这里关闭。'); return; }
    if (code === 'read_only_session') { showCloseError('自动探测会话只供阅读，不能从这里关闭。'); return; }
    if (code === 'window_close_failed') { showCloseError('窗口没能关闭，它可能还在运行。请稍后再试，或直接到 Mac 上检查。'); refreshOverview(); return; }
    if (code === 'not_found') { showCloseError('找不到这个窗口，列表可能已经更新。名称没有改动，可以关掉这个框后刷新看看。'); refreshOverview(); return; }
    if (code === 'send_unavailable' || code === 'service_stopping') { showCloseError('窗口服务暂时不可用，没有关闭任何窗口，请稍后再试。'); return; }
    if (code === 'unauthorized') { window.location.reload(); return; }
    showCloseError('窗口没有关闭，请稍后再试。');
  }

  // ───────────────────────────── attention & browser notifications ─────────────────────────────
  function notifyPermission() {
    try { return (typeof Notification === 'undefined' || !Notification) ? 'unsupported' : String(Notification.permission || 'default'); }
    catch (_) { return 'unsupported'; }
  }
  function setupServiceWorker() {
    // Notification-only worker (no fetch/cache handlers, so it can never serve stale app files).
    try {
      if (!('serviceWorker' in navigator)) return;
      const host = location.hostname;
      if (location.protocol !== 'https:' && host !== 'localhost' && host !== '127.0.0.1' && host !== '[::1]') return;
      navigator.serviceWorker.addEventListener('message', (e) => { const d = e.data; if (d && d.type === 'cad-open' && typeof d.key === 'string') openFromNotification(d.key); });
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).then(reg => { state.attention.registration = reg; }).catch(() => {});
    } catch (_) { /* notifications degrade to the in-page badge/title */ }
  }
  function openFromNotification(key) {
    if (typeof key !== 'string' || !/^(mac|win):/.test(key)) return;
    // Never navigate to an arbitrary key posted from outside; only conversations currently listed may be opened.
    const known = state.overview && Array.isArray(state.overview.conversations) ? state.overview.conversations : [];
    if (!known.some(c => c && c.key === key)) return;
    try { window.focus(); } catch (_) {}
    openConversation(key, { push: true });
  }
  function fallbackNewNotification(info, options) {
    try {
      if (notifyPermission() !== 'granted') return false;
      const n = new Notification(info.title, options);
      n.onclick = () => { try { n.close(); } catch (_) {} openFromNotification(options.data.key); };
      return true;
    } catch (_) { return false; }
  }
  function pushAttentionNotification(ev) {
    const info = L.describeEvent(ev);
    const options = { body: info.body, tag: info.tag, icon: '/favicon.svg', badge: '/favicon.svg', data: { key: ev.key, url: '/#/c/' + enc(ev.key) } };
    try {
      const reg = state.attention.registration;
      if (reg && typeof reg.showNotification === 'function') {
        Promise.resolve(reg.showNotification(info.title, options)).catch(() => { if (!fallbackNewNotification(info, options)) state.attention.missed.push(ev); });
        return true;
      }
    } catch (_) { /* fall through to the page-level Notification API */ }
    return fallbackNewNotification(info, options);
  }
  function drainMissedAlerts() {
    const missed = state.attention.missed.splice(0);
    for (const ev of missed.slice(-3)) toast(L.describeEvent(ev).short || L.describeEvent(ev).title, ev.type === 'done' || ev.type === 'waiting');
  }
  function handleAttentionEvents(events) {
    if (!events || !events.length || !L) return;
    const away = document.visibilityState === 'hidden';
    state.attention.permission = notifyPermission();
    for (const ev of events) {
      const info = L.describeEvent(ev);
      if (away) {
        // Only claim a notification when the browser can actually show one; otherwise show it when the person returns.
        const delivered = state.attention.permission === 'granted' ? pushAttentionNotification(ev) : false;
        if (!delivered) state.attention.missed.push(ev);
      } else if (ev.key !== state.selectedKey) {
        toast(info.short || info.title, ev.type !== 'error');
      }
    }
  }
  function renderAttentionBadge() {
    const needs = state.attention.needs || [];
    const n = needs.length;
    if (el.attentionBadge) {
      el.attentionBadge.hidden = n === 0;
      if (n > 0) {
        el.attentionBadgeText.textContent = n === 1 ? '需要你选择' : `等你选择 · ${n}`;
        const names = needs.slice(0, 3).map(c => c.title || '未命名会话').join('、');
        el.attentionBadge.title = `${names}${n > 3 ? ' 等' : ''}正在等你选择。点这里打开作答${notifyPermission() === 'default' ? '，并允许浏览器通知' : ''}`;
        el.attentionBadge.setAttribute('aria-label', `${n} 个窗口需要你选择：${names}`);
      }
    }
    document.title = attentionTitle(state.docTitle || state.baseTitle || 'Claude Desk');
  }
  // Every title writer goes through here so opening, renaming or polling a window can never wipe the pending-choice count.
  function setDocTitle(base) {
    state.docTitle = base;
    document.title = attentionTitle(base);
  }
  function attentionTitle(base) {
    const n = (state.attention.needs || []).length;
    return n > 0 ? `(${n}) 需要你选择 · ${base}` : base;
  }
  function updateAttention(conversations) {
    if (!L) return;
    const prev = state.attention.prev;
    // Remember the names of live windows from the previous poll: a window that vanishes mid-turn is no longer in
    // `conversations`, but its notification should still say which window stopped.
    const known = state.attention.titles || new Map();
    const result = L.buildAttention(conversations, prev, { now: Date.now(), titles: known });
    state.attention.prev = result.states;
    state.attention.titles = new Map((conversations || []).filter(c => c && c.live && typeof c.key === 'string' && typeof c.title === 'string').map(c => [c.key, c.title]));
    state.attention.needs = L.needsYou(conversations);
    renderAttentionBadge();
    handleAttentionEvents(result.events);
  }
  async function onAttentionClick() {
    if (!L) return;
    let perm = notifyPermission();
    if (perm === 'default') {
      try {
        const asked = typeof Notification.requestPermission === 'function' ? Notification.requestPermission() : null;
        perm = asked && typeof asked.then === 'function' ? await asked : notifyPermission();
      } catch (_) { perm = notifyPermission(); }
      state.attention.permission = perm;
      if (perm === 'granted') toast('已开启浏览器通知：页面在后台时，需要你选择或本轮完成会提醒你');
      else if (perm === 'denied') toast('浏览器已屏蔽通知；需要你处理时仍会在顶栏和标题上提示', false);
    } else if (perm === 'unsupported') {
      toast('这个浏览器不支持系统通知；需要你处理时会置顶显示并写在标题上', false);
    }
    const first = (state.attention.needs || [])[0];
    if (first) openFromNotification(first.key);
    renderAttentionBadge();
  }

  // ───────────────────────────── overview ─────────────────────────────
  // A flaky tunnel can drop or stall one request while the Mac service is still healthy.
  // Before the first overview arrives we retry automatically with 1s/2s/4s/8s backoff and
  // say "正在重连" on screen; after it has loaded, a failed poll is retried silently and the
  // next success restores normal 5-second polling without ever replacing the workspace.
  const OVERVIEW_TIMEOUT_MS = 30000;
  function clearOverviewRetry() {
    if (state.overviewRetryTimer) { clearTimeout(state.overviewRetryTimer); state.overviewRetryTimer = null; }
  }
  function scheduleOverviewRetry(delay) {
    if (state.overviewRetryTimer) clearTimeout(state.overviewRetryTimer);
    state.overviewRetryTimer = setTimeout(() => { state.overviewRetryTimer = null; refreshOverview(); }, delay);
  }
  function showReconnecting(failures, delay) {
    const seconds = Math.max(1, Math.round(delay / 1000));
    state.initialFailed = true;
    showFatal('正在重连…', `连接暂时不稳，工作台会自动恢复。约 ${seconds} 秒后自动重试（已连续失败 ${failures} 次）。`, null);
    if (el.fatalRetry) el.fatalRetry.textContent = '立即重试';
  }
  function enterWorkspaceFromOverview(data) {
    const hashKey = keyFromHash();
    const exists = hashKey && data.conversations.some(c => c.key === hashKey);
    const first = data.conversations[0];
    if (exists) openConversation(hashKey, { push: false, initial: true });
    else if (first) openConversation(first.key, { initial: true });
    else {
      el.boot.hidden = true; el.fatal.hidden = false; $('h2', el.fatal).textContent = '还没有可显示的会话';
      el.fatalText.textContent = '这台 Mac 上的 ~/.claude/projects 里暂时没有记录。';
      if (el.fatalRetry) el.fatalRetry.textContent = '重新加载';
    }
  }
  async function refreshOverview({ manual = false } = {}) {
    // Coalesce concurrent callers onto the in-flight refresh. Someone who needs a
    // post-change view (e.g. right after opening a window) can await this, then call
    // again if the older in-flight response did not include the change yet.
    if (state.overviewBusy) { if (state.overviewPromise) { try { await state.overviewPromise; } catch (_) {} } return; }
    clearOverviewRetry();
    if (manual) state.overviewFailures = 0;
    state.overviewBusy = true;
    const run = (async () => {
      if (manual) el.refreshBtn.classList.add('spinning');
      const titleEpoch = state.titleEpoch;
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const abortTimer = controller ? setTimeout(() => { try { controller.abort(); } catch (_) {} }, OVERVIEW_TIMEOUT_MS) : null;
      try {
        const res = await fetch('/api/overview', {
          cache: 'no-store', headers: { Accept: 'application/json' }, credentials: 'same-origin',
          ...(controller ? { signal: controller.signal } : {}),
        });
        if (res.status === 401) { window.location.reload(); return; }
        if (!res.ok) throw new Error('overview_failed');
        const data = await res.json();
        for (const c of data.conversations || []) mergeLocalTitle(c, titleEpoch);
        state.overview = data; state.ready = true;
        state.overviewFailures = 0; state.initialFailed = false;
        clearOverviewRetry();
        if (el.fatalRetry) el.fatalRetry.textContent = '重新加载';
        if (state.prompt && state.promptKey) { const cur = data.conversations.find(c => c.key === state.promptKey); if (cur) cur.prompt = state.prompt; }
        updateAttention(data.conversations || []);
        renderSidebar();
        adoptOverviewTitles();
        if (state.conv && state.conv.live) updateLiveChip(state.conv);
        if (!state.entered) { state.entered = true; enterWorkspaceFromOverview(data); }
      } catch (_) {
        // Count every failed or timed-out attempt. With no overview yet the page stays in a
        // visible reconnecting state; with data already on screen the retry is silent.
        state.overviewFailures += 1;
        const delay = L.overviewRetryDelay(state.overviewFailures);
        if (!state.overview) showReconnecting(state.overviewFailures, delay);
        scheduleOverviewRetry(delay);
      } finally {
        if (abortTimer) clearTimeout(abortTimer);
        if (manual) el.refreshBtn.classList.remove('spinning');
      }
    })();
    state.overviewPromise = run;
    try { await run; } finally {
      if (state.overviewPromise === run) state.overviewPromise = null;
      state.overviewBusy = false;
    }
  }
  async function manualRefresh() {
    if (state.overviewBusy) return;
    await refreshOverview({ manual: true });
    if (state.conv) await fetchCurrent({ force: true });
    if (state.overview) { toast('已同步最新状态'); renderSidebar(); }
  }
  async function init() {
    cacheElements();
    loadPersistedNotes();
    state.attention.permission = notifyPermission();
    setupServiceWorker();
    bindEvents();
    initVoice();
    updateThemeUI();
    if (typeof ResizeObserver !== 'undefined') { try { new ResizeObserver(syncDockHeight).observe(el.composerDock); } catch (_) {} }
    try { if (localStorage.getItem('cad.side.collapsed') === '1') setCollapsed(true, false); } catch (_) {}
    // The first successful overview enters the workspace (see enterWorkspaceFromOverview),
    // including when it only arrives on a later automatic retry.
    await refreshOverview();
    // Keep observing while the tab is in the background so a window waiting for a choice can notify the person.
    // Browsers throttle timers in hidden tabs; polling stops entirely when the tab is closed or discarded.
    // While a backoff retry is pending its own timer owns the next attempt, so this tick stands aside.
    setInterval(() => { if (state.overview && !state.overviewBusy && !state.overviewRetryTimer) refreshOverview(); }, 5000);
  }


  // ───────────────────────────── voice: dictation, hands-free calls, idea inbox ─────────────────────────────
  // Everything here talks only to this Claude Desk server. Recordings are transcribed by the
  // Mac's local whisper.cpp, replies are read by macOS `say`, and every captured thought is
  // kept in the private inbox journal. Nothing is sent to any third-party speech service.
  const voice = {
    status: null, statusSeq: 0, statusPromise: null, statusError: null,
    capture: null,
    dict: { active: false, starting: false, key: null, vad: null, cap: null, pending: 0, startToken: 0, chain: Promise.resolve(), hideTimer: null, withheld: 0, added: 0 },
    call: null,
    audio: null, audioUrl: null, primeUrl: null,
    counts: { total: 0, you: 0, claude: 0, note: 0, mine: 0 },
    countsTimer: null, inboxReloadTimer: null,
    inbox: {
      open: false, loading: false, loaded: false, error: null, entries: [], filter: 'mine',
      editId: null, editText: null, editBusy: false, deleteId: null, deleteBusy: false,
      noteBusy: false, sendId: null, sentId: null, status: '', statusTone: 'idle', statusTimer: null,
      returnFocus: null, seq: 0,
    },
  };
  const voiceSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // ── shared status / errors ──
  function voiceUnavailableText(status, need = 'stt') {
    if (!status) return '读取本机语音服务状态失败，请确认 Mac 上的 Claude Desk 仍在运行后重试。';
    if (status.enabled === false) return '语音功能在这台 Mac 上被关闭了。';
    const sttReason = status.stt && status.stt.reason;
    const ttsReason = status.tts && status.tts.reason;
    if (need === 'stt' || need === 'all' || need === 'call') {
      if (sttReason === 'whisper_missing') return '没有找到 whisper.cpp（whisper-cli）。在 Mac 上运行 brew install whisper-cpp 后再试。';
      if (sttReason === 'model_missing') return '没有找到本机的语音模型。把 ggml 模型（例如 ggml-large-v3-turbo-q5_0.bin）放进 ~/Library/Caches/claude-desk/models/ 后再试。';
      if (sttReason === 'ffmpeg_missing') return '没有找到 ffmpeg，没法准备音频。';
      if (sttReason === 'disabled') return '语音功能在这台 Mac 上被关闭了。';
      if (sttReason) return '本机语音识别暂时不可用（' + sttReason + '）。';
    }
    if (need === 'tts' || need === 'all' || need === 'call') {
      if (ttsReason === 'tts_unavailable') return '这台 Mac 上没有可用的朗读命令（/usr/bin/say），所以没法把 Claude 的回复读出来。';
      if (ttsReason === 'tts_voice_missing') return '这台 Mac 上没有找到设定的朗读声音，请检查语音设置。';
      if (ttsReason === 'disabled') return '语音功能在这台 Mac 上被关闭了。';
      if (ttsReason) return '本机朗读暂时不可用（' + ttsReason + '）。';
    }
    return '这台 Mac 上的语音引擎现在不可用。';
  }

  function voiceErrorCopy(code) {
    switch (code) {
      case 'disabled': return '语音功能在这台 Mac 上被关闭了。';
      case 'whisper_missing': return '没有找到 whisper.cpp（whisper-cli），请先在 Mac 上安装它。';
      case 'model_missing': return '没有找到本机语音模型，请先把 ggml 模型放进 ~/Library/Caches/claude-desk/models/。';
      case 'ffmpeg_missing': return '没有找到 ffmpeg，没法准备这段音频。';
      case 'audio_too_large': case 'body_too_large': return '这段录音太长了，超出了单次转写的上限。';
      case 'audio_decode_failed': return '这段录音浏览器没能录成可识别的音频，请再说一次。';
      case 'transcribe_failed': return '本机 whisper 没能把这段录音转成文字，请再说一次。';
      case 'voice_timeout': return '本机语音处理超时了，请再试一次。';
      case 'service_stopping': return 'Claude Desk 正在重启，请稍后再试。';
      case 'empty_audio': return '没有录到声音，请再说一次。';
      case 'unsupported_audio_type': case 'audio_required': return '这种录音格式这台服务暂时不接受。';
      case 'voice_header_required': return '请求没有带上语音标识，请刷新页面后再试。';
      case 'tts_unavailable': return '这台 Mac 上没有可用的朗读命令（say）。';
      case 'tts_failed': return 'Mac 没能合成朗读语音，请稍后再试。';
      case 'tts_voice_missing': return '设定的朗读声音在这台 Mac 上不存在。';
      case 'nothing_to_speak': return '这条回复里没有可以朗读的文字。';
      case 'text_required': return '没有可以朗读的内容。';
      case 'not_found': return '这条记录已经不在了，可能已被删除。';
      case 'empty_text': return '想法内容不能为空。';
      case 'bad_speaker': case 'bad_id': return '这条记录的参数不对，没有保存。';
      case 'send_header_required': case 'json_required': return '请求被服务端拒绝了，请刷新页面后再试。';
      default: return '本机语音服务没有完成这次请求，请稍后再试。';
    }
  }

  function voiceMicErrorCopy(err) {
    const name = err && err.name ? String(err.name) : '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
      return '没有拿到麦克风权限。请在浏览器地址栏的网站设置里允许「麦克风」后重试；iPhone 还可以在「设置 → Safari 浏览器 → 麦克风」里允许。';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') return '没有找到可用的麦克风。请确认手机或电脑上接着麦克风。';
    if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') return '麦克风正被其他应用占用，或者暂时读不到声音，请关掉占用它的应用后再试。';
    return '打不开麦克风，请稍后再试。';
  }

  function voiceUiError(message, retry) {
    const err = new Error(message);
    err.userMessage = message;
    if (retry) err.retry = retry;
    return err;
  }

  // ── server status + badge counts ──
  function applyVoiceCounts(raw) {
    const c = raw && typeof raw === 'object' ? raw : {};
    const you = Math.max(0, Number(c.you) || 0);
    const claude = Math.max(0, Number(c.claude) || 0);
    const note = Math.max(0, Number(c.note) || 0);
    const total = Number.isFinite(Number(c.total)) ? Math.max(0, Number(c.total)) : Number.isFinite(Number(c.count)) ? Math.max(0, Number(c.count)) : you + claude + note;
    const mine = Number.isFinite(Number(c.mine)) ? Math.max(0, Number(c.mine)) : you + note;
    voice.counts = { total, you, claude, note, mine };
    paintVoiceBadge();
  }

  function bumpVoiceCounts(speaker, delta = 1) {
    const c = { ...voice.counts };
    if (speaker === 'claude') c.claude = Math.max(0, c.claude + delta);
    else if (speaker === 'note') c.note = Math.max(0, c.note + delta);
    else c.you = Math.max(0, c.you + delta);
    c.total = Math.max(0, c.you + c.claude + c.note);
    c.mine = Math.max(0, c.you + c.note);
    if (c.total === 0) c.mine = 0;
    voice.counts = c;
    paintVoiceBadge();
  }

  function paintVoiceBadge() {
    const node = el.inboxCount; if (!node) return;
    const n = Math.max(0, Number(voice.counts.mine) || 0);
    if (n > 0) { node.hidden = false; node.textContent = n > 99 ? '99+' : String(n); }
    else { node.hidden = true; node.textContent = '0'; }
  }

  function scheduleVoiceCountsRefresh() {
    clearTimeout(voice.countsTimer);
    voice.countsTimer = setTimeout(() => { refreshVoiceCounts(); }, 350);
  }

  async function refreshVoiceCounts() {
    const st = await loadVoiceStatus({ force: true });
    if (st && st.inbox) applyVoiceCounts(st.inbox);
  }

  async function loadVoiceStatus({ force = false } = {}) {
    if (!force && voice.status) return voice.status;
    if (!force && voice.statusPromise) return voice.statusPromise;
    const seq = ++voice.statusSeq;
    let run;
    run = (async () => {
      try {
        const res = await fetch('/api/voice/status', { cache: 'no-store', headers: { Accept: 'application/json' }, credentials: 'same-origin' });
        if (res.status === 401) { window.location.reload(); return null; }
        let data = null; try { data = await res.json(); } catch (_) {}
        if (!res.ok || !data || !data.ok) throw new Error((data && data.error) || ('http_' + res.status));
        if (seq !== voice.statusSeq) return voice.status || null;
        voice.status = data; voice.statusError = null;
        if (data.inbox) applyVoiceCounts(data.inbox);
        applyVoiceAvailability();
        return data;
      } catch (e) {
        if (seq === voice.statusSeq) { voice.statusError = String((e && e.message) || e); applyVoiceAvailability(); }
        return force ? null : (voice.status || null);
      } finally {
        if (voice.statusPromise === run) voice.statusPromise = null;
      }
    })();
    voice.statusPromise = run;
    return run;
  }

  function voiceSttOn() { const st = voice.status; return !!(st && st.enabled !== false && st.stt && st.stt.available); }
  function voiceReady() { const st = voice.status; return !!(st && st.ready); }

  function applyVoiceAvailability() {
    syncVoiceButtons();
  }

  function syncVoiceButtons() {
    const d = voice.dict, c = voice.call, st = voice.status;
    if (el.voiceMicBtn) {
      const on = !!d.active;
      el.voiceMicBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
      el.voiceMicBtn.classList.toggle('is-busy', !!d.starting);
      el.voiceMicBtn.classList.toggle('is-off', !!st && !voiceSttOn());
      el.voiceMicBtn.title = d.starting ? '正在打开麦克风…'
        : on ? '正在听写：再点一下结束，并把这句转成文字'
        : (st && !voiceSttOn()) ? '语音输入暂不可用：' + voiceUnavailableText(st, 'stt')
        : '语音输入：点一下开始说，再点一下结束；转成的文字会填进输入框';
    }
    if (el.voiceCallBtn) {
      const can = canCall(state.conv);
      el.voiceCallBtn.classList.toggle('is-on', !!c);
      el.voiceCallBtn.classList.toggle('is-off', !c && !!st && !voiceReady());
      el.voiceCallBtn.setAttribute('aria-pressed', c ? 'true' : 'false');
      el.voiceCallBtn.title = c ? '正在通话：点这里回到通话面板'
        : !can ? '实时通话支持可写的 Claude Code 会话；DeepSeek 会话可以用旁边的语音输入'
        : (st && !voiceReady()) ? '通话暂不可用：' + voiceUnavailableText(st, 'call')
        : '和 Claude 实时通话：免提交谈，它回答时会读给你听，每句话都记进想法收件箱';
    }
  }

  // ── microphone capture pipeline (shared by dictation and calls) ──
  async function openVoiceCapture(mode, key) {
    if (!VC) throw voiceUiError('语音组件没有加载，请刷新页面后再试。');
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      throw voiceUiError('这个页面不能使用麦克风：浏览器只允许 HTTPS 或 localhost 页面开启麦克风。请用 HTTPS 地址打开 Claude Desk。');
    }
    let stream;
    let gumPromise;
    let gumTimer = null;
    try { gumPromise = navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }, video: false }); }
    catch (e) { throw voiceUiError(voiceMicErrorCopy(e)); }
    try {
      stream = await Promise.race([
        gumPromise,
        new Promise((_, reject) => { gumTimer = setTimeout(() => reject(Object.assign(new Error('microphone_timeout'), { voiceTimeout: true })), 25000); }),
      ]);
    } catch (e) {
      // If the browser answers after we gave up, release the microphone right away.
      Promise.resolve(gumPromise).then((late) => { try { late.getTracks().forEach((t) => t.stop()); } catch (_) {} }, () => {});
      if (e && e.voiceTimeout) throw voiceUiError('浏览器迟迟没有回应麦克风请求。请检查地址栏里的麦克风权限，或者再点一次重试。');
      throw voiceUiError(voiceMicErrorCopy(e));
    } finally { clearTimeout(gumTimer); }
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) { try { stream.getTracks().forEach((t) => t.stop()); } catch (_) {} throw voiceUiError('这个浏览器不支持实时音频处理，请换用新版 Safari、Chrome 或 Edge。'); }
    let ctx;
    try { ctx = new Ctx({ latencyHint: 'interactive' }); } catch (_) { try { ctx = new Ctx(); } catch (e) { try { stream.getTracks().forEach((t) => t.stop()); } catch (_) {} throw voiceUiError('启动音频处理失败，请刷新页面后再试。'); } }
    try { if (ctx.state === 'suspended') await Promise.race([Promise.resolve(ctx.resume()).catch(() => {}), new Promise((r) => setTimeout(r, 1500))]); } catch (_) {}
    let source, sink;
    try {
      source = ctx.createMediaStreamSource(stream);
      sink = ctx.createGain(); sink.gain.value = 0;
    } catch (e) {
      try { stream.getTracks().forEach((t) => t.stop()); } catch (_) {}
      try { const p = ctx.close(); if (p && p.catch) p.catch(() => {}); } catch (_) {}
      throw voiceUiError('启动音频处理失败，请刷新页面后再试。');
    }
    const cap = { mode, key, stream, ctx, source, sink, node: null, resampler: VC.createResampler(ctx.sampleRate, 16000), closed: false, legacy: false, frames: 0, noAudioTimer: null, onNoAudio: null };
    let node = null;
    try {
      if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
        await Promise.race([ctx.audioWorklet.addModule('/assets/voice-pcm-worklet.js'), new Promise((_, reject) => setTimeout(() => reject(new Error('worklet_timeout')), 4000))]);
        node = new AudioWorkletNode(ctx, 'cad-voice-pcm', { numberOfInputs: 1, numberOfOutputs: 1 });
        node.port.onmessage = (ev) => handleVoiceCaptureFrame(cap, ev.data);
        source.connect(node); node.connect(sink); sink.connect(ctx.destination);
      } else {
        throw new Error('no_audio_worklet');
      }
    } catch (workletErr) {
      try {
        if (node) { try { if (node.port) node.port.onmessage = null; node.disconnect(); } catch (_) {} node = null; }
        node = ctx.createScriptProcessor(2048, 1, 1);
        cap.legacy = true;
        node.onaudioprocess = (ev) => { const d = ev.inputBuffer.getChannelData(0); handleVoiceCaptureFrame(cap, new Float32Array(d)); };
        source.connect(node); node.connect(sink); sink.connect(ctx.destination);
      } catch (e) {
        closeVoiceCapture(cap);
        throw voiceUiError('无法启动麦克风的音频处理，请刷新页面或换一个浏览器再试。');
      }
    }
    cap.node = node;
    // A stream can open yet deliver no audio at all (frozen audio service, muted device, broken Bluetooth route). Do not sit on "listening" forever.
    cap.noAudioTimer = setTimeout(() => {
      cap.noAudioTimer = null;
      if (cap.closed || cap.frames > 0) return;
      if (typeof cap.onNoAudio === 'function') cap.onNoAudio();
    }, 5000);
    return cap;
  }

  function closeVoiceCapture(cap) {
    if (!cap || cap.closed) return;
    cap.closed = true;
    if (cap.noAudioTimer) { clearTimeout(cap.noAudioTimer); cap.noAudioTimer = null; }
    cap.onNoAudio = null;
    try { if (cap.node) { if (cap.node.port) cap.node.port.onmessage = null; cap.node.onaudioprocess = null; cap.node.disconnect(); } } catch (_) {}
    try { cap.source.disconnect(); } catch (_) {}
    try { cap.sink.disconnect(); } catch (_) {}
    try { cap.stream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} }); } catch (_) {}
    try { const p = cap.ctx.close(); if (p && p.catch) p.catch(() => {}); } catch (_) {}
    if (voice.capture === cap) voice.capture = null;
  }

  function handleVoiceCaptureFrame(cap, frame) {
    if (!cap || cap.closed || voice.capture !== cap || !VC || !frame) return;
    cap.frames++;
    let pcm;
    try { pcm = cap.resampler.process(frame instanceof Float32Array ? frame : new Float32Array(frame)); } catch (_) { return; }
    if (!pcm || !pcm.length) return;
    if (cap.mode === 'dictation') handleDictationFrame(cap, pcm);
    else if (cap.mode === 'call') handleCallFrame(cap, pcm);
  }

  // ── dictation into the composer ──
  function setDictationStatus(text, tone = 'idle') {
    const node = el.dictationStatus; if (!node) return;
    if (!text) { node.hidden = true; node.textContent = ''; node.dataset.tone = ''; }
    else { node.hidden = false; node.textContent = text; node.dataset.tone = tone; }
    if (el.composerFoot) el.composerFoot.classList.toggle('is-dictating', !node.hidden);
    syncDockHeight();
  }

  // A doubtful sentence is never counted as dictated text; say so again when the session settles,
  // even if a later, clearer sentence succeeded in the same session.
  function dictationSummary(d) {
    const kept = d.withheld ? `识别存疑的 ${d.withheld} 句没有填入输入框，原录音和猜测已存入想法收件箱供核对` : '';
    if (!kept) return d.added ? '听写已结束，文字已填入输入框' : '听写已结束，没有识别到新的文字';
    return d.added ? `听写已结束：${kept}；其余文字已填入输入框。` : `听写已结束：${kept}。`;
  }

  async function startDictation() {
    const d = voice.dict;
    if (d.active || d.starting) return;
    if (!VC) { toast('语音组件没有加载，请刷新页面后再试', false); return; }
    if (!canWrite(state.conv) || el.composerDock.hidden) { toast('先在左侧打开一个可以发送指令的会话，再用语音输入', false); return; }
    if (state.prompt && state.prompt.kind === 'ask') { toast('请先回答上面的选择题，再用语音输入', false); return; }
    clearTimeout(d.hideTimer); d.hideTimer = null;
    d.withheld = 0; d.added = 0;
    const status = await loadVoiceStatus();
    if (!status || !status.stt || !status.stt.available) { toast('语音输入现在用不了：' + voiceUnavailableText(status, 'stt'), false); return; }
    if (d.active || d.starting) return;
    const key = state.selectedKey, token = ++d.startToken;
    d.starting = true; setDictationStatus('正在打开麦克风…', 'working'); syncVoiceButtons();
    let cap;
    try { cap = await openVoiceCapture('dictation', key); }
    catch (e) {
      if (d.startToken === token) { d.starting = false; syncVoiceButtons(); setDictationStatus(''); }
      toast('打不开麦克风：' + ((e && e.userMessage) || '请稍后再试'), false);
      return;
    }
    if (d.startToken !== token || state.selectedKey !== key) { closeVoiceCapture(cap); d.starting = false; syncVoiceButtons(); setDictationStatus(''); return; }
    d.starting = false; d.active = true; d.key = key; d.cap = cap;
    d.vad = VC.createVad({ endSilenceMs: 800, preRollMs: 320, minUtteranceMs: 350, maxUtteranceMs: 12000 });
    voice.capture = cap;
    cap.onNoAudio = () => {
      if (!d.active || d.cap !== cap) return;
      stopDictation({ silent: true });
      toast('麦克风打开了，但一直没有收到声音。请检查麦克风有没有被静音，或换一个输入设备后再试', false);
    };
    if (el.composer) el.composer.classList.add('is-dictating');
    syncVoiceButtons(); syncDockHeight();
    setDictationStatus('正在听写…说完停顿一下会自动转成文字', 'recording');
  }

  function stopDictation({ silent = false } = {}) {
    const d = voice.dict;
    if (!d.active && !d.starting) return;
    clearTimeout(d.hideTimer); d.hideTimer = null;
    if (d.starting) { d.startToken++; d.starting = false; syncVoiceButtons(); if (!d.active) setDictationStatus(''); return; }
    if (!d.active) return;
    const key = d.key, cap = d.cap, vad = d.vad;
    d.active = false; d.key = null; d.vad = null; d.cap = null;
    if (el.composer) el.composer.classList.remove('is-dictating');
    if (vad) {
      try { const ev = vad.flush(); if (ev && ev.type === 'end') queueDictationUtterance(key, ev.samples, ev.durationMs); } catch (_) {}
    }
    if (cap) closeVoiceCapture(cap);
    syncVoiceButtons(); syncDockHeight();
    if (d.pending > 0) setDictationStatus('正在把最后的话转成文字…', 'working');
    else if (!silent) {
      setDictationStatus(dictationSummary(d), d.withheld ? 'warn' : 'ok');
      d.hideTimer = setTimeout(() => { if (!d.active && d.pending === 0) setDictationStatus(''); }, d.withheld ? 5200 : 1800);
    } else setDictationStatus('');
  }

  function handleDictationFrame(cap, pcm) {
    const d = voice.dict;
    if (!d.active || !d.vad || d.cap !== cap) return;
    let events;
    try { events = d.vad.process(pcm); } catch (_) { return; }
    for (const ev of events) {
      if (!d.active || d.cap !== cap) break;
      if (ev.type === 'start') setDictationStatus('正在听你说…', 'recording');
      else if (ev.type === 'end') queueDictationUtterance(cap.key, ev.samples, ev.durationMs);
    }
  }

  function queueDictationUtterance(key, samples, durationMs) {
    const d = voice.dict;
    if (!VC || !samples || !samples.length) return;
    let wav;
    try { wav = VC.encodeWav(VC.floatToPcm16(samples), 16000); } catch (_) { return; }
    d.pending++;
    setDictationStatus(d.active ? '正在转写刚才那句…' : '正在把最后的话转成文字…', 'working');
    const run = async () => {
      let outcome = null, failure = null;
      try { outcome = await uploadDictationWav(wav); } catch (e) { failure = e; }
      d.pending = Math.max(0, d.pending - 1);
      if (failure) {
        const msg = (failure && failure.userMessage) || voiceErrorCopy(failure && failure.code);
        if (d.active) setDictationStatus('这句没转成：' + msg + ' 可以再说一次', 'error');
        else { toast('听写没有完成：' + msg, false); if (d.pending === 0) setDictationStatus(''); }
        return;
      }
      if (outcome && (outcome.reliable === false || outcome.uncertain === true)) {
        // A doubtful transcript is not the owner's words yet: keep the recording and flag the guess, but leave the composer untouched.
        if (outcome.saved && outcome.id) { bumpVoiceCounts('you', 1); scheduleVoiceCountsRefresh(); }
        const kept = !!(outcome.saved && outcome.id);
        if (kept) d.withheld++;
        const msg = kept ? '识别把握不大，这句没有填入输入框；原录音和猜测已存入想法收件箱，可以重听核对。' : '识别把握不大，这句没有填入输入框，可以再说一遍。';
        if (d.active) setDictationStatus(msg + (kept ? '' : ' 请再说一遍'), 'warn');
        else if (d.pending === 0) {
          setDictationStatus(kept ? dictationSummary(d) : '听写已结束：有一句识别把握不大，没有存入收件箱，也没有填入输入框。', 'warn');
          d.hideTimer = setTimeout(() => { if (!d.active && d.pending === 0) setDictationStatus(''); }, 5200);
        }
        return;
      }
      const text = outcome && typeof outcome.text === 'string' ? outcome.text.trim() : '';
      if (!text) {
        if (d.active) setDictationStatus('没听清，请再说一次', 'warn');
        else if (d.pending === 0) { setDictationStatus(dictationSummary(d), d.withheld ? 'warn' : 'ok'); d.hideTimer = setTimeout(() => { if (!d.active && d.pending === 0) setDictationStatus(''); }, d.withheld ? 5200 : 1800); }
        return;
      }
      appendDictationText(key, text);
      d.added++;
      if (d.active) setDictationStatus(d.pending > 0 ? '正在转写下一句…' : (d.withheld ? `已转成文字；有 ${d.withheld} 句识别存疑已存入收件箱。继续说，或点麦克风结束` : '已转成文字，继续说或点麦克风结束'), d.withheld ? 'warn' : 'ok');
      else if (d.pending === 0) {
        setDictationStatus(dictationSummary(d), d.withheld ? 'warn' : 'ok');
        d.hideTimer = setTimeout(() => { if (!d.active && d.pending === 0) setDictationStatus(''); }, d.withheld ? 5200 : 2200);
      }
    };
    d.chain = d.chain.then(run, run).catch(() => {});
  }

  async function uploadDictationWav(wav) {
    let res;
    try {
      res = await fetch('/api/voice/transcribe?save=0', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'audio/wav', 'Accept': 'application/json', 'X-Claude-Desk': 'voice' }, body: wav,
      });
    } catch (_) { throw voiceUiError('连接中断了，这句没有送去转写'); }
    if (res.status === 401) { window.location.reload(); throw voiceUiError('登录已失效'); }
    let data = null; try { data = await res.json(); } catch (_) {}
    if (!res.ok || !data || !data.ok) {
      const code = (data && data.error) || ('http_' + res.status);
      const err = voiceUiError(voiceErrorCopy(code)); err.code = code; throw err;
    }
    return data;
  }

  function appendDictationText(key, text) {
    if (!text || state.selectedKey !== key || !state.conv || !canWrite(state.conv)) return;
    const before = el.composerInput.value;
    const next = VC.joinDictation(before, text);
    if (next === before) return;
    el.composerInput.value = next;
    onComposerInput();
    try { const end = next.length; el.composerInput.setSelectionRange(end, end); } catch (_) {}
  }

  // ── hands-free call with the selected Claude Code session ──
  function canCall(conv) {
    if (!conv || !canWrite(conv)) return false;
    if (conv.source === 'mac') return conv.kind !== 'ds';
    return conv.source === 'win' && conv.kind === 'cc';
  }

  function voiceHex(byteCount) {
    const arr = new Uint8Array(byteCount);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(arr);
    else for (let i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
    return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  function newVoiceEntryId() { return 'v_' + voiceHex(8); }

  function latestVoiceConv() {
    if (state.pendingConv && state.pendingConv.key === state.selectedKey) return state.pendingConv;
    return state.conv;
  }
  function latestVoiceMessages() { const c = latestVoiceConv(); return c && Array.isArray(c.messages) ? c.messages : []; }

  function makeVoiceCall(conv) {
    return {
      id: 'c_' + voiceHex(8), key: state.selectedKey, convId: conv.id, source: conv.source, kind: conv.kind,
      title: conv.title || '当前会话', phase: 'starting', mode: 'message', awaitingAnswer: false, askingFp: null,
      turns: [], minimized: false, cap: null, vad: null, startToken: 0, speakToken: 0, pollTimer: null, ticking: false,
      error: null, pendingUpload: null, pendingSendText: null, pendingAnswer: null, speakJob: null, turn: null,
      spokenTruncated: false, spokenChars: 0, spokenOriginal: 0, startedAt: Date.now(), ended: false,
    };
  }

  function voiceCallVad() {
    return VC.createVad({ endSilenceMs: 800, preRollMs: 320, minUtteranceMs: 350, maxUtteranceMs: 12000 });
  }

  function primeVoiceAudio() {
    try {
      if (!VC) return;
      if (!voice.audio) { voice.audio = new Audio(); voice.audio.playsInline = true; voice.audio.setAttribute('playsinline', ''); }
      const audio = voice.audio;
      const url = URL.createObjectURL(new Blob([VC.encodeWav(new Int16Array(1600), 16000)], { type: 'audio/wav' }));
      voice.primeUrl = url;
      audio.muted = true; audio.src = url;
      const done = () => {
        if (voice.primeUrl !== url) return;
        voice.primeUrl = null;
        try { audio.pause(); } catch (_) {}
        audio.muted = false;
        try { audio.removeAttribute('src'); audio.load(); } catch (_) {}
        try { URL.revokeObjectURL(url); } catch (_) {}
      };
      const p = audio.play();
      if (p && p.then) p.then(done, done); else setTimeout(done, 250);
    } catch (_) {}
  }

  function clearVoiceAudioElement() {
    if (voice.audio) {
      voice.audio.onended = null; voice.audio.onerror = null;
      try { voice.audio.pause(); } catch (_) {}
      try { voice.audio.removeAttribute('src'); voice.audio.load(); } catch (_) {}
    }
    if (voice.audioUrl) { try { URL.revokeObjectURL(voice.audioUrl); } catch (_) {} voice.audioUrl = null; }
    if (voice.primeUrl) { try { URL.revokeObjectURL(voice.primeUrl); } catch (_) {} voice.primeUrl = null; }
  }

  function stopVoiceAudio() { clearVoiceAudioElement(); }

  function startVoiceCall() {
    if (voice.call) { openVoiceCallLayer(); return; }
    if (!VC) { toast('语音组件没有加载，请刷新页面后再试', false); return; }
    const conv = state.conv;
    if (!canCall(conv)) {
      toast(conv && canWrite(conv) ? '实时通话目前支持 Claude Code 会话；DeepSeek 会话可以用旁边的语音输入' : '先在左侧打开一个可发送的 Claude Code 会话，再开始通话', false);
      return;
    }
    if (state.prompt && state.prompt.kind === 'ask') { toast('Claude 正在等你回答屏幕上的选择题，请先作答或跳过这题，再开始通话', false); return; }
    if (conv.status === 'busy') { toast('Claude 正在处理上一轮，等它空闲一点再打给它', false); return; }
    stopDictation({ silent: true });
    primeVoiceAudio();
    const c = makeVoiceCall(conv);
    voice.call = c;
    el.callLayer.hidden = false; el.callPill.hidden = true; syncModalOpen();
    renderVoiceCall();
    c.pollTimer = setInterval(() => { callTick(c).catch(() => {}); }, 650);
    beginVoiceCallSetup(c).catch(() => {});
  }

  async function beginVoiceCallSetup(c) {
    if (voice.call !== c) return;
    c.phase = 'starting'; c.error = null; c.vad = null; c.detailOverride = '';
    renderVoiceCall();
    const token = ++c.startToken;
    const status = await loadVoiceStatus({ force: true });
    if (voice.call !== c || c.startToken !== token) return;
    if (!status || status.enabled === false || !status.stt || !status.stt.available || !status.tts || !status.tts.available) {
      const message = status ? voiceUnavailableText(status, (!status.stt || !status.stt.available) ? 'stt' : 'tts') : voiceUnavailableText(null, 'call');
      setVoiceCallError(c, { title: '语音通话现在用不了', message, retry: 'init', retryLabel: '再试一次' });
      return;
    }
    const conv = state.conv;
    if (state.selectedKey !== c.key || !conv || !canWrite(conv)) {
      setVoiceCallError(c, { title: '这个会话现在不能发送', message: '原来的会话已经关闭或变成只读。挂断后可以查看已经记下的内容。', retry: null });
      return;
    }
    let cap;
    try { cap = await openVoiceCapture('call', c.key); }
    catch (e) {
      if (voice.call !== c || c.startToken !== token) return;
      setVoiceCallError(c, { title: '打不开麦克风', message: (e && e.userMessage) || '请稍后再试。', retry: 'init', retryLabel: '重试打开麦克风' });
      return;
    }
    if (voice.call !== c || c.startToken !== token) { closeVoiceCapture(cap); return; }
    c.cap = cap; voice.capture = cap;
    cap.onNoAudio = () => {
      if (voice.call !== c || c.cap !== cap) return;
      closeVoiceCapture(cap); c.cap = null; if (voice.capture === cap) voice.capture = null;
      setVoiceCallError(c, { title: '一直没有收到声音', message: '麦克风已经打开了，但音频没有开始。请检查浏览器或系统的麦克风权限，或者换一个输入设备后再试。', retry: 'init', retryLabel: '重试打开麦克风' });
    };
    c.mode = 'message'; c.awaitingAnswer = false; c.error = null;
    startVoiceListening(c);
  }

  function startVoiceListening(c) {
    if (voice.call !== c) return;
    c.phase = 'listening'; c.error = null; c.vad = voiceCallVad();
    renderVoiceCall();
  }

  function handleCallFrame(cap, pcm) {
    const c = voice.call;
    if (!c || c.cap !== cap || !c.vad) return;
    if (c.phase !== 'listening' && c.phase !== 'hearing') return;
    let events;
    try { events = c.vad.process(pcm); } catch (_) { return; }
    for (const ev of events) {
      if (voice.call !== c || (c.phase !== 'listening' && c.phase !== 'hearing')) break;
      if (ev.type === 'start') { c.phase = 'hearing'; renderVoiceCall(); }
      else if (ev.type === 'discard') { c.phase = 'listening'; renderVoiceCall(); }
      else if (ev.type === 'end') { c.vad = null; beginVoiceCallUtterance(c, ev.samples, ev.durationMs); break; }
    }
  }

  function beginVoiceCallUtterance(c, samples, durationMs) {
    if (voice.call !== c) return;
    let wav;
    try { wav = VC.encodeWav(VC.floatToPcm16(samples), 16000); } catch (_) { setVoiceCallError(c, { title: '录音没有准备好', message: '刚才的音频没能编码，请再说一次。', retry: 'resume', retryLabel: '继续通话' }); return; }
    c.pendingUpload = { id: newVoiceEntryId(), wav, durMs: Math.round(Number(durationMs) || samples.length / 16) };
    c.phase = 'transcribing'; c.spokenTruncated = false;
    renderVoiceCall();
    uploadVoiceUtterance(c).catch(() => {});
  }

  async function uploadVoiceUtterance(c) {
    const pu = c.pendingUpload;
    if (!pu || voice.call !== c) return;
    const params = new URLSearchParams({ id: pu.id, call: c.id, dur: String(pu.durMs), skey: c.key, stitle: c.title });
    let res;
    try {
      res = await fetch('/api/voice/transcribe?' + params.toString(), {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'audio/wav', 'Accept': 'application/json', 'X-Claude-Desk': 'voice' }, body: pu.wav,
      });
    } catch (_) {
      if (voice.call !== c) return;
      setVoiceCallError(c, { title: '录音没有送到 Mac', message: '网络中断了。刚才那段话还在，可以重试这一句；重试不会重复记录。', retry: 'upload', retryLabel: '重试这一句' });
      return;
    }
    if (res.status === 401) { window.location.reload(); return; }
    let data = null; try { data = await res.json(); } catch (_) {}
    if (voice.call !== c) return;
    if (!res.ok || !data || !data.ok) {
      const code = (data && data.error) || ('http_' + res.status);
      setVoiceCallError(c, { title: '这句没转成文字', message: voiceErrorCopy(code) + ' 刚才的录音还在，可以重试这一句。', retry: 'upload', retryLabel: '重试这一句' });
      return;
    }
    c.pendingUpload = null;
    if (data.saved && data.id) { bumpVoiceCounts(data.speaker || 'you', 1); scheduleVoiceCountsRefresh(); }
    const text = typeof data.text === 'string' ? data.text.trim() : '';
    if (!text || data.noSpeech) { addVoiceCallTurn(c, 'note', '没有听清，请再说一次。'); startVoiceListening(c); return; }
    if (data.reliable === false || data.uncertain === true) {
      // Never hand a guess to Claude, and never treat it as a spoken answer. The guess and its audio stay for review.
      const kept = !!(data.saved && data.id);
      addVoiceCallTurn(c, 'note', kept
        ? '识别把握不大，刚才的猜测没有发给 Claude。原录音和猜测已保存在想法收件箱，请重听核对；也可以再说一遍。'
        : '识别把握不大，刚才的猜测没有发给 Claude，请再说一遍。');
      c.speakJob = { text: kept ? '刚才没听清，我先保留了录音，没有发给 Claude。请再说一遍。' : '刚才没听清，没有发给 Claude。请再说一遍。', caption: '', save: false, addCaption: false, kind: 'retry' };
      speakCallText(c, c.speakJob).catch(() => {});
      return;
    }
    addVoiceCallTurn(c, 'you', text, { entryId: data.id || null });
    if (c.mode === 'answer' && c.awaitingAnswer) { handleSpokenAnswer(c, text); return; }
    sendCallTranscript(c, text).catch(() => {});
  }

  function addVoiceCallTurn(c, role, text, extra = {}) {
    if (!c) return;
    c.turns.push({ role, text: String(text || ''), at: Date.now(), ...extra });
    if (c.turns.length > 400) c.turns.splice(0, c.turns.length - 400);
  }

  function callEndpoint(conv) {
    if (!conv) return '';
    if (conv.source === 'mac') return `/api/conversation/mac/${enc(conv.id)}/messages`;
    if (conv.source === 'win') return `/api/conversation/win/${enc(conv.kind)}/${enc(conv.id)}/messages`;
    return '';
  }

  function callSendErrorCopy(code) {
    switch (code) {
      case 'queue_full': return '等着发送的指令太多了，Claude 一时接不住。这句话已经记进收件箱。';
      case 'message_too_long': return '这句话太长了，超过了单次发送的字数上限。它已经记进收件箱。';
      case 'empty_message': case 'invalid_message': return '这句话是空的，没有发出去。';
      case 'invalid_characters': return '转写里有终端控制字符，没法送进窗口。它已经记进收件箱。';
      case 'read_only_session': return '这是只读会话，不能发送。';
      case 'unmanaged_window': return '这个窗口现在不能从网页写入，只有受管窗口或保持打开的原始终端可以。';
      case 'window_closed': return '这个窗口已经关闭，这句话没有送到。它已经记进收件箱。';
      case 'window_busy': return 'Claude 还在忙上一轮，这句话暂时没送进去。它已经记进收件箱，可以稍后重试发送或继续通话。';
      case 'prompt_waiting': return 'Claude 正在等你回答屏幕上的选择题，这句话没有送进去。它已经记进收件箱，作答后再发。';
      case 'remote_unavailable': case 'remote_timeout': return '暂时联系不上 Windows 工作站，这句话已经记进收件箱。';
      case 'remote_auth_expired': return 'Windows 桥的登录已过期，这句话已经记进收件箱。';
      case 'remote_error': case 'remote_send_rejected': return 'Windows 桥没有接受这句话，它已经记进收件箱。';
      case 'not_found': return '找不到这个会话了，这句话已经记进收件箱。';
      case 'cwd_missing': case 'cwd_not_allowed': return '工作目录不存在或还没被信任，打不开窗口。这句话已经记进收件箱。';
      case 'service_stopping': case 'send_unavailable': return '发送服务暂时不可用，这句话已经记进收件箱。';
      case 'body_too_large': return '这句话超出了单次发送的大小上限。它已经记进收件箱。';
      default: return '这句话没有送进会话，它已经记进收件箱，可以稍后重发。';
    }
  }

  async function sendCallTranscript(c, text) {
    if (voice.call !== c) return;
    c.pendingSendText = text;
    c.phase = 'sending'; c.error = null;
    renderVoiceCall();
    const conv = state.conv;
    if (state.selectedKey !== c.key || !conv || !canWrite(conv)) {
      setVoiceCallError(c, { title: '会话已经不能发送', message: '原来的会话被切换、关闭或变成只读。这句话已经记进想法收件箱，挂断后可以在那里找到。', retry: null });
      return;
    }
    const endpoint = callEndpoint(conv);
    if (!endpoint) { setVoiceCallError(c, { title: '这种会话不能发送', message: '这句话已经记进想法收件箱。', retry: null }); return; }
    const baseline = latestVoiceMessages().length;
    let res;
    try {
      res = await fetch(endpoint, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Claude-Desk': 'send' },
        body: JSON.stringify({ message: text }),
      });
    } catch (_) {
      if (voice.call !== c) return;
      setVoiceCallError(c, { title: '这句话没有送到 Claude', message: '网络中断了。它已经记进想法收件箱，可以重试发送或继续通话。', retry: 'send', retryLabel: '重试发送' });
      return;
    }
    if (res.status === 401) { window.location.reload(); return; }
    let data = null; try { data = await res.json(); } catch (_) {}
    if (voice.call !== c) return;
    if (!res.ok || !data || !data.ok || !data.outbox) {
      const code = (data && data.error) || ('http_' + res.status);
      setVoiceCallError(c, { title: '这句话没有送到 Claude', message: callSendErrorCopy(code), retry: code === 'prompt_waiting' ? null : 'send', retryLabel: '重试发送' });
      return;
    }
    c.pendingSendText = null;
    const acceptedId = typeof data.outbox.enqueuedId === 'string' && data.outbox.enqueuedId ? data.outbox.enqueuedId : (typeof data.outbox.id === 'string' ? data.outbox.id : null);
    c.turn = { baseline, text, jobId: acceptedId, startedAt: Date.now(), terminalAt: null, handled: new Set(), replySpoken: false };
    if (state.selectedKey === c.key) updateOutbox(c.key, data.outbox);
    c.phase = 'waiting'; renderVoiceCall();
    setTimeout(() => { callTick(c).catch(() => {}); }, 60);
  }

  function voicePromptSpeech(p, replyText) {
    const all = Array.isArray(p.options) ? p.options.filter((o) => o && typeof o === 'object') : [];
    const opts = all.filter((o) => !o.other);
    const lines = [];
    if (replyText) lines.push(replyText);
    const ask = String(p.question || '需要你做一个选择').trim();
    lines.push(`Claude 想问你：${ask}${/[。？！?!…：:；;.”」』）)]$/.test(ask) ? '' : '。'}`);
    if (opts.length) {
      lines.push('选项有：' + opts.map((o) => `第 ${Number(o.index)} 项，${o.label}${o.description ? '，' + o.description : ''}`).join('；') + '。');
      if (p.multiSelect) lines.push('这是多选题，语音里只可以说「跳过」，其他请到屏幕上点选。');
      else lines.push('说出选项的内容或编号，也可以说「跳过」。');
    } else lines.push('这道题需要在屏幕上作答。');
    if (all.some((o) => o.other)) lines.push('需要自己输入文字的那一项，请到屏幕上填写。');
    return lines.join('\n');
  }

  function handleCallPrompt(c, p) {
    if (voice.call !== c || !p || p.kind !== 'ask') return;
    const fp = p.fingerprint || 'ask';
    if (!c.turn) c.turn = { baseline: null, jobId: state.outbox ? state.outbox.id : null, handled: new Set(), replySpoken: true, terminalAt: null, startedAt: Date.now() };
    if (!c.turn.handled) c.turn.handled = new Set();
    if (c.turn.handled.has(fp)) return;
    c.turn.handled.add(fp);
    let reply = '';
    if (!c.turn.replySpoken && typeof c.turn.baseline === 'number') {
      const msgs = latestVoiceMessages();
      if (msgs.length > c.turn.baseline) reply = VC.extractNewReply(msgs, c.turn.baseline);
    }
    c.turn.replySpoken = true;
    const speech = voicePromptSpeech(p, reply);
    c.mode = 'answer'; c.awaitingAnswer = true; c.askingFp = fp; c.pendingAnswer = null; c.vad = null;
    c.speakJob = { text: speech, caption: speech, save: true, addCaption: true, kind: 'question' };
    speakCallText(c, c.speakJob).catch(() => {});
  }

  async function handleSpokenAnswer(c, text) {
    if (voice.call !== c) return;
    const p = state.prompt && state.promptKey === c.key && state.prompt.kind === 'ask' ? state.prompt : null;
    if (!p || !c.awaitingAnswer) {
      c.awaitingAnswer = false; c.mode = 'message'; c.askingFp = null;
      if (!p) { sendCallTranscript(c, text).catch(() => {}); return; }
    }
    const decision = VC.matchSpokenChoice(text, p);
    if (!decision) {
      const hint = p.multiSelect
        ? '这是多选题，语音里只能回答说「跳过」；其他选项请到屏幕上点选。'
        : '我没听清你想选哪一个。请说出选项的内容，或者说第几个选项，也可以说「跳过」。';
      addVoiceCallTurn(c, 'note', hint);
      c.speakJob = { text: hint, caption: '', save: false, addCaption: false, kind: 'hint' };
      speakCallText(c, c.speakJob).catch(() => {});
      return;
    }
    c.pendingAnswer = { decision, fp: p.fingerprint, prompt: p, text };
    submitCallAnswer(c).catch(() => {});
  }

  async function submitCallAnswer(c) {
    if (voice.call !== c) return;
    const pending = c.pendingAnswer;
    if (!pending) { startVoiceListening(c); return; }
    const p = state.prompt;
    if (!p || state.promptKey !== c.key || p.fingerprint !== pending.fp) {
      c.pendingAnswer = null;
      if (p && p.kind === 'ask') {
        c.awaitingAnswer = true; c.askingFp = p.fingerprint;
        if (c.turn) c.turn.handled.delete(p.fingerprint);
        handleCallPrompt(c, p);
      } else { c.awaitingAnswer = false; c.askingFp = null; c.mode = 'message'; startVoiceListening(c); }
      return;
    }
    c.phase = 'answering'; c.error = null; renderVoiceCall();
    const result = await answerPromptAction(pending.decision.action, pending.decision.index);
    if (voice.call !== c) return;
    if (result && result.ok) {
      c.pendingAnswer = null; c.awaitingAnswer = false; c.askingFp = null; c.mode = 'message';
      const chosen = pending.decision.action === 'cancel' ? '跳过这题' : ((pending.prompt.options || []).find((o) => Number(o.index) === Number(pending.decision.index))?.label || '你的选择');
      addVoiceCallTurn(c, 'note', pending.decision.action === 'cancel' ? '好，跳过这题。' : '已替你选择：' + chosen);
      if (c.turn) { c.turn.baseline = latestVoiceMessages().length; c.turn.replySpoken = false; c.turn.terminalAt = null; if (!c.turn.handled) c.turn.handled = new Set(); c.turn.handled.add(pending.fp); }
      c.phase = 'waiting'; renderVoiceCall();
      setTimeout(() => { callTick(c).catch(() => {}); }, 80);
      return;
    }
    const code = result && result.code ? result.code : 'answer_failed';
    if (code === 'switched') return;
    if (code === 'prompt_changed' || code === 'prompt_gone') {
      c.pendingAnswer = null;
      const nowPrompt = state.prompt && state.promptKey === c.key && state.prompt.kind === 'ask' ? state.prompt : null;
      if (nowPrompt && nowPrompt.fingerprint !== pending.fp) {
        c.awaitingAnswer = true; c.askingFp = nowPrompt.fingerprint;
        if (c.turn) c.turn.handled.delete(nowPrompt.fingerprint);
        handleCallPrompt(c, nowPrompt);
      } else {
        c.awaitingAnswer = false; c.askingFp = null; c.mode = 'message'; c.phase = 'waiting'; renderVoiceCall();
        setTimeout(() => { callTick(c).catch(() => {}); }, 80);
      }
      return;
    }
    setVoiceCallError(c, { title: '选择没有送进窗口', message: (result && result.message) || '这次选择没有送出，可以重试这个选择。', retry: 'answer', retryLabel: '重试这个选择' });
  }

  async function callTick(c) {
    if (voice.call !== c || c.ticking || c.ended) return;
    if (state.selectedKey !== c.key) { endVoiceCall({ reason: 'switched', quiet: true }); return; }
    if (!state.conv || !['waiting', 'listening', 'hearing'].includes(c.phase)) return;
    c.ticking = true;
    try {
      const needNet = c.phase === 'waiting' || c.mode === 'answer' || c.awaitingAnswer;
      if (needNet) {
        try { await fetchCurrent(); } catch (_) {}
        if (voice.call !== c) return;
        if (state.selectedKey === c.key && state.conv && promptPollable(state.conv)) { try { await refreshPrompt(c.key); } catch (_) {} }
        if (voice.call !== c) return;
      }
      const cur = latestVoiceConv();
      const prompt = state.prompt && state.promptKey === c.key && state.prompt.kind === 'ask' && cur && cur.live ? state.prompt : null;
      if (c.phase === 'waiting') { callWaitingTick(c, cur, prompt); return; }
      if ((c.phase === 'listening' || c.phase === 'hearing')) {
        if (c.mode === 'answer' && c.awaitingAnswer) {
          if (prompt && c.askingFp && prompt.fingerprint === c.askingFp) return;
          if (prompt) {
            if (!c.turn || !c.turn.handled || !c.turn.handled.has(prompt.fingerprint)) { c.vad = null; handleCallPrompt(c, prompt); }
            return;
          }
          c.awaitingAnswer = false; c.askingFp = null; c.mode = 'message'; c.vad = null;
          addVoiceCallTurn(c, 'note', '屏幕上的选择题已经结束了。');
          startVoiceListening(c);
          return;
        }
        if (c.mode === 'message' && prompt && (!c.turn || !c.turn.handled || !c.turn.handled.has(prompt.fingerprint))) {
          c.vad = null;
          handleCallPrompt(c, prompt);
        }
      }
    } finally { c.ticking = false; }
  }

  function callWaitingTick(c, cur, prompt) {
    if (voice.call !== c || c.phase !== 'waiting' || !c.turn) return;
    if (prompt) {
      const fp = prompt.fingerprint || 'ask';
      if (!c.turn.handled) c.turn.handled = new Set();
      if (!c.turn.handled.has(fp)) { handleCallPrompt(c, prompt); return; }
    } else if (c.turn.handled && c.turn.handled.size) c.turn.handled.clear();
    const ob = state.outbox;
    if (c.turn.jobId == null) { callFallbackTurnCheck(c, cur); return; }
    if (!ob) return;
    if (ob.id !== c.turn.jobId) {
      if (ob.state === 'error' && ob.error === 'service_restarted') {
        c.turn = null;
        setVoiceCallError(c, { title: 'Claude Desk 刚重启过', message: '重启前这句话可能已经送到窗口，也可能没有。为避免重复发送，没有自动重试；请先看屏幕确认。', retry: 'resume', retryLabel: '继续通话' });
      }
      return;
    }
    if (ob.state === 'running' || ob.state === 'queued' || ob.state === 'waiting') { c.turn.terminalAt = null; return; }
    if (ob.state === 'done') {
      if (!c.turn.terminalAt) c.turn.terminalAt = Date.now();
      const msgs = cur && Array.isArray(cur.messages) ? cur.messages : [];
      let reply = '';
      try { reply = VC.extractNewReply(msgs, c.turn.baseline); } catch (_) {}
      if (reply) {
        c.turn.replySpoken = true; c.turn.terminalAt = null;
        c.mode = 'message'; c.awaitingAnswer = false; c.askingFp = null;
        c.speakJob = { text: reply, caption: reply, save: true, addCaption: true, kind: 'reply' };
        speakCallText(c, c.speakJob).catch(() => {});
        return;
      }
      if (Date.now() - c.turn.terminalAt > 1600) {
        c.turn = null;
        addVoiceCallTurn(c, 'note', 'Claude 这一轮没有文字回复，详细过程在会话里。');
        c.mode = 'message';
        startVoiceListening(c);
      }
      return;
    }
    if (ob.state === 'error') {
      const code = ob.error || '';
      c.turn = null;
      setVoiceCallError(c, { title: '这一轮没有完成', message: outboxErrorCopy(code), retry: 'resume', retryLabel: '继续通话' });
      return;
    }
    if (ob.state === 'paused') {
      c.turn = null;
      setVoiceCallError(c, { title: '这一轮被暂停了', message: '你在终端里中断了这一轮，或者 Claude Desk 暂停了它。继续通话后可以再说一次。', retry: 'resume', retryLabel: '继续通话' });
      return;
    }
    if (ob.state === 'recalled') {
      c.turn = null;
      setVoiceCallError(c, { title: '这句话被撤回了', message: '待发的消息被撤回了，所以这一轮没有回复。原文还在想法收件箱里。', retry: 'resume', retryLabel: '继续通话' });
    }
  }

  // Only used when a call answers a question that was not sent by the call itself (no outbox job to watch).
  function callFallbackTurnCheck(c, cur) {
    if (!c.turn || typeof c.turn.baseline !== 'number') return;
    const msgs = cur && Array.isArray(cur.messages) ? cur.messages : [];
    let reply = '';
    try { reply = VC.extractNewReply(msgs, c.turn.baseline); } catch (_) {}
    const busy = !!cur && (cur.status === 'busy' || cur.status === 'waiting');
    if (reply && cur && !busy) {
      if (!c.turn.terminalAt) c.turn.terminalAt = Date.now();
      if (Date.now() - c.turn.terminalAt < 350) return;
      c.turn.replySpoken = true; c.turn.terminalAt = null;
      c.mode = 'message'; c.awaitingAnswer = false; c.askingFp = null;
      c.speakJob = { text: reply, caption: reply, save: true, addCaption: true, kind: 'reply' };
      speakCallText(c, c.speakJob).catch(() => {});
    } else c.turn.terminalAt = null;
  }

  async function postVoiceInboxEntry(payload, { retries = 2 } = {}) {
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await fetch('/api/voice/inbox/add', {
          method: 'POST', credentials: 'same-origin', cache: 'no-store',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Claude-Desk': 'send' }, body: JSON.stringify(payload),
        });
        if (res.status === 401) { window.location.reload(); return null; }
        let data = null; try { data = await res.json(); } catch (_) {}
        if (res.ok && data && data.ok) {
          if (!data.duplicate) { bumpVoiceCounts((data.entry && data.entry.speaker) || payload.speaker || 'you', 1); scheduleVoiceCountsRefresh(); }
          return (data && data.entry) || null;
        }
        if (res.status >= 500 || res.status === 429) { await voiceSleep(500 * (attempt + 1)); continue; }
        return null;
      } catch (_) { await voiceSleep(500 * (attempt + 1)); }
    }
    return null;
  }

  function saveCallClaudeEntry(c, text) {
    // Claude's words are kept in the same private journal, tagged with the call and session they belong to.
    postVoiceInboxEntry({ text, speaker: 'claude', source: 'reply', callId: c.id, session: { key: c.key, title: c.title } }).catch(() => {});
  }

  async function speakCallText(c, job) {
    if (voice.call !== c || !job) return;
    const token = ++c.speakToken;
    c.phase = 'speaking'; c.error = null; c.spokenTruncated = false; c.spokenChars = 0; c.spokenOriginal = 0;
    if (job.addCaption !== false && !job.captionAdded) { job.captionAdded = true; addVoiceCallTurn(c, 'claude', job.caption != null ? job.caption : job.text); }
    if (job.save && !job.saved) { job.saved = true; saveCallClaudeEntry(c, job.saveText != null ? job.saveText : job.text); }
    renderVoiceCall();
    let res;
    try {
      res = await fetch('/api/voice/speak', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Claude-Desk': 'send' },
        body: JSON.stringify({ text: job.text }),
      });
    } catch (_) {
      if (voice.call !== c || c.speakToken !== token) return;
      setVoiceCallError(c, { title: '朗读没有开始', message: '连接中断了。回复已经在文字稿里，可以重试朗读。', retry: 'speak', retryLabel: '重试朗读' });
      return;
    }
    if (voice.call !== c || c.speakToken !== token) return;
    if (!res.ok) {
      let data = null; try { data = await res.json(); } catch (_) {}
      const code = (data && (data.error || data.message)) || ('http_' + res.status);
      if (res.status === 422 || code === 'nothing_to_speak') {
        c.speakJob = null;
        addVoiceCallTurn(c, 'note', '这条回复里没有可以朗读的文字，已经留在文字稿里。');
        onVoiceSpeechFinished(c);
        return;
      }
      setVoiceCallError(c, { title: '朗读没有成功', message: voiceErrorCopy(code), retry: 'speak', retryLabel: '重试朗读' });
      return;
    }
    let blob;
    try { blob = await res.blob(); } catch (_) {
      if (voice.call !== c || c.speakToken !== token) return;
      setVoiceCallError(c, { title: '朗读没有传完', message: '连接中断了。回复已经在文字稿里，可以重试朗读。', retry: 'speak', retryLabel: '重试朗读' });
      return;
    }
    if (voice.call !== c || c.speakToken !== token) return;
    c.spokenTruncated = res.headers.get('x-desk-spoken-truncated') === '1';
    c.spokenChars = Number(res.headers.get('x-desk-spoken-chars') || 0);
    c.spokenOriginal = Number(res.headers.get('x-desk-spoken-original') || 0);
    if (c.spokenTruncated) renderVoiceCall();
    playVoiceAudioBlob(c, token, blob);
  }

  async function playVoiceAudioBlob(c, token, blob) {
    if (voice.call !== c || c.speakToken !== token) return;
    clearVoiceAudioElement();
    if (!voice.audio) { voice.audio = new Audio(); voice.audio.playsInline = true; voice.audio.setAttribute('playsinline', ''); }
    const audio = voice.audio;
    const url = URL.createObjectURL(blob);
    voice.audioUrl = url;
    audio.muted = false; audio.volume = 1;
    audio.onended = () => {
      if (voice.call !== c || c.speakToken !== token) return;
      audio.onended = null; audio.onerror = null;
      onVoiceSpeechFinished(c);
    };
    audio.onerror = () => {
      if (voice.call !== c || c.speakToken !== token) return;
      audio.onended = null; audio.onerror = null;
      setVoiceCallError(c, { title: '朗读没有播放出来', message: '浏览器没法播放这段语音。回复已经在文字稿和收件箱里，可以重试朗读。', retry: 'speak', retryLabel: '重试朗读' });
    };
    audio.src = url;
    try { await audio.play(); }
    catch (e) {
      if (voice.call !== c || c.speakToken !== token) return;
      audio.onended = null; audio.onerror = null;
      setVoiceCallError(c, { title: '朗读被浏览器拦住了', message: '点「重试朗读」再试一次；如果仍然没有声音，检查手机是否静音或连着别的蓝牙音频设备。回复已经在文字稿和收件箱里。', retry: 'speak', retryLabel: '重试朗读' });
    }
  }

  function onVoiceSpeechFinished(c) {
    if (voice.call !== c) return;
    clearVoiceAudioElement();
    c.speakJob = null;
    startVoiceListening(c);
  }

  function interruptVoiceSpeech() {
    const c = voice.call;
    if (!c || c.phase !== 'speaking') return;
    c.speakToken++;
    clearVoiceAudioElement();
    c.speakJob = null;
    startVoiceListening(c);
  }

  function setVoiceCallError(c, info) {
    if (voice.call !== c) return;
    stopVoiceAudio();
    c.vad = null;
    c.error = { title: info.title || '通话暂时停住了', message: info.message || '请稍后再试。', retry: info.retry || null, retryLabel: info.retryLabel || '继续通话' };
    c.phase = 'error';
    if (!c.error.retry && c.cap) {
      const dead = c.cap; c.cap = null; if (voice.capture === dead) voice.capture = null;
      closeVoiceCapture(dead);
    }
    renderVoiceCall();
  }

  function retryVoiceCall() {
    const c = voice.call;
    if (!c || c.phase !== 'error' || !c.error) return;
    const err = c.error;
    c.error = null;
    if (err.retry === 'init') {
      if (c.cap) { const old = c.cap; c.cap = null; if (voice.capture === old) voice.capture = null; closeVoiceCapture(old); }
      beginVoiceCallSetup(c).catch(() => {}); return;
    }
    if (err.retry === 'upload' && c.pendingUpload) { c.phase = 'transcribing'; renderVoiceCall(); uploadVoiceUtterance(c).catch(() => {}); return; }
    if (err.retry === 'send' && typeof c.pendingSendText === 'string') { sendCallTranscript(c, c.pendingSendText).catch(() => {}); return; }
    if (err.retry === 'speak' && c.speakJob) { speakCallText(c, c.speakJob).catch(() => {}); return; }
    if (err.retry === 'answer' && c.pendingAnswer) { submitCallAnswer(c).catch(() => {}); return; }
    c.phase = 'listening'; c.error = null; startVoiceListening(c);
  }

  function endVoiceCall({ reason = '', quiet = false } = {}) {
    const c = voice.call;
    if (!c) return;
    const wasTranscribing = c.phase === 'transcribing';
    voice.call = null; c.ended = true; c.startToken++; c.speakToken++;
    if (c.pollTimer) { clearInterval(c.pollTimer); c.pollTimer = null; }
    c.vad = null;
    const cap = c.cap; c.cap = null;
    stopVoiceAudio();
    if (cap) closeVoiceCapture(cap);
    if (voice.capture && voice.capture.mode === 'call') voice.capture = null;
    el.callLayer.hidden = true; el.callPill.hidden = true;
    syncModalOpen();
    if (wasTranscribing) setTimeout(() => { refreshVoiceCounts(); }, 2600);
    if (!quiet && reason === 'switched') toast('已切换会话，通话结束。你说过的话都留在想法收件箱里');
  }

  function minimizeVoiceCall() {
    const c = voice.call; if (!c) return;
    c.minimized = true;
    el.callLayer.hidden = true; el.callPill.hidden = false;
    syncModalOpen(); renderVoiceCallPill(c);
  }

  function openVoiceCallLayer() {
    const c = voice.call; if (!c) return;
    c.minimized = false;
    el.callPill.hidden = true; el.callLayer.hidden = false;
    syncModalOpen(); renderVoiceCall();
    try { el.callCard.focus({ preventScroll: true }); } catch (_) {}
  }

  function voiceCallCopy(c) {
    const title = c.title || '当前会话';
    switch (c.phase) {
      case 'starting': return { status: '正在准备通话…', detail: '正在检查本机语音引擎并打开麦克风。首次使用需要允许浏览器访问麦克风。' };
      case 'listening':
        if (c.mode === 'answer') return { status: '请说出你的选择…', detail: '说出选项的内容或编号，也可以说「跳过」。' };
        return { status: '请说，我在听…', detail: '说完停顿一下，我会转成文字发给 Claude，同时记进想法收件箱。' };
      case 'hearing': return { status: '正在听你说…', detail: c.mode === 'answer' ? '说完停顿一下，我会把你的选择告诉 Claude。' : '说完停顿一下，我会转成文字发给 Claude。' };
      case 'transcribing': return { status: '正在转成文字…', detail: '本机 whisper.cpp 离线识别，录音只保存在这台 Mac 上。' };
      case 'sending': return { status: '正在发给 Claude…', detail: '这句话已经记进想法收件箱，正在送进会话。' };
      case 'answering': return { status: '正在把选择告诉 Claude…', detail: '你的回答正在送进窗口。' };
      case 'waiting': return { status: '等 Claude 回复…', detail: `已发给「${title}」。它回答时我会读给你听，回复也会留在文字稿里。` };
      case 'speaking':
        if (c.spokenTruncated) return { status: '正在读回复…', detail: `回复较长，只朗读了前 ${c.spokenChars || ''} 字${c.spokenOriginal ? `（全文约 ${c.spokenOriginal} 字）` : ''}，完整内容在文字稿和收件箱里。` };
        if (c.speakJob && c.speakJob.kind === 'retry') return { status: '请听一句提示…', detail: '刚才那句识别把握不大，没有发给 Claude。原录音和猜测已保存在想法收件箱供核对；听完请再说一遍。' };
        if (c.speakJob && c.speakJob.kind === 'hint') return { status: '请再听我说一句…', detail: '没听清你的选择，我在给你一点提示。' };
        if (c.mode === 'answer') return { status: 'Claude 在等你的选择…', detail: '正在朗读问题和选项 · 听完直接说出你的选择。' };
        return { status: 'Claude 正在回答…', detail: '正在朗读回复 · 点「打断朗读」可以随时插话。' };
      case 'error': return { status: (c.error && c.error.title) || '通话暂时停住了', detail: (c.error && c.error.message) || '请稍后再试。' };
      default: return { status: '通话中', detail: '' };
    }
  }

  function renderVoiceCall() {
    const c = voice.call; if (!c || !el.callLayer) return;
    const orb = el.callOrb;
    if (orb) orb.dataset.state = c.phase;
    if (el.callCard) { el.callCard.dataset.phase = c.phase; el.callCard.dataset.mode = c.mode || 'message'; }
    if (el.callTitle) el.callTitle.textContent = '和 Claude 说话';
    if (el.callTarget) el.callTarget.textContent = `正在和「${c.title || '当前会话'}」通话`;
    const copy = voiceCallCopy(c);
    if (el.callStatus) el.callStatus.textContent = copy.status;
    if (el.callDetail) el.callDetail.textContent = copy.detail;
    if (el.callInterrupt) el.callInterrupt.hidden = c.phase !== 'speaking';
    if (el.callRetry) {
      const show = c.phase === 'error' && !!(c.error && c.error.retry);
      el.callRetry.hidden = !show;
      if (show) el.callRetry.textContent = c.error.retryLabel || '继续通话';
    }
    if (el.callEndLabel) el.callEndLabel.textContent = c.phase === 'error' ? '结束通话' : '挂断';
    renderVoiceCallCaptions(c);
    renderVoiceCallPill(c);
  }

  function renderVoiceCallCaptions(c) {
    const node = el.callCaptions; if (!node) return;
    const list = c.turns || [];
    const pending = c.phase === 'transcribing';
    const shown = list.slice(-16);
    const sig = `${list.length}|${shown.length ? shown[shown.length - 1].at : 0}|${pending ? 't' : ''}`;
    if (node.dataset.sig === sig) return;
    node.dataset.sig = sig;
    let html = '';
    if (list.length > shown.length) html += `<p class="call-cap-more">前面还有 ${list.length - shown.length} 句，全部保存在想法收件箱</p>`;
    for (const t of shown) {
      if (t.role === 'note') { html += `<p class="call-cap-note">${esc(t.text)}</p>`; continue; }
      const who = t.role === 'you' ? '你' : 'Claude';
      html += `<div class="call-cap ${t.role === 'you' ? 'you' : 'claude'}"><span class="call-cap-who">${who}</span><p dir="auto">${esc(t.text)}</p></div>`;
    }
    if (pending) html += '<div class="call-cap you pending"><span class="call-cap-who">你</span><p>正在转成文字…</p></div>';
    if (!html) html = '<p class="call-cap-empty">通话文字会实时出现在这里</p>';
    node.innerHTML = html;
    node.scrollTop = node.scrollHeight;
  }

  function renderVoiceCallPill(c) {
    if (!c || !el.callPill) return;
    const orb = c.phase;
    if (el.callPillDot) el.callPillDot.dataset.state = orb;
    const copy = voiceCallCopy(c);
    if (el.callPillTitle) el.callPillTitle.textContent = copy.status;
    if (el.callPillSub) el.callPillSub.textContent = `和「${c.title || '当前会话'}」通话中 · 点此回到通话`;
  }

  // ── idea inbox ──
  function paintVoiceInboxStatus() {
    const node = el.inboxStatus; if (!node) return;
    const ib = voice.inbox;
    if (!ib.status) { node.hidden = true; node.textContent = ''; node.dataset.tone = 'idle'; return; }
    node.hidden = false; node.textContent = ib.status; node.dataset.tone = ib.statusTone || 'idle';
  }

  function setVoiceInboxStatus(text, tone = 'idle', { sticky = false } = {}) {
    const ib = voice.inbox;
    clearTimeout(ib.statusTimer); ib.statusTimer = null;
    ib.status = text || ''; ib.statusTone = tone || 'idle';
    paintVoiceInboxStatus();
    if (text && !sticky) ib.statusTimer = setTimeout(() => { if (ib.status === text) { ib.status = ''; ib.statusTone = 'idle'; paintVoiceInboxStatus(); } }, 3800);
  }

  function inboxSendTarget() {
    const conv = state.conv;
    if (!conv || !canWrite(conv) || !conv.id) return { ok: false, title: '' };
    return { ok: true, key: state.selectedKey, title: conv.title || '当前会话', conv };
  }

  function inboxTimeLabel(ts) {
    const n = Number(ts); if (!Number.isFinite(n) || n <= 0) return '';
    const d = new Date(n);
    if (!Number.isFinite(d.getTime())) return '';
    const diff = dayNumber(n) - dayNumber(Date.now());
    if (diff === 0) return `今天 ${formatHM(n)}`;
    if (diff === -1) return `昨天 ${formatHM(n)}`;
    const sameYear = d.getFullYear() === new Date().getFullYear();
    return `${sameYear ? '' : d.getFullYear() + '年'}${d.getMonth() + 1}月${d.getDate()}日 ${formatHM(n)}`;
  }

  function inboxSourceLabel(e) {
    if (e.speaker === 'claude') return 'Claude 回复';
    if (e.source === 'call') return '通话';
    if (e.source === 'manual') return '手写';
    if (e.source === 'note') return '口述';
    return '记录';
  }

  function formatVoiceDuration(ms) {
    const n = Number(ms); if (!Number.isFinite(n) || n <= 0) return '';
    const s = n / 1000;
    if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)} 秒`;
    return `${Math.floor(s / 60)} 分 ${Math.round(s % 60)} 秒`;
  }

  function inboxFilteredEntries() {
    const ib = voice.inbox;
    return ib.entries.filter((e) => ib.filter === 'all' || e.speaker !== 'claude').slice().sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0));
  }

  function inboxItemHtml(e) {
    const ib = voice.inbox;
    const mine = e.speaker !== 'claude';
    const whoCls = e.speaker === 'claude' ? 'claude' : e.speaker === 'note' ? 'note' : 'you';
    const who = whoCls === 'claude' ? 'Claude' : whoCls === 'note' ? '备注' : '我';
    const editing = ib.editId === e.id;
    const uncertain = e.uncertain === true;
    const deleting = ib.deleteId === e.id;
    const sending = ib.sendId === e.id;
    const target = inboxSendTarget();
    const sessionTitle = e.session && (e.session.title || e.session.key) ? String(e.session.title || e.session.key) : '';
    const audioSrc = e.audioUrl || (e.audio ? `/api/voice/audio/${enc(e.id)}` : '');
    const dur = formatVoiceDuration(e.durationMs);
    const head = `<div class="inbox-item-head"><span class="inbox-who ${whoCls}">${esc(who)}</span><span class="inbox-src">${esc(inboxSourceLabel(e))}</span>${sessionTitle ? `<span class="inbox-session" title="来自会话：${esc(sessionTitle)}">${esc(sessionTitle)}</span>` : ''}${ib.sentId === e.id ? '<span class="inbox-sent">已发出</span>' : ''}<time class="inbox-time" datetime="${esc(new Date(Number(e.at) || Date.now()).toISOString())}">${esc(inboxTimeLabel(e.at))}</time></div>`;
    if (editing) {
      return `<article class="inbox-item is-editing ${whoCls === 'claude' ? 'is-claude' : ''}" data-entry-id="${esc(e.id)}">${head}<textarea class="inbox-edit" rows="4" maxlength="20000" aria-label="修改这条想法的文字"${ib.editBusy ? ' disabled' : ''}>${esc(ib.editText == null ? e.text : ib.editText)}</textarea><div class="inbox-actions"><button type="button" class="inbox-act primary" data-inbox-action="save-edit"${ib.editBusy ? ' disabled' : ''}>${ib.editBusy ? '正在保存…' : uncertain ? '保存并确认' : '保存修改'}</button><button type="button" class="inbox-act" data-inbox-action="cancel-edit"${ib.editBusy ? ' disabled' : ''}>取消</button></div></article>`;
    }
    let audio = '';
    if (audioSrc) {
      audio = `<div class="inbox-recording"><span class="inbox-rec-label">${dur ? `原始录音 · ${esc(dur)}` : '原始录音'}</span><audio class="inbox-audio" controls preload="none" src="${esc(audioSrc)}" aria-label="播放这条想法的原始录音"></audio></div>`;
    }
    let sendLabel = '发给 Claude';
    let sendTitle = target.ok ? `把这条想法发进当前会话「${target.title}」` : '先在左侧打开一个可以发送指令的会话';
    let sendDisabled = false;
    if (sending) sendLabel = '正在发送…';
    else if (voice.call) { sendLabel = '通话中暂不能发'; sendTitle = '正在和 Claude 通话，挂断后再从收件箱发送'; sendDisabled = true; }
    else if (!target.ok) { sendLabel = '先打开一个会话'; sendDisabled = true; }
    else if (Array.from(String(e.text || '')).length > ((target.conv.write && target.conv.write.maxChars) || 32000)) { sendLabel = '太长发不了'; sendTitle = '这条想法超过了当前会话单次发送的字数上限'; sendDisabled = true; }
    if (ib.editBusy || ib.deleteBusy) sendDisabled = true;
    if (uncertain) { sendLabel = '先核对再发送'; sendTitle = '这是机器猜测，没有自动发出。请重听录音，点「编辑文字」核对并保存后再发'; sendDisabled = true; }
    const sendBtn = mine ? `<button type="button" class="inbox-act send" data-inbox-action="send" data-id="${esc(e.id)}" title="${esc(sendTitle)}"${sendDisabled || sending ? ' disabled' : ''}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6.2 10.8 12 5l5.8 5.8"/></svg>${esc(sendLabel)}</button>` : '';
    const actions = `<div class="inbox-actions">${sendBtn}<button type="button" class="inbox-act${mine ? '' : ' push'}" data-inbox-action="edit" data-id="${esc(e.id)}"${ib.deleteBusy ? ' disabled' : ''}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14.8 5.2 4 4M4.5 19.5l1-4.6L16.2 4.2a1.6 1.6 0 0 1 2.3 0l1.3 1.3a1.6 1.6 0 0 1 0 2.3L9.1 18.5l-4.6 1Z"/></svg>编辑文字</button><button type="button" class="inbox-act danger" data-inbox-action="delete-ask" data-id="${esc(e.id)}"${ib.deleteBusy ? ' disabled' : ''}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 7.2h15M9.5 7.2V4.8h5v2.4M6.8 7.2l.9 12.1h8.6l.9-12.1M10.2 10.8v5M13.8 10.8v5"/></svg>删除</button></div>`;
    const confirm = deleting ? `<div class="inbox-confirm"><span>删除后，这条文字${audioSrc ? '和原始录音' : ''}都会从这台 Mac 上移除，不能恢复。</span><button type="button" class="inbox-act danger solid" data-inbox-action="delete-yes"${ib.deleteBusy ? ' disabled' : ''}>${ib.deleteBusy ? '正在删除…' : '确认删除'}</button><button type="button" class="inbox-act" data-inbox-action="delete-no"${ib.deleteBusy ? ' disabled' : ''}>保留</button></div>` : '';
    const metaNotes = `${uncertain ? '<span class="inbox-uncertain">识别存疑 · 待核对</span>' : ''}${e.editedAt ? '<span class="inbox-edited">已编辑</span>' : ''}${e.truncated ? '<span class="inbox-edited">原文过长，已截断保存</span>' : ''}`;
    const guessNote = uncertain ? '<p class="inbox-uncertain-note">下面是机器的猜测，把握不大，<strong>没有自动发给 Claude</strong>。请先听原录音，再点「编辑文字」改成你真正说的话并保存；确认后这条提醒才会解除。</p>' : '';
    return `<article class="inbox-item ${whoCls === 'claude' ? 'is-claude' : ''}${uncertain ? ' is-uncertain' : ''}${deleting ? ' is-confirming' : ''}" data-entry-id="${esc(e.id)}">${head}${metaNotes ? `<div class="inbox-flags">${metaNotes}</div>` : ''}${guessNote}<p class="inbox-text" dir="auto">${esc(e.text)}</p>${audio}${actions}${confirm}</article>`;
  }

  function renderVoiceInbox() {
    const ib = voice.inbox;
    if (!el.inboxModal) return;
    if (el.inboxTabMine) { const a = ib.filter === 'mine'; el.inboxTabMine.classList.toggle('is-active', a); el.inboxTabMine.setAttribute('aria-selected', a ? 'true' : 'false'); }
    if (el.inboxTabAll) { const a = ib.filter === 'all'; el.inboxTabAll.classList.toggle('is-active', a); el.inboxTabAll.setAttribute('aria-selected', a ? 'true' : 'false'); }
    if (el.inboxMineCount) el.inboxMineCount.textContent = String(voice.counts.mine || 0);
    if (el.inboxAllCount) el.inboxAllCount.textContent = String(voice.counts.total || 0);
    if (el.inboxNoteAdd) { el.inboxNoteAdd.disabled = !!ib.noteBusy; el.inboxNoteAdd.textContent = ib.noteBusy ? '记下中…' : '记下'; }
    if (el.inboxNoteInput) el.inboxNoteInput.disabled = !!ib.noteBusy;
    paintVoiceInboxStatus();
    const list = inboxFilteredEntries();
    let html = '';
    if (!ib.loaded && ib.loading) {
      html = '<div class="inbox-empty"><strong>正在读取想法…</strong><span>文字和录音都保存在这台 Mac 上。</span></div>';
    } else if (ib.error && !ib.entries.length) {
      html = `<div class="inbox-empty"><strong>收件箱暂时没读出来</strong><span>${esc(ib.error)}。记录仍保存在 Mac 上，不会因为这次没读到而丢失。</span><button type="button" class="inbox-act primary" data-inbox-action="retry">重新读取</button></div>`;
    } else if (!list.length) {
      html = ib.filter === 'mine'
        ? '<div class="inbox-empty"><strong>还没有记下想法</strong><span>点输入框旁的麦克风，把想法说出来转成文字；或者点电话按钮，和 Claude 免提交谈。你说过的每句话都会先落到这里。</span></div>'
        : '<div class="inbox-empty"><strong>收件箱还是空的</strong><span>通话时 Claude 的回答也会保存在这里；也可以在上面的输入框直接手写一条。</span></div>';
    } else {
      html = list.map(inboxItemHtml).join('');
    }
    if (el.inboxList && el.inboxList._cadHtml !== html) { el.inboxList.innerHTML = html; el.inboxList._cadHtml = html; }
    if (ib.editId && el.inboxList) {
      const ta = el.inboxList.querySelector('.inbox-edit');
      if (ta && document.activeElement !== ta) { try { ta.focus({ preventScroll: true }); const end = ta.value.length; ta.setSelectionRange(end, end); } catch (_) {} }
    }
    if (el.inboxFoot) {
      let foot;
      if (ib.error && ib.loaded) foot = '刚才刷新失败了，下面是你上次读到的记录；它们仍保存在 Mac 上。';
      else if (ib.loading && !ib.loaded) foot = '正在读取想法收件箱…';
      else {
        const all = voice.counts.total || ib.entries.length;
        foot = `共 ${fmtNum(all)} 条记录 · 我的想法 ${fmtNum(voice.counts.mine || 0)} 条 · 文字和录音只保存在这台 Mac 上`;
        if (ib.entries.length && all > ib.entries.length) foot += ` · 当前显示最近 ${fmtNum(ib.entries.length)} 条`;
      }
      el.inboxFoot.textContent = foot;
    }
  }

  async function refreshVoiceInbox({ quiet = false } = {}) {
    const ib = voice.inbox;
    if (!ib.open) return;
    const seq = ++ib.seq;
    if (!quiet || !ib.loaded) { ib.loading = true; if (!ib.loaded) renderVoiceInbox(); }
    try {
      const res = await fetch('/api/voice/inbox?limit=5000', { cache: 'no-store', headers: { Accept: 'application/json' }, credentials: 'same-origin' });
      if (res.status === 401) { window.location.reload(); return; }
      let data = null; try { data = await res.json(); } catch (_) {}
      if (!res.ok || !data || !data.ok) throw new Error((data && data.error) || ('http_' + res.status));
      if (seq !== ib.seq) return;
      ib.entries = Array.isArray(data.entries) ? data.entries : [];
      ib.loaded = true; ib.error = null;
      if (typeof data.total === 'number' && data.entries && data.entries.length < data.total && voice.counts.total === 0) { /* counts come from /status */ }
      if (ib.editId && !ib.entries.some((e) => e.id === ib.editId)) { ib.editId = null; ib.editText = null; ib.editBusy = false; }
      if (ib.deleteId && !ib.entries.some((e) => e.id === ib.deleteId)) { ib.deleteId = null; ib.deleteBusy = false; }
      scheduleVoiceInboxReloadSoon();
    } catch (e) {
      if (seq !== ib.seq) return;
      if (!quiet || !ib.loaded) ib.error = '连接不上 Claude Desk，或者服务暂时不可用';
    } finally {
      if (seq === ib.seq) { ib.loading = false; if (ib.open) renderVoiceInbox(); }
    }
  }

  // Coalesce rapid refreshes (a call writing a reply while the inbox is open) so typing or playback is not interrupted.
  function scheduleVoiceInboxReloadSoon() {
    if (!voice.inbox.open) return;
    clearTimeout(voice.inboxReloadTimer);
    voice.inboxReloadTimer = setTimeout(() => { if (voice.inbox.open && !voice.inbox.editId && !voice.inbox.deleteBusy) refreshVoiceInbox({ quiet: true }).catch(() => {}); }, 700);
  }

  function openVoiceInbox() {
    const ib = voice.inbox;
    if (ib.open) return;
    if (voice.call && !voice.call.minimized) minimizeVoiceCall();
    ib.open = true; ib.error = null; ib.status = ''; ib.statusTone = 'idle';
    ib.returnFocus = document.activeElement && document.activeElement.focus ? document.activeElement : null;
    el.inboxModal.hidden = false;
    syncModalOpen();
    renderVoiceInbox();
    try { el.inboxClose.focus({ preventScroll: true }); } catch (_) {}
    refreshVoiceInbox().catch(() => {});
    refreshVoiceCounts().catch(() => {});
  }

  function closeVoiceInbox() {
    const ib = voice.inbox;
    if (!ib.open) return;
    ib.open = false; ib.seq++;
    clearTimeout(ib.statusTimer); ib.statusTimer = null; clearTimeout(voice.inboxReloadTimer);
    ib.status = ''; ib.statusTone = 'idle';
    ib.editId = null; ib.editText = null; ib.editBusy = false; ib.deleteId = null; ib.deleteBusy = false; ib.sendId = null;
    try { $$('audio', el.inboxList).forEach((a) => { try { a.pause(); } catch (_) {} }); } catch (_) {}
    el.inboxModal.hidden = true;
    syncModalOpen();
    const ret = ib.returnFocus; ib.returnFocus = null;
    if (ret && ret.isConnected) { try { ret.focus({ preventScroll: true }); } catch (_) {} }
    else if (document.activeElement && document.activeElement.blur) { try { document.activeElement.blur(); } catch (_) {} }
  }

  function setVoiceInboxFilter(filter) {
    const ib = voice.inbox;
    if (ib.filter === filter) return;
    ib.filter = filter; ib.editId = null; ib.editText = null; ib.deleteId = null;
    try { $$('audio', el.inboxList).forEach((a) => { try { a.pause(); } catch (_) {} }); } catch (_) {}
    renderVoiceInbox();
    if (!ib.loaded && !ib.loading) refreshVoiceInbox().catch(() => {});
  }

  async function submitVoiceInboxNote() {
    const ib = voice.inbox;
    if (ib.noteBusy) return;
    const raw = el.inboxNoteInput ? el.inboxNoteInput.value : '';
    const text = raw.trim();
    if (!text) { setVoiceInboxStatus('先写下一条想法，再点「记下」。', 'warn'); try { el.inboxNoteInput.focus(); } catch (_) {} return; }
    if (Array.from(text).length > 20000) { setVoiceInboxStatus('这条想法太长了，最多 20,000 字。', 'error', { sticky: true }); return; }
    ib.noteBusy = true;
    if (el.inboxNoteAdd) { el.inboxNoteAdd.disabled = true; el.inboxNoteAdd.textContent = '记下中…'; }
    if (el.inboxNoteInput) el.inboxNoteInput.disabled = true;
    let ok = false, message = '';
    try {
      const res = await fetch('/api/voice/inbox/add', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Claude-Desk': 'send' },
        body: JSON.stringify({ text, source: 'manual' }),
      });
      if (res.status === 401) { window.location.reload(); return; }
      let data = null; try { data = await res.json(); } catch (_) {}
      if (res.ok && data && data.ok && data.entry) {
        ok = true;
        if (!data.duplicate) { ib.entries.unshift(data.entry); bumpVoiceCounts(data.entry.speaker || 'you', 1); scheduleVoiceCountsRefresh(); }
      } else {
        const code = (data && data.error) || ('http_' + res.status);
        message = voiceErrorCopy(code);
      }
    } catch (_) { message = '网络中断了，这条想法还没有记下，文字还留在输入框里。'; }
    ib.noteBusy = false;
    if (el.inboxNoteInput) el.inboxNoteInput.disabled = false;
    if (ok) {
      if (el.inboxNoteInput) el.inboxNoteInput.value = '';
      setVoiceInboxStatus('已记下这条想法，保存在这台 Mac 上。', 'ok');
      renderVoiceInbox();
      if (ib.open && el.inboxNoteInput) { try { el.inboxNoteInput.focus(); } catch (_) {} }
    } else {
      if (el.inboxNoteAdd) { el.inboxNoteAdd.disabled = false; el.inboxNoteAdd.textContent = '记下'; }
      setVoiceInboxStatus('没有记下来：' + message, 'error', { sticky: true });
      if (ib.open && el.inboxNoteInput) { try { el.inboxNoteInput.focus(); } catch (_) {} }
    }
  }

  function beginVoiceEdit(id) {
    const ib = voice.inbox; const e = ib.entries.find((x) => x.id === id); if (!e) return;
    ib.editId = id; ib.editText = e.text; ib.editBusy = false; ib.deleteId = null; ib.sentId = null;
    clearTimeout(ib.statusTimer); ib.status = ''; ib.statusTone = 'idle';
    renderVoiceInbox();
  }

  function cancelVoiceEdit() {
    const ib = voice.inbox;
    if (!ib.editId) return;
    ib.editId = null; ib.editText = null; ib.editBusy = false;
    renderVoiceInbox();
  }

  async function saveVoiceEdit() {
    const ib = voice.inbox;
    if (!ib.editId || ib.editBusy) return;
    const id = ib.editId;
    const wasUncertain = !!(ib.entries.find((x) => x.id === id) || {}).uncertain;
    const text = String(ib.editText == null ? '' : ib.editText).trim();
    if (!text) { setVoiceInboxStatus('想法不能改成空白；想移除请点「删除」。', 'warn', { sticky: true }); return; }
    ib.editBusy = true; renderVoiceInbox();
    let ok = false, message = '';
    try {
      const res = await fetch('/api/voice/inbox/edit', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Claude-Desk': 'send' },
        body: JSON.stringify({ id, text }),
      });
      if (res.status === 401) { window.location.reload(); return; }
      let data = null; try { data = await res.json(); } catch (_) {}
      if (res.ok && data && data.ok && data.entry) {
        const i = ib.entries.findIndex((x) => x.id === id); if (i >= 0) ib.entries[i] = data.entry;
        ib.editId = null; ib.editText = null; ib.editBusy = false; ok = true;
      } else message = voiceErrorCopy((data && data.error) || ('http_' + res.status));
    } catch (_) { message = '网络中断了，修改还没有保存，文字还在编辑框里。'; }
    if (ok) { setVoiceInboxStatus(wasUncertain ? '已保存并核对。这条想法现在可以作为你的话发给 Claude。' : '修改已保存。', 'ok'); renderVoiceInbox(); }
    else {
      ib.editBusy = false;
      setVoiceInboxStatus('没有保存：' + message, 'error', { sticky: true });
      if (ib.open) renderVoiceInbox();
    }
  }

  function askVoiceDelete(id) {
    const ib = voice.inbox; if (!ib.entries.some((x) => x.id === id)) return;
    ib.deleteId = id; ib.deleteBusy = false; ib.editId = null; ib.editText = null; ib.sentId = null;
    clearTimeout(ib.statusTimer); ib.status = ''; ib.statusTone = 'idle';
    try { $$('audio', el.inboxList).forEach((a) => { try { a.pause(); } catch (_) {} }); } catch (_) {}
    renderVoiceInbox();
  }

  function cancelVoiceDelete() {
    const ib = voice.inbox; if (!ib.deleteId || ib.deleteBusy) return;
    ib.deleteId = null; renderVoiceInbox();
  }

  async function confirmVoiceDelete() {
    const ib = voice.inbox;
    if (!ib.deleteId || ib.deleteBusy) return;
    const id = ib.deleteId; const entry = ib.entries.find((x) => x.id === id);
    ib.deleteBusy = true; renderVoiceInbox();
    let ok = false, message = '';
    try {
      const res = await fetch('/api/voice/inbox/delete', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Claude-Desk': 'send' },
        body: JSON.stringify({ id }),
      });
      if (res.status === 401) { window.location.reload(); return; }
      let data = null; try { data = await res.json(); } catch (_) {}
      if (res.ok && data && data.ok) {
        ib.entries = ib.entries.filter((x) => x.id !== id);
        ib.deleteId = null; ib.deleteBusy = false; ok = true;
        if (entry) { bumpVoiceCounts(entry.speaker || 'you', -1); scheduleVoiceCountsRefresh(); }
        if (ib.sentId === id) ib.sentId = null;
      } else message = voiceErrorCopy((data && data.error) || ('http_' + res.status));
    } catch (_) { message = '网络中断了，这条记录没有被删除。'; }
    if (ok) { setVoiceInboxStatus(entry && entry.audio ? '已删除这条想法和它的原始录音。' : '已删除这条想法。', 'ok'); renderVoiceInbox(); }
    else { ib.deleteBusy = false; setVoiceInboxStatus('没有删除：' + message, 'error', { sticky: true }); if (ib.open) renderVoiceInbox(); }
  }

  async function sendVoiceInboxEntry(id) {
    const ib = voice.inbox;
    if (ib.sendId || ib.editBusy || ib.deleteBusy) return;
    const e = ib.entries.find((x) => x.id === id);
    if (!e || e.speaker === 'claude') return;
    if (e.uncertain === true) { setVoiceInboxStatus('这条还没有核对过，是机器猜测。请先重听原录音，点「编辑文字」核对并保存后再发送。', 'warn', { sticky: true }); return; }
    if (voice.call) { setVoiceInboxStatus('正在通话中，先挂断再从收件箱发送。', 'warn'); return; }
    const target = inboxSendTarget();
    if (!target.ok) { setVoiceInboxStatus('先在左侧打开一个可以发送指令的会话，再把这条想法发给 Claude。', 'warn'); return; }
    const conv = target.conv, key = target.key;
    const endpoint = callEndpoint(conv);
    if (!endpoint) { setVoiceInboxStatus('这种会话不能发送指令。', 'warn'); return; }
    ib.sendId = id; ib.sentId = null; clearTimeout(ib.statusTimer); ib.status = ''; ib.statusTone = 'idle';
    try { $$('audio', el.inboxList).forEach((a) => { try { a.pause(); } catch (_) {} }); } catch (_) {}
    renderVoiceInbox();
    let ok = false, message = '';
    try {
      const res = await fetch(endpoint, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Claude-Desk': 'send' },
        body: JSON.stringify({ message: e.text }),
      });
      if (res.status === 401) { window.location.reload(); return; }
      let data = null; try { data = await res.json(); } catch (_) {}
      if (res.ok && data && data.ok && data.outbox) {
        ok = true; ib.sendId = null; ib.sentId = id;
        if (state.selectedKey === key && state.conv === conv) {
          state.notices.delete(key);
          updateOutbox(key, data.outbox);
          clearTimeout(poll.finalTimer);
          schedulePoll(450);
        }
      } else {
        const code = (data && data.error) || ('http_' + res.status);
        message = sendErrorCopy(code);
      }
    } catch (_) { message = '网络中断了，这条想法还在收件箱里，可以稍后再发。'; }
    ib.sendId = null;
    if (ok) {
      setVoiceInboxStatus(`已把这条想法发进「${target.title}」。`, 'ok');
      if (ib.open) renderVoiceInbox();
    } else {
      setVoiceInboxStatus('没有发出去：' + message, 'error', { sticky: true });
      if (ib.open) renderVoiceInbox();
    }
  }

  function exportVoiceInboxMarkdown() {
    const ib = voice.inbox;
    const list = inboxFilteredEntries();
    if (!list.length) { setVoiceInboxStatus('当前列表里还没有可以导出的记录。', 'warn'); return; }
    const ascending = list.slice().sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0));
    const title = ib.filter === 'mine' ? '我的想法' : '全部记录（含 Claude 回复）';
    const lines = [`# 想法收件箱 · ${title}`, '', `> 导出时间：${formatAbsolute(Date.now())}　共 ${ascending.length} 条　来自 Claude Desk · 文字与录音只保存在本机`, ''];
    for (const e of ascending) {
      const who = e.speaker === 'claude' ? 'Claude' : e.speaker === 'note' ? '备注' : '我';
      const src = inboxSourceLabel(e);
      lines.push(`## ${formatAbsolute(e.at)} · ${who}${src && e.speaker !== 'claude' ? ' · ' + src : ''}`, '');
      if (e.session && (e.session.title || e.session.key)) lines.push(`- 会话：${e.session.title || e.session.key}`);
      if (e.audio) lines.push(`- 原始录音：有${formatVoiceDuration(e.durationMs) ? `（${formatVoiceDuration(e.durationMs)}）` : ''}`);
      if (e.uncertain === true) lines.push('- 状态：识别存疑，以下是未经核对的机器猜测，没有自动发给 Claude');
      if (e.editedAt) lines.push('- 标注：后来编辑过');
      lines.push('', String(e.text || ''), '', '---', '');
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const d = new Date();
    const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`;
    const a = document.createElement('a');
    a.href = url; a.download = `claude-desk-ideas-${stamp}.md`; a.rel = 'noopener'; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 5000);
    setVoiceInboxStatus(`已导出 ${ascending.length} 条记录为 Markdown 文件。`, 'ok');
  }

  function onVoiceInboxListClick(e) {
    const btn = e.target.closest('[data-inbox-action]');
    if (!btn || btn.disabled) return;
    const action = btn.dataset.inboxAction, id = btn.dataset.id || null;
    if (action === 'retry') refreshVoiceInbox().catch(() => {});
    else if (action === 'send') sendVoiceInboxEntry(id).catch(() => {});
    else if (action === 'edit') beginVoiceEdit(id);
    else if (action === 'cancel-edit') cancelVoiceEdit();
    else if (action === 'save-edit') saveVoiceEdit().catch(() => {});
    else if (action === 'delete-ask') askVoiceDelete(id);
    else if (action === 'delete-no') cancelVoiceDelete();
    else if (action === 'delete-yes') confirmVoiceDelete().catch(() => {});
  }

  function bindVoiceEvents() {
    if (!el.voiceMicBtn || !el.inboxBtn) return;
    el.voiceMicBtn.addEventListener('click', () => { if (voice.dict.active || voice.dict.starting) stopDictation(); else startDictation().catch(() => {}); });
    el.voiceCallBtn.addEventListener('click', startVoiceCall);
    el.inboxBtn.addEventListener('click', openVoiceInbox);
    el.inboxClose.addEventListener('click', closeVoiceInbox);
    el.inboxModal.addEventListener('click', (e) => { if (e.target.closest('[data-inbox-close]')) closeVoiceInbox(); });
    el.inboxTabMine.addEventListener('click', () => setVoiceInboxFilter('mine'));
    el.inboxTabAll.addEventListener('click', () => setVoiceInboxFilter('all'));
    el.inboxExportBtn.addEventListener('click', exportVoiceInboxMarkdown);
    el.inboxNoteForm.addEventListener('submit', (e) => { e.preventDefault(); submitVoiceInboxNote().catch(() => {}); });
    el.inboxNoteInput.addEventListener('input', () => { const ib = voice.inbox; if (ib.status && (ib.statusTone === 'error' || ib.statusTone === 'warn')) { clearTimeout(ib.statusTimer); ib.status = ''; ib.statusTone = 'idle'; paintVoiceInboxStatus(); } });
    el.inboxList.addEventListener('click', onVoiceInboxListClick);
    el.inboxList.addEventListener('input', (e) => { const t = e.target; if (t && t.classList && t.classList.contains('inbox-edit')) voice.inbox.editText = t.value; });
    el.inboxList.addEventListener('keydown', (e) => {
      const t = e.target;
      if (!t || !t.classList || !t.classList.contains('inbox-edit')) return;
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); saveVoiceEdit().catch(() => {}); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!voice.inbox.editBusy) cancelVoiceEdit(); }
    });
    el.callMinBtn.addEventListener('click', minimizeVoiceCall);
    el.callBackdrop.addEventListener('click', minimizeVoiceCall);
    el.callPillOpen.addEventListener('click', openVoiceCallLayer);
    el.callPillEnd.addEventListener('click', () => endVoiceCall());
    el.callEnd.addEventListener('click', () => endVoiceCall());
    el.callInterrupt.addEventListener('click', interruptVoiceSpeech);
    el.callRetry.addEventListener('click', retryVoiceCall);
    el.callOpenInbox.addEventListener('click', () => { openVoiceInbox(); });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      if (voice.inbox.open) { e.preventDefault(); closeVoiceInbox(); return; }
      if (voice.call && el.callLayer && !el.callLayer.hidden) { e.preventDefault(); minimizeVoiceCall(); }
    });
  }

  function initVoice() {
    if (!el.inboxBtn) return;
    bindVoiceEvents();
    paintVoiceBadge();
    loadVoiceStatus().catch(() => {});
  }

  // Leaving or reloading the page must release the microphone and stop any local playback.
  function shutdownVoiceOnUnload() {
    try { if (voice.dict.active || voice.dict.starting) stopDictation({ silent: true }); } catch (_) {}
    try { if (voice.call) endVoiceCall({ quiet: true }); } catch (_) {}
    try { clearVoiceAudioElement(); } catch (_) {}
    clearTimeout(voice.countsTimer); clearTimeout(voice.inboxReloadTimer);
  }

  // ───────────────────────────── wiring ─────────────────────────────
  function cacheElements() {
    const ids = ['app', 'sidebar', 'collapseBtn', 'expandBtn', 'menuBtn', 'sideCloseBtn', 'scrim', 'brandHome', 'sourceTabs', 'search', 'searchClear', 'searchKbd', 'listSummary', 'listLive', 'sessionScroll', 'sessionList', 'winSync', 'themeBtn', 'themeLabel', 'refreshBtn', 'logoutBtn', 'topThemeBtn', 'copyLinkBtn', 'themeColor', 'main', 'topbar', 'crumbs', 'liveChip', 'stage', 'boot', 'fatal', 'fatalText', 'fatalRetry', 'reader', 'convHeader', 'transcript', 'transcriptEnd', 'newContentBtn', 'toBottomBtn', 'toBottomNew', 'toasts', 'lightbox', 'lightboxClose', 'lightboxImg', 'lightboxCap', 'composerDock', 'askPanel', 'queueBox', 'composer', 'composerInput', 'composerSend', 'composerStatus', 'composerCount', 'draftSaved', 'attentionBadge', 'attentionBadgeText', 'newWindowBtn', 'topNewBtn', 'newWindowModal', 'newWindowClose', 'nwCancel', 'nwCreate', 'nwCwd', 'nwHint', 'nwError', 'nwMachineMac', 'nwMachineWin', 'nwMacBadge', 'nwMacNote', 'nwWinBadge', 'nwWinNote', 'nwKindsWrap', 'nwKinds',
      'renameModal', 'renameClose', 'renameForm', 'renameLead', 'renameInput', 'renameHint', 'renameCount', 'renameReset', 'renameError', 'renameCancel', 'renameSave', 'renameSaveLabel',
      'rowMenuModal', 'rowMenuDismiss', 'rowMenuName', 'rowMenuMeta', 'rowMenuRename', 'rowMenuCloseWin', 'rowMenuCloseNote', 'rowMenuNote',
      'closeModal', 'closeDismiss', 'closeLead', 'closeTargetName', 'closeTargetMeta', 'closeError', 'closeCancel', 'closeConfirm', 'closeConfirmLabel',
      'inboxBtn', 'inboxCount', 'voiceMicBtn', 'voiceCallBtn', 'dictationStatus', 'composerFoot',
      'callLayer', 'callBackdrop', 'callCard', 'callTitle', 'callTarget', 'callMinBtn', 'callOrb', 'callStatus', 'callDetail', 'callCaptions', 'callInterrupt', 'callRetry', 'callEnd', 'callEndLabel', 'callOpenInbox', 'callPill', 'callPillOpen', 'callPillDot', 'callPillTitle', 'callPillSub', 'callPillEnd',
      'inboxModal', 'inboxClose', 'inboxTabMine', 'inboxTabAll', 'inboxMineCount', 'inboxAllCount', 'inboxExportBtn', 'inboxNoteForm', 'inboxNoteInput', 'inboxNoteAdd', 'inboxStatus', 'inboxList', 'inboxFoot'];
    for (const id of ids) el[id] = document.getElementById(id);
  }
  function bindEvents() {
    el.sourceTabs.addEventListener('click', (e) => { const b = e.target.closest('.source-tab'); if (!b) return; state.source = b.dataset.source; renderSidebar(); });
    el.search.addEventListener('input', () => {
      state.query = el.search.value;
      const has = !!el.search.value;
      el.search.parentElement.classList.toggle('has-value', has); el.searchClear.hidden = !has;
      renderList();
    });
    el.search.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === 'ArrowDown') { const first = el.sessionList.querySelector('.session-item'); if (first) { e.preventDefault(); first.click(); } }
      else if (e.key === 'Escape') { if (el.search.value) { e.preventDefault(); clearSearch(); } else el.search.blur(); }
    });
    el.searchClear.addEventListener('click', () => { clearSearch(); el.search.focus(); });
    el.sessionList.addEventListener('click', (e) => {
      const more = e.target.closest('[data-row-more]'); if (more) { openRowMenu(more.dataset.rowMore, more); return; }
      const item = e.target.closest('.session-item'); if (item) { openConversation(item.dataset.key); return; }
      const action = e.target.closest('[data-empty-action]'); if (!action) return;
      if (action.dataset.emptyAction === 'clear') clearSearch(); else { state.source = 'all'; state.query = ''; el.search.value = ''; el.searchClear.hidden = true; el.search.parentElement.classList.remove('has-value'); renderSidebar(); }
    });
    el.brandHome.addEventListener('click', (e) => { e.preventDefault(); if (isMobile()) closeSidebarMobile(); state.source = 'all'; state.query = ''; el.search.value = ''; el.searchClear.hidden = true; el.search.parentElement.classList.remove('has-value'); renderSidebar(); if (state.overview) { const first = state.overview.conversations.find(c => c.live) || state.overview.conversations[0]; if (first && !state.conv) openConversation(first.key); } });
    el.collapseBtn.addEventListener('click', () => setCollapsed(true));
    el.expandBtn.addEventListener('click', () => setCollapsed(false));
    el.menuBtn.addEventListener('click', () => { if (el.app.classList.contains('sidebar-open')) closeSidebarMobile(); else openSidebarMobile(); });
    el.sideCloseBtn.addEventListener('click', closeSidebarMobile);
    el.scrim.addEventListener('click', closeSidebarMobile);
    window.addEventListener('resize', () => { if (!isMobile()) closeSidebarMobile(); if (state.conv && canWrite(state.conv)) { autosizeComposer(); updateComposerChrome(); syncDockHeight(); } });
    el.themeBtn.addEventListener('click', toggleTheme); el.topThemeBtn.addEventListener('click', toggleTheme);
    el.refreshBtn.addEventListener('click', manualRefresh);
    el.logoutBtn.addEventListener('click', async () => { try { await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' }); } catch (_) {} window.location.replace('/'); });
    el.copyLinkBtn.addEventListener('click', async () => { const ok = await copyText(location.origin + '/' + location.hash); if (ok) { el.copyLinkBtn.classList.add('copied'); el.copyLinkBtn.innerHTML = IC.check; setTimeout(() => { el.copyLinkBtn.classList.remove('copied'); el.copyLinkBtn.innerHTML = IC.copy; }, 1600); toast('已复制当前会话链接'); } else toast('复制失败，请从地址栏复制', false); });
    el.fatalRetry.addEventListener('click', () => { if (state.retryConvKey) openConversation(state.retryConvKey, { push: false }); else { showBoot(); state.initialFailed = false; refreshOverview(); } });
    el.newWindowBtn.addEventListener('click', openNewWindowModal); el.topNewBtn.addEventListener('click', openNewWindowModal);
    el.newWindowClose.addEventListener('click', () => closeNewWindowModal()); el.nwCancel.addEventListener('click', () => closeNewWindowModal());
    el.newWindowModal.addEventListener('click', (e) => { if (e.target.closest('[data-nw-close]')) closeNewWindowModal(); });
    el.nwCreate.addEventListener('click', createNewWindow);
    el.nwMachineMac.addEventListener('click', () => selectNewWindowMachine('mac'));
    el.nwMachineWin.addEventListener('click', () => selectNewWindowMachine('win'));
    el.nwKinds.addEventListener('click', (e) => { const b = e.target.closest('[data-kind]'); if (b) selectNewWindowKind(b.dataset.kind); });
    el.nwCwd.addEventListener('change', () => { if (!el.nwError.hidden) { el.nwError.hidden = true; el.nwError.textContent = ''; } });
    el.renameClose.addEventListener('click', () => closeRenameModal());
    el.renameCancel.addEventListener('click', () => closeRenameModal());
    el.renameModal.addEventListener('click', (e) => { if (e.target.closest('[data-rename-close]')) closeRenameModal(); });
    el.renameInput.addEventListener('input', () => { if (!el.renameError.hidden) { el.renameError.hidden = true; el.renameError.textContent = ''; } updateRenameChrome(); });
    el.renameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.isComposing || e.keyCode === 229)) e.preventDefault(); });
    el.renameForm.addEventListener('submit', (e) => { e.preventDefault(); if (!state.renameBusy) saveRename(el.renameInput.value); });
    el.renameReset.addEventListener('click', () => { if (!state.renameBusy) saveRename(''); });
    el.rowMenuDismiss.addEventListener('click', () => closeRowMenu());
    el.rowMenuModal.addEventListener('click', (e) => { if (e.target.closest('[data-rowmenu-close]')) closeRowMenu(); });
    el.rowMenuRename.addEventListener('click', onRowMenuRename);
    el.rowMenuCloseWin.addEventListener('click', onRowMenuCloseWin);
    el.closeDismiss.addEventListener('click', () => dismissCloseModal());
    el.closeCancel.addEventListener('click', () => dismissCloseModal());
    el.closeModal.addEventListener('click', (e) => { if (e.target.closest('[data-close-close]')) dismissCloseModal(); });
    el.closeConfirm.addEventListener('click', confirmCloseWindow);
    el.composerInput.addEventListener('input', onComposerInput);
    el.composerInput.addEventListener('keydown', onComposerKeydown);
    el.composer.addEventListener('submit', (e) => { e.preventDefault(); submitComposer(); });
    el.composerStatus.addEventListener('click', (e) => {
      const b = e.target.closest('[data-composer-action]'); if (!b || b.disabled) return;
      const action = b.dataset.composerAction;
      if (action === 'restore') { if (state.restorable.has(state.selectedKey)) restoreControlTexts(state.selectedKey); else restoreSubmitted(state.selectedKey); }
      else runComposerControl(action, typeof b.dataset.jobId === 'string' && b.dataset.jobId ? b.dataset.jobId : null);
    });
    el.queueBox.addEventListener('click', (e) => {
      const b = e.target.closest('[data-queue-action]'); if (!b || b.disabled) return;
      const action = b.dataset.queueAction;
      if (action === 'toggle') {
        const key = state.selectedKey; if (!key) return;
        const items = state.conv && Array.isArray(state.conv.queue) ? state.conv.queue : [];
        const current = state.queueOpen.has(key) ? state.queueOpen.get(key) : items.length > 0;
        state.queueOpen.set(key, !current);
        updateComposerChrome(); syncDockHeight();
        const again = document.getElementById('queueToggle');
        if (again) { try { again.focus({ preventScroll: true }); } catch (_) {} }
        return;
      }
      if (action === 'recall') runComposerControl('recall-item', b.dataset.jobId || null);
      else if (action === 'recall-edit') runComposerControl('recall-item', b.dataset.jobId || null, { forEdit: true });
      else if (action === 'recall-all') runComposerControl('recall-all');
      else if (action === 'resume') runComposerControl('resume');
    });
    el.askPanel.addEventListener('click', (e) => {
      const b = e.target.closest('[data-ask-action]'); if (!b || b.disabled) return;
      const idx = b.dataset.askIndex == null || b.dataset.askIndex === '' ? null : Number(b.dataset.askIndex);
      answerPromptAction(b.dataset.askAction, idx);
    });
    el.newContentBtn.addEventListener('click', applyPending);
    el.toBottomBtn.addEventListener('click', () => { if (state.pendingConv) { applyPending(); return; } el.stage.scrollTo({ top: el.stage.scrollHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); });
    el.stage.addEventListener('scroll', () => {
      if (!state.conv) return;
      const d = distBottom();
      if (state.pendingConv) {
        el.newContentBtn.hidden = false; el.toBottomBtn.hidden = true;
        if (d < 140) applyPending();
        return;
      }
      el.toBottomBtn.hidden = d < 380;
    }, { passive: true });
    el.convHeader.addEventListener('click', async (e) => {
      const action = e.target.closest('[data-action]');
      if (action) {
        const kind = action.dataset.action;
        if (kind === 'rename') { openRenameModal(state.selectedKey, action); return; }
        if (kind === 'close-window') { openCloseModal(state.selectedKey, action); return; }
        if (kind === 'expand-tools') setAllTools(true); else setAllTools(false); return;
      }
      const chip = e.target.closest('.cwd-chip');
      if (chip) { const ok = await copyText(chip.dataset.copyCwd); chip.classList.toggle('copied', ok); if (ok) { const old = $('.copy-ic', chip); if (old) old.outerHTML = IC.check.replace('<svg ', '<svg class="copy-ic" '); setTimeout(() => { if (chip.isConnected) { chip.classList.remove('copied'); const ic = $('.copy-ic', chip); if (ic) ic.outerHTML = IC.copy.replace('<svg ', '<svg class="copy-ic" '); } }, 1600); toast('已复制工作区路径'); } else toast('复制失败', false); }
    });
    el.transcript.addEventListener('click', async (e) => {
      const t = e.target;
      const codeBtn = t.closest('.code-copy');
      if (codeBtn) { const code = codeBtn.closest('.codeblock')?.querySelector('pre code'); const ok = code ? await copyText(code.textContent) : false; markCopied(codeBtn, ok); if (!ok) toast('复制失败', false); return; }
      const head = t.closest('.tool-head'); if (head) { toggleTool(head); return; }
      const load = t.closest('[data-load-full]'); if (load) { await ensureFull(Number(load.dataset.loadFull), load); return; }
      const copyIn = t.closest('[data-copy-input]');
      if (copyIn) { const m = state.conv && state.conv.messages[Number(copyIn.dataset.copyInput)]; if (!m) return; const ok = await copyText(formatToolInput(m)); markCopied(copyIn, ok); if (!ok) toast('复制失败', false); return; }
      const copyOut = t.closest('[data-copy-output]');
      if (copyOut) { const idx = Number(copyOut.dataset.copyOutput); let m = state.conv && state.conv.messages[idx]; if (!m) return; if (m.truncated) { const btn = $('.load-full', copyOut.closest('.tool-body')); m = await ensureFull(idx, btn); if (!m) return; const freshBtn = $(`[data-copy-output="${idx}"]`); if (freshBtn) { const ok = await copyText(m.output || ''); markCopied(freshBtn, ok); if (ok) toast('已复制完整输出'); else toast('复制失败', false); } return; } const ok = await copyText(m.output || ''); markCopied(copyOut, ok); if (!ok) toast('复制失败', false); return; }
      const img = t.closest('.img-btn'); if (img) { openLightbox(img.dataset.imgSrc, img.dataset.imgAlt); return; }
      const details = t.closest('details.notice'); if (details) { /* native toggle; persisted by capture listener */ }
    });
    el.transcript.addEventListener('toggle', (e) => {
      const d = e.target.closest ? e.target.closest('details.notice') : null; if (!d || !state.selectedKey) return;
      const set = getSet(state.openNotices, state.selectedKey); const idx = Number(d.dataset.noticeIdx); if (d.open) set.add(idx); else set.delete(idx);
    }, true);
    el.lightboxClose.addEventListener('click', closeLightbox);
    el.lightbox.addEventListener('click', (e) => { if (e.target === el.lightbox || e.target === $('.lb-figure', el.lightbox)) closeLightbox(); });
    window.addEventListener('popstate', () => { const k = keyFromHash(); if (k && state.overview && state.overview.conversations.some(c => c.key === k)) openConversation(k, { push: false }); });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { flushDraftsNow(); return; }
      if (state.ready) {
        refreshOverview();
        if (state.conv && (state.conv.live || outboxOngoing(state.outbox))) { clearTimeout(poll.timer); fetchCurrent(); }
        drainMissedAlerts();
      }
    });
    window.addEventListener('pagehide', () => { flushDraftsNow(); shutdownVoiceOnUnload(); });
    if (el.attentionBadge) el.attentionBadge.addEventListener('click', onAttentionClick);
    document.addEventListener('keydown', (e) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); if (isMobile() && !el.app.classList.contains('sidebar-open')) openSidebarMobile(); el.search.focus(); el.search.select(); return; }
      if (mod && !e.altKey && e.key.toLowerCase() === 'b' && !isMobile()) { e.preventDefault(); setCollapsed(!el.app.classList.contains('side-collapsed')); return; }
      if (e.key === 'Escape') {
        if (e.isComposing) return;
        if (!el.newWindowModal.hidden) { e.preventDefault(); closeNewWindowModal(); return; }
        if (!el.renameModal.hidden) { e.preventDefault(); closeRenameModal(); return; }
        if (!el.closeModal.hidden) { e.preventDefault(); dismissCloseModal(); return; }
        if (!el.rowMenuModal.hidden) { e.preventDefault(); closeRowMenu(); return; }
        if (!el.lightbox.hidden) { closeLightbox(); return; }
        if (el.app.classList.contains('sidebar-open')) { closeSidebarMobile(); return; }
      }
      if (e.key === '/' && !mod && !e.altKey && el.lightbox.hidden && el.newWindowModal.hidden && el.renameModal.hidden && el.closeModal.hidden && el.rowMenuModal.hidden && el.inboxModal.hidden && !voice.call) {
        const a = document.activeElement; const typing = a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable);
        if (!typing) { e.preventDefault(); el.search.focus(); }
      }
    });
  }
  function clearSearch() { state.query = ''; el.search.value = ''; el.searchClear.hidden = true; el.search.parentElement.classList.remove('has-value'); renderList(); }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
