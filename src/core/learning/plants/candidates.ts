/**
 * Which outputs can carry a plant, and which ones a batch plants (design 2026-11-26-review-signals-design.md
 * §3.1, §3.5).
 *
 * A candidate is a (task, item, field, mutator) whose mutation applies, where:
 * - the task is `verified`, is no experiment arm task, and its final review is a valid passing review (a
 *   single reviewer's `submit_review` at or above the pass threshold from a finished run, or a council
 *   round that passed);
 * - the item is a current output of the task, verified and not excluded (a finding or a flow version with
 *   lifecycle `current`, a finding not excluded from synthesis by the user; a recommendation or a persona
 *   not superseded);
 * - the task type is not private (`PRIVATE_TASK_TYPES`), and neither the task nor the item is withheld
 *   research, upload-derived or upload-exposed (`LessonPrivacy.blocked`, ruling R8);
 * - a persona is a segment persona (stakeholder personas are out, R8);
 * - the item, field and mutator were not planted before (a `skipped` plant may be tried again).
 *
 * The pick: tasks most recently reviewed first; round-robin over item types, then over mutators within an
 * item type, both starting at a place the seed sets, so a week covers several. A batch plants an item at
 * most once while another item is left.
 */
import { createHash } from 'node:crypto';
import { councilFor } from '../../council/settings.js';
import { councilReviewOf } from '../../council/store.js';
import { flowSteps } from '../../flows/flows.js';
import { flowRepos } from '../../flows/repos.js';
import type { Flow } from '../../flows/types.js';
import type { ResearchDeps } from '../../research/deps.js';
import { currentOutputIds, isOutputUsable, taskOutputs } from '../../research/outputs.js';
import { PRIVATE_TASK_TYPES } from '../../research/phases.js';
import { loopSettings, reviewSlice } from '../../research/reviewLoop.js';
import type { Store } from '../../store/db.js';
import { knowledgeRepos } from '../../store/repos.js';
import type { Decision, Finding, Persona, Recommendation, Task } from '../../types.js';
import { treeWorkspaceIds } from '../../evidence/synthesis.js';
import { rootOf } from '../../workspace/tree.js';
import { LessonPrivacy } from '../lessons/privacy.js';
import { taskLastReviewDecision } from '../outcomes.js';
import { isExperimentTask } from '../runTags.js';
import { MUTATOR_FIELD, mutate, seedHash, type MutatorContext } from './mutators.js';
import { profileField, stepObservationField } from './overlay.js';
import { plantedBefore } from './store.js';
import type { Mutator, OutputOverlay, Plant, PlantItemType } from './types.js';

/**
 * A plant to make: the task replayed, the overlay, the mutator and what it chose (`variant`), its seed, and a hash of
 * the planted field's value (`fieldSha256`).
 */
export type PlantCandidate = { task: Task; overlay: OutputOverlay; mutator: Mutator; variant?: string; seed: string; fieldSha256: string };

/** The task's final review when it passed (a single reviewer's valid `submit_review`, or a council round that passed). */
export function passingReview(deps: Pick<ResearchDeps, 'store' | 'config'>, task: Task): { decision: Decision; council: boolean } | undefined {
  if (task.status !== 'verified' || isExperimentTask(deps.store, task.id)) return undefined;
  const decision = taskLastReviewDecision(deps.store, task);
  if (!decision) return undefined;
  const council = councilReviewOf(decision);
  if (council) return council.pass && council.failed === undefined ? { decision, council: true } : undefined;
  const p = (decision.payload ?? {}) as { tool?: unknown; score?: unknown };
  if (p.tool !== 'submit_review' || typeof p.score !== 'number') return undefined;
  if (deps.store.agentRuns.get(decision.agentRunId)?.status !== 'done') return undefined;
  return p.score >= loopSettings(task.type, deps.config).passThreshold ? { decision, council: false } : undefined;
}

/** The pass threshold a plant review of the task is judged by: the council stage's pass score, else the loop's. */
export function passThresholdOf(deps: Pick<ResearchDeps, 'config'>, task: Pick<Task, 'type'>): number {
  return councilFor(deps.config, task.type)?.passScore ?? loopSettings(task.type, deps.config).passThreshold;
}

type Field = { itemType: PlantItemType; itemId: string; field: string; value: string | string[] };

/** An output a plant can change, with its row. */
type PlantableOutput =
  | { type: 'finding'; row: Finding }
  | { type: 'recommendation'; row: Recommendation }
  | { type: 'flow'; row: Flow }
  | { type: 'persona'; row: Persona };

/** The fields of one output a plant can change, with their values now. */
function outputFields(store: Store, o: PlantableOutput): Field[] {
  const field = (name: string, value: string | string[]): Field => ({ itemType: o.type, itemId: o.row.id, field: name, value });
  switch (o.type) {
    case 'finding':
      return [field('claim', o.row.claim), field('subject', o.row.subject), field('evidence', o.row.evidence)];
    case 'recommendation':
      return [field('summary', o.row.summary), field('title', o.row.title), field('findingIds', o.row.findingIds)];
    case 'flow':
      return flowSteps(store, o.row.id).flatMap((s) => (s.observation ? [field(stepObservationField(s.seq), s.observation)] : []));
    case 'persona':
      return Object.entries(o.row.profile).flatMap(([k, v]) => [field(profileField(k, 'value'), v.value), field(profileField(k, 'evidence'), v.evidence)]);
  }
}

/** A hash of a planted field's value (`Plant.fieldSha256`). */
export const fieldSha256 = (value: string | string[]): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** The output a plant names as it is now, or `undefined` when it is gone. */
function plantableOutput(store: Store, itemType: PlantItemType, itemId: string): PlantableOutput | undefined {
  switch (itemType) {
    case 'finding': {
      const row = store.findings.get(itemId);
      return row && { type: itemType, row };
    }
    case 'recommendation': {
      const row = store.recommendations.get(itemId);
      return row && { type: itemType, row };
    }
    case 'flow': {
      const row = flowRepos(store).flows.get(itemId);
      return row && { type: itemType, row };
    }
    case 'persona': {
      const row = store.personas.get(itemId);
      return row && { type: itemType, row };
    }
  }
}

/**
 * Why the task's planted outputs are not candidates, else `undefined` (the module doc): the task is of a private type,
 * is withheld research, upload-derived or upload-exposed (`LessonPrivacy.blocked`), or is not verified with a valid
 * passing final review (`passingReview`, which also leaves out experiment arms).
 */
function taskBlock(deps: Pick<ResearchDeps, 'store' | 'config'>, task: Task, privacy: LessonPrivacy): string | undefined {
  if (PRIVATE_TASK_TYPES.has(task.type)) return 'the task is of a private type';
  if (privacy.blocked(task.id)) return 'the task is upload-derived or exposed, or withheld';
  return passingReview(deps, task) ? undefined : 'the task is no longer verified with a passing review';
}

/**
 * Why the output is not a candidate of its task, else `undefined` (the module doc): not a current output of the task
 * (`current`), not verified, excluded by the user, withheld research, upload-derived or upload-exposed
 * (`LessonPrivacy.blocked`, the export's exclusion), a finding or flow version that is not `current`, a stakeholder
 * persona.
 */
function outputBlock(current: ReadonlySet<string>, privacy: LessonPrivacy, o: PlantableOutput): string | undefined {
  const row: { id: string; status?: string; includeOverride?: boolean | undefined } = o.row;
  if (!current.has(row.id)) return 'the output is not a current output of its task';
  if (row.status !== 'verified') return 'the output is not verified';
  if (row.includeOverride === false || (o.type === 'finding' && o.row.includeInSynthesis === false)) return 'the output is excluded by the user';
  if (privacy.blocked(row.id) || (o.type === 'finding' && o.row.uploadDerived)) return 'the output is upload-derived or exposed, or withheld';
  if (o.type === 'finding' && (o.row.lifecycle ?? 'current') !== 'current') return 'the finding is not the current version';
  if (o.type === 'flow' && o.row.lifecycle !== 'current') return 'the flow is not the current version';
  if (o.type === 'persona' && (o.row.kind ?? 'segment') !== 'segment') return 'the persona is not a segment persona';
  return undefined;
}

/** The outputs of `task` of `itemTypes` that are candidates (`outputBlock`). */
function eligibleOutputs(store: Store, task: Task, privacy: LessonPrivacy, itemTypes: ReadonlySet<PlantItemType>): PlantableOutput[] {
  const outputs = taskOutputs(store, task);
  const current = currentOutputIds(store, task, outputs);
  const all: PlantableOutput[] = [
    ...outputs.findings.map((row) => ({ type: 'finding' as const, row })),
    ...outputs.recommendations.map((row) => ({ type: 'recommendation' as const, row })),
    ...outputs.flows.map((row) => ({ type: 'flow' as const, row })),
    ...outputs.personas.map((row) => ({ type: 'persona' as const, row })),
  ];
  return all.filter((o) => itemTypes.has(o.type) && outputBlock(current, privacy, o) === undefined);
}

/**
 * Why a plant must not run now, else `undefined` (council rounds 9 to 11, correctness/F23 = privacy/F19): the
 * candidate predicate the selection used, run again on the store as it is now (the task, `taskBlock`; the output,
 * `outputBlock`, privacy by the export's exclusion), the output as it was planted (the item is still there, saved
 * by the same task, with the same value of the planted field: `fieldSha256`, when the plant has one), and the whole
 * stored overlay (`overlayBlock`: a name or id it brings in is still one the selection would offer). Asked before the
 * plant, when each of its runs has a worker slot, and by the prompt-change replay before each arm of a plant case, so
 * a plant never replays a review of something else, of an output that became upload-derived, exposed or excluded
 * since it was picked, or with a name or citation that did.
 */
export function plantStillEligible(
  deps: Pick<ResearchDeps, 'store' | 'config'>,
  plant: Pick<Plant, 'itemType' | 'itemId' | 'field' | 'taskId' | 'fieldSha256' | 'mutator' | 'after'>,
): string | undefined {
  const { store } = deps;
  const task = store.tasks.get(plant.taskId);
  if (!task) return 'the planted task is gone';
  const output = plantableOutput(store, plant.itemType, plant.itemId);
  if (!output) return 'the planted output is gone';
  if (output.row.taskId !== plant.taskId) return 'the planted output was saved again by another task since it was planted';
  const privacy = new LessonPrivacy(store);
  const block = taskBlock(deps, task, privacy) ?? outputBlock(currentOutputIds(store, task), privacy, output);
  if (block) return `the planted output is no longer a plant candidate: ${block}`;
  if (plant.fieldSha256 !== undefined) {
    const now = outputFields(store, output).find((f) => f.field === plant.field);
    if (!now || fieldSha256(now.value) !== plant.fieldSha256) return 'the planted field changed since it was planted';
  }
  const overlay = overlayBlock(deps, task, privacy, plant);
  return overlay ? `the planted overlay is no longer valid: ${overlay}` : undefined;
}

/**
 * Why the overlay of `plant` brings in a name or id the selection would not offer now, else `undefined` (council round
 * 11, correctness/F23 = privacy/F19): a `wrong_subject` replacement name that is no longer a public subject of the
 * tree or of the review slice (`mutatorContext`), a `wrong_citation` id no longer in the review slice. Every other
 * mutator takes its new text from the field or a fixed bank, so its overlay brings in nothing to check.
 */
function overlayBlock(deps: Pick<ResearchDeps, 'store' | 'config'>, task: Task, privacy: LessonPrivacy, plant: Pick<Plant, 'itemType' | 'mutator' | 'after'>): string | undefined {
  const kind = MUTATOR_FIELD[plant.mutator];
  if (kind !== 'subject' && kind !== 'ids') return undefined;
  const ctx = mutatorContext(deps, task, privacy);
  if (kind === 'subject') return ctx.otherSubjects.includes(plant.after.trim()) ? undefined : 'its replacement name is no longer a public subject of the tree';
  const pool = plant.itemType === 'recommendation' ? ctx.sliceFindingIds : ctx.sliceArtifactIds;
  return pool.includes(plant.after) ? undefined : 'its citation is no longer in the review slice';
}

/**
 * What a mutator may use for a plant of `task` (`MutatorContext`): the public subject names of the tree
 * (`treeSubjects`, given when a batch has them already) and of the task's review slice, and the slice's ids.
 */
function mutatorContext(deps: Pick<ResearchDeps, 'store' | 'config'>, task: Task, privacy: LessonPrivacy, tree?: string[]): MutatorContext {
  const slice = reviewSlice(deps, task);
  const sliceFindingIds = [...slice.ids].filter((id) => id.startsWith('fnd_') && deps.store.findings.get(id) !== undefined);
  return {
    otherSubjects: names([...(tree ?? treeSubjects(deps, task.workspaceId, privacy)), ...sliceSubjects(deps, sliceFindingIds, privacy)]),
    sliceArtifactIds: [...slice.artifactIds],
    sliceFindingIds,
  };
}

/**
 * Public subject names of the tree for `wrong_subject` (council rounds 7 and 8, privacy/F16): its company and
 * competitor entities and its competitors, each only when the export's exclusion lets it out (`LessonPrivacy.blocked`,
 * the one test of "public" for a name: an entity is blocked when only upload-derived or exposed records attest it,
 * when nothing does, or when it is withheld). A competitor row is left out when it is not usable (not verified), it or
 * its task is blocked, or its entity is. The other source is the reviewer's own slice (`sliceSubjects`), so a plant
 * never puts in a name the normal reviewer could not have read.
 */
function treeSubjects(deps: Pick<ResearchDeps, 'store'>, workspaceId: string, privacy: LessonPrivacy): string[] {
  const { store } = deps;
  const root = rootOf(store, workspaceId);
  const publicEntity = (id: string | undefined) => id === undefined || !privacy.blocked(id);
  const entities = knowledgeRepos(store)
    .entities.list({ rootWorkspaceId: root })
    .filter((e) => !e.mergedIntoId && (e.kind === 'company' || e.kind === 'competitor') && publicEntity(e.id))
    .map((e) => e.name);
  const competitors = treeWorkspaceIds(store, workspaceId).flatMap((ws) =>
    store.competitors
      .list({ workspaceId: ws })
      .filter((c) => isOutputUsable(c) && !privacy.blocked(c.id) && !privacy.blocked(c.taskId) && publicEntity(c.entityId))
      .map((c) => c.name),
  );
  return names([...entities, ...competitors]);
}

/** Subjects of the findings in the task's review slice the reviewer reads (none blocked: upload-derived, exposed or withheld). */
function sliceSubjects(deps: Pick<ResearchDeps, 'store'>, findingIds: string[], privacy: LessonPrivacy): string[] {
  return names(findingIds.map((id) => deps.store.findings.get(id)).filter((f) => f !== undefined && !privacy.blocked(f.id)).map((f) => f!.subject));
}

const names = (xs: string[]) => [...new Set(xs.map((n) => n.trim()).filter(Boolean))];

/** Rotates `xs` to start at a place the seed sets. */
const rotate = <T>(xs: readonly T[], seed: string, salt: string): T[] => {
  if (!xs.length) return [];
  const k = seedHash(`${seed}\u0000${salt}`) % xs.length;
  return [...xs.slice(k), ...xs.slice(0, k)];
};

/**
 * Up to `n` plants for the business tree of `rootWorkspaceId` (see the module doc). `taskIds` limits the
 * tasks (they must still be candidates). Deterministic for a seed and a store state.
 */
export function plantCandidates(
  deps: Pick<ResearchDeps, 'store' | 'config'>,
  rootWorkspaceId: string,
  opts: { seed: string; n: number; itemTypes: PlantItemType[]; mutators: Mutator[]; taskIds?: string[] },
): PlantCandidate[] {
  const { store } = deps;
  if (opts.n <= 0) return [];
  const privacy = new LessonPrivacy(store);
  const wanted = opts.taskIds ? new Set(opts.taskIds) : undefined;
  const tasks = treeWorkspaceIds(store, rootWorkspaceId)
    .flatMap((ws) => store.tasks.list({ workspaceId: ws, status: 'verified' }))
    .filter((t) => (!wanted || wanted.has(t.id)) && taskBlock(deps, t, privacy) === undefined)
    .map((t) => ({ task: t, at: passingReview(deps, t)!.decision.createdAt }))
    .sort((a, b) => b.at.localeCompare(a.at) || a.task.id.localeCompare(b.task.id))
    .map((x) => x.task);

  const itemTypes = new Set(opts.itemTypes);
  const subjects = new Map<string, string[]>();
  // Every applicable plant, most recently reviewed task first, grouped by item type and mutator.
  const pool = new Map<string, PlantCandidate[]>();
  const key = (it: PlantItemType, m: Mutator) => `${it}\u0000${m}`;
  for (const task of tasks) {
    const fields = eligibleOutputs(store, task, privacy, itemTypes).flatMap((o) => outputFields(store, o));
    if (!fields.length) continue;
    const tree = subjects.get(task.workspaceId) ?? subjects.set(task.workspaceId, treeSubjects(deps, task.workspaceId, privacy)).get(task.workspaceId)!;
    const ctx = mutatorContext(deps, task, privacy, tree);
    for (const f of fields) {
      for (const m of opts.mutators) {
        if (MUTATOR_FIELD[m] === undefined || plantedBefore(store, f.itemId, f.field, m)) continue;
        const seed = `${opts.seed}:${f.itemId}:${f.field}:${m}`;
        const r = mutate(m, f.itemType, f.field, f.value, seed, ctx);
        if (!r) continue;
        const c: PlantCandidate = {
          task, mutator: m, seed, fieldSha256: fieldSha256(f.value), overlay: { itemType: f.itemType, itemId: f.itemId, field: f.field, before: r.before, after: r.after },
          ...(r.variant !== undefined ? { variant: r.variant } : {}),
        };
        pool.set(key(f.itemType, m), [...(pool.get(key(f.itemType, m)) ?? []), c]);
      }
    }
  }

  const types = rotate(opts.itemTypes.filter((t) => [...pool.keys()].some((k) => k.startsWith(`${t}\u0000`))), opts.seed, 'types');
  const mutatorOrder = new Map(types.map((t) => [t, rotate(opts.mutators, opts.seed, `mutators:${t}`)]));
  const next = new Map(types.map((t) => [t, 0]));
  const picked: PlantCandidate[] = [];
  const usedItems = new Set<string>();
  const taken = new Set<PlantCandidate>();
  /** The first candidate of (type, mutator) not taken, preferring an item not planted in this batch. */
  const take = (t: PlantItemType, m: Mutator): PlantCandidate | undefined => {
    const list = (pool.get(key(t, m)) ?? []).filter((c) => !taken.has(c));
    return list.find((c) => !usedItems.has(c.overlay.itemId)) ?? list[0];
  };
  while (picked.length < opts.n) {
    let progressed = false;
    for (const t of types) {
      if (picked.length >= opts.n) break;
      const order = mutatorOrder.get(t)!;
      for (let i = 0; i < order.length; i++) {
        const at = (next.get(t)! + i) % order.length;
        const c = take(t, order[at]!);
        if (!c) continue;
        next.set(t, at + 1);
        taken.add(c);
        usedItems.add(c.overlay.itemId);
        picked.push(c);
        progressed = true;
        break;
      }
    }
    if (!progressed) break;
  }
  return picked;
}
