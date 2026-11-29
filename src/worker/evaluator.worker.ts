import { assessIVs, CALCULATOR_VERSION, distribution, type Calculation } from '../lib/calculator';
import { cache, cached, cachedTopIdeals, cacheTopIdeals } from '../lib/storage';
import type { Distribution, IVResult, IVs, League, RankedSpread, Species } from '../types';

export type TargetCalculation = {
  key: string;
  speciesId: string;
  calculation: Calculation;
};

export type AssessRequest = {
  kind: 'assess';
  id: number;
  version: string;
  ivs: IVs;
  currentLevel?: number;
  targets: TargetCalculation[];
};

export type AssessResponse = {
  kind: 'assess';
  id: number;
  results?: Record<string, IVResult>;
  error?: string;
};

export type LibraryBatchItem = {
  entryId: string;
  ivs: IVs;
  currentLevel?: number;
  targets: TargetCalculation[];
};

export type LibraryBatchRequest = {
  kind: 'library';
  id: number;
  version: string;
  items: LibraryBatchItem[];
};

export type LibraryBatchResponse = {
  kind: 'library';
  id: number;
  results: Record<string, Record<string, IVResult>>;
  done: boolean;
  error?: string;
};

export type TopRequest = {
  kind: 'top';
  id: number;
  version: string;
  league: League;
  species: Species[];
  cpm: number[];
};

export type TopResponse = { id: string; ideals?: RankedSpread[]; error?: string };

export type TopBatchResponse = {
  kind: 'top';
  id: number;
  league: League;
  batch: TopResponse[];
  done: boolean;
};

export type EvaluatorRequest = AssessRequest | LibraryBatchRequest | TopRequest;
export type EvaluatorResponse = AssessResponse | LibraryBatchResponse | TopBatchResponse;

const distMemory = new Map<string, Distribution>();
const topMemory = new Map<string, Record<string, TopResponse>>();
const latest: Record<EvaluatorRequest['kind'], number> = { assess: 0, library: 0, top: 0 };

async function getDistribution(
  version: string,
  target: TargetCalculation,
  isStale: () => boolean,
): Promise<Distribution | null> {
  const { cpm, ...settings } = target.calculation;
  const key = JSON.stringify([version, CALCULATOR_VERSION, target.speciesId, settings]);
  let dist = distMemory.get(key) ?? (await cached<Distribution>(key));
  if (isStale()) return null;
  if (!dist) {
    dist = distribution({ ...settings, cpm });
    void cache(key, dist);
  }
  distMemory.set(key, dist);
  if (distMemory.size > 64) distMemory.delete(distMemory.keys().next().value!);
  return dist;
}

async function handleAssess(request: AssessRequest) {
  const isStale = () => latest.assess !== request.id;
  try {
    const results: Record<string, IVResult> = {};
    for (const target of request.targets) {
      if (isStale()) return;
      const dist = await getDistribution(request.version, target, isStale);
      if (!dist) return;
      results[target.key] = assessIVs(target.calculation, request.ivs, dist, request.currentLevel);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    if (!isStale()) {
      self.postMessage({ kind: 'assess', id: request.id, results } satisfies AssessResponse);
    }
  } catch (error) {
    self.postMessage({
      kind: 'assess',
      id: request.id,
      error: error instanceof Error ? error.message : 'Calculation failed.',
    } satisfies AssessResponse);
  }
}

async function handleLibrary(request: LibraryBatchRequest) {
  const isStale = () => latest.library !== request.id;
  try {
    let pending: Record<string, Record<string, IVResult>> = {};
    let pendingCount = 0;

    const flush = (done: boolean) => {
      if (!pendingCount && !done) return;
      self.postMessage({
        kind: 'library',
        id: request.id,
        results: pending,
        done,
      } satisfies LibraryBatchResponse);
      pending = {};
      pendingCount = 0;
    };

    for (let i = 0; i < request.items.length; i++) {
      if (isStale()) return;
      const item = request.items[i];
      const entryResults: Record<string, IVResult> = {};
      for (const target of item.targets) {
        if (isStale()) return;
        const dist = await getDistribution(request.version, target, isStale);
        if (!dist) return;
        entryResults[target.key] = assessIVs(target.calculation, item.ivs, dist, item.currentLevel);
      }
      pending[item.entryId] = entryResults;
      pendingCount++;
      if (pendingCount >= 8) {
        flush(i === request.items.length - 1);
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }

    if (!isStale()) flush(true);
  } catch (error) {
    self.postMessage({
      kind: 'library',
      id: request.id,
      results: {},
      done: true,
      error: error instanceof Error ? error.message : 'Library batch evaluation failed.',
    } satisfies LibraryBatchResponse);
  }
}

async function handleTop(request: TopRequest) {
  const { id, version, league, species, cpm } = request;
  const isStale = () => latest.top !== id;
  const cacheKey = `${version}:${CALCULATOR_VERSION}:${league}`;
  const stored =
    topMemory.get(cacheKey) ?? (await cachedTopIdeals<Record<string, TopResponse>>(cacheKey));
  if (isStale()) return;
  if (stored && species.every((p) => p.id in stored)) {
    topMemory.set(cacheKey, stored);
    self.postMessage({
      kind: 'top',
      id,
      league,
      batch: species.map((p) => stored[p.id]),
      done: true,
    } satisfies TopBatchResponse);
    return;
  }
  const computed: Record<string, TopResponse> = { ...(stored ?? {}) };
  let pending: TopResponse[] = [];
  const flush = (done: boolean) => {
    if (!pending.length && !done) return;
    self.postMessage({ kind: 'top', id, league, batch: pending, done } satisfies TopBatchResponse);
    pending = [];
  };
  for (let i = 0; i < species.length; i++) {
    if (isStale()) return;
    const p = species[i];
    let entry = computed[p.id];
    if (!entry) {
      try {
        const ideals = distribution({
          base: p.baseStats!,
          league,
          cpm,
          maxLevel: 50,
          minLevel: p.minLevel,
          floor: 0,
          eligible: p.eligible[league],
        }).ideals;
        entry = { id: p.id, ideals };
      } catch {
        entry = { id: p.id, error: 'Ideal IV calculation unavailable.' };
      }
      computed[p.id] = entry;
    }
    pending.push(entry);
    if (pending.length >= 10) {
      flush(i === species.length - 1);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  if (isStale()) return;
  topMemory.set(cacheKey, computed);
  void cacheTopIdeals(cacheKey, computed);
  flush(true);
}

self.onmessage = (event: MessageEvent<EvaluatorRequest>) => {
  const request = event.data;
  latest[request.kind] = request.id;
  if (request.kind === 'assess') void handleAssess(request);
  else if (request.kind === 'library') void handleLibrary(request);
  else void handleTop(request);
};
