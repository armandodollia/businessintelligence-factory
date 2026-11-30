/**
 * When the evidence-flag sweep runs (design 2026-11-26-review-signals-design.md §4.3, R13), apart from
 * the one call at the end of the scheduler's "what changed" step (`recordWhatChanged`):
 *
 * - when a task ends (`task_status`): its queued flags are resolved first (`resolveOnTaskEnd`), then its
 *   tree is swept (fact observations are applied at task end);
 * - after a user fact action (`fact_retract`, `fact_replacement_accept`);
 * - at start-up, for every business tree;
 * - once a week per tree on the retro's cron (`evidenceFlagJobSource`, a built-in scheduler job), for
 *   TTL lapses that no event marks.
 *
 * At start-up and weekly, the tree's queued flags whose task ended while no `task_status` event was
 * handled (a crash) are resolved first (`reconcileQueuedFlags`), as they would have been at task end.
 *
 * A sweep that fails is logged and never fails what triggered it.
 */
import { onFeedback } from '../feedback/events.js';
import { lessonsSettings } from '../learning/lessons/settings.js';
import type { ResearchDeps } from '../research/deps.js';
import type { ScheduledJob, ScheduledJobSource } from '../scheduler/scheduler.js';
import type { Store } from '../store/db.js';
import { rootOf } from '../workspace/tree.js';
import { reconcileQueuedFlags, resolveOnTaskEnd } from './resynth.js';
import { sweepEvidenceFlags } from './sweep.js';

const ENDED: ReadonlySet<string> = new Set(['verified', 'unverified', 'failed']);
const FACT_ACTIONS: ReadonlySet<string> = new Set(['fact_retract', 'fact_replacement_accept']);

/** Sweeps the tree of `workspaceId`, logging (never throwing) a failure. */
export function sweepTreeOf(deps: Pick<ResearchDeps, 'store' | 'config'>, workspaceId: string, why: string): void {
  try {
    if (!deps.store.workspaces.get(workspaceId)) return;
    sweepEvidenceFlags(deps.store, deps.config, rootOf(deps.store, workspaceId));
  } catch (e) {
    console.error(`[bif] evidence flags: sweep after ${why} failed: ${(e as Error).message}`);
  }
}

/** The start-up and weekly upkeep of tree `rootWorkspaceId`: queued flags of ended tasks resolved, then the sweep. */
function maintainTree(deps: Pick<ResearchDeps, 'store' | 'config'>, rootWorkspaceId: string, why: string): void {
  try {
    if (deps.store.workspaces.get(rootWorkspaceId)) reconcileQueuedFlags(deps.store, rootWorkspaceId);
  } catch (e) {
    console.error(`[bif] evidence flags: resolving queued flags at ${why} failed: ${(e as Error).message}`);
  }
  sweepTreeOf(deps, rootWorkspaceId, why);
}

/** Every business tree's root. */
const roots = (store: Store) => store.workspaces.list().filter((w) => !w.parentWorkspaceId).map((w) => w.id);

/** Subscribes the sweep to task ends and user fact actions, and sweeps every tree once now. Returns the unsubscribe function. */
export function wireEvidenceFlags(deps: ResearchDeps): () => void {
  const { store } = deps;
  const offBus = deps.events.on((e) => {
    if (e.type !== 'task_status' || !ENDED.has(e.status)) return;
    try {
      resolveOnTaskEnd(store, e.taskId);
    } catch (err) {
      console.error(`[bif] evidence flags: resolving after task ${e.taskId} failed: ${(err as Error).message}`);
    }
    sweepTreeOf(deps, e.workspaceId, `task ${e.taskId}`);
  });
  const offFeedback = onFeedback((s, event) => {
    if (s !== store || !FACT_ACTIONS.has(event.kind)) return;
    sweepTreeOf(deps, event.workspaceId, event.kind);
  });
  for (const root of roots(store)) maintainTree(deps, root, 'start-up');
  return () => {
    offBus();
    offFeedback();
  };
}

/** The weekly sweep of every business tree, on `lessons.retro.cron` (whether or not the retro itself is on). */
export function evidenceFlagJobSource(deps: ResearchDeps): ScheduledJobSource {
  const starts = new Map<string, string>();
  return {
    name: 'evidence-flags',
    list: () =>
      roots(deps.store).map((id) => {
        const job: ScheduledJob = { id, cron: lessonsSettings(deps.config).retro.cron };
        const last = starts.get(id);
        if (last) job.lastRunAt = last;
        return job;
      }),
    started: (id, at) => void starts.set(id, at),
    run: async (id) => maintainTree(deps, id, 'the weekly schedule'),
  };
}
