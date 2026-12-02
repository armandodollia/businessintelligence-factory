import { Fragment, useEffect, useState } from 'react';
import { isCouncilReviewed, reviewDecisionLabel } from '../logic/council.js';
import { changedArtifactLabel, describeEvent, eventRunId, payloadText, shortDate, summarize, toggle } from '../logic/format.js';
import { artifactUrl, useChanges, useDecisions, useForm, useResearch } from '../logic/hooks.js';
import { researchRunning, STOP_RESEARCH_NOTE, taskRowId } from '../logic/research.js';
import { isWithheld } from '../logic/stakeholders.js';
import { ALL_PHASES, OPTIONAL_PHASES, type ResearchPhase } from '../logic/types.js';
import { CouncilTable } from './CouncilTable.js';
import { PendingRequests } from './PendingRequests.js';
import { Withheld } from './Withheld.js';

/** `path`: `<runId>/<taskId>` of a link to one task (`taskHref`): that run is shown and the task marked. */
export function Research({ wsId, path }: { wsId: string; path?: string[] }) {
  const r = useResearch(wsId);
  const [focusRun, focusTask] = path ?? [];
  const { selectRun } = r;
  useEffect(() => {
    if (focusRun) selectRun(focusRun);
  }, [focusRun, selectRun]);
  const focusShown = r.tasks.some((t) => t.id === focusTask);
  useEffect(() => {
    const row = focusTask && focusShown ? document.getElementById(taskRowId(focusTask)) : null;
    row?.scrollIntoView?.({ block: 'center' });
    row?.focus({ preventScroll: true });
  }, [focusTask, focusShown]);
  const plan = useDecisions(wsId, 'task_proposal');
  const reviews = useDecisions(wsId, 'review');
  const form = useForm({ phases: [...ALL_PHASES] as ResearchPhase[] });
  const phases = form.values.phases;
  // Review council: the tasks whose council table is open (it is loaded when it is opened).
  const [councils, setCouncils] = useState<string[]>([]);
  // "Stop research" asks once before it stops.
  const [confirmingStop, setConfirmingStop] = useState(false);
  const running = researchRunning(r.runs);

  return (
    <div>
      <PendingRequests wsId={wsId} />
      {r.error && <div className="error">{r.error}</div>}

      <section>
        <h2>Start a run</h2>
        <div className="row wrap">
          {[...OPTIONAL_PHASES, ...ALL_PHASES].map((p) => (
            <label key={p} className="inline">
              <input type="checkbox" checked={phases.includes(p)} onChange={() => form.set('phases', toggle(phases, p))} />
              {p}
            </label>
          ))}
        </div>
        <button className="primary" disabled={r.starting || phases.length === 0} onClick={() => void r.start(phases)}>
          {r.starting ? 'Starting…' : 'Start research'}
        </button>
      </section>

      {(running || r.stopping) && (
        <section>
          <h2>Research is running</h2>
          {!confirmingStop && (
            <button disabled={r.stopping} onClick={() => setConfirmingStop(true)}>
              {r.stopping ? 'Stopping…' : 'Stop research'}
            </button>
          )}
          {confirmingStop && (
            <div>
              <p>{STOP_RESEARCH_NOTE}</p>
              <div className="row">
                <button
                  className="primary"
                  onClick={() => {
                    setConfirmingStop(false);
                    void r.stop();
                  }}
                >
                  Yes, stop it
                </button>
                <button onClick={() => setConfirmingStop(false)}>Keep it running</button>
              </div>
            </div>
          )}
        </section>
      )}

      <WhatChanged wsId={wsId} />

      <section>
        <h2>Runs</h2>
        {r.runs.length === 0 && <p className="muted">No runs yet.</p>}
        <ul className="plain">
          {r.runs.map((run) => (
            <li key={run.id}>
              <button className={`link ${run.id === r.selectedRunId ? 'current' : ''}`} onClick={() => r.selectRun(run.id)}>
                {run.phase} — {run.status}
              </button>{' '}
              <span className="muted">
                {shortDate(run.startedAt)}
                {run.endedAt ? ` → ${shortDate(run.endedAt)}` : ''}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h2>Tasks</h2>
        <table>
          <thead>
            <tr>
              <th>Phase</th>
              <th>Type</th>
              <th>Subject / brief</th>
              <th>Model</th>
              <th>Round</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {r.tasks.map((t) => (
              <Fragment key={t.id}>
                <tr id={taskRowId(t.id)} className={t.id === focusTask ? 'focus' : undefined} tabIndex={t.id === focusTask ? -1 : undefined}>
                  <td>{t.phase}</td>
                  <td>{t.type}</td>
                  <td>
                    {isWithheld(t) ? (
                      <Withheld />
                    ) : (
                      <>
                        {t.subject && <b>{t.subject} </b>}
                        <span className="muted">{summarize(t.brief, 160)}</span>
                      </>
                    )}
                  </td>
                  <td>
                    {t.model.provider}/{t.model.model}
                  </td>
                  <td>{t.round}</td>
                  <td>
                    <span className={`status ${t.status}`}>{t.status}</span>
                    {/* Review council: a council-reviewed task shows its council, whatever its status. */}
                    {isCouncilReviewed(t) && (
                      <>
                        {' '}
                        <button className="link small" aria-expanded={councils.includes(t.id)} onClick={() => setCouncils((open) => toggle(open, t.id))}>
                          {councils.includes(t.id) ? 'Hide the council' : 'Show the council'}
                        </button>
                      </>
                    )}
                  </td>
                </tr>
                {isCouncilReviewed(t) && councils.includes(t.id) && (
                  <tr>
                    <td colSpan={6}>
                      <div role="region" aria-label={`council of task ${t.id}`}>
                        <CouncilTable taskId={t.id} wsId={wsId} />
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </section>

      <div className="split">
        <section className="main">
          <h2>Live</h2>
          <div className="log">
            {r.liveEvents.length === 0 && <div className="muted">waiting for events…</div>}
            {[...r.liveEvents].reverse().slice(0, 200).map((e, i) => (
              <div key={i} className={`log-line ${e.type}`}>
                <span className="muted">{eventRunId(e)?.slice(-6) ?? ''}</span> {describeEvent(e)}
              </div>
            ))}
          </div>
        </section>
        <aside>
          <h2>Orchestrator plan</h2>
          <ul className="plain small">
            {plan.decisions.slice(0, 20).map((d) => (
              <li key={d.id}>{payloadText(d.payload, 200)}</li>
            ))}
          </ul>
          <h2>Review rounds</h2>
          <ul className="plain small">
            {reviews.decisions.slice(0, 30).map((d) => {
              // Review council: a member's own review and the round's review say what they are.
              const label = reviewDecisionLabel(d);
              return (
                <li key={d.id}>
                  <span className="muted">{shortDate(d.createdAt)}</span> {label && <span className="tag">{label}</span>} {payloadText(d.payload, 200)}
                </li>
              );
            })}
          </ul>
        </aside>
      </div>
    </div>
  );
}

function WhatChanged({ wsId }: { wsId: string }) {
  const { changes, error } = useChanges(wsId);
  return (
    <section>
      <h2>What changed</h2>
      <p className="muted">Differences between consecutive scheduled runs of the same phase.</p>
      {error && <div className="error">{error}</div>}
      {changes.length === 0 && <p className="muted">No scheduled runs compared yet.</p>}
      <ul className="plain">
        {changes.map((c) => (
          <li key={c.id}>
            <b>{c.scheduleName}</b> · {c.phase} <span className="muted">{shortDate(c.createdAt)}</span>
            {c.empty && <span className="muted"> — no changes</span>}
            {c.newFindings.length > 0 && <div className="small">{c.newFindings.length} new finding(s)</div>}
            {/* KS-5: fact lineage */}
            {c.replaced.length > 0 && <div className="small">{c.replaced.length} finding(s) changed (new version)</div>}
            {c.retracted.length > 0 && <div className="small">{c.retracted.length} finding(s) retracted</div>}
            {c.confirmed > 0 && <div className="small">{c.confirmed} finding(s) confirmed unchanged</div>}
            {/* Flow records */}
            {c.flows.newFlows.length > 0 && <div className="small">{c.flows.newFlows.length} new flow(s)</div>}
            {c.flows.newVersions.length > 0 && <div className="small">{c.flows.newVersions.length} flow(s) changed (new version)</div>}
            {c.flows.confirmed > 0 && <div className="small">{c.flows.confirmed} flow(s) confirmed unchanged</div>}
            {c.flows.rankMoves.length > 0 && <div className="small">{c.flows.rankMoves.length} flow(s) moved in a ranking</div>}
            {c.removedSubjects.length > 0 && (
              <div className="small">No longer found: {c.removedSubjects.join(', ')}</div>
            )}
            {c.changedArtifacts.map((a) => (
              <div key={`${a.subject ?? ''}:${a.flow}:${a.step}`} className="small">
                Screenshot changed: {changedArtifactLabel(a)} (<a href={artifactUrl(a.prev)} target="_blank" rel="noreferrer">before</a>
                {' / '}
                <a href={artifactUrl(a.next)} target="_blank" rel="noreferrer">after</a>)
              </div>
            ))}
          </li>
        ))}
      </ul>
    </section>
  );
}
