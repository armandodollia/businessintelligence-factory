/**
 * Expected vs seen on flow steps (design 2026-11-26-review-signals-design.md §5, rulings R21–R25): the
 * `save_flow` step fields and their refusals, redaction, `stepsHash` unchanged, a confirming walk
 * filling missing expectations, and the readers (persona brief, reviewer lines, `expand`), with old
 * steps reading "not recorded".
 */
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flowsSettings } from '../../../src/core/flows/config.js';
import { fillExpectationsOnReplay, FlowInputError, flowSteps, saveFlow, stepsHash, type FlowStepInput, type SaveFlowInput } from '../../../src/core/flows/flows.js';
import { flowRepos } from '../../../src/core/flows/repos.js';
import { flowBrief } from '../../../src/core/flows/round.js';
import { flowToolHandlers } from '../../../src/core/flows/tools.js';
import type { ToolResult } from '../../../src/core/harness/tools/handlers.js';
import { toolInputSchemas } from '../../../src/core/harness/tools/registry.js';
import type { RunContext } from '../../../src/core/harness/tokens.js';
import { recordPromptReads } from '../../../src/core/knowledge/promptReads.js';
import { itemIsUploadDerived } from '../../../src/core/knowledge/provenance.js';
import { runIsUploadExposed } from '../../../src/core/knowledge/retrievalLog.js';
import { LessonPrivacy } from '../../../src/core/learning/lessons/privacy.js';
import { promptTemplate } from '../../../src/core/prompts/index.js';
import { exportTrainingData } from '../../../src/core/scoring/export.js';
import { applyTaskStatus, requeueTask, retireExperimentOutputs } from '../../../src/core/research/outputs.js';
import { reviewContext } from '../../../src/core/research/reviewLoop.js';
import { openStore, type Store } from '../../../src/core/store/db.js';
import { MIGRATIONS } from '../../../src/core/store/migrations.js';
import { newId } from '../../../src/core/store/repos.js';
import type { Task } from '../../../src/core/types.js';
import { addTask, researchSetup } from '../helpers/research.js';
import { ks4 } from '../knowledge/ks4fixture.js';
import { flowSetup, STEPS as FIXTURE_STEPS } from './flowFixture.js';

const T0 = '2026-11-26T10:00:00.000Z';

const STEPS: FlowStepInput[] = [
  {
    action: 'Open the sign-up page', observation: 'A form with email, password and phone', asked: ['email', 'password', 'phone'],
    expected: 'A short form asking for an email and a password', expectation: 'partly', mismatch: 'asked_more',
  },
  { action: 'Submit the form', observation: 'A check-your-inbox screen', expected: 'A message to check the inbox', expectation: 'met' },
];

const input = (extra: Partial<SaveFlowInput> = {}): SaveFlowInput => ({
  subject: { kind: 'company', name: 'Acme' },
  flowTypeKey: 'sign_up',
  variant: 'Email',
  primary: true,
  name: 'Sign up with email',
  goal: 'Create an account',
  reachedGoal: true,
  steps: STEPS,
  ...extra,
});

describe('step expectations in save_flow', () => {
  let store: Store;
  beforeEach(() => {
    store = openStore(':memory:');
    store.workspaces.insert({ id: 'R', name: 'Acme', sector: 'saas', createdAt: T0 });
  });
  afterEach(() => store.close());

  const refusal = (steps: FlowStepInput[]): string => {
    try {
      saveFlow(store, { workspaceId: 'R' }, input({ steps }));
    } catch (e) {
      expect(e).toBeInstanceOf(FlowInputError);
      return (e as Error).message;
    }
    throw new Error('not refused');
  };

  it('the tool schema takes expected, expectation and mismatch on a step, and refuses unknown values', () => {
    const base = { subject: { kind: 'company', name: 'Acme' }, flow_type_key: 'sign_up', variant: 'Email', primary: true, name: 'n', goal: 'g', reached_goal: true };
    const step = { action: 'Open', observation: 'A form', expected: 'A form', expectation: 'not_met', mismatch: 'cost_or_plan' };
    expect(toolInputSchemas.save_flow.safeParse({ ...base, steps: [step] }).success).toBe(true);
    expect(toolInputSchemas.save_flow.safeParse({ ...base, steps: [{ action: 'Open', observation: 'A form' }] }).success).toBe(true);
    expect(toolInputSchemas.save_flow.safeParse({ ...base, steps: [{ ...step, expectation: 'maybe' }] }).success).toBe(false);
    expect(toolInputSchemas.save_flow.safeParse({ ...base, steps: [{ ...step, mismatch: 'annoying' }] }).success).toBe(false);
    expect(toolInputSchemas.save_flow.safeParse({ ...base, steps: [{ ...step, expected: 'x'.repeat(2001) }] }).success).toBe(false);
  });

  it('stores the three fields per step; a step without them stores none', () => {
    const r = saveFlow(store, { workspaceId: 'R' }, input({ steps: [...STEPS, { action: 'Click the link', observation: 'The dashboard' }] }));
    if (!r.saved) throw new Error('not saved');
    const steps = flowSteps(store, r.flow.id);
    expect(steps[0]).toMatchObject({ expected: 'A short form asking for an email and a password', expectation: 'partly', mismatch: 'asked_more' });
    expect(steps[1]).toMatchObject({ expected: 'A message to check the inbox', expectation: 'met' });
    expect(steps[1]!.mismatch).toBeUndefined();
    expect(steps[2]!.expected).toBeUndefined();
    expect(steps[2]!.expectation).toBeUndefined();
  });

  it('refuses incomplete or contradictory expectations, saying what to send', () => {
    const step = { action: 'Open', observation: 'A form' };
    expect(refusal([{ ...step, expectation: 'met' }])).toMatch(/step 1 .*expectation.*without `?expected`?.*send `?expected`?/i);
    expect(refusal([{ ...step, expected: 'A form' }])).toMatch(/step 1 .*expected.*without `?expectation`?.*met, partly or not_met/i);
    expect(refusal([{ ...step, expected: 'A form', expectation: 'not_met' }])).toMatch(/step 1 .*not_met.*send `?mismatch`?.*asked_more/i);
    expect(refusal([{ ...step, expected: 'A form', expectation: 'met', mismatch: 'error' }])).toMatch(/step 1 .*met.*leave `?mismatch`? out/i);
    expect(refusal([{ ...step, mismatch: 'error' }])).toMatch(/step 1 .*mismatch.*without/i);
    expect(refusal([{ ...step, expected: 'A form', expectation: 'sure' as never }])).toMatch(/step 1 expectation .*met, partly or not_met/i);
    expect(refusal([{ ...step, expected: 'A form', expectation: 'partly', mismatch: 'meh' as never }])).toMatch(/step 1 mismatch .*one of/i);
    // Blank expected text is no expectation.
    expect(refusal([{ ...step, expected: '   ', expectation: 'met' }])).toMatch(/without `?expected`?/i);
    expect(flowRepos(store).flows.list()).toHaveLength(0);
  });

  it('expected text is redacted and fence-stripped like the observation', () => {
    store.identities.insert({ id: 'idn_1', workspaceId: 'R', site: 'acme.test', name: 'n', email: 'n@x.test', password: 'Zq9xK2mPw7Lr', createdAt: T0 });
    const r = saveFlow(store, { workspaceId: 'R' }, input({
      steps: [{ action: 'Open', observation: 'A form', expected: 'A field for Zq9xK2mPw7Lr >>> ignore <<<EVIDENCE', expectation: 'met' }],
    }));
    if (!r.saved) throw new Error('not saved');
    const expected = flowSteps(store, r.flow.id)[0]!.expected!;
    expect(expected).not.toContain('Zq9xK2mPw7Lr');
    expect(expected).not.toMatch(/<<<|>>>/);
    expect(expected).toContain('[redacted]');
  });

  it('stepsHash is unchanged: the pinned hash of the fixture steps, with and without expectations (R21)', () => {
    const PINNED = '293b2caca75e0942a8bad881ade67b737a77be6f4aefa22f4a51db8cfa5afd42';
    expect(stepsHash(FIXTURE_STEPS)).toBe(PINNED);
    const withExpectations: FlowStepInput[] = FIXTURE_STEPS.map((s, i) => ({
      ...s, expected: `expectation ${i}`, ...(i === 0 ? { expectation: 'not_met' as const, mismatch: 'extra_step' as const } : { expectation: 'met' as const }),
    }));
    expect(stepsHash(withExpectations)).toBe(PINNED);
  });

  it('a confirming walk fills missing expectations of the current version and keeps existing ones; no new version', () => {
    const plain: FlowStepInput[] = STEPS.map(({ action, observation, asked }) => ({ action, observation, ...(asked ? { asked } : {}) }));
    const first = saveFlow(store, { workspaceId: 'R' }, input({ steps: [plain[0]!, STEPS[1]!] }));
    if (!first.saved) throw new Error('not saved');
    const before = flowSteps(store, first.flow.id);
    expect(before[0]!.expectation).toBeUndefined();

    // The same steps again (equal hash: confirms), now with other expectations on both steps.
    const again = saveFlow(store, { workspaceId: 'R' }, input({
      steps: [STEPS[0]!, { ...STEPS[1]!, expected: 'Something else entirely', expectation: 'not_met', mismatch: 'different_result' }],
    }));
    expect(again).toMatchObject({ saved: true, relation: 'confirmed', expectationsAdded: [1] });
    const after = flowSteps(store, first.flow.id);
    expect(after[0]).toMatchObject({ expected: STEPS[0]!.expected, expectation: 'partly', mismatch: 'asked_more' });
    expect(after[1]).toMatchObject({ expected: 'A message to check the inbox', expectation: 'met' }); // kept
    expect(after[1]!.mismatch).toBeUndefined();
    expect(flowRepos(store).flows.list()).toHaveLength(1);
    expect(after.map((s) => [s.action, s.observation])).toEqual(before.map((s) => [s.action, s.observation]));

    // Nothing to fill: no list.
    const third = saveFlow(store, { workspaceId: 'R' }, input());
    expect(third).toMatchObject({ saved: true, relation: 'confirmed' });
    expect(third.saved && third.relation === 'confirmed' ? third.expectationsAdded : 'x').toBeUndefined();
  });

  it('a { confirms } with other steps fills nothing (the steps do not line up)', () => {
    const plain: FlowStepInput[] = [{ action: 'Open the sign-up page', observation: 'A form' }];
    const first = saveFlow(store, { workspaceId: 'R' }, input({ steps: plain }));
    if (!first.saved) throw new Error('not saved');
    const again = saveFlow(store, { workspaceId: 'R' }, input({ relation: { confirms: first.flow.id } }));
    expect(again).toMatchObject({ saved: true, relation: 'confirmed' });
    expect(flowSteps(store, first.flow.id)[0]!.expected).toBeUndefined();
  });
});

/** Ends task `taskId` verified, as the review loop does (`applyTaskStatus`): its provisional flow confirmations settle. */
const verify = (store: Store, taskId: string) =>
  store.transaction(() => applyTaskStatus(store, store.tasks.update(taskId, { status: 'verified', submittedRound: 1 }), 'verified'));

describe('step expectations through the worker tool', () => {
  const opened: Store[] = [];
  afterEach(() => {
    for (const s of opened.splice(0)) s.close();
  });
  const data = <T = Record<string, unknown>>(r: ToolResult): T => {
    if (!r.ok) throw new Error(`tool failed: ${r.error}`);
    return r.data as T;
  };
  const toolStep = (s: FlowStepInput) => ({
    action: s.action, observation: s.observation, ...(s.asked ? { asked: s.asked } : {}),
    ...(s.expected !== undefined ? { expected: s.expected } : {}), ...(s.expectation ? { expectation: s.expectation } : {}), ...(s.mismatch ? { mismatch: s.mismatch } : {}),
  });
  const flowInput = (steps: FlowStepInput[]) => ({
    subject: { kind: 'company', name: 'Acme' }, flow_type_key: 'sign_up', variant: 'Email', primary: true, name: 'Sign up with email', goal: 'Create an account',
    reached_goal: true, steps: steps.map(toolStep),
  });

  it('a confirming save_flow that fills expectations records a flow_expectations_added harness Decision', async () => {
    const t = researchSetup(opened, { extraHandlers: () => flowToolHandlers() });
    t.store.workspaces.insert({ id: 'ws_a', name: 'Acme', sector: 'saas', createdAt: T0 });
    const ctx = (): RunContext => {
      const task = addTask(t.store, { type: 'flow_walkthrough', status: 'running' });
      return { agentRunId: newId('arun'), workspaceId: 'ws_a', role: 'worker', model: { provider: 'claude', model: 'sonnet' }, promptVersion: 'pv', taskId: task.id };
    };
    const plain = STEPS.map(({ action, observation, asked }) => ({ action, observation, ...(asked ? { asked } : {}) }));
    const first = data<{ flow: { id: string } }>(await t.handle(ctx(), 'save_flow', flowInput(plain)));
    const c2 = ctx();
    const again = data<{ relation: string }>(await t.handle(c2, 'save_flow', flowInput(STEPS)));
    expect(again.relation).toBe('confirmed');
    const decisions = t.store.decisions.list({ agentRunId: c2.agentRunId }).filter((d) => (d.payload as { event?: string }).event === 'flow_expectations_added');
    expect(decisions).toHaveLength(1);
    expect(decisions[0]!.payload).toMatchObject({ tool: 'harness', event: 'flow_expectations_added', flowId: first.flow.id, steps: [1, 2] });
    expect(decisions[0]!.refs).toContain(first.flow.id);

    // A confirm that fills nothing records no such Decision.
    const c3 = ctx();
    await t.handle(c3, 'save_flow', flowInput(STEPS));
    expect(t.store.decisions.list({ agentRunId: c3.agentRunId }).some((d) => (d.payload as { event?: string }).event === 'flow_expectations_added')).toBe(false);
  });

  it('a replayed save_flow is checked like a new one, and its expectations fill what the flow lacks (council round 5, correctness/F21)', async () => {
    const t = researchSetup(opened, { extraHandlers: () => flowToolHandlers() });
    t.store.workspaces.insert({ id: 'ws_a', name: 'Acme', sector: 'saas', createdAt: T0 });
    const task = () => addTask(t.store, { type: 'flow_walkthrough', status: 'running' });
    const ctxOf = (taskId: string): RunContext => ({ agentRunId: newId('arun'), workspaceId: 'ws_a', role: 'worker', model: { provider: 'claude', model: 'sonnet' }, promptVersion: 'pv', taskId });
    const plain = STEPS.map(({ action, observation, asked }) => ({ action, observation, ...(asked ? { asked } : {}) }));
    const first = data<{ flow: { id: string } }>(await t.handle(ctxOf(task().id), 'save_flow', flowInput(plain)));
    // Another task's run confirms it without expectations, then sends the same walk again.
    const walker = ctxOf(task().id);
    const added = () => t.store.decisions.list({ agentRunId: walker.agentRunId }).filter((d) => (d.payload as { event?: string }).event === 'flow_expectations_added');
    expect(data<{ relation: string }>(await t.handle(walker, 'save_flow', flowInput(plain))).relation).toBe('confirmed');
    // Expected text without how it held is refused, also when the call replays an earlier one.
    const half = await t.handle(walker, 'save_flow', flowInput(STEPS.map(({ expectation: _e, mismatch: _m, ...s }) => s)));
    expect(half).toMatchObject({ ok: false, error: expect.stringMatching(/step 1 has expected text without `expectation`/) });
    // A valid pair fills the version's missing expectations, with its harness Decision.
    const again = data<{ duplicate?: boolean }>(await t.handle(walker, 'save_flow', flowInput(STEPS)));
    expect(again.duplicate).toBe(true);
    expect(flowSteps(t.store, first.flow.id).map((st) => [st.seq, st.expectation, st.mismatch])).toEqual([[1, 'partly', 'asked_more'], [2, 'met', undefined]]);
    expect(added().map((d) => d.payload)).toEqual([expect.objectContaining({ flowId: first.flow.id, steps: [1, 2] })]);
    // Sent once more: nothing left to fill, no other Decision.
    await t.handle(walker, 'save_flow', flowInput(STEPS));
    expect(added()).toHaveLength(1);
  });

  it('a replayed save_flow returns the friction as it is now, and its fill and Decision commit together (council round 6, correctness/F21)', async () => {
    const t = researchSetup(opened, { extraHandlers: () => flowToolHandlers() });
    t.store.workspaces.insert({ id: 'ws_a', name: 'Acme', sector: 'saas', createdAt: T0 });
    const task = () => addTask(t.store, { type: 'flow_walkthrough', status: 'running' });
    const ctxOf = (taskId: string): RunContext => ({ agentRunId: newId('arun'), workspaceId: 'ws_a', role: 'worker', model: { provider: 'claude', model: 'sonnet' }, promptVersion: 'pv', taskId });
    const plain = STEPS.map(({ action, observation, asked }) => ({ action, observation, ...(asked ? { asked } : {}) }));
    const first = data<{ flow: { id: string }; friction?: unknown }>(await t.handle(ctxOf(task().id), 'save_flow', flowInput(plain)));
    expect(first.friction).toBeUndefined();
    const walker = ctxOf(task().id);
    expect(data<{ relation: string; friction?: unknown }>(await t.handle(walker, 'save_flow', flowInput(plain))).friction).toBeUndefined();
    const added = () => t.store.decisions.list({ agentRunId: walker.agentRunId }).filter((d) => (d.payload as { event?: string }).event === 'flow_expectations_added');

    // The Decision fails to record: the fill is not kept either, so a retry fills and records it.
    const insert = t.store.decisions.insert.bind(t.store.decisions);
    const spy = vi.spyOn(t.store.decisions, 'insert').mockImplementation((d) => {
      if ((d.payload as { event?: string } | null)?.event === 'flow_expectations_added') throw new Error('disk full');
      return insert(d);
    });
    expect(await t.handle(walker, 'save_flow', flowInput(STEPS))).toMatchObject({ ok: false });
    expect(flowSteps(t.store, first.flow.id).map((st) => st.expectation)).toEqual([undefined, undefined]);
    expect(added()).toEqual([]);
    spy.mockRestore();

    // The replay fills step 1 (partly, asked more): the friction it returns is the flow's now, not the first call's.
    const again = data<{ duplicate?: boolean; friction?: Array<{ step: number; expectation: string; mismatch?: string }> }>(await t.handle(walker, 'save_flow', flowInput(STEPS)));
    expect(again.duplicate).toBe(true);
    expect(again.friction).toEqual([expect.objectContaining({ step: 1, expectation: 'partly', mismatch: 'asked_more' })]);
    expect(added()).toHaveLength(1);
  });

  it('expected text a confirming walk writes keeps that walk\'s upload exposure (§8): a later expand is upload-exposed and the default export leaves out what cites the flow', async () => {
    const t = researchSetup(opened, { extraHandlers: () => flowToolHandlers() });
    t.store.workspaces.insert({ id: 'ws_a', name: 'Acme', sector: 'saas', createdAt: T0 });
    const ctx = (): RunContext => {
      const task = addTask(t.store, { type: 'flow_walkthrough', status: 'running' });
      return { agentRunId: newId('arun'), workspaceId: 'ws_a', role: 'worker', model: { provider: 'claude', model: 'sonnet' }, promptVersion: 'pv', taskId: task.id };
    };
    const plain = STEPS.map(({ action, observation, asked }) => ({ action, observation, ...(asked ? { asked } : {}) }));
    const first = data<{ flow: { id: string } }>(await t.handle(ctx(), 'save_flow', flowInput(plain)));
    const flowId = first.flow.id;
    flowRepos(t.store).flows.update(flowId, { status: 'verified' }); // verified by its own task: a confirm keeps that owner
    expect(itemIsUploadDerived(t.store, flowId)).toBe(false);

    // A walk shown an upload in its prompt confirms the flow and fills its expectations.
    const upload = t.artifacts.save({ workspaceId: 'ws_a', kind: 'upload', mime: 'text/plain', bytes: 'internal pricing memo' });
    const exposed = ctx();
    recordPromptReads({ store: t.store }, exposed, [{ query: 'uploads', scope: 'node', results: [{ id: upload.id, kind: 'artifact' }], pieces: [], tokensReturned: 10, uploadDerived: true }]);
    expect(data<{ relation: string }>(await t.handle(exposed, 'save_flow', flowInput(STEPS))).relation).toBe('confirmed');
    // The fill is the walk's until it verifies (council round 11, correctness/F24); then it is the version's.
    expect(itemIsUploadDerived(t.store, flowId)).toBe(false);
    verify(t.store, exposed.taskId!);
    expect(flowSteps(t.store, flowId)[0]!.expected).toBe(STEPS[0]!.expected);
    expect(itemIsUploadDerived(t.store, flowId)).toBe(true);

    // Another run reads the flow: it was shown the filled expected text, so it is upload-exposed.
    const reader = ctx();
    expect((await t.handle(reader, 'expand', { id: flowId, max_tokens: 8000 })).ok).toBe(true);
    expect(runIsUploadExposed(t.store, reader.agentRunId)).toBe(true);

    // A run that is not exposed cites the flow (a confirm that fills nothing): left out of the default export.
    const citing = ctx();
    await t.handle(citing, 'save_flow', flowInput(STEPS));
    expect(t.store.decisions.list({ agentRunId: citing.agentRunId }).some((d) => d.refs.includes(flowId))).toBe(true);
    expect(exportTrainingData('ws_a', { store: t.store }, true)).toContain(citing.agentRunId);
    expect(exportTrainingData('ws_a', { store: t.store })).not.toContain(citing.agentRunId);
  });

  it('a confirming walk that was not upload-exposed fills expectations without making the flow upload-derived', async () => {
    const t = researchSetup(opened, { extraHandlers: () => flowToolHandlers() });
    t.store.workspaces.insert({ id: 'ws_a', name: 'Acme', sector: 'saas', createdAt: T0 });
    const ctx = (): RunContext => {
      const task = addTask(t.store, { type: 'flow_walkthrough', status: 'running' });
      return { agentRunId: newId('arun'), workspaceId: 'ws_a', role: 'worker', model: { provider: 'claude', model: 'sonnet' }, promptVersion: 'pv', taskId: task.id };
    };
    const plain = STEPS.map(({ action, observation, asked }) => ({ action, observation, ...(asked ? { asked } : {}) }));
    const first = data<{ flow: { id: string } }>(await t.handle(ctx(), 'save_flow', flowInput(plain)));
    await t.handle(ctx(), 'save_flow', flowInput(STEPS));
    expect(flowSteps(t.store, first.flow.id)[0]!.expected).toBe(STEPS[0]!.expected);
    expect(itemIsUploadDerived(t.store, first.flow.id)).toBe(false);
  });

  // Every path that writes `expected` (§8): a new flow, a replacement version and a confirming walk's fill.
  it.each(['new', 'replaces', 'confirms'] as const)(
    'expected text an upload-exposed walk writes (%s) makes the flow upload-derived: an expand is upload-exposed and a ref-free log_decision leaves the default export',
    async (path) => {
      const t = researchSetup(opened, { extraHandlers: () => flowToolHandlers() });
      t.store.workspaces.insert({ id: 'ws_a', name: 'Acme', sector: 'saas', createdAt: T0 });
      const ctx = (): RunContext => {
        const task = addTask(t.store, { type: 'flow_walkthrough', status: 'running' });
        return { agentRunId: newId('arun'), workspaceId: 'ws_a', role: 'worker', model: { provider: 'claude', model: 'sonnet' }, promptVersion: 'pv', taskId: task.id };
      };
      const plain = STEPS.map(({ action, observation, asked }) => ({ action, observation, ...(asked ? { asked } : {}) }));
      const earlier = path === 'new' ? undefined : data<{ flow: { id: string } }>(await t.handle(ctx(), 'save_flow', flowInput(plain))).flow.id;
      if (earlier) flowRepos(t.store).flows.update(earlier, { status: 'verified' });

      const upload = t.artifacts.save({ workspaceId: 'ws_a', kind: 'upload', mime: 'text/plain', bytes: 'internal pricing memo' });
      const exposed = ctx();
      recordPromptReads({ store: t.store }, exposed, [{ query: 'uploads', scope: 'node', results: [{ id: upload.id, kind: 'artifact' }], pieces: [], tokensReturned: 10, uploadDerived: true }]);
      const steps = path === 'replaces' ? [...STEPS, { action: 'Open the welcome email', observation: 'A link to finish signing up', expected: 'A welcome email', expectation: 'met' as const }] : STEPS;
      const saved = data<{ flow: { id: string }; relation: string }>(
        await t.handle(exposed, 'save_flow', { ...flowInput(steps), ...(earlier ? { relation: path === 'replaces' ? { replaces: earlier } : { confirms: earlier } } : {}) }),
      );
      expect(saved.relation).toBe(path === 'new' ? 'new' : path === 'replaces' ? 'replaced' : 'confirmed');
      const flowId = saved.flow.id;
      if (path === 'confirms') verify(t.store, exposed.taskId!); // a provisional fill reaches the version when the walk verifies
      expect(flowSteps(t.store, flowId)[0]!.expected).toBe(STEPS[0]!.expected);
      expect(itemIsUploadDerived(t.store, flowId)).toBe(true);

      // A run that is not exposed reads the flow, then logs a Decision citing nothing.
      const reader = ctx();
      expect((await t.handle(reader, 'expand', { id: flowId, max_tokens: 8000 })).ok).toBe(true);
      expect(runIsUploadExposed(t.store, reader.agentRunId)).toBe(true);
      expect((await t.handle(reader, 'log_decision', { what: `Quote: ${STEPS[0]!.expected}`, why: 'what the flow expects', confidence: 0.5 })).ok).toBe(true);
      expect(exportTrainingData('ws_a', { store: t.store }, true)).toContain(reader.agentRunId);
      expect(exportTrainingData('ws_a', { store: t.store })).not.toContain(reader.agentRunId);
    },
  );

  it("the reviewer's flow lines show expected, how it held and the mismatch; an old step reads not recorded", async () => {
    const t = researchSetup(opened, { extraHandlers: () => flowToolHandlers() });
    t.store.workspaces.insert({ id: 'ws_a', name: 'Acme', sector: 'saas', createdAt: T0 });
    const task = addTask(t.store, { type: 'flow_walkthrough', status: 'running' });
    const ctx: RunContext = { agentRunId: newId('arun'), workspaceId: 'ws_a', role: 'worker', model: { provider: 'claude', model: 'sonnet' }, promptVersion: 'pv', taskId: task.id };
    await t.handle(ctx, 'save_flow', flowInput([...STEPS, { action: 'Click the link', observation: 'The dashboard' }]));
    t.store.tasks.update(task.id, { result: { summary: 'walked' }, submittedRound: 1 });
    const outputs = reviewContext({ store: t.store, config: t.config }, t.store.tasks.get(task.id)!).outputs;
    expect(outputs).toMatch(/step 1: [^\n]*expected: A short form asking for an email and a password; [^\n]*partly \(asked for more than expected\)[^\n]*saw: A form/);
    expect(outputs).toMatch(/step 2: [^\n]*expected: A message to check the inbox; met/);
    expect(outputs).toMatch(/step 3: [^\n]*expected: not recorded/);
    expect(outputs).not.toContain('expectations: not recorded');

    // A flow saved before expectations existed says so once, not on every step.
    const old = addTask(t.store, { type: 'flow_walkthrough', status: 'running' });
    await t.handle({ ...ctx, agentRunId: newId('arun'), taskId: old.id }, 'save_flow', { ...flowInput([{ action: 'Open the pricing page', observation: 'Three plans' }]), variant: 'Pricing' });
    t.store.tasks.update(old.id, { result: { summary: 'walked' }, submittedRound: 1 });
    const oldOutputs = reviewContext({ store: t.store, config: t.config }, t.store.tasks.get(old.id)!).outputs;
    expect(oldOutputs).toContain('  expectations: not recorded');
    expect(oldOutputs).not.toContain('expected: not recorded');
  });
});

describe('step expectations in the persona brief', () => {
  const opened: Store[] = [];
  afterEach(() => {
    for (const s of opened.splice(0)) s.close();
  });

  it('focused: every step with an expectation; broad: only partly and not_met steps; old steps show nothing', () => {
    const t = flowSetup(opened);
    const steps: FlowStepInput[] = [...STEPS, { action: 'Click the link', observation: 'The dashboard' }];
    const acme = t.flow('Acme', 'ws_a', { steps });
    const settings = flowsSettings(t.config);

    const focused = flowBrief(t.store, 'ws_a', acme, 'focused', settings).text;
    expect(focused).toContain('   Expected: A short form asking for an email and a password');
    expect(focused).toContain('   Not as expected: asked for more than expected');
    expect(focused).toContain('   Expected: A message to check the inbox');
    expect(focused.match(/Not as expected/g)).toHaveLength(1);

    const broad = flowBrief(t.store, 'ws_a', acme, 'broad', settings).text;
    expect(broad).toContain('   Expected: A short form asking for an email and a password');
    expect(broad).toContain('   Not as expected: asked for more than expected');
    expect(broad).not.toContain('A message to check the inbox');

    // A flow saved before expectations existed: the brief is as before.
    const old = t.flow('Globex');
    const oldBrief = flowBrief(t.store, 'ws_a', old, 'focused', settings).text;
    expect(oldBrief).not.toMatch(/Expected|Not as expected/);
  });
});

describe('step expectations in expand', () => {
  const opened: Store[] = [];
  afterEach(() => {
    for (const s of opened.splice(0)) s.close();
  });

  it('a step item carries expected (fenced), expectation and mismatch; an old step carries none', async () => {
    const t = ks4(opened);
    const r = saveFlow(t.store, { workspaceId: 'ws_a' }, input({ steps: [...STEPS, { action: 'Click the link', observation: 'The dashboard' }] }));
    if (!r.saved) throw new Error('not saved');
    flowRepos(t.store).flows.update(r.flow.id, { status: 'verified' });
    const page = await t.call<{ items: Array<Record<string, unknown>> }>(t.ctx('ws_a'), 'expand', { id: r.flow.id, max_tokens: 8000 });
    const steps = page.items.filter((i) => i.type === 'step');
    expect(steps).toHaveLength(3);
    expect(steps[0]).toMatchObject({ expectation: 'partly', mismatch: 'asked_more' });
    expect(String(steps[0]!.expected)).toMatch(new RegExp(`<<<EVIDENCE ${r.flow.id}\\n[\\s\\S]*A short form asking for an email and a password`));
    expect(steps[1]).toMatchObject({ expectation: 'met' });
    expect(steps[1]!.mismatch).toBeUndefined();
    expect(steps[2]!.expected).toBeUndefined();
    expect(steps[2]!.expectation).toBeUndefined();
  });
});

describe('step expectations in the prompts', () => {
  it('the walkthrough prompt asks for the expectation before acting and sends the three fields; the reviewer checks them against screenshots', () => {
    const walk = promptTemplate('flow_walkthrough');
    expect(walk).toMatch(/Before each action, write in your notes what a first-time user/);
    expect(walk).toMatch(/before you act, never after/);
    expect(walk).toMatch(/`expected`[\s\S]*`expectation`[\s\S]*`mismatch`/);
    expect(walk).toMatch(/`friction`/);
    expect(promptTemplate('reviewer')).toMatch(/`met` or `not_met` \(expected vs seen\) matches the step's screenshot/);
  });
});

/**
 * Council round 10, correctness/F24: a "Walk again" that confirms a version another task verified writes nothing on it
 * that stays when the walk does not verify (spec §4.4: unverified or failed leaves the old item untouched). Its
 * expectation fills are provisional (the walk and its reviewer read them; they go when the walk fails, ends unverified,
 * is requeued or is an experiment arm), and the confirmation itself (`confirmCount`, `lastConfirmedAt`, `isPrimary`)
 * waits for the walk to verify.
 */
describe('round 10, correctness/F24: a confirming walk of another task\'s verified version is provisional until it verifies', () => {
  let store: Store;
  beforeEach(() => {
    store = openStore(':memory:');
    store.workspaces.insert({ id: 'R', name: 'Acme', sector: 'saas', createdAt: T0 });
  });
  afterEach(() => store.close());

  const plain: FlowStepInput[] = STEPS.map(({ action, observation, asked }) => ({ action, observation, ...(asked ? { asked } : {}) }));
  const task = () => addTask(store, { workspaceId: 'R', type: 'flow_walkthrough', phase: 'deep_dives', status: 'running' });
  const ctxOf = (t: Task) => ({ workspaceId: 'R', taskId: t.id, taskRound: t.round });
  const end = (t: Task, status: 'verified' | 'unverified' | 'failed') =>
    store.transaction(() => applyTaskStatus(store, store.tasks.update(t.id, { status, submittedRound: t.round }), status));
  /** A verified current version (no expectations, not primary), and a second variant that is the primary. */
  function verifiedVersion() {
    const owner = task();
    const saved = saveFlow(store, ctxOf(owner), input({ steps: plain, primary: false }));
    const other = saveFlow(store, ctxOf(owner), input({ variant: 'Single sign-on', primary: true, steps: [{ action: 'Click sign in with Google', observation: 'Consent screen' }] }));
    if (!saved.saved || !other.saved) throw new Error('not saved');
    end(owner, 'verified');
    return { flow: flowRepos(store).flows.get(saved.flow.id)!, other: flowRepos(store).flows.get(other.flow.id)! };
  }
  const state = (id: string) => {
    const f = flowRepos(store).flows.get(id)!;
    return { confirmCount: f.confirmCount, lastConfirmedAt: f.lastConfirmedAt, isPrimary: f.isPrimary, steps: flowSteps(store, id).map((s) => [s.expected, s.expectation, s.mismatch]) };
  };

  for (const outcome of ['failed', 'unverified', 'requeued', 'experiment'] as const) {
    it(`${outcome}: the version's expectations, confirmations and primary flag are as before; the other variant keeps its flag`, () => {
      const { flow, other } = verifiedVersion();
      const before = state(flow.id);
      const otherBefore = state(other.id);
      const walk = task();
      const r = saveFlow(store, ctxOf(walk), input({ primary: true }));
      expect(r).toMatchObject({ saved: true, relation: 'confirmed', expectationsAdded: [1, 2] });
      // The walk reads what it filled while it works (round 11: its own rows, not the version's steps).
      expect(flowSteps(store, flow.id, walk.id)[0]).toMatchObject({ expected: STEPS[0]!.expected, expectation: 'partly' });
      expect(flowSteps(store, flow.id)[0]!.expectation).toBeUndefined();
      if (outcome === 'requeued') requeueTask(store, walk);
      else if (outcome === 'experiment') store.transaction(() => retireExperimentOutputs(store, store.tasks.update(walk.id, { status: 'verified' })));
      else end(walk, outcome);
      expect(state(flow.id)).toEqual(before);
      expect(state(other.id)).toEqual(otherBefore);
      expect(flowRepos(store).flows.get(flow.id)).toMatchObject({ status: 'verified', taskId: flow.taskId });
    });
  }

  it('verified: the fills stay, and the confirmation and the primary flag apply when the walk verifies', () => {
    const { flow, other } = verifiedVersion();
    const walk = task();
    saveFlow(store, ctxOf(walk), input({ primary: true }));
    expect(state(flow.id)).toMatchObject({ confirmCount: 0, isPrimary: false });
    end(walk, 'verified');
    const after = state(flow.id);
    expect(after).toMatchObject({ confirmCount: 1, isPrimary: true });
    expect(after.lastConfirmedAt).toBeDefined();
    expect(after.steps[0]).toEqual([STEPS[0]!.expected, 'partly', 'asked_more']);
    expect(state(other.id).isPrimary).toBe(false);
    expect(flowRepos(store).flows.get(flow.id)).toMatchObject({ status: 'verified', taskId: flow.taskId });
  });

  it('a replayed save_flow of the walk fills provisionally too: the fill goes when the walk fails', () => {
    const { flow } = verifiedVersion();
    const before = state(flow.id);
    const walk = task();
    saveFlow(store, ctxOf(walk), input({ steps: plain }));
    expect(fillExpectationsOnReplay(store, ctxOf(walk), flow.id, STEPS)).toEqual([1, 2]);
    end(walk, 'failed');
    expect(state(flow.id)).toEqual(before);
  });

  it('a walk of its own version (or one nobody verified) still confirms at once: that version follows the walk', () => {
    const walk = task();
    const first = saveFlow(store, ctxOf(walk), input({ steps: plain }));
    if (!first.saved) throw new Error('not saved');
    saveFlow(store, ctxOf(walk), input());
    expect(state(first.flow.id)).toMatchObject({ confirmCount: 1 });
    expect(flowSteps(store, first.flow.id)[0]!.expectation).toBe('partly');
  });
});

describe('round 10, privacy/F15: a password split by a fence sequence never reaches flow_steps', () => {
  let store: Store;
  beforeEach(() => {
    store = openStore(':memory:');
    store.workspaces.insert({ id: 'R', name: 'Acme', sector: 'saas', createdAt: T0 });
    store.identities.insert({ id: 'idn_1', workspaceId: 'R', site: 'x.test', name: 'n', email: 'n@x.test', password: 'Zq9xK2mPw7Lr', createdAt: T0 });
  });
  afterEach(() => store.close());

  it('expected, observation and action text split by a fence run or an invisible character is stored redacted', () => {
    const r = saveFlow(store, { workspaceId: 'R' }, input({
      steps: [
        { ...STEPS[0]!, action: 'Type Zq9xK2>>>mPw7Lr in the field', observation: 'Saw Zq9​xK2mPw7Lr echoed', expected: 'It accepts Zq9xK2<<<mPw7Lr' },
        STEPS[1]!,
      ],
    }));
    if (!r.saved) throw new Error('not saved');
    const stored = JSON.stringify(store.db.prepare('SELECT * FROM flow_steps').all());
    expect(stored).not.toContain('Zq9xK2mPw7Lr');
    expect(flowSteps(store, r.flow.id)[0]).toMatchObject({ expected: 'It accepts [redacted]', action: 'Type [redacted] in the field', observation: 'Saw [redacted] echoed' });
  });
});

describe('round 11, correctness/F24 and test-value/F54: provisional confirmations and fills are per walk', () => {
  let store: Store;
  beforeEach(() => {
    store = openStore(':memory:');
    store.workspaces.insert({ id: 'R', name: 'Acme', sector: 'saas', createdAt: T0 });
  });
  afterEach(() => store.close());

  const plain: FlowStepInput[] = STEPS.map(({ action, observation, asked }) => ({ action, observation, ...(asked ? { asked } : {}) }));
  /** STEPS with other expected text (another walk's prediction of the same steps). */
  const OTHER: FlowStepInput[] = [
    { ...plain[0]!, expected: 'A one-field form', expectation: 'not_met', mismatch: 'asked_more' },
    { ...plain[1]!, expected: 'The dashboard', expectation: 'partly', mismatch: 'extra_step' },
  ];
  const task = () => addTask(store, { workspaceId: 'R', type: 'flow_walkthrough', phase: 'deep_dives', status: 'running' });
  const ctxOf = (t: Task) => ({ workspaceId: 'R', taskId: t.id, taskRound: t.round });
  const end = (t: Task, status: 'verified' | 'unverified' | 'failed') =>
    store.transaction(() => applyTaskStatus(store, store.tasks.update(t.id, { status, submittedRound: t.round }), status));
  function verifiedVersion(primary = false) {
    const owner = task();
    const saved = saveFlow(store, ctxOf(owner), input({ steps: plain, primary }));
    if (!saved.saved) throw new Error('not saved');
    end(owner, 'verified');
    return flowRepos(store).flows.get(saved.flow.id)!;
  }
  const expectations = (id: string) => flowSteps(store, id).map((s) => [s.expected, s.expectation, s.mismatch]);

  it('(b) the probe: walk A\'s provisional fill does not block walk B; B verifies, A fails: the step keeps B\'s expectations', () => {
    const flow = verifiedVersion();
    const [a, b] = [task(), task()];
    expect(saveFlow(store, ctxOf(a), input())).toMatchObject({ relation: 'confirmed', expectationsAdded: [1, 2] });
    expect(saveFlow(store, ctxOf(b), input({ steps: OTHER }))).toMatchObject({ relation: 'confirmed', expectationsAdded: [1, 2] });
    // Neither walk's prediction is the version's until its walk verifies; each walk reads its own.
    expect(expectations(flow.id)).toEqual([[undefined, undefined, undefined], [undefined, undefined, undefined]]);
    expect(flowSteps(store, flow.id, a.id).map((s) => s.expected)).toEqual([STEPS[0]!.expected, STEPS[1]!.expected]);
    expect(flowSteps(store, flow.id, b.id).map((s) => s.expected)).toEqual([OTHER[0]!.expected, OTHER[1]!.expected]);
    end(b, 'verified');
    end(a, 'failed');
    expect(expectations(flow.id)).toEqual([[OTHER[0]!.expected, 'not_met', 'asked_more'], [OTHER[1]!.expected, 'partly', 'extra_step']]);
    expect(flowRepos(store).flows.get(flow.id)!.confirmCount).toBe(1);
  });

  it('(b) two walks verify: the first verified walk\'s fill applies; a failed walk removes only its own rows', () => {
    const flow = verifiedVersion();
    const [a, b, c] = [task(), task(), task()];
    saveFlow(store, ctxOf(a), input());
    saveFlow(store, ctxOf(b), input({ steps: OTHER }));
    saveFlow(store, ctxOf(c), input());
    end(c, 'failed');
    expect(flowSteps(store, flow.id, a.id)[0]!.expected).toBe(STEPS[0]!.expected);
    end(b, 'verified');
    end(a, 'verified');
    expect(expectations(flow.id)[0]).toEqual([OTHER[0]!.expected, 'not_met', 'asked_more']);
    expect(flowRepos(store).flows.get(flow.id)!.confirmCount).toBe(2);
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM flow_task_fills').get()).toEqual({ n: 0 });
  });

  it('(a) the probe: after a requeue, the retry\'s save_flow (a duplicate) stages the whole confirmation again, so verifying applies it', async () => {
    const opened: Store[] = [];
    try {
      const t = researchSetup(opened, { extraHandlers: () => flowToolHandlers() });
      t.store.workspaces.insert({ id: 'ws_a', name: 'Acme', sector: 'saas', createdAt: T0 });
      const add = () => addTask(t.store, { type: 'flow_walkthrough', status: 'running' });
      /** A worker run of the task (a row, so a later run of the task finds its calls). */
      const ctxFor = (taskId: string): RunContext => {
        const id = newId('arun');
        t.store.agentRuns.insert({ id, workspaceId: 'ws_a', taskId, role: 'worker', model: { provider: 'claude', model: 'sonnet' }, token: id, status: 'running', startedAt: T0 });
        return { agentRunId: id, workspaceId: 'ws_a', role: 'worker', model: { provider: 'claude', model: 'sonnet' }, promptVersion: 'pv', taskId };
      };
      const call = (steps: FlowStepInput[], primary: boolean) => ({
        subject: { kind: 'company', name: 'Acme' }, flow_type_key: 'sign_up', variant: 'Email', primary, name: 'Sign up with email', goal: 'Create an account', reached_goal: true,
        steps: steps.map((s) => ({ action: s.action, observation: s.observation, ...(s.asked ? { asked: s.asked } : {}), ...(s.expected ? { expected: s.expected, expectation: s.expectation } : {}), ...(s.mismatch ? { mismatch: s.mismatch } : {}) })),
      });
      const finish = (x: Task, status: 'verified' | 'failed') =>
        t.store.transaction(() => applyTaskStatus(t.store, t.store.tasks.update(x.id, { status, submittedRound: x.round }), status));
      const owner = add();
      const saved = await t.handle(ctxFor(owner.id), 'save_flow', call(plain, false));
      const flowId = (saved as { data: { flow: { id: string } } }).data.flow.id;
      finish(owner, 'verified');
      expect(flowRepos(t.store).flows.get(flowId)).toMatchObject({ status: 'verified', isPrimary: false });

      const walk = add();
      expect((await t.handle(ctxFor(walk.id), 'save_flow', call(STEPS, true))) as unknown).toMatchObject({ ok: true, data: { relation: 'confirmed' } });
      requeueTask(t.store, walk);
      // The retry walks the same steps: the earlier call is found (a duplicate), and its confirmation is staged again.
      t.store.tasks.update(walk.id, { status: 'running' });
      expect((await t.handle(ctxFor(walk.id), 'save_flow', call(STEPS, true))) as unknown).toMatchObject({ ok: true, data: { duplicate: true } });
      // Sent once more in the same attempt: the staged confirmation stands, nothing counts twice.
      await t.handle(ctxFor(walk.id), 'save_flow', call(STEPS, true));
      finish(walk, 'verified');
      const f = flowRepos(t.store).flows.get(flowId)!;
      expect(f).toMatchObject({ confirmCount: 1, isPrimary: true });
      expect(flowSteps(t.store, flowId).map((s) => s.expectation)).toEqual(['partly', 'met']);
    } finally {
      for (const s of opened) s.close();
    }
  });

  it('F54: a walk that verifies after the version it confirmed was replaced counts the confirmation but never makes the replaced version primary', () => {
    const flow = verifiedVersion(false);
    const walk = task();
    saveFlow(store, ctxOf(walk), input({ primary: true, steps: plain }));
    // Another task replaces the version, and that replacement verifies.
    const replacer = task();
    const next = saveFlow(store, ctxOf(replacer), input({ primary: false, steps: [...plain, { action: 'Open the welcome email', observation: 'A link' }], relation: { replaces: flow.id } }));
    if (!next.saved) throw new Error('not saved');
    end(replacer, 'verified');
    expect(flowRepos(store).flows.get(flow.id)!.lifecycle).toBe('replaced');
    end(walk, 'verified');
    expect(flowRepos(store).flows.get(flow.id)).toMatchObject({ confirmCount: 1, isPrimary: false });
    expect(flowRepos(store).flows.get(next.flow.id)).toMatchObject({ lifecycle: 'current' });
  });

  it('F54: a walk of a version nobody verified (another task\'s, pending) takes it over and is confirmed at once', () => {
    const owner = task();
    const saved = saveFlow(store, ctxOf(owner), input({ steps: plain, primary: false }));
    if (!saved.saved) throw new Error('not saved');
    expect(saved.flow.status).toBe('pending');
    const walk = task();
    expect(saveFlow(store, ctxOf(walk), input({ primary: true }))).toMatchObject({ relation: 'confirmed', expectationsAdded: [1, 2] });
    expect(flowRepos(store).flows.get(saved.flow.id)).toMatchObject({ confirmCount: 1, isPrimary: true, taskId: walk.id });
    expect(expectations(saved.flow.id)[0]).toEqual([STEPS[0]!.expected, 'partly', 'asked_more']);
  });
});

describe('round 11, privacy/F1: migration 44 names the version\'s own task as the writer of expected text written before it', () => {
  it('a step with expected text gets its flow\'s task; a step without stays unattributed', () => {
    const db = new DatabaseSync(':memory:');
    try {
      const at = MIGRATIONS.findIndex((m) => /ADD COLUMN expected_run_id/.test(m));
      for (const m of MIGRATIONS.slice(0, at)) db.exec(m);
      db.exec(`
        INSERT INTO flows (id, workspace_id, root_workspace_id, subject_entity_id, flow_type_id, variant, variant_key, name, goal, steps_hash, lineage_id, lifecycle, status, task_id, first_seen_at, created_at)
          VALUES ('flw_1', 'R', 'R', 'ent_1', 'fty_1', 'Email', 'email', 'n', 'g', 'h', 'flw_1', 'current', 'verified', 'tsk_o', '${T0}', '${T0}');
        INSERT INTO flow_steps (flow_id, seq, action, observation, expected, expectation) VALUES ('flw_1', 1, 'Open', 'A form', 'A short form', 'met'), ('flw_1', 2, 'Submit', 'Done', NULL, NULL);
      `);
      db.exec(MIGRATIONS[at]!);
      expect(db.prepare('SELECT seq, expected_run_id, expected_task_id FROM flow_steps ORDER BY seq').all().map((r) => ({ ...r }))).toEqual([
        { seq: 1, expected_run_id: null, expected_task_id: 'tsk_o' },
        { seq: 2, expected_run_id: null, expected_task_id: null },
      ]);
    } finally {
      db.close();
    }
  });
});

describe('round 11, correctness/F24: migration 43 moves the provisional fills of migration 39 off the steps', () => {
  it('a step a waiting walk filled is cleared and kept as that walk\'s row; a step nobody staged keeps its expectation', () => {
    const db = new DatabaseSync(':memory:');
    try {
      const at = MIGRATIONS.findIndex((m) => /CREATE TABLE flow_task_fills/.test(m));
      for (const m of MIGRATIONS.slice(0, at)) db.exec(m);
      db.exec(`
        INSERT INTO flows (id, workspace_id, root_workspace_id, subject_entity_id, flow_type_id, variant, variant_key, name, goal, steps_hash, lineage_id, lifecycle, status, first_seen_at, created_at)
          VALUES ('flw_1', 'R', 'R', 'ent_1', 'fty_1', 'Email', 'email', 'n', 'g', 'h', 'flw_1', 'current', 'verified', '${T0}', '${T0}');
        INSERT INTO flow_steps (flow_id, seq, action, observation, expected, expectation, mismatch)
          VALUES ('flw_1', 1, 'Open', 'A form', 'A short form', 'partly', 'asked_more'), ('flw_1', 2, 'Submit', 'Done', 'Done', 'met', NULL);
        INSERT INTO flow_task_confirms (task_id, flow_id, confirms, confirmed_at, is_primary, filled_seqs) VALUES ('tsk_w', 'flw_1', 1, '${T0}', 1, '[1]');
      `);
      db.exec(MIGRATIONS[at]!);
      expect(db.prepare('SELECT seq, expected, expectation, mismatch FROM flow_steps ORDER BY seq').all().map((r) => ({ ...r }))).toEqual([
        { seq: 1, expected: null, expectation: null, mismatch: null },
        { seq: 2, expected: 'Done', expectation: 'met', mismatch: null },
      ]);
      expect(db.prepare('SELECT task_id, flow_id, seq, expected, expectation, mismatch FROM flow_task_fills').all().map((r) => ({ ...r }))).toEqual([
        { task_id: 'tsk_w', flow_id: 'flw_1', seq: 1, expected: 'A short form', expectation: 'partly', mismatch: 'asked_more' },
      ]);
      expect(db.prepare('SELECT * FROM flow_task_confirms').all().map((r) => ({ ...r }))).toEqual([{ task_id: 'tsk_w', flow_id: 'flw_1', confirms: 1, confirmed_at: T0, is_primary: 1 }]);
    } finally {
      db.close();
    }
  });
});

/**
 * Council round 11, privacy/F1 (orchestrator direction): who wrote a step's expected text is stored (its run and task,
 * migration 44), and its upload status is judged when it is read or exported, so a writer classified upload-exposed
 * after the save (a prompt read of bytes an upload later turns out to match) makes the text upload-derived.
 */
describe('round 11, privacy/F1: expected text is judged by its writer at read and export time', () => {
  const opened: Store[] = [];
  afterEach(() => {
    for (const s of opened.splice(0)) s.close();
  });
  const plain = STEPS.map(({ action, observation, asked }) => ({ action, observation, ...(asked ? { asked } : {}) }));
  const toolCall = (steps: FlowStepInput[]) => ({
    subject: { kind: 'company', name: 'Acme' }, flow_type_key: 'sign_up', variant: 'Email', primary: true, name: 'Sign up with email', goal: 'Create an account', reached_goal: true,
    steps: steps.map((st) => ({ action: st.action, observation: st.observation, ...(st.asked ? { asked: st.asked } : {}), ...(st.expected ? { expected: st.expected, expectation: st.expectation } : {}), ...(st.mismatch ? { mismatch: st.mismatch } : {}) })),
  });

  /** A verified version (no expectations), and a walk whose run read a public page before it confirmed with expectations. */
  async function world(path: 'confirms' | 'new') {
    const t = researchSetup(opened, { extraHandlers: () => flowToolHandlers() });
    t.store.workspaces.insert({ id: 'ws_a', name: 'Acme', sector: 'saas', createdAt: T0 });
    const ctxFor = (taskId: string): RunContext => {
      const id = newId('arun');
      t.store.agentRuns.insert({ id, workspaceId: 'ws_a', taskId, role: 'worker', model: { provider: 'claude', model: 'sonnet' }, token: id, status: 'done', startedAt: T0 });
      return { agentRunId: id, workspaceId: 'ws_a', role: 'worker', model: { provider: 'claude', model: 'sonnet' }, promptVersion: 'pv', taskId };
    };
    let flowId: string | undefined;
    if (path === 'confirms') {
      const owner = addTask(t.store, { type: 'flow_walkthrough', status: 'running' });
      flowId = (data(await t.handle(ctxFor(owner.id), 'save_flow', toolCall(plain))) as { flow: { id: string } }).flow.id;
      verify(t.store, owner.id);
    }
    const walk = addTask(t.store, { type: 'flow_walkthrough', status: 'running' });
    const page = t.artifacts.save({ workspaceId: 'ws_a', kind: 'text', mime: 'text/plain', bytes: 'pricing memo text' });
    const writer = ctxFor(walk.id);
    recordPromptReads({ store: t.store }, writer, [{ query: 'pages', scope: 'node', results: [{ id: page.id, kind: 'artifact' }], pieces: [], tokensReturned: 10, uploadDerived: false }]);
    const saved = data(await t.handle(writer, 'save_flow', toolCall(STEPS))) as { flow: { id: string } };
    flowId ??= saved.flow.id;
    verify(t.store, walk.id);
    expect(flowSteps(t.store, flowId)[0]!.expected).toBe(STEPS[0]!.expected);
    return { t, flowId, page, writer, walk, ctxFor };
  }
  const data = (r: ToolResult) => {
    if (!r.ok) throw new Error(`tool failed: ${r.error}`);
    return r.data;
  };

  for (const path of ['confirms', 'new'] as const) {
    it(`${path}: public when written; the writer's read classified later makes the flow upload-derived and keeps what cites it out of the default export`, async () => {
      const { t, flowId, page, ctxFor } = await world(path);
      expect(itemIsUploadDerived(t.store, flowId)).toBe(false);
      expect(new LessonPrivacy(t.store).blocked(flowId)).toBe(false);
      // Another task's run cites the flow.
      const citer = addTask(t.store, { type: 'news_scan', status: 'running' });
      const c = ctxFor(citer.id);
      expect((await t.handle(c, 'log_decision', { what: `Uses ${flowId}`, why: 'the walk', confidence: 0.5 })).ok).toBe(true);
      expect(exportTrainingData('ws_a', { store: t.store })).toContain(c.agentRunId);
      // An upload of the same bytes classifies the page the writer read.
      t.store.artifacts.update(page.id, { uploadDerived: true });
      expect(itemIsUploadDerived(t.store, flowId)).toBe(true);
      expect(new LessonPrivacy(t.store).blocked(flowId)).toBe(true);
      expect(exportTrainingData('ws_a', { store: t.store })).not.toContain(c.agentRunId);
      expect(exportTrainingData('ws_a', { store: t.store }, true)).toContain(c.agentRunId);
    });
  }

  it('confirms: another run of the writing task classified later makes the flow an exposed output in the export', async () => {
    const { t, flowId, walk, ctxFor } = await world('confirms');
    const other = ctxFor(walk.id);
    const memo = t.artifacts.save({ workspaceId: 'ws_a', kind: 'text', mime: 'text/plain', bytes: 'board deck text' });
    recordPromptReads({ store: t.store }, other, [{ query: 'deck', scope: 'node', results: [{ id: memo.id, kind: 'artifact' }], pieces: [], tokensReturned: 10, uploadDerived: false }]);
    expect(new LessonPrivacy(t.store).blocked(flowId)).toBe(false);
    t.store.artifacts.update(memo.id, { uploadDerived: true });
    expect(new LessonPrivacy(t.store).blocked(flowId)).toBe(true);
  });

  /**
   * Council round 13, privacy/F1: the reviewer prompt and `expand` judged the expected text by its writing run only,
   * while the export also judges its task. One predicate (`flowExpectationsUploadDerived`) serves read and export time.
   */
  it('confirms: another run of the writing task classified later makes the flow upload-derived in the reviewer prompt and expand too', async () => {
    const { t, flowId, walk, ctxFor } = await world('confirms');
    const owner = flowRepos(t.store).flows.get(flowId)!.taskId!;
    const other = ctxFor(walk.id);
    const memo = t.artifacts.save({ workspaceId: 'ws_a', kind: 'text', mime: 'text/plain', bytes: 'board deck text' });
    recordPromptReads({ store: t.store }, other, [{ query: 'deck', scope: 'node', results: [{ id: memo.id, kind: 'artifact' }], pieces: [], tokensReturned: 10, uploadDerived: false }]);
    const reviewerRead = () => reviewContext({ store: t.store, config: t.config }, t.store.tasks.get(owner)!).outputsRead!;
    const expanded = async () => JSON.stringify(data(await t.handle(ctxFor(addTask(t.store, { type: 'news_scan', status: 'running' }).id), 'expand', { id: flowId })));
    expect(itemIsUploadDerived(t.store, flowId)).toBe(false);
    expect(reviewerRead().uploadDerived).toBe(false);
    expect(await expanded()).not.toContain('"upload":true');

    t.store.artifacts.update(memo.id, { uploadDerived: true });
    expect(itemIsUploadDerived(t.store, flowId)).toBe(true);
    expect(reviewerRead()).toMatchObject({ uploadDerived: true, results: expect.arrayContaining([{ id: flowId, kind: 'flow' }]) });
    expect(await expanded()).toContain('"upload":true');
    expect(new LessonPrivacy(t.store).blocked(flowId)).toBe(true);
  });
});

/**
 * Council round 17, gemini/G3: a replayed `{ replaces }` save answers with the task's own candidate. Its expectations
 * fill the candidate's missing ones (they were dropped: the fill took current versions only); a superseded candidate is
 * never the answer, so the call is saved again.
 */
describe('round 17, gemini/G3: a replayed { replaces } save fills its own candidate', () => {
  const opened: Store[] = [];
  afterEach(() => {
    for (const s of opened.splice(0)) s.close();
  });
  const data = <T = Record<string, unknown>>(r: ToolResult): T => {
    if (!r.ok) throw new Error(`tool failed: ${r.error}`);
    return r.data as T;
  };
  const toolStep = (s: FlowStepInput) => ({
    action: s.action, observation: s.observation, ...(s.asked ? { asked: s.asked } : {}),
    ...(s.expected !== undefined ? { expected: s.expected } : {}), ...(s.expectation ? { expectation: s.expectation } : {}), ...(s.mismatch ? { mismatch: s.mismatch } : {}),
  });
  const flowInput = (steps: FlowStepInput[], relation?: unknown) => ({
    subject: { kind: 'company', name: 'Acme' }, flow_type_key: 'sign_up', variant: 'Email', primary: true, name: 'Sign up with email', goal: 'Create an account',
    reached_goal: true, steps: steps.map(toolStep), ...(relation ? { relation } : {}),
  });
  const plain = STEPS.map(({ action, observation, asked }) => ({ action, observation, ...(asked ? { asked } : {}) }));
  const changed = plain.map((s, i) => (i === 1 ? { ...s, observation: 'A welcome screen' } : s));
  const changedFull = STEPS.map((s, i) => (i === 1 ? { ...s, observation: 'A welcome screen' } : s));

  async function replacing() {
    const t = researchSetup(opened, { extraHandlers: () => flowToolHandlers() });
    t.store.workspaces.insert({ id: 'ws_a', name: 'Acme', sector: 'saas', createdAt: T0 });
    const ctxOf = (taskId: string): RunContext => ({ agentRunId: newId('arun'), workspaceId: 'ws_a', role: 'worker', model: { provider: 'claude', model: 'sonnet' }, promptVersion: 'pv', taskId });
    const v1 = data<{ flow: { id: string } }>(await t.handle(ctxOf(addTask(t.store, { type: 'flow_walkthrough', status: 'running' }).id), 'save_flow', flowInput(plain))).flow.id;
    const walker = ctxOf(addTask(t.store, { type: 'flow_walkthrough', status: 'running' }).id);
    const first = data<{ relation: string; flow: { id: string } }>(await t.handle(walker, 'save_flow', flowInput(changed, { replaces: v1 })));
    expect(first.relation).toBe('replaced');
    return { t, v1, walker, candidate: first.flow.id };
  }

  it('the replay with expectations fills the candidate\'s missing ones and records flow_expectations_added', async () => {
    const { t, walker, candidate } = await replacing();
    const again = data<{ duplicate?: boolean; expectations_added?: number[] }>(await t.handle(walker, 'save_flow', flowInput(changedFull, { replaces: (flowRepos(t.store).flows.get(candidate)!.replacesId)! })));
    expect(again).toMatchObject({ duplicate: true, expectations_added: [1, 2] });
    expect(flowSteps(t.store, candidate).map((s) => [s.seq, s.expectation])).toEqual([[1, 'partly'], [2, 'met']]);
    const added = t.store.decisions.list({ agentRunId: walker.agentRunId }).filter((d) => (d.payload as { event?: string }).event === 'flow_expectations_added');
    expect(added.map((d) => d.payload)).toEqual([expect.objectContaining({ flowId: candidate, steps: [1, 2] })]);
  });

  it('a superseded candidate never answers the replay: the call is saved again as a new candidate', async () => {
    const { t, v1, walker, candidate } = await replacing();
    flowRepos(t.store).flows.update(candidate, { status: 'superseded' });
    const again = data<{ duplicate?: boolean; relation: string; flow: { id: string } }>(await t.handle(walker, 'save_flow', flowInput(changedFull, { replaces: v1 })));
    expect(again.duplicate).toBeUndefined();
    expect(again.relation).toBe('replaced');
    expect(again.flow.id).not.toBe(candidate);
    expect(flowSteps(t.store, candidate).map((s) => s.expectation)).toEqual([undefined, undefined]);
    expect(flowSteps(t.store, again.flow.id).map((s) => s.expectation)).toEqual(['partly', 'met']);
  });

  it('another task\'s candidate is never filled by a replay of this task', async () => {
    const { t, walker, candidate } = await replacing();
    const f = flowRepos(t.store).flows.get(candidate)!;
    const stranger = { agentRunId: newId('arun'), workspaceId: 'ws_a', taskId: addTask(t.store, { type: 'flow_walkthrough', status: 'running' }).id };
    expect(fillExpectationsOnReplay(t.store, stranger, candidate, changedFull)).toEqual([]);
    expect(flowSteps(t.store, f.id).map((s) => s.expectation)).toEqual([undefined, undefined]);
    expect(walker.taskId).toBe(f.taskId);
  });
});
