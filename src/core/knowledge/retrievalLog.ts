/**
 * Retrieval log (design §13, §12 "Upload exposure"). `recordRetrieval` is the one function that
 * logs a knowledge read: the dispatcher calls it for every read tool (KS-4) and prompt assembly for
 * every briefing (`prompt_context`, KS-5). It appends a `retrieval_events` row (query redacted) and
 * emits a `retrieval` bus event that carries only the row id.
 *
 * A run that was shown upload-derived text is upload-exposed: `runIsUploadExposed` is what the
 * export (KS-6) uses to exclude that run's judgments by default. It re-resolves returned ids against
 * current flags, so callers must list in `results` every item whose text the response carried. With each read the
 * read keeps the pieces of text it served (council round 15, direction A2: the label writes and captures behind each
 * caption it showed, each entity name's reference, each step's expected text; `retrieval_pieces`), and the replay judges
 * those, so text replaced after the read is judged as the reader got it (`readIsUploadDerived`). The pieces are the
 * renderer's (`RetrievalEntry.pieces`, council round 16): listed by the code that rendered the text, when it rendered
 * it, and logged as given, never resolved from the result ids here (a prompt read is logged when its run starts).
 */
import type { ModelRef } from '../config/schema.js';
import type { EventBus } from '../events.js';
import type { Store } from '../store/db.js';
import { knowledgeRepos, newId } from '../store/repos.js';
import type { RetrievalEvent, RetrievalResultRef, RetrievalRole, RetrievalTool } from '../types.js';
import { rootOf } from '../workspace/tree.js';
import { piecesUploadDerived, readIsUploadDerived, uniquePieces, type ServedPiece } from './provenance.js';
import { newProvenanceWalk, walkNode, type ProvenanceWalk } from './provenanceWalk.js';
import { redactServed } from './trust.js';

/** Who read: an agent run (a `RunContext` fits) or the user through the API (`role: 'user'`). */
export type RetrievalContext = {
  workspaceId: string;
  agentRunId?: string;
  taskId?: string;
  role: RetrievalRole;
  model?: ModelRef;
  promptVersion?: string;
};

export type RetrievalEntry = {
  tool: RetrievalTool;
  /** The query text (search) or a compact form of the input (other tools). Redacted and capped here. */
  query: string;
  /** `node` | `tree`, or `node:<workspaceId>` when narrowed. */
  scope: string;
  /** Returned items in response order. */
  results: RetrievalResultRef[];
  tokensReturned: number;
  truncated?: boolean;
  relaxed?: boolean;
  latencyMs: number;
  /** The response contained upload-derived text (any hit, line or chunk flagged). */
  uploadDerived: boolean;
  /**
   * The pieces of text the response rendered (labels, captions, entity names, expected text), as its renderer listed
   * them when it rendered them (council round 16, privacy/F10, privacy/F16). Logged exactly; `[]` when it rendered none.
   */
  pieces: readonly ServedPiece[];
};

/** Longest query text stored. */
export const MAX_LOGGED_QUERY_CHARS = 2000;

export function recordRetrieval(
  deps: { store: Store; events?: EventBus },
  ctx: RetrievalContext,
  entry: RetrievalEntry,
  now: Date = new Date(),
): RetrievalEvent {
  const { store } = deps;
  const ev: RetrievalEvent = {
    id: newId('ret'),
    workspaceId: ctx.workspaceId,
    rootWorkspaceId: rootOf(store, ctx.workspaceId),
    role: ctx.role,
    tool: entry.tool,
    query: redactServed(store, ctx.workspaceId, entry.query).slice(0, MAX_LOGGED_QUERY_CHARS),
    scope: entry.scope,
    resultIds: entry.results.map((r) => ({ id: r.id, kind: r.kind })),
    resultCount: entry.results.length,
    tokensReturned: Math.max(0, Math.round(entry.tokensReturned)),
    truncated: entry.truncated ?? false,
    relaxed: entry.relaxed ?? false,
    latencyMs: Math.max(0, Math.round(entry.latencyMs)),
    // The renderer's flag, or a piece it listed that is upload-derived now (council round 17: one net under every renderer).
    uploadDerived: entry.uploadDerived || piecesUploadDerived(store, entry.pieces),
    createdAt: now.toISOString(),
  };
  if (ctx.agentRunId !== undefined) ev.agentRunId = ctx.agentRunId;
  if (ctx.taskId !== undefined) ev.taskId = ctx.taskId;
  if (ctx.model) {
    ev.provider = ctx.model.provider;
    ev.model = ctx.model.model;
  }
  if (ctx.promptVersion !== undefined) ev.promptVersion = ctx.promptVersion;
  // What the read served, by opaque references to the exact pieces its renderer listed (council rounds 15 and 16), with its row.
  const pieces = JSON.stringify(uniquePieces(entry.pieces));
  store.transaction(() => {
    knowledgeRepos(store).retrievalEvents.insert(ev);
    store.db.prepare('INSERT INTO retrieval_pieces (retrieval_event_id, pieces) VALUES (?, ?)').run(ev.id, pieces);
  });
  deps.events?.emit({
    type: 'retrieval',
    workspaceId: ev.workspaceId,
    retrievalEventId: ev.id,
    ...(ev.agentRunId !== undefined ? { agentRunId: ev.agentRunId } : {}),
    ...(ev.taskId !== undefined ? { taskId: ev.taskId } : {}),
  });
  return ev;
}

/**
 * True when the agent run was shown upload-derived text: a logged read flagged at the time, or a
 * read whose returned items are upload-derived NOW (an artifact classified as an upload after the
 * read — the stored flag on the append-only row cannot change, so result ids are re-resolved); or when it read
 * social sites through the owner's own session (`agent_runs.owner_session`, social browsing): what it saw there is
 * the owner's private material, as upload text is.
 * `walk`: the provenance walk this is part of (`itemIsUploadDerived` asks this of the writer of a flow step's expected
 * text, which may have read that flow, or an entity naming it), so a cycle back ends (council round 12, correctness/F25).
 */
export function runIsUploadExposed(store: Store, agentRunId: string, walk: ProvenanceWalk = newProvenanceWalk()): boolean {
  return walkNode(walk, `run:${agentRunId}`, () => runUsedOwnerSession(store, agentRunId) || runReadUploadText(store, agentRunId, walk));
}

function runUsedOwnerSession(store: Store, agentRunId: string): boolean {
  const row = store.db.prepare('SELECT owner_session AS o FROM agent_runs WHERE id = ?').get(agentRunId) as { o: number | null } | undefined;
  return row?.o === 1;
}

function runReadUploadText(store: Store, agentRunId: string, walk: ProvenanceWalk): boolean {
  const rows = store.db
    .prepare(
      `SELECT e.upload_derived AS d, e.result_ids AS r, p.pieces AS p FROM retrieval_events e LEFT JOIN retrieval_pieces p ON p.retrieval_event_id = e.id
       WHERE e.agent_run_id = ? ORDER BY e.rowid`,
    )
    .all(agentRunId) as LoggedRead[];
  if (rows.some((row) => row.d === 1)) return true;
  return rows.some((row) => loggedReadIsUploadDerived(store, row, walk));
}

/** A logged read as stored: its flag at read time, its result ids and the pieces it served (JSON; `null` before migration 51). */
type LoggedRead = { d: number; r: string; p: string | null };

/** Whether logged read `row` exposes its reader now (`readIsUploadDerived` of what it listed and served). */
function loggedReadIsUploadDerived(store: Store, row: LoggedRead, walk: ProvenanceWalk): boolean {
  try {
    const results = (JSON.parse(row.r) as RetrievalResultRef[]).filter((ref) => typeof ref?.id === 'string');
    return readIsUploadDerived(store, results, row.p === null ? undefined : (JSON.parse(row.p) as ServedPiece[]), walk);
  } catch {
    return false; // A malformed row cannot be resolved; its stored flag (0) stands.
  }
}

/**
 * Whether logged read `retrievalEventId` was shown upload-derived text, judged now: its flag at read time, or what it
 * listed and the pieces it served (`readIsUploadDerived`). The export asks this of every retrieval event it writes, a
 * user's read (no run to be exposed) as much as an agent's (council round 17, privacy/F10, gemini/G2).
 */
export function retrievalIsUploadDerived(store: Store, retrievalEventId: string, walk: ProvenanceWalk = newProvenanceWalk()): boolean {
  const row = store.db
    .prepare('SELECT e.upload_derived AS d, e.result_ids AS r, p.pieces AS p FROM retrieval_events e LEFT JOIN retrieval_pieces p ON p.retrieval_event_id = e.id WHERE e.id = ?')
    .get(retrievalEventId) as LoggedRead | undefined;
  return !!row && (row.d === 1 || loggedReadIsUploadDerived(store, row, walk));
}

/**
 * True when task `taskId` is upload-exposed now (KS-6, the export's rule; council round 13, privacy/F1): one of its runs
 * is. A run logs its reads with its own task (`RunContext.taskId`, the task its row names), so no other run can expose
 * it (council round 14, test-value: a second arm for such reads could not be reached). `walk`: the walk this is part of.
 */
export function taskIsUploadExposed(store: Store, taskId: string, walk: ProvenanceWalk = newProvenanceWalk()): boolean {
  return walkNode(walk, `task:${taskId}`, () => {
    const runs = store.db.prepare('SELECT id AS r FROM agent_runs WHERE task_id = ?').all(taskId) as Array<{ r: string }>;
    return runs.some(({ r }) => runIsUploadExposed(store, r, walk));
  });
}
