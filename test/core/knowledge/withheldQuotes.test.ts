/**
 * Stored text of a page copy withheld from a reader (another task's private stakeholder research) is served on no path:
 * not its text, a quote of it, its captions or its source address (`pageTextServed`). Council rounds on
 * fix/withheld-quotes: record search, mention source addresses, page-change lists, the write path's quote check and
 * capture metadata; and the capturing task's own runs still read all of it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { resolveEntity } from '../../../src/core/knowledge/entities.js';
import { scopeFor } from '../../../src/core/knowledge/scope.js';
import { flowRepos } from '../../../src/core/flows/repos.js';
import { reviewerRunInput } from '../../../src/core/research/reviewLoop.js';
import type { Store } from '../../../src/core/store/db.js';
import { knowledgeRepos, newId } from '../../../src/core/store/repos.js';
import { ks4 } from './ks4fixture.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

const QUOTE = 'The CFO rejected the merger on April 9.';
const URL = 'https://cfo.example/interview';

/** Own-stakeholder research that captured a page; `hide()` gives the node a hidden stakeholder, which withholds it. */
async function research(status: 'verified' | 'running' = 'verified') {
  const t = ks4(opened);
  const task = (extra: Record<string, unknown> = {}) =>
    t.store.tasks.insert({
      id: newId('tsk'), workspaceId: 'ws_a', runId: 'rrun_1', phase: 'deep_dives', type: 'news_scan', brief: 'b', subject: 'Acme',
      model: { provider: 'claude', model: 'sonnet' }, needsBrowser: false, acceptanceCriteria: ['c'], status: 'running', round: 1,
      createdAt: new Date().toISOString(), ...extra,
    });
  const own = task({ type: 'own_stakeholders', status });
  const page = await t.page('ws_a', `Interview notes. ${QUOTE} More notes.`, { taskId: own.id, sourceUrl: URL });
  const subject = resolveEntity(t.store, scopeFor(t.store, 'ws_a'), { kind: 'company', name: 'Acme' });
  const mention = (taskId: string) =>
    flowRepos(t.store).reviewMentions.insert({
      id: newId('rvm'), workspaceId: 'ws_a', rootWorkspaceId: 'ws_a', subjectEntityId: subject.id, sourceType: 'forum', sourceUrl: URL,
      artifactId: page.id, quote: QUOTE, quoteHash: newId('h'), polarity: 'negative', attributionConfidence: 0.9, taskId, createdAt: new Date().toISOString(),
    });
  const hide = () =>
    t.store.personas.insert({
      id: newId('per'), workspaceId: 'ws_a', slug: 'stk-cfo', segment: 'CFO', profile: {}, agentMdPath: '/tmp/x.md', version: 1,
      kind: 'stakeholder', stakeholderType: 'leader', subjectKind: 'own', status: 'verified', disclosure: 'hidden',
    } as never);
  return { t, task, own, page, subject, mention, hide };
}

describe('a withheld page copy is served on no path', () => {
  it('record search neither matches, shows nor counts a mention quoting it (Q1)', async () => {
    const { t, task, mention, hide } = await research();
    const m = mention(task().id);
    const w = t.ctx('ws_a');
    const hits = async (scope: 'node' | 'tree') =>
      (await t.call<{ hits: Array<{ id: string }>; notes?: string[] }>(w, 'search', { query: 'merger', kinds: ['record'], scope })).hits.map((h) => h.id);
    expect(await hits('node')).toEqual([m.id]);
    hide();
    for (const scope of ['node', 'tree'] as const) expect(await hits(scope)).toEqual([]);
    expect(JSON.stringify(t.rows(w.agentRunId).at(-1))).not.toContain(m.artifactId);
  });

  it('a mention\'s source address and stored copy are not served (Q3)', async () => {
    const { t, task, page, mention, hide } = await research();
    const tk = task({ result: { summary: 'Reviewed CFO feedback' } });
    const m = mention(tk.id);
    hide();
    const r = t.ctx('ws_a', 'reviewer', { taskId: tk.id });
    const expanded = JSON.stringify(await t.call(r, 'expand', { id: m.id }));
    for (const text of [QUOTE, URL, page.id]) expect(expanded).not.toContain(text);
    const input = reviewerRunInput({ store: t.store, config: t.config }, t.store.tasks.get(tk.id)!, 1);
    const line = input.prompt.split('\n').find((l) => l.includes(m.id))!;
    for (const text of [QUOTE, URL, page.id]) expect(line).not.toContain(text);
    // Q8: the prompt read does not list the copy either.
    expect(JSON.stringify(input.promptReads)).not.toContain(page.id);
  });

  it('a page-change line never names a withheld cited copy, its address or the facts citing it (Q4)', async () => {
    const { t, page, hide } = await research();
    t.store.db.prepare("UPDATE artifacts SET captured_at = '2026-11-20T00:00:00.000Z' WHERE id = ?").run(page.id);
    const fact = t.fact('ws_a', 'The CFO gave an interview', { evidence: [page.id] });
    // A later capture of the same address with other text, by research that is not withheld.
    await t.page('ws_a', 'Interview notes, updated. Nothing about a merger.', { sourceUrl: URL });
    const w = t.ctx('ws_a');
    const changes = async () => JSON.stringify(await t.call(w, 'list_changes', {}));
    expect(await changes()).toContain(page.id);
    hide();
    const after = await changes();
    for (const text of [page.id, URL, fact.id]) expect(after).not.toContain(text);
  });

  it('save_finding cannot probe its text: a correct quote answers "not found" like an unknown id (Q6)', async () => {
    const { t, task, page, hide } = await research();
    hide();
    const tk = task();
    const w = t.ctx('ws_a', 'worker', { taskId: tk.id });
    for (const quote of [QUOTE, 'Words that are not on the page.']) {
      const r = await t.handle(w, 'save_finding', {
        claim: 'The CFO gave an interview', subject: 'Acme', evidence: [page.id], evidence_refs: [{ artifact_id: page.id, quote }], relation: 'new',
      });
      expect(r).toEqual({ ok: false, error: `evidence_refs: artifact '${page.id}' not found` });
    }
  });

  it('a withheld capture of a shared artifact adds no entity link and no flow to cards or search (Q7)', async () => {
    const t = ks4(opened);
    const own = t.store.tasks.insert({
      id: newId('tsk'), workspaceId: 'ws_a', runId: 'rrun_1', phase: 'stakeholders', type: 'own_stakeholders', brief: 'b',
      model: { provider: 'claude', model: 'sonnet' }, needsBrowser: false, acceptanceCriteria: [], status: 'running', round: 1, createdAt: new Date().toISOString(),
    });
    const secret = resolveEntity(t.store, scopeFor(t.store, 'ws_a'), { kind: 'topic', name: 'Dana Private' });
    const bytes = 'Login page of the Acme portal.';
    // The same bytes captured by public research (no entity) and by the withheld research (entity, flow).
    await t.page('ws_a', bytes);
    await t.page('ws_a', bytes, { taskId: own.id, entityId: secret.id, flow: 'portal login', step: 1 });
    const w = t.ctx('ws_a');
    const card = JSON.stringify(await t.call(w, 'get_card', { entity_id: secret.id, scope: 'tree' }));
    expect(card).not.toContain('portal login');
    const found = await t.call<{ hits: unknown[] }>(w, 'search', { query: '', entity_id: secret.id, kinds: ['artifact'], scope: 'tree' });
    expect(found.hits).toEqual([]);
  });

  it('the capturing research\'s own reviewer still reads its quotes, mention and source (Q8)', async () => {
    const { t, own, page, mention, hide } = await research('running');
    // Its outputs quote its own copy (a verified quote and a review mention).
    const fact = t.fact('ws_a', 'The CFO gave an interview', { taskId: own.id, evidence: [page.id], status: 'pending', taskRound: 1 });
    knowledgeRepos(t.store).findingEvidence.insert({ findingId: fact.id, seq: 0, artifactId: page.id, quote: QUOTE });
    const m = mention(own.id);
    hide();
    t.store.tasks.update(own.id, { status: 'reviewing', submittedRound: 1, result: { summary: 'One stakeholder' } });
    const input = reviewerRunInput({ store: t.store, config: t.config }, t.store.tasks.get(own.id)!, 1);
    expect(input.prompt).toContain(QUOTE);
    expect(input.prompt.split('\n').find((l) => l.includes(m.id))).toContain(URL);
    const r = t.ctx('ws_a', 'reviewer', { taskId: own.id });
    const expanded = JSON.stringify(await t.call(r, 'expand', { id: m.id }));
    expect(expanded).toContain('CFO rejected the merger');
    expect(expanded).toContain(URL);
  });
});

describe('council round 2 on fix/withheld-quotes', () => {
  it('a transcription of a withheld canonical copy is not served or verifiable through a visible text duplicate (R1)', async () => {
    const t = ks4(opened);
    const own = t.store.tasks.insert({
      id: newId('tsk'), workspaceId: 'ws_a', runId: 'rrun_1', phase: 'stakeholders', type: 'own_stakeholders', brief: 'b',
      model: { provider: 'claude', model: 'sonnet' }, needsBrowser: false, acceptanceCriteria: [], status: 'running', round: 1, createdAt: new Date().toISOString(),
    });
    const canonical = await t.page('ws_a', 'Shared text layer of the board deck.', { taskId: own.id });
    const duplicate = await t.page('ws_a', 'Shared text layer of the board deck.\n');
    expect(knowledgeRepos(t.store).artifactTexts.get(duplicate.id)!.duplicateOf).toBe(canonical.id);
    // Two-pass OCR transcribed a scanned page of the canonical (withheld) copy.
    const secret = 'Scanned page: CFO bonus pool is 2.4M.';
    const ocr = knowledgeRepos(t.store).chunks.insert({
      id: newId('chk'), artifactId: canonical.id, workspaceId: 'ws_a', seq: 1, headingPath: '', locator: 'page 2 (ocr)', text: secret,
      charStart: 100, charEnd: 100 + secret.length, tokenEstimate: 10,
    });
    const layer = knowledgeRepos(t.store).chunks.list({ artifactId: canonical.id }).find((c) => c.id !== ocr.id)!;
    const subject = resolveEntity(t.store, scopeFor(t.store, 'ws_a'), { kind: 'company', name: 'Acme' });
    const mention = flowRepos(t.store).reviewMentions.insert({
      id: newId('rvm'), workspaceId: 'ws_a', rootWorkspaceId: 'ws_a', subjectEntityId: subject.id, sourceType: 'forum', artifactId: duplicate.id,
      chunkId: ocr.id, quote: secret, quoteHash: newId('h'), polarity: 'negative', attributionConfidence: 0.9, createdAt: new Date().toISOString(),
    });
    const tk = t.store.tasks.insert({
      id: newId('tsk'), workspaceId: 'ws_a', runId: 'rrun_1', phase: 'deep_dives', type: 'news_scan', brief: 'b', model: { provider: 'claude', model: 'sonnet' },
      needsBrowser: false, acceptanceCriteria: [], status: 'running', round: 1, createdAt: new Date().toISOString(),
    });
    const w = t.ctx('ws_a', 'worker', { taskId: tk.id });
    const served = [
      await t.call(w, 'read_artifact', { artifact_id: duplicate.id, mode: 'text' }),
      await t.call(w, 'read_artifact', { artifact_id: duplicate.id, mode: 'outline' }),
      await t.call(w, 'expand', { id: layer.id, around: 2 }),
      await t.call(w, 'search', { query: 'bonus pool', kinds: ['passage'], scope: 'tree' }),
      await t.call(w, 'expand', { id: mention.id }),
    ].map((x) => JSON.stringify(x));
    // (The search answer echoes its query, so the transcription is told apart by its figure.)
    for (const text of served) {
      expect(text).not.toContain('2.4M');
      expect(text).not.toContain(ocr.id);
    }
    expect((await t.handle(w, 'expand', { id: ocr.id })).ok).toBe(false);
    const saved = await t.handle(w, 'save_finding', {
      claim: 'The CFO has a bonus pool', subject: 'Acme', evidence: [duplicate.id], evidence_refs: [{ artifact_id: duplicate.id, quote: secret }], relation: 'new',
    });
    expect(saved.ok).toBe(false);
    // The text layer the copies share is still served through the duplicate.
    expect(served[0]).toContain('Shared text layer');
  });

  it('a mention address only a withheld capture recorded stays withheld after a public capture shares the copy (R3)', async () => {
    const { t, task, page, mention, hide } = await research();
    const tk = task({ result: { summary: 'Reviewed CFO feedback' } });
    const m = mention(tk.id);
    hide();
    // The same bytes captured again by public research at another address: the copy is served from then on.
    await t.page('ws_a', `Interview notes. ${QUOTE} More notes.`, { sourceUrl: 'https://public.example/notes' });
    const r = t.ctx('ws_a', 'reviewer', { taskId: tk.id });
    const expanded = JSON.stringify(await t.call(r, 'expand', { id: m.id }));
    expect(expanded).toContain('CFO rejected the merger');
    expect(expanded).not.toContain(URL);
    const line = reviewerRunInput({ store: t.store, config: t.config }, t.store.tasks.get(tk.id)!, 1).prompt.split('\n').find((l) => l.includes(m.id))!;
    expect(line).toContain(page.id);
    expect(line).not.toContain(URL);
  });
});
