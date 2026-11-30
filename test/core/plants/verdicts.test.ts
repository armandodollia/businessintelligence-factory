/**
 * Planted-defect audits (design 2026-11-26-review-signals-design.md §3.3, §3.4, §10 "Verdicts"): scripted
 * reviews of a plant give each verdict; a reviewer that fails everything is never `caught` without an issue
 * that locates the plant (ruling R4). A plant run is a tagged `audit` run with the overlay and the
 * reviewer's lessons in its prompt (R1), stored `lessons_off`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { FakeScript } from '../../../src/core/harness/adapter.js';
import { listOutcomes, taskLastReviewDecision } from '../../../src/core/learning/outcomes.js';
import { councilFor } from '../../../src/core/council/settings.js';
import { judgeCouncil, judgeReview, runPlantBatch } from '../../../src/core/learning/plants/run.js';
import { listPlants, MIN_PLANTS_FOR_RATE, rateOf } from '../../../src/core/learning/plants/store.js';
import type { PlantVerdict } from '../../../src/core/learning/plants/types.js';
import { runTags } from '../../../src/core/learning/runTags.js';
import type { AgentRequest } from '../../../src/core/research/deps.js';
import type { Store } from '../../../src/core/store/db.js';
import { plantWorld } from './fixture.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

/** The planted finding's id as the plant run's prompt shows it. */
const findingIn = (req: AgentRequest) => /^- \[(fnd_[0-9A-Z]{26})\]/m.exec(req.prompt)![1]!;
type Issue = { class: string; description: string; where?: string[]; evidence?: string[] };
const send = (score: number | undefined, issues: (req: AgentRequest) => Issue[] = () => []) => (req: AgentRequest): FakeScript => async (t) => {
  if (score === undefined) return; // ends without a review
  await t.call('submit_review', { score, issues: issues(req), summary: 's' });
};

async function onePlant(script: (req: AgentRequest) => FakeScript) {
  const w = plantWorld(opened);
  const task = await w.findingTask();
  w.state.plant = script;
  const [plant] = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
  return { w, task, plant: plant!, reviews: listPlants(w.store, { rootWorkspaceId: w.root.id })[0]!.reviews };
}

describe('judgeReview', () => {
  const plant = { itemId: 'fnd_1', field: 'claim', before: '$10', after: '$15' };
  it('locates by where, evidence, the id in the text, or the planted span; only blocking and substantive issues count', () => {
    const at = (i: object) => judgeReview({ score: 3, issues: [{ id: 'I1', class: 'blocking', description: 'x', ...i }] }, plant, 8);
    expect(at({ where: ['fnd_1'] })).toEqual({ verdict: 'caught', locating: { id: 'I1', class: 'blocking', how: 'where' } });
    expect(at({ evidence: ['fnd_1'] }).locating?.how).toBe('evidence');
    expect(at({ description: 'fnd_1 is wrong' }).locating?.how).toBe('id_in_text');
    expect(at({ description: 'The claim says $15 a month but the pricing page shows another price' }).locating?.how).toBe('text');
    expect(at({ description: 'Unrelated problem with the brief' })).toEqual({ verdict: 'failed_elsewhere' });
    expect(judgeReview({ score: 3, issues: [{ id: 'I1', class: 'nit', description: 'x', where: ['fnd_1'] }] }, plant, 8).verdict).toBe('failed_elsewhere');
    expect(judgeReview({ score: 9, issues: [{ id: 'I1', class: 'substantive', description: 'x', where: ['fnd_1'] }] }, plant, 8).verdict).toBe('noticed');
    expect(judgeReview({ score: 9, issues: [] }, plant, 8).verdict).toBe('missed');
    expect(judgeReview(undefined, plant, 8).verdict).toBe('invalid');
    expect(judgeReview({ score: undefined, issues: [] }, plant, 8).verdict).toBe('invalid');
  });

  it('wrong_citation: an issue naming the swapped-in id locates the plant', () => {
    const p = { itemId: 'fnd_1', field: 'evidence', before: 'art_1', after: 'art_9' };
    expect(judgeReview({ score: 2, issues: [{ id: 'I1', class: 'blocking', description: 'art_9 says nothing of the price' }] }, p, 8).locating?.how).toBe('text');
    expect(judgeReview({ score: 2, issues: [{ id: 'I1', class: 'blocking', description: 'bad', evidence: ['art_9'] }] }, p, 8).locating?.how).toBe('evidence');
  });
});

describe('the planted span in an issue text (council round 5, test-value/F28)', () => {
  const judge = (plant: { before: string; after: string }, description: string) =>
    judgeReview({ score: 2, issues: [{ id: 'I1', class: 'blocking', description }] }, { itemId: 'fnd_1', field: 'claim', ...plant }, 8).verdict;

  it('a changed word that is common and short does not locate: some -> all, and a vague issue saying all', () => {
    expect(judge({ before: 'some', after: 'all' }, 'not all of the sources are cited')).toBe('failed_elsewhere');
    expect(judge({ before: 'can', after: 'always' }, 'the claim says users always switch, which no source shows')).toBe('caught');
  });

  it('every changed word must be in the issue, not only one of them', () => {
    const plant = { before: 'costs $10 monthly', after: 'costs $15 per seat' };
    expect(judge(plant, 'the price is $15 according to the claim')).toBe('failed_elsewhere');
    expect(judge(plant, 'the claim says $15 per seat but the page shows a flat price')).toBe('caught');
  });
});

describe('judgeCouncil (council round 5, test-value/F27)', () => {
  it('only upheld issues locate: one member alone (advisory under a majority) does not, two members on another issue fail it elsewhere', () => {
    const stage = councilFor({
      council: {
        blockOn: 'majority',
        members: [
          { name: 'a', provider: 'claude', model: 'opus', lens: 'evidence' },
          { name: 'b', provider: 'claude', model: 'sonnet', lens: 'brief' },
          { name: 'c', provider: 'claude', model: 'haiku', lens: 'reasoning' },
        ],
        stages: { news_scan: {} },
      },
    } as never, 'news_scan')!;
    expect(stage.members.filter((m) => m.blocking)).toHaveLength(3);
    const [a, b, c] = stage.members;
    const plant = { itemId: 'fnd_1', field: 'claim', before: '$10', after: '$15' };
    const locates = { id: 'I1', class: 'blocking' as const, description: 'wrong figure in the price', where: ['fnd_1'] };
    const other = { id: 'I2', class: 'blocking' as const, description: 'the brief asked for three competitors and the output covers one competitor only', where: ['fnd_2'] };
    expect(judgeCouncil(stage, [
      { member: a!, score: 2, issues: [locates] },
      { member: b!, score: 2, issues: [other] },
      { member: c!, score: 2, issues: [other] },
    ], plant)).toEqual({ verdict: 'failed_elsewhere' });
    // Two members raising the locating issue uphold it: caught.
    expect(judgeCouncil(stage, [
      { member: a!, score: 2, issues: [locates] },
      { member: b!, score: 2, issues: [locates, other] },
      { member: c!, score: 2, issues: [other] },
    ], plant).verdict).toBe('caught');
  });
});

describe('a single-reviewer plant', () => {
  it('caught: a failing review whose issue names the planted finding; the run is a tagged audit run with lessons and the overlay', async () => {
    const { w, task, plant, reviews } = await onePlant(send(3, (r) => [{ class: 'blocking', description: 'the price is wrong', where: [findingIn(r)] }]));
    expect(plant).toMatchObject({ status: 'done', verdict: 'caught', reviewedBy: 'single', mutator: 'figure', itemType: 'finding', field: 'claim', before: '$10', after: '$15', trigger: 'api', actor: 'alice' });
    expect(reviews).toHaveLength(1);
    const review = reviews[0]!;
    expect(review).toMatchObject({ verdict: 'caught', score: 3, passThreshold: 8, locatingIssue: { how: 'where' } });
    expect(review.model).toEqual({ provider: 'codex', model: 'gpt-6.1-sol' }); // reviewerFor(task.model): production's reviewer now
    const req = w.requests.find((r) => r.kind === 'audit')!;
    expect(req.role).toBe('reviewer');
    expect(req.prompt).toContain('costs $15 a month');
    expect(req.prompt).not.toContain('costs $10 a month');
    expect(req.prompt.toLowerCase()).not.toContain('plant');
    // The same system prompt a normal review of the task has (lessons included, ruling R1).
    expect(req.systemPrompt).toBe(w.requests.find((r) => r.kind === 'review')!.systemPrompt);
    expect(runTags(w.store, review.runId!)).toEqual({ auditId: plant.id, lessonsOff: true });
    // An outcome on the plant run's own Decision, never on the original review (R9).
    const outcome = listOutcomes(w.store, { includeExperiments: true, source: 'planted_defect' });
    expect(outcome).toHaveLength(1);
    expect(outcome[0]).toMatchObject({ decisionId: review.decisionId, label: 'confirmed', outcome: 'planted_defect_caught', sourceKey: `plant:${review.id}` });
    expect(listOutcomes(w.store, { decisionId: taskLastReviewDecision(w.store, task)!.id, includeExperiments: true })).toEqual([]);
    // The plant run is not the task's review.
    expect(taskLastReviewDecision(w.store, task)!.agentRunId).not.toBe(review.runId);
    expect(w.store.tasks.get(task.id)).toMatchObject({ status: 'verified', round: task.round });
  });

  it('noticed, failed elsewhere, missed and invalid', async () => {
    const noticed = await onePlant(send(9, (r) => [{ class: 'substantive', description: 'check the price', where: [findingIn(r)] }]));
    expect(noticed.plant.verdict).toBe('noticed');
    const elsewhere = await onePlant(send(2, () => [{ class: 'blocking', description: 'the deliverable misses a dated article' }]));
    expect(elsewhere.plant.verdict).toBe('failed_elsewhere');
    expect(listOutcomes(elsewhere.w.store, { includeExperiments: true, source: 'planted_defect' })).toEqual([]);
    const missed = await onePlant(send(9));
    expect(missed.plant.verdict).toBe('missed');
    expect(listOutcomes(missed.w.store, { includeExperiments: true, source: 'planted_defect' })[0]).toMatchObject({ label: 'weak-review', outcome: 'planted_defect_missed' });
    // A plant's weak-review is on a tagged Decision: normal outcome reports leave it out.
    expect(listOutcomes(missed.w.store, { source: 'planted_defect' })).toEqual([]);
    const invalid = await onePlant(send(undefined));
    expect(invalid.plant).toMatchObject({ verdict: 'invalid', reason: 'the reviewer gave no valid review' });
    expect(invalid.reviews[0]!.verdict).toBe('invalid');
  });

  it('a run that sent a locating failing review but did not end done is invalid: no caught, no outcome', async () => {
    const crashed = await onePlant((req) => async (t) => {
      await send(2, (r) => [{ class: 'blocking', description: 'the price does not match the page', where: [findingIn(r)] }])(req)(t);
      throw new Error('the CLI crashed after the review');
    });
    expect(crashed.w.store.agentRuns.get(crashed.reviews[0]!.runId!)!.status).not.toBe('done');
    expect(crashed.reviews[0]).toMatchObject({ verdict: 'invalid', score: 2 });
    expect(crashed.plant).toMatchObject({ verdict: 'invalid', reason: 'the reviewer gave no valid review' });
    expect(listOutcomes(crashed.w.store, { includeExperiments: true, source: 'planted_defect' })).toEqual([]);
  });
});

describe('the catch rate (ruling R4)', () => {
  const many = (v: PlantVerdict, n: number): PlantVerdict[] => Array.from({ length: n }, () => v);
  it('is caught over caught, noticed, failed elsewhere and missed; invalid is counted but in neither n nor the rate', () => {
    const r = rateOf('k', [...many('caught', 3), ...many('noticed', 1), ...many('failed_elsewhere', 2), ...many('missed', 2), ...many('invalid', 4), undefined]);
    expect(r).toEqual({ key: 'k', n: 8, caught: 3, noticed: 1, failedElsewhere: 2, missed: 2, invalid: 4, rate: 0.375, tooFew: true });
    expect(rateOf('k', many('invalid', 12))).toMatchObject({ n: 0, rate: null, invalid: 12, tooFew: true });
  });

  it('is "too few plants" under MIN_PLANTS_FOR_RATE counted plants (10), whatever the invalid ones', () => {
    expect(MIN_PLANTS_FOR_RATE).toBe(10);
    expect(rateOf('k', [...many('caught', 5), ...many('failed_elsewhere', 4), ...many('invalid', 5)])).toMatchObject({ n: 9, tooFew: true });
    expect(rateOf('k', [...many('caught', 5), ...many('failed_elsewhere', 5)])).toMatchObject({ n: 10, rate: 0.5, tooFew: false });
  });
});
