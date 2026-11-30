/**
 * The `--budget-usd` stop of the developer checks (design 2026-11-26-review-signals-design.md §6; council round 5,
 * correctness/F19): a run of unknown cost counts at its expected cost, and with no expected cost at all no run
 * starts under a budget; a budget of $0 refuses every run.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { historyEstimate, UsageMeter, type RunKind } from '../../../scripts/devchecks/report.js';
import { openStore, type Store } from '../../../src/core/store/db.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});
const store = () => {
  const s = openStore(':memory:');
  opened.push(s);
  return s;
};

describe('UsageMeter under --budget-usd', () => {
  it('without a budget every run may start', () => {
    expect(new UsageMeter(store()).allows()).toBe(true);
    expect(new UsageMeter(store(), { estimateUsd: 5 }).allows()).toBe(true);
  });

  it('a budget of $0 refuses every run, with an estimate or without one', () => {
    expect(new UsageMeter(store(), { budgetUsd: 0, estimateUsd: 0.25 }).allows()).toBe(false);
    expect(new UsageMeter(store(), { budgetUsd: 0 }).allows()).toBe(false);
    expect(new UsageMeter(store(), { budgetUsd: 0, estimateUsd: 0 }).allows()).toBe(false);
  });

  it('a run of unknown cost cannot be kept under a budget: no estimate (or a $0 one) and no priced run refuses it', () => {
    const m = new UsageMeter(store(), { budgetUsd: 1 });
    expect(m.allows()).toBe(false);
    expect(m.stopReason()).toMatch(/no cost estimate/);
    expect(new UsageMeter(store(), { budgetUsd: 1, estimateUsd: 0 }).allows()).toBe(false);
  });

  it('with an estimate, runs start while the spend plus one more stays within the budget; a run with no recorded cost counts at the estimate', () => {
    const m = new UsageMeter(store(), { budgetUsd: 0.6, estimateUsd: 0.25 });
    expect(m.allows()).toBe(true);
    m.record('arun_a'); // no usage recorded: counted at $0.25
    expect(m.spentUsd).toBe(0.25);
    expect(m.allows()).toBe(true);
    m.record('arun_b');
    expect(m.spentUsd).toBe(0.5);
    expect(m.allows()).toBe(false);
    expect(m.stopReason()).toMatch(/budget of \$0\.6: \$0\.5 spent in 2 runs, about \$0\.25 for a run/);
  });
});

/** A finished run of `kind` that cost `usd` (its usage row, as the supervisor records it). */
function pricedRun(s: Store, kind: RunKind, usd: number): string {
  const id = `arun_${Math.random().toString(36).slice(2)}`;
  s.db
    .prepare(`INSERT INTO agent_usage (id, workspace_id, run_id, role, provider, model, attempt, cost_usd, created_at) VALUES (?, 'ws_a', ?, ?, ?, ?, 1, ?, ?)`)
    .run(`use_${id}`, id, kind.role, kind.model.provider, kind.model.model, usd, new Date().toISOString());
  return id;
}

const HAIKU: RunKind = { role: 'worker', model: { provider: 'claude', model: 'haiku' } };
const OPUS: RunKind = { role: 'persona', model: { provider: 'claude', model: 'opus' } };
const HAIKU_PERSONA: RunKind = { role: 'persona', model: { provider: 'claude', model: 'haiku' } };

describe('the expected cost is per kind of run (council round 6, correctness/F19)', () => {
  it('priced runs of one model and role do not price a run of another: that run is of unknown cost and does not start', () => {
    const s = store();
    const m = new UsageMeter(s, { budgetUsd: 1 });
    m.record(pricedRun(s, HAIKU, 0.01), HAIKU);
    expect(m.allows(HAIKU)).toBe(true);
    expect(m.allows(OPUS)).toBe(false);
    expect(m.stopReason()).toMatch(/no cost estimate for a persona run on claude\/opus/);
    // Same model, other role: unknown too.
    expect(m.allows(HAIKU_PERSONA)).toBe(false);
  });

  it('historyEstimate prices a kind from the data\'s runs of the same role and model only', () => {
    const s = store();
    pricedRun(s, HAIKU, 0.02);
    pricedRun(s, HAIKU, 0.04);
    const estimate = historyEstimate(s);
    expect(estimate(HAIKU)).toBeCloseTo(0.03);
    expect(estimate(OPUS)).toBeUndefined();
    expect(estimate(HAIKU_PERSONA)).toBeUndefined();
    const m = new UsageMeter(s, { budgetUsd: 5, estimateUsd: estimate });
    expect(m.allows(HAIKU)).toBe(true);
    expect(m.allows(OPUS)).toBe(false);
  });

  it('the mean of the priced runs of a kind replaces its estimate: budget $1, estimate $0.10, runs costing $0.45, the third is refused', () => {
    const s = store();
    const m = new UsageMeter(s, { budgetUsd: 1, estimateUsd: 0.1 });
    expect(m.allows(OPUS)).toBe(true);
    m.record(pricedRun(s, OPUS, 0.45), OPUS);
    expect(m.allows(OPUS)).toBe(true); // 0.45 + 0.45 <= 1
    m.record(pricedRun(s, OPUS, 0.45), OPUS);
    expect(m.expectedUsd(OPUS)).toBeCloseTo(0.45);
    expect(m.allows(OPUS)).toBe(false); // 0.90 + 0.45 > 1 (with the estimate it would fit: 0.90 + 0.10)
    expect(m.stopReason()).toMatch(/\$0\.9 spent in 2 runs, about \$0\.45 for a persona run on claude\/opus/);
    // Another kind still starts at the estimate.
    expect(m.allows(HAIKU)).toBe(true);
  });
});

describe('round 7, correctness/F19: historyEstimate takes the cost the usage report takes', () => {
  it('a run priced only by its CLI (no computed cost) counts at that cost, as in usageTotals', () => {
    const s = store();
    const id = 'arun_cli_only';
    s.db
      .prepare(`INSERT INTO agent_usage (id, workspace_id, run_id, role, provider, model, attempt, cli_reported_cost_usd, created_at) VALUES (?, 'ws_a', ?, ?, ?, ?, 1, ?, ?)`)
      .run(`use_${id}`, id, HAIKU.role, HAIKU.model.provider, HAIKU.model.model, 0.3, new Date().toISOString());
    pricedRun(s, HAIKU, 0.1);
    expect(historyEstimate(s)(HAIKU)).toBeCloseTo(0.2);
    // A computed cost wins over the CLI's on the same row, as in the usage report.
    s.db.prepare('UPDATE agent_usage SET cost_usd = 0.5 WHERE run_id = ?').run(id);
    expect(historyEstimate(s)(HAIKU)).toBeCloseTo(0.3);
  });
});

describe('round 7, test-value/F36: two models in one role are two kinds', () => {
  const SONNET: RunKind = { role: 'worker', model: { provider: 'claude', model: 'sonnet' } };

  it('the meter prices each model of a role by its own runs, and refuses the one it cannot price', () => {
    const s = store();
    const m = new UsageMeter(s, { budgetUsd: 1 });
    m.record(pricedRun(s, HAIKU, 0.05), HAIKU);
    expect(m.expectedUsd(HAIKU)).toBeCloseTo(0.05);
    expect(m.expectedUsd(SONNET)).toBeUndefined();
    expect(m.allows(SONNET)).toBe(false);
    m.record(pricedRun(s, SONNET, 0.5), SONNET);
    expect(m.expectedUsd(SONNET)).toBeCloseTo(0.5);
    expect(m.expectedUsd(HAIKU)).toBeCloseTo(0.05);
    expect(m.allows(HAIKU)).toBe(true); // 0.55 + 0.05
    expect(m.allows(SONNET)).toBe(false); // 0.55 + 0.5
  });

  it('historyEstimate prices each model of a role by its own runs', () => {
    const s = store();
    pricedRun(s, HAIKU, 0.02);
    pricedRun(s, SONNET, 0.4);
    pricedRun(s, SONNET, 0.6);
    const estimate = historyEstimate(s);
    expect(estimate(HAIKU)).toBeCloseTo(0.02);
    expect(estimate(SONNET)).toBeCloseTo(0.5);
    expect(estimate({ role: 'worker', model: { provider: 'codex', model: 'sonnet' } })).toBeUndefined();
  });
});
