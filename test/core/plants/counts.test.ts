/**
 * How unfinished plants are counted (council round 6, test-value/F31): a queued plant is under way, never failed,
 * in the plant counts and the feedback bundle's audits section (one rule, `plantState`); the weekly retro may plant
 * again in place of a plant that failed; a restart ends a plant's unfinished reviews.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { buildBundle } from '../../../src/core/feedbackBundle/bundle.js';
import { runPlantBatch, runWeeklyPlants } from '../../../src/core/learning/plants/run.js';
import { getPlant, insertPlant, insertPlantReview, plantCounts, plantReviews, plantState, recoverPlants, updatePlant } from '../../../src/core/learning/plants/store.js';
import type { Plant } from '../../../src/core/learning/plants/types.js';
import type { Store } from '../../../src/core/store/db.js';
import { newId } from '../../../src/core/store/repos.js';
import { plantWorld } from './fixture.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

const CLAIMS = ['Acme Pro costs $10 a month for small teams.', 'Acme opened 14 offices across Europe during 2025.', 'Acme support answers tickets within 36 hours on weekdays.'];

/** A world with three planted findings, the plants done; `statuses` then sets each plant's state as a test needs it. */
async function planted(statuses: Array<Partial<Plant>>) {
  const w = plantWorld(opened);
  for (const c of CLAIMS) await w.findingTask(w.root.id, c);
  const plants = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: statuses.length, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
  expect(plants).toHaveLength(statuses.length);
  plants.forEach((p, i) => updatePlant(w.store, p.id, statuses[i]!));
  return { w, plants: plants.map((p) => getPlant(w.store, p.id)!) };
}

describe('a queued plant is under way, never failed', () => {
  it('plantState and plantCounts: queued and running are running; a verdict is itself; no verdict is failed', async () => {
    const { plants } = await planted([
      { status: 'queued', verdict: undefined, endedAt: undefined },
      { status: 'running', verdict: undefined, endedAt: undefined },
      { status: 'done', verdict: 'caught' },
    ]);
    expect(plants.map(plantState)).toEqual(['running', 'running', 'caught']);
    expect(plantState({ ...plants[2]!, status: 'failed', verdict: undefined })).toBe('failed');
    expect(plantCounts(plants)).toMatchObject({ running: 2, caught: 1, missed: 0, failed: 0 });
    // Council round 13, ui/F19: a plant that ended without a verdict is counted as failed.
    expect(plantCounts([...plants, { ...plants[2]!, status: 'failed', verdict: undefined }])).toMatchObject({ caught: 1, failed: 1 });
  });

  it('the bundle\'s audits section counts a queued plant as running, not failed', async () => {
    const { w } = await planted([
      { status: 'queued', verdict: undefined, endedAt: undefined },
      { status: 'done', verdict: 'missed' },
    ]);
    const bundle = buildBundle({ store: w.store, config: w.config }, { level: 'standard', appVersion: '0.1.0', platform: { os: 'darwin', arch: 'arm64', node: '25.0.0' } });
    const rows = (bundle.sections.audits as Array<{ tables: { plants: Array<Record<string, number>> } }>).flatMap((b) => b.tables.plants);
    const sum = (k: string) => rows.reduce((n, r) => n + (r[k] ?? 0), 0);
    expect(sum('plants')).toBe(2);
    expect(sum('running')).toBe(1);
    expect(sum('failed')).toBe(0);
    expect(sum('missed')).toBe(1);
  });
});

describe('the weekly retro and a restart', () => {
  it('the week plants again in place of a retro plant that failed before its run, and not of one that ended', async () => {
    const w = plantWorld(opened, { config: (c) => void (c.plants = { runsPerWeek: 2 }) });
    const tasks = [];
    for (const c of CLAIMS) tasks.push(await w.findingTask(w.root.id, c));
    const now = new Date();
    // A retro plant of this week that the app stopped under before its run: failed, no run.
    const finding = w.store.findings.list({ taskId: tasks[0]!.id })[0]!;
    insertPlant(w.store, {
      id: newId('plnt'), batchId: newId('pbat'), rootWorkspaceId: w.root.id, workspaceId: w.root.id, taskId: tasks[0]!.id, taskType: tasks[0]!.type,
      round: tasks[0]!.round, itemType: 'finding', itemId: finding.id, field: 'claim', mutator: 'figure', before: '10', after: '12', seed: 's',
      reviewedBy: 'single', status: 'failed', verdict: 'invalid', reason: 'interrupted', trigger: 'retro', actor: 'retro', createdAt: now.toISOString(),
    });
    // It does not count against the week: two plants run.
    expect(await runWeeklyPlants(w.deps, w.root.id, { now, retroId: 'r1' })).toMatchObject({ planted: 2 });
    // Two ended this week: none more.
    expect(await runWeeklyPlants(w.deps, w.root.id, { now, retroId: 'r2' })).toMatchObject({ planted: 0 });
  });

  it('recoverPlants ends a stranded plant\'s unfinished reviews invalid and leaves its finished ones as they were', async () => {
    const { w, plants } = await planted([{ status: 'running', verdict: undefined, endedAt: undefined }]);
    const p = plants[0]!;
    const [finished] = plantReviews(w.store, p.id);
    expect(finished!.endedAt).toBeDefined();
    const open = insertPlantReview(w.store, {
      id: newId('prev'), plantId: p.id, model: { provider: 'claude', model: 'sonnet' }, promptVersion: 'pv', passThreshold: 8, issues: [], createdAt: new Date().toISOString(),
    });
    expect(recoverPlants(w.store)).toEqual([p.id]);
    const after = new Map(plantReviews(w.store, p.id).map((r) => [r.id, r]));
    expect(after.get(open.id)).toMatchObject({ verdict: 'invalid', endedAt: expect.any(String) });
    expect(after.get(finished!.id)).toEqual(finished);
    expect(getPlant(w.store, p.id)).toMatchObject({ status: 'failed', verdict: 'invalid' });
  });
});
