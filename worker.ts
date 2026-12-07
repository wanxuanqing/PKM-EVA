import { handleScanAppraisal, scanWithGemini, type GeminiScannerFn } from './server/appraisal.ts';
import { ScanGuard, type EnvRecord } from './server/guard.ts';

const MAX_REQUEST_BYTES = 16 * 1024 * 1024;

export type WorkerEnv = {
  ASSETS?: { fetch: (input: Request | string) => Promise<Response> };
  GEMINI_API_KEY?: string;
  GEMINI_MODELS?: string;
  GEMINI_MODEL?: string;
  GEMINI_BACKUP_MODEL?: string;
  GEMINI_LITE_MODEL?: string;
  GEMINI_TIMEOUT_MS?: string;
  GEMINI_TOTAL_TIMEOUT_MS?: string;
  SCAN_RATE_LIMIT_PER_MIN?: string;
  SCAN_DAILY_MAX_FRAMES?: string;
  SCAN_MAX_CONCURRENT?: string;
};

function toEnvRecord(env: WorkerEnv): EnvRecord {
  return {
    GEMINI_API_KEY: env.GEMINI_API_KEY,
    GEMINI_MODELS: env.GEMINI_MODELS,
    GEMINI_MODEL: env.GEMINI_MODEL,
    GEMINI_BACKUP_MODEL: env.GEMINI_BACKUP_MODEL,
    GEMINI_LITE_MODEL: env.GEMINI_LITE_MODEL,
    GEMINI_TIMEOUT_MS: env.GEMINI_TIMEOUT_MS,
    GEMINI_TOTAL_TIMEOUT_MS: env.GEMINI_TOTAL_TIMEOUT_MS,
    SCAN_RATE_LIMIT_PER_MIN: env.SCAN_RATE_LIMIT_PER_MIN,
    SCAN_DAILY_MAX_FRAMES: env.SCAN_DAILY_MAX_FRAMES,
    SCAN_MAX_CONCURRENT: env.SCAN_MAX_CONCURRENT,
  };
}

function jsonResponse(
  body: unknown,
  status: number,
  extraHeaders?: Record<string, string>,
): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'DENY',
    ...extraHeaders,
  });
  return new Response(JSON.stringify(body), { status, headers });
}

async function readBoundedText(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false; status: 400 | 413; error: string }> {
  const contentLength = Number.parseInt(request.headers.get('content-length') ?? '', 10);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return { ok: false, status: 413, error: 'Scan payload exceeds the 16 MB request limit.' };
  }
  if (!request.body) {
    return { ok: true, text: '' };
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, status: 413, error: 'Scan payload exceeds the 16 MB request limit.' };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400, error: 'Could not read request body.' };
  }
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(merged) };
}

export function createWorkerHandler(options?: {
  scanner?: (
    frames: Parameters<GeminiScannerFn>[0],
    env: EnvRecord,
    scanOptions?: { signal?: AbortSignal },
  ) => ReturnType<GeminiScannerFn>;
  guard?: ScanGuard;
}) {
  let sharedGuard: ScanGuard | undefined = options?.guard;
  const modelCooldowns = new Map<string, number>();

  return {
    async fetch(request: Request, env: WorkerEnv = {}): Promise<Response> {
      const url = new URL(request.url);
      const envRecord = toEnvRecord(env);

      if (url.pathname === '/api/health') {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          return jsonResponse({ error: 'Method not allowed.' }, 405, { Allow: 'GET, HEAD' });
        }
        return jsonResponse(
          {
            ok: true,
            mode: 'cloudflare-worker',
            scannerConfigured: Boolean(envRecord.GEMINI_API_KEY?.trim()),
          },
          200,
        );
      }

      if (url.pathname === '/api/scan-appraisal') {
        if (request.method !== 'POST') {
          return jsonResponse({ error: 'Method not allowed.' }, 405, { Allow: 'POST' });
        }

        const raw = await readBoundedText(request, MAX_REQUEST_BYTES);
        if (!raw.ok) {
          return jsonResponse({ error: raw.error }, raw.status);
        }

        let body: unknown;
        try {
          body = JSON.parse(raw.text);
        } catch {
          return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
        }

        const guard = (sharedGuard ??= new ScanGuard(undefined, envRecord));
        const ip =
          request.headers.get('cf-connecting-ip') ||
          request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
          'unknown';
        const scanner: GeminiScannerFn = options?.scanner
          ? (frames, scanOptions) => options.scanner!(frames, envRecord, scanOptions)
          : (frames, scanOptions) =>
              scanWithGemini(frames, envRecord, { ...scanOptions, modelCooldowns });

        const result = await handleScanAppraisal(body, scanner, {
          ip,
          guard,
          signal: request.signal,
        });
        const extraHeaders =
          result.retryAfterSec !== undefined
            ? { 'Retry-After': String(result.retryAfterSec) }
            : undefined;
        return jsonResponse(result.body, result.status, extraHeaders);
      }

      if (url.pathname.startsWith('/api/')) {
        return jsonResponse({ error: 'API endpoint not found.' }, 404);
      }

      if (env.ASSETS) {
        return env.ASSETS.fetch(request);
      }
      return new Response('Not found', { status: 404 });
    },
  };
}

export default createWorkerHandler();
