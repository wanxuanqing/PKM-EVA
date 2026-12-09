import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { Catalog, Settings } from '../types';
import type { AppraisalReading } from '../lib/appraisalTypes';
import {
  extractMediaFiles,
  frameToBase64,
  type ExtractProgress,
  type VideoSensitivity,
} from '../lib/frameExtract';
import type { LibraryEntry } from '../lib/library';
import { SCAN_CHUNK_SIZE, scanFrameChunkWithRetry } from '../lib/scanClient';
import { loadScanQueue, saveScanQueue } from '../lib/storage';
import { useImagePaste } from '../hooks/useImagePaste';
import { useScreenWakeLock } from '../hooks/useScreenWakeLock';
import { Icon } from './Icon';
import { ScannerPreview } from './scanner/ScannerPreview';
import {
  buildLibraryEntryFromReading,
  isImageFile,
  isVideoFile,
  makeSourceId,
  sanitizeScanQueue,
  type PreviewFrame,
  type QueuedSource,
} from './scanner/scannerHelpers';

export function AppraisalScanner({
  data,
  settings,
  defaultOpen = true,
  onAddToLibrary,
}: {
  data: Catalog;
  settings: Settings;
  defaultOpen?: boolean;
  onAddToLibrary: (
    entries: LibraryEntry[],
    options?: { silent?: boolean },
  ) => { added: number; skippedDuplicates: number };
}) {
  const id = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const extractAbortRef = useRef<AbortController | null>(null);
  const scanAbortRef = useRef<AbortController | null>(null);
  const framesRef = useRef<PreviewFrame[]>([]);
  const queueMutatedRef = useRef(false);
  const [open, setOpen] = useState(defaultOpen);
  const [cropStatusBar, setCropStatusBar] = useState(true);
  const [appraisalOnly, setAppraisalOnly] = useState(true);
  const [sensitivity, setSensitivity] = useState<VideoSensitivity>('balanced');
  const [sources, setSources] = useState<QueuedSource[]>([]);
  const [frames, setFrames] = useState<PreviewFrame[]>([]);
  const [hasResumableQueue, setHasResumableQueue] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [extractProgress, setExtractProgress] = useState<ExtractProgress | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState('');
  const [statusNote, setStatusNote] = useState('');
  const wakeLockState = useScreenWakeLock(extracting || scanning);

  const commitFrames = useCallback((updater: (prev: PreviewFrame[]) => PreviewFrame[]) => {
    queueMutatedRef.current = true;
    const next = updater(framesRef.current);
    framesRef.current = next;
    setFrames(next);
    void saveScanQueue(next);
    return next;
  }, []);

  // Restore any unscanned frames saved locally before a tab switch, reload, or 503 pause.
  useEffect(() => {
    let live = true;
    void loadScanQueue<unknown>().then((stored) => {
      if (!live || !stored || queueMutatedRef.current) return;
      const restored = sanitizeScanQueue(stored);
      if (!restored.length) return;
      framesRef.current = restored;
      setFrames(restored);
      setHasResumableQueue(true);
      setOpen(true);
      setStatusNote(
        `Restored ${restored.length} unscanned ${restored.length === 1 ? 'frame' : 'frames'} from your previous session — ready to resume.`,
      );
    });
    return () => {
      live = false;
    };
  }, []);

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
        commitFrames((prev) => {
          const base = options.replaceAll
            ? 0
            : prev.reduce((max, f) => Math.max(max, f.frameNumber ?? 0), 0);
          const numbered = extracted.map((frame, i) => ({
            ...frame,
            frameNumber: base + i + 1,
          }));
          return options.replaceAll ? numbered : [...prev, ...numbered];
        });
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
    [commitFrames],
  );

  const addFiles = useCallback(
    async (incoming: File[]) => {
      const valid = incoming.filter((f) => isImageFile(f) || isVideoFile(f));
      if (!valid.length) {
        setError('Choose a Pokémon GO appraisal screenshot (image) or screen recording (video).');
        return;
      }
      setOpen(true);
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

  const handlePastedImages = useCallback((files: File[]) => void addFiles(files), [addFiles]);
  useImagePaste(true, handlePastedImages);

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
    commitFrames((prev) =>
      prev.map((f) => (f.id === frameId ? { ...f, included: !f.included } : f)),
    );
  }

  function removeFrame(frameId: string) {
    const next = commitFrames((prev) => prev.filter((f) => f.id !== frameId));
    const remainingSourceIds = new Set(next.map((f) => f.sourceId));
    setSources((old) => old.filter((s) => remainingSourceIds.has(s.sourceId)));
    if (!next.length) setHasResumableQueue(false);
  }

  function clearAll() {
    extractAbortRef.current?.abort();
    setExtracting(false);
    setExtractProgress(null);
    setSources([]);
    commitFrames(() => []);
    setHasResumableQueue(false);
    setError('');
    setStatusNote('');
    setScanProgress(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  async function scanSelectedFrames() {
    const selectedFrames = framesRef.current.filter((f) => f.included);
    if (!selectedFrames.length || scanning || extracting) return;

    scanAbortRef.current?.abort();
    const controller = new AbortController();
    scanAbortRef.current = controller;

    setScanning(true);
    setError('');
    setStatusNote('');
    setScanProgress({ done: 0, total: selectedFrames.length });

    let totalAdded = 0;
    let totalDupes = 0;
    let totalUnreadable = 0;

    const frameNumberById = new Map(
      framesRef.current.map((frame, idx) => [frame.id, frame.frameNumber ?? idx + 1]),
    );

    try {
      const totalChunks = Math.ceil(selectedFrames.length / SCAN_CHUNK_SIZE);
      for (let start = 0; start < selectedFrames.length; start += SCAN_CHUNK_SIZE) {
        if (controller.signal.aborted) break;
        const chunkIndex = Math.floor(start / SCAN_CHUNK_SIZE) + 1;
        const chunk = selectedFrames.slice(start, start + SCAN_CHUNK_SIZE);
        const results = await scanFrameChunkWithRetry(
          chunk.map((f) => ({
            id: f.id,
            imageBase64: frameToBase64(f),
            mimeType: f.mimeType,
          })),
          {
            chunkIndex,
            totalChunks,
            signal: controller.signal,
            onStatus: setStatusNote,
          },
        );
        if (!results) break;

        const chunkById = new Map<string, AppraisalReading>(results.map((r) => [r.id, r]));
        const entries: LibraryEntry[] = [];
        for (const frame of chunk) {
          const reading = chunkById.get(frame.id);
          if (!reading) throw new Error(`Missing scan result for frame ${frame.id}.`);
          const numberedFrame: PreviewFrame = {
            ...frame,
            frameNumber: frame.frameNumber ?? frameNumberById.get(frame.id),
          };
          const entry = buildLibraryEntryFromReading(
            numberedFrame,
            reading,
            data.species,
            data.cpm,
            settings,
            data.version,
          );
          if (entry) entries.push(entry);
          else totalUnreadable++;
        }

        if (entries.length) {
          const { added, skippedDuplicates } = onAddToLibrary(entries, { silent: true });
          totalAdded += added;
          totalDupes += skippedDuplicates;
        }
        const doneIds = new Set(chunk.map((f) => f.id));
        const remaining = commitFrames((prev) => prev.filter((f) => !doneIds.has(f.id)));
        const remainingSources = new Set(remaining.map((f) => f.sourceId));
        setSources((old) => old.filter((s) => remainingSources.has(s.sourceId)));

        setScanProgress({
          done: Math.min(start + chunk.length, selectedFrames.length),
          total: selectedFrames.length,
        });
      }

      const remainingIncluded = framesRef.current.filter((f) => f.included).length;
      setHasResumableQueue(remainingIncluded > 0);
      const notes: string[] = [
        controller.signal.aborted
          ? `Stopped scan. Saved ${totalAdded} Pokémon to your library so far.`
          : `Added ${totalAdded} Pokémon to your library.`,
      ];
      if (totalDupes > 0) notes.push(`${totalDupes} duplicate skipped.`);
      if (totalUnreadable > 0) notes.push(`${totalUnreadable} unreadable frame skipped.`);
      setStatusNote(notes.join(' '));
    } catch (err) {
      const remainingCount = framesRef.current.filter((f) => f.included).length;
      setHasResumableQueue(remainingCount > 0);
      if ((err as { name?: string })?.name === 'AbortError') {
        setStatusNote(
          remainingCount > 0
            ? `Stopped scan. Saved ${totalAdded} Pokémon; ${remainingCount} remaining ${remainingCount === 1 ? 'frame stays' : 'frames stay'} saved locally to resume.`
            : `Stopped scan. Saved ${totalAdded} Pokémon to your library.`,
        );
        return;
      }
      const msg = err instanceof Error ? err.message : 'Appraisal scan failed.';
      setError(
        remainingCount > 0
          ? totalAdded > 0
            ? `${msg} (${totalAdded} Pokémon already saved; ${remainingCount} remaining ${remainingCount === 1 ? 'frame is' : 'frames are'} saved locally — tap Resume scan when ready.)`
            : `${msg} (${remainingCount} extracted ${remainingCount === 1 ? 'frame is' : 'frames are'} saved locally — tap Resume scan when ready.)`
          : msg,
      );
    } finally {
      if (scanAbortRef.current === controller) {
        setScanning(false);
      }
    }
  }

  const includedCount = frames.filter((f) => f.included).length;
  const hasVideoSources = sources.some((s) => s.kind === 'video');

  return (
    <div className="scanner-wrap">
      <details
        className="scanner-details"
        open={open}
        onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
      >
        <summary>
          <span>
            <Icon name="camera" size={17} /> Import from screen recording or screenshots
          </span>
          <Icon name="chevron" size={16} />
        </summary>
        <div className="scanner-body">
          <p className="small-note">
            Upload screenshots, paste with Ctrl/Cmd+V, or select a screen recording. Progress saves
            after every 6-frame batch.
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
            {frames.length > 0 && (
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
                    ? `Capturing keyframes (${extractProgress.framesFound}/${extractProgress.total})…`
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
              frames={frames}
              includedCount={includedCount}
              canReextract={sources.length > 0}
              hasVideoSources={hasVideoSources}
              isResume={hasResumableQueue}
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

          {(extracting || scanning) && wakeLockState !== 'idle' && (
            <p className="small-note" role="status">
              {wakeLockState === 'active'
                ? 'Keeping screen awake while processing…'
                : 'Keep this tab open and your screen on while processing.'}
            </p>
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
    </div>
  );
}
