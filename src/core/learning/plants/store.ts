/**
 * Planted-defect audits (migration 31): repositories and queries. Kept out of `store/repos.ts`, as the
 * reviewer audit keeps its own (`reviewerAudit.ts`).
 *
 * A plant run is an `audit` run whose `audit_id` is the plant id (`plnt_…`, ruling R3), so every filter that
 * leaves audit runs and their Decisions out leaves plant runs out too. `PLANT_RUN_SQL` and `isPlantRun` mark
 * the places that must DROP plant runs instead (export, live events, lists; design §3.8).
 */
import type { BusEvent } from '../../events.js';
import type { ResearchDeps } from '../../research/deps.js';
import type { Store } from '../../store/db.js';
import { Repo, type TableSpec } from '../../store/repos.js';
import type { Task, TaskType } from '../../types.js';
import type { Mutator, OutputOverlay, Plant, PlantItemType, PlantReview, PlantVerdict } from './types.js';

/** Prefix of plant ids (`newId('plnt')`), and so of the `audit_id` of plant runs. */
export const PLANT_ID_PREFIX = 'plnt';

/** SQL predicate: the row (alias, a table with an `audit_id` column) belongs to a plant run. */
export const PLANT_RUN_SQL = (alias = 'agent_runs'): string => `(${alias}.audit_id LIKE 'plnt\\_%' ESCAPE '\\')`;

/** Whether an audit id names a plant. */
export const isPlantId = (id: string | undefined | null): boolean => typeof id === 'string' && id.startsWith(`${PLANT_ID_PREFIX}_`);

/** Prefix of plant batch ids (`newId('pbat')`). */
export const PLANT_BATCH_ID_PREFIX = 'pbat';

// ---------------------------------------------------------------------------
// repositories

/** A plant as stored: `before` / `after` live in `before_text` / `after_text`. */
type PlantRow = Omit<Plant, 'before' | 'after'> & { beforeText: string; afterText: string };

const plantSpec = {
  table: 'planted_defects',
  key: 'id',
  fields: {
    id: 'text', batchId: 'text', rootWorkspaceId: 'text', workspaceId: 'text', taskId: 'text', taskType: 'text', round: 'int',
    itemType: 'text', itemId: 'text', field: 'text', mutator: 'text', variant: 'text', beforeText: 'text', afterText: 'text', fieldSha256: 'text', seed: 'text',
    reviewedBy: 'text', status: 'text', verdict: 'text', reason: 'text', trigger: 'text', actor: 'text', retroId: 'text', createdAt: 'text',
    endedAt: 'text',
  },
} satisfies TableSpec<PlantRow>;

const reviewSpec = {
  table: 'plant_reviews',
  key: 'id',
  fields: {
    id: 'text', plantId: 'text', member: 'text', lens: 'text', model: 'json', promptVersion: 'text', runId: 'text', decisionId: 'text',
    score: 'real', passThreshold: 'real', verdict: 'text', locatingIssue: 'json', issues: 'json', outcomeId: 'text', createdAt: 'text',
    endedAt: 'text',
  },
} satisfies TableSpec<PlantReview>;

type Repos = { plants: Repo<PlantRow, 'id'>; reviews: Repo<PlantReview, 'id'> };
const cache = new WeakMap<object, Repos>();

function repos(store: Pick<Store, 'db'>): Repos {
  let r = cache.get(store.db);
  if (!r) {
    r = { plants: new Repo<PlantRow, 'id'>(store.db, plantSpec), reviews: new Repo<PlantReview, 'id'>(store.db, reviewSpec) };
    cache.set(store.db, r);
  }
  return r;
}

const fromRow = ({ beforeText, afterText, ...rest }: PlantRow): Plant => ({ ...rest, before: beforeText, after: afterText });
function toRow(p: Partial<Plant>): Partial<PlantRow> {
  const { before, after, ...rest } = p;
  return { ...rest, ...(before !== undefined ? { beforeText: before } : {}), ...(after !== undefined ? { afterText: after } : {}) };
}

export function insertPlant(store: Pick<Store, 'db'>, p: Plant): Plant {
  return fromRow(repos(store).plants.insert(toRow(p) as PlantRow));
}
export function updatePlant(store: Pick<Store, 'db'>, id: string, patch: Partial<Plant>): Plant {
  return fromRow(repos(store).plants.update(id, toRow(patch)));
}
export function getPlant(store: Pick<Store, 'db'>, id: string): Plant | undefined {
  const r = repos(store).plants.get(id);
  return r ? fromRow(r) : undefined;
}
export function insertPlantReview(store: Pick<Store, 'db'>, r: PlantReview): PlantReview {
  return repos(store).reviews.insert(r);
}
export function updatePlantReview(store: Pick<Store, 'db'>, id: string, patch: Partial<PlantReview>): PlantReview {
  return repos(store).reviews.update(id, patch);
}
export function plantReviews(store: Pick<Store, 'db'>, plantId: string): PlantReview[] {
  return repos(store).reviews.list({ plantId });
}

/** Plants of one business tree, oldest first (`batchId` narrows to one batch). */
function treePlants(store: Pick<Store, 'db'>, filter: { rootWorkspaceId: string; batchId?: string; since?: string }): Plant[] {
  return repos(store)
    .plants.list({ rootWorkspaceId: filter.rootWorkspaceId, ...(filter.batchId ? { batchId: filter.batchId } : {}) })
    .map(fromRow)
    .filter((p) => (filter.since ? p.createdAt >= filter.since : true))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/** A plant that never reached a verdict of its review: skipped, or failed (an error, a restart). It may be tried again. */
export const retryablePlant = (p: Pick<Plant, 'status'>): boolean => p.status === 'skipped' || p.status === 'failed';

/** Whether (item, field, mutator) was planted before; a skipped or failed plant may be tried again (§3.1). */
export function plantedBefore(store: Pick<Store, 'db'>, itemId: string, field: string, mutator: Mutator): boolean {
  return repos(store).plants.list({ itemId, field, mutator }).some((p) => !retryablePlant(p as Pick<Plant, 'status'>));
}

/** Why a plant the last process left `queued` or `running` ended. */
export const INTERRUPTED_PLANT = 'interrupted: the app stopped before its review ended';

/**
 * Boot: plants the last process left `queued` or `running` end `failed`, verdict `invalid`, as do their reviews that
 * had not ended; they may be planted again (`plantedBefore`). Returns their ids.
 */
export function recoverPlants(store: Pick<Store, 'db'>): string[] {
  const r = repos(store);
  const stranded = [...r.plants.list({ status: 'queued' }), ...r.plants.list({ status: 'running' })];
  const now = new Date().toISOString();
  for (const p of stranded) {
    for (const review of r.reviews.list({ plantId: p.id })) if (!review.endedAt) r.reviews.update(review.id, { verdict: 'invalid', endedAt: now });
    r.plants.update(p.id, toRow({ status: 'failed', verdict: 'invalid', reason: INTERRUPTED_PLANT, endedAt: now }));
  }
  return stranded.map((p) => p.id);
}

// ---------------------------------------------------------------------------
// plant runs

/** Whether `agentRunId` is a plant run (its `audit_id` is a plant id). */
export function isPlantRun(store: Pick<Store, 'db'>, agentRunId: string): boolean {
  const r = store.db.prepare('SELECT audit_id AS a FROM agent_runs WHERE id = ?').get(agentRunId) as { a: string | null } | undefined;
  return isPlantId(r?.a);
}

/** The agent run a bus event names, if any (its run, a Decision's run, a request's run). */
function runOfEvent(e: BusEvent): string | undefined {
  if (e.type === 'decision') return e.decision.agentRunId;
  if (e.type === 'user_request' || e.type === 'user_request_resolved') return e.request.agentRunId;
  return 'agentRunId' in e && typeof e.agentRunId === 'string' ? e.agentRunId : undefined;
}

/**
 * Whether a bus event names a plant run (its status, events, tool calls, reads, Decisions): such an event is
 * never sent on `/api/events` nor exported over OTLP (§3.8 rule 4). A run is tagged before it starts, so its
 * first event already says what it is; the answer per run is cached for the subscriber's lifetime.
 */
export function namesPlantRun(store: Pick<Store, 'db'>): (e: BusEvent) => boolean {
  const known = new Map<string, boolean>();
  return (e) => {
    const runId = runOfEvent(e);
    if (!runId) return false;
    let v = known.get(runId);
    if (v === undefined) {
      v = isPlantRun(store, runId);
      known.set(runId, v);
    }
    return v;
  };
}

/** Ids of every plant run (of the workspaces given, or all): what the export and the lists drop (§3.8). */
export function plantRunIds(store: Pick<Store, 'db'>, workspaceIds?: readonly string[]): Set<string> {
  const filter = workspaceIds ? ` AND workspace_id IN (${workspaceIds.map(() => '?').join(', ') || "''"})` : '';
  const rows = store.db.prepare(`SELECT id FROM agent_runs WHERE ${PLANT_RUN_SQL()}${filter}`).all(...(workspaceIds ?? [])) as Array<{ id: string }>;
  return new Set(rows.map((r) => r.id));
}

/** The plant a plant run replays (undefined for any other run). */
export function plantOfRun(store: Pick<Store, 'db'>, agentRunId: string): Plant | undefined {
  const r = store.db.prepare('SELECT audit_id AS a FROM agent_runs WHERE id = ?').get(agentRunId) as { a: string | null } | undefined;
  return r && isPlantId(r.a) ? getPlant(store, r.a!) : undefined;
}

/** The overlay of a plant (what its runs read instead of the stored field). */
export const overlayOf = (p: Pick<Plant, 'itemType' | 'itemId' | 'field' | 'before' | 'after'>): OutputOverlay => ({
  itemType: p.itemType, itemId: p.itemId, field: p.field, before: p.before, after: p.after,
});

/** Thrown for a plant id that is not a plant (of the tree). */
export class PlantNotFoundError extends Error {
  constructor(id: string) {
    super(`plant '${id}' not found`);
    this.name = 'PlantNotFoundError';
  }
}

/** The reviewer input of a plant's replay: the planted task and the overlay (for the developer replay script). */
export function plantReviewInput(deps: Pick<ResearchDeps, 'store' | 'config'>, plantId: string): { task: Task; overlay: OutputOverlay } {
  const p = getPlant(deps.store, plantId);
  const task = p ? deps.store.tasks.get(p.taskId) : undefined;
  if (!p || !task) throw new PlantNotFoundError(plantId);
  return { task: { ...task, round: p.round }, overlay: overlayOf(p) };
}

// ---------------------------------------------------------------------------
// queries

/** Plants of one tree, newest first, each with its reviews (oldest first). */
export function listPlants(store: Store, filter: { rootWorkspaceId: string; batchId?: string }): Array<Plant & { reviews: PlantReview[] }> {
  return treePlants(store, filter)
    .reverse()
    .map((p) => ({ ...p, reviews: plantReviews(store, p.id) }));
}

export type PlantMiss = { plantId: string; taskId: string; taskType: TaskType; mutator: Mutator; itemType: PlantItemType; promptVersion?: string; createdAt: string };

/**
 * Lesson signals (§3.6): plants of one tree whose defect passed review, oldest first. The task-level verdict
 * counts (the single reviewer's, or the council's); `noticed` counts as a miss (the defect passed).
 * `promptVersion`: the reviewer prompt version of the replay.
 */
export function plantMisses(store: Store, filter: { rootWorkspaceId: string; since?: string }): PlantMiss[] {
  return treePlants(store, filter)
    .filter((p) => p.status === 'done' && (p.verdict === 'missed' || p.verdict === 'noticed'))
    .map((p) => {
      const version = plantReviews(store, p.id).find((r) => r.promptVersion)?.promptVersion;
      return {
        plantId: p.id, taskId: p.taskId, taskType: p.taskType, mutator: p.mutator, itemType: p.itemType, createdAt: p.createdAt,
        ...(version ? { promptVersion: version } : {}),
      };
    });
}

export type CatchRateGroup = 'model' | 'prompt_version' | 'lens' | 'mutator' | 'item_type';
export type CatchRate = { key: string; n: number; caught: number; noticed: number; failedElsewhere: number; missed: number; invalid: number; rate: number | null; tooFew: boolean };

/** A group with fewer plants than this is labelled "too few plants" (§3.7). */
export const MIN_PLANTS_FOR_RATE = 10;

/** Counts of verdicts, the catch rate (`caught / (caught + noticed + failed elsewhere + missed)`, ruling R4) and `n`. */
export function rateOf(key: string, verdicts: Array<PlantVerdict | undefined>): CatchRate {
  const c = (v: PlantVerdict) => verdicts.filter((x) => x === v).length;
  const caught = c('caught');
  const noticed = c('noticed');
  const failedElsewhere = c('failed_elsewhere');
  const missed = c('missed');
  const n = caught + noticed + failedElsewhere + missed;
  return { key, n, caught, noticed, failedElsewhere, missed, invalid: c('invalid'), rate: n ? Math.round((caught / n) * 1000) / 1000 : null, tooFew: n < MIN_PLANTS_FOR_RATE };
}

/**
 * Catch rates of one tree (§3.4, §3.7). `model`, `prompt_version` and `lens` group the reviews: each review
 * of a single reviewer (lens `single`) or of a council member (its lens), and for `lens` also each council
 * plant's merged verdict (lens `council`). `mutator` and `item_type` group the plants by their task-level
 * verdict. `invalid` is counted, never in the rate; skipped plants are not reviews.
 */
export function catchRates(store: Store, filter: { rootWorkspaceId: string; since?: string }, groupBy: CatchRateGroup): CatchRate[] {
  const plants = treePlants(store, filter).filter((p) => p.status === 'done');
  const groups = new Map<string, Array<PlantVerdict | undefined>>();
  const add = (key: string, v: PlantVerdict | undefined) => groups.set(key, [...(groups.get(key) ?? []), v]);
  for (const p of plants) {
    if (groupBy === 'mutator' || groupBy === 'item_type') {
      add(groupBy === 'mutator' ? p.mutator : p.itemType, p.verdict);
      continue;
    }
    for (const r of plantReviews(store, p.id)) {
      if (groupBy === 'model') add(`${r.model.provider}/${r.model.model}`, r.verdict);
      else if (groupBy === 'prompt_version') add(r.promptVersion ?? 'unknown', r.verdict);
      else add(r.lens ?? 'single', r.verdict);
    }
    if (groupBy === 'lens' && p.reviewedBy === 'council') add('council', p.verdict);
  }
  return [...groups.entries()].map(([key, vs]) => rateOf(key, vs)).sort((a, b) => b.n - a.n || a.key.localeCompare(b.key));
}

/** One row of the Metrics page's catch-rate table: a reviewer model, prompt version and lens; all its reviews and per mutator. */
export type CatchRateRow = { model: string; promptVersion: string; lens: string; all: CatchRate; byMutator: Partial<Record<Mutator, CatchRate>> };

/** A plant as `catchRateTableOf` reads it: its state, mutator and reviews. */
export type RatedPlant = Pick<Plant, 'status' | 'createdAt' | 'mutator' | 'reviewedBy' | 'verdict'> & {
  reviews: Array<Pick<PlantReview, 'model' | 'promptVersion' | 'lens' | 'verdict'>>;
};

/** Whether an ISO time is inside a `YYYY-MM-DD` window (an empty or absent bound is open). */
export function inDateWindow(at: string, since?: string, until?: string): boolean {
  const day = at.slice(0, 10);
  return (!since || day >= since) && (!until || day <= until);
}

/**
 * The catch-rate table of the Metrics page (design §3.7; council round 15, ui follow-up: served by the server, the one
 * source of the rates): one row per (reviewer model, prompt version, lens) over the plants of the window, the catch rate
 * of every review and per mutator (`rateOf`), with `n`. A council plant's merged verdict is a row of its own with lens
 * `council`. Invalid reviews are counted, never in a rate; skipped plants are not reviews.
 */
export function catchRateTableOf(plants: readonly RatedPlant[], window: { since?: string; until?: string } = {}): { rows: CatchRateRow[]; mutators: Mutator[] } {
  type Group = { model: string; promptVersion: string; lens: string; reviews: Array<{ mutator: Mutator; verdict: PlantVerdict | undefined }> };
  const groups = new Map<string, Group>();
  const add = (model: string, promptVersion: string, lens: string, mutator: Mutator, verdict: PlantVerdict | undefined) => {
    const key = `${model}\u0000${promptVersion}\u0000${lens}`;
    const g = groups.get(key) ?? { model, promptVersion, lens, reviews: [] };
    g.reviews.push({ mutator, verdict });
    groups.set(key, g);
  };
  const mutators = new Set<Mutator>();
  for (const p of plants) {
    if (p.status !== 'done' || !inDateWindow(p.createdAt, window.since, window.until)) continue;
    mutators.add(p.mutator);
    for (const r of p.reviews) add(`${r.model.provider}/${r.model.model}`, r.promptVersion ?? '—', r.lens ?? 'single', p.mutator, r.verdict);
    if (p.reviewedBy === 'council') add('council', p.reviews[0]?.promptVersion ?? '—', 'council', p.mutator, p.verdict);
  }
  const ms = [...mutators].sort();
  const rows = [...groups.values()].map((g) => ({
    model: g.model, promptVersion: g.promptVersion, lens: g.lens, all: rateOf('all', g.reviews.map((r) => r.verdict)),
    byMutator: Object.fromEntries(ms.map((m) => [m, rateOf(m, g.reviews.filter((r) => r.mutator === m).map((r) => r.verdict))])),
  }));
  rows.sort((a, b) => b.all.n - a.all.n || a.model.localeCompare(b.model));
  return { rows, mutators: ms };
}

/** `catchRateTableOf` over the plants of one tree. */
export function catchRateTable(store: Pick<Store, 'db'>, filter: { rootWorkspaceId: string; since?: string; until?: string }): { rows: CatchRateRow[]; mutators: Mutator[] } {
  const plants = treePlants(store, { rootWorkspaceId: filter.rootWorkspaceId }).map((p) => ({ ...p, reviews: plantReviews(store, p.id) }));
  return catchRateTableOf(plants, filter);
}

/** Counts of the plants by state (`plantState`: a verdict, `running` for the ones not ended, `failed` for one that ended without a verdict). */
export function plantCounts(plants: Plant[]): Record<ReturnType<typeof plantState>, number> {
  const out: Record<ReturnType<typeof plantState>, number> = { caught: 0, noticed: 0, failed_elsewhere: 0, missed: 0, invalid: 0, skipped: 0, running: 0, failed: 0 };
  for (const p of plants) out[plantState(p)]++;
  return out;
}

/**
 * Where a plant stands, the one rule of every count (council round 6, test-value/F31): `running` while it is queued or
 * its run is under way (a queued plant has not failed), else its verdict, else `failed` (it ended with none).
 */
export function plantState(p: Pick<Plant, 'status' | 'verdict'>): PlantVerdict | 'running' | 'failed' {
  if (p.status === 'running' || p.status === 'queued') return 'running';
  return p.verdict ?? 'failed';
}

/** Plants of the tree created at or after `since`, oldest first (for the week's caps and the digest). */
export function plantsSince(store: Pick<Store, 'db'>, rootWorkspaceId: string, since: string): Plant[] {
  return treePlants(store, { rootWorkspaceId, since });
}
