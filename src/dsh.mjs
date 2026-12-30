// Mac DeepSeek Harness bridge.
//
// The official DeepSeek Harness package on this Mac ships a desktop/web surface
// and a one-shot, resumable headless agent runner. This module adds the missing
// interactive terminal front end and a read-only projection of its sessions for
// Claude Desk. The official runtime still owns the agent loop, tools and native
// session history. The adapter talks to any OpenAI-compatible model gateway
// configured through DSH_GATEWAY_URL; its API key is read into memory only and
// injected into the child environment, never written to a file, transcript, log
// or API response.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fallbackTitle } from './local.mjs';
import { readableTitle, firstUserPrompt } from './titles.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DSH_MODEL = 'deepseek-v4-1-flash-261214';
export const DSH_MODEL_NAME = 'DeepSeek V4.1 Flash 1214';
export const DSH_PERMISSION_MODE = 'danger-full-access';
export const DSH_APPROVAL_POLICY = 'never';
export const DSH_SOURCE = 'mac';
export const DSH_KIND = 'ds';
const DSH_ID_RE = /^session-[A-Za-z0-9-]{8,100}$/;
const RX = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function isDshSessionId(id) { return typeof id === 'string' && DSH_ID_RE.test(id); }
export function defaultDshDir(env = process.env) { return env.CLAUDE_DESK_DSH_DIR || path.join(ROOT, 'data', 'ds'); }
export function dshSocketPath(sid, dir = defaultDshDir()) {
  if (!isDshSessionId(sid)) throw Object.assign(new Error('bad_session_id'), { code: 'bad_session_id' });
  return path.join(dir, 'run', `${sid}.sock`);
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function atomicWriteJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * Resolve the gateway URL, API key and profile for the official DeepSeek
 * Harness runtime. Configuration is explicit:
 *   DSH_GATEWAY_URL      base URL of an OpenAI-compatible gateway (required)
 *   DSH_CREDENTIALS_FILE JSON file holding { "manual_key": { "key": "…" } };
 *                        defaults to
 *                        ~/.config/deepseek-harness/profiles/<profile>/credentials.json
 *   DSH_PROFILE          profile directory name (default "prod")
 * The key is never returned from an HTTP handler or written to logs.
 */
export function readDshGatewayConfig({ home = os.homedir(), env = process.env } = {}) {
  const profile = env.DSH_PROFILE || 'prod';
  const file = env.DSH_CREDENTIALS_FILE || path.join(home, '.config', 'deepseek-harness', 'profiles', profile, 'credentials.json');
  let body;
  try { body = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { throw Object.assign(new Error('dsh_credentials_unavailable'), { code: 'dsh_credentials_unavailable' }); }
  const key = body?.manual_key?.key;
  if (typeof key !== 'string' || !key) throw Object.assign(new Error('dsh_key_unavailable'), { code: 'dsh_key_unavailable' });
  const gateway = String(env.DSH_GATEWAY_URL || '').trim().replace(/\/+$/, '');
  let parsed = null;
  try { parsed = new URL(gateway); } catch { /* reported below */ }
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) throw Object.assign(new Error('dsh_gateway_unavailable'), { code: 'dsh_gateway_unavailable' });
  return { profile, gateway, baseURL: `${gateway}/v1`, key, model: DSH_MODEL, modelName: DSH_MODEL_NAME };
}

/** Launch-only Cordis patch fragment that points the runtime at the configured gateway. */
export function buildDshPatch({ baseURL, model = DSH_MODEL, modelName = DSH_MODEL_NAME } = {}) {
  return [
    '# Generated for one gateway-routed DeepSeek Harness launch.',
    '- id: agent-default-model',
    '  config:',
    '    provider: deepseek-official',
    `    model: ${JSON.stringify(model)}`,
    '',
    '- id: llm-deepseek',
    '  config:',
    '    apiKeyEnv: DEEPSEEK_API_KEY',
    `    baseURL: ${JSON.stringify(baseURL)}`,
    '    models:',
    `      - id: ${JSON.stringify(model)}`,
    `        name: ${JSON.stringify(modelName)}`,
    '',
    '- id: web-search-deepseek',
    '  disabled: true',
    '',
    '- id: tool-web',
    '  disabled: true',
    '',
  ].join('\n');
}

/**
 * Run one real DeepSeek Harness turn in a child process. Every run uses the
 * owner-requested unrestricted preset and never-ask approval policy. The patch
 * file carries routing only; the credential exists only in the child environment.
 */
export function spawnDshTurn({
  config = null, nativeId = null, prompt, cwd, onEvent = () => {}, onChild = () => {}, onDiagnostic = () => {},
  env = process.env, home = os.homedir(), binary = null, timeoutMs = 0,
} = {}) {
  return new Promise((resolve, reject) => {
    if (typeof prompt !== 'string' || !prompt.trim()) { reject(Object.assign(new Error('empty_message'), { code: 'empty_message' })); return; }
    let cfg;
    try { cfg = config || readDshGatewayConfig({ home, env }); } catch (e) { reject(e); return; }
    let patchDir = null;
    const cleanup = () => { if (patchDir) { try { fs.rmSync(patchDir, { recursive: true, force: true }); } catch {} patchDir = null; } };
    try {
      if (nativeId && !DSH_ID_RE.test(nativeId)) throw Object.assign(new Error('bad_native_session_id'), { code: 'bad_native_session_id' });
      patchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-desk-dsh-'));
      fs.chmodSync(patchDir, 0o700);
      const patchFile = path.join(patchDir, 'gateway.cordis.patch.yml');
      fs.writeFileSync(patchFile, buildDshPatch(cfg), { mode: 0o600 });
      const exe = binary || env.CLAUDE_DESK_DSH_BIN || path.join(home, '.local', 'bin', 'dsh');
      const args = ['--profile', 'headless', '--patch', patchFile, '--json',
        '--permission-mode', DSH_PERMISSION_MODE, '--approval-policy', DSH_APPROVAL_POLICY];
      if (nativeId) args.push('--session-id', nativeId);
      args.push('--', prompt);
      const childEnv = {
        ...env,
        DSH_HOME: env.DSH_HOME || path.join(home, '.config', 'deepseek-harness', cfg.profile),
        DSH_TELEMETRY_DISABLED: '1',
        DEEPSEEK_API_KEY: cfg.key,
        DEEPSEEK_BASE_URL: cfg.baseURL,
        DEEPSEEK_SEARCH_BASE_URL: 'http://127.0.0.1:9',
      };
      let child;
      try { child = spawn(exe, args, { cwd, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] }); }
      catch (e) { cleanup(); reject(Object.assign(new Error('dsh_unavailable'), { code: 'dsh_unavailable' })); return; }
      let settled = false;
      let stderrTail = '';
      let timer = null;
      const finish = (fn, value) => { if (settled) return; settled = true; if (timer) clearTimeout(timer); cleanup(); fn(value); };
      try { onChild(child); } catch {}
      child.stderr?.setEncoding?.('utf8');
      child.stderr?.on('data', (chunk) => { stderrTail = (stderrTail + chunk).slice(-6000); });
      const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
      rl.on('line', (line) => {
        if (!line.trim()) return;
        let event;
        try { event = JSON.parse(line); } catch { onDiagnostic('non_json_event'); return; }
        try { onEvent(event); } catch (e) { onDiagnostic(String(e?.code || e?.name || 'event_handler_error')); }
      });
      child.once('error', (e) => { try { rl.close(); } catch {} finish(reject, Object.assign(new Error('dsh_unavailable'), { code: 'dsh_unavailable', cause: e })); });
      child.once('close', (code, signal) => { try { rl.close(); } catch {} finish(resolve, { code, signal, stderrTail }); });
      if (timeoutMs > 0) timer = setTimeout(() => { try { child.kill('SIGTERM'); } catch {} }, timeoutMs);
      timer?.unref?.();
    } catch (e) { cleanup(); reject(Object.assign(new Error(e?.code || 'dsh_unavailable'), { code: e?.code || 'dsh_unavailable' })); }
  });
}

function safeErrorCode(value) {
  const s = String(value || '').toLowerCase();
  return /^[a-z][a-z0-9_.-]{1,39}$/.test(s) ? s : 'dsh_turn_failed';
}

function toolResultText(result) {
  if (result == null) return '';
  if (typeof result === 'string') return result;
  try { return JSON.stringify(result, null, 2); } catch { return String(result); }
}

/**
 * One interactive DeepSeek session in the normalized Claude Desk shape. The
 * normalized file is our own projection; the official runtime keeps its native
 * encrypted/compressed session log under the runtime's DSH home for resume.
 */
export class InteractiveDshSession {
  constructor({ id, cwd, dir = defaultDshDir(), pid = process.pid, existing = null, version = '0.4.0-rc.1' } = {}) {
    if (!isDshSessionId(id)) throw Object.assign(new Error('bad_session_id'), { code: 'bad_session_id' });
    this.dir = dir; this.file = path.join(dir, 'sessions', `${id}.json`); this._toolById = new Map();
    const now = Date.now();
    this.record = existing || {
      format: 1, id, source: DSH_SOURCE, kind: DSH_KIND, device: 'mac', title: '新会话', cwd,
      createdAt: now, updatedAt: now, firstMessageAt: null, lastMessageAt: null,
      model: DSH_MODEL, modelDisplay: DSH_MODEL_NAME, models: [DSH_MODEL], automated: false,
      stats: { turns: 0, replies: 0, tools: 0, notices: 0 }, transcriptVersion: version,
      nativeId: null, rev: 0, messages: [], runtime: 'DeepSeek Harness',
      gatewayProfile: 'prod', permissionMode: DSH_PERMISSION_MODE, approvalPolicy: DSH_APPROVAL_POLICY,
      lastError: null, live: true, status: 'idle', pid, waitingFor: null, startedAt: now,
    };
    this.record.model = DSH_MODEL; this.record.modelDisplay = DSH_MODEL_NAME;
    this.record.permissionMode = DSH_PERMISSION_MODE; this.record.approvalPolicy = DSH_APPROVAL_POLICY;
    this.record.lastError = this.record.lastError || null;
    this.record.live = true; this.record.pid = pid; this.record.waitingFor = null;
    for (const m of this.record.messages || []) if (m.role === 'tool' && m.pending && m.id) this._toolById.set(m.id, m);
  }
  save() {
    this.record.rev = (Number(this.record.rev) || 0) + 1;
    this.record.updatedAt = Math.max(Date.now(), (Number(this.record.updatedAt) || 0) + 1);
    atomicWriteJson(this.file, this.record);
  }
  markLive(status = 'idle') {
    this.record.live = true; this.record.status = status; this.record.pid = process.pid; this.record.waitingFor = null;
    if (!this.record.startedAt) this.record.startedAt = Date.now();
    this.save();
  }
  markClosed() { this.record.live = false; this.record.status = 'closed'; this.record.pid = null; this.record.waitingFor = null; this.save(); }
  beginTurn(text) {
    const now = Date.now();
    if (this.record.stats.turns === 0) this.record.title = fallbackTitle(text);
    this.record.stats.turns++; this.record.lastError = null; this.record.status = 'busy';
    if (this.record.firstMessageAt == null) this.record.firstMessageAt = now;
    this.record.lastMessageAt = now;
    this.record.messages.push({ role: 'user', content: text, ts: now });
    this.save();
  }
  appendAssistant(text, ts = Date.now()) {
    if (typeof text !== 'string' || !text.trim()) return;
    this.record.stats.replies++; this.record.lastMessageAt = ts;
    this.record.messages.push({ role: 'assistant', content: text, ts, model: DSH_MODEL });
    this.save();
  }
  addToolCall(event, ts = Date.now()) {
    const id = String(event.callId || `call-${this.record.stats.tools + 1}`);
    if (this._toolById.has(id)) return;
    const tool = { role: 'tool', id, name: String(event.tool || event.name || 'tool'), input: event.input ?? null, output: '', images: [], isError: false, pending: true, ts };
    this.record.stats.tools++; this._toolById.set(id, tool); this.record.messages.push(tool); this.save();
  }
  finishTool(event, ts = Date.now()) {
    const id = String(event.callId || '');
    const tool = this._toolById.get(id);
    if (!tool) return;
    tool.pending = false; tool.output = toolResultText(event.result ?? event.output ?? ''); tool.ts = ts;
    const status = String(event.status || '').toLowerCase();
    tool.isError = !!(event.isError || event.error || (status && !['completed', 'complete', 'success', 'succeeded', 'ok'].includes(status)));
    this.record.lastMessageAt = ts; this.save();
  }
  failTurn(code, note = null) {
    this.record.lastError = safeErrorCode(code);
    if (note) {
      this.record.stats.notices++;
      this.record.messages.push({ role: 'notice', subtype: 'dsh-error', content: String(note).slice(0, 1200), ts: Date.now() });
    }
    this.save();
  }
  /** Mark the active turn as paused by the owner from the phone. Pending tools can never return now. */
  interruptTurn(ts = Date.now()) {
    for (const m of this.record.messages || []) {
      if (m.role === 'tool' && m.pending) { m.pending = false; m.isError = true; m.output = '（本轮已暂停，工具没有返回结果。）'; m.ts = ts; }
    }
    this.record.lastError = 'interrupted';
    this.record.stats = this.record.stats || { turns: 0, replies: 0, tools: 0, notices: 0 };
    this.record.stats.notices = (Number(this.record.stats.notices) || 0) + 1;
    this.record.messages.push({ role: 'notice', subtype: 'dsh-error', content: '已暂停：本轮已由你在手机上中断，未完成的步骤不会再继续。终端仍在线，可以发送新的指令。', ts });
    this.record.lastMessageAt = ts;
    this.save();
  }
  endTurn() { this.record.status = 'idle'; this.record.live = true; this.record.pid = process.pid; this.save(); }
}

/** Read-only scanner for normalized Mac DeepSeek sessions written by the terminal. */
export class DshVault {
  constructor({ dir = defaultDshDir(), throttleMs = 180 } = {}) {
    this.dir = dir; this.throttleMs = throttleMs; this.metas = new Map(); this.convs = new Map();
    this._lastScan = 0; this._refreshing = null; this._records = new Map(); this.diagnostics = { failed: 0, parsed: 0, reused: 0 };
  }
  async init() { await this.refresh({ force: true }); return this; }
  async refresh({ force = false } = {}) {
    if (this._refreshing) return this._refreshing;
    const now = Date.now();
    if (!force && now - this._lastScan < this.throttleMs) return;
    this._lastScan = now;
    const task = this._scan(); this._refreshing = task;
    try { return await task; } finally { if (this._refreshing === task) this._refreshing = null; }
  }
  async _scan() {
    let names = [];
    try { names = fs.readdirSync(path.join(this.dir, 'sessions')); } catch {}
    const metas = new Map(), convs = new Map(), records = new Map();
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const file = path.join(this.dir, 'sessions', name);
      let rec, st;
      try {
        st = fs.statSync(file);
        if (!st.isFile()) continue;
        // Normalized records are rewritten in full by the terminal wrapper. Reuse
        // the parsed object when inode/size/mtime are unchanged; liveness is still
        // derived below from the current PID on every scan.
        const stamp = `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
        const cached = this._records.get(file);
        if (cached && cached.stamp === stamp) { rec = cached.rec; records.set(file, cached); this.diagnostics.reused++; }
        else { rec = JSON.parse(fs.readFileSync(file, 'utf8')); records.set(file, { stamp, rec }); this.diagnostics.parsed++; }
      } catch { continue; }
      if (!rec || rec.format !== 1 || rec.source !== 'mac' || rec.kind !== 'ds' || !isDshSessionId(rec.id)) continue;
      if (`${rec.id}.json` !== name) continue;
      const alive = rec.live === true && pidAlive(rec.pid);
      const status = alive ? (rec.status === 'busy' ? 'busy' : rec.status === 'waiting' ? 'waiting' : 'idle') : 'closed';
      const now = Date.now();
      const version = `${Number(rec.rev) || 0}:${Number(rec.updatedAt) || 0}`;
      const stats = rec.stats || { turns: 0, replies: 0, tools: 0, notices: 0 };
      const messages = Array.isArray(rec.messages) ? rec.messages : [];
      // An untouched DeepSeek window is saved as "新会话"; show where and when it was opened instead.
      const title = readableTitle(rec.title, {
        cwd: rec.cwd || null, startedAt: rec.startedAt || rec.createdAt || rec.updatedAt || st.mtimeMs,
        firstPrompt: firstUserPrompt(messages),
      });
      const common = {
        format: 1, id: rec.id, source: 'mac', kind: 'ds', device: 'mac', title, cwd: rec.cwd || null,
        model: DSH_MODEL, modelDisplay: DSH_MODEL_NAME,
        updatedAt: rec.updatedAt || st.mtimeMs || now, createdAt: rec.createdAt || rec.startedAt || rec.updatedAt || st.birthtimeMs || now,
        firstMessageAt: rec.firstMessageAt ?? null, lastMessageAt: rec.lastMessageAt ?? null,
        automated: !!rec.automated, stats, version, transcriptVersion: rec.transcriptVersion || null,
        runtime: 'DeepSeek Harness', gatewayProfile: rec.gatewayProfile || 'prod', permissionMode: rec.permissionMode || DSH_PERMISSION_MODE,
        approvalPolicy: rec.approvalPolicy || DSH_APPROVAL_POLICY, lastError: rec.lastError || null,
        live: alive, status, waitingFor: alive ? (rec.waitingFor || null) : null, pid: alive ? rec.pid : null,
        stale: false, error: null,
      };
      metas.set(rec.id, { ...common, key: `mac:${rec.id}`, project: rec.cwd || null, sizeBytes: st.size });
      convs.set(rec.id, { ...common, models: [DSH_MODEL], messages, nativeId: rec.nativeId || null });
    }
    // Forget files that disappeared or failed to parse; everything else is carried forward.
    this._records = records;
    this.metas = metas; this.convs = convs;
  }
  listMeta() { return [...this.metas.values()]; }
  getConversation(id) { const c = this.convs.get(id); return c ? { ...c } : null; }
  getRegistry(id) { const m = this.metas.get(id); return m && m.live ? { id, pid: m.pid, cwd: m.cwd, status: m.status, startedAt: m.createdAt, waitingFor: null, name: m.title, version: m.transcriptVersion, runtime: 'DeepSeek Harness' } : null; }
  listRegistry() { return this.listMeta().filter(m => m.live).map(m => this.getRegistry(m.id)); }
}

/** Preserve the LocalVault interface while adding the independent DeepSeek store. */
export class CombinedMacVault {
  constructor(vaults) { this.vaults = vaults; this.kinds = vaults.map(v => v instanceof DshVault || v?.isDshVault ? 'ds' : 'cc'); }
  async init() { for (const v of this.vaults) await v.init(); return this; }
  async refresh(opts = {}) { await Promise.all(this.vaults.map(v => v.refresh(opts))); }
  listMeta() { return this.vaults.flatMap(v => v.listMeta()); }
  getConversation(id) { for (const v of this.vaults) { const c = v.getConversation(id); if (c) return c; } return null; }
  getRegistry(id) { for (const v of this.vaults) { const r = v.getRegistry?.(id); if (r) return r; } return null; }
  listRegistry() { return this.vaults.flatMap(v => v.listRegistry?.() || []); }
  hasKind(kind) { return this.kinds.includes(kind); }
}

/** Local Unix-socket RPC used to deliver phone messages to the one live terminal process. */
export function startDshControlServer({ sockPath, onPrompt = () => {}, onInterrupt = null } = {}) {
  fs.mkdirSync(path.dirname(sockPath), { recursive: true, mode: 0o700 });
  try { fs.chmodSync(path.dirname(sockPath), 0o700); } catch {}
  try { fs.unlinkSync(sockPath); } catch {}
  const server = net.createServer((socket) => {
    socket.setEncoding('utf8'); let buf = '';
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buf += chunk;
      if (buf.length > 640 * 1024) { socket.destroy(); return; }
      let at;
      while ((at = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, at); buf = buf.slice(at + 1);
        let msg; try { msg = JSON.parse(line); } catch { try { socket.write('{"ok":false,"error":"bad_json"}\n'); } catch {} continue; }
        if (msg?.type === 'interrupt') {
          if (typeof onInterrupt !== 'function') { try { socket.write('{"ok":false,"error":"unsupported"}\n'); } catch {} continue; }
          try {
            const r = onInterrupt(msg) || {};
            socket.write(JSON.stringify({ ok: true, interrupted: r.interrupted === true }) + '\n');
          } catch { try { socket.write('{"ok":false,"error":"interrupt_failed"}\n'); } catch {} }
          continue;
        }
        if (msg?.type !== 'prompt' || typeof msg.text !== 'string' || !msg.text.trim() || msg.text.length > 32000) { try { socket.write('{"ok":false,"error":"bad_prompt"}\n'); } catch {} continue; }
        try { onPrompt(msg.text); socket.write(JSON.stringify({ ok: true, queued: true }) + '\n'); }
        catch { try { socket.write('{"ok":false,"error":"queue_failed"}\n'); } catch {} }
      }
    });
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error('control_listen_timeout'), { code: 'control_listen_timeout' })), 2500); timer.unref?.();
    server.once('error', (e) => { clearTimeout(timer); reject(Object.assign(new Error('control_listen_failed'), { code: 'control_listen_failed', cause: e })); });
    server.listen(sockPath, () => { clearTimeout(timer); try { fs.chmodSync(sockPath, 0o600); } catch {} resolve(server); });
  });
}

/** Deliver a prompt to a live DeepSeek terminal and wait for its small acknowledgement. */
export function sendDshPrompt({ sid, text, dir = defaultDshDir(), timeoutMs = 3000 } = {}) {
  return new Promise((resolve, reject) => {
    let sockPath; try { sockPath = dshSocketPath(sid, dir); } catch (e) { reject(e); return; }
    let settled = false;
    const socket = net.createConnection(sockPath);
    const done = (fn, v) => { if (settled) return; settled = true; clearTimeout(timer); try { socket.destroy(); } catch {} fn(v); };
    const timer = setTimeout(() => done(reject, Object.assign(new Error('dsh_control_timeout'), { code: 'dsh_control_timeout' })), timeoutMs); timer.unref?.();
    let buf = '';
    socket.setEncoding('utf8');
    socket.on('connect', () => { try { socket.write(JSON.stringify({ type: 'prompt', text }) + '\n'); } catch { done(reject, Object.assign(new Error('window_write_failed'), { code: 'window_write_failed' })); } });
    socket.on('data', (chunk) => { buf += chunk; const at = buf.indexOf('\n'); if (at < 0) return; try { const d = JSON.parse(buf.slice(0, at)); if (d.ok) done(resolve, d); else done(reject, Object.assign(new Error(d.error || 'window_write_failed'), { code: 'window_write_failed' })); } catch { done(reject, Object.assign(new Error('window_write_failed'), { code: 'window_write_failed' })); } });
    socket.on('error', () => done(reject, Object.assign(new Error('window_write_failed'), { code: 'window_write_failed' })));
    socket.on('close', () => { if (!settled) done(reject, Object.assign(new Error('window_closed'), { code: 'window_closed' })); });
  });
}

/** Ask a live DeepSeek terminal to interrupt its active turn. Older wrappers answer `bad_prompt`
 *  and newer ones without a handler answer `unsupported`; both become the stable `unsupported` code. */
export function sendDshInterrupt({ sid, dir = defaultDshDir(), timeoutMs = 3000 } = {}) {
  return new Promise((resolve, reject) => {
    let sockPath; try { sockPath = dshSocketPath(sid, dir); } catch (e) { reject(e); return; }
    let settled = false;
    const socket = net.createConnection(sockPath);
    const done = (fn, v) => { if (settled) return; settled = true; clearTimeout(timer); try { socket.destroy(); } catch {} fn(v); };
    const timer = setTimeout(() => done(reject, Object.assign(new Error('dsh_control_timeout'), { code: 'dsh_control_timeout' })), timeoutMs); timer.unref?.();
    let buf = '';
    socket.setEncoding('utf8');
    socket.on('connect', () => { try { socket.write('{"type":"interrupt"}\n'); } catch { done(reject, Object.assign(new Error('window_write_failed'), { code: 'window_write_failed' })); } });
    socket.on('data', (chunk) => {
      buf += chunk; const at = buf.indexOf('\n'); if (at < 0) return;
      try {
        const d = JSON.parse(buf.slice(0, at));
        if (d.ok) done(resolve, { ok: true, interrupted: d.interrupted === true });
        else {
          let code = typeof d.error === 'string' && /^[a-z_]{1,40}$/.test(d.error) ? d.error : 'window_write_failed';
          if (code === 'bad_prompt' || code === 'unsupported') code = 'unsupported';
          done(reject, Object.assign(new Error(code), { code }));
        }
      } catch { done(reject, Object.assign(new Error('window_write_failed'), { code: 'window_write_failed' })); }
    });
    socket.on('error', () => done(reject, Object.assign(new Error('window_write_failed'), { code: 'window_write_failed' })));
    socket.on('close', () => { if (!settled) done(reject, Object.assign(new Error('window_closed'), { code: 'window_closed' })); });
  });
}

/** CLI-only helpers live below; the HTTP server never invokes them. */
export async function interactiveDshMain(argv = process.argv.slice(2), io = process, env = process.env, home = os.homedir()) {
  const args = Array.from(argv || []);
  if (args.includes('--help') || args.includes('-h')) {
    io.stdout.write([
      'deepseek1214 — DeepSeek Harness interactive terminal',
      '',
      'Usage:',
      '  deepseek1214                  start a new session in the current directory',
      '  deepseek1214 --resume <id>    continue a saved Claude Desk DeepSeek session',
      '  deepseek1214 --print <text>   answer one prompt and exit (no terminal UI)',
      '  deepseek1214 --version',
      '',
      `Model: ${DSH_MODEL} (${DSH_MODEL_NAME})`,
      `Permissions: ${DSH_PERMISSION_MODE}, approval: ${DSH_APPROVAL_POLICY}`,
      '',
      'Inside the terminal: /help, /status, /exit.',
      '',
    ].join('\n'));
    return 0;
  }
  if (args.includes('--version')) { io.stdout.write(`deepseek1214 1.0 · DeepSeek Harness 0.4 · ${DSH_MODEL}\n`); return 0; }
  const dir = defaultDshDir(env);
  const config = readDshGatewayConfig({ home, env });
  let resume = null, forcedId = null, printText = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--resume') resume = args[++i] || '';
    else if (args[i] === '--id') forcedId = args[++i] || '';
    else if (args[i] === '--print') printText = args[++i] || '';
    else if (!args[i].startsWith('-') && printText == null && !resume && !forcedId) { printText = args[i]; }
  }
  if (resume && !isDshSessionId(resume)) throw Object.assign(new Error('bad_session_id'), { code: 'bad_session_id' });
  if (forcedId && !isDshSessionId(forcedId)) throw Object.assign(new Error('bad_session_id'), { code: 'bad_session_id' });

  if (printText != null) {
    let nativeId = null, failure = null;
    const r = await spawnDshTurn({ config, prompt: printText, cwd: io.cwd ? io.cwd() : process.cwd(), env, home, onEvent: (e) => {
      if (e.type === 'session') nativeId = e.sessionId || nativeId;
      if (e.type === 'text') io.stdout.write(String(e.text || '') + '\n');
      if (e.type === 'final' && e.reason && e.reason.kind && e.reason.kind !== 'completed') failure = e.reason.kind;
    } });
    if (r.code !== 0 || failure) throw Object.assign(new Error(failure || 'dsh_failed'), { code: 'dsh_failed' });
    return 0;
  }

  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(dir, 'run'), { recursive: true, mode: 0o700 });
  const id = resume || forcedId || `session-${crypto.randomUUID()}`;
  const file = path.join(dir, 'sessions', `${id}.json`);
  const lockFile = path.join(dir, 'run', `${id}.lock`);
  let existing = null;
  if (fs.existsSync(file)) {
    if (!resume) throw Object.assign(new Error('session_exists'), { code: 'session_exists' });
    existing = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!existing || existing.kind !== 'ds' || existing.id !== id) throw Object.assign(new Error('not_found'), { code: 'not_found' });
  } else if (resume) throw Object.assign(new Error('not_found'), { code: 'not_found' });
  // One live writer per session. A stale lock from a dead wrapper is recovered.
  for (let attempt = 0; attempt < 2; attempt++) {
    try { const fd = fs.openSync(lockFile, 'wx', 0o600); fs.writeSync(fd, String(process.pid)); fs.closeSync(fd); break; }
    catch (e) {
      if (e.code !== 'EEXIST' || attempt) throw Object.assign(new Error('session_in_use'), { code: 'session_in_use' });
      let owner = 0; try { owner = Number(fs.readFileSync(lockFile, 'utf8')); } catch {}
      if (pidAlive(owner)) throw Object.assign(new Error('session_in_use'), { code: 'session_in_use' });
      try { fs.unlinkSync(lockFile); } catch {}
    }
  }
  const sockPath = dshSocketPath(id, dir);
  const cwd = existing?.cwd || (io.cwd ? io.cwd() : process.cwd());
  const session = new InteractiveDshSession({ id, cwd, dir, existing });
  let readlineIf = null, control = null, child = null, closing = false, cleaned = false, active = false, inputClosed = false;
  let turnInterrupted = false, interruptKillTimer = null;
  const queue = [];
  const cleanup = () => {
    if (cleaned) return; cleaned = true;
    try { control?.close(); } catch {}
    try { fs.unlinkSync(sockPath); } catch {}
    try { fs.unlinkSync(lockFile); } catch {}
  };
  const closeNow = () => {
    if (closing) return; closing = true;
    try { readlineIf?.close(); } catch {}
    try { control?.close(); } catch {}
    if (!active) { try { session.markClosed(); } catch {} cleanup(); process.exitCode = 0; setTimeout(() => io.exit ? io.exit(0) : process.exit(0), 5).unref?.(); }
    else { try { child?.kill('SIGTERM'); } catch {} }
  };
  const enqueue = (text) => {
    if (closing) return false;
    if (typeof text !== 'string' || !text.trim()) return false;
    if (text.trim() === '/exit' || text.trim() === '/quit') { queue.push({ command: 'exit' }); pump(); return true; }
    queue.push({ text: text.replace(/\r\n?/g, '\n') }); pump(); return true;
  };
  const writeOut = (s) => { try { io.stdout.write(s); } catch {} };
  const promptUser = () => { if (!readlineIf || inputClosed || closing || !io.stdin?.isTTY) return; try { readlineIf.prompt(); } catch { /* terminal went away */ } };
  const runTurn = async (text) => {
    active = true; turnInterrupted = false; let nativeId = session.record.nativeId || null; let sawText = false; let finalReason = null; let finalText = '';
    session.beginTurn(text);
    try {
      const r = await spawnDshTurn({ config, nativeId, prompt: text, cwd: session.record.cwd || cwd, env, home, onEvent: (e) => {
        if (e.type === 'session') { if (e.sessionId && session.record.nativeId !== e.sessionId) { session.record.nativeId = e.sessionId; session.save(); } nativeId = e.sessionId || nativeId; }
        else if (e.type === 'text') { sawText = true; const t = String(e.text || ''); if (t.trim()) { session.appendAssistant(t); writeOut(`\n${t.replace(/\n/g, '\n  ')}\n`); } }
        else if (e.type === 'tool_call') { session.addToolCall(e); const input = e.input && typeof e.input === 'object' ? (e.input.description || e.input.command || e.input.file_path || e.input.path || '') : ''; writeOut(`\n  ⚙ ${String(e.tool || e.name || 'tool')}${input ? ' · ' + String(input).split('\n')[0].slice(0, 160) : ''}\n`); }
        else if (e.type === 'tool_result') { session.finishTool(e); const st = String(e.status || ''); if (st && st !== 'completed') writeOut(`  ↳ ${st}\n`); }
        else if (e.type === 'final') { finalReason = e.reason || null; finalText = String(e.text || ''); }
      }, onChild: (c) => { child = c; } });
      if (turnInterrupted) {
        session.interruptTurn(); writeOut('\n  ⏸ 本轮已暂停（手机上点了暂停）。终端保持在线，可以继续输入。\n');
      } else if (!(finalReason && finalReason.kind === 'completed') || r.code !== 0) {
        const code = finalReason && finalReason.kind && finalReason.kind !== 'completed' ? finalReason.kind : 'dsh_process_failed';
        session.failTurn(code, null); writeOut(`\n  ⚠ 本轮没有完成（${safeErrorCode(code)}）。终端保持在线，可以继续输入。\n`);
      } else if (!sawText && finalText.trim()) { session.appendAssistant(finalText); writeOut(`\n${finalText}\n`); }
      else if (!session.record.lastError) { /* successful turn; lastError already cleared at beginTurn */ }
    } catch (e) {
      if (turnInterrupted) { session.interruptTurn(); writeOut('\n  ⏸ 本轮已暂停（手机上点了暂停）。终端保持在线，可以继续输入。\n'); }
      else { session.failTurn(e?.code || 'dsh_unavailable', null); writeOut(`\n  ⚠ 无法启动 DeepSeek Harness（${safeErrorCode(e?.code || 'dsh_unavailable')}）。请检查安装与模型网关配置后重试。\n`); }
    } finally { clearTimeout(interruptKillTimer); interruptKillTimer = null; turnInterrupted = false; child = null; session.endTurn(); active = false; }
  };
  const pump = async () => {
    if (active || closing) return;
    if (io.stdout.isTTY && readlineIf) { try { readlineIf.pause(); } catch {} }
    while (queue.length && !closing) {
      const item = queue.shift();
      if (item.command === 'exit') { closing = true; break; }
      const text = item.text;
      writeOut(`\n你 › ${text.replace(/\n/g, '\n  ')}\nDeepSeek › `);
      await runTurn(text);
      writeOut('\n'); promptUser();
    }
    if (closing) { session.markClosed(); cleanup(); try { readlineIf?.close(); } catch {} if (io.exit) io.exit(0); return; }
    if (readlineIf && !inputClosed) { try { readlineIf.resume(); } catch {} promptUser(); }
  };

  // Socket first, then publish the live record: a watcher that sees the file can connect immediately.
  control = await startDshControlServer({ sockPath, onInterrupt: () => {
    if (closing || !active || !child) return { interrupted: false };
    turnInterrupted = true;
    const running = child;
    try { running.kill('SIGTERM'); } catch { /* reported below by the child exiting */ }
    clearTimeout(interruptKillTimer);
    interruptKillTimer = setTimeout(() => { try { if (running.exitCode === null && running.signalCode === null) running.kill('SIGKILL'); } catch { /* already gone */ } }, 2000);
    interruptKillTimer.unref?.();
    return { interrupted: true };
  }, onPrompt: (text) => {
    if (closing) throw new Error('closing');
    if (io.stdout.isTTY && readlineIf) { try { readlineIf.clearLine?.(0); readlineIf.cursorTo?.(0); } catch {} }
    queue.push({ text: text.replace(/\r\n?/g, '\n') }); pump(); return true;
  } });
  session.markLive('idle');
  process.once('exit', cleanup);
  if (!io.stdin?.isTTY) io.stdin?.on?.('end', () => enqueue('/exit'));
  writeOut(`\nDeepSeek Harness · ${config.gateway}\n模型  ${DSH_MODEL}  (${DSH_MODEL_NAME})\n权限  ${DSH_PERMISSION_MODE} · 免逐项审批\n工作区  ${session.record.cwd}\n会话  ${id}\n输入 /help 查看终端命令，/exit 退出。\n`);
  readlineIf = readline.createInterface({ input: io.stdin, output: io.stdout, terminal: !!(io.stdout.isTTY && io.stdin.isTTY), prompt: '你 › ' });
  readlineIf.on('line', (line) => {
    const t = line.trim();
    if (!t) { promptUser(); return; }
    if (t === '/help') { writeOut('\n/status  查看模型、权限、会话与工作目录\n/exit    退出终端（也可按 Ctrl+D）\n普通文字直接回车发送给 DeepSeek。\n'); promptUser(); return; }
    if (t === '/status') { writeOut(`\n模型 ${DSH_MODEL} · 权限 ${DSH_PERMISSION_MODE} · 审批 ${DSH_APPROVAL_POLICY} · ${active ? '正在执行任务' : '空闲'}\n会话 ${id}\n原生会话 ${session.record.nativeId || '首轮后生成'}\n工作区 ${session.record.cwd}\n`); promptUser(); return; }
    if (!enqueue(line)) promptUser();
  });
  // EOF (piped input or Ctrl+D) drains accepted work first, then closes the session.
  // readline has already closed itself in that case, so never repaint its prompt.
  readlineIf.on('close', () => { inputClosed = true; if (!closing) enqueue('/exit'); });
  const onSignal = () => {
    if (closing) return;
    if (active && child) { try { child.kill('SIGTERM'); } catch {} }
    closing = true; try { session.markClosed(); } catch {} cleanup(); try { readlineIf?.close(); } catch {} if (io.exit) io.exit(0);
  };
  process.once('SIGINT', onSignal); process.once('SIGTERM', onSignal);
  promptUser();
  await new Promise((resolve) => { const iv = setInterval(() => { if (closing || (inputClosed && !active && !queue.length)) { clearInterval(iv); resolve(); } }, 60); });
  return 0;
}
