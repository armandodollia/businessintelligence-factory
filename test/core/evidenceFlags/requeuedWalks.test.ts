/**
 * Council round 12: what a walk did before its task went back to the queue is abandoned. A requeue runs the task's
 * round again from the start and clears its staged confirmations, so only the `save_flow` records of the attempt that
 * ended (the retry) are in effect when the task verifies:
 * - correctness/F24: a Walk again flag resolves `kept` only from a confirmation in effect, never from the abandoned
 *   attempt's record;
 * - correctness/F2: the sweep reads only the in-effect record's screenshots, and the retry's replayed call (a
 *   duplicate) records its own screenshots.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { servedChain } from '../../../src/core/evidenceFlags/chain.js';
import { resolveOnTaskEnd } from '../../../src/core/evidenceFlags/resynth.js';
import { flagRepo, updateFlag } from '../../../src/core/evidenceFlags/store.js';
import { sweepEvidenceFlags } from '../../../src/core/evidenceFlags/sweep.js';
import { flowRepos } from '../../../src/core/flows/repos.js';
import { flowToolHandlers } from '../../../src/core/flows/tools.js';
import type { RunContext } from '../../../src/core/harness/tokens.js';
import { applyTaskStatus, requeueTask } from '../../../src/core/research/outputs.js';
import type { Store } from '../../../src/core/store/db.js';
import { newId } from '../../../src/core/store/repos.js';
import type { Artifact, Task } from '../../../src/core/types.js';
import { addTask, researchSetup } from '../helpers/research.js';
import { artifact, tree, whatChanged } from './fixtures.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

const STEPS = ['Open the sign-up page', 'Fill the form'];

function world() {
  const t = researchSetup(opened, { extraHandlers: () => flowToolHandlers() });
  const { root, child } = tree(t.store);
  const add = () => addTask(t.store, { workspaceId: root, type: 'flow_walkthrough', status: 'running' });
  /** A new worker run of the task (a row, so a later run of the task finds its calls). */
  const runOf = (taskId: string): RunContext => {
    const id = newId('arun');
    t.store.agentRuns.insert({ id, workspaceId: root, taskId, role: 'worker', model: { provider: 'claude', model: 'sonnet' }, token: id, status: 'running', startedAt: new Date().toISOString() });
    return { agentRunId: id, workspaceId: root, role: 'worker', model: { provider: 'claude', model: 'sonnet' }, promptVersion: 'pv', taskId };
  };
  const call = (shot: Artifact, extra: Record<string, unknown> = {}) => ({
    subject: { kind: 'company', name: 'Acme' }, flow_type_key: 'sign_up', variant: 'Email', primary: true, name: 'Sign up', goal: 'Create an account', reached_goal: true,
    steps: STEPS.map((action, i) => ({ action, observation: 'seen', ...(i === 0 ? { artifact_id: shot.id } : {}) })),
    ...extra,
  });
  const save = async (ctx: RunContext, shot: Artifact, extra: Record<string, unknown> = {}) =>
    (await t.handle(ctx, 'save_flow', call(shot, extra))) as { ok: boolean; data: { relation?: string; duplicate?: boolean; flow: { id: string } } };
  const verify = (x: Task) => {
    const now = t.store.tasks.get(x.id)!;
    t.store.transaction(() => applyTaskStatus(t.store, t.store.tasks.update(x.id, { status: 'verified', submittedRound: now.round }), 'verified'));
    return resolveOnTaskEnd(t.store, x.id);
  };
  /** A screenshot with new bytes, or with the bytes of `like` (another capture of the same page, kept on the child node). */
  const shot = (like?: Artifact) => (like ? artifact(t.store, child, { sha256: like.sha256 }) : artifact(t.store, root));
  /** The version: the owner's walk, verified, with its step 1 screenshot. */
  const version = async () => {
    const a = shot();
    const owner = add();
    const saved = await save(runOf(owner.id), a);
    verify(owner);
    return { a, flowId: saved.data.flow.id };
  };
  /** Walk `w` confirms in a first attempt, is requeued, and runs again. */
  const requeued = async (w: Task, first: Artifact) => {
    expect((await save(runOf(w.id), first)).data.relation).toBe('confirmed');
    requeueTask(t.store, w);
    t.store.tasks.update(w.id, { status: 'running' });
  };
  const flowSaves = (taskId: string) =>
    t.store.agentRuns.list({ taskId }).flatMap((r) => t.store.decisions.list({ agentRunId: r.id })).filter((d) => (d.payload as { tool?: string }).tool === 'save_flow');
  return { t, root, add, runOf, save, verify, shot, version, requeued, flowSaves };
}

describe('round 12: a Walk again flag resolves only from a confirmation in effect (correctness/F24)', () => {
  /** The version, a scheduler capture of its step 1 with new bytes, the Walk again flag queued on walk `w`. */
  async function flagged(w: ReturnType<typeof world>) {
    const { t, root, add, shot, version } = w;
    const v = await version();
    whatChanged(t.store, root, [{ prev: v.a.id, next: shot().id }]);
    const [flag] = sweepEvidenceFlags(t.store, t.config, root).created;
    expect(flag).toMatchObject({ itemId: v.flowId, action: 'rewalk' });
    const walk = add();
    updateFlag(t.store, flag!.id, { status: 'queued', taskId: walk.id });
    return { ...v, flag: flag!, walk };
  }

  it('the probe: the abandoned attempt confirmed, the retry did not; the flag opens again', async () => {
    const w = world();
    const { flag, walk } = await flagged(w);
    await w.requeued(walk, w.shot());
    // The retry walks another variant: the version is not confirmed by the attempt that ends.
    await w.save(w.runOf(walk.id), w.shot(), { variant: 'Google', primary: false });
    w.verify(walk);
    expect(flagRepo(w.t.store).get(flag.id)).toMatchObject({ status: 'open', taskId: walk.id });
    expect(flagRepo(w.t.store).get(flag.id)!.resolution).toBeUndefined();
  });

  it('the retry confirmed again (a duplicate of the abandoned call): kept, and the confirmation counts once', async () => {
    const w = world();
    const { flag, walk, flowId } = await flagged(w);
    await w.requeued(walk, w.shot());
    expect((await w.save(w.runOf(walk.id), w.shot())).data).toMatchObject({ duplicate: true, relation: 'confirmed' });
    w.verify(walk);
    expect(flagRepo(w.t.store).get(flag.id)).toMatchObject({ status: 'resolved', resolution: 'kept' });
    expect(flowRepos(w.t.store).flows.get(flowId)!.confirmCount).toBe(1);
  });
});

describe('round 12: only the screenshots of the save in effect are checked captures (correctness/F2)', () => {
  it('the probe: the abandoned attempt took B, the retry (a duplicate) took the version\'s bytes; nothing is flagged', async () => {
    const w = world();
    const { a, flowId } = await w.version();
    const walk = w.add();
    const b = w.shot();
    await w.requeued(walk, b);
    const again = w.shot(a);
    expect((await w.save(w.runOf(walk.id), again)).data).toMatchObject({ duplicate: true });
    w.verify(walk);
    expect(sweepEvidenceFlags(w.t.store, w.t.config, w.root).created).toEqual([]);
    expect(flagRepo(w.t.store).list({ itemId: flowId })).toEqual([]);
  });

  it("the duplicate records the retry's screenshots: the retry took C, so C is flagged and B is not", async () => {
    const w = world();
    const { a, flowId } = await w.version();
    const walk = w.add();
    const [b, c] = [w.shot(), w.shot()];
    await w.requeued(walk, b);
    await w.save(w.runOf(walk.id), c);
    const [abandoned, retry] = w.flowSaves(walk.id);
    expect((retry!.payload as { stepArtifacts: unknown }).stepArtifacts).toEqual([{ seq: 1, artifactId: c.id }]);
    expect(retry!.refs).toEqual([flowId, c.id, walk.id]);
    w.verify(walk);
    const created = sweepEvidenceFlags(w.t.store, w.t.config, w.root).created;
    expect(created.map((f) => [f.itemId, f.citedId, f.replacementId, f.causeKey])).toEqual([[flowId, a.id, c.id, `${retry!.id}:${c.id}`]]);
    expect(abandoned!.id).not.toBe(retry!.id);
  });

  it("an experiment arm's confirmation is never in effect (its ending clears it): its screenshot is not a checked capture", async () => {
    const w = world();
    await w.version();
    const arm = w.add();
    w.t.store.db.prepare('UPDATE tasks SET experiment_id = ?, arm = ? WHERE id = ?').run('exp_1', 'b', arm.id);
    await w.save(w.runOf(arm.id), w.shot());
    w.t.store.tasks.update(arm.id, { status: 'verified' });
    expect(sweepEvidenceFlags(w.t.store, w.t.config, w.root).created).toEqual([]);
  });

  it('a duplicate within one attempt records nothing new', async () => {
    const w = world();
    await w.version();
    const walk = w.add();
    await w.save(w.runOf(walk.id), w.shot());
    expect((await w.save(w.runOf(walk.id), w.shot())).data).toMatchObject({ duplicate: true });
    // After a requeue, the retry's replay is recorded once; a second replay in the retry finds it.
    requeueTask(w.t.store, walk);
    w.t.store.tasks.update(walk.id, { status: 'running' });
    await w.save(w.runOf(walk.id), w.shot());
    await w.save(w.runOf(walk.id), w.shot());
    expect(w.flowSaves(walk.id)).toHaveLength(2);
  });
});

/**
 * Council round 13, correctness/F24 and F2: a retry's replay matched the abandoned record by subject, type, variant and
 * steps only. The abandoned attempt confirmed v1; another task then replaced v1 with v2; the retry, with the same
 * steps, confirmed v2. The replay picked the v1 record: it staged nothing, copied the v1 confirmation (closing v1's
 * Walk again flag as kept) and recorded the retry's screenshot against v1. A replay now matches the relation and the
 * target version as well, and a copy keeps a confirmation only when this attempt has it in place.
 */
describe('round 13: a retry replays only the same relation to the same version (correctness/F24, F2)', () => {
  /** v1 flagged, the walk's first attempt confirmed v1, the walk requeued, then v1 replaced by v2 (same steps, step 1 screenshot `d`). */
  async function replacedMeanwhile(w: ReturnType<typeof world>) {
    const { t, root, add, runOf, save, verify, shot, version, requeued } = w;
    const v1 = await version();
    whatChanged(t.store, root, [{ prev: v1.a.id, next: shot().id }]);
    const [flag] = sweepEvidenceFlags(t.store, t.config, root).created;
    const walk = add();
    updateFlag(t.store, flag!.id, { status: 'queued', taskId: walk.id });
    await requeued(walk, shot()); // the first attempt confirms v1 (no relation: same steps)
    const d = shot();
    const replacer = add();
    // The same steps walked again (another page behind them): the replacing version has the walk's steps hash.
    const replaced = await save(runOf(replacer.id), d, { relation: { replaces: v1.flowId }, name: 'Sign up (new form)' });
    expect(replaced.data.relation).toBe('replaced');
    verify(replacer);
    const v2 = replaced.data.flow.id;
    expect(flowRepos(t.store).flows.get(v2)!.lifecycle).toBe('current');
    expect(flowRepos(t.store).flows.get(v1.flowId)!.lifecycle).toBe('replaced');
    return { v1: v1.flowId, v2, d, flag: flag!, walk };
  }

  it('the probe: the retry confirms v2; v2 gets the confirmation, no v1 confirmation is copied, the v1 flag is not kept', async () => {
    const w = world();
    const { v1, v2, flag, walk } = await replacedMeanwhile(w);
    const c = w.shot();
    const retry = await w.save(w.runOf(walk.id), c, { relation: { confirms: v2 } });
    expect(retry.data).toMatchObject({ relation: 'confirmed', flow: { id: v2 } });
    expect(retry.data.duplicate).toBeUndefined();
    w.verify(walk);
    expect(flowRepos(w.t.store).flows.get(v2)!.confirmCount).toBe(1);
    const [, again, ...rest] = w.flowSaves(walk.id);
    expect(rest).toEqual([]);
    expect(again!.payload).toMatchObject({ flowId: v2, result: { relation: 'confirmed' }, stepArtifacts: [{ seq: 1, artifactId: c.id }] });
    expect(flagRepo(w.t.store).get(flag.id)!.resolution).not.toBe('kept');
    expect(flagRepo(w.t.store).get(flag.id)).toMatchObject({ status: 'open' });
    void v1;
  });

  it("F2: the retry's screenshot is checked against v2, the version it confirmed (new bytes: v2 is flagged, v1 is not)", async () => {
    const w = world();
    const { v1, v2, d, walk } = await replacedMeanwhile(w);
    const c = w.shot();
    await w.save(w.runOf(walk.id), c, { relation: { confirms: v2 } });
    w.verify(walk);
    const created = sweepEvidenceFlags(w.t.store, w.t.config, w.root).created;
    expect(created.map((f) => [f.itemId, f.citedId, f.replacementId])).toEqual([[v2, d.id, c.id]]);
    expect(flagRepo(w.t.store).list({ itemId: v1 }).filter((f) => f.status !== 'open' && f.resolution === 'kept')).toEqual([]);
  });

  it("F2, the control: the retry's screenshot has v2's bytes: nothing is flagged", async () => {
    const w = world();
    const { v2, d, walk } = await replacedMeanwhile(w);
    await w.save(w.runOf(walk.id), w.shot(d), { relation: { confirms: v2 } });
    w.verify(walk);
    expect(sweepEvidenceFlags(w.t.store, w.t.config, w.root).created).toEqual([]);
  });

  it('a replay that stages no confirmation (a straggler run of a task that has ended) copies none', async () => {
    const w = world();
    const v = await w.version();
    const walk = w.add();
    await w.requeued(walk, w.shot());
    w.t.store.tasks.update(walk.id, { status: 'failed' });
    // Since round 14 it says nothing was saved (its task ended), never "confirmed".
    expect((await w.save(w.runOf(walk.id), w.shot())).data).toMatchObject({ duplicate: true, saved: false, reason: 'task_ended' });
    expect(w.flowSaves(walk.id)).toHaveLength(1); // only the abandoned attempt's record
    expect(w.t.store.db.prepare('SELECT 1 FROM flow_task_confirms WHERE task_id = ? AND flow_id = ?').get(walk.id, v.flowId)).toBeUndefined();
  });

  it('round 15, correctness/F24: a refused straggler replay writes nothing, an expectation it carries included', async () => {
    const w = world();
    const v = await w.version();
    const walk = w.add();
    await w.requeued(walk, w.shot());
    // The task ends, then the walk's ended attempt sends a round-1 call again, now with expectations and a new task round.
    w.t.store.tasks.update(walk.id, { status: 'failed', round: 2 });
    const a = w.shot();
    const steps = STEPS.map((action, i) => ({
      action, observation: 'seen', expected: 'A short form', expectation: 'met', ...(i === 0 ? { artifact_id: a.id } : {}),
    }));
    expect((await w.save(w.runOf(walk.id), a, { steps })).data).toMatchObject({ duplicate: true, saved: false, reason: 'task_ended' });
    const decisions = w.t.store.agentRuns.list({ taskId: walk.id }).flatMap((r) => w.t.store.decisions.list({ agentRunId: r.id }));
    expect(decisions.filter((d) => (d.payload as { event?: string }).event === 'flow_expectations_added')).toEqual([]);
    expect(w.t.store.db.prepare('SELECT 1 FROM flow_task_fills WHERE task_id = ?').get(walk.id)).toBeUndefined();
    expect(w.t.store.db.prepare('SELECT 1 FROM flow_steps WHERE flow_id = ? AND expectation IS NOT NULL').get(v.flowId)).toBeUndefined();
    expect(w.flowSaves(walk.id)).toHaveLength(1);
  });

  it('a retry with an explicit relation to the version the abandoned attempt confirmed is still a replay, recorded once', async () => {
    const w = world();
    const v = await w.version();
    const walk = w.add();
    expect((await w.save(w.runOf(walk.id), w.shot(), { relation: { confirms: v.flowId } })).data.relation).toBe('confirmed');
    requeueTask(w.t.store, walk);
    w.t.store.tasks.update(walk.id, { status: 'running' });
    expect((await w.save(w.runOf(walk.id), w.shot(), { relation: { confirms: v.flowId } })).data).toMatchObject({ duplicate: true, relation: 'confirmed' });
    w.verify(walk);
    expect(flowRepos(w.t.store).flows.get(v.flowId)!.confirmCount).toBe(1);
    expect(w.flowSaves(walk.id)).toHaveLength(2);
  });
});

/**
 * Council round 14, correctness/F24 (reasserted) and test-value/F60: a replay is answered only when the relation it
 * replays is still valid now (its target is current; for a replacement, the version it replaces is), else the call is
 * processed as a new save, with the normal current-target checks and refusals. A verified task's candidate version is
 * promoted only when a `save_flow` record of it is in effect (direction B), so an abandoned attempt's candidate never
 * replaces a version another task verified meanwhile.
 */
describe('round 14: a replay is answered only while its relation is still valid (correctness/F24, test-value/F60)', () => {
  /** v1, then walk `walk`'s first attempt runs `first` and is requeued, then another task replaces v1 by v2 with `steps` (default: the walk's). */
  async function abandonedThenReplaced(w: ReturnType<typeof world>, first: Record<string, unknown>) {
    const { t, add, runOf, save, verify, shot, version } = w;
    const v1 = await version();
    const walk = add();
    const before = await save(runOf(walk.id), shot(), typeof first.relation === 'object' ? { ...first, relation: { replaces: v1.flowId } } : first);
    requeueTask(t.store, walk);
    t.store.tasks.update(walk.id, { status: 'running' });
    const replacer = add();
    const replaced = await save(runOf(replacer.id), shot(), { relation: { replaces: v1.flowId }, name: 'Sign up (new form)' });
    verify(replacer);
    return { v1: v1.flowId, v2: replaced.data.flow.id, walk, before };
  }

  it('the probe: an abandoned replacement, v2 verified meanwhile, a retry with no relation confirms v2 and the candidate is never promoted', async () => {
    const w = world();
    const { v1, v2, walk, before } = await abandonedThenReplaced(w, { relation: { replaces: 'v1' }, name: 'Sign up (new form)' });
    expect(before.data.relation).toBe('replaced');
    const candidate = before.data.flow.id;
    const retry = await w.save(w.runOf(walk.id), w.shot(), { name: 'Sign up (new form)' });
    expect(retry.data).toMatchObject({ relation: 'confirmed', flow: { id: v2 } });
    expect(retry.data.duplicate).toBeUndefined();
    w.verify(walk);
    const r = flowRepos(w.t.store);
    expect(r.flows.get(v2)).toMatchObject({ lifecycle: 'current', confirmCount: 1 });
    expect(r.flows.get(candidate)!.lifecycle).not.toBe('current');
    expect(r.flows.get(v1)!.lifecycle).toBe('replaced');
  });

  it('an explicit retry of confirms v1 after v2 became current is refused like a new call, and nothing is reported saved', async () => {
    const w = world();
    const { v1, v2, walk } = await abandonedThenReplaced(w, {});
    const retry = (await w.t.handle(w.runOf(walk.id), 'save_flow', {
      subject: { kind: 'company', name: 'Acme' }, flow_type_key: 'sign_up', variant: 'Email', primary: true, name: 'Sign up', goal: 'Create an account', reached_goal: true,
      steps: STEPS.map((action, i) => ({ action, observation: 'seen', ...(i === 0 ? { artifact_id: w.shot().id } : {}) })),
      relation: { confirms: v1 },
    })) as { ok: boolean; error?: string };
    expect(retry.ok).toBe(false);
    expect(retry.error).toContain(`current: ${v2}`);
    expect(w.flowSaves(walk.id)).toHaveLength(1); // only the abandoned attempt's record
    expect(w.t.store.db.prepare('SELECT 1 FROM flow_task_confirms WHERE task_id = ?').get(walk.id)).toBeUndefined();
  });

  it('test-value/F60: the abandoned attempt confirmed v1 with no relation, v2 replaced v1; a retry with no relation confirms v2', async () => {
    const w = world();
    const { v2, walk, before } = await abandonedThenReplaced(w, {});
    expect(before.data.relation).toBe('confirmed');
    const retry = await w.save(w.runOf(walk.id), w.shot());
    expect(retry.data).toMatchObject({ relation: 'confirmed', flow: { id: v2 } });
    expect(retry.data.duplicate).toBeUndefined();
    w.verify(walk);
    expect(flowRepos(w.t.store).flows.get(v2)!.confirmCount).toBe(1);
  });

  it('an explicit retry of replaces v1 while v1 is still current is a replay, recorded again, and its candidate is promoted', async () => {
    const w = world();
    const v1 = await w.version();
    const walk = w.add();
    const first = await w.save(w.runOf(walk.id), w.shot(), { relation: { replaces: v1.flowId }, name: 'Sign up (new form)' });
    requeueTask(w.t.store, walk);
    w.t.store.tasks.update(walk.id, { status: 'running' });
    const retry = await w.save(w.runOf(walk.id), w.shot(), { relation: { replaces: v1.flowId }, name: 'Sign up (new form)' });
    expect(retry.data).toMatchObject({ duplicate: true, relation: 'replaced', flow: { id: first.data.flow.id } });
    expect(w.flowSaves(walk.id).map((d) => (d.payload as { replayOf?: string }).replayOf)).toEqual([undefined, w.flowSaves(walk.id)[0]!.id]);
    w.verify(walk);
    expect(flowRepos(w.t.store).flows.get(first.data.flow.id)!.lifecycle).toBe('current');
    expect(flowRepos(w.t.store).flows.get(v1.flowId)!.lifecycle).toBe('replaced');
  });

  it('an explicit retry of replaces v1 after v2 replaced it is refused like a new call', async () => {
    const w = world();
    const { v1, v2, walk } = await abandonedThenReplaced(w, { relation: { replaces: 'v1' }, name: 'Sign up (new form)' });
    const retry = (await w.t.handle(w.runOf(walk.id), 'save_flow', {
      subject: { kind: 'company', name: 'Acme' }, flow_type_key: 'sign_up', variant: 'Email', primary: true, name: 'Sign up (new form)', goal: 'Create an account', reached_goal: true,
      steps: STEPS.map((action, i) => ({ action, observation: 'seen', ...(i === 0 ? { artifact_id: w.shot().id } : {}) })),
      relation: { replaces: v1 },
    })) as { ok: boolean; error?: string };
    expect(retry.ok).toBe(false);
    expect(retry.error).toContain(`current: ${v2}`);
  });

  it('a confirming retry of a version the walk took over (no other task verified it) copies the confirmation in place', async () => {
    const w = world();
    const owner = w.add();
    const saved = await w.save(w.runOf(owner.id), w.shot());
    w.t.store.transaction(() => applyTaskStatus(w.t.store, w.t.store.tasks.update(owner.id, { status: 'unverified', submittedRound: 1 }), 'unverified'));
    const walk = w.add();
    expect((await w.save(w.runOf(walk.id), w.shot())).data.relation).toBe('confirmed'); // takes the version over
    requeueTask(w.t.store, walk);
    w.t.store.tasks.update(walk.id, { status: 'running' });
    expect((await w.save(w.runOf(walk.id), w.shot())).data).toMatchObject({ duplicate: true, relation: 'confirmed', flow: { id: saved.data.flow.id } });
    expect(w.flowSaves(walk.id)).toHaveLength(2);
  });
});

/** Council round 14, correctness/F26: a screenshot from another business tree never enters a flow, a replay or a flag. */
describe('round 14: a step screenshot outside the tree is refused on every path (correctness/F26)', () => {
  it('the replay of an abandoned confirmation checks the retry\'s screenshots like a new save', async () => {
    const w = world();
    const v = await w.version();
    const walk = w.add();
    await w.requeued(walk, w.shot());
    const other = tree(w.t.store, 'Globex');
    const foreign = artifact(w.t.store, other.root);
    const retry = (await w.t.handle(w.runOf(walk.id), 'save_flow', {
      subject: { kind: 'company', name: 'Acme' }, flow_type_key: 'sign_up', variant: 'Email', primary: true, name: 'Sign up', goal: 'Create an account', reached_goal: true,
      steps: STEPS.map((action, i) => ({ action, observation: 'seen', ...(i === 0 ? { artifact_id: foreign.id } : {}) })),
    })) as { ok: boolean; error?: string };
    expect(retry.ok).toBe(false);
    expect(retry.error).toContain(`artifact '${foreign.id}' not found in this business tree`);
    expect(w.flowSaves(walk.id)).toHaveLength(1);
    void v;
  });

  it('the sweep treats a re-walk screenshot from another tree as unknown: nothing is flagged', async () => {
    const w = world();
    const v = await w.version();
    const walk = w.add();
    const other = tree(w.t.store, 'Globex');
    const foreign = artifact(w.t.store, other.root, { title: 'Globex secret pricing' });
    // A record written before the check (or by a path that skipped it) names the foreign screenshot.
    const run = w.runOf(walk.id);
    w.t.store.decisions.insert({
      id: newId('dec'), workspaceId: w.root, agentRunId: run.agentRunId, role: 'worker', model: run.model, kind: 'decision', promptVersion: 'pv', createdAt: new Date().toISOString(),
      payload: { tool: 'save_flow', flowId: v.flowId, stepsHash: flowRepos(w.t.store).flows.get(v.flowId)!.stepsHash, result: { relation: 'confirmed' }, stepArtifacts: [{ seq: 1, artifactId: foreign.id }] },
      refs: [v.flowId, foreign.id],
    });
    w.t.store.tasks.update(walk.id, { status: 'verified' });
    expect(sweepEvidenceFlags(w.t.store, w.t.config, w.root).created).toEqual([]);
  });

  it('the scheduler naming a screenshot of another tree as the new capture flags nothing', async () => {
    const w = world();
    const v = await w.version();
    const other = tree(w.t.store, 'Globex');
    whatChanged(w.t.store, w.root, [{ prev: v.a.id, next: artifact(w.t.store, other.root).id }]);
    expect(sweepEvidenceFlags(w.t.store, w.t.config, w.root).created).toEqual([]);
  });

  it('a chain naming a screenshot of another tree serves no label of it', async () => {
    const w = world();
    const v = await w.version();
    const other = tree(w.t.store, 'Globex');
    const foreign = artifact(w.t.store, other.root, { title: 'Globex secret pricing' });
    const chain = servedChain(w.t.store, w.root, {
      chain: [{ kind: 'artifact', id: v.a.id, change: 'new_capture', ref: foreign.id }, { kind: 'artifact', id: foreign.id, change: 'cites' }, { kind: 'flow', id: v.flowId, change: 'cites' }],
    });
    expect(JSON.stringify(chain)).not.toContain('Globex secret pricing');
    expect(chain[0]!.refLabel).toBeUndefined();
    expect(chain[1]!.label).toBe('no longer stored');
  });
});

/**
 * Council round 14 follow-up: a requeue in the review step resumes the review over what the walk saved (no worker run
 * again), so nothing of the walk is abandoned: its candidate is promoted, its confirmation counts and resolves its flag.
 */
describe('round 14 follow-up: a requeue in the review step abandons nothing of the walk', () => {
  /** The walk, its work done and submitted, is requeued while its review runs. */
  const requeuedInReview = (w: ReturnType<typeof world>, walk: Task) => {
    w.t.store.tasks.update(walk.id, { status: 'reviewing', step: 'review', submittedRound: 1, result: { summary: 'walked' } });
    requeueTask(w.t.store, w.t.store.tasks.get(walk.id)!);
    w.t.store.tasks.update(walk.id, { status: 'reviewing' });
  };

  it('a replacement saved before the requeue is promoted when the resumed review verifies the walk', async () => {
    const w = world();
    const v1 = await w.version();
    const walk = w.add();
    const replaced = await w.save(w.runOf(walk.id), w.shot(), { relation: { replaces: v1.flowId }, name: 'Sign up (new form)' });
    requeuedInReview(w, walk);
    w.verify(walk);
    expect(flowRepos(w.t.store).flows.get(replaced.data.flow.id)).toMatchObject({ lifecycle: 'current', status: 'verified' });
    expect(flowRepos(w.t.store).flows.get(v1.flowId)!.lifecycle).toBe('replaced');
  });

  it('a confirmation saved before the requeue counts and resolves the Walk again flag', async () => {
    const w = world();
    const v = await w.version();
    whatChanged(w.t.store, w.root, [{ prev: v.a.id, next: w.shot().id }]);
    const [flag] = sweepEvidenceFlags(w.t.store, w.t.config, w.root).created;
    const walk = w.add();
    updateFlag(w.t.store, flag!.id, { status: 'queued', taskId: walk.id });
    expect((await w.save(w.runOf(walk.id), w.shot())).data.relation).toBe('confirmed');
    requeuedInReview(w, walk);
    w.verify(walk);
    expect(flowRepos(w.t.store).flows.get(v.flowId)!.confirmCount).toBe(1);
    expect(flagRepo(w.t.store).get(flag!.id)).toMatchObject({ status: 'resolved', resolution: 'kept' });
  });
});
