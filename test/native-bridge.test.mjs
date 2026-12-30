// DeskLink native adapter (P2) tests. Everything here runs against isolated
// temp directories, fake upstreams and fake window hosts. No real Claude Desk
// process, config, transcript, tmux socket or production state is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { MacOutbox } from '../src/runner.mjs';
import { WindowHostError } from '../src/window-host.mjs';
import { createDesk } from '../src/server.mjs';
import { hashPasscode, SessionTokens } from '../src/auth.mjs';
import { LocalVault } from '../src/local-store.mjs';
import { RemoteWindows } from '../src/remote.mjs';
import {
  createNativeBridge, createInProcessHttpInvoke, nativeConfigFromEnv, parseNativeKey, mapBackendFailure,
  NATIVE_PROTOCOL_VERSION, DEFAULT_MAX_FRAME_BYTES,
} from '../src/native-bridge.mjs';

const sha256hex = (s) => crypto.createHash('sha256').update(s).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(fn, ms = 3000, what = 'condition') {
  const start = Date.now();
  while (!(await fn())) { if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`); await sleep(8); }
}
function tempDir(t, prefix = 'cad-native-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  return dir;
}

// Minimal NDJSON client over a private Unix socket for tests only.
function connectNative(socketPath) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    socket.setEncoding('utf8');
    let buf = '';
    let connected = false;
    const messages = [];
    const waiters = new Set();
    let closed = false;
    let closeResolve;
    const closedPromise = new Promise((r) => { closeResolve = r; });
    const notify = () => {
      for (const w of [...waiters]) {
        const idx = messages.findIndex(w.pred);
        if (idx >= 0) { const [m] = messages.splice(idx, 1); waiters.delete(w); clearTimeout(w.timer); w.resolve(m); }
      }
    };
    socket.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        try { messages.push(JSON.parse(line)); } catch { messages.push({ __raw: line }); }
      }
      notify();
    });
    socket.on('close', () => {
      closed = true; closeResolve();
      for (const w of waiters) { clearTimeout(w.timer); w.reject(new Error(`socket closed while waiting for ${w.label}`)); }
      waiters.clear();
    });
    socket.on('error', (e) => {
      if (!connected) { connected = true; reject(e); }
    });
    socket.once('connect', () => {
      if (connected) return;
      connected = true;
      resolve({
        socket, messages,
        get closed() { return closed; },
        closed: closedPromise,
        sendRaw(text) { socket.write(text); },
        send(obj) { socket.write(`${JSON.stringify(obj)}\n`); },
        wait(pred, ms = 3000, label = 'message') {
          const idx = messages.findIndex(pred);
          if (idx >= 0) return Promise.resolve(messages.splice(idx, 1)[0]);
          if (closed) return Promise.reject(new Error(`socket already closed before ${label}`));
          return new Promise((res, rej) => {
            const w = { pred, label, resolve: res, reject: rej };
            w.timer = setTimeout(() => { waiters.delete(w); rej(new Error(`timeout waiting for ${label}; buffered=${JSON.stringify(messages).slice(0, 600)}`)); }, ms);
            w.timer.unref?.();
            waiters.add(w);
          });
        },
        response(id, ms = 3000) { return this.wait((m) => m.id === id, ms, `response ${id}`); },
        event(name, ms = 3000, extra = () => true) { return this.wait((m) => m.event === name && extra(m), ms, `event ${name}`); },
        async authenticate(capability, id = 'auth-1') { this.send({ v: 1, id, method: 'auth', params: { capability } }); return await this.response(id); },
        async request(id, method, params) { this.send({ v: 1, id, method, ...(params === undefined ? {} : { params }) }); return await this.response(id); },
        close() { socket.destroy(); },
      });
    });
  });
}

function okJson(obj, status = 200) {
  return { status, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(obj), 'utf8') };
}
function errJson(status, error) {
  return { status, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ error }), 'utf8') };
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// Start a standalone bridge with an isolated socket + capability file and a fake invoke.
async function unitBridge(t, { responder, auth = 'file', token = null, dir: givenDir, subdir = 'native', options = {} } = {}) {
  const dir = givenDir || tempDir(t);
  const sockDir = subdir ? path.join(dir, subdir) : dir;
  const socketPath = path.join(sockDir, 'desk.sock');
  const tokenFile = path.join(sockDir, 'desk.sock.token');
  const cap = token || crypto.randomBytes(32).toString('base64url');
  const calls = [];
  const invoke = async (method, url, body) => {
    const rec = { method, url, body }; calls.push(rec);
    if (!responder) return okJson({});
    const out = await responder(rec, calls);
    if (out instanceof Error) throw out;
    return out;
  };
  const cfg = auth === 'hash'
    ? { socketPath, tokenHash: sha256hex(cap), invoke, ...options }
    : { socketPath, tokenFile, invoke, ...options };
  if (auth !== 'hash') {
    // Tests own the socket directory and pre-provision the capability file (the adapter also creates one when absent).
    fs.mkdirSync(sockDir, { recursive: true, mode: 0o700 });
    if (subdir) fs.chmodSync(sockDir, 0o700);
    fs.writeFileSync(tokenFile, `${cap}\n`, { mode: 0o600 });
    fs.chmodSync(tokenFile, 0o600);
  }
  const bridge = createNativeBridge(cfg);
  await bridge.start();
  t.after(async () => { try { await bridge.close(); } catch {} });
  return { dir, sockDir, socketPath, tokenFile, token: cap, calls, bridge };
}

// ───────────────────────────── configuration & disabled default ─────────────────────────────

test('native: disabled by default, env opt-in resolves socket/token config, invalid config is rejected', () => {
  assert.equal(nativeConfigFromEnv({}), null);
  assert.equal(nativeConfigFromEnv({ DESKLINK_NATIVE_TOKEN_FILE: '/tmp/should-not-enable.token' }), null);
  assert.equal(nativeConfigFromEnv({ DESKLINK_NATIVE_SOCKET: '   ' }), null);
  const cfg = nativeConfigFromEnv({ DESKLINK_NATIVE_SOCKET: '/tmp/desklink-example/native.sock' });
  assert.deepEqual(cfg, { socketPath: '/tmp/desklink-example/native.sock', tokenFile: '/tmp/desklink-example/native.sock.token' });
  const explicit = nativeConfigFromEnv({ DESKLINK_NATIVE_SOCKET: '/tmp/a/b.sock', DESKLINK_NATIVE_TOKEN_FILE: '/tmp/private/cap.token' });
  assert.deepEqual(explicit, { socketPath: '/tmp/a/b.sock', tokenFile: '/tmp/private/cap.token' });
  const hash = sha256hex('some-high-entropy-token');
  const hashed = nativeConfigFromEnv({ DESKLINK_NATIVE_SOCKET: '/tmp/a/b.sock', DESKLINK_NATIVE_TOKEN_SHA256: hash.toUpperCase() });
  assert.deepEqual(hashed, { socketPath: '/tmp/a/b.sock', tokenHash: hash });
  assert.throws(() => nativeConfigFromEnv({ DESKLINK_NATIVE_SOCKET: '/tmp/a/b.sock', DESKLINK_NATIVE_TOKEN_SHA256: 'abc' }), (e) => e.code === 'invalid_token_hash');
  assert.throws(() => nativeConfigFromEnv({ DESKLINK_NATIVE_SOCKET: '/tmp/a/b.sock', DESKLINK_NATIVE_TOKEN_SHA256: hash, DESKLINK_NATIVE_TOKEN_FILE: '/tmp/x' }), (e) => e.code === 'ambiguous_token_configuration');
  assert.equal(DEFAULT_MAX_FRAME_BYTES, 16 * 1024 * 1024);
  assert.equal(NATIVE_PROTOCOL_VERSION, 1);
});

test('native: key parser accepts only mac:<sid>, win:cc|ds:<sid>, web:<sid> and rejects traversal/odd kinds', () => {
  assert.deepEqual(parseNativeKey('mac:abc-1._Z'), { key: 'mac:abc-1._Z', source: 'mac', kind: null, sid: 'abc-1._Z' });
  assert.deepEqual(parseNativeKey('win:cc:w1'), { key: 'win:cc:w1', source: 'win', kind: 'cc', sid: 'w1' });
  assert.deepEqual(parseNativeKey('win:ds:w2'), { key: 'win:ds:w2', source: 'win', kind: 'ds', sid: 'w2' });
  assert.deepEqual(parseNativeKey('web:web-1'), { key: 'web:web-1', source: 'web', kind: 'web', sid: 'web-1' });
  for (const bad of ['', 'mac:', 'mac:a/b', 'mac:a b', 'win:xx:1', 'win:web:web-1', 'win:cc:', 'mac:' + 'a'.repeat(129), 'android:x', null, 42, 'mac:a?b', 'mac:a%2Fb']) {
    assert.equal(parseNativeKey(bad), null, JSON.stringify(bad));
  }
});

// ───────────────────────────── auth, permissions, token modes ─────────────────────────────

test('native: socket/token files are private; missing, wrong and unauthenticated calls are rejected; valid capability authenticates', async (t) => {
  const logs = [];
  const { bridge, socketPath, tokenFile, token, dir, calls } = await unitBridge(t, {
    responder: (req) => okJson({ touched: req.url }, req.url.endsWith('/messages') ? 202 : 200), options: { logger: (e) => logs.push(e) },
  });
  try {
    const stDir = fs.statSync(path.join(dir, 'native'));
    assert.equal(stDir.mode & 0o777, 0o700);
    assert.equal(fs.statSync(socketPath).mode & 0o777, 0o600);
    assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);
    const stored = fs.readFileSync(tokenFile, 'utf8').trim();
    assert.match(stored, /^[A-Za-z0-9_-]{43}$/, '256-bit random base64url capability');
    assert.equal(stored, token);
    assert.ok(!JSON.stringify(logs).includes(token), 'capability never appears in logs');

    // Missing capability in the auth frame.
    let c = await connectNative(socketPath);
    let r = await c.authenticate('');
    assert.equal(r.ok, false); assert.equal(r.error.code, 'not_authorized'); assert.equal(r.error.message, 'capability_required'); assert.equal(r.error.retryable, false);
    await c.closed;

    // Wrong capability.
    c = await connectNative(socketPath);
    r = await c.authenticate('wrong-capability-value-that-is-long-enough');
    assert.equal(r.ok, false); assert.equal(r.error.code, 'not_authorized'); assert.equal(r.error.message, 'invalid_capability');
    await c.closed;
    assert.equal(calls.length, 0, 'rejected auth never reaches the backend');

    // No auth frame at all: any console method is unauthenticated.
    c = await connectNative(socketPath);
    c.send({ v: 1, id: 'x1', method: 'desk.overview', params: {} });
    r = await c.response('x1');
    assert.equal(r.ok, false); assert.equal(r.error.code, 'not_authorized'); assert.equal(r.error.message, 'authentication_required');
    await c.closed;
    c = await connectNative(socketPath);
    c.send({ v: 1, method: 'auth', params: {} });
    r = await c.wait((m) => m.id === null, 2000, 'missing-id auth error');
    assert.equal(r.ok, false); assert.equal(r.error.code, 'bad_request');
    await c.closed;

    // Valid capability: default scope is console only, and console works without any screen grant.
    c = await connectNative(socketPath);
    r = await c.authenticate(token);
    assert.equal(r.ok, true); assert.equal(r.v, 1); assert.equal(r.id, 'auth-1');
    assert.equal(r.result.authenticated, true); assert.equal(r.result.protocol, 1);
    assert.deepEqual(r.result.scopes, ['console']);
    assert.ok(!r.result.scopes.includes('screen.view') && !r.result.scopes.includes('screen.control'));
    for (const m of ['desk.overview', 'conversation.get', 'queue.get', 'prompt.get', 'media.get', 'message.send', 'queue.recall', 'queue.recallAll', 'turn.pause', 'queue.resume', 'prompt.answer', 'conversation.rename', 'window.create', 'window.close', 'events.subscribe', 'events.unsubscribe']) {
      assert.ok(r.result.methods.includes(m), m);
    }
    assert.ok(!r.result.methods.some((m) => m.startsWith('screen.')), 'no screen methods in this pass');
    // A second auth frame on the same stream is refused.
    r = await c.request('again', 'auth', { capability: token });
    assert.equal(r.ok, false); assert.equal(r.error.code, 'bad_request');
    // Console write is allowed with console-only grants.
    r = await c.request('w1', 'message.send', { key: 'mac:abc', message: 'hi' });
    assert.equal(r.ok, true); assert.deepEqual(r.result, { touched: '/api/conversation/mac/abc/messages' });
    assert.deepEqual(calls[0], { method: 'POST', url: '/api/conversation/mac/abc/messages', body: { message: 'hi' } });
    c.close();

    // Rotating the private token file takes effect for new connections.
    const rotated = crypto.randomBytes(32).toString('base64url');
    fs.writeFileSync(tokenFile, `${rotated}\n`, { mode: 0o600 });
    c = await connectNative(socketPath);
    r = await c.authenticate(token);
    assert.equal(r.ok, false); assert.equal(r.error.message, 'invalid_capability');
    await c.closed;
    c = await connectNative(socketPath);
    r = await c.authenticate(rotated);
    assert.equal(r.ok, true);
    c.close();
  } finally { await bridge.close(); }
  assert.equal(fs.existsSync(socketPath), false, 'closing removes the socket');
  assert.equal(fs.existsSync(tokenFile), true, 'token file survives for the next authorised start');
  assert.ok(!JSON.stringify(logs).includes(token) && !JSON.stringify(logs).includes('wrong-capability'), 'logger receives only stable metadata');
});

test('native: env-provided SHA-256 capability hash mode authenticates in constant-time comparison path', async (t) => {
  const cap = crypto.randomBytes(32).toString('base64url');
  const { socketPath, tokenFile, calls } = await unitBridge(t, { auth: 'hash', token: cap, responder: () => okJson({ fine: true }) });
  assert.equal(fs.existsSync(tokenFile), false, 'hash mode does not create a token file');
  let c = await connectNative(socketPath);
  let r = await c.authenticate('not-the-token-at-all-but-long-enough!!');
  assert.equal(r.ok, false); assert.equal(r.error.code, 'not_authorized');
  await c.closed;
  c = await connectNative(socketPath);
  r = await c.authenticate(cap);
  assert.equal(r.ok, true); assert.deepEqual(r.result.scopes, ['console']);
  r = await c.request('r1', 'desk.overview', {});
  assert.equal(r.ok, true); assert.deepEqual(r.result, { fine: true });
  assert.equal(calls.length, 1);
  c.close();
});

test('native: restricted grants cannot call console methods; screen.control is never required for console writes', async (t) => {
  const onlyScreen = await unitBridge(t, { responder: () => okJson({ ok: true }), options: { scopes: ['screen.view'] }, subdir: 'only-screen' });
  let c = await connectNative(onlyScreen.socketPath);
  let r = await c.authenticate(onlyScreen.token);
  assert.deepEqual(r.result.scopes, ['screen.view']);
  for (const [method, params] of [['desk.overview', {}], ['message.send', { key: 'mac:abc', message: 'hi' }], ['turn.pause', { key: 'mac:abc' }]]) {
    r = await c.request(`deny-${method}`, method, params);
    assert.equal(r.ok, false); assert.equal(r.error.code, 'forbidden'); assert.equal(r.error.message, 'insufficient_scope');
  }
  assert.equal(onlyScreen.calls.length, 0);
  c.close();

  const consoleOnly = await unitBridge(t, { responder: (req) => okJson({ path: req.url }, req.url.endsWith('/messages') ? 202 : 200), options: { scopes: ['console'] }, subdir: 'console-only' });
  c = await connectNative(consoleOnly.socketPath);
  r = await c.authenticate(consoleOnly.token);
  assert.deepEqual(r.result.scopes, ['console']);
  for (const [method, params] of [['message.send', { key: 'mac:abc', message: 'hi' }], ['turn.pause', { key: 'mac:abc' }], ['queue.recall', { key: 'mac:abc' }], ['window.close', { key: 'mac:abc' }]]) {
    r = await c.request(`ok-${method}`, method, params);
    assert.equal(r.ok, true, `${method}: ${JSON.stringify(r)}`);
  }
  r = await c.request('screen', 'screen.control', {});
  assert.equal(r.ok, false); assert.equal(r.error.code, 'unsupported');
  c.close();
});

test('native: startup refuses shared/unsafe directories and unsafe token files', async (t) => {
  // A pre-existing group/world-accessible socket directory.
  const dir1 = tempDir(t);
  const shared = path.join(dir1, 'shared'); fs.mkdirSync(shared, { mode: 0o755 }); fs.chmodSync(shared, 0o755);
  const b1 = createNativeBridge({ socketPath: path.join(shared, 'desk.sock'), tokenFile: path.join(shared, 'desk.sock.token'), invoke: async () => okJson({}) });
  await assert.rejects(() => b1.start(), (e) => e.code === 'insecure_directory');
  assert.equal(fs.existsSync(path.join(shared, 'desk.sock')), false);

  // A token file readable by group/others.
  const dir2 = tempDir(t); const priv = path.join(dir2, 'priv'); fs.mkdirSync(priv, { mode: 0o700 }); fs.chmodSync(priv, 0o700);
  const looseToken = path.join(priv, 'cap.token'); fs.writeFileSync(looseToken, `${crypto.randomBytes(32).toString('base64url')}\n`); fs.chmodSync(looseToken, 0o644);
  const b2 = createNativeBridge({ socketPath: path.join(priv, 'desk.sock'), tokenFile: looseToken, invoke: async () => okJson({}) });
  await assert.rejects(() => b2.start(), (e) => e.code === 'insecure_token_file');

  // A symlink planted at the socket path is never replaced.
  const dir3 = tempDir(t); const priv3 = path.join(dir3, 'priv'); fs.mkdirSync(priv3, { mode: 0o700 }); fs.chmodSync(priv3, 0o700);
  const target = path.join(dir3, 'ordinary-file'); fs.writeFileSync(target, 'keep');
  fs.symlinkSync(target, path.join(priv3, 'desk.sock'));
  const b3 = createNativeBridge({ socketPath: path.join(priv3, 'desk.sock'), tokenFile: path.join(priv3, 'cap.token'), invoke: async () => okJson({}) });
  await assert.rejects(() => b3.start(), (e) => e.code === 'socket_path_not_a_socket');
  assert.equal(fs.readFileSync(target, 'utf8'), 'keep');
});

// ───────────────────────────── framing, envelope, ids, sizes ─────────────────────────────

test('native: malformed/oversized frames and envelope errors map to stable error objects; id matching and chunked NDJSON work', async (t) => {
  const responders = [];
  const { socketPath, token, calls } = await unitBridge(t, {
    options: { maxFrameBytes: 512 },
    responder: async (req) => {
      if (responders.length) { const fn = responders.shift(); return await fn(req); }
      return okJson({ echo: req.url, body: req.body });
    },
  });
  const c = await connectNative(socketPath);
  let r = await c.authenticate(token); assert.equal(r.ok, true);

  // Malformed JSON: id null, bad_request, stream stays usable.
  c.sendRaw('{not json\n');
  r = await c.wait((m) => m.ok === false && m.error.message === 'malformed_json');
  assert.equal(r.id, null); assert.equal(r.error.code, 'bad_request'); assert.equal(r.error.retryable, false); assert.equal(r.v, 1);
  // Non-object JSON frame.
  c.sendRaw('[1,2,3]\n');
  r = await c.wait((m) => m.ok === false && m.error.message === 'invalid_frame');
  assert.equal(r.id, null); assert.equal(r.error.code, 'bad_request');
  // Unsupported version.
  c.sendRaw('{"v":2,"id":"ver","method":"desk.overview"}\n');
  r = await c.response('ver'); assert.equal(r.ok, false); assert.equal(r.error.code, 'unsupported'); assert.equal(r.error.message, 'unsupported_version'); assert.equal(r.id, 'ver');
  // Missing id / overlong id.
  c.sendRaw('{"v":1,"method":"desk.overview"}\n');
  r = await c.wait((m) => m.ok === false && m.error.message === 'invalid_id'); assert.equal(r.id, null); assert.equal(r.error.code, 'bad_request');
  c.sendRaw(`${JSON.stringify({ v: 1, id: 'x'.repeat(65), method: 'desk.overview' })}\n`);
  r = await c.wait((m) => m.ok === false && m.error.message === 'invalid_id'); assert.equal(r.id, null);
  // Invalid method field, unknown method, bad params shape: all keep the caller's id when valid.
  c.sendRaw('{"v":1,"id":"m1","method":7}\n');
  r = await c.response('m1'); assert.equal(r.error.code, 'bad_request'); assert.equal(r.error.message, 'invalid_method');
  r = await c.request('m2', 'screen.control', { x: 1 });
  assert.equal(r.ok, false); assert.equal(r.error.code, 'unsupported'); assert.equal(r.error.message, 'unknown_method');
  assert.deepEqual(Object.keys(r.error).sort(), ['code', 'message', 'retryable']);
  r = await c.request('m3', 'desk.overview', [1, 2]);
  assert.equal(r.ok, false); assert.equal(r.error.code, 'invalid_params'); assert.equal(r.error.message, 'params_must_be_object');
  assert.equal(calls.length, 0, 'no invalid/unknown frame reached the backend');

  // Split across TCP-ish chunks and two frames in one write.
  c.sendRaw('{"v":1,"id":"chunk-1","method":"desk.overview"');
  await sleep(15);
  c.sendRaw('}\r\n{"v":1,"id":"chunk-2","method":"desk.overview","params":{}}\n');
  r = await c.response('chunk-1'); assert.equal(r.ok, true);
  r = await c.response('chunk-2'); assert.equal(r.ok, true);
  assert.equal(calls.length, 2);

  // Duplicate pending id is refused; the original request still completes with its own result.
  const slow = deferred();
  responders.push(async () => { await slow.promise; return okJson({ which: 'first' }); });
  c.sendRaw('{"v":1,"id":"dup","method":"desk.overview"}\n{"v":1,"id":"dup","method":"desk.overview"}\n');
  r = await c.wait((m) => m.id === 'dup' && m.ok === false, 2000, 'duplicate error');
  assert.equal(r.error.code, 'bad_request'); assert.equal(r.error.message, 'duplicate_request_id');
  slow.resolve();
  r = await c.wait((m) => m.id === 'dup' && m.ok === true, 2000, 'original completion');
  assert.deepEqual(r.result, { which: 'first' });

  // Out-of-order completion still matches by id.
  const slow2 = deferred();
  responders.push(async () => { await slow2.promise; return okJson({ which: 'A' }); });
  responders.push(async () => okJson({ which: 'B' }));
  c.sendRaw('{"v":1,"id":"A","method":"desk.overview"}\n{"v":1,"id":"B","method":"desk.overview"}\n');
  const firstBack = await c.wait((m) => m.id === 'A' || m.id === 'B', 2000, 'first of out-of-order');
  assert.equal(firstBack.id, 'B'); assert.deepEqual(firstBack.result, { which: 'B' });
  slow2.resolve();
  r = await c.wait((m) => m.id === 'A', 2000, 'slow response');
  assert.deepEqual(r.result, { which: 'A' });

  // Oversized frame (with newline) is rejected with too_large and closed without reaching the backend.
  const before = calls.length;
  c.sendRaw(`${JSON.stringify({ v: 1, id: 'big', method: 'desk.overview', params: { pad: 'x'.repeat(600) } })}\n`);
  r = await c.wait((m) => m.ok === false && m.error.code === 'too_large', 2000, 'too_large');
  assert.equal(r.id, null); assert.equal(r.error.message, 'frame_too_large'); assert.equal(r.error.retryable, false);
  await c.closed;
  assert.equal(calls.length, before);

  // Oversized frame that never sends a newline is also cut off as soon as the byte budget is crossed.
  const c2 = await connectNative(socketPath);
  r = await c2.authenticate(token); assert.equal(r.ok, true);
  c2.sendRaw('x'.repeat(600));
  r = await c2.wait((m) => m.ok === false && m.error.code === 'too_large', 2000, 'streamed too_large');
  assert.equal(r.error.message, 'frame_too_large');
  await c2.closed;
  assert.equal(calls.length, before);
});

test('native: backend HTTP failures map to the native error enum and preserve backend.error verbatim', async (t) => {
  const cases = [
    // status, backend error, native code, retryable
    [400, 'bad_answer_action', 'invalid_params', false],
    [415, 'json_required', 'invalid_params', false],
    [401, 'unauthorized', 'not_authorized', false],
    [403, 'read_only_session', 'forbidden', false],
    [403, 'unmanaged_window', 'forbidden', false],
    [403, 'cwd_not_allowed', 'forbidden', false],
    [404, 'not_found', 'not_found', false],
    [409, 'window_busy', 'conflict', false],
    [409, 'prompt_changed', 'conflict', false],
    [413, 'message_too_long', 'too_large', false],
    [429, 'queue_full', 'rate_limited', true],
    [405, 'method_not_allowed', 'unsupported', false],
    [501, 'interrupt_unsupported', 'unsupported', false],
    [502, 'remote_auth_expired', 'backend_unavailable', true],
    [503, 'service_stopping', 'backend_unavailable', true],
    [504, 'remote_timeout', 'backend_timeout', true],
    [500, 'internal_error', 'backend_error', false],
    [418, 'weird_teapot', 'backend_error', false],
  ];
  let next = null;
  const { socketPath, token } = await unitBridge(t, { responder: () => next });
  const c = await connectNative(socketPath);
  let r = await c.authenticate(token); assert.equal(r.ok, true);
  let i = 0;
  for (const [status, backendError, code, retryable] of cases) {
    next = errJson(status, backendError);
    r = await c.request(`e${++i}`, 'message.send', { key: 'mac:abc', message: 'x' });
    assert.equal(r.ok, false, `${status} ${backendError}`);
    assert.deepEqual(r.error, { code, message: backendError, backend: { httpStatus: status, error: backendError }, retryable }, `${status} ${backendError}`);
    assert.notEqual(code, 'control_disabled', 'console failures never pretend to be screen-control denials');
  }
  // A 403 with unmanaged_window/read_only_session stays "forbidden" with the exact backend machine code.
  next = errJson(403, 'read_only_session');
  r = await c.request('ro', 'turn.pause', { key: 'mac:abc' });
  assert.equal(r.error.code, 'forbidden'); assert.equal(r.error.backend.error, 'read_only_session');

  // Non-JSON error/response bodies and unexpected success statuses are backend_error.
  next = { status: 500, headers: { 'content-type': 'text/html' }, body: Buffer.from('<html>oops</html>') };
  r = await c.request('nonjson', 'desk.overview', {});
  assert.equal(r.error.code, 'backend_error'); assert.equal(r.error.message, 'invalid_response'); assert.deepEqual(r.error.backend, { httpStatus: 500, error: 'invalid_response' });
  next = { status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from('not-json') };
  r = await c.request('bad200', 'desk.overview', {});
  assert.equal(r.error.code, 'backend_error'); assert.equal(r.error.message, 'invalid_response'); assert.equal(r.error.backend.httpStatus, 200);
  next = okJson({ ok: true }, 200);
  r = await c.request('status', 'message.send', { key: 'mac:abc', message: 'x' });
  assert.equal(r.error.code, 'backend_error'); assert.equal(r.error.message, 'unexpected_status'); assert.deepEqual(r.error.backend, { httpStatus: 200, error: 'unexpected_status' });

  // Transport failures inside invoke become retryable backend errors without leaking raw messages.
  next = Object.assign(new Error('socket hang up'), { code: 'ETIMEDOUT' });
  r = await c.request('timeout', 'desk.overview', {});
  assert.deepEqual(r.error, { code: 'backend_timeout', message: 'backend_timeout', retryable: true });
  next = new Error('secret internal detail');
  r = await c.request('down', 'desk.overview', {});
  assert.deepEqual(r.error, { code: 'backend_unavailable', message: 'backend_unavailable', retryable: true });
  assert.ok(!JSON.stringify(r).includes('secret internal detail'));

  // Pure mapping helper spot checks.
  assert.equal(mapBackendFailure(403, Buffer.from('{"error":"unmanaged_window"}')).code, 'forbidden');
  assert.equal(mapBackendFailure(503, Buffer.from('{"error":"send_unavailable"}')).code, 'backend_unavailable');
  c.close();
});

test('native: an absent token file is created once with 0600 and reused across restarts', async (t) => {
  const dir = tempDir(t);
  const priv = path.join(dir, 'priv'); fs.mkdirSync(priv, { mode: 0o700 }); fs.chmodSync(priv, 0o700);
  const socketPath = path.join(priv, 'desk.sock');
  const tokenFile = path.join(priv, 'cap.token');
  const opts = { socketPath, tokenFile, invoke: async () => okJson({}) };
  const first = createNativeBridge(opts);
  await first.start();
  assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);
  const token = fs.readFileSync(tokenFile, 'utf8').trim();
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  let c = await connectNative(socketPath);
  let r = await c.authenticate(token); assert.equal(r.ok, true); c.close();
  await first.close();

  const second = createNativeBridge(opts);
  await second.start();
  assert.equal(fs.readFileSync(tokenFile, 'utf8').trim(), token, 'existing per-install token is reused, not regenerated');
  c = await connectNative(socketPath);
  r = await c.authenticate(token); assert.equal(r.ok, true); c.close();
  await second.close();
});

// ───────────────────────────── polling-derived events (unit, fast intervals) ─────────────────────────────

function eventState() {
  return {
    overviewPolls: 0, detailPolls: 0, counter: 0,
    convs: new Map(), missing: new Set(), fail: new Map(), calls: [],
  };
}

function eventResponder(state) {
  return async ({ method, url }) => {
    state.calls.push({ method, url });
    if (url === '/api/overview') {
      state.overviewPolls++;
      const tick = ++state.counter;
      return okJson({
        generatedAt: Date.now() + tick,
        devices: [{ id: 'mac', name: 'Mac', host: 'fixture', os: 'macOS', kinds: ['cc', 'ds'], total: state.convs.size, live: 0, busy: 0, waiting: 0, online: true,
          sync: { state: 'live', lastSuccess: Date.now() + tick, latencyMs: tick, error: null } }],
        conversations: [...state.convs.entries()].map(([id, c]) => ({ key: `mac:${id}`, id, source: 'mac', kind: 'cc', device: 'mac', title: c.title || id, titleCustom: !!c.titleCustom, automated: false, updatedAt: 1, live: true, status: 'idle' })),
        launch: { mac: { available: true, workspaces: [{ path: '/tmp', name: 'tmp' }] }, win: { available: false, kinds: [], workspaces: [], reason: 'remote_unavailable' } },
      });
    }
    const m = /^\/api\/conversation\/mac\/([^/?]+)(?:\?(.*))?$/.exec(url);
    if (m) {
      const sid = m[1];
      state.detailPolls++;
      if (state.missing.has(sid)) return errJson(404, 'not_found');
      if (state.fail.has(sid)) { const f = state.fail.get(sid); return errJson(f.status, f.error); }
      const conv = state.convs.get(sid);
      if (!conv) return errJson(404, 'not_found');
      const q = new URLSearchParams(m[2] || '');
      const v = q.get('v');
      if (v && v === conv.version) return okJson({ unchanged: true, version: conv.version, outbox: conv.outbox ?? null, queue: conv.queue ?? [] });
      return okJson({
        key: `mac:${sid}`, id: sid, source: 'mac', kind: 'cc', device: 'mac', title: conv.title || sid, cwd: '/tmp', model: null, automated: false,
        updatedAt: 1, createdAt: 1, live: true, status: conv.status || 'idle', waitingFor: null, pid: 1, stats: null, version: conv.version,
        stale: false, error: null, messages: conv.messages || [], mediaBase: '/api/media/', outbox: conv.outbox ?? null, queue: conv.queue ?? [],
        write: { enabled: true, maxChars: 32000, mode: 'window', managed: true },
        control: { interrupt: { available: true, reason: null } }, titleCustom: !!conv.titleCustom,
      });
    }
    return errJson(404, 'not_found');
  };
}

test('native events: baseline, seq, queue-only/detail changes, removal vs temporary errors, backoff, unsubscribe', async (t) => {
  const state = eventState();
  state.convs.set('s1', { version: 'v1', messages: [{ role: 'user', content: 'one' }], outbox: null, queue: [] });
  const { socketPath, token, bridge } = await unitBridge(t, {
    responder: eventResponder(state),
    options: { minIntervalMs: 20, defaultIntervalMs: 20, maxIntervalMs: 100, maxBackoffMs: 80 },
  });
  const c = await connectNative(socketPath);
  let r = await c.authenticate(token); assert.equal(r.ok, true);

  // Validation is native and happens before any subscription exists.
  r = await c.request('bad1', 'events.subscribe', { keys: ['mac:bad/key'] });
  assert.equal(r.ok, false); assert.equal(r.error.code, 'invalid_params'); assert.equal(r.error.message, 'invalid_key');
  r = await c.request('bad2', 'events.subscribe', { keys: 'mac:s1' });
  assert.equal(r.ok, false); assert.equal(r.error.message, 'invalid_keys');
  r = await c.request('bad3', 'events.subscribe', { includeOverview: 'yes' });
  assert.equal(r.ok, false); assert.equal(r.error.message, 'invalid_include_overview');
  r = await c.request('bad4', 'events.subscribe', { intervalMs: 'soon' });
  assert.equal(r.ok, false); assert.equal(r.error.message, 'invalid_interval');
  assert.equal(bridge.subscriptionCount, 0);

  const sub = await c.request('sub1', 'events.subscribe', { keys: ['mac:s1'], includeOverview: true, intervalMs: 5 });
  assert.equal(sub.ok, true);
  assert.match(sub.result.subscriptionId, /^sub_[A-Za-z0-9_-]+$/);
  assert.equal(sub.result.intervalMs, 20, 'requested interval below foreground floor is clamped');
  assert.deepEqual(sub.result.keys, ['mac:s1']);
  const subscriptionId = sub.result.subscriptionId;

  const seqs = [];
  const e1 = await c.event('desk.overview.changed'); seqs.push(e1.seq);
  assert.equal(e1.v, 1); assert.equal(e1.id, undefined); assert.equal(e1.seq, 1); assert.equal(e1.data.overview.devices[0].id, 'mac');
  const e2 = await c.event('conversation.changed'); seqs.push(e2.seq);
  assert.equal(e2.id, undefined); assert.equal(e2.seq, 2); assert.equal(e2.data.key, 'mac:s1'); assert.equal(e2.data.detail.version, 'v1');
  assert.deepEqual(e2.data.detail.messages, [{ role: 'user', content: 'one' }]);
  const e3 = await c.event('conversation.queue.changed'); seqs.push(e3.seq);
  assert.equal(e3.seq, 3); assert.equal(e3.data.key, 'mac:s1'); assert.equal(e3.data.version, 'v1'); assert.equal(e3.data.outbox, null); assert.deepEqual(e3.data.queue, []);
  assert.deepEqual(seqs, [1, 2, 3], 'events share one per-stream monotonic sequence');

  // Volatile overview timestamps (generatedAt/lastSuccess/latencyMs) do not create events, and conditional polling uses the opaque version.
  const ovBefore = state.overviewPolls;
  await waitUntil(() => state.overviewPolls >= ovBefore + 2, 2000, 'more polls');
  await sleep(25);
  assert.equal(c.messages.filter((m) => m.event).length, 0, 'no events when nothing meaningful changed');
  assert.ok(state.calls.some((x) => x.url === '/api/conversation/mac/s1?v=v1'), 'conditional conversation.get uses the opaque version');

  // Queue-only change: same transcript version, changed held/queue snapshot.
  const conv = state.convs.get('s1');
  conv.queue = [{ id: 'j1', state: 'queued', text: 'hello queue', createdAt: 11, held: false, canRecall: true }];
  conv.outbox = { id: 'j1', state: 'queued', createdAt: 11, startedAt: null, pending: 1, error: null };
  const e4 = await c.event('conversation.queue.changed'); seqs.push(e4.seq);
  assert.equal(e4.seq, 4); assert.equal(e4.data.version, 'v1'); assert.equal(e4.data.outbox.state, 'queued'); assert.deepEqual(e4.data.queue, conv.queue);
  await waitUntil(() => state.detailPolls > ovBefore + 3, 1000, 'subsequent poll');
  assert.equal(c.messages.filter((m) => m.event === 'conversation.changed').length, 0, 'queue change did not fabricate a transcript change');

  // Transcript version changes: full detail event with complete messages; unchanged queue does not re-emit.
  conv.version = 'v2'; conv.messages = [{ role: 'user', content: 'one' }, { role: 'assistant', content: 'two' }];
  const e5 = await c.event('conversation.changed'); seqs.push(e5.seq);
  assert.equal(e5.seq, 5); assert.equal(e5.data.detail.version, 'v2'); assert.deepEqual(e5.data.detail.messages.map((m) => m.content), ['one', 'two']);
  await sleep(55);
  assert.equal(c.messages.filter((m) => m.event === 'conversation.queue.changed').length, 0, 'queue event only fires when outbox/queue changed');
  assert.equal(c.messages.filter((m) => m.event === 'conversation.changed').length, 0);

  // 404 after a seen key → conversation.removed once.
  state.missing.add('s1');
  const e6 = await c.event('conversation.removed'); seqs.push(e6.seq);
  assert.equal(e6.seq, 6); assert.deepEqual(e6.data, { key: 'mac:s1' });
  await sleep(70);
  assert.equal(c.messages.filter((m) => m.event === 'conversation.removed').length, 0, 'removal is emitted once');

  // Reappearance starts a fresh baseline (detail + queue snapshot).
  state.missing.delete('s1');
  conv.version = 'v3'; conv.queue = [{ id: 'j2', state: 'running', text: 'running now', createdAt: 12, held: false, canRecall: false }];
  conv.outbox = { id: 'j2', state: 'running', createdAt: 12, startedAt: 13, pending: 0, error: null };
  const e7 = await c.event('conversation.changed'); seqs.push(e7.seq);
  assert.equal(e7.seq, 7); assert.equal(e7.data.detail.version, 'v3');
  const e8 = await c.event('conversation.queue.changed'); seqs.push(e8.seq);
  assert.equal(e8.seq, 8); assert.deepEqual(e8.data.queue, conv.queue);

  // 502 is a temporary error, not a deletion: subscription.error + backoff retry, no conversation.removed.
  state.fail.set('s1', { status: 502, error: 'remote_unavailable' });
  const e9 = await c.event('subscription.error'); seqs.push(e9.seq);
  assert.equal(e9.seq, 9);
  assert.deepEqual(e9.data, { subscriptionId, error: { code: 'backend_unavailable', message: 'remote_unavailable', retryable: true } });
  const pollsAtError = state.detailPolls;
  await sleep(135);
  assert.equal(c.messages.filter((m) => m.event === 'conversation.removed').length, 0, 'temporary failure is never a removal');
  assert.equal(c.messages.filter((m) => m.event === 'subscription.error').length, 0, 'same failure is not spammed while backing off');
  const errorPolls = state.detailPolls - pollsAtError;
  assert.ok(errorPolls >= 1 && errorPolls <= 4, `backoff slowed retries (polled ${errorPolls} times in 135ms at 20ms base)`);

  // Recovery resets error state; the next real queue change is emitted with the next seq.
  state.fail.delete('s1');
  await waitUntil(() => state.detailPolls > pollsAtError + 1, 2000, 'recovery poll');
  await sleep(35);
  conv.queue.push({ id: 'j3', state: 'queued', text: 'after recovery', createdAt: 14, held: false, canRecall: true });
  conv.outbox = { id: 'j2', state: 'running', createdAt: 12, startedAt: 13, pending: 1, error: null };
  const e10 = await c.event('conversation.queue.changed'); seqs.push(e10.seq);
  assert.equal(e10.seq, 10); assert.deepEqual(e10.data.queue.map((q) => q.text), ['running now', 'after recovery']);
  assert.equal(c.messages.filter((m) => m.event === 'subscription.error').length, 0);

  // Unsubscribe stops polling and events.
  r = await c.request('unsub', 'events.unsubscribe', { subscriptionId });
  assert.equal(r.ok, true); assert.deepEqual(r.result, { ok: true });
  assert.equal(bridge.subscriptionCount, 0);
  await sleep(30); // allow any already-started tick to finish
  const pollsAfterUnsub = state.detailPolls, ovAfterUnsub = state.overviewPolls;
  conv.queue = [{ id: 'j4', state: 'queued', text: 'must not be seen', createdAt: 15, held: false, canRecall: true }];
  conv.version = 'v4';
  await sleep(90);
  assert.equal(state.detailPolls, pollsAfterUnsub, 'detail polling stopped');
  assert.equal(state.overviewPolls, ovAfterUnsub, 'overview polling stopped');
  assert.equal(c.messages.filter((m) => m.event).length, 0, 'no events after unsubscribe');
  r = await c.request('unsub2', 'events.unsubscribe', { subscriptionId });
  assert.equal(r.ok, false); assert.equal(r.error.code, 'not_found'); assert.equal(r.error.message, 'unknown_subscription');
  assert.deepEqual(seqs, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  c.close();
});

test('native events: multiple subscriptions on one instance coalesce into one overview and one conversation poll per tick', async (t) => {
  const state = eventState();
  state.convs.set('s1', { version: 'v1', messages: [], outbox: null, queue: [] });
  const { socketPath, token, bridge } = await unitBridge(t, {
    responder: eventResponder(state),
    options: { minIntervalMs: 30, defaultIntervalMs: 30, maxIntervalMs: 100, maxBackoffMs: 50 },
  });
  const c = await connectNative(socketPath);
  let r = await c.authenticate(token); assert.equal(r.ok, true);
  // Pipeline both subscribes in one write so both become due in the same tick.
  c.sendRaw([
    { v: 1, id: 'subA', method: 'events.subscribe', params: { keys: ['mac:s1'], includeOverview: true, intervalMs: 30 } },
    { v: 1, id: 'subB', method: 'events.subscribe', params: { keys: ['mac:s1', 'mac:s1'], includeOverview: true, intervalMs: 30 } },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  const a = await c.response('subA'); const b = await c.response('subB');
  assert.equal(a.ok, true); assert.equal(b.ok, true);
  assert.notEqual(a.result.subscriptionId, b.result.subscriptionId);
  assert.deepEqual(b.result.keys, ['mac:s1'], 'duplicate keys are coalesced');
  await waitUntil(() => c.messages.filter((m) => m.event).length >= 6, 2000, 'both baselines');
  const baseEvents = c.messages.filter((m) => m.event);
  assert.equal(baseEvents.filter((m) => m.event === 'desk.overview.changed').length, 2);
  assert.equal(baseEvents.filter((m) => m.event === 'conversation.changed').length, 2);
  assert.equal(baseEvents.filter((m) => m.event === 'conversation.queue.changed').length, 2);
  assert.deepEqual(baseEvents.map((m) => m.seq), [1, 2, 3, 4, 5, 6], 'all subscriptions on the stream share one seq counter');
  // Both subscriptions were served from one shared overview poll and one shared detail poll.
  assert.equal(state.overviewPolls, 1, 'one overview poll for both subscriptions');
  assert.equal(state.detailPolls, 1, 'one conversation poll for both subscriptions');
  // The next tick still coalesces.
  await waitUntil(() => state.overviewPolls >= 2 && state.detailPolls >= 2, 1500, 'second coalesced tick');
  assert.equal(state.overviewPolls, 2); assert.equal(state.detailPolls, 2);

  // A meaningful overview change (title) reaches every subscriber; the unchanged transcript is not re-sent.
  c.messages.length = 0;
  state.convs.get('s1').title = 'Renamed in overview';
  await waitUntil(() => c.messages.filter((m) => m.event === 'desk.overview.changed').length >= 2, 1500, 'overview change fan-out');
  const ovEvents = c.messages.filter((m) => m.event === 'desk.overview.changed');
  assert.deepEqual(ovEvents.map((m) => m.seq), [7, 8]);
  assert.equal(ovEvents[0].data.overview.conversations[0].title, 'Renamed in overview');
  assert.equal(c.messages.filter((m) => m.event === 'conversation.changed').length, 0);

  r = await c.request('unsubA', 'events.unsubscribe', { subscriptionId: a.result.subscriptionId });
  assert.equal(r.ok, true); assert.equal(bridge.subscriptionCount, 1);
  await waitUntil(() => state.overviewPolls >= 3 && state.detailPolls >= 3, 1500, 'remaining subscription continues');
  r = await c.request('unsubB', 'events.unsubscribe', { subscriptionId: b.result.subscriptionId });
  assert.equal(r.ok, true); assert.equal(bridge.subscriptionCount, 0);
  await sleep(30);
  const po = state.overviewPolls, pd = state.detailPolls;
  await sleep(100);
  assert.equal(state.overviewPolls, po); assert.equal(state.detailPolls, pd);
  c.close();
});

// ───────────────────────────── end-to-end with real createDesk, fake vault upstream/host ─────────────────────────────

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const PASS = 'fixture-pass-native-9f3Kx!';
const REMOTE_SECRET = 'REMOTE_SECRET_NATIVE_TEST_71c2';
const SID = '11111111-2222-4333-8444-555555555555';
const AUTO_SID = '22222222-3333-4444-8555-666666666666';
const BIG = '起点' + '0123456789abcdef'.repeat(1900) + '终点';
const ASK_SCREEN = '  Ask · 测试\n  请选择一个颜色？\n  ❯ 1. 红色\n       选红色\n    2. 绿色\n       选绿色\n    3. 蓝色\n       选蓝色\n  ↑/↓ to navigate · enter to select · esc to cancel';

function transcriptFixture(root) {
  const projects = path.join(root, 'projects'), registry = path.join(root, 'registry');
  const proj = path.join(projects, '-Users-test-proj'); fs.mkdirSync(proj, { recursive: true });
  const rows = [
    { type: 'ai-title', aiTitle: '集成测试会话', sessionId: SID },
    { type: 'user', uuid: 'u1', timestamp: '2026-12-27T08:00:00.000Z', cwd: root, message: { role: 'user', content: '帮我看下这个文件' } },
    { type: 'assistant', uuid: 'a1', timestamp: '2026-12-27T08:00:01.000Z', cwd: root, message: { id: 'm1', role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'thinking', thinking: 'HIDDEN_REASONING_STRING' }, { type: 'text', text: '好的，先读取文件。' }] } },
    { type: 'assistant', uuid: 'a2', timestamp: '2026-12-27T08:00:02.000Z', message: { id: 'm1', role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'tool_use', id: 't_big', name: 'Read', input: { file_path: '/Users/test/proj/big.txt' } }] } },
    { type: 'user', uuid: 'u2', timestamp: '2026-12-27T08:00:03.000Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't_big', content: BIG }] } },
    { type: 'assistant', uuid: 'a3', timestamp: '2026-12-27T08:00:04.000Z', message: { id: 'm1', role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'tool_use', id: 't_img', name: 'Read', input: { file_path: '/Users/test/proj/pic.png' } }] } },
    { type: 'user', uuid: 'u3', timestamp: '2026-12-27T08:00:05.000Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't_img', content: [{ type: 'text', text: '图示' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }] }] } },
    { type: 'assistant', uuid: 'a4', timestamp: '2026-12-27T08:00:06.000Z', message: { id: 'm2', role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text: '读完了。' }] } },
  ];
  fs.writeFileSync(path.join(proj, `${SID}.jsonl`), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return { projects, registry, rawFile: path.join(proj, `${SID}.jsonl`) };
}

// Fake Windows upstream. It never opens a socket: RemoteWindows talks to this fetchImpl only.
function fakeRemoteFetch(calls, state) {
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
  return async (url, opts = {}) => {
    const u = String(url); const method = opts.method || 'GET';
    calls.push({ url: u, method, body: opts.body });
    if (method === 'GET' && u.endsWith('/api/cc/sessions')) return json(state.ccList);
    if (method === 'GET' && u.endsWith('/api/ds/sessions')) return json(state.dsList);
    if (method === 'GET' && u.endsWith('/api/sessions')) return json([{ id: 'web-1', title: '旧网页对话', updated: '2026-12-27 14:54' }]);
    if (u.endsWith('/api/launch/workspaces')) return json({ workspaces: [{ path: 'C:\\Work', name: 'Work' }], kinds: ['cc', 'ds'] });
    if (method === 'POST' && /\/api\/(cc|ds)\/sessions\/new$/.test(u)) {
      const kind = /\/api\/(cc|ds)\/sessions\/new$/.exec(u)[1];
      const body = JSON.parse(opts.body || '{}');
      const id = `win-new-${++state.newCounter}`;
      const item = { session_id: id, title: `New ${kind}`, cwd: body.cwd, mtime: 1798360999, updated: '2026-12-27 17:00', live: true, status: 'idle', pid: 5151 };
      (kind === 'cc' ? state.ccList : state.dsList).push(item);
      state.newDetails.set(id, { session_id: id, title: item.title, cwd: body.cwd, live: true, status: 'idle', pid: 5151, updated: '2026-12-27 17:00', version: `${id}-v1`, messages: [{ role: 'user', content: 'new window started' }, { role: 'assistant', content: 'ready' }] });
      return json({ ok: true, kind, session_id: id, pid: 5151, cwd: body.cwd, title: item.title }, 201);
    }
    if (method === 'POST' && /\/api\/cc\/sessions\/[^/]+\/keys$/.test(u)) { state.keyPosts.push({ url: u, body: JSON.parse(opts.body || '{}') }); return json({ ok: true }); }
    if (method === 'POST' && /\/api\/cc\/sessions\/[^/]+\/input$/.test(u)) { state.inputs.push({ url: u, body: JSON.parse(opts.body || '{}') }); return json({ ok: true }); }
    if (method === 'POST' && /\/api\/ds\/sessions\/[^/]+\/input$/.test(u)) { state.inputs.push({ url: u, body: JSON.parse(opts.body || '{}') }); return json({ ok: true }); }
    if (method === 'GET' && u.endsWith('/api/cc/sessions/win-cc-1/screen')) {
      if (state.screenText == null) return json({ error: 'not_found' }, 404);
      return json({ ok: true, text: state.screenText });
    }
    if (method === 'GET' && u.endsWith('/api/cc/sessions/win-cc-1')) {
      return json({ session_id: 'win-cc-1', title: 'Windows 项目', cwd: 'C:\\Users\\dev\\proj', live: true, status: state.winStatus || 'busy', pid: 4242, version: 'rv1', messages: [{ role: 'user', content: '在 Windows 上运行' }, { role: 'assistant', content: '正在运行。' }, { role: 'tool', id: 'w1', name: 'PowerShell', input: { command: 'Get-Date' }, output: '2026-12-27' }] });
    }
    if (method === 'GET' && u.endsWith('/api/ds/sessions/win-ds-1')) {
      return json({ session_id: 'win-ds-1', title: 'DeepSeek 对话', cwd: 'c:\\users\\dev', updated: '2026-12-27 15:00', live: false, status: 'closed', version: 'dv1', messages: [{ role: 'user', content: 'DeepSeek 你好' }, { role: 'assistant', content: 'DeepSeek 回复' }] });
    }
    if (method === 'GET' && u.endsWith('/api/sessions/web-1')) {
      return json({ id: 'web-1', title: '旧网页对话', updated: '2026-12-27 14:54', version: 'wv1', messages: [{ role: 'user', content: '旧对话' }, { role: 'assistant', content: '旧回复' }] });
    }
    const nm = /\/api\/(cc|ds)\/sessions\/(win-new-\d+)$/.exec(u);
    if (method === 'GET' && nm && state.newDetails.has(nm[2])) return json(state.newDetails.get(nm[2]));
    return json({ error: 'not_found' }, 404);
  };
}

function makeWindowLab(vault, { dir, rawFile, registry }) {
  const lab = { vault, opened: [], sends: [], rawFile, dir, registry, killed: [], interrupted: [], rows: 0 };
  const setReg = (sid, status, name = null) => {
    fs.mkdirSync(registry, { recursive: true });
    fs.writeFileSync(path.join(registry, `${sid}.json`), JSON.stringify({ pid: process.pid, sessionId: sid, cwd: dir, status, startedAt: Date.now(), kind: 'interactive', entrypoint: 'cli', ...(name ? { name } : {}) }));
  };
  lab.setReg = setReg;
  const fileFor = (sid) => (sid === SID ? rawFile : path.join(path.dirname(rawFile), `${sid}.jsonl`));
  const append = (rows, file = rawFile) => fs.appendFileSync(file, rows.map((x) => JSON.stringify(x)).join('\n') + '\n');
  lab.emitUser = (text, sid = SID) => {
    if (sid !== SID && !fs.existsSync(fileFor(sid))) append([{ type: 'system', subtype: 'init', uuid: `new-${sid}`, timestamp: new Date().toISOString(), cwd: dir, sessionId: sid }], fileFor(sid));
    append([{ type: 'user', uuid: `phone-u${++lab.rows}`, timestamp: new Date().toISOString(), cwd: dir, promptSource: 'typed', entrypoint: 'cli', sessionId: sid, message: { role: 'user', content: text } }], fileFor(sid));
  };
  lab.finish = (text, sid = SID) => {
    append([{ type: 'assistant', uuid: `phone-a${++lab.rows}`, timestamp: new Date().toISOString(), cwd: dir, entrypoint: 'cli', sessionId: sid, message: { id: `phone-m${lab.rows}`, role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text }] } }], fileFor(sid));
    setReg(sid, 'idle');
  };
  lab.host = {
    managed: new Set(),
    canOpen: (cwd) => { try { return fs.realpathSync(cwd) === fs.realpathSync(dir); } catch { return false; } },
    async refresh() {}, isManaged(sid) { return this.managed.has(sid); }, workspaceList: () => [{ path: dir, name: 'fixture' }],
    paneFor(sid) { return this.managed.has(sid) ? { sid, pid: process.pid } : null; },
    async openWindow({ cwd, resumeSid }) {
      if (!this.canOpen(cwd)) throw new WindowHostError(403, 'cwd_not_allowed');
      lab.opened.push({ cwd, resumeSid });
      const sid = resumeSid || crypto.randomUUID();
      this.managed.add(sid);
      if (!resumeSid && !fs.existsSync(fileFor(sid))) fs.writeFileSync(fileFor(sid), JSON.stringify({ type: 'system', subtype: 'init', uuid: `new-${sid}`, timestamp: new Date().toISOString(), cwd, sessionId: sid }) + '\n');
      setReg(sid, 'idle');
      return { id: sid, cwd, shown: true };
    },
    async sendText(sid, text) { lab.sends.push({ sid, text }); setReg(sid, 'busy'); },
    async kill(sid) { lab.killed.push(sid); this.managed.delete(sid); },
    async showWindow() { return true; },
    async interruptManaged(sid) { if (!this.managed.has(sid)) throw new WindowHostError(403, 'unmanaged_window'); lab.interrupted.push(sid); },
  };
  return lab;
}

async function bootNativeDesk(t, { native = true, extraNative = {}, autoRegistry = false } = {}) {
  const dir = tempDir(t, 'cad-native-e2e-');
  const fx = transcriptFixture(dir);
  const assetsDir = path.join(dir, 'assets'), cacheDir = path.join(dir, 'cache');
  const vault = new LocalVault({ projectsDir: fx.projects, registryDir: fx.registry, assetsDir, cacheDir: path.join(cacheDir, 'local') });
  await vault.init();
  const calls = [];
  const remoteState = { ccList: [{ session_id: 'win-cc-1', title: 'Windows 项目', cwd: 'C:\\Users\\dev\\proj', updated: '2026-12-27 16:38', mtime: 1798360680.25, live: true, status: 'busy', pid: 4242 }], dsList: [{ session_id: 'win-ds-1', title: 'DeepSeek 对话', cwd: 'c:\\users\\dev', updated: '2026-12-27 15:00', mtime: 1798360680.0, live: false, status: 'closed', pid: null }], keyPosts: [], inputs: [], newDetails: new Map(), newCounter: 0, screenText: null };
  const remote = new RemoteWindows({ baseUrl: 'https://windows.invalid', cookie: `cw_token=${REMOTE_SECRET}`, fetchImpl: fakeRemoteFetch(calls, remoteState), ttl: { live: 60000, closed: 60000, web: 60000 } });
  await remote.refreshLists();
  const lab = makeWindowLab(vault, { dir, rawFile: fx.rawFile, registry: fx.registry });
  const outbox = new MacOutbox({ vault, host: lab.host, remote, readyPollMs: 8, winPollMs: 8, timeoutMs: 5000, noChangeTimeoutMs: 900, windowStartTimeoutMs: 1000, keepFinishedMs: 60000, maxConcurrent: 2, stateFile: path.join(dir, 'outbox-state.json') });
  lab.outbox = outbox;
  const secrets = { passHash: hashPasscode(PASS), sessionSecret: crypto.randomBytes(48).toString('base64') };
  const titleFile = path.join(dir, 'titles.json');
  const baseCfg = nativeConfigFromEnv({ DESKLINK_NATIVE_SOCKET: path.join(dir, 'native', 'desk.sock') });
  const cfg = native ? { ...baseCfg, ...extraNative } : null;
  const desk = await createDesk({ secrets, vault, remote, remotePollMs: 0, assetsDir, cacheDir, titleFile, outbox, native: cfg });
  const addr = await desk.start(0, '127.0.0.1');
  if (native) await desk.startNative();
  t.after(async () => { try { await desk.close(); } catch {} try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  const ctx = { dir, fx, assetsDir, cacheDir, titleFile, vault, remote, remoteState, calls, lab, outbox, desk, base: `http://127.0.0.1:${addr.port}`, cfg, baseCfg, socketPath: baseCfg.socketPath };
  if (native) {
    ctx.tokenFile = baseCfg.tokenFile;
    ctx.token = fs.readFileSync(ctx.tokenFile, 'utf8').trim();
    ctx.client = await connectNative(ctx.socketPath);
    const auth = await ctx.client.authenticate(ctx.token);
    assert.equal(auth.ok, true, 'native auth');
    ctx.client.defaultId = 0;
    ctx.req = async (method, params) => await ctx.client.request(`r${++ctx.client.defaultId}`, method, params);
  }
  return ctx;
}

test('native e2e: opt-in dormant by default; when enabled uses a private UDS and leaves browser HTTP auth/routes unchanged', async (t) => {
  // Disabled: no native bridge, no socket directory, startNative refuses, browser HTTP still works.
  const off = await bootNativeDesk(t, { native: false });
  assert.equal(off.desk.native, null);
  assert.equal(fs.existsSync(path.join(off.dir, 'native')), false, 'no native socket/token artifacts when disabled');
  await assert.rejects(() => off.desk.startNative(), (e) => e.code === 'native_disabled');
  assert.equal((await fetch(`${off.base}/api/health`)).status, 200);
  assert.equal((await fetch(`${off.base}/api/overview`)).status, 401);
  assert.equal((await fetch(`${off.base}/native`)).status, 404);

  // Enabled: files are private and the existing HTTP login/session still behaves exactly as before.
  const ctx = await bootNativeDesk(t);
  assert.ok(ctx.desk.native && ctx.desk.native.listening);
  assert.equal(fs.statSync(path.join(ctx.dir, 'native')).mode & 0o777, 0o700);
  assert.equal(fs.statSync(ctx.socketPath).mode & 0o777, 0o600);
  assert.equal(fs.statSync(ctx.tokenFile).mode & 0o777, 0o600);
  assert.equal(ctx.cfg.tokenHash, undefined, 'token file mode, not hash mode, by default');
  const login = await fetch(`${ctx.base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASS }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie()[0].split(';')[0];
  const httpOverview = await (await fetch(`${ctx.base}/api/overview`, { headers: { cookie } })).json();
  const nativeOverview = await ctx.req('desk.overview', {});
  assert.equal(nativeOverview.ok, true);
  assert.deepEqual(nativeOverview.result.conversations.map((c) => c.key).sort(), httpOverview.conversations.map((c) => c.key).sort(), 'native and browser see the same shared state');
  // HTTP still requires its own cookie; the native capability is not accepted as a browser credential and there is no public native route.
  assert.equal((await fetch(`${ctx.base}/api/overview`, { headers: { cookie: `cd_session=${ctx.token}` } })).status, 401);
  assert.equal((await fetch(`${ctx.base}/api/conversation/mac/${SID}/messages`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-claude-desk': 'send' }, body: JSON.stringify({ message: 'no cookie' }) })).status, 401);
  assert.equal((await fetch(`${ctx.base}/api/native`, { headers: { cookie } })).status, 404);
  assert.equal((await fetch(`${ctx.base}/native`, { headers: { cookie } })).status, 404);
  assert.ok(!callsInclude(ctx.calls, '/messages'), 'no write happened');
});
function callsInclude(calls, fragment) { return calls.some((c) => String(c.url).includes(fragment)); }

test('native e2e reads: overview, mac/win/web conversation.get (conditional + full), queue.get, prompt.get/answer, media.get', async (t) => {
  const ctx = await bootNativeDesk(t);
  const { req } = ctx;

  let r = await req('desk.overview', {});
  assert.equal(r.ok, true); assert.equal(r.id.startsWith('r'), true);
  const ov = r.result;
  assert.ok(Array.isArray(ov.devices) && ov.devices.find((d) => d.id === 'mac') && ov.devices.find((d) => d.id === 'win').host === 'dev');
  assert.ok(ov.conversations.some((c) => c.key === `mac:${SID}` && c.titleCustom === false));
  assert.ok(ov.conversations.some((c) => c.key === 'win:cc:win-cc-1'));
  assert.ok(ov.conversations.some((c) => c.key === 'web:web-1'));
  assert.ok(ov.launch.mac.available && ov.launch.win.available && ov.launch.win.kinds.includes('cc'));
  assert.ok(!JSON.stringify(ov).includes(REMOTE_SECRET) && !JSON.stringify(ov).includes(PASS));

  // Mac detail: clipped tool output, no hidden reasoning, outbox/queue, capabilities.
  r = await req('conversation.get', { key: `mac:${SID}` });
  assert.equal(r.ok, true);
  const mac = r.result;
  assert.equal(mac.key, `mac:${SID}`); assert.equal(mac.id, SID); assert.equal(mac.title, '集成测试会话'); assert.equal(mac.live, false);
  assert.equal(mac.mediaBase, '/api/media/'); assert.equal(mac.outbox, null); assert.deepEqual(mac.queue, []); assert.equal(mac.titleCustom, false);
  assert.deepEqual(mac.messages.map((m) => m.role), ['user', 'assistant', 'tool', 'tool', 'assistant']);
  assert.deepEqual(mac.messages.map((m) => m.idx), [0, 1, 2, 3, 4]);
  assert.ok(!JSON.stringify(mac).includes('HIDDEN_REASONING_STRING'));
  const tool = mac.messages[2];
  assert.equal(tool.truncated, true); assert.equal(tool.output.length, 24000); assert.equal(tool.fullLength, BIG.length);
  assert.ok(mac.write && typeof mac.write.enabled === 'boolean' && mac.control && mac.control.interrupt);
  assert.equal(typeof mac.version, 'string');

  // Conditional poll: unchanged carries fresh outbox/queue.
  r = await req('conversation.get', { key: `mac:${SID}`, version: mac.version });
  assert.deepEqual(r.result, { unchanged: true, version: mac.version, outbox: null, queue: [] });
  // full[] lifts the clip for selected indices even when version matches; duplicates collapse.
  r = await req('conversation.get', { key: `mac:${SID}`, version: mac.version, full: [2, 2, 3, 99] });
  assert.equal(r.ok, true); assert.equal(r.result.version, mac.version);
  assert.equal(r.result.messages[2].output, BIG); assert.equal(r.result.messages[2].truncated, undefined);
  assert.equal(r.result.messages[3].images.length, 1);
  const imgId = r.result.messages[3].images[0].id; assert.match(imgId, /^[a-f0-9]{24}$/);

  // Native validation is strict and happens before the backend.
  for (const bad of [[1.5], [-1], [10000000], ['2'], Array.from({ length: 25 }, (_, i) => i)]) {
    r = await req('conversation.get', { key: `mac:${SID}`, full: bad });
    assert.equal(r.ok, false); assert.equal(r.error.code, 'invalid_params'); assert.equal(r.error.message, 'invalid_full'); assert.equal(r.error.backend, undefined);
  }
  r = await req('conversation.get', { key: `mac:${SID}`, full: 'not-array' });
  assert.equal(r.error.code, 'invalid_params'); assert.equal(r.error.message, 'invalid_full');
  r = await req('conversation.get', { key: `mac:${SID}`, version: 12 });
  assert.equal(r.error.code, 'invalid_params'); assert.equal(r.error.message, 'invalid_version');
  r = await req('conversation.get', { key: 'mac:bad/sid' });
  assert.equal(r.error.code, 'invalid_params'); assert.equal(r.error.message, 'invalid_key');
  r = await req('conversation.get', { key: 'win:web:web-1' });
  assert.equal(r.error.code, 'invalid_params'); assert.equal(r.error.message, 'invalid_key');
  r = await req('conversation.get', { key: 'mac:33333333-3333-4333-8444-555555555555' });
  assert.equal(r.ok, false); assert.equal(r.error.code, 'not_found'); assert.equal(r.error.message, 'not_found');
  assert.deepEqual(r.error.backend, { httpStatus: 404, error: 'not_found' }); assert.equal(r.error.retryable, false);

  // Windows Claude Code detail: write/interrupt capabilities and outbox/queue.
  r = await req('conversation.get', { key: 'win:cc:win-cc-1' });
  assert.equal(r.ok, true);
  const wcc = r.result;
  assert.equal(wcc.key, 'win:cc:win-cc-1'); assert.equal(wcc.source, 'win'); assert.equal(wcc.device, 'win'); assert.equal(wcc.kind, 'cc');
  assert.equal(wcc.title, 'Windows 项目'); assert.equal(wcc.live, true); assert.equal(wcc.status, 'busy'); assert.equal(wcc.version, 'rv1');
  assert.deepEqual(wcc.messages.map((m) => m.role), ['user', 'assistant', 'tool']);
  assert.equal(wcc.messages[2].output, '2026-12-27');
  assert.equal(wcc.outbox, null); assert.deepEqual(wcc.queue, []);
  assert.deepEqual(wcc.write, { enabled: true, reason: null, maxChars: 32000, mode: 'window' });
  assert.deepEqual(wcc.control, { interrupt: { available: true, reason: null } });
  assert.equal(wcc.titleCustom, false);
  r = await req('conversation.get', { key: 'win:cc:win-cc-1', version: 'rv1' });
  assert.deepEqual(r.result, { unchanged: true, version: 'rv1', outbox: null, queue: [] });

  // Closed Windows DeepSeek: read-only, no interrupt.
  r = await req('conversation.get', { key: 'win:ds:win-ds-1' });
  assert.equal(r.ok, true);
  assert.equal(r.result.live, false); assert.equal(r.result.status, 'closed');
  assert.equal(r.result.write.enabled, false); assert.equal(r.result.write.reason, 'window_closed');
  assert.deepEqual(r.result.control, { interrupt: { available: false, reason: 'interrupt_unsupported' } });
  assert.deepEqual(r.result.messages.map((m) => m.content), ['DeepSeek 你好', 'DeepSeek 回复']);

  // Legacy web detail has no outbox/queue/write/control/mediaBase and conditional unchanged is version only.
  r = await req('conversation.get', { key: 'web:web-1' });
  assert.equal(r.ok, true);
  const web = r.result;
  assert.equal(web.key, 'web:web-1'); assert.equal(web.source, 'web'); assert.equal(web.device, 'web'); assert.equal(web.kind, 'web');
  assert.equal(web.live, false); assert.equal(web.status, 'closed');
  for (const absent of ['outbox', 'queue', 'write', 'control', 'mediaBase']) assert.equal(absent in web, false, `web detail has no ${absent}`);
  assert.deepEqual(web.messages.map((m) => m.content), ['旧对话', '旧回复']);
  r = await req('conversation.get', { key: 'web:web-1', version: web.version });
  assert.deepEqual(r.result, { unchanged: true, version: web.version });

  // queue.get is a read projection of conversation.get, with text only inside queue[].
  r = await req('queue.get', { key: `mac:${SID}` });
  assert.equal(r.ok, true); assert.deepEqual(Object.keys(r.result).sort(), ['outbox', 'queue', 'version']);
  assert.equal(r.result.version, mac.version); assert.equal(r.result.outbox, null); assert.deepEqual(r.result.queue, []);
  r = await req('queue.get', { key: 'win:cc:win-cc-1' });
  assert.equal(r.ok, true); assert.equal(r.result.version, 'rv1'); assert.equal(r.result.outbox, null); assert.deepEqual(r.result.queue, []);
  r = await req('queue.get', { key: 'web:web-1' });
  assert.equal(r.ok, false); assert.equal(r.error.code, 'invalid_params'); assert.equal(r.error.message, 'unsupported_key');
  r = await req('queue.get', {});
  assert.equal(r.error.code, 'invalid_params'); assert.equal(r.error.message, 'invalid_key');

  // prompt.get: Mac fixture has no terminal screen → null; Windows cc parses Ask menu; Windows ds and web → null/rejected.
  r = await req('prompt.get', { key: `mac:${SID}` });
  assert.deepEqual(r.result, { ok: true, prompt: null });
  r = await req('prompt.get', { key: 'win:cc:win-cc-1' });
  assert.deepEqual(r.result, { ok: true, prompt: null });
  ctx.remoteState.screenText = ASK_SCREEN;
  r = await req('prompt.get', { key: 'win:cc:win-cc-1' });
  assert.equal(r.ok, true); assert.equal(r.result.ok, true);
  const prompt = r.result.prompt;
  assert.equal(prompt.kind, 'ask'); assert.equal(prompt.source, 'windows'); assert.equal(prompt.canAnswer, true); assert.equal(prompt.multiSelect, false);
  assert.match(prompt.fingerprint, /^[a-f0-9]{16}$/);
  assert.deepEqual(prompt.options.map((o) => o.label), ['红色', '绿色', '蓝色']);
  r = await req('prompt.get', { key: 'win:ds:win-ds-1' });
  assert.deepEqual(r.result, { ok: true, prompt: null });
  r = await req('prompt.get', { key: 'web:web-1' });
  assert.equal(r.error.code, 'invalid_params'); assert.equal(r.error.message, 'unsupported_key');

  // prompt.answer: bounded action only; success returns the re-read prompt.
  r = await req('prompt.answer', { key: 'win:cc:win-cc-1', action: 'select', index: 1, fingerprint: prompt.fingerprint });
  assert.equal(r.ok, true); assert.equal(r.result.ok, true); assert.equal(r.result.prompt.kind, 'ask'); assert.equal(r.result.prompt.fingerprint, prompt.fingerprint);
  assert.equal(ctx.remoteState.keyPosts.length, 1);
  assert.match(ctx.remoteState.keyPosts[0].url, /\/api\/cc\/sessions\/win-cc-1\/keys$/);
  assert.deepEqual(ctx.remoteState.keyPosts[0].body, { keys: ['enter'] });
  // Stale fingerprint: backend 409 prompt_changed → native conflict with backend.error preserved, no keys sent.
  const keysBefore = ctx.remoteState.keyPosts.length;
  r = await req('prompt.answer', { key: 'win:cc:win-cc-1', action: 'select', index: 1, fingerprint: '0000000000000000' });
  assert.equal(r.ok, false); assert.equal(r.error.code, 'conflict'); assert.equal(r.error.message, 'prompt_changed');
  assert.deepEqual(r.error.backend, { httpStatus: 409, error: 'prompt_changed' }); assert.equal(r.error.retryable, false);
  assert.equal(ctx.remoteState.keyPosts.length, keysBefore, 'stale tap never sends keys');
  // Backend 400 bad_answer_action / bad_option mapping.
  r = await req('prompt.answer', { key: 'win:cc:win-cc-1', action: 'dance', index: null, fingerprint: prompt.fingerprint });
  assert.equal(r.error.code, 'invalid_params'); assert.deepEqual(r.error.backend, { httpStatus: 400, error: 'bad_answer_action' });
  r = await req('prompt.answer', { key: 'win:cc:win-cc-1', action: 'select', index: 99, fingerprint: prompt.fingerprint });
  assert.equal(r.error.code, 'invalid_params'); assert.deepEqual(r.error.backend, { httpStatus: 400, error: 'bad_option' });
  assert.equal(ctx.remoteState.keyPosts.length, keysBefore);
  // Native schema validation.
  r = await req('prompt.answer', { key: 'win:cc:win-cc-1', action: 'select', index: 1 });
  assert.equal(r.error.code, 'invalid_params'); assert.equal(r.error.message, 'invalid_fingerprint');
  r = await req('prompt.answer', { key: 'win:cc:win-cc-1', action: 'select', index: 'one', fingerprint: prompt.fingerprint });
  assert.equal(r.error.message, 'invalid_index');
  r = await req('prompt.answer', { key: 'win:cc:win-cc-1', action: 5, fingerprint: prompt.fingerprint });
  assert.equal(r.error.message, 'invalid_action');
  r = await req('prompt.answer', { key: 'web:web-1', action: 'select', index: 1, fingerprint: prompt.fingerprint });
  assert.equal(r.error.message, 'unsupported_key');

  // media.get returns raw backend bytes as base64 with the true mime type.
  r = await req('media.get', { id: imgId });
  assert.equal(r.ok, true);
  const expected = Buffer.from(PNG, 'base64');
  assert.deepEqual(Object.keys(r.result).sort(), ['data', 'encoding', 'id', 'mime', 'size']);
  assert.equal(r.result.id, imgId); assert.equal(r.result.mime, 'image/png'); assert.equal(r.result.size, expected.length); assert.equal(r.result.encoding, 'base64');
  assert.equal(r.result.data, PNG); assert.deepEqual(Buffer.from(r.result.data, 'base64'), expected);
  r = await req('media.get', { id: 'A'.repeat(24) });
  assert.equal(r.error.code, 'invalid_params'); assert.equal(r.error.message, 'invalid_media_id');
  r = await req('media.get', { id: '../' + 'a'.repeat(21) });
  assert.equal(r.error.code, 'invalid_params'); assert.equal(r.error.message, 'invalid_media_id');
  r = await req('media.get', { id: '0'.repeat(24) });
  assert.equal(r.error.code, 'not_found'); assert.deepEqual(r.error.backend, { httpStatus: 404, error: 'not_found' });
});

test('native e2e Mac write lifecycle: message.send, queue.get/recall/recallAll/resume, turn.pause, validation and no auto-resend', async (t) => {
  const ctx = await bootNativeDesk(t);
  const { req, lab, outbox, vault } = ctx;
  const key = `mac:${SID}`;
  lab.host.managed.add(SID); lab.setReg(SID, 'idle');
  await vault.refresh({ force: true });

  // Invalid sends never enqueue, open or write anything.
  let r = await req('message.send', { key: 'web:web-1', message: 'x' });
  assert.equal(r.error.code, 'invalid_params'); assert.equal(r.error.message, 'unsupported_key');
  r = await req('message.send', { key: 'mac:bad$sid', message: 'x' });
  assert.equal(r.error.code, 'invalid_params'); assert.equal(r.error.message, 'invalid_key');
  for (const [params, status, backendError] of [
    [{ key, message: ' \n\t ' }, 400, 'empty_message'],
    [{ key, message: 42 }, 400, 'invalid_message'],
    [{ key }, 400, 'invalid_message'],
    [{ key, message: 'x'.repeat(28000) + '😀'.repeat(4001) }, 413, 'message_too_long'],
    [{ key, message: 'echo \u001b[2J' }, 400, 'invalid_characters'],
    [{ key, message: 'a'.repeat(192 * 1024 + 100) }, 413, 'body_too_large'],
  ]) {
    r = await req('message.send', params);
    assert.equal(r.ok, false, backendError);
    const expectedCode = status === 413 ? 'too_large' : 'invalid_params';
    assert.equal(r.error.code, expectedCode, backendError);
    assert.equal(r.error.message, backendError, backendError);
    assert.deepEqual(r.error.backend, { httpStatus: status, error: backendError });
  }
  r = await req('message.send', { key: 'mac:33333333-3333-4333-8444-555555555555', message: 'nobody home' });
  assert.equal(r.error.code, 'not_found'); assert.deepEqual(r.error.backend, { httpStatus: 404, error: 'not_found' });

  // Automated sessions stay read-only through the native path too.
  const autoFile = path.join(path.dirname(lab.rawFile), `${AUTO_SID}.jsonl`);
  fs.writeFileSync(autoFile, [
    { type: 'user', uuid: 'su1', timestamp: '2026-12-27T09:00:00.000Z', cwd: lab.dir, promptSource: 'sdk', message: { role: 'user', content: 'automated SDK probe' } },
    { type: 'assistant', uuid: 'sa1', timestamp: '2026-12-27T09:00:01.000Z', cwd: lab.dir, message: { id: 'sm1', role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'probe reply' }] } },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  r = await req('message.send', { key: `mac:${AUTO_SID}`, message: 'should not send' });
  assert.equal(r.ok, false); assert.equal(r.error.code, 'forbidden'); assert.equal(r.error.message, 'read_only_session');
  assert.deepEqual(r.error.backend, { httpStatus: 403, error: 'read_only_session' });
  assert.equal(lab.sends.length, 0); assert.equal(lab.opened.length, 0); assert.equal(outbox.jobs.length, 0);

  // First valid message: accepted as queued, delivered through the fake host, never echoed in outbox.
  const rawFirst = '  第一行：检查测试 ✅\r\n第二行 $(echo not-a-shell) `tick` "quoted"  \r\n';
  const normalized = '第一行：检查测试 ✅\n第二行 $(echo not-a-shell) `tick` "quoted"';
  r = await req('message.send', { key, message: rawFirst });
  assert.equal(r.ok, true);
  assert.equal(r.result.ok, true); assert.equal(r.result.outbox.state, 'queued'); assert.equal(r.result.outbox.pending, 1);
  const firstId = r.result.outbox.enqueuedId;
  assert.match(firstId, /^[0-9a-f-]{36}$/); assert.equal(r.result.outbox.id, firstId); assert.equal(r.result.outbox.startedAt, null);
  assert.ok(!JSON.stringify(r.result).includes('检查测试'), 'outbox snapshot never contains the prompt');
  await waitUntil(() => lab.sends.length === 1 && outbox.stateFor(key).state === 'running', 3000, 'first message delivered');
  assert.deepEqual(lab.sends[0], { sid: SID, text: normalized }, 'server-authoritative normalisation, no extra rewriting');
  assert.equal(lab.opened.length, 0, 'an existing managed live window is reused');
  await waitUntil(() => outbox.queueFor(key)[0] && outbox.queueFor(key)[0].canRecall === false, 2000, 'first delivery confirmed');
  r = await req('queue.get', { key });
  assert.equal(r.ok, true); assert.equal(r.result.version, macVersion(await req('conversation.get', { key })));
  assert.equal(r.result.outbox.state, 'running'); assert.equal(r.result.outbox.id, firstId); assert.equal(r.result.outbox.pending, 0);
  assert.deepEqual(r.result.queue.map((q) => [q.id, q.state, q.text, q.held, q.canRecall]), [[firstId, 'running', normalized, false, false]]);

  // Second message queues behind the running turn; outbox.id stays the running job, enqueuedId names the new one.
  r = await req('message.send', { key, message: '第二条：等第一条完成' });
  assert.equal(r.ok, true);
  const secondId = r.result.outbox.enqueuedId;
  assert.notEqual(secondId, firstId); assert.equal(r.result.outbox.id, firstId); assert.equal(r.result.outbox.state, 'running'); assert.equal(r.result.outbox.pending, 1);
  assert.ok(!JSON.stringify(r.result).includes('第二条'));
  r = await req('queue.get', { key });
  assert.deepEqual(r.result.queue.map((q) => [q.id, q.state, q.text, q.canRecall]), [[firstId, 'running', normalized, false], [secondId, 'queued', '第二条：等第一条完成', true]]);
  await sleep(35);
  assert.equal(lab.sends.length, 1, 'one writer per conversation');

  // Recall newest undelivered (id omitted): original text comes back, running task untouched, nothing auto-sent.
  r = await req('queue.recall', { key });
  assert.equal(r.ok, true); assert.equal(r.result.ok, true);
  assert.deepEqual(r.result.recalled, { id: secondId, text: '第二条：等第一条完成' });
  assert.equal(r.result.outbox.state, 'running'); assert.equal(r.result.outbox.id, firstId); assert.equal(r.result.outbox.pending, 0);
  assert.deepEqual(r.result.queue.map((q) => q.id), [firstId]);
  assert.ok(!JSON.stringify(r.result.outbox).includes('第二条'));

  // Resume with nothing held is a harmless no-op.
  r = await req('queue.resume', { key });
  assert.equal(r.ok, true); assert.equal(r.result.ok, true); assert.equal(r.result.outbox.state, 'running'); assert.deepEqual(r.result.queue.map((q) => q.id), [firstId]);
  assert.equal(lab.sends.length, 1);

  // Recall error mappings.
  r = await req('queue.recall', { key: `mac:${SID}`, id: firstId });
  assert.equal(r.error.code, 'conflict'); assert.deepEqual(r.error.backend, { httpStatus: 409, error: 'already_delivered' });
  r = await req('queue.recall', { key, id: '99999999-9999-4999-8999-999999999999' });
  assert.equal(r.error.code, 'not_found'); assert.deepEqual(r.error.backend, { httpStatus: 404, error: 'not_found' });
  r = await req('queue.recall', { key, id: 42 });
  assert.equal(r.error.code, 'invalid_params'); assert.equal(r.error.message, 'invalid_job_id');
  r = await req('queue.recallAll', { key });
  assert.equal(r.error.code, 'conflict'); assert.deepEqual(r.error.backend, { httpStatus: 409, error: 'already_delivered' });
  r = await req('queue.recall', { key: 'web:web-1' });
  assert.equal(r.error.code, 'invalid_params'); assert.equal(r.error.message, 'unsupported_key');
  r = await req('queue.recallAll', { key: 'win:xx:bad' });
  assert.equal(r.error.code, 'invalid_params'); assert.equal(r.error.message, 'invalid_key');

  // recallAll withdraws every undelivered item in delivery order and never touches the delivered turn.
  const a = (await req('message.send', { key, message: '待撤回 A' })).result.outbox.enqueuedId;
  const b = (await req('message.send', { key, message: '待撤回 B' })).result.outbox.enqueuedId;
  r = await req('queue.recallAll', { key });
  assert.equal(r.ok, true); assert.equal(r.result.ok, true);
  assert.deepEqual(r.result.recalled, [{ id: a, text: '待撤回 A' }, { id: b, text: '待撤回 B' }]);
  assert.equal(r.result.outbox.state, 'running'); assert.equal(r.result.outbox.id, firstId); assert.equal(r.result.outbox.pending, 0);
  assert.deepEqual(r.result.queue.map((q) => q.id), [firstId]);
  await sleep(35); assert.equal(lab.sends.length, 1, 'recalled originals are never auto-sent');

  // Pause: truly interrupts the running Mac turn, returns the paused original once, holds the undelivered queue.
  r = await req('message.send', { key, message: '暂停后保留的消息' });
  const heldId = r.result.outbox.enqueuedId;
  r = await req('turn.pause', { key });
  assert.equal(r.ok, true); assert.equal(r.result.ok, true);
  assert.deepEqual(lab.interrupted, [SID], 'real interrupt reached the managed window host');
  assert.deepEqual(r.result.paused, { id: firstId, text: normalized });
  assert.equal(r.result.outbox.state, 'paused'); assert.equal(r.result.outbox.held, true); assert.equal(r.result.outbox.pending, 1);
  assert.deepEqual(r.result.queue.map((q) => [q.id, q.text, q.held, q.canRecall]), [[heldId, '暂停后保留的消息', true, true]]);
  lab.setReg(SID, 'idle'); await vault.refresh({ force: true });
  await sleep(80);
  assert.equal(lab.sends.length, 1, 'held message stays parked after the interrupted turn returns to idle');
  r = await req('queue.get', { key });
  assert.equal(r.result.outbox.state, 'paused'); assert.equal(r.result.outbox.held, true); assert.deepEqual(r.result.queue.map((q) => [q.id, q.held]), [[heldId, true]]);

  // Resume releases only the held queued message; the paused original is terminal and is not re-sent.
  r = await req('queue.resume', { key });
  assert.equal(r.ok, true); assert.equal(r.result.ok, true);
  assert.equal(r.result.outbox.state, 'queued'); assert.deepEqual(r.result.queue.map((q) => [q.id, q.state, q.held, q.canRecall]), [[heldId, 'queued', false, true]]);
  await waitUntil(() => lab.sends.length === 2, 3000, 'held message released');
  assert.deepEqual(lab.sends[1], { sid: SID, text: '暂停后保留的消息' });
  await sleep(35);
  assert.equal(lab.sends.length, 2, 'paused original is not auto-resent by resume');
  lab.emitUser('暂停后保留的消息'); lab.finish('恢复后的回复');
  await waitUntil(() => outbox.stateFor(key).state === 'done', 4000, 'resumed turn done');
  r = await req('queue.get', { key });
  assert.equal(r.result.outbox.state, 'done'); assert.equal(r.result.outbox.error, null); assert.deepEqual(r.result.queue, []);

  // Pause when nothing is running maps backend 409 not_running; unknown sid maps 404.
  r = await req('turn.pause', { key });
  assert.equal(r.ok, false); assert.equal(r.error.code, 'conflict'); assert.deepEqual(r.error.backend, { httpStatus: 409, error: 'not_running' });
  assert.deepEqual(lab.interrupted, [SID]);
  r = await req('turn.pause', { key: 'mac:33333333-3333-4333-8444-555555555555' });
  assert.equal(r.error.code, 'not_found'); assert.deepEqual(r.error.backend, { httpStatus: 404, error: 'not_found' });
  r = await req('turn.pause', { key: 'web:web-1' });
  assert.equal(r.error.code, 'invalid_params'); assert.equal(r.error.message, 'unsupported_key');
});
function macVersion(detailResponse) { assert.equal(detailResponse.ok, true); return detailResponse.result.version; }

test('native e2e rename + window.create (mac/win) + window.close guarded/force semantics', async (t) => {
  const ctx = await bootNativeDesk(t);
  const { req, lab, vault, remote, remoteState, calls, titleFile } = ctx;
  // Prime the real detail cache so we can prove the upstream conversation's title is never mutated by the overlay.
  await remote.getConversation('cc', 'win-cc-1', { force: true });
  assert.equal(remote.details.get('win:cc:win-cc-1').conv.title, 'Windows 项目');

  // conversation.rename: Mac + Windows (local overlay only), reset via empty string, validation.
  let r = await req('conversation.rename', { key: `mac:${SID}`, title: '  原生新名字  ' });
  assert.equal(r.ok, true); assert.deepEqual(r.result, { ok: true, key: `mac:${SID}`, title: '原生新名字', custom: true });
  assert.equal(JSON.parse(fs.readFileSync(titleFile, 'utf8')).titles[`mac:${SID}`].title, '原生新名字');
  r = await req('conversation.get', { key: `mac:${SID}` });
  assert.equal(r.result.title, '原生新名字'); assert.equal(r.result.titleCustom, true);
  r = await req('conversation.rename', { key: `mac:${SID}`, title: '   ' });
  assert.deepEqual(r.result, { ok: true, key: `mac:${SID}`, title: '集成测试会话', custom: false });
  r = await req('conversation.rename', { key: `mac:${SID}`, title: '字'.repeat(49) });
  assert.equal(r.error.code, 'invalid_params'); assert.deepEqual(r.error.backend, { httpStatus: 400, error: 'title_too_long' });
  r = await req('conversation.rename', { key: `mac:${SID}`, title: 9 });
  assert.equal(r.error.code, 'invalid_params'); assert.deepEqual(r.error.backend, { httpStatus: 400, error: 'invalid_title' });
  r = await req('conversation.rename', { key: 'mac:33333333-3333-4333-8444-555555555555', title: '幽灵' });
  assert.equal(r.error.code, 'not_found'); assert.deepEqual(r.error.backend, { httpStatus: 404, error: 'not_found' });
  r = await req('conversation.rename', { key: 'web:web-1', title: 'nope' });
  assert.equal(r.error.code, 'invalid_params'); assert.equal(r.error.message, 'unsupported_key');
  const upstreamBeforeRename = calls.length;
  r = await req('conversation.rename', { key: 'win:cc:win-cc-1', title: 'Windows 原生命名' });
  assert.equal(r.ok, true); assert.deepEqual(r.result, { ok: true, key: 'win:cc:win-cc-1', title: 'Windows 原生命名', custom: true });
  assert.equal(calls.length, upstreamBeforeRename, 'Windows rename touches only local TitleStore, never upstream');
  assert.equal(remote.details.get('win:cc:win-cc-1').conv.title, 'Windows 项目');
  r = await req('conversation.get', { key: 'win:cc:win-cc-1' });
  assert.equal(r.result.title, 'Windows 原生命名'); assert.equal(r.result.titleCustom, true);
  r = await req('conversation.rename', { key: 'win:ds:win-ds-1', title: '旧 Win DS 命名' });
  assert.equal(r.ok, true); assert.equal(r.result.title, '旧 Win DS 命名'); assert.equal(r.result.custom, true);

  // window.create target mac: default cc in the default workspace.
  r = await req('window.create', { target: 'mac' });
  assert.equal(r.ok, true); assert.equal(r.result.ok, true);
  const macNew = r.result.window;
  assert.match(macNew.id, /^[0-9a-f-]{36}$/); assert.equal(macNew.cwd, lab.dir); assert.equal(macNew.pid, process.pid); assert.equal(macNew.terminalOpened, true);
  assert.equal('kind' in macNew, false, 'cc descriptor omits kind as the HTTP route does');
  assert.ok(lab.host.managed.has(macNew.id)); assert.equal(lab.opened.length, 1);
  r = await req('conversation.get', { key: `mac:${macNew.id}` });
  assert.equal(r.ok, true); assert.equal(r.result.live, true); assert.equal(r.result.write.enabled, true); assert.equal(r.result.write.managed, true);
  // Validation and safety errors.
  r = await req('window.create', { target: 'linux' });
  assert.equal(r.error.code, 'invalid_params'); assert.equal(r.error.message, 'invalid_target');
  r = await req('window.create', { target: 'mac', kind: 'xx' });
  assert.equal(r.error.code, 'invalid_params'); assert.deepEqual(r.error.backend, { httpStatus: 400, error: 'bad_kind' });
  r = await req('window.create', { target: 'mac', kind: 'ds', cwd: lab.dir });
  assert.equal(r.error.code, 'backend_unavailable'); assert.deepEqual(r.error.backend, { httpStatus: 503, error: 'launch_unavailable' });
  r = await req('window.create', { target: 'mac', cwd: 123 });
  assert.equal(r.error.code, 'invalid_params'); assert.deepEqual(r.error.backend, { httpStatus: 400, error: 'cwd_required' });
  r = await req('window.create', { target: 'mac', cwd: '/etc' });
  assert.equal(r.error.code, 'forbidden'); assert.deepEqual(r.error.backend, { httpStatus: 403, error: 'cwd_not_allowed' });
  assert.equal(lab.opened.length, 1, 'rejected creates never spawn');
  // An idle managed window closes without force and returns no released[] payload.
  r = await req('window.close', { key: `mac:${macNew.id}` });
  assert.equal(r.ok, true); assert.deepEqual(r.result, { ok: true, closed: true, id: macNew.id });
  assert.equal(lab.killed.includes(macNew.id), true); assert.equal(lab.host.managed.has(macNew.id), false);

  // window.create target win: launches through the shared RemoteWindows instance, returns descriptor.
  r = await req('window.create', { target: 'win', kind: 'cc' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.result.ok, true);
  assert.deepEqual(r.result.window, { id: 'win-new-1', kind: 'cc', cwd: 'C:\\Work', pid: 5151, terminalOpened: true });
  assert.ok(remoteState.newDetails.has('win-new-1'));
  r = await req('window.create', { target: 'win', kind: 'cc', cwd: 'C:\\Work\\' });
  assert.equal(r.ok, true); assert.equal(r.result.window.id, 'win-new-2');
  r = await req('window.create', { target: 'win', kind: 'ds', cwd: 'C:\\Work' });
  assert.equal(r.ok, true); assert.equal(r.result.window.kind, 'ds'); assert.match(r.result.window.id, /^win-new-/);
  r = await req('window.create', { target: 'win' });
  assert.equal(r.error.code, 'invalid_params'); assert.deepEqual(r.error.backend, { httpStatus: 400, error: 'bad_kind' });
  r = await req('window.create', { target: 'win', kind: 'cc', cwd: 'D:\\Nope' });
  assert.equal(r.error.code, 'forbidden'); assert.deepEqual(r.error.backend, { httpStatus: 403, error: 'cwd_not_allowed' });
  r = await req('window.create', { target: 'win', kind: 'cc', cwd: 5 });
  assert.equal(r.error.code, 'invalid_params'); assert.deepEqual(r.error.backend, { httpStatus: 400, error: 'cwd_required' });

  // window.close: only Mac keys; a busy managed window is never closed by missing/non-literal force values.
  lab.host.managed.add(SID); lab.setReg(SID, 'idle'); await vault.refresh({ force: true });
  const send1 = await req('message.send', { key: `mac:${SID}`, message: '关窗测试正在运行' });
  const runId = send1.result.outbox.enqueuedId;
  await waitUntil(() => lab.sends.length === 1 && ctx.outbox.stateFor(`mac:${SID}`).state === 'running', 3000, 'running job before close');
  const send2 = await req('message.send', { key: `mac:${SID}`, message: '关窗测试排队' });
  const queuedId = send2.result.outbox.enqueuedId;
  await waitUntil(() => ctx.outbox.queueFor(`mac:${SID}`).length === 2, 2000, 'queued job before close');
  const killedBefore = lab.killed.length;
  for (const params of [{ key: `mac:${SID}` }, { key: `mac:${SID}`, force: false }, { key: `mac:${SID}`, force: 'true' }, { key: `mac:${SID}`, force: 'yes' }, { key: `mac:${SID}`, force: 1 }, { key: `mac:${SID}`, force: '1' }, { key: `mac:${SID}`, force: {} }, { key: `mac:${SID}`, force: [true] }, { key: `mac:${SID}`, force: null }]) {
    r = await req('window.close', params);
    assert.equal(r.ok, false, JSON.stringify(params));
    assert.equal(r.error.code, 'conflict', JSON.stringify(params)); assert.equal(r.error.message, 'window_busy');
    assert.deepEqual(r.error.backend, { httpStatus: 409, error: 'window_busy' });
  }
  assert.equal(lab.killed.length, killedBefore, 'non-true force never kills anything');
  assert.ok(lab.host.managed.has(SID)); assert.equal(lab.sends.length, 1);
  assert.deepEqual(ctx.outbox.queueFor(`mac:${SID}`).map((q) => q.id), [runId, queuedId], 'guarded refusals leave queue untouched');
  for (const key of ['win:cc:win-cc-1', 'win:ds:win-ds-1', 'web:web-1']) {
    r = await req('window.close', { key, force: true });
    assert.equal(r.error.code, 'invalid_params'); assert.equal(r.error.message, 'unsupported_key');
  }
  r = await req('window.close', { key: 'mac:33333333-3333-4333-8444-555555555555' });
  assert.equal(r.error.code, 'not_found'); assert.deepEqual(r.error.backend, { httpStatus: 404, error: 'not_found' });
  assert.equal(lab.killed.length, killedBefore);

  // Only the literal boolean true reaches the backend as force:true; released originals come back in queue order.
  r = await req('window.close', { key: `mac:${SID}`, force: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.result.ok, true); assert.equal(r.result.closed, true); assert.equal(r.result.id, SID);
  assert.deepEqual(r.result.released, [
    { id: runId, text: '关窗测试正在运行', outcome: 'interrupted' },
    { id: queuedId, text: '关窗测试排队', outcome: 'recalled' },
  ]);
  assert.equal(r.result.outbox.id, runId); assert.equal(r.result.outbox.state, 'error'); assert.equal(r.result.outbox.error, 'terminated'); assert.equal(r.result.outbox.pending, 0);
  assert.deepEqual(lab.killed.slice(killedBefore), [SID]);
  assert.equal(lab.host.managed.has(SID), false); assert.deepEqual(ctx.outbox.queueFor(`mac:${SID}`), []);
  const openedAfterForce = lab.opened.length;
  await sleep(90);
  assert.equal(lab.sends.length, 1, 'force close never auto-resends released originals');
  assert.equal(lab.opened.length, openedAfterForce, 'force close never auto-reopens the window');
  r = await req('queue.get', { key: `mac:${SID}` });
  assert.equal(r.result.outbox.state, 'error'); assert.equal(r.result.outbox.error, 'terminated'); assert.deepEqual(r.result.queue, []);

  // Force never relaxes read-only ownership: an automated managed window stays refused.
  const autoFile = path.join(path.dirname(lab.rawFile), `${AUTO_SID}.jsonl`);
  fs.writeFileSync(autoFile, [
    { type: 'user', uuid: 'au1', timestamp: '2026-12-27T09:00:00.000Z', cwd: lab.dir, promptSource: 'sdk', message: { role: 'user', content: 'automated SDK probe' } },
    { type: 'assistant', uuid: 'aa1', timestamp: '2026-12-27T09:00:01.000Z', cwd: lab.dir, message: { id: 'am1', role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'probe reply' }] } },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  lab.host.managed.add(AUTO_SID); lab.setReg(AUTO_SID, 'idle'); await vault.refresh({ force: true });
  r = await req('window.close', { key: `mac:${AUTO_SID}`, force: true });
  assert.equal(r.ok, false); assert.equal(r.error.code, 'forbidden'); assert.deepEqual(r.error.backend, { httpStatus: 403, error: 'read_only_session' });
  assert.equal(lab.host.managed.has(AUTO_SID), true); assert.equal(lab.killed.includes(AUTO_SID), false);
});

// ───────────────────────────── hardening regressions ─────────────────────────────

test('native: in-process invoke re-mints its internal session after expiry and verifies normally before then', async () => {
  const tokens = new SessionTokens({ secret: 'desklink-native-bridge-test-secret-'.repeat(2), ttlSeconds: 0.25 });
  const seen = [];
  const invoke = createInProcessHttpInvoke({
    tokens,
    handler: (req, res) => {
      const token = String(req.headers.cookie || '').replace(/^cd_session=/, '');
      seen.push(token);
      const valid = !!tokens.verify(token);
      res.writeHead(valid ? 200 : 401, { 'content-type': 'application/json' });
      res.end(JSON.stringify(valid ? { ok: true } : { error: 'unauthorized' }));
    },
  });
  const first = await invoke('GET', '/api/overview');
  const second = await invoke('GET', '/api/overview');
  assert.equal(first.status, 200); assert.equal(second.status, 200);
  assert.equal(seen[0], seen[1], 'a live internal session is reused, not minted per call');
  assert.ok(tokens.verify(seen[0]));

  await sleep(400);
  assert.equal(tokens.verify(seen[0]), null, 'fixture session has expired');
  const afterExpiry = await invoke('GET', '/api/overview');
  assert.equal(afterExpiry.status, 200, 'adapter obtains a fresh session instead of returning not_authorized');
  assert.notEqual(seen[2], seen[0]);
  assert.ok(tokens.verify(seen[2]));
  const reused = await invoke('GET', '/api/overview');
  assert.equal(reused.status, 200);
  assert.equal(seen[3], seen[2]);
});

test('native: a failed duplicate start never unlinks the live socket; repeated close of the old owner is harmless', async (t) => {
  const dir = tempDir(t);
  const priv = path.join(dir, 'priv'); fs.mkdirSync(priv, { mode: 0o700 }); fs.chmodSync(priv, 0o700);
  const socketPath = path.join(priv, 'desk.sock');
  const tokenFile = path.join(priv, 'cap.token');
  const token = crypto.randomBytes(32).toString('base64url');
  fs.writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 }); fs.chmodSync(tokenFile, 0o600);
  const opts = { socketPath, tokenFile, invoke: async () => okJson({ ok: true }) };

  const owner = createNativeBridge(opts);
  await owner.start();
  t.after(async () => { try { await owner.close(); } catch {} });

  const duplicate = createNativeBridge(opts);
  await assert.rejects(() => duplicate.start(), (e) => e?.code === 'socket_already_in_use');
  await duplicate.close();
  assert.equal(fs.existsSync(socketPath), true, 'failed duplicate must not remove the owner pathname');
  assert.equal(owner.listening, true);
  let client = await connectNative(socketPath);
  let r = await client.authenticate(token); assert.equal(r.ok, true); client.close();

  await owner.close();
  assert.equal(fs.existsSync(socketPath), false, 'owner removes its own socket');

  // A new instance may bind the same pathname; a stale/extra close on the old
  // instance must not delete the successor's socket (different inode).
  const successor = createNativeBridge(opts);
  await successor.start();
  t.after(async () => { try { await successor.close(); } catch {} });
  await owner.close();
  assert.equal(fs.existsSync(socketPath), true, 'old owner cannot unlink the successor socket');
  client = await connectNative(socketPath);
  r = await client.authenticate(token); assert.equal(r.ok, true); client.close();
  await successor.close();
  assert.equal(fs.existsSync(socketPath), false);
});

test('native events: empty subscriptions are rejected before they can occupy quota; overview-only is active', async (t) => {
  const state = eventState();
  state.convs.set('s1', { version: 'v1', messages: [], outbox: null, queue: [] });
  const { socketPath, token, bridge } = await unitBridge(t, {
    responder: eventResponder(state),
    options: { minIntervalMs: 20, defaultIntervalMs: 20, maxIntervalMs: 100, maxSubscriptions: 1 },
  });
  const c = await connectNative(socketPath);
  t.after(() => c.close());
  assert.equal((await c.authenticate(token)).ok, true);
  for (const [id, params] of [['empty1', { keys: [] }], ['empty2', {}]]) {
    const r = await c.request(id, 'events.subscribe', params);
    assert.equal(r.ok, false); assert.equal(r.error.code, 'invalid_params'); assert.equal(r.error.message, 'empty_subscription');
  }
  assert.equal(bridge.subscriptionCount, 0);

  const real = await c.request('ov', 'events.subscribe', { includeOverview: true, intervalMs: 20 });
  assert.equal(real.ok, true, 'single allowed slot is still available');
  assert.equal(bridge.subscriptionCount, 1);
  const baseline = await c.event('desk.overview.changed'); assert.equal(baseline.seq, 1);

  const tooMany = await c.request('empty3', 'events.subscribe', {});
  assert.equal(tooMany.ok, false); assert.equal(tooMany.error.message, 'empty_subscription');
  const full = await c.request('key', 'events.subscribe', { keys: ['mac:s1'] });
  assert.equal(full.ok, false); assert.equal(full.error.code, 'rate_limited'); assert.equal(full.error.message, 'subscription_limit');
  const unsub = await c.request('unsub', 'events.unsubscribe', { subscriptionId: real.result.subscriptionId });
  assert.equal(unsub.ok, true); assert.equal(bridge.subscriptionCount, 0);
});

test('native: oversized single result is a typed too_large response and leaves the stream usable', async (t) => {
  let large = true;
  const { socketPath, token } = await unitBridge(t, {
    options: { maxOutboundBytes: 4096 },
    responder: async () => large ? okJson({ padding: 'x'.repeat(8192) }) : okJson({ ok: true }),
  });
  const c = await connectNative(socketPath);
  t.after(() => c.close());
  assert.equal((await c.authenticate(token)).ok, true);
  let r = await c.request('big', 'desk.overview');
  assert.equal(r.ok, false); assert.equal(r.id, 'big');
  assert.equal(r.error.code, 'too_large'); assert.equal(r.error.message, 'response_too_large'); assert.equal(r.error.retryable, false);
  large = false;
  r = await c.request('small', 'desk.overview');
  assert.equal(r.ok, true); assert.deepEqual(r.result, { ok: true });
});

test('native: a suspended reader is disconnected when its outbound budget is exceeded, then polling stops', async (t) => {
  const state = eventState();
  state.convs.set('s1', { version: 'v0', messages: [{ role: 'assistant', content: 'small baseline' }], outbox: null, queue: [] });
  const { socketPath, token, bridge } = await unitBridge(t, {
    responder: eventResponder(state),
    options: { minIntervalMs: 15, defaultIntervalMs: 15, maxIntervalMs: 30, maxBackoffMs: 50, maxOutboundBytes: 1024 * 1024 },
  });
  const c = await connectNative(socketPath);
  t.after(() => { try { c.socket.resume(); } catch {} c.close(); });
  assert.equal((await c.authenticate(token)).ok, true);
  const sub = await c.request('sub', 'events.subscribe', { keys: ['mac:s1'], intervalMs: 15 });
  assert.equal(sub.ok, true);
  await c.event('conversation.changed'); await c.event('conversation.queue.changed');

  // Client stops reading. Each transcript version pushes a ~0.5 MiB full detail
  // event; the kernel absorbs what it can, then Node would queue the rest.
  c.socket.pause();
  const conv = state.convs.get('s1');
  for (let i = 1; i <= 100 && bridge.streamCount > 0; i++) {
    conv.version = `v${i}`;
    conv.messages = [{ role: 'assistant', content: `${i}:${'x'.repeat(512 * 1024)}` }];
    await sleep(15);
  }
  await waitUntil(() => bridge.streamCount === 0, 5000, 'slow stream disconnected by outbound budget');
  assert.equal(bridge.subscriptionCount, 0, 'subscriptions are cleaned up on disconnect');
  assert.equal(bridge.listening, true, 'the listener itself remains healthy for other clients');
  await sleep(80); // let any tick that was already in flight settle
  const pollsAfterClose = state.detailPolls;
  await sleep(100);
  assert.equal(state.detailPolls, pollsAfterClose, 'no further backend polling for the disconnected slow reader');

  c.socket.resume();
  await waitUntil(() => c.socket.destroyed, 2000, 'client observes the closed stream');
  // A fresh client/bridge connection still works; the slow reader can resync from snapshots.
  const fresh = await connectNative(socketPath);
  assert.equal((await fresh.authenticate(token)).ok, true);
  const overview = await fresh.request('ov', 'desk.overview');
  assert.equal(overview.ok, true); fresh.close();
});

test('native: invalid outbound budgets are rejected at construction', () => {
  for (const bad of [0, -1, NaN, Infinity, '1024']) {
    assert.throws(() => createNativeBridge({
      socketPath: '/tmp/desklink-invalid-budget.sock', invoke: async () => okJson({}), tokenHash: 'a'.repeat(64), maxOutboundBytes: bad,
    }), (e) => e?.code === 'invalid_max_outbound_bytes');
  }
});
