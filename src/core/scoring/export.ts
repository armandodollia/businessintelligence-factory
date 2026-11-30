import { artifactIdsIn } from '../evidence/artifactIds.js';
import { allOutputs, associatedOutputs, taskOutputEvidence } from '../research/outputs.js';
import { flowRepos } from '../flows/repos.js';
import type { Store } from '../store/db.js';
import type { Decision, InterviewTurn, Rating, UserRequest } from '../types.js';
// Learning loop WP-A: human feedback lines (request answers, interview turns, feedback events).
import { listFeedback, type FeedbackEvent } from '../feedback/events.js';
import { descendants, rootOf } from '../workspace/tree.js';
import { entityNameIsUploadOnly, isTextNameRef, itemIsExposedOutput, itemIsUploadDerived } from '../knowledge/provenance.js'; // KS-2 (+ KS-6)
import { newProvenanceWalk, type ProvenanceWalk } from '../knowledge/provenanceWalk.js';
import { retrievalIsUploadDerived, runIsUploadExposed, taskIsUploadExposed } from '../knowledge/retrievalLog.js'; // KS-6
import { knowledgeRepos } from '../store/repos.js'; // KS-6
import { decisionTags, isInternalRun } from '../learning/runTags.js'; // learning loop WP-F; internal runs (migration 35)
import { plantRunIds } from '../learning/plants/store.js'; // planted-defect audits: never exported
import { councilMemberOf, councilReviewOf } from '../council/store.js'; // review council
import { flagEventForExport, flagEventUploadDerived } from '../evidenceFlags/store.js'; // evidence-changed flags
import { personaLearningRepos } from '../personas/store.js';
import { holdsInternal, promptHoldsInternal } from '../stakeholders/kinds.js';
import { isHidden } from '../stakeholders/personas.js';
import { withholding, type Withholding } from '../stakeholders/withheld.js';
import { stakeholderRepos } from '../stakeholders/store.js';

/** Payload keys naming a decision's primary subject, in precedence order. */
const PRIMARY_KEYS = ['findingId', 'symptomId', 'recommendationId', 'personaId', 'competitorId', 'flowId'] as const;

/** The primary subject id a (non-persona_feedback) decision judges, if its payload names one. */
function primarySubject(d: Decision): string | undefined {
  if (isPersonaLearningRecord(d)) return undefined;
  const p = (d.payload ?? {}) as Record<string, unknown>;
  for (const k of PRIMARY_KEYS) if (typeof p[k] === 'string') return p[k] as string;
  return undefined;
}

/** Whether `id` is a task output superseded in a later review round. */
function isSuperseded(store: Store, id: string | undefined): boolean {
  if (!id) return false;
  return outputOf(store, id)?.status === 'superseded';
}

/** The task output (finding, recommendation, persona, competitor, hypothesis, flow version) named by `id`. */
function outputOf(store: Store, id: string): { status?: string | undefined } | undefined {
  return (
    store.findings.get(id) ?? store.recommendations.get(id) ?? store.personas.get(id) ?? store.competitors.get(id) ??
    store.symptomHypotheses.get(id) ?? flowRepos(store).flows.get(id)
  );
}

/**
 * Persona learning records (persona learning design §15): a learning run's `submit_persona_learning` and
 * the user's accept / reject / retire (`persona_learning`). Treated as lesson proposals' decisions are: a
 * line of their own that joins only ratings of itself, never a judgment of the persona their payload
 * names (no primary subject), under the same upload rule as any decision. The proposal and adjustment
 * rows are not lines; their feedback events are `feedback_event` lines.
 */
function isPersonaLearningRecord(d: Decision): boolean {
  const tool = (d.payload as { tool?: unknown } | null)?.tool;
  return tool === 'persona_learning' || tool === 'submit_persona_learning';
}

/**
 * The save of a former colleague's public layer (`save_stakeholder` with `follow`, stakeholder positions
 * design §7.1; stakeholders/personas.ts `saveFollowed`). A research decision about what public sources
 * show, exported like any other, but no judgment of the persona: its payload names the person as
 * `followedPersonaId`, so it has no primary subject, and although its refs hold the persona's id it
 * joins only ratings of itself. A rating of the persona is a rating of the profile held from inside and
 * must not leave with a public research line.
 */
function isFollowSave(d: Decision): boolean {
  const p = (d.payload ?? {}) as { tool?: unknown; layer?: unknown };
  return p.tool === 'save_stakeholder' && p.layer === 'public';
}

/**
 * Internal stakeholder records (stakeholder design §9, §11): the user's statements and what rests on
 * them follow the export rule for upload-derived text (left out unless `includeUploads`). Decisions:
 * every Decision of a run tagged internal before it started (`isInternalRun`: a stakeholder read, a
 * combine run, a persona learning run shown statements; the marks below cover runs from before the tag),
 * every Decision of an `own_stakeholders` task (`isOwnResearch`), `note_stakeholder` (a statement),
 * the record of a stakeholder read run (`isStakeholderReadRecord`), the `submit_persona_learning`
 * of a run that was shown statements, and the user's `persona_learning` decision on an internal
 * proposal or adjustment. Stakeholder positions (design §7.3): the record of a combine run
 * (`isCombineRecord`), which was shown a former colleague's internal layer.
 */
function isInternalRecord(store: Store, d: Decision): boolean {
  const p = (d.payload ?? {}) as { tool?: unknown; runId?: unknown; proposalId?: unknown; adjustmentId?: unknown };
  if (p.tool === 'note_stakeholder' || isInternalRun(store, d.agentRunId) || isStakeholderLearningRun(store, d.agentRunId)) return true;
  if (isOwnResearch(store, d) || isCombineRecord(store, d) || isStakeholderReadRecord(store, d)) return true;
  const repos = personaLearningRepos(store);
  if (p.tool === 'submit_persona_learning') return typeof p.runId === 'string' && (repos.runs.get(p.runId)?.shownStatementIds.length ?? 0) > 0;
  if (p.tool === 'persona_learning') {
    return (
      (typeof p.proposalId === 'string' && repos.proposals.get(p.proposalId)?.internal === true) ||
      (typeof p.adjustmentId === 'string' && repos.adjustments.get(p.adjustmentId)?.internal === true)
    );
  }
  return false;
}

/**
 * Whether `agentRunId` is the agent run of a persona learning run of a stakeholder persona: its prompt held internal
 * text (`promptHoldsInternal`). Runs started since migration 35 are tagged; this covers those recorded before.
 */
function isStakeholderLearningRun(store: Store, agentRunId: string): boolean {
  const run = personaLearningRepos(store).runs.list({ agentRunId })[0];
  const persona = run ? store.personas.get(run.personaId) : undefined;
  return !!run && promptHoldsInternal({ ...(persona ? { personas: [persona] } : {}), statements: run.shownStatementIds.length });
}

/** Whether `d` is a mark, or another Decision of a `role` run that carries a mark (`isMark`). */
function isMarkedRunRecord(store: Store, d: Decision, role: Decision['role'], isMark: (d: Decision) => boolean): boolean {
  if (isMark(d)) return true;
  return d.role === role && store.decisions.list({ agentRunId: d.agentRunId }).some(isMark);
}

/** A Decision that marks its agent run as a combine run: its `submit_combined_profile`, or a harness record `stakeholder_combine_…`. */
function isCombineMark(d: Decision): boolean {
  const p = (d.payload ?? {}) as { tool?: unknown; event?: unknown };
  return p.tool === 'submit_combined_profile' || (p.tool === 'harness' && typeof p.event === 'string' && p.event.startsWith('stakeholder_combine_'));
}

/**
 * The record of a combine run (stakeholders/combine.ts): the Decision of `submit_combined_profile`, the
 * harness records about combining (a run that did not answer, former colleagues skipped for want of an
 * offline provider, a failed step), and every other Decision of a combine run (a retro-role run that
 * carries one of those marks), e.g. its `log_decision` calls.
 */
function isCombineRecord(store: Store, d: Decision): boolean {
  return isMarkedRunRecord(store, d, 'retro', isCombineMark);
}

/** A Decision that marks its agent run as a stakeholder read run: its `submit_stakeholder_read`, or the harness record `stakeholder_read_missing`. */
function isStakeholderReadMark(d: Decision): boolean {
  const p = (d.payload ?? {}) as { tool?: unknown; event?: unknown };
  return p.tool === 'submit_stakeholder_read' || (p.tool === 'harness' && p.event === 'stakeholder_read_missing');
}

/**
 * The record of a stakeholder read run (stakeholders/reads.ts), whose system prompt is the stakeholder's agent.md:
 * the read, the harness record of a run that gave none, and every other Decision of such a run (a persona-role run
 * that carries one of those marks), e.g. its `log_decision` calls.
 */
function isStakeholderReadRecord(store: Store, d: Decision): boolean {
  return isMarkedRunRecord(store, d, 'persona', isStakeholderReadMark);
}

/**
 * Whether `id` names a persona that holds internal knowledge (`holdsInternal`: every stakeholder persona
 * but a competitor's stakeholder that never worked here). What the user says about such a persona, a
 * rating of its profile or an include override with its reason, is said about what the business knows
 * from inside. It is internal by its target, whatever Decision it would join (stakeholder positions
 * design §7.3, §12): a rating joins no exported line and a feedback event is no line by default.
 */
function isInternalPersona(store: Store, id: string): boolean {
  const p = store.personas.get(id);
  return !!p && holdsInternal(p);
}

const OWN_RESEARCH = 'own_stakeholders';

/** Whether the agent run belongs to an `own_stakeholders` task. */
function isOwnResearchRun(store: Store, agentRunId: string | undefined): boolean {
  const run = agentRunId ? store.agentRuns.get(agentRunId) : undefined;
  if (!run) return false;
  const task = run.taskId ? store.tasks.get(run.taskId) : undefined;
  return (task?.type ?? run.taskType) === OWN_RESEARCH;
}

/**
 * Own-stakeholder research (final review item 6): every Decision of an `own_stakeholders` task — its
 * worker, reviewer and audit runs, and the harness Decisions about it (on its runs, or naming the task).
 */
function isOwnResearch(store: Store, d: Decision): boolean {
  if (isOwnResearchRun(store, d.agentRunId)) return true;
  if ((d.payload as { tool?: unknown } | null)?.tool !== 'harness') return false;
  return d.refs.some((id) => id.startsWith('tsk_') && store.tasks.get(id)?.type === OWN_RESEARCH);
}

/**
 * Feedback events that are internal (stakeholder design §9, §11): every stakeholder action, decisions on
 * internal proposals and adjustments, feedback on own-stakeholder research (a target produced by
 * one of its runs, one of its Decisions, or the task itself) and on a Decision of a combine run, and
 * every event whose target is a persona that holds internal knowledge (`isInternalPersona`), e.g. an
 * include override on a former colleague with the user's reason.
 */
function isInternalFeedback(store: Store, e: FeedbackEvent): boolean {
  if (e.kind.startsWith('stakeholder_')) return true;
  if (isInternalPersona(store, e.targetId)) return true;
  if (isOwnResearchRun(store, e.agentRunId)) return true;
  if (e.targetId.startsWith('dec_')) {
    const d = store.decisions.get(e.targetId);
    if (d && (isOwnResearch(store, d) || isCombineRecord(store, d))) return true;
  }
  if (e.targetId.startsWith('tsk_') && store.tasks.get(e.targetId)?.type === OWN_RESEARCH) return true;
  if (e.targetType === 'persona_proposal') return personaLearningRepos(store).proposals.get(e.targetId)?.internal === true;
  if (e.targetType === 'persona_adjustment') return personaLearningRepos(store).adjustments.get(e.targetId)?.internal === true;
  return false;
}

/**
 * Flow ranking records (flow design §10.2, §14; plan decision: flows are not in the training export in
 * this project): a persona's verdicts (`flow_verdicts`, simulated judgments of a persona, not of an agent)
 * and the ranking round's own harness records (`flow_ranking_round`, `flow_verdicts_failed`). Neither a
 * line nor a judgment of the subject their payload names.
 */
function isFlowRankingRecord(d: Decision): boolean {
  if (d.kind === 'flow_verdicts') return true;
  const p = (d.payload ?? null) as { tool?: unknown; event?: unknown } | null;
  return p?.tool === 'harness' && (p.event === 'flow_ranking_round' || p.event === 'flow_verdicts_failed');
}

/**
 * Rating target id (`<recId>:<personaId>`) of a persona_feedback decision, from the persona stamped
 * on it by the panel (`payload.personaId`). Undefined for unstamped (legacy) decisions, which then
 * get no persona_feedback ratings rather than a guessed persona's.
 */
function feedbackTargetId(d: Decision): string | undefined {
  const p = (d.payload ?? {}) as Record<string, unknown>;
  const input = p.input as Record<string, unknown> | undefined;
  const recId = input?.recommendation_id;
  return typeof recId === 'string' && typeof p.personaId === 'string' ? `${recId}:${p.personaId}` : undefined;
}

/**
 * Ids of internal uploads, across ALL workspaces (uploads of ancestors / siblings may be cited by a
 * node): every artifact of kind `upload`, plus every id listed in any `profile.uploads` (covers an
 * upload whose bytes sha-deduped onto an artifact saved earlier under another kind).
 */
function uploadIds(store: Store): Set<string> {
  const ids = new Set<string>(store.artifacts.list({ kind: 'upload' }).map((a) => a.id));
  for (const p of store.profiles.list()) {
    const u = p.data.uploads;
    if (Array.isArray(u)) for (const id of u) if (typeof id === 'string') ids.add(id);
  }
  return ids;
}

/** Evidence artifacts an item cites: finding / symptom evidence, persona field evidence, and a
 * recommendation's findings' evidence. Empty for anything else. */
function evidenceOf(store: Store, id: string): string[] {
  const f = store.findings.get(id);
  if (f) return f.evidence;
  const s = store.symptoms.get(id);
  if (s) return s.evidence;
  const p = store.personas.get(id);
  if (p) return Object.values(p.profile ?? {}).flatMap((x) => x.evidence ?? []);
  const r = store.recommendations.get(id);
  if (r) return r.findingIds.flatMap((fid) => store.findings.get(fid)?.evidence ?? []);
  const c = store.competitors.get(id);
  if (c) return c.evidence;
  const h = store.symptomHypotheses.get(id);
  if (h) return h.evidence.flatMap((e) => store.findings.get(e)?.evidence ?? [e]);
  return [];
}

/**
 * Everything a task's outputs rest on: its findings' evidence, artifact ids cited in its
 * deliverable (`result`) or brief. Empty for a non-task id.
 */
function taskEvidence(store: Store, id: string): string[] {
  const task = store.tasks.get(id);
  if (!task) return [];
  const out = new Set<string>(artifactIdsIn(task.result));
  for (const a of artifactIdsIn(task.brief)) out.add(a);
  for (const e of taskOutputEvidence(store, task)) out.add(e);
  return [...out];
}

const ITEM_ID = /\b(?:art|fnd|sym|rec|per|tsk|cmp|hyp|flw|rvm)_[0-9A-Z]{26}\b/g;

/**
 * A decision's provenance: its refs and every item id in its payload (artifact / finding /
 * task ids an agent wrote, recorded `provenance`), expanded by the evidence the referenced items
 * cite (finding / symptom / persona evidence; recommendation → its findings → their evidence) and
 * by task outputs (a referenced task, and the task of the decision's own run: its findings,
 * deliverable and brief). So a decision whose result was derived from an internal upload counts as
 * upload-linked even when the upload id appears only in the task's outputs.
 */
function expandedRefs(store: Store, d: Decision, taskEvidenceOf: (id: string) => string[] = (id) => taskEvidence(store, id)): string[] {
  const out = new Set(d.refs);
  const subject = primarySubject(d);
  if (subject) out.add(subject);
  for (const m of JSON.stringify(d.payload ?? null).matchAll(ITEM_ID)) out.add(m[0]);
  const runTask = store.agentRuns.get(d.agentRunId)?.taskId;
  if (runTask) out.add(runTask);
  for (const id of [...out]) {
    for (const e of evidenceOf(store, id)) out.add(e);
    for (const e of taskEvidenceOf(id)) out.add(e);
  }
  return [...out];
}

/**
 * A reuse record (`payload.reused: true`, e.g. an unchanged re-save of another task's competitor):
 * not a judgment. It only ties the reusing run to the item for provenance filtering, so it is never
 * the item's judgment for ratings and is not exported as a line of its own.
 */
function isReuseRecord(d: Decision): boolean {
  return (d.payload as { reused?: unknown } | null)?.reused === true;
}

/**
 * For each primary subject, its judgments (decisions naming it) in log order; a rating of the
 * subject joins the judgment that was current when the rating was made — the latest one created at
 * or before the rating (the first one when the rating predates them all). So after a revision
 * (e.g. a recommendation re-scored), later ratings join the new judgment, earlier ones the old.
 */
function judgmentFor(judgments: Map<string, Decision[]>, r: Rating): Decision | undefined {
  const list = judgments.get(r.targetId);
  if (!list?.length) return undefined;
  let pick = list[0]!;
  for (const d of list) if (d.createdAt <= r.createdAt) pick = d;
  return pick;
}

/**
 * Training export: one JSON line per decision in the workspace (`{decision, ratings}`), joined with
 * the user's ratings:
 * - every decision joins ratings of itself (targetType `decision`);
 * - a persona_feedback decision joins only the persona_feedback ratings of exactly its
 *   `<recId>:<personaId>`;
 * - a decision with a primary subject (`findingId` / `symptomId` / `recommendationId` /
 *   `personaId` in its payload) joins that subject's ratings made while it was the latest judgment
 *   of the subject (`judgmentFor`);
 * - a persona learning record (`isPersonaLearningRecord`) joins only ratings of itself, like a lesson
 *   decision; so does the save of a former colleague's public layer (`isFollowSave`);
 * - any other decision joins ratings of its refs.
 * Decisions referencing an internal upload — directly or via the evidence of a referenced item
 * (`expandedRefs`) — are excluded unless `includeUploads`. Flow ranking records (`isFlowRankingRecord`:
 * persona verdicts and the round's own records) are never exported. Decisions whose primary subject was
 * superseded (replaced in a later review round) are excluded. Reuse records (`isReuseRecord`) are
 * neither judgments nor lines: they only feed provenance filtering (via the task's decisions).
 * Internal stakeholder records (`isInternalRecord`, `isInternalFeedback`, `stakeholderLines`) are
 * excluded unless `includeUploads`, like upload-derived ones. So is, by its target, a rating of a persona
 * that holds internal knowledge (`isInternalPersona`): unless `includeUploads` it joins no line, by none
 * of the rules above, and when that kept it out of a line that is exported it is counted once among the
 * other lines left out, under `internal`.
 */
export function exportTrainingData(workspaceId: string, deps: { store: Store }, includeUploads = false): string {
  return exportTrainingDataWithSummary(workspaceId, deps, includeUploads).jsonl;
}

/**
 * `exportTrainingData` plus its summary (design §12 ruling, "visible cost"): how many judgments (and
 * other lines) the default exclusion left out, by cause. Computed here, at export time; nothing is
 * stored.
 */
export function exportTrainingDataWithSummary(
  workspaceId: string,
  deps: { store: Store },
  includeUploads = false,
): { jsonl: string; summary: ExportSummary } {
  const { store } = deps;
  const ratings = store.ratings.list({ workspaceId });
  // Stakeholder design §7: withheld own-stakeholder research is exported as served (payload withheld).
  const w = withholding(store);
  // Planted-defect audits (design 2026-11-26-review-signals-design.md §3.8 rule 2): a plant run and its
  // Decisions are not exported at all (other audit Decisions are exported tagged).
  const plantRuns = plantRunIds(store, [workspaceId]);
  const decisions = store.decisions
    .list({ workspaceId })
    .filter((d) => !plantRuns.has(d.agentRunId))
    .map((d) => w.servedDecision(d));
  // KS-2: + materialized / resolved flags; KS-6: + upload-exposed runs and what they produced.
  const uploads = includeUploads ? undefined : exportExclusion(store);
  const tally = new ExclusionTally(includeUploads);
  // Ratings that are internal by their target, and those of them kept out of a line that is exported.
  const internalRatings = new Set(uploads ? ratings.filter((r) => isInternalPersona(store, r.targetId)).map((r) => r.id) : []);
  const withheldRatings = new Set<string>();

  const judgments = new Map<string, Decision[]>();
  for (const d of decisions) {
    if (d.kind === 'persona_feedback' || isReuseRecord(d) || isFlowRankingRecord(d)) continue;
    const s = primarySubject(d);
    if (s) judgments.set(s, [...(judgments.get(s) ?? []), d]);
  }

  // Per-task evidence is the same for every decision of the task's runs: compute it once.
  const taskEvidenceCache = new Map<string, string[]>();
  const taskEvidenceOf = (id: string): string[] => {
    let ev = taskEvidenceCache.get(id);
    if (!ev) {
      ev = taskEvidence(store, id);
      taskEvidenceCache.set(id, ev);
    }
    return ev;
  };

  const lines: string[] = [];
  for (const decision of decisions) {
    if (isReuseRecord(decision) || isFlowRankingRecord(decision)) continue;
    // Upload provenance (WP-A, KS-2) and upload exposure (KS-6), with the cause counted (§12 ruling);
    // `internal` (stakeholder records) last, as `EXCLUSION_CAUSES` orders them.
    const cause = uploads
      ? (judgmentCause(store, decision, uploads, taskEvidenceOf) ?? (isInternalRecord(store, decision) ? 'internal' : undefined))
      : undefined;
    if (cause) {
      tally.judgment(cause);
      continue;
    }
    if (isSuperseded(store, primarySubject(decision))) continue;
    // save_hypothesis decisions name their symptom as primary subject; the hypothesis itself decides.
    const hypothesisId = (decision.payload as { hypothesisId?: unknown } | null)?.hypothesisId;
    if (typeof hypothesisId === 'string' && isSuperseded(store, hypothesisId)) continue;
    const self = (r: Rating) => r.targetType === 'decision' && r.targetId === decision.id;
    let joined: Rating[];
    if (decision.kind === 'persona_feedback') {
      const target = feedbackTargetId(decision);
      joined = ratings.filter((r) => self(r) || (r.targetType === 'persona_feedback' && r.targetId === target));
    } else {
      const subject = primarySubject(decision);
      const refs = new Set(decision.refs);
      joined = ratings.filter((r) => {
        if (self(r)) return true;
        if (r.targetType === 'persona_feedback' || r.targetType === 'decision' || isPersonaLearningRecord(decision) || isFollowSave(decision)) return false;
        if (subject) return r.targetId === subject && judgmentFor(judgments, r)?.id === decision.id;
        return refs.has(r.targetId);
      });
    }
    if (internalRatings.size) {
      joined = joined.filter((r) => {
        if (!internalRatings.has(r.id)) return true;
        withheldRatings.add(r.id);
        return false;
      });
    }
    const status = finalReviewStatus(store, decision);
    // Learning loop WP-F: experiment / audit judgments are marked, so consumers can keep them apart.
    const tags = decisionTags(store, decision.id);
    // Review council: a member's Decisions are marked, so they are not counted as further reviews of the
    // task; the round's review is the `council_review` Decision (an ordinary line).
    const member = councilMemberOf(store, decision.agentRunId);
    const council = member ? { councilMember: member.member, councilRoundId: member.roundId } : {};
    lines.push(JSON.stringify({ type: 'decision', decision, ratings: joined, ...(status ? { finalReviewStatus: status } : {}), ...tags, ...council }));
  }
  for (let i = 0; i < withheldRatings.size; i++) tally.other('internal');
  lines.push(...humanFeedbackLines(store, workspaceId, uploads, taskEvidenceOf, tally, plantRuns));
  lines.push(...knowledgeLines(store, workspaceId, uploads, tally, w, plantRuns)); // KS-6
  lines.push(...stakeholderLines(store, workspaceId, !!uploads, tally));
  return { jsonl: lines.length ? `${lines.join('\n')}\n` : '', summary: tally.summary() };
}

// ---------------------------------------------------------------------------
// Learning loop WP-A: human feedback in the export

const DECISION_ID = /\bdec_[0-9A-Z]{26}\b/g;

/** Decisions cited by id in `d` (e.g. the `sources` of an applied prompt patch, a feedback event's rated decision). */
function citedDecisions(store: Store, d: Decision): Decision[] {
  const out: Decision[] = [];
  for (const m of JSON.stringify([d.refs, d.payload ?? null]).matchAll(DECISION_ID)) {
    const cited = m[0] === d.id ? undefined : store.decisions.get(m[0]);
    if (cited) out.push(cited);
  }
  return out;
}

/**
 * Why the export leaves judgment `d` out by default, if it does (first cause in `EXCLUSION_CAUSES`
 * order): its provenance (`expandedRefs`, and that of decisions it cites, WP-A) reaches an internal
 * upload or upload-derived item; it was written by an upload-exposed run (or cites a judgment of one);
 * its provenance reaches the TASK of an exposed run (the task's reviews and deliverable decisions); or
 * it cites an OUTPUT of such a task (directly, through a referenced record's citation edges, or because
 * its task's outputs cite one).
 */
function judgmentCause(store: Store, d: Decision, ex: ExportExclusion, taskEvidenceOf: (id: string) => string[]): ExclusionCause | undefined {
  const own = expandedRefs(store, d, taskEvidenceOf);
  const cited = citedDecisions(store, d);
  const citedRefs = cited.flatMap((c) => expandedRefs(store, c, taskEvidenceOf));
  if (own.some((id) => ex.uploadDerived(id)) || citedRefs.some((id) => ex.uploadDerived(id))) return 'cites_upload';
  if (ex.runExposed(d.agentRunId) || cited.some((c) => ex.runExposed(c.agentRunId))) return 'exposed_run';
  const ids = [...own, ...citedRefs];
  // A task whose outputs cite an output of an exposed task goes like a task whose outputs cite an
  // upload: its judgments (reviews, deliverable, other saves) are left out (design §12, wave-2 ruling).
  return firstCause([...ids.map((id) => ex.exposedCause(id)), ...ids.filter((id) => id.startsWith('tsk_')).map((id) => ex.taskCitesExposedOutput(id))]);
}

const TERMINAL = new Set(['verified', 'unverified', 'failed', 'superseded']);

/** Final review status of the output a decision judges, else of its run's task (terminal statuses only). */
function finalReviewStatus(store: Store, d: Decision): string | undefined {
  const p = (d.payload ?? {}) as Record<string, unknown>;
  const subject = typeof p.hypothesisId === 'string' ? p.hypothesisId : primarySubject(d);
  // Review council: a council round's Decision has no agent run; it names its task.
  return outputStatus(store, subject) ?? taskStatus(store, store.agentRuns.get(d.agentRunId)?.taskId ?? councilReviewOf(d)?.taskId);
}

function outputStatus(store: Store, id: string | undefined): string | undefined {
  if (!id) return undefined;
  const item = outputOf(store, id);
  return item?.status && TERMINAL.has(item.status) ? item.status : undefined;
}

function taskStatus(store: Store, taskId: string | undefined): string | undefined {
  const status = taskId ? store.tasks.get(taskId)?.status : undefined;
  return status && TERMINAL.has(status) ? status : undefined;
}

/** A Decision-shaped view of a human record, so the decision provenance rules (`expandedRefs`) apply to it. */
function pseudoDecision(workspaceId: string, agentRunId: string | undefined, refs: string[], payload: unknown): Decision {
  return {
    id: 'pseudo', workspaceId, agentRunId: agentRunId ?? '', role: 'orchestrator', model: { provider: 'claude', model: 'none' },
    kind: 'decision', payload, refs, promptVersion: 'n/a', createdAt: '',
  };
}

/**
 * Earliest time an internal upload of the workspace's business tree was stored, if any. The
 * interviewer is told about uploads and may read them (reads are not logged), so its turns from then
 * on are treated as upload-derived.
 */
function firstUploadAt(store: Store, workspaceId: string, uploads: Set<string>): string | undefined {
  const root = store.workspaces.get(workspaceId) ? rootOf(store, workspaceId) : workspaceId;
  const tree = new Set([root, ...descendants(store, root).map((w) => w.id), workspaceId]);
  let first: string | undefined;
  for (const id of uploads) {
    const a = store.artifacts.get(id);
    if (a && tree.has(a.workspaceId) && (first === undefined || a.capturedAt < first)) first = a.capturedAt;
  }
  return first;
}

/**
 * Human feedback lines of the export (after the decision lines):
 * - `{type: 'request_answer', request}`: answered user requests (who, when, response);
 * - `{type: 'interview_turn', turn}`: the interview transcript, each turn linked to its interviewer
 *   run (`turn.agentRunId`);
 * - `{type: 'feedback_event', feedbackEvent, finalReviewStatus?}`: every feedback event, with the
 *   final review status of the output it acted on.
 * Upload provenance (unless `includeUploads`, i.e. `uploads` undefined): a request is left out when
 * its text, task or run rests on an upload; a turn when its text cites an upload, its run's
 * decisions rest on one, or (agent turns) an upload of the tree existed when it was written; a
 * feedback event when its before/after/reason, its target (evidence, task) or its agent run rests on
 * one — including decisions it cites (e.g. a prompt patch's rated sources).
 */
function humanFeedbackLines(
  store: Store,
  workspaceId: string,
  uploads: ExportExclusion | undefined,
  taskEvidenceOf: (id: string) => string[],
  tally: ExclusionTally,
  plantRuns: ReadonlySet<string> = new Set(),
): string[] {
  const causeOf = (d: Decision): ExclusionCause | undefined => (uploads ? judgmentCause(store, d, uploads, taskEvidenceOf) : undefined);
  const lines: string[] = [];

  for (const request of store.userRequests.list({ workspaceId })) {
    if (request.status === 'pending') continue;
    const cause = causeOf(pseudoDecision(workspaceId, request.agentRunId, request.taskId ? [request.taskId] : [], requestText(request)));
    if (cause) {
      tally.other(cause);
      continue;
    }
    lines.push(JSON.stringify({ type: 'request_answer', request }));
  }

  const runCauses = new Map<string, ExclusionCause | undefined>();
  const runCause = (runId: string) => {
    if (!runCauses.has(runId)) runCauses.set(runId, firstCause(store.decisions.list({ agentRunId: runId }).map(causeOf)));
    return runCauses.get(runId);
  };
  const uploadSince = uploads ? firstUploadAt(store, workspaceId, uploads) : undefined;
  for (const turn of store.interview.list({ workspaceId })) {
    const cause = uploads ? turnCause(turn, uploadSince, runCause, causeOf, workspaceId) : undefined;
    if (cause) {
      tally.other(cause);
      continue;
    }
    lines.push(JSON.stringify({ type: 'interview_turn', turn }));
  }

  for (const e of listFeedback(store, { workspaceId })) {
    if (e.agentRunId && plantRuns.has(e.agentRunId)) continue; // planted-defect audits: never exported
    const cause =
      causeOf(feedbackPseudoDecision(store, e)) ??
      // Evidence-changed flags: an action on an upload-derived flag is upload-derived, whatever its target.
      (uploads && flagEventUploadDerived(store, e, (id) => uploads.has(id)) ? 'cites_upload' : undefined) ??
      // Entity merges and renames: every name the event carries is judged by its attestations now (round 11, F16).
      (uploads ? entityEventCause(store, e, uploads) : undefined) ??
      (uploads && isInternalFeedback(store, e) ? 'internal' : undefined);
    if (cause) {
      tally.other(cause);
      continue;
    }
    const status = outputStatus(store, e.targetId);
    // An action on a flag carries the flag's id and status, never the flag (`flagEventForExport`).
    lines.push(JSON.stringify({ type: 'feedback_event', feedbackEvent: flagEventForExport(e), ...(status ? { finalReviewStatus: status } : {}) }));
  }
  return lines;
}

/**
 * Why an entity merge or rename event is left out for a name it carries (review signals council round 11,
 * privacy/F16): each name of its before and after (the entities' names and aliases, the previous name) is judged on
 * the event's entity by the references written with it (`entityNameIsUploadOnly`), with the exclusion of this export,
 * so a name public at the merge whose only source is classified later takes the event out. `cites_upload` when an
 * upload-derived record is why; `exposed_output` when exposure is.
 */
function entityEventCause(store: Store, e: FeedbackEvent, ex: ExportExclusion): ExclusionCause | undefined {
  if (e.kind !== 'entity_merge' && e.kind !== 'entity_rename') return undefined;
  const names: string[] = [];
  const take = (v: unknown) => {
    const x = (v ?? {}) as { name?: unknown; aliases?: unknown };
    if (typeof x.name === 'string') names.push(x.name);
    if (Array.isArray(x.aliases)) for (const a of x.aliases) if (typeof a === 'string') names.push(a);
  };
  for (const side of [e.beforeJson, e.afterJson]) {
    const v = (side ?? {}) as { survivor?: unknown; loser?: unknown };
    take(v);
    take(v.survivor);
    take(v.loser);
  }
  const upload = (n: string, excluded: (id: string) => boolean) => entityNameIsUploadOnly(store, e.targetId, n, excluded);
  if (names.some((n) => upload(n, (id) => ex.uploadDerived(id)))) return 'cites_upload';
  return names.some((n) => upload(n, (id) => ex.has(id))) ? 'exposed_output' : undefined;
}

const requestText = (r: UserRequest) => ({ site: r.site ?? null, details: r.details, response: r.response ?? null });

function turnCause(
  turn: InterviewTurn,
  uploadSince: string | undefined,
  runCause: (runId: string) => ExclusionCause | undefined,
  causeOf: (d: Decision) => ExclusionCause | undefined,
  workspaceId: string,
): ExclusionCause | undefined {
  const text = causeOf(pseudoDecision(workspaceId, undefined, [], { text: turn.text }));
  if (text) return text;
  if (turn.role !== 'agent') return undefined;
  if (uploadSince !== undefined && turn.createdAt >= uploadSince) return 'cites_upload';
  if (!turn.agentRunId) return undefined;
  return causeOf(pseudoDecision(workspaceId, turn.agentRunId, [], null)) ?? runCause(turn.agentRunId); // KS-6: exposed run
}

function feedbackPseudoDecision(store: Store, e: FeedbackEvent): Decision {
  const refs = [e.targetId];
  if (e.targetType === 'user_request') {
    const taskId = store.userRequests.get(e.targetId)?.taskId;
    if (taskId) refs.push(taskId);
  }
  return pseudoDecision(e.workspaceId, e.agentRunId, refs, { before: e.beforeJson ?? null, after: e.afterJson ?? null, reason: e.reason ?? null });
}

// ---------------------------------------------------------------------------
// Knowledge store KS-0: the export's upload expansion is the authority for the materialized
// `upload_derived` flags (design §12). The backfill and tests use these so flag and expansion agree.

/** Ids of internal uploads, across all workspaces (same set the export excludes by). */
export function internalUploadIds(store: Store): Set<string> {
  return uploadIds(store);
}

/** Whether the evidence of item `id`, as the export expands it (`evidenceOf`), includes an internal upload. */
export function evidenceIncludesUpload(store: Store, id: string, uploads: Set<string> = uploadIds(store)): boolean {
  return evidenceOf(store, id).some((e) => uploads.has(e));
}
// --- end knowledge store KS-0 ---------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Knowledge store KS-2: the export read path also honours the materialized `upload_derived` flags
// (design §12; KS-2 ruling). The reference expansion above only sees artifact ids an item's own
// evidence names, so a fact flagged through a confirmation / replacement / retraction observation,
// a later lineage version, a text duplicate of an upload, or a record citing any of these, would
// pass it. Every id the expansion reaches is therefore ALSO checked with `itemIsUploadDerived`
// (stored flags of artifacts, chunks and findings; records resolved through what they cite).
// `explainUploadDerived` (knowledge/uploadCause.ts) explains such an exclusion.

/**
 * The upload ids, plus every id that is upload-derived now (`has` only; iteration = the uploads). One provenance walk
 * (`walk`) answers every question of one export, so each record is judged once.
 */
class UploadExclusionSet extends Set<string> {
  private readonly memo = new Map<string, boolean>();
  protected readonly walk: ProvenanceWalk = newProvenanceWalk();
  constructor(
    protected readonly exportStore: Store,
    uploads: Set<string>,
  ) {
    super(uploads);
  }
  override has(id: string): boolean {
    if (super.has(id)) return true;
    // Set's constructor calls `add` before the memo exists; `has` is only called afterwards.
    let v = this.memo.get(id);
    if (v === undefined) {
      v = itemIsUploadDerived(this.exportStore, id, this.walk);
      this.memo.set(id, v);
    }
    return v;
  }
}

/** What the export excludes by (unless `includeUploads`): internal uploads and anything upload-derived. */
export function uploadExclusionSet(store: Store): Set<string> {
  return new UploadExclusionSet(store, uploadIds(store));
}
// --- end knowledge store KS-2 ---------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Knowledge store KS-6 (design §12 "Upload exposure", §13) with the integration ruling on §12: a run
// that was SHOWN upload-derived text — by a read tool or its assembled prompt (`runIsUploadExposed`) —
// is upload-exposed, even when it cited nothing. By default (unless `includeUploads`) the export
// leaves out, and nothing more (the BOUND):
// - every judgment of an exposed run (decisions, and the feedback events / requests / interview turns
//   tied to that run);
// - what such a run's TASK produced: the task itself (so the review and deliverable decisions of the
//   task, whose text may carry what the exposed run read) and the task's outputs (findings,
//   recommendations, personas, competitors, hypotheses);
// - later judgments that CITE one of those outputs, treated like an upload-derived artifact in the
//   expansion (wave-2 ruling): by id, through a record they reference that cites it along citation
//   edges (a recommendation's findings, an observation's fact; as deep as `itemIsUploadDerived`
//   goes), or because their TASK's outputs cite it (then every judgment of that task: its reviews,
//   deliverable and other saves). That task's other outputs are not tainted, so a judgment citing
//   only those is exported. A later run that is merely SHOWN such an output (search, card, briefing)
//   is not exposed by that alone; its reads are exported. Text this branch serves and judges by who wrote
//   it is the exception (review signals council round 14, direction A): an artifact whose labels such a
//   run wrote, a step's expected text, an entity name only excluded records attest. A run shown one is
//   exposed, because the read path asks the same predicate (`servedIsUploadDerived`, `itemIsExcluded`).
// Exposure is computed at query time from the retrieval log, by the provenance walk the read path uses too
// (`knowledge/provenance.ts`); no flag is stored. Known limit: text a later run paraphrased from such an
// output without citing it, and that is carried on two tasks later, is not caught.
// The summary (`ExportSummary`) counts what was left out, by cause.
// New lines: `{type: 'retrieval_event', retrievalEvent, uses}` and `{type: 'fact_observation',
// observation}`, under the same rules (see `knowledgeLines`).

/** Why the export leaves a line out by default, in precedence order (first match counts). */
export type ExclusionCause = 'cites_upload' | 'exposed_run' | 'exposed_task' | 'exposed_output' | 'internal';

/** The causes in precedence order, with their labels (shown by the API and the web export UI). */
export const EXCLUSION_CAUSES: ReadonlyArray<{ cause: ExclusionCause; label: string }> = [
  { cause: 'cites_upload', label: 'cites an upload' },
  { cause: 'exposed_run', label: 'exposed run' },
  { cause: 'exposed_task', label: 'task of an exposed run' },
  { cause: 'exposed_output', label: 'references an output of such a task' },
  { cause: 'internal', label: 'internal stakeholder statements and what rests on them' },
];

const CAUSE_RANK = new Map(EXCLUSION_CAUSES.map((c, i) => [c.cause, i]));

/** The highest-precedence cause among `causes`, if any. */
function firstCause(causes: Iterable<ExclusionCause | undefined>): ExclusionCause | undefined {
  let best: ExclusionCause | undefined;
  for (const c of causes) if (c && (best === undefined || CAUSE_RANK.get(c)! < CAUSE_RANK.get(best)!)) best = c;
  return best;
}

export type ExclusionCount = { total: number; byCause: Array<{ cause: ExclusionCause; label: string; count: number }> };

/** What the default exclusion cost in one export (design §12 ruling, "visible cost"). */
export type ExportSummary = {
  includeUploads: boolean;
  /** Judgments (decision lines) left out, by cause. */
  excludedJudgments: ExclusionCount;
  /**
   * Other lines left out (request answers, interview turns, feedback events, retrieval events, fact
   * observations), by cause. Under `internal` also each rating of a persona that holds internal knowledge
   * that was kept out of an exported decision line (it is no line of its own; counted once).
   */
  excludedOtherLines: ExclusionCount;
  note: string;
};

class ExclusionTally {
  private readonly judgments = new Map<ExclusionCause, number>();
  private readonly others = new Map<ExclusionCause, number>();
  constructor(private readonly includeUploads: boolean) {}
  judgment(c: ExclusionCause): void {
    this.judgments.set(c, (this.judgments.get(c) ?? 0) + 1);
  }
  other(c: ExclusionCause): void {
    this.others.set(c, (this.others.get(c) ?? 0) + 1);
  }
  summary(): ExportSummary {
    const count = (m: Map<ExclusionCause, number>): ExclusionCount => {
      const byCause = EXCLUSION_CAUSES.map(({ cause, label }) => ({ cause, label, count: m.get(cause) ?? 0 }));
      return { total: byCause.reduce((a, c) => a + c.count, 0), byCause };
    };
    const j = count(this.judgments);
    const o = count(this.others);
    const note = this.includeUploads
      ? 'Exported with includeUploads: nothing was left out for uploads or upload exposure.'
      : j.total + o.total === 0
        ? 'Nothing was left out for uploads or upload exposure.'
        : `Left out by default: ${j.total} judgment(s) and ${o.total} other line(s). Export with includeUploads to include them.`;
    return { includeUploads: this.includeUploads, excludedJudgments: j, excludedOtherLines: o, note };
  }
}

/**
 * `UploadExclusionSet` plus upload exposure: `has` also answers for exposed runs and tasks and their outputs. Every
 * answer is the one predicate of reads and the export (`itemIsExcluded` and its parts, judged now in one provenance walk
 * per export; review signals council round 14, direction A): nothing here is a second copy of the rule.
 */
class ExportExclusion extends UploadExclusionSet {
  private readonly causeMemo = new Map<string, ExclusionCause | undefined>();

  /** Internal upload or upload-derived now (KS-2), without exposure. */
  uploadDerived(id: string): boolean {
    return super.has(id);
  }

  /**
   * Logged read `retrievalEventId` was shown upload-derived text, judged by what it listed and the pieces it served
   * (`retrievalIsUploadDerived`, the writer-aware rule of the replay), whoever read: a user's read too (council round 17).
   */
  readUploadDerived(retrievalEventId: string): boolean {
    return retrievalIsUploadDerived(this.exportStore, retrievalEventId, this.walk);
  }

  /** The agent run was shown upload-derived text (`runIsUploadExposed`). */
  runExposed(agentRunId: string | undefined): boolean {
    return !!agentRunId && runIsUploadExposed(this.exportStore, agentRunId, this.walk);
  }

  /**
   * Exposure cause of an id: an exposed run, the task of one (`taskIsUploadExposed`), or an output of such a task or a
   * record citing one along its citation edges (`itemIsExposedOutput`; wave-2 ruling: an exposed task's output is
   * treated like an upload-derived artifact). Being shown an output never counts; only citing it does.
   */
  exposedCause(id: string): ExclusionCause | undefined {
    if (this.causeMemo.has(id)) return this.causeMemo.get(id);
    const store = this.exportStore;
    const c = store.tasks.get(id)
      ? taskIsUploadExposed(store, id, this.walk) ? 'exposed_task' : undefined
      : this.runExposed(id)
        ? 'exposed_run'
        : itemIsExposedOutput(store, id, this.walk) ? 'exposed_output' : undefined;
    this.causeMemo.set(id, c);
    return c;
  }

  /**
   * A task that is not itself exposed but whose outputs (`associatedOutputs`: what it saved or cited in
   * its decisions) cite an output of an exposed task: `exposed_output`. Like a task whose outputs cite
   * an upload (`taskEvidence`), its judgments are left out; its other outputs are not tainted.
   */
  taskCitesExposedOutput(taskId: string): ExclusionCause | undefined {
    const key = `task-cites:${taskId}`;
    if (this.causeMemo.has(key)) return this.causeMemo.get(key);
    let c: ExclusionCause | undefined;
    const task = this.exportStore.tasks.get(taskId);
    if (task && !taskIsUploadExposed(this.exportStore, taskId, this.walk)) {
      const ids = allOutputs(associatedOutputs(this.exportStore, task)).map((x) => x.id);
      c = ids.some((x) => this.exposedCause(x) !== undefined) ? 'exposed_output' : undefined;
    }
    this.causeMemo.set(key, c);
    return c;
  }

  /** Exposed run or task, an output of such a task, or a record citing one. */
  exposedItem(id: string): boolean {
    return this.exposedCause(id) !== undefined;
  }

  override has(id: string): boolean {
    return super.has(id) || this.exposedItem(id);
  }
}

/** What the export excludes by (unless `includeUploads`): uploads, upload-derived items, upload exposure. */
export function exportExclusion(store: Store): ExportExclusion {
  return new ExportExclusion(store, uploadIds(store));
}

/**
 * Knowledge lines of the export (after the human feedback lines), for the workspace's rows:
 * - `{type: 'retrieval_event', retrievalEvent, uses}`: every logged read (query redacted at write
 *   time) with the uses its results got (`retrieval_uses`). Left out by default when the read was
 *   flagged upload-derived or any returned id is upload-derived now, when what it listed and the pieces it
 *   served expose a reader now (`retrievalIsUploadDerived`, the writer-aware replay: a caption or name whose
 *   writer was classified later, a user's read too; council round 17), when its run (its query is that
 *   run's text) or task is upload-exposed, or when a result it USED is an output of an exposed task.
 *   A result that was only returned (shown) leaves the read in (the bound).
 * - `{type: 'fact_observation', observation}`: every create / confirm / replace / retract
 *   observation. Left out by default when it is upload-derived (its fact or any cited artifact), its
 *   prior version is, its run or task is upload-exposed, or its fact / prior is an exposed output.
 */
function knowledgeLines(
  store: Store, workspaceId: string, uploads: ExportExclusion | undefined, tally: ExclusionTally, w: Withholding, plantRuns: ReadonlySet<string> = new Set(),
): string[] {
  const k = knowledgeRepos(store);
  const lines: string[] = [];
  for (const ev of k.retrievalEvents.list({ workspaceId })) {
    if (ev.agentRunId && plantRuns.has(ev.agentRunId)) continue; // planted-defect audits: a plant run's reads are not exported
    // Stakeholder personas: withheld research and withheld page copies are not exported at all while withheld.
    if (w.run(ev.agentRunId) || ev.resultIds.some((r) => w.artifact(r.id))) continue;
    const uses = k.retrievalUses.list({ retrievalEventId: ev.id }).map((u) => ({ itemId: u.itemId, usedByKind: u.usedByKind, usedById: u.usedById }));
    if (uploads) {
      const cause =
        ev.uploadDerived || ev.resultIds.some((r) => uploads.uploadDerived(r.id)) || uploads.readUploadDerived(ev.id)
          ? 'cites_upload'
          : uploads.runExposed(ev.agentRunId)
            ? 'exposed_run'
            : firstCause([ev.taskId ? uploads.exposedCause(ev.taskId) : undefined, ...uses.map((u) => uploads.exposedCause(u.itemId))]);
      if (cause) {
        tally.other(cause);
        continue;
      }
    }
    // A name reference of the round 13 form holds the name's text in its id (council round 14, privacy/F21): left out.
    const retrievalEvent = ev.resultIds.some((r) => isTextNameRef(r.id)) ? { ...ev, resultIds: ev.resultIds.filter((r) => !isTextNameRef(r.id)) } : ev;
    lines.push(JSON.stringify({ type: 'retrieval_event', retrievalEvent, uses }));
  }
  for (const o of k.factObservations.list({ workspaceId })) {
    if (w.run(o.agentRunId) || o.evidence.some((e) => w.artifact(e))) continue; // stakeholder personas
    if (uploads) {
      const cause =
        uploads.uploadDerived(o.id) || uploads.uploadDerived(o.findingId) || (o.priorFindingId && uploads.uploadDerived(o.priorFindingId)) ||
        o.evidence.some((e) => uploads.uploadDerived(e))
          ? 'cites_upload'
          : uploads.runExposed(o.agentRunId)
            ? 'exposed_run'
            : firstCause([
                o.taskId ? uploads.exposedCause(o.taskId) : undefined,
                o.taskId ? uploads.taskCitesExposedOutput(o.taskId) : undefined, // Opus finding 3: the task rule
                uploads.exposedCause(o.id),
                uploads.exposedCause(o.findingId),
                o.priorFindingId ? uploads.exposedCause(o.priorFindingId) : undefined,
                ...o.evidence.map((e) => uploads.exposedCause(e)),
              ]);
      if (cause) {
        tally.other(cause);
        continue;
      }
    }
    lines.push(JSON.stringify({ type: 'fact_observation', observation: o }));
  }
  return lines;
}
// --- end knowledge store KS-6 ---------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Stakeholder personas (design 2026-11-15-stakeholder-personas-design.md §9, §11): the user's
// statements, the question round and the simulated reads are internal. Like upload-derived text they
// are left out by default (counted under `internal`) and exported only with `includeUploads`, as
// `{type: 'stakeholder_statement', statement}`, `{type: 'stakeholder_question', question}` and
// `{type: 'stakeholder_read', read}` lines (after the knowledge lines).

function stakeholderLines(store: Store, workspaceId: string, excluded: boolean, tally: ExclusionTally): string[] {
  const repos = stakeholderRepos(store);
  const rows: Array<Record<string, unknown>> = [
    ...repos.statements.list({ workspaceId }).map((statement) => ({ type: 'stakeholder_statement', statement })),
    ...repos.questions.list({ workspaceId }).map((question) => ({ type: 'stakeholder_question', question })),
    // A hidden stakeholder's read is never served, not even with the switch (design §7).
    ...repos.reads
      .list({ workspaceId })
      .filter((read) => {
        const p = store.personas.get(read.personaId);
        return !p || !isHidden(p);
      })
      .map((read) => ({ type: 'stakeholder_read', read })),
  ];
  if (!excluded) return rows.map((r) => JSON.stringify(r));
  for (let i = 0; i < rows.length; i++) tally.other('internal');
  return [];
}
