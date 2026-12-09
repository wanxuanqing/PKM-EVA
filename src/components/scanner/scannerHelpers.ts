import type { CollectionFlags, IVs, Settings, Species } from '../../types';
import type { AppraisalReading } from '../../lib/appraisalTypes';
import {
  resolveAppraisalSpeciesAndVerify,
  type VerificationResult,
} from '../../lib/appraisalVerify';
import { MAX_VIDEO_FRAMES, type ExtractedFrame } from '../../lib/frameExtract';
import type { IvBarReading } from '../../lib/ivBarReader';
import type { LibraryEntry } from '../../lib/library';
import { copyGender } from '../../lib/assessment';

export type QueuedSource = {
  sourceId: string;
  file: File;
  kind: 'image' | 'video';
};

export type PreviewFrame = ExtractedFrame & {
  sourceId: string;
  frameNumber?: number;
};

export type ScannedItem = {
  frame: PreviewFrame;
  reading: AppraisalReading;
  candidates: Species[];
  selectedSpecies: Species | null;
  appliedIvs: IVs | null;
  verification: VerificationResult;
};

export const MAX_CHUNK_RETRIES = 4;
export const TRANSIENT_RETRY_DELAYS_SEC = [4, 8, 15, 25] as const;

export function computeChunkRetryDelaySec(
  status: number,
  attempt: number,
  retryAfterSec: number | null = null,
): number {
  const step =
    TRANSIENT_RETRY_DELAYS_SEC[
      Math.max(0, Math.min(attempt, TRANSIENT_RETRY_DELAYS_SEC.length - 1))
    ];
  if (status === 429) {
    return Math.min(30, Math.max(2, retryAfterSec ?? step));
  }
  return step;
}

export function formatTimestamp(sec: number): string {
  const mins = Math.floor(sec / 60);
  const rem = sec - mins * 60;
  return `${mins}:${rem < 10 ? '0' : ''}${rem.toFixed(1)}`;
}

export function readingIvs(reading: AppraisalReading): IVs | null {
  if (reading.attackIv === null || reading.defenseIv === null || reading.hpIv === null) return null;
  return [reading.attackIv, reading.defenseIv, reading.hpIv];
}

const IV_FIELD_SET = new Set(['attackIv', 'defenseIv', 'hpIv']);

/**
 * Overrides vision-model IV estimates with deterministic pixel-measured IVs when available,
 * while preserving species, CP, HP, flags, and any non-IV uncertain fields from Gemini.
 */
export function mergePixelIvReading(
  reading: AppraisalReading,
  pixelIvs?: IvBarReading | null,
): AppraisalReading {
  if (!reading.readable || !pixelIvs) return reading;
  const nonIvUncertain = reading.uncertainFields.filter((f) => !IV_FIELD_SET.has(f));
  return {
    ...reading,
    attackIv: pixelIvs.ivs[0],
    defenseIv: pixelIvs.ivs[1],
    hpIv: pixelIvs.ivs[2],
    uncertainFields: [...nonIvUncertain, ...pixelIvs.uncertainFields],
  };
}

export function isVideoFile(file: File): boolean {
  return file.type.startsWith('video/') || /\.(mp4|mov|webm|m4v|mkv)$/i.test(file.name);
}

export function isImageFile(file: File): boolean {
  return file.type.startsWith('image/') || /\.(png|jpe?g|webp|heic|heif|bmp|gif)$/i.test(file.name);
}

export function isNonRetryableQuotaError(status: number, message: string): boolean {
  if (status !== 429) return false;
  const lower = message.toLowerCase();
  // Keep retrying short per-minute rate limits (per-IP cap or Gemini RPM/TPM).
  if (
    lower.includes('per_minute') ||
    lower.includes('per minute') ||
    lower.includes('perminute') ||
    /\b\d+\/min\b/i.test(message)
  ) {
    return false;
  }
  return (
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

export function makeSourceId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `src-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function sanitizeScanQueue(raw: unknown): PreviewFrame[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is PreviewFrame => {
      if (!item || typeof item !== 'object') return false;
      const f = item as Partial<PreviewFrame>;
      return (
        typeof f.id === 'string' &&
        f.id.length > 0 &&
        typeof f.sourceId === 'string' &&
        typeof f.sourceName === 'string' &&
        (f.sourceKind === 'image' || f.sourceKind === 'video') &&
        typeof f.dataUrl === 'string' &&
        f.dataUrl.startsWith('data:image/') &&
        f.mimeType === 'image/jpeg' &&
        typeof f.width === 'number' &&
        f.width > 0 &&
        typeof f.height === 'number' &&
        f.height > 0 &&
        typeof f.included === 'boolean'
      );
    })
    .slice(0, MAX_VIDEO_FRAMES);
}

export function buildLibraryEntryFromReading(
  frame: PreviewFrame,
  rawReading: AppraisalReading,
  speciesList: Species[],
  cpm: readonly number[],
  baseSettings: Settings,
  catalogVersion: string,
): LibraryEntry | null {
  const mergedReading = mergePixelIvReading(rawReading, frame.pixelIvs);
  if (!mergedReading.readable) return null;
  const ivs = readingIvs(mergedReading);
  if (!ivs) return null;
  const resolved = resolveAppraisalSpeciesAndVerify(speciesList, mergedReading, ivs, cpm, {
    ivSource: frame.pixelIvs ? 'pixel' : 'gemini',
  });
  return toLibraryEntry(
    {
      frame,
      reading: {
        ...mergedReading,
        uncertainFields: [...mergedReading.uncertainFields, ...resolved.addedUncertainFields],
      },
      candidates: resolved.candidates,
      selectedSpecies: resolved.selectedSpecies,
      appliedIvs: ivs,
      verification: resolved.verification,
    },
    baseSettings,
    catalogVersion,
  );
}

export function toLibraryEntry(
  item: ScannedItem,
  baseSettings: Settings,
  catalogVersion: string,
): LibraryEntry | null {
  if (!item.reading.readable || !item.selectedSpecies || !item.appliedIvs) return null;
  const p = item.selectedSpecies;
  const flags: CollectionFlags = {
    shiny: item.reading.isShiny,
    costume: item.reading.isCostume,
    rare: false,
    sentimental: false,
    maxBattle: item.reading.isMaxBattle,
    xxl: item.reading.isXxl === true,
    ordinaryExtra: false,
    alreadyTraded: item.reading.isTraded,
  };
  const nextUncertain = [
    ...new Set([
      ...item.reading.uncertainFields.filter((f) =>
        item.verification.status === 'verified' ? f.toLowerCase() !== 'cp' : true,
      ),
      ...(item.verification.cpUncertain ? ['cp'] : []),
    ]),
  ];
  return {
    id: crypto.randomUUID(),
    speciesId: p.id,
    ivs: item.appliedIvs,
    settings: {
      ...baseSettings,
      currentLevel: item.verification.inferredLevel ?? undefined,
      gender: copyGender(p, item.reading.gender),
    },
    flags,
    date: new Date().toISOString(),
    version: catalogVersion,
    verdict: 'Review',
    cp: item.reading.cp,
    hp: item.reading.hp,
    cpStatus: item.verification.status,
    cpReason: item.verification.reason,
    suggestions: item.verification.suggestions,
    candidateIds: item.candidates.length > 1 ? item.candidates.map((c) => c.id) : undefined,
    uncertainFields: nextUncertain.length ? nextUncertain : undefined,
    triage: 'undecided',
    sourceName: item.frame.sourceName,
    frameNumber: item.frame.frameNumber,
    timestampSec: item.frame.timestampSec,
  };
}
