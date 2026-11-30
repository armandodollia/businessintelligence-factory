import { afterEach, describe, expect, it } from 'vitest';
import type { ToolClient } from '../../../src/core/harness/adapter.js';
import { dismissFlag, FlagActionError, resynthesizeFlag } from '../../../src/core/evidenceFlags/actions.js';
import { servedChains } from '../../../src/core/evidenceFlags/chain.js';
import { reconcileQueuedFlags } from '../../../src/core/evidenceFlags/resynth.js';
import { flagRepo, listFlags, updateFlag } from '../../../src/core/evidenceFlags/store.js';
import { sweepEvidenceFlags } from '../../../src/core/evidenceFlags/sweep.js';
import { wireEvidenceFlags } from '../../../src/core/evidenceFlags/wire.js';
import { listFeedback } from '../../../src/core/feedback/events.js';
import { registerFeedbackOutcomes } from '../../../src/core/learning/feedbackOutcomes.js';
import { learningRepos } from '../../../src/core/learning/store.js';
import { tryLockPipeline, PipelineBusyError } from '../../../src/core/research/lock.js';
import { resumeInterrupted, stopResearch } from '../../../src/core/research/orchestrator.js';
import { researchToolHandlers } from '../../../src/core/research/tools.js';
import { scoringToolHandlers } from '../../../src/core/scoring/priority.js';
import { exportTrainingData } from '../../../src/core/scoring/export.js';
import type { Store } from '../../../src/core/store/db.js';
import { artifact, competitor, DAY_MS, finding, recommendation, replaceFinding, task, tree, whatChanged } from './fixtures.js';
import { buildBundle } from '../../../src/core/feedbackBundle/bundle.js';
import { describeArtifact } from '../../../src/core/knowledge/artifactTools.js';
import { recordRetrieval } from '../../../src/core/knowledge/retrievalLog.js';
import { newId } from '../../../src/core/store/repos.js';
import { researchSetup, review } from '../helpers/research.js';

const opened: Store[] = [];
const releases: Array<() => void> = [];
afterEach(() => {
  for (const r of releases.splice(0)) r();
  for (const s of opened.splice(0)) s.close();
});

function setup() {
  const s = researchSetup(opened, { extraHandlers: () => ({ ...researchToolHandlers(), ...scoringToolHandlers() }) });
  const ran: string[] = [];
  s.deps.phaseRunners = {
    persona_panel: async () => void ran.push('persona_panel'),
    scoring: async () => void ran.push('scoring'),
    flow_ranking: async () => void ran.push('flow_ranking'),
  };
  releases.push(registerFeedbackOutcomes());
  releases.push(wireEvidenceFlags(s.deps));
  return { ...s, ran };
}

/** A recommendation that cites a fact which was then replaced: one open re-synthesize flag. */
function replacedFact(s: ReturnType<typeof setup>) {
  const { root, child } = tree(s.store);
  const f = finding(s.store, child);
  const rec = recommendation(s.store, child, [f.id]);
  const g = replaceFinding(s.store, f);
  const [flag] = sweepEvidenceFlags(s.store, s.config, root).created;
  return { root, child, f, g, rec, flag: flag! };
}

describe('"still holds"', () => {
  it('closes this flag only, with a feedback event naming the actor and a confirmed outcome on the item; a later change flags the item again', () => {
    const s = setup();
    const { root, child, g, rec, flag } = replacedFact(s);
    const dismissed = dismissFlag(s.store, flag.id, { actor: 'alice', reason: 'the price change does not matter here' });
    expect(dismissed).toMatchObject({ status: 'dismissed', resolution: 'held', actor: 'alice' });
    const [event] = listFeedback(s.store, { kind: 'evidence_flag_dismiss' });
    expect(event).toMatchObject({
      workspaceId: child, actor: 'alice', targetType: 'recommendation', targetId: rec.id, reason: 'the price change does not matter here',
      beforeJson: expect.objectContaining({ id: flag.id, status: 'open' }), afterJson: { flagId: flag.id, status: 'dismissed' },
    });
    expect(dismissed.feedbackEventId).toBe(event!.id);
    const [held] = learningRepos(s.store).decisionOutcomes.list({ outcome: 'held_after_evidence_change' });
    expect(held).toMatchObject({ label: 'confirmed', source: 'user_override', actor: 'alice', sourceKey: event!.id, targetType: 'recommendation', targetId: rec.id });

    // Dismissed stays dismissed; another change of the same fact is a new cause key.
    expect(sweepEvidenceFlags(s.store, s.config, root).created).toEqual([]);
    expect(() => dismissFlag(s.store, flag.id, { actor: 'alice' })).toThrow(FlagActionError);
    replaceFinding(s.store, g, 'Acme Pro costs $14 a month');
    const again = sweepEvidenceFlags(s.store, s.config, root).created;
    expect(again.map((x) => [x.itemId, x.status])).toEqual([[rec.id, 'open']]);
  });
});

describe('re-synthesize', () => {
  it('queues one seeded task of the type and phase that saved the item, skips the orchestrator, runs the follow-up runner phases and resolves the flag', async () => {
    const s = setup();
    const { child, g, rec, flag } = replacedFact(s);
    s.state.pick = (req) => {
      if (req.kind === 'work') {
        return async (t: ToolClient) => {
          await t.call('save_recommendation', { title: 'Lower the Pro price', summary: 'Price Pro below Acme to win switchers.', finding_ids: [g.id] });
          await t.call('submit_result', { summary: 'saved again on the current fact version' });
        };
      }
      return req.kind === 'review' ? review(10) : undefined;
    };
    const origin = s.store.tasks.get(rec.taskId!)!;
    const { pipelineId, taskId, done } = resynthesizeFlag(s.deps, flag.id, { actor: 'alice', reason: 'price moved' });

    // Queued at once: the seeded run holds the task, the flag names it, the press is a feedback event.
    const task = s.store.tasks.get(taskId)!;
    expect(task).toMatchObject({ workspaceId: child, type: origin.type, phase: origin.phase, subject: origin.subject });
    const rr = s.store.researchRuns.get(task.runId)!;
    expect(rr).toMatchObject({ pipelineId, seededBy: flag.id, phase: 'synthesis' });
    expect(s.store.pipelines.get(pipelineId)!.phases).toEqual(['synthesis', 'persona_panel', 'scoring']);
    expect(flagRepo(s.store).get(flag.id)).toMatchObject({ status: 'queued', taskId, pipelineId });
    const [pressed] = listFeedback(s.store, { kind: 'evidence_flag_resynthesize' });
    expect(pressed).toMatchObject({ actor: 'alice', targetType: 'recommendation', targetId: rec.id, reason: 'price moved' });
    expect(pressed!.afterJson).toMatchObject({ flagId: flag.id, taskId, pipelineId });

    // While it runs, the node's research is busy.
    expect(() => resynthesizeFlag(s.deps, flag.id, { actor: 'alice' })).toThrow(FlagActionError);

    await done;
    expect(s.requests.map((r) => r.kind)).not.toContain('orchestrate');
    expect(s.requests.filter((r) => r.kind === 'work')).toHaveLength(1);
    expect(s.store.tasks.list({ runId: rr.id }).map((t) => t.id)).toEqual([taskId]);
    expect(s.ran).toEqual(['persona_panel', 'scoring']);
    expect(s.store.tasks.get(taskId)!.status).toBe('verified');
    // R17: the old recommendation is superseded by the near-repeat the task saved; the flag is resolved `kept`.
    expect(s.store.recommendations.get(rec.id)!.status).toBe('superseded');
    expect(flagRepo(s.store).get(flag.id)).toMatchObject({ status: 'resolved', resolution: 'kept' });
  });

  it('stopping research while the seeded task works opens the flag again (linking the task), and so does reconciliation of a flag left queued', async () => {
    const s = setup();
    const { child, flag } = replacedFact(s);
    let working = false;
    s.state.pick = (req) => (req.kind === 'work' ? () => ((working = true), new Promise<void>(() => {})) : req.kind === 'review' ? review(10) : undefined);
    const { pipelineId, taskId, done } = resynthesizeFlag(s.deps, flag.id, { actor: 'alice' });
    for (let i = 0; i < 500 && !working; i++) await new Promise((r) => setTimeout(r, 5));
    expect(working).toBe(true);
    const report = await stopResearch(s.deps, child);
    await done.catch(() => undefined);
    // The stop fails the seeded pipeline and puts its task back in the queue: nothing will run it.
    expect(report.pipelines).toEqual([pipelineId]);
    expect(s.store.pipelines.get(pipelineId)!.status).toBe('failed');
    expect(s.store.tasks.get(taskId)!.status).toBe('queued');
    expect(flagRepo(s.store).get(flag.id)).toMatchObject({ status: 'open', taskId });

    // A flag left queued on a stopped pipeline (stopped before this fix, or by a crash) is opened at reconciliation.
    updateFlag(s.store, flag.id, { status: 'queued' });
    expect(reconcileQueuedFlags(s.store, flag.rootWorkspaceId).map((f) => [f.id, f.status])).toEqual([[flag.id, 'open']]);
  });

  it('stopping research opens only the flags of the pipelines it stopped: another business\'s stalled flag waits for its own reconciliation', async () => {
    const s = setup();
    const { child, flag } = replacedFact(s);
    // Another business tree: a flag queued on a pipeline that is no longer running (left by a crash).
    const other = replacedFact(s);
    const now = new Date().toISOString();
    s.store.pipelines.insert({ id: 'pip_gone', workspaceId: other.child, phases: ['synthesis'], nextIndex: 0, status: 'failed', startedAt: now, endedAt: now });
    const t = s.store.tasks.insert({
      id: 'tsk_other', workspaceId: other.child, runId: 'rrun_other', phase: 'synthesis', type: 'synthesize_recommendations', brief: 'b',
      model: { provider: 'claude', model: 'opus' }, needsBrowser: false, acceptanceCriteria: [], status: 'queued', round: 1, createdAt: now,
    });
    updateFlag(s.store, other.flag.id, { status: 'queued', taskId: t.id, pipelineId: 'pip_gone' });

    let working = false;
    s.state.pick = (req) => (req.kind === 'work' ? () => ((working = true), new Promise<void>(() => {})) : req.kind === 'review' ? review(10) : undefined);
    const { done } = resynthesizeFlag(s.deps, flag.id, { actor: 'alice' });
    for (let i = 0; i < 500 && !working; i++) await new Promise((r) => setTimeout(r, 5));
    await stopResearch(s.deps, child);
    await done.catch(() => undefined);
    expect(flagRepo(s.store).get(flag.id)!.status).toBe('open');
    expect(flagRepo(s.store).get(other.flag.id)!.status).toBe('queued');
  });

  it('reconciliation keeps a flag queued while its seeded pipeline still runs', () => {
    const s = setup();
    const { child, flag } = replacedFact(s);
    const now = new Date().toISOString();
    s.store.pipelines.insert({ id: 'pip_run', workspaceId: child, phases: ['synthesis'], nextIndex: 0, status: 'running', startedAt: now });
    const t = s.store.tasks.insert({
      id: 'tsk_q', workspaceId: child, runId: 'rrun_q', phase: 'synthesis', type: 'synthesize_recommendations', brief: 'b', model: { provider: 'claude', model: 'opus' },
      needsBrowser: false, acceptanceCriteria: [], status: 'queued', round: 1, createdAt: now,
    });
    updateFlag(s.store, flag.id, { status: 'queued', taskId: t.id, pipelineId: 'pip_run' });
    expect(reconcileQueuedFlags(s.store, flag.rootWorkspaceId)).toEqual([]);
    expect(flagRepo(s.store).get(flag.id)!.status).toBe('queued');
  });

  it('refuses while research runs on the node, and leaves the flag open', () => {
    const s = setup();
    const { child, flag } = replacedFact(s);
    const release = tryLockPipeline(s.store, child)!;
    releases.push(release);
    expect(() => resynthesizeFlag(s.deps, flag.id, { actor: 'alice' })).toThrow(PipelineBusyError);
    expect(flagRepo(s.store).get(flag.id)).toMatchObject({ status: 'open' });
    expect(listFeedback(s.store, { kind: 'evidence_flag_resynthesize' })).toEqual([]);
    expect(s.store.tasks.list({ workspaceId: child, type: 'synthesize_recommendations', status: 'queued' })).toEqual([]);
  });

  it('the pipeline, its seeded run and task are one write: a failed seed leaves no pipeline, and resume starts no orchestrator', async () => {
    const s = setup();
    const { child, flag } = replacedFact(s);
    const insert = s.store.tasks.insert.bind(s.store.tasks);
    s.store.tasks.insert = () => {
      throw new Error('disk full');
    };
    expect(() => resynthesizeFlag(s.deps, flag.id, { actor: 'alice' })).toThrow('disk full');
    s.store.tasks.insert = insert;
    expect(s.store.pipelines.list({ workspaceId: child })).toEqual([]);
    expect(s.store.researchRuns.list({ workspaceId: child })).toEqual([]);
    expect(flagRepo(s.store).get(flag.id)).toMatchObject({ status: 'open' });
    expect(listFeedback(s.store, { kind: 'evidence_flag_resynthesize' })).toEqual([]);
    // After a restart nothing of it is continued: no orchestrator (or any) run starts, and the node is free.
    resumeInterrupted(s.deps);
    await new Promise((r) => setTimeout(r, 30));
    expect(s.requests).toEqual([]);
    const release = tryLockPipeline(s.store, child);
    expect(release).toBeTruthy();
    release?.();
  });

  it('refuses an unknown flag', () => {
    const s = setup();
    expect(() => resynthesizeFlag(s.deps, 'evf_nope', { actor: 'alice' })).toThrow(/not found/);
  });

  it('a stale fact is re-checked first; when the re-check replaces it, the item gets a second flag with re-synthesize', async () => {
    const s = setup();
    const { root } = tree(s.store);
    const f = finding(s.store, root, { ttlDays: 3, createdAt: new Date(Date.now() - 10 * DAY_MS).toISOString() });
    const rec = recommendation(s.store, root, [f.id]);
    const [stale] = sweepEvidenceFlags(s.store, s.config, root).created;
    expect(stale).toMatchObject({ cause: 'fact_stale', action: 'recheck_fact' });
    s.state.pick = (req) => {
      if (req.kind === 'work') {
        return async (t: ToolClient) => {
          const a = (await t.call('save_artifact', { kind: 'text', mime: 'text/plain', content: 'Acme Pro now costs $12 a month' })) as { artifactId: string };
          await t.call('save_finding', { subject: 'Acme Pro', claim: 'Acme Pro costs $12 a month', evidence: [a.artifactId], relation: { replaces: f.id } });
          await t.call('submit_result', { summary: 'replaced', evidence: [a.artifactId] });
        };
      }
      return req.kind === 'review' ? review(10) : undefined;
    };
    const { taskId, done } = resynthesizeFlag(s.deps, stale!.id, { actor: 'alice' });
    const task = s.store.tasks.get(taskId)!;
    const origin = s.store.tasks.get(f.taskId)!;
    expect(task).toMatchObject({ type: origin.type, workspaceId: root });
    expect(task.brief).toContain(`Confirm, replace or retract fact \`${f.id}\``);
    await done;

    expect(s.store.findings.get(f.id)!.lifecycle).toBe('replaced');
    expect(flagRepo(s.store).get(stale!.id)).toMatchObject({ status: 'resolved', resolution: 'rechecked' });
    const second = listFlags(s.store, { itemId: rec.id, status: 'open' });
    expect(second.map((x) => [x.cause, x.action])).toEqual([['fact_replaced', 'resynthesize']]);
  });

  /** A run that does nothing but submit, and a review that passes it: the queued task ends. */
  const quiet = (s: ReturnType<typeof setup>) => {
    s.state.pick = (req) =>
      req.kind === 'work' ? async (t: ToolClient) => void (await t.call('submit_result', { summary: 'checked' })) : req.kind === 'review' ? review(10) : undefined;
  };

  it("a re-synthesis takes all of the item's open re-synthesize flags, not its other actions' nor another item's", async () => {
    const s = setup();
    quiet(s);
    const { root } = tree(s.store);
    const f1 = finding(s.store, root);
    const f2 = finding(s.store, root, { claim: 'Acme Team costs $30 a month' });
    const stale = finding(s.store, root, { claim: 'Acme has 3 tiers', ttlDays: 3, createdAt: new Date(Date.now() - 10 * DAY_MS).toISOString() });
    const rec = recommendation(s.store, root, [f1.id, f2.id, stale.id]);
    const other = recommendation(s.store, root, [f1.id]);
    replaceFinding(s.store, f1);
    replaceFinding(s.store, f2, 'Acme Team costs $35 a month');
    const created = sweepEvidenceFlags(s.store, s.config, root).created;
    const of = (itemId: string, citedId: string) => created.find((x) => x.itemId === itemId && x.citedId === citedId)!;
    expect(created).toHaveLength(4);
    const { taskId, done } = resynthesizeFlag(s.deps, of(rec.id, f2.id).id, { actor: 'alice' });
    const queued = listFlags(s.store, { rootWorkspaceId: root, status: 'queued' });
    expect(queued.map((x) => x.id).sort()).toEqual([of(rec.id, f1.id).id, of(rec.id, f2.id).id].sort());
    expect(queued.every((x) => x.taskId === taskId)).toBe(true);
    expect(listFlags(s.store, { rootWorkspaceId: root, status: 'open' }).map((x) => x.id).sort()).toEqual([of(rec.id, stale.id).id, of(other.id, f1.id).id].sort());
    await done;
  });

  it('a re-check takes every open re-check flag of the same fact, of every item, and no flag of another fact', async () => {
    const s = setup();
    quiet(s);
    const { root } = tree(s.store);
    const old = new Date(Date.now() - 10 * DAY_MS).toISOString();
    const f = finding(s.store, root, { ttlDays: 3, createdAt: old });
    const g = finding(s.store, root, { claim: 'Acme has 3 tiers', ttlDays: 3, createdAt: old });
    const rec1 = recommendation(s.store, root, [f.id, g.id]);
    const rec2 = recommendation(s.store, root, [f.id]);
    const created = sweepEvidenceFlags(s.store, s.config, root).created;
    const of = (itemId: string, citedId: string) => created.find((x) => x.itemId === itemId && x.citedId === citedId)!;
    expect(created.map((x) => x.action)).toEqual(['recheck_fact', 'recheck_fact', 'recheck_fact']);
    const { taskId, done } = resynthesizeFlag(s.deps, of(rec1.id, f.id).id, { actor: 'alice' });
    const queued = listFlags(s.store, { rootWorkspaceId: root, status: 'queued' });
    expect(queued.map((x) => x.id).sort()).toEqual([of(rec1.id, f.id).id, of(rec2.id, f.id).id].sort());
    expect(queued.every((x) => x.taskId === taskId)).toBe(true);
    expect(listFlags(s.store, { rootWorkspaceId: root, status: 'open' }).map((x) => x.id)).toEqual([of(rec1.id, g.id).id]);
    await done;
  });
});

describe('a flag action on an upload-derived flag (council round 5, privacy/F10)', () => {
  it('its feedback event is left out of the default export with the flag, though its target and cited ids are public: re-synthesize and "still holds"', async () => {
    const s = setup();
    const { root, child } = tree(s.store);
    // Two public competitors cite one public screenshot; the new capture of it is upload-derived.
    const a = artifact(s.store, child);
    const b = artifact(s.store, child, { uploadDerived: true });
    const one = competitor(s.store, child, [a.id], { name: 'Globex' });
    const two = competitor(s.store, child, [a.id], { name: 'Initrode' });
    whatChanged(s.store, child, [{ prev: a.id, next: b.id }]);
    const flags = sweepEvidenceFlags(s.store, s.config, root).created;
    expect(flags).toHaveLength(2);
    expect(flags.every((x) => x.uploadDerived && x.action === 'resynthesize')).toBe(true);
    const flagOf = (id: string) => flags.find((x) => x.itemId === id)!;
    s.state.pick = () => async () => undefined;
    const { taskId, done } = resynthesizeFlag(s.deps, flagOf(one.id).id, { actor: 'alice', reason: 'RESYNTHMARK the page now shows the uploaded price list' });
    await done.catch(() => undefined);
    // The event must not rest on the task's brief naming the new capture: the flag decides.
    s.store.tasks.update(taskId, { brief: 'Re-check the competitor against the current evidence.' });
    dismissFlag(s.store, flagOf(two.id).id, { actor: 'alice', reason: 'HELDMARK still fine' });
    const out = exportTrainingData(child, { store: s.store });
    expect(out).not.toContain('RESYNTHMARK');
    expect(out).not.toContain('HELDMARK');
    const all = exportTrainingData(child, { store: s.store }, true);
    expect(all).toContain('RESYNTHMARK');
    expect(all).toContain('HELDMARK');
  });

  it('a flag that is not upload-derived keeps its event in the default export', async () => {
    const s = setup();
    const { flag } = replacedFact(s);
    expect(flag.uploadDerived).toBe(false);
    s.state.pick = () => async () => undefined;
    const { done } = resynthesizeFlag(s.deps, flag.id, { actor: 'alice', reason: 'PUBLICMARK price moved' });
    await done.catch(() => undefined);
    expect(exportTrainingData(flag.workspaceId, { store: s.store })).toContain('PUBLICMARK');
  });
});

/**
 * Council round 10, test-value/F47: re-synthesizing a flag keeps on it what its chain serves when the person pressed
 * (`keepServedUploadBit` in `resynthesizeFlag`): a caption an upload-exposed run wrote that a public run replaces
 * after the press. The press's reason stays in the app (default export and both bundle levels).
 */
describe('round 10, test-value/F47: Re-synthesize keeps what the chain served', () => {
  it("pressed while an exposed run's caption stood (never served through the page): the reason stays in the app after a public run replaces it", async () => {
    const s = setup();
    const { root } = tree(s.store);
    const runOf = (exposed: boolean) => {
      const t = task(s.store, root, { phase: 'deep_dives', type: 'news_scan' });
      const runId = newId('run');
      s.store.agentRuns.insert({ id: runId, workspaceId: root, taskId: t.id, role: 'worker', model: t.model, token: runId, status: 'done', startedAt: new Date().toISOString() });
      if (exposed) {
        const upload = artifact(s.store, root, { kind: 'upload', uploadDerived: true, mime: 'text/plain' });
        recordRetrieval({ store: s.store }, { workspaceId: root, agentRunId: runId, taskId: t.id, role: 'worker' }, {
          tool: 'read_artifact', query: upload.id, scope: 'node', results: [{ id: upload.id, kind: 'artifact' }], pieces: [], tokensReturned: 10, latencyMs: 1, uploadDerived: true,
        });
      }
      return { agentRunId: runId, taskId: t.id, workspaceId: root, role: 'worker' as const, model: t.model, promptVersion: 'pv' };
    };
    // P saves the screenshot a recommendation's fact was taken again as; the flag is raised while it is public.
    const p = runOf(false);
    const again = s.artifacts.save({ workspaceId: root, kind: 'screenshot', mime: 'image/png', bytes: 'again', agentRunId: p.agentRunId, taskId: p.taskId });
    const shot = artifact(s.store, root);
    const f = finding(s.store, root, { evidence: [shot.id] });
    recommendation(s.store, root, [f.id]);
    whatChanged(s.store, root, [{ prev: shot.id, next: again.id }]);
    const [flag] = sweepEvidenceFlags(s.store, s.config, root).created;
    expect(flag).toMatchObject({ uploadDerived: false });
    // E (upload-exposed) fills the description; the person presses Re-synthesize while it stands.
    const e = runOf(true);
    s.artifacts.save({ workspaceId: root, kind: 'screenshot', mime: 'image/png', bytes: 'again', description: 'BOARDCAPTION from the deck', agentRunId: e.agentRunId, taskId: e.taskId });
    s.state.pick = () => undefined;
    const { done } = resynthesizeFlag(s.deps, flag!.id, { actor: 'alice', reason: 'REASONMARK the caption came from the board deck' });
    await done.catch(() => undefined);
    expect(flagRepo(s.store).get(flag!.id)).toMatchObject({ uploadDerived: true });
    // P replaces the caption: the chain is public again, the press's reason is not.
    expect(describeArtifact({ store: s.store, artifacts: s.artifacts, config: s.config }, p, { artifact_id: again.id, description: 'A pricing page with three plans' }).ok).toBe(true);
    const bundles = (['standard', 'with_texts'] as const).map((level) =>
      JSON.stringify(buildBundle({ store: s.store, config: s.config }, { level, appVersion: '0.1.0', platform: { os: 'darwin', arch: 'arm64', node: '25.0.0' } })),
    );
    expect([exportTrainingData(root, { store: s.store }), ...bundles].map((x) => x.includes('REASONMARK'))).toEqual([false, false, false]);
  });
});

/**
 * Council round 11, privacy/F10 (orchestrator direction): a flag keeps who wrote the labels its chain served
 * (`evidence_flag_served_writers`) when it is served and when a person acts on it, and the export judges those writers
 * at export time, so a caption by a run classified upload-exposed only after the person read it (and after a public
 * run replaced it) still keeps the person's reason in the app.
 */
describe('round 11, privacy/F10: a flag remembers who wrote what its chain served', () => {
  function world() {
    const s = setup();
    const { root } = tree(s.store);
    const runOf = () => {
      const t = task(s.store, root, { phase: 'deep_dives', type: 'news_scan' });
      const runId = newId('run');
      s.store.agentRuns.insert({ id: runId, workspaceId: root, taskId: t.id, role: 'worker', model: t.model, token: runId, status: 'done', startedAt: new Date().toISOString() });
      return { agentRunId: runId, taskId: t.id, workspaceId: root, role: 'worker' as const, model: t.model, promptVersion: 'pv' };
    };
    const p = runOf();
    const again = s.artifacts.save({ workspaceId: root, kind: 'screenshot', mime: 'image/png', bytes: 'again', agentRunId: p.agentRunId, taskId: p.taskId });
    const shot = artifact(s.store, root);
    const f = finding(s.store, root, { evidence: [shot.id] });
    recommendation(s.store, root, [f.id]);
    whatChanged(s.store, root, [{ prev: shot.id, next: again.id }]);
    const [flag] = sweepEvidenceFlags(s.store, s.config, root).created;
    // E reads a page that is public now, then fills the description of the new capture.
    const e = runOf();
    const page = artifact(s.store, root, { mime: 'text/plain', kind: 'text' });
    recordRetrieval({ store: s.store }, { workspaceId: root, agentRunId: e.agentRunId, taskId: e.taskId, role: 'worker' }, {
      tool: 'read_artifact', query: page.id, scope: 'node', results: [{ id: page.id, kind: 'artifact' }], pieces: [], tokensReturned: 10, latencyMs: 1, uploadDerived: false,
    });
    s.artifacts.save({ workspaceId: root, kind: 'screenshot', mime: 'image/png', bytes: 'again', description: 'BOARDCAPTION from the deck', agentRunId: e.agentRunId, taskId: e.taskId });
    const replace = () =>
      expect(describeArtifact({ store: s.store, artifacts: s.artifacts, config: s.config }, p, { artifact_id: again.id, description: 'A pricing page with three plans' }).ok).toBe(true);
    const outs = () => [
      exportTrainingData(root, { store: s.store }),
      ...(['standard', 'with_texts'] as const).map((level) =>
        JSON.stringify(buildBundle({ store: s.store, config: s.config }, { level, appVersion: '0.1.0', platform: { os: 'darwin', arch: 'arm64', node: '25.0.0' } })),
      ),
    ];
    return { s, root, flag: flag!, page, replace, outs };
  }

  it('acted on while the caption stood, replaced, then its writer classified: the reason leaves the default export and both bundle levels', () => {
    const { s, flag, page, replace, outs } = world();
    dismissFlag(s.store, flag.id, { actor: 'alice', reason: 'HELDMARK the caption says so' });
    expect(flagRepo(s.store).get(flag.id)).toMatchObject({ uploadDerived: false });
    replace();
    expect(outs().map((x) => x.includes('HELDMARK'))).toEqual([true, true, true]);
    s.store.artifacts.update(page.id, { uploadDerived: true });
    expect(outs().map((x) => x.includes('HELDMARK'))).toEqual([false, false, false]);
    expect(exportTrainingData(flag.workspaceId, { store: s.store }, true)).toContain('HELDMARK');
  });

  it('served while the caption stood, replaced, acted on after, then its writer classified: the reason leaves the default export and both bundle levels', () => {
    const { s, root, flag, page, replace, outs } = world();
    servedChains(s.store, root, [flagRepo(s.store).get(flag.id)!]);
    replace();
    dismissFlag(s.store, flag.id, { actor: 'alice', reason: 'HELDMARK the caption says so' });
    s.store.artifacts.update(page.id, { uploadDerived: true });
    expect(outs().map((x) => x.includes('HELDMARK'))).toEqual([false, false, false]);
  });

  it('a flag whose chain never served that caption keeps its reason when the caption\'s writer is classified', () => {
    const { s, flag, page, replace, outs } = world();
    replace();
    dismissFlag(s.store, flag.id, { actor: 'alice', reason: 'HELDMARK the page says so' });
    s.store.artifacts.update(page.id, { uploadDerived: true });
    expect(outs()[0]).toContain('HELDMARK');
  });
});
