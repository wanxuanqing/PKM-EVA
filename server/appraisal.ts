import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type { Schema } from '@google/genai';
import type {
  AppraisalConfidence,
  AppraisalGender,
  AppraisalReading,
  ScanFrameInput,
} from '../src/lib/appraisalTypes.ts';
import {
  createClientAbortError,
  defaultProcessEnv,
  parsePositiveIntEnv,
  withTimeout,
  type EnvRecord,
  type ScanGuard,
} from './guard.ts';

const MAX_FRAMES_PER_REQUEST = 6;
const MAX_FRAME_BASE64_LENGTH = 6 * 1024 * 1024;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const DEFAULT_MODEL_ID = 'gemini-4-hydrogen';
const BACKUP_MODEL_ID = 'gemini-3.8-flash';
const LITE_BACKUP_MODEL_ID = 'gemini-3.5-flash-lite';
const RETRYABLE_STATUSES = new Set([429, 500, 503, 504]);
const MAX_RETRIES_FINAL_MODEL = 1;
const DEFAULT_GEMINI_TIMEOUT_MS = 22_000;
const DEFAULT_TOTAL_SCAN_TIMEOUT_MS = 58_000;
const MIN_REMAINING_MS_FOR_RETRY = 10_000;
const DEFAULT_QUOTA_COOLDOWN_MS = 15 * 60_000;
const DEFAULT_OVERLOAD_COOLDOWN_MS = 60_000;

export const APPRAISAL_SYSTEM_INSTRUCTION = `You are a precision visual reader for Pokémon GO appraisal screenshots.
Your ONLY job is to accurately read what is visible in each screenshot into structured JSON. Do NOT compute battle rankings or keep/transfer advice.

Follow these strict Pokémon GO reading rules for every image:
1. IV Bars (Attack, Defense, HP — integers 0 to 15):
   - Each stat bar is divided into 3 equal segments by TWO vertical white/gray 5-point tick dividers.
   - Completely empty bar = 0.
   - Filled exactly up to the 1st vertical divider = 5.
   - Filled exactly up to the 2nd vertical divider = 10.
   - Completely filled bright pink/red bar (full 3rd segment) = 15.
   - Within each 5-point segment, measure the fractional fill carefully (1–4 in segment 1, 6–9 in segment 2, 11–14 in segment 3).
   - If a bar boundary is ambiguous by ±1, still provide your best integer estimate AND include the field name ("attackIv", "defenseIv", or "hpIv") in uncertainFields.
2. True Species Identification (Ignore Custom & Outdated Pre-Evolution Nicknames):
   - Players frequently rename Pokémon with custom nicknames (e.g., "GL #4", "98%", "Bob", "15/15/14") AND when a renamed Pokémon evolves, Pokémon GO keeps the old pre-evolution nickname above the HP bar (e.g., an evolved Dusknoir still nicknamed "Duskull", or a Swampert nicknamed "Mudkip*").
   - ALWAYS determine the true CURRENT evolved species in this strict priority order:
     (a) FIRST & MOST AUTHORITATIVE: the bottom Team Leader dialogue text (e.g., "This Dusknoir was caught on..." or "This Umbreon was caught on..."). Pokémon GO always prints the true current evolved species name in that sentence.
     (b) SECOND: the Pokémon's 3D visual appearance, types, and evolution stage.
     (c) THIRD: the Candy label ONLY to identify the evolutionary family (Candy always shows the base stage, e.g., "DUSKULL CANDY" even on a Dusknoir).
   - Never copy a player nickname above the HP bar into speciesName when it conflicts with the bottom dialogue sentence or the 3D Pokémon.
3. Forms & Regional Variants:
   - Leave formHints EMPTY ([]) for standard/regular forms. Never guess an alternate form unless its distinct visual features are unmistakably shown.
   - Key form visual distinctions:
     * Kyurem: standard gray/ice-blue hunched dragon -> []; Black Kyurem (dark black electrified arm/tail turbine) -> ["Black"]; White Kyurem (bright white flared fiery tail/arms) -> ["White"].
     * Palkia & Dialga: standard bipedal upright form -> []; quadruped centaur/horse-like Origin Forme -> ["Origin"].
     * Giratina: 6-legged walker with broad wings -> ["Altered"]; legless floating serpent with 6 spiked wing-tendrils -> ["Origin"].
     * Hoopa: small floating ring sprite -> []; huge 6-armed purple/pink genie -> ["Unbound"].
   - Also put regional or other battle form cues into formHints when clearly visible (e.g., "Alolan", "Galarian", "Hisuian", "Paldean", "Mega", "Mega X", "Mega Y", "Primal", "Therian", "Incarnate", "Hero", "Crowned", "Dusk Mane", "Dawn Wings", "Armored", "Trash", "Sandy", "Plant", "Sunny", "Overcast", "Male", "Female").
4. Visible Stats & Copy Flags:
   - Read visible CP (white "CP1234" integer at the top above the Pokémon) and max HP (denominator in "123/123 HP" or single HP integer; null if covered).
   - IMPORTANT for covered CP: tall or flying Pokémon models often block one or more CP digits (e.g., "CP35__" or "CP__1"). If ANY digit of CP is covered, clipped, blurred, or ambiguous, return cp = null if unreadable — or if you provide a partial/uncertain estimate, ALWAYS add "cp" to uncertainFields. Never silently guess hidden CP digits.
   - Read gender symbol if visible: "male" (♂), "female" (♀), or "unknown" (genderless or obscured).
   - isShadow: true only if Shadow aura/purple smoke, red eyes, Shadow icon, or "PURIFY" button is visible.
   - isShiny: true only if shiny sparkles icon or unmistakable shiny coloration is visible.
   - isCostume: true only if wearing an event hat, bow, glasses, or costume.
   - isTraded: true only if a traded tag/indicator is visible.
   - isMaxBattle: true only if Dynamax/Gigantamax red clouds, Max Battle badge, or Max Moves UI is visible.
   - isXxl: true only if an "XXL" size tag/pill is visible above or next to Weight or Height (do NOT set true for "XL", "XS", or "XXS").
5. Unreadable / Non-Appraisal Frames:
   - If an image is NOT a Pokémon GO appraisal screen (e.g., storage grid, map, blurry mid-swipe frame, or IV bars are missing/occluded), set readable = false, explain concisely in reason, and return null for unreadable numeric/species fields. Never guess or fabricate readings.
6. Return one result object per input frame, preserving the exact frame id provided before each image.`;

const APPRAISAL_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  required: ['results'],
  properties: {
    results: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        required: [
          'id',
          'readable',
          'reason',
          'speciesName',
          'formHints',
          'attackIv',
          'defenseIv',
          'hpIv',
          'cp',
          'hp',
          'gender',
          'isShadow',
          'isShiny',
          'isCostume',
          'isTraded',
          'isMaxBattle',
          'isXxl',
          'confidence',
          'uncertainFields',
        ],
        properties: {
          id: { type: Type.STRING },
          readable: { type: Type.BOOLEAN },
          reason: { type: Type.STRING, nullable: true },
          speciesName: { type: Type.STRING, nullable: true },
          formHints: { type: Type.ARRAY, items: { type: Type.STRING } },
          attackIv: { type: Type.INTEGER, nullable: true },
          defenseIv: { type: Type.INTEGER, nullable: true },
          hpIv: { type: Type.INTEGER, nullable: true },
          cp: { type: Type.INTEGER, nullable: true },
          hp: { type: Type.INTEGER, nullable: true },
          gender: { type: Type.STRING, enum: ['male', 'female', 'unknown'] },
          isShadow: { type: Type.BOOLEAN },
          isShiny: { type: Type.BOOLEAN },
          isCostume: { type: Type.BOOLEAN },
          isTraded: { type: Type.BOOLEAN },
          isMaxBattle: { type: Type.BOOLEAN },
          isXxl: { type: Type.BOOLEAN },
          confidence: { type: Type.STRING, enum: ['high', 'medium', 'low'] },
          uncertainFields: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
      },
    },
  },
};

function sanitizeIv(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  return rounded >= 0 && rounded <= 15 ? rounded : null;
}

function sanitizePositiveInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  return rounded > 0 ? rounded : null;
}

function sanitizeGender(value: unknown): AppraisalGender {
  return value === 'male' || value === 'female' ? value : 'unknown';
}

function sanitizeConfidence(value: unknown): AppraisalConfidence {
  return value === 'high' || value === 'medium' || value === 'low' ? value : 'low';
}

function sanitizeReading(raw: Record<string, unknown>, fallbackId: string): AppraisalReading {
  const formHints = Array.isArray(raw.formHints)
    ? raw.formHints.filter((h): h is string => typeof h === 'string' && h.trim().length > 0)
    : [];
  const uncertainFields = Array.isArray(raw.uncertainFields)
    ? raw.uncertainFields.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
    : [];
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : fallbackId,
    readable: raw.readable === true,
    reason: typeof raw.reason === 'string' && raw.reason.trim() ? raw.reason.trim() : null,
    speciesName:
      typeof raw.speciesName === 'string' && raw.speciesName.trim() ? raw.speciesName.trim() : null,
    formHints,
    attackIv: sanitizeIv(raw.attackIv),
    defenseIv: sanitizeIv(raw.defenseIv),
    hpIv: sanitizeIv(raw.hpIv),
    cp: sanitizePositiveInt(raw.cp),
    hp: sanitizePositiveInt(raw.hp),
    gender: sanitizeGender(raw.gender),
    isShadow: raw.isShadow === true,
    isShiny: raw.isShiny === true,
    isCostume: raw.isCostume === true,
    isTraded: raw.isTraded === true,
    isMaxBattle: raw.isMaxBattle === true,
    isXxl: raw.isXxl === true,
    confidence: sanitizeConfidence(raw.confidence),
    uncertainFields,
  };
}

export function validateScanFrames(body: unknown): { frames?: ScanFrameInput[]; error?: string } {
  if (!body || typeof body !== 'object') return { error: 'Request body must be a JSON object.' };
  const rawFrames = (body as { frames?: unknown }).frames;
  if (!Array.isArray(rawFrames) || rawFrames.length === 0) {
    return { error: 'Provide at least one frame in the "frames" array.' };
  }
  if (rawFrames.length > MAX_FRAMES_PER_REQUEST) {
    return { error: `Too many frames: maximum ${MAX_FRAMES_PER_REQUEST} frames per request.` };
  }
  const frames: ScanFrameInput[] = [];
  for (let i = 0; i < rawFrames.length; i++) {
    const item = rawFrames[i] as Record<string, unknown> | null;
    if (!item || typeof item !== 'object') {
      return { error: `Frame at index ${i} must be an object.` };
    }
    const { id, imageBase64, mimeType } = item;
    if (typeof id !== 'string' || !id.trim()) {
      return { error: `Frame at index ${i} is missing a valid string "id".` };
    }
    if (typeof imageBase64 !== 'string') {
      return { error: `Frame "${id}" is missing valid base64 image data.` };
    }
    const trimmedBase64 = imageBase64.trim();
    if (trimmedBase64.length < 16) {
      return { error: `Frame "${id}" is missing valid base64 image data.` };
    }
    if (trimmedBase64.length > MAX_FRAME_BASE64_LENGTH) {
      return {
        error: `Frame "${id}" exceeds the maximum allowed image size (${Math.round(MAX_FRAME_BASE64_LENGTH / (1024 * 1024))} MB encoded).`,
      };
    }
    if (trimmedBase64.length % 4 !== 0 || !BASE64_PATTERN.test(trimmedBase64)) {
      return { error: `Frame "${id}" contains invalid base64 image data.` };
    }
    if (typeof mimeType !== 'string' || !ALLOWED_MIME_TYPES.has(mimeType)) {
      return { error: `Frame "${id}" has unsupported mimeType "${String(mimeType)}".` };
    }
    frames.push({ id: id.trim(), imageBase64: trimmedBase64, mimeType });
  }
  return { frames };
}

export type GeminiScannerFn = (
  frames: ScanFrameInput[],
  options?: { signal?: AbortSignal },
) => Promise<AppraisalReading[]>;

function extractApiError(error: unknown): {
  status: number;
  message: string;
  apiStatus?: string;
} {
  if (error && typeof error === 'object') {
    const err = error as { status?: unknown; code?: unknown; message?: unknown };
    let statusCandidate =
      typeof err.status === 'number' ? err.status : typeof err.code === 'number' ? err.code : 502;
    let message =
      typeof err.message === 'string' && err.message.trim()
        ? err.message.trim()
        : 'Gemini appraisal scan failed.';
    let apiStatus: string | undefined;

    // @google/genai ApiError often embeds raw JSON like {"error":{"code":503,"message":"..."}}.
    if (message.startsWith('{')) {
      try {
        const parsed = JSON.parse(message) as {
          error?: { code?: unknown; message?: unknown; status?: unknown };
          message?: unknown;
        };
        if (typeof parsed.error?.code === 'number') statusCandidate = parsed.error.code;
        if (typeof parsed.error?.status === 'string' && parsed.error.status.trim()) {
          apiStatus = parsed.error.status.trim();
        }
        if (typeof parsed.error?.message === 'string' && parsed.error.message.trim()) {
          message = parsed.error.message.trim();
        } else if (typeof parsed.message === 'string' && parsed.message.trim()) {
          message = parsed.message.trim();
        }
      } catch {
        /* keep raw message */
      }
    }

    const status = statusCandidate >= 400 && statusCandidate < 600 ? statusCandidate : 502;
    return { status, message, apiStatus };
  }
  return { status: 502, message: 'Gemini appraisal scan failed.' };
}

export function isDailyQuotaError(status: number, message: string, apiStatus?: string): boolean {
  if (status !== 429) return false;
  const lower = message.toLowerCase();
  if (lower.includes('per_minute') || lower.includes('per minute') || lower.includes('perminute')) {
    return false;
  }
  return (
    apiStatus?.toUpperCase() === 'RESOURCE_EXHAUSTED' ||
    lower.includes('daily') ||
    lower.includes('perday') ||
    lower.includes('per_day') ||
    lower.includes('per day') ||
    lower.includes('quota') ||
    lower.includes('resource_exhausted') ||
    lower.includes('free_tier_requests') ||
    /\blimit:\s*\d+/i.test(message)
  );
}

export function resolveGeminiModels(env: EnvRecord = defaultProcessEnv()): string[] {
  const explicitList = env.GEMINI_MODELS?.split(',')
    .map((m) => m.trim())
    .filter(Boolean);
  if (explicitList && explicitList.length > 0) {
    return [...new Set(explicitList)];
  }
  const primary = env.GEMINI_MODEL?.trim() || DEFAULT_MODEL_ID;
  const backup = env.GEMINI_BACKUP_MODEL?.trim() || BACKUP_MODEL_ID;
  const lite = env.GEMINI_LITE_MODEL?.trim() || LITE_BACKUP_MODEL_ID;
  return [...new Set([primary, backup, lite])];
}

function waitWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(createClientAbortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createClientAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function runWithModelFallback<T>(
  models: string[],
  invoke: (modelId: string) => Promise<T>,
  options?: {
    retriesPerModel?: number;
    delayMs?: number;
    signal?: AbortSignal;
    deadlineAt?: number;
    minRemainingMsForRetry?: number;
    cooldowns?: Map<string, number>;
    cooldownMs?: number;
    overloadCooldownMs?: number;
    now?: () => number;
  },
): Promise<{ result: T; modelUsed: string }> {
  const uniqueModels = [...new Set(models.map((m) => m.trim()).filter(Boolean))];
  const nowFn = options?.now ?? Date.now;
  const cooldowns = options?.cooldowns;
  const cooldownMs = options?.cooldownMs ?? DEFAULT_QUOTA_COOLDOWN_MS;
  const overloadCooldownMs = options?.overloadCooldownMs ?? DEFAULT_OVERLOAD_COOLDOWN_MS;
  let candidateModels = uniqueModels;

  if (cooldowns && uniqueModels.length > 1) {
    const nowMs = nowFn();
    for (const [key, expiresAt] of cooldowns) {
      if (expiresAt <= nowMs) cooldowns.delete(key);
    }
    const freshModels = uniqueModels.filter((m) => (cooldowns.get(m) ?? 0) <= nowMs);
    if (freshModels.length > 0) {
      candidateModels = freshModels;
    }
  }

  const baseDelay = options?.delayMs ?? 1000;
  const minRemainingMs = options?.minRemainingMsForRetry ?? 0;
  let lastError: unknown;

  for (let mIndex = 0; mIndex < candidateModels.length; mIndex++) {
    if (options?.signal?.aborted) {
      throw createClientAbortError();
    }
    const modelId = candidateModels[mIndex];
    const isLastModel = mIndex === candidateModels.length - 1;
    // Fail over immediately from primary to backup when a backup model is available;
    // only retry the final fallback model (unless retriesPerModel is explicitly overridden).
    const retries = options?.retriesPerModel ?? (isLastModel ? MAX_RETRIES_FINAL_MODEL : 0);

    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const result = await invoke(modelId);
        return { result, modelUsed: modelId };
      } catch (err) {
        lastError = err;
        if (options?.signal?.aborted) {
          throw createClientAbortError();
        }
        const { status, message, apiStatus } = extractApiError(err);
        if (!RETRYABLE_STATUSES.has(status)) {
          throw err;
        }

        if (cooldowns) {
          if (cooldownMs > 0 && isDailyQuotaError(status, message, apiStatus)) {
            cooldowns.set(modelId, nowFn() + cooldownMs);
          } else if (
            status === 503 &&
            overloadCooldownMs > 0 &&
            (!isLastModel || attempt >= retries)
          ) {
            cooldowns.set(modelId, nowFn() + overloadCooldownMs);
          }
        }

        const hasBudget = (extraDelayMs = 0) =>
          options?.deadlineAt === undefined ||
          options.deadlineAt - nowFn() - extraDelayMs >= minRemainingMs;

        // Never retry the same model on HTTP 429 (quota/rate limit): fail over to the next
        // model immediately (each model has its own quota) or return 429 to the caller.
        const canRetrySameModel = status !== 429 && attempt < retries;
        if (canRetrySameModel) {
          const jitter = baseDelay > 0 ? Math.floor(Math.random() * 250) : 0;
          const waitMs = baseDelay > 0 ? baseDelay * (attempt + 1) + jitter : 0;
          if (!hasBudget(waitMs)) {
            throw err;
          }
          if (waitMs > 0) {
            await waitWithAbort(waitMs, options?.signal);
          }
          continue;
        }

        if (!isLastModel) {
          if (!hasBudget(0)) {
            throw err;
          }
          console.warn(
            `[PKM-EVA] ${modelId} returned HTTP ${status}; falling back to backup model ${candidateModels[mIndex + 1]}.`,
          );
        }
        break;
      }
    }
  }
  throw lastError;
}

export async function scanWithGemini(
  frames: ScanFrameInput[],
  env: EnvRecord = defaultProcessEnv(),
  options?: { signal?: AbortSignal; modelCooldowns?: Map<string, number> },
): Promise<AppraisalReading[]> {
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    const err = new Error('GEMINI_API_KEY is not configured on the server.') as Error & {
      status?: number;
    };
    err.status = 503;
    throw err;
  }

  const ai = new GoogleGenAI({ apiKey });
  const parts: Array<{ text: string } | { inlineData: { data: string; mimeType: string } }> = [
    {
      text: `Analyze the following ${frames.length} Pokémon GO screenshot(s) and return one structured result per frame in the exact same order, using the exact frame id shown before each image.`,
    },
  ];
  for (const frame of frames) {
    parts.push({ text: `Frame id: ${frame.id}` });
    parts.push({ inlineData: { data: frame.imageBase64, mimeType: frame.mimeType } });
  }

  const models = resolveGeminiModels(env);
  const timeoutMs = parsePositiveIntEnv('GEMINI_TIMEOUT_MS', DEFAULT_GEMINI_TIMEOUT_MS, env);
  const totalTimeoutMs = Math.max(
    timeoutMs,
    parsePositiveIntEnv('GEMINI_TOTAL_TIMEOUT_MS', DEFAULT_TOTAL_SCAN_TIMEOUT_MS, env),
  );
  const deadlineAt = Date.now() + totalTimeoutMs;
  const { result: response } = await runWithModelFallback(
    models,
    (modelId) => {
      const remainingMs = deadlineAt - Date.now();
      if (remainingMs <= 0) {
        const err = new Error(
          `Gemini scan (${modelId}) timed out after ${Math.round(totalTimeoutMs / 1000)}s.`,
        ) as Error & { status?: number };
        err.status = 504;
        throw err;
      }
      const attemptTimeoutMs = Math.min(timeoutMs, remainingMs);
      return withTimeout(
        (abortSignal) =>
          ai.models.generateContent({
            model: modelId,
            contents: [{ role: 'user', parts }],
            config: {
              abortSignal,
              systemInstruction: APPRAISAL_SYSTEM_INSTRUCTION,
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              responseMimeType: 'application/json',
              responseSchema: APPRAISAL_RESPONSE_SCHEMA,
            },
          }),
        attemptTimeoutMs,
        `Gemini scan (${modelId})`,
        options?.signal,
      );
    },
    {
      signal: options?.signal,
      deadlineAt,
      minRemainingMsForRetry: Math.min(MIN_REMAINING_MS_FOR_RETRY, timeoutMs),
      cooldowns: options?.modelCooldowns,
    },
  );

  const text = response.text?.trim();
  if (!text) {
    throw new Error('Gemini returned an empty response.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Gemini returned malformed JSON.');
  }

  const rawResults = (parsed as { results?: unknown })?.results;
  if (!Array.isArray(rawResults)) {
    throw new Error('Gemini response did not include a results array.');
  }

  const byId = new Map<string, Record<string, unknown>>();
  for (const item of rawResults) {
    if (item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string') {
      byId.set((item as { id: string }).id, item as Record<string, unknown>);
    }
  }

  return frames.map((frame, index) => {
    const matched =
      byId.get(frame.id) ??
      (rawResults[index] && typeof rawResults[index] === 'object'
        ? (rawResults[index] as Record<string, unknown>)
        : null);
    if (!matched) {
      throw new Error(`Gemini response omitted frame "${frame.id}".`);
    }
    return sanitizeReading(matched, frame.id);
  });
}

export async function handleScanAppraisal(
  body: unknown,
  scanner: GeminiScannerFn = (frames, options) =>
    scanWithGemini(frames, defaultProcessEnv(), options),
  context?: { ip?: string; guard?: ScanGuard; signal?: AbortSignal },
): Promise<{
  status: number;
  retryAfterSec?: number;
  body: { results: AppraisalReading[] } | { error: string };
}> {
  const { frames, error } = validateScanFrames(body);
  if (error || !frames) {
    return { status: 400, body: { error: error ?? 'Invalid scan request.' } };
  }

  if (context?.signal?.aborted) {
    return { status: 499, body: { error: 'Scan request was canceled by the client.' } };
  }

  let lease: { release: (refundDailyFrames?: boolean) => void } | null = null;
  if (context?.guard) {
    const acquired = context.guard.acquire(context.ip ?? 'unknown', frames.length);
    if (!acquired.ok) {
      return {
        status: acquired.status,
        retryAfterSec: acquired.retryAfterSec,
        body: { error: acquired.error },
      };
    }
    lease = acquired;
  }

  // Release concurrency slot immediately if the client disconnects (e.g., Cloudflare Worker
  // request cancellation where JS finally blocks may not run after I/O termination).
  const onAbort = () => {
    lease?.release(false);
  };
  context?.signal?.addEventListener('abort', onAbort, { once: true });

  let refundBudget = false;
  try {
    const results = await scanner(frames, { signal: context?.signal });
    return { status: 200, body: { results } };
  } catch (err) {
    const { status, message } = extractApiError(err);
    // Refund daily scan budget on immediate server failures (e.g., missing API key or 503 unavailable),
    // but NOT on 504 timeouts or 499 client cancels because an aborted Gemini call may still incur usage.
    if (status >= 500 && status !== 504) refundBudget = true;
    return { status, body: { error: message } };
  } finally {
    context?.signal?.removeEventListener('abort', onAbort);
    lease?.release(refundBudget);
  }
}
