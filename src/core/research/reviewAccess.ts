/**
 * How a review run of a task reaches the web: the one decision for every run that reviews a task, the production
 * reviewer (`reviewStep`), each council member (`council/round.ts`), and the runs that measure them, the
 * planted-defect reviews and the prompt-change replay's arms (review signals R2: the reviewer under test runs as
 * production runs it now, so a measuring run is offline exactly when the review it measures is).
 */
import type { Task } from '../types.js';

/** The web access of a review run: `offline` when the CLI must be offered no web or shell tool (`RunOptions.offline`). */
export type ReviewAccess = { needsBrowser: false; offline?: true };

/**
 * The web access of a review of `task`. A review reads the deliverable and the evidence it cites, so it needs no
 * browser. No rule makes a review offline today (a private task is not offline, `PRIVATE_TASK_TYPES`), so a review
 * is offered the CLI's tools as any run is, and a provider that cannot run offline (Codex) can review.
 */
export function reviewRunAccess(_task: Pick<Task, 'id' | 'type'>): ReviewAccess {
  return { needsBrowser: false };
}
