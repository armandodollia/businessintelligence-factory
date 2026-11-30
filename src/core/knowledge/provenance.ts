/**
 * Upload provenance of any item, resolved from the CURRENT materialized flags (design §12).
 *
 * Artifacts, chunks and findings carry `upload_derived` (kept by the migration-18 triggers and the
 * backfill, never reset). Records without a flag column are resolved through their evidence, so a
 * late classification (an artifact listed as an upload after the record was saved) is seen at
 * check time:
 * - fact observation → its fact, or any artifact it cites;
 * - competitor, symptom, unit proposal → `evidence` (artifact or finding ids);
 * - symptom hypothesis → `evidence` (finding or artifact ids);
 * - persona → every profile field's `evidence`;
 * - recommendation → `findingIds`.
 * - flow records (no stored flag, flow design §8.4): a flow version → its steps' screenshots, and
 *   expected text whose writing run or task is upload-exposed now (`flowExpectationsUploadDerived`: upload-derived at
 *   read time and at export time alike); a review
 *   mention → its stored copy (and chunk); a persona verdict → its two flows; a rank snapshot → its flows.
 * - entity → `entityIsUploadOnly` (KS-3, below); entity merge suggestion → either of its entities.
 * - evidence-changed flag (`evf_`) → its chain and the writers it served (`flagServesUpload`, the export's exclusion).
 * Cards are not resolvable here (KS-4 lists the facts, records and entities a card was built from in
 * `result_ids`). Unknown ids are not upload-derived.
 *
 * Text this branch serves is judged by who wrote it, by the export's own rule (`itemIsExcluded`), at read and export
 * time alike (review signals council rounds 11 to 14, the one upload predicate): a flow version whose expected text an
 * upload-exposed run or task wrote is upload-derived; an artifact whose served labels one wrote is that task's output
 * (`artifactLabelWriters`), and serving it exposes the reader (`servedIsUploadDerived`); an entity name is upload-only
 * when no reference the export keeps attests it. So a reader shown such text is upload-exposed when its writer is
 * classified later, and what the reader wrote leaves the default export. Being shown another output of an exposed task
 * (a finding, a recommendation) still exposes no one: only citing it does (`itemIsExposedOutput`, the export's bound).
 * A read records the pieces it served (council round 15, direction A2): the label writes behind each artifact's labels,
 * each capture whose caption it showed, each entity name's reference, each step's expected text. The code that renders a
 * piece of text lists its piece with it (`artifactLabelPieces`, `capturePiece`, `entityNamePiece`, `expectedPiece`;
 * council round 16), and the read logs exactly those. The retrieval replay judges those
 * (`readIsUploadDerived`), so a caption replaced or an entity renamed after the read is judged as the reader got it; a
 * read logged before keeps the current labels and names.
 */
import { artifactLabelSources, artifactLabelWriters, labelSourceWriters } from '../evidence/artifacts.js';
import { flagRepo, flagServesUpload } from '../evidenceFlags/store.js';
import { flowRepos } from '../flows/repos.js';
import type { Store } from '../store/db.js';
import { knowledgeRepos, newId } from '../store/repos.js';
import type { Entity, RetrievalResultRef } from '../types.js';
import { descendants, scopeOf } from '../workspace/tree.js';
import { entityNameKey, survivorOf } from './entityKeys.js';
import { newProvenanceWalk, walkNode, type ProvenanceWalk } from './provenanceWalk.js';
import { runIsUploadExposed, taskIsUploadExposed } from './retrievalLog.js';
import { factUsableSql, flowUsableSql, outputUsableSql, sourceUsableSql } from './usable.js';

const flag = (store: Store, table: 'artifacts' | 'chunks' | 'findings', id: string): boolean | undefined => {
  const row = store.db.prepare(`SELECT upload_derived AS d FROM ${table} WHERE id = ?`).get(id) as { d: number } | undefined;
  return row ? row.d === 1 : undefined;
};

/** Ids an item without its own flag rests on; `undefined` when `id` is not such a record. (Exported for KS-2's `explainUploadDerived`.) */
export function evidenceOf(store: Store, id: string): string[] | undefined {
  const obs = knowledgeRepos(store).factObservations.get(id);
  if (obs) return [obs.findingId, ...obs.evidence];
  const c = store.competitors.get(id);
  if (c) return c.evidence;
  const s = store.symptoms.get(id);
  if (s) return s.evidence;
  const h = store.symptomHypotheses.get(id);
  if (h) return h.evidence;
  const p = store.personas.get(id);
  if (p) return Object.values(p.profile ?? {}).flatMap((f) => (Array.isArray(f?.evidence) ? f.evidence : []));
  const r = store.recommendations.get(id);
  if (r) return r.findingIds;
  const u = store.unitProposals.get(id);
  if (u) return u.evidence;
  return flowRecordEvidence(store, id);
}

/**
 * A flow version whose steps hold expected text an upload-exposed run or task wrote (review signals §8): judged now,
 * from who wrote each step's text (`flow_steps.expected_run_id`, `expected_task_id`, migration 44; council round 11,
 * privacy/F1), so a writer classified after the save counts; the stored bit of rows written before migration 44 is a
 * sticky shortcut. This is the one rule of read and export time (the export asks `itemIsUploadDerived`; council rounds
 * 13 and 14). `walk`: the walk this is part of (the writer may have read this flow).
 */
function flowExpectationsUploadDerived(store: Store, flowId: string, walk: ProvenanceWalk): boolean {
  if (store.db.prepare('SELECT 1 FROM flow_steps WHERE flow_id = ? AND expected_upload_derived = 1 LIMIT 1').get(flowId) !== undefined) return true;
  const writers = store.db
    .prepare('SELECT DISTINCT expected_run_id AS run, expected_task_id AS task FROM flow_steps WHERE flow_id = ? AND expected IS NOT NULL')
    .all(flowId) as Array<{ run: string | null; task: string | null }>;
  return writers.some((w) => (w.run !== null && runIsUploadExposed(store, w.run, walk)) || (w.task !== null && taskIsUploadExposed(store, w.task, walk)));
}

/** `evidenceOf` of a flow record (by id prefix: `flw_`, `rvm_`, `fvd_`, `frs_`); `undefined` for anything else. */
function flowRecordEvidence(store: Store, id: string): string[] | undefined {
  const r = flowRepos(store);
  if (id.startsWith('flw_')) {
    if (!r.flows.get(id)) return undefined;
    return r.flowSteps.list({ flowId: id }).flatMap((s) => (s.artifactId ? [s.artifactId] : []));
  }
  if (id.startsWith('rvm_')) {
    const m = r.reviewMentions.get(id);
    return m ? [m.artifactId, ...(m.chunkId ? [m.chunkId] : [])] : undefined;
  }
  if (id.startsWith('fvd_')) {
    const v = r.flowVerdicts.get(id);
    return v ? [v.flowAId, v.flowBId] : undefined;
  }
  if (id.startsWith('frs_')) return r.rankSnapshots.get(id)?.ranking.map((x) => x.flowId);
  return undefined;
}

/**
 * Whether item `id` is upload-derived now (see module doc). Cycle-safe: one walk (`provenanceWalk.ts`) is shared by
 * every step below, through runs and entity references too (council round 12, correctness/F25), and its answer is
 * reachability of a direct upload, whatever order the walk meets records in (council round 13, test-value/F56).
 */
export function itemIsUploadDerived(store: Store, id: string, walk: ProvenanceWalk = newProvenanceWalk()): boolean {
  return walkNode(walk, `item:${id}`, () => {
    const own = flag(store, 'artifacts', id) ?? flag(store, 'findings', id);
    if (own !== undefined) return own;
    if (id.startsWith('flw_') && flowExpectationsUploadDerived(store, id, walk)) return true;
    // An evidence-changed flag (a prompt read lists it with the reason shown about it; council round 17, privacy/F10):
    // upload-derived when its chain serves text the export leaves out (`flagServesUpload`), judged in this walk.
    const evidenceFlag = id.startsWith('evf_') ? flagRepo(store).get(id) : undefined;
    if (evidenceFlag) return flagServesUpload(store, evidenceFlag, (x) => itemIsExcluded(store, x, walk));
    const chunk = store.db.prepare('SELECT upload_derived AS d, artifact_id AS a FROM chunks WHERE id = ?').get(id) as
      | { d: number; a: string }
      | undefined;
    if (chunk) return chunk.d === 1 || flag(store, 'artifacts', chunk.a) === true;
    const evidence = evidenceOf(store, id);
    if (evidence) return evidence.some((e) => itemIsUploadDerived(store, e, walk));
    // KS-3: entity ids (their names) and merge suggestions resolve through the entity rule.
    return entityUploadStatus(store, id, undefined, walk) ?? suggestionUploadStatus(store, id, walk) ?? false;
  });
}

/** Whether writer `id` (a task id, else a run id) is upload-exposed now. */
function writerIsExposed(store: Store, id: string, walk: ProvenanceWalk): boolean {
  return store.tasks.get(id) ? taskIsUploadExposed(store, id, walk) : runIsUploadExposed(store, id, walk);
}

/** The task whose output record `id` is (the export's outputs: what a task saved, and its fact observations), if any. */
function outputTask(store: Store, id: string): string | undefined {
  switch (id.slice(0, id.indexOf('_'))) {
    case 'fnd':
      return store.findings.get(id)?.taskId;
    case 'rec':
      return store.recommendations.get(id)?.taskId;
    case 'per':
      return store.personas.get(id)?.taskId;
    case 'cmp':
      return store.competitors.get(id)?.taskId;
    case 'hyp':
      return store.symptomHypotheses.get(id)?.taskId;
    case 'flw':
      return flowRepos(store).flows.get(id)?.taskId;
    case 'rvm':
      return flowRepos(store).reviewMentions.get(id)?.taskId;
    case 'obs':
      return knowledgeRepos(store).factObservations.get(id)?.taskId;
    default:
      return undefined;
  }
}

/**
 * Whether record `id` is an output of an upload-exposed task, or cites one along its citation edges (KS-6, the
 * export's bound; wave-2 ruling): what it rests on (`evidenceOf`), a finding's evidence, and `replaces`, forward only (a
 * later version of a fact inherits from the version it replaces, never the other way; Opus finding 1). Being shown such
 * an output never counts; only citing it does. Part of the provenance walk (`walk`), like the rest of the rule.
 */
export function itemIsExposedOutput(store: Store, id: string, walk: ProvenanceWalk = newProvenanceWalk()): boolean {
  return walkNode(walk, `out:${id}`, () => {
    // An artifact whose row serves a label an exposed run or task wrote is that task's output (council rounds 7 and 8,
    // privacy/F10); a later capture of the same bytes whose labels the row does not serve leaves it as it is.
    if (store.artifacts.get(id)) return artifactLabelWriters(store, id).some((w) => writerIsExposed(store, w, walk));
    const task = outputTask(store, id);
    if (task && taskIsUploadExposed(store, task, walk)) return true;
    const finding = store.findings.get(id);
    const edges = [...(evidenceOf(store, id) ?? []), ...(finding?.evidence ?? []), ...(finding?.replacesId ? [finding.replacesId] : [])];
    return edges.some((e) => itemIsExposedOutput(store, e, walk));
  });
}

/**
 * Whether serving item `id` exposes the reader now (the read path's one question: what a response lists in its
 * retrieval results, and what it marks as resting on an upload): `id` is upload-derived, or it is an artifact the
 * export leaves out (`itemIsExcluded`: its labels' writer is upload-exposed; council round 14, direction A,
 * privacy/F10), whose labels are served with it. Any other output of an exposed task is served without exposing (the
 * export's bound).
 */
export function servedIsUploadDerived(store: Store, id: string, walk: ProvenanceWalk = newProvenanceWalk()): boolean {
  return itemIsUploadDerived(store, id, walk) || (store.artifacts.get(id) !== undefined && itemIsExcluded(store, id, walk));
}

/**
 * The export's exclusion of `id` now (unless `includeUploads`; council round 14, direction A: the one predicate of reads
 * and the export): upload-derived (`itemIsUploadDerived`), an upload-exposed run or task, or an output of an exposed
 * task or a record citing one (`itemIsExposedOutput`). The export's `ExportExclusion` asks exactly this, and an entity
 * name is upload-only when no reference this keeps attests it.
 */
export function itemIsExcluded(store: Store, id: string, walk: ProvenanceWalk = newProvenanceWalk()): boolean {
  return itemIsUploadDerived(store, id, walk) || writerIsExposed(store, id, walk) || itemIsExposedOutput(store, id, walk);
}

// ---------------------------------------------------------------------------
// What a read served (council round 15, direction A2; privacy/F10, privacy/F16)

/**
 * One piece of text a read served, as the read recorded it: the label write or capture behind a served artifact's
 * labels (`artifactLabelSources`), the reference of a served entity name (`entityNameRef`), or one step's expected
 * text of a flow version (written once, never replaced). Each is an opaque reference to text that does not change,
 * so a caption replaced or an entity renamed after the read does not change what the read is judged by.
 */
export type ServedPiece = { kind: 'label_write' | 'capture'; id: string } | { kind: 'name'; id: string } | { kind: 'expected'; flowId: string; seq: number };

/**
 * The pieces behind the labels artifact `artifactId`'s row serves now (`artifactLabelSources`: the first capture, every
 * label write the row still holds, a pre-migration-37 capture holding a served label). A renderer that shows any of
 * the row's labels (title, address, flow, note, description) lists these with what it rendered (council round 16,
 * privacy/F10); a capture's own caption is `capturePiece`.
 */
export function artifactLabelPieces(store: Store, artifactId: string): ServedPiece[] {
  return artifactLabelSources(store, artifactId).map((s) => ({ kind: s.kind, id: s.id }));
}

/** The piece of a capture row whose own labels (title, address, flow, note, caption) a renderer showed. */
export const capturePiece = (captureId: string): ServedPiece => ({ kind: 'capture', id: captureId });

/**
 * The piece of name `name` of entity `entityId` (its display name, an alias, or a merged row's own name) as a renderer
 * showed it: the name's opaque reference (`entityNameRef`), made now if the name has none yet. Resolved when the name
 * is rendered, never from the entity id later (council round 16, privacy/F16: a rename before the read is logged does
 * not change what it served).
 */
export function entityNamePiece(store: Store, entityId: string, name: string): ServedPiece {
  return { kind: 'name', id: entityNameRef(store, entityId, name).id };
}

/** The piece of step `seq`'s expected text of flow version `flowId` (written once, never replaced). */
export const expectedPiece = (flowId: string, seq: number): ServedPiece => ({ kind: 'expected', flowId, seq });

/** `pieces` without repeats, in first-seen order. */
export function uniquePieces(pieces: Iterable<ServedPiece>): ServedPiece[] {
  const out = new Map<string, ServedPiece>();
  for (const p of pieces) {
    const key = p.kind === 'expected' ? `expected:${p.flowId}:${p.seq}` : `${p.kind}:${p.id}`;
    if (!out.has(key)) out.set(key, p);
  }
  return [...out.values()];
}

/**
 * Whether a read that listed `results` exposes its reader now: the one question of the retrieval replay
 * (`runIsUploadExposed`, so the export too). With the pieces it recorded (`pieces`), an artifact, entity or flow version
 * it listed is judged by what it served: an artifact by its own bytes and the writers of the labels it served, an entity
 * by the name it served, a flow by its screenshots and the expected text it served; any other id as before
 * (`servedIsUploadDerived`). A read logged before pieces were recorded (`undefined`) is judged by the current labels and
 * names (`servedIsUploadDerived` of each id).
 */
export function readIsUploadDerived(
  store: Store, results: readonly RetrievalResultRef[], pieces: readonly ServedPiece[] | undefined, walk: ProvenanceWalk = newProvenanceWalk(),
): boolean {
  if (pieces === undefined) return results.some((r) => servedIsUploadDerived(store, r.id, walk));
  return results.some((r) => listedIsUploadDerived(store, r.id, walk)) || pieces.some((p) => pieceIsUploadDerived(store, p, walk));
}

/** An id a read listed with its pieces (`readIsUploadDerived`), without the text the pieces stand for. */
function listedIsUploadDerived(store: Store, id: string, walk: ProvenanceWalk): boolean {
  if (store.artifacts.get(id)) return itemIsUploadDerived(store, id, walk);
  if (knowledgeRepos(store).entities.get(id)) return false;
  if (id.startsWith('flw_') && flowRepos(store).flows.get(id)) return (evidenceOf(store, id) ?? []).some((e) => itemIsUploadDerived(store, e, walk));
  return servedIsUploadDerived(store, id, walk);
}

/**
 * Whether any of `pieces` is text the export leaves out now (`pieceIsUploadDerived`). A renderer whose text comes from
 * a piece other than its row's own labels (another capture's caption, a subject's name) marks its line with this as
 * well as with the row's flag (council round 17, privacy/F10), and the retrieval log ORs it into a read's flag.
 */
export function piecesUploadDerived(store: Store, pieces: readonly ServedPiece[], walk: ProvenanceWalk = newProvenanceWalk()): boolean {
  return pieces.some((p) => pieceIsUploadDerived(store, p, walk));
}

/** Whether served piece `p` is text the export leaves out now: its writer is upload-exposed, or the name is upload-only. */
function pieceIsUploadDerived(store: Store, p: ServedPiece, walk: ProvenanceWalk): boolean {
  switch (p.kind) {
    case 'label_write':
    case 'capture':
      return (labelSourceWriters(store, p.kind, p.id) ?? []).some((w) => writerIsExposed(store, w, walk));
    case 'name':
      return itemIsUploadDerived(store, p.id, walk);
    case 'expected': {
      const row = store.db
        .prepare('SELECT expected_upload_derived AS d, expected_run_id AS run, expected_task_id AS task FROM flow_steps WHERE flow_id = ? AND seq = ?')
        .get(p.flowId, p.seq) as { d: number | null; run: string | null; task: string | null } | undefined;
      if (!row) return false;
      return row.d === 1 || (row.run !== null && runIsUploadExposed(store, row.run, walk)) || (row.task !== null && taskIsUploadExposed(store, row.task, walk));
    }
  }
}

// ---------------------------------------------------------------------------
// Knowledge store KS-3: upload-only entity names (design §12; design-thread ruling 5 after the KS-0
// gate). No stored flag: resolved at check time from the current record flags, like the records
// above.

/** A record that references an entity: by `entity_id`, or as the source of an edge touching it. */
export type EntityReference = {
  kind: 'fact' | 'competitor' | 'persona' | 'symptom' | 'hypothesis' | 'flow' | 'review_mention' | 'capture' | 'relation';
  /** The referencing row (capture or relation id for those kinds). */
  id: string;
  /** The record whose provenance counts: the row itself, a capture's artifact, an edge's source. */
  recordId: string;
  /** Upload-derived now (`itemIsUploadDerived` of `recordId`). */
  derived: boolean;
  /** Usable now (`usable.ts`: current verified / included facts and outputs; symptoms, artifacts). */
  usable: boolean;
  /**
   * The run and task that wrote the reference when they are not the record's own (council round 9, privacy/F16): a
   * capture's, and for an edge whose source is an artifact, the capture that named the edge's entity. A reference
   * attests a name only as public as who wrote it, so the export's exclusion judges these too (`entityUploadStatus`).
   */
  writers: string[];
  /**
   * The name key the reference was written with, when a merge moved it to this entity (council round 10, privacy/F16;
   * `entity_reference_names`, migration 40); absent: it was written to this entity, with its name. A reference attests
   * the entity's name only when it was written with it (`entityUploadStatus`).
   */
  nameKey?: string;
};

const GROUP_CTE = `WITH RECURSIVE grp(id) AS (
  SELECT ? UNION SELECT e.id FROM entities e JOIN grp ON e.merged_into_id = grp.id)`;

/**
 * Every record that references entity `entityId` or a row merged into it: facts (any lifecycle),
 * competitors, personas, symptoms, symptom hypotheses, flows (any version: as their subject or as their
 * `flow` entity; usable when current and usable), review mentions (as their subject; always usable),
 * captures, and the source record of every edge from or to it. `walk`: the provenance walk asking (a reference may
 * lead back to what is being resolved; council round 12, correctness/F25).
 */
export function entityReferences(store: Store, entityId: string, walk: ProvenanceWalk = newProvenanceWalk()): EntityReference[] {
  const derived = (id: string): boolean => itemIsUploadDerived(store, id, walk);
  const out: EntityReference[] = [];
  const typed = [
    ['fact', 'findings', factUsableSql('t')],
    ['competitor', 'competitors', outputUsableSql('t')],
    ['persona', 'personas', outputUsableSql('t')],
    ['symptom', 'symptoms', '1'],
    ['hypothesis', 'symptom_hypotheses', outputUsableSql('t')],
  ] as const;
  for (const [kind, table, usable] of typed) {
    const rows = store.db
      .prepare(`${GROUP_CTE} SELECT t.id AS id, ${usable} AS usable FROM ${table} t WHERE t.entity_id IN (SELECT id FROM grp) ORDER BY t.rowid`)
      .all(entityId) as Array<{ id: string; usable: number }>;
    for (const r of rows) out.push({ kind, id: r.id, recordId: r.id, derived: derived(r.id), usable: r.usable === 1, writers: [] });
  }
  const flowRecords = [
    ['flow', `SELECT t.id AS id, ${flowUsableSql('t')} AS usable FROM flows t
      WHERE t.subject_entity_id IN (SELECT id FROM grp) OR t.entity_id IN (SELECT id FROM grp) ORDER BY t.rowid`],
    ['review_mention', 'SELECT t.id AS id, 1 AS usable FROM review_mentions t WHERE t.subject_entity_id IN (SELECT id FROM grp) ORDER BY t.rowid'],
  ] as const;
  for (const [kind, sql] of flowRecords) {
    const rows = store.db.prepare(`${GROUP_CTE} ${sql}`).all(entityId) as Array<{ id: string; usable: number }>;
    for (const r of rows) out.push({ kind, id: r.id, recordId: r.id, derived: derived(r.id), usable: r.usable === 1, writers: [] });
  }
  const captures = store.db
    .prepare(`${GROUP_CTE} SELECT c.id AS id, c.artifact_id AS a, c.agent_run_id AS run, c.task_id AS task FROM artifact_captures c WHERE c.entity_id IN (SELECT id FROM grp) ORDER BY c.rowid`)
    .all(entityId) as CaptureWriter[];
  for (const c of captures) {
    out.push({ kind: 'capture', id: c.id, recordId: c.a, derived: derived(c.a), usable: !!store.artifacts.get(c.a), writers: writersOf(c) });
  }
  const edges = store.db
    .prepare(
      `${GROUP_CTE} SELECT r.id AS id, r.source_kind AS kind, r.source_id AS src, r.from_entity_id AS fromId, ${sourceUsableSql('r.source_kind', 'r.source_id')} AS usable FROM relations r
       WHERE r.from_entity_id IN (SELECT id FROM grp) OR r.to_entity_id IN (SELECT id FROM grp) ORDER BY r.rowid`,
    )
    .all(entityId) as Array<{ id: string; kind: string; src: string; fromId: string; usable: number }>;
  // An artifact's edge (`has_flow`) is written by the capture that named its entity: one reference per such capture.
  const namedBy = store.db.prepare('SELECT agent_run_id AS run, task_id AS task FROM artifact_captures WHERE artifact_id = ? AND entity_id = ? ORDER BY rowid');
  for (const e of edges) {
    const ref = { kind: 'relation' as const, id: e.id, recordId: e.src, derived: derived(e.src), usable: e.usable === 1 };
    const by = e.kind === 'artifact' ? (namedBy.all(e.src, e.fromId) as Array<Pick<CaptureWriter, 'run' | 'task'>>) : [];
    if (!by.length) out.push({ ...ref, writers: [] });
    for (const c of by) out.push({ ...ref, writers: writersOf(c) });
  }
  const moved = store.db.prepare('SELECT ref_kind AS kind, ref_id AS id, name_key AS key FROM entity_reference_names WHERE entity_id = ?').all(entityId) as Array<{
    kind: string; id: string; key: string;
  }>;
  if (moved.length) {
    const keys = new Map(moved.map((m) => [`${m.kind}\u0000${m.id}`, m.key]));
    for (const r of out) {
      const key = keys.get(`${r.kind}\u0000${r.id}`);
      if (key !== undefined) r.nameKey = key;
    }
  }
  return out;
}

type CaptureWriter = { id: string; a: string; run: string | null; task: string | null };
const writersOf = (c: Pick<CaptureWriter, 'run' | 'task'>): string[] => [c.run, c.task].filter((x): x is string => x !== null);

/** True when `entity` is a `company` entity and `nameKey` is the name of a node of its tree (scope names are user-entered). */
function isScopeCompanyName(store: Store, entity: Entity, nameKey: string): boolean {
  if (entity.kind !== 'company') return false;
  const root = store.workspaces.get(entity.rootWorkspaceId);
  if (!root) return false;
  return [root, ...descendants(store, root.id)].some((w) => entityNameKey(scopeOf(w).name) === nameKey);
}

/**
 * Whether entity `entityId`'s name is upload-only now (ruling 5): every record that references it is
 * upload-derived, so the name itself came only from uploads and must be treated like upload text.
 * - Only a reference written with the name counts (`nameUploadStatus`): a reference a merge moved here attests the
 *   name it was written with (an alias now), never the survivor's (council round 10, privacy/F16).
 * - One non-derived, usable reference makes the name publicly attested (not upload-only).
 * - Only non-derived references not yet usable: not upload-only (the name did not come from an upload).
 * - No references at all (an orphan row): NOT attested, so treated as upload-only (fail safe, design
 *   thread ruling for KS-4: a future code path that leaves an orphan entity must not leak its name).
 * - A company entity named after a node of its tree is never upload-only (its name is the workspace
 *   name the user set or accepted).
 * - A merged row (an alias of its survivor): its name is judged on the survivor like any of the survivor's names, by
 *   the references written with it (council round 11, privacy/F16); being in the survivor's `aliases` makes no name
 *   public.
 * Unknown ids: false.
 */
export function entityIsUploadOnly(store: Store, entityId: string, excluded?: (recordId: string) => boolean): boolean {
  return entityUploadStatus(store, entityId, excluded) ?? false;
}

/**
 * `entityIsUploadOnly`, or `undefined` when `id` is not an entity. `excluded`: which referencing records do not
 * attest a name (default: upload-derived ones). The export passes its whole exclusion (upload-derived, or an output
 * of an upload-exposed run or task, or citing one; review signals council round 8, privacy/F16), so a name only an
 * exposed task's records attest is left out like an upload-only one, everywhere the export's rule decides.
 */
function entityUploadStatus(
  store: Store, id: string, excluded?: (recordId: string) => boolean, walk: ProvenanceWalk = newProvenanceWalk(),
): boolean | undefined {
  const named = parseEntityNameRef(store, id);
  if (named) return entityNameKeyIsUploadOnly(store, named.entityId, named.nameKey, excluded, walk);
  const entity = knowledgeRepos(store).entities.get(id);
  if (!entity) return undefined;
  return nameUploadStatus(store, survivorOf(store, entity), entity.nameKey, excluded, walk);
}

/**
 * Whether `name` is an upload-only name of entity `entityId` (or of the entity it was merged into) now, under
 * `excluded` (`entityUploadStatus`'s): the export judges every name an entity event carries this way (council round
 * 11, privacy/F16), an alias as much as the display name. Unknown ids: upload-only (fail safe).
 */
export function entityNameIsUploadOnly(store: Store, entityId: string, name: string, excluded?: (recordId: string) => boolean): boolean {
  return entityNameKeyIsUploadOnly(store, entityId, entityNameKey(name), excluded);
}

function entityNameKeyIsUploadOnly(
  store: Store, entityId: string, nameKey: string, excluded?: (recordId: string) => boolean, walk: ProvenanceWalk = newProvenanceWalk(),
): boolean {
  const entity = knowledgeRepos(store).entities.get(entityId);
  return !entity || nameUploadStatus(store, survivorOf(store, entity), nameKey, excluded, walk);
}

/** Retrieval result kind of one name of an entity as served (`entityNameRef`). */
export const ENTITY_NAME_REF_KIND = 'entity_name';

/**
 * The retrieval result a response lists for a name of entity `entityId` it serves (an alias on a card; council round
 * 13, privacy/F16): an opaque id (`enr_`, migration 48; council round 14, privacy/F21), made once per entity and name,
 * that resolves, wherever a result id is judged (`itemIsUploadDerived`, the export's exclusion), to that name's own
 * status (`nameUploadStatus`), so a late classification of what attests the served name follows it, not the entity's
 * display name. The id holds no text of the name: the default export carries result ids as they are.
 */
export function entityNameRef(store: Store, entityId: string, name: string): { id: string; kind: string } {
  const nameKey = entityNameKey(name);
  const known = store.db.prepare('SELECT id FROM entity_name_refs WHERE entity_id = ? AND name_key = ?').get(entityId, nameKey) as { id: string } | undefined;
  if (known) return { id: known.id, kind: ENTITY_NAME_REF_KIND };
  const id = newId('enr');
  store.db.prepare('INSERT INTO entity_name_refs (id, entity_id, name_key) VALUES (?, ?, ?)').run(id, entityId, nameKey);
  return { id, kind: ENTITY_NAME_REF_KIND };
}

/**
 * A name reference written by round 13 code (`<entity id>#<name key>`, unreleased): still judged, never exported (its id
 * holds the name's text; `knowledgeLines` drops it).
 */
export const isTextNameRef = (id: string): boolean => id.startsWith('ent_') && id.indexOf('#') > 0;

function parseEntityNameRef(store: Store, id: string): { entityId: string; nameKey: string } | undefined {
  if (id.startsWith('enr_')) {
    const row = store.db.prepare('SELECT entity_id AS entityId, name_key AS nameKey FROM entity_name_refs WHERE id = ?').get(id) as
      | { entityId: string; nameKey: string }
      | undefined;
    return row ? { entityId: row.entityId, nameKey: row.nameKey } : undefined;
  }
  return isTextNameRef(id) ? { entityId: id.slice(0, id.indexOf('#')), nameKey: id.slice(id.indexOf('#') + 1) } : undefined;
}

/**
 * Whether name `nameKey` of live entity `entity` (its name, or one of its earlier names: an alias, a merged row's) is
 * upload-only now (council rounds 10 and 11, privacy/F16): judged by the references written with it, wherever a
 * merge moved them, never by where the name is kept. A reference attests the name it was written with
 * (`EntityReference.nameKey`; absent: the entity's name when it was written to it, so its name now), and the earlier
 * names a rename recorded it for (`entity_alias_attestations`, migration 46). `excluded` judges the record and who
 * wrote the reference (a capture by an exposed run attests nothing).
 */
function nameUploadStatus(
  store: Store, entity: Entity, nameKey: string, excluded?: (recordId: string) => boolean, walk: ProvenanceWalk = newProvenanceWalk(),
): boolean {
  if (isScopeCompanyName(store, entity, nameKey)) return false;
  const refs = entityReferences(store, entity.id, walk).filter((r) => attestsName(store, entity, r, nameKey));
  if (!refs.length) return true; // orphan: not attested (fail safe)
  // By default the export's own exclusion, at query time (council round 14, direction A): a reference whose record or
  // writer the export leaves out attests nothing, so a reader of the name is exposed when its writer is classified later.
  const out = excluded ?? ((id: string) => itemIsExcluded(store, id, walk));
  const derived = (r: EntityReference) => out(r.recordId) || r.writers.some(out);
  if (refs.some((r) => !derived(r) && r.usable)) return false;
  return refs.some(derived);
}

/** Whether reference `r` of `entity` attests name `nameKey` (`nameUploadStatus`). */
function attestsName(store: Store, entity: Entity, r: EntityReference, nameKey: string): boolean {
  if ((r.nameKey ?? entity.nameKey) === nameKey) return true;
  return (
    store.db
      .prepare('SELECT 1 FROM entity_alias_attestations WHERE entity_id = ? AND name_key = ? AND ref_kind = ? AND ref_id = ?')
      .get(entity.id, nameKey, r.kind, r.id) !== undefined
  );
}

/** A merge suggestion is upload-derived when either of its entities is upload-only; `undefined` if not a suggestion. */
function suggestionUploadStatus(store: Store, id: string, walk: ProvenanceWalk = newProvenanceWalk()): boolean | undefined {
  const s = knowledgeRepos(store).entityMergeSuggestions.get(id);
  if (!s) return undefined;
  return itemIsUploadDerived(store, s.entityId, walk) || itemIsUploadDerived(store, s.candidateId, walk);
}

/** Whether merge suggestion `id` involves an upload-only entity (ruling 5: suggestions follow the entity rule). */
export function mergeSuggestionIsUploadOnly(store: Store, id: string): boolean {
  return suggestionUploadStatus(store, id) ?? false;
}
// --- end knowledge store KS-3 ----------------------------------------------------------------------
