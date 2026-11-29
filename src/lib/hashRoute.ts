export type PageTab = 'assess' | 'top' | 'saved' | 'data';

export type HashRoute = {
  page: PageTab;
  speciesId?: string;
};

export function parseHashRoute(hash: string): HashRoute {
  const clean = hash.replace(/^#\/?/, '').trim();
  if (!clean || clean === 'assess') return { page: 'assess' };
  if (clean === 'top' || clean === 'saved' || clean === 'data') {
    return { page: clean };
  }
  if (clean.startsWith('assess/')) {
    const rawId = clean.slice('assess/'.length).trim();
    if (rawId) {
      try {
        return { page: 'assess', speciesId: decodeURIComponent(rawId) };
      } catch {
        return { page: 'assess' };
      }
    }
  }
  return { page: 'assess' };
}

export function formatHashRoute(
  page: PageTab,
  speciesId: string,
  defaultSpeciesId = 'duskull',
): string {
  if (page === 'assess') {
    return speciesId === defaultSpeciesId ? '' : `#assess/${encodeURIComponent(speciesId)}`;
  }
  return `#${page}`;
}
