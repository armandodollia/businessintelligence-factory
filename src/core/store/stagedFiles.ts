/**
 * Files that follow database rows (review signals council round 9, correctness/F22). A transaction that changes a row
 * a file describes (a persona's agent.md) changes the file only through these: the new bytes are written to a
 * temporary file next to it inside the transaction (a write that fails rolls the transaction back), and the rename
 * that puts them in place runs once the transaction has committed; a rollback removes the temporary file. So a file
 * never holds bytes its row did not commit. A crash after the commit and before the rename leaves the file behind the
 * row; whoever owns the file puts it right from the row at boot (`reconcileAgentMds`).
 */
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Store } from './db.js';

/** Writes `data` to a temporary file next to `path` and returns its path. */
function stage(path: string, data: string | Buffer): string {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    writeFileSync(tmp, data);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  return tmp;
}

/** Writes `data` to `path` through a temporary file and a rename: a reader or a crash sees the old bytes or the new ones. */
export function writeFileAtomic(path: string, data: string | Buffer): void {
  renameSync(stage(path, data), path);
}

/** `writeFileAtomic` with the caller's transaction: staged now, in place once it commits, gone if it rolls back. */
export function writeFileOnCommit(store: Store, path: string, data: string | Buffer): void {
  const tmp = stage(path, data);
  store.afterCommit(
    () => renameSync(tmp, path),
    () => rmSync(tmp, { force: true }),
  );
}

/** Removes `path` once the caller's transaction commits (now outside one). */
export function removeFileOnCommit(store: Store, path: string): void {
  store.afterCommit(() => rmSync(path, { force: true }));
}
