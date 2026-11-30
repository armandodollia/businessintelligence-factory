/**
 * Plants interrupted by a restart (council round 5, correctness/F20): a plant row is `queued` until its own run
 * starts; at boot (`recoverPlants`) a plant still `queued` or `running` ends `failed` with verdict `invalid`, and
 * `plantedBefore` lets the same item, field and mutator be planted again.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { runPlantBatch, startPlantBatch } from '../../../src/core/learning/plants/run.js';
import { getPlant, plantedBefore, recoverPlants, updatePlant } from '../../../src/core/learning/plants/store.js';
import type { Store } from '../../../src/core/store/db.js';
import { plantWorld } from './fixture.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

describe('plants interrupted by a restart', () => {
  it('a plant is queued until its own run starts', async () => {
    const w = plantWorld(opened);
    await w.findingTask();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    w.state.plant = () => async (t) => {
      await held;
      await t.call('submit_review', { score: 9, issues: [], summary: 's' });
    };
    const batch = startPlantBatch(w.deps, { workspaceId: w.root.id, n: 2, itemTypes: ['finding'], mutators: ['figure', 'unsupported'], trigger: 'api', actor: 'alice' });
    expect(batch.plants.map((p) => p.status)).toEqual(['queued', 'queued']);
    for (let i = 0; i < 100 && getPlant(w.store, batch.plants[0]!.id)!.status !== 'running'; i++) await new Promise((r) => setTimeout(r, 2));
    // The first plant's run is under way; the second waits for it.
    expect(getPlant(w.store, batch.plants[0]!.id)!.status).toBe('running');
    expect(getPlant(w.store, batch.plants[1]!.id)!.status).toBe('queued');
    release();
    expect((await batch.done).map((p) => p.status)).toEqual(['done', 'done']);
  });

  it('a plant whose run waits for a worker slot stays queued until the run starts (council round 6, correctness/F20)', async () => {
    const w = plantWorld(opened, { config: (c) => void (c.limits.maxParallelWorkers = 1) });
    await w.findingTask();
    // Another worker run holds the only slot.
    let free!: () => void;
    const busy = new Promise<void>((r) => (free = r));
    let holding = false;
    const other = w.deps.supervisor.run({
      ctx: { workspaceId: w.root.id, role: 'worker', model: { provider: 'claude', model: 'sonnet' }, promptVersion: 'p' },
      prompt: 'p', systemPrompt: 's', needsBrowser: false,
      fake: async () => {
        holding = true;
        await busy;
      },
    });
    for (let i = 0; i < 100 && !holding; i++) await new Promise((r) => setTimeout(r, 2));
    expect(holding).toBe(true);
    const batch = startPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    await new Promise((r) => setTimeout(r, 50));
    // The plant's reviewer run is waiting for the slot: nothing of it has started.
    expect(getPlant(w.store, batch.plants[0]!.id)!.status).toBe('queued');
    free();
    await other;
    expect((await batch.done).map((p) => p.status)).toEqual(['done']);
  });

  it('at boot a plant left queued or running is invalid, and the same item, field and mutator may be planted again', async () => {
    const w = plantWorld(opened);
    await w.findingTask();
    const [a, b] = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 2, itemTypes: ['finding'], mutators: ['figure', 'unsupported'], trigger: 'api', actor: 'alice' });
    expect(plantedBefore(w.store, a!.itemId, a!.field, a!.mutator)).toBe(true);
    // What the last process left: one plant whose run was under way, one still waiting.
    updatePlant(w.store, a!.id, { status: 'running', verdict: undefined, endedAt: undefined });
    updatePlant(w.store, b!.id, { status: 'queued', verdict: undefined, endedAt: undefined });
    const done = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['overgeneralize'], trigger: 'api', actor: 'alice' });

    expect(recoverPlants(w.store).sort()).toEqual([a!.id, b!.id].sort());
    for (const p of [a!, b!]) {
      expect(getPlant(w.store, p.id)).toMatchObject({ status: 'failed', verdict: 'invalid', reason: expect.stringMatching(/interrupted/) });
      expect(plantedBefore(w.store, p.itemId, p.field, p.mutator)).toBe(false);
    }
    expect(getPlant(w.store, done[0]!.id)!.status).toBe('done');
    expect(recoverPlants(w.store)).toEqual([]);

    const again = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: [b!.mutator], trigger: 'api', actor: 'alice' });
    expect(again[0]).toMatchObject({ itemId: b!.itemId, field: b!.field, mutator: b!.mutator, status: 'done' });
  });
});
