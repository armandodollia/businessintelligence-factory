/**
 * Prompt-change replay (design 2026-11-26-review-signals-design.md §6.1): would a reviewer prompt change, or a
 * pending lesson, have judged past work better? Replays the reviewer (and council lenses) on tasks whose right
 * verdict the user settled, in an `old` and a `new` arm.
 *
 *   npm run devcheck:replay -- freeze --data <dir> [--workspace <id>] [--with-plants] [--out <file>] [--keep]
 *   npm run devcheck:replay -- run --data <dir> --cases <file> (--append <file> | --lesson <proposalId> | --replace-base <file>)
 *       [--model <provider/model>] [--repeat 1] [--limit N] [--old stored] [--budget-usd X] [--json <file>]
 *       [--config bif.config.json] [--keep] [--real]
 *
 * Works on a copy of `--data` (`copyDataDir`); the live directory is only read. `freeze` writes the settled
 * cases to `--out` (outside the data directory and this checkout), else into the copy, which is then kept.
 * `run` prints the plan (cases, runs, estimated cost) and stops there unless `--real` is given; with it, the
 * runs go through a real Supervisor on the copy, stop before passing `--budget-usd`, and the report (a table,
 * and JSON to `--json`) ends with the usage the runs recorded on the copy. See docs/dev-checks.md.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { openStore } from '../src/core/store/db.js';
import { CandidateError, type Candidate } from './devchecks/candidate.js';
import { checkOutputPath, consoleIo, writeOutputFile, copyDataDir, openCopyRuntime, parseModel, type CliIo, type CopyRuntime } from './devchecks/dataCopy.js';
import { replayPlan, runReplay, type ReplayReport } from './devchecks/replay.js';
import { historyEstimate, pct, planLine, table, usageLine } from './devchecks/report.js';
import { freezeSettled, type SettledCase } from './devchecks/settled.js';

const USAGE = [
  'Usage:',
  '  replay-prompt freeze --data <dir> [--workspace <id>] [--with-plants] [--out <file>] [--keep]',
  '  replay-prompt run --data <dir> --cases <file> (--append <file> | --lesson <proposalId> | --replace-base <file>)',
  '      [--model <provider/model>] [--repeat 1] [--limit N] [--old stored] [--budget-usd X] [--json <file>] [--config <file>] [--keep] [--real]',
].join('\n');

/** A manifest of settled cases, as `freeze` writes it. */
export type CasesManifest = { createdAt: string; data: string; workspaceId?: string; cases: SettledCase[] };

class UsageError extends Error {}

const num = (v: string | undefined, name: string): number | undefined => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new UsageError(`--${name} must be a number of 0 or more`);
  return n;
};

function freeze(values: Record<string, string | boolean | undefined>, io: CliIo): number {
  const data = values.data as string;
  const out = typeof values.out === 'string' ? checkOutputPath(values.out, data) : undefined;
  const copy = copyDataDir(data, { keep: values.keep === true || out === undefined });
  const store = openStore(copy.dbPath);
  try {
    const workspaceId = values.workspace as string | undefined;
    const withPlants = values['with-plants'] === true;
    const cases = freezeSettled(store, { ...(workspaceId ? { workspaceId } : {}), ...(withPlants ? { withPlants } : {}) });
    const manifest: CasesManifest = { createdAt: new Date().toISOString(), data: resolve(data), ...(workspaceId ? { workspaceId } : {}), cases };
    const file = out ?? join(copy.dir, 'settled-cases.json');
    writeOutputFile(file, `${JSON.stringify(manifest, null, 2)}\n`, data);
    const count = (e: 'pass' | 'fail') => cases.filter((c) => c.expected === e).length;
    io.out(`${cases.length} settled cases: ${count('pass')} should pass, ${count('fail')} should fail.`);
    const plants = cases.filter((c) => c.plantId).length;
    if (withPlants) io.out(`${plants} of them planted defects (should fail).`);
    if (cases.length) io.out(table(['task', 'workspace', 'round', 'expected', 'settled by'], cases.map((c) => [c.taskId, c.workspaceId, c.round, c.expected, c.why.join(' ')])));
    io.out(`Cases written to ${file}`);
  } finally {
    store.close();
    copy.cleanup();
  }
  if (values.keep === true || out === undefined) io.out(`The copy is kept at ${copy.dir}`);
  return 0;
}

function candidateOf(values: Record<string, string | boolean | undefined>): Candidate {
  const given = (['append', 'lesson', 'replace-base'] as const).filter((k) => typeof values[k] === 'string');
  if (given.length !== 1) throw new UsageError('give exactly one of --append <file>, --lesson <proposalId>, --replace-base <file>');
  const v = values[given[0]!] as string;
  if (given[0] === 'lesson') return { kind: 'lesson', proposalId: v };
  return { kind: given[0] === 'append' ? 'append' : 'replace_base', text: readFileSync(v, 'utf8') };
}

function printReport(r: ReplayReport, io: CliIo): void {
  const row = (arm: 'old' | 'new') => {
    const a = r.arms[arm];
    const valid = (t: { agree: number; disagree: number }) => t.agree + t.disagree;
    return [arm, pct(a.agree, valid(a)), pct(a.shouldPass.agree, valid(a.shouldPass)), pct(a.shouldFail.agree, valid(a.shouldFail)), a.invalid, a.runs, `$${a.costUsd}`];
  };
  io.out(table(['arm', 'agreement', 'should pass', 'should fail', 'invalid', 'runs', 'cost'], [row('old'), row('new')]));
  io.out(`Fixed (old wrong, new right): ${r.fixed.length ? r.fixed.join(', ') : 'none'}`);
  io.out(`Broken (old right, new wrong): ${r.broken.length ? r.broken.join(', ') : 'none'}`);
  io.out(`Unchanged: ${r.unchanged}`);
  for (const c of r.cases) if (c.skipped) io.out(`Skipped plant ${c.plantId}: ${c.skipped}`);
  if (r.stopped) io.out(`Stopped: ${r.stopped}`);
  io.out(usageLine(r.usage));
}

async function run(values: Record<string, string | boolean | undefined>, io: CliIo): Promise<number> {
  const data = values.data as string;
  if (typeof values.cases !== 'string') throw new UsageError('run needs --cases <file> (written by freeze)');
  const candidate = candidateOf(values);
  if (values.old !== undefined && values.old !== 'stored') throw new UsageError('--old takes only "stored"');
  const json = typeof values.json === 'string' ? checkOutputPath(values.json, data) : undefined;
  const limit = num(values.limit as string | undefined, 'limit');
  const repeat = num(values.repeat as string | undefined, 'repeat');
  const budgetUsd = num(values['budget-usd'] as string | undefined, 'budget-usd');
  const model = typeof values.model === 'string' ? parseModel(values.model) : undefined;
  const manifest = JSON.parse(readFileSync(values.cases, 'utf8')) as CasesManifest;
  const cases = limit === undefined ? manifest.cases : manifest.cases.slice(0, limit);
  const real = values.real === true;
  const configPath = resolve((values.config as string | undefined) ?? 'bif.config.json');
  if (values.config !== undefined && !existsSync(configPath)) throw new UsageError(`no configuration at ${configPath}`);

  const copy = copyDataDir(data, { keep: values.keep === true });
  let rt: CopyRuntime | undefined;
  try {
    rt = await (io.open ?? openCopyRuntime)(copy, configPath, { serve: real });
    const oldStored = values.old === 'stored';
    const plan = replayPlan(rt.deps, cases, candidate, { ...(repeat !== undefined ? { repeat } : {}), oldStored });
    io.out(`Plan: ${plan.cases} cases${plan.missing.length ? ` (${plan.missing.length} not in this data: ${plan.missing.join(', ')})` : ''}, ${planLine(plan.runs, plan.perRunUsd)}.`);
    for (const p of plan.skipped) io.out(`Skipped plant ${p.id}: ${p.reason}`);
    if (budgetUsd !== undefined) io.out(`Budget: stops before a run that would pass $${budgetUsd}.`);
    if (!real) {
      io.out('Nothing was run. Add --real to run it.');
      return 0;
    }
    const report = await runReplay(rt.deps, cases, candidate, {
      ...(model ? { model } : {}), ...(repeat !== undefined ? { repeat } : {}), oldStored,
      ...(budgetUsd !== undefined ? { budgetUsd } : {}), estimateUsd: historyEstimate(rt.store),
    });
    printReport(report, io);
    if (json) {
      writeOutputFile(json, `${JSON.stringify(report, null, 2)}\n`, data);
      io.out(`Report written to ${json}`);
    }
    return 0;
  } finally {
    await rt?.close();
    copy.cleanup();
    if (values.keep === true) io.out(`The copy is kept at ${copy.dir}`);
  }
}

/** The command; answers the exit code. */
export async function main(argv: string[], io: CliIo = consoleIo): Promise<number> {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        data: { type: 'string' }, workspace: { type: 'string' }, 'with-plants': { type: 'boolean' }, out: { type: 'string' }, keep: { type: 'boolean' },
        cases: { type: 'string' }, append: { type: 'string' }, lesson: { type: 'string' }, 'replace-base': { type: 'string' },
        model: { type: 'string' }, repeat: { type: 'string' }, limit: { type: 'string' }, old: { type: 'string' },
        'budget-usd': { type: 'string' }, json: { type: 'string' }, config: { type: 'string' }, real: { type: 'boolean' },
      },
    });
    const command = positionals[0];
    if ((command !== 'freeze' && command !== 'run') || positionals.length > 1) throw new UsageError('give one command: freeze or run');
    if (typeof values.data !== 'string') throw new UsageError('--data <dir> names the data directory to copy');
    return command === 'freeze' ? freeze(values, io) : await run(values, io);
  } catch (e) {
    if (e instanceof UsageError || e instanceof CandidateError || (e as { code?: string }).code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') {
      io.err(`${(e as Error).message}\n\n${USAGE}`);
      return 1;
    }
    io.err((e as Error).message);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
