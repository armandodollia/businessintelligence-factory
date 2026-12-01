import { afterEach, describe, expect, it } from 'vitest';
import type { BifConfig } from '../../src/core/config/schema.js';
import {
  ESCALATION_SKIPPED_ACTOR,
  answerEscalation,
  EscalationError,
  escalationToolHandlers,
  runEscalation,
  startEscalations,
  type EscalationService,
} from '../../src/core/escalation/escalation.js';
import { resolveUserRequest } from '../../src/core/harness/tools/handlers.js';
import { ROLE_TOOLS } from '../../src/core/harness/tools/registry.js';
import { ESCALATION_RERUN_EVENT } from '../../src/core/escalation/context.js';
import { recordHarnessDecision, type AgentRequest } from '../../src/core/research/deps.js';
import { INTERRUPTED_RUN_REASON, resumeInterrupted, stopResearch } from '../../src/core/research/orchestrator.js';
import { runTaskWithReview } from '../../src/core/research/reviewLoop.js';
import type { Store } from '../../src/core/store/db.js';
import { newId } from '../../src/core/store/repos.js';
import type { ResearchRun, Task } from '../../src/core/types.js';
import type { FakeScript } from '../../src/core/harness/adapter.js';
import { addTask, researchSetup, review, revise, submitWork, tick, type Picker } from './helpers/research.js';

const opened: Store[] = [];
const services: EscalationService[] = [];
afterEach(async () => {
  for (const s of services.splice(0)) {
    s.stop();
    await s.idle();
  }
  for (const s of opened.splice(0)) s.close();
});

const QUESTIONS = [
  {
    question: 'Which source should the re-run trust for Acme pricing?',
    options: ['The public pricing page', 'Sales quotes in uploads', 'Skip pricing'],
    recommended: 0,
    why: 'The reviewer could not verify the price.',
  },
  {
    question: 'May the agent request a demo?',
    options: ['Yes', 'No'],
    recommended: 1,
    why: 'A demo reaches a real person.',
  },
];

const escalate =
  (questions: unknown[] = QUESTIONS): FakeScript =>
  async (t) => {
    await t.call('submit_escalation', { questions });
  };

async function until(cond: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await tick(10);
  }
}

function setup(pick: Picker, config?: (c: BifConfig) => void) {
  const s = researchSetup(opened, {
    pick,
    extraHandlers: () => escalationToolHandlers(),
    ...(config ? { config } : {}),
  });
  return s;
}

/** Worker always scores 5 → unverified after maxRounds (1 here); escalation asks QUESTIONS. */
function unverifiedPicker(onWork?: (r: AgentRequest) => void): Picker {
  let reviews = 0;
  return (r) => {
    if (r.kind === 'escalate') return escalate();
    if (r.kind === 'work') {
      onWork?.(r);
      return submitWork();
    }
    if (r.kind === 'revise') {
      onWork?.(r);
      return revise('fix')(r);
    }
    reviews++;
    // The first review fails (task ends unverified); the review after the re-run passes.
    return reviews === 1 ? review(5, [{ class: 'blocking', description: 'PRICE_NOT_VERIFIED' }]) : review(9);
  };
}

describe('escalation role', () => {
  it('only gets read_artifact, expand (KS-4: its task\'s review slice), log_decision and submit_escalation', () => {
    expect(new Set(ROLE_TOOLS.escalation)).toEqual(new Set(['log_decision', 'read_artifact', 'expand', 'submit_escalation']));
    expect(ROLE_TOOLS.worker).not.toContain('submit_escalation');
  });
});

describe('runEscalation', () => {
  it('asks multiple-choice questions as escalation user requests when a task ends unverified', async () => {
    const s = setup(unverifiedPicker(), (c) => (c.loop.maxRounds = 1));
    const svc = startEscalations(s.deps);
    services.push(svc);
    const task = addTask(s.store);
    const out = await runTaskWithReview(task, s.deps);
    expect(out.status).toBe('unverified');
    await until(() => s.store.userRequests.list({ taskId: task.id }).length === 2);
    await svc.idle();

    const reqs = s.store.userRequests.list({ taskId: task.id });
    expect(reqs.map((r) => r.kind)).toEqual(['escalation', 'escalation']);
    expect(reqs[0]).toMatchObject({
      status: 'pending',
      details: QUESTIONS[0]!.question,
      optionsJson: { options: QUESTIONS[0]!.options, recommended: 0, rationale: QUESTIONS[0]!.why },
    });
    // The task keeps its final status: escalation questions never put it in waiting_user.
    expect(s.store.tasks.get(task.id)!.status).toBe('unverified');
    // The escalation agent ran as its own role with the task's outcome in its prompt.
    const req = s.requests.find((r) => r.kind === 'escalate')!;
    expect(req.role).toBe('escalation');
    expect(req.prompt).toContain(task.brief);
    expect(req.prompt).toContain('PRICE_NOT_VERIFIED');
    expect(req.prompt).toMatch(/unverified/);
    expect(req.systemPrompt).toMatch(/submit_escalation/);
    // Live UI: each question is announced like any user request.
    expect(s.seen.filter((e) => e.type === 'user_request').length).toBe(2);
  });

  it('also escalates failed tasks, never verified ones', async () => {
    const s = setup((r) => (r.kind === 'escalate' ? escalate([QUESTIONS[0]]) : r.kind === 'work' ? async () => { throw new Error('boom'); } : review(9)));
    const failed = addTask(s.store);
    expect((await runTaskWithReview(failed, s.deps)).status).toBe('failed');
    expect(await runEscalation(s.deps, failed.id)).toHaveLength(1);

    const ok = setup((r) => (r.kind === 'work' ? submitWork() : r.kind === 'review' ? review(9) : escalate()));
    const task = addTask(ok.store);
    expect((await runTaskWithReview(task, ok.deps)).status).toBe('verified');
    expect(await runEscalation(ok.deps, task.id)).toEqual([]);
    expect(ok.requests.some((r) => r.kind === 'escalate')).toBe(false);
  });

  it('zero questions is fine; invalid questions are rejected', async () => {
    const s = setup((r) => (r.kind === 'escalate' ? escalate([]) : undefined));
    const task = addTask(s.store, { status: 'unverified' });
    expect(await runEscalation(s.deps, task.id)).toEqual([]);
    expect(s.store.userRequests.list({ taskId: task.id })).toEqual([]);

    let error = '';
    const bad = setup((r) =>
      r.kind === 'escalate'
        ? async (t) => {
            try {
              await t.call('submit_escalation', { questions: [{ ...QUESTIONS[0], recommended: 5 }] });
            } catch (e) {
              error = (e as Error).message;
            }
          }
        : undefined,
    );
    const t2 = addTask(bad.store, { status: 'failed' });
    expect(await runEscalation(bad.deps, t2.id)).toEqual([]);
    expect(error).toMatch(/recommended/);
  });

  it('respects escalation.maxQuestions, maxPerTask and enabled=false', async () => {
    let error = '';
    const s = setup(
      (r) =>
        r.kind === 'escalate'
          ? async (t) => {
              try {
                await t.call('submit_escalation', { questions: QUESTIONS });
              } catch (e) {
                error = (e as Error).message;
              }
            }
          : undefined,
      (c) => (c.escalation = { maxQuestions: 1 }),
    );
    const task = addTask(s.store, { status: 'unverified' });
    await runEscalation(s.deps, task.id);
    expect(error).toMatch(/at most 1/);

    const capped = setup((r) => (r.kind === 'escalate' ? escalate([QUESTIONS[0]]) : undefined), (c) => (c.escalation = { maxPerTask: 1 }));
    const t2 = addTask(capped.store, { status: 'unverified' });
    expect(await runEscalation(capped.deps, t2.id)).toHaveLength(1);
    // Pending questions block a second escalation; once answered the per-task cap does.
    expect(await runEscalation(capped.deps, t2.id)).toEqual([]);
    const [q] = capped.store.userRequests.list({ taskId: t2.id });
    resolveUserRequest(capped, q!.id, 'denied');
    expect(await runEscalation(capped.deps, t2.id)).toEqual([]);
    expect(capped.requests.filter((r) => r.kind === 'escalate')).toHaveLength(1);

    const off = setup((r) => (r.kind === 'escalate' ? escalate() : undefined), (c) => (c.escalation = { enabled: false }));
    const t3 = addTask(off.store, { status: 'failed' });
    expect(await runEscalation(off.deps, t3.id)).toEqual([]);
    expect(off.requests).toEqual([]);
  });

  it('an own_stakeholders task is never escalated: skipped with one harness Decision per round, no run, no request', async () => {
    const s = setup((r) => (r.kind === 'escalate' ? escalate() : undefined));
    const task = addTask(s.store, { phase: 'stakeholders', type: 'own_stakeholders', brief: 'map stakeholders', status: 'unverified' });
    expect(await runEscalation(s.deps, task.id)).toEqual([]);
    expect(await runEscalation(s.deps, task.id)).toEqual([]);
    expect(s.requests).toEqual([]);
    expect(s.store.agentRuns.list({ taskId: task.id })).toEqual([]);
    expect(s.store.userRequests.list({ taskId: task.id })).toEqual([]);
    const skipped = s.store.decisions.list({ agentRunId: ESCALATION_SKIPPED_ACTOR });
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatchObject({
      role: 'escalation', refs: [task.id],
      payload: { tool: 'harness', event: 'escalation_skipped', reason: 'private_task', taskId: task.id, taskType: 'own_stakeholders', round: 1 },
    });
    // Through the event bus as well (the service listens to task_status).
    const svc = startEscalations(s.deps);
    services.push(svc);
    s.events.emit({ type: 'task_status', workspaceId: task.workspaceId, taskId: task.id, status: 'unverified' });
    await svc.idle();
    expect(s.requests).toEqual([]);
  });

  it('a replayed submit_escalation (rate-limit retry) does not ask twice', async () => {
    const s = setup((r) =>
      r.kind === 'escalate'
        ? async (t) => {
            await t.call('submit_escalation', { questions: [QUESTIONS[0]] });
            await t.call('submit_escalation', { questions: [QUESTIONS[0]] });
          }
        : undefined,
    );
    const task = addTask(s.store, { status: 'unverified' });
    await runEscalation(s.deps, task.id);
    expect(s.store.userRequests.list({ taskId: task.id })).toHaveLength(1);
  });
});

describe('answering escalations', () => {
  it('records the chosen option and re-runs the task with the answers in its prior-attempt context', async () => {
    const prompts: string[] = [];
    const s = setup(unverifiedPicker((r) => prompts.push(r.prompt)), (c) => (c.loop.maxRounds = 1));
    const svc = startEscalations(s.deps);
    services.push(svc);
    const task = addTask(s.store);
    await runTaskWithReview(task, s.deps);
    await until(() => s.store.userRequests.list({ taskId: task.id }).length === 2);
    const [q1, q2] = s.store.userRequests.list({ taskId: task.id });

    const a1 = answerEscalation(s, q1!.id, { choice: 1, note: 'use the Q3 quote' });
    expect(a1.status).toBe('resolved');
    expect(a1.optionsJson?.choice).toBe(1);
    expect(a1.response).toContain('Sales quotes in uploads');
    expect(a1.response).toContain('use the Q3 quote');
    // Not re-run until every question of the escalation is answered.
    await tick(30);
    expect(prompts).toHaveLength(1);

    answerEscalation(s, q2!.id, { choice: 1 });
    await until(() => s.store.tasks.get(task.id)!.status === 'verified');
    await svc.idle();

    expect(prompts).toHaveLength(2);
    const rerun = prompts[1]!;
    expect(rerun).toContain('Previous attempt');
    expect(rerun).toContain(QUESTIONS[0]!.question);
    expect(rerun).toContain('Sales quotes in uploads');
    expect(rerun).toContain('use the Q3 quote');
    expect(rerun).toContain('PRICE_NOT_VERIFIED');
    // What the previous run did (prior-attempt summary of its tool calls).
    expect(rerun).toMatch(/save_finding fnd_/);
    // The rerun is a revision of the previous deliverable; its answers appear once, not twice.
    expect(rerun.split(QUESTIONS[0]!.question)).toHaveLength(2);
    // Fresh review budget: the re-run got its own review round although maxRounds is 1.
    const final = s.store.tasks.get(task.id)!;
    expect(final.round).toBe(2);
    // A verified rerun is not escalated again.
    expect(s.requests.filter((r) => r.kind === 'escalate')).toHaveLength(1);
  });

  it('does not re-run when every question was dismissed', async () => {
    const s = setup((r) => (r.kind === 'escalate' ? escalate([QUESTIONS[0]]) : undefined));
    const svc = startEscalations(s.deps);
    services.push(svc);
    const task = addTask(s.store, { status: 'unverified' });
    const [q] = await runEscalation(s.deps, task.id);
    resolveUserRequest(s, q!.id, 'denied');
    await tick(30);
    await svc.idle();
    expect(s.store.tasks.get(task.id)!.status).toBe('unverified');
    expect(s.requests.filter((r) => r.kind !== 'escalate')).toEqual([]);
  });

  it('validates the answer', async () => {
    const s = setup((r) => (r.kind === 'escalate' ? escalate([QUESTIONS[1]]) : undefined));
    const task = addTask(s.store, { status: 'failed' });
    const [q] = await runEscalation(s.deps, task.id);
    expect(() => answerEscalation(s, q!.id, { choice: 2 })).toThrow(EscalationError);
    expect(() => answerEscalation(s, 'ureq_nope', { choice: 0 })).toThrow(/not found/);
    answerEscalation(s, q!.id, { choice: 0 });
    expect(() => answerEscalation(s, q!.id, { choice: 0 })).toThrow(/already/);
    const other = s.store.userRequests.insert({
      id: 'ureq_other', workspaceId: 'ws_a', agentRunId: 'arun_x', kind: 'approval', details: 'x', status: 'pending',
      createdAt: new Date().toISOString(),
    });
    expect(() => answerEscalation(s, other.id, { choice: 0 })).toThrow(/not an escalation/);
  });
});

describe('a restart during escalation work', () => {
  const MODEL = { provider: 'claude', model: 'opus' } as const;
  const now = () => new Date().toISOString();

  /** Review 1 fails, every later one passes; escalations ask QUESTIONS. */
  function failOncePicker(): Picker {
    let reviews = 0;
    return (r) => {
      if (r.kind === 'escalate') return escalate();
      if (r.kind === 'orchestrate') return async () => {};
      if (r.kind === 'revise') return revise('fix')(r);
      if (r.kind === 'work') return submitWork();
      reviews++;
      return reviews === 1 ? review(5, [{ class: 'blocking', description: 'PRICE_NOT_VERIFIED' }]) : review(9);
    };
  }

  /**
   * What a server stop leaves of a task re-running after its answered escalation: the task in review in round 3
   * (the re-run of an unverified round 2), its answered escalation and re-run marker, and its reviewer run `running`.
   */
  function rerunLeftByAStop(store: Store, runStatus: ResearchRun['status'], left: Partial<Task> = {}): Task {
    const rr: ResearchRun = { id: newId('rrun'), workspaceId: 'ws_a', phase: 'deep_dives', status: runStatus, startedAt: now() };
    store.researchRuns.insert(rr);
    const task = addTask(store, { runId: rr.id, status: 'reviewing', step: 'review', round: 3, submittedRound: 3, result: { summary: 'v3' }, ...left });
    const esc = store.agentRuns.insert({
      id: newId('arun'), workspaceId: 'ws_a', taskId: task.id, role: 'escalation', model: MODEL, token: 'tok_esc', status: 'done', startedAt: now(),
    });
    const requestIds = QUESTIONS.map((q) =>
      store.userRequests.insert({
        id: newId('ureq'), workspaceId: 'ws_a', agentRunId: esc.id, taskId: task.id, kind: 'escalation', details: q.question,
        status: 'resolved', response: q.options[q.recommended]!, createdAt: now(), resolvedAt: now(),
        optionsJson: { options: q.options, recommended: q.recommended, rationale: q.why, choice: q.recommended },
      }).id,
    );
    recordHarnessDecision(
      store, { agentRunId: esc.id, workspaceId: 'ws_a', role: 'escalation', model: MODEL, promptVersion: '' }, 'decision',
      { event: ESCALATION_RERUN_EVENT, previousStatus: 'unverified', previousRound: 2, requestIds }, [task.id, ...requestIds],
    );
    store.agentRuns.insert({
      id: newId('arun'), workspaceId: 'ws_a', taskId: task.id, role: 'reviewer', model: MODEL, token: 'tok_rev', status: 'running', startedAt: now(),
    });
    return task;
  }

  for (const runStatus of ['done', 'running'] as const) {
    it(`a task re-running after an answered escalation (research run ${runStatus}) is requeued, keeps its re-run budget and raises no new escalation`, async () => {
      const s = setup(failOncePicker(), (c) => (c.loop.maxRounds = 2));
      const task = rerunLeftByAStop(s.store, runStatus);
      const svc = startEscalations(s.deps);
      services.push(svc);
      const report = resumeInterrupted(s.deps);
      expect(report.abandonedTasks).toEqual([]);
      expect(report.requeuedTasks).toEqual([task.id]);
      await report.done;
      await until(() => s.store.tasks.get(task.id)!.status === 'verified');
      await svc.idle();
      // The re-run's budget is rounds 3 and 4 (round 2 + loop.maxRounds): the failed review of round 3 is revised.
      expect(s.store.tasks.get(task.id)).toMatchObject({ status: 'verified', round: 4 });
      expect(s.requests.filter((r) => r.kind === 'escalate')).toEqual([]);
      expect(s.store.agentRuns.list({ taskId: task.id, role: 'escalation' })).toHaveLength(1);
    });
  }

  it('a re-run an earlier start queued and left unrun (phase ended) is run by the next start', async () => {
    const s = setup(failOncePicker(), (c) => (c.loop.maxRounds = 2));
    const task = rerunLeftByAStop(s.store, 'done', { status: 'queued' });
    const svc = startEscalations(s.deps);
    services.push(svc);
    await resumeInterrupted(s.deps).done;
    await svc.idle();
    expect(s.store.tasks.get(task.id)).toMatchObject({ status: 'verified', round: 4 });
    expect(s.requests.filter((r) => r.kind === 'escalate')).toEqual([]);
  });

  it('a re-run a restart left waiting for the user (phase ended) goes on when the request is answered', async () => {
    const s = setup(failOncePicker(), (c) => (c.loop.maxRounds = 2));
    const task = rerunLeftByAStop(s.store, 'done', { status: 'waiting_user' });
    const request = s.store.userRequests.insert({
      id: newId('ureq'), workspaceId: 'ws_a', agentRunId: 'arun_gone', taskId: task.id, kind: 'approval', details: 'May I log in?',
      status: 'pending', createdAt: now(), taskPriorStatus: 'reviewing',
    });
    const svc = startEscalations(s.deps);
    services.push(svc);
    const report = resumeInterrupted(s.deps);
    expect(report.waitingTasks).toEqual([task.id]);
    await report.done;
    resolveUserRequest(s, request.id, 'resolved', 'yes');
    await until(() => s.store.tasks.get(task.id)!.status === 'verified');
    await svc.idle();
    expect(s.store.tasks.get(task.id)!.round).toBe(4);
  });

  it('a stop before the resumed re-run starts keeps it from starting, and a stopped re-run stays stopped at the next start', async () => {
    const s = setup(failOncePicker(), (c) => (c.loop.maxRounds = 2));
    const task = rerunLeftByAStop(s.store, 'done');
    const report = resumeInterrupted(s.deps);
    // Stopped in the same tick, before the recovery's later tick starts the re-run.
    const stop = stopResearch(s.deps, 'ws_a');
    await report.done.catch(() => {});
    await stop;
    expect(s.requests.filter((r) => r.kind === 'review')).toEqual([]);
    expect(s.store.tasks.get(task.id)!.status).toBe('queued');
    // The next start does not undo the stop.
    await resumeInterrupted(s.deps).done;
    expect(s.requests.filter((r) => r.kind === 'review')).toEqual([]);
    expect(s.store.tasks.get(task.id)!.status).toBe('queued');
  });

  it('a stop marks a re-run waiting for the user as stopped: closing its request does not run it (council round 2, M)', async () => {
    const s = setup(failOncePicker(), (c) => (c.loop.maxRounds = 2));
    const task = rerunLeftByAStop(s.store, 'running', { status: 'waiting_user' });
    s.store.userRequests.insert({
      id: newId('ureq'), workspaceId: 'ws_a', agentRunId: 'arun_gone', taskId: task.id, kind: 'approval', details: 'May I log in?',
      status: 'pending', createdAt: now(), taskPriorStatus: 'reviewing',
    });
    const svc = startEscalations(s.deps);
    services.push(svc);
    await stopResearch(s.deps, 'ws_a');
    await svc.idle();
    expect(s.requests.filter((r) => r.kind !== 'escalate')).toEqual([]);
    expect(s.store.tasks.get(task.id)!.status).toBe('queued');
  });

  it('a stop marks a queued re-run of the stopped phase as stopped: the next start does not run it (M)', async () => {
    const s = setup(failOncePicker(), (c) => (c.loop.maxRounds = 2));
    const task = rerunLeftByAStop(s.store, 'running', { status: 'queued' });
    await stopResearch(s.deps, 'ws_a');
    await resumeInterrupted(s.deps).done;
    expect(s.requests).toEqual([]);
    expect(s.store.tasks.get(task.id)!.status).toBe('queued');
  });

  it('an interrupted escalation run that already asked counts against maxPerTask and is not redone, even with zero questions', async () => {
    for (const questions of [[QUESTIONS[0]!], []]) {
      const s = setup(failOncePicker(), (c) => (c.escalation = { maxPerTask: 1 }));
      const task = addTask(s.store, { status: 'unverified' });
      const run = s.store.agentRuns.insert({
        id: newId('arun'), workspaceId: 'ws_a', taskId: task.id, role: 'escalation', model: MODEL, token: 'tok_esc', status: 'failed', startedAt: now(),
        failureReason: INTERRUPTED_RUN_REASON,
      });
      s.store.decisions.insert({
        id: newId('dec'), workspaceId: 'ws_a', agentRunId: run.id, role: 'escalation', model: MODEL, kind: 'decision',
        payload: { tool: 'submit_escalation', questions }, refs: [task.id], promptVersion: '', createdAt: now(),
      });
      for (const q of questions) {
        s.store.userRequests.insert({
          id: newId('ureq'), workspaceId: 'ws_a', agentRunId: run.id, taskId: task.id, kind: 'escalation', details: q.question,
          status: 'denied', createdAt: now(), optionsJson: { options: q.options, recommended: q.recommended, rationale: q.why },
        });
      }
      const svc = startEscalations(s.deps);
      services.push(svc);
      await svc.idle();
      expect(await runEscalation(s.deps, task.id), `${questions.length} question(s)`).toEqual([]);
      expect(s.requests.filter((r) => r.kind === 'escalate'), `${questions.length} question(s)`).toEqual([]);
    }
  });

  it('an escalation run the stop cut off does not count against escalation.maxPerTask: the task is escalated again', async () => {
    const s = setup(failOncePicker(), (c) => (c.escalation = { maxPerTask: 1 }));
    const task = addTask(s.store, { status: 'unverified' });
    s.store.agentRuns.insert({
      id: newId('arun'), workspaceId: 'ws_a', taskId: task.id, role: 'escalation', model: MODEL, token: 'tok_esc', status: 'running', startedAt: now(),
    });
    const svc = startEscalations(s.deps);
    services.push(svc);
    await resumeInterrupted(s.deps).done;
    await until(() => s.store.userRequests.list({ taskId: task.id }).length === 2);
    await svc.idle();
    expect(s.requests.filter((r) => r.kind === 'escalate')).toHaveLength(1);
    // The cap still holds for escalations that ran.
    expect(await runEscalation(s.deps, task.id)).toEqual([]);
  });
});
