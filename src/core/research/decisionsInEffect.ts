/**
 * Which Decisions of a task are in effect (review signals council rounds 12 and 14, correctness/F24, F2 and F22): the
 * one rule wherever a task's own Decisions decide an outcome.
 *
 * A requeue (`requeueTask`) at a worker step (`work`, `revise`) runs that step again from the start with a new run and
 * the same prompt, and clears the task's staged confirmations, so what its runs recorded up to then belongs to an
 * abandoned attempt: only the records after its last such requeue (`task_requeues`, migration 49) are what the task
 * did. A requeue at the review step resumes the review over what the worker saved (the step is kept), so it abandons
 * nothing and is not recorded (round 14 follow-up). An experiment arm's confirmations are cleared when it ends
 * (`retireExperimentOutputs`), so none of its records is in effect (`saveInEffect`, the sweep's rule). A replayed
 * `save_flow` call of the retry that finds only an abandoned record is recorded again (`flows/tools.ts`), so the
 * retry's own screenshots are the ones in effect; a reuse record of `save_competitor` is written once per run, so a
 * retry that re-saves a competitor unchanged has one of its own; any other unchanged re-save by a retry is recorded by
 * `noteResave`.
 * Readers: a flag's resolution (`evidenceFlags/resynth.ts`: a Walk again flag's confirmation, a competitor's saves, a
 * re-check's observations), the task's fact observations (`knowledge/facts.ts`, `applyObservations`: one only an
 * abandoned attempt made is superseded; `knowledge/factReview.ts`, `liveObservations`: nor is it shown to the reviewer;
 * a retry's duplicate observation call records `noteResave`, round 15, direction B2),
 * the sweep's re-walk captures (`evidenceFlags/sweep.ts`), and the task's current outputs (`research/outputs.ts`,
 * `isCurrentOutput`: a save only an abandoned attempt made is no current output, `abandonedSave`; so a verified task
 * never promotes a flow candidate it saved there either). Provenance never asks this: what an abandoned attempt read
 * or saved still counts for the upload rules.
 */
import { isExperimentTask } from '../learning/runTags.js';
import type { Store } from '../store/db.js';
import { newId } from '../store/repos.js';
import type { RunContext } from '../harness/tokens.js';
import type { Decision } from '../types.js';

/** The rowid of the last Decision task `taskId`'s last requeue abandoned (0: never requeued at a worker step). */
export function abandonedThrough(store: Store, taskId: string): number {
  const row = store.db.prepare('SELECT MAX(through_seq) AS n FROM task_requeues WHERE task_id = ?').get(taskId) as { n: number | null };
  return row.n ?? 0;
}

/** How many requeues abandoned an attempt of task `taskId` (`requeueTask` asks whether its own did). */
export function abandonedAttempts(store: Store, taskId: string): number {
  return (store.db.prepare('SELECT COUNT(*) AS n FROM task_requeues WHERE task_id = ?').get(taskId) as { n: number }).n;
}

/**
 * The key of the saved output's id in the payload of each save tool's record, and of the observation's id in a fact
 * observation's (`confirm_finding`, `retract_finding`, also when `save_finding` or a handshake confirms; council round 15,
 * direction B2): an observation an abandoned attempt made is abandoned like an output.
 */
const SAVE_KEYS: Record<string, string> = {
  save_finding: 'findingId', save_recommendation: 'recommendationId', save_persona: 'personaId', save_stakeholder: 'personaId',
  save_competitor: 'competitorId', save_hypothesis: 'hypothesisId', save_flow: 'flowId',
  confirm_finding: 'observationId', retract_finding: 'observationId',
};
/** The event of `noteResave`'s record. */
const RESAVED = 'output_resaved';

/** The rowid of the last record of task `taskId`'s runs that saved each output (a save tool's record or `noteResave`'s). */
function lastSaveRecords(store: Store, taskId: string): Map<string, number> {
  const rows = store.db
    .prepare(
      `SELECT d.rowid AS n, d.payload AS payload FROM decisions d JOIN agent_runs r ON r.id = d.agent_run_id
       WHERE r.task_id = ? AND (json_extract(d.payload, '$.tool') IN (${Object.keys(SAVE_KEYS).map(() => '?').join(', ')})
         OR json_extract(d.payload, '$.event') = ?)
       ORDER BY d.rowid`,
    )
    .all(taskId, ...Object.keys(SAVE_KEYS), RESAVED) as Array<{ n: number; payload: string }>;
  const last = new Map<string, number>();
  for (const { n, payload } of rows) {
    const p = JSON.parse(payload) as Record<string, unknown>;
    const id = p.event === RESAVED ? p.outputId : p[SAVE_KEYS[String(p.tool)]!];
    if (typeof id === 'string') last.set(id, n);
  }
  return last;
}

/**
 * Whether a save of task `taskId` (an output or a fact observation, by its id and the round it was last saved in) was made only by an attempt
 * a requeue abandoned: the task was requeued at a worker step of that round, and its runs' last record of the save is
 * from before the round's last such requeue. A save without a record (a core call) is the task's. A retry that saves it
 * again has a record of its own (a save tool's, or `noteResave`'s), so it is the retry's.
 */
export function abandonedSave(store: Store, taskId: string): (save: { id: string; taskRound?: number | undefined }) => boolean {
  const cuts = new Map(
    (store.db.prepare('SELECT round, MAX(through_seq) AS n FROM task_requeues WHERE task_id = ? GROUP BY round').all(taskId) as Array<{ round: number; n: number }>).map(
      (r) => [r.round, r.n],
    ),
  );
  if (!cuts.size) return () => false;
  const last = lastSaveRecords(store, taskId);
  return (save) => {
    const cut = save.taskRound === undefined ? undefined : cuts.get(save.taskRound);
    const n = last.get(save.id);
    return cut !== undefined && n !== undefined && n <= cut;
  };
}

/**
 * Records that the run of `ctx` saved output `outputId` again unchanged, when its task's last record of the output is
 * from an attempt a requeue abandoned (an unchanged re-save writes no judgment of its own, so without this the retry's
 * save would look abandoned, `abandonedSave`). Nothing otherwise: a task never requeued records nothing new. Run in the
 * save's transaction.
 */
export function noteResave(store: Store, ctx: RunContext, outputId: string): void {
  if (!ctx.taskId) return;
  const cut = abandonedThrough(store, ctx.taskId);
  if (cut === 0 || (lastSaveRecords(store, ctx.taskId).get(outputId) ?? 0) > cut) return;
  store.decisions.insert({
    id: newId('dec'), workspaceId: ctx.workspaceId, agentRunId: ctx.agentRunId, role: ctx.role, model: ctx.model, kind: 'decision',
    payload: { event: RESAVED, outputId }, refs: [outputId], promptVersion: ctx.promptVersion, createdAt: new Date().toISOString(),
  });
}

/** Whether the Decision at `rowid`, recorded by a run of task `taskId`, is in effect (see module doc). */
export function saveInEffect(store: Store, taskId: string, rowid: number): boolean {
  return rowid > abandonedThrough(store, taskId) && !isExperimentTask(store, taskId);
}

/**
 * The Decisions of task `taskId`'s runs after its last requeue, oldest first; of one tool when `tool` is given. The
 * readers resolve flags queued on a task, and a flag is queued only on the task its action creates, never on an
 * experiment arm (a clone the experiment engine makes), so the arm rule of `saveInEffect` is not asked here (council
 * round 13, test-value: it could not be reached).
 */
export function taskDecisionsInEffect(store: Store, taskId: string, tool?: string): Decision[] {
  const rows = store.db
    .prepare(
      `SELECT d.id AS id FROM decisions d JOIN agent_runs r ON r.id = d.agent_run_id
       WHERE r.task_id = ? AND d.rowid > ? AND (? IS NULL OR json_extract(d.payload, '$.tool') = ?)
       ORDER BY d.rowid`,
    )
    .all(taskId, abandonedThrough(store, taskId), tool ?? null, tool ?? null) as Array<{ id: string }>;
  return rows.map((r) => store.decisions.get(r.id)!);
}

/** The `save_flow` records of task `taskId` in effect (`taskDecisionsInEffect`), of flow `flowId` when given. */
export function flowSavesInEffect(store: Store, taskId: string, flowId?: string): Decision[] {
  return taskDecisionsInEffect(store, taskId, 'save_flow').filter((d) => flowId === undefined || (d.payload as { flowId?: unknown }).flowId === flowId);
}
