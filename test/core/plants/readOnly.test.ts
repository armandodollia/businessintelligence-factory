/**
 * Plant runs write nothing but their own records (design 2026-11-26-review-signals-design.md §3.8 rule 1; council
 * round 5, correctness/F18). A plant reviewer calls every tool a reviewer has, on a tree whose flow catalog was never
 * read (so a read that seeds or creates on first use would write). Every table of the database is compared before and
 * after the batch; only the plant's own records may change: the plant tables, its runs, attempts, usage, Decisions,
 * outcomes on them, and the reads and denials it logged.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { READ_ONLY_RUN_TOOLS } from '../../../src/core/harness/tools/handlers.js';
import { ROLE_TOOLS } from '../../../src/core/harness/tools/registry.js';
import { runPlantBatch } from '../../../src/core/learning/plants/run.js';
import { plantRunIds } from '../../../src/core/learning/plants/store.js';
import type { Store } from '../../../src/core/store/db.js';
import { plantWorld } from './fixture.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

/** Tables a plant run may write: the plant's own records. Everything else must be byte-identical. */
const OWN_RECORDS = new Set([
  'planted_defects', 'plant_reviews', 'agent_runs', 'agent_run_attempts', 'agent_usage', 'decisions', 'decision_outcomes',
  // A read's served pieces are part of its retrieval log row (council round 15, direction A2).
  'retrieval_events', 'retrieval_pieces', 'policy_events', 'prompt_versions',
]);

function snapshot(store: Store): Record<string, string> {
  const tables = (store.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as Array<{ name: string }>)
    .map((t) => t.name)
    // FTS shadow tables follow their FTS table.
    .filter((n) => !/_fts_(data|idx|docsize|config|content)$/.test(n));
  return Object.fromEntries(tables.filter((t) => !OWN_RECORDS.has(t)).map((t) => [t, JSON.stringify(store.db.prepare(`SELECT * FROM "${t}"`).all())]));
}

describe('a plant run writes nothing but its own records', () => {
  it('every reviewer tool, on a tree whose catalog was never read: every other table is unchanged', async () => {
    const w = plantWorld(opened);
    // A task of the child node, whose company entity no read has made yet.
    const ftask = await w.findingTask(w.child.id);
    const finding = w.findingOf(ftask);
    const called = new Set<string>();
    const catalog: unknown[] = [];
    w.state.plant = () => async (t) => {
      const call = async (name: string, input: unknown) => {
        called.add(name);
        return t.call(name, input).catch((e: Error) => e.message);
      };
      await call('log_decision', { what: 'read', why: 'check', confidence: 0.5, refs: [] });
      await call('expand', { id: finding.id });
      await call('read_artifact', { artifact_id: finding.evidence[0] });
      catalog.push(await call('read_flow_catalog', {}));
      catalog.push(await call('read_flow_catalog', { flow_type: 'sign_up' }));
      await call('submit_review', { score: 9, issues: [], summary: 's' });
    };
    const before = snapshot(w.store);
    expect(w.store.db.prepare(`SELECT COUNT(*) AS n FROM entities WHERE workspace_id = ? AND kind = 'company'`).get(w.child.id)).toEqual({ n: 0 });
    const plants = await runPlantBatch(w.deps, { workspaceId: w.root.id, taskIds: [ftask.id], n: 1, itemTypes: ['finding'], mutators: ['unsupported'], trigger: 'api', actor: 'alice' });
    expect(plants).toHaveLength(1);
    expect(plants[0]!.status).toBe('done');
    expect(plantRunIds(w.store).size).toBe(1);
    // The script called every tool a reviewer has, and the dispatcher lets a plant run call each of them (a tool
    // given to reviewers later is refused to plant runs until READ_ONLY_RUN_TOOLS says what it writes).
    expect([...called].sort()).toEqual([...ROLE_TOOLS.reviewer].sort());
    expect(Object.keys(READ_ONLY_RUN_TOOLS).sort()).toEqual([...ROLE_TOOLS.reviewer].sort());
    const after = snapshot(w.store);
    for (const t of Object.keys(before)) expect.soft(after[t], t).toBe(before[t]);
    expect(Object.keys(after)).toEqual(Object.keys(before));

    // It read the catalog a seeded tree shows (built-in lines carry no ids), so nothing tells it apart.
    const normal = async (input: unknown) =>
      (await w.handle({ agentRunId: 'arun_normal', workspaceId: w.child.id, taskId: ftask.id, role: 'reviewer', model: ftask.model } as never, 'read_flow_catalog', input)) as { ok: boolean; data?: unknown };
    const types = await normal({});
    const signUp = await normal({ flow_type: 'sign_up' });
    expect(types.ok && signUp.ok).toBe(true);
    const flowTypes = (d: unknown) => (d as { flow_types: unknown[] }).flow_types;
    expect(flowTypes(catalog[0])).toEqual(flowTypes(types.data));
    expect(catalog[1]).toEqual(signUp.data);
  });
});
