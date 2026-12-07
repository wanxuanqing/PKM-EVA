const DEFAULT_RATE_LIMIT_PER_MIN = 30;
const DEFAULT_DAILY_MAX_FRAMES = 600;
const DEFAULT_MAX_CONCURRENT = 4;
const DEFAULT_LEASE_TTL_MS = 70_000;

export type EnvRecord = Record<string, string | undefined>;

export function defaultProcessEnv(): EnvRecord {
  return typeof process !== 'undefined' && process.env ? process.env : {};
}

export function parsePositiveIntEnv(
  name: string,
  fallback: number,
  env: EnvRecord = defaultProcessEnv(),
): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function createClientAbortError(): Error & { status?: number } {
  const err = new Error('Scan request was canceled by the client.') as Error & { status?: number };
  err.name = 'AbortError';
  err.status = 499;
  return err;
}

export type ScanGuardOptions = {
  maxPerMinute?: number;
  dailyMaxFrames?: number;
  maxConcurrent?: number;
  leaseTtlMs?: number;
};

export type ScanGuardAcquireResult =
  | { ok: true; release: (refundDailyFrames?: boolean) => void }
  | { ok: false; status: number; retryAfterSec: number; error: string };

export class ScanGuard {
  maxPerMinute: number;
  dailyMaxFrames: number;
  maxConcurrent: number;
  leaseTtlMs: number;
  dayKey: string;
  dailyFramesUsed: number;
  ipHits: Map<string, number[]>;
  private inFlightLeases: Map<number, number>;
  private nextLeaseId: number;

  constructor(options?: ScanGuardOptions, env: EnvRecord = defaultProcessEnv()) {
    this.maxPerMinute =
      options?.maxPerMinute ??
      parsePositiveIntEnv('SCAN_RATE_LIMIT_PER_MIN', DEFAULT_RATE_LIMIT_PER_MIN, env);
    this.dailyMaxFrames =
      options?.dailyMaxFrames ??
      parsePositiveIntEnv('SCAN_DAILY_MAX_FRAMES', DEFAULT_DAILY_MAX_FRAMES, env);
    this.maxConcurrent =
      options?.maxConcurrent ??
      parsePositiveIntEnv('SCAN_MAX_CONCURRENT', DEFAULT_MAX_CONCURRENT, env);
    this.leaseTtlMs =
      options?.leaseTtlMs && options.leaseTtlMs > 0 ? options.leaseTtlMs : DEFAULT_LEASE_TTL_MS;
    this.dayKey = new Date().toISOString().slice(0, 10);
    this.dailyFramesUsed = 0;
    this.ipHits = new Map();
    this.inFlightLeases = new Map();
    this.nextLeaseId = 0;
  }

  get inFlight(): number {
    return this.inFlightLeases.size;
  }

  private pruneExpiredLeases(now: number): void {
    for (const [id, expiresAt] of this.inFlightLeases) {
      if (expiresAt <= now) {
        this.inFlightLeases.delete(id);
      }
    }
  }

  acquire(ip: string, frameCount: number, now = Date.now()): ScanGuardAcquireResult {
    const today = new Date(now).toISOString().slice(0, 10);
    if (today !== this.dayKey) {
      this.dayKey = today;
      this.dailyFramesUsed = 0;
    }

    this.pruneExpiredLeases(now);

    if (this.inFlightLeases.size >= this.maxConcurrent) {
      return {
        ok: false,
        status: 503,
        retryAfterSec: 5,
        error: 'Scanner is busy processing other requests. Please retry in a few seconds.',
      };
    }

    const windowStart = now - 60_000;
    if (this.ipHits.size > 500) {
      for (const [key, times] of this.ipHits) {
        const recent = times.filter((t) => t > windowStart);
        if (recent.length) this.ipHits.set(key, recent);
        else this.ipHits.delete(key);
      }
    }

    const clientKey = ip.trim() || 'unknown';
    const hits = (this.ipHits.get(clientKey) ?? []).filter((t) => t > windowStart);
    if (hits.length >= this.maxPerMinute) {
      const retryAfterSec = Math.max(1, Math.ceil((hits[0] + 60_000 - now) / 1000));
      this.ipHits.set(clientKey, hits);
      return {
        ok: false,
        status: 429,
        retryAfterSec,
        error: `Too many scan requests from this IP (limit ${this.maxPerMinute}/min). Wait ${retryAfterSec}s and try again.`,
      };
    }

    if (this.dailyFramesUsed + frameCount > this.dailyMaxFrames) {
      const nextMidnight = Date.UTC(
        new Date(now).getUTCFullYear(),
        new Date(now).getUTCMonth(),
        new Date(now).getUTCDate() + 1,
      );
      const retryAfterSec = Math.max(60, Math.ceil((nextMidnight - now) / 1000));
      return {
        ok: false,
        status: 429,
        retryAfterSec,
        error: `Daily server scan limit (${this.dailyMaxFrames} frames/day) reached. Resets at 00:00 UTC.`,
      };
    }

    hits.push(now);
    this.ipHits.set(clientKey, hits);
    this.dailyFramesUsed += frameCount;
    const leaseId = ++this.nextLeaseId;
    this.inFlightLeases.set(leaseId, now + this.leaseTtlMs);

    let released = false;
    return {
      ok: true,
      release: (refundDailyFrames = false) => {
        if (released) return;
        released = true;
        this.inFlightLeases.delete(leaseId);
        if (refundDailyFrames) {
          this.dailyFramesUsed = Math.max(0, this.dailyFramesUsed - frameCount);
        }
      },
    };
  }
}

export async function withTimeout<T>(
  task: Promise<T> | ((signal: AbortSignal) => Promise<T>),
  timeoutMs: number,
  label = 'Gemini appraisal request',
  parentSignal?: AbortSignal,
): Promise<T> {
  if (parentSignal?.aborted) {
    throw createClientAbortError();
  }
  const safeTimeoutMs = Math.max(1, Math.floor(timeoutMs));
  const controller = new AbortController();
  let timedOut = false;
  let clientAborted = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onParentAbort: (() => void) | undefined;
  const timeoutErr = new Error(
    `${label} timed out after ${Math.max(1, Math.round(safeTimeoutMs / 1000))}s.`,
  ) as Error & {
    status?: number;
  };
  timeoutErr.status = 504;

  const promise = typeof task === 'function' ? task(controller.signal) : task;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        onParentAbort = () => {
          clientAborted = true;
          const abortErr = createClientAbortError();
          controller.abort(abortErr);
          reject(abortErr);
        };
        parentSignal?.addEventListener('abort', onParentAbort, { once: true });
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort(timeoutErr);
          reject(timeoutErr);
        }, safeTimeoutMs);
      }),
    ]);
  } catch (err) {
    if (clientAborted) throw createClientAbortError();
    if (timedOut) throw timeoutErr;
    throw err;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onParentAbort) parentSignal?.removeEventListener('abort', onParentAbort);
    // Swallow late rejection if an aborted upstream task settles after Promise.race rejects.
    if (timedOut || clientAborted) {
      promise.catch(() => {});
    }
  }
}
