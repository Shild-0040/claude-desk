/* Claude Desk · browser-side helpers shared by the UI and its unit tests.
 * Classic script (no build step): exposes window.CadDeskLogic.
 * Contains no network calls and never sends stored text anywhere; drafts and
 * recalled originals stay in this browser's localStorage. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CadDeskLogic = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var STORAGE = { drafts: 'cad.drafts.v1', restorable: 'cad.unsent.v1', submitted: 'cad.submitted.v1' };
  var LIMITS = { MAX_DRAFTS: 100, MAX_SUBMITTED: 24, MAX_SUBMITTED_PER_KEY: 8, MAX_NOTE_KEYS: 60, MAX_RESTORABLE_PER_KEY: 30, MAX_DRAFT_CHARS: 200000, TOTAL_DRAFT_CHARS: 600000 };
  var isObj = function (v) { return !!v && typeof v === 'object' && !Array.isArray(v); };
  var validKey = function (k) { return typeof k === 'string' && k.length > 0 && k.length <= 200; };

  function readEnvelope(storage, name) {
    if (!storage || typeof storage.getItem !== 'function') return {};
    var raw = null;
    try { raw = storage.getItem(name); } catch (_) { return {}; }
    if (typeof raw !== 'string' || !raw) return {};
    var parsed = null;
    try { parsed = JSON.parse(raw); } catch (_) { return {}; }
    if (!isObj(parsed) || parsed.v !== 1 || !isObj(parsed.items)) return {};
    return parsed.items;
  }
  function writeEnvelope(storage, name, items) {
    if (!storage || typeof storage.setItem !== 'function') return false;
    try { storage.setItem(name, JSON.stringify({ v: 1, items: items })); return true; } catch (_) { return false; }
  }

  // ── unsent text in the composer: one entry per conversation ──
  function loadDrafts(storage) {
    var items = readEnvelope(storage, STORAGE.drafts);
    var drafts = new Map(), at = new Map();
    var rows = [];
    for (var key of Object.keys(items)) {
      if (!validKey(key)) continue;
      var e = items[key];
      if (!isObj(e) || typeof e.text !== 'string' || !e.text.length) continue;
      rows.push({ key: key, text: e.text.slice(0, LIMITS.MAX_DRAFT_CHARS), at: Number.isFinite(e.updatedAt) ? e.updatedAt : 0 });
    }
    // Oldest first so iteration order matches the order the drafts were written.
    rows.sort(function (a, b) { return (a.at - b.at) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0); });
    for (var row of rows) { drafts.set(row.key, row.text); at.set(row.key, row.at); }
    return { drafts: drafts, at: at };
  }
  function saveDrafts(storage, drafts, at, now) {
    if (!storage || !(drafts instanceof Map)) return false;
    var stamp = Number.isFinite(now) ? now : Date.now();
    var rows = [];
    for (var pair of drafts) {
      var key = pair[0], text = pair[1];
      if (!validKey(key) || typeof text !== 'string' || !text.length) continue;
      var when = at && typeof at.get === 'function' ? at.get(key) : stamp;
      rows.push({ key: key, text: text.slice(0, LIMITS.MAX_DRAFT_CHARS), at: Number.isFinite(when) ? when : stamp });
    }
    // Newest touch wins; deterministic key order breaks ties.
    rows.sort(function (a, b) { return (b.at - a.at) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0); });
    var items = {}, kept = 0, total = 0;
    for (var row of rows) {
      if (kept >= LIMITS.MAX_DRAFTS) break;
      if (total + row.text.length > LIMITS.TOTAL_DRAFT_CHARS) continue;
      items[row.key] = { text: row.text, updatedAt: row.at };
      kept++; total += row.text.length;
    }
    return writeEnvelope(storage, STORAGE.drafts, items);
  }

  // ── originals withdrawn from the queue or returned by pause ──
  function loadRestorable(storage) {
    var items = readEnvelope(storage, STORAGE.restorable);
    var out = new Map();
    for (var key of Object.keys(items)) {
      if (!validKey(key) || !Array.isArray(items[key])) continue;
      var list = items[key].filter(function (t) { return typeof t === 'string' && t.trim().length > 0; }).map(function (t) { return t.slice(0, LIMITS.MAX_DRAFT_CHARS); });
      if (list.length) out.set(key, list);
    }
    return out;
  }
  function saveRestorable(storage, map, now) {
    if (!storage || !(map instanceof Map)) return false;
    var entries = [];
    for (var pair of map) {
      if (!validKey(pair[0]) || !Array.isArray(pair[1])) continue;
      var list = pair[1].filter(function (t) { return typeof t === 'string' && t.trim().length > 0; }).map(function (t) { return t.slice(0, LIMITS.MAX_DRAFT_CHARS); }).slice(-LIMITS.MAX_RESTORABLE_PER_KEY);
      if (list.length) entries.push([pair[0], list]);
    }
    entries = entries.slice(-LIMITS.MAX_NOTE_KEYS);
    var items = {};
    for (var e of entries) items[e[0]] = e[1];
    return writeEnvelope(storage, STORAGE.restorable, items);
  }

  // ── accepted turns whose outcome is not yet known: kept per job until that job is confirmed or restored ──
  function cleanSubmitted(e) {
    if (!isObj(e) || typeof e.id !== 'string' || !e.id || e.id.length > 80 || typeof e.text !== 'string' || !e.text.trim()) return null;
    return { id: e.id, text: e.text.slice(0, LIMITS.MAX_DRAFT_CHARS) };
  }
  // One conversation can have several accepted turns in flight; each snapshot is addressed by its outbox job id.
  function loadSubmitted(storage) {
    var items = readEnvelope(storage, STORAGE.submitted);
    var out = new Map();
    for (var key of Object.keys(items)) {
      if (!validKey(key)) continue;
      // v1 originally stored one {id,text} object; newer data is an array of them.
      var raw = Array.isArray(items[key]) ? items[key] : isObj(items[key]) ? [items[key]] : [];
      var list = [];
      for (var e of raw) {
        var clean = cleanSubmitted(e); if (!clean) continue;
        list = list.filter(function (x) { return x.id !== clean.id; });
        list.push(clean);
      }
      if (list.length) out.set(key, list.slice(-LIMITS.MAX_SUBMITTED_PER_KEY));
    }
    return out;
  }
  function rememberSubmitted(map, key, entry) {
    if (!(map instanceof Map) || !validKey(key)) return false;
    var clean = cleanSubmitted(entry); if (!clean) return false;
    var list = (Array.isArray(map.get(key)) ? map.get(key) : []).filter(function (x) { return x && x.id !== clean.id; });
    list.push(clean);
    map.delete(key); // most recently touched conversation goes last, so global pruning drops the least recently used snapshots
    map.set(key, list.slice(-LIMITS.MAX_SUBMITTED_PER_KEY));
    return true;
  }
  function submittedFor(map, key, id) {
    if (!(map instanceof Map) || typeof id !== 'string' || !id) return null;
    var list = map.get(key);
    if (!Array.isArray(list)) return null;
    for (var i = list.length - 1; i >= 0; i--) if (list[i] && list[i].id === id) return list[i];
    return null;
  }
  // Remove exactly one job's snapshot and return it. Missing ids are a no-op, never a reason to clear the rest.
  function consumeSubmitted(map, key, id) {
    if (!(map instanceof Map) || typeof id !== 'string' || !id) return null;
    var list = map.get(key);
    if (!Array.isArray(list)) return null;
    var at = -1;
    for (var i = list.length - 1; i >= 0; i--) if (list[i] && list[i].id === id) { at = i; break; }
    if (at < 0) return null;
    var removed = list[at], rest = list.slice();
    rest.splice(at, 1);
    if (rest.length) map.set(key, rest); else map.delete(key);
    return removed;
  }
  function saveSubmitted(storage, map, now) {
    if (!storage || !(map instanceof Map)) return false;
    var rows = [];
    for (var pair of map) {
      var key = pair[0];
      if (!validKey(key)) continue;
      var raw = Array.isArray(pair[1]) ? pair[1] : isObj(pair[1]) ? [pair[1]] : [];
      var list = [];
      for (var e of raw) {
        var clean = cleanSubmitted(e); if (!clean) continue;
        list = list.filter(function (x) { return x.id !== clean.id; });
        list.push(clean);
      }
      for (var item of list.slice(-LIMITS.MAX_SUBMITTED_PER_KEY)) rows.push([key, item]);
    }
    // Total cap across all conversations: the most recently added snapshots win.
    var items = {};
    for (var row of rows.slice(-LIMITS.MAX_SUBMITTED)) {
      if (!items[row[0]]) items[row[0]] = [];
      items[row[0]].push(row[1]);
    }
    return writeEnvelope(storage, STORAGE.submitted, items);
  }

  // ── composer actions ──
  // The status-bar recall button must name its target: parked messages win over
  // anything newer that is already running. Only backend-confirmed canRecall items qualify.
  function recallTarget(queue) {
    if (!Array.isArray(queue)) return null;
    var eligible = queue.filter(function (it) { return it && it.canRecall === true && typeof it.id === 'string' && it.id; });
    if (!eligible.length) return null;
    var parked = eligible.filter(function (it) { return it.held === true; });
    if (parked.length) return parked[parked.length - 1];
    return eligible[eligible.length - 1];
  }
  function placeForEdit(input) {
    input = input || {};
    var draft = typeof input.draft === 'string' ? input.draft : '';
    var restorable = Array.isArray(input.restorable) ? input.restorable.slice() : [];
    var text = String(input.text == null ? '' : input.text).replace(/\r\n?/g, '\n');
    if (!text.trim()) return { draft: draft, restorable: restorable, mode: 'none' };
    if (!draft.trim()) return { draft: text, restorable: restorable, mode: 'editing' };
    restorable.push(text);
    return { draft: draft, restorable: restorable, mode: 'kept' };
  }

  // ── attention: what needs the person, and what changed since the last poll ──
  function statusOf(c) {
    if (!c || !c.live) return 'idle';
    if (c.prompt && c.prompt.kind === 'ask') return 'waiting';
    if (c.status === 'busy') return 'busy';
    if (c.status === 'waiting') return 'waiting';
    return 'idle';
  }
  function attentionRank(c) {
    if (!c || !c.live) return 3;
    var s = statusOf(c);
    return s === 'waiting' ? 0 : s === 'busy' ? 1 : 2;
  }
  function needsYou(conversations) {
    if (!Array.isArray(conversations)) return [];
    return conversations.filter(function (c) { return c && c.live && statusOf(c) === 'waiting'; }).sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
  }
  function clip(s, n) {
    var a = Array.from(String(s == null ? '' : s).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
    return a.length > n ? a.slice(0, n).join('') + '…' : a.join('');
  }
  function cleanTitle(t) { return clip(t, 40) || '未命名会话'; }

  // prevStates: Map<key, 'idle'|'busy'|'waiting'> from the previous poll.
  // events: waiting (a window newly asks for a choice), done (a phone-less window
  // went busy→idle), error (a busy/waiting window closed or vanished mid-turn).
  // First sight of a key only records a baseline; no event fires without a transition.
  function buildAttention(conversations, prevStates, opts) {
    opts = opts || {};
    var prev = prevStates instanceof Map ? prevStates : new Map(Object.entries(prevStates || {}));
    var now = Number.isFinite(opts.now) ? opts.now : Date.now();
    var states = new Map(), events = [], liveNow = new Set();
    for (var c of Array.isArray(conversations) ? conversations : []) {
      if (!isObj(c) || typeof c.key !== 'string' || !c.key) continue;
      var state = statusOf(c);
      states.set(c.key, state);
      if (!c.live) continue;
      liveNow.add(c.key);
      var before = prev.has(c.key) ? prev.get(c.key) : null;
      if (!before) continue;
      if (state === 'waiting' && before !== 'waiting') {
        events.push({ type: 'waiting', key: c.key, title: cleanTitle(c.title), at: now, question: c.prompt && typeof c.prompt.question === 'string' ? c.prompt.question : '' });
      } else if (state === 'idle' && before === 'busy') {
        events.push({ type: 'done', key: c.key, title: cleanTitle(c.title), at: now });
      }
    }
    for (var pair of prev) {
      var key = pair[0], last = pair[1];
      if ((last === 'busy' || last === 'waiting') && !liveNow.has(key)) {
        var title = opts.titles && typeof opts.titles.get === 'function' ? cleanTitle(opts.titles.get(key)) : '一个窗口';
        events.push({ type: 'error', key: key, title: title, at: now });
      }
    }
    return { states: states, events: events };
  }

  function describeEvent(ev) {
    ev = ev || {};
    var key = typeof ev.key === 'string' ? ev.key : '';
    var name = cleanTitle(ev.title);
    if (ev.type === 'waiting') {
      return {
        tag: 'cad-wait:' + key,
        title: '需要你选择 · ' + clip(name, 24),
        body: clip(ev.question, 120) || '窗口在等你选择或确认，点这里直接处理。',
        short: '「' + clip(name, 18) + '」在等你选择',
      };
    }
    if (ev.type === 'done') {
      return { tag: 'cad-done:' + key, title: '本轮已完成 · ' + clip(name, 24), body: '这一轮已经跑完，点这里查看回复。', short: '「' + clip(name, 18) + '」本轮已完成' };
    }
    if (ev.type === 'error') {
      return { tag: 'cad-stopped:' + key, title: '窗口停了 · ' + clip(name, 24), body: '窗口在执行中关闭或失联，这一轮可能没有完成。点这里查看记录。', short: '「' + clip(name, 18) + '」中途停了，可能没有完成' };
    }
    return { tag: 'cad:' + key, title: 'Claude Desk', body: '', short: '' };
  }

  // Apply an incremental poll payload (see src/poll-delta.mjs) to the conversation the
  // browser already holds. Returns a new payload whose `messages` is the complete list,
  // or null when the base version does not match or the delta is malformed — the caller
  // then asks for a normal full response instead of guessing.
  function applyConversationDelta(oldConv, baseVersion, payload) {
    if (!isObj(payload) || !isObj(payload.delta) || !oldConv || !Array.isArray(oldConv.messages)) return null;
    var d = payload.delta;
    if (typeof baseVersion !== 'string' || !baseVersion || d.base !== baseVersion) return null;
    if (!Array.isArray(d.set) || typeof d.count !== 'number' || !isFinite(d.count) || d.count < 0 || Math.floor(d.count) !== d.count) return null;
    if (d.count > oldConv.messages.length + 100000) return null;
    var out = {};
    for (var k in payload) if (Object.prototype.hasOwnProperty.call(payload, k) && k !== 'delta') out[k] = payload[k];
    var msgs = oldConv.messages.slice(0, d.count);
    for (var i = 0; i < d.set.length; i++) {
      var m = d.set[i];
      if (!isObj(m) || typeof m.idx !== 'number' || m.idx < 0 || m.idx >= d.count || Math.floor(m.idx) !== m.idx) return null;
      msgs[m.idx] = m;
    }
    for (var j = 0; j < d.count; j++) if (!isObj(msgs[j])) return null;
    out.messages = msgs;
    return out;
  }

  // Overview polling survives a flaky tunnel: 1s, 2s, 4s, then 8s between attempts.
  // `failures` is the number of consecutive failures so far (1 for the first retry).
  var OVERVIEW_RETRY_DELAYS_MS = [1000, 2000, 4000, 8000];
  function overviewRetryDelay(failures) {
    var n = Math.floor(Number(failures));
    if (!isFinite(n) || n < 1) n = 1;
    return OVERVIEW_RETRY_DELAYS_MS[Math.min(n, OVERVIEW_RETRY_DELAYS_MS.length) - 1];
  }

  return {
    STORAGE: STORAGE, LIMITS: LIMITS,
    loadDrafts: loadDrafts, saveDrafts: saveDrafts,
    loadRestorable: loadRestorable, saveRestorable: saveRestorable,
    loadSubmitted: loadSubmitted, saveSubmitted: saveSubmitted,
    rememberSubmitted: rememberSubmitted, submittedFor: submittedFor, consumeSubmitted: consumeSubmitted,
    recallTarget: recallTarget, placeForEdit: placeForEdit,
    statusOf: statusOf, attentionRank: attentionRank, needsYou: needsYou,
    buildAttention: buildAttention, describeEvent: describeEvent,
    overviewRetryDelay: overviewRetryDelay,
    applyConversationDelta: applyConversationDelta,
  };
});
