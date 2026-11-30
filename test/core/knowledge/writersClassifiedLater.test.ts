/**
 * Council round 11, orchestrator direction (the class behind rounds 8 to 11): upload provenance of served text this
 * branch writes is decided from WHO wrote it, at read and export time, never from a bit set when it was written. For
 * each surface (a flow step's expected text, an artifact's caption, what a flag's chain served, an entity's name, a
 * merged alias) the text is written while its writer is public; then the writer is classified upload-exposed later,
 * by a read logged through a tool or through its prompt whose item an upload of identical bytes classifies. The
 * default export, both bundle levels, the reviewer's prompt (where its line can carry the text) and the plants'
 * privacy check (`LessonPrivacy.blocked`, which plant candidates, the start gate and the replay ask) then treat it as
 * upload-derived. Each surface is checked public before the classification, so nothing passes by being excluded
 * from the start.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { dismissFlag } from '../../../src/core/evidenceFlags/actions.js';
import { servedChains } from '../../../src/core/evidenceFlags/chain.js';
import { flagRepo } from '../../../src/core/evidenceFlags/store.js';
import { sweepEvidenceFlags } from '../../../src/core/evidenceFlags/sweep.js';
import { mergeEntitiesAsUser, renameEntityAsUser, setIncludeOverride } from '../../../src/core/feedback/actions.js';
import { recordFeedback } from '../../../src/core/feedback/events.js';
import { buildBundle } from '../../../src/core/feedbackBundle/bundle.js';
import { saveFlow, type FlowStepInput, type SaveFlowInput } from '../../../src/core/flows/flows.js';
import type { RunContext } from '../../../src/core/harness/tokens.js';
import { describeArtifact } from '../../../src/core/knowledge/artifactTools.js';
import { ensureEntity } from '../../../src/core/knowledge/entityKeys.js';
import { recordPromptReads } from '../../../src/core/knowledge/promptReads.js';
import { recordRetrieval } from '../../../src/core/knowledge/retrievalLog.js';
import { LessonPrivacy } from '../../../src/core/learning/lessons/privacy.js';
import { applyTaskStatus } from '../../../src/core/research/outputs.js';
import { reviewContext } from '../../../src/core/research/reviewLoop.js';
import { exportTrainingData } from '../../../src/core/scoring/export.js';
import type { Store } from '../../../src/core/store/db.js';
import { newId } from '../../../src/core/store/repos.js';
import type { Task } from '../../../src/core/types.js';
import { artifact, finding, recommendation, task, tree, whatChanged } from '../evidenceFlags/fixtures.js';
import { researchSetup } from '../helpers/research.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

type Classification = 'a tool read' | 'a prompt read';
const CLASSIFICATIONS: readonly Classification[] = ['a tool read', 'a prompt read'];

function world(how: Classification) {
  const s = researchSetup(opened);
  const { root } = tree(s.store);
  /** A worker run of a task of the root (a new task unless one is given). */
  const runOf = (t: Task = task(s.store, root, { phase: 'deep_dives', type: 'news_scan', status: 'running' })): RunContext => {
    const id = newId('run');
    s.store.agentRuns.insert({ id, workspaceId: root, taskId: t.id, role: 'worker', model: t.model, token: id, status: 'done', startedAt: new Date().toISOString() });
    return { agentRunId: id, taskId: t.id, workspaceId: root, role: 'worker', model: t.model, promptVersion: 'pv' };
  };
  /**
   * The writer: a run that read a page that is public now (through a tool or its prompt). `classify` then makes that
   * page upload-derived (an upload of identical bytes), so the run is upload-exposed from then on.
   */
  const writer = (t?: Task) => {
    const ctx = runOf(t);
    const page = s.artifacts.save({ workspaceId: root, kind: 'text', mime: 'text/plain', bytes: `page read by ${ctx.agentRunId}` });
    const read = { query: 'pages', scope: 'node' as const, results: [{ id: page.id, kind: 'artifact' as const }], pieces: [], tokensReturned: 10, uploadDerived: false };
    if (how === 'a tool read') recordRetrieval({ store: s.store }, ctx, { ...read, tool: 'read_artifact', latencyMs: 1 });
    else recordPromptReads({ store: s.store }, ctx, [read]);
    return { ctx, classify: () => void s.store.artifacts.update(page.id, { uploadDerived: true }) };
  };
  const bundles = () =>
    (['standard', 'with_texts'] as const).map((level) =>
      JSON.stringify(buildBundle({ store: s.store, config: s.config }, { level, appVersion: '0.1.0', platform: { os: 'darwin', arch: 'arm64', node: '25.0.0' } })),
    );
  /** Where `mark` is: the default export, the export with uploads, and both bundle levels. */
  const where = (mark: string) => {
    const [standard, withTexts] = bundles();
    return {
      export: exportTrainingData(root, { store: s.store }).includes(mark),
      withUploads: exportTrainingData(root, { store: s.store }, true).includes(mark),
      standard: standard!.includes(mark),
      withTexts: withTexts!.includes(mark),
    };
  };
  const blocked = (id: string) => new LessonPrivacy(s.store).blocked(id);
  return { s, root, runOf, writer, where, blocked };
}

const OUT = { export: false, withUploads: true, standard: false, withTexts: false };

describe.each(CLASSIFICATIONS)('round 11: a writer classified upload-exposed later, by %s', (how) => {
  it("a flow step's expected text a confirming walk wrote: export, bundles, the owner's reviewer prompt and the plant check", () => {
    const { s, root, writer, where, blocked } = world(how);
    const steps: FlowStepInput[] = [{ action: 'Open the sign-up page', observation: 'A form with 12 fields' }];
    const input = (extra: Partial<SaveFlowInput> = {}): SaveFlowInput => ({
      subject: { kind: 'company', name: 'Acme' }, flowTypeKey: 'sign_up', variant: 'Email', primary: true, name: 'Sign up', goal: 'Create an account', reachedGoal: true, steps, ...extra,
    });
    const end = (t: Task) => s.store.transaction(() => applyTaskStatus(s.store, s.store.tasks.update(t.id, { status: 'verified', submittedRound: 1 }), 'verified'));
    const owner = task(s.store, root, { phase: 'deep_dives', type: 'flow_walkthrough', status: 'running' });
    const saved = saveFlow(s.store, { workspaceId: root, taskId: owner.id, taskRound: 1 }, input());
    if (!saved.saved) throw new Error('not saved');
    s.store.tasks.update(owner.id, { result: { summary: 'walked' } });
    end(owner);
    const walk = task(s.store, root, { phase: 'deep_dives', type: 'flow_walkthrough', status: 'running' });
    const w = writer(walk);
    saveFlow(s.store, { workspaceId: root, taskId: walk.id, taskRound: 1, agentRunId: w.ctx.agentRunId }, input({ steps: [{ ...steps[0]!, expected: 'A short form', expectation: 'not_met', mismatch: 'asked_more' }] }));
    end(walk);
    recordFeedback(s.store, { workspaceId: root, actor: 'alice', kind: 'flow_override', targetType: 'flow', targetId: saved.flow.id, reason: 'FLOWMARK the form is long' });
    const reviewerRead = () => reviewContext({ store: s.store, config: s.config }, s.store.tasks.get(owner.id)!).outputsRead!;
    expect(reviewerRead().uploadDerived).toBe(false);
    expect(blocked(saved.flow.id)).toBe(false);
    expect(where('FLOWMARK')).toMatchObject({ export: true });

    w.classify();
    expect(where('FLOWMARK')).toEqual(OUT);
    expect(reviewerRead()).toMatchObject({ uploadDerived: true, results: expect.arrayContaining([{ id: saved.flow.id, kind: 'flow' }]) });
    expect(blocked(saved.flow.id)).toBe(true);
  });

  it("an artifact's caption: an action on a finding citing it leaves export and bundles, and the plant check blocks the artifact and the finding", () => {
    const { s, root, writer, where, blocked } = world(how);
    const shot = artifact(s.store, root);
    const w = writer();
    // The writer captures the same bytes again and fills the empty caption.
    s.artifacts.save({ workspaceId: root, kind: 'screenshot', mime: 'image/png', bytes: 'pricing page', agentRunId: w.ctx.agentRunId, taskId: w.ctx.taskId });
    const captioned = s.artifacts.save({ workspaceId: root, kind: 'screenshot', mime: 'image/png', bytes: 'pricing page', description: 'Pricing, from the deck', agentRunId: w.ctx.agentRunId, taskId: w.ctx.taskId });
    expect(captioned.description).toBe('Pricing, from the deck');
    const f = finding(s.store, root, { evidence: [captioned.id, shot.id] });
    setIncludeOverride(s.store, 'finding', f.id, false, { actor: 'alice', reason: 'CAPTIONMARK the caption says so' });
    expect(blocked(captioned.id)).toBe(false);
    expect(blocked(f.id)).toBe(false);
    expect(where('CAPTIONMARK')).toMatchObject({ export: true });

    w.classify();
    expect(where('CAPTIONMARK')).toEqual(OUT);
    expect(blocked(captioned.id)).toBe(true);
    expect(blocked(f.id)).toBe(true); // the finding citing it too, as the export excludes it
    expect(blocked(shot.id)).toBe(false);
  });

  it("what a flag's chain served (a caption replaced since): the reason leaves export and bundles, and the lessons' check blocks the flag", () => {
    const { s, root, runOf, writer, where, blocked } = world(how);
    const p = runOf();
    const again = s.artifacts.save({ workspaceId: root, kind: 'screenshot', mime: 'image/png', bytes: 'again', agentRunId: p.agentRunId, taskId: p.taskId });
    const shot = artifact(s.store, root);
    const f = finding(s.store, root, { evidence: [shot.id] });
    recommendation(s.store, root, [f.id]);
    whatChanged(s.store, root, [{ prev: shot.id, next: again.id }]);
    const [flag] = sweepEvidenceFlags(s.store, s.config, root).created;
    const w = writer();
    s.artifacts.save({ workspaceId: root, kind: 'screenshot', mime: 'image/png', bytes: 'again', description: 'BOARDCAPTION', agentRunId: w.ctx.agentRunId, taskId: w.ctx.taskId });
    servedChains(s.store, root, [flagRepo(s.store).get(flag!.id)!]);
    expect(describeArtifact({ store: s.store, artifacts: s.artifacts, config: s.config }, p, { artifact_id: again.id, description: 'A pricing page with three plans' })).toMatchObject({ ok: true });
    dismissFlag(s.store, flag!.id, { actor: 'alice', reason: 'FLAGMARK the caption says so' });
    expect(blocked(flag!.id)).toBe(false);
    expect(where('FLAGMARK')).toMatchObject({ export: true });

    w.classify();
    expect(where('FLAGMARK')).toEqual(OUT);
    expect(blocked(flag!.id)).toBe(true);
  });

  it("an entity's name only the writer's record attests: the rename event leaves export and bundles, and the plant check blocks the name", () => {
    const { s, root, writer, where, blocked } = world(how);
    const page = artifact(s.store, root, { kind: 'text', mime: 'text/plain' });
    const e = ensureEntity(s.store, { rootWorkspaceId: root, workspaceId: root, kind: 'competitor', name: 'Vandelay' }).entity;
    const w = writer();
    finding(s.store, root, { taskId: w.ctx.taskId!, evidence: [page.id], entityId: e.id });
    renameEntityAsUser(s.store, e.id, 'Vandelay', { actor: 'alice', reason: 'NAMEMARK their own spelling' });
    expect(blocked(e.id)).toBe(false);
    expect(where('NAMEMARK')).toMatchObject({ export: true });

    w.classify();
    expect(where('NAMEMARK')).toEqual(OUT);
    expect(blocked(e.id)).toBe(true);
  });

  it("a merged alias only the writer's record attests: the merge event leaves export and bundles, and the plant check blocks the merged row", () => {
    const { s, root, writer, where, blocked } = world(how);
    const page = artifact(s.store, root, { kind: 'text', mime: 'text/plain' });
    const survivor = ensureEntity(s.store, { rootWorkspaceId: root, workspaceId: root, kind: 'competitor', name: 'Globex' }).entity;
    finding(s.store, root, { evidence: [page.id], entityId: survivor.id });
    const loser = ensureEntity(s.store, { rootWorkspaceId: root, workspaceId: root, kind: 'competitor', name: 'Kramerica' }).entity;
    const w = writer();
    finding(s.store, root, { taskId: w.ctx.taskId!, evidence: [page.id], entityId: loser.id });
    expect(mergeEntitiesAsUser(s.store, survivor.id, loser.id, { actor: 'alice', reason: 'ALIASMARK the same company' }).survivor.aliases).toEqual(['Kramerica']);
    expect(blocked(loser.id)).toBe(false);
    expect(where('ALIASMARK')).toMatchObject({ export: true });

    w.classify();
    expect(where('ALIASMARK')).toEqual(OUT);
    expect(blocked(loser.id)).toBe(true);
    expect(blocked(survivor.id)).toBe(false);
  });
});
