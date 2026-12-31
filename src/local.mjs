// Read Claude Code's on-disk JSONL transcripts and turn them into one
// display-neutral shape shared with the Windows bridge.
//
// This module is read-only with respect to ~/.claude. Extracted tool-result
// images are written to the app's own asset directory.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import crypto from 'node:crypto';

export const FORMAT_VERSION = 3;
const MIME_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

function toEpoch(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value) {
    const n = Date.parse(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/** Store one base64 image in our asset directory, content-addressed. */
export function saveBase64Asset(data, mime, assetsDir) {
  if (!assetsDir || typeof data !== 'string' || !data) return null;
  const ext = MIME_EXT[mime];
  if (!ext) return null;
  let buf;
  try { buf = Buffer.from(data, 'base64'); } catch { return null; }
  if (!buf.length) return null;
  const id = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 24);
  const dest = path.join(assetsDir, `${id}.${ext}`);
  if (!fs.existsSync(dest)) {
    fs.mkdirSync(assetsDir, { recursive: true, mode: 0o700 });
    // Unique per call: parallel rebuild workers share one pid and may extract the same image at once.
    const tmp = `${dest}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, buf, { mode: 0o600 });
    fs.renameSync(tmp, dest);
  }
  return { id, mime };
}

/** Find an extracted asset on disk by its content id. */
export function locateAsset(assetsDir, id) {
  if (!/^[a-f0-9]{24}$/.test(id)) return null;
  for (const [mime, ext] of Object.entries(MIME_EXT)) {
    const p = path.join(assetsDir, `${id}.${ext}`);
    if (fs.existsSync(p)) return { path: p, mime };
  }
  return null;
}

/** Flatten tool_result content (string or content-block array). */
function readToolResult(block, assetsDir) {
  const images = [];
  if (typeof block.content === 'string') return { output: block.content, images };
  if (Array.isArray(block.content)) {
    const parts = [];
    for (const item of block.content) {
      if (!item || typeof item !== 'object') continue;
      if (item.type === 'text' && typeof item.text === 'string') parts.push(item.text);
      else if (item.type === 'image' && item.source?.type === 'base64') {
        const asset = saveBase64Asset(item.source.data, item.source.media_type, assetsDir);
        if (asset) images.push(asset);
      } else if (item.type === 'tool_reference' && item.tool_name) {
        parts.push(`[tool reference: ${item.tool_name}]`);
      }
    }
    return { output: parts.join('\n'), images };
  }
  if (block.content && typeof block.content === 'object') {
    try { return { output: JSON.stringify(block.content, null, 2), images }; }
    catch { return { output: String(block.content), images }; }
  }
  return { output: '', images };
}

function classifyNotice(o, text) {
  const trimmed = text.trimStart();
  if (o.isCompactSummary || /^This session is being continued from a previous conversation/i.test(trimmed)) return 'compact';
  if (trimmed.startsWith('[Request interrupted by user')) return 'interrupt';
  if (o.origin?.kind === 'task-notification' || trimmed.startsWith('<task-notification>')) return 'task';
  if (/^<(command-name|command-message|local-command-stdout|local-command-caveat|local-command-stderr)/.test(trimmed)) return 'command';
  return null;
}

/** Make a short, human-readable fallback title from the first prompt. */
export function fallbackTitle(prompt) {
  if (!prompt) return '未命名会话';
  let s = String(prompt).replace(/\r/g, '');
  // Pasted terminal transcripts begin with tags and shell noise; prefer the
  // first prose-looking line when possible.
  const stripped = s.replace(/<\/?[a-z][^>]*>/gi, ' ').replace(/```[\s\S]*?```/g, ' ');
  const lines = stripped.split('\n').map(l => l.replace(/^[#>*\-\s]+/, '').trim()).filter(Boolean);
  s = (lines[0] || stripped).replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*_`~]/g, '').replace(/\s+/g, ' ').trim();
  if (!s) return '未命名会话';
  const chars = Array.from(s);
  return chars.length > 30 ? chars.slice(0, 30).join('').trimEnd() + '…' : s;
}

/**
 * Parse one transcript file. Only conversational record kinds are decoded;
 * large telemetry records (api-request-blob, snapshots, …) are skipped.
 */
export class TranscriptAccumulator {
  constructor({ assetsDir = null } = {}) {
  const messages = [];
  const toolById = new Map();
  const assistantByMsg = new Map();
  const seenAssistantRecord = new Set();
  const modelCounts = new Map();
  let lastModel = null;
  let titleCandidate = null;
  let firstPrompt = null;
  let firstTs = null;
  let lastTs = null;
  let firstCwd = null;
  let lastCwd = null;
  let versionCli = null;
  let badLines = 0;
  let parsedLines = 0;
  let humanPrompts = 0, sdkPrompts = 0, compactCount = 0;

  const touchTs = (ts) => {
    if (ts == null) return;
    if (firstTs == null || ts < firstTs) firstTs = ts;
    if (lastTs == null || ts > lastTs) lastTs = ts;
  };

  const addNotice = (subtype, content, ts) => {
    messages.push({ role: 'notice', subtype, content: String(content ?? ''), ts: ts ?? null });
    touchTs(ts);
  };

  /** Feed one JSONL line. State is append-only across calls; a trailing record may
   *  still be completed by a later appended line (assistant parts, tool results). */
  this.pushLine = (line) => {
    if (!line) return;
    // Fast reject: every conversational record mentions one of these types.
    if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"') && !line.includes('"type":"ai-title"')) return;
    let o;
    try { o = JSON.parse(line); } catch { badLines++; return; }
    parsedLines++;
    const ts = toEpoch(o.timestamp);
    if (o.cwd) { if (!firstCwd) firstCwd = o.cwd; lastCwd = o.cwd; }
    if (o.version) versionCli = o.version;

    if (o.type === 'ai-title') {
      if (typeof o.aiTitle === 'string' && o.aiTitle.trim()) titleCandidate = o.aiTitle.trim();
      return;
    }

    if (o.type === 'user') {
      const content = o.message?.content;
      if (typeof content === 'string') {
        if (o.isMeta) return;
        const text = content;
        if (!text.trim()) return;
        const notice = classifyNotice(o, text);
        if (notice) {
          if (notice === 'compact') compactCount++;
          addNotice(notice, text, ts);
          return;
        }
        messages.push({ role: 'user', content: text, ts: ts ?? null });
        touchTs(ts);
        if (firstPrompt == null) firstPrompt = text;
        if (o.promptSource === 'sdk' || o.origin?.kind === 'sdk') sdkPrompts++;
        else humanPrompts++;
        return;
      }
      if (Array.isArray(content)) {
        for (const b of content) {
          if (!b || typeof b !== 'object') continue;
          if (b.type === 'tool_result') {
            const toolId = b.tool_use_id || `orphan-${messages.length}`;
            const { output, images } = readToolResult(b, assetsDir);
            let tool = toolById.get(toolId);
            if (!tool) {
              tool = { role: 'tool', id: toolId, name: 'Tool', input: null, output: '', images: [], isError: false, pending: true, ts: ts ?? null, orphan: true };
              toolById.set(toolId, tool);
              messages.push(tool);
            }
            // The first result wins if a line is replayed.
            if (tool.pending) {
              tool.output = output;
              tool.images = images;
              tool.isError = !!b.is_error;
              tool.pending = false;
              if (ts != null) tool.ts = ts;
            }
            touchTs(ts);
          } else if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
            if (o.isMeta) continue;
            const notice = classifyNotice(o, b.text);
            if (notice) addNotice(notice, b.text, ts);
            else {
              messages.push({ role: 'user', content: b.text, ts: ts ?? null });
              if (firstPrompt == null) firstPrompt = b.text;
              humanPrompts++;
              touchTs(ts);
            }
          }
        }
      }
      return;
    }

    if (o.type === 'assistant') {
      if (o.uuid) {
        if (seenAssistantRecord.has(o.uuid)) return;
        seenAssistantRecord.add(o.uuid);
      }
      const msg = o.message || {};
      const mid = msg.id || o.uuid || `line-${parsedLines}`;
      const model = typeof msg.model === 'string' ? msg.model : null;
      if (model && model !== '<synthetic>') { modelCounts.set(model, (modelCounts.get(model) || 0) + 1); lastModel = model; }
      const blocks = Array.isArray(msg.content) ? msg.content : [];
      for (const b of blocks) {
        if (!b || typeof b !== 'object') continue;
        if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
          let entry = assistantByMsg.get(mid);
          if (!entry) {
            const item = { role: 'assistant', content: b.text, ts: ts ?? null, model: model || null };
            entry = { item, parts: new Set([b.text]) };
            assistantByMsg.set(mid, entry);
            messages.push(item);
          } else if (!entry.parts.has(b.text)) {
            entry.parts.add(b.text);
            entry.item.content += (entry.item.content.endsWith('\n') ? '' : '\n') + b.text;
            if (entry.item.ts == null) entry.item.ts = ts ?? null;
          }
          touchTs(ts);
        } else if (b.type === 'tool_use') {
          const toolId = b.id || `${mid}:${toolById.size}`;
          if (toolById.has(toolId)) continue;
          const tool = {
            role: 'tool', id: toolId, name: b.name || 'tool', input: b.input ?? null,
            output: '', images: [], isError: false, pending: true, ts: ts ?? null,
          };
          toolById.set(toolId, tool);
          messages.push(tool);
          touchTs(ts);
        }
        // thinking / redacted_thinking are intentionally not projected.
      }
    }
  };

  /** Build the public projection from the accumulated state. Cheap: no file I/O. */
  this.finish = ({ id, st, registry = null }) => {
  // Attach any still-unpaired tools' real timestamps already set. Pending flag
  // remains true so the UI can show "等待输出".
  const stats = { turns: humanPrompts + sdkPrompts, replies: 0, tools: 0, notices: 0 };
  for (const m of messages) {
    if (m.role === 'assistant') stats.replies++;
    else if (m.role === 'tool') stats.tools++;
    else if (m.role === 'notice') stats.notices++;
  }
  // Last non-synthetic model is a better "current model" hint than a frequency vote.
  // Tool-only assistant records (for example a pending AskUserQuestion) carry the model too,
  // even though they produce no assistant text bubble in the projection.
  let model = lastModel;
  if (!model) for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'assistant' && messages[i].model && messages[i].model !== '<synthetic>') { model = messages[i].model; break; }
  }
  const cwd = registry?.cwd || firstCwd || lastCwd || null;
  const rawTitle = titleCandidate || registry?.name || fallbackTitle(firstPrompt);
  const updatedAt = Math.round(st.mtimeMs ?? st.mtime ?? Date.now());
  const startedAt = registry?.startedAt ?? firstTs ?? null;
  const automated = stats.turns > 0 && sdkPrompts === stats.turns && humanPrompts === 0;

  const conv = {
    format: FORMAT_VERSION,
    id,
    source: 'mac',
    kind: 'cc',
    device: 'mac',
    title: rawTitle,
    cwd,
    updatedAt,
    createdAt: startedAt,
    firstMessageAt: firstTs,
    lastMessageAt: lastTs,
    model,
    models: [...modelCounts.keys()],
    automated,
    stats,
    transcriptVersion: versionCli,
    messages,
  };
  const meta = {
    format: FORMAT_VERSION,
    key: `mac:${id}`,
    id,
    source: 'mac',
    kind: 'cc',
    device: 'mac',
    title: rawTitle,
    cwd,
    project: cwd,
    updatedAt,
    createdAt: startedAt,
    lastMessageAt: lastTs,
    model,
    automated,
    stats,
    version: `${st.size}:${updatedAt}`,
    sizeBytes: st.size,
    transcriptVersion: versionCli,
  };
    return { conv, meta, diagnostics: { badLines, compactCount, parsedLines } };
  };

  // Expose a few read-only counters so the vault can verify that a tail update
  // really continued the same logical projection (used by diagnostics/tests).
  this.snapshotInfo = () => ({ messages: messages.length, parsedLines, badLines });
  }
}

async function readWholeTranscript(filePath, acc) {
  const rl = readline.createInterface({ input: fs.createReadStream(filePath), crlfDelay: Infinity });
  for await (const line of rl) acc.pushLine(line);
}

/**
 * Parse one transcript file. Only conversational record kinds are decoded;
 * large telemetry records (api-request-blob, snapshots, …) are skipped.
 */
export async function normalizeTranscript(filePath, { assetsDir = null, stat = null, registry = null } = {}) {
  const st = stat || fs.statSync(filePath);
  const id = path.basename(filePath, '.jsonl');
  const acc = new TranscriptAccumulator({ assetsDir });
  await readWholeTranscript(filePath, acc);
  return acc.finish({ id, st, registry });
}

// ── incremental tail ────────────────────────────────────────────────────────
// Claude Code appends JSONL records while a turn runs. Re-reading a 17 MB
// transcript for every newly appended line is wasted work, so a rebuilt file
// keeps its accumulator and a byte cursor. A later refresh only verifies that
// the consumed prefix is still there and feeds the newly appended bytes.
// Anything other than a plain append (truncate, rewrite, rotate, an earlier
// unterminated record, or a changed anchor) falls back to a full rebuild.
const ANCHOR_BYTES = 1024;
const MAX_TAIL_CHUNK = 32 * 1024 * 1024;

function readExact(fd, buffer, position) {
  let done = 0;
  while (done < buffer.length) {
    const n = fs.readSync(fd, buffer, done, buffer.length - done, position + done);
    if (n <= 0) break;
    done += n;
  }
  return done;
}

function anchor(fd, position, length) {
  const n = Math.max(0, Math.min(ANCHOR_BYTES, length));
  if (!n) return '';
  const buf = Buffer.allocUnsafe(n);
  if (readExact(fd, buf, position) !== n) throw new Error('short_read');
  return crypto.createHash('sha256').update(buf).digest('base64');
}

function anchorsAt(fd, offset) {
  const n = Math.min(ANCHOR_BYTES, offset);
  return `${anchor(fd, 0, offset)}:${anchor(fd, offset - n, offset)}`;
}

export class TranscriptCursor {
  constructor(filePath, { assetsDir = null } = {}) {
    this.filePath = filePath;
    this.assetsDir = assetsDir;
    this.acc = null;
    this.ino = null;
    this.dev = null;
    this.offset = -1;
    this.anchors = null;
    this.bytesRead = 0;
  }

  /** True when `st` describes a regular file that only grew beyond our cursor. */
  looksAppendable(st) {
    return !!this.acc && this.offset >= 0 && st && st.ino === this.ino && st.dev === this.dev && st.size > this.offset && st.size - this.offset <= MAX_TAIL_CHUNK;
  }

  /** Consume the appended complete lines. Returns a fresh projection, or null when a full rebuild is required. */
  tryAppend(st) {
    if (!this.looksAppendable(st)) return null;
    let fd;
    try { fd = fs.openSync(this.filePath, 'r'); } catch { return null; }
    try {
      const before = fs.fstatSync(fd);
      if (before.ino !== this.ino || before.dev !== this.dev || before.size < st.size) return null;
      // Rewriting a larger file in place keeps inode and size monotonic; the
      // anchors make that case fall back to the source-of-truth rebuild.
      if (anchorsAt(fd, this.offset) !== this.anchors) return null;
      const len = st.size - this.offset;
      const buf = Buffer.allocUnsafe(len);
      if (readExact(fd, buf, this.offset) !== len) return null;
      this.bytesRead += len;
      let start = 0, at;
      while ((at = buf.indexOf(0x0a, start)) !== -1) {
        let end = at;
        if (end > start && buf[end - 1] === 0x0d) end--;
        this.acc.pushLine(buf.toString('utf8', start, end));
        start = at + 1;
      }
      // Only whole lines advance the cursor. A half-written trailing line is
      // left for the next refresh, so it can never be projected twice or lost.
      if (start > 0) {
        this.offset += start;
        this.anchors = anchorsAt(fd, this.offset);
      }
      const id = path.basename(this.filePath, '.jsonl');
      return this.acc.finish({ id, st });
    } catch { return null; } finally { try { fs.closeSync(fd); } catch {} }
  }

  get pendingBytes() { return this.offset >= 0 ? Math.max(0, (this.lastSize || this.offset) - this.offset) : 0; }
}

/** Full parse that also returns a reusable cursor when the file is safely tail-readable. */
export async function rebuildTranscriptCursor(filePath, { assetsDir = null, stat = null } = {}) {
  const st = stat || fs.statSync(filePath);
  const id = path.basename(filePath, '.jsonl');
  const acc = new TranscriptAccumulator({ assetsDir });
  await readWholeTranscript(filePath, acc);
  const result = acc.finish({ id, st });
  const cursor = new TranscriptCursor(filePath, { assetsDir });
  cursor.acc = acc;
  cursor.bytesRead = st.size;
  try {
    const fd = fs.openSync(filePath, 'r');
    try {
      const after = fs.fstatSync(fd);
      let complete = st.size === 0;
      if (st.size > 0) {
        const last = Buffer.allocUnsafe(1);
        complete = fs.readSync(fd, last, 0, 1, st.size - 1) === 1 && last[0] === 0x0a;
      }
      if (after.ino === st.ino && after.dev === st.dev && after.size === st.size && complete) {
        cursor.ino = st.ino; cursor.dev = st.dev; cursor.offset = st.size; cursor.anchors = anchorsAt(fd, st.size);
      }
    } finally { fs.closeSync(fd); }
  } catch { /* cursor stays non-appendable; the full result is still valid */ }
  return { cursor, result };
}
