/**
 * Developer checks (design 2026-11-26-review-signals-design.md §6, R26): the scripts work on a copy of the
 * data directory and never write the live one.
 */
import { chmodSync, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { snapshot } from './helpers.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkOutputPath, copyDataDir, REPO_DIR, writeOutputFile } from '../../../scripts/devchecks/dataCopy.js';
import { openStore, type Store } from '../../../src/core/store/db.js';
import { PERSONA_FIELDS } from '../../../src/core/scoring/criteria.js';

const T0 = '2026-11-26T10:00:00.000Z';
const dirs: string[] = [];
const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
  for (const d of dirs.splice(0)) {
    if (process.platform !== 'win32') chmodTree(d, 0o755, 0o644);
    rmSync(d, { recursive: true, force: true });
  }
});

function chmodTree(dir: string, dirMode: number, fileMode: number): void {
  if (!existsSync(dir)) return;
  chmodSync(dir, dirMode);
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = lstatSync(p);
    if (st.isSymbolicLink()) continue; // never follow a link out of the test's folder
    if (st.isDirectory()) chmodTree(p, dirMode, fileMode);
    else chmodSync(p, fileMode);
  }
}

/** A data directory: a database with a workspace and a persona whose agent.md is inside it, an artifact file, a calibration file, a browser profile. */
function liveDataDir(): { dir: string; store: Store } {
  const dir = mkdtempSync(join(tmpdir(), 'bif-live-'));
  dirs.push(dir);
  const store = openStore(join(dir, 'bif.db'));
  store.workspaces.insert({ id: 'ws_a', name: 'Acme', sector: 'saas', createdAt: T0 });
  const profile = Object.fromEntries(PERSONA_FIELDS.map((f) => [f, { value: f, confidence: 0.7, evidence: [] }]));
  store.personas.insert({ id: 'per_smb', workspaceId: 'ws_a', slug: 'smb', segment: 'smb', profile, version: 1, status: 'verified', agentMdPath: join(dir, 'personas', 'smb.md') });
  store.personas.insert({ id: 'per_out', workspaceId: 'ws_a', slug: 'out', segment: 'out', profile, version: 1, status: 'verified', agentMdPath: join(tmpdir(), 'bif-nowhere', 'out.md') });
  mkdirSync(join(dir, 'personas'));
  writeFileSync(join(dir, 'personas', 'smb.md'), '# smb persona');
  mkdirSync(join(dir, 'ws_a', 'artifacts', 'ab'), { recursive: true });
  writeFileSync(join(dir, 'ws_a', 'artifacts', 'ab', 'abcdef.txt'), 'evidence bytes');
  mkdirSync(join(dir, 'ws_a', 'calibration'), { recursive: true });
  writeFileSync(join(dir, 'ws_a', 'calibration', 'reviewer.md'), 'calibration note');
  mkdirSync(join(dir, 'browser-profile'));
  writeFileSync(join(dir, 'browser-profile', 'Cookies'), 'browser state');
  return { dir, store };
}

describe('copyDataDir', () => {
  it('copies the database and the files into a new directory and leaves the live one byte-identical, even when it cannot be written', () => {
    const live = liveDataDir();
    live.store.close();
    const before = snapshot(live.dir);
    // Nothing in the live directory may be written: any attempt would fail.
    if (process.platform !== 'win32') chmodTree(live.dir, 0o555, 0o444);

    const copy = copyDataDir(live.dir);
    dirs.push(copy.dir);
    expect(snapshot(live.dir)).toEqual(before);
    expect(readdirSync(live.dir).sort()).toEqual(Object.keys(before).filter((k) => !k.includes('/')).concat(['browser-profile', 'personas', 'ws_a']).sort());

    const store = openStore(copy.dbPath);
    opened.push(store);
    expect(store.workspaces.get('ws_a')?.name).toBe('Acme');
    expect(readFileSync(join(copy.dir, 'ws_a', 'artifacts', 'ab', 'abcdef.txt'), 'utf8')).toBe('evidence bytes');
    expect(readFileSync(join(copy.dir, 'ws_a', 'calibration', 'reviewer.md'), 'utf8')).toBe('calibration note');
    expect(existsSync(join(copy.dir, 'browser-profile'))).toBe(false);
    // A persona's agent.md is the copy's file, never the live one; one kept elsewhere gets a place in the copy.
    expect(store.personas.get('per_smb')!.agentMdPath).toBe(join(copy.dir, 'personas', 'smb.md'));
    expect(readFileSync(store.personas.get('per_smb')!.agentMdPath, 'utf8')).toBe('# smb persona');
    expect(store.personas.get('per_out')!.agentMdPath.startsWith(copy.dir)).toBe(true);

    store.close();
    opened.pop();
    copy.cleanup();
    expect(existsSync(copy.dir)).toBe(false);
  });

  it('reads a database a server holds open, with the writes still in its write-ahead log', () => {
    const live = liveDataDir();
    live.store.workspaces.insert({ id: 'ws_late', name: 'Late', sector: 'saas', createdAt: T0 });
    expect(existsSync(join(live.dir, 'bif.db-shm'))).toBe(true);
    const copy = copyDataDir(live.dir, { keep: true });
    dirs.push(copy.dir);
    const store = openStore(copy.dbPath);
    opened.push(store);
    expect(store.workspaces.get('ws_late')?.name).toBe('Late');
    copy.cleanup();
    expect(existsSync(copy.dir)).toBe(true); // kept
    live.store.close();
  });

  it('does not follow or copy a symbolic link in the live directory, to a file or to a folder', () => {
    const live = liveDataDir();
    live.store.close();
    const outside = mkdtempSync(join(tmpdir(), 'bif-outside-'));
    dirs.push(outside);
    writeFileSync(join(outside, 'secret.txt'), 'outside bytes');
    symlinkSync(join(outside, 'secret.txt'), join(live.dir, 'ws_a', 'linked.txt'));
    symlinkSync(outside, join(live.dir, 'ws_a', 'linked-dir'));
    const copy = copyDataDir(live.dir);
    dirs.push(copy.dir);
    expect(existsSync(join(copy.dir, 'ws_a', 'linked.txt'))).toBe(false);
    expect(() => lstatSync(join(copy.dir, 'ws_a', 'linked-dir'))).toThrow();
    expect(readdirSync(outside)).toEqual(['secret.txt']);
    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('outside bytes');
  });

  it('a -wal left by a crash (no -shm) is replayed: rows not yet checkpointed are in the copy, and the live folder gains no file', () => {
    const live = liveDataDir();
    live.store.workspaces.insert({ id: 'ws_wal', name: 'Only in the WAL', sector: 'saas', createdAt: T0 });
    // What a crash leaves: the database and its write-ahead log as they are now, without the -shm.
    const crashed = mkdtempSync(join(tmpdir(), 'bif-crashed-'));
    dirs.push(crashed);
    copyFileSync(join(live.dir, 'bif.db'), join(crashed, 'bif.db'));
    copyFileSync(join(live.dir, 'bif.db-wal'), join(crashed, 'bif.db-wal'));
    live.store.close();
    const before = readdirSync(crashed).sort();
    expect(before).toEqual(['bif.db', 'bif.db-wal']);
    // The database file alone does not hold the row yet.
    const bare = mkdtempSync(join(tmpdir(), 'bif-bare-'));
    dirs.push(bare);
    copyFileSync(join(crashed, 'bif.db'), join(bare, 'bif.db'));
    const bareStore = openStore(join(bare, 'bif.db'));
    expect(bareStore.workspaces.get('ws_wal')).toBeUndefined();
    bareStore.close();

    const copy = copyDataDir(crashed);
    dirs.push(copy.dir);
    const store = openStore(copy.dbPath);
    opened.push(store);
    expect(store.workspaces.get('ws_wal')?.name).toBe('Only in the WAL');
    expect(readdirSync(crashed).sort()).toEqual(before);
  });

  it('copies a persona file kept outside the data directory into the copy, and leaves the original as it was', () => {
    const live = liveDataDir();
    const elsewhere = mkdtempSync(join(tmpdir(), 'bif-elsewhere-'));
    dirs.push(elsewhere);
    writeFileSync(join(elsewhere, 'out.md'), '# out persona');
    live.store.personas.update('per_out', { agentMdPath: join(elsewhere, 'out.md') });
    live.store.close();
    const copy = copyDataDir(live.dir);
    dirs.push(copy.dir);
    const store = openStore(copy.dbPath);
    opened.push(store);
    const moved = store.personas.get('per_out')!.agentMdPath;
    expect(moved.startsWith(copy.dir)).toBe(true);
    expect(readFileSync(moved, 'utf8')).toBe('# out persona');
    expect(readdirSync(elsewhere)).toEqual(['out.md']);
    expect(readFileSync(join(elsewhere, 'out.md'), 'utf8')).toBe('# out persona');
  });

  it('refuses a directory without a database', () => {
    const empty = mkdtempSync(join(tmpdir(), 'bif-empty-'));
    dirs.push(empty);
    expect(() => copyDataDir(empty)).toThrow(/no bif\.db/);
  });
});

describe('checkOutputPath', () => {
  it('refuses a manifest or report inside the live data directory or this checkout', () => {
    const live = mkdtempSync(join(tmpdir(), 'bif-live-'));
    dirs.push(live);
    expect(() => checkOutputPath(join(live, 'cases.json'), live)).toThrow(/live data directory/);
    expect(() => checkOutputPath(join(REPO_DIR, 'cases.json'), live)).toThrow(/checkout/);
    const elsewhere = join(tmpdir(), 'bif-cases.json');
    expect(checkOutputPath(elsewhere, live)).toBe(elsewhere);
  });

  it('compares real paths: a symlinked alias of the live directory, of a folder above it or of this checkout is refused', () => {
    const base = mkdtempSync(join(tmpdir(), 'bif-alias-'));
    dirs.push(base);
    const live = join(base, 'data');
    mkdirSync(live);
    const alias = join(base, 'alias');
    symlinkSync(live, alias, 'dir');
    const parentAlias = join(tmpdir(), `bif-alias-parent-${Date.now()}`);
    symlinkSync(base, parentAlias, 'dir');
    dirs.push(parentAlias);
    // A stand-in for this checkout (never a link to the real one: a test's cleanup must not reach it).
    const checkout = join(base, 'checkout');
    mkdirSync(checkout);
    const repoAlias = join(base, 'repo');
    symlinkSync(checkout, repoAlias, 'dir');
    // The destination through an alias, in a folder that does not exist yet too.
    expect(() => checkOutputPath(join(alias, 'cases.json'), live)).toThrow(/live data directory/);
    expect(() => checkOutputPath(join(alias, 'new', 'deeper', 'cases.json'), live)).toThrow(/live data directory/);
    expect(() => checkOutputPath(join(parentAlias, 'data', 'cases.json'), live)).toThrow(/live data directory/);
    // The live directory named through an alias, the destination by its real path.
    expect(() => checkOutputPath(join(live, 'cases.json'), alias)).toThrow(/live data directory/);
    expect(() => checkOutputPath(join(repoAlias, 'cases.json'), live, checkout)).toThrow(/checkout/);
    // On a case-insensitive file system, another spelling of the same folder.
    const upper = join(base, 'DATA');
    if (existsSync(upper)) expect(() => checkOutputPath(join(upper, 'cases.json'), live)).toThrow(/live data directory/);
    // A link (outside) to a file not yet in the live directory: writing through it would create it there.
    const dangling = join(base, 'report.json');
    symlinkSync(join(live, 'not-yet.json'), dangling);
    expect(() => checkOutputPath(dangling, live)).toThrow(/live data directory/);
    // A sibling of the live directory is fine.
    expect(checkOutputPath(join(alias, '..', 'cases.json'), live)).toBe(join(base, 'cases.json'));
  });
});

describe('writeOutputFile (council round 5, correctness/F11 = privacy/F9, privacy/F11)', () => {
  /** A live data directory, a stand-in checkout and a folder for reports, all in one temporary folder. */
  function places() {
    const base = mkdtempSync(join(tmpdir(), 'bif-write-'));
    dirs.push(base);
    const live = join(base, 'data');
    const checkout = join(base, 'checkout');
    const reports = join(base, 'reports');
    for (const d of [live, checkout, reports]) mkdirSync(d);
    writeFileSync(join(live, 'bif.db'), 'LIVE DATABASE');
    mkdirSync(join(live, 'artifacts'));
    writeFileSync(join(live, 'artifacts', 'a.txt'), 'LIVE ARTIFACT');
    return { base, live, checkout, reports };
  }

  it('writes a new file and replaces an existing one by its name, leaving no temporary file', () => {
    const p = places();
    const out = join(p.reports, 'report.json');
    expect(writeOutputFile(out, 'one', p.live, p.checkout)).toBe(out);
    expect(readFileSync(out, 'utf8')).toBe('one');
    writeOutputFile(out, 'two', p.live, p.checkout);
    expect(readFileSync(out, 'utf8')).toBe('two');
    expect(readdirSync(p.reports)).toEqual(['report.json']);
  });

  it('refuses a destination that is a hard link to a live file, and leaves the live file as it was', () => {
    const p = places();
    const linked = join(p.reports, 'report.json');
    linkSync(join(p.live, 'artifacts', 'a.txt'), linked);
    expect(() => writeOutputFile(linked, 'REPORT', p.live, p.checkout)).toThrow(/hard link/);
    expect(readFileSync(join(p.live, 'artifacts', 'a.txt'), 'utf8')).toBe('LIVE ARTIFACT');
    // Any other hard link too: the file it shares could be a live file the check cannot see.
    const other = join(p.base, 'elsewhere.txt');
    writeFileSync(other, 'OTHER');
    const second = join(p.reports, 'second.json');
    linkSync(other, second);
    expect(() => writeOutputFile(second, 'REPORT', p.live, p.checkout)).toThrow(/hard link/);
    expect(readFileSync(other, 'utf8')).toBe('OTHER');
    expect(readdirSync(p.reports).sort()).toEqual(['report.json', 'second.json']);
  });

  it('refuses a destination in the live directory or the checkout, by any name, before writing anything', () => {
    const p = places();
    const before = snapshot(p.live);
    for (const [path, why] of [
      [join(p.live, 'report.json'), /live data directory/],
      [join(p.live, 'bif.db'), /live data directory/],
      [join(p.checkout, 'report.json'), /checkout/],
    ] as const) expect(() => writeOutputFile(path, 'REPORT', p.live, p.checkout)).toThrow(why);
    // A folder that is an alias of the live directory.
    const alias = join(p.base, 'alias');
    symlinkSync(p.live, alias, 'dir');
    expect(() => writeOutputFile(join(alias, 'report.json'), 'REPORT', p.live, p.checkout)).toThrow(/live data directory/);
    expect(snapshot(p.live)).toEqual(before);
    expect(readdirSync(p.checkout)).toEqual([]);
  });

  it('refuses a name in the live directory that links outside it (council round 6, test-value/F32): by its name, before writing', () => {
    const p = places();
    // A folder of the live directory that is a link to a folder outside it (all in this test's temporary folder).
    const outside = join(p.base, 'outside');
    mkdirSync(outside);
    symlinkSync(outside, join(p.live, 'out'), 'dir');
    const before = snapshot(p.live);
    for (const path of [join(p.live, 'out', 'report.json'), join(p.live, 'out', 'new', 'report.json')]) {
      expect(() => checkOutputPath(path, p.live, p.checkout)).toThrow(/live data directory/);
      expect(() => writeOutputFile(path, 'REPORT', p.live, p.checkout)).toThrow(/live data directory/);
    }
    expect(readdirSync(outside)).toEqual([]);
    expect(snapshot(p.live)).toEqual(before);
    // The same folder named from outside is fine.
    expect(writeOutputFile(join(outside, 'report.json'), 'REPORT', p.live, p.checkout)).toBe(join(outside, 'report.json'));
  });

  it('copyDataDir refuses a temporary folder inside the live directory or the checkout before making anything in it', () => {
    const p = places();
    const store = openStore(join(p.base, 'live2', 'bif.db'));
    store.close();
    const live = join(p.base, 'live2');
    const before = snapshot(live);
    const saved = process.env.TMPDIR;
    try {
      for (const [tmp, why] of [
        [live, /live data directory/],
        [join(live, 'tmp'), /live data directory/],
        [p.checkout, /checkout/],
      ] as const) {
        mkdirSync(tmp, { recursive: true });
        process.env.TMPDIR = tmp;
        expect(() => copyDataDir(live, { checkoutDir: p.checkout })).toThrow(why);
      }
      // TMPDIR naming the live directory through an alias.
      const alias = join(p.base, 'tmp-alias');
      symlinkSync(live, alias, 'dir');
      process.env.TMPDIR = alias;
      expect(() => copyDataDir(live, { checkoutDir: p.checkout })).toThrow(/live data directory/);
    } finally {
      if (saved === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = saved;
    }
    expect(readdirSync(join(live, 'tmp'))).toEqual([]);
    expect(readdirSync(p.checkout)).toEqual([]);
    rmSync(join(live, 'tmp'), { recursive: true });
    expect(snapshot(live)).toEqual(before);
  });
});
