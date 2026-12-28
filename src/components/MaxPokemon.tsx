import { useMemo, useState } from 'react';
import type { Catalog } from '../types';
import { maxPokemon, type MaxRoleFilter } from '../lib/maxPokemon';
import { MaxRoleDetails } from './MaxRoleDetails';
import { evolutionLines } from '../lib/topPokemon';
import { PokemonPicture } from './PokemonPicture';
import { Icon } from './Icon';
export function MaxPokemon({ data }: { data: Catalog }) {
  const [type, setType] = useState('All');
  const [role, setRole] = useState<MaxRoleFilter>('Attacker');
  const [query, setQuery] = useState('');
  const entries = useMemo(() => maxPokemon(data, type, role), [data, type, role]);
  const byId = useMemo(() => new Map(data.species.map((p) => [p.id, p])), [data]);
  const lines = useMemo(
    () => new Map(entries.map((e) => [e.id, evolutionLines(data, e.speciesId)])),
    [data, entries],
  );
  const visibleEntries = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    const dexQ = q.replace(/^#/, '');
    return entries.filter((entry) => {
      if (
        entry.name.toLowerCase().includes(q) ||
        entry.speciesId.toLowerCase().includes(q) ||
        String(entry.dex) === dexQ
      ) {
        return true;
      }
      return (lines.get(entry.id) ?? []).some((line) =>
        line.species.some((s) => s.name.toLowerCase().includes(q)),
      );
    });
  }, [entries, lines, query]);
  const max = data.maxBattles;
  if (!max) return <p role="status">Max Battle rankings are not available in this snapshot.</p>;
  const group = role === 'Attacker' ? max.byType.find((t) => t.type === type) : undefined;
  const retrieved =
    role === 'Attacker'
      ? max.retrieved
      : (entries
          .flatMap((e) => (e.support ?? []).map((r) => r.retrieved))
          .sort()
          .at(-1) ?? max.retrieved);
  const shortTypes =
    role === 'Attacker' && type === 'All'
      ? max.byType
          .filter((t) => t.available < 5)
          .map((t) => `${t.type}: only ${t.available} listed options.`)
          .join(' ')
      : '';
  return (
    <section aria-label="Max Battle recommendations">
      <div className="top-controls" role="group" aria-label="Max Battle role">
        {(['All', 'Attacker', 'Defender', 'Healer'] as const).map((value) => (
          <button
            key={value}
            aria-pressed={role === value}
            onClick={() => {
              setRole(value);
              setType('All');
            }}
          >
            {value === 'All' ? 'All roles' : value}
          </button>
        ))}
      </div>
      <div className="top-filter-row">
        <label className="sr-only" htmlFor="max-search">
          Filter Max Battles by Pokémon
        </label>
        <input
          id="max-search"
          type="search"
          value={query}
          placeholder="Filter by Pokémon or #…"
          onChange={(e) => setQuery(e.target.value)}
        />
        {role === 'Attacker' && (
          <label className="top-type">
            Max attack type{' '}
            <select value={type} onChange={(e) => setType(e.target.value)}>
              <option>All</option>
              {max.byType.map((t) => (
                <option key={t.type}>{t.type}</option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div className="top-summary-bar">
        <p className="small-note">
          Snapshot {retrieved.slice(0, 10)} ·{' '}
          {query.trim()
            ? `${visibleEntries.length} of ${entries.length} forms`
            : `${entries.length} forms`}
          {group && group.available < 5
            ? ` · Only ${group.available} options are listed for ${group.type}.`
            : ''}
        </p>
        <details className="top-rules">
          <summary>
            <span>Max Battle rules &amp; notes</span>
            <Icon name="chevron" size={15} />
          </summary>
          <div>
            <p>
              Open Max Battle recommendations (Pokebattler /max availability and Lv 40 Max
              formulas), with A tier and above evaluated separately for attackers, defenders and
              healers. Attackers use the top five per Max Move type; support roles use the general
              tier lists.
            </p>
            {role === 'Attacker' && (
              <p className="small-note">
                Up to five per type; lower tiers are retained in the source snapshot and omitted
                from recommendations. Useful paths also include A-tier-or-better targets beyond
                fifth place.
              </p>
            )}
            {(role === 'Attacker' || role === 'All') && <p>{max.benchmark}</p>}
            <p>
              Use a copy eligible for Max Battles with the matching form and move unlocks. An
              ordinary copy or an earlier evolution does not automatically have Max capability.
            </p>
            {shortTypes && <p className="small-note">{shortTypes}</p>}
          </div>
        </details>
      </div>
      {role === 'Attacker' && type !== 'All' && !entries.length && (
        <p role="status">No A-tier-or-better options in this type's top five.</p>
      )}
      {entries.length > 0 && !visibleEntries.length ? (
        <div className="empty-state">
          <h2>No matching Max Battle Pokémon.</h2>
          <p>Try another name or clear your filter.</p>
          <button type="button" onClick={() => setQuery('')}>
            Clear filter
          </button>
        </div>
      ) : (
        <div className="top-grid">
          {visibleEntries.map((entry) => {
            const base = byId.get(entry.speciesId)!;
            const evoLines = lines.get(entry.id) ?? [];
            return (
              <article className="top-card max-card" key={entry.id} aria-label={entry.name}>
                <span className="eyebrow">
                  {entry.mode === 'Special' ? 'Special Max Battle form' : entry.mode}
                </span>
                <h2>{entry.name}</h2>
                {evoLines.length > 0 && (
                  <div className="top-evolution small-note" aria-label="Evolution line">
                    {evoLines.map((line) => (
                      <p key={line.species.map((p) => p.id).join('>')}>
                        {line.species.map((p) => p.name).join(' → ')}
                        {line.conditional && ' (conditions apply)'}
                      </p>
                    ))}
                  </div>
                )}
                <PokemonPicture
                  species={{ ...base, name: entry.name }}
                  artwork={entry.artwork}
                  appearanceNote={
                    entry.mode === 'Dynamax'
                      ? 'Dynamax enlargement and effects are not shown.'
                      : undefined
                  }
                />
                <MaxRoleDetails entry={entry} compact />
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
