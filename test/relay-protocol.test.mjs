import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FRAME, PROTOCOL_VERSION, INLINE_LIMIT, CHUNK_SIZE, encodeAuth, encodeFrame, encodeMetaFrame,
  encodeResponseFrames, decodeFrame,
} from '../relay/shared/protocol.mjs';
import { validateConfig, loadConfig } from '../scripts/relay-connector.mjs';

const enc = new TextEncoder();

test('REQ meta frame round-trips method/path/headers and a binary body', () => {
  const body = enc.encode('{"message":"你好 🚀"}');
  const frame = encodeMetaFrame(FRAME.REQ, 42, { method: 'POST', path: '/api/x?y=1', headers: [['content-type', 'application/json']] }, body);
  const out = decodeFrame(frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength));
  assert.equal(out.type, FRAME.REQ);
  assert.equal(out.id, 42);
  assert.equal(out.meta.method, 'POST');
  assert.equal(out.meta.path, '/api/x?y=1');
  assert.deepEqual(out.meta.headers, [['content-type', 'application/json']]);
  assert.deepEqual([...out.body], [...body]);
});

test('AUTH frame carries token, role and protocol version', () => {
  const out = decodeFrame(encodeAuth({ token: 'tok_abc-123', role: 'win', label: 'win-pc' }));
  assert.equal(out.type, FRAME.AUTH);
  assert.equal(out.meta.token, 'tok_abc-123');
  assert.equal(out.meta.role, 'win');
  assert.equal(out.meta.v, PROTOCOL_VERSION);
});

test('small response travels in exactly one RES frame', () => {
  const body = enc.encode('{"ok":true}');
  const frames = encodeResponseFrames(7, { status: 200, statusText: 'OK', headers: [['content-type', 'application/json']], more: false }, body);
  assert.equal(frames.length, 1);
  const out = decodeFrame(frames[0]);
  assert.equal(out.type, FRAME.RES);
  assert.equal(out.id, 7);
  assert.equal(out.meta.status, 200);
  assert.equal(out.meta.more, false);
  assert.deepEqual([...out.body], [...body]);
});

test('boundary: INLINE_LIMIT bytes stays inline, one more byte switches to chunked', () => {
  const inline = encodeResponseFrames(1, { status: 200, more: false }, new Uint8Array(INLINE_LIMIT).fill(9));
  assert.equal(inline.length, 1);
  assert.equal(decodeFrame(inline[0]).meta.more, false);
  const chunked = encodeResponseFrames(2, { status: 200, more: false }, new Uint8Array(INLINE_LIMIT + 1).fill(9));
  assert.ok(chunked.length >= 3);
  assert.equal(decodeFrame(chunked[0]).meta.more, true);
  assert.equal(decodeFrame(chunked.at(-1)).type, FRAME.RES_END);
});

test('1MB+ binary response reassembles byte-identically and respects frame size', () => {
  const body = new Uint8Array(1024 * 1024 + 123);
  for (let i = 0; i < body.length; i++) body[i] = (i * 31 + 7) & 255;
  const frames = encodeResponseFrames(99, { status: 200, statusText: 'OK', headers: [['content-type', 'application/octet-stream']], more: false }, body);
  const first = decodeFrame(frames[0]);
  assert.equal(first.type, FRAME.RES);
  assert.equal(first.meta.more, true);
  const parts = [first.body];
  for (const f of frames.slice(1)) {
    assert.ok(f.length <= 5 + CHUNK_SIZE, 'frame stays within chunk limit');
    const out = decodeFrame(f);
    assert.equal(out.id, 99);
    if (out.type === FRAME.RES_CHUNK) parts.push(out.payload);
    else assert.equal(out.type, FRAME.RES_END);
  }
  const total = parts.reduce((n, p) => n + p.length, 0);
  assert.equal(total, body.length);
  const joined = new Uint8Array(total); let off = 0;
  for (const p of parts) { joined.set(p, off); off += p.length; }
  assert.deepEqual(joined, body);
});

test('truncated frames are rejected instead of guessed', () => {
  assert.throws(() => decodeFrame(new Uint8Array([1, 0, 0])), /short_frame/);
  assert.throws(() => decodeFrame(encodeFrame(FRAME.REQ, 1, new Uint8Array([0, 0]))), /short_meta_frame/);
  const bad = encodeMetaFrame(FRAME.REQ, 1, { a: 1 });
  bad[5] = 0; bad[6] = 0; bad[7] = 0xff; bad[8] = 0xff;
  assert.throws(() => decodeFrame(bad), /bad_meta_length/);
});

test('connector config validation catches missing url/token and bad role', () => {
  assert.deepEqual(validateConfig({ url: 'https://x.workers.dev', token: 'a'.repeat(32), origin: 'http://127.0.0.1:8787', role: 'mac' }), []);
  const bad = validateConfig({ url: 'ftp://x', token: 'short', origin: 'nope', role: 'other' });
  assert.ok(bad.includes('bad_url_scheme') && bad.includes('missing_or_short_token') && bad.includes('bad_role') && bad.includes('bad_origin'));
});

test('env overrides config file; token is never part of the public url', () => {
  const cfg = loadConfig({ config: '/nonexistent-relay-test.json' }, { RELAY_URL: 'https://r.example.workers.dev/', RELAY_TOKEN: 't'.repeat(40), RELAY_ROLE: 'win', RELAY_STATE_DIR: '/tmp/x' });
  assert.equal(cfg.url, 'https://r.example.workers.dev');
  assert.equal(cfg.role, 'win');
  assert.equal(cfg.origin, 'http://127.0.0.1:8787');
  assert.equal(cfg.publish, false);
  assert.ok(!cfg.url.includes(cfg.token));
});
