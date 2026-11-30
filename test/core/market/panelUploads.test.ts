import { afterEach, describe, expect, it } from 'vitest';
import type { BifConfig } from '../../../src/core/config/schema.js';
import { runIsUploadExposed } from '../../../src/core/knowledge/retrievalLog.js';
import { runPersonaPanel } from '../../../src/core/market/panel.js';
import { PERSONA_FIELDS } from '../../../src/core/scoring/criteria.js';
import { exportTrainingData } from '../../../src/core/scoring/export.js';
import type { Store } from '../../../src/core/store/db.js';
import { newId } from '../../../src/core/store/repos.js';
import { answer, BASELINE, CODEX, ctx, panelFixture, SONNET } from './panelFixture.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

/** Text that is only in the upload and in what rests on it. */
const MARK = 'ZEBRAUPLOADMARK';

type Fixture = Awaited<ReturnType<typeof panelFixture>>;

/**
 * rec_1 rests on a finding drawn from an upload and quotes it; every read of rec_1 restates it in a
 * judgment call that cites nothing (`log_decision` with no refs), then answers as usual.
 */
function uploadRecommendation(t: Fixture): void {
  const upload = t.artifacts.save({ workspaceId: 'ws_a', kind: 'upload', mime: 'text/plain', bytes: `internal notes: ${MARK}` });
  const finding = t.store.findings.insert({
    id: newId('fnd'), workspaceId: 'ws_a', runId: 'rrun_x', taskId: 'tsk_x', subject: 'Acme', claim: `Internal: ${MARK} churn is 9%`, criteria: {},
    evidence: [upload.id], status: 'verified', createdAt: new Date().toISOString(), lifecycle: 'current',
  });
  t.store.recommendations.update('rec_1', { title: `Act on ${MARK} churn`, summary: `Because of ${MARK}.`, findingIds: [finding.id] });
  t.replies((who, recId) =>
    recId !== 'rec_1'
      ? undefined
      : async (tools) => {
          await tools.call('log_decision', { what: `${who} read "Act on ${MARK} churn"`, why: `${MARK} is the point`, confidence: 0.5 });
          await tools.call('submit_persona_feedback', answer(who, recId, { reasoning: `I read "Act on ${MARK} churn"`, concerns: [`${MARK} worries me`] }));
        },
  );
}

/** The panel's runs, by the recommendation they read (each run's prompt names it). */
function runsOf(t: Fixture, recId: string): string[] {
  const reads = t.store.agentRuns.list({ workspaceId: 'ws_a' }).filter((r) => r.role === 'persona');
  return reads.filter((r) => t.store.decisions.list({ agentRunId: r.id, kind: 'persona_feedback' }).some((d) => (d.payload as { input?: { recommendation_id?: string } }).input?.recommendation_id === recId)).map((r) => r.id);
}

/** Every read of rec_1 is upload-exposed, no read of rec_2 is, and the default export holds none of the upload's text. */
function expectNoLeak(t: Fixture, rec1Runs: number): void {
  const exposed = runsOf(t, 'rec_1');
  expect(exposed).toHaveLength(rec1Runs);
  for (const id of exposed) expect(runIsUploadExposed(t.store, id), id).toBe(true);
  for (const id of runsOf(t, 'rec_2')) expect(runIsUploadExposed(t.store, id), id).toBe(false);
  expect(exportTrainingData('ws_a', { store: t.store }, true)).toContain(MARK);
  expect(exportTrainingData('ws_a', { store: t.store })).not.toContain(MARK);
}

describe('persona panel: a recommendation that rests on an upload', () => {
  it('the panel of before: every read of it is upload-exposed, and what the reads logged stays out of the default export', async () => {
    const t = await panelFixture(opened);
    uploadRecommendation(t);
    await runPersonaPanel('ws_a', t.deps);
    expectNoLeak(t, 3);
  });

  it('a configured panel: every round of every persona and of the baseline is upload-exposed', async () => {
    const t = await panelFixture(opened, (c: BifConfig) => void (c.personaPanel = { rounds: 2, seats: [SONNET, CODEX] }));
    uploadRecommendation(t);
    await runPersonaPanel('ws_a', t.deps);
    t.edit('rec_1', `Because of ${MARK}, now with a pilot.`);
    t.forgetRuns();
    await runPersonaPanel('ws_a', t.deps);
    // Round 2 read rec_1 again: three personas and the baseline.
    expect(t.runs().filter((r) => r.prompt.includes('rec_1'))).toHaveLength(4);
    expect(t.runs(BASELINE).length).toBeGreaterThan(0);
    expectNoLeak(t, 8);
  });
});

describe('persona panel: a persona that rests on an upload', () => {
  it('every read by it is upload-exposed (its agent.md is its system prompt), and what it logged stays out of the default export', async () => {
    const t = await panelFixture(opened);
    const upload = t.artifacts.save({ workspaceId: 'ws_a', kind: 'upload', mime: 'text/plain', bytes: `internal notes: ${MARK}` }).id;
    const profile = Object.fromEntries(PERSONA_FIELDS.map((f) => [f, { value: `${f}: ${MARK}`, confidence: 0.6, evidence: [upload] }]));
    expect((await t.handle(ctx(), 'save_persona', { segment: 'Upload reader', audience: 'external', profile })).ok).toBe(true);
    for (const p of t.store.personas.list({ workspaceId: 'ws_a' })) t.store.personas.update(p.id, { status: 'verified' });
    // The persona restates what its agent.md says in a judgment call that cites nothing.
    t.replies((who, recId, req) =>
      req.systemPrompt.includes(MARK)
        ? async (tools) => {
            await tools.call('log_decision', { what: `As one who knows ${MARK}`, why: 'my profile', confidence: 0.5 });
            await tools.call('submit_persona_feedback', answer(who, recId));
          }
        : undefined,
    );
    await runPersonaPanel('ws_a', t.deps);
    const mine = t.store.agentRuns.list({ workspaceId: 'ws_a' }).filter((r) => r.role === 'persona' && t.store.decisions.list({ agentRunId: r.id }).some((d) => JSON.stringify(d.payload).includes(MARK)));
    expect(mine).toHaveLength(2);
    for (const r of t.store.agentRuns.list({ workspaceId: 'ws_a' }).filter((r) => r.role === 'persona')) {
      expect(runIsUploadExposed(t.store, r.id), r.id).toBe(mine.some((m) => m.id === r.id));
    }
    expect(exportTrainingData('ws_a', { store: t.store }, true)).toContain(MARK);
    expect(exportTrainingData('ws_a', { store: t.store })).not.toContain(MARK);
  });
});
