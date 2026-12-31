// A small fixed-size worker pool for rebuilding many transcripts in parallel.
//
// Jobs are handed out one at a time (largest first) so a single huge transcript
// cannot leave one worker busy while the others sit idle. Each result is
// { ok: true, meta } or { ok: false, code }. If a worker dies, the pool stops
// and returns whatever finished; the caller rebuilds the rest on the main
// thread, so a pool failure can only cost time, never correctness.
import { Worker } from 'node:worker_threads';

export function rebuildTranscriptsInParallel(jobs, { cacheDir, assetsDir, workers = 2 } = {}) {
  if (!jobs.length) return Promise.resolve(new Map());
  const workerUrl = new URL('./transcript-worker.mjs', import.meta.url);
  return new Promise((resolve, reject) => {
    const queue = [...jobs].sort((a, b) => (b.size || 0) - (a.size || 0));
    const results = new Map();
    const pool = [];
    let next = 0, active = 0, finished = false;

    const stop = () => { for (const entry of pool) { try { entry.worker.terminate(); } catch { /* already gone */ } } };
    const finish = () => { if (finished) return; finished = true; stop(); resolve(results); };
    const assign = (entry) => {
      if (finished) return;
      if (next >= queue.length) { entry.current = null; try { entry.worker.postMessage({ type: 'exit' }); } catch { /* exiting */ } return; }
      const job = queue[next++];
      entry.current = job; active++;
      entry.worker.postMessage({ id: job.id, file: job.file });
    };

    try {
      for (let i = 0; i < workers; i++) {
        const worker = new Worker(workerUrl, { workerData: { cacheDir, assetsDir, workerIndex: i } });
        const entry = { worker, current: null };
        pool.push(entry);
        worker.on('message', (msg) => {
          if (finished || !entry.current || msg?.id !== entry.current.id) return;
          const id = entry.current.id;
          if (msg.type === 'done') results.set(id, { ok: true, meta: msg.meta });
          else if (msg.type === 'error') results.set(id, { ok: false, code: msg.code || 'worker_error' });
          else return;
          active--; entry.current = null;
          assign(entry);
          if (next >= queue.length && active === 0) finish();
        });
        // A fatal worker failure (not a per-file parse error, which is reported as a message).
        worker.on('error', () => finish());
        worker.on('exit', (code) => { if (!finished && code !== 0) finish(); });
        assign(entry);
      }
    } catch (e) {
      stop();
      reject(e);
      return;
    }
    if (!queue.length) finish();
  });
}
