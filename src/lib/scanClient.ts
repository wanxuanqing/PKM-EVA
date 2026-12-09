import type { AppraisalReading, ScanAppraisalResponse, ScanFrameInput } from './appraisalTypes';
import {
  computeChunkRetryDelaySec,
  isNonRetryableQuotaError,
  MAX_CHUNK_RETRIES,
} from '../components/scanner/scannerHelpers';

export const SCAN_CHUNK_SIZE = 6;
const CLIENT_CHUNK_TIMEOUT_MS = 75_000;
const RETRYABLE_HTTP_STATUSES = new Set([429, 502, 503, 504]);

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new DOMException('Scan aborted', 'AbortError'));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Scan aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchScanChunk(
  payload: { frames: ScanFrameInput[] },
  userSignal: AbortSignal,
): Promise<{ ok: boolean; status: number; retryAfterSec: number | null; body: unknown }> {
  const chunkController = new AbortController();
  let timedOut = false;
  const onUserAbort = () => chunkController.abort();
  if (userSignal.aborted) throw new DOMException('Scan aborted', 'AbortError');
  userSignal.addEventListener('abort', onUserAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    chunkController.abort();
  }, CLIENT_CHUNK_TIMEOUT_MS);

  try {
    const response = await fetch('/api/scan-appraisal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: chunkController.signal,
    });
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    const rawRetry = response.headers.get('Retry-After');
    const parsedRetry = rawRetry ? Number.parseInt(rawRetry, 10) : Number.NaN;
    const retryAfterSec = Number.isFinite(parsedRetry) && parsedRetry > 0 ? parsedRetry : null;
    return { ok: response.ok, status: response.status, retryAfterSec, body };
  } catch (err) {
    if (userSignal.aborted) throw new DOMException('Scan aborted', 'AbortError');
    if (timedOut) {
      const timeoutErr = new Error(
        `Scan request timed out after ${Math.round(CLIENT_CHUNK_TIMEOUT_MS / 1000)}s.`,
      ) as Error & { retryable?: boolean };
      timeoutErr.retryable = true;
      throw timeoutErr;
    }
    const netErr = new Error(
      err instanceof Error ? err.message : 'Network error while contacting scanner.',
    ) as Error & { retryable?: boolean };
    netErr.retryable = true;
    throw netErr;
  } finally {
    clearTimeout(timer);
    userSignal.removeEventListener('abort', onUserAbort);
  }
}

export async function scanFrameChunkWithRetry(
  frames: ScanFrameInput[],
  options: {
    chunkIndex: number;
    totalChunks: number;
    signal: AbortSignal;
    onStatus?: (message: string) => void;
  },
): Promise<AppraisalReading[] | null> {
  const { chunkIndex, totalChunks, signal, onStatus } = options;
  const payload = { frames };

  for (let attempt = 0; attempt <= MAX_CHUNK_RETRIES; attempt++) {
    if (signal.aborted) return null;
    try {
      const res = await fetchScanChunk(payload, signal);
      if (!res.ok) {
        const message =
          res.body &&
          typeof res.body === 'object' &&
          typeof (res.body as { error?: unknown }).error === 'string'
            ? (res.body as { error: string }).error
            : `Scanner endpoint returned HTTP ${res.status}. Make sure the backend API (Cloudflare Worker or Express server) is deployed with GEMINI_API_KEY configured.`;
        const isMissingKey = res.status === 503 && message.toLowerCase().includes('gemini_api_key');
        const isQuotaCap = isNonRetryableQuotaError(res.status, message);
        if (
          RETRYABLE_HTTP_STATUSES.has(res.status) &&
          !isMissingKey &&
          !isQuotaCap &&
          attempt < MAX_CHUNK_RETRIES
        ) {
          const waitSec = computeChunkRetryDelaySec(res.status, attempt, res.retryAfterSec);
          const reasonLabel =
            res.status === 429
              ? 'Rate limit pause'
              : res.status === 503
                ? 'Gemini high demand'
                : 'Temporary server busy';
          onStatus?.(
            `${reasonLabel} on batch ${chunkIndex}/${totalChunks} — retrying in ${waitSec}s (${attempt + 1}/${MAX_CHUNK_RETRIES})…`,
          );
          await waitAbortable(waitSec * 1000, signal);
          onStatus?.('');
          continue;
        }
        throw new Error(message);
      }

      const candidate = res.body as ScanAppraisalResponse;
      if (!candidate || !Array.isArray(candidate.results)) {
        throw new Error('Server returned an unexpected scanner response.');
      }
      return candidate.results;
    } catch (attemptErr) {
      if ((attemptErr as { name?: string })?.name === 'AbortError') throw attemptErr;
      const retryable = Boolean((attemptErr as { retryable?: boolean })?.retryable);
      if (retryable && attempt < MAX_CHUNK_RETRIES) {
        const waitSec = computeChunkRetryDelaySec(503, attempt);
        onStatus?.(
          `Connection hiccup on batch ${chunkIndex}/${totalChunks} — retrying in ${waitSec}s (${attempt + 1}/${MAX_CHUNK_RETRIES})…`,
        );
        await waitAbortable(waitSec * 1000, signal);
        onStatus?.('');
        continue;
      }
      throw attemptErr;
    }
  }

  return null;
}
