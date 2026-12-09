import { useEffect, useMemo, useRef, useState } from 'react';
import type { Catalog, IVResult, Species } from '../types';
import { effectiveMax } from '../lib/calculator';
import {
  buildEntryOptions,
  compareLibraryCopies,
  evaluateLibraryEntry,
  type EvaluatedLibraryEntry,
  type LibraryComparison,
  type LibraryEntry,
} from '../lib/library';
import { postEvaluator, subscribeEvaluator } from '../worker/client';
import type { LibraryBatchItem } from '../worker/evaluator.worker';

export function useLibraryEvaluator({
  entries,
  data,
  byId,
  active,
  keepXxl = false,
}: {
  entries: LibraryEntry[];
  data: Catalog;
  byId: Map<string, Species>;
  active: boolean;
  keepXxl?: boolean;
}) {
  const [calcsByEntry, setCalcsByEntry] = useState<Record<string, Record<string, IVResult>>>({});
  const [completedKey, setCompletedKey] = useState('');
  const serial = useRef(0);
  const activeKeyRef = useRef('');

  const plan = useMemo(() => {
    if (!active || !entries.length) {
      return {
        items: [] as LibraryBatchItem[],
        instant: {} as Record<string, Record<string, IVResult>>,
        key: '',
      };
    }
    const items: LibraryBatchItem[] = [];
    const instant: Record<string, Record<string, IVResult>> = {};
    for (const entry of entries) {
      const { options } = buildEntryOptions(entry, byId, data);
      const pvp = options.filter((o) => ['GL', 'UL', 'ML'].includes(o.role) && o.species.baseStats);
      if (!pvp.length) {
        instant[entry.id] = {};
        continue;
      }
      items.push({
        entryId: entry.id,
        ivs: entry.ivs,
        currentLevel: entry.settings.currentLevel,
        targets: pvp.map((o) => ({
          key: o.key,
          speciesId: o.species.id,
          calculation: {
            base: o.species.baseStats!,
            league: o.role as 'GL' | 'UL' | 'ML',
            maxLevel: effectiveMax(entry.settings.maxLevel, entry.settings.bestBuddy),
            minLevel: o.species.minLevel,
            floor: entry.settings.floor,
            eligible: o.species.eligible[o.role as 'GL' | 'UL' | 'ML'],
            cpm: data.cpm,
          },
        })),
      });
    }
    const key = items.length
      ? `${data.version}:${items.map((i) => `${i.entryId}:${i.ivs.join('/')}:${i.currentLevel ?? ''}:${i.targets.map((t) => t.key).join(',')}`).join('|')}`
      : '';
    return { items, instant, key };
  }, [entries, data, byId, active]);

  useEffect(() => {
    if (!active) return;
    return subscribeEvaluator(
      'library',
      (res) => {
        if (res.id !== serial.current) return;
        setCalcsByEntry((prev) => ({ ...prev, ...res.results }));
        if (res.done) setCompletedKey(activeKeyRef.current);
      },
      () => setCompletedKey(activeKeyRef.current),
    );
  }, [active]);

  useEffect(() => {
    if (!plan.key) return;
    const requestId = ++serial.current;
    activeKeyRef.current = plan.key;
    postEvaluator({
      kind: 'library',
      id: requestId,
      version: data.version,
      items: plan.items,
    });
  }, [plan.key, plan.items, data.version]);

  const evaluated = useMemo(() => {
    const map = new Map<string, EvaluatedLibraryEntry>();
    for (const entry of entries) {
      const result = calcsByEntry[entry.id] ?? plan.instant[entry.id];
      const hasResult = result !== undefined;
      map.set(entry.id, evaluateLibraryEntry(entry, byId, data, result, hasResult, { keepXxl }));
    }
    return map;
  }, [entries, byId, data, calcsByEntry, plan.instant, keepXxl]);

  const comparisons = useMemo<Map<string, LibraryComparison>>(
    () => compareLibraryCopies(entries, evaluated, { keepXxl }),
    [entries, evaluated, keepXxl],
  );

  const busy = Boolean(plan.key) && completedKey !== plan.key;
  return { evaluated, comparisons, busy };
}
