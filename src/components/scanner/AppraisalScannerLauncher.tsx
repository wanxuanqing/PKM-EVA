import { lazy, Suspense, useCallback, useState } from 'react';
import type { Catalog, Settings } from '../../types';
import type { LibraryEntry } from '../../lib/library';
import { useImagePaste } from '../../hooks/useImagePaste';
import { Icon } from '../Icon';
import type { ScannedApplyPayload } from './scannerHelpers';

const LazyAppraisalScanner = lazy(() =>
  import('../AppraisalScanner').then((m) => ({ default: m.AppraisalScanner })),
);

export function AppraisalScannerLauncher({
  data,
  settings,
  onApply,
  onAddToLibrary,
}: {
  data: Catalog;
  settings: Settings;
  onApply?: (payload: ScannedApplyPayload) => void;
  onAddToLibrary?: (
    entries: LibraryEntry[],
    options?: { silent?: boolean },
  ) => { added: number; skippedDuplicates: number };
}) {
  const [activated, setActivated] = useState(false);
  const [pastedFiles, setPastedFiles] = useState<File[] | undefined>(undefined);

  const handlePaste = useCallback((files: File[]) => {
    setPastedFiles(files);
    setActivated(true);
  }, []);

  // Allow Ctrl/Cmd+V screenshot paste to wake up the lazy scanner seamlessly.
  useImagePaste(!activated, handlePaste);

  if (!activated) {
    return (
      <div className="scanner-wrap">
        <details
          className="scanner-details"
          onToggle={(e) => {
            if ((e.currentTarget as HTMLDetailsElement).open) {
              setActivated(true);
            }
          }}
        >
          <summary>
            <span>
              <Icon name="camera" size={17} /> Scan screenshot or recording
            </span>
            <Icon name="chevron" size={16} />
          </summary>
        </details>
      </div>
    );
  }

  return (
    <Suspense
      fallback={
        <div className="scanner-wrap">
          <div className="scanner-details scanner-loading" role="status">
            Loading scanner…
          </div>
        </div>
      }
    >
      <LazyAppraisalScanner
        data={data}
        settings={settings}
        mode="assess"
        defaultOpen
        initialFiles={pastedFiles}
        onApply={onApply}
        onAddToLibrary={onAddToLibrary}
      />
    </Suspense>
  );
}
