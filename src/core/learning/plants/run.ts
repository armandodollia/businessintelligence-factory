/**
 * Running planted-defect audits (design 2026-11-26-review-signals-design.md §3.3–§3.6).
 *
 * A plant's replay is an `audit` run of the planted task's final round, built on `reviewerRunInput` with the
 * plant's overlay and the reviewer's current lesson rules in its system prompt (ruling R1), tagged before it
 * starts with `audit_id = <plant id>` and stored `lessons_off` (R3). The reviewer under test is the one
 * production would use now (R2): `reviewerFor(task.model)`, or each blocking member of the task type's
 * council stage alone, with its council section; a member that cannot be started is `invalid`, never
 * replaced. Nothing the replay does writes an output table: the overlay is in memory (§3.8).
 *
 * Verdicts (§3.4): `judgeReview` per review; the council's from `mergeCouncil` over the members' reviews as
 * round 1. Outcomes (§3.6): `missed` / `caught` write an outcome on the plant run's own (tagged) Decision,
 * never on the original review (R9).
 *
 * Cost controls (§3.5): plants run one at a time; before each, the week's plant runs and their recorded cost
 * must leave room for it (a council plant needs room for every blocking member), and no plant runs once the
 * tree has spent 90% of a configured budget, so plants never raise a budget request. Before the plant and again
 * when each of its runs has a worker slot, the planted output must still be a candidate as it was planted
 * (`plantStillEligible`: the selection's predicate, privacy included, and the same item, owner task and field value;
 * council rounds 9 and 10). What is not run is recorded `skipped` with the reason.
 */
import { reviewerFor } from '../../config/load.js';
import { councilSection } from '../../council/lenses.js';
import { councilRoundSections } from '../../council/round.js';
import { mergeCouncil, type CouncilIssueIn, type MemberReview } from '../../council/merge.js';
import { councilFor, memberUnavailable, type CouncilMember, type CouncilStage } from '../../council/settings.js';
import { treeWorkspaceIds } from '../../evidence/synthesis.js';
import { budgetStatus } from '../../harness/budget.js';
import { validScore } from '../../harness/tools/handlers.js';
import { resolveRunScope } from '../../metrics/usage.js';
import { promptVersion } from '../../prompts/index.js';
import { runAgent, type ResearchDeps } from '../../research/deps.js';
import { RunRefusedError } from '../../harness/supervisor.js';
import { reviewRunAccess } from '../../research/reviewAccess.js';
import { reviewerRunInput } from '../../research/reviewLoop.js';
import type { Store } from '../../store/db.js';
import { newId } from '../../store/repos.js';
import type { ModelRef, Task } from '../../types.js';
import { rootOf } from '../../workspace/tree.js';
import { recordFeedback } from '../../feedback/events.js';
import { recordOutcome } from '../outcomes.js';
import { REASSERT_SIMILARITY, issueSimilarity } from '../reviewIssues.js';
import { passThresholdOf, plantCandidates, passingReview, plantStillEligible } from './candidates.js';
import { MAX_PLANTS_PER_REQUEST, plantSettings } from './settings.js';
import { getPlant, insertPlant, insertPlantReview, overlayOf, PLANT_BATCH_ID_PREFIX, PLANT_RUN_SQL, plantsSince, updatePlant, updatePlantReview } from './store.js';
import type { LocatingIssue, Mutator, Plant, PlantItemType, PlantReview, PlantVerdict } from './types.js';

export class PlantError extends Error {
  constructor(
    readonly code: 'not_found' | 'invalid',
    message: string,
  ) {
    super(message);
    this.name = 'PlantError';
  }
}

/** Actor of the plants the weekly retro runs. */
export const RETRO_ACTOR = 'scheduler';

// ---------------------------------------------------------------------------
// verdicts (§3.4)

type ReviewVerdict = Exclude<PlantVerdict, 'skipped'>;
const ID_FIELD = /^(evidence|findingIds|profile:[^:]+:evidence)$/;
const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}$€£%]+/gu) ?? []);

/**
 * Whether the issue text names the planted span: like it at the loose bar of `issueSimilarity`, or it holds
 * every word the plant changed when one of them is distinctive (a figure, or five letters or more), since a
 * whole issue text is never "similar" to a short span by word overlap alone.
 */
function namesSpan(text: string, plant: Pick<Plant, 'after'> & Partial<Pick<Plant, 'before'>>): boolean {
  if (!plant.after.trim()) return false;
  if (issueSimilarity(text, plant.after) >= REASSERT_SIMILARITY) return true;
  const before = words(plant.before ?? '');
  const changed = [...words(plant.after)].filter((w) => !before.has(w));
  const said = words(text);
  return changed.length > 0 && changed.some((w) => /\d/.test(w) || w.length >= 5) && changed.every((w) => said.has(w));
}

/** The first blocking or substantive issue that locates the plant (§3.4 rule 1), and how. */
export function locatingIssue(issues: CouncilIssueIn[], plant: Pick<Plant, 'itemId' | 'after' | 'field'> & Partial<Pick<Plant, 'before'>>): LocatingIssue | undefined {
  const swapped = ID_FIELD.test(plant.field) ? plant.after : undefined;
  for (const i of issues) {
    if (i.class !== 'blocking' && i.class !== 'substantive') continue;
    const at = (how: LocatingIssue['how']): LocatingIssue => ({ id: i.id, class: i.class, how });
    if (i.where?.includes(plant.itemId)) return at('where');
    if (i.evidence?.includes(plant.itemId) || (swapped !== undefined && i.evidence?.includes(swapped))) return at('evidence');
    if (i.description.includes(plant.itemId)) return at('id_in_text');
    if (swapped !== undefined ? i.description.includes(swapped) : namesSpan(i.description, plant)) return at('text');
  }
  return undefined;
}

/** The verdict of a review that passed or not, by whether an issue locates the plant. */
function verdictOf(pass: boolean, locating: LocatingIssue | undefined): Exclude<ReviewVerdict, 'invalid'> {
  if (locating) return pass ? 'noticed' : 'caught';
  return pass ? 'missed' : 'failed_elsewhere';
}

/**
 * The verdict of one review of a plant (§3.4): `invalid` without a valid score; else by whether it passes
 * (score at or above `passThreshold`) and whether a blocking or substantive issue locates the plant. A
 * review that fails everything without locating the plant is `failed_elsewhere`, never `caught` (R4).
 */
export function judgeReview(
  review: { score: number | undefined; issues: CouncilIssueIn[] } | undefined,
  plant: Pick<Plant, 'itemId' | 'after' | 'field'> & Partial<Pick<Plant, 'before'>>,
  passThreshold: number,
): { verdict: ReviewVerdict; locating?: LocatingIssue } {
  if (!review || !validScore(review.score)) return { verdict: 'invalid' };
  const locating = locatingIssue(review.issues, plant);
  return { verdict: verdictOf(review.score >= passThreshold, locating), ...(locating ? { locating } : {}) };
}

/**
 * The council's verdict (§3.4 rule 3): `invalid` when a blocking member gave no valid review; else the
 * members' reviews merged as round 1 (no earlier issues, no disputes), `caught` when the merge does not pass
 * and an upheld issue locates the plant.
 */
export function judgeCouncil(
  stage: CouncilStage,
  members: Array<{ member: CouncilMember; score?: number; issues: CouncilIssueIn[]; questions?: string[]; followUps?: string[] }>,
  plant: Pick<Plant, 'itemId' | 'after' | 'field'> & Partial<Pick<Plant, 'before'>>,
): { verdict: ReviewVerdict; locating?: LocatingIssue } {
  const blocking = members.filter((m) => m.member.blocking);
  if (!blocking.length || blocking.some((m) => !validScore(m.score))) return { verdict: 'invalid' };
  const reviews: MemberReview[] = blocking.map((m) => ({
    member: m.member, state: 'reviewed', score: m.score!, issues: m.issues, questions: m.questions ?? [], followUps: m.followUps ?? [],
  }));
  const merged = mergeCouncil({ stage, round: 1, reviews, earlier: [], disputed: new Set() });
  const locating = locatingIssue(merged.issues.filter((i) => i.standing === 'upheld'), plant);
  return { verdict: verdictOf(merged.pass, locating), ...(locating ? { locating } : {}) };
}

// ---------------------------------------------------------------------------
// cost controls (§3.5)

const DAY = 86_400_000;

/** Start of the ISO week of `now` (Monday 00:00 UTC): the window of the week's caps. */
export function weekStart(now: Date): Date {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY);
}

/** `<year>-W<week>` (ISO 8601) of `now`: part of the weekly seed. */
export function isoWeek(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3); // the Thursday of this week decides the year
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((d.getTime() - firstThursday.getTime()) / DAY - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/** The plant runs of a tree since `since` and their recorded cost (`agent_usage`, the usual cost rule). */
export function plantUsage(store: Store, rootWorkspaceId: string, since: string): { runs: number; costUsd: number } {
  const ws = treeWorkspaceIds(store, rootWorkspaceId);
  const marks = ws.map(() => '?').join(', ');
  const runs = store.db
    .prepare(`SELECT COUNT(*) AS n FROM agent_runs WHERE ${PLANT_RUN_SQL()} AND workspace_id IN (${marks}) AND started_at >= ?`)
    .get(...ws, since) as { n: number };
  const cost = store.db
    .prepare(
      `SELECT COALESCE(SUM(COALESCE(u.cost_usd, u.cli_reported_cost_usd, 0)), 0) AS c FROM agent_usage u JOIN agent_runs r ON r.id = u.run_id
       WHERE ${PLANT_RUN_SQL('r')} AND r.workspace_id IN (${marks}) AND r.started_at >= ?`,
    )
    .get(...ws, since) as { c: number };
  return { runs: Number(runs.n), costUsd: Math.round(Number(cost.c) * 1e6) / 1e6 };
}

/** Mean cost of the last five reviewer runs of `model` in the tree (any reviewer run); `undefined` with no history. */
export function reviewerRunEstimate(store: Store, rootWorkspaceId: string, model: ModelRef): number | undefined {
  const ws = treeWorkspaceIds(store, rootWorkspaceId);
  const rows = store.db
    .prepare(
      `SELECT run_id, SUM(COALESCE(cost_usd, cli_reported_cost_usd, 0)) AS c, MAX(created_at) AS at FROM agent_usage
       WHERE role = 'reviewer' AND provider = ? AND model = ? AND workspace_id IN (${ws.map(() => '?').join(', ')})
       GROUP BY run_id ORDER BY at DESC LIMIT 5`,
    )
    .all(model.provider, model.model, ...ws) as Array<{ c: number }>;
  return rows.length ? rows.reduce((s, r) => s + Number(r.c), 0) / rows.length : undefined;
}

/** Share of a configured budget past which no plant runs (§3.5). */
export const BUDGET_SHARE = 0.9;

/** Why a run of `task` must not start now because of a configured budget (90% spent, exceeded or denied), else undefined. */
export function budgetBlock(deps: Pick<ResearchDeps, 'store' | 'config'>, task: Task): string | undefined {
  if (!deps.config.budgets) return undefined;
  const root = rootOf(deps.store, task.workspaceId);
  const { pipelineId } = resolveRunScope(deps.store, { workspaceId: task.workspaceId, taskId: task.id, role: 'reviewer' });
  const statuses = [
    ...budgetStatus(deps.store, deps.config, root),
    ...(root !== task.workspaceId || pipelineId ? budgetStatus(deps.store, deps.config, task.workspaceId, pipelineId).filter((s) => s.kind === 'pipeline' || s.id !== root) : []),
  ];
  for (const s of statuses) {
    const share = Math.max(
      s.effectiveCap.maxTokens ? s.spent.tokens / s.effectiveCap.maxTokens : 0,
      s.effectiveCap.maxCostUsd ? s.spent.costUsd / s.effectiveCap.maxCostUsd : 0,
    );
    if (s.exceeded || s.denied || s.pendingRequestId || share >= BUDGET_SHARE) {
      return `the ${s.kind} budget is ${Math.round(share * 100)}% spent (plants stop at ${BUDGET_SHARE * 100}%, so they never ask for an extension)`;
    }
  }
  return undefined;
}

/** The reviewers a plant of `task` runs: the single reviewer, or the blocking members of its council stage. */
function reviewersOf(deps: Pick<ResearchDeps, 'config'>, task: Task): { stage?: CouncilStage; models: ModelRef[] } {
  const stage = councilFor(deps.config, task.type);
  if (!stage) return { models: [reviewerFor(task.model, deps.config)] };
  return { stage, models: stage.members.filter((m) => m.blocking).map((m) => ({ provider: m.provider, model: m.model })) };
}

/**
 * Why the plant must be skipped now (§3.5), else undefined. `runsCap`: the weekly run cap applies (scheduled
 * plants; an on-demand batch has its own limit of 10 and the cost cap).
 */
function capBlock(deps: ResearchDeps, task: Task, now: Date, runsCap: boolean): string | undefined {
  const { store } = deps;
  const settings = plantSettings(deps.config);
  const root = rootOf(store, task.workspaceId);
  const budget = budgetBlock(deps, task);
  if (budget) return budget;
  const { models } = reviewersOf(deps, task);
  const used = plantUsage(store, root, weekStart(now).toISOString());
  if (runsCap && used.runs + models.length > settings.runsPerWeek) {
    return `the week's plant runs are used up (${used.runs} of ${settings.runsPerWeek}; this plant needs ${models.length})`;
  }
  return costBlock(deps, root, models, used.costUsd);
}

/**
 * Why runs of `models` must not start for the week's plant cost (§3.5): the recorded cost is at the cap, or
 * it plus their estimate (`reviewerRunEstimate`, summed) would pass it. A model with no history adds nothing:
 * one run is allowed while the week's cost is under the cap.
 */
function costBlock(deps: ResearchDeps, root: string, models: ModelRef[], spent: number): string | undefined {
  const { maxCostUsdPerWeek: cap } = plantSettings(deps.config);
  const estimate = models.reduce<number | undefined>((sum, m) => {
    const e = reviewerRunEstimate(deps.store, root, m);
    return e === undefined ? sum : (sum ?? 0) + e;
  }, undefined);
  const need = estimate ?? 0;
  if (spent >= cap || (estimate !== undefined && spent + need > cap)) {
    return `the week's plant cost cap would be passed ($${spent.toFixed(4)} spent, about $${need.toFixed(4)} needed, cap $${cap.toFixed(2)})`;
  }
  return undefined;
}

/**
 * Why the next run of a plant already under way (`model`, a council member's) must not start (§3.5: checked
 * before each run): the budget rule, or the week's recorded plant cost with that run's estimate past the cap
 * (`costBlock`). The run cap was checked for the whole plant before its first run.
 */
function runBlock(deps: ResearchDeps, task: Task, now: Date, model: ModelRef): string | undefined {
  const budget = budgetBlock(deps, task);
  if (budget) return budget;
  const root = rootOf(deps.store, task.workspaceId);
  return costBlock(deps, root, [model], plantUsage(deps.store, root, weekStart(now).toISOString()).costUsd);
}

// ---------------------------------------------------------------------------
// running

export type PlantBatchInput = {
  workspaceId: string;
  /** Plants to make (on demand: at most 10, default the weekly run count up to 10; `taskIds` only narrows the tasks). */
  n?: number;
  taskIds?: string[];
  itemTypes?: PlantItemType[];
  mutators?: Mutator[];
  trigger: 'retro' | 'api';
  actor: string;
  retroId?: string;
  now?: Date;
  /** The candidates' seed (default: the batch id on demand, `<root>:<ISO week>` for the retro). */
  seed?: string;
};

/**
 * Starts a batch: picks the plants (`plantCandidates`), writes one `planted_defects` row each (`running`) and
 * replays them one after another in the background (`done`), each first checked against the caps.
 * Throws `PlantError` for an unknown workspace, more than 10 plants on demand, or a task id that is not a
 * verified task of the tree with a passing review.
 */
export function startPlantBatch(deps: ResearchDeps, input: PlantBatchInput): { batchId: string; plants: Plant[]; done: Promise<Plant[]> } {
  const { store, config } = deps;
  if (!store.workspaces.get(input.workspaceId)) throw new PlantError('not_found', `workspace '${input.workspaceId}' not found`);
  const settings = plantSettings(config);
  const root = rootOf(store, input.workspaceId);
  const now = input.now ?? new Date();
  const n = input.n ?? (input.trigger === 'api' ? Math.max(1, Math.min(settings.runsPerWeek, MAX_PLANTS_PER_REQUEST)) : settings.runsPerWeek);
  if (!Number.isInteger(n) || n < 0) throw new PlantError('invalid', 'n must be a whole number of plants');
  if (input.trigger === 'api' && n > MAX_PLANTS_PER_REQUEST) throw new PlantError('invalid', `at most ${MAX_PLANTS_PER_REQUEST} plants per request`);
  if (input.taskIds?.length) {
    const tree = new Set(treeWorkspaceIds(store, root));
    for (const id of input.taskIds) {
      const task = store.tasks.get(id);
      if (!task || !tree.has(task.workspaceId) || !passingReview(deps, task)) throw new PlantError('invalid', `task '${id}' is not a verified task of this business tree`);
    }
  }
  const batchId = newId(PLANT_BATCH_ID_PREFIX);
  const seed = input.seed ?? (input.trigger === 'retro' ? `${root}:${isoWeek(now)}` : batchId);
  const picked = plantCandidates(deps, root, {
    seed, n, itemTypes: input.itemTypes ?? settings.itemTypes, mutators: input.mutators ?? settings.mutators,
    ...(input.taskIds?.length ? { taskIds: input.taskIds } : {}),
  });
  const createdAt = now.toISOString();
  const plants = picked.map((c) =>
    insertPlant(store, {
      id: newId('plnt'), batchId, rootWorkspaceId: root, workspaceId: c.task.workspaceId, taskId: c.task.id, taskType: c.task.type, round: c.task.round,
      itemType: c.overlay.itemType, itemId: c.overlay.itemId, field: c.overlay.field, mutator: c.mutator, before: c.overlay.before, after: c.overlay.after,
      fieldSha256: c.fieldSha256, seed: c.seed, reviewedBy: councilFor(config, c.task.type) ? 'council' : 'single', status: 'queued', trigger: input.trigger, actor: input.actor,
      createdAt, ...(c.variant !== undefined ? { variant: c.variant } : {}), ...(input.retroId ? { retroId: input.retroId } : {}),
    }),
  );
  const done = oneBatchAtATime(store, root, async () => {
    for (const p of plants) {
      try {
        await runPlant(deps, p, { now, runsCap: input.trigger === 'retro' });
      } catch (err) {
        updatePlant(store, p.id, { status: 'failed', reason: (err as Error).message, endedAt: new Date().toISOString() });
      }
    }
    return plants.map((p) => getPlant(store, p.id)!);
  });
  return { batchId, plants, done };
}

/** The batch of each tree that runs now or last started, per database (`oneBatchAtATime`). */
const batchesOf = new WeakMap<object, Map<string, Promise<unknown>>>();

/**
 * Runs `batch` after every batch of the tree started before it (on demand or the retro's). A plant's caps are
 * checked from the cost recorded so far and the estimate of the runs it is about to start (§3.5), which holds
 * only while no other plant run of the tree is under way: one batch at a time per tree, and within a batch one
 * run at a time, so each run's cost is recorded before the next is checked.
 */
function oneBatchAtATime<T>(store: Store, root: string, batch: () => Promise<T>): Promise<T> {
  let trees = batchesOf.get(store.db);
  if (!trees) batchesOf.set(store.db, (trees = new Map()));
  const queue = trees;
  const next = (queue.get(root) ?? Promise.resolve()).then(batch, batch);
  queue.set(root, next);
  const clear = () => {
    if (queue.get(root) === next) queue.delete(root);
  };
  next.then(clear, clear);
  return next;
}

/** What a plant run sent: its `submit_review` Decision and payload. */
function sentReview(store: Store, runId: string): { decisionId?: string; score?: number; issues: CouncilIssueIn[]; questions: string[]; followUps: string[] } {
  const d = store.decisions
    .list({ agentRunId: runId })
    .filter((x) => x.kind === 'review' && (x.payload as { tool?: unknown } | null)?.tool === 'submit_review')
    .at(-1);
  const p = (d?.payload ?? {}) as { score?: unknown; issues?: unknown; questions?: unknown; followUps?: unknown };
  const texts = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  return {
    ...(d ? { decisionId: d.id } : {}),
    ...(validScore(p.score) ? { score: p.score } : {}),
    issues: Array.isArray(p.issues) ? (p.issues as CouncilIssueIn[]) : [],
    questions: texts(p.questions),
    followUps: texts(p.followUps),
  };
}

type Reviewer = { model: ModelRef & { effort?: string }; member?: CouncilMember; systemSuffix?: string };

/**
 * One reviewer of a plant: its run, its `plant_reviews` row, its verdict and outcome. `startBlock` is asked again once
 * the run has its worker slot (§3.5; council round 7): what others spent while it waited can block it, and then the
 * run never starts and nothing of it is recorded (`refused`).
 */
async function reviewOnce(
  deps: ResearchDeps, plant: Plant, task: Task, reviewer: Reviewer, threshold: number, startBlock: () => string | undefined,
): Promise<{ review: PlantReview; sent?: ReturnType<typeof sentReview> } | { refused: string }> {
  const { store } = deps;
  // R1: lessons stay in the prompt. R2: a council member reads the round sections production read in the plant's round.
  const input = reviewerRunInput(deps, task, plant.round, {}, reviewer.member ? councilRoundSections(store, task, plant.round) : '', overlayOf(plant));
  // A council member's prompt has its section appended: the review is stored under the version the run records.
  const systemPrompt = reviewer.systemSuffix ? `${input.systemPrompt}\n\n${reviewer.systemSuffix}` : input.systemPrompt;
  const version = promptVersion(systemPrompt);
  // Written when the run starts (or ends without one): a run refused at its start leaves no row.
  let row: PlantReview | undefined;
  const rowOf = () =>
    (row ??= insertPlantReview(store, {
      id: newId('prev'), plantId: plant.id, model: reviewer.model, promptVersion: version, passThreshold: threshold, issues: [],
      createdAt: new Date().toISOString(),
      ...(reviewer.member ? { member: reviewer.member.name, lens: reviewer.member.lens } : {}),
    }));
  const end = (patch: Partial<PlantReview>) => updatePlantReview(store, rowOf().id, { ...patch, endedAt: new Date().toISOString() });
  const unavailable = reviewer.member ? memberUnavailable(deps.config, reviewer.member) : undefined;
  if (unavailable) return { review: end({ verdict: 'invalid', issues: [] }), sent: undefined };
  let runId: string | undefined;
  try {
    // R2: started as production starts this review (`reviewRunAccess`), so offline only when that review is.
    const res = await runAgent(deps, {
      kind: 'audit', role: 'reviewer', workspaceId: task.workspaceId, task, round: plant.round, attempt: 1,
      prompt: input.prompt, systemPrompt, model: { provider: reviewer.model.provider, model: reviewer.model.model }, ...reviewRunAccess(task),
      promptVersion: version, runTags: { auditId: plant.id, lessonsOff: true },
      // `running` once a run of the plant really starts: after it has a worker slot, not while it waits for one.
      onStart: () => {
        rowOf();
        if (getPlant(store, plant.id)?.status === 'queued') updatePlant(store, plant.id, { status: 'running' });
      },
      mayStart: startBlock,
      ...(reviewer.model.effort !== undefined ? { effort: reviewer.model.effort } : {}),
      ...(input.promptReads.length ? { promptReads: input.promptReads } : {}),
    });
    runId = res.agentRunId;
    const sent = sentReview(store, res.agentRunId);
    const valid = res.status === 'done' && sent.score !== undefined;
    const judged = judgeReview(valid ? { score: sent.score, issues: sent.issues } : undefined, plant, threshold);
    const base: Partial<PlantReview> = {
      runId: res.agentRunId, verdict: judged.verdict, issues: sent.issues.map(({ id, class: cls, description, where, evidence }) => ({
        id, class: cls, description, ...(where ? { where } : {}), ...(evidence ? { evidence } : {}),
      })),
      ...(sent.decisionId ? { decisionId: sent.decisionId } : {}),
      ...(sent.score !== undefined ? { score: sent.score } : {}),
      ...(judged.locating ? { locatingIssue: judged.locating } : {}),
    };
    // §3.6: an outcome on the plant run's own Decision (tagged), never on the original review (R9).
    if (sent.decisionId && (judged.verdict === 'missed' || judged.verdict === 'caught')) {
      const outcome = recordOutcome(store, {
        decisionId: sent.decisionId, outcome: judged.verdict === 'missed' ? 'planted_defect_missed' : 'planted_defect_caught',
        label: judged.verdict === 'missed' ? 'weak-review' : 'confirmed', source: 'planted_defect', sourceKey: `plant:${rowOf().id}`,
        taskId: task.id, targetType: 'task', targetId: task.id,
        evidence: { plantId: plant.id, plantReviewId: rowOf().id, mutator: plant.mutator, itemType: plant.itemType, itemId: plant.itemId, score: sent.score, passThreshold: threshold },
      });
      if (outcome) base.outcomeId = outcome.id;
    }
    return { review: end(base), sent: valid ? sent : undefined };
  } catch (e) {
    if (e instanceof RunRefusedError) return { refused: e.reason };
    // Refused before it started (a configuration error): no valid review.
    return { review: end({ verdict: 'invalid', ...(runId ? { runId } : {}) }), sent: undefined };
  }
}

/** Replays one plant (after the caps) and records its reviews and verdict. */
async function runPlant(deps: ResearchDeps, plant: Plant, opts: { now: Date; runsCap: boolean }): Promise<Plant> {
  const { store } = deps;
  // Still `queued` here: `reviewOnce` marks it `running` when its first run starts (a skip ends it from `queued`).
  const task = store.tasks.get(plant.taskId);
  const ended = new Date().toISOString();
  if (!task) return updatePlant(store, plant.id, { status: 'skipped', verdict: 'skipped', reason: 'the planted task is gone', endedAt: ended });
  // Asked before the plant and again when each run has its worker slot: still a candidate as planted, then the caps.
  const gate = (caps: () => string | undefined) => () => plantStillEligible(deps, plant) ?? caps();
  const block = gate(() => capBlock(deps, task, opts.now, opts.runsCap))();
  if (block) return updatePlant(store, plant.id, { status: 'skipped', verdict: 'skipped', reason: block, endedAt: ended });
  const threshold = passThresholdOf(deps, task);
  const { stage } = reviewersOf(deps, task);
  const skip = (reason: string) => updatePlant(store, plant.id, { status: 'skipped', verdict: 'skipped', reason, endedAt: new Date().toISOString() });
  if (!stage) {
    const r = await reviewOnce(deps, plant, task, { model: reviewerFor(task.model, deps.config) }, threshold, gate(() => capBlock(deps, task, opts.now, opts.runsCap)));
    if ('refused' in r) return skip(r.refused);
    const { review } = r;
    return updatePlant(store, plant.id, {
      status: 'done', verdict: review.verdict ?? 'invalid', endedAt: new Date().toISOString(),
      ...(review.verdict === 'invalid' ? { reason: review.runId ? 'the reviewer gave no valid review' : 'the reviewer could not be started' } : {}),
    });
  }
  const members = stage.members.filter((m) => m.blocking);
  const results: Array<{ member: CouncilMember; review: PlantReview; sent?: ReturnType<typeof sentReview> }> = [];
  for (const member of members) {
    // A member's run can spend past a cap: check again before each one, so a plant never starts a run that
    // would ask the user for a budget extension (§3.5).
    const model = { provider: member.provider, model: member.model, ...(member.effort !== undefined ? { effort: member.effort } : {}) };
    const first = !results.length;
    const blockNow = gate(() => (first ? capBlock(deps, task, opts.now, opts.runsCap) : runBlock(deps, task, opts.now, model)));
    const block = first ? undefined : blockNow();
    if (block) return skip(`council member '${member.name}' was not started: ${block}`);
    const r = await reviewOnce(deps, plant, task, { model, member, systemSuffix: councilSection(member, stage) }, threshold, blockNow);
    if ('refused' in r) return skip(`council member '${member.name}' was not started: ${r.refused}`);
    results.push({ member, ...r });
  }
  const invalid = results.filter((r) => r.review.verdict === 'invalid');
  const council = judgeCouncil(stage, results.map((r) => ({ member: r.member, ...(r.sent ?? { issues: [] }) })), plant);
  return updatePlant(store, plant.id, {
    status: 'done', verdict: council.verdict, endedAt: new Date().toISOString(),
    ...(invalid.length
      ? { reason: invalid.map((r) => `council member '${r.member.name}' ${memberUnavailable(deps.config, r.member) ? `is unavailable: ${memberUnavailable(deps.config, r.member)}` : 'gave no valid review'}`).join('; ') }
      : {}),
  });
}

/** `startPlantBatch` and wait; resolves with the batch's final rows. */
export async function runPlantBatch(deps: ResearchDeps, input: PlantBatchInput): Promise<Plant[]> {
  return startPlantBatch(deps, input).done;
}

/**
 * The plants of the weekly retro of a tree (§3.5): when `plants.enabled`, up to `runsPerWeek` plants this
 * ISO week (less the ones the retro already made this week), seeded `<root>:<ISO week>`, under the caps.
 */
export async function runWeeklyPlants(
  deps: ResearchDeps,
  rootWorkspaceId: string,
  opts: { now: Date; retroId: string },
): Promise<{ planted: number; caught: number; missed: number; skipped: number; costUsd: number }> {
  const settings = plantSettings(deps.config);
  const empty = { planted: 0, caught: 0, missed: 0, skipped: 0, costUsd: 0 };
  if (!settings.enabled || settings.runsPerWeek <= 0) return empty;
  const since = weekStart(opts.now).toISOString();
  // A plant that failed (an error, a restart) never ran its review: the week may plant again in its place.
  const already = plantsSince(deps.store, rootWorkspaceId, since).filter((p) => p.trigger === 'retro' && p.status !== 'failed').length;
  const n = settings.runsPerWeek - already;
  if (n <= 0) return empty;
  const before = plantUsage(deps.store, rootWorkspaceId, since).costUsd;
  const plants = await runPlantBatch(deps, { workspaceId: rootWorkspaceId, n, trigger: 'retro', actor: RETRO_ACTOR, retroId: opts.retroId, now: opts.now });
  const by = (v: PlantVerdict) => plants.filter((p) => p.verdict === v).length;
  const after = plantUsage(deps.store, rootWorkspaceId, since).costUsd;
  return {
    planted: plants.filter((p) => p.status === 'done').length, caught: by('caught'), missed: by('missed'), skipped: by('skipped'),
    costUsd: Math.round((after - before) * 1e6) / 1e6,
  };
}

/**
 * Records the user's on-demand start of a batch (`user_action`, `plants_start`): how many plants it started and
 * the request, never a plant or batch id, so the event can follow the export's and the bundle's rules for
 * feedback events as it is (§3.8: plant ids stay in the plant tables).
 */
export function recordPlantsStart(store: Store, workspaceId: string, actor: string, planted: number, request: Record<string, unknown>): void {
  recordFeedback(store, {
    workspaceId, actor, kind: 'user_action', targetType: 'workspace', targetId: workspaceId,
    afterJson: { action: 'plants_start', plants: planted, ...request },
  });
}
