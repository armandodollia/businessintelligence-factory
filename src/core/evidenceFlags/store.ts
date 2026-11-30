/**
 * Repositories of the evidence-changed flags (migration 32; design 2026-11-26-review-signals-design.md
 * §4, §7), kept out of `store/repos.ts` like the audit's, and the item lookups every part of the module
 * shares: which item a flag names, the Decision that saved it, its text for a near-repeat test.
 */
import { existsSync, readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { flowIdsShownAt } from '../flows/flows.js';
import { flowRepos } from '../flows/repos.js';
import type { Flow } from '../flows/types.js';
import { outputSaveDecision } from '../learning/outcomes.js';
import { versionedAgentMdPath } from '../market/personas.js';
import type { Store } from '../store/db.js';
import { Repo, type TableSpec } from '../store/repos.js';
import { rootOf } from '../workspace/tree.js';
import type { Artifact, Competitor, Decision, Persona, Recommendation, SymptomHypothesis } from '../types.js';
import type { EvidenceFlag, FlaggedItemType, FlagStatus } from './types.js';

const spec = {
  table: 'evidence_flags',
  key: 'id',
  fields: {
    id: 'text', rootWorkspaceId: 'text', workspaceId: 'text', itemType: 'text', itemId: 'text', itemVersion: 'int',
    citedId: 'text', cause: 'text', causeKey: 'text', chain: 'json', replacementId: 'text', action: 'text', status: 'text',
    resolution: 'text', uploadDerived: 'bool', taskId: 'text', pipelineId: 'text', feedbackEventId: 'text', actor: 'text',
    outcomeId: 'text', createdAt: 'text', updatedAt: 'text',
  },
} satisfies TableSpec<EvidenceFlag>;

/**
 * The artifact `id` when it is of business tree `treeRootId`, else `undefined` (council rounds 14 and 15,
 * correctness/F26 = privacy/F26, direction C2): an artifact of another tree is exactly an unknown id to a flag, the sweep
 * and the chain. Asked first, before any other lookup of the id (its bytes, its withheld status, its labels or writers).
 */
export function inTreeArtifact(store: Store, treeRootId: string, id: string): Artifact | undefined {
  const a = store.artifacts.get(id);
  return a && rootOf(store, a.workspaceId) === treeRootId ? a : undefined;
}

const cache = new WeakMap<DatabaseSync, Repo<EvidenceFlag, 'id'>>();

/** The `evidence_flags` repository of a store (one per database connection). */
export function flagRepo(store: Pick<Store, 'db'>): Repo<EvidenceFlag, 'id'> {
  let r = cache.get(store.db);
  if (!r) {
    r = new Repo<EvidenceFlag, 'id'>(store.db, spec);
    cache.set(store.db, r);
  }
  return r;
}

/** The flag already recorded for (item, cited id, cause, cause key), the unique index of migration 32. */
export function existingFlag(store: Store, f: Pick<EvidenceFlag, 'itemId' | 'citedId' | 'cause' | 'causeKey'>): EvidenceFlag | undefined {
  const row = store.db
    .prepare('SELECT id FROM evidence_flags WHERE item_id = ? AND cited_id = ? AND cause = ? AND cause_key = ?')
    .get(f.itemId, f.citedId, f.cause, f.causeKey) as { id: string } | undefined;
  return row ? flagRepo(store).get(row.id) : undefined;
}

/**
 * The flags a node's pages show (newest first): the node's own, and those of every flow the node ranks that another
 * node of its tree saved (`flowIdsShownAt`; a flow is ranked by each node whose subjects it walks). Never a flag of
 * another business tree. `filter` narrows both as `listFlags` does.
 */
export function flagsShownAt(store: Store, workspaceId: string, filter: Omit<FlagFilter, 'workspaceId' | 'rootWorkspaceId'> = {}): EvidenceFlag[] {
  const own = listFlags(store, { ...filter, workspaceId });
  if (filter.itemType !== undefined && filter.itemType !== 'flow') return own;
  const shown = flowIdsShownAt(store, workspaceId);
  const shared = listFlags(store, { ...filter, rootWorkspaceId: rootOf(store, workspaceId), itemType: 'flow' }).filter(
    (f) => f.workspaceId !== workspaceId && shown.has(f.itemId),
  );
  return [...own, ...shared].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
}

/**
 * The flag ids a feedback event names: `flagId` and `flagIds` of its before and after (the "still holds" and
 * re-synthesize events of `actions.ts`). Empty for any other event.
 */
export function flagIdsOfEvent(e: { beforeJson?: unknown; afterJson?: unknown }): string[] {
  const ids = new Set<string>();
  for (const side of [e.beforeJson, e.afterJson]) {
    const v = (side ?? {}) as { flagId?: unknown; flagIds?: unknown };
    if (typeof v.flagId === 'string') ids.add(v.flagId);
    if (Array.isArray(v.flagIds)) for (const id of v.flagIds) if (typeof id === 'string') ids.add(id);
  }
  return [...ids];
}

/** The fields of a flag action's `afterJson` a copy may carry: ids, the action and the status (`actions.ts`). */
const FLAG_EVENT_FIELDS = ['flagId', 'flagIds', 'status', 'action', 'taskId', 'pipelineId', 'researchRunId'] as const;

/**
 * A feedback event on flags as it leaves the app (the training export, the feedback bundle; council round 7,
 * privacy/F17): its feedback fields with the flag id and status only. `beforeJson` holds the whole flag (its cause
 * and chain) and becomes `{flagId, status}`; `afterJson` keeps `FLAG_EVENT_FIELDS`. Any other event is returned as
 * it is.
 */
export function flagEventForExport<E extends { beforeJson?: unknown; afterJson?: unknown }>(e: E): E {
  if (!flagIdsOfEvent(e).length) return e;
  const pick = (v: unknown) => {
    const src = (v ?? {}) as Record<string, unknown>;
    return Object.fromEntries(FLAG_EVENT_FIELDS.filter((k) => src[k] !== undefined).map((k) => [k, src[k]]));
  };
  const before = e.beforeJson as { id?: unknown; status?: unknown } | undefined;
  const out: E = { ...e };
  if (e.beforeJson !== undefined) out.beforeJson = typeof before?.id === 'string' ? { flagId: before.id, status: before.status } : pick(e.beforeJson);
  if (e.afterJson !== undefined) out.afterJson = pick(e.afterJson);
  return out;
}

/** The flags a feedback event acts on (`flagIdsOfEvent`) that exist. */
export function flagsOfEvent(store: Pick<Store, 'db'>, e: { beforeJson?: unknown; afterJson?: unknown }): EvidenceFlag[] {
  const repo = flagRepo(store);
  return flagIdsOfEvent(e).map((id) => repo.get(id)).filter((f): f is EvidenceFlag => !!f);
}

/** Keeps `writers` (run and task ids) as writers of what flag `flagId`'s chain served (migration 45). */
export function recordServedWriters(store: Pick<Store, 'db'>, flagId: string, writers: Iterable<string>): void {
  const insert = store.db.prepare('INSERT OR IGNORE INTO evidence_flag_served_writers (flag_id, writer_id) VALUES (?, ?)');
  for (const w of writers) insert.run(flagId, w);
}

/** The runs and tasks that wrote what flag `flagId`'s chain served when it was served or acted on. */
export function servedWriters(store: Pick<Store, 'db'>, flagId: string): string[] {
  return (store.db.prepare('SELECT writer_id AS w FROM evidence_flag_served_writers WHERE flag_id = ?').all(flagId) as Array<{ w: string }>).map((r) => r.w);
}

/**
 * Whether a flag served upload-derived text (design §8, R20; council rounds 5, 6 and 11, privacy/F10): its stored bit
 * (a sticky "true" shortcut), any id or ref of its chain that the default export leaves out (`excluded`: the export's
 * exclusion, so an upload-derived row, an output of an upload-exposed run or task, or a record citing one; since round
 * 7 an artifact whose served labels such a run wrote is such an output too, `itemIsExposedOutput`), or a writer of what
 * its chain served when it was served or acted on (`servedWriters`) that the exclusion leaves out now. The chain is
 * what the page shows the person in words, so a reason they write about it can quote any of it. The one rule: the
 * sweep asks it of a new flag, and every reader of a flag event checks it again with the exclusion of the moment.
 * An artifact of another tree than the flag's is an unknown id here too (council round 16, privacy/F26, direction C2):
 * the tree check comes before the exclusion is asked, for every link and ref, so a chain stored before C2 that names a
 * foreign upload is answered exactly as one naming an id that was never stored, its stored bit too when only that
 * link can have set it (council round 17, correctness/F26; `keepServedUploadBit` clears it).
 */
export function flagServesUpload(
  store: Store,
  flag: Pick<EvidenceFlag, 'uploadDerived' | 'chain' | 'rootWorkspaceId'> & { id?: string },
  excluded: (id: string) => boolean,
): boolean {
  const foreign = (id: string) => store.artifacts.get(id) !== undefined && inTreeArtifact(store, flag.rootWorkspaceId, id) === undefined;
  const counts = (id: string) => !foreign(id) && excluded(id);
  const ids = flag.chain.flatMap((l) => (l.ref !== undefined ? [l.id, l.ref] : [l.id]));
  const now = ids.some(counts) || (flag.id !== undefined && servedWriters(store, flag.id).some(excluded));
  return now || (flag.uploadDerived && !stickyBitFromForeignOnly(store, ids, foreign, excluded));
}

/**
 * Whether a flag's stored true bit can only have come from a foreign link (council round 17, correctness/F26): a sweep
 * or a page before direction C2 judged a link to another tree's excluded artifact, and nothing of the chain is gone
 * (an artifact pruned since could have set it too, so then the bit stays). Every other source of the bit is judged
 * again now (`flagServesUpload`): the chain's in-tree ids and the writers kept with the flag.
 */
function stickyBitFromForeignOnly(store: Store, ids: readonly string[], foreign: (id: string) => boolean, excluded: (id: string) => boolean): boolean {
  const gone = ids.some((id) => id.startsWith('art_') && store.artifacts.get(id) === undefined);
  return !gone && ids.some((id) => foreign(id) && excluded(id));
}

/**
 * Whether a feedback event on flags is upload-derived: one of its flags served upload-derived text
 * (`flagServesUpload`), whatever item it targets and whatever else it names (design §8, R20).
 */
export const flagEventUploadDerived = (
  store: Store,
  e: { beforeJson?: unknown; afterJson?: unknown },
  excluded: (id: string) => boolean,
): boolean => flagsOfEvent(store, e).some((f) => flagServesUpload(store, f, excluded));

export type FlagFilter = { rootWorkspaceId?: string; workspaceId?: string; status?: FlagStatus; itemType?: FlaggedItemType; itemId?: string; taskId?: string };

/** Flags matching `filter`, newest first. */
export function listFlags(store: Store, filter: FlagFilter = {}): EvidenceFlag[] {
  return flagRepo(store).list(filter).reverse();
}

/** Sets fields of a flag and stamps `updatedAt`. */
export function updateFlag(store: Store, id: string, patch: Partial<Omit<EvidenceFlag, 'id'>>): EvidenceFlag {
  return flagRepo(store).update(id, { ...patch, updatedAt: new Date().toISOString() });
}

const TASK_ENDED: ReadonlySet<string> = new Set(['verified', 'unverified', 'failed']);

/**
 * Opens again those of `flags` that are queued on a task that has not ended while the seeded pipeline that
 * holds it no longer runs (research was stopped, or it failed): nothing will run that task, so the flag is
 * `open`, still linking the task (R17). A task that ended is left to `resolveOnTaskEnd`.
 */
export function reopenStalledFlags(store: Store, flags: EvidenceFlag[]): EvidenceFlag[] {
  const runs = (f: EvidenceFlag): boolean => {
    const task = f.taskId ? store.tasks.get(f.taskId) : undefined;
    if (task && TASK_ENDED.has(task.status)) return true; // not stalled: its end resolves the flag
    // Only a flag's own seeded pipeline says the task will not run (a flag queued without one is left as it is).
    const pipeline = f.pipelineId ? store.pipelines.get(f.pipelineId) : undefined;
    return !f.pipelineId || pipeline?.status === 'running';
  };
  return flags.filter((f) => f.status === 'queued' && !runs(f)).map((f) => updateFlag(store, f.id, { status: 'open' }));
}

// ---------------------------------------------------------------------------
// items

export type FlaggedItem =
  | { type: 'recommendation'; row: Recommendation }
  | { type: 'hypothesis'; row: SymptomHypothesis }
  | { type: 'persona'; row: Persona }
  | { type: 'competitor'; row: Competitor }
  | { type: 'flow'; row: Flow };

/** The item a flag names, or `undefined` when its row is gone. */
export function flaggedItem(store: Store, type: FlaggedItemType, id: string): FlaggedItem | undefined {
  switch (type) {
    case 'recommendation': {
      const row = store.recommendations.get(id);
      return row && { type, row };
    }
    case 'hypothesis': {
      const row = store.symptomHypotheses.get(id);
      return row && { type, row };
    }
    case 'persona': {
      const row = store.personas.get(id);
      return row && { type, row };
    }
    case 'competitor': {
      const row = store.competitors.get(id);
      return row && { type, row };
    }
    case 'flow': {
      const row = flowRepos(store).flows.get(id);
      return row && { type, row };
    }
  }
}

/** The (latest) agent Decision that saved the item: `outputSaveDecision`, and for a flow version its `save_flow` record. */
export function itemSaveDecision(store: Store, type: FlaggedItemType, id: string): Decision | undefined {
  if (type !== 'flow') return outputSaveDecision(store, type, id);
  const flow = flowRepos(store).flows.get(id);
  if (!flow) return undefined;
  return store.decisions
    .list({ workspaceId: flow.workspaceId, kind: 'decision' })
    .filter((d) => {
      const p = d.payload as { tool?: unknown; flowId?: unknown } | null;
      return p?.tool === 'save_flow' && p.flowId === id;
    })
    .at(-1);
}

/**
 * The text of a recommendation or hypothesis (for a near-repeat test, R17), or of a persona's compiled
 * profile at one version (the versioned agent file `save_persona` writes; '' when it is gone).
 */
export function itemText(item: FlaggedItem, personaVersion?: number): string {
  switch (item.type) {
    case 'recommendation':
      return `${item.row.title}\n${item.row.summary}`;
    case 'hypothesis':
      return item.row.hypothesis;
    case 'persona': {
      const path = versionedAgentMdPath(item.row.agentMdPath, personaVersion ?? item.row.version);
      return existsSync(path) ? readFileSync(path, 'utf8') : '';
    }
    default:
      return '';
  }
}
