import { load } from 'cheerio';

const ARCHIVE_RE = /^(?:catalog|moves)-(\d{4}-\d{2}-\d{2}-[a-f0-9]+)\.(?:json|csv)$/;
const AUDIT_RE = /^audit-(\d{4}-\d{2}-\d{2}-[a-f0-9]+)\.json$/;
const RAW_BUNDLE_RE = /^sources-[a-f0-9]+\.json\.gz$/;
const GOOD_GYM_TIERS = new Set(['SS', 'S', 'A']);

export function parseArchiveVersion(filename) {
  const match = ARCHIVE_RE.exec(filename);
  return match ? match[1] : null;
}

export function parseAuditVersion(filename) {
  const match = AUDIT_RE.exec(filename);
  return match ? match[1] : null;
}

export function isRawSourceBundle(filename) {
  return RAW_BUNDLE_RE.test(filename);
}

/**
 * Plan deterministic retention pruning for `data/archive/`, `data/raw/`, and orphaned `data/audit-*.json`.
 * Always preserves the active catalog audit, active raw bundle, any protected archive versions
 * (such as the previousCatalog referenced by the active raw bundle), and any
 * non-snapshot files (e.g., original source CSVs).
 */
export function planSnapshotPrune({
  archiveFiles,
  rawFiles,
  auditFiles = [],
  activeCatalogVersion = null,
  activeRawFile,
  protectedArchiveVersions = [],
  keepArchiveVersions = 2,
  keepRawBundles = 2,
}) {
  const archiveByVersion = new Map();
  for (const item of archiveFiles) {
    const version = parseArchiveVersion(item.name);
    if (!version) continue;
    const group = archiveByVersion.get(version) ?? { version, files: [], maxMtimeMs: 0 };
    group.files.push(item);
    if ((item.mtimeMs ?? 0) > group.maxMtimeMs) group.maxMtimeMs = item.mtimeMs ?? 0;
    archiveByVersion.set(version, group);
  }

  const protectedSet = new Set(protectedArchiveVersions.filter(Boolean));
  const sortedVersions = [...archiveByVersion.values()].sort((a, b) => {
    const dateA = a.version.slice(0, 10);
    const dateB = b.version.slice(0, 10);
    if (dateA !== dateB) return dateB.localeCompare(dateA);
    if (a.maxMtimeMs !== b.maxMtimeMs) return b.maxMtimeMs - a.maxMtimeMs;
    return b.version.localeCompare(a.version);
  });

  const keptVersions = new Set(protectedSet);
  for (const group of sortedVersions) {
    if (keptVersions.size >= Math.max(keepArchiveVersions, protectedSet.size)) break;
    keptVersions.add(group.version);
  }

  const keepArchive = [];
  const deleteArchive = [];
  for (const item of archiveFiles) {
    const version = parseArchiveVersion(item.name);
    if (!version || keptVersions.has(version)) keepArchive.push(item);
    else deleteArchive.push(item);
  }

  const activeName = activeRawFile ? activeRawFile.split(/[\\/]/).at(-1) : null;
  const rawBundles = rawFiles
    .filter((f) => isRawSourceBundle(f.name))
    .sort((a, b) => {
      if (a.name === activeName) return -1;
      if (b.name === activeName) return 1;
      if ((a.mtimeMs ?? 0) !== (b.mtimeMs ?? 0)) return (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0);
      return b.name.localeCompare(a.name);
    });

  const keptRawNames = new Set();
  if (activeName) keptRawNames.add(activeName);
  for (const bundle of rawBundles) {
    if (keptRawNames.size >= Math.max(keepRawBundles, activeName ? 1 : 0)) break;
    keptRawNames.add(bundle.name);
  }

  const keepRaw = [];
  const deleteRaw = [];
  for (const item of rawFiles) {
    if (!isRawSourceBundle(item.name) || keptRawNames.has(item.name)) keepRaw.push(item);
    else deleteRaw.push(item);
  }

  const keptAuditVersions = new Set(keptVersions);
  if (activeCatalogVersion) keptAuditVersions.add(activeCatalogVersion);
  const keepAudit = [];
  const deleteAudit = [];
  for (const item of auditFiles) {
    const version = parseAuditVersion(item.name);
    if (!version || keptAuditVersions.has(version)) keepAudit.push(item);
    else deleteAudit.push(item);
  }

  return {
    keptArchiveVersions: [...keptVersions].sort().reverse(),
    keepArchive,
    deleteArchive,
    keepRaw,
    deleteRaw,
    keepAudit,
    deleteAudit,
  };
}

function normalizeGymName(name) {
  return name
    .toLowerCase()
    .replace(/['’`.]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchRegularGymSpecies(row, species) {
  const regular = species.filter((p) => !p.shadow && !p.temporary);
  const urlMatch = row.url.match(/\/pokemon\/(\d+)(?:-([a-z0-9-]+))?$/i);
  const dex = urlMatch ? Number.parseInt(urlMatch[1], 10) : null;
  const formSlug = urlMatch?.[2]?.toLowerCase() ?? null;
  const norm = normalizeGymName(row.name);

  if (dex !== null) {
    const sameDex = regular.filter((p) => p.dex === dex);
    if (formSlug) {
      const slugNorm = formSlug.replace(/-/g, '_');
      const byForm = sameDex.find(
        (p) =>
          p.id.endsWith(`_${slugNorm}`) ||
          normalizeGymName(p.name) === norm ||
          normalizeGymName(p.name).includes(formSlug.replace(/-/g, ' ')),
      );
      if (byForm) return byForm;
    } else {
      const base = sameDex.find((p) => !p.id.includes('_') || normalizeGymName(p.name) === norm);
      if (base) return base;
    }
  }

  const regionalMatch = norm.match(/^(alolan|galarian|hisuian|paldean)\s+(.+)$/);
  if (regionalMatch) {
    const [, region, baseName] = regionalMatch;
    const hit = regular.find(
      (p) =>
        normalizeGymName(p.name) === `${baseName} (${region})` ||
        (normalizeGymName(p.name).startsWith(baseName) && p.id.endsWith(`_${region}`)),
    );
    if (hit) return hit;
  }

  return regular.find((p) => normalizeGymName(p.name) === norm) ?? null;
}

/**
 * Parse GO Hub's `best/gym-defenders` HTML table (handling both 6-cell tier-start rows
 * and 5-cell rowspan continuation rows) and match SS/S/A rows to exact regular species IDs.
 */
export function parseGymDefenseHtml(html, species) {
  const $ = load(html);
  const capturedRows = [];
  let currentTier = '';

  $('table tbody tr').each((_, tr) => {
    const cells = $(tr).find('td');
    if (cells.length < 5) return;
    let offset = 0;
    if (cells.length >= 6) {
      currentTier = $(cells[0]).text().trim().toUpperCase();
      offset = 1;
    }
    const rankText = $(cells[offset])
      .text()
      .replace(/[^0-9]/g, '');
    const rank = Number.parseInt(rankText, 10);
    const nameCell = $(cells[offset + 1]);
    const link = nameCell.find('a').first();
    const href = link.attr('href') ?? '';
    const name = (link.text() || nameCell.text()).replace(/\s+/g, ' ').trim();
    const score = Number.parseInt(
      $(cells[offset + 2])
        .text()
        .replace(/[^0-9]/g, ''),
      10,
    );
    const hp = Number.parseInt(
      $(cells[offset + 3])
        .text()
        .replace(/[^0-9]/g, ''),
      10,
    );
    const def = Number.parseInt(
      $(cells[offset + 4])
        .text()
        .replace(/[^0-9]/g, ''),
      10,
    );
    if (!Number.isFinite(rank) || !name || !currentTier) return;
    const url = href.startsWith('http')
      ? href
      : href.startsWith('/')
        ? `https://db.pokemongohub.net${href}`
        : '';
    capturedRows.push({
      rank,
      name,
      tier: currentTier,
      score: Number.isFinite(score) ? score : null,
      hp: Number.isFinite(hp) ? hp : null,
      def: Number.isFinite(def) ? def : null,
      url,
    });
  });

  const selected = [];
  const unmapped = [];
  for (const row of capturedRows) {
    if (!GOOD_GYM_TIERS.has(row.tier)) continue;
    const matched = matchRegularGymSpecies(row, species);
    if (matched) selected.push({ ...row, id: matched.id });
    else unmapped.push(row);
  }

  return { capturedRows, selected, unmapped };
}

function raidRoleMap(catalog) {
  const map = new Map();
  for (const p of catalog.species) {
    for (const r of p.raid ?? []) {
      if (r.tier !== 'strong') continue;
      for (const ms of r.moveSets ?? []) {
        const key = `${p.id}:${ms.type}`;
        map.set(key, {
          key,
          id: p.id,
          name: p.name,
          type: ms.type,
          tier: ms.tier,
          rank: ms.rank,
          fast: ms.fast?.name ?? '',
          fastLimited: Boolean(ms.fast?.limited),
          charged: ms.charged?.name ?? '',
          chargedLimited: Boolean(ms.charged?.limited),
        });
      }
    }
  }
  return map;
}

function maxSupportSet(catalog) {
  const map = new Map();
  for (const roleKey of ['defenders', 'healers']) {
    const entries = catalog.maxBattles?.support?.[roleKey]?.entries ?? [];
    for (const e of entries) {
      map.set(`${roleKey}:${e.id}`, { role: roleKey, id: e.id, name: e.name, tier: e.tier });
    }
  }
  return map;
}

/**
 * Produce a structured before/after diff comparing two normalized PKM-EVA catalogs.
 */
export function compareCatalogs(before, after, meta = {}) {
  const beforeById = new Map(before.species.map((p) => [p.id, p]));
  const afterById = new Map(after.species.map((p) => [p.id, p]));

  const added = after.species
    .filter((p) => !beforeById.has(p.id))
    .map((p) => ({
      id: p.id,
      name: p.name,
      dex: p.dex,
      stats: p.baseStats,
      types: p.types,
      rankings: p.rankings,
      notes: p.notes,
      evolutions: p.evolutions,
      raid: p.raid,
    }));
  const removed = before.species
    .filter((p) => !afterById.has(p.id))
    .map((p) => ({ id: p.id, name: p.name }));

  const pvp = {};
  for (const league of ['GL', 'UL', 'ML']) {
    const bTop = new Map(
      before.species
        .filter((p) => p.rankings?.[league] && p.rankings[league].rank <= 100)
        .map((p) => [p.id, p]),
    );
    const aTop = new Map(
      after.species
        .filter((p) => p.rankings?.[league] && p.rankings[league].rank <= 100)
        .map((p) => [p.id, p]),
    );
    const entered = [...aTop.values()]
      .filter((p) => !bTop.has(p.id))
      .map((p) => ({ id: p.id, name: p.name, rank: p.rankings[league].rank }))
      .sort((x, y) => x.rank - y.rank);
    const left = [...bTop.values()]
      .filter((p) => !aTop.has(p.id))
      .map((p) => ({ id: p.id, name: p.name, previousRank: p.rankings[league].rank }))
      .sort((x, y) => x.previousRank - y.previousRank);
    const rankChangesInCurrentTop100 = [];
    const moveChangesInCurrentTop100 = [];
    for (const [id, p] of aTop) {
      const prev = bTop.get(id);
      if (!prev) continue;
      const bRank = prev.rankings[league].rank;
      const aRank = p.rankings[league].rank;
      if (bRank !== aRank) {
        rankChangesInCurrentTop100.push({ id, name: p.name, before: bRank, after: aRank });
      }
      const bMoves = (prev.rankings[league].moves ?? []).join(' / ');
      const aMoves = (p.rankings[league].moves ?? []).join(' / ');
      if (bMoves !== aMoves) {
        moveChangesInCurrentTop100.push({ id, name: p.name, before: bMoves, after: aMoves });
      }
    }
    pvp[league] = {
      before: bTop.size,
      after: aTop.size,
      entered,
      left,
      rankChangesInCurrentTop100,
      moveChangesInCurrentTop100,
    };
  }

  const bRaids = raidRoleMap(before);
  const aRaids = raidRoleMap(after);
  const raidEntered = [...aRaids.values()]
    .filter((r) => !bRaids.has(r.key))
    .sort((x, y) => x.key.localeCompare(y.key));
  const raidLeft = [...bRaids.values()]
    .filter((r) => !aRaids.has(r.key))
    .sort((x, y) => x.key.localeCompare(y.key));
  const raidMoveChanges = [];
  for (const [key, cur] of aRaids) {
    const prev = bRaids.get(key);
    if (!prev) continue;
    if (prev.fast !== cur.fast || prev.charged !== cur.charged) {
      raidMoveChanges.push({
        key,
        id: cur.id,
        name: cur.name,
        type: cur.type,
        beforeMoves: `${prev.fast} + ${prev.charged}`,
        afterMoves: `${cur.fast} + ${cur.charged}`,
        beforeRank: prev.rank,
        afterRank: cur.rank,
        tier: cur.tier,
      });
    }
  }

  const bSupport = maxSupportSet(before);
  const aSupport = maxSupportSet(after);
  const supportEntered = [...aSupport.values()].filter((s) => !bSupport.has(`${s.role}:${s.id}`));
  const supportLeft = [...bSupport.values()].filter((s) => !aSupport.has(`${s.role}:${s.id}`));

  const bGym = before.gymDefense?.tiers ?? {};
  const aGym = after.gymDefense?.tiers ?? {};
  const gymEntered = Object.entries(aGym)
    .filter(([id]) => !(id in bGym))
    .map(([id, tier]) => ({ id, tier }));
  const gymLeft = Object.entries(bGym)
    .filter(([id]) => !(id in aGym))
    .map(([id, tier]) => ({ id, tier }));
  const gymTierChanges = Object.entries(aGym)
    .filter(([id, tier]) => id in bGym && bGym[id] !== tier)
    .map(([id, tier]) => ({ id, before: bGym[id], after: tier }));

  return {
    dateLocal: meta.dateLocal ?? new Date().toISOString().slice(0, 10),
    timezone: meta.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    before: before.version,
    after: after.version,
    counts: {
      before: before.species.length,
      after: after.species.length,
      dexBefore: before.counts?.dexSpecies ?? new Set(before.species.map((p) => p.dex)).size,
      dexAfter: after.counts?.dexSpecies ?? new Set(after.species.map((p) => p.dex)).size,
      originalCsv: after.counts?.csvForms ?? 1608,
    },
    added,
    removed,
    pvp,
    raids: {
      before: { forms: new Set([...bRaids.values()].map((r) => r.id)).size, roles: bRaids.size },
      after: { forms: new Set([...aRaids.values()].map((r) => r.id)).size, roles: aRaids.size },
      entered: raidEntered,
      left: raidLeft,
      moveChanges: raidMoveChanges,
    },
    maxSupport: {
      before: bSupport.size,
      after: aSupport.size,
      entered: supportEntered,
      left: supportLeft,
    },
    gymDefense: {
      before: Object.keys(bGym).length,
      after: Object.keys(aGym).length,
      entered: gymEntered,
      left: gymLeft,
      tierChanges: gymTierChanges,
    },
  };
}
