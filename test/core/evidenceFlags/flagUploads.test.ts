/**
 * Whether a flag served upload-derived text is decided by one function over its whole chain (council round 6,
 * privacy/F10 reasserted): `flagServesUpload` applies the export's exclusion rules (`itemIsUploadDerived`,
 * upload exposure of the run or task that wrote a link) to every id and ref of the chain, not only the stored bits
 * of the artifact and fact rows. The sweep stores it on a new flag; the default export, the feedback bundle and the
 * user persona learning prompt all check an event's flags with it.
 *
 * The probe: a fact is replaced by a version that cites a public page, written by a task whose run read an upload.
 * The replacing fact's own `upload_derived` bit is 0, but the export treats it as an output of an exposed task, and
 * the chain shows its text to the person who then writes a reason.
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { registerFeedbackOutcomes } from '../../../src/core/learning/feedbackOutcomes.js';
import { defaultConfig } from '../../../src/core/config/schema.js';
import { dismissFlag } from '../../../src/core/evidenceFlags/actions.js';
import { flagRepo } from '../../../src/core/evidenceFlags/store.js';
import { sweepEvidenceFlags } from '../../../src/core/evidenceFlags/sweep.js';
import { buildBundle } from '../../../src/core/feedbackBundle/bundle.js';
import { DEFAULT_ACTOR, recordFeedback } from '../../../src/core/feedback/events.js';
import { recordRetrieval, runIsUploadExposed } from '../../../src/core/knowledge/retrievalLog.js';
import { exportTrainingData } from '../../../src/core/scoring/export.js';
import { openStore, type Store } from '../../../src/core/store/db.js';
import { newId } from '../../../src/core/store/repos.js';
import { openInteractions } from '../../../src/core/userPersona/interactions.js';
import { runUserPersonaLearning, userLearningPrompt } from '../../../src/core/userPersona/learn.js';
import { personaLearningToolHandlers } from '../../../src/core/personas/learn.js';
import { researchSetup } from '../helpers/research.js';
import { userPersonaSettings } from '../../../src/core/userPersona/settings.js';
import { artifact, finding, recommendation, replaceFinding, task, tree, whatChanged } from './fixtures.js';

let store: Store;
beforeEach(() => {
  store = openStore(':memory:');
});
afterEach(() => store.close());

const config = structuredClone(defaultConfig);
const MARK = 'REASONMARK the new price came from the board deck';

/** A task one of whose runs read an upload (an upload-exposed task). */
function exposedTask(ws: string, store: Store) {
  const t = task(store, ws, { phase: 'deep_dives', type: 'news_scan' });
  const runId = newId('run');
  store.agentRuns.insert({ id: runId, workspaceId: ws, taskId: t.id, role: 'worker', model: t.model, token: runId, status: 'done', startedAt: new Date().toISOString() });
  const upload = artifact(store, ws, { kind: 'upload', uploadDerived: true, mime: 'text/plain' });
  recordRetrieval({ store }, { workspaceId: ws, agentRunId: runId, taskId: t.id, role: 'worker' }, {
    tool: 'read_artifact', query: upload.id, scope: 'node', results: [{ id: upload.id, kind: 'artifact' }], pieces: [], tokensReturned: 10, latencyMs: 1, uploadDerived: true,
  });
  return t;
}

/** A recommendation whose fact was replaced by a version an exposed task wrote, citing a public page. */
function probe(s: Store = store) {
  const store = s;
  const { root } = tree(store);
  const page = artifact(store, root);
  const f = finding(store, root, { evidence: [page.id] });
  const rec = recommendation(store, root, [f.id]);
  const next = replaceFinding(store, f, 'Acme Pro costs $14 a month');
  store.findings.update(next.id, { taskId: exposedTask(root, store).id });
  expect(store.findings.get(next.id)!.uploadDerived ?? false).toBe(false);
  const [flag] = sweepEvidenceFlags(store, config, root).created;
  return { root, rec, flag: flag! };
}

describe('a flag whose replacing fact was written by an upload-exposed task', () => {
  it('is upload-derived when the sweep records it', () => {
    const { flag } = probe();
    expect(flag).toMatchObject({ cause: 'fact_replaced', uploadDerived: true });
  });

  it('a public chain stays not upload-derived', () => {
    const { root } = tree(store);
    const f = finding(store, root, { evidence: [artifact(store, root).id] });
    recommendation(store, root, [f.id]);
    replaceFinding(store, f);
    expect(sweepEvidenceFlags(store, config, root).created[0]).toMatchObject({ uploadDerived: false });
  });

  it('its "still holds" reason is out of the default export and the feedback bundle, also for a flag stored before the rule', () => {
    const { root, flag } = probe();
    // As a flag recorded before this rule: its stored bit is 0; the check at export time decides.
    flagRepo(store).update(flag.id, { uploadDerived: false });
    // The "still holds" outcome copies the reason into its evidence (the bundle's outcomes section).
    const release = registerFeedbackOutcomes();
    onTestFinished(release);
    // A re-synthesize event names its flags by id only (as `resynthesizeFlag` records it).
    recordFeedback(store, {
      workspaceId: flag.workspaceId, actor: 'alice', kind: 'evidence_flag_resynthesize', targetType: flag.itemType, targetId: flag.itemId,
      afterJson: { flagId: flag.id, flagIds: [flag.id], action: flag.action, taskId: 'tsk_x', pipelineId: 'pip_x', researchRunId: 'rrun_x' }, reason: 'RESYNTHMARK board deck price',
    });
    dismissFlag(store, flag.id, { actor: 'alice', reason: MARK });
    expect(JSON.stringify(store.db.prepare('SELECT evidence_json FROM decision_outcomes').all())).toContain('REASONMARK');
    for (const mark of ['REASONMARK', 'RESYNTHMARK']) {
      expect(exportTrainingData(root, { store })).not.toContain(mark);
      expect(exportTrainingData(root, { store }, true)).toContain(mark);
      for (const level of ['standard', 'with_texts'] as const) {
        const bundle = buildBundle({ store, config }, { level, appVersion: '0.1.0', platform: { os: 'darwin', arch: 'arm64', node: '25.0.0' } });
        expect(JSON.stringify(bundle)).not.toContain(mark);
      }
    }
  });

  it('the user persona learning prompt shows the event by id and stance only, so no learning Decision can quote it', () => {
    const { root, rec, flag } = probe();
    flagRepo(store).update(flag.id, { uploadDerived: false });
    dismissFlag(store, flag.id, { actor: DEFAULT_ACTOR, reason: MARK });
    // Enough other actions on other things for the gate.
    for (let i = 0; i < 12; i++) {
      recordFeedback(store, { workspaceId: root, kind: 'include_override', targetType: 'finding', targetId: `fnd_${i % 6}`, afterJson: { include: false }, reason: 'PUBLICMARK one source' });
    }
    const settings = userPersonaSettings(config);
    const open = openInteractions(store, settings, root, DEFAULT_ACTOR, new Date(Date.now() + 60_000));
    const event = open.find((x) => x.kind === 'evidence_flag_dismiss')!;
    expect(event.refs).toEqual(expect.arrayContaining([rec.id, flag.id]));
    const { prompt, shown } = userLearningPrompt(store, config, root, DEFAULT_ACTOR, open);
    expect(shown).toContain(event.id);
    expect(prompt).toContain('PUBLICMARK');
    expect(prompt).not.toContain('REASONMARK');
    expect(prompt).toMatch(new RegExp(`^- ${event.id} accept$`, 'm'));
  });
});

describe('a user persona learning run over such an event', () => {
  const opened: Store[] = [];
  afterEach(() => {
    for (const x of opened.splice(0)) x.close();
  });

  it('logs no Decision that quotes the reason: the default export has none of it', async () => {
    const t = researchSetup(opened, { extraHandlers: () => personaLearningToolHandlers() });
    const { root, flag } = probe(t.store);
    flagRepo(t.store).update(flag.id, { uploadDerived: false });
    dismissFlag(t.store, flag.id, { actor: DEFAULT_ACTOR, reason: MARK });
    for (let i = 0; i < 12; i++) {
      recordFeedback(t.store, { workspaceId: root, kind: 'include_override', targetType: 'finding', targetId: `fnd_${i % 6}`, afterJson: { include: false }, reason: 'PUBLICMARK one source' });
    }
    // The run quotes every reason it was shown in a Decision.
    t.state.pick = (req) =>
      req.role === 'retro'
        ? async (tc) => {
            const reasons = [...req.prompt.matchAll(/reason: (.*)$/gm)].map((m) => m[1]!).join(' | ');
            await tc.call('log_decision', { what: 'read the actions', why: reasons, confidence: 0.5 });
          }
        : undefined;
    const report = await runUserPersonaLearning(t.deps, root, { now: new Date(Date.now() + 60_000) });
    expect(report.userLearningRuns).toBe(1);
    const out = exportTrainingData(root, { store: t.store });
    expect(out).toContain('PUBLICMARK');
    expect(out).not.toContain('REASONMARK');
  });
});

describe('round 7, privacy/F10: a screenshot whose title a run wrote after it read an upload', () => {
  /** A recommendation citing a screenshot that was captured again by an upload-exposed task's run (its title written there). */
  function capturedByExposedRun(s: Store, opts: { sameTitle?: boolean } = {}) {
    const { root } = tree(s);
    const shot = artifact(s, root);
    const f = finding(s, root, { evidence: [shot.id] });
    const rec = recommendation(s, root, [f.id]);
    const t = exposedTask(root, s);
    const run = s.agentRuns.list({ taskId: t.id })[0]!;
    const again = artifact(s, root, { title: opts.sameTitle ? 'Pricing page' : 'BOARDTITLE price from the board deck' });
    s.db
      .prepare('INSERT INTO artifact_captures (id, artifact_id, workspace_id, agent_run_id, task_id, run_id, title, captured_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(newId('cap'), again.id, root, run.id, t.id, t.runId, again.title ?? null, new Date().toISOString());
    whatChanged(s, root, [{ prev: shot.id, next: again.id }]);
    return { root, rec, again };
  }

  it('the export treats the capture as an output of the exposed task: the flag served upload-derived text', () => {
    const { root } = capturedByExposedRun(store);
    const [flag] = sweepEvidenceFlags(store, config, root).created;
    expect(flag).toMatchObject({ uploadDerived: true });
  });

  it('its "still holds" reason is out of the default export and both bundle levels, also for a flag stored before the rule', () => {
    const { root } = capturedByExposedRun(store);
    const [flag] = sweepEvidenceFlags(store, config, root).created;
    flagRepo(store).update(flag!.id, { uploadDerived: false });
    const release = registerFeedbackOutcomes();
    onTestFinished(release);
    dismissFlag(store, flag!.id, { actor: 'alice', reason: MARK });
    expect(exportTrainingData(root, { store })).not.toContain('REASONMARK');
    expect(exportTrainingData(root, { store }, true)).toContain('REASONMARK');
    for (const level of ['standard', 'with_texts'] as const) {
      const bundle = buildBundle({ store, config }, { level, appVersion: '0.1.0', platform: { os: 'darwin', arch: 'arm64', node: '25.0.0' } });
      expect(JSON.stringify(bundle)).not.toContain('REASONMARK');
    }
  });

  it('a capture by an exposed run whose labels the row does not serve leaves the screenshot exported', () => {
    const { root } = tree(store);
    const shot = artifact(store, root);
    const t = exposedTask(root, store);
    const run = store.agentRuns.list({ taskId: t.id })[0]!;
    // A later capture of the same bytes by the exposed run: the row keeps the first capture's labels.
    store.db
      .prepare("INSERT INTO artifact_captures (id, artifact_id, workspace_id, captured_at) VALUES (?, ?, ?, '2026-01-01T00:00:00Z')")
      .run(newId('cap'), shot.id, root);
    store.db
      .prepare('INSERT INTO artifact_captures (id, artifact_id, workspace_id, agent_run_id, task_id, title, captured_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(newId('cap'), shot.id, root, run.id, t.id, 'BOARDTITLE', new Date().toISOString());
    const f = finding(store, root, { evidence: [shot.id] });
    recommendation(store, root, [f.id]);
    const again = artifact(store, root);
    whatChanged(store, root, [{ prev: shot.id, next: again.id }]);
    expect(sweepEvidenceFlags(store, config, root).created[0]).toMatchObject({ uploadDerived: false });
  });
});

/**
 * Council round 17, privacy/F10 (b): a user persona learning run's prompt read lists the flags of the events it showed
 * (`evf_` ids). A flag whose chain is classified upload-derived after the run read its reason exposes the run, so its
 * Decision quoting the reason leaves the default export.
 */
describe('round 17: a learning run that read a flag\'s reason, the flag classified later', () => {
  const opened: Store[] = [];
  afterEach(() => {
    for (const x of opened.splice(0)) x.close();
  });

  it('is upload-exposed, and its Decision quoting the reason is not in the default export', async () => {
    const t = researchSetup(opened, { extraHandlers: () => personaLearningToolHandlers() });
    const { root } = tree(t.store);
    const page = artifact(t.store, root);
    const f = finding(t.store, root, { evidence: [page.id] });
    recommendation(t.store, root, [f.id]);
    const next = replaceFinding(t.store, f, 'Acme Pro costs $14 a month');
    // The replacing fact's task is public when the flag is raised and its reason read.
    const writer = task(t.store, root, { phase: 'deep_dives', type: 'news_scan' });
    const writerRun = newId('run');
    t.store.agentRuns.insert({ id: writerRun, workspaceId: root, taskId: writer.id, role: 'worker', model: writer.model, token: writerRun, status: 'done', startedAt: new Date().toISOString() });
    t.store.findings.update(next.id, { taskId: writer.id });
    const [flag] = sweepEvidenceFlags(t.store, config, root).created;
    expect(flag).toMatchObject({ uploadDerived: false });
    dismissFlag(t.store, flag!.id, { actor: DEFAULT_ACTOR, reason: MARK });
    for (let i = 0; i < 12; i++) {
      recordFeedback(t.store, { workspaceId: root, kind: 'include_override', targetType: 'finding', targetId: `fnd_${i % 6}`, afterJson: { include: false }, reason: 'PUBLICMARK one source' });
    }
    t.state.pick = (req) =>
      req.role === 'retro'
        ? async (tc) => {
            const reasons = [...req.prompt.matchAll(/reason: (.*)$/gm)].map((m) => m[1]!).join(' | ');
            await tc.call('log_decision', { what: 'read the actions', why: reasons, confidence: 0.5 });
          }
        : undefined;
    expect((await runUserPersonaLearning(t.deps, root, { now: new Date(Date.now() + 60_000) })).userLearningRuns).toBe(1);
    expect(exportTrainingData(root, { store: t.store })).toContain('REASONMARK');
    const learner = (t.store.db.prepare("SELECT id FROM agent_runs WHERE role = 'retro'").get() as { id: string }).id;
    expect(runIsUploadExposed(t.store, learner)).toBe(false);

    // The writer's run reads an upload: the flag's chain now serves an exposed task's output.
    const upload = artifact(t.store, root, { kind: 'upload', uploadDerived: true, mime: 'text/plain' });
    recordRetrieval({ store: t.store }, { workspaceId: root, agentRunId: writerRun, taskId: writer.id, role: 'worker' }, {
      tool: 'read_artifact', query: upload.id, scope: 'node', results: [{ id: upload.id, kind: 'artifact' }], pieces: [], tokensReturned: 10, latencyMs: 1, uploadDerived: true,
    });
    expect(runIsUploadExposed(t.store, learner)).toBe(true);
    expect(exportTrainingData(root, { store: t.store })).not.toContain('REASONMARK');
    expect(exportTrainingData(root, { store: t.store }, true)).toContain('REASONMARK');
  });
});
