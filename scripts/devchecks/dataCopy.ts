/**
 * The copy of a data directory the developer checks work on (design 2026-11-26-review-signals-design.md
 * §6, ruling R26). The live data directory is only ever read: the database is copied with `VACUUM INTO`
 * and the other files next to it (a clone on APFS), into a temporary directory that is removed at the end
 * unless it is kept. Runs then go through a real `Supervisor` on the copy (`serveCopy`).
 *
 * How the live database is read without writing to its folder:
 * - while a server has it open (its `-shm` file exists), through a read-only connection: SQLite needs
 *   nothing it does not find there, and the snapshot is consistent with the server's writes;
 * - otherwise its file (and a `-wal` left by a crash) is copied byte for byte into the copy's folder and
 *   `VACUUM INTO` runs from there. Opening the live file itself, even read-only, would create the `-wal`
 *   and `-shm` files next to it.
 */
import { randomBytes } from 'node:crypto';
import { chmodSync, constants, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createRuntime } from '../../src/api/main.js';
import { PROVIDER_IDS, type ModelRef, type ProviderId } from '../../src/core/config/schema.js';
import type { ResearchDeps } from '../../src/core/research/deps.js';
import type { Store } from '../../src/core/store/db.js';

export const DB_FILE = 'bif.db';
/** What is not copied from the root of the data directory: the database (copied apart) and the browser's own state. */
const NOT_COPIED = new Set([DB_FILE, `${DB_FILE}-wal`, `${DB_FILE}-shm`, `${DB_FILE}-journal`, 'browser-profile']);

/** This checkout: a manifest or report is never written into it. */
export const REPO_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export type DataCopy = { dir: string; dbPath: string; cleanup(): void };

const quote = (s: string) => `'${s.replaceAll("'", "''")}'`;

/** Whether `path` is `dir` or inside it. */
function isInside(path: string, dir: string): boolean {
  const rel = relative(resolve(dir), resolve(path));
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

function vacuumInto(from: string, to: string, readOnly: boolean): void {
  const db = new DatabaseSync(from, { readOnly });
  try {
    db.exec(`VACUUM INTO ${quote(to)}`);
  } finally {
    db.close();
  }
}

/** Gives the owner write access to everything in the copy (copied files keep the live files' modes, which may be read-only). */
function makeWritable(dir: string): void {
  chmodSync(dir, statSync(dir).mode | 0o700);
  for (const rel of readdirSync(dir, { recursive: true })) {
    const p = join(dir, String(rel));
    const st = statSync(p);
    chmodSync(p, st.mode | (st.isDirectory() ? 0o700 : 0o600));
  }
}

/**
 * Points the copy's persona files at the copy. A persona row holds the absolute path of its agent.md,
 * which a persona run reads and, when the file is missing, writes: on the copy it must never be the
 * live file. A path inside the live directory moves with it; one outside it gets a place in the copy
 * (the file is copied there when it exists, and is otherwise compiled there from the row on first use).
 */
function relocatePersonaFiles(copyDb: string, source: string, dir: string): void {
  const db = new DatabaseSync(copyDb);
  try {
    const rows = db.prepare('SELECT id, agent_md_path AS path FROM personas').all() as Array<{ id: string; path: string | null }>;
    const update = db.prepare('UPDATE personas SET agent_md_path = ? WHERE id = ?');
    for (const { id, path } of rows) {
      if (!path) continue;
      const abs = resolve(path);
      if (isInside(abs, source)) {
        update.run(join(dir, relative(source, abs)), id);
        continue;
      }
      const moved = join(dir, 'external-persona-files', id, basename(abs));
      mkdirSync(dirname(moved), { recursive: true });
      if (existsSync(abs)) copyFileSync(abs, moved);
      update.run(moved, id);
    }
  } finally {
    db.close();
  }
}

/**
 * Copies the data directory `source` into a new temporary directory and answers where. Never writes
 * `source`, and refuses a temporary folder inside it or this checkout (`tempRoot`). `keep`: `cleanup` leaves
 * the copy in place (the caller prints where it is). `checkoutDir`: as for `checkOutputPath`.
 */
export function copyDataDir(source: string, opts: { keep?: boolean; checkoutDir?: string } = {}): DataCopy {
  const from = resolve(source);
  const liveDb = join(from, DB_FILE);
  if (!existsSync(liveDb)) throw new Error(`no ${DB_FILE} in ${from}: --data must name a BIF data directory`);
  const dir = mkdtempSync(join(tempRoot(from, opts.checkoutDir), 'bif-devcheck-'));
  try {
    cpSync(from, dir, {
      recursive: true,
      mode: constants.COPYFILE_FICLONE,
      // Regular files and folders only: a symbolic link would lead a write on the copy back to the live
      // files, and a socket (a browser profile's lock) cannot be copied.
      filter: (src) => {
        const rel = relative(from, src);
        if (rel === '') return true;
        if (!rel.includes(sep) && NOT_COPIED.has(rel)) return false;
        const st = lstatSync(src);
        return st.isFile() || st.isDirectory();
      },
    });
    makeWritable(dir);
    const dbPath = join(dir, DB_FILE);
    if (existsSync(`${liveDb}-shm`)) vacuumInto(liveDb, dbPath, true);
    else {
      // Copied byte for byte, then made writable: a `-wal` left by a crash is replayed into the staged file.
      const staging = mkdtempSync(join(dir, '.staging-'));
      for (const name of [DB_FILE, `${DB_FILE}-wal`].filter((n) => existsSync(join(from, n)))) {
        copyFileSync(join(from, name), join(staging, name));
        chmodSync(join(staging, name), 0o600);
      }
      vacuumInto(join(staging, DB_FILE), dbPath, false);
      rmSync(staging, { recursive: true, force: true });
    }
    relocatePersonaFiles(dbPath, from, dir);
    return { dir, dbPath, cleanup: () => (opts.keep ? undefined : rmSync(dir, { recursive: true, force: true })) };
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

/**
 * The path as the file system sees it: the real path of its nearest existing folder (symbolic links resolved,
 * a dangling one to the target it would create, names spelled as stored, so another case on a
 * case-insensitive file system is the same folder), with the parts that do not exist yet appended.
 */
function realPathOf(path: string): string {
  let existing = resolve(path);
  const rest: string[] = [];
  for (let links = 0; !existsSync(existing); ) {
    // A link to something that does not exist yet: writing through it creates its target.
    if (lstatSync(existing, { throwIfNoEntry: false })?.isSymbolicLink() && links++ < 40) {
      existing = resolve(dirname(existing), readlinkSync(existing));
      continue;
    }
    const up = dirname(existing);
    if (up === existing) break;
    rest.unshift(basename(existing));
    existing = up;
  }
  return join(realpathSync.native(existing), ...rest);
}

/** Why `abs` (a path as named) must not be written: its name is inside the live data directory or this checkout as named. */
function namedReason(abs: string, liveDataDir: string, checkoutDir: string): string | undefined {
  if (isInside(abs, resolve(liveDataDir))) return `inside the live data directory ${resolve(liveDataDir)}`;
  if (isInside(abs, resolve(checkoutDir))) return `inside this checkout (${resolve(checkoutDir)})`;
  return undefined;
}

/** Why `real` (a real path) must not be written: it is inside the live data directory or this checkout. */
function protectedReason(real: string, liveDataDir: string, checkoutDir: string): string | undefined {
  if (isInside(real, realPathOf(liveDataDir))) return `inside the live data directory ${resolve(liveDataDir)}`;
  if (isInside(real, realPathOf(checkoutDir))) return `inside this checkout (${resolve(checkoutDir)})`;
  return undefined;
}

/**
 * Refuses a file the script would write (`--out`, `--json`) inside the live data directory or this
 * checkout: manifests and reports go outside both (design §8). Compared by name and by real path, so a name
 * inside either is refused even where a link in it leads outside, and an alias (a symbolic link to either, or
 * to a folder above it, or another case of its name) is refused too.
 * `checkoutDir`: this checkout (tests name another folder instead of linking to the real one).
 */
export function checkOutputPath(path: string, liveDataDir: string, checkoutDir: string = REPO_DIR): string {
  const abs = resolve(path);
  // By its name too: a name in either folder is theirs, wherever a link in it leads (council round 6, test-value/F32).
  const why = namedReason(abs, liveDataDir, checkoutDir) ?? protectedReason(realPathOf(abs), liveDataDir, checkoutDir);
  if (why) throw new Error(`${path} is ${why}: write it somewhere else`);
  return abs;
}

/** `dev:ino` of every regular file in `dir` and below (links are not followed). */
function inodesIn(dir: string): Set<string> {
  const out = new Set<string>();
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const st = lstatSync(join(d, name), { bigint: true });
      if (st.isDirectory()) walk(join(d, name));
      else if (st.isFile()) out.add(`${st.dev}:${st.ino}`);
    }
  };
  if (existsSync(dir)) walk(realpathSync.native(dir));
  return out;
}

/**
 * Writes a file a check script makes (a manifest, a report): the one way they write a file. Refused, with
 * nothing written, when the destination is in the live data directory or this checkout (`checkOutputPath`,
 * then the real path of its folder), or when an existing destination shares its file with another name (a
 * hard link, which could be a live file) or is a live file under another name. The text goes to a new file
 * in the destination's folder, which then replaces the destination's name: a file that is already there is
 * never opened, so whatever else names it is left as it was.
 */
export function writeOutputFile(path: string, text: string, liveDataDir: string, checkoutDir: string = REPO_DIR): string {
  const abs = checkOutputPath(path, liveDataDir, checkoutDir);
  const dir = realpathSync.native(dirname(abs));
  const why = protectedReason(dir, liveDataDir, checkoutDir);
  if (why) throw new Error(`${path} is ${why}: write it somewhere else`);
  const target = join(dir, basename(abs));
  const st = lstatSync(target, { throwIfNoEntry: false, bigint: true });
  if (st && !st.isSymbolicLink()) {
    if (!st.isFile()) throw new Error(`${path} is not a regular file: write it somewhere else`);
    if (st.nlink > 1n) throw new Error(`${path} has other names (a hard link): write it somewhere else`);
    if (inodesIn(liveDataDir).has(`${st.dev}:${st.ino}`)) throw new Error(`${path} is a file of the live data directory: write it somewhere else`);
  }
  const temp = join(dir, `.${basename(abs)}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    writeFileSync(temp, text, { flag: 'wx', mode: 0o644 });
    renameSync(temp, target);
  } catch (e) {
    rmSync(temp, { force: true });
    throw e;
  }
  return abs;
}

/**
 * The folder temporary copies go in: the system's temporary folder by its real path, refused when it is inside
 * the live data directory or this checkout (`TMPDIR` pointing there), before anything is made in it.
 */
function tempRoot(liveDataDir: string, checkoutDir: string = REPO_DIR): string {
  const root = realPathOf(tmpdir());
  const why = protectedReason(root, liveDataDir, checkoutDir);
  if (why) throw new Error(`the temporary folder ${tmpdir()} is ${why}: set TMPDIR to a folder outside both`);
  return root;
}

/** BIF's runtime on the copy: the research dependencies the checks run with, and how to close it. */
export type CopyRuntime = { deps: ResearchDeps; store: Store; close(): Promise<void> };

/**
 * Builds BIF's runtime on the copy (the configuration of `configPath`, or the defaults when there is no such
 * file, with its data directory replaced by the copy). With `serve` (`--real`) its MCP endpoint listens on a
 * free local port, so real agent runs can call their tools; without it nothing can reach the tools and the
 * runtime is only read (the plan). No scheduler, no resume of interrupted work and no escalations: nothing
 * runs but what the script starts.
 */
export async function openCopyRuntime(copy: Pick<DataCopy, 'dir'>, configPath: string, opts: { serve: boolean }): Promise<CopyRuntime> {
  const runtime = createRuntime({ configPath, dataDir: copy.dir, port: 0 });
  const server = opts.serve
    ? await new Promise<ReturnType<typeof serve>>((ok, fail) => {
        const s = serve({ fetch: runtime.app.fetch, port: 0, hostname: '127.0.0.1' }, () => ok(s));
        s.once('error', fail);
      })
    : undefined;
  if (server) runtime.setListeningPort((server.address() as AddressInfo).port);
  return {
    deps: runtime.research,
    store: runtime.store,
    close: async () => {
      await runtime.supervisor.stopRuns();
      if (server) await new Promise<void>((r) => server.close(() => r()));
      await runtime.supervisor.close();
      runtime.store.close();
    },
  };
}

/** Where a check script writes, and how it opens the copy's runtime (tests pass one with fake agents). */
export type CliIo = {
  out: (line: string) => void;
  err: (line: string) => void;
  open?: (copy: DataCopy, configPath: string, opts: { serve: boolean }) => Promise<CopyRuntime>;
};

export const consoleIo: CliIo = { out: (l) => console.log(l), err: (l) => console.error(l) };

/** A `<provider>/<model>` argument. */
export function parseModel(v: string): ModelRef {
  const [provider, ...rest] = v.split('/');
  if (!PROVIDER_IDS.includes(provider as ProviderId) || !rest.length) throw new Error(`a model is <provider>/<model> with a provider of ${PROVIDER_IDS.join(', ')} (got '${v}')`);
  return { provider: provider as ProviderId, model: rest.join('/') };
}
