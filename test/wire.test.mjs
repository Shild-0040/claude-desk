import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { negotiateEncoding, encodeJson, hasZstd, COMPRESSION_THRESHOLD } from '../src/wire.mjs';

const req = (acceptEncoding) => ({ headers: acceptEncoding === undefined ? {} : { 'accept-encoding': acceptEncoding } });

test('negotiateEncoding prefers zstd, falls back to gzip, and respects q=0', () => {
  assert.equal(negotiateEncoding('gzip, deflate, br'), 'gzip');
  assert.equal(negotiateEncoding('gzip, deflate, br, zstd'), hasZstd ? 'zstd' : 'gzip');
  assert.equal(negotiateEncoding('ZSTD'), hasZstd ? 'zstd' : null);
  assert.equal(negotiateEncoding('zstd;q=0.8, gzip;q=1.0'), hasZstd ? 'zstd' : 'gzip');
  assert.equal(negotiateEncoding('zstd;q=0, gzip'), 'gzip');
  assert.equal(negotiateEncoding('gzip;q=0'), null);
  assert.equal(negotiateEncoding('br, deflate'), null);
  assert.equal(negotiateEncoding(''), null);
  assert.equal(negotiateEncoding(undefined), null);
  assert.equal(negotiateEncoding('notzstd'), null, 'token names are matched whole');
  assert.equal(negotiateEncoding('identity'), null);
});

test('encodeJson sends small payloads plain and compresses large ones with the negotiated encoding', async () => {
  const small = { ok: true };
  const plain = await encodeJson(req('zstd, gzip'), small);
  assert.equal(plain.headers['Content-Encoding'], undefined);
  assert.equal(plain.headers['Content-Type'], 'application/json; charset=utf-8');
  assert.equal(plain.headers['Cache-Control'], 'no-store');
  assert.equal(plain.headers['X-Content-Type-Options'], 'nosniff');
  assert.equal(plain.headers['Vary'], 'Accept-Encoding');
  assert.equal(plain.headers['Content-Length'], plain.body.length);
  assert.deepEqual(JSON.parse(plain.body.toString('utf8')), small);

  const big = { messages: Array.from({ length: 200 }, (_, i) => ({ i, text: '重复的内容 repeated '.repeat(4) })) };
  assert.ok(JSON.stringify(big).length > COMPRESSION_THRESHOLD);

  if (hasZstd) {
    const z = await encodeJson(req('gzip, deflate, br, zstd'), big);
    assert.equal(z.headers['Content-Encoding'], 'zstd');
    assert.equal(z.headers['Content-Length'], z.body.length);
    assert.ok(z.body.length < JSON.stringify(big).length);
    assert.deepEqual(JSON.parse(zlib.zstdDecompressSync(z.body).toString('utf8')), big);
  }

  const g = await encodeJson(req('gzip'), big);
  assert.equal(g.headers['Content-Encoding'], 'gzip');
  assert.deepEqual(JSON.parse(zlib.gunzipSync(g.body).toString('utf8')), big);
  assert.equal(g.headers['Content-Length'], g.body.length);

  for (const header of ['', 'br', 'zstd;q=0']) {
    const none = await encodeJson(req(header), big);
    assert.equal(none.headers['Content-Encoding'], undefined, `no compression for "${header}"`);
    assert.deepEqual(JSON.parse(none.body.toString('utf8')), big);
  }
  const noHeader = await encodeJson({ headers: {} }, big);
  assert.equal(noHeader.headers['Content-Encoding'], undefined);
  assert.deepEqual(JSON.parse(noHeader.body.toString('utf8')), big);
});

test('encodeJson never mutates the caller object and rejects nothing JSON-serialisable', async () => {
  const obj = { a: [1, 2, 3], nested: { b: 'x'.repeat(5000) } };
  const snapshot = JSON.stringify(obj);
  await encodeJson(req('gzip, zstd'), obj);
  assert.equal(JSON.stringify(obj), snapshot);

  const circular = { name: 'loop' }; circular.self = circular;
  await assert.rejects(() => encodeJson(req('gzip'), circular), TypeError);
});
