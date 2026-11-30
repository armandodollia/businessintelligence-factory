/**
 * Seeds for the planted-defect tests: a research harness, a business tree "Acme" (root and child) with a
 * competitor "Globex", a second tree "Initech", and helpers that run tasks to `verified` through the real
 * review loop with scripted (fake) runs. Plant runs (kind `audit`) answer with `plantReview`, which a test
 * replaces (`w.state.plant`).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BifConfig } from '../../../src/core/config/schema.js';
import { flowToolHandlers } from '../../../src/core/flows/tools.js';
import { retroToolHandlers } from '../../../src/core/learning/lessons/retro.js';
import { marketToolHandlers } from '../../../src/core/market/personas.js';
import type { FakeScript } from '../../../src/core/harness/adapter.js';
import type { AgentRequest } from '../../../src/core/research/deps.js';
import { runTaskWithReview } from '../../../src/core/research/reviewLoop.js';
import { PERSONA_FIELDS } from '../../../src/core/scoring/criteria.js';
import { scoringToolHandlers } from '../../../src/core/scoring/priority.js';
import type { Store } from '../../../src/core/store/db.js';
import { newId } from '../../../src/core/store/repos.js';
import type { Task } from '../../../src/core/types.js';
import { createWorkspace } from '../../../src/core/workspace/tree.js';
import { linkCompetitor } from '../../../src/core/knowledge/entityLinks.js';
import { recordPromptReads } from '../../../src/core/knowledge/promptReads.js';
import { addTask, researchSetup, review } from '../helpers/research.js';

/** The claim of the finding the finding task saves: every text mutator applies to it. */
export const CLAIM = 'Acme Pro costs $10 a month, up to 3 teams; the page says "only 20 seats left today" and some users often switch.';
export const REC_TITLE = 'Match Globex on price';
export const REC_SUMMARY = 'Lower the Pro price to $8 a month, since many buyers compare it with Globex.';

/** A review as a plant run sends it. */
export type PlantScript = (req: AgentRequest) => FakeScript;

export function plantWorld(opened: Store[], opts: { config?: (c: BifConfig) => void } = {}) {
  const state: { plant: PlantScript; review: (req: AgentRequest) => FakeScript; retro?: (req: AgentRequest) => FakeScript } = {
    plant: () => review(9),
    review: () => review(9),
  };
  const dir = mkdtempSync(join(tmpdir(), 'bif-plants-'));
  const s = researchSetup(opened, {
    dir,
    ...(opts.config ? { config: opts.config } : {}),
    extraHandlers: () => ({ ...marketToolHandlers({ dataDir: dir }), ...scoringToolHandlers(), ...retroToolHandlers(), ...flowToolHandlers() }),
    pick: (r) => {
      if (r.kind === 'audit') return state.plant(r);
      if (r.kind === 'retro') return state.retro?.(r);
      if (r.kind === 'review') return state.review(r);
      if (r.kind !== 'work') return undefined;
      return async (t) => {
        const art = (async (content: string) =>
          ((await t.call('save_artifact', { kind: 'text', mime: 'text/plain', content })) as { artifactId: string }).artifactId);
        if (r.task?.type === 'synthesize_recommendations') {
          const fid = /\b(fnd_[0-9A-Z]{26})\b/.exec(JSON.stringify(r.task.brief))?.[1];
          await t.call('save_recommendation', { title: REC_TITLE, summary: REC_SUMMARY, criteria: {}, finding_ids: [fid] });
          await t.call('submit_result', { summary: 'one recommendation' });
          return;
        }
        if (r.task?.type === 'persona_profile') {
          const a = await art('interview notes about SMB owners');
          const profile = Object.fromEntries(PERSONA_FIELDS.map((f) => [f, { value: `Usually pays about $40 a month for ${f}.`, confidence: 0.6, evidence: [a] }]));
          await t.call('save_persona', { segment: 'SMB owner', audience: 'external', profile });
          await t.call('submit_result', { summary: 'persona', evidence: [a] });
          return;
        }
        const a1 = await art('Acme Pro pricing page: $10 a month');
        const a2 = await art('Acme blog post');
        const claim = /\bCLAIM=(.+)$/m.exec(r.task?.brief ?? '')?.[1] ?? CLAIM;
        await t.call('save_finding', { claim, subject: 'Acme', evidence: [a1] });
        await t.call('submit_result', { summary: `Acme Pro costs $10 a month`, evidence: [a2] });
      };
    },
  });
  const root = createWorkspace(s.store, { name: 'Acme', sector: 'saas' });
  const child = createWorkspace(s.store, { name: 'Acme Pay', sector: 'saas', parentWorkspaceId: root.id });
  const other = createWorkspace(s.store, { name: 'Initech', sector: 'saas' });
  const now = new Date().toISOString();
  const globex = s.store.competitors.insert({
    id: newId('cmp'), workspaceId: root.id, name: 'Globex', threat: 3, directness: 3, comparison: { pricing: 3, onboarding: 3, ux: 3, features: 3 },
    evidence: [], createdAt: now, updatedAt: now, status: 'verified',
  });
  linkCompetitor(s.store, globex);

  /** A finding task of `workspaceId` run to `verified` (its finding is `claim`, by default `CLAIM`). */
  const findingTask = async (workspaceId = root.id, claim?: string): Promise<Task> =>
    runTaskWithReview(addTask(s.store, { workspaceId, subject: 'Acme', ...(claim ? { brief: `Scan recent news about Acme\nCLAIM=${claim}` } : {}) }), s.deps);
  /** A synthesis task citing `findingId`, run to `verified`. */
  const synthesisTask = async (findingId: string, workspaceId = root.id): Promise<Task> =>
    runTaskWithReview(addTask(s.store, { workspaceId, type: 'synthesize_recommendations', phase: 'synthesis', brief: `Synthesize from ${findingId}`, subject: undefined }), s.deps);
  /** A persona task, run to `verified`. */
  const personaTask = async (workspaceId = root.id): Promise<Task> =>
    runTaskWithReview(addTask(s.store, { workspaceId, type: 'persona_profile', phase: 'market_research', subject: undefined }), s.deps);
  const findingOf = (task: Task) => s.store.findings.list({ workspaceId: task.workspaceId }).find((f) => f.taskId === task.id)!;
  /**
   * A worker run of a new task of the root writes `caption` on the artifact the finding `findingId` cites first (a
   * capture of the same bytes fills its empty caption). Before writing, the run reads a page: an internal upload when
   * `exposed` (the run is upload-exposed when it writes), else a public page that `classify` makes upload-derived
   * later (an upload of identical bytes), so the writer is classified exposed after the caption was written.
   */
  const captionWriter = (findingId: string, caption: string, exposed: boolean) => {
    const t = addTask(s.store, { workspaceId: root.id, status: 'running' });
    const agentRunId = newId('run');
    s.store.agentRuns.insert({ id: agentRunId, workspaceId: root.id, taskId: t.id, role: 'worker', model: t.model, token: agentRunId, status: 'done', startedAt: new Date().toISOString() });
    const page = s.artifacts.save({ workspaceId: root.id, kind: exposed ? 'upload' : 'text', mime: 'text/plain', bytes: `page read by ${agentRunId}` });
    recordPromptReads({ store: s.store }, { agentRunId, taskId: t.id, workspaceId: root.id, role: 'worker', model: t.model, promptVersion: 'pv' }, [
      { query: 'pages', scope: 'node', results: [{ id: page.id, kind: 'artifact' }], pieces: [], tokensReturned: 10, uploadDerived: exposed },
    ]);
    const cited = s.store.artifacts.get(s.store.findings.get(findingId)!.evidence[0]!)!;
    const { bytes } = s.artifacts.read(cited.id);
    const captioned = s.artifacts.save({ workspaceId: root.id, kind: cited.kind, mime: cited.mime, bytes, description: caption, agentRunId, taskId: t.id });
    if (captioned.id !== cited.id || captioned.description !== caption) throw new Error('the caption was not written on the cited artifact');
    return { artifactId: cited.id, classify: () => void s.store.artifacts.update(page.id, { uploadDerived: true }) };
  };
  return { ...s, state, root, child, other, globex, findingTask, synthesisTask, personaTask, findingOf, captionWriter };
}

/**
 * Every output table the plants must never write (design §3.8 rule 1): findings, finding_evidence,
 * recommendations, personas, flows, flow_steps, competitors, symptom hypotheses, entities, the item texts
 * (artifact texts, chunks, scope rows, relations) and the search index (the FTS tables).
 */
export const OUTPUT_TABLES = [
  'findings', 'finding_evidence', 'recommendations', 'personas', 'flows', 'flow_steps', 'flow_checks', 'competitors', 'symptoms', 'symptom_hypotheses',
  'entities', 'relations', 'item_scopes', 'artifacts', 'artifact_texts', 'chunks', 'findings_fts', 'entities_fts', 'artifacts_fts', 'chunks_fts',
] as const;

/** The rows of every `OUTPUT_TABLES` table, as JSON per table. */
export function outputSnapshot(store: Store): Record<string, string> {
  return Object.fromEntries(OUTPUT_TABLES.map((t) => [t, JSON.stringify(store.db.prepare(`SELECT rowid AS _rowid, * FROM ${t} ORDER BY rowid`).all())]));
}
