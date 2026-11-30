/**
 * Resolution of a queued flag when its task ends (design §4.4, R17), per item type. Each test leaves the
 * store as the task would (its saves, its status) and calls `resolveOnTaskEnd`, as the `task_status`
 * listener does.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultConfig } from '../../../src/core/config/schema.js';
import { resolveOnTaskEnd } from '../../../src/core/evidenceFlags/resynth.js';
import { flagRepo, updateFlag } from '../../../src/core/evidenceFlags/store.js';
import { sweepEvidenceFlags } from '../../../src/core/evidenceFlags/sweep.js';
import type { EvidenceFlag } from '../../../src/core/evidenceFlags/types.js';
import { flowRepos } from '../../../src/core/flows/repos.js';
import { addObservation } from '../../../src/core/knowledge/facts.js';
import { versionedAgentMdPath } from '../../../src/core/market/personas.js';
import { requeueTask } from '../../../src/core/research/outputs.js';
import { openStore, type Store } from '../../../src/core/store/db.js';
import { newId } from '../../../src/core/store/repos.js';
import type { Task } from '../../../src/core/types.js';
import {
  artifact, competitor, DAY_MS, finding, flow, hypothesis, persona, recommendation, replaceFinding, saveDecision, task, tree, whatChanged,
} from './fixtures.js';

let store: Store;
beforeEach(() => {
  store = openStore(':memory:');
});
afterEach(() => store.close());

const sweep = (root: string) => sweepEvidenceFlags(store, structuredClone(defaultConfig), root).created;

/** Queues `flag` on a new task of its node (as `resynthesizeFlag` does) and returns the task. */
function queue(flag: EvidenceFlag, extra: Partial<Task> = {}): Task {
  const t = task(store, flag.workspaceId, { status: 'running', ...extra });
  updateFlag(store, flag.id, { status: 'queued', taskId: t.id });
  return t;
}
const end = (t: Task, status: Task['status']) => {
  store.tasks.update(t.id, { status });
  return resolveOnTaskEnd(store, t.id);
};
/** A Decision of one of the task's own runs. */
function runDecision(t: Task, payload: Record<string, unknown>, refs: string[] = []) {
  const runId = newId('run');
  store.agentRuns.insert({ id: runId, workspaceId: t.workspaceId, taskId: t.id, role: 'worker', model: t.model, token: runId, status: 'done', startedAt: new Date().toISOString() });
  return store.decisions.insert({ ...saveDecision(store, t.workspaceId, payload, refs), id: newId('dec'), agentRunId: runId });
}

/** A recommendation whose cited fact was replaced, with its flag. */
function flaggedRec() {
  const { root } = tree(store);
  const f = finding(store, root);
  const rec = recommendation(store, root, [f.id]);
  replaceFinding(store, f);
  return { root, rec, flag: sweep(root)[0]! };
}

describe('recommendations and hypotheses (no lineage): a verified task supersedes the old item', () => {
  it('revised: the task saved a different recommendation', () => {
    const { root, rec, flag } = flaggedRec();
    const t = queue(flag);
    recommendation(store, root, [], { taskId: t.id, title: 'Bundle onboarding with Pro', summary: 'Offer onboarding calls to every new Pro account.' });
    end(t, 'verified');
    expect(store.recommendations.get(rec.id)!.status).toBe('superseded');
    expect(flagRepo(store).get(flag.id)).toMatchObject({ status: 'resolved', resolution: 'revised', taskId: t.id });
  });

  it('withdrawn: the task saved nothing', () => {
    const { rec, flag } = flaggedRec();
    const t = queue(flag);
    end(t, 'verified');
    expect(store.recommendations.get(rec.id)!.status).toBe('superseded');
    expect(flagRepo(store).get(flag.id)).toMatchObject({ status: 'resolved', resolution: 'withdrawn' });
  });

  it('kept: a hypothesis saved again in near the same words', () => {
    const { root } = tree(store);
    const f = finding(store, root);
    const h = hypothesis(store, root, [f.id]);
    replaceFinding(store, f);
    const [flag] = sweep(root);
    const t = queue(flag!, { type: 'symptom_hypotheses' });
    store.symptomHypotheses.insert({ ...h, id: newId('hyp'), taskId: t.id, hypothesis: 'Price rises drive churn.', status: 'verified' });
    end(t, 'verified');
    expect(store.symptomHypotheses.get(h.id)!.status).toBe('superseded');
    expect(flagRepo(store).get(flag!.id)).toMatchObject({ status: 'resolved', resolution: 'kept' });
  });

  it('unverified or failed: the old item is untouched and the flag is open again, linking the task', () => {
    for (const status of ['unverified', 'failed'] as const) {
      const { rec, flag } = flaggedRec();
      const t = queue(flag);
      end(t, status);
      expect(store.recommendations.get(rec.id)!.status).toBe('verified');
      expect(flagRepo(store).get(flag.id)).toMatchObject({ status: 'open', taskId: t.id });
      expect(flagRepo(store).get(flag.id)!.resolution).toBeUndefined();
    }
  });

  it('does nothing for a task that has not ended, or that queued no flag', () => {
    const { flag } = flaggedRec();
    const t = queue(flag);
    expect(resolveOnTaskEnd(store, t.id)).toEqual([]);
    expect(end(task(store, flag.workspaceId), 'verified')).toEqual([]);
    expect(flagRepo(store).get(flag.id)!.status).toBe('queued');
  });
});

describe('personas, competitors and flows: a new save, version or confirmation by the task', () => {
  it('a persona: revised by a new version whose profile reads differently, kept by a near-repeat, open without a save', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bif-evf-'));
    const { root } = tree(store);
    const a = artifact(store, root);
    const b = artifact(store, root);
    const mdPath = join(dir, 'personas', 'smb.md');
    mkdirSync(join(dir, 'personas'), { recursive: true });
    const p = persona(store, root, [a.id], { agentMdPath: mdPath });
    writeFileSync(versionedAgentMdPath(mdPath, 1), 'Small business owners who want to save time on bookkeeping every week');
    whatChanged(store, root, [{ prev: a.id, next: b.id }]);
    const [flag] = sweep(root);

    let t = queue(flag!);
    end(t, 'verified');
    expect(flagRepo(store).get(flag!.id)).toMatchObject({ status: 'open' }); // not saved by the task

    t = queue(flag!, { type: 'persona_profile' });
    store.personas.update(p.id, { version: 2, taskId: t.id });
    writeFileSync(versionedAgentMdPath(mdPath, 2), 'Small business owners who want to save time on bookkeeping every week.');
    end(t, 'verified');
    expect(flagRepo(store).get(flag!.id)).toMatchObject({ status: 'resolved', resolution: 'kept' });

    updateFlag(store, flag!.id, { status: 'open', resolution: undefined });
    t = queue(flag!, { type: 'persona_profile' });
    store.personas.update(p.id, { version: 3, taskId: t.id });
    writeFileSync(versionedAgentMdPath(mdPath, 3), 'Agencies that resell accounting seats to their clients');
    updateFlag(store, flag!.id, { itemVersion: 2 });
    end(t, 'verified');
    expect(flagRepo(store).get(flag!.id)).toMatchObject({ status: 'resolved', resolution: 'revised' });
  });

  it('a competitor: revised by a changed save, kept by an unchanged one', () => {
    const { root } = tree(store);
    const a = artifact(store, root);
    const b = artifact(store, root);
    const c = competitor(store, root, [a.id]);
    whatChanged(store, root, [{ prev: a.id, next: b.id }]);
    const [flag] = sweep(root);
    let t = queue(flag!, { type: 'discover_competitors' });
    runDecision(t, { tool: 'save_competitor', competitorId: c.id, reused: true, unchanged: true });
    end(t, 'verified');
    expect(flagRepo(store).get(flag!.id)).toMatchObject({ status: 'resolved', resolution: 'kept' });

    updateFlag(store, flag!.id, { status: 'open', resolution: undefined });
    t = queue(flag!, { type: 'discover_competitors' });
    // The task's verified save is the final row (council round 8: the resolution reads the row, not the Decision alone).
    runDecision(t, { tool: 'save_competitor', competitorId: c.id, revision: true, previous: { threat: c.threat, directness: c.directness, comparison: c.comparison } });
    store.competitors.update(c.id, { taskId: t.id, status: 'verified', threat: c.threat === 5 ? 4 : c.threat + 1 });
    end(t, 'verified');
    expect(flagRepo(store).get(flag!.id)).toMatchObject({ status: 'resolved', resolution: 'revised' });
  });

  it('a flow: revised by a new current version, kept by a confirmation', () => {
    const { root } = tree(store);
    const a = artifact(store, root);
    const b = artifact(store, root);
    const fl = flow(store, root, root, [a.id]);
    whatChanged(store, root, [{ prev: a.id, next: b.id }]);
    const [flag] = sweep(root);
    expect(flag).toMatchObject({ action: 'rewalk' });

    let t = queue(flag!, { type: 'flow_walkthrough' });
    runDecision(t, { tool: 'save_flow', flowId: fl.id, stepsHash: fl.stepsHash, result: { relation: 'confirmed' } }, [fl.id, b.id]);
    end(t, 'verified');
    expect(flagRepo(store).get(flag!.id)).toMatchObject({ status: 'resolved', resolution: 'kept' });

    updateFlag(store, flag!.id, { status: 'open', resolution: undefined });
    t = queue(flag!, { type: 'flow_walkthrough' });
    const r = flowRepos(store);
    r.flows.update(fl.id, { lifecycle: 'replaced' });
    r.flows.insert({ ...fl, id: newId('flw'), version: 2, replacesId: fl.id, lifecycle: 'current', taskId: t.id, stepsHash: 'hash2' });
    end(t, 'verified');
    expect(flagRepo(store).get(flag!.id)).toMatchObject({ status: 'resolved', resolution: 'revised' });
  });
});

describe('round 14, correctness/F22: only the decisions after the task\'s last requeue resolve a flag', () => {
  it('the probe: the abandoned attempt re-saved the competitor unchanged, the retry saved nothing: the flag opens again', () => {
    const { root } = tree(store);
    const [a, b] = [artifact(store, root), artifact(store, root)];
    const c = competitor(store, root, [a.id]);
    whatChanged(store, root, [{ prev: a.id, next: b.id }]);
    const [flag] = sweep(root);
    const t = queue(flag!, { type: 'discover_competitors' });
    runDecision(t, { tool: 'save_competitor', competitorId: c.id, reused: true, unchanged: true });
    requeueTask(store, t);
    store.tasks.update(t.id, { status: 'running' });
    runDecision(t, { tool: 'submit_result', summary: 'nothing new' });
    end(t, 'verified');
    expect(flagRepo(store).get(flag!.id)).toMatchObject({ status: 'open', taskId: t.id });
  });

  it('the retry re-saved it unchanged too: kept', () => {
    const { root } = tree(store);
    const [a, b] = [artifact(store, root), artifact(store, root)];
    const c = competitor(store, root, [a.id]);
    whatChanged(store, root, [{ prev: a.id, next: b.id }]);
    const [flag] = sweep(root);
    const t = queue(flag!, { type: 'discover_competitors' });
    runDecision(t, { tool: 'save_competitor', competitorId: c.id, reused: true, unchanged: true });
    requeueTask(store, t);
    store.tasks.update(t.id, { status: 'running' });
    runDecision(t, { tool: 'save_competitor', competitorId: c.id, reused: true, unchanged: true });
    end(t, 'verified');
    expect(flagRepo(store).get(flag!.id)).toMatchObject({ status: 'resolved', resolution: 'kept' });
  });
});

describe('a fact re-check', () => {
  it('is rechecked once the task applied a confirmation of the fact; the confirmed fact then raises nothing', () => {
    const { root } = tree(store);
    const f = finding(store, root, { ttlDays: 3, createdAt: new Date(Date.now() - 10 * DAY_MS).toISOString() });
    recommendation(store, root, [f.id]);
    const [flag] = sweep(root);
    expect(flag).toMatchObject({ cause: 'fact_stale', action: 'recheck_fact' });
    const t = queue(flag!, { type: 'news_scan' });
    addObservation(store, { workspaceId: root, finding: f, kind: 'confirm', status: 'applied', appliedAt: new Date().toISOString(), task: t });
    store.findings.update(f.id, { lastConfirmedAt: new Date().toISOString() });
    end(t, 'verified');
    expect(flagRepo(store).get(flag!.id)).toMatchObject({ status: 'resolved', resolution: 'rechecked' });
    expect(sweep(root)).toEqual([]);
  });
});

describe('a verified task that did not do what its flag asked leaves the flag open', () => {
  it('a re-check that saved nothing, only observed another fact, only created a version, or left its observation pending', () => {
    const { root } = tree(store);
    const f = finding(store, root, { ttlDays: 3, createdAt: new Date(Date.now() - 10 * DAY_MS).toISOString() });
    const other = finding(store, root);
    recommendation(store, root, [f.id]);
    const [flag] = sweep(root);
    expect(flag).toMatchObject({ action: 'recheck_fact', citedId: f.id });
    const now = new Date().toISOString();
    const tries: Array<(t: Task) => void> = [
      () => undefined, // saved nothing
      (t) => void addObservation(store, { workspaceId: root, finding: other, kind: 'confirm', status: 'applied', appliedAt: now, task: t }),
      (t) => void addObservation(store, { workspaceId: root, finding: f, kind: 'create', status: 'applied', appliedAt: now, task: t }),
      (t) => void addObservation(store, { workspaceId: root, finding: f, kind: 'confirm', task: t }), // pending, never applied
    ];
    for (const [i, act] of tries.entries()) {
      const t = queue(flag!, { type: 'news_scan' });
      act(t);
      end(t, 'verified');
      expect(flagRepo(store).get(flag!.id), `try ${i}`).toMatchObject({ status: 'open', taskId: t.id });
      expect(flagRepo(store).get(flag!.id)!.resolution, `try ${i}`).toBeUndefined();
    }
  });

  it('a re-walk that neither confirmed nor replaced the flow: another flow confirmed, a new walk of it, or nothing', () => {
    const { root } = tree(store);
    const a = artifact(store, root);
    const b = artifact(store, root);
    const fl = flow(store, root, root, [a.id]);
    const otherFlow = flow(store, root, root, [b.id]);
    whatChanged(store, root, [{ prev: a.id, next: b.id }]);
    const flag = sweep(root).find((x) => x.itemId === fl.id)!;
    expect(flag).toMatchObject({ action: 'rewalk' });
    const tries: Array<(t: Task) => void> = [
      () => undefined,
      (t) => void runDecision(t, { tool: 'save_flow', flowId: otherFlow.id, result: { relation: 'confirmed' } }, [otherFlow.id]),
      (t) => void runDecision(t, { tool: 'save_flow', flowId: fl.id, result: { relation: 'new' } }, [fl.id]),
      // A newer version of the lineage, but saved by another task.
      (t) => {
        flowRepos(store).flows.insert({ ...fl, id: newId('flw'), version: 2, replacesId: fl.id, lifecycle: 'current', taskId: 'tsk_elsewhere', stepsHash: 'hash2' });
        void t;
      },
    ];
    for (const [i, act] of tries.entries()) {
      const t = queue(flag, { type: 'flow_walkthrough' });
      act(t);
      end(t, 'verified');
      expect(flagRepo(store).get(flag.id), `try ${i}`).toMatchObject({ status: 'open', taskId: t.id });
    }
  });

  it('a competitor task that did nothing with the competitor, or saved another one', () => {
    const { root } = tree(store);
    const a = artifact(store, root);
    const b = artifact(store, root);
    const c = competitor(store, root, [a.id]);
    const other = competitor(store, root, [b.id]);
    whatChanged(store, root, [{ prev: a.id, next: b.id }]);
    const flag = sweep(root).find((x) => x.itemId === c.id)!;
    expect(flag).toBeDefined();
    for (const [i, act] of [(_t: Task) => undefined, (t: Task) => void runDecision(t, { tool: 'save_competitor', competitorId: other.id, revision: true })].entries()) {
      const t = queue(flag, { type: 'discover_competitors' });
      act(t);
      end(t, 'verified');
      expect(flagRepo(store).get(flag.id), `try ${i}`).toMatchObject({ status: 'open', taskId: t.id });
    }
  });
});

describe('queued flags whose task ended while nothing listened (a crash)', () => {
  it('are reconciled at start-up and by the weekly sweep, with the same resolution as at task end; a task still at work keeps its flag queued', async () => {
    const { EventBus } = await import('../../../src/core/events.js');
    const { wireEvidenceFlags, evidenceFlagJobSource } = await import('../../../src/core/evidenceFlags/wire.js');
    const config = structuredClone(defaultConfig);
    const deps = { store, config, events: new EventBus() } as unknown as Parameters<typeof wireEvidenceFlags>[0];

    // The re-synthesis verified and the item was saved again, but no task_status event was handled.
    const { flag: kept, rec } = flaggedRec();
    const done = queue(kept);
    runDecision(done, { tool: 'save_recommendation', recommendationId: rec.id }, [rec.id]);
    store.recommendations.update(rec.id, { taskId: done.id });
    store.tasks.update(done.id, { status: 'verified' });
    // Another failed while the app was down; a third is still running.
    const { flag: failedFlag } = flaggedRec();
    store.tasks.update(queue(failedFlag).id, { status: 'failed' });
    const { flag: runningFlag } = flaggedRec();
    queue(runningFlag);

    const off = wireEvidenceFlags(deps); // start-up
    off();
    expect(flagRepo(store).get(kept.id)).toMatchObject({ status: 'resolved', resolution: 'kept' });
    expect(flagRepo(store).get(failedFlag.id)).toMatchObject({ status: 'open' });
    expect(flagRepo(store).get(runningFlag.id)).toMatchObject({ status: 'queued' });

    // The weekly sweep reconciles too.
    store.tasks.update(flagRepo(store).get(runningFlag.id)!.taskId!, { status: 'unverified' });
    await evidenceFlagJobSource(deps).run(runningFlag.rootWorkspaceId);
    expect(flagRepo(store).get(runningFlag.id)).toMatchObject({ status: 'open' });
  });
});
