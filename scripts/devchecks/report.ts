/**
 * What the developer checks spend and print (design 2026-11-26-review-signals-design.md §6): the usage of
 * the runs a script made on the copy (from the copy's `agent_usage`), the `--budget-usd` stop, and the
 * tables written to stdout.
 */
import { usageTotals, type UsageTotals } from '../../src/core/metrics/usage.js';
import type { Store } from '../../src/core/store/db.js';
import type { ModelRef } from '../../src/core/types.js';

const ZERO: UsageTotals = { runs: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, costUsd: 0, cliReportedCostUsd: 0, unpriced: 0 };

const roundUsd = (v: number) => Math.round(v * 1e6) / 1e6;

/** What a run is, for its expected cost: its role and model (a paraphrase worker and a persona read cost apart). */
export type RunKind = { role: string; model: Pick<ModelRef, 'provider' | 'model'> };

const kindKey = (k: RunKind | undefined) => (k ? `${k.role}|${k.model.provider}/${k.model.model}` : '?');
const kindLabel = (k: RunKind | undefined) => (k ? `a ${k.role} run on ${k.model.provider}/${k.model.model}` : 'a run');

/** The role and model of a recorded agent run (undefined when the run is not in the store). */
function kindOfRun(store: Store, agentRunId: string): RunKind | undefined {
  const run = store.agentRuns.get(agentRunId);
  return run ? { role: run.role, model: run.model } : undefined;
}

/**
 * The runs a script made and what they cost. `allows(kind)` says whether the next run of that kind (role and
 * model) may start: it may not when the spend so far plus the expected cost of that run would pass the budget.
 * The expected cost is per kind (council round 6, correctness/F19): the mean of the runs of that kind made so
 * far that have a cost, or while none has one the estimate for that kind (`estimateUsd`: a number for every kind,
 * or a function such as `historyEstimate`). A run with no recorded cost (a CLI that reports none, a model without
 * a price) counts against the budget at its kind's expected cost. Under a budget a run whose cost is unknown (no
 * priced run of its kind and no estimate above $0) never starts: it could cost anything, and what another model
 * or role costs says nothing about it. So a budget of $0 refuses every run.
 */
export class UsageMeter {
  private readonly runIds: string[] = [];
  /** Recorded costs, plus the expected cost of each run without one. */
  private spent = 0;
  private readonly priced = new Map<string, { runs: number; usd: number }>();
  private refused?: RunKind;

  constructor(
    private readonly store: Store,
    private readonly opts: { budgetUsd?: number; estimateUsd?: number | ((kind: RunKind) => number | undefined) } = {},
  ) {}

  /** What one more run of `kind` is expected to cost; undefined when unknown (no priced run of it, no estimate above $0). */
  expectedUsd(kind?: RunKind): number | undefined {
    const p = this.priced.get(kindKey(kind));
    if (p?.runs) return p.usd / p.runs;
    const e = typeof this.opts.estimateUsd === 'function' ? (kind ? this.opts.estimateUsd(kind) : undefined) : this.opts.estimateUsd;
    return e !== undefined && e > 0 ? e : undefined;
  }

  /** Whether a run of `kind` may start now. */
  allows(kind?: RunKind): boolean {
    if (this.opts.budgetUsd === undefined) return true;
    const expected = this.expectedUsd(kind);
    const ok = expected !== undefined && this.spent + expected <= this.opts.budgetUsd;
    if (!ok) this.refused = kind;
    return ok;
  }

  /** Why the last run `allows` refused may not start (for the report). */
  stopReason(): string {
    const kind = this.refused;
    const expected = this.expectedUsd(kind);
    const each =
      expected === undefined ? `no cost estimate for ${kindLabel(kind)} (no priced run of it in the data)` : `about $${roundUsd(expected)} for ${kindLabel(kind)}`;
    return `stopped before passing the budget of $${this.opts.budgetUsd}: $${roundUsd(this.spent)} spent in ${this.runIds.length} runs, ${each}`;
  }

  /** Counts a finished run (of `kind`, else the role and model the store records for it); answers its recorded cost. */
  record(agentRunId: string, kind: RunKind | undefined = kindOfRun(this.store, agentRunId)): number {
    const cost = usageTotals(this.store, { runId: agentRunId }).costUsd;
    this.spent += cost > 0 ? cost : (this.expectedUsd(kind) ?? 0);
    if (cost > 0) {
      const p = this.priced.get(kindKey(kind)) ?? { runs: 0, usd: 0 };
      this.priced.set(kindKey(kind), { runs: p.runs + 1, usd: p.usd + cost });
    }
    this.runIds.push(agentRunId);
    return cost;
  }

  get runs(): number {
    return this.runIds.length;
  }

  get spentUsd(): number {
    return roundUsd(this.spent);
  }

  /** Usage of the recorded runs, summed. */
  totals(): UsageTotals {
    const t = { ...ZERO };
    for (const id of this.runIds) {
      const u = usageTotals(this.store, { runId: id });
      for (const k of Object.keys(t) as Array<keyof UsageTotals>) t[k] += u[k];
    }
    t.runs = this.runIds.length;
    t.costUsd = roundUsd(t.costUsd);
    t.cliReportedCostUsd = roundUsd(t.cliReportedCostUsd);
    return t;
  }
}

/**
 * The estimate of a kind of run from the data: the mean cost of the priced runs of the same role and model
 * (`undefined` when there is none, so such a run is of unknown cost). A run's cost is the usage report's
 * (`meanRunCostUsd`, through `usageTotals`: the computed cost, else the CLI-reported one; council round 7,
 * correctness/F19).
 */
export function historyEstimate(store: Store): (kind: RunKind) => number | undefined {
  const memo = new Map<string, number | undefined>();
  return (kind) => {
    const key = kindKey(kind);
    if (!memo.has(key)) {
      const runs = store.db
        .prepare('SELECT DISTINCT run_id AS r FROM agent_usage WHERE role = ? AND provider = ? AND model = ?')
        .all(kind.role, kind.model.provider, kind.model.model) as Array<{ r: string }>;
      memo.set(key, meanRunCostUsd(store, runs.map((x) => x.r)));
    }
    return memo.get(key);
  };
}

/** The mean cost of the runs among `agentRunIds` that have one (`undefined`: none has). */
export function meanRunCostUsd(store: Store, agentRunIds: string[]): number | undefined {
  const costs = agentRunIds.map((id) => usageTotals(store, { runId: id }).costUsd).filter((c) => c > 0);
  return costs.length ? costs.reduce((a, b) => a + b, 0) / costs.length : undefined;
}

/** What a check would cost, in words: the runs and, when it is known, the estimated total. */
export function planLine(runs: number, perRunUsd: number | undefined): string {
  const usd = (v: number, places: number) => `$${Math.round(v * 10 ** places) / 10 ** places}`;
  const cost = perRunUsd === undefined ? 'cost unknown (no earlier run of this kind has a recorded cost)' : `about ${usd(perRunUsd * runs, 2)} (about ${usd(perRunUsd, 4)} a run)`;
  return `${runs} agent runs, ${cost}`;
}

/** One line on what the runs used. */
export function usageLine(t: UsageTotals): string {
  const unpriced = t.unpriced ? `, ${t.unpriced} usage rows without a price` : '';
  return `Usage on the copy: ${t.runs} runs, ${t.totalTokens} tokens (${t.inputTokens} in, ${t.outputTokens} out, ${t.cacheReadTokens} cache read), $${t.costUsd}${unpriced}`;
}

/** A plain-text table: columns padded to their widest cell. */
export function table(headers: string[], rows: Array<Array<string | number>>): string {
  const cells = [headers, ...rows.map((r) => r.map(String))];
  const widths = headers.map((_, i) => Math.max(...cells.map((r) => (r[i] ?? '').length)));
  const line = (r: string[]) => r.map((c, i) => c.padEnd(widths[i]!)).join('  ').trimEnd();
  return [line(cells[0]!), line(widths.map((w) => '-'.repeat(w))), ...cells.slice(1).map(line)].join('\n');
}

/** `n` of `of` as a percentage with one decimal, or `-` when there is nothing to divide. */
export function pct(n: number, of: number): string {
  return of ? `${Math.round((n / of) * 1000) / 10}%` : '-';
}
