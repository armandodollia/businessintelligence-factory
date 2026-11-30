/**
 * A re-synthesis that does not verify leaves the old item untouched (design §4.4; council round 6,
 * correctness/F22). Persona and competitor saves update their row in place (and a persona rewrites its
 * agent.md), so the row as it was before the task first touched it is kept (`keepBeforeResave`) and put
 * back when the task ends without verifying it (`restoreResaves`, called by `applyTaskStatus` and
 * `retireExperimentOutputs`). Recommendations, hypotheses and flows save new rows (or candidate versions)
 * in a new task, so they never overwrite the item; a test per type pins that.
 * Everything runs through the real save handlers and the real review loop, in temporary folders.
 */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { agentMdOf } from '../../../src/core/market/panel.js';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveOnTaskEnd } from '../../../src/core/evidenceFlags/resynth.js';
import { flagRepo, updateFlag } from '../../../src/core/evidenceFlags/store.js';
import { resynthesizeFlag } from '../../../src/core/evidenceFlags/actions.js';
import { wireEvidenceFlags } from '../../../src/core/evidenceFlags/wire.js';
import { drainTasks, resumeInterrupted, stopResearch } from '../../../src/core/research/orchestrator.js';
import { sweepEvidenceFlags } from '../../../src/core/evidenceFlags/sweep.js';
import { marketToolHandlers, versionedAgentMdPath } from '../../../src/core/market/personas.js';
import { runTaskWithReview } from '../../../src/core/research/reviewLoop.js';
import { applyTaskStatus, requeueTask, retireExperimentOutputs } from '../../../src/core/research/outputs.js';
import { PERSONA_FIELDS } from '../../../src/core/scoring/criteria.js';
import { scoringToolHandlers } from '../../../src/core/scoring/priority.js';
import type { Store } from '../../../src/core/store/db.js';
import type { Task } from '../../../src/core/types.js';
import { addTask, researchSetup, review } from '../helpers/research.js';
import { whatChanged } from './fixtures.js';
import { saveHypothesisHandler } from '../../../src/core/interview/hypotheses.js';
import { saveCompetitorHandler } from '../../../src/core/market/competitors.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

function setup() {
  // The persona files go to the test's own temporary folder (the setup's data directory).
  const t = researchSetup(opened, {
    extraHandlers: (base) => ({ ...marketToolHandlers({ dataDir: base.config.dataDir }), ...scoringToolHandlers(), save_hypothesis: saveHypothesisHandler, save_competitor: saveCompetitorHandler }),
  });
  t.store.workspaces.insert({ id: 'ws_a', name: 'Acme', sector: 'saas', createdAt: 'now' });
  return t;
}

const profile = (evidence: string[], goals: string) =>
  Object.fromEntries(PERSONA_FIELDS.map((f) => [f, { value: f === 'goals' ? goals : `${f} value`, confidence: 0.6, evidence }]));

type Setup = ReturnType<typeof setup>;

/** A task whose worker calls `save` then submits; reviewed `score` every round (8 passes). */
async function taskSaving(t: Setup, extra: Partial<Task>, save: (call: (name: string, input: unknown) => Promise<unknown>) => Promise<void>, score: number): Promise<Task> {
  t.state.pick = (r) => {
    if (r.kind === 'work' || r.kind === 'revise') {
      return async (tools) => {
        if (r.kind === 'revise') for (const m of r.prompt.matchAll(/^- \[(\w+)\]/gm)) await tools.call('respond_to_review', { issue_id: m[1], action: 'fix', reason: 'r' });
        await save((n, i) => tools.call(n as never, i as never));
        await tools.call('submit_result', { summary: 'done' });
      };
    }
    return review(score, score >= 8 ? [] : [{ class: 'substantive', description: 'thin evidence' }]);
  };
  const task = addTask(t.store, { workspaceId: 'ws_a', ...extra });
  return runTaskWithReview(task, t.deps);
}

/** A task whose worker saves and never submits: it fails. */
async function failingTask(t: Setup, extra: Partial<Task>, save: (call: (name: string, input: unknown) => Promise<unknown>) => Promise<void>): Promise<Task> {
  t.state.pick = (r) => (r.kind === 'work' ? async (tools) => save((n, i) => tools.call(n as never, i as never)) : undefined);
  const task = addTask(t.store, { workspaceId: 'ws_a', ...extra });
  return runTaskWithReview(task, t.deps);
}

const PERSONA_TASK = { type: 'persona_profile', phase: 'market_research' } as const;
const COMPETITOR_TASK = { type: 'discover_competitors', phase: 'competitor_discovery' } as const;

/** A verified persona citing a screenshot, flagged after the screenshot was captured again; the flag is queued on `next`. */
async function flaggedPersona(t: Setup) {
  const shot = t.artifacts.save({ workspaceId: 'ws_a', kind: 'screenshot', mime: 'image/png', bytes: 'shot one' });
  const again = t.artifacts.save({ workspaceId: 'ws_a', kind: 'screenshot', mime: 'image/png', bytes: 'shot two' });
  const first = await taskSaving(t, PERSONA_TASK, async (call) => void (await call('save_persona', { segment: 'SMB owner', audience: 'external', profile: profile([shot.id], 'GOALS_V1') })), 9);
  expect(first.status).toBe('verified');
  const persona = t.store.personas.list({ workspaceId: 'ws_a' })[0]!;
  whatChanged(t.store, 'ws_a', [{ prev: shot.id, next: again.id }]);
  const [flag] = sweepEvidenceFlags(t.store, t.config, 'ws_a').created;
  expect(flag).toMatchObject({ itemType: 'persona', itemId: persona.id, status: 'open' });
  return { persona, flag: flag!, shot, again };
}

const fileOf = (path: string) => (existsSync(path) ? readFileSync(path) : undefined);

/** Ends the flag's task as the `task_status` listener and the sweep do. */
function settle(t: Setup, taskId: string) {
  resolveOnTaskEnd(t.store, taskId);
  sweepEvidenceFlags(t.store, t.config, 'ws_a');
}

describe('a persona re-synthesis that does not verify leaves the persona and its agent.md as they were', () => {
  for (const outcome of ['failed', 'unverified'] as const) {
    it(`${outcome}: the row and agent.md are byte-identical, the flag is open again (not item_gone)`, async () => {
      const t = setup();
      const { persona, flag, again } = await flaggedPersona(t);
      const rowBefore = t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id);
      const mdBefore = fileOf(persona.agentMdPath);
      expect(mdBefore?.toString()).toContain('GOALS_V1');
      const save = async (call: (n: string, i: unknown) => Promise<unknown>) =>
        void (await call('save_persona', { segment: 'SMB owner', audience: 'external', profile: profile([again.id], 'GOALS_V2') }));
      const done = outcome === 'failed' ? await failingTask(t, PERSONA_TASK, save) : await taskSaving(t, PERSONA_TASK, save, 3);
      expect(done.status).toBe(outcome);
      updateFlag(t.store, flag.id, { status: 'queued', taskId: done.id });
      settle(t, done.id);

      expect(t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id)).toEqual(rowBefore);
      expect(fileOf(persona.agentMdPath)).toEqual(mdBefore);
      expect(fileOf(versionedAgentMdPath(persona.agentMdPath, persona.version))).toEqual(mdBefore);
      expect(fileOf(versionedAgentMdPath(persona.agentMdPath, persona.version + 1))).toBeUndefined();
      expect(flagRepo(t.store).get(flag.id)).toMatchObject({ status: 'open', taskId: done.id });
      expect(flagRepo(t.store).get(flag.id)!.resolution).toBeUndefined();
    });
  }

  it('verified: the persona takes the new values and the flag resolves revised', async () => {
    const t = setup();
    const { persona, flag, again } = await flaggedPersona(t);
    const done = await taskSaving(t, PERSONA_TASK, async (call) => void (await call('save_persona', { segment: 'SMB owner', audience: 'external', profile: profile([again.id], 'GOALS_V2') })), 9);
    updateFlag(t.store, flag.id, { status: 'queued', taskId: done.id });
    settle(t, done.id);
    const now = t.store.personas.get(persona.id)!;
    expect(now).toMatchObject({ status: 'verified', taskId: done.id, version: persona.version + 1 });
    expect(now.profile.goals!.value).toBe('GOALS_V2');
    expect(readFileSync(persona.agentMdPath, 'utf8')).toContain('GOALS_V2');
    // One field changed: a near-repeat of the profile.
    expect(flagRepo(t.store).get(flag.id)).toMatchObject({ status: 'resolved', resolution: 'kept' });
  });

  it('a persona saved in round 1 and dropped by the verified round 2 is put back too (it ended superseded)', async () => {
    const t = setup();
    const { persona, again } = await flaggedPersona(t);
    const rowBefore = t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id);
    const mdBefore = fileOf(persona.agentMdPath);
    let reviews = 0;
    t.state.pick = (r) => {
      if (r.kind === 'work') {
        return async (tools) => {
          await tools.call('save_persona', { segment: 'SMB owner', audience: 'external', profile: profile([again.id], 'GOALS_V2') });
          await tools.call('submit_result', { summary: 'persona' });
        };
      }
      if (r.kind === 'revise') {
        return async (tools) => {
          for (const m of r.prompt.matchAll(/^- \[(\w+)\]/gm)) await tools.call('respond_to_review', { issue_id: m[1], action: 'fix', reason: 'r' });
          await tools.call('submit_result', { summary: 'nothing supports it' });
        };
      }
      reviews++;
      return review(reviews === 1 ? 3 : 9, reviews === 1 ? [{ class: 'substantive', description: 'thin' }] : []);
    };
    const done = await runTaskWithReview(addTask(t.store, { workspaceId: 'ws_a', ...PERSONA_TASK }), t.deps);
    expect(done.status).toBe('verified');
    expect(t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id)).toEqual(rowBefore);
    expect(fileOf(persona.agentMdPath)).toEqual(mdBefore);
  });

  it('an experiment arm that re-saves a persona puts it back (its outputs are retired)', async () => {
    const t = setup();
    const { persona, again } = await flaggedPersona(t);
    const rowBefore = t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id);
    const mdBefore = fileOf(persona.agentMdPath);
    const arm = addTask(t.store, { workspaceId: 'ws_a', ...PERSONA_TASK, status: 'running' });
    const ctx = { agentRunId: 'run_arm', workspaceId: 'ws_a', role: 'worker' as const, model: arm.model, promptVersion: 'pv', taskId: arm.id };
    expect((await t.handle(ctx, 'save_persona', { segment: 'SMB owner', audience: 'external', profile: profile([again.id], 'GOALS_V2') })).ok).toBe(true);
    t.store.transaction(() => retireExperimentOutputs(t.store, t.store.tasks.update(arm.id, { status: 'verified' })));
    expect(t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id)).toEqual(rowBefore);
    expect(fileOf(persona.agentMdPath)).toEqual(mdBefore);
  });
});

describe('a competitor re-synthesis that does not verify leaves the competitor as it was', () => {
  async function flaggedCompetitor(t: Setup) {
    const shot = t.artifacts.save({ workspaceId: 'ws_a', kind: 'screenshot', mime: 'image/png', bytes: 'c one' });
    const again = t.artifacts.save({ workspaceId: 'ws_a', kind: 'screenshot', mime: 'image/png', bytes: 'c two' });
    const comparison = { pricing: 3, onboarding: 3, ux: 3, features: 3 };
    const first = await taskSaving(t, COMPETITOR_TASK, async (call) => void (await call('save_competitor', { name: 'Globex', threat: 3, directness: 3, comparison, evidence: [shot.id] })), 9);
    expect(first.status).toBe('verified');
    const competitor = t.store.competitors.list({ workspaceId: 'ws_a' })[0]!;
    whatChanged(t.store, 'ws_a', [{ prev: shot.id, next: again.id }]);
    const [flag] = sweepEvidenceFlags(t.store, t.config, 'ws_a').created;
    expect(flag).toMatchObject({ itemType: 'competitor', itemId: competitor.id });
    return { competitor, flag: flag!, again };
  }
  const resave = (evidence: string) => async (call: (n: string, i: unknown) => Promise<unknown>) =>
    void (await call('save_competitor', { name: 'Globex', threat: 5, directness: 1, comparison: { pricing: 1, onboarding: 1, ux: 1, features: 1 }, evidence: [evidence] }));

  for (const outcome of ['failed', 'unverified'] as const) {
    it(`${outcome}: the row is identical and the flag is open again`, async () => {
      const t = setup();
      const { competitor, flag, again } = await flaggedCompetitor(t);
      const rowBefore = t.store.db.prepare('SELECT * FROM competitors WHERE id = ?').get(competitor.id);
      const done = outcome === 'failed' ? await failingTask(t, COMPETITOR_TASK, resave(again.id)) : await taskSaving(t, COMPETITOR_TASK, resave(again.id), 3);
      expect(done.status).toBe(outcome);
      updateFlag(t.store, flag.id, { status: 'queued', taskId: done.id });
      settle(t, done.id);
      expect(t.store.db.prepare('SELECT * FROM competitors WHERE id = ?').get(competitor.id)).toEqual(rowBefore);
      expect(flagRepo(t.store).get(flag.id)).toMatchObject({ status: 'open' });
      expect(flagRepo(t.store).get(flag.id)!.resolution).toBeUndefined();
    });
  }

  it('verified: the competitor takes the new values and the flag resolves revised', async () => {
    const t = setup();
    const { competitor, flag, again } = await flaggedCompetitor(t);
    const done = await taskSaving(t, COMPETITOR_TASK, resave(again.id), 9);
    updateFlag(t.store, flag.id, { status: 'queued', taskId: done.id });
    settle(t, done.id);
    expect(t.store.competitors.get(competitor.id)).toMatchObject({ status: 'verified', taskId: done.id, threat: 5, directness: 1 });
    expect(flagRepo(t.store).get(flag.id)).toMatchObject({ status: 'resolved', resolution: 'revised' });
  });

  it('round 8: a verified task that dropped its competitor revision in round 2 leaves the flag open (resolved from the final row)', async () => {
    const t = setup();
    const { competitor, flag, again } = await flaggedCompetitor(t);
    const rowBefore = t.store.db.prepare('SELECT * FROM competitors WHERE id = ?').get(competitor.id);
    let reviews = 0;
    t.state.pick = (r) => {
      if (r.kind === 'work') {
        return async (tools) => {
          await resave(again.id)((n, i) => tools.call(n as never, i as never));
          await tools.call('submit_result', { summary: 'revised' });
        };
      }
      if (r.kind === 'revise') {
        return async (tools) => {
          for (const m of r.prompt.matchAll(/^- \[(\w+)\]/gm)) await tools.call('respond_to_review', { issue_id: m[1], action: 'fix', reason: 'r' });
          await tools.call('submit_result', { summary: 'nothing supports the change' });
        };
      }
      reviews++;
      return review(reviews === 1 ? 3 : 9, reviews === 1 ? [{ class: 'substantive', description: 'thin' }] : []);
    };
    const done = await runTaskWithReview(addTask(t.store, { workspaceId: 'ws_a', ...COMPETITOR_TASK }), t.deps);
    expect(done.status).toBe('verified');
    expect(t.store.db.prepare('SELECT * FROM competitors WHERE id = ?').get(competitor.id)).toEqual(rowBefore);
    updateFlag(t.store, flag.id, { status: 'queued', taskId: done.id });
    settle(t, done.id);
    expect(flagRepo(t.store).get(flag.id)).toMatchObject({ status: 'open', taskId: done.id });
    expect(flagRepo(t.store).get(flag.id)!.resolution).toBeUndefined();
  });

  const onlyChanged = {
    directness: { name: 'Globex', threat: 3, directness: 1, comparison: { pricing: 3, onboarding: 3, ux: 3, features: 3 } },
    comparison: { name: 'Globex', threat: 3, directness: 3, comparison: { pricing: 1, onboarding: 3, ux: 3, features: 3 } },
  } as const;
  for (const [what, values] of Object.entries(onlyChanged)) {
    it(`round 9, test-value/F45: a verified save that changes only ${what} resolves revised`, async () => {
      const t = setup();
      const { competitor, flag, again } = await flaggedCompetitor(t);
      expect(competitor).toMatchObject({ threat: 3, directness: 3 });
      const done = await taskSaving(t, COMPETITOR_TASK, async (call) => void (await call('save_competitor', { ...values, evidence: [again.id] })), 9);
      updateFlag(t.store, flag.id, { status: 'queued', taskId: done.id });
      settle(t, done.id);
      expect(t.store.competitors.get(competitor.id)).toMatchObject({ status: 'verified', taskId: done.id, ...values });
      expect(flagRepo(t.store).get(flag.id)).toMatchObject({ status: 'resolved', resolution: 'revised' });
    });
  }

  it('round 8: a verified task that changed the competitor and changed it back keeps it (kept, not revised)', async () => {
    const t = setup();
    const { competitor, flag, again } = await flaggedCompetitor(t);
    const original = { name: 'Globex', threat: competitor.threat, directness: competitor.directness, comparison: competitor.comparison, evidence: [again.id] };
    const done = await taskSaving(t, COMPETITOR_TASK, async (call) => {
      await resave(again.id)(call);
      await call('save_competitor', original);
    }, 9);
    updateFlag(t.store, flag.id, { status: 'queued', taskId: done.id });
    settle(t, done.id);
    expect(t.store.competitors.get(competitor.id)).toMatchObject({ status: 'verified', taskId: done.id, threat: competitor.threat });
    expect(flagRepo(t.store).get(flag.id)).toMatchObject({ status: 'resolved', resolution: 'kept' });
  });
});

describe('the other item types a flag re-synthesizes never overwrite the item', () => {
  it('a recommendation saved again with the same title by a failed task is a new row; the old one is as it was', async () => {
    const t = setup();
    t.store.findings.insert({ id: 'fnd_a', workspaceId: 'ws_a', runId: 'rrun_0', taskId: 'tsk_old', subject: 'Acme', claim: 'c', criteria: {}, evidence: [], status: 'verified', createdAt: 'now' });
    const save = async (call: (n: string, i: unknown) => Promise<unknown>) =>
      void (await call('save_recommendation', { title: 'Annual plans', summary: 'V1', criteria: { upside: 4 }, finding_ids: ['fnd_a'] }));
    await taskSaving(t, { type: 'synthesize_recommendations', phase: 'synthesis' }, save, 9);
    const rec = t.store.recommendations.list({ workspaceId: 'ws_a' })[0]!;
    const before = t.store.db.prepare('SELECT * FROM recommendations WHERE id = ?').get(rec.id);
    await failingTask(t, { type: 'synthesize_recommendations', phase: 'synthesis' }, async (call) =>
      void (await call('save_recommendation', { title: 'Annual plans', summary: 'V2', criteria: { upside: 1 }, finding_ids: ['fnd_a'] })),
    );
    expect(t.store.db.prepare('SELECT * FROM recommendations WHERE id = ?').get(rec.id)).toEqual(before);
    expect(t.store.recommendations.list({ workspaceId: 'ws_a' })).toHaveLength(2);
  });

  it('a hypothesis saved again in the same words by a failed task is a new row; the old one is as it was', async () => {
    const t = setup();
    t.store.symptoms.insert({ id: 'sym_a', workspaceId: 'ws_a', kind: 'symptom', title: 'Churn', detail: '', criteria: {}, evidence: [] });
    const art = t.artifacts.save({ workspaceId: 'ws_a', kind: 'text', mime: 'text/plain', bytes: 'x' });
    const save = (confidence: number) => async (call: (n: string, i: unknown) => Promise<unknown>) =>
      void (await call('save_hypothesis', { symptom_id: 'sym_a', hypothesis: 'Price rises drive churn', confidence, evidence: [art.id] }));
    await taskSaving(t, { type: 'symptom_hypotheses', phase: 'synthesis' }, save(60), 9);
    const h = t.store.symptomHypotheses.list({ workspaceId: 'ws_a' })[0]!;
    const before = t.store.db.prepare('SELECT * FROM symptom_hypotheses WHERE id = ?').get(h.id);
    await failingTask(t, { type: 'symptom_hypotheses', phase: 'synthesis' }, save(10));
    expect(t.store.db.prepare('SELECT * FROM symptom_hypotheses WHERE id = ?').get(h.id)).toEqual(before);
    expect(t.store.symptomHypotheses.list({ workspaceId: 'ws_a' })).toHaveLength(2);
  });

});

describe('round 7, correctness/F22: a re-save always goes back to the last verified state', () => {
  const resave = (goals: string, evidence: string) => async (call: (n: string, i: unknown) => Promise<unknown>) =>
    void (await call('save_persona', { segment: 'SMB owner', audience: 'external', profile: profile([evidence], goals) }));

  /** Saves the persona as the worker of `task` (a run of its own), outside the review loop. */
  async function saveAs(t: Setup, task: Task, goals: string, evidence: string) {
    const ctx = { agentRunId: `run_${task.id}`, workspaceId: 'ws_a', role: 'worker' as const, model: task.model, promptVersion: 'pv', taskId: task.id };
    expect((await t.handle(ctx, 'save_persona', { segment: 'SMB owner', audience: 'external', profile: profile([evidence], goals) })).ok).toBe(true);
  }

  it('stopping a seeded re-synthesis puts the persona back before its flag opens; a retry that fails ends at the verified persona', async () => {
    const t = setup();
    const releases = [wireEvidenceFlags(t.deps)];
    t.deps.phaseRunners = { persona_panel: async () => undefined, scoring: async () => undefined, flow_ranking: async () => undefined };
    try {
      const { persona, flag, again } = await flaggedPersona(t);
      const rowBefore = t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id);
      const mdBefore = fileOf(persona.agentMdPath);
      let saved = false;
      t.state.pick = (r) =>
        r.kind === 'work' ? async (tools) => (await resave('GOALS_STOPPED', again.id)((n, i) => tools.call(n as never, i as never)), (saved = true), new Promise<void>(() => {})) : undefined;
      const first = resynthesizeFlag(t.deps, flag.id, { actor: 'alice' });
      for (let i = 0; i < 500 && !saved; i++) await new Promise((r) => setTimeout(r, 5));
      expect(saved).toBe(true);
      expect(t.store.personas.get(persona.id)!.profile.goals!.value).toBe('GOALS_STOPPED');
      await stopResearch(t.deps, 'ws_a');
      await first.done.catch(() => undefined);
      expect(t.store.tasks.get(first.taskId)!.status).toBe('queued');
      expect(flagRepo(t.store).get(flag.id)).toMatchObject({ status: 'open' });
      expect(t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id)).toEqual(rowBefore);
      expect(fileOf(persona.agentMdPath)).toEqual(mdBefore);
      expect(fileOf(versionedAgentMdPath(persona.agentMdPath, persona.version + 1))).toBeUndefined();

      // The retry fails: the persona is the verified one, never the stopped task's save.
      t.state.pick = (r) => (r.kind === 'work' ? async (tools) => resave('GOALS_RETRY', again.id)((n, i) => tools.call(n as never, i as never)) : undefined);
      const retry = resynthesizeFlag(t.deps, flag.id, { actor: 'alice' });
      await retry.done.catch(() => undefined);
      expect(t.store.tasks.get(retry.taskId)!.status).toBe('failed');
      expect(t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id)).toEqual(rowBefore);
      expect(fileOf(persona.agentMdPath)).toEqual(mdBefore);
    } finally {
      for (const r of releases) r();
    }
  });

  it('a restart that requeues a task puts back what it re-saved (its round runs again)', async () => {
    const t = setup();
    const { persona, again } = await flaggedPersona(t);
    const rowBefore = t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id);
    const mdBefore = fileOf(persona.agentMdPath);
    const now = new Date().toISOString();
    t.store.researchRuns.insert({ id: 'rrun_live', workspaceId: 'ws_a', phase: 'market_research', status: 'running', startedAt: now });
    const task = addTask(t.store, { workspaceId: 'ws_a', ...PERSONA_TASK, runId: 'rrun_live', status: 'running' });
    await saveAs(t, task, 'GOALS_INTERRUPTED', again.id);
    t.state.pick = () => async () => new Promise<void>(() => {}); // the continued run never ends in this test
    const report = resumeInterrupted(t.deps);
    expect(report.requeuedTasks).toContain(task.id);
    expect(t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id)).toEqual(rowBefore);
    expect(fileOf(persona.agentMdPath)).toEqual(mdBefore);
    await stopResearch(t.deps, 'ws_a');
  });

  it('round 8, test-value/F43: drainTasks puts back what a task it requeues re-saved before the task runs again', async () => {
    const t = setup();
    const { persona, again } = await flaggedPersona(t);
    const rowBefore = t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id);
    const now = new Date().toISOString();
    const rr = t.store.researchRuns.insert({ id: 'rrun_drain', workspaceId: 'ws_a', phase: 'market_research', status: 'running', startedAt: now });
    const task = addTask(t.store, { workspaceId: 'ws_a', ...PERSONA_TASK, runId: 'rrun_drain', status: 'reviewing' });
    await saveAs(t, task, 'GOALS_INTERRUPTED', again.id);
    let seen: unknown;
    t.state.pick = (r) => (r.kind === 'work' ? async () => void (seen = t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id)) : undefined);
    await drainTasks(t.deps, rr);
    expect(seen).toEqual(rowBefore);
  });

  for (const order of [['a', 'b'], ['b', 'a']] as const) {
    it(`two tasks re-save one verified persona and both fail (${order.join(' then ')} ends first): the verified persona comes back`, async () => {
      const t = setup();
      const { persona, again } = await flaggedPersona(t);
      const rowBefore = t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id);
      const mdBefore = fileOf(persona.agentMdPath);
      const a = addTask(t.store, { workspaceId: 'ws_a', ...PERSONA_TASK, status: 'running' });
      const b = addTask(t.store, { workspaceId: 'ws_a', ...PERSONA_TASK, status: 'running' });
      await saveAs(t, a, 'GOALS_A', again.id);
      await saveAs(t, b, 'GOALS_B', again.id);
      for (const id of order.map((x) => (x === 'a' ? a.id : b.id))) {
        t.store.transaction(() => applyTaskStatus(t.store, t.store.tasks.update(id, { status: 'failed' }), 'failed'));
      }
      expect(t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id)).toEqual(rowBefore);
      expect(fileOf(persona.agentMdPath)).toEqual(mdBefore);
      for (const v of [1, 2]) expect(fileOf(versionedAgentMdPath(persona.agentMdPath, persona.version + v))).toBeUndefined();
    });
  }

  it('A saves, B saves, A saves again; both fail: the verified persona and none of their versioned files', async () => {
    const t = setup();
    const { persona, again } = await flaggedPersona(t);
    const rowBefore = t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id);
    const a = addTask(t.store, { workspaceId: 'ws_a', ...PERSONA_TASK, status: 'running' });
    const b = addTask(t.store, { workspaceId: 'ws_a', ...PERSONA_TASK, status: 'running' });
    await saveAs(t, a, 'GOALS_A', again.id);
    await saveAs(t, b, 'GOALS_B', again.id);
    await saveAs(t, a, 'GOALS_A2', again.id);
    for (const id of [b.id, a.id]) t.store.transaction(() => applyTaskStatus(t.store, t.store.tasks.update(id, { status: 'failed' }), 'failed'));
    expect(t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id)).toEqual(rowBefore);
    for (const v of [1, 2, 3]) expect(fileOf(versionedAgentMdPath(persona.agentMdPath, persona.version + v))).toBeUndefined();
  });

  it('A saves, B saves, B verifies: B keeps its values whatever A does', async () => {
    const t = setup();
    const { persona, again } = await flaggedPersona(t);
    const a = addTask(t.store, { workspaceId: 'ws_a', ...PERSONA_TASK, status: 'running' });
    const b = addTask(t.store, { workspaceId: 'ws_a', ...PERSONA_TASK, status: 'running' });
    await saveAs(t, a, 'GOALS_A', again.id);
    await saveAs(t, b, 'GOALS_B', again.id);
    t.store.transaction(() => applyTaskStatus(t.store, t.store.tasks.update(b.id, { status: 'verified' }), 'verified'));
    t.store.transaction(() => applyTaskStatus(t.store, t.store.tasks.update(a.id, { status: 'failed' }), 'failed'));
    expect(t.store.personas.get(persona.id)).toMatchObject({ status: 'verified', taskId: b.id });
    expect(t.store.personas.get(persona.id)!.profile.goals!.value).toBe('GOALS_B');
  });

  it('a persona a task created and failed, re-saved by another that fails, ends failed (not pending)', async () => {
    const t = setup();
    const shot = t.artifacts.save({ workspaceId: 'ws_a', kind: 'screenshot', mime: 'image/png', bytes: 'new one' });
    const a = addTask(t.store, { workspaceId: 'ws_a', ...PERSONA_TASK, status: 'running' });
    const b = addTask(t.store, { workspaceId: 'ws_a', ...PERSONA_TASK, status: 'running' });
    await saveAs(t, a, 'GOALS_A', shot.id);
    await saveAs(t, b, 'GOALS_B', shot.id);
    const id = t.store.personas.list({ workspaceId: 'ws_a' })[0]!.id;
    t.store.transaction(() => applyTaskStatus(t.store, t.store.tasks.update(a.id, { status: 'failed' }), 'failed'));
    t.store.transaction(() => applyTaskStatus(t.store, t.store.tasks.update(b.id, { status: 'failed' }), 'failed'));
    expect(t.store.personas.get(id)).toMatchObject({ status: 'failed', taskId: a.id });
    expect(t.store.personas.get(id)!.profile.goals!.value).toBe('GOALS_A');
  });
});

describe('round 7, correctness/F22: competitors chain the same way', () => {
  it('two tasks re-save one verified competitor and both fail: the verified competitor comes back', async () => {
    const t = setup();
    const comparison = { pricing: 3, onboarding: 3, ux: 3, features: 3 };
    const shot = t.artifacts.save({ workspaceId: 'ws_a', kind: 'screenshot', mime: 'image/png', bytes: 'c one' });
    await taskSaving(t, COMPETITOR_TASK, async (call) => void (await call('save_competitor', { name: 'Globex', threat: 3, directness: 3, comparison, evidence: [shot.id] })), 9);
    const competitor = t.store.competitors.list({ workspaceId: 'ws_a' })[0]!;
    const rowBefore = t.store.db.prepare('SELECT * FROM competitors WHERE id = ?').get(competitor.id);
    const tasks = [0, 1].map(() => addTask(t.store, { workspaceId: 'ws_a', ...COMPETITOR_TASK, status: 'running' }));
    for (const [i, task] of tasks.entries()) {
      const ctx = { agentRunId: `run_${task.id}`, workspaceId: 'ws_a', role: 'worker' as const, model: task.model, promptVersion: 'pv', taskId: task.id };
      expect((await t.handle(ctx, 'save_competitor', { name: 'Globex', threat: 4 + i, directness: 1, comparison, evidence: [shot.id] })).ok).toBe(true);
    }
    for (const task of tasks) t.store.transaction(() => applyTaskStatus(t.store, t.store.tasks.update(task.id, { status: 'failed' }), 'failed'));
    expect(t.store.db.prepare('SELECT * FROM competitors WHERE id = ?').get(competitor.id)).toEqual(rowBefore);
  });
});

describe('round 9, correctness/F22: the database is the source of truth for the active agent.md', () => {
  async function saveAs(t: Setup, task: Task, goals: string, evidence: string) {
    const ctx = { agentRunId: `run_${task.id}`, workspaceId: 'ws_a', role: 'worker' as const, model: task.model, promptVersion: 'pv', taskId: task.id };
    return t.handle(ctx, 'save_persona', { segment: 'SMB owner', audience: 'external', profile: profile([evidence], goals) }).catch((e: unknown) => ({ ok: false, error: String(e) }));
  }

  /** Makes the next COMMIT fail (as a full disk or a busy database would), once. */
  function failNextCommit(store: Store) {
    const exec = store.db.exec.bind(store.db);
    let armed = true;
    store.db.exec = ((sql: string) => {
      if (armed && sql === 'COMMIT') {
        armed = false;
        throw new Error('injected COMMIT failure');
      }
      return exec(sql);
    }) as typeof store.db.exec;
  }

  it('a COMMIT that fails leaves the row, the active agent.md and the versioned files as they were', async () => {
    const t = setup();
    const { persona, again } = await flaggedPersona(t);
    const rowBefore = t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id);
    const mdBefore = fileOf(persona.agentMdPath);
    const task = addTask(t.store, { workspaceId: 'ws_a', ...PERSONA_TASK, status: 'running' });
    failNextCommit(t.store);
    const out = await saveAs(t, task, 'GOALS_UNCOMMITTED', again.id);
    expect(out.ok).toBe(false);
    expect(t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id)).toEqual(rowBefore);
    expect(fileOf(persona.agentMdPath)).toEqual(mdBefore);
    expect(fileOf(versionedAgentMdPath(persona.agentMdPath, persona.version + 1))).toBeUndefined();
    expect(t.store.db.prepare('SELECT COUNT(*) AS n FROM resave_snapshots').get()).toEqual({ n: 0 });
    expect(readdirSync(dirname(persona.agentMdPath)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  // Council round 10, test-value/F51: the round 9 test of a crash after the save committed (before its files were
  // written) is gone: the requeue at boot writes the verified files back from the snapshot whatever the reconcile does,
  // so it could not fail. The two tests below bind the reconcile and the restore's staged writes.

  it('round 10, test-value/F50: boot writes a missing versioned agent.md of the row\'s version from the row', async () => {
    const t = setup();
    const { persona } = await flaggedPersona(t);
    const versioned = versionedAgentMdPath(persona.agentMdPath, persona.version);
    const mdBefore = fileOf(persona.agentMdPath)!;
    rmSync(versioned);
    resumeInterrupted(t.deps);
    expect(fileOf(versioned)).toEqual(mdBefore);
    expect(fileOf(persona.agentMdPath)).toEqual(mdBefore);
    await stopResearch(t.deps, 'ws_a');
  });

  it('round 10, test-value/F50: a COMMIT that fails during a restore leaves the row and the files of the unverified save; the next restore puts both back', async () => {
    const t = setup();
    const { persona, again } = await flaggedPersona(t);
    const rowBefore = t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id);
    const mdBefore = fileOf(persona.agentMdPath)!;
    const task = addTask(t.store, { workspaceId: 'ws_a', ...PERSONA_TASK, status: 'running' });
    expect((await saveAs(t, task, 'GOALS_UNVERIFIED', again.id)).ok).toBe(true);
    const rowSaved = t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id);
    const unverified = fileOf(persona.agentMdPath)!;
    const next = versionedAgentMdPath(persona.agentMdPath, persona.version + 1);
    expect(unverified.toString()).toContain('GOALS_UNVERIFIED');
    failNextCommit(t.store);
    expect(() => requeueTask(t.store, task)).toThrow(/injected COMMIT failure/);
    // Rolled back: the row, its files and the snapshot are the unverified save's, and no staged file is left.
    expect(t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id)).toEqual(rowSaved);
    expect(fileOf(persona.agentMdPath)).toEqual(unverified);
    expect(fileOf(next)).toBeDefined();
    expect(readdirSync(dirname(persona.agentMdPath)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    // The next restore commits: the row and the files are the verified persona's.
    requeueTask(t.store, task);
    expect(t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id)).toEqual(rowBefore);
    expect(fileOf(persona.agentMdPath)).toEqual(mdBefore);
    expect(fileOf(next)).toBeUndefined();
  });

  it('a crash after a restore committed, before it put the files back: boot rewrites the active agent.md from the row', async () => {
    const t = setup();
    const { persona, again } = await flaggedPersona(t);
    const mdBefore = fileOf(persona.agentMdPath)!;
    const task = addTask(t.store, { workspaceId: 'ws_a', ...PERSONA_TASK, status: 'running' });
    expect((await saveAs(t, task, 'GOALS_UNVERIFIED', again.id)).ok).toBe(true);
    const unverified = fileOf(persona.agentMdPath)!;
    const unverifiedVersioned = fileOf(versionedAgentMdPath(persona.agentMdPath, persona.version + 1))!;
    expect(unverified.toString()).toContain('GOALS_UNVERIFIED');
    requeueTask(t.store, task);
    // What the crash leaves on disk: the restored row committed, the files still the unverified save's.
    writeFileSync(persona.agentMdPath, unverified);
    writeFileSync(versionedAgentMdPath(persona.agentMdPath, persona.version + 1), unverifiedVersioned);
    // The panel never reads the unverified text, even before the boot puts the file right.
    expect(agentMdOf(t.deps, t.store.personas.get(persona.id)!)).toBe(mdBefore.toString());
    resumeInterrupted(t.deps);
    expect(fileOf(persona.agentMdPath)).toEqual(mdBefore);
    expect(fileOf(versionedAgentMdPath(persona.agentMdPath, persona.version))).toEqual(mdBefore);
    expect(fileOf(versionedAgentMdPath(persona.agentMdPath, persona.version + 1))).toBeUndefined();
    await stopResearch(t.deps, 'ws_a');
  });
});

/**
 * Council round 15, correctness/F22: a re-synthesis requeued at the review step resumes its review over what the worker
 * saved. The requeue still puts the shared persona or competitor back to its last verified state (the task may never
 * run again, round 14), and holds the task's save to apply again when its review resumes, so the resumed review reads
 * it and its verification keeps it.
 */
describe('round 15, correctness/F22: a requeue in the review step keeps the save for the resumed review', () => {
  const comparison = { pricing: 3, onboarding: 3, ux: 3, features: 3 };
  /** A verified Globex (threat 3) citing a screenshot captured again since, flagged. */
  async function flagged(t: Setup) {
    const shot = t.artifacts.save({ workspaceId: 'ws_a', kind: 'screenshot', mime: 'image/png', bytes: 'r one' });
    const again = t.artifacts.save({ workspaceId: 'ws_a', kind: 'screenshot', mime: 'image/png', bytes: 'r two' });
    await taskSaving(t, COMPETITOR_TASK, async (call) => void (await call('save_competitor', { name: 'Globex', threat: 3, directness: 3, comparison, evidence: [shot.id] })), 9);
    const competitor = t.store.competitors.list({ workspaceId: 'ws_a' })[0]!;
    whatChanged(t.store, 'ws_a', [{ prev: shot.id, next: again.id }]);
    const [flag] = sweepEvidenceFlags(t.store, t.config, 'ws_a').created;
    return { competitor, flag: flag!, again };
  }
  /** Task `task`'s worker run (a row of its runs) saves Globex with `threat`. */
  async function workerSaves(t: Setup, task: Task, threat: number, evidence: string) {
    const id = `run_${task.id}_${threat}`;
    t.store.agentRuns.insert({ id, workspaceId: 'ws_a', taskId: task.id, role: 'worker', model: task.model, token: id, status: 'done', startedAt: new Date().toISOString() });
    const ctx = { agentRunId: id, workspaceId: 'ws_a', role: 'worker' as const, model: task.model, promptVersion: 'pv', taskId: task.id };
    expect((await t.handle(ctx, 'save_competitor', { name: 'Globex', threat, directness: 1, comparison, evidence: [evidence] })).ok).toBe(true);
  }
  /** The re-synthesis of the flag: its worker saved threat 5 and submitted, then it is requeued while its review runs. */
  async function requeuedInReview(t: Setup) {
    const { competitor, flag, again } = await flagged(t);
    const verified = t.store.db.prepare('SELECT * FROM competitors WHERE id = ?').get(competitor.id);
    const task = addTask(t.store, { workspaceId: 'ws_a', ...COMPETITOR_TASK, status: 'running', step: 'work' });
    await workerSaves(t, task, 5, again.id);
    t.store.tasks.update(task.id, { status: 'reviewing', step: 'review', submittedRound: 1, result: { summary: 'rescored' } });
    updateFlag(t.store, flag.id, { status: 'queued', taskId: task.id });
    requeueTask(t.store, t.store.tasks.get(task.id)!);
    return { competitor, flag, again, task, verified };
  }

  it('the probe: requeued at review, resumed, verified: the competitor has the submitted score and the flag resolves revised', async () => {
    const t = setup();
    const { competitor, flag, task, verified } = await requeuedInReview(t);
    // While the task waits in the queue, the shared row is the verified competitor.
    expect(t.store.db.prepare('SELECT * FROM competitors WHERE id = ?').get(competitor.id)).toEqual(verified);
    let reviewed: string | undefined;
    t.state.pick = (r) => {
      if (r.kind !== 'review') return undefined;
      reviewed = JSON.stringify(t.store.competitors.get(competitor.id));
      return review(9);
    };
    expect((await runTaskWithReview(t.store.tasks.get(task.id)!, t.deps)).status).toBe('verified');
    expect(reviewed).toContain('"threat":5'); // the resumed review read the worker's save
    settle(t, task.id);
    expect(t.store.competitors.get(competitor.id)).toMatchObject({ status: 'verified', taskId: task.id, threat: 5 });
    expect(flagRepo(t.store).get(flag.id)).toMatchObject({ status: 'resolved', resolution: 'revised' });
  });

  it('requeued at review, resumed, not verified: the verified competitor comes back', async () => {
    const t = setup();
    const { competitor, task, verified } = await requeuedInReview(t);
    t.state.pick = (r) => (r.kind === 'review' ? review(3, [{ class: 'substantive', description: 'thin' }]) : r.kind === 'revise' ? async () => undefined : undefined);
    expect((await runTaskWithReview(t.store.tasks.get(task.id)!, t.deps)).status).not.toBe('verified');
    expect(t.store.db.prepare('SELECT * FROM competitors WHERE id = ?').get(competitor.id)).toEqual(verified);
  });

  it('test-value/F70: requeued at review and stopped for good (the task ends failed): its holds go, and a late resume reads the verified competitor', async () => {
    const t = setup();
    const { competitor, task, verified } = await requeuedInReview(t);
    t.store.transaction(() => applyTaskStatus(t.store, t.store.tasks.update(task.id, { status: 'failed', failureReason: 'stopped' }), 'failed'));
    expect(t.store.db.prepare('SELECT COUNT(*) AS n FROM resave_holds WHERE task_id = ?').get(task.id)).toEqual({ n: 0 });
    // A late resume of the ended task (a stale queue entry): nothing it held is saved again.
    t.store.tasks.update(task.id, { status: 'reviewing' });
    let reviewed: string | undefined;
    t.state.pick = (r) => (r.kind === 'review' ? ((reviewed = JSON.stringify(t.store.competitors.get(competitor.id))), review(3, [{ class: 'substantive', description: 'thin' }])) : r.kind === 'revise' ? async () => undefined : undefined);
    await runTaskWithReview(t.store.tasks.get(task.id)!, t.deps);
    expect(reviewed).toBeDefined();
    expect(reviewed).not.toContain('"threat":5');
    expect(t.store.db.prepare('SELECT * FROM competitors WHERE id = ?').get(competitor.id)).toEqual(verified);
  });

  it('test-value/F70: a held file that was missing at the requeue is missing again when the review resumes (never the verified agent.md beside the task\'s row)', async () => {
    const t = setup();
    const { persona, again } = await flaggedPersona(t);
    const task = addTask(t.store, { workspaceId: 'ws_a', ...PERSONA_TASK, status: 'running', step: 'work' });
    const ctx = { agentRunId: `run_${task.id}`, workspaceId: 'ws_a', role: 'worker' as const, model: task.model, promptVersion: 'pv', taskId: task.id };
    expect((await t.handle(ctx, 'save_persona', { segment: 'SMB owner', audience: 'external', profile: profile([again.id], 'GOALS_HELD') })).ok).toBe(true);
    t.store.tasks.update(task.id, { status: 'reviewing', step: 'review', submittedRound: 1, result: { summary: 'redone' } });
    rmSync(persona.agentMdPath); // lost before the requeue (a crash, a pruned folder)
    requeueTask(t.store, t.store.tasks.get(task.id)!);
    expect(fileOf(persona.agentMdPath)).toBeDefined(); // the requeue put the verified persona's file back
    let reviewedFile: Buffer | undefined | null = null;
    t.state.pick = (r) => (r.kind === 'review' ? ((reviewedFile = fileOf(persona.agentMdPath)), review(9)) : undefined);
    await runTaskWithReview(t.store.tasks.get(task.id)!, t.deps);
    expect(reviewedFile).toBeUndefined();
  });

  it('requeued at review, another task re-saves and verifies the competitor meanwhile: the resumed review drops the held save, the newer one stands', async () => {
    const t = setup();
    const { competitor, task, again } = await requeuedInReview(t);
    const other = addTask(t.store, { workspaceId: 'ws_a', ...COMPETITOR_TASK, status: 'running', step: 'work' });
    await workerSaves(t, other, 4, again.id);
    t.store.transaction(() => applyTaskStatus(t.store, t.store.tasks.update(other.id, { status: 'verified', submittedRound: 1 }), 'verified'));
    expect(t.store.competitors.get(competitor.id)).toMatchObject({ status: 'verified', taskId: other.id, threat: 4 });
    t.state.pick = (r) => (r.kind === 'review' ? review(9) : undefined);
    await runTaskWithReview(t.store.tasks.get(task.id)!, t.deps);
    expect(t.store.competitors.get(competitor.id)).toMatchObject({ status: 'verified', taskId: other.id, threat: 4 });
  });

  it('a persona: the resumed review reads the worker\'s save, row and agent.md, and its verification keeps both', async () => {
    const t = setup();
    const { persona, again } = await flaggedPersona(t);
    const mdBefore = fileOf(persona.agentMdPath);
    const task = addTask(t.store, { workspaceId: 'ws_a', ...PERSONA_TASK, status: 'running', step: 'work' });
    const ctx = { agentRunId: `run_${task.id}`, workspaceId: 'ws_a', role: 'worker' as const, model: task.model, promptVersion: 'pv', taskId: task.id };
    expect((await t.handle(ctx, 'save_persona', { segment: 'SMB owner', audience: 'external', profile: profile([again.id], 'GOALS_HELD') })).ok).toBe(true);
    t.store.tasks.update(task.id, { status: 'reviewing', step: 'review', submittedRound: 1, result: { summary: 'redone' } });
    requeueTask(t.store, t.store.tasks.get(task.id)!);
    expect(fileOf(persona.agentMdPath)).toEqual(mdBefore);
    let reviewed: string | undefined;
    t.state.pick = (r) => (r.kind === 'review' ? ((reviewed = fileOf(persona.agentMdPath)?.toString()), review(9)) : undefined);
    expect((await runTaskWithReview(t.store.tasks.get(task.id)!, t.deps)).status).toBe('verified');
    expect(reviewed).toContain('GOALS_HELD');
    expect(t.store.personas.get(persona.id)).toMatchObject({ status: 'verified', taskId: task.id, version: persona.version + 1 });
    expect(fileOf(persona.agentMdPath)!.toString()).toContain('GOALS_HELD');
    expect(fileOf(versionedAgentMdPath(persona.agentMdPath, persona.version + 1))!.toString()).toContain('GOALS_HELD');
  });
});

/**
 * Council round 17, correctness/F22 (a regression of round 16's removal of `savesToHold`'s owner check): a stop that
 * requeues several tasks in one transaction. The requeue's file writes take effect at the commit, so a task requeued
 * after another task's restore reads that task's agent.md bytes beside the restored row. A task holds only what it
 * still owns, so a resumed review never pairs the verified row with another task's unverified agent.md.
 */
describe('round 17, correctness/F22: two tasks re-save one persona and stopResearch requeues both at review', () => {
  for (const firstListed of ['a', 'b'] as const) {
    it(`${firstListed} listed first: each resumed review keeps the row and agent.md of one version`, async () => {
      const t = setup();
      const { persona, again } = await flaggedPersona(t);
      const rowBefore = t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id);
      const mdBefore = fileOf(persona.agentMdPath);
      const rr = t.store.researchRuns.insert({ id: 'rrun_two', workspaceId: 'ws_a', phase: 'market_research', status: 'running', startedAt: new Date().toISOString() });
      const make = () => addTask(t.store, { workspaceId: 'ws_a', ...PERSONA_TASK, runId: rr.id, status: 'running', step: 'work' });
      const [x, y] = [make(), make()];
      const [a, b] = firstListed === 'a' ? [x, y] : [y, x];
      for (const [task, goals] of [[a, 'GOALS_A'], [b, 'GOALS_B']] as const) {
        const ctx = { agentRunId: `run_${task.id}`, workspaceId: 'ws_a', role: 'worker' as const, model: task.model, promptVersion: 'pv', taskId: task.id };
        expect((await t.handle(ctx, 'save_persona', { segment: 'SMB owner', audience: 'external', profile: profile([again.id], goals) })).ok).toBe(true);
        t.store.tasks.update(task.id, { status: 'reviewing', step: 'review', submittedRound: 1, result: { summary: 'redone' } });
      }
      const report = await stopResearch(t.deps, 'ws_a');
      expect(report.requeuedTasks.sort()).toEqual([a.id, b.id].sort());
      expect(t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id)).toEqual(rowBefore);
      expect(fileOf(persona.agentMdPath)).toEqual(mdBefore);

      // A resumes and verifies: it no longer owns the persona (B saved over it), so it saves nothing again.
      let read: { goals?: string; md?: string } = {};
      t.state.pick = (r) => (r.kind === 'review' ? ((read = { goals: t.store.personas.get(persona.id)!.profile.goals!.value as string, md: fileOf(persona.agentMdPath)?.toString() }), review(9)) : undefined);
      expect((await runTaskWithReview(t.store.tasks.get(a.id)!, t.deps)).status).toBe('verified');
      expect(read.md).toContain(read.goals);
      expect(t.store.db.prepare('SELECT * FROM personas WHERE id = ?').get(persona.id)).toEqual(rowBefore);
      expect(fileOf(persona.agentMdPath)).toEqual(mdBefore);

      // B resumes and verifies its own save: row and agent.md are B's.
      expect((await runTaskWithReview(t.store.tasks.get(b.id)!, t.deps)).status).toBe('verified');
      expect(read).toEqual({ goals: 'GOALS_B', md: expect.stringContaining('GOALS_B') });
      expect(t.store.personas.get(persona.id)).toMatchObject({ status: 'verified', taskId: b.id });
      expect(fileOf(persona.agentMdPath)!.toString()).toContain('GOALS_B');
      expect(fileOf(persona.agentMdPath)!.toString()).not.toContain('GOALS_A');
    });
  }
});
