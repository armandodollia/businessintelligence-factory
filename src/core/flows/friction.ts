/**
 * Friction evidence of a flow (design 2026-11-26-review-signals-design.md §5.2): the steps whose
 * expectation was `partly` or `not_met`, with what was expected and what was seen, and how many steps
 * had an expectation at all. Steps saved before expectations existed have none and never count as met
 * (R25). Mismatches change no score (R24): the checks and the personas weigh them.
 */
import type { Store } from '../store/db.js';
import { flowSteps } from './flows.js';
import type { Expectation, FlowStep, MismatchKind } from './types.js';

export type FrictionPoint = {
  seq: number;
  expected: string;
  seen: string;
  expectation: Exclude<Expectation, 'met'>;
  mismatch: MismatchKind;
  artifactId?: string;
};
/** How many steps had an expectation and how many of those were not (fully) met. */
export type FrictionCounts = {
  /** Steps with an expectation. */
  recorded: number;
  notMet: number;
  partly: number;
  /** All steps of the flow version. */
  steps: number;
};
export type FlowFriction = FrictionCounts & { points: FrictionPoint[] };

const MISMATCH_TEXT: Record<MismatchKind, string> = {
  asked_more: 'asked for more than expected',
  extra_step: 'an extra step',
  cost_or_plan: 'a price, plan or commitment not expected',
  missing_option: 'an expected option was missing',
  different_result: 'a different result',
  error: 'an error',
  other: 'something else',
};

/** A mismatch kind in words: "asked for more than expected", … */
export function mismatchLabel(kind: MismatchKind): string {
  return MISMATCH_TEXT[kind];
}

/** The friction of steps already read (`flowFriction` of their flow). */
export function frictionOf(steps: FlowStep[]): FlowFriction {
  const points: FrictionPoint[] = [];
  for (const s of steps) {
    if (s.expectation !== 'partly' && s.expectation !== 'not_met') continue;
    points.push({
      seq: s.seq,
      expected: s.expected ?? '',
      seen: s.observation,
      expectation: s.expectation,
      mismatch: s.mismatch ?? 'other',
      ...(s.artifactId !== undefined ? { artifactId: s.artifactId } : {}),
    });
  }
  return {
    recorded: steps.filter((s) => s.expectation !== undefined).length,
    notMet: points.filter((p) => p.expectation === 'not_met').length,
    partly: points.filter((p) => p.expectation === 'partly').length,
    steps: steps.length,
    points,
  };
}

/** The friction of one flow version, steps in order; with `taskId`, as that walk reads the steps (`flowSteps`). */
export function flowFriction(store: Store, flowId: string, taskId?: string): FlowFriction {
  return frictionOf(flowSteps(store, flowId, taskId));
}

/** The counts of `flowFriction` without the steps' text (served on the Flows page's ranking rows). */
export function flowFrictionCounts(store: Store, flowId: string): FrictionCounts {
  const { points: _points, ...counts } = flowFriction(store, flowId);
  return counts;
}
