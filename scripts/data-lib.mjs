import { parse } from 'csv-parse/sync';
import { createHash } from 'node:crypto';
import { load } from 'cheerio';
export const hash = (content) => createHash('sha256').update(content).digest('hex');
export const nameKey = (name) =>
  name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/♀/g, ' female ')
    .replace(/♂/g, ' male ')
    .replace(/\bforme?\b/g, '')
    .replace(/[^a-z0-9]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join(' ');
export function parseCatalog(text) {
  const rows = parse(text, {
    columns: (header) => header.map((s) => s.trim()),
    bom: true,
    skip_empty_lines: true,
  });
  const required = [
    'Pokémon / form',
    'Pokédex #',
    'Form ID',
    'Status',
    'Best uses',
    'Great League target (<200)',
    'Ultra League target (<200)',
    'Master League target (<200)',
    'Raid target',
  ];
  if (!rows.length || required.some((k) => !(k in rows[0])))
    throw new Error('CSV is empty or missing required columns.');
  if (new Set(rows.map((r) => r['Form ID'])).size !== rows.length)
    throw new Error('Duplicate CSV form IDs.');
  if (rows.some((r) => !r['Form ID'] || !/^\d+$/.test(r['Pokédex #'])))
    throw new Error('Malformed CSV form ID or Pokédex number.');
  return rows;
}
export function extractRaidFacts(html) {
  const $ = load(html);
  const tables = $('table').toArray();
  const types = [
    'normal',
    'fighting',
    'flying',
    'poison',
    'ground',
    'rock',
    'bug',
    'ghost',
    'steel',
    'fire',
    'water',
    'grass',
    'electric',
    'psychic',
    'ice',
    'dragon',
    'dark',
    'fairy',
  ];
  if (tables.length !== 18)
    throw new Error('Raid source schema changed: expected 18 type tables; manual review required.');
  return tables.flatMap((table, index) => {
    const heading = $(table)
      .parents()
      .toArray()
      .map((p) => $(p).find('h1,h2,h3').first().text())
      .find((t) => /Top 10 .*?-type Attackers/.test(t));
    const type = heading?.match(/Top 10 ([A-Za-z]+)-type Attackers/)?.[1].toLowerCase();
    if (type !== types[index])
      throw new Error('Raid table order or headings changed; manual review required.');
    const rows = $(table).find('tr').toArray().slice(1);
    if (rows.length !== 10) throw new Error('Incomplete raid source table.');
    return rows.map((row) => {
      const cells = $(row).find('td');
      const rank = parseInt(cells.eq(0).text(), 10);
      const name = cells.eq(1).text().trim();
      const fast = cells.eq(2).text().trim();
      const charged = cells.eq(3).text().trim();
      if (!name || !(rank >= 1 && rank <= 10) || !fast || !charged)
        throw new Error('Malformed raid source row.');
      return { type, rank, name, moves: [fast, charged] };
    });
  });
}
const cleanGo = (s) =>
  s
    .toLowerCase()
    .replace(/_normal$/, '')
    .replace(/_alola$/, '_alolan');
const pretty = (s) =>
  s
    .replace(/^ITEM_/, '')
    .replaceAll('_', ' ')
    .toLowerCase();
export function normalizeData({
  gm,
  go,
  rankings,
  rows,
  cpm,
  rules,
  raidFacts,
  raidPages = [],
  raidForms = [],
  retainedSpecies = [],
  retrieved,
  sources,
  version,
}) {
  const rowMap = new Map(rows.map((r) => [r['Form ID'], r]));
  const historical = new Map(retainedSpecies.map((p) => [p.id, p]));
  const gmMap = new Map(gm.pokemon.map((p) => [p.speciesId, p]));
  for (const form of raidForms) {
    if (gmMap.has(form.id)) continue;
    const base = gmMap.get(form.baseId);
    if (!base || form.id !== `${form.baseId}_shadow` || base.dex !== form.dex)
      throw new Error(`Unsupported sourced Shadow raid form: ${form.id}`);
    gmMap.set(form.id, {
      ...base,
      speciesId: form.id,
      speciesName: form.name,
      tags: [...(base.tags ?? []), 'shadow'],
      family: undefined,
      raidOnly: true,
    });
  }
  const goMap = new Map(
    go
      .filter((x) => x.data?.pokemonSettings)
      .map((x) => {
        const p = x.data.pokemonSettings;
        return [cleanGo(p.form || p.pokemonId), p];
      }),
  );
  // Explicitly model Dusk-capable Rockruff as a distinct GO form, with GO stats.
  const dusk = goMap.get('rockruff_dusk');
  if (dusk && !gmMap.has('rockruff_dusk'))
    gmMap.set('rockruff_dusk', {
      ...gmMap.get('rockruff'),
      speciesId: 'rockruff_dusk',
      speciesName: 'Rockruff (Dusk-capable)',
      baseStats: {
        atk: dusk.stats.baseAttack,
        def: dusk.stats.baseDefense,
        hp: dusk.stats.baseStamina,
      },
      nicknames: ['dusk rockruff'],
      family: undefined,
    });
  // Cosmetic forms remain distinct where GO supplies separate evolution branches.
  const addedBattleForms = [];
  for (const form of rules.battleFormVariants ?? []) {
    const base = gmMap.get(form.baseId),
      game = goMap.get(form.id),
      baseGame = goMap.get(form.baseId);
    const signature = (p) =>
      JSON.stringify([
        p?.stats,
        p?.type,
        p?.type2,
        [...(p?.quickMoves ?? [])].sort(),
        [...(p?.cinematicMoves ?? [])].sort(),
      ]);
    if (!base || !game || !baseGame || signature(game) !== signature(baseGame))
      throw new Error('Unverified shared battle form: ' + form.id);
    gmMap.set(form.id, { ...base, speciesId: form.id, speciesName: form.name, family: undefined });
    addedBattleForms.push(form.id);
  }
  const byName = new Map(gm.pokemon.map((p) => [nameKey(p.speciesName), p.speciesId]));
  rows.forEach((r) => byName.set(nameKey(r['Pokémon / form']), r['Form ID']));
  const inverseAlias = new Map(Object.entries(rules.goAliases).map(([id, go]) => [go, id]));
  const resolveGo = (s) =>
    rules.evolutionAliases?.[cleanGo(s)] ?? inverseAlias.get(cleanGo(s)) ?? cleanGo(s);
  const genderMap = new Map();
  for (const template of go) {
    const settings = template.data?.genderSettings;
    if (!settings) continue;
    const rawId = template.templateId.replace(/^SPAWN_V\d+_POKEMON_/, '');
    // Both Nidoran species use NIDORAN in template names; their payload IDs differ.
    const id = cleanGo(settings.form ?? (cleanGo(rawId) === 'nidoran' ? settings.pokemon : rawId));
    const allowed = Object.entries(settings.gender ?? {})
      .filter(([, value]) => value > 0)
      .map(([key]) => key.replace('Percent', ''))
      .sort();
    // A NORMAL form is more specific than the species-wide aggregate (Oinkologne).
    const priority = rawId.endsWith('_NORMAL') ? 2 : settings.form ? 1 : 0;
    const previous = genderMap.get(id);
    if (
      previous &&
      previous.priority === priority &&
      JSON.stringify(previous.allowed) !== JSON.stringify(allowed)
    )
      throw new Error(`Conflicting gender templates for ${id}`);
    if (!previous || priority > previous.priority)
      genderMap.set(id, { allowed, priority, template: template.templateId });
  }
  const battleSignature = (p) =>
    JSON.stringify([
      p.stats,
      p.type,
      p.type2,
      ...['quickMoves', 'cinematicMoves', 'eliteQuickMove', 'eliteCinematicMove'].map((key) =>
        [...(p[key] ?? [])].sort(),
      ),
    ]);
  const ranked = new Map();
  for (const [league, list] of Object.entries(rankings)) {
    if (
      !Array.isArray(list) ||
      list.length < 200 ||
      new Set(list.map((r) => r.speciesId)).size !== list.length
    )
      throw new Error(`Invalid ${league} rankings.`);
    list.forEach((r, i) => {
      if (!gmMap.has(r.speciesId)) throw new Error(`Ranking has unknown form ${r.speciesId}.`);
      const p = gmMap.get(r.speciesId);
      const canPurify =
        (p.tags ?? []).includes('shadoweligible') && !(p.tags ?? []).includes('shadow');
      const moves = (r.moveset ?? [])
        .filter((id) => id && id !== 'none')
        .map((id, idx) => {
          const allowed =
            idx === 0
              ? p.fastMoves.includes(id)
              : p.chargedMoves.includes(id) || (id === 'RETURN' && canPurify);
          if (!allowed) return null;
          const move = gm.moves.find((m) => m.moveId === id);
          return move
            ? {
                name: move.name,
                elite: (p.eliteMoves ?? []).includes(id),
                legacy: (p.legacyMoves ?? []).includes(id),
              }
            : null;
        })
        .filter(Boolean);
      if (!ranked.has(r.speciesId)) ranked.set(r.speciesId, {});
      ranked.get(r.speciesId)[league] = { rank: i + 1, score: r.score, moves, source: 'pvpoke' };
    });
  }
  const audit = {
    warnings: [],
    missingStats: [],
    missingEvolutionRules: [],
    rejectedEdges: [],
    csvRankChanges: 0,
    csvRaidClaims: 0,
    unknownRelease: rows.length,
  };
  // Include the complete CSV plus source-backed evolution targets, never a main-series Pokédex guess.
  const ids = new Set(rows.map((r) => r['Form ID']));
  // These GO forms / intermediate stages are missing from the CSV despite being relevant.
  for (const id of ['spewpa', 'cosmog', 'cosmoem', 'rockruff_dusk']) if (gmMap.has(id)) ids.add(id);
  for (const p of gm.pokemon)
    if (
      p.released &&
      !(p.tags ?? []).includes('duplicate') &&
      (p.family || ranked.has(p.speciesId))
    )
      ids.add(p.speciesId);
  for (const form of raidForms) ids.add(form.id);
  for (const id of [...addedBattleForms, ...(rules.sourceBackedEntries ?? [])]) {
    if (!gmMap.has(id)) throw new Error('Missing source-backed species: ' + id);
    ids.add(id);
  }
  const species = [];
  for (const id of ids) {
    const p = gmMap.get(id),
      row = rowMap.get(id);
    const shadow = (p?.tags ?? []).includes('shadow') || id.endsWith('_shadow');
    const temporary = (p?.tags ?? []).includes('mega') || /_mega|_primal/.test(id);
    const baseId = id.replace(/_shadow$/, '');
    const game = goMap.get(rules.goAliases[baseId] ?? baseId);
    const goId = rules.goAliases[baseId] ?? baseId;
    const genderId = rules.genderAliases?.[baseId] ?? goId;
    const inheritedFrom = temporary ? baseId.replace(/_(mega(?:_[xy])?|primal)$/, '') : null;
    const genderRecord =
      genderMap.get(genderId) ??
      (inheritedFrom ? genderMap.get(rules.goAliases[inheritedFrom] ?? inheritedFrom) : undefined);
    const genders = new Set(genderRecord?.allowed ?? []);
    const genderTemplates = genderRecord ? [genderRecord.template] : [];
    let sharedGenderAppearance = false;
    // Merge only cosmetic gender forms that already share a catalog battle record.
    // Distinct catalog IDs and forms with different moves or stats remain separate.
    for (const gender of ['male', 'female']) {
      const variantId = `${goId}_${gender}`;
      const variant = goMap.get(variantId);
      if (
        game &&
        variant &&
        !ids.has(variantId) &&
        battleSignature(game) === battleSignature(variant)
      ) {
        const variantGender = genderMap.get(variantId);
        for (const value of variantGender?.allowed ?? []) genders.add(value);
        if (variantGender) genderTemplates.push(variantGender.template);
        sharedGenderAppearance = true;
      }
    }
    const fixedGender = genders.size === 1 ? [...genders][0] : null;
    const originalName = row?.['Pokémon / form'] ?? p.speciesName;
    const genderName =
      fixedGender === 'male' && ids.has(`${baseId}_female`) && !/male/i.test(originalName)
        ? originalName.replace(/ \(Shadow\)$/, '') + ' (Male)' + (shadow ? ' (Shadow)' : '')
        : originalName;
    const notes = [];
    if (p?.raidOnly)
      notes.push(
        'Raid-only Shadow form from GO Hub; base stats and gender follow its regular GO form. PvP eligibility and live availability are not inferred.',
      );
    if (!p && !historical.get(id)?.baseStats) audit.missingStats.push(id);
    if (!p && historical.get(id)?.baseStats)
      notes.push(
        'Removed from the current PvPoke game master. Historical base stats are retained from the previous catalog; no current PvP eligibility is inferred.',
      );
    if (!game && !temporary) {
      audit.missingEvolutionRules.push(id);
      notes.push('Evolution and trade rules for this exact form are not fully mapped.');
    }
    if (rules.notes[id]) notes.push(rules.notes[id]);
    if (!row)
      notes.push(
        'Supplemental source-backed form or evolution stage absent from the original CSV; its release status is not inferred from simulator flags.',
      );
    const baseEligible = !!p && !p.raidOnly && !temporary && !['ditto', 'shedinja'].includes(id);
    const target = {
      id,
      dex: row ? Number(row['Pokédex #']) : p.dex,
      name: genderName,
      gender: {
        fixed: fixedGender,
        allowed: [...genders].sort(),
        templates: genderTemplates,
        ...(inheritedFrom && !genderMap.has(genderId) ? { inheritedFrom } : {}),
        sharedAppearance: sharedGenderAppearance,
        source: genderRecord ? 'go-gamemaster' : '',
      },
      aliases: [
        originalName,
        ...(sharedGenderAppearance ? ['male', 'female'].map((g) => `${originalName} ${g}`) : []),
        ...(p?.nicknames ?? []),
        ...(!shadow && !temporary ? [`${p?.speciesName} regular`, `${p?.speciesName} normal`] : []),
      ],
      types: (p?.types ?? historical.get(id)?.types ?? []).filter((t) => t !== 'none'),
      baseStats: p?.baseStats ?? historical.get(id)?.baseStats ?? null,
      shadow,
      temporary,
      tradable:
        shadow || temporary || p?.tags?.includes('untradeable')
          ? false
          : typeof game?.isTradable === 'boolean'
            ? game.isTradable
            : null,
      minLevel: Math.max(p?.levelFloor ?? 1, rules.minimumLevels[baseId] ?? 1),
      eligible: {
        GL: baseEligible && !gm.greatLeagueIneligible.includes(id),
        UL: baseEligible,
        ML: baseEligible,
      },
      rankings: ranked.get(id) ?? {},
      evolutions: [],
      raid: [],
      availability:
        rules.releaseEvidence?.[id] && rules.releaseEvidence[id].date <= retrieved.slice(0, 10)
          ? {
              status: 'documented',
              source: rules.releaseEvidence[id].source,
              note: rules.releaseEvidence[id].note,
            }
          : {
              status: 'unverified',
              note: 'CSV and simulator availability flags are not independent confirmation of a GO release.',
            },
      notes,
      csv: null,
    };
    if (row) {
      const pvp = [];
      for (const [league, title] of [
        ['GL', 'Great'],
        ['UL', 'Ultra'],
        ['ML', 'Master'],
      ]) {
        const claim = row[`${title} League target (<200)`];
        if (!claim) continue;
        const match = claim.match(/^(.*?)\s+#(\d+)$/);
        if (!match) throw new Error(`Unparseable CSV target: ${claim}`);
        const targetId = byName.get(nameKey(match[1])) ?? null;
        const rank = Number(match[2]);
        if (ranked.get(targetId)?.[league]?.rank !== rank) audit.csvRankChanges++;
        pvp.push({ league, targetId, rank, ideal: row[`Best ${league} IV`] ?? '' });
      }
      const raidLabel = row['Raid target'] ?? '';
      const raidName = raidLabel.replace(/\s+\([^()]+(?:listing|backup)\)$/, '');
      const raidTargetId = raidLabel ? (byName.get(nameKey(raidName)) ?? null) : null;
      if (raidLabel) audit.csvRaidClaims++;
      target.csv = {
        status: row.Status,
        uses: row['Best uses'].split(/,\s*/).filter(Boolean),
        pvp,
        raidTargetId,
        raidLabel,
      };
    }
    // GO templates define normal evolution branches, gender conditions, and temporary evolution.
    // Never inherit base-form branches for costumes, regional forms or battle-specific forms.
    if (game && !temporary)
      for (const branch of game.evolutionBranch ?? []) {
        if (branch.temporaryEvolution && shadow) continue;
        const suffix = branch.temporaryEvolution?.replace('TEMP_EVOLUTION_', '').toLowerCase();
        const resolved = suffix
          ? `${baseId}_${suffix}`
          : resolveGo(branch.form ?? branch.evolution ?? '');
        const to = shadow ? `${resolved}_shadow` : resolved;
        if (!ids.has(to) || to === id) {
          if (to !== id)
            audit.rejectedEdges.push({
              from: id,
              to,
              reason: 'Target is not in the supported catalog.',
            });
          continue;
        }
        const requirements = [];
        if (branch.candyCost) requirements.push(`${branch.candyCost} Candy`);
        if (branch.evolutionItemRequirement)
          requirements.push(`Item: ${pretty(branch.evolutionItemRequirement)}`);
        if (branch.genderRequirement) requirements.push(`${pretty(branch.genderRequirement)} only`);
        if (branch.onlyDaytime) requirements.push('Daytime');
        if (branch.onlyNighttime) requirements.push('Nighttime');
        if (branch.onlyDuskPeriod) requirements.push('Dusk only; Dusk-capable Rockruff required');
        if (branch.kmBuddyDistanceRequirement)
          requirements.push(`Walk ${branch.kmBuddyDistanceRequirement} km with this buddy`);
        if (branch.mustBeBuddy) requirements.push('Keep as your active buddy while evolving');
        if (branch.lureItemRequirement)
          requirements.push(`Required lure: ${pretty(branch.lureItemRequirement)}`);
        if (branch.onlyUpsideDown) requirements.push('Turn your phone upside down');
        if (branch.questDisplay?.length)
          requirements.push('Complete this copy’s evolution adventure shown in the game');
        if (branch.temporaryEvolutionEnergyCost)
          requirements.push(
            `Temporary form; initially ${branch.temporaryEvolutionEnergyCost} Energy (check current in-game cost)`,
          );
        if (baseId === 'rayquaza' && suffix)
          requirements.push('Dragon Ascent and a Meteorite required');
        const random =
          baseId === 'wurmple' ||
          (baseId === 'eevee' && ['vaporeon', 'jolteon', 'flareon'].includes(resolved));
        if (random)
          requirements.push(
            'Random branch unless an applicable one-time method remains; not guaranteed',
          );
        if (rules.evolutionAliases?.[cleanGo(branch.form ?? branch.evolution ?? '')])
          requirements.push(
            'Variants with identical battle stats share this target in the source catalog. The variant you obtain depends on this copy and the in-game evolution rules.',
          );
        const edge = {
          to,
          kind: suffix ? 'temporary' : to.startsWith('zygarde') ? 'form' : 'evolution',
          requirements,
          source: 'go-gamemaster',
          ...(branch.genderRequirement ? { gender: branch.genderRequirement.toLowerCase() } : {}),
          ...(random ? { random: true } : {}),
        };
        if (baseId === 'tyrogue') {
          edge.highestIV = { hitmonlee: 0, hitmonchan: 1, hitmontop: 2 }[resolved];
          requirements.push(
            'Branch depends on the highest IV; tied highest IVs can randomize the outcome',
          );
        }
        const existing = target.evolutions.find((e) => e.to === to);
        if (!existing) target.evolutions.push(edge);
        else if (existing.gender && edge.gender && existing.gender !== edge.gender) {
          // Pyroar's male/female forms share a battle-stat record. Either gender can reach it.
          delete existing.gender;
          existing.requirements = existing.requirements.filter((r) => !r.endsWith(' only'));
          existing.requirements.push(
            'Both genders can evolve; appearance follows the copy’s gender.',
          );
        }
      }
    if (game && !shadow && !temporary)
      for (const change of game.formChange ?? [])
        for (const form of change.availableForm ?? []) {
          const to = resolveGo(form);
          if (!ids.has(to) || to === id) continue;
          const requirements = [
            'Form change preserves this copy’s IVs; verify that the change is unlocked in the game.',
          ];
          if (change.candyCost) requirements.push(`${change.candyCost} Candy`);
          if (change.stardustCost) requirements.push(`${change.stardustCost} Stardust`);
          if (change.item)
            requirements.push(
              `${change.itemCostCount ?? ''} ${change.item === 'ITEM_BEANS' ? 'Zygarde Cells' : pretty(change.item)}`,
            );
          target.evolutions.push({ to, kind: 'form', requirements, source: 'go-gamemaster' });
        }
    species.push(target);
  }
  const byId = new Map(species.map((p) => [p.id, p]));
  // Only known event paths are shown, and only if the user explicitly includes them.
  for (const [from, to] of rules.eventEdges)
    if (byId.has(from) && byId.has(to)) {
      const p = byId.get(from);
      p.evolutions = p.evolutions.filter((e) => e.to !== to);
      p.evolutions.push({
        to,
        kind: 'evolution',
        eventOnly: true,
        requirements: [
          'Only during a specifically enabled GO evolution event. Not a normally reachable branch.',
        ],
        source: 'manual-rules',
      });
    }
  for (const { from, ...edge } of rules.extraEdges)
    if (byId.has(from) && byId.has(edge.to)) {
      const p = byId.get(from);
      p.evolutions = p.evolutions.filter((e) => e.to !== edge.to);
      p.evolutions.push(edge);
    }
  // No regular -> Shadow, Shadow -> Mega, or Nincada -> Shedinja paths are ever permitted.
  for (const p of species)
    p.evolutions = p.evolutions.filter((edge) => {
      const t = byId.get(edge.to);
      const valid =
        t &&
        t.shadow === p.shadow &&
        !(p.shadow && t.temporary) &&
        !(p.id === 'nincada' && t.id === 'shedinja');
      if (!valid)
        audit.rejectedEdges.push({
          from: p.id,
          to: edge.to,
          reason: 'Invalid Shadow, temporary-form or GO evolution relationship.',
        });
      return valid;
    });
  for (const fact of raidFacts.filter((f) => f.type !== 'normal')) {
    const id = fact.speciesId ?? rules.raidAliases?.[fact.name] ?? byName.get(nameKey(fact.name));
    const p = byId.get(id);
    if (!p) {
      const upcoming = (rules.deferredRaidForms ?? []).find(
        (form) => form.name === fact.name && retrieved.slice(0, 10) < form.availableFrom,
      );
      audit.warnings.push(
        upcoming
          ? 'Upcoming raid listing withheld until ' +
              upcoming.availableFrom +
              ': ' +
              fact.name +
              ' (' +
              fact.type +
              ').'
          : `Unmapped raid listing: ${fact.name} (${fact.type}).`,
      );
      continue;
    }
    let entry = p.raid.find((r) => r.tier === 'strong');
    if (!entry) {
      entry = {
        tier: 'strong',
        types: [],
        evidence:
          'Listed in the top 10 PvE attackers for an attacking type. This is a general raid shortlist, not a boss-specific result.',
        source: 'pve-raids',
        reviewed: retrieved.slice(0, 10),
        moves: [],
      };
      p.raid.push(entry);
    }
    if (!entry.types.includes(fact.type)) entry.types.push(fact.type);
    entry.moves.push(`${fact.type}: ${fact.moves.join(' + ')}`);
  }
  // Preserve broad CSV raid claims without promoting them to independently verified advice.
  for (const row of species) {
    const id = row.csv?.raidTargetId;
    const p = byId.get(id);
    if (p && !p.raid.length)
      p.raid.push({
        tier: row.csv.raidLabel.includes('backup') ? 'budget' : 'unverified',
        types: [],
        evidence: `Unverified CSV suggestion: ${row.csv.raidLabel}. Check moves, opponent and current alternatives.`,
        source: 'input-csv',
        reviewed: '',
      });
  }
  // Exact-form individual pages extend the shortlist to sourced budget options.
  for (const page of raidPages) {
    const p = byId.get(page.id);
    if (!p) throw new Error(`Unknown raid moves form: ${page.id}`);
    if (nameKey(p.name) !== nameKey(page.name) && rules.raidAliases?.[page.name] !== p.id)
      throw new Error(`Raid form mismatch: ${page.id}`);
    const roles = page.roles.filter(
      (r) => r.type !== 'normal' && ['SS', 'S+', 'S', 'A+', 'A'].includes(r.tier),
    );
    if (!roles.length) {
      for (const entry of p.raid)
        entry.moveReview = {
          source: page.url,
          retrieved: page.retrieved,
          reason: `PvE ER model lists ${page.roles.map((r) => `${r.type} ${r.tier}`).join('; ') || 'no recommended type roles'}. No role meets the app's A-or-better, non-Normal expansion rule.`,
        };
      continue;
    }
    const entry = p.raid[0] ?? { tier: 'budget' };
    entry.tier = 'strong';
    entry.types = roles.map((r) => r.type);
    entry.evidence = `Open PvE ER role ratings: ${roles.map((r) => `${r.type} ${r.tier} (#${r.rank})`).join('; ')}. General type roles, not a boss-specific simulation.`;
    entry.source = roles[0].source ?? page.url;
    entry.reviewed = page.retrieved.slice(0, 10);
    entry.moves = roles.map(
      (r) => `${r.type}: ${r.moves.map((m) => m.name + (m.limited ? ' *' : '')).join(' + ')}`,
    );
    entry.moveSets = roles.map((r) => ({
      type: r.type,
      tier: r.tier,
      rank: r.rank,
      fast: r.moves[0],
      charged: r.moves[1],
      source: r.source ?? page.url,
      retrieved: r.retrieved ?? page.retrieved,
      offType: r.offType ?? false,
      mixedMoves: r.mixedMoves ?? false,
      conditions: r.conditions ?? [],
    }));
    p.raid = [entry];
  }
  audit.warnings.push(
    'All CSV forms are retained. A simulator released flag does not independently verify GO availability.',
  );
  audit.warnings.push(
    'CSV-only raid candidates remain unverified unless supported by an A-or-better non-Normal PvE type role. Missing raid evidence never means no raid value.',
  );
  audit.warnings.push(
    'Known non-tradable research Pokémon use manually reviewed minimum levels. The default IV comparison remains all 4,096 combinations, even when some IVs are unobtainable.',
  );
  audit.warnings.push(
    'GO game-master templates do not establish live release status or event overrides. Costumes and special form changes require in-game confirmation.',
  );
  return {
    schema: 1,
    version,
    retrieved,
    calculatorVersion: '1.0.0',
    sources,
    species: species.sort((a, b) => a.name.localeCompare(b.name)),
    cpm,
    counts: {
      forms: rows.length,
      dexSpecies: new Set(rows.map((r) => r['Pokédex #'])).size,
      additionalTargets: species.length - rows.length,
    },
    audit,
  };
}
export function validateCatalog(data, expectedForms) {
  if (data.schema !== 1 || !data.version || data.cpm.length < 101)
    throw new Error('Incomplete snapshot or CPM data.');
  if (
    data.counts.forms !== expectedForms ||
    data.species.filter((p) => p.csv).length !== expectedForms
  )
    throw new Error('CSV coverage changed unexpectedly.');
  const ids = new Set(data.species.map((p) => p.id));
  if (ids.size !== data.species.length) throw new Error('Duplicate normalized form IDs.');
  for (const p of data.species) {
    if (p.gender?.fixed && !['male', 'female', 'genderless'].includes(p.gender.fixed))
      throw new Error(`Bad gender: ${p.id}`);
    if (p.gender?.allowed) {
      const { allowed, fixed } = p.gender;
      if (
        allowed.some((g) => !['male', 'female', 'genderless'].includes(g)) ||
        new Set(allowed).size !== allowed.length ||
        fixed !== (allowed.length === 1 ? allowed[0] : null)
      )
        throw new Error(`Inconsistent gender metadata: ${p.id}`);
    }
    if (p.baseStats && !Object.values(p.baseStats).every((n) => Number.isFinite(n) && n > 0))
      throw new Error(`Bad stats: ${p.id}`);
    for (const edge of p.evolutions)
      if (!ids.has(edge.to)) throw new Error(`Dangling edge: ${p.id} -> ${edge.to}`);
    for (const r of Object.values(p.rankings))
      if (!Number.isInteger(r.rank) || r.rank < 1) throw new Error(`Bad ranking: ${p.id}`);
  }
  // A sourced temporary raid target must remain reachable from its ordinary copy.
  const byId = new Map(data.species.map((p) => [p.id, p]));
  for (const mega of data.species.filter((p) => p.temporary && !p.shadow)) {
    const baseId = mega.id.replace(/_(mega(?:_[xy])?|primal)$/, '');
    const base = byId.get(baseId);
    const raidUseful = mega.raid.some(
      (r) =>
        r.source !== 'input-csv' &&
        r.tier !== 'unverified' &&
        r.moveSets?.some(
          (m) => m.type !== 'normal' && ['SS', 'S+', 'S', 'A+', 'A'].includes(m.tier),
        ),
    );
    if (
      base &&
      base.id !== mega.id &&
      base.dex === mega.dex &&
      raidUseful &&
      !base.evolutions.some((e) => e.to === mega.id && e.kind === 'temporary')
    )
      throw new Error(`Missing Mega/Primal raid path: ${base.id} -> ${mega.id}`);
  }
  const isTrustedMaxUrl = (url) =>
    typeof url === 'string' &&
    (url.startsWith('https://fight.pokebattler.com/') ||
      url.startsWith('https://github.com/') ||
      url.startsWith('https://db.pokemongohub.net/') ||
      url.startsWith('https://pokemongohub.net/post/guide/'));
  if (data.maxBattles) {
    const max = data.maxBattles;
    if (
      max.byType.length !== 18 ||
      new Set(max.byType.map((t) => t.type)).size !== 18 ||
      new Set(max.entries.map((e) => e.id)).size !== max.entries.length
    )
      throw new Error('Incomplete or duplicate Max Battle coverage');
    for (const e of max.entries) {
      const base = byId.get(e.speciesId);
      if (!base || base.dex !== e.dex || base.shadow || base.temporary || !e.roles.length)
        throw new Error(`Invalid Max Battle form: ${e.id}`);
      for (const r of e.roles)
        if (
          !Number.isInteger(r.rank) ||
          r.rank < 1 ||
          r.rank > 5 ||
          !r.tier ||
          !(r.damage > 0) ||
          !r.fast.name ||
          !r.maxMove.name ||
          !isTrustedMaxUrl(r.source)
        )
          throw new Error(`Invalid Max Battle role: ${e.id}`);
    }
    for (const e of max.usefulEntries ?? []) {
      const base = byId.get(e.speciesId);
      if (!base || base.dex !== e.dex || base.shadow || base.temporary || !e.roles.length)
        throw new Error('Invalid useful Max form: ' + e.id);
      for (const r of e.roles)
        if (
          !Number.isInteger(r.rank) ||
          r.rank < 1 ||
          !['SS', 'S+', 'S', 'A+', 'A'].includes(r.tier) ||
          !(r.damage > 0) ||
          !r.fast.name ||
          !r.maxMove.name ||
          !max.byType.some((t) => t.type === r.type) ||
          !isTrustedMaxUrl(r.source)
        )
          throw new Error('Invalid useful Max role: ' + e.id);
    }
    if (
      new Set((max.usefulEntries ?? []).map((e) => e.id)).size !== (max.usefulEntries?.length ?? 0)
    )
      throw new Error('Duplicate useful Max forms');
    const supportIds = new Set();
    for (const e of max.supportEntries ?? []) {
      const base = byId.get(e.speciesId);
      if (
        !base ||
        base.dex !== e.dex ||
        base.shadow ||
        base.temporary ||
        !e.support?.length ||
        e.roles.length ||
        supportIds.has(e.id)
      )
        throw new Error('Invalid Max support form: ' + e.id);
      supportIds.add(e.id);
      const roles = new Set();
      for (const r of e.support) {
        if (
          !['Defender', 'Healer'].includes(r.role) ||
          roles.has(r.role) ||
          !['SS', 'S+', 'S', 'A+', 'A'].includes(r.tier) ||
          !isTrustedMaxUrl(r.source) ||
          !Number.isFinite(Date.parse(r.retrieved)) ||
          !r.notes.length ||
          (r.role === 'Defender' && !r.fastMoves.length) ||
          (r.role === 'Healer' && r.fastMoves.length) ||
          r.fastMoves.some(
            (m) => !m.name || typeof m.verified !== 'boolean' || typeof m.limited !== 'boolean',
          )
        )
          throw new Error('Invalid Max support role: ' + e.id);
        roles.add(r.role);
      }
    }
    for (const t of max.byType) {
      const roles = max.entries.flatMap((e) => e.roles).filter((r) => r.type === t.type);
      const excluded = (max.excluded ?? []).filter((r) => r.type === t.type && r.order <= 5);
      for (const row of excluded) {
        if (
          !row.review?.reason ||
          !row.review?.source?.startsWith('https://') ||
          row.review.dex !== row.attacker?.id ||
          row.review.name !== row.attacker?.name ||
          row.review.form !== row.attacker?.form ||
          !Number.isInteger(row.order) ||
          row.order < 1 ||
          [...max.entries, ...(max.usefulEntries ?? []), ...(max.supportEntries ?? [])].some(
            (entry) => entry.name === row.attacker.name,
          )
        )
          throw new Error('Invalid reviewed Max exclusion');
      }
      const ranks = [...roles.map((r) => r.rank), ...excluded.map((r) => r.order)];
      if (
        t.selected !== Math.min(5, t.available) ||
        ranks.length !== t.selected ||
        new Set(ranks).size !== ranks.length ||
        ranks.some((rank) => rank > t.selected)
      )
        throw new Error(`Incomplete top-five Max Battle ranking: ${t.type}`);
    }
  }
  if (data.gymDefense) {
    if (
      !data.gymDefense.source?.startsWith('https://') ||
      !/^\d{4}-\d{2}-\d{2}$/.test(data.gymDefense.reviewed ?? '') ||
      !data.gymDefense.tiers ||
      !Object.keys(data.gymDefense.tiers).length
    )
      throw new Error('Invalid gym defense metadata.');
    for (const [id, tier] of Object.entries(data.gymDefense.tiers)) {
      const form = byId.get(id);
      if (!form || form.shadow || form.temporary || !['SS', 'S', 'A'].includes(tier))
        throw new Error(`Invalid gym defense form: ${id}`);
    }
  }
  if (data.artwork) {
    if (!data.artwork.forms || typeof data.artwork.forms !== 'object')
      throw new Error('Invalid artwork mapping.');
    for (const p of data.species) {
      const baseId = p.id.replace(/_shadow$/, '');
      if (baseId.includes('_') && !(baseId in data.artwork.forms))
        throw new Error(`Missing artwork decision for form: ${baseId}`);
    }
  }
  if (!(data.cpm[98] > 0.84 && data.cpm[100] > data.cpm[98]))
    throw new Error('Invalid level 50/51 CP multipliers.');
  return true;
}
