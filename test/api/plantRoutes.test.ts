/**
 * Planted-defect audit routes (design 2026-11-26-review-signals-design.md §3.7): 202 with the batch, the
 * tree's list with no plant text, the detail with the text, tree-checked like every route under a node.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/api/routes.js';
import { listFeedback } from '../../src/core/feedback/events.js';
import type { Store } from '../../src/core/store/db.js';
import { plantWorld } from '../core/plants/fixture.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

async function setup() {
  const w = plantWorld(opened);
  w.config.user = { id: 'alice' };
  const app = createApp({ store: w.store, artifacts: w.artifacts, events: w.events, config: w.config, research: w.deps });
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, body === undefined ? { method } : { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
    return { status: res.status, body: (await res.json()) as any };
  };
  const task = await w.findingTask(w.child.id);
  return { ...w, call, task };
}

const until = async (cond: () => Promise<boolean>) => {
  for (let i = 0; i < 200 && !(await cond()); i++) await new Promise((r) => setTimeout(r, 5));
};

describe('plant routes', () => {
  it('ui follow-up (round 16): the catch-rate response carries the reviewer-audit miss rate of the same window, of the tree only', async () => {
    const t = await setup();
    const audit = (root: string, day: string, verdict: string) =>
      t.store.db
        .prepare(
          `INSERT INTO reviewer_audits (id, batch_id, workspace_id, root_workspace_id, task_id, task_type, started_by, status, verdict, pass_threshold,
             original_decision_id, original_model, original_score, created_at) VALUES (?, 'abat_1', ?, ?, 'tsk_1', 'news_scan', 'api', 'done', ?, 7, 'dec_1', '{}', 8, ?)`,
        )
        .run(`aud_${Math.random().toString(36).slice(2)}`, root, root, verdict, `${day}T10:00:00.000Z`);
    audit(t.root.id, '2026-11-02', 'miss');
    audit(t.root.id, '2026-11-03', 'agree');
    audit(t.root.id, '2026-11-03', 'invalid'); // not a valid audit: out of the rate
    audit(t.root.id, '2026-10-01', 'miss'); // outside the window
    audit(t.other.id, '2026-11-02', 'miss'); // another tree
    const rates = async (q: string) => (await t.call('GET', `/api/workspaces/${t.child.id}/plants/catch-rates${q}`)).body.auditMissRate;
    expect(await rates('?since=2026-11-01&until=2026-11-30')).toEqual({ rate: 0.5, n: 2 });
    expect(await rates('')).toEqual({ rate: 0.667, n: 3 });
    expect(await rates('?until=2000-01-01')).toEqual({ rate: null, n: 0 });
  });

  it('starts a batch (202), lists it without text, serves the detail with the text, and records who started it', async () => {
    const t = await setup();
    expect((await t.call('POST', `/api/workspaces/${t.root.id}/plants`, { n: 11 })).status).toBe(400);
    expect((await t.call('POST', `/api/workspaces/${t.root.id}/plants`, { n: 1, actor: 'mallory' })).status).toBe(400);
    const started = await t.call('POST', `/api/workspaces/${t.root.id}/plants`, { n: 1, itemTypes: ['finding'], mutators: ['figure'] });
    expect(started.status).toBe(202);
    expect(started.body.plants).toEqual([expect.objectContaining({ taskId: t.task.id, mutator: 'figure', actor: 'alice', trigger: 'api', status: 'queued' })]);
    expect(JSON.stringify(started.body)).not.toContain('$15');
    const plantId = started.body.plants[0].id as string;
    await until(async () => (await t.call('GET', `/api/workspaces/${t.child.id}/plants`)).body.summary.counts.running === 0);

    const list = await t.call('GET', `/api/workspaces/${t.child.id}/plants`);
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({ rootWorkspaceId: t.root.id, summary: { total: 1, counts: { missed: 1 }, week: { runsPerWeek: 4, maxCostUsdPerWeek: 1 } } });
    expect(list.body.rates).toMatchObject({ groupBy: 'model', groups: [expect.objectContaining({ key: 'codex/gpt-6.1-sol', n: 1, missed: 1, tooFew: true })] });
    expect(list.body.plants[0]).not.toHaveProperty('before');
    expect(list.body.plants[0]).not.toHaveProperty('after');
    expect(JSON.stringify(list.body)).not.toContain('$15');
    expect((await t.call('GET', `/api/workspaces/${t.root.id}/plants?groupBy=mutator`)).body.rates.groups[0]).toMatchObject({ key: 'figure', n: 1 });
    expect((await t.call('GET', `/api/workspaces/${t.root.id}/plants?groupBy=nope`)).status).toBe(400);
    // Council round 15: the Metrics page's catch-rate table, served for a window.
    const today = new Date().toISOString().slice(0, 10);
    const rates = await t.call('GET', `/api/workspaces/${t.child.id}/plants/catch-rates?since=${today}&until=${today}`);
    expect(rates.status).toBe(200);
    expect(rates.body).toMatchObject({ mutators: ['figure'], rows: [{ model: 'codex/gpt-6.1-sol', lens: 'single', all: { n: 1, missed: 1, rate: 0, tooFew: true }, byMutator: { figure: { n: 1 } } }] });
    expect((await t.call('GET', `/api/workspaces/${t.root.id}/plants/catch-rates?until=2000-01-01`)).body).toEqual({ rows: [], mutators: [], auditMissRate: { rate: null, n: 0 } });
    expect((await t.call('GET', `/api/workspaces/${t.root.id}/plants/catch-rates?since=yesterday`)).status).toBe(400);
    expect((await t.call('GET', `/api/workspaces/${t.other.id}/plants/catch-rates`)).body).toEqual({ rows: [], mutators: [], auditMissRate: { rate: null, n: 0 } });

    const detail = await t.call('GET', `/api/workspaces/${t.root.id}/plants/${plantId}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ id: plantId, before: '$10', after: '$15', verdict: 'missed', reviews: [expect.objectContaining({ verdict: 'missed', score: 9 })] });

    const event = listFeedback(t.store, { workspaceId: t.root.id }).find((e) => e.kind === 'user_action');
    expect(event).toMatchObject({ actor: 'alice', targetType: 'workspace', targetId: t.root.id, afterJson: { action: 'plants_start', plants: 1, n: 1, itemTypes: ['finding'], mutators: ['figure'] } });
  });

  it('is tree-checked: another tree sees nothing and an unknown plant is 404 with the same body', async () => {
    const t = await setup();
    const started = await t.call('POST', `/api/workspaces/${t.root.id}/plants`, { n: 1, itemTypes: ['finding'], mutators: ['figure'] });
    const plantId = started.body.plants[0].id as string;
    await until(async () => (await t.call('GET', `/api/workspaces/${t.root.id}/plants`)).body.summary.counts.running === 0);
    expect((await t.call('GET', `/api/workspaces/${t.other.id}/plants`)).body.plants).toEqual([]);
    const foreign = await t.call('GET', `/api/workspaces/${t.other.id}/plants/${plantId}`);
    const unknown = await t.call('GET', `/api/workspaces/${t.other.id}/plants/plnt_missing`);
    expect(foreign.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(foreign.body.error.replace(plantId, 'X')).toBe(unknown.body.error.replace('plnt_missing', 'X'));
    expect((await t.call('POST', `/api/workspaces/${t.other.id}/plants`, { taskIds: [t.task.id] })).status).toBe(400);
    expect((await t.call('GET', '/api/workspaces/ws_missing/plants')).status).toBe(404);
  });

  it('round 7: every free-text field of the detail is served redacted and cut, the issue\'s where and evidence too', async () => {
    const t = await setup();
    t.store.identities.insert({ id: 'idn_1', workspaceId: t.root.id, site: 'x.test', name: 'n', email: 'n@x.test', password: 'Zq9xK2mPw7Lr', createdAt: 'now' });
    t.state.plant = () => async (tc) =>
      void (await tc.call('submit_review', {
        score: 3, summary: 's',
        issues: [{ class: 'blocking', description: 'login Zq9xK2mPw7Lr shows $10', where: ['Zq9xK2mPw7Lr page'], evidence: [`page Zq9xK2mPw7Lr ${'x'.repeat(3000)}`] }],
      }));
    const started = await t.call('POST', `/api/workspaces/${t.root.id}/plants`, { n: 1, itemTypes: ['finding'], mutators: ['figure'] });
    const plantId = started.body.plants[0].id as string;
    await until(async () => (await t.call('GET', `/api/workspaces/${t.root.id}/plants`)).body.summary.counts.running === 0);
    // The stored review keeps what the reviewer sent (it is read by the plant's verdict only).
    const detail = await t.call('GET', `/api/workspaces/${t.root.id}/plants/${plantId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.reviews[0].issues).toHaveLength(1);
    expect(JSON.stringify(detail.body)).not.toContain('Zq9xK2mPw7Lr');
    const issue = detail.body.reviews[0].issues[0];
    expect(issue.where).toHaveLength(1);
    expect(issue.evidence[0].length).toBeLessThan(2010); // cut at 2000 characters, with a mark
  });
});
