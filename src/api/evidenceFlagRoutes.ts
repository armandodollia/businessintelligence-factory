/**
 * Evidence-changed flag routes (design 2026-11-26-review-signals-design.md §4.6). Mounted by `createApp`
 * before the `/api/*` 404 fallback; `workspace` resolves an id or throws the app's 404 error.
 *
 * - `GET /api/workspaces/:id/evidence-flags?status=&itemType=&itemId=`: the node's flags, and those of the
 *   flows its ranking shows that another node of the tree saved (`flagsShownAt`), newest first,
 *   each with its chain (every link with the served label of its id; a link to private research is
 *   withheld; serving it keeps on the flag that it served upload-derived text, `servedChains`) and, when one is queued or was, its task's status and what the task saved.
 * - `POST …/evidence-flags/:flagId/dismiss {reason?}`: "still holds" (200 with the flag).
 * - `POST …/evidence-flags/:flagId/resynthesize {reason?}`: queues the flag's action; 202 with the
 *   pipeline and the task, 409 while research runs on the node (or the flag is not open).
 *
 * Tree-checked like every route under a node: a flag of another business tree answers exactly like an
 * unknown one (404). The actor is `config.user.id`, never the request body.
 */
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { BifConfig } from '../core/config/schema.js';
import { dismissFlag, FlagActionError, resynthesizeFlag } from '../core/evidenceFlags/actions.js';
import { servedChains } from '../core/evidenceFlags/chain.js';
import { flagRepo, flagsShownAt } from '../core/evidenceFlags/store.js';
import { FLAG_STATUSES, FLAGGED_ITEM_TYPES, type EvidenceFlag } from '../core/evidenceFlags/types.js';
import { actorOf } from '../core/feedback/events.js';
import { flowRepos } from '../core/flows/repos.js';
import type { ResearchDeps } from '../core/research/deps.js';
import { PipelineBusyError } from '../core/research/lock.js';
import type { Store } from '../core/store/db.js';
import type { Workspace } from '../core/types.js';
import { sameTree } from '../core/workspace/tree.js';

const query = z.object({
  status: z.enum(FLAG_STATUSES).optional(),
  itemType: z.enum(FLAGGED_ITEM_TYPES).optional(),
  itemId: z.string().min(1).optional(),
});
const actionBody = z.object({ reason: z.string().max(2000).optional() });

export function mountEvidenceFlagRoutes(app: Hono, deps: { store: Store; config: BifConfig; research: ResearchDeps }, workspace: (id: string) => Workspace): void {
  const { store, config, research } = deps;
  const base = '/api/workspaces/:id/evidence-flags';

  /** A flag of the caller's business tree, or `undefined` (unknown and other-tree flags alike). */
  const flagOf = (c: Context): EvidenceFlag | undefined => {
    const from = workspace(c.req.param('id')!).id;
    const flag = flagRepo(store).get(c.req.param('flagId')!);
    return flag && sameTree(store, from, flag.workspaceId) ? flag : undefined;
  };
  const notFound = (c: Context) => c.json({ error: `evidence flag '${c.req.param('flagId')}' not found` }, 404);
  const reasonOf = async (c: Context): Promise<string | undefined> => {
    let raw: unknown = {};
    try {
      raw = await c.req.json();
    } catch {
      raw = {};
    }
    const r = actionBody.safeParse(raw ?? {});
    return r.success ? r.data.reason?.trim() || undefined : undefined;
  };

  /**
   * A flag as served: its chain with labels, and its task's state (with its research run and the node it runs
   * in: a re-check runs in the fact's node) and what the task saved.
   */
  const served = (wsId: string, flags: EvidenceFlag[]) =>
    servedChains(store, wsId, flags).map(({ flag: f, chain }) => {
      const task = f.taskId ? store.tasks.get(f.taskId) : undefined;
      return {
        ...f,
        chain,
        ...(task ? { task: { id: task.id, status: task.status, saved: savedBy(store, f, task.id), runId: task.runId, workspaceId: task.workspaceId } } : {}),
      };
    });

  app.get(base, (c) => {
    const id = workspace(c.req.param('id')).id;
    const q = query.safeParse(c.req.query());
    if (!q.success) return c.json({ error: q.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') }, 400);
    // The node's flags and those of the flows its ranking shows (saved by another node of the tree).
    const flags = flagsShownAt(store, id, q.data);
    return c.json({ flags: served(id, flags) });
  });

  app.post(`${base}/:flagId/dismiss`, async (c) => {
    const flag = flagOf(c);
    if (!flag) return notFound(c);
    const reason = await reasonOf(c);
    try {
      const done = dismissFlag(store, flag.id, { actor: actorOf(config), ...(reason ? { reason } : {}) });
      return c.json({ flag: served(c.req.param('id'), [done])[0] });
    } catch (e) {
      if (e instanceof FlagActionError) return c.json({ error: e.message }, e.status);
      throw e;
    }
  });

  app.post(`${base}/:flagId/resynthesize`, async (c) => {
    const flag = flagOf(c);
    if (!flag) return notFound(c);
    const reason = await reasonOf(c);
    try {
      const { pipelineId, taskId } = resynthesizeFlag(research, flag.id, { actor: actorOf(config), ...(reason ? { reason } : {}) });
      return c.json({ pipelineId, taskId }, 202);
    } catch (e) {
      if (e instanceof FlagActionError) return c.json({ error: e.message }, e.status);
      if (e instanceof PipelineBusyError) return c.json({ error: 'research is running for this part of the business; try again when it has finished' }, 409);
      throw e;
    }
  });
}

/** Ids of what the flag's task saved for its item and still counts (not superseded): a recommendation or hypothesis, a newer flow version. */
function savedBy(store: Store, f: EvidenceFlag, taskId: string): string[] {
  switch (f.itemType) {
    case 'recommendation':
      return store.recommendations.list({ taskId }).filter((r) => r.status !== 'superseded').map((r) => r.id);
    case 'hypothesis':
      return store.symptomHypotheses.list({ taskId }).filter((h) => h.status !== 'superseded').map((h) => h.id);
    case 'flow': {
      const flow = flowRepos(store).flows.get(f.itemId);
      if (!flow) return [];
      return flowRepos(store)
        .flows.list({ lineageId: flow.lineageId, taskId })
        .filter((x) => x.id !== flow.id && x.status !== 'superseded') // as the other item types (round 17, gemini/G4)
        .map((x) => x.id);
    }
    default:
      return [];
  }
}
