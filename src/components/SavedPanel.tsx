import { useMemo, useRef, useState } from 'react';
import type { Catalog, Settings, Species } from '../types';
import {
  buildPokemonGoSearchString,
  exportLibraryCsv,
  exportLibraryJson,
  parseLibraryImportJson,
  revalidateEntryCp,
  sortLibraryEntries,
  type EvaluatedLibraryEntry,
  type LibraryComparison,
  type LibraryEntry,
  type LibrarySortOrder,
  type TriageStatus,
} from '../lib/library';
import type { IVSuggestion } from '../lib/appraisalVerify';
import type { LibraryBackupMeta } from '../hooks/useSavedLibrary';
import { copyGender } from '../lib/assessment';
import { AppraisalScanner } from './AppraisalScanner';
import { Icon } from './Icon';
import { LibraryCard, type LibraryEntryFixPatch } from './library/LibraryCard';

export type Saved = LibraryEntry;

type FilterTab = 'All' | 'Keep' | 'NeedsFix' | 'Trade' | 'Review' | 'Transfer' | 'Outranked';

const LIBRARY_SORT_STORAGE_KEY = 'pkm-eva:library-sort';
const VALID_SORT_ORDERS = new Set<LibrarySortOrder>([
  'flagged',
  'dex',
  'frame',
  'newest',
  'verdict',
  'special',
  'iv-desc',
  'species',
]);

function loadInitialSortOrder(): LibrarySortOrder {
  try {
    const raw = localStorage.getItem(LIBRARY_SORT_STORAGE_KEY) as LibrarySortOrder | null;
    if (raw && VALID_SORT_ORDERS.has(raw)) return raw;
  } catch {
    /* ignore private browsing storage errors */
  }
  return 'flagged';
}

function formatBackupDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10);
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function matchesFilterTab(
  entry: LibraryEntry,
  tab: FilterTab,
  evaluated: Map<string, EvaluatedLibraryEntry>,
  comparisons: Map<string, LibraryComparison>,
): boolean {
  const v = evaluated.get(entry.id)?.verdict?.verdict ?? entry.verdict;
  const comp = comparisons.get(entry.id);
  if (tab === 'All') return true;
  if (tab === 'NeedsFix') {
    return (
      entry.cpStatus === 'mismatch' ||
      Boolean(entry.uncertainFields?.some((f) => f === 'cp' || f === 'form'))
    );
  }
  if (tab === 'Outranked') return comp?.isFullyOutranked === true;
  if (tab === 'Keep')
    return (
      entry.triage === 'keep' ||
      (entry.triage !== 'transfer' && entry.triage !== 'trade' && v === 'Keep')
    );
  if (tab === 'Trade')
    return (
      entry.triage === 'trade' ||
      (!entry.triage || entry.triage === 'undecided' ? v === 'Trade' : false)
    );
  if (tab === 'Transfer') return entry.triage === 'transfer' || v === 'Transfer';
  if (tab === 'Review')
    return (
      v === 'Review' &&
      entry.triage !== 'keep' &&
      entry.triage !== 'trade' &&
      entry.triage !== 'transfer'
    );
  return true;
}

function downloadText(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function SavedPanel({
  data,
  settings,
  saved,
  backupMeta,
  undoLabel,
  byId,
  evaluated,
  comparisons,
  evaluating,
  onAssess,
  onOpen,
  onRemove,
  onBulkRemove,
  onUpdateEntry,
  onAddToLibrary,
  onRestoreBackup,
  onMarkBackedUp,
  onUndo,
  onToggleKeepXxl,
  onNotify,
}: {
  data: Catalog;
  settings: Settings;
  saved: LibraryEntry[];
  backupMeta: LibraryBackupMeta;
  undoLabel: string | null;
  byId: Map<string, Species>;
  evaluated: Map<string, EvaluatedLibraryEntry>;
  comparisons: Map<string, LibraryComparison>;
  evaluating: boolean;
  onAssess: () => void;
  onOpen: (entry: LibraryEntry) => void;
  onRemove: (id: string) => void;
  onBulkRemove: (ids: string[]) => void;
  onUpdateEntry: (id: string, updater: (entry: LibraryEntry) => LibraryEntry) => void;
  onAddToLibrary: (
    entries: LibraryEntry[],
    options?: { silent?: boolean },
  ) => { added: number; skippedDuplicates: number };
  onRestoreBackup: (
    entries: LibraryEntry[],
    mode?: 'merge' | 'replace',
  ) => { added: number; skippedDuplicates: number; total: number };
  onMarkBackedUp: () => void;
  onUndo: () => void;
  onToggleKeepXxl: (next: boolean) => void;
  onNotify: (message: string) => void;
}) {
  const importRef = useRef<HTMLInputElement | null>(null);
  const [filter, setFilter] = useState<FilterTab>('All');
  const [roleFilter, setRoleFilter] = useState<string>('All');
  const [sortOrder, setSortOrder] = useState<LibrarySortOrder>(loadInitialSortOrder);
  const [search, setSearch] = useState('');

  function handleSortChange(next: LibrarySortOrder) {
    setSortOrder(next);
    try {
      localStorage.setItem(LIBRARY_SORT_STORAGE_KEY, next);
    } catch {
      /* ignore */
    }
  }
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [pendingRestore, setPendingRestore] = useState<{
    fileName: string;
    entries: LibraryEntry[];
  } | null>(null);

  const tabCounts = useMemo(() => {
    const counts: Record<FilterTab, number> = {
      All: saved.length,
      Keep: 0,
      NeedsFix: 0,
      Trade: 0,
      Review: 0,
      Transfer: 0,
      Outranked: 0,
    };
    for (const entry of saved) {
      for (const tab of ['Keep', 'NeedsFix', 'Trade', 'Review', 'Transfer', 'Outranked'] as const) {
        if (matchesFilterTab(entry, tab, evaluated, comparisons)) counts[tab]++;
      }
    }
    return counts;
  }, [saved, evaluated, comparisons]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = saved.filter((entry) => {
      if (!matchesFilterTab(entry, filter, evaluated, comparisons)) return false;
      const evalItem = evaluated.get(entry.id);
      if (roleFilter !== 'All') {
        if (!evalItem?.roles.some((r) => r.role === roleFilter)) return false;
      }
      if (q) {
        const sp = byId.get(entry.speciesId);
        const name = (sp?.name ?? entry.speciesId).toLowerCase();
        const dexQuery = q.replace(/^#/, '');
        const matchesDex = sp ? String(sp.dex) === dexQuery : false;
        if (!name.includes(q) && !entry.speciesId.toLowerCase().includes(q) && !matchesDex)
          return false;
      }
      return true;
    });
    return sortLibraryEntries(filtered, sortOrder, evaluated, byId);
  }, [saved, filter, roleFilter, sortOrder, search, evaluated, comparisons, byId]);

  const activeSelected = useMemo(
    () => new Set([...selectedIds].filter((id) => saved.some((e) => e.id === id))),
    [selectedIds, saved],
  );
  const allVisibleSelected = visible.length > 0 && visible.every((e) => activeSelected.has(e.id));

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAllVisible() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const e of visible) next.delete(e.id);
      } else {
        for (const e of visible) next.add(e.id);
      }
      return next;
    });
  }

  function deleteSelected() {
    if (!activeSelected.size) return;
    const ids = [...activeSelected];
    onBulkRemove(ids);
    setSelectedIds(new Set());
  }

  function applyInlineSuggestion(entry: LibraryEntry, suggestion: IVSuggestion) {
    onUpdateEntry(entry.id, (current) => {
      const species = byId.get(current.speciesId) ?? null;
      const next: LibraryEntry = {
        ...current,
        ivs: suggestion.ivs,
        uncertainFields: [],
        settings: { ...current.settings, currentLevel: suggestion.level },
      };
      return revalidateEntryCp(next, species, data.cpm);
    });
  }

  function switchEntryForm(entry: LibraryEntry, nextSpeciesId: string) {
    const species = byId.get(nextSpeciesId) ?? null;
    if (!species) return;
    onUpdateEntry(entry.id, (current) => {
      const next: LibraryEntry = {
        ...current,
        speciesId: species.id,
        settings: {
          ...current.settings,
          gender: copyGender(species, current.settings.gender),
        },
      };
      return revalidateEntryCp(next, species, data.cpm);
    });
  }

  function clearCoveredCp(entry: LibraryEntry) {
    onUpdateEntry(entry.id, (current) => {
      const remainingUncertain = (current.uncertainFields ?? []).filter(
        (f) => f.toLowerCase() !== 'cp',
      );
      return {
        ...current,
        cp: null,
        cpStatus: 'unverified',
        cpReason: undefined,
        suggestions: [],
        uncertainFields: remainingUncertain.length ? remainingUncertain : undefined,
        settings: {
          ...current.settings,
          currentLevel: undefined,
        },
      };
    });
    onNotify('Cleared covered CP warning and kept IVs.');
  }

  function saveInlineFix(entry: LibraryEntry, patch: LibraryEntryFixPatch) {
    const species = byId.get(patch.speciesId) ?? null;
    if (!species) return;
    onUpdateEntry(entry.id, (current) => {
      const next: LibraryEntry = {
        ...current,
        speciesId: species.id,
        ivs: patch.ivs,
        cp: patch.cp,
        flags: {
          ...current.flags,
          ...patch.flags,
        },
        uncertainFields: undefined,
        candidateIds:
          current.candidateIds && current.candidateIds.includes(species.id)
            ? current.candidateIds
            : undefined,
        settings: {
          ...current.settings,
          gender: copyGender(species, current.settings.gender),
          currentLevel: patch.cp === null ? undefined : current.settings.currentLevel,
        },
      };
      return revalidateEntryCp(next, species, data.cpm);
    });
    onNotify(`Updated ${species.name}.`);
  }

  function setEntryTriage(entry: LibraryEntry, status: TriageStatus) {
    onUpdateEntry(entry.id, (current) => ({
      ...current,
      triage: current.triage === status ? 'undecided' : status,
      flags: {
        ...current.flags,
        ordinaryExtra: status === 'transfer' ? true : current.flags.ordinaryExtra,
      },
    }));
  }

  async function copyTransferSearch() {
    const transferTagged = saved.filter((e) => e.triage === 'transfer');
    const selectedEntries = saved.filter((e) => activeSelected.has(e.id));
    const outrankedEntries = saved.filter((e) => comparisons.get(e.id)?.isFullyOutranked);
    const pool = transferTagged.length
      ? transferTagged
      : selectedEntries.length
        ? selectedEntries
        : outrankedEntries;
    if (!pool.length) {
      onNotify('Tag Pokémon as Transfer (or select entries) first to generate a GO search string.');
      return;
    }
    const query = buildPokemonGoSearchString(pool, byId, 'transfer', {
      keepXxl: Boolean(settings.keepXxl),
    });
    if (!query) {
      onNotify(
        settings.keepXxl
          ? 'All chosen copies are protected (Shiny, Shadow, 4*, Costume, or XXL).'
          : 'All chosen copies are protected (Shiny, Shadow, 4*, or Costume).',
      );
      return;
    }
    try {
      await navigator.clipboard.writeText(query);
      onNotify(`Copied Pokémon GO transfer search (${pool.length} copies): ${query}`);
    } catch {
      onNotify(`Transfer search string: ${query}`);
    }
  }

  function handleDownloadBackup() {
    downloadText(
      `pkm-eva-backup-${new Date().toISOString().slice(0, 10)}.json`,
      exportLibraryJson(saved),
      'application/json',
    );
    onMarkBackedUp();
    onNotify(`Saved local backup (${saved.length} Pokémon).`);
  }

  function applyPendingRestore(mode: 'merge' | 'replace') {
    if (!pendingRestore) return;
    const { entries } = pendingRestore;
    setPendingRestore(null);
    const { added, skippedDuplicates } = onRestoreBackup(entries, mode);
    if (mode === 'replace') {
      onNotify(`Replaced library with ${added} Pokémon from backup.`);
    } else if (added === 0) {
      onNotify(`All ${entries.length} Pokémon from this backup are already in your library.`);
    } else {
      onNotify(
        `Loaded ${added} Pokémon from backup${skippedDuplicates ? ` (${skippedDuplicates} already in library)` : ''}.`,
      );
    }
  }

  async function handleImportJson(file: File) {
    try {
      const text = await file.text();
      const imported = parseLibraryImportJson(text);
      if (saved.length === 0) {
        const { added } = onRestoreBackup(imported, 'merge');
        onNotify(`Restored ${added} Pokémon from backup.`);
      } else {
        setPendingRestore({ fileName: file.name || 'backup.json', entries: imported });
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not load backup file.');
    }
  }

  const needsBackup =
    saved.length > 0 && (!backupMeta.lastBackupAt || backupMeta.unsavedChanges > 0);

  return (
    <section className="saved-panel page-panel">
      <input
        ref={importRef}
        type="file"
        accept="application/json,.json"
        className="sr-only"
        aria-label="Load library backup JSON"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleImportJson(file);
          e.target.value = '';
        }}
      />

      <span className="eyebrow">YOUR POKÉMON LIBRARY</span>
      <h1>Worth a second look.</h1>
      <p className="intro">
        One local library for saved assessments and scanned box sweeps. Everything recalculates
        against the current snapshot and stays on this device.
      </p>

      <div className="library-import-box">
        <AppraisalScanner
          data={data}
          settings={settings}
          mode="library"
          onAddToLibrary={onAddToLibrary}
        />
      </div>

      {undoLabel && (
        <div className="library-undo-banner" role="status">
          <span>{undoLabel}</span>
          <button type="button" className="library-btn" onClick={onUndo}>
            Undo
          </button>
        </div>
      )}

      {!saved.length ? (
        <div className="empty-state">
          <Icon name="save" size={32} />
          <h2>A home for your keepers.</h2>
          <p>
            Import a screen recording above, reload a local backup file, or save an assessment to
            build your keep/transfer library.
          </p>
          <div className="empty-state-actions">
            <button type="button" onClick={onAssess}>
              Assess a Pokémon <Icon name="arrow" size={16} />
            </button>
            <button
              type="button"
              className="library-btn"
              onClick={() => importRef.current?.click()}
            >
              Load backup (.json)
            </button>
          </div>
        </div>
      ) : (
        <>
          <div
            className={`library-backup-bar ${needsBackup ? 'needs-backup' : 'compact'}`}
            role="region"
            aria-label="Local library backup"
          >
            <div className="library-backup-copy">
              <strong>Local backup</strong>
              <span>
                {!backupMeta.lastBackupAt
                  ? `${saved.length} Pokémon stored only on this device.`
                  : backupMeta.unsavedChanges > 0
                    ? `${backupMeta.unsavedChanges} unsaved ${backupMeta.unsavedChanges === 1 ? 'change' : 'changes'} (last backup ${formatBackupDate(backupMeta.lastBackupAt)}).`
                    : `Backed up ${formatBackupDate(backupMeta.lastBackupAt)} · ${saved.length} Pokémon.`}
              </span>
            </div>
            <div className="library-backup-actions">
              <button
                type="button"
                className={`library-btn ${needsBackup ? 'primary' : ''}`}
                onClick={handleDownloadBackup}
              >
                Back up (.json)
              </button>
              <button
                type="button"
                className="library-btn"
                onClick={() => importRef.current?.click()}
              >
                Load backup
              </button>
            </div>
            {pendingRestore && (
              <div
                className="library-restore-prompt"
                role="region"
                aria-label="Choose backup load mode"
              >
                <span>
                  Loaded <strong>{pendingRestore.fileName}</strong> ({pendingRestore.entries.length}{' '}
                  Pokémon):
                </span>
                <div className="library-backup-actions">
                  <button
                    type="button"
                    className="library-btn primary"
                    onClick={() => applyPendingRestore('merge')}
                  >
                    Merge with current ({saved.length})
                  </button>
                  <button
                    type="button"
                    className="library-btn danger"
                    onClick={() => applyPendingRestore('replace')}
                  >
                    Replace current
                  </button>
                  <button
                    type="button"
                    className="library-btn"
                    onClick={() => setPendingRestore(null)}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="library-toolbar">
            <div className="library-filter-pills" role="group" aria-label="Filter library">
              {(
                [
                  ['All', 'All'],
                  ['Keep', 'Keep'],
                  ['NeedsFix', 'Needs Fix'],
                  ['Trade', 'Trade'],
                  ['Review', 'Review'],
                  ['Transfer', 'Transfer'],
                  ['Outranked', 'Outranked'],
                ] as const
              )
                .filter(([key]) => key === 'All' || filter === key || tabCounts[key] > 0)
                .map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={filter === key}
                    className={filter === key ? 'active' : ''}
                    onClick={() => setFilter(key)}
                  >
                    {label} <span>{tabCounts[key]}</span>
                  </button>
                ))}
            </div>

            <div className="library-search-row">
              <label className="sr-only" htmlFor="library-search">
                Filter library by species
              </label>
              <input
                id="library-search"
                type="search"
                value={search}
                placeholder="Search species or # in library…"
                onChange={(e) => setSearch(e.target.value)}
              />
              <label className="sr-only" htmlFor="library-role">
                Filter by battle role
              </label>
              <select
                id="library-role"
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value)}
              >
                <option value="All">All roles</option>
                <option value="GL">Great League</option>
                <option value="UL">Ultra League</option>
                <option value="ML">Master League</option>
                <option value="Raid">Raids</option>
                <option value="Max">Max Battles</option>
                <option value="Gym">Gym Defense</option>
              </select>
              <label className="sr-only" htmlFor="library-sort">
                Sort library review order
              </label>
              <select
                id="library-sort"
                value={sortOrder}
                onChange={(e) => handleSortChange(e.target.value as LibrarySortOrder)}
              >
                <option value="flagged">Flagged first</option>
                <option value="dex">Pokémon #</option>
                <option value="frame">Frame #</option>
                <option value="newest">Newest</option>
                <option value="verdict">Verdict</option>
                <option value="special">Special flags</option>
                <option value="iv-desc">Highest IV%</option>
                <option value="species">A–Z</option>
              </select>
            </div>

            <div className="library-pref-row">
              <label className="library-xxl-toggle">
                <input
                  type="checkbox"
                  checked={Boolean(settings.keepXxl)}
                  onChange={(e) => onToggleKeepXxl(e.target.checked)}
                />
                <span>
                  Keep XXL
                  <small>Showcase keep · skip Outranked</small>
                </span>
              </label>
            </div>

            <div className="library-actions-bar">
              <div className="library-select-actions">
                <button
                  type="button"
                  className="library-btn"
                  disabled={!visible.length}
                  onClick={toggleSelectAllVisible}
                >
                  {allVisibleSelected
                    ? `Deselect all (${visible.length})`
                    : `Select all (${visible.length})`}
                </button>
                {activeSelected.size > 0 && (
                  <button type="button" className="library-btn danger" onClick={deleteSelected}>
                    Delete selected ({activeSelected.size})
                  </button>
                )}
              </div>

              <div className="library-export-actions">
                <button
                  type="button"
                  className="library-btn"
                  onClick={() => void copyTransferSearch()}
                >
                  Copy GO Search
                </button>
                <button
                  type="button"
                  className="library-btn"
                  onClick={() =>
                    downloadText(
                      `pkm-eva-library-${new Date().toISOString().slice(0, 10)}.csv`,
                      exportLibraryCsv(saved, evaluated, comparisons, byId),
                      'text/csv;charset=utf-8',
                    )
                  }
                >
                  Export CSV
                </button>
              </div>
            </div>

            {evaluating && (
              <p className="small-note" role="status">
                Evaluating IV ranks across your library…
              </p>
            )}
          </div>

          {!visible.length ? (
            <div className="empty-state">
              <Icon name="search" size={28} />
              <h2>No matching Pokémon in your library.</h2>
              <p>Try clearing the filter or search query.</p>
              <button
                type="button"
                onClick={() => {
                  setFilter('All');
                  setRoleFilter('All');
                  setSearch('');
                }}
              >
                Show all ({saved.length})
              </button>
            </div>
          ) : (
            <div className="saved-grid">
              {visible.map((s) => (
                <LibraryCard
                  key={s.id}
                  entry={s}
                  species={byId.get(s.speciesId)}
                  speciesList={data.species}
                  byId={byId}
                  catalogVersion={data.version}
                  evalItem={evaluated.get(s.id)}
                  comp={comparisons.get(s.id)}
                  isSelected={activeSelected.has(s.id)}
                  onToggleSelect={toggleSelect}
                  onSwitchForm={switchEntryForm}
                  onApplySuggestion={applyInlineSuggestion}
                  onClearCoveredCp={clearCoveredCp}
                  onSaveFix={saveInlineFix}
                  onSetTriage={setEntryTriage}
                  onOpen={onOpen}
                  onRemove={onRemove}
                />
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
