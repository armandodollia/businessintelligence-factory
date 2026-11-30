/**
 * Prompt-change replay, `freeze` (design 2026-11-26-review-signals-design.md §6.1): the tasks whose right
 * review verdict is settled by what the user did afterwards, and nothing else.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { freezeSettled } from '../../../scripts/devchecks/settled.js';
import { retractFactAsUser, setIncludeOverride } from '../../../src/core/feedback/actions.js';
import { registerFeedbackOutcomes } from '../../../src/core/learning/feedbackOutcomes.js';
import { listOutcomes } from '../../../src/core/learning/outcomes.js';
import { runReviewerAudit } from '../../../src/core/learning/reviewerAudit.js';
import { runTaskWithReview } from '../../../src/core/research/reviewLoop.js';
import { rateCriterion } from '../../../src/core/scoring/ratings.js';
import type { Store } from '../../../src/core/store/db.js';
import type { Rating, Task } from '../../../src/core/types.js';
import { newId } from '../../../src/core/store/repos.js';
import { isTaggedDecision, isTaggedRun } from '../../../src/core/learning/runTags.js';
import { createWorkspace } from '../../../src/core/workspace/tree.js';
import type { FakeScript } from '../../../src/core/harness/adapter.js';
import { addTask, researchSetup, review } from '../../core/helpers/research.js';

/** A worker that saves one finding on its own subject (distinct claims: no duplicate handshake between tasks). */
const ownFinding =
  (subject: string): FakeScript =>
  async (t) => {
    const a = (await t.call('save_artifact', { kind: 'text', mime: 'text/plain', content: `page about ${subject}` })) as { artifactId: string };
    await t.call('save_finding', { claim: `${subject} ${subject} ${subject} announced a novel thing`, subject, evidence: [a.artifactId] });
    await t.call('submit_result', { summary: subject, evidence: [a.artifactId] });
  };

const opened: Store[] = [];
let release: () => void;
beforeAll(() => {
  release = registerFeedbackOutcomes();
});
afterAll(() => release());
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

/** Tasks reviewed by fakes: a subject starting with `weak` gets score 3 (never passes: unverified after the rounds), others 9. */
async function world() {
  const s = researchSetup(opened, {
    config: (c) => void (c.loop = { ...c.loop, maxRounds: 1 }),
    pick: (r) => {
      if (r.kind === 'work') return ownFinding(r.task!.subject!);
      if (r.kind === 'review') return review(r.task?.subject?.startsWith('weak') ? 3 : 9, r.task?.subject?.startsWith('weak') ? [{ class: 'substantive', description: 'thin' }] : []);
      if (r.kind === 'audit') return review(r.task?.subject?.startsWith('audited-miss') ? 2 : 9, [{ class: 'blocking', description: 'unsupported figure' }]);
      return undefined;
    },
  });
  const root = createWorkspace(s.store, { name: 'Acme', sector: 'saas' });
  const other = createWorkspace(s.store, { name: 'Globex', sector: 'saas' });
  const run = async (subject: string, workspaceId = root.id): Promise<Task> => runTaskWithReview(addTask(s.store, { workspaceId, subject }), s.deps);
  const finding = (t: Task) => s.store.findings.list({ taskId: t.id })[0]!;
  const agree = (t: Task, workspaceId = root.id) =>
    rateCriterion({ workspaceId, targetType: 'finding', targetId: finding(t).id, criterion: 'novelty', verdict: 'agree' }, s);
  const disagree = (t: Task) =>
    rateCriterion({ workspaceId: root.id, targetType: 'finding', targetId: finding(t).id, criterion: 'novelty', verdict: 'disagree', userValue: 1 }, s);
  return { ...s, root, other, run, finding, agree, disagree };
}

/** Inserts a rating as stored (the computed priority and Decision ratings have no criterion of `rateCriterion`). */
const ratingOf =
  (w: Awaited<ReturnType<typeof world>>) =>
  (r: Pick<Rating, 'targetType' | 'targetId' | 'criterion' | 'verdict'> & { userValue?: number }): Rating =>
    w.store.ratings.insert({ id: newId('rat'), workspaceId: w.root.id, agentValue: 3, createdAt: new Date().toISOString(), ...r });

/** A recommendation saved by the task (a task output), by id. */
function recOf(w: Awaited<ReturnType<typeof world>>, t: Task): string {
  return w.store.recommendations.insert({
    id: newId('rec'), workspaceId: t.workspaceId, taskId: t.id, title: `Rec of ${t.subject}`, summary: 's', criteria: {}, findingIds: [],
    personaFeedback: [], priority: 3, createdAt: new Date().toISOString(), status: 'verified',
  }).id;
}

describe('freezeSettled', () => {
  it('picks each kind of settled case of a seeded store and nothing else', async () => {
    const w = await world();
    // should fail: a verified task whose output the user excluded (its passing review gets weak-review).
    const excluded = await w.run('excluded');
    setIncludeOverride(w.store, 'finding', w.finding(excluded).id, false);
    // should pass: a verified task with an agreeing rating, nothing against it.
    const rated = await w.run('rated');
    const rating = w.agree(rated);
    // should pass: an unverified task whose output the user then included.
    const included = await w.run('weak-included');
    expect(included.status).toBe('unverified');
    setIncludeOverride(w.store, 'finding', w.finding(included).id, true);
    // should fail from an audit: a reviewer-audit miss the user then confirmed by excluding the output.
    const audited = await w.run('audited-miss');
    const [audit] = await runReviewerAudit(w.deps, { workspaceId: w.root.id, taskIds: [audited.id] });
    expect(audit!.verdict).toBe('miss');
    setIncludeOverride(w.store, 'finding', w.finding(audited).id, false);

    // Not settled: agree and disagree; agree but its fact retracted since; an audit miss the user did not confirm;
    // excluded then the exclusion reset; an unverified task nobody included; a verified task nobody judged.
    const mixed = await w.run('mixed');
    w.agree(mixed);
    w.disagree(mixed);
    const retracted = await w.run('retracted');
    w.agree(retracted);
    retractFactAsUser(w.store, w.finding(retracted).id, { workspaceId: w.root.id });
    const unconfirmed = await w.run('audited-miss-unconfirmed');
    await runReviewerAudit(w.deps, { workspaceId: w.root.id, taskIds: [unconfirmed.id] });
    const reset = await w.run('reset');
    setIncludeOverride(w.store, 'finding', w.finding(reset).id, false);
    setIncludeOverride(w.store, 'finding', w.finding(reset).id, null);
    await w.run('weak-alone');
    await w.run('alone');
    // Another business tree: only with no workspace filter.
    const elsewhere = await w.run('elsewhere', w.other.id);
    w.agree(elsewhere, w.other.id);

    const cases = freezeSettled(w.store, { workspaceId: w.root.id });
    const byTask = new Map(cases.map((c) => [c.taskId, c]));
    expect([...byTask.keys()].sort()).toEqual([excluded.id, rated.id, included.id, audited.id].sort());

    const outcomeOf = (outcome: string, taskId: string) => listOutcomes(w.store).find((o) => o.outcome === outcome && o.taskId === taskId)!.id;
    expect(byTask.get(excluded.id)).toMatchObject({ workspaceId: w.root.id, round: 1, expected: 'fail' });
    expect(byTask.get(excluded.id)!.why).toContain(outcomeOf('excluded_after_pass', excluded.id));
    expect(byTask.get(rated.id)).toMatchObject({ expected: 'pass', why: [rating.id] });
    expect(byTask.get(included.id)!.expected).toBe('pass');
    expect(byTask.get(included.id)!.why).toContain(outcomeOf('included', included.id));
    expect(byTask.get(audited.id)!.expected).toBe('fail');
    expect(byTask.get(audited.id)!.why).toContain(audit!.id);
    expect(cases.every((c) => c.plantId === undefined)).toBe(true);

    expect(freezeSettled(w.store, {}).map((c) => c.taskId)).toContain(elsewhere.id);
  });

  it('a computed rating (a recommendation\'s priority) settles nothing, either way', async () => {
    const w = await world();
    const rate = ratingOf(w);
    // Only a priority agree: not settled.
    const prioOnly = await w.run('prio-only');
    rate({ targetType: 'recommendation', targetId: recOf(w, prioOnly), criterion: 'priority', verdict: 'agree' });
    // A priority disagree does not undo an agree on the finding.
    const prioAgainst = await w.run('prio-against');
    const kept = w.agree(prioAgainst);
    rate({ targetType: 'recommendation', targetId: recOf(w, prioAgainst), criterion: 'priority', verdict: 'disagree', userValue: 1 });
    const cases = freezeSettled(w.store, { workspaceId: w.root.id });
    expect(cases.map((c) => [c.taskId, c.expected, c.why])).toEqual([[prioAgainst.id, 'pass', [kept.id]]]);
  });

  it("a rating of one of the task's own Decisions settles it; one of an audit run's (tagged) Decision or of another task's does not", async () => {
    const w = await world();
    const rate = ratingOf(w);
    const decisionOf = (t: Task, role: 'worker' | 'reviewer') => {
      const run = w.store.agentRuns.list({ taskId: t.id }).find((r) => r.role === role && !isTaggedRun(w.store, r.id))!;
      return w.store.decisions.list({ agentRunId: run.id })[0]!.id;
    };
    const own = await w.run('own-decision');
    const agreed = rate({ targetType: 'decision', targetId: decisionOf(own, 'worker'), criterion: 'judgment', verdict: 'agree' });
    const audited = await w.run('audited-decision');
    const [audit] = await runReviewerAudit(w.deps, { workspaceId: w.root.id, taskIds: [audited.id] });
    const auditDecision = w.store.decisions.get(audit!.auditDecisionId!)!;
    expect(isTaggedDecision(w.store, auditDecision.id)).toBe(true);
    expect(w.store.agentRuns.get(auditDecision.agentRunId)!.taskId).toBe(audited.id);
    rate({ targetType: 'decision', targetId: auditDecision.id, criterion: 'judgment', verdict: 'agree' });
    // A task with no rating of its own: the ratings of the other tasks' Decisions settle nothing of it.
    const lonely = await w.run('lonely');
    const cases = freezeSettled(w.store, { workspaceId: w.root.id });
    expect(cases.map((c) => c.taskId)).toEqual([own.id]);
    expect(cases[0]!.why).toContain(agreed.id);
    expect(cases.some((c) => c.taskId === lonely.id || c.taskId === audited.id)).toBe(false);
  });

  it('an experiment arm task is never a case', async () => {
    const w = await world();
    const arm = await w.run('arm');
    w.agree(arm);
    expect(freezeSettled(w.store, { workspaceId: w.root.id }).map((c) => c.taskId)).toEqual([arm.id]);
    w.store.db.prepare("UPDATE tasks SET experiment_id = 'exp_1', arm = 'b' WHERE id = ?").run(arm.id);
    expect(freezeSettled(w.store, { workspaceId: w.root.id })).toEqual([]);
  });

  it('an empty store has no case', () => {
    const s = researchSetup(opened);
    expect(freezeSettled(s.store, {})).toEqual([]);
  });
});
