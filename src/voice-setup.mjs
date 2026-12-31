// Wires the voice service to its on-disk inbox and optional config/voice.json.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { VoiceInbox } from './voice-inbox.mjs';
import { VoiceService } from './voice.mjs';

/** Optional overrides live in config/voice.json (git-ignored); sensible defaults work without it. */
export function loadVoiceConfig(root, logger = null) {
  const file = path.join(root, 'config', 'voice.json');
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (e) { if (e.code === 'ENOENT') return {}; logger?.('config/voice.json unreadable; using defaults'); return {}; }
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch { /* fall through to the warning */ }
  logger?.('config/voice.json is not a JSON object; using defaults');
  return {};
}

export function createVoice({ root, dataDir, voiceDir = null, config = null, logger = null } = {}) {
  let dir = voiceDir || process.env.CD_VOICE_DIR || path.join(dataDir || path.join(root, 'data'), 'voice');
  if (dir === '~') dir = os.homedir();
  else if (dir.startsWith('~/')) dir = path.join(os.homedir(), dir.slice(2));
  const inbox = new VoiceInbox({ dir, logger });
  return new VoiceService({ inbox, config: config || loadVoiceConfig(root, logger), logger });
}
