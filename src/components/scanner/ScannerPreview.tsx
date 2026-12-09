import type { VideoSensitivity } from '../../lib/frameExtract';
import { Icon } from '../Icon';
import { formatTimestamp, type PreviewFrame } from './scannerHelpers';

export function ScannerPreview({
  id,
  mode,
  frames,
  includedCount,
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
  mode: 'assess' | 'library';
  frames: PreviewFrame[];
  includedCount: number;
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
            <small>Hides clock, battery & notifications before upload.</small>
          </span>
        </label>

        <label className="check-row scanner-crop-toggle">
          <input
            type="checkbox"
            checked={appraisalOnly}
            disabled={extracting || scanning}
            onChange={(e) => onAppraisalOnlyToggle(e.target.checked)}
          />
          <span>
            Skip non-appraisal video frames
            <small>Filters out storage grids & swipes before sending to Gemini.</small>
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
      </div>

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
          Opt-in scan: raw screen recordings never leave your device. Only the checked JPEG frames
          above are sent to Gemini to read visible text and IV bars. No login or storage.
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
            : mode === 'library'
              ? `Scan & add ${includedCount} ${includedCount === 1 ? 'frame' : 'frames'} to Library`
              : `Scan ${includedCount} ${includedCount === 1 ? 'frame' : 'frames'} with Gemini`}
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
