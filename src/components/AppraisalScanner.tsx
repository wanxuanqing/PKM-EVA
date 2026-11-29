import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { Catalog, Settings, Species } from '../types';
import type {
  AppraisalReading,
  ScanAppraisalResponse,
  ScanFrameInput,
} from '../lib/appraisalTypes';
import {
  matchAppraisalSpecies,
  verifyAppraisalStats,
  type IVSuggestion,
} from '../lib/appraisalVerify';
import {
  extractMediaFiles,
  frameToBase64,
  type ExtractProgress,
  type VideoSensitivity,
} from '../lib/frameExtract';
import type { LibraryEntry } from '../lib/library';
import { Icon } from './Icon';
import { ScannerPreview } from './scanner/ScannerPreview';
import { ScanReviewCard } from './scanner/ScanReviewCard';
import {
  isImageFile,
  isVideoFile,
  makeSourceId,
  readingIvs,
  toLibraryEntry,
  type PreviewFrame,
  type QueuedSource,
  type ScannedApplyPayload,
  type ScannedItem,
} from './scanner/scannerHelpers';

export type { ScannedApplyPayload };

const CHUNK_SIZE = 4;

export function AppraisalScanner({
  data,
  settings,
  mode = 'assess',
  defaultOpen,
  initialFiles,
  onApply,
  onAddToLibrary,
}: {
  data: Catalog;
  settings: Settings;
  mode?: 'assess' | 'library';
  defaultOpen?: boolean;
  initialFiles?: File[];
  onApply?: (payload: ScannedApplyPayload) => void;
  onAddToLibrary?: (
    entries: LibraryEntry[],
    options?: { silent?: boolean },
  ) => { added: number; skippedDuplicates: number };
}) {
  const id = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const extractAbortRef = useRef<AbortController | null>(null);
  const scanAbortRef = useRef<AbortController | null>(null);
  const consumedInitialRef = useRef(false);
  const [open, setOpen] = useState(defaultOpen ?? mode === 'library');
  const [cropStatusBar, setCropStatusBar] = useState(true);
  const [appraisalOnly, setAppraisalOnly] = useState(true);
  const [sensitivity, setSensitivity] = useState<VideoSensitivity>('balanced');
  const [sources, setSources] = useState<QueuedSource[]>([]);
  const [frames, setFrames] = useState<PreviewFrame[]>([]);
  const [extracting, setExtracting] = useState(false);
  const [extractProgress, setExtractProgress] = useState<ExtractProgress | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState('');
  const [statusNote, setStatusNote] = useState('');
  const [scannedItems, setScannedItems] = useState<ScannedItem[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);

  const applyItemToAssess = useCallback(
    (item: ScannedItem) => {
      if (!onApply || !item.selectedSpecies) return;
      onApply({
        species: item.selectedSpecies,
        ivs: item.appliedIvs,
        currentLevel: item.verification.inferredLevel,
        gender: item.reading.gender,
        flags: {
          shiny: item.reading.isShiny,
          costume: item.reading.isCostume,
          maxBattle: item.reading.isMaxBattle,
          alreadyTraded: item.reading.isTraded,
        },
      });
    },
    [onApply],
  );

  const runExtraction = useCallback(
    async (
      targetSources: QueuedSource[],
      options: {
        crop: boolean;
        density: VideoSensitivity;
        appraisalFilter: boolean;
        replaceAll: boolean;
      },
    ) => {
      if (!targetSources.length) return;
      extractAbortRef.current?.abort();
      const controller = new AbortController();
      extractAbortRef.current = controller;
      setExtracting(true);
      setError('');
      setStatusNote('');
      setExtractProgress(null);

      try {
        const extracted: PreviewFrame[] = [];
        for (const src of targetSources) {
          const srcFrames = await extractMediaFiles([src.file], {
            cropTopStatusBar: options.crop,
            sensitivity: options.density,
            appraisalOnly: options.appraisalFilter,
            signal: controller.signal,
            onProgress: (p) => setExtractProgress(p),
          });
          for (const frame of srcFrames) {
            extracted.push({ ...frame, sourceId: src.sourceId });
          }
        }
        if (controller.signal.aborted) return;
        setFrames((prev) => (options.replaceAll ? extracted : [...prev, ...extracted]));
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Could not read the selected media.');
      } finally {
        if (extractAbortRef.current === controller) {
          setExtracting(false);
          setExtractProgress(null);
        }
      }
    },
    [],
  );

  const addFiles = useCallback(
    async (incoming: File[]) => {
      const valid = incoming.filter((f) => isImageFile(f) || isVideoFile(f));
      if (!valid.length) {
        setError('Choose a Pokémon GO appraisal screenshot (image) or screen recording (video).');
        return;
      }
      setOpen(true);
      setScannedItems([]);
      setStatusNote('');
      const queued: QueuedSource[] = valid.map((file) => ({
        sourceId: makeSourceId(),
        file,
        kind: isVideoFile(file) ? 'video' : 'image',
      }));
      setSources((prev) => [...prev, ...queued]);
      await runExtraction(queued, {
        crop: cropStatusBar,
        density: sensitivity,
        appraisalFilter: appraisalOnly,
        replaceAll: false,
      });
    },
    [appraisalOnly, cropStatusBar, runExtraction, sensitivity],
  );

  useEffect(() => {
    if (!initialFiles?.length || consumedInitialRef.current) return;
    consumedInitialRef.current = true;
    void addFiles(initialFiles);
  }, [initialFiles, addFiles]);

  // Window paste support (Ctrl/Cmd+V screenshots anywhere while this scanner is mounted)
  useEffect(() => {
    const onWindowPaste = (event: ClipboardEvent) => {
      const items = event.clipboardData?.items;
      if (!items) return;
      const imageFiles: File[] = [];
      for (const item of items) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) imageFiles.push(file);
        }
      }
      if (!imageFiles.length) return;
      event.preventDefault();
      void addFiles(imageFiles);
    };
    window.addEventListener('paste', onWindowPaste);
    return () => window.removeEventListener('paste', onWindowPaste);
  }, [addFiles]);

  useEffect(() => {
    return () => {
      extractAbortRef.current?.abort();
      scanAbortRef.current?.abort();
    };
  }, []);

  async function handleCropToggle(nextCrop: boolean) {
    setCropStatusBar(nextCrop);
    if (sources.length) {
      await runExtraction(sources, {
        crop: nextCrop,
        density: sensitivity,
        appraisalFilter: appraisalOnly,
        replaceAll: true,
      });
    }
  }

  async function handleAppraisalOnlyToggle(nextFilter: boolean) {
    setAppraisalOnly(nextFilter);
    if (sources.some((s) => s.kind === 'video')) {
      await runExtraction(sources, {
        crop: cropStatusBar,
        density: sensitivity,
        appraisalFilter: nextFilter,
        replaceAll: true,
      });
    }
  }

  async function handleSensitivityChange(nextDensity: VideoSensitivity) {
    setSensitivity(nextDensity);
    if (sources.some((s) => s.kind === 'video')) {
      await runExtraction(sources, {
        crop: cropStatusBar,
        density: nextDensity,
        appraisalFilter: appraisalOnly,
        replaceAll: true,
      });
    }
  }

  function toggleFrameIncluded(frameId: string) {
    setFrames((prev) => prev.map((f) => (f.id === frameId ? { ...f, included: !f.included } : f)));
  }

  function removeFrame(frameId: string) {
    setFrames((prev) => {
      const next = prev.filter((f) => f.id !== frameId);
      const remainingSourceIds = new Set(next.map((f) => f.sourceId));
      setSources((old) => old.filter((s) => remainingSourceIds.has(s.sourceId)));
      return next;
    });
  }

  function clearAll() {
    extractAbortRef.current?.abort();
    setExtracting(false);
    setExtractProgress(null);
    setSources([]);
    setFrames([]);
    setScannedItems([]);
    setActiveIndex(0);
    setError('');
    setStatusNote('');
    setScanProgress(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  async function scanSelectedFrames() {
    const selectedFrames = frames.filter((f) => f.included);
    if (!selectedFrames.length || scanning || extracting) return;

    scanAbortRef.current?.abort();
    const controller = new AbortController();
    scanAbortRef.current = controller;

    setScanning(true);
    setError('');
    setStatusNote('');
    setScannedItems([]);
    setScanProgress({ done: 0, total: selectedFrames.length });

    const readingsById = new Map<string, AppraisalReading>();
    let totalAdded = 0;
    let totalDupes = 0;
    let totalUnreadable = 0;

    const buildItem = (frame: PreviewFrame, reading: AppraisalReading): ScannedItem => {
      const matched = reading.readable
        ? matchAppraisalSpecies(data.species, reading)
        : { best: null, candidates: [] };
      const ivs = reading.readable ? readingIvs(reading) : null;
      const verification = verifyAppraisalStats(
        matched.best,
        ivs,
        reading.cp,
        reading.hp,
        data.cpm,
        reading.uncertainFields,
      );
      return {
        frame,
        reading,
        candidates: matched.candidates,
        selectedSpecies: matched.best,
        appliedIvs: ivs,
        verification,
      };
    };

    try {
      for (let start = 0; start < selectedFrames.length; start += CHUNK_SIZE) {
        if (controller.signal.aborted) break;
        const chunk = selectedFrames.slice(start, start + CHUNK_SIZE);
        const payload: { frames: ScanFrameInput[] } = {
          frames: chunk.map((f) => ({
            id: f.id,
            imageBase64: frameToBase64(f),
            mimeType: f.mimeType,
          })),
        };

        const response = await fetch('/api/scan-appraisal', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        let body: unknown = null;
        try {
          body = await response.json();
        } catch {
          body = null;
        }

        if (!response.ok) {
          const message =
            body &&
            typeof body === 'object' &&
            typeof (body as { error?: unknown }).error === 'string'
              ? (body as { error: string }).error
              : `Scanner endpoint returned HTTP ${response.status}. Make sure the Express server is running with GEMINI_API_KEY configured.`;
          throw new Error(message);
        }

        const parsed = body as ScanAppraisalResponse;
        if (!parsed || !Array.isArray(parsed.results)) {
          throw new Error('Server returned an unexpected scanner response.');
        }

        const chunkById = new Map<string, AppraisalReading>();
        for (const r of parsed.results) {
          readingsById.set(r.id, r);
          chunkById.set(r.id, r);
        }

        // Stream completed 4-frame chunks directly into the unified library so long
        // 500-frame scans persist incrementally and can resume if interrupted.
        if (mode === 'library' && onAddToLibrary) {
          const chunkItems = chunk.map((frame) => {
            const reading = chunkById.get(frame.id);
            if (!reading) throw new Error(`Missing scan result for frame ${frame.id}.`);
            return buildItem(frame, reading);
          });
          const entries = chunkItems
            .map((item) => toLibraryEntry(item, settings, data.version))
            .filter((e): e is LibraryEntry => e !== null);
          totalUnreadable += chunkItems.length - entries.length;
          if (entries.length) {
            const { added, skippedDuplicates } = onAddToLibrary(entries, { silent: true });
            totalAdded += added;
            totalDupes += skippedDuplicates;
          }
          const doneIds = new Set(chunk.map((f) => f.id));
          setFrames((prev) => {
            const remaining = prev.filter((f) => !doneIds.has(f.id));
            const remainingSources = new Set(remaining.map((f) => f.sourceId));
            setSources((old) => old.filter((s) => remainingSources.has(s.sourceId)));
            return remaining;
          });
        }

        setScanProgress({
          done: Math.min(start + chunk.length, selectedFrames.length),
          total: selectedFrames.length,
        });
      }

      if (mode === 'library' && onAddToLibrary) {
        const notes: string[] = [
          controller.signal.aborted
            ? `Stopped scan. Saved ${totalAdded} Pokémon to your library so far.`
            : `Added ${totalAdded} Pokémon to your library.`,
        ];
        if (totalDupes > 0) notes.push(`${totalDupes} duplicate skipped.`);
        if (totalUnreadable > 0) notes.push(`${totalUnreadable} unreadable frame skipped.`);
        setStatusNote(notes.join(' '));
        return;
      }

      if (controller.signal.aborted) return;

      const items: ScannedItem[] = selectedFrames.map((frame) => {
        const reading = readingsById.get(frame.id);
        if (!reading) {
          throw new Error(`Missing scan result for frame ${frame.id}.`);
        }
        return buildItem(frame, reading);
      });

      setScannedItems(items);
      const firstReadableIdx = items.findIndex(
        (item) => item.reading.readable && item.selectedSpecies !== null,
      );
      const targetIdx = firstReadableIdx >= 0 ? firstReadableIdx : 0;
      setActiveIndex(targetIdx);
      if (firstReadableIdx >= 0) {
        applyItemToAssess(items[firstReadableIdx]);
      }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        if (mode === 'library') {
          setStatusNote(
            `Stopped scan. Saved ${totalAdded} Pokémon to your library; remaining frames stay queued above.`,
          );
        }
        return;
      }
      const msg = err instanceof Error ? err.message : 'Appraisal scan failed.';
      setError(
        mode === 'library' && totalAdded > 0
          ? `${msg} (${totalAdded} Pokémon already saved to your library; remaining frames stay queued to resume.)`
          : msg,
      );
    } finally {
      if (scanAbortRef.current === controller) {
        setScanning(false);
      }
    }
  }

  function addScannedBatchToLibrary() {
    if (!onAddToLibrary || !scannedItems.length) return;
    const entries = scannedItems
      .map((item) => toLibraryEntry(item, settings, data.version))
      .filter((e): e is LibraryEntry => e !== null);
    if (!entries.length) return;
    const { added, skippedDuplicates } = onAddToLibrary(entries);
    setStatusNote(
      `Added ${added} to your library${skippedDuplicates ? ` (${skippedDuplicates} duplicate skipped)` : ''}.`,
    );
  }

  function selectQueueItem(index: number) {
    setActiveIndex(index);
    const item = scannedItems[index];
    if (item && item.selectedSpecies) {
      applyItemToAssess(item);
    }
  }

  function switchFormCandidate(species: Species) {
    setScannedItems((prev) =>
      prev.map((item, idx) => {
        if (idx !== activeIndex) return item;
        const verification = verifyAppraisalStats(
          species,
          item.appliedIvs,
          item.reading.cp,
          item.reading.hp,
          data.cpm,
          item.reading.uncertainFields,
        );
        const updated: ScannedItem = { ...item, selectedSpecies: species, verification };
        applyItemToAssess(updated);
        return updated;
      }),
    );
  }

  function applySuggestionChip(suggestion: IVSuggestion) {
    setScannedItems((prev) =>
      prev.map((item, idx) => {
        if (idx !== activeIndex) return item;
        const verification = verifyAppraisalStats(
          item.selectedSpecies,
          suggestion.ivs,
          item.reading.cp,
          item.reading.hp,
          data.cpm,
          [],
        );
        const updated: ScannedItem = {
          ...item,
          appliedIvs: suggestion.ivs,
          verification,
        };
        applyItemToAssess(updated);
        return updated;
      }),
    );
  }

  const includedCount = frames.filter((f) => f.included).length;
  const readableBatchCount = scannedItems.filter(
    (i) => i.reading.readable && i.selectedSpecies && i.appliedIvs,
  ).length;
  const activeItem = scannedItems[activeIndex] ?? null;

  return (
    <div className="scanner-wrap">
      <details
        className="scanner-details"
        open={open}
        onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
      >
        <summary>
          <span>
            <Icon name="camera" size={17} />{' '}
            {mode === 'library'
              ? 'Import from screen recording or screenshots'
              : 'Scan screenshot or recording'}
          </span>
          <Icon name="chevron" size={16} />
        </summary>
        <div className="scanner-body">
          <p className="small-note">
            {mode === 'library'
              ? 'Select a screen recording of your Pokémon appraisals (or multiple screenshots / Ctrl+V) to extract stats locally and add them to your library. Images are discarded after import.'
              : 'Upload one or more Pokémon GO appraisal screenshots, paste with Ctrl/Cmd+V, or select a screen recording. Everything is previewed locally before scanning.'}
          </p>

          <div className="scanner-upload-row">
            <input
              ref={fileInputRef}
              id={`${id}-media`}
              className="sr-only"
              type="file"
              accept="image/*,video/*"
              multiple
              onChange={(e) => {
                const list = e.target.files ? Array.from(e.target.files) : [];
                if (list.length) void addFiles(list);
                e.target.value = '';
              }}
            />
            <label htmlFor={`${id}-media`} className="scanner-file-btn">
              <Icon name="camera" size={16} />
              Choose screenshots or video
            </label>
            {(frames.length > 0 || scannedItems.length > 0) && (
              <button
                type="button"
                className="scanner-clear-btn"
                onClick={clearAll}
                disabled={scanning}
              >
                Clear
              </button>
            )}
          </div>

          {extracting && (
            <div className="scanner-progress" role="status" aria-live="polite">
              <span>
                {extractProgress?.phase === 'video'
                  ? extractProgress.framesFound > 0
                    ? `Capturing keyframes (${extractProgress.framesFound} ready)…`
                    : `Analyzing recording locally (${extractProgress.current}/${extractProgress.total})…`
                  : 'Resizing screenshots locally…'}
              </span>
              <button
                type="button"
                className="scanner-link-btn"
                onClick={() => extractAbortRef.current?.abort()}
              >
                Cancel
              </button>
            </div>
          )}

          {frames.length > 0 && (
            <ScannerPreview
              id={id}
              mode={mode}
              frames={frames}
              includedCount={includedCount}
              cropStatusBar={cropStatusBar}
              appraisalOnly={appraisalOnly}
              sensitivity={sensitivity}
              extracting={extracting}
              scanning={scanning}
              scanProgress={scanProgress}
              onCropToggle={(next) => void handleCropToggle(next)}
              onAppraisalOnlyToggle={(next) => void handleAppraisalOnlyToggle(next)}
              onSensitivityChange={(next) => void handleSensitivityChange(next)}
              onToggleFrameIncluded={toggleFrameIncluded}
              onRemoveFrame={removeFrame}
              onScan={() => void scanSelectedFrames()}
              onStopScan={() => scanAbortRef.current?.abort()}
            />
          )}

          {statusNote && (
            <p className="scanner-status-note" role="status">
              <Icon name="check" size={14} /> {statusNote}
            </p>
          )}

          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </details>

      {mode === 'assess' && activeItem && (
        <ScanReviewCard
          activeItem={activeItem}
          activeIndex={activeIndex}
          scannedItems={scannedItems}
          readableBatchCount={readableBatchCount}
          canAddToLibrary={Boolean(onAddToLibrary)}
          onSwitchFormCandidate={switchFormCandidate}
          onApplySuggestionChip={applySuggestionChip}
          onAddScannedBatchToLibrary={addScannedBatchToLibrary}
          onSelectQueueItem={selectQueueItem}
        />
      )}
    </div>
  );
}
