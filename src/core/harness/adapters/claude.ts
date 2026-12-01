import { join } from 'node:path';
import { removeClaudeRunLeftovers, type RunTrace } from '../cliLeftovers.js';
import { noteCliChange } from '../cliNotices.js';
import {
  harnessToolName,
  isRateLimitText,
  num,
  obj,
  parseJsonObject,
  plainLineEvents,
  safePositional,
  str,
  type BuiltCommand,
  type CliAdapter,
  type RunEvent,
  type SpawnSpec,
} from '../adapter.js';

export const CLAUDE_MCP_FILE = '.bif-mcp.json';

/**
 * `--tools` value of offline runs: the empty set, so no built-in tool at all (no web fetch or search, no
 * shell or other code-running tool, no remote agents or publishing). An allowlist, not a deny list, so a
 * future built-in is off too. MCP tools are not built-ins: the harness `bif` tools stay offered (checked
 * with a real haiku run, stakeholder task 2 fix round 2).
 */
export const CLAUDE_OFFLINE_TOOLS = '';

/**
 * Built-in tools no headless BIF run can use, denied in every run that is not offline with `--disallowedTools`
 * (help: "Comma or space-separated list of tool names to deny"; checked with 2.1.325: a denied tool is absent
 * from the init event's tool list, and a name the CLI does not know is ignored). A deny list, not an allowlist:
 * if a later release renames one of these, it is simply offered again (it costs tokens and loses nothing),
 * while a renamed tool a run needs is never lost. Claude Code 2.1.325 offered 29 built-ins:
 * - scheduling and waking later: CronCreate, CronDelete, CronList, ScheduleWakeup (a run ends when it is done);
 * - telling the person or another session: PushNotification, RemoteTrigger, ListAgents, SendMessage (a run has no
 *   teammates; it asks the person through BIF's own request tools);
 * - publishing to claude.ai: Artifact, ArtifactComments, ArtifactData, DesignSync (evidence goes to `save_artifact`);
 * - code work: EnterWorktree, ExitWorktree, NotebookEdit, LSP, ReportFindings (code-review findings for the CLI's
 *   host; BIF findings go to `save_finding`);
 * - Workflow (scripted multi-agent workflows that a person opts into);
 * - Skill: it has no use in a headless run and would bring the person's own skills into a BIF run.
 */
export const CLAUDE_REMOVED_TOOLS = [
  'CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup',
  'PushNotification', 'RemoteTrigger', 'ListAgents', 'SendMessage',
  'Artifact', 'ArtifactComments', 'ArtifactData', 'DesignSync',
  'EnterWorktree', 'ExitWorktree', 'NotebookEdit', 'LSP', 'ReportFindings',
  'Workflow', 'Skill',
] as const;

/**
 * The other 10 built-ins of 2.1.325, offered on purpose: files and shell (Read, Write, Edit, Bash; a run needed
 * Read and Bash to reach a page snapshot too large to return inline), the web (WebFetch, WebSearch), ToolSearch
 * (it loads the deferred MCP tool schemas: without it they are sent in full), and the ones that may help: Task
 * (sub-agents), Monitor and TaskStop (watching and stopping a background command).
 */
export const CLAUDE_OFFERED_TOOLS = ['Bash', 'Read', 'Write', 'Edit', 'WebFetch', 'WebSearch', 'ToolSearch', 'Task', 'Monitor', 'TaskStop'] as const;

/** Built-ins BIF's runs rely on: a release that no longer offers one of them is reported. */
export const CLAUDE_EXPECTED_TOOLS = ['Read', 'Bash', 'ToolSearch', 'WebFetch', 'WebSearch'] as const;

/**
 * Expected built-ins a release offers only inside one of its own sub-agents, by that sub-agent. Claude Code 2.1.332
 * no longer offers WebFetch to the main agent: its init event lists a `web-fetch` agent (`agents`) that the run
 * starts with the sub-agent tool and that calls WebFetch itself (run arun_01M8QY4395KX4X8FBPTQ96DX2C: 7 `web-fetch`
 * starts, all 30 WebFetch calls inside them).
 */
export const CLAUDE_TOOL_AGENTS: Readonly<Partial<Record<(typeof CLAUDE_EXPECTED_TOOLS)[number], string>>> = { WebFetch: 'web-fetch' };

/**
 * `--tools` value of social runs (`spec.ownerSession`): an allowlist, like offline runs, so no built-in that could reach
 * the owner's Chrome around the social proxy, or the owner's files, is offered, whatever a later release adds (a shell
 * can open the Browser MCP daemon's socket; Read can send any file the owner can read to the model, its token included;
 * a sub-agent has tools of its own). ToolSearch loads the deferred MCP tool schemas. The social proxy keeps each read
 * small enough to come back inline, so no result is left to a file only Read could open. MCP tools (the harness,
 * `social`) are not built-ins. Checked with Claude Code 2.1.332: the init event lists ToolSearch alone.
 */
export const CLAUDE_SOCIAL_TOOLS = 'ToolSearch';

/** MCP server start-up timeout of a social run (`MCP_TIMEOUT`, default 30 s): npx may fetch the Browser MCP server first. */
const SOCIAL_MCP_START_TIMEOUT_MS = 60_000;

/** `WebFetch` deny rules for the social sites and their subdomains (`domain:*.<site>` needs Claude Code 2.1.172 or later). */
export const webFetchDenials = (sites: readonly string[]): string[] => sites.flatMap((s) => [`WebFetch(domain:${s})`, `WebFetch(domain:*.${s})`]);

/** The built-in that starts a sub-agent (`Task` in the init event's tool list). */
const CLAUDE_SUBAGENT_TOOL = 'Task';

/** What a Claude Code release offers a run, from its init event: `tools` (MCP tools included) and `agents`. */
export interface ClaudeOffer {
  tools: readonly string[];
  agents: readonly string[];
}

/**
 * What changed in the built-in tools a Claude Code release offers: built-ins that are neither removed nor known to
 * be offered (`unsorted`), and expected ones a run cannot reach (`missing`): neither offered nor run by a sub-agent
 * of `CLAUDE_TOOL_AGENTS` the run can start. Undefined when nothing changed.
 */
export function builtinToolChange(offer: ClaudeOffer): { unsorted: string[]; missing: string[] } | undefined {
  const builtins = offer.tools.filter((t) => !t.startsWith('mcp__'));
  const known = new Set<string>([...CLAUDE_REMOVED_TOOLS, ...CLAUDE_OFFERED_TOOLS]);
  const unsorted = builtins.filter((t) => !known.has(t)).sort();
  const viaAgent = (tool: (typeof CLAUDE_EXPECTED_TOOLS)[number]): boolean => {
    const agent = CLAUDE_TOOL_AGENTS[tool];
    return agent !== undefined && builtins.includes(CLAUDE_SUBAGENT_TOOL) && offer.agents.includes(agent);
  };
  const missing = CLAUDE_EXPECTED_TOOLS.filter((t) => !builtins.includes(t) && !viaAgent(t));
  return unsorted.length || missing.length ? { unsorted, missing } : undefined;
}

/**
 * Claude Code (`claude` 2.1.x) in print mode with stream-json output.
 *
 * Verified against `claude --help` (2.1.322): `-p/--print` is a boolean flag and the prompt is
 * the positional argument; `--mcp-config <configs...>` is variadic, so it is always followed by
 * another flag here. `--bare` is NOT used: it skips keychain reads and so breaks OAuth logins.
 * `MCP_TOOL_TIMEOUT` is raised so blocking harness tools (`request_approval`) do not time out.
 * Built-in tools: `--disallowedTools` with `CLAUDE_REMOVED_TOOLS` (and the withheld MCP tools, below), or
 * `--tools ""` (none) for offline runs (`spec.offline`); both variadic like `--mcp-config`, so the value is one
 * comma-joined argument followed by another flag. The init event's tool and agent lists are checked against the
 * lists above (`builtinToolChange`): a change is reported once per server start (`noteCliChange`), never failing the run.
 * `--no-session-persistence` (help: "Disable session persistence - sessions will not be saved to disk and
 * cannot be resumed (only works with --print)"): no transcript in the person's Claude folder, and results too
 * large to return inline are written there only while the run lasts (checked with 2.1.325: the agent can
 * still read the file during the run; it is gone when the CLI exits). BIF never resumes a CLI session: a
 * retry starts a new one with what the run already did (`priorAttemptSection`).
 * `--session-id <uuid>` (help: "Use a specific session ID for the conversation (must be a valid UUID)") with
 * `spec.sessionId`: what a run still leaves in the person's Claude folder and the temp root (empty folders, and
 * after a kill its oversized results and shell output) is found by it and by the cwd and removed when the
 * attempt ends, however it ended (`removeRunLeftovers`, `removeClaudeRunLeftovers`).
 * Withheld MCP tools (`spec.withheldTools`): added to `--disallowedTools` as `mcp__<server>__<tool>`. A denied
 * tool is not offered at all (checked with 2.1.325: absent from the init event's tool list).
 * Effort (`spec.effort`): `--effort <level>` (help: "Effort level for the current session (low, medium,
 * high, xhigh, max)"); the level is passed as configured and the CLI judges it.
 * `--no-chrome` (help: "Turn off Claude in Chrome"): no run drives the person's Chrome through Claude Code's own
 * extension, whatever their settings say; a social run reads the owner's Chrome only through the `social` server.
 * Social runs (`spec.ownerSession`): `--tools CLAUDE_SOCIAL_TOOLS` (an allowlist; the init event's built-ins are not
 * checked, as for offline runs) and `MCP_TIMEOUT` is raised;
 * `MCP_TOOL_TIMEOUT` already covers the social proxy's paced calls.
 * Social sites (`spec.socialSites`): `WebFetch(domain:…)` deny rules for every run (`webFetchDenials`).
 */
export class ClaudeAdapter implements CliAdapter {
  readonly id = 'claude' as const;
  readonly offline = true;
  readonly ownerSession = true;
  private readonly toolNames = new Map<string, string>();
  /** Set by `buildCommand`: an offline or social run is offered a fixed set of built-ins on purpose (`--tools`). */
  private restrictedRun = false;

  constructor(private readonly command = 'claude') {}

  buildCommand(spec: SpawnSpec): BuiltCommand {
    const mcpPath = join(spec.cwd, CLAUDE_MCP_FILE);
    const mcp = { mcpServers: { bif: { type: 'http', url: spec.mcpUrl }, ...spec.extraMcpServers } };
    const withheld = Object.entries(spec.withheldTools ?? {}).flatMap(([server, tools]) => tools.map((t) => `mcp__${server}__${t}`));
    const allowed = spec.offline ? CLAUDE_OFFLINE_TOOLS : spec.ownerSession ? CLAUDE_SOCIAL_TOOLS : undefined;
    const denied = [...(allowed === undefined ? CLAUDE_REMOVED_TOOLS : []), ...withheld, ...webFetchDenials(spec.socialSites ?? [])];
    this.restrictedRun = allowed !== undefined;
    return {
      cmd: this.command,
      args: [
        '-p', safePositional(spec.prompt),
        '--output-format', 'stream-json',
        '--verbose',
        '--model', spec.model,
        ...(spec.effort ? ['--effort', spec.effort] : []),
        '--mcp-config', mcpPath,
        '--strict-mcp-config',
        '--no-chrome',
        '--no-session-persistence',
        ...(spec.sessionId ? ['--session-id', spec.sessionId] : []),
        ...(denied.length ? ['--disallowedTools', denied.join(',')] : []),
        ...(allowed !== undefined ? ['--tools', allowed] : []),
        '--append-system-prompt', safePositional(spec.systemPrompt),
        '--dangerously-skip-permissions',
      ],
      files: [{ path: mcpPath, content: JSON.stringify(mcp, null, 2) }],
      env: { MCP_TOOL_TIMEOUT: String(24 * 60 * 60 * 1000), ...(spec.ownerSession ? { MCP_TIMEOUT: String(SOCIAL_MCP_START_TIMEOUT_MS) } : {}) },
    };
  }

  removeRunLeftovers(run: RunTrace): void {
    removeClaudeRunLeftovers(run);
  }

  parseLine(line: string): RunEvent[] {
    const d = parseJsonObject(line);
    if (!d) return plainLineEvents(line);
    switch (d.type) {
      case 'system':
        if (d.subtype === 'init' && Array.isArray(d.tools) && !this.restrictedRun) this.checkBuiltins(d);
        return [];
      case 'assistant':
        return this.assistant(d);
      case 'user':
        return this.toolResults(d);
      case 'result':
        return this.result(d);
      case 'rate_limit_event': {
        // Emitted on every turn with status 'allowed'; only a rejection is an error.
        const info = obj(d.rate_limit_info);
        const status = str(info?.status);
        if (status !== 'rejected') return [];
        return [{ t: 'error', message: `rate limited (${str(info?.rateLimitType) ?? 'unknown window'})`, rateLimited: true }];
      }
      default:
        return [];
    }
  }

  /** Reports a change in the built-in tools this CLI offers (once per server start); the run goes on. */
  private checkBuiltins(init: Record<string, unknown>): void {
    const agents = Array.isArray(init.agents) ? init.agents.map(String) : [];
    const change = builtinToolChange({ tools: (init.tools as unknown[]).map(String), agents });
    if (!change) return;
    const version = str(init.claude_code_version) ?? 'unknown version';
    const parts = [
      change.unsorted.length ? `offers built-in tools BIF has not sorted, offered to every run until they are: ${change.unsorted.join(', ')}` : '',
      change.missing.length ? `no longer offers built-in tools BIF's runs rely on: ${change.missing.join(', ')}` : '',
    ].filter(Boolean);
    noteCliChange(`Claude Code ${version} ${parts.join('; and ')} (see CLAUDE_REMOVED_TOOLS in src/core/harness/adapters/claude.ts).`);
  }

  private assistant(d: Record<string, unknown>): RunEvent[] {
    const out: RunEvent[] = [];
    const msg = obj(d.message);
    const content = Array.isArray(msg?.content) ? msg.content : [];
    for (const b of content) {
      const block = obj(b);
      if (!block) continue;
      if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
        out.push({ t: 'message', text: block.text });
      } else if (block.type === 'tool_use' && typeof block.name === 'string') {
        const name = harnessToolName(block.name);
        if (typeof block.id === 'string') this.toolNames.set(block.id, name);
        out.push({ t: 'tool_call', name, input: block.input ?? {} });
      }
    }
    // The SDK marks failed assistant turns with `error` (e.g. 'rate_limit').
    const err = str(d.error);
    if (err) {
      const text = out.map((e) => (e.t === 'message' ? e.text : '')).join(' ');
      out.push({ t: 'error', message: `${err}${text ? `: ${text}` : ''}`, rateLimited: err === 'rate_limit' || isRateLimitText(text) });
    }
    return out;
  }

  private toolResults(d: Record<string, unknown>): RunEvent[] {
    const msg = obj(d.message);
    const content = Array.isArray(msg?.content) ? msg.content : [];
    const out: RunEvent[] = [];
    for (const b of content) {
      const block = obj(b);
      if (block?.type !== 'tool_result') continue;
      const id = str(block.tool_use_id) ?? '';
      out.push({ t: 'tool_result', name: this.toolNames.get(id) ?? id, ok: block.is_error !== true });
    }
    return out;
  }

  private result(d: Record<string, unknown>): RunEvent[] {
    const out: RunEvent[] = [];
    const u = obj(d.usage);
    if (u) {
      const input = [u.input_tokens, u.cache_creation_input_tokens, u.cache_read_input_tokens]
        .map(num)
        .reduce<number | undefined>((acc, v) => (v === undefined ? acc : (acc ?? 0) + v), undefined);
      const ev: RunEvent = { t: 'usage' };
      if (input !== undefined) ev.inputTokens = input;
      const output = num(u.output_tokens);
      if (output !== undefined) ev.outputTokens = output;
      const cost = num(d.total_cost_usd);
      if (cost !== undefined) ev.costUsd = cost;
      const cacheRead = num(u.cache_read_input_tokens);
      if (cacheRead !== undefined) ev.cacheReadTokens = cacheRead;
      const cacheWrite = num(u.cache_creation_input_tokens);
      if (cacheWrite !== undefined) ev.cacheWriteTokens = cacheWrite;
      out.push(ev);
    }
    const isError = d.is_error === true || (typeof d.subtype === 'string' && d.subtype !== 'success');
    if (isError) {
      const message = str(d.result) ?? (Array.isArray(d.errors) ? d.errors.join('; ') : str(d.subtype) ?? 'error');
      const rateLimited = d.api_error_status === 429 || isRateLimitText(message);
      out.push({ t: 'error', message, rateLimited });
    }
    out.push({ t: 'done', exitCode: isError ? 1 : 0 });
    return out;
  }
}
