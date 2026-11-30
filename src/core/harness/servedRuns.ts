/**
 * Agent runs and their attempts as anything outside the store serves them (the Usage routes, the metrics report,
 * the feedback bundle). The one place that decides which free text of a run leaves the server:
 *
 * - the run token never does (it is a credential);
 * - a run of withheld own-stakeholder research says that it failed, never why (stakeholder design §7);
 * - a planted-defect audit run (review signals design §3.8) says that it failed, never why: its error can quote
 *   the planted text it read, which only the plant detail serves. It is served with `plant: true`.
 *
 * Free text of a run is its `failureReason` and each attempt's `failureReason` (the supervisor copies the last
 * error event there). A new free-text field of a run or attempt is blanked here.
 */
import { failureClass } from '../learning/lessons/signals.js';
import { isPlantRun } from '../learning/plants/store.js';
import { withholding, type Withholding } from '../stakeholders/withheld.js';
import type { Store } from '../store/db.js';
import type { AgentRun, AgentRunAttempt } from '../types.js';

/** A run as served: no token, no free text when it is withheld or a plant run. */
export type ServedRun = Omit<AgentRun, 'token'> & { withheld?: true; plant?: true };

export type RunServing = {
  run(run: AgentRun): ServedRun;
  attempt(attempt: AgentRunAttempt): AgentRunAttempt;
  /**
   * The failure text of a run as a report may show it: its reason, or for a run whose text is not served
   * `(reason not shown) <class>` (`hiddenReasonClass` reads the class back).
   */
  failureReason(run: Pick<AgentRun, 'id' | 'failureReason'>): string | undefined;
};

const HIDDEN_REASON = '(reason not shown) ';

/** The failure class a hidden reason of `RunServing.failureReason` carries, or undefined for a shown reason. */
export const hiddenReasonClass = (reason: string): string | undefined =>
  reason.startsWith(HIDDEN_REASON) ? reason.slice(HIDDEN_REASON.length) : undefined;

/** The serializer of agent runs and attempts; `withheld` reuses a caller's withholding view. */
export function runServing(store: Store, withheld: Withholding = withholding(store)): RunServing {
  const plants = new Map<string, boolean>();
  const plant = (runId: string): boolean => {
    let v = plants.get(runId);
    if (v === undefined) plants.set(runId, (v = isPlantRun(store, runId)));
    return v;
  };
  const textHidden = (runId: string) => plant(runId) || withheld.run(runId);
  return {
    run({ token: _token, ...run }) {
      const served = withheld.servedRun(run) as ServedRun;
      if (!plant(run.id)) return served;
      const { failureReason: _reason, ...rest } = served;
      return { ...rest, plant: true };
    },
    attempt(a) {
      if (!textHidden(a.runId)) return a;
      const { failureReason: _reason, ...rest } = a;
      return rest;
    },
    failureReason: (run) => (run.failureReason && textHidden(run.id) ? HIDDEN_REASON + failureClass(run.failureReason) : run.failureReason),
  };
}
