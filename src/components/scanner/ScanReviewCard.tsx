import type { Species } from '../../types';
import type { IVSuggestion } from '../../lib/appraisalVerify';
import { Icon } from '../Icon';
import {
  formatTimestamp,
  scannedItemFlagPriority,
  type ScannedItem,
  type ScanReviewOrder,
} from './scannerHelpers';

export function ScanReviewCard({
  activeItem,
  activeIndex,
  scannedItems,
  readableBatchCount,
  reviewOrder,
  canAddToLibrary,
  onReviewOrderChange,
  onSwitchFormCandidate,
  onApplySuggestionChip,
  onAddScannedBatchToLibrary,
  onSelectQueueItem,
}: {
  activeItem: ScannedItem;
  activeIndex: number;
  scannedItems: ScannedItem[];
  readableBatchCount: number;
  reviewOrder: ScanReviewOrder;
  canAddToLibrary: boolean;
  onReviewOrderChange: (order: ScanReviewOrder) => void;
  onSwitchFormCandidate: (species: Species) => void;
  onApplySuggestionChip: (suggestion: IVSuggestion) => void;
  onAddScannedBatchToLibrary: () => void;
  onSelectQueueItem: (index: number) => void;
}) {
  const flaggedCount = scannedItems.filter((item) => scannedItemFlagPriority(item) < 4).length;
  return (
    <section className="scan-review-card" aria-label="Appraisal scan review">
      <div className="scan-review-top">
        <img
          className="scan-review-thumb"
          src={activeItem.frame.dataUrl}
          alt={`Scanned appraisal frame ${activeIndex + 1}`}
        />
        <div className="scan-review-summary">
          <span className="eyebrow">
            SCAN REVIEW
            {scannedItems.length > 1 ? ` · ${activeIndex + 1} OF ${scannedItems.length}` : ''}
            {activeItem.frame.timestampSec !== undefined
              ? ` · ${formatTimestamp(activeItem.frame.timestampSec)}`
              : ''}
          </span>
          <h3>
            {activeItem.selectedSpecies?.name ??
              activeItem.reading.speciesName ??
              'Unreadable frame'}
          </h3>
          {activeItem.reading.readable ? (
            <p className="scan-review-ivs">
              IVs:{' '}
              <b>{activeItem.appliedIvs ? activeItem.appliedIvs.join(' / ') : 'Unavailable'}</b>
              {activeItem.reading.cp !== null && (
                <> · CP {activeItem.reading.cp.toLocaleString()}</>
              )}
              {activeItem.reading.hp !== null && <> · HP {activeItem.reading.hp}</>}
            </p>
          ) : (
            <p className="small-note">
              {activeItem.reading.reason ??
                'No readable Pokémon GO appraisal overlay was detected in this frame.'}
            </p>
          )}

          <div className="scan-badges">
            {activeItem.reading.readable && activeItem.verification.status === 'verified' && (
              <span className="scan-badge verified">
                <Icon name="check" size={13} />
                CP {activeItem.verification.cp?.toLocaleString()} verified · Lv{' '}
                {activeItem.verification.inferredLevel}
              </span>
            )}
            {activeItem.reading.readable &&
              activeItem.verification.cpUncertain &&
              activeItem.verification.reason && (
                <p className="inline-warning">{activeItem.verification.reason}</p>
              )}

            {activeItem.reading.readable && activeItem.verification.status === 'mismatch' && (
              <span className="scan-badge mismatch">
                <Icon name="info" size={13} />
                CP mismatch — check IVs
              </span>
            )}
            {activeItem.reading.readable && activeItem.verification.status === 'unverified' && (
              <span
                className={`scan-badge ${activeItem.verification.cpUncertain ? 'mismatch' : 'neutral'}`}
              >
                {activeItem.verification.cpUncertain && <Icon name="info" size={13} />}
                {activeItem.verification.cpUncertain
                  ? 'CP uncertain — IVs kept'
                  : (activeItem.verification.reason ?? 'CP unverified')}
              </span>
            )}
            {activeItem.reading.readable && activeItem.reading.uncertainFields.includes('form') && (
              <span className="scan-badge mismatch">
                <Icon name="info" size={13} />
                Check form
              </span>
            )}
            {activeItem.reading.isShadow && <span className="scan-flag">Shadow</span>}
            {activeItem.reading.isShiny && <span className="scan-flag">Shiny</span>}
            {activeItem.reading.isCostume && <span className="scan-flag">Costume</span>}
            {activeItem.reading.isMaxBattle && <span className="scan-flag">Max</span>}
            {activeItem.reading.isTraded && <span className="scan-flag">Traded</span>}
          </div>
        </div>
      </div>

      {activeItem.candidates.length > 1 && (
        <div className="scan-forms" role="group" aria-label="Matched form candidates">
          <span className="scan-sublabel">Matched form:</span>
          <div className="scan-chip-row">
            {activeItem.candidates.map((candidate) => (
              <button
                key={candidate.id}
                type="button"
                aria-pressed={activeItem.selectedSpecies?.id === candidate.id}
                className={
                  activeItem.selectedSpecies?.id === candidate.id ? 'scan-chip active' : 'scan-chip'
                }
                onClick={() => onSwitchFormCandidate(candidate)}
              >
                {candidate.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {activeItem.reading.readable &&
        activeItem.verification.cpUncertain &&
        activeItem.verification.reason && (
          <p className="inline-warning">{activeItem.verification.reason}</p>
        )}

      {activeItem.reading.readable && activeItem.verification.status === 'mismatch' && (
        <div className="scan-mismatch-box">
          <p className="inline-warning">{activeItem.verification.reason}</p>
          {activeItem.verification.suggestions.length > 0 && (
            <div className="scan-suggestions">
              <span className="scan-sublabel">1-tap CP-valid IV fixes:</span>
              <div className="scan-chip-row">
                {activeItem.verification.suggestions.map((suggestion) => (
                  <button
                    key={`${suggestion.ivs.join('/')}-${suggestion.level}`}
                    type="button"
                    className="scan-chip suggestion"
                    onClick={() => onApplySuggestionChip(suggestion)}
                  >
                    <b>{suggestion.ivs.join('/')}</b> · Lv {suggestion.level}{' '}
                    <small>
                      ({suggestion.changes.join(', ')}
                      {suggestion.hpMatched ? ' · HP ✓' : ''})
                    </small>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {canAddToLibrary && readableBatchCount > 0 && (
        <div className="scan-library-cta">
          <button type="button" className="scanner-file-btn" onClick={onAddScannedBatchToLibrary}>
            <Icon name="save" size={15} />
            Add {readableBatchCount === 1 ? 'this Pokémon' : `all ${readableBatchCount} Pokémon`} to
            Library
          </button>
        </div>
      )}

      {scannedItems.length > 1 && (
        <>
          <div className="scan-queue-head">
            <span className="scan-sublabel">
              Review order{flaggedCount > 0 ? ` (${flaggedCount} flagged)` : ''}:
            </span>
            <div className="scan-order-toggle" role="group" aria-label="Scan review order">
              <button
                type="button"
                aria-pressed={reviewOrder === 'flagged'}
                className={reviewOrder === 'flagged' ? 'scan-chip active' : 'scan-chip'}
                onClick={() => onReviewOrderChange('flagged')}
              >
                Flagged first
              </button>
              <button
                type="button"
                aria-pressed={reviewOrder === 'scan'}
                className={reviewOrder === 'scan' ? 'scan-chip active' : 'scan-chip'}
                onClick={() => onReviewOrderChange('scan')}
              >
                Scan order
              </button>
            </div>
          </div>
          <div className="scan-queue" role="group" aria-label="Scanned frames queue">
            {scannedItems.map((item, idx) => {
              const stateClass = !item.reading.readable
                ? 'unreadable'
                : item.verification.status === 'mismatch' ||
                    item.verification.cpUncertain ||
                    item.reading.uncertainFields.includes('form')
                  ? 'mismatch'
                  : item.verification.status === 'verified'
                    ? 'verified'
                    : 'neutral';
              const itemLabel =
                item.selectedSpecies?.name ?? item.reading.speciesName ?? `Frame ${idx + 1}`;
              return (
                <button
                  key={item.frame.id}
                  type="button"
                  aria-label={`Review ${itemLabel}`}
                  aria-pressed={idx === activeIndex}
                  className={`scan-queue-item ${idx === activeIndex ? 'active' : ''}`}
                  onClick={() => onSelectQueueItem(idx)}
                >
                  <img src={item.frame.dataUrl} alt="" />
                  <span>
                    <b>{itemLabel}</b>
                    <small>
                      <span className={`scan-dot ${stateClass}`} />
                      {item.reading.readable
                        ? item.appliedIvs
                          ? item.appliedIvs.join('/')
                          : 'No IVs'
                        : 'Unreadable'}
                    </small>
                  </span>
                </button>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
