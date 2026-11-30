import { useState } from 'react';
import { shortDate } from '../logic/format.js';
import {
  PLANT_LABEL, countsLine, fieldLabel, mutatorLabel, plantTaskLabel, plantVerdictLabel, rateCell, reviewerLabel, useCatchRates, usePlantDetail, usePlants, variantLabel,
  weekLine,
} from '../logic/plants.js';
import { formatRate } from '../logic/usage.js';

/**
 * Planted-defect audits (design 2026-11-26-review-signals-design.md §3.7): the "Planted defects" section of
 * the Audits & experiments page. This week's runs and cost against the caps, run now, the plant list, and a
 * plant's detail (before and after side by side, labelled as a planted defect, each reviewer's verdict).
 */
export function PlantedDefects({ wsId }: { wsId: string }) {
  const p = usePlants(wsId);
  const [n, setN] = useState('4');
  const s = p.view?.summary;
  return (
    <section>
      <h3>Planted defects</h3>
      <p className="muted">
        A known defect (a changed figure, a dropped qualifier, a wrong citation…) is planted into a copy of work that already passed review, and
        the reviewer reviews the copy again. The share it catches is its catch rate. Plants never change the research, and what a plant
        says is shown only here: other pages show counts and rates.
      </p>
      {p.error && <div className="error">{p.error}</div>}
      {s && (
        <>
          <p>{weekLine(s)}</p>
          <p>{countsLine(s)}</p>
        </>
      )}
      <div className="row">
        <label>
          Plants{' '}
          <input type="number" min={1} max={s?.maxPerRequest ?? 10} value={n} onChange={(e) => setN(e.target.value)} style={{ width: '4em' }} />
        </label>
        <button disabled={p.busy} onClick={() => void p.runNow(Number(n) || 1)}>
          Run now
        </button>
      </div>
      {p.actionError && <div className="error">{p.actionError}</div>}
      {p.view && p.view.plants.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Task</th>
              <th>Item</th>
              <th>Field</th>
              <th>Defect</th>
              <th>Variant</th>
              <th>Reviewers</th>
              <th>Result</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {p.view.plants.map((x) => (
              <tr key={x.id} className={x.verdict === 'missed' ? 'flag' : x.id === p.selected ? 'current' : ''}>
                <td className="small">{shortDate(x.createdAt)}</td>
                <td className="small">
                  {plantTaskLabel(x).type} <span className="muted">{plantTaskLabel(x).id} {plantTaskLabel(x).round}</span>
                </td>
                <td className="small">
                  {x.itemType} <span className="muted">{x.itemId}</span>
                </td>
                <td className="small">{fieldLabel(x.field)}</td>
                <td className="small">{mutatorLabel(x.mutator)}</td>
                <td className="small">{variantLabel(x.variant)}</td>
                <td className="small">
                  {x.reviews.map((r) => (
                    <div key={r.id}>
                      {reviewerLabel(r)}: {plantVerdictLabel({ verdict: r.verdict })}
                    </div>
                  ))}
                </td>
                <td>{plantVerdictLabel(x)}</td>
                <td>
                  <button onClick={() => p.select(x.id === p.selected ? null : x.id)}>{x.id === p.selected ? 'Close' : 'Details'}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {p.selected && <PlantDetailCard wsId={wsId} plantId={p.selected} />}
    </section>
  );
}

function PlantDetailCard({ wsId, plantId }: { wsId: string; plantId: string }) {
  const d = usePlantDetail(wsId, plantId);
  const plant = d.plant;
  return (
    <div className="card" data-testid="plant-detail">
      {d.error && <div className="error">{d.error}</div>}
      {plant && (
        <>
          <p>
            <b>{PLANT_LABEL}</b> · {plant.itemType} {plant.itemId} · {fieldLabel(plant.field)} · {mutatorLabel(plant.mutator)}
            {plant.variant ? ` (${plant.variant})` : ''}
          </p>
          <div className="row">
            <div>
              <div className="muted small">Before</div>
              <code>{plant.before}</code>
            </div>
            <div>
              <div className="muted small">After (planted)</div>
              <code>{plant.after}</code>
            </div>
          </div>
          <p>Result: {plantVerdictLabel(plant)}</p>
          <ul>
            {plant.reviews.map((r) => (
              <li key={r.id}>
                {reviewerLabel(r)}: {plantVerdictLabel({ verdict: r.verdict })}
                {r.score !== undefined && ` · score ${r.score}`}
                {r.locatingIssue && <span className="muted"> · located by issue {r.locatingIssue.id} ({r.locatingIssue.how})</span>}
                {r.issues.length > 0 && (
                  <ul className="small">
                    {r.issues.map((i) => (
                      <li key={i.id} className={i.id === r.locatingIssue?.id ? 'current' : ''}>
                        [{i.id}] ({i.class}) {i.description}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/**
 * The "Reviewer catch rate" table of the Metrics page (design §3.7): by reviewer model, prompt version and
 * lens, with per-mutator columns and `n`, and the reviewer-audit miss rate of the same window for scale.
 */
export function ReviewerCatchRate({ wsId, since, until }: { wsId: string; since: string; until: string }) {
  const t = useCatchRates(wsId, { since, until });
  return (
    <section data-testid="reviewer-catch-rate">
      <h3>Reviewer catch rate</h3>
      <p className="muted small">
        Share of planted defects a reviewer failed and located.
        {t.loaded && <> Reviewer-audit miss rate in the same window: {formatRate(t.miss.rate)} (n={t.miss.n}).</>}
      </p>
      {t.error && <div className="error">{t.error}</div>}
      {!t.loaded ? (
        !t.error && <p className="muted">Loading the catch rates…</p>
      ) : t.rows.length === 0 ? (
        <p className="muted">No planted defects in this window.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Reviewer model</th>
              <th>Prompt version</th>
              <th>Lens</th>
              <th>All</th>
              {t.mutators.map((m) => (
                <th key={m}>{mutatorLabel(m)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {t.rows.map((r) => (
              <tr key={`${r.model}|${r.promptVersion}|${r.lens}`}>
                <td>{r.model}</td>
                <td className="small">{r.promptVersion}</td>
                <td>{r.lens}</td>
                <td>{rateCell(r.all)}</td>
                {t.mutators.map((m) => (
                  <td key={m} className="small">
                    {rateCell(r.byMutator[m])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
