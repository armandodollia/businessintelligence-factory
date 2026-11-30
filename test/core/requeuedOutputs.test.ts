/**
 * Review signals council round 14 follow-up (direction B for every output): what an attempt a requeue abandoned saved
 * is not one of the task's current outputs.
 *
 * A requeue of a task at a worker step (`work` or `revise`) runs that step again from the start with a new run and the
 * same prompt, which does not list what the abandoned attempt saved in the round, so the retry saves its outputs again
 * (or cites them). Its outputs are the saves of the round after the round's last requeue (`taskDecisionsInEffect`) or
 * the ones its deliverable cites. A requeue at the review step resumes the review over the outputs the worker saved:
 * nothing is abandoned then.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { FakeScript, ToolClient } from '../../src/core/harness/adapter.js';
import { flagRepo } from '../../src/core/evidenceFlags/store.js';
import { resolveOnTaskEnd } from '../../src/core/evidenceFlags/resynth.js';
import { liveObservations } from '../../src/core/knowledge/factReview.js';
import { marketToolHandlers } from '../../src/core/market/personas.js';
import { roleForTask } from '../../src/core/research/reviewLoop.js';
import { requeueTask } from '../../src/core/research/outputs.js';
import { runTaskWithReview } from '../../src/core/research/reviewLoop.js';
import { researchToolHandlers } from '../../src/core/research/tools.js';
import { PERSONA_FIELDS, STAKEHOLDER_FIELDS } from '../../src/core/scoring/criteria.js';
import { scoringToolHandlers } from '../../src/core/scoring/priority.js';
import { stakeholderToolHandlers } from '../../src/core/stakeholders/personas.js';
import { openStore, type Store } from '../../src/core/store/db.js';
import { knowledgeRepos, newId } from '../../src/core/store/repos.js';
import { MIGRATIONS } from '../../src/core/store/migrations.js';
import type { Task } from '../../src/core/types.js';
import { addTask, researchSetup, review, revise } from './helpers/research.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

function setup() {
  const t = researchSetup(opened, {
    memoryDb: true,
    extraHandlers: (base) => ({
      ...researchToolHandlers(), ...scoringToolHandlers(),
      ...marketToolHandlers({ dataDir: base.config.dataDir }), ...stakeholderToolHandlers({ dataDir: base.config.dataDir }),
    }),
  });
  t.store.workspaces.insert({ id: 'ws_a', name: 'Acme', sector: 'saas', createdAt: 'now' });
  t.store.symptoms.insert({ id: 'sym_1', workspaceId: 'ws_a', kind: 'symptom', title: 'renewals down', detail: 'd', criteria: {}, evidence: [] });
  // A verified fact of earlier research, for a recommendation to cite (only verified findings may be cited).
  const source = t.artifacts.save({ workspaceId: 'ws_a', kind: 'text', mime: 'text/plain', bytes: 'pricing page' });
  t.store.findings.insert({ id: 'fnd_earlier', workspaceId: 'ws_a', runId: 'rrun_0', taskId: 'tsk_earlier', subject: 'Acme', claim: 'Acme charges $20', criteria: {}, evidence: [source.id], status: 'verified', createdAt: 'now' });
  return t;
}
type Setup = ReturnType<typeof setup>;

/**
 * Saves the outputs a run of `role` can save, named by `tag` (the same calls for the same tag): a finding, and a
 * competitor and a hypothesis (a worker) or a recommendation (a synthesizer).
 */
async function saveOutputs(t: Setup, tools: ToolClient, tag: string, role = 'worker'): Promise<void> {
  const a = (await tools.call('save_artifact', { kind: 'text', mime: 'text/plain', content: `source of ${tag}` })) as { artifactId: string };
  const f = (await tools.call('save_finding', { claim: `${tag}: Acme raised prices`, subject: 'Acme', evidence: [a.artifactId] })) as { findingId: string };
  if (role === 'synthesizer') {
    await tools.call('save_recommendation', { title: `${tag}: match the price`, summary: 's', finding_ids: ['fnd_earlier'], criteria: { upside: 4 } });
    return;
  }
  await tools.call('save_competitor', { name: `${tag}: Globex`, threat: 4, directness: 5, comparison: { pricing: 2, onboarding: 4, ux: 3, features: 5 }, evidence: [a.artifactId] });
  await tools.call('save_hypothesis', { symptom_id: 'sym_1', hypothesis: `${tag}: the price rise drove churn`, confidence: 60, evidence: [f.findingId] });
}
const saveAndSubmit = (t: Setup, tag: string, role = 'worker'): FakeScript => async (tools) => {
  await saveOutputs(t, tools, tag, role);
  await tools.call('submit_result', { summary: tag });
};

/** The status of each of the task's outputs saved under `tag`, by kind (a kind it saved none of is left out). */
function statuses(t: Setup, task: Task, tag: string) {
  const of = <T extends { status?: string }>(xs: T[], text: (x: T) => string) => xs.filter((x) => text(x).startsWith(`${tag}:`)).map((x) => x.status);
  const all = {
    finding: of(t.store.findings.list({ taskId: task.id }), (x) => x.claim),
    recommendation: of(t.store.recommendations.list({ taskId: task.id }), (x) => x.title),
    competitor: of(t.store.competitors.list({ taskId: task.id }), (x) => x.name),
    hypothesis: of(t.store.symptomHypotheses.list({ taskId: task.id }), (x) => x.hypothesis),
  };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v.length));
}
const every = (status: string, role = 'worker') =>
  role === 'synthesizer' ? { finding: [status], recommendation: [status] } : { finding: [status], competitor: [status], hypothesis: [status] };

/** Runs `script` as a run of `task` at its current step (a row of the task's runs, as the review loop starts one). */
async function attempt(t: Setup, task: Task, script: FakeScript): Promise<void> {
  const res = await t.deps.supervisor.run({
    ctx: { workspaceId: task.workspaceId, role: roleForTask(task), model: task.model, promptVersion: 'p', taskId: task.id },
    prompt: 'p', systemPrompt: 's', needsBrowser: false, fake: script,
  });
  if (res.status !== 'done') throw new Error(`the attempt failed: ${JSON.stringify(res.events.filter((e) => e.t === 'error'))}`);
}

/** The task's first attempt at its work step runs `script` and is requeued (a restart, a stop). */
async function abandonedWork(t: Setup, task: Task, script: FakeScript): Promise<void> {
  await attempt(t, t.store.tasks.update(task.id, { status: 'running', step: 'work' }), script);
  requeueTask(t.store, t.store.tasks.get(task.id)!);
}
const retryThenPass = (script: FakeScript) => (r: { kind: string }) => (r.kind === 'work' ? script : r.kind === 'review' ? review(9) : undefined);

describe('round 14 follow-up: an abandoned attempt\'s outputs are not the task\'s current outputs', () => {
  for (const type of ['discover_competitors', 'synthesize_recommendations'] as const) {
    const role = type === 'synthesize_recommendations' ? 'synthesizer' : 'worker';
    it(`the probe (${role}): the abandoned attempt saved its outputs, the retry saved others; only the retry's take the task's status`, async () => {
      const t = setup();
      const task = addTask(t.store, { type });
      await abandonedWork(t, task, (tools) => saveOutputs(t, tools, 'first', role));
      t.state.pick = retryThenPass(saveAndSubmit(t, 'retry', role));
      expect((await runTaskWithReview(t.store.tasks.get(task.id)!, t.deps)).status).toBe('verified');
      expect(statuses(t, task, 'first')).toEqual(every('superseded', role));
      expect(statuses(t, task, 'retry')).toEqual(every('verified', role));
    });

    it(`the retry (${role}) re-saved each of them unchanged (no new judgment): each takes the task's status`, async () => {
      const t = setup();
      const task = addTask(t.store, { type });
      await abandonedWork(t, task, (tools) => saveOutputs(t, tools, 'same', role));
      t.state.pick = retryThenPass(saveAndSubmit(t, 'same', role));
      expect((await runTaskWithReview(t.store.tasks.get(task.id)!, t.deps)).status).toBe('verified');
      expect(statuses(t, task, 'same')).toEqual(every('verified', role));
    });
  }

  it('the retry cites the abandoned attempt\'s finding by id: it stays current', async () => {
    const t = setup();
    const task = addTask(t.store, { type: 'discover_competitors' });
    await abandonedWork(t, task, (tools) => saveOutputs(t, tools, 'first'));
    const [kept] = t.store.findings.list({ taskId: task.id });
    t.state.pick = retryThenPass(async (tools) => void (await tools.call('submit_result', { summary: 'done', findings: [kept!.id] })));
    expect((await runTaskWithReview(t.store.tasks.get(task.id)!, t.deps)).status).toBe('verified');
    expect(statuses(t, task, 'first')).toEqual({ finding: ['verified'], competitor: ['superseded'], hypothesis: ['superseded'] });
  });

  it('a requeue in the review step resumes the review over the worker\'s outputs: they take the task\'s status', async () => {
    const t = setup();
    const task = addTask(t.store, { type: 'discover_competitors' });
    await attempt(t, t.store.tasks.update(task.id, { status: 'running', step: 'work' }), saveAndSubmit(t, 'work'));
    requeueTask(t.store, t.store.tasks.update(task.id, { status: 'reviewing', step: 'review', submittedRound: 1 }));
    t.state.pick = (r) => (r.kind === 'review' ? review(9) : undefined);
    expect((await runTaskWithReview(t.store.tasks.get(task.id)!, t.deps)).status).toBe('verified');
    expect(t.requests.filter((r) => r.kind === 'work')).toHaveLength(0);
    expect(statuses(t, task, 'work')).toEqual(every('verified'));
  });

  it('a requeue in a revise step: the retry is shown round 1\'s outputs and not the abandoned revision\'s, which is superseded', async () => {
    const t = setup();
    const task = addTask(t.store, { type: 'discover_competitors' });
    await attempt(t, t.store.tasks.update(task.id, { status: 'running', step: 'work' }), saveAndSubmit(t, 'round1'));
    const issues = [{ id: 'iss_1', class: 'substantive' as const, description: 'add the price history' }];
    await attempt(t, t.store.tasks.update(task.id, { status: 'running', step: 'revise', round: 2, submittedRound: 1, reviewIssues: issues }), (tools) => saveOutputs(t, tools, 'abandoned'));
    requeueTask(t.store, t.store.tasks.get(task.id)!);
    let prompt = '';
    t.state.pick = (r) => {
      if (r.kind === 'review') return review(9);
      prompt = r.prompt;
      return revise('fix', { summary: 'v2' })(r); // cites every output the prompt lists
    };
    expect((await runTaskWithReview(t.store.tasks.get(task.id)!, t.deps)).status).toBe('verified');
    expect(prompt).toContain('round1: Acme raised prices');
    expect(prompt).not.toContain('abandoned: Acme raised prices');
    expect(statuses(t, task, 'round1')).toEqual(every('verified'));
    expect(statuses(t, task, 'abandoned')).toEqual(every('superseded'));
  });

  it('requeues in two rounds: the revision\'s retry is still not shown what round 1\'s abandoned attempt saved', async () => {
    const t = setup();
    const task = addTask(t.store, { type: 'discover_competitors' });
    await abandonedWork(t, task, (tools) => saveOutputs(t, tools, 'first'));
    await attempt(t, t.store.tasks.update(task.id, { status: 'running', step: 'work' }), saveAndSubmit(t, 'round1'));
    const issues = [{ id: 'iss_1', class: 'substantive' as const, description: 'add the price history' }];
    await attempt(t, t.store.tasks.update(task.id, { status: 'running', step: 'revise', round: 2, submittedRound: 1, reviewIssues: issues }), (tools) => saveOutputs(t, tools, 'abandoned'));
    requeueTask(t.store, t.store.tasks.get(task.id)!);
    let prompt = '';
    t.state.pick = (r) => (r.kind === 'review' ? review(9) : ((prompt = r.prompt), revise('fix', { summary: 'v2' })(r)));
    expect((await runTaskWithReview(t.store.tasks.get(task.id)!, t.deps)).status).toBe('verified');
    expect(prompt).toContain('round1: Acme raised prices');
    expect(prompt).not.toContain('first: Acme raised prices');
    expect(statuses(t, task, 'first')).toEqual(every('superseded'));
    expect(statuses(t, task, 'round1')).toEqual(every('verified'));
  });
});

describe('migration 49: the requeues', () => {
  it('a requeue cut of migration 47 is kept with the task\'s round; then only a requeue at a worker step is recorded', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'bif-requeues-')), 'bif.db');
    const raw = new DatabaseSync(path);
    for (const [i, m] of MIGRATIONS.slice(0, 48).entries()) raw.exec(`${m}; PRAGMA user_version = ${i + 1}`);
    raw.exec(`INSERT INTO tasks (id, workspace_id, run_id, phase, type, brief, model, needs_browser, acceptance_criteria, status, round, created_at, requeued_seq)
      VALUES ('tsk_old', 'ws_a', 'rrun_1', 'deep_dives', 'news_scan', 'b', '{}', 0, '[]', 'queued', 2, 'now', 7)`);
    raw.close();
    const store = openStore(path);
    opened.push(store);
    const rows = () => store.db.prepare('SELECT task_id, round, through_seq FROM task_requeues ORDER BY rowid').all();
    expect(rows()).toEqual([{ task_id: 'tsk_old', round: 2, through_seq: 7 }]);
    const inReview = addTask(store, { status: 'reviewing', step: 'review', result: { summary: 'x' } });
    const legacyInReview = addTask(store, { status: 'reviewing', result: { summary: 'x' } }); // no step: resumes at review
    const inRevise = addTask(store, { status: 'running', step: 'revise', round: 3 });
    for (const x of [inReview, legacyInReview, inRevise]) requeueTask(store, x);
    expect(rows()).toEqual([{ task_id: 'tsk_old', round: 2, through_seq: 7 }, { task_id: inRevise.id, round: 3, through_seq: 0 }]);
  });
});

/**
 * Council round 15, direction B2 (correctness/F27, acceptance/F13): a fact observation (a confirmation, a retraction)
 * follows the task's decisions in effect like an output: one only an abandoned attempt made is superseded when the task
 * ends, and is not shown to the reviewer; a retry that makes it again records its own Decision, so it is the retry's;
 * a re-check flag resolves only from an observation in effect.
 */
describe('round 15: a fact observation follows the task\'s decisions in effect (direction B2)', () => {
  /** A re-check flag on fact `fnd_earlier`, queued on `task`. */
  function recheckFlag(t: Setup, task: Task) {
    return flagRepo(t.store).insert({
      id: newId('evf'), rootWorkspaceId: 'ws_a', workspaceId: 'ws_a', itemType: 'recommendation', itemId: 'rec_x', citedId: 'fnd_earlier',
      cause: 'fact_stale', causeKey: 'k', chain: [], action: 'recheck_fact', status: 'queued', taskId: task.id, uploadDerived: false,
      createdAt: new Date().toISOString(),
    });
  }
  const observe = (kind: 'confirm' | 'retract'): FakeScript => async (tools) => {
    const a = (await tools.call('save_artifact', { kind: 'text', mime: 'text/plain', content: `seen for ${kind}` })) as { artifactId: string };
    const tool = kind === 'confirm' ? 'confirm_finding' : 'retract_finding';
    const r = (await tools.call(tool, { finding_id: 'fnd_earlier', evidence: [a.artifactId], ...(kind === 'retract' ? { reason: 'gone' } : {}) })) as { observationId?: string };
    expect(r.observationId).toBeDefined();
  };
  const submit: FakeScript = async (tools) => void (await tools.call('submit_result', { summary: 'done' }));
  const pick = (t: Setup, work: FakeScript) => {
    t.state.pick = retryThenPass(work);
  };

  it('the probe: the abandoned attempt retracted the fact, the retry verified with no observation; the fact stays, the flag stays open', async () => {
    const t = setup();
    const task = addTask(t.store, { type: 'discover_competitors' });
    const flag = recheckFlag(t, task);
    await abandonedWork(t, task, observe('retract'));
    expect(liveObservations(t.store, t.store.tasks.get(task.id)!)).toEqual([]);
    pick(t, submit);
    expect((await runTaskWithReview(t.store.tasks.get(task.id)!, t.deps)).status).toBe('verified');
    expect(t.store.findings.get('fnd_earlier')!.lifecycle ?? 'current').toBe('current');
    expect(knowledgeRepos(t.store).factObservations.list({ taskId: task.id }).map((o) => o.status)).toEqual(['superseded']);
    resolveOnTaskEnd(t.store, task.id);
    expect(flagRepo(t.store).get(flag.id)).toMatchObject({ status: 'open' });
    expect(flagRepo(t.store).get(flag.id)!.resolution).toBeUndefined();
  });

  it('test-value/F67, the confirm half: the abandoned attempt confirmed the fact, the retry verified with none; no confirmation counts, the flag stays open', async () => {
    const t = setup();
    const task = addTask(t.store, { type: 'discover_competitors' });
    const flag = recheckFlag(t, task);
    const before = t.store.findings.get('fnd_earlier')!;
    await abandonedWork(t, task, observe('confirm'));
    expect(liveObservations(t.store, t.store.tasks.get(task.id)!)).toEqual([]);
    pick(t, submit);
    expect((await runTaskWithReview(t.store.tasks.get(task.id)!, t.deps)).status).toBe('verified');
    const after = t.store.findings.get('fnd_earlier')!;
    expect(after.confirmCount ?? 0).toBe(0);
    expect(after.lastConfirmedAt).toBe(before.lastConfirmedAt);
    expect(knowledgeRepos(t.store).factObservations.list({ taskId: task.id }).map((o) => o.status)).toEqual(['superseded']);
    resolveOnTaskEnd(t.store, task.id);
    expect(flagRepo(t.store).get(flag.id)).toMatchObject({ status: 'open' });
    expect(flagRepo(t.store).get(flag.id)!.resolution).toBeUndefined();
  });

  it('the retry confirms again (a duplicate call): its own Decision keeps the confirmation; applied once, the flag resolves rechecked', async () => {
    const t = setup();
    const task = addTask(t.store, { type: 'discover_competitors' });
    const flag = recheckFlag(t, task);
    await abandonedWork(t, task, observe('confirm'));
    pick(t, async (tools) => {
      await observe('confirm')(tools);
      expect(liveObservations(t.store, t.store.tasks.get(task.id)!)).toHaveLength(1);
      await submit(tools);
    });
    expect((await runTaskWithReview(t.store.tasks.get(task.id)!, t.deps)).status).toBe('verified');
    expect(knowledgeRepos(t.store).factObservations.list({ taskId: task.id }).map((o) => o.status)).toEqual(['applied']);
    expect(t.store.findings.get('fnd_earlier')!.confirmCount).toBe(1);
    resolveOnTaskEnd(t.store, task.id);
    expect(flagRepo(t.store).get(flag.id)).toMatchObject({ status: 'resolved', resolution: 'rechecked' });
  });

  it('a requeue in the review step keeps the worker\'s observation: it is applied when the resumed review verifies', async () => {
    const t = setup();
    const task = addTask(t.store, { type: 'discover_competitors' });
    await attempt(t, t.store.tasks.update(task.id, { status: 'running', step: 'work' }), async (tools) => {
      await observe('retract')(tools);
      await submit(tools);
    });
    t.store.tasks.update(task.id, { status: 'reviewing', step: 'review', submittedRound: 1 });
    requeueTask(t.store, t.store.tasks.get(task.id)!);
    pick(t, submit);
    expect((await runTaskWithReview(t.store.tasks.get(task.id)!, t.deps)).status).toBe('verified');
    expect(t.store.findings.get('fnd_earlier')!.lifecycle).toBe('retracted');
  });
});

/**
 * Council round 15, test-value/F61 and F62: the other paths of the round 14 follow-up. A retry's re-save that adds only
 * evidence (a finding, a competitor) writes no judgment, so `noteResave` keeps it the retry's; an abandoned attempt's
 * persona and stakeholder (`save_persona`, `save_stakeholder` in `SAVE_KEYS`) are superseded like any output.
 */
describe('round 15: a re-save with new evidence only, and an abandoned persona or stakeholder (test-value/F61, F62)', () => {
  const competitorInput = (evidence: string) => ({ name: 'Globex', threat: 4, directness: 5, comparison: { pricing: 2, onboarding: 4, ux: 3, features: 5 }, evidence: [evidence] });
  const source = async (tools: ToolClient, tag: string) =>
    ((await tools.call('save_artifact', { kind: 'text', mime: 'text/plain', content: `source ${tag}` })) as { artifactId: string }).artifactId;

  it('F61: the retry re-saves the finding and the competitor with new evidence only; both take the task\'s status', async () => {
    const t = setup();
    const task = addTask(t.store, { type: 'discover_competitors' });
    const save = (tag: string): FakeScript => async (tools) => {
      const a = await source(tools, tag);
      await tools.call('save_finding', { claim: 'same: Acme raised prices', subject: 'Acme', evidence: [a] });
      await tools.call('save_competitor', competitorInput(a));
    };
    await abandonedWork(t, task, save('first'));
    t.state.pick = retryThenPass(async (tools) => {
      await save('retry')(tools);
      await tools.call('submit_result', { summary: 'done' });
    });
    expect((await runTaskWithReview(t.store.tasks.get(task.id)!, t.deps)).status).toBe('verified');
    expect(t.store.findings.list({ taskId: task.id }).map((f) => [f.status, f.evidence.length])).toEqual([['verified', 2]]);
    expect(t.store.competitors.list({ taskId: task.id }).map((c) => [c.status, c.evidence.length])).toEqual([['verified', 2]]);
  });

  it('F62: an abandoned attempt\'s persona is superseded; the retry\'s is verified', async () => {
    const t = setup();
    const task = addTask(t.store, { type: 'persona_profile', phase: 'market_research' });
    const persona = (segment: string): FakeScript => async (tools) => {
      const a = await source(tools, segment);
      const profile = Object.fromEntries(PERSONA_FIELDS.map((f) => [f, { value: `${f} of ${segment}`, confidence: 0.6, evidence: [a] }]));
      await tools.call('save_persona', { segment, audience: 'external', profile });
    };
    await abandonedWork(t, task, persona('First segment'));
    t.state.pick = retryThenPass(async (tools) => {
      await persona('Retry segment')(tools);
      await tools.call('submit_result', { summary: 'done' });
    });
    expect((await runTaskWithReview(t.store.tasks.get(task.id)!, t.deps)).status).toBe('verified');
    expect(Object.fromEntries(t.store.personas.list({ taskId: task.id }).map((p) => [p.segment, p.status]))).toEqual({ 'First segment': 'superseded', 'Retry segment': 'verified' });
  });

  it('F62: an abandoned attempt\'s stakeholder is superseded; the retry\'s is verified', async () => {
    const t = setup();
    const task = addTask(t.store, { type: 'own_stakeholders', phase: 'stakeholders', subject: undefined });
    const stakeholder = (label: string): FakeScript => async (tools) => {
      const a = ((await tools.call('save_artifact', { kind: 'page_snapshot', mime: 'text/html', content: `<p>${label}</p>`, source_url: 'https://acme.example/team' })) as { artifactId: string }).artifactId;
      const profile = Object.fromEntries(STAKEHOLDER_FIELDS.map((f) => [f, { value: `${f} of ${label}`, confidence: 0.6, evidence: [a] }]));
      expect(await tools.call('save_stakeholder', { label, stakeholder_type: 'leader', subject: 'own', relation: 'approves budgets', profile })).toMatchObject({ personaId: expect.any(String) });
    };
    await abandonedWork(t, task, stakeholder('Chief financial officer'));
    t.state.pick = retryThenPass(async (tools) => {
      await stakeholder('Head of billing')(tools);
      await tools.call('submit_result', { summary: 'done' });
    });
    expect((await runTaskWithReview(t.store.tasks.get(task.id)!, t.deps)).status).toBe('verified');
    expect(Object.fromEntries(t.store.personas.list({ taskId: task.id }).map((p) => [p.segment, p.status]))).toEqual({
      'Chief financial officer': 'superseded', 'Head of billing': 'verified',
    });
  });

  it('follow-up: noteResave records nothing for a task never requeued, also with no save record of its own', async () => {
    const t = setup();
    const a = t.artifacts.save({ workspaceId: 'ws_a', kind: 'text', mime: 'text/plain', bytes: 'globex page' });
    const runOf = (task: Task) => {
      const id = newId('arun');
      t.store.agentRuns.insert({ id, workspaceId: 'ws_a', taskId: task.id, role: 'worker', model: task.model, token: id, status: 'running', startedAt: new Date().toISOString() });
      return { agentRunId: id, workspaceId: 'ws_a', role: 'worker' as const, model: task.model, promptVersion: 'pv', taskId: task.id };
    };
    // Another task's pending save, re-saved unchanged by this task: it takes the row with no save record of its own.
    const other = addTask(t.store, { type: 'discover_competitors', status: 'running' });
    expect((await t.handle(runOf(other), 'save_competitor', competitorInput(a.id))).ok).toBe(true);
    const task = addTask(t.store, { type: 'discover_competitors', status: 'running' });
    const ctx = runOf(task);
    expect((await t.handle(ctx, 'save_competitor', competitorInput(a.id))).ok).toBe(true);
    expect(t.store.competitors.list({ taskId: task.id })).toHaveLength(1);
    expect(t.store.decisions.list({ agentRunId: ctx.agentRunId }).filter((d) => (d.payload as { event?: string }).event === 'output_resaved')).toEqual([]);
  });
});

