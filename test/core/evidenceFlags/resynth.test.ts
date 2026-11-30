import { afterEach, describe, expect, it } from 'vitest';
import type { ToolClient } from '../../../src/core/harness/adapter.js';
import { followUpPhases, resynthesisTask } from '../../../src/core/evidenceFlags/resynth.js';
import { listFlags } from '../../../src/core/evidenceFlags/store.js';
import { sweepEvidenceFlags } from '../../../src/core/evidenceFlags/sweep.js';
import { runPipeline } from '../../../src/core/research/orchestrator.js';
import { researchToolHandlers } from '../../../src/core/research/tools.js';
import type { Store } from '../../../src/core/store/db.js';
import { createWorkspace } from '../../../src/core/workspace/tree.js';
import { researchSetup, review, submitWork } from '../helpers/research.js';
import { artifact, competitor, finding, flow, hypothesis, persona, recommendation, replaceFinding, tree, whatChanged } from './fixtures.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

describe('the task a flag queues', () => {
  it('redoes each item with the type and phase of the task that saved it, a flow with a walk, a fact with a re-check of its own type', () => {
    const { store, config } = researchSetup(opened);
    const { root, child } = tree(store);
    const a = artifact(store, child);
    const b = artifact(store, child);
    const f = finding(store, child, { evidence: [a.id] });
    const rec = recommendation(store, child, [f.id]);
    const h = hypothesis(store, child, [a.id]);
    const p = persona(store, child, [a.id]);
    const c = competitor(store, child, [a.id]);
    const fl = flow(store, child, root, [a.id]);
    whatChanged(store, child, [{ prev: a.id, next: b.id }]);
    sweepEvidenceFlags(store, config, root);
    const taskOf = (id: string) => {
      const flags = listFlags(store, { itemId: id });
      return resynthesisTask(store, config, { type: flags[0]!.itemType, id }, flags);
    };

    expect(taskOf(rec.id)).toMatchObject({ type: 'news_scan', phase: 'deep_dives', workspaceId: child, status: 'queued', round: 1, runId: '' }); // re-check of the fact
    expect(taskOf(h.id)).toMatchObject({ type: 'symptom_hypotheses', phase: 'synthesis' });
    expect(taskOf(p.id)).toMatchObject({ type: 'persona_profile', phase: 'market_research' });
    expect(taskOf(c.id)).toMatchObject({ type: 'discover_competitors', phase: 'competitor_discovery' });
    expect(taskOf(fl.id)).toMatchObject({ type: 'flow_walkthrough', phase: 'deep_dives', needsBrowser: true });
    expect(taskOf(h.id).model).toEqual(config.roles.workers.symptom_hypotheses ?? config.roles.workers.default);

    // Without the saving task: the item kind's default.
    store.db.prepare('DELETE FROM tasks WHERE id = ?').run(h.taskId!);
    expect(taskOf(h.id)).toMatchObject({ type: 'symptom_hypotheses', phase: 'synthesis' });
  });

  it('writes a brief and acceptance criteria with ids only, never the stored text of the item or the facts', () => {
    const { store, config } = researchSetup(opened);
    const { root } = tree(store);
    const f = finding(store, root, { claim: 'Acme Pro costs $10 a month', subject: 'Acme Pro' });
    const rec = recommendation(store, root, [f.id], { title: 'Lower the Pro price', summary: 'Price Pro below Acme to win switchers.' });
    const g = replaceFinding(store, f, 'Acme Pro costs $12 a month');
    sweepEvidenceFlags(store, config, root);
    const flags = listFlags(store, { itemId: rec.id });
    const t = resynthesisTask(store, config, { type: 'recommendation', id: rec.id }, flags);
    expect(t.brief).toContain(`Re-check recommendation \`${rec.id}\` against the current evidence. What changed: fact \`${f.id}\` (cited) was replaced by \`${g.id}\`.`);
    expect(t.brief).toContain('If nothing supports it any more, save nothing and say why in `submit_result`.');
    const text = `${t.brief}\n${t.acceptanceCriteria.join('\n')}`;
    for (const stored of ['Acme Pro', '$10', '$12', 'Lower the Pro price', 'switchers']) expect(text).not.toContain(stored);
    expect(t.subject).toBe(store.tasks.get(rec.taskId!)!.subject);
  });

  it('is followed by the runner phases that follow its phase', () => {
    expect(followUpPhases({ phase: 'synthesis', type: 'synthesize_recommendations' })).toEqual(['persona_panel', 'scoring']);
    expect(followUpPhases({ phase: 'deep_dives', type: 'flow_walkthrough' })).toEqual(['flow_ranking']);
    expect(followUpPhases({ phase: 'competitor_discovery', type: 'discover_competitors' })).toEqual([]);
  });
});

describe('a research run that is not seeded is unchanged', () => {
  it('plans its tasks with the orchestrator (two rounds) and records no seed', async () => {
    const s = researchSetup(opened, {
      extraHandlers: () => researchToolHandlers(),
      pick: (r) => {
        if (r.kind === 'orchestrate') {
          return r.round === 1
            ? async (t: ToolClient) => void (await t.call('propose_tasks', { tasks: [{ type: 'news_scan', subject: 'Acme', brief: 'news', acceptance_criteria: ['dated'], needs_browser: false }] }))
            : async (t: ToolClient) => void (await t.call('propose_tasks', { tasks: [] }));
        }
        return r.kind === 'work' ? submitWork() : r.kind === 'review' ? review(10) : undefined;
      },
    });
    const ws = createWorkspace(s.store, { name: 'Acme', sector: 'saas' });
    const [rr] = await runPipeline(ws.id, ['market_research'], s.deps);
    expect(rr).toMatchObject({ status: 'done' });
    expect(rr!.seededBy).toBeUndefined();
    expect(s.requests.filter((r) => r.kind === 'orchestrate').map((r) => r.round)).toEqual([1, 2]);
    expect(s.store.tasks.list({ runId: rr!.id })).toHaveLength(1);
  });
});
