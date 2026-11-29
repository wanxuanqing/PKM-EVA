import { readdir, readFile, stat, unlink } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { parseArchiveVersion, parseAuditVersion, planSnapshotPrune } from './refresh-lib.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

async function statDir(dir, filterFn = () => true) {
  let names;
  try {
    names = (await readdir(dir)).filter(filterFn);
  } catch {
    return [];
  }
  return Promise.all(
    names.map(async (name) => {
      const fullPath = resolve(dir, name);
      const info = await stat(fullPath);
      return { name, fullPath, size: info.size, mtimeMs: info.mtimeMs };
    }),
  );
}

export async function pruneSnapshots({
  dryRun = false,
  keepArchiveVersions = 2,
  keepRawBundles = 2,
} = {}) {
  const currentPtr = JSON.parse(await readFile(resolve(root, 'src/data/current.json'), 'utf8'));
  const sourcePtr = JSON.parse(await readFile(resolve(root, 'data/sources-current.json'), 'utf8'));
  const protectedArchiveVersions = [];

  try {
    const compressed = await readFile(resolve(root, sourcePtr.file));
    const bundle = JSON.parse(gunzipSync(compressed).toString('utf8'));
    const prevFile = bundle.movesAudit?.previousCatalog?.file;
    if (prevFile) {
      const prevVersion = parseArchiveVersion(basename(prevFile));
      if (prevVersion) protectedArchiveVersions.push(prevVersion);
    }
  } catch {
    // If raw bundle cannot be read, keep default latest archive versions untouched.
  }

  const archiveFiles = await statDir(resolve(root, 'data/archive'));
  const rawFiles = await statDir(resolve(root, 'data/raw'));
  const auditFiles = await statDir(
    resolve(root, 'data'),
    (name) => parseAuditVersion(name) !== null,
  );
  const plan = planSnapshotPrune({
    archiveFiles,
    rawFiles,
    auditFiles,
    activeCatalogVersion: currentPtr.version,
    activeRawFile: sourcePtr.file,
    protectedArchiveVersions,
    keepArchiveVersions,
    keepRawBundles,
  });

  const toDelete = [...plan.deleteArchive, ...plan.deleteRaw, ...plan.deleteAudit];
  if (!dryRun) {
    for (const file of toDelete) {
      await unlink(file.fullPath);
    }
  }

  const freedBytes = toDelete.reduce((sum, f) => sum + f.size, 0);
  return {
    dryRun,
    keptArchiveVersions: plan.keptArchiveVersions,
    keptRawFiles: plan.keepRaw.map((f) => f.name),
    deletedArchiveCount: plan.deleteArchive.length,
    deletedRawCount: plan.deleteRaw.length,
    deletedAuditCount: plan.deleteAudit.length,
    freedMB: Number((freedBytes / (1024 * 1024)).toFixed(2)),
  };
}

function parseIntFlag(prefix, fallback) {
  const arg = process.argv.find((a) => a.startsWith(prefix));
  if (!arg) return fallback;
  const n = Number.parseInt(arg.slice(prefix.length), 10);
  return Number.isFinite(n) && n >= 1 ? n : fallback;
}

const isMain =
  Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const dryRun = process.argv.includes('--dry-run');
  const keepArchiveVersions = parseIntFlag('--keep-archive=', 2);
  const keepRawBundles = parseIntFlag('--keep-raw=', 2);
  const result = await pruneSnapshots({ dryRun, keepArchiveVersions, keepRawBundles });
  console.log(JSON.stringify(result, null, 2));
}
