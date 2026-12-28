import { readFile, writeFile, mkdir, rename, readdir } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { basename, dirname, resolve } from 'node:path';
import { buildMovesheet, movesheetCSV } from './movesheet.mjs';
import {
  hash,
  parseCatalog,
  extractRaidFacts,
  normalizeData,
  validateCatalog,
} from './data-lib.mjs';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
const offline = process.argv.includes('--offline');
const bootstrap = process.argv.includes('--bootstrap');
const paths = [
  'src/data/gamemaster.json',
  'src/data/rankings/all/overall/rankings-1500.json',
  'src/data/rankings/all/overall/rankings-2500.json',
  'src/data/rankings/all/overall/rankings-10000.json',
  'src/js/pokemon/Pokemon.js',
  'LICENSE',
];
async function get(url) {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'PKM-EVA-data-updater' },
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok) throw new Error(`Source fetch failed (${response.status}): ${url}`);
  return response.text();
}
async function fetchRepo(repo, files) {
  const info = JSON.parse(await get(`https://api.github.com/repos/${repo}`));
  const commit = JSON.parse(
    await get(`https://api.github.com/repos/${repo}/commits/${info.default_branch}`),
  );
  const contents = await Promise.all(
    files.map(async (path) => [
      path,
      await get(`https://raw.githubusercontent.com/${repo}/${commit.sha}/${path}`),
    ]),
  );
  return {
    commit: commit.sha,
    date: commit.commit.committer.date,
    files: Object.fromEntries(contents),
  };
}
await mkdir('data/raw', { recursive: true });
await mkdir('public/data', { recursive: true });
await mkdir('src/data', { recursive: true });
await mkdir('docs', { recursive: true });
let bundle;
if (offline) {
  const pointer = JSON.parse(await readFile('data/sources-current.json', 'utf8'));
  const compressed = await readFile(pointer.file);
  if (hash(compressed) !== pointer.sha256) throw new Error('Raw snapshot checksum mismatch.');
  bundle = JSON.parse(gunzipSync(compressed).toString('utf8'));
} else if (bootstrap) {
  const pc = JSON.parse(await readFile('.work/sources/pvpoke-commit.json', 'utf8'));
  const gc = JSON.parse(await readFile('.work/sources/game_masters-commit.json', 'utf8'));
  const files = Object.fromEntries(
    await Promise.all(
      paths.map(async (p) => [
        p,
        await readFile(`.work/sources/pvpoke-${p.replaceAll('/', '_')}`, 'utf8'),
      ]),
    ),
  );
  bundle = {
    retrieved: new Date().toISOString(),
    pvpoke: { commit: pc.sha, date: pc.commit.committer.date, files },
    go: {
      commit: gc.sha,
      date: gc.commit.committer.date,
      files: {
        'latest/latest.json': await readFile(
          '.work/sources/game_masters-latest_latest.json',
          'utf8',
        ),
      },
    },
    raidFacts: extractRaidFacts(await readFile('.work/sources/raid.html', 'utf8')),
  };
} else {
  // Reuse full type-list discovery so a routine refresh cannot regress to
  // the old top-ten summary or silently drop verified raid moves.
  const capture = spawnSync(process.execPath, ['scripts/update-moves.mjs'], { stdio: 'inherit' });
  if (capture.status !== 0) throw new Error('Complete moves/source capture failed.');
  const pointer = JSON.parse(await readFile('data/sources-current.json', 'utf8'));
  const compressed = await readFile(pointer.file);
  if (hash(compressed) !== pointer.sha256) throw new Error('Raw snapshot checksum mismatch.');
  bundle = JSON.parse(gunzipSync(compressed).toString('utf8'));
  bundle.go = {
    ...(await fetchRepo('PokeMiners/game_masters', ['latest/latest.json'])),
    retrieved: new Date().toISOString(),
  };
}
const csvFile = 'Pokemon_GO_full_alphabetical_catalog_2026-09-27.csv';
const csv = await readFile(csvFile);
const rules = JSON.parse(await readFile('data/manual-rules.json', 'utf8'));
const rows = parseCatalog(csv);
const gm = JSON.parse(bundle.pvpoke.files['src/data/gamemaster.json']);
const go = JSON.parse(bundle.go.files['latest/latest.json']);
const match = bundle.pvpoke.files['src/js/pokemon/Pokemon.js'].match(/var cpms = (\[[^;]+\]);/);
if (!match) throw new Error('CP multiplier source schema changed; review required.');
const cpm = JSON.parse(match[1]).slice(0, 101);
const rankings = Object.fromEntries(
  [
    ['GL', 1500],
    ['UL', 2500],
    ['ML', 10000],
  ].map(([league, cap]) => [
    league,
    JSON.parse(bundle.pvpoke.files[`src/data/rankings/all/overall/rankings-${cap}.json`]),
  ]),
);
const sources = [
  {
    id: 'input-csv',
    name: 'Original user catalog',
    url: csvFile,
    retrieved: bundle.retrieved,
    date: '2026-09-27',
    files: [{ path: csvFile, sha256: hash(csv) }],
  },
  {
    id: 'pvpoke',
    name: 'PvPoke · open overall GL / UL / ML',
    url: `https://github.com/pvpoke/pvpoke/tree/${bundle.pvpoke.commit}`,
    commit: bundle.pvpoke.commit,
    date: bundle.pvpoke.date,
    retrieved: bundle.pvpoke.retrieved ?? bundle.retrieved,
    license: 'MIT',
    files: paths.map((path) => ({ path, sha256: hash(bundle.pvpoke.files[path]) })),
  },
  {
    id: 'go-gamemaster',
    name: 'GO game-master templates · PokeMiners',
    url: `https://github.com/PokeMiners/game_masters/tree/${bundle.go.commit}`,
    commit: bundle.go.commit,
    date: bundle.go.date,
    retrieved: bundle.go.retrieved ?? bundle.retrieved,
    license: 'Game data; upstream does not supply a code license for these game facts.',
    files: [{ path: 'latest/latest.json', sha256: hash(bundle.go.files['latest/latest.json']) }],
  },
  {
    id: 'pve-raids',
    name: bundle.pveResources
      ? 'Open PvE ER model · top 10 attackers per type (pokemon-resources)'
      : 'GO Hub · top 10 attackers per type',
    url: bundle.pveResources
      ? `https://github.com/${bundle.pveResources.repo}/tree/${bundle.pveResources.commit}`
      : 'https://db.pokemongohub.net/best/attackers-per-type',
    ...(bundle.pveResources
      ? { commit: bundle.pveResources.commit, date: bundle.pveResources.date }
      : {}),
    retrieved: bundle.pveResources?.retrieved ?? bundle.gohubRetrieved ?? bundle.retrieved,
    files: [
      { path: 'normalized raid listing facts', sha256: hash(JSON.stringify(bundle.raidFacts)) },
    ],
  },
  {
    id: 'manual-rules',
    name: 'Reviewed exceptions and conservative evolution rules',
    url: 'data/manual-rules.json',
    retrieved: bundle.retrieved,
    date: rules.version,
  },
];
if (bundle.raidPages?.length)
  sources.push({
    id: 'pve-moves',
    name: bundle.pveResources
      ? 'Open PvE ER model · full per-type raid rankings and moves'
      : 'GO Hub · full per-type raid rankings and moves',
    url: bundle.pveResources
      ? `https://github.com/${bundle.pveResources.repo}/blob/${bundle.pveResources.commit}/pogo_pkm.min.json`
      : 'https://db.pokemongohub.net/',
    retrieved: bundle.pveResources?.retrieved ?? bundle.gohubRetrieved ?? bundle.retrieved,
    files: (bundle.raidTypeRankings ?? bundle.raidPages).map((p) => ({
      path: p.url,
      sha256: p.sha256,
    })),
  });
if (bundle.maxBattleRankings)
  sources.push({
    id: 'max-attackers',
    name: bundle.pbMax
      ? 'Pokebattler /max + Lv 40 Max formula · attackers, top five per type'
      : 'GO Hub · Max Battle attackers, top five per type',
    url: bundle.pbMax?.url ?? 'https://db.pokemongohub.net/best/dynamax-attackers-per-type',
    retrieved: bundle.maxBattleRankings.retrieved,
    files: bundle.maxBattleRankings.captures.map((c) => ({ path: c.url, sha256: c.sha256 })),
  });
for (const capture of bundle.maxSupportCaptures ?? [])
  sources.push({
    id: 'max-' + capture.role.toLowerCase(),
    name: bundle.pbMax
      ? 'Pokebattler /max + deterministic Max ' + capture.role.toLowerCase() + ' tiers'
      : 'GO Hub · Max ' + capture.role.toLowerCase() + ' tiers',
    url: capture.url,
    retrieved: capture.retrieved,
    date: capture.updated,
    files: [{ path: capture.url, sha256: capture.sha256 }],
  });
if (bundle.maxCapabilityCapture)
  sources.push({
    id: 'max-capability',
    name: bundle.pbMax ? 'Pokebattler /max live Max forms' : 'GO Hub explicit Max forms',
    url: bundle.maxCapabilityCapture.url,
    retrieved: bundle.maxCapabilityCapture.retrieved,
    files: [{ path: bundle.maxCapabilityCapture.url, sha256: bundle.maxCapabilityCapture.sha256 }],
  });
const gymFiles = (await readdir('data'))
  .filter((f) => /^gym-defense-\d{4}-\d{2}-\d{2}\.json$/.test(f))
  .sort();
if (!gymFiles.length) throw new Error('Missing gym-defense snapshot in data/.');
const gymFile = gymFiles.at(-1);
const gymRaw = await readFile(`data/${gymFile}`, 'utf8');
const gymDoc = JSON.parse(gymRaw);
const gymDefense = {
  source: gymDoc.source,
  reviewed: gymFile.slice('gym-defense-'.length, -'.json'.length),
  tiers: Object.fromEntries(gymDoc.selected.map((r) => [r.id, r.tier])),
};
const artworkRaw = await readFile('data/artwork-forms.json', 'utf8');
const artwork = JSON.parse(artworkRaw);
const normalizerHash = hash(
  Buffer.concat([
    await readFile('scripts/data-lib.mjs'),
    await readFile('scripts/movesheet.mjs'),
    await readFile('scripts/pve-engine.mjs'),
    await readFile('scripts/update-data.mjs'),
  ]),
);
const version = `${bundle.retrieved.slice(0, 10)}-${hash(JSON.stringify({ bundle, rules, csv: hash(csv), gymDefense: hash(gymRaw), artwork: hash(artworkRaw), normalizerHash, schema: 1 })).slice(0, 12)}`;
let previous;
if (bundle.movesAudit?.previousCatalog) {
  let oldBytes;
  try {
    oldBytes = await readFile(`public${bundle.movesAudit.previousCatalog.file}`);
  } catch {
    oldBytes = await readFile(`data/archive/${basename(bundle.movesAudit.previousCatalog.file)}`);
  }
  if (hash(oldBytes) !== bundle.movesAudit.previousCatalog.sha256)
    throw new Error('Previous catalog checksum mismatch');
  previous = JSON.parse(oldBytes);
}
const data = normalizeData({
  gm,
  go,
  rankings,
  rows,
  cpm,
  rules,
  raidFacts: bundle.raidFacts,
  raidPages: bundle.raidPages,
  raidForms: bundle.raidForms,
  retainedSpecies: previous?.species,
  retrieved: bundle.retrieved,
  sources,
  version,
});
if (bundle.maxBattleRankings) {
  const { captures, ...maxBattles } = bundle.maxBattleRankings;
  data.maxBattles = maxBattles;
}
data.gymDefense = gymDefense;
data.artwork = artwork;
const movesheet = buildMovesheet(data, bundle, previous);
const sheetFile = `/data/moves-${version}`;
data.movesheet = { json: `${sheetFile}.json`, csv: `${sheetFile}.csv`, ...movesheet.counts };
validateCatalog(data, rows.length);
// Validate everything before publishing a new pointer or movesheet. Existing valid snapshots are immutable.
await writeFile(`public${sheetFile}.json`, JSON.stringify(movesheet, null, 2) + '\n');
await writeFile(`public${sheetFile}.csv`, movesheetCSV(movesheet));
const catalogFile = `public/data/catalog-${version}.json`;
const json = JSON.stringify(data);
await writeFile(`${catalogFile}.tmp`, json);
await rename(`${catalogFile}.tmp`, catalogFile);
if (!offline) {
  const compressed = gzipSync(JSON.stringify(bundle), { level: 9 });
  const rawFile = `data/raw/sources-${hash(compressed).slice(0, 12)}.json.gz`;
  await writeFile(rawFile, compressed);
  await writeFile(
    'data/sources-current.json.tmp',
    JSON.stringify({ file: rawFile, sha256: hash(compressed) }, null, 2) + '\n',
  );
  await rename('data/sources-current.json.tmp', 'data/sources-current.json');
}
await writeFile('public/PVPOKE-LICENSE.txt', bundle.pvpoke.files.LICENSE);
await writeFile(`data/audit-${version}.json`, JSON.stringify(data.audit, null, 2) + '\n');
await writeFile(
  'src/data/current.json.tmp',
  JSON.stringify({ version, file: `/data/catalog-${version}.json`, sha256: hash(json) }, null, 2) +
    '\n',
);
await rename('src/data/current.json.tmp', 'src/data/current.json');
await mkdir('data/archive', { recursive: true });
for (const file of await readdir('public/data')) {
  if (file.includes(version)) continue;
  await rename(`public/data/${file}`, `data/archive/${file}`);
}
console.log(JSON.stringify({ version, ...data.counts, audit: data.audit }, null, 2));
