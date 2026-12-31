/* global marked, DOMPurify, hljs */
(function () {
  'use strict';

  // Pure helpers (persistence, recall targeting, attention transitions) live in desk-logic.js so they can be unit-tested.
  const L = window.CadDeskLogic;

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
    if (!conv || !p || state.promptKey !== key || !promptPollable(conv) || state.promptBusy) return;
    if (!['select', 'toggle', 'submit', 'cancel'].includes(action)) return;
    if ((action === 'select' || action === 'toggle') && !p.options.some(o => Number(o.index) === Number(index))) return;
    if (action === 'submit' && !(p.multiSelect && p.submit)) return;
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
      if (res.status === 401) { window.location.reload(); return; }
      try { data = await res.json(); } catch (_) {}
    } catch (_) {
      if (key === state.selectedKey && state.conv) {
        state.promptBusy = false; state.promptNotice = '网络中断，选择可能没有送达。请看一眼窗口状态再决定是否重试。'; renderAskPanel(); syncDockHeight(); ensurePromptPoll(900);
      }
      return;
    }
    if (key !== state.selectedKey || !state.conv) return;
    state.promptBusy = false;
    if (res.ok && data && data.ok) {
      state.promptNotice = null;
      if (action === 'cancel') state.promptCancelAt = Date.now();
      applyPrompt(key, data.prompt || null);
      schedulePoll(450);
      ensurePromptPoll(420);
      return;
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
      return;
    }
    state.promptNotice = msg; renderAskPanel(); syncDockHeight();
    if (code === 'prompt_unknown_cursor' || code === 'window_write_failed') ensurePromptPoll(500);
  }
  // Called whenever the visible conversation changes; polling never overwrites a draft.
  function syncComposer() {
    const show = canWrite(state.conv) && !el.reader.hidden;
    el.composerDock.hidden = !show;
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
    const anyOpen = ['newWindowModal', 'renameModal', 'closeModal', 'rowMenuModal'].some(id => el[id] && !el[id].hidden);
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

  // ───────────────────────────── wiring ─────────────────────────────
  function cacheElements() {
    const ids = ['app', 'sidebar', 'collapseBtn', 'expandBtn', 'menuBtn', 'sideCloseBtn', 'scrim', 'brandHome', 'sourceTabs', 'search', 'searchClear', 'searchKbd', 'listSummary', 'listLive', 'sessionScroll', 'sessionList', 'winSync', 'themeBtn', 'themeLabel', 'refreshBtn', 'logoutBtn', 'topThemeBtn', 'copyLinkBtn', 'themeColor', 'main', 'topbar', 'crumbs', 'liveChip', 'stage', 'boot', 'fatal', 'fatalText', 'fatalRetry', 'reader', 'convHeader', 'transcript', 'transcriptEnd', 'newContentBtn', 'toBottomBtn', 'toBottomNew', 'toasts', 'lightbox', 'lightboxClose', 'lightboxImg', 'lightboxCap', 'composerDock', 'askPanel', 'queueBox', 'composer', 'composerInput', 'composerSend', 'composerStatus', 'composerCount', 'draftSaved', 'attentionBadge', 'attentionBadgeText', 'newWindowBtn', 'topNewBtn', 'newWindowModal', 'newWindowClose', 'nwCancel', 'nwCreate', 'nwCwd', 'nwHint', 'nwError', 'nwMachineMac', 'nwMachineWin', 'nwMacBadge', 'nwMacNote', 'nwWinBadge', 'nwWinNote', 'nwKindsWrap', 'nwKinds',
      'renameModal', 'renameClose', 'renameForm', 'renameLead', 'renameInput', 'renameHint', 'renameCount', 'renameReset', 'renameError', 'renameCancel', 'renameSave', 'renameSaveLabel',
      'rowMenuModal', 'rowMenuDismiss', 'rowMenuName', 'rowMenuMeta', 'rowMenuRename', 'rowMenuCloseWin', 'rowMenuCloseNote', 'rowMenuNote',
      'closeModal', 'closeDismiss', 'closeLead', 'closeTargetName', 'closeTargetMeta', 'closeError', 'closeCancel', 'closeConfirm', 'closeConfirmLabel'];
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
    window.addEventListener('pagehide', () => { flushDraftsNow(); });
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
      if (e.key === '/' && !mod && !e.altKey && el.lightbox.hidden && el.newWindowModal.hidden && el.renameModal.hidden && el.closeModal.hidden && el.rowMenuModal.hidden) {
        const a = document.activeElement; const typing = a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable);
        if (!typing) { e.preventDefault(); el.search.focus(); }
      }
    });
  }
  function clearSearch() { state.query = ''; el.search.value = ''; el.searchClear.hidden = true; el.search.parentElement.classList.remove('has-value'); renderList(); }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
