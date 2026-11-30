/**
 * Prompt-change replay, `run` (design 2026-11-26-review-signals-design.md §6.1, rulings R27, R28): each
 * settled case is reviewed again in two arms with the same model. `old`: the reviewer started exactly as
 * `reviewerRunInput` starts it now. `new`: the same with the candidate applied to its system prompt.
 * `oldStored` takes the stored final review as the `old` verdict instead of a run.
 *
 * - A task type that is a council stage is replayed by its blocking members (each lens with its council
 *   section, as `councilStep` starts it), merged by the council's rules; the case is invalid when a
 *   blocking member gives no review. Non-blocking members never decide a round and are not run. The merge
 *   is not given the "evidence or nothing" filter of a live round, so an issue naming an unknown id still
 *   counts there (an approximation: it can only make a replayed council stricter).
 * - Replay runs are reviewer runs of the task tagged with an `audit_id` (`rply_…`), so they are never the
 *   task's review and stay out of normal metrics and of the next case's inputs.
 * - With `repeat` > 1 an arm runs that often per case; each run counts in the agreement figures and the
 *   case's verdict for fixed / broken is the majority (a tie: invalid).
 * - `budgetUsd` stops before a run that would pass it (`UsageMeter`); the cases not finished are listed
 *   without the verdicts they lack and count nowhere.
 * - A planted-defect case (`plantId`) is the plant's replay: its task at the plant's round, read through
 *   the plant's overlay (`plantReviewInput`) in the prompt and, because its runs carry the plant id as
 *   their `audit_id`, in the knowledge tools too. With `oldStored` its `old` verdict is the plant's
 *   (`caught`: fail, `missed`: pass). Its key in `fixed` / `broken` is the plant id. It runs only while its plant
 *   is still eligible (`plantStillEligible`, asked before both arms, council round 11, and again when each of its
 *   runs has its worker slot, round 12); otherwise it is `skipped` with the class of reason and counts nowhere (an
 *   arm that ran before the gate closed is dropped from the tallies; what its runs cost stays in the usage).
 */
import { reviewerFor } from '../../src/core/config/load.js';
import type { ModelRef } from '../../src/core/config/schema.js';
import { councilSection } from '../../src/core/council/lenses.js';
import { mergeCouncil, type CouncilIssueIn, type MemberReview } from '../../src/core/council/merge.js';
import { councilRoundSections, earlierIssues, reviewOfCurrentWork } from '../../src/core/council/round.js';
import { councilFor, memberUnavailable, type CouncilStage } from '../../src/core/council/settings.js';
import { councilReviewOf } from '../../src/core/council/store.js';
import { RunRefusedError } from '../../src/core/harness/supervisor.js';
import { getRunOutputs, validScore } from '../../src/core/harness/tools/handlers.js';
import { taskLastReviewDecision } from '../../src/core/learning/outcomes.js';
import { maxReasserts, openDisputes } from '../../src/core/learning/reviewIssues.js';
import { promptVersion } from '../../src/core/prompts/index.js';
import type { UsageTotals } from '../../src/core/metrics/usage.js';
import { runAgent, type ResearchDeps } from '../../src/core/research/deps.js';
import { reviewRunAccess } from '../../src/core/research/reviewAccess.js';
import { loopSettings, reviewerRunInput } from '../../src/core/research/reviewLoop.js';
import { plantStillEligible } from '../../src/core/learning/plants/candidates.js';
import { plantReviewInput, getPlant } from '../../src/core/learning/plants/store.js';
import type { OutputOverlay } from '../../src/core/learning/plants/types.js';
import { newId } from '../../src/core/store/repos.js';
import type { Task } from '../../src/core/types.js';
import { rootOf } from '../../src/core/workspace/tree.js';
import { applyCandidate, type Candidate } from './candidate.js';
import { meanRunCostUsd, UsageMeter, type RunKind } from './report.js';
import type { SettledCase } from './settled.js';

export type Verdict = 'pass' | 'fail' | 'invalid';
type Tally = { agree: number; disagree: number; invalid: number };
export type ArmStats = Tally & { costUsd: number; runs: number; shouldPass: Tally; shouldFail: Tally };
/** `skipped`: why a plant case was not replayed (`plantStillEligible`'s class of reason, never text); it has no verdicts. */
export type ReplayCase = SettledCase & { old?: Verdict; new?: Verdict; skipped?: string };

export type ReplayReport = {
  arms: Record<'old' | 'new', ArmStats>;
  /** Cases the old arm got wrong and the new arm right. */
  fixed: string[];
  /** Cases the old arm got right and the new arm wrong. */
  broken: string[];
  unchanged: number;
  cases: ReplayCase[];
  /** Why the replay stopped before the last case (the budget). */
  stopped?: string;
  /** What the runs used on the copy. */
  usage: UsageTotals;
};

export type ReplayOptions = {
  /** The single reviewer's model (default: the reviewer production would use now, `reviewerFor`). Council members keep their own. */
  model?: ModelRef;
  repeat?: number;
  /** The stored final review is the `old` verdict (R28: off by default). */
  oldStored?: boolean;
  budgetUsd?: number;
  /** Expected cost of a run of a kind (role and model) before one of that kind has a cost: one number for every kind, or per kind (`historyEstimate`). */
  estimateUsd?: number | ((kind: RunKind) => number | undefined);
};

type Arm = 'old' | 'new';

const tally = (): Tally => ({ agree: 0, disagree: 0, invalid: 0 });
const armStats = (): ArmStats => ({ ...tally(), costUsd: 0, runs: 0, shouldPass: tally(), shouldFail: tally() });

/** What a replay of the case starts its reviewer (or council members) with, before a candidate. */
type CaseInput = {
  task: Task; root: string; stage?: CouncilStage; input: ReturnType<typeof reviewerRunInput>; round: number; plantId?: string;
  /** A plant case's gate, asked when each of its runs has its worker slot (`RunOptions.mayStart`, council round 12). */
  mayStart?: () => string | undefined;
};

/**
 * Why a plant case must not be replayed now, else `undefined` (council round 11, correctness/F23 = privacy/F19): its
 * plant's start gate (`plantStillEligible`: the selection's predicate, privacy included, the planted field and the
 * whole overlay), asked before both arms and again when each run of the case has its worker slot (council round 12,
 * correctness/F23: an earlier arm's run may have made the task ineligible), so a replay never puts into a prompt an
 * output, a name or a citation that became upload-derived, exposed or excluded since it was planted. A case that is no plant case, or whose plant is
 * gone (`caseTask`), is not gated here.
 */
function plantCaseBlock(deps: Pick<ResearchDeps, 'store' | 'config'>, c: SettledCase): string | undefined {
  const plant = c.plantId ? getPlant(deps.store, c.plantId) : undefined;
  return plant ? plantStillEligible(deps, plant) : undefined;
}

/** The task a case replays and, for a plant case, the plant's overlay (undefined: the case's task is gone). */
function caseTask(deps: Pick<ResearchDeps, 'store' | 'config'>, c: SettledCase): { task: Task; overlay?: OutputOverlay } | undefined {
  if (!c.plantId) {
    const task = deps.store.tasks.get(c.taskId);
    return task ? { task } : undefined;
  }
  return getPlant(deps.store, c.plantId) && deps.store.tasks.get(c.taskId) ? plantReviewInput(deps, c.plantId) : undefined;
}

function caseInput(deps: Pick<ResearchDeps, 'store' | 'config'>, c: SettledCase): CaseInput | undefined {
  const { store, config } = deps;
  const got = caseTask(deps, c);
  if (!got) return undefined;
  const { task, overlay } = got;
  const stage = councilFor(config, task.type);
  // A council member gets the round note and the earlier issues in its review prompt, as in `councilStep`.
  const earlier = stage ? councilRoundSections(store, task, c.round) : '';
  return {
    task, root: rootOf(store, task.workspaceId), ...(stage ? { stage } : {}), input: reviewerRunInput(deps, task, c.round, {}, earlier, overlay), round: c.round,
    ...(c.plantId ? { plantId: c.plantId, mayStart: () => plantCaseBlock(deps, c) } : {}),
  };
}

/** The runs one review of a case takes: one, or one per blocking council member. */
const runsPerReview = (ci: CaseInput) => (ci.stage ? ci.stage.members.filter((m) => m.blocking).length : 1);

/** The verdict of the task's stored final review (of a plant case: the plant's). */
function storedVerdict(deps: Pick<ResearchDeps, 'store' | 'config'>, task: Task, plantId?: string): Verdict {
  if (plantId) {
    const verdict = getPlant(deps.store, plantId)?.verdict;
    return verdict === 'caught' ? 'fail' : verdict === 'missed' ? 'pass' : 'invalid';
  }
  const d = taskLastReviewDecision(deps.store, task);
  const council = councilReviewOf(d);
  if (council) return council.failed !== undefined ? 'invalid' : council.pass ? 'pass' : 'fail';
  const p = (d?.payload ?? {}) as { tool?: unknown; score?: unknown };
  if (p.tool !== 'submit_review' || !validScore(p.score)) return 'invalid';
  return (p.score as number) >= loopSettings(task.type, deps.config).passThreshold ? 'pass' : 'fail';
}

/** The verdict of `verdicts` of one arm: the majority of the valid ones; a tie or none is invalid. */
function majority(verdicts: Verdict[]): Verdict {
  const pass = verdicts.filter((v) => v === 'pass').length;
  const fail = verdicts.filter((v) => v === 'fail').length;
  return pass > fail ? 'pass' : fail > pass ? 'fail' : 'invalid';
}

class Stop extends Error {}

/**
 * The plan of a replay without running it: the cases that can be replayed, the runs and the estimated
 * cost (the mean cost of the stored reviewer runs of those tasks; `undefined` when none has a cost).
 * Building it also applies the candidate to each case's prompt, so a candidate that cannot be applied is
 * refused before anything runs (`CandidateError`).
 */
export function replayPlan(
  deps: Pick<ResearchDeps, 'store' | 'config'>,
  cases: SettledCase[],
  candidate: Candidate,
  opts: Pick<ReplayOptions, 'repeat' | 'oldStored'> = {},
): { cases: number; missing: string[]; skipped: Array<{ id: string; reason: string }>; runs: number; estimatedUsd?: number; perRunUsd?: number } {
  const repeat = Math.max(1, opts.repeat ?? 1);
  let runs = 0;
  const missing: string[] = [];
  const skipped: Array<{ id: string; reason: string }> = [];
  const reviewerRuns: string[] = [];
  for (const c of cases) {
    const blocked = plantCaseBlock(deps, c);
    if (blocked) {
      skipped.push({ id: c.plantId!, reason: blocked });
      continue;
    }
    const ci = caseInput(deps, c);
    if (!ci) {
      missing.push(c.taskId);
      continue;
    }
    applyCandidate(deps.store, ci.root, ci.input.systemPrompt, candidate);
    runs += (opts.oldStored ? 1 : 2) * repeat * runsPerReview(ci);
    reviewerRuns.push(...deps.store.agentRuns.list({ taskId: c.taskId, role: 'reviewer' }).map((r) => r.id));
  }
  const perRunUsd = meanRunCostUsd(deps.store, reviewerRuns);
  const plan = { cases: cases.length - missing.length - skipped.length, missing, skipped, runs };
  return perRunUsd === undefined ? plan : { ...plan, perRunUsd, estimatedUsd: Math.round(perRunUsd * runs * 1e4) / 1e4 };
}

/** Runs the two arms on every case. See the module doc. */
export async function runReplay(deps: ResearchDeps, cases: SettledCase[], candidate: Candidate, opts: ReplayOptions = {}): Promise<ReplayReport> {
  const { store, config } = deps;
  // Every case's candidate prompt first, so a candidate that cannot be applied to one of them (for example a
  // lesson proposal of another business tree) is refused before either arm of any case runs.
  replayPlan(deps, cases, candidate);
  const repeat = Math.max(1, opts.repeat ?? 1);
  const meter = new UsageMeter(store, { ...(opts.budgetUsd !== undefined ? { budgetUsd: opts.budgetUsd } : {}), ...(opts.estimateUsd !== undefined ? { estimateUsd: opts.estimateUsd } : {}) });
  const auditId = newId('rply');
  const report: ReplayReport = { arms: { old: armStats(), new: armStats() }, fixed: [], broken: [], unchanged: 0, cases: [], usage: meter.totals() };

  /** One reviewer run; its verdict. */
  const reviewRun = async (ci: CaseInput, arm: Arm, systemPrompt: string, model: ModelRef, extra: { effort?: string } = {}): Promise<{ verdict: Verdict; score?: number; issues: CouncilIssueIn[]; runId: string }> => {
    if (!meter.allows({ role: 'reviewer', model })) throw new Stop(meter.stopReason());
    // Started as production starts the case's review (`reviewRunAccess`), so offline only when that review is.
    const res = await runAgent(deps, {
      kind: 'audit', role: 'reviewer', workspaceId: ci.task.workspaceId, task: ci.task, round: ci.round, attempt: 1,
      prompt: ci.input.prompt, systemPrompt, model, ...reviewRunAccess(ci.task), promptVersion: promptVersion(systemPrompt),
      // A plant case's runs carry the plant id, so the knowledge tools read the plant's overlay (`plantOfRun`).
      runTags: { auditId: ci.plantId ?? auditId }, ...(extra.effort !== undefined ? { effort: extra.effort } : {}),
      ...(ci.input.promptReads.length ? { promptReads: ci.input.promptReads } : {}),
      ...(ci.mayStart ? { mayStart: ci.mayStart } : {}),
    });
    report.arms[arm].costUsd += meter.record(res.agentRunId);
    report.arms[arm].runs++;
    const review = getRunOutputs(store, res.agentRunId).review;
    if (res.status !== 'done' || !review || !validScore(review.score)) return { verdict: 'invalid', issues: [], runId: res.agentRunId };
    const pass = review.score >= loopSettings(ci.task.type, config).passThreshold;
    return { verdict: pass ? 'pass' : 'fail', score: review.score, issues: review.issues as CouncilIssueIn[], runId: res.agentRunId };
  };

  /** One council review: each blocking member alone, then the merge of round `reviewOfCurrentWork`. */
  const councilReview = async (ci: CaseInput & { stage: CouncilStage }, arm: Arm, systemPrompt: string): Promise<Verdict> => {
    const { stage, task, round } = ci;
    const reviews: MemberReview[] = [];
    for (const member of stage.members.filter((m) => m.blocking)) {
      const why = memberUnavailable(config, member);
      if (why !== undefined) return 'invalid';
      const memberPrompt = `${systemPrompt}\n\n${councilSection(member, stage)}`;
      const got = await reviewRun(ci, arm, memberPrompt, { provider: member.provider, model: member.model }, member.effort !== undefined ? { effort: member.effort } : {});
      if (got.verdict === 'invalid' || got.score === undefined) return 'invalid';
      reviews.push({ member, state: 'reviewed', runId: got.runId, score: got.score, issues: got.issues, questions: [], followUps: [] });
    }
    const merged = mergeCouncil({
      stage, round: reviewOfCurrentWork(store, task, round), reviews, earlier: earlierIssues(store, task, round),
      disputed: new Set(openDisputes(store, task, round, maxReasserts(config)).map((d) => d.issueId)),
    });
    return merged.pass ? 'pass' : 'fail';
  };

  /** Counts verdict `v` of `arm` (`by` -1: takes it back, for a case skipped after that arm ran). */
  const count = (arm: Arm, expected: SettledCase['expected'], v: Verdict, by: 1 | -1 = 1) => {
    const key = v === 'invalid' ? 'invalid' : v === expected ? 'agree' : 'disagree';
    report.arms[arm][key] += by;
    report.arms[arm][expected === 'pass' ? 'shouldPass' : 'shouldFail'][key] += by;
  };

  try {
    for (const c of cases) {
      const row: ReplayCase = { ...c };
      report.cases.push(row);
      // A plant case runs only while its plant is still eligible, checked before both arms (round 11).
      const blocked = plantCaseBlock(deps, c);
      if (blocked) {
        row.skipped = blocked;
        continue;
      }
      const ci = caseInput(deps, c);
      if (!ci) {
        row.old = row.new = 'invalid';
        count('old', c.expected, 'invalid');
        count('new', c.expected, 'invalid');
        continue;
      }
      const prompts: Record<Arm, string> = { old: ci.input.systemPrompt, new: applyCandidate(store, ci.root, ci.input.systemPrompt, candidate) };
      const model = opts.model ?? reviewerFor(ci.task.model, config);
      const counted: Array<[Arm, Verdict]> = [];
      try {
        for (const arm of ['old', 'new'] as const) {
          if (arm === 'old' && opts.oldStored) {
            row.old = storedVerdict(deps, ci.task, c.plantId);
            count('old', c.expected, row.old);
            counted.push(['old', row.old]);
            continue;
          }
          const verdicts: Verdict[] = [];
          for (let i = 0; i < repeat; i++) {
            const v = ci.stage ? await councilReview({ ...ci, stage: ci.stage }, arm, prompts[arm]) : (await reviewRun(ci, arm, prompts[arm], model)).verdict;
            verdicts.push(v);
            count(arm, c.expected, v);
            counted.push([arm, v]);
          }
          row[arm] = majority(verdicts);
        }
      } catch (e) {
        // A run of the case was refused at its start (council round 12, correctness/F23): the plant is no longer
        // eligible, so the whole case is skipped, for both arms, as if the gate before them had closed.
        if (!(e instanceof RunRefusedError)) throw e;
        for (const [arm, v] of counted) count(arm, c.expected, v, -1);
        delete row.old;
        delete row.new;
        row.skipped = e.reason;
      }
    }
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    report.stopped = e.message;
  }

  for (const row of report.cases) {
    if (row.old === undefined || row.new === undefined) continue;
    const right = (v: Verdict) => v === row.expected;
    const key = row.plantId ?? row.taskId;
    if (!right(row.old) && right(row.new)) report.fixed.push(key);
    else if (right(row.old) && !right(row.new)) report.broken.push(key);
    else report.unchanged++;
  }
  for (const arm of ['old', 'new'] as const) report.arms[arm].costUsd = Math.round(report.arms[arm].costUsd * 1e6) / 1e6;
  report.usage = meter.totals();
  return report;
}
