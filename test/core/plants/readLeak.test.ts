/**
 * Planted-defect audits, integration (design 2026-11-26-review-signals-design.md §3.3): besides `expand`, a
 * plant run's reads through `search`, `get_card`, `read_workspace` and `list_changes`, were its role ever given
 * them (a reviewer has only `expand` and `read_artifact`), serve the planted item's own text
 * as planted, so the reviewer under test never reads the unplanted claim through another tool. A normal
 * reviewer's reads are unchanged.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { FakeScript } from '../../../src/core/harness/adapter.js';
import { knowledgeRead, type KnowledgeReadTool } from '../../../src/core/knowledge/tools.js';
import { runPlantBatch } from '../../../src/core/learning/plants/run.js';
import type { OutputOverlay } from '../../../src/core/learning/plants/types.js';
import type { Store } from '../../../src/core/store/db.js';
import { plantWorld, REC_TITLE } from './fixture.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

/** The unplanted and the planted claim span of the fixture's `figure` plant. */
const BEFORE = 'costs $10 a month';
const AFTER = 'costs $15 a month';

describe('a plant run reads the planted claim through every knowledge tool', () => {
  it('the plant run itself has only expand (overlaid) among the knowledge reads: search, get_card, read_workspace and list_changes are refused', async () => {
    const w = plantWorld(opened);
    const task = await w.findingTask();
    const f = w.findingOf(task);
    const served: Record<string, string> = {};
    w.state.plant = (): FakeScript => async (t) => {
      for (const [tool, input] of reads(f.id, f.entityId!)) {
        try {
          served[tool] = JSON.stringify(await t.call(tool, input));
        } catch (e) {
          served[tool] = `refused: ${String(e)}`;
        }
      }
      await t.call('submit_review', { score: 9, issues: [], summary: 's' });
    };
    const [plant] = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 1, itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    expect(plant).toMatchObject({ itemId: f.id, field: 'claim', before: '$10', after: '$15', status: 'done' });
    for (const tool of ['search', 'get_card', 'read_workspace', 'list_changes']) expect(served[tool], tool).toMatch(/^refused: .*not available to role 'reviewer'/);
    expect(served.expand).toContain(AFTER);
    expect(served.expand).not.toContain(BEFORE);
  });

  it('with the plant overlay, search, get_card, read_workspace and list_changes never return the unplanted text; without it they return the stored text', async () => {
    const w = plantWorld(opened);
    const task = await w.findingTask();
    const f = w.findingOf(task);
    const stask = await w.synthesisTask(f.id);
    const rec = w.store.recommendations.list({ taskId: stask.id })[0]!;
    expect(f.claim).toContain(BEFORE);
    expect(rec.title).toBe(REC_TITLE);
    // A worker's view of the node (the reviewer role has none of these tools), with and without the overlay.
    const caller = { workspaceId: task.workspaceId, role: 'worker' as const, taskId: task.id, model: { provider: 'claude' as const, model: 'opus' } };
    const cases: Array<{ overlay: OutputOverlay; before: string; after: string; itemId: string; reads: Array<[KnowledgeReadTool, Record<string, unknown>]> }> = [
      {
        overlay: { itemType: 'finding', itemId: f.id, field: 'claim', before: '$10', after: '$15' }, before: BEFORE, after: AFTER, itemId: f.id,
        reads: reads(f.id, f.entityId!).filter(([t]) => t !== 'read_workspace' && t !== 'expand'),
      },
      {
        // wrong_subject on a recommendation renames its title (and summary).
        overlay: { itemType: 'recommendation', itemId: rec.id, field: 'title', before: 'Globex', after: 'Initech' }, before: REC_TITLE, after: 'Match Initech on price',
        itemId: rec.id, reads: [['search', { query: 'Match', kinds: ['record'] }], ['read_workspace', {}]],
      },
    ];
    const now = new Date();
    for (const c of cases) {
      for (const [tool, input] of c.reads) {
        const planted = knowledgeRead({ store: w.store, config: w.config, files: w.artifacts, overlay: c.overlay, now }, caller, tool, input);
        const normal = knowledgeRead({ store: w.store, config: w.config, files: w.artifacts, now }, caller, tool, input);
        expect(planted.ok && normal.ok, tool).toBe(true);
        const [p, n] = [JSON.stringify(planted.ok && planted.data), JSON.stringify(normal.ok && normal.data)];
        expect(n, tool).toContain(c.itemId);
        expect(n, tool).toContain(c.before);
        expect(p, tool).not.toContain(c.before);
        expect(p, tool).toContain(c.after);
        // Only the planted span differs (and the token count it moves).
        const tokensOff = (x: string) => x.replace(/"tokens":\d+/g, '"tokens":0');
        expect(tokensOff(p.replaceAll(c.after, c.before)), tool).toBe(tokensOff(n));
      }
    }
  });
});

function reads(findingId: string, entityId: string): Array<[KnowledgeReadTool, Record<string, unknown>]> {
  return [
    ['search', { query: 'Acme Pro costs', kinds: ['fact'] }],
    ['get_card', { entity_id: entityId }],
    ['read_workspace', {}],
    ['list_changes', {}],
    ['expand', { id: findingId }],
  ];
}
