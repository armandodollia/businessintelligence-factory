/**
 * The evidence-flag sweep (design 2026-11-26-review-signals-design.md §4.1, §4.3; R12 to R14, R18):
 * ONE idempotent function derives the flags of a business tree from its current state. It reads the
 * tree's live citers (recommendations, symptom hypotheses, segment personas, competitors, current flow
 * versions), resolves each cited id to a finding version or an artifact of the same tree, and records a
 * flag for each (item, cited id, cause, cause key) not recorded yet. It closes the open flags whose
 * reason is gone (`obsolete`) and opens one again when its reason is back.
 *
 * Causes, whoever made the change (R12):
 * - `fact_replaced` / `fact_retracted`: the cited version's lifecycle (keyed by the replacing version,
 *   or the retracting observation);
 * - `fact_stale`: a current cited fact past its TTL (`factFreshness`), keyed by its lapse's outcome
 *   (`recordStaleOutcome`, one per lapse);
 * - `fact_screenshot_changed`: a current cited fact cites a screenshot that a "what changed" step found
 *   captured again with other bytes (`changedArtifacts`), unless that run observed the fact (as
 *   `recordWhatChangedOutcomes`), keyed by the Decision and the new capture;
 * - `screenshot_changed`: an artifact the item cites itself changed the same way, or (flows) a confirming
 *   re-walk with the same steps took a screenshot of the same step with other bytes.
 *
 * Only direct citers, through at most one finding (R14). An item whose task is still at work (`pending`)
 * is left alone: it gets no flag, and its open flags stay open. Each new flag writes an outcome on the
 * item's save decision: label `stale`, outcome `evidence_changed`, source `evidence_flag`, key the flag
 * id (`stale` is no lesson label, so flags teach no one: the item was right when it was made).
 */
import type { BifConfig } from '../config/schema.js';
import { flowRepos } from '../flows/repos.js';
import { saveInEffect } from '../research/decisionsInEffect.js';
import type { Flow } from '../flows/types.js';
import { latestFeedback } from '../feedback/events.js';
import { factFreshness, lineageHead, recordStaleOutcome } from '../knowledge/facts.js';
import { observedLineages } from '../knowledge/outcomes.js';
import { recordOutcome, taskLastReviewDecision } from '../learning/outcomes.js';
import type { OutcomeTargetType } from '../learning/types.js';
import { exportExclusion } from '../scoring/export.js';
import { segmentPersonas } from '../stakeholders/personas.js';
import type { Store } from '../store/db.js';
import { knowledgeRepos, newId } from '../store/repos.js';
import type { Artifact, Decision, Finding } from '../types.js';
import { descendants } from '../workspace/tree.js';
import { existingFlag, flaggedItem, flagRepo, flagServesUpload, inTreeArtifact, itemSaveDecision, listFlags, updateFlag } from './store.js';
import { actionFor, type ChainLink, type EvidenceFlag, type FlagCause, type FlaggedItemType } from './types.js';

export type SweepResult = { created: EvidenceFlag[]; closed: EvidenceFlag[] };

/** A flag the current state implies (before it is recorded). */
type Derived = Pick<EvidenceFlag, 'workspaceId' | 'itemType' | 'itemId' | 'citedId' | 'cause' | 'causeKey' | 'chain'> & {
  itemVersion?: number;
  replacementId?: string;
  uploadDerived: boolean;
};

/** A live citer: what it is, its node and version, and the ids it cites. */
type Citer = { type: FlaggedItemType; id: string; workspaceId: string; version?: number; cites: string[]; flow?: Flow };

/**
 * A screenshot found captured again with other bytes: by a "what changed" step, or by a confirming flow re-walk.
 * `key`: the flag's cause key; `next`: the new capture; `order`: when it became checked, as a place in the decisions
 * table's rowids (a scheduler capture's Decision; a re-walk's task verification, `verifiedOrder`); `tick`: a re-walk's
 * place among the verifications at that place (`tasks.verified_tick`, council round 11, correctness/F2).
 */
type NewCapture = { key: string; next: string; at: string; order: number; tick?: number; by?: string; nextRunId?: string };
/** A capture on a timeline: a scheduler capture names the screenshot it was compared with (`from`); a re-walk's has none. */
type TimedCapture = NewCapture & { from?: string };

type Status = { status?: string; includeOverride?: boolean };
/** Shown and settled: not superseded, not excluded, not failed unless the user included it, and not at work (`pending`). */
const isLive = (x: Status): boolean =>
  x.status !== 'superseded' && x.status !== 'pending' && x.includeOverride !== false && (x.status !== 'failed' || x.includeOverride === true);
const atWork = (x: Status): boolean => x.status === 'pending';

const keyOf = (f: Pick<EvidenceFlag, 'itemId' | 'citedId' | 'cause' | 'causeKey'>) => `${f.itemId}|${f.citedId}|${f.cause}|${f.causeKey}`;

export function sweepEvidenceFlags(store: Store, config: Pick<BifConfig, 'knowledge'>, rootWorkspaceId: string, now: Date = new Date()): SweepResult {
  return store.transaction(() => {
    const nodes = [rootWorkspaceId, ...descendants(store, rootWorkspaceId).map((w) => w.id)];
    const inTree = new Set(nodes);
    const { citers, atWorkIds } = liveCiters(store, rootWorkspaceId, nodes);
    const scheduled = whatChangedCaptures(store, nodes);
    const derive = deriver(store, config, rootWorkspaceId, inTree, scheduled, now);

    const derived = new Map<string, Derived>();
    for (const c of citers) for (const d of derive(c)) derived.set(keyOf(d), d);

    const created: EvidenceFlag[] = [];
    for (const d of derived.values()) {
      const existing = existingFlag(store, d);
      if (!existing) created.push(insertFlag(store, rootWorkspaceId, d));
      else if (existing.status === 'obsolete') created.push(updateFlag(store, existing.id, { status: 'open', resolution: undefined }));
    }

    const closed: EvidenceFlag[] = [];
    for (const f of listFlags(store, { rootWorkspaceId, status: 'open' })) {
      if (derived.has(keyOf(f)) || atWorkIds.has(f.itemId)) continue;
      const item = flaggedItem(store, f.itemType, f.itemId);
      const gone = !item || !isLive(item.row) || (item.type === 'flow' && item.row.lifecycle !== 'current');
      closed.push(updateFlag(store, f.id, { status: 'obsolete', ...(gone ? { resolution: 'item_gone' as const } : {}) }));
    }
    return { created, closed };
  });
}

/** The tree's live citers (§4.1), and the ids of items whose task is still at work. */
function liveCiters(store: Store, rootWorkspaceId: string, nodes: string[]): { citers: Citer[]; atWorkIds: Set<string> } {
  const citers: Citer[] = [];
  const atWorkIds = new Set<string>();
  const take = (row: Status & { id: string }, citer: () => Citer) => {
    if (atWork(row)) atWorkIds.add(row.id);
    else if (isLive(row)) citers.push(citer());
  };
  for (const ws of nodes) {
    for (const r of store.recommendations.list({ workspaceId: ws })) {
      take(r, () => ({ type: 'recommendation', id: r.id, workspaceId: ws, cites: r.findingIds }));
    }
    for (const h of store.symptomHypotheses.list({ workspaceId: ws })) {
      take(h, () => ({ type: 'hypothesis', id: h.id, workspaceId: ws, cites: h.evidence }));
    }
    for (const p of segmentPersonas(store, ws)) {
      take(p, () => ({ type: 'persona', id: p.id, workspaceId: ws, version: p.version, cites: Object.values(p.profile).flatMap((f) => f.evidence) }));
    }
    for (const c of store.competitors.list({ workspaceId: ws })) {
      take(c, () => ({ type: 'competitor', id: c.id, workspaceId: ws, cites: c.evidence }));
    }
  }
  const r = flowRepos(store);
  for (const f of r.flows.list({ rootWorkspaceId, lifecycle: 'current' })) {
    const steps = r.flowSteps.list({ flowId: f.id }).sort((a, b) => a.seq - b.seq);
    take(f, () => ({
      type: 'flow', id: f.id, workspaceId: f.workspaceId, version: f.version, flow: f,
      cites: steps.flatMap((s) => (s.artifactId ? [s.artifactId] : [])),
    }));
  }
  for (const c of citers) c.cites = [...new Set(c.cites)];
  return { citers, atWorkIds };
}

/** The captures of the tree's "what changed" Decisions, in the order they were recorded, each with the screenshot it was compared with. */
function whatChangedCaptures(store: Store, nodes: string[]): TimedCapture[] {
  const rows = store.db
    .prepare(
      `SELECT id, rowid AS n FROM decisions WHERE agent_run_id = 'scheduler' AND json_extract(payload, '$.event') = 'what_changed'
         AND workspace_id IN (${nodes.map(() => '?').join(', ')}) ORDER BY rowid`,
    )
    .all(...nodes) as Array<{ id: string; n: number }>;
  const out: TimedCapture[] = [];
  for (const { id, n } of rows) {
    const d = store.decisions.get(id)!;
    const p = d.payload as { scheduleId?: string; nextRunId?: string; changedArtifacts?: Array<{ prev?: unknown; next?: unknown }> };
    for (const c of p.changedArtifacts ?? []) {
      if (typeof c.prev !== 'string' || typeof c.next !== 'string') continue;
      out.push({ key: `${d.id}:${c.next}`, from: c.prev, next: c.next, at: d.createdAt, order: n, ...(p.scheduleId ? { by: p.scheduleId } : {}), ...(p.nextRunId ? { nextRunId: p.nextRunId } : {}) });
    }
  }
  return out;
}

/**
 * The new captures that count for a citation of screenshot `start`, on `timeline` (in the order the captures became
 * checked): the one rule of every cited-screenshot cause (`screenshot_changed`, `fact_screenshot_changed`, a flow step's
 * too). The citation keeps one latest checked capture (`start` at first, council round 7, correctness/F2): a capture
 * counts only when it is a new capture of that (`newCapture`), so evidence already checked is not flagged again (spec
 * §4.4). A scheduler capture counts when the capture it was compared with is one the citation reached (`start` or a
 * later one, by bytes; council round 14, correctness/F2, and its follow-up for every citer), so after A -> B the
 * scheduler's B -> C is read too, and a change from a capture it never reached is not. Bytes (sha256) that raised a
 * flag never raise a second one: in this timeline, or in an earlier sweep in another order (`earlier`, by bytes: that
 * flag's capture is returned instead, so it keeps its key).
 */
function captureChain(store: Store, root: string, start: Artifact, timeline: readonly TimedCapture[], earlier: ReadonlyMap<string, NewCapture>): NewCapture[] {
  // `start` was resolved in the tree with its citation (the one check of a citation's screenshot, council round 16,
  // test-value/F69); every other id is looked up in the tree first (round 15, direction C2).
  const shaOf = (id: string) => inTreeArtifact(store, root, id)?.sha256;
  let latest = start;
  const reached = new Set([start.sha256]); // the bytes of every capture the citation had: a scheduler change from one of them counts
  const raised = new Set<string>(); // the bytes of the captures that raised a flag
  const out: NewCapture[] = [];
  for (const n of timeline) {
    if (n.from !== undefined && !reached.has(shaOf(n.from) ?? '')) continue;
    const next = newCapture(store, root, latest, n);
    if (!next) continue;
    latest = next;
    const sha = next.sha256;
    reached.add(sha);
    if (raised.has(sha)) continue;
    raised.add(sha);
    const capture = earlier.get(sha) ?? n;
    if (!out.some((x) => x.key === capture.key)) out.push(capture);
  }
  return out;
}

/**
 * What earlier sweeps raised for item `itemId` with `cause` (any status), by the screenshot whose capture raised it (the
 * chain's first link) and the bytes of that capture (`captureChain`'s `earlier`). Each capture keeps the run its
 * scheduler record names (`nextRunId`) and who made it (council round 15, correctness/F2), so the observation check of
 * a fact's evidence reads the same capture in every sweep.
 * Two citations of one screenshot (two facts citing it) share this history (council round 16, test-value/F68): their
 * chains run over the same timeline from the same screenshot, and a fact's timeline is the scheduler's records only,
 * append-only in rowid order, so both reach each set of bytes at the same record and keep the same capture. Only a
 * flow step's timeline (re-walks) can change order between sweeps, and a step's citation is its screenshot.
 */
function raisedBefore(store: Store, itemId: string, cause: FlagCause): Map<string, Map<string, NewCapture>> {
  const out = new Map<string, Map<string, NewCapture>>();
  for (const f of flagRepo(store).list({ itemId, cause })) {
    const sha = f.replacementId ? inTreeArtifact(store, f.rootWorkspaceId, f.replacementId)?.sha256 : undefined;
    const start = f.chain[0]?.kind === 'artifact' ? f.chain[0].id : undefined;
    if (!sha || !start) continue;
    const bySha = out.get(start) ?? new Map<string, NewCapture>();
    if (!bySha.has(sha)) bySha.set(sha, { key: f.causeKey, next: f.replacementId!, at: f.createdAt, order: 0, ...captureMaker(store, f.causeKey) });
    out.set(start, bySha);
  }
  return out;
}

/**
 * Who made the capture of cause key `key` (`<decision id>:<new capture>`): a scheduler record's schedule and the research
 * run it compared (`nextRunId`), or a re-walk's run.
 */
function captureMaker(store: Store, key: string): Pick<NewCapture, 'by' | 'nextRunId'> {
  const d = store.decisions.get(key.slice(0, key.indexOf(':')));
  if (!d) return {};
  const p = d.payload as { event?: unknown; scheduleId?: unknown; nextRunId?: unknown };
  if (d.agentRunId !== 'scheduler' || p.event !== 'what_changed') return { by: d.agentRunId };
  return { ...(typeof p.scheduleId === 'string' ? { by: p.scheduleId } : {}), ...(typeof p.nextRunId === 'string' ? { nextRunId: p.nextRunId } : {}) };
}

/**
 * Capture `n`'s artifact when it is a new capture of a citation's latest capture `prev` (in the tree: the citation's
 * resolved screenshot or an earlier new capture): the bytes differ (council round 6, correctness/F2), and it is of the
 * flagged item's tree, else unknown (council round 14, correctness/F26). A confirming re-walk's both are screenshots too
 * (only a screenshot replaces a screenshot, so no other artifact is ever a step's latest capture); the "what changed"
 * step compared its two as screenshots already (`scheduler/diff.ts`).
 */
function newCapture(store: Store, root: string, prev: Artifact, n: TimedCapture): Artifact | undefined {
  if (prev.id === n.next) return undefined;
  const b = inTreeArtifact(store, root, n.next);
  if (!b) return undefined; // another tree's is unknown here
  return prev.sha256 !== b.sha256 && (n.from !== undefined || (prev.kind === 'screenshot' && b.kind === 'screenshot')) ? b : undefined;
}

/**
 * The new captures of `flow`'s step screenshots, from both sources, in the order they were recorded: the scheduler's
 * "what changed" (`scheduled`, with the screenshot each was compared with) and confirming re-walks of the flow (its
 * `save_flow` records that confirmed this version with the same steps, `stepsHash`, from a task that ended verified
 * or none, and only its records in effect: `research/decisionsInEffect.ts`). A record names each step screenshot with its step's seq (`stepArtifacts`), so a step's screenshot pairs
 * with the re-walk's screenshot of the same seq. An older record names them only in step order (its refs): one per
 * step with a screenshot pairs step by step, one per distinct cited screenshot pairs each with the first step citing
 * it, else that re-walk is not read.
 * Each step follows its chain of captures across both sources (`captureChain`). The timeline is in the order the
 * captures became checked (council rounds 8, 9 and 10, correctness/F2): a scheduler capture when the scheduler recorded
 * it, a re-walk's when its task's status became verified (`verifiedOrder`), so a walk recorded while its task was still
 * under review comes after a scheduler capture made meanwhile, and a run attached to the task later moves nothing.
 * Bytes that raised a flag at a step never raise a second one, under any artifact id or source, so a re-walk that
 * confirms with the capture that raised a flag, whichever source raised it, raises none, and a scheduler change to a
 * capture a re-walk already took raises none either. Steps that cite the same screenshot are each compared with their
 * own latest capture; bytes both reach are one flag, the first step's capture (council round 17, correctness/F2), so a
 * later sweep, which keys them by bytes (`raisedBefore`), raises nothing new.
 */
function flowRecaptures(
  store: Store, root: string, flow: Flow, cited: string[], starts: ReadonlyMap<string, Artifact>, scheduled: readonly TimedCapture[],
): Map<string, NewCapture[]> {
  const rewalks = new Map<number, NewCapture[]>();
  const rows = store.db
    .prepare(
      `SELECT id, rowid AS n FROM decisions WHERE json_extract(payload, '$.tool') = 'save_flow' AND json_extract(payload, '$.flowId') = ?
         AND json_extract(payload, '$.result.relation') = 'confirmed' AND json_extract(payload, '$.stepsHash') = ? ORDER BY rowid`,
    )
    .all(flow.id, flow.stepsHash) as Array<{ id: string; n: number }>;
  for (const { id, n } of rows) {
    const d = store.decisions.get(id)!;
    const taskId = store.agentRuns.get(d.agentRunId)?.taskId;
    const task = taskId ? store.tasks.get(taskId) : undefined;
    // A verified task's record in effect only (council round 12, correctness/F2): not one of an attempt its requeue
    // abandoned (the retry's replay is recorded with its own screenshots), not an experiment arm's.
    if (task && (task.status !== 'verified' || !saveInEffect(store, task.id, n))) continue;
    const { order, tick } = task ? verifiedOrder(store, task.id) : { order: n, tick: undefined };
    for (const { seq, next } of rewalkPairs(store, root, flow, d, cited)) {
      const placed = order >= n ? { order, ...(tick !== undefined ? { tick } : {}) } : { order: n };
      rewalks.set(seq, [...(rewalks.get(seq) ?? []), { key: `${d.id}:${next}`, next, at: d.createdAt, ...placed, by: d.agentRunId }]);
    }
  }
  const flagged = raisedBefore(store, flow.id, 'screenshot_changed');
  const out = new Map<string, NewCapture[]>();
  // A step whose screenshot its citation resolved in the tree (`starts`); any other is an unknown id.
  const steps = flowRepos(store).flowSteps.list({ flowId: flow.id }).filter((st) => st.artifactId !== undefined && starts.has(st.artifactId));
  // One flag per (cited screenshot, replacement bytes) in a sweep (council round 17, correctness/F2): steps citing one
  // screenshot each follow their own timeline, and the first step to reach a set of bytes keeps its capture.
  const shaOf = (id: string) => inTreeArtifact(store, root, id)?.sha256;
  for (const step of steps) {
    const prev = step.artifactId!;
    const timeline = [...scheduled, ...(rewalks.get(step.seq) ?? [])].sort((x, y) => x.order - y.order || (x.tick ?? 0) - (y.tick ?? 0));
    const list = out.get(prev) ?? [];
    for (const capture of captureChain(store, root, starts.get(prev)!, timeline, flagged.get(prev) ?? new Map())) {
      if (!list.some((x) => x.key === capture.key || shaOf(x.next) === shaOf(capture.next))) list.push(capture);
    }
    if (list.length) out.set(prev, list);
  }
  return out;
}

/**
 * Where a verified task's captures go in the decisions' order (council rounds 9 to 11, correctness/F2): the moment its
 * status became verified, as the rowid of the last Decision recorded at that transition (`tasks.verified_seq`,
 * migration 41, set by the transition itself), so a run attached to the task later (a plant replaying its review, an
 * audit) never moves it; `tick` orders the verifications between the same two Decisions (`tasks.verified_tick`,
 * migration 42, strictly increasing per transition). A task with no recorded transition counts from its last review.
 */
function verifiedOrder(store: Store, taskId: string): { order: number; tick?: number } {
  const row = store.db.prepare('SELECT verified_seq AS n, verified_tick AS tick FROM tasks WHERE id = ?').get(taskId) as
    | { n: number | null; tick: number | null }
    | undefined;
  if (row && row.n !== null) return { order: row.n + 0.5, ...(row.tick !== null ? { tick: row.tick } : {}) };
  const checked = taskLastReviewDecision(store, store.tasks.get(taskId)!);
  return { order: checked ? (store.db.prepare('SELECT rowid AS n FROM decisions WHERE id = ?').get(checked.id) as { n: number }).n : 0 };
}

/** The version's screenshot of a step (`prev`) and the re-walk's of the same step (`next`), from a confirming `save_flow` record `d`. */
function rewalkPairs(store: Store, root: string, flow: Flow, d: Decision, cited: string[]): Array<{ seq: number; prev: string; next: string }> {
  const shot = flowRepos(store)
    .flowSteps.list({ flowId: flow.id })
    .flatMap((s) => (s.artifactId ? [{ seq: s.seq, prev: s.artifactId }] : []));
  const bySeq = (d.payload as { stepArtifacts?: unknown }).stepArtifacts;
  if (Array.isArray(bySeq)) {
    const next = new Map<number, string>();
    for (const s of bySeq as Array<{ seq?: unknown; artifactId?: unknown }>) {
      if (typeof s.seq === 'number' && typeof s.artifactId === 'string') next.set(s.seq, s.artifactId);
    }
    return shot.flatMap((s) => (next.has(s.seq) ? [{ ...s, next: next.get(s.seq)! }] : []));
  }
  // A record from before `stepArtifacts`: its refs hold the re-walk's step screenshots in step order (refs are
  // distinct). One per step with a screenshot pairs step by step, also where steps of the version share one;
  // else one per cited screenshot, each with the first step that cites it; else the record is not read.
  const taken = d.refs.filter((ref) => ref !== flow.id && inTreeArtifact(store, root, ref) !== undefined);
  if (taken.length === shot.length) return shot.map((s, i) => ({ ...s, next: taken[i]! }));
  if (taken.length !== cited.length) return [];
  return cited.map((prev, i) => ({ seq: shot.find((s) => s.prev === prev)!.seq, prev, next: taken[i]! }));
}

/** The flags one citer implies. */
function deriver(store: Store, config: Pick<BifConfig, 'knowledge'>, root: string, inTree: ReadonlySet<string>, scheduled: readonly TimedCapture[], now: Date) {
  const observed = new Map<string, Set<string>>();
  const observedBy = (runId: string) => {
    let s = observed.get(runId);
    if (!s) observed.set(runId, (s = observedLineages(store, runId)));
    return s;
  };
  // What the default export leaves out now: upload-derived rows, and outputs of upload-exposed runs and tasks.
  let exclusion: ReturnType<typeof exportExclusion> | undefined;
  const excluded = (id: string) => (exclusion ??= exportExclusion(store)).has(id);
  /** A cited id, resolved in the tree: the one tree check of a citation's screenshot (council round 16, test-value/F69). */
  const resolve = (id: string): { finding: Finding } | { artifact: Artifact } | undefined => {
    const finding = store.findings.get(id);
    if (finding) return inTree.has(finding.workspaceId) ? { finding } : undefined;
    const artifact = inTreeArtifact(store, root, id);
    return artifact ? { artifact } : undefined;
  };
  const shotOf = (id: string): Artifact | undefined => {
    const r = resolve(id);
    return r && 'artifact' in r ? r.artifact : undefined;
  };

  return (c: Citer): Derived[] => {
    const out: Derived[] = [];
    const itemLink: ChainLink = { kind: c.type, id: c.id, change: 'cites' };
    const add = (citedId: string, cause: FlagCause, causeKey: string, chain: ChainLink[], replacementId?: string) => {
      out.push({
        workspaceId: c.workspaceId, itemType: c.type, itemId: c.id, citedId, cause, causeKey, chain,
        ...(c.version !== undefined ? { itemVersion: c.version } : {}),
        ...(replacementId ? { replacementId } : {}),
        uploadDerived: flagServesUpload(store, { uploadDerived: false, chain, rootWorkspaceId: root }, excluded),
      });
    };
    // A flow's step screenshots: the scheduler's and its re-walks' captures, one latest capture per step.
    const starts = (ids: readonly string[]) => new Map(ids.flatMap((id) => (shotOf(id) ? [[id, shotOf(id)!] as const] : [])));
    const recaptures = c.flow ? flowRecaptures(store, root, c.flow, c.cites, starts(c.cites), scheduled) : undefined;
    // Any other citation of a screenshot follows the scheduler's chain from it the same way (round 14 follow-up, F2).
    const raised = new Map<FlagCause, Map<string, Map<string, NewCapture>>>();
    const chainOf = (start: Artifact, cause: FlagCause) => {
      if (!raised.has(cause)) raised.set(cause, raisedBefore(store, c.id, cause));
      return captureChain(store, root, start, scheduled, raised.get(cause)!.get(start.id) ?? new Map());
    };

    for (const id of c.cites) {
      const cited = resolve(id);
      if (!cited) continue;
      if ('artifact' in cited) {
        // A recommendation cites findings only (§4.1).
        if (c.type === 'recommendation') continue;
        for (const n of recaptures ? (recaptures.get(id) ?? []) : chainOf(cited.artifact, 'screenshot_changed')) {
          add(id, 'screenshot_changed', n.key, [captureLink(id, n), itemLink], n.next);
        }
        continue;
      }
      const f = cited.finding;
      const lifecycle = f.lifecycle ?? 'current';
      if (lifecycle === 'replaced') {
        const r = replacementOf(store, f);
        const key = r.next?.id ?? `replaced:${f.id}`;
        add(f.id, 'fact_replaced', key, [{ kind: 'finding', id: f.id, change: 'replaced_by', ...(r.next ? { ref: r.next.id } : {}), ...r.when }, itemLink], r.next?.id);
      } else if (lifecycle === 'retracted') {
        const r = retractionOf(store, f);
        add(f.id, 'fact_retracted', r.key, [{ kind: 'finding', id: f.id, change: 'retracted', ...r.link }, itemLink]);
      } else if (lifecycle === 'current') {
        const fresh = factFreshness(store, f, config, now);
        if (fresh.stale) {
          const lapse = recordStaleOutcome(store, config, f, now);
          const key = lapse?.id ?? `stale:${f.id}:${fresh.since}`;
          add(f.id, 'fact_stale', key, [{ kind: 'finding', id: f.id, change: 'stale_since', ...(lapse ? { ref: lapse.id } : {}), at: fresh.since }, itemLink]);
        }
        const lineage = f.lineageId ?? f.id;
        for (const a of new Set(f.evidence)) {
          const shot = shotOf(a);
          if (!shot) continue;
          // The chain moves past a capture whose run observed the fact; only its flag is left out.
          for (const n of chainOf(shot, 'fact_screenshot_changed')) {
            if (n.nextRunId && observedBy(n.nextRunId).has(lineage)) continue;
            add(f.id, 'fact_screenshot_changed', n.key, [captureLink(a, n), { kind: 'finding', id: f.id, change: 'cites' }, itemLink], n.next);
          }
        }
      }
    }
    return out;
  };
}

const captureLink = (artifactId: string, n: NewCapture): ChainLink => ({
  kind: 'artifact', id: artifactId, change: 'new_capture', ref: n.next, at: n.at, ...(n.by ? { by: n.by } : {}),
});

/**
 * What `f` was replaced by: the lineage's current version (so a later replacement of the same fact is a
 * new cause key, R19), else the version whose applied replacement named it; with when and by whom that
 * version was applied.
 */
function replacementOf(store: Store, f: Finding): { next?: Finding; when: Pick<ChainLink, 'at' | 'by'> } {
  const repo = knowledgeRepos(store).factObservations;
  const direct = repo.list({ priorFindingId: f.id, kind: 'replace', status: 'applied' }).at(-1);
  const next = lineageHead(store, f.lineageId ?? f.id, f.id) ?? (direct && store.findings.get(direct.findingId));
  const obs = next ? repo.list({ findingId: next.id, kind: 'replace', status: 'applied' }).at(-1) : undefined;
  const by = obs?.agentRunId ?? (next ? latestFeedback(store, { kind: 'fact_replacement_accept', targetId: next.id })?.actor : undefined);
  const at = obs?.appliedAt ?? next?.createdAt;
  return { ...(next ? { next } : {}), when: { ...(at ? { at } : {}), ...(by ? { by } : {}) } };
}

/** The applied retraction of `f`: its observation id as the key, with when and by whom (the run, or the user). */
function retractionOf(store: Store, f: Finding): { key: string; link: Pick<ChainLink, 'ref' | 'at' | 'by'> } {
  const repo = knowledgeRepos(store).factObservations;
  const obs =
    repo.list({ findingId: f.id, kind: 'retract', status: 'applied' }).at(-1) ??
    repo.list({ lineageId: f.lineageId ?? f.id, kind: 'retract', status: 'applied' }).at(-1);
  if (!obs) return { key: `retracted:${f.id}`, link: {} };
  const by =
    obs.agentRunId ??
    listFeedbackActor(store, f.id, obs.id);
  return { key: obs.id, link: { ref: obs.id, ...(obs.appliedAt ? { at: obs.appliedAt } : {}), ...(by ? { by } : {}) } };
}

/** The user who retracted the fact through `observationId` (the `fact_retract` event names it). */
function listFeedbackActor(store: Store, findingId: string, observationId: string): string | undefined {
  const e = latestFeedback(store, { kind: 'fact_retract', targetId: findingId });
  return (e?.afterJson as { observationId?: unknown } | undefined)?.observationId === observationId ? e!.actor : undefined;
}

const TARGET_TYPES: ReadonlySet<string> = new Set<OutcomeTargetType>(['recommendation', 'persona', 'competitor', 'hypothesis']);

/** Records a new flag and its `evidence_changed` outcome on the item's save decision. */
function insertFlag(store: Store, rootWorkspaceId: string, d: Derived): EvidenceFlag {
  const flag: EvidenceFlag = {
    id: newId('evf'), rootWorkspaceId, ...d, action: actionFor(d.cause, d.itemType), status: 'open', createdAt: new Date().toISOString(),
  };
  flagRepo(store).insert(flag);
  const save = itemSaveDecision(store, d.itemType, d.itemId);
  const target = TARGET_TYPES.has(d.itemType) ? { targetType: d.itemType as OutcomeTargetType, targetId: d.itemId } : {};
  const outcome = recordOutcome(store, {
    ...(save ? { decisionId: save.id } : {}),
    ...(save && TARGET_TYPES.has(d.itemType) ? {} : { subjectType: d.itemType, subjectId: d.itemId, workspaceId: d.workspaceId }),
    outcome: 'evidence_changed', label: 'stale', source: 'evidence_flag', sourceKey: flag.id,
    evidence: { flagId: flag.id, cause: d.cause, citedId: d.citedId },
    ...target,
  });
  return outcome ? flagRepo(store).update(flag.id, { outcomeId: outcome.id }) : flag;
}
