/**
 * Prompt-change replay with planted defects (`freeze --with-plants`; review signals integration): a plant
 * with a `caught` or `missed` verdict is a should-fail case with its `plantId`, replayed on the planted task
 * through the plant's overlay, in the prompt and in `expand`. With `--old stored` the plant's verdict is the
 * `old` one. Fake agents only.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { main } from '../../../scripts/replay-prompt.js';
import { replayPlan, runReplay } from '../../../scripts/devchecks/replay.js';
import { freezeSettled, type SettledCase } from '../../../scripts/devchecks/settled.js';
import type { FakeScript } from '../../../src/core/harness/adapter.js';
import { runPlantBatch } from '../../../src/core/learning/plants/run.js';
import { listPlants } from '../../../src/core/learning/plants/store.js';
import { recordRetrieval } from '../../../src/core/knowledge/retrievalLog.js';
import { runTags } from '../../../src/core/learning/runTags.js';
import type { AgentRequest } from '../../../src/core/research/deps.js';
import type { Store } from '../../../src/core/store/db.js';
import { review } from '../../core/helpers/research.js';
import { plantWorld } from '../../core/plants/fixture.js';
import { snapshot, testIo } from './helpers.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

const CLAIMS = ['Acme Pro costs $10 a month for small teams.', 'Acme opened 14 offices across Europe during 2025.', 'Acme support answers tickets within 36 hours on weekdays.'];
/** A plant's finding claim as stored, and as its replay reads it. */
const claims = (w: { store: Store }, p: { itemId: string; before: string; after: string }) => {
  const stored = w.store.findings.get(p.itemId)!.claim;
  return { stored, planted: stored.replace(p.before, p.after) };
};
const STRICT = 'STRICT-CANDIDATE: fail any figure without a source.';
const findingIn = (req: AgentRequest) => /^- \[(fnd_[0-9A-Z]{26})\]/m.exec(req.prompt)![1]!;
const fail = (req: AgentRequest): FakeScript => async (t) => {
  await t.call('submit_review', { score: 2, issues: [{ class: 'blocking', description: 'the price is wrong', where: [findingIn(req)] }], summary: 's' });
};

/** A tree with two finding plants: one caught, one missed, and one plant that ends `invalid` (no review). */
async function plantedTree() {
  const w = plantWorld(opened);
  // Three unrelated claims (similar ones would confirm one fact).
  const tasks = [];
  for (const claim of CLAIMS) tasks.push(await w.findingTask(w.root.id, claim));
  const batch = () => runPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
  w.state.plant = fail;
  const [caught] = await batch();
  w.state.plant = () => review(9);
  const [missed] = await batch();
  w.state.plant = () => async () => undefined;
  const [invalid] = await batch();
  expect([caught!.verdict, missed!.verdict, invalid!.verdict]).toEqual(['caught', 'missed', 'invalid']);
  return { w, tasks, caught: caught!, missed: missed! };
}

describe('freeze --with-plants', () => {
  it('adds a should-fail case per caught or missed plant, with its plant id; without the flag there is none', async () => {
    const { w, caught, missed } = await plantedTree();
    expect(freezeSettled(w.store, { workspaceId: w.root.id }).filter((c) => c.plantId)).toEqual([]);
    const cases = freezeSettled(w.store, { workspaceId: w.root.id, withPlants: true }).filter((c) => c.plantId);
    const reviews = (id: string) => listPlants(w.store, { rootWorkspaceId: w.root.id }).find((p) => p.id === id)!.reviews.map((r) => r.id);
    expect(cases).toEqual([
      { taskId: caught.taskId, workspaceId: caught.workspaceId, round: caught.round, expected: 'fail', why: [caught.id, ...reviews(caught.id)], plantId: caught.id },
      { taskId: missed.taskId, workspaceId: missed.workspaceId, round: missed.round, expected: 'fail', why: [missed.id, ...reviews(missed.id)], plantId: missed.id },
    ]);
    // Another tree's plants are not its cases.
    expect(freezeSettled(w.store, { workspaceId: w.other.id, withPlants: true })).toEqual([]);
  });
});

describe('runReplay of plant cases', () => {
  it('replays through the overlay in the prompt and in expand; the runs carry the plant id; fixed and broken name the plant', async () => {
    const { w, caught, missed } = await plantedTree();
    const cases = freezeSettled(w.store, { workspaceId: w.root.id, withPlants: true }).filter((c) => c.plantId);
    const expanded: string[] = [];
    // A replay run reads the planted finding with expand, then passes unless the candidate is in its prompt.
    w.state.plant = (req) => async (t) => {
      expanded.push(JSON.stringify(await t.call('expand', { id: findingIn(req) })));
      if (req.systemPrompt.includes(STRICT)) await fail(req)(t);
      else await review(9)(t);
    };
    const before = w.requests.length;
    const report = await runReplay(w.deps, cases, { kind: 'append', text: STRICT });

    expect(report.arms.old).toMatchObject({ runs: 2, disagree: 2, shouldFail: { disagree: 2 } });
    expect(report.arms.new).toMatchObject({ runs: 2, agree: 2, shouldFail: { agree: 2 } });
    expect(report.fixed).toEqual([caught.id, missed.id]);
    const replays = w.requests.slice(before);
    expect(replays).toHaveLength(4);
    expect(expanded).toHaveLength(4);
    for (const [i, p] of [caught, caught, missed, missed].entries()) {
      const c = claims(w, p);
      expect(c.planted).not.toBe(c.stored);
      expect(replays[i]!.prompt).toContain(c.planted);
      // (The fixture's brief names the claim to save on a `CLAIM=` line: that is the task's brief, not its output.)
      expect(replays[i]!.prompt.replace(/^CLAIM=.*$/m, '')).not.toContain(c.stored);
      expect(expanded[i]).toContain(JSON.stringify(c.planted).slice(1, -1));
      expect(expanded[i]).not.toContain(JSON.stringify(c.stored).slice(1, -1));
    }
    const plantRunIds = new Set(listPlants(w.store, { rootWorkspaceId: w.root.id }).flatMap((p) => p.reviews.map((v) => v.runId)));
    const replayRuns = w.store.agentRuns.list({ role: 'reviewer' }).filter((x) => runTags(w.store, x.id)?.auditId && !plantRunIds.has(x.id));
    expect(replayRuns.map((r) => runTags(w.store, r.id)!.auditId).sort()).toEqual([caught.id, caught.id, missed.id, missed.id].sort());
    // The stored findings were never changed.
    for (const p of [caught, missed]) expect(CLAIMS).toContain(w.store.findings.get(p.itemId)!.claim);
  });

  it('with oldStored the old verdict is the plant verdict: caught fails, missed passes', async () => {
    const { w, caught, missed } = await plantedTree();
    const cases = freezeSettled(w.store, { workspaceId: w.root.id, withPlants: true }).filter((c) => c.plantId);
    w.state.plant = (req) => (req.systemPrompt.includes(STRICT) ? fail(req) : review(9));
    const report = await runReplay(w.deps, cases, { kind: 'append', text: STRICT }, { oldStored: true });
    expect(report.cases.map((c) => [c.plantId, c.old, c.new])).toEqual([[caught.id, 'fail', 'fail'], [missed.id, 'pass', 'fail']]);
    expect(report.fixed).toEqual([missed.id]);
    expect(report.unchanged).toBe(1);
  });
});

/**
 * Council round 11, correctness/F23 = privacy/F19: a plant case is replayed only while its plant is still eligible
 * (`plantStillEligible`, the overlay included), checked before both arms; an ineligible case is skipped with a class
 * of reason only, runs nothing and counts nowhere.
 */
describe('round 11: runReplay gates each plant case', () => {
  it('a plant whose task became upload-exposed since: skipped with a class-only reason, no run, counted nowhere; the other case runs', async () => {
    const { w, caught, missed } = await plantedTree();
    const cases = freezeSettled(w.store, { workspaceId: w.root.id, withPlants: true }).filter((c) => c.plantId);
    // The caught plant's task is classified upload-exposed since: a run of it read what an upload turns out to be.
    const memo = w.artifacts.save({ workspaceId: w.root.id, kind: 'text', mime: 'text/plain', bytes: 'a memo the task read' });
    recordRetrieval({ store: w.store }, { workspaceId: w.root.id, agentRunId: w.store.agentRuns.list({ taskId: caught.taskId, role: 'worker' })[0]!.id, taskId: caught.taskId, role: 'worker' }, {
      tool: 'read_artifact', query: memo.id, scope: 'node', results: [{ id: memo.id, kind: 'artifact' }], pieces: [], tokensReturned: 10, latencyMs: 1, uploadDerived: false,
    });
    w.store.artifacts.update(memo.id, { uploadDerived: true });
    w.state.plant = (req) => (req.systemPrompt.includes(STRICT) ? fail(req) : review(9));
    const before = w.requests.length;
    expect(replayPlan(w.deps, cases, { kind: 'append', text: STRICT })).toMatchObject({ cases: 1, runs: 2, skipped: [{ id: caught.id, reason: expect.stringMatching(/no longer a plant candidate/) }] });
    const report = await runReplay(w.deps, cases, { kind: 'append', text: STRICT });
    const replays = w.requests.slice(before);
    expect(replays).toHaveLength(2);
    for (const r of replays) expect(r.prompt).toContain(claims(w, missed).planted);
    expect(report.cases.map((c) => [c.plantId, c.old, c.new, c.skipped])).toEqual([
      [caught.id, undefined, undefined, expect.stringMatching(/^the planted output is no longer a plant candidate: the task is upload-derived or exposed, or withheld$/)],
      [missed.id, 'pass', 'fail', undefined],
    ]);
    expect(report.arms.old.runs + report.arms.new.runs).toBe(2);
    expect(report.arms.old).toMatchObject({ agree: 0, disagree: 1, invalid: 0 });
    expect(report.fixed).toEqual([missed.id]);
    expect(report.unchanged).toBe(0);
  });
});

/**
 * Council round 12, correctness/F23: the gate is asked again when each run of a case has its worker slot (`mayStart`),
 * so something that happens while the old arm runs (the task classified upload-exposed) keeps the new arm from
 * starting with the overlay. Then the whole case is skipped for both arms, with a class-only reason, and counts nowhere.
 */
describe('round 12: runReplay gates each arm of a plant case', () => {
  it('the probe: the task becomes upload-exposed while the old arm runs; the new arm never starts and the case is skipped', async () => {
    const { w, caught, missed } = await plantedTree();
    const cases = freezeSettled(w.store, { workspaceId: w.root.id, withPlants: true }).filter((c) => c.plantId);
    const classify = () => {
      const memo = w.artifacts.save({ workspaceId: w.root.id, kind: 'text', mime: 'text/plain', bytes: 'a memo the task read' });
      recordRetrieval({ store: w.store }, { workspaceId: w.root.id, agentRunId: w.store.agentRuns.list({ taskId: caught.taskId, role: 'worker' })[0]!.id, taskId: caught.taskId, role: 'worker' }, {
        tool: 'read_artifact', query: memo.id, scope: 'node', results: [{ id: memo.id, kind: 'artifact' }], pieces: [], tokensReturned: 10, latencyMs: 1, uploadDerived: false,
      });
      w.store.artifacts.update(memo.id, { uploadDerived: true });
    };
    const planted = claims(w, caught).planted;
    // The old arm's review of the caught plant ends with its task classified upload-exposed.
    w.state.plant = (req) => async (t) => {
      if (req.systemPrompt.includes(STRICT)) return fail(req)(t);
      await review(9)(t);
      if (req.prompt.includes(planted)) classify();
    };
    const plantRuns = new Set(w.store.agentRuns.list({ role: 'reviewer' }).map((r) => r.id));
    const report = await runReplay(w.deps, cases, { kind: 'append', text: STRICT });
    // Runs that started (the fake picks a script for a request before its start is gated): the caught case's old arm,
    // then the missed case's two arms. No new-arm run with the caught plant's overlay.
    const started = w.store.agentRuns.list({ role: 'reviewer' }).filter((r) => !plantRuns.has(r.id)).map((r) => runTags(w.store, r.id)!.auditId);
    expect(started).toEqual([caught.id, missed.id, missed.id]);
    expect(report.cases.map((c) => [c.plantId, c.old, c.new, c.skipped])).toEqual([
      [caught.id, undefined, undefined, expect.stringMatching(/^the planted output is no longer a plant candidate: the task is upload-derived or exposed, or withheld$/)],
      [missed.id, 'pass', 'fail', undefined],
    ]);
    // Counted nowhere: only the missed case's verdicts are in the tallies (the old arm's run of the caught case was spent).
    expect(report.arms.old).toMatchObject({ runs: 2, agree: 0, disagree: 1, invalid: 0, shouldFail: { agree: 0, disagree: 1, invalid: 0 } });
    expect(report.arms.new).toMatchObject({ runs: 1, agree: 1, disagree: 0, invalid: 0 });
    expect(report.fixed).toEqual([missed.id]);
    expect(report.unchanged).toBe(0);
  });
});

describe('replay-prompt freeze --with-plants (the script)', () => {
  it('writes the plant cases to the manifest and says how many; the live directory is unchanged', async () => {
    const { w, caught, missed } = await plantedTree();
    const dir = w.dir;
    w.store.close();
    opened.splice(opened.indexOf(w.store), 1);
    const before = snapshot(dir);
    const out = join(mkdtempSync(join(tmpdir(), 'bif-replay-plants-')), 'cases.json');
    const t = testIo(opened, () => undefined);
    expect(await main(['freeze', '--data', dir, '--with-plants', '--out', out], t.io)).toBe(0);
    const manifest = JSON.parse(readFileSync(out, 'utf8')) as { cases: SettledCase[] };
    expect(manifest.cases.filter((c) => c.plantId).map((c) => c.plantId)).toEqual([caught.id, missed.id]);
    expect(t.text()).toContain('2 of them planted defects (should fail).');
    expect(snapshot(dir)).toEqual(before);
  });
});
