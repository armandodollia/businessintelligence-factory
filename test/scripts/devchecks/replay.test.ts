/**
 * Prompt-change replay, `run` (design 2026-11-26-review-signals-design.md §6.1, R27, R28), with fake reviews:
 * agreement per arm, fixed and broken, repeats, the stored old verdict, the budget stop and council lenses.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { main } from '../../../scripts/replay-prompt.js';
import { setIncludeOverride } from '../../../src/core/feedback/actions.js';
import { registerFeedbackOutcomes } from '../../../src/core/learning/feedbackOutcomes.js';
import { snapshot, testIo } from './helpers.js';
import { CandidateError } from '../../../scripts/devchecks/candidate.js';
import { replayPlan, runReplay } from '../../../scripts/devchecks/replay.js';
import { COUNCIL_REVIEW_EVENT } from '../../../src/core/council/store.js';
import type { SettledCase } from '../../../scripts/devchecks/settled.js';
import type { BifConfig, ModelRef } from '../../../src/core/config/schema.js';
import type { FakeScript } from '../../../src/core/harness/adapter.js';
import { lessonRepos } from '../../../src/core/learning/lessons/store.js';
import { taskLastReviewDecision } from '../../../src/core/learning/outcomes.js';
import { runTags } from '../../../src/core/learning/runTags.js';
import { recordUsage } from '../../../src/core/metrics/usage.js';
import type { AgentRequest } from '../../../src/core/research/deps.js';
import { loopSettings, reviewerRunInput, runTaskWithReview } from '../../../src/core/research/reviewLoop.js';
import type { Store } from '../../../src/core/store/db.js';
import { newId } from '../../../src/core/store/repos.js';
import type { Task } from '../../../src/core/types.js';
import { createWorkspace } from '../../../src/core/workspace/tree.js';
import { addTask, researchSetup, review } from '../../core/helpers/research.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

const STRICT = 'STRICT-CANDIDATE: fail any figure without a source.';

const ownFinding =
  (subject: string): FakeScript =>
  async (t) => {
    const a = (await t.call('save_artifact', { kind: 'text', mime: 'text/plain', content: `page about ${subject}` })) as { artifactId: string };
    await t.call('save_finding', { claim: `${subject} ${subject} ${subject} announced a novel thing`, subject, evidence: [a.artifactId] });
    await t.call('submit_result', { summary: subject, evidence: [a.artifactId] });
  };

/**
 * The original reviews pass everything. A replay run passes unless its system prompt carries the candidate
 * (then it fails the task's finding, naming it); a task whose subject is `mute` gets no review from a replay run.
 */
const replayReview =
  (store: Store) =>
  (req: AgentRequest): FakeScript => {
    if (req.task?.subject === 'mute') return async () => undefined;
    if (!req.systemPrompt.includes(STRICT)) return review(9);
    const where = store.findings.list({ taskId: req.task!.id }).map((f) => f.id);
    return async (t) => {
      await t.call('submit_review', { score: 3, issues: [{ class: 'blocking', description: 'unsourced figure', where }], summary: 'fails' });
    };
  };

async function world(config?: (c: BifConfig) => void) {
  const s = researchSetup(opened, { ...(config ? { config } : {}) });
  s.state.pick = (r) => (r.kind === 'work' ? ownFinding(r.task!.subject!) : r.kind === 'review' ? review(9) : r.kind === 'audit' ? replayReview(s.store)(r) : undefined);
  const ws = createWorkspace(s.store, { name: 'Acme', sector: 'saas' });
  const run = (subject: string): Promise<Task> => runTaskWithReview(addTask(s.store, { workspaceId: ws.id, subject }), s.deps);
  const settled = (t: Task, expected: 'pass' | 'fail'): SettledCase => ({ taskId: t.id, workspaceId: t.workspaceId, round: t.round, expected, why: ['dout_x'] });
  const replays = () => s.requests.filter((r) => r.kind === 'audit');
  return { ...s, ws, run, settled, replays };
}

describe('runReplay', () => {
  it('reports agreement per arm and the cases the candidate fixed and broke', async () => {
    const w = await world();
    const shouldFail = await w.run('shouldfail');
    const shouldPass = await w.run('shouldpass');
    const mute = await w.run('mute');
    const before = [shouldFail, shouldPass, mute].map((t) => [w.store.tasks.get(t.id), taskLastReviewDecision(w.store, t)?.id]);
    const cases = [w.settled(shouldFail, 'fail'), w.settled(shouldPass, 'pass'), w.settled(mute, 'pass')];

    const report = await runReplay(w.deps, cases, { kind: 'append', text: STRICT });

    expect(report.arms.old).toMatchObject({ agree: 1, disagree: 1, invalid: 1, runs: 3, shouldFail: { agree: 0, disagree: 1, invalid: 0 }, shouldPass: { agree: 1, disagree: 0, invalid: 1 } });
    expect(report.arms.new).toMatchObject({ agree: 1, disagree: 1, invalid: 1, runs: 3, shouldFail: { agree: 1, disagree: 0, invalid: 0 }, shouldPass: { agree: 0, disagree: 1, invalid: 1 } });
    expect(report.fixed).toEqual([shouldFail.id]);
    expect(report.broken).toEqual([shouldPass.id]);
    expect(report.unchanged).toBe(1);
    expect(report.cases.map((c) => [c.old, c.new])).toEqual([['pass', 'fail'], ['pass', 'fail'], ['invalid', 'invalid']]);
    expect(report.stopped).toBeUndefined();

    // Both arms: the reviewer production would use, the reviewer input of the case's round; only the system prompt differs.
    const input = reviewerRunInput(w.deps, w.store.tasks.get(shouldFail.id)!, shouldFail.round);
    const [old, next] = w.replays().filter((r) => r.task?.id === shouldFail.id) as Array<AgentRequest & { model: ModelRef }>;
    expect(old!.systemPrompt).toBe(input.systemPrompt);
    expect(next!.systemPrompt).toBe(`${input.systemPrompt.trimEnd()}\n\n${STRICT}`);
    expect(old!.prompt).toBe(input.prompt);
    expect(next!.prompt).toBe(input.prompt);
    expect(next!.model).toEqual(old!.model);
    // Replay runs are tagged and leave the tasks and their reviews as they were.
    for (const r of w.store.agentRuns.list({ role: 'reviewer' }).filter((x) => runTags(w.store, x.id)?.auditId)) expect(runTags(w.store, r.id)!.auditId).toMatch(/^rply_/);
    expect([shouldFail, shouldPass, mute].map((t) => [w.store.tasks.get(t.id), taskLastReviewDecision(w.store, t)?.id])).toEqual(before);
  });

  it('runs each arm `repeat` times and takes the majority; `oldStored` takes the stored review instead of an old run', async () => {
    const w = await world();
    const t = await w.run('shouldfail');
    const repeated = await runReplay(w.deps, [w.settled(t, 'fail')], { kind: 'append', text: STRICT }, { repeat: 3 });
    expect(repeated.arms.old).toMatchObject({ runs: 3, disagree: 3 });
    expect(repeated.arms.new).toMatchObject({ runs: 3, agree: 3 });
    expect(repeated.fixed).toEqual([t.id]);

    const before = w.replays().length;
    const stored = await runReplay(w.deps, [w.settled(t, 'fail')], { kind: 'append', text: STRICT }, { oldStored: true });
    expect(w.replays().length - before).toBe(1);
    expect(stored.arms.old).toMatchObject({ runs: 0, disagree: 1, costUsd: 0 });
    expect(stored.cases[0]).toMatchObject({ old: 'pass', new: 'fail' });
  });

  it('`oldStored`: a stored score exactly at the pass threshold is a pass; a failed council round is invalid', async () => {
    const w = await world();
    const t = await w.run('stored');
    const d = taskLastReviewDecision(w.store, t)!;
    const setPayload = (p: unknown) => void w.store.db.prepare('UPDATE decisions SET payload = ? WHERE id = ?').run(JSON.stringify(p), d.id);
    const oldOf = async () => (await runReplay(w.deps, [w.settled(t, 'pass')], { kind: 'append', text: STRICT }, { oldStored: true })).cases[0]!.old;
    expect(loopSettings(t.type, w.config).passThreshold).toBe(8);
    setPayload({ ...(d.payload as object), score: 8 });
    expect(await oldOf()).toBe('pass');
    setPayload({ ...(d.payload as object), score: 7 });
    expect(await oldOf()).toBe('fail');
    const council = { tool: 'harness', event: COUNCIL_REVIEW_EVENT, taskId: t.id, round: 1, score: 9, pass: true, issues: [], advisory: [], dropped: [], questions: [], followUps: [], members: [] };
    setPayload(council);
    expect(await oldOf()).toBe('pass');
    setPayload({ ...council, score: 0, pass: true, failed: 'member a could not be started' });
    expect(await oldOf()).toBe('invalid');
  });

  it('stops before a run that would pass the budget', async () => {
    const w = await world();
    const a = await w.run('first');
    const b = await w.run('second');
    // Every run costs $0.25.
    const run = w.supervisor.run.bind(w.supervisor);
    w.supervisor.run = (opts) =>
      run({
        ...opts,
        beforeStart: (ctx) => {
          opts.beforeStart?.(ctx);
          recordUsage(w.store, ctx, 1, { t: 'usage', inputTokens: 10, outputTokens: 1 });
          w.store.db.prepare('UPDATE agent_usage SET cost_usd = 0.25 WHERE run_id = ?').run(ctx.agentRunId);
        },
      });
    const report = await runReplay(w.deps, [w.settled(a, 'pass'), w.settled(b, 'pass')], { kind: 'append', text: 'x' }, { budgetUsd: 0.6, estimateUsd: 0.25 });
    expect(report.arms.old.runs + report.arms.new.runs).toBe(2);
    expect(report.arms.old.costUsd + report.arms.new.costUsd).toBe(0.5);
    expect(report.stopped).toMatch(/budget of \$0\.6/);
    expect(report.cases.map((c) => [c.taskId, c.old, c.new])).toEqual([[a.id, 'pass', 'pass'], [b.id, undefined, undefined]]);
    expect(report.unchanged).toBe(1);
  });

  it('replays a council stage through its blocking lenses, each with its council section, and merges them', async () => {
    const w = await world((c) => {
      c.council = {
        members: [
          { name: 'ev', provider: 'claude', model: 'opus', lens: 'evidence' },
          { name: 'br', provider: 'claude', model: 'sonnet', lens: 'brief' },
          { name: 'side', provider: 'claude', model: 'haiku', lens: 'reasoning', blocking: false },
        ],
        stages: { news_scan: { passScore: 7 } },
      };
    });
    w.state.pick = (r) =>
      r.kind === 'work' ? ownFinding(r.task!.subject!) : r.runTags?.councilMember ? review(9) : r.kind === 'audit' ? replayReview(w.store)(r) : undefined;
    const t = await w.run('shouldfail');
    expect(t.status).toBe('verified');
    const report = await runReplay(w.deps, [w.settled(t, 'fail')], { kind: 'append', text: STRICT });
    expect(report.cases[0]).toMatchObject({ old: 'pass', new: 'fail' });
    expect(report.fixed).toEqual([t.id]);
    const runs = w.replays() as Array<AgentRequest & { model: ModelRef }>;
    expect(runs.map((r) => r.model.model)).toEqual(['opus', 'sonnet', 'opus', 'sonnet']);
    expect(runs[0]!.systemPrompt).toMatch(/evidence/i);
    expect(runs[2]!.systemPrompt).toContain(STRICT);
    expect(runs[2]!.systemPrompt.indexOf(STRICT)).toBeLessThan(runs[2]!.systemPrompt.lastIndexOf('council'));

    // A blocking lens that cannot be started makes the case invalid, without a run.
    w.config.providers.claude.models = w.config.providers.claude.models.filter((m) => m !== 'sonnet');
    const before = w.replays().length;
    const invalid = await runReplay(w.deps, [w.settled(t, 'fail')], { kind: 'append', text: STRICT });
    expect(invalid.cases[0]).toMatchObject({ old: 'invalid', new: 'invalid' });
    expect(w.replays().length - before).toBe(2); // the evidence lens ran in each arm, then the brief lens could not
  });
});

describe('replayPlan', () => {
  it('counts the runs without running, names unknown tasks and refuses a candidate that cannot be applied', async () => {
    const w = await world();
    const t = await w.run('one');
    const before = w.requests.length;
    const missing: SettledCase = { taskId: 'tsk_gone', workspaceId: w.ws.id, round: 1, expected: 'pass', why: [] };
    expect(replayPlan(w.deps, [w.settled(t, 'pass'), missing], { kind: 'append', text: 'x' }, { repeat: 2 })).toMatchObject({ cases: 1, missing: ['tsk_gone'], runs: 4 });
    expect(replayPlan(w.deps, [w.settled(t, 'pass')], { kind: 'append', text: 'x' }, { oldStored: true }).runs).toBe(1);
    expect(() => replayPlan(w.deps, [w.settled(t, 'pass')], { kind: 'lesson', proposalId: 'lprop_nope' })).toThrow(CandidateError);
    expect(w.requests.length).toBe(before);
  });

  it('a lesson proposal of another business tree answers like an unknown one: the plan and the run refuse before any run', async () => {
    const w = await world();
    const t = await w.run('one');
    const other = createWorkspace(w.store, { name: 'Initech', sector: 'saas' });
    const NOW = new Date().toISOString();
    const foreign = lessonRepos(w.store).proposals.insert({
      id: newId('lprop'), rootWorkspaceId: other.id, role: 'reviewer', action: 'add', category: 'plant:figure', text: 'Initech-only rule.',
      rationale: 'r', evidence: [], stats: {}, source: 'engine', status: 'pending', createdAt: NOW,
    });
    const before = w.requests.length;
    const candidate = { kind: 'lesson', proposalId: foreign.id } as const;
    expect(() => replayPlan(w.deps, [w.settled(t, 'pass')], candidate)).toThrow(new CandidateError(`lesson proposal '${foreign.id}' not found`));
    await expect(runReplay(w.deps, [w.settled(t, 'pass')], candidate)).rejects.toThrow(new CandidateError(`lesson proposal '${foreign.id}' not found`));
    expect(w.requests.length).toBe(before);
    // The same proposal in the case's own tree applies.
    lessonRepos(w.store).proposals.update(foreign.id, { rootWorkspaceId: w.ws.id });
    expect(replayPlan(w.deps, [w.settled(t, 'pass')], candidate).runs).toBe(2);
  });

  it('a manifest whose first case is of the proposal\'s tree and a later one of another tree is refused before any run', async () => {
    const w = await world();
    const own = await w.run('one');
    const other = createWorkspace(w.store, { name: 'Initech', sector: 'saas' });
    const foreignTask = await runTaskWithReview(addTask(w.store, { workspaceId: other.id, subject: 'two' }), w.deps);
    const proposal = lessonRepos(w.store).proposals.insert({
      id: newId('lprop'), rootWorkspaceId: w.ws.id, role: 'reviewer', action: 'add', category: 'plant:figure', text: 'Acme-only rule.',
      rationale: 'r', evidence: [], stats: {}, source: 'engine', status: 'pending', createdAt: new Date().toISOString(),
    });
    const candidate = { kind: 'lesson', proposalId: proposal.id } as const;
    const before = w.requests.length;
    await expect(runReplay(w.deps, [w.settled(own, 'pass'), w.settled(foreignTask, 'pass')], candidate)).rejects.toThrow(
      new CandidateError(`lesson proposal '${proposal.id}' not found`),
    );
    expect(w.requests.length).toBe(before);
    expect(w.replays()).toHaveLength(0);
  });
});

describe('replay-prompt (the script)', () => {
  /** A live data directory with one settled should-fail case (a verified task whose finding the user excluded), closed. */
  async function liveData() {
    const live: Store[] = [];
    const release = registerFeedbackOutcomes();
    const s = researchSetup(live);
    s.state.pick = (r) => (r.kind === 'work' ? ownFinding(r.task!.subject!) : r.kind === 'review' ? review(9) : undefined);
    const ws = createWorkspace(s.store, { name: 'Acme', sector: 'saas' });
    const task = await runTaskWithReview(addTask(s.store, { workspaceId: ws.id, subject: 'shouldfail' }), s.deps);
    setIncludeOverride(s.store, 'finding', s.store.findings.list({ taskId: task.id })[0]!.id, false);
    release();
    s.store.close();
    const elsewhere = mkdtempSync(join(tmpdir(), 'bif-replay-out-'));
    const candidate = join(elsewhere, 'candidate.md');
    writeFileSync(candidate, STRICT);
    return { dir: s.dir, task, elsewhere, candidate };
  }

  it('freeze writes the cases outside the data; run without --real prints the plan and runs nothing; the live directory is unchanged', async () => {
    const live = await liveData();
    const before = snapshot(live.dir);
    const cases = join(live.elsewhere, 'cases.json');
    const t = testIo(opened, (r) => (r.kind === 'audit' ? replayReview(opened.at(-1)!)(r) : undefined));

    expect(await main(['freeze', '--data', live.dir, '--out', cases], t.io)).toBe(0);
    const manifest = JSON.parse(readFileSync(cases, 'utf8')) as { cases: SettledCase[] };
    expect(manifest.cases.map((c) => [c.taskId, c.expected])).toEqual([[live.task.id, 'fail']]);
    expect(t.text()).toContain('1 settled cases: 0 should pass, 1 should fail.');

    expect(await main(['run', '--data', live.dir, '--cases', cases, '--append', live.candidate, '--budget-usd', '1'], t.io)).toBe(0);
    expect(t.opens).toEqual([{ serve: false }]);
    expect(t.requests).toHaveLength(0);
    expect(t.text()).toContain('Plan: 1 cases, 2 agent runs, cost unknown');
    expect(t.text()).toContain('Nothing was run. Add --real to run it.');
    expect(snapshot(live.dir)).toEqual(before);
  });

  it('run --real replays on the copy, prints the table and the usage, and writes the JSON report', async () => {
    const live = await liveData();
    const before = snapshot(live.dir);
    const cases = join(live.elsewhere, 'cases.json');
    const json = join(live.elsewhere, 'report.json');
    const t = testIo(opened, (r) => (r.kind === 'audit' ? replayReview(opened.at(-1)!)(r) : undefined));
    expect(await main(['freeze', '--data', live.dir, '--out', cases], t.io)).toBe(0);
    expect(await main(['run', '--data', live.dir, '--cases', cases, '--append', live.candidate, '--json', json, '--real'], t.io)).toBe(0);
    expect(t.opens.at(-1)).toEqual({ serve: true });
    expect(t.requests.filter((r) => r.kind === 'audit')).toHaveLength(2);
    expect(t.text()).toMatch(/Fixed \(old wrong, new right\): tsk_/);
    expect(t.text()).toMatch(/Usage on the copy: 2 runs/);
    expect((JSON.parse(readFileSync(json, 'utf8')) as { fixed: string[] }).fixed).toEqual([live.task.id]);
    expect(snapshot(live.dir)).toEqual(before);
  });

  it('refuses a manifest inside the live data directory, two candidates, and an unknown command', async () => {
    const live = await liveData();
    const t = testIo(opened, () => undefined);
    expect(await main(['freeze', '--data', live.dir, '--out', join(live.dir, 'cases.json')], t.io)).toBe(1);
    expect(t.errors.join('\n')).toMatch(/inside the live data directory/);
    expect(await main(['run', '--data', live.dir, '--cases', 'x.json', '--append', live.candidate, '--lesson', 'lprop_1'], t.io)).toBe(1);
    expect(t.errors.join('\n')).toMatch(/exactly one of/);
    expect(await main(['replay', '--data', live.dir], t.io)).toBe(1);
    expect(t.opens).toHaveLength(0);
  });
});
