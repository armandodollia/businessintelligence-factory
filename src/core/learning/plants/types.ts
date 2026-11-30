/**
 * Planted-defect audits (design 2026-11-26-review-signals-design.md §3, migration 31): the shared types.
 *
 * A plant is one deterministic change (a `Mutator`) to one field of one output of a verified task. Its
 * replay is a review of that task's final round in which the reviewer reads the changed field (the
 * `OutputOverlay`, applied in memory only). Each reviewer of the replay (the single reviewer, or each
 * blocking council member) gives one `PlantReview` with a verdict (§3.4).
 */
import type { CouncilIssueIn } from '../../council/merge.js';
import type { Lens } from '../../council/settings.js';
import type { IssueClass } from '../../harness/tools/registry.js';
import type { ModelRef, TaskType } from '../../types.js';

export { MUTATORS, PLANT_ITEM_TYPES, type Mutator, type PlantItemType } from '../../config/schema.js';
import type { Mutator, PlantItemType } from '../../config/schema.js';

/**
 * The planted field's new value, applied in memory to what a plant run reads (§3.3).
 * `field`: `claim` | `subject` | `evidence` (finding); `summary` | `title` | `findingIds` (recommendation);
 * `step:<seq>:observation` (flow); `profile:<field>:value` | `profile:<field>:evidence` (persona).
 * `before` / `after`: the span (or id) replaced and what replaces it. A `subject` / `title` overlay is a
 * subject renamed: every whole-word mention of `before` in the item's own text fields changes.
 */
export type OutputOverlay = { itemType: PlantItemType; itemId: string; field: string; before: string; after: string };

/**
 * `caught`: the review fails and an issue locates the plant. `noticed`: an issue locates it, the review
 * passes. `failed_elsewhere`: the review fails, no issue locates it. `missed`: passes, nothing locates it.
 * `invalid`: no valid review. `skipped`: not run (a cap, no reviewer); plants only, never a review.
 */
export type PlantVerdict = 'caught' | 'noticed' | 'failed_elsewhere' | 'missed' | 'invalid' | 'skipped';
export const PLANT_VERDICTS: readonly PlantVerdict[] = ['caught', 'noticed', 'failed_elsewhere', 'missed', 'invalid', 'skipped'];

export type Plant = {
  id: string;
  batchId: string;
  rootWorkspaceId: string;
  workspaceId: string;
  taskId: string;
  taskType: TaskType;
  /** The final round replayed. */
  round: number;
  itemType: PlantItemType;
  itemId: string;
  field: string;
  mutator: Mutator;
  variant?: string;
  before: string;
  after: string;
  /**
   * A hash of the planted field's value when the plant was made (`fieldSha256`, migration 38; absent before): the plant
   * runs only while the item, its owner task and that value are as they were (`plantStillEligible`).
   */
  fieldSha256?: string;
  seed: string;
  reviewedBy: 'single' | 'council';
  /**
   * `queued` until its own run starts, then `running`. `failed`: it ended without a verdict of its review (an
   * error, or the app stopped under it: `recoverPlants`); like `skipped`, it may be planted again.
   */
  status: 'queued' | 'running' | 'done' | 'skipped' | 'failed';
  /** Task-level verdict: the single reviewer's, or the council's. */
  verdict?: PlantVerdict;
  reason?: string;
  trigger: 'retro' | 'api';
  actor: string;
  retroId?: string;
  createdAt: string;
  endedAt?: string;
};

/** How an issue located the plant: its `where`, its `evidence`, the item id in its text, or text like the planted span. */
export type LocatingIssue = { id: string; class: IssueClass; how: 'where' | 'evidence' | 'id_in_text' | 'text' };

export type PlantReview = {
  id: string;
  plantId: string;
  /** Council member name; absent for the single reviewer. */
  member?: string;
  lens?: Lens;
  model: ModelRef & { effort?: string };
  promptVersion?: string;
  runId?: string;
  decisionId?: string;
  score?: number;
  passThreshold: number;
  verdict?: Exclude<PlantVerdict, 'skipped'>;
  locatingIssue?: LocatingIssue;
  issues: CouncilIssueIn[];
  outcomeId?: string;
  createdAt: string;
  endedAt?: string;
};
