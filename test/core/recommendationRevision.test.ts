/**
 * A revision that replaces a recommendation under a new title (`save_recommendation` with `replaces`) revises that
 * recommendation: the task ends with one current version, never the old one next to the new (overnight run, ISSUE-4).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { currentOutputsSection, runTaskWithReview } from '../../src/core/research/reviewLoop.js';
import { researchToolHandlers } from '../../src/core/research/tools.js';
import { scoringToolHandlers } from '../../src/core/scoring/priority.js';
import type { Store } from '../../src/core/store/db.js';
import { addTask, researchSetup, review } from './helpers/research.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

function setup() {
  const t = researchSetup(opened, { memoryDb: true, extraHandlers: () => ({ ...researchToolHandlers(), ...scoringToolHandlers() }) });
  t.store.workspaces.insert({ id: 'ws_a', name: 'Acme', sector: 'saas', createdAt: 'now' });
  t.store.findings.insert({
    id: 'fnd_1', workspaceId: 'ws_a', runId: 'rrun_0', taskId: 'tsk_earlier', subject: 'Acme', claim: 'Acme charges $20', criteria: {},
    evidence: [], status: 'verified', createdAt: 'now',
  });
  return t;
}

const synthesisTask = (t: ReturnType<typeof setup>) =>
  addTask(t.store, { type: 'synthesize_recommendations', phase: 'synthesis', brief: 'Recommend pricing moves' });

describe('a recommendation revised under a new title', () => {
  it('with replaces: one recommendation, revised in place, verified; the deliverable may name the old id as replaced', async () => {
    const t = setup();
    const task = synthesisTask(t);
    let first = '';
    let reviews = 0;
    t.state.pick = (r) => {
      if (r.kind === 'work') {
        return async (tools) => {
          const saved = await tools.call('save_recommendation', { title: 'C1. Paywall at the second look', summary: 'v1', finding_ids: ['fnd_1'], criteria: { upside: 3 } });
          first = (saved as { recommendationId: string }).recommendationId;
          await tools.call('submit_result', { recommendations: [first] });
        };
      }
      if (r.kind === 'revise') {
        return async (tools) => {
          const revised = await tools.call('save_recommendation', {
            title: 'C1. Paywall at Slot Packs and export', summary: 'v2', finding_ids: ['fnd_1'], criteria: { upside: 4 }, replaces: first,
          });
          const id = (revised as { recommendationId: string }).recommendationId;
          for (const m of r.prompt.matchAll(/^- \[(\w+)\]/gm)) await tools.call('respond_to_review', { issue_id: m[1], action: 'fix', reason: 'retitled' });
          await tools.call('submit_result', { recommendations: [id], superseded: `Old C1 ${first} replaced by ${id}` });
        };
      }
      reviews++;
      return reviews === 1 ? review(5, [{ class: 'blocking', description: 'C1 paywall is in the wrong place' }]) : review(9);
    };
    expect((await runTaskWithReview(task, t.deps)).status).toBe('verified');
    const recs = t.store.recommendations.list({ workspaceId: 'ws_a' });
    expect(recs).toHaveLength(1);
    expect(recs[0]).toMatchObject({ id: first, title: 'C1. Paywall at Slot Packs and export', summary: 'v2', status: 'verified', taskRound: 2 });
  });

  it('replaces must name a recommendation this task saved', async () => {
    const t = setup();
    const other = synthesisTask(t);
    const task = synthesisTask(t);
    const errors: string[] = [];
    let foreign = '';
    t.state.pick = (r) => {
      if (r.kind === 'review') return review(9);
      if (r.task?.id === other.id) {
        return async (tools) => {
          const saved = await tools.call('save_recommendation', { title: 'Other task', summary: 's', finding_ids: ['fnd_1'], criteria: {} });
          foreign = (saved as { recommendationId: string }).recommendationId;
          await tools.call('submit_result', { recommendations: [foreign] });
        };
      }
      return async (tools) => {
        for (const replaces of [foreign, 'rec_01M8RB15NJZFD2C2MX50JZ6XQS']) {
          try {
            await tools.call('save_recommendation', { title: 'Mine', summary: 's', finding_ids: ['fnd_1'], criteria: {}, replaces });
          } catch (e) {
            errors.push((e as Error).message);
          }
        }
        await tools.call('submit_result', { recommendations: [] });
      };
    };
    await runTaskWithReview(other, t.deps);
    await runTaskWithReview(task, t.deps);
    expect(errors).toHaveLength(2);
    for (const e of errors) expect(e).toMatch(/replaces .*not a recommendation this task saved/);
    expect(t.store.recommendations.list({ workspaceId: 'ws_a' }).map((r) => r.title)).toEqual(['Other task']);
  });

  it('replaces cannot rename a recommendation onto the title of another of the task (council round 1, I)', async () => {
    const t = setup();
    const task = synthesisTask(t);
    let error = '';
    t.state.pick = (r) =>
      r.kind === 'review'
        ? review(9)
        : async (tools) => {
            const save = (title: string, extra: Record<string, unknown> = {}) =>
              tools.call('save_recommendation', { title, summary: 's', finding_ids: ['fnd_1'], criteria: {}, ...extra }) as Promise<{ recommendationId: string }>;
            const alpha = await save('Alpha');
            await save('Beta');
            try {
              await save('  beta ', { replaces: alpha.recommendationId });
            } catch (e) {
              error = (e as Error).message;
            }
            await tools.call('submit_result', { recommendations: [alpha.recommendationId] });
          };
    await runTaskWithReview(task, t.deps);
    expect(error).toMatch(/title '  beta ' is already recommendation rec_\w+ of this task/);
    expect(t.store.recommendations.list({ workspaceId: 'ws_a' }).map((r) => r.title).sort()).toEqual(['Alpha', 'Beta']);
  });

  it('submit_result names earlier outputs a deliverable keeps only by naming them; a worker that drops the note keeps one version (J)', async () => {
    const t = setup();
    const task = synthesisTask(t);
    let first = '';
    let reviews = 0;
    const answers: Array<Record<string, unknown>> = [];
    t.state.pick = (r) => {
      if (r.kind === 'work') {
        return async (tools) => {
          first = ((await tools.call('save_recommendation', { title: 'C1. Paywall at the second look', summary: 'v1', finding_ids: ['fnd_1'], criteria: {} })) as { recommendationId: string }).recommendationId;
          answers.push((await tools.call('submit_result', { recommendations: [first] })) as Record<string, unknown>);
        };
      }
      if (r.kind === 'revise') {
        return async (tools) => {
          const id = ((await tools.call('save_recommendation', { title: 'C1. Paywall at Slot Packs', summary: 'v2', finding_ids: ['fnd_1'], criteria: {} })) as { recommendationId: string }).recommendationId;
          for (const m of r.prompt.matchAll(/^- \[(\w+)\]/gm)) await tools.call('respond_to_review', { issue_id: m[1], action: 'fix', reason: 'retitled' });
          const answer = (await tools.call('submit_result', { recommendations: [id], superseded: `Old C1 ${first} replaced by ${id}` })) as Record<string, unknown>;
          answers.push(answer);
          if ((answer.kept_by_citation as string[] | undefined)?.includes(first)) await tools.call('submit_result', { recommendations: [id] });
        };
      }
      reviews++;
      return reviews === 1 ? review(5, [{ class: 'blocking', description: 'C1 paywall is in the wrong place' }]) : review(9);
    };
    expect((await runTaskWithReview(task, t.deps)).status).toBe('verified');
    expect(answers[0]).toEqual({ accepted: true });
    expect(answers[1]).toMatchObject({ accepted: true, kept_by_citation: [first] });
    const verified = t.store.recommendations.list({ workspaceId: 'ws_a' }).filter((x) => x.status === 'verified');
    expect(verified.map((x) => x.title)).toEqual(['C1. Paywall at Slot Packs']);
  });

  it('the revision prompt says a mention keeps an output and names replaces', async () => {
    const t = setup();
    const task = synthesisTask(t);
    t.store.recommendations.insert({
      id: 'rec_01M8RB15NJZFD2C2MX50JZ6XQS', workspaceId: 'ws_a', title: 'C1', summary: 's', criteria: {}, findingIds: ['fnd_1'], personaFeedback: [],
      priority: 1, createdAt: 'now', taskId: task.id, taskRound: 1, status: 'pending',
    });
    const section = currentOutputsSection(t.deps, t.store.tasks.update(task.id, { round: 2, submittedRound: 1 }));
    expect(section).toMatch(/even in a note that it was replaced/);
    expect(section).toMatch(/`replaces`/);
  });
});
