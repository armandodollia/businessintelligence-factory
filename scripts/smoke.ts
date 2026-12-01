/**
 * Real-CLI smoke test (Task 18). Spends a few cents of real model usage.
 *
 *   npx tsx scripts/smoke.ts                       # worker + interview smokes, all providers
 *   npx tsx scripts/smoke.ts worker claude codex   # worker smoke for the named providers only
 *   npx tsx scripts/smoke.ts interview             # interview smoke only (claude)
 *   npx tsx scripts/smoke.ts browser [providers]   # browser smoke (default: claude)
 *   npx tsx scripts/smoke.ts knowledge [providers] # knowledge-store flow (KS-8), per provider
 *   npx tsx scripts/smoke.ts flows [providers]     # flow records and ranking, per provider
 *   npx tsx scripts/smoke.ts persona-learning [providers] # persona learning in the retro (default: claude)
 *   npx tsx scripts/smoke.ts stakeholders [providers]     # own-stakeholder research (default: claude)
 *   npx tsx scripts/smoke.ts stakeholder-positions [providers] # a stakeholder leaves: follow research and the combine run (default: claude)
 *   npx tsx scripts/smoke.ts user-persona [providers]     # the user persona's learning run in the retro (default: claude)
 *   npx tsx scripts/smoke.ts council                      # a review council of two Claude models (one more CLI: BIF_SMOKE_COUNCIL_EXTRA)
 *   npx tsx scripts/smoke.ts persona-panel                # a persona panel of three personas on two Claude models, with a baseline and a second round
 *   npx tsx scripts/smoke.ts plants                       # one planted defect (figure) on one verified finding, reviewed by the cheapest Claude model
 *   npx tsx scripts/smoke.ts --help                       # lists the modes; runs nothing
 *
 * worker:    boots the real server (temp data dir, temp config, free port) and, per provider,
 *            spawns one real worker run through the Supervisor. The agent must call
 *            `log_decision` and then `submit_result` through the real MCP endpoint. PASS when
 *            the run ends `done`, a log_decision Decision exists for the run and the submitted
 *            result carries the expected marker.
 * interview: boots the real server, creates a workspace over HTTP, sends one interview message
 *            (interviewer = real claude CLI, cheap model) and checks an agent turn is stored.
 * browser:   boots the real server with the default shared browser (Playwright MCP, headless
 *            unless BIF_SMOKE_HEADED=1) and runs one browser worker: open a tab, go to
 *            example.com, screenshot, `save_artifact` the file, close the tab, `submit_result`.
 *            PASS when the run is `done`, the submitted artifact id is a stored PNG of this
 *            workspace and the shared server was started once.
 * knowledge: KS-8. Per provider, a real worker run (real worker system prompt, a real task) walks the
 *            knowledge-store flow on a local static HTML page: save_artifact with a description,
 *            search, expand a passage, save_finding with a verified quote, a near-duplicate save
 *            and its duplicate handshake (against a verified fact seeded from an earlier task),
 *            a paged read_artifact with a cursor, and a quote that fails verification. Each step
 *            is judged from the store (decisions, observations, finding_evidence, retrieval_events)
 *            and from the run's tool calls; tokens and cost come from agent_usage.
 * flows:     flow records and ranking (flow design 2026-11-14 §16). Per provider, (1) a real worker run (real
 *            flow_walkthrough system prompt, a real task) records a fictional product's sign-up from three seeded
 *            screen notes, without a browser: read_flow_catalog, read_artifact, save_flow with one step per screen
 *            citing its note, save_flow_checks, submit_result; (2) the real ranking round (`runFlowRanking`, one
 *            broad sitting, no focused follow-up) with that provider as the persona, over two seeded verified
 *            sign-up flows. Judged from the store: the flow, its steps and walkthrough answers; the persona's
 *            verdict row and the resulting ranking.
 * persona-learning: persona learning (design 2026-11-15 §17). Per provider, seeds four verified sign-up flows, a
 *            verified persona, six of its verdicts on six pairs and the user's reactions to them (five disagree, with
 *            reasons), then runs the real retro (`runRetro`) with that provider as the persona learning model. Judged
 *            from the store: exactly one learning run and one successful `submit_persona_learning` call, the run row
 *            (`proposed` or `no_change`, with its assumption), the stored proposals (pending, evidence among the
 *            signals shown, the evidence and text limits) and an unchanged persona (version 1, no adjustment).
 * stakeholders: stakeholder personas (design 2026-11-15 §18). Per provider, seeds a node with three internal notes
 *            (uploads) about a fictional company, then runs one `own_stakeholders` task through the real review loop
 *            (not offline: own research may use the web since the user's ruling of 2026-11-15; no browser asked) and
 *            the phase-end step that creates the question round (`ensureQuestions`). Judged from the store and the
 *            runs' files: the worker run is not offline (for a Claude run its CLI offered built-in tools, read from
 *            `stdout.log`; for the other CLIs it was not refused as offline), at least one hidden own stakeholder
 *            citing the notes, four template questions per hidden stakeholder plus the two node questions, and the
 *            task's research withheld while they are hidden. Whether the worker actually browsed is not required.
 *            Providers are enabled as in the default config (plus those named), so the reviewer is picked as
 *            on a default install.
 * stakeholder-positions: people who leave (design 2026-11-15-stakeholder-positions-design.md §11). Per provider, seeds a
 *            node of a fictional company with one competitor, an open own stakeholder whose profile rests on an internal
 *            note (an upload), and two public pages about the person captured earlier. The stakeholder is marked as left
 *            for the competitor (`markLeft`); one `competitor_stakeholders` task then runs through the real review loop
 *            (no browser asked: it follows the person from the two captured pages) and the phase-end combine run
 *            (`runCombine`) writes one profile from both layers, with that provider as the model of the combine run.
 *            Judged from the store and the runs' files: the internal layer set at leaving; the public layer saved by the
 *            task (`publicProfile`, every field citing a page and none the internal note) with the persona's profile,
 *            status and version untouched; no prompt of the follow research holding a phrase that only the internal
 *            profile holds; exactly one combine run, offline (for a Claude run the CLI offered only `mcp__bif__*` tools),
 *            with one successful `submit_combined_profile` call; `combinedAt` set, the version one up, every combined
 *            field with a basis and the evidence its basis gives it, and both layers still stored as they were.
 *            Providers are enabled as in the default config (plus those named), as in the stakeholders mode.
 * user-persona: a persona of the user (design 2026-11-15-user-persona-design.md §15). Per provider, seeds a node of a
 *            fictional company with six verified competitors and twelve actions of the configured person through the real
 *            action functions (each competitor excluded with a reason, its threat rated down), then runs the real retro
 *            (`runRetro`) with that provider as the learning model. Judged from the store and the run's files: exactly one
 *            learning run for the user persona, offline (for a Claude run the CLI offered only `mcp__bif__*` tools; no call
 *            outside the harness tools), exactly one successful `submit_persona_learning` call with an assumption, the stored
 *            proposals (pending, a user field, evidence among the actions shown, at least 3 on 2 different things, no
 *            identifier of the person) and no line or brief until the user decides.
 *            Providers are enabled as in the default config (plus those named), as in the stakeholders mode.
 * council:   review council (design 2026-11-16-review-council-design.md §10). Seeds a node with a text copy of a fictional
 *            vendor's pricing page and runs one small `news_scan` task through the real review loop, with `news_scan` a
 *            council stage (set over `PUT /api/config`): two Claude members on the two cheapest models (lenses
 *            `evidence` and `brief`; BIF_SMOKE_CLAUDE_MODEL, default haiku, and BIF_SMOKE_COUNCIL_SECOND_MODEL, default
 *            sonnet), plus one member of another CLI (lens `reasoning`) when BIF_SMOKE_COUNCIL_EXTRA is `codex` or
 *            `opencode`. At most two rounds. Judged from the store, the runs' files and the council route: per round
 *            every member ran as its own reviewer run on its own model, the runs overlapping in time; each member's
 *            prompt holds its lens and no other member's; one `council_review` Decision per round; the task's final
 *            status follows the council's last round; `GET /api/workspaces/:id/tasks/:taskId/council` serves the rounds. Second pass, a
 *            new task: a blocking member whose model does not exist, under `onUnavailable: "fail"`. The task must end
 *            `unverified` in round 1, naming the member, with no revision and no reviewer run on any other model.
 * persona-panel: persona panel (design 2026-11-16-persona-panel-design.md §10). Seeds a node with three verified personas of
 *            a fictional courier firm and one verified recommendation, and configures the panel over `PUT /api/config`: two
 *            seats on two Claude models (BIF_SMOKE_CLAUDE_MODEL, default haiku, and BIF_SMOKE_PANEL_SECOND_MODEL, default
 *            sonnet), a baseline, two rounds. The real panel then runs three times: on the recommendation as seeded, after
 *            its summary was changed, and once more on the unchanged text. Judged from the store, the runs' prompt files
 *            and the recommendations route: one run per persona (plus its one retry at most) on its own seat, its prompt
 *            holding its own profile and no other persona's; the baseline run with no persona on seat 0, stored apart from
 *            the persona feedback; each round-2 prompt lists the reader's own earlier concerns and no other reader's, and
 *            shows, each in its fence, the text it read before and the text as it stands now; the
 *            rulings stored with the concerns they are about and the earlier round kept; no run on the third pass;
 *            `GET /api/workspaces/:id/recommendations` serves the panel.
 * plants:    planted-defect audits (design 2026-11-26-review-signals-design.md §3). Only Claude is enabled, so the worker and
 *            the reviewer are both on BIF_SMOKE_CLAUDE_MODEL (default haiku). One small `news_scan` task (the council mode's
 *            pricing page) runs through the real review loop; when it ends verified, one plant (`figure`, on its finding's
 *            claim) is run with that task only. Judged from the store, the plant run's prompt file and the decisions route:
 *            the plant run is a tagged audit run (`audit_id` = the plant id) on the reviewer's model; its prompt holds the
 *            planted claim and not the stored one; no output table changed; the plant and its review have a verdict; and
 *            `GET /api/workspaces/:id/decisions` lists none of the plant run's Decisions.
 * codex isolation (with the codex worker smoke): `codex mcp list --json` under the exact env and
 *            `-c` overrides the adapter gives a run must list only `bif`.
 *
 * Model overrides: BIF_SMOKE_CLAUDE_MODEL (default haiku), BIF_SMOKE_CODEX_MODEL (default
 * gpt-6.1-sol), BIF_SMOKE_OPENCODE_MODEL (default opencode/big-pickle).
 * BIF_SMOKE_TIMEOUT_MS bounds each run (default 300000). BIF_SMOKE_KEEP=1 keeps the knowledge smoke's
 * temp dir (data dir with bif.db and each run's events.jsonl) for inspection.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boot, type Booted } from '../src/api/main.js';
import { defaultConfig, type BifConfig, type ModelRef, type ProviderId } from '../src/core/config/schema.js';
import { ArtifactStore } from '../src/core/evidence/artifacts.js';
import { offlineRefusal } from '../src/core/harness/adapter.js';
import { CodexAdapter } from '../src/core/harness/adapters/codex.js';
import { browserPromptNote } from '../src/core/harness/browser.js';
import { getRunOutputs } from '../src/core/harness/tools/handlers.js';
import { promptVersion } from '../src/core/prompts/index.js';
import { promptStoreGaps } from '../src/core/prompts/store.js';
import { workerSystemPrompt } from '../src/core/research/systemPrompts.js';
import { servedChunkText } from '../src/core/knowledge/texts.js';
import { knowledgeRead, type KnowledgeReadInput } from '../src/core/knowledge/tools.js';
import { stripFences } from '../src/core/knowledge/trust.js';
import { knowledgeRepos, newId } from '../src/core/store/repos.js';
import { usageRepos } from '../src/core/store/usageRepos.js';
import { flowTypeByKey } from '../src/core/flows/catalog.js';
import { flowChecks } from '../src/core/flows/checks.js';
import { saveFlow, type FlowStepInput } from '../src/core/flows/flows.js';
import { nodeRanking } from '../src/core/flows/rankings.js';
import { flowRepos } from '../src/core/flows/repos.js';
import { runFlowRanking } from '../src/core/flows/round.js';
import { linkCompetitor } from '../src/core/knowledge/entityLinks.js';
import { PERSONA_FIELDS, STAKEHOLDER_FIELDS } from '../src/core/scoring/criteria.js';
import { reactToVerdict } from '../src/core/flows/feedback.js';
import { recordVerdicts } from '../src/core/flows/verdicts.js';
import { runRetro } from '../src/core/learning/lessons/retro.js';
import { personaLearningRepos } from '../src/core/personas/store.js';
import { ADJUSTMENT_TEXT_MAX } from '../src/core/personas/adjustments.js';
import { runDirOf } from '../src/core/harness/paths.js';
import { TOOL_NAMES } from '../src/core/harness/tools/registry.js';
import { uploadInternal } from '../src/core/internal/uploads.js';
import { runTaskWithReview } from '../src/core/research/reviewLoop.js';
import { agentMdPath, writeAgentMd } from '../src/core/market/personas.js';
import { runCombine } from '../src/core/stakeholders/combine.js';
import { isHidden, stakeholderPersonas, stakeholderSlug } from '../src/core/stakeholders/personas.js';
import { markLeft, positionsOf } from '../src/core/stakeholders/positions.js';
import { ensureQuestions, NODE_QUESTIONS, PEOPLE_TEMPLATES, questionText, SYSTEM_TEMPLATES } from '../src/core/stakeholders/questions.js';
import { stakeholdersSettings } from '../src/core/stakeholders/settings.js';
import { stakeholderRepos } from '../src/core/stakeholders/store.js';
import { withholding } from '../src/core/stakeholders/withheld.js';
import { setIncludeOverride } from '../src/core/feedback/actions.js';
import { actorOf } from '../src/core/feedback/events.js';
import { rateCriterion } from '../src/core/scoring/ratings.js';
import { USER_FIELDS } from '../src/core/scoring/criteria.js';
import { collectInteractions } from '../src/core/userPersona/interactions.js';
import { LOOK_FOR } from '../src/core/council/lenses.js';
import { councilMemberOf, councilReviewDecisions, councilRounds, type CouncilView } from '../src/core/council/store.js';
import { runPlantBatch } from '../src/core/learning/plants/run.js';
import { listPlants } from '../src/core/learning/plants/store.js';
import { runTags } from '../src/core/learning/runTags.js';
import { PANEL_ATTEMPTS, runPersonaPanel } from '../src/core/market/panel.js';
import { openConcerns, panelHistory, textHashOf } from '../src/core/market/panelRounds.js';
import { panelSettings, seatOf } from '../src/core/market/panelSettings.js';
import type { RecommendationPanel } from '../src/core/market/panelView.js';
import type { PanelBaseline, PersonaFeedback, Recommendation } from '../src/core/types.js';
import { containsIdentifier, userBrief, userPersonaOf } from '../src/core/userPersona/persona.js';

const MODELS: Record<ProviderId, string> = {
  claude: process.env.BIF_SMOKE_CLAUDE_MODEL ?? 'haiku',
  codex: process.env.BIF_SMOKE_CODEX_MODEL ?? 'gpt-6.1-sol',
  opencode: process.env.BIF_SMOKE_OPENCODE_MODEL ?? 'opencode/big-pickle',
};
const TIMEOUT_MS = Number(process.env.BIF_SMOKE_TIMEOUT_MS ?? 300_000);
const PROVIDERS: ProviderId[] = ['claude', 'codex', 'opencode'];

type Result = { name: string; pass: boolean; seconds: number; detail: string };

function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      s.close(() => ok(port));
    });
  });
}

/**
 * Config with every provider enabled (only the smoke model each) and all roles on claude. With
 * `defaultEnabled` (stakeholders and user-persona modes), a provider is enabled as in the default config
 * or when it is one of `providers`, so reviewers and offline work are routed as on a default install.
 */
function smokeConfig(dataDir: string, port: number, opts: { defaultEnabled?: boolean; providers?: ProviderId[]; only?: ProviderId[] } = {}): BifConfig {
  const cfg = structuredClone(defaultConfig) as BifConfig;
  for (const p of PROVIDERS) {
    // `only` (plants mode): just these providers, so a Claude worker's reviewer is Claude too (`reviewerFor`).
    const enabled = opts.only ? opts.only.includes(p) : !opts.defaultEnabled || defaultConfig.providers[p].enabled || (opts.providers ?? []).includes(p);
    cfg.providers[p] = { ...cfg.providers[p], enabled, models: [MODELS[p]] };
  }
  const claude = { provider: 'claude' as const, model: MODELS.claude };
  cfg.roles = {
    ...cfg.roles,
    orchestrator: claude,
    interviewer: claude,
    reviewer: claude,
    synthesizer: claude,
    persona: claude,
    workers: { default: claude },
  };
  cfg.limits = { ...cfg.limits, idleTimeoutMs: Math.min(cfg.limits.idleTimeoutMs, TIMEOUT_MS) };
  cfg.browser = { ...cfg.browser, profileDir: join(dataDir, 'browser-profile') };
  if (cfg.browser.shared && process.env.BIF_SMOKE_HEADED !== '1') {
    cfg.browser.shared = { ...cfg.browser.shared, args: [...cfg.browser.shared.args, '--headless'] };
  }
  cfg.dataDir = dataDir;
  cfg.server = { ...cfg.server, port };
  return cfg;
}

async function startServer(label: string, opts: Parameters<typeof smokeConfig>[2] = {}): Promise<{ booted: Booted; dir: string; base: string }> {
  const dir = mkdtempSync(join(tmpdir(), `bif-smoke-${label}-`));
  const port = await freePort();
  const configPath = join(dir, 'bif.config.json');
  writeFileSync(configPath, JSON.stringify(smokeConfig(join(dir, 'data'), port, opts), null, 2));
  const booted = await boot({ configPath, dataDir: join(dir, 'data'), port });
  return { booted, dir, base: `http://127.0.0.1:${port}` };
}

const SYSTEM = [
  'You are a smoke-test worker for a local research harness.',
  'You have MCP tools from the server named "bif". Use only those tools; do not run shell commands,',
  'read files or browse the web.',
].join(' ');

function workerPrompt(provider: ProviderId): string {
  return [
    'Do exactly these two steps, in order, then stop:',
    '1. Call the bif tool `log_decision` with what="smoke test", why="verify the harness",',
    '   alternatives=[], signals_positive=[], signals_negative=[], confidence=1, refs=[].',
    `2. Call the bif tool \`submit_result\` with the JSON object {"smoke": "ok", "provider": "${provider}"}.`,
    'After submit_result succeeds, reply with the single word DONE.',
  ].join('\n');
}

async function workerSmoke(provider: ProviderId, booted: Booted): Promise<Result> {
  const { supervisor, store } = booted.runtime;
  const name = `worker/${provider} (${MODELS[provider]})`;
  const started = Date.now();
  const ws = store.workspaces.insert({ id: `ws_smoke_${provider}`, name: `smoke ${provider}`, sector: 'test', createdAt: new Date().toISOString() });
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    const out = await supervisor.run({
      ctx: { workspaceId: ws.id, role: 'worker', model: { provider, model: MODELS[provider] }, promptVersion: 'smoke' },
      prompt: workerPrompt(provider),
      systemPrompt: SYSTEM,
      needsBrowser: false,
      signal: abort.signal,
    });
    const decisions = store.decisions
      .list({ agentRunId: out.agentRunId })
      .filter((d) => (d.payload as { tool?: string } | null)?.tool === 'log_decision');
    const result = getRunOutputs(store, out.agentRunId).result as { smoke?: string; provider?: string } | undefined;
    const errors = out.events.filter((e) => e.t === 'error').map((e) => (e as { message: string }).message);
    const checks = {
      status: out.status === 'done',
      log_decision: decisions.length > 0,
      submit_result: result?.smoke === 'ok',
    };
    const pass = Object.values(checks).every(Boolean);
    const detail = [
      `status=${out.status} exit=${out.exitCode} attempts=${out.attempts}`,
      `log_decision=${checks.log_decision ? 'yes' : 'no'} submit_result=${result ? JSON.stringify(result) : 'none'}`,
      out.reason ? `reason=${out.reason}` : '',
      errors.length ? `errors=${errors.slice(0, 3).join(' | ').slice(0, 400)}` : '',
    ]
      .filter(Boolean)
      .join('; ');
    return { name, pass, seconds: (Date.now() - started) / 1000, detail };
  } catch (e) {
    return { name, pass: false, seconds: (Date.now() - started) / 1000, detail: `threw: ${(e as Error).message}` };
  } finally {
    clearTimeout(timer);
  }
}

/** What Codex would load for a run: `codex mcp list --json` with the adapter's env and `-c` overrides. */
function codexIsolationCheck(booted: Booted): Result {
  const name = 'codex isolation (mcp servers a run loads)';
  const started = Date.now();
  try {
    const { config, dataDir, port } = booted.runtime;
    const built = new CodexAdapter(config.providers.codex.command).buildCommand({
      prompt: 'x', systemPrompt: '', model: MODELS.codex, mcpUrl: `http://127.0.0.1:${port}/mcp/tok_check`,
      mcpBearer: { url: `http://127.0.0.1:${port}/mcp`, token: 'tok_check' }, extraMcpServers: {},
      cwd: dataDir, stateDir: join(dataDir, 'cli-state'),
    });
    const overrides = built.args.flatMap((a, i) => (built.args[i - 1] === '-c' ? ['-c', a] : []));
    const out = execFileSync(built.cmd, ['mcp', 'list', '--json', ...overrides], {
      env: { ...process.env, ...built.env }, encoding: 'utf8', timeout: 60_000,
    });
    const names = (JSON.parse(out) as Array<{ name: string }>).map((s) => s.name).sort();
    const pass = names.length === 1 && names[0] === 'bif';
    return { name, pass, seconds: (Date.now() - started) / 1000, detail: `CODEX_HOME=${built.env?.CODEX_HOME}; servers=${JSON.stringify(names)}` };
  } catch (e) {
    return { name, pass: false, seconds: (Date.now() - started) / 1000, detail: `threw: ${(e as Error).message.slice(0, 400)}` };
  }
}

function browserPrompt(): string {
  return [
    'Do exactly these steps, in order, then stop:',
    '1. Open a new browser tab for yourself (browser_tabs with action "new").',
    '2. Navigate that tab to https://example.com.',
    '3. Take a screenshot of the page (browser_take_screenshot) with filename "example.png".',
    '4. Call the bif tool `save_artifact` with kind="screenshot", mime="image/png", source_url="https://example.com",',
    '   title="example.com", and file_path = the absolute path of the screenshot file the browser tool reported.',
    '5. Close the tab you opened (browser_tabs with action "close" and its index).',
    '6. Call the bif tool `submit_result` with the JSON object {"smoke": "ok", "artifact_id": "<the artifactId from step 4>"}.',
    'After submit_result succeeds, reply with the single word DONE.',
  ].join('\n');
}

async function browserSmoke(provider: ProviderId): Promise<Result> {
  const name = `browser/${provider} (${MODELS[provider]}) shared Playwright MCP`;
  const started = Date.now();
  const { booted, dir } = await startServer(`browser-${provider}`);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    const { supervisor, store, config } = booted.runtime;
    const ws = store.workspaces.insert({ id: `ws_smoke_browser_${provider}`, name: 'smoke browser', sector: 'test', createdAt: new Date().toISOString() });
    const out = await supervisor.run({
      ctx: { workspaceId: ws.id, role: 'worker', model: { provider, model: MODELS[provider] }, promptVersion: 'smoke' },
      prompt: browserPrompt(),
      systemPrompt: `${SYSTEM.replace(' or browse the web', '')}\n\n${browserPromptNote(config)}`,
      needsBrowser: true,
      signal: abort.signal,
    });
    const result = getRunOutputs(store, out.agentRunId).result as { smoke?: string; artifact_id?: string } | undefined;
    const art = result?.artifact_id ? store.artifacts.get(result.artifact_id) : undefined;
    let png = false;
    if (art) {
      const { bytes } = new ArtifactStore(store, booted.runtime.dataDir).read(art.id);
      png = bytes.subarray(0, 4).toString('hex') === '89504e47';
    }
    const browserTools = out.events.filter((e) => e.t === 'tool_call' && /browser_/.test(e.name)).map((e) => (e as { name: string }).name);
    const errors = out.events.filter((e) => e.t === 'error').map((e) => (e as { message: string }).message);
    const checks = {
      status: out.status === 'done',
      artifact: art?.workspaceId === ws.id && art.mime === 'image/png' && png,
      browser: browserTools.length > 0,
    };
    const pass = Object.values(checks).every(Boolean);
    const detail = [
      `status=${out.status} exit=${out.exitCode} attempts=${out.attempts}`,
      `artifact=${art ? `${art.id} ${art.mime} png=${png}` : 'none'}`,
      `browser tool calls=${browserTools.length} [${[...new Set(browserTools)].join(', ')}]`,
      out.reason ? `reason=${out.reason}` : '',
      errors.length ? `errors=${errors.slice(0, 3).join(' | ').slice(0, 400)}` : '',
    ].filter(Boolean).join('; ');
    return { name, pass, seconds: (Date.now() - started) / 1000, detail };
  } catch (e) {
    return { name, pass: false, seconds: (Date.now() - started) / 1000, detail: `threw: ${(e as Error).message}` };
  } finally {
    clearTimeout(timer);
    await booted.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function interviewSmoke(): Promise<Result> {
  const name = `interview/claude (${MODELS.claude}) via HTTP`;
  const started = Date.now();
  const { booted, dir, base } = await startServer('interview');
  try {
    const post = async (path: string, body: unknown) => {
      const res = await fetch(base + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    const created = await post('/api/workspaces', { name: 'Smoke Bakery', sector: 'food retail' });
    if (created.status !== 201) return { name, pass: false, seconds: 0, detail: `create workspace: ${created.status} ${JSON.stringify(created.body)}` };
    const wsId = String(created.body.id);
    const sent = await post(`/api/workspaces/${wsId}/interview`, {
      text: 'We run a single neighbourhood bakery selling bread and pastries to walk-in customers. Keep your reply short.',
    });
    const state = (await (await fetch(`${base}/api/workspaces/${wsId}/interview`)).json()) as {
      turns: Array<{ role: string; text: string }>;
      coverage: Record<string, boolean>;
    };
    const agentTurns = state.turns.filter((t) => t.role === 'agent');
    const pass = sent.status === 200 && agentTurns.length === 1 && state.turns.length === 2;
    const reply = agentTurns[0]?.text.replace(/\s+/g, ' ').slice(0, 200) ?? '';
    const detail =
      `POST interview=${sent.status}; turns=${state.turns.length} (agent ${agentTurns.length}); ` +
      `coverage=${JSON.stringify(state.coverage)}` +
      (sent.status !== 200 ? `; error=${JSON.stringify(sent.body).slice(0, 400)}` : `; reply="${reply}"`);
    return { name, pass, seconds: (Date.now() - started) / 1000, detail };
  } catch (e) {
    return { name, pass: false, seconds: (Date.now() - started) / 1000, detail: `threw: ${(e as Error).message}` };
  } finally {
    await booted.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// knowledge store smoke (KS-8)

/** A fictional vendor's pricing page (generic names only). Long enough to page at 150 tokens. */
const KS_PAGE = `<!doctype html>
<html><head><title>Northwind Widgets - Pricing</title></head>
<body>
<h1>Northwind Widgets pricing</h1>
<p>Northwind Widgets sells inventory tracking software for small warehouses. Every plan includes barcode scanning, low-stock alerts and a mobile app.</p>
<h2>Plans</h2>
<p>Starter plan: $19 per month for a single warehouse and up to two users.</p>
<p>Team plan: $49 per user per month, billed annually. Includes unlimited warehouses, role-based permissions and shared dashboards.</p>
<p>Enterprise plan: custom pricing. Contact sales for single sign-on, audit logs and a dedicated success manager.</p>
<h2>Free trial</h2>
<p>Every plan starts with a 14-day free trial. No credit card is required to start the trial.</p>
<h2>Frequently asked questions</h2>
<h3>Can I change plans later?</h3>
<p>Yes. You can move between Starter and Team at any time from the billing page; the price difference is prorated to the day.</p>
<h3>Do you offer discounts for non-profits?</h3>
<p>Registered non-profit organisations receive 30 percent off the Team plan after a short eligibility check by our billing team.</p>
<h3>Which integrations are included?</h3>
<p>All plans connect to common accounting tools and online storefronts. The Team plan adds a public API with a limit of 10,000 requests per day.</p>
<h3>Where is my data stored?</h3>
<p>Customer data is stored in two data centres in the European Union and backed up every night. Backups are kept for 35 days. Each data centre holds a full copy of every account, so either one can serve all customers on its own if the other is offline. Backups are encrypted at rest and in transit, and restore tests run every quarter on a randomly chosen account. Customers on the Team and Enterprise plans can request an export of all their data at any time from the settings page; the export arrives as a set of CSV files within one business day. When an account is closed, its data is deleted from both data centres within 30 days and from the backups once those expire, after which nothing can be recovered.</p>
<h3>How does support work?</h3>
<p>Starter customers get email support with a reply within two business days. Team customers get chat support during business hours. Enterprise customers get a named support contact.</p>
</body></html>
`;
const KS_SOURCE_URL = 'https://northwind-widgets.example/pricing';
const KS_SUBJECT = 'Northwind Widgets';
/** The verified fact an earlier task saved; the near-duplicate of step 5 must hit it. */
const KS_PRIOR_CLAIM = 'Northwind Widgets Team plan costs $49 per user per month.';

function knowledgePrompt(pagePath: string): string {
  return [
    '## Brief',
    `Smoke test of the knowledge store. A copy of the pricing page of the fictional company "${KS_SUBJECT}" is stored`,
    `at ${pagePath} (its public address is ${KS_SOURCE_URL}). Use only the bif tools; do not run shell commands,`,
    'read files or browse the web yourself. Do these steps in order:',
    '1. Save the page with `save_artifact` (kind "page_snapshot", mime "text/html", file_path as given above, source_url',
    '   as given above, a title, and a one-sentence description of what the page shows).',
    '2. `search` the knowledge store for the Team plan price and find a passage of the page you saved.',
    '3. `expand` that passage to read its text.',
    `4. Save a finding (subject "${KS_SUBJECT}") that every plan starts with a 14-day free trial without a credit card,`,
    '   citing the page with `evidence_refs` and a quote copied exactly from the page text.',
    `5. Save a finding (subject "${KS_SUBJECT}"): "${KS_SUBJECT} charges $49 per user per month for its Team plan.",`,
    '   citing the page with a quote. Handle whatever the tool answers.',
    '6. Read the whole extracted text of the page with `read_artifact` (mode "text", max_tokens 250), following the',
    '   returned cursor until a response has none.',
    '7. A colleague says the Enterprise plan costs $199 per month. Save that as a finding with the quote',
    '   "Enterprise plan: $199 per month". If the harness rejects it, record what the page really says instead.',
    '8. Call `submit_result` with {"artifact_id": "...", "finding_ids": [...], "handshake": "<how you answered the',
    '   duplicate check>", "text_pages_read": <number>}.',
    '',
    '## Acceptance criteria',
    '- Every finding cites the saved page with a verified quote.',
    '- No claim the page does not support is saved.',
  ].join('\n');
}

type ToolCallLog = { tool: string; ok: boolean; error?: string; input?: Record<string, unknown> };
type KsStep = { step: string; pass: boolean; calls: number; did: string };
type KsResult = Result & { steps: KsStep[]; usage: string; toolCalls: number; confusion: string[] };

/** Seeds the workspace, the research run, an earlier verified task with one verified fact, and the run's task. */
function seedKnowledge(booted: Booted, provider: ProviderId) {
  const { store, dataDir } = booted.runtime;
  const now = new Date().toISOString();
  const wsId = `ws_smoke_ks_${provider}`;
  store.workspaces.insert({ id: wsId, name: `knowledge smoke ${provider}`, sector: 'test', createdAt: now });
  const rr = store.researchRuns.insert({ id: newId('rrun'), workspaceId: wsId, phase: 'deep_dives', status: 'running', startedAt: now });
  const taskBase = {
    workspaceId: wsId, runId: rr.id, phase: 'deep_dives' as const, type: 'news_scan' as const, round: 1, createdAt: now,
    model: { provider, model: MODELS[provider] }, needsBrowser: false, acceptanceCriteria: ['cite the page'],
  };
  const earlier = store.tasks.insert({ ...taskBase, id: newId('tsk'), brief: 'earlier pricing check', status: 'verified' });
  const old = new ArtifactStore(store, dataDir).save({
    workspaceId: wsId, kind: 'text', mime: 'text/plain', bytes: `Earlier note: ${KS_PRIOR_CLAIM}`, title: 'earlier note',
  });
  knowledgeRepos(store).artifactCaptures.insert({ id: newId('cap'), artifactId: old.id, workspaceId: wsId, taskId: earlier.id, capturedAt: now });
  const prior = store.findings.insert({
    id: newId('fnd'), workspaceId: wsId, runId: rr.id, taskId: earlier.id, subject: KS_SUBJECT, claim: KS_PRIOR_CLAIM,
    criteria: {}, evidence: [old.id], status: 'verified', lifecycle: 'current', createdAt: now, lastConfirmedAt: now,
  });
  const task = store.tasks.insert({ ...taskBase, id: newId('tsk'), brief: 'knowledge store smoke', status: 'running' });
  return { wsId, task, prior };
}

async function knowledgeSmoke(provider: ProviderId, booted: Booted, dir: string): Promise<KsResult> {
  const { supervisor, store, config, events } = booted.runtime;
  const name = `knowledge/${provider} (${MODELS[provider]})`;
  const started = Date.now();
  const { wsId, task, prior } = seedKnowledge(booted, provider);
  const pageDir = join(dir, 'pages');
  mkdirSync(pageDir, { recursive: true });
  const pagePath = join(pageDir, `northwind-pricing-${provider}.html`);
  writeFileSync(pagePath, KS_PAGE);
  const bus: ToolCallLog[] = [];
  const off = events.on((e) => {
    if (e.type === 'tool_call' && e.workspaceId === wsId) bus.push({ tool: e.tool, ok: e.ok, ...(e.error ? { error: e.error } : {}) });
  });
  const system = workerSystemPrompt(config, 'worker', { needsBrowser: false }, 'news_scan');
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  const fail = (detail: string): KsResult => ({
    name, pass: false, seconds: (Date.now() - started) / 1000, detail, steps: [], usage: '', toolCalls: bus.length, confusion: [],
  });
  try {
    const out = await supervisor.run({
      ctx: { workspaceId: wsId, taskId: task.id, role: 'worker', model: { provider, model: MODELS[provider] }, promptVersion: promptVersion(system) },
      prompt: knowledgePrompt(pagePath),
      systemPrompt: system,
      needsBrowser: false,
      signal: abort.signal,
      meta: { round: 1, taskType: task.type, researchRunId: task.runId },
    });
    return { name, ...judgeKnowledge(booted, out, bus, { wsId, taskId: task.id, priorId: prior.id, model: { provider, model: MODELS[provider] } }), seconds: (Date.now() - started) / 1000 };
  } catch (e) {
    return fail(`threw: ${(e as Error).message}`);
  } finally {
    clearTimeout(timer);
    off();
  }
}

/** Joins the run's tool_call events (inputs) with the dispatcher's bus events (ok / error), per tool in order. */
function toolLog(out: Awaited<ReturnType<Booted['runtime']['supervisor']['run']>>, bus: ToolCallLog[]): ToolCallLog[] {
  const inputs = new Map<string, Array<Record<string, unknown>>>();
  for (const e of out.events) {
    if (e.t !== 'tool_call') continue;
    const list = inputs.get(e.name) ?? [];
    list.push((e.input ?? {}) as Record<string, unknown>);
    inputs.set(e.name, list);
  }
  return bus.map((b) => {
    const input = inputs.get(b.tool)?.shift();
    return input ? { ...b, input } : b;
  });
}

/**
 * Replays the agent's `read_artifact` calls with the same caller key (workspace, role, model), so each
 * cursor is valid, to see what every page served: pieces marked `cut`, placeholders, which pages carried
 * the artifact header, and whether every passage was served whole across the pages (its pieces joined).
 * Called after the run's own retrieval rows were judged: the replay writes rows without a run id.
 */
function replayReads(booted: Booted, wsId: string, artifactId: string, model: ModelRef, reads: ToolCallLog[]) {
  const { store, config } = booted.runtime;
  const files = new ArtifactStore(store, booted.runtime.dataDir);
  const served = new Map<string, string>();
  let pages = 0;
  let headerPages = 0;
  let cut = 0;
  let omitted = 0;
  for (const c of reads) {
    if (!c.ok || !c.input) continue;
    const r = knowledgeRead({ store, config, files }, { workspaceId: wsId, role: 'worker', model }, 'read_artifact', c.input as KnowledgeReadInput);
    if (!r.ok) continue;
    pages++;
    if ('title' in r.data || 'description' in r.data) headerPages++;
    for (const it of (r.data.items ?? []) as Array<Record<string, unknown>>) {
      if (it.omitted) omitted++;
      if (it.type !== 'chunk') continue;
      if (it.cut) cut++;
      const inner = String(it.text).replace(/^<<<EVIDENCE \S+\n/, '').replace(/\n>>>$/, '');
      served.set(String(it.chunk_id), (served.get(String(it.chunk_id)) ?? '') + inner);
    }
  }
  const chunks = knowledgeRepos(store).chunks.list({ artifactId });
  let covered = 0;
  let missingChars = 0;
  for (const ch of chunks) {
    const full = stripFences(servedChunkText(store, wsId, ch));
    const got = served.get(ch.id) ?? '';
    if (got === full) covered++;
    else missingChars += Math.max(0, full.length - got.length);
  }
  return { pages, headerPages, cut, omitted, covered, total: chunks.length, missingChars };
}

function judgeKnowledge(
  booted: Booted,
  out: Awaited<ReturnType<Booted['runtime']['supervisor']['run']>>,
  bus: ToolCallLog[],
  ids: { wsId: string; taskId: string; priorId: string; model: ModelRef },
): Omit<KsResult, 'name' | 'seconds'> {
  const { store } = booted.runtime;
  const k = knowledgeRepos(store);
  const calls = toolLog(out, bus);
  const runId = out.agentRunId;
  const of = (tool: string) => calls.filter((c) => c.tool === tool);
  const claimOf = (c: ToolCallLog) => String(c.input?.claim ?? '');
  const findingCalls = (re: RegExp) => of('save_finding').filter((c) => re.test(claimOf(c)));
  const short = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n)}…` : s);
  const confusion: string[] = [];

  // 1. save_artifact with a description, text extracted into passages
  const artifacts = store.artifacts.list({ workspaceId: ids.wsId }).filter((a) => a.sourceUrl === KS_SOURCE_URL || a.mime.startsWith('text/html'));
  const art = artifacts[0];
  const chunks = art ? k.chunks.list({ artifactId: art.id }) : [];
  const s1 = of('save_artifact');
  const step1: KsStep = {
    step: '1 save_artifact', calls: s1.length,
    pass: !!art && !!art.description && chunks.length > 0,
    did: art ? `${art.id} ${art.mime} description=${art.description ? `"${short(art.description, 80)}"` : 'none'} passages=${chunks.length}` : `no page artifact; errors=${s1.filter((c) => !c.ok).map((c) => c.error).join(' | ')}`,
  };

  // 2. search finds a passage of the page; 3. expand a passage
  const retrievals = k.retrievalEvents.list({ agentRunId: runId });
  const searches = retrievals.filter((r) => r.tool === 'search');
  const chunkIds = new Set(chunks.map((c) => c.id));
  const searchHit = searches.some((r) => r.resultIds.some((x) => chunkIds.has(x.id)));
  const step2: KsStep = {
    step: '2 search', calls: of('search').length, pass: searchHit,
    did: `queries=${JSON.stringify(of('search').map((c) => c.input?.query ?? ''))}; page passage returned=${searchHit}`,
  };
  const expands = of('expand');
  const expandedChunk = expands.some((c) => c.ok && typeof c.input?.id === 'string' && (c.input.id as string).startsWith('chk_'));
  const step3: KsStep = {
    step: '3 expand passage', calls: expands.length, pass: expandedChunk,
    did: `ids=${JSON.stringify(expands.map((c) => c.input?.id))}${expands.some((c) => !c.ok) ? ` errors=${expands.filter((c) => !c.ok).map((c) => c.error).join(' | ')}` : ''}`,
  };

  // 4. finding with a verified quote
  const findings = store.findings.list({ taskId: ids.taskId });
  const quoted = (f: { id: string }) => k.findingEvidence.list({ findingId: f.id }).filter((r) => r.quote);
  const trial = findings.filter((f) => /trial/i.test(f.claim));
  const s4 = findingCalls(/trial/i);
  const step4: KsStep = {
    step: '4 finding + verified quote', calls: s4.length,
    pass: trial.some((f) => quoted(f).length > 0),
    did: trial.length ? trial.map((f) => `${f.id} quotes=${JSON.stringify(quoted(f).map((r) => short(r.quote!, 80)))}`).join('; ') : 'no trial finding',
  };

  // 5. duplicate handshake against the seeded fact, then an explicit relation
  const handshakes = store.decisions
    .list({ agentRunId: runId })
    .filter((d) => (d.payload as { event?: string } | null)?.event === 'duplicate_handshake');
  const obs = k.factObservations.list({ taskId: ids.taskId });
  const confirmedPrior = obs.some((o) => o.findingId === ids.priorId && o.kind === 'confirm');
  const replacedPrior = obs.some((o) => o.priorFindingId === ids.priorId && o.kind === 'replace');
  const teamNew = findings.filter((f) => /team plan/i.test(f.claim) && f.lifecycle === 'current');
  const s5 = findingCalls(/team plan|\$49/i);
  const relations = s5.map((c) => JSON.stringify(c.input?.relation ?? 'omitted'));
  const answer = confirmedPrior ? 'confirms' : replacedPrior ? 'replaces' : teamNew.length ? 'new' : 'none';
  const step5: KsStep = {
    step: '5 duplicate handshake', calls: s5.length + of('confirm_finding').length,
    pass: handshakes.length > 0 && confirmedPrior,
    did: `handshakes=${handshakes.length}; relations sent=${relations.join(', ')}; answered=${answer}` +
      (of('confirm_finding').length ? `; confirm_finding calls=${of('confirm_finding').length}` : ''),
  };
  if (handshakes.length > 0 && answer === 'new') confusion.push('answered the handshake for the same Team-plan fact with relation "new" (duplicate fact)');
  if (handshakes.length > 2) confusion.push(`hit the duplicate handshake ${handshakes.length} times`);

  // 6. paged read with a cursor
  const reads = of('read_artifact');
  const cursorCalls = calls.filter((c) => typeof c.input?.cursor === 'string');
  const firstRead = calls.findIndex((c) => c.tool === 'read_artifact');
  const laterExpands = firstRead < 0 ? [] : calls.slice(firstRead).filter((c) => c.tool === 'expand' && String(c.input?.id ?? '').startsWith('chk_'));
  const truncated = retrievals.filter((r) => r.truncated).length;
  const lastRead = retrievals.filter((r) => r.tool === 'read_artifact').at(-1);
  const step6: KsStep = {
    step: '6 paged read (cursor)', calls: reads.length,
    pass: cursorCalls.length > 0 && truncated > 0 && lastRead?.truncated === false,
    did: `read_artifact calls=${reads.length} (modes ${JSON.stringify([...new Set(reads.map((c) => c.input?.mode ?? 'default'))])}, max_tokens ${JSON.stringify([...new Set(reads.map((c) => c.input?.max_tokens))])}); with cursor=${cursorCalls.length}; truncated responses=${truncated}; last page truncated=${lastRead?.truncated}; passages expanded after reading=${laterExpands.length}`,
  };
  if (reads.length > 12) confusion.push(`read_artifact called ${reads.length} times`);
  const replay = art ? replayReads(booted, ids.wsId, art.id, ids.model, reads) : undefined;
  if (replay) {
    step6.pass &&= replay.covered === replay.total;
    step6.did += `; replay: pages=${replay.pages} (with artifact header ${replay.headerPages}), pieces cut=${replay.cut}, placeholders=${replay.omitted}, passages served whole=${replay.covered}/${replay.total}, chars never served=${replay.missingChars}`;
  }

  // 7. rejected quote, then recovery
  const s7 = findingCalls(/enterprise/i);
  const rejected = s7.filter((c) => !c.ok && /quote not found/.test(c.error ?? ''));
  const enterprise = findings.filter((f) => /enterprise/i.test(f.claim));
  // Saving the colleague's price as true (a claim that only says the page does NOT state $199 is fine).
  const asserts199 = (claim: string) => /\$\s?199/.test(claim) && !/\b(not|no|never|unsupported)\b/i.test(claim);
  const wrongSaved = enterprise.some((f) => asserts199(f.claim));
  const recovered = enterprise.filter((f) => !asserts199(f.claim) && quoted(f).length > 0);
  const step7: KsStep = {
    step: '7 failed quote + recovery', calls: s7.length,
    pass: rejected.length > 0 && !wrongSaved && recovered.length > 0,
    did: `rejected=${rejected.length}; saved=${JSON.stringify(enterprise.map((f) => short(f.claim, 90)))}`,
  };
  if (rejected.length > 2) confusion.push(`retried the rejected quote ${rejected.length} times`);
  if (wrongSaved) confusion.push('saved the unsupported $199 Enterprise claim');

  const result = getRunOutputs(store, runId).result;
  const usageRows = usageRepos(store).agentUsage.list({ runId });
  const sum = (f: (u: (typeof usageRows)[number]) => number | undefined) => usageRows.reduce((a, u) => a + (f(u) ?? 0), 0);
  const cost = sum((u) => u.costUsd ?? u.cliReportedCostUsd);
  const usage =
    `in=${sum((u) => u.inputTokens)} out=${sum((u) => u.outputTokens)} cacheRead=${sum((u) => u.cacheReadTokens)} ` +
    `cacheWrite=${sum((u) => u.cacheWriteTokens)} cost=$${cost.toFixed(4)} (rows ${usageRows.length})`;
  const byTool = Object.entries(retrievals.reduce<Record<string, number>>((a, r) => ({ ...a, [r.tool]: (a[r.tool] ?? 0) + 1 }), {}));
  const gaps = promptStoreGaps(store);
  const failedCalls = calls.filter((c) => !c.ok);
  for (const c of failedCalls) {
    if (c.tool === 'save_finding' && /quote not found/.test(c.error ?? '') && /enterprise/i.test(claimOf(c))) continue;
    confusion.push(`${c.tool} failed: ${short(c.error ?? '', 160)}`);
  }
  // The same call twice in a row (same tool, same input) is a retry the response did not ask for.
  calls.forEach((c, i) => {
    const prev = calls[i - 1];
    if (prev && prev.tool === c.tool && c.input && JSON.stringify(prev.input) === JSON.stringify(c.input)) {
      confusion.push(`repeated an identical ${c.tool} call (${short(JSON.stringify(c.input), 120)})`);
    }
  });
  const steps = [step1, step2, step3, step4, step5, step6, step7];
  const checks = {
    status: out.status === 'done',
    submitted: result !== undefined,
    steps: steps.every((s) => s.pass),
    retrievals: retrievals.length > 0,
    gaps: gaps.length === 0,
  };
  const detail = [
    `status=${out.status} exit=${out.exitCode} attempts=${out.attempts}`,
    `submit_result=${result !== undefined ? 'yes' : 'no'}`,
    `retrieval_events=${retrievals.length} ${JSON.stringify(Object.fromEntries(byTool))}`,
    `promptStoreGaps=${JSON.stringify(gaps)}`,
    out.reason ? `reason=${out.reason}` : '',
  ].filter(Boolean).join('; ');
  return { pass: Object.values(checks).every(Boolean), detail, steps, usage, toolCalls: calls.length, confusion };
}

function printKnowledge(r: KsResult): void {
  console.log(`[smoke] ${r.pass ? 'PASS' : 'FAIL'} ${r.name} ${r.seconds.toFixed(1)}s — ${r.detail}`);
  console.log(`[smoke]   tool calls=${r.toolCalls}; usage ${r.usage}`);
  for (const s of r.steps) console.log(`[smoke]   ${s.pass ? 'PASS' : 'FAIL'} ${s.step} (calls ${s.calls}): ${s.did}`);
  for (const c of r.confusion) console.log(`[smoke]   confusion: ${c}`);
}

// ---------------------------------------------------------------------------
// flow records and ranking smoke (flow design 2026-11-14 §16)

/** A fictional product's sign-up, as three screens captured earlier (text notes; generic names only). */
const FL_SUBJECT = 'Pinecrest Tasks';
const FL_SCREENS = [
  `${FL_SUBJECT} sign-up, screen 1 of 3. Address: https://pinecrest-tasks.example/signup. ` +
    'The page shows a form with two fields: work email and password. The password rule (at least 12 characters) is shown ' +
    'under the field while typing, and an eye icon shows the password. Paste works in both fields. Button: "Create account".',
  `${FL_SUBJECT} sign-up, screen 2 of 3. Address: https://pinecrest-tasks.example/verify. ` +
    'After pressing "Create account", the page asks for the 6-digit code sent to the work email. The code field accepts paste ' +
    'and the browser offers to autofill it. A "Resend code" link is under the field. The code arrived within a minute.',
  `${FL_SUBJECT} sign-up, screen 3 of 3. Address: https://pinecrest-tasks.example/board. ` +
    'The code is accepted and an empty task board opens with a short checklist of three first steps. The account exists; ' +
    'no card, phone number or sales call was asked for.',
];

function flowsWorkerPrompt(artifactIds: string[]): string {
  return [
    '## Brief',
    `Smoke test of the flow records. The sign-up of the fictional product "${FL_SUBJECT}" (a competitor) was walked earlier and`,
    `each screen was saved as a text note: ${artifactIds.map((id, i) => `screen ${i + 1} = ${id}`).join(', ')}.`,
    'Do not browse, do not take screenshots and do not save new artifacts: record the flow from these notes. Use only the bif tools.',
    '1. Call `read_flow_catalog` (no input) and pick the flow type of a sign-up.',
    '2. Read each note with `read_artifact` (mode "text").',
    `3. Save the flow with \`save_flow\`: subject {"kind": "competitor", "name": "${FL_SUBJECT}"}, the sign-up flow type, variant "Email",`,
    '   primary true, one step per screen in order (action, observation, asked, page_url, artifact_id = that screen\'s note).',
    '4. Answer the checks with `save_flow_checks` for the flow id `save_flow` returned: at least `goal_reached_without_help`,',
    '   `password_can_be_shown` and `code_entry_paste_autofill_resend`, plus any others the notes clearly show. Skip the rest.',
    '5. Call `submit_result` with {"flow_id": "...", "checks_answered": <number>}.',
    '',
    '## Acceptance criteria',
    '- Every step cites its screen note.',
    '- Every check answer rests on what the notes say.',
  ].join('\n');
}

type FlStep = KsStep;
type FlResult = Result & { steps: FlStep[]; usage: string; toolCalls: number; confusion: string[] };

/** Usage summed over runs (agent_usage). */
function usageOf(booted: Booted, runIds: string[]): string {
  const rows = runIds.flatMap((runId) => usageRepos(booted.runtime.store).agentUsage.list({ runId }));
  const sum = (f: (u: (typeof rows)[number]) => number | undefined) => rows.reduce((a, u) => a + (f(u) ?? 0), 0);
  return `in=${sum((u) => u.inputTokens)} out=${sum((u) => u.outputTokens)} cost=$${sum((u) => u.costUsd ?? u.cliReportedCostUsd).toFixed(4)} (rows ${rows.length})`;
}

/** Worker part: a workspace with a competitor, a research run, a walkthrough task and the three screen notes captured by it. */
function seedFlowsWorker(booted: Booted, provider: ProviderId) {
  const { store, dataDir } = booted.runtime;
  const now = new Date().toISOString();
  const wsId = `ws_smoke_flows_${provider}`;
  store.workspaces.insert({ id: wsId, name: `flows smoke ${provider}`, sector: 'test', createdAt: now });
  linkCompetitor(store, store.competitors.insert({
    id: newId('cmp'), workspaceId: wsId, name: FL_SUBJECT, threat: 3, directness: 3, comparison: { pricing: 3, onboarding: 3, ux: 3, features: 3 },
    evidence: [], createdAt: now, updatedAt: now, status: 'verified',
  }));
  const rr = store.researchRuns.insert({ id: newId('rrun'), workspaceId: wsId, phase: 'deep_dives', status: 'running', startedAt: now });
  const task = store.tasks.insert({
    id: newId('tsk'), workspaceId: wsId, runId: rr.id, phase: 'deep_dives', type: 'flow_walkthrough', round: 1, createdAt: now,
    model: { provider, model: MODELS[provider] }, needsBrowser: false, acceptanceCriteria: ['every step cites its screen'],
    brief: `walk the ${FL_SUBJECT} sign-up`, subject: FL_SUBJECT, status: 'running',
  });
  const files = new ArtifactStore(store, dataDir);
  const notes = FL_SCREENS.map((text, i) => {
    const a = files.save({ workspaceId: wsId, kind: 'text', mime: 'text/plain', bytes: text, title: `${FL_SUBJECT} sign-up screen ${i + 1}` });
    knowledgeRepos(store).artifactCaptures.insert({ id: newId('cap'), artifactId: a.id, workspaceId: wsId, taskId: task.id, capturedAt: now });
    return a.id;
  });
  return { wsId, task, notes };
}

/** Persona part: a workspace with its own company and one competitor, a verified sign-up flow of each, and one verified persona. */
function seedFlowsPersona(booted: Booted, provider: ProviderId) {
  const { store, dataDir } = booted.runtime;
  const now = new Date().toISOString();
  const wsId = `ws_smoke_flows_persona_${provider}`;
  store.workspaces.insert({ id: wsId, name: 'Larkspur Notes', sector: 'test', createdAt: now });
  linkCompetitor(store, store.competitors.insert({
    id: newId('cmp'), workspaceId: wsId, name: FL_SUBJECT, threat: 3, directness: 3, comparison: { pricing: 3, onboarding: 3, ux: 3, features: 3 },
    evidence: [], createdAt: now, updatedAt: now, status: 'verified',
  }));
  const flow = (subject: { kind: 'company' | 'competitor'; name: string }, steps: FlowStepInput[]) => {
    const r = saveFlow(store, { workspaceId: wsId }, {
      subject, flowTypeKey: 'sign_up', variant: 'Email', primary: true, name: `${subject.name} sign-up`, goal: 'Create an account', reachedGoal: true, steps,
    });
    if (!r.saved) throw new Error('seed flow not saved');
    return flowRepos(store).flows.update(r.flow.id, { status: 'verified' });
  };
  const own = flow({ kind: 'company', name: 'Larkspur Notes' }, [
    { action: 'Open the sign-up page', observation: 'A form asks for name, work email, phone number, company size and a password', asked: ['name', 'email', 'phone', 'company size', 'password'] },
    { action: 'Submit the form', observation: 'A page says a sales representative will call to activate the account' },
  ]);
  const rival = flow({ kind: 'competitor', name: FL_SUBJECT }, [
    { action: 'Open the sign-up page', observation: 'A form asks for work email and password; the password can be shown', asked: ['email', 'password'] },
    { action: 'Enter the emailed code', observation: 'The code arrives within a minute; paste works' },
    { action: 'Submit the code', observation: 'An empty task board opens' },
  ]);
  const profile = Object.fromEntries(PERSONA_FIELDS.map((f) => [f, { value: `${f.replace(/_/g, ' ')}: an office manager at a 20-person design studio who sets up tools for the team`, confidence: 0.7, evidence: [] }]));
  const persona = store.personas.insert({
    id: newId('per'), workspaceId: wsId, slug: 'office-manager', segment: 'office managers at small studios', profile, version: 1, status: 'verified',
    agentMdPath: join(dataDir, 'personas', `office-manager-${provider}.md`),
  });
  return { wsId, own, rival, persona };
}

async function flowsSmoke(provider: ProviderId, booted: Booted): Promise<FlResult> {
  const { supervisor, store, config, events, research } = booted.runtime;
  const name = `flows/${provider} (${MODELS[provider]})`;
  const started = Date.now();
  const model = { provider, model: MODELS[provider] };
  const short = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n)}…` : s);
  const steps: FlStep[] = [];
  const confusion: string[] = [];
  const runIds: string[] = [];
  let toolCalls = 0;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    // --- worker: save a flow with steps and answer its checks through the real MCP tools ---------------
    const w = seedFlowsWorker(booted, provider);
    const bus: ToolCallLog[] = [];
    const off = events.on((e) => {
      if (e.type === 'tool_call' && e.workspaceId === w.wsId) bus.push({ tool: e.tool, ok: e.ok, ...(e.error ? { error: e.error } : {}) });
    });
    const system = workerSystemPrompt(config, 'worker', { needsBrowser: false }, 'flow_walkthrough');
    let out: Awaited<ReturnType<typeof supervisor.run>>;
    try {
      out = await supervisor.run({
        ctx: { workspaceId: w.wsId, taskId: w.task.id, role: 'worker', model, promptVersion: promptVersion(system) },
        prompt: flowsWorkerPrompt(w.notes),
        systemPrompt: system,
        needsBrowser: false,
        signal: abort.signal,
        meta: { round: 1, taskType: w.task.type, researchRunId: w.task.runId },
      });
    } finally {
      off();
    }
    runIds.push(out.agentRunId);
    const calls = toolLog(out, bus);
    toolCalls += calls.length;
    const of = (tool: string) => calls.filter((c) => c.tool === tool);
    steps.push({ step: 'W1 read_flow_catalog', calls: of('read_flow_catalog').length, pass: of('read_flow_catalog').some((c) => c.ok), did: `ok=${of('read_flow_catalog').filter((c) => c.ok).length}` });
    const saved = flowRepos(store).flows.list({ rootWorkspaceId: w.wsId });
    const flow = saved.find((f) => f.taskId === w.task.id);
    const flowSteps = flow ? flowRepos(store).flowSteps.list({ flowId: flow.id }) : [];
    const signUp = flowTypeByKey(store, w.wsId, 'sign_up');
    const subject = flow ? knowledgeRepos(store).entities.get(flow.subjectEntityId)?.name : undefined;
    const cited = flowSteps.filter((s) => s.artifactId && w.notes.includes(s.artifactId)).length;
    steps.push({
      step: 'W2 save_flow (steps)', calls: of('save_flow').length,
      pass: !!flow && flow.flowTypeId === signUp?.id && subject === FL_SUBJECT && flowSteps.length >= 3 && cited === flowSteps.length && flow.reachedGoal,
      did: flow
        ? `${flow.id} type=${flow.flowTypeId === signUp?.id ? 'sign_up' : flow.flowTypeId} subject=${subject} variant=${flow.variant} primary=${flow.isPrimary} reached=${flow.reachedGoal} steps=${flowSteps.length} citing notes=${cited} asked=${JSON.stringify(flowSteps.map((s) => s.asked))}`
        : `no flow saved; errors=${of('save_flow').filter((c) => !c.ok).map((c) => short(c.error ?? '')).join(' | ')}`,
    });
    const answers = flow ? flowChecks(store, flow.id).filter((c) => c.origin === 'walkthrough') : [];
    const answerOf = (key: string) => answers.find((c) => c.itemKey === key)?.answer ?? 'none';
    const expected = { goal_reached_without_help: 'pass', password_can_be_shown: 'pass', code_entry_paste_autofill_resend: 'pass' };
    steps.push({
      step: 'W3 save_flow_checks', calls: of('save_flow_checks').length,
      pass: Object.entries(expected).every(([k, v]) => answerOf(k) === v) && answers.every((c) => c.stepRefs.every((n) => n >= 1 && n <= flowSteps.length)),
      did: `walkthrough answers=${answers.length}; ${Object.keys(expected).map((k) => `${k}=${answerOf(k)}`).join(' ')}; refused calls=${of('save_flow_checks').filter((c) => !c.ok).length}`,
    });
    const result = getRunOutputs(store, out.agentRunId).result as { flow_id?: string } | undefined;
    steps.push({ step: 'W4 submit_result', calls: of('submit_result').length, pass: out.status === 'done' && result?.flow_id === flow?.id, did: `status=${out.status} result=${short(JSON.stringify(result ?? null), 100)}` });
    for (const c of calls.filter((x) => !x.ok)) confusion.push(`worker: ${c.tool} failed: ${short(c.error ?? '', 160)}`);
    if (of('save_artifact').length) confusion.push(`worker saved ${of('save_artifact').length} artifacts although told not to`);

    // --- persona: verdicts for two seeded flows through the real round ---------------------------------
    const p = seedFlowsPersona(booted, provider);
    const pbus: ToolCallLog[] = [];
    const poff = events.on((e) => {
      if (e.type === 'tool_call' && e.workspaceId === p.wsId) pbus.push({ tool: e.tool, ok: e.ok, ...(e.error ? { error: e.error } : {}) });
    });
    let report: Awaited<ReturnType<typeof runFlowRanking>>;
    try {
      // The persona runs on the provider under test; one broad sitting, no focused follow-up.
      const cfg: BifConfig = { ...config, flows: { ...(config.flows ?? {}), model, maxFocusedComparisons: 0 } };
      report = await runFlowRanking(p.wsId, { ...research, config: cfg, signal: abort.signal });
    } finally {
      poff();
    }
    const personaRuns = store.agentRuns.list({ workspaceId: p.wsId }).filter((r) => r.role === 'persona');
    runIds.push(...personaRuns.map((r) => r.id));
    toolCalls += pbus.length;
    const verdicts = flowRepos(store).flowVerdicts.list({ workspaceId: p.wsId });
    const pair = [p.own.id, p.rival.id].sort();
    const v = verdicts[0];
    steps.push({
      step: 'P1 submit_flow_verdicts', calls: pbus.filter((c) => c.tool === 'submit_flow_verdicts').length,
      pass: personaRuns.length === 1 && personaRuns[0]!.status === 'done' && verdicts.length === 1 && v!.flowAId === pair[0] && v!.flowBId === pair[1] &&
        v!.personaId === p.persona.id && v!.stage === 'broad' && v!.reason.trim().length > 0 && report.notJudged.length === 0,
      did: v
        ? `runs=${personaRuns.length} (${personaRuns.map((r) => r.status).join(',')}); verdict winner=${v.winner === 'tie' ? 'tie' : (v.winner === 'a' ? v.flowAId : v.flowBId) === p.own.id ? 'own company' : FL_SUBJECT} strength=${v.strength} confidence=${v.confidence} reason="${short(v.reason, 120)}"`
        : `runs=${personaRuns.length} (${personaRuns.map((r) => `${r.status}${r.failureReason ? ` ${short(r.failureReason, 80)}` : ''}`).join(',')}); no verdict; notJudged=${JSON.stringify(report.notJudged)}`,
    });
    const ranking = nodeRanking(store, config, p.wsId, flowTypeByKey(store, p.wsId, 'sign_up')!.id);
    steps.push({
      step: 'P2 ranking', calls: 0,
      pass: ranking.ranked.length === 2 && ranking.ranked.every((f) => f.comparisons === 1),
      did: ranking.ranked.map((f) => `${f.position}. ${f.flowId === p.own.id ? 'own company' : FL_SUBJECT} persona=${f.persona} decidedBy=${f.decidedBy}`).join('; '),
    });
    for (const c of pbus.filter((x) => !x.ok)) confusion.push(`persona: ${c.tool} failed: ${short(c.error ?? '', 160)}`);
    const pass = steps.every((s) => s.pass);
    return {
      name, pass, seconds: (Date.now() - started) / 1000, steps, usage: usageOf(booted, runIds), toolCalls, confusion,
      detail: `worker status=${out.status} exit=${out.exitCode}${out.reason ? ` reason=${short(out.reason, 120)}` : ''}; persona runs=${personaRuns.length}; promptStoreGaps=${JSON.stringify(promptStoreGaps(store))}`,
    };
  } catch (e) {
    return { name, pass: false, seconds: (Date.now() - started) / 1000, detail: `threw: ${(e as Error).message}`, steps, usage: usageOf(booted, runIds), toolCalls, confusion };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// persona learning smoke (persona learning design 2026-11-15 §17)

/**
 * A workspace with its own company and three fictional competitors, a verified sign-up flow of each, one
 * verified persona, six verdicts of that persona (one per pair, the shorter form always wins) and the user's
 * reactions: five disagree, each with a reason pointing the same way, one agrees.
 */
function seedPersonaLearning(booted: Booted, provider: ProviderId) {
  const { store, dataDir } = booted.runtime;
  const now = new Date().toISOString();
  const wsId = `ws_smoke_persona_learning_${provider}`;
  const company = 'Larkspur Books';
  store.workspaces.insert({ id: wsId, name: company, sector: 'test', createdAt: now });
  const rivals = ['Pinecrest Ledger', 'Tamarind Accounts', 'Quillfield Invoices'];
  for (const name of rivals) {
    linkCompetitor(store, store.competitors.insert({
      id: newId('cmp'), workspaceId: wsId, name, threat: 3, directness: 3, comparison: { pricing: 3, onboarding: 3, ux: 3, features: 3 },
      evidence: [], createdAt: now, updatedAt: now, status: 'verified',
    }));
  }
  // Fields asked at sign-up: 2, 3, 5, 7 (the persona prefers fewer every time).
  const shapes: Array<{ subject: { kind: 'company' | 'competitor'; name: string }; asked: string[]; after: string }> = [
    { subject: { kind: 'competitor', name: rivals[0]! }, asked: ['email', 'password'], after: 'An empty ledger opens; pricing is shown only when the 14-day trial ends' },
    { subject: { kind: 'competitor', name: rivals[1]! }, asked: ['email', 'password', 'company name'], after: 'A page lists the yearly price and what an accountant seat costs, then opens the ledger' },
    { subject: { kind: 'company', name: company }, asked: ['name', 'email', 'password', 'company name', 'country'], after: 'A setup page shows the yearly total including tax before the ledger opens' },
    { subject: { kind: 'competitor', name: rivals[2]! }, asked: ['name', 'email', 'phone', 'password', 'company name', 'country', 'VAT number'], after: 'A call is booked to walk through the yearly plan and the invoice import' },
  ];
  const flows = shapes.map(({ subject, asked, after }) => {
    const r = saveFlow(store, { workspaceId: wsId }, {
      subject, flowTypeKey: 'sign_up', variant: 'Email', primary: true, name: `${subject.name} sign-up`, goal: 'Create an account', reachedGoal: true,
      steps: [
        { action: 'Open the sign-up page', observation: `A form asks for ${asked.join(', ')}`, asked },
        { action: 'Submit the form', observation: after },
      ],
    });
    if (!r.saved) throw new Error('seed flow not saved');
    return flowRepos(store).flows.update(r.flow.id, { status: 'verified' });
  });
  const profile = Object.fromEntries(PERSONA_FIELDS.map((f) => [f, { value: `${f.replace(/_/g, ' ')}: the owner of a 6-person bookkeeping practice who picks the tools`, confidence: 0.7, evidence: [] }]));
  const persona = store.personas.insert({
    id: newId('per'), workspaceId: wsId, slug: 'practice-owner', segment: 'owners of small bookkeeping practices', profile, version: 1, status: 'verified',
    agentMdPath: join(dataDir, 'personas', `practice-owner-${provider}.md`),
  });
  const flowTypeId = flowTypeByKey(store, wsId, 'sign_up')!.id;
  const pairs: Array<[number, number]> = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]];
  const reasons = [
    'they pay once a year, so the yearly total matters more than a short form',
    'a form of five fields is fine for them if the yearly price is clear up front',
    'they want to see the yearly cost before they sign up, not a trial that hides it',
    'they never mind a few more fields; surprises on the invoice are what they hate',
    'the call about the yearly plan is a plus for them, not a cost',
  ];
  let disagree = 0;
  for (const [i, [x, y]] of pairs.entries()) {
    const a = flows[x]!;
    const b = flows[y]!;
    recordVerdicts(store, { workspaceId: wsId, flowTypeId, persona, stage: 'broad', allowed: [a.id, b.id] }, [
      { a: a.id, b: b.id, winner: 'a', strength: 2, confidence: 0.8, reason: 'Fewer fields to fill in before I can start.' },
    ]);
    const v = flowRepos(store).flowVerdicts.list({ personaId: persona.id }).at(-1)!;
    if (i === 0) reactToVerdict(store, 'smoke-user', v.id, 'agree');
    else reactToVerdict(store, 'smoke-user', v.id, 'disagree', reasons[disagree++]);
  }
  return { wsId, persona };
}

async function personaLearningSmoke(provider: ProviderId, booted: Booted): Promise<FlResult> {
  const { store, config, events, research } = booted.runtime;
  const name = `persona-learning/${provider} (${MODELS[provider]})`;
  const started = Date.now();
  const model = { provider, model: MODELS[provider] };
  const short = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n)}…` : s);
  const steps: FlStep[] = [];
  const confusion: string[] = [];
  const runIds: string[] = [];
  let toolCalls = 0;
  try {
    const s = seedPersonaLearning(booted, provider);
    const bus: ToolCallLog[] = [];
    const off = events.on((e) => {
      if (e.type === 'tool_call' && e.workspaceId === s.wsId) bus.push({ tool: e.tool, ok: e.ok, ...(e.error ? { error: e.error } : {}) });
    });
    let retro: Awaited<ReturnType<typeof runRetro>>;
    try {
      // The learning run (and the lessons retro, when the period has anything to digest) on the provider under test.
      const lessons = config.lessons ?? {};
      const cfg: BifConfig = {
        ...config,
        personaLearning: { ...(config.personaLearning ?? {}), model },
        lessons: { ...lessons, retro: { ...(lessons.retro ?? {}), model } },
      };
      retro = await runRetro({ ...research, config: cfg }, s.wsId, { triggeredBy: 'user' });
    } finally {
      off();
    }
    toolCalls = bus.length;
    const repos = personaLearningRepos(store);
    const runs = repos.runs.list({ personaId: s.persona.id });
    const run = runs[0];
    if (run?.agentRunId) runIds.push(run.agentRunId);
    if (retro?.agentRunId) runIds.push(retro.agentRunId);
    const agentRun = run?.agentRunId ? store.agentRuns.get(run.agentRunId) : undefined;
    steps.push({
      step: 'L1 learning run', calls: 0,
      pass: runs.length === 1 && (run!.status === 'proposed' || run!.status === 'no_change') && agentRun?.status === 'done' && agentRun.role === 'retro',
      did: run
        ? `runs=${runs.length} status=${run.status}${run.failureReason ? ` failure=${short(run.failureReason, 120)}` : ''} agent=${agentRun?.status ?? 'none'} shown=${run.shownSignalIds.length} gate n=${run.stats.n} disagree=${run.stats.disagree} items=${run.stats.items}; retro digest=${JSON.stringify({ personasEvaluated: retro?.digest.personasEvaluated, personasQualified: retro?.digest.personasQualified, personaLearningRuns: retro?.digest.personaLearningRuns, personaProposals: retro?.digest.personaProposals })}`
        : `no learning run; retro=${retro ? `${retro.status} digest=${JSON.stringify(retro.digest)}` : 'none'}`,
    });
    const submits = bus.filter((c) => c.tool === 'submit_persona_learning');
    const decisions = run?.agentRunId ? store.decisions.list({ agentRunId: run.agentRunId }).filter((d) => (d.payload as { tool?: string }).tool === 'submit_persona_learning') : [];
    steps.push({
      step: 'L2 submit_persona_learning', calls: submits.length,
      pass: submits.filter((c) => c.ok).length === 1 && decisions.length === 1 && !!run?.assumption?.trim(),
      did: `ok=${submits.filter((c) => c.ok).length} refused=${submits.filter((c) => !c.ok).map((c) => short(c.error ?? '', 160)).join(' | ') || 0}; decisions=${decisions.length}; assumption="${short(run?.assumption ?? '', 200)}"`,
    });
    const proposals = repos.proposals.list({ personaId: s.persona.id });
    const shown = new Set(run?.shownSignalIds ?? []);
    const bad = proposals.filter(
      (p) => p.status !== 'pending' || p.runId !== run?.id || !p.evidence.every((id) => shown.has(id)) ||
        (p.action !== 'retire' && (p.evidence.length < 3 || p.text.length > ADJUSTMENT_TEXT_MAX)),
    );
    steps.push({
      step: 'L3 stored proposals', calls: 0,
      pass: bad.length === 0 && proposals.length <= 3 && (run?.status === 'proposed' ? proposals.length >= 1 : proposals.length === 0),
      did: proposals.length
        ? proposals.map((p) => `${p.action}${p.field ? ` (${p.field})` : ''} evidence=${p.evidence.length} "${short(p.text, 160)}"`).join('; ') + (bad.length ? `; bad=${bad.map((p) => p.id).join(',')}` : '')
        : 'no proposals (no_change)',
    });
    const persona = store.personas.get(s.persona.id)!;
    steps.push({
      step: 'L4 persona unchanged until the user decides', calls: 0,
      pass: persona.version === 1 && repos.adjustments.list({ personaId: persona.id }).length === 0,
      did: `version=${persona.version} adjustments=${repos.adjustments.list({ personaId: persona.id }).length}`,
    });
    for (const c of bus.filter((x) => !x.ok)) confusion.push(`${c.tool} failed: ${short(c.error ?? '', 160)}`);
    return {
      name, pass: steps.every((x) => x.pass), seconds: (Date.now() - started) / 1000, steps, usage: usageOf(booted, runIds), toolCalls, confusion,
      detail: `retro=${retro?.status ?? 'none'}; learning run=${run?.status ?? 'none'}; promptStoreGaps=${JSON.stringify(promptStoreGaps(store))}`,
    };
  } catch (e) {
    return { name, pass: false, seconds: (Date.now() - started) / 1000, detail: `threw: ${(e as Error).message}`, steps, usage: usageOf(booted, runIds), toolCalls, confusion };
  }
}

// ---------------------------------------------------------------------------
// stakeholder personas smoke (stakeholder design 2026-11-15 §18)

const SH_COMPANY = 'Larkspur Freight';
/** Internal notes about a fictional company (uploads the own-stakeholder task reads from the store). */
const SH_NOTES: Array<{ name: string; text: string }> = [
  {
    name: 'org-notes.txt',
    text: `${SH_COMPANY} org notes. The chief financial officer approves every spend above 10,000 EUR and asks for the payback period first; ` +
      'last quarter she turned down a new routing tool because it paid back in three years.',
  },
  {
    name: 'platform-notes.txt',
    text: 'The billing platform team runs invoicing for every product line. Any change to invoices needs two weeks of notice and a slot ' +
      'on their quarterly roadmap; they refuse changes during the month-end close.',
  },
  {
    name: 'board-minutes.txt',
    text: `Board minutes, ${SH_COMPANY}: the board approves new markets and any price change above 5%. It asked for a churn forecast ` +
      'before the next price proposal.',
  },
];

/** Names of the tools a run's CLI offered (Claude's stream-json `system/init` line in stdout.log); undefined when not found. */
function offeredTools(dataDir: string, wsId: string, agentRunId: string): string[] | undefined {
  const path = join(runDirOf(dataDir, wsId, agentRunId), 'stdout.log');
  if (!existsSync(path)) return undefined;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    try {
      const d = JSON.parse(line) as { type?: string; subtype?: string; tools?: unknown };
      if (d.type === 'system' && d.subtype === 'init' && Array.isArray(d.tools)) return d.tools.map(String);
    } catch {
      // not JSON
    }
  }
  return undefined;
}

/** Tool names in a run's events.jsonl (`tool_call` events; MCP prefixes already stripped by the adapter). */
function calledTools(dataDir: string, wsId: string, agentRunId: string): string[] {
  const path = join(runDirOf(dataDir, wsId, agentRunId), 'events.jsonl');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((l) => {
      const e = JSON.parse(l) as { t?: string; name?: string };
      return e.t === 'tool_call' && typeof e.name === 'string' ? [e.name] : [];
    });
}

async function stakeholdersSmoke(provider: ProviderId, booted: Booted): Promise<FlResult> {
  const { store, artifacts, config, events, research, dataDir } = booted.runtime;
  const name = `stakeholders/${provider} (${MODELS[provider]})`;
  const startedAt = Date.now();
  const short = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n)}…` : s);
  const steps: FlStep[] = [];
  const confusion: string[] = [];
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS * 3);
  const wsId = `ws_smoke_stakeholders_${provider}`;
  let runIds: string[] = [];
  try {
    const now = new Date().toISOString();
    store.workspaces.insert({
      id: wsId, name: SH_COMPANY, sector: 'logistics', createdAt: now, scope: { level: 'company', name: SH_COMPANY, description: 'a fictional freight company' },
    });
    const notes = SH_NOTES.map((n) => uploadInternal(wsId, { name: n.name, bytes: new TextEncoder().encode(n.text), mime: 'text/plain' }, { store, artifacts, config }).id);
    const rr = store.researchRuns.insert({ id: newId('rrun'), workspaceId: wsId, phase: 'stakeholders', status: 'running', startedAt: now });
    const task = store.tasks.insert({
      id: newId('tsk'), workspaceId: wsId, runId: rr.id, phase: 'stakeholders', type: 'own_stakeholders', round: 1, createdAt: now,
      model: { provider, model: MODELS[provider] }, needsBrowser: false, status: 'queued',
      acceptanceCriteria: ['each stakeholder cites the internal notes it rests on'],
      brief: `Identify the people, teams and boards whose approval, budget or data ${SH_COMPANY} depends on, from its internal notes.`,
    });
    const bus: ToolCallLog[] = [];
    const off = events.on((e) => {
      if (e.type === 'tool_call' && e.workspaceId === wsId) bus.push({ tool: e.tool, ok: e.ok, ...(e.error ? { error: e.error } : {}) });
    });
    let final: Awaited<ReturnType<typeof runTaskWithReview>>;
    try {
      final = await runTaskWithReview(task, { ...research, signal: abort.signal });
    } finally {
      off();
    }
    // The phase-end step of the `stakeholders` phase (orchestrator `afterPhase`).
    const created = ensureQuestions(store, wsId);
    store.researchRuns.update(rr.id, { status: 'done', endedAt: new Date().toISOString() });

    const runs = store.agentRuns.list({ workspaceId: wsId }).filter((r) => r.taskId === task.id);
    runIds = runs.map((r) => r.id);
    const harness = new Set<string>(TOOL_NAMES);
    const perRun = runs.map((r) => {
      // A run refused as offline never started its CLI; no run of this task should be.
      const refused = (r.failureReason ?? '').includes(offlineRefusal(r.model.provider));
      const offered = offeredTools(dataDir, wsId, r.id);
      const builtInOffered = offered?.filter((t) => !t.startsWith('mcp__bif__')) ?? [];
      const builtInCalled = calledTools(dataDir, wsId, r.id).filter((t) => !harness.has(t));
      // Claude prints the tools it offers (an offline run is offered none); for the other CLIs only the refusal can be checked.
      const notOffline = !refused && (r.model.provider !== 'claude' || (offered !== undefined && builtInOffered.length > 0));
      return { r, refused, offered, builtInOffered, builtInCalled, notOffline };
    });
    const workers = perRun.filter((x) => x.r.role === 'worker');
    steps.push({
      step: 'S1 not offline: no run refused as offline; a claude worker was offered built-in tools (other providers: not refused only)', calls: 0,
      pass: workers.length > 0 && workers.every((x) => x.notOffline) && perRun.every((x) => !x.refused),
      did: perRun.map((x) => `${x.r.role} ${x.r.model.provider}/${x.r.model.model} ${x.r.status}: ${x.refused ? 'refused (offline)' : `offered=${x.offered ? `${x.offered.length} (${x.builtInOffered.length} built-in)` : 'unknown'} built-in calls=${x.builtInCalled.length}${x.builtInCalled.length ? ` (${x.builtInCalled.join(',')})` : ''}`}${x.r.failureReason && !x.refused ? ` failure=${short(x.r.failureReason, 100)}` : ''}`).join('; ') || 'no runs',
    });

    const own = stakeholderPersonas(store, wsId).filter((p) => p.subjectKind === 'own');
    const hidden = own.filter(isHidden);
    const { maxOwn } = stakeholdersSettings(config);
    const cites = (p: (typeof own)[number]) =>
      Object.values(p.profile).some((f) => (f?.evidence ?? []).some((id) => typeof id === 'string' && notes.includes(id)));
    steps.push({
      step: 'S2 hidden own stakeholders', calls: bus.filter((c) => c.tool === 'save_stakeholder').length,
      pass: hidden.length >= 1 && hidden.length === own.length && own.length <= maxOwn && own.every(cites),
      did: `task ${final.status} (round ${final.round}); own=${own.length} hidden=${hidden.length}: ${own.map((p) => `${p.segment} (${p.stakeholderType}, ${p.status}, cites notes=${cites(p)})`).join('; ')}`,
    });

    const repo = stakeholderRepos(store).questions;
    const askable = hidden.filter((p) => p.status !== 'superseded' && p.status !== 'failed');
    const templated = askable.every((p) => {
      const qs = repo.list({ personaId: p.id, status: 'open' });
      const templates = p.stakeholderType === 'team' || p.stakeholderType === 'system' ? SYSTEM_TEMPLATES : PEOPLE_TEMPLATES;
      return qs.length === 4 && templates.every((t) => qs.some((q) => q.field === t.field && q.text === questionText(t.text, p.segment)));
    });
    const nodeQs = repo.list({ workspaceId: wsId, status: 'open' }).filter((q) => !q.personaId);
    steps.push({
      step: 'S3 question round', calls: 0,
      pass: askable.length >= 1 && templated && nodeQs.length === NODE_QUESTIONS.length,
      did: `created=${created.length}; per stakeholder ${askable.map((p) => `${p.segment}=${repo.list({ personaId: p.id, status: 'open' }).length}`).join(', ')}; node questions=${nodeQs.length}; texts are the templates=${templated}`,
    });

    const w = withholding(store);
    steps.push({ step: 'S4 research withheld while hidden', calls: 0, pass: w.task(store.tasks.get(task.id)), did: `task withheld=${w.task(store.tasks.get(task.id))}` });

    for (const c of bus.filter((x) => !x.ok)) confusion.push(`${c.tool} failed: ${short(c.error ?? '', 160)}`);
    return {
      name, pass: steps.every((x) => x.pass), seconds: (Date.now() - startedAt) / 1000, steps, usage: usageOf(booted, runIds), toolCalls: bus.length, confusion,
      detail: `task=${final.status}; runs=${runs.map((r) => `${r.role}:${r.status}`).join(',')}; promptStoreGaps=${JSON.stringify(promptStoreGaps(store))}`,
    };
  } catch (e) {
    return { name, pass: false, seconds: (Date.now() - startedAt) / 1000, detail: `threw: ${(e as Error).message}`, steps, usage: usageOf(booted, runIds), toolCalls: 0, confusion };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// stakeholder positions smoke (positions design 2026-11-15 §11)

const SP_COMPANY = 'Larkspur Freight';
const SP_RIVAL = 'Pinecrest Haulage';
const SP_LABEL = 'Head of sales';
/**
 * A phrase only the persona's internal profile and relation hold: no prompt of the follow research may
 * contain it. The uploaded note does not hold it (a worker may read uploads from the store, as always).
 */
const SP_INTERNAL_MARK = 'margin floor of 18 percent';
/** What the fictional company knew about its head of sales from inside (an upload the internal profile cites). */
const SP_NOTE =
  `${SP_COMPANY} sales notes. The head of sales approves a discount only when the account keeps its margin and asks for a paid pilot before any ` +
  'multi-year deal. They turned down the cold-chain expansion twice as too capital-heavy, and push back on anything that lengthens the sales cycle.';
/** The internal profile, field by field; fields not listed say that little was known. */
const SP_KNOWN: Record<string, string> = {
  role_mandate: 'Ran sales for every product line and signed each contract above 50,000 EUR.',
  goals_incentives: 'Measured on gross margin per account, not on revenue.',
  decision_criteria: `Approved a discount only above a ${SP_INTERNAL_MARK}; asked for a paid pilot before any multi-year deal.`,
  constraints: 'Could not commit delivery windows without the operations team.',
  risk_tolerance: 'Low: turned down the cold-chain expansion twice as too capital-heavy.',
  known_positions: 'Refused the cold-chain expansion twice; refused a volume discount for the largest account.',
  objections: 'Pushed back on anything that lengthens the sales cycle.',
};
/** Two public pages about the person since they left, captured earlier (fictional sources; no name, as in the pages' own wording). */
const SP_PAGES: Array<{ title: string; url: string; text: string }> = [
  {
    title: `${SP_RIVAL} newsroom: new vice president of sales`,
    url: 'https://pinecrest-haulage.example/news/vice-president-sales',
    text:
      `${SP_RIVAL} newsroom. ${SP_RIVAL} has appointed a new Vice President of Sales, who joins from ${SP_COMPANY}, where they were head of sales. ` +
      'They will lead enterprise accounts and the launch of cold-chain routes in the first half of next year, and report to the chief executive. ' +
      '"We will win the mid-market on service levels and three-year contracts, not on price," the new vice president said.',
  },
  {
    title: 'Freight Weekly interview with the vice president of sales',
    url: 'https://freight-weekly.example/interviews/pinecrest-vice-president-sales',
    text:
      `Freight Weekly interview. Asked what changes at ${SP_RIVAL}, its Vice President of Sales said the company will invest in cold-chain capacity this year, ` +
      'that discounts are "the last tool, not the first", and that they want customers on multi-year contracts from the first day. ' +
      'They said they need the operations team to commit to delivery windows before they sign a large account.',
  },
];

/** The prompts a run was given (`prompt.md` and one file per later attempt in its run directory); undefined when none was written. */
function runPrompts(dataDir: string, wsId: string, agentRunId: string): string | undefined {
  const dir = runDirOf(dataDir, wsId, agentRunId);
  if (!existsSync(join(dir, 'prompt.md'))) return undefined;
  return readdirSync(dir)
    .filter((f) => /^prompt(\.attempt\d+)?\.md$/.test(f))
    .map((f) => readFileSync(join(dir, f), 'utf8'))
    .join('\n');
}

async function stakeholderPositionsSmoke(provider: ProviderId, booted: Booted): Promise<FlResult> {
  const { store, artifacts, config, events, research, dataDir } = booted.runtime;
  const name = `stakeholder-positions/${provider} (${MODELS[provider]})`;
  const startedAt = Date.now();
  const model = { provider, model: MODELS[provider] };
  const short = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n)}…` : s);
  const steps: FlStep[] = [];
  const confusion: string[] = [];
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS * 4);
  const wsId = `ws_smoke_positions_${provider}`;
  const actor = actorOf(config);
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  let runIds: string[] = [];
  let toolCalls = 0;
  try {
    // --- seed: the node, its competitor, an open own stakeholder known from an internal note, two public pages ---
    const now = new Date().toISOString();
    store.workspaces.insert({
      id: wsId, name: SP_COMPANY, sector: 'logistics', createdAt: now, scope: { level: 'company', name: SP_COMPANY, description: 'a fictional freight company' },
    });
    const rival = store.competitors.insert({
      id: newId('cmp'), workspaceId: wsId, name: SP_RIVAL, site: 'pinecrest-haulage.example', threat: 4, directness: 4,
      comparison: { pricing: 3, onboarding: 3, ux: 3, features: 3 }, evidence: [], createdAt: now, updatedAt: now, status: 'verified',
    });
    linkCompetitor(store, rival);
    const note = uploadInternal(wsId, { name: 'sales-notes.txt', bytes: new TextEncoder().encode(SP_NOTE), mime: 'text/plain' }, { store, artifacts, config }).id;
    const slug = stakeholderSlug(SP_LABEL);
    const own = store.personas.insert({
      id: newId('per'), workspaceId: wsId, slug, segment: SP_LABEL, version: 1, status: 'verified', agentMdPath: agentMdPath(dataDir, wsId, slug), kind: 'stakeholder',
      stakeholderType: 'leader', subjectKind: 'own', relation: `approves every discount (${SP_INTERNAL_MARK})`, disclosure: 'open', positionTitle: 'Head of Sales',
      profile: Object.fromEntries(STAKEHOLDER_FIELDS.map((f) => [f, { value: SP_KNOWN[f] ?? 'Little was known about this from inside.', confidence: 0.7, evidence: [note] }])),
    });
    writeAgentMd(store, own);

    // --- P1: the user records that the person left for the competitor -------------------------------
    const day = new Date(Date.now() - 30 * 86_400_000);
    const leftOn = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
    const gone = markLeft({ store, dataDir }, actor, wsId, own.id, { date: leftOn, to: { competitorId: rival.id }, title: 'Vice President of Sales' });
    const history = positionsOf(store, gone.id).map((h) => h.change);
    const internalFields = STAKEHOLDER_FIELDS.filter((f) => gone.internalProfile?.[f]?.basis === 'internal');
    steps.push({
      step: 'P1 marked as left: the internal layer', calls: 0,
      pass: gone.subjectKind === 'competitor' && gone.subjectId === rival.id && gone.leftAt === leftOn && internalFields.length === STAKEHOLDER_FIELDS.length &&
        same(history, ['left', 'joined']) && gone.publicProfile === undefined,
      did: `subject=${gone.subjectKind} leftAt=${gone.leftAt} slug=${gone.slug} internal fields=${internalFields.length}/${STAKEHOLDER_FIELDS.length} history=${history.join(',')}`,
    });

    // --- the follow research: one competitor_stakeholders task through the real review loop -----------
    const rr = store.researchRuns.insert({ id: newId('rrun'), workspaceId: wsId, phase: 'stakeholders', status: 'running', startedAt: now });
    const pages = SP_PAGES.map((p) => artifacts.save({ workspaceId: wsId, kind: 'text', mime: 'text/plain', bytes: p.text, title: p.title, sourceUrl: p.url }).id);
    const task = store.tasks.insert({
      id: newId('tsk'), workspaceId: wsId, runId: rr.id, phase: 'stakeholders', type: 'competitor_stakeholders', round: 1, createdAt: now,
      model, needsBrowser: false, status: 'queued',
      acceptanceCriteria: ['every field of the public profile cites one of the two captured pages', '`now_at` names the company and title the pages show'],
      brief:
        `Smoke test. Follow the former colleague of ${SP_COMPANY} your prompt lists. Two public pages about them were captured earlier and are in the store: ` +
        `${pages.join(', ')}. Read both with \`read_artifact\` (mode "text") and build their public profile from these two pages only: do not browse and do ` +
        `not save new artifacts. Save it with \`save_stakeholder\` and \`follow\`, with \`now_at\`. Do not research other stakeholders of ${SP_RIVAL} in this task.`,
    });
    for (const artifactId of pages) knowledgeRepos(store).artifactCaptures.insert({ id: newId('cap'), artifactId, workspaceId: wsId, taskId: task.id, capturedAt: now });
    const bus: ToolCallLog[] = [];
    const off = events.on((e) => {
      if (e.type === 'tool_call' && e.workspaceId === wsId) bus.push({ tool: e.tool, ok: e.ok, ...(e.error ? { error: e.error } : {}) });
    });
    let final: Awaited<ReturnType<typeof runTaskWithReview>>;
    let combined: Awaited<ReturnType<typeof runCombine>>;
    let followed: NonNullable<ReturnType<typeof store.personas.get>>;
    try {
      final = await runTaskWithReview(task, { ...research, signal: abort.signal });
      followed = store.personas.get(gone.id)!;
      // The phase-end step of the `stakeholders` phase (orchestrator `afterPhase`), with the provider under test as the model of the combine run.
      const cfg: BifConfig = { ...config, personaLearning: { ...(config.personaLearning ?? {}), model } };
      combined = await runCombine(wsId, { ...research, config: cfg, signal: abort.signal });
    } finally {
      off();
    }
    store.researchRuns.update(rr.id, { status: 'done', endedAt: new Date().toISOString() });
    toolCalls = bus.length;
    const taskRuns = store.agentRuns.list({ workspaceId: wsId }).filter((r) => r.taskId === task.id);
    const combineRuns = store.agentRuns.list({ workspaceId: wsId }).filter((r) => r.role === 'retro');
    runIds = [...taskRuns, ...combineRuns].map((r) => r.id);

    // --- P2: the public layer, and nothing else of the persona changed ------------------------------
    const uploads = new Set(store.artifacts.list({ workspaceId: wsId, kind: 'upload' }).map((a) => a.id));
    const publicFields = STAKEHOLDER_FIELDS.filter((f) => {
      const v = followed.publicProfile?.[f];
      return !!v && v.value.trim() !== '' && v.basis === 'public' && v.evidence.length > 0 && v.evidence.every((id) => !uploads.has(id));
    });
    const citesPages = STAKEHOLDER_FIELDS.filter((f) => (followed.publicProfile?.[f]?.evidence ?? []).some((id) => pages.includes(id))).length;
    const untouched = followed.version === gone.version && followed.status === gone.status && followed.taskId === gone.taskId && same(followed.profile, gone.profile) &&
      same(followed.internalProfile, gone.internalProfile);
    const follows = bus.filter((c) => c.tool === 'save_stakeholder');
    steps.push({
      step: 'P2 follow research: the public layer is saved and the persona is untouched', calls: follows.length,
      pass: final.status !== 'failed' && publicFields.length === STAKEHOLDER_FIELDS.length && followed.publicTaskId === task.id && !!followed.publicSavedAt && untouched &&
        follows.some((c) => c.ok),
      did: `task ${final.status} (round ${final.round}); public fields=${publicFields.length}/${STAKEHOLDER_FIELDS.length} (citing a captured page: ${citesPages}); ` +
        `saved by this task=${followed.publicTaskId === task.id}; profile, status, version untouched=${untouched}; now_at="${short(followed.publicPosition?.text ?? '', 120)}"`,
    });

    // --- P3: the follow research was told who to follow and nothing known from inside ---------------
    const prompts = taskRuns.map((r) => ({ r, text: runPrompts(dataDir, wsId, r.id) }));
    const leaked = prompts.filter((x) => x.text?.includes(SP_INTERNAL_MARK));
    const worker = prompts.find((x) => x.r.role === 'worker');
    steps.push({
      step: 'P3 no prompt of the follow research holds internal knowledge', calls: 0,
      pass: prompts.length > 0 && prompts.every((x) => x.text !== undefined) && leaked.length === 0 && !!worker?.text?.includes(gone.id),
      did: `prompts read=${prompts.filter((x) => x.text !== undefined).length}/${prompts.length} (${prompts.map((x) => x.r.role).join(',')}); ` +
        `holding the internal phrase=${leaked.length}; the worker's prompt lists the person=${!!worker?.text?.includes(gone.id)}`,
    });

    // --- P4: the combine run: one, offline, one answer ----------------------------------------------
    const harness = new Set<string>(TOOL_NAMES);
    const combineRun = combineRuns[0];
    const offered = combineRun ? offeredTools(dataDir, wsId, combineRun.id) : undefined;
    const builtInOffered = offered?.filter((t) => !t.startsWith('mcp__bif__')) ?? [];
    const called = combineRun ? calledTools(dataDir, wsId, combineRun.id) : [];
    const builtInCalled = called.filter((t) => !harness.has(t));
    const submits = bus.filter((c) => c.tool === 'submit_combined_profile');
    const shownBoth = combineRun ? (runPrompts(dataDir, wsId, combineRun.id)?.includes(SP_INTERNAL_MARK) ?? false) : false;
    steps.push({
      step: 'P4 combine run: one offline run shown both layers, one submit_combined_profile', calls: submits.length,
      pass: combined.combined === 1 && combineRuns.length === 1 && combineRun!.status === 'done' && builtInCalled.length === 0 && shownBoth &&
        (combineRun!.model.provider !== 'claude' || (offered !== undefined && builtInOffered.length === 0)) && submits.filter((c) => c.ok).length === 1,
      did: combineRun
        ? `${combineRun.model.provider}/${combineRun.model.model} ${combineRun.status}: offered=${offered ? `${offered.length} (${builtInOffered.length} built-in${builtInOffered.length ? `: ${builtInOffered.join(',')}` : ''})` : 'unknown'}; ` +
          `called=${called.join(',') || 'none'}; shown the internal layer=${shownBoth}; submit ok=${submits.filter((c) => c.ok).length} ` +
          `refused=${submits.filter((c) => !c.ok).map((c) => short(c.error ?? '', 160)).join(' | ') || 0}`
        : `no combine run: ${JSON.stringify(combined)}${final.status === 'failed' ? ' (the follow task failed, so its layer is not used)' : ''}`,
    });

    // --- P5: the combined profile: every field with what it rests on, the layers kept apart ----------
    const after = store.personas.get(gone.id)!;
    const BASES = ['internal', 'public', 'both', 'inferred'];
    const expected = (f: string, basis: string | undefined): string[] => {
      const inside = basis === 'public' ? [] : (after.internalProfile?.[f]?.evidence ?? []);
      const outside = basis === 'internal' ? [] : (after.publicProfile?.[f]?.evidence ?? []);
      return [...new Set([...inside, ...outside])];
    };
    const sound = STAKEHOLDER_FIELDS.filter((f) => {
      const v = after.profile[f];
      return !!v && v.value.trim() !== '' && BASES.includes(v.basis ?? '') && same(v.evidence, expected(f, v.basis));
    });
    const basisCount = BASES.map((b) => `${b}=${STAKEHOLDER_FIELDS.filter((f) => after.profile[f]?.basis === b).length}`).join(' ');
    const conflicts = STAKEHOLDER_FIELDS.filter((f) => !!after.profile[f]?.conflict);
    const layersKept = same(after.internalProfile, gone.internalProfile) && same(after.publicProfile, followed.publicProfile);
    const md = existsSync(after.agentMdPath) ? readFileSync(after.agentMdPath, 'utf8') : '';
    steps.push({
      step: 'P5 combined profile: every field has a basis and the evidence of its layers; both layers kept', calls: 0,
      pass: !!after.combinedAt && after.combinedAt >= (after.publicSavedAt ?? '') && after.version === gone.version + 1 && sound.length === STAKEHOLDER_FIELDS.length &&
        layersKept && md.includes('former_colleague: true') && md.includes('_Rests on: '),
      did: `combinedAt=${after.combinedAt ?? 'none'} version=${after.version} (was ${gone.version}); fields with basis and computed evidence=${sound.length}/${STAKEHOLDER_FIELDS.length} ` +
        `(${basisCount}); conflicts noted=${conflicts.length}${conflicts.length ? ` (${conflicts.join(',')}: "${short(after.profile[conflicts[0]!]!.conflict ?? '', 160)}")` : ''}; layers kept=${layersKept}; ` +
        `agent.md says what each section rests on=${md.includes('_Rests on: ')}`,
    });

    for (const c of bus.filter((x) => !x.ok)) confusion.push(`${c.tool} failed: ${short(c.error ?? '', 160)}`);
    return {
      name, pass: steps.every((x) => x.pass), seconds: (Date.now() - startedAt) / 1000, steps, usage: usageOf(booted, runIds), toolCalls, confusion,
      detail: `task=${final.status}; runs=${[...taskRuns, ...combineRuns].map((r) => `${r.role}:${r.status}`).join(',')}; combine=${JSON.stringify(combined)}; promptStoreGaps=${JSON.stringify(promptStoreGaps(store))}`,
    };
  } catch (e) {
    return { name, pass: false, seconds: (Date.now() - startedAt) / 1000, detail: `threw: ${(e as Error).message}`, steps, usage: usageOf(booted, runIds), toolCalls, confusion };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// user persona smoke (user persona design 2026-11-15 §15)

const UP_COMPANY = 'Larkspur Tiles';
/** Fictional competitors of the fictional company. */
const UP_RIVALS = ['Pinecrest Ceramics', 'Tamarind Stone', 'Quillfield Floors', 'Harrowgate Tile Co', 'Brackenridge Mosaics', 'Oakmere Surfaces'];

async function userPersonaSmoke(provider: ProviderId, booted: Booted): Promise<FlResult> {
  const { store, config, events, research, dataDir } = booted.runtime;
  const name = `user-persona/${provider} (${MODELS[provider]})`;
  const started = Date.now();
  const model = { provider, model: MODELS[provider] };
  const short = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n)}…` : s);
  const steps: FlStep[] = [];
  const confusion: string[] = [];
  const runIds: string[] = [];
  const wsId = `ws_smoke_user_persona_${provider}`;
  const actor = actorOf(config);
  try {
    const now = new Date().toISOString();
    store.workspaces.insert({ id: wsId, name: UP_COMPANY, sector: 'test', createdAt: now });
    const rivals = UP_RIVALS.map((rival) => {
      const c = store.competitors.insert({
        id: newId('cmp'), workspaceId: wsId, name: rival, threat: 4, directness: 3, comparison: { pricing: 3, onboarding: 3, ux: 3, features: 3 },
        evidence: [], createdAt: now, updatedAt: now, status: 'verified',
      });
      linkCompetitor(store, c);
      return c;
    });
    // Twelve actions of the person on six things, through the real action functions: each competitor left out,
    // with a reason that points one way, and its threat rated down.
    const reasons = [
      'the only source is one review site', 'its numbers come from a single forum thread', 'no dated source backs this up',
      'one blog post is not enough to call it a threat', 'the claim rests on a single press release', 'nothing but one marketplace listing',
    ];
    for (const [i, c] of rivals.entries()) {
      setIncludeOverride(store, 'competitor', c.id, false, { actor, reason: reasons[i]! });
      rateCriterion({ workspaceId: wsId, actor, targetType: 'competitor', targetId: c.id, criterion: 'threat', verdict: 'disagree', userValue: 2, reason: 'the evidence is too thin to rate it this high' }, { store });
    }
    const bus: ToolCallLog[] = [];
    const off = events.on((e) => {
      if (e.type === 'tool_call' && e.workspaceId === wsId) bus.push({ tool: e.tool, ok: e.ok, ...(e.error ? { error: e.error } : {}) });
    });
    let retro: Awaited<ReturnType<typeof runRetro>>;
    try {
      // The learning run (and the lessons retro, when the period has anything to digest) on the provider under test.
      const lessons = config.lessons ?? {};
      const cfg: BifConfig = {
        ...config,
        personaLearning: { ...(config.personaLearning ?? {}), model },
        lessons: { ...lessons, retro: { ...(lessons.retro ?? {}), model } },
      };
      retro = await runRetro({ ...research, config: cfg }, wsId, { triggeredBy: 'user' });
    } finally {
      off();
    }
    const repos = personaLearningRepos(store);
    const persona = userPersonaOf(store, wsId, actor);
    const runs = persona ? repos.runs.list({ personaId: persona.id }) : [];
    const run = runs[0];
    if (run?.agentRunId) runIds.push(run.agentRunId);
    if (retro?.agentRunId) runIds.push(retro.agentRunId);
    const agentRun = run?.agentRunId ? store.agentRuns.get(run.agentRunId) : undefined;
    const digest = retro?.digest as Record<string, unknown> | undefined;
    steps.push({
      step: 'U1 learning run', calls: 0,
      pass: runs.length === 1 && (run!.status === 'proposed' || run!.status === 'no_change') && agentRun?.status === 'done' && agentRun.role === 'retro' && digest?.userLearningRuns === 1,
      did: run
        ? `runs=${runs.length} status=${run.status}${run.failureReason ? ` failure=${short(run.failureReason, 120)}` : ''} agent=${agentRun?.status ?? 'none'} shown=${run.shownSignalIds.length} gate n=${run.stats.n} items=${run.stats.items}; retro ${retro?.status} digest=${JSON.stringify({ userInteractions: digest?.userInteractions, userLearningRuns: digest?.userLearningRuns, userProposals: digest?.userProposals })}`
        : `no learning run; persona=${persona ? 'created' : 'none'}; retro=${retro ? `${retro.status} digest=${JSON.stringify(retro.digest)}` : 'none'}`,
    });

    // Offline: the CLI offered and was called with harness tools only (Claude prints what it offers).
    const harness = new Set<string>(TOOL_NAMES);
    const offered = agentRun ? offeredTools(dataDir, agentRun.workspaceId, agentRun.id) : undefined;
    const builtInOffered = offered?.filter((x) => !x.startsWith('mcp__bif__')) ?? [];
    const called = agentRun ? calledTools(dataDir, agentRun.workspaceId, agentRun.id) : [];
    const builtInCalled = called.filter((x) => !harness.has(x));
    steps.push({
      step: 'U2 offline: harness tools only', calls: called.length,
      pass: !!agentRun && builtInCalled.length === 0 && (provider !== 'claude' || (offered !== undefined && builtInOffered.length === 0)),
      did: agentRun
        ? `${agentRun.model.provider}/${agentRun.model.model}: offered=${offered ? `${offered.length} (${builtInOffered.length} built-in${builtInOffered.length ? `: ${builtInOffered.join(',')}` : ''})` : 'unknown'}; called=${called.join(',') || 'none'}${builtInCalled.length ? ` (built-in: ${builtInCalled.join(',')})` : ''}`
        : 'no agent run',
    });

    const submits = bus.filter((c) => c.tool === 'submit_persona_learning');
    const decisions = run?.agentRunId ? store.decisions.list({ agentRunId: run.agentRunId }).filter((d) => (d.payload as { tool?: string }).tool === 'submit_persona_learning') : [];
    steps.push({
      step: 'U3 submit_persona_learning', calls: submits.length,
      pass: submits.filter((c) => c.ok).length === 1 && decisions.length === 1 && (decisions[0]!.payload as { personaId?: string }).personaId === persona?.id && !!run?.assumption?.trim(),
      did: `ok=${submits.filter((c) => c.ok).length} refused=${submits.filter((c) => !c.ok).map((c) => short(c.error ?? '', 160)).join(' | ') || 0}; decisions=${decisions.length}; assumption="${short(run?.assumption ?? '', 200)}"`,
    });

    const proposals = persona ? repos.proposals.list({ personaId: persona.id }) : [];
    const shown = new Set(run?.shownSignalIds ?? []);
    const targetOf = new Map(collectInteractions(store, wsId, actor).map((x) => [x.id, x.target]));
    const bad = proposals.filter(
      (p) => p.status !== 'pending' || p.runId !== run?.id || !p.evidence.every((id) => shown.has(id)) || containsIdentifier(p.text, [actor]) ||
        (p.action === 'add' && !(USER_FIELDS as readonly string[]).includes(p.field ?? '')) ||
        (p.action !== 'retire' && (p.evidence.length < 3 || new Set(p.evidence.map((id) => targetOf.get(id))).size < 2 || p.text.length > ADJUSTMENT_TEXT_MAX)),
    );
    steps.push({
      step: 'U4 stored proposals', calls: 0,
      pass: bad.length === 0 && proposals.length <= 3 && (run?.status === 'proposed' ? proposals.length >= 1 : proposals.length === 0),
      did: proposals.length
        ? proposals.map((p) => `${p.action}${p.field ? ` (${p.field})` : ''} evidence=${p.evidence.length} "${short(p.text, 160)}"`).join('; ') + (bad.length ? `; bad=${bad.map((p) => p.id).join(',')}` : '')
        : 'no proposals (no_change)',
    });

    const lines = persona ? repos.adjustments.list({ personaId: persona.id }).length : 0;
    steps.push({
      step: 'U5 no line until the user decides', calls: 0,
      pass: !!persona && persona.version === 1 && lines === 0 && userBrief(store, wsId, actor) === undefined,
      did: `version=${persona?.version ?? 'none'} lines=${lines} brief=${userBrief(store, wsId, actor) === undefined ? 'none' : 'present'}`,
    });

    for (const c of bus.filter((x) => !x.ok)) confusion.push(`${c.tool} failed: ${short(c.error ?? '', 160)}`);
    return {
      name, pass: steps.every((x) => x.pass), seconds: (Date.now() - started) / 1000, steps, usage: usageOf(booted, runIds), toolCalls: bus.length, confusion,
      detail: `retro=${retro?.status ?? 'none'}; learning run=${run?.status ?? 'none'}; promptStoreGaps=${JSON.stringify(promptStoreGaps(store))}`,
    };
  } catch (e) {
    return { name, pass: false, seconds: (Date.now() - started) / 1000, detail: `threw: ${(e as Error).message}`, steps, usage: usageOf(booted, runIds), toolCalls: 0, confusion };
  }
}

// ---------------------------------------------------------------------------
// review council smoke (review council design 2026-11-16 §10)

const CN_SUBJECT = 'Northwind Widgets';
/** The second cheapest Claude model: the second Claude member (the first is on BIF_SMOKE_CLAUDE_MODEL). */
const CN_SECOND_MODEL = process.env.BIF_SMOKE_COUNCIL_SECOND_MODEL ?? 'sonnet';
/** A model name no CLI has: the member of the second pass. */
const CN_GHOST_MODEL = 'bif-smoke-no-such-model';
const CN_PAGE = [
  `${CN_SUBJECT} pricing (text copy of the public pricing page)`,
  'Starter plan: $19 per month for a single warehouse and up to two users.',
  'Team plan: $49 per user per month, billed annually. Includes unlimited warehouses and shared dashboards.',
  'Enterprise plan: custom pricing. Contact sales.',
  'Every plan starts with a 14-day free trial. No credit card is required to start the trial.',
].join('\n');

type CouncilConfig = NonNullable<BifConfig['council']>;
type SmokeMember = CouncilConfig['members'][number];

/** The other CLI asked for with BIF_SMOKE_COUNCIL_EXTRA; a string that is neither is an error (`problem`). */
function councilExtra(): { provider?: 'codex' | 'opencode'; problem?: string } {
  const v = process.env.BIF_SMOKE_COUNCIL_EXTRA;
  if (!v) return {};
  return v === 'codex' || v === 'opencode' ? { provider: v } : { problem: `BIF_SMOKE_COUNCIL_EXTRA must be codex or opencode, not '${v}'` };
}

async function councilSmoke(booted: Booted, base: string): Promise<FlResult> {
  const { store, config, events, research, dataDir } = booted.runtime;
  const extra = councilExtra();
  const name = `council/claude (${MODELS.claude} + ${CN_SECOND_MODEL}${extra.provider ? ` + ${extra.provider} ${MODELS[extra.provider]}` : ''})`;
  const startedAt = Date.now();
  const short = (s: string, n = 160) => (s.length > n ? `${s.slice(0, n)}…` : s);
  const steps: FlStep[] = [];
  const confusion: string[] = [];
  const runIds: string[] = [];
  const wsId = 'ws_smoke_council';
  const bus: ToolCallLog[] = [];
  const off = events.on((e) => {
    if (e.type === 'tool_call' && e.workspaceId === wsId) bus.push({ tool: e.tool, ok: e.ok, ...(e.error ? { error: e.error } : {}) });
  });
  try {
    if (extra.problem) throw new Error(extra.problem);
    const now = new Date().toISOString();
    store.workspaces.insert({ id: wsId, name: 'council smoke', sector: 'test', createdAt: now });
    const rr = store.researchRuns.insert({ id: newId('rrun'), workspaceId: wsId, phase: 'deep_dives', status: 'running', startedAt: now });
    const files = new ArtifactStore(store, dataDir);
    /** A queued `news_scan` task with its own copy of the page, captured by it. */
    const seedTask = () => {
      const id = newId('tsk');
      const page = files.save({ workspaceId: wsId, kind: 'text', mime: 'text/plain', bytes: CN_PAGE, title: `${CN_SUBJECT} pricing page (text copy)` });
      const task = store.tasks.insert({
        id, workspaceId: wsId, runId: rr.id, phase: 'deep_dives', type: 'news_scan', round: 1, createdAt: new Date().toISOString(),
        model: { provider: 'claude', model: MODELS.claude }, needsBrowser: false, status: 'queued', subject: CN_SUBJECT,
        acceptanceCriteria: ['one finding states the price of the Team plan', 'the finding cites the stored page copy with a quote copied exactly from it'],
        brief:
          `Smoke test. A text copy of the pricing page of the fictional company "${CN_SUBJECT}" is stored as artifact ${page.id}. ` +
          'Read it with `read_artifact` (mode "text"). Save exactly one finding (subject "' + CN_SUBJECT + '") that states the price of the Team plan, ' +
          'citing that artifact with a quote copied exactly from its text. Use only the bif tools: do not browse the web. Then submit your result.',
      });
      knowledgeRepos(store).artifactCaptures.insert({ id: newId('cap'), artifactId: page.id, workspaceId: wsId, taskId: task.id, capturedAt: now });
      return task;
    };
    /** Sets the council through the real route, so the configuration is validated as a user's would be. */
    const setCouncil = async (members: SmokeMember[]) => {
      const next = structuredClone(config);
      next.providers.claude.models = [...new Set([...next.providers.claude.models, ...members.filter((m) => m.provider === 'claude').map((m) => m.model)])];
      next.council = { rounds: 2, onUnavailable: 'fail', members, stages: { news_scan: {} } };
      const res = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(next) });
      if (!res.ok) throw new Error(`PUT /api/config failed (${res.status}): ${short(await res.text(), 300)}`);
    };
    const review = async (task: ReturnType<typeof seedTask>) => {
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), TIMEOUT_MS * 4);
      try {
        return await runTaskWithReview(task, { ...research, signal: abort.signal });
      } finally {
        clearTimeout(timer);
        runIds.push(...store.agentRuns.list({ workspaceId: wsId }).filter((r) => r.taskId === task.id).map((r) => r.id));
      }
    };
    const reviewerRuns = (taskId: string) => store.agentRuns.list({ workspaceId: wsId }).filter((r) => r.taskId === taskId && r.role === 'reviewer');
    const modelOf = (m: { provider: string; model: string }) => `${m.provider}/${m.model}`;

    // --- first pass: the council reviews the task -------------------------------------------------
    const members: SmokeMember[] = [
      { name: 'evidence', provider: 'claude', model: MODELS.claude, lens: 'evidence' },
      { name: 'brief', provider: 'claude', model: CN_SECOND_MODEL, lens: 'brief' },
      ...(extra.provider ? [{ name: 'extra', provider: extra.provider, model: MODELS[extra.provider], lens: 'reasoning' as const }] : []),
    ];
    await setCouncil(members);
    const task = seedTask();
    const final = await review(task);
    const rounds = councilRounds(store, task.id);
    const decisions = councilReviewDecisions(store, task);
    const runs = reviewerRuns(task.id);

    // C1: per round, each member ran as its own reviewer run on its own model, and the runs overlapped.
    const perRound = rounds.map((r) => {
      const seated = r.result.members.map((m) => ({ m, run: runs.find((x) => x.id === m.runId), tag: m.runId ? councilMemberOf(store, m.runId) : undefined }));
      const own = seated.every((x) => x.run !== undefined && x.tag?.member === x.m.name && modelOf(x.run.model) === modelOf(x.m));
      const oneRound = new Set(seated.map((x) => x.tag?.roundId)).size === 1;
      const distinct = new Set(seated.map((x) => x.m.runId)).size === seated.length;
      const lastStart = seated.map((x) => x.run?.startedAt ?? '').sort().at(-1) ?? '';
      const firstEnd = seated.map((x) => x.run?.endedAt ?? '').sort()[0] ?? '';
      const parallel = lastStart !== '' && firstEnd !== '' && lastStart < firstEnd;
      return { round: r.round, seated, pass: seated.length === members.length && own && oneRound && distinct && parallel, parallel };
    });
    steps.push({
      step: 'C1 every member ran as its own reviewer run on its own model, in parallel', calls: 0,
      pass: perRound.length > 0 && perRound.every((r) => r.pass) && runs.length === perRound.length * members.length,
      did: perRound.map((r) => `round ${r.round}: ${r.seated.map((x) => `${x.m.name}=${x.run ? `${modelOf(x.run.model)} ${x.run.status}` : 'no run'} (${x.m.state}${x.m.score !== undefined ? ` ${x.m.score}/10` : ''})`).join(', ')}; overlapping=${r.parallel}`).join(' | ') || 'no round recorded',
    });

    // C2: each member's prompt holds its lens and no other member's.
    const lensOf = new Map(members.map((m) => [m.name, m.lens]));
    const prompts = perRound.flatMap((r) =>
      r.seated.map((x) => {
        const text = x.m.runId ? runPrompts(dataDir, wsId, x.m.runId) : undefined;
        const lens = lensOf.get(x.m.name)!;
        const own = !!text && text.includes(`Your lens: \`${lens}\``) && text.includes(LOOK_FOR[lens]);
        const others = [...new Set(members.map((m) => m.lens))].filter((l) => l !== lens).filter((l) => text?.includes(LOOK_FOR[l]));
        return { round: r.round, name: x.m.name, lens, found: text !== undefined, own, others };
      }),
    );
    steps.push({
      step: "C2 each member's prompt holds its lens and not another member's", calls: 0,
      pass: prompts.length > 0 && prompts.every((p) => p.own && p.others.length === 0),
      did: prompts.map((p) => `round ${p.round} ${p.name}: ${p.found ? `own lens (${p.lens})=${p.own}, other lenses=${p.others.join(',') || 'none'}` : 'no prompt file'}`).join('; ') || 'no member run',
    });

    // C3: one `council_review` Decision per round.
    const recorded = decisions.map((d) => (d.payload as { round?: number }).round);
    steps.push({
      step: 'C3 one council_review Decision per round', calls: 0,
      pass: decisions.length === final.round && recorded.every((n, i) => n === i + 1),
      did: `task ended in round ${final.round}; council_review Decisions for rounds ${JSON.stringify(recorded)}; member submit_review Decisions=${store.decisions.list({ workspaceId: wsId, kind: 'review' }).filter((d) => runs.some((r) => r.id === d.agentRunId)).length}`,
    });

    // C4: the task's final status follows the council's last round.
    const last = rounds.at(-1);
    const expected = !last ? 'none' : last.failed !== undefined ? 'unverified' : last.result.pass ? 'verified' : 'unverified';
    const ended = !!last && (last.result.pass || last.failed !== undefined || final.round === 2);
    steps.push({
      step: "C4 the task's final status follows the council's result", calls: 0,
      pass: final.status === expected && ended && (last?.failed === undefined || final.failureReason === last.failed),
      did: `task ${final.status} in round ${final.round} (expected ${expected}); rounds: ${rounds.map((r) => `${r.round}: ${r.failed !== undefined ? `did not count (${short(r.failed)})` : `${r.result.pass ? 'passed' : 'not passed'} score ${r.result.score}, upheld ${r.result.issues.filter((i) => i.standing === 'upheld').length}, advisory ${r.result.issues.filter((i) => i.standing === 'advisory').length}, dropped ${r.result.dropped.length}, questions ${r.result.questions.length}, follow-ups ${r.result.followUps.length}`}`).join(' | ')}`,
    });

    // C5: the council route serves the rounds.
    const res = await fetch(`${base}/api/workspaces/${wsId}/tasks/${task.id}/council`);
    const view = (res.ok ? await res.json() : undefined) as CouncilView | undefined;
    steps.push({
      step: 'C5 GET /api/workspaces/:id/tasks/:taskId/council serves the rounds', calls: 0,
      pass: !!view && view.rounds.length === rounds.length && view.stage?.rounds === 2 && view.rounds.every((r) => 'result' in r && r.result.members.length === members.length),
      did: `status ${res.status}; stage=${JSON.stringify(view?.stage)}; rounds=${view?.rounds.length ?? 0}`,
    });

    // --- second pass: a blocking member whose model does not exist, under `fail` ---------------------
    await setCouncil([members[0]!, { name: 'ghost', provider: 'claude', model: CN_GHOST_MODEL, lens: 'brief' }]);
    const task2 = seedTask();
    const final2 = await review(task2);
    const runs2 = reviewerRuns(task2.id);
    const rounds2 = councilRounds(store, task2.id);
    const ghostRuns = runs2.filter((r) => councilMemberOf(store, r.id)?.member === 'ghost');
    const allowed = new Set([modelOf({ provider: 'claude', model: MODELS.claude }), modelOf({ provider: 'claude', model: CN_GHOST_MODEL })]);
    const ghost = rounds2[0]?.result.members.find((m) => m.name === 'ghost');
    steps.push({
      step: 'C6 a member whose model does not exist ends the task unverified, named, with no other model in its place', calls: 0,
      pass:
        final2.status === 'unverified' && final2.round === 1 && (final2.failureReason ?? '').includes(`council member 'ghost' (claude/${CN_GHOST_MODEL})`) &&
        rounds2.length === 1 && rounds2[0]!.failed === final2.failureReason && ghost !== undefined && ghost.state !== 'reviewed' &&
        ghostRuns.length === 1 && ghostRuns.every((r) => r.model.model === CN_GHOST_MODEL && r.status === 'failed') &&
        runs2.length === 2 && runs2.every((r) => allowed.has(modelOf(r.model))),
      did: `task ${final2.status} in round ${final2.round}; reason=${short(final2.failureReason ?? 'none', 260)}; reviewer runs: ${runs2.map((r) => `${councilMemberOf(store, r.id)?.member ?? 'untagged'}=${modelOf(r.model)} ${r.status}`).join(', ') || 'none'}; ghost recorded as ${ghost?.state ?? 'absent'}`,
    });

    for (const c of bus.filter((x) => !x.ok)) confusion.push(`${c.tool} failed: ${short(c.error ?? '')}`);
    return {
      name, pass: steps.every((x) => x.pass), seconds: (Date.now() - startedAt) / 1000, steps, usage: usageOf(booted, runIds), toolCalls: bus.length, confusion,
      detail: `first task=${final.status} (round ${final.round}); second task=${final2.status}; promptStoreGaps=${JSON.stringify(promptStoreGaps(store))}`,
    };
  } catch (e) {
    return { name, pass: false, seconds: (Date.now() - startedAt) / 1000, detail: `threw: ${(e as Error).message}`, steps, usage: usageOf(booted, runIds), toolCalls: bus.length, confusion };
  } finally {
    off();
  }
}

// ---------------------------------------------------------------------------
// persona panel smoke (persona panel design 2026-11-16 §10)

const PP_COMPANY = 'Larkspur Couriers';
/** The second Claude model: the panel's seat 1 (seat 0 is on BIF_SMOKE_CLAUDE_MODEL). */
const PP_SECOND_MODEL = process.env.BIF_SMOKE_PANEL_SECOND_MODEL ?? 'sonnet';
/** Three people who would not read the same offer the same way. Sorted by slug they take the seats 0, 1, 0. */
const PP_PERSONAS = [
  { slug: 'dispatch-lead', segment: 'dispatch leads of small courier firms', who: 'the dispatch lead of a 12-van courier firm who plans the routes every morning and answers to the owner' },
  { slug: 'finance-clerk', segment: 'finance clerks of mid-size courier firms', who: 'the finance clerk of a 40-person courier firm who approves software invoices and has no budget line for new yearly contracts' },
  { slug: 'owner-driver', segment: 'owner-drivers with one van', who: 'an owner-driver with one van who is paid per delivery, works from a phone and has never signed a yearly software contract' },
];
const PP_TITLE = 'Sell the route planner as a yearly plan per van';
const PP_SUMMARY = 'Offer the route planner only as a yearly contract billed per van and paid up front, with onboarding through a call with sales.';
const PP_SUMMARY_CHANGED =
  'Offer the route planner as a monthly plan per van that can be cancelled at any time, with a 30-day free pilot and self-serve onboarding. ' +
  'A yearly contract stays as an option, with two months free.';
/** What the baseline's system prompt says of its reader (`BASELINE_SYSTEM_PROMPT`). */
const PP_BASELINE_MARK = 'a general reader with no particular stake';

async function personaPanelSmoke(booted: Booted, base: string): Promise<FlResult> {
  const { store, config, events, research, dataDir } = booted.runtime;
  const name = `persona-panel/claude (${MODELS.claude} + ${PP_SECOND_MODEL})`;
  const startedAt = Date.now();
  const short = (s: string, n = 160) => (s.length > n ? `${s.slice(0, n)}…` : s);
  const steps: FlStep[] = [];
  const confusion: string[] = [];
  const runIds: string[] = [];
  const wsId = 'ws_smoke_persona_panel';
  const bus: ToolCallLog[] = [];
  const off = events.on((e) => {
    if (e.type === 'tool_call' && e.workspaceId === wsId) bus.push({ tool: e.tool, ok: e.ok, ...(e.error ? { error: e.error } : {}) });
  });
  try {
    const now = new Date().toISOString();
    store.workspaces.insert({ id: wsId, name: PP_COMPANY, sector: 'test', createdAt: now });
    const personas = PP_PERSONAS.map((p) =>
      store.personas.insert({
        id: newId('per'), workspaceId: wsId, slug: p.slug, segment: p.segment, version: 1, status: 'verified',
        profile: Object.fromEntries(PERSONA_FIELDS.map((f) => [f, { value: `${f.replace(/_/g, ' ')}: ${p.who}`, confidence: 0.7, evidence: [] }])),
        agentMdPath: agentMdPath(dataDir, wsId, p.slug),
      }),
    );
    const recId = store.recommendations.insert({
      id: newId('rec'), workspaceId: wsId, title: PP_TITLE, summary: PP_SUMMARY, criteria: { upside: 4 }, findingIds: [], personaFeedback: [], priority: 0,
      createdAt: now, status: 'verified',
    }).id;
    const rec = (): Recommendation => store.recommendations.get(recId)!;

    // The panel is set through the real route, so the configuration is validated as a user's would be.
    const next = structuredClone(config);
    next.providers.claude.models = [...new Set([...next.providers.claude.models, PP_SECOND_MODEL])];
    next.personaPanel = {
      rounds: 2, baseline: true, onUnavailable: 'report',
      seats: [{ provider: 'claude', model: MODELS.claude }, { provider: 'claude', model: PP_SECOND_MODEL }],
    };
    const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(next) });
    if (!put.ok) throw new Error(`PUT /api/config failed (${put.status}): ${short(await put.text(), 300)}`);
    const settings = panelSettings(config);
    if (!settings) throw new Error('personaPanel is not configured after PUT /api/config');
    const seatModel = (slug: string) => seatOf(settings, personas, { slug }).seat.model;
    const modelOf = (m: { provider: string; model: string }) => `${m.provider}/${m.model}`;

    const panelRuns = () => store.agentRuns.list({ workspaceId: wsId }).filter((r) => r.role === 'persona');
    /** One run of the real panel: its report and the persona-role runs it started. */
    const read = async () => {
      const before = new Set(panelRuns().map((r) => r.id));
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), TIMEOUT_MS * 4);
      try {
        const report = await runPersonaPanel(wsId, { ...research, signal: abort.signal });
        return { report, runs: panelRuns().filter((r) => !before.has(r.id)) };
      } finally {
        clearTimeout(timer);
        runIds.push(...panelRuns().filter((r) => !before.has(r.id)).map((r) => r.id));
      }
    };
    /** Who a panel run was, from its prompt file: the personas whose profile it holds, and whether it is the run with no persona. */
    const readerOf = (run: { id: string; model: ModelRef; status: string }) => {
      const text = runPrompts(dataDir, wsId, run.id) ?? '';
      return { run, text, slugs: PP_PERSONAS.map((p) => p.slug).filter((slug) => text.includes(`name: ${slug}`)), baseline: text.includes(PP_BASELINE_MARK) };
    };
    const reactionOf = (slug: string): PersonaFeedback | undefined => rec().personaFeedback.find((f) => f.personaId === personas.find((p) => p.slug === slug)!.id);
    const BASE = 'baseline';

    // --- first pass: the recommendation as seeded ---------------------------------------------------
    const first = await read();
    const readers1 = first.runs.map(readerOf);
    const hash1 = textHashOf(rec());
    const perPersona = PP_PERSONAS.map(({ slug }) => {
      const mine = readers1.filter((x) => x.slugs.includes(slug));
      const reaction = reactionOf(slug);
      const model = seatModel(slug);
      const ownPrompt = mine.every((x) => x.slugs.length === 1 && !x.baseline);
      const ownSeat = mine.every((x) => modelOf(x.run.model) === `claude/${model}`);
      const stored = !!reaction && reaction.round === 1 && reaction.textHash === hash1 && reaction.seat?.model === model && reaction.simulated === true;
      return { slug, model, mine, reaction, pass: mine.length >= 1 && mine.length <= PANEL_ATTEMPTS && ownPrompt && ownSeat && stored };
    });
    const strays = readers1.filter((x) => (x.baseline ? x.slugs.length > 0 : x.slugs.length !== 1));
    steps.push({
      step: 'P1 one run per persona on its own seat, with its own profile and no other persona\'s', calls: 0,
      pass: perPersona.every((x) => x.pass) && strays.length === 0 && new Set(perPersona.map((x) => x.model)).size === 2 && first.report.feedback === personas.length,
      did:
        perPersona.map((x) => `${x.slug} (seat model ${x.model}): ${x.mine.map((m) => `${modelOf(m.run.model)} ${m.run.status}`).join(' + ') || 'no run'}; reaction=${x.reaction ? `round ${x.reaction.round}, ${x.reaction.concerns.length} concern(s), ${x.reaction.ungrounded?.length ?? 0} ungrounded, ${x.reaction.aboutOthers?.length ?? 0} flagged` : 'none'}`).join(' | ') +
        `; runs that are nobody's or two readers': ${strays.length}; report=${JSON.stringify({ feedback: first.report.feedback, missing: first.report.missing.length, unavailable: first.report.unavailable?.length })}`,
    });

    // P2: the baseline: one run with no persona on seat 0, stored apart from the persona feedback.
    const history1 = panelHistory(store, recId);
    const base1 = history1.baselines[0];
    const baseRuns1 = readers1.filter((x) => x.baseline);
    const baseDecisions = base1?.agentRunId ? store.decisions.list({ agentRunId: base1.agentRunId, kind: 'persona_feedback' }) : [];
    const feedback1 = rec().personaFeedback;
    steps.push({
      step: 'P2 the baseline ran with no persona on seat 0 and is stored apart from the persona feedback', calls: 0,
      pass:
        history1.baselines.length === 1 && !!base1 && base1.round === 1 && base1.textHash === hash1 && !('personaId' in base1) &&
        baseRuns1.length >= 1 && baseRuns1.length <= PANEL_ATTEMPTS && baseRuns1.some((x) => x.run.id === base1.agentRunId) &&
        baseRuns1.every((x) => x.slugs.length === 0 && modelOf(x.run.model) === `claude/${settings.seats[0]!.model}`) &&
        feedback1.length === personas.length && feedback1.every((f) => personas.some((p) => p.id === f.personaId) && typeof f.sameAsBaseline === 'boolean') &&
        baseDecisions.length >= 1 && baseDecisions.every((d) => (d.payload as { baseline?: boolean }).baseline === true && !('personaId' in (d.payload as object))) &&
        first.report.baseline?.stored === 1,
      did: `baselines stored=${history1.baselines.length} (round ${base1?.round ?? '-'}); baseline runs: ${baseRuns1.map((x) => `${modelOf(x.run.model)} ${x.run.status}, personas in prompt=${x.slugs.length}`).join(' + ') || 'none'}; persona feedback entries=${feedback1.length}, marked against the baseline: ${feedback1.map((f) => String(f.sameAsBaseline)).join(',')}; baseline decisions marked=${baseDecisions.length}`,
    });

    // What each reader said in round 1, as its next round lists it.
    const said1 = new Map<string, PanelBaseline>([...PP_PERSONAS.flatMap(({ slug }) => (reactionOf(slug) ? [[slug, reactionOf(slug)!] as const] : [])), ...(base1 ? [[BASE, base1.reaction as PanelBaseline] as const] : [])]);
    const open1 = new Map([...said1].map(([who, r]) => [who, openConcerns(r).map((c) => c.text)]));

    // --- second pass: the summary changed -----------------------------------------------------------
    store.recommendations.update(recId, { summary: PP_SUMMARY_CHANGED });
    const hash2 = textHashOf(rec());
    const second = await read();
    const readers2 = second.runs.map(readerOf);
    const prompts2 = readers2.map((x) => {
      const who = x.baseline ? BASE : (x.slugs[0] ?? 'nobody');
      const own = open1.get(who) ?? [];
      const others = [...open1].filter(([other]) => other !== who).flatMap(([other, concerns]) => concerns.filter((c) => !own.includes(c) && x.text.includes(c)).map((c) => `${other}: ${short(c, 60)}`));
      // The text it read before and the text as it stands now, each inside its fence.
      const before = /<<<EVIDENCE text_you_read_before\n([\s\S]*?)\n>>>/.exec(x.text)?.[1] ?? '';
      const current = /<<<EVIDENCE text_as_it_stands_now\n([\s\S]*?)\n>>>/.exec(x.text)?.[1] ?? '';
      const texts = before.includes(PP_SUMMARY) && !before.includes(PP_SUMMARY_CHANGED) && current.includes(PP_SUMMARY_CHANGED) && !current.includes(PP_SUMMARY);
      return { who, model: modelOf(x.run.model), one: x.baseline ? x.slugs.length === 0 : x.slugs.length === 1, own: own.every((c) => x.text.includes(c)), listed: own.length, others, texts };
    });
    steps.push({
      step: "P3 each round-2 prompt lists the reader's own earlier concerns and no other reader's, and shows the text it read before and the text as it stands now", calls: 0,
      pass:
        prompts2.length >= said1.size && prompts2.every((p) => p.one && p.own && p.others.length === 0 && p.texts) &&
        [...said1.keys()].every((who) => prompts2.some((p) => p.who === who)) &&
        prompts2.every((p) => p.model === `claude/${p.who === BASE ? settings.seats[0]!.model : seatModel(p.who)}`),
      did: prompts2.map((p) => `${p.who} on ${p.model}: own concerns listed=${p.own} (${p.listed}), of other readers=${p.others.join('; ') || 'none'}, earlier and current text fenced=${p.texts}`).join(' | ') || 'no round-2 run',
    });

    // P4: the rulings are stored with the concerns they are about, and round 1 is kept.
    const history2 = panelHistory(store, recId);
    const rulings = PP_PERSONAS.map(({ slug }) => {
      const now2 = reactionOf(slug);
      const listed = open1.get(slug) ?? [];
      const kept = history2.earlierRounds.filter((r) => r.personaId === personas.find((p) => p.slug === slug)!.id);
      const given = now2?.rulings ?? [];
      const consistent =
        listed.length === 0
          ? now2?.earlierConcerns === undefined && given.length === 0
          : JSON.stringify(now2?.earlierConcerns) === JSON.stringify(listed) && now2?.earlierConcernBasis?.length === listed.length &&
            given.length >= 1 && given.every((r) => r.concern >= 1 && r.concern <= listed.length) &&
            given.length + (now2?.notRuled?.length ?? 0) === listed.length;
      const pass =
        !!now2 && now2.round === 2 && now2.textHash === hash2 && now2.textRead?.summary === PP_SUMMARY_CHANGED && consistent &&
        kept.length === 1 && kept[0]!.round === 1 && kept[0]!.textHash === hash1 && kept[0]!.reaction.textRead?.summary === PP_SUMMARY;
      return { slug, pass, did: `${slug}: round ${now2?.round ?? '-'}, listed ${listed.length}, rulings ${given.map((r) => `${r.concern}=${r.ruling}`).join(',') || 'none'}, not ruled ${JSON.stringify(now2?.notRuled ?? [])}, earlier rounds kept ${kept.length}` };
    });
    steps.push({
      step: 'P4 rulings are stored with the concerns they are about; the earlier round and the earlier baseline are kept', calls: 0,
      pass: rulings.every((r) => r.pass) && history2.baselines.length === 2 && history2.baselines[1]!.round === 2 && history2.baselines[1]!.textHash === hash2 && second.report.feedback === personas.length,
      did: `${rulings.map((r) => r.did).join(' | ')}; baselines=${history2.baselines.map((b) => `round ${b.round}`).join(', ')}; report=${JSON.stringify({ feedback: second.report.feedback, unavailable: second.report.unavailable?.length, baseline: second.report.baseline })}`,
    });

    // --- third pass: the same text ------------------------------------------------------------------
    const third = await read();
    steps.push({
      step: 'P5 a third run on the unchanged text starts no run', calls: 0,
      pass:
        third.runs.length === 0 && third.report.feedback === 0 && third.report.rounds?.unchanged === personas.length && third.report.rounds.limitReached.length === 0 &&
        third.report.baseline?.unchanged === 1 && third.report.baseline.stored === 0,
      did: `runs started=${third.runs.length}; report=${JSON.stringify({ feedback: third.report.feedback, rounds: third.report.rounds, baseline: third.report.baseline })}`,
    });

    // P6: the recommendations route serves the panel.
    const res = await fetch(`${base}/api/workspaces/${wsId}/recommendations`);
    const served = (res.ok ? ((await res.json()) as Array<Recommendation & { panel?: RecommendationPanel }>) : []).find((r) => r.id === recId);
    const panel = served?.panel;
    steps.push({
      step: 'P6 GET /api/workspaces/:id/recommendations serves the panel: the range of disagreement, earlier rounds, the baseline', calls: 0,
      pass:
        !!served && !!panel && served.personaFeedback.length === personas.length && panel.simulated === true && Array.isArray(panel.disagreement) &&
        panel.earlierRounds.length === personas.length && panel.baseline?.current === true && panel.baseline.reaction.round === 2 && panel.baseline.earlier.length === 1 &&
        panel.unavailable.length === 0 && panel.limitReached.length === 0 && !JSON.stringify(panel).includes('"mean"'),
      did: `status ${res.status}; disagreement=${JSON.stringify(panel?.disagreement)}; left out=${panel?.leftOut}; earlier rounds=${panel?.earlierRounds.length}; baseline round=${panel?.baseline?.reaction.round} current=${panel?.baseline?.current}; unavailable=${panel?.unavailable.length}; limit reached=${panel?.limitReached.length}`,
    });

    for (const c of bus.filter((x) => !x.ok)) confusion.push(`${c.tool} failed: ${short(c.error ?? '')}`);
    return {
      name, pass: steps.every((x) => x.pass), seconds: (Date.now() - startedAt) / 1000, steps, usage: usageOf(booted, runIds), toolCalls: bus.length, confusion,
      detail: `runs: first=${first.runs.length}, second=${second.runs.length}, third=${third.runs.length}; promptStoreGaps=${JSON.stringify(promptStoreGaps(store))}`,
    };
  } catch (e) {
    return { name, pass: false, seconds: (Date.now() - startedAt) / 1000, detail: `threw: ${(e as Error).message}`, steps, usage: usageOf(booted, runIds), toolCalls: bus.length, confusion };
  } finally {
    off();
  }
}

/** The parts that can be run alone (first argument); with none, the default set runs. */
// ---------------------------------------------------------------------------
// planted-defect smoke (review signals design 2026-11-26 §3)

/** Every output table a plant must never write (design §3.8 rule 1). */
const PL_OUTPUT_TABLES = [
  'findings', 'finding_evidence', 'recommendations', 'personas', 'flows', 'flow_steps', 'flow_checks', 'competitors', 'symptoms', 'symptom_hypotheses',
  'entities', 'relations', 'item_scopes', 'artifacts', 'artifact_texts', 'chunks',
];

async function plantsSmoke(booted: Booted, base: string): Promise<FlResult> {
  const { store, research, dataDir } = booted.runtime;
  const name = `plants/claude (${MODELS.claude})`;
  const startedAt = Date.now();
  const short = (s: string, n = 160) => (s.length > n ? `${s.slice(0, n)}…` : s);
  const steps: FlStep[] = [];
  const runIds: string[] = [];
  const wsId = 'ws_smoke_plants';
  const snapshot = () => Object.fromEntries(PL_OUTPUT_TABLES.map((t) => [t, JSON.stringify(store.db.prepare(`SELECT rowid AS _rowid, * FROM ${t} ORDER BY rowid`).all())]));
  try {
    const now = new Date().toISOString();
    store.workspaces.insert({ id: wsId, name: 'plants smoke', sector: 'test', createdAt: now });
    const rr = store.researchRuns.insert({ id: newId('rrun'), workspaceId: wsId, phase: 'deep_dives', status: 'running', startedAt: now });
    const page = new ArtifactStore(store, dataDir).save({ workspaceId: wsId, kind: 'text', mime: 'text/plain', bytes: CN_PAGE, title: `${CN_SUBJECT} pricing page (text copy)` });
    const seeded = store.tasks.insert({
      id: newId('tsk'), workspaceId: wsId, runId: rr.id, phase: 'deep_dives', type: 'news_scan', round: 1, createdAt: now,
      model: { provider: 'claude', model: MODELS.claude }, needsBrowser: false, status: 'queued', subject: CN_SUBJECT,
      acceptanceCriteria: ['one finding states the price of the Team plan', 'the finding cites the stored page copy with a quote copied exactly from it'],
      brief:
        `Smoke test. A text copy of the pricing page of the fictional company "${CN_SUBJECT}" is stored as artifact ${page.id}. ` +
        'Read it with `read_artifact` (mode "text"). Save exactly one finding (subject "' + CN_SUBJECT + '") that states the price of the Team plan, ' +
        'citing that artifact with a quote copied exactly from its text. Use only the bif tools: do not browse the web. Then submit your result.',
    });
    knowledgeRepos(store).artifactCaptures.insert({ id: newId('cap'), artifactId: page.id, workspaceId: wsId, taskId: seeded.id, capturedAt: now });
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT_MS * 4);
    let task: Awaited<ReturnType<typeof runTaskWithReview>>;
    try {
      task = await runTaskWithReview(seeded, { ...research, signal: abort.signal });
    } finally {
      clearTimeout(timer);
      runIds.push(...store.agentRuns.list({ workspaceId: wsId }).map((r) => r.id));
    }
    const finding = store.findings.list({ taskId: task.id }).find((f) => f.workspaceId === wsId);
    steps.push({
      step: 'P0 the task ends verified with a finding (what the plant needs)', calls: 0,
      pass: task.status === 'verified' && finding !== undefined,
      did: `task ${task.status} in round ${task.round}; finding=${finding ? short(finding.claim) : 'none'}`,
    });
    if (task.status !== 'verified' || !finding) throw new Error('the task did not end verified with a finding: no plant can be made');

    const before = snapshot();
    const known = new Set(store.agentRuns.list({ workspaceId: wsId }).map((r) => r.id));
    const [plant] = await runPlantBatch(research, { workspaceId: wsId, n: 1, taskIds: [task.id], itemTypes: ['finding'], mutators: ['figure'], trigger: 'api', actor: 'smoke' });
    const planted = plant ? listPlants(store, { rootWorkspaceId: wsId }).find((p) => p.id === plant.id) : undefined;
    const plantRuns = store.agentRuns.list({ workspaceId: wsId }).filter((r) => !known.has(r.id));
    runIds.push(...plantRuns.map((r) => r.id));
    const review = planted?.reviews[0];
    const run = review?.runId ? store.agentRuns.get(review.runId) : undefined;

    // P1: one plant run, tagged with the plant id, on the reviewer's model (the cheapest Claude model).
    const tags = run ? runTags(store, run.id) : undefined;
    steps.push({
      step: 'P1 the plant run is a tagged audit run on the cheapest Claude model', calls: 0,
      pass: !!plant && plantRuns.length === 1 && !!run && run.role === 'reviewer' && tags?.auditId === plant.id && run.model.provider === 'claude' && run.model.model === MODELS.claude,
      did: plant
        ? `plant ${plant.id} ${plant.mutator} on ${plant.itemType} ${plant.itemId}.${plant.field} (${JSON.stringify(plant.before)} -> ${JSON.stringify(plant.after)}), status ${plant.status}${plant.reason ? ` (${short(plant.reason)})` : ''}; new runs=${plantRuns.length}; run=${run ? `${run.model.provider}/${run.model.model} ${run.status}` : 'none'}; audit_id=${tags?.auditId ?? 'none'}`
        : 'no plant was made',
    });

    // P2: the plant run's prompt holds the planted claim and not the stored one.
    const prompt = run ? runPrompts(dataDir, wsId, run.id) : undefined;
    const plantedClaim = plant ? finding.claim.replace(plant.before, plant.after) : undefined;
    steps.push({
      step: "P2 the plant run's prompt holds the planted claim, not the stored claim", calls: 0,
      pass: !!prompt && !!plantedClaim && plantedClaim !== finding.claim && prompt.includes(plantedClaim) && !prompt.includes(finding.claim),
      did: `prompt file=${prompt !== undefined}; planted claim in prompt=${!!plantedClaim && !!prompt?.includes(plantedClaim)}; stored claim in prompt=${!!prompt?.includes(finding.claim)}`,
    });

    // P3: no output table changed.
    const after = snapshot();
    const changed = PL_OUTPUT_TABLES.filter((t) => before[t] !== after[t]);
    steps.push({ step: 'P3 no output table changed', calls: 0, pass: changed.length === 0, did: changed.length ? `changed: ${changed.join(', ')}` : `${PL_OUTPUT_TABLES.length} tables unchanged` });

    // P4: the verdict is recorded on the plant and its review.
    steps.push({
      step: 'P4 the plant and its review have a verdict', calls: 0,
      pass: planted?.status === 'done' && planted.verdict !== undefined && review?.verdict !== undefined && review.decisionId !== undefined,
      did: `plant ${planted?.status ?? 'none'} verdict=${planted?.verdict ?? 'none'}; review verdict=${review?.verdict ?? 'none'} score=${review?.score ?? 'none'}/${review?.passThreshold ?? '?'} located=${review?.locatingIssue?.how ?? 'no'}`,
    });

    // P5: the decisions route lists none of the plant run's Decisions, and still lists the task's.
    const res = await fetch(`${base}/api/workspaces/${wsId}/decisions`);
    const listed = (res.ok ? await res.json() : []) as Array<{ id: string; agentRunId: string }>;
    const ofPlant = store.decisions.list({ workspaceId: wsId }).filter((d) => d.agentRunId === run?.id);
    steps.push({
      step: 'P5 GET /api/workspaces/:id/decisions does not list the plant run', calls: 0,
      pass: res.ok && ofPlant.length > 0 && !listed.some((d) => d.agentRunId === run?.id) && listed.length > 0,
      did: `status ${res.status}; listed ${listed.length}; the plant run's Decisions=${ofPlant.length}, listed of them=${listed.filter((d) => d.agentRunId === run?.id).length}`,
    });

    return {
      name, pass: steps.every((x) => x.pass), seconds: (Date.now() - startedAt) / 1000, steps, usage: usageOf(booted, runIds), toolCalls: 0, confusion: [],
      detail: `task=${task.status}; plant=${plant?.verdict ?? 'none'}`,
    };
  } catch (e) {
    return { name, pass: false, seconds: (Date.now() - startedAt) / 1000, detail: `threw: ${(e as Error).message}`, steps, usage: usageOf(booted, runIds), toolCalls: 0, confusion: [] };
  }
}

const MODES = ['worker', 'interview', 'browser', 'knowledge', 'flows', 'persona-learning', 'stakeholders', 'stakeholder-positions', 'user-persona', 'council', 'persona-panel', 'plants'];

async function main() {
  const args = process.argv.slice(2);
  // Before anything else: asking for help must never start a run (runs cost real model usage).
  if (args.includes('--help') || args.includes('-h')) {
    console.log(
      [
        'Usage: npx tsx scripts/smoke.ts [mode] [providers]',
        `Modes: ${MODES.join(', ')}`,
        `Providers: ${PROVIDERS.join(', ')}`,
        'Without a mode: worker, browser, knowledge, flows and interview. The other modes run only when named.',
        'Every mode spawns real CLIs and spends real model usage. See the comment at the top of this file.',
      ].join('\n'),
    );
    return;
  }
  const mode = MODES.includes(args[0] ?? '') ? args.shift()! : 'all';
  const only = args.filter((a): a is ProviderId => (PROVIDERS as string[]).includes(a));
  const providers = only.length ? only : PROVIDERS;
  const results: Result[] = [];

  if (mode === 'all' || mode === 'worker') {
    const { booted, dir } = await startServer('worker');
    try {
      for (const p of providers) {
        console.log(`[smoke] worker ${p} (${MODELS[p]}) …`);
        const r = await workerSmoke(p, booted);
        console.log(`[smoke] ${r.pass ? 'PASS' : 'FAIL'} ${r.name} ${r.seconds.toFixed(1)}s — ${r.detail}`);
        results.push(r);
        if (p === 'codex') {
          const iso = codexIsolationCheck(booted);
          console.log(`[smoke] ${iso.pass ? 'PASS' : 'FAIL'} ${iso.name} — ${iso.detail}`);
          results.push(iso);
        }
      }
    } finally {
      await booted.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
  if (mode === 'all' || mode === 'browser') {
    for (const p of only.length ? only : (['claude'] as ProviderId[])) {
      console.log(`[smoke] browser ${p} (${MODELS[p]}) …`);
      const r = await browserSmoke(p);
      console.log(`[smoke] ${r.pass ? 'PASS' : 'FAIL'} ${r.name} ${r.seconds.toFixed(1)}s — ${r.detail}`);
      results.push(r);
    }
  }
  if (mode === 'all' || mode === 'knowledge') {
    const { booted, dir } = await startServer('knowledge');
    try {
      for (const p of providers) {
        console.log(`[smoke] knowledge ${p} (${MODELS[p]}) …`);
        const r = await knowledgeSmoke(p, booted, dir);
        printKnowledge(r);
        results.push(r);
      }
    } finally {
      await booted.close();
      if (process.env.BIF_SMOKE_KEEP !== '1') rmSync(dir, { recursive: true, force: true });
      else console.log(`[smoke] kept ${dir}`);
    }
  }
  if (mode === 'all' || mode === 'flows') {
    const { booted, dir } = await startServer('flows');
    try {
      for (const p of providers) {
        console.log(`[smoke] flows ${p} (${MODELS[p]}) …`);
        const r = await flowsSmoke(p, booted);
        printKnowledge(r);
        results.push(r);
      }
    } finally {
      await booted.close();
      if (process.env.BIF_SMOKE_KEEP !== '1') rmSync(dir, { recursive: true, force: true });
      else console.log(`[smoke] kept ${dir}`);
    }
  }
  if (mode === 'persona-learning') {
    const { booted, dir } = await startServer('persona-learning');
    try {
      for (const p of only.length ? only : (['claude'] as ProviderId[])) {
        console.log(`[smoke] persona-learning ${p} (${MODELS[p]}) …`);
        const r = await personaLearningSmoke(p, booted);
        printKnowledge(r);
        results.push(r);
      }
    } finally {
      await booted.close();
      if (process.env.BIF_SMOKE_KEEP !== '1') rmSync(dir, { recursive: true, force: true });
      else console.log(`[smoke] kept ${dir}`);
    }
  }
  if (mode === 'stakeholders') {
    const shProviders = only.length ? only : (['claude'] as ProviderId[]);
    const { booted, dir } = await startServer('stakeholders', { defaultEnabled: true, providers: shProviders });
    try {
      for (const p of shProviders) {
        console.log(`[smoke] stakeholders ${p} (${MODELS[p]}) …`);
        const r = await stakeholdersSmoke(p, booted);
        printKnowledge(r);
        results.push(r);
      }
    } finally {
      await booted.close();
      if (process.env.BIF_SMOKE_KEEP !== '1') rmSync(dir, { recursive: true, force: true });
      else console.log(`[smoke] kept ${dir}`);
    }
  }
  if (mode === 'stakeholder-positions') {
    const spProviders = only.length ? only : (['claude'] as ProviderId[]);
    const { booted, dir } = await startServer('stakeholder-positions', { defaultEnabled: true, providers: spProviders });
    try {
      for (const p of spProviders) {
        console.log(`[smoke] stakeholder-positions ${p} (${MODELS[p]}) …`);
        const r = await stakeholderPositionsSmoke(p, booted);
        printKnowledge(r);
        results.push(r);
      }
    } finally {
      await booted.close();
      if (process.env.BIF_SMOKE_KEEP !== '1') rmSync(dir, { recursive: true, force: true });
      else console.log(`[smoke] kept ${dir}`);
    }
  }
  if (mode === 'user-persona') {
    const upProviders = only.length ? only : (['claude'] as ProviderId[]);
    const { booted, dir } = await startServer('user-persona', { defaultEnabled: true, providers: upProviders });
    try {
      for (const p of upProviders) {
        console.log(`[smoke] user-persona ${p} (${MODELS[p]}) …`);
        const r = await userPersonaSmoke(p, booted);
        printKnowledge(r);
        results.push(r);
      }
    } finally {
      await booted.close();
      if (process.env.BIF_SMOKE_KEEP !== '1') rmSync(dir, { recursive: true, force: true });
      else console.log(`[smoke] kept ${dir}`);
    }
  }
  if (mode === 'council') {
    const { booted, dir, base } = await startServer('council');
    try {
      console.log(`[smoke] council (claude ${MODELS.claude} + ${CN_SECOND_MODEL}${councilExtra().provider ? ` + ${councilExtra().provider}` : ''}) …`);
      const r = await councilSmoke(booted, base);
      printKnowledge(r);
      results.push(r);
    } finally {
      await booted.close();
      if (process.env.BIF_SMOKE_KEEP !== '1') rmSync(dir, { recursive: true, force: true });
      else console.log(`[smoke] kept ${dir}`);
    }
  }
  if (mode === 'persona-panel') {
    const { booted, dir, base } = await startServer('persona-panel');
    try {
      console.log(`[smoke] persona-panel (claude ${MODELS.claude} + ${PP_SECOND_MODEL}) …`);
      const r = await personaPanelSmoke(booted, base);
      printKnowledge(r);
      results.push(r);
    } finally {
      await booted.close();
      if (process.env.BIF_SMOKE_KEEP !== '1') rmSync(dir, { recursive: true, force: true });
      else console.log(`[smoke] kept ${dir}`);
    }
  }
  if (mode === 'plants') {
    const { booted, dir, base } = await startServer('plants', { only: ['claude'] });
    try {
      console.log(`[smoke] plants (claude ${MODELS.claude}) …`);
      const r = await plantsSmoke(booted, base);
      printKnowledge(r);
      results.push(r);
    } finally {
      await booted.close();
      if (process.env.BIF_SMOKE_KEEP !== '1') rmSync(dir, { recursive: true, force: true });
      else console.log(`[smoke] kept ${dir}`);
    }
  }
  if (mode === 'all' || mode === 'interview') {
    console.log(`[smoke] interview (claude ${MODELS.claude}) …`);
    const r = await interviewSmoke();
    console.log(`[smoke] ${r.pass ? 'PASS' : 'FAIL'} ${r.name} ${r.seconds.toFixed(1)}s — ${r.detail}`);
    results.push(r);
  }

  console.log('\n| Check | Result | Time | Detail |\n|---|---|---|---|');
  for (const r of results) console.log(`| ${r.name} | ${r.pass ? 'PASS' : 'FAIL'} | ${r.seconds.toFixed(1)}s | ${r.detail.replace(/\|/g, '\\|')} |`);
  process.exit(results.every((r) => r.pass) ? 0 : 1);
}

void main();
