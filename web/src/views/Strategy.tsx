import { useEffect, useRef, type CSSProperties } from 'react';
import { useEvidenceFlags, type EvidenceFlagsState } from '../logic/evidenceFlags.js';
import { plural } from '../logic/flows.js';
import { criterionLabel, formatValue } from '../logic/format.js';
import { useFindingIndex, usePersonas, useRecommendations, useScoringWeights, useStakeholderList } from '../logic/hooks.js';
import { pageInfo, workspaceHref } from '../logic/router.js';
import type { OpenStakeholderView, RecommendationView } from '../logic/types.js';
import { CriteriaRatings, CriterionRating } from './CriterionRating.js';
import { ClampedText } from './ClampedText.js';
import { EvidenceBadge } from './EvidenceChanged.js';
import { EvidenceDetails } from './EvidenceList.js';
import { LastReviewNote } from './LastReviewNote.js';
import { ListFilterBar, ShowMore, useListFilter, type FilterChoice } from './ListFilter.js';
import { PersonaPanel } from './personas/Panel.js';
import { StakeholderReads } from './stakeholders/Reads.js';

/**
 * Recommendations, the answer (docs/ui/information-architecture.md): the ranked list beside the one chosen
 * (`selected`, from `#/w/<ws>/strategy/<id>`; the first by default). The chosen one shows why it ranks there,
 * its evidence trail (finding → evidence, spec §7.3) and, apart and marked simulated, the persona panel and
 * stakeholder reads. Persona feedback never changes priority by default.
 */
export function Strategy({ wsId, selected }: { wsId: string; selected?: string }) {
  const recs = useRecommendations(wsId);
  const { recommendations, loading, error, reload } = recs;
  const index = useFindingIndex(wsId);
  const stakeholders = useStakeholderList(wsId);
  const ef = useEvidenceFlags(wsId);
  const { personas } = usePersonas(wsId);
  const personaNames = Object.fromEntries(personas.map((p) => [p.id, p.segment]));
  const list = useListFilter(recommendations, REC_CHOICES, (r) => `${r.title} ${r.summary}`);
  const listed = list.shown;
  const { setShowHidden } = recs;
  const pickedHidden = !!selected && recs.hiddenFailed.some((r) => r.id === selected);
  // A link to a failed recommendation shows it: the hidden list opens for it.
  useEffect(() => {
    if (pickedHidden) setShowHidden(true);
  }, [pickedHidden, setShowHidden]);
  const all = [...recommendations, ...recs.hiddenFailed];
  // A picked recommendation is shown whatever the filter. With none picked, the first one the filter lists.
  const current = selected ? all.find((r) => r.id === selected) : listed[0];
  const gone = !!selected && !loading && !error && !current;
  useSelectionFocus(selected);
  const rank = (r: RecommendationView) => recommendations.indexOf(r) + 1;
  /** The highest priority: each row's bar is its share of it. */
  const top = Math.max(0, ...recommendations.map((r) => r.priority));
  return (
    <div className={`answer-page${selected ? ' has-selection' : ''}`}>
      <p className="page-note">
        Ranked by priority, worked out from the evidence-backed criteria and your weights. Persona and stakeholder reactions are
        simulated and shown apart. By default they do not change priority.
      </p>
      {error && <div className="error">{error}</div>}
      {recs.actionError && <div className="error">{recs.actionError}</div>}
      {loading && recommendations.length === 0 && <div className="muted">Loading recommendations…</div>}
      {!loading && !error && recommendations.length === 0 && recs.hiddenCount === 0 && <NoRecommendations wsId={wsId} />}
      {recs.hiddenCount > 0 && (
        <p className="muted small">
          {plural(recs.hiddenCount, 'recommendation')} hidden (failed review or superseded by a later revision).{' '}
          {recs.hiddenFailed.length > 0 && (
            <label className="inline">
              <input
                type="checkbox"
                aria-label="show hidden recommendations"
                checked={recs.showHidden}
                onChange={(e) => recs.setShowHidden(e.currentTarget.checked)}
              />
              Show failed ({recs.hiddenFailed.length})
            </label>
          )}
        </p>
      )}
      {gone && (
        <p className="error">
          This recommendation is not listed any more (superseded by a later revision, or removed).{' '}
          <a href={workspaceHref(wsId, 'strategy')}>See all recommendations</a>
        </p>
      )}
      {all.length > 0 && (
        <div className="answer">
          <nav className="rec-list" aria-label="Recommendations by priority">
            <ListFilterBar f={list} label="recommendations" placeholder="Search titles and summaries" />
            {listed.length === 0 && <ShowMore f={list} noun="recommendation" />}
            <ol>
              {listed.map((r) => (
                <RecItem key={r.id} wsId={wsId} rec={r} rank={rank(r)} current={r === current} ef={ef} top={top} />
              ))}
            </ol>
            {recs.showHidden && recs.hiddenFailed.length > 0 && (
              <section className="hidden-recs" aria-label="Failed review (hidden)">
                <h2 className="list-heading">Failed review (hidden)</h2>
                <ol>
                  {recs.hiddenFailed.map((r) => (
                    <RecItem key={r.id} wsId={wsId} rec={r} current={r === current} ef={ef} top={top} />
                  ))}
                </ol>
              </section>
            )}
          </nav>
          {current && (
            <RecDetail
              key={current.id}
              wsId={wsId}
              rec={current}
              rank={recommendations.includes(current) ? rank(current) : undefined}
              of={recommendations.length}
              recs={recs}
              index={index}
              owners={stakeholders.ownOpen}
              personaNames={personaNames}
              ef={ef}
            />
          )}
        </div>
      )}
      <WeightsEditor wsId={wsId} onSaved={() => void reload()} />
    </div>
  );
}

const REC_CHOICES: FilterChoice<RecommendationView>[] = [
  { id: 'all', label: 'All', keep: () => true },
  { id: 'verified', label: 'Verified', keep: (r) => r.status === 'verified' },
  { id: 'unverified', label: 'Not verified', keep: (r) => r.status !== 'verified' },
];

/** A workspace with nothing to rank yet: where the answer comes from. */
function NoRecommendations({ wsId }: { wsId: string }) {
  return (
    <section className="empty-state">
      <h2>No recommendations yet</h2>
      <p>Recommendations appear after a research run has studied the market and checked what it found. To get there:</p>
      <ol>
        <li>
          Describe the business in the <a href={workspaceHref(wsId, 'interview')}>{pageInfo('interview').label}</a>.
        </li>
        <li>
          Start a run on <a href={workspaceHref(wsId, 'research')}>{pageInfo('research').label}</a>. The last phase writes the
          recommendations.
        </li>
      </ol>
    </section>
  );
}

function RecItem(props: { wsId: string; rec: RecommendationView; rank?: number; current: boolean; ef: EvidenceFlagsState; top: number }) {
  const { wsId, rec, rank, current, ef } = props;
  const share = props.top > 0 ? Math.max(0, rec.priority) / props.top : 0;
  const changed = ef.forItem('recommendation', rec.id).some((f) => f.status === 'open');
  return (
    <li className={`rec-item${current ? ' current' : ''}`}>
      <a href={workspaceHref(wsId, 'strategy', rec.id)} aria-current={current ? 'true' : undefined}>
        <span className="rec-rank">{rank ?? '–'}</span>
        <span className="rec-main">
          <span className="rec-title">{rec.title}</span>
          <span className="rec-meta">
            {rec.status && <StatusMark status={rec.status} />}
            <span>{plural(rec.findingIds.length, 'finding')}</span>
            {changed && <span className="marking changed">evidence changed</span>}
          </span>
        </span>
        <span className="rec-priority" title="Priority">
          {formatValue(rec.priority)}
          <span className="priority-bar" aria-hidden="true" style={{ '--share': share } as CSSProperties} />
        </span>
      </a>
    </li>
  );
}

/** The closed reactions' line: how many persona reactions there are (stakeholder reads load when opened). */
function reactionsSummary(r: RecommendationView): string {
  const n = r.personaFeedback.length;
  return n ? `Show ${plural(n, 'persona reaction')} and the stakeholder reads` : 'Show the stakeholder reads (no persona reaction)';
}

/**
 * Keyboard and screen-reader focus follows the pick: a newly picked recommendation's heading takes focus (on a
 * narrow screen the list is gone, so focus would fall to the page), and going back to the list returns focus to the
 * link of the one that was open.
 */
function useSelectionFocus(selected: string | undefined) {
  const previous = useRef<string | undefined>(undefined);
  useEffect(() => {
    const before = previous.current;
    if (selected && selected !== before) {
      // The heading appears once the list has loaded: until then, try again on the next render.
      const heading = document.getElementById(`rec-${selected}`);
      if (!heading) return;
      heading.focus({ preventScroll: true });
      heading.scrollIntoView?.({ block: 'nearest' });
      previous.current = selected;
    } else if (!selected && before) {
      const link = [...document.querySelectorAll<HTMLAnchorElement>('.rec-item a')].find((a) => a.getAttribute('href')?.endsWith(`/${before}`));
      link?.focus();
      previous.current = undefined;
    }
  });
}

/** Characters past which a summary is clamped to its first lines, so the evidence trail stays near the top. */
const SUMMARY_CLAMP = 360;

/** A status written out with its mark (the mark's shape is in the legend). */
export function StatusMark({ status }: { status: string }) {
  return <span className={`status ${status}`}>{status.replace(/_/g, ' ')}</span>;
}

function RecDetail(props: {
  wsId: string;
  rec: RecommendationView;
  rank: number | undefined;
  of: number;
  recs: ReturnType<typeof useRecommendations>;
  index: ReturnType<typeof useFindingIndex>;
  owners: OpenStakeholderView[];
  personaNames: Record<string, string>;
  ef: EvidenceFlagsState;
}) {
  const { wsId, rec: r, recs } = props;
  return (
    <article className="rec-detail" aria-labelledby={`rec-${r.id}`}>
      <a className="back-link" href={workspaceHref(wsId, 'strategy')}>
        All recommendations
      </a>
      <header className="rec-head">
        <h2 id={`rec-${r.id}`} tabIndex={-1}>
          {props.rank !== undefined && (
            <span className="rec-head-rank" aria-hidden="true">
              {props.rank}
            </span>
          )}
          {r.title}
        </h2>
        <div className="rec-marks">
          <span className="rec-standing">{props.rank !== undefined ? `Priority ${formatValue(r.priority)}, ${props.rank} of ${props.of}` : 'Not ranked: failed review'}</span>
          {r.status && <StatusMark status={r.status} />} <EvidenceBadge ef={props.ef} wsId={wsId} itemType="recommendation" itemId={r.id} />
        </div>
        <ClampedText className="rec-summary" text={r.summary} clampAt={SUMMARY_CLAMP} />
      </header>

      {recs.needsReviewFlag(r) && r.lastReview && <LastReviewNote review={r.lastReview} wsId={wsId} />}

      <section className="rec-section" aria-labelledby={`trail-${r.id}`}>
        <h3 id={`trail-${r.id}`}>Evidence trail</h3>
        <EvidenceTrail ids={r.findingIds} index={props.index} wsId={wsId} />
      </section>

      <section className="rec-section" aria-labelledby={`why-${r.id}`}>
        <h3 id={`why-${r.id}`}>Why it ranks here</h3>
        <p className="muted small">Agree or disagree with each value. Your ratings are logged and teach the agents.</p>
        <div className="why-grid">
          <CriterionRating workspaceId={wsId} targetType="recommendation" targetId={r.id} criterion="priority" agentValue={r.priority} />
          <CriteriaRatings workspaceId={wsId} targetType="recommendation" targetId={r.id} criteria={r.criteria} />
        </div>
      </section>

      <section className="rec-section simulated-zone" aria-labelledby={`sim-${r.id}`}>
        <h3 id={`sim-${r.id}`}>
          Simulated reactions <span className="marking simulated">simulated, not evidence</span>
        </h3>
        <PanelToggle rec={r} used={recs.usedInPanel(r)} saving={recs.saving} onChange={(include) => void recs.setInclude(r.id, include)} />
        {/* Long: the reactions open on demand, so the evidence stays the first thing read. */}
        <details className="reactions">
          <summary>{reactionsSummary(r)}</summary>
          <div className="persona-reactions">
            <PersonaPanel wsId={wsId} rec={r} names={props.personaNames} />
          </div>
          <StakeholderReads wsId={wsId} recId={r.id} owners={props.owners} />
        </details>
      </section>
    </article>
  );
}

function WeightsEditor({ wsId, onSaved }: { wsId: string; onSaved: () => void }) {
  const w = useScoringWeights(wsId);
  return (
    <details className="weights">
      <summary>Priority weights</summary>
      <p className="muted">
        Weights apply to all workspaces. Saving rescores every recommendation and is logged as a decision. Persona weight is the
        share of simulated feedback in priority (default 0).
      </p>
      {w.error && <div className="error">{w.error}</div>}
      <table className="weights-table">
        <thead>
          <tr>
            <th>Criterion</th>
            <th className="num">Weight</th>
            {w.proposed && <th className="num">Proposed from your ratings</th>}
          </tr>
        </thead>
        <tbody>
          {w.keys.map((k) => (
            <tr key={k}>
              <td>{criterionLabel(k)}</td>
              <td className="num">
                <input
                  type="number"
                  min={0}
                  step={0.1}
                  aria-label={`weight ${k}`}
                  className={`narrow${w.invalid.includes(k) ? ' invalid' : ''}`}
                  value={w.values[k]}
                  onChange={(e) => w.set(k, e.target.value)}
                />
              </td>
              {w.proposed && <td className="num">{formatValue(w.proposed[k])}</td>}
            </tr>
          ))}
          <tr>
            <td>
              personaWeight <span className="marking simulated">simulated</span>
            </td>
            <td className="num">
              <input
                type="number"
                min={0}
                step={0.1}
                aria-label="persona weight"
                className={`narrow${w.invalid.includes('personaWeight') ? ' invalid' : ''}`}
                value={w.values.personaWeight}
                onChange={(e) => w.set('personaWeight', e.target.value)}
              />
            </td>
            {w.proposed && <td />}
          </tr>
        </tbody>
      </table>
      {w.invalid.length > 0 && <div className="error">Weights must be numbers ≥ 0: {w.invalid.join(', ')}</div>}
      <div className="row">
        <button className="primary" disabled={!w.dirty || w.invalid.length > 0 || w.saving} onClick={() => void w.save().then((ok) => ok && onSaved())}>
          {w.saving ? 'Saving…' : 'Save weights'}
        </button>
        <button disabled={!w.hasProposal} onClick={w.adoptProposed}>
          Use proposed
        </button>
        <button disabled={!w.dirty} onClick={w.revert}>
          Revert
        </button>
        {w.savedDecisionId && <span className="muted">saved (decision {w.savedDecisionId})</span>}
      </div>
    </details>
  );
}

/** Whether the recommendation goes to the persona panel (verified by default; user override). */
function PanelToggle({
  rec,
  used,
  saving,
  onChange,
}: {
  rec: RecommendationView;
  used: boolean;
  saving: boolean;
  onChange: (include: boolean | null) => void;
}) {
  return (
    <div className="include-toggle">
      <label className="inline">
        <input
          type="checkbox"
          aria-label={`use ${rec.id} in persona panel`}
          checked={used}
          disabled={saving}
          onChange={(e) => onChange(e.currentTarget.checked)}
        />
        Use in persona panel
        <span className="muted">
          {rec.includeOverride !== undefined ? ' (your override)' : rec.status && rec.status !== 'verified' ? ' (excluded: not verified)' : ''}
        </span>
      </label>
      {rec.includeOverride !== undefined && (
        <button className="link" disabled={saving} onClick={() => onChange(null)}>
          reset to default
        </button>
      )}
    </div>
  );
}

/**
 * Recommendation → findings → evidence (spec §7.3), drawn as a surveyed route: one waypoint per cited
 * finding, the line solid past a verified one and dashed past any other. Each waypoint opens its evidence and
 * links to the finding and the task that found it. Findings of other nodes of the business tree are tagged
 * with their source node.
 */
function EvidenceTrail({ ids, index, wsId }: { ids: string[]; index: ReturnType<typeof useFindingIndex>; wsId: string }) {
  if (ids.length === 0) return <p className="muted">No findings cited.</p>;
  if (index.error) return <div className="error">Could not load the cited findings: {index.error}</div>;
  const { found, missing } = index.resolve(ids);
  // Until the findings are loaded, a cited id is not yet "not found".
  if (index.loading && found.length < ids.length) return <p className="muted">Loading the cited findings…</p>;
  return (
    <ol className="route" aria-label={`${plural(ids.length, 'finding')} cited`}>
      {found.map((f) => {
        const node = f.sourceWorkspaceId ?? wsId;
        return (
          <li key={f.id} className={`waypoint ${f.status}`}>
            <div className="waypoint-claim">
              <b>{f.subject}</b>: {f.claim}
            </div>
            <div className="waypoint-meta">
              <StatusMark status={f.status} />
              {f.sourceWorkspaceId && f.sourceWorkspaceId !== wsId && <span className="tag">from {f.sourceWorkspaceId}</span>}
              <a href={workspaceHref(node, 'findings', f.id)} aria-label={`finding: ${f.subject}`}>
                finding
              </a>
              <a href={workspaceHref(node, 'research', f.runId, f.taskId)} aria-label={`task that found ${f.subject}`}>
                task
              </a>
            </div>
            <EvidenceDetails className="waypoint-evidence" ids={f.evidence} />
          </li>
        );
      })}
      {missing.map((id) => (
        <li key={id} className="waypoint missing">
          <span className="muted">{id} (not found)</span>
        </li>
      ))}
    </ol>
  );
}
