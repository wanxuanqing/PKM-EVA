const DEFAULT_RATE_LIMIT_PER_MIN = 30;
const DEFAULT_DAILY_MAX_FRAMES = 600;
const DEFAULT_MAX_CONCURRENT = 2;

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

export type ScanGuardOptions = {
  maxPerMinute?: number;
  dailyMaxFrames?: number;
  maxConcurrent?: number;
};

export type ScanGuardAcquireResult =
  | { ok: true; release: (refundDailyFrames?: boolean) => void }
  | { ok: false; status: number; retryAfterSec: number; error: string };

export class ScanGuard {
  maxPerMinute: number;
  dailyMaxFrames: number;
  maxConcurrent: number;
  inFlight: number;
  dayKey: string;
  dailyFramesUsed: number;
  ipHits: Map<string, number[]>;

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
    this.inFlight = 0;
    this.dayKey = new Date().toISOString().slice(0, 10);
    this.dailyFramesUsed = 0;
    this.ipHits = new Map();
  }

  acquire(ip: string, frameCount: number, now = Date.now()): ScanGuardAcquireResult {
    const today = new Date(now).toISOString().slice(0, 10);
    if (today !== this.dayKey) {
      this.dayKey = today;
      this.dailyFramesUsed = 0;
    }

    if (this.inFlight >= this.maxConcurrent) {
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
    this.inFlight++;

    let released = false;
    return {
      ok: true,
      release: (refundDailyFrames = false) => {
        if (released) return;
        released = true;
        this.inFlight = Math.max(0, this.inFlight - 1);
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
): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutErr = new Error(
    `${label} timed out after ${Math.round(timeoutMs / 1000)}s.`,
  ) as Error & {
    status?: number;
  };
  timeoutErr.status = 504;

  const promise = typeof task === 'function' ? task(controller.signal) : task;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort(timeoutErr);
          reject(timeoutErr);
        }, timeoutMs);
      }),
    ]);
  } catch (err) {
    if (timedOut) throw timeoutErr;
    throw err;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    // Swallow late rejection if an aborted upstream task settles after Promise.race rejects.
    if (timedOut) {
      promise.catch(() => {});
    }
  }
}
