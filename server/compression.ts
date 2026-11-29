import type { NextFunction, Request, Response } from 'express';
import type { Transform } from 'node:stream';
import { constants as zlibConstants, createBrotliCompress, createGzip } from 'node:zlib';

const COMPRESSION_MIN_BYTES = 1024;
const COMPRESSIBLE_CONTENT_TYPE =
  /^(text\/|application\/(json|javascript|manifest\+json|xml|wasm)|image\/svg\+xml)/i;

export function selectCompressionEncoding(
  acceptEncoding: string | string[] | undefined,
): 'br' | 'gzip' | null {
  const raw = Array.isArray(acceptEncoding) ? acceptEncoding.join(',') : (acceptEncoding ?? '');
  if (!raw.trim()) return null;
  let brQ = -1;
  let gzipQ = -1;
  let starQ = -1;
  for (const part of raw.split(',')) {
    const [namePart, ...params] = part.trim().toLowerCase().split(';');
    const name = namePart.trim();
    if (!name) continue;
    let q = 1;
    for (const p of params) {
      const [k, v] = p.trim().split('=');
      if (k === 'q' && v !== undefined) {
        const parsed = Number(v);
        q = Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : 0;
      }
    }
    if (name === 'br') brQ = q;
    else if (name === 'gzip') gzipQ = q;
    else if (name === '*') starQ = q;
  }
  const effBr = brQ >= 0 ? brQ : starQ > 0 ? starQ : 0;
  const effGzip = gzipQ >= 0 ? gzipQ : starQ > 0 ? starQ : 0;
  if (effBr <= 0 && effGzip <= 0) return null;
  return effBr >= effGzip ? 'br' : 'gzip';
}

export function createCompressionMiddleware() {
  return function compressionMiddleware(req: Request, res: Response, next: NextFunction) {
    if ((req.method !== 'GET' && req.method !== 'POST') || req.headers.range) {
      next();
      return;
    }

    const encoding = selectCompressionEncoding(req.headers['accept-encoding']);
    const rawWrite = res.write.bind(res) as (...args: unknown[]) => boolean;
    const rawEnd = res.end.bind(res) as (...args: unknown[]) => Response;
    const endCallbacks: Array<() => void> = [];
    let decided = false;
    let compressor: Transform | null = null;

    const decide = (firstChunk: unknown, isEnd: boolean): Transform | null => {
      if (decided) return compressor;
      decided = true;
      if (res.headersSent || res.getHeader('Content-Encoding')) return null;
      if (
        res.statusCode < 200 ||
        res.statusCode >= 300 ||
        res.statusCode === 204 ||
        res.statusCode === 206
      ) {
        return null;
      }

      const contentType = String(res.getHeader('Content-Type') ?? '');
      if (!COMPRESSIBLE_CONTENT_TYPE.test(contentType)) return null;
      res.vary('Accept-Encoding');
      if (!encoding) return null;

      const rawLength = res.getHeader('Content-Length');
      const headerLength = rawLength !== undefined ? Number(rawLength) : Number.NaN;
      if (Number.isFinite(headerLength) && headerLength < COMPRESSION_MIN_BYTES) {
        return null;
      }
      if (isEnd && !Number.isFinite(headerLength)) {
        const chunkBytes =
          typeof firstChunk === 'string'
            ? Buffer.byteLength(firstChunk)
            : firstChunk instanceof Uint8Array
              ? firstChunk.byteLength
              : 0;
        if (chunkBytes < COMPRESSION_MIN_BYTES) return null;
      }

      res.removeHeader('Content-Length');
      const etag = res.getHeader('ETag');
      if (typeof etag === 'string' && !etag.startsWith('W/')) {
        res.setHeader('ETag', `W/${etag}`);
      }
      res.setHeader('Content-Encoding', encoding);

      const stream: Transform =
        encoding === 'br'
          ? createBrotliCompress({
              params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 },
            })
          : createGzip({ level: 6 });

      let socketBackpressure = false;
      stream.on('data', (compressedChunk: Buffer) => {
        if (!rawWrite(compressedChunk)) {
          socketBackpressure = true;
          stream.pause();
        }
      });
      stream.on('drain', () => {
        if (!socketBackpressure) {
          res.emit('drain');
        }
      });
      res.on('drain', () => {
        if (socketBackpressure) {
          socketBackpressure = false;
          stream.resume();
        }
      });
      stream.on('end', () => {
        rawEnd(() => {
          for (const fn of endCallbacks) fn();
        });
      });
      stream.on('error', () => {
        res.destroy();
      });
      res.on('close', () => {
        if (!res.writableEnded) stream.destroy();
      });

      compressor = stream;
      return compressor;
    };

    res.write = function compressedWrite(
      chunk: unknown,
      encodingOrCb?: BufferEncoding | ((error?: Error | null) => void),
      cb?: (error?: Error | null) => void,
    ): boolean {
      const stream = decide(chunk, false);
      if (!stream) {
        if (typeof encodingOrCb === 'function') return rawWrite(chunk, encodingOrCb);
        if (encodingOrCb !== undefined) return rawWrite(chunk, encodingOrCb, cb);
        return rawWrite(chunk);
      }
      if (typeof encodingOrCb === 'function') return stream.write(chunk, encodingOrCb);
      if (encodingOrCb !== undefined) return stream.write(chunk, encodingOrCb, cb);
      return stream.write(chunk);
    } as typeof res.write;

    res.end = function compressedEnd(
      chunkOrCb?: unknown,
      encodingOrCb?: BufferEncoding | (() => void),
      cb?: () => void,
    ): Response {
      const hasChunk = chunkOrCb !== undefined && typeof chunkOrCb !== 'function';
      const stream = decide(hasChunk ? chunkOrCb : undefined, true);
      if (!stream) {
        if (typeof chunkOrCb === 'function') return rawEnd(chunkOrCb);
        if (typeof encodingOrCb === 'function') return rawEnd(chunkOrCb, encodingOrCb);
        if (encodingOrCb !== undefined) return rawEnd(chunkOrCb, encodingOrCb, cb);
        if (hasChunk) return rawEnd(chunkOrCb);
        return rawEnd();
      }
      const doneCb =
        typeof chunkOrCb === 'function'
          ? (chunkOrCb as () => void)
          : typeof encodingOrCb === 'function'
            ? encodingOrCb
            : cb;
      if (doneCb) endCallbacks.push(doneCb);
      if (hasChunk) {
        if (typeof encodingOrCb === 'string') {
          stream.end(chunkOrCb, encodingOrCb);
        } else {
          stream.end(chunkOrCb);
        }
      } else {
        stream.end();
      }
      return res;
    } as typeof res.end;

    next();
  };
}
