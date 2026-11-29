import { useEffect, useMemo, useRef, useState } from 'react';
import { effectiveMax } from '../lib/calculator';
import type { Catalog, IVResult, IVs, Option, Settings } from '../types';
import type { CalculationRequest, CalculationResponse } from '../worker/calculator.worker';

type WorkerResolution = {
  key: string;
  results: Record<string, IVResult>;
  error: string;
};

export function useCalculatorWorker({
  data,
  ivs,
  valid,
  baseOptions,
  settings,
  currentLevel,
}: {
  data: Catalog;
  ivs: IVs | null;
  valid: boolean;
  baseOptions: Option[];
  settings: Settings;
  currentLevel: string;
}) {
  const [resolved, setResolved] = useState<WorkerResolution>({ key: '', results: {}, error: '' });
  const worker = useRef<Worker | null>(null);
  const serial = useRef(0);
  const activeKeyRef = useRef('');

  const pvp = useMemo(
    () =>
      ivs && valid
        ? baseOptions.filter((o) => ['GL', 'UL', 'ML'].includes(o.role) && o.species.baseStats)
        : [],
    [ivs, valid, baseOptions],
  );

  const requestKey = useMemo(
    () =>
      pvp.length && ivs
        ? JSON.stringify([
            data.version,
            ivs,
            currentLevel,
            settings.maxLevel,
            settings.bestBuddy,
            settings.floor,
            pvp.map((o) => o.key),
          ])
        : '',
    [data.version, ivs, currentLevel, settings.maxLevel, settings.bestBuddy, settings.floor, pvp],
  );

  useEffect(() => {
    const w = new Worker(new URL('../worker/calculator.worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.current = w;
    w.onmessage = (event: MessageEvent<CalculationResponse>) => {
      if (event.data.id !== serial.current) return;
      setResolved({
        key: activeKeyRef.current,
        results: event.data.results ?? {},
        error: event.data.error ?? '',
      });
    };
    w.onerror = () => {
      setResolved({
        key: activeKeyRef.current,
        results: {},
        error: 'The calculator could not start. Reload the app to try again.',
      });
    };
    return () => w.terminate();
  }, []);

  useEffect(() => {
    const requestId = ++serial.current;
    activeKeyRef.current = requestKey;
    if (!requestKey || !ivs) return;
    const request: CalculationRequest = {
      id: requestId,
      version: data.version,
      ivs,
      currentLevel: currentLevel === '' ? undefined : Number(currentLevel),
      targets: pvp.map((o) => ({
        key: o.key,
        speciesId: o.species.id,
        calculation: {
          base: o.species.baseStats!,
          league: o.role as 'GL' | 'UL' | 'ML',
          maxLevel: effectiveMax(settings.maxLevel, settings.bestBuddy),
          minLevel: o.species.minLevel,
          floor: settings.floor,
          eligible: o.species.eligible[o.role as 'GL' | 'UL' | 'ML'],
          cpm: data.cpm,
        },
      })),
    };
    worker.current?.postMessage(request);
  }, [requestKey, ivs, pvp, data, settings, currentLevel]);

  const isCurrent = Boolean(requestKey) && resolved.key === requestKey;
  return {
    calculations: isCurrent ? resolved.results : {},
    busy: Boolean(requestKey) && !isCurrent,
    error: isCurrent ? resolved.error : '',
  };
}
