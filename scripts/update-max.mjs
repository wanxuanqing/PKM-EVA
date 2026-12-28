import { readFile, writeFile, rename } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';
import { hash } from './data-lib.mjs';
import { computeMaxBattleData } from './pve-engine.mjs';

const json = async (path) => JSON.parse(await readFile(path, 'utf8'));
const pointer = await json('src/data/current.json');
const catalog = await json(`public${pointer.file}`);
const rules = await json('data/manual-rules.json');
const rawPointer = await json('data/sources-current.json');
const compressed = await readFile(rawPointer.file);
if (hash(compressed) !== rawPointer.sha256) throw new Error('Source checksum mismatch');
const bundle = JSON.parse(gunzipSync(compressed));
const offline = process.argv.includes('--offline');
const retrieved = offline
  ? (bundle.maxBattleRankings?.retrieved ?? bundle.retrieved)
  : new Date().toISOString();

const pbMaxUrl = 'https://fight.pokebattler.com/max';
if (!offline) {
  const response = await fetch(pbMaxUrl, {
    headers: { 'User-Agent': 'PKM-EVA open data updater' },
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) throw new Error(`${response.status}: ${pbMaxUrl}`);
  const text = await response.text();
  bundle.pbMax = {
    url: pbMaxUrl,
    retrieved,
    sha256: hash(text),
    data: JSON.parse(text),
  };
  console.log(
    `Captured Pokebattler /max (${bundle.pbMax.data.dynamaxPokemon?.length ?? 0} dynamaxPokemon).`,
  );
} else if (!bundle.pbMax?.data) {
  throw new Error('Missing offline Pokebattler /max capture in bundle.');
}
if (!bundle.pveResources?.files) {
  throw new Error('Capture pveResources (npm run moves:update) before Max Battles.');
}

const gm = JSON.parse(bundle.pvpoke.files['src/data/gamemaster.json']);
const ddPkm = JSON.parse(bundle.pveResources.files['pogo_pkm.min.json']);
const ddFm = JSON.parse(bundle.pveResources.files['pogo_fm.json']);

const computed = computeMaxBattleData({
  pbMax: bundle.pbMax.data,
  ddPkm,
  ddFm,
  catalog,
  gm,
  rules,
  sourceUrl: pbMaxUrl,
  retrieved,
});

// Preserve or fetch distinct Gigantamax and Toxtricity official artwork from PokeAPI.
const prevArtwork = new Map(
  [
    ...(bundle.maxBattleRankings?.entries ?? []),
    ...(bundle.maxBattleRankings?.usefulEntries ?? []),
    ...(bundle.maxBattleRankings?.supportEntries ?? []),
  ]
    .filter((e) => e.artwork)
    .map((e) => [e.id, e.artwork]),
);

const allMaxEntries = new Map();
for (const e of [...computed.entries, ...computed.usefulEntries, ...computed.supportEntries]) {
  if (!allMaxEntries.has(e.id)) allMaxEntries.set(e.id, e);
}

for (const entry of allMaxEntries.values()) {
  let slug;
  if (entry.mode === 'Gigantamax') {
    slug =
      entry.dex === 849 ? 'toxtricity-amped-gmax' : entry.speciesId.replaceAll('_', '-') + '-gmax';
  } else if (entry.dex === 849) {
    slug = /Low Key/.test(entry.form) ? 'toxtricity-low-key' : 'toxtricity-amped';
  }
  if (!slug) continue;

  let art = prevArtwork.get(entry.id);
  if (!art) {
    if (offline) throw new Error('Offline artwork mapping missing: ' + entry.name);
    const source = `https://pokeapi.co/api/v2/pokemon/${slug}`;
    const response = await fetch(source, { signal: AbortSignal.timeout(30000) });
    if (response.status === 404) {
      art = { url: null, source };
    } else {
      if (!response.ok) throw new Error(`${response.status}: ${source}`);
      const data = await response.json();
      if (Number(data.species.url.split('/').filter(Boolean).at(-1)) !== entry.dex)
        throw new Error(`Artwork species mismatch: ${entry.name}`);
      const url = data.sprites.other?.['official-artwork']?.front_default ?? null;
      if (url) {
        if (!url.startsWith('https://raw.githubusercontent.com/PokeAPI/sprites/'))
          throw new Error('Unexpected artwork host');
        const check = await fetch(url, { method: 'HEAD' });
        if (!check.ok) throw new Error(`Missing artwork: ${url}`);
      }
      art = { url, source, kind: 'artwork' };
    }
  }
  for (const list of [computed.entries, computed.usefulEntries, computed.supportEntries]) {
    const match = list.find((e) => e.id === entry.id);
    if (match) match.artwork = art;
  }
}

bundle.maxBattleRankings = {
  retrieved,
  benchmark:
    'Deterministic Lv 40 Max Move damage benchmark (350 D-Max / 450 G-Max power) built from the live Pokebattler /max roster and pokemon-resources stats. Actual damage depends on boss, level and Max Move upgrades.',
  byType: computed.byType,
  entries: computed.entries,
  usefulEntries: computed.usefulEntries,
  supportEntries: computed.supportEntries,
  captures: computed.captures,
  excluded: computed.excluded,
};
bundle.maxSupportCaptures = computed.supportCaptures;
bundle.maxCapabilityCapture = {
  url: pbMaxUrl,
  retrieved,
  sha256: bundle.pbMax.sha256,
  forms: computed.capabilityForms,
};
bundle.retrieved = [bundle.retrieved, retrieved].sort().at(-1);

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
      topFiveForms: bundle.maxBattleRankings.entries.length,
      topFiveRoles: bundle.maxBattleRankings.entries.flatMap((e) => e.roles).length,
      usefulForms: bundle.maxBattleRankings.usefulEntries.length,
      usefulRoles: bundle.maxBattleRankings.usefulEntries.flatMap((e) => e.roles).length,
      supportForms: bundle.maxBattleRankings.supportEntries.length,
    },
    null,
    2,
  ),
);
