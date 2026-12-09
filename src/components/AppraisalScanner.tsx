import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { Catalog, Settings, Species } from '../types';
import type {
  AppraisalReading,
  ScanAppraisalResponse,
  ScanFrameInput,
} from '../lib/appraisalTypes';
import {
  resolveAppraisalSpeciesAndVerify,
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
import { useImagePaste } from '../hooks/useImagePaste';
import { useScreenWakeLock } from '../hooks/useScreenWakeLock';
import { Icon } from './Icon';
import { ScannerPreview } from './scanner/ScannerPreview';
import { ScanReviewCard } from './scanner/ScanReviewCard';
import {
  isImageFile,
  isNonRetryableQuotaError,
  isVideoFile,
  makeSourceId,
  mergePixelIvReading,
  readingIvs,
  sortScannedItemsForReview,
  toLibraryEntry,
  type PreviewFrame,
  type QueuedSource,
  type ScannedApplyPayload,
  type ScannedItem,
  type ScanReviewOrder,
} from './scanner/scannerHelpers';

export type { ScannedApplyPayload };

const CHUNK_SIZE = 6;
const CLIENT_CHUNK_TIMEOUT_MS = 75_000;
const MAX_CHUNK_RETRIES = 2;
const RETRYABLE_HTTP_STATUSES = new Set([429, 502, 503, 504]);

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new DOMException('Scan aborted', 'AbortError'));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Scan aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchScanChunk(
  payload: { frames: ScanFrameInput[] },
  userSignal: AbortSignal,
): Promise<{ ok: boolean; status: number; retryAfterSec: number | null; body: unknown }> {
  const chunkController = new AbortController();
  let timedOut = false;
  const onUserAbort = () => chunkController.abort();
  if (userSignal.aborted) throw new DOMException('Scan aborted', 'AbortError');
  userSignal.addEventListener('abort', onUserAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    chunkController.abort();
  }, CLIENT_CHUNK_TIMEOUT_MS);

  try {
    const response = await fetch('/api/scan-appraisal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: chunkController.signal,
    });
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    const rawRetry = response.headers.get('Retry-After');
    const parsedRetry = rawRetry ? Number.parseInt(rawRetry, 10) : Number.NaN;
    const retryAfterSec = Number.isFinite(parsedRetry) && parsedRetry > 0 ? parsedRetry : null;
    return { ok: response.ok, status: response.status, retryAfterSec, body };
  } catch (err) {
    if (userSignal.aborted) throw new DOMException('Scan aborted', 'AbortError');
    if (timedOut) {
      const timeoutErr = new Error(
        `Scan request timed out after ${Math.round(CLIENT_CHUNK_TIMEOUT_MS / 1000)}s.`,
      ) as Error & { retryable?: boolean };
      timeoutErr.retryable = true;
      throw timeoutErr;
    }
    const netErr = new Error(
      err instanceof Error ? err.message : 'Network error while contacting scanner.',
    ) as Error & { retryable?: boolean };
    netErr.retryable = true;
    throw netErr;
  } finally {
    clearTimeout(timer);
    userSignal.removeEventListener('abort', onUserAbort);
  }
}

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
  const [activeFrameId, setActiveFrameId] = useState<string | null>(null);
  const [reviewOrder, setReviewOrder] = useState<ScanReviewOrder>('flagged');
  const wakeLockState = useScreenWakeLock(extracting || scanning);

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
          xxl: item.reading.isXxl === true,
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
        setFrames((prev) => {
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
    setActiveFrameId(null);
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

    const frameNumberById = new Map(
      frames.map((frame, idx) => [frame.id, frame.frameNumber ?? idx + 1]),
    );

    const buildItem = (frame: PreviewFrame, rawReading: AppraisalReading): ScannedItem => {
      const numberedFrame: PreviewFrame = {
        ...frame,
        frameNumber: frame.frameNumber ?? frameNumberById.get(frame.id),
      };
      const mergedReading = mergePixelIvReading(rawReading, numberedFrame.pixelIvs);
      const ivs = mergedReading.readable ? readingIvs(mergedReading) : null;
      const ivSource = numberedFrame.pixelIvs ? 'pixel' : 'gemini';
      const resolved = resolveAppraisalSpeciesAndVerify(
        data.species,
        mergedReading,
        ivs,
        data.cpm,
        { ivSource },
      );
      const baseUncertain = mergedReading.uncertainFields.filter((f) =>
        resolved.verification.status === 'verified' ? f.toLowerCase() !== 'cp' : true,
      );
      const nextUncertain = [
        ...new Set([
          ...baseUncertain,
          ...resolved.addedUncertainFields,
          ...(resolved.verification.cpUncertain ? ['cp'] : []),
        ]),
      ];
      return {
        frame: numberedFrame,
        reading: { ...mergedReading, uncertainFields: nextUncertain },
        candidates: resolved.candidates,
        selectedSpecies: resolved.selectedSpecies,
        appliedIvs: ivs,
        verification: resolved.verification,
      };
    };

    try {
      const totalChunks = Math.ceil(selectedFrames.length / CHUNK_SIZE);
      for (let start = 0; start < selectedFrames.length; start += CHUNK_SIZE) {
        if (controller.signal.aborted) break;
        const chunkIndex = Math.floor(start / CHUNK_SIZE) + 1;
        const chunk = selectedFrames.slice(start, start + CHUNK_SIZE);
        const payload: { frames: ScanFrameInput[] } = {
          frames: chunk.map((f) => ({
            id: f.id,
            imageBase64: frameToBase64(f),
            mimeType: f.mimeType,
          })),
        };

        let parsed: ScanAppraisalResponse | null = null;
        for (let attempt = 0; attempt <= MAX_CHUNK_RETRIES; attempt++) {
          if (controller.signal.aborted) break;
          try {
            const res = await fetchScanChunk(payload, controller.signal);
            if (!res.ok) {
              const message =
                res.body &&
                typeof res.body === 'object' &&
                typeof (res.body as { error?: unknown }).error === 'string'
                  ? (res.body as { error: string }).error
                  : `Scanner endpoint returned HTTP ${res.status}. Make sure the backend API (Cloudflare Worker or Express server) is deployed with GEMINI_API_KEY configured.`;
              const isMissingKey =
                res.status === 503 && message.toLowerCase().includes('gemini_api_key');
              const isQuotaCap = isNonRetryableQuotaError(res.status, message);
              if (
                RETRYABLE_HTTP_STATUSES.has(res.status) &&
                !isMissingKey &&
                !isQuotaCap &&
                attempt < MAX_CHUNK_RETRIES
              ) {
                const waitSec =
                  res.status === 429
                    ? Math.min(30, Math.max(2, res.retryAfterSec ?? 6))
                    : (attempt + 1) * 3;
                setStatusNote(
                  `${res.status === 429 ? 'Rate limit pause' : 'Temporary server busy'} on batch ${chunkIndex}/${totalChunks} — retrying in ${waitSec}s…`,
                );
                await waitAbortable(waitSec * 1000, controller.signal);
                setStatusNote('');
                continue;
              }
              throw new Error(message);
            }

            const candidate = res.body as ScanAppraisalResponse;
            if (!candidate || !Array.isArray(candidate.results)) {
              throw new Error('Server returned an unexpected scanner response.');
            }
            parsed = candidate;
            break;
          } catch (attemptErr) {
            if ((attemptErr as { name?: string })?.name === 'AbortError') throw attemptErr;
            const retryable = Boolean((attemptErr as { retryable?: boolean })?.retryable);
            if (retryable && attempt < MAX_CHUNK_RETRIES) {
              const waitSec = (attempt + 1) * 3;
              setStatusNote(
                `Connection hiccup on batch ${chunkIndex}/${totalChunks} — retrying in ${waitSec}s…`,
              );
              await waitAbortable(waitSec * 1000, controller.signal);
              setStatusNote('');
              continue;
            }
            throw attemptErr;
          }
        }

        if (!parsed) break;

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
      const ordered = sortScannedItemsForReview(items, reviewOrder);
      const firstReadable = ordered.find(
        (item) => item.reading.readable && item.selectedSpecies !== null,
      );
      const target = firstReadable ?? ordered[0] ?? null;
      setActiveFrameId(target?.frame.id ?? null);
      if (firstReadable) {
        applyItemToAssess(firstReadable);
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

  const orderedScannedItems = useMemo(
    () => sortScannedItemsForReview(scannedItems, reviewOrder),
    [scannedItems, reviewOrder],
  );
  const resolvedActiveIndex = orderedScannedItems.findIndex(
    (item) => item.frame.id === activeFrameId,
  );
  const activeIndex = resolvedActiveIndex >= 0 ? resolvedActiveIndex : 0;
  const activeItem = orderedScannedItems[activeIndex] ?? null;

  function selectQueueItem(index: number) {
    const item = orderedScannedItems[index];
    if (!item) return;
    setActiveFrameId(item.frame.id);
    if (item.selectedSpecies) {
      applyItemToAssess(item);
    }
  }

  function switchFormCandidate(species: Species) {
    const targetId = activeItem?.frame.id;
    if (!targetId) return;
    setScannedItems((prev) =>
      prev.map((item) => {
        if (item.frame.id !== targetId) return item;
        const cleanedUncertain = item.reading.uncertainFields.filter((f) => f !== 'form');
        const verification = verifyAppraisalStats(
          species,
          item.appliedIvs,
          item.reading.cp,
          item.reading.hp,
          data.cpm,
          cleanedUncertain,
          { ivSource: item.frame.pixelIvs ? 'pixel' : 'gemini' },
        );
        const nextUncertain =
          verification.status === 'verified'
            ? cleanedUncertain.filter((f) => f.toLowerCase() !== 'cp')
            : verification.cpUncertain
              ? [...new Set([...cleanedUncertain, 'cp'])]
              : cleanedUncertain;
        const updated: ScannedItem = {
          ...item,
          reading: { ...item.reading, uncertainFields: nextUncertain },
          selectedSpecies: species,
          verification,
        };
        applyItemToAssess(updated);
        return updated;
      }),
    );
  }

  function applySuggestionChip(suggestion: IVSuggestion) {
    const targetId = activeItem?.frame.id;
    if (!targetId) return;
    setScannedItems((prev) =>
      prev.map((item) => {
        if (item.frame.id !== targetId) return item;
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

      {mode === 'assess' && activeItem && (
        <ScanReviewCard
          activeItem={activeItem}
          activeIndex={activeIndex}
          scannedItems={orderedScannedItems}
          readableBatchCount={readableBatchCount}
          reviewOrder={reviewOrder}
          canAddToLibrary={Boolean(onAddToLibrary)}
          onReviewOrderChange={setReviewOrder}
          onSwitchFormCandidate={switchFormCandidate}
          onApplySuggestionChip={applySuggestionChip}
          onAddScannedBatchToLibrary={addScannedBatchToLibrary}
          onSelectQueueItem={selectQueueItem}
        />
      )}
    </div>
  );
}
