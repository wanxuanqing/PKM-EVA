import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APPRAISAL_SYSTEM_INSTRUCTION,
  handleScanAppraisal,
  resolveGeminiModels,
  runWithModelFallback,
  scanWithGemini,
  validateScanFrames,
  type GeminiScannerFn,
} from './server/appraisal.ts';
import { createCompressionMiddleware, selectCompressionEncoding } from './server/compression.ts';
import {
  ScanGuard,
  withTimeout,
  type ScanGuardAcquireResult,
  type ScanGuardOptions,
} from './server/guard.ts';

export {
  APPRAISAL_SYSTEM_INSTRUCTION,
  createCompressionMiddleware,
  handleScanAppraisal,
  resolveGeminiModels,
  runWithModelFallback,
  ScanGuard,
  selectCompressionEncoding,
  validateScanFrames,
  withTimeout,
  type GeminiScannerFn,
  type ScanGuardAcquireResult,
  type ScanGuardOptions,
};

const __dirname = dirname(fileURLToPath(import.meta.url));
const DIST_DIR = resolve(__dirname, 'dist');
const DIST_INDEX = resolve(DIST_DIR, 'index.html');

export const PRODUCTION_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://raw.githubusercontent.com/PokeAPI/sprites/",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join('; ');

function parseTrustProxyEnv(): boolean | number {
  const raw = process.env.TRUST_PROXY?.trim().toLowerCase();
  if (raw === 'false' || raw === '0') return false;
  if (raw === 'true') return true;
  if (raw) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 1;
}

export async function createServerApp(options?: {
  mode?: 'development' | 'production' | 'api-only';
  scanner?: GeminiScannerFn;
  guard?: ScanGuard;
}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', parseTrustProxyEnv());

  const inferredMode =
    options?.mode ??
    (process.env.NODE_ENV === 'production'
      ? 'production'
      : process.env.NODE_ENV === 'development'
        ? 'development'
        : process.execArgv.some((arg) => arg.includes('tsx')) || !existsSync(DIST_INDEX)
          ? 'development'
          : 'production');

  // Mirror public/_headers security headers in Express responses.
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    if (inferredMode === 'production') {
      res.setHeader('Content-Security-Policy', PRODUCTION_CSP);
    }
    next();
  });

  app.use(createCompressionMiddleware());

  const modelCooldowns = new Map<string, number>();
  const scanner: GeminiScannerFn =
    options?.scanner ??
    ((frames, scanOptions) =>
      scanWithGemini(frames, undefined, { ...scanOptions, modelCooldowns }));
  const guard = options?.guard ?? new ScanGuard();

  app.get('/api/health', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      ok: true,
      mode: inferredMode,
      scannerConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    });
  });

  app.post(
    '/api/scan-appraisal',
    express.json({ limit: '16mb' }),
    async (req: Request, res: Response) => {
      const ip = req.ip || req.socket.remoteAddress || 'unknown';
      const abortController = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) {
          abortController.abort();
        }
      };
      res.on('close', onClose);
      try {
        const result = await handleScanAppraisal(req.body, scanner, {
          ip,
          guard,
          signal: abortController.signal,
        });
        if (res.writableEnded || res.destroyed) return;
        if (result.retryAfterSec !== undefined) {
          res.setHeader('Retry-After', String(result.retryAfterSec));
        }
        res.status(result.status).json(result.body);
      } finally {
        res.off('close', onClose);
      }
    },
  );

  // Return JSON errors for malformed JSON or oversized payloads on /api routes.
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (!req.path.startsWith('/api/')) {
      next(err);
      return;
    }
    const typed = err as { status?: number; type?: string; message?: string };
    if (typed?.type === 'entity.too.large' || typed?.status === 413) {
      res.status(413).json({ error: 'Scan payload exceeds the 16 MB request limit.' });
      return;
    }
    if (typed?.status === 400) {
      res.status(400).json({ error: typed.message || 'Invalid JSON request body.' });
      return;
    }
    next(err);
  });

  if (inferredMode === 'development') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (inferredMode === 'production') {
    app.use(
      express.static(DIST_DIR, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('sw.js') || filePath.endsWith('index.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          } else if (
            filePath.includes(`${resolve(DIST_DIR, 'assets')}`) ||
            filePath.includes(`${resolve(DIST_DIR, 'data')}`)
          ) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      }),
    );
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method !== 'GET' || req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(DIST_INDEX);
    });
  }

  return app;
}

const isMain =
  Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const port = Number(process.env.PORT) || 3000;
  const host = '0.0.0.0';
  const app = await createServerApp();
  const server = app.listen(port, host, () => {
    console.log(`PKM-EVA server listening on http://${host}:${port}`);
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[PKM-EVA] Received ${signal}; shutting down gracefully...`);
    const forceTimer = setTimeout(() => {
      console.error('[PKM-EVA] Graceful shutdown timed out; forcing exit.');
      process.exit(1);
    }, 10_000);
    forceTimer.unref();
    server.close((err) => {
      clearTimeout(forceTimer);
      process.exit(err ? 1 : 0);
    });
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}
