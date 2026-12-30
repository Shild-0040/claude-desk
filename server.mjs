#!/usr/bin/env node
import { main } from './src/server.mjs';
process.umask(0o077); // cached transcripts and extracted images are private to this account
main().catch((e) => { console.error('[claude-desk] fatal:', e?.code || e?.name || 'startup_error'); process.exit(1); });
