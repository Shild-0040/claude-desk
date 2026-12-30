// Managed interactive terminal windows on this Mac, backed by a private tmux server.
//
// Each managed window is one real interactive `claude` process on its own pty.
// A Mac Terminal window may attach to it; the web console reaches the very same
// process through tmux. Text goes through tmux's paste buffer over stdin (never
// argv, never a shell), with bracketed paste so newlines stay in one draft.
import { spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { cleanChildEnv } from './env.mjs';

const SID_RE = /^[A-Za-z0-9._-]{1,128}$/;
export class WindowHostError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function shellQuote(s) { return `'${String(s).replace(/'/g, `'\\''`)}'`; }

/** Parse Claude Code's interactive AskUserQuestion menu from a captured terminal screen.
 *  This is intentionally limited to the documented "Ask · …" UI: it never guesses at
 *  ordinary shell output. Returns null when no complete question menu is visible. */
export function parseAskPrompt(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  let headerIdx = -1, header = '';
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^\s*Ask\s*·\s*(.*?)\s*$/u.exec(lines[i]);
    if (m) { headerIdx = i; header = m[1].trim(); break; }
  }
  if (headerIdx < 0) return null;
  let footerIdx = -1, footer = '';
  for (let i = lines.length - 1; i > headerIdx; i--) {
    if (/^\s*[↑↓]/u.test(lines[i]) && /navigate|toggle|select|confirm|submit|cancel/.test(lines[i])) {
      footerIdx = i; footer = lines[i].trim(); break;
    }
  }
  const end = footerIdx > headerIdx ? footerIdx : lines.length;
  const optionRe = /^\s*(❯)?\s*(\d+)\.\s*(?:\[([^\]]*)\]\s*)?(.*?)\s*$/u;
  const submitRe = /^\s*(❯)?\s*(Submit)\s*$/iu;
  const options = [];
  const questionParts = [];
  let hasSubmit = false, submitCursor = false;
  for (let i = headerIdx + 1; i < end; i++) {
    const raw = lines[i].replace(/\s+$/u, '');
    if (!raw.trim()) continue;
    const om = optionRe.exec(raw);
    if (om) {
      const label = om[4].trim();
      options.push({
        index: Number(om[2]), label,
        checked: om[3] == null ? null : /[✔✓x]/iu.test(om[3]),
        cursor: !!om[1], description: '', other: /^type something else\b/iu.test(label),
      });
      continue;
    }
    const sm = submitRe.exec(raw);
    if (sm) { hasSubmit = true; submitCursor = !!sm[1]; continue; }
    if (options.length) {
      const last = options[options.length - 1];
      const piece = raw.trim();
      if (piece && !/^[-─]+$/u.test(piece)) last.description = last.description ? `${last.description} ${piece}` : piece;
    } else {
      questionParts.push(raw.trim());
    }
  }
  if (!options.length) return null;
  const multiSelect = options.some(o => o.checked !== null) || /space\s+to\s+toggle/iu.test(footer);
  if (!multiSelect) for (const o of options) o.checked = null;
  const clean = {
    kind: 'ask', header, question: questionParts.join(' ').trim(), multiSelect,
    options, submit: hasSubmit ? { cursor: submitCursor } : null, footer,
  };
  clean.fingerprint = crypto.createHash('sha256').update(JSON.stringify({
    header, question: clean.question, multiSelect: clean.multiSelect,
    options: clean.options.map(o => [o.index, o.label, o.description, o.checked, o.cursor]),
    submit: clean.submit,
  })).digest('hex').slice(0, 16);
  return clean;
}

/** Pure decision step for an interactive question: which terminal keys to send for one tap.
 *  Only navigation, toggle, submit and cancel are ever produced. */
export function planAskKeys(prompt, { action, index = null } = {}) {
  const bad = (code) => Object.assign(new Error(code), { code });
  if (!prompt) throw bad('prompt_gone');
  if (!['select', 'toggle', 'submit', 'cancel'].includes(action)) throw bad('bad_answer_action');
  if (action === 'cancel') return ['Escape'];
  const order = prompt.options.map(o => o.index);
  if (prompt.submit) order.push('submit');
  const cursor = prompt.submit?.cursor ? 'submit' : prompt.options.find(o => o.cursor)?.index;
  const move = (target) => {
    const from = order.indexOf(cursor), to = order.indexOf(target);
    if (from < 0 || to < 0) throw bad('prompt_unknown_cursor');
    const delta = to - from;
    return delta === 0 ? [] : Array(Math.abs(delta)).fill(delta > 0 ? 'Down' : 'Up');
  };
  if (action === 'submit') {
    if (!prompt.submit) throw bad('no_submit');
    return [...move('submit'), 'Enter'];
  }
  const opt = prompt.options.find(o => o.index === Number(index));
  if (!opt) throw bad('bad_option');
  if (action === 'toggle' && !prompt.multiSelect) throw bad('not_multi_select');
  if (action === 'select' && prompt.multiSelect) throw bad('use_toggle');
  return [...move(opt.index), action === 'toggle' ? 'Space' : 'Enter'];
}

/** Directories explicitly accepted by the user in Claude Code's own folder-trust settings. Never infer trust from a path or a label. */
export function discoverWorkspaces({ home = os.homedir(), configPath = path.join(home, '.claude.json') } = {}) {
  const out = [];
  let homeReal = null; try { homeReal = fs.realpathSync(home); } catch { /* display name only */ }
  const add = (p, explicitlyTrusted = false) => {
    if (!explicitlyTrusted || !p || typeof p !== 'string' || !path.isAbsolute(p)) return;
    let real; try { real = fs.realpathSync(p); } catch { return; }
    try { if (!fs.statSync(real).isDirectory()) return; } catch { return; }
    if (!out.some(x => x.path === real)) out.push({ path: real, name: real === homeReal ? '个人目录' : path.basename(real) });
  };
  try {
    const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    for (const [p, v] of Object.entries(cfg.projects || {})) {
      // Only Claude Code's persisted affirmative choice counts. The home folder may still show its
      // "Trust this folder?" prompt even for some other state, and a headless window cannot answer it.
      if (v && v.hasTrustDialogAccepted === true) add(p, true);
    }
  } catch { /* missing or unreadable config: offer nothing rather than launch into a trust prompt */ }
  return out;
}

export class TerminalHost {
  constructor({
    socketPath, binary = '/opt/homebrew/bin/claude', tmuxBinary = '/opt/homebrew/bin/tmux',
    spawnImpl = nodeSpawn, env = process.env, workspaces, discover = discoverWorkspaces,
    commandTimeoutMs = 8000, pasteSettleMs = 160, openTerminal = true, logger = null,
    directInput = process.platform === 'darwin', osascriptBinary = '/usr/bin/osascript', psBinary = '/bin/ps',
    dsBinary = process.env.CLAUDE_DESK_DSH_BIN || path.join(os.homedir(), '.local', 'bin', 'deepseek1214'),
  } = {}) {
    if (!socketPath) throw new Error('TerminalHost requires a socketPath');
    this.socketPath = socketPath; this.binary = binary; this.tmuxBinary = tmuxBinary;
    // DeepSeek Harness uses the same private tmux windows but a separate CLI and
    // session namespace. Existing Claude Code launches are completely unchanged.
    this.dsBinary = dsBinary;
    this.osascriptBinary = osascriptBinary; this.psBinary = psBinary; this.directInput = directInput;
    this.terminalTtys = new Set(); this.pidToTty = new Map(); this._directAt = 0;
    this.spawnImpl = spawnImpl; this.env = cleanChildEnv(env, { terminal: true });
    this._workspaceOverride = Array.isArray(workspaces) ? workspaces : null;
    this._discover = discover;
    this.workspaces = this._workspaceOverride || this._discover();
    this.launcherDir = path.join(path.dirname(socketPath), 'launchers');
    this.commandTimeoutMs = commandTimeoutMs; this.pasteSettleMs = pasteSettleMs;
    this.openTerminal = openTerminal; this.logger = logger;
    fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 });
    this.panes = new Map(); // sessionId -> { sid, name, paneId, pid, tty, command }
  }

  static nameFor(sid) { if (!SID_RE.test(String(sid))) throw new WindowHostError(400, 'bad_session_id'); return `cad-${sid}`; }

  _run(args, { input = null, timeoutMs = this.commandTimeoutMs } = {}) {
    return this._capture(this.tmuxBinary, ['-S', this.socketPath, ...args], { input, timeoutMs });
  }

  _capture(binary, args, { input = null, timeoutMs = this.commandTimeoutMs } = {}) {
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = this.spawnImpl(binary, args, {
          env: this.env, stdio: [input != null ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        });
      } catch (e) { reject(e); return; }
      let out = '', err = '', settled = false;
      const done = (fn, v) => { if (settled) return; settled = true; clearTimeout(timer); fn(v); };
      const timer = setTimeout(() => { try { child.kill?.('SIGKILL'); } catch {} done(reject, Object.assign(new Error('tmux_timeout'), { code: 'tmux_timeout' })); }, timeoutMs);
      timer.unref?.();
      child.stdout?.setEncoding?.('utf8'); child.stderr?.setEncoding?.('utf8');
      child.stdout?.on('data', c => { if (out.length < 512 * 1024) out += c; });
      child.stderr?.on('data', c => { if (err.length < 8192) err += c; });
      child.on('error', e => done(reject, e));
      child.on('close', (code, signal) => {
        if (code === 0) return done(resolve, out);
        const e = new Error('tmux_exit'); e.code = 'tmux_exit'; e.exitCode = code; e.signal = signal; e.stderr = err; done(reject, e);
      });
      if (input != null) {
        child.stdin?.on('error', () => { /* tmux may exit before reading stdin */ });
        try { child.stdin?.end(input, 'utf8'); } catch { /* reported through close */ }
      }
    });
  }

  /** Re-read the private tmux server's panes. A missing server simply means no managed windows. */
  async refresh() {
    let out;
    try { out = await this._run(['list-panes', '-a', '-F', '#{session_name}\t#{pane_id}\t#{pane_pid}\t#{pane_tty}\t#{pane_dead}']); }
    catch (e) {
      if (e.code === 'ENOENT') return this.panes; // tmux not installed / not available
      this.panes = new Map(); return this.panes;
    }
    const next = new Map();
    for (const line of String(out).split('\n')) {
      const [name, paneId, pidS, tty, dead] = line.split('\t');
      if (!name || !name.startsWith('cad-') || dead === '1' || name.endsWith('__launch')) continue;
      const sid = name.slice(4);
      if (!SID_RE.test(sid)) continue;
      next.set(sid, { sid, name, paneId, pid: Number(pidS), tty: tty || null });
    }
    this.panes = next; return next;
  }

  isManaged(sid) { return this.panes.has(sid); }
  paneFor(sid) { return this.panes.get(sid) || null; }

  /**
   * Map live foreground processes to tabs hosted by Apple's Terminal.app. Input is
   * addressed by the exact pty device, never by whichever window happens to be front.
   */
  async refreshDirect({ force = false } = {}) {
    if (!this.directInput) return;
    const now = Date.now();
    if (!force && now - this._directAt < 1000) return;
    this._directAt = now;
    try {
      const listScript = 'tell application "Terminal"\nset out to ""\nrepeat with w in windows\nrepeat with t in tabs of w\ntry\nset out to out & (tty of t as text) & linefeed\nend try\nend repeat\nend repeat\nreturn out\nend tell';
      const [tabsOut, psOut] = await Promise.all([
        this._capture(this.osascriptBinary, ['-'], { input: listScript, timeoutMs: 3500 }),
        this._capture(this.psBinary, ['ax', '-o', 'pid=,tty='], { timeoutMs: 3500 }),
      ]);
      const ttys = new Set(String(tabsOut).split('\n').map(s => s.trim()).filter(s => /^\/dev\/tty[a-z0-9]+$/i.test(s)));
      const pidToTty = new Map();
      for (const line of String(psOut).split('\n')) {
        const m = /^\s*(\d+)\s+(\S+)\s*$/.exec(line);
        if (!m) continue;
        const tty = m[2].startsWith('/') ? m[2] : `/dev/${m[2]}`;
        if (ttys.has(tty)) pidToTty.set(Number(m[1]), tty);
      }
      this.terminalTtys = ttys; this.pidToTty = pidToTty; this._directError = null;
    } catch (e) {
      this.terminalTtys = new Set(); this.pidToTty = new Map();
      this._directError = String(e?.code || e?.name || 'error');
      this.logger?.(`direct_refresh_failed ${this._directError}`);
    }
  }

  /** Forget Terminal.app tab discovery when no live unmanaged session needs it.
   *  Clearing the throttle also guarantees the next real candidate is looked up fresh. */
  clearDirect() { this.terminalTtys = new Set(); this.pidToTty = new Map(); this._directAt = 0; this._directError = null; }

  /** True only when a live process owns a pty shown in a Terminal.app tab we can address. */
  canDirect(sid, pid) { return !!(this.directInput && Number.isInteger(pid) && pid > 0 && this.pidToTty.has(pid)); }

  async ttyForPid(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return null;
    try {
      const out = await this._capture(this.psBinary, ['-p', String(pid), '-o', 'tty='], { timeoutMs: 2500 });
      const name = String(out).trim();
      return /^ttys?\d+$/i.test(name) ? `/dev/${name}` : null;
    } catch { return null; }
  }

  async terminalTabsFresh() {
    const script = 'tell application "Terminal"\nset out to ""\nrepeat with w in windows\nrepeat with t in tabs of w\ntry\nset out to out & (tty of t as text) & linefeed\nend try\nend repeat\nend repeat\nreturn out\nend tell';
    const out = await this._capture(this.osascriptBinary, ['-'], { input: script, timeoutMs: 3500 });
    return new Set(String(out).split('\n').map(s => s.trim()).filter(s => /^\/dev\/tty[a-z0-9]+$/i.test(s)));
  }

  /** Paste literal text into a specific existing Terminal.app pty and submit with Return. */
  async _sendDirect(sid, text, pid) {
    let tty = null, tabs = new Set();
    try { tty = await this.ttyForPid(pid); tabs = await this.terminalTabsFresh(); }
    catch (e) { this.logger?.(`direct_lookup_failed ${String(e?.code || e?.name || 'error')}`); throw new WindowHostError(502, 'window_write_failed'); }
    if (!tty || !tabs.has(tty)) throw new WindowHostError(409, 'unmanaged_window');
    fs.mkdirSync(this.launcherDir, { recursive: true, mode: 0o700 });
    const payloadFile = path.join(this.launcherDir, `direct-${crypto.randomUUID()}.txt`);
    try { fs.writeFileSync(payloadFile, `\x1b[200~${text}\x1b[201~`, { mode: 0o600 }); }
    catch { throw new WindowHostError(502, 'window_write_failed'); }
    const script = [
      'on run argv',
      'set target to item 1 of argv',
      'set payloadFile to item 2 of argv',
      'set payload to read (POSIX file payloadFile) as «class utf8»',
      'tell application "Terminal"',
      'repeat with w in windows',
      'repeat with t in tabs of w',
      'try',
      'if (tty of t as text) is target then',
      'do script payload in t',
      'return "sent"',
      'end if',
      'end try',
      'end repeat',
      'end repeat',
      'end tell',
      'return "missing"',
      'end run',
    ].join('\n');
    try {
      const out = await this._capture(this.osascriptBinary, ['-', tty, payloadFile], { input: script, timeoutMs: this.commandTimeoutMs });
      if (String(out).trim() !== 'sent') throw new WindowHostError(409, 'unmanaged_window');
    } catch (e) {
      this.logger?.(`direct_send_failed ${String(e?.code || e?.name || 'error')}`);
      if (e instanceof WindowHostError) throw e;
      throw new WindowHostError(502, 'window_write_failed');
    } finally { try { fs.unlinkSync(payloadFile); } catch { /* best effort */ } }
  }
  /** Re-read opt-in folder trust so a user who accepts it in Terminal need not restart the service. */
  refreshWorkspaces() {
    if (this._workspaceOverride) return this.workspaces;
    this.workspaces = this._discover();
    return this.workspaces;
  }
  workspaceList() { this.refreshWorkspaces(); return this.workspaces.map(w => ({ ...w })); }
  canOpen(cwd) { return !!this._allowed(cwd); }
  _allowed(cwd) {
    this.refreshWorkspaces();
    let real; try { real = fs.realpathSync(cwd); } catch { return null; }
    try { if (!fs.statSync(real).isDirectory()) return null; } catch { return null; }
    return this.workspaces.find(w => { try { return fs.realpathSync(w.path) === real; } catch { return false; } }) ? real : null;
  }

  _writeLauncher(sid) {
    fs.mkdirSync(this.launcherDir, { recursive: true, mode: 0o700 });
    const file = path.join(this.launcherDir, `${sid}.command`);
    const body = `#!/bin/sh\nexec ${shellQuote(this.tmuxBinary)} -S ${shellQuote(this.socketPath)} attach-session -t ${shellQuote(TerminalHost.nameFor(sid))}\n`;
    fs.writeFileSync(file, body, { mode: 0o700 }); fs.chmodSync(file, 0o700); return file;
  }

  /** Open a visible Terminal window attached to the same managed session (phone-created windows appear on the Mac). */
  async showWindow(sid) {
    TerminalHost.nameFor(sid);
    if (!this.openTerminal) return false;
    if (!this.panes.has(sid)) await this.refresh();
    if (!this.panes.has(sid)) return false;
    const file = this._writeLauncher(sid);
    return new Promise((resolve) => {
      let child;
      try { child = this.spawnImpl('/usr/bin/open', ['-a', 'Terminal', file], { env: cleanChildEnv(this.env), stdio: 'ignore' }); }
      catch { resolve(false); return; }
      const timer = setTimeout(() => resolve(false), 5000); timer.unref?.();
      child.on('error', () => { clearTimeout(timer); resolve(false); });
      child.on('close', code => { clearTimeout(timer); resolve(code === 0); });
    });
  }

  /** Whether the separately installed DeepSeek Harness terminal is available. */
  dsAvailable() { try { return !!this.dsBinary && fs.statSync(this.dsBinary).isFile(); } catch { return false; } }

  /** Launch a new interactive Claude Code or DeepSeek window, or resume a closed session. Returns its session id.
   *  Windows started from the console are unattended "full access" sessions, as explicitly chosen by the owner:
   *  Claude uses its official bypass mode; the DeepSeek terminal always starts its official runtime with
   *  danger-full-access + approval never. Neither alters any already-running process. */
  async openWindow({ cwd, resumeSid = null, show = true, kind = 'cc' } = {}) {
    if (kind !== 'cc' && kind !== 'ds') throw new WindowHostError(400, 'bad_kind');
    if (!this._allowed(cwd)) {
      let exists = false; try { exists = fs.statSync(cwd).isDirectory(); } catch {}
      throw new WindowHostError(exists ? 403 : 404, exists ? 'cwd_not_allowed' : 'cwd_missing');
    }
    const realCwd = this._allowed(cwd);
    if (kind === 'ds' && !this.dsAvailable()) throw new WindowHostError(503, 'window_unavailable');
    const sid = resumeSid || (kind === 'ds' ? `session-${crypto.randomUUID()}` : crypto.randomUUID());
    if (resumeSid && !SID_RE.test(resumeSid)) throw new WindowHostError(400, 'bad_session_id');
    await this.refresh();
    if (this.panes.has(sid)) throw new WindowHostError(409, 'window_exists');
    const name = TerminalHost.nameFor(sid);
    let exe = this.binary, cliArgs;
    if (kind === 'ds') { exe = this.dsBinary; cliArgs = resumeSid ? ['--resume', sid] : ['--id', sid]; }
    else cliArgs = ['--dangerously-skip-permissions', ...(resumeSid ? ['--resume', sid] : ['--session-id', sid])];
    try {
      await this._run(['-f', '/dev/null', 'new-session', '-d', '-s', name, '-x', '140', '-y', '42', '-c', realCwd, '--', exe, ...cliArgs]);
    } catch (e) {
      // A concurrent open of the same id is the only benign duplicate here.
      await this.refresh();
      if (this.panes.has(sid)) throw new WindowHostError(409, 'window_exists');
      if (/duplicate session/i.test(String(e.stderr || ''))) throw new WindowHostError(409, 'window_exists');
      this.logger?.(`window_spawn_failed ${String(e.code || 'error')}`);
      throw new WindowHostError(502, 'window_spawn_failed');
    }
    await this.refresh();
    if (!this.panes.has(sid)) throw new WindowHostError(502, 'window_spawn_failed');
    let shown = false;
    if (show) { try { shown = await this.showWindow(sid); } catch { shown = false; } }
    return kind === 'ds' ? { id: sid, cwd: realCwd, shown, kind } : { id: sid, cwd: realCwd, shown };
  }

  /** Read the currently visible interactive menu from a managed pane, if any. */
  async readPrompt(sid) {
    TerminalHost.nameFor(sid);
    let pane = this.paneFor(sid);
    if (!pane) { await this.refresh(); pane = this.paneFor(sid); }
    if (!pane) return null;
    let out;
    try { out = await this._run(['capture-pane', '-p', '-t', pane.paneId]); }
    catch { return null; }
    const prompt = parseAskPrompt(out);
    return prompt ? { ...prompt, source: 'managed', canAnswer: true } : null;
  }

  _sendKeys(pane, keys) {
    if (!pane || !Array.isArray(keys) || !keys.length) throw new WindowHostError(400, 'bad_keys');
    const allowed = new Set(['Up', 'Down', 'Space', 'Enter', 'Escape']);
    for (const k of keys) if (!allowed.has(k)) throw new WindowHostError(400, 'bad_keys');
    return this._run(['send-keys', '-t', pane.paneId, ...keys]);
  }

  /** Answer the visible AskUserQuestion menu with a bounded key sequence. The user's
   *  request is validated against a fresh screen capture so a stale tap cannot select
   *  the wrong option after the menu has changed. */
  async answerPrompt(sid, { action, index = null, fingerprint = null } = {}) {
    TerminalHost.nameFor(sid);
    if (!['select', 'toggle', 'submit', 'cancel'].includes(action)) throw new WindowHostError(400, 'bad_answer_action');
    const pane = this.paneFor(sid) || (await this.refresh(), this.paneFor(sid));
    if (!pane) throw new WindowHostError(409, 'unmanaged_window');
    const before = await this.readPrompt(sid);
    if (!before) throw new WindowHostError(409, 'prompt_gone');
    if (!fingerprint || fingerprint !== before.fingerprint) throw new WindowHostError(409, 'prompt_changed');
    let keys;
    try { keys = planAskKeys(before, { action, index }); }
    catch (e) { throw new WindowHostError(400, e.code || 'bad_answer_action'); }
    await this._sendKeys(pane, keys);
    // Give the TUI a moment to repaint, then report the screen that is actually visible now.
    await sleep(Math.max(180, this.pasteSettleMs || 140));
    return await this.readPrompt(sid);
  }

  /** Paste literal text into the existing window, then submit it with Enter. */
  async sendText(sid, text, pid = null) {
    const pane = this.paneFor(sid);
    if (!pane) return this._sendDirect(sid, text, pid);
    if (typeof text !== 'string' || !text) throw new WindowHostError(400, 'empty_message');
    const buf = `cad-${crypto.randomUUID()}`;
    try { await this._run(['load-buffer', '-b', buf, '-'], { input: text }); }
    catch { throw new WindowHostError(502, 'window_write_failed'); }
    try {
      await this._run(['paste-buffer', '-p', '-d', '-b', buf, '-t', pane.paneId]);
      if (this.pasteSettleMs) await sleep(this.pasteSettleMs);
      await this._run(['send-keys', '-t', pane.paneId, 'Enter']);
    } catch {
      try { await this._run(['delete-buffer', '-b', buf]); } catch {}
      throw new WindowHostError(502, 'window_write_failed');
    }
  }

  /** Send exactly one Escape key press to a console-managed tmux pane.
   *  Interactive Claude Code treats Esc as "interrupt the current turn"; the
   *  process, its transcript and its attached Terminal window stay alive. */
  async interruptManaged(sid) {
    TerminalHost.nameFor(sid);
    let pane = this.paneFor(sid);
    if (!pane) { await this.refresh(); pane = this.paneFor(sid); }
    if (!pane) throw new WindowHostError(409, 'unmanaged_window');
    try { await this._run(['send-keys', '-t', pane.paneId, 'Escape']); }
    catch (e) {
      this.logger?.(`window_interrupt_failed ${String(e?.code || e?.name || 'error')}`);
      throw new WindowHostError(502, 'window_write_failed');
    }
  }

  /** Send one raw Esc byte to an original Terminal.app tab, addressed by the exact tty of its process.
   *  Terminal's `do script` delivers the byte as keyboard input; no focus is stolen and no other tab is touched. */
  async interruptDirect(sid, pid) {
    TerminalHost.nameFor(sid);
    let tty = null, tabs = new Set();
    try { tty = await this.ttyForPid(pid); tabs = await this.terminalTabsFresh(); }
    catch (e) { this.logger?.(`direct_interrupt_lookup_failed ${String(e?.code || e?.name || 'error')}`); throw new WindowHostError(502, 'window_write_failed'); }
    if (!tty || !tabs.has(tty)) throw new WindowHostError(409, 'unmanaged_window');
    fs.mkdirSync(this.launcherDir, { recursive: true, mode: 0o700 });
    const payloadFile = path.join(this.launcherDir, `interrupt-${crypto.randomUUID()}.bin`);
    try { fs.writeFileSync(payloadFile, Buffer.from([0x1b]), { mode: 0o600 }); }
    catch { throw new WindowHostError(502, 'window_write_failed'); }
    const script = [
      'on run argv',
      'set target to item 1 of argv',
      'set payloadFile to item 2 of argv',
      'set payload to read (POSIX file payloadFile) as «class utf8»',
      'tell application "Terminal"',
      'repeat with w in windows',
      'repeat with t in tabs of w',
      'try',
      'if (tty of t as text) is target then',
      'do script payload in t',
      'return "sent"',
      'end if',
      'end try',
      'end repeat',
      'end repeat',
      'end tell',
      'return "missing"',
      'end run',
    ].join('\n');
    try {
      const out = await this._capture(this.osascriptBinary, ['-', tty, payloadFile], { input: script, timeoutMs: this.commandTimeoutMs });
      if (String(out).trim() !== 'sent') throw new WindowHostError(409, 'unmanaged_window');
    } catch (e) {
      this.logger?.(`direct_interrupt_failed ${String(e?.code || e?.name || 'error')}`);
      if (e instanceof WindowHostError) throw e;
      throw new WindowHostError(502, 'window_write_failed');
    } finally { try { fs.unlinkSync(payloadFile); } catch { /* best effort */ } }
  }

  /** Last-resort interrupt for DeepSeek terminal wrappers built before the control socket learned
   *  `interrupt`: signal the single headless child they spawned for the active turn. Never used for Claude. */
  async signalChild(pid, signal = 'SIGTERM') {
    if (!Number.isInteger(pid) || pid <= 0) return 0;
    let out;
    try { out = await this._capture(this.psBinary, ['-ax', '-o', 'pid=,ppid='], { timeoutMs: 3000 }); }
    catch { return 0; }
    let sent = 0;
    for (const line of String(out).split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
      if (!m || Number(m[2]) !== pid) continue;
      try { process.kill(Number(m[1]), signal); sent++; } catch { /* child already gone */ }
    }
    return sent;
  }

  async kill(sid) {
    try { await this._run(['kill-session', '-t', `=${TerminalHost.nameFor(sid)}`]); } catch { /* already gone */ }
    this.panes.delete(sid);
  }
}
