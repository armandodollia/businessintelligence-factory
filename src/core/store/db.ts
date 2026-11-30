import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from './migrations.js';
import { redactSecrets } from './redact.js';
import { createRepos, type Repos } from './repos.js';

export type Store = Repos & {
  readonly db: DatabaseSync;
  /** Number of applied migrations (`PRAGMA user_version`). */
  schemaVersion(): number;
  /** Runs `fn` inside a transaction (BEGIN IMMEDIATE / COMMIT, ROLLBACK on throw). */
  transaction<R>(fn: () => R): R;
  /**
   * Runs `fn` once the current transaction has committed, or `undo` (if given) when it rolls back; outside a
   * transaction, `fn` now. How a transaction's writer touches files (`store/stagedFiles.ts`): a file a row describes
   * never changes before the row is durable (review signals council round 9, correctness/F22).
   */
  afterCommit(fn: () => void, undo?: () => void): void;
  close(): void;
};

function userVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  return Number(row?.user_version ?? 0);
}

/** Runs each of `fns` even when one before it throws, then throws the first error. */
function runEach(fns: Array<() => void>): void {
  let failure: unknown;
  for (const f of fns) {
    try {
      f();
    } catch (e) {
      failure ??= e;
    }
  }
  if (failure !== undefined) throw failure;
}

/** Applies pending migrations, each in its own transaction. Safe to call repeatedly. */
export function migrate(db: DatabaseSync): void {
  const current = userVersion(db);
  if (current > MIGRATIONS.length) {
    throw new Error(
      `database schema version ${current} is newer than this build (${MIGRATIONS.length})`,
    );
  }
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
}

/** Opens (creating if needed) the SQLite store at `dbPath` and runs migrations. */
export function openStore(dbPath: string): Store {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    if (dbPath !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('PRAGMA foreign_keys = ON');
    migrate(db);
  } catch (e) {
    db.close();
    throw e;
  }
  let depth = 0;
  let committed: Array<{ fn: () => void; undo?: () => void }> = [];
  const repos = createRepos(db);
  // Backstop for every writer (dispatcher, harness, other sections' handlers): identity passwords
  // never reach the decision log. Callers should still redact before emitting bus events.
  const insertDecision = repos.decisions.insert.bind(repos.decisions);
  repos.decisions.insert = (d) => insertDecision({ ...d, payload: redactSecrets(repos, d.workspaceId, d.payload) });
  return {
    ...repos,
    db,
    schemaVersion: () => userVersion(db),
    transaction<R>(fn: () => R): R {
      // Nested calls join the outer transaction.
      if (depth > 0) return fn();
      db.exec('BEGIN IMMEDIATE');
      depth++;
      let out: R;
      try {
        out = fn();
        db.exec('COMMIT');
      } catch (e) {
        const undone = committed;
        committed = [];
        db.exec('ROLLBACK');
        // Best effort (a temporary file left behind): the transaction's own error is the one thrown.
        try {
          runEach(undone.map((c) => c.undo ?? (() => {})));
        } catch {}
        throw e;
      } finally {
        depth--;
      }
      const after = committed;
      committed = [];
      runEach(after.map((c) => c.fn));
      return out;
    },
    afterCommit(fn: () => void, undo?: () => void): void {
      if (depth > 0) committed.push({ fn, ...(undo ? { undo } : {}) });
      else fn();
    },
    close: () => {
      if (db.isOpen) db.close();
    },
  };
}
