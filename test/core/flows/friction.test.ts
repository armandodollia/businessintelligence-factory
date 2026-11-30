/**
 * Friction evidence (design 2026-11-26-review-signals-design.md §5.2): `flowFriction` counts and
 * points, and `save_flow` returning the friction steps next to the unanswered checks. Mismatches change
 * no score (R24).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { saveFlow, type FlowStepInput } from '../../../src/core/flows/flows.js';
import { flowFriction } from '../../../src/core/flows/friction.js';
import { flowToolHandlers } from '../../../src/core/flows/tools.js';
import { nodeRanking } from '../../../src/core/flows/rankings.js';
import type { ToolResult } from '../../../src/core/harness/tools/handlers.js';
import type { RunContext } from '../../../src/core/harness/tokens.js';
import { openStore, type Store } from '../../../src/core/store/db.js';
import { newId } from '../../../src/core/store/repos.js';
import { addTask, researchSetup } from '../helpers/research.js';
import { flowSetup, STEPS as FIXTURE_STEPS } from './flowFixture.js';

const T0 = '2026-11-26T10:00:00.000Z';
const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

const STEPS: FlowStepInput[] = [
  { action: 'Open the sign-up page', observation: 'A form with a phone field', expected: 'An email field', expectation: 'partly', mismatch: 'asked_more', artifactId: undefined },
  { action: 'Submit the form', observation: 'A plan picker with prices', expected: 'The dashboard', expectation: 'not_met', mismatch: 'cost_or_plan' },
  { action: 'Pick the free plan', observation: 'The dashboard', expected: 'The dashboard', expectation: 'met' },
  { action: 'Confirm the email', observation: 'A code by text message', expected: 'A code by email', expectation: 'partly', mismatch: 'different_result' },
  { action: 'Close the tour', observation: 'The empty project list' },
];

function saved(store: Store, steps: FlowStepInput[]): string {
  const r = saveFlow(store, { workspaceId: 'R' }, {
    subject: { kind: 'company', name: 'Acme' }, flowTypeKey: 'sign_up', variant: 'Email', primary: true, name: 'Sign up', goal: 'Create an account',
    reachedGoal: true, steps: steps.map(({ artifactId: _a, ...s }) => s),
  });
  if (!r.saved) throw new Error('not saved');
  return r.flow.id;
}

describe('flowFriction', () => {
  it('lists the partly and not_met steps with expected and seen, and counts what was recorded (two partly, one not_met: each counted as its own)', () => {
    const store = openStore(':memory:');
    opened.push(store);
    store.workspaces.insert({ id: 'R', name: 'Acme', sector: 'saas', createdAt: T0 });
    const id = saved(store, STEPS);
    const f = flowFriction(store, id);
    expect(f).toMatchObject({ recorded: 4, notMet: 1, partly: 2, steps: 5 });
    expect(f.points).toEqual([
      { seq: 1, expected: 'An email field', seen: 'A form with a phone field', expectation: 'partly', mismatch: 'asked_more' },
      { seq: 2, expected: 'The dashboard', seen: 'A plan picker with prices', expectation: 'not_met', mismatch: 'cost_or_plan' },
      { seq: 4, expected: 'A code by email', seen: 'A code by text message', expectation: 'partly', mismatch: 'different_result' },
    ]);
  });

  it('a flow saved without expectations has nothing recorded and no points (never counted as met)', () => {
    const store = openStore(':memory:');
    opened.push(store);
    store.workspaces.insert({ id: 'R', name: 'Acme', sector: 'saas', createdAt: T0 });
    const id = saved(store, [{ action: 'Open', observation: 'A form' }, { action: 'Submit', observation: 'Done' }]);
    expect(flowFriction(store, id)).toEqual({ recorded: 0, notMet: 0, partly: 0, steps: 2, points: [] });
  });

  it('mismatches change no ranking: the fixture ranking is the same before and after expectations are filled (R24)', () => {
    const t = flowSetup(opened);
    const acme = t.flow('Acme');
    const globex = t.flow('Globex');
    t.check(acme, 'dead_ends', 'pass');
    t.check(globex, 'dead_ends', 'fail');
    const before = nodeRanking(t.store, t.config, 'ws_a', t.typeId);
    const confirm = saveFlow(t.store, { workspaceId: 'ws_a' }, {
      subject: { id: acme.subjectEntityId }, flowTypeKey: 'sign_up', variant: acme.variant, primary: true, name: acme.name, goal: acme.goal, reachedGoal: true,
      steps: FIXTURE_STEPS.map((s) => ({ ...s, expected: 'Something simpler', expectation: 'not_met' as const, mismatch: 'asked_more' as const })),
    });
    expect(confirm).toMatchObject({ relation: 'confirmed', expectationsAdded: [1, 2] });
    expect(flowFriction(t.store, acme.id).notMet).toBe(2);
    const after = nodeRanking(t.store, t.config, 'ws_a', t.typeId);
    const scores = (r: typeof before) => r.ranked.map((x) => [x.flowId, x.position, x.rankScore, x.checklist, x.persona]);
    expect(scores(after)).toEqual(scores(before));
  });
});

describe('save_flow returns the friction steps', () => {
  const data = <T = Record<string, unknown>>(r: ToolResult): T => {
    if (!r.ok) throw new Error(`tool failed: ${r.error}`);
    return r.data as T;
  };
  const setup = () => {
    const t = researchSetup(opened, { extraHandlers: () => flowToolHandlers() });
    t.store.workspaces.insert({ id: 'ws_a', name: 'Acme', sector: 'saas', createdAt: T0 });
    const task = addTask(t.store, { type: 'flow_walkthrough', status: 'running' });
    const ctx: RunContext = { agentRunId: newId('arun'), workspaceId: 'ws_a', role: 'worker', model: { provider: 'claude', model: 'sonnet' }, promptVersion: 'pv', taskId: task.id };
    return { ...t, ctx };
  };
  const input = (steps: FlowStepInput[]) => ({
    subject: { kind: 'company', name: 'Acme' }, flow_type_key: 'sign_up', variant: 'Email', primary: true, name: 'Sign up', goal: 'Create an account',
    reached_goal: true, steps: steps.map(({ artifactId: _a, ...s }) => s),
  });

  it('next to the unanswered checks, with the step, how it held and the mismatch in words', async () => {
    const t = setup();
    const r = data<{ unanswered: unknown[]; friction: unknown[] }>(await t.handle(t.ctx, 'save_flow', input(STEPS)));
    expect(r.unanswered.length).toBeGreaterThan(0);
    expect(r.friction).toEqual([
      { step: 1, expectation: 'partly', mismatch: 'asked_more', words: 'asked for more than expected' },
      { step: 2, expectation: 'not_met', mismatch: 'cost_or_plan', words: 'a price, plan or commitment not expected' },
      { step: 4, expectation: 'partly', mismatch: 'different_result', words: 'a different result' },
    ]);
  });

  it('a flow without friction has no friction list', async () => {
    const t = setup();
    const r = data(await t.handle(t.ctx, 'save_flow', input([{ action: 'Open', observation: 'A form' }])));
    expect(r).not.toHaveProperty('friction');
  });
});
