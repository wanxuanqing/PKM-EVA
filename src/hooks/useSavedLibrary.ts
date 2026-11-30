import { useCallback, useEffect, useRef, useState } from 'react';
import {
  entryDedupeKey,
  MAX_LIBRARY_ENTRIES,
  sanitizeLibraryEntries,
  type LibraryEntry,
} from '../lib/library';
import {
  loadLocal,
  loadSavedLibrary,
  removeLocal,
  saveLocal,
  saveSavedLibrary,
} from '../lib/storage';

export type LibraryBackupMeta = {
  lastBackupAt: string | null;
  backedUpCount: number;
  unsavedChanges: number;
};

const defaultBackupMeta: LibraryBackupMeta = {
  lastBackupAt: null,
  backedUpCount: 0,
  unsavedChanges: 0,
};

function loadBackupMeta(): LibraryBackupMeta {
  const raw = loadLocal<unknown>('libraryBackup', null);
  if (!raw || typeof raw !== 'object') return defaultBackupMeta;
  const r = raw as Partial<LibraryBackupMeta>;
  return {
    lastBackupAt: typeof r.lastBackupAt === 'string' ? r.lastBackupAt : null,
    backedUpCount:
      typeof r.backedUpCount === 'number' && Number.isFinite(r.backedUpCount)
        ? Math.max(0, Math.floor(r.backedUpCount))
        : 0,
    unsavedChanges:
      typeof r.unsavedChanges === 'number' && Number.isFinite(r.unsavedChanges)
        ? Math.max(0, Math.floor(r.unsavedChanges))
        : 0,
  };
}

export function useSavedLibrary(onNotify: (message: string) => void) {
  const [initial] = useState<{ entries: LibraryEntry[]; hadLegacy: boolean }>(() => {
    const legacy = loadLocal<unknown>('saved', null);
    if (legacy !== null) {
      return { entries: sanitizeLibraryEntries(legacy), hadLegacy: true };
    }
    return { entries: [], hadLegacy: false };
  });
  const [saved, setSaved] = useState<LibraryEntry[]>(initial.entries);
  const [backupMeta, setBackupMeta] = useState<LibraryBackupMeta>(() => loadBackupMeta());
  const [undoState, setUndoState] = useState<{ label: string; snapshot: LibraryEntry[] } | null>(
    null,
  );
  const savedRef = useRef<LibraryEntry[]>(initial.entries);
  const userMutatedRef = useRef(false);

  useEffect(() => {
    savedRef.current = saved;
  }, [saved]);

  const updateBackupMeta = useCallback(
    (updater: (prev: LibraryBackupMeta) => LibraryBackupMeta) => {
      setBackupMeta((prev) => {
        const next = updater(prev);
        saveLocal('libraryBackup', next);
        return next;
      });
    },
    [],
  );

  // Hydrate from IndexedDB, or migrate legacy localStorage entries once.
  useEffect(() => {
    let live = true;
    if (initial.hadLegacy) {
      void saveSavedLibrary(initial.entries).then((ok) => {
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
      if (!userMutatedRef.current) {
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
  }, [initial]);

  const persist = useCallback(
    (next: LibraryEntry[], errorMessage: string) => {
      userMutatedRef.current = true;
      savedRef.current = next;
      setSaved(next);
      void saveSavedLibrary(next).then((ok) => {
        if (!ok) onNotify(errorMessage);
      });
    },
    [onNotify],
  );

  const markBackedUp = useCallback(() => {
    const count = savedRef.current.length;
    updateBackupMeta(() => ({
      lastBackupAt: new Date().toISOString(),
      backedUpCount: count,
      unsavedChanges: 0,
    }));
  }, [updateBackupMeta]);

  const addEntry = useCallback(
    (entry: LibraryEntry) => {
      const next = [entry, ...savedRef.current].slice(0, MAX_LIBRARY_ENTRIES);
      setUndoState(null);
      persist(next, 'Device storage is unavailable. This assessment could not be saved.');
      updateBackupMeta((prev) => ({ ...prev, unsavedChanges: prev.unsavedChanges + 1 }));
      onNotify('Assessment saved on this device.');
    },
    [onNotify, persist, updateBackupMeta],
  );

  const addBatch = useCallback(
    (
      incoming: LibraryEntry[],
      options?: { silent?: boolean },
    ): { added: number; skippedDuplicates: number } => {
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
          onNotify('All scanned Pokémon are already in your library.');
        }
        return { added: 0, skippedDuplicates };
      }
      const next = [...unique, ...current].slice(0, MAX_LIBRARY_ENTRIES);
      setUndoState(null);
      persist(next, 'Device storage is unavailable. Could not add to library.');
      updateBackupMeta((prev) => ({
        ...prev,
        unsavedChanges: prev.unsavedChanges + unique.length,
      }));
      if (!options?.silent) {
        onNotify(
          `Added ${unique.length} Pokémon to your library${skippedDuplicates ? ` (${skippedDuplicates} duplicate skipped)` : ''}.`,
        );
      }
      return { added: unique.length, skippedDuplicates };
    },
    [onNotify, persist, updateBackupMeta],
  );

  const restoreFromBackup = useCallback(
    (
      incoming: LibraryEntry[],
      mode: 'merge' | 'replace' = 'merge',
    ): { added: number; skippedDuplicates: number; total: number } => {
      const current = savedRef.current;
      if (mode === 'replace') {
        const seenIds = new Set<string>();
        const seenKeys = new Set<string>();
        const clean: LibraryEntry[] = [];
        let skippedDuplicates = 0;
        for (const entry of incoming) {
          const key = entryDedupeKey(entry);
          if (seenIds.has(entry.id) || seenKeys.has(key)) {
            skippedDuplicates++;
            continue;
          }
          seenIds.add(entry.id);
          seenKeys.add(key);
          clean.push(entry);
        }
        const next = clean.slice(0, MAX_LIBRARY_ENTRIES);
        if (current.length) {
          setUndoState({
            label: `Replaced library with ${next.length} Pokémon from backup.`,
            snapshot: current,
          });
        } else {
          setUndoState(null);
        }
        persist(next, 'Device storage is unavailable. Could not restore backup.');
        updateBackupMeta(() => ({
          lastBackupAt: new Date().toISOString(),
          backedUpCount: next.length,
          unsavedChanges: 0,
        }));
        return { added: next.length, skippedDuplicates, total: next.length };
      }

      const wasEmpty = current.length === 0;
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
        return { added: 0, skippedDuplicates, total: current.length };
      }
      const next = [...unique, ...current].slice(0, MAX_LIBRARY_ENTRIES);
      setUndoState(null);
      persist(next, 'Device storage is unavailable. Could not load backup.');
      if (wasEmpty) {
        updateBackupMeta(() => ({
          lastBackupAt: new Date().toISOString(),
          backedUpCount: next.length,
          unsavedChanges: 0,
        }));
      } else {
        updateBackupMeta((prev) => ({
          ...prev,
          unsavedChanges: prev.unsavedChanges + unique.length,
        }));
      }
      return { added: unique.length, skippedDuplicates, total: next.length };
    },
    [persist, updateBackupMeta],
  );

  const updateEntry = useCallback(
    (id: string, updater: (entry: LibraryEntry) => LibraryEntry) => {
      const next = savedRef.current.map((e) => (e.id === id ? updater(e) : e));
      persist(next, 'Could not update device storage.');
      updateBackupMeta((prev) => ({ ...prev, unsavedChanges: prev.unsavedChanges + 1 }));
    },
    [persist, updateBackupMeta],
  );

  const removeEntry = useCallback(
    (id: string) => {
      const current = savedRef.current;
      const next = current.filter((x) => x.id !== id);
      if (next.length !== current.length) {
        setUndoState({ label: 'Deleted 1 Pokémon from your library.', snapshot: current });
      }
      persist(next, 'Could not update device storage.');
      updateBackupMeta((prev) => ({ ...prev, unsavedChanges: prev.unsavedChanges + 1 }));
    },
    [persist, updateBackupMeta],
  );

  const removeBulk = useCallback(
    (ids: string[]) => {
      const current = savedRef.current;
      const drop = new Set(ids);
      const next = current.filter((x) => !drop.has(x.id));
      const deleted = current.length - next.length;
      if (deleted > 0) {
        setUndoState({
          label: `Deleted ${deleted} Pokémon from your library.`,
          snapshot: current,
        });
      }
      persist(next, 'Could not update device storage.');
      updateBackupMeta((prev) => ({ ...prev, unsavedChanges: prev.unsavedChanges + deleted }));
      onNotify(`Deleted ${ids.length} Pokémon from your library.`);
    },
    [onNotify, persist, updateBackupMeta],
  );

  const undoLastChange = useCallback(() => {
    if (!undoState) return;
    const restored = undoState.snapshot;
    setUndoState(null);
    persist(restored, 'Could not restore previous library state.');
    onNotify(`Restored ${restored.length} Pokémon.`);
  }, [onNotify, persist, undoState]);

  return {
    saved,
    backupMeta,
    undoLabel: undoState?.label ?? null,
    addEntry,
    addBatch,
    restoreFromBackup,
    markBackedUp,
    updateEntry,
    removeEntry,
    removeBulk,
    undoLastChange,
  };
}
