import type { IVs } from '../types';

export type IvStatField = 'attackIv' | 'defenseIv' | 'hpIv';

export type IvBarReading = {
  ivs: IVs;
  rawIvs: [number, number, number];
  uncertainFields: IvStatField[];
  barBounds: {
    left: number;
    right: number;
    div1: number;
    div2: number;
    rowCenters: [number, number, number];
  };
};

type Rgb = [number, number, number];

type HorizontalRun = {
  start: number;
  end: number;
  width: number;
};

type BarBand = {
  yStart: number;
  yEnd: number;
  yCenter: number;
  height: number;
  left: number;
  right: number;
};

const STAT_FIELDS: readonly IvStatField[] = ['attackIv', 'defenseIv', 'hpIv'];

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : v;
}

function medianNumber(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function percentileNumber(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)));
  return sorted[idx];
}

function isBrightCardWhite(r: number, g: number, b: number): boolean {
  const minC = Math.min(r, g, b);
  const maxC = Math.max(r, g, b);
  return maxC >= 232 && minC >= 200 && maxC - minC <= 45;
}

function normalizeRgb(r: number, g: number, b: number, bg: Rgb): Rgb {
  return [
    clampByte((r * 255) / Math.max(200, bg[0])),
    clampByte((g * 255) / Math.max(200, bg[1])),
    clampByte((b * 255) / Math.max(200, bg[2])),
  ];
}

function isPinkFillRgb(r: number, g: number, b: number): boolean {
  // Full 15-IV bars in Pokémon GO are salmon-pink (~RGB 214,130,130): G ≈ B with high R - G.
  return r >= 165 && r - g >= 35 && r - b >= 35 && g - b <= 24 && b - g <= 28;
}

function isOrangeFillRgb(r: number, g: number, b: number): boolean {
  // Partial 1–14 IV bars are warm orange/amber (~RGB 225,151,66): strong R - B and G - B.
  if (isPinkFillRgb(r, g, b)) return false;
  return r >= 170 && r - b >= 42 && g >= 85 && g - b >= 18 && r - g >= 12;
}

function isEmptyTrackRgb(r: number, g: number, b: number): boolean {
  // Unfilled IV bar track is neutral light gray (~RGB 224,224,224) against white (~255).
  const minC = Math.min(r, g, b);
  const maxC = Math.max(r, g, b);
  return maxC <= 241 && minC >= 160 && maxC - minC <= 18;
}

function isBarPixelRgb(r: number, g: number, b: number): boolean {
  return isPinkFillRgb(r, g, b) || isOrangeFillRgb(r, g, b) || isEmptyTrackRgb(r, g, b);
}

function lumaRgb(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function fillChromaRgb(r: number, g: number, b: number): number {
  return Math.max(0, r - Math.min(g, b));
}

function findWhiteRunsInRow(rgba: Uint8ClampedArray, width: number, y: number): HorizontalRun[] {
  const runs: HorizontalRun[] = [];
  const rowOffset = y * width * 4;
  let runStart = -1;
  let gap = 0;

  for (let x = 0; x < width; x++) {
    const off = rowOffset + x * 4;
    const white = isBrightCardWhite(rgba[off], rgba[off + 1], rgba[off + 2]);
    if (white) {
      if (runStart < 0) runStart = x;
      gap = 0;
    } else if (runStart >= 0) {
      gap++;
      // Allow a 1px JPEG/anti-aliasing speck without breaking a white card row.
      if (gap > 1) {
        const end = x - gap;
        runs.push({ start: runStart, end, width: end - runStart + 1 });
        runStart = -1;
        gap = 0;
      }
    }
  }
  if (runStart >= 0) {
    const end = width - 1 - gap;
    runs.push({ start: runStart, end, width: end - runStart + 1 });
  }
  return runs;
}

/**
 * Dynamically locates the white bottom-left IV appraisal card across any phone/tablet
 * aspect ratio while rejecting wide full-screen white panels (info card & bottom dialogue box).
 */
function findIvCardRect(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): { left: number; right: number; top: number; bottom: number; bg: Rgb } | null {
  const yMin = Math.floor(height * 0.48);
  const yMax = Math.min(height - 1, Math.floor(height * 0.96));

  type RowInfo = {
    y: number;
    isWideWhite: boolean;
    cardRun: HorizontalRun | null;
  };
  const rows: RowInfo[] = [];

  for (let y = yMin; y <= yMax; y++) {
    const runs = findWhiteRunsInRow(rgba, width, y);
    const maxRun = runs.reduce<HorizontalRun | null>(
      (best, r) => (!best || r.width > best.width ? r : best),
      null,
    );
    const isWideWhite = Boolean(maxRun && maxRun.width >= width * 0.72);
    let cardRun: HorizontalRun | null = null;
    if (!isWideWhite) {
      for (const r of runs) {
        if (
          r.start >= width * 0.01 &&
          r.start <= width * 0.36 &&
          r.end <= width * 0.68 &&
          r.width >= width * 0.18 &&
          r.width <= width * 0.58
        ) {
          if (!cardRun || r.width > cardRun.width) cardRun = r;
        }
      }
    }
    rows.push({ y, isWideWhite, cardRun });
  }

  // Group card rows vertically, bridging across bar/label rows (up to 6% of height)
  // while stopping cleanly at any full-width white panel (e.g. bottom catch-location dialogue box).
  const maxBridgeGap = Math.max(12, Math.round(height * 0.065));
  type Cluster = { rows: RowInfo[]; top: number; bottom: number };
  const clusters: Cluster[] = [];
  let current: Cluster | null = null;
  let lastCardY = -1;

  for (const row of rows) {
    if (row.isWideWhite) {
      if (current) {
        clusters.push(current);
        current = null;
      }
      continue;
    }
    if (row.cardRun) {
      if (current && row.y - lastCardY <= maxBridgeGap) {
        current.rows.push(row);
        current.bottom = row.y;
      } else {
        if (current) clusters.push(current);
        current = { rows: [row], top: row.y, bottom: row.y };
      }
      lastCardY = row.y;
    }
  }
  if (current) clusters.push(current);

  const validClusters = clusters.filter((c) => {
    const h = c.bottom - c.top + 1;
    return c.rows.length >= Math.max(8, Math.round(height * 0.02)) && h >= height * 0.08;
  });
  if (!validClusters.length) return null;

  // Prefer the tallest valid IV card cluster (and lower on screen on ties).
  validClusters.sort((a, b) => {
    const scoreA = a.bottom - a.top + a.rows.length;
    const scoreB = b.bottom - b.top + b.rows.length;
    return scoreB - scoreA || b.bottom - a.bottom;
  });
  const best = validClusters[0];

  // Use the lower two-thirds of card rows to determine exact left/right edges so the circular
  // star badge overlapping the top-left corner of the IV card never narrows cardLeft.
  const lowerStartIdx = Math.floor(best.rows.length / 3);
  const edgeRows = best.rows.slice(lowerStartIdx);
  const left = Math.round(
    percentileNumber(
      edgeRows.map((r) => r.cardRun!.start),
      0.2,
    ),
  );
  const right = Math.round(medianNumber(edgeRows.map((r) => r.cardRun!.end)));
  if (right - left < width * 0.18) return null;

  // Sample blank white padding rows inside the card to estimate adaptive card white balance.
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  const sampleLeft = left + Math.round((right - left) * 0.12);
  const sampleRight = right - Math.round((right - left) * 0.12);
  const stepX = Math.max(1, Math.floor((sampleRight - sampleLeft) / 16));
  const stepRow = Math.max(1, Math.floor(best.rows.length / 12));
  for (let i = 0; i < best.rows.length; i += stepRow) {
    const y = best.rows[i].y;
    const rowOff = y * width * 4;
    for (let x = sampleLeft; x <= sampleRight; x += stepX) {
      const off = rowOff + x * 4;
      const r = rgba[off];
      const g = rgba[off + 1];
      const b = rgba[off + 2];
      if (isBrightCardWhite(r, g, b)) {
        rs.push(r);
        gs.push(g);
        bs.push(b);
      }
    }
  }
  const bg: Rgb = rs.length
    ? [medianNumber(rs), medianNumber(gs), medianNumber(bs)]
    : [255, 255, 255];

  return { left, right, top: best.top, bottom: best.bottom, bg };
}

function findThreeBarBands(
  rgba: Uint8ClampedArray,
  width: number,
  card: { left: number; right: number; top: number; bottom: number; bg: Rgb },
): [BarBand, BarBand, BarBand] | null {
  const cardWidth = card.right - card.left + 1;
  const cardHeight = card.bottom - card.top + 1;
  const scanLeft = card.left + Math.max(3, Math.round(cardWidth * 0.04));
  const scanRight = card.right - Math.max(3, Math.round(cardWidth * 0.04));

  type RowSpan = { y: number; left: number; right: number };
  const barRows: RowSpan[] = [];

  for (let y = card.top; y <= card.bottom; y++) {
    const rowOff = y * width * 4;
    let first = -1;
    let last = -1;
    let count = 0;
    for (let x = scanLeft; x <= scanRight; x++) {
      const off = rowOff + x * 4;
      const [nr, ng, nb] = normalizeRgb(rgba[off], rgba[off + 1], rgba[off + 2], card.bg);
      if (isBarPixelRgb(nr, ng, nb)) {
        if (first < 0) first = x;
        last = x;
        count++;
      }
    }
    if (first < 0) continue;
    const span = last - first + 1;
    // A true IV bar spans ~65–85% of card width continuously (allowing ~4–10% for the 2 white dividers).
    if (span >= cardWidth * 0.55 && count / span >= 0.75) {
      barRows.push({ y, left: first, right: last });
    }
  }

  // Group contiguous bar rows into bands (allowing a 1px gap).
  const bands: BarBand[] = [];
  let run: RowSpan[] = [];
  const flush = () => {
    if (!run.length) return;
    const yStart = run[0].y;
    const yEnd = run[run.length - 1].y;
    const height = yEnd - yStart + 1;
    if (height >= 2 && height <= Math.max(24, cardHeight * 0.16)) {
      bands.push({
        yStart,
        yEnd,
        yCenter: (yStart + yEnd) / 2,
        height,
        left: Math.round(medianNumber(run.map((r) => r.left))),
        right: Math.round(medianNumber(run.map((r) => r.right))),
      });
    }
    run = [];
  };

  for (const r of barRows) {
    if (run.length && r.y - run[run.length - 1].y > 1) {
      flush();
    }
    run.push(r);
  }
  flush();

  if (bands.length < 3) return null;

  // Choose the best equally-spaced horizontal-aligned triplet of bars.
  let bestTriplet: [BarBand, BarBand, BarBand] | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (let i = 0; i < bands.length - 2; i++) {
    for (let j = i + 1; j < bands.length - 1; j++) {
      for (let k = j + 1; k < bands.length; k++) {
        const b0 = bands[i];
        const b1 = bands[j];
        const b2 = bands[k];
        const gap1 = b1.yCenter - b0.yCenter;
        const gap2 = b2.yCenter - b1.yCenter;
        const avgGap = (gap1 + gap2) / 2;
        const avgHeight = (b0.height + b1.height + b2.height) / 3;

        if (avgGap < Math.max(avgHeight * 2.0, cardHeight * 0.14)) continue;
        if (avgGap > cardHeight * 0.45) continue;
        const gapDiff = Math.abs(gap1 - gap2);
        if (gapDiff > Math.max(3, avgGap * 0.16)) continue;

        const leftSpread =
          Math.max(b0.left, b1.left, b2.left) - Math.min(b0.left, b1.left, b2.left);
        const rightSpread =
          Math.max(b0.right, b1.right, b2.right) - Math.min(b0.right, b1.right, b2.right);
        const maxAlignTol = Math.max(5, cardWidth * 0.06);
        if (leftSpread > maxAlignTol || rightSpread > maxAlignTol) continue;

        const heightSpread =
          Math.max(b0.height, b1.height, b2.height) - Math.min(b0.height, b1.height, b2.height);
        if (heightSpread > Math.max(4, avgHeight * 0.5)) continue;

        const score = gapDiff * 3 + leftSpread + rightSpread + heightSpread;
        if (score < bestScore) {
          bestScore = score;
          bestTriplet = [b0, b1, b2];
        }
      }
    }
  }

  return bestTriplet;
}

function coreRowRange(band: BarBand): [number, number] {
  const trim = Math.floor(band.height * 0.22);
  const start = Math.min(band.yEnd, band.yStart + trim);
  const end = Math.max(start, band.yEnd - trim);
  return [start, end];
}

function measureDividerCenter(
  lumaProfile: number[],
  barLeft: number,
  expectedOffset: number,
  searchHalfWindow: number,
): { center: number; leftEdge: number; rightEdge: number; contrast: number } | null {
  const n = lumaProfile.length;
  const lo = Math.max(3, Math.floor(expectedOffset - searchHalfWindow));
  const hi = Math.min(n - 4, Math.ceil(expectedOffset + searchHalfWindow));
  if (lo >= hi) return null;

  let peakIdx = lo;
  let peakVal = -1;
  for (let i = lo; i <= hi; i++) {
    if (lumaProfile[i] > peakVal) {
      peakVal = lumaProfile[i];
      peakIdx = i;
    }
  }

  // Compare divider peak against surrounding interior bar columns on both sides.
  const neighbors: number[] = [];
  for (let d = 4; d <= 9; d++) {
    if (peakIdx - d >= 1) neighbors.push(lumaProfile[peakIdx - d]);
    if (peakIdx + d <= n - 2) neighbors.push(lumaProfile[peakIdx + d]);
  }
  if (neighbors.length < 4) return null;
  const baseline = medianNumber(neighbors);
  const contrast = peakVal - baseline;
  if (contrast < 12) return null;

  // Measure divider edges at the half-maximum threshold above baseline.
  const halfThreshold = baseline + contrast * 0.45;
  let leftIdx = peakIdx;
  while (leftIdx > lo && lumaProfile[leftIdx - 1] >= halfThreshold) leftIdx--;
  let rightIdx = peakIdx;
  while (rightIdx < hi && lumaProfile[rightIdx + 1] >= halfThreshold) rightIdx++;

  // Reject abnormally wide bright gaps (> 6% of bar width).
  if (rightIdx - leftIdx + 1 > Math.max(6, n * 0.06)) return null;

  // Brightness-weighted centroid within [leftIdx, rightIdx] for sub-pixel precision.
  let weightSum = 0;
  let weightedPos = 0;
  for (let i = leftIdx; i <= rightIdx; i++) {
    const w = Math.max(0.1, lumaProfile[i] - baseline);
    weightSum += w;
    weightedPos += i * w;
  }
  const centerOffset = weightSum > 0 ? weightedPos / weightSum : (leftIdx + rightIdx) / 2;

  return {
    center: barLeft + centerOffset,
    leftEdge: barLeft + leftIdx - 0.5,
    rightEdge: barLeft + rightIdx + 0.5,
    contrast,
  };
}

function measureSingleBarIv(
  rgba: Uint8ClampedArray,
  width: number,
  bg: Rgb,
  band: BarBand,
  geometry: {
    barLeft: number;
    barRight: number;
    div1Left: number;
    div1Right: number;
    div2Left: number;
    div2Right: number;
  },
): { iv: number; rawIv: number; uncertain: boolean } {
  const { barLeft, barRight, div1Left, div1Right, div2Left, div2Right } = geometry;
  const barWidth = barRight - barLeft + 1;
  const [y0, y1] = coreRowRange(band);
  const coreRows = y1 - y0 + 1;

  const chromas = new Float32Array(barWidth);
  const isFill = new Uint8Array(barWidth);
  const isPink = new Uint8Array(barWidth);
  let pinkCount = 0;
  let orangeCount = 0;
  let fillCount = 0;
  const fillChromas: number[] = [];

  for (let i = 0; i < barWidth; i++) {
    const x = barLeft + i;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    for (let y = y0; y <= y1; y++) {
      const off = (y * width + x) * 4;
      const [nr, ng, nb] = normalizeRgb(rgba[off], rgba[off + 1], rgba[off + 2], bg);
      sumR += nr;
      sumG += ng;
      sumB += nb;
    }
    const r = sumR / coreRows;
    const g = sumG / coreRows;
    const b = sumB / coreRows;
    const chroma = fillChromaRgb(r, g, b);
    chromas[i] = chroma;

    const inDivider =
      (x >= div1Left - 1 && x <= div1Right + 1) || (x >= div2Left - 1 && x <= div2Right + 1);
    if (inDivider) continue;

    if (isPinkFillRgb(r, g, b)) {
      isPink[i] = 1;
      isFill[i] = 1;
      pinkCount++;
      fillCount++;
      fillChromas.push(chroma);
    } else if (isOrangeFillRgb(r, g, b)) {
      isFill[i] = 1;
      orangeCount++;
      fillCount++;
      fillChromas.push(chroma);
    }
  }

  // Case 1: Full 15-IV pink/salmon bar.
  if (pinkCount >= barWidth * 0.65 && pinkCount > orangeCount * 2) {
    return { iv: 15, rawIv: 15, uncertain: false };
  }

  // Case 2: Empty 0-IV bar.
  if (fillCount < Math.max(2, barWidth * 0.025)) {
    return { iv: 0, rawIv: 0, uncertain: false };
  }

  // Case 3: Contiguous left-to-right fill tracking (bridging the two white dividers).
  const interiorChroma = medianNumber(fillChromas);
  const edgeThreshold = Math.max(32, interiorChroma * 0.48);

  let lastFilledIdx = -1;
  let consecutiveEmpty = 0;
  for (let i = 0; i < barWidth; i++) {
    const x = barLeft + i;
    const inDivider =
      (x >= div1Left - 1.5 && x <= div1Right + 1.5) ||
      (x >= div2Left - 1.5 && x <= div2Right + 1.5);
    if (inDivider) continue;

    if (isFill[i] || chromas[i] >= edgeThreshold) {
      lastFilledIdx = i;
      consecutiveEmpty = 0;
    } else if (lastFilledIdx >= 0) {
      consecutiveEmpty++;
      // Stop once we hit sustained empty gray track so stray warm noise cannot inflate fillEnd.
      if (consecutiveEmpty >= 3) break;
    } else if (i > Math.max(5, barWidth * 0.08)) {
      // Bar never started near barLeft — treat as empty.
      break;
    }
  }

  if (lastFilledIdx < 0) {
    return { iv: 0, rawIv: 0, uncertain: false };
  }

  // Sub-pixel edge refinement using linear chroma interpolation across the drop-off pixel.
  let fillEndX = barLeft + lastFilledIdx + 0.5;
  if (lastFilledIdx + 1 < barWidth) {
    const nextX = barLeft + lastFilledIdx + 1;
    const nextInDivider =
      (nextX >= div1Left - 1 && nextX <= div1Right + 1) ||
      (nextX >= div2Left - 1 && nextX <= div2Right + 1);
    const c0 = chromas[lastFilledIdx];
    const c1 = chromas[lastFilledIdx + 1];
    if (!nextInDivider && c0 >= edgeThreshold && c1 < edgeThreshold && c0 > c1) {
      const frac = (c0 - edgeThreshold) / (c0 - c1);
      fillEndX = barLeft + lastFilledIdx + frac;
    }
  }

  // Segment-anchored mapping eliminates divider-width bias across all 3 five-point segments.
  const seg1Start = barLeft - 0.5;
  const seg1Width = Math.max(1, div1Left - seg1Start);
  const seg2Width = Math.max(1, div2Left - div1Right);
  const seg3End = barRight + 0.5;
  const seg3Width = Math.max(1, seg3End - div2Right);

  let rawIv: number;
  if (fillEndX <= div1Right + 0.75) {
    const clamped = Math.min(div1Left, Math.max(seg1Start, fillEndX));
    rawIv = (5 * (clamped - seg1Start)) / seg1Width;
  } else if (fillEndX <= div2Right + 0.75) {
    const clamped = Math.min(div2Left, Math.max(div1Right, fillEndX));
    rawIv = 5 + (5 * (clamped - div1Right)) / seg2Width;
  } else {
    const clamped = Math.min(seg3End, Math.max(div2Right, fillEndX));
    rawIv = 10 + (5 * (clamped - div2Right)) / seg3Width;
  }

  rawIv = Math.min(15, Math.max(0, rawIv));
  const rounded = Math.min(15, Math.max(0, Math.round(rawIv)));
  const uncertain = Math.abs(rawIv - rounded) > 0.34;
  return {
    iv: rounded,
    rawIv: Number(rawIv.toFixed(2)),
    uncertain,
  };
}

/**
 * Deterministically reads Pokémon GO Attack / Defense / HP IV bars (0–15) directly from
 * raw RGBA pixels, returning `null` if a valid 3-bar appraisal card with 1/3 & 2/3 dividers
 * cannot be verified (allowing graceful fallback to vision-model readings).
 */
export function readIvBarsFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): IvBarReading | null {
  if (width < 120 || height < 180 || rgba.length < width * height * 4) {
    return null;
  }

  const card = findIvCardRect(rgba, width, height);
  if (!card) return null;

  const bands = findThreeBarBands(rgba, width, card);
  if (!bands) return null;

  // Pool core rows across all 3 bars to measure exact shared left/right edges & vertical dividers.
  const scanLeft = Math.max(card.left + 2, Math.min(...bands.map((b) => b.left)) - 6);
  const scanRight = Math.min(card.right - 2, Math.max(...bands.map((b) => b.right)) + 6);
  const scanWidth = scanRight - scanLeft + 1;
  if (scanWidth < 45) return null;

  const colBarRatio = new Float32Array(scanWidth);
  const colLuma = new Float32Array(scanWidth);
  const ranges = bands.map(coreRowRange);
  const totalCoreRows = ranges.reduce((sum, [y0, y1]) => sum + (y1 - y0 + 1), 0);

  for (let i = 0; i < scanWidth; i++) {
    const x = scanLeft + i;
    let barHits = 0;
    let lumaSum = 0;
    for (let b = 0; b < 3; b++) {
      const [y0, y1] = ranges[b];
      for (let y = y0; y <= y1; y++) {
        const off = (y * width + x) * 4;
        const [nr, ng, nb] = normalizeRgb(rgba[off], rgba[off + 1], rgba[off + 2], card.bg);
        if (isBarPixelRgb(nr, ng, nb)) barHits++;
        lumaSum += lumaRgb(nr, ng, nb);
      }
    }
    colBarRatio[i] = barHits / totalCoreRows;
    colLuma[i] = lumaSum / totalCoreRows;
  }

  let leftOffset = -1;
  let rightOffset = -1;
  for (let i = 0; i < scanWidth; i++) {
    if (colBarRatio[i] >= 0.45) {
      if (leftOffset < 0) leftOffset = i;
      rightOffset = i;
    }
  }
  if (leftOffset < 0 || rightOffset - leftOffset + 1 < 45) return null;

  const barLeft = scanLeft + leftOffset;
  const barRight = scanLeft + rightOffset;
  const barWidth = barRight - barLeft + 1;
  const barLumaProfile = Array.from(colLuma.subarray(leftOffset, rightOffset + 1));

  const searchHalfWindow = Math.max(4, barWidth * 0.055);
  const div1 = measureDividerCenter(barLumaProfile, barLeft, barWidth / 3, searchHalfWindow);
  const div2 = measureDividerCenter(barLumaProfile, barLeft, (barWidth * 2) / 3, searchHalfWindow);
  if (!div1 || !div2) return null;

  const div1Rel = (div1.center - barLeft) / barWidth;
  const div2Rel = (div2.center - barLeft) / barWidth;
  if (div1Rel < 0.29 || div1Rel > 0.38 || div2Rel < 0.62 || div2Rel > 0.71) {
    return null;
  }

  const geometry = {
    barLeft,
    barRight,
    div1Left: div1.leftEdge,
    div1Right: div1.rightEdge,
    div2Left: div2.leftEdge,
    div2Right: div2.rightEdge,
  };

  const results = bands.map((band) => measureSingleBarIv(rgba, width, card.bg, band, geometry));
  const ivs: IVs = [results[0].iv, results[1].iv, results[2].iv];
  const rawIvs: [number, number, number] = [results[0].rawIv, results[1].rawIv, results[2].rawIv];
  const uncertainFields: IvStatField[] = [];
  for (let i = 0; i < 3; i++) {
    if (results[i].uncertain) uncertainFields.push(STAT_FIELDS[i]);
  }

  return {
    ivs,
    rawIvs,
    uncertainFields,
    barBounds: {
      left: barLeft,
      right: barRight,
      div1: Number(div1.center.toFixed(1)),
      div2: Number(div2.center.toFixed(1)),
      rowCenters: [
        Number(bands[0].yCenter.toFixed(1)),
        Number(bands[1].yCenter.toFixed(1)),
        Number(bands[2].yCenter.toFixed(1)),
      ],
    },
  };
}
