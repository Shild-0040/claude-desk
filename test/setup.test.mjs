import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verifyPasscode } from '../src/auth.mjs';
import { loadSecrets } from '../src/server.mjs';
import { generatePasscode, passcodeProblem, parseArgs, PASSCODE_WORD_LIST, PASSCODE_WORDS } from '../scripts/setup.mjs';

// scripts/setup.mjs resolves its project directory from its own location, so every
// test must pass --root: without it a test would write the real config/secrets.json.
const SCRIPT = fileURLToPath(new URL('../scripts/setup.mjs', import.meta.url));
const tmp = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cad-setup-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const secretsFile = (root) => path.join(root, 'config', 'secrets.json');
const mode = (file) => fs.statSync(file).mode & 0o777;
// A pipe on stdin keeps the child on the non-interactive path.
const run = (args, env = {}) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, CLAUDE_DESK_PASSCODE: '', ...env } });
const generatedLine = (stdout) => stdout.split('\n').find((l) => /^ {6}\S+$/.test(l))?.trim() || null;

test('setup: --passcode writes owner-only secrets that verify and the server can load', async (t) => {
  const root = tmp(t);
  const r = run(['--root', root, '--passcode', 'orchid-lantern-42!']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(mode(path.join(root, 'config')), 0o700);
  assert.equal(mode(secretsFile(root)), 0o600);
  const written = JSON.parse(fs.readFileSync(secretsFile(root), 'utf8'));
  assert.match(written.passHash, /^scrypt\$32768\$8\$1\$/);
  assert.match(written.sessionSecret, /^[0-9a-f]{64}$/);
  assert.equal(written.port, 8787);
  assert.ok(verifyPasscode('orchid-lantern-42!', written.passHash));
  assert.ok(!verifyPasscode('orchid-lantern-43!', written.passHash));
  const loaded = await loadSecrets(root);
  assert.equal(loaded.passHash, written.passHash);
  assert.equal(loaded.sessionSecret, written.sessionSecret);
  // The plain passcode never reaches stdout/stderr when the user supplied it.
  assert.ok(!`${r.stdout}${r.stderr}`.includes('orchid-lantern-42!'));
  assert.match(r.stdout, /npm start/);
  assert.match(r.stdout, /127\.0\.0\.1:8787/);
});

test('setup: never overwrites without --force; --force rotates auth values and keeps every other key', (t) => {
  const root = tmp(t);
  assert.equal(run(['--root', root, '--passcode', 'first-passcode-1']).status, 0);
  const first = JSON.parse(fs.readFileSync(secretsFile(root), 'utf8'));
  const extended = { ...first, remoteBaseUrl: 'https://bridge.example.invalid/__win', remoteCookie: 'cw_token=opaque' };
  fs.writeFileSync(secretsFile(root), JSON.stringify(extended, null, 2) + '\n');
  const before = fs.readFileSync(secretsFile(root), 'utf8');

  const kept = run(['--root', root, '--passcode', 'second-passcode-2']);
  assert.equal(kept.status, 0, kept.stderr);
  assert.match(kept.stdout, /already exists/);
  assert.equal(fs.readFileSync(secretsFile(root), 'utf8'), before, 'an existing file must be left byte-for-byte alone');

  const replaced = run(['--root', root, '--force', '--passcode', 'second-passcode-2']);
  assert.equal(replaced.status, 0, replaced.stderr);
  const after = JSON.parse(fs.readFileSync(secretsFile(root), 'utf8'));
  assert.equal(after.remoteBaseUrl, extended.remoteBaseUrl);
  assert.equal(after.remoteCookie, extended.remoteCookie);
  assert.equal(after.port, 8787);
  assert.ok(verifyPasscode('second-passcode-2', after.passHash));
  assert.ok(!verifyPasscode('first-passcode-1', after.passHash));
  assert.notEqual(after.sessionSecret, first.sessionSecret);
  assert.equal(mode(secretsFile(root)), 0o600);
  assert.equal(fs.readdirSync(path.join(root, 'config')).length, 1, 'no temporary file may be left behind');
});

test('setup: generates a six-word passcode from its own word list when none is supplied', (t) => {
  const words = PASSCODE_WORD_LIST;
  assert.equal(words.length, 256);
  assert.equal(new Set(words).size, 256, 'word list must not repeat a word');
  for (const w of words) assert.match(w, /^[a-z]{3,10}$/);
  assert.equal(PASSCODE_WORDS, 6);
  const seen = new Set();
  for (let i = 0; i < 50; i += 1) {
    const p = generatePasscode();
    const parts = p.split('-');
    assert.equal(parts.length, PASSCODE_WORDS);
    for (const w of parts) assert.ok(words.includes(w), `unexpected word ${w}`);
    seen.add(p);
  }
  assert.ok(seen.size > 45, 'generated passcodes should not repeat');

  const root = tmp(t);
  const r = run(['--root', root]);
  assert.equal(r.status, 0, r.stderr);
  const shown = generatedLine(r.stdout);
  assert.ok(shown, 'the generated passcode must be printed once');
  assert.match(r.stdout, /shown once/i);
  const written = JSON.parse(fs.readFileSync(secretsFile(root), 'utf8'));
  assert.ok(verifyPasscode(shown, written.passHash));

  const viaEnv = tmp(t);
  const e = run(['--root', viaEnv], { CLAUDE_DESK_PASSCODE: 'passcode-from-environment' });
  assert.equal(e.status, 0, e.stderr);
  assert.equal(generatedLine(e.stdout), null, 'a supplied passcode is never printed');
  assert.ok(verifyPasscode('passcode-from-environment', JSON.parse(fs.readFileSync(secretsFile(viaEnv), 'utf8')).passHash));
});

test('setup: rejects unusable passcodes and bad options without writing anything', (t) => {
  const root = tmp(t);
  const short = run(['--root', root, '--passcode', 'short']);
  assert.equal(short.status, 2);
  assert.match(short.stderr, /at least 8 characters/);
  const empty = run(['--root', root, '--passcode', '']);
  assert.equal(empty.status, 2);
  assert.match(empty.stderr, /empty/);
  const long = run(['--root', root, '--passcode', 'x'.repeat(513)]);
  assert.equal(long.status, 2);
  const unknown = run(['--root', root, '--bogus']);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /unknown option/);
  assert.match(unknown.stderr, /Usage:/);
  const dangling = run(['--root']);
  assert.equal(dangling.status, 2);
  assert.equal(run(['--help']).status, 0);
  assert.ok(!fs.existsSync(path.join(root, 'config')), 'a failed run must not leave a config directory behind');
  assert.equal(passcodeProblem('long-enough'), null);
  assert.deepEqual(parseArgs(['--force', '--root', '/tmp/x', '--passcode', '--force']), { root: '/tmp/x', passcode: '--force', force: true, help: false });
});

test('setup: reports a corrupt existing file instead of silently replacing it', (t) => {
  const root = tmp(t);
  fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(secretsFile(root), '{ not json');
  const r = run(['--root', root, '--passcode', 'replacement-pass']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /not valid JSON/);
  assert.equal(fs.readFileSync(secretsFile(root), 'utf8'), '{ not json');
});

test('server: loadSecrets explains a missing or invalid configuration file and still honours overrides', async (t) => {
  const root = tmp(t);
  await assert.rejects(loadSecrets(root), (e) => e.code === 'secrets_missing' && /npm run setup/.test(e.message));
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  const write = (text) => fs.writeFileSync(secretsFile(root), text);
  write('{ broken');
  await assert.rejects(loadSecrets(root), (e) => e.code === 'secrets_invalid' && /not valid JSON/.test(e.message));
  write('[1, 2]');
  await assert.rejects(loadSecrets(root), (e) => e.code === 'secrets_invalid' && /JSON object/.test(e.message));
  write(JSON.stringify({ passHash: 'scrypt$x', sessionSecret: 'too-short' }));
  await assert.rejects(loadSecrets(root), (e) => e.code === 'secrets_invalid' && /32 characters/.test(e.message));
  write(JSON.stringify({ passHash: 'scrypt$32768$8$1$a$b', sessionSecret: 's'.repeat(40), port: 9000 }));
  const loaded = await loadSecrets(root);
  assert.equal(loaded.port, 9000);
  assert.equal(loaded.sessionSecret, 's'.repeat(40));
});
