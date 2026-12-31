#!/usr/bin/env node
import { main } from './src/server.mjs';
process.umask(0o077); // cached transcripts and extracted images are private to this account
main().catch((e) => {
  // Only the two configuration errors carry a message; every other failure keeps its short code.
  const hint = e?.code === 'secrets_missing' || e?.code === 'secrets_invalid' ? ` ${e.message}` : '';
  console.error('[claude-desk] fatal:', e?.code || e?.name || 'startup_error', hint);
  process.exit(1);
});
