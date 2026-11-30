/**
 * Settled cases of a prompt-change replay (design 2026-11-26-review-signals-design.md §6.1, `freeze`):
 * tasks whose right review verdict is settled by what the user did afterwards.
 *
 * - should fail: a verified task whose output the user excluded (the `excluded_after_pass` outcome that
 *   marks its passing review `weak-review`), the exclusion still standing;
 * - should fail: a reviewer-audit miss the user then confirmed by excluding an output of the task;
 * - should pass: a verified task with at least one agreeing rating by the user on its outputs (or on its
 *   decisions), no disagreeing one, no output excluded, and none of its facts replaced or retracted since;
 * - should pass: an unverified task whose output the user then included (`included` / `confirmed`), the
 *   inclusion still standing.
 * A task that is settled both ways is not settled. Experiment arm tasks and tagged decisions never count.
 * Each case lists the outcome, feedback, rating and audit ids that settled it (`why`).
 *
 * With `withPlants`, each planted defect of the tree with a `caught` or `missed` verdict is a should-fail
 * case too (`plantId` set): its replay reads the planted task through the plant's overlay
 * (`plantReviewInput`). A plant that ended `noticed`, `failed_elsewhere` or `invalid` settles nothing.
 */
import { listFeedback } from '../../src/core/feedback/events.js';
import { listOutcomes, type OutputKind } from '../../src/core/learning/outcomes.js';
import { listPlants } from '../../src/core/learning/plants/store.js';
import { listAudits } from '../../src/core/learning/reviewerAudit.js';
import { isExperimentTask, isTaggedDecision } from '../../src/core/learning/runTags.js';
import { treeWorkspaceIds } from '../../src/core/evidence/synthesis.js';
import type { Store } from '../../src/core/store/db.js';
import type { Task } from '../../src/core/types.js';
import { rootOf } from '../../src/core/workspace/tree.js';

export type SettledCase = { taskId: string; workspaceId: string; round: number; expected: 'pass' | 'fail'; why: string[]; plantId?: string };

/** Rating target types that are outputs of a task (a hypothesis has none of its own: its ratings are on its Decision). */
const RATED_OUTPUTS: ReadonlySet<string> = new Set<OutputKind>(['finding', 'recommendation', 'persona', 'competitor']);
/** Ratings that judge no agent: a recommendation's priority is computed from the user's weights. */
const isComputed = (r: { targetType: string; criterion: string }) => r.targetType === 'recommendation' && r.criterion === 'priority';

type Output = { kind: OutputKind; id: string; include: boolean | undefined };

/** The task's own outputs with the user's current include override. */
function outputsOf(store: Store, task: Task): Output[] {
  const own = <T extends { workspaceId: string }>(xs: T[]) => xs.filter((x) => x.workspaceId === task.workspaceId);
  const q = { taskId: task.id };
  return [
    ...own(store.findings.list(q)).map((x) => ({ kind: 'finding' as const, id: x.id, include: x.includeInSynthesis })),
    ...own(store.recommendations.list(q)).map((x) => ({ kind: 'recommendation' as const, id: x.id, include: x.includeOverride })),
    ...own(store.personas.list(q)).map((x) => ({ kind: 'persona' as const, id: x.id, include: x.includeOverride })),
    ...own(store.competitors.list(q)).map((x) => ({ kind: 'competitor' as const, id: x.id, include: x.includeOverride })),
    ...own(store.symptomHypotheses.list(q)).map((x) => ({ kind: 'hypothesis' as const, id: x.id, include: x.includeOverride })),
  ];
}

/** The case a task is, if its verdict is settled. */
function settle(store: Store, task: Task): SettledCase | undefined {
  const outputs = outputsOf(store, task);
  const ids = new Set(outputs.map((o) => o.id));
  const outcomes = listOutcomes(store, { workspaceIds: [task.workspaceId] });
  const fail: string[] = [];
  const pass: string[] = [];
  const excludedNow = outputs.filter((o) => o.include === false);

  if (task.status === 'verified' && excludedNow.length) {
    const standing = new Set(excludedNow.map((o) => o.id));
    for (const o of outcomes) if (o.outcome === 'excluded_after_pass' && o.taskId === task.id && standing.has(o.targetId ?? '')) fail.push(o.id);
    // An audit miss, then the user's exclusion confirmed it.
    const exclusions = listFeedback(store, { workspaceId: task.workspaceId, kind: 'include_override' }).filter(
      (e) => standing.has(e.targetId) && (e.afterJson as { include?: unknown } | undefined)?.include === false,
    );
    for (const a of listAudits(store, { taskId: task.id })) {
      const confirmed = a.verdict === 'miss' ? exclusions.filter((e) => e.createdAt >= a.createdAt) : [];
      if (confirmed.length) fail.push(a.id, ...confirmed.map((e) => e.id));
    }
  }

  if (task.status === 'unverified') {
    const includedNow = new Set(outputs.filter((o) => o.include === true).map((o) => o.id));
    for (const o of outcomes) if (o.outcome === 'included' && o.source === 'user_override' && includedNow.has(o.targetId ?? '')) pass.push(o.id);
  }

  if (task.status === 'verified' && !excludedNow.length) {
    const ofTask = (r: { targetType: string; targetId: string }) => {
      if (RATED_OUTPUTS.has(r.targetType)) return ids.has(r.targetId);
      if (r.targetType !== 'decision' || isTaggedDecision(store, r.targetId)) return false;
      const d = store.decisions.get(r.targetId);
      return d !== undefined && store.agentRuns.get(d.agentRunId)?.taskId === task.id;
    };
    const ratings = store.ratings.list({ workspaceId: task.workspaceId }).filter((r) => !isComputed(r) && ofTask(r));
    const factsMoved = store.findings.list({ taskId: task.id }).some((f) => f.lifecycle === 'replaced' || f.lifecycle === 'retracted');
    if (!factsMoved && !ratings.some((r) => r.verdict === 'disagree')) pass.push(...ratings.filter((r) => r.verdict === 'agree').map((r) => r.id));
  }

  if (fail.length && pass.length) return undefined;
  if (!fail.length && !pass.length) return undefined;
  return { taskId: task.id, workspaceId: task.workspaceId, round: task.round, expected: fail.length ? 'fail' : 'pass', why: [...new Set(fail.length ? fail : pass)] };
}

/** Should-fail cases of the planted defects of the trees of `workspaceIds` with a `caught` or `missed` verdict, oldest first. */
function plantCases(store: Store, workspaceIds: string[]): SettledCase[] {
  const inScope = new Set(workspaceIds);
  const roots = [...new Set(workspaceIds.map((ws) => rootOf(store, ws)))];
  return roots
    .flatMap((rootWorkspaceId) => listPlants(store, { rootWorkspaceId }).reverse())
    .filter((p) => p.status === 'done' && (p.verdict === 'caught' || p.verdict === 'missed') && inScope.has(p.workspaceId))
    .map((p) => ({ taskId: p.taskId, workspaceId: p.workspaceId, round: p.round, expected: 'fail' as const, why: [p.id, ...p.reviews.map((r) => r.id)], plantId: p.id }));
}

/**
 * The settled cases of the business tree of `workspaceId` (every tree without one), in task order, then
 * (with `withPlants`) the plant cases. Reads the store only.
 */
export function freezeSettled(store: Store, opts: { workspaceId?: string; withPlants?: boolean }): SettledCase[] {
  const workspaceIds = opts.workspaceId ? treeWorkspaceIds(store, opts.workspaceId) : store.workspaces.list().map((w) => w.id);
  const settled = workspaceIds
    .flatMap((ws) => store.tasks.list({ workspaceId: ws }))
    .filter((t) => (t.status === 'verified' || t.status === 'unverified') && !isExperimentTask(store, t.id))
    .flatMap((t) => settle(store, t) ?? []);
  return opts.withPlants ? [...settled, ...plantCases(store, workspaceIds)] : settled;
}
