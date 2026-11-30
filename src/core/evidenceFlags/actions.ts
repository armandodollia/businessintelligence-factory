/**
 * What the user does with a flag (design 2026-11-26-review-signals-design.md §4.4; R15, R16, R19).
 *
 * - "Still holds" (`dismissFlag`): a feedback event `evidence_flag_dismiss` (actor, target the item,
 *   `beforeJson` the flag, `reason`); the flag is `dismissed` (`held`). It closes this flag only: a later
 *   change of the same fact is another cause key, so it flags the item again. The feedback listener
 *   (`feedbackOutcomes.ts`) turns the event into the outcome `held_after_evidence_change`, label
 *   `confirmed`, on the item's save decision (`outcomesFromFlagFeedback`).
 * - The action (`resynthesizeFlag`): re-synthesize, re-check the fact or walk again. One task for all of
 *   the item's open flags with that action (a re-check: every open re-check flag of the fact), in a
 *   seeded research run: a pipeline of the task's phase and the runner phases that follow it, whose
 *   first run is inserted with `seeded_by` and the task queued, so the orchestrator does not run. The
 *   pipeline takes the node's lock: while research runs there the action throws `PipelineBusyError`.
 *   Pressing it is a feedback event `evidence_flag_resynthesize` with the actor and the queued task.
 */
import { recordFeedback, type FeedbackEvent } from '../feedback/events.js';
import { recordOutcome } from '../learning/outcomes.js';
import type { DecisionOutcome, OutcomeTargetType } from '../learning/types.js';
import { isPipelineLocked, PipelineBusyError } from '../research/lock.js';
import type { ResearchDeps } from '../research/deps.js';
import { currentResearchRun, runPipeline } from '../research/orchestrator.js';
import { orderPhases } from '../research/phases.js';
import type { Store } from '../store/db.js';
import { newId } from '../store/repos.js';
import type { ResearchRun } from '../types.js';
import { keepServedUploadBit } from './chain.js';
import { followUpPhases, resynthesisTask } from './resynth.js';
import { flagRepo, itemSaveDecision, listFlags, updateFlag } from './store.js';
import { FLAGGED_ITEM_TYPES, type EvidenceFlag, type FlaggedItemType } from './types.js';

/** A flag action refused for the flag's state (404: unknown flag, 409: not open). */
export class FlagActionError extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409,
  ) {
    super(message);
    this.name = 'FlagActionError';
  }
}

function openFlag(store: Store, flagId: string): EvidenceFlag {
  const flag = flagRepo(store).get(flagId);
  if (!flag) throw new FlagActionError(`evidence flag '${flagId}' not found`, 404);
  if (flag.status !== 'open') throw new FlagActionError(`evidence flag '${flagId}' is ${flag.status}; only an open flag can be acted on`, 409);
  return flag;
}

/** "Still holds": closes this flag only, with the user's feedback event. */
export function dismissFlag(store: Store, flagId: string, opts: { actor: string; reason?: string }): EvidenceFlag {
  return store.transaction(() => {
    // What the person read when they acted stays on the flag (`keepServedUploadBit`), before the event names it.
    const [flag] = keepServedUploadBit(store, [openFlag(store, flagId)]) as [EvidenceFlag];
    const event = recordFeedback(store, {
      workspaceId: flag.workspaceId,
      actor: opts.actor,
      kind: 'evidence_flag_dismiss',
      targetType: flag.itemType,
      targetId: flag.itemId,
      beforeJson: flag,
      afterJson: { flagId: flag.id, status: 'dismissed' },
      ...(opts.reason?.trim() ? { reason: opts.reason } : {}),
    });
    return updateFlag(store, flag.id, { status: 'dismissed', resolution: 'held', feedbackEventId: event.id, actor: event.actor });
  });
}

/**
 * Queues the flag's action (all of the item's open flags with that action together). Returns the
 * pipeline and the task at once; `done` settles when the pipeline has ended. Throws `FlagActionError`
 * for an unknown or closed flag and `PipelineBusyError` while research runs on the task's node.
 */
export function resynthesizeFlag(deps: ResearchDeps, flagId: string, opts: { actor: string; reason?: string }): { pipelineId: string; taskId: string; done: Promise<unknown> } {
  const { store, config } = deps;
  const flag = openFlag(store, flagId);
  const group =
    flag.action === 'recheck_fact'
      ? listFlags(store, { rootWorkspaceId: flag.rootWorkspaceId, status: 'open' }).filter((f) => f.action === 'recheck_fact' && f.citedId === flag.citedId)
      : listFlags(store, { itemId: flag.itemId, status: 'open' }).filter((f) => f.action === flag.action);
  const flags = [flag, ...group.filter((f) => f.id !== flag.id)];
  const task = resynthesisTask(store, config, { type: flag.itemType, id: flag.itemId }, flags);
  if (isPipelineLocked(store, task.workspaceId) || currentResearchRun(store, task.workspaceId)) throw new PipelineBusyError(task.workspaceId);

  let seeded: { pipelineId: string; taskId: string } | undefined;
  let seedError: unknown;
  // The seed runs inside the pipeline's own transaction (`runPipeline`): the pipeline, its seeded run, the
  // task, the event and the flags' queued state are written together or not at all.
  const done = runPipeline(task.workspaceId, orderPhases([task.phase, ...followUpPhases(task)]), deps, {
    seed: (pipeline) => {
      try {
        const rr: ResearchRun = {
          id: newId('rrun'), workspaceId: task.workspaceId, phase: task.phase, status: 'running', startedAt: new Date().toISOString(),
          pipelineId: pipeline.id, seededBy: flag.id,
        };
        store.researchRuns.insert(rr);
        store.tasks.insert({ ...task, runId: rr.id });
        keepServedUploadBit(store, flags);
        const event = recordFeedback(store, {
          workspaceId: flag.workspaceId,
          actor: opts.actor,
          kind: 'evidence_flag_resynthesize',
          targetType: flag.itemType,
          targetId: flag.itemId,
          afterJson: { flagId: flag.id, flagIds: flags.map((f) => f.id), action: flag.action, taskId: task.id, pipelineId: pipeline.id, researchRunId: rr.id },
          ...(opts.reason?.trim() ? { reason: opts.reason } : {}),
        });
        for (const f of flags) {
          updateFlag(store, f.id, { status: 'queued', taskId: task.id, pipelineId: pipeline.id, feedbackEventId: event.id, actor: event.actor });
        }
      } catch (e) {
        seedError = e;
        throw e;
      }
      seeded = { pipelineId: pipeline.id, taskId: task.id };
    },
  });
  if (seedError !== undefined) {
    done.catch(() => undefined); // the same error, thrown here
    throw seedError;
  }
  done.catch((e: unknown) => console.error(`[bif] re-synthesis of evidence flag ${flag.id} failed: ${(e as Error).message}`));
  if (!seeded) throw new PipelineBusyError(task.workspaceId);
  return { ...seeded, done };
}

const TARGET_TYPES: ReadonlySet<string> = new Set<OutcomeTargetType>(['recommendation', 'persona', 'competitor', 'hypothesis']);
const ITEM_TYPES: ReadonlySet<string> = new Set(FLAGGED_ITEM_TYPES);

/**
 * The outcome a flag's feedback event implies, for the feedback listener: "still holds" →
 * `held_after_evidence_change`, label `confirmed`, on the item's save decision (keyed by the event).
 * Any other event: none.
 */
export function outcomesFromFlagFeedback(store: Store, event: FeedbackEvent): DecisionOutcome[] {
  if (event.kind !== 'evidence_flag_dismiss' || !ITEM_TYPES.has(event.targetType)) return [];
  const itemType = event.targetType as FlaggedItemType;
  const save = itemSaveDecision(store, itemType, event.targetId);
  const typed = TARGET_TYPES.has(itemType);
  const o = recordOutcome(store, {
    ...(save ? { decisionId: save.id } : {}),
    ...(save && typed ? {} : { subjectType: itemType, subjectId: event.targetId, workspaceId: event.workspaceId }),
    outcome: 'held_after_evidence_change',
    label: 'confirmed',
    source: 'user_override',
    sourceKey: event.id,
    actor: event.actor,
    evidence: { flagId: (event.afterJson as { flagId?: unknown } | undefined)?.flagId, ...(event.reason ? { reason: event.reason } : {}) },
    ...(typed ? { targetType: itemType as OutcomeTargetType, targetId: event.targetId } : {}),
  });
  return o ? [o] : [];
}
