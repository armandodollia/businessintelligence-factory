/**
 * Fixtures of the evidence-changed flag tests: a business tree with findings, artifacts and the items
 * that cite them (each with the save Decision a real save writes), fact lineage changes and the
 * scheduler's "what changed" Decision. Rows are written directly, as a finished task would leave them.
 */
import { createHash } from 'node:crypto';
import { addObservation } from '../../../src/core/knowledge/facts.js';
import { flowRepos } from '../../../src/core/flows/repos.js';
import type { Flow } from '../../../src/core/flows/types.js';
import type { Store } from '../../../src/core/store/db.js';
import { newId } from '../../../src/core/store/repos.js';
import { recordSystemDecision } from '../../../src/core/systemDecision.js';
import type { Artifact, Competitor, Decision, Finding, Persona, Recommendation, SymptomHypothesis, Task } from '../../../src/core/types.js';
import { createWorkspace } from '../../../src/core/workspace/tree.js';
import { knowledgeRepos } from '../../../src/core/store/repos.js';

export const DAY_MS = 86_400_000;

export function tree(store: Store, name = 'Acme') {
  const root = createWorkspace(store, { name, sector: 'saas' });
  const child = createWorkspace(store, { name: `${name} EU`, sector: 'saas', parentWorkspaceId: root.id });
  return { root: root.id, child: child.id };
}

export function task(store: Store, workspaceId: string, extra: Partial<Task> = {}): Task {
  return store.tasks.insert({
    id: newId('tsk'), workspaceId, runId: newId('rrun'), phase: 'synthesis', type: 'synthesize_recommendations', brief: 'b', subject: 'Acme',
    model: { provider: 'claude', model: 'sonnet' }, needsBrowser: false, acceptanceCriteria: [], status: 'verified', round: 1,
    createdAt: new Date().toISOString(), ...extra,
  });
}

/** A Decision as an agent's save tool writes it (the item's save decision). */
export function saveDecision(store: Store, workspaceId: string, payload: Record<string, unknown>, refs: string[] = []): Decision {
  return store.decisions.insert({
    id: newId('dec'), workspaceId, agentRunId: newId('run'), role: 'worker', model: { provider: 'claude', model: 'sonnet' },
    kind: 'decision', payload, refs, promptVersion: 'pv1', createdAt: new Date().toISOString(),
  });
}

export function artifact(store: Store, workspaceId: string, extra: Partial<Artifact> = {}): Artifact {
  const id = newId('art');
  return store.artifacts.insert({
    id, workspaceId, kind: 'screenshot', path: `${id}.png`, sha256: createHash('sha256').update(id).digest('hex'), mime: 'image/png',
    capturedAt: new Date().toISOString(), title: 'Pricing page', ...extra,
  });
}

export function finding(store: Store, workspaceId: string, extra: Partial<Finding> = {}): Finding {
  const id = newId('fnd');
  const t = extra.taskId ? undefined : task(store, workspaceId, { phase: 'deep_dives', type: 'news_scan' });
  const f = store.findings.insert({
    id, workspaceId, runId: t?.runId ?? 'rrun_x', taskId: t?.id ?? extra.taskId!, subject: 'Acme Pro', claim: 'Acme Pro costs $10 a month',
    criteria: {}, evidence: [], status: 'verified', createdAt: new Date().toISOString(), lifecycle: 'current', ...extra,
  });
  saveDecision(store, workspaceId, { tool: 'save_finding', findingId: id }, [id]);
  return store.findings.get(f.id)!;
}

/** A newer version replaces `f` (an applied `replace` observation, as a task end leaves it). */
export function replaceFinding(store: Store, f: Finding, claim = 'Acme Pro costs $12 a month'): Finding {
  const next = store.findings.insert({
    id: newId('fnd'), workspaceId: f.workspaceId, runId: f.runId, taskId: f.taskId, subject: f.subject, claim, criteria: {}, evidence: f.evidence,
    status: 'verified', createdAt: new Date().toISOString(), lineageId: f.lineageId ?? f.id, version: (f.version ?? 1) + 1, replacesId: f.id,
    lifecycle: 'current',
  });
  store.findings.update(f.id, { lifecycle: 'replaced' });
  addObservation(store, {
    workspaceId: f.workspaceId, finding: next, kind: 'replace', priorFindingId: f.id, status: 'applied', appliedAt: new Date().toISOString(),
    agentRunId: 'run_replacer',
  });
  return store.findings.get(next.id)!;
}

export function recommendation(store: Store, workspaceId: string, findingIds: string[], extra: Partial<Recommendation> = {}): Recommendation {
  const t = extra.taskId ? undefined : task(store, workspaceId);
  const rec = store.recommendations.insert({
    id: newId('rec'), workspaceId, title: 'Lower the Pro price', summary: 'Price Pro below Acme to win switchers.', criteria: {}, findingIds,
    personaFeedback: [], priority: 1, createdAt: new Date().toISOString(), status: 'verified', taskId: t?.id, ...extra,
  });
  saveDecision(store, workspaceId, { tool: 'save_recommendation', recommendationId: rec.id }, [rec.id]);
  return store.recommendations.get(rec.id)!;
}

export function hypothesis(store: Store, workspaceId: string, evidence: string[], extra: Partial<SymptomHypothesis> = {}): SymptomHypothesis {
  const t = task(store, workspaceId, { type: 'symptom_hypotheses' });
  const symptomId = newId('sym');
  store.symptoms.insert({ id: symptomId, workspaceId, kind: 'symptom', title: 'Churn', detail: '', criteria: {}, evidence: [] });
  const h = store.symptomHypotheses.insert({
    id: newId('hyp'), workspaceId, symptomId, hypothesis: 'Price rises drive churn', confidence: 60, evidence, taskId: t.id,
    createdAt: new Date().toISOString(), status: 'verified', ...extra,
  });
  saveDecision(store, workspaceId, { tool: 'save_hypothesis', hypothesisId: h.id }, [h.id]);
  return store.symptomHypotheses.get(h.id)!;
}

export function persona(store: Store, workspaceId: string, evidence: string[], extra: Partial<Persona> = {}): Persona {
  const t = task(store, workspaceId, { phase: 'market_research', type: 'persona_profile' });
  const p = store.personas.insert({
    id: newId('per'), workspaceId, slug: `smb-${newId('x')}`, segment: 'Small business owners', agentMdPath: '/nonexistent/persona.md', version: 1,
    profile: { goals: { value: 'Save time', confidence: 0.8, evidence } }, status: 'verified', taskId: t.id, ...extra,
  });
  saveDecision(store, workspaceId, { tool: 'save_persona', personaId: p.id }, [p.id]);
  return store.personas.get(p.id)!;
}

export function competitor(store: Store, workspaceId: string, evidence: string[], extra: Partial<Competitor> = {}): Competitor {
  const t = task(store, workspaceId, { phase: 'competitor_discovery', type: 'discover_competitors' });
  const now = new Date().toISOString();
  const c = store.competitors.insert({
    id: newId('cmp'), workspaceId, name: `Rival ${newId('x')}`, threat: 3, directness: 3, comparison: { pricing: 3, onboarding: 3, ux: 3, features: 3 },
    evidence, taskId: t.id, createdAt: now, updatedAt: now, status: 'verified', ...extra,
  });
  saveDecision(store, workspaceId, { tool: 'save_competitor', competitorId: c.id }, [c.id]);
  return store.competitors.get(c.id)!;
}

/** A current, verified flow version whose steps cite `stepArtifacts` (one step each, in order). */
export function flow(store: Store, workspaceId: string, rootWorkspaceId: string, stepArtifacts: string[], extra: Partial<Flow> = {}): Flow {
  const t = task(store, workspaceId, { phase: 'deep_dives', type: 'flow_walkthrough' });
  const r = flowRepos(store);
  const now = new Date().toISOString();
  const typeId = newId('flt');
  r.flowTypes.insert({ id: typeId, rootWorkspaceId, key: `signup-${typeId}`, name: 'Sign-up', definition: 'Create an account', status: 'active', createdAt: now, updatedAt: now });
  const entity = knowledgeRepos(store).entities.insert({
    id: newId('ent'), rootWorkspaceId, workspaceId, kind: 'competitor', name: `Rival ${typeId}`, nameKey: `rival ${typeId.toLowerCase()}`, aliases: [],
    createdAt: now, updatedAt: now,
  });
  const id = newId('flw');
  const f: Flow = {
    id, workspaceId, rootWorkspaceId, subjectEntityId: entity.id, flowTypeId: typeId, variant: 'default', variantKey: 'default', isPrimary: true,
    name: 'Rival sign-up', goal: 'An account', reachedGoal: true, stepsHash: 'hash1', lineageId: id, version: 1, lifecycle: 'current',
    status: 'verified', taskId: t.id, firstSeenAt: now, confirmCount: 0, createdAt: now, ...extra,
  };
  r.flows.insert(f);
  stepArtifacts.forEach((a, i) => r.flowSteps.insert({ flowId: id, seq: i + 1, action: `step ${i + 1}`, observation: 'seen', asked: [], artifactId: a }));
  saveDecision(store, workspaceId, { tool: 'save_flow', flowId: id, stepsHash: f.stepsHash, result: { relation: 'new' } }, [id, ...stepArtifacts]);
  return r.flows.get(id)!;
}

/** The scheduler's "what changed" Decision of a node, naming changed screenshots (`prev` → `next`). */
export function whatChanged(store: Store, workspaceId: string, changed: Array<{ prev: string; next: string }>, extra: Record<string, unknown> = {}): Decision {
  return recordSystemDecision({ store }, {
    workspaceId, actor: 'scheduler',
    payload: {
      tool: 'scheduler', event: 'what_changed', scheduleId: 'sch_weekly', scheduleName: 'Weekly competitors', phase: 'deep_dives', prevRunId: 'rrun_prev',
      nextRunId: 'rrun_next', newFindings: [], removedSubjects: [], replaced: [], retracted: [], confirmed: 0,
      changedArtifacts: changed.map((c) => ({ subject: 'Acme', flow: 'pricing', step: 1, ...c })),
      flows: { newFlows: [], newVersions: [], confirmed: 0, rankMoves: [] },
      ...extra,
    },
  });
}
