/**
 * Evidence-changed flags, flow re-walks (review signals integration): `save_flow` records each step
 * screenshot with its step's seq (`stepArtifacts`), and the sweep pairs a confirming re-walk's screenshots
 * with the version's by seq, so a re-walk that took screenshots of other steps than the first walk is read
 * right. A record from before `stepArtifacts` is still read by step order (sweep.test.ts).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { dismissFlag } from '../../../src/core/evidenceFlags/actions.js';
import { flagRepo } from '../../../src/core/evidenceFlags/store.js';
import { sweepEvidenceFlags } from '../../../src/core/evidenceFlags/sweep.js';
import { flowRepos } from '../../../src/core/flows/repos.js';
import { flowToolHandlers } from '../../../src/core/flows/tools.js';
import type { RunContext } from '../../../src/core/harness/tokens.js';
import { openStore, type Store } from '../../../src/core/store/db.js';
import { MIGRATIONS } from '../../../src/core/store/migrations.js';
import { newId } from '../../../src/core/store/repos.js';
import { addTask, researchSetup } from '../helpers/research.js';
import { artifact, competitor, finding, flow, recommendation, saveDecision, tree, whatChanged } from './fixtures.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

describe('flow re-walks pair screenshots by step', () => {
  it('save_flow records each screenshot with its seq; a re-walk with screenshots of other steps flags only the step taken again with other bytes', async () => {
    const t = researchSetup(opened, { extraHandlers: () => flowToolHandlers() });
    const { root } = tree(t.store);
    const [a1, a3, b2, b3] = [artifact(t.store, root), artifact(t.store, root), artifact(t.store, root), artifact(t.store, root)];
    const ctx = (): RunContext => {
      const task = addTask(t.store, { workspaceId: root, type: 'flow_walkthrough', status: 'running' });
      return { agentRunId: newId('arun'), workspaceId: root, role: 'worker', model: { provider: 'claude', model: 'sonnet' }, promptVersion: 'pv', taskId: task.id };
    };
    const walk = (shots: Record<number, string>) => ({
      subject: { kind: 'company', name: 'Acme' }, flow_type_key: 'sign_up', variant: 'Email', primary: true, name: 'Sign up', goal: 'Create an account', reached_goal: true,
      steps: ['Open the sign-up page', 'Fill the form', 'Submit'].map((action, i) => ({ action, observation: 'seen', ...(shots[i + 1] ? { artifact_id: shots[i + 1] } : {}) })),
    });

    const first = ctx();
    const saved = (await t.handle(first, 'save_flow', walk({ 1: a1.id, 3: a3.id }))) as { ok: boolean; data: { flow: { id: string } } };
    expect(saved.ok).toBe(true);
    const flowId = saved.data.flow.id;
    const record = t.store.decisions.list({ agentRunId: first.agentRunId }).find((d) => (d.payload as { tool?: string }).tool === 'save_flow')!;
    expect((record.payload as { stepArtifacts: unknown }).stepArtifacts).toEqual([{ seq: 1, artifactId: a1.id }, { seq: 3, artifactId: a3.id }]);
    t.store.tasks.update(first.taskId!, { status: 'verified' });
    flowRepos(t.store).flows.update(flowId, { status: 'verified' });

    // The confirming re-walk took step 2 (not shot before) and step 3 (other bytes); none of step 1.
    const again = ctx();
    const confirmed = (await t.handle(again, 'save_flow', walk({ 2: b2.id, 3: b3.id }))) as { ok: boolean; data: { relation: string } };
    expect(confirmed.data.relation).toBe('confirmed');
    const d = t.store.decisions.list({ agentRunId: again.agentRunId }).find((x) => (x.payload as { tool?: string }).tool === 'save_flow')!;
    expect((d.payload as { stepArtifacts: unknown }).stepArtifacts).toEqual([{ seq: 2, artifactId: b2.id }, { seq: 3, artifactId: b3.id }]);

    // In step order the two screenshots would pair a1 with b2; by seq only step 3 pairs.
    const { created } = sweepEvidenceFlags(t.store, t.config, root);
    expect(created.map((f) => [f.itemId, f.citedId, f.cause, f.causeKey, f.replacementId])).toEqual([[flowId, a3.id, 'screenshot_changed', `${d.id}:${b3.id}`, b3.id]]);
  });

  it('a seq record whose screenshots of the cited steps are the same artifacts flags nothing, even when the counts differ', () => {
    const t = researchSetup(opened);
    const { root } = tree(t.store);
    const [a1, a2, c3] = [artifact(t.store, root), artifact(t.store, root), artifact(t.store, root)];
    const fl = flow(t.store, root, root, [a1.id, a2.id]);
    saveDecision(t.store, root, {
      tool: 'save_flow', flowId: fl.id, stepsHash: fl.stepsHash, result: { relation: 'confirmed' },
      stepArtifacts: [{ seq: 1, artifactId: a1.id }, { seq: 2, artifactId: a2.id }, { seq: 3, artifactId: c3.id }],
    }, [fl.id, a1.id, a2.id, c3.id]);
    expect(sweepEvidenceFlags(t.store, t.config, root).created).toEqual([]);
  });

  /** A flow whose steps 1 and 2 both cite screenshot `a`, and a confirming re-walk record with its step screenshots. */
  const sharedShot = () => {
    const t = researchSetup(opened);
    const { root } = tree(t.store);
    const a = artifact(t.store, root);
    const fl = flow(t.store, root, root, [a.id, a.id]);
    const rewalk = (one: string, two: string) =>
      saveDecision(t.store, root, {
        tool: 'save_flow', flowId: fl.id, stepsHash: fl.stepsHash, result: { relation: 'confirmed' },
        stepArtifacts: [{ seq: 1, artifactId: one }, { seq: 2, artifactId: two }],
      }, [fl.id, one, two]);
    return { t, root, a, fl, rewalk };
  };

  it('two steps citing one screenshot are compared step by step: the step taken again as it was flags nothing', () => {
    const { t, root, a, fl, rewalk } = sharedShot();
    const b = artifact(t.store, root);
    const d = rewalk(b.id, a.id); // step 1 has new bytes, step 2 is the same screenshot
    const { created } = sweepEvidenceFlags(t.store, t.config, root);
    expect(created.map((f) => [f.itemId, f.citedId, f.causeKey])).toEqual([[fl.id, a.id, `${d.id}:${b.id}`]]);
  });

  it('two steps citing one screenshot: a second re-walk identical to the first flags nothing new', () => {
    const { t, root, a, fl, rewalk } = sharedShot();
    const [b, c] = [artifact(t.store, root), artifact(t.store, root)];
    const first = rewalk(b.id, c.id);
    expect(sweepEvidenceFlags(t.store, t.config, root).created.map((f) => [f.itemId, f.citedId, f.causeKey])).toEqual([
      [fl.id, a.id, `${first.id}:${b.id}`],
      [fl.id, a.id, `${first.id}:${c.id}`],
    ]);
    // The same screenshots again (same artifacts, so the same bytes): each step's newest capture, nothing new.
    rewalk(b.id, c.id);
    expect(sweepEvidenceFlags(t.store, t.config, root).created).toEqual([]);
  });

  it('round 17, correctness/F2: a first sweep counts one change of bytes once, whichever step reached it (B/A then C/B: B and C, two outcomes)', () => {
    const { t, root, a, fl, rewalk } = sharedShot();
    const [b, c] = [artifact(t.store, root), artifact(t.store, root)];
    const first = rewalk(b.id, a.id); // step 1 -> B, step 2 as it was
    const second = rewalk(c.id, b.id); // step 1 -> C, step 2 -> B (bytes step 1 already reached)
    const created = sweepEvidenceFlags(t.store, t.config, root).created;
    expect(created.map((f) => [f.itemId, f.citedId, f.causeKey])).toEqual([
      [fl.id, a.id, `${first.id}:${b.id}`],
      [fl.id, a.id, `${second.id}:${c.id}`],
    ]);
    const outcomes = t.store.db.prepare("SELECT COUNT(*) AS n FROM decision_outcomes WHERE source = 'evidence_flag'").get() as { n: number };
    expect(outcomes.n).toBe(2);
    // A second identical sweep changes nothing.
    expect(sweepEvidenceFlags(t.store, t.config, root)).toEqual({ created: [], closed: [] });
    expect(flagRepo(t.store).list({ itemId: fl.id })).toHaveLength(2);
  });

  it('only a screenshot replaces a screenshot (council round 6, correctness/F2): a text artifact at the step flags nothing and is never the step\'s latest capture', () => {
    const { t, root, a, fl, rewalk } = sharedShot();
    const text = artifact(t.store, root, { kind: 'text', mime: 'text/plain' });
    rewalk(text.id, text.id);
    expect(sweepEvidenceFlags(t.store, t.config, root).created).toEqual([]);
    // A real new capture flags the step, keyed by that capture (compared with the version's screenshot, not the text).
    const b = artifact(t.store, root);
    const d = rewalk(b.id, a.id);
    expect(sweepEvidenceFlags(t.store, t.config, root).created.map((f) => [f.itemId, f.citedId, f.causeKey])).toEqual([[fl.id, a.id, `${d.id}:${b.id}`]]);
  });
});

describe('round 7, correctness/F2: one latest checked capture per step, scheduler and re-walk alike', () => {
  const world = () => {
    const t = researchSetup(opened);
    const { root } = tree(t.store);
    const [a, b] = [artifact(t.store, root), artifact(t.store, root)];
    const fl = flow(t.store, root, root, [a.id]);
    const rewalk = (shot: string) =>
      saveDecision(t.store, root, { tool: 'save_flow', flowId: fl.id, stepsHash: fl.stepsHash, result: { relation: 'confirmed' }, stepArtifacts: [{ seq: 1, artifactId: shot }] }, [fl.id, shot]);
    const sweep = () => sweepEvidenceFlags(t.store, t.config, root).created.map((f) => [f.itemId, f.citedId, f.causeKey]);
    return { t, root, a, b, fl, rewalk, sweep };
  };

  it('walking again with the screenshot that raised a scheduler flag raises none; other bytes after it do', () => {
    const { t, root, a, b, fl, rewalk, sweep } = world();
    const wc = whatChanged(t.store, root, [{ prev: a.id, next: b.id }]);
    expect(sweep()).toEqual([[fl.id, a.id, `${wc.id}:${b.id}`]]);
    rewalk(b.id);
    expect(sweep()).toEqual([]);
    const c = artifact(t.store, root);
    const d = rewalk(c.id);
    expect(sweep()).toEqual([[fl.id, a.id, `${d.id}:${c.id}`]]);
  });

  it('a scheduler change to the screenshot a re-walk already took raises none', () => {
    const { t, root, a, b, fl, rewalk, sweep } = world();
    const d = rewalk(b.id);
    expect(sweep()).toEqual([[fl.id, a.id, `${d.id}:${b.id}`]]);
    whatChanged(t.store, root, [{ prev: a.id, next: b.id }]);
    expect(sweep()).toEqual([]);
  });
});

describe('round 14, correctness/F2: the scheduler\'s next change is read from the step\'s latest checked capture', () => {
  it('A -> B raises a flag, Still holds, then B -> C raises another while the flow stays current', () => {
    const t = researchSetup(opened);
    const { root } = tree(t.store);
    const [a, b, c] = [artifact(t.store, root), artifact(t.store, root), artifact(t.store, root)];
    const fl = flow(t.store, root, root, [a.id]);
    const sweep = () => sweepEvidenceFlags(t.store, t.config, root).created.map((f) => [f.itemId, f.citedId, f.causeKey, f.replacementId]);
    const ab = whatChanged(t.store, root, [{ prev: a.id, next: b.id }]);
    const first = sweepEvidenceFlags(t.store, t.config, root).created;
    expect(first.map((f) => [f.itemId, f.citedId, f.causeKey, f.replacementId])).toEqual([[fl.id, a.id, `${ab.id}:${b.id}`, b.id]]);
    dismissFlag(t.store, first[0]!.id, { actor: 'user:test' });
    expect(sweep()).toEqual([]);
    const bc = whatChanged(t.store, root, [{ prev: b.id, next: c.id }]);
    expect(sweep()).toEqual([[fl.id, a.id, `${bc.id}:${c.id}`, c.id]]);
    expect(flowRepos(t.store).flows.get(fl.id)!.lifecycle).toBe('current');
  });

  it('a scheduler change from a capture the step never reached raises nothing', () => {
    const t = researchSetup(opened);
    const { root } = tree(t.store);
    const [a, b, c] = [artifact(t.store, root), artifact(t.store, root), artifact(t.store, root)];
    flow(t.store, root, root, [a.id]);
    whatChanged(t.store, root, [{ prev: b.id, next: c.id }]);
    expect(sweepEvidenceFlags(t.store, t.config, root).created).toEqual([]);
  });

  it('a re-walk to B, then the scheduler\'s B -> C: the second change is flagged too', () => {
    const t = researchSetup(opened);
    const { root } = tree(t.store);
    const [a, b, c] = [artifact(t.store, root), artifact(t.store, root), artifact(t.store, root)];
    const fl = flow(t.store, root, root, [a.id]);
    const d = saveDecision(t.store, root, { tool: 'save_flow', flowId: fl.id, stepsHash: fl.stepsHash, result: { relation: 'confirmed' }, stepArtifacts: [{ seq: 1, artifactId: b.id }] }, [fl.id, b.id]);
    expect(sweepEvidenceFlags(t.store, t.config, root).created.map((f) => f.causeKey)).toEqual([`${d.id}:${b.id}`]);
    const bc = whatChanged(t.store, root, [{ prev: b.id, next: c.id }]);
    expect(sweepEvidenceFlags(t.store, t.config, root).created.map((f) => f.causeKey)).toEqual([`${bc.id}:${c.id}`]);
  });
});

/**
 * Round 14 follow-up: every citer of a screenshot follows the scheduler's chain as a flow step does (one rule,
 * `captureChain`): a competitor citing A, and a fact citing A (through the recommendation citing the fact).
 */
describe('round 14 follow-up, correctness/F2: every cited screenshot follows the scheduler\'s chain from its latest capture', () => {
  const citers = {
    competitor: (store: Store, root: string, a: string) => ({ itemId: competitor(store, root, [a]).id, citedId: a, cause: 'screenshot_changed' }),
    fact: (store: Store, root: string, a: string) => {
      const f = finding(store, root, { evidence: [a] });
      return { itemId: recommendation(store, root, [f.id]).id, citedId: f.id, cause: 'fact_screenshot_changed' };
    },
  };
  for (const [name, cite] of Object.entries(citers)) {
    it(`${name}: A -> B raises a flag, Still holds, then B -> C raises another`, () => {
      const t = researchSetup(opened, { memoryDb: true });
      const { root } = tree(t.store);
      const [a, b, c] = [artifact(t.store, root), artifact(t.store, root), artifact(t.store, root)];
      const item = cite(t.store, root, a.id);
      const sweep = () => sweepEvidenceFlags(t.store, t.config, root).created;
      const shape = (f: { itemId: string; citedId: string; cause: string; causeKey: string; replacementId?: string }) => [f.itemId, f.citedId, f.cause, f.causeKey, f.replacementId];
      const ab = whatChanged(t.store, root, [{ prev: a.id, next: b.id }]);
      const first = sweep();
      expect(first.map(shape)).toEqual([[item.itemId, item.citedId, item.cause, `${ab.id}:${b.id}`, b.id]]);
      dismissFlag(t.store, first[0]!.id, { actor: 'user:test' });
      expect(sweep()).toEqual([]);
      const bc = whatChanged(t.store, root, [{ prev: b.id, next: c.id }]);
      expect(sweep().map(shape)).toEqual([[item.itemId, item.citedId, item.cause, `${bc.id}:${c.id}`, c.id]]);
      expect(flagRepo(t.store).get(first[0]!.id)!.status).toBe('dismissed');
    });

    it(`${name}: a scheduler change from a capture it never reached raises nothing`, () => {
      const t = researchSetup(opened, { memoryDb: true });
      const { root } = tree(t.store);
      const [a, b, c] = [artifact(t.store, root), artifact(t.store, root), artifact(t.store, root)];
      cite(t.store, root, a.id);
      whatChanged(t.store, root, [{ prev: b.id, next: c.id }]);
      expect(sweepEvidenceFlags(t.store, t.config, root).created).toEqual([]);
    });
  }
});

describe('round 8, correctness/F2: the timeline orders a capture by when it was checked, and dedupes by bytes', () => {
  it('a re-walk recorded while its task reviews, then a scheduler capture of the same bytes: one flag, kept after the re-walk verifies', () => {
    const t = researchSetup(opened);
    const { root, child } = tree(t.store);
    const a = artifact(t.store, root);
    const fl = flow(t.store, root, root, [a.id]);
    // The re-walk's screenshot, and the same bytes captured by the scheduler under another artifact id (another node).
    const walked = artifact(t.store, root, { sha256: 'f'.repeat(64) });
    const scheduled = artifact(t.store, child, { sha256: 'f'.repeat(64) });
    const walk = addTask(t.store, { workspaceId: root, type: 'flow_walkthrough', status: 'reviewing' });
    const runId = newId('run');
    t.store.agentRuns.insert({ id: runId, workspaceId: root, taskId: walk.id, role: 'worker', model: walk.model, token: runId, status: 'done', startedAt: new Date().toISOString() });
    t.store.decisions.insert({
      id: newId('dec'), workspaceId: root, agentRunId: runId, role: 'worker', model: walk.model, kind: 'decision', refs: [fl.id, walked.id], promptVersion: 'pv1',
      payload: { tool: 'save_flow', flowId: fl.id, stepsHash: fl.stepsHash, result: { relation: 'confirmed' }, stepArtifacts: [{ seq: 1, artifactId: walked.id }] },
      createdAt: new Date().toISOString(),
    });
    const sweep = () => sweepEvidenceFlags(t.store, t.config, root);
    expect(sweep().created).toEqual([]); // the re-walk is not checked yet
    const wc = whatChanged(t.store, root, [{ prev: a.id, next: scheduled.id }]);
    const [flag] = sweep().created;
    expect(flag).toMatchObject({ itemId: fl.id, citedId: a.id, causeKey: `${wc.id}:${scheduled.id}`, status: 'open' });

    // The re-walk's task is reviewed and verified after the scheduler's capture.
    const reviewRun = newId('run');
    t.store.agentRuns.insert({ id: reviewRun, workspaceId: root, taskId: walk.id, role: 'reviewer', model: walk.model, token: reviewRun, status: 'done', startedAt: new Date().toISOString() });
    t.store.decisions.insert({
      id: newId('dec'), workspaceId: root, agentRunId: reviewRun, role: 'reviewer', model: walk.model, kind: 'review', refs: [], promptVersion: 'pv1',
      payload: { tool: 'submit_review', score: 9, issues: [] }, createdAt: new Date().toISOString(),
    });
    t.store.tasks.update(walk.id, { status: 'verified' });
    const after = sweep();
    expect(after.created).toEqual([]);
    expect(after.closed).toEqual([]);
    expect(flagRepo(t.store).get(flag!.id)).toMatchObject({ status: 'open' });
    expect(flagRepo(t.store).list({ rootWorkspaceId: root })).toHaveLength(1);
  });

  it('the same bytes raised again later under another id raise no second flag', () => {
    const t = researchSetup(opened);
    const { root, child } = tree(t.store);
    const [a, b] = [artifact(t.store, root), artifact(t.store, root)];
    const fl = flow(t.store, root, root, [a.id]);
    const sameAsB = artifact(t.store, child, { sha256: b.sha256 });
    whatChanged(t.store, root, [{ prev: a.id, next: b.id }]);
    const c = artifact(t.store, root);
    whatChanged(t.store, root, [{ prev: a.id, next: c.id }]);
    whatChanged(t.store, root, [{ prev: a.id, next: sameAsB.id }]);
    const created = sweepEvidenceFlags(t.store, t.config, root).created.map((f) => [f.itemId, f.citedId, f.replacementId]);
    expect(created).toEqual([[fl.id, a.id, b.id], [fl.id, a.id, c.id]]);
  });
});

describe('round 9, correctness/F2: a re-walk counts from when its task was verified; bytes that raised a flag never raise another', () => {
  /** A flow citing `a`, a re-walk (task reviewing) whose screenshot has bytes `sha`, and a scheduler capture of the same bytes. */
  function world() {
    const t = researchSetup(opened);
    const { root, child } = tree(t.store);
    const a = artifact(t.store, root);
    const fl = flow(t.store, root, root, [a.id]);
    const walked = artifact(t.store, root, { sha256: 'e'.repeat(64) });
    const scheduled = artifact(t.store, child, { sha256: 'e'.repeat(64) });
    const walk = addTask(t.store, { workspaceId: root, type: 'flow_walkthrough', status: 'reviewing' });
    const run = (role: 'worker' | 'reviewer', status: 'running' | 'done') => {
      const id = newId('run');
      const now = new Date().toISOString();
      t.store.agentRuns.insert({ id, workspaceId: root, taskId: walk.id, role, model: walk.model, token: id, status, startedAt: now, ...(status === 'done' ? { endedAt: now } : {}) });
      return id;
    };
    const worker = run('worker', 'done');
    t.store.decisions.insert({
      id: newId('dec'), workspaceId: root, agentRunId: worker, role: 'worker', model: walk.model, kind: 'decision', refs: [fl.id, walked.id], promptVersion: 'pv1',
      payload: { tool: 'save_flow', flowId: fl.id, stepsHash: fl.stepsHash, result: { relation: 'confirmed' }, stepArtifacts: [{ seq: 1, artifactId: walked.id }] },
      createdAt: new Date().toISOString(),
    });
    const outcomes = () => t.store.db.prepare("SELECT COUNT(*) AS n FROM decision_outcomes WHERE outcome = 'evidence_changed'").get() as { n: number };
    return { t, root, a, fl, walk, scheduled, run, outcomes, sweep: () => sweepEvidenceFlags(t.store, t.config, root) };
  }

  it('the probe: the review is submitted, the scheduler captures the same bytes while the reviewer still runs, then the task verifies: one flag, one outcome', () => {
    const { t, root, a, fl, walk, scheduled, run, outcomes, sweep } = world();
    const reviewer = run('reviewer', 'running');
    t.store.decisions.insert({
      id: newId('dec'), workspaceId: root, agentRunId: reviewer, role: 'reviewer', model: walk.model, kind: 'review', refs: [], promptVersion: 'pv1',
      payload: { tool: 'submit_review', score: 9, issues: [] }, createdAt: new Date().toISOString(),
    });
    expect(sweep().created).toEqual([]);
    const wc = whatChanged(t.store, root, [{ prev: a.id, next: scheduled.id }]);
    const [flag] = sweep().created;
    expect(flag).toMatchObject({ itemId: fl.id, citedId: a.id, causeKey: `${wc.id}:${scheduled.id}`, status: 'open' });
    expect(outcomes()).toEqual({ n: 1 });

    // The reviewer run ends after the scheduler's capture, and the task is verified.
    t.store.agentRuns.update(reviewer, { status: 'done', endedAt: new Date(Date.now() + 1000).toISOString() });
    t.store.tasks.update(walk.id, { status: 'verified' });
    const after = sweep();
    expect(after.created).toEqual([]);
    expect(after.closed).toEqual([]);
    expect(flagRepo(t.store).get(flag!.id)).toMatchObject({ status: 'open' });
    expect(flagRepo(t.store).list({ rootWorkspaceId: root })).toHaveLength(1);
    expect(outcomes()).toEqual({ n: 1 });
  });

  it('bytes of a flag the person already resolved raise no second flag when the timeline is read again in another order', () => {
    // Council round 15, test-value/F64: the walk is verified again after the scheduler's capture, so the second sweep
    // reads the scheduler's capture of the same bytes first; the earlier flag's capture keeps its key.
    const { t, root, a, fl, walk, scheduled, outcomes, sweep } = world();
    t.store.tasks.update(walk.id, { status: 'verified' });
    whatChanged(t.store, root, [{ prev: a.id, next: scheduled.id }]);
    const [flag] = sweep().created;
    expect(flag).toMatchObject({ itemId: fl.id, citedId: a.id });
    expect(flag!.replacementId).not.toBe(scheduled.id); // raised by the re-walk's capture, read first
    t.store.db.prepare("UPDATE evidence_flags SET status = 'dismissed', resolution = 'held' WHERE id = ?").run(flag!.id);
    t.store.tasks.update(walk.id, { status: 'reviewing' });
    t.store.tasks.update(walk.id, { status: 'verified' });
    expect(sweep().created).toEqual([]);
    expect(flagRepo(t.store).list({ rootWorkspaceId: root })).toHaveLength(1);
    expect(outcomes()).toEqual({ n: 1 });
  });
});

/**
 * Council round 10, correctness/F2: a re-walk's captures count from the moment its task's status became verified (the
 * transition itself, `tasks.verified_seq`), never from a run attached to the task later (a plant replaying its review,
 * an audit). test-value/F48: the ordering is bound by a re-walk back to the version's own bytes, whose outcome
 * depends on whether it comes before or after a scheduler capture.
 */
describe('round 10, correctness/F2 and test-value/F48: a re-walk counts from its status transition to verified', () => {
  /** A flow citing `a` and a re-walk task of the root (reviewing) with a worker run. */
  function world() {
    const t = researchSetup(opened);
    const { root, child } = tree(t.store);
    const a = artifact(t.store, root);
    const fl = flow(t.store, root, root, [a.id]);
    const walk = addTask(t.store, { workspaceId: root, type: 'flow_walkthrough', status: 'reviewing' });
    const run = (role: 'worker' | 'reviewer', endedAt = new Date().toISOString()) => {
      const id = newId('run');
      t.store.agentRuns.insert({ id, workspaceId: root, taskId: walk.id, role, model: walk.model, token: id, status: 'done', startedAt: endedAt, endedAt });
      return id;
    };
    /** The re-walk's `save_flow` record: it confirmed the flow with `shot` at step 1. */
    const rewalk = (shot: string) =>
      t.store.decisions.insert({
        id: newId('dec'), workspaceId: root, agentRunId: run('worker'), role: 'worker', model: walk.model, kind: 'decision', refs: [fl.id, shot], promptVersion: 'pv1',
        payload: { tool: 'save_flow', flowId: fl.id, stepsHash: fl.stepsHash, result: { relation: 'confirmed' }, stepArtifacts: [{ seq: 1, artifactId: shot }] },
        createdAt: new Date().toISOString(),
      });
    const review = () =>
      t.store.decisions.insert({
        id: newId('dec'), workspaceId: root, agentRunId: run('reviewer'), role: 'reviewer', model: walk.model, kind: 'review', refs: [], promptVersion: 'pv1',
        payload: { tool: 'submit_review', score: 9, issues: [] }, createdAt: new Date().toISOString(),
      });
    const sweep = () => sweepEvidenceFlags(t.store, t.config, root);
    return { t, root, child, a, fl, walk, run, rewalk, review, sweep };
  }

  it('the probe: a plant review of an earlier re-walk (back to the version\'s own bytes) ends after a scheduler capture; nothing is created or closed', () => {
    const { t, root, child, a, fl, walk, run, rewalk, review, sweep } = world();
    // The re-walk finds the step as the version has it (the same bytes), and its task is verified.
    rewalk(artifact(t.store, child, { sha256: a.sha256 }).id);
    review();
    t.store.tasks.update(walk.id, { status: 'verified' });
    expect(sweep().created).toEqual([]);
    // Later, the scheduler captures the step with other bytes.
    const b = artifact(t.store, root);
    whatChanged(t.store, root, [{ prev: a.id, next: b.id }]);
    expect(sweep().created.map((f) => [f.itemId, f.citedId, f.replacementId])).toEqual([[fl.id, a.id, b.id]]);
    // A plant replays the re-walk's review: a run of the task, tagged with its plant, ends after the capture.
    const plantRun = run('reviewer', new Date(Date.now() + 60_000).toISOString());
    t.store.db.prepare('UPDATE agent_runs SET audit_id = ? WHERE id = ?').run('plnt_later', plantRun);
    t.store.decisions.insert({
      id: newId('dec'), workspaceId: root, agentRunId: plantRun, role: 'reviewer', model: walk.model, kind: 'review', refs: [], promptVersion: 'pv1',
      payload: { tool: 'submit_review', score: 9, issues: [] }, createdAt: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(sweep()).toEqual({ created: [], closed: [] });
    expect(flagRepo(t.store).list({ rootWorkspaceId: root }).map((f) => [f.replacementId, f.status])).toEqual([[b.id, 'open']]);
  });

  it('F48: a re-walk back to the version\'s own bytes, recorded before a scheduler capture and verified after it, raises a flag', () => {
    const { t, root, child, a, fl, walk, rewalk, review, sweep } = world();
    const own = artifact(t.store, child, { sha256: a.sha256 });
    rewalk(own.id);
    review();
    expect(sweep().created).toEqual([]); // not checked yet, and the version's own bytes besides
    const b = artifact(t.store, root);
    whatChanged(t.store, root, [{ prev: a.id, next: b.id }]);
    expect(sweep().created.map((f) => f.replacementId)).toEqual([b.id]);
    // Verified after the scheduler's capture: the screen went back, a change from the latest checked capture.
    t.store.tasks.update(walk.id, { status: 'verified' });
    expect(sweep().created.map((f) => [f.itemId, f.citedId, f.replacementId])).toEqual([[fl.id, a.id, own.id]]);
  });
});

describe('round 10, correctness/F2: migration 41 dates tasks verified before it by their own runs', () => {
  it("a verified task gets the last Decision recorded by the time its own runs ended; a plant's run of it does not count", () => {
    const dir = mkdtempSync(join(tmpdir(), 'bif-m41-'));
    const path = join(dir, 'bif.db');
    const raw = new DatabaseSync(path);
    for (const [i, m] of MIGRATIONS.slice(0, MIGRATIONS.findIndex((x) => /ADD COLUMN verified_seq/.test(x))).entries()) {
      raw.exec(m);
      raw.exec(`PRAGMA user_version = ${i + 1}`);
    }
    const at = (min: number) => new Date(Date.UTC(2026, 10, 20, 10, min)).toISOString();
    raw.exec(`
      INSERT INTO workspaces (id, name, sector, created_at) VALUES ('ws_a', 'Acme', 'saas', '${at(0)}');
      INSERT INTO tasks (id, workspace_id, run_id, phase, type, brief, model, needs_browser, acceptance_criteria, status, round, created_at)
        VALUES ('tsk_walk', 'ws_a', 'rrun_1', 'deep_dives', 'flow_walkthrough', 'b', '{}', 1, '[]', 'verified', 1, '${at(0)}'),
               ('tsk_open', 'ws_a', 'rrun_1', 'deep_dives', 'flow_walkthrough', 'b', '{}', 1, '[]', 'running', 1, '${at(0)}');
      INSERT INTO agent_runs (id, workspace_id, task_id, role, model, token, status, started_at, ended_at)
        VALUES ('run_w', 'ws_a', 'tsk_walk', 'worker', '{}', 't1', 'done', '${at(1)}', '${at(2)}'),
               ('run_r', 'ws_a', 'tsk_walk', 'reviewer', '{}', 't2', 'done', '${at(3)}', '${at(4)}'),
               ('run_p', 'ws_a', 'tsk_walk', 'reviewer', '{}', 't3', 'done', '${at(8)}', '${at(9)}');
      UPDATE agent_runs SET audit_id = 'plnt_1' WHERE id = 'run_p';
      INSERT INTO decisions (id, workspace_id, agent_run_id, role, model, kind, refs, prompt_version, created_at)
        VALUES ('dec_1', 'ws_a', 'run_w', 'worker', '{}', 'decision', '[]', 'p', '${at(2)}'),
               ('dec_2', 'ws_a', 'run_r', 'reviewer', '{}', 'review', '[]', 'p', '${at(4)}'),
               ('dec_3', 'ws_a', 'run_x', 'worker', '{}', 'decision', '[]', 'p', '${at(6)}'),
               ('dec_4', 'ws_a', 'run_p', 'reviewer', '{}', 'review', '[]', 'p', '${at(9)}');
    `);
    raw.close();
    const store = openStore(path);
    opened.push(store);
    const seq = (id: string) => (store.db.prepare('SELECT verified_seq AS n FROM tasks WHERE id = ?').get(id) as { n: number | null }).n;
    const rowid = (id: string) => (store.db.prepare('SELECT rowid AS n FROM decisions WHERE id = ?').get(id) as { n: number }).n;
    expect(seq('tsk_walk')).toBe(rowid('dec_2'));
    expect(seq('tsk_open')).toBeNull();
    // The transition sets it from then on: the last Decision recorded when the status became verified.
    store.tasks.update('tsk_open', { status: 'verified' });
    expect(seq('tsk_open')).toBe(rowid('dec_4'));
  });
});

/**
 * Council round 11, correctness/F2: two re-walks verified between the same two Decisions are in the order they
 * verified (each transition takes the next `tasks.verified_tick`), never in the order they saved.
 */
describe('round 11, correctness/F2: re-walks verified between the same two Decisions keep the order they verified', () => {
  it('the probe: W1 saved first (back to the version\'s bytes), W2 saved second (new bytes), W2 verified first: both raise a flag', () => {
    const t = researchSetup(opened);
    const { root, child } = tree(t.store);
    const a = artifact(t.store, root);
    const fl = flow(t.store, root, root, [a.id]);
    const walkTask = () => addTask(t.store, { workspaceId: root, type: 'flow_walkthrough', status: 'reviewing' });
    const rewalk = (task: ReturnType<typeof walkTask>, shot: string) => {
      const run = newId('run');
      t.store.agentRuns.insert({ id: run, workspaceId: root, taskId: task.id, role: 'worker', model: task.model, token: run, status: 'done', startedAt: new Date().toISOString(), endedAt: new Date().toISOString() });
      return t.store.decisions.insert({
        id: newId('dec'), workspaceId: root, agentRunId: run, role: 'worker', model: task.model, kind: 'decision', refs: [fl.id, shot], promptVersion: 'pv1',
        payload: { tool: 'save_flow', flowId: fl.id, stepsHash: fl.stepsHash, result: { relation: 'confirmed' }, stepArtifacts: [{ seq: 1, artifactId: shot }] },
        createdAt: new Date().toISOString(),
      });
    };
    const [w1, w2] = [walkTask(), walkTask()];
    const own = artifact(t.store, child, { sha256: a.sha256 });
    const c = artifact(t.store, root);
    rewalk(w1, own.id);
    const d2 = rewalk(w2, c.id);
    // No Decision between the two transitions; W2 verifies first.
    t.store.tasks.update(w2.id, { status: 'verified' });
    t.store.tasks.update(w1.id, { status: 'verified' });
    const tick = (id: string) => (t.store.db.prepare('SELECT verified_tick AS n FROM tasks WHERE id = ?').get(id) as { n: number | null }).n!;
    expect(tick(w1.id)).toBeGreaterThan(tick(w2.id));
    // W2's new bytes, then W1's screen back to the version's bytes: a change from the latest checked capture each time.
    const created = sweepEvidenceFlags(t.store, t.config, root).created;
    expect(created.map((f) => [f.itemId, f.citedId, f.replacementId]).sort()).toEqual(
      [[fl.id, a.id, c.id], [fl.id, a.id, own.id]].sort(),
    );
    expect(created.find((f) => f.replacementId === c.id)!.causeKey).toBe(`${d2.id}:${c.id}`);
  });

  it('every verification takes a tick of its own, a task verified again a new one, and the ticks are unique', () => {
    const store = openStore(':memory:');
    opened.push(store);
    store.workspaces.insert({ id: 'ws_a', name: 'Acme', sector: 'saas', createdAt: new Date().toISOString() });
    const tasks = [0, 1, 2].map(() => addTask(store, { workspaceId: 'ws_a', status: 'reviewing' }));
    for (const x of tasks) store.tasks.update(x.id, { status: 'verified' });
    const tick = (id: string) => (store.db.prepare('SELECT verified_tick AS n FROM tasks WHERE id = ?').get(id) as { n: number | null }).n!;
    const ticks = tasks.map((x) => tick(x.id));
    expect(ticks).toEqual([...ticks].sort((p, q) => p - q));
    expect(new Set(ticks).size).toBe(3);
    store.tasks.update(tasks[0]!.id, { status: 'reviewing' });
    store.tasks.update(tasks[0]!.id, { status: 'verified' });
    expect(tick(tasks[0]!.id)).toBeGreaterThan(ticks[2]!);
    expect(() => store.db.prepare('UPDATE tasks SET verified_tick = ? WHERE id = ?').run(ticks[1]!, tasks[2]!.id)).toThrow(/UNIQUE/);
  });
});
