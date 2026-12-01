/**
 * Social runs (`browser.social`): an agent run that reads social and community sites through the owner's own Chrome.
 * The run gets one extra MCP server, `social`: BIF's pacing proxy (`proxy.mjs`), which starts the Browser MCP server
 * (`@browsermcp/mcp`, driving the owner's Chrome through the Browser MCP extension) and keeps the owner's accounts read
 * only. Runs that are not social never get it.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { recordPolicyEvent, type PolicyEventKind } from '../../policy/policyEvents.js';
import { runtimePaths } from '../../runtime/paths.js';
import type { Store } from '../../store/db.js';
import { childEnv, commandFor, killTreeNow, RUN_AS_NODE_VARS, startTimeOf, type Launch } from '../platform.js';
import type { RunContext } from '../tokens.js';
import type { SocialSettings } from './settings.js';

/** The MCP server name social runs see the owner's Chrome under. */
export const SOCIAL_SERVER_NAME = 'social';

/** The pinned Browser MCP server: the proxy's upstream, and what the readiness check asks. */
const BROWSER_MCP_VERSION = '2.5.0';
const BROWSER_MCP_PACKAGE = `@browsermcp/mcp@${BROWSER_MCP_VERSION}`;

/** The proxy's files, in the run's directory (outside the agent's working directory). */
const PROXY_CONFIG_FILE = 'social-proxy.json';
const PROXY_LOG_FILE = 'social-actions.jsonl';
/** The log once its events are recorded (`finishSocialRun`), so a replay never records them twice. */
const RECORDED_LOG_FILE = 'social-actions.recorded.jsonl';
const HEARTBEAT_FILE = 'social-heartbeat';

/** The log of the social proxy of the run whose directory is `runDir`. */
export const socialLogPath = (runDir: string): string => join(runDir, PROXY_LOG_FILE);
/** Touched by the proxy while a paced call runs (`Supervisor` keeps the idle watchdog quiet meanwhile). */
export const socialHeartbeatPath = (runDir: string): string => join(runDir, HEARTBEAT_FILE);

/** How the Browser MCP server is started (`npx`, resolved for Windows by `commandFor`). */
function browserMcpLaunch(): Launch {
  return commandFor('npx', ['-y', BROWSER_MCP_PACKAGE]);
}

/** The `social` MCP server of one run, and the files it needs. */
export type SocialServer = {
  /** The `social` entry for `SpawnSpec.extraMcpServers` (Claude-format stdio entry). */
  server: Record<string, unknown>;
  /** Files the supervisor writes before the run starts. */
  files: Array<{ path: string; content: string }>;
};

/**
 * The `social` server of a run whose directory is `runDir`: the proxy run by the server's own program (the variables
 * that make the desktop app's program run as Node go to the proxy alone, never on to the upstream), with a config
 * naming the upstream, the sites, the pacing, the log and the heartbeat.
 */
export function socialServer(settings: SocialSettings, runDir: string, upstream: Launch = browserMcpLaunch()): SocialServer {
  const configPath = join(runDir, PROXY_CONFIG_FILE);
  const config = {
    upstream: { command: upstream.cmd, args: upstream.args, ...(upstream.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}) },
    sites: settings.sites,
    minActionDelayMs: settings.minActionDelayMs,
    maxActionDelayMs: settings.maxActionDelayMs,
    maxPagesPerMinute: settings.maxPagesPerMinute,
    logPath: socialLogPath(runDir),
    heartbeatPath: socialHeartbeatPath(runDir),
    // What the agent is told when the browser answers with an error: a fixed status, never the server's own words.
    errorStatuses: ERROR_STATUS_PATTERNS.map(([pattern, status]) => ({ pattern, text: SOCIAL_STATUS_TEXT[status] })),
  };
  const runAsNode = Object.fromEntries(RUN_AS_NODE_VARS.flatMap((name) => (process.env[name] !== undefined ? [[name, process.env[name]!]] : [])));
  return {
    server: {
      command: process.execPath,
      args: [runtimePaths().resources.socialProxy, configPath],
      ...(Object.keys(runAsNode).length ? { env: runAsNode } : {}),
    },
    files: [{ path: configPath, content: JSON.stringify(config, null, 2) }],
  };
}

// --- the owner's session: used or not -------------------------------------------------------------------

const LOGGED_KINDS: ReadonlySet<string> = new Set<PolicyEventKind>(['allowed', 'blocked', 'paused']);

/**
 * Marks whether agent run `agentRunId` used the owner's session (`agent_runs.owner_session`, migration 53). A run with
 * it set is upload-exposed (`runIsUploadExposed`), so everything it judged and its task's outputs stay private. Set
 * when the run starts with the owner's Chrome (it could read from then on); cleared only on the proxy's affirmative
 * record that nothing was served (`finishSocialRun`).
 */
export function markOwnerSession(store: Store, agentRunId: string, used: boolean): void {
  store.db.prepare('UPDATE agent_runs SET owner_session = ? WHERE id = ?').run(used ? 1 : 0, agentRunId);
}

/** One entry of the proxy's log: a judged command, or the `start` / `end` of a run of the proxy; undefined for a line that is not one. */
type LogEntry =
  | { kind: 'judged'; at?: string; decision: PolicyEventKind; command: string; site?: string; detail?: string }
  | { kind: 'start' }
  | { kind: 'end'; pages: number; reads: number };

function logEntry(line: string): LogEntry | undefined {
  let e: unknown;
  try {
    e = JSON.parse(line);
  } catch {
    return undefined;
  }
  const v = e as { at?: unknown; decision?: unknown; command?: unknown; site?: unknown; detail?: unknown; pages?: unknown; reads?: unknown } | null;
  if (!v || typeof v !== 'object' || typeof v.decision !== 'string' || typeof v.command !== 'string') return undefined;
  if (v.decision === 'start') return { kind: 'start' };
  if (v.decision === 'end') {
    return Number.isInteger(v.pages) && Number.isInteger(v.reads) ? { kind: 'end', pages: v.pages as number, reads: v.reads as number } : undefined;
  }
  if (!LOGGED_KINDS.has(v.decision)) return undefined;
  return {
    kind: 'judged',
    decision: v.decision as PolicyEventKind,
    command: v.command,
    ...(typeof v.at === 'string' ? { at: v.at } : {}),
    ...(typeof v.site === 'string' ? { site: v.site } : {}),
    ...(typeof v.detail === 'string' ? { detail: v.detail } : {}),
  };
}

/**
 * Ends the social part of a run, once: records what its proxy judged as policy events (`allowed`, `blocked`, `paused`;
 * action `social: <command>`, a fixed reason code and the host only) and sets the log aside so a replay
 * (`resumeInterrupted`, a run that failed in the supervisor) never records it twice. The owner's session flag fails
 * closed: it is cleared only on an affirmative record, every run of the proxy (each CLI attempt) having started and
 * ended cleanly with nothing served (`end` with 0 pages and 0 reads), each `end` right after its own `start` (in order,
 * one at a time), every line an entry and none `allowed`. A missing or cut log, or a proxy that never wrote its `end`,
 * keeps it set. Called once the run's CLI has ended and its process group (the proxy with it) has been reaped, so no
 * entry can come after (`Supervisor`; `resumeInterrupted` kills an interrupted run's group first).
 */
export function finishSocialRun(store: Store, ctx: Pick<RunContext, 'agentRunId' | 'workspaceId' | 'taskId' | 'role'>, runDir: string): void {
  const logPath = socialLogPath(runDir);
  if (!existsSync(logPath)) return;
  let clean = true;
  let starts = 0;
  /** A run of the proxy has started and not ended yet: the next entry must be its end before another start. */
  let open = false;
  for (const line of readFileSync(logPath, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const e = logEntry(line);
    if (!e) {
      clean = false;
      continue;
    }
    if (e.kind === 'start') {
      if (open) clean = false; // the run before it never ended cleanly
      open = true;
      starts++;
    } else if (e.kind === 'end') {
      if (!open || e.pages !== 0 || e.reads !== 0) clean = false;
      open = false;
    } else {
      if (e.decision === 'allowed') clean = false;
      recordPolicyEvent(store, {
        workspaceId: ctx.workspaceId,
        agentRunId: ctx.agentRunId,
        ...(ctx.taskId !== undefined ? { taskId: ctx.taskId } : {}),
        role: ctx.role,
        kind: e.decision,
        action: `social: ${e.command}`,
        ...(e.site ? { site: e.site } : {}),
        ...(e.detail ? { detail: e.detail } : {}),
        ...(e.at ? { createdAt: e.at } : {}),
      });
    }
  }
  if (clean && starts > 0 && !open) markOwnerSession(store, ctx.agentRunId, false);
  renameSync(logPath, join(runDir, RECORDED_LOG_FILE));
}

// --- readiness ---------------------------------------------------------------------------------------------

/**
 * Why the owner's Chrome cannot be used, as a fixed status. Prompts and task records get only `SOCIAL_STATUS_TEXT`;
 * the server's own words (`detail`, which can hold the pairing code) go to the server log and the owner's warning.
 */
export type SocialStatus = 'off' | 'needs_claude' | 'not_connected' | 'needs_pairing' | 'needs_update' | 'owner_daemon_older' | 'server_unavailable';

export const SOCIAL_STATUS_TEXT: Readonly<Record<SocialStatus, string>> = {
  off: 'social browsing is off',
  needs_claude: 'social runs need Claude',
  not_connected: "owner's Chrome not connected",
  needs_pairing: 'needs pairing approval',
  needs_update: 'the Browser MCP extension needs an update',
  owner_daemon_older: "the owner's Browser MCP is older than BIF's",
  server_unavailable: 'the Browser MCP server could not be started',
};

/** Whether the owner's Chrome can be used now; if not, its status and the server's own words. */
export type SocialReadiness = { ready: true } | { ready: false; status: SocialStatus; detail: string };

/** Asks whether the owner's Chrome is connected; injectable for tests (`SupervisorDeps.socialReadiness`). */
export type SocialReadinessCheck = (signal?: AbortSignal) => Promise<SocialReadiness>;

/** How long the readiness check waits: the Browser MCP server waits up to 10 s for the extension, and npx may download first. */
const READINESS_TIMEOUT_MS = 60_000;

export type ReadinessOptions = {
  upstream?: Launch;
  timeoutMs?: number;
  /** The Browser MCP home (`BROWSER_MCP_HOME`, else `~/.browsermcp`): where the owner's daemon says what it runs. */
  home?: string;
};

/**
 * The status of an error answer of the Browser MCP server, by the first pattern (case-insensitive) its text matches;
 * `not_connected` otherwise. The readiness check reads its answers with it, and the proxy its runtime errors.
 */
const ERROR_STATUS_PATTERNS: ReadonlyArray<readonly [string, SocialStatus]> = [
  ['click allow', 'needs_pairing'],
  ['outdated|update the extension|newer than this server', 'needs_update'],
  ['disconnected|isn.t connected|not connected|paused', 'not_connected'],
];

function statusOf(detail: string): SocialStatus {
  return ERROR_STATUS_PATTERNS.find(([pattern]) => new RegExp(pattern, 'i').test(detail))?.[1] ?? 'not_connected';
}

const newer = (a: string, b: string): boolean => {
  const [x, y] = [a, b].map((v) => v.split(/[.-]/).slice(0, 3).map(Number));
  for (let i = 0; i < 3; i++) if ((x![i] ?? 0) !== (y![i] ?? 0)) return (x![i] ?? 0) > (y![i] ?? 0);
  return false;
};

/**
 * The version of the Browser MCP daemon the owner runs now, if one answers: its `daemon.json` names its port, and its
 * status says its version. BIF's pinned server would replace an older one, cutting off the owner's own sessions.
 */
async function ownerDaemonVersion(home: string, signal?: AbortSignal): Promise<string | undefined> {
  try {
    const info = JSON.parse(readFileSync(join(home, 'daemon.json'), 'utf8')) as { port?: unknown; pid?: unknown };
    if (typeof info.port !== 'number' || typeof info.pid !== 'number') return undefined;
    const timeout = AbortSignal.timeout(1000);
    const res = await fetch(`http://127.0.0.1:${info.port}/browsermcp/status`, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    const status = (await res.json()) as { product?: unknown; version?: unknown; pid?: unknown };
    // Only the daemon its file names counts (as Browser MCP itself checks): another program on that port is not it.
    if (status.product !== 'browsermcp' || status.pid !== info.pid) return undefined;
    return typeof status.version === 'string' ? status.version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether the Browser MCP extension is connected and paired: unless the owner's own daemon is older than the pinned
 * server (which would replace it), starts the Browser MCP server (`upstream`, in a process group of its own) and runs
 * `browser list`, a command that reads no page and claims no tab. Nothing of the answer is kept but its status and
 * words. The server's group is killed when the check ends however it ended; a signal already aborted starts nothing.
 */
export async function checkSocialReadiness(opts: ReadinessOptions = {}, signal?: AbortSignal): Promise<SocialReadiness> {
  const cancelled: SocialReadiness = { ready: false, status: 'server_unavailable', detail: 'the check was cancelled' };
  if (signal?.aborted) return cancelled;
  const home = opts.home ?? (process.env.BROWSER_MCP_HOME || join(homedir(), '.browsermcp'));
  const running = await ownerDaemonVersion(home, signal);
  if (running && newer(BROWSER_MCP_VERSION, running)) {
    return { ready: false, status: 'owner_daemon_older', detail: `the owner's Browser MCP daemon is ${running}; BIF uses ${BROWSER_MCP_VERSION} and would replace it` };
  }
  if (signal?.aborted) return cancelled;
  const upstream = opts.upstream ?? browserMcpLaunch();
  const timeoutMs = opts.timeoutMs ?? READINESS_TIMEOUT_MS;
  return new Promise<SocialReadiness>((resolve) => {
    const spawnedAt = Date.now();
    const child = spawn(upstream.cmd, upstream.args, {
      env: childEnv(upstream.cmd), stdio: ['pipe', 'pipe', 'ignore'], detached: process.platform !== 'win32', windowsHide: true,
      ...(upstream.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    });
    const startedAt = child.pid !== undefined ? startTimeOf(child.pid, spawnedAt) : undefined;
    let settled = false;
    const finish = (r: SocialReadiness) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      child.stdin.end();
      try {
        if (child.pid !== undefined) killTreeNow(child.pid, startedAt);
      } catch {
        // already gone
      }
      resolve(r);
    };
    const onAbort = () => finish(cancelled);
    const timer = setTimeout(() => finish({ ready: false, status: 'server_unavailable', detail: `the Browser MCP server did not answer within ${timeoutMs / 1000} s` }), timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', (e) => finish({ ready: false, status: 'server_unavailable', detail: `the Browser MCP server could not be started: ${e.message}` }));
    child.on('exit', () => finish({ ready: false, status: 'server_unavailable', detail: 'the Browser MCP server stopped before it answered' }));
    child.stdin.on('error', () => {});
    const send = (msg: object) => child.stdin.write(`${JSON.stringify(msg)}\n`);
    onJsonLines(child.stdout, (msg) => {
      const m = msg as { id?: unknown; result?: { isError?: boolean; content?: Array<{ type: string; text?: string }> }; error?: { message?: string } };
      if (m.id === 1) {
        send({ jsonrpc: '2.0', method: 'notifications/initialized' });
        send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'browser', arguments: { commands: 'browser list' } } });
      } else if (m.id === 2) {
        if (m.result && !m.result.isError) return finish({ ready: true });
        const detail = m.result?.content?.find((c) => c.type === 'text')?.text?.trim() || m.error?.message || 'the Browser MCP extension is not connected';
        finish({ ready: false, status: statusOf(detail), detail });
      }
    });
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'bif-social-readiness', version: '1' } } });
  });
}

/** Calls `onMessage` with each JSON message of a stream of newline-delimited JSON, split on `\n` only (as MCP writes it). */
function onJsonLines(stream: NodeJS.ReadableStream, onMessage: (msg: unknown) => void): void {
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    buffer += chunk;
    for (let nl = buffer.indexOf('\n'); nl >= 0; nl = buffer.indexOf('\n')) {
      const line = buffer.slice(0, nl).replace(/\r$/, '');
      buffer = buffer.slice(nl + 1);
      try {
        onMessage(JSON.parse(line));
      } catch {
        // not a message
      }
    }
  });
}

/**
 * The readiness checks of one server: concurrent callers share one check. A caller whose signal aborts stops waiting;
 * when the last caller has stopped waiting the check is cancelled, and the next caller starts a new one (an aborted
 * check is never joined). `close` (the supervisor's shutdown) cancels every check still running and waits for them to
 * end, their servers gone; `abort` cancels them without waiting (a forced exit).
 */
export class SocialReadinessProbe {
  private current: { promise: Promise<SocialReadiness>; controller: AbortController; waiters: number } | undefined;
  /** Every check not ended yet, a cancelled one included, so `close` waits for it. */
  private readonly running = new Set<{ promise: Promise<SocialReadiness>; controller: AbortController }>();
  private closed = false;

  constructor(private readonly check: SocialReadinessCheck = (signal) => checkSocialReadiness({}, signal)) {}

  ask(signal?: AbortSignal): Promise<SocialReadiness> {
    const cancelled: SocialReadiness = { ready: false, status: 'server_unavailable', detail: 'the check was cancelled' };
    if (this.closed) return Promise.resolve({ ready: false, status: 'server_unavailable', detail: 'the server is shutting down' });
    if (signal?.aborted) return Promise.resolve(cancelled);
    if (!this.current || this.current.controller.signal.aborted) {
      const controller = new AbortController();
      const entry = { controller, waiters: 0, promise: this.check(controller.signal) };
      entry.promise = entry.promise.finally(() => {
        this.running.delete(entry);
        if (this.current === entry) this.current = undefined;
      });
      this.running.add(entry);
      this.current = entry;
    }
    const c = this.current;
    c.waiters++;
    return new Promise<SocialReadiness>((resolve, reject) => {
      let done = false;
      const settle = (fn: () => void) => {
        if (done) return;
        done = true;
        c.waiters--;
        signal?.removeEventListener('abort', onAbort);
        fn();
      };
      const onAbort = () => {
        settle(() => resolve(cancelled));
        if (c.waiters === 0) {
          c.controller.abort();
          if (this.current === c) this.current = undefined;
        }
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      c.promise.then(
        (r) => settle(() => resolve(r)),
        (e: unknown) => settle(() => reject(e)),
      );
    });
  }

  /** Cancels every check still running, without waiting for them (a forced exit). */
  abort(): void {
    this.closed = true;
    for (const entry of this.running) entry.controller.abort();
  }

  /** Cancels every check still running and waits until they have ended. */
  async close(): Promise<void> {
    this.abort();
    await Promise.all([...this.running].map((entry) => entry.promise.catch(() => undefined)));
  }
}
