// Wire encoding for JSON API responses.
//
// zstd is roughly ten times faster than gzip at this payload size and yields a
// smaller body. It is only used when the client advertises support, so older
// browsers and tools keep receiving gzip (compressed off the main thread).
import zlib from 'node:zlib';
import { promisify } from 'node:util';

const gzipAsync = promisify(zlib.gzip);

export const COMPRESSION_THRESHOLD = 1024;
export const ZSTD_LEVEL = 3;
export const hasZstd = typeof zlib.zstdCompressSync === 'function';

/** Pick a Content-Encoding from an Accept-Encoding header. Null means "send plain". */
export function negotiateEncoding(header) {
  const accepted = new Set();
  for (const part of String(header || '').toLowerCase().split(',')) {
    const [name, ...params] = part.split(';').map((s) => s.trim());
    if (!name) continue;
    const q = params.find((p) => p.startsWith('q='));
    if (q && Number(q.slice(2)) === 0) continue;
    accepted.add(name);
  }
  if (hasZstd && accepted.has('zstd')) return 'zstd';
  if (accepted.has('gzip')) return 'gzip';
  return null;
}

async function compress(buf, encoding) {
  if (encoding === 'zstd') {
    return zlib.zstdCompressSync(buf, { params: { [zlib.constants.ZSTD_c_compressionLevel]: ZSTD_LEVEL } });
  }
  return gzipAsync(buf, { level: 5 });
}

/**
 * Serialise `obj` as a JSON response and compress it when the client accepts an
 * encoding we speak. Compression failures fall back to plain JSON rather than
 * failing the request. Never mutates `obj`.
 */
export async function encodeJson(req, obj) {
  const json = Buffer.from(JSON.stringify(obj));
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Vary': 'Accept-Encoding',
  };
  let body = json;
  if (json.length > COMPRESSION_THRESHOLD) {
    const encoding = negotiateEncoding(req.headers['accept-encoding']);
    if (encoding) {
      try {
        body = await compress(json, encoding);
        headers['Content-Encoding'] = encoding;
      } catch { body = json; /* plain JSON is always a valid response */ }
    }
  }
  headers['Content-Length'] = body.length;
  return { headers, body };
}
