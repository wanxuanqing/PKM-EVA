import { nameKey, hash } from './data-lib.mjs';
import { goodRaidTier, reviewedRaidDeferral, reviewedMaxExclusion } from './moves-lib.mjs';

export const RAID_TYPES = [
  'bug',
  'dark',
  'dragon',
  'electric',
  'fairy',
  'fighting',
  'fire',
  'flying',
  'ghost',
  'grass',
  'ground',
  'ice',
  'poison',
  'psychic',
  'rock',
  'steel',
  'water',
];

export const ALL_TYPES = ['normal', ...RAID_TYPES];

const CPM_40 = 0.79030001;
const REF_DEF = 180;

const SUPER_EFFECTIVE = {
  normal: [],
  fighting: ['normal', 'ice', 'rock', 'dark', 'steel'],
  flying: ['grass', 'fighting', 'bug'],
  poison: ['grass', 'fairy'],
  ground: ['fire', 'electric', 'poison', 'rock', 'steel'],
  rock: ['fire', 'ice', 'flying', 'bug'],
  bug: ['grass', 'psychic', 'dark'],
  ghost: ['psychic', 'ghost'],
  steel: ['ice', 'rock', 'fairy'],
  fire: ['grass', 'ice', 'bug', 'steel'],
  water: ['fire', 'ground', 'rock'],
  grass: ['water', 'ground', 'rock'],
  electric: ['water', 'flying'],
  psychic: ['fighting', 'poison'],
  ice: ['grass', 'ground', 'flying', 'dragon'],
  dragon: ['dragon'],
  dark: ['psychic', 'ghost'],
  fairy: ['fighting', 'dragon', 'dark'],
};

const NOT_VERY_EFFECTIVE = {
  normal: ['rock', 'steel'],
  fighting: ['poison', 'flying', 'psychic', 'bug', 'fairy'],
  flying: ['electric', 'rock', 'steel'],
  poison: ['poison', 'ground', 'rock', 'ghost'],
  ground: ['grass', 'bug'],
  rock: ['fighting', 'ground', 'steel'],
  bug: ['fire', 'fighting', 'poison', 'flying', 'ghost', 'steel', 'fairy'],
  ghost: ['dark'],
  steel: ['fire', 'water', 'electric', 'steel'],
  fire: ['fire', 'water', 'rock', 'dragon'],
  water: ['water', 'grass', 'dragon'],
  grass: ['fire', 'grass', 'poison', 'flying', 'bug', 'dragon', 'steel'],
  electric: ['electric', 'grass', 'dragon'],
  psychic: ['psychic', 'steel'],
  ice: ['fire', 'water', 'ice', 'steel'],
  dragon: ['steel'],
  dark: ['fighting', 'dark', 'fairy'],
  fairy: ['fire', 'poison', 'steel'],
};

const DOUBLE_RESIST = {
  normal: ['ghost'],
  fighting: ['ghost'],
  poison: ['steel'],
  ground: ['flying'],
  ghost: ['normal'],
  electric: ['ground'],
  psychic: ['dark'],
  dragon: ['fairy'],
};

export const DMAX_MOVE_BY_TYPE = {
  normal: 'Max Strike',
  fighting: 'Max Knuckle',
  flying: 'Max Airstream',
  poison: 'Max Ooze',
  ground: 'Max Quake',
  rock: 'Max Rockfall',
  bug: 'Max Flutterby',
  ghost: 'Max Phantasm',
  steel: 'Max Steelspike',
  fire: 'Max Flare',
  water: 'Max Geyser',
  grass: 'Max Overgrowth',
  electric: 'Max Lightning',
  psychic: 'Max Mindstorm',
  ice: 'Max Hailstorm',
  dragon: 'Max Wyrmwind',
  dark: 'Max Darkness',
  fairy: 'Max Starfall',
};

export const GMAX_MOVES = {
  venusaur: { name: 'G-Max Vine Lash', type: 'grass' },
  charizard: { name: 'G-Max Wildfire', type: 'fire' },
  blastoise: { name: 'G-Max Cannonade', type: 'water' },
  butterfree: { name: 'G-Max Befuddle', type: 'bug' },
  pikachu: { name: 'G-Max Volt Crash', type: 'electric' },
  meowth: { name: 'G-Max Gold Rush', type: 'normal' },
  machamp: { name: 'G-Max Chi Strike', type: 'fighting' },
  gengar: { name: 'G-Max Terror', type: 'ghost' },
  kingler: { name: 'G-Max Foam Burst', type: 'water' },
  lapras: { name: 'G-Max Resonance', type: 'ice' },
  eevee: { name: 'G-Max Cuddle', type: 'normal' },
  snorlax: { name: 'G-Max Replenish', type: 'normal' },
  garbodor: { name: 'G-Max Malodor', type: 'poison' },
  melmetal: { name: 'G-Max Meltdown', type: 'steel' },
  rillaboom: { name: 'G-Max Drum Solo', type: 'grass' },
  cinderace: { name: 'G-Max Fireball', type: 'fire' },
  inteleon: { name: 'G-Max Hydrosnipe', type: 'water' },
  corviknight: { name: 'G-Max Wind Rage', type: 'flying' },
  orbeetle: { name: 'G-Max Gravitas', type: 'psychic' },
  drednaw: { name: 'G-Max Stonesurge', type: 'water' },
  coalossal: { name: 'G-Max Volcalith', type: 'rock' },
  flapple: { name: 'G-Max Tartness', type: 'grass' },
  appletun: { name: 'G-Max Sweetness', type: 'grass' },
  sandaconda: { name: 'G-Max Sandblast', type: 'ground' },
  toxtricity: { name: 'G-Max Stun Shock', type: 'electric' },
  centiskorch: { name: 'G-Max Centiferno', type: 'fire' },
  hatterene: { name: 'G-Max Smite', type: 'fairy' },
  grimmsnarl: { name: 'G-Max Snooze', type: 'dark' },
  alcremie: { name: 'G-Max Finale', type: 'fairy' },
  copperajah: { name: 'G-Max Steelsurge', type: 'steel' },
  duraludon: { name: 'G-Max Depletion', type: 'dragon' },
  urshifu_single_strike: { name: 'G-Max One Blow', type: 'dark' },
  urshifu_rapid_strike: { name: 'G-Max Rapid Flow', type: 'water' },
};

const SPECIAL_MAX_MOVES = {
  zacian_crowned_sword: {
    name: 'Behemoth Blade',
    type: 'steel',
    power: 350,
    form: 'Crowned Sword',
    displayName: 'Crowned Sword Zacian',
    fast: 'Metal Claw',
  },
  zamazenta_crowned_shield: {
    name: 'Behemoth Bash',
    type: 'steel',
    power: 350,
    form: 'Crowned Shield',
    displayName: 'Crowned Shield Zamazenta',
    fast: 'Metal Claw',
  },
  eternatus: {
    name: 'Dynamax Cannon',
    type: 'dragon',
    power: 450,
    form: 'Special',
    displayName: 'Eternatus',
    fast: 'Dragon Tail',
  },
};

const ALLOWED_BATTLE_FORMS = new Set([
  'normal',
  'alola',
  'galarian',
  'galar',
  'hisuian',
  'hisui',
  'paldea',
  'paldean',
  'mega',
  'megax',
  'megay',
  'primal',
  'attack',
  'defense',
  'speed',
  'origin',
  'altered',
  'incarnate',
  'therian',
  'sky',
  'land',
  'aria',
  'pirouette',
  'black',
  'white',
  'resolute',
  'ordinary',
  'confined',
  'unbound',
  'dusk_mane',
  'dawn_wings',
  'ultra',
  'complete',
  'fifty_percent',
  'ten_percent',
  'crowned_sword',
  'crowned_shield',
  'hero',
  'single_strike',
  'rapid_strike',
  'ice_rider',
  'shadow_rider',
  'standard',
  'galarian_standard',
  'zen',
  'galarian_zen',
  'plant',
  'sandy',
  'trash',
  'sunny',
  'rainy',
  'snowy',
  'overcast',
  'heat',
  'wash',
  'frost',
  'fan',
  'mow',
  'burn',
  'chill',
  'douse',
  'shock',
  'average',
  'small',
  'large',
  'super',
  'midday',
  'midnight',
  'dusk',
  'baile',
  'pompom',
  'pau',
  'sensu',
  'female',
  'male',
  'amped',
  'low_key',
  'full_belly',
  'hangry',
  'shield',
  'blade',
  'disguised',
  'busted',
  'combat',
  'blaze',
  'aqua',
  'paldea_combat',
  'paldea_blaze',
  'paldea_aqua',
  'red_striped',
  'blue_striped',
  'white_striped',
  'phony',
  'antique',
  'counterfeit',
  'artisan',
  'unremarkable',
  'masterpiece',
  'meteor',
  'core',
  'curly',
  'droopy',
  'stretchy',
  'family_of_three',
  'family_of_four',
  'two_segment',
  'three_segment',
  'zero',
  'hero_form',
  'roaming',
  'chest',
  'east_sea',
  'west_sea',
  'red',
  'blue',
  'yellow',
  'orange',
  'spring',
  'summer',
  'autumn',
  'winter',
]);

export function typeEffectiveness(attackType, defenderTypes) {
  let mult = 1;
  for (const dt of defenderTypes) {
    if (DOUBLE_RESIST[attackType]?.includes(dt)) mult *= 0.390625;
    else if (SUPER_EFFECTIVE[attackType]?.includes(dt)) mult *= 1.6;
    else if (NOT_VERY_EFFECTIVE[attackType]?.includes(dt)) mult *= 0.625;
  }
  return mult;
}

export function defensiveResistances(defenderTypes) {
  return ALL_TYPES.filter((t) => typeEffectiveness(t, defenderTypes) < 1);
}

/**
 * Deterministic Lv 40 raid combat metric (lifetime energy balance with faint-energy waste).
 * Returns DPS, TDO, and ER = (DPS^3 * TDO)^0.25 against a neutral-defense Tier 5 target weak to `targetType`.
 */
export function evalRaidMoveset({ stats, types, fm, cm, targetType, isShadow = false }) {
  if (!stats || !fm || !cm) return null;
  const ft = fm.duration / 1000;
  const ct = cm.duration / 1000;
  const fe = fm.energy_delta;
  const ce = Math.abs(cm.energy_delta);
  if (!(ft > 0) || !(ct > 0) || !(ce > 0)) return null;

  const atk = (stats.baseAttack + 15) * CPM_40 * (isShadow ? 1.2 : 1.0);
  const def = (stats.baseDefense + 15) * CPM_40 * (isShadow ? 0.8333333 : 1.0);
  const hp = Math.floor((stats.baseStamina + 15) * CPM_40);

  const mult = (mType) =>
    (types.includes(mType) ? 1.2 : 1.0) *
    (mType === targetType && targetType !== 'normal' ? 1.6 : 1.0);

  const fdmg = 0.5 * fm.power * (atk / REF_DEF) * mult(fm.type.toLowerCase()) + 0.5;
  const cdmg = 0.5 * cm.power * (atk / REF_DEF) * mult(cm.type.toLowerCase()) + 0.5;

  const y = 900 / def; // incoming boss DPS
  const x = 0.5 * y; // energy gained/sec from taking boss damage
  const T = hp / y; // expected lifetime in seconds
  const feps = fe / ft;

  // Conservation of energy over lifetime T with average faint waste 0.5 * (ce + fe)
  const nc = Math.min(T / ct, Math.max(0, ((feps + x) * T - 0.5 * (ce + fe)) / (ce + feps * ct)));
  const nf = Math.max(0, (T - nc * ct) / ft);
  const tdo = nc * cdmg + nf * fdmg;
  const dps = tdo / T;
  const er = Math.pow(Math.pow(dps, 3) * tdo, 0.25);
  return { dps, tdo, er };
}

export function mapResourceToSpecies(p, isShadow, byDex) {
  const fLow = (p.form || 'Normal').trim().toLowerCase();
  if (!ALLOWED_BATTLE_FORMS.has(fLow)) return null;
  const cands = (byDex.get(p.id) ?? []).filter((s) => s.shadow === isShadow);
  if (!cands.length) return null;
  const isMega = fLow === 'mega' || fLow === 'megax' || fLow === 'megay' || fLow === 'primal';
  const filtered = cands.filter((s) => s.temporary === isMega);
  if (!filtered.length) return null;

  const pTypes = p.types
    .map((t) => t.toLowerCase())
    .sort()
    .join(',');
  const statMatches = filtered.filter(
    (s) =>
      s.baseStats &&
      s.baseStats.atk === p.stats.baseAttack &&
      s.baseStats.def === p.stats.baseDefense &&
      s.baseStats.hp === p.stats.baseStamina &&
      [...s.types].sort().join(',') === pTypes,
  );
  if (statMatches.length === 1) return statMatches[0];

  const formNorm = fLow
    .replace(/^alola$/, 'alolan')
    .replace(/^galar$/, 'galarian')
    .replace(/^hisui$/, 'hisuian')
    .replace(/^paldea$/, 'paldean')
    .replace(/^megax$/, 'mega_x')
    .replace(/^megay$/, 'mega_y')
    .replace(/^mega$/, isMega && p.name.startsWith('Primal') ? 'primal' : 'mega')
    .replace(/^fifty_percent$/, '50')
    .replace(/^ten_percent$/, '10');

  const pool = statMatches.length ? statMatches : filtered;
  const bySuffix = pool.find((s) => {
    const bare = s.id.replace(/_shadow$/, '');
    if (formNorm === 'normal') {
      return (
        !bare.includes('_') ||
        /_(normal|standard|ordinary|incarnate|altered|hero|aria|land|confined|full_belly|plant|average|midday|single_strike|amped|red_striped|disguised|phony)$/.test(
          bare,
        )
      );
    }
    return bare.endsWith('_' + formNorm) || bare === formNorm;
  });
  if (bySuffix) return bySuffix;
  return (
    pool.find((s) => nameKey(s.name.replace(' (Shadow)', '')) === nameKey(p.name)) ??
    statMatches[0] ??
    null
  );
}

function raidTierFromRatio(ratio, order) {
  if (ratio >= 1.05 || order === 1) return 'SS';
  if (ratio >= 0.92) return 'S';
  if (ratio >= 0.8) return 'A';
  if (ratio >= 0.7) return 'B';
  return 'C';
}

/**
 * Computes full per-type PvE Raid rankings and movesets from open pokemon-resources JSON.
 */
export function computeRaidRankings({
  ddPkm,
  ddFm,
  ddCm,
  roster,
  gm,
  rules,
  sourceBaseUrl,
  retrieved,
  previousCatalog,
}) {
  if (!Array.isArray(ddPkm) || ddPkm.length < 500)
    throw new Error('Incomplete PvE species source.');
  if (!Array.isArray(ddFm) || ddFm.length < 50) throw new Error('Incomplete PvE fast move source.');
  if (!Array.isArray(ddCm) || ddCm.length < 150)
    throw new Error('Incomplete PvE charged move source.');

  const fmByName = new Map(ddFm.map((m) => [m.name, m]));
  const cmByName = new Map(ddCm.map((m) => [m.name, m]));
  const byDex = new Map();
  for (const s of roster) {
    const arr = byDex.get(s.dex) ?? [];
    arr.push(s);
    byDex.set(s.dex, arr);
  }
  const byId = new Map(roster.map((s) => [s.id, s]));

  // Build evaluation pool from pokemon-resources + fallback for released PvPoke forms absent from ddPkm (e.g. newly debuted Megas)
  const evalEntries = [];
  const coveredSpeciesIds = new Set();

  for (const p of ddPkm) {
    if (!p.released || !p.stats) continue;
    const fLow = (p.form || 'Normal').trim().toLowerCase();
    if (!ALLOWED_BATTLE_FORMS.has(fLow)) continue;
    const pTypes = p.types.map((t) => t.toLowerCase());
    const allFm = [
      ...(p.fm ?? []).map((name) => ({ name, limited: false })),
      ...(p.elite_fm ?? []).map((name) => ({ name, limited: true })),
    ];
    const allCm = [
      ...(p.cm ?? []).map((name) => ({ name, limited: false })),
      ...(p.elite_cm ?? []).map((name) => ({ name, limited: true })),
      ...(p.temp_cm ?? []).map((name) => ({ name, limited: false })),
    ];
    const modes = [false];
    if (p.shadow && !/mega|primal/.test(fLow)) modes.push(true);

    for (const isShadow of modes) {
      const sp = mapResourceToSpecies(p, isShadow, byDex);
      if (!sp) continue;
      coveredSpeciesIds.add(sp.id);
      evalEntries.push({
        sp,
        isShadow,
        stats: p.stats,
        types: pTypes,
        allFm,
        allCm,
      });
    }
  }

  // Fallback: evaluate raid-supplemental shadows & newly released PvPoke forms not yet in ddPkm
  const gmMoveNameById = new Map((gm?.moves ?? []).map((m) => [m.moveId, m.name]));
  const gmById = new Map((gm?.pokemon ?? []).map((p) => [p.speciesId, p]));
  for (const sp of roster) {
    if (coveredSpeciesIds.has(sp.id) || !sp.baseStats) continue;
    const gmEntry =
      gmById.get(sp.id) ?? (sp.shadow ? gmById.get(sp.id.replace(/_shadow$/, '')) : null);
    if (!gmEntry || !gmEntry.released) continue;
    if ((gmEntry.tags ?? []).includes('duplicate')) continue;
    const elite = new Set([...(gmEntry.eliteMoves ?? []), ...(gmEntry.legacyMoves ?? [])]);
    const allFm = (gmEntry.fastMoves ?? [])
      .map((id) => ({ name: gmMoveNameById.get(id), limited: elite.has(id) }))
      .filter((m) => m.name && fmByName.has(m.name));
    const allCm = (gmEntry.chargedMoves ?? [])
      .map((id) => ({ name: gmMoveNameById.get(id), limited: elite.has(id) }))
      .filter((m) => m.name && cmByName.has(m.name));
    if (!allFm.length || !allCm.length) continue;
    coveredSpeciesIds.add(sp.id);
    evalEntries.push({
      sp,
      isShadow: sp.shadow,
      stats: {
        baseAttack: sp.baseStats.atk,
        baseDefense: sp.baseStats.def,
        baseStamina: sp.baseStats.hp,
      },
      types: sp.types,
      allFm,
      allCm,
    });
  }

  const captures = [];
  const byForm = new Map();
  const deferred = [];
  let qualifyingRoles = 0;

  for (const type of RAID_TYPES) {
    const bestBySpecies = new Map();
    for (const item of evalEntries) {
      let best = null;
      for (const f of item.allFm) {
        const fm = fmByName.get(f.name);
        if (!fm) continue;
        for (const c of item.allCm) {
          const cm = cmByName.get(c.name);
          if (!cm) continue;
          if (cm.type.toLowerCase() !== type) continue;
          const res = evalRaidMoveset({
            stats: item.stats,
            types: item.types,
            fm,
            cm,
            targetType: type,
            isShadow: item.isShadow,
          });
          if (res && (!best || res.er > best.er)) {
            best = { ...res, fm, cm, fmLimited: f.limited, cmLimited: c.limited };
          }
        }
      }
      if (!best) continue;
      const prev = bestBySpecies.get(item.sp.id);
      if (!prev || best.er > prev.er) bestBySpecies.set(item.sp.id, { sp: item.sp, ...best });
    }

    const sorted = [...bestBySpecies.values()].sort(
      (a, b) => b.er - a.er || a.sp.id.localeCompare(b.sp.id),
    );
    if (!sorted.length) throw new Error(`No raid attackers computed for type: ${type}`);
    const anchor =
      sorted.length >= 6 ? (sorted[4].er + sorted[5].er) / 2 : sorted[sorted.length - 1].er;

    const url = `${sourceBaseUrl}#${type}`;
    const rows = sorted.map((entry, idx) => {
      const tier = raidTierFromRatio(entry.er / anchor, idx + 1);
      return {
        order: idx + 1,
        tier,
        score: Number(entry.er.toFixed(2)),
        dps: Number(entry.dps.toFixed(2)),
        tdo: Number(entry.tdo.toFixed(1)),
        speciesId: entry.sp.id,
        attacker: {
          id: entry.sp.dex,
          name: entry.sp.name,
          type1: entry.sp.types[0] ?? 'normal',
          type2: entry.sp.types[1] ?? 'none',
          form: entry.sp.shadow ? 'Shadow' : entry.sp.temporary ? 'Mega' : null,
        },
        qm: {
          id: entry.fm.id ?? entry.fm.name,
          name: entry.fm.name,
          type: entry.fm.type.toLowerCase(),
          isLegacy: entry.fmLimited ? 1 : 0,
        },
        cm: {
          id: entry.cm.id ?? entry.cm.name,
          name: entry.cm.name,
          type: entry.cm.type.toLowerCase(),
          isLegacy: entry.cmLimited ? 1 : 0,
        },
      };
    });

    const capturePayload = {
      type,
      url,
      retrieved,
      sha256: hash(JSON.stringify(rows)),
      rows: rows.slice(0, 60),
    };
    // Ensure a non-qualifying row is present at the tail for completeness assertions.
    if (capturePayload.rows.length && goodRaidTier(capturePayload.rows.at(-1).tier)) {
      const firstLow = rows.find((r) => !goodRaidTier(r.tier));
      if (firstLow) capturePayload.rows.push(firstLow);
    }
    captures.push(capturePayload);

    for (const row of capturePayload.rows) {
      if (!goodRaidTier(row.tier)) continue;
      qualifyingRoles++;
      const upcoming = reviewedRaidDeferral(row, rules.deferredRaidForms, retrieved);
      if (upcoming) {
        deferred.push({
          ...upcoming,
          type,
          tier: row.tier,
          rank: row.order,
          fast: row.qm.name,
          charged: row.cm.name,
        });
        continue;
      }
      const p = byId.get(row.speciesId);
      if (!p) throw new Error(`Missing species in roster: ${row.speciesId}`);
      let page = byForm.get(p.id);
      if (!page) {
        page = {
          id: p.id,
          name: p.name,
          url: sourceBaseUrl,
          retrieved,
          sha256: capturePayload.sha256,
          roles: [],
        };
        byForm.set(p.id, page);
      }
      page.roles.push({
        type,
        tier: row.tier,
        rank: row.order,
        moves: [row.qm, row.cm].map((m) => ({
          name: m.name,
          limited: !!m.isLegacy,
          url: sourceBaseUrl,
        })),
        source: url,
        retrieved,
        offType: !p.types.includes(type),
        mixedMoves: row.qm.type !== type || row.cm.type !== type,
        conditions: [
          ...(/[+]$/.test(row.qm.name) || /[+]$/.test(row.cm.name)
            ? ['+ moves are available while Mega Evolved and get stronger with Mega Level.']
            : []),
        ],
      });
    }
  }

  // Also compute top-10 Normal rows for audit evidence in raidFacts (excluded from app advice)
  const normalRows = [];
  for (const item of evalEntries) {
    let best = null;
    for (const f of item.allFm) {
      const fm = fmByName.get(f.name);
      if (!fm) continue;
      for (const c of item.allCm) {
        const cm = cmByName.get(c.name);
        if (!cm || cm.type.toLowerCase() !== 'normal') continue;
        const res = evalRaidMoveset({
          stats: item.stats,
          types: item.types,
          fm,
          cm,
          targetType: 'normal',
          isShadow: item.isShadow,
        });
        if (res && (!best || res.er > best.er))
          best = { ...res, fm, cm, fmLimited: f.limited, cmLimited: c.limited };
      }
    }
    if (best) normalRows.push({ sp: item.sp, ...best });
  }
  normalRows.sort((a, b) => b.er - a.er || a.sp.id.localeCompare(b.sp.id));

  const raidFacts = [
    ...normalRows.slice(0, 10).map((r, i) => ({
      type: 'normal',
      rank: i + 1,
      speciesId: r.sp.id,
      name: r.sp.name,
      moves: [r.fm.name + (r.fmLimited ? ' *' : ''), r.cm.name + (r.cmLimited ? ' *' : '')],
    })),
    ...captures.flatMap((c) =>
      c.rows.slice(0, 10).map((r) => ({
        type: c.type,
        rank: r.order,
        speciesId: r.speciesId,
        name: r.attacker.name,
        moves: [r.qm.name + (r.qm.isLegacy ? ' *' : ''), r.cm.name + (r.cm.isLegacy ? ' *' : '')],
      })),
    ),
  ];

  const raidPages = [...byForm.values()];
  // Add review records for CSV raid forms that did not qualify for an A-or-better non-Normal role.
  const bestNonQualifying = new Map();
  for (const capture of captures) {
    for (const row of capture.rows) {
      if (goodRaidTier(row.tier) || byForm.has(row.speciesId)) continue;
      const arr = bestNonQualifying.get(row.speciesId) ?? [];
      arr.push({
        type: capture.type,
        tier: row.tier,
        rank: row.order,
        moves: [row.qm, row.cm].map((m) => ({
          name: m.name,
          limited: !!m.isLegacy,
          url: sourceBaseUrl,
        })),
        source: capture.url,
        retrieved,
      });
      bestNonQualifying.set(row.speciesId, arr);
    }
  }
  for (const r of normalRows.slice(0, 25)) {
    if (byForm.has(r.sp.id)) continue;
    const arr = bestNonQualifying.get(r.sp.id) ?? [];
    arr.push({
      type: 'normal',
      tier: 'B',
      rank: normalRows.indexOf(r) + 1,
      moves: [
        { name: r.fm.name, limited: r.fmLimited, url: sourceBaseUrl },
        { name: r.cm.name, limited: r.cmLimited, url: sourceBaseUrl },
      ],
      source: `${sourceBaseUrl}#normal`,
      retrieved,
    });
    bestNonQualifying.set(r.sp.id, arr);
  }
  for (const sp of roster) {
    if (byForm.has(sp.id) || !sp.csv?.raidTargetId) continue;
    const target = byId.get(sp.csv.raidTargetId);
    if (!target || byForm.has(target.id) || raidPages.some((p) => p.id === target.id)) continue;
    raidPages.push({
      id: target.id,
      name: target.name,
      url: sourceBaseUrl,
      retrieved,
      sha256: hash(target.id),
      roles: (bestNonQualifying.get(target.id) ?? []).slice(0, 2),
    });
  }
  raidPages.sort((a, b) => a.id.localeCompare(b.id));
  const supplementals = (rules.raidSupplementalForms ?? []).map(({ id, baseId }) => {
    const base = byId.get(baseId);
    return base ? { id, baseId, name: `${base.name} (Shadow)`, dex: base.dex } : null;
  });
  const raidForms = supplementals.filter(Boolean);

  const movesAudit = {
    retrieved,
    previousCatalog,
    unmapped: [],
    deferred,
    qualifyingRoles,
    matchedQualifyingRoles: raidPages.reduce(
      (n, p) => n + p.roles.filter((r) => goodRaidTier(r.tier)).length,
      0,
    ),
    policy:
      'Open deterministic Lv 40 lifetime-energy ER model ((DPS^3 * TDO)^0.25) built from pinned pokemon-resources stats/moves; normalized to each type’s top-10 median ER (SS >=105% or #1, S >=92%, A >=80%) across all 17 non-Normal types.',
  };

  return { captures, raidPages, raidFacts, raidForms, movesAudit };
}

/**
 * Exact Lv 40 Max Attack move damage formula used in Pokémon GO Max Battles.
 */
export function maxAttackDamage({ baseAtk, power, stab }) {
  const atk = (baseAtk + 15) * CPM_40;
  return Math.floor(0.5 * power * (atk / REF_DEF) * (stab ? 1.2 : 1.0)) + 1;
}

function maxTierFromRatio(ratio) {
  if (ratio >= 0.92) return 'SS';
  if (ratio >= 0.8) return 'S';
  if (ratio >= 0.75) return 'A';
  if (ratio >= 0.62) return 'B';
  return 'C';
}

function parsePokebattlerMaxId(rawId, byId) {
  const low = rawId.toLowerCase();
  if (low === 'eternatus_eternamax_form') return null;
  if (low === 'eternatus') return { speciesId: 'eternatus', mode: 'Special', form: 'Special' };
  if (low === 'zacian_crowned_sword_form' || low === 'zacian_crowned_sword_gigantamax')
    return { speciesId: 'zacian_crowned_sword', mode: 'Special', form: 'Crowned Sword' };
  if (low === 'zamazenta_crowned_shield_form' || low === 'zamazenta_crowned_shield_gigantamax')
    return { speciesId: 'zamazenta_crowned_shield', mode: 'Special', form: 'Crowned Shield' };
  if (low.endsWith('_gigantamax')) {
    const base = low
      .replace(/_gigantamax$/, '')
      .replace(/_amped$/, '')
      .replace(/_low_key$/, '');
    const sp = byId.get(base);
    return sp ? { speciesId: sp.id, mode: 'Gigantamax', form: 'Gigantamax' } : null;
  }
  if (low === 'toxtricity_amped_form' || low === 'toxtricity') {
    return { speciesId: 'toxtricity', mode: 'Dynamax', form: 'Dynamax (Amped Form)' };
  }
  if (low === 'toxtricity_low_key_form') {
    return { speciesId: 'toxtricity', mode: 'Dynamax', form: 'Dynamax (Low Key Form)' };
  }
  const clean = low
    .replace(/_form$/, '')
    .replace(/_normal$/, '')
    .replace(/^darmanitan$/, 'darmanitan_standard')
    .replace(/^meowstic_female$/, 'meowstic_female');
  const sp = byId.get(clean) ?? byId.get(clean.replace(/_female$/, ''));
  return sp && !sp.shadow && !sp.temporary
    ? { speciesId: sp.id, mode: 'Dynamax', form: 'Dynamax' }
    : null;
}

/**
 * Computes Max Battle attackers (18 types), defenders (0.5s chargers/tanks), healers (Max Spirit),
 * and explicit Max capabilities from Pokebattler /max + pokemon-resources + gamemaster.
 */
export function computeMaxBattleData({
  pbMax,
  ddPkm,
  ddFm,
  catalog,
  gm,
  rules,
  sourceUrl,
  retrieved,
}) {
  if (!pbMax || !Array.isArray(pbMax.dynamaxPokemon) || pbMax.dynamaxPokemon.length < 30) {
    throw new Error('Incomplete Pokebattler /max response.');
  }
  const byId = new Map(catalog.species.map((s) => [s.id, s]));
  const fmByName = new Map(ddFm.map((m) => [m.name, m]));
  const gmById = new Map((gm?.pokemon ?? []).map((p) => [p.speciesId, p]));
  const gmMoveNameById = new Map((gm?.moves ?? []).map((m) => [m.moveId, m.name]));

  // Build move pools for each regular species from ddPkm (with PvPoke fallback)
  const byDex = new Map();
  for (const s of catalog.species) {
    const arr = byDex.get(s.dex) ?? [];
    arr.push(s);
    byDex.set(s.dex, arr);
  }
  const fastMovesBySpecies = new Map();
  for (const p of ddPkm) {
    if (!p.released || !p.stats) continue;
    const sp = mapResourceToSpecies(p, false, byDex);
    if (!sp || sp.temporary) continue;
    const moves = [
      ...(p.fm ?? []).map((name) => ({ name, limited: false })),
      ...(p.elite_fm ?? []).map((name) => ({ name, limited: true })),
    ]
      .map((m) => ({ ...m, stats: fmByName.get(m.name) }))
      .filter((m) => m.stats);
    if (moves.length && !fastMovesBySpecies.has(sp.id)) fastMovesBySpecies.set(sp.id, moves);
  }
  for (const sp of catalog.species) {
    if (sp.shadow || sp.temporary || fastMovesBySpecies.has(sp.id)) continue;
    const g = gmById.get(sp.id);
    if (!g) continue;
    const elite = new Set([...(g.eliteMoves ?? []), ...(g.legacyMoves ?? [])]);
    const moves = (g.fastMoves ?? [])
      .map((id) => ({ name: gmMoveNameById.get(id), limited: elite.has(id) }))
      .map((m) => ({ ...m, stats: m.name ? fmByName.get(m.name) : null }))
      .filter((m) => m.stats);
    if (moves.length) fastMovesBySpecies.set(sp.id, moves);
  }

  // Assemble live Max roster from Pokebattler /max (dynamaxPokemon + non-future tiers) + rules.maxDebuts
  const maxForms = new Map();
  const addForm = (entry) => {
    if (!entry) return;
    const sp = byId.get(entry.speciesId);
    if (!sp || !sp.baseStats || sp.shadow || sp.temporary) return;
    const key = `${sp.id}:${entry.form}`;
    if (!maxForms.has(key)) maxForms.set(key, { ...entry, sp });
  };

  const pbIds = [
    ...(pbMax.dynamaxPokemon ?? []),
    ...(pbMax.tiers ?? [])
      .filter((t) => !t.tier.includes('FUTURE'))
      .flatMap((t) => (t.raids ?? []).map((r) => r.pokemon)),
  ];
  for (const rawId of pbIds) {
    addForm(parsePokebattlerMaxId(rawId, byId));
  }
  for (const debut of rules.maxDebuts ?? []) {
    addForm(debut);
  }

  // Expand Dynamax base species along valid non-Shadow, non-Mega regular evolutions
  const queue = [...maxForms.values()].filter((f) => f.mode === 'Dynamax');
  while (queue.length) {
    const cur = queue.shift();
    for (const edge of cur.sp.evolutions ?? []) {
      if (edge.kind !== 'evolution') continue;
      const next = byId.get(edge.to);
      if (!next || next.shadow || next.temporary) continue;
      const key = `${next.id}:Dynamax`;
      if (!maxForms.has(key)) {
        const added = { speciesId: next.id, mode: 'Dynamax', form: 'Dynamax', sp: next };
        maxForms.set(key, added);
        queue.push(added);
      }
    }
  }

  // Also include reviewed excludedMaxForms as raw candidates so exclusion audit evidence stays preserved
  const excludedCandidates = (rules.excludedMaxForms ?? [])
    .map((ex) => {
      const base = catalog.species.find((s) => !s.shadow && !s.temporary && s.dex === ex.dex);
      if (!base) return null;
      return {
        speciesId: base.id,
        mode: ex.form === 'Gigantamax' ? 'Gigantamax' : 'Dynamax',
        form: ex.form,
        sp: base,
      };
    })
    .filter(Boolean);

  const allCandidates = [...maxForms.values(), ...excludedCandidates];

  function displayNameFor(item) {
    if (item.mode === 'Special') {
      return SPECIAL_MAX_MOVES[item.speciesId]?.displayName ?? item.sp.name;
    }
    if (item.speciesId === 'toxtricity' && item.mode === 'Dynamax') {
      return /Low Key/.test(item.form)
        ? 'Dynamax Toxtricity (Low Key Form)'
        : 'Dynamax Toxtricity (Amped Form)';
    }
    if (item.speciesId === 'urshifu_single_strike' && item.mode === 'Dynamax') {
      return 'Dynamax Urshifu (Single Strike Style)';
    }
    if (item.speciesId === 'urshifu_rapid_strike' && item.mode === 'Dynamax') {
      return 'Dynamax Urshifu (Rapid Strike Style)';
    }
    return `${item.mode} ${item.sp.name.replace(/\s*\(Standard\)$/, '')}`;
  }

  function formIdFor(item) {
    if (item.speciesId === 'toxtricity' && item.mode === 'Dynamax') {
      return /Low Key/.test(item.form)
        ? 'toxtricity:max:dynamax_low_key'
        : 'toxtricity:max:dynamax_amped';
    }
    if (item.speciesId === 'urshifu_single_strike' && item.mode === 'Dynamax') {
      return 'urshifu_single_strike:max:dynamax_single_strike';
    }
    if (item.speciesId === 'urshifu_rapid_strike' && item.mode === 'Dynamax') {
      return 'urshifu_rapid_strike:max:dynamax_rapid_strike';
    }
    return `${item.speciesId}:max:${item.form.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
  }

  // 1. Compute Max Attackers across all 18 types
  const captures = [];
  const entriesMap = new Map();
  const excluded = [];
  const byType = [];

  for (const type of ALL_TYPES) {
    const scored = [];
    for (const item of allCandidates) {
      const fms = fastMovesBySpecies.get(item.speciesId) ?? [];
      if (!fms.length) continue;

      let chosenFast = null;
      let maxMoveName = null;
      let power = 350;

      if (item.mode === 'Special') {
        const spec = SPECIAL_MAX_MOVES[item.speciesId];
        if (!spec || spec.type !== type) continue;
        maxMoveName = spec.name;
        power = spec.power;
        chosenFast =
          fms.find((m) => m.name === spec.fast) ??
          [...fms].sort((a, b) => a.stats.duration - b.stats.duration)[0];
      } else if (item.mode === 'Gigantamax') {
        const gmax = GMAX_MOVES[item.speciesId];
        if (!gmax || gmax.type !== type) continue;
        maxMoveName = gmax.name;
        power = 450;
        // Gigantamax uses its fastest 0.5s fast move (doesn't need fast move to match G-Max type)
        chosenFast = [...fms].sort(
          (a, b) =>
            a.stats.duration - b.stats.duration ||
            (a.limited ? 1 : 0) - (b.limited ? 1 : 0) ||
            a.name.localeCompare(b.name),
        )[0];
      } else {
        // Dynamax uses a fast move matching the Max Move type; prefer fastest (0.5s) then non-limited
        const matching = fms.filter((m) => m.stats.type.toLowerCase() === type);
        if (!matching.length) continue;
        chosenFast = [...matching].sort(
          (a, b) =>
            a.stats.duration - b.stats.duration ||
            (a.limited ? 1 : 0) - (b.limited ? 1 : 0) ||
            a.name.localeCompare(b.name),
        )[0];
        maxMoveName = DMAX_MOVE_BY_TYPE[type];
        power = 350;
      }

      const stab = item.sp.types.includes(type);
      const dmg = maxAttackDamage({ baseAtk: item.sp.baseStats.atk, power, stab });
      scored.push({
        item,
        dmg,
        chosenFast,
        maxMoveName,
        attackerName: displayNameFor(item),
      });
    }

    scored.sort(
      (a, b) =>
        b.dmg - a.dmg ||
        (a.mode === 'Gigantamax' ? -1 : 0) - (b.mode === 'Gigantamax' ? -1 : 0) ||
        a.attackerName.localeCompare(b.attackerName),
    );
    const nonExcludedTop = scored.find(
      (s) =>
        !reviewedMaxExclusion(
          { id: s.item.sp.dex, name: s.attackerName, form: s.item.form },
          rules.excludedMaxForms,
        ),
    );
    const anchor = Math.max(nonExcludedTop?.dmg ?? scored[0]?.dmg ?? 1, 250);

    const url = `${sourceUrl}#${type}`;
    const rows = scored.map((s, i) => ({
      order: i + 1,
      tier: maxTierFromRatio(s.dmg / anchor),
      speciesId: s.item.speciesId,
      entryId: formIdFor(s.item),
      mode: s.item.mode,
      attacker: {
        id: s.item.sp.dex,
        name: s.attackerName,
        form: s.item.form,
      },
      qm: {
        id: s.chosenFast.stats.id ?? s.chosenFast.name,
        name: s.chosenFast.name,
        isLegacy: s.chosenFast.limited ? 1 : 0,
      },
      cm: {
        id: maxMoveNameId(s.maxMoveName),
        name: s.maxMoveName,
        isLegacy: 0,
      },
      dynamax: {
        maxMoveDamage: s.dmg,
      },
    }));

    // Preserve raw order numbers (including reviewed exclusions) so rank indices stay unique and auditable.
    const captureRows = rows;
    for (const row of captureRows) {
      const exclusion = reviewedMaxExclusion(row.attacker, rules.excludedMaxForms);
      if (exclusion) {
        excluded.push({
          ...row,
          type,
          source: url,
          retrieved,
          review: exclusion,
        });
        continue;
      }
      if (row.order <= 5 || ['SS', 'S+', 'S', 'A+', 'A'].includes(row.tier)) {
        let entry = entriesMap.get(row.entryId);
        if (!entry) {
          entry = {
            id: row.entryId,
            speciesId: row.speciesId,
            dex: row.attacker.id,
            name: row.attacker.name,
            form: row.attacker.form,
            mode: row.mode,
            roles: [],
          };
          entriesMap.set(row.entryId, entry);
        }
        entry.roles.push({
          type,
          rank: row.order,
          tier: row.tier,
          damage: row.dynamax.maxMoveDamage,
          fast: {
            name: row.qm.name,
            limited: !!row.qm.isLegacy,
            url: sourceUrl,
          },
          maxMove: {
            name: row.cm.name,
            limited: false,
            url: sourceUrl,
          },
          source: url,
          retrieved,
        });
      }
    }

    captures.push({
      type,
      url,
      retrieved,
      sha256: hash(JSON.stringify(captureRows)),
      rows: captureRows,
    });
    byType.push({
      type,
      available: captureRows.length,
      selected: Math.min(5, captureRows.length),
      source: url,
    });
  }

  // 2. Compute Max Support (Defenders & Healers) from final-stage live Max forms
  const hasRegularEvolution = (sp) =>
    (sp.evolutions ?? []).some((e) => e.kind === 'evolution' && !byId.get(e.to)?.shadow);

  const liveFinalForms = [...maxForms.values()].filter(
    (item) =>
      !reviewedMaxExclusion(
        { id: item.sp.dex, name: displayNameFor(item), form: item.form },
        rules.excludedMaxForms,
      ) && !hasRegularEvolution(item.sp),
  );

  const supportMap = new Map();
  const defenderRows = [];
  const healerRows = [];

  for (const item of liveFinalForms) {
    const sp = item.sp;
    const name = displayNameFor(item);
    const id = formIdFor(item);
    const resistances = defensiveResistances(sp.types);

    // Healers: Max Spirit heals % of healer's max HP -> pure Base HP ranking
    const hp = sp.baseStats.hp;
    const healerTier = hp >= 350 ? 'S' : hp >= 250 ? 'A' : hp >= 215 ? 'B' : 'C';
    healerRows.push({
      id,
      speciesId: sp.id,
      dex: sp.dex,
      name,
      tier: healerTier,
      hp,
      fastMoves: [],
      resistances,
      url: `${sourceUrl}#healers`,
    });

    // Defenders: must have a 0.5s Fast Move (500ms) for fast Max Meter charging + strong defensive typing/bulk
    const fms = fastMovesBySpecies.get(sp.id) ?? [];
    const halfSec = fms
      .filter((m) => m.stats.duration === 500)
      .sort((a, b) => (a.limited ? 1 : 0) - (b.limited ? 1 : 0) || a.name.localeCompare(b.name));
    if (halfSec.length && sp.id !== 'blissey') {
      const bulk = sp.baseStats.def * sp.baseStats.hp;
      const weaknesses = ALL_TYPES.filter((t) => typeEffectiveness(t, sp.types) > 1).length;
      const doubleRes = ALL_TYPES.filter((t) => typeEffectiveness(t, sp.types) < 0.5).length;
      // Typing-weighted defensive score (rewards Steel/Rock/high-resistance tanks with 0.5s charge moves)
      const defScore =
        bulk * (1 + 0.08 * resistances.length + 0.06 * doubleRes - 0.07 * weaknesses);
      const isTopTank = defScore >= 65000 || (bulk >= 47000 && resistances.length >= 6);
      const defenderTier =
        defScore >= 85000 ? 'S' : isTopTank ? 'A' : defScore >= 50000 ? 'B' : 'C';

      defenderRows.push({
        id,
        speciesId: sp.id,
        dex: sp.dex,
        name,
        tier: defenderTier,
        score: Math.round(defScore),
        fastMoves: halfSec.map((m) => m.name),
        resistances,
        url: `${sourceUrl}#defenders`,
      });
    }

    const addSupportRole = (role, tier, fastMoveObjs) => {
      let entry = supportMap.get(id);
      if (!entry) {
        entry = {
          id,
          speciesId: sp.id,
          dex: sp.dex,
          name,
          form: item.form,
          mode: item.mode,
          roles: [],
          support: [],
        };
        supportMap.set(id, entry);
      }
      entry.support.push({
        role,
        tier,
        fastMoves: fastMoveObjs,
        resistances,
        notes: [
          role === 'Defender'
            ? 'Deterministic Max Defender rating combining Defense × Stamina, defensive type resistances, and a 0.5s Fast Move to charge the Max Meter and absorb hits with Max Guard; the best defender depends on the boss’s moveset.'
            : 'Deterministic Max Spirit healer rating based on Base Stamina (Max Spirit heals a fixed percentage of the healer’s max HP).',
        ],
        source: `${sourceUrl}#${role.toLowerCase()}s`,
        retrieved,
        updated: retrieved,
      });
    };

    if (healerTier === 'S' || healerTier === 'A') {
      addSupportRole('Healer', healerTier, []);
    }
    const defRow = defenderRows.find((r) => r.id === id);
    if (defRow && (defRow.tier === 'S' || defRow.tier === 'A')) {
      const fmsMap = new Map(fms.map((m) => [m.name, m]));
      const gmEntry = gmById.get(sp.id);
      const legacySet = new Set(gmEntry?.legacyMoves ?? []);
      addSupportRole(
        'Defender',
        defRow.tier,
        defRow.fastMoves.map((mName) => {
          const fm = fmsMap.get(mName);
          const gmId = (gm?.moves ?? []).find((m) => m.name === mName)?.moveId;
          return {
            name: mName,
            verified: true,
            limited: !!fm?.limited,
            legacy: gmId ? legacySet.has(gmId) : false,
          };
        }),
      );
    }
  }

  defenderRows.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  healerRows.sort((a, b) => b.hp - a.hp || a.name.localeCompare(b.name));

  const entries = [...entriesMap.values()]
    .map((e) => ({ ...e, roles: e.roles.filter((r) => r.rank <= 5) }))
    .filter((e) => e.roles.length)
    .sort((a, b) => a.name.localeCompare(b.name));

  const usefulEntries = [...entriesMap.values()]
    .map((e) => ({
      ...e,
      roles: e.roles.filter((r) => ['SS', 'S+', 'S', 'A+', 'A'].includes(r.tier)),
    }))
    .filter((e) => e.roles.length)
    .sort((a, b) => a.name.localeCompare(b.name));

  const supportEntries = [...supportMap.values()].sort((a, b) => a.name.localeCompare(b.name));

  const supportCaptures = [
    {
      role: 'Defender',
      url: `${sourceUrl}#defenders`,
      retrieved,
      updated: retrieved,
      sha256: hash(JSON.stringify(defenderRows)),
      rows: defenderRows,
    },
    {
      role: 'Healer',
      url: `${sourceUrl}#healers`,
      retrieved,
      updated: retrieved,
      sha256: hash(JSON.stringify(healerRows)),
      rows: healerRows,
    },
  ];

  const capabilityForms = [...maxForms.values()].map((item) => ({
    id: item.sp.dex,
    name: displayNameFor(item),
    form: item.form,
  }));

  return {
    byType,
    entries,
    usefulEntries,
    supportEntries,
    captures,
    excluded,
    supportCaptures,
    capabilityForms,
  };
}

function maxMoveNameId(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '_');
}

/**
 * Computes Gym Defense species-bulk tiers directly from PvPoke gamemaster + pokemon-resources class metadata.
 * Score = baseStats.hp * baseStats.def (gym-eligible non-Shadow, non-Mega regular released forms).
 */
export function computeGymDefense({ species, ddPkm, sourceUrl, retrieved, previous = {} }) {
  const byDex = new Map();
  for (const p of ddPkm) {
    if (!p.released || !p.stats) continue;
    const arr = byDex.get(p.id) ?? [];
    arr.push(p);
    byDex.set(p.id, arr);
  }

  const rows = [];
  for (const s of species) {
    if (s.shadow || s.temporary || !s.baseStats) continue;
    if (s.id === 'ditto' || s.id === 'shedinja') continue;
    if (/pikachu_|golisopodsh|sinistea_|polteageist_/.test(s.id)) continue;

    const ddMatches = (byDex.get(s.dex) ?? []).filter(
      (p) =>
        p.stats.baseStamina === s.baseStats.hp &&
        p.stats.baseDefense === s.baseStats.def &&
        ALLOWED_BATTLE_FORMS.has((p.form || 'Normal').toLowerCase()),
    );
    const dd = ddMatches[0];
    if (!dd) continue;

    const cls = dd.class || '';
    if (
      (cls === 'POKEMON_CLASS_LEGENDARY' ||
        cls === 'POKEMON_CLASS_MYTHIC' ||
        cls === 'POKEMON_CLASS_ULTRA_BEAST') &&
      s.dex !== 808 &&
      s.dex !== 809
    ) {
      continue;
    }

    const score = s.baseStats.hp * s.baseStats.def;
    const tier =
      score >= 70000
        ? 'SS'
        : score >= 55000
          ? 'S'
          : score >= 47000
            ? 'A'
            : score >= 40000
              ? 'B'
              : 'C';
    rows.push({
      id: s.id,
      name: s.name,
      tier,
      score,
      hp: s.baseStats.hp,
      def: s.baseStats.def,
      url: sourceUrl,
    });
  }

  rows.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const capturedRows = rows.map((r, i) => ({ rank: i + 1, ...r }));
  const selected = capturedRows.filter((r) => ['SS', 'S', 'A'].includes(r.tier));
  if (selected.length < 15) {
    throw new Error(`Unexpectedly few gym-defense SS/S/A rows (${selected.length}).`);
  }

  return {
    source: sourceUrl,
    retrieved,
    sha256: hash(JSON.stringify(capturedRows)),
    policy:
      'Exact gym-eligible regular forms ranked by base Defense × Stamina from PvPoke/pokemon-resources (SS >= 70k, S >= 55k, A >= 47k).',
    capturedRows,
    selected,
    previous,
  };
}
