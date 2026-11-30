/**
 * Flip detection (design 2026-11-26-review-signals-design.md §6.2): how often persona reactions and flow
 * head-to-heads change when nothing that matters changed, against an identical-prompt control.
 *
 *   npm run devcheck:flips -- panel --data <dir> [--workspace <id>] [--sample 10] [--seed flip-check]
 *       [--paraphrase model|reorder] [--paraphrase-model <provider/model>] [--budget-usd X] [--json <file>]
 *       [--config bif.config.json] [--keep] [--real]
 *   npm run devcheck:flips -- flows --data <dir> [--workspace <id>] [--sample 5] [--seed flip-check]
 *       [--budget-usd X] [--json <file>] [--config bif.config.json] [--keep] [--real]
 *
 * Works on a copy of `--data`; the live directory is only read. Without `--real` it prints the plan (samples,
 * runs, estimated cost) and runs nothing. With it, the runs go through a real Supervisor on the copy, stop
 * before passing `--budget-usd`, and the report ends with the usage the runs recorded on the copy. The
 * paraphrase model defaults to the cheapest configured Claude model (haiku), else `roles.persona`.
 * See docs/dev-checks.md.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import type { BifConfig, ModelRef } from '../src/core/config/schema.js';
import { PERSONA_FEEDBACK_KEYS } from '../src/core/scoring/criteria.js';
import { checkOutputPath, consoleIo, writeOutputFile, copyDataDir, openCopyRuntime, parseModel, type CliIo, type CopyRuntime } from './devchecks/dataCopy.js';
import { flowRuns, flowSamples, panelRuns, panelSamples, runFlowFlips, runPanelFlips, type FlowFlipReport, type PanelFlipReport } from './devchecks/flips.js';
import { historyEstimate, meanRunCostUsd, pct, planLine, table, usageLine } from './devchecks/report.js';

const USAGE = [
  'Usage:',
  '  flip-check panel --data <dir> [--workspace <id>] [--sample 10] [--seed flip-check] [--paraphrase model|reorder]',
  '      [--paraphrase-model <provider/model>] [--budget-usd X] [--json <file>] [--config <file>] [--keep] [--real]',
  '  flip-check flows --data <dir> [--workspace <id>] [--sample 5] [--seed flip-check] [--budget-usd X] [--json <file>] [--config <file>] [--keep] [--real]',
].join('\n');

const DEFAULT_SAMPLE = { panel: 10, flows: 5 } as const;
const DEFAULT_SEED = 'flip-check';

class UsageError extends Error {}

/** The cheap model that paraphrases: Claude haiku when configured, else the persona model. */
function cheapModel(config: BifConfig): ModelRef {
  const claude = config.providers.claude;
  return claude.enabled && claude.models.includes('haiku') ? { provider: 'claude', model: 'haiku' } : config.roles.persona;
}

const rate = (r: { perturbed: number; control: number; difference: number }) => [pct(r.perturbed, 1), pct(r.control, 1), pct(r.difference, 1)];

function printPanel(r: PanelFlipReport, io: CliIo): void {
  io.out(table(['scale', 'flip rate perturbed', 'flip rate control', 'difference', 'samples'], [...PERSONA_FEEDBACK_KEYS, 'any'].map((k) => [k, ...rate(r.scales[k]!), r.scales[k]!.n])));
  const fellBack = r.samples.filter((s) => s.fellBack);
  if (fellBack.length) io.out(`Reordered instead of paraphrased: ${fellBack.map((s) => `${s.recommendationId} × ${s.personaId} (${s.fellBack})`).join('; ')}`);
  if (r.incomplete) io.out(`Samples with a read missing (counted nowhere): ${r.incomplete}`);
}

function printFlows(r: FlowFlipReport, io: CliIo): void {
  const rows = r.groups.map((g) => [g.personaId, g.flowTypeId, g.pairs, ...rate(g.flip), ...rate(g.softFlip).slice(0, 2), g.unavailable ?? '']);
  rows.push(['all', '', r.flip.n, ...rate(r.flip), ...rate(r.softFlip).slice(0, 2), '']);
  io.out(table(['persona', 'flow type', 'pairs', 'flip perturbed', 'flip control', 'difference', 'soft flip perturbed', 'soft flip control', 'unavailable'], rows));
  if (r.missing) io.out(`Pairs without a verdict in both re-runs (counted nowhere): ${r.missing}`);
}

/** The command; answers the exit code. */
export async function main(argv: string[], io: CliIo = consoleIo): Promise<number> {
  let values: Record<string, string | boolean | undefined>;
  let mode: 'panel' | 'flows';
  try {
    const parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        data: { type: 'string' }, workspace: { type: 'string' }, sample: { type: 'string' }, seed: { type: 'string' }, paraphrase: { type: 'string' },
        'paraphrase-model': { type: 'string' }, 'budget-usd': { type: 'string' }, json: { type: 'string' }, config: { type: 'string' },
        keep: { type: 'boolean' }, real: { type: 'boolean' },
      },
    });
    values = parsed.values;
    const command = parsed.positionals[0];
    if ((command !== 'panel' && command !== 'flows') || parsed.positionals.length > 1) throw new UsageError('give one mode: panel or flows');
    mode = command;
    if (typeof values.data !== 'string') throw new UsageError('--data <dir> names the data directory to copy');
    if (values.paraphrase !== undefined && values.paraphrase !== 'model' && values.paraphrase !== 'reorder') throw new UsageError('--paraphrase is model or reorder');
    if (mode === 'flows' && (values.paraphrase !== undefined || values['paraphrase-model'] !== undefined)) throw new UsageError('--paraphrase is for the panel mode');
    for (const k of ['sample', 'budget-usd'] as const) {
      if (values[k] !== undefined && !(Number(values[k]) >= 0)) throw new UsageError(`--${k} must be a number of 0 or more`);
    }
  } catch (e) {
    io.err(`${(e as Error).message}\n\n${USAGE}`);
    return 1;
  }

  const data = values.data as string;
  let copy: ReturnType<typeof copyDataDir> | undefined;
  let rt: CopyRuntime | undefined;
  try {
    const json = typeof values.json === 'string' ? checkOutputPath(values.json, data) : undefined;
    const configPath = resolve((values.config as string | undefined) ?? 'bif.config.json');
    if (values.config !== undefined && !existsSync(configPath)) throw new Error(`no configuration at ${configPath}`);
    const real = values.real === true;
    const sample = Number(values.sample ?? DEFAULT_SAMPLE[mode]);
    const seed = (values.seed as string | undefined) ?? DEFAULT_SEED;
    const budgetUsd = values['budget-usd'] !== undefined ? Number(values['budget-usd']) : undefined;
    copy = copyDataDir(data, { keep: values.keep === true });
    rt = await (io.open ?? openCopyRuntime)(copy, configPath, { serve: real });
    const { deps, store } = rt;
    const workspaceId = values.workspace as string | undefined;
    const pick = { sample, seed, ...(workspaceId ? { workspaceId } : {}) };
    const personaRuns = store.agentRuns.list({ role: 'persona' }).map((r) => r.id);
    const perRunUsd = meanRunCostUsd(store, personaRuns);
    // Each run is estimated from the priced runs of its own role and model (a pooled mean would let a cheap
    // model's history pay for an expensive one).
    const budget = { ...(budgetUsd !== undefined ? { budgetUsd } : {}), estimateUsd: historyEstimate(store) };
    let report: PanelFlipReport | FlowFlipReport | undefined;
    if (mode === 'panel') {
      const samples = panelSamples(store, pick);
      const paraphrase = values.paraphrase !== 'reorder' ? (values['paraphrase-model'] ? parseModel(values['paraphrase-model'] as string) : cheapModel(deps.config)) : undefined;
      io.out(`Plan: ${samples.length} reactions, ${paraphrase ? `paraphrased by ${paraphrase.provider}/${paraphrase.model}` : 'reordered'}, ${planLine(panelRuns(samples.length, paraphrase !== undefined), perRunUsd)}.`);
      if (real) {
        const r = await runPanelFlips(deps, samples, { ...budget, seed, ...(paraphrase ? { paraphrase } : {}) });
        printPanel(r, io);
        report = r;
      }
    } else {
      const samples = flowSamples(store, pick);
      io.out(`Plan: ${samples.length} (flow type, persona) samples, ${planLine(flowRuns(deps, samples), perRunUsd)}.`);
      if (real) {
        const r = await runFlowFlips(deps, samples, budget);
        printFlows(r, io);
        report = r;
      }
    }
    if (budgetUsd !== undefined) io.out(`Budget: stops before a run that would pass $${budgetUsd}.`);
    if (!report) {
      io.out('Nothing was run. Add --real to run it.');
      return 0;
    }
    if (report.stopped) io.out(`Stopped: ${report.stopped}`);
    io.out(usageLine(report.usage));
    if (json) {
      writeOutputFile(json, `${JSON.stringify(report, null, 2)}\n`, data);
      io.out(`Report written to ${json}`);
    }
    return 0;
  } catch (e) {
    io.err((e as Error).message);
    return 1;
  } finally {
    await rt?.close();
    copy?.cleanup();
    if (copy && values.keep === true) io.out(`The copy is kept at ${copy.dir}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
