// Incremental conversation polling.
//
// A live session is polled about twice a second. While a turn streams, only the
// tail of the transcript changes: one assistant bubble grows, one pending tool
// result fills in, or a few messages are appended. Sending the whole projected
// history every time costs hundreds of kilobytes of JSON and tens of
// milliseconds of compression per poll for mostly identical content.
//
// This tracker remembers a cheap fingerprint of every projected message for the
// last few versions of each conversation. A client that says "I already have
// version X" then receives only the messages whose fingerprint differs.
//
// Fingerprints cover everything the browser can observe. Transcript messages
// only ever grow (assistant text appends, a pending tool receives its output)
// or are replaced by a new parsed object (Windows / DeepSeek). Short strings are
// compared exactly; long ones by length plus both ends, which changes on every
// append and on any replacement that alters the head or tail. Inputs and other
// write-once fields are fixed when a message is created. Unknown roles fall back
// to JSON, so a new message shape can never slip through as "unchanged".

const EDGE = 24; // characters kept from each end of a long string

/**
 * Identity of a string's visible content. Short strings are kept whole. Longer
 * ones are described by length, three sampled code units and both ends: every
 * append changes the length, and a same-length rewrite almost always moves the
 * head, the tail or one of the samples.
 */
function shape(value) {
  if (typeof value !== 'string') return '';
  if (value.length <= EDGE * 3) return value;
  const quarter = value.charCodeAt(value.length >> 2), half = value.charCodeAt(value.length >> 1), three = value.charCodeAt((value.length * 3) >> 2);
  return `${value.length}:${quarter},${half},${three}:${value.slice(0, EDGE)}:${value.slice(-EDGE)}`;
}

/** A short value that changes whenever the projected message changes. */
export function messageFingerprint(m) {
  if (!m || typeof m !== 'object') return '';
  switch (m.role) {
    case 'assistant':
      return `a|${m.ts ?? ''}|${m.model ?? ''}|${m.truncated ? 1 : 0}|${m.fullLength ?? ''}|${shape(m.content)}`;
    case 'user':
      return `u|${m.ts ?? ''}|${m.truncated ? 1 : 0}|${m.fullLength ?? ''}|${shape(m.content)}`;
    case 'notice':
      return `n|${m.subtype ?? ''}|${m.ts ?? ''}|${shape(m.content)}`;
    case 'tool': {
      const images = Array.isArray(m.images) ? m.images.map((img) => `${img?.id || ''}.${img?.mime || ''}`).join(',') : '';
      // `input` is fixed when the tool_use record is parsed and never rewritten.
      return `t|${m.id ?? ''}|${m.name ?? ''}|${m.ts ?? ''}|${m.pending ? 1 : 0}|${m.isError ? 1 : 0}|${m.orphan ? 1 : 0}|${m.truncated ? 1 : 0}|${m.fullLength ?? ''}|${shape(m.output)}|${images}`;
    }
    default:
      return JSON.stringify(m);
  }
}

/**
 * Remembers per-conversation message fingerprints for recent versions.
 * One instance can serve every conversation on the desk.
 */
export class PollDeltaTracker {
  constructor({ maxVersions = 8, maxConversations = 64 } = {}) {
    this.maxVersions = maxVersions;
    this.maxConversations = maxConversations;
    this.history = new Map(); // conversation key -> Map(version -> { count, fingerprints })
  }

  _bucket(key) {
    let bucket = this.history.get(key);
    if (!bucket) {
      bucket = new Map();
      this.history.set(key, bucket);
      // Plain insertion order doubles as LRU order: refresh on every touch.
      while (this.history.size > this.maxConversations) this.history.delete(this.history.keys().next().value);
    } else {
      this.history.delete(key);
      this.history.set(key, bucket);
    }
    return bucket;
  }

  /** Record the current projection under `version`. */
  remember(key, version, messages) {
    const bucket = this._bucket(key);
    bucket.delete(version);
    bucket.set(version, { count: messages.length, fingerprints: messages.map(messageFingerprint) });
    while (bucket.size > this.maxVersions) bucket.delete(bucket.keys().next().value);
  }

  /**
   * Record `messages` as `version` and report which indexes changed since
   * `sinceVersion`. Returns an array of changed indexes (possibly empty), or
   * null when the client must receive a complete payload instead.
   */
  changedSince(key, version, messages, sinceVersion) {
    const bucket = this._bucket(key);
    const previous = bucket.get(sinceVersion);
    let changed = null;
    if (previous && sinceVersion !== version && messages.length >= previous.count) {
      changed = [];
      for (let i = 0; i < messages.length; i++) {
        const fingerprint = messageFingerprint(messages[i]);
        if (previous.fingerprints[i] !== fingerprint) changed.push(i);
      }
    }
    bucket.delete(version);
    bucket.set(version, { count: messages.length, fingerprints: messages.map(messageFingerprint) });
    while (bucket.size > this.maxVersions) bucket.delete(bucket.keys().next().value);
    return changed;
  }
}
