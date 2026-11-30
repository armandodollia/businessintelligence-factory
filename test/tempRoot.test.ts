import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { describe, expect, inject, it } from 'vitest';
import type { TestProject } from 'vitest/node';
import globalSetup from './globalSetup.js';
import { fileDirRefusal, makeFileDir, makeRunRoot, removeFileDir, removeRunRoot, RUN_ROOT_NAME, runRootRefusal, runUsage, sizeOf } from './tempRoot.js';

/** A run folder with a file, a nested folder, and links leading out of it to `outside`. */
function populated(root: string, outside: string): void {
  writeFileSync(join(root, 'a.bin'), Buffer.alloc(1000));
  mkdirSync(join(root, 'nested'));
  writeFileSync(join(root, 'nested', 'b.bin'), Buffer.alloc(24));
  symlinkSync(outside, join(root, 'nested', 'out-dir'), 'dir');
  symlinkSync(join(outside, 'keep.txt'), join(root, 'out-file'));
}

function outsideFolder(base: string): string {
  const outside = mkdtempSync(join(base, 'outside-'));
  writeFileSync(join(outside, 'keep.txt'), 'kept');
  return outside;
}

describe('test temp folders', () => {
  it('this file runs with its temporary folder inside the run folder, which is inside the system one', () => {
    const root = inject('bifTestTmpRoot');
    expect(RUN_ROOT_NAME.test(basename(root))).toBe(true);
    expect(dirname(tmpdir())).toBe(root);
    for (const key of ['TMPDIR', 'TMP', 'TEMP']) expect(process.env[key]).toBe(tmpdir());
  });

  it('the global setup points the temp folder at a new run folder, and its teardown removes it without following links', () => {
    const base = mkdtempSync(join(tmpdir(), 'base-'));
    const outside = outsideFolder(base);
    const before = process.env.TMPDIR;
    let provided: string | undefined;
    const project = { provide: (_: string, v: string) => (provided = v) } as unknown as TestProject;
    process.env.TMPDIR = base;
    const teardown = globalSetup(project);
    const root = provided!;
    expect(dirname(root)).toBe(base);
    expect(process.env.TMPDIR).toBe(root);
    expect(tmpdir()).toBe(root);
    populated(root, outside);
    teardown();
    expect(existsSync(root)).toBe(false);
    expect(process.env.TMPDIR).toBe(base);
    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('kept');
    process.env.TMPDIR = before;
  });

  it('a test file folder is measured into the ledger and removed; the run usage adds them up', () => {
    const base = mkdtempSync(join(tmpdir(), 'base-'));
    const outside = outsideFolder(base);
    const root = makeRunRoot(base);
    const one = makeFileDir(root);
    populated(one, outside);
    const two = makeFileDir(root);
    writeFileSync(join(two, 'c.bin'), Buffer.alloc(500));
    expect(removeFileDir(one, root)).toBeUndefined();
    expect(removeFileDir(two, root)).toBeUndefined();
    expect(existsSync(one)).toBe(false);
    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('kept');
    const usage = runUsage(root);
    expect(usage.files).toBe(2);
    // the links count as themselves, their targets are not counted
    expect(usage.filesBytes).toBeGreaterThanOrEqual(1524);
    expect(usage.filesBytes).toBeLessThan(1524 + 1000);
    expect(usage.largestFileBytes).toBeGreaterThanOrEqual(1024);
    removeRunRoot(root, base);
    expect(existsSync(root)).toBe(false);
  });

  it('refuses to remove anything that is not a run folder or a file folder of it', () => {
    const base = mkdtempSync(join(tmpdir(), 'base-'));
    const outside = outsideFolder(base);
    const root = makeRunRoot(base);
    // not directly in the base, not named like a run, a link named like a run
    expect(runRootRefusal(join(base, 'x', 'bif-test-1-a'), base)).toMatch(/not directly inside/);
    expect(runRootRefusal(outside, base)).toMatch(/not named like/);
    const link = join(base, 'bif-test-1-zz');
    symlinkSync(outside, link, 'dir');
    expect(runRootRefusal(link, base)).toMatch(/symbolic link/);
    expect(() => removeRunRoot(link, base)).toThrow(/refusing/);
    expect(() => removeRunRoot(outside, base)).toThrow(/refusing/);
    expect(runRootRefusal(join(root, '..', basename(root)), base)).toBeUndefined();
    // a file folder must be a direct `f-` child of the run folder, and a real folder
    expect(fileDirRefusal(outside, root)).toMatch(/not directly inside/);
    mkdirSync(join(root, 'other'));
    expect(fileDirRefusal(join(root, 'other'), root)).toMatch(/not a test file's folder/);
    symlinkSync(outside, join(root, 'f-link'), 'dir');
    expect(removeFileDir(join(root, 'f-link'), root)).toMatch(/symbolic link/);
    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('kept');
    expect(sizeOf(join(root, 'f-link'))).toBeLessThan(1000);
  });
});
