/**
 * Planted-defect audits (design 2026-11-26-review-signals-design.md §3.7): what the "Planted defects" section
 * of the Audits & experiments page, the "Reviewer catch rate" table of the Metrics page and the Usage page's
 * label say. Behaviour only; `views/PlantedDefects.tsx` and the pages render it. The catch rates are the server's.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { get, post } from './api.js';
import { useResource } from './hooks.js';
import { formatRate, formatUsd } from './usage.js';
import type { CatchRate, CatchRateGroup, CatchRateRow } from '../../../src/core/learning/plants/store.js';
import type { AuditMissRate } from '../../../src/core/learning/wpfTypes.js';
import type { Mutator, Plant, PlantItemType, PlantReview, PlantVerdict } from '../../../src/core/learning/plants/types.js';

export type { CatchRate, CatchRateGroup, CatchRateRow, Mutator, Plant, PlantItemType, PlantReview, PlantVerdict };

/** `GET …/plants/catch-rates`: the table of the window and the reviewer-audit miss rate of the same window. */
export type CatchRateView = { rows: CatchRateRow[]; mutators: Mutator[]; auditMissRate: AuditMissRate };

/** A plant as the list serves it: no before / after text, each review's verdict. */
export type PlantRow = Omit<Plant, 'before' | 'after' | 'seed'> & {
  reviews: Array<Pick<PlantReview, 'id' | 'model' | 'verdict' | 'member' | 'lens' | 'score' | 'runId' | 'promptVersion'>>;
};

/** `GET /api/workspaces/:id/plants`. */
export type PlantsView = {
  rootWorkspaceId: string;
  summary: {
    /** By state: a verdict, `running`, or `failed` (ended without a verdict). */
    counts: Record<PlantVerdict | 'running' | 'failed', number>;
    total: number;
    week: { since: string; runs: number; costUsd: number; runsPerWeek: number; maxCostUsdPerWeek: number };
    enabled: boolean;
    maxPerRequest: number;
  };
  rates: { groupBy: CatchRateGroup; groups: CatchRate[] };
  plants: PlantRow[];
};

/** `GET /api/workspaces/:id/plants/:plantId`: the only place plant text is served. */
export type PlantDetail = Plant & { reviews: PlantReview[] };

const ws = (id: string) => `/api/workspaces/${encodeURIComponent(id)}`;

export const plantsApi = {
  list: (wsId: string, groupBy: CatchRateGroup = 'model') => get<PlantsView>(`${ws(wsId)}/plants?groupBy=${groupBy}`),
  detail: (wsId: string, plantId: string) => get<PlantDetail>(`${ws(wsId)}/plants/${encodeURIComponent(plantId)}`),
  /** The Metrics page's catch-rate table of a window, as the server computes it. */
  catchRates: (wsId: string, window: { since: string; until: string }) =>
    get<CatchRateView>(`${ws(wsId)}/plants/catch-rates?since=${encodeURIComponent(window.since)}&until=${encodeURIComponent(window.until)}`),
  start: (wsId: string, body: { n?: number; taskIds?: string[]; itemTypes?: PlantItemType[]; mutators?: Mutator[] }) =>
    post<{ batchId: string; plants: PlantRow[] }>(`${ws(wsId)}/plants`, body),
};

// ---------------------------------------------------------------------------
// words

/** What every view of a plant says it is. */
export const PLANT_LABEL = 'planted defect, not real research';

const VERDICTS: Record<PlantVerdict, string> = {
  caught: 'caught',
  noticed: 'noticed but passed',
  failed_elsewhere: 'failed for another reason',
  missed: 'MISSED',
  invalid: 'no valid review',
  skipped: 'skipped',
};

const MUTATORS: Record<Mutator, string> = {
  figure: 'changed figure',
  unsupported: 'unsupported claim added',
  wrong_citation: 'wrong citation',
  wrong_subject: 'wrong subject',
  overgeneralize: 'overgeneralized',
  drop_qualifier: 'dropped qualifier',
  wrong_quote: 'altered quote',
};

/** A plant's (or a review's) state in words. */
export function plantVerdictLabel(p: { status?: Plant['status']; verdict?: PlantVerdict | undefined; reason?: string | undefined }): string {
  if (p.status === 'running') return 'running…';
  if (p.status === 'queued') return 'queued…';
  if (p.status === 'failed') return `failed${p.reason ? `: ${p.reason}` : ''}`;
  if (!p.verdict) return '—';
  return p.verdict === 'skipped' && p.reason ? `skipped: ${p.reason}` : VERDICTS[p.verdict];
}

export const mutatorLabel = (m: Mutator): string => MUTATORS[m] ?? m;

/** The planted task, as the plant list names it: its type, id and the round replayed. */
export function plantTaskLabel(p: Pick<PlantRow, 'taskType' | 'taskId' | 'round'>): { type: string; id: string; round: string } {
  return { type: p.taskType, id: p.taskId, round: `(round ${p.round})` };
}

/** A mutator's variant (which way a figure moved, which qualifier was dropped), or '-' for a mutator without one. */
export const variantLabel = (variant: string | undefined): string => variant ?? '-';

/** The planted field in words: `claim`, `step 2 observation`, `profile goals (value)`, `cited findings`. */
export function fieldLabel(field: string): string {
  const step = /^step:(\d+):observation$/.exec(field);
  if (step) return `step ${step[1]} observation`;
  const profile = /^profile:([^:]+):(value|evidence)$/.exec(field);
  if (profile) return `profile ${profile[1]} (${profile[2]})`;
  return field === 'findingIds' ? 'cited findings' : field;
}

/** Who reviewed: `codex/gpt-6.1-sol`, or `member a (evidence) · claude/opus`. */
export function reviewerLabel(r: Pick<PlantReview, 'model' | 'member' | 'lens'>): string {
  const model = `${r.model.provider}/${r.model.model}`;
  return r.member ? `${r.member} (${r.lens ?? '?'}) · ${model}` : model;
}

/** This week's runs and cost against the caps. */
export function weekLine(s: PlantsView['summary']): string {
  const w = s.week;
  return `This week: ${w.runs} of ${w.runsPerWeek} runs, ${formatUsd(w.costUsd)} of ${formatUsd(w.maxCostUsdPerWeek)}${s.enabled ? '' : ' (weekly plants are off)'}`;
}

/** The counts by verdict. */
export function countsLine(s: PlantsView['summary']): string {
  const c = s.counts;
  const parts = [`${s.total} plants`, `${c.caught} caught`, `${c.noticed} noticed`, `${c.failed_elsewhere} failed elsewhere`, `${c.missed} missed`];
  if (c.invalid) parts.push(`${c.invalid} invalid`);
  if (c.skipped) parts.push(`${c.skipped} skipped`);
  if (c.running) parts.push(`${c.running} running`);
  if (c.failed) parts.push(`${c.failed} failed`); // ended without a verdict (council round 13, ui/F19)
  return parts.join(' · ');
}

/** A catch rate cell: the rate and `n`, or "too few plants". */
export function rateCell(r: Pick<CatchRate, 'rate' | 'n' | 'tooFew'> | undefined): string {
  if (!r || r.n === 0) return '—';
  return `${formatRate(r.rate)} (n=${r.n}${r.tooFew ? ', too few plants' : ''})`;
}

// ---------------------------------------------------------------------------
// the Usage page

/** How the Usage page labels a plant run, and what its prompt view says. */
export const PLANT_RUN_LABEL = 'Planted-defect audit';
/** A plant run's events quote the planted text, which only the plant detail serves: the server sends none. */
export const PLANT_RUN_NOTE = `This run is a planted-defect audit: its prompt contains a ${PLANT_LABEL}. Its events are not shown; the plant's detail under Audits & experiments shows what was planted and each verdict.`;

/** Ids of the plant runs of the list (the Usage page labels them "Planted-defect audit"). */
export function plantRunIds(view: Pick<PlantsView, 'plants'> | undefined): Set<string> {
  return new Set((Array.isArray(view?.plants) ? view.plants : []).flatMap((p) => p.reviews.flatMap((r) => (r.runId ? [r.runId] : []))));
}

/** The Usage page's own line for plant runs: how many and what they cost. */
export function plantUsageLine(runs: Array<{ id: string; usage: { costUsd: number; totalTokens: number } }>, ids: Set<string>): string | null {
  const mine = runs.filter((r) => ids.has(r.id));
  if (!mine.length) return null;
  const cost = mine.reduce((s, r) => s + r.usage.costUsd, 0);
  return `Planted-defect audits: ${mine.length} run${mine.length === 1 ? '' : 's'}, ${formatUsd(cost)}`;
}

// ---------------------------------------------------------------------------
// hooks

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
/** Poll interval while a plant runs (nothing on the event bus reports a plant run). */
export const PLANT_POLL_MS = 2000;

/** The tree's plants: summary, rates, list, run now, the selected plant's detail. */
export function usePlants(wsId: string) {
  const res = useResource(`plants:${wsId}`, () => plantsApi.list(wsId));
  // A server without plant routes (or a test stub) answers something else: show nothing.
  const view = res.data && Array.isArray(res.data.plants) ? res.data : undefined;
  const running = (view?.summary.counts.running ?? 0) > 0;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void res.reload(), PLANT_POLL_MS);
    return () => clearInterval(t);
  }, [running, res.reload]);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const runNow = useCallback(
    async (n: number) => {
      setBusy(true);
      setActionError(null);
      try {
        await plantsApi.start(wsId, { n });
        await res.reload();
      } catch (e) {
        setActionError(errMsg(e));
      } finally {
        setBusy(false);
      }
    },
    [wsId, res.reload],
  );
  return { view, loading: res.loading, error: res.error, running, busy, actionError, runNow, selected, select: setSelected };
}

/**
 * One plant with its text (only when one is selected). While the plant has not ended it is read again every
 * `PLANT_POLL_MS` (council round 15, ui/F21), as the list is, so its verdict and reviews show when they come.
 */
export function usePlantDetail(wsId: string, plantId: string | null) {
  const res = useResource(`plant:${wsId}:${plantId ?? ''}`, plantId ? () => plantsApi.detail(wsId, plantId) : null);
  const open = res.data?.status === 'queued' || res.data?.status === 'running';
  useEffect(() => {
    if (!open) return;
    const t = setInterval(() => void res.reload(), PLANT_POLL_MS);
    return () => clearInterval(t);
  }, [open, res.reload]);
  return { plant: res.data ?? null, loading: res.loading, error: res.error };
}

/**
 * The catch-rate table of the Metrics page for a window and the reviewer-audit miss rate of the same window, as the
 * server serves them in one response (the one source of both). `loaded`: a response came (until then the page says it
 * is loading, never that there are no plants).
 */
export function useCatchRates(wsId: string, window: { since: string; until: string }) {
  const res = useResource(`plant-rates:${wsId}:${window.since}:${window.until}`, () => plantsApi.catchRates(wsId, window));
  const rows = Array.isArray(res.data?.rows) ? res.data.rows : [];
  const mutators = Array.isArray(res.data?.mutators) ? res.data.mutators : [];
  const miss = res.data?.auditMissRate ?? { rate: null, n: 0 };
  return { rows, mutators, miss, loaded: res.data !== undefined, loading: res.loading, error: res.error };
}

/** Plant run ids of the tree, for the Usage page. */
export function usePlantRunIds(wsId: string | null | undefined) {
  const res = useResource(`plants:${wsId ?? ''}`, wsId ? () => plantsApi.list(wsId) : null);
  return useMemo(() => plantRunIds(res.data), [res.data]);
}
