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
import { saveReviewMentions, servedReviewMention } from '../../../src/core/flows/reviews.js';
import { quoteServed } from '../../../src/core/stakeholders/withheld.js';
import { reviewerRunInput } from '../../../src/core/research/reviewLoop.js';
import { quoteDocument, redactedQuoteSpan } from '../../../src/core/knowledge/quoteSpans.js';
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

describe('follow-up on fix/withheld-quotes', () => {
  /** A canonical copy of own-stakeholder research (served until `hide()`), a visible text duplicate, and a transcription. */
  async function sharedWithTranscription() {
    const t = ks4(opened);
    const own = t.store.tasks.insert({
      id: newId('tsk'), workspaceId: 'ws_a', runId: 'rrun_1', phase: 'stakeholders', type: 'own_stakeholders', brief: 'b',
      model: { provider: 'claude', model: 'sonnet' }, needsBrowser: false, acceptanceCriteria: [], status: 'verified', round: 1, createdAt: new Date().toISOString(),
    });
    const canonical = await t.page('ws_a', 'Shared text layer of the board deck.', { taskId: own.id });
    const duplicate = await t.page('ws_a', 'Shared text layer of the board deck.\n');
    const layer = knowledgeRepos(t.store).chunks.list({ artifactId: canonical.id })[0]!;
    const ocrText = 'Scanned page: CFO bonus pool is 2.4M.';
    const ocr = knowledgeRepos(t.store).chunks.insert({
      id: newId('chk'), artifactId: canonical.id, workspaceId: 'ws_a', seq: layer.seq + 1, headingPath: '', locator: 'page 2 (ocr)', text: ocrText,
      charStart: layer.charEnd + 2, charEnd: layer.charEnd + 2 + ocrText.length, tokenEstimate: 10,
    });
    const hide = () =>
      t.store.personas.insert({
        id: newId('per'), workspaceId: 'ws_a', slug: 'stk-cfo', segment: 'CFO', profile: {}, agentMdPath: '/tmp/x.md', version: 1,
        kind: 'stakeholder', stakeholderType: 'leader', subjectKind: 'own', status: 'verified', disclosure: 'hidden',
      } as never);
    const tk = t.store.tasks.insert({
      id: newId('tsk'), workspaceId: 'ws_a', runId: 'rrun_1', phase: 'deep_dives', type: 'news_scan', brief: 'b', model: { provider: 'claude', model: 'sonnet' },
      needsBrowser: false, acceptanceCriteria: [], status: 'running', round: 1, createdAt: new Date().toISOString(),
    });
    return { t, canonical, duplicate, layer, ocr, hide, tk };
  }

  it('a quote that runs from the shared text layer into a transcription follows the transcription once it is withheld (1)', async () => {
    const { t, duplicate, layer, hide, tk } = await sharedWithTranscription();
    const quote = 'board deck. Scanned page: CFO bonus pool is 2.4M.';
    const w = t.ctx('ws_a', 'worker', { taskId: tk.id });
    // Saved through the duplicate while the canonical was served: stored with its starting passage only.
    const saved = await t.call<{ findingId: string }>(w, 'save_finding', {
      claim: 'The CFO has a bonus pool', subject: 'Acme', evidence: [duplicate.id], evidence_refs: [{ artifact_id: duplicate.id, quote }], relation: 'new',
    });
    expect(knowledgeRepos(t.store).findingEvidence.list({ findingId: saved.findingId })[0]!.chunkId).toBe(layer.id);
    const subject = resolveEntity(t.store, scopeFor(t.store, 'ws_a'), { kind: 'company', name: 'Acme' });
    const m = flowRepos(t.store).reviewMentions.insert({
      id: newId('rvm'), workspaceId: 'ws_a', rootWorkspaceId: 'ws_a', subjectEntityId: subject.id, sourceType: 'forum', artifactId: duplicate.id,
      chunkId: layer.id, quote, quoteHash: newId('h'), polarity: 'negative', attributionConfidence: 0.9, taskId: tk.id, createdAt: new Date().toISOString(),
    });
    hide();
    t.store.tasks.update(tk.id, { status: 'reviewing', submittedRound: 1, result: { summary: 'CFO pay' } });
    const r = t.ctx('ws_a', 'reviewer', { taskId: tk.id });
    const shown = [
      JSON.stringify(await t.call(r, 'expand', { id: m.id })),
      JSON.stringify(await t.call(t.ctx('ws_a'), 'search', { query: 'board deck', kinds: ['record'], scope: 'tree' })),
      reviewerRunInput({ store: t.store, config: t.config }, t.store.tasks.get(tk.id)!, 1).prompt,
    ];
    for (const text of shown) expect(text).not.toContain('2.4M');
  });

  it('a private address with an invite fragment is never served when a public capture has it without the fragment (2)', async () => {
    const { t, task, mention, hide } = await research();
    const privateUrl = `${URL}#invite=abc123`;
    const tk = task({ result: { summary: 'Reviewed CFO feedback' } });
    const m = flowRepos(t.store).reviewMentions.update(mention(tk.id).id, { sourceUrl: privateUrl });
    const page = t.store.artifacts.get(m.artifactId)!;
    knowledgeRepos(t.store).artifactCaptures.list({ artifactId: page.id }).forEach((c) => knowledgeRepos(t.store).artifactCaptures.update(c.id, { sourceUrl: privateUrl }));
    hide();
    // Public research captures the same bytes at the address without the fragment.
    await t.page('ws_a', `Interview notes. ${QUOTE} More notes.`, { sourceUrl: URL });
    const r = t.ctx('ws_a', 'reviewer', { taskId: tk.id });
    const expanded = JSON.stringify(await t.call(r, 'expand', { id: m.id }));
    expect(expanded).not.toContain('invite');
    expect(expanded).toContain(URL);
    const line = reviewerRunInput({ store: t.store, config: t.config }, t.store.tasks.get(tk.id)!, 1).prompt.split('\n').find((l) => l.includes(m.id))!;
    expect(line).not.toContain('invite');
  });

  it('a chunk_id of a withheld transcription answers "not found" to save_finding (3)', async () => {
    const { t, duplicate, ocr, hide, tk } = await sharedWithTranscription();
    hide();
    const w = t.ctx('ws_a', 'worker', { taskId: tk.id });
    const r = await t.handle(w, 'save_finding', {
      claim: 'The deck has a shared layer', subject: 'Acme', evidence: [duplicate.id],
      evidence_refs: [{ artifact_id: duplicate.id, chunk_id: ocr.id, quote: 'Shared text layer' }], relation: 'new',
    });
    expect(r).toEqual({ ok: false, error: `evidence_refs: chunk '${ocr.id}' not found` });
  });
});

describe('the quote span resolver (follow-up round 1)', () => {
  /**
   * A canonical copy of own-stakeholder research (served until `hide()`) whose passages are `layer` (text layer) then
   * `ocr` (transcribed pages), a visible text duplicate, and a task that quotes it.
   */
  async function deck(layer: string[], ocr: string[]) {
    const t = ks4(opened);
    const own = t.store.tasks.insert({
      id: newId('tsk'), workspaceId: 'ws_a', runId: 'rrun_1', phase: 'stakeholders', type: 'own_stakeholders', brief: 'b',
      model: { provider: 'claude', model: 'sonnet' }, needsBrowser: false, acceptanceCriteria: [], status: 'verified', round: 1, createdAt: new Date().toISOString(),
    });
    const canonical = await t.page('ws_a', layer[0]!, { taskId: own.id });
    const duplicate = await t.page('ws_a', `${layer[0]!}\n`);
    const k = knowledgeRepos(t.store);
    let seq = k.chunks.list({ artifactId: canonical.id })[0]!.seq;
    let at = 1000;
    const add = (text: string, locator?: string) =>
      k.chunks.insert({
        id: newId('chk'), artifactId: canonical.id, workspaceId: 'ws_a', seq: ++seq, headingPath: '', ...(locator ? { locator } : {}), text,
        charStart: at, charEnd: (at += text.length + 2) - 2, tokenEstimate: 5,
      });
    for (const text of layer.slice(1)) add(text);
    ocr.forEach((text, i) => add(text, `page ${i + 1} (ocr)`));
    const tk = t.store.tasks.insert({
      id: newId('tsk'), workspaceId: 'ws_a', runId: 'rrun_1', phase: 'deep_dives', type: 'news_scan', brief: 'b', model: { provider: 'claude', model: 'sonnet' },
      needsBrowser: false, acceptanceCriteria: [], status: 'running', round: 1, createdAt: new Date().toISOString(),
    });
    const subject = resolveEntity(t.store, scopeFor(t.store, 'ws_a'), { kind: 'company', name: 'Acme' });
    const mention = (quote: string) =>
      flowRepos(t.store).reviewMentions.insert({
        id: newId('rvm'), workspaceId: 'ws_a', rootWorkspaceId: 'ws_a', subjectEntityId: subject.id, sourceType: 'forum', artifactId: duplicate.id,
        quote, quoteHash: newId('h'), polarity: 'negative', attributionConfidence: 0.9, taskId: tk.id, createdAt: new Date().toISOString(),
      });
    const hide = () =>
      t.store.personas.insert({
        id: newId('per'), workspaceId: 'ws_a', slug: 'stk-cfo', segment: 'CFO', profile: {}, agentMdPath: '/tmp/x.md', version: 1,
        kind: 'stakeholder', stakeholderType: 'leader', subjectKind: 'own', status: 'verified', disclosure: 'hidden',
      } as never);
    /** Every place a reviewer, a worker or the user is shown the mention `m` (and the task's verified quotes). */
    const shown = async (m: { id: string }, searchFor = 'Slide') => {
      t.store.tasks.update(tk.id, { status: 'reviewing', submittedRound: 1, result: { summary: 'Deck notes' } });
      const r = t.ctx('ws_a', 'reviewer', { taskId: tk.id });
      const facts = knowledgeRepos(t.store).findingEvidence.list().filter((e) => e.quote);
      return [
        JSON.stringify(await t.call(r, 'expand', { id: m.id })),
        ...(await Promise.all(facts.map(async (e) => JSON.stringify(await t.call(t.ctx('ws_a'), 'expand', { id: e.findingId }))))),
        JSON.stringify(await t.call(t.ctx('ws_a'), 'search', { query: searchFor, kinds: ['record'], scope: 'tree' })),
        reviewerRunInput({ store: t.store, config: t.config }, t.store.tasks.get(tk.id)!, 1).prompt,
        JSON.stringify(servedReviewMention(t.store, flowRepos(t.store).reviewMentions.get(m.id)!)),
      ];
    };
    return { t, duplicate, canonical, tk, mention, hide, shown };
  }

  it('a quote across five passages, stored with no chunk (finding and mention), is withheld once its transcription is (S1)', async () => {
    const d = await deck(['Slide deck intro.'], ['Slide one.', 'Slide two.', 'Slide three.', 'Slide four: CFO bonus 2.4M.']);
    const quote = 'Slide deck intro. Slide one. Slide two. Slide three. Slide four: CFO bonus 2.4M.';
    const w = d.t.ctx('ws_a', 'worker', { taskId: d.tk.id });
    const saved = await d.t.call<{ findingId: string }>(w, 'save_finding', {
      claim: 'The deck names a CFO bonus', subject: 'Acme', evidence: [d.duplicate.id], evidence_refs: [{ artifact_id: d.duplicate.id, quote }], relation: 'new',
    });
    // The verifier resolves where the quote starts over the whole text now (it stored none past four passages).
    expect.soft(knowledgeRepos(d.t.store).findingEvidence.list({ findingId: saved.findingId })[0]!.chunkId).toBeDefined();
    // Quotes stored with no chunk at all (older rows, save_review_mentions) are judged the same.
    knowledgeRepos(d.t.store).findingEvidence.list({ findingId: saved.findingId }).forEach((e) =>
      d.t.store.db.prepare('UPDATE finding_evidence SET chunk_id = NULL WHERE finding_id = ? AND seq = ?').run(e.findingId, e.seq),
    );
    const m = d.mention(quote);
    d.hide();
    for (const text of await d.shown(m)) expect(text).not.toContain('2.4M');
  });

  it('a quote across a passage with blank lines into a withheld transcription is withheld; one in the text layer is not (S2)', async () => {
    const d = await deck(['Intro', 'Line a\n\nline b\n\nline'], ['CFO salary 2.4M']);
    const into = d.mention('line b line CFO salary 2.4M');
    const layerOnly = d.mention('Intro Line a line b');
    d.hide();
    // The record search asks for words of that mention, so it is the mention that search leaves out.
    for (const text of await d.shown(into, 'salary')) expect(text).not.toContain('2.4M');
    expect(servedReviewMention(d.t.store, flowRepos(d.t.store).reviewMentions.get(layerOnly.id)!)).toMatchObject({ quote: 'Intro Line a line b' });
  });

  it('a redacted quote is matched with the mark as a wildcard: withheld when it reaches the transcription, served when not (S2)', async () => {
    const d = await deck(['Approved by Dana Secret on Monday.'], ['Scanned page: CFO bonus 2.4M.']);
    const into = d.mention('Approved by [redacted] on Monday. Scanned page: CFO bonus 2.4M.');
    const layerOnly = d.mention('Approved by [redacted] on Monday.');
    d.hide();
    expect(servedReviewMention(d.t.store, flowRepos(d.t.store).reviewMentions.get(into.id)!)).toMatchObject({ quoteWithheld: true });
    expect(servedReviewMention(d.t.store, flowRepos(d.t.store).reviewMentions.get(layerOnly.id)!)).toMatchObject({ quote: 'Approved by [redacted] on Monday.' });
  });

  it('24 stored quotes on a ~2M-character document whose last words are only in a withheld transcription stay fast (timing)', async () => {
    const publicLayer = Array.from({ length: 1800 }, (_, i) => `Contract page ${i}\n` + 'a b c d e f '.repeat(90));
    publicLayer.push('a [redacted]');
    const privateText = 'Final transcription ' + Array.from({ length: 25 }, (_, i) => ` entry ${i}.`).join('');
    const d = await deck(publicLayer, [privateText]);
    const api = { store: d.t.store, artifacts: d.t.artifacts, config: d.t.config, recordDecision: () => { throw new Error('unused'); } };
    for (let i = 0; i < 24; i++) {
      const quote = 'a [redacted] ' + privateText.split('.').slice(0, i + 1).join('.') + '.';
      const saved = await saveReviewMentions(api, { workspaceId: 'ws_a', taskId: d.tk.id }, { kind: 'company', name: 'Acme' }, [
        { sourceType: 'forum', artifactId: d.duplicate.id, quote, polarity: 'negative' },
      ]);
      expect(saved.saved).toBe(1);
    }
    d.hide();
    d.t.store.tasks.update(d.tk.id, { status: 'reviewing', submittedRound: 1, result: { summary: 'Contract notes' } });
    for (const read of [
      () => d.t.call(d.t.ctx('ws_a'), 'search', { query: 'transcription', kinds: ['record'], scope: 'tree', limit: 50 }),
      async () => reviewerRunInput({ store: d.t.store, config: d.t.config }, d.t.store.tasks.get(d.tk.id)!, 1).prompt,
    ]) {
      const t0 = performance.now();
      const response = JSON.stringify(await read());
      expect(performance.now() - t0).toBeLessThan(500);
      expect(response).not.toContain('Final transcription');
    }
  }, 60_000);

  it('a first piece found everywhere, or nowhere, ends the search in linear time (timing)', () => {
    const texts = [...Array.from({ length: 2000 }, () => 'a b c d e f '.repeat(165)), 'Final transcription entry 1.'];
    const served = texts.map((_, i) => i < 2000);
    const doc = quoteDocument(texts);
    for (const quote of ['a [redacted] Final transcription entry 1.', 'x [redacted] Final transcription entry 1.']) {
      const t0 = performance.now();
      expect(redactedQuoteSpan(doc, quote, served)).toBeUndefined();
      expect(performance.now() - t0).toBeLessThan(200);
    }
  });

  it('a prepared text follows every change of its passages: re-extraction with the same count, an in-place edit, an append (P1)', async () => {
    const d = await deck(['Alpha beta gamma.'], ['Secret delta.']);
    d.hide();
    const k = knowledgeRepos(d.t.store);
    const quote = { artifactId: d.duplicate.id, quote: 'Alpha beta gamma.' };
    expect(quoteServed(d.t.store, quote)).toBe(true); // prepared now
    // Re-extraction: the copy's passages deleted and inserted again (same count, rowids reused), the quoted words now
    // only in the transcription.
    const old = k.chunks.list({ artifactId: d.canonical.id });
    for (const c of old) d.t.store.db.prepare('DELETE FROM chunks WHERE id = ?').run(c.id);
    old.forEach((c, i) =>
      k.chunks.insert({ ...c, id: newId('chk'), text: i === 0 ? 'Other words.' : 'Alpha beta gamma.' }),
    );
    expect(quoteServed(d.t.store, quote)).toBe(false);
    // An in-place edit: the transcription's text becomes the text layer's.
    const [layer, ocr] = k.chunks.list({ artifactId: d.canonical.id }).sort((a, b) => a.seq - b.seq);
    d.t.store.db.prepare('UPDATE chunks SET locator = NULL WHERE id = ?').run(ocr!.id);
    expect(quoteServed(d.t.store, quote)).toBe(true);
    d.t.store.db.prepare("UPDATE chunks SET locator = 'page 1 (ocr)' WHERE id = ?").run(ocr!.id);
    expect(quoteServed(d.t.store, quote)).toBe(false);
    // An appended passage that holds the quote in the text layer.
    k.chunks.insert({ ...layer!, id: newId('chk'), seq: ocr!.seq + 1, text: 'Alpha beta gamma.' });
    expect(quoteServed(d.t.store, quote)).toBe(true);
  });

  it('nothing prepared inside a transaction is kept: a rolled-back version number is not served stale (P1 follow-up)', async () => {
    const d = await deck(['Alpha beta gamma.'], ['Secret delta.']);
    d.hide();
    const k = knowledgeRepos(d.t.store);
    const quote = { artifactId: d.duplicate.id, quote: 'Alpha beta gamma.' };
    expect(quoteServed(d.t.store, quote)).toBe(true);
    const [layer, ocr] = k.chunks.list({ artifactId: d.canonical.id }).sort((a, b) => a.seq - b.seq);
    // Inside a transaction that is rolled back: the quoted passage becomes a transcription, and is judged so.
    expect(() =>
      d.t.store.transaction(() => {
        d.t.store.db.prepare("UPDATE chunks SET locator = 'page 1 (ocr)' WHERE id = ?").run(layer!.id);
        expect(quoteServed(d.t.store, quote)).toBe(false);
        throw new Error('rolled back');
      }),
    ).toThrow('rolled back');
    // A different edit then takes the same version number; the quote is in the text layer again.
    d.t.store.db.prepare("UPDATE chunks SET text = 'Secret delta, revised.' WHERE id = ?").run(ocr!.id);
    expect(quoteServed(d.t.store, quote)).toBe(true);
  });

  it('a duplicate\'s chunk count leaves out a withheld transcription, except for the task that captured it (S3)', async () => {
    const d = await deck(['Slide deck intro.'], ['Slide one: CFO bonus 2.4M.']);
    d.hide();
    const count = async (taskId?: string) =>
      JSON.stringify(await d.t.call(d.t.ctx('ws_a', 'worker', taskId ? { taskId } : {}), 'read_artifact', { artifact_id: d.duplicate.id, mode: 'outline' }));
    expect(await count()).toContain('"chunks":1');
    const own = d.t.store.tasks.list().find((x) => x.type === 'own_stakeholders')!;
    expect(await count(own.id)).toContain('"chunks":2');
  });
});

describe('quote spans without a regex (follow-up round 2)', () => {
  /** About 2M characters of ordinary text in 2 000 passages. */
  const longText = Array.from({ length: 2000 }, (_, i) => `Passage ${i}. ${'The board met and the minutes were approved as read. '.repeat(19)}`);
  const all = longText.map(() => true);
  const doc = quoteDocument(longText);

  it('a quote with a leading redaction mark and an unmatched two-mark quote resolve in linear time on ~2M characters (T1)', () => {
    expect(longText.join(' ').length).toBeGreaterThan(1_900_000);
    let t0 = performance.now();
    expect(redactedQuoteSpan(doc, '[redacted] minutes were approved as read. Passage 1999.', all)).toBeDefined();
    expect(performance.now() - t0).toBeLessThan(200);
    t0 = performance.now();
    expect(redactedQuoteSpan(doc, 'The board [redacted] the minutes [redacted] were rejected outright', all)).toBeUndefined();
    expect(performance.now() - t0).toBeLessThan(200);
    // A span refused by the reader moves on to the next occurrence, still linearly.
    t0 = performance.now();
    expect(redactedQuoteSpan(doc, 'the minutes were approved', longText.map((_, i) => i === 1999))).toEqual({ first: 1999, last: 1999 });
    expect(performance.now() - t0).toBeLessThan(200);
  });

  it('a stored quote is served from a later occurrence that avoids a withheld passage; only literal text counts', () => {
    const texts = ['CFO bonus 2.4M approved.', 'Notes: CFO bonus 2.4M approved.'];
    expect(redactedQuoteSpan(quoteDocument(texts), 'CFO bonus [redacted] approved.', [false, true])).toEqual({ first: 1, last: 1 });
    expect(redactedQuoteSpan(quoteDocument(texts), '[redacted]', [true, true])).toBeUndefined();
  });

  it('the verifier matches a quote as written: a literal "[redacted]" resolves to the passage that has it, with offsets (T2)', async () => {
    const t = ks4(opened);
    const page = await t.page('ws_a', 'Signed by Alice Smith today.');
    const k = knowledgeRepos(t.store);
    const first = k.chunks.list({ artifactId: page.id })[0]!;
    const text = 'Later copy: Signed by [redacted] today.';
    const second = k.chunks.insert({
      id: newId('chk'), artifactId: page.id, workspaceId: 'ws_a', seq: first.seq + 1, headingPath: '', text,
      charStart: first.charEnd + 2, charEnd: first.charEnd + 2 + text.length, tokenEstimate: 10,
    });
    const tk = t.store.tasks.insert({
      id: newId('tsk'), workspaceId: 'ws_a', runId: 'rrun_1', phase: 'deep_dives', type: 'news_scan', brief: 'b', model: { provider: 'claude', model: 'sonnet' },
      needsBrowser: false, acceptanceCriteria: [], status: 'running', round: 1, createdAt: new Date().toISOString(),
    });
    const w = t.ctx('ws_a', 'worker', { taskId: tk.id });
    const saved = await t.call<{ findingId: string }>(w, 'save_finding', {
      claim: 'A later copy was signed', subject: 'Acme', evidence: [page.id],
      // The caller's hint names the first passage; the quote is in the second (T3: the hint is replaced).
      evidence_refs: [{ artifact_id: page.id, chunk_id: first.id, quote: 'Signed by [redacted] today.' }], relation: 'new',
    });
    const row = k.findingEvidence.list({ findingId: saved.findingId })[0]!;
    expect(row.chunkId).toBe(second.id);
    expect(row.charStart).toBe(second.charStart + text.indexOf('Signed by'));
  });
});
