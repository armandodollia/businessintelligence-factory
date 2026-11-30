/**
 * Council round 8, privacy/F10 (reasserted) and test-value/F39: every write of a served artifact label (title,
 * description, source URL, flow, step, note) records the run and task that wrote it (`artifact_label_writes`,
 * migration 37), through the one writer `ArtifactStore.writeLabels`, and the export's exclusion treats an artifact
 * whose row serves a label an upload-exposed run or task wrote as that task's output (`itemIsExposedOutput`). Paths:
 * `describe_artifact` (`setDescription`), a capture that creates the row, a later capture that fills an empty
 * description, and a capture that replaces the labels of a row only private research wrote.
 * Everything goes through the real artifact store, in a temporary folder.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { defaultConfig } from '../../../src/core/config/schema.js';
import { dismissFlag } from '../../../src/core/evidenceFlags/actions.js';
import { sweepEvidenceFlags } from '../../../src/core/evidenceFlags/sweep.js';
import { servedChains } from '../../../src/core/evidenceFlags/chain.js';
import { flagRepo } from '../../../src/core/evidenceFlags/store.js';
import { ArtifactStore } from '../../../src/core/evidence/artifacts.js';
import { buildBundle } from '../../../src/core/feedbackBundle/bundle.js';
import { describeArtifact } from '../../../src/core/knowledge/artifactTools.js';
import { recordRetrieval } from '../../../src/core/knowledge/retrievalLog.js';
import { registerFeedbackOutcomes } from '../../../src/core/learning/feedbackOutcomes.js';
import { exportTrainingData } from '../../../src/core/scoring/export.js';
import { itemIsExposedOutput } from '../../../src/core/knowledge/provenance.js';
import { openStore, type Store } from '../../../src/core/store/db.js';
import { newId } from '../../../src/core/store/repos.js';
import { artifact, finding, recommendation, task, tree, whatChanged } from './fixtures.js';

let store: Store;
let artifacts: ArtifactStore;
beforeEach(() => {
  store = openStore(':memory:');
  artifacts = new ArtifactStore(store, mkdtempSync(join(tmpdir(), 'bif-labels-')));
});
afterEach(() => store.close());

const config = structuredClone(defaultConfig);
const MARK = 'REASONMARK the caption came from the board deck';

/** A run of a new task; `exposed`: it read an upload first. */
function runOf(ws: string, exposed: boolean) {
  const t = task(store, ws, { phase: 'deep_dives', type: 'news_scan' });
  const runId = newId('run');
  store.agentRuns.insert({ id: runId, workspaceId: ws, taskId: t.id, role: 'worker', model: t.model, token: runId, status: 'done', startedAt: new Date().toISOString() });
  if (exposed) {
    const upload = artifact(store, ws, { kind: 'upload', uploadDerived: true, mime: 'text/plain' });
    recordRetrieval({ store }, { workspaceId: ws, agentRunId: runId, taskId: t.id, role: 'worker' }, {
      tool: 'read_artifact', query: upload.id, scope: 'node', results: [{ id: upload.id, kind: 'artifact' }], pieces: [], tokensReturned: 10, latencyMs: 1, uploadDerived: true,
    });
  }
  return { agentRunId: runId, taskId: t.id, workspaceId: ws, role: 'worker' as const, model: t.model, promptVersion: 'pv' };
}

/** A recommendation citing a screenshot that was captured again as `again` (a flag's chain shows `again`'s labels). */
function chainTo(root: string, againId: string) {
  const shot = artifact(store, root);
  const f = finding(store, root, { evidence: [shot.id] });
  recommendation(store, root, [f.id]);
  whatChanged(store, root, [{ prev: shot.id, next: againId }]);
}

/** The flag's "still holds" reason, dismissed by a person: whether it leaves the app (export, both bundle levels). */
function reasonLeaves(root: string): boolean[] {
  const [flag] = sweepEvidenceFlags(store, config, root).created;
  const release = registerFeedbackOutcomes();
  onTestFinished(release);
  dismissFlag(store, flag!.id, { actor: 'alice', reason: MARK });
  const bundles = (['standard', 'with_texts'] as const).map((level) =>
    JSON.stringify(buildBundle({ store, config }, { level, appVersion: '0.1.0', platform: { os: 'darwin', arch: 'arm64', node: '25.0.0' } })),
  );
  return [exportTrainingData(root, { store }), ...bundles].map((s) => s.includes('REASONMARK'));
}

describe('round 8, privacy/F10: describe_artifact by an upload-exposed run', () => {
  it('records the writing run; the artifact is the exposed task output and the reason quoting it stays in the app', () => {
    const { root } = tree(store);
    const public_ = runOf(root, false);
    const again = artifacts.save({ workspaceId: root, kind: 'screenshot', mime: 'image/png', bytes: 'again', agentRunId: public_.agentRunId, taskId: public_.taskId });
    const exposed = runOf(root, true);
    const r = describeArtifact({ store, artifacts, config }, exposed, { artifact_id: again.id, description: 'BOARDCAPTION the price the board deck names' });
    expect(r.ok).toBe(true);
    expect(store.db.prepare('SELECT field, agent_run_id, task_id FROM artifact_label_writes WHERE artifact_id = ?').all(again.id)).toContainEqual({
      field: 'description', agent_run_id: exposed.agentRunId, task_id: exposed.taskId,
    });
    expect(itemIsExposedOutput(store, again.id)).toBe(true);
    chainTo(root, again.id);
    expect(reasonLeaves(root)).toEqual([false, false, false]);
  });

  it('by a public run: the artifact stays public and the reason is exported', () => {
    const { root } = tree(store);
    const public_ = runOf(root, false);
    const again = artifacts.save({ workspaceId: root, kind: 'screenshot', mime: 'image/png', bytes: 'again', agentRunId: public_.agentRunId, taskId: public_.taskId });
    runOf(root, true);
    expect(describeArtifact({ store, artifacts, config }, runOf(root, false), { artifact_id: again.id, description: 'A pricing page with three plans' }).ok).toBe(true);
    expect(itemIsExposedOutput(store, again.id)).toBe(false);
    chainTo(root, again.id);
    expect(reasonLeaves(root)).toEqual([true, true, true]);
  });
});

describe('round 8, test-value/F39: captures by an upload-exposed run', () => {
  it('label only: a later exposed capture that fills the empty description of an existing screenshot', () => {
    const { root } = tree(store);
    const public_ = runOf(root, false);
    const again = artifacts.save({ workspaceId: root, kind: 'screenshot', mime: 'image/png', bytes: 'again', agentRunId: public_.agentRunId, taskId: public_.taskId });
    const exposed = runOf(root, true);
    const filled = artifacts.save({ workspaceId: root, kind: 'screenshot', mime: 'image/png', bytes: 'again', description: 'BOARDCAPTION from the deck', agentRunId: exposed.agentRunId, taskId: exposed.taskId });
    expect(filled).toMatchObject({ id: again.id, description: 'BOARDCAPTION from the deck' });
    expect(itemIsExposedOutput(store, again.id)).toBe(true);
    chainTo(root, again.id);
    expect(reasonLeaves(root)).toEqual([false, false, false]);
  });

  it('a later exposed capture whose description the row does not take (it has one) leaves it public', () => {
    const { root } = tree(store);
    const public_ = runOf(root, false);
    const again = artifacts.save({ workspaceId: root, kind: 'screenshot', mime: 'image/png', bytes: 'again', description: 'A public caption', agentRunId: public_.agentRunId, taskId: public_.taskId });
    const exposed = runOf(root, true);
    artifacts.save({ workspaceId: root, kind: 'screenshot', mime: 'image/png', bytes: 'again', description: 'BOARDCAPTION from the deck', agentRunId: exposed.agentRunId, taskId: exposed.taskId });
    expect(itemIsExposedOutput(store, again.id)).toBe(false);
  });

  it('a capture that replaces the labels of a row only private research wrote', () => {
    const { root } = tree(store);
    const privateTask = task(store, root, { phase: 'stakeholders' as never, type: 'own_stakeholders' as never });
    const again = artifacts.save({ workspaceId: root, kind: 'screenshot', mime: 'image/png', bytes: 'again', title: 'Private title', taskId: privateTask.id });
    const exposed = runOf(root, true);
    // The capture row of this save holds no label (only the write record does), so only the label write binds it.
    const { captureId } = artifacts.capture({ workspaceId: root, kind: 'screenshot', mime: 'image/png', bytes: 'again', title: 'BOARDTITLE', agentRunId: exposed.agentRunId, taskId: exposed.taskId });
    store.db.prepare('UPDATE artifact_captures SET title = NULL, agent_run_id = NULL, task_id = NULL WHERE id = ?').run(captureId);
    expect(store.artifacts.get(again.id)).toMatchObject({ title: 'BOARDTITLE' });
    expect(itemIsExposedOutput(store, again.id)).toBe(true);
  });

  it('created only: an exposed capture that creates the row with no labels', () => {
    const { root } = tree(store);
    const exposed = runOf(root, true);
    const again = artifacts.save({ workspaceId: root, kind: 'screenshot', mime: 'image/png', bytes: 'again', agentRunId: exposed.agentRunId, taskId: exposed.taskId });
    expect(itemIsExposedOutput(store, again.id)).toBe(true);
    chainTo(root, again.id);
    expect(reasonLeaves(root)).toEqual([false, false, false]);
  });
});

describe('round 9, privacy/F10: what a flag served stays on the flag', () => {
  /** P saves the screenshot, the flag is raised while it is public; E (upload-exposed) fills its description. */
  function servedExposedThenReplaced() {
    const { root } = tree(store);
    const p = runOf(root, false);
    const again = artifacts.save({ workspaceId: root, kind: 'screenshot', mime: 'image/png', bytes: 'again', agentRunId: p.agentRunId, taskId: p.taskId });
    chainTo(root, again.id);
    const [flag] = sweepEvidenceFlags(store, config, root).created;
    expect(flag).toMatchObject({ uploadDerived: false });
    const e = runOf(root, true);
    artifacts.save({ workspaceId: root, kind: 'screenshot', mime: 'image/png', bytes: 'again', description: 'BOARDCAPTION from the deck', agentRunId: e.agentRunId, taskId: e.taskId });
    return { root, p, again, flag: flag! };
  }

  /** The person's "still holds" reason on `flagId`: whether it leaves the app (export, both bundle levels). */
  function dismissedReasonLeaves(root: string, flagId: string): boolean[] {
    const release = registerFeedbackOutcomes();
    onTestFinished(release);
    dismissFlag(store, flagId, { actor: 'alice', reason: MARK });
    const bundles = (['standard', 'with_texts'] as const).map((level) =>
      JSON.stringify(buildBundle({ store, config }, { level, appVersion: '0.1.0', platform: { os: 'darwin', arch: 'arm64', node: '25.0.0' } })),
    );
    return [exportTrainingData(root, { store }), ...bundles].map((s) => s.includes('REASONMARK'));
  }

  it('test-value/F44: P replaces the description E wrote (describe_artifact): the artifact is public again for an ordinary export', () => {
    const { root, p, again } = servedExposedThenReplaced();
    expect(itemIsExposedOutput(store, again.id)).toBe(true);
    expect(describeArtifact({ store, artifacts, config }, p, { artifact_id: again.id, description: 'A pricing page with three plans' }).ok).toBe(true);
    expect(itemIsExposedOutput(store, again.id)).toBe(false);
    expect(exportTrainingData(root, { store })).toContain(again.id);
  });

  it('the probe: the chain was served with E\'s caption, P replaced it, the reason stays in the app', () => {
    const { root, p, again, flag } = servedExposedThenReplaced();
    const [served] = servedChains(store, root, [flagRepo(store).get(flag.id)!]);
    expect(served!.chain.map((l) => l.refLabel ?? l.label).join('\n')).toContain('BOARDCAPTION');
    expect(describeArtifact({ store, artifacts, config }, p, { artifact_id: again.id, description: 'A pricing page with three plans' }).ok).toBe(true);
    expect(flagRepo(store).get(flag.id)).toMatchObject({ uploadDerived: true });
    expect(dismissedReasonLeaves(root, flag.id)).toEqual([false, false, false]);
  });

  it('acted on while E\'s caption stood (never served through the page): the reason stays in the app after P replaces it', () => {
    const { root, p, again, flag } = servedExposedThenReplaced();
    const release = registerFeedbackOutcomes();
    onTestFinished(release);
    dismissFlag(store, flag.id, { actor: 'alice', reason: MARK });
    expect(describeArtifact({ store, artifacts, config }, p, { artifact_id: again.id, description: 'A pricing page with three plans' }).ok).toBe(true);
    const bundles = (['standard', 'with_texts'] as const).map((level) =>
      JSON.stringify(buildBundle({ store, config }, { level, appVersion: '0.1.0', platform: { os: 'darwin', arch: 'arm64', node: '25.0.0' } })),
    );
    expect([exportTrainingData(root, { store }), ...bundles].map((s) => s.includes('REASONMARK'))).toEqual([false, false, false]);
  });

  it('a flag served only public text stays public: its reason is exported', () => {
    const { root } = tree(store);
    const p = runOf(root, false);
    const again = artifacts.save({ workspaceId: root, kind: 'screenshot', mime: 'image/png', bytes: 'again', description: 'A public caption', agentRunId: p.agentRunId, taskId: p.taskId });
    chainTo(root, again.id);
    const [flag] = sweepEvidenceFlags(store, config, root).created;
    servedChains(store, root, [flag!]);
    expect(flagRepo(store).get(flag!.id)).toMatchObject({ uploadDerived: false });
    expect(dismissedReasonLeaves(root, flag!.id)).toEqual([true, true, true]);
  });
});
