#!/usr/bin/env node
// First-run setup for Claude Desk.
//
// Creates config/secrets.json with a scrypt-hashed passcode and a random session
// secret, so nobody has to hand-edit JSON or copy hashes between commands.
// Nothing else on the machine is read or written.
//
//   npm run setup                        interactive when run in a terminal
//   npm run setup -- --passcode TEXT     non-interactive
//   CLAUDE_DESK_PASSCODE=TEXT npm run setup
//
// Flags:
//   --force      replace an existing config/secrets.json (its other keys are kept)
//   --root DIR   project directory (default: the one containing this script)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { hashPasscode, verifyPasscode } from '../src/auth.mjs';

const SCRIPT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const MIN_PASSCODE_CHARS = 8;
export const PASSCODE_WORDS = 6;

// 256 short, unambiguous English words: a six-word passphrase drawn from this
// list carries 48 bits of entropy, which is comfortable behind scrypt hashing
// and the server's per-IP login throttle, and it is easy to type on a phone.
const PASSCODE_WORD_LIST = `able acid acre aged apple arrow aunt badge bagel baker bamboo basin batch beach beacon bench berry birch biscuit blanket bloom board bolt bonus book boot bottle boulder box brace branch bread
brick bridge brook bucket bunny cabin cactus cake candle canoe canvas canyon carrot castle cedar chair chalk cherry chess chord cider circle cliff clock cloud coast cobalt cocoa comet compass copper coral
corner cotton crane crater crayon creek crescent cricket crown crystal cube cup daisy dawn delta desert dice dolphin dome door dove dragon drain drum dune dusk eagle earth echo edge elm ember
engine fable falcon feather fence fern ferry field finch fjord flag flame flint flower flute fog forest fork fossil fox frame frog frost galaxy garden garlic gate gear gecko gem ginger glacier
globe glove goat gold goose granite grape graph grove guitar harbor hare harvest hawk hazel helmet herb hill hinge hive hollow hood hook horn island ivory jacket jar jasmine jelly jewel joint
kettle key kite knight ladder lagoon lake lamp lantern lark lava leaf lemon lens lever lighthouse lilac lily lime lion lizard lobster lock lotus lumber lunar lynx magnet mango mantle maple marble
marsh mask meadow mesa meteor mica mirror mist mitten molar monsoon moon moose moss moth mountain mouse muffin mushroom nectar nest night north nutmeg oak ocean olive onion opal orange orbit orchard
otter oval owl paddle palm panda paper parrot pasta path peach pearl pebble pepper petal pine pixel planet plum plume pond poppy prism pulley quartz quill rabbit raccoon radar raft rain raven`
  .split(/\s+/).filter(Boolean);
const WORDS = PASSCODE_WORD_LIST;
export { PASSCODE_WORD_LIST };

const USAGE = `Usage: npm run setup -- [--passcode TEXT] [--force] [--root DIR]
       CLAUDE_DESK_PASSCODE=TEXT npm run setup

Creates config/secrets.json with a hashed passcode and a random session secret.`;

const fail = (message) => Object.assign(new Error(message), { code: 'usage' });

export function parseArgs(argv) {
  const out = { root: null, passcode: null, force: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--force') out.force = true;
    else if (arg === '-h' || arg === '--help') out.help = true;
    else if (arg === '--root' || arg === '--passcode') {
      const value = argv[i + 1];
      if (value === undefined) throw fail(`${arg} needs a value`);
      out[arg.slice(2)] = value;
      i += 1;
    } else throw fail(`unknown option: ${arg}`);
  }
  return out;
}

/** A fresh six-word passphrase such as "birch-lantern-otter-cocoa-violet-harbor". */
export function generatePasscode(randomInt = crypto.randomInt) {
  return Array.from({ length: PASSCODE_WORDS }, () => WORDS[randomInt(0, WORDS.length)]).join('-');
}

/** Returns a short error code for an unusable passcode, or null when it is acceptable. */
export function passcodeProblem(passcode) {
  if (typeof passcode !== 'string' || passcode.length === 0) return 'empty';
  if (passcode.length < MIN_PASSCODE_CHARS) return 'too_short';
  if (passcode.length > 512) return 'too_long';
  return null;
}

/** The secrets file contents: fresh auth values on top of whatever else the file already held. */
export function buildSecrets({ passcode, previous = null, sessionSecret = crypto.randomBytes(32).toString('hex') }) {
  const kept = previous && typeof previous === 'object' && !Array.isArray(previous) ? previous : {};
  const { passHash: _oldHash, sessionSecret: _oldSecret, ...rest } = kept;
  return { passHash: hashPasscode(passcode), sessionSecret, ...(rest.port === undefined ? { port: 8787 } : {}), ...rest };
}

/**
 * Writes config/secrets.json atomically with owner-only permissions.
 * Resolves to { status: 'written', file } or, when the file exists and force is
 * false, { status: 'kept', file } without touching it.
 */
export function writeSecrets(root, secrets, { force = false } = {}) {
  const dir = path.join(root, 'config');
  const file = path.join(dir, 'secrets.json');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  if (!force && fs.existsSync(file)) return { status: 'kept', file };
  const tmp = path.join(dir, `.secrets.json.${process.pid}.tmp`);
  fs.writeFileSync(tmp, `${JSON.stringify(secrets, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  fs.chmodSync(tmp, 0o600);
  try { fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  fs.chmodSync(file, 0o600);
  return { status: 'written', file };
}

function readPrevious(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return null; throw Object.assign(new Error('config/secrets.json is not valid JSON; fix or delete it first'), { code: 'config' }); }
}

/**
 * Reads one line from the terminal in raw mode, without readline: readline keeps
 * redrawing its own prompt, which would echo a hidden value in clear text.
 * With `hidden` every typed character is shown as "*" so the value never reaches
 * the scrollback. Terminal escape sequences (for example bracketed paste markers)
 * are discarded instead of being typed into the value.
 */
function readLine(prompt, { hidden = false } = {}) {
  const stdin = process.stdin;
  return new Promise((resolve, reject) => {
    const wasRaw = !!stdin.isRaw;
    let value = '';
    const finish = (err) => {
      stdin.off('data', onData);
      stdin.setRawMode(wasRaw);
      stdin.pause();
      process.stdout.write('\n');
      if (err) reject(err); else resolve(value);
    };
    const onData = (chunk) => {
      let escape = false;
      for (const ch of chunk) {
        if (escape) { if (ch >= '@' && ch <= '~') escape = false; continue; }
        if (ch === '\u001b') { escape = true; continue; }
        if (ch === '\r' || ch === '\n') return finish();
        if (ch === '\u0003' || ch === '\u0004') return finish(Object.assign(new Error('cancelled'), { code: 'cancelled' }));
        if (ch === '\u007f' || ch === '\b') {
          if (value) { value = value.slice(0, -1); process.stdout.write('\b \b'); }
          continue;
        }
        if (ch < ' ') continue;
        value += ch;
        process.stdout.write(hidden ? '*' : ch);
      }
    };
    process.stdout.write(prompt);
    stdin.setEncoding('utf8');
    stdin.setRawMode(true);
    stdin.on('data', onData);
    stdin.resume();
  });
}

async function choosePasscode(out) {
  out.write('\nClaude Desk setup\n-----------------\n\nChoose the passcode you will type on your phone to sign in.\n\n'
    + '  1) Generate a strong passcode for me (recommended)\n'
    + `  2) Enter my own (at least ${MIN_PASSCODE_CHARS} characters)\n`);
  const choice = (await readLine('Choose 1 or 2 [1]: ')).trim();
  if (choice === '' || choice === '1') return { passcode: generatePasscode(), generated: true };
  if (choice !== '2') throw fail('enter 1 or 2');
  const first = await readLine('Passcode: ', { hidden: true });
  const problem = passcodeProblem(first);
  if (problem === 'too_short') throw fail(`the passcode must be at least ${MIN_PASSCODE_CHARS} characters`);
  if (problem) throw fail('the passcode cannot be empty');
  const second = await readLine('Repeat passcode: ', { hidden: true });
  if (first !== second) throw fail('the two passcodes did not match');
  return { passcode: first, generated: false };
}

export async function main({ argv = process.argv.slice(2), root = SCRIPT_ROOT, env = process.env } = {}) {
  const out = (line = '') => process.stdout.write(`${line}\n`);
  let opts;
  try { opts = parseArgs(argv); } catch (e) { process.stderr.write(`${e.message}\n\n${USAGE}\n`); return 2; }
  if (opts.help) { out(USAGE); return 0; }

  const target = path.resolve(opts.root || root);
  const file = path.join(target, 'config', 'secrets.json');
  const interactive = opts.passcode === null && !env.CLAUDE_DESK_PASSCODE && process.stdin.isTTY && process.stdout.isTTY;
  try {
    // An empty environment variable counts as "not supplied", e.g. CLAUDE_DESK_PASSCODE= npm run setup.
    let passcode = opts.passcode ?? (env.CLAUDE_DESK_PASSCODE || null);
    let generated = false;
    if (interactive) ({ passcode, generated } = await choosePasscode(process.stdout));
    else if (passcode === null) {
      passcode = generatePasscode();
      generated = true;
    }
    const problem = passcodeProblem(passcode);
    if (problem === 'too_short') throw fail(`the passcode must be at least ${MIN_PASSCODE_CHARS} characters`);
    if (problem === 'too_long') throw fail('the passcode must be at most 512 characters');
    if (problem) throw fail('the passcode cannot be empty');

    const previous = readPrevious(file);
    if (previous && !opts.force) {
      out('config/secrets.json already exists, so nothing was changed.');
      out('Start the server with: npm start');
      out('To replace the passcode and sign every device out, re-run with: npm run setup -- --force');
      return 0;
    }
    const secrets = buildSecrets({ passcode, previous: opts.force && previous && typeof previous === 'object' ? previous : null });
    const { status } = writeSecrets(target, secrets, { force: opts.force });
    if (!verifyPasscode(passcode, secrets.passHash)) throw new Error('passcode hash did not verify after writing');

    if (generated) {
      out('');
      out('Your passcode is shown once. Save it now; it cannot be recovered later.');
      out('');
      out(`      ${passcode}`);
      out('');
    }
    out(`${status === 'kept' ? 'Kept' : 'Wrote'} config/secrets.json (readable only by your user).`);
    out('');
    out('Next:');
    out('  1. npm start');
    out(`  2. Open http://127.0.0.1:${secrets.port || 8787} on this computer and sign in with the passcode.`);
    out('  3. To open it from your phone, follow "Use it from your phone" in README.md.');
    return 0;
  } catch (e) {
    if (e.code === 'cancelled' || e.code === 'ABORT_ERR') { process.stderr.write('\nSetup cancelled. Nothing was written.\n'); return 130; }
    process.stderr.write(`Setup failed: ${e.message}\n`);
    return e.code === 'usage' || e.code === 'config' ? 2 : 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
