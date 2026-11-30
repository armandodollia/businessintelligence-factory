// @vitest-environment jsdom
/**
 * Planted-defect audits in the web app (design 2026-11-26-review-signals-design.md §3.7): the "Planted defects"
 * section renders the week's runs and the counts and starts a batch; a plant's detail is labelled as a planted
 * defect with before and after; the Metrics page's catch-rate table; the Usage page's label. Logic helpers.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PLANT_LABEL, PLANT_POLL_MS, countsLine, fieldLabel, plantRunIds, plantUsageLine, plantVerdictLabel, rateCell, weekLine,
  type PlantRow, type PlantsView,
} from '../../web/src/logic/plants.js';
import { catchRateTableOf } from '../../src/core/learning/plants/store.js';
import { PlantedDefects, ReviewerCatchRate } from '../../web/src/views/PlantedDefects.js';
import { Usage } from '../../web/src/views/Usage.js';

type Handler = (url: URL, body: unknown) => unknown;
let routes: Record<string, Handler>;
let calls: Array<{ method: string; path: string; body: unknown }>;

async function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), 'http://localhost');
  const method = (init?.method ?? 'GET').toUpperCase();
  const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null;
  calls.push({ method, path: url.pathname + url.search, body });
  const h = routes[`${method} ${url.pathname}`];
  const data = h ? h(url, body) : method === 'GET' ? [] : { error: 'not found' };
  return new Response(JSON.stringify(data), { status: h || method === 'GET' ? 200 : 404, headers: { 'content-type': 'application/json' } });
}

beforeEach(() => {
  routes = {};
  calls = [];
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
  vi.stubGlobal('EventSource', class {
    addEventListener() {}
    removeEventListener() {}
    close() {}
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const model = { provider: 'codex' as const, model: 'gpt-6.1-sol' };
const plant = (id: string, extra: Partial<PlantRow> = {}): PlantRow => ({
  id, batchId: 'pbat_1', rootWorkspaceId: 'ws_a', workspaceId: 'ws_a', taskId: 'tsk_1', taskType: 'news_scan', round: 1, itemType: 'finding', itemId: 'fnd_1',
  field: 'claim', mutator: 'figure', reviewedBy: 'single', status: 'done', verdict: 'missed', trigger: 'retro', actor: 'scheduler', createdAt: '2026-11-24T10:00:00.000Z',
  reviews: [{ id: `prev_${id}`, model, verdict: 'missed', score: 9, runId: `arun_${id}`, promptVersion: 'pv1' }], ...extra,
});
const VIEW: PlantsView = {
  rootWorkspaceId: 'ws_a',
  summary: {
    counts: { caught: 1, noticed: 0, failed_elsewhere: 0, missed: 1, invalid: 0, skipped: 0, running: 0, failed: 0 }, total: 2,
    week: { since: '2026-11-23T00:00:00.000Z', runs: 2, costUsd: 0.12, runsPerWeek: 4, maxCostUsdPerWeek: 1 }, enabled: true, maxPerRequest: 10,
  },
  rates: { groupBy: 'model', groups: [] },
  plants: [plant('plnt_1'), plant('plnt_2', { mutator: 'drop_qualifier', verdict: 'caught', reviews: [{ id: 'prev_2', model, verdict: 'caught', score: 3, runId: 'arun_plnt_2', promptVersion: 'pv1' }] })],
};

describe('plant logic', () => {
  it('words for verdicts, fields, the week, the counts and a rate', () => {
    expect(plantVerdictLabel({ status: 'running' })).toBe('running…');
    expect(plantVerdictLabel({ status: 'done', verdict: 'missed' })).toBe('MISSED');
    expect(plantVerdictLabel({ status: 'skipped', verdict: 'skipped', reason: 'cap' })).toBe('skipped: cap');
    expect(fieldLabel('step:2:observation')).toBe('step 2 observation');
    expect(fieldLabel('profile:goals:value')).toBe('profile goals (value)');
    expect(weekLine(VIEW.summary)).toBe('This week: 2 of 4 runs, $0.1200 of $1.00');
    expect(countsLine(VIEW.summary)).toBe('2 plants · 1 caught · 0 noticed · 0 failed elsewhere · 1 missed');
    // Council round 13, ui/F19: a plant that ended without a verdict is counted too.
    expect(countsLine({ ...VIEW.summary, total: 3, counts: { ...VIEW.summary.counts, failed: 1 } })).toBe(
      '3 plants · 1 caught · 0 noticed · 0 failed elsewhere · 1 missed · 1 failed',
    );
    expect(rateCell({ rate: 0.5, n: 4, tooFew: true })).toBe('50% (n=4, too few plants)');
    expect(rateCell(undefined)).toBe('—');
  });

  it('the catch-rate table (served by the server, council round 15): per reviewer model, prompt version and lens, per mutator, in the window; the council row', () => {
    const t = catchRateTableOf([
      ...VIEW.plants,
      plant('plnt_3', { reviewedBy: 'council', verdict: 'caught', reviews: [{ id: 'r', model: { provider: 'claude', model: 'opus' }, member: 'a', lens: 'evidence', verdict: 'caught', promptVersion: 'pv1' }] }),
      plant('plnt_old', { createdAt: '2026-01-01T00:00:00.000Z' }),
    ], { since: '2026-11-01', until: '' });
    expect(t.mutators).toEqual(['drop_qualifier', 'figure']);
    const codex = t.rows.find((r) => r.model === 'codex/gpt-6.1-sol')!;
    expect(codex).toMatchObject({ lens: 'single', promptVersion: 'pv1', all: { n: 2, rate: 0.5 } });
    expect(codex.byMutator.figure).toMatchObject({ n: 1, rate: 0 });
    expect(t.rows.find((r) => r.lens === 'council')).toMatchObject({ model: 'council', all: { n: 1, rate: 1 } });
    expect(t.rows.find((r) => r.lens === 'evidence')).toMatchObject({ model: 'claude/opus' });
  });

  it('the table\'s rate: failed elsewhere is in n, invalid is not; "too few plants" under 10 counted plants', () => {
    const verdicts = (...vs: Array<PlantRow['verdict']>) => vs.map((v, i) => plant(`plnt_v${i}`, { verdict: v, reviews: [{ id: `prev_v${i}`, model, verdict: v, promptVersion: 'pv1' }] }));
    const mix = catchRateTableOf(verdicts('caught', 'caught', 'failed_elsewhere', 'missed', 'invalid', 'invalid')).rows[0]!;
    expect(mix.all).toMatchObject({ n: 4, rate: 0.5, tooFew: true, invalid: 2 });
    const nine = catchRateTableOf(verdicts(...Array.from({ length: 5 }, () => 'caught' as const), ...Array.from({ length: 4 }, () => 'failed_elsewhere' as const), 'invalid')).rows[0]!;
    expect(nine.all).toMatchObject({ n: 9, rate: 0.556, tooFew: true });
    const ten = catchRateTableOf(verdicts(...Array.from({ length: 5 }, () => 'caught' as const), ...Array.from({ length: 5 }, () => 'failed_elsewhere' as const))).rows[0]!;
    expect(ten.all).toMatchObject({ n: 10, rate: 0.5, tooFew: false });
    expect(rateCell(ten.all)).toBe('50% (n=10)');
    expect(rateCell(nine.all)).toBe('56% (n=9, too few plants)');
  });

  it('plant run ids and the Usage line', () => {
    const ids = plantRunIds(VIEW);
    expect(ids).toEqual(new Set(['arun_plnt_1', 'arun_plnt_2']));
    expect(plantUsageLine([{ id: 'arun_plnt_1', usage: { costUsd: 0.1, totalTokens: 1 } }, { id: 'arun_x', usage: { costUsd: 5, totalTokens: 1 } }], ids)).toBe('Planted-defect audits: 1 run, $0.1000');
    expect(plantUsageLine([], ids)).toBeNull();
    expect(plantRunIds(undefined).size).toBe(0);
  });
});

describe('the Planted defects section', () => {
  it('renders the week and the counts, starts a batch, and labels a plant\'s detail with before and after', async () => {
    routes['GET /api/workspaces/ws_a/plants'] = () => VIEW;
    routes['POST /api/workspaces/ws_a/plants'] = () => ({ batchId: 'pbat_2', plants: [] });
    routes['GET /api/workspaces/ws_a/plants/plnt_1'] = () => ({
      ...plant('plnt_1'), before: '$10', after: '$15', seed: 's',
      reviews: [{ id: 'prev_1', plantId: 'plnt_1', model, verdict: 'missed', score: 9, passThreshold: 8, issues: [], createdAt: 'x' }],
    });
    render(<PlantedDefects wsId="ws_a" />);
    expect(await screen.findByText('This week: 2 of 4 runs, $0.1200 of $1.00')).toBeTruthy();
    expect(screen.getByText('2 plants · 1 caught · 0 noticed · 0 failed elsewhere · 1 missed')).toBeTruthy();
    expect(screen.getAllByText('changed figure').length).toBeGreaterThan(0);

    fireEvent.change(screen.getByLabelText(/Plants/), { target: { value: '3' } });
    fireEvent.click(screen.getByText('Run now'));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')).toMatchObject({ path: '/api/workspaces/ws_a/plants', body: { n: 3 } }));

    fireEvent.click(screen.getAllByText('Details')[0]!);
    const detail = await screen.findByTestId('plant-detail');
    await waitFor(() => expect(detail.textContent).toContain(PLANT_LABEL));
    expect(detail.textContent).toContain('$10');
    expect(detail.textContent).toContain('$15');
    expect(detail.textContent).toContain('MISSED');
  });

  it('council round 15, ui/F21: an open plant\'s detail is read again until it ends, so its verdict shows', async () => {
    let status: 'running' | 'done' = 'running';
    routes['GET /api/workspaces/ws_a/plants'] = () => VIEW;
    routes['GET /api/workspaces/ws_a/plants/plnt_1'] = () => ({
      ...plant('plnt_1', { status, verdict: status === 'done' ? 'caught' : undefined }), before: '$10', after: '$15', seed: 's',
      reviews: status === 'done' ? [{ id: 'prev_1', plantId: 'plnt_1', model, verdict: 'caught', score: 3, passThreshold: 8, issues: [], createdAt: 'x' }] : [],
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<PlantedDefects wsId="ws_a" />);
      await screen.findByText('This week: 2 of 4 runs, $0.1200 of $1.00');
      fireEvent.click(screen.getAllByText('Details')[0]!);
      const detail = await screen.findByTestId('plant-detail');
      await waitFor(() => expect(detail.textContent).toContain('Result: running…'));
      const reads = () => calls.filter((c) => c.path === '/api/workspaces/ws_a/plants/plnt_1').length;
      const before = reads();
      status = 'done';
      await act(async () => void vi.advanceTimersByTime(PLANT_POLL_MS));
      await waitFor(() => expect(screen.getByTestId('plant-detail').textContent).toContain('Result: caught'));
      expect(reads()).toBe(before + 1);
      // Ended: it is not read again.
      await act(async () => void vi.advanceTimersByTime(PLANT_POLL_MS * 3));
      expect(reads()).toBe(before + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('the plant list names the task and the variant of each plant (council round 6, ui/F12)', async () => {
    routes['GET /api/workspaces/ws_a/plants'] = () => ({
      ...VIEW,
      plants: [plant('plnt_1', { variant: 'up', taskId: 'tsk_7', taskType: 'synthesize_recommendations', round: 2 }), plant('plnt_2', { taskId: 'tsk_8' })],
    });
    render(<PlantedDefects wsId="ws_a" />);
    await screen.findByText('This week: 2 of 4 runs, $0.1200 of $1.00');
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers).toEqual(expect.arrayContaining(['Task', 'Variant']));
    const rows = screen.getAllByRole('row').slice(1);
    const cell = (row: HTMLElement, name: string) => row.querySelectorAll('td')[headers.indexOf(name)]!.textContent;
    expect(cell(rows[0]!, 'Task')).toBe('synthesize_recommendations tsk_7 (round 2)');
    expect(cell(rows[0]!, 'Variant')).toBe('up');
    expect(cell(rows[1]!, 'Task')).toBe('news_scan tsk_8 (round 1)');
    expect(cell(rows[1]!, 'Variant')).toBe('-');
  });

  it('ui/F23: while the catch rates load, the table says so (never "No planted defects")', async () => {
    let release!: (r: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((r) => (release = r))));
    render(<ReviewerCatchRate wsId="ws_a" since="" until="" />);
    const table = await screen.findByTestId('reviewer-catch-rate');
    expect(table.textContent).toContain('Loading the catch rates');
    expect(table.textContent).not.toContain('No planted defects');
    expect(table.textContent).not.toContain('Reviewer-audit miss rate');
    release(new Response(JSON.stringify({ rows: [], mutators: [], auditMissRate: { rate: null, n: 0 } }), { status: 200, headers: { 'content-type': 'application/json' } }));
    await waitFor(() => expect(table.textContent).toContain('No planted defects in this window.'));
    expect(table.textContent).not.toContain('Loading');
  });

  it('the Metrics page table and the Usage page label', async () => {
    routes['GET /api/workspaces/ws_a/plants'] = () => VIEW;
    // The table is the server's (council round 15): the page renders what it serves for the window.
    // The audit miss rate of the window comes with it (round 16 ui follow-up: one source, one request).
    routes['GET /api/workspaces/ws_a/plants/catch-rates'] = () => ({ ...catchRateTableOf(VIEW.plants), auditMissRate: { rate: 1, n: 1 } });
    render(<ReviewerCatchRate wsId="ws_a" since="" until="" />);
    const table = await screen.findByTestId('reviewer-catch-rate');
    await waitFor(() => expect(table.textContent).toContain('codex/gpt-6.1-sol'));
    expect(table.textContent).toContain('50% (n=2, too few plants)');
    expect(table.textContent).toContain('Reviewer-audit miss rate in the same window: 100% (n=1)');
    expect(calls.some((c) => c.path === '/api/workspaces/ws_a/plants/catch-rates?since=&until=')).toBe(true);
    expect(calls.some((c) => c.path.endsWith('/audits'))).toBe(false);
    cleanup();

    const totals = { runs: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 2, costUsd: 0.05, cliReportedCostUsd: 0, unpriced: 0 };
    routes['GET /api/costs'] = () => ({
      pricing: { version: 'v', effectiveDate: '2026-11-01', currency: 'USD' }, total: totals, byWorkspace: [], byTask: [], byRole: [], byModel: [], byPromptVersion: [], budgets: [],
    });
    routes['GET /api/workspaces/ws_a/agent-runs'] = () => [{
      id: 'arun_plnt_1', workspaceId: 'ws_a', role: 'reviewer', model, promptVersion: 'pv1', status: 'done', startedAt: '2026-11-24T10:00:00.000Z',
      usage: { runs: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 2, costUsd: 0.05, cliReportedCostUsd: 0, unpriced: 0 },
    }];
    render(<Usage wsId="ws_a" />);
    expect(await screen.findByText('Planted-defect audits: 1 run, $0.0500')).toBeTruthy();
    expect(screen.getByText('Planted-defect audit')).toBeTruthy();
  });
});
