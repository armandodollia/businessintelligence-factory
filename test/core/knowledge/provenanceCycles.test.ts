/**
 * Council round 12, correctness/F25: the upload provenance walk is one cycle-safe walk. A run that read a competitor's
 * card and then wrote a flow's expected text for that competitor makes a cycle: the flow is judged by its writer run,
 * the run by what it read (the competitor's entity), the entity by the records that reference it (the flow). Every
 * entry point (`itemIsUploadDerived`, the export's exclusion, the export itself) must answer, not recurse forever, and
 * an upload anywhere on the cycle still makes the records that rest on it upload-derived.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { saveFlow, type SaveFlowInput } from '../../../src/core/flows/flows.js';
import type { RunContext } from '../../../src/core/harness/tokens.js';
import { ensureEntity } from '../../../src/core/knowledge/entityKeys.js';
import { entityIsUploadOnly, itemIsUploadDerived } from '../../../src/core/knowledge/provenance.js';
import { recordRetrieval, runIsUploadExposed } from '../../../src/core/knowledge/retrievalLog.js';
import { LessonPrivacy } from '../../../src/core/learning/lessons/privacy.js';
import { exportExclusion, exportTrainingData } from '../../../src/core/scoring/export.js';
import type { Store } from '../../../src/core/store/db.js';
import { newId } from '../../../src/core/store/repos.js';
import { artifact, competitor, task, tree } from '../evidenceFlags/fixtures.js';
import { researchSetup } from '../helpers/research.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

function world() {
  const s = researchSetup(opened);
  const { root } = tree(s.store);
  const page = artifact(s.store, root);
  const rival = ensureEntity(s.store, { rootWorkspaceId: root, workspaceId: root, kind: 'competitor', name: 'Rival Co' }).entity;
  const card = competitor(s.store, root, [page.id], { name: 'Rival Co', entityId: rival.id });
  const walk = task(s.store, root, { phase: 'deep_dives', type: 'flow_walkthrough', status: 'running' });
  const runId = newId('run');
  s.store.agentRuns.insert({ id: runId, workspaceId: root, taskId: walk.id, role: 'worker', model: walk.model, token: runId, status: 'done', startedAt: new Date().toISOString() });
  const ctx: RunContext = { agentRunId: runId, taskId: walk.id, workspaceId: root, role: 'worker', model: walk.model, promptVersion: 'pv' };
  // The run reads the competitor's card (its entity and the competitor record are the card's results) ...
  recordRetrieval({ store: s.store }, ctx, {
    tool: 'get_card', query: 'Rival Co', scope: 'node', latencyMs: 1, pieces: [], tokensReturned: 10, uploadDerived: false,
    results: [{ id: rival.id, kind: 'entity' }, { id: card.id, kind: 'record' }],
  });
  // ... then saves a flow of that competitor, with an expectation, in the same run.
  const input: SaveFlowInput = {
    subject: { id: rival.id }, flowTypeKey: 'sign_up', variant: 'Email', primary: true, name: 'Sign up', goal: 'Create an account', reachedGoal: true,
    steps: [{ action: 'Open the sign-up page', observation: 'A form with 12 fields', expected: 'A short form', expectation: 'not_met', mismatch: 'asked_more' }],
  };
  const saved = saveFlow(s.store, { workspaceId: root, taskId: walk.id, taskRound: 1, agentRunId: runId }, input);
  if (!saved.saved) throw new Error('not saved');
  return { s, root, page, rival, card, runId, flowId: saved.flow.id };
}

describe('round 12: the upload provenance walk is cycle-safe (correctness/F25)', () => {
  it('the probe: a card read, then save_flow with an expectation for that competitor; every entry point answers', () => {
    const { s, root, rival, card, runId, flowId } = world();
    expect(itemIsUploadDerived(s.store, flowId)).toBe(false);
    expect(itemIsUploadDerived(s.store, rival.id)).toBe(false);
    expect(itemIsUploadDerived(s.store, card.id)).toBe(false);
    expect(runIsUploadExposed(s.store, runId)).toBe(false);
    expect(entityIsUploadOnly(s.store, rival.id)).toBe(false);
    const ex = exportExclusion(s.store);
    expect(ex.has(flowId)).toBe(false);
    expect(ex.has(rival.id)).toBe(false);
    expect(new LessonPrivacy(s.store).blocked(flowId)).toBe(false);
    expect(() => exportTrainingData(root, { store: s.store })).not.toThrow();
  });

  it('an upload on the cycle still reaches every record resting on it, from every entry point', () => {
    const { s, root, page, rival, card, runId, flowId } = world();
    s.store.artifacts.update(page.id, { uploadDerived: true }); // the competitor's only evidence is an upload now
    expect(itemIsUploadDerived(s.store, card.id)).toBe(true);
    expect(runIsUploadExposed(s.store, runId)).toBe(true); // it read the card
    expect(itemIsUploadDerived(s.store, flowId)).toBe(true); // its writer is exposed
    const ex = exportExclusion(s.store);
    expect(ex.has(flowId)).toBe(true);
    expect(ex.has(card.id)).toBe(true);
    expect(new LessonPrivacy(s.store).blocked(flowId)).toBe(true);
    expect(() => exportTrainingData(root, { store: s.store })).not.toThrow();
    // The entity's name: the competitor record is upload-derived, the flow is its writer's (exposed) output.
    expect(entityIsUploadOnly(s.store, rival.id)).toBe(true);
  });

  it('a generic cycle: two runs that each read the other one\'s flow, both flows naming one entity, terminate with one answer per id', () => {
    const { s, root, rival, flowId } = world();
    // A second walk reads the first flow and writes a second flow of the same competitor; the first run reads it back.
    const walk2 = task(s.store, root, { phase: 'deep_dives', type: 'flow_walkthrough', status: 'running' });
    const run2 = newId('run');
    s.store.agentRuns.insert({ id: run2, workspaceId: root, taskId: walk2.id, role: 'worker', model: walk2.model, token: run2, status: 'done', startedAt: new Date().toISOString() });
    const ctx2: RunContext = { agentRunId: run2, taskId: walk2.id, workspaceId: root, role: 'worker', model: walk2.model, promptVersion: 'pv' };
    recordRetrieval({ store: s.store }, ctx2, {
      tool: 'get_card', query: 'Rival Co', scope: 'node', latencyMs: 1, pieces: [], tokensReturned: 10, uploadDerived: false,
      results: [{ id: flowId, kind: 'flow' }, { id: rival.id, kind: 'entity' }],
    });
    const second = saveFlow(s.store, { workspaceId: root, taskId: walk2.id, taskRound: 1, agentRunId: run2 }, {
      subject: { id: rival.id }, flowTypeKey: 'pricing', variant: 'Web', primary: true, name: 'Pricing', goal: 'See the price', reachedGoal: true,
      steps: [{ action: 'Open pricing', observation: 'Three plans', expected: 'Two plans', expectation: 'not_met', mismatch: 'other' }],
    });
    if (!second.saved) throw new Error('not saved');
    const ids = [flowId, second.flow.id, rival.id];
    const first = ids.map((id) => itemIsUploadDerived(s.store, id));
    expect(first).toEqual([false, false, false]);
    expect(ids.map((id) => exportExclusion(s.store).has(id))).toEqual([false, false, false]);
    expect(() => exportTrainingData(root, { store: s.store })).not.toThrow();
  });
});
