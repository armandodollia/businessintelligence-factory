/**
 * Planted-defect audits (design 2026-11-26-review-signals-design.md §3.1, §3.5): which outputs can carry a
 * plant, and the round-robin pick of a batch.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MUTATORS } from '../../../src/core/config/schema.js';
import { recordPromptReads } from '../../../src/core/knowledge/promptReads.js';
import { LessonPrivacy } from '../../../src/core/learning/lessons/privacy.js';
import { passingReview, plantCandidates } from '../../../src/core/learning/plants/candidates.js';
import { COUNCIL_REVIEW_EVENT } from '../../../src/core/council/store.js';
import { taskLastReviewDecision } from '../../../src/core/learning/outcomes.js';
import { insertPlant } from '../../../src/core/learning/plants/store.js';
import type { Plant } from '../../../src/core/learning/plants/types.js';
import { reviewSlice } from '../../../src/core/research/reviewLoop.js';
import type { Store } from '../../../src/core/store/db.js';
import { plantWorld } from './fixture.js';
import { linkArtifactEntity, linkCompetitor } from '../../../src/core/knowledge/entityLinks.js';
import { ensureEntity } from '../../../src/core/knowledge/entityKeys.js';
import { entityNames, mergeEntities, renameEntity } from '../../../src/core/knowledge/entities.js';
import { entityIsUploadOnly, itemIsUploadDerived } from '../../../src/core/knowledge/provenance.js';
import { scopeFor } from '../../../src/core/knowledge/scope.js';
import { knowledgeRepos, newId } from '../../../src/core/store/repos.js';
import { mergeEntitiesAsUser, renameEntityAsUser } from '../../../src/core/feedback/actions.js';
import { exportTrainingData } from '../../../src/core/scoring/export.js';
import { recordRetrieval, runIsUploadExposed, taskIsUploadExposed } from '../../../src/core/knowledge/retrievalLog.js';
import type { Competitor, Finding, Task } from '../../../src/core/types.js';
import { addTask } from '../helpers/research.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

const ALL = { itemTypes: ['finding', 'recommendation', 'flow', 'persona'] as Plant['itemType'][], mutators: [...MUTATORS] };

describe('plantCandidates', () => {
  it('offers the fields of verified current outputs of tasks with a passing review, in this tree only', async () => {
    const w = plantWorld(opened);
    const ftask = await w.findingTask();
    const f = w.findingOf(ftask);
    await w.synthesisTask(f.id);
    await w.personaTask();
    const other = await w.findingTask(w.other.id);
    const all = plantCandidates(w.deps, w.root.id, { seed: 's', n: 100, ...ALL });
    expect(all.length).toBeGreaterThan(10);
    expect(all.every((c) => c.task.workspaceId !== w.other.id && c.task.id !== other.id)).toBe(true);
    const kinds = new Set(all.map((c) => `${c.overlay.itemType}:${c.overlay.field.replace(/^profile:[^:]+:/, 'profile:*:')}:${c.mutator}`));
    for (const k of ['finding:claim:figure', 'finding:claim:unsupported', 'finding:claim:overgeneralize', 'finding:claim:drop_qualifier', 'finding:claim:wrong_quote',
      'finding:subject:wrong_subject', 'finding:evidence:wrong_citation', 'recommendation:title:wrong_subject', 'recommendation:summary:figure', 'persona:profile:*:value:figure']) {
      expect(kinds, k).toContain(k);
    }
    // Every (item, field, mutator) at most once.
    expect(new Set(all.map((c) => `${c.overlay.itemId}|${c.overlay.field}|${c.mutator}`)).size).toBe(all.length);
    // The same seed and store give the same pick.
    expect(plantCandidates(w.deps, w.root.id, { seed: 's', n: 5, ...ALL })).toEqual(plantCandidates(w.deps, w.root.id, { seed: 's', n: 5, ...ALL }));
  });

  it('picks round-robin over item types, then mutators', async () => {
    const w = plantWorld(opened);
    const ftask = await w.findingTask();
    await w.synthesisTask(w.findingOf(ftask).id);
    await w.personaTask();
    const picked = plantCandidates(w.deps, w.root.id, { seed: 'week-1', n: 3, ...ALL });
    expect(new Set(picked.map((c) => c.overlay.itemType)).size).toBe(3);
    const findings = plantCandidates(w.deps, w.root.id, { seed: 'week-1', n: 4, itemTypes: ['finding'], mutators: [...MUTATORS] });
    expect(new Set(findings.map((c) => c.mutator)).size).toBe(4);
  });

  it('leaves out unverified, superseded, excluded, upload-derived and stakeholder outputs, experiment arms and what was planted before', async () => {
    const w = plantWorld(opened);
    const ftask = await w.findingTask();
    const f = w.findingOf(ftask);
    const stask = await w.synthesisTask(f.id);
    const ptask = await w.personaTask();
    const rec = w.store.recommendations.list({ workspaceId: w.root.id })[0]!;
    const persona = w.store.personas.list({ workspaceId: w.root.id })[0]!;
    const items = () => new Set(plantCandidates(w.deps, w.root.id, { seed: 's', n: 100, ...ALL }).map((c) => c.overlay.itemId));
    expect(items()).toEqual(new Set([f.id, rec.id, persona.id]));

    w.store.recommendations.update(rec.id, { includeOverride: false });
    w.store.personas.update(persona.id, { kind: 'stakeholder' });
    expect(items()).toEqual(new Set([f.id]));
    w.store.recommendations.update(rec.id, { includeOverride: undefined, status: 'superseded' });
    w.store.personas.update(persona.id, { kind: 'segment' });
    expect(items()).toEqual(new Set([f.id, persona.id]));

    // An experiment arm task is never a candidate.
    w.store.db.prepare('UPDATE tasks SET experiment_id = ?, arm = ? WHERE id = ?').run('exp_1', 'a', ptask.id);
    expect(items()).toEqual(new Set([f.id]));

    // A plant made before (not skipped) is not made again; a skipped one may be tried again.
    const first = plantCandidates(w.deps, w.root.id, { seed: 's', n: 1, itemTypes: ['finding'], mutators: ['figure'] })[0]!;
    const plant = (status: Plant['status']): Plant => insertPlant(w.store, {
      id: newId('plnt'), batchId: 'pbat_1', rootWorkspaceId: w.root.id, workspaceId: w.root.id, taskId: ftask.id, taskType: ftask.type, round: 1,
      itemType: 'finding', itemId: f.id, field: 'claim', mutator: 'figure', before: first.overlay.before, after: first.overlay.after, seed: 's',
      reviewedBy: 'single', status, trigger: 'api', actor: 'alice', createdAt: new Date().toISOString(), ...(status === 'skipped' ? { verdict: 'skipped' } : {}),
    });
    plant('skipped');
    expect(plantCandidates(w.deps, w.root.id, { seed: 's', n: 1, itemTypes: ['finding'], mutators: ['figure'] })).toHaveLength(1);
    plant('done');
    expect(plantCandidates(w.deps, w.root.id, { seed: 's', n: 1, itemTypes: ['finding'], mutators: ['figure'] })).toHaveLength(0);
    expect(stask.status).toBe('verified');

    // Upload-derived (sticky) outputs never carry a plant.
    w.store.findings.update(f.id, { uploadDerived: true });
    expect(items()).toEqual(new Set());
  });
});

describe('plantCandidates: which tasks and items first (§3.1)', () => {
  const OTHER_CLAIM = 'Support tickets get an answer within 48 hours on weekdays; many customers often complain about weekend delays.';
  /** Two verified finding tasks of the root, each with its own finding. */
  async function two() {
    const w = plantWorld(opened);
    const t1 = await w.findingTask();
    const t2 = await w.findingTask(w.root.id, OTHER_CLAIM);
    const [f1, f2] = [w.findingOf(t1), w.findingOf(t2)];
    expect(f1.id).not.toBe(f2.id);
    /** Moves the time of a task's passing review. */
    const reviewedAt = (t: typeof t1, at: string) =>
      w.store.db.prepare('UPDATE decisions SET created_at = ? WHERE id = ?').run(at, passingReview(w.deps, t)!.decision.id);
    return { w, t1, t2, f1, f2, reviewedAt };
  }

  it('taskIds narrows to those tasks, and only while they are candidates', async () => {
    const { w, t1, t2 } = await two();
    const only = plantCandidates(w.deps, w.root.id, { seed: 's', n: 100, ...ALL, taskIds: [t1.id] });
    expect(only.length).toBeGreaterThan(0);
    expect(new Set(only.map((c) => c.task.id))).toEqual(new Set([t1.id]));
    w.store.tasks.update(t2.id, { status: 'unverified' });
    expect(plantCandidates(w.deps, w.root.id, { seed: 's', n: 100, ...ALL, taskIds: [t2.id] })).toEqual([]);
  });

  it('takes the most recently reviewed task first, whatever the order the tasks were made in', async () => {
    const { w, t1, t2, f1, f2, reviewedAt } = await two();
    const first = () => plantCandidates(w.deps, w.root.id, { seed: 's', n: 1, itemTypes: ['finding'], mutators: ['figure'] })[0]!;
    reviewedAt(t1, '2026-11-25T10:00:00.000Z');
    reviewedAt(t2, '2026-11-24T10:00:00.000Z');
    expect(first().overlay.itemId).toBe(f1.id);
    reviewedAt(t2, '2026-11-26T10:00:00.000Z');
    expect(first().overlay.itemId).toBe(f2.id);
  });

  it('a batch plants an item not yet planted in it before planting one item again', async () => {
    const { w, t1, t2, f1, f2, reviewedAt } = await two();
    reviewedAt(t1, '2026-11-24T10:00:00.000Z');
    reviewedAt(t2, '2026-11-25T10:00:00.000Z');
    // Both mutators apply to both findings; the most recent task's finding comes first in each list.
    const picked = plantCandidates(w.deps, w.root.id, { seed: 's', n: 2, itemTypes: ['finding'], mutators: ['figure', 'unsupported'] });
    expect(picked.map((c) => c.mutator).sort()).toEqual(['figure', 'unsupported']);
    expect(picked.map((c) => c.overlay.itemId).sort()).toEqual([f1.id, f2.id].sort());
    // With one item left to take per mutator, the third plant reuses one.
    const three = plantCandidates(w.deps, w.root.id, { seed: 's', n: 3, itemTypes: ['finding'], mutators: ['figure', 'unsupported'] });
    expect(new Set(three.map((c) => c.overlay.itemId))).toEqual(new Set([f1.id, f2.id]));
  });
});

/** The items of every candidate plant of the root. */
const items = (w: ReturnType<typeof plantWorld>) => new Set(plantCandidates(w.deps, w.root.id, { seed: 's', n: 100, ...ALL }).map((c) => c.overlay.itemId));

describe('plantCandidates: privacy and exclusion (§3.1, R8)', () => {
  it('leaves out a finding the user excluded from synthesis', async () => {
    const w = plantWorld(opened);
    const f = w.findingOf(await w.findingTask());
    expect(items(w)).toEqual(new Set([f.id]));
    w.store.findings.update(f.id, { includeInSynthesis: false });
    expect(items(w)).toEqual(new Set());
  });

  it('leaves out the outputs of a private task type, even with nothing withheld', async () => {
    const w = plantWorld(opened);
    const t = await w.findingTask();
    expect(items(w)).toEqual(new Set([w.findingOf(t).id]));
    w.store.db.prepare("UPDATE tasks SET type = 'own_stakeholders' WHERE id = ?").run(t.id);
    expect(new LessonPrivacy(w.store).blocked(t.id)).toBe(false); // the task type alone keeps it out
    expect(items(w)).toEqual(new Set());
  });

  it('leaves out every output of a task that privacy blocks, also one that is not blocked itself', async () => {
    const w = plantWorld(opened);
    const exposedTask = await w.findingTask(w.root.id, 'Acme Pro costs $10 a month for some teams.');
    const exposedFinding = w.findingOf(exposedTask);
    // In the child: identical page bytes in the root would dedupe to the exposed task's artifact, which the exposed
    // run created, and a finding citing that artifact is excluded too (council round 11).
    const clean = w.findingOf(await w.findingTask(w.child.id, 'Regional banks announced a partnership with Initech yesterday.'));
    // The finding task's worker was shown an upload: its finding is an output of an exposed task.
    const run = w.store.agentRuns.list({ taskId: exposedTask.id }).find((r) => r.role === 'worker')!;
    const upload = w.artifacts.save({ workspaceId: w.root.id, kind: 'upload', mime: 'text/plain', bytes: 'internal memo' });
    recordPromptReads({ store: w.store }, { agentRunId: run.id, workspaceId: w.root.id, role: 'worker', model: run.model, promptVersion: 'pv', taskId: exposedTask.id }, [
      { query: 'uploads', scope: 'node', results: [{ id: upload.id, kind: 'artifact' }], pieces: [], tokensReturned: 1, uploadDerived: true },
    ]);
    // A synthesis cites the exposed finding, and also holds a recommendation on the clean one.
    const stask = await w.synthesisTask(exposedFinding.id);
    const now = new Date().toISOString();
    const other = w.store.recommendations.insert({
      id: newId('rec'), workspaceId: w.root.id, title: 'Price Max for teams', summary: 'Keep Max at $30 a month for many teams.', criteria: {}, findingIds: [clean.id],
      personaFeedback: [], priority: 2, createdAt: now, status: 'verified', taskId: stask.id,
    });
    const privacy = new LessonPrivacy(w.store);
    expect(privacy.blocked(stask.id)).toBe(true);
    expect(privacy.blocked(other.id)).toBe(false); // only its task keeps it out
    const got = items(w);
    expect(got.has(clean.id)).toBe(true);
    expect(got.has(exposedFinding.id)).toBe(false);
    expect(got.has(other.id)).toBe(false);
    expect([...got].some((id) => w.store.recommendations.get(id))).toBe(false);
  });

  it('leaves out an output privacy blocks while its task is not blocked (a recommendation citing an upload-derived fact)', async () => {
    const w = plantWorld(opened);
    const f = w.findingOf(await w.findingTask());
    const stask = await w.synthesisTask(f.id);
    const rec = w.store.recommendations.list({ taskId: stask.id })[0]!;
    const now = new Date().toISOString();
    // A fact that rests on an upload, which no run of the synthesis read.
    const internal = w.store.findings.insert({
      id: newId('fnd'), workspaceId: w.root.id, runId: 'rrun_x', taskId: 'tsk_elsewhere', subject: 'Acme', claim: 'Internal: churn doubled last quarter.', criteria: {},
      evidence: [], status: 'verified', createdAt: now, uploadDerived: true,
    });
    const tainted = w.store.recommendations.insert({
      id: newId('rec'), workspaceId: w.root.id, title: 'Win back churned teams', summary: 'Offer churned teams about $8 a month to return.', criteria: {}, findingIds: [internal.id],
      personaFeedback: [], priority: 2, createdAt: now, status: 'verified', taskId: stask.id,
    });
    const privacy = new LessonPrivacy(w.store);
    expect(privacy.blocked(stask.id)).toBe(false);
    expect(privacy.blocked(tainted.id)).toBe(true); // only the item itself keeps it out
    const got = items(w);
    expect(got.has(rec.id)).toBe(true);
    expect(got.has(tainted.id)).toBe(false);
  });
});

/**
 * Council round 11, the gap after privacy/F10: a finding that cites an artifact whose caption an upload-exposed run
 * wrote is excluded from the export through what cites it, so the privacy check (`LessonPrivacy.blocked`, the
 * export's exclusion) blocks the finding itself too, and no plant serves that caption to a reviewer. The writer is
 * judged when the check runs: one exposed when it wrote, one classified exposed after it wrote.
 */
describe('round 11: a finding citing an artifact whose caption an exposed run wrote', () => {
  it('the probe: the writer was exposed when it wrote the caption; the finding is blocked and no candidate', async () => {
    const w = plantWorld(opened);
    const f = w.findingOf(await w.findingTask());
    // In the child, so its page is another artifact (identical bytes dedupe per workspace).
    const clean = w.findingOf(await w.findingTask(w.child.id, 'Regional banks announced a partnership with Initech yesterday.'));
    expect(items(w)).toEqual(new Set([f.id, clean.id]));
    w.captionWriter(f.id, 'Pricing, from the board deck', true);
    expect(new LessonPrivacy(w.store).blocked(f.id)).toBe(true);
    expect(new LessonPrivacy(w.store).blocked(clean.id)).toBe(false);
    expect(items(w)).toEqual(new Set([clean.id]));
  });

  it('the caption was written while its writer was public, the writer classified exposed later: blocked from then on', async () => {
    const w = plantWorld(opened);
    const f = w.findingOf(await w.findingTask());
    const writer = w.captionWriter(f.id, 'Pricing, from the board deck', false);
    expect(new LessonPrivacy(w.store).blocked(f.id)).toBe(false);
    expect(items(w)).toEqual(new Set([f.id]));
    writer.classify();
    expect(new LessonPrivacy(w.store).blocked(writer.artifactId)).toBe(true);
    expect(new LessonPrivacy(w.store).blocked(f.id)).toBe(true);
    expect(items(w)).toEqual(new Set());
  });
});

describe('plantCandidates: wrong_citation stays inside the review slice', () => {
  it('swaps in only ids of the task\'s review slice, never another artifact of the tree or of another tree', async () => {
    const w = plantWorld(opened);
    const ftask = await w.findingTask();
    const f = w.findingOf(ftask);
    const stask = await w.synthesisTask(f.id);
    const extra = (ws: string, i: number) => w.artifacts.save({ workspaceId: ws, kind: 'text', mime: 'text/plain', bytes: `unrelated page ${ws} ${i}` }).id;
    const outside = new Set([...[0, 1, 2, 3, 4].map((i) => extra(w.root.id, i)), ...[0, 1, 2, 3, 4].map((i) => extra(w.other.id, i))]);
    await w.findingTask(w.other.id); // another tree's findings
    const fSlice = reviewSlice(w.deps, ftask);
    const sSlice = reviewSlice(w.deps, stask);
    const swaps = Array.from({ length: 12 }, (_, i) => plantCandidates(w.deps, w.root.id, { seed: `seed-${i}`, n: 100, ...ALL, mutators: ['wrong_citation'] })).flat();
    const evidence = swaps.filter((c) => c.overlay.field === 'evidence' || c.overlay.field.endsWith(':evidence'));
    expect(evidence.length).toBeGreaterThan(0);
    for (const c of evidence) {
      expect(outside.has(c.overlay.after)).toBe(false);
      expect(reviewSlice(w.deps, c.task).artifactIds.has(c.overlay.after)).toBe(true);
    }
    expect(evidence.filter((c) => c.task.id === ftask.id).every((c) => fSlice.artifactIds.has(c.overlay.after))).toBe(true);
    for (const c of swaps.filter((x) => x.overlay.field === 'findingIds')) {
      expect(sSlice.ids.has(c.overlay.after)).toBe(true);
      expect(w.store.findings.get(c.overlay.after)!.workspaceId).not.toBe(w.other.id);
    }
  });
});

describe('passingReview (spec §3.1: a valid passing review)', () => {
  /** A verified finding task whose final review is a reviewer's `submit_review` scoring 9 (threshold 8), and ways to change it. */
  async function reviewed() {
    const w = plantWorld(opened);
    const task = await w.findingTask();
    const decision = taskLastReviewDecision(w.store, task)!;
    const payload = decision.payload as Record<string, unknown>;
    expect(payload).toMatchObject({ tool: 'submit_review', score: 9 });
    const setPayload = (p: unknown) => void w.store.db.prepare('UPDATE decisions SET payload = ? WHERE id = ?').run(JSON.stringify(p), decision.id);
    const setRunStatus = (status: string) => void w.store.db.prepare('UPDATE agent_runs SET status = ? WHERE id = ?').run(status, decision.agentRunId);
    const passes = () => passingReview(w.deps, w.store.tasks.get(task.id)!) !== undefined;
    const offered = () => plantCandidates(w.deps, w.root.id, { seed: 's', n: 100, ...ALL }).some((c) => c.task.id === task.id);
    const council = (over: Record<string, unknown>) => ({
      tool: 'harness', event: COUNCIL_REVIEW_EVENT, taskId: task.id, round: 1, score: 9, pass: true, issues: [], advisory: [], dropped: [], questions: [], followUps: [], members: [], ...over,
    });
    return { payload, setPayload, setRunStatus, passes, offered, council };
  }

  it('a score at or over the threshold passes; under it, the task is no candidate', async () => {
    const r = await reviewed();
    expect(r.passes()).toBe(true);
    expect(r.offered()).toBe(true);
    r.setPayload({ ...r.payload, score: 8 });
    expect(r.passes()).toBe(true);
    r.setPayload({ ...r.payload, score: 7 });
    expect(r.passes()).toBe(false);
    expect(r.offered()).toBe(false);
  });

  it('a review Decision that is no submit_review, or has no score, is no passing review', async () => {
    const r = await reviewed();
    r.setPayload({ ...r.payload, tool: 'log_decision' });
    expect(r.passes()).toBe(false);
    r.setPayload({ ...r.payload, score: undefined });
    expect(r.passes()).toBe(false);
  });

  it('a review whose run did not end done is no passing review', async () => {
    const r = await reviewed();
    r.setRunStatus('failed');
    expect(r.passes()).toBe(false);
    expect(r.offered()).toBe(false);
  });

  it('a council round passes only when it passed and did not fail', async () => {
    const r = await reviewed();
    r.setPayload(r.council({}));
    expect(r.passes()).toBe(true);
    r.setPayload(r.council({ pass: false }));
    expect(r.passes()).toBe(false);
    r.setPayload(r.council({ failed: 'member a could not be started' }));
    expect(r.passes()).toBe(false);
    expect(r.offered()).toBe(false);
  });
});

describe('round 7, privacy/F16: what wrong_subject puts in', () => {
  it('draws no name of upload-derived, upload-only or exposed provenance; a public competitor and a name of the slice still serve', async () => {
    const w = plantWorld(opened);
    const ftask = await w.findingTask();
    await w.synthesisTask(w.findingOf(ftask).id);
    const now = new Date().toISOString();
    // A competitor resting on an upload, and its entity.
    const upload = w.artifacts.save({ workspaceId: w.root.id, kind: 'upload', mime: 'text/plain', bytes: 'board deck' });
    const hooli = w.store.competitors.insert({
      id: newId('cmp'), workspaceId: w.root.id, name: 'Hooli', threat: 3, directness: 3, comparison: { pricing: 3, onboarding: 3, ux: 3, features: 3 },
      evidence: [upload.id], createdAt: now, updatedAt: now, status: 'verified',
    });
    linkCompetitor(w.store, hooli);
    // An entity nothing attests (upload-only by the fail-safe rule).
    ensureEntity(w.store, { rootWorkspaceId: w.root.id, workspaceId: w.root.id, kind: 'competitor', name: 'Piedmont' });
    const all = plantCandidates(w.deps, w.root.id, { seed: 's', n: 100, itemTypes: ['finding', 'recommendation'], mutators: ['wrong_subject'] });
    expect(all.length).toBeGreaterThan(0);
    const afters = all.map((c) => c.overlay.after);
    expect(afters).not.toContain('Hooli');
    expect(afters).not.toContain('Piedmont');
    expect(afters).toContain('Globex');
  });
});

describe('round 8, privacy/F16 and test-value/F40: wrong_subject names pass the export exclusion', () => {
  /** A task of `ws` one of whose runs read an upload (an upload-exposed task). */
  function exposedTask(w: ReturnType<typeof plantWorld>, ws: string) {
    const t = addTask(w.store, { workspaceId: ws, status: 'verified' });
    const runId = newId('run');
    w.store.agentRuns.insert({ id: runId, workspaceId: ws, taskId: t.id, role: 'worker', model: t.model, token: runId, status: 'done', startedAt: new Date().toISOString() });
    const upload = w.artifacts.save({ workspaceId: ws, kind: 'upload', mime: 'text/plain', bytes: `deck ${runId}` });
    recordRetrieval({ store: w.store }, { workspaceId: ws, agentRunId: runId, taskId: t.id, role: 'worker' }, {
      tool: 'read_artifact', query: upload.id, scope: 'node', results: [{ id: upload.id, kind: 'artifact' }], pieces: [], tokensReturned: 10, latencyMs: 1, uploadDerived: true,
    });
    return t;
  }
  const comparison = { pricing: 3, onboarding: 3, ux: 3, features: 3 };
  /** A verified competitor row with no entity (its name comes from the row only). */
  const competitorRow = (w: ReturnType<typeof plantWorld>, name: string, extra: Partial<Competitor> = {}) => {
    const now = new Date().toISOString();
    return w.store.competitors.insert({ id: newId('cmp'), workspaceId: w.root.id, name, threat: 3, directness: 3, comparison, evidence: [], createdAt: now, updatedAt: now, status: 'verified', ...extra });
  };
  /**
   * The name wrong_subject puts in for finding `f` once its subject is `subject`: the pool's next name after it,
   * alphabetically (`nextSubject`), so a prefix of a name shows whether that name is in the pool.
   */
  const nextName = (w: ReturnType<typeof plantWorld>, f: Finding, subject: string) => {
    w.store.findings.update(f.id, { subject });
    return plantCandidates(w.deps, w.root.id, { seed: 's', n: 100, itemTypes: ['finding'], mutators: ['wrong_subject'] }).find((c) => c.overlay.itemId === f.id)?.overlay.after;
  };
  const fact = (w: ReturnType<typeof plantWorld>, taskId: string, subject: string, extra: Partial<Finding> = {}) =>
    w.store.findings.insert({
      id: newId('fnd'), workspaceId: w.root.id, runId: 'rrun_1', taskId, subject, claim: `${subject} costs $9`, criteria: {}, evidence: [],
      status: 'verified', createdAt: new Date().toISOString(), lifecycle: 'current', ...extra,
    });

  it('the probe: an entity whose only attesting fact an upload-exposed task saved, citing a public page, is not put in', async () => {
    const w = plantWorld(opened);
    const a = w.findingOf(await w.findingTask());
    const { entity } = ensureEntity(w.store, { rootWorkspaceId: w.root.id, workspaceId: w.root.id, kind: 'competitor', name: 'Vandelay' });
    const page = w.artifacts.save({ workspaceId: w.root.id, kind: 'text', mime: 'text/plain', bytes: 'Vandelay pricing page' });
    fact(w, exposedTask(w, w.root.id).id, 'Vandelay', { evidence: [page.id], entityId: entity.id });
    expect(nextName(w, a, 'Vandel')).not.toBe('Vandelay');
    // The export's rule decides: the entity is excluded (so blocked), and public once a public record names it.
    expect(new LessonPrivacy(w.store).blocked(entity.id)).toBe(true);
    fact(w, (await w.findingTask()).id, 'Vandelay', { evidence: [page.id], entityId: entity.id });
    expect(new LessonPrivacy(w.store).blocked(entity.id)).toBe(false);
    expect(nextName(w, a, 'Vandel')).toBe('Vandelay');
  });

  it('a name only the review slice has: put in when its finding is public, not when it is upload-derived', async () => {
    for (const uploadDerived of [false, true]) {
      const w = plantWorld(opened);
      const ftask = await w.findingTask();
      const a = w.findingOf(ftask);
      // A second current output of the same task (so in its review slice), naming a subject nothing in the tree has.
      fact(w, ftask.id, 'Soylent', { runId: ftask.runId, taskRound: a.taskRound, uploadDerived });
      expect(reviewSlice(w.deps, ftask).ids.size).toBeGreaterThan(1);
      if (uploadDerived) expect(nextName(w, a, 'Soy')).not.toBe('Soylent');
      else expect(nextName(w, a, 'Soy')).toBe('Soylent');
    }
  });

  it('each competitor row check: not usable, blocked itself, a withheld task, an entity that is not public', async () => {
    const w = plantWorld(opened);
    const a = w.findingOf(await w.findingTask());
    competitorRow(w, 'Initrode', { status: 'unverified' });
    const upload = w.artifacts.save({ workspaceId: w.root.id, kind: 'upload', mime: 'text/plain', bytes: 'board deck' });
    competitorRow(w, 'Hooli', { evidence: [upload.id] });
    const own = addTask(w.store, { workspaceId: w.root.id, type: 'own_stakeholders', phase: 'stakeholders' as Task['phase'], status: 'running' });
    competitorRow(w, 'Wonka', { taskId: own.id });
    // An alias merged into another entity under a name the survivor does not keep: upload-only by the alias rule.
    const { entity: alias } = ensureEntity(w.store, { rootWorkspaceId: w.root.id, workspaceId: w.root.id, kind: 'competitor', name: 'Pied Piper' });
    const { entity: survivor } = ensureEntity(w.store, { rootWorkspaceId: w.root.id, workspaceId: w.root.id, kind: 'competitor', name: 'Piper Inc' });
    w.store.db.prepare('UPDATE entities SET merged_into_id = ? WHERE id = ?').run(survivor.id, alias.id);
    competitorRow(w, 'Pied Piper', { entityId: alias.id });
    competitorRow(w, 'Stark');
    expect(nextName(w, a, 'Star')).toBe('Stark');
    for (const [prefix, name] of [['Initrod', 'Initrode'], ['Hool', 'Hooli'], ['Wonk', 'Wonka'], ['Pied Pipe', 'Pied Piper']] as const) {
      expect(nextName(w, a, prefix), name).not.toBe(name);
    }
  });
});

describe('round 9, privacy/F16: a reference attests a name by who wrote it', () => {
  /** A run of a task of the root; `exposed`: it read an upload first. */
  function runOf(w: ReturnType<typeof plantWorld>, exposed: boolean) {
    const t = addTask(w.store, { workspaceId: w.root.id, status: 'verified' });
    const runId = newId('run');
    w.store.agentRuns.insert({ id: runId, workspaceId: w.root.id, taskId: t.id, role: 'worker', model: t.model, token: runId, status: 'done', startedAt: new Date().toISOString() });
    if (exposed) {
      const upload = w.artifacts.save({ workspaceId: w.root.id, kind: 'upload', mime: 'text/plain', bytes: `deck ${runId}` });
      recordRetrieval({ store: w.store }, { workspaceId: w.root.id, agentRunId: runId, taskId: t.id, role: 'worker' }, {
        tool: 'read_artifact', query: upload.id, scope: 'node', results: [{ id: upload.id, kind: 'artifact' }], pieces: [], tokensReturned: 10, latencyMs: 1, uploadDerived: true,
      });
    }
    return { agentRunId: runId, taskId: t.id };
  }
  const nextName = (w: ReturnType<typeof plantWorld>, f: Finding, subject: string) => {
    w.store.findings.update(f.id, { subject });
    return plantCandidates(w.deps, w.root.id, { seed: 's', n: 100, itemTypes: ['finding'], mutators: ['wrong_subject'] }).find((c) => c.overlay.itemId === f.id)?.overlay.after;
  };

  for (const flow of [undefined, 'Checkout'] as const) {
    it(`the probe${flow ? ' (the page has a flow: the capture also writes a has_flow edge)' : ''}: an exposed run's deduped capture of a public page names a competitor; the name is not public`, async () => {
      const w = plantWorld(opened);
      const a = w.findingOf(await w.findingTask());
      const bytes = 'Vandelay pricing page';
      const page = w.artifacts.save({ workspaceId: w.root.id, kind: 'text', mime: 'text/plain', bytes, ...(flow ? { flow } : {}), ...runOf(w, false) });
      const { entity } = ensureEntity(w.store, { rootWorkspaceId: w.root.id, workspaceId: w.root.id, kind: 'competitor', name: 'Vandelay' });
      const exposed = runOf(w, true);
      const again = w.artifacts.save({ workspaceId: w.root.id, kind: 'text', mime: 'text/plain', bytes, entityId: entity.id, ...exposed });
      expect(again.id).toBe(page.id);
      if (flow) linkArtifactEntity(w.store, again, { kind: 'competitor', name: 'Vandelay' });
      expect(new LessonPrivacy(w.store).blocked(page.id)).toBe(false);
      expect(new LessonPrivacy(w.store).blocked(entity.id)).toBe(true);
      expect(nextName(w, a, 'Vandel')).not.toBe('Vandelay');
      // A capture by a public run naming it makes it public.
      w.artifacts.save({ workspaceId: w.root.id, kind: 'text', mime: 'text/plain', bytes, entityId: entity.id, ...runOf(w, false) });
      expect(new LessonPrivacy(w.store).blocked(entity.id)).toBe(false);
      expect(nextName(w, a, 'Vandel')).toBe('Vandelay');
    });
  }
});

/**
 * Council round 10, privacy/F16: a reference attests the name it was written with. A merge moves the loser's references
 * to the survivor, but they keep attesting the loser's name (now an alias), never the survivor's; and the merge judges
 * both names by the export's exclusion. So a merge never makes an exposed-only name public: not for `wrong_subject`,
 * and not for the default export's `entity_merge` event.
 */
describe('round 10, privacy/F16: a merge never makes a name public', () => {
  /** A task of the root and its run; `read`: an artifact the run read (an upload makes it exposed). */
  function taskRun(w: ReturnType<typeof plantWorld>, read?: string) {
    const t = addTask(w.store, { workspaceId: w.root.id, status: 'verified' });
    const runId = newId('run');
    w.store.agentRuns.insert({ id: runId, workspaceId: w.root.id, taskId: t.id, role: 'worker', model: t.model, token: runId, status: 'done', startedAt: new Date().toISOString() });
    if (read) {
      recordRetrieval({ store: w.store }, { workspaceId: w.root.id, agentRunId: runId, taskId: t.id, role: 'worker' }, {
        tool: 'read_artifact', query: read, scope: 'node', results: [{ id: read, kind: 'artifact' }], pieces: [], tokensReturned: 10, latencyMs: 1, uploadDerived: false,
      });
    }
    return t;
  }
  const verifiedFact = (w: ReturnType<typeof plantWorld>, taskId: string, entityId: string, evidence: string) =>
    w.store.findings.insert({
      id: newId('fnd'), workspaceId: w.root.id, runId: 'rrun_1', taskId, subject: 'x', claim: 'x costs $9', criteria: {}, evidence: [evidence],
      status: 'verified', createdAt: new Date().toISOString(), lifecycle: 'current', entityId,
    });
  const nextName = (w: ReturnType<typeof plantWorld>, f: Finding, subject: string) => {
    w.store.findings.update(f.id, { subject });
    return plantCandidates(w.deps, w.root.id, { seed: 's', n: 100, itemTypes: ['finding'], mutators: ['wrong_subject'] }).find((c) => c.overlay.itemId === f.id)?.overlay.after;
  };
  const mergeEvents = (w: ReturnType<typeof plantWorld>, includeUploads = false) =>
    exportTrainingData(w.root.id, { store: w.store }, includeUploads)
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { type?: string; feedbackEvent?: { kind: string } })
      .filter((l) => l.type === 'feedback_event' && l.feedbackEvent!.kind === 'entity_merge');
  const entity = (w: ReturnType<typeof plantWorld>, name: string) =>
    ensureEntity(w.store, { rootWorkspaceId: w.root.id, workspaceId: w.root.id, kind: 'competitor', name }).entity;

  it('the probe: an exposed-only survivor merged with a public loser; its name is not put in and the merge event is out of the default export', async () => {
    const w = plantWorld(opened);
    const a = w.findingOf(await w.findingTask());
    const page = w.artifacts.save({ workspaceId: w.root.id, kind: 'text', mime: 'text/plain', bytes: 'competitor pricing page' });
    const upload = w.artifacts.save({ workspaceId: w.root.id, kind: 'upload', mime: 'text/plain', bytes: 'board deck' });
    const survivor = entity(w, 'Vandelay');
    verifiedFact(w, taskRun(w, upload.id).id, survivor.id, page.id); // only an exposed task's fact names it
    const loser = entity(w, 'Kramerica');
    verifiedFact(w, taskRun(w).id, loser.id, page.id);
    expect(new LessonPrivacy(w.store).blocked(survivor.id)).toBe(true);
    mergeEntitiesAsUser(w.store, survivor.id, loser.id, { actor: 'alice' });
    expect(nextName(w, a, 'Vandel')).not.toBe('Vandelay');
    expect(nextName(w, a, 'Kramer')).toBe('Kramerica');
    expect(mergeEvents(w)).toEqual([]);
    expect(mergeEvents(w, true)).toHaveLength(1);
  });

  it("a name public at the merge whose own reference is exposed later: the loser's references, written with another name, do not attest it", async () => {
    const w = plantWorld(opened);
    const a = w.findingOf(await w.findingTask());
    const page = w.artifacts.save({ workspaceId: w.root.id, kind: 'text', mime: 'text/plain', bytes: 'competitor pricing page' });
    const read = w.artifacts.save({ workspaceId: w.root.id, kind: 'text', mime: 'text/plain', bytes: 'a memo' });
    const survivor = entity(w, 'Vandelay');
    verifiedFact(w, taskRun(w, read.id).id, survivor.id, page.id);
    const loser = entity(w, 'Kramerica');
    verifiedFact(w, taskRun(w).id, loser.id, page.id);
    const merged = mergeEntitiesAsUser(w.store, survivor.id, loser.id, { actor: 'alice' });
    expect(merged).toMatchObject({ swappedNames: false, survivor: { name: 'Vandelay', aliases: ['Kramerica'] } });
    expect(nextName(w, a, 'Vandel')).toBe('Vandelay');
    expect(mergeEvents(w)).toHaveLength(1);
    // Identical upload bytes reclassify what the survivor's own run read: that run is exposed now.
    w.store.artifacts.update(read.id, { uploadDerived: true });
    expect(new LessonPrivacy(w.store).blocked(survivor.id)).toBe(true);
    expect(nextName(w, a, 'Vandel')).not.toBe('Vandelay');
    expect(mergeEvents(w)).toEqual([]);
  });

  it('a public name the user renames keeps the references that attested it', async () => {
    const w = plantWorld(opened);
    const page = w.artifacts.save({ workspaceId: w.root.id, kind: 'text', mime: 'text/plain', bytes: 'competitor pricing page' });
    const upload = w.artifacts.save({ workspaceId: w.root.id, kind: 'upload', mime: 'text/plain', bytes: 'board deck' });
    const survivor = entity(w, 'Vandelay');
    verifiedFact(w, taskRun(w, upload.id).id, survivor.id, page.id);
    const loser = entity(w, 'Kramerica');
    verifiedFact(w, taskRun(w).id, loser.id, page.id);
    // Swapped: the survivor shows the loser's public name, attested by the loser's references.
    expect(mergeEntities(w.store, survivor.id, loser.id, 'alice')).toMatchObject({ swappedNames: true, survivor: { name: 'Kramerica' } });
    expect(new LessonPrivacy(w.store).blocked(survivor.id)).toBe(false);
    renameEntity(w.store, survivor.id, 'Kramerica Industries');
    expect(new LessonPrivacy(w.store).blocked(survivor.id)).toBe(false);
  });
});

/**
 * Council round 11, privacy/F16 (orchestrator direction) and test-value/F53: every name of an entity (its name, an
 * alias in `aliases`, a merged row's name, a name in a merge or rename event) is judged by the references written with
 * it, under the export's exclusion at export time; being in the survivor's `aliases` makes no name public. A rename
 * keeps which references attested the previous name. F53: the rename judges the previous name by the export's
 * exclusion, so a name only an exposed task's record attests never reaches `aliases` (and a later merge carries none).
 */
describe('round 11, privacy/F16 and test-value/F53: every name is judged by its attestations', () => {
  function taskRun(w: ReturnType<typeof plantWorld>, read?: string) {
    const t = addTask(w.store, { workspaceId: w.root.id, status: 'verified' });
    const runId = newId('run');
    w.store.agentRuns.insert({ id: runId, workspaceId: w.root.id, taskId: t.id, role: 'worker', model: t.model, token: runId, status: 'done', startedAt: new Date().toISOString() });
    if (read) {
      recordRetrieval({ store: w.store }, { workspaceId: w.root.id, agentRunId: runId, taskId: t.id, role: 'worker' }, {
        tool: 'read_artifact', query: read, scope: 'node', results: [{ id: read, kind: 'artifact' }], pieces: [], tokensReturned: 10, latencyMs: 1, uploadDerived: false,
      });
    }
    return t;
  }
  const verifiedFact = (w: ReturnType<typeof plantWorld>, taskId: string, entityId: string, evidence: string) =>
    w.store.findings.insert({
      id: newId('fnd'), workspaceId: w.root.id, runId: 'rrun_1', taskId, subject: 'x', claim: 'x costs $9', criteria: {}, evidence: [evidence],
      status: 'verified', createdAt: new Date().toISOString(), lifecycle: 'current', entityId,
    });
  const events = (w: ReturnType<typeof plantWorld>, kind: string, includeUploads = false) =>
    exportTrainingData(w.root.id, { store: w.store }, includeUploads)
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { type?: string; feedbackEvent?: { kind: string } })
      .filter((l) => l.type === 'feedback_event' && l.feedbackEvent!.kind === kind);
  const entity = (w: ReturnType<typeof plantWorld>, name: string) =>
    ensureEntity(w.store, { rootWorkspaceId: w.root.id, workspaceId: w.root.id, kind: 'competitor', name }).entity;
  const exclusion = (w: ReturnType<typeof plantWorld>) => {
    const p = new LessonPrivacy(w.store);
    return (id: string) => p.blocked(id);
  };

  it("the probe: a loser public at the merge whose only source is classified exposed later: its alias and the merge event leave the export", () => {
    const w = plantWorld(opened);
    const page = w.artifacts.save({ workspaceId: w.root.id, kind: 'text', mime: 'text/plain', bytes: 'competitor pricing page' });
    const memo = w.artifacts.save({ workspaceId: w.root.id, kind: 'text', mime: 'text/plain', bytes: 'a memo the loser task read' });
    const survivor = entity(w, 'Vandelay');
    verifiedFact(w, taskRun(w).id, survivor.id, page.id);
    const loser = entity(w, 'Kramerica');
    verifiedFact(w, taskRun(w, memo.id).id, loser.id, page.id);
    const merged = mergeEntitiesAsUser(w.store, survivor.id, loser.id, { actor: 'alice' });
    expect(merged).toMatchObject({ aliasUploadOnly: false, survivor: { aliases: ['Kramerica'] } });
    expect(events(w, 'entity_merge')).toHaveLength(1);
    expect(entityIsUploadOnly(w.store, loser.id, exclusion(w))).toBe(false);
    // Identical upload bytes reclassify what the loser's only source read: that task is exposed now.
    w.store.artifacts.update(memo.id, { uploadDerived: true });
    expect(entityIsUploadOnly(w.store, loser.id, exclusion(w))).toBe(true);
    expect(new LessonPrivacy(w.store).blocked(loser.id)).toBe(true);
    expect(events(w, 'entity_merge')).toEqual([]);
    expect(events(w, 'entity_merge', true)).toHaveLength(1);
    // The survivor's own name stays public.
    expect(new LessonPrivacy(w.store).blocked(survivor.id)).toBe(false);
  });

  it('an alias a rename kept is judged by the references that attested it: its only source classified later takes the rename event out', () => {
    const w = plantWorld(opened);
    const page = w.artifacts.save({ workspaceId: w.root.id, kind: 'text', mime: 'text/plain', bytes: 'competitor pricing page' });
    const memo = w.artifacts.save({ workspaceId: w.root.id, kind: 'text', mime: 'text/plain', bytes: 'a memo' });
    const e = entity(w, 'Vandelay');
    verifiedFact(w, taskRun(w, memo.id).id, e.id, page.id);
    renameEntityAsUser(w.store, e.id, 'Vandelay Industries', { actor: 'alice' });
    expect(knowledgeRepos(w.store).entities.get(e.id)!.aliases).toEqual(['Vandelay']);
    verifiedFact(w, taskRun(w).id, e.id, page.id); // a public record written with the new name
    expect(events(w, 'entity_rename')).toHaveLength(1);
    w.store.artifacts.update(memo.id, { uploadDerived: true });
    expect(events(w, 'entity_rename')).toEqual([]);
    expect(events(w, 'entity_rename', true)).toHaveLength(1);
    expect(new LessonPrivacy(w.store).blocked(e.id)).toBe(false); // the new name stays public
  });

  it("an alias whose only source is upload-derived later is marked as an upload on the entity's card", () => {
    const w = plantWorld(opened);
    const page = w.artifacts.save({ workspaceId: w.root.id, kind: 'text', mime: 'text/plain', bytes: 'competitor pricing page' });
    const other = w.artifacts.save({ workspaceId: w.root.id, kind: 'text', mime: 'text/plain', bytes: 'another page' });
    const survivor = entity(w, 'Vandelay');
    verifiedFact(w, taskRun(w).id, survivor.id, page.id);
    const loser = entity(w, 'Kramerica');
    verifiedFact(w, taskRun(w).id, loser.id, other.id);
    mergeEntities(w.store, survivor.id, loser.id, 'alice');
    const scope = scopeFor(w.store, w.root.id);
    const ref = { id: expect.stringMatching(/^enr_[0-9A-Z]{26}$/), kind: 'entity_name' };
    expect(entityNames(w.store, scope, survivor.id).aliases).toEqual([{ name: 'Kramerica', uploadOnly: false, ref }]);
    w.store.artifacts.update(other.id, { uploadDerived: true });
    expect(entityNames(w.store, scope, survivor.id).aliases).toEqual([{ name: 'Kramerica', uploadOnly: true, ref }]);
  });

  /**
   * Council round 13, privacy/F16: a card logged an alias only when it was upload-only already, and under the
   * survivor's id, so a reader shown an alias public at the read stayed public when the alias's backing capture was
   * classified later. Every served name is logged by its own attestation (`entityNameRef`), judged when asked.
   */
  it('round 13, privacy/F16: a card served an alias backed by a capture, public at the read; classified later, the reader is exposed', async () => {
    const w = plantWorld(opened);
    const page = w.artifacts.save({ workspaceId: w.root.id, kind: 'text', mime: 'text/plain', bytes: 'competitor pricing page' });
    const survivor = entity(w, 'Vandelay');
    verifiedFact(w, taskRun(w).id, survivor.id, page.id);
    const loser = entity(w, 'Kramerica');
    const backed = w.artifacts.save({ workspaceId: w.root.id, kind: 'text', mime: 'text/plain', bytes: 'kramerica about page', entityId: loser.id });
    mergeEntities(w.store, survivor.id, loser.id, 'alice');
    expect(knowledgeRepos(w.store).entities.get(survivor.id)!.aliases).toEqual(['Kramerica']);
    // A run reads the survivor's card: the alias is served, public.
    const reader = addTask(w.store, { workspaceId: w.root.id, status: 'running' });
    const runId = newId('run');
    w.store.agentRuns.insert({ id: runId, workspaceId: w.root.id, taskId: reader.id, role: 'worker', model: reader.model, token: runId, status: 'done', startedAt: new Date().toISOString() });
    const card = await w.handle({ agentRunId: runId, taskId: reader.id, workspaceId: w.root.id, role: 'worker', model: reader.model, promptVersion: 'pv' }, 'get_card', { entity_id: survivor.id });
    expect(JSON.stringify(card)).toContain('alias: Kramerica');
    expect(JSON.stringify(card)).not.toContain('[upload]');
    expect(runIsUploadExposed(w.store, runId)).toBe(false);
    // The alias's backing artifact is classified as an upload: the name the reader was served is upload-only now.
    w.store.artifacts.update(backed.id, { uploadDerived: true });
    expect(entityIsUploadOnly(w.store, survivor.id)).toBe(false); // the survivor's own name stays public
    expect(runIsUploadExposed(w.store, runId)).toBe(true);
    expect(taskIsUploadExposed(w.store, reader.id)).toBe(true);
  });

  /**
   * Council round 14, privacy/F21: the name reference was `<entity id>#<name key>`, so the alias text sat in the
   * retrieval result id, which the default export carries as it is: a site password equal to the alias, configured after
   * the alias was saved, was redacted on the card and exported in the id. The reference is opaque now (`enr_` id), still
   * resolving to that name's attestations; an id of the old form is still judged and is dropped from the export.
   */
  it('round 14, privacy/F21: a served alias equal to a site password is never in the exported retrieval ids', async () => {
    const w = plantWorld(opened);
    const page = w.artifacts.save({ workspaceId: w.root.id, kind: 'text', mime: 'text/plain', bytes: 'competitor pricing page' });
    const other = w.artifacts.save({ workspaceId: w.root.id, kind: 'text', mime: 'text/plain', bytes: 'another page' });
    const survivor = entity(w, 'Vandelay');
    verifiedFact(w, taskRun(w).id, survivor.id, page.id);
    const loser = entity(w, 'zorblaxsecret');
    verifiedFact(w, taskRun(w).id, loser.id, other.id);
    mergeEntities(w.store, survivor.id, loser.id, 'alice');
    w.store.identities.insert({ id: 'idn_1', workspaceId: w.root.id, site: 'rival.test', name: 'n', email: 'n@x.test', password: 'zorblaxsecret', createdAt: new Date().toISOString() });
    const reader = addTask(w.store, { workspaceId: w.root.id, status: 'running' });
    const runId = newId('run');
    w.store.agentRuns.insert({ id: runId, workspaceId: w.root.id, taskId: reader.id, role: 'worker', model: reader.model, token: runId, status: 'done', startedAt: new Date().toISOString() });
    const card = await w.handle({ agentRunId: runId, taskId: reader.id, workspaceId: w.root.id, role: 'worker', model: reader.model, promptVersion: 'pv' }, 'get_card', { entity_id: survivor.id });
    expect(JSON.stringify(card)).not.toContain('zorblaxsecret');
    const ids = knowledgeRepos(w.store).retrievalEvents.list({ workspaceId: w.root.id }).filter((e) => e.agentRunId === runId).flatMap((e) => e.resultIds);
    const nameRef = ids.find((r) => r.kind === 'entity_name')!;
    expect(nameRef.id).toMatch(/^enr_[0-9A-Z]{26}$/);
    // A reference of the old form (round 13) is still judged, and the export never carries it.
    recordRetrieval({ store: w.store }, { workspaceId: w.root.id, agentRunId: runId, taskId: reader.id, role: 'worker' }, {
      tool: 'get_card', query: survivor.id, scope: 'node', results: [{ id: `${survivor.id}#zorblaxsecret`, kind: 'entity_name' }], pieces: [], tokensReturned: 10, latencyMs: 1, uploadDerived: false,
    });
    expect(itemIsUploadDerived(w.store, `${survivor.id}#zorblaxsecret`)).toBe(false);
    expect(runIsUploadExposed(w.store, runId)).toBe(false);
    const exported = exportTrainingData(w.root.id, { store: w.store });
    expect(exported).toContain(nameRef.id);
    expect(exported).not.toContain('zorblaxsecret');
    // The opaque reference still judges that name: its only source classified later makes it upload-only.
    w.store.artifacts.update(other.id, { uploadDerived: true });
    expect(itemIsUploadDerived(w.store, nameRef.id)).toBe(true);
    expect(itemIsUploadDerived(w.store, `${survivor.id}#zorblaxsecret`)).toBe(true);
    expect(runIsUploadExposed(w.store, runId)).toBe(true);
  });

  it('F53, the probe: a name only an exposed task attests, renamed and then merged, never reaches the survivor\'s aliases', () => {
    const w = plantWorld(opened);
    const page = w.artifacts.save({ workspaceId: w.root.id, kind: 'text', mime: 'text/plain', bytes: 'competitor pricing page' });
    const upload = w.artifacts.save({ workspaceId: w.root.id, kind: 'upload', mime: 'text/plain', bytes: 'board deck' });
    const e = entity(w, 'Vandelay');
    verifiedFact(w, taskRun(w, upload.id).id, e.id, page.id); // exposed, not upload-derived
    const renamed = renameEntity(w.store, e.id, 'Vandelay Industries');
    expect(renamed).toMatchObject({ aliasUploadOnly: true, entity: { aliases: [] } });
    expect(renamed.uploadRefs.length).toBeGreaterThan(0);
    const s = entity(w, 'Globex');
    verifiedFact(w, taskRun(w).id, s.id, page.id);
    const merged = mergeEntities(w.store, s.id, e.id, 'alice');
    expect(merged.survivor.aliases).not.toContain('Vandelay');
  });
});
