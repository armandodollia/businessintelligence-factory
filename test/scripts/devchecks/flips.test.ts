/**
 * Flip detection (design 2026-11-26-review-signals-design.md §6.2, R29, R30): the flip maths on scripted
 * reactions and verdicts, and both modes run with fake personas.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { main } from '../../../scripts/flip-check.js';
import { marketToolHandlers } from '../../../src/core/market/personas.js';
import type { AgentRequest } from '../../../src/core/research/deps.js';
import { snapshot, testIo } from './helpers.js';
import { flowSamples, flipReport, flipSeed, panelSamples, reactionFlip, runFlowFlips, runPanelFlips, verdictFlip } from '../../../scripts/devchecks/flips.js';
import { paraphraseSummary } from '../../../scripts/devchecks/perturb.js';
import { runFlowRanking } from '../../../src/core/flows/round.js';
import type { FakeScript } from '../../../src/core/harness/adapter.js';
import { runPersonaPanel } from '../../../src/core/market/panel.js';
import { runIsUploadExposed } from '../../../src/core/knowledge/retrievalLog.js';
import { exportTrainingData } from '../../../src/core/scoring/export.js';
import type { Store } from '../../../src/core/store/db.js';
import { knowledgeRepos, newId } from '../../../src/core/store/repos.js';
import { firstWins, flowSetup, pairsOf } from '../../core/flows/flowFixture.js';
import { answer, OPENCODE, panelFixture } from '../../core/market/panelFixture.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

const S = (appeal: number, adoption: number, willingnessToPay = 3, friction = 3) => ({ appeal, adoption, willingnessToPay, friction });

describe('flip maths', () => {
  it('a reaction flips on a move of 2 or more on a scale (adoption crossing the middle is one)', () => {
    expect(reactionFlip(S(3, 3), S(4, 4))).toEqual({ flipped: false, scales: [] });
    expect(reactionFlip(S(3, 2), S(5, 4))).toEqual({ flipped: true, scales: ['appeal', 'adoption'] });
    expect(reactionFlip(S(3, 2.5), S(3, 4))).toEqual({ flipped: false, scales: [] });
    expect(reactionFlip(S(3, 3, 1, 5), S(3, 3, 3, 3)).scales).toEqual(['willingnessToPay', 'friction']);
  });

  it('a head-to-head flips when the winner changes, and soft-flips between a win and a tie', () => {
    expect(verdictFlip('a', 'a')).toBe('same');
    expect(verdictFlip('tie', 'tie')).toBe('same');
    expect(verdictFlip('a', 'b')).toBe('flip');
    expect(verdictFlip('b', 'tie')).toBe('soft_flip');
    expect(verdictFlip('tie', 'a')).toBe('soft_flip');
  });

  it('reports the flip rate under perturbation, in the control and their difference', () => {
    const r = flipReport([
      { key: 'x', control: true, flipped: false }, { key: 'x', control: false, flipped: true },
      { key: 'y', control: true, flipped: true }, { key: 'y', control: false, flipped: true },
      { key: 'z', control: true, flipped: false }, { key: 'z', control: false, flipped: false },
      { key: 'w', control: true, flipped: false }, { key: 'w', control: false, flipped: false },
    ]);
    expect(r).toEqual({ perturbed: 0.5, control: 0.25, difference: 0.25, n: 4 });
    expect(flipReport([])).toEqual({ perturbed: 0, control: 0, difference: 0, n: 0 });
  });
});

/** A paraphrase run that submits `summary` (the flip check's only worker run). */
const paraphraser =
  (summary: string): FakeScript =>
  async (t) => void (await t.call('submit_result', { summary }));

async function panelWorld() {
  const t = await panelFixture(opened);
  t.edit('rec_1', 'Acme asks for 7 fields. Cut it to 3 for Globex buyers.');
  t.edit('rec_2', 'Offer a yearly plan. Keep the monthly one.');
  await runPersonaPanel('ws_a', t.deps); // the current reactions the sample is drawn from
  t.forgetRuns();
  return t;
}

describe('panel flip check', () => {
  it('reads each sample three times and measures flips against the control; a perturbed read that moves appeal is a flip', async () => {
    const t = await panelWorld();
    const samples = panelSamples(t.store, { sample: 2, seed: 'flip-test' });
    expect(samples).toHaveLength(2);
    expect(panelSamples(t.store, { sample: 2, seed: 'flip-test' }).map((s) => [s.rec.id, s.persona.id])).toEqual(samples.map((s) => [s.rec.id, s.persona.id]));
    // A read of a text that is not the stored one (the perturbed read) likes it two points less; adoption one point more.
    t.replies((_who, recId, req) =>
      req.prompt.includes(t.store.recommendations.get(recId)!.summary) ? undefined : { scores: { appeal: 2, adoption: 4, willingness_to_pay: 2, friction: 4 } },
    );
    const report = await runPanelFlips(t.deps, samples, { seed: 'flip-test' });
    expect(t.runs()).toHaveLength(6);
    expect(report.samples.every((s) => s.perturbation === 'reorder')).toBe(true);
    expect(report.scales.appeal).toEqual({ perturbed: 1, control: 0, difference: 1, n: 2 });
    expect(report.scales.adoption).toEqual({ perturbed: 0, control: 0, difference: 0, n: 2 }); // 3 → 4 is not a flip
    expect(report.scales.any).toEqual({ perturbed: 1, control: 0, difference: 1, n: 2 });
    expect(report.incomplete).toBe(0);
  });

  it('uses a paraphrase that keeps every number, name and id, and falls back to reordering when one is lost', async () => {
    const t = await panelWorld();
    const samples = panelSamples(t.store, { sample: 6, seed: 's' }).filter((s) => s.rec.id === 'rec_1').slice(0, 2);
    const answers = ['Acme wants 7 fields. Cut it down to 3 for Globex buyers.', 'Acme wants seven fields. Cut it down to 3 for Globex buyers.'];
    const persona = t.state.pick;
    t.state.pick = (req) => (req.role === 'worker' ? paraphraser(answers.shift()!) : persona(req));
    t.replies((_who, _recId, req) => (req.prompt.includes('Cut it down') ? { scores: { appeal: 2, adoption: 3, willingness_to_pay: 2, friction: 4 } } : undefined));
    const report = await runPanelFlips(t.deps, samples, { paraphrase: { provider: 'claude', model: 'haiku' } });
    expect(report.samples[0]).toMatchObject({ perturbation: 'paraphrase', perturbedFlip: ['appeal'], controlFlip: [] });
    expect(report.samples[1]).toMatchObject({ perturbation: 'reorder', fellBack: 'lost a number' });
    expect(t.runs()).toHaveLength(6);
  });

  it('a recommendation that rests on an upload makes every read upload-exposed; the default export leaves out what they logged', async () => {
    const t = await panelWorld();
    const internal = t.store.findings.insert({
      id: newId('fnd'), workspaceId: 'ws_a', runId: 'rrun_x', taskId: 'tsk_x', subject: 'Acme', claim: 'Internal: 7 fields lose a third of sign-ups.', criteria: {},
      evidence: [], status: 'verified', createdAt: new Date().toISOString(), uploadDerived: true,
    });
    t.store.recommendations.update('rec_1', { findingIds: [internal.id] });
    const samples = panelSamples(t.store, { sample: 6, seed: 's' }).filter((s) => s.rec.id === 'rec_1').slice(0, 1);
    expect(samples).toHaveLength(1);
    const before = new Set(t.store.agentRuns.list({ workspaceId: 'ws_a' }).map((r) => r.id));
    const persona = t.state.pick;
    t.state.pick = (req) => (req.role === 'worker' ? paraphraser('Acme wants 7 fields. Cut it down to 3 for Globex buyers.') : persona(req));
    // Each read restates the recommendation in a judgment call that cites nothing.
    t.replies((who, recId) => async (tools) => {
      await tools.call('log_decision', { what: `${who} read: Acme asks for 7 fields`, why: 'restated', confidence: 0.5 });
      await tools.call('submit_persona_feedback', answer(who, recId));
    });
    const report = await runPanelFlips(t.deps, samples, { paraphrase: { provider: 'claude', model: 'haiku' } });
    expect(report.samples[0]).toMatchObject({ perturbation: 'paraphrase' });
    const reads = t.store.agentRuns.list({ workspaceId: 'ws_a' }).filter((r) => !before.has(r.id) && r.role === 'persona');
    expect(reads).toHaveLength(3); // base, control, perturbed
    for (const r of reads) expect(runIsUploadExposed(t.store, r.id), r.id).toBe(true);
    const logged = reads.flatMap((r) => t.store.decisions.list({ agentRunId: r.id, kind: 'decision' })).filter((d) => (d.payload as { tool?: string }).tool === 'log_decision');
    expect(logged).toHaveLength(3);
    const all = exportTrainingData('ws_a', { store: t.store }, true);
    const standard = exportTrainingData('ws_a', { store: t.store });
    for (const d of logged) {
      expect(all).toContain(d.id);
      expect(standard).not.toContain(d.id);
    }
  });

  it('prices each run by its own role and model: what the paraphrase worker costs starts no persona read (council round 6, correctness/F19)', async () => {
    const t = await panelWorld();
    const samples = panelSamples(t.store, { sample: 1, seed: 's' });
    const persona = t.state.pick;
    t.state.pick = (req) => (req.role === 'worker' ? paraphraser('unused') : persona(req));
    const report = await runPanelFlips(t.deps, samples, {
      budgetUsd: 5, estimateUsd: (k) => (k.role === 'worker' ? 0.01 : undefined), paraphrase: { provider: 'claude', model: 'haiku' },
    });
    expect(t.runs()).toHaveLength(0);
    expect(report.stopped).toMatch(/no cost estimate for a persona run on /);
  });

  it('stops before a read that would pass the budget', async () => {
    const t = await panelWorld();
    const samples = panelSamples(t.store, { sample: 2, seed: 's' });
    const report = await runPanelFlips(t.deps, samples, { budgetUsd: 2.5, estimateUsd: 1 });
    // Fake runs have no cost, so the estimate holds: two reads fit, the third would not.
    expect(t.runs()).toHaveLength(2);
    expect(report.stopped).toMatch(/budget/);
    expect(report.incomplete).toBe(1);
    expect(report.scales.any!.n).toBe(0);
  });
});

describe('paraphraseSummary', () => {
  it('rejects a paraphrase that lost a number and one that gave no text', async () => {
    const t = await panelWorld();
    const rec = t.store.recommendations.get('rec_1')!;
    t.state.pick = () => paraphraser('Acme wants many fields. Cut it to 3 for Globex buyers.');
    expect(await paraphraseSummary(t.deps, rec, { provider: 'claude', model: 'haiku' })).toEqual({ fallback: 'lost a number' });
    t.state.pick = () => async () => undefined;
    expect(await paraphraseSummary(t.deps, rec, { provider: 'claude', model: 'haiku' })).toEqual({ fallback: 'no text' });
  });

  it('a recommendation that rests on an upload makes the paraphrase run upload-exposed; the default export leaves that run out', async () => {
    const t = await panelWorld();
    const internal = t.store.findings.insert({
      id: newId('fnd'), workspaceId: 'ws_a', runId: 'rrun_x', taskId: 'tsk_x', subject: 'Acme', claim: 'Internal: 7 fields lose a third of sign-ups.', criteria: {},
      evidence: [], status: 'verified', createdAt: new Date().toISOString(), uploadDerived: true,
    });
    t.store.recommendations.update('rec_1', { findingIds: [internal.id] });
    const rec = t.store.recommendations.get('rec_1')!;
    const runs: string[] = [];
    // Round 8 (correctness/F7): the paraphrase keeps every capitalised word, sentence openers included.
    t.state.pick = () => paraphraser('Acme wants 7 fields. Cut it down to 3 for Globex buyers.');
    expect(await paraphraseSummary(t.deps, rec, { provider: 'claude', model: 'haiku' }, (id) => void runs.push(id))).toHaveProperty('summary');
    expect(runIsUploadExposed(t.store, runs[0]!)).toBe(true);
    expect(exportTrainingData('ws_a', { store: t.store }, true)).toContain(runs[0]!);
    expect(exportTrainingData('ws_a', { store: t.store })).not.toContain(runs[0]!);

    // A recommendation that rests on no upload: its read is logged, and the run is not exposed.
    const clean = t.store.recommendations.get('rec_2')!;
    t.state.pick = () => paraphraser('Keep the monthly one. Offer a yearly plan.');
    await paraphraseSummary(t.deps, clean, { provider: 'claude', model: 'haiku' }, (id) => void runs.push(id));
    expect(knowledgeRepos(t.store).retrievalEvents.list({ agentRunId: runs[1]! }).flatMap((e) => e.resultIds.map((r) => r.id))).toEqual(['rec_2']);
    expect(runIsUploadExposed(t.store, runs[1]!)).toBe(false);
  });
});

describe('flows flip check', () => {
  it('re-runs the sittings with the flip seed and the own seed, and counts flips of the stored verdicts', async () => {
    const t = flowSetup(opened, (c) => void (c.flows = { maxFocusedComparisons: 0 }));
    const p = t.persona('smb');
    for (const n of ['Acme', 'Globex', 'Initech', 'Hooli']) t.flow(n);
    // This persona prefers the flow it was shown first: the order alone decides.
    t.state.pick = (req) => {
      if (req.role !== 'persona') return undefined;
      const shown = [...req.prompt.matchAll(/^### Flow (flw_\w+)/gm)].map((m) => m[1]!);
      const verdicts = pairsOf(req.prompt).map(([a, b]) => ({ ...firstWins('smb', a, b, false)!, winner: shown.indexOf(a) < shown.indexOf(b) ? 'a' : 'b' }));
      return async (tools) => void (await tools.call('submit_flow_verdicts', { flow_type: 'sign_up', verdicts }));
    };
    await runFlowRanking('ws_a', t.deps);
    const samples = flowSamples(t.store, { sample: 5, seed: 's' });
    expect(samples.map((s) => [s.persona.id, s.flowTypeId, s.stored.length])).toEqual([[p.id, t.typeId, 6]]);
    const before = t.personaRuns().length;

    const report = await runFlowFlips(t.deps, samples);
    expect(t.personaRuns().length - before).toBe(2); // one sitting per seed
    const [group] = report.groups;
    expect(group).toMatchObject({ personaId: p.id, flowTypeId: t.typeId, pairs: 6 });
    expect(group!.flip.control).toBe(0); // the own order again: every winner as stored
    expect(group!.flip.perturbed).toBeGreaterThan(0); // another order: the first-shown flow wins some other pairs
    expect(group!.softFlip).toMatchObject({ perturbed: 0, control: 0 });
    expect(report.flip).toEqual(group!.flip);
    expect(flipSeed(p)).toBe(`${p.id}#flip1`);
  });
});

describe('flows flip check: matched pairs', () => {
  it('round 8, privacy/F18: a persona whose seat cannot be started is reported by class, never by its slug or the seat text', async () => {
    const t = flowSetup(opened, (c) => void (c.flows = { maxFocusedComparisons: 0 }));
    t.persona('smbsecret');
    for (const n of ['Acme', 'Globex', 'Initech']) t.flow(n);
    t.answer(firstWins);
    await runFlowRanking('ws_a', t.deps);
    t.config.personaPanel = { seats: [OPENCODE] };
    const report = await runFlowFlips(t.deps, flowSamples(t.store, { sample: 5, seed: 's' }));
    expect(report.groups).toHaveLength(1);
    expect(report.groups[0]).toMatchObject({ personaId: 'per_smbsecret', unavailable: 'seat unavailable' });
    expect(JSON.stringify(report)).not.toContain('smbsecret segment');
    expect(JSON.stringify(report)).not.toMatch(/'smbsecret'|opencode|not enabled/);
  });

  it('compares only pairs judged in both arms; a pair the control left out is reported missing, not read as no flip', async () => {
    const t = flowSetup(opened, (c) => void (c.flows = { maxFocusedComparisons: 0 }));
    t.persona('smb');
    for (const n of ['Acme', 'Globex', 'Initech']) t.flow(n);
    /** A sitting that answers its first `n` pairs, each with `winner`. */
    const sitting = (req: AgentRequest, n: number, winner: 'a' | 'tie'): FakeScript => {
      const verdicts = pairsOf(req.prompt).slice(0, n).map(([a, b]) => ({ ...firstWins('smb', a, b, false)!, winner }));
      return async (tools) => void (await tools.call('submit_flow_verdicts', { flow_type: 'sign_up', verdicts }));
    };
    t.state.pick = (req) => (req.role === 'persona' ? sitting(req, 3, 'a') : undefined);
    await runFlowRanking('ws_a', t.deps);
    const samples = flowSamples(t.store, { sample: 5, seed: 's' });
    expect(samples[0]!.stored).toHaveLength(3);
    // The control sitting (run first) answers one pair; the perturbed one answers all three. Each answer is a tie: a soft flip.
    let sittings = 0;
    t.state.pick = (req) => (req.role === 'persona' ? sitting(req, ++sittings === 1 ? 1 : 3, 'tie') : undefined);
    const report = await runFlowFlips(t.deps, samples);
    expect(sittings).toBe(2);
    const [group] = report.groups;
    expect(group).toMatchObject({ pairs: 1, missing: 2 });
    expect(group!.softFlip).toEqual({ perturbed: 1, control: 1, difference: 0, n: 1 });
    expect(group!.flip.n).toBe(1);
    expect(report.softFlip).toEqual(group!.softFlip);
    expect(report.missing).toBe(2);
  });
});

describe('flows flip check: upload exposure', () => {
  it('a flow that rests on an upload makes every flip sitting that shows it upload-exposed (the sittings log their reads)', async () => {
    const t = flowSetup(opened, (c) => void (c.flows = { maxFocusedComparisons: 0 }));
    t.persona('smb');
    const flows = ['Acme', 'Globex', 'Initech'].map((n) => t.flow(n));
    t.answer(firstWins);
    await runFlowRanking('ws_a', t.deps);
    // A confirming walk that read an upload filled the expectations of one flow (migration 34).
    t.store.db.prepare('UPDATE flow_steps SET expected_upload_derived = 1 WHERE flow_id = ?').run(flows[0]!.id);
    const before = new Set(t.store.agentRuns.list({ workspaceId: 'ws_a' }).map((r) => r.id));
    await runFlowFlips(t.deps, flowSamples(t.store, { sample: 5, seed: 's' }));
    const sittings = t.store.agentRuns.list({ workspaceId: 'ws_a' }).filter((r) => !before.has(r.id) && r.role === 'persona');
    expect(sittings).toHaveLength(2); // one sitting per seed
    for (const r of sittings) expect(runIsUploadExposed(t.store, r.id), r.id).toBe(true);
  });
});

describe('flip-check (the script)', () => {
  /** A live data directory whose personas reacted to two recommendations, closed. */
  async function liveData() {
    const live: Store[] = [];
    const t = await panelFixture(live);
    t.edit('rec_1', 'Acme asks for 7 fields. Cut it to 3 for Globex buyers.');
    await runPersonaPanel('ws_a', t.deps);
    t.store.close();
    return { dir: t.dir };
  }
  /** Persona runs answer as the panel fixture's do. */
  const personaAnswers = (req: AgentRequest): FakeScript | undefined => {
    if (req.role !== 'persona') return undefined;
    const recId = /Recommendation id: (\S+)/.exec(req.prompt)![1]!;
    return async (tools) => void (await tools.call('submit_persona_feedback', answer('who', recId)));
  };

  it('without --real prints the plan and runs nothing, in both modes; the live directory is unchanged', async () => {
    const live = await liveData();
    const before = snapshot(live.dir);
    const t = testIo(opened, personaAnswers, { extraHandlers: (d) => marketToolHandlers({ dataDir: d.config.dataDir }) });
    expect(await main(['panel', '--data', live.dir, '--sample', '4'], t.io)).toBe(0);
    expect(t.text()).toContain('Plan: 4 reactions, paraphrased by claude/haiku, 16 agent runs');
    expect(await main(['flows', '--data', live.dir], t.io)).toBe(0);
    expect(t.text()).toContain('Plan: 0 (flow type, persona) samples, 0 agent runs');
    expect(t.text().match(/Nothing was run\. Add --real to run it\./g)).toHaveLength(2);
    expect(t.opens).toEqual([{ serve: false }, { serve: false }]);
    expect(t.requests).toHaveLength(0);
    expect(snapshot(live.dir)).toEqual(before);
  });

  it('panel --real reorders, reads three times per sample on the copy and prints the rates and the usage', async () => {
    const live = await liveData();
    const before = snapshot(live.dir);
    const t = testIo(opened, personaAnswers, { extraHandlers: (d) => marketToolHandlers({ dataDir: d.config.dataDir }) });
    expect(await main(['panel', '--data', live.dir, '--sample', '2', '--paraphrase', 'reorder', '--real'], t.io)).toBe(0);
    expect(t.opens).toEqual([{ serve: true }]);
    expect(t.requests.filter((r) => r.role === 'persona')).toHaveLength(6);
    expect(t.text()).toMatch(/^any\s+0%\s+0%\s+0%\s+2$/m);
    expect(t.text()).toMatch(/Usage on the copy: 6 runs/);
    expect(snapshot(live.dir)).toEqual(before);
  });

  it('--json writes the report outside the live directory and is refused inside it before anything runs (council round 6, test-value/F32)', async () => {
    const live = await liveData();
    const before = snapshot(live.dir);
    const outside = mkdtempSync(join(tmpdir(), 'bif-flip-report-'));
    const t = testIo(opened, personaAnswers, { extraHandlers: (d) => marketToolHandlers({ dataDir: d.config.dataDir }) });
    const json = join(outside, 'flips.json');
    expect(await main(['panel', '--data', live.dir, '--sample', '1', '--paraphrase', 'reorder', '--real', '--json', json], t.io)).toBe(0);
    const written = JSON.parse(readFileSync(json, 'utf8')) as { samples: unknown[]; scales: Record<string, unknown> };
    expect(written.samples).toHaveLength(1);
    expect(written.scales.any).toBeDefined();
    expect(readdirSync(outside)).toEqual(['flips.json']);

    // Inside the live directory, and through a name in it that links outside: refused, nothing opened or run.
    const opens = t.opens.length;
    const runs = t.requests.length;
    for (const path of [join(live.dir, 'flips.json'), join(live.dir, 'artifacts', 'flips.json')]) {
      expect(await main(['panel', '--data', live.dir, '--real', '--json', path], t.io)).toBe(1);
    }
    expect(t.errors.join('\n')).toMatch(/live data directory/);
    expect(t.opens).toHaveLength(opens);
    expect(t.requests).toHaveLength(runs);
    expect(snapshot(live.dir)).toEqual(before);
    rmSync(outside, { recursive: true, force: true });
  });

  it('round 8, privacy/F18: a paraphrase that fell back is reported by its reason class, never by the tokens it lost or added', async () => {
    const live: Store[] = [];
    const w = await panelFixture(live);
    w.edit('rec_1', 'Acme asks for 7413 fields. Cut it to 3 for Globex buyers.');
    w.edit('rec_2', 'Acme asks for 7413 fields. Cut it to 3 for Globex buyers.');
    await runPersonaPanel('ws_a', w.deps);
    w.store.close();
    const outside = mkdtempSync(join(tmpdir(), 'bif-flip-report-'));
    const json = join(outside, 'flips.json');
    const pick = (req: AgentRequest) => (req.role === 'worker' ? paraphraser('Acme asks for many fields. Cut it to 3 for Zorblax buyers.') : personaAnswers(req));
    const t = testIo(opened, pick, { extraHandlers: (d) => marketToolHandlers({ dataDir: d.config.dataDir }) });
    expect(await main(['panel', '--data', w.dir, '--sample', '2', '--real', '--json', json], t.io)).toBe(0);
    const written = readFileSync(json, 'utf8');
    const report = JSON.parse(written) as { samples: Array<{ fellBack?: string }> };
    expect(report.samples.map((x) => x.fellBack)).toEqual(['lost a number, lost a capitalised word, added a capitalised word', 'lost a number, lost a capitalised word, added a capitalised word']);
    expect(t.text()).toContain('(lost a number, lost a capitalised word, added a capitalised word)');
    for (const out of [t.text(), written]) for (const token of ['7413', 'Globex', 'Zorblax']) expect(out).not.toContain(token);
    rmSync(outside, { recursive: true, force: true });
  });

  it('refuses an unknown mode and --paraphrase in the flows mode', async () => {
    const t = testIo(opened, () => undefined);
    expect(await main(['stakeholders', '--data', '/nowhere'], t.io)).toBe(1);
    expect(await main(['flows', '--data', '/nowhere', '--paraphrase', 'model'], t.io)).toBe(1);
    expect(t.errors.join('\n')).toMatch(/for the panel mode/);
    expect(t.opens).toHaveLength(0);
  });
});
