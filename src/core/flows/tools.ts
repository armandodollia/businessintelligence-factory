/**
 * The worker tools of flow records (design 2026-11-14-flow-records-and-ranking-design.md §8, §9,
 * §12.1, §14): thin handlers over the core functions of this module, for
 * `createToolHandlers({ extraHandlers })`.
 *
 * - `read_flow_catalog`: the tree's flow types with the node's subjects (its own company and usable
 *   competitors, `{ id, name, kind }`, so a save names them by id), or one type's active checklist
 *   items (paged). A page listing subjects is a read of their names (`recordRetrieval`, with each name's piece;
 *   council round 17, correctness/F28).
 * - `save_flow` (`saveFlow`), then the review-answered checks of the flow (`applyReviewChecks`), what a
 *   walkthrough still has to answer and the steps not as expected (`flowFriction`). A confirming save
 *   that fills the version's missing step expectations records a harness Decision `flow_expectations_added`. A replay of a saved call (same run or task, same subject,
 *   type, variant and steps) returns the earlier result with `duplicate: true`; a replayed confirmation of a walk whose
 *   task has ended is refused (`task_ended`) and writes nothing.
 * - `save_flow_checks` (`saveCheckAnswers`) on a flow the caller's task saved, then `applyReviewChecks`.
 * - `save_review_mentions` (`saveReviewMentions`), then `applyReviewChecks` for the current flows of the
 *   subject and each flow type the saved mentions name.
 * - `propose_flow_type`, `propose_checklist` (origin `agent`).
 *
 * `FlowInputError` / `FlowCatalogError` go back to the agent as `{ ok: false, error }` (every handler,
 * `read_flow_catalog` included); any other error
 * propagates to the dispatcher. Every successful save is logged as a `decision` Decision naming the
 * records and the artifacts it rests on (provenance; the Flows page reloads on them). Third-party text
 * in a result (variant names, agent-written definitions) is fenced; the response says
 * `content_trust: "untrusted"`.
 */
import { createHash } from 'node:crypto';
import { factToolEnv, type ExtraToolHandler, type ToolResult } from '../harness/tools/handlers.js';
import { findReplay, findReplays, titleKey } from '../harness/tools/idempotency.js';
import type { ToolInput, ToolName } from '../harness/tools/registry.js';
import type { RunContext } from '../harness/tokens.js';
import { redactIdentitySecrets } from '../identity/identities.js';
import { budgetFor, cursorKey, InvalidCursorError } from '../knowledge/budget.js';
import { companyEntity, lookupEntity } from '../knowledge/entities.js';
import { entityIsUploadOnly, entityNamePiece, type ServedPiece } from '../knowledge/provenance.js';
import { recordRetrieval } from '../knowledge/retrievalLog.js';
import { anyUploadDerived } from '../knowledge/readCommon.js';
import { estimateTokens } from '../knowledge/extract/normalize.js';
import { assemblePage } from '../knowledge/paging.js';
import { scopeFor } from '../knowledge/scope.js';
import { CONTENT_TRUST, fenceEvidence, redactServed, stripFences } from '../knowledge/trust.js';
import type { Store } from '../store/db.js';
import { newId } from '../store/repos.js';
import type { Decision, RetrievalResultRef, Task } from '../types.js';
import { rootOf } from '../workspace/tree.js';
import { BUILTIN_FLOW_TYPES } from './builtinChecklists.js';
import { activeChecklists, builtinCatalog, catalogSeeded, ensureCatalog, FlowCatalogError, flowTypeByKey, flowTypeKey, listFlowTypes, proposeChecklist, proposeFlowType } from './catalog.js';
import { applyReviewChecks, saveCheckAnswers } from './checks.js';
import { flowsSettings } from './config.js';
import { checkedSteps, fillExpectationsOnReplay, FlowInputError, nodeSubjects, replayCanConfirm, resolveSubject, saveFlow, stepsHash, type FlowCtx, type FlowStepInput, type SaveFlowInput } from './flows.js';
import { flowFriction, mismatchLabel } from './friction.js';
import { flowRepos } from './repos.js';
import { saveReviewMentions, type ReviewMentionInput } from './reviews.js';
import { abandonedThrough } from '../research/decisionsInEffect.js';
import type { ChecklistItem, FlowType } from './types.js';

type Deps = Parameters<ExtraToolHandler>[2];

/** Smallest response budget of `read_flow_catalog` (tokens): a header and at least one item. */
export const FLOW_CATALOG_FLOOR_TOKENS = 200;

const BUILTIN_KEYS: ReadonlySet<string> = new Set(BUILTIN_FLOW_TYPES.map((t) => t.key));

/** Most subjects `read_flow_catalog` lists (the page header holds identity only, bounded). */
export const MAX_CATALOG_SUBJECTS = 40;
/** A subject name in that list is cut to this many characters. */
const SUBJECT_NAME_MAX = 120;
const boundedName = (s: string) => (s.length > SUBJECT_NAME_MAX ? `${s.slice(0, SUBJECT_NAME_MAX - 1)}…` : s);

const ok = (data: unknown): ToolResult => ({ ok: true, data });
const fail = (error: string): ToolResult => ({ ok: false, error });

/** Runs `fn`; a validation refusal of the flow module is returned to the agent, anything else propagates. */
async function refusing(fn: () => ToolResult | Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof FlowInputError || e instanceof FlowCatalogError) return fail(e.message);
    throw e;
  }
}

/** The run's task, when it belongs to the caller's workspace. */
function ownTask(store: Store, ctx: RunContext): Task | undefined {
  const task = ctx.taskId ? store.tasks.get(ctx.taskId) : undefined;
  return task && task.workspaceId === ctx.workspaceId ? task : undefined;
}

function flowCtxOf(ctx: RunContext, task: Task | undefined): FlowCtx {
  return {
    workspaceId: ctx.workspaceId,
    agentRunId: ctx.agentRunId,
    ...(task ? { taskId: task.id, taskRound: task.round, runId: task.runId } : {}),
  };
}

/** Logs the tool call (identity secrets redacted, as the dispatcher's own Decisions); refs gain the task. */
function record(deps: Deps, ctx: RunContext, payload: unknown, refs: string[], kind: Decision['kind'] = 'decision'): Decision {
  const decision: Decision = {
    id: newId('dec'),
    workspaceId: ctx.workspaceId,
    agentRunId: ctx.agentRunId,
    role: ctx.role,
    model: ctx.model,
    kind,
    payload: redactIdentitySecrets(deps.store, ctx.workspaceId, payload),
    refs: [...new Set([...refs, ...(ctx.taskId ? [ctx.taskId] : [])])],
    promptVersion: ctx.promptVersion,
    createdAt: new Date().toISOString(),
  };
  deps.store.decisions.insert(decision);
  return decision;
}

const emit = (deps: Deps, decision: Decision | undefined) => {
  if (decision) deps.events.emit({ type: 'decision', workspaceId: decision.workspaceId, decision });
};

/** Agent-written text: the tree's identity secrets redacted, fence sequences removed, trimmed. */
const cleanText = (store: Store, workspaceId: string, s: string): string => stripFences(redactServed(store, workspaceId, s)).trim();

/** The tree's flow type named by a tool input: its id, or its key (merges resolved). */
function flowTypeNamed(store: Store, workspaceId: string, name: string): FlowType | undefined {
  const byId = flowRepos(store).flowTypes.get(name);
  if (byId && byId.rootWorkspaceId === rootOf(store, workspaceId)) return flowTypeByKey(store, workspaceId, byId.key);
  return flowTypeByKey(store, workspaceId, name);
}

const unknownType = (name: string) => `unknown flow type '${name}': read_flow_catalog without flow_type lists this business's flow types`;

// ---------------------------------------------------------------------------
// read_flow_catalog

/** One flow type as listed: an agent-written name and definition are third-party-like text (fenced definition). */
function typeLine(store: Store, workspaceId: string, t: FlowType): Record<string, unknown> {
  if (BUILTIN_KEYS.has(t.key)) return { key: t.key, name: t.name, definition: t.definition, status: t.status };
  return {
    key: t.key,
    name: cleanText(store, workspaceId, t.name),
    definition: fenceEvidence(t.id, redactServed(store, workspaceId, t.definition)),
    status: t.status,
  };
}

const readFlowCatalog: ExtraToolHandler = (ctx, raw, deps, opts) => refusing(() => readFlowCatalogPage(ctx, raw, deps, opts.readOnly === true));

type CatalogItem = { checklist: 'general' | 'specific'; item: ChecklistItem };

/**
 * One page of the catalog. A read-only run (`ToolCallOptions.readOnly`: a plant run) writes nothing: the company
 * entity is looked up, never made, and a tree whose catalog was never seeded is read as the built-in catalog
 * (`builtinCatalog`), the lines a seeded one shows.
 */
function readFlowCatalogPage(ctx: RunContext, raw: unknown, deps: Deps, readOnly: boolean): ToolResult {
  const input = raw as ToolInput<'read_flow_catalog'>;
  const { store, config } = deps;
  const virtual = readOnly && !catalogSeeded(store, ctx.workspaceId) ? builtinCatalog() : undefined;
  if (!virtual) ensureCatalog(store, ctx.workspaceId);
  const root = rootOf(store, ctx.workspaceId);
  let header: Record<string, unknown> = {};
  let itemsKey = 'flow_types';
  let values: Array<Record<string, unknown>>;
  let typeKey: string | null = null;
  /** The subjects' names served (council round 17, correctness/F28): logged as a read with their pieces. */
  let served: { results: RetrievalResultRef[]; pieces: ServedPiece[]; uploadDerived: boolean } | undefined;
  if (input.flow_type === undefined) {
    // The node's subjects, by id: a worker naming its own company "Acme Inc." instead of "Acme" would
    // otherwise create another entity whose flows never rank. The company entity is made on first use.
    if (!readOnly) companyEntity(store, scopeFor(store, ctx.workspaceId), ctx.workspaceId, { agentRunId: ctx.agentRunId });
    const subjects = nodeSubjects(store, ctx.workspaceId).slice(0, MAX_CATALOG_SUBJECTS);
    const shown = subjects.map((e) => ({ e, upload: entityIsUploadOnly(store, e.id), piece: entityNamePiece(store, e.id, e.name) }));
    header = {
      subjects: shown.map(({ e, upload }) => ({ id: e.id, name: boundedName(cleanText(store, ctx.workspaceId, e.name)), kind: e.kind, ...(upload ? { upload: true } : {}) })),
    };
    served = { results: subjects.map((e) => ({ id: e.id, kind: 'entity' })), pieces: shown.map((x) => x.piece), uploadDerived: shown.some((x) => x.upload) };
    values = virtual
      ? virtual.types.map((t) => ({ ...t }))
      : listFlowTypes(store, ctx.workspaceId)
          .filter((t) => t.status !== 'merged')
          .map((t) => typeLine(store, ctx.workspaceId, t));
  } else {
    let items: CatalogItem[];
    if (virtual) {
      const type = virtual.types.find((t) => t.key === flowTypeKey(input.flow_type!));
      if (!type) return fail(unknownType(input.flow_type));
      typeKey = type.key;
      header = { flow_type: type.key, name: type.name, status: type.status };
      const general = virtual.checklists() ?? [];
      const specific = virtual.checklists(type.key);
      items = [...general.map((item) => ({ checklist: 'general' as const, item })), ...(specific ?? []).map((item) => ({ checklist: 'specific' as const, item }))];
    } else {
      const type = flowTypeNamed(store, ctx.workspaceId, input.flow_type);
      if (!type || type.status === 'rejected') return fail(unknownType(input.flow_type));
      typeKey = type.key;
      const { general, specific } = activeChecklists(store, ctx.workspaceId, type.id);
      const { name, status } = typeLine(store, ctx.workspaceId, type);
      header = { flow_type: type.key, name, status };
      items = [...general.items.map((item) => ({ checklist: 'general' as const, item })), ...(specific?.items ?? []).map((item) => ({ checklist: 'specific' as const, item }))];
    }
    itemsKey = 'items';
    values = items.map(({ checklist, item: i }) => ({
      checklist,
      key: i.key,
      question: i.question,
      kind: i.kind,
      ...(i.options ? { options: i.options } : {}),
      answered_by: i.answeredBy,
    }));
  }
  const budget = Math.max(FLOW_CATALOG_FLOOR_TOKENS, budgetFor(config, ctx.role, ctx.model.provider, 'expand', input.max_tokens));
  try {
    const page = assemblePage({
      key: cursorKey(['read_flow_catalog', root, typeKey]),
      cursor: input.cursor,
      budget,
      itemsKey,
      header,
      headerRefs: [],
      headerUpload: false,
      items: values.map((value) => ({ value, refs: [], upload: false })),
    });
    if (served?.results.length) {
      recordRetrieval({ store, events: deps.events }, ctx, {
        tool: 'read_flow_catalog', query: 'flow catalog subjects', scope: 'node', ...served, tokensReturned: page.data.tokens as number, latencyMs: 0,
      });
    }
    return ok(page.data);
  } catch (e) {
    if (e instanceof InvalidCursorError) return fail(e.message);
    throw e;
  }
}

// ---------------------------------------------------------------------------
// save_flow

type SaveFlowPayload = {
  tool: 'save_flow';
  flowId: string;
  subjectEntityId: string;
  flowTypeId: string;
  /** Replay identity of the call as sent: `titleKey(variant)` and `stepsHash` of its steps. */
  variantKey: string;
  stepsHash: string;
  result: Record<string, unknown>;
  /**
   * The screenshot of each step of the call that has one, with the step's seq (review signals: an
   * evidence flag pairs a confirming re-walk's screenshots with the version's steps by seq). Records
   * saved before it have only the refs, in step order.
   */
  stepArtifacts?: Array<{ seq: number; artifactId: string }>;
  /**
   * A retry's replayed call, recorded again because the record it replays is of an attempt the task's requeue
   * abandoned (council round 12, correctness/F2): that record's id. Its `stepArtifacts` are the retry's.
   */
  replayOf?: string;
};

/** The screenshot of each step that has one, with its seq (`SaveFlowPayload.stepArtifacts`). */
const stepArtifactsOf = (steps: FlowStepInput[]): Array<{ seq: number; artifactId: string }> =>
  steps.flatMap((s, i) => (s.artifactId ? [{ seq: i + 1, artifactId: s.artifactId }] : []));

const coreSteps = (steps: ToolInput<'save_flow'>['steps']): FlowStepInput[] =>
  steps.map((s) => ({
    action: s.action,
    observation: s.observation,
    ...(s.asked !== undefined ? { asked: s.asked } : {}),
    ...(s.error !== undefined ? { error: s.error } : {}),
    ...(s.artifact_id !== undefined ? { artifactId: s.artifact_id } : {}),
    ...(s.page_url !== undefined ? { pageUrl: s.page_url } : {}),
    ...(s.expected !== undefined ? { expected: s.expected } : {}),
    ...(s.expectation !== undefined ? { expectation: s.expectation } : {}),
    ...(s.mismatch !== undefined ? { mismatch: s.mismatch } : {}),
  }));

/**
 * Whether saved call `p` is what a call with `relation` would do now, so the call can be answered by it (council rounds
 * 13 and 14, correctness/F24): the same relation, still valid now. An explicit `confirms` X matches a confirmation of X
 * while X is current, and `replaces` X a new version replacing X (not superseded) while X is still current; without one, a new flow or
 * an implicit confirmation (same steps) matches while that version is current (a call now would confirm that one),
 * and a replacement never does (a call without a relation never replaces). Anything else is processed as a new save,
 * with the current-target checks and refusals of `saveFlow`.
 */
function sameRelation(store: Store, p: SaveFlowPayload, relation: ToolInput<'save_flow'>['relation']): boolean {
  const done = p.result.relation;
  const r = flowRepos(store);
  const isCurrent = (id: string | undefined) => {
    const f = id ? r.flows.get(id) : undefined;
    return !!f && f.lifecycle === 'current' && f.status !== 'superseded';
  };
  if (relation && typeof relation === 'object') {
    if ('confirms' in relation) return done === 'confirmed' && p.flowId === relation.confirms && isCurrent(p.flowId);
    const candidate = r.flows.get(p.flowId);
    // Never a superseded candidate (council round 17, gemini/G3): the call is then saved again.
    return done === 'replaced' && !!candidate && candidate.status !== 'superseded' && candidate.replacesId === relation.replaces && isCurrent(relation.replaces);
  }
  return done !== 'replaced' && isCurrent(p.flowId);
}

/**
 * The earlier saved call this one replays (same run or task, subject, type, variant and steps, and the same relation
 * to the same version: `sameRelation`), if any: the latest such record. `abandoned`: it was recorded before the task's
 * last requeue (council round 12, correctness/F2), so it is not what the task did any more and the replay is recorded
 * again.
 */
function savedReplay(
  store: Store, ctx: RunContext, input: ToolInput<'save_flow'>, variantKey: string, hash: string,
): { payload: SaveFlowPayload; id: string; abandoned: boolean } | undefined {
  let subjectId: string | undefined;
  try {
    subjectId = lookupEntity(store, scopeFor(store, ctx.workspaceId), input.subject)?.id;
  } catch {
    return undefined; // not resolvable here: the save itself says why
  }
  const type = flowTypeByKey(store, ctx.workspaceId, input.flow_type_key);
  if (!subjectId || !type) return undefined;
  const latest = findReplays(store, ctx, 'save_flow', 'task', (p) =>
    p.subjectEntityId === subjectId && p.flowTypeId === type.id && p.variantKey === variantKey && p.stepsHash === hash &&
    sameRelation(store, p as SaveFlowPayload, input.relation),
  ).at(-1);
  if (!latest) return undefined;
  const abandoned = !!ctx.taskId && latest.rowid <= abandonedThrough(store, ctx.taskId);
  return { payload: latest.decision.payload as SaveFlowPayload, id: latest.decision.id, abandoned };
}

/** Steps of a flow version not as expected, as `save_flow` returns them to the walk of `taskId` (review signals design §5.2). */
const frictionOf = (store: Store, flowId: string, taskId: string | undefined) =>
  flowFriction(store, flowId, taskId).points.map((p) => ({ step: p.seq, expectation: p.expectation, mismatch: p.mismatch, words: mismatchLabel(p.mismatch) }));

const saveFlowHandler: ExtraToolHandler = (ctx, raw, deps) =>
  refusing(() => {
    const input = raw as ToolInput<'save_flow'>;
    const { store } = deps;
    const task = ownTask(store, ctx);
    const steps = coreSteps(input.steps);
    const variantKey = titleKey(input.variant);
    const hash = stepsHash(steps);
    // A replay is checked as a new call is (spec §5.1: expected text needs how it held, and so on).
    const checked = checkedSteps(store, ctx.workspaceId, steps);

    const replayed = savedReplay(store, ctx, input, variantKey, hash);
    if (replayed) {
      const replay = replayed.payload;
      const flow = flowRepos(store).flows.get(replay.flowId);
      const confirmed = replay.result.relation === 'confirmed' ? { primary: input.primary === true } : undefined;
      // A confirmation is answered only when this attempt can have one in place (council rounds 13 to 15,
      // correctness/F24): a straggler run of a walk whose task has ended is refused before anything is written.
      if (confirmed && !replayCanConfirm(store, flowCtxOf(ctx, task), flow!)) {
        return ok({
          saved: false, reason: 'task_ended', duplicate: true, flow: { id: replay.flowId },
          next: 'Nothing was saved: the task of this walk has ended, so its walk confirms nothing.',
        });
      }
      // Re-sent by its own task in a later round: the flow is re-submitted in that round (superseded tracking).
      if (flow && task && flow.taskId === task.id && flow.status !== 'superseded' && flow.taskRound !== task.round) {
        flowRepos(store).flows.update(flow.id, { taskRound: task.round });
      }
      // Sent again with the expectations the first call lacked: they fill the version's missing ones, and the fill and
      // its Decision are one transaction (a fill is never kept without the Decision that records it). A confirmation
      // the walk lost to a requeue is staged again.
      const { added, filled, again } = store.transaction(() => {
        const added = fillExpectationsOnReplay(store, flowCtxOf(ctx, task), replay.flowId, checked, confirmed);
        // The retry after a requeue: its call is what the task did now, with its own screenshots (council round 12, F2).
        const stepArtifacts = stepArtifactsOf(steps);
        const again = replayed.abandoned
          ? record(deps, ctx, { ...replay, stepArtifacts, replayOf: replayed.id }, [replay.flowId, ...stepArtifacts.map((s) => s.artifactId)])
          : undefined;
        const filled = added.length
          ? record(deps, ctx, { tool: 'harness', event: 'flow_expectations_added', flowId: replay.flowId, steps: added }, [replay.flowId])
          : undefined;
        return { added, filled, again };
      });
      emit(deps, again);
      emit(deps, filled);
      // The friction as the flow has it now (the first call's result is from before this fill).
      const { friction: _then, ...result } = replay.result;
      const friction = frictionOf(store, replay.flowId, task?.id);
      return ok({ ...result, ...(friction.length ? { friction } : {}), duplicate: true, ...(added.length ? { expectations_added: added } : {}) });
    }

    const core: SaveFlowInput = {
      subject: input.subject,
      flowTypeKey: input.flow_type_key,
      variant: input.variant,
      primary: input.primary,
      name: input.name,
      goal: input.goal,
      reachedGoal: input.reached_goal,
      steps,
      ...(input.entry_url !== undefined ? { entryUrl: input.entry_url } : {}),
      ...(input.stop_reason !== undefined ? { stopReason: input.stop_reason } : {}),
      ...(input.notable !== undefined ? { notable: input.notable } : {}),
      ...(input.relation !== undefined ? { relation: input.relation } : {}),
    };
    const settings = flowsSettings(deps.config);
    const out = store.transaction(() => {
      const r = saveFlow(store, flowCtxOf(ctx, task), core);
      if (!r.saved) {
        const existing = r.existing.map((e) => ({
          id: e.id,
          variant: fenceEvidence(e.id, redactServed(store, ctx.workspaceId, e.variant)),
          version: e.version,
          steps: e.steps,
          same_steps: e.sameSteps,
        }));
        return {
          data: {
            saved: false,
            reason: 'exists',
            existing,
            content_trust: CONTENT_TRUST,
            next:
              'Nothing was saved. This subject already has a current flow of this type and variant with other steps. Call ' +
              'save_flow again with relation {"replaces": "<id>"} if that variant changed, {"confirms": "<id>"} if it is the ' +
              'same, or another variant name if this is a different way through the flow.',
          },
          decision: undefined,
        };
      }
      const flow = r.flow;
      applyReviewChecks(store, ctx.workspaceId, flow.id, settings);
      const unanswered = saveCheckAnswers(store, ctx.workspaceId, flow.id, []).missing;
      // Steps not as expected (review signals design §5.2): the walkthrough prompt has the worker cite them in the checks they bear on.
      const friction = frictionOf(store, flow.id, task?.id);
      const data = {
        saved: true,
        relation: r.relation,
        flow: { id: flow.id, version: flow.version, lifecycle: flow.lifecycle, status: flow.status },
        unanswered,
        ...(friction.length ? { friction } : {}),
      };
      const stepArtifacts = stepArtifactsOf(steps);
      const payload: SaveFlowPayload = {
        tool: 'save_flow', flowId: flow.id, subjectEntityId: flow.subjectEntityId, flowTypeId: flow.flowTypeId, variantKey, stepsHash: hash, result: data,
        stepArtifacts,
      };
      const artifacts = stepArtifacts.map((s) => s.artifactId);
      const decision = record(deps, ctx, payload, [flow.id, ...artifacts]);
      // A confirming walk that filled the version's missing expectations (an annotation, not a new version).
      const filled = r.relation === 'confirmed' && r.expectationsAdded
        ? record(deps, ctx, { tool: 'harness', event: 'flow_expectations_added', flowId: flow.id, steps: r.expectationsAdded }, [flow.id])
        : undefined;
      return { data, decision, filled };
    });
    emit(deps, out.decision);
    emit(deps, out.filled);
    // "exists" lists the current flows' variant names (other tasks' records): a read of them (council round 17, F28).
    const listed = (out.data as { existing?: Array<{ id: string }> }).existing;
    if (listed?.length) {
      const results = listed.map((e) => ({ id: e.id, kind: 'flow' }));
      recordRetrieval({ store, events: deps.events }, ctx, {
        tool: 'save_flow', query: 'save_flow: current flows of this variant', scope: 'node', results, pieces: [],
        tokensReturned: estimateTokens(JSON.stringify(out.data)), latencyMs: 0, uploadDerived: anyUploadDerived(store, results),
      });
    }
    return ok(out.data);
  });

// ---------------------------------------------------------------------------
// save_flow_checks

const saveFlowChecksHandler: ExtraToolHandler = (ctx, raw, deps) =>
  refusing(() => {
    const input = raw as ToolInput<'save_flow_checks'>;
    const { store } = deps;
    const task = ownTask(store, ctx);
    if (!task) return fail('save_flow_checks needs a task: this run has no task in this workspace');
    const flow = flowRepos(store).flows.get(input.flow_id);
    // The same refusal for an unknown id, another tree's flow and another task's flow.
    if (!flow || flow.rootWorkspaceId !== rootOf(store, ctx.workspaceId) || flow.taskId !== task.id) {
      return fail(`flow '${input.flow_id}' was not saved by this task: answer the checks of the flows your task saved`);
    }
    const settings = flowsSettings(deps.config);
    const out = store.transaction(() => {
      const r = saveCheckAnswers(store, ctx.workspaceId, flow.id, input.answers);
      // A walkthrough answer replaces the stored row of a 'both' item: re-apply the reviews to it.
      applyReviewChecks(store, ctx.workspaceId, flow.id, settings);
      const data = { saved: r.saved, unanswered: r.missing };
      const decision = record(deps, ctx, { tool: 'save_flow_checks', flowId: flow.id, answers: input.answers, saved: r.saved }, [flow.id]);
      return { data, decision };
    });
    emit(deps, out.decision);
    return ok(out.data);
  });

// ---------------------------------------------------------------------------
// save_review_mentions

const saveReviewMentionsHandler: ExtraToolHandler = (ctx, raw, deps) =>
  refusing(async () => {
    const input = raw as ToolInput<'save_review_mentions'>;
    const { store } = deps;
    const task = ownTask(store, ctx);
    const flowCtx = flowCtxOf(ctx, task);
    const mentions: ReviewMentionInput[] = input.mentions.map((m) => ({
      sourceType: m.source_type,
      artifactId: m.artifact_id,
      quote: m.quote,
      polarity: m.polarity,
      ...(m.source_url !== undefined ? { sourceUrl: m.source_url } : {}),
      ...(m.published_at !== undefined ? { publishedAt: m.published_at } : {}),
      ...(m.rating !== undefined ? { rating: m.rating } : {}),
      ...(m.flow_type_key !== undefined ? { flowTypeKey: m.flow_type_key } : {}),
      ...(m.check_key !== undefined ? { checkKey: m.check_key } : {}),
      ...(m.confidence !== undefined ? { confidence: m.confidence } : {}),
    }));
    const env = factToolEnv(deps, (c, kind, payload, refs) => record(deps, c, payload, refs, kind));
    const result = await saveReviewMentions(env, flowCtx, input.subject, mentions);

    const out = store.transaction(() => {
      const subject = resolveSubject(store, scopeFor(store, ctx.workspaceId), input.subject, flowCtx);
      if (result.saved > 0) {
        // The review-answered checks of the subject's current flows of each type the accepted mentions name.
        const rejected = new Set(result.rejected.map((r) => r.index));
        const typeIds = new Set<string>();
        mentions.forEach((m, i) => {
          if (rejected.has(i) || m.flowTypeKey === undefined) return;
          const type = flowTypeByKey(store, ctx.workspaceId, m.flowTypeKey);
          if (type) typeIds.add(type.id);
        });
        const settings = flowsSettings(deps.config);
        for (const flowTypeId of typeIds) {
          const current = flowRepos(store)
            .flows.list({ rootWorkspaceId: subject.rootWorkspaceId, subjectEntityId: subject.id, flowTypeId, lifecycle: 'current' })
            .filter((f) => f.status !== 'superseded');
          for (const f of current) applyReviewChecks(store, ctx.workspaceId, f.id, settings);
        }
      }
      // Provenance: only the stored copies of mentions that were saved or were duplicates of stored ones.
      const rejected = new Set(result.rejected.map((r) => r.index));
      return record(
        deps,
        ctx,
        { tool: 'save_review_mentions', subjectEntityId: subject.id, saved: result.saved, duplicates: result.duplicates, rejected: result.rejected.length },
        [subject.id, ...mentions.flatMap((m, i) => (rejected.has(i) ? [] : [m.artifactId]))],
      );
    });
    emit(deps, out);
    return ok(result);
  });

// ---------------------------------------------------------------------------
// propose_flow_type, propose_checklist

const proposeFlowTypeHandler: ExtraToolHandler = (ctx, raw, deps) =>
  refusing(() => {
    const input = raw as ToolInput<'propose_flow_type'>;
    const { store } = deps;
    const out = store.transaction(() => {
      const r = proposeFlowType(store, ctx.workspaceId, {
        key: input.key,
        name: cleanText(store, ctx.workspaceId, input.name),
        definition: cleanText(store, ctx.workspaceId, input.definition),
        agentRunId: ctx.agentRunId,
      });
      const t = r.flowType;
      const decision = r.created
        ? record(deps, ctx, { tool: 'propose_flow_type', flowTypeId: t.id, key: t.key, name: t.name, definition: t.definition }, [t.id])
        : undefined;
      return { r, decision };
    });
    emit(deps, out.decision);
    const t = out.r.flowType;
    const note =
      t.status === 'rejected'
        ? 'the user rejected this flow type: use another type'
        : !out.r.created
          ? t.status === 'proposed'
            ? 'already proposed; waiting for the user'
            : 'already in the catalog: use this key'
          : 'proposed; it takes part in rankings once the user accepts it. Flows can be saved with it meanwhile.';
    return ok({ key: t.key, status: t.status, created: out.r.created, note });
  });

type ChecklistPayload = { tool: 'propose_checklist'; checklistId: string; flowTypeId: string; fingerprint: string };

const proposeChecklistHandler: ExtraToolHandler = (ctx, raw, deps) =>
  refusing(() => {
    const input = raw as ToolInput<'propose_checklist'>;
    const { store } = deps;
    const type = flowTypeNamed(store, ctx.workspaceId, input.flow_type);
    if (!type || type.status === 'rejected') return fail(unknownType(input.flow_type));
    const clean = (s: string) => cleanText(store, ctx.workspaceId, s);
    const items: ChecklistItem[] = input.items.map((i) => ({
      key: i.key.trim(),
      question: clean(i.question),
      kind: i.kind,
      ...(i.options !== undefined ? { options: i.options.map(clean) } : {}),
      ...(i.pass !== undefined ? { pass: i.pass } : {}),
      weight: i.weight ?? 1,
      scored: i.scored,
      answeredBy: i.answered_by,
      ...(i.source !== undefined ? { source: clean(i.source) } : {}),
    }));
    const fingerprint = createHash('sha256').update(JSON.stringify({ coverage: input.coverage, items })).digest('hex');
    const replay = findReplay(store, ctx, 'propose_checklist', 'task', (p) => p.flowTypeId === type.id && p.fingerprint === fingerprint);
    if (replay) {
      const earlier = flowRepos(store).checklists.get((replay.payload as ChecklistPayload).checklistId);
      if (earlier) return ok({ checklistId: earlier.id, version: earlier.version, status: earlier.status, duplicate: true });
    }
    const out = store.transaction(() => {
      const c = proposeChecklist(store, ctx.workspaceId, { flowTypeId: type.id, coverage: input.coverage, items, origin: 'agent' });
      const payload: ChecklistPayload = { tool: 'propose_checklist', checklistId: c.id, flowTypeId: type.id, fingerprint };
      return { c, decision: record(deps, ctx, payload, [c.id, type.id]) };
    });
    emit(deps, out.decision);
    return ok({ checklistId: out.c.id, version: out.c.version, status: out.c.status, flow_type: type.key });
  });

/** The flow record worker tools, for `createToolHandlers({ extraHandlers })`. */
export function flowToolHandlers(): Partial<Record<ToolName, ExtraToolHandler>> {
  return {
    read_flow_catalog: readFlowCatalog,
    save_flow: saveFlowHandler,
    save_flow_checks: saveFlowChecksHandler,
    save_review_mentions: saveReviewMentionsHandler,
    propose_flow_type: proposeFlowTypeHandler,
    propose_checklist: proposeChecklistHandler,
  };
}
