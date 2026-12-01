/**
 * Social runs in the supervisor (`RunOptions.social`): the social slot, taken before the browser and worker slots;
 * the readiness check after it; the `social` server on the run's command; the proxy's log recorded as policy events.
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultConfig, type BifConfig } from '../../src/core/config/schema.js';
import { EventBus } from '../../src/core/events.js';
import { ArtifactStore } from '../../src/core/evidence/artifacts.js';
import { runtimePaths } from '../../src/core/runtime/paths.js';
import { socialHeartbeatPath, socialLogPath, type SocialReadiness } from '../../src/core/harness/social/run.js';
import { runIsUploadExposed } from '../../src/core/knowledge/retrievalLog.js';
import { Supervisor, type RunOptions } from '../../src/core/harness/supervisor.js';
import { TokenRegistry } from '../../src/core/harness/tokens.js';
import { createToolHandlers } from '../../src/core/harness/tools/handlers.js';
import { listPolicyEvents } from '../../src/core/policy/policyEvents.js';
import { openStore, type Store } from '../../src/core/store/db.js';
import { createWorkspace } from '../../src/core/workspace/tree.js';

const FAKE_CLI = join(import.meta.dirname, '../fixtures/fake-cli.mjs');
const DONE = [JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok' })];

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

function setup(opts: { readiness?: SocialReadiness | (() => Promise<SocialReadiness>); config?: (c: BifConfig) => void; heartbeatMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bif-sup-social-'));
  const store = openStore(join(dir, 'bif.db'));
  opened.push(store);
  const config = structuredClone(defaultConfig);
  config.providers.claude.command = FAKE_CLI;
  config.limits.idleTimeoutMs = 3000;
  config.browser.social = { enabled: true };
  opts.config?.(config);
  const events = new EventBus();
  const tokens = new TokenRegistry(store);
  const handle = createToolHandlers({ store, artifacts: new ArtifactStore(store, dir), config, events });
  let asked = 0;
  const sup = new Supervisor({
    store, config, tokens, events, handle, dataDir: dir, mcpBaseUrl: 'http://127.0.0.1:4317', killGraceMs: 150,
    ...(opts.heartbeatMs ? { socialHeartbeatMs: opts.heartbeatMs } : {}),
    socialReadiness: async () => {
      asked++;
      return typeof opts.readiness === 'function' ? opts.readiness() : (opts.readiness ?? { ready: true });
    },
  });
  const ws = createWorkspace(store, { name: 'Acme', sector: 'cameras' });
  const ctx: RunOptions['ctx'] = { workspaceId: ws.id, role: 'worker', model: { provider: 'claude', model: 'sonnet' }, promptVersion: 'pv_1' };
  const runDir = (id: string) => join(dir, ws.id, 'runs', id);
  return { dir, store, sup, ctx, ws, runDir, asked: () => asked };
}

/** Fake runs that start by name and end when the test says so (as in supervisor.test.ts). */
function slotRuns(s: ReturnType<typeof setup>) {
  const started: string[] = [];
  const finish = new Map<string, () => void>();
  const run = (name: string, extra: Partial<RunOptions>) =>
    s.sup.run({
      ctx: s.ctx, prompt: 'p', systemPrompt: 's', needsBrowser: false, ...extra,
      fake: () => new Promise<void>((r) => {
        started.push(name);
        finish.set(name, r);
      }),
    });
  const until = async (cond: () => boolean) => {
    for (const end = Date.now() + 3000; !cond(); await new Promise((r) => setTimeout(r, 5))) {
      if (Date.now() > end) throw new Error(`timed out; started: ${started.join(', ')}`);
    }
  };
  const slots = s.sup as unknown as { workers: { inUse: number }; browsers: { inUse: number }; socials: { inUse: number; waiting: number } };
  return { started, finish, run, until, slots };
}

describe('social runs in the supervisor', () => {
  it('one social run at a time (maxRuns 1); one waiting for the social slot holds no browser or worker slot', async () => {
    const s = setup({ config: (c) => (c.limits.maxParallelWorkers = 2) });
    const { started, finish, run, until, slots } = slotRuns(s);
    const first = run('social1', { social: true, needsBrowser: true });
    await until(() => started.includes('social1'));
    const second = run('social2', { social: true, needsBrowser: true });
    await until(() => slots.socials.waiting === 1);
    // The waiting social run holds neither the browser slot nor a worker slot: an ordinary run starts meanwhile.
    expect(slots.workers.inUse).toBe(1);
    expect(slots.browsers.inUse).toBe(1);
    const plain = run('plain', {});
    await until(() => started.includes('plain'));
    expect(started).toEqual(['social1', 'plain']);
    finish.get('social1')!();
    expect((await first).socialUnavailable).toBeUndefined();
    await until(() => started.includes('social2'));
    for (const name of ['plain', 'social2']) finish.get(name)!();
    await Promise.all([plain, second]);
    expect(slots.socials.inUse).toBe(0);
  });

  it('maxRuns 2 lets two social runs read at once', async () => {
    const s = setup({ config: (c) => (c.browser.social = { enabled: true, maxRuns: 2 }) });
    const { started, finish, run, until } = slotRuns(s);
    const runs = [run('a', { social: true }), run('b', { social: true })];
    await until(() => started.length === 2);
    for (const name of ['a', 'b']) finish.get(name)!();
    await Promise.all(runs);
  });

  it("starts without the owner's Chrome when it is not connected: no social slot held; the prompt and outcome get a fixed status, never the server's words", async () => {
    const s = setup({ readiness: { ready: false, status: 'needs_pairing', detail: "Click Allow in the Browser MCP extension's popup. The code is 482 913" } });
    const { started, finish, run, until, slots } = slotRuns(s);
    const a = run('a', { social: true });
    const b = run('b', { social: true });
    // Neither holds the social slot, so both start although maxRuns is 1.
    await until(() => started.length === 2);
    expect(slots.socials.inUse).toBe(0);
    finish.get('a')!();
    finish.get('b')!();
    const outcome = await a;
    await b;
    expect(outcome.socialUnavailable).toBe('needs pairing approval');
    const prompt = readFileSync(join(s.runDir(outcome.agentRunId), 'prompt.md'), 'utf8');
    expect(prompt).toContain("## Social browsing unavailable\nThe owner's Chrome is not connected (needs pairing approval)");
    expect(prompt).toContain('record the social part as not covered');
    expect(prompt).not.toContain('482 913');
    // A run that never had the owner's session is not private for it.
    expect(runIsUploadExposed(s.store, outcome.agentRunId)).toBe(false);
  });

  it('asks whether the Chrome is connected only once the run holds every slot, right before it starts', async () => {
    const s = setup({ config: (c) => (c.limits.maxParallelWorkers = 1) });
    const { started, finish, run, until, slots } = slotRuns(s);
    const plain = run('plain', {});
    await until(() => started.includes('plain'));
    const social = run('social', { social: true });
    await until(() => slots.socials.inUse === 1);
    await new Promise((r) => setTimeout(r, 50));
    expect(s.asked()).toBe(0);
    finish.get('plain')!();
    await until(() => started.includes('social'));
    expect(s.asked()).toBe(1);
    finish.get('social')!();
    await Promise.all([plain, social]);
  });

  it('a shutdown during the readiness check starts nothing and says nothing of the Chrome (gemini)', async () => {
    let answer: (r: SocialReadiness) => void = () => {};
    const s = setup({ readiness: () => new Promise((r) => (answer = r)) });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let started = false;
    const running = s.sup.run({ ctx: s.ctx, prompt: 'p', systemPrompt: 's', needsBrowser: false, social: true, fake: async () => void (started = true) });
    for (const end = Date.now() + 3000; s.asked() === 0; await new Promise((r) => setTimeout(r, 5))) if (Date.now() > end) throw new Error('never asked');
    const stopping = s.sup.stopRuns();
    answer({ ready: false, status: 'not_connected', detail: 'gone' });
    await stopping;
    const settled = await Promise.race([running.then(() => 'settled', () => 'settled'), new Promise((r) => setTimeout(() => r('pending'), 200))]);
    expect(settled).toBe('pending');
    expect(started).toBe(false);
    expect(warn.mock.calls.flat().join(' ')).not.toContain("owner's Chrome");
    warn.mockRestore();
  });

  it('a run cancelled during the readiness check rejects and starts nothing (gemini)', async () => {
    const s = setup({ readiness: () => new Promise((r) => setTimeout(() => r({ ready: false, status: 'not_connected', detail: 'gone' }), 300)) });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ac = new AbortController();
    let started = false;
    const running = s.sup.run({ ctx: s.ctx, prompt: 'p', systemPrompt: 's', needsBrowser: false, social: true, signal: ac.signal, fake: async () => void (started = true) });
    for (const end = Date.now() + 3000; s.asked() === 0; await new Promise((r) => setTimeout(r, 5))) if (Date.now() > end) throw new Error('never asked');
    ac.abort();
    await expect(running).rejects.toThrow(/cancel|abort/i);
    expect(started).toBe(false);
    expect(warn.mock.calls.flat().join(' ')).not.toContain("owner's Chrome");
    warn.mockRestore();
  });

  it('gives the social slot back when the readiness check itself fails', async () => {
    const s = setup({
      readiness: async () => {
        throw new Error('probe crashed');
      },
    });
    await expect(s.sup.run({ ctx: s.ctx, prompt: 'p', systemPrompt: 's', needsBrowser: false, social: true, fake: async () => {} })).rejects.toThrow('probe crashed');
    expect((s.sup as unknown as { socials: { inUse: number } }).socials.inUse).toBe(0);
  });

  it('treats social browsing switched off as unavailable, without asking for the extension', async () => {
    const s = setup({ config: (c) => (c.browser.social = { enabled: false }) });
    const res = await s.sup.run({ ctx: s.ctx, prompt: 'p', systemPrompt: 's', needsBrowser: false, social: true, fake: async () => {} });
    expect(res.socialUnavailable).toBe('social browsing is off');
    expect(s.asked()).toBe(0);
  });

  it.each(['codex', 'opencode'] as const)('never gives the owner\'s Chrome to a %s run: it starts without it (needs Claude)', async (provider) => {
    const s = setup({ config: (c) => (c.providers[provider] = { enabled: true, command: FAKE_CLI, models: ['m'] }) });
    const res = await s.sup.run({ ctx: { ...s.ctx, model: { provider, model: 'm' } }, prompt: JSON.stringify({ lines: [] }), systemPrompt: 's', needsBrowser: false, social: true });
    expect(res.socialUnavailable).toBe('social runs need Claude');
    expect(s.asked()).toBe(0);
    expect(existsSync(join(s.runDir(res.agentRunId), 'social-proxy.json'))).toBe(false);
  });

  it('gives a social Claude run the `social` server, locked down (no shell, writes or sub-agents), private from the start, its log recorded', async () => {
    const s = setup();
    const running = s.sup.run({
      // needsBrowser: a social run still gets no research browser (a page's script there could reach Browser MCP).
      ctx: s.ctx, prompt: JSON.stringify({ lines: DONE, delayMs: 400 }), systemPrompt: 's', needsBrowser: true, social: true,
    });
    // While the CLI runs, the proxy logs what it judged (here written for it).
    const runs = () => s.store.agentRuns.list({ workspaceId: s.ws.id });
    for (const end = Date.now() + 3000; !runs().length || !existsSync(s.runDir(runs()[0]!.id)); await new Promise((r) => setTimeout(r, 5))) {
      if (Date.now() > end) throw new Error('the run never started');
    }
    const id = runs()[0]!.id;
    expect(runIsUploadExposed(s.store, id)).toBe(true);
    const runDir = s.runDir(id);
    writeFileSync(
      socialLogPath(runDir),
      [
        { at: new Date().toISOString(), decision: 'allowed', command: 'goto', site: 'www.reddit.com' },
        { at: new Date().toISOString(), decision: 'blocked', command: 'click', detail: 'click is refused' },
      ].map((l) => JSON.stringify(l)).join('\n'),
    );
    const res = await running;
    expect(res.status).toBe('done');
    const mcp = JSON.parse(readFileSync(join(runDir, 'cwd', '.bif-mcp.json'), 'utf8')) as { mcpServers: Record<string, { command?: string; args?: string[] }> };
    expect(Object.keys(mcp.mcpServers)).toEqual(['bif', 'social']);
    expect(mcp.mcpServers.social).toMatchObject({ command: process.execPath, args: [runtimePaths().resources.socialProxy, join(runDir, 'social-proxy.json')] });
    const argv = JSON.parse(readFileSync(join(runDir, 'cwd', 'argv.json'), 'utf8')) as string[];
    expect(argv[argv.indexOf('--tools') + 1]).toBe('ToolSearch');
    expect(listPolicyEvents(s.store, { workspaceId: s.ws.id }).map((e) => [e.kind, e.action])).toEqual([['allowed', 'social: goto'], ['blocked', 'social: click']]);
    expect(runIsUploadExposed(s.store, res.agentRunId)).toBe(true);
  });

  it("keeps a paced call from tripping the idle watchdog while the proxy's heartbeat is fresh", async () => {
    const s = setup({ config: (c) => (c.limits.idleTimeoutMs = 400), heartbeatMs: 50 });
    const running = s.sup.run({ ctx: s.ctx, prompt: JSON.stringify({ lines: DONE, delayMs: 1200 }), systemPrompt: 's', needsBrowser: false, social: true });
    const runs = () => s.store.agentRuns.list({ workspaceId: s.ws.id });
    for (const end = Date.now() + 3000; !runs().length || !existsSync(s.runDir(runs()[0]!.id)); await new Promise((r) => setTimeout(r, 5))) {
      if (Date.now() > end) throw new Error('the run never started');
    }
    const beat = setInterval(() => writeFileSync(socialHeartbeatPath(s.runDir(runs()[0]!.id)), String(Date.now())), 100);
    try {
      expect((await running).status).toBe('done');
    } finally {
      clearInterval(beat);
    }
  });

  it('never gives a run that is not social the `social` server; while social browsing is on, it may not fetch the social sites', async () => {
    const s = setup();
    const res = await s.sup.run({ ctx: s.ctx, prompt: JSON.stringify({ lines: DONE }), systemPrompt: 's', needsBrowser: false });
    const mcp = JSON.parse(readFileSync(join(s.runDir(res.agentRunId), 'cwd', '.bif-mcp.json'), 'utf8')) as { mcpServers: Record<string, unknown> };
    expect(Object.keys(mcp.mcpServers)).toEqual(['bif']);
    const argv = JSON.parse(readFileSync(join(s.runDir(res.agentRunId), 'cwd', 'argv.json'), 'utf8')) as string[];
    const denied = argv[argv.indexOf('--disallowedTools') + 1]!.split(',');
    expect(denied).toContain('WebFetch(domain:*.facebook.com)');
    expect(denied).not.toContain('Bash');
    expect(s.asked()).toBe(0);
  });
});
