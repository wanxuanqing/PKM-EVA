import { readFile, writeFile, rename } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';
import { hash } from './data-lib.mjs';
import { computeRaidRankings } from './pve-engine.mjs';

const readJSON = async (p) => JSON.parse(await readFile(p, 'utf8'));
const pointer = await readJSON('src/data/current.json');
const catalog = await readJSON(`public${pointer.file}`);
const rules = await readJSON('data/manual-rules.json');
const rawPointer = await readJSON('data/sources-current.json');
const compressed = await readFile(rawPointer.file);
if (hash(compressed) !== rawPointer.sha256) throw new Error('Source checksum mismatch');
const bundle = JSON.parse(gunzipSync(compressed));
const previousRetrieved = bundle.retrieved;
const offline = process.argv.includes('--offline');
const retrieved = offline ? bundle.retrieved : new Date().toISOString();

async function get(url) {
  const r = await fetch(url, {
    headers: { 'User-Agent': 'PKM-EVA open data updater' },
    signal: AbortSignal.timeout(45000),
  });
  if (!r.ok) throw new Error(`${r.status}: ${url}`);
  return r.text();
}

if (!offline && !process.argv.includes('--raids-only')) {
  const head = JSON.parse(await get('https://api.github.com/repos/pvpoke/pvpoke/commits/master'));
  const files = {};
  for (const path of Object.keys(bundle.pvpoke.files)) {
    files[path] = await get(`https://raw.githubusercontent.com/pvpoke/pvpoke/${head.sha}/${path}`);
  }
  bundle.pvpoke = { commit: head.sha, date: head.commit.committer.date, retrieved, files };
  console.log(`Captured PvPoke commit ${head.sha.slice(0, 12)} (${head.commit.committer.date})`);
}
bundle.pvpoke.retrieved ??= previousRetrieved;
bundle.go.retrieved ??= previousRetrieved;

if (!offline) {
  const pveHead = JSON.parse(
    await get('https://api.github.com/repos/mgrann03/pokemon-resources/commits/main'),
  );
  const resourceFiles = ['pogo_pkm.min.json', 'pogo_fm.json', 'pogo_cm.json'];
  const contents = {};
  for (const file of resourceFiles) {
    contents[file] = await get(
      `https://raw.githubusercontent.com/mgrann03/pokemon-resources/${pveHead.sha}/${file}`,
    );
  }
  bundle.pveResources = {
    repo: 'mgrann03/pokemon-resources',
    commit: pveHead.sha,
    date: pveHead.commit.committer.date,
    retrieved,
    files: contents,
  };
  console.log(
    `Captured pokemon-resources commit ${pveHead.sha.slice(0, 12)} (${pveHead.commit.committer.date})`,
  );
} else if (!bundle.pveResources) {
  throw new Error('Missing offline pveResources capture in bundle.');
}

const gm = JSON.parse(bundle.pvpoke.files['src/data/gamemaster.json']);
const ddPkm = JSON.parse(bundle.pveResources.files['pogo_pkm.min.json']);
const ddFm = JSON.parse(bundle.pveResources.files['pogo_fm.json']);
const ddCm = JSON.parse(bundle.pveResources.files['pogo_cm.json']);

const supplementals = (rules.raidSupplementalForms ?? []).map(({ id, baseId }) => {
  const base = catalog.species.find((p) => p.id === baseId);
  if (!base || !id.endsWith('_shadow') || id.replace(/_shadow$/, '') !== baseId)
    throw new Error(`Invalid raid supplement ${id}`);
  return { ...base, id, name: `${base.name} (Shadow)`, shadow: true, baseId };
});

const roster = [
  ...catalog.species,
  ...gm.pokemon
    .filter(
      (p) =>
        (p.released || rules.sourceBackedEntries?.includes(p.speciesId)) &&
        !(p.tags ?? []).includes('duplicate') &&
        !catalog.species.some((existing) => existing.id === p.speciesId),
    )
    .map((p) => ({
      id: p.speciesId,
      name: p.speciesName,
      dex: p.dex,
      baseStats: p.baseStats,
      types: (p.types ?? []).filter((t) => t && t !== 'none').map((t) => t.toLowerCase()),
      shadow: (p.tags ?? []).includes('shadow') || p.speciesId.endsWith('_shadow'),
      temporary: (p.tags ?? []).includes('mega') || /_mega|_primal/.test(p.speciesId),
    })),
  ...(rules.battleFormVariants ?? [])
    .filter((f) => !catalog.species.some((p) => p.id === f.id))
    .map((f) => {
      const base = catalog.species.find((p) => p.id === f.baseId);
      if (!base) throw new Error(`Invalid battle form variant ${f.id}`);
      return { ...base, id: f.id, name: f.name };
    }),
  ...supplementals.filter((s) => !catalog.species.some((p) => p.id === s.id)),
];

const sourceBaseUrl = `https://github.com/mgrann03/pokemon-resources/blob/${bundle.pveResources.commit}/pogo_pkm.min.json`;
const result = computeRaidRankings({
  ddPkm,
  ddFm,
  ddCm,
  roster,
  gm,
  rules,
  sourceBaseUrl,
  retrieved,
  previousCatalog: pointer,
});

bundle.previousRaidPages ??= bundle.raidPages;
bundle.raidPages = result.raidPages;
bundle.raidTypeRankings = result.captures;
bundle.raidForms = result.raidForms;
bundle.raidFacts = result.raidFacts;
bundle.movesAudit = result.movesAudit;
bundle.retrieved = retrieved;
delete bundle.gohubRetrieved;

const output = gzipSync(JSON.stringify(bundle), { level: 9 });
const file = `data/raw/sources-${hash(output).slice(0, 12)}.json.gz`;
await writeFile(file, output);
await writeFile(
  'data/sources-current.json.tmp',
  JSON.stringify({ file, sha256: hash(output) }, null, 2) + '\n',
);
await rename('data/sources-current.json.tmp', 'data/sources-current.json');
console.log(
  JSON.stringify(
    {
      pvpoke: bundle.pvpoke.commit,
      pveResources: bundle.pveResources.commit,
      raidPages: bundle.raidPages.length,
      qualifyingRoles: bundle.movesAudit.qualifyingRoles,
      unmapped: bundle.movesAudit.unmapped,
    },
    null,
    2,
  ),
);
console.log(
  'Open PvE source capture complete. Run npm run data:update -- --offline to validate and publish the app snapshot.',
);
