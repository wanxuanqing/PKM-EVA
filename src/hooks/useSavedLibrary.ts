import { useCallback, useEffect, useRef, useState } from 'react';
import {
  entryDedupeKey,
  MAX_LIBRARY_ENTRIES,
  sanitizeLibraryEntries,
  type LibraryEntry,
} from '../lib/library';
import { loadLocal, loadSavedLibrary, removeLocal, saveSavedLibrary } from '../lib/storage';

export function useSavedLibrary(onNotify: (message: string) => void) {
  const [initial] = useState<{ entries: LibraryEntry[]; hadLegacy: boolean }>(() => {
    const legacy = loadLocal<unknown>('saved', null);
    if (legacy !== null) {
      return { entries: sanitizeLibraryEntries(legacy), hadLegacy: true };
    }
    return { entries: [], hadLegacy: false };
  });
  const [saved, setSaved] = useState<LibraryEntry[]>(initial.entries);
  const savedRef = useRef<LibraryEntry[]>(initial.entries);
  const userMutatedRef = useRef(false);

  useEffect(() => {
    savedRef.current = saved;
  }, [saved]);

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

  const addEntry = useCallback(
    (entry: LibraryEntry) => {
      const next = [entry, ...savedRef.current].slice(0, MAX_LIBRARY_ENTRIES);
      persist(next, 'Device storage is unavailable. This assessment could not be saved.');
      onNotify('Assessment saved on this device.');
    },
    [onNotify, persist],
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
      persist(next, 'Device storage is unavailable. Could not add to library.');
      if (!options?.silent) {
        onNotify(
          `Added ${unique.length} Pokémon to your library${skippedDuplicates ? ` (${skippedDuplicates} duplicate skipped)` : ''}.`,
        );
      }
      return { added: unique.length, skippedDuplicates };
    },
    [onNotify, persist],
  );

  const updateEntry = useCallback(
    (id: string, updater: (entry: LibraryEntry) => LibraryEntry) => {
      const next = savedRef.current.map((e) => (e.id === id ? updater(e) : e));
      persist(next, 'Could not update device storage.');
    },
    [persist],
  );

  const removeEntry = useCallback(
    (id: string) => {
      const next = savedRef.current.filter((x) => x.id !== id);
      persist(next, 'Could not update device storage.');
    },
    [persist],
  );

  const removeBulk = useCallback(
    (ids: string[]) => {
      const drop = new Set(ids);
      const next = savedRef.current.filter((x) => !drop.has(x.id));
      persist(next, 'Could not update device storage.');
      onNotify(`Deleted ${ids.length} Pokémon from your library.`);
    },
    [onNotify, persist],
  );

  return { saved, addEntry, addBatch, updateEntry, removeEntry, removeBulk };
}
