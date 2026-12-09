import type { CollectionFlags, IVs, Settings, Species } from '../../types';
import type { AppraisalReading } from '../../lib/appraisalTypes';
import type { VerificationResult } from '../../lib/appraisalVerify';
import type { ExtractedFrame } from '../../lib/frameExtract';
import type { IvBarReading } from '../../lib/ivBarReader';
import type { LibraryEntry } from '../../lib/library';
import { copyGender } from '../../lib/assessment';

export type ScannedApplyPayload = {
  species: Species;
  ivs: IVs | null;
  currentLevel: number | null;
  gender: 'male' | 'female' | 'unknown';
  flags: {
    shiny: boolean;
    costume: boolean;
    maxBattle: boolean;
    xxl: boolean;
    alreadyTraded: boolean;
  };
};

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

export type ScanReviewOrder = 'flagged' | 'scan';

/**
 * Priority rank for reviewing scanned frames after Gemini finishes:
 * 0 = CP mismatch, 1 = unreadable frame, 2 = uncertain CP / ambiguous form / uncertain IV / unverified CP,
 * 3 = special flags (Shadow/Shiny/Costume/Max/Traded/4* /0*), 4 = clean verified frame.
 */
export function scannedItemFlagPriority(item: ScannedItem): number {
  if (item.reading.readable && item.verification.status === 'mismatch') return 0;
  if (!item.reading.readable) return 1;
  if (
    item.verification.cpUncertain ||
    item.reading.uncertainFields.length > 0 ||
    item.verification.status === 'unverified'
  ) {
    return 2;
  }
  const ivSum = item.appliedIvs ? item.appliedIvs[0] + item.appliedIvs[1] + item.appliedIvs[2] : -1;
  if (
    item.reading.isShadow ||
    item.reading.isShiny ||
    item.reading.isCostume ||
    item.reading.isMaxBattle ||
    item.reading.isXxl ||
    item.reading.isTraded ||
    ivSum === 45 ||
    ivSum === 0
  ) {
    return 3;
  }
  return 4;
}

export function sortScannedItemsForReview(
  items: ScannedItem[],
  order: ScanReviewOrder,
): ScannedItem[] {
  if (order === 'scan' || items.length <= 1) return items;
  return items
    .map((item, idx) => ({ item, idx, priority: scannedItemFlagPriority(item) }))
    .sort((a, b) => a.priority - b.priority || a.idx - b.idx)
    .map((x) => x.item);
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
