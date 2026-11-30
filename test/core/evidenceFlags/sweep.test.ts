import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultConfig, type BifConfig } from '../../../src/core/config/schema.js';
import { flowRepos } from '../../../src/core/flows/repos.js';
import { listFlags } from '../../../src/core/evidenceFlags/store.js';
import { sweepEvidenceFlags } from '../../../src/core/evidenceFlags/sweep.js';
import { addObservation, retractFactByUser } from '../../../src/core/knowledge/facts.js';
import { learningRepos } from '../../../src/core/learning/store.js';
import { openStore, type Store } from '../../../src/core/store/db.js';
import { knowledgeRepos } from '../../../src/core/store/repos.js';
import {
  artifact, competitor, DAY_MS, finding, flow, hypothesis, persona, recommendation, replaceFinding, saveDecision, task, tree, whatChanged,
} from './fixtures.js';

let store: Store;
let config: BifConfig;
beforeEach(() => {
  store = openStore(':memory:');
  config = structuredClone(defaultConfig);
});
afterEach(() => store.close());

const sweep = (root: string, now?: Date) => sweepEvidenceFlags(store, config, root, now);

describe('sweepEvidenceFlags: causes', () => {
  it('flags a recommendation once when a fact it cites is replaced, with the chain, the action and an outcome on its save decision', () => {
    const { root, child } = tree(store);
    const f = finding(store, child);
    const rec = recommendation(store, child, [f.id]);
    expect(sweep(root).created).toEqual([]);
    const g = replaceFinding(store, f);

    const { created } = sweep(root);
    expect(created).toHaveLength(1);
    const flag = created[0]!;
    expect(flag).toMatchObject({
      rootWorkspaceId: root, workspaceId: child, itemType: 'recommendation', itemId: rec.id, citedId: f.id, cause: 'fact_replaced',
      causeKey: g.id, replacementId: g.id, action: 'resynthesize', status: 'open', uploadDerived: false,
    });
    expect(flag.chain).toEqual([
      { kind: 'finding', id: f.id, change: 'replaced_by', ref: g.id, at: expect.any(String), by: 'run_replacer' },
      { kind: 'recommendation', id: rec.id, change: 'cites' },
    ]);
    const outcome = learningRepos(store).decisionOutcomes.get(flag.outcomeId!)!;
    expect(outcome).toMatchObject({ outcome: 'evidence_changed', label: 'stale', source: 'evidence_flag', sourceKey: flag.id, targetType: 'recommendation', targetId: rec.id });

    // Idempotent: a second sweep adds nothing, and nothing is written twice.
    expect(sweep(root)).toEqual({ created: [], closed: [] });
    expect(listFlags(store, { rootWorkspaceId: root })).toHaveLength(1);
    expect(learningRepos(store).decisionOutcomes.list({ source: 'evidence_flag' })).toHaveLength(1);
  });

  it('flags a citer of a retracted fact, keyed by the retracting observation, and names the user who retracted it', () => {
    const { root } = tree(store);
    const f = finding(store, root);
    const rec = recommendation(store, root, [f.id]);
    retractFactByUser(store, f.id, { actor: 'armando' });
    const [flag] = sweep(root).created;
    const obs = knowledgeRepos(store).factObservations.list({ findingId: f.id, kind: 'retract' })[0]!;
    expect(flag).toMatchObject({ itemId: rec.id, cause: 'fact_retracted', causeKey: obs.id, action: 'resynthesize' });
    expect(flag!.chain[0]).toMatchObject({ kind: 'finding', id: f.id, change: 'retracted', ref: obs.id, by: 'armando' });
  });

  it('flags a citer of a fact past its TTL with the re-check action, and closes the flag once the fact is confirmed again', () => {
    const { root } = tree(store);
    const old = new Date(Date.now() - 10 * DAY_MS).toISOString();
    const f = finding(store, root, { ttlDays: 3, createdAt: old });
    const rec = recommendation(store, root, [f.id]);
    const [flag] = sweep(root).created;
    expect(flag).toMatchObject({ itemId: rec.id, cause: 'fact_stale', action: 'recheck_fact', citedId: f.id });
    const stale = learningRepos(store).decisionOutcomes.list({ outcome: 'stale', subjectId: f.id })[0]!;
    expect(flag!.causeKey).toBe(stale.id);
    expect(flag!.chain[0]).toMatchObject({ kind: 'finding', id: f.id, change: 'stale_since', ref: stale.id, at: old });

    store.findings.update(f.id, { lastConfirmedAt: new Date().toISOString() });
    const { closed } = sweep(root);
    expect(closed.map((c) => c.id)).toEqual([flag!.id]);
    expect(listFlags(store, { rootWorkspaceId: root })[0]).toMatchObject({ status: 'obsolete' });
  });

  it('flags a citer of a current fact whose cited screenshot "what changed" found captured again with other bytes, unless the run observed the fact', () => {
    const { root, child } = tree(store);
    const a = artifact(store, child);
    const b = artifact(store, child);
    const f = finding(store, child, { evidence: [a.id] });
    const rec = recommendation(store, child, [f.id]);
    const d = whatChanged(store, child, [{ prev: a.id, next: b.id }]);
    const [flag] = sweep(root).created;
    expect(flag).toMatchObject({ itemId: rec.id, citedId: f.id, cause: 'fact_screenshot_changed', causeKey: `${d.id}:${b.id}`, replacementId: b.id, action: 'recheck_fact' });
    expect(flag!.chain).toEqual([
      { kind: 'artifact', id: a.id, change: 'new_capture', ref: b.id, at: d.createdAt, by: 'sch_weekly' },
      { kind: 'finding', id: f.id, change: 'cites' },
      { kind: 'recommendation', id: rec.id, change: 'cites' },
    ]);

    // The next run confirmed the second fact: its lineage was observed, so the new capture is no news.
    const f2 = finding(store, child, { evidence: [a.id] });
    recommendation(store, child, [f2.id]);
    addObservation(store, { workspaceId: child, finding: f2, kind: 'confirm', status: 'applied', appliedAt: new Date().toISOString(), evidence: [b.id] });
    store.db.prepare('UPDATE fact_observations SET run_id = ? WHERE finding_id = ?').run('rrun_next', f2.id);
    expect(sweep(root).created).toEqual([]);
  });

  it('round 15, correctness/F2: two facts share a screenshot, the scheduler\'s run confirmed one; a second identical sweep adds nothing', () => {
    const { root, child } = tree(store);
    const a = artifact(store, child);
    const b = artifact(store, child);
    const confirmed = finding(store, child, { evidence: [a.id] });
    const unconfirmed = finding(store, child, { evidence: [a.id] });
    const rec = recommendation(store, child, [confirmed.id, unconfirmed.id]);
    addObservation(store, { workspaceId: child, finding: confirmed, kind: 'confirm', status: 'applied', appliedAt: new Date().toISOString(), evidence: [b.id] });
    store.db.prepare('UPDATE fact_observations SET run_id = ? WHERE finding_id = ?').run('rrun_next', confirmed.id);
    whatChanged(store, child, [{ prev: a.id, next: b.id }]);
    expect(sweep(root).created.map((f) => [f.itemId, f.citedId])).toEqual([[rec.id, unconfirmed.id]]);
    expect(sweep(root)).toEqual({ created: [], closed: [] });
    expect(listFlags(store, { itemId: rec.id }).map((f) => f.citedId)).toEqual([unconfirmed.id]);
  });

  it('round 15, correctness/F2: an earlier flag keeps its capture\'s run, so the run\'s observation applied later closes it as a fresh sweep would', () => {
    const { root, child } = tree(store);
    const a = artifact(store, child);
    const b = artifact(store, child);
    const f = finding(store, child, { evidence: [a.id] });
    const rec = recommendation(store, child, [f.id]);
    whatChanged(store, child, [{ prev: a.id, next: b.id }]);
    const [flag] = sweep(root).created;
    expect(flag).toMatchObject({ itemId: rec.id, citedId: f.id, status: 'open' });
    addObservation(store, { workspaceId: child, finding: f, kind: 'confirm', status: 'applied', appliedAt: new Date().toISOString(), evidence: [b.id] });
    store.db.prepare('UPDATE fact_observations SET run_id = ? WHERE finding_id = ?').run('rrun_next', f.id);
    expect(sweep(root).closed.map((x) => x.id)).toEqual([flag!.id]);
    expect(sweep(root)).toEqual({ created: [], closed: [] });
  });

  it('flags the direct citers of a changed screenshot: a competitor, a persona, a hypothesis (re-synthesize) and a flow (walk again)', () => {
    const { root, child } = tree(store);
    const a = artifact(store, child);
    const b = artifact(store, child);
    const c = competitor(store, child, [a.id]);
    const p = persona(store, child, [a.id]);
    const h = hypothesis(store, child, [a.id]);
    const fl = flow(store, child, root, [a.id]);
    const d = whatChanged(store, root, [{ prev: a.id, next: b.id }]);
    const created = sweep(root).created;
    expect(created.map((x) => [x.itemType, x.itemId, x.cause, x.action, x.citedId, x.causeKey]).sort()).toEqual(
      [
        ['competitor', c.id, 'screenshot_changed', 'resynthesize', a.id, `${d.id}:${b.id}`],
        ['flow', fl.id, 'screenshot_changed', 'rewalk', a.id, `${d.id}:${b.id}`],
        ['hypothesis', h.id, 'screenshot_changed', 'resynthesize', a.id, `${d.id}:${b.id}`],
        ['persona', p.id, 'screenshot_changed', 'resynthesize', a.id, `${d.id}:${b.id}`],
      ].sort(),
    );
    expect(created.find((x) => x.itemType === 'persona')).toMatchObject({ itemVersion: 1 });
    expect(created.find((x) => x.itemType === 'flow')).toMatchObject({ itemVersion: 1 });
    expect(created.find((x) => x.itemType === 'flow')!.chain).toEqual([
      { kind: 'artifact', id: a.id, change: 'new_capture', ref: b.id, at: d.createdAt, by: 'sch_weekly' },
      { kind: 'flow', id: fl.id, change: 'cites' },
    ]);
    // Fact causes for the finding ids a hypothesis or persona cites.
    const f = finding(store, child);
    const h2 = hypothesis(store, child, [f.id]);
    replaceFinding(store, f);
    expect(sweep(root).created.map((x) => [x.itemId, x.cause])).toEqual([[h2.id, 'fact_replaced']]);
  });

  it('flags a flow whose confirming re-walk took a screenshot of the same step with other bytes', () => {
    const { root } = tree(store);
    const a1 = artifact(store, root);
    const a2 = artifact(store, root);
    const fl = flow(store, root, root, [a1.id, a2.id]);
    const c2 = artifact(store, root);
    // A confirming walk with the same steps: step 1's screenshot is the same bytes (same artifact), step 2's differs.
    const d = saveDecision(store, root, { tool: 'save_flow', flowId: fl.id, stepsHash: fl.stepsHash, result: { relation: 'confirmed' } }, [fl.id, a1.id, c2.id]);
    const [flag] = sweep(root).created;
    expect(flag).toMatchObject({ itemType: 'flow', itemId: fl.id, citedId: a2.id, cause: 'screenshot_changed', causeKey: `${d.id}:${c2.id}`, action: 'rewalk' });
    expect(flag!.chain[0]).toMatchObject({ kind: 'artifact', id: a2.id, change: 'new_capture', ref: c2.id, by: d.agentRunId });
    expect(sweep(root).created).toEqual([]);
  });

  it('a record from before stepArtifacts with one screenshot per step pairs by step order, also when two steps cite one screenshot (council round 5, correctness/F2)', () => {
    const { root } = tree(store);
    const a = artifact(store, root);
    const z = artifact(store, root);
    // Steps 1 and 2 cite one screenshot, step 3 another: three steps, two distinct screenshots.
    const fl = flow(store, root, root, [a.id, a.id, z.id]);
    // The re-walk took step 1 as it was, step 2 again with other bytes, step 3 as it was: three refs, step order.
    const b2 = artifact(store, root);
    const d = saveDecision(store, root, { tool: 'save_flow', flowId: fl.id, stepsHash: fl.stepsHash, result: { relation: 'confirmed' } }, [fl.id, a.id, b2.id, z.id]);
    const created = sweep(root).created;
    expect(created.map((x) => [x.citedId, x.causeKey])).toEqual([[a.id, `${d.id}:${b2.id}`]]);
    expect(sweep(root).created).toEqual([]);
  });

  /** A confirming `save_flow` record of `fl` with these step screenshots (by seq), from a run of a task with `status` (none: no task). */
  const rewalk = (fl: { id: string; stepsHash: string }, root: string, shots: string[], status?: 'verified' | 'unverified') => {
    const d = saveDecision(store, root, {
      tool: 'save_flow', flowId: fl.id, stepsHash: fl.stepsHash, result: { relation: 'confirmed' }, stepArtifacts: shots.map((artifactId, i) => ({ seq: i + 1, artifactId })),
    }, [fl.id, ...shots]);
    if (status) {
      const t = task(store, root, { phase: 'deep_dives', type: 'flow_walkthrough', status });
      store.agentRuns.insert({ id: d.agentRunId, workspaceId: root, taskId: t.id, role: 'worker', model: t.model, token: d.agentRunId, status: 'done', startedAt: new Date().toISOString() });
    }
    return d;
  };

  it('a re-walk that confirms with the capture an earlier re-walk already flagged raises no new flag; a capture that differs again does', () => {
    const { root } = tree(store);
    const a = artifact(store, root);
    const fl = flow(store, root, root, [a.id]);
    const b = artifact(store, root, { sha256: 'bytes-b' });
    const d1 = rewalk(fl, root, [b.id], 'verified');
    expect(sweep(root).created.map((x) => x.causeKey)).toEqual([`${d1.id}:${b.id}`]);
    // The flag's "Walk again": the page still looks like b (the same bytes save as the same artifact).
    rewalk(fl, root, [b.id], 'verified');
    expect(sweep(root).created).toEqual([]);
    // A later re-walk finds the page changed once more.
    const c = artifact(store, root, { sha256: 'bytes-c' });
    const d3 = rewalk(fl, root, [c.id], 'verified');
    expect(sweep(root).created.map((x) => [x.citedId, x.causeKey, x.replacementId])).toEqual([[a.id, `${d3.id}:${c.id}`, c.id]]);
  });

  it('a re-walk flags only a screenshot with other bytes: not the same bytes under another id, not a non-screenshot, not from a task that did not verify', () => {
    const { root, child } = tree(store);
    const shot = artifact(store, root, { sha256: 'bytes-a' });
    const page = artifact(store, root, { kind: 'text', mime: 'text/plain' });
    const fl = flow(store, root, root, [shot.id, page.id]);
    const sameBytes = artifact(store, child, { sha256: 'bytes-a' }); // a re-walk from the child node: same bytes, another artifact
    const otherPage = artifact(store, root, { kind: 'text', mime: 'text/plain' });
    rewalk(fl, root, [sameBytes.id, otherPage.id]);
    expect(sweep(root).created).toEqual([]);
    const changed = artifact(store, root, { sha256: 'bytes-changed' });
    rewalk(fl, root, [changed.id, page.id], 'unverified');
    expect(sweep(root).created).toEqual([]);
    const d = rewalk(fl, root, [changed.id, page.id], 'verified');
    expect(sweep(root).created.map((x) => [x.citedId, x.causeKey])).toEqual([[shot.id, `${d.id}:${changed.id}`]]);
  });

  it('marks a flag upload-derived when a link of its chain is', () => {
    const { root } = tree(store);
    const a = artifact(store, root, { kind: 'upload', uploadDerived: true });
    const b = artifact(store, root);
    competitor(store, root, [a.id]);
    whatChanged(store, root, [{ prev: a.id, next: b.id }]);
    expect(sweep(root).created[0]).toMatchObject({ uploadDerived: true });
  });
});

describe('sweepEvidenceFlags: upload-derived links', () => {
  it('a cited fact that is upload-derived makes the flag upload-derived', () => {
    const { root } = tree(store);
    const f = finding(store, root, { uploadDerived: true });
    recommendation(store, root, [f.id]);
    replaceFinding(store, f);
    expect(sweep(root).created[0]).toMatchObject({ cause: 'fact_replaced', uploadDerived: true });
  });

  it('a replacing fact that is upload-derived makes the flag upload-derived (its text is the chain\'s "replaced by")', () => {
    const { root } = tree(store);
    const f = finding(store, root);
    recommendation(store, root, [f.id]);
    const g = replaceFinding(store, f);
    store.findings.update(g.id, { uploadDerived: true });
    expect(sweep(root).created[0]).toMatchObject({ cause: 'fact_replaced', replacementId: g.id, uploadDerived: true });
  });

  it('a new capture that is upload-derived makes the flag of the screenshot it replaced upload-derived', () => {
    const { root } = tree(store);
    const a = artifact(store, root);
    const b = artifact(store, root, { uploadDerived: true });
    competitor(store, root, [a.id]);
    whatChanged(store, root, [{ prev: a.id, next: b.id }]);
    expect(sweep(root).created[0]).toMatchObject({ cause: 'screenshot_changed', uploadDerived: true });
  });

  it('a chain with nothing upload-derived is not', () => {
    const { root } = tree(store);
    const a = artifact(store, root);
    const b = artifact(store, root);
    competitor(store, root, [a.id]);
    whatChanged(store, root, [{ prev: a.id, next: b.id }]);
    expect(sweep(root).created[0]).toMatchObject({ cause: 'screenshot_changed', uploadDerived: false });
  });
});

describe('sweepEvidenceFlags: which items, and closing', () => {
  it('closes an open flag as obsolete when its item is excluded or superseded, and opens it again when the item is back', () => {
    const { root } = tree(store);
    const f = finding(store, root);
    const rec = recommendation(store, root, [f.id]);
    const rec2 = recommendation(store, root, [f.id]);
    replaceFinding(store, f);
    expect(sweep(root).created).toHaveLength(2);

    store.recommendations.update(rec.id, { includeOverride: false });
    store.recommendations.update(rec2.id, { status: 'superseded' });
    const { closed } = sweep(root);
    expect(closed.map((c) => [c.itemId, c.status, c.resolution]).sort()).toEqual([[rec.id, 'obsolete', 'item_gone'], [rec2.id, 'obsolete', 'item_gone']].sort());

    store.recommendations.update(rec.id, { includeOverride: undefined });
    const { created } = sweep(root);
    expect(created.map((c) => [c.itemId, c.status])).toEqual([[rec.id, 'open']]);
    expect(listFlags(store, { itemId: rec.id })).toHaveLength(1);
  });

  it('closes the flag of a flow version that is no longer current as obsolete, item gone (council round 5)', () => {
    const { root } = tree(store);
    const a = artifact(store, root);
    const b = artifact(store, root);
    const fl = flow(store, root, root, [a.id]);
    whatChanged(store, root, [{ prev: a.id, next: b.id }]);
    const [flag] = sweep(root).created;
    expect(flag).toMatchObject({ itemType: 'flow', itemId: fl.id, status: 'open' });
    // A newer version replaced it (still verified, no longer current).
    flowRepos(store).flows.update(fl.id, { lifecycle: 'replaced' });
    const { closed } = sweep(root);
    expect(closed.map((c) => [c.id, c.status, c.resolution])).toEqual([[flag!.id, 'obsolete', 'item_gone']]);
  });

  it('leaves items whose task is still at work alone: no new flag, and an open one stays open', () => {
    const { root } = tree(store);
    const f = finding(store, root);
    const rec = recommendation(store, root, [f.id], { status: 'pending' });
    const rec2 = recommendation(store, root, [f.id]);
    replaceFinding(store, f);
    expect(sweep(root).created.map((x) => x.itemId)).toEqual([rec2.id]);
    store.recommendations.update(rec2.id, { status: 'pending' });
    expect(sweep(root)).toEqual({ created: [], closed: [] });
    expect(listFlags(store, { itemId: rec.id })).toEqual([]);
  });

  it('never crosses business trees: an item of another tree citing this tree\'s fact is not flagged, and a sweep reads its own tree only', () => {
    const a = tree(store, 'Acme');
    const b = tree(store, 'Bolt');
    const f = finding(store, a.root);
    const foreign = recommendation(store, b.root, [f.id]);
    const own = recommendation(store, a.child, [f.id]);
    replaceFinding(store, f);
    expect(sweep(b.root).created).toEqual([]);
    expect(sweep(a.root).created.map((x) => x.itemId)).toEqual([own.id]);
    expect(listFlags(store, { itemId: foreign.id })).toEqual([]);
  });

  it('an artifact of another tree cited by an item answers like an unknown id: no flag, even with a capture of it', () => {
    const a = tree(store, 'Acme');
    const b = tree(store, 'Bolt');
    const foreign = artifact(store, b.root);
    const own = artifact(store, a.root);
    const next = artifact(store, a.root);
    const next2 = artifact(store, a.root);
    const cmp = competitor(store, a.child, [foreign.id, own.id]);
    // This tree's "what changed" names both screenshots as captured again.
    whatChanged(store, a.root, [{ prev: foreign.id, next: next.id }, { prev: own.id, next: next2.id }]);
    expect(sweep(a.root).created.map((f) => [f.itemId, f.citedId])).toEqual([[cmp.id, own.id]]);
  });

  it('does not flag an unverified failed recommendation that is not shown, nor a stakeholder persona', () => {
    const { root } = tree(store);
    const a = artifact(store, root);
    const b = artifact(store, root);
    const f = finding(store, root);
    recommendation(store, root, [f.id], { status: 'failed' });
    persona(store, root, [a.id], { kind: 'stakeholder' });
    replaceFinding(store, f);
    whatChanged(store, root, [{ prev: a.id, next: b.id }]);
    expect(sweep(root).created).toEqual([]);
  });
});

describe('when sweeps run (R13)', () => {
  it('at start-up for every tree, after a user fact action, at the end of "what changed", and weekly per tree on the retro cron', async () => {
    const { EventBus } = await import('../../../src/core/events.js');
    const { wireEvidenceFlags, evidenceFlagJobSource } = await import('../../../src/core/evidenceFlags/wire.js');
    const { recordWhatChanged } = await import('../../../src/core/scheduler/whatChanged.js');
    const { root } = tree(store);
    const other = tree(store, 'Bolt');
    const f = finding(store, root);
    const rec = recommendation(store, root, [f.id]);
    const g = finding(store, other.root);
    recommendation(store, other.root, [g.id]);
    replaceFinding(store, g);
    const deps = { store, config, events: new EventBus() } as unknown as Parameters<typeof wireEvidenceFlags>[0];

    const off = wireEvidenceFlags(deps); // start-up: the other tree's replaced fact is flagged now
    try {
      expect(listFlags(store, { rootWorkspaceId: other.root })).toHaveLength(1);
      retractFactByUser(store, f.id, { actor: 'alice' }); // a user fact action
      expect(listFlags(store, { itemId: rec.id }).map((x) => x.cause)).toEqual(['fact_retracted']);
    } finally {
      off();
    }

    // "what changed": a scheduled run pair whose next run found a screenshot captured again.
    const a = artifact(store, root);
    const b = artifact(store, root);
    const c = competitor(store, root, [a.id]);
    store.schedules.insert({ id: 'sch_w', workspaceId: root, name: 'Weekly', cron: '0 6 * * 1', phases: ['deep_dives'], enabled: true });
    const t0 = new Date(Date.now() - DAY_MS).toISOString();
    store.researchRuns.insert({ id: 'rrun_p', workspaceId: root, phase: 'deep_dives', status: 'done', startedAt: t0, scheduleId: 'sch_w' });
    store.researchRuns.insert({ id: 'rrun_n', workspaceId: root, phase: 'deep_dives', status: 'done', startedAt: new Date().toISOString(), scheduleId: 'sch_w' });
    const fp = finding(store, root, { runId: 'rrun_p', evidence: [a.id], taskId: 'tsk_p' });
    finding(store, root, { runId: 'rrun_n', evidence: [b.id], taskId: 'tsk_n', subject: fp.subject, claim: fp.claim });
    store.db.prepare("UPDATE artifacts SET flow = 'pricing', step = 1 WHERE id IN (?, ?)").run(a.id, b.id);
    recordWhatChanged({ store, config }, 'sch_w', [store.researchRuns.get('rrun_n')!]);
    expect(listFlags(store, { itemId: c.id }).map((x) => x.cause)).toEqual(['screenshot_changed']);

    // Weekly: one job per tree on the retro cron; running it sweeps that tree.
    const source = evidenceFlagJobSource(deps);
    const { lessonsSettings } = await import('../../../src/core/learning/lessons/settings.js');
    const cron = lessonsSettings(config).retro.cron;
    expect(source.list()).toEqual([{ id: root, cron }, { id: other.root, cron }]);
    const late = finding(store, root, { ttlDays: 1, createdAt: new Date(Date.now() - 5 * DAY_MS).toISOString() });
    const rec2 = recommendation(store, root, [late.id]);
    await source.run(root);
    expect(listFlags(store, { itemId: rec2.id }).map((x) => x.cause)).toEqual(['fact_stale']);
  });
});
