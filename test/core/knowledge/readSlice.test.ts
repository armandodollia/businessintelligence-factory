/**
 * KS-4: design §18 "Reviewer slice" (out-of-slice ids rejected with the same "not found" and logged as
 * blocked attempts) and §12 "Upload exposure" through every read tool (a run shown upload-derived text
 * is upload-exposed: snippets, card lines, merged entity aliases, capture descriptions, expansions).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { uploadInternal } from '../../../src/core/internal/uploads.js';
import { mergeEntities, resolveEntity } from '../../../src/core/knowledge/entities.js';
import { ingestorFor } from '../../../src/core/knowledge/ingest.js';
import { runIsUploadExposed } from '../../../src/core/knowledge/retrievalLog.js';
import { escalationPromptWithReads } from '../../../src/core/escalation/escalation.js';
import { flowRepos } from '../../../src/core/flows/repos.js';
import { reviewerRunInput } from '../../../src/core/research/reviewLoop.js';
import { scopeFor } from '../../../src/core/knowledge/scope.js';
import type { Store } from '../../../src/core/store/db.js';
import { knowledgeRepos, newId } from '../../../src/core/store/repos.js';
import { ks4 } from './ks4fixture.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

function task(t: ReturnType<typeof ks4>, extra: Record<string, unknown> = {}) {
  return t.store.tasks.insert({
    id: newId('tsk'), workspaceId: 'ws_a', runId: 'rrun_1', phase: 'deep_dives', type: 'news_scan', brief: 'b', subject: 'Acme',
    model: { provider: 'claude', model: 'sonnet' }, needsBrowser: false, acceptanceCriteria: ['c'], status: 'reviewing', round: 1,
    createdAt: new Date().toISOString(), ...extra,
  });
}

describe('reviewer slice (design §9)', () => {
  it('a reviewer reads its task outputs, their evidence and chunks, and the facts they replace — nothing else', async () => {
    const t = ks4(opened);
    const tk = task(t);
    const ev = await t.page('ws_a', 'Evidence page: Acme Pro costs 12 dollars.');
    const elsewhere = await t.page('ws_a', 'Unrelated page about Acme history.');
    const prior = t.fact('ws_a', 'Acme Pro costs 10 dollars', { evidence: [elsewhere.id], taskId: 'tsk_old' });
    const out = t.fact('ws_a', 'Acme Pro costs 12 dollars', { taskId: tk.id, evidence: [ev.id], status: 'pending', replacesId: prior.id, lineageId: prior.lineageId!, version: 2, lifecycle: 'candidate', taskRound: 1 });
    const unrelated = t.fact('ws_a', 'Acme was founded in 1999');
    const r = t.ctx('ws_a', 'reviewer', { taskId: tk.id });
    const chunk = knowledgeRepos(t.store).chunks.list({ artifactId: ev.id })[0]!;
    for (const id of [out.id, prior.id, ev.id, chunk.id]) expect((await t.handle(r, 'expand', { id })).ok, id).toBe(true);
    expect((await t.handle(r, 'read_artifact', { artifact_id: ev.id, mode: 'text' })).ok).toBe(true);
    // Outside the slice: same text as an unknown id, and a blocked attempt on the bus.
    for (const id of [unrelated.id, elsewhere.id]) {
      expect(await t.handle(r, 'expand', { id })).toEqual({ ok: false, error: `item '${id}' not found` });
    }
    expect(await t.handle(r, 'expand', { id: 'fnd_01AAAAAAAAAAAAAAAAAAAAAAAA' })).toEqual({ ok: false, error: "item 'fnd_01AAAAAAAAAAAAAAAAAAAAAAAA' not found" });
    expect(await t.handle(r, 'read_artifact', { artifact_id: elsewhere.id })).toEqual({ ok: false, error: `artifact '${elsewhere.id}' not found` });
    const blocked = t.seen.filter((e) => e.type === 'policy_blocked') as Array<{ itemId: string; reason: string; agentRunId?: string; taskId?: string }>;
    expect(blocked.map((b) => [b.itemId, b.reason])).toEqual([
      [unrelated.id, 'out_of_slice'], [elsewhere.id, 'out_of_slice'], ['fnd_01AAAAAAAAAAAAAAAAAAAAAAAA', 'out_of_slice'], [elsewhere.id, 'out_of_slice'],
    ]);
    expect(blocked[0]).toMatchObject({ agentRunId: r.agentRunId, taskId: tk.id });
    // The prior fact's own evidence (not in the slice) is left out of its expansion.
    const ex = await t.call<{ items: Array<{ type: string; artifact_id?: string }> }>(r, 'expand', { id: prior.id });
    expect(ex.items.filter((i) => i.type === 'evidence')).toEqual([]);
    // No search, card or list for reviewers (role table).
    expect((await t.handle(r, 'search', { query: 'acme' })).ok).toBe(false);
  });

  it('ids the deliverable cites are in the slice, except upload-derived ones; the prompt names the cited ids it cannot open', async () => {
    const t = ks4(opened);
    const pub = await t.page('ws_a', 'Public page: Acme Pro costs 12 dollars.');
    const up = uploadInternal('ws_a', { name: 'board.txt', bytes: new TextEncoder().encode('Confidential: churn rose to 14 percent.'), mime: 'text/plain' }, t);
    await ingestorFor(t).idle();
    const otherTasks = t.fact('ws_a', 'Acme Pro costs 12 dollars', { evidence: [pub.id], taskId: 'tsk_other' });
    const fromUpload = t.fact('ws_a', 'Churn rose to 14 percent', { evidence: [up.id], taskId: 'tsk_other' });
    const symptom = t.store.symptoms.insert({ id: newId('sym'), workspaceId: 'ws_a', kind: 'symptom', title: 'Renewals down', detail: 'd', criteria: {}, evidence: [] });
    const hypothesis = t.store.symptomHypotheses.insert({
      id: newId('hyp'), workspaceId: 'ws_a', symptomId: symptom.id, hypothesis: 'Pricing drives churn', confidence: 60, evidence: [otherTasks.id],
      createdAt: 'now', taskId: 'tsk_other', status: 'verified',
    });
    const unit = 'unit_01M8QXGTBJK1NAPDZME5AYJBN1';
    const tk = task(t, { result: { summary: `Grounded in ${otherTasks.id}, ${fromUpload.id}, ${symptom.id}, ${hypothesis.id} and ${unit}` } });
    const r = t.ctx('ws_a', 'reviewer', { taskId: tk.id });
    for (const id of [otherTasks.id, symptom.id, hypothesis.id]) expect((await t.handle(r, 'expand', { id })).ok, id).toBe(true);
    // Upload-derived text is not opened for a reviewer by a citation alone; an id expand serves no kind of is not either.
    for (const id of [fromUpload.id, unit]) expect(await t.handle(r, 'expand', { id })).toEqual({ ok: false, error: `item '${id}' not found` });
    const { prompt } = reviewerRunInput({ store: t.store, config: t.config }, tk, 1);
    const section = prompt.slice(prompt.indexOf('## Ids you can open'));
    expect(section).toContain(`${fromUpload.id}, ${unit}`);
    for (const id of [otherTasks.id, symptom.id, hypothesis.id]) expect(section).not.toContain(id);
  });

  describe('a citation alone opens nothing upload-derived, private or unchecked (council round 1, A-D)', () => {
    /** Reviewer run and prompt section of a task whose deliverable cites `ids`. */
    const citing = (t: ReturnType<typeof ks4>, ids: string[]) => {
      const tk = task(t, { result: { summary: `Grounded in ${ids.join(', ')}` } });
      const section = () => {
        const { prompt } = reviewerRunInput({ store: t.store, config: t.config }, t.store.tasks.get(tk.id)!, 1);
        return prompt.slice(prompt.indexOf('## Ids you can open'));
      };
      return { tk, r: t.ctx('ws_a', 'reviewer', { taskId: tk.id }), section };
    };
    const capture = (t: ReturnType<typeof ks4>, artifactId: string, extra: Record<string, unknown>) =>
      knowledgeRepos(t.store).artifactCaptures.insert({ id: newId('cap'), artifactId, workspaceId: 'ws_a', capturedAt: new Date().toISOString(), ...extra });
    const closed = async (t: ReturnType<typeof ks4>, c: ReturnType<typeof citing>, id: string, tool: 'expand' | 'read_artifact' = 'expand') => {
      const r = tool === 'expand' ? await t.handle(c.r, 'expand', { id }) : await t.handle(c.r, 'read_artifact', { artifact_id: id, mode: 'text' });
      expect(r.ok, `${tool} ${id}`).toBe(false);
      expect(c.section(), id).toContain(id);
    };

    it('an upload cited in the deliverable cannot be read', async () => {
      const t = ks4(opened);
      const up = uploadInternal('ws_a', { name: 'board.txt', bytes: new TextEncoder().encode('Confidential: churn rose to 14 percent.'), mime: 'text/plain' }, t);
      await ingestorFor(t).idle();
      const c = citing(t, [up.id]);
      await closed(t, c, up.id, 'read_artifact');
      await closed(t, c, up.id);
    });

    it('an entity card is never opened by a citation (it lists upload facts and internal personas around the entity)', async () => {
      const t = ks4(opened);
      const up = uploadInternal('ws_a', { name: 'board.txt', bytes: new TextEncoder().encode('Churn rose to 14 percent.'), mime: 'text/plain' }, t);
      await ingestorFor(t).idle();
      const ent = resolveEntity(t.store, scopeFor(t.store, 'ws_a'), { kind: 'topic', name: 'Churn' });
      t.fact('ws_a', 'Churn rose to 14 percent', { evidence: [up.id], entityId: ent.id });
      t.store.personas.insert({
        id: newId('per'), workspaceId: 'ws_a', slug: 'stk-cfo', segment: 'CFO', profile: {}, agentMdPath: '/tmp/x.md', version: 1, kind: 'stakeholder',
        stakeholderType: 'leader', subjectKind: 'own', status: 'verified', entityId: ent.id,
      });
      await closed(t, citing(t, [ent.id]), ent.id);
    });

    it('an artifact the task saved is opened, with its chunks; one with a caption by an upload-exposed run is not', async () => {
      const t = ks4(opened);
      const up = uploadInternal('ws_a', { name: 'board.txt', bytes: new TextEncoder().encode('Churn rose to 14 percent.'), mime: 'text/plain' }, t);
      await ingestorFor(t).idle();
      const clean = await t.page('ws_a', 'Public page: Acme Pro costs 12 dollars.');
      const labelled = await t.page('ws_a', 'Public page: Acme Basic costs 5 dollars.');
      const other = await t.page('ws_a', 'Another task saved this page.');
      const c = citing(t, [clean.id, labelled.id, other.id]);
      for (const a of [clean, labelled]) capture(t, a.id, { taskId: c.tk.id });
      // A later capture of the second page by a run that read the upload: its caption is upload-derived text.
      const exposed = t.ctx('ws_a');
      await t.handle(exposed, 'expand', { id: up.id });
      capture(t, labelled.id, { agentRunId: exposed.agentRunId, description: 'Board says churn rose to 14 percent' });
      expect((await t.handle(c.r, 'read_artifact', { artifact_id: clean.id, mode: 'text' })).ok).toBe(true);
      const chunk = knowledgeRepos(t.store).chunks.list({ artifactId: clean.id })[0]!;
      expect((await t.handle(c.r, 'expand', { id: chunk.id })).ok).toBe(true);
      expect(c.section()).not.toContain(clean.id);
      await closed(t, c, labelled.id);
      // Another task's page, cited but not saved by this task.
      await closed(t, c, other.id, 'read_artifact');
    });

    it('a flow, a review mention and a chunk of an artifact outside the slice are closed and named as such', async () => {
      const t = ks4(opened);
      const pageOutside = await t.page('ws_a', 'Unrelated page.');
      const chunk = knowledgeRepos(t.store).chunks.list({ artifactId: pageOutside.id })[0]!;
      const flow = 'flw_01M8R51Q12TYM2APQHWJK23VSA';
      const mention = 'rvm_01M8QYCQ5FBCP1XMPK9AZBZT3D';
      const c = citing(t, [chunk.id, flow, mention]);
      for (const id of [chunk.id, flow, mention]) await closed(t, c, id);
    });

    it('a fact written by an upload-exposed task is closed, as the default export leaves it out (council round 2, N)', async () => {
      const t = ks4(opened);
      const up = uploadInternal('ws_a', { name: 'metrics.txt', bytes: new TextEncoder().encode('Private: ARR is 4.2M.'), mime: 'text/plain' }, t);
      await ingestorFor(t).idle();
      const pub = await t.page('ws_a', 'Public page about Acme pricing.');
      // A worker reads the upload, then saves its private metric as a finding citing only the public page.
      const writer = task(t, { status: 'running' });
      const w = t.ctx('ws_a', 'worker', { taskId: writer.id });
      t.store.agentRuns.insert({ id: w.agentRunId, workspaceId: 'ws_a', taskId: writer.id, role: 'worker', model: w.model, token: w.agentRunId, status: 'done', startedAt: new Date().toISOString() });
      expect((await t.handle(w, 'read_artifact', { artifact_id: up.id, mode: 'text' })).ok).toBe(true);
      const saved = await t.call<{ findingId: string }>(w, 'save_finding', { claim: 'Acme ARR is 4.2M', subject: 'Acme', evidence: [pub.id], relation: 'new' });
      t.store.findings.update(saved.findingId, { status: 'verified' });
      const c = citing(t, [saved.findingId]);
      await closed(t, c, saved.findingId);
    });

    it('an artifact is judged in tree scope too: a sibling node\'s caption by an upload-exposed run closes it (O)', async () => {
      const t = ks4(opened);
      // The reviewed task is in Acme Payments (ws_c); the caption comes from its sibling Acme Labs (ws_d).
      const up = uploadInternal('ws_d', { name: 'board.txt', bytes: new TextEncoder().encode('Churn rose to 14 percent.'), mime: 'text/plain' }, t);
      await ingestorFor(t).idle();
      const page = await t.page('ws_c', 'Public page: Acme Basic costs 5 dollars.');
      const tk = task(t, { workspaceId: 'ws_c', result: { summary: `Grounded in ${page.id}` } });
      capture(t, page.id, { workspaceId: 'ws_c', taskId: tk.id });
      const exposed = t.ctx('ws_d');
      await t.handle(exposed, 'expand', { id: up.id });
      capture(t, page.id, { workspaceId: 'ws_d', agentRunId: exposed.agentRunId, description: 'Board says churn rose to 14 percent' });
      const r = t.ctx('ws_c', 'reviewer', { taskId: tk.id });
      expect((await t.handle(r, 'expand', { id: page.id, scope: 'tree' })).ok).toBe(false);
      expect((await t.handle(r, 'expand', { id: page.id })).ok).toBe(false);
      const { prompt } = reviewerRunInput({ store: t.store, config: t.config }, t.store.tasks.get(tk.id)!, 1);
      expect(prompt.slice(prompt.indexOf('## Ids you can open'))).toContain(page.id);
    });

    it('evidence withheld from the task (another task\'s private page copy) is not offered and is named as closed (P)', async () => {
      const t = ks4(opened);
      const own = task(t, { type: 'own_stakeholders', status: 'running' });
      const copy = await t.page('ws_a', 'Private page copy of the CFO profile.', { taskId: own.id });
      const tk = task(t, { result: { summary: 'Acme has a CFO' } });
      t.fact('ws_a', 'Acme has a CFO', { taskId: tk.id, evidence: [copy.id], status: 'pending', taskRound: 1 });
      const r = t.ctx('ws_a', 'reviewer', { taskId: tk.id });
      expect((await t.handle(r, 'read_artifact', { artifact_id: copy.id, mode: 'text' })).ok).toBe(false);
      const { prompt } = reviewerRunInput({ store: t.store, config: t.config }, t.store.tasks.get(tk.id)!, 1);
      const offered = prompt.slice(prompt.indexOf('## Evidence artifact ids'), prompt.indexOf('## Ids you can open'));
      expect(offered).not.toContain(copy.id);
      expect(prompt.slice(prompt.indexOf('## Ids you can open'))).toContain(copy.id);
    });

    describe('a page that became withheld after the task quoted it (council round 3)', () => {
      const QUOTE = 'The CFO rejected the merger on April 9.';
      /**
       * A page captured by own-stakeholder research, read and quoted by another task while it was visible, then withheld:
       * the node gains a hidden stakeholder.
       */
      const withheldLater = async (t: ReturnType<typeof ks4>) => {
        const research = task(t, { type: 'own_stakeholders', status: 'verified' });
        const page = await t.page('ws_a', `Interview notes. ${QUOTE} More notes.`, { taskId: research.id });
        const tk = task(t, { status: 'running', result: { summary: 'Reviewed CFO disclosures' } });
        const hide = () =>
          t.store.personas.insert({
            id: newId('per'), workspaceId: 'ws_a', slug: 'stk-cfo', segment: 'CFO', profile: {}, agentMdPath: '/tmp/x.md', version: 1,
            kind: 'stakeholder', stakeholderType: 'leader', subjectKind: 'own', status: 'verified', disclosure: 'hidden',
          } as never);
        return { page, tk, hide, worker: t.ctx('ws_a', 'worker', { taskId: tk.id }), reviewer: t.ctx('ws_a', 'reviewer', { taskId: tk.id }) };
      };

      it('its verified quote is in neither the reviewer nor the escalation prompt, nor in their prompt reads', async () => {
        const t = ks4(opened);
        const w = await withheldLater(t);
        await t.call(w.worker, 'save_finding', {
          claim: 'The CFO gave an interview', subject: 'Acme', evidence: [w.page.id], evidence_refs: [{ artifact_id: w.page.id, quote: QUOTE }], relation: 'new',
        });
        w.hide();
        t.store.tasks.update(w.tk.id, { status: 'reviewing', submittedRound: 1 });
        const current = t.store.tasks.get(w.tk.id)!;
        expect((await t.handle(w.reviewer, 'read_artifact', { artifact_id: w.page.id, mode: 'text' })).ok).toBe(false);
        const review = reviewerRunInput({ store: t.store, config: t.config }, current, 1);
        expect(review.prompt).not.toContain(QUOTE);
        const escalation = escalationPromptWithReads(t.store, { ...current, status: 'unverified' }, 3, t.config);
        expect(escalation.prompt).not.toContain(QUOTE);
        for (const reads of [review.promptReads, escalation.reads]) expect(JSON.stringify(reads)).not.toContain(w.page.id);
      });

      it('a review mention quoting it shows no quote to the reviewer, in the prompt or through expand', async () => {
        const t = ks4(opened);
        const w = await withheldLater(t);
        const subject = resolveEntity(t.store, scopeFor(t.store, 'ws_a'), { kind: 'company', name: 'Acme' });
        const mention = flowRepos(t.store).reviewMentions.insert({
          id: newId('rvm'), workspaceId: 'ws_a', rootWorkspaceId: 'ws_a', subjectEntityId: subject.id, sourceType: 'forum', artifactId: w.page.id,
          quote: QUOTE, quoteHash: 'h', polarity: 'negative', attributionConfidence: 0.9, taskId: w.tk.id, createdAt: new Date().toISOString(),
        });
        w.hide();
        const { prompt } = reviewerRunInput({ store: t.store, config: t.config }, t.store.tasks.get(w.tk.id)!, 1);
        expect(prompt).toContain(mention.id);
        expect(prompt).not.toContain(QUOTE);
        const expanded = await t.handle(w.reviewer, 'expand', { id: mention.id });
        expect(expanded.ok).toBe(true);
        expect(JSON.stringify(expanded)).not.toContain(QUOTE);
      });
    });

    it('a hypothesis citing another task\'s withheld page copy names it as closed', async () => {
      const t = ks4(opened);
      const own = task(t, { type: 'own_stakeholders', status: 'running' });
      const copy = await t.page('ws_a', 'Private page copy of the CFO profile.', { taskId: own.id });
      const symptom = t.store.symptoms.insert({ id: newId('sym'), workspaceId: 'ws_a', kind: 'symptom', title: 'Deals stall', detail: 'd', criteria: {}, evidence: [] });
      const tk = task(t, { type: 'symptom_hypotheses', result: { summary: 'One hypothesis' } });
      t.store.symptomHypotheses.insert({
        id: newId('hyp'), workspaceId: 'ws_a', symptomId: symptom.id, hypothesis: 'The CFO blocks deals', confidence: 50, evidence: [copy.id],
        createdAt: new Date().toISOString(), taskId: tk.id, taskRound: 1, status: 'pending',
      });
      const r = t.ctx('ws_a', 'reviewer', { taskId: tk.id });
      expect((await t.handle(r, 'read_artifact', { artifact_id: copy.id, mode: 'text' })).ok).toBe(false);
      const { prompt } = reviewerRunInput({ store: t.store, config: t.config }, t.store.tasks.get(tk.id)!, 1);
      expect(prompt.slice(prompt.indexOf('## Evidence artifact ids'), prompt.indexOf('## Ids you can open'))).not.toContain(copy.id);
      expect(prompt.slice(prompt.indexOf('## Ids you can open'))).toContain(copy.id);
    });

    it('a user persona and an own stakeholder\'s record are closed; an external persona opens', async () => {
      const t = ks4(opened);
      const base = { workspaceId: 'ws_a', profile: {}, agentMdPath: '/tmp/x.md', version: 1, status: 'verified' as const };
      const user = t.store.personas.insert({ ...base, id: newId('per'), slug: 'you', segment: 'You', kind: 'user' } as never);
      const cfo = t.store.personas.insert({ ...base, id: newId('per'), slug: 'stk-cfo', segment: 'CFO', kind: 'stakeholder', stakeholderType: 'leader', subjectKind: 'own' } as never);
      const buyer = t.store.personas.insert({ ...base, id: newId('per'), slug: 'buyer', segment: 'Small agencies' } as never);
      const c = citing(t, [user.id, cfo.id, buyer.id]);
      await closed(t, c, user.id);
      await closed(t, c, cfo.id);
      expect((await t.handle(c.r, 'expand', { id: buyer.id })).ok).toBe(true);
      expect(c.section()).not.toContain(buyer.id);
    });
  });

  it('escalation runs get the same slice; a reviewer without a task reads nothing', async () => {
    const t = ks4(opened);
    const tk = task(t, { status: 'unverified' });
    const ev = await t.page('ws_a', 'Evidence for the escalated task.');
    t.fact('ws_a', 'Escalated claim', { taskId: tk.id, evidence: [ev.id], status: 'unverified', taskRound: 1 });
    const other = await t.page('ws_a', 'Something else.');
    const e = t.ctx('ws_a', 'escalation', { taskId: tk.id });
    expect((await t.handle(e, 'expand', { id: ev.id })).ok).toBe(true);
    expect((await t.handle(e, 'expand', { id: other.id })).ok).toBe(false);
    expect((await t.handle(t.ctx('ws_a', 'reviewer'), 'expand', { id: ev.id })).ok).toBe(false);
  });
});

describe('upload exposure through every read path (design §12)', () => {
  it('search snippets, cards, expansions, read_artifact and read_workspace of upload text flag the run', async () => {
    const t = ks4(opened);
    const up = uploadInternal('ws_a', { name: 'board.txt', bytes: new TextEncoder().encode('Confidential: churn rose to 14 percent in Q3.'), mime: 'text/plain' }, t);
    await ingestorFor(t).idle();
    const pub = await t.page('ws_a', 'Public page: churn is discussed in the annual report.');
    const read = async (tool: string, input: Record<string, unknown>) => {
      const c = t.ctx('ws_a');
      const r = await t.handle(c, tool as never, input);
      expect(r.ok, tool).toBe(true);
      return { c, data: (r as { data: Record<string, unknown> }).data };
    };
    const s = await read('search', { query: 'churn', kinds: ['passage'] });
    expect(runIsUploadExposed(t.store, s.c.agentRunId)).toBe(true);
    expect(t.rows(s.c.agentRunId)[0]!.resultIds.map((x) => x.id)).toContain(up.id);
    const pubOnly = await read('search', { query: 'annual report', kinds: ['passage'] });
    expect(runIsUploadExposed(t.store, pubOnly.c.agentRunId)).toBe(false);
    for (const [tool, input] of [
      ['expand', { id: up.id }],
      ['read_artifact', { artifact_id: up.id, mode: 'text' }],
      ['expand', { id: knowledgeRepos(t.store).chunks.list({ artifactId: up.id })[0]!.id }],
    ] as const) {
      const r = await read(tool, input);
      expect(runIsUploadExposed(t.store, r.c.agentRunId), tool).toBe(true);
      expect(t.rows(r.c.agentRunId)[0]!.uploadDerived, tool).toBe(true);
    }
    // A fact citing the upload on a card line; read_workspace / node cards listing an upload-derived symptom.
    const ent = resolveEntity(t.store, scopeFor(t.store, 'ws_a'), { kind: 'topic', name: 'Churn' });
    t.fact('ws_a', 'Churn rose to 14 percent', { evidence: [up.id], entityId: ent.id });
    t.fact('ws_a', 'Churn is discussed publicly', { evidence: [pub.id], entityId: ent.id });
    const card = await read('get_card', { entity_id: ent.id });
    expect((card.data.lines as string[]).some((l) => l.includes('[upload]'))).toBe(true);
    expect(runIsUploadExposed(t.store, card.c.agentRunId)).toBe(true);
    t.store.symptoms.insert({ id: newId('sym'), workspaceId: 'ws_a', kind: 'symptom', title: 'Churn rising', detail: 'd', criteria: {}, evidence: [up.id] });
    const ws = await read('read_workspace', { workspace_id: 'ws_a' });
    expect(runIsUploadExposed(t.store, ws.c.agentRunId)).toBe(true);
  });

  it('an upload duplicate served from a public canonical lists the artifact asked for, so the run is exposed', async () => {
    const t = ks4(opened);
    const pub = await t.page('ws_a', 'Identical text: Acme Pro costs 49 dollars.');
    const up = uploadInternal('ws_a', { name: 'same.txt', bytes: new TextEncoder().encode('Identical text: Acme Pro costs 49 dollars.\n'), mime: 'text/plain' }, t);
    await ingestorFor(t).idle();
    expect(knowledgeRepos(t.store).artifactTexts.get(up.id)!.duplicateOf).toBe(pub.id);
    const c = t.ctx('ws_a');
    const r = await t.call<{ items: Array<{ type: string; text: string }> }>(c, 'read_artifact', { artifact_id: up.id, mode: 'text' });
    expect(r.items.find((i) => i.type === 'chunk')!.text).toContain('49 dollars');
    expect(t.rows(c.agentRunId)[0]!.resultIds.map((x) => x.id)).toEqual(expect.arrayContaining([up.id, pub.id]));
    expect(runIsUploadExposed(t.store, c.agentRunId)).toBe(true);
  });

  it('a capture description is served under its artifact\'s upload flag', async () => {
    const t = ks4(opened);
    const up = uploadInternal('ws_a', { name: 'shot.png', bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2]), mime: 'image/png' }, t);
    knowledgeRepos(t.store).artifactCaptures.insert({ id: newId('cap'), artifactId: up.id, workspaceId: 'ws_a', description: 'Dashboard shows revenue 3.2M', capturedAt: new Date().toISOString() });
    const c = t.ctx('ws_a');
    const ex = await t.call<{ items: Array<{ type: string; description?: string }> }>(c, 'expand', { id: up.id });
    expect(ex.items.find((i) => i.type === 'capture' && i.description)?.description).toContain('revenue 3.2M');
    expect(t.rows(c.agentRunId)[0]!.uploadDerived).toBe(true);
  });

  it('an entity hit through an upload-only alias is flagged and lists the merged row', async () => {
    const t = ks4(opened);
    const up = uploadInternal('ws_a', { name: 'n.txt', bytes: new TextEncoder().encode('Project Falcon'), mime: 'text/plain' }, t);
    const pub = await t.page('ws_a', 'Globex Inc public site.');
    const sc = scopeFor(t.store, 'ws_a');
    const globex = resolveEntity(t.store, sc, { kind: 'competitor', name: 'Globex Inc' });
    const falcon = resolveEntity(t.store, sc, { kind: 'competitor', name: 'Project Falcon' });
    t.fact('ws_a', 'Globex Inc sells widgets', { entityId: globex.id, evidence: [pub.id] });
    t.fact('ws_a', 'Project Falcon is a secret effort', { entityId: falcon.id, evidence: [up.id] });
    mergeEntities(t.store, globex.id, falcon.id, 'u');
    const c = t.ctx('ws_a');
    const s = await t.call<{ hits: Array<{ id: string; title: string; flags?: string[] }> }>(c, 'search', { query: 'falcon', kinds: ['entity'] });
    expect(s.hits).toEqual([expect.objectContaining({ id: globex.id, title: 'Globex Inc (alias: Project Falcon)', flags: ['upload'] })]);
    expect(t.rows(c.agentRunId)[0]!.resultIds).toEqual([{ id: globex.id, kind: 'entity' }, { id: falcon.id, kind: 'entity' }]);
    expect(runIsUploadExposed(t.store, c.agentRunId)).toBe(true);
    // A public match of the survivor is not flagged.
    const c2 = t.ctx('ws_a');
    const s2 = await t.call<{ hits: Array<{ flags?: string[] }> }>(c2, 'search', { query: 'globex', kinds: ['entity'] });
    expect(s2.hits[0]!.flags).toBeUndefined();
    // The card names the upload-only alias marked and lists its row.
    const c3 = t.ctx('ws_a');
    const card = await t.call<{ lines: string[] }>(c3, 'get_card', { entity_id: globex.id });
    expect(card.lines.filter((l) => l.startsWith('alias: '))).toEqual(['alias: Project Falcon [upload]']);
    expect(t.rows(c3.agentRunId)[0]!.resultIds.map((r) => r.id)).toContain(falcon.id);
  });

  describe('a later page alone exposes a run (§12: exposure resolves the ids of the run\'s own rows)', () => {
    /** The cursor of page 2 of `input`, read by another run (so the run under test reads only page 2). */
    async function page2(t: ReturnType<typeof ks4>, tool: 'read_artifact' | 'expand', input: Record<string, unknown>) {
      const first = await t.call<{ cursor?: string }>(t.ctx('ws_a'), tool, input);
      expect(first.cursor).toBeDefined();
      const c = t.ctx('ws_a');
      const p = await t.call<{ items: Array<{ type: string }> }>(c, tool, { ...input, cursor: first.cursor });
      return { c, items: p.items, row: t.rows(c.agentRunId) };
    }

    it('raw mode: a run that reads an upload\'s text only on a later page is exposed by that page\'s row', async () => {
      const t = ks4(opened);
      const up = uploadInternal('ws_a', { name: 'kpis.csv', bytes: new TextEncoder().encode(`renewals,-12%\n${'row,1\n'.repeat(600)}`), mime: 'text/csv' }, t);
      await ingestorFor(t).idle();
      const { c, items, row } = await page2(t, 'read_artifact', { artifact_id: up.id, mode: 'raw', max_tokens: 400 });
      expect(items.map((i) => i.type)).toEqual(['raw']);
      expect(row).toHaveLength(1);
      expect(row[0]!.resultIds.map((r) => r.id)).toContain(up.id);
      expect(runIsUploadExposed(t.store, c.agentRunId)).toBe(true);
    });

    it('raw mode: an artifact that becomes upload-derived after the read still exposes the run (by the row\'s ids)', async () => {
      const t = ks4(opened);
      const a = await t.page('ws_a', `public body ${'line of text\n'.repeat(600)}`);
      const { c, items } = await page2(t, 'read_artifact', { artifact_id: a.id, mode: 'raw', max_tokens: 400 });
      expect(items.map((i) => i.type)).toEqual(['raw']);
      expect(runIsUploadExposed(t.store, c.agentRunId)).toBe(false);
      t.store.artifacts.update(a.id, { uploadDerived: true });
      expect(runIsUploadExposed(t.store, c.agentRunId)).toBe(true);
    });

    it('a fact\'s state item: a run served only that item of an upload-derived fact is exposed', async () => {
      const t = ks4(opened);
      const f = t.fact('ws_a', `Upload claim ${'detail '.repeat(400)}`);
      const { c, items, row } = await page2(t, 'expand', { id: f.id, max_tokens: 300 });
      expect(items.map((i) => i.type)).toEqual(['state']);
      expect(row[0]!.resultIds.map((r) => r.id)).toContain(f.id);
      expect(runIsUploadExposed(t.store, c.agentRunId)).toBe(false);
      t.store.findings.update(f.id, { uploadDerived: true }); // e.g. a later confirmation citing an upload
      expect(runIsUploadExposed(t.store, c.agentRunId)).toBe(true);
    });
  });
});
