// @vitest-environment jsdom
/**
 * Expected vs seen on the Flows page (design 2026-11-26-review-signals-design.md §5.2, R25): the step
 * card shows "Expected" above "What we saw" with a badge on a mismatch and "not recorded" for an old
 * step; the steps strip, the ranking row and the compare view say how many steps were not as
 * expected (or that expectations were not recorded); a check answer shows the mismatch of the steps it
 * rests on.
 */
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkStepMismatches, frictionCounts, frictionText, mismatchBadge } from '../../web/src/logic/flows.js';
import type { FlowStep, RankedFlowRow } from '../../web/src/logic/types.js';
import { FlowCompare } from '../../web/src/views/flows/FlowCompare.js';
import { CheckStepMismatches, RowBadges, StepCard, StepStrip } from '../../web/src/views/flows/parts.js';
import { RowPanel } from '../../web/src/views/flows/RowPanel.js';

const T = '2026-11-26T00:00:00Z';

const OLD: FlowStep = { flowId: 'flw_a', seq: 1, action: 'Opened the sign-up page', observation: 'A form', asked: [] };
const MET: FlowStep = { flowId: 'flw_a', seq: 2, action: 'Submitted', observation: 'Check your inbox', asked: [], expected: 'A message to check the inbox', expectation: 'met' };
const ASKED: FlowStep = {
  flowId: 'flw_a', seq: 3, action: 'Opened the link', observation: 'A phone number field', asked: ['phone'], expected: 'The dashboard', expectation: 'not_met', mismatch: 'asked_more',
};
const PARTLY: FlowStep = {
  flowId: 'flw_a', seq: 4, action: 'Skipped the phone', observation: 'A plan picker', asked: [], expected: 'The dashboard', expectation: 'partly', mismatch: 'cost_or_plan',
};

function flowOf(id: string, over: Record<string, unknown> = {}) {
  return {
    id, workspaceId: 'ws_1', rootWorkspaceId: 'ws_1', subjectEntityId: 'ent_a', flowTypeId: 'fty_signup', variant: 'email', variantKey: 'email',
    isPrimary: true, name: 'Sign-up by email', goal: 'Create an account', reachedGoal: true, stepsHash: 'h', lineageId: id, version: 1, lifecycle: 'current' as const,
    status: 'verified' as const, firstSeenAt: T, confirmCount: 0, createdAt: T, ...over,
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('expected vs seen: wording', () => {
  it('counts and says how many steps were not as expected, and how many had an expectation', () => {
    expect(frictionCounts([OLD, MET, ASKED, PARTLY])).toEqual({ recorded: 3, notMet: 1, partly: 1, steps: 4 });
    expect(frictionText({ recorded: 3, notMet: 1, partly: 1, steps: 4 })).toBe('2 of 4 steps not as expected (expectations recorded on 3)');
    expect(frictionText({ recorded: 8, notMet: 2, partly: 0, steps: 8 })).toBe('2 of 8 steps not as expected');
    expect(frictionText({ recorded: 8, notMet: 0, partly: 0, steps: 8 })).toBe('0 of 8 steps not as expected');
    expect(frictionText({ recorded: 0, notMet: 0, partly: 0, steps: 5 })).toBe('expectations not recorded');
    expect(mismatchBadge(ASKED)).toBe('not as expected: asked for more');
    expect(mismatchBadge(PARTLY)).toBe('partly as expected: a price or plan not expected');
    expect(mismatchBadge(MET)).toBeUndefined();
    expect(mismatchBadge(OLD)).toBeUndefined();
  });

  it('the mismatches of the steps a check answer rests on', () => {
    expect(checkStepMismatches([1, 2, 3, 4, 9], [OLD, MET, ASKED, PARTLY])).toEqual([
      { seq: 3, text: 'not as expected: asked for more' },
      { seq: 4, text: 'partly as expected: a price or plan not expected' },
    ]);
    expect(checkStepMismatches([1, 2], [OLD, MET])).toEqual([]);
  });
});

describe('expected vs seen: step card and strip', () => {
  it('an old step reads "not recorded"', () => {
    render(<StepCard step={OLD} />);
    const card = document.querySelector('.flow-step') as HTMLElement;
    expect(within(card).getByText('Expected')).toBeTruthy();
    expect(within(card).getByText('not recorded')).toBeTruthy();
    expect(card.querySelector('.tag')).toBeNull();
  });

  it('a met step shows its expectation above what we saw, without a badge', () => {
    render(<StepCard step={MET} />);
    const card = document.querySelector('.flow-step') as HTMLElement;
    const terms = [...card.querySelectorAll('dt')].map((d) => d.textContent);
    expect(terms.indexOf('Expected')).toBeLessThan(terms.indexOf('What we saw'));
    expect(terms.indexOf('Expected')).toBeGreaterThan(-1);
    expect(within(card).getByText('A message to check the inbox')).toBeTruthy();
    expect(within(card).getByText('as expected')).toBeTruthy();
    expect(card.querySelector('.tag')).toBeNull();
  });

  it('a mismatch gets a badge', () => {
    render(<StepCard step={ASKED} />);
    const card = document.querySelector('.flow-step') as HTMLElement;
    expect(within(card).getByText('The dashboard')).toBeTruthy();
    expect(card.querySelector('.tag')!.textContent).toBe('not as expected: asked for more');
  });

  it('the strip says how many steps were not as expected', () => {
    render(<StepStrip steps={[OLD, MET, ASKED, PARTLY]} />);
    expect(screen.getByText('2 of 4 steps not as expected (expectations recorded on 3)')).toBeTruthy();
    cleanup();
    render(<StepStrip steps={[OLD]} />);
    expect(screen.getByText('expectations not recorded')).toBeTruthy();
  });

  it('a check answer shows the mismatch of each step it rests on', () => {
    render(<CheckStepMismatches stepRefs={[2, 3]} steps={[OLD, MET, ASKED]} />);
    expect(screen.getByText('step 3: not as expected: asked for more')).toBeTruthy();
    expect(screen.queryByText(/step 2/)).toBeNull();
    cleanup();
    const { container } = render(<CheckStepMismatches stepRefs={[1, 2]} steps={[OLD, MET]} />);
    expect(container.textContent).toBe('');
  });
});

describe('expected vs seen: ranking row and compare view', () => {
  const row = (friction?: RankedFlowRow['friction']): RankedFlowRow => ({
    flowId: 'flw_a', position: 1, decidedBy: 'blend', subject: { id: 'ent_a', name: 'Acme' }, primary: true, partial: false, reviews: { total: 0, negative: 0 },
    wins: 0, comparisons: 0, flow: flowOf('flw_a') as RankedFlowRow['flow'], ...(friction ? { friction } : {}),
  });
  const panel = (r: RankedFlowRow) =>
    render(
      <RowPanel row={r} mode="react" others={[]} labelOf={(x) => x.subject.name} busy={false} onReact={async () => true} onOverride={async () => true} onCompare={() => {}} />,
    );

  it('the ranking row itself shows the count, without opening its panel', () => {
    const badges = (r: RankedFlowRow) => render(<RowBadges row={r} ranked={[r]} noPersonas={false} overrides={[]} />);
    badges(row({ recorded: 8, notMet: 2, partly: 0, steps: 8 }));
    expect(screen.getByText('2 of 8 steps not as expected')).toBeTruthy();
    cleanup();
    badges(row({ recorded: 0, notMet: 0, partly: 0, steps: 3 }));
    expect(screen.getByText('expectations not recorded')).toBeTruthy();
    cleanup();
    badges(row());
    expect(screen.queryByText(/expected/)).toBeNull();
    cleanup();
    // The panel under the row does not say it again.
    panel(row({ recorded: 8, notMet: 2, partly: 0, steps: 8 }));
    expect(screen.queryByText(/not as expected/)).toBeNull();
  });

  beforeEach(() => {
    vi.stubGlobal('EventSource', class { addEventListener() {} removeEventListener() {} close() {} });
  });

  it('the compare view shows the count per flow', async () => {
    const signup = { id: 'fty_signup', rootWorkspaceId: 'ws_1', key: 'sign_up', name: 'Sign-up', definition: 'd', status: 'active' as const, createdAt: T, updatedAt: T };
    const body = {
      flowType: signup,
      a: { flow: flowOf('flw_a'), subject: { id: 'ent_a', name: 'Acme' }, primary: true, partial: false, steps: [OLD, MET, ASKED, PARTLY] },
      b: { flow: flowOf('flw_b', { subjectEntityId: 'ent_b' }), subject: { id: 'ent_b', name: 'Globex' }, primary: true, partial: false, steps: [{ ...OLD, flowId: 'flw_b' }] },
      verdicts: [],
      overrides: [],
    };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })));
    render(<FlowCompare wsId="ws_1" a="flw_a" b="flw_b" onBack={() => {}} />);
    expect(await screen.findByText('2 of 4 steps not as expected (expectations recorded on 3)')).toBeTruthy();
    expect(screen.getByText('expectations not recorded')).toBeTruthy();
    expect(screen.getAllByText('not as expected: asked for more').length).toBeGreaterThan(0);
  });
});
