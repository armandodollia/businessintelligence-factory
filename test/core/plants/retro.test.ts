/**
 * Planted-defect audits in the weekly retro (design 2026-11-26-review-signals-design.md §3.5, §3.6, §10
 * "Learning"): the retro runs the week's plants before the lessons engine, a failure never fails the retro,
 * and the digest has a line group with counts only (no plant id, no plant text).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as engine from '../../../src/core/learning/lessons/engine.js';
import { retroDigest, runRetro } from '../../../src/core/learning/lessons/retro.js';
import * as plantsRun from '../../../src/core/learning/plants/run.js';
import { listPlants } from '../../../src/core/learning/plants/store.js';
import type { Store } from '../../../src/core/store/db.js';
import { plantWorld } from './fixture.js';

const opened: Store[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const s of opened.splice(0)) s.close();
});

describe('plants in the retro', () => {
  it('runs the week\'s plants before the lessons engine; the digest has counts, never a plant id or plant text', async () => {
    const w = plantWorld(opened, { config: (c) => void (c.plants = { runsPerWeek: 2 }) });
    await w.findingTask();
    let plantsWhenEvaluated = -1;
    const spy = vi.spyOn(engine, 'evaluateLessons').mockImplementation(() => {
      plantsWhenEvaluated = listPlants(w.store, { rootWorkspaceId: w.root.id }).filter((p) => p.status !== 'running' && p.status !== 'queued').length;
      return [];
    });
    w.state.plant = () => async (t) => void (await t.call('submit_review', { score: 9, issues: [], summary: 's' }));
    const retro = await runRetro(w.deps, w.root.id, { triggeredBy: 'schedule' });
    expect(spy).toHaveBeenCalled();
    expect(plantsWhenEvaluated).toBe(2);
    const plants = listPlants(w.store, { rootWorkspaceId: w.root.id });
    expect(plants.every((p) => p.trigger === 'retro' && p.retroId === retro!.id)).toBe(true);
    expect(retro!.digest).toMatchObject({ plants: 2, plantsRun: 2, plantsMissed: 2 });

    const digest = retroDigest({ store: w.store, config: w.config }, w.root.id, { since: '2000-01-01T00:00:00.000Z', until: '2100-01-01T00:00:00.000Z' });
    const section = digest.briefing.section;
    expect(section).toContain('# Planted-defect audits');
    expect(section).toMatch(/: 0 caught, 0 noticed, 0 failed elsewhere, 2 missed|: 0 caught, 0 noticed, 0 failed elsewhere, 1 missed/);
    for (const p of plants) expect(section).not.toContain(p.id);
    expect(section).toContain('# Planted-defect misses');
    // No plant text: no planted span (one long enough not to occur in an id or a count by chance) and no `before`.
    for (const p of plants) {
      if (p.after.length >= 8) expect(section).not.toContain(p.after);
      if (p.before.length >= 8) expect(section).not.toContain(p.before);
    }
  });

  it('a failing plant batch never fails the retro', async () => {
    // The same retro with plants off: what the retro does without them.
    const off = plantWorld(opened, { config: (c) => void (c.plants = { enabled: false }) });
    await off.findingTask();
    const control = await runRetro(off.deps, off.root.id, { triggeredBy: 'schedule' });

    const w = plantWorld(opened);
    await w.findingTask();
    const plants = vi.spyOn(plantsRun, 'runWeeklyPlants').mockRejectedValue(new Error('the plant batch blew up'));
    const evaluated = vi.spyOn(engine, 'evaluateLessons');
    const retro = await runRetro(w.deps, w.root.id, { triggeredBy: 'schedule' });
    expect(plants).toHaveBeenCalledTimes(1);
    await expect(plants.mock.results[0]!.value).rejects.toThrow('the plant batch blew up');
    // The retro went on: the lessons engine ran and the retro ended as it does without plants.
    expect(evaluated).toHaveBeenCalledTimes(1);
    expect(retro).toMatchObject({ rootWorkspaceId: w.root.id, triggeredBy: 'schedule', status: control!.status });
    expect(retro!.failureReason).toBe(control!.failureReason);
    expect(retro!.digest).not.toHaveProperty('plantsRun');
  });
});
