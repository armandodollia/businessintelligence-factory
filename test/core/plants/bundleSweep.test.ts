/**
 * Plants reach the feedback bundle only as counts (design 2026-11-26-review-signals-design.md §3.8 rule 3, §8):
 * after a batch with a caught plant, a missed plant and a plant run that was refused a read (a policy denial
 * of its own), and the user's start of a batch (`recordPlantsStart`), the bundle at every level holds no plant
 * id, no plant batch id, no plant run id, no plant Decision or outcome id and no planted text, while the audits
 * section counts the plants. The local records keep what they hold.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { buildBundle, type BundleLevel } from '../../../src/core/feedbackBundle/bundle.js';
import { listFeedback } from '../../../src/core/feedback/events.js';
import { recordPlantsStart, runPlantBatch } from '../../../src/core/learning/plants/run.js';
import { plantReviews, plantRunIds } from '../../../src/core/learning/plants/store.js';
import type { Plant } from '../../../src/core/learning/plants/types.js';
import { listPolicyEvents } from '../../../src/core/policy/policyEvents.js';
import type { AgentRequest } from '../../../src/core/research/deps.js';
import { exportTrainingData } from '../../../src/core/scoring/export.js';
import type { Store } from '../../../src/core/store/db.js';
import { attachEventRecorders } from '../../../src/core/telemetry/recorders.js';
import { plantWorld } from './fixture.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

const findingIn = (req: AgentRequest) => /^- \[(fnd_[0-9A-Z]{26})\]/m.exec(req.prompt)![1]!;

describe('plants in the feedback bundle, every section', () => {
  it('carry no plant id, plant run id, plant Decision id or planted text at any level; the audits section counts them', async () => {
    const w = plantWorld(opened);
    const recorders = attachEventRecorders({ store: w.store, events: w.events, config: w.config });
    const ftask = await w.findingTask();
    const stask = await w.synthesisTask(w.findingOf(ftask).id);
    const rec = w.store.recommendations.list({ taskId: stask.id })[0]!;
    const ws = w.root.id;
    const exportBefore = exportTrainingData(ws, { store: w.store }, true);

    // 1. Caught: a failing review whose issue names the planted finding.
    w.state.plant = (req) => async (t) => {
      await t.call('submit_review', { score: 3, issues: [{ class: 'blocking', description: 'the price is wrong', where: [findingIn(req)] }], summary: 's' });
    };
    const caught = await runPlantBatch(w.deps, { workspaceId: ws, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    // 2. Missed: the planted recommendation passes.
    w.state.plant = () => async (t) => {
      await t.call('submit_review', { score: 9, issues: [], summary: 's' });
    };
    const missed = await runPlantBatch(w.deps, { workspaceId: ws, n: 1, itemTypes: ['recommendation'], trigger: 'api', actor: 'alice' });
    // 3. A plant run refused twice: a tool its role does not have, and a read outside its review slice.
    w.state.plant = () => async (t) => {
      await t.call('search', { query: 'Acme' }).catch(() => undefined);
      await t.call('expand', { id: rec.id }).catch(() => undefined);
      await t.call('submit_review', { score: 9, issues: [], summary: 's' });
    };
    const denied = await runPlantBatch(w.deps, { workspaceId: ws, n: 1, itemTypes: ['finding'], mutators: ['unsupported'], trigger: 'api', actor: 'alice' });
    const plants: Plant[] = [...caught, ...missed, ...denied];
    expect(plants.map((p) => [p.status, p.verdict])).toEqual([['done', 'caught'], ['done', 'missed'], ['done', 'missed']]);
    // The user's start of a batch, as the route records it.
    recordPlantsStart(w.store, ws, 'alice', denied.length, { n: 1 });
    await recorders.stop();

    const runs = plantRunIds(w.store);
    const reviews = plants.flatMap((p) => plantReviews(w.store, p.id));
    const decisions = reviews.flatMap((r) => (r.decisionId ? [r.decisionId] : []));
    const outcomes = reviews.flatMap((r) => (r.outcomeId ? [r.outcomeId] : []));
    expect(runs.size).toBe(3);
    expect(decisions).toHaveLength(3);
    expect(outcomes).toHaveLength(3);
    const ids = [...runs, ...decisions, ...outcomes, ...reviews.map((r) => r.id), ...plants.flatMap((p) => [p.id, p.batchId])];
    // The planted spans not already in the store's text, long enough not to occur in an id or a time by chance.
    const texts = plants.map((p) => p.after).filter((t) => t.length >= 8 && !exportBefore.includes(t));
    expect(texts.length).toBeGreaterThan(0);

    // The local records hold what they hold: the plant runs' denials, and the start with how many plants it started.
    const pev = listPolicyEvents(w.store, { workspaceId: ws });
    expect(pev.filter((e) => e.agentRunId && runs.has(e.agentRunId)).map((e) => e.site ?? e.action)).toEqual(expect.arrayContaining(['search', 'knowledge:out_of_slice']));
    const start = listFeedback(w.store, { workspaceId: ws }).find((e) => (e.afterJson as { action?: string } | undefined)?.action === 'plants_start');
    expect(start?.afterJson).toEqual({ action: 'plants_start', plants: 1, n: 1 });

    for (const level of ['standard', 'with_texts'] as BundleLevel[]) {
      const bundle = buildBundle({ store: w.store, config: w.config }, { level, appVersion: 'x', platform: { os: 'o', arch: 'a', node: 'n' } });
      const text = JSON.stringify(bundle);
      for (const id of ids) expect(text.includes(id), `${level}: ${id}`).toBe(false);
      expect(text, level).not.toMatch(/plnt_/);
      for (const t of texts) expect(text.includes(t), `${level}: ${t}`).toBe(false);
      // The audits section counts the plants.
      const counted = (bundle.sections.audits as Array<{ tables: { plants: Array<{ plants: number; caught: number; missed: number }> } }>).flatMap((b) => b.tables.plants);
      expect(counted.reduce((n, g) => n + g.plants, 0), level).toBe(3);
      expect(counted.reduce((n, g) => n + g.caught, 0), level).toBe(1);
      expect(counted.reduce((n, g) => n + g.missed, 0), level).toBe(2);
      // The start of the batch is carried with how many plants it started.
      const events = (bundle.sections.feedback as Array<{ tables: { events: Array<{ after?: Record<string, unknown> }> } }>).flatMap((b) => b.tables.events);
      expect(events.find((e) => e.after?.action === 'plants_start')?.after, level).toEqual({ action: 'plants_start', plants: 1, n: 1 });
    }
  });
});
