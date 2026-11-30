/**
 * Planted-defect audits of a council stage (design 2026-11-26-review-signals-design.md §3.3, §3.4, §10
 * "Verdicts"): each blocking member reviews the plant alone, with its council section, and gets a verdict;
 * the council's verdict comes from the members' reviews merged as round 1. A member that cannot be started
 * is `invalid` (never replaced) and makes the council's verdict `invalid`. Non-blocking members do not run.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { BifConfig } from '../../../src/core/config/schema.js';
import { councilSection } from '../../../src/core/council/lenses.js';
import { councilFor } from '../../../src/core/council/settings.js';
import type { FakeScript } from '../../../src/core/harness/adapter.js';
import type { Semaphore } from '../../../src/core/harness/semaphore.js';
import { judgeCouncil, runPlantBatch } from '../../../src/core/learning/plants/run.js';
import { catchRates, listPlants, PLANT_RUN_SQL } from '../../../src/core/learning/plants/store.js';
import type { AgentRequest } from '../../../src/core/research/deps.js';
import type { Store } from '../../../src/core/store/db.js';
import { newId } from '../../../src/core/store/repos.js';
import { plantWorld } from './fixture.js';
import { revise } from '../helpers/research.js';
import { councilRoundSections } from '../../../src/core/council/round.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

/** Three blocking members on their own models and one non-blocking member; `news_scan` (the finding task's type) is the stage. */
const withCouncil = (c: BifConfig) => {
  c.council = {
    members: [
      { name: 'a', provider: 'claude', model: 'opus', lens: 'evidence' },
      { name: 'b', provider: 'codex', model: 'gpt-6.1-sol', lens: 'reasoning', effort: 'high' },
      { name: 'c', provider: 'claude', model: 'sonnet', lens: 'brief' },
      { name: 'd', provider: 'claude', model: 'haiku', lens: 'rewrite', blocking: false },
    ],
    stages: { news_scan: {} },
  };
};

/** The model a run was started with (the fake picker gets the whole request). */
const modelOf = (req: AgentRequest) => (req as AgentRequest & { model: { model: string } }).model.model;
const findingIn = (req: AgentRequest) => /^- \[(fnd_[0-9A-Z]{26})\]/m.exec(req.prompt)![1]!;
const score = (n: number, where = false) => (req: AgentRequest): FakeScript => async (t) => {
  await t.call('submit_review', { score: n, issues: where ? [{ class: 'blocking', description: 'the price does not match the page', where: [findingIn(req)] }] : [], summary: 's' });
};

async function councilWorld(byModel: Record<string, (req: AgentRequest) => FakeScript>) {
  const w = plantWorld(opened, { config: withCouncil });
  w.state.review = () => score(10)({ prompt: '' } as AgentRequest);
  const task = await w.findingTask();
  expect(task.status).toBe('verified');
  w.state.plant = (req) => byModel[modelOf(req)]!(req);
  return { w, task };
}

describe('a council plant', () => {
  it('runs each blocking member alone with its council section; the merged council caught it', async () => {
    const { w } = await councilWorld({ opus: score(3, true), 'gpt-6.1-sol': score(9), sonnet: score(10) });
    const [plant] = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    expect(plant).toMatchObject({ reviewedBy: 'council', status: 'done', verdict: 'caught' });
    const audits = w.requests.filter((r) => r.kind === 'audit');
    expect(audits.map(modelOf)).toEqual(['opus', 'gpt-6.1-sol', 'sonnet']); // not the non-blocking member
    const stage = councilFor(w.config, 'news_scan')!;
    expect(audits[0]!.systemPrompt.endsWith(councilSection(stage.members[0]!, stage))).toBe(true);
    expect(audits[1]!.effort).toBe('high');
    const reviews = listPlants(w.store, { rootWorkspaceId: w.root.id })[0]!.reviews;
    expect(reviews.map((r) => [r.member, r.lens, r.verdict])).toEqual([['a', 'evidence', 'caught'], ['b', 'reasoning', 'missed'], ['c', 'brief', 'missed']]);
    expect(catchRates(w.store, { rootWorkspaceId: w.root.id }, 'lens').map((r) => [r.key, r.caught, r.missed, r.n])).toEqual(
      expect.arrayContaining([['council', 1, 0, 1], ['evidence', 1, 0, 1], ['reasoning', 0, 1, 1]]),
    );
  });

  it("stores each member's review under the prompt version of the prompt it ran (with its council section)", async () => {
    const { w } = await councilWorld({ opus: score(3, true), 'gpt-6.1-sol': score(9), sonnet: score(10) });
    await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    const reviews = listPlants(w.store, { rootWorkspaceId: w.root.id })[0]!.reviews;
    expect(reviews).toHaveLength(3);
    for (const r of reviews) expect(r.promptVersion, r.member).toBe(w.store.agentRuns.get(r.runId!)!.promptVersion);
    // Each member's section makes its prompt, and so its version, its own.
    expect(new Set(reviews.map((r) => r.promptVersion)).size).toBe(3);
  });

  it('a member that cannot be started is invalid, never replaced, and the council verdict is invalid', async () => {
    const { w } = await councilWorld({ opus: score(3, true), 'gpt-6.1-sol': score(9) });
    w.config.council!.members[2]!.model = 'not-configured';
    const [plant] = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    expect(plant).toMatchObject({ status: 'done', verdict: 'invalid' });
    expect(plant!.reason).toMatch(/council member 'c' is unavailable/);
    expect(w.requests.filter((r) => r.kind === 'audit').map(modelOf)).toEqual(['opus', 'gpt-6.1-sol']);
    const reviews = listPlants(w.store, { rootWorkspaceId: w.root.id })[0]!.reviews;
    expect(reviews.map((r) => r.verdict)).toEqual(['caught', 'missed', 'invalid']);
  });

  it('re-checks the budget before each member: a member that overshoots the workspace budget stops the plant, and no user request is raised', async () => {
    const { w } = await councilWorld({ 'gpt-6.1-sol': score(9), sonnet: score(10) });
    w.config.budgets = { workspace: { maxCostUsd: 10 } };
    // The first member's run spends past the whole workspace budget.
    w.state.plant = (req) =>
      modelOf(req) === 'opus'
        ? async (t) => {
            w.store.db
              .prepare(`INSERT INTO agent_usage (id, workspace_id, run_id, role, provider, model, attempt, cost_usd, created_at) VALUES (?, ?, 'arun_overshoot', 'reviewer', 'claude', 'opus', 1, 12, ?)`)
              .run(newId('use'), w.root.id, new Date().toISOString());
            await score(9)(req)(t);
          }
        : score(9)(req);
    const done = runPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    const settled = await Promise.race([done, new Promise<'waiting'>((r) => setTimeout(() => r('waiting'), 1500))]);
    expect(w.store.userRequests.list({ workspaceId: w.root.id })).toEqual([]);
    expect(settled).not.toBe('waiting');
    const [plant] = settled as Awaited<typeof done>;
    expect(plant).toMatchObject({ status: 'skipped', verdict: 'skipped', reason: expect.stringMatching(/council member 'b' was not started: the workspace budget/) });
    expect(w.requests.filter((r) => r.kind === 'audit').map(modelOf)).toEqual(['opus']);
  });

  it("re-checks the week's plant cost before each member: a member that spends the cap stops the plant", async () => {
    const { w } = await councilWorld({ 'gpt-6.1-sol': score(9), sonnet: score(10) });
    w.config.plants = { maxCostUsdPerWeek: 1 };
    // The first member's run (a plant run) spends past the week's plant cost cap.
    w.state.plant = (req) =>
      modelOf(req) === 'opus'
        ? async (t) => {
            const run = w.store.db.prepare(`SELECT id FROM agent_runs WHERE ${PLANT_RUN_SQL()} ORDER BY rowid DESC LIMIT 1`).get() as { id: string };
            w.store.db
              .prepare(`INSERT INTO agent_usage (id, workspace_id, run_id, role, provider, model, attempt, cost_usd, created_at) VALUES (?, ?, ?, 'reviewer', 'claude', 'opus', 1, 1.5, ?)`)
              .run(newId('use'), w.root.id, run.id, new Date().toISOString());
            await score(9)(req)(t);
          }
        : score(9)(req);
    const [plant] = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    expect(plant).toMatchObject({ status: 'skipped', verdict: 'skipped', reason: expect.stringMatching(/council member 'b' was not started: the week's plant cost cap would be passed \(\$1\.5000 spent, about \$0\.0000 needed, cap \$1\.00\)/) });
    expect(w.requests.filter((r) => r.kind === 'audit').map(modelOf)).toEqual(['opus']);
  });

  it("re-checks the next member's estimate before it starts: $0.90 spent and a $0.20 run would pass the $1 cap, so the plant stops", async () => {
    const { w } = await councilWorld({ 'gpt-6.1-sol': score(9), sonnet: score(10) });
    w.config.plants = { maxCostUsdPerWeek: 1 };
    // Each member's model has a history of $0.20 reviewer runs: the whole plant ($0.60) fits before it starts.
    const usage = w.store.db.prepare(`INSERT INTO agent_usage (id, workspace_id, run_id, role, provider, model, attempt, cost_usd, created_at) VALUES (?, ?, ?, 'reviewer', ?, ?, 1, ?, ?)`);
    for (const [provider, model] of [['claude', 'opus'], ['codex', 'gpt-6.1-sol'], ['claude', 'sonnet']] as const) {
      for (let i = 0; i < 5; i++) usage.run(newId('use'), w.root.id, newId('arun'), provider, model, 0.2, '2026-01-01T00:00:00.000Z');
    }
    // The first member's plant run costs $0.90: under the cap, but the next member's $0.20 would pass it.
    w.state.plant = (req) =>
      modelOf(req) === 'opus'
        ? async (t) => {
            const run = w.store.db.prepare(`SELECT id FROM agent_runs WHERE ${PLANT_RUN_SQL()} ORDER BY rowid DESC LIMIT 1`).get() as { id: string };
            usage.run(newId('use'), w.root.id, run.id, 'claude', 'opus', 0.9, new Date().toISOString());
            await score(9)(req)(t);
          }
        : score(9)(req);
    const [plant] = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    expect(plant).toMatchObject({
      status: 'skipped', verdict: 'skipped',
      reason: expect.stringMatching(/council member 'b' was not started: the week's plant cost cap would be passed \(\$0\.9000 spent, about \$0\.2000 needed, cap \$1\.00\)/),
    });
    expect(w.requests.filter((r) => r.kind === 'audit').map(modelOf)).toEqual(['opus']);
  });

  it('a council plant starts only when every blocking member fits the week\'s run cap', async () => {
    const { w } = await councilWorld({ opus: score(9), 'gpt-6.1-sol': score(9), sonnet: score(9) });
    w.config.plants = { runsPerWeek: 2 };
    const [plant] = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'retro', actor: 'scheduler' });
    expect(plant).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/plant runs are used up \(0 of 2; this plant needs 3\)/) });
    expect(w.requests.filter((r) => r.kind === 'audit')).toHaveLength(0);
    w.config.plants = { runsPerWeek: 3 };
    const [next] = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'retro', actor: 'scheduler' });
    expect(next).toMatchObject({ status: 'done' });
    expect(w.requests.filter((r) => r.kind === 'audit')).toHaveLength(3);
  });

  it('judgeCouncil: a vague failing member does not make the council catch it', () => {
    const stage = councilFor({ council: { members: [{ name: 'a', provider: 'claude', model: 'opus', lens: 'evidence' }, { name: 'b', provider: 'claude', model: 'sonnet', lens: 'brief' }], stages: { news_scan: {} } } }, 'news_scan')!;
    const [a, b] = stage.members;
    const plant = { itemId: 'fnd_1', field: 'claim', before: '$10', after: '$15' };
    // An issue with no output and no evidence is a question by the council's rules: nothing is upheld.
    expect(judgeCouncil(stage, [{ member: a!, score: 2, issues: [{ id: 'I1', class: 'blocking', description: 'not good' }] }, { member: b!, score: 9, issues: [] }], plant).verdict).toBe('missed');
    expect(judgeCouncil(stage, [{ member: a!, score: 2, issues: [{ id: 'I1', class: 'blocking', description: 'wrong figure', where: ['fnd_1'] }] }, { member: b!, score: 9, issues: [] }], plant).verdict).toBe('caught');
    expect(judgeCouncil(stage, [{ member: a!, score: 9, issues: [] }, { member: b!, issues: [] }], plant).verdict).toBe('invalid');
  });
});

describe('round 7: a council plant review carries the round sections production had (R2)', () => {
  it('a task the council passed in round 2: each member\'s plant prompt has the round note and the earlier issues of round 2', async () => {
    const w = plantWorld(opened, { config: withCouncil });
    const fake = w.deps.fake!;
    w.deps.fake = (req) => (req.kind === 'revise' ? revise('fix')(req) : fake(req));
    // Round 1: every member fails the work with a blocking issue on its finding; round 2 passes.
    w.state.review = (req) => (req.round === 1 ? score(3, true)(req) : score(10)(req));
    const task = await w.findingTask();
    expect(task).toMatchObject({ status: 'verified', round: 2 });
    const production = w.requests.filter((r) => r.kind === 'review' && r.round === 2);
    expect(production).toHaveLength(4); // every member, the non-blocking one too
    const sections = councilRoundSections(w.store, task, 2);
    expect(sections).toMatch(/## Review round 2/);
    expect(sections).toMatch(/## Issues of earlier rounds/);
    for (const r of production) expect(r.prompt).toContain(sections);

    w.state.plant = () => async (t) => void (await t.call('submit_review', { score: 10, issues: [], summary: 's' }));
    const [plant] = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    expect(plant).toMatchObject({ reviewedBy: 'council', round: 2 });
    const audits = w.requests.filter((r) => r.kind === 'audit');
    expect(audits).toHaveLength(3);
    for (const a of audits) expect(a.prompt).toContain(sections);
  });
});

describe('round 8, test-value/F41: a council member that waited for a worker slot checks the caps again before its run starts', () => {
  it('the budget passed 90% while member b waited: the plant ends skipped and b never starts', async () => {
    const w = plantWorld(opened, { config: (c) => ((c.limits.maxParallelWorkers = 1), (c.budgets = { workspace: { maxCostUsd: 10 } }), withCouncil(c)) });
    w.state.review = () => score(10)({ prompt: '' } as AgentRequest);
    await w.findingTask();
    let free!: () => void;
    const busy = new Promise<void>((r) => (free = r));
    let holding = false;
    let other: Promise<unknown> | undefined;
    const started: string[] = [];
    // Round 9, test-value: an explicit signal that member b is queued for the worker slot (no timers). A run asks for
    // its slot after its script was picked, and the queue grows synchronously when it waits.
    const workers = (w.deps.supervisor as unknown as { workers: Semaphore }).workers;
    let queued!: () => void;
    const bQueued = new Promise<void>((r) => (queued = r));
    const acquire = workers.acquire.bind(workers);
    workers.acquire = (signal) => {
      const slot = acquire(signal);
      if (workers.waiting > 0 && started.includes('gpt-6.1-sol')) queued();
      return slot;
    };
    w.state.plant = (req) => {
      started.push(modelOf(req));
      if (modelOf(req) !== 'opus') return score(10)(req);
      // While member a runs, another run asks for the only worker slot: member b waits behind it.
      return async (t) => {
        other = w.deps.supervisor.run({
          ctx: { workspaceId: w.root.id, role: 'worker', model: { provider: 'claude', model: 'sonnet' }, promptVersion: 'p' },
          prompt: 'p', systemPrompt: 's', needsBrowser: false,
          fake: async () => {
            holding = true;
            await busy;
          },
        });
        await score(10)(req)(t);
      };
    };
    const batch = runPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    await bQueued;
    expect(holding).toBe(true);
    w.store.db
      .prepare(`INSERT INTO agent_usage (id, workspace_id, run_id, role, provider, model, attempt, cost_usd, created_at) VALUES (?, ?, 'arun_meanwhile', 'worker', 'claude', 'sonnet', 1, 9, ?)`)
      .run(newId('use'), w.root.id, new Date().toISOString());
    free();
    await other;
    const [plant] = await batch;
    expect(plant).toMatchObject({ status: 'skipped', verdict: 'skipped', reason: expect.stringMatching(/council member 'b' was not started: the workspace budget is 90% spent/) });
    expect(started).toEqual(['opus', 'gpt-6.1-sol']); // b's script was picked; its run was refused at its slot
    expect(w.store.db.prepare(`SELECT COUNT(*) AS n FROM agent_runs WHERE ${PLANT_RUN_SQL()}`).get()).toEqual({ n: 1 });
  });
});

describe('round 10, correctness/F23 and test-value/F49: a council member that waited for a worker slot checks its output is still a candidate', () => {
  it('a cited artifact became upload-derived while member b waited: the plant ends skipped and b never starts', async () => {
    const w = plantWorld(opened, { config: (c) => ((c.limits.maxParallelWorkers = 1), withCouncil(c)) });
    w.state.review = () => score(10)({ prompt: '' } as AgentRequest);
    const task = await w.findingTask();
    let free!: () => void;
    const busy = new Promise<void>((r) => (free = r));
    let other: Promise<unknown> | undefined;
    const started: string[] = [];
    const workers = (w.deps.supervisor as unknown as { workers: Semaphore }).workers;
    let queued!: () => void;
    const bQueued = new Promise<void>((r) => (queued = r));
    const acquire = workers.acquire.bind(workers);
    workers.acquire = (signal) => {
      const slot = acquire(signal);
      if (workers.waiting > 0 && started.includes('gpt-6.1-sol')) queued();
      return slot;
    };
    w.state.plant = (req) => {
      started.push(modelOf(req));
      if (modelOf(req) !== 'opus') return score(10)(req);
      // While member a runs, another run asks for the only worker slot: member b waits behind it.
      return async (t) => {
        other = w.deps.supervisor.run({
          ctx: { workspaceId: w.root.id, role: 'worker', model: { provider: 'claude', model: 'sonnet' }, promptVersion: 'p' },
          prompt: 'p', systemPrompt: 's', needsBrowser: false,
          fake: async () => void (await busy),
        });
        await score(10)(req)(t);
      };
    };
    const batch = runPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    await bQueued;
    // Identical upload bytes reclassify the artifact the planted finding cites (b passed its check before the slot).
    w.store.artifacts.update(w.findingOf(task).evidence[0]!, { uploadDerived: true });
    free();
    await other;
    const [plant] = await batch;
    expect(plant).toMatchObject({
      status: 'skipped', verdict: 'skipped', reason: expect.stringMatching(/council member 'b' was not started: the planted output is no longer a plant candidate: .*upload-derived/),
    });
    expect(started).toEqual(['opus', 'gpt-6.1-sol']);
    expect(w.store.db.prepare(`SELECT COUNT(*) AS n FROM agent_runs WHERE ${PLANT_RUN_SQL()}`).get()).toEqual({ n: 1 });
  });
});
