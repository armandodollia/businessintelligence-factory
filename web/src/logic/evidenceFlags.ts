/**
 * Evidence-changed flags (design 2026-11-26-review-signals-design.md §4.5): the API calls, the chain in
 * words, which button a flag offers and why it is disabled. Behaviour only; `views/EvidenceChanged.tsx`
 * renders it. The request helpers come from `api.ts`; this module keeps its own calls.
 */
import { useCallback, useEffect, useState } from 'react';
import { ApiError, get, post } from './api.js';
import { shortDate } from './format.js';
import { useBusEventsOf, useResource } from './hooks.js';
import { workspaceHref, type WorkspacePage } from './router.js';

export type FlaggedItemType = 'recommendation' | 'hypothesis' | 'persona' | 'competitor' | 'flow';
export type FlagAction = 'resynthesize' | 'recheck_fact' | 'rewalk';
export type FlagStatus = 'open' | 'queued' | 'resolved' | 'dismissed' | 'obsolete';

export type ServedLink = {
  kind: 'artifact' | 'finding' | FlaggedItemType;
  id: string;
  change?: 'replaced_by' | 'retracted' | 'stale_since' | 'new_capture' | 'cites';
  ref?: string;
  at?: string;
  by?: string;
  label: string;
  withheld?: true;
  refLabel?: string;
  byLabel?: string;
};

export type FlagView = {
  id: string;
  workspaceId: string;
  itemType: FlaggedItemType;
  itemId: string;
  citedId: string;
  cause: 'fact_replaced' | 'fact_retracted' | 'fact_stale' | 'fact_screenshot_changed' | 'screenshot_changed';
  action: FlagAction;
  status: FlagStatus;
  resolution?: 'kept' | 'revised' | 'withdrawn' | 'rechecked' | 'held' | 'item_gone';
  uploadDerived: boolean;
  taskId?: string;
  createdAt: string;
  /** When it last changed (resolved, dismissed, queued). */
  updatedAt?: string;
  chain: ServedLink[];
  /**
   * The queued (or last) task of the flag: its research run, status, what it saved for the item and the node
   * it runs in (a re-check runs in the fact's node, which may be another than the item's).
   */
  task?: { id: string; status: string; saved: string[]; runId?: string; workspaceId?: string };
};

const enc = encodeURIComponent;
const base = (wsId: string) => `/api/workspaces/${enc(wsId)}/evidence-flags`;

export const evidenceFlagsApi = {
  list: (wsId: string) => get<{ flags?: FlagView[] }>(base(wsId)),
  dismiss: (wsId: string, flagId: string, reason?: string) =>
    post<{ flag: FlagView }>(`${base(wsId)}/${enc(flagId)}/dismiss`, reason ? { reason } : {}),
  act: (wsId: string, flagId: string, reason?: string) =>
    post<{ pipelineId: string; taskId: string }>(`${base(wsId)}/${enc(flagId)}/resynthesize`, reason ? { reason } : {}),
};

/** The button of a flag's action. */
export function actionLabel(action: FlagAction): string {
  return action === 'recheck_fact' ? 'Re-check the fact' : action === 'rewalk' ? 'Walk again' : 'Re-synthesize';
}

/** What a queued action is doing. */
function inProgressLabel(action: FlagAction): string {
  return action === 'recheck_fact' ? 'Re-checking the fact' : action === 'rewalk' ? 'Walking again' : 'Re-synthesizing';
}

const ITEM_WORDS: Record<FlaggedItemType, string> = {
  recommendation: 'recommendation',
  hypothesis: 'hypothesis',
  persona: 'persona',
  competitor: 'competitor',
  flow: 'flow',
};

const on = (at: string | undefined) => (at ? ` on ${shortDate(at)}` : '');
const quoted = (l: ServedLink) => (l.withheld ? 'from private research (withheld)' : `"${l.label}"`);

/** The chain in plain words, one sentence per link, from the change to the item. */
export function chainInWords(flag: Pick<FlagView, 'chain'>): string[] {
  return flag.chain.map((l, i) => {
    const prev = flag.chain[i - 1];
    const that = prev?.kind === 'finding' ? 'that fact' : prev?.kind === 'artifact' ? 'that screenshot' : 'it';
    if (l.kind === 'artifact') {
      const by = l.byLabel ? ` (${l.byLabel})` : '';
      return `The screenshot ${quoted(l)} was captured again${on(l.at)}${by} and looks different.`;
    }
    if (l.kind === 'finding') {
      switch (l.change) {
        case 'replaced_by':
          return `Fact ${quoted(l)} was replaced${l.refLabel ? ` by "${l.refLabel}"` : ''}${on(l.at)}.`;
        case 'retracted':
          return `Fact ${quoted(l)} was retracted${on(l.at)}.`;
        case 'stale_since':
          return `Fact ${quoted(l)} has not been confirmed since ${shortDate(l.at)} and is past its freshness window.`;
        default:
          return `Fact ${quoted(l)} cites ${that}.`;
      }
    }
    return `This ${ITEM_WORDS[l.kind]} cites ${that}.`;
  });
}

/** An action in progress on an item: what it is doing, and its flag for the task link. */
export type InProgressAction = { text: string; flag: FlagView };

/**
 * The badge of an item: every action in progress, one per task (council round 13, ui/F18: a child's re-synthesis and a
 * re-check of its parent's fact both show), and whether any flag is open (the "Evidence changed" button opens their
 * panel). Both can hold: an action on one flag never hides the item's other open flags. Null with neither.
 */
export function badgeOf(flags: FlagView[]): { queued: InProgressAction[]; open: boolean } | null {
  const byTask = new Map<string, FlagView>();
  for (const f of flags) if (f.status === 'queued' && !byTask.has(f.taskId ?? f.id)) byTask.set(f.taskId ?? f.id, f);
  const open = flags.some((f) => f.status === 'open');
  if (!byTask.size && !open) return null;
  return { queued: [...byTask.values()].map((flag) => ({ text: inProgressLabel(flag.action), flag })), open };
}

/** An attempt at a flag's action, in words. */
function attemptNoun(action: FlagAction): string {
  return action === 'recheck_fact' ? 're-check of the fact' : action === 'rewalk' ? 'walk' : 're-synthesis';
}

/**
 * How the last attempt at an open flag's action ended (spec R17: the flag returns to open, linking the task),
 * or null for a flag never acted on. A verified task that did not redo the item leaves the flag open too, and
 * a task that never ended had its research stopped.
 */
export function lastAttemptText(f: Pick<FlagView, 'status' | 'action' | 'task'>): string | null {
  if (f.status !== 'open' || !f.task) return null;
  const how =
    f.task.status === 'failed'
      ? 'failed'
      : f.task.status === 'unverified'
        ? 'ended unverified'
        : f.task.status === 'verified'
          ? f.action === 'recheck_fact'
            ? 'ended without re-checking the fact'
            : 'ended without redoing the item'
          : 'was stopped';
  return `The last ${attemptNoun(f.action)} ${how}.`;
}

/** What the action that resolved a flag did, in words: a flow is walked again, any other item re-synthesized (council round 8, ui/F13). */
const redoneBy = (action: FlagAction): string => (action === 'rewalk' ? 'Walked again' : 'Re-synthesized');

/** What a resolved flag says (the latest resolution of an item that has nothing open), worded by its action. */
export function resolvedText(f: FlagView): string | null {
  if (f.status !== 'resolved') return null;
  switch (f.resolution) {
    case 'kept':
      return f.action === 'rewalk' ? 'Walked again: still the same flow' : 'Re-synthesized: it still holds';
    case 'revised':
      return `${redoneBy(f.action)}: revised`;
    case 'withdrawn':
      return `${redoneBy(f.action)}: withdrawn, nothing supports it any more`;
    case 'rechecked':
      return 'The fact was re-checked';
    default:
      return null;
  }
}

/** What the review queue calls an item whose own link is withheld (stakeholder research): never the word "withheld". */
export const WITHHELD_ITEM = "an item you can't see here";

/** The name of a flag's item in the review queue: its served label, a neutral label when withheld, else its id. */
export function itemName(f: Pick<FlagView, 'chain' | 'itemId'>): string {
  const link = f.chain.at(-1);
  if (!link || link.id !== f.itemId) return f.itemId;
  return link.withheld ? WITHHELD_ITEM : link.label;
}

/** How long a resolved flag is shown, in the review queue (`recentlyResolved`) and on its items' badges. */
export const RESOLVED_SHOWN_DAYS = 7;

/**
 * The flags resolved in the last `RESOLVED_SHOWN_DAYS` days: the one window of everything a resolved flag shows (the
 * review queue's list, the resolved text, "what replaced it" and "Re-synthesized from" (or "Walked again from") on the badges; council round
 * 6, ui/F11). An older resolution shows nowhere.
 */
export function resolvedLately(flags: FlagView[], now: Date = new Date()): FlagView[] {
  const since = now.getTime() - RESOLVED_SHOWN_DAYS * 86_400_000;
  return flags.filter((f) => f.status === 'resolved' && Date.parse(f.updatedAt ?? f.createdAt) >= since);
}

/**
 * The review queue section's heading and the line under it (council round 10, ui/F15): the count of flagged items, or,
 * when only resolved ones are listed, that nothing is flagged now, so the resolved list never stands without a heading.
 */
export function sectionHeading(flagged: number): { title: string; note: string } {
  return flagged > 0
    ? { title: `Evidence changed (${flagged})`, note: 'Items that cite a fact or screenshot that changed after they were made.' }
    : { title: 'Evidence changed', note: 'Nothing is flagged now.' };
}

/**
 * Items whose flag was resolved in the last `RESOLVED_SHOWN_DAYS` days and that have nothing open or queued, one
 * per item (its latest resolution), newest first, with what the resolution says (`resolvedText`). A withdrawn or
 * kept re-synthesis leaves no new item behind to show it on, so the review queue lists it here.
 */
export function recentlyResolved(flags: FlagView[], now: Date = new Date()): Array<{ flag: FlagView; text: string }> {
  const active = new Set(flags.filter((f) => f.status === 'open' || f.status === 'queued').map((f) => f.itemId));
  const out = new Map<string, { flag: FlagView; text: string }>();
  for (const f of resolvedLately(flags, now)) {
    const text = resolvedText(f);
    const at = Date.parse(f.updatedAt ?? f.createdAt);
    if (!text || active.has(f.itemId)) continue;
    const seen = out.get(f.itemId);
    if (!seen || Date.parse(seen.flag.updatedAt ?? seen.flag.createdAt) < at) out.set(f.itemId, { flag: f, text });
  }
  return [...out.values()].sort((a, b) => Date.parse(b.flag.updatedAt ?? b.flag.createdAt) - Date.parse(a.flag.updatedAt ?? a.flag.createdAt));
}

/**
 * A link to the flag's task on the Research page of the node it runs in (its run shown, the task marked); the
 * page itself without the run. `wsId`: the page's node, for a task served without its node.
 */
export function taskHref(wsId: string, f: Pick<FlagView, 'taskId' | 'task'>): string {
  const runId = f.task?.runId;
  const node = f.task?.workspaceId ?? wsId;
  return runId && f.taskId ? workspaceHref(node, 'research', runId, f.taskId) : workspaceHref(node, 'research');
}

/** The other nodes the item's queued tasks run in (a re-check of a parent's fact runs in the parent). */
export function queuedElsewhere(wsId: string, flags: FlagView[]): string[] {
  return [...new Set(flags.flatMap((f) => (f.status === 'queued' && f.task?.workspaceId && f.task.workspaceId !== wsId ? [f.task.workspaceId] : [])))];
}

/** The page that shows an item of this type. */
const ITEM_PAGES: Record<FlaggedItemType, WorkspacePage> = {
  recommendation: 'strategy',
  hypothesis: 'findings',
  persona: 'personas',
  competitor: 'competitors',
  flow: 'flows',
};

/**
 * A link to the page that shows what replaced the item (what its resolved flags' task saved in its place),
 * or undefined when nothing did. A recommendation's link opens the new recommendation; for the other kinds the
 * page itself (the new item names the one it replaced, `replacedItem`).
 */
export function replacementHref(wsId: string, flags: FlagView[]): string | undefined {
  const f = flags.find((x) => x.status === 'resolved' && (x.task?.saved ?? []).some((id) => id !== x.itemId));
  if (!f) return undefined;
  // Recommendations shows one item at a time, so its link names the replacement; the other pages list theirs.
  const saved = f.itemType === 'recommendation' ? f.task!.saved.find((id) => id !== f.itemId) : undefined;
  return saved ? workspaceHref(wsId, 'strategy', saved) : workspaceHref(wsId, ITEM_PAGES[f.itemType]);
}

/**
 * The item that `itemId` replaced in a re-synthesis or a walk (a resolved flag of another item whose task saved this
 * one), named by its served label, and what the new item says of it (`text`, worded by the action). The old item may
 * have left the page (superseded), so the new one says so.
 */
export function replacedItem(flags: FlagView[], itemId: string): { id: string; label: string; text: string } | undefined {
  const f = flags.find((x) => x.status === 'resolved' && x.itemId !== itemId && (x.task?.saved ?? []).includes(itemId));
  if (!f) return undefined;
  const link = f.chain.at(-1);
  const label = link && !link.withheld && link.id === f.itemId ? link.label : f.itemId;
  return { id: f.itemId, label, text: `${redoneBy(f.action)} from "${label}"` };
}

/** What a flag cites (the fact or screenshot that changed), as its chain names it: `fact "<label>"`. */
export function citedLabel(f: Pick<FlagView, 'chain' | 'citedId'>): string {
  const link = f.chain.find((l) => l.id === f.citedId);
  if (!link) return f.citedId;
  return `${link.kind === 'artifact' ? 'screenshot' : 'fact'} ${quoted(link)}`;
}

/**
 * The action buttons of an item's open flags, newest first. A re-synthesis or a walk acts on all the item's
 * open flags with that action: one button each. A re-check acts on one fact (and every open flag of it): one
 * button per cited fact, named after its fact when there are several.
 */
export function actionsOf(flags: FlagView[]): Array<{ key: string; flag: FlagView; label: string }> {
  const out = new Map<string, FlagView>();
  for (const f of flags) {
    const key = f.action === 'recheck_fact' ? `${f.action}:${f.citedId}` : f.action;
    if (f.status === 'open' && !out.has(key)) out.set(key, f);
  }
  const rechecks = [...out.values()].filter((f) => f.action === 'recheck_fact').length;
  return [...out].map(([key, flag]) => ({
    key, flag, label: flag.action === 'recheck_fact' && rechecks > 1 ? `Re-check the ${citedLabel(flag)}` : actionLabel(flag.action),
  }));
}

/** A flag's cause in a few words, for a label that must tell two flags of one fact apart. */
const CAUSE_WORDS: Record<FlagView['cause'], string> = {
  fact_replaced: 'replaced',
  fact_retracted: 'retracted',
  fact_stale: 'not confirmed lately',
  fact_screenshot_changed: 'its screenshot changed',
  screenshot_changed: 'captured again',
};

/**
 * "Still holds" of one of an item's `open` flags: named after what it cites when the item has several, then (council
 * round 9, ui/F14) after its cause when another open flag cites the same fact or screenshot, and counted ("1 of 2") when
 * that one has the same cause too, so no two buttons read the same.
 */
export function stillHoldsLabel(f: FlagView, open: FlagView[]): string {
  if (open.length <= 1) return 'Still holds';
  const cited = citedLabel(f);
  const same = open.filter((x) => citedLabel(x) === cited);
  if (same.length <= 1) return `Still holds (${cited})`;
  const sameCause = same.filter((x) => x.cause === f.cause);
  const count = sameCause.length > 1 ? `, ${sameCause.indexOf(f) + 1} of ${sameCause.length}` : '';
  return `Still holds (${cited}, ${CAUSE_WORDS[f.cause]}${count})`;
}

/** Why an action cannot run now (a 409 from the server: research is running, or the flag is closed). */
export function disabledReason(e: unknown): string | undefined {
  return e instanceof ApiError && e.status === 409 ? e.message : undefined;
}

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * How long an action refused with a 409 stays disabled. The research it waits for may run in another node
 * (a re-check runs in the fact's node), whose events this node's page never hears, so the button is offered
 * again after this delay whatever the events say; a try that comes too soon is refused again, with the reason.
 */
export const RETRY_AFTER_MS = 5000;

/**
 * The node's flags, reloaded when a task or a run ends in the node or in a node a queued task runs in (a
 * re-synthesis or re-check resolves flags then, and an action refused while research ran is offered again),
 * with the two actions. An action refused with a 409 is also offered again after `RETRY_AFTER_MS`, since the
 * research it waited for may run in another node. An error loading them shows nothing on the pages (`error`
 * is kept for the review queue).
 */
export function useEvidenceFlags(wsId: string | null | undefined) {
  const res = useResource(`evidence-flags:${wsId ?? ''}`, wsId ? () => evidenceFlagsApi.list(wsId) : null);
  const { reload } = res;
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ flagId: string; message: string; disabled: boolean } | null>(null);
  const flags = Array.isArray(res.data?.flags) ? res.data.flags : [];
  const live = typeof EventSource === 'undefined' || !wsId ? [] : [wsId, ...queuedElsewhere(wsId, flags)];
  useBusEventsOf(live, (e) => {
    // Research state changed: a task ended, or a run ended (a persona panel or flow ranking ends with no
    // task). A 409 ("research is running") may no longer hold, so the button is offered again.
    const ended = e.type === 'task_status' || (e.type === 'run_status' && e.status !== 'running');
    if (!ended) return;
    setActionError(null);
    void reload();
  });
  // Offered again after a delay whatever the events say (`RETRY_AFTER_MS`); the reason stays shown.
  useEffect(() => {
    if (!actionError?.disabled) return;
    const t = setTimeout(() => setActionError((e) => (e?.disabled ? { ...e, disabled: false } : e)), RETRY_AFTER_MS);
    return () => clearTimeout(t);
  }, [actionError]);

  const run = useCallback(
    async (flagId: string, call: () => Promise<unknown>): Promise<boolean> => {
      setBusy(flagId);
      setActionError(null);
      try {
        await call();
        await reload();
        return true;
      } catch (e) {
        const why = disabledReason(e);
        setActionError({ flagId, message: why ?? errMsg(e), disabled: why !== undefined });
        // A 409 may mean the flag is no longer open (acted on elsewhere): the list shows it as it is now.
        if (why !== undefined) void reload();
        return false;
      } finally {
        setBusy(null);
      }
    },
    [reload],
  );

  return {
    flags,
    loading: res.loading,
    error: res.error,
    busy,
    actionError,
    /** The item's flags (any status), newest first. */
    forItem: (itemType: FlaggedItemType, itemId: string) => flags.filter((f) => f.itemType === itemType && f.itemId === itemId),
    /**
     * Items with an open or a queued flag, one entry per item, newest first, with those flags (council round 13,
     * ui/F18: an item whose actions are all in progress stays listed with them until they end).
     */
    flaggedItems: () => {
      const seen = new Map<string, FlagView[]>();
      for (const f of flags) {
        if (f.status !== 'open' && f.status !== 'queued') continue;
        seen.set(f.itemId, [...(seen.get(f.itemId) ?? []), f]);
      }
      return [...seen.values()];
    },
    dismiss: (flagId: string, reason?: string) => (wsId ? run(flagId, () => evidenceFlagsApi.dismiss(wsId, flagId, reason)) : Promise.resolve(false)),
    act: (flagId: string, reason?: string) => (wsId ? run(flagId, () => evidenceFlagsApi.act(wsId, flagId, reason)) : Promise.resolve(false)),
  };
}

export type EvidenceFlagsState = ReturnType<typeof useEvidenceFlags>;
