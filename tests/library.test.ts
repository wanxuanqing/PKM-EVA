import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import pointer from '../src/data/current.json';
import type { Catalog, CollectionFlags, IVs, Settings } from '../src/types';
import { assessIVs, distribution } from '../src/lib/calculator';
import {
  buildEntryOptions,
  buildPokemonGoSearchString,
  compareLibraryCopies,
  entryDedupeKey,
  evaluateLibraryEntry,
  exportLibraryCsv,
  exportLibraryJson,
  parseLibraryImportJson,
  revalidateEntryCp,
  sortLibraryEntries,
  type LibraryEntry,
} from '../src/lib/library';
import {
  hasAppraisalOverlayFromRgba,
  selectSettledNovelIndices,
  type BandSignature,
} from '../src/lib/frameExtract';

const data = JSON.parse(readFileSync(`public${pointer.file}`, 'utf8')) as Catalog;
const byId = new Map(data.species.map((p) => [p.id, p]));

const baseSettings: Settings = {
  maxLevel: 50,
  bestBuddy: false,
  floor: 0,
  threshold: 95,
  gender: 'unknown',
  eventPaths: false,
};

const baseFlags: CollectionFlags = {
  shiny: false,
  costume: false,
  rare: false,
  sentimental: false,
  maxBattle: false,
  ordinaryExtra: false,
  alreadyTraded: false,
};

function makeEntry(
  id: string,
  speciesId: string,
  ivs: IVs,
  extra: Partial<LibraryEntry> = {},
): LibraryEntry {
  return {
    id,
    speciesId,
    ivs,
    settings: { ...baseSettings, ...(extra.settings ?? {}) },
    flags: { ...baseFlags, ...(extra.flags ?? {}) },
    date: '2026-11-27T00:00:00.000Z',
    version: data.version,
    verdict: 'Review',
    ...extra,
  };
}

function evalAll(entries: LibraryEntry[], options?: { keepXxl?: boolean }) {
  const map = new Map<string, ReturnType<typeof evaluateLibraryEntry>>();
  for (const entry of entries) {
    const { options: entryOptions } = buildEntryOptions(entry, byId, data);
    const calcs: Record<string, ReturnType<typeof assessIVs>> = {};
    for (const o of entryOptions) {
      if (!['GL', 'UL', 'ML'].includes(o.role) || !o.species.baseStats) continue;
      const calc = {
        base: o.species.baseStats,
        league: o.role as 'GL' | 'UL' | 'ML',
        maxLevel: entry.settings.maxLevel,
        minLevel: o.species.minLevel,
        floor: entry.settings.floor,
        eligible: o.species.eligible[o.role as 'GL' | 'UL' | 'ML'],
        cpm: data.cpm,
      };
      calcs[o.key] = assessIVs(calc, entry.ivs, distribution(calc), entry.settings.currentLevel);
    }
    map.set(entry.id, evaluateLibraryEntry(entry, byId, data, calcs, true, options));
  }
  return map;
}

describe('video appraisal-card detection and dwell-end filtering', () => {
  it('distinguishes white bottom-left appraisal card + orange/pink stat bars from dark and white storage screens', () => {
    const w = 20;
    const h = 100;
    const appraisal = new Uint8ClampedArray(w * h * 4);
    const darkGrid = new Uint8ClampedArray(w * h * 4);
    const whiteGrid = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        // Dark storage / map screen
        darkGrid[i] = 35;
        darkGrid[i + 1] = 55;
        darkGrid[i + 2] = 65;
        darkGrid[i + 3] = 255;

        // Bright white Pokémon storage grid (even with an orange sprite in bottom-left)
        if (y >= 74 && y <= 76 && x >= 2 && x <= 8) {
          whiteGrid[i] = 238;
          whiteGrid[i + 1] = 148;
          whiteGrid[i + 2] = 48;
        } else {
          whiteGrid[i] = 248;
          whiteGrid[i + 1] = 248;
          whiteGrid[i + 2] = 248;
        }
        whiteGrid[i + 3] = 255;

        // Appraisal screen: colored top sky, white bottom-left IV card with orange bar,
        // and non-white Team Leader portrait on the bottom-right.
        if (y >= 68 && y <= 88 && x >= 1 && x <= 10) {
          if (y >= 74 && y <= 76 && x >= 2 && x <= 8) {
            appraisal[i] = 238;
            appraisal[i + 1] = 148;
            appraisal[i + 2] = 48;
          } else {
            appraisal[i] = 248;
            appraisal[i + 1] = 248;
            appraisal[i + 2] = 248;
          }
        } else {
          appraisal[i] = 80;
          appraisal[i + 1] = 110;
          appraisal[i + 2] = 130;
        }
        appraisal[i + 3] = 255;
      }
    }
    expect(hasAppraisalOverlayFromRgba(appraisal, w, h)).toBe(true);
    expect(hasAppraisalOverlayFromRgba(darkGrid, w, h)).toBe(false);
    expect(hasAppraisalOverlayFromRgba(whiteGrid, w, h)).toBe(false);
  });

  it('skips non-appraisal dwell runs when appraisalOnly is enabled', () => {
    const sig = (v: number, hasAppraisalCard: boolean): BandSignature => ({
      top: new Uint8Array(20).fill(v),
      bottom: new Uint8Array(20).fill(v),
      hasAppraisalCard,
    });
    const seq = [sig(20, false), sig(20, false), sig(140, true), sig(140, true)];
    expect(selectSettledNovelIndices(seq, 'balanced', 100, { appraisalOnly: true })).toEqual([3]);
  });
});

describe('unified library cross-copy comparison, deduplication, and export', () => {
  it('ranks cross-copy leaders and flags only unprotected fully-outranked copies', () => {
    const bestDuskull = makeEntry('best', 'duskull', [1, 12, 13], {
      cp: 412,
      cpStatus: 'verified',
    });
    const weakDuskull = makeEntry('weak', 'duskull', [14, 1, 2], { cp: 389, cpStatus: 'verified' });
    const shinyWeak = makeEntry('shiny', 'duskull', [14, 1, 2], {
      cp: 390,
      cpStatus: 'verified',
      flags: { ...baseFlags, shiny: true },
    });
    const entries = [bestDuskull, weakDuskull, shinyWeak];
    const evaluated = evalAll(entries);
    const comparisons = compareLibraryCopies(entries, evaluated);

    expect(comparisons.get('best')!.leaderRoles.length).toBeGreaterThan(0);
    expect(comparisons.get('best')!.isFullyOutranked).toBe(false);

    expect(comparisons.get('weak')!.outrankedBy.length).toBeGreaterThan(0);
    expect(comparisons.get('weak')!.isFullyOutranked).toBe(true);

    // Shiny copy is protected and must never be marked fully outranked for transfer
    expect(comparisons.get('shiny')!.isFullyOutranked).toBe(false);
  });

  it('deduplicates identical scan signatures while distinguishing Shiny or different CP', () => {
    const a = makeEntry('1', 'duskull', [1, 12, 13], { cp: 412, hp: 60 });
    const b = makeEntry('2', 'duskull', [1, 12, 13], { cp: 412, hp: 60 });
    const c = makeEntry('3', 'duskull', [1, 12, 13], {
      cp: 412,
      hp: 60,
      flags: { ...baseFlags, shiny: true },
    });
    expect(entryDedupeKey(a)).toBe(entryDedupeKey(b));
    expect(entryDedupeKey(a)).not.toBe(entryDedupeKey(c));
  });

  it('generates safe Pokémon GO transfer search strings excluding protected copies', () => {
    const weak = makeEntry('1', 'duskull', [14, 1, 2], { cp: 389 });
    const shiny = makeEntry('2', 'duskull', [14, 1, 2], {
      cp: 400,
      flags: { ...baseFlags, shiny: true },
    });
    const shadow = makeEntry('3', 'duskull_shadow', [14, 1, 2], { cp: 401 });
    const query = buildPokemonGoSearchString([weak, shiny, shadow], byId, 'transfer');
    expect(query).toContain('355');
    expect(query).toContain('cp389');
    expect(query).not.toContain('cp400');
    expect(query).not.toContain('cp401');
    expect(query).toContain('!shiny&!shadow&!4*&!costume&!favorite');
  });

  it('round-trips JSON backup with metadata and exports CSV rows cleanly', () => {
    const entries = [
      makeEntry('e1', 'duskull', [1, 12, 13], {
        cp: 412,
        hp: 60,
        cpStatus: 'verified',
        triage: 'keep',
        note: 'GL rank #1 candidate',
      }),
    ];
    const json = exportLibraryJson(entries);
    const rawEnvelope = JSON.parse(json) as {
      schema: number;
      app: string;
      count: number;
      exportedAt: string;
    };
    expect(rawEnvelope.schema).toBe(1);
    expect(rawEnvelope.app).toBe('pkm-eva');
    expect(rawEnvelope.count).toBe(1);
    expect(typeof rawEnvelope.exportedAt).toBe('string');

    const parsed = parseLibraryImportJson(json);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].speciesId).toBe('duskull');
    expect(parsed[0].ivs).toEqual([1, 12, 13]);
    expect(parsed[0].triage).toBe('keep');
    expect(parsed[0].note).toBe('GL rank #1 candidate');

    const evaluated = evalAll(entries);
    const comparisons = compareLibraryCopies(entries, evaluated);
    const csv = exportLibraryCsv(entries, evaluated, comparisons, byId);
    expect(csv).toContain('Species,Form ID,Dex #');
    expect(csv).toContain('Duskull,duskull,355,1,12,13');
  });

  it('sorts library entries by Flagged first, Special flags, Verdict, IV%, and Species', () => {
    const clean = makeEntry('clean', 'duskull', [10, 10, 10], { cp: 400, cpStatus: 'verified' });
    const shiny = makeEntry('shiny', 'bulbasaur', [12, 12, 12], {
      cp: 500,
      cpStatus: 'verified',
      flags: { ...baseFlags, shiny: true },
    });
    const unverified = makeEntry('unverified', 'charizard', [14, 14, 14], {
      cpStatus: 'unverified',
    });
    const uncertain = makeEntry('uncertain', 'azelf', [13, 13, 13], {
      cp: 1800,
      cpStatus: 'verified',
      uncertainFields: ['defenseIv'],
    });
    const mismatch = makeEntry('mismatch', 'mewtwo', [15, 13, 13], {
      cp: 4178,
      cpStatus: 'mismatch',
    });

    const entries = [clean, shiny, unverified, uncertain, mismatch];
    const evaluated = evalAll(entries);

    expect(sortLibraryEntries(entries, 'flagged', evaluated, byId).map((e) => e.id)).toEqual([
      'mismatch',
      'uncertain',
      'unverified',
      'shiny',
      'clean',
    ]);
    expect(sortLibraryEntries(entries, 'newest', evaluated, byId).map((e) => e.id)).toEqual([
      'clean',
      'shiny',
      'unverified',
      'uncertain',
      'mismatch',
    ]);
    expect(sortLibraryEntries(entries, 'special', evaluated, byId)[0].id).toBe('shiny');
    expect(sortLibraryEntries(entries, 'iv-desc', evaluated, byId).map((e) => e.id)).toEqual([
      'unverified',
      'mismatch',
      'uncertain',
      'shiny',
      'clean',
    ]);
    expect(sortLibraryEntries(entries, 'species', evaluated, byId).map((e) => e.id)).toEqual([
      'uncertain',
      'shiny',
      'unverified',
      'clean',
      'mismatch',
    ]);
    // Pokémon # (Dex) ascending: Bulbasaur (#1), Charizard (#6), Mewtwo (#150), Duskull (#355), Azelf (#482)
    expect(sortLibraryEntries(entries, 'dex', evaluated, byId).map((e) => e.id)).toEqual([
      'shiny',
      'unverified',
      'mismatch',
      'clean',
      'uncertain',
    ]);

    // Frame # ascending (scanned frames first, legacy timestamp fallback, manual saves last)
    const framedEntries = [
      makeEntry('manual', 'mewtwo', [15, 15, 15]),
      makeEntry('f3', 'duskull', [10, 10, 10], { frameNumber: 3, timestampSec: 6.2 }),
      makeEntry('legacy', 'charizard', [12, 12, 12], { timestampSec: 12.0 }),
      makeEntry('f1', 'bulbasaur', [14, 14, 14], { frameNumber: 1, timestampSec: 1.5 }),
      makeEntry('f2', 'azelf', [13, 13, 13], { frameNumber: 2, timestampSec: 3.8 }),
    ];
    expect(sortLibraryEntries(framedEntries, 'frame', evaluated, byId).map((e) => e.id)).toEqual([
      'f1',
      'f2',
      'f3',
      'legacy',
      'manual',
    ]);
  });

  it('toggles Keep XXL for Showcases and excludes XXL from Outranked in both directions when enabled', () => {
    const strongXxl = makeEntry('strong-xxl', 'duskull', [1, 12, 13], {
      cp: 412,
      cpStatus: 'verified',
      flags: { ...baseFlags, xxl: true },
    });
    const regularMid = makeEntry('regular-mid', 'duskull', [5, 10, 10], {
      cp: 395,
      cpStatus: 'verified',
    });
    const weakXxl = makeEntry('weak-xxl', 'duskull', [14, 1, 2], {
      cp: 389,
      cpStatus: 'verified',
      flags: { ...baseFlags, xxl: true },
    });
    const entries = [strongXxl, regularMid, weakXxl];

    // With keepXxl OFF (default): XXL copies participate in normal verdict & Outranked comparison
    const evalOff = evalAll(entries, { keepXxl: false });
    const compOff = compareLibraryCopies(entries, evalOff, { keepXxl: false });
    expect(evalOff.get('weak-xxl')!.protectedCopy).toBe(false);
    expect(evalOff.get('weak-xxl')!.verdict?.verdict).not.toBe('Keep');
    expect(compOff.get('regular-mid')!.isFullyOutranked).toBe(true);
    expect(compOff.get('weak-xxl')!.isFullyOutranked).toBe(true);

    const searchOff = buildPokemonGoSearchString(entries, byId, 'transfer', { keepXxl: false });
    expect(searchOff).toContain('cp389');
    expect(searchOff).not.toContain('!xxl');

    // With keepXxl ON: XXL copies get Keep, are protected from transfer, and are completely
    // excluded from Outranked assessment in BOTH directions (neither marked Outranked nor
    // allowed to outrank regular battle copies).
    const evalOn = evalAll(entries, { keepXxl: true });
    const compOn = compareLibraryCopies(entries, evalOn, { keepXxl: true });
    expect(evalOn.get('weak-xxl')!.protectedCopy).toBe(true);
    expect(evalOn.get('weak-xxl')!.verdict?.verdict).toBe('Keep');
    expect(compOn.get('weak-xxl')!.isFullyOutranked).toBe(false);
    expect(compOn.get('weak-xxl')!.outrankedBy).toEqual([]);
    expect(compOn.get('strong-xxl')!.leaderRoles).toEqual([]);
    // Regular copy is NOT outranked by the strong XXL copy!
    expect(compOn.get('regular-mid')!.isFullyOutranked).toBe(false);
    expect(compOn.get('regular-mid')!.outrankedBy).toEqual([]);

    const searchOn = buildPokemonGoSearchString(entries, byId, 'transfer', { keepXxl: true });
    expect(searchOn).toContain('cp395');
    expect(searchOn).not.toContain('cp412');
    expect(searchOn).not.toContain('cp389');
    expect(searchOn).toContain('!shiny&!shadow&!4*&!costume&!favorite&!xxl');

    // Dedupe key, CSV export, and Special flags sort all recognize XXL
    const plainSame = makeEntry('plain-same', 'duskull', [1, 12, 13], { cp: 412 });
    expect(entryDedupeKey(strongXxl)).not.toBe(entryDedupeKey(plainSame));
    const csv = exportLibraryCsv(entries, evalOn, compOn, byId);
    expect(csv).toContain(',XXL,');
    expect(sortLibraryEntries([regularMid, weakXxl], 'special', evalOn, byId)[0].id).toBe(
      'weak-xxl',
    );
  });

  it('clears covered CP warnings cleanly when revalidating an entry with blank CP', () => {
    const hoopa = byId.get('hoopa_unbound')!;
    const covered = makeEntry('hoopa-1', 'hoopa_unbound', [15, 15, 14], {
      cp: null,
      cpStatus: 'unverified',
      cpReason: 'CP 35 looks covered or uncertain.',
      uncertainFields: ['cp', 'form'],
    });
    const cleaned = revalidateEntryCp(covered, hoopa, data.cpm);
    expect(cleaned.cpStatus).toBe('unverified');
    expect(cleaned.cpReason).toBeUndefined();
    expect(cleaned.suggestions).toEqual([]);
    expect(cleaned.uncertainFields).toBeUndefined();
  });
});
