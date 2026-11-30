/**
 * Runs once per vitest run, in the main process, before any test file (`globalSetup` in `vitest.config.ts`).
 *
 * Makes the run's temporary folder (`test/tempRoot.ts`) and points `TMPDIR`, `TMP` and `TEMP` at it before the
 * workers start, so they inherit it; `test/setup.ts` gives each test file a folder of its own inside it. At the
 * end it logs what the run used and removes the folder. Without this, every run left its stores, copies and
 * folders in the system's temporary folder for good.
 */
import { tmpdir } from 'node:os';
import type { TestProject } from 'vitest/node';
import { makeRunRoot, mib, pointTempAt, removeRunRoot, runUsage, TEMP_ENV_KEYS } from './tempRoot.js';

declare module 'vitest' {
  interface ProvidedContext {
    /** The run's temporary folder (`test/tempRoot.ts`). */
    bifTestTmpRoot: string;
  }
}

export default function setup(project: TestProject): () => void {
  const base = tmpdir();
  const saved = Object.fromEntries(TEMP_ENV_KEYS.map((k) => [k, process.env[k]]));
  const root = makeRunRoot(base);
  pointTempAt(root);
  project.provide('bifTestTmpRoot', root);
  return () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    const usage = runUsage(root);
    removeRunRoot(root, base);
    console.log(
      `[bif test temp] ${root}: ${usage.files} test file folder(s) held ${mib(usage.filesBytes)} in all ` +
        `(largest ${mib(usage.largestFileBytes)}); ${mib(usage.leftBytes)} left at the end; removed.`,
    );
  };
}
