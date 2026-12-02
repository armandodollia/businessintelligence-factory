import { useEffect, useRef } from 'react';
import { shortDate } from '../logic/format.js';
import { findingCriteriaKeys, useFindings } from '../logic/hooks.js';
import type { FindingView, Symptom } from '../logic/types.js';
import { CriteriaRatings } from './CriterionRating.js';
import { EvidenceDetails, EvidenceList } from './EvidenceList.js';
import { ListFilterBar, ShowMore, useListFilter, type FilterChoice } from './ListFilter.js';
import { Hypotheses } from './Hypotheses.js';
import { LastReviewNote } from './LastReviewNote.js';

/** The id of a finding's card: a link from a recommendation's evidence trail (`#/w/<ws>/findings/<id>`) scrolls to it. */
export const findingRowId = (findingId: string): string => `finding-${findingId}`;

/** `focus`: the finding a link points at; it is scrolled to and marked. */
export function Findings({ wsId, focus }: { wsId: string; focus?: string }) {
  const f = useFindings(wsId);
  const list = useListFilter(f.findings, findingChoices(f.usedInSynthesis), (x) => `${x.subject} ${x.claim}`, FINDINGS_PAGE);
  const focusAt = list.matching.findIndex((x) => x.id === focus);
  const focusExists = f.findings.some((x) => x.id === focus);
  const { reveal, setChoice, setQuery } = list;
  // Once per link: after it has landed, the owner's own filter choices are left alone.
  const landed = useRef<string | undefined>(undefined);
  useEffect(() => {
    // Leaving the link (the plain list) ends it: coming back to it (Back) lands it again.
    if (!focus) landed.current = undefined;
    if (!focus || landed.current === focus) return;
    if (focusAt >= 0) {
      reveal(focusAt);
      landed.current = focus;
    } else if (focusExists) {
      // The filter or search hides the linked finding: show everything so the link lands.
      setChoice('all');
      setQuery('');
    }
  }, [focus, focusAt, focusExists, reveal, setChoice, setQuery]);
  const focusShown = list.shown.some((x) => x.id === focus);
  useEffect(() => {
    const card = focus && focusShown ? document.getElementById(findingRowId(focus)) : null;
    card?.scrollIntoView?.({ block: 'center' });
    card?.focus({ preventScroll: true });
  }, [focus, focusShown]);
  return (
    <div>
      {f.error && <div className="error">{f.error}</div>}
      {f.actionError && <div className="error">{f.actionError}</div>}
      {f.loading && <div className="muted">loading…</div>}

      <div className="split even">
        <SymptomList wsId={wsId} title="What's going badly" items={f.symptoms} />
        <SymptomList wsId={wsId} title="What's going well" items={f.strengths} />
      </div>

      <Hypotheses wsId={wsId} />

      <h2>Findings ({f.findings.length})</h2>
      <ListFilterBar f={list} label="findings" placeholder="Search subjects and claims" />
      {list.shown.map((x) => (
        <div key={x.id} id={findingRowId(x.id)} className={`card${x.id === focus ? ' focus' : ''}`} tabIndex={x.id === focus ? -1 : undefined}>
          <div>
            <b>{x.subject}</b> <span className={`status ${x.status}`}>{x.status}</span>{' '}
            <span className="muted">{shortDate(x.createdAt)}</span>
          </div>
          <p>{x.claim}</p>
          <label className="muted">
            <input
              type="checkbox"
              aria-label={`use ${x.id} in synthesis`}
              checked={f.usedInSynthesis(x)}
              disabled={f.saving || x.status === 'superseded'}
              onChange={(e) => void f.setIncludeInSynthesis(x.id, e.currentTarget.checked)}
            />{' '}
            Use in recommendations
            {x.status === 'superseded'
              ? ' (excluded: superseded by a later revision)'
              : x.includeInSynthesis !== undefined
                ? ' (your override)'
                : x.status === 'verified'
                  ? ''
                  : ' (excluded: not verified)'}
          </label>{' '}
          {x.includeInSynthesis !== undefined && (
            <button className="link" disabled={f.saving} onClick={() => void f.setIncludeInSynthesis(x.id, null)}>
              reset to default
            </button>
          )}
          {x.status !== 'verified' && x.lastReview && <LastReviewNote review={x.lastReview} wsId={wsId} />}
          <CriteriaRatings workspaceId={wsId} targetType="finding" targetId={x.id} criteria={x.criteria} only={findingCriteriaKeys(x.criteria)} />
          <EvidenceDetails ids={x.evidence} />
        </div>
      ))}
      <ShowMore f={list} noun="finding" />
    </div>
  );
}

/** Findings shown at once: a full run has over a thousand. */
const FINDINGS_PAGE = 50;

const findingChoices = (used: (x: FindingView) => boolean): FilterChoice<FindingView>[] => [
  { id: 'all', label: 'All', keep: () => true },
  { id: 'verified', label: 'Verified', keep: (x) => x.status === 'verified' },
  { id: 'unverified', label: 'Not verified', keep: (x) => x.status !== 'verified' },
  { id: 'used', label: 'Used in recommendations', keep: used },
];

function SymptomList({ wsId, title, items }: { wsId: string; title: string; items: Symptom[] }) {
  return (
    <section>
      <h2>{title}</h2>
      {items.length === 0 && <p className="muted">none yet</p>}
      {items.map((s) => (
        <div key={s.id} className="card">
          <b>{s.title}</b>
          <p className="muted">{s.detail}</p>
          <CriteriaRatings workspaceId={wsId} targetType="symptom" targetId={s.id} criteria={s.criteria} />
          {s.evidence.length > 0 && <EvidenceList ids={s.evidence} />}
        </div>
      ))}
    </section>
  );
}
