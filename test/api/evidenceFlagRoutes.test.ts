import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/api/routes.js';
import { flagRepo, flagServesUpload, updateFlag } from '../../src/core/evidenceFlags/store.js';
import { flowRepos } from '../../src/core/flows/repos.js';
import { sweepEvidenceFlags } from '../../src/core/evidenceFlags/sweep.js';
import { listFeedback } from '../../src/core/feedback/events.js';
import type { ToolClient } from '../../src/core/harness/adapter.js';
import { tryLockPipeline } from '../../src/core/research/lock.js';
import { researchToolHandlers } from '../../src/core/research/tools.js';
import { scoringToolHandlers } from '../../src/core/scoring/priority.js';
import type { Store } from '../../src/core/store/db.js';
import { knowledgeRepos, newId } from '../../src/core/store/repos.js';
import { createWorkspace } from '../../src/core/workspace/tree.js';
import { researchSetup, review, tick } from '../core/helpers/research.js';
import { artifact, competitor, finding, flow, recommendation, replaceFinding, task, tree, whatChanged } from '../core/evidenceFlags/fixtures.js';

const opened: Store[] = [];
const releases: Array<() => void> = [];
afterEach(() => {
  for (const r of releases.splice(0)) r();
  for (const s of opened.splice(0)) s.close();
});

function setup() {
  const t = researchSetup(opened, {
    config: (c) => void (c.user = { id: 'alice' }),
    extraHandlers: () => ({ ...researchToolHandlers(), ...scoringToolHandlers() }),
  });
  t.deps.phaseRunners = { persona_panel: async () => {}, scoring: async () => {} };
  const app = createApp({ store: t.store, artifacts: t.artifacts, events: t.events, config: t.config, research: t.deps });
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const { root, child } = tree(t.store);
  const f = finding(t.store, child);
  const rec = recommendation(t.store, child, [f.id], { title: 'Lower the Pro price' });
  const g = replaceFinding(t.store, f);
  const [flag] = sweepEvidenceFlags(t.store, t.config, root).created;
  return { ...t, call, root, child, f, g, rec, flag: flag! };
}

describe('GET /api/workspaces/:id/evidence-flags', () => {
  it("lists the node's flags with their chains, each link with a served label, filtered by status, item type and item", async () => {
    const s = setup();
    const base = `/api/workspaces/${s.child}/evidence-flags`;
    const res = await s.call('GET', base);
    expect(res.status).toBe(200);
    expect(res.body.flags).toHaveLength(1);
    const [flag] = res.body.flags;
    expect(flag).toMatchObject({ id: s.flag.id, itemType: 'recommendation', itemId: s.rec.id, cause: 'fact_replaced', action: 'resynthesize', status: 'open' });
    expect(flag.chain.map((l: { label: string }) => l.label)).toEqual(['Acme Pro: Acme Pro costs $10 a month', 'Lower the Pro price']);
    expect(flag.chain[0].refLabel).toBe('Acme Pro: Acme Pro costs $12 a month');

    expect((await s.call('GET', `${base}?status=dismissed`)).body.flags).toEqual([]);
    expect((await s.call('GET', `${base}?itemType=persona`)).body.flags).toEqual([]);
    expect((await s.call('GET', `${base}?itemId=${s.rec.id}`)).body.flags).toHaveLength(1);
    // Another node of the tree lists its own flags only.
    expect((await s.call('GET', `/api/workspaces/${s.root}/evidence-flags`)).body.flags).toEqual([]);
    expect((await s.call('GET', `${base}?status=nope`)).status).toBe(400);
    expect((await s.call('GET', '/api/workspaces/ws_nope/evidence-flags')).status).toBe(404);
  });

  it('serves a flow\'s flags to every node whose ranking shows the flow, never to another tree (council round 5, ui/F8)', async () => {
    const s = setup();
    const sibling = createWorkspace(s.store, { name: 'Acme US', sector: 'saas', parentWorkspaceId: s.root });
    const other = tree(s.store, 'Initech');
    // The root walked a competitor's flow; the child follows the same competitor, the sibling does not.
    const a = artifact(s.store, s.root);
    const b = artifact(s.store, s.root);
    const fl = flow(s.store, s.root, s.root, [a.id]);
    competitor(s.store, s.child, [], { entityId: fl.subjectEntityId });
    whatChanged(s.store, s.root, [{ prev: a.id, next: b.id }]);
    const [flowFlag] = sweepEvidenceFlags(s.store, s.config, s.root).created.filter((x) => x.itemType === 'flow');
    expect(flowFlag).toMatchObject({ workspaceId: s.root, itemId: fl.id });
    const ids = async (ws: string, q = '') => ((await s.call('GET', `/api/workspaces/${ws}/evidence-flags${q}`)).body.flags as Array<{ id: string }>).map((x) => x.id);
    expect(await ids(s.root)).toEqual([flowFlag!.id]);
    expect((await ids(s.child)).sort()).toEqual([s.flag.id, flowFlag!.id].sort());
    expect(await ids(s.child, '?itemType=flow')).toEqual([flowFlag!.id]);
    expect(await ids(s.child, '?itemType=recommendation')).toEqual([s.flag.id]);
    expect(await ids(s.child, `?itemId=${fl.id}`)).toEqual([flowFlag!.id]);
    expect(await ids(sibling.id)).toEqual([]);
    expect(await ids(other.child)).toEqual([]);
    // The child can act on it: "still holds" from the child's page.
    expect((await s.call('POST', `/api/workspaces/${s.child}/evidence-flags/${flowFlag!.id}/dismiss`, {})).status).toBe(200);
  });

  it('serves a link to private research withheld', async () => {
    const s = setup();
    const own = task(s.store, s.root, { type: 'own_stakeholders', phase: 'stakeholders', status: 'running' });
    const a = artifact(s.store, s.root, { kind: 'page_snapshot', title: 'Board minutes' });
    knowledgeRepos(s.store).artifactCaptures.insert({ id: newId('cap'), artifactId: a.id, workspaceId: s.root, taskId: own.id, capturedAt: new Date().toISOString() });
    competitor(s.store, s.root, [a.id]);
    whatChanged(s.store, s.root, [{ prev: a.id, next: artifact(s.store, s.root).id }]);
    sweepEvidenceFlags(s.store, s.config, s.root);
    const res = await s.call('GET', `/api/workspaces/${s.root}/evidence-flags`);
    expect(res.body.flags[0].chain[0]).toMatchObject({ withheld: true, label: 'withheld' });
    expect(JSON.stringify(res.body)).not.toContain('Board minutes');
  });
});

describe('POST …/evidence-flags/:flagId/dismiss', () => {
  it('closes the flag with the configured actor and the reason', async () => {
    const s = setup();
    const res = await s.call('POST', `/api/workspaces/${s.child}/evidence-flags/${s.flag.id}/dismiss`, { reason: 'still right' });
    expect(res.status).toBe(200);
    expect(res.body.flag).toMatchObject({ status: 'dismissed', resolution: 'held', actor: 'alice' });
    expect(listFeedback(s.store, { kind: 'evidence_flag_dismiss' })[0]).toMatchObject({ actor: 'alice', reason: 'still right' });
    expect((await s.call('POST', `/api/workspaces/${s.child}/evidence-flags/${s.flag.id}/dismiss`, {})).status).toBe(409);
  });

  it('answers a flag of another tree, or an unknown flag, as not found', async () => {
    const s = setup();
    const other = tree(s.store, 'Bolt');
    for (const path of [`/api/workspaces/${other.root}/evidence-flags/${s.flag.id}/dismiss`, `/api/workspaces/${s.child}/evidence-flags/evf_nope/dismiss`]) {
      const res = await s.call('POST', path, {});
      expect(res.status).toBe(404);
    }
    expect(flagRepo(s.store).get(s.flag.id)!.status).toBe('open');
    expect((await s.call('POST', `/api/workspaces/${other.root}/evidence-flags/${s.flag.id}/resynthesize`, {})).status).toBe(404);
  });
});

describe('POST …/evidence-flags/:flagId/resynthesize', () => {
  it('queues the task (202 with the pipeline and the task), and answers 409 while research runs', async () => {
    const s = setup();
    const release = tryLockPipeline(s.store, s.child)!;
    const busy = await s.call('POST', `/api/workspaces/${s.child}/evidence-flags/${s.flag.id}/resynthesize`, {});
    expect(busy.status).toBe(409);
    expect(busy.body.error).toMatch(/research/);
    release();

    s.state.pick = (req) => {
      if (req.kind === 'work') {
        return async (t: ToolClient) => {
          await t.call('save_recommendation', { title: 'Lower the Pro price', summary: 'Price Pro below Acme to win switchers.', finding_ids: [s.g.id] });
          await t.call('submit_result', { summary: 'saved again' });
        };
      }
      return req.kind === 'review' ? review(10) : undefined;
    };
    const res = await s.call('POST', `/api/workspaces/${s.child}/evidence-flags/${s.flag.id}/resynthesize`, { reason: 'price moved' });
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ pipelineId: expect.stringMatching(/^pipe_/), taskId: expect.stringMatching(/^tsk_/) });
    expect(listFeedback(s.store, { kind: 'evidence_flag_resynthesize' })[0]).toMatchObject({ actor: 'alice', reason: 'price moved' });
    const listed = (await s.call('GET', `/api/workspaces/${s.child}/evidence-flags?itemId=${s.rec.id}`)).body.flags[0];
    // The task's research run comes with it, so the page can link to that task.
    expect(listed).toMatchObject({ status: 'queued', taskId: res.body.taskId, task: { id: res.body.taskId, runId: s.store.tasks.get(res.body.taskId)!.runId } });
    for (let i = 0; i < 100 && s.store.pipelines.get(res.body.pipelineId)!.status === 'running'; i++) await tick();
    expect(s.store.tasks.get(res.body.taskId)!.status).toBe('verified');
  });
});

describe('the node a flag\'s task runs in', () => {
  it('is served with the task: a re-check of a parent\'s fact runs in the parent', async () => {
    const s = setup();
    const t = task(s.store, s.root, { status: 'running' });
    updateFlag(s.store, s.flag.id, { status: 'queued', taskId: t.id });
    const listed = (await s.call('GET', `/api/workspaces/${s.child}/evidence-flags`)).body.flags[0];
    expect(listed.task).toMatchObject({ id: t.id, runId: t.runId, workspaceId: s.root });
  });
});

describe('what a flag\'s task saved (task.saved)', () => {
  it('after a re-synthesis: the recommendation the task saved, never the old one, and none once it is superseded', async () => {
    const s = setup();
    s.state.pick = (req) => {
      if (req.kind === 'work') {
        return async (t: ToolClient) => {
          await t.call('save_recommendation', { title: 'Bundle Pro with onboarding', summary: 'Sell onboarding help with Pro instead of cutting the price.', finding_ids: [s.g.id] });
          await t.call('submit_result', { summary: 'revised' });
        };
      }
      return req.kind === 'review' ? review(10) : undefined;
    };
    const res = await s.call('POST', `/api/workspaces/${s.child}/evidence-flags/${s.flag.id}/resynthesize`, {});
    expect(res.status).toBe(202);
    for (let i = 0; i < 100 && s.store.pipelines.get(res.body.pipelineId)!.status === 'running'; i++) await tick();
    const saved = s.store.recommendations.list({ taskId: res.body.taskId });
    expect(saved).toHaveLength(1);
    const get = async () => (await s.call('GET', `/api/workspaces/${s.child}/evidence-flags?itemId=${s.rec.id}`)).body.flags[0];
    expect(await get()).toMatchObject({ task: { id: res.body.taskId, status: 'verified', saved: [saved[0]!.id] } });
    expect((await get()).task.saved).not.toContain(s.rec.id);
    s.store.recommendations.update(saved[0]!.id, { status: 'superseded' });
    expect((await get()).task.saved).toEqual([]);
  });

  it('after a re-walk: the newer versions of the flow the task saved, never the flagged flow itself', async () => {
    const s = setup();
    const a = artifact(s.store, s.child);
    const b = artifact(s.store, s.child);
    const fl = flow(s.store, s.child, s.root, [a.id]);
    whatChanged(s.store, s.child, [{ prev: a.id, next: b.id }]);
    const [flag] = sweepEvidenceFlags(s.store, s.config, s.root).created.filter((f) => f.itemId === fl.id);
    const t = task(s.store, s.child, { type: 'flow_walkthrough', phase: 'deep_dives' });
    const r = flowRepos(s.store);
    // The flagged flow carries the task too (as a confirmation leaves it), and the task saved a newer version.
    r.flows.update(fl.id, { taskId: t.id });
    const v2 = r.flows.insert({ ...fl, id: newId('flw'), version: 2, replacesId: fl.id, lifecycle: 'current', taskId: t.id, stepsHash: 'hash2' });
    updateFlag(s.store, flag!.id, { status: 'resolved', resolution: 'revised', taskId: t.id });
    const listed = (await s.call('GET', `/api/workspaces/${s.child}/evidence-flags?itemId=${fl.id}`)).body.flags[0];
    expect(listed.task).toMatchObject({ id: t.id, saved: [v2.id] });
    // Round 17, gemini/G4: a version that is superseded (an abandoned attempt's candidate) is not what the task saved.
    r.flows.update(v2.id, { status: 'superseded' });
    expect((await s.call('GET', `/api/workspaces/${s.child}/evidence-flags?itemId=${fl.id}`)).body.flags[0].task.saved).toEqual([]);
  });
});

/**
 * Council round 16, privacy/F26 (reasserted): a stored chain from before direction C2 can still name an artifact of
 * another tree. That id is unknown for every question, the upload bit too: a foreign upload and an unknown id give the
 * same response and the same stored bit.
 */
describe('round 16: a foreign artifact in a stored chain is an unknown id for the upload bit (privacy/F26)', () => {
  it('GET serves a flag naming a foreign upload exactly as one naming an unknown id, and stores the same bit', async () => {
    const s = setup();
    const c = competitor(s.store, s.child, []);
    const a = artifact(s.store, s.child);
    const foreign = artifact(s.store, tree(s.store, 'Bolt').root, { uploadDerived: true, title: 'Bolt board deck' });
    const unknown = 'art_unknown0000000000000000';
    // One timestamp for both rows: the comparison below is of the whole served flag (acceptance/F17).
    const createdAt = new Date().toISOString();
    const stored = (x: string) =>
      flagRepo(s.store).insert({
        id: newId('evf'), rootWorkspaceId: s.root, workspaceId: s.child, itemType: 'competitor', itemId: c.id, citedId: a.id, cause: 'screenshot_changed', causeKey: `k:${x}`,
        chain: [{ kind: 'artifact', id: a.id, change: 'new_capture', ref: x }, { kind: 'artifact', id: x, change: 'cites' }, { kind: 'competitor', id: c.id, change: 'cites' }],
        action: 'resynthesize', status: 'open', uploadDerived: false, createdAt,
      });
    const fx = stored(foreign.id);
    const fu = stored(unknown);
    const res = await s.call('GET', `/api/workspaces/${s.child}/evidence-flags?itemId=${c.id}`);
    expect(res.status).toBe(200);
    const shown = (id: string, x: string) => {
      const f = (res.body.flags as Array<Record<string, unknown>>).find((y) => y.id === id)!;
      return JSON.parse(JSON.stringify(f).replaceAll(id, 'FLAG').replaceAll(x, 'X').replaceAll(`k:${x}`, 'K'));
    };
    expect(shown(fx.id, foreign.id)).toEqual(shown(fu.id, unknown));
    expect(shown(fx.id, foreign.id).uploadDerived).toBe(false);
    expect(flagRepo(s.store).get(fx.id)!.uploadDerived).toBe(flagRepo(s.store).get(fu.id)!.uploadDerived);
    expect(flagRepo(s.store).get(fx.id)!.uploadDerived).toBe(false);
  });
});

/**
 * Council round 17, correctness/F26 (reasserted): a flag swept before direction C2 could store a true upload bit set
 * only by a foreign link. The bit is recomputed with the tree check: such a flag is served (and stored) exactly as the
 * same flag naming an unknown id, as the sweep stored it (false). A stored true that an unknown id may have set (an
 * upload pruned since) stays.
 */
describe('round 17: a sticky upload bit only a foreign link set is not trusted (correctness/F26)', () => {
  const setupFlags = () => {
    const s = setup();
    const c = competitor(s.store, s.child, []);
    const a = artifact(s.store, s.child);
    const foreign = artifact(s.store, tree(s.store, 'Bolt').root, { uploadDerived: true, title: 'Bolt board deck' });
    const unknown = 'art_unknown0000000000000000';
    const createdAt = new Date().toISOString();
    const stored = (x: string, uploadDerived: boolean, also: string = x) =>
      flagRepo(s.store).insert({
        id: newId('evf'), rootWorkspaceId: s.root, workspaceId: s.child, itemType: 'competitor', itemId: c.id, citedId: a.id, cause: 'screenshot_changed', causeKey: `k:${x}:${also}:${uploadDerived}`,
        chain: [{ kind: 'artifact', id: a.id, change: 'new_capture', ref: x }, { kind: 'artifact', id: also, change: 'cites' }, { kind: 'competitor', id: c.id, change: 'cites' }],
        action: 'resynthesize', status: 'open', uploadDerived, createdAt,
      });
    return { s, c, foreign, unknown, stored };
  };

  it('a legacy flag whose true bit a foreign upload set is served and stored like the unknown-id control', async () => {
    const { s, c, foreign, unknown, stored } = setupFlags();
    const fx = stored(foreign.id, true); // what a sweep before C2 stored
    const fu = stored(unknown, false); // what the sweep stores for an unknown id
    const res = await s.call('GET', `/api/workspaces/${s.child}/evidence-flags?itemId=${c.id}`);
    const servedOf = (id: string) => (res.body.flags as Array<{ id: string; uploadDerived: boolean }>).find((f) => f.id === id)!;
    expect(servedOf(fx.id).uploadDerived).toBe(false);
    expect(servedOf(fu.id).uploadDerived).toBe(false);
    expect(flagRepo(s.store).get(fx.id)!.uploadDerived).toBe(false);
    expect(flagServesUpload(s.store, fx, (id) => id === foreign.id)).toBe(false); // whatever the exclusion says of the foreign id
  });

  it('a stored true bit that an unknown (pruned) id may have set stays true, also beside a foreign link', async () => {
    const { s, c, foreign, unknown, stored } = setupFlags();
    const fu = stored(foreign.id, true, unknown);
    const res = await s.call('GET', `/api/workspaces/${s.child}/evidence-flags?itemId=${c.id}`);
    expect((res.body.flags as Array<{ id: string; uploadDerived: boolean }>).find((f) => f.id === fu.id)!.uploadDerived).toBe(true);
    expect(flagRepo(s.store).get(fu.id)!.uploadDerived).toBe(true);
  });
});
