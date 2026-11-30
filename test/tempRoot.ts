/**
 * Where a vitest run's temporary files go, and how they are removed (`test/globalSetup.ts`, `test/setup.ts`).
 *
 * A run makes one folder `<os.tmpdir()>/bif-test-<pid>-<time>/` and points `TMPDIR`, `TMP` and `TEMP` at it, so
 * every `os.tmpdir()` of the run (each test file, the code under test, the scripts and CLIs a test starts) lands
 * inside it. Each test file gets a folder of its own in it, removed after the file; the run's folder is removed at
 * the end. Nothing outside the run's folder is ever removed, and a symbolic link is never followed: a link is
 * removed as a link, its target stays.
 */
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

/** The run's folder name: `bif-test-<pid>-<time in base 36>`, short (a socket path has a length limit). */
export const RUN_ROOT_NAME = /^bif-test-\d+-[0-9a-z]+$/;
/** The per-file folders inside the run's folder. */
const FILE_DIR_PREFIX = 'f-';
/** One line per test file: the bytes its folder held before it was removed. */
const LEDGER = '.usage';

export const TEMP_ENV_KEYS = ['TMPDIR', 'TMP', 'TEMP'] as const;

/** Points the temporary folder of this process (and of everything it starts from now on) at `dir`. */
export function pointTempAt(dir: string): void {
  for (const key of TEMP_ENV_KEYS) process.env[key] = dir;
}

/** Makes the run's folder in `base` (the system's temporary folder) and answers its path. */
export function makeRunRoot(base: string, pid = process.pid, now = Date.now()): string {
  const root = join(base, `bif-test-${pid}-${now.toString(36)}`);
  mkdirSync(root, { mode: 0o700 });
  return root;
}

/** A new folder for one test file inside the run's folder. */
export function makeFileDir(root: string): string {
  return mkdtempSync(join(root, FILE_DIR_PREFIX));
}

/** The bytes under `path`, counting a symbolic link as itself and never following it. */
export function sizeOf(path: string): number {
  let st;
  try {
    st = lstatSync(path);
  } catch {
    return 0; // removed while it was counted
  }
  if (!st.isDirectory()) return st.size;
  let total = 0;
  let names: string[] = [];
  try {
    names = readdirSync(path);
  } catch {
    return 0;
  }
  for (const name of names) total += sizeOf(join(path, name));
  return total;
}

/** Why `root` is not a run folder that may be removed (`base`: the system's temporary folder), or undefined. */
export function runRootRefusal(root: string, base: string): string | undefined {
  const abs = resolve(root);
  if (dirname(abs) !== resolve(base)) return `${abs} is not directly inside ${base}`;
  if (!RUN_ROOT_NAME.test(basename(abs))) return `${abs} is not named like a test run's folder`;
  return folderRefusal(abs);
}

/** Why `dir` is not a test file's folder of the run `root` that may be removed, or undefined. */
export function fileDirRefusal(dir: string, root: string): string | undefined {
  const abs = resolve(dir);
  if (dirname(abs) !== resolve(root)) return `${abs} is not directly inside ${root}`;
  if (!basename(abs).startsWith(FILE_DIR_PREFIX)) return `${abs} is not a test file's folder`;
  return folderRefusal(abs);
}

function folderRefusal(abs: string): string | undefined {
  const st = lstatSync(abs, { throwIfNoEntry: false });
  if (!st) return undefined; // already gone: removing it is a no-op
  if (st.isSymbolicLink()) return `${abs} is a symbolic link`;
  if (!st.isDirectory()) return `${abs} is not a folder`;
  return undefined;
}

/** Removes a folder and everything in it; links inside are removed as links (`rmSync` never follows them). */
function removeFolder(abs: string): void {
  rmSync(abs, { recursive: true, force: true, maxRetries: 3 });
}

/**
 * Removes a test file's folder after recording its size in the run's ledger. Answers what it could not do
 * (a file still open on Windows), or undefined; the run's teardown removes what is left.
 */
export function removeFileDir(dir: string, root: string): string | undefined {
  const why = fileDirRefusal(dir, root);
  if (why) return `not removed: ${why}`;
  try {
    appendFileSync(join(root, LEDGER), `${sizeOf(dir)}\t${basename(dir)}\n`);
    removeFolder(resolve(dir));
    return undefined;
  } catch (e) {
    return `not removed yet: ${(e as Error).message}`;
  }
}

export type RunUsage = { files: number; filesBytes: number; largestFileBytes: number; leftBytes: number };

/** The run's temporary usage: what each test file's folder held when it was removed, and what is left now. */
export function runUsage(root: string): RunUsage {
  const ledger = join(root, LEDGER);
  const sizes = existsSync(ledger)
    ? readFileSync(ledger, 'utf8').split('\n').filter(Boolean).map((l) => Number(l.split('\t')[0]))
    : [];
  return {
    files: sizes.length,
    filesBytes: sizes.reduce((a, b) => a + b, 0),
    largestFileBytes: sizes.reduce((a, b) => Math.max(a, b), 0),
    leftBytes: sizeOf(root),
  };
}

/** Removes the run's folder; throws (removing nothing) when `root` is not one (`runRootRefusal`). */
export function removeRunRoot(root: string, base: string): void {
  const why = runRootRefusal(root, base);
  if (why) throw new Error(`refusing to remove the test run's temporary folder: ${why}`);
  removeFolder(resolve(root));
}

export const mib = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
