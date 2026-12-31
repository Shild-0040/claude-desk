// Worker-thread side of the cold-start parse pool.
//
// Reads one transcript, projects it exactly like a main-thread rebuild and writes
// the two cache files (body first, metadata last) before reporting only the small
// metadata object back. Message bodies never cross the thread boundary, which
// keeps structured-clone cost and main-thread memory low; the owner opens them
// lazily from disk when needed.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parentPort, workerData } from 'node:worker_threads';
import { FORMAT_VERSION, rebuildTranscriptCursor } from './local.mjs';

function atomicWrite(dest, data) {
  fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
  const tmp = `${dest}.${process.pid}.${workerData.workerIndex}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, dest);
}

async function rebuild(job) {
  const { result } = await rebuildTranscriptCursor(job.file, { assetsDir: workerData.assetsDir });
  const { conv, meta } = result;
  const base = { ...meta };
  delete base.live; delete base.status; delete base.pid; delete base.name;
  // Same commit order as LocalVault._writeCache: metadata.version is the marker.
  atomicWrite(path.join(workerData.cacheDir, `${job.id}.json`), JSON.stringify({ format: FORMAT_VERSION, id: job.id, messages: conv.messages }));
  atomicWrite(path.join(workerData.cacheDir, `${job.id}.meta.json`), JSON.stringify(base));
  return base;
}

parentPort.on('message', async (job) => {
  if (job?.type === 'exit') { process.exit(0); }
  try {
    const meta = await rebuild(job);
    parentPort.postMessage({ type: 'done', id: job.id, meta });
  } catch (e) {
    parentPort.postMessage({ type: 'error', id: job.id, code: String(e?.code || e?.name || 'error') });
  }
});
