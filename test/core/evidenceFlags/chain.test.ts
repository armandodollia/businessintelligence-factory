import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultConfig } from '../../../src/core/config/schema.js';
import { keepServedUploadBit, servedChain } from '../../../src/core/evidenceFlags/chain.js';
import { flagRepo, listFlags, servedWriters } from '../../../src/core/evidenceFlags/store.js';
import { sweepEvidenceFlags } from '../../../src/core/evidenceFlags/sweep.js';
import { openStore, type Store } from '../../../src/core/store/db.js';
import { knowledgeRepos, newId } from '../../../src/core/store/repos.js';
import { artifact, competitor, finding, flow, hypothesis, persona, recommendation, replaceFinding, saveDecision, task, tree, whatChanged } from './fixtures.js';

let store: Store;
beforeEach(() => {
  store = openStore(':memory:');
});
afterEach(() => store.close());

const sweep = (root: string) => sweepEvidenceFlags(store, structuredClone(defaultConfig), root);

describe('the cause chain', () => {
  it('holds ids and change kinds only, and is served with the redacted text of each id', () => {
    const { root, child } = tree(store);
    store.identities.insert({ id: newId('idn'), workspaceId: root, site: 'acme.com', name: 'n', email: 'e@x', password: 'hunter22secret', createdAt: '' });
    const a = artifact(store, child, { title: 'Pricing page (login hunter22secret)' });
    const b = artifact(store, child);
    const f = finding(store, child, { evidence: [a.id], claim: 'Acme Pro costs $10 a month' });
    const rec = recommendation(store, child, [f.id], { title: 'Lower the Pro price' });
    store.schedules.insert({ id: 'sch_weekly', workspaceId: root, name: 'Weekly competitors', cron: '0 6 * * 1', phases: ['deep_dives'], enabled: true });
    whatChanged(store, child, [{ prev: a.id, next: b.id }]);
    sweep(root);
    const [flag] = listFlags(store, { rootWorkspaceId: root });

    // Stored: ids and change kinds only, never text.
    expect(JSON.stringify(flag!.chain)).not.toMatch(/Pricing|Acme Pro|Lower the Pro/);

    const served = servedChain(store, child, flag!);
    expect(served.map((l) => [l.kind, l.id, l.change, l.label])).toEqual([
      ['artifact', a.id, 'new_capture', 'Pricing page (login [redacted])'],
      ['finding', f.id, 'cites', 'Acme Pro: Acme Pro costs $10 a month'],
      ['recommendation', rec.id, 'cites', 'Lower the Pro price'],
    ]);
    expect(served[0]).toMatchObject({ ref: b.id, by: 'sch_weekly', byLabel: 'Weekly competitors' });
  });

  it('labels the replacing version, and says when a row is gone', () => {
    const { root } = tree(store);
    const f = finding(store, root);
    const rec = recommendation(store, root, [f.id]);
    const g = replaceFinding(store, f, 'Acme Pro costs $12 a month');
    sweep(root);
    const [flag] = listFlags(store, { itemId: rec.id });
    const served = servedChain(store, root, flag!);
    expect(served[0]).toMatchObject({ kind: 'finding', id: f.id, change: 'replaced_by', ref: g.id, refLabel: 'Acme Pro: Acme Pro costs $12 a month' });
    store.db.prepare('DELETE FROM recommendations WHERE id = ?').run(rec.id);
    expect(servedChain(store, root, flag!)[1]).toMatchObject({ id: rec.id, label: 'no longer stored' });
  });

  it('withholds a link to private research: a copy only an unfinished own-stakeholder task captured', () => {
    const { root } = tree(store);
    const own = task(store, root, { type: 'own_stakeholders', phase: 'stakeholders', status: 'running' });
    const a = artifact(store, root, { kind: 'page_snapshot', title: 'Board page' });
    knowledgeRepos(store).artifactCaptures.insert({ id: newId('cap'), artifactId: a.id, workspaceId: root, taskId: own.id, capturedAt: new Date().toISOString() });
    const b = artifact(store, root);
    competitor(store, root, [a.id]);
    whatChanged(store, root, [{ prev: a.id, next: b.id }]);
    sweep(root);
    const [flag] = listFlags(store, { rootWorkspaceId: root });
    const served = servedChain(store, root, flag!);
    expect(served[0]).toEqual({ kind: 'artifact', id: a.id, change: 'new_capture', ref: b.id, at: expect.any(String), by: 'sch_weekly', label: 'withheld', withheld: true });
    expect(JSON.stringify(served)).not.toMatch(/Board page/);
  });

  it('serves a finding of withheld research without its text, and its replacement too', () => {
    const { root } = tree(store);
    const own = task(store, root, { type: 'own_stakeholders', phase: 'stakeholders', status: 'running' });
    const f = finding(store, root, { taskId: own.id, claim: 'The board meets on Tuesdays in secret' });
    const rec = recommendation(store, root, [f.id]);
    replaceFinding(store, f, 'The board now meets on Fridays in secret');
    sweep(root);
    const [flag] = listFlags(store, { itemId: rec.id });
    const served = servedChain(store, root, flag!);
    expect(served[0]).toMatchObject({ kind: 'finding', id: f.id, label: 'withheld', withheld: true });
    expect(served[0]!.refLabel).toBeUndefined();
    expect(JSON.stringify(served)).not.toMatch(/board/i);
  });

  it('labels each item type by its own words: a flow by its name, a hypothesis, a persona by its segment, a competitor by its name', () => {
    const { root } = tree(store);
    const a = artifact(store, root);
    const b = artifact(store, root);
    const f = finding(store, root);
    const fl = flow(store, root, root, [a.id], { name: 'Rival sign-up' });
    const h = hypothesis(store, root, [f.id], { hypothesis: 'Price rises drive churn' });
    const p = persona(store, root, [a.id], { segment: 'Small business owners' });
    const c = competitor(store, root, [a.id], { name: 'Globex' });
    replaceFinding(store, f);
    whatChanged(store, root, [{ prev: a.id, next: b.id }]);
    sweep(root);
    const last = (itemId: string) => {
      const [flag] = listFlags(store, { itemId });
      expect(flag, itemId).toBeDefined();
      return servedChain(store, root, flag!).at(-1);
    };
    expect(last(fl.id)).toMatchObject({ kind: 'flow', id: fl.id, label: 'Rival sign-up' });
    expect(last(h.id)).toMatchObject({ kind: 'hypothesis', id: h.id, label: 'Price rises drive churn' });
    expect(last(p.id)).toMatchObject({ kind: 'persona', id: p.id, label: 'Small business owners' });
    expect(last(c.id)).toMatchObject({ kind: 'competitor', id: c.id, label: 'Globex' });
  });
});

/**
 * Council round 15, direction C2 (correctness/F26 = privacy/F26): an artifact id outside the flagged item's tree is
 * treated exactly like an unknown id at every step of the sweep and the chain, before any other lookup (its bytes,
 * its withheld status, its label).
 */
describe('round 15: a foreign artifact is an unknown id at every step (direction C2)', () => {
  /** A screenshot of tree Bolt with `like`'s bytes, captured only by Bolt's unfinished own-stakeholder research (withheld). */
  function foreignWithheld(like: { sha256: string }) {
    const b = tree(store, 'Bolt');
    const own = task(store, b.root, { type: 'own_stakeholders', phase: 'stakeholders', status: 'running' });
    const x = artifact(store, b.root, { sha256: like.sha256, title: 'Bolt board page' });
    knowledgeRepos(store).artifactCaptures.insert({ id: newId('cap'), artifactId: x.id, workspaceId: b.root, taskId: own.id, capturedAt: new Date().toISOString() });
    return x;
  }

  it('the scheduler compared a foreign withheld screenshot with A\'s bytes: zero flags, as with an unknown id', () => {
    const { root } = tree(store);
    const a = artifact(store, root);
    const x = foreignWithheld(a);
    competitor(store, root, [a.id]);
    const f = finding(store, root, { evidence: [a.id] });
    recommendation(store, root, [f.id]);
    whatChanged(store, root, [{ prev: x.id, next: artifact(store, root).id }]);
    expect(sweep(root).created).toEqual([]);
    whatChanged(store, root, [{ prev: 'art_unknown000', next: artifact(store, root).id }]);
    expect(sweep(root).created).toEqual([]);
  });

  it('a chain naming a foreign withheld screenshot says "no longer stored", as for an unknown id, never "withheld"', () => {
    const { root } = tree(store);
    const a = artifact(store, root);
    const x = foreignWithheld(a);
    const c = competitor(store, root, [a.id]);
    const served = (id: string) =>
      servedChain(store, root, { chain: [{ kind: 'artifact', id, change: 'new_capture', ref: id }, { kind: 'competitor', id: c.id, change: 'cites' }] });
    expect(served(x.id)[0]).toEqual({ ...served('art_unknown000')[0], id: x.id, ref: x.id });
    expect(served(x.id)[0]).toMatchObject({ label: 'no longer stored' });
    expect(served(x.id)[0]!.withheld).toBeUndefined();
    expect(JSON.stringify(served(x.id))).not.toMatch(/Bolt/);
  });

  it('test-value/F63: the scheduler\'s A -> foreign X -> C raises nothing for a competitor (the new capture\'s tree check)', () => {
    const { root } = tree(store);
    const a = artifact(store, root);
    const x = artifact(store, tree(store, 'Bolt').root);
    const c = artifact(store, root);
    competitor(store, root, [a.id]);
    whatChanged(store, root, [{ prev: a.id, next: x.id }]);
    whatChanged(store, root, [{ prev: x.id, next: c.id }]);
    expect(sweep(root).created).toEqual([]);
  });

  it('test-value/F63: a chain naming a foreign artifact keeps none of its label writers', () => {
    const { root } = tree(store);
    const a = artifact(store, root);
    const b = tree(store, 'Bolt');
    const x = artifact(store, b.root, { title: 'Bolt pricing' });
    knowledgeRepos(store).artifactCaptures.insert({ id: newId('cap'), artifactId: x.id, workspaceId: b.root, agentRunId: 'arun_boltwriter', taskId: 'tsk_boltwriter', capturedAt: new Date().toISOString() });
    knowledgeRepos(store).artifactCaptures.insert({ id: newId('cap'), artifactId: a.id, workspaceId: root, agentRunId: 'arun_ownwriter', capturedAt: new Date().toISOString() });
    const c = competitor(store, root, [a.id]);
    const flag = flagRepo(store).insert({
      id: newId('evf'), rootWorkspaceId: root, workspaceId: root, itemType: 'competitor', itemId: c.id, citedId: a.id, cause: 'screenshot_changed', causeKey: 'k',
      chain: [{ kind: 'artifact', id: a.id, change: 'new_capture', ref: x.id }, { kind: 'artifact', id: x.id, change: 'cites' }, { kind: 'competitor', id: c.id, change: 'cites' }],
      action: 'resynthesize', status: 'open', uploadDerived: false, createdAt: new Date().toISOString(),
    });
    keepServedUploadBit(store, [flag]);
    expect(servedWriters(store, flag.id)).toContain('arun_ownwriter');
    expect(servedWriters(store, flag.id)).not.toContain('arun_boltwriter');
    expect(servedWriters(store, flag.id)).not.toContain('tsk_boltwriter');
  });
});

/**
 * Council round 16, test-value/F69: the sweep checks a citation's screenshot against the tree once, where the citation is
 * resolved; the earlier flag's capture and an old re-walk record's refs keep their own check, and each is bound here:
 * removing it makes a foreign artifact count where an unknown id does not.
 */
describe('round 16: the tree checks of the sweep, each bound (test-value/F69)', () => {
  /** A screenshot of tree Bolt. */
  const foreign = (extra: Parameters<typeof artifact>[2] = {}) => artifact(store, tree(store, 'Bolt').root, extra);

  it('a citation of a foreign screenshot raises nothing (a competitor, a fact\'s evidence, a flow step), as an unknown one', () => {
    const { root } = tree(store);
    const x = foreign();
    competitor(store, root, [x.id]);
    const f = finding(store, root, { evidence: [x.id] });
    recommendation(store, root, [f.id]);
    const fl = flow(store, root, root, [x.id]);
    whatChanged(store, root, [{ prev: x.id, next: artifact(store, root).id }]);
    // A confirming re-walk names no screenshot it was compared with: only the citation's own check stops it.
    const c = artifact(store, root);
    saveDecision(store, root, { tool: 'save_flow', flowId: fl.id, stepsHash: fl.stepsHash, result: { relation: 'confirmed' }, stepArtifacts: [{ seq: 1, artifactId: c.id }] }, [fl.id, c.id]);
    expect(sweep(root).created).toEqual([]);
  });

  it('an earlier flag whose capture is foreign is no history: the in-tree capture with its bytes raises its flag, as after an unknown one', () => {
    const created = (replacement: (sha: string) => string) => {
      const { root } = tree(store);
      const a = artifact(store, root);
      const c = competitor(store, root, [a.id]);
      const next = artifact(store, root);
      flagRepo(store).insert({
        id: newId('evf'), rootWorkspaceId: root, workspaceId: root, itemType: 'competitor', itemId: c.id, citedId: a.id, cause: 'screenshot_changed',
        causeKey: 'dec_old:x', chain: [{ kind: 'artifact', id: a.id, change: 'new_capture', ref: 'x' }, { kind: 'competitor', id: c.id, change: 'cites' }],
        replacementId: replacement(next.sha256), action: 'resynthesize', status: 'dismissed', uploadDerived: false, createdAt: new Date().toISOString(),
      });
      const d = whatChanged(store, root, [{ prev: a.id, next: next.id }]);
      return sweep(root).created.map((x) => x.causeKey === `${d.id}:${next.id}`);
    };
    expect(created(() => 'art_unknown0000000000000000')).toEqual([true]);
    expect(created((sha) => foreign({ sha256: sha }).id)).toEqual([true]);
  });

  it('an old re-walk record naming a foreign screenshot reads it as an unknown id', () => {
    const flags = (ref: (sha: string) => string) => {
      const { root } = tree(store);
      const a = artifact(store, root);
      const z = artifact(store, root);
      const fl = flow(store, root, root, [a.id, z.id]);
      const b2 = artifact(store, root);
      // From before stepArtifacts: refs in step order. With the first ref unknown, the record pairs nothing.
      saveDecision(store, root, { tool: 'save_flow', flowId: fl.id, stepsHash: fl.stepsHash, result: { relation: 'confirmed' } }, [fl.id, ref(a.sha256), b2.id]);
      return sweep(root).created.length;
    };
    expect(flags(() => 'art_unknown0000000000000000')).toBe(0);
    expect(flags(() => foreign().id)).toBe(0);
  });
});
