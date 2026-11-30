/** Shared by the developer-check tests: a byte snapshot of a directory, and a runtime on the copy with fake agents. */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { CliIo, CopyRuntime } from '../../../scripts/devchecks/dataCopy.js';
import type { Store } from '../../../src/core/store/db.js';
import { researchSetup, type Picker, type SetupOptions } from '../../core/helpers/research.js';

/** Every file under `dir` with the sha256 of its bytes. */
export function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rel of readdirSync(dir, { recursive: true }).map(String).sort()) {
    const p = join(dir, rel);
    if (statSync(p).isFile()) out[rel] = createHash('sha256').update(readFileSync(p)).digest('hex');
  }
  return out;
}

/**
 * A CLI io that collects what the script prints and opens the copy with the test harness: fake agents
 * picked by `pick`, every request recorded in `requests`, every open in `opens`.
 */
export function testIo(opened: Store[], pick: Picker, extra: Pick<SetupOptions, 'extraHandlers'> = {}) {
  const lines: string[] = [];
  const errors: string[] = [];
  const opens: Array<{ serve: boolean }> = [];
  const requests: Array<Parameters<Picker>[0]> = [];
  const io: CliIo = {
    out: (l) => void lines.push(l),
    err: (l) => void errors.push(l),
    open: async (copy, _configPath, opts): Promise<CopyRuntime> => {
      opens.push(opts);
      const s = researchSetup(opened, { dir: copy.dir, pick, ...extra });
      s.state.pick = (req) => {
        requests.push(req);
        return pick(req);
      };
      return { deps: s.deps, store: s.store, close: async () => undefined };
    },
  };
  return { io, lines, errors, opens, requests, text: () => lines.join('\n') };
}
