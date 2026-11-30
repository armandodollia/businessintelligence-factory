/**
 * Review signals integration: planted defects meet evidence-changed flags and step expectations.
 * - A plant writes no output row, so it never creates a flag: a sweep after a plant batch (wired or by
 *   hand) creates and closes nothing, and no flag names a plant or a plant run. A real change after it
 *   still flags its citer, so the sweep is not idle.
 * - A plant on a flow step's observation, on a flow whose steps carry expectations, changes only that
 *   observation in what the plant run reads (prompt and `expand`); the expectations read as stored, and
 *   the stored flow steps are never written.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { sweepEvidenceFlags } from '../../../src/core/evidenceFlags/sweep.js';
import { wireEvidenceFlags } from '../../../src/core/evidenceFlags/wire.js';
import { listFlags } from '../../../src/core/evidenceFlags/store.js';
import { saveFlow } from '../../../src/core/flows/flows.js';
import { flowFriction } from '../../../src/core/flows/friction.js';
import type { FakeScript } from '../../../src/core/harness/adapter.js';
import { runPlantBatch } from '../../../src/core/learning/plants/run.js';
import { listPlants } from '../../../src/core/learning/plants/store.js';
import { runTaskWithReview } from '../../../src/core/research/reviewLoop.js';
import type { Store } from '../../../src/core/store/db.js';
import { createWorkspace } from '../../../src/core/workspace/tree.js';
import { replaceFinding } from '../evidenceFlags/fixtures.js';
import { addTask, researchSetup, review } from '../helpers/research.js';
import { plantWorld } from './fixture.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

const rows = (store: Store, table: string) => JSON.stringify(store.db.prepare(`SELECT rowid AS _rowid, * FROM ${table} ORDER BY rowid`).all());

describe('plants and evidence-changed flags', () => {
  it('a plant batch creates no flag (wired sweep and a sweep by hand); a real change after it still flags the citer', async () => {
    const w = plantWorld(opened);
    const ftask = await w.findingTask();
    const f = w.findingOf(ftask);
    await w.synthesisTask(f.id);
    const rec = w.store.recommendations.list({ workspaceId: w.root.id })[0]!;
    expect(rec.findingIds).toContain(f.id);
    const unwire = wireEvidenceFlags(w.deps);
    try {
      expect(sweepEvidenceFlags(w.store, w.config, w.root.id)).toEqual({ created: [], closed: [] });
      const before = rows(w.store, 'evidence_flags');

      // Plants on the finding (its claim) and on the recommendation (its title, summary or cited ids).
      const plants = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 4, itemTypes: ['finding', 'recommendation'], trigger: 'api', actor: 'alice' });
      expect(plants.length).toBeGreaterThan(1);
      expect(new Set(plants.map((p) => p.itemType))).toEqual(new Set(['finding', 'recommendation']));

      expect(rows(w.store, 'evidence_flags')).toBe(before);
      expect(sweepEvidenceFlags(w.store, w.config, w.root.id)).toEqual({ created: [], closed: [] });
      expect(listFlags(w.store, { rootWorkspaceId: w.root.id })).toEqual([]);

      // A real change: the finding is replaced. Its citer is flagged, and the flag names no plant or plant run.
      replaceFinding(w.store, w.store.findings.get(f.id)!, 'Acme Pro costs $12 a month');
      const { created } = sweepEvidenceFlags(w.store, w.config, w.root.id);
      expect(created.map((x) => [x.itemId, x.cause])).toEqual([[rec.id, 'fact_replaced']]);
      const plantIds = listPlants(w.store, { rootWorkspaceId: w.root.id }).flatMap((p) => [p.id, ...p.reviews.flatMap((r) => [r.runId, r.decisionId])]);
      const flagged = JSON.stringify(listFlags(w.store, { rootWorkspaceId: w.root.id }));
      for (const id of plantIds) if (id) expect(flagged).not.toContain(id);
    } finally {
      unwire();
    }
  });
});

describe('plants on flows with step expectations', () => {
  it('only the planted observation changes in the prompt and in expand; the expectations read as stored and flow_steps is never written', async () => {
    const reads: { prompt?: string; expand?: string } = {};
    const s = researchSetup(opened, {
      pick: (r) => {
        if (r.kind === 'review') return review(9);
        if (r.kind === 'audit') {
          return async (t) => {
            reads.prompt = r.prompt;
            reads.expand = JSON.stringify(await t.call('expand', { id: flowId }));
            await t.call('submit_review', { score: 9, issues: [], summary: 's' });
          };
        }
        if (r.kind !== 'work') return undefined;
        return (async (t) => {
          const saved = saveFlow(s.store, { workspaceId: r.task!.workspaceId, taskId: r.task!.id, taskRound: 1 }, {
            subject: { kind: 'company', name: 'Acme' }, flowTypeKey: 'sign_up', variant: 'Email', primary: true, name: 'Acme sign-up', goal: 'Create an account', reachedGoal: true,
            steps: [
              {
                action: 'Open the sign-up page', observation: 'A form with 12 fields', asked: ['email', 'phone'],
                expected: 'A short form with 2 fields', expectation: 'not_met', mismatch: 'asked_more',
              },
              { action: 'Submit the form', observation: 'A check-your-inbox screen', expected: 'A message to check the inbox', expectation: 'met' },
            ],
          });
          if (!saved.saved) throw new Error('flow not saved');
          flowId = saved.flow.id;
          await t.call('submit_result', { summary: 'walked the sign-up' });
        }) satisfies FakeScript;
      },
    });
    let flowId = '';
    const ws = createWorkspace(s.store, { name: 'Acme', sector: 'saas' });
    const task = await runTaskWithReview(addTask(s.store, { workspaceId: ws.id, type: 'flow_walkthrough', phase: 'deep_dives', subject: 'Acme' }), s.deps);
    expect(task.status).toBe('verified');
    const stepsBefore = rows(s.store, 'flow_steps');
    const frictionBefore = flowFriction(s.store, flowId);
    expect(frictionBefore).toMatchObject({ recorded: 2, notMet: 1, steps: 2 });

    const [plant] = await runPlantBatch(s.deps, { workspaceId: ws.id, n: 1, itemTypes: ['flow'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    expect(plant).toMatchObject({ itemType: 'flow', itemId: flowId, field: 'step:1:observation', status: 'done' });
    const planted = 'A form with 12 fields'.replace(plant!.before, plant!.after);
    expect(planted).not.toBe('A form with 12 fields');

    // The prompt: the planted observation, the expectation lines as stored.
    expect(reads.prompt).toContain(`saw: ${planted}`);
    expect(reads.prompt).not.toContain('A form with 12 fields');
    expect(reads.prompt).toContain('A short form with 2 fields');
    expect(reads.prompt).toContain('A message to check the inbox');
    // expand: the same.
    const step1 = (JSON.parse(reads.expand!) as { items: Array<Record<string, unknown>> }).items.find((i) => i.type === 'step' && i.seq === 1)!;
    expect(JSON.stringify(step1.observation)).toContain(planted);
    expect(JSON.stringify(step1.expected)).toContain('A short form with 2 fields');
    expect(step1).toMatchObject({ expectation: 'not_met', mismatch: 'asked_more' });
    // Nothing stored moved.
    expect(rows(s.store, 'flow_steps')).toBe(stepsBefore);
    expect(flowFriction(s.store, flowId)).toEqual(frictionBefore);
  });
});
