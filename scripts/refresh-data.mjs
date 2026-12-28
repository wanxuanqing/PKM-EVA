import { readFile, rename, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { hash } from './data-lib.mjs';
import { pruneSnapshots } from './prune-snapshots.mjs';
import { compareCatalogs, parseGymDefenseHtml } from './refresh-lib.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);

const offline = process.argv.includes('--offline');
const pvpokeOnly = process.argv.includes('--pvpoke-only');
const resume = process.argv.includes('--resume');
const skipGym = process.argv.includes('--skip-gym');
const noPrune = process.argv.includes('--no-prune');
const dateArg = process.argv.find((a) => a.startsWith('--date='))?.slice('--date='.length);
const dateStamp =
  dateArg && /^\d{4}-\d{2}-\d{2}$/.test(dateArg) ? dateArg : new Date().toISOString().slice(0, 10);

function runStep(script, args = []) {
  console.log(`\n=== Running node ${script} ${args.join(' ')} ===`);
  const result = spawnSync(process.execPath, [script, ...args], { stdio: 'inherit' });
  if (result.status !== 0) {
    throw new Error(`Step failed (${result.status}): node ${script} ${args.join(' ')}`);
  }
}

async function fetchText(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'PKM-EVA-data-refresh' },
    signal: AbortSignal.timeout(45_000),
  });
  if (!res.ok) throw new Error(`Fetch failed (${res.status}): ${url}`);
  return res.text();
}

async function refreshPvPokeInBundle(previousCatalogPointer) {
  const ptr = JSON.parse(await readFile('data/sources-current.json', 'utf8'));
  const compressed = await readFile(ptr.file);
  if (hash(compressed) !== ptr.sha256) throw new Error('Source checksum mismatch.');
  const bundle = JSON.parse(gunzipSync(compressed).toString('utf8'));

  const head = JSON.parse(
    await fetchText('https://api.github.com/repos/pvpoke/pvpoke/commits/master'),
  );
  if (bundle.pvpoke?.commit === head.sha) {
    console.log(`PvPoke unchanged at ${head.sha.slice(0, 12)}.`);
    return;
  }

  console.log(
    `Updating PvPoke: ${bundle.pvpoke?.commit?.slice(0, 12)} -> ${head.sha.slice(0, 12)}`,
  );
  const retrieved = new Date().toISOString();
  const files = {};
  for (const path of Object.keys(bundle.pvpoke.files)) {
    files[path] = await fetchText(
      `https://raw.githubusercontent.com/pvpoke/pvpoke/${head.sha}/${path}`,
    );
  }
  bundle.gohubRetrieved ??= bundle.retrieved;
  bundle.pvpoke = {
    commit: head.sha,
    date: head.commit.committer.date,
    retrieved,
    files,
  };
  bundle.retrieved = retrieved;
  if (bundle.movesAudit) {
    bundle.movesAudit = {
      ...bundle.movesAudit,
      previousCatalog: previousCatalogPointer,
    };
  }
  const nextCompressed = gzipSync(JSON.stringify(bundle), { level: 9 });
  const nextHash = hash(nextCompressed);
  const nextFile = `data/raw/sources-${nextHash.slice(0, 12)}.json.gz`;
  await writeFile(nextFile, nextCompressed);
  await writeFile(
    'data/sources-current.json.tmp',
    JSON.stringify({ file: nextFile, sha256: nextHash }, null, 2) + '\n',
  );
  await rename('data/sources-current.json.tmp', 'data/sources-current.json');
}

async function refreshPokeMinersInBundle() {
  const ptr = JSON.parse(await readFile('data/sources-current.json', 'utf8'));
  const compressed = await readFile(ptr.file);
  if (hash(compressed) !== ptr.sha256) throw new Error('Source checksum mismatch.');
  const bundle = JSON.parse(gunzipSync(compressed).toString('utf8'));

  const repoInfo = JSON.parse(
    await fetchText('https://api.github.com/repos/PokeMiners/game_masters'),
  );
  const head = JSON.parse(
    await fetchText(
      `https://api.github.com/repos/PokeMiners/game_masters/commits/${repoInfo.default_branch}`,
    ),
  );
  if (bundle.go?.commit === head.sha) {
    console.log(`PokeMiners game_masters unchanged at ${head.sha.slice(0, 12)}.`);
    return;
  }

  console.log(
    `Updating PokeMiners game_masters: ${bundle.go?.commit?.slice(0, 12)} -> ${head.sha.slice(0, 12)}`,
  );
  const latestJson = await fetchText(
    `https://raw.githubusercontent.com/PokeMiners/game_masters/${head.sha}/latest/latest.json`,
  );
  bundle.go = {
    commit: head.sha,
    date: head.commit.committer.date,
    retrieved: new Date().toISOString(),
    files: { 'latest/latest.json': latestJson },
  };
  const nextCompressed = gzipSync(JSON.stringify(bundle), { level: 9 });
  const nextHash = hash(nextCompressed);
  const nextFile = `data/raw/sources-${nextHash.slice(0, 12)}.json.gz`;
  await writeFile(nextFile, nextCompressed);
  await writeFile(
    'data/sources-current.json.tmp',
    JSON.stringify({ file: nextFile, sha256: nextHash }, null, 2) + '\n',
  );
  await rename('data/sources-current.json.tmp', 'data/sources-current.json');
}

async function refreshGymDefense(catalog) {
  const source = 'https://db.pokemongohub.net/best/gym-defenders';
  console.log(`\n=== Capturing GO Hub Gym Defense (${source}) ===`);
  const html = await fetchText(source);
  const { capturedRows, selected, unmapped } = parseGymDefenseHtml(html, catalog.species);
  if (capturedRows.length < 20) {
    throw new Error(
      `Unexpectedly few gym-defense rows (${capturedRows.length}); review HTML layout.`,
    );
  }
  if (unmapped.length) {
    throw new Error(
      `Unmapped SS/S/A gym defenders: ${unmapped.map((r) => `${r.name} (${r.tier})`).join(', ')}`,
    );
  }
  const previous = catalog.gymDefense?.tiers ?? {};
  const payload = {
    source,
    retrieved: new Date().toISOString(),
    sha256: hash(html),
    policy:
      'Exact regular forms rated SS, S or A by GO Hub species bulk; original lower-tier catalog records remain.',
    capturedRows,
    selected,
    previous,
  };
  const outFile = `data/gym-defense-${dateStamp}.json`;
  await writeFile(outFile, JSON.stringify(payload, null, 2) + '\n');
  console.log(`Saved ${outFile} (${capturedRows.length} rows, ${selected.length} SS/S/A forms).`);
}

const beforePointer = JSON.parse(await readFile('src/data/current.json', 'utf8'));
const beforeCatalog = JSON.parse(await readFile(`public${beforePointer.file}`, 'utf8'));

if (!offline) {
  if (pvpokeOnly) {
    await refreshPvPokeInBundle(beforePointer);
    await refreshPokeMinersInBundle();
  } else {
    runStep('scripts/update-moves.mjs', resume ? ['--resume'] : []);
    await refreshPokeMinersInBundle();
    runStep('scripts/update-max.mjs');
    runStep('scripts/update-max-support.mjs');
    if (!skipGym) {
      await refreshGymDefense(beforeCatalog);
    }
  }
}

runStep('scripts/update-data.mjs', ['--offline']);

if (!noPrune) {
  console.log('\n=== Pruning older snapshots and intermediate raw bundles ===');
  const pruneSummary = await pruneSnapshots();
  console.log(JSON.stringify(pruneSummary, null, 2));
}

const afterPointer = JSON.parse(await readFile('src/data/current.json', 'utf8'));
const afterCatalog = JSON.parse(await readFile(`public${afterPointer.file}`, 'utf8'));

if (beforeCatalog.version !== afterCatalog.version) {
  const diff = compareCatalogs(beforeCatalog, afterCatalog, { dateLocal: dateStamp });
  const diffFile = `data/update-${dateStamp}.json`;
  await writeFile(diffFile, JSON.stringify(diff, null, 2) + '\n');
  console.log(`\nWrote diff report to ${diffFile}.`);
} else {
  console.log(`\nCatalog version unchanged (${afterCatalog.version}); skipped diff file.`);
}

runStep('scripts/validate-data.mjs');
runStep('scripts/audit-gender.mjs');
console.log('\nDatabase refresh pipeline completed cleanly.');
