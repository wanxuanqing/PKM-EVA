import { raidNotes } from '../lib/raidNotes';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Catalog } from '../types';
import { topPokemon, evolutionLines, type TopCategory } from '../lib/topPokemon';
import { postEvaluator, subscribeEvaluator } from '../worker/client';
import type { TopResponse } from '../worker/evaluator.worker';
import { MaxPokemon } from './MaxPokemon';
import { PokemonPicture } from './PokemonPicture';
import { Icon } from './Icon';
import { leagueNames } from '../lib/leagueNames';
import { sourceURL } from '../lib/data';
const topIdealsCache = new Map<string, Record<string, TopResponse>>();
export function TopPokemon({ data }: { data: Catalog }) {
  const [category, setCategory] = useState<TopCategory | 'Max'>('GL');
  const [type, setType] = useState('All');
  const [query, setQuery] = useState('');
  const [asyncState, setAsyncState] = useState<{
    key: string;
    results: Record<string, TopResponse>;
    error: string;
  }>({ key: '', results: {}, error: '' });
  const serial = useRef(0);
  const activeKeyRef = useRef('');
  const entries = useMemo(
    () => (category === 'Max' ? [] : topPokemon(data, category, type)),
    [data, category, type],
  );
  const lineages = useMemo(
    () => new Map(entries.map(({ species }) => [species.id, evolutionLines(data, species.id)])),
    [data, entries],
  );
  const visibleEntries = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    const dexQ = q.replace(/^#/, '');
    return entries.filter(({ species }) => {
      if (
        species.name.toLowerCase().includes(q) ||
        species.id.toLowerCase().includes(q) ||
        String(species.dex) === dexQ
      ) {
        return true;
      }
      return (lineages.get(species.id) ?? []).some((line) =>
        line.species.some((s) => s.name.toLowerCase().includes(q)),
      );
    });
  }, [entries, lineages, query]);
  const types = useMemo(
    () =>
      [
        ...new Set(
          data.species.flatMap((p) => p.raid.flatMap((r) => r.moveSets?.map((m) => m.type) ?? [])),
        ),
      ]
        .filter((t) => t.toLowerCase() !== 'normal')
        .sort(),
    [data],
  );
  const cacheKey = category === 'GL' || category === 'UL' ? `${data.version}:${category}` : '';
  useEffect(() => {
    return subscribeEvaluator(
      'top',
      (res) => {
        if (res.id !== serial.current) return;
        const key = activeKeyRef.current;
        setAsyncState((old) => {
          const base = old.key === key ? old.results : (topIdealsCache.get(key) ?? {});
          const next = { ...base };
          for (const item of res.batch) next[item.id] = item;
          if (res.done) topIdealsCache.set(key, next);
          return { key, results: next, error: '' };
        });
      },
      () =>
        setAsyncState({
          key: activeKeyRef.current,
          results: {},
          error: 'Ideal IV calculations could not start. Reopen this tab to retry.',
        }),
    );
  }, []);
  useEffect(() => {
    const requestId = ++serial.current;
    activeKeyRef.current = cacheKey;
    if (!cacheKey || (category !== 'GL' && category !== 'UL')) return;
    const cached = topIdealsCache.get(cacheKey);
    if (cached && entries.every((e) => e.species.id in cached)) return;
    postEvaluator({
      kind: 'top',
      id: requestId,
      version: data.version,
      league: category,
      species: entries.map((e) => e.species),
      cpm: data.cpm,
    });
  }, [entries, category, cacheKey, data]);
  const results = !cacheKey
    ? {}
    : asyncState.key === cacheKey
      ? asyncState.results
      : (topIdealsCache.get(cacheKey) ?? {});
  const error = asyncState.key === cacheKey ? asyncState.error : '';
  return (
    <section className="top-pokemon" aria-labelledby="top-title">
      <span className="eyebrow">BUILD YOUR COLLECTION</span>
      <h1 id="top-title">{category === 'Max' ? 'Max Battle recommendations' : 'Top 50 Pokemon'}</h1>
      <p>Explore the best-ranked forms and their recommended moves in this app's data snapshot.</p>
      <div className="top-controls" role="group" aria-label="Battle category">
        {(['GL', 'UL', 'ML', 'Raid', 'Max'] as const).map((c) => (
          <button key={c} aria-pressed={category === c} onClick={() => setCategory(c)}>
            {c === 'Max' ? 'Max Battles' : leagueNames[c]}
          </button>
        ))}
      </div>
      {category === 'Max' ? (
        <MaxPokemon data={data} />
      ) : (
        <>
          <div className="top-filter-row">
            <label className="sr-only" htmlFor="top-search">
              Filter Top 50 by Pokémon
            </label>
            <input
              id="top-search"
              type="search"
              value={query}
              placeholder="Filter by Pokémon or #…"
              onChange={(e) => setQuery(e.target.value)}
            />
            {category === 'Raid' && (
              <label className="top-type">
                Attack type{' '}
                <select value={type} onChange={(e) => setType(e.target.value)}>
                  <option>All</option>
                  {types.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <div className="top-summary-bar">
            <p className="small-note">
              Snapshot {data.retrieved.slice(0, 10)} ·{' '}
              {query.trim()
                ? `${visibleEntries.length} of ${entries.length} forms`
                : `${entries.length} forms`}
              {entries.length < 50 ? ' (fewer than 50 qualifying)' : ''}.
              {category === 'GL' || category === 'UL' ? ' IV order: Atk / Def / HP.' : ''}
            </p>
            <details className="top-rules">
              <summary>
                <span>Ranking rules &amp; notes</span>
                <Icon name="chevron" size={15} />
              </summary>
              <div>
                {category === 'Raid' ? (
                  <p>
                    Open PvE ER shortlist: strongest tier first, then rank within attack type. The
                    combined list is not a universal damage ranking; the best attacker depends on
                    the boss. Only SS, S and A tiers are included. Normal roles and unverified
                    recommendations are excluded. Mega and Shadow forms are separate entries.
                  </p>
                ) : (
                  <p>
                    PvPoke species rankings. GL and UL ideal IVs maximize stat product up to level
                    50, without Best Buddy, across IVs 0-15. These theoretical spreads may require
                    trading or special encounters and are not always optimal for every matchup.
                  </p>
                )}
                <p className="small-note">
                  Release availability is not independently confirmed for every form.
                </p>
              </div>
            </details>
          </div>
          {error && <p role="alert">{error}</p>}
          {!visibleEntries.length ? (
            <div className="empty-state">
              <h2>No matching Pokémon in this list.</h2>
              <p>Try another name or clear your filter.</p>
              <button type="button" onClick={() => setQuery('')}>
                Clear filter
              </button>
            </div>
          ) : (
            <div className="top-grid">
              {visibleEntries.map(({ species: p, sets }, index) => {
                const ranking = category === 'Raid' ? undefined : p.rankings[category];
                const result = results[p.id];
                const evoLines = lineages.get(p.id) ?? [];
                return (
                  <article className="top-card" key={`${category}:${p.id}`} aria-label={p.name}>
                    <span className="eyebrow">
                      {ranking
                        ? `PvPoke #${ranking.rank}`
                        : `Shortlist ${index + 1} · ${sets[0].tier} tier`}
                    </span>
                    <h2>{p.name}</h2>
                    {evoLines.length > 0 && (
                      <div className="top-evolution small-note" aria-label="Evolution line">
                        {evoLines.map((line) => (
                          <p key={line.species.map((s) => s.id).join('>')}>
                            {line.species.map((s) => s.name).join(' → ')}
                            {line.conditional && ' (conditions apply)'}
                          </p>
                        ))}
                      </div>
                    )}
                    <PokemonPicture species={p} />
                    {(category === 'GL' || category === 'UL') && (
                      <p className="top-ivs">
                        <strong>Best IVs: </strong>
                        {result?.ideals?.length
                          ? result.ideals[0].ivs.join(' / ')
                          : (result?.error ??
                            (result
                              ? 'No eligible spread'
                              : error
                                ? 'Unavailable'
                                : 'Calculating...'))}
                      </p>
                    )}
                    {category !== 'Raid' && category !== 'ML' && result?.ideals?.length ? (
                      <>
                        <p className="small-note">
                          Level {result.ideals[0].level} · CP {result.ideals[0].cp}
                        </p>
                        {result.ideals.length > 1 && (
                          <details>
                            <summary>{result.ideals.length} tied best spreads</summary>
                            {result.ideals.map((s) => (
                              <p key={s.ivs.join('/')}>
                                {s.ivs.join(' / ')} · Level {s.level} · CP {s.cp}
                              </p>
                            ))}
                          </details>
                        )}
                      </>
                    ) : null}
                    <h3>Recommended moves</h3>
                    {ranking ? (
                      <>
                        <ul className="top-moves">
                          {ranking.moves.map((m, i) => (
                            <li key={`${m.name}:${i}`}>
                              <span>{i === 0 ? 'Fast' : 'Charged'}: </span>
                              {m.name}
                              {m.elite && <b> · Elite TM</b>}
                              {m.legacy && <b> · Legacy / special availability</b>}
                            </li>
                          ))}
                        </ul>
                        <a href={sourceURL(data, ranking.source)} target="_blank" rel="noreferrer">
                          PvPoke source
                        </a>
                      </>
                    ) : (
                      sets.map((m, i) => (
                        <div className="top-raid-set" key={`${m.type}:${i}`}>
                          <strong>
                            {m.type} · {m.tier} tier · Type rank #{m.rank}
                          </strong>
                          <p>
                            Fast: {m.fast.name}
                            {m.fast.limited && <b> · Elite / event move</b>}
                            <br />
                            Charged: {m.charged.name}
                            {m.charged.limited && <b> · Elite / event move</b>}
                          </p>
                          {m.offType && <p className="small-note">Off-type attacker.</p>}
                          {m.mixedMoves && <p className="small-note">Mixed moveset.</p>}
                          {raidNotes(m.conditions).map((note) => (
                            <p className="small-note" key={note}>
                              {note}
                            </p>
                          ))}
                          <a href={m.source} target="_blank" rel="noreferrer">
                            PvE source · {m.retrieved.slice(0, 10)}
                          </a>
                        </div>
                      ))
                    )}
                    {p.shadow && (
                      <p className="small-note">
                        Shadow form; artwork does not show Shadow effects. Frustration may need
                        removal during an eligible event.
                      </p>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}
    </section>
  );
}
