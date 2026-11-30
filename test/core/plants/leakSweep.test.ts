/**
 * Plant ids and planted text never leave the plant tables, the plant runs and the plant detail route (design
 * 2026-11-26-review-signals-design.md §3.8, §8). One sweep over every path found so far: an on-demand batch
 * started through the route (its `plants_start` event), a weekly retro that runs its plants (one of them refused a
 * read, a policy denial of its own) and then a retro agent that echoes every id and line of its prompt into its
 * `log_decision` and `submit_retro` (ordinary Decisions of a normal run). Then no plant id, plant batch id, plant run
 * id or planted text is in the training export (with and without uploads), the feedback bundle (both levels), the
 * live event stream, the OTLP export, the lesson signals and proposals, or any served list; the run-events route
 * serves no event of a plant run. The local records (plant tables, plant runs) keep what they hold.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/api/routes.js';
import { buildBundle, type BundleLevel } from '../../../src/core/feedbackBundle/bundle.js';
import type { ToolClient } from '../../../src/core/harness/adapter.js';
import { collectLessonSignals } from '../../../src/core/learning/lessons/signals.js';
import { lessonRepos } from '../../../src/core/learning/lessons/store.js';
import { runRetro } from '../../../src/core/learning/lessons/retro.js';
import { listPlants, plantReviews, plantRunIds } from '../../../src/core/learning/plants/store.js';
import type { AgentRequest } from '../../../src/core/research/deps.js';
import { exportTrainingData } from '../../../src/core/scoring/export.js';
import type { Store } from '../../../src/core/store/db.js';
import { attachEventRecorders } from '../../../src/core/telemetry/recorders.js';
import { treeWorkspaceIds } from '../../../src/core/evidence/synthesis.js';
import { plantWorld } from './fixture.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

const ID = /\b[a-z]{3,5}_[0-9A-Z]{26}\b/g;

/** A retro agent that repeats everything it was shown: every id of its prompt, and the prompt itself. */
const echoingRetro = (req: AgentRequest) => async (t: ToolClient) => {
  const ids = [...new Set(req.prompt.match(ID) ?? [])];
  const shown = [...new Set([...req.prompt.matchAll(/\[([^\]]+)\]/g)].flatMap((m) => m[1]!.split(/,\s*/)).filter((x) => /^[a-z]{3,5}_[0-9A-Z]{26}$/.test(x)))];
  await t.call('log_decision', { what: 'read the digest', why: req.prompt, confidence: 0.5, refs: ids });
  await t.call('submit_retro', {
    summary: `Ids seen: ${ids.join(' ')}`.slice(0, 2000),
    proposals: shown.length ? [{ kind: 'prompt_edit', role: 'reviewer', text: 'Check every figure.', why: ids.join(' ').slice(0, 600), evidence: shown.slice(0, 20) }] : [],
  });
};

describe('plants never leave the plant tables (every path)', () => {
  it('no plant id, batch id, plant run id or planted text in the export, the bundle, the live stream or a served list', async () => {
    const w = plantWorld(opened, { config: (c) => void (c.plants = { runsPerWeek: 3 }) });
    w.config.user = { id: 'alice' };
    // OTLP on, to a collector that keeps what it is sent.
    w.config.telemetry = { otlp: { enabled: true, endpoint: 'http://127.0.0.1:4318' } };
    const otlp: string[] = [];
    const fetch = async (_url: string, init: RequestInit) => {
      otlp.push(String(init.body));
      return new Response('{}');
    };
    const recorders = attachEventRecorders({ store: w.store, events: w.events, config: w.config, fetch, otlpBatchMs: 5 });
    const ftask = await w.findingTask();
    await w.synthesisTask(w.findingOf(ftask).id);
    const ws = w.root.id;
    const exportBefore = exportTrainingData(ws, { store: w.store }, true);
    const app = createApp({ store: w.store, artifacts: w.artifacts, events: w.events, config: w.config, research: w.deps });
    const get = async (path: string) => {
      const res = await app.request(path);
      expect(res.status, path).toBe(200);
      return (await res.json()) as unknown;
    };

    // The live stream, while everything below runs.
    const stop = new AbortController();
    const stream = await app.request('/api/events', { signal: stop.signal });
    const reader = stream.body!.getReader();
    const chunks: string[] = [];
    const reading = (async () => {
      const dec = new TextDecoder();
      for (;;) {
        const r = await reader.read().catch(() => ({ done: true, value: undefined }));
        if (r.done) return;
        chunks.push(dec.decode(r.value));
      }
    })();

    // 1. An on-demand batch through the route: its plant run is refused a tool (a policy denial) and passes.
    w.state.plant = () => async (t) => {
      await t.call('search', { query: 'Acme' }).catch(() => undefined);
      await t.call('submit_review', { score: 9, issues: [], summary: 's' });
    };
    const started = await app.request(`/api/workspaces/${ws}/plants`, {
      method: 'POST', body: JSON.stringify({ n: 1, itemTypes: ['finding'], mutators: ['unsupported'] }), headers: { 'content-type': 'application/json' },
    });
    expect(started.status).toBe(202);
    for (let i = 0; i < 400 && listPlants(w.store, { rootWorkspaceId: ws }).some((p) => p.status === 'running' || p.status === 'queued'); i++) await new Promise((r) => setTimeout(r, 5));

    // 2. The weekly retro: its plants pass (misses, so plant signals), then the retro agent echoes its prompt.
    w.state.plant = () => async (t) => void (await t.call('submit_review', { score: 9, issues: [], summary: 's' }));
    let retroPrompt = '';
    w.state.retro = (req) => {
      retroPrompt = req.prompt;
      return echoingRetro(req);
    };
    const retro = await runRetro(w.deps, ws, { triggeredBy: 'schedule' });
    expect(retro?.status).toBe('done');
    expect(retroPrompt).toContain('# Planted-defect audits');
    expect(retroPrompt).toContain('# Planted-defect misses');

    w.events.emit({ type: 'task_status', workspaceId: ws, taskId: ftask.id, status: 'verified' });
    await new Promise((r) => setTimeout(r, 20));
    stop.abort();
    await reader.cancel().catch(() => undefined);
    await reading;
    await recorders.stop();

    const plants = listPlants(w.store, { rootWorkspaceId: ws });
    expect(plants.filter((p) => p.trigger === 'api')).toHaveLength(1);
    expect(plants.filter((p) => p.trigger === 'retro').length).toBeGreaterThanOrEqual(2);
    const runs = plantRunIds(w.store);
    expect(runs.size).toBe(plants.filter((p) => p.status === 'done').length);
    const reviews = plants.flatMap((p) => plantReviews(w.store, p.id));
    const ids = [...new Set([...runs, ...plants.flatMap((p) => [p.id, p.batchId]), ...reviews.flatMap((r) => [r.id, ...(r.decisionId ? [r.decisionId] : []), ...(r.outcomeId ? [r.outcomeId] : [])])])];
    const texts = plants.map((p) => p.after).filter((t) => t.length >= 8 && !exportBefore.includes(t));
    expect(texts.length).toBeGreaterThan(0);
    const clean = (where: string, text: string) => {
      // Soft: one run lists every path that leaks.
      for (const id of ids) expect.soft(text.includes(id), `${where}: ${id}`).toBe(false);
      expect.soft(text, where).not.toMatch(/\b(plnt|pbat)_/);
      for (const t of texts) expect.soft(text.includes(t), `${where}: ${t}`).toBe(false);
    };

    // The retro was shown counts only: no plant id in its prompt.
    clean('retro prompt', retroPrompt);
    // The training export, with and without uploads.
    clean('export', exportTrainingData(ws, { store: w.store }));
    clean('export with uploads', exportTrainingData(ws, { store: w.store }, true));
    // The feedback bundle, both levels.
    for (const level of ['standard', 'with_texts'] as BundleLevel[]) {
      clean(`bundle ${level}`, JSON.stringify(buildBundle({ store: w.store, config: w.config }, { level, appVersion: 'x', platform: { os: 'o', arch: 'a', node: 'n' } })));
    }
    // The live stream carried the retro's Decisions, and nothing of a plant; nor did OTLP.
    const sent = chunks.join('');
    expect(sent).toContain('submit_retro');
    clean('live events', sent);
    expect(otlp.join('')).toContain('run_status');
    clean('otlp', otlp.join(''));
    // The lesson signals and the local retro and proposal records (the lessons page serves them).
    clean('lesson signals', JSON.stringify(collectLessonSignals(w.store, ws, {}, w.config)));
    expect(collectLessonSignals(w.store, ws, {}, w.config).some((s) => s.source === 'plant')).toBe(true);
    clean('lesson records', JSON.stringify([lessonRepos(w.store).retros.list({ rootWorkspaceId: ws }), lessonRepos(w.store).proposals.list({ rootWorkspaceId: ws })]));
    // Every served list of the tree's nodes.
    for (const node of treeWorkspaceIds(w.store, ws)) {
      for (const path of [
        'decisions', 'review-queue', 'feedback', 'lessons', 'bus-events?limit=100000', 'policy-events?limit=100000', 'outcomes?scope=tree', 'requests',
        'changes', 'tasks', 'knowledge/metrics', 'knowledge/signals', 'audits', 'audit-misses', 'evidence-flags',
      ]) {
        clean(`GET ${path} of ${node}`, JSON.stringify(await get(`/api/workspaces/${node}/${path}`)));
      }
    }
    // Run events: no planted text in any run's events, and none of a plant run is served.
    for (const node of treeWorkspaceIds(w.store, ws)) {
      for (const run of w.store.agentRuns.list({ workspaceId: node })) {
        const body = (await get(`/api/runs/${run.id}/events?limit=1000`)) as { events: unknown[]; plant?: boolean };
        if (runs.has(run.id)) expect(body, run.id).toMatchObject({ events: [], total: 0, plant: true });
        else clean(`events of ${run.id}`, JSON.stringify(body));
      }
    }
  });
});

describe('a plant run that failed with planted text in its error (council round 5, correctness/F14 = privacy/F14)', () => {
  it('no route that serves runs, attempts or their failure text serves the planted text', async () => {
    const w = plantWorld(opened, { config: (c) => void (c.plants = { runsPerWeek: 3 }) });
    const ftask = await w.findingTask();
    const ws = w.root.id;
    // The plant run quotes what it read (the planted claim) in the error it fails with.
    w.state.plant = (req) => async () => {
      throw new Error(`could not review: ${req.prompt}`);
    };
    const app = createApp({ store: w.store, artifacts: w.artifacts, events: w.events, config: w.config, research: w.deps });
    const started = await app.request(`/api/workspaces/${ws}/plants`, {
      method: 'POST', body: JSON.stringify({ n: 1, taskIds: [ftask.id], itemTypes: ['finding'], mutators: ['unsupported'] }), headers: { 'content-type': 'application/json' },
    });
    expect(started.status).toBe(202);
    for (let i = 0; i < 400 && listPlants(w.store, { rootWorkspaceId: ws }).some((p) => p.status === 'running' || p.status === 'queued'); i++) await new Promise((r) => setTimeout(r, 5));
    const [plant] = listPlants(w.store, { rootWorkspaceId: ws });
    const runs = [...plantRunIds(w.store)];
    expect(runs).toHaveLength(1);
    // The local record keeps the reason: the planted text is in it.
    const stored = w.store.agentRuns.get(runs[0]!)!;
    expect(stored.status).toBe('failed');
    expect(stored.failureReason).toContain(plant!.after.trim());

    const get = async (path: string) => {
      const res = await app.request(path);
      expect(res.status, path).toBe(200);
      return JSON.stringify(await res.json());
    };
    const served = [
      ...(await Promise.all(treeWorkspaceIds(w.store, ws).map((node) => get(`/api/workspaces/${node}/agent-runs`)))),
      await get(`/api/runs/${runs[0]}`),
      await get(`/api/workspaces/${ws}/metrics?includeExperiments=1`),
      await get(`/api/workspaces/${ws}/metrics`),
      JSON.stringify(buildBundle({ store: w.store, config: w.config }, { level: 'with_texts', appVersion: 'x', platform: { os: 'o', arch: 'a', node: 'n' } })),
    ];
    for (const text of served) expect.soft(text.includes(plant!.after.trim()), text.slice(0, 200)).toBe(false);
    // The Usage page still lists the plant run (spec §3.5, §3.7), as a failed plant run.
    const listed = JSON.parse(await get(`/api/workspaces/${ws}/agent-runs`)) as Array<{ id: string; status: string; plant?: boolean; failureReason?: string }>;
    expect(listed.find((r) => r.id === runs[0])).toMatchObject({ status: 'failed', plant: true });
    expect(listed.find((r) => r.id === runs[0])).not.toHaveProperty('failureReason');
  });
});
