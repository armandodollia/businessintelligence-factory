/**
 * Learning loop WP-B routes: costs, agent runs and their events, the prompt store, per-prompt-version
 * metrics and calibration history. Mounted by `createApp` (before the `/api/*` 404 fallback).
 */
import type { Hono } from 'hono';
import { ROLES, type BifConfig } from '../core/config/schema.js';
import type { EventBus } from '../core/events.js';
import { budgetStatus } from '../core/harness/budget.js';
import { readRunEvents } from '../core/harness/runEvents.js';
import { runServing } from '../core/harness/servedRuns.js';
import { isPlantRun } from '../core/learning/plants/store.js';
import { promptVersionMetrics } from '../core/metrics/promptMetrics.js';
import { costReport, usageTotals } from '../core/metrics/usage.js';
import { getPromptText } from '../core/prompts/store.js';
import { calibrationScope } from '../core/scoring/calibration.js';
import { FeedbackActionError, revertCalibrationAsUser } from '../core/feedback/actions.js';
import { actorOf } from '../core/feedback/events.js';
import { calibrationHistory } from '../core/scoring/calibrationHistory.js';
import type { Store } from '../core/store/db.js';
import { usageRepos } from '../core/store/usageRepos.js';
import type { Role } from '../core/types.js';
import { withholding } from '../core/stakeholders/withheld.js';

export type UsageRouteDeps = { store: Store; config: BifConfig; events: EventBus };

const intParam = (v: string | undefined, fallback: number) => {
  const n = v === undefined ? NaN : Number(v);
  return Number.isFinite(n) ? n : fallback;
};

export function mountUsageRoutes(app: Hono, deps: UsageRouteDeps): void {
  const { store, config, events } = deps;
  const notFound = (what: string) => ({ error: `${what} not found` });
  const roleParam = (v: string | undefined): Role | undefined | null =>
    v === undefined || v === '' ? undefined : (ROLES as readonly string[]).includes(v) ? (v as Role) : null;

  /** Costs per workspace, task, role, model and prompt version; `?workspaceId=` adds budget status. */
  app.get('/api/costs', (c) => {
    const workspaceId = c.req.query('workspaceId');
    if (workspaceId === undefined) return c.json(costReport(store));
    if (!store.workspaces.get(workspaceId)) return c.json(notFound(`workspace '${workspaceId}'`), 404);
    return c.json({ ...costReport(store, { workspaceId }), budgets: budgetStatus(store, config, workspaceId) });
  });

  /** Agent runs of a workspace, newest first (`?limit=`, default 200), each with its usage totals. */
  app.get('/api/workspaces/:id/agent-runs', (c) => {
    const id = c.req.param('id');
    if (!store.workspaces.get(id)) return c.json(notFound(`workspace '${id}'`), 404);
    const limit = Math.min(1000, Math.max(1, intParam(c.req.query('limit'), 200)));
    const runs = store.agentRuns
      .list({ workspaceId: id })
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, limit);
    // No token, and no failure text of withheld research or of a plant run (`runServing`).
    const served = runServing(store);
    return c.json(runs.map((r) => ({ ...served.run(r), usage: usageTotals(store, { runId: r.id }) })));
  });

  app.get('/api/runs/:id', (c) => {
    const run = store.agentRuns.get(c.req.param('id'));
    if (!run) return c.json(notFound(`agent run '${c.req.param('id')}'`), 404);
    const served = runServing(store);
    return c.json({
      run: served.run(run),
      attempts: usageRepos(store).agentRunAttempts.list({ runId: run.id }).map((a) => served.attempt(a)),
      usage: usageTotals(store, { runId: run.id }),
      usageRows: usageRepos(store).agentUsage.list({ runId: run.id }),
    });
  });

  /** Paged view of the run's `events.jsonl` (`?offset=&limit=`, limit ≤ 1000). */
  app.get('/api/runs/:id/events', (c) => {
    const run = store.agentRuns.get(c.req.param('id'));
    if (!run) return c.json(notFound(`agent run '${c.req.param('id')}'`), 404);
    // Stakeholder design §7: a withheld research run's events (tool inputs, model text) are not served.
    if (withholding(store).run(run.id)) {
      return c.json({ runId: run.id, total: 0, offset: 0, limit: 0, events: [], withheld: true });
    }
    // Planted-defect audits (review signals design §3.7, §3.8): a plant run's events quote the planted text,
    // which only the plant detail serves.
    if (isPlantRun(store, run.id)) return c.json({ runId: run.id, total: 0, offset: 0, limit: 0, events: [], plant: true });
    return c.json(
      readRunEvents(config.dataDir, run, { offset: intParam(c.req.query('offset'), 0), limit: intParam(c.req.query('limit'), 200) }),
    );
  });

  /** Full text of a prompt version. */
  app.get('/api/prompts/:hash', (c) => {
    const p = getPromptText(store, c.req.param('hash'));
    return p ? c.json(p) : c.json(notFound(`prompt version '${c.req.param('hash')}'`), 404);
  });

  /** Calibration agreement and review pass rates per (role, prompt version), oldest version first. */
  app.get('/api/workspaces/:id/metrics/prompt-versions', (c) => {
    const id = c.req.param('id');
    if (!store.workspaces.get(id)) return c.json(notFound(`workspace '${id}'`), 404);
    const role = roleParam(c.req.query('role'));
    if (role === null) return c.json({ error: `unknown role '${c.req.query('role')}'` }, 400);
    return c.json(promptVersionMetrics(store, id, role ? { role } : {}));
  });

  /** Calibration versions of the workspace's business tree (oldest first; last per role = current). */
  app.get('/api/workspaces/:id/calibration/versions', (c) => {
    const id = c.req.param('id');
    if (!store.workspaces.get(id)) return c.json(notFound(`workspace '${id}'`), 404);
    const role = roleParam(c.req.query('role'));
    if (role === null) return c.json({ error: `unknown role '${c.req.query('role')}'` }, 400);
    return c.json(calibrationHistory(store, calibrationScope(store, config, id), role));
  });

  /**
   * User action: restores a calibration version — a `revert_calibration` Decision and a
   * `prompt_patch_revert` feedback event by the configured actor (`revertCalibrationAsUser`).
   */
  app.post('/api/workspaces/:id/calibration/versions/:versionId/revert', (c) => {
    const id = c.req.param('id');
    if (!store.workspaces.get(id)) return c.json(notFound(`workspace '${id}'`), 404);
    try {
      const r = revertCalibrationAsUser({ store, events, config }, id, c.req.param('versionId'), { actor: actorOf(config) });
      return c.json({ path: r.path, version: r.version, decisionId: r.decisionId, promptVersion: r.promptVersion, previousPromptVersion: r.previousPromptVersion });
    } catch (e) {
      if (e instanceof FeedbackActionError) return c.json({ error: e.message }, e.status);
      throw e;
    }
  });
}
