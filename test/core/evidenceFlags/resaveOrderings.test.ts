/**
 * Council round 8, correctness/F22: every ordering of two tasks' saves, verifies and failures over one verified
 * persona (row and agent.md) or competitor ends at the newest verified state. The expected state comes from a
 * small oracle that knows nothing of snapshots: a task that ends verified while it owns the row commits the row
 * as it is; a task that ends otherwise while it owns the row puts back the last commit.
 * Each sequence runs through the real save handlers and `applyTaskStatus`, in a temporary folder.
 */
import { existsSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { saveCompetitorHandler } from '../../../src/core/market/competitors.js';
import { marketToolHandlers, versionedAgentMdPath } from '../../../src/core/market/personas.js';
import { applyTaskStatus } from '../../../src/core/research/outputs.js';
import { PERSONA_FIELDS } from '../../../src/core/scoring/criteria.js';
import type { Store } from '../../../src/core/store/db.js';
import type { Task } from '../../../src/core/types.js';
import { addTask, researchSetup } from '../helpers/research.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

/** `a`/`b`: that task saves; `A+`/`B+`: it ends verified; `A-`/`B-`: it ends failed. */
type Step = 'a' | 'b' | 'A+' | 'A-' | 'B+' | 'B-';

/** Every interleaving of two event lists that keeps each list's own order. */
function interleave<T>(x: T[], y: T[]): T[][] {
  if (!x.length) return [y];
  if (!y.length) return [x];
  return [...interleave(x.slice(1), y).map((r) => [x[0]!, ...r]), ...interleave(x, y.slice(1)).map((r) => [y[0]!, ...r])];
}

/** A saves once or twice (A-B-A), B once; each ends verified or failed after its saves. */
const SEQUENCES: Step[][] = (['a', 'aa'] as const).flatMap((aSaves) =>
  (['+', '-'] as const).flatMap((ao) =>
    (['+', '-'] as const).flatMap((bo) => interleave<Step>([...(aSaves.split('') as Step[]), `A${ao}` as Step], ['b', `B${bo}` as Step])),
  ),
);

type Kind = 'persona' | 'competitor';

function setup() {
  const t = researchSetup(opened, {
    memoryDb: true, // hundreds of orderings: the database in memory, the persona files on disk
    extraHandlers: (base) => ({ ...marketToolHandlers({ dataDir: base.config.dataDir }), save_competitor: saveCompetitorHandler }),
  });
  t.store.workspaces.insert({ id: 'ws_a', name: 'Acme', sector: 'saas', createdAt: 'now' });
  return t;
}
type Setup = ReturnType<typeof setup>;

const profile = (goals: string) =>
  Object.fromEntries(PERSONA_FIELDS.map((f) => [f, { value: f === 'goals' ? goals : `${f} value`, confidence: 0.6, evidence: [] as string[] }]));

let saves = 0;
async function save(t: Setup, kind: Kind, task: Task, evidence: string) {
  saves++;
  const ctx = { agentRunId: `run_${task.id}_${saves}`, workspaceId: 'ws_a', role: 'worker' as const, model: task.model, promptVersion: 'pv', taskId: task.id };
  const input =
    kind === 'persona'
      ? { segment: 'SMB owner', audience: 'external', profile: Object.fromEntries(Object.entries(profile(`GOALS_${saves}`)).map(([k, v]) => [k, { ...v, evidence: [evidence] }])) }
      : { name: 'Globex', threat: 1 + (saves % 5), directness: 1 + ((saves + 2) % 5), comparison: { pricing: 1 + (saves % 5), onboarding: 2, ux: 2, features: 2 }, evidence: [evidence] };
  const r = await t.handle(ctx, kind === 'persona' ? 'save_persona' : 'save_competitor', input as never);
  expect(r.ok).toBe(true);
}

const end = (t: Setup, task: Task, status: 'verified' | 'failed') =>
  t.store.transaction(() => applyTaskStatus(t.store, t.store.tasks.update(task.id, { status }), status));

const fileOf = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : undefined);

/** The item's row and, for a persona, its latest agent.md and the versioned file of its version. */
function stateOf(t: Setup, kind: Kind) {
  const table = kind === 'persona' ? 'personas' : 'competitors';
  const row = t.store.db.prepare(`SELECT * FROM ${table}`).get() as Record<string, unknown> & { agent_md_path?: string; version?: number };
  if (kind === 'competitor') return { row };
  const p = t.store.personas.list({ workspaceId: 'ws_a' })[0]!;
  return { row, latest: fileOf(p.agentMdPath), versioned: fileOf(versionedAgentMdPath(p.agentMdPath, p.version)) };
}

describe('round 8, correctness/F22: every ordering of two tasks ends at the newest verified state', () => {
  for (const kind of ['persona', 'competitor'] as const) {
    for (const seq of SEQUENCES) {
      it(`${kind}: ${seq.join(' ')}`, async () => {
        const t = setup();
        const shot = t.artifacts.save({ workspaceId: 'ws_a', kind: 'screenshot', mime: 'image/png', bytes: 'shot' });
        const first = addTask(t.store, { workspaceId: 'ws_a', status: 'running' });
        await save(t, kind, first, shot.id);
        end(t, first, 'verified');
        const tasks = { a: addTask(t.store, { workspaceId: 'ws_a', status: 'running' }), b: addTask(t.store, { workspaceId: 'ws_a', status: 'running' }) };

        // The oracle: who owns the row now, and the row as of the last commit.
        let owner: string = first.id;
        let committed = stateOf(t, kind);
        for (const step of seq) {
          const task = tasks[step[0]!.toLowerCase() as 'a' | 'b'];
          if (step.length === 1) {
            await save(t, kind, task, shot.id);
            owner = task.id;
            continue;
          }
          end(t, task, step[1] === '+' ? 'verified' : 'failed');
          if (owner === task.id && step[1] === '+') committed = stateOf(t, kind);
          if (owner === task.id && step[1] === '-') owner = String(committed.row.task_id);
        }
        expect(stateOf(t, kind)).toEqual(committed);
        expect(t.store.db.prepare('SELECT COUNT(*) AS n FROM resave_snapshots').get()).toEqual({ n: 0 });
      });
    }
  }
});

describe('round 8, correctness/F22: an item a task created and saved again over another task', () => {
  it('A creates, B saves over, A saves again, A fails: the row takes the status A ended with, never pending', async () => {
    const t = setup();
    const shot = t.artifacts.save({ workspaceId: 'ws_a', kind: 'screenshot', mime: 'image/png', bytes: 'shot' });
    const a = addTask(t.store, { workspaceId: 'ws_a', status: 'running' });
    const b = addTask(t.store, { workspaceId: 'ws_a', status: 'running' });
    await save(t, 'persona', a, shot.id);
    await save(t, 'persona', b, shot.id);
    await save(t, 'persona', a, shot.id);
    end(t, a, 'failed');
    expect(t.store.personas.list({ workspaceId: 'ws_a' })[0]).toMatchObject({ taskId: a.id, status: 'failed' });
    end(t, b, 'failed');
    expect(t.store.personas.list({ workspaceId: 'ws_a' })[0]).toMatchObject({ taskId: a.id, status: 'failed' });
  });
});

/**
 * Council round 10, correctness/F22: the owner may drop the output in a later round (`A>`: A starts round 2; a save
 * after it is in round 2, and A submits round 2), and the item may be one A or B creates (no verified row before).
 * The oracle extends the one above: a task's save ends with the task's outcome when it is in the task's final round,
 * else `superseded` (a dropped output). A task that ends while it owns the row commits
 * it when the save ended verified; otherwise the row goes back to the last commit, or, for an item nobody committed
 * yet, stays the creator's with the status it ended with (another task's failure puts back the creator's save).
 * A creator that ends after another task saved over its item commits its save with the status it ended with. For a
 * created item the oracle knows the owner and status (which save's values come back is the restore's own business).
 */
type DropStep = Step | 'A>';

/** A's events: one or two saves, a later round that drops (or re-saves) the output, then its end. */
const A_LISTS: DropStep[][] = [['a'], ['a', 'A>'], ['a', 'a'], ['a', 'A>', 'a'], ['a', 'a', 'A>']];
const DROP_SEQUENCES = (lists: DropStep[][]): DropStep[][] =>
  lists.flatMap((a) =>
    (['+', '-'] as const).flatMap((ao) => (['+', '-'] as const).flatMap((bo) => interleave<DropStep>([...a, `A${ao}` as DropStep], ['b', `B${bo}` as DropStep]))),
  );

describe('round 10, correctness/F22: an owner that drops the output in a later round, on a verified or a created item', () => {
  for (const scenario of ['verified item', 'created item'] as const) {
    // The verified item without a drop is the test above.
    const sequences = DROP_SEQUENCES(scenario === 'verified item' ? A_LISTS.filter((l) => l.includes('A>')) : A_LISTS);
    for (const kind of ['persona', 'competitor'] as const) {
      for (const seq of sequences) {
        it(`${scenario}, ${kind}: ${seq.join(' ')}`, async () => {
          const t = setup();
          const shot = t.artifacts.save({ workspaceId: 'ws_a', kind: 'screenshot', mime: 'image/png', bytes: 'shot' });
          type State = ReturnType<typeof stateOf>;
          let committed: State | undefined;
          let owner: string | undefined;
          let creator: string | undefined;
          if (scenario === 'verified item') {
            const first = addTask(t.store, { workspaceId: 'ws_a', status: 'running' });
            await save(t, kind, first, shot.id);
            end(t, first, 'verified');
            committed = stateOf(t, kind);
            owner = first.id;
          }
          const tasks = { a: addTask(t.store, { workspaceId: 'ws_a', status: 'running' }), b: addTask(t.store, { workspaceId: 'ws_a', status: 'running' }) };
          const savedRound = new Map<string, number>();
          // A created item's state as the oracle knows it: who owns it and its status.
          const known = (s: State) => (scenario === 'created item' ? { task_id: s.row.task_id, status: s.row.status } : s);
          const createdAs = (taskId: string, status: string): State => ({ row: { task_id: taskId, status } });
          for (const step of seq) {
            const task = tasks[step[0]!.toLowerCase() as 'a' | 'b'];
            if (step === 'A>') {
              t.store.tasks.update(task.id, { round: t.store.tasks.get(task.id)!.round + 1 });
              continue;
            }
            if (step.length === 1) {
              await save(t, kind, task, shot.id);
              creator ??= task.id;
              owner = task.id;
              savedRound.set(task.id, t.store.tasks.get(task.id)!.round);
              continue;
            }
            const outcome = step[1] === '+' ? 'verified' : 'failed';
            const round = t.store.tasks.get(task.id)!.round;
            t.store.transaction(() => applyTaskStatus(t.store, t.store.tasks.update(task.id, { status: outcome, submittedRound: round }), outcome));
            const ended = savedRound.get(task.id) === round ? outcome : 'superseded';
            if (owner === task.id) {
              if (ended === 'verified') committed = stateOf(t, kind);
              else if (committed) owner = String(committed.row.task_id);
              else if (creator === task.id) committed = createdAs(task.id, ended);
              else owner = creator;
            } else if (!committed && creator === task.id) committed = createdAs(task.id, ended);
          }
          const final = stateOf(t, kind);
          const expected = committed && (owner === String(committed.row.task_id) || !creator) ? committed : undefined;
          if (expected) expect(known(final)).toEqual(known(expected));
          else expect(final.row).toMatchObject({ task_id: owner, status: 'pending' });
          expect(t.store.db.prepare('SELECT COUNT(*) AS n FROM resave_snapshots').get()).toEqual({ n: 0 });
        });
      }
    }
  }
});
