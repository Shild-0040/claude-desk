// Wire protocol shared by the Cloudflare Durable Object and the local connector.
// One WebSocket carries multiplexed HTTP request/response pairs.
//
// Every binary frame starts with [type:1][id:uint32 BE]. Meta frames (AUTH, REQ, RES)
// continue with [metaLen:uint32 BE][meta JSON UTF-8][raw body bytes].
// Text frames "ping"/"pong" are the heartbeat; the Durable Object answers them
// automatically so an idle relay can hibernate.
//
// Small responses travel in a single RES frame (one WebSocket message reaching the
// Durable Object, which keeps free-tier request usage low). Larger responses use
// RES(more:true) + RES_CHUNK… + RES_END.

export const PROTOCOL_VERSION = 1;

export const FRAME = Object.freeze({
  REQ: 0x01,
  RES: 0x02,
  RES_CHUNK: 0x03,
  RES_END: 0x04,
  RES_ERROR: 0x05,
  AUTH: 0x10,
});

/** Responses at or below this many bytes go in one RES frame. */
export const INLINE_LIMIT = 192 * 1024;
/** Maximum raw bytes carried by one frame. */
export const CHUNK_SIZE = 192 * 1024;
/** Largest request body the relay will carry (phone prompts are capped far lower). */
export const MAX_REQUEST_BODY = 512 * 1024;
/** Largest buffered response the relay will carry. */
export const MAX_RESPONSE_BODY = 48 * 1024 * 1024;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

function asBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  throw new TypeError('unsupported frame data');
}

/** Build [type][id][metaLen][meta][body?]. */
export function encodeMetaFrame(type, id, meta, body) {
  const metaBytes = encoder.encode(JSON.stringify(meta));
  const bodyBytes = body ? asBytes(body) : null;
  const out = new Uint8Array(9 + metaBytes.length + (bodyBytes ? bodyBytes.length : 0));
  const view = new DataView(out.buffer);
  out[0] = type;
  view.setUint32(1, id >>> 0, false);
  view.setUint32(5, metaBytes.length, false);
  out.set(metaBytes, 9);
  if (bodyBytes && bodyBytes.length) out.set(bodyBytes, 9 + metaBytes.length);
  return out;
}

/** Build [type][id][payload?]. */
export function encodeFrame(type, id, payload) {
  const body = payload ? asBytes(payload) : null;
  const out = new Uint8Array(5 + (body ? body.length : 0));
  const view = new DataView(out.buffer);
  out[0] = type;
  view.setUint32(1, id >>> 0, false);
  if (body && body.length) out.set(body, 5);
  return out;
}

/**
 * Decode any binary frame. Returns { type, id, payload, meta?, body? }.
 * `payload` is a view into the input; `body` is the trailing raw bytes for meta frames.
 */
export function decodeFrame(data) {
  const bytes = asBytes(data);
  if (bytes.length < 5) throw new Error('short_frame');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const type = bytes[0];
  const id = view.getUint32(1, false);
  const payload = bytes.subarray(5);
  if (type === FRAME.AUTH || type === FRAME.REQ || type === FRAME.RES) {
    if (payload.length < 4) throw new Error('short_meta_frame');
    const pv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    const metaLen = pv.getUint32(0, false);
    if (4 + metaLen > payload.length) throw new Error('bad_meta_length');
    let meta;
    try { meta = JSON.parse(decoder.decode(payload.subarray(4, 4 + metaLen))); } catch { throw new Error('bad_meta_json'); }
    return { type, id, payload, meta, body: payload.subarray(4 + metaLen) };
  }
  return { type, id, payload };
}

export function encodeAuth({ token, role = 'mac', version = PROTOCOL_VERSION, label = '' }) {
  return encodeMetaFrame(FRAME.AUTH, 0, { v: version, token, role, label });
}

/** Split a response into RES/RES_CHUNK/RES_END frames. Returns an array of Uint8Arrays. */
export function encodeResponseFrames(id, meta, body) {
  const bytes = body ? asBytes(body) : new Uint8Array(0);
  const base = { ...meta };
  if (bytes.length <= INLINE_LIMIT) {
    return [encodeMetaFrame(FRAME.RES, id, { ...base, more: false }, bytes)];
  }
  const frames = [];
  let offset = 0;
  frames.push(encodeMetaFrame(FRAME.RES, id, { ...base, more: true }, bytes.subarray(0, CHUNK_SIZE)));
  offset = CHUNK_SIZE;
  while (bytes.length - offset > CHUNK_SIZE) {
    frames.push(encodeFrame(FRAME.RES_CHUNK, id, bytes.subarray(offset, offset + CHUNK_SIZE)));
    offset += CHUNK_SIZE;
  }
  if (offset < bytes.length) frames.push(encodeFrame(FRAME.RES_CHUNK, id, bytes.subarray(offset)));
  frames.push(encodeFrame(FRAME.RES_END, id));
  return frames;
}
