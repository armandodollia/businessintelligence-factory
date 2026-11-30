/**
 * Planted-defect audit routes (design 2026-11-26-review-signals-design.md §3.7). Mounted by `createApp`
 * before the `/api/*` 404 fallback; `workspace` resolves an id or throws the app's 404 error. Every route is
 * per business tree: a plant of another tree answers exactly like an unknown one.
 *
 * - `GET /api/workspaces/:id/plants?groupBy=` → `{ rootWorkspaceId, summary, rates, plants }`: the tree's plants
 *   newest first with each review's verdict (no plant text), the counts by verdict, this week's runs and cost
 *   against the caps, and the catch rates grouped by `model` (default), `prompt_version`, `lens`, `mutator`
 *   or `item_type` (a group with fewer than 10 plants is `tooFew`).
 * - `GET /api/workspaces/:id/plants/catch-rates?since=&until=` → `{ rows, mutators, auditMissRate }`: the Metrics page's
 *   catch-rate table over the plants of the window (`YYYY-MM-DD`, each bound optional): by reviewer model, prompt version
 *   and lens, per mutator (`catchRateTable`; council round 15: the client renders it, never computes it), and the
 *   reviewer-audit miss rate of the same window (`windowAuditMissRate`, council round 16).
 * - `GET /api/workspaces/:id/plants/:plantId` → the plant with its before and after text and each review's
 *   score, issues and the issue that located it. The only place plant text is served, with the tree's
 *   redaction (`servedLine`).
 * - `POST /api/workspaces/:id/plants {n?, taskIds?, itemTypes?, mutators?}` → 202 with the batch (at most 10
 *   plants; the cost cap and the budget rule still apply). A `user_action` feedback event (`plants_start`)
 *   records who started it.
 */
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { MUTATORS, PLANT_ITEM_TYPES, type BifConfig } from '../core/config/schema.js';
import { actorOf } from '../core/feedback/events.js';
import { servedLine } from '../core/knowledge/texts.js';
import { PlantError, plantUsage, recordPlantsStart, startPlantBatch, weekStart } from '../core/learning/plants/run.js';
import { MAX_PLANTS_PER_REQUEST, plantSettings } from '../core/learning/plants/settings.js';
import { catchRateTable, catchRates, getPlant, listPlants, plantCounts, plantReviews, type CatchRateGroup } from '../core/learning/plants/store.js';
import { windowAuditMissRate } from '../core/learning/reviewerAudit.js';
import type { Plant, PlantReview } from '../core/learning/plants/types.js';
import type { ResearchDeps } from '../core/research/deps.js';
import type { Store } from '../core/store/db.js';
import type { Workspace } from '../core/types.js';
import { rootOf } from '../core/workspace/tree.js';

export type PlantRouteDeps = { store: Store; config: BifConfig; research: ResearchDeps };

const GROUPS: readonly CatchRateGroup[] = ['model', 'prompt_version', 'lens', 'mutator', 'item_type'];
/** Longest plant span and issue text served (characters, after redaction). */
const TEXT_MAX = 2000;

const startSchema = z.strictObject({
  n: z.number().int().min(1).max(MAX_PLANTS_PER_REQUEST).optional(),
  taskIds: z.array(z.string().min(1)).min(1).max(MAX_PLANTS_PER_REQUEST).optional(),
  itemTypes: z.array(z.enum(PLANT_ITEM_TYPES)).min(1).optional(),
  mutators: z.array(z.enum(MUTATORS)).min(1).optional(),
});

/**
 * The detail of a plant as served: every free-text field goes through the tree's redaction and is cut
 * (`servedLine`; council round 7): the spans before and after, the reason it ended, and each issue's
 * description, `where` and `evidence` (a reviewer writes those, so they are text however id-like).
 */
function servedPlantDetail(store: Store, plant: Plant, reviews: PlantReview[]) {
  const line = (text: string) => servedLine(store, plant.workspaceId, text, TEXT_MAX);
  const lines = (xs: string[] | undefined) => xs?.map(line);
  return {
    ...plant,
    before: line(plant.before),
    after: line(plant.after),
    ...(plant.reason !== undefined ? { reason: line(plant.reason) } : {}),
    reviews: reviews.map((r) => ({
      ...r,
      issues: r.issues.map((i) => ({
        ...i, description: line(i.description),
        ...(i.where ? { where: lines(i.where) } : {}), ...(i.evidence ? { evidence: lines(i.evidence) } : {}),
      })),
    })),
  };
}

/** A plant as listed: no before / after text. */
function listed(p: Plant & { reviews: PlantReview[] }) {
  const { before: _before, after: _after, seed: _seed, reviews, ...rest } = p;
  return {
    ...rest,
    reviews: reviews.map((r) => ({
      id: r.id, model: r.model, verdict: r.verdict, ...(r.member ? { member: r.member } : {}), ...(r.lens ? { lens: r.lens } : {}),
      ...(r.score !== undefined ? { score: r.score } : {}), ...(r.runId ? { runId: r.runId } : {}), ...(r.promptVersion ? { promptVersion: r.promptVersion } : {}),
    })),
  };
}

export function mountPlantRoutes(app: Hono, deps: PlantRouteDeps, workspace: (id: string) => Workspace): void {
  const { store, config, research } = deps;

  app.get('/api/workspaces/:id/plants', (c) => {
    const root = rootOf(store, workspace(c.req.param('id')).id);
    const groupBy = (c.req.query('groupBy') ?? 'model') as CatchRateGroup;
    if (!GROUPS.includes(groupBy)) return c.json({ error: `groupBy must be one of ${GROUPS.join(', ')}` }, 400);
    const plants = listPlants(store, { rootWorkspaceId: root });
    const settings = plantSettings(config);
    const since = weekStart(new Date()).toISOString();
    const week = plantUsage(store, root, since);
    return c.json({
      rootWorkspaceId: root,
      summary: {
        counts: plantCounts(plants), total: plants.length,
        week: { since, runs: week.runs, costUsd: week.costUsd, runsPerWeek: settings.runsPerWeek, maxCostUsdPerWeek: settings.maxCostUsdPerWeek },
        enabled: settings.enabled, maxPerRequest: MAX_PLANTS_PER_REQUEST,
      },
      rates: { groupBy, groups: catchRates(store, { rootWorkspaceId: root }, groupBy) },
      plants: plants.map(listed),
    });
  });

  app.get('/api/workspaces/:id/plants/catch-rates', (c) => {
    const root = rootOf(store, workspace(c.req.param('id')).id);
    const day = /^\d{4}-\d{2}-\d{2}$/;
    const since = c.req.query('since') ?? '';
    const until = c.req.query('until') ?? '';
    if ((since && !day.test(since)) || (until && !day.test(until))) return c.json({ error: 'since and until are dates (YYYY-MM-DD)' }, 400);
    const window = { rootWorkspaceId: root, since, until };
    return c.json({ ...catchRateTable(store, window), auditMissRate: windowAuditMissRate(store, window) });
  });

  app.get('/api/workspaces/:id/plants/:plantId', (c) => {
    const root = rootOf(store, workspace(c.req.param('id')).id);
    const plantId = c.req.param('plantId');
    const plant = getPlant(store, plantId);
    if (!plant || plant.rootWorkspaceId !== root) return c.json({ error: `plant '${plantId}' not found` }, 404);
    return c.json(servedPlantDetail(store, plant, plantReviews(store, plant.id)));
  });

  app.post('/api/workspaces/:id/plants', async (c: Context) => {
    const id = workspace(c.req.param('id') ?? '').id;
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: 'request body must be JSON' }, 400);
    }
    const parsed = startSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues.map((i) => `${i.path.length ? i.path.join('.') : '(body)'}: ${i.message}`).join('; ') }, 400);
    }
    const b = parsed.data;
    const actor = actorOf(config);
    try {
      const started = startPlantBatch(research, {
        workspaceId: id, trigger: 'api', actor,
        ...(b.n !== undefined ? { n: b.n } : b.taskIds ? { n: b.taskIds.length } : {}),
        ...(b.taskIds ? { taskIds: b.taskIds } : {}), ...(b.itemTypes ? { itemTypes: b.itemTypes } : {}), ...(b.mutators ? { mutators: b.mutators } : {}),
      });
      recordPlantsStart(store, id, actor, started.plants.length, { ...(b.n !== undefined ? { n: b.n } : {}), ...(b.taskIds ? { taskIds: b.taskIds } : {}), ...(b.itemTypes ? { itemTypes: b.itemTypes } : {}), ...(b.mutators ? { mutators: b.mutators } : {}) });
      started.done.catch((e: unknown) => console.error(`[bif] plant batch ${started.batchId} failed: ${(e as Error).message}`));
      return c.json({ batchId: started.batchId, plants: started.plants.map((p) => listed({ ...p, reviews: [] })) }, 202);
    } catch (e) {
      if (e instanceof PlantError) return c.json({ error: e.message }, e.code === 'not_found' ? 404 : 400);
      throw e;
    }
  });
}
