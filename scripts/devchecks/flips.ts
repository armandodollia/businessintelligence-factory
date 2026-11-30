/**
 * Flip detection (design 2026-11-26-review-signals-design.md §6.2, rulings R29, R30): how often a persona's
 * reaction or a flow head-to-head changes when nothing that matters changed, against a control in which
 * nothing changed at all.
 *
 * Panel. A seeded sample of current reactions (recommendation × segment persona). Per sample three reads by
 * the persona on its seat, with the prompt the panel uses (`personaReadInput`): `base` and `control` (the
 * same prompt), and `perturbed` (the recommendation paraphrased, or its summary sentences and findings
 * reordered). A paraphrase that loses a number, name or id falls back to reordering for that sample, and
 * the report says so. Control flip: base vs control. Perturbed flip: base vs perturbed. The difference is
 * what the framing alone does.
 *
 * Flows. A seeded sample of (flow type, persona) with stored live broad verdicts. The persona's stage-1
 * sittings are run again with the order seed `<persona id>#flip1` and, as the control, with its own seed.
 * Per pair judged in the stored verdicts and in both re-runs (a pair one re-run left out is reported missing,
 * not compared): a changed winner is a flip, win ↔ tie a soft flip.
 *
 * Flip of a reaction (R30): a score that moves by 2 or more on its 1 to 5 scale. Adoption crossing the middle
 * (2 or less to 4 or more) is such a move, so it needs no rule of its own.
 */
import { liveVerdicts } from '../../src/core/flows/verdicts.js';
import { listFlowTypes } from '../../src/core/flows/catalog.js';
import { rankableFlows } from '../../src/core/flows/flows.js';
import { broadSittingInput, shuffled } from '../../src/core/flows/round.js';
import type { FlowVerdict } from '../../src/core/flows/types.js';
import { feedbackOfRun, personaReadInput } from '../../src/core/market/panel.js';
import { isOutputUsable } from '../../src/core/research/outputs.js';
import { runAgent, type ResearchDeps } from '../../src/core/research/deps.js';
import { PERSONA_FEEDBACK_KEYS } from '../../src/core/scoring/criteria.js';
import { segmentPersonas } from '../../src/core/stakeholders/personas.js';
import type { Store } from '../../src/core/store/db.js';
import type { ModelRef, Persona, PersonaFeedback, Recommendation } from '../../src/core/types.js';
import { treeWorkspaceIds } from '../../src/core/evidence/synthesis.js';
import { paraphraseSummary, reorderRecommendation } from './perturb.js';
import type { UsageTotals } from '../../src/core/metrics/usage.js';
import { UsageMeter, type RunKind } from './report.js';
import { offlineModel } from '../../src/core/harness/offline.js';

type Scores = PersonaFeedback['scores'];
type Winner = 'a' | 'b' | 'tie';

/** Points a score must move by to count as a flip (R30). */
export const FLIP_POINTS = 2;

/** Whether two reactions differ by a flip, and on which scales. */
export function reactionFlip(a: Scores, b: Scores): { flipped: boolean; scales: string[] } {
  const scales = PERSONA_FEEDBACK_KEYS.filter((k) => Math.abs(a[k] - b[k]) >= FLIP_POINTS);
  return { flipped: scales.length > 0, scales };
}

/** Two verdicts on one pair (same orientation): the same, a changed winner (flip), or a win against a tie (soft flip). */
export function verdictFlip(a: Winner, b: Winner): 'same' | 'flip' | 'soft_flip' {
  if (a === b) return 'same';
  return a === 'tie' || b === 'tie' ? 'soft_flip' : 'flip';
}

/**
 * Flip rates of `samples`: under perturbation, in the control, and their difference (what the perturbation
 * alone does). `n`: the distinct keys (samples or pairs) measured.
 */
export function flipReport(samples: Array<{ control: boolean; flipped: boolean; key: string }>): { perturbed: number; control: number; difference: number; n: number } {
  const rate = (xs: typeof samples) => (xs.length ? xs.filter((s) => s.flipped).length / xs.length : 0);
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const perturbed = rate(samples.filter((s) => !s.control));
  const control = rate(samples.filter((s) => s.control));
  return { perturbed: r3(perturbed), control: r3(control), difference: r3(perturbed - control), n: new Set(samples.map((s) => s.key)).size };
}

/** The first `n` of `items` in the order of `seed`. */
const sampleOf = <T>(items: T[], n: number, seed: string): T[] => shuffled(items, seed).slice(0, Math.max(0, n));

const workspacesOf = (store: Store, workspaceId?: string) => (workspaceId ? treeWorkspaceIds(store, workspaceId) : store.workspaces.list().map((w) => w.id));

class Stop extends Error {}

// --- panel -----------------------------------------------------------------------------------------

export type PanelSample = { rec: Recommendation; persona: Persona };

/** A seeded sample of the current reactions of segment personas to usable recommendations. */
export function panelSamples(store: Store, opts: { workspaceId?: string; sample: number; seed: string }): PanelSample[] {
  const all = workspacesOf(store, opts.workspaceId).flatMap((ws) => {
    const personas = new Map(segmentPersonas(store, ws).filter(isOutputUsable).map((p) => [p.id, p]));
    return store.recommendations
      .list({ workspaceId: ws })
      .filter(isOutputUsable)
      .flatMap((rec) => (rec.personaFeedback ?? []).flatMap((f) => (personas.has(f.personaId) ? [{ rec, persona: personas.get(f.personaId)! }] : [])));
  });
  return sampleOf(all, opts.sample, opts.seed);
}

export type PanelFlipSample = {
  recommendationId: string;
  personaId: string;
  perturbation: 'paraphrase' | 'reorder';
  /** Why a paraphrase was not used (it fell back to reordering): reason classes only, never a token (privacy/F18). */
  fellBack?: string;
  reads: Partial<Record<'base' | 'control' | 'perturbed', Scores>>;
  controlFlip?: string[];
  perturbedFlip?: string[];
};

export type PanelFlipReport = {
  samples: PanelFlipSample[];
  /** Per scale, and `any` (at least one scale flipped). Samples with a read missing count nowhere. */
  scales: Record<string, ReturnType<typeof flipReport>>;
  incomplete: number;
  stopped?: string;
  /** What the runs used on the copy. */
  usage: UsageTotals;
};

export type FlipOptions = { budgetUsd?: number; estimateUsd?: number | ((kind: RunKind) => number | undefined) };

function meterOf(store: Store, opts: FlipOptions): UsageMeter {
  return new UsageMeter(store, { ...(opts.budgetUsd !== undefined ? { budgetUsd: opts.budgetUsd } : {}), ...(opts.estimateUsd !== undefined ? { estimateUsd: opts.estimateUsd } : {}) });
}

const toScores = (s: { appeal: number; adoption: number; willingness_to_pay: number; friction: number }): Scores => ({
  appeal: s.appeal, adoption: s.adoption, willingnessToPay: s.willingness_to_pay, friction: s.friction,
});

/** Runs the panel flip check on `samples`. `paraphrase`: the model that paraphrases (else every sample is reordered). */
export async function runPanelFlips(deps: ResearchDeps, samples: PanelSample[], opts: FlipOptions & { paraphrase?: ModelRef; seed?: string } = {}): Promise<PanelFlipReport> {
  const meter = meterOf(deps.store, opts);
  const report: PanelFlipReport = { samples: [], scales: {}, incomplete: 0, usage: meter.totals() };
  /** Before a run of `kind`: the budget allows it at that kind's expected cost, or the check stops. */
  const guard = (kind: RunKind) => {
    if (!meter.allows(kind)) throw new Stop(meter.stopReason());
  };

  /** One read by the persona, with the prompt reads the panel logs (`personaReadInput`); its scores, or undefined when it gave no answer. */
  const read = async (rec: Recommendation, persona: Persona): Promise<Scores | undefined> => {
    const input = personaReadInput(deps, rec, persona);
    guard({ role: 'persona', model: input.model });
    // Started as the panel starts this read (the run the flip check measures), so not offline.
    const res = await runAgent(deps, {
      kind: 'work', role: 'persona', workspaceId: rec.workspaceId, round: 1, attempt: 1, prompt: input.prompt, systemPrompt: input.systemPrompt,
      model: input.model, needsBrowser: false, promptVersion: input.promptVersion,
      promptReads: input.promptReads,
      ...(input.effort !== undefined ? { effort: input.effort } : {}),
    });
    meter.record(res.agentRunId);
    const got = feedbackOfRun(deps, res.agentRunId, rec.id);
    return got ? toScores(got.input.scores) : undefined;
  };

  try {
    for (const [i, { rec, persona }] of samples.entries()) {
      const row: PanelFlipSample = { recommendationId: rec.id, personaId: persona.id, perturbation: 'reorder', reads: {} };
      report.samples.push(row);
      let perturbed: Recommendation = { ...rec, ...reorderRecommendation(rec, `${opts.seed ?? 'flip'}#${i}`) };
      if (opts.paraphrase) {
        guard({ role: 'worker', model: offlineModel(deps.config, opts.paraphrase) ?? opts.paraphrase });
        const p = await paraphraseSummary(deps, rec, opts.paraphrase, (id) => void meter.record(id));
        if ('summary' in p) {
          perturbed = { ...rec, summary: p.summary };
          row.perturbation = 'paraphrase';
        } else row.fellBack = p.fallback;
      }
      const base = await read(rec, persona);
      const control = await read(rec, persona);
      const changed = await read(perturbed, persona);
      if (base) row.reads.base = base;
      if (control) row.reads.control = control;
      if (changed) row.reads.perturbed = changed;
      if (base && control) row.controlFlip = reactionFlip(base, control).scales;
      if (base && changed) row.perturbedFlip = reactionFlip(base, changed).scales;
    }
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    report.stopped = e.message;
  }

  const complete = report.samples.filter((s) => s.controlFlip && s.perturbedFlip);
  report.incomplete = report.samples.length - complete.length;
  for (const scale of [...PERSONA_FEEDBACK_KEYS, 'any'] as const) {
    const hit = (scales: string[]) => (scale === 'any' ? scales.length > 0 : scales.includes(scale));
    report.scales[scale] = flipReport(
      complete.flatMap((s) => {
        const key = `${s.recommendationId}|${s.personaId}`;
        return [{ control: true, flipped: hit(s.controlFlip!), key }, { control: false, flipped: hit(s.perturbedFlip!), key }];
      }),
    );
  }
  report.usage = meter.totals();
  return report;
}

// --- flows -----------------------------------------------------------------------------------------

export type FlowSample = { persona: Persona; flowTypeId: string; stored: FlowVerdict[] };

/** A seeded sample of (flow type, segment persona) with stored live broad verdicts. */
export function flowSamples(store: Store, opts: { workspaceId?: string; sample: number; seed: string }): FlowSample[] {
  const all = workspacesOf(store, opts.workspaceId).flatMap((ws) => {
    const personas = segmentPersonas(store, ws).filter(isOutputUsable);
    return listFlowTypes(store, ws, { status: 'active' })
      .filter((t) => rankableFlows(store, ws, t.id).length >= 2)
      .flatMap((t) => {
        const live = liveVerdicts(store, ws, t.id).filter((v) => v.stage === 'broad');
        return personas.flatMap((persona) => {
          const stored = live.filter((v) => v.personaId === persona.id);
          return stored.length ? [{ persona, flowTypeId: t.id, stored }] : [];
        });
      });
  });
  return sampleOf(all, opts.sample, opts.seed);
}

/** The order seed of the perturbed re-run of a persona's sittings. */
export const flipSeed = (persona: Pick<Persona, 'id'>) => `${persona.id}#flip1`;

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** The verdicts a persona run submitted, by pair, oriented as stored (first id the smaller). */
function verdictsOfRun(store: Store, agentRunId: string): Map<string, Winner> {
  const out = new Map<string, Winner>();
  for (const d of store.decisions.list({ agentRunId, kind: 'flow_verdicts' })) {
    const p = d.payload as { tool?: string; input?: { verdicts?: Array<{ a: string; b: string; winner: Winner }> } } | null;
    if (p?.tool !== 'submit_flow_verdicts') continue;
    for (const v of p.input?.verdicts ?? []) {
      const flipped = v.a > v.b;
      const winner: Winner = !flipped || v.winner === 'tie' ? v.winner : v.winner === 'a' ? 'b' : 'a';
      const key = pairKey(v.a, v.b);
      if (!out.has(key)) out.set(key, winner);
    }
  }
  return out;
}

/** Why a group has no sittings: its persona's panel seat cannot be started (a class, never the seat's reason text). */
const SEAT_UNAVAILABLE = 'seat unavailable';

/**
 * `pairs`: stored pairs judged again in both arms (the only ones compared); `missing`: stored pairs the
 * control or the perturbed re-run gave no verdict on (counted nowhere, like an incomplete panel sample);
 * `unavailable`: `SEAT_UNAVAILABLE` when the group has no sittings.
 */
export type FlowFlipGroup = {
  personaId: string; flowTypeId: string; pairs: number; missing: number; flip: ReturnType<typeof flipReport>; softFlip: ReturnType<typeof flipReport>; unavailable?: string;
};
export type FlowFlipReport = { groups: FlowFlipGroup[]; flip: ReturnType<typeof flipReport>; softFlip: ReturnType<typeof flipReport>; missing: number; stopped?: string; usage: UsageTotals };

type Observation = { control: boolean; v: ReturnType<typeof verdictFlip>; key: string };

/** The observations of pairs judged in both arms: a pair missing from one arm is compared in neither. */
function matchedPairs(xs: Observation[]): Observation[] {
  const arms = new Map<string, Set<boolean>>();
  for (const x of xs) arms.set(x.key, (arms.get(x.key) ?? new Set()).add(x.control));
  return xs.filter((x) => arms.get(x.key)!.size === 2);
}

/** Runs the flows flip check on `samples`. */
export async function runFlowFlips(deps: ResearchDeps, samples: FlowSample[], opts: FlipOptions = {}): Promise<FlowFlipReport> {
  const meter = meterOf(deps.store, opts);
  const all: Observation[] = [];
  const report: FlowFlipReport = { groups: [], flip: flipReport([]), softFlip: flipReport([]), missing: 0, usage: meter.totals() };
  const summarize = (xs: Observation[], kind: 'flip' | 'soft_flip') => flipReport(xs.map((x) => ({ control: x.control, flipped: x.v === kind, key: x.key })));

  try {
    for (const { persona, flowTypeId, stored } of samples) {
      const before = new Map(stored.map((v) => [pairKey(v.flowAId, v.flowBId), v.winner]));
      const judged: Observation[] = [];
      let unavailable: string | undefined;
      for (const [control, seed] of [[true, persona.id], [false, flipSeed(persona)]] as const) {
        for (const sitting of broadSittingInput(deps, persona, flowTypeId, { seed })) {
          if (sitting.unavailable !== undefined) {
            // A class only (privacy/F18): the sitting's reason names the persona's slug, made from stored text.
            unavailable = SEAT_UNAVAILABLE;
            break;
          }
          if (!meter.allows({ role: 'persona', model: sitting.model })) throw new Stop(meter.stopReason());
          // Started as the flow ranking starts this sitting (the run the flip check measures), so not offline.
          const res = await runAgent(deps, {
            kind: 'work', role: 'persona', workspaceId: persona.workspaceId, round: 1, attempt: 1, prompt: sitting.prompt, systemPrompt: sitting.systemPrompt,
            model: sitting.model, needsBrowser: false, promptVersion: sitting.promptVersion, promptReads: sitting.promptReads,
            ...(sitting.effort !== undefined ? { effort: sitting.effort } : {}),
          });
          meter.record(res.agentRunId);
          for (const [key, winner] of verdictsOfRun(deps.store, res.agentRunId)) {
            const was = before.get(key);
            if (was !== undefined) judged.push({ control, v: verdictFlip(was, winner), key: `${persona.id}|${flowTypeId}|${key}` });
          }
        }
      }
      const mine = matchedPairs(judged);
      const pairs = new Set(mine.map((m) => m.key)).size;
      all.push(...mine);
      report.missing += before.size - pairs;
      report.groups.push({
        personaId: persona.id, flowTypeId, pairs, missing: before.size - pairs, flip: summarize(mine, 'flip'), softFlip: summarize(mine, 'soft_flip'),
        ...(unavailable !== undefined ? { unavailable } : {}),
      });
    }
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    report.stopped = e.message;
  }
  report.flip = summarize(all, 'flip');
  report.softFlip = summarize(all, 'soft_flip');
  report.usage = meter.totals();
  return report;
}

// --- plans -----------------------------------------------------------------------------------------

/** Runs a panel flip check makes: three reads per sample, plus the paraphrase run. */
export const panelRuns = (samples: number, paraphrase: boolean) => samples * (paraphrase ? 4 : 3);

/** Runs a flows flip check makes: each sample's sittings, once per seed. */
export function flowRuns(deps: ResearchDeps, samples: FlowSample[]): number {
  return samples.reduce((n, s) => n + broadSittingInput(deps, s.persona, s.flowTypeId).length + broadSittingInput(deps, s.persona, s.flowTypeId, { seed: flipSeed(s.persona) }).length, 0);
}
