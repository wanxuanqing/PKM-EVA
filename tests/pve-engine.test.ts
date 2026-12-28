import { describe, expect, it } from 'vitest';
import {
  computeGymDefense,
  computeMaxBattleData,
  computeRaidRankings,
  defensiveResistances,
  evalRaidMoveset,
  maxAttackDamage,
  typeEffectiveness,
  // @ts-expect-error Open PvE engine runs in Node, outside browser TypeScript.
} from '../scripts/pve-engine.mjs';

describe('open PvE calculation engine', () => {
  it('computes exact Lv 40 Max Attack damage across Dynamax, Gigantamax, Crowned, and Eternatus', () => {
    // Dynamax Gardevoir (237 Atk, STAB, 350 power) vs Dynamax Gallade (237 Atk, non-STAB Fairy)
    expect(maxAttackDamage({ baseAtk: 237, power: 350, stab: true })).toBe(233);
    expect(maxAttackDamage({ baseAtk: 237, power: 350, stab: false })).toBe(194);
    // Gigantamax Gengar (261 Atk, STAB, 450 power)
    expect(maxAttackDamage({ baseAtk: 261, power: 450, stab: true })).toBe(328);
    // Crowned Sword Zacian (332 Atk, STAB, 350 power)
    expect(maxAttackDamage({ baseAtk: 332, power: 350, stab: true })).toBe(320);
    // Eternatus (278 Atk, STAB, 450 power)
    expect(maxAttackDamage({ baseAtk: 278, power: 450, stab: true })).toBe(348);
  });

  it('computes type effectiveness including double resistances and defensive resistance lists', () => {
    expect(typeEffectiveness('dragon', ['steel', 'fairy'])).toBeCloseTo(0.625 * 0.390625, 6);
    expect(typeEffectiveness('normal', ['ghost'])).toBeCloseTo(0.390625, 6);
    expect(typeEffectiveness('fire', ['grass', 'steel'])).toBeCloseTo(1.6 * 1.6, 6);
    expect(defensiveResistances(['steel', 'fairy'])).toContain('dragon');
    expect(defensiveResistances(['steel', 'fairy'])).not.toContain('fire');
  });

  it('evaluates lifetime-energy raid movesets with Shadow, STAB, and SE multipliers', () => {
    const stats = { baseAttack: 271, baseDefense: 182, baseStamina: 155 };
    const fm = { name: 'Hex', type: 'Ghost', power: 8, duration: 1000, energy_delta: 13 };
    const cm = {
      name: 'Shadow Ball',
      type: 'Ghost',
      power: 100,
      duration: 3000,
      energy_delta: -50,
    };

    const regular = evalRaidMoveset({
      stats,
      types: ['ghost', 'fire'],
      fm,
      cm,
      targetType: 'ghost',
      isShadow: false,
    });
    const shadow = evalRaidMoveset({
      stats,
      types: ['ghost', 'fire'],
      fm,
      cm,
      targetType: 'ghost',
      isShadow: true,
    });
    const noStab = evalRaidMoveset({
      stats,
      types: ['fire'],
      fm,
      cm,
      targetType: 'ghost',
      isShadow: false,
    });

    expect(regular).not.toBeNull();
    expect(shadow.dps).toBeGreaterThan(regular.dps * 1.15);
    expect(shadow.tdo).toBeLessThan(regular.tdo * 1.05);
    expect(shadow.er).toBeGreaterThan(regular.er);
    expect(regular.dps).toBeGreaterThan(noStab.dps * 1.15);
    expect(
      evalRaidMoveset({ stats: null, types: ['ghost'], fm, cm, targetType: 'ghost' }),
    ).toBeNull();
    expect(
      evalRaidMoveset({
        stats,
        types: ['ghost'],
        fm: { ...fm, duration: 0 },
        cm,
        targetType: 'ghost',
      }),
    ).toBeNull();
  });

  it('computes Gym Defense species-bulk tiers while excluding Shadows, Megas, and Legendaries', () => {
    const makeEntry = (
      dex: number,
      id: string,
      name: string,
      hp: number,
      def: number,
      cls = '',
    ) => ({
      species: {
        id,
        name,
        dex,
        shadow: id.endsWith('_shadow'),
        temporary: id.endsWith('_mega'),
        baseStats: { atk: 120, def, hp },
      },
      dd: {
        id: dex,
        name,
        form: 'Normal',
        released: true,
        class: cls,
        stats: { baseAttack: 120, baseDefense: def, baseStamina: hp },
      },
    });

    const fixture = [
      makeEntry(242, 'blissey', 'Blissey', 496, 169),
      makeEntry(113, 'chansey', 'Chansey', 487, 128),
      makeEntry(143, 'snorlax', 'Snorlax', 330, 169),
      // Excluded: Shadow, Mega, Legendary
      makeEntry(242, 'blissey_shadow', 'Blissey (Shadow)', 496, 169),
      makeEntry(306, 'aggron_mega', 'Aggron (Mega)', 172, 331),
      makeEntry(249, 'lugia', 'Lugia', 235, 310, 'POKEMON_CLASS_LEGENDARY'),
      // Allowed Mythical: Melmetal
      makeEntry(809, 'melmetal', 'Melmetal', 264, 190, 'POKEMON_CLASS_MYTHIC'),
      // Fill remaining A-tier fixtures to meet the >=15 sanity guard
      ...Array.from({ length: 13 }, (_, i) =>
        makeEntry(900 + i, `tank_${i}`, `Tank ${i}`, 250, 200),
      ),
    ];

    const result = computeGymDefense({
      species: fixture.map((f) => f.species),
      ddPkm: fixture.map((f) => f.dd),
      sourceUrl: 'https://example.test/pogo_pkm.min.json',
      retrieved: '2026-12-28T00:00:00.000Z',
    });

    expect(result.selected.map((r: { id: string }) => r.id)).toContain('blissey');
    expect(result.selected.map((r: { id: string }) => r.id)).toContain('melmetal');
    expect(result.selected.map((r: { id: string }) => r.id)).not.toContain('blissey_shadow');
    expect(result.selected.map((r: { id: string }) => r.id)).not.toContain('aggron_mega');
    expect(result.selected.map((r: { id: string }) => r.id)).not.toContain('lugia');
    expect(result.selected.find((r: { id: string }) => r.id === 'blissey').tier).toBe('SS');
    expect(result.selected.find((r: { id: string }) => r.id === 'chansey').tier).toBe('S');

    expect(() =>
      computeGymDefense({
        species: [fixture[0].species],
        ddPkm: [fixture[0].dd],
        sourceUrl: 'https://example.test/pogo_pkm.min.json',
        retrieved: '2026-12-28T00:00:00.000Z',
      }),
    ).toThrow('Unexpectedly few gym-defense');
  });

  it('rejects incomplete upstream PvE and Pokebattler /max inputs', () => {
    expect(() =>
      computeRaidRankings({
        ddPkm: [],
        ddFm: [],
        ddCm: [],
        roster: [],
        gm: { pokemon: [], moves: [] },
        rules: {},
        sourceBaseUrl: 'https://example.test',
        retrieved: '2026-12-28T00:00:00.000Z',
      }),
    ).toThrow('Incomplete PvE species source');

    expect(() =>
      computeMaxBattleData({
        pbMax: { dynamaxPokemon: [] },
        ddPkm: [],
        ddFm: [],
        catalog: { species: [] },
        gm: { pokemon: [], moves: [] },
        rules: {},
        sourceUrl: 'https://fight.pokebattler.com/max',
        retrieved: '2026-12-28T00:00:00.000Z',
      }),
    ).toThrow('Incomplete Pokebattler /max response');
  });
});
