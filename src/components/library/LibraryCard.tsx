import { useId, useMemo, useState } from 'react';
import type { CollectionFlags, IVs, Species } from '../../types';
import type { IVSuggestion } from '../../lib/appraisalVerify';
import { overallIV } from '../../lib/calculator';
import { searchSpecies } from '../../lib/search';
import type {
  EvaluatedLibraryEntry,
  LibraryComparison,
  LibraryEntry,
  TriageStatus,
} from '../../lib/library';
import { formatTimestamp } from '../scanner/scannerHelpers';
import { Icon } from '../Icon';

export type EditableLibraryFlags = Pick<
  CollectionFlags,
  'shiny' | 'costume' | 'rare' | 'sentimental' | 'maxBattle' | 'xxl' | 'alreadyTraded'
>;

export type LibraryEntryFixPatch = {
  speciesId: string;
  ivs: IVs;
  cp: number | null;
  flags: EditableLibraryFlags;
};

const EDITABLE_TAG_FIELDS: ReadonlyArray<[keyof EditableLibraryFlags, string]> = [
  ['shiny', 'Shiny'],
  ['xxl', 'XXL'],
  ['costume', 'Costume'],
  ['maxBattle', 'Max'],
  ['alreadyTraded', 'Traded'],
  ['rare', 'Rare'],
  ['sentimental', 'Sentimental'],
];

function parseIvField(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d{1,2}$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isInteger(n) && n >= 0 && n <= 15 ? n : null;
}

function parseCpField(raw: string): { valid: boolean; value: number | null } {
  const trimmed = raw.trim();
  if (!trimmed) return { valid: true, value: null };
  if (!/^\d{2,4}$/.test(trimmed)) return { valid: false, value: null };
  const n = Number(trimmed);
  return Number.isInteger(n) && n >= 10 && n <= 9999
    ? { valid: true, value: n }
    : { valid: false, value: null };
}

function extractEditableFlags(flags: CollectionFlags): EditableLibraryFlags {
  return {
    shiny: Boolean(flags.shiny),
    costume: Boolean(flags.costume),
    rare: Boolean(flags.rare),
    sentimental: Boolean(flags.sentimental),
    maxBattle: Boolean(flags.maxBattle),
    xxl: Boolean(flags.xxl),
    alreadyTraded: Boolean(flags.alreadyTraded),
  };
}

export function LibraryCard({
  entry: s,
  species,
  speciesList,
  byId,
  catalogVersion,
  evalItem,
  comp,
  isSelected,
  onToggleSelect,
  onSwitchForm,
  onApplySuggestion,
  onClearCoveredCp,
  onSaveFix,
  onSetTriage,
  onOpen,
  onRemove,
}: {
  entry: LibraryEntry;
  species: Species | undefined;
  speciesList: Species[];
  byId: Map<string, Species>;
  catalogVersion: string;
  evalItem: EvaluatedLibraryEntry | undefined;
  comp: LibraryComparison | undefined;
  isSelected: boolean;
  onToggleSelect: (id: string) => void;
  onSwitchForm: (entry: LibraryEntry, nextSpeciesId: string) => void;
  onApplySuggestion: (entry: LibraryEntry, suggestion: IVSuggestion) => void;
  onClearCoveredCp: (entry: LibraryEntry) => void;
  onSaveFix: (entry: LibraryEntry, patch: LibraryEntryFixPatch) => void;
  onSetTriage: (entry: LibraryEntry, next: Exclude<TriageStatus, 'undecided'>) => void;
  onOpen: (entry: LibraryEntry) => void;
  onRemove: (id: string) => void;
}) {
  const fixId = useId();
  const [editing, setEditing] = useState(false);
  const [speciesQuery, setSpeciesQuery] = useState('');
  const [draftSpeciesId, setDraftSpeciesId] = useState(s.speciesId);
  const [draftIvs, setDraftIvs] = useState<[string, string, string]>([
    String(s.ivs[0]),
    String(s.ivs[1]),
    String(s.ivs[2]),
  ]);
  const [draftCp, setDraftCp] = useState(s.cp ? String(s.cp) : '');
  const [draftFlags, setDraftFlags] = useState<EditableLibraryFlags>(() =>
    extractEditableFlags(s.flags),
  );

  const name = species?.name ?? s.speciesId;
  const verdictLabel = evalItem?.verdict?.verdict ?? s.verdict;
  const topRoles = (evalItem?.roles ?? []).slice(0, 3);
  const overall = overallIV(s.ivs);
  const hasCoveredCp = s.cpStatus === 'unverified' && Boolean(s.uncertainFields?.includes('cp'));
  const needsFix =
    s.cpStatus === 'mismatch' ||
    Boolean(s.uncertainFields?.some((f) => f === 'cp' || f === 'form'));

  const draftSpecies = byId.get(draftSpeciesId) ?? species;
  const isDraftShadow = draftSpecies?.shadow === true;
  const shadowCounterpartId = draftSpecies
    ? isDraftShadow
      ? draftSpecies.id.endsWith('_shadow')
        ? draftSpecies.id.slice(0, -'_shadow'.length)
        : null
      : `${draftSpecies.id}_shadow`
    : null;
  const shadowCounterpart = shadowCounterpartId ? (byId.get(shadowCounterpartId) ?? null) : null;

  const speciesOptions = useMemo(() => {
    if (!editing) return [];
    const trimmed = speciesQuery.trim();
    const list: Species[] = [];
    const seen = new Set<string>();
    const add = (sp: Species | undefined) => {
      if (!sp || seen.has(sp.id)) return;
      seen.add(sp.id);
      list.push(sp);
    };
    if (trimmed) {
      for (const match of searchSpecies(speciesList, trimmed, 25)) add(match);
      add(byId.get(draftSpeciesId));
      return list;
    }
    const activeSpecies = byId.get(draftSpeciesId) ?? species;
    add(activeSpecies);
    for (const cid of s.candidateIds ?? []) add(byId.get(cid));
    if (activeSpecies) {
      for (const sameDex of speciesList) {
        if (sameDex.dex === activeSpecies.dex) add(sameDex);
      }
    }
    return list;
  }, [editing, speciesQuery, speciesList, byId, draftSpeciesId, species, s.candidateIds]);

  function openEditor() {
    setSpeciesQuery('');
    setDraftSpeciesId(s.speciesId);
    setDraftIvs([String(s.ivs[0]), String(s.ivs[1]), String(s.ivs[2])]);
    setDraftCp(s.cp ? String(s.cp) : '');
    setDraftFlags(extractEditableFlags(s.flags));
    setEditing(true);
  }

  function toggleEditor() {
    if (editing) setEditing(false);
    else openEditor();
  }

  const parsedAtk = parseIvField(draftIvs[0]);
  const parsedDef = parseIvField(draftIvs[1]);
  const parsedHp = parseIvField(draftIvs[2]);
  const parsedCp = parseCpField(draftCp);
  const ivsValid = parsedAtk !== null && parsedDef !== null && parsedHp !== null;
  const canSaveFix = ivsValid && parsedCp.valid && Boolean(byId.get(draftSpeciesId));

  function handleSpeciesQueryChange(nextQuery: string) {
    setSpeciesQuery(nextQuery);
    const trimmed = nextQuery.trim();
    if (!trimmed) return;
    const matches = searchSpecies(speciesList, trimmed, 25);
    if (matches.length > 0 && !matches.some((m) => m.id === draftSpeciesId)) {
      setDraftSpeciesId(matches[0].id);
    }
  }

  function submitFix(e: React.FormEvent) {
    e.preventDefault();
    if (!canSaveFix || parsedAtk === null || parsedDef === null || parsedHp === null) return;
    onSaveFix(s, {
      speciesId: draftSpeciesId,
      ivs: [parsedAtk, parsedDef, parsedHp],
      cp: parsedCp.value,
      flags: draftFlags,
    });
    setEditing(false);
  }

  const metaParts: string[] = [];
  if (s.frameNumber !== undefined) metaParts.push(`Frame #${s.frameNumber}`);
  if (s.timestampSec !== undefined) metaParts.push(formatTimestamp(s.timestampSec));
  if (!metaParts.length) metaParts.push(s.date.slice(0, 10));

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
        <button
          type="button"
          aria-expanded={editing}
          className={`library-btn library-card-edit-btn ${needsFix && !editing ? 'needs-fix' : ''}`}
          onClick={toggleEditor}
        >
          {editing ? 'Close' : needsFix ? 'Edit / Fix' : 'Edit'}
        </button>
      </div>

      <div className="library-card-title">
        <h2>{name}</h2>
        {species && <span className="library-dex-num">#{species.dex}</span>}
      </div>

      <p className="library-card-stats">
        <b>{s.ivs.join(' / ')}</b> ({overall.toFixed(1)}%)
        {s.cp ? <> · CP {s.cp.toLocaleString()}</> : null}
        {s.settings.currentLevel !== undefined ? <> · Lv {s.settings.currentLevel}</> : null}
      </p>

      <span className="small-note library-card-meta">{metaParts.join(' · ')}</span>

      {editing ? (
        <form className="library-fix-panel" aria-label={`Edit ${name}`} onSubmit={submitFix}>
          <label className="library-fix-field" htmlFor={`${fixId}-species-search`}>
            <span>Species / form</span>
            <input
              id={`${fixId}-species-search`}
              type="search"
              placeholder="Search any species or form…"
              value={speciesQuery}
              onChange={(e) => handleSpeciesQueryChange(e.target.value)}
            />
          </label>
          <label className="library-fix-field" htmlFor={`${fixId}-species-select`}>
            <span className="sr-only">Choose matched species or form</span>
            <select
              id={`${fixId}-species-select`}
              value={draftSpeciesId}
              onChange={(e) => setDraftSpeciesId(e.target.value)}
            >
              {speciesOptions.map((sp) => (
                <option key={sp.id} value={sp.id}>
                  {sp.name}
                </option>
              ))}
            </select>
          </label>

          <div className="library-fix-iv-grid">
            {(
              [
                ['Attack', 0],
                ['Defense', 1],
                ['HP', 2],
              ] as const
            ).map(([label, idx]) => (
              <label key={label} className="library-fix-field" htmlFor={`${fixId}-iv-${idx}`}>
                <span>{label}</span>
                <input
                  id={`${fixId}-iv-${idx}`}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={15}
                  value={draftIvs[idx]}
                  onChange={(e) =>
                    setDraftIvs((prev) => {
                      const next: [string, string, string] = [...prev];
                      next[idx] = e.target.value;
                      return next;
                    })
                  }
                />
              </label>
            ))}
          </div>

          <div className="library-fix-cp-row">
            <label className="library-fix-field" htmlFor={`${fixId}-cp`}>
              <span>CP (blank to clear)</span>
              <input
                id={`${fixId}-cp`}
                type="number"
                inputMode="numeric"
                min={10}
                max={9999}
                placeholder="Unknown / covered"
                value={draftCp}
                onChange={(e) => setDraftCp(e.target.value)}
              />
            </label>
            {draftCp !== '' && (
              <button
                type="button"
                className="library-btn library-fix-clear-cp"
                onClick={() => setDraftCp('')}
              >
                Clear CP
              </button>
            )}
          </div>

          <fieldset className="library-fix-tags">
            <legend>Tags</legend>
            <div className="library-fix-tag-grid">
              {shadowCounterpart && (
                <label className="library-fix-check">
                  <input
                    type="checkbox"
                    checked={isDraftShadow}
                    onChange={() => setDraftSpeciesId(shadowCounterpart.id)}
                  />
                  <span>Shadow</span>
                </label>
              )}
              {EDITABLE_TAG_FIELDS.map(([key, label]) => (
                <label key={key} className="library-fix-check">
                  <input
                    type="checkbox"
                    checked={Boolean(draftFlags[key])}
                    onChange={(e) =>
                      setDraftFlags((prev) => ({ ...prev, [key]: e.target.checked }))
                    }
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </fieldset>

          {(!ivsValid || !parsedCp.valid) && (
            <p className="field-error">
              {!ivsValid
                ? 'Enter whole IVs from 0 to 15.'
                : 'Enter CP from 10 to 9999, or leave blank.'}
            </p>
          )}

          <div className="library-fix-actions">
            <button type="submit" className="library-btn primary" disabled={!canSaveFix}>
              Save changes
            </button>
            <button type="button" className="library-btn" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="scan-badges">
            {s.cpStatus === 'verified' && s.cp && (
              <span className="scan-badge verified">
                <Icon name="check" size={12} />
                CP verified
              </span>
            )}
            {s.cpStatus === 'mismatch' && (
              <span className="scan-badge mismatch">
                <Icon name="info" size={12} />
                CP mismatch
              </span>
            )}
            {hasCoveredCp && (
              <span className="scan-badge mismatch">
                <Icon name="info" size={12} />
                CP uncertain
              </span>
            )}
            {s.uncertainFields?.includes('form') && (
              <span className="scan-badge mismatch">
                <Icon name="info" size={12} />
                Check form
              </span>
            )}
            {species?.shadow && <span className="scan-flag">Shadow</span>}
            {s.flags.shiny && <span className="scan-flag">Shiny</span>}
            {s.flags.xxl && <span className="scan-flag">XXL</span>}
            {s.flags.costume && <span className="scan-flag">Costume</span>}
            {s.flags.maxBattle && <span className="scan-flag">Max</span>}
            {s.flags.alreadyTraded && <span className="scan-flag">Traded</span>}
            {s.flags.rare && <span className="scan-flag">Rare</span>}
            {s.flags.sentimental && <span className="scan-flag">Sentimental</span>}
          </div>

          {hasCoveredCp && (
            <div className="library-fix-callout">
              {s.cpReason && <p className="inline-warning">{s.cpReason}</p>}
              <button
                type="button"
                className="scan-chip suggestion"
                onClick={() => onClearCoveredCp(s)}
              >
                Keep IVs (clear CP warning)
              </button>
            </div>
          )}

          {needsFix && s.candidateIds && s.candidateIds.length > 1 && (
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

          {s.cpStatus === 'mismatch' &&
            (s.cpReason || (s.suggestions && s.suggestions.length > 0)) && (
              <div className="scan-mismatch-box">
                {s.cpReason && <p className="inline-warning">{s.cpReason}</p>}
                {s.suggestions && s.suggestions.length > 0 && (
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
                )}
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
              #1 ·{' '}
              {comp.leaderRoles
                .slice(0, 2)
                .map((r) => `${r.targetName} ${r.role}`)
                .join(', ')}
            </p>
          )}
          {comp && comp.leaderRoles.length === 0 && comp.outrankedBy.length > 0 && (
            <p className="library-standing outranked">
              Outranked ({comp.outrankedBy[0].targetName} {comp.outrankedBy[0].role}) by{' '}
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

          {s.version !== catalogVersion && <span className="small-note">Older snapshot</span>}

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
        </>
      )}
    </article>
  );
}
