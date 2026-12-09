import type { VideoSensitivity } from '../../lib/frameExtract';
import { Icon } from '../Icon';
import { formatTimestamp, type PreviewFrame } from './scannerHelpers';

export function ScannerPreview({
  id,
  frames,
  includedCount,
  canReextract,
  hasVideoSources,
  isResume,
  cropStatusBar,
  appraisalOnly,
  sensitivity,
  extracting,
  scanning,
  scanProgress,
  onCropToggle,
  onAppraisalOnlyToggle,
  onSensitivityChange,
  onToggleFrameIncluded,
  onRemoveFrame,
  onScan,
  onStopScan,
}: {
  id: string;
  frames: PreviewFrame[];
  includedCount: number;
  canReextract: boolean;
  hasVideoSources: boolean;
  isResume: boolean;
  cropStatusBar: boolean;
  appraisalOnly: boolean;
  sensitivity: VideoSensitivity;
  extracting: boolean;
  scanning: boolean;
  scanProgress: { done: number; total: number } | null;
  onCropToggle: (next: boolean) => void;
  onAppraisalOnlyToggle: (next: boolean) => void;
  onSensitivityChange: (next: VideoSensitivity) => void;
  onToggleFrameIncluded: (frameId: string) => void;
  onRemoveFrame: (frameId: string) => void;
  onScan: () => void;
  onStopScan: () => void;
}) {
  return (
    <div className="scanner-preview">
      <div className="scanner-preview-head">
        <strong>
          Frame preview ({includedCount} of {frames.length} selected)
        </strong>
      </div>

      {canReextract && (
        <div className="scanner-options">
          <label className="check-row scanner-crop-toggle">
            <input
              type="checkbox"
              checked={cropStatusBar}
              disabled={extracting || scanning}
              onChange={(e) => onCropToggle(e.target.checked)}
            />
            <span>
              Crop top 4% OS status bar
              <small>Hides clock, battery &amp; notifications before upload.</small>
            </span>
          </label>

          {hasVideoSources && (
            <>
              <label className="check-row scanner-crop-toggle">
                <input
                  type="checkbox"
                  checked={appraisalOnly}
                  disabled={extracting || scanning}
                  onChange={(e) => onAppraisalOnlyToggle(e.target.checked)}
                />
                <span>
                  Skip non-appraisal video frames
                  <small>Filters out storage grids &amp; swipes before sending to Gemini.</small>
                </span>
              </label>

              <div className="scanner-density">
                <span className="scanner-density-label" id={`${id}-density-label`}>
                  Video frame density
                </span>
                <div
                  className="scanner-density-group"
                  role="group"
                  aria-labelledby={`${id}-density-label`}
                >
                  {(
                    [
                      ['fewer', 'Fewer'],
                      ['balanced', 'Balanced'],
                      ['more', 'More'],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={sensitivity === value}
                      className={sensitivity === value ? 'active' : ''}
                      disabled={extracting || scanning}
                      onClick={() => onSensitivityChange(value)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      <div className="scanner-thumb-grid">
        {frames.map((frame, index) => (
          <div key={frame.id} className={`scanner-thumb ${frame.included ? '' : 'excluded'}`}>
            <div className="scanner-thumb-media">
              <img
                src={frame.dataUrl}
                alt={`Appraisal preview ${index + 1} (${frame.sourceName})`}
                loading="lazy"
                decoding="async"
              />
              <span className="scanner-thumb-tag">
                #{frame.frameNumber ?? index + 1}
                {frame.timestampSec !== undefined
                  ? ` · ${formatTimestamp(frame.timestampSec)}`
                  : ''}
                {frame.pixelIvs ? ` · ${frame.pixelIvs.ivs.join('/')}` : ''}
              </span>
              <button
                type="button"
                className="scanner-thumb-remove"
                aria-label={`Remove frame ${index + 1}`}
                disabled={scanning}
                onClick={() => onRemoveFrame(frame.id)}
              >
                <Icon name="close" size={14} />
              </button>
            </div>
            <label className="scanner-thumb-check">
              <input
                type="checkbox"
                checked={frame.included}
                disabled={scanning}
                onChange={() => onToggleFrameIncluded(frame.id)}
              />
              <span>Include</span>
            </label>
          </div>
        ))}
      </div>

      <p className="scanner-privacy-note">
        <Icon name="shield" size={14} />
        <span>
          Opt-in scan: raw videos stay on your device; only checked JPEG frames are sent to Gemini
          and cleared once scanned.
        </span>
      </p>

      <div className="scanner-submit-row">
        <button
          type="button"
          className="scanner-submit-btn"
          disabled={!includedCount || extracting || scanning}
          onClick={onScan}
        >
          {scanning && scanProgress
            ? `Scanning ${scanProgress.done} / ${scanProgress.total}…`
            : isResume
              ? `Resume scan (${includedCount} ${includedCount === 1 ? 'frame' : 'frames'} remaining)`
              : `Scan & add ${includedCount} ${includedCount === 1 ? 'frame' : 'frames'} to Library`}
        </button>
        {scanning && (
          <button type="button" className="scanner-clear-btn" onClick={onStopScan}>
            Stop
          </button>
        )}
      </div>
    </div>
  );
}
