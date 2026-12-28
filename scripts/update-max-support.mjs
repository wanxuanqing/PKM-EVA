import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { hash } from './data-lib.mjs';

// Max Battle Defenders and Healers are computed deterministically alongside Max Attackers in scripts/update-max.mjs
// from Pokebattler /max + pokemon-resources (no Cloudflare-gated HTML scrapes).
const rawPointer = JSON.parse(await readFile('data/sources-current.json', 'utf8'));
const compressed = await readFile(rawPointer.file);
if (hash(compressed) !== rawPointer.sha256) throw new Error('Source checksum mismatch');
const bundle = JSON.parse(gunzipSync(compressed));
if (!bundle.maxBattleRankings?.supportEntries?.length || !bundle.maxSupportCaptures?.length) {
  throw new Error('Max support tiers missing; run node scripts/update-max.mjs first.');
}
console.log(
  JSON.stringify(
    {
      forms: bundle.maxBattleRankings.supportEntries.length,
      roles: bundle.maxSupportCaptures.map((c) => ({
        role: c.role,
        species: c.rows.filter((r) => ['SS', 'S+', 'S', 'A+', 'A'].includes(r.tier)).length,
        forms: bundle.maxBattleRankings.supportEntries.filter((e) =>
          e.support.some((r) => r.role === c.role),
        ).length,
        retrieved: c.retrieved,
      })),
    },
    null,
    2,
  ),
);
