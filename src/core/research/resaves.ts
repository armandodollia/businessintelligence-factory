/**
 * What a task's save overwrote, and putting it back (review signals design §4.4; council round 6,
 * correctness/F22; migration 36).
 *
 * Recommendations and hypotheses are saved as new rows by a new task, and a flow's next version is a
 * candidate until its task verifies (`applyFlowStatus`), so a task that does not verify never touches
 * the item it redid. Personas and competitors are different: `save_persona` and `save_competitor` update
 * the existing row in place (same slug, same name), and a persona also rewrites its agent.md files, so
 * the reviewer of the task reads what it saved. This module keeps that pattern and makes it safe:
 *
 * - `keepBeforeResave` (called by the save, in its transaction, before it writes): the first time a task
 *   overwrites a row it does not own yet, the row as it was (its raw columns) is kept, and so is every
 *   file a save of that item by the task is about to write (its bytes, or that there was none).
 * - `restoreResaves` (called by `applyTaskStatus` and `retireExperimentOutputs`, once the task's outputs
 *   took their final status, and by `requeueTask`, when a task's in-progress outputs are abandoned): each
 *   kept item the task still owns that did not end `verified` (the task failed or ended unverified, the
 *   item was dropped in a later round, the task was an experiment arm, or it was put back in the queue)
 *   gets its row and files back exactly as they were. A verified item keeps the task's values. The task's
 *   kept rows are deleted either way.
 *
 * Files follow their rows (council round 9, correctness/F22): the save keeps the old file bytes in the same
 * transaction as the row, and the save's and the restore's file writes take effect only once that transaction
 * commits (`store/stagedFiles.ts`). A crash in between leaves the files behind
 * the database, and boot puts them right from the row (`reconcileAgentMds`); the panel reads a persona's text from
 * its row (`compilePersonaMd`), never from the file.
 *
 * A requeue at the review step (council round 15, correctness/F22): the review resumes over what the worker saved,
 * but the task may never run again, so the requeue still puts the item back to its last verified state, and first
 * holds the task's row and the files its save wrote (`savesToHold`, `holdForResumedReview`; migration 50). When the
 * review resumes (`reapplyHeldSaves`, run by the review loop) they are saved over the item again exactly as the
 * task's save did (`keepBeforeResave` first), unless another task saved over the item meanwhile: then the newer save
 * stands and the held one is dropped. A task that ends drops its holds. A requeue at a worker step holds nothing (its
 * attempt is abandoned), and finds no holds: they last only until the review resumes or the task ends, and a task is
 * requeued only once `runTaskWithReview` has started it again, after it saved them again. While the task waits,
 * nothing holds the shared row.
 *
 * What is kept is always the newest verified state at the time of the task's first overwrite of THAT state
 * (council rounds 7 and 8, correctness/F22). Each save by a task T of an item it does not own:
 *
 * | The row T saves over                                   | What T keeps (replacing whatever it kept before) |
 * |--------------------------------------------------------|--------------------------------------------------|
 * | a save of a live task U that keeps a snapshot           | U's snapshot (row and files), then its own files |
 * | anything else (verified, ended, or a pending save of a | the row as it is now, then its own files         |
 * | task that created the item and so keeps nothing)        |                                                  |
 *
 * A save of an item T owns keeps nothing new (only files not kept yet). When T ends:
 *
 * | T at its end                         | The row                                                    |
 * |--------------------------------------|------------------------------------------------------------|
 * | owns the item, the item is verified  | stays; T's snapshot is forgotten                           |
 * | owns the item, anything else         | gets T's snapshot back (row and files)                     |
 * | does not own the item                | untouched: its owner kept the newest verified state itself |
 *
 * So T never keeps a state older than one it saved over: a task that saves again after another task verified
 * the item keeps that verified item (A saves, B saves, B verifies, A saves, A fails: B's item). A snapshot row
 * that is a pending save of an ended task (an item that task created) takes the status that save ended with: the
 * task's outcome when its final deliverable kept the save, else `superseded` (council round 10), so a restore never
 * brings back a `pending` save of an ended task, nor a save its owner dropped as verified.
 */
import { readFileSync, existsSync } from 'node:fs';
import { removeFileOnCommit, writeFileOnCommit } from '../store/stagedFiles.js';
import type { Store } from '../store/db.js';
import type { OutputStatus, Task } from '../types.js';
import type { OutputRound } from './outputs.js';

/** The items saved in place, by their table. */
const TABLES = { persona: 'personas', competitor: 'competitors' } as const;
export type ResavedItem = keyof typeof TABLES;

type Kept = { item_type: ResavedItem; item_id: string; path: string; row: string | null; content: string | null };

/**
 * Keeps `itemId` as it is before task `taskId` overwrites it, and the files the save is about to write. The row
 * is (re)kept whenever the task does not own the item (`ownedByTask`: a row this task saved last needs nothing
 * new), from the owner's snapshot or from the row as it is now (the table above); files are kept once per path
 * while the task holds a kept row. Run inside the save's transaction, before it writes anything.
 */
export function keepBeforeResave(
  store: Store,
  opts: { taskId: string; itemType: ResavedItem; itemId: string; ownedByTask: boolean; files?: string[] },
): void {
  const now = new Date().toISOString();
  if (!opts.ownedByTask) {
    const row = store.db.prepare(`SELECT * FROM ${TABLES[opts.itemType]} WHERE id = ?`).get(opts.itemId) as { task_id?: string | null } | undefined;
    if (row) {
      // What this task kept before is older than the item it saves over now.
      store.db.prepare('DELETE FROM resave_snapshots WHERE task_id = ? AND item_id = ?').run(opts.taskId, opts.itemId);
      if (row.task_id && holdsSnapshot(store, row.task_id, opts.itemId)) copySnapshots(store, row.task_id, opts.taskId, opts.itemId);
      else {
        store.db
          .prepare("INSERT INTO resave_snapshots (task_id, item_type, item_id, path, row, created_at) VALUES (?, ?, ?, '', ?, ?)")
          .run(opts.taskId, opts.itemType, opts.itemId, JSON.stringify(row), now);
      }
    }
  }
  if (!holdsSnapshot(store, opts.taskId, opts.itemId)) return;
  for (const path of new Set(opts.files ?? [])) {
    const content = existsSync(path) ? readFileSync(path).toString('base64') : null;
    store.db
      .prepare('INSERT OR IGNORE INTO resave_snapshots (task_id, item_type, item_id, path, content, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(opts.taskId, opts.itemType, opts.itemId, path, content, now);
  }
}

/** Whether task `taskId` keeps the row of `itemId` as it was before the task saved over it. */
function holdsSnapshot(store: Store, taskId: string, itemId: string): boolean {
  return store.db.prepare("SELECT 1 FROM resave_snapshots WHERE task_id = ? AND item_id = ? AND path = ''").get(taskId, itemId) !== undefined;
}

/** Copies what task `from` keeps of `itemId` to task `to` (which keeps nothing of it). */
function copySnapshots(store: Store, from: string, to: string, itemId: string): void {
  store.db
    .prepare(
      `INSERT INTO resave_snapshots (task_id, item_type, item_id, path, row, content, created_at)
       SELECT ?, item_type, item_id, path, row, content, created_at FROM resave_snapshots WHERE task_id = ? AND item_id = ?`,
    )
    .run(to, from, itemId);
}

/**
 * Puts back every item task `task` overwrote and still owns that is not `verified` now (`all`: every one, for an
 * experiment arm whose outputs are all retired or a task put back in the queue), row and files, and forgets the
 * task's kept rows. An item another task saved over since is left alone: that task keeps the newest verified state
 * itself (it took this task's snapshot, files included, when it saved). A kept row that is this task's own earlier
 * save (an item it created) takes the status the item has now. `endedAs`: the status a save of the task took or would
 * have taken at its end (none for a task put back in the queue): the task's outcome when the save is current in its
 * final deliverable, else `superseded` (`applyTaskStatus`); a save of this task another task keeps (an item this task
 * created) takes it (council round 10, correctness/F22: the owner dropped it in a later round, it ends superseded).
 * Returns the ids put back. Run in the transaction that gave the task's outputs their final status, after it did.
 */
export function restoreResaves(store: Store, task: Pick<Task, 'id'>, opts: { all?: boolean; endedAs?: (save: OutputRound) => OutputStatus } = {}): string[] {
  const kept = store.db.prepare('SELECT item_type, item_id, path, row, content FROM resave_snapshots WHERE task_id = ? ORDER BY rowid').all(task.id) as Kept[];
  const restored: string[] = [];
  for (const k of kept.filter((x) => x.path === '' && x.row !== null)) {
    const table = TABLES[k.item_type];
    const now = store.db.prepare(`SELECT task_id AS t, status AS s FROM ${table} WHERE id = ?`).get(k.item_id) as { t: string | null; s: string | null } | undefined;
    if (!now || now.t !== task.id || (!opts.all && now.s === 'verified')) continue;
    const row = JSON.parse(k.row!) as Record<string, unknown>;
    if (row.task_id === task.id) row.status = now.s;
    const cols = Object.keys(row).filter((c) => c !== 'id');
    store.db.prepare(`UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...cols.map((c) => row[c] as never), k.item_id);
    // The files follow once the restored row has committed (a crash before that is put right at boot).
    for (const f of kept.filter((x) => x.item_id === k.item_id && x.path !== '')) {
      if (f.content === null) removeFileOnCommit(store, f.path);
      else writeFileOnCommit(store, f.path, Buffer.from(f.content, 'base64'));
    }
    restored.push(k.item_id);
  }
  if (opts.endedAs) {
    endKeptSaves(store, task.id, opts.endedAs);
    dropHeldSaves(store, task.id); // the task ended: nothing resumes
  }
  store.db.prepare('DELETE FROM resave_snapshots WHERE task_id = ?').run(task.id);
  return restored;
}

/** A pending save of task `taskId` that another task keeps takes the status that save ended with (`endedAs`). */
function endKeptSaves(store: Store, taskId: string, endedAs: (save: OutputRound) => OutputStatus): void {
  const rows = store.db.prepare("SELECT rowid AS id, row FROM resave_snapshots WHERE path = '' AND task_id != ? AND row IS NOT NULL").all(taskId) as Array<{ id: number; row: string }>;
  for (const r of rows) {
    const row = JSON.parse(r.row) as { id: string; task_id?: unknown; task_round?: number | null; status?: unknown };
    if (row.task_id !== taskId || row.status !== 'pending') continue;
    const status = endedAs({ id: row.id, status: 'pending', ...(typeof row.task_round === 'number' ? { taskRound: row.task_round } : {}) });
    store.db.prepare('UPDATE resave_snapshots SET row = ? WHERE rowid = ?').run(JSON.stringify({ ...row, status }), r.id);
  }
}

/** A save of task `taskId` over another task's item, read before a requeue puts the item back (`savesToHold`). */
export type HeldSave = { itemType: ResavedItem; itemId: string; row: string; files: Array<{ path: string; content: string | null }> };

/**
 * What task `taskId` saved over other tasks' items and still owns: each item's row and the bytes of the files its save
 * wrote (the paths it kept), as they are now. Read before `restoreResaves` at a requeue. An item another task saved
 * over since is not held (council round 17, correctness/F22): a stop requeues several tasks in one transaction, and a
 * restore's file writes take effect only at the commit, so after another task's restore this task would read the
 * restored row beside that task's unverified agent.md bytes, and its resumed review would save the pair again. The
 * owner's own requeue holds and restores it; nobody else restores an item it does not own, so the bytes read here
 * are the owner's committed ones.
 */
export function savesToHold(store: Store, taskId: string): HeldSave[] {
  const kept = store.db.prepare('SELECT item_type, item_id, path, row FROM resave_snapshots WHERE task_id = ? ORDER BY rowid').all(taskId) as Kept[];
  const out: HeldSave[] = [];
  for (const k of kept.filter((x) => x.path === '' && x.row !== null)) {
    const row = store.db.prepare(`SELECT * FROM ${TABLES[k.item_type]} WHERE id = ?`).get(k.item_id) as { task_id?: string | null } | undefined;
    if (!row || row.task_id !== taskId) continue;
    const files = kept
      .filter((x) => x.item_id === k.item_id && x.path !== '')
      .map((f) => ({ path: f.path, content: existsSync(f.path) ? readFileSync(f.path).toString('base64') : null }));
    out.push({ itemType: k.item_type, itemId: k.item_id, row: JSON.stringify(row), files });
  }
  return out;
}

/**
 * Holds `saves` of task `taskId` for its resumed review (a requeue at the review step), each with the item's row as the
 * requeue put it back (`base`). Run after `restoreResaves`, in the requeue's transaction.
 */
export function holdForResumedReview(store: Store, taskId: string, saves: readonly HeldSave[]): void {
  const now = new Date().toISOString();
  const insert = store.db.prepare(
    'INSERT OR REPLACE INTO resave_holds (task_id, item_type, item_id, path, row, base, content, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  for (const h of saves) {
    const base = store.db.prepare(`SELECT * FROM ${TABLES[h.itemType]} WHERE id = ?`).get(h.itemId);
    insert.run(taskId, h.itemType, h.itemId, '', h.row, JSON.stringify(base ?? null), null, now);
    for (const f of h.files) insert.run(taskId, h.itemType, h.itemId, f.path, null, null, f.content, now);
  }
}

/** Drops task `taskId`'s held saves (it ended, or its review resumed and saved them again). */
export function dropHeldSaves(store: Store, taskId: string): void {
  store.db.prepare('DELETE FROM resave_holds WHERE task_id = ?').run(taskId);
}

type Hold = { item_type: ResavedItem; item_id: string; path: string; row: string | null; base: string | null; content: string | null };

/**
 * Saves the held saves of task `taskId` over their items again when its review resumes, as the task's save did: what
 * the item is now is kept first (`keepBeforeResave`), then the task's row and files. A hold whose item is no longer
 * as the requeue left it (another task saved over it since, or it is gone) is dropped: the newer save stands. Returns
 * the ids saved again; the holds are deleted either way.
 */
export function reapplyHeldSaves(store: Store, taskId: string): string[] {
  return store.transaction(() => {
    const holds = store.db.prepare('SELECT item_type, item_id, path, row, base, content FROM resave_holds WHERE task_id = ? ORDER BY rowid').all(taskId) as Hold[];
    const applied: string[] = [];
    for (const h of holds.filter((x) => x.path === '' && x.row !== null)) {
      const table = TABLES[h.item_type];
      const now = store.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(h.item_id) as { task_id?: string | null } | undefined;
      if (!now || JSON.stringify(now) !== h.base) continue;
      const files = holds.filter((x) => x.item_id === h.item_id && x.path !== '');
      keepBeforeResave(store, { taskId, itemType: h.item_type, itemId: h.item_id, ownedByTask: now.task_id === taskId, files: files.map((f) => f.path) });
      const row = JSON.parse(h.row!) as Record<string, unknown>;
      const cols = Object.keys(row).filter((c) => c !== 'id');
      store.db.prepare(`UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...cols.map((c) => row[c] as never), h.item_id);
      for (const f of files) {
        if (f.content === null) removeFileOnCommit(store, f.path);
        else writeFileOnCommit(store, f.path, Buffer.from(f.content, 'base64'));
      }
      applied.push(h.item_id);
    }
    dropHeldSaves(store, taskId);
    return applied;
  });
}

