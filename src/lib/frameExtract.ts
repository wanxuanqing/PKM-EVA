import { readIvBarsFromRgba, type IvBarReading } from './ivBarReader';

export type VideoSensitivity = 'fewer' | 'balanced' | 'more';

export type ExtractedFrame = {
  id: string;
  sourceName: string;
  sourceKind: 'image' | 'video';
  timestampSec?: number;
  dataUrl: string;
  mimeType: 'image/jpeg';
  width: number;
  height: number;
  included: boolean;
  pixelIvs?: IvBarReading | null;
};

export function frameToBase64(frame: Pick<ExtractedFrame, 'dataUrl'>): string {
  const comma = frame.dataUrl.indexOf(',');
  return comma >= 0 ? frame.dataUrl.slice(comma + 1) : frame.dataUrl;
}

export type ExtractProgress = {
  sourceName: string;
  phase: 'image' | 'video';
  current: number;
  total: number;
  framesFound: number;
};

export const MAX_IMAGE_DIM = 1280;
export const JPEG_QUALITY = 0.86;
export const STATUS_BAR_CROP_RATIO = 0.04;
export const MAX_VIDEO_FRAMES = 500;
const VIDEO_LOAD_TIMEOUT_MS = 15_000;
const VIDEO_SEEK_TIMEOUT_MS = 4_000;

export const VIDEO_SENSITIVITY_PRESETS: Record<
  VideoSensitivity,
  {
    sampleStepSec: number;
    settleThreshold: number;
    swipeThreshold: number;
    noveltyThreshold: number;
  }
> = {
  fewer: {
    sampleStepSec: 0.2,
    settleThreshold: 0.01,
    swipeThreshold: 0.024,
    noveltyThreshold: 0.024,
  },
  balanced: {
    sampleStepSec: 0.15,
    settleThreshold: 0.012,
    swipeThreshold: 0.02,
    noveltyThreshold: 0.018,
  },
  more: {
    sampleStepSec: 0.1,
    settleThreshold: 0.015,
    swipeThreshold: 0.018,
    noveltyThreshold: 0.014,
  },
};

export type BandSignature = {
  top: Uint8Array;
  bottom: Uint8Array;
  hasAppraisalCard?: boolean;
  isMidSwipe?: boolean;
};

export function computeResizeDimensions(
  naturalWidth: number,
  naturalHeight: number,
  cropTopStatusBar: boolean,
  maxDim = MAX_IMAGE_DIM,
) {
  const srcW = Math.max(1, Math.round(naturalWidth));
  const fullH = Math.max(1, Math.round(naturalHeight));
  const cropY = cropTopStatusBar ? Math.round(fullH * STATUS_BAR_CROP_RATIO) : 0;
  const srcH = Math.max(1, fullH - cropY);
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const dstW = Math.max(1, Math.round(srcW * scale));
  const dstH = Math.max(1, Math.round(srcH * scale));
  return { cropY, srcW, srcH, dstW, dstH };
}

function measureRectColors(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  x0p: number,
  x1p: number,
  y0p: number,
  y1p: number,
) {
  const x0 = Math.floor(width * x0p);
  const x1 = Math.max(x0 + 1, Math.floor(width * x1p));
  const y0 = Math.floor(height * y0p);
  const y1 = Math.max(y0 + 1, Math.floor(height * y1p));

  let total = 0;
  let bright = 0;
  let accent = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const offset = (y * width + x) * 4;
      const r = rgba[offset];
      const g = rgba[offset + 1];
      const b = rgba[offset + 2];
      total++;
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      if (minC >= 208 && maxC - minC <= 34) bright++;
      // Orange/amber IV bar (0-14) or pink/red full IV bar (15)
      if (r >= 190 && r - b >= 42 && g <= 200) accent++;
    }
  }
  if (!total) return { brightRatio: 0, accentRatio: 0 };
  return { brightRatio: bright / total, accentRatio: accent / total };
}

/**
 * Detects a vertical non-white backdrop gap cutting through the white Pokémon info card
 * (x: 6%–94%, y: 38%–52%), which appears when two cards are sliding side-by-side mid-swipe.
 */
export function hasSplitCardSeamFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): boolean {
  const x0 = Math.floor(width * 0.06);
  const x1 = Math.max(x0 + 1, Math.floor(width * 0.94));
  const y0 = Math.floor(height * 0.38);
  const y1 = Math.max(y0 + 1, Math.floor(height * 0.52));
  const rows = y1 - y0;
  const cols = x1 - x0;
  if (!rows || !cols) return false;

  let totalBright = 0;
  let minColBrightRatio = 1;
  for (let x = x0; x < x1; x++) {
    let colBright = 0;
    for (let y = y0; y < y1; y++) {
      const offset = (y * width + x) * 4;
      const r = rgba[offset];
      const g = rgba[offset + 1];
      const b = rgba[offset + 2];
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      if (minC >= 205 && maxC - minC <= 38) colBright++;
    }
    totalBright += colBright;
    const ratio = colBright / rows;
    if (ratio < minColBrightRatio) minColBrightRatio = ratio;
  }
  const overallBrightRatio = totalBright / (cols * rows);
  return overallBrightRatio >= 0.45 && minColBrightRatio < 0.2;
}

/**
 * Local zero-API detector for a settled Pokémon GO Team Leader appraisal screen:
 * 1) Bright white bottom-left IV card with warm orange/pink stat bars (or empty 0/0/0 gray track)
 * 2) Non-solid-white top sky (excludes the white Pokémon storage grid while allowing bright event backgrounds)
 * 3) Team Leader portrait occupying the bottom-right region
 * 4) No mid-swipe vertical card-edge seam cutting through the white info card
 */
export function hasAppraisalOverlayFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): boolean {
  const topSky = measureRectColors(rgba, width, height, 0.06, 0.94, 0.05, 0.18);
  const ivCard = measureRectColors(rgba, width, height, 0.06, 0.52, 0.7, 0.87);
  const leader = measureRectColors(rgba, width, height, 0.56, 0.94, 0.66, 0.86);

  if (topSky.brightRatio >= 0.92 || leader.brightRatio >= 0.75) return false;
  if (hasSplitCardSeamFromRgba(rgba, width, height)) return false;
  return (ivCard.brightRatio >= 0.4 && ivCard.accentRatio >= 0.012) || ivCard.brightRatio >= 0.62;
}

export function extractUiBandsFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): BandSignature {
  // Sample two UI regions decoupled by role:
  // 1) `top`: Static Species Name + HP + Tag strip (x: 16%–84%, y: 41%–51%),
  //    clear of animated 3D Pokémon above and the Team Leader portrait + IV bars below —
  //    used to detect settled dwells without splitting on Team Leader or IV-bar animations.
  // 2) `bottom`: Bottom-left IV Bars card (x: 7%–51%, y: 70%–87%) using color-sensitive
  //    min(G, B) weighting (~3x stronger bar contrast) — used to distinguish settled copies.
  const sampleRect = (
    x0p: number,
    x1p: number,
    y0p: number,
    y1p: number,
    colorSensitive: boolean,
  ) => {
    const x0 = Math.floor(width * x0p);
    const x1 = Math.max(x0 + 1, Math.floor(width * x1p));
    const y0 = Math.floor(height * y0p);
    const y1 = Math.max(y0 + 1, Math.floor(height * y1p));
    const out = new Uint8Array((y1 - y0) * (x1 - x0));
    let idx = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const offset = (y * width + x) * 4;
        const r = rgba[offset];
        const g = rgba[offset + 1];
        const b = rgba[offset + 2];
        out[idx++] = colorSensitive
          ? Math.round(0.25 * r + 0.35 * Math.min(g, b) + 0.4 * b)
          : Math.round(0.299 * r + 0.587 * g + 0.114 * b);
      }
    }
    return out;
  };

  const isMidSwipe = hasSplitCardSeamFromRgba(rgba, width, height);
  return {
    top: sampleRect(0.16, 0.84, 0.41, 0.51, false),
    bottom: sampleRect(0.07, 0.51, 0.7, 0.87, true),
    hasAppraisalCard: !isMidSwipe && hasAppraisalOverlayFromRgba(rgba, width, height),
    isMidSwipe,
  };
}

export function bandMad(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let sum = 0;
  for (let i = 0; i < len; i++) sum += Math.abs(a[i] - b[i]);
  return sum / (len * 255);
}

export function signatureDifference(a: BandSignature, b: BandSignature): number {
  const topDiff = bandMad(a.top, b.top);
  const bottomDiff = bandMad(a.bottom, b.bottom);
  // Capture both combined UI shift and single-region changes (e.g. different IV bars on same species).
  return Math.max(topDiff * 0.4 + bottomDiff * 0.6, Math.max(topDiff, bottomDiff) * 0.9);
}

/**
 * Selects the *last* settled frame of each novel dwell window so animated IV bars
 * have finished filling before the next swipe/tap begins.
 * Settle tracking follows the static middle info card (`top`) so animated IV bars
 * neither drop fast taps nor double-capture a single dwell, while novelty compares
 * both `top` and settled `bottom` IV bars and honors explicit mid-swipe transitions.
 */
export function selectSettledNovelIndices(
  signatures: BandSignature[],
  sensitivity: VideoSensitivity,
  maxFrames = MAX_VIDEO_FRAMES,
  options?: { appraisalOnly?: boolean },
): number[] {
  if (!signatures.length) return [];
  const appraisalOnly = options?.appraisalOnly === true;
  if (signatures.length === 1) {
    if (appraisalOnly && signatures[0].hasAppraisalCard === false) return [];
    return [0];
  }
  const { settleThreshold, swipeThreshold, noveltyThreshold } =
    VIDEO_SENSITIVITY_PRESETS[sensitivity];
  const minDiffAfterTransition = noveltyThreshold * 0.42;
  const kept: number[] = [];
  let lastKeptSig: BandSignature | null = null;
  let sawTransitionSinceLastKept = true;
  let sawCardSwipeSinceLastKept = false;

  // Group consecutive static-card dwell runs and emit a safe settled index of each novel run.
  // When a dwell has >= 3 frames and the IV bars have already settled by runEnd - 1, prefer the
  // interior frame (runEnd - 1) so Pass-2 mobile VFR seeking has a full step of static buffer
  // before the outgoing swipe begins (preventing Pokémon-vs-IV desync).
  let runStart: BandSignature | null = null;
  let runFirstIdx: number | null = null;
  let runEnd: number | null = null;
  const bottomSettleLimit = settleThreshold * 1.15;

  const flushRun = () => {
    if (runEnd === null || runFirstIdx === null || kept.length >= maxFrames) {
      runStart = null;
      runFirstIdx = null;
      runEnd = null;
      return;
    }

    let chosenIdx = runEnd;
    if (runEnd - runFirstIdx >= 2) {
      const lastBotQuiet =
        bandMad(signatures[runEnd - 1].bottom, signatures[runEnd].bottom) <= bottomSettleLimit;
      const prevBotQuiet =
        bandMad(signatures[runEnd - 2].bottom, signatures[runEnd - 1].bottom) <= bottomSettleLimit;
      const prevTopQuieter =
        bandMad(signatures[runEnd - 2].top, signatures[runEnd - 1].top) <
        bandMad(signatures[runEnd - 1].top, signatures[runEnd].top) - 0.003;
      if (lastBotQuiet || (prevBotQuiet && prevTopQuieter)) {
        chosenIdx = runEnd - 1;
      }
    }

    const chosenSig = signatures[chosenIdx];
    if (appraisalOnly && (chosenSig.hasAppraisalCard === false || chosenSig.isMidSwipe)) {
      runStart = null;
      runFirstIdx = null;
      runEnd = null;
      return;
    }
    const topDiff = lastKeptSig ? bandMad(lastKeptSig.top, chosenSig.top) : 1;
    const diff = lastKeptSig ? signatureDifference(lastKeptSig, chosenSig) : 1;
    // If no card swipe occurred and the static name/HP strip is still the same Pokémon,
    // an earlier run was just the start of this dwell before IV bars finished filling —
    // upgrade the kept frame in place rather than emitting a duplicate.
    if (lastKeptSig && !sawCardSwipeSinceLastKept && topDiff < settleThreshold && kept.length > 0) {
      kept[kept.length - 1] = chosenIdx;
      lastKeptSig = chosenSig;
      sawTransitionSinceLastKept = false;
    } else {
      const isNovel =
        !lastKeptSig ||
        diff >= noveltyThreshold ||
        (sawTransitionSinceLastKept && diff >= minDiffAfterTransition) ||
        (sawCardSwipeSinceLastKept && diff >= 0.002);
      if (isNovel) {
        kept.push(chosenIdx);
        lastKeptSig = chosenSig;
        sawTransitionSinceLastKept = false;
        sawCardSwipeSinceLastKept = false;
      }
    }
    runStart = null;
    runFirstIdx = null;
    runEnd = null;
  };

  for (let i = 1; i < signatures.length; i++) {
    if (kept.length >= maxFrames) break;
    const prev = signatures[i - 1];
    const curr = signatures[i];
    const topMotion = bandMad(prev.top, curr.top);
    const driftFromStart = runStart ? bandMad(runStart.top, curr.top) : 0;

    if (prev.isMidSwipe || curr.isMidSwipe || topMotion >= swipeThreshold) {
      sawCardSwipeSinceLastKept = true;
      sawTransitionSinceLastKept = true;
    } else if (appraisalOnly && prev.hasAppraisalCard === false) {
      sawTransitionSinceLastKept = true;
    }

    const prevCardOk = !appraisalOnly || (prev.hasAppraisalCard !== false && !prev.isMidSwipe);
    const currCardOk = !appraisalOnly || (curr.hasAppraisalCard !== false && !curr.isMidSwipe);
    const sameDwell =
      prevCardOk &&
      currCardOk &&
      topMotion <= settleThreshold &&
      driftFromStart <= settleThreshold * 1.5;

    if (sameDwell) {
      if (!runStart) {
        runStart = prev;
        runFirstIdx = i - 1;
      }
      runEnd = i;
    } else {
      flushRun();
    }
  }
  flushRun();

  // Fallback for very short clips where frames never stabilized across two consecutive steps.
  if (!kept.length && !appraisalOnly) kept.push(Math.floor(signatures.length / 2));
  return kept;
}

function makeFrameId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `frame-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function canvasToJpegFrame(
  source: CanvasImageSource,
  naturalWidth: number,
  naturalHeight: number,
  cropTopStatusBar: boolean,
  meta: { sourceName: string; sourceKind: 'image' | 'video'; timestampSec?: number },
): ExtractedFrame {
  const { cropY, srcW, srcH, dstW, dstH } = computeResizeDimensions(
    naturalWidth,
    naturalHeight,
    cropTopStatusBar,
  );
  const canvas = document.createElement('canvas');
  canvas.width = dstW;
  canvas.height = dstH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D context is unavailable in this browser.');
  ctx.drawImage(source, 0, cropY, srcW, srcH, 0, 0, dstW, dstH);
  let pixelIvs: IvBarReading | null = null;
  try {
    const imageData = ctx.getImageData(0, 0, dstW, dstH);
    pixelIvs = readIvBarsFromRgba(imageData.data, dstW, dstH);
  } catch {
    pixelIvs = null;
  }
  const dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
  return {
    id: makeFrameId(),
    sourceName: meta.sourceName,
    sourceKind: meta.sourceKind,
    timestampSec: meta.timestampSec,
    dataUrl,
    mimeType: 'image/jpeg',
    width: dstW,
    height: dstH,
    included: true,
    pixelIvs,
  };
}

export async function extractImageFrame(
  file: File,
  cropTopStatusBar: boolean,
): Promise<ExtractedFrame> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(`Could not decode image "${file.name}".`));
      el.src = url;
    });
    return canvasToJpegFrame(img, img.naturalWidth, img.naturalHeight, cropTopStatusBar, {
      sourceName: file.name || 'Pasted screenshot',
      sourceKind: 'image',
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

function loadVideoElement(
  video: HTMLVideoElement,
  fileName: string,
  signal?: AbortSignal,
): Promise<void> {
  if (video.readyState >= 2) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Extraction aborted', 'AbortError'));
      return;
    }
    let settled = false;
    let metaFallbackTimer: ReturnType<typeof setTimeout> | undefined;
    const timeoutTimer = setTimeout(() => {
      finish(() =>
        reject(
          new Error(
            `Timed out loading video "${fileName}". Try trimming the clip or using MP4/H.264.`,
          ),
        ),
      );
    }, VIDEO_LOAD_TIMEOUT_MS);

    const cleanup = () => {
      clearTimeout(timeoutTimer);
      if (metaFallbackTimer !== undefined) clearTimeout(metaFallbackTimer);
      video.removeEventListener('loadeddata', onLoaded);
      video.removeEventListener('loadedmetadata', onMeta);
      video.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
    };

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };

    const onLoaded = () => finish(resolve);
    const onMeta = () => {
      // On mobile Safari, detached <video> elements can stall before firing loadeddata
      // until an explicit tiny seek nudges the first frame decode.
      metaFallbackTimer = setTimeout(() => {
        if (!settled && video.readyState >= 1) {
          try {
            video.currentTime = Math.min(0.01, Math.max(0, (video.duration || 0) / 2));
          } catch {
            /* ignore */
          }
          finish(resolve);
        }
      }, 1500);
    };
    const onError = () =>
      finish(() => reject(new Error(`Could not load video "${fileName}". Try MP4, MOV, or WebM.`)));
    const onAbort = () =>
      finish(() => reject(new DOMException('Extraction aborted', 'AbortError')));

    video.addEventListener('loadeddata', onLoaded, { once: true });
    video.addEventListener('loadedmetadata', onMeta, { once: true });
    video.addEventListener('error', onError, { once: true });
    signal?.addEventListener('abort', onAbort, { once: true });
    video.load();
  });
}

function seekVideoOnce(
  video: HTMLVideoElement,
  timeSec: number,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) return Promise.reject(new DOMException('Extraction aborted', 'AbortError'));
  // Avoid permanent stalls on mobile browsers when seeking to the exact current timestamp (e.g. t = 0).
  if (Math.abs(video.currentTime - timeSec) < 0.001 && video.readyState >= 2) {
    return Promise.resolve(true);
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      finish(() => resolve(false));
    }, VIDEO_SEEK_TIMEOUT_MS);

    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
    };

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };

    const onSeeked = () => finish(() => resolve(true));
    const onError = () => finish(() => reject(new Error('Could not seek screen recording frame.')));
    const onAbort = () =>
      finish(() => reject(new DOMException('Extraction aborted', 'AbortError')));

    video.addEventListener('seeked', onSeeked, { once: true });
    video.addEventListener('error', onError, { once: true });
    signal?.addEventListener('abort', onAbort, { once: true });
    video.currentTime = timeSec;
  });
}

async function seekVideoResilient(
  video: HTMLVideoElement,
  timeSec: number,
  duration: number,
  signal?: AbortSignal,
): Promise<boolean> {
  const ok = await seekVideoOnce(video, timeSec, signal);
  if (ok) return true;
  // Retry once with a tiny backward offset (deeper into the settled dwell, away from outgoing swipes).
  const nudged = Math.max(0, Math.min(Math.max(0, duration - 0.05), timeSec - 0.03));
  if (Math.abs(nudged - timeSec) >= 0.005) {
    return seekVideoOnce(video, nudged, signal);
  }
  return false;
}

export function isPass2SignatureAcceptable(
  expectedSig: BandSignature,
  actualSig: BandSignature,
  appraisalOnly: boolean,
): boolean {
  if (actualSig.isMidSwipe) return false;
  if (appraisalOnly && actualSig.hasAppraisalCard === false) return false;
  return signatureDifference(expectedSig, actualSig) < 0.03;
}

async function waitForVideoFrameFlush(maxWaitMs = 34, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new DOMException('Extraction aborted', 'AbortError');
  await new Promise<void>((resolve, reject) => {
    let done = false;
    let rafId: number | null = null;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = () =>
      finish(() => reject(new DOMException('Extraction aborted', 'AbortError')));
    const timer = setTimeout(() => finish(resolve), maxWaitMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(() => finish(resolve));
    }
  });
}

export async function extractVideoKeyframes(
  file: File,
  options: {
    cropTopStatusBar: boolean;
    sensitivity: VideoSensitivity;
    appraisalOnly?: boolean;
    maxFrames?: number;
    onProgress?: (progress: ExtractProgress) => void;
    signal?: AbortSignal;
  },
): Promise<ExtractedFrame[]> {
  const {
    cropTopStatusBar,
    sensitivity,
    appraisalOnly = true,
    maxFrames = MAX_VIDEO_FRAMES,
    onProgress,
    signal,
  } = options;
  const preset = VIDEO_SENSITIVITY_PRESETS[sensitivity];
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');

  try {
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.src = url;

    await loadVideoElement(video, file.name, signal);

    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    const width = video.videoWidth;
    const height = video.videoHeight;
    if (!width || !height) throw new Error(`Video "${file.name}" has no readable video track.`);

    const analysisW = 80;
    const analysisH = Math.max(80, Math.min(200, Math.round((height / width) * analysisW)));
    const analysisCanvas = document.createElement('canvas');
    analysisCanvas.width = analysisW;
    analysisCanvas.height = analysisH;
    const analysisCtx = analysisCanvas.getContext('2d', { willReadFrequently: true });
    if (!analysisCtx) throw new Error('Canvas 2D context is unavailable in this browser.');

    const sampleTimes: number[] = [];
    if (duration <= 0.05) {
      sampleTimes.push(0);
    } else {
      const maxEnd = Math.max(0, duration - 0.05);
      for (let t = 0; t <= maxEnd; t += preset.sampleStepSec) {
        sampleTimes.push(Number(t.toFixed(3)));
      }
      if (!sampleTimes.length || maxEnd - sampleTimes[sampleTimes.length - 1] > 0.15) {
        sampleTimes.push(Number(maxEnd.toFixed(3)));
      }
    }

    // Pass 1: collect lightweight static-UI signatures across the recording
    const signatures: BandSignature[] = [];
    const validTimes: number[] = [];
    for (let i = 0; i < sampleTimes.length; i++) {
      if (signal?.aborted) throw new DOMException('Extraction aborted', 'AbortError');
      const seeked = await seekVideoResilient(video, sampleTimes[i], duration, signal);
      if (seeked && video.readyState >= 2) {
        analysisCtx.drawImage(video, 0, 0, analysisW, analysisH);
        const imageData = analysisCtx.getImageData(0, 0, analysisW, analysisH);
        signatures.push(extractUiBandsFromRgba(imageData.data, analysisW, analysisH));
        validTimes.push(sampleTimes[i]);
      }
      if (i % 4 === 0 || i === sampleTimes.length - 1) {
        onProgress?.({
          sourceName: file.name,
          phase: 'video',
          current: i + 1,
          total: sampleTimes.length,
          framesFound: 0,
        });
      }
    }

    // Select dwell-end (last settled) frames so IV bars have finished animating.
    let chosenIndices = selectSettledNovelIndices(signatures, sensitivity, maxFrames, {
      appraisalOnly,
    });
    // If appraisal-only filter found nothing (e.g. non-standard dark theme or unusual aspect ratio),
    // gracefully fall back to all settled novel frames so the user still gets a preview.
    if (!chosenIndices.length && appraisalOnly) {
      chosenIndices = selectSettledNovelIndices(signatures, sensitivity, maxFrames, {
        appraisalOnly: false,
      });
    }

    // Pass 2: capture full-res cropped JPEGs only for the selected dwell-end keyframes.
    // Wait for a compositor frame tick after each GOP-jumping seek and verify the drawn
    // texture updated so Chromium never paints a stale previous frame onto the canvas.
    const frames: ExtractedFrame[] = [];
    let lastCapturedSig: BandSignature | null = null;
    for (let j = 0; j < chosenIndices.length; j++) {
      if (signal?.aborted) throw new DOMException('Extraction aborted', 'AbortError');
      const chosenIdx = chosenIndices[j];
      const timeSec = validTimes[chosenIdx];
      const expectedSig = signatures[chosenIdx];
      const seeked = await seekVideoResilient(video, timeSec, duration, signal);
      if (!seeked || video.readyState < 2) continue;

      await waitForVideoFrameFlush(34, signal);
      const readCurrentSig = () => {
        analysisCtx.drawImage(video, 0, 0, analysisW, analysisH);
        return extractUiBandsFromRgba(
          analysisCtx.getImageData(0, 0, analysisW, analysisH).data,
          analysisW,
          analysisH,
        );
      };
      let actualSig = readCurrentSig();
      if (
        lastCapturedSig &&
        signatureDifference(lastCapturedSig, expectedSig) >= 0.012 &&
        signatureDifference(lastCapturedSig, actualSig) < 0.002
      ) {
        for (let retry = 0; retry < 2; retry++) {
          await waitForVideoFrameFlush(60, signal);
          actualSig = readCurrentSig();
          if (signatureDifference(lastCapturedSig, actualSig) >= 0.002) break;
        }
      }

      // If VFR hardware seeking landed on a mid-swipe frame or drifted from Pass 1,
      // step backward into the static dwell (away from outgoing swipes) to recover a clean frame.
      let captureTime = timeSec;
      if (!isPass2SignatureAcceptable(expectedSig, actualSig, appraisalOnly)) {
        let bestTime = captureTime;
        let bestSig = actualSig;
        let bestDiff = signatureDifference(expectedSig, actualSig);
        let currentSeekTime = captureTime;
        for (const offsetSec of [-0.08, -0.16, 0.05]) {
          const candidateTime = Math.max(
            0,
            Math.min(Math.max(0, duration - 0.05), timeSec + offsetSec),
          );
          if (Math.abs(candidateTime - currentSeekTime) < 0.01) continue;
          const retrySeeked = await seekVideoResilient(video, candidateTime, duration, signal);
          if (!retrySeeked || video.readyState < 2) continue;
          await waitForVideoFrameFlush(34, signal);
          currentSeekTime = candidateTime;
          const candSig = readCurrentSig();
          const candDiff = signatureDifference(expectedSig, candSig);
          const candAcceptable = isPass2SignatureAcceptable(expectedSig, candSig, appraisalOnly);
          const bestAcceptable = isPass2SignatureAcceptable(expectedSig, bestSig, appraisalOnly);
          if (
            (candAcceptable && !bestAcceptable) ||
            (candAcceptable === bestAcceptable && !candSig.isMidSwipe && bestSig.isMidSwipe) ||
            (candAcceptable === bestAcceptable && candDiff < bestDiff)
          ) {
            bestTime = candidateTime;
            bestSig = candSig;
            bestDiff = candDiff;
            if (candAcceptable) break;
          }
        }
        if (Math.abs(bestTime - currentSeekTime) >= 0.005) {
          const finalSeeked = await seekVideoResilient(video, bestTime, duration, signal);
          if (finalSeeked && video.readyState >= 2) {
            await waitForVideoFrameFlush(34, signal);
            actualSig = readCurrentSig();
            captureTime = bestTime;
          }
        } else if (bestTime !== captureTime) {
          actualSig = bestSig;
          captureTime = bestTime;
        }
      }

      // Never emit a mid-swipe frame with mismatched Pokémon & IVs when appraisal filter is enabled.
      if (appraisalOnly && (actualSig.isMidSwipe || actualSig.hasAppraisalCard === false)) {
        continue;
      }
      lastCapturedSig = actualSig;

      frames.push(
        canvasToJpegFrame(video, width, height, cropTopStatusBar, {
          sourceName: file.name,
          sourceKind: 'video',
          timestampSec: captureTime,
        }),
      );
      onProgress?.({
        sourceName: file.name,
        phase: 'video',
        current: j + 1,
        total: chosenIndices.length,
        framesFound: frames.length,
      });
    }

    return frames;
  } finally {
    // Explicitly release mobile hardware video decoder surfaces before revoking blob URL.
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

export async function extractMediaFiles(
  files: File[],
  options: {
    cropTopStatusBar: boolean;
    sensitivity: VideoSensitivity;
    appraisalOnly?: boolean;
    maxFrames?: number;
    onProgress?: (progress: ExtractProgress) => void;
    signal?: AbortSignal;
  },
): Promise<ExtractedFrame[]> {
  const out: ExtractedFrame[] = [];
  for (let i = 0; i < files.length; i++) {
    if (options.signal?.aborted) throw new DOMException('Extraction aborted', 'AbortError');
    const file = files[i];
    if (file.type.startsWith('video/') || /\.(mp4|mov|webm|m4v|mkv)$/i.test(file.name)) {
      const videoFrames = await extractVideoKeyframes(file, options);
      out.push(...videoFrames);
    } else if (
      file.type.startsWith('image/') ||
      /\.(png|jpe?g|webp|heic|heif|bmp|gif)$/i.test(file.name)
    ) {
      options.onProgress?.({
        sourceName: file.name || 'Pasted screenshot',
        phase: 'image',
        current: i + 1,
        total: files.length,
        framesFound: out.length,
      });
      const frame = await extractImageFrame(file, options.cropTopStatusBar);
      out.push(frame);
    }
  }
  return out;
}
