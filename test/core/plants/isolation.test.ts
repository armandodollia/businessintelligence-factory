/**
 * Plants never leak (design 2026-11-26-review-signals-design.md §3.8, §10 "Isolation"): after a batch, every
 * output table named in §3.8 rule 1 is identical; the training export has no plant run, Decision or text;
 * the feedback bundle has counts only; `/api/events` names no plant run; the Decision list, the review
 * queue and the decision queue are unchanged; knowledge search for the planted text finds nothing; the
 * knowledge metrics leave plant runs out.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/api/routes.js';
import { buildBundle } from '../../../src/core/feedbackBundle/bundle.js';
import { knowledgeMetrics } from '../../../src/core/knowledge/metrics.js';
import { knowledgeRead } from '../../../src/core/knowledge/tools.js';
import { runPlantBatch } from '../../../src/core/learning/plants/run.js';
import { listPlants, plantReviews, plantRunIds } from '../../../src/core/learning/plants/store.js';
import { listOutcomes } from '../../../src/core/learning/outcomes.js';
import { collectLessonSignals } from '../../../src/core/learning/lessons/signals.js';
import { lastReviewsByTask } from '../../../src/core/research/outputs.js';
import { exportTrainingData } from '../../../src/core/scoring/export.js';
import type { Store } from '../../../src/core/store/db.js';
import { OUTPUT_TABLES, outputSnapshot, plantWorld } from './fixture.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

/** A tree with a verified finding task, a synthesis task and a persona task; plants of every kind that applies. */
async function world() {
  const w = plantWorld(opened);
  const ftask = await w.findingTask();
  await w.synthesisTask(w.findingOf(ftask).id);
  await w.personaTask();
  w.config.user = { id: 'alice' };
  const app = createApp({ store: w.store, artifacts: w.artifacts, events: w.events, config: w.config, research: w.deps });
  const get = async (path: string) => (await app.request(path)).json() as Promise<unknown>;
  return { ...w, app, get, ftask };
}

describe('plants never leak', () => {
  it('writes no output table, exports nothing of a plant, and leaves the lists, queues, search and metrics as they were', async () => {
    const w = await world();
    const ws = w.root.id;
    const outputs = outputSnapshot(w.store);
    expect(Object.keys(outputs)).toEqual([...OUTPUT_TABLES]);
    const exportBefore = exportTrainingData(ws, { store: w.store });
    const decisions = await w.get(`/api/workspaces/${ws}/decisions`);
    const reviews = await w.get(`/api/workspaces/${ws}/decisions?kind=review`);
    const queue = await w.get(`/api/workspaces/${ws}/review-queue`);
    const lastReviews = [...lastReviewsByTask(w.store, [ws]).entries()];
    const metrics = () => JSON.stringify(knowledgeMetrics(w.store, { workspaceId: ws, scope: 'tree', now: new Date('2026-11-26T00:00:00Z') }));
    const metricsBefore = metrics();
    const bundleOf = () => JSON.stringify(buildBundle({ store: w.store, config: w.config }, { level: 'with_texts', appVersion: 'x', platform: { os: 'o', arch: 'a', node: 'n' } }));
    const bundleBefore = bundleOf();

    // Live events, as `/api/events` serves them, while the batch runs.
    const stop = new AbortController();
    const stream = await w.app.request('/api/events', { signal: stop.signal });
    const reader = stream.body!.getReader();
    const chunks: string[] = [];
    const reading = (async () => {
      const dec = new TextDecoder();
      for (;;) {
        const r = await reader.read().catch(() => ({ done: true, value: undefined }));
        if (r.done) return;
        chunks.push(dec.decode(r.value));
      }
    })();

    const plants = [
      ...(await runPlantBatch(w.deps, { workspaceId: ws, n: 10, trigger: 'api', actor: 'alice', seed: 'isolation' })),
      // A `figure` plant on the finding whatever the batch picked (none when the batch made it), so the search check runs.
      ...(await runPlantBatch(w.deps, { workspaceId: ws, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice', seed: 'isolation' })),
    ];
    expect(plants.length).toBeGreaterThanOrEqual(6);
    expect(new Set(plants.map((p) => p.itemType))).toEqual(new Set(['finding', 'recommendation', 'persona']));
    expect(plants.every((p) => p.status === 'done')).toBe(true);
    // A normal event after the batch still arrives.
    w.events.emit({ type: 'task_status', workspaceId: ws, taskId: w.ftask.id, status: 'verified' });
    await new Promise((r) => setTimeout(r, 20));
    stop.abort();
    await reader.cancel().catch(() => undefined);
    await reading;

    const runs = plantRunIds(w.store);
    expect(runs.size).toBe(plants.length);
    // The planted spans that are not already in the store's text (a swapped-in id or a renamed subject is), and
    // long enough not to occur in an id or a time by chance.
    const texts = plants.map((p) => p.after).filter((t) => t.length >= 8 && !exportBefore.includes(t));
    expect(texts.length).toBeGreaterThan(0);

    // 1. No output table changed.
    expect(outputSnapshot(w.store)).toEqual(outputs);

    // 2. The export: no plant run, Decision or text.
    const exported = exportTrainingData(ws, { store: w.store }) + exportTrainingData(ws, { store: w.store }, true);
    for (const id of [...runs, ...plants.map((p) => p.id)]) expect(exported).not.toContain(id);
    for (const t of texts) expect(exported).not.toContain(t);
    expect(exportTrainingData(ws, { store: w.store })).toBe(exportBefore);

    // 3. The feedback bundle: counts only.
    const bundle = bundleOf();
    for (const t of texts) expect(bundle.includes(t), t).toBe(bundleBefore.includes(t));
    expect(bundle).toContain('"plants"');

    // 4. Live events: the bus carried the plant runs' events, `/api/events` sent none of them.
    expect(w.seen.some((e) => 'agentRunId' in e && runs.has(e.agentRunId as string))).toBe(true);
    const sent = chunks.join('');
    expect(sent).toContain('"task_status"');
    for (const id of runs) expect(sent).not.toContain(id);
    for (const t of texts) expect(sent).not.toContain(t);

    // Lists and queues are as they were; the plant runs are not the tasks' reviews.
    expect(await w.get(`/api/workspaces/${ws}/decisions`)).toEqual(decisions);
    expect(await w.get(`/api/workspaces/${ws}/decisions?kind=review`)).toEqual(reviews);
    expect(await w.get(`/api/workspaces/${ws}/review-queue`)).toEqual(queue);
    expect([...lastReviewsByTask(w.store, [ws]).entries()]).toEqual(lastReviews);

    // 5. Knowledge: searching for the planted text finds nothing new; metrics leave plant runs out.
    const finding = plants.find((p) => p.itemType === 'finding' && p.mutator === 'figure');
    expect(finding).toBeDefined();
    const search = knowledgeRead({ store: w.store, config: w.config }, { workspaceId: ws, role: 'synthesizer' }, 'search', { query: finding!.after.replace(/[$%]/g, '') });
    expect(search.ok).toBe(true);
    expect(JSON.stringify(search.ok && search.data)).not.toContain(CLAIM_PLANTED(finding!.after));
    expect(metrics()).toBe(metricsBefore);
    expect(listPlants(w.store, { rootWorkspaceId: ws })).toHaveLength(plants.length);
  });
});

/** The planted claim of the finding task (the `figure` plant changes `$10` to `$15`). */
const CLAIM_PLANTED = (after: string) => `costs ${after} a month`;

describe('plants in the feedback bundle', () => {
  it('appear only as the audits section\'s counts: no plant run, attempt or failure reason in the runs, tasks or failures', async () => {
    const w = plantWorld(opened);
    const ftask = await w.findingTask();
    const runsBefore = w.store.agentRuns.list({ taskId: ftask.id }).length;
    // The plant runs fail, with a reason of their own.
    w.state.plant = () => async () => {
      throw new Error('PLANT-RUN-FAILURE reviewer crashed');
    };
    const plants = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 2, itemTypes: ['finding'], mutators: ['figure', 'unsupported'], trigger: 'api', actor: 'alice' });
    const runs = plantRunIds(w.store);
    expect(runs.size).toBeGreaterThan(0);
    expect([...runs].some((id) => /PLANT-RUN-FAILURE/.test(w.store.agentRuns.get(id)?.failureReason ?? ''))).toBe(true);
    const bundle = buildBundle({ store: w.store, config: w.config }, { level: 'with_texts', appVersion: 'x', platform: { os: 'o', arch: 'a', node: 'n' } });
    const text = JSON.stringify(bundle);
    for (const id of [...runs, ...plants.map((p) => p.id)]) expect(text).not.toContain(id);
    expect(text).not.toContain('PLANT-RUN-FAILURE');
    const tasks = (bundle.sections.tasks as Array<{ tables: { tasks: Array<{ id: string; runs: number }> } }>).flatMap((b) => b.tables.tasks);
    expect(tasks.find((t) => t.id === ftask.id)?.runs).toBe(runsBefore);
    expect(text).toContain('"plants"');
  });

  it('carries no outcome or lesson signal of a plant: no plant run, Decision or plant id anywhere', async () => {
    const w = plantWorld(opened);
    await w.findingTask();
    // The plant runs pass the planted output (score 9): each records an outcome on its own Decision and is a miss.
    const plants = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 2, itemTypes: ['finding'], mutators: ['figure', 'unsupported'], trigger: 'api', actor: 'alice' });
    expect(plants.every((p) => p.status === 'done' && p.verdict === 'missed')).toBe(true);
    const reviews = plants.flatMap((p) => plantReviews(w.store, p.id));
    const decisions = reviews.flatMap((r) => (r.decisionId ? [r.decisionId] : []));
    expect(decisions.length).toBe(plants.length);
    expect(reviews.every((r) => r.outcomeId !== undefined)).toBe(true);
    expect(listOutcomes(w.store, { workspaceIds: [w.root.id], includeExperiments: true }).some((o) => o.source === 'planted_defect')).toBe(true);
    expect(collectLessonSignals(w.store, w.root.id, {}, w.config).some((s) => s.source === 'plant')).toBe(true);
    const bundle = buildBundle({ store: w.store, config: w.config }, { level: 'with_texts', appVersion: 'x', platform: { os: 'o', arch: 'a', node: 'n' } });
    const text = JSON.stringify(bundle);
    for (const id of [...plantRunIds(w.store), ...decisions, ...reviews.map((r) => r.outcomeId!), ...plants.map((p) => p.id)]) expect(text).not.toContain(id);
    // The audits section still counts them.
    expect(text).toContain('"plants"');
  });
});
