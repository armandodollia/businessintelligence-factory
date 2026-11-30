/**
 * Prompt-context reads (design §12 "Upload exposure", §13; KS-4 design-thread ruling): store text an
 * agent run is SHOWN in its assembled prompt (the reviewer's knowledge context today, KS-5 briefings
 * next) is a read like any tool call. Its `retrieval_events` row (`tool: 'prompt_context'`) is written
 * once the run id exists and BEFORE the run starts — never after — so a crash mid-run cannot lose
 * the row that makes the run upload-exposed.
 *
 * Seam: `AgentRequest.promptReads` (research/deps.ts) → `RunOptions.beforeStart` (supervisor) →
 * `recordPromptReads`. KS-5 builds its briefing, passes the briefing's `PromptRead` with the request,
 * and gets the same guarantee.
 *
 * A `PromptRead` is complete when its prompt is built (council round 16, privacy/F16): its results, upload flag and
 * the pieces its builder rendered (an entity name's `enr_` reference, the label records of a page address, a step's
 * expected text) are resolved then and logged as they are when the run starts, after it waited for budget or a worker
 * slot. Nothing here resolves an id again, so a rename or a new caption while the run waits does not change the read.
 */
import type { EventBus } from '../events.js';
import type { RunContext } from '../harness/tokens.js';
import type { Store } from '../store/db.js';
import type { Persona, Recommendation, RetrievalEvent, RetrievalResultRef } from '../types.js';
import { estimateTokens } from './extract/normalize.js';
import { itemIsUploadDerived } from './provenance.js';
import { recordRetrieval, type RetrievalEntry } from './retrievalLog.js';

/** One prompt section that carries store text: what `recordRetrieval` needs except the tool and latency. */
export type PromptRead = Omit<RetrievalEntry, 'tool' | 'latencyMs'> & { latencyMs?: number };

/** Logs every prompt read of a run that is about to start (called from `RunOptions.beforeStart`). */
export function recordPromptReads(
  deps: { store: Store; events?: EventBus },
  ctx: RunContext,
  reads: readonly PromptRead[],
): RetrievalEvent[] {
  return reads.map((r) =>
    recordRetrieval(
      deps,
      {
        workspaceId: ctx.workspaceId,
        agentRunId: ctx.agentRunId,
        ...(ctx.taskId !== undefined ? { taskId: ctx.taskId } : {}),
        role: ctx.role,
        model: ctx.model,
        promptVersion: ctx.promptVersion,
      },
      { ...r, tool: 'prompt_context', latencyMs: r.latencyMs ?? 0 },
    ),
  );
}

/**
 * The prompt read of a run whose prompt carries the text of one store item (`carried`: that text as shown, or a
 * rewrite of it): a read of the item, flagged upload-derived when the item is. Logged before the run starts, so
 * an item that rests on an upload makes the run upload-exposed and what it wrote stays out of the default export
 * (knowledge store §12).
 */
function itemRead(store: Store, item: RetrievalResultRef, query: string, carried: string): PromptRead {
  // The item's own text (a recommendation's, a persona's profile): no label, name or expected text of another record.
  return { query, scope: 'node', results: [item], pieces: [], tokensReturned: estimateTokens(carried), uploadDerived: itemIsUploadDerived(store, item.id) };
}

/** `itemRead` of a recommendation whose text the prompt carries. */
export function recommendationRead(store: Store, rec: Pick<Recommendation, 'id'>, query: string, carried: string): PromptRead {
  return itemRead(store, { id: rec.id, kind: 'record' }, query, carried);
}

/** `itemRead` of a persona whose agent.md (compiled from its profile) is the run's system prompt. */
export function personaRead(store: Store, persona: Pick<Persona, 'id'>, query: string, carried: string): PromptRead {
  return itemRead(store, { id: persona.id, kind: 'persona' }, query, carried);
}
