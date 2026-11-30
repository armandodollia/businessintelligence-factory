/**
 * Planted-defect audits (design 2026-11-26-review-signals-design.md §3.5, §10 "Cost"): the weekly run cap,
 * the cost cap from recorded usage, the 90% workspace budget rule (no run and no user request) and the
 * on-demand limit of 10. Every skip is recorded with its reason. And the settings' defaults.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../../src/core/config/load.js';
import { defaultConfig, type BifConfig } from '../../../src/core/config/schema.js';
import { budgetBlock, PlantError, isoWeek, runPlantBatch, runWeeklyPlants, startPlantBatch, weekStart } from '../../../src/core/learning/plants/run.js';
import { plantSettings } from '../../../src/core/learning/plants/settings.js';
import { listPlants, PLANT_RUN_SQL } from '../../../src/core/learning/plants/store.js';
import { openStore, type Store } from '../../../src/core/store/db.js';
import { newId } from '../../../src/core/store/repos.js';
import { addTask } from '../helpers/research.js';
import { plantWorld } from './fixture.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

/** A usage row of `costUsd` for a reviewer run (`runId`) on codex/gpt-6.1-sol. */
function usage(store: Store, workspaceId: string, runId: string, costUsd: number): void {
  store.db
    .prepare(`INSERT INTO agent_usage (id, workspace_id, run_id, role, provider, model, attempt, cost_usd, created_at) VALUES (?, ?, ?, 'reviewer', 'codex', 'gpt-6.1-sol', 1, ?, ?)`)
    .run(newId('use'), workspaceId, runId, costUsd, new Date().toISOString());
}

describe('plant settings', () => {
  it('default to on, 4 runs and $1 a week per tree, every item type and mutator; a config without the block parses as before', () => {
    expect(defaultConfig.plants).toBeUndefined();
    expect(plantSettings(defaultConfig)).toEqual({
      enabled: true, runsPerWeek: 4, maxCostUsdPerWeek: 1,
      itemTypes: ['finding', 'recommendation', 'flow', 'persona'],
      mutators: ['figure', 'unsupported', 'wrong_citation', 'wrong_subject', 'overgeneralize', 'drop_qualifier', 'wrong_quote'],
    });
    expect(loadConfig().plants).toBeUndefined();
    expect(plantSettings({ plants: { runsPerWeek: 2, mutators: ['figure'] } })).toMatchObject({ enabled: true, runsPerWeek: 2, mutators: ['figure'] });
  });

  it('week helpers: Monday 00:00 UTC and the ISO week', () => {
    expect(weekStart(new Date('2026-11-26T15:00:00Z')).toISOString()).toBe('2026-11-23T00:00:00.000Z');
    expect(weekStart(new Date('2026-11-23T00:00:00Z')).toISOString()).toBe('2026-11-23T00:00:00.000Z');
    expect(isoWeek(new Date('2026-11-26T15:00:00Z'))).toBe('2026-W48');
    expect(isoWeek(new Date('2027-01-01T00:00:00Z'))).toBe('2026-W53');
  });
});

describe('cost controls', () => {
  it('scheduled plants stop at the week\'s run cap; the rest are skipped with the reason', async () => {
    const w = plantWorld(opened, { config: (c) => void (c.plants = { runsPerWeek: 2 }) });
    await w.findingTask();
    const plants = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 3, itemTypes: ['finding'], trigger: 'retro', actor: 'scheduler', retroId: 'retro_1' });
    expect(plants.map((p) => p.status)).toEqual(['done', 'done', 'skipped']);
    expect(plants[2]).toMatchObject({ verdict: 'skipped', reason: expect.stringMatching(/plant runs are used up \(2 of 2/) });
    expect(w.requests.filter((r) => r.kind === 'audit')).toHaveLength(2);
  });

  it('the cost cap counts the recorded usage of the week\'s plant runs and the mean cost of recent reviewer runs', async () => {
    const w = plantWorld(opened);
    await w.findingTask();
    const [first] = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    expect(first!.status).toBe('done');
    const run = listPlants(w.store, { rootWorkspaceId: w.root.id })[0]!.reviews[0]!.runId!;
    usage(w.store, w.root.id, run, 0.6);
    const [second] = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['unsupported'], trigger: 'api', actor: 'alice' });
    expect(second).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/cost cap would be passed \(\$0\.6000 spent/) });
    expect(w.requests.filter((r) => r.kind === 'audit')).toHaveLength(1);
  });

  it('with no cost history for the reviewer model, one run is allowed while the week\'s cost is under the cap, none at the cap', async () => {
    const w = plantWorld(opened);
    await w.findingTask();
    const plantRun = (costUsd: number, model: string) =>
      w.store.db
        .prepare(`INSERT INTO agent_usage (id, workspace_id, run_id, role, provider, model, attempt, cost_usd, created_at) VALUES (?, ?, ?, 'reviewer', 'claude', ?, 1, ?, ?)`)
        .run(newId('use'), w.root.id, listPlants(w.store, { rootWorkspaceId: w.root.id })[0]!.reviews[0]!.runId!, model, costUsd, new Date().toISOString());
    const [first] = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    expect(first!.status).toBe('done');
    plantRun(0.9, 'some-other-model'); // the week's plant cost, recorded on a model the estimate does not read
    const [second] = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['unsupported'], trigger: 'api', actor: 'alice' });
    expect(second!.status).toBe('done');
    plantRun(0.1, 'some-other-model');
    const [third] = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['overgeneralize'], trigger: 'api', actor: 'alice' });
    expect(third).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/cost cap would be passed \(\$1\.0000 spent, about \$0\.0000 needed/) });
    expect(w.requests.filter((r) => r.kind === 'audit')).toHaveLength(2);
  });

  it('runs nothing once the tree has spent 90% of its workspace budget, and never asks the user', async () => {
    const w = plantWorld(opened, { config: (c) => void (c.budgets = { workspace: { maxCostUsd: 10 } }) });
    await w.findingTask();
    usage(w.store, w.root.id, 'arun_elsewhere', 9);
    const plants = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 2, itemTypes: ['finding'], trigger: 'api', actor: 'alice' });
    expect(plants.every((p) => p.status === 'skipped' && /workspace budget is 90% spent/.test(p.reason ?? ''))).toBe(true);
    expect(w.requests.filter((r) => r.kind === 'audit')).toHaveLength(0);
    expect(w.store.userRequests.list({ workspaceId: w.root.id })).toEqual([]);
  });

  it('on demand: at most 10 plants per request', async () => {
    const w = plantWorld(opened);
    expect(() => startPlantBatch(w.deps, { workspaceId: w.root.id, n: 11, trigger: 'api', actor: 'alice' })).toThrow(PlantError);
    expect(() => startPlantBatch(w.deps, { workspaceId: 'ws_nope', trigger: 'api', actor: 'alice' })).toThrow(/not found/);
    const other = await w.findingTask(w.other.id);
    expect(() => startPlantBatch(w.deps, { workspaceId: w.root.id, taskIds: [other.id], trigger: 'api', actor: 'alice' })).toThrow(/not a verified task of this business tree/);
  });

  it('the weekly plants: off when disabled, at most runsPerWeek per ISO week however often the retro runs', async () => {
    const off = plantWorld(opened, { config: (c) => void (c.plants = { enabled: false }) });
    await off.findingTask();
    expect(await runWeeklyPlants(off.deps, off.root.id, { now: new Date(), retroId: 'r1' })).toEqual({ planted: 0, caught: 0, missed: 0, skipped: 0, costUsd: 0 });
    expect(listPlants(off.store, { rootWorkspaceId: off.root.id })).toEqual([]);

    const w = plantWorld(opened, { config: (c) => void (c.plants = { runsPerWeek: 2 }) });
    await w.findingTask();
    const now = new Date();
    expect(await runWeeklyPlants(w.deps, w.root.id, { now, retroId: 'r1' })).toMatchObject({ planted: 2, missed: 2, skipped: 0 });
    expect(await runWeeklyPlants(w.deps, w.root.id, { now, retroId: 'r2' })).toMatchObject({ planted: 0 });
    const plants = listPlants(w.store, { rootWorkspaceId: w.root.id });
    expect(plants).toHaveLength(2);
    expect(plants.every((p) => p.trigger === 'retro' && p.retroId === 'r1' && p.actor === 'scheduler' && p.seed.startsWith(`${w.root.id}:${isoWeek(now)}`))).toBe(true);
  });
});

describe('overlapping batches (council round 5, correctness/F17)', () => {
  it('two batches started at once on one tree run one after the other: the second sees the first\'s cost', async () => {
    const w = plantWorld(opened);
    await w.findingTask();
    // Recent reviewer runs of the model cost $0.60 each, so each plant run is estimated at $0.60 (cap $1.00).
    usage(w.store, w.root.id, 'arun_history', 0.6);
    // A plant run records its own cost as it ends.
    w.state.plant = () => async (t) => {
      await t.call('submit_review', { score: 9, issues: [], summary: 's' });
      const run = w.store.db.prepare(`SELECT id FROM agent_runs WHERE audit_id LIKE 'plnt%' AND status = 'running' ORDER BY started_at DESC LIMIT 1`).get() as { id: string };
      usage(w.store, w.root.id, run.id, 0.6);
    };
    const a = startPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    const b = startPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['unsupported'], trigger: 'api', actor: 'alice' });
    const [[first], [second]] = await Promise.all([a.done, b.done]);
    expect(first!.status).toBe('done');
    expect(second).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/cost cap would be passed \(\$0\.6000 spent, about \$0\.6000 needed/) });
    expect(w.requests.filter((r) => r.kind === 'audit')).toHaveLength(1);
  });

  it('a batch of another tree does not wait', async () => {
    const w = plantWorld(opened);
    await w.findingTask();
    await w.findingTask(w.other.id);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    w.state.plant = (req) => async (t) => {
      if (req.workspaceId === w.root.id) await held;
      await t.call('submit_review', { score: 9, issues: [], summary: 's' });
    };
    const a = startPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    const b = startPlantBatch(w.deps, { workspaceId: w.other.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    const [other] = await b.done;
    expect(other!.status).toBe('done');
    release();
    expect((await a.done)[0]!.status).toBe('done');
  });
});

describe('the 90% budget rule (council round 5, test-value/F30)', () => {
  /** A tree (root, child), a pipeline run of the root, and a way to record spend and budget answers. */
  function budgets(config: BifConfig['budgets']) {
    const store = openStore(':memory:');
    opened.push(store);
    const now = new Date().toISOString();
    store.workspaces.insert({ id: 'ws_root', name: 'Acme', sector: 'saas', createdAt: now });
    store.workspaces.insert({ id: 'ws_child', name: 'Acme Pay', sector: 'saas', parentWorkspaceId: 'ws_root', createdAt: now });
    store.researchRuns.insert({ id: 'rrun_p', workspaceId: 'ws_root', phase: 'deep_dives', status: 'done', startedAt: now, pipelineId: 'pipe_1' });
    store.researchRuns.insert({ id: 'rrun_c', workspaceId: 'ws_child', phase: 'deep_dives', status: 'done', startedAt: now });
    const deps = { store, config: { ...structuredClone(defaultConfig), budgets: config } };
    const rootTask = addTask(store, { workspaceId: 'ws_root', runId: 'rrun_p' });
    const childTask = addTask(store, { workspaceId: 'ws_child', runId: 'rrun_c' });
    const spend = (workspaceId: string, tokens: number, costUsd: number, pipelineId?: string) =>
      store.db
        .prepare(`INSERT INTO agent_usage (id, workspace_id, run_id, role, provider, model, attempt, input_tokens, cost_usd, pipeline_id, created_at) VALUES (?, ?, 'arun_x', 'worker', 'claude', 'sonnet', 1, ?, ?, ?, ?)`)
        .run(newId('use'), workspaceId, tokens, costUsd, pipelineId ?? null, now);
    const answer = (workspaceId: string, kind: 'workspace' | 'pipeline', id: string, cap: { maxTokens?: number; maxCostUsd?: number }, status: 'pending' | 'denied') =>
      store.userRequests.insert({
        id: newId('req'), workspaceId, agentRunId: 'budget', kind: 'approval', site: `budget:${kind}:${id}`, status, createdAt: now,
        details: `budget reached [budget-cap tokens=${cap.maxTokens ?? '-'} cost=${cap.maxCostUsd ?? '-'}]`,
      });
    return { deps, rootTask, childTask, spend, answer };
  }

  it('counts the token share as well as the cost share', () => {
    const b = budgets({ workspace: { maxTokens: 1000 } });
    b.spend('ws_root', 899, 0);
    expect(budgetBlock(b.deps, b.rootTask)).toBeUndefined();
    b.spend('ws_root', 1, 0);
    expect(budgetBlock(b.deps, b.rootTask)).toMatch(/workspace budget is 90% spent/);
  });

  it('reads the task node\'s own workspace budget, not only the root\'s', () => {
    const b = budgets({ workspace: { maxCostUsd: 10 } });
    b.spend('ws_child', 0, 9);
    expect(budgetBlock(b.deps, b.childTask)).toMatch(/workspace budget is 90% spent/);
    expect(budgetBlock(b.deps, b.rootTask)).toBeUndefined();
  });

  it('reads the pipeline budget of the task\'s research run', () => {
    const b = budgets({ pipeline: { maxCostUsd: 1 } });
    b.spend('ws_root', 0, 0.95, 'pipe_1');
    expect(budgetBlock(b.deps, b.rootTask)).toMatch(/pipeline budget is 95% spent/);
    expect(budgetBlock(b.deps, b.childTask)).toBeUndefined();
  });

  it('stops while a budget request is pending or after one was denied, however little is spent', () => {
    const cap = { maxCostUsd: 10 };
    const pending = budgets({ workspace: cap });
    pending.answer('ws_root', 'workspace', 'ws_root', cap, 'pending');
    expect(budgetBlock(pending.deps, pending.rootTask)).toMatch(/workspace budget is 0% spent/);
    const denied = budgets({ workspace: cap });
    denied.answer('ws_root', 'workspace', 'ws_root', cap, 'denied');
    expect(budgetBlock(denied.deps, denied.rootTask)).toMatch(/workspace budget is 0% spent/);
    // A denial of another cap does not count.
    const old = budgets({ workspace: cap });
    old.answer('ws_root', 'workspace', 'ws_root', { maxCostUsd: 5 }, 'denied');
    expect(budgetBlock(old.deps, old.rootTask)).toBeUndefined();
  });
});

describe('round 7: a plant that waited for a worker slot checks the caps again before its run starts', () => {
  /** A plant world with one worker slot, held by another run until `free()`. */
  async function waiting(config: (c: BifConfig) => void) {
    const w = plantWorld(opened, { config: (c) => ((c.limits.maxParallelWorkers = 1), config(c)) });
    await w.findingTask();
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
    return { w, free, other };
  }

  it('the budget passed 90% while it waited: the plant ends skipped and its run never starts', async () => {
    const { w, free, other } = await waiting((c) => void (c.budgets = { workspace: { maxCostUsd: 10 } }));
    const runsBefore = w.store.agentRuns.list({}).length;
    const batch = startPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    await new Promise((r) => setTimeout(r, 30));
    usage(w.store, w.root.id, 'arun_meanwhile', 9);
    free();
    await other;
    const [plant] = await batch.done;
    expect(plant).toMatchObject({ status: 'skipped', verdict: 'skipped', reason: expect.stringMatching(/workspace budget is 90% spent/) });
    expect(w.store.db.prepare(`SELECT COUNT(*) AS n FROM agent_runs WHERE ${PLANT_RUN_SQL()}`).get()).toEqual({ n: 0 });
    expect(w.store.agentRuns.list({})).toHaveLength(runsBefore); // nothing of the plant
    expect(listPlants(w.store, { rootWorkspaceId: w.root.id })[0]!.reviews).toEqual([]);
    expect(w.store.userRequests.list({ workspaceId: w.root.id })).toEqual([]);
  });

  it('the week\'s plant cost cap was reached while it waited: skipped too', async () => {
    const { w, free, other } = await waiting((c) => void (c.plants = { maxCostUsdPerWeek: 1 }));
    const batch = startPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    await new Promise((r) => setTimeout(r, 30));
    // Another batch's plant run recorded its cost meanwhile (a plant run: tagged with an audit id).
    const run = w.store.agentRuns.insert({
      id: 'arun_plant_meanwhile', workspaceId: w.root.id, role: 'reviewer', model: { provider: 'codex', model: 'gpt-6.1-sol' }, token: 't', status: 'done', startedAt: new Date().toISOString(),
    });
    w.store.db.prepare('UPDATE agent_runs SET audit_id = ? WHERE id = ?').run('plnt_other', run.id);
    usage(w.store, w.root.id, run.id, 1);
    free();
    await other;
    const [plant] = await batch.done;
    expect(plant).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/cost cap/) });
    expect(w.store.db.prepare(`SELECT COUNT(*) AS n FROM agent_runs WHERE ${PLANT_RUN_SQL()}`).get()).toEqual({ n: 1 }); // the other batch's only
  });
});
