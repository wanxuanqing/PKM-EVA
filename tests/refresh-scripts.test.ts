import { describe, expect, it } from 'vitest';
import {
  compareCatalogs,
  parseArchiveVersion,
  parseGymDefenseHtml,
  planSnapshotPrune,
  // @ts-expect-error Refresh helpers run in Node, outside browser TypeScript.
} from '../scripts/refresh-lib.mjs';
import { formatHashRoute, parseHashRoute } from '../src/lib/hashRoute';

describe('refresh-lib snapshot pruning, gym parsing, and catalog diff', () => {
  it('plans deterministic archive and raw pruning while protecting active and referenced snapshots', () => {
    expect(parseArchiveVersion('catalog-2026-11-22-247a3868b291.json')).toBe(
      '2026-11-22-247a3868b291',
    );
    expect(parseArchiveVersion('moves-2026-11-22-247a3868b291.csv')).toBe(
      '2026-11-22-247a3868b291',
    );
    expect(parseArchiveVersion('notes.txt')).toBeNull();

    const archiveFiles = [
      { name: 'catalog-2026-10-01-aaa111.json', size: 100, mtimeMs: 1000 },
      { name: 'moves-2026-10-01-aaa111.json', size: 200, mtimeMs: 1000 },
      { name: 'catalog-2026-11-01-bbb222.json', size: 100, mtimeMs: 2000 },
      { name: 'catalog-2026-11-15-ccc333.json', size: 100, mtimeMs: 3000 },
      { name: 'moves-2026-11-15-ccc333.csv', size: 50, mtimeMs: 3000 },
      { name: 'catalog-2026-11-22-ddd444.json', size: 100, mtimeMs: 4000 },
    ];
    const rawFiles = [
      { name: 'original.csv', size: 500, mtimeMs: 500 },
      { name: 'sources-111111111111.json.gz', size: 1000, mtimeMs: 1000 },
      { name: 'sources-222222222222.json.gz', size: 1000, mtimeMs: 2000 },
      { name: 'sources-333333333333.json.gz', size: 1000, mtimeMs: 3000 },
    ];

    const auditFiles = [
      { name: 'audit-2026-10-01-aaa111.json', size: 100, mtimeMs: 1000 },
      { name: 'audit-2026-11-01-bbb222.json', size: 100, mtimeMs: 2000 },
      { name: 'audit-2026-11-22-ddd444.json', size: 100, mtimeMs: 4000 },
      { name: 'audit-2026-11-29-active.json', size: 100, mtimeMs: 5000 },
    ];

    const plan = planSnapshotPrune({
      archiveFiles,
      rawFiles,
      auditFiles,
      activeCatalogVersion: '2026-11-29-active',
      activeRawFile: 'data/raw/sources-111111111111.json.gz',
      protectedArchiveVersions: ['2026-10-01-aaa111'],
      keepArchiveVersions: 2,
      keepRawBundles: 2,
    });

    // Protected archive version + newest archive version kept; older unreferenced versions deleted
    expect(plan.keptArchiveVersions).toEqual(['2026-11-22-ddd444', '2026-10-01-aaa111']);
    expect(plan.deleteArchive.map((f: { name: string }) => f.name).sort()).toEqual([
      'catalog-2026-11-01-bbb222.json',
      'catalog-2026-11-15-ccc333.json',
      'moves-2026-11-15-ccc333.csv',
    ]);

    // Active raw bundle + newest other bundle kept; CSV untouched
    expect(plan.keepRaw.map((f: { name: string }) => f.name).sort()).toEqual([
      'original.csv',
      'sources-111111111111.json.gz',
      'sources-333333333333.json.gz',
    ]);
    expect(plan.deleteRaw.map((f: { name: string }) => f.name)).toEqual([
      'sources-222222222222.json.gz',
    ]);

    // Orphaned audit JSON deleted while active and retained archive audits stay intact
    expect(plan.deleteAudit.map((f: { name: string }) => f.name)).toEqual([
      'audit-2026-11-01-bbb222.json',
    ]);
  });

  it('parses GO Hub gym-defense HTML with 6-cell tier rows and 5-cell rowspan continuation rows', () => {
    const html = `
      <table><tbody>
        <tr>
          <td rowspan="2">SS</td>
          <td>#1</td>
          <td><a href="/pokemon/242">Blissey</a></td>
          <td>83,824</td>
          <td>496</td>
          <td>169</td>
        </tr>
        <tr>
          <td>#2</td>
          <td><a href="/pokemon/713-Hisuian">Hisuian Avalugg</a></td>
          <td>51,408</td>
          <td>216</td>
          <td>238</td>
        </tr>
        <tr>
          <td>B</td>
          <td>#19</td>
          <td><a href="/pokemon/149">Dragonite</a></td>
          <td>39,000</td>
          <td>209</td>
          <td>198</td>
        </tr>
      </tbody></table>
    `;
    const species = [
      { id: 'blissey', name: 'Blissey', dex: 242, shadow: false, temporary: false },
      { id: 'blissey_shadow', name: 'Blissey (Shadow)', dex: 242, shadow: true, temporary: false },
      { id: 'avalugg', name: 'Avalugg', dex: 713, shadow: false, temporary: false },
      {
        id: 'avalugg_hisuian',
        name: 'Avalugg (Hisuian)',
        dex: 713,
        shadow: false,
        temporary: false,
      },
      { id: 'dragonite', name: 'Dragonite', dex: 149, shadow: false, temporary: false },
    ];

    const parsed = parseGymDefenseHtml(html, species);
    expect(parsed.capturedRows).toHaveLength(3);
    expect(parsed.unmapped).toEqual([]);
    expect(parsed.selected).toEqual([
      expect.objectContaining({ id: 'blissey', tier: 'SS', rank: 1, score: 83824 }),
      expect.objectContaining({ id: 'avalugg_hisuian', tier: 'SS', rank: 2, score: 51408 }),
    ]);
  });

  it('computes structured before/after catalog diffs across forms, PvP, raids, Max support, and gym', () => {
    const before = {
      version: '2026-11-22-old',
      counts: { dexSpecies: 1, csvForms: 1 },
      species: [
        {
          id: 'clefable',
          name: 'Clefable',
          dex: 36,
          baseStats: { atk: 178, def: 162, hp: 216 },
          types: ['fairy'],
          rankings: { GL: { rank: 40, moves: ['Fairy Wind', 'Moonblast'] } },
          notes: [],
          evolutions: [],
          raid: [],
        },
      ],
      maxBattles: {
        support: {
          defenders: { entries: [{ id: 'regice', name: 'Regice', tier: 'A' }] },
          healers: { entries: [] },
        },
      },
      gymDefense: { tiers: { blissey: 'SS' } },
    };
    const after = {
      version: '2026-11-29-new',
      counts: { dexSpecies: 1, csvForms: 1 },
      species: [
        {
          ...before.species[0],
          rankings: { GL: { rank: 35, moves: ['Fairy Wind', 'Meteor Mash'] } },
        },
        {
          id: 'clefable_mega',
          name: 'Clefable (Mega)',
          dex: 36,
          baseStats: { atk: 253, def: 205, hp: 216 },
          types: ['fairy', 'flying'],
          rankings: {},
          notes: [],
          evolutions: [],
          raid: [
            {
              tier: 'strong',
              moveSets: [
                {
                  type: 'fairy',
                  tier: 'SS',
                  rank: 2,
                  fast: { name: 'Fairy Wind', limited: false },
                  charged: { name: 'Moonblast+', limited: false },
                },
              ],
            },
          ],
        },
      ],
      maxBattles: {
        support: {
          defenders: { entries: [] },
          healers: { entries: [] },
        },
      },
      gymDefense: { tiers: { blissey: 'SS' } },
    };

    const diff = compareCatalogs(before, after, { dateLocal: '2026-11-28' });
    expect(diff.added.map((a: { id: string }) => a.id)).toEqual(['clefable_mega']);
    expect(diff.removed).toEqual([]);
    expect(diff.pvp.GL.rankChangesInCurrentTop100).toEqual([
      { id: 'clefable', name: 'Clefable', before: 40, after: 35 },
    ]);
    expect(diff.pvp.GL.moveChangesInCurrentTop100).toHaveLength(1);
    expect(diff.raids.entered.map((r: { key: string }) => r.key)).toEqual(['clefable_mega:fairy']);
    expect(diff.maxSupport.left.map((s: { id: string }) => s.id)).toEqual(['regice']);
    expect(diff.gymDefense.entered).toEqual([]);
  });
});

describe('hashRoute helpers', () => {
  it('parses and formats tab and species hash routes cleanly', () => {
    expect(parseHashRoute('')).toEqual({ page: 'assess' });
    expect(parseHashRoute('#top')).toEqual({ page: 'top' });
    expect(parseHashRoute('#saved')).toEqual({ page: 'saved' });
    expect(parseHashRoute('#data')).toEqual({ page: 'data' });
    expect(parseHashRoute('#assess/clefable_mega')).toEqual({
      page: 'assess',
      speciesId: 'clefable_mega',
    });
    expect(parseHashRoute('#unknown')).toEqual({ page: 'assess' });

    expect(formatHashRoute('assess', 'duskull')).toBe('');
    expect(formatHashRoute('assess', 'clefable_mega')).toBe('#assess/clefable_mega');
    expect(formatHashRoute('top', 'duskull')).toBe('#top');
    expect(formatHashRoute('saved', 'clefable_mega')).toBe('#saved');
  });
});
