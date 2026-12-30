import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { normalizeRemoteDetail, normalizeWebDetail, RemoteWindows } from '../src/remote.mjs';
import { hashPasscode, verifyPasscode, parseCookies, SessionTokens, sessionCookie, LoginThrottle } from '../src/auth.mjs';
import { projectConversation, projectMessages, buildOverview, LIMITS } from '../src/present.mjs';

test('scrypt passcode hash verifies only the right passcode and never stores it in clear', () => {
  const h = hashPasscode('correct horse battery staple');
  assert.match(h, /^scrypt\$32768\$8\$1\$/);
  assert.ok(!h.includes('correct horse battery staple'));
  assert.equal(verifyPasscode('correct horse battery staple', h), true);
  assert.equal(verifyPasscode('wrong', h), false);
  assert.equal(verifyPasscode('', h), false);
  assert.equal(verifyPasscode('x', 'garbage'), false);
  const h2 = hashPasscode('correct horse battery staple');
  assert.notEqual(h, h2, 'random salt produces different hashes');
  assert.equal(verifyPasscode('correct horse battery staple', h2), true);
});

test('signed session tokens detect tampering, expiry, revocation and weak secrets', () => {
  assert.throws(() => new SessionTokens({ secret: 'short' }));
  const t = new SessionTokens({ secret: 's'.repeat(48), ttlSeconds: 60 });
  const now = 1_800_000_000_000;
  const token = t.issue(now);
  assert.ok(t.verify(token, now + 1000));
  assert.equal(t.verify(token, now + 61000), null);
  assert.equal(t.verify(token + 'x', now), null);
  const [p, sig] = token.split('.');
  // Flip every bit of the first signature character: its six bits are all covered by the MAC,
  // unlike the final base64url character, whose low bits are padding and may already be zero.
  const badSig = (sig[0] === 'A' ? 'B' : 'A') + sig.slice(1);
  assert.notEqual(badSig, sig);
  assert.equal(t.verify(`${p}.${badSig}`, now), null);
  const flipped = Buffer.from(p, 'base64url'); flipped[0] ^= 1;
  assert.equal(t.verify(`${flipped.toString('base64url')}.${sig}`, now), null);
  assert.equal(t.verify('garbage', now), null);
  assert.equal(t.verify('', now), null);
  t.revoke(token);
  assert.equal(t.verify(token, now + 1000), null);
  assert.ok(t.verify(t.issue(now), now + 1000), 'new sessions are unaffected by revoked ones');
});

test('cookie helpers set HttpOnly, SameSite=Strict and path', () => {
  const s = sessionCookie('abc', { secure: false, maxAge: 100 });
  assert.match(s, /^cd_session=abc; Path=\/; HttpOnly; SameSite=Strict; Max-Age=100$/);
  assert.ok(!s.includes('Secure'));
  assert.match(sessionCookie('abc', { secure: true }), /; Secure$/);
  assert.deepEqual(parseCookies('a=1; cd_session=hello%20world; a=2'), { a: '1', cd_session: 'hello world' });
  assert.deepEqual(parseCookies(undefined), {});
});

test('login throttle blocks repeated failures and later relaxes', () => {
  const t = new LoginThrottle({ maxFailures: 4, windowMs: 60000, blockMs: 1000 });
  const ip = '198.51.100.1', now = 1000;
  for (let i = 0; i < 3; i++) { t.fail(ip, now); assert.equal(t.retryAfter(ip, now), 0); }
  t.fail(ip, now);
  assert.ok(t.retryAfter(ip, now) > 0);
  assert.equal(t.retryAfter('other-ip', now), 0);
  assert.equal(t.retryAfter(ip, now + 61000), 0);
  t.reset(ip); assert.equal(t.retryAfter(ip, now), 0);
});

test('remote conversation normalizer maps Claude and DeepSeek tool payloads', () => {
  const data = {
    session_id: 'sid-1', title: 'Windows 会话', cwd: 'C:\\Users\\dev\\proj', updated: '2026-12-27 16:43', mtime: 1798360860.5,
    live: true, status: 'busy', pid: 4242, linked_id: null, version: 'v-1',
    messages: [
      { role: 'user', content: '你好' },
      { role: 'assistant', content: '' }, // empty streaming placeholder dropped
      { role: 'assistant', content: '我来看看。' },
      { role: 'tool', id: 'tu1', name: 'Bash', input: { command: 'ls' }, output: 'file.txt\n', is_error: false },
      { role: 'tool', id: 'tu2', name: 'mcp__x__y', input: '{"a":1}', output: { code: 2 }, is_error: true },
    ],
  };
  const c = normalizeRemoteDetail('cc', data);
  assert.equal(c.id, 'sid-1'); assert.equal(c.source, 'win'); assert.equal(c.kind, 'cc');
  assert.equal(c.live, true); assert.equal(c.status, 'busy'); assert.equal(c.pid, 4242);
  assert.equal(c.updatedAt, 1798360860500); assert.equal(c.version, 'v-1');
  assert.deepEqual(c.stats, { turns: 1, replies: 1, tools: 2, notices: 0 });
  assert.deepEqual(c.messages.map(m => m.role), ['user', 'assistant', 'tool', 'tool']);
  assert.equal(c.messages[2].output, 'file.txt\n'); assert.equal(c.messages[2].pending, false); assert.equal(c.messages[2].isError, false);
  assert.equal(c.messages[3].output, '{\n  "code": 2\n}'); assert.equal(c.messages[3].isError, true); assert.equal(c.messages[3].input, '{"a":1}');
  const ds = normalizeRemoteDetail('ds', { ...data, live: false, status: 'closed' });
  assert.equal(ds.kind, 'ds'); assert.equal(ds.live, false);
  const minimal = normalizeRemoteDetail('cc', { session_id: 'x', messages: [] }, { title: 'fallback', live: false, updatedAt: 123 });
  assert.equal(minimal.title, 'fallback'); assert.equal(minimal.updatedAt, 123); assert.equal(minimal.stats.turns, 0);
  const web = normalizeWebDetail({ id: 'abc123', title: '你好', updated: '2026-12-27 14:54', messages: [{ role: 'user', content: '你好' }, { role: 'assistant', content: '你好！' }], cc_session_id: 'sid' });
  assert.equal(web.source, 'web'); assert.equal(web.live, false); assert.equal(web.stats.turns, 1); assert.equal(web.stats.replies, 1); assert.equal(web.linkedId, 'sid');
  assert.ok(web.updatedAt > 0);
});

test('RemoteWindows keeps cookie server-side, caches details and serves stale content on outage', async () => {
  const calls = []; let fail = false;
  const cc = [{ session_id: 's1', title: 'A', cwd: 'C:\\Users\\dev', project: 'p', updated: '2026-12-27 16:38', mtime: 1000.25, size: 10, live: true, status: 'idle', pid: 7 }];
  const ds = [{ session_id: 'd1', title: 'D', cwd: 'c:\\users\\dev', updated: '2026-12-27 16:00', mtime: 999, live: false, status: 'closed', pid: null }];
  const web = [{ id: 'w1', title: '网页', updated: '2026-12-27 14:54' }];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, headers: opts.headers });
    if (fail) throw new Error('socket down');
    if (url.endsWith('/api/cc/sessions')) return new Response(JSON.stringify(cc), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.endsWith('/api/ds/sessions')) return new Response(JSON.stringify(ds), { status: 200 });
    if (url.endsWith('/api/sessions')) return new Response(JSON.stringify(web), { status: 200 });
    if (url.includes('/api/cc/sessions/s1')) return new Response(JSON.stringify({ session_id: 's1', title: 'A2', cwd: 'C:\\Users\\dev', updated: '2026-12-27 16:39', mtime: 1001, live: true, status: 'busy', pid: 8, version: 'v2', messages: [{ role: 'user', content: 'hi' }, { role: 'tool', id: 't', name: 'Bash', input: { command: 'x' }, output: 'y' }] }), { status: 200 });
    if (url.includes('/api/sessions/w1')) return new Response(JSON.stringify({ id: 'w1', title: '网页', updated: '2026-12-27 14:54', messages: [{ role: 'user', content: 'hello' }, { role: 'assistant', content: 'world' }] }), { status: 200 });
    return new Response('no', { status: 404 });
  };
  const r = new RemoteWindows({ baseUrl: 'https://windows.example/', cookie: 'cw_token=TOP_SECRET', fetchImpl, ttl: { live: 60000, closed: 60000, web: 60000 } });
  assert.equal(await r.refreshLists(), true);
  assert.equal(r.error, null); assert.equal(r.loaded, true);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(c => c.headers.Cookie === 'cw_token=TOP_SECRET'));
  const meta = r.listMeta();
  assert.deepEqual(meta.map(m => m.key).sort(), ['web:w1', 'win:cc:s1', 'win:ds:d1']);
  assert.equal(meta.find(m => m.key === 'win:cc:s1').updatedAt, 1000250);
  assert.equal(meta.find(m => m.key === 'win:cc:s1').live, true);
  const detail = await r.getConversation('cc', 's1');
  assert.equal(detail.title, 'A2'); assert.equal(detail.status, 'busy'); assert.equal(detail.pid, 8); assert.equal(detail.messages.length, 2); assert.equal(detail.stale, false);
  // Detail endpoint is authoritative and refreshes list metadata and cached stats.
  assert.equal(r.listMeta().find(m => m.key === 'win:cc:s1').title, 'A2');
  assert.equal(r.listMeta().find(m => m.key === 'win:cc:s1').stats.turns, 1);
  assert.equal(detail.version, 'v2');
  // Normalization must never leak the remote credential into the payload.
  assert.ok(!JSON.stringify(projectConversation(detail)).includes('TOP_SECRET'));
  assert.ok(!JSON.stringify(buildOverview({ listMeta: () => [] }, r)).includes('TOP_SECRET'));
  const again = await r.getConversation('cc', 's1'); assert.equal(again.fromCache, true);
  fail = true;
  const stale = await r.getConversation('cc', 's1', { force: true });
  assert.equal(stale.stale, true); assert.equal(stale.fromCache, true); assert.equal(stale.error, 'remote_unreachable'); assert.equal(stale.title, 'A2');
  await r.refreshLists();
  assert.equal(r.error, 'remote_unreachable'); assert.equal(r.lists.cc.length, 1, 'old list is kept as fallback');
  await assert.rejects(() => r.getConversation('cc', 'never-seen'), e => e.code === 'remote_unreachable');
  fail = false;
  const webDetail = await r.getConversation('web', 'w1'); assert.equal(webDetail.messages[1].content, 'world'); assert.equal(webDetail.fromCache, false);
  assert.equal(r.error, 'remote_unreachable', 'list health still reflects the failed poll until the next success');
});

test('RemoteWindows treats redirects and 401 as expiry and refuses missing cookie', async () => {
  let mode = 'redirect';
  const fetchImpl = async () => mode === 'redirect' ? new Response('', { status: 302, headers: { location: '/login' } }) : new Response('', { status: 401 });
  const r = new RemoteWindows({ baseUrl: 'https://windows.example', cookie: 'cw_token=x', fetchImpl });
  await r.refreshLists();
  assert.equal(r.error, 'remote_auth_expired'); assert.equal(r.loaded, false);
  mode = '401';
  await assert.rejects(() => r.getConversation('cc', 'x'), e => e.code === 'remote_auth_expired');
  const noCookie = new RemoteWindows({ baseUrl: 'https://windows.example', cookie: '', fetchImpl });
  await assert.rejects(() => noCookie.getConversation('cc', 'x'), e => e.code === 'remote_not_configured');
});

test('presentation clips huge tool output without mutating the stored message and can return it in full', () => {
  const big = 'x'.repeat(LIMITS.output + 250);
  const messages = [
    { role: 'user', content: 'hi', ts: 1 },
    { role: 'tool', id: 't1', name: 'Read', input: { file_path: '/a' }, output: big, images: [], isError: false, pending: false },
    { role: 'assistant', content: 'A'.repeat(LIMITS.text + 5), ts: 2 },
  ];
  const clipped = projectMessages(messages);
  assert.equal(clipped[1].truncated, true); assert.equal(clipped[1].output.length, LIMITS.output); assert.equal(clipped[1].fullLength, big.length);
  assert.equal(clipped[2].truncated, true); assert.equal(clipped[2].content.length, LIMITS.text);
  assert.equal(messages[1].output.length, big.length, 'stored message untouched');
  const full = projectMessages(messages, new Set([1]));
  assert.equal(full[1].output.length, big.length); assert.equal(full[1].truncated, undefined);
  const p = projectConversation({ id: 'i', source: 'mac', kind: 'cc', device: 'mac', title: 'T', messages, version: 'v' }, { full: [2] });
  assert.equal(p.key, 'mac:i'); assert.equal(p.messages[2].content.length, LIMITS.text + 5); assert.equal(p.messages[1].truncated, true);
  // Surrogate pairs must never be cut in half.
  const emoji = '😀'.repeat(LIMITS.output); // even boundary: keeps all pairs
  const even = projectMessages([{ role: 'tool', id: 't', output: emoji }])[0];
  assert.equal(even.output.length, LIMITS.output); assert.equal(even.output, emoji.slice(0, LIMITS.output));
  const shifted = 'x' + emoji; // limit now lands on a high surrogate: drop that unit, never emit half a pair
  const odd = projectMessages([{ role: 'tool', id: 't', output: shifted }])[0];
  assert.equal(odd.output.length, LIMITS.output - 1); assert.equal(odd.truncated, true); assert.equal(odd.fullLength, shifted.length);
  assert.equal(odd.output + '😀', shifted.slice(0, odd.output.length + 2));
  assert.ok(!/[\uD800-\uDBFF]$/.test(odd.output) && !/^[\uDC00-\uDFFF]/.test(odd.output));
});
