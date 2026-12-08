import type { Species } from '../../types';
import type { IVSuggestion } from '../../lib/appraisalVerify';
import { overallIV } from '../../lib/calculator';
import type {
  EvaluatedLibraryEntry,
  LibraryComparison,
  LibraryEntry,
  TriageStatus,
} from '../../lib/library';
import { Icon } from '../Icon';

export function LibraryCard({
  entry: s,
  species,
  byId,
  evalItem,
  comp,
  isSelected,
  onToggleSelect,
  onSwitchForm,
  onApplySuggestion,
  onSetTriage,
  onOpen,
  onRemove,
}: {
  entry: LibraryEntry;
  species: Species | undefined;
  byId: Map<string, Species>;
  evalItem: EvaluatedLibraryEntry | undefined;
  comp: LibraryComparison | undefined;
  isSelected: boolean;
  onToggleSelect: (id: string) => void;
  onSwitchForm: (entry: LibraryEntry, nextSpeciesId: string) => void;
  onApplySuggestion: (entry: LibraryEntry, suggestion: IVSuggestion) => void;
  onSetTriage: (entry: LibraryEntry, next: Exclude<TriageStatus, 'undecided'>) => void;
  onOpen: (entry: LibraryEntry) => void;
  onRemove: (id: string) => void;
}) {
  const name = species?.name ?? s.speciesId;
  const verdictLabel = evalItem?.verdict?.verdict ?? s.verdict;
  const topRoles = (evalItem?.roles ?? []).slice(0, 3);
  const overall = overallIV(s.ivs);

  return (
    <article className={`saved-card ${isSelected ? 'selected' : ''}`}>
      <div className="library-card-head">
        <label className="library-card-select">
          <input
            type="checkbox"
            checked={isSelected}
            aria-label={`Select ${name} (${s.ivs.join('/')})`}
            onChange={() => onToggleSelect(s.id)}
          />
          <span className={`library-verdict verdict-pill-${verdictLabel.toLowerCase()}`}>
            {verdictLabel}
          </span>
        </label>
        <span className="small-note">{s.date.slice(0, 10)}</span>
      </div>

      <h2>{name}</h2>

      <p className="library-card-stats">
        <b>{s.ivs.join(' / ')}</b> ({overall.toFixed(1)}%)
        {s.cp ? <> · CP {s.cp.toLocaleString()}</> : null}
        {s.settings.currentLevel !== undefined ? (
          <> · Lv {s.settings.currentLevel}</>
        ) : (
          <> · Level {s.settings.maxLevel + (s.settings.bestBuddy ? 1 : 0)} max</>
        )}
      </p>

      <div className="scan-badges">
        {s.cpStatus === 'verified' && s.cp && (
          <span className="scan-badge verified">
            <Icon name="check" size={12} />
            CP {s.cp.toLocaleString()} verified
          </span>
        )}
        {s.cpStatus === 'mismatch' && (
          <span className="scan-badge mismatch">
            <Icon name="info" size={12} />
            CP mismatch
          </span>
        )}
        {s.cpStatus === 'unverified' && s.uncertainFields?.includes('cp') && (
          <span className="scan-badge mismatch">
            <Icon name="info" size={12} />
            CP uncertain
          </span>
        )}
        {s.cpStatus === 'unverified' && !s.uncertainFields?.includes('cp') && (
          <span className="scan-badge neutral">CP unverified</span>
        )}
        {s.uncertainFields?.includes('form') && (
          <span className="scan-badge mismatch">
            <Icon name="info" size={12} />
            Check form
          </span>
        )}
        {species?.shadow && <span className="scan-flag">Shadow</span>}
        {s.flags.shiny && <span className="scan-flag">Shiny</span>}
        {s.flags.costume && <span className="scan-flag">Costume</span>}
        {s.flags.maxBattle && <span className="scan-flag">Max</span>}
        {s.flags.alreadyTraded && <span className="scan-flag">Traded</span>}
      </div>

      {s.cpStatus === 'unverified' && s.uncertainFields?.includes('cp') && s.cpReason && (
        <p className="inline-warning">{s.cpReason}</p>
      )}

      {s.candidateIds && s.candidateIds.length > 1 && (
        <div className="scan-chip-row" role="group" aria-label={`Form options for ${name}`}>
          {s.candidateIds.map((cid) => {
            const cand = byId.get(cid);
            if (!cand) return null;
            return (
              <button
                key={cid}
                type="button"
                aria-pressed={s.speciesId === cid}
                className={s.speciesId === cid ? 'scan-chip active' : 'scan-chip'}
                onClick={() => onSwitchForm(s, cid)}
              >
                {cand.name}
              </button>
            );
          })}
        </div>
      )}

      {s.cpStatus === 'mismatch' && s.suggestions && s.suggestions.length > 0 && (
        <div className="scan-mismatch-box">
          {s.cpReason && <p className="inline-warning">{s.cpReason}</p>}
          <div className="scan-chip-row">
            {s.suggestions.slice(0, 4).map((suggestion) => (
              <button
                key={`${suggestion.ivs.join('/')}-${suggestion.level}`}
                type="button"
                className="scan-chip suggestion"
                onClick={() => onApplySuggestion(s, suggestion)}
              >
                <b>{suggestion.ivs.join('/')}</b> · Lv {suggestion.level}{' '}
                <small>({suggestion.changes.join(', ')})</small>
              </button>
            ))}
          </div>
        </div>
      )}

      {topRoles.length > 0 && (
        <ul className="library-roles">
          {topRoles.map((r) => (
            <li key={r.roleKey} className={r.meetsPreference ? 'good' : ''}>
              {r.label}
            </li>
          ))}
        </ul>
      )}

      {comp && comp.leaderRoles.length > 0 && (
        <p className="library-standing leader">
          #1 in library for{' '}
          {comp.leaderRoles
            .slice(0, 2)
            .map((r) => `${r.targetName} ${r.role}`)
            .join(', ')}
        </p>
      )}
      {comp && comp.leaderRoles.length === 0 && comp.outrankedBy.length > 0 && (
        <p className="library-standing outranked">
          Outranked in {comp.outrankedBy[0].targetName} {comp.outrankedBy[0].role} by{' '}
          {comp.outrankedBy[0].winnerLabel} ({comp.outrankedBy[0].winnerMetric})
        </p>
      )}

      <div className="library-triage-row" role="group" aria-label={`Decision for ${name}`}>
        {(
          [
            ['keep', 'Keep'],
            ['trade', 'Trade'],
            ['transfer', 'Transfer'],
          ] as const
        ).map(([val, label]) => (
          <button
            key={val}
            type="button"
            aria-pressed={s.triage === val}
            className={`library-triage-btn triage-${val} ${s.triage === val ? 'active' : ''}`}
            onClick={() => onSetTriage(s, val)}
          >
            {label}
          </button>
        ))}
      </div>

      <span className="small-note">Data {s.version}</span>

      <div className="library-card-footer">
        <button type="button" onClick={() => onOpen(s)}>
          Open assessment <Icon name="arrow" size={16} />
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label={`Remove saved ${name}`}
          onClick={() => onRemove(s.id)}
        >
          <Icon name="close" size={18} />
        </button>
      </div>
    </article>
  );
}
