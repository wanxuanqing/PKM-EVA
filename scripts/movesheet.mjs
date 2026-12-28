export function buildMovesheet(data, bundle, previous) {
  const old = new Map((previous?.species ?? []).map((p) => [p.id, p]));
  const gm = JSON.parse(bundle.pvpoke.files['src/data/gamemaster.json']);
  const pokemon = new Map(gm.pokemon.map((p) => [p.speciesId, p]));
  const moves = new Map(gm.moves.map((m) => [m.moveId, m]));
  const rows = [];
  const counts = {
    pvp: 0,
    pvpChanged: 0,
    pvpNew: 0,
    pvpExcluded: 0,
    raidIncluded: 0,
    raidExcluded: 0,
    raidFormsWithMoves: 0,
    raidFormsMissingMoves: 0,
  };
  for (const [league, cap] of [
    ['GL', 1500],
    ['UL', 2500],
    ['ML', 10000],
  ]) {
    const raw = JSON.parse(
      bundle.pvpoke.files[`src/data/rankings/all/overall/rankings-${cap}.json`],
    );
    const rankings = new Map(raw.map((r, i) => [r.speciesId, { ...r, rank: i + 1 }]));
    // Retain the historically verified top-199 rows for audit; only ranks 1–100 are recommended.
    for (const p of data.species.filter(
      (s) => s.eligible[league] && s.rankings[league]?.rank < 200,
    )) {
      const ranking = rankings.get(p.id);
      const sourcePokemon = pokemon.get(p.id);
      const canPurify =
        (sourcePokemon.tags ?? []).includes('shadoweligible') &&
        !(sourcePokemon.tags ?? []).includes('shadow');
      const selected = ranking.moveset
        .filter((id) => id && id !== 'none')
        .map((id, i) => {
          const allowed =
            i === 0
              ? sourcePokemon.fastMoves.includes(id)
              : sourcePokemon.chargedMoves.includes(id) || (id === 'RETURN' && canPurify);
          if (!allowed || !moves.has(id))
            throw new Error(
              `${p.id} ${league}: PvPoke recommendation conflicts with its move pool: ${id}`,
            );
          return {
            id,
            name: moves.get(id).name,
            elite: (sourcePokemon.eliteMoves ?? []).includes(id),
            legacy: (sourcePokemon.legacyMoves ?? []).includes(id),
          };
        });
      if (
        selected.length !== p.rankings[league].moves.length ||
        selected.some((m, i) => m.name !== p.rankings[league].moves[i].name)
      )
        throw new Error(`${p.id} ${league}: app moves do not match PvPoke`);
      const before = old.get(p.id)?.rankings[league];
      const comparison = !before
        ? 'new'
        : JSON.stringify(before.moves) === JSON.stringify(p.rankings[league].moves)
          ? 'unchanged'
          : 'updated';
      const included = ranking.rank <= 100;
      if (included) counts.pvp++;
      else counts.pvpExcluded++;
      if (included && comparison === 'updated') counts.pvpChanged++;
      if (included && comparison === 'new') counts.pvpNew++;
      rows.push({
        id: p.id,
        name: p.name,
        shadow: p.shadow,
        gender: p.gender?.fixed ?? '',
        role: league,
        attackingType: '',
        rank: ranking.rank,
        previousRank: before?.rank ?? null,
        tier: '',
        includedInApp: included,
        verification: included
          ? 'Matched pinned PvPoke recommendation and exact-form move pool'
          : 'Outside top-100 recommendation cutoff; retained for audit',
        comparison,
        moves: selected,
        previousMoves: before?.moves ?? [],
        source: `https://github.com/pvpoke/pvpoke/blob/${bundle.pvpoke.commit}/src/data/rankings/all/overall/rankings-${cap}.json`,
        retrieved: bundle.pvpoke.retrieved ?? bundle.retrieved,
      });
    }
  }
  const pages = new Map((bundle.raidPages ?? []).map((p) => [p.id, p]));
  // Normal is excluded from recommendations, but retain its previous captured
  // rows in the audit export with their original source and retrieval time.
  for (const oldPage of bundle.previousRaidPages ?? []) {
    const current = pages.get(oldPage.id);
    const normal = oldPage.roles
      .filter((r) => r.type === 'normal')
      .map((r) => ({ ...r, source: oldPage.url, retrieved: oldPage.retrieved }));
    if (normal.length)
      pages.set(oldPage.id, {
        ...(current ?? oldPage),
        roles: [...(current?.roles ?? []), ...normal],
      });
  }
  for (const p of previous?.species ?? [])
    for (const league of ['GL', 'UL', 'ML']) {
      const before = p.rankings[league];
      if (!p.eligible[league] || !before || before.rank >= 200) continue;
      const current = data.species.find((s) => s.id === p.id);
      const after = current?.rankings[league];
      if (current?.eligible[league] && after?.rank < 200) continue;
      counts.pvpExcluded++;
      const cap = { GL: 1500, UL: 2500, ML: 10000 }[league];
      rows.push({
        id: p.id,
        name: p.name,
        shadow: p.shadow,
        gender: p.gender?.fixed ?? '',
        role: league,
        attackingType: '',
        rank: after?.rank ?? null,
        previousRank: before.rank,
        tier: '',
        includedInApp: false,
        verification: 'No longer meets current top-100 eligibility',
        comparison: 'no longer qualifying',
        moves: after?.moves ?? [],
        previousMoves: before.moves,
        source: `https://github.com/pvpoke/pvpoke/blob/${bundle.pvpoke.commit}/src/data/rankings/all/overall/rankings-${cap}.json`,
        retrieved: bundle.pvpoke.retrieved ?? bundle.retrieved,
      });
    }
  for (const p of data.species.filter((p) => p.raid.length || pages.has(p.id))) {
    const page = pages.get(p.id);
    if (p.raid.some((r) => r.moves?.length)) counts.raidFormsWithMoves++;
    else if (p.raid.length) counts.raidFormsMissingMoves++;
    if (page)
      for (const role of page.roles) {
        const included = p.raid.some((r) => r.moveSets?.some((m) => m.type === role.type));
        if (included) counts.raidIncluded++;
        else counts.raidExcluded++;
        rows.push({
          id: p.id,
          name: p.name,
          shadow: p.shadow,
          gender: p.gender?.fixed ?? '',
          role: 'Raid',
          attackingType: role.type,
          rank: role.rank,
          tier: role.tier,
          includedInApp: included,
          verification: 'Exact-form open PvE role recommendation',
          comparison: included
            ? 'sourced'
            : role.type === 'normal'
              ? 'Normal role excluded by app policy'
              : 'Below A-tier recommendation cutoff',
          moves: role.moves,
          previousMoves: old.get(p.id)?.raid.flatMap((r) => r.moves ?? []) ?? [],
          source: role.source ?? page.url,
          retrieved: role.retrieved ?? page.retrieved,
        });
      }
    // Keep every app recommendation represented, including shortlist-only sources and unresolved CSV candidates.
    for (const raid of p.raid.filter((r) => !r.moveSets?.length)) {
      const entries = raid.moves?.length ? raid.moves : [''];
      for (const text of entries) {
        const match = /^([^:]+): (.+) \+ (.+)$/.exec(text);
        const selected = match
          ? match.slice(2).map((name) => ({
              name: name.replace(/\s*[*†]/g, '').trim(),
              limited: /[*†]/.test(name),
            }))
          : [];
        rows.push({
          id: p.id,
          name: p.name,
          shadow: p.shadow,
          gender: p.gender?.fixed ?? '',
          role: 'Raid',
          attackingType: match?.[1] ?? '',
          rank: null,
          tier: raid.tier,
          includedInApp: false,
          verification: selected.length
            ? 'Open PvE type shortlist'
            : 'No qualifying sourced raid role',
          comparison: selected.length ? 'sourced' : 'unverified',
          moves: selected,
          previousMoves: old.get(p.id)?.raid.flatMap((r) => r.moves ?? []) ?? [],
          source:
            raid.source === 'pve-raids' || raid.source === 'gohub-raids'
              ? bundle.pveResources
                ? `https://github.com/${bundle.pveResources.repo}/blob/${bundle.pveResources.commit}/pogo_pkm.min.json`
                : 'https://db.pokemongohub.net/best/attackers-per-type'
              : raid.source,
          retrieved: raid.reviewed,
        });
      }
    }
  }
  // Keep reviewed upcoming forms in the datasheet even before a supported app record exists.
  for (const form of bundle.movesAudit?.deferred ?? []) {
    counts.raidExcluded++;
    rows.push({
      id: form.id,
      name: form.name,
      shadow: false,
      gender: '',
      role: 'Raid',
      attackingType: form.type,
      rank: form.rank,
      tier: form.tier,
      includedInApp: false,
      verification: 'GO Hub ranking; official debut pending',
      comparison: form.reason,
      moves: form.moves,
      previousMoves: [],
      source: form.rankingSource,
      retrieved: form.retrieved,
    });
  }
  return {
    schema: 1,
    catalogVersion: data.version,
    retrieved: bundle.retrieved,
    pvpokeCommit: bundle.pvpoke.commit,
    policy: bundle.movesAudit?.policy ?? 'Existing sourced recommendations',
    counts,
    exceptions: bundle.movesAudit?.unmapped ?? [],
    rows,
  };
}

export function movesheetCSV(sheet) {
  const columns = [
    'id',
    'name',
    'shadow',
    'gender',
    'role',
    'attackingType',
    'rank',
    'previousRank',
    'tier',
    'includedInApp',
    'fastMove',
    'chargedMove1',
    'chargedMove2',
    'limitedMoves',
    'verification',
    'comparison',
    'previousMoves',
    'source',
    'retrieved',
  ];
  const quote = (v) => '"' + String(v ?? '').replaceAll('"', '""') + '"';
  return (
    [
      columns,
      ...sheet.rows.map((r) => {
        const flat = {
          ...r,
          fastMove: r.moves[0]?.name,
          chargedMove1: r.moves[1]?.name,
          chargedMove2: r.moves[2]?.name,
          limitedMoves: r.moves
            .filter((m) => m.elite || m.legacy || m.limited)
            .map((m) => m.name)
            .join('; '),
          previousMoves: r.previousMoves
            .map((m) => (typeof m === 'string' ? m : m.name))
            .join('; '),
        };
        return columns.map((c) => flat[c]);
      }),
    ]
      .map((row) => row.map(quote).join(','))
      .join('\r\n') + '\r\n'
  );
}
