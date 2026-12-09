import { describe, expect, it } from 'vitest';
import express from 'express';
import { readFileSync } from 'node:fs';
import { IncomingMessage, ServerResponse } from 'node:http';
import { PassThrough } from 'node:stream';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import pointer from '../src/data/current.json';
import type { Catalog, IVs } from '../src/types';
import { statsAt } from '../src/lib/calculator';
import {
  matchAppraisalSpecies,
  resolveAppraisalSpeciesAndVerify,
  verifyAppraisalStats,
} from '../src/lib/appraisalVerify';
import {
  computeResizeDimensions,
  extractUiBandsFromRgba,
  hasAppraisalOverlayFromRgba,
  hasSplitCardSeamFromRgba,
  isPass2SignatureAcceptable,
  selectSettledNovelIndices,
  signatureDifference,
  type BandSignature,
} from '../src/lib/frameExtract';
import {
  createServerApp,
  handleScanAppraisal,
  PRODUCTION_CSP,
  resolveGeminiModels,
  runWithModelFallback,
  ScanGuard,
  selectCompressionEncoding,
  validateScanFrames,
  withTimeout,
} from '../server';
import { createWorkerHandler } from '../worker';
import { readIvBarsFromRgba } from '../src/lib/ivBarReader';
import {
  computeChunkRetryDelaySec,
  isNonRetryableQuotaError,
  mergePixelIvReading,
  sanitizeScanQueue,
  toLibraryEntry,
  type ScannedItem,
} from '../src/components/scanner/scannerHelpers';
import {
  createWakeLockController,
  type WakeLockSentinelLike,
  type WakeLockState,
} from '../src/hooks/useScreenWakeLock';

const data = JSON.parse(readFileSync(`public${pointer.file}`, 'utf8')) as Catalog;
const byId = new Map(data.species.map((p) => [p.id, p]));

describe('matchAppraisalSpecies', () => {
  it('matches regular and shadow forms while avoiding temporary Megas unless hinted', () => {
    const regular = matchAppraisalSpecies(data.species, {
      speciesName: 'Charizard',
      formHints: [],
      isShadow: false,
      gender: 'unknown',
    });
    expect(regular.best?.id).toBe('charizard');
    expect(regular.candidates.length).toBeGreaterThan(1);

    const shadow = matchAppraisalSpecies(data.species, {
      speciesName: 'Duskull',
      formHints: [],
      isShadow: true,
      gender: 'unknown',
    });
    expect(shadow.best?.id).toBe('duskull_shadow');

    const megaY = matchAppraisalSpecies(data.species, {
      speciesName: 'Charizard',
      formHints: ['Mega Y'],
      isShadow: false,
      gender: 'unknown',
    });
    expect(megaY.best?.id).toBe('charizard_mega_y');
  });

  it('respects regional, origin, and gender form hints', () => {
    expect(
      matchAppraisalSpecies(data.species, {
        speciesName: 'Marowak',
        formHints: ['Alola'],
        isShadow: false,
        gender: 'unknown',
      }).best?.id,
    ).toBe('marowak_alolan');

    expect(
      matchAppraisalSpecies(data.species, {
        speciesName: 'Giratina',
        formHints: ['Origin'],
        isShadow: false,
        gender: 'unknown',
      }).best?.id,
    ).toBe('giratina_origin');

    expect(
      matchAppraisalSpecies(data.species, {
        speciesName: 'Oinkologne',
        formHints: [],
        isShadow: false,
        gender: 'female',
      }).best?.id,
    ).toBe('oinkologne_female');
  });
});

describe('verifyAppraisalStats', () => {
  it('verifies exact CP and HP across legal half-levels and prefers whole levels', () => {
    const dusclops = byId.get('dusclops')!;
    const ivs: IVs = [1, 12, 13];
    const at25 = statsAt(dusclops.baseStats!, ivs, 25, data.cpm);
    const verified = verifyAppraisalStats(dusclops, ivs, at25.cp, at25.hp, data.cpm);
    expect(verified.status).toBe('verified');
    expect(verified.inferredLevel).toBe(25);
    expect(verified.hpMatched).toBe(true);
    expect(verified.suggestions).toEqual([]);

    const at44Half = statsAt(dusclops.baseStats!, ivs, 44.5, data.cpm);
    const halfVerified = verifyAppraisalStats(dusclops, ivs, at44Half.cp, at44Half.hp, data.cpm);
    expect(halfVerified.status).toBe('verified');
    expect(halfVerified.inferredLevel).toBe(44.5);
  });

  it('suggests nearby ±1 IV fixes ranked by HP match, Manhattan delta, and uncertainFields', () => {
    const mewtwo = byId.get('mewtwo')!;
    const trueIvs: IVs = [15, 14, 13];
    const trueStats = statsAt(mewtwo.baseStats!, trueIvs, 40, data.cpm);
    // Simulate Gemini misreading Defense IV off by 1 (15/13/13) and flagging defenseIv uncertain
    const offByOne: IVs = [15, 13, 13];
    const result = verifyAppraisalStats(mewtwo, offByOne, trueStats.cp, trueStats.hp, data.cpm, [
      'defenseIv',
    ]);
    expect(result.status).toBe('mismatch');
    expect(result.suggestions.length).toBeGreaterThan(0);
    expect(result.suggestions.length).toBeLessThanOrEqual(6);
    expect(result.suggestions[0].ivs).toEqual(trueIvs);
    expect(result.suggestions[0].level).toBe(40);
    expect(result.suggestions[0].hpMatched).toBe(true);
    expect(result.suggestions[0].changes).toEqual(['Def +1']);
  });

  it('expands search to ±2 when no ±1 spread matches the visible CP', () => {
    const mewtwo = byId.get('mewtwo')!;
    const trueIvs: IVs = [15, 15, 15];
    // At max legal level 51, no ±1 spread from [13, 15, 15] can reach the hundo CP.
    const trueStats = statsAt(mewtwo.baseStats!, trueIvs, 51, data.cpm);
    const offByTwo: IVs = [13, 15, 15];
    const result = verifyAppraisalStats(mewtwo, offByTwo, trueStats.cp, trueStats.hp, data.cpm, [
      'attackIv',
    ]);
    expect(result.status).toBe('mismatch');
    expect(result.suggestions.some((s) => s.ivs.join('/') === '15/15/15' && s.level === 51)).toBe(
      true,
    );
  });

  it('marks missing CP as unverified without fabricating suggestions', () => {
    const duskull = byId.get('duskull')!;
    const result = verifyAppraisalStats(duskull, [1, 12, 13], null, null, data.cpm);
    expect(result.status).toBe('unverified');
    expect(result.inferredLevel).toBeNull();
    expect(result.suggestions).toEqual([]);
  });
});

describe('frameExtract helpers', () => {
  it('crops the top 4% OS status bar and resizes within 1280px max dimension', () => {
    const cropped = computeResizeDimensions(1170, 2532, true);
    expect(cropped.cropY).toBe(Math.round(2532 * 0.04));
    expect(cropped.dstH).toBe(1280);
    expect(cropped.dstW).toBeLessThan(cropped.dstH);

    const uncropped = computeResizeDimensions(600, 1000, false);
    expect(uncropped.cropY).toBe(0);
    expect(uncropped.dstW).toBe(600);
    expect(uncropped.dstH).toBe(1000);
  });

  it('ignores animated top sky/wings, detects Name+IV bar changes, and rejects storage grids and mid-swipe seams', () => {
    const w = 40;
    const h = 100;
    const makeFrame = (
      skyRgb: [number, number, number],
      nameVal: number,
      ivBarRgb: [number, number, number],
      leaderRgb: [number, number, number],
      seamX?: number,
    ) => {
      const rgba = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          let r = 245;
          let g = 245;
          let b = 245;
          if (y < 36) {
            [r, g, b] = skyRgb;
          } else if (seamX !== undefined && y >= 38 && y < 65 && Math.abs(x - seamX) <= 1) {
            // Vertical colored backdrop seam cutting between two sliding white cards
            [r, g, b] = skyRgb;
          } else if (y >= 41 && y < 51 && x >= 7 && x < 33) {
            r = g = b = nameVal;
          } else if (y >= 70 && y < 87 && x >= 2 && x < 21) {
            // Bottom-left white IV card with a horizontal IV bar strip in the middle rows
            if (y >= 75 && y < 80 && x >= 4 && x < 18) {
              [r, g, b] = ivBarRgb;
            } else {
              r = g = b = 250;
            }
          } else if (y >= 66 && y < 86 && x >= 22 && x < 38) {
            [r, g, b] = leaderRgb;
          }
          rgba[i] = r;
          rgba[i + 1] = g;
          rgba[i + 2] = b;
          rgba[i + 3] = 255;
        }
      }
      return { rgba, sig: extractUiBandsFromRgba(rgba, w, h) };
    };

    const idle1 = makeFrame([60, 110, 180], 220, [238, 152, 62], [180, 140, 40]);
    // Flapping wings / Dynamax clouds / sparkles animate wildly in the top 0%–36% sky
    const idle2 = makeFrame([230, 80, 140], 220, [238, 152, 62], [180, 140, 40]);
    // Different Pokémon: same species name brightness, orange IV bar becomes empty gray track
    const nextPokemon = makeFrame([60, 110, 180], 220, [224, 224, 224], [180, 140, 40]);
    // White Pokémon storage grid (all-white top sky & bottom-right)
    const storageGrid = makeFrame([248, 248, 248], 248, [248, 248, 248], [248, 248, 248]);
    // Mid-swipe split card with vertical backdrop seam at x = 18
    const midSwipe = makeFrame([60, 110, 180], 220, [238, 152, 62], [180, 140, 40], 18);

    expect(signatureDifference(idle1.sig, idle2.sig)).toBe(0);
    expect(signatureDifference(idle1.sig, nextPokemon.sig)).toBeGreaterThan(0.05);
    expect(hasSplitCardSeamFromRgba(idle1.rgba, w, h)).toBe(false);
    expect(hasSplitCardSeamFromRgba(midSwipe.rgba, w, h)).toBe(true);
    expect(hasAppraisalOverlayFromRgba(idle1.rgba, w, h)).toBe(true);
    expect(hasAppraisalOverlayFromRgba(storageGrid.rgba, w, h)).toBe(false);
    expect(hasAppraisalOverlayFromRgba(midSwipe.rgba, w, h)).toBe(false);
    expect(midSwipe.sig.isMidSwipe).toBe(true);
    expect(midSwipe.sig.hasAppraisalCard).toBe(false);
  });

  it('tracks static-card dwells across animating IV bars, preserves swipe-separated twins, and caps at 500', () => {
    const sig = (
      topVal: number,
      bottomVal = topVal,
      opts?: { card?: boolean; midSwipe?: boolean },
    ): BandSignature => ({
      top: new Uint8Array(20).fill(topVal),
      bottom: new Uint8Array(20).fill(bottomVal),
      hasAppraisalCard: opts?.card ?? true,
      isMidSwipe: opts?.midSwipe ?? false,
    });
    // Settled A while IV bars animate (0,1,2 -> picks dwell-end 2),
    // mid-swipe seam (3 -> rejected & marks swipe),
    // settled B (4,5 -> picks dwell-end 5),
    // mid-swipe seam (6 -> marks swipe),
    // settled near-identical twin B2 (7,8 -> 1-unit diff still kept after explicit card swipe)
    const sequence = [
      sig(20, 40),
      sig(20, 90),
      sig(20, 140),
      sig(90, 90, { card: false, midSwipe: true }),
      sig(180, 150),
      sig(180, 180),
      sig(120, 120, { card: false, midSwipe: true }),
      sig(181, 181),
      sig(181, 181),
    ];
    const selected = selectSettledNovelIndices(sequence, 'balanced', 500, { appraisalOnly: true });
    expect(selected).toEqual([2, 5, 8]);

    // Un-swiped early/settled split on the same Pokémon upgrades in place instead of duplicating
    const unswipedSplit = [
      sig(60, 40),
      sig(60, 40),
      sig(64, 80), // tiny jitter without a swipe
      sig(60, 160),
      sig(60, 160),
    ];
    expect(
      selectSettledNovelIndices(unswipedSplit, 'balanced', 500, { appraisalOnly: true }),
    ).toEqual([4]);

    // Cap at 500 even with 560 distinct settled pairs
    const many: BandSignature[] = [];
    for (let i = 0; i < 560; i++) {
      const v = (i * 53) % 255;
      many.push(sig(v), sig(v));
    }
    const capped = selectSettledNovelIndices(many, 'more');
    expect(capped.length).toBe(500);

    // On a 4-frame settled dwell (0: animating -> 1,2,3: settled -> 4: swipe), picks interior index 2
    // (runEnd - 1) so Pass-2 mobile VFR seeking has a full static guard step before the outgoing swipe.
    const bufferedDwell = [
      sig(40, 20),
      sig(40, 150),
      sig(40, 150),
      sig(40, 150),
      sig(120, 150, { card: false, midSwipe: true }),
    ];
    expect(
      selectSettledNovelIndices(bufferedDwell, 'balanced', 500, { appraisalOnly: true }),
    ).toEqual([2]);

    // Pass-2 validation rejects mid-swipe frames, missing appraisal cards, and drifted seeks
    const expected = sig(40, 150);
    expect(isPass2SignatureAcceptable(expected, sig(40, 150), true)).toBe(true);
    expect(isPass2SignatureAcceptable(expected, sig(40, 150, { midSwipe: true }), true)).toBe(
      false,
    );
    expect(isPass2SignatureAcceptable(expected, sig(40, 150, { card: false }), true)).toBe(false);
    expect(isPass2SignatureAcceptable(expected, sig(180, 180), true)).toBe(false);
  });
});

describe('server /api/scan-appraisal endpoint', () => {
  it('validates frame payloads and rejects more than 6 frames', () => {
    expect(validateScanFrames({ frames: [] }).error).toContain('at least one');
    const tooMany = Array.from({ length: 7 }, (_, i) => ({
      id: `f${i}`,
      imageBase64: 'AAAAAAAAAAAAAAAAAAAA',
      mimeType: 'image/jpeg',
    }));
    expect(validateScanFrames({ frames: tooMany }).error).toContain('maximum 6');
    expect(
      validateScanFrames({
        frames: [{ id: 'f1', imageBase64: 'AAAAAAAAAAAAAAAAAAAA', mimeType: 'video/mp4' }],
      }).error,
    ).toContain('unsupported mimeType');
    expect(
      validateScanFrames({
        frames: [{ id: 'f1', imageBase64: 'not valid base64!!!', mimeType: 'image/jpeg' }],
      }).error,
    ).toContain('invalid base64');
    expect(
      validateScanFrames({
        frames: [
          { id: 'f1', imageBase64: 'A'.repeat(6 * 1024 * 1024 + 4), mimeType: 'image/jpeg' },
        ],
      }).error,
    ).toContain('maximum allowed image size');
  });

  it('propagates real API errors cleanly and returns structured readings when valid', async () => {
    const mockScanner = async (frames: { id: string }[]) => {
      if (frames[0].id === 'fail') {
        const err = new Error('Upstream quota exceeded') as Error & { status?: number };
        err.status = 429;
        throw err;
      }
      return frames.map((f) => ({
        id: f.id,
        readable: true,
        reason: null,
        speciesName: 'Duskull',
        formHints: [],
        attackIv: 1,
        defenseIv: 12,
        hpIv: 13,
        cp: 500,
        hp: 60,
        gender: 'male' as const,
        isShadow: false,
        isShiny: false,
        isCostume: false,
        isTraded: false,
        isMaxBattle: false,
        confidence: 'high' as const,
        uncertainFields: [],
      }));
    };

    const okRes = await handleScanAppraisal(
      { frames: [{ id: 'f1', imageBase64: 'AAAAAAAAAAAAAAAAAAAA', mimeType: 'image/jpeg' }] },
      mockScanner,
    );
    expect(okRes.status).toBe(200);
    expect(okRes.body).toEqual({
      results: [expect.objectContaining({ id: 'f1', speciesName: 'Duskull' })],
    });

    const errRes = await handleScanAppraisal(
      { frames: [{ id: 'fail', imageBase64: 'AAAAAAAAAAAAAAAAAAAA', mimeType: 'image/jpeg' }] },
      mockScanner,
    );
    expect(errRes.status).toBe(429);
    expect(errRes.body).toEqual({ error: 'Upstream quota exceeded' });

    const jsonErrRes = await handleScanAppraisal(
      { frames: [{ id: 'f1', imageBase64: 'AAAAAAAAAAAAAAAAAAAA', mimeType: 'image/jpeg' }] },
      async () => {
        throw new Error(
          JSON.stringify({
            error: {
              code: 503,
              message: 'This model is currently experiencing high demand.',
              status: 'UNAVAILABLE',
            },
          }),
        );
      },
    );
    expect(jsonErrRes.status).toBe(503);
    expect(jsonErrRes.body).toEqual({
      error: 'This model is currently experiencing high demand.',
    });

    const prevKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      const missingKey = await handleScanAppraisal({
        frames: [{ id: 'f1', imageBase64: 'AAAAAAAAAAAAAAAAAAAA', mimeType: 'image/jpeg' }],
      });
      expect(missingKey.status).toBe(503);
      expect(missingKey.body).toEqual({
        error: 'GEMINI_API_KEY is not configured on the server.',
      });
    } finally {
      if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    }
  });

  it('falls back from gemini-4-hydrogen to gemini-3.8-flash on 503 but fails fast on auth errors', async () => {
    const calls: string[] = [];
    const fallback = await runWithModelFallback(
      ['gemini-4-hydrogen', 'gemini-3.8-flash'],
      async (model) => {
        calls.push(model);
        if (model === 'gemini-4-hydrogen') {
          throw new Error(
            JSON.stringify({
              error: { code: 503, message: 'High demand', status: 'UNAVAILABLE' },
            }),
          );
        }
        return 'ok-from-backup';
      },
      { retriesPerModel: 1, delayMs: 0 },
    );
    expect(fallback).toEqual({ result: 'ok-from-backup', modelUsed: 'gemini-3.8-flash' });
    expect(calls).toEqual(['gemini-4-hydrogen', 'gemini-4-hydrogen', 'gemini-3.8-flash']);

    const authCalls: string[] = [];
    await expect(
      runWithModelFallback(
        ['gemini-4-hydrogen', 'gemini-3.8-flash'],
        async (model) => {
          authCalls.push(model);
          const err = new Error('API key not valid') as Error & { status?: number };
          err.status = 403;
          throw err;
        },
        { retriesPerModel: 1, delayMs: 0 },
      ),
    ).rejects.toThrow('API key not valid');
    expect(authCalls).toEqual(['gemini-4-hydrogen']);
  });

  it('enforces per-IP rate limits, daily frame caps, concurrency limits, and upstream timeouts', async () => {
    const guard = new ScanGuard({ maxPerMinute: 2, dailyMaxFrames: 5, maxConcurrent: 1 });
    const t0 = Date.UTC(2026, 10, 27, 12, 0, 0);

    // Concurrency limit: 2nd simultaneous request gets 503
    const lease1 = guard.acquire('1.2.3.4', 2, t0);
    expect(lease1.ok).toBe(true);
    const blockedConcurrent = guard.acquire('5.6.7.8', 2, t0 + 100);
    expect(blockedConcurrent).toMatchObject({ ok: false, status: 503 });
    if (lease1.ok) lease1.release();

    // Per-IP per-minute limit: 2nd passes, 3rd within 60s gets 429
    const lease2 = guard.acquire('1.2.3.4', 2, t0 + 200);
    expect(lease2.ok).toBe(true);
    if (lease2.ok) lease2.release();
    const blockedRate = guard.acquire('1.2.3.4', 1, t0 + 300);
    expect(blockedRate).toMatchObject({ ok: false, status: 429 });

    // Daily global cap: 4 frames already used, requesting 2 more from a different IP exceeds 5/day
    const blockedDaily = guard.acquire('9.9.9.9', 2, t0 + 400);
    expect(blockedDaily).toMatchObject({ ok: false, status: 429 });

    // Resets on next UTC day
    const nextDay = Date.UTC(2026, 10, 28, 0, 0, 5);
    const afterReset = guard.acquire('9.9.9.9', 2, nextDay);
    expect(afterReset.ok).toBe(true);
    if (afterReset.ok) afterReset.release();

    // Upstream timeout aborts the provided AbortSignal and rejects cleanly with status 504
    let observedSignal: AbortSignal | undefined;
    await expect(
      withTimeout(
        (signal) => {
          observedSignal = signal;
          return new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('aborted by signal')));
          });
        },
        25,
        'Gemini test',
      ),
    ).rejects.toMatchObject({ status: 504 });
    expect(observedSignal?.aborted).toBe(true);

    // Budget accounting: 503 refunds daily frames, 504 timeout does NOT refund daily frames
    const budgetGuard = new ScanGuard({ maxPerMinute: 10, dailyMaxFrames: 10, maxConcurrent: 2 });
    const res503 = await handleScanAppraisal(
      { frames: [{ id: 'f1', imageBase64: 'AAAAAAAAAAAAAAAAAAAA', mimeType: 'image/jpeg' }] },
      async () => {
        const err = new Error('Unavailable') as Error & { status?: number };
        err.status = 503;
        throw err;
      },
      { ip: '10.0.0.1', guard: budgetGuard },
    );
    expect(res503.status).toBe(503);
    expect(budgetGuard.dailyFramesUsed).toBe(0);

    const res504 = await handleScanAppraisal(
      { frames: [{ id: 'f1', imageBase64: 'AAAAAAAAAAAAAAAAAAAA', mimeType: 'image/jpeg' }] },
      async () => {
        const err = new Error('Timed out') as Error & { status?: number };
        err.status = 504;
        throw err;
      },
      { ip: '10.0.0.1', guard: budgetGuard },
    );
    expect(res504.status).toBe(504);
    expect(budgetGuard.dailyFramesUsed).toBe(1);

    // Production CSP and public/_headers stay in exact sync, including blob: media/image decoding
    expect(PRODUCTION_CSP).toContain("frame-ancestors 'none'");
    expect(PRODUCTION_CSP).toContain("media-src 'self' blob:");
    expect(PRODUCTION_CSP).toContain('blob:');
    const headersFile = readFileSync('public/_headers', 'utf8');
    const cspLine = headersFile
      .split(/\r?\n/)
      .find((line) => line.trim().startsWith('Content-Security-Policy:'));
    expect(cspLine?.replace(/^\s*Content-Security-Policy:\s*/, '').trim()).toBe(PRODUCTION_CSP);
    expect(headersFile).toContain('X-Frame-Options: DENY');
  });

  it('negotiates Brotli/Gzip encodings and serves /api/health, compression, and scoped JSON errors', async () => {
    expect(selectCompressionEncoding('gzip, deflate, br')).toBe('br');
    expect(selectCompressionEncoding('br;q=0.4, gzip;q=0.9')).toBe('gzip');
    expect(selectCompressionEncoding('br;q=0, gzip;q=1')).toBe('gzip');
    expect(selectCompressionEncoding('br;q=0, gzip;q=0')).toBeNull();
    expect(selectCompressionEncoding(undefined)).toBeNull();

    const app = await createServerApp({
      mode: 'api-only',
      scanner: async (frames) =>
        frames.map((f) => ({
          id: f.id,
          readable: true,
          reason: null,
          speciesName: 'Duskull',
          formHints: [],
          attackIv: 1,
          defenseIv: 12,
          hpIv: 13,
          cp: 500,
          hp: 60,
          gender: 'male' as const,
          isShadow: false,
          isShiny: false,
          isCostume: false,
          isTraded: false,
          isMaxBattle: false,
          confidence: 'high' as const,
          uncertainFields: [],
        })),
    });

    const largePayload = { items: Array.from({ length: 120 }, (_, i) => `pokemon-entry-${i}`) };
    app.get('/api/test-large', (_req, res) => {
      res.setHeader('ETag', '"strong-etag-1"');
      res.json(largePayload);
    });
    app.use('/static-test', express.static('public'));

    const sendRaw = (
      method: string,
      path: string,
      headers: Record<string, string> = {},
      body?: string,
    ) =>
      new Promise<{
        status: number;
        headers: Record<string, string | number | string[] | undefined>;
        raw: Buffer;
      }>((resolve, reject) => {
        const reqSocket = Object.assign(new PassThrough(), {
          remoteAddress: '127.0.0.1',
          encrypted: false,
        });
        const req = new IncomingMessage(reqSocket as never);
        req.method = method;
        req.url = path;
        req.headers = Object.fromEntries(
          Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
        );
        if (body !== undefined) {
          req.headers['content-length'] = String(Buffer.byteLength(body));
          req.push(Buffer.from(body, 'utf8'));
        }
        req.push(null);

        const res = new ServerResponse(req);
        res.useChunkedEncodingByDefault = false;
        const wireChunks: Buffer[] = [];
        const resSocket = Object.assign(new PassThrough(), {
          remoteAddress: '127.0.0.1',
        });
        resSocket.on('data', (chunk: Buffer) => wireChunks.push(chunk));
        resSocket.on('drain', () => res.emit('drain'));
        res.assignSocket(resSocket as never);
        res.on('error', reject);
        res.on('finish', () => {
          const wire = Buffer.concat(wireChunks);
          const sep = wire.indexOf('\r\n\r\n');
          const raw = sep >= 0 ? wire.subarray(sep + 4) : wire;
          resolve({
            status: res.statusCode,
            headers: res.getHeaders(),
            raw,
          });
        });

        app(req, res);
      });

    // Health check is tiny, uncached, uncompressed, and includes security headers
    const health = await sendRaw('GET', '/api/health', { 'Accept-Encoding': 'br, gzip' });
    expect(health.status).toBe(200);
    expect(health.headers['cache-control']).toBe('no-store');
    expect(health.headers['content-encoding']).toBeUndefined();
    expect(health.headers['x-content-type-options']).toBe('nosniff');
    expect(health.headers['x-frame-options']).toBe('DENY');
    expect(JSON.parse(health.raw.toString('utf8'))).toMatchObject({
      ok: true,
      mode: 'api-only',
    });

    // Large JSON compresses with Brotli, weakens strong ETag, and sets Vary: Accept-Encoding
    const brRes = await sendRaw('GET', '/api/test-large', { 'Accept-Encoding': 'gzip, br' });
    expect(brRes.status).toBe(200);
    expect(brRes.headers['content-encoding']).toBe('br');
    expect(String(brRes.headers['vary']).toLowerCase()).toContain('accept-encoding');
    expect(brRes.headers['etag']).toBe('W/"strong-etag-1"');
    expect(brRes.raw.length).toBeLessThan(JSON.stringify(largePayload).length / 2);
    expect(JSON.parse(brotliDecompressSync(brRes.raw).toString('utf8'))).toEqual(largePayload);

    // Gzip fallback works cleanly
    const gzRes = await sendRaw('GET', '/api/test-large', { 'Accept-Encoding': 'gzip' });
    expect(gzRes.status).toBe(200);
    expect(gzRes.headers['content-encoding']).toBe('gzip');
    expect(JSON.parse(gunzipSync(gzRes.raw).toString('utf8'))).toEqual(largePayload);

    // Identity returns uncompressed JSON while still advertising Vary: Accept-Encoding
    const idRes = await sendRaw('GET', '/api/test-large', { 'Accept-Encoding': 'identity' });
    expect(idRes.status).toBe(200);
    expect(idRes.headers['content-encoding']).toBeUndefined();
    expect(String(idRes.headers['vary']).toLowerCase()).toContain('accept-encoding');
    expect(JSON.parse(idRes.raw.toString('utf8'))).toEqual(largePayload);

    // Malformed JSON on /api/scan-appraisal returns a clean 400 JSON error
    const badJson = await sendRaw(
      'POST',
      '/api/scan-appraisal',
      { 'Content-Type': 'application/json' },
      '{not-json',
    );
    expect(badJson.status).toBe(400);
    expect(JSON.parse(badJson.raw.toString('utf8'))).toHaveProperty('error');

    // Streamed multi-chunk static asset (the 2.2 MB catalog) compresses cleanly with backpressure
    const origCatalog = readFileSync(`public${pointer.file}`);
    const staticBr = await sendRaw('GET', `/static-test${pointer.file}`, {
      'Accept-Encoding': 'br, gzip',
    });
    expect(staticBr.status).toBe(200);
    expect(staticBr.headers['content-encoding']).toBe('br');
    expect(staticBr.raw.length).toBeLessThan(origCatalog.length / 5);
    expect(brotliDecompressSync(staticBr.raw).equals(origCatalog)).toBe(true);
  });

  it('Cloudflare Worker handles /api/health, /api/scan-appraisal, validation/limits, and delegates static assets', async () => {
    let seenKey: string | undefined;
    const guard = new ScanGuard({ maxPerMinute: 1, dailyMaxFrames: 50, maxConcurrent: 2 });
    const worker = createWorkerHandler({
      guard,
      scanner: async (frames, env) => {
        seenKey = env.GEMINI_API_KEY;
        return frames.map((f) => ({
          id: f.id,
          readable: true,
          reason: null,
          speciesName: 'Duskull',
          formHints: [],
          attackIv: 1,
          defenseIv: 12,
          hpIv: 13,
          cp: 412,
          hp: 60,
          gender: 'male',
          isShadow: false,
          isShiny: false,
          isCostume: false,
          isTraded: false,
          isMaxBattle: false,
          confidence: 'high',
          uncertainFields: [],
        }));
      },
    });
    const fakeAssets = {
      fetch: async () => new Response('<html>spa</html>', { status: 200 }),
    };

    // Health check reflects GEMINI_API_KEY configuration
    const healthUnconfigured = await worker.fetch(new Request('https://example.com/api/health'), {
      ASSETS: fakeAssets,
    });
    expect(healthUnconfigured.status).toBe(200);
    expect(healthUnconfigured.headers.get('cache-control')).toBe('no-store');
    expect(await healthUnconfigured.json()).toEqual({
      ok: true,
      mode: 'cloudflare-worker',
      scannerConfigured: false,
    });

    const healthConfigured = await worker.fetch(new Request('https://example.com/api/health'), {
      ASSETS: fakeAssets,
      GEMINI_API_KEY: 'test-key-123',
    });
    expect(await healthConfigured.json()).toMatchObject({ scannerConfigured: true });

    // POST /api/scan-appraisal passes Worker env and returns readings
    const scanOk = await worker.fetch(
      new Request('https://example.com/api/scan-appraisal', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'cf-connecting-ip': '203.0.113.9',
        },
        body: JSON.stringify({
          frames: [{ id: 'w1', imageBase64: 'AAAAAAAAAAAAAAAAAAAA', mimeType: 'image/jpeg' }],
        }),
      }),
      { ASSETS: fakeAssets, GEMINI_API_KEY: 'test-key-123' },
    );
    expect(scanOk.status).toBe(200);
    expect(seenKey).toBe('test-key-123');
    expect(scanOk.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await scanOk.json()).toMatchObject({
      results: [{ id: 'w1', speciesName: 'Duskull', attackIv: 1, defenseIv: 12, hpIv: 13 }],
    });

    // Second request from same IP hits rate limit with Retry-After header
    const scanLimited = await worker.fetch(
      new Request('https://example.com/api/scan-appraisal', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'cf-connecting-ip': '203.0.113.9',
        },
        body: JSON.stringify({
          frames: [{ id: 'w2', imageBase64: 'AAAAAAAAAAAAAAAAAAAA', mimeType: 'image/jpeg' }],
        }),
      }),
      { ASSETS: fakeAssets, GEMINI_API_KEY: 'test-key-123' },
    );
    expect(scanLimited.status).toBe(429);
    expect(Number(scanLimited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);

    // Wrong method, malformed JSON, oversized Content-Length, and unknown /api route
    const wrongMethod = await worker.fetch(new Request('https://example.com/api/scan-appraisal'), {
      ASSETS: fakeAssets,
    });
    expect(wrongMethod.status).toBe(405);

    const badJson = await worker.fetch(
      new Request('https://example.com/api/scan-appraisal', {
        method: 'POST',
        body: '{invalid',
      }),
      { ASSETS: fakeAssets },
    );
    expect(badJson.status).toBe(400);

    const tooLarge = await worker.fetch(
      new Request('https://example.com/api/scan-appraisal', {
        method: 'POST',
        headers: { 'Content-Length': String(17 * 1024 * 1024) },
        body: '{}',
      }),
      { ASSETS: fakeAssets },
    );
    expect(tooLarge.status).toBe(413);

    const unknownApi = await worker.fetch(new Request('https://example.com/api/does-not-exist'), {
      ASSETS: fakeAssets,
    });
    expect(unknownApi.status).toBe(404);

    // Non-API routes pass through to Cloudflare Static Assets binding
    const spa = await worker.fetch(new Request('https://example.com/'), { ASSETS: fakeAssets });
    expect(spa.status).toBe(200);
    expect(await spa.text()).toBe('<html>spa</html>');
  });

  it('Screen Wake Lock controller acquires, re-acquires on visibility return, prevents pending leaks, and degrades cleanly', async () => {
    const states: WakeLockState[] = [];
    const sentinels: Array<{
      released: boolean;
      releaseCount: number;
      triggerOsRelease: () => void;
      sentinel: WakeLockSentinelLike;
    }> = [];

    const makeSentinel = () => {
      let osReleaseListener: (() => void) | null = null;
      const record = {
        released: false,
        releaseCount: 0,
        triggerOsRelease: () => {
          record.released = true;
          osReleaseListener?.();
        },
        sentinel: {
          get released() {
            return record.released;
          },
          release: async () => {
            record.released = true;
            record.releaseCount++;
          },
          addEventListener: (_type: 'release', listener: () => void) => {
            osReleaseListener = listener;
          },
          removeEventListener: () => {
            osReleaseListener = null;
          },
        } as WakeLockSentinelLike,
      };
      sentinels.push(record);
      return record.sentinel;
    };

    let requestCount = 0;
    const controller = createWakeLockController({
      wakeLock: {
        request: async () => {
          requestCount++;
          return makeSentinel();
        },
      },
      onStateChange: (s) => states.push(s),
    });

    await controller.start();
    expect(requestCount).toBe(1);
    expect(controller.getState()).toBe('active');

    // Simulate OS releasing wake lock when user switches apps, then returning to tab
    sentinels[0].triggerOsRelease();
    await controller.handleVisibilityChange(true);
    expect(requestCount).toBe(2);
    expect(controller.getState()).toBe('active');

    await controller.stop();
    expect(sentinels[1].releaseCount).toBe(1);
    expect(controller.getState()).toBe('idle');
    expect(states).toEqual(['active', 'idle']);

    // Stopping while request() is still in flight releases immediately when it resolves (no leak)
    let resolvePending!: (s: WakeLockSentinelLike) => void;
    const pendingController = createWakeLockController({
      wakeLock: {
        request: () =>
          new Promise<WakeLockSentinelLike>((resolve) => {
            resolvePending = resolve;
          }),
      },
    });
    const startPromise = pendingController.start();
    await pendingController.stop();
    const lateSentinel = makeSentinel();
    resolvePending(lateSentinel);
    await startPromise;
    expect(sentinels[sentinels.length - 1].releaseCount).toBe(1);
    expect(pendingController.getState()).toBe('idle');

    // Unsupported browser & blocked (Battery Saver / NotAllowedError) degrade cleanly
    const unsupported = createWakeLockController({ wakeLock: null });
    await unsupported.start();
    expect(unsupported.getState()).toBe('unsupported');

    const blocked = createWakeLockController({
      wakeLock: { request: async () => Promise.reject(new Error('NotAllowedError')) },
    });
    await blocked.start();
    expect(blocked.getState()).toBe('blocked');
  });

  it('prevents concurrency slot leaks via TTL expiration and client AbortSignal cleanup', async () => {
    const t0 = Date.UTC(2026, 11, 7, 6, 0, 0);
    const guard = new ScanGuard({
      maxPerMinute: 10,
      dailyMaxFrames: 50,
      maxConcurrent: 1,
      leaseTtlMs: 5_000,
    });

    // Simulate Cloudflare Worker canceling a request without running finally { lease.release() }
    const leaked = guard.acquire('1.2.3.4', 2, t0);
    expect(leaked.ok).toBe(true);
    expect(guard.inFlight).toBe(1);
    expect(guard.acquire('1.2.3.4', 2, t0 + 4_999)).toMatchObject({ ok: false, status: 503 });

    // Once leaseTtlMs elapses, the leaked slot is pruned automatically on the next acquire()
    const recovered = guard.acquire('1.2.3.4', 2, t0 + 5_000);
    expect(recovered.ok).toBe(true);
    expect(guard.inFlight).toBe(1);
    if (recovered.ok) recovered.release();
    expect(guard.inFlight).toBe(0);

    // Default concurrency headroom is 4 and daily server cap stays 600 when env vars are unset
    const defaultGuard = new ScanGuard(undefined, {});
    expect(defaultGuard.maxConcurrent).toBe(4);
    expect(defaultGuard.dailyMaxFrames).toBe(600);

    // Client disconnect via Request.signal immediately releases the Worker concurrency slot & aborts upstream
    const workerGuard = new ScanGuard({ maxPerMinute: 10, dailyMaxFrames: 50, maxConcurrent: 1 });
    let upstreamSignal: AbortSignal | undefined;
    let releaseHungScan!: () => void;
    let scanIndex = 0;
    const worker = createWorkerHandler({
      guard: workerGuard,
      scanner: async (frames, _env, scanOptions) => {
        scanIndex++;
        if (scanIndex === 1) {
          upstreamSignal = scanOptions?.signal;
          await new Promise<void>((resolve) => {
            releaseHungScan = resolve;
          });
          throw new Error('canceled');
        }
        return frames.map((f) => ({
          id: f.id,
          readable: true,
          reason: null,
          speciesName: 'Duskull',
          formHints: [],
          attackIv: 1,
          defenseIv: 12,
          hpIv: 13,
          cp: 412,
          hp: 60,
          gender: 'male',
          isShadow: false,
          isShiny: false,
          isCostume: false,
          isTraded: false,
          isMaxBattle: false,
          confidence: 'high',
          uncertainFields: [],
        }));
      },
    });

    const disconnectController = new AbortController();
    const pendingFetch = worker.fetch(
      new Request('https://example.com/api/scan-appraisal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.7' },
        body: JSON.stringify({
          frames: [{ id: 'abort-1', imageBase64: 'AAAAAAAAAAAAAAAAAAAA', mimeType: 'image/jpeg' }],
        }),
        signal: disconnectController.signal,
      }),
      { GEMINI_API_KEY: 'test-key' },
    );

    // Wait a microtask tick for the scanner to start and hold the single concurrency slot
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(workerGuard.inFlight).toBe(1);

    disconnectController.abort();
    expect(workerGuard.inFlight).toBe(0);
    expect(upstreamSignal?.aborted).toBe(true);

    // A follow-up request immediately succeeds without waiting for the abandoned request
    const followUp = await worker.fetch(
      new Request('https://example.com/api/scan-appraisal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.7' },
        body: JSON.stringify({
          frames: [
            { id: 'after-abort', imageBase64: 'AAAAAAAAAAAAAAAAAAAA', mimeType: 'image/jpeg' },
          ],
        }),
      }),
      { GEMINI_API_KEY: 'test-key' },
    );
    expect(followUp.status).toBe(200);
    releaseHungScan();
    await pendingFetch;

    // withTimeout also aborts cleanly with status 499 when parentSignal aborts mid-flight
    const parentController = new AbortController();
    let childSignal: AbortSignal | undefined;
    const timeoutPromise = withTimeout(
      (signal) => {
        childSignal = signal;
        return new Promise<never>(() => {});
      },
      10_000,
      'Gemini parent abort test',
      parentController.signal,
    );
    parentController.abort();
    await expect(timeoutPromise).rejects.toMatchObject({ name: 'AbortError', status: 499 });
    expect(childSignal?.aborted).toBe(true);
  });

  it('fails over immediately on primary errors, avoids duplicate 429 retries, respects deadlines, and classifies client quota errors', async () => {
    // Production default: primary 503 fails over immediately to backup without retrying primary first
    const immediateCalls: string[] = [];
    const immediateRes = await runWithModelFallback(
      ['gemini-4-hydrogen', 'gemini-3.8-flash'],
      async (model) => {
        immediateCalls.push(model);
        if (model === 'gemini-4-hydrogen') {
          const err = new Error('High demand') as Error & { status?: number };
          err.status = 503;
          throw err;
        }
        return 'backup-fast';
      },
      { delayMs: 0 },
    );
    expect(immediateRes).toEqual({ result: 'backup-fast', modelUsed: 'gemini-3.8-flash' });
    expect(immediateCalls).toEqual(['gemini-4-hydrogen', 'gemini-3.8-flash']);

    // Final backup model still gets 1 transient retry on 503
    const finalRetryCalls: string[] = [];
    let backupAttempts = 0;
    const finalRetryRes = await runWithModelFallback(
      ['gemini-4-hydrogen', 'gemini-3.8-flash'],
      async (model) => {
        finalRetryCalls.push(model);
        if (model === 'gemini-4-hydrogen') {
          const err = new Error('Unavailable') as Error & { status?: number };
          err.status = 503;
          throw err;
        }
        backupAttempts++;
        if (backupAttempts === 1) {
          const err = new Error('Transient 503') as Error & { status?: number };
          err.status = 503;
          throw err;
        }
        return 'backup-recovered';
      },
      { delayMs: 0 },
    );
    expect(finalRetryRes).toEqual({ result: 'backup-recovered', modelUsed: 'gemini-3.8-flash' });
    expect(finalRetryCalls).toEqual(['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.8-flash']);

    // HTTP 429 quota errors never retry the same model (only try backup once, then fail fast)
    const quotaCalls: string[] = [];
    await expect(
      runWithModelFallback(
        ['gemini-4-hydrogen', 'gemini-3.8-flash'],
        async (model) => {
          quotaCalls.push(model);
          const err = new Error(
            'Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 20',
          ) as Error & { status?: number };
          err.status = 429;
          throw err;
        },
        { delayMs: 0 },
      ),
    ).rejects.toThrow('limit: 20');
    expect(quotaCalls).toEqual(['gemini-4-hydrogen', 'gemini-3.8-flash']);

    // Deadline budget prevents starting a doomed fallback when insufficient time remains
    const budgetCalls: string[] = [];
    await expect(
      runWithModelFallback(
        ['gemini-4-hydrogen', 'gemini-3.8-flash'],
        async (model) => {
          budgetCalls.push(model);
          const err = new Error('Timed out') as Error & { status?: number };
          err.status = 504;
          throw err;
        },
        { delayMs: 0, deadlineAt: Date.now() + 1_000, minRemainingMsForRetry: 5_000 },
      ),
    ).rejects.toThrow('Timed out');
    expect(budgetCalls).toEqual(['gemini-4-hydrogen']);

    // Client quota classification stops retries on daily/free-tier caps, keeps retrying per-minute limits
    expect(
      isNonRetryableQuotaError(
        429,
        'You exceeded your current quota. Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 20, model: gemini-4-hydrogen',
      ),
    ).toBe(true);
    expect(
      isNonRetryableQuotaError(
        429,
        'Daily server scan limit (600 frames/day) reached. Resets at 00:00 UTC.',
      ),
    ).toBe(true);
    expect(
      isNonRetryableQuotaError(
        429,
        'Too many scan requests from this IP (limit 30/min). Wait 12s and try again.',
      ),
    ).toBe(false);
    expect(
      isNonRetryableQuotaError(
        429,
        'Quota exceeded for metric: generate_content_free_tier_requests_per_minute, limit: 5',
      ),
    ).toBe(false);
    expect(isNonRetryableQuotaError(503, 'Quota temporarily unavailable')).toBe(false);
  });

  it('chains gemini-3.5-flash-lite as 3rd fallback and skips daily-quota-exhausted models during cooldown', async () => {
    expect(resolveGeminiModels({})).toEqual([
      'gemini-4-hydrogen',
      'gemini-3.8-flash',
      'gemini-3.5-flash-lite',
    ]);
    expect(
      resolveGeminiModels({
        GEMINI_MODELS: 'gemini-3.8-flash, gemini-3.5-flash-lite, gemini-3.8-flash',
      }),
    ).toEqual(['gemini-3.8-flash', 'gemini-3.5-flash-lite']);

    const cooldowns = new Map<string, number>();
    let fakeNow = 1_000_000;
    const models = resolveGeminiModels({});

    // First batch: primary & backup both hit free-tier daily quota (limit: 20) -> falls back to 3.5 Flash-Lite
    const batch1Calls: string[] = [];
    const batch1 = await runWithModelFallback(
      models,
      async (model) => {
        batch1Calls.push(model);
        if (model !== 'gemini-3.5-flash-lite') {
          const err = new Error(
            `Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 20, model: ${model}`,
          ) as Error & { status?: number };
          err.status = 429;
          throw err;
        }
        return 'ok-lite-1';
      },
      { delayMs: 0, cooldowns, cooldownMs: 60_000, now: () => fakeNow },
    );
    expect(batch1).toEqual({ result: 'ok-lite-1', modelUsed: 'gemini-3.5-flash-lite' });
    expect(batch1Calls).toEqual(['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite']);

    // Second batch within cooldown skips exhausted primary/backup and goes straight to 3.5 Flash-Lite
    fakeNow += 10_000;
    const batch2Calls: string[] = [];
    const batch2 = await runWithModelFallback(
      models,
      async (model) => {
        batch2Calls.push(model);
        return 'ok-lite-2';
      },
      { delayMs: 0, cooldowns, cooldownMs: 60_000, now: () => fakeNow },
    );
    expect(batch2).toEqual({ result: 'ok-lite-2', modelUsed: 'gemini-3.5-flash-lite' });
    expect(batch2Calls).toEqual(['gemini-3.5-flash-lite']);

    // Once cooldown expires, primary model is tried first again
    fakeNow += 60_000;
    const batch3Calls: string[] = [];
    const batch3 = await runWithModelFallback(
      models,
      async (model) => {
        batch3Calls.push(model);
        return 'ok-primary-recovered';
      },
      { delayMs: 0, cooldowns, cooldownMs: 60_000, now: () => fakeNow },
    );
    expect(batch3).toEqual({ result: 'ok-primary-recovered', modelUsed: 'gemini-4-hydrogen' });
    expect(batch3Calls).toEqual(['gemini-4-hydrogen']);

    // Short per-minute 429 fails over for this call without putting the primary model on long cooldown
    const rpmCalls: string[] = [];
    await runWithModelFallback(
      models,
      async (model) => {
        rpmCalls.push(model);
        if (model === 'gemini-4-hydrogen') {
          const err = new Error(
            'Quota exceeded for metric: generate_content_free_tier_requests_per_minute, limit: 5',
          ) as Error & { status?: number };
          err.status = 429;
          throw err;
        }
        return 'ok-backup-rpm';
      },
      { delayMs: 0, cooldowns, cooldownMs: 60_000, now: () => fakeNow },
    );
    expect(rpmCalls).toEqual(['gemini-4-hydrogen', 'gemini-3.8-flash']);
    expect(cooldowns.has('gemini-4-hydrogen')).toBe(false);

    // If all models are on cooldown, the chain is still attempted so midnight resets work immediately
    for (const m of models) cooldowns.set(m, fakeNow + 60_000);
    const allCooledCalls: string[] = [];
    const afterMidnight = await runWithModelFallback(
      models,
      async (model) => {
        allCooledCalls.push(model);
        return 'ok-after-reset';
      },
      { delayMs: 0, cooldowns, cooldownMs: 60_000, now: () => fakeNow },
    );
    expect(afterMidnight).toEqual({ result: 'ok-after-reset', modelUsed: 'gemini-4-hydrogen' });
    expect(allCooledCalls).toEqual(['gemini-4-hydrogen']);

    // HTTP 503 high demand puts the overloaded model on a short 60s cooldown so subsequent batches skip it
    const overloadCooldowns = new Map<string, number>();
    let overloadNow = 5_000_000;
    const overloadBatch1: string[] = [];
    const overloadRes1 = await runWithModelFallback(
      models,
      async (model) => {
        overloadBatch1.push(model);
        if (model === 'gemini-4-hydrogen') {
          const err = new Error('This model is currently experiencing high demand.') as Error & {
            status?: number;
          };
          err.status = 503;
          throw err;
        }
        return 'ok-backup-503';
      },
      {
        delayMs: 0,
        cooldowns: overloadCooldowns,
        overloadCooldownMs: 60_000,
        now: () => overloadNow,
      },
    );
    expect(overloadRes1).toEqual({ result: 'ok-backup-503', modelUsed: 'gemini-3.8-flash' });
    expect(overloadBatch1).toEqual(['gemini-4-hydrogen', 'gemini-3.8-flash']);

    // Next batch 15s later skips overloaded primary directly
    overloadNow += 15_000;
    const overloadBatch2: string[] = [];
    const overloadRes2 = await runWithModelFallback(
      models,
      async (model) => {
        overloadBatch2.push(model);
        return 'ok-backup-direct';
      },
      {
        delayMs: 0,
        cooldowns: overloadCooldowns,
        overloadCooldownMs: 60_000,
        now: () => overloadNow,
      },
    );
    expect(overloadRes2).toEqual({ result: 'ok-backup-direct', modelUsed: 'gemini-3.8-flash' });
    expect(overloadBatch2).toEqual(['gemini-3.8-flash']);

    // After 60s overload cooldown expires, primary is tried again
    overloadNow += 60_000;
    const overloadBatch3: string[] = [];
    await runWithModelFallback(
      models,
      async (model) => {
        overloadBatch3.push(model);
        return 'ok-primary-back';
      },
      {
        delayMs: 0,
        cooldowns: overloadCooldowns,
        overloadCooldownMs: 60_000,
        now: () => overloadNow,
      },
    );
    expect(overloadBatch3).toEqual(['gemini-4-hydrogen']);
  });
});

describe('deterministic IV bar pixel reader', () => {
  function renderSyntheticAppraisal(options: {
    width: number;
    height: number;
    ivs: IVs;
    cardLeftRatio?: number;
    cardRightRatio?: number;
    cardTopRatio?: number;
    cardBottomRatio?: number;
    nightShift?: boolean;
    includeDividers?: boolean;
    includeDialogueBox?: boolean;
  }): Uint8ClampedArray {
    const {
      width,
      height,
      ivs,
      cardLeftRatio = 0.08,
      cardRightRatio = 0.5,
      cardTopRatio = 0.7,
      cardBottomRatio = 0.87,
      nightShift = false,
      includeDividers = true,
      includeDialogueBox = true,
    } = options;

    const rgba = new Uint8ClampedArray(width * height * 4);
    const tint = (r: number, g: number, b: number): [number, number, number] =>
      nightShift ? [r, Math.round(g * 0.93), Math.round(b * 0.83)] : [r, g, b];

    const fillRect = (
      x0: number,
      x1: number,
      y0: number,
      y1: number,
      rgb: [number, number, number],
    ) => {
      const [tr, tg, tb] = tint(rgb[0], rgb[1], rgb[2]);
      const cx0 = Math.max(0, Math.floor(x0));
      const cx1 = Math.min(width - 1, Math.floor(x1));
      const cy0 = Math.max(0, Math.floor(y0));
      const cy1 = Math.min(height - 1, Math.floor(y1));
      for (let y = cy0; y <= cy1; y++) {
        for (let x = cx0; x <= cx1; x++) {
          const off = (y * width + x) * 4;
          rgba[off] = tr;
          rgba[off + 1] = tg;
          rgba[off + 2] = tb;
          rgba[off + 3] = 255;
        }
      }
    };

    // Dark team-leader / Pokémon backdrop
    fillRect(0, width - 1, 0, height - 1, [60, 88, 130]);
    // Upper full-width white Pokémon info panel
    fillRect(width * 0.03, width * 0.97, height * 0.32, height * 0.48, [255, 255, 255]);
    // Bottom full-width catch-location dialogue box (must not be confused with IV card)
    if (includeDialogueBox) {
      fillRect(width * 0.02, width * 0.98, height * 0.9, height * 0.98, [255, 255, 255]);
    }

    // Bottom-left white IV appraisal card
    const cLeft = Math.round(width * cardLeftRatio);
    const cRight = Math.round(width * cardRightRatio);
    const cTop = Math.round(height * cardTopRatio);
    const cBot = Math.round(height * cardBottomRatio);
    const cW = cRight - cLeft;
    const cH = cBot - cTop;
    fillRect(cLeft, cRight, cTop, cBot, [255, 255, 255]);

    // Circular orange badge overlapping top-left corner of the IV card (just like in-game)
    fillRect(
      cLeft - 10,
      cLeft + Math.round(cW * 0.3),
      cTop - 10,
      cTop + Math.round(cH * 0.14),
      [244, 198, 128],
    );

    const barLeft = cLeft + Math.round(cW * 0.12);
    const barRight = cRight - Math.round(cW * 0.12);
    const barWidth = barRight - barLeft + 1;
    const barHeight = Math.max(6, Math.round(cH * 0.055));
    const divWidth = Math.max(2, Math.round(barWidth * 0.016));
    const div1Start = barLeft + Math.round(barWidth / 3) - Math.floor(divWidth / 2);
    const div2Start = barLeft + Math.round((barWidth * 2) / 3) - Math.floor(divWidth / 2);

    const seg1Start = barLeft;
    const seg1End = div1Start - 1;
    const seg2Start = div1Start + divWidth;
    const seg2End = div2Start - 1;
    const seg3Start = div2Start + divWidth;
    const seg3End = barRight;

    const rowRatios = [0.3, 0.55, 0.8];
    for (let i = 0; i < 3; i++) {
      const y0 = cTop + Math.round(cH * rowRatios[i]);
      const y1 = y0 + barHeight - 1;
      // Draw short label text placeholder above each bar (must not be mistaken for a bar)
      fillRect(
        barLeft,
        barLeft + Math.round(barWidth * 0.22),
        y0 - barHeight - 2,
        y0 - 4,
        [225, 151, 66],
      );

      // Empty gray track
      fillRect(barLeft, barRight, y0, y1, [224, 224, 224]);

      const iv = ivs[i];
      if (iv === 15) {
        fillRect(barLeft, barRight, y0, y1, [214, 130, 130]);
      } else if (iv > 0) {
        let fillEnd: number;
        if (iv <= 5) {
          fillEnd = seg1Start + Math.round(((seg1End - seg1Start + 1) * iv) / 5) - 1;
        } else if (iv <= 10) {
          fillEnd = seg2Start + Math.round(((seg2End - seg2Start + 1) * (iv - 5)) / 5) - 1;
        } else {
          fillEnd = seg3Start + Math.round(((seg3End - seg3Start + 1) * (iv - 10)) / 5) - 1;
        }
        fillRect(barLeft, fillEnd, y0, y1, [225, 151, 66]);
      }

      if (includeDividers) {
        fillRect(div1Start, div1Start + divWidth - 1, y0, y1, [255, 255, 255]);
        fillRect(div2Start, div2Start + divWidth - 1, y0, y1, [255, 255, 255]);
      }
    }

    return rgba;
  }

  it('reads every IV from 0 to 15 accurately across compact phone, tall Android, tablet, and Night Shift screens', () => {
    const triplets: IVs[] = [
      [0, 0, 0],
      [1, 2, 3],
      [4, 5, 6],
      [7, 8, 9],
      [10, 11, 12],
      [13, 14, 15],
      [15, 15, 15],
      [15, 14, 14],
      [0, 15, 10],
    ];

    for (const expected of triplets) {
      const rgba = renderSyntheticAppraisal({ width: 472, height: 1024, ivs: expected });
      const res = readIvBarsFromRgba(rgba, 472, 1024);
      expect(res).not.toBeNull();
      expect(res?.ivs).toEqual(expected);
      expect(res?.uncertainFields).toEqual([]);
    }

    // Compact 16:9 phone (360x640)
    const compact = renderSyntheticAppraisal({ width: 360, height: 640, ivs: [1, 12, 13] });
    expect(readIvBarsFromRgba(compact, 360, 640)?.ivs).toEqual([1, 12, 13]);

    // Tall 20:9 Android with 3-line catch caption shifting card upward
    const tallShifted = renderSyntheticAppraisal({
      width: 540,
      height: 1200,
      ivs: [15, 15, 14],
      cardTopRatio: 0.64,
      cardBottomRatio: 0.82,
    });
    expect(readIvBarsFromRgba(tallShifted, 540, 1200)?.ivs).toEqual([15, 15, 14]);

    // Tablet 3:4 aspect ratio where the IV card occupies a narrower horizontal slice
    const tablet = renderSyntheticAppraisal({
      width: 768,
      height: 1024,
      ivs: [5, 10, 14],
      cardLeftRatio: 0.05,
      cardRightRatio: 0.31,
    });
    expect(readIvBarsFromRgba(tablet, 768, 1024)?.ivs).toEqual([5, 10, 14]);

    // Warm Night Shift / eye-comfort color tint still white-balances cleanly
    const nightShift = renderSyntheticAppraisal({
      width: 473,
      height: 1024,
      ivs: [15, 14, 14],
      nightShift: true,
    });
    expect(readIvBarsFromRgba(nightShift, 473, 1024)?.ivs).toEqual([15, 14, 14]);
  });

  it('returns null on non-appraisal screens or missing dividers and merges pixel IVs cleanly with Gemini readings', () => {
    // Missing vertical dividers fails geometric verification -> graceful null fallback
    const noDividers = renderSyntheticAppraisal({
      width: 472,
      height: 1024,
      ivs: [12, 13, 14],
      includeDividers: false,
    });
    expect(readIvBarsFromRgba(noDividers, 472, 1024)).toBeNull();

    // Solid white storage grid returns null
    const whiteGrid = new Uint8ClampedArray(400 * 800 * 4).fill(255);
    expect(readIvBarsFromRgba(whiteGrid, 400, 800)).toBeNull();

    // mergePixelIvReading overrides drifted LLM IVs while preserving species, CP, HP, and non-IV flags
    const geminiReading = {
      id: 'f1',
      readable: true,
      reason: null,
      speciesName: 'Scizor',
      formHints: [],
      attackIv: 15,
      defenseIv: 13,
      hpIv: 13,
      cp: 1876,
      hp: 116,
      gender: 'female' as const,
      isShadow: false,
      isShiny: true,
      isCostume: false,
      isTraded: true,
      isMaxBattle: false,
      confidence: 'medium' as const,
      uncertainFields: ['defenseIv', 'hpIv', 'cp'],
    };
    const pixelIvs = readIvBarsFromRgba(
      renderSyntheticAppraisal({ width: 473, height: 1024, ivs: [15, 14, 14] }),
      473,
      1024,
    );
    const merged = mergePixelIvReading(geminiReading, pixelIvs);
    expect([merged.attackIv, merged.defenseIv, merged.hpIv]).toEqual([15, 14, 14]);
    expect(merged.uncertainFields).toEqual(['cp']);
    expect(merged.speciesName).toBe('Scizor');
    expect(merged.cp).toBe(1876);

    // Falls back untouched when pixelIvs is null or reading is unreadable
    expect(mergePixelIvReading(geminiReading, null)).toEqual(geminiReading);
    const unreadable = { ...geminiReading, readable: false };
    expect(mergePixelIvReading(unreadable, pixelIvs)).toEqual(unreadable);

    // Transient 503/504 backoff scales across 4 retries (4s -> 8s -> 15s -> 25s) while 429 respects Retry-After
    expect([0, 1, 2, 3].map((a) => computeChunkRetryDelaySec(503, a))).toEqual([4, 8, 15, 25]);
    expect(computeChunkRetryDelaySec(429, 0, 12)).toBe(12);
    expect(computeChunkRetryDelaySec(429, 0, 60)).toBe(30);
    expect(computeChunkRetryDelaySec(429, 1, null)).toBe(8);

    // sanitizeScanQueue keeps valid persisted frames and drops corrupt entries
    const sanitized = sanitizeScanQueue([
      {
        id: 'f1',
        sourceId: 's1',
        sourceName: 'vid.mp4',
        sourceKind: 'video',
        frameNumber: 7,
        timestampSec: 12.5,
        dataUrl: 'data:image/jpeg;base64,AAAA',
        mimeType: 'image/jpeg',
        width: 400,
        height: 800,
        included: true,
      },
      { id: '', sourceId: 's1', dataUrl: 'bad' },
      null,
    ]);
    expect(sanitized).toHaveLength(1);
    expect(sanitized[0].frameNumber).toBe(7);
  });

  it('auto-corrects mislabeled forms (Kyurem, Palkia, Giratina), evolved pre-evolution nicknames, and flags covered CP while keeping pixel IVs', () => {
    const baseReading = {
      id: 'r1',
      readable: true,
      reason: null,
      speciesName: 'Kyurem',
      formHints: [] as string[],
      attackIv: 15,
      defenseIv: 14,
      hpIv: 14,
      cp: 0,
      hp: 0,
      gender: 'unknown' as const,
      isShadow: false,
      isShiny: false,
      isCostume: false,
      isTraded: false,
      isMaxBattle: false,
      confidence: 'high' as const,
      uncertainFields: [] as string[],
    };

    // 1a) Normal Kyurem mislabeled as Black Kyurem -> auto-corrected to Kyurem
    const kyuremStats = statsAt(byId.get('kyurem')!.baseStats!, [15, 14, 14], 20, data.cpm);
    const fixedKyurem = resolveAppraisalSpeciesAndVerify(
      data.species,
      {
        ...baseReading,
        speciesName: 'Kyurem',
        formHints: ['Black'],
        cp: kyuremStats.cp,
        hp: kyuremStats.hp,
      },
      [15, 14, 14],
      data.cpm,
      { ivSource: 'pixel' },
    );
    expect(fixedKyurem.selectedSpecies?.id).toBe('kyurem');
    expect(fixedKyurem.verification.status).toBe('verified');
    expect(fixedKyurem.addedUncertainFields).toEqual([]);

    // 1b) Normal Palkia mislabeled as Origin Palkia -> auto-corrected to Palkia
    const palkiaStats = statsAt(byId.get('palkia')!.baseStats!, [15, 15, 14], 20, data.cpm);
    const fixedPalkia = resolveAppraisalSpeciesAndVerify(
      data.species,
      {
        ...baseReading,
        speciesName: 'Palkia',
        formHints: ['Origin'],
        attackIv: 15,
        defenseIv: 15,
        hpIv: 14,
        cp: palkiaStats.cp,
        hp: palkiaStats.hp,
      },
      [15, 15, 14],
      data.cpm,
      { ivSource: 'pixel' },
    );
    expect(fixedPalkia.selectedSpecies?.id).toBe('palkia');
    expect(fixedPalkia.verification.status).toBe('verified');

    // 1c) Giratina (Altered) mislabeled as Origin -> auto-corrected to Giratina (Altered)
    const giratinaStats = statsAt(
      byId.get('giratina_altered')!.baseStats!,
      [14, 15, 15],
      20,
      data.cpm,
    );
    const fixedGiratina = resolveAppraisalSpeciesAndVerify(
      data.species,
      {
        ...baseReading,
        speciesName: 'Giratina',
        formHints: ['Origin'],
        attackIv: 14,
        defenseIv: 15,
        hpIv: 15,
        cp: giratinaStats.cp,
        hp: giratinaStats.hp,
      },
      [14, 15, 15],
      data.cpm,
      { ivSource: 'pixel' },
    );
    expect(fixedGiratina.selectedSpecies?.id).toBe('giratina_altered');
    expect(fixedGiratina.verification.status).toBe('verified');

    // 1d) Equal-stat fused Kyurem without hint -> moves off normal Kyurem & flags 'form' for Black vs White confirmation
    const blackKyuremStats = statsAt(
      byId.get('kyurem_black')!.baseStats!,
      [15, 15, 15],
      20,
      data.cpm,
    );
    const fusedKyurem = resolveAppraisalSpeciesAndVerify(
      data.species,
      {
        ...baseReading,
        speciesName: 'Kyurem',
        formHints: [],
        attackIv: 15,
        defenseIv: 15,
        hpIv: 15,
        cp: blackKyuremStats.cp,
        hp: blackKyuremStats.hp,
      },
      [15, 15, 15],
      data.cpm,
      { ivSource: 'pixel' },
    );
    expect(['kyurem_black', 'kyurem_white']).toContain(fusedKyurem.selectedSpecies?.id);
    expect(fusedKyurem.verification.status).toBe('verified');
    expect(fusedKyurem.addedUncertainFields).toContain('form');

    // 2) Covered CP on tall Hoopa (Unbound) with exact pixel IVs -> flagged as CP uncertain, IVs kept!
    const hoopaLv30 = statsAt(byId.get('hoopa_unbound')!.baseStats!, [15, 15, 14], 30, data.cpm);
    const coveredHoopa = resolveAppraisalSpeciesAndVerify(
      data.species,
      {
        ...baseReading,
        speciesName: 'Hoopa',
        formHints: ['Unbound'],
        attackIv: 15,
        defenseIv: 15,
        hpIv: 14,
        cp: 35, // Last two digits covered by Hoopa's head
        hp: hoopaLv30.hp,
      },
      [15, 15, 14],
      data.cpm,
      { ivSource: 'pixel' },
    );
    expect(coveredHoopa.selectedSpecies?.id).toBe('hoopa_unbound');
    expect(coveredHoopa.verification.status).toBe('unverified');
    expect(coveredHoopa.verification.cpUncertain).toBe(true);
    expect(coveredHoopa.verification.suggestions).toEqual([]);
    expect(coveredHoopa.verification.reason).toContain('covered or uncertain');
    expect(coveredHoopa.verification.reason).toContain('15/15/14');

    // 3a) Renamed Duskull evolved into Dusknoir -> auto-resolved via evolution family CP+HP verification
    const dusknoirLv25 = statsAt(byId.get('dusknoir')!.baseStats!, [14, 15, 15], 25, data.cpm);
    const evolvedDusknoir = resolveAppraisalSpeciesAndVerify(
      data.species,
      {
        ...baseReading,
        speciesName: 'Duskull',
        formHints: [],
        attackIv: 14,
        defenseIv: 15,
        hpIv: 15,
        cp: dusknoirLv25.cp,
        hp: dusknoirLv25.hp,
      },
      [14, 15, 15],
      data.cpm,
      { ivSource: 'pixel' },
    );
    expect(evolvedDusknoir.selectedSpecies?.id).toBe('dusknoir');
    expect(evolvedDusknoir.verification.status).toBe('verified');
    expect(evolvedDusknoir.verification.inferredLevel).toBe(25);

    // 3b) Renamed Duskull evolved into Dusknoir even when CP is obscured (HP exceeds Duskull/Dusclops max!)
    const dusknoirLv50 = statsAt(byId.get('dusknoir')!.baseStats!, [15, 15, 15], 50, data.cpm);
    const evolvedCoveredCp = resolveAppraisalSpeciesAndVerify(
      data.species,
      {
        ...baseReading,
        speciesName: 'Duskull',
        formHints: [],
        attackIv: 15,
        defenseIv: 15,
        hpIv: 15,
        cp: null,
        hp: dusknoirLv50.hp,
      },
      [15, 15, 15],
      data.cpm,
      { ivSource: 'pixel' },
    );
    expect(evolvedCoveredCp.selectedSpecies?.id).toBe('dusknoir');
    expect(evolvedCoveredCp.addedUncertainFields).toContain('form');
    expect(evolvedCoveredCp.candidates.map((c) => c.id)).toContain('duskull');
  });

  it('maps isXxl and frameNumber into library entries', () => {
    const duskull = byId.get('duskull')!;
    const stats = statsAt(duskull.baseStats!, [10, 10, 10], 20, data.cpm);
    const xxl: ScannedItem = {
      frame: {
        id: 'xxl',
        dataUrl: 'data:image/jpeg;base64,AAAA',
        mimeType: 'image/jpeg',
        width: 100,
        height: 200,
        sourceName: 'test.png',
        sourceKind: 'image',
        sourceId: 'src-1',
        frameNumber: 4,
        included: true,
      },
      reading: {
        id: 'xxl',
        readable: true,
        reason: null,
        speciesName: 'Duskull',
        formHints: [],
        attackIv: 10,
        defenseIv: 10,
        hpIv: 10,
        cp: stats.cp,
        hp: stats.hp,
        gender: 'unknown',
        isShadow: false,
        isShiny: false,
        isCostume: false,
        isTraded: false,
        isMaxBattle: false,
        isXxl: true,
        confidence: 'high',
        uncertainFields: [],
      },
      candidates: [duskull],
      selectedSpecies: duskull,
      appliedIvs: [10, 10, 10],
      verification: verifyAppraisalStats(duskull, [10, 10, 10], stats.cp, stats.hp, data.cpm),
    };

    const libEntry = toLibraryEntry(
      xxl,
      {
        maxLevel: 50,
        bestBuddy: false,
        floor: 0,
        threshold: 95,
        gender: 'unknown',
        eventPaths: false,
      },
      data.version,
    );
    expect(libEntry?.flags.xxl).toBe(true);
    expect(libEntry?.frameNumber).toBe(4);
  });
});
