/**
 * Evidence-changed flags (design 2026-11-26-review-signals-design.md §4): the record types. A flag says
 * that an item cites a finding version or an artifact that changed after the item was made. Flags,
 * their chains and the re-synthesis briefs hold ids only, never stored text (§4.2, §8).
 */

/** What changed (§4.1). */
export const FLAG_CAUSES = ['fact_replaced', 'fact_retracted', 'fact_stale', 'fact_screenshot_changed', 'screenshot_changed'] as const;
export type FlagCause = (typeof FLAG_CAUSES)[number];

/** What the flag offers (§4.4, R15). */
export const FLAG_ACTIONS = ['resynthesize', 'recheck_fact', 'rewalk'] as const;
export type FlagAction = (typeof FLAG_ACTIONS)[number];

/** The items that cite evidence and can be flagged (§4.1). Stakeholder personas are out (R18). */
export const FLAGGED_ITEM_TYPES = ['recommendation', 'hypothesis', 'persona', 'competitor', 'flow'] as const;
export type FlaggedItemType = (typeof FLAGGED_ITEM_TYPES)[number];

export const FLAG_STATUSES = ['open', 'queued', 'resolved', 'dismissed', 'obsolete'] as const;
export type FlagStatus = (typeof FLAG_STATUSES)[number];

export type FlagResolution = 'kept' | 'revised' | 'withdrawn' | 'rechecked' | 'held' | 'item_gone';

/**
 * One link of the cause chain, from the root change to the item (§4.2): ids and change kinds only.
 * `ref`: the new version, the new capture, or the outcome / observation that recorded the change;
 * `at`: when it was recorded; `by`: a run id, schedule id or user id.
 */
export type ChainLink = {
  kind: 'artifact' | 'finding' | FlaggedItemType;
  id: string;
  change?: 'replaced_by' | 'retracted' | 'stale_since' | 'new_capture' | 'cites';
  ref?: string;
  at?: string;
  by?: string;
};

export type EvidenceFlag = {
  id: string;
  rootWorkspaceId: string;
  /** The flagged item's node. */
  workspaceId: string;
  itemType: FlaggedItemType;
  itemId: string;
  /** Persona or flow version when flagged. */
  itemVersion?: number;
  /** The finding version or artifact the item cites. */
  citedId: string;
  cause: FlagCause;
  /** What makes this change distinct: the replacing version, the retracting observation, the lapse's outcome, the what-changed Decision plus capture. */
  causeKey: string;
  chain: ChainLink[];
  /** The new version or capture, when there is one. */
  replacementId?: string;
  action: FlagAction;
  status: FlagStatus;
  resolution?: FlagResolution;
  /** Some link of the chain is upload-derived. */
  uploadDerived: boolean;
  /** The queued task (re-synthesis, re-check or re-walk). */
  taskId?: string;
  pipelineId?: string;
  /** The dismiss or re-synthesize feedback event. */
  feedbackEventId?: string;
  actor?: string;
  /** The `evidence_changed` outcome written on the item's save decision. */
  outcomeId?: string;
  createdAt: string;
  updatedAt?: string;
};

/** The action a cause offers (§4.4, R15): a changed fact version is re-synthesized from, a stale or re-captured fact is re-checked first, a flow is walked again. */
export function actionFor(cause: FlagCause, itemType: FlaggedItemType): FlagAction {
  if (cause === 'fact_stale' || cause === 'fact_screenshot_changed') return 'recheck_fact';
  if (cause === 'screenshot_changed' && itemType === 'flow') return 'rewalk';
  return 'resynthesize';
}
