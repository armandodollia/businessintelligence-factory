import type { BifConfig } from '../config/schema.js';
import { reviewerFor } from '../config/load.js';
import { AbortError } from '../events.js';
import type { RunOutcome } from '../harness/supervisor.js';
import { getRunOutputs, validScore, type ReviewIssue } from '../harness/tools/handlers.js';
import { loadPrompt, promptVersion } from '../prompts/index.js';
import { calibrationScope } from '../scoring/calibration.js';
import { escalationRerunSection, ESCALATION_KIND, latestRerun } from '../escalation/context.js'; // WP-D
import { policyDenialsSection } from '../policy/policyEvents.js'; // WP-D
import type { Finding, Persona, Role, Task, TaskType } from '../types.js';
import { sameTree } from '../workspace/tree.js';
import { recordHarnessDecision, runAgent, throwIfAborted, type AgentKind, type ResearchDeps } from './deps.js';
import { reviewRunAccess } from './reviewAccess.js';
import { allOutputs, applyTaskStatus, currentOutputIds, taskOutputs } from './outputs.js';
import { reapplyHeldSaves } from './resaves.js'; // review signals council round 15: a resumed review's saves
import { recordTaskEndOutcomes, taskLastReviewDecision } from '../learning/outcomes.js';
import { maxReasserts, recordReviewRound, recordRevisionResponses, reviewerDisputeSection, workerDisputeSection } from '../learning/reviewIssues.js';
import { workerSystemPrompt, reviewerSystemPrompt } from './systemPrompts.js';
import { formerColleagues, stakeholderTaskSection } from '../stakeholders/personas.js'; // stakeholder personas
import { holdsInternal } from '../stakeholders/kinds.js';
import { pageTextServed, quoteServed, servedSourceAddress } from '../stakeholders/withheld.js';
import { defaultConfig } from '../config/schema.js'; // KS-2
import { liveObservations, reviewFactContext, type ReviewFactContext } from '../knowledge/factReview.js'; // KS-2
import { inSlice, type ReviewSlice } from '../knowledge/readCommon.js'; // KS-4
import { citedItemOpenable } from '../knowledge/tools.js';
import { briefingBudget, fitBriefing, promptReadsOf, synthesisBriefing, taskRecheckFactIds, workerBriefing, type BriefLine, type Briefing } from '../knowledge/briefing.js'; // KS-5
import type { PromptRead } from '../knowledge/promptReads.js'; // KS-5
import { servedLine } from '../knowledge/texts.js'; // KS-5
import { entityNamePiece, expectedPiece, itemIsUploadDerived, piecesUploadDerived, type ServedPiece } from '../knowledge/provenance.js'; // flow records
import { experimentWorkerPrompt, isExperimentTask } from '../learning/runTags.js'; // learning loop WP-F
import { retireExperimentOutputs } from './outputs.js'; // learning loop WP-F
// Flow records: the reviewer sees a task's flows (steps, check answers) and review mentions.
import { activeChecklists, FlowCatalogError } from '../flows/catalog.js';
import { flowChecks } from '../flows/checks.js';
import { flowSteps } from '../flows/flows.js';
import { mismatchLabel } from '../flows/friction.js';
import { flowRepos } from '../flows/repos.js';
import type { Flow, FlowCheck, FlowStep, ReviewMention } from '../flows/types.js';
import type { Store } from '../store/db.js';
import { knowledgeRepos } from '../store/repos.js';
// Review council: a council stage's round, and what the worker is shown of it.
import { councilStep } from '../council/round.js';
import { councilFor } from '../council/settings.js';
import { councilRounds } from '../council/store.js';
import type { MergedIssue } from '../council/merge.js';
// Planted-defect audits (design 2026-11-26-review-signals-design.md §3.3): a plant run reads the planted field.
import { overlayDeliverable, overlayFinding, overlayPersona, overlayRecommendation, overlaySteps } from '../learning/plants/overlay.js';
import type { OutputOverlay } from '../learning/plants/types.js';

/** Issue description used when a reviewer run produced no valid `submit_review`. */
export const MALFORMED_REVIEW_ISSUE = 'reviewer produced no valid review';

/** Worker steps (initial work or a revision) are attempted at most this many times. */
export const WORKER_STEP_ATTEMPTS = 2;

/** Effective loop settings for a task type (per-task-type overrides win). */
export function loopSettings(type: TaskType, config: BifConfig): { maxRounds: number; passThreshold: number } {
  const o = config.loop.perTaskType[type];
  return {
    maxRounds: o?.maxRounds ?? config.loop.maxRounds,
    passThreshold: o?.passThreshold ?? config.loop.passThreshold,
  };
}

/** The role that executes a task: synthesis tasks need `save_recommendation`. */
export function roleForTask(task: Pick<Task, 'type'>): Role {
  return task.type === 'synthesize_recommendations' ? 'synthesizer' : 'worker';
}

/** Longest output text (claim, summary, hypothesis) shown to a reviewer (chars, after redaction). */
const OUTPUT_TEXT = 1500;

export type ReviewContext = {
  /** Evidence artifact ids of the task's current outputs (transitively) that its reviewer can read. */
  evidence: string[];
  /** Evidence ids of those outputs held back from its reviewer (another task's withheld page copies: `pageTextServed`). */
  withheld: string[];
  /** Prompt section with the content of the task's submitted outputs (empty when it has none). */
  outputs: string;
  /** Knowledge store KS-2: prior claims, confirmations / retractions and quotes shown (logged as a read). */
  knowledge?: ReviewFactContext;
  /** KS-5: the outputs section is a briefing (redacted, cut, fenced, budgeted); its read is logged on the run. */
  outputsRead?: PromptRead;
};

/**
 * What the reviewer gets besides brief, criteria and deliverable (spec §7.2, task-scoped only): the
 * content of the task's current findings, recommendations, personas, competitors, hypotheses and
 * flows (with their steps and check answers; outputs of earlier rounds that were re-submitted or cited
 * by id in the deliverable included), the review mentions it saved, the findings cited by those
 * recommendations, and the evidence artifact ids reachable from all of these (step screenshots and
 * the mentions' stored copies included). For a `competitor_stakeholders` task also the public layers it
 * saved for the former colleagues it follows (stakeholder positions), with their evidence. Nothing else
 * of the workspace is included.
 *
 * Planted-defect audits: with an `overlay` (a plant run) the planted item's field is read as planted, in
 * the loaded rows and in the deliverable, so the reviewer reads one consistent output. Nothing is written.
 */
export function reviewContext(
  deps: Pick<ResearchDeps, 'store'> & Partial<Pick<ResearchDeps, 'config'>>,
  task: Task,
  role: Role = 'reviewer',
  overlay?: OutputOverlay,
): ReviewContext {
  const { store } = deps;
  const outputs = taskOutputs(store, task);
  const current = currentOutputIds(store, task, outputs);
  // The evidence context (which findings are cited, which artifact ids are offered) comes from the stored
  // rows; a plant's overlay changes only what the rows say when they are rendered (§3.3: a `wrong_citation`
  // plant must not change the evidence the prompt offers).
  const storedFindings = outputs.findings.filter((f) => current.has(f.id));
  const storedRecs = outputs.recommendations.filter((r) => current.has(r.id));
  const storedPersonas = outputs.personas.filter((p) => current.has(p.id));
  const competitors = outputs.competitors.filter((c) => current.has(c.id));
  const hypotheses = outputs.hypotheses.filter((h) => current.has(h.id));
  const flows = outputs.flows.filter((f) => current.has(f.id));
  const mentions = taskMentions(store, task);
  const ids = new Set<string>();
  for (const f of storedFindings) for (const a of f.evidence) ids.add(a);
  const own = new Set(storedFindings.map((f) => f.id));
  const storedCited: Finding[] = [];
  for (const r of storedRecs) {
    for (const fid of r.findingIds) {
      if (own.has(fid) || storedCited.some((c) => c.id === fid)) continue;
      const f = store.findings.get(fid);
      // Recommendations may cite findings of any node of the same business tree.
      if (f && sameTree(store, task.workspaceId, f.workspaceId)) storedCited.push(f);
    }
  }
  // Hypotheses cite findings (any node of the tree) and/or artifacts.
  for (const h of hypotheses) {
    for (const e of h.evidence) {
      const f = store.findings.get(e);
      if (!f) ids.add(e);
      else if (sameTree(store, task.workspaceId, f.workspaceId) && !own.has(f.id) && !storedCited.some((c) => c.id === f.id)) storedCited.push(f);
    }
  }
  for (const f of storedCited) for (const a of f.evidence) ids.add(a);
  for (const p of storedPersonas) for (const field of Object.values(p.profile)) for (const a of field.evidence) ids.add(a);
  for (const c of competitors) for (const a of c.evidence) ids.add(a);
  // Flow records: each flow's step screenshots; each review mention's stored copy.
  const storedSteps = new Map(flows.map((f) => [f.id, flowSteps(store, f.id)]));
  for (const steps of storedSteps.values()) for (const s of steps) if (s.artifactId) ids.add(s.artifactId);
  for (const m of mentions) ids.add(m.artifactId);
  // Stakeholder positions (design §7.1): the public layers this task saved for former colleagues it
  // follows. The persona is not the task's output (its profile and status are not the task's to
  // change), so the layer is shown here, with its evidence, and nothing else of the persona.
  const followed = followedColleagues(store, task);
  for (const p of followed) for (const a of layerEvidence(p, task.id)) ids.add(a);
  // What the rows say, as the reviewer reads them: with a plant's overlay applied.
  const findings = storedFindings.map((f) => overlayFinding(overlay, f));
  const recs = storedRecs.map((r) => overlayRecommendation(overlay, r));
  const personas = storedPersonas.map((p) => overlayPersona(overlay, p));
  const cited = storedCited.map((f) => overlayFinding(overlay, f));
  const stepsOf = new Map([...storedSteps].map(([id, steps]) => [id, overlaySteps(overlay, id, steps)]));

  // --- KS-5: the outputs are a briefing: every text redacted, then cut, then fenced; fitted to the role's
  // briefing budget (left-out ids are named: the reviewer may `expand` them, they are in its slice). ---
  const ws = task.workspaceId;
  const line = (text: string, n: number) => servedLine(store, ws, text, n);
  const lines: BriefLine[] = [];
  const add = (title: string, items: BriefLine[]) => {
    if (items.length) lines.push({ text: `### ${title}`, refs: [], upload: false, heading: true }, ...items);
  };
  const findingLine = (f: Finding, source = ''): BriefLine => ({
    text:
      `- [${f.id}] ${line(f.subject, 200)}: ${line(f.claim, OUTPUT_TEXT)}` +
      `${Object.keys(f.criteria).length ? ` (criteria: ${JSON.stringify(f.criteria)})` : ''} (evidence: ${f.evidence.join(', ')})${source}`,
    refs: [{ id: f.id, kind: 'fact' }], upload: f.uploadDerived === true,
  });
  const record = (id: string) => [{ id, kind: 'record' }];
  add('Findings saved by this task', findings.map((f) => findingLine(f)));
  add('Recommendations saved by this task', recs.map((r) => ({
    text: `- [${r.id}] ${line(r.title, 200)}: ${line(r.summary, OUTPUT_TEXT)}\n  criteria: ${JSON.stringify(r.criteria)}\n  cites findings: ${r.findingIds.join(', ')}`,
    refs: record(r.id), upload: false,
  })));
  add('Findings cited by these recommendations / hypotheses', cited.map((f) => findingLine(f, f.workspaceId !== task.workspaceId ? ` (source ${f.workspaceId})` : '')));
  add('Personas saved by this task', personas.map((p) => ({
    text: `- [${p.id}] ${line(p.slug, 120)} (${line(p.segment, 120)}; audience ${p.audience ?? 'external'})\n${Object.entries(p.profile)
      .map(([k, v]) => `  - ${k}: ${line(v.value, 400)} (confidence ${v.confidence}; evidence: ${v.evidence.join(', ')})`)
      .join('\n')}`,
    refs: record(p.id), upload: false,
  })));
  add('Public profiles of former colleagues saved by this task (what public sources show since they left)', followed.map((p) => {
    const evidence = layerEvidence(p, task.id);
    // What an earlier task saw of the position is not this task's to be reviewed for.
    const nowAt = positionSeenBy(p, task.id);
    return {
      text:
        `- [${p.id}] ${line(p.segment, 120)}${nowAt ? `\n  now at: ${line(nowAt.text, 200)}` : ''}\n` +
        Object.entries(p.publicProfile ?? {})
          .map(([k, v]) => `  - ${k}: ${line(v.value, 400)} (confidence ${v.confidence}; evidence: ${v.evidence.join(', ')})`)
          .join('\n'),
      // The read is of the pages the layer rests on, not of the persona's record (its profile is not shown).
      refs: evidence.map((id) => ({ id, kind: 'artifact' })), upload: evidence.some((id) => itemIsUploadDerived(store, id)),
    };
  }));
  add('Competitors saved by this task', competitors.map((c) => ({
    text:
      `- [${c.id}] ${line(c.name, 200)}${c.site ? ` (${line(c.site, 200)})` : ''}: threat ${c.threat}, directness ${c.directness}, ` +
      `comparison ${JSON.stringify(c.comparison)} (evidence: ${c.evidence.join(', ')})`,
    refs: record(c.id), upload: false,
  })));
  add('Symptom hypotheses saved by this task', hypotheses.map((h) => {
    const symptom = store.symptoms.get(h.symptomId);
    return {
      text: `- [${h.id}] symptom ${h.symptomId}${symptom ? ` (${line(symptom.title, 200)})` : ''}: ${line(h.hypothesis, OUTPUT_TEXT)} (confidence ${h.confidence}%; evidence: ${h.evidence.join(', ')})`,
      refs: [...record(h.id), ...(symptom ? record(symptom.id) : [])], upload: false,
    };
  }));
  // Flow records (design 2026-11-14 §8.2, §12.1): each flow with its steps and its check answers.
  // A flow's line also lists the review mentions its check answers rest on (any task's): an answer drawn
  // from an upload-derived mention makes the review run upload-exposed (flow design §8.4).
  add('Flows saved by this task', flows.map((f) => {
    const cited = [...new Set(flowChecks(store, f.id).flatMap((c) => c.mentionRefs))];
    const refs = [
      { id: f.id, kind: 'flow' },
      ...(stepsOf.get(f.id) ?? []).flatMap((s) => (s.artifactId ? [{ id: s.artifactId, kind: 'artifact' }] : [])),
      ...cited.map((id) => ({ id, kind: 'review_mention' })),
    ];
    const shown = flowReviewText(store, ws, f, stepsOf.get(f.id) ?? []);
    // The subject's name is a piece of its own (council round 17): judged by what attests it, not by the flow's records.
    return { text: shown.text, refs, upload: refs.some((r) => itemIsUploadDerived(store, r.id)) || piecesUploadDerived(store, shown.pieces), pieces: shown.pieces };
  }));
  add('Review mentions saved by this task', mentions.map((m) => {
    const served = quoteServed(store, m, task.id);
    const address = served && m.sourceUrl !== undefined ? servedSourceAddress(store, m.artifactId, m.sourceUrl, task.id) : undefined;
    const shown = mentionReviewText(store, ws, m, served ? (address ? { address } : {}) : undefined);
    return {
      text: shown.text,
      refs: [{ id: m.id, kind: 'review_mention' }, ...(served ? [{ id: m.artifactId, kind: 'artifact' }] : [])],
      upload: itemIsUploadDerived(store, m.id) || piecesUploadDerived(store, shown.pieces), pieces: shown.pieces,
    };
  }));
  const sections: string[] = [];
  let outputsRead: PromptRead | undefined;
  if (lines.length) {
    const env = { store, config: deps.config ?? defaultConfig };
    const b = fitBriefing(env, {
      title: '## Submitted outputs',
      lines,
      budget: briefingBudget(env, role, task.model.provider),
      query: `review outputs: task ${task.id} round ${task.round}`,
      label: 'outputs',
    });
    if (b.section) sections.push(b.section);
    outputsRead = b.read;
  }
  // --- end KS-5 ---
  // --- knowledge store KS-2: lifecycle of the outputs, confirmations / retractions, verified quotes ---
  const knowledge = reviewFactContext(store, deps.config ?? defaultConfig, task, findings);
  for (const a of knowledge.evidence) ids.add(a);
  if (knowledge.section) sections.push(knowledge.section);
  // --- end KS-2 ---
  // What the readers hold back from this task's runs is neither offered nor in the slice (`reviewSlice`).
  const withheld = [...ids].filter((id) => !pageTextServed(store, id, task.id));
  return {
    evidence: [...ids].filter((id) => !withheld.includes(id)),
    withheld,
    outputs: sections.join('\n\n'),
    ...(knowledge.results.length ? { knowledge } : {}),
    ...(outputsRead ? { outputsRead } : {}),
  };
}

/** The former colleagues whose public layer a `competitor_stakeholders` task saved (none for any other task). */
function followedColleagues(store: Store, task: Pick<Task, 'id' | 'type' | 'workspaceId'>): Persona[] {
  return task.type === 'competitor_stakeholders' ? formerColleagues(store, task.workspaceId).filter((p) => p.publicTaskId === task.id && p.publicProfile) : [];
}

/** What research saw of a former colleague's position, when the task `taskId` is the one that saved it. */
function positionSeenBy(p: Pick<Persona, 'publicPosition'>, taskId: string): Persona['publicPosition'] {
  return p.publicPosition?.taskId === taskId ? p.publicPosition : undefined;
}

/**
 * The artifacts the public layer the task `taskId` saved for a former colleague rests on: the evidence
 * of its fields and, when that task also said where the person works now, of that.
 */
function layerEvidence(p: Pick<Persona, 'publicProfile' | 'publicPosition'>, taskId: string): string[] {
  return [...new Set([...Object.values(p.publicProfile ?? {}).flatMap((f) => f.evidence), ...(positionSeenBy(p, taskId)?.evidence ?? [])])];
}

/** Longest step field (action, observation, error) shown to a reviewer (chars, after redaction). */
const STEP_TEXT = 600;

/** Review mentions saved by the task, in its own workspace (not outputs with a round: all of them). */
function taskMentions(store: Store, task: Pick<Task, 'id' | 'workspaceId'>): ReviewMention[] {
  return flowRepos(store).reviewMentions.list({ taskId: task.id }).filter((m) => m.workspaceId === task.workspaceId);
}

/** A check answer as shown to a reviewer: answer (value), its origin when not the walkthrough, steps, note. */
function checkText(c: FlowCheck, line: (s: string, n: number) => string): string {
  const value = c.value === undefined || c.value === null ? '' : ` (${line(typeof c.value === 'string' ? c.value : JSON.stringify(c.value), 300)})`;
  const parts = [`${c.answer}${value}`];
  if (c.origin !== 'walkthrough') parts.push(`from ${c.origin}`);
  if (c.stepRefs.length) parts.push(`steps ${c.stepRefs.join(', ')}`);
  if (c.mentionRefs.length) parts.push(`mentions ${c.mentionRefs.join(', ')}`);
  if (c.note) parts.push(`note: ${line(c.note, 300)}`);
  return parts.join('; ');
}

/**
 * A step's expectation for the reviewer (review signals design §5.2): what was expected, then `met`, or
 * `partly` / `not met` with the mismatch; "expected: not recorded" for a step saved without one in a
 * flow where other steps have one (a flow with none says so once, `flowReviewText`).
 */
function expectationParts(s: FlowStep, line: (s: string, n: number) => string, anyRecorded: boolean): string[] {
  if (s.expectation === undefined) return anyRecorded ? ['expected: not recorded'] : [];
  const held = s.expectation === 'met' ? 'met' : `${s.expectation === 'partly' ? 'partly' : 'not met'} (${mismatchLabel(s.mismatch ?? 'other')})`;
  return [`expected: ${line(s.expected ?? '', STEP_TEXT)}`, held];
}

/**
 * One flow for the reviewer: header, steps in order, notable, the answers of its active checklists
 * and what is unanswered ("checklists unavailable" when the catalog cannot give them). With the pieces it renders
 * (council round 16): the subject's name and each expected text shown.
 */
function flowReviewText(store: Store, ws: string, f: Flow, steps: FlowStep[]): { text: string; pieces: ServedPiece[] } {
  const line = (text: string, n: number) => servedLine(store, ws, text, n);
  const subject = knowledgeRepos(store).entities.get(f.subjectEntityId);
  const pieces: ServedPiece[] = subject ? [entityNamePiece(store, subject.id, subject.name)] : [];
  for (const s of steps) if (s.expectation !== undefined && s.expected) pieces.push(expectedPiece(f.id, s.seq));
  const type = flowRepos(store).flowTypes.get(f.flowTypeId);
  const out = [
    `- [${f.id}] ${line(subject?.name ?? f.subjectEntityId, 200)}: ${line(type?.name ?? f.flowTypeId, 200)}, variant "${line(f.variant, 200)}"` +
      `${f.isPrimary ? ' (primary)' : ''}, version ${f.version} (${f.lifecycle}): ${line(f.name, 200)}`,
    `  goal: ${line(f.goal, 400)}; ${f.reachedGoal ? 'reached' : `not reached (stopped: ${f.stopReason ?? 'unknown'})`}` +
      `${f.entryUrl ? `; entry: ${line(f.entryUrl, 300)}` : ''}`,
  ];
  const anyRecorded = steps.some((s) => s.expectation !== undefined);
  if (!anyRecorded && steps.length) out.push('  expectations: not recorded');
  for (const s of steps) {
    const parts = [`did: ${line(s.action, STEP_TEXT)}`];
    parts.push(...expectationParts(s, line, anyRecorded));
    if (s.observation) parts.push(`saw: ${line(s.observation, STEP_TEXT)}`);
    if (s.asked.length) parts.push(`asked: ${s.asked.map((a) => line(a, 100)).join(', ')}`);
    if (s.error) parts.push(`error: ${line(s.error, STEP_TEXT)}`);
    if (s.pageUrl) parts.push(`page: ${line(s.pageUrl, 300)}`);
    parts.push(s.artifactId ? `screenshot: ${s.artifactId}` : 'no screenshot');
    out.push(`  step ${s.seq}: ${parts.join('; ')}`);
  }
  if (f.notable) out.push(`  anything else notable: ${line(f.notable, OUTPUT_TEXT)}`);
  let lists: ReturnType<typeof activeChecklists>;
  try {
    lists = activeChecklists(store, ws, f.flowTypeId);
  } catch (e) {
    // A broken catalog must not break the whole review step: the flow is still shown.
    if (!(e instanceof FlowCatalogError)) throw e;
    out.push('  check answers: checklists unavailable');
    return { text: out.join('\n'), pieces };
  }
  const { general, specific } = lists;
  const rows = flowChecks(store, f.id);
  const answered: string[] = [];
  const missing: string[] = [];
  for (const [name, list] of specific ? ([['general', general], ['specific', specific]] as const) : ([['general', general]] as const)) {
    for (const item of list.items) {
      const row = rows.find((c) => c.checklistId === list.id && c.itemKey === item.key);
      if (row) answered.push(`  - ${name}.${item.key} (${item.question}): ${checkText(row, line)}`);
      else if (item.answeredBy !== 'reviews') missing.push(`${name}.${item.key}`);
    }
  }
  out.push(answered.length ? '  check answers:' : '  check answers: none', ...answered);
  if (missing.length) out.push(`  not answered by the walkthrough: ${missing.join(', ')}`);
  return { text: out.join('\n'), pieces };
}

/**
 * One review mention for the reviewer: polarity, quote, source and attribution; with its subject's name as a piece.
 * `copy`: what of its stored copy is served to the task (`quoteServed`: the quote and copy id; `servedSourceAddress`:
 * the address), none when withheld.
 */
function mentionReviewText(store: Store, ws: string, m: ReviewMention, copy: { address?: string } | undefined): { text: string; pieces: ServedPiece[] } {
  const line = (text: string, n: number) => servedLine(store, ws, text, n);
  const subject = knowledgeRepos(store).entities.get(m.subjectEntityId);
  const type = m.flowTypeId ? flowRepos(store).flowTypes.get(m.flowTypeId) : undefined;
  const attribution = type ? `flow type ${type.key}${m.checkKey ? `, check ${m.checkKey}` : ''}, confidence ${m.attributionConfidence}` : 'subject only';
  const quote = copy ? `"${line(m.quote, OUTPUT_TEXT)}"` : '(quote withheld: its stored copy is private research)';
  const source = copy ? `; stored copy ${m.artifactId}${copy.address ? `, ${line(copy.address, 300)}` : ''}` : '';
  const text =
    `- [${m.id}] ${line(subject?.name ?? m.subjectEntityId, 200)}: [${m.polarity}] ${quote} ` +
    `(${m.sourceType}${m.publishedAt ? `, ${m.publishedAt.slice(0, 10)}` : ', undated'}${m.rating !== undefined ? `, rating ${m.rating}` : ''}; ` +
    `${attribution}${source})`;
  return { text, pieces: subject ? [entityNamePiece(store, subject.id, subject.name)] : [] };
}

/** Evidence artifact ids of a task (see `reviewContext`). */
export function evidenceIds(deps: Pick<ResearchDeps, 'store'>, task: Task): string[] {
  return reviewContext(deps, task).evidence;
}

function bullets(items: string[]): string {
  return items.length ? items.map((s) => `- ${s}`).join('\n') : '- (none)';
}

function taskHeader(task: Task): string {
  const lines = [`Task id: ${task.id}`, `Task type: ${task.type}`];
  if (task.subject) lines.push(`Subject: ${task.subject}`);
  return lines.join('\n');
}

/**
 * Answers to the task's earlier user requests (registrations, approvals, ...), for every worker
 * prompt (initial work and revisions, also after a restart). Empty string when there are none.
 */
export function answeredRequestsSection(deps: Pick<ResearchDeps, 'store'>, task: Task): string {
  const answered = deps.store.userRequests
    .list({ taskId: task.id })
    .filter((r) => r.workspaceId === task.workspaceId && r.status !== 'pending')
    // WP-D: escalation answers are shown by `escalationRerunSection`.
    .filter((r) => r.kind !== ESCALATION_KIND);
  if (!answered.length) return '';
  return (
    '## Earlier requests to the user for this task (already answered)\n' +
    answered
      .map((r) => `- ${r.kind}${r.site ? ` on ${r.site}` : ''}: ${r.details}\n  → ${r.status}${r.response ? `: ${r.response}` : ''}`)
      .join('\n') +
    '\nUse these answers; do not ask again. The research browser profile keeps any session the user set up.'
  );
}

/** Prompt for the initial worker run. Includes answers to the task's earlier user requests (after a restart). */
export function workPrompt(deps: Pick<ResearchDeps, 'store'> & Partial<Pick<ResearchDeps, 'config'>>, task: Task): string {
  return workPromptWithReads(deps, task).prompt;
}

/**
 * KS-5: the knowledge briefings of a worker / synthesizer run (synthesis tasks: usable facts and
 * symptoms; every task: the facts it must re-check and the card of its subject). Each is a read.
 */
function taskBriefings(deps: Pick<ResearchDeps, 'store'> & Partial<Pick<ResearchDeps, 'config'>>, task: Task): Briefing[] {
  const env = { store: deps.store, config: deps.config ?? defaultConfig };
  const role = roleForTask(task);
  const provider = task.model.provider;
  const out: Briefing[] = [];
  if (task.phase === 'synthesis') out.push(synthesisBriefing(env, { workspaceId: task.workspaceId, role, provider }));
  const recheck = taskRecheckFactIds(deps.store, task);
  const worker = workerBriefing(env, {
    workspaceId: task.workspaceId, role, provider, recheckFactIds: recheck, taskType: task.type,
    ...(task.subject && task.phase !== 'synthesis' ? { subject: task.subject } : {}),
  });
  if (worker) out.push(worker);
  return out;
}

/** `workPrompt` and its prompt reads (KS-5). */
export function workPromptWithReads(deps: Pick<ResearchDeps, 'store'> & Partial<Pick<ResearchDeps, 'config'>>, task: Task): { prompt: string; reads: PromptRead[] } {
  const briefings = taskBriefings(deps, task);
  const parts = [
    taskHeader(task),
    `## Brief\n${task.brief}`,
    `## Acceptance criteria\n${bullets(task.acceptanceCriteria)}`,
    ...briefings.map((b) => b.section).filter(Boolean),
    stakeholderTaskSection(deps.store, deps.config ?? defaultConfig, task), // stakeholder personas ('' for other types)
  ].filter(Boolean);
  const answered = answeredRequestsSection(deps, task);
  if (answered) parts.push(answered);
  // WP-D: escalation re-run context and the role's recent policy denials (same business tree).
  parts.push(...wpdSections(deps, task));
  parts.push('Finish by calling `submit_result` with your deliverable.');
  return { prompt: parts.join('\n\n'), reads: promptReadsOf(...briefings) };
}

/** Prompt for a revision run: brief, criteria, current deliverable and the reviewer's issues. */
export function revisePrompt(task: Task, issues: ReviewIssue[], deps?: Pick<ResearchDeps, 'store'> & Partial<Pick<ResearchDeps, 'config'>>): string {
  return revisePromptWithReads(task, issues, deps).prompt;
}

/** `revisePrompt` and its prompt reads (KS-5). */
export function revisePromptWithReads(
  task: Task,
  issues: ReviewIssue[],
  deps?: Pick<ResearchDeps, 'store'> & Partial<Pick<ResearchDeps, 'config'>>,
): { prompt: string; reads: PromptRead[] } {
  // Review council: when the issues come from a council round, they are shown with what the council
  // recorded about them, followed by what it raised without holding the task back.
  const council = deps ? councilRevision(deps.store, task, issues) : undefined;
  const issueLines = council
    ? council.issueLines
    : issues.map((i) => {
        const ev = i.evidence?.length ? ` (evidence: ${i.evidence.join(', ')})` : '';
        return `- [${i.id}] (${i.class}) ${i.description}${ev}`;
      });
  const outputs = deps ? currentOutputsBriefing(deps, task) : undefined;
  const briefings = deps ? taskBriefings(deps, task) : [];
  const prompt = [
    loadPrompt('revise').text,
    taskHeader(task),
    `## Brief\n${task.brief}`,
    `## Acceptance criteria\n${bullets(task.acceptanceCriteria)}`,
    `## Your current deliverable\n\`\`\`json\n${JSON.stringify(task.result ?? null, null, 2)}\n\`\`\``,
    `## Review issues\n${issueLines.join('\n') || '- (none)'}`,
    deps ? workerDisputeSection(deps.store, task, issues, maxReasserts(deps.config)) : '', // learning loop WP-C
    ...(council?.sections ?? []), // review council: advisory issues and questions
    outputs?.section ?? '',
    ...briefings.map((b) => b.section),
    deps ? stakeholderTaskSection(deps.store, deps.config ?? defaultConfig, task) : '', // stakeholder personas
    deps ? answeredRequestsSection(deps, task) : '',
    ...(deps ? wpdSections(deps, task) : []), // WP-D
  ]
    .filter(Boolean)
    .join('\n\n');
  return { prompt, reads: promptReadsOf(outputs, ...briefings) };
}

/**
 * Review council (design 2026-11-16 §6 step 6): how a revision is shown the round it answers, when the
 * task's latest review is a council round and `issues` are its upheld issues. `undefined` otherwise (the
 * prompt is then built as for a single reviewer).
 * - The issue lines keep the form `- [id] (class) text`. An upheld rewrite comes first, with the outputs to
 *   discard; an issue names the outputs it is about, and a proposed deletion says so.
 * - "Not blocking (answer if useful)": the advisory issues. "Questions from reviewers": what a member
 *   suspected and could not show. Neither needs a `respond_to_review`, so neither is listed under an id.
 * The worker is not shown who raised an issue, except where an issue carries more than one member's
 * wording: its text then names the members whose words follow the first ("Also raised by <name>: ...").
 */
function councilRevision(store: Store, task: Task, issues: ReviewIssue[]): { issueLines: string[]; sections: string[] } | undefined {
  const round = councilRounds(store, task.id).at(-1);
  if (!round || taskLastReviewDecision(store, task)?.id !== round.decisionId) return undefined;
  const upheld = new Map(round.result.issues.filter((i) => i.standing === 'upheld').map((i) => [i.id, i]));
  if (!issues.length || !issues.every((i) => upheld.has(i.id))) return undefined;
  const evidence = (i: Pick<MergedIssue, 'evidence'>) => (i.evidence?.length ? ` (evidence: ${i.evidence.join(', ')})` : '');
  const about = (i: Pick<MergedIssue, 'where'>) => (i.where?.length ? ` (about: ${i.where.join(', ')})` : '');
  const text = (i: MergedIssue): string => {
    const outputs = i.where?.length ? i.where.join(', ') : 'the outputs it names';
    if (i.action === 'rewrite') {
      return (
        `Rewrite: discard ${outputs} (neither re-save nor cite them) and redo them as proposed here, for the same brief and nothing more. ` +
        `${i.description}${evidence(i)}`
      );
    }
    if (i.action === 'delete') return `Delete ${outputs} (neither re-save nor cite them): ${i.description}${evidence(i)}`;
    return `${i.description}${about(i)}${evidence(i)}`;
  };
  const ordered = issues.map((i) => upheld.get(i.id)!);
  const issueLines = [...ordered.filter((i) => i.action === 'rewrite'), ...ordered.filter((i) => i.action !== 'rewrite')].map(
    (i) => `- [${i.id}] (${i.class}) ${text(i)}`,
  );
  const sections: string[] = [];
  const advisory = round.result.issues.filter((i) => i.standing === 'advisory');
  if (advisory.length) {
    sections.push(
      [
        '## Not blocking (answer if useful)',
        'Reviewers raised these, but they do not hold the task back. Take one up where it improves the deliverable',
        'within the brief. Do not call `respond_to_review` for them.',
        ...advisory.map((i) => `- (${i.class}) ${text(i)}`),
      ].join('\n'),
    );
  }
  if (round.result.questions.length) {
    sections.push(
      [
        '## Questions from reviewers',
        'A reviewer suspected these and could not show them. Where one points at a real gap, close it in the',
        'deliverable. Do not call `respond_to_review` for them.',
        ...round.result.questions.map((q) => `- ${q.text}`),
      ].join('\n'),
    );
  }
  return { issueLines, sections };
}

// WP-D: prompt sections shared by work and revise prompts.
function wpdSections(deps: Pick<ResearchDeps, 'store'>, task: Task): string[] {
  return [
    escalationRerunSection(deps.store, task),
    policyDenialsSection(deps.store, task.workspaceId, roleForTask(task)),
  ].filter(Boolean);
}

/**
 * Revision prompt section: the task's current outputs and the superseded rule (outputs neither
 * re-saved in this revision nor cited by id in the resubmitted deliverable are superseded).
 */
export function currentOutputsSection(deps: Pick<ResearchDeps, 'store'> & Partial<Pick<ResearchDeps, 'config'>>, task: Task): string {
  return currentOutputsBriefing(deps, task)?.section ?? '';
}

/**
 * KS-5: the current outputs as a briefing (texts redacted, then cut, then fenced; the worker budget, with
 * left-out ids named so they can still be cited) and its read: a revise run is a new run that is shown
 * the earlier run's stored text.
 */
function currentOutputsBriefing(deps: Pick<ResearchDeps, 'store'> & Partial<Pick<ResearchDeps, 'config'>>, task: Task): Briefing | undefined {
  const { store } = deps;
  const outputs = taskOutputs(store, task);
  const current = currentOutputIds(store, task, outputs);
  const line = (text: string) => servedLine(store, task.workspaceId, text, 200);
  const record = (id: string) => [{ id, kind: 'record' }];
  const lines: BriefLine[] = [
    ...outputs.findings.filter((f) => current.has(f.id)).map((f) => ({ text: `- finding ${f.id}: ${line(f.claim)}`, refs: [{ id: f.id, kind: 'fact' }], upload: f.uploadDerived === true })),
    ...outputs.recommendations.filter((r) => current.has(r.id)).map((r) => ({ text: `- recommendation ${r.id}: ${line(r.title)}`, refs: record(r.id), upload: false })),
    ...outputs.personas.filter((p) => current.has(p.id)).map((p) => ({ text: `- persona ${p.id}: ${line(p.slug)}`, refs: record(p.id), upload: false })),
    ...outputs.competitors.filter((c) => current.has(c.id)).map((c) => ({ text: `- competitor ${c.id}: ${line(c.name)}`, refs: record(c.id), upload: false })),
    ...outputs.hypotheses.filter((h) => current.has(h.id)).map((h) => ({ text: `- hypothesis ${h.id}: ${line(h.hypothesis)}`, refs: record(h.id), upload: false })),
    // Flow records: a flow neither re-saved (save_flow) nor cited is superseded like any output.
    ...outputs.flows.filter((f) => current.has(f.id)).map((f) => ({ text: `- flow ${f.id}: ${line(`${f.name} (variant: ${f.variant})`)}`, refs: [{ id: f.id, kind: 'flow' }], upload: false })),
    // KS-2: confirmations / retractions follow the same rule (re-call the tool, or cite the fact id). Ids only.
    ...liveObservations(store, task).map((o) => ({ text: `- ${o.kind === 'confirm' ? 'confirmation' : 'retraction'} of finding ${o.findingId}`, refs: [], upload: false })),
  ];
  if (!lines.length) return undefined;
  const env = { store, config: deps.config ?? defaultConfig };
  return fitBriefing(env, {
    title: '## Your current outputs',
    lines,
    outro: [
      'Outputs you neither re-save in this revision nor cite by id in your resubmitted deliverable are marked ' +
        'superseded and are not used. Save corrected outputs anew (e.g. a corrected claim) and leave wrong ones out.',
      'Any id written anywhere in your deliverable keeps that output, even in a note that it was replaced: do not ' +
        'write the ids of outputs you dropped or replaced.',
      ...(outputs.recommendations.some((r) => current.has(r.id))
        ? ['To revise a recommendation under a new title, save it with `replaces` set to its id: it is updated and keeps that id.']
        : []),
    ],
    budget: briefingBudget(env, roleForTask(task), task.model.provider),
    query: `current outputs: task ${task.id}`,
    label: 'outputs',
  });
}

/**
 * Reviewer prompt: ONLY the task brief, acceptance criteria, the current deliverable, the content of
 * the task's submitted outputs and their evidence artifact ids (spec §7.2: no worker transcript,
 * other tasks, or prior review rounds — except, learning loop WP-C, the issues the worker pushed back
 * on with its reasons, which the reviewer must accept or reassert).
 */
export function reviewPrompt(task: Task, sections: { evidence: string[]; outputs?: string; disputes?: string; openable?: string }): string {
  return [
    taskHeader(task),
    `## Brief\n${task.brief}`,
    `## Acceptance criteria\n${bullets(task.acceptanceCriteria)}`,
    `## Deliverable\n\`\`\`json\n${JSON.stringify(task.result ?? null, null, 2)}\n\`\`\``,
    sections.outputs,
    sections.disputes, // learning loop WP-C: pushed-back issues of the previous review (spec: disputes)
    `## Evidence artifact ids (inspect with read_artifact)\n${bullets(sections.evidence)}`,
    sections.openable,
    'Call `submit_review` exactly once.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** Human-readable failure of a run: exit code, supervisor reason, last error event. */
export function failureReason(res: RunOutcome): string {
  const lastError = [...res.events].reverse().find((e) => e.t === 'error');
  const parts = [`exit ${res.exitCode}`];
  if (res.reason) parts.push(res.reason);
  if (lastError?.t === 'error' && lastError.message !== res.reason) parts.push(lastError.message.slice(0, 500));
  return `run failed (${parts.join('; ')})`;
}

type StepOutcome = { ok: true } | { ok: false; reason: string };

/** One worker step (initial work or a revision), retried once with a fresh run on failure. */
async function workerStep(
  deps: ResearchDeps,
  taskId: string,
  kind: Extract<AgentKind, 'work' | 'revise'>,
  round: number,
  issues: ReviewIssue[],
): Promise<StepOutcome> {
  const { store, config } = deps;
  const initial = store.tasks.get(taskId)!;
  const role = roleForTask(initial);
  const system =
    experimentWorkerPrompt(store, taskId) ?? // learning loop WP-F: an experiment arm's worker prompt version
    workerSystemPrompt(config, role, initial, initial.type, calibrationScope(store, config, initial.workspaceId, { taskId })); // stored lessons-off flag
  const version = promptVersion(system);
  let reason = '';
  for (let attempt = 1; attempt <= WORKER_STEP_ATTEMPTS; attempt++) {
    throwIfAborted(deps.signal);
    const task = store.tasks.get(taskId)!;
    // KS-5: the briefings in the prompt are reads, logged on the run before it starts.
    const { prompt, reads } = kind === 'work' ? workPromptWithReads(deps, task) : revisePromptWithReads(task, issues, deps);
    const res = await runAgent(deps, {
      kind, role, workspaceId: task.workspaceId, task, round, attempt, prompt, systemPrompt: system,
      model: task.model, needsBrowser: task.needsBrowser, promptVersion: version,
      ...(task.needsSocial ? { social: true } : {}),
      ...(reads.length ? { promptReads: reads } : {}),
    });
    throwIfAborted(deps.signal);
    if (res.socialUnavailable !== undefined) {
      // The run went on without the owner's Chrome and was told to record the social part as not covered.
      recordHarnessDecision(
        store,
        { agentRunId: res.agentRunId, workspaceId: task.workspaceId, role, model: task.model, promptVersion: version },
        'decision',
        { event: 'social_unavailable', step: kind, round, attempt, reason: res.socialUnavailable },
        [task.id],
      );
    }
    const outputs = getRunOutputs(store, res.agentRunId);
    // A revision only counts when every issue got a respond_to_review (fix | pushback).
    const answered = new Set(outputs.responses.map((r) => r.issueId));
    const unanswered = kind === 'revise' ? issues.map((i) => i.id).filter((i) => !answered.has(i)) : [];
    if (res.status === 'done' && outputs.result !== undefined && unanswered.length === 0) {
      if (attempt > 1) {
        recordHarnessDecision(
          store,
          { agentRunId: res.agentRunId, workspaceId: task.workspaceId, role, model: task.model, promptVersion: version },
          'decision',
          { event: 'worker_retry_succeeded', step: kind, round, attempt },
          [task.id],
        );
      }
      return { ok: true };
    }
    reason =
      res.status === 'failed'
        ? failureReason(res)
        : outputs.result === undefined
          ? 'run ended without submit_result'
          : `run did not respond_to_review for issue(s) ${unanswered.join(', ')}`;
    // The failed run (AgentRun row + events.jsonl) is kept; this decision makes the failure visible.
    recordHarnessDecision(
      store,
      { agentRunId: res.agentRunId, workspaceId: task.workspaceId, role, model: task.model, promptVersion: version },
      'decision',
      { event: 'worker_run_failed', step: kind, round, attempt, reason, exitCode: res.exitCode, willRetry: attempt < WORKER_STEP_ATTEMPTS },
      [task.id],
    );
  }
  return { ok: false, reason };
}

/**
 * Everything a reviewer run of `task` in `round` is started with besides its model: the reviewer system
 * prompt (with the business's calibration) and its version, the minimal review prompt (`reviewPrompt`,
 * with the open disputes of earlier rounds) and the prompt reads to log before the run starts.
 * Learning loop WP-F: reviewer audits use exactly this, so an auditor sees what the reviewer saw.
 * Review council: a member is started with exactly this too; `earlierIssues` is its prompt section on
 * the issues of earlier rounds (`council/round.ts`), placed after the disputes. Empty for everyone else.
 * Planted-defect audits: a plant run is started with exactly this and its `overlay` (the planted field in
 * the outputs and the deliverable); nothing in it says a plant is there.
 */
export function reviewerRunInput(
  deps: Pick<ResearchDeps, 'store' | 'config'>,
  task: Task,
  round: number,
  lessons: { lessonsOff?: boolean } = {},
  earlierIssues = '',
  overlay?: OutputOverlay,
): { systemPrompt: string; promptVersion: string; prompt: string; promptReads: PromptRead[] } {
  const { store, config } = deps;
  const system = reviewerSystemPrompt(config, calibrationScope(store, config, task.workspaceId, { taskId: task.id, ...lessons }), task.type);
  const context = reviewContext(deps, task, 'reviewer', overlay);
  // Knowledge store KS-2/KS-4: the prior claims and quotes in the reviewer's prompt are a read (design
  // §12), logged on the reviewer run before it starts (a crash mid-run cannot lose the row).
  const k = context.knowledge;
  const promptReads: PromptRead[] = [
    ...(k
      ? [{
          query: `review context: task ${task.id} round ${round}`, scope: 'tree', results: k.results, pieces: [], // claims and quotes: the facts' own text
          tokensReturned: k.tokens, truncated: k.truncated, uploadDerived: k.uploadDerived,
        }]
      : []),
    ...(context.outputsRead ? [context.outputsRead] : []), // KS-5: the outputs briefing
  ];
  return {
    systemPrompt: system,
    promptVersion: promptVersion(system),
    prompt: reviewPrompt(overlay ? { ...task, result: overlayDeliverable(overlay, task.result) } : task, {
      evidence: context.evidence,
      outputs: context.outputs,
      disputes: [reviewerDisputeSection(store, task, round, maxReasserts(config)), earlierIssues].filter(Boolean).join('\n\n'),
      // From the stored deliverable, as the slice is: a plant's overlay must not change what the prompt offers.
      openable: openableIdsSection(deps, task, context.withheld),
    }),
    promptReads,
  };
}

/** One reviewer run (always a NEW run). Malformed or failed reviews become score 0 + a blocking issue. */
async function reviewStep(
  deps: ResearchDeps,
  taskId: string,
  round: number,
): Promise<{ valid: boolean; score: number; issues: ReviewIssue[] }> {
  const { store, config } = deps;
  const task = store.tasks.get(taskId)!;
  const model = reviewerFor(task.model, config);
  const input = reviewerRunInput(deps, task, round); // learning loop WP-F: shared with reviewer audits
  const res = await runAgent(deps, {
    kind: 'review', role: 'reviewer', workspaceId: task.workspaceId, task, round, attempt: 1,
    prompt: input.prompt, systemPrompt: input.systemPrompt,
    model, ...reviewRunAccess(task), promptVersion: input.promptVersion,
    ...(input.promptReads.length ? { promptReads: input.promptReads } : {}),
  });
  const version = input.promptVersion;
  throwIfAborted(deps.signal);
  const review = getRunOutputs(store, res.agentRunId).review;
  // A review counts only if the reviewer run itself finished successfully.
  if (res.status === 'done' && review && validScore(review.score)) {
    return { valid: true, score: review.score, issues: review.issues };
  }
  const issues: ReviewIssue[] = [{ id: 'I1', class: 'blocking', description: MALFORMED_REVIEW_ISSUE }];
  recordHarnessDecision(
    store,
    { agentRunId: res.agentRunId, workspaceId: task.workspaceId, role: 'reviewer', model, promptVersion: version },
    'review',
    { event: 'synthetic_review', round, score: 0, issues, runStatus: res.status },
    [task.id],
  );
  return { valid: false, score: 0, issues };
}

function finish(deps: ResearchDeps, taskId: string, status: 'verified' | 'unverified' | 'failed', round: number): Task {
  const { store } = deps;
  // Learning loop WP-F: an experiment arm task leaves no results behind (its outputs are retired and it
  // writes no outcomes); its status, rounds and reviews are what the experiment compares.
  const experiment = isExperimentTask(store, taskId);
  const done = store.transaction(() => {
    const task = store.tasks.update(taskId, { status, round });
    // Findings, recommendations and personas of the task take its status; outputs of earlier rounds
    // that were not re-submitted become `superseded`.
    if (experiment) retireExperimentOutputs(store, task); // WP-F
    else applyTaskStatus(store, task, status);
    return task;
  });
  // Live refresh: output lists in the web app reload when a task's outputs got their final status.
  deps.events.emit({ type: 'task_status', workspaceId: done.workspaceId, taskId: done.id, status: done.status });
  if (!experiment) recordTaskEndOutcomes(store, done); // learning loop WP-C: task-end + superseded outcomes
  return done;
}

/**
 * The last review round of `task`: `loop.maxRounds` of its type, or its council stage's `rounds`. A task re-run after
 * an answered escalation gets that many rounds again, after the round it had reached (the re-run marker's
 * `previousRound`), whoever runs it: the escalation service, the drain loop of its phase, or the recovery of a start.
 */
function reviewRoundLimit(store: Store, task: Pick<Task, 'id' | 'workspaceId' | 'type'>, config: BifConfig): number {
  const budget = councilFor(config, task.type)?.rounds ?? loopSettings(task.type, config).maxRounds;
  return (latestRerun(store, task)?.previousRound ?? 0) + budget;
}

/**
 * Runs one task through the adversarial review loop (spec §7.2):
 * worker → `submit_result`; then per round a NEW reviewer run; `score >= passThreshold` →
 * `verified`; `round == maxRounds` → `unverified` (the task's findings take the same status);
 * otherwise a revision run answers EVERY issue (`respond_to_review`) and resubmits.
 *
 * A worker step whose run fails (non-zero exit, idle kill), ends without `submit_result` or (revise)
 * leaves an issue unanswered is retried once with a new run; a second failure marks the task
 * `failed`. Failed runs are kept and logged as harness Decisions (`worker_run_failed`, and
 * `worker_retry_succeeded` when the retry worked).
 *
 * Review council (design 2026-11-16-review-council-design.md): for a task type named in `council.stages`
 * the round's review is a council round (`councilStep`) instead of one reviewer run. It passes when the
 * merge says so, the round limit is the stage's `rounds`, and a failed round (a blocking member
 * unavailable, no blocking member reviewed) ends the task `unverified`, with the reason and without a revision.
 * Every other task type is reviewed exactly as before.
 *
 * The current step (`work | review | revise`), the round, the last submitted round and the last
 * review's issues are persisted on the Task, so a resumed task continues exactly where it stopped
 * (an interrupted revise is re-run as a revise with the same issues).
 * Throws `AbortError` when `deps.signal` aborts (task state is then left as is).
 */
export async function runTaskWithReview(task: Task, deps: ResearchDeps): Promise<Task> {
  const { store, config } = deps;
  // Review council (design 2026-11-16 §3, §4): a task type named in `council.stages` is reviewed by its
  // council, whose `rounds` replace `loop.maxRounds` and whose pass is the merge's, not a threshold.
  const council = councilFor(config, task.type);
  const { passThreshold } = loopSettings(task.type, config);
  const id = task.id;
  const current = store.tasks.get(id) ?? task;
  const roundLimit = reviewRoundLimit(store, current, config);
  let round = Math.max(1, current.round);
  // Tasks created before migration 7 have no step: a deliverable means it awaits review.
  let step: NonNullable<Task['step']> = current.step ?? (current.result === undefined ? 'work' : 'review');
  // A review resumed after a requeue reads the worker's persona and competitor saves again (council round 15, F22).
  if (step === 'review') reapplyHeldSaves(store, id);
  try {
    for (;;) {
      if (step === 'work' || step === 'revise') {
        const latest = store.tasks.get(id)!;
        const issues = step === 'revise' ? (latest.reviewIssues ?? []) : [];
        store.tasks.update(id, { status: 'running', round, step });
        const res = await workerStep(deps, id, step, round, issues);
        if (!res.ok) {
          store.tasks.update(id, { failureReason: res.reason }); // learning loop WP-B
          return finish(deps, id, 'failed', round);
        }
        if (step === 'revise') recordRevisionResponses(store, id, round); // learning loop WP-C: fixed / pushed_back
        step = 'review';
        store.tasks.update(id, { step, submittedRound: round });
        continue;
      }
      store.tasks.update(id, { status: 'reviewing', round, step: 'review' });
      let issues: ReviewIssue[];
      let pass: boolean;
      if (council) {
        // The round is merged and recorded (Decision and review-issue history) by `councilStep`.
        const merged = await councilStep(deps, id, round, council);
        if (merged.failed !== undefined) {
          // Design §7: no revision is made on a partial council; the task goes to the person.
          store.tasks.update(id, { failureReason: merged.failed });
          return finish(deps, id, 'unverified', round);
        }
        issues = merged.issues;
        pass = merged.pass;
      } else {
        const review = await reviewStep(deps, id, round);
        // learning loop WP-C: append the round to the review-issue history; issues carry stable ids.
        issues = recordReviewRound(store, config, id, round, review);
        // Only a valid review from a successful reviewer run can pass (even with passThreshold 0).
        pass = review.valid && review.score >= passThreshold;
      }
      if (pass) return finish(deps, id, 'verified', round);
      if (round >= roundLimit) return finish(deps, id, 'unverified', round);
      round++;
      step = 'revise';
      store.tasks.update(id, { status: 'running', round, step, reviewIssues: issues });
    }
  } catch (err) {
    if (err instanceof AbortError || (err as Error).name === 'AbortError') throw err;
    // Non-agent error (e.g. needs a browser but maxBrowserRuns is 0): the task cannot run.
    console.error(`[bif] task ${id} failed: ${(err as Error).message}`);
    store.tasks.update(id, { failureReason: (err as Error).message }); // learning loop WP-B
    return finish(deps, id, 'failed', round);
  }
}

// --- knowledge store KS-4: the reviewer slice (design §9 "reviewer", §12) -------------------------
/**
 * What a reviewer (or escalation) run of `task` may read through `expand` / `read_artifact`: the
 * task's current outputs, the findings its recommendations / hypotheses cite, the facts its outputs
 * replace, confirm or retract (`ReviewFactContext.factIds`), the task's flows (current outputs) and
 * review mentions, and the evidence artifacts of all of these (`reviewContext().evidence`: also step
 * screenshots and the mentions' stored copies) with their chunks. Then the items the submitted deliverable only cites
 * (`citedOpenable`). Everything else answers "not found" and is a blocked attempt (`policy_blocked`). The dispatcher
 * enforces it (harness/tools/handlers.ts); `openableIdsSection` tells the reviewer which cited ids it cannot open.
 */
export function reviewSlice(deps: Pick<ResearchDeps, 'store'> & Partial<Pick<ResearchDeps, 'config'>>, task: Task): ReviewSlice {
  const { store } = deps;
  const context = reviewContext(deps, task);
  const outputs = taskOutputs(store, task);
  const current = currentOutputIds(store, task, outputs);
  const ids = new Set<string>([...current, ...(context.knowledge?.factIds ?? []), ...context.evidence]);
  for (const r of outputs.recommendations) if (current.has(r.id)) for (const f of r.findingIds) ids.add(f);
  for (const h of outputs.hypotheses) if (current.has(h.id)) for (const e of h.evidence) ids.add(e);
  for (const m of taskMentions(store, task)) ids.add(m.id); // flow records
  for (const id of ids) if (!pageTextServed(store, id, task.id)) ids.delete(id); // e.g. a hypothesis's withheld page copy
  return citedOpenable(deps, task, { ids, artifactIds: new Set(context.evidence) });
}

/**
 * Kinds a deliverable's citation alone may open: facts, interview symptoms, hypotheses, recommendations, competitors,
 * personas (not a stakeholder's record: it holds the internal profile) and artifacts this task saved (never a bare
 * upload or another task's copy). Entity cards, flows, review mentions and chunks are not: what they serve around the
 * item (related facts, aliases, checklist answers, other captures) is not simply checked, so they stay closed.
 */
function citableKind(store: Store, task: Task, id: string): boolean {
  if (['fnd_', 'sym_', 'hyp_', 'rec_', 'cmp_'].some((p) => id.startsWith(p))) return true;
  if (id.startsWith('per_')) {
    const persona = store.personas.get(id);
    return persona !== undefined && !holdsInternal(persona);
  }
  return id.startsWith('art_') && knowledgeRepos(store).artifactCaptures.list({ artifactId: id }).some((c) => c.taskId === task.id);
}

/**
 * `slice` with the items the deliverable cites that a reviewer may open: a citable kind (`citableKind`) whose
 * expansion serves nothing upload-derived or held back (`citedItemOpenable`). Every one is judged against the slice it
 * ends up in (an item admitted with another may show more of it), dropping failures until none fails.
 */
function citedOpenable(deps: Pick<ResearchDeps, 'store'> & Partial<Pick<ResearchDeps, 'config'>>, task: Task, slice: ReviewSlice): ReviewSlice {
  const { store } = deps;
  const env = { store, config: deps.config ?? defaultConfig };
  const caller = { workspaceId: task.workspaceId, role: 'reviewer' as const, taskId: task.id };
  let admitted = deliverableIds(task).filter((id) => !inSlice({ store, slice }, id) && citableKind(store, task, id));
  const widened = () => ({
    ids: new Set([...slice.ids, ...admitted]),
    artifactIds: new Set([...slice.artifactIds, ...admitted.filter((id) => id.startsWith('art_'))]),
  });
  for (;;) {
    const candidate = widened();
    const kept = admitted.filter((id) => citedItemOpenable(env, caller, candidate, id));
    if (kept.length === admitted.length) return candidate;
    admitted = kept;
  }
}

const CITED_ID = /\b[a-z]{2,5}_[0-9A-Z]{26}\b/g;

/** Ids of any kind the task's submitted deliverable names, in order of first mention. */
function deliverableIds(task: Pick<Task, 'result'>): string[] {
  return task.result === undefined ? [] : [...new Set(Array.from(JSON.stringify(task.result).matchAll(CITED_ID), (m) => m[0]))];
}

/**
 * Reviewer prompt section: which ids `expand` and `read_artifact` open (the review slice), and the ids the prompt shows
 * that they do not (outputs' evidence held back, ids the deliverable cites that a citation does not open), so the
 * reviewer does not try them.
 */
function openableIdsSection(deps: Pick<ResearchDeps, 'store'> & Partial<Pick<ResearchDeps, 'config'>>, task: Task, withheld: string[]): string {
  const slice = reviewSlice(deps, task);
  const closed = [...new Set([...withheld, ...deliverableIds(task)])].filter((id) => !inSlice({ store: deps.store, slice }, id));
  return [
    '## Ids you can open',
    '`expand` and `read_artifact` open only the ids this prompt shows: the outputs above, the evidence artifact ids ' +
      'below and the ids the deliverable cites. Any other id answers "not found".',
    ...(closed.length
      ? [`Ids here you cannot open (upload-derived, private or withheld, or a kind a citation does not open): ${closed.join(', ')}. Judge what rests on them from the deliverable and the outputs above.`]
      : []),
  ].join('\n');
}
// --- end KS-4 -------------------------------------------------------------------------------------

/**
 * Review council (design 2026-11-16 §5.1 rule 4): the ids a review issue can name as the output it is
 * about (`where`). Everything the task saved, under the id the reviewer is shown it with: its outputs
 * (findings, recommendations, personas, competitors, hypotheses, flows; of every round, so an output a
 * revision replaced can still be named), its review mentions, the former colleagues whose public layer
 * it saved, and the facts it confirms or retracts (the confirmation is the task's; the fact's id is the
 * only one it has).
 */
export function taskOutputIds(deps: Pick<ResearchDeps, 'store'>, task: Task): Set<string> {
  const { store } = deps;
  return new Set([
    ...allOutputs(taskOutputs(store, task)).map((o) => o.id),
    ...taskMentions(store, task).map((m) => m.id),
    ...followedColleagues(store, task).map((p) => p.id),
    ...liveObservations(store, task).map((o) => o.findingId),
  ]);
}
