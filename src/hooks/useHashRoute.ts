import { useEffect, useMemo, useRef, useState } from 'react';
import type { Species } from '../types';
import { formatHashRoute, parseHashRoute, type PageTab } from '../lib/hashRoute';

export function useHashRoute(byId: Map<string, Species>, defaultSpeciesId = 'duskull') {
  const initial = useMemo(() => parseHashRoute(window.location.hash), []);
  const [page, setPage] = useState<PageTab>(initial.page);
  const [selectedId, setSelectedId] = useState(() =>
    initial.speciesId && byId.has(initial.speciesId) ? initial.speciesId : defaultSpeciesId,
  );
  const didMountRef = useRef(false);
  const fromNavRef = useRef(false);

  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true;
      return;
    }
    if (fromNavRef.current) {
      fromNavRef.current = false;
      return;
    }
    const nextHash = formatHashRoute(page, selectedId, defaultSpeciesId);
    if (window.location.hash !== nextHash) {
      const nextUrl = nextHash || `${window.location.pathname}${window.location.search}`;
      window.history.pushState(null, '', nextUrl);
    }
  }, [page, selectedId, defaultSpeciesId]);

  useEffect(() => {
    const onNavigate = () => {
      const next = parseHashRoute(window.location.hash);
      fromNavRef.current = true;
      setPage(next.page);
      if (next.page === 'assess') {
        setSelectedId(
          next.speciesId && byId.has(next.speciesId) ? next.speciesId : defaultSpeciesId,
        );
      }
    };
    window.addEventListener('popstate', onNavigate);
    window.addEventListener('hashchange', onNavigate);
    return () => {
      window.removeEventListener('popstate', onNavigate);
      window.removeEventListener('hashchange', onNavigate);
    };
  }, [byId, defaultSpeciesId]);

  return { page, setPage, selectedId, setSelectedId };
}
