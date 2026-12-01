/**
 * The task a flag's action queues, and how its end resolves the flag (design
 * 2026-11-26-review-signals-design.md §4.4; R15 to R17).
 *
 * - Re-synthesize: one task per item (all of its open flags together), of the type and phase of the
 *   task that saved the item, with the same subject. Walk again: a `flow_walkthrough` of the flow's
 *   subject and flow type. Re-check the fact: a task of the fact's own task type that confirms, replaces
 *   or retracts it. The brief and the acceptance criteria are templates with ids only, never stored text:
 *   the worker reads the item and the facts through its normal tools, so the upload rules hold.
 * - When the task ends `verified`: a recommendation or hypothesis (no lineage) is superseded by what the
 *   task saved and the flag is `resolved` with `kept` (a near-repeat), `revised` or `withdrawn` (nothing
 *   saved); a persona or competitor needs a new save by the task, a flow a new current version or a
 *   confirmation by it, a fact re-check an applied observation of the fact by it. `unverified`,
 *   `failed`, or a verified task that did none of that: the item is untouched and the flag is `open`
 *   again, linking the task.
 */
import { socialModel } from '../harness/social/model.js';
import type { BifConfig, TaskType } from '../config/schema.js';
import { flowRepos } from '../flows/repos.js';
import { flowSavesInEffect, taskDecisionsInEffect } from '../research/decisionsInEffect.js';
import { issueSimilarity, REPEAT_SIMILARITY } from '../learning/reviewIssues.js';
import { defaultTaskModel } from '../research/orchestrator.js';
import { PHASE_TASK_TYPES } from '../research/phases.js';
import type { Store } from '../store/db.js';
import { knowledgeRepos, newId } from '../store/repos.js';
import type { Competitor, Phase, Task } from '../types.js';
import { flaggedItem, itemText, listFlags, reopenStalledFlags, updateFlag } from './store.js';
import type { EvidenceFlag, FlaggedItemType, FlagResolution } from './types.js';

/** The task type and phase an item is redone with when the task that saved it is gone. */
const DEFAULT_TASK: Record<FlaggedItemType, { type: TaskType; phase: Phase }> = {
  recommendation: { type: 'synthesize_recommendations', phase: 'synthesis' },
  hypothesis: { type: 'symptom_hypotheses', phase: 'synthesis' },
  persona: { type: 'persona_profile', phase: 'market_research' },
  competitor: { type: 'discover_competitors', phase: 'competitor_discovery' },
  flow: { type: 'flow_walkthrough', phase: 'deep_dives' },
};

/** The task type a fact is re-checked with when the task that saved it is gone. */
const DEFAULT_RECHECK: TaskType = 'news_scan';

const SAVE_TOOL: Record<FlaggedItemType, string> = {
  recommendation: 'save_recommendation',
  hypothesis: 'save_hypothesis',
  persona: 'save_persona',
  competitor: 'save_competitor',
  flow: 'save_flow',
};

const WORDS: Record<FlaggedItemType, string> = {
  recommendation: 'recommendation',
  hypothesis: 'hypothesis',
  persona: 'persona',
  competitor: 'competitor',
  flow: 'flow',
};

/** The runner phases that normally follow the phase of a queued task (§4.4). */
export function followUpPhases(task: Pick<Task, 'phase' | 'type'>): Phase[] {
  if (task.phase === 'synthesis') return ['persona_panel', 'scoring'];
  if (task.type === 'flow_walkthrough') return ['flow_ranking'];
  return [];
}

/** What changed, for the brief: ids and change kinds only. */
function changeLine(f: EvidenceFlag): string {
  switch (f.cause) {
    case 'fact_replaced':
      return `fact \`${f.citedId}\` (cited) was replaced by \`${f.replacementId ?? 'a newer version'}\``;
    case 'fact_retracted':
      return `fact \`${f.citedId}\` (cited) was retracted`;
    case 'fact_stale':
      return `fact \`${f.citedId}\` (cited) is past its freshness window`;
    case 'fact_screenshot_changed':
      return `a screenshot that fact \`${f.citedId}\` (cited) rests on was captured again and looks different${f.replacementId ? ` (\`${f.replacementId}\`)` : ''}`;
    case 'screenshot_changed':
      return `screenshot \`${f.citedId}\` (cited) was captured again and looks different${f.replacementId ? ` (\`${f.replacementId}\`)` : ''}`;
  }
}

/** The template brief and acceptance criteria of a flag's action (ids only). */
export function flagBrief(itemType: FlaggedItemType, itemId: string, flags: EvidenceFlag[]): { brief: string; acceptanceCriteria: string[] } {
  const action = flags[0]!.action;
  const what = WORDS[itemType];
  const changes = flags.map(changeLine).join('; ');
  if (action === 'recheck_fact') {
    const fact = flags[0]!.citedId;
    return {
      brief:
        `Confirm, replace or retract fact \`${fact}\` (\`confirm_finding\`, \`save_finding\` with \`replaces\`, \`retract_finding\`). ` +
        `What changed: ${changes}. Read the fact and what it cites with \`expand\`, then check it against the source as it is now.`,
      acceptanceCriteria: [
        `fact \`${fact}\` is confirmed with new evidence, replaced by a new version, or retracted with a reason`,
        'every confirmation, replacement or retraction cites evidence captured by this task',
      ],
    };
  }
  if (action === 'rewalk') {
    return {
      brief:
        `Walk flow \`${itemId}\` again: same subject, same flow type and variant. What changed: ${changes}. ` +
        `Read the flow with \`expand\`. Save the walk with \`save_flow\`: \`{"confirms": "${itemId}"}\` when the steps are the same, ` +
        `\`{"replaces": "${itemId}"}\` when they changed. Take a screenshot of every step.`,
      acceptanceCriteria: [
        `flow \`${itemId}\` is confirmed or replaced by a new version from a walk made by this task`,
        'every step of the walk cites a screenshot taken by this task',
      ],
    };
  }
  return {
    brief:
      `Re-check ${what} \`${itemId}\` against the current evidence. What changed: ${changes}. ` +
      `Read the ${what} and what it cites with \`expand\`. If the ${what} still holds, save it again (\`${SAVE_TOOL[itemType]}\`) citing current fact versions. ` +
      `If it does not, save the corrected ${what}. If nothing supports it any more, save nothing and say why in \`submit_result\`.`,
    acceptanceCriteria: [
      `the ${what} is saved again citing only current fact versions, or the deliverable says why nothing supports it any more`,
      'no cited fact is replaced or retracted',
    ],
  };
}

/** The task a type runs in: `phase` when it allows `type`, else the first phase that does. */
function phaseFor(type: TaskType, phase: Phase | undefined): Phase {
  if (phase && PHASE_TASK_TYPES[phase].includes(type)) return phase;
  return (Object.keys(PHASE_TASK_TYPES) as Phase[]).find((p) => PHASE_TASK_TYPES[p].includes(type)) ?? 'deep_dives';
}

/**
 * The task a flag's action queues for `item` (the flags share the action). Not inserted: `runId` is ''
 * until the seeded research run that holds it exists. A re-check runs in the fact's node.
 */
export function resynthesisTask(store: Store, config: BifConfig, item: { type: FlaggedItemType; id: string }, flags: EvidenceFlag[]): Task {
  const action = flags[0]!.action;
  const row = flaggedItem(store, item.type, item.id)?.row;
  const fact = action === 'recheck_fact' ? store.findings.get(flags[0]!.citedId) : undefined;
  const originId = fact ? fact.taskId : row?.taskId;
  const origin = originId ? store.tasks.get(originId) : undefined;
  const type: TaskType =
    action === 'recheck_fact' ? (origin?.type ?? DEFAULT_RECHECK) : action === 'rewalk' ? 'flow_walkthrough' : (origin?.type ?? DEFAULT_TASK[item.type].type);
  const phase = phaseFor(type, origin?.phase ?? (action === 'recheck_fact' ? undefined : DEFAULT_TASK[item.type].phase));
  const { brief, acceptanceCriteria } = flagBrief(item.type, item.id, flags);
  const task: Task = {
    id: newId('tsk'),
    workspaceId: fact?.workspaceId ?? flags[0]!.workspaceId,
    runId: '',
    phase,
    type,
    brief,
    model: origin?.needsSocial ? (socialModel(config, defaultTaskModel(config, type)) ?? defaultTaskModel(config, type)) : defaultTaskModel(config, type),
    needsBrowser: type === 'flow_walkthrough' || origin?.needsBrowser === true,
    acceptanceCriteria,
    status: 'queued',
    round: 1,
    createdAt: new Date().toISOString(),
  };
  if (origin?.subject !== undefined) task.subject = origin.subject;
  if (origin?.needsSocial) task.needsSocial = true;
  return task;
}

/**
 * Resolves the tree's queued flags whose task ended while no `task_status` event was handled (the app
 * stopped in between), with `resolveOnTaskEnd`, and opens again the ones whose seeded pipeline no longer
 * runs while their task has not ended (`reopenStalledFlags`). A task still at work keeps its flags queued.
 */
export function reconcileQueuedFlags(store: Store, rootWorkspaceId: string): EvidenceFlag[] {
  const taskIds = new Set(listFlags(store, { rootWorkspaceId, status: 'queued' }).flatMap((f) => (f.taskId ? [f.taskId] : [])));
  const ended = [...taskIds].flatMap((id) => resolveOnTaskEnd(store, id));
  return [...ended, ...reopenStalledFlags(store, listFlags(store, { rootWorkspaceId, status: 'queued' }))];
}

/**
 * Resolves the queued flags of a task that ended (R17); returns the flags it changed. Call after the
 * task's outputs took their final status (the `task_status` event). Idempotent: only `queued` flags of
 * the task are read.
 */
export function resolveOnTaskEnd(store: Store, taskId: string): EvidenceFlag[] {
  const task = store.tasks.get(taskId);
  if (!task || (task.status !== 'verified' && task.status !== 'unverified' && task.status !== 'failed')) return [];
  const flags = listFlags(store, { taskId, status: 'queued' });
  if (!flags.length) return [];
  return store.transaction(() => {
    if (task.status !== 'verified') return flags.map((f) => updateFlag(store, f.id, { status: 'open' }));
    const out: EvidenceFlag[] = [];
    const byItem = new Map<string, EvidenceFlag[]>();
    for (const f of flags) byItem.set(f.itemId, [...(byItem.get(f.itemId) ?? []), f]);
    for (const group of byItem.values()) {
      for (const f of group) {
        const resolution = f.action === 'recheck_fact' ? recheckResolution(store, task, f) : itemResolution(store, task, f);
        out.push(updateFlag(store, f.id, resolution ? { status: 'resolved', resolution } : { status: 'open' }));
      }
    }
    return out;
  });
}

/**
 * `rechecked` when the task applied an observation (confirm, replace, retract) of the cited fact's lineage. Only an
 * observation in effect is ever applied (council round 15, direction B2): `applyObservations` supersedes one only an
 * abandoned attempt made (`abandonedSave`), so a retry that observed nothing leaves the flag open.
 */
function recheckResolution(store: Store, task: Task, f: EvidenceFlag): FlagResolution | undefined {
  const fact = store.findings.get(f.citedId);
  if (!fact) return undefined;
  const lineageId = fact.lineageId ?? fact.id;
  const applied = knowledgeRepos(store)
    .factObservations.list({ taskId: task.id, lineageId, status: 'applied' })
    .some((o) => o.kind !== 'create');
  return applied ? 'rechecked' : undefined;
}

/** How the item fared in the task, superseding a recommendation or hypothesis the task redid. */
function itemResolution(store: Store, task: Task, f: EvidenceFlag): FlagResolution | undefined {
  const item = flaggedItem(store, f.itemType, f.itemId);
  if (!item) return 'item_gone';
  switch (item.type) {
    case 'recommendation':
    case 'hypothesis': {
      const saved =
        item.type === 'recommendation'
          ? store.recommendations.list({ taskId: task.id }).filter((r) => r.status !== 'superseded')
          : store.symptomHypotheses.list({ taskId: task.id }).filter((h) => h.status !== 'superseded');
      if (saved.some((s) => s.id === item.row.id)) return 'kept';
      if (item.row.status !== 'superseded') {
        if (item.type === 'recommendation') store.recommendations.update(item.row.id, { status: 'superseded' });
        else store.symptomHypotheses.update(item.row.id, { status: 'superseded' });
      }
      if (!saved.length) return 'withdrawn';
      const before = itemText(item);
      const best = Math.max(...saved.map((s) => issueSimilarity(before, itemText({ type: item.type, row: s } as typeof item))));
      return best >= REPEAT_SIMILARITY ? 'kept' : 'revised';
    }
    case 'persona': {
      // The final row (after `applyTaskStatus` put back every save the task did not verify, so a row the verified task
      // still owns is its verified save): the task's save.
      const p = item.row;
      if (p.taskId !== task.id || p.version <= (f.itemVersion ?? 0)) return undefined;
      const before = itemText(item, f.itemVersion);
      const after = itemText(item, p.version);
      return before && after && issueSimilarity(before, after) >= REPEAT_SIMILARITY ? 'kept' : 'revised';
    }
    case 'competitor':
      return competitorResolution(store, task, item.row);
    case 'flow': {
      const r = flowRepos(store);
      const newer = r.flows.list({ lineageId: item.row.lineageId, lifecycle: 'current' }).find((x) => x.id !== item.row.id && x.taskId === task.id);
      if (newer) return 'revised';
      // Only a confirmation in effect when the task verified (council round 12, correctness/F24): one recorded since the
      // task's last requeue, whose staged confirmation the verification settled; an abandoned attempt's never counts.
      const confirmed = flowSavesInEffect(store, task.id, item.row.id).some(
        (d) => (d.payload as { result?: { relation?: unknown } } | null)?.result?.relation === 'confirmed',
      );
      return confirmed ? 'kept' : undefined;
    }
  }
}

/**
 * A competitor's resolution from its final row (after `applyTaskStatus` put back a save the task did not verify;
 * council round 8, correctness/F22; a row the verified task still owns is its verified save), from the task's saves in effect
 * (`taskDecisionsInEffect`, round 14): the task's verified save is `revised` when its values differ from the ones
 * before the task's first change (the `previous` of its first revision), else `kept`; a row the task does not own
 * is `kept` only when the task's last save of it was an unchanged re-save of the verified competitor (a reuse
 * record), and otherwise stays open. The values are compared exactly (council round 10, acceptance/F7): a competitor
 * has no text, and a word similarity of its scores would call a rescoring of every area a near-repeat.
 */
function competitorResolution(store: Store, task: Task, row: Competitor): FlagResolution | undefined {
  // Only the saves in effect (council round 14, correctness/F22): an abandoned attempt's reuse record never keeps it.
  const saves = taskDecisionsInEffect(store, task.id, 'save_competitor').filter((d) => (d.payload as { competitorId?: unknown }).competitorId === row.id);
  if (row.taskId !== task.id) return (saves.at(-1)?.payload as { reused?: unknown } | undefined)?.reused === true ? 'kept' : undefined;
  const first = saves.find((d) => (d.payload as { revision?: unknown }).revision === true);
  if (!first) return 'kept';
  const values = (c: Pick<Competitor, 'threat' | 'directness' | 'comparison'>) => JSON.stringify([c.threat, c.directness, c.comparison]);
  return values((first.payload as { previous: Competitor }).previous) === values(row) ? 'kept' : 'revised';
}
