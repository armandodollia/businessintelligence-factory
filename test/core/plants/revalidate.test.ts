/**
 * Council round 9, correctness advice: a queued plant replays a review of the planted output as it was when it was
 * planted. Right before its run starts the plant checks the output again (the same item, the same owner task, the same
 * value of the planted field); when it changed hands or changed, the plant ends skipped without a run.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { saveFlow, type SaveFlowInput } from '../../../src/core/flows/flows.js';
import type { FakeScript } from '../../../src/core/harness/adapter.js';
import type { Semaphore } from '../../../src/core/harness/semaphore.js';
import { recordRetrieval } from '../../../src/core/knowledge/retrievalLog.js';
import { plantCandidates, plantStillEligible } from '../../../src/core/learning/plants/candidates.js';
import { startPlantBatch } from '../../../src/core/learning/plants/run.js';
import { ensureEntity } from '../../../src/core/knowledge/entityKeys.js';
import { PLANT_RUN_SQL } from '../../../src/core/learning/plants/store.js';
import { runTaskWithReview } from '../../../src/core/research/reviewLoop.js';
import type { Store } from '../../../src/core/store/db.js';
import { newId } from '../../../src/core/store/repos.js';
import { createWorkspace } from '../../../src/core/workspace/tree.js';
import { addTask, researchSetup, review } from '../helpers/research.js';
import { plantWorld } from './fixture.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

describe('round 9: a queued plant checks the planted output again before its run starts', () => {
  it('a verified re-save by another task while the plant is queued: skipped, no plant run', async () => {
    const w = plantWorld(opened);
    await w.personaTask();
    const { plants, done } = startPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['persona'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    expect(plants).toHaveLength(1);
    const persona = w.store.personas.get(plants[0]!.itemId)!;
    const other = addTask(w.store, { workspaceId: w.root.id, type: 'persona_profile', phase: 'market_research', status: 'verified' });
    w.store.personas.update(persona.id, { taskId: other.id, version: persona.version + 1 });
    const [plant] = await done;
    expect(plant).toMatchObject({ status: 'skipped', verdict: 'skipped', reason: expect.stringMatching(/saved again by another task/) });
    expect(w.requests.filter((r) => r.kind === 'audit')).toHaveLength(0);
  });

  it('the planted field changed under the same task: skipped, no plant run', async () => {
    const w = plantWorld(opened);
    const task = await w.findingTask();
    const { plants, done } = startPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    expect(plants[0]).toMatchObject({ field: 'claim', taskId: task.id });
    const f = w.store.findings.get(plants[0]!.itemId)!;
    w.store.findings.update(f.id, { claim: `${f.claim} Edited.` });
    const [plant] = await done;
    expect(plant).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/planted field changed/) });
    expect(w.requests.filter((r) => r.kind === 'audit')).toHaveLength(0);
  });

  it('the planted item is gone: skipped, no plant run', async () => {
    const w = plantWorld(opened);
    await w.findingTask();
    const { plants, done } = startPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    w.store.db.prepare('DELETE FROM findings WHERE id = ?').run(plants[0]!.itemId);
    const [plant] = await done;
    expect(plant).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/planted output is gone/) });
    expect(w.requests.filter((r) => r.kind === 'audit')).toHaveLength(0);
  });

  it('unchanged: the plant runs', async () => {
    const w = plantWorld(opened);
    await w.findingTask();
    const [plant] = await startPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' }).done;
    expect(plant).toMatchObject({ status: 'done' });
    expect(w.requests.filter((r) => r.kind === 'audit')).toHaveLength(1);
  });
});

/**
 * Council round 10, correctness/F23 = privacy/F19: the start gate re-runs the whole candidate predicate the selection
 * used (`plantStillEligible`), privacy included, so an output that became upload-derived or exposed after it was
 * picked is never replayed: at the first gate and at the run's worker slot.
 */
describe('round 10, correctness/F23 = privacy/F19: a queued plant checks its output is still a candidate', () => {
  /** The artifact the finding cites as evidence. */
  const citedArtifact = (w: ReturnType<typeof plantWorld>, findingId: string) => w.store.findings.get(findingId)!.evidence[0]!;

  it('a cited artifact became upload-derived while the plant was queued: skipped at the first gate, no plant run', async () => {
    const w = plantWorld(opened);
    await w.findingTask();
    const { plants, done } = startPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    expect(plants).toHaveLength(1);
    // Identical upload bytes reclassify the cited artifact (an upload of the same bytes).
    w.store.artifacts.update(citedArtifact(w, plants[0]!.itemId), { uploadDerived: true });
    const [plant] = await done;
    expect(plant).toMatchObject({ status: 'skipped', verdict: 'skipped', reason: expect.stringMatching(/no longer a plant candidate: .*upload-derived or exposed/) });
    expect(w.requests.filter((r) => r.kind === 'audit')).toHaveLength(0);
  });

  it('an exposed confirming walk filled an expectation of the planted flow: skipped at the first gate, no plant run', async () => {
    const s = researchSetup(opened, {
      pick: (r) => {
        if (r.kind === 'review') return review(9);
        if (r.kind !== 'work') return undefined;
        return (async (t) => {
          const saved = saveFlow(s.store, { workspaceId: r.task!.workspaceId, taskId: r.task!.id, taskRound: 1 }, flowInput(false));
          if (!saved.saved) throw new Error('flow not saved');
          await t.call('submit_result', { summary: 'walked the sign-up' });
        }) satisfies FakeScript;
      },
    });
    const ws = createWorkspace(s.store, { name: 'Acme', sector: 'saas' });
    const task = await runTaskWithReview(addTask(s.store, { workspaceId: ws.id, type: 'flow_walkthrough', phase: 'deep_dives', subject: 'Acme' }), s.deps);
    expect(task.status).toBe('verified');
    const { plants, done } = startPlantBatch(s.deps, { workspaceId: ws.id, n: 1, itemTypes: ['flow'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    expect(plants).toHaveLength(1);
    // A walk by a run that read an upload confirms the version and fills its missing expectations (no owning task).
    const run = exposedRun(s, ws.id);
    const confirmed = saveFlow(s.store, { workspaceId: ws.id, agentRunId: run }, flowInput(true));
    expect(confirmed).toMatchObject({ saved: true, relation: 'confirmed', expectationsAdded: [1] });
    const [plant] = await done;
    expect(plant).toMatchObject({ status: 'skipped', verdict: 'skipped', reason: expect.stringMatching(/no longer a plant candidate: .*upload-derived or exposed/) });
    expect(s.requests.filter((r) => r.kind === 'audit')).toHaveLength(0);
  });

  it('a cited artifact became upload-derived while the plant run waited for its worker slot: skipped, its run never starts', async () => {
    const w = plantWorld(opened, { config: (c) => void (c.limits.maxParallelWorkers = 1) });
    await w.findingTask();
    let free!: () => void;
    const busy = new Promise<void>((r) => (free = r));
    let holding!: () => void;
    const held = new Promise<void>((r) => (holding = r));
    const other = w.deps.supervisor.run({
      ctx: { workspaceId: w.root.id, role: 'worker', model: { provider: 'claude', model: 'sonnet' }, promptVersion: 'p' },
      prompt: 'p', systemPrompt: 's', needsBrowser: false,
      fake: async () => {
        holding();
        await busy;
      },
    });
    await held;
    // An explicit signal that the plant's run queued for the only slot (after the first gate passed).
    const workers = (w.deps.supervisor as unknown as { workers: Semaphore }).workers;
    let queued!: () => void;
    const planted = new Promise<void>((r) => (queued = r));
    const acquire = workers.acquire.bind(workers);
    workers.acquire = (signal) => {
      const slot = acquire(signal);
      if (workers.waiting > 0) queued();
      return slot;
    };
    const { plants, done } = startPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    await planted;
    w.store.artifacts.update(citedArtifact(w, plants[0]!.itemId), { uploadDerived: true });
    free();
    await other;
    const [plant] = await done;
    expect(plant).toMatchObject({ status: 'skipped', verdict: 'skipped', reason: expect.stringMatching(/no longer a plant candidate: .*upload-derived or exposed/) });
    expect(w.store.db.prepare(`SELECT COUNT(*) AS n FROM agent_runs WHERE ${PLANT_RUN_SQL()}`).get()).toEqual({ n: 0 });
  });

  it('the planted task is no longer verified: skipped, no plant run', async () => {
    const w = plantWorld(opened);
    const task = await w.findingTask();
    const { done } = startPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    w.store.tasks.update(task.id, { status: 'failed' });
    const [plant] = await done;
    expect(plant).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/no longer a plant candidate: the task/) });
    expect(w.requests.filter((r) => r.kind === 'audit')).toHaveLength(0);
  });

  it('the user excluded the planted finding from synthesis: skipped, no plant run', async () => {
    const w = plantWorld(opened);
    await w.findingTask();
    const { plants, done } = startPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    w.store.findings.update(plants[0]!.itemId, { includeInSynthesis: false });
    const [plant] = await done;
    expect(plant).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/no longer a plant candidate: the output is excluded/) });
    expect(w.requests.filter((r) => r.kind === 'audit')).toHaveLength(0);
  });
});

/**
 * Council round 11, the gap after privacy/F10: the start gate asks the export's exclusion of the planted finding, so a
 * finding that cites an artifact whose caption an upload-exposed run wrote is never replayed to a reviewer, whether
 * the writer was exposed when it wrote or classified exposed after.
 */
describe('round 11: a queued plant of a finding citing an artifact whose caption an exposed run wrote', () => {
  const queued = (w: ReturnType<typeof plantWorld>) => startPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
  const skipped = { status: 'skipped', verdict: 'skipped', reason: expect.stringMatching(/no longer a plant candidate: .*upload-derived or exposed/) };

  it('the probe: an exposed run wrote the caption while the plant was queued: skipped at the first gate, no plant run', async () => {
    const w = plantWorld(opened);
    await w.findingTask();
    const { plants, done } = queued(w);
    expect(plants).toHaveLength(1);
    w.captionWriter(plants[0]!.itemId, 'Pricing, from the board deck', true);
    const [plant] = await done;
    expect(plant).toMatchObject(skipped);
    expect(w.requests.filter((r) => r.kind === 'audit')).toHaveLength(0);
  });

  it('the caption was written while its writer was public, the writer classified exposed while the plant was queued: skipped, no plant run', async () => {
    const w = plantWorld(opened);
    const f = w.findingOf(await w.findingTask());
    const writer = w.captionWriter(f.id, 'Pricing, from the board deck', false);
    const { plants, done } = queued(w);
    expect(plants.map((p) => p.itemId)).toEqual([f.id]);
    writer.classify();
    const [plant] = await done;
    expect(plant).toMatchObject(skipped);
    expect(w.requests.filter((r) => r.kind === 'audit')).toHaveLength(0);
  });
});

/** The flow the flow probe walks: one step with a figure in its observation; `expectations` adds the walker's. */
function flowInput(expectations: boolean): SaveFlowInput {
  return {
    subject: { kind: 'company', name: 'Acme' }, flowTypeKey: 'sign_up', variant: 'Email', primary: true, name: 'Acme sign-up', goal: 'Create an account', reachedGoal: true,
    steps: [
      {
        action: 'Open the sign-up page', observation: 'A form with 12 fields', asked: ['email', 'phone'],
        ...(expectations ? { expected: 'A short form with 2 fields', expectation: 'not_met' as const, mismatch: 'asked_more' as const } : {}),
      },
    ],
  };
}

/** A run of `ws` that read an upload (upload-exposed). */
function exposedRun(s: ReturnType<typeof researchSetup>, ws: string): string {
  const runId = newId('run');
  s.store.agentRuns.insert({ id: runId, workspaceId: ws, role: 'worker', model: { provider: 'claude', model: 'sonnet' }, token: runId, status: 'done', startedAt: new Date().toISOString() });
  const upload = s.artifacts.save({ workspaceId: ws, kind: 'upload', mime: 'text/plain', bytes: `deck ${runId}` });
  recordRetrieval({ store: s.store }, { workspaceId: ws, agentRunId: runId, role: 'worker' }, {
    tool: 'read_artifact', query: upload.id, scope: 'node', results: [{ id: upload.id, kind: 'artifact' }], pieces: [], tokensReturned: 10, latencyMs: 1, uploadDerived: true,
  });
  return runId;
}

/**
 * Council round 11, correctness/F23 = privacy/F19: the gate re-validates the whole stored overlay. Every name or id the
 * overlay brings in (a `wrong_subject` replacement name, a `wrong_citation` id) must still be one the selection would
 * offer now (a public subject of the tree or of the review slice; an id of the review slice), else the plant is
 * skipped.
 */
describe('round 11, correctness/F23 = privacy/F19: the gate re-validates what the overlay brings in', () => {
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

  it('the probe: the wrong_subject replacement name became upload-exposed after it was picked: skipped, no plant run', async () => {
    const w = plantWorld(opened);
    await w.findingTask();
    const page = w.artifacts.save({ workspaceId: w.root.id, kind: 'text', mime: 'text/plain', bytes: 'competitor pricing page' });
    const memo = w.artifacts.save({ workspaceId: w.root.id, kind: 'text', mime: 'text/plain', bytes: 'a memo the rival task read' });
    const rival = ensureEntity(w.store, { rootWorkspaceId: w.root.id, workspaceId: w.root.id, kind: 'competitor', name: 'Bluth' }).entity;
    w.store.findings.insert({
      id: newId('fnd'), workspaceId: w.root.id, runId: 'rrun_1', taskId: taskRun(w, memo.id).id, subject: 'x', claim: 'x costs $9', criteria: {}, evidence: [page.id],
      status: 'verified', createdAt: new Date().toISOString(), lifecycle: 'current', entityId: rival.id,
    });
    const { plants, done } = startPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['wrong_subject'], trigger: 'api', actor: 'alice' });
    expect(plants[0]).toMatchObject({ mutator: 'wrong_subject', before: 'Acme', after: 'Bluth' });
    // Identical upload bytes reclassify what the only source of "Bluth" read: the name is exposed now.
    w.store.artifacts.update(memo.id, { uploadDerived: true });
    const [plant] = await done;
    expect(plant).toMatchObject({ status: 'skipped', verdict: 'skipped', reason: expect.stringMatching(/overlay .*no longer/) });
    expect(w.requests.filter((r) => r.kind === 'audit')).toHaveLength(0);
  });

  it('a wrong_citation id that is no longer in the review slice: not eligible; the same plant citing a slice id is', async () => {
    const w = plantWorld(opened);
    const task = await w.findingTask();
    const [c] = plantCandidates(w.deps, w.root.id, { seed: 's', n: 1, itemTypes: ['finding'], mutators: ['wrong_citation'] });
    expect(c).toBeDefined();
    const plant = {
      itemType: c!.overlay.itemType, itemId: c!.overlay.itemId, field: c!.overlay.field, taskId: task.id, fieldSha256: c!.fieldSha256,
      mutator: c!.mutator, before: c!.overlay.before, after: c!.overlay.after,
    };
    expect(plantStillEligible(w.deps, plant)).toBeUndefined();
    expect(plantStillEligible(w.deps, { ...plant, after: `art_${'Z'.repeat(26)}` })).toMatch(/overlay .*no longer/);
  });
});
