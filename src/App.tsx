import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { Catalog, CollectionFlags, Settings, Species } from './types';
import { overallIV, parseIVs, validLevel } from './lib/calculator';
import { copyGender, optionsFor, reachable, recommendation } from './lib/assessment';
import {
  loadLegacyLocal,
  loadLocal,
  loadSavedLibrary,
  removeLocal,
  saveLocal,
  saveSavedLibrary,
} from './lib/storage';
import { formatHashRoute, parseHashRoute, type PageTab } from './lib/hashRoute';
import { Selector } from './components/Selector';
import { BrandMark, Icon } from './components/Icon';
import { ResultCard } from './components/ResultCard';
import { leagueNames } from './lib/leagueNames';
import { PokemonPicture } from './components/PokemonPicture';
import { IvInputPanel } from './components/IvInputPanel';
import { SettingsPanels } from './components/SettingsPanels';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AppraisalScannerLauncher } from './components/scanner/AppraisalScannerLauncher';
import type { ScannedApplyPayload } from './components/scanner/scannerHelpers';
import { useServiceWorker } from './hooks/useServiceWorker';
import { useCalculatorWorker } from './hooks/useCalculatorWorker';
import { useLibraryEvaluator } from './hooks/useLibraryEvaluator';
import {
  entryDedupeKey,
  MAX_LIBRARY_ENTRIES,
  sanitizeLibraryEntries,
  type LibraryEntry,
} from './lib/library';

const DataPanel = lazy(() =>
  import('./components/DataPanel').then((m) => ({ default: m.DataPanel })),
);
const TopPokemon = lazy(() =>
  import('./components/TopPokemon').then((m) => ({ default: m.TopPokemon })),
);
const SavedPanel = lazy(() =>
  import('./components/SavedPanel').then((m) => ({ default: m.SavedPanel })),
);

type Saved = LibraryEntry;

const defaults: Settings = {
  maxLevel: 50,
  bestBuddy: false,
  floor: 0,
  threshold: 95,
  gender: 'unknown',
  eventPaths: false,
};
const noFlags: CollectionFlags = {
  shiny: false,
  costume: false,
  rare: false,
  sentimental: false,
  maxBattle: false,
  ordinaryExtra: false,
  alreadyTraded: false,
};
function initialSettings(): Settings {
  const stored = loadLocal<Partial<Settings> & { thresholdVersion?: number }>('preferences', {});
  return {
    ...defaults,
    maxLevel: validLevel(stored.maxLevel ?? 0) && stored.maxLevel! <= 50 ? stored.maxLevel! : 50,
    bestBuddy: stored.bestBuddy === true,
    floor:
      Number.isInteger(stored.floor) && stored.floor! >= 0 && stored.floor! <= 15
        ? stored.floor!
        : 0,
    threshold:
      typeof stored.threshold === 'number' && stored.threshold >= 0 && stored.threshold <= 100
        ? stored.threshold === 90 && stored.thresholdVersion !== 2
          ? 95
          : stored.threshold
        : defaults.threshold,
  };
}
export default function App({ data }: { data: Catalog }) {
  const byId = useMemo(() => new Map(data.species.map((p) => [p.id, p])), [data]);
  const initialRoute = useMemo(() => parseHashRoute(window.location.hash), []);
  const [page, setPage] = useState<PageTab>(initialRoute.page);
  const [selectedId, setSelectedId] = useState(() =>
    initialRoute.speciesId && byId.has(initialRoute.speciesId) ? initialRoute.speciesId : 'duskull',
  );
  const [fields, setFields] = useState(['1', '12', '13']);
  const [edited, setEdited] = useState(false);
  const [settings, setSettings] = useState<Settings>(initialSettings);
  const [currentLevel, setCurrentLevel] = useState('');
  const [maxLevel, setMaxLevel] = useState(String(settings.maxLevel));
  const [threshold, setThreshold] = useState(String(settings.threshold));
  const [flags, setFlags] = useState<CollectionFlags>(noFlags);
  const [recent, setRecent] = useState<string[]>(() => {
    const r = loadLocal<unknown>('recent', ['duskull']);
    return Array.isArray(r) ? r.filter((x) => typeof x === 'string').slice(0, 6) : ['duskull'];
  });
  const [initialSaved] = useState<{ entries: Saved[]; hadLegacy: boolean }>(() => {
    const legacy = loadLegacyLocal<unknown>('saved');
    if (legacy !== null) {
      return { entries: sanitizeLibraryEntries(legacy), hadLegacy: true };
    }
    return { entries: [], hadLegacy: false };
  });
  const [saved, setSaved] = useState<Saved[]>(initialSaved.entries);
  const savedRef = useRef<Saved[]>(initialSaved.entries);
  const userMutatedSavedRef = useRef(false);
  const didMountRouteRef = useRef(false);
  const fromHashNavRef = useRef(false);
  const [toast, setToast] = useState('');
  const [filter, setFilter] = useState('All');
  const selected = byId.get(selectedId) ?? data.species[0];
  const ivs = useMemo(() => parseIVs(fields.join('/')), [fields]);
  const levelValid = currentLevel === '' || validLevel(Number(currentLevel));
  const maxValid = maxLevel.trim() !== '' && validLevel(Number(maxLevel)) && Number(maxLevel) <= 50;
  const thresholdValid =
    threshold.trim() !== '' &&
    Number.isFinite(Number(threshold)) &&
    Number(threshold) >= 0 &&
    Number(threshold) <= 100;
  const valid = !!ivs && levelValid && maxValid && thresholdValid;
  const targets = useMemo(
    () => (ivs ? reachable(selected, byId, settings, ivs) : []),
    [selected, byId, settings, ivs],
  );
  const baseOptions = useMemo(
    () => optionsFor(targets, data.maxBattles, data.gymDefense),
    [targets, data.maxBattles, data.gymDefense],
  );
  const { calculations, busy, error } = useCalculatorWorker({
    data,
    ivs,
    valid,
    baseOptions,
    settings,
    currentLevel,
  });
  const { offlineReady, offlineUnavailable, update, activateUpdate } = useServiceWorker();
  const {
    evaluated: libraryEvaluated,
    comparisons: libraryComparisons,
    busy: libraryBusy,
  } = useLibraryEvaluator({
    entries: saved,
    data,
    byId,
    active: page === 'saved',
  });
  const options = useMemo(
    () => baseOptions.map((o) => ({ ...o, result: calculations[o.key] })),
    [baseOptions, calculations],
  );
  const overall = ivs ? overallIV(ivs) : 0;
  const verdict = ivs
    ? recommendation(selected, ivs, options, flags, settings, !busy && !error, data.gymDefense)
    : null;

  useEffect(() => {
    savedRef.current = saved;
  }, [saved]);

  // Hydrate saved library from IndexedDB (or migrate legacy localStorage entries once).
  useEffect(() => {
    let live = true;
    if (initialSaved.hadLegacy) {
      void saveSavedLibrary(initialSaved.entries).then((ok) => {
        if (ok) removeLocal('saved');
      });
      return () => {
        live = false;
      };
    }
    void loadSavedLibrary<unknown>().then((stored) => {
      if (!live || !stored) return;
      const hydrated = sanitizeLibraryEntries(stored);
      if (!hydrated.length) return;
      if (!userMutatedSavedRef.current) {
        savedRef.current = hydrated;
        setSaved(hydrated);
      } else {
        const current = savedRef.current;
        const seenIds = new Set(current.map((e) => e.id));
        const merged = [...current, ...hydrated.filter((e) => !seenIds.has(e.id))].slice(
          0,
          MAX_LIBRARY_ENTRIES,
        );
        savedRef.current = merged;
        setSaved(merged);
        void saveSavedLibrary(merged);
      }
    });
    return () => {
      live = false;
    };
  }, [initialSaved]);

  // Sync active tab & selected species with URL hash for Back/Forward and deep links.
  useEffect(() => {
    if (!didMountRouteRef.current) {
      didMountRouteRef.current = true;
      return;
    }
    if (fromHashNavRef.current) {
      fromHashNavRef.current = false;
      return;
    }
    const nextHash = formatHashRoute(page, selectedId);
    if (window.location.hash !== nextHash) {
      const nextUrl = nextHash || `${window.location.pathname}${window.location.search}`;
      window.history.pushState(null, '', nextUrl);
    }
  }, [page, selectedId]);

  useEffect(() => {
    const onNavigate = () => {
      const next = parseHashRoute(window.location.hash);
      fromHashNavRef.current = true;
      setPage(next.page);
      if (next.page === 'assess') {
        const targetId = next.speciesId && byId.has(next.speciesId) ? next.speciesId : 'duskull';
        setSelectedId(targetId);
      }
    };
    window.addEventListener('popstate', onNavigate);
    window.addEventListener('hashchange', onNavigate);
    return () => {
      window.removeEventListener('popstate', onNavigate);
      window.removeEventListener('hashchange', onNavigate);
    };
  }, [byId]);

  useEffect(() => {
    saveLocal('preferences', {
      maxLevel: settings.maxLevel,
      bestBuddy: settings.bestBuddy,
      threshold: settings.threshold,
      thresholdVersion: 2,
      floor: settings.floor,
    });
  }, [settings.maxLevel, settings.bestBuddy, settings.threshold, settings.floor]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 5500);
    return () => clearTimeout(t);
  }, [toast]);

  function persistSaved(next: Saved[], errorMessage: string) {
    userMutatedSavedRef.current = true;
    savedRef.current = next;
    setSaved(next);
    void saveSavedLibrary(next).then((ok) => {
      if (!ok) setToast(errorMessage);
    });
  }

  function choose(p: Species) {
    setSelectedId(p.id);
    setFlags({ ...noFlags });
    setCurrentLevel('');
    setSettings((s) => ({ ...s, gender: copyGender(p, 'unknown') }));
    setFilter('All');
    setPage('assess');
    const next = [p.id, ...recent.filter((r) => r !== p.id)].slice(0, 6);
    setRecent(next);
    saveLocal('recent', next);
  }
  function applyScan(payload: ScannedApplyPayload) {
    const p = payload.species;
    setSelectedId(p.id);
    if (payload.ivs) {
      setFields(payload.ivs.map(String));
      setEdited(true);
    }
    setCurrentLevel(payload.currentLevel !== null ? String(payload.currentLevel) : '');
    setSettings((s) => ({ ...s, gender: copyGender(p, payload.gender) }));
    setFlags({
      ...noFlags,
      shiny: payload.flags.shiny,
      costume: payload.flags.costume,
      maxBattle: payload.flags.maxBattle,
      alreadyTraded: payload.flags.alreadyTraded,
    });
    setFilter('All');
    setPage('assess');
    setRecent((prev) => {
      const next = [p.id, ...prev.filter((r) => r !== p.id)].slice(0, 6);
      saveLocal('recent', next);
      return next;
    });
  }
  function save() {
    if (!ivs || !verdict || busy || !valid) return;
    const entry: Saved = {
      id: crypto.randomUUID(),
      speciesId: selected.id,
      ivs,
      settings: {
        ...settings,
        currentLevel: currentLevel === '' ? undefined : Number(currentLevel),
      },
      flags,
      date: new Date().toISOString(),
      version: data.version,
      verdict: verdict.verdict,
    };
    const next = [entry, ...savedRef.current].slice(0, MAX_LIBRARY_ENTRIES);
    persistSaved(next, 'Device storage is unavailable. This assessment could not be saved.');
    setToast('Assessment saved on this device.');
  }
  function addToLibrary(
    incoming: LibraryEntry[],
    options?: { silent?: boolean },
  ): { added: number; skippedDuplicates: number } {
    const current = savedRef.current;
    const existingKeys = new Set(current.map((e) => entryDedupeKey(e)));
    const existingIds = new Set(current.map((e) => e.id));
    const unique: LibraryEntry[] = [];
    let skippedDuplicates = 0;
    for (const entry of incoming) {
      const key = entryDedupeKey(entry);
      if (existingIds.has(entry.id) || existingKeys.has(key)) {
        skippedDuplicates++;
        continue;
      }
      existingIds.add(entry.id);
      existingKeys.add(key);
      unique.push(entry);
    }
    if (!unique.length) {
      if (!options?.silent && skippedDuplicates) {
        setToast('All scanned Pokémon are already in your library.');
      }
      return { added: 0, skippedDuplicates };
    }
    const next = [...unique, ...current].slice(0, MAX_LIBRARY_ENTRIES);
    persistSaved(next, 'Device storage is unavailable. Could not add to library.');
    if (!options?.silent) {
      setToast(
        `Added ${unique.length} Pokémon to your library${skippedDuplicates ? ` (${skippedDuplicates} duplicate skipped)` : ''}.`,
      );
    }
    return { added: unique.length, skippedDuplicates };
  }
  function updateSavedEntry(id: string, updater: (entry: LibraryEntry) => LibraryEntry) {
    const next = savedRef.current.map((e) => (e.id === id ? updater(e) : e));
    persistSaved(next, 'Could not update device storage.');
  }
  function removeSavedBulk(ids: string[]) {
    const drop = new Set(ids);
    const next = savedRef.current.filter((x) => !drop.has(x.id));
    persistSaved(next, 'Could not update device storage.');
    setToast(`Deleted ${ids.length} Pokémon from your library.`);
  }
  function openSaved(s: Saved) {
    const p = byId.get(s.speciesId);
    if (!p) {
      setToast('This saved form is not in the current catalog.');
      return;
    }
    choose(p);
    setFields(s.ivs.map(String));
    setEdited(true);
    setSettings({ ...defaults, ...s.settings, gender: copyGender(p, s.settings.gender) });
    setMaxLevel(String(s.settings.maxLevel));
    setThreshold(String(s.settings.threshold));
    setCurrentLevel(s.settings.currentLevel === undefined ? '' : String(s.settings.currentLevel));
    setFlags({ ...noFlags, ...s.flags });
    if (s.version !== data.version)
      setToast('Saved assessment opened and recalculated with the current data snapshot.');
  }
  function removeSaved(id: string) {
    const next = savedRef.current.filter((x) => x.id !== id);
    persistSaved(next, 'Could not update device storage.');
  }
  const shown = options.filter((o) => filter === 'All' || o.role === filter);
  return (
    <>
      <header className="site-header">
        <div className="header-inner">
          <button className="brand" onClick={() => setPage('assess')} aria-label="PKM-EVA home">
            <BrandMark />
            <span>
              PKM<span className="brand-dash">—</span>EVA<small>POKÉMON EVALUATOR</small>
            </span>
          </button>
          <nav aria-label="Main navigation">
            {(['assess', 'top', 'saved', 'data'] as const).map((p) => (
              <button
                key={p}
                aria-current={page === p ? 'page' : undefined}
                className={page === p ? 'active' : ''}
                onClick={() => setPage(p)}
              >
                {p === 'assess' ? (
                  'Assess'
                ) : p === 'top' ? (
                  'Top 50'
                ) : p === 'saved' ? (
                  <>
                    Saved <span className="nav-count">{saved.length}</span>
                  </>
                ) : (
                  'Data'
                )}
              </button>
            ))}
          </nav>
          <span className="header-note">
            <span className="live-dot" />
            Your next keeper starts here.
          </span>
        </div>
      </header>
      {update && (
        <div className="update-notice">
          <span>A complete app & data update is ready.</span>
          <button onClick={activateUpdate}>Update & reload</button>
        </div>
      )}
      <main className="main-shell">
        {page === 'assess' ? (
          <>
            <section className="hero">
              <div>
                <span className="eyebrow">
                  <span className="tiny-star">✳</span> A SECOND LOOK AT YOUR CATCH
                </span>
                <h1>
                  Find the keepers<span>.</span>
                </h1>
                <p>
                  Check the IVs. Explore the evolutions.
                  <br className="phone-break" /> Make a little room for the good ones.
                </p>
              </div>
              <div className="catalog-note">
                <Icon name="book" size={23} />
                <div>
                  <strong>{data.counts.forms.toLocaleString()} catalog forms.</strong>
                  <span>
                    {data.counts.dexSpecies} species in your catalog · {data.retrieved.slice(0, 10)}
                  </span>
                </div>
              </div>
            </section>
            <div className="assessment-layout">
              <aside className="input-column">
                <section className="input-card">
                  <div className="section-label">
                    <span className="step">01</span>
                    <h2>Your Pokémon</h2>
                    <span className="section-hint">Start here</span>
                  </div>
                  <ErrorBoundary title="Appraisal scanner unavailable.">
                    <AppraisalScannerLauncher
                      data={data}
                      settings={settings}
                      onApply={applyScan}
                      onAddToLibrary={addToLibrary}
                    />
                  </ErrorBoundary>
                  <Selector
                    species={data.species}
                    byId={byId}
                    selected={selected}
                    onSelect={choose}
                    recent={recent}
                  />
                  <PokemonPicture key={selected.id} species={selected} />
                  <IvInputPanel
                    fields={fields}
                    ivs={ivs}
                    overall={overall}
                    edited={edited}
                    onChangeFields={setFields}
                    onEdited={() => setEdited(true)}
                  />
                  <SettingsPanels
                    selected={selected}
                    settings={settings}
                    flags={flags}
                    currentLevel={currentLevel}
                    maxLevel={maxLevel}
                    threshold={threshold}
                    levelValid={levelValid}
                    maxValid={maxValid}
                    thresholdValid={thresholdValid}
                    onChangeSettings={setSettings}
                    onChangeFlags={setFlags}
                    onChangeCurrentLevel={setCurrentLevel}
                    onChangeMaxLevel={setMaxLevel}
                    onChangeThreshold={setThreshold}
                  />
                </section>
                <p className="device-note">
                  <Icon name="save" size={14} />
                  Private by default. Saved on your device.
                </p>
              </aside>
              <section className="results-column" aria-label="Assessment results">
                <div className="section-label result-section-label">
                  <span className="step">02</span>
                  <h2>The assessment</h2>
                  <button
                    className="save-button"
                    onClick={save}
                    disabled={!valid || busy || !!error}
                  >
                    <Icon name="save" size={16} />
                    Save
                  </button>
                </div>
                {!valid ? (
                  <div className="empty-state" role="status">
                    <Icon name="info" size={28} />
                    <h2>Let’s get those values right.</h2>
                    <p>
                      Complete the three IVs and correct any highlighted level or threshold setting
                      to see your assessment.
                    </p>
                  </div>
                ) : error ? (
                  <div className="empty-state" role="alert">
                    <h2>Calculation unavailable</h2>
                    <p>{error}</p>
                    <button onClick={() => location.reload()}>Reload</button>
                  </div>
                ) : (
                  <>
                    {verdict && (
                      <div
                        className={`verdict verdict-${verdict.verdict.toLowerCase()}`}
                        role="status"
                        aria-live="polite"
                      >
                        <div className="verdict-icon">
                          <Icon
                            name={
                              verdict.verdict === 'Keep'
                                ? 'check'
                                : verdict.verdict === 'Trade'
                                  ? 'trade'
                                  : 'info'
                            }
                            size={28}
                          />
                        </div>
                        <div>
                          <span className="verdict-label">
                            {verdict.verdict}
                            {busy && <span className="busy-dot" />}
                          </span>
                          <h2>{verdict.title}</h2>
                          <p>{verdict.reason}</p>
                        </div>
                      </div>
                    )}
                    <div className="options-heading">
                      <h2>
                        Useful paths <span>{options.length}</span>
                      </h2>
                      <span>One copy, more possibilities</span>
                    </div>
                    <div className="role-filters" role="group" aria-label="Filter roles">
                      {['All', 'GL', 'UL', 'ML', 'Raid', 'Max', 'Gym'].map((f) => (
                        <button
                          key={f}
                          className={filter === f ? 'active' : ''}
                          aria-pressed={filter === f}
                          onClick={() => setFilter(f)}
                        >
                          {f === 'Raid'
                            ? 'Raids'
                            : f === 'Max'
                              ? 'Max Battles'
                              : f === 'Gym'
                                ? 'Gym Defense'
                                : f}
                          <span>
                            {f === 'All'
                              ? options.length
                              : options.filter((o) => o.role === f).length}
                          </span>
                        </button>
                      ))}
                    </div>
                    <div className="result-list" aria-busy={busy}>
                      {shown.map((o) => (
                        <ResultCard
                          key={o.key}
                          option={o}
                          settings={settings}
                          data={data}
                          byId={byId}
                          overall={overall}
                        />
                      ))}
                    </div>
                    {!shown.length && (
                      <div className="empty-state">
                        <Icon name="search" size={28} />
                        <h3>
                          {filter === 'All'
                            ? 'No confirmed battle path in this snapshot.'
                            : `No ${leagueNames[filter as keyof typeof leagueNames]} options here.`}
                        </h3>
                        <p>
                          {filter === 'All'
                            ? 'This isn’t a verdict on collection value. Missing rankings or raid evidence do not establish that a Pokémon is useless.'
                            : 'Try All to see the other qualifying roles.'}
                        </p>
                        {filter !== 'All' && (
                          <button onClick={() => setFilter('All')}>Show all roles</button>
                        )}
                      </div>
                    )}
                    <details className="help-card">
                      <summary>
                        <Icon name="info" size={17} />
                        <span>How to read your results</span>
                        <Icon name="chevron" size={16} />
                      </summary>
                      <div>
                        <p>
                          <b>Species rank</b> compares different Pokémon in a league. Ranks 1–100
                          qualify here.
                        </p>
                        <p>
                          <b>IV rank</b> compares spreads of the same form. A higher{' '}
                          <b>IV percentile</b> is better by stat product; it doesn’t predict battle
                          wins.
                        </p>
                        <p>
                          <b>Overall IVs</b> measure the IV total out of 45. GL/UL prefer a high
                          percentile; ML and raids use your overall-IV preference of strictly above
                          90%.
                        </p>
                        <p>
                          Max Battle paths require an A-tier-or-better GO Hub attacker, defender or
                          healer role and a copy with the matching capability. Gigantamax is not
                          granted by evolution. Every qualifying evolution is preserved. More than
                          one path can be worth keeping a copy for.
                        </p>
                        <button className="text-button" onClick={() => setPage('data')}>
                          See calculation rules & sources <Icon name="arrow" size={15} />
                        </button>
                      </div>
                    </details>
                    <details className="coverage-details">
                      <summary>Coverage & availability for {selected.name}</summary>
                      <p>{selected.availability.note}</p>
                      {selected.notes.map((n) => (
                        <p key={n}>{n}</p>
                      ))}
                      <p>
                        {targets.length} forms considered through supported paths. Event-only paths
                        are {settings.eventPaths ? 'included conditionally' : 'excluded'}. Costumes
                        can have different evolution restrictions.
                      </p>
                      <ul>
                        {targets.map((t) => (
                          <li key={t.species.id}>
                            <b>{t.species.name}</b>:{' '}
                            {(['GL', 'UL', 'ML'] as const)
                              .map(
                                (l) =>
                                  `${l} ${!t.species.eligible[l] ? 'ineligible' : t.species.rankings[l] ? `#${t.species.rankings[l]!.rank}` : 'ranking unavailable'}`,
                              )
                              .join(' · ')}
                            . {!t.species.raid.length && 'Raid evidence unavailable.'}
                          </li>
                        ))}
                      </ul>
                    </details>
                  </>
                )}
              </section>
            </div>
          </>
        ) : (
          <ErrorBoundary key={page} title="This view could not load.">
            <Suspense
              fallback={
                <section className="empty-state panel-loading" role="status">
                  <p>Loading view…</p>
                </section>
              }
            >
              {page === 'top' ? (
                <TopPokemon data={data} />
              ) : page === 'data' ? (
                <DataPanel data={data} />
              ) : (
                <SavedPanel
                  data={data}
                  settings={settings}
                  saved={saved}
                  byId={byId}
                  evaluated={libraryEvaluated}
                  comparisons={libraryComparisons}
                  evaluating={libraryBusy}
                  onAssess={() => setPage('assess')}
                  onOpen={openSaved}
                  onRemove={removeSaved}
                  onBulkRemove={removeSavedBulk}
                  onUpdateEntry={updateSavedEntry}
                  onAddToLibrary={addToLibrary}
                  onNotify={setToast}
                />
              )}
            </Suspense>
          </ErrorBoundary>
        )}
        <footer>
          <span>
            <span className={`live-dot ${offlineReady ? '' : 'muted'}`} />
            {offlineReady
              ? 'Ready for offline use'
              : import.meta.env.DEV
                ? 'Local development preview'
                : offlineUnavailable
                  ? 'Offline setup unavailable in this browser'
                  : 'Preparing offline use…'}
          </span>
          <button onClick={() => setPage('data')}>
            Data: {data.retrieved.slice(0, 10)} <Icon name="arrow" size={13} />
          </button>
          <span>Advice only. The final call is yours.</span>
        </footer>
      </main>
      {toast && (
        <div className="toast" role="status">
          <Icon name="check" size={18} />
          {toast}
        </div>
      )}
    </>
  );
}
