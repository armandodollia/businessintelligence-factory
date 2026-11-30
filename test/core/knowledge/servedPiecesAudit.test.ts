/**
 * Council round 16, privacy/F10 and privacy/F16: every piece of text a read renders (an artifact's labels, a capture's
 * own caption, an entity's name, alias or merged row's name, a step's expected text) is recorded at render time by the
 * code that renders it, and the read logs exactly those pieces. The audit: a world where every such text holds a
 * unique `ZQ…` marker (and an address `zqurl`), read through every read tool and prompt builder; every marker a read's
 * output holds must have a recorded piece that stands for a record holding that text.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { labelHash } from '../../../src/core/evidence/artifacts.js';
import { broadSittingInput } from '../../../src/core/flows/round.js';
import { flowToolHandlers } from '../../../src/core/flows/tools.js';
import type { RunContext } from '../../../src/core/harness/tokens.js';
import { orchestratorBriefing, synthesisBriefing, workerBriefing, type Briefing } from '../../../src/core/knowledge/briefing.js';
import { mergeEntities, renameEntity } from '../../../src/core/knowledge/entities.js';
import { ensureEntity, entityNameKey } from '../../../src/core/knowledge/entityKeys.js';
import { factScope } from '../../../src/core/knowledge/facts.js';
import { ingestArtifact } from '../../../src/core/knowledge/ingest.js';
import { recordPromptReads, type PromptRead } from '../../../src/core/knowledge/promptReads.js';
import type { ServedPiece } from '../../../src/core/knowledge/provenance.js';
import { addRelation } from '../../../src/core/knowledge/relations.js';
import { reviewerRunInput } from '../../../src/core/research/reviewLoop.js';
import { orchestratorBriefing as orchestrator } from '../../../src/core/knowledge/briefing.js';
import type { Store } from '../../../src/core/store/db.js';
import { knowledgeRepos, newId } from '../../../src/core/store/repos.js';
import { createWorkspace } from '../../../src/core/workspace/tree.js';
import { flowSetup } from '../flows/flowFixture.js';
import { addTask, researchSetup } from '../helpers/research.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

/** Every marker the world writes; the audit checks that each one is served by at least one read. */
const MARKERS = [
  'ZQTITLE', 'zqurl', 'ZQFLOW', 'ZQDUPTITLE', 'ZQDUPNOTE', 'ZQDUPDESC', 'ZQDUPFLOW', 'ZQCAPTION',
  'ZQKELVARO', 'ZQOSTRAVA', 'ZQMORVEX', 'ZQTANDREL', 'ZQEXPECT',
];
const markersIn = (text: string, markers: readonly string[] = MARKERS): string[] => markers.filter((m) => text.includes(m));

/** A record holding a piece of text, and the recorded pieces that stand for it. */
type Source = { text: string; standsFor: (p: ServedPiece) => boolean };

/** Every stored text a renderer can show with a piece: labels and captions, entity names, expected texts. */
function sources(store: Store): Source[] {
  const out: Source[] = [];
  const writes = store.db.prepare('SELECT id, artifact_id AS a, field, value_sha256 AS h FROM artifact_label_writes').all() as Array<{ id: string; a: string; field: string; h: string }>;
  const caps = store.db.prepare('SELECT id, artifact_id AS a, source_url, title, flow, note, description FROM artifact_captures').all() as Array<Record<string, string | null> & { id: string; a: string }>;
  const cols = { source_url: 'sourceUrl', title: 'title', flow: 'flow', note: 'note', description: 'description' } as const;
  for (const c of caps) {
    for (const [col, field] of Object.entries(cols)) {
      const v = c[col];
      if (v === null || v === undefined) continue;
      const same = writes.filter((w) => w.a === c.a && w.field === field && w.h === labelHash(v)).map((w) => w.id);
      out.push({ text: v, standsFor: (p) => (p.kind === 'capture' && p.id === c.id) || (p.kind === 'label_write' && same.includes(p.id)) });
    }
  }
  for (const w of writes) {
    const v = (store.artifacts.get(w.a) as Record<string, unknown> | undefined)?.[w.field];
    if ((typeof v === 'string' || typeof v === 'number') && labelHash(v) === w.h) out.push({ text: String(v), standsFor: (p) => p.kind === 'label_write' && p.id === w.id });
  }
  const refs = store.db.prepare('SELECT id, name_key AS k FROM entity_name_refs').all() as Array<{ id: string; k: string }>;
  for (const { id } of store.db.prepare('SELECT id FROM entities').all() as Array<{ id: string }>) {
    const e = knowledgeRepos(store).entities.get(id)!;
    for (const name of [e.name, ...e.aliases]) {
      const key = entityNameKey(name);
      out.push({ text: name, standsFor: (p) => p.kind === 'name' && refs.some((r) => r.id === p.id && r.k === key) });
    }
  }
  const steps = store.db.prepare('SELECT flow_id AS f, seq, expected FROM flow_steps WHERE expected IS NOT NULL').all() as Array<{ f: string; seq: number; expected: string }>;
  for (const s of steps) out.push({ text: s.expected, standsFor: (p) => p.kind === 'expected' && p.flowId === s.f && p.seq === s.seq });
  return out;
}

/** The pieces every read of run `agentRunId` logged. */
function loggedPieces(store: Store, agentRunId: string): ServedPiece[] {
  const rows = store.db
    .prepare('SELECT p.pieces AS p FROM retrieval_events e JOIN retrieval_pieces p ON p.retrieval_event_id = e.id WHERE e.agent_run_id = ?')
    .all(agentRunId) as Array<{ p: string }>;
  return rows.flatMap((r) => JSON.parse(r.p) as ServedPiece[]);
}

/** Each marker in `output` has a logged piece standing for a record that holds it; returns the markers found. */
function audit(store: Store, name: string, output: string, pieces: readonly ServedPiece[], markers: readonly string[] = MARKERS): string[] {
  const all = sources(store);
  const found = markersIn(output, markers);
  for (const m of found) {
    const holders = all.filter((s) => s.text.includes(m));
    expect(holders.length, `${name}: no record holds ${m}`).toBeGreaterThan(0);
    expect(pieces.some((p) => holders.some((h) => h.standsFor(p))), `${name}: ${m} was rendered without its piece`).toBe(true);
  }
  return found;
}

function world() {
  const t = researchSetup(opened, { extraHandlers: () => flowToolHandlers() });
  const { store } = t;
  const root = createWorkspace(store, { name: 'Acme', sector: 'saas' }).id;
  const runOf = (type: 'news_scan' | 'flow_walkthrough' | 'synthesize_recommendations' = 'news_scan', role: RunContext['role'] = 'worker'): RunContext => {
    const task = addTask(store, { workspaceId: root, type, status: 'running' });
    const id = newId('arun');
    store.agentRuns.insert({ id, workspaceId: root, taskId: task.id, role, model: task.model, token: id, status: 'running', startedAt: new Date().toISOString() });
    return { agentRunId: id, workspaceId: root, role, model: task.model, promptVersion: 'pv', taskId: task.id };
  };
  const call = async (ctx: RunContext, tool: Parameters<typeof t.handle>[1], input: Record<string, unknown>) => {
    const r = (await t.handle(ctx, tool, input)) as { ok: boolean; data?: unknown; error?: string };
    expect(r.ok, r.error).toBe(true);
    return r.data;
  };
  return { t, store, root, runOf, call };
}

describe('round 16: every caption and name a read renders has its recorded piece (privacy/F10, privacy/F16 audit)', () => {
  it('every read tool and prompt builder over a world of labels, captures, names, aliases and expected text', async () => {
    const { t, store, root, runOf, call } = world();
    const ent = (name: string) => ensureEntity(store, { rootWorkspaceId: root, workspaceId: root, kind: 'competitor', name }).entity;
    const now = new Date().toISOString();
    const fact = (entityId: string, claim: string, evidence: string[]) =>
      store.findings.insert({
        id: newId('fnd'), workspaceId: root, runId: 'rrun_1', taskId: runOf().taskId!, subject: 'Acme', claim, criteria: {}, evidence,
        status: 'verified', createdAt: now, lastConfirmedAt: now, lifecycle: 'current', entityId,
      });
    // Entities: a display name, an alias from a rename, a merged row's own name.
    const kelvaro = ent('Pricing ZQKELVARO');
    const morvex = ent('Pricing ZQOSTRAVA');
    renameEntity(store, morvex.id, 'Pricing ZQMORVEX');
    const loser = ent('Pricing ZQTANDREL');
    fact(loser.id, 'It sells imports', []);
    mergeEntities(store, kelvaro.id, loser.id, 'alice');
    // A page: the row's labels from its first capture, a duplicate capture with its own labels, a caption written later.
    const saver = runOf();
    const bytes = 'Pricing page text, version one';
    const a = t.artifacts.save({
      workspaceId: root, kind: 'text', mime: 'text/plain', bytes, title: 'Pricing ZQTITLE', sourceUrl: 'https://zqurl.example/pricing', flow: 'ZQFLOW checkout',
      step: 1, entityId: kelvaro.id, agentRunId: saver.agentRunId, taskId: saver.taskId!,
    });
    await ingestArtifact({ store, artifacts: t.artifacts, config: t.config }, a.id);
    const dup = runOf();
    t.artifacts.save({
      workspaceId: root, kind: 'text', mime: 'text/plain', bytes, title: 'ZQDUPTITLE', note: 'ZQDUPNOTE', description: 'Pricing ZQDUPDESC', flow: 'ZQDUPFLOW',
      step: 2, entityId: kelvaro.id, agentRunId: dup.agentRunId, taskId: dup.taskId!,
    });
    // The duplicate filled the empty caption; a describe_artifact call by another run replaces it.
    expect(store.artifacts.get(a.id)!.description).toBe('Pricing ZQDUPDESC');
    store.db.prepare('UPDATE artifacts SET description = NULL WHERE id = ?').run(a.id);
    await call(runOf(), 'describe_artifact', { artifact_id: a.id, description: 'Pricing ZQCAPTION of the page' });
    store.db.prepare('UPDATE artifacts SET captured_at = ? WHERE id = ?').run('2026-01-01T00:00:00.000Z', a.id);
    const f = fact(kelvaro.id, 'It cut its prices', [a.id]);
    fact(morvex.id, 'It hired a sales team', []);
    addRelation(store, factScope(store, root), { from: kelvaro.id, type: 'competes_with', to: morvex.id, sourceKind: 'fact', sourceId: f.id });
    // A later capture of the same address with other text: the page changed (list_changes, the orchestrator briefing).
    const b = t.artifacts.save({ workspaceId: root, kind: 'text', mime: 'text/plain', bytes: 'Pricing page text, version two', sourceUrl: 'https://zqurl.example/pricing' });
    await ingestArtifact({ store, artifacts: t.artifacts, config: t.config }, b.id);
    // A flow of Kelvaro with an expected text.
    const walker = runOf('flow_walkthrough');
    const saved = (await call(walker, 'save_flow', {
      subject: { id: kelvaro.id }, flow_type_key: 'sign_up', variant: 'Email', primary: true, name: 'Sign up', goal: 'Create an account', reached_goal: true,
      steps: [{ action: 'Open the sign-up page', observation: 'seen', expected: 'ZQEXPECT a short form', expectation: 'met' }, { action: 'Fill the form', observation: 'seen' }],
    })) as { flow: { id: string } };

    const served = new Set<string>();
    const tool = async (name: string, toolName: Parameters<typeof t.handle>[1], input: Record<string, unknown>) => {
      const reader = runOf('synthesize_recommendations');
      const out = JSON.stringify(await call(reader, toolName, input));
      for (const m of audit(store, name, out, loggedPieces(store, reader.agentRunId!))) served.add(m);
    };
    const prompt = (name: string, text: string, reads: PromptRead[]) => {
      const reader = runOf('synthesize_recommendations');
      recordPromptReads({ store }, reader, reads);
      for (const m of audit(store, name, text, loggedPieces(store, reader.agentRunId!))) served.add(m);
    };
    const briefing = (name: string, br: Briefing | undefined) => prompt(name, br?.section ?? '', br?.read ? [br.read] : []);

    await tool('expand of the artifact', 'expand', { id: a.id });
    await tool('read_artifact outline', 'read_artifact', { artifact_id: a.id, mode: 'outline' });
    await tool('expand of the fact', 'expand', { id: f.id });
    await tool('expand of the entity', 'expand', { id: kelvaro.id });
    await tool('get_card of the survivor', 'get_card', { entity_id: kelvaro.id });
    await tool('get_card of the renamed entity', 'get_card', { entity_id: morvex.id });
    await tool('read_workspace', 'read_workspace', { workspace_id: root });
    await tool('search', 'search', { query: 'Pricing' });
    await tool('search through an alias', 'search', { query: 'Tandrel', kinds: ['entity'] });
    await tool('list_changes', 'list_changes', {});
    await tool('expand of the flow', 'expand', { id: saved.flow.id });
    const env = { store, config: t.config };
    briefing('synthesis briefing', synthesisBriefing(env, { workspaceId: root, role: 'synthesizer' }));
    briefing('orchestrator briefing', orchestratorBriefing(env, { workspaceId: root, phase: 'deep_dives', changesSince: '2026-01-02T00:00:00.000Z' }));
    briefing('worker briefing', workerBriefing(env, { workspaceId: root, role: 'worker', subject: 'Pricing ZQKELVARO' }));
    const review = reviewerRunInput(t.deps, store.tasks.get(walker.taskId!)!, 1);
    prompt('reviewer prompt', review.prompt, review.promptReads);

    // Coverage: every kind of piece was served by some read (the audit above would pass vacuously otherwise).
    expect([...served].sort()).toEqual([...MARKERS].sort());
  });

  it('a flow sitting\'s prompt logs the expected text it shows', () => {
    const t = flowSetup(opened);
    const persona = t.persona('smb');
    for (const [i, n] of ['Acme', 'Globex'].entries()) {
      const f = t.flow(n);
      t.store.db.prepare("UPDATE flow_steps SET expected = ?, expectation = 'not_met', mismatch = 'other' WHERE flow_id = ? AND seq = 1").run(`ZQEXPECT ${i}`, f.id);
    }
    const sittings = broadSittingInput(t.deps, persona, t.typeId);
    expect(sittings.length).toBeGreaterThan(0);
    for (const s of sittings) {
      const reader = { agentRunId: newId('arun'), workspaceId: 'ws_a', role: 'persona' as const, model: s.model, promptVersion: s.promptVersion };
      recordPromptReads({ store: t.store }, reader, s.promptReads);
      expect(audit(t.store, 'flow sitting', s.prompt, loggedPieces(t.store, reader.agentRunId))).toEqual(['ZQEXPECT']);
    }
  });

  /**
   * Council round 17, test-value/F71: the renderers the round 16 audit read only pooled with another item that served
   * the same marker. Each marker below appears in one item of its read only, so a missing piece on that item fails.
   */
  it('round 17: the search alias by a renamed name, a hit\'s own entity label, causal-edge, re-check and review-mention lines, expand meta, card relation lines', async () => {
    const R17 = ['ZQOSTRAVA', 'ZQMORVEX', 'ZQLABELONLY', 'ZQCAUSER', 'ZQSYMPTOM', 'ZQRECHECK', 'ZQMENTIONED', 'ZQMETAFLOW', 'zqmeta'];
    const { t, store, root, runOf, call } = world();
    const child = createWorkspace(store, { name: 'Division', sector: 'saas', parentWorkspaceId: root }).id;
    const ent = (name: string, kind: 'competitor' | 'cause' | 'symptom' = 'competitor') => ensureEntity(store, { rootWorkspaceId: root, workspaceId: root, kind, name }).entity;
    const fact = (ws: string, entityId: string, claim: string, confirmed = new Date().toISOString()) =>
      store.findings.insert({
        id: newId('fnd'), workspaceId: ws, runId: 'rrun_1', taskId: runOf().taskId!, subject: 'Acme', claim, criteria: {}, evidence: [],
        status: 'verified', createdAt: confirmed, firstSeenAt: confirmed, lastConfirmedAt: confirmed, lifecycle: 'current', entityId,
      });
    // A name moved to an alias by a rename; a fact hit whose entity label is shown on that hit only.
    const morvex = ent('Vendor ZQOSTRAVA');
    renameEntity(store, morvex.id, 'Vendor ZQMORVEX');
    fact(root, morvex.id, 'It hired a sales team');
    fact(root, ent('Vendor ZQLABELONLY').id, 'Quillwort widgets cost less');
    // A cross-node causal edge (asserted by a fact of the child node), a stale fact due for re-check.
    const causer = ent('Cause ZQCAUSER', 'cause');
    const symptom = ent('Symptom ZQSYMPTOM', 'symptom');
    const childFact = fact(child, causer.id, 'Slow onboarding drives churn');
    addRelation(store, factScope(store, child), { from: causer.id, type: 'causes', to: symptom.id, sourceKind: 'fact', sourceId: childFact.id });
    // The stale fact's group comes after ten newer groups, so the entity index (ten groups) leaves its name out.
    fact(root, ent('Vendor ZQRECHECK').id, 'Its plan costs 9', '2020-01-01T00:00:00.000Z');
    for (let i = 0; i < 10; i++) fact(root, ent(`Filler vendor ${i}`).id, `Filler claim ${i}`);
    // A page with an address and a flow but no title: its meta item alone shows them.
    const page = t.artifacts.save({ workspaceId: root, kind: 'text', mime: 'text/plain', bytes: 'A review page: the sign-up was quick', sourceUrl: 'https://zqmeta.example/reviews', flow: 'ZQMETAFLOW', step: 1 });
    await ingestArtifact({ store, artifacts: t.artifacts, config: t.config }, page.id);
    // A walkthrough task that saved a flow and a review mention of another subject.
    const walker = runOf('flow_walkthrough');
    await call(walker, 'save_flow', {
      subject: { id: morvex.id }, flow_type_key: 'sign_up', variant: 'Email', primary: true, name: 'Sign up', goal: 'Create an account', reached_goal: true,
      steps: [{ action: 'Open the sign-up page', observation: 'seen' }],
    });
    await call(walker, 'save_review_mentions', {
      subject: { kind: 'competitor', name: 'Rival ZQMENTIONED' },
      mentions: [{ source_type: 'review_site', artifact_id: page.id, quote: 'the sign-up was quick', polarity: 'positive' }],
    });

    const served = new Set<string>();
    const tool = async (name: string, toolName: Parameters<typeof t.handle>[1], input: Record<string, unknown>) => {
      const reader = runOf('synthesize_recommendations');
      const out = JSON.stringify(await call(reader, toolName, input));
      for (const m of audit(store, name, out, loggedPieces(store, reader.agentRunId!), R17)) served.add(m);
    };
    const prompt = (name: string, text: string, reads: PromptRead[]) => {
      const reader = runOf('synthesize_recommendations');
      recordPromptReads({ store }, reader, reads);
      for (const m of audit(store, name, text, loggedPieces(store, reader.agentRunId!), R17)) served.add(m);
    };
    await tool('search by the renamed name', 'search', { query: 'Ostrava', kinds: ['entity'] });
    await tool('search: a fact hit\'s entity label', 'search', { query: 'Quillwort', kinds: ['fact'] });
    await tool('read_artifact of the untitled page (meta; no capture items)', 'read_artifact', { artifact_id: page.id, mode: 'outline' });
    await tool('get_card of the symptom (relation line)', 'get_card', { entity_id: symptom.id });
    const br = orchestrator({ store, config: t.config }, { workspaceId: root, phase: 'deep_dives' });
    prompt('orchestrator briefing (causal edges, re-check)', br.section, br.read ? [br.read] : []);
    const review = reviewerRunInput(t.deps, store.tasks.get(walker.taskId!)!, 1);
    prompt('reviewer prompt (review mention)', review.prompt, review.promptReads);

    expect([...served].sort()).toEqual([...R17].sort());
  });
});
