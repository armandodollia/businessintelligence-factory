import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultConfig } from '../../../src/core/config/schema.js';
import {
  checkSocialReadiness, finishSocialRun, socialHeartbeatPath, socialLogPath, socialServer, SocialReadinessProbe, type SocialReadiness,
} from '../../../src/core/harness/social/run.js';
import { socialSettings } from '../../../src/core/harness/social/settings.js';
import { runIsUploadExposed } from '../../../src/core/knowledge/retrievalLog.js';
import { listPolicyEvents } from '../../../src/core/policy/policyEvents.js';
import { runtimePaths } from '../../../src/core/runtime/paths.js';
import { openStore, type Store } from '../../../src/core/store/db.js';
import { createWorkspace } from '../../../src/core/workspace/tree.js';

const FAKE_UPSTREAM = join(import.meta.dirname, '../../fixtures/fake-browser-mcp.mjs');

const opened: Store[] = [];
const servers: Server[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
  for (const s of servers.splice(0)) s.close();
});

const tempDir = () => mkdtempSync(join(tmpdir(), 'bif-social-run-'));
/** A Browser MCP home with no daemon running. */
const noDaemon = () => tempDir();
const fake = (calls: string, mode?: string) => ({ cmd: process.execPath, args: [FAKE_UPSTREAM, calls, ...(mode ? [mode] : [])] });

describe('social readiness (Browser MCP extension connected)', () => {
  it('is ready when the Browser MCP server answers `browser list`', async () => {
    const calls = join(tempDir(), 'calls.jsonl');
    expect(await checkSocialReadiness({ upstream: fake(calls), home: noDaemon() })).toEqual({ ready: true });
    expect(readFileSync(calls, 'utf8')).toContain('"commands":"browser list"');
  });

  it.each([
    ['not-connected', 'not_connected', "The Browser MCP extension isn't connected. Open Chrome with the extension"],
    ['pairing', 'needs_pairing', "Click Allow in the Browser MCP extension's popup. The code is 482 913"],
  ])('%s: a fixed status, with the server\'s own words kept apart as the detail', async (mode, status, detail) => {
    expect(await checkSocialReadiness({ upstream: fake(join(tempDir(), 'c.jsonl'), mode), home: noDaemon() })).toEqual({ ready: false, status, detail });
  });

  it('is not ready when the Browser MCP server cannot be started, does not answer in time, or the check is cancelled', async () => {
    const missing = await checkSocialReadiness({ upstream: { cmd: join(tempDir(), 'no-such-program'), args: [] }, home: noDaemon() });
    expect(missing).toMatchObject({ ready: false, status: 'server_unavailable', detail: expect.stringMatching(/could not be started/) });
    const silent = { cmd: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] };
    expect(await checkSocialReadiness({ upstream: silent, timeoutMs: 300, home: noDaemon() })).toEqual({
      ready: false, status: 'server_unavailable', detail: 'the Browser MCP server did not answer within 0.3 s',
    });
    const ac = new AbortController();
    const started = Date.now();
    const cancelled = checkSocialReadiness({ upstream: silent, timeoutMs: 30_000, home: noDaemon() }, ac.signal);
    setTimeout(() => ac.abort(), 100);
    expect(await cancelled).toEqual({ ready: false, status: 'server_unavailable', detail: 'the check was cancelled' });
    expect(Date.now() - started).toBeLessThan(5000);
  });

  /** A Browser MCP home whose daemon (an HTTP status answer) runs `version`. */
  async function daemonHome(version: string): Promise<string> {
    const home = tempDir();
    const server = createServer((_req, res) => res.end(JSON.stringify({ product: 'browsermcp', version, pid: 1 })));
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    writeFileSync(join(home, 'daemon.json'), JSON.stringify({ port: (server.address() as AddressInfo).port, pid: 1, version, token: 'x' }));
    return home;
  }

  it.skipIf(process.platform === 'win32')('kills the whole process group of the server it started when the check ends (gemini)', async () => {
    const pidFile = join(tempDir(), 'grandchild.pid');
    const script = `const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); setInterval(() => {}, 1000);`;
    const result = await checkSocialReadiness({ upstream: { cmd: process.execPath, args: ['-e', script] }, timeoutMs: 500, home: noDaemon() });
    expect(result).toMatchObject({ ready: false, status: 'server_unavailable' });
    const pid = Number(readFileSync(pidFile, 'utf8'));
    await new Promise((r) => setTimeout(r, 200));
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it('starts nothing when its signal is already aborted (gemini)', async () => {
    const marker = join(tempDir(), 'started');
    const ac = new AbortController();
    ac.abort();
    const writes = { cmd: process.execPath, args: ['-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, '1')`] };
    expect(await checkSocialReadiness({ upstream: writes, home: noDaemon() }, ac.signal)).toEqual({ ready: false, status: 'server_unavailable', detail: 'the check was cancelled' });
    await new Promise((r) => setTimeout(r, 200));
    expect(existsSync(marker)).toBe(false);
  });

  it('counts a daemon only when daemon.json names its pid as a number', async () => {
    const calls = join(tempDir(), 'calls.jsonl');
    const home = await daemonHome('2.4.0');
    const info = JSON.parse(readFileSync(join(home, 'daemon.json'), 'utf8')) as Record<string, unknown>;
    writeFileSync(join(home, 'daemon.json'), JSON.stringify({ ...info, pid: '1' }));
    expect(await checkSocialReadiness({ upstream: fake(calls), home })).toEqual({ ready: true });
  });

  it("counts only the daemon its file names: another program answering on that port is not the owner's daemon (gemini)", async () => {
    const calls = join(tempDir(), 'calls.jsonl');
    const home = await daemonHome('2.4.0');
    const info = JSON.parse(readFileSync(join(home, 'daemon.json'), 'utf8')) as Record<string, unknown>;
    writeFileSync(join(home, 'daemon.json'), JSON.stringify({ ...info, pid: 999_999 }));
    expect(await checkSocialReadiness({ upstream: fake(calls), home })).toEqual({ ready: true });
  });

  it("never starts BIF's server while the owner runs an older daemon it would replace; a newer or equal one is used", async () => {
    const calls = join(tempDir(), 'calls.jsonl');
    expect(await checkSocialReadiness({ upstream: fake(calls), home: await daemonHome('2.4.0') })).toEqual({
      ready: false, status: 'owner_daemon_older', detail: "the owner's Browser MCP daemon is 2.4.0; BIF uses 2.5.0 and would replace it",
    });
    expect(existsSync(calls)).toBe(false);
    expect(await checkSocialReadiness({ upstream: fake(calls), home: await daemonHome('2.6.1') })).toEqual({ ready: true });
    expect(await checkSocialReadiness({ upstream: fake(calls), home: await daemonHome('2.5.0') })).toEqual({ ready: true });
  });
});

describe('the shared readiness probe', () => {
  /** A probe over a check the test answers; `signals` are the signals each check got. */
  function controlled() {
    let checks = 0;
    let answer: (r: SocialReadiness) => void = () => {};
    const signals: AbortSignal[] = [];
    const probe = new SocialReadinessProbe((signal) => {
      checks++;
      if (signal) signals.push(signal);
      return new Promise((r) => {
        answer = r;
        signal?.addEventListener('abort', () => r({ ready: false, status: 'server_unavailable', detail: 'the check was cancelled' }));
      });
    });
    return { probe, signals, checks: () => checks, answer: (r: SocialReadiness) => answer(r) };
  }

  it('runs one check for concurrent callers; a caller that stops waiting leaves the check to the others', async () => {
    const c = controlled();
    const a = c.probe.ask();
    const ac = new AbortController();
    const b = c.probe.ask(ac.signal);
    ac.abort();
    expect(await b).toMatchObject({ ready: false, status: 'server_unavailable' });
    expect(c.signals[0]!.aborted).toBe(false);
    c.answer({ ready: true });
    expect(await a).toEqual({ ready: true });
    expect(c.checks()).toBe(1);
  });

  it('cancels the check when its last caller stops waiting (gemini)', async () => {
    const c = controlled();
    const one = new AbortController();
    const two = new AbortController();
    const asks = [c.probe.ask(one.signal), c.probe.ask(two.signal)];
    one.abort();
    expect(c.signals[0]!.aborted).toBe(false);
    two.abort();
    expect(c.signals[0]!.aborted).toBe(true);
    await Promise.all(asks);
  });

  it('answers a caller whose signal is already aborted at once, starting no check (gemini)', async () => {
    const c = controlled();
    const ac = new AbortController();
    ac.abort();
    expect(await c.probe.ask(ac.signal)).toMatchObject({ ready: false, detail: 'the check was cancelled' });
    expect(c.checks()).toBe(0);
  });

  it('never joins a cancelled check: after its last caller stopped waiting, the next caller starts a new one (gemini)', async () => {
    const c = controlled();
    const ac = new AbortController();
    const first = c.probe.ask(ac.signal);
    ac.abort();
    await first;
    const second = c.probe.ask();
    expect(c.checks()).toBe(2);
    c.answer({ ready: true });
    expect(await second).toEqual({ ready: true });
  });

  it('close waits for a check that was cancelled but has not ended yet (opus)', async () => {
    let ended = false;
    const probe = new SocialReadinessProbe(
      (signal) =>
        new Promise((r) =>
          signal?.addEventListener('abort', () =>
            setTimeout(() => {
              ended = true;
              r({ ready: false, status: 'server_unavailable', detail: 'stopped' });
            }, 80),
          ),
        ),
    );
    const ac = new AbortController();
    const asked = probe.ask(ac.signal);
    ac.abort();
    await asked;
    await probe.close();
    expect(ended).toBe(true);
  });

  it('close cancels the check in flight and waits until it has ended; later asks are refused', async () => {
    let ended = false;
    const probe = new SocialReadinessProbe(
      (signal) =>
        new Promise((r) =>
          signal?.addEventListener('abort', () =>
            setTimeout(() => {
              ended = true;
              r({ ready: false, status: 'server_unavailable', detail: 'stopped' });
            }, 50),
          ),
        ),
    );
    const asked = probe.ask();
    await probe.close();
    expect(ended).toBe(true);
    expect(await asked).toMatchObject({ ready: false });
    expect(await probe.ask()).toMatchObject({ ready: false, detail: 'the server is shutting down' });
  });
});

describe('the social server of a run', () => {
  it("is the proxy run by the server's own program, with the sites, pacing, upstream, log and heartbeat in its config", () => {
    const runDir = tempDir();
    const settings = { ...socialSettings(defaultConfig), sites: ['reddit.com'], minActionDelayMs: 1, maxActionDelayMs: 2, maxPagesPerMinute: 4 };
    const social = socialServer(settings, runDir, { cmd: 'cmd.exe', args: ['/d', '/s', '/c', '"npx"'], windowsVerbatimArguments: true });
    const entry = social.server as { command: string; args: string[] };
    expect(entry.command).toBe(process.execPath);
    expect(entry.args[0]).toBe(runtimePaths().resources.socialProxy);
    expect(JSON.parse(social.files[0]!.content)).toEqual({
      upstream: { command: 'cmd.exe', args: ['/d', '/s', '/c', '"npx"'], windowsVerbatimArguments: true },
      sites: ['reddit.com'], minActionDelayMs: 1, maxActionDelayMs: 2, maxPagesPerMinute: 4,
      logPath: socialLogPath(runDir), heartbeatPath: socialHeartbeatPath(runDir),
      errorStatuses: [
        { pattern: 'click allow', text: 'needs pairing approval' },
        { pattern: expect.any(String), text: 'the Browser MCP extension needs an update' },
        { pattern: expect.any(String), text: "owner's Chrome not connected" },
      ],
    });
  });
});

describe('finishing a social run', () => {
  function world() {
    const dir = tempDir();
    const store = openStore(join(dir, 'bif.db'));
    opened.push(store);
    const ws = createWorkspace(store, { name: 'Acme', sector: 'cameras' });
    store.agentRuns.insert({
      id: 'arun_1', workspaceId: ws.id, taskId: 'tsk_1', role: 'worker', model: { provider: 'claude', model: 'sonnet' }, promptVersion: 'v1',
      status: 'running', token: 'tok', startedAt: new Date().toISOString(),
    } as never);
    store.db.prepare('UPDATE agent_runs SET owner_session = 1 WHERE id = ?').run('arun_1');
    const ctx = { agentRunId: 'arun_1', workspaceId: ws.id, taskId: 'tsk_1', role: 'worker' as const };
    return { dir, store, ws, ctx };
  }

  it('records each logged command as a policy event, skips what is not a log entry, and records it only once', () => {
    const w = world();
    writeFileSync(
      socialLogPath(w.dir),
      [
        JSON.stringify({ at: '2026-12-01T10:00:00.000Z', decision: 'allowed', command: 'goto', site: 'www.reddit.com', detail: 'after a 5000 ms pause' }),
        JSON.stringify({ at: '2026-12-01T10:00:05.000Z', decision: 'paused', command: 'open', detail: 'page budget (3 pages a minute): waited 400 ms' }),
        JSON.stringify({ at: '2026-12-01T10:00:09.000Z', decision: 'blocked', command: 'click', detail: 'click is refused' }),
        'null', '5', '"text"', '{"decision":"exploded"}', '{not json',
      ].join('\n'),
    );
    finishSocialRun(w.store, w.ctx, w.dir);
    finishSocialRun(w.store, w.ctx, w.dir);
    expect(listPolicyEvents(w.store, { workspaceId: w.ws.id }).map((e) => [e.kind, e.action, e.site ?? null])).toEqual([
      ['allowed', 'social: goto', 'www.reddit.com'], ['paused', 'social: open', null], ['blocked', 'social: click', null],
    ]);
    expect(runIsUploadExposed(w.store, 'arun_1')).toBe(true);
  });

  it("keeps the owner's session set when the log is not whole: a line that is not an entry may have let something through (sol)", () => {
    const w = world();
    writeFileSync(socialLogPath(w.dir), `${JSON.stringify({ at: '2026-12-01T10:00:09.000Z', decision: 'blocked', command: 'goto', site: 'example.com' })}\n{"at":"2026-12-01T10:00:10.0`);
    finishSocialRun(w.store, w.ctx, w.dir);
    expect(runIsUploadExposed(w.store, 'arun_1')).toBe(true);
  });

  it("keeps the owner's session set when anything at all was let through, a read too", () => {
    const w = world();
    writeFileSync(socialLogPath(w.dir), `${JSON.stringify({ at: '2026-12-01T10:00:09.000Z', decision: 'allowed', command: 'snapshot', site: 'www.reddit.com' })}\n`);
    finishSocialRun(w.store, w.ctx, w.dir);
    expect(runIsUploadExposed(w.store, 'arun_1')).toBe(true);
  });

  /** A log of the given entries, one per line. */
  const writeLog = (dir: string, entries: object[]) => writeFileSync(socialLogPath(dir), entries.map((e) => `${JSON.stringify(e)}\n`).join(''));
  const START = { at: '2026-12-01T10:00:00.000Z', decision: 'start', command: 'proxy' };
  const END_CLEAN = { at: '2026-12-01T10:01:00.000Z', decision: 'end', command: 'proxy', pages: 0, reads: 0 };
  const BLOCKED = { at: '2026-12-01T10:00:09.000Z', decision: 'blocked', command: 'goto', site: 'example.com', detail: 'not_social_site' };

  it("clears the owner's session only on the proxy's affirmative record: every run of it started and ended cleanly with nothing served", () => {
    const w = world();
    writeLog(w.dir, [START, BLOCKED, END_CLEAN, START, END_CLEAN]);
    expect(runIsUploadExposed(w.store, 'arun_1')).toBe(true);
    finishSocialRun(w.store, w.ctx, w.dir);
    expect(runIsUploadExposed(w.store, 'arun_1')).toBe(false);
  });

  it.each([
    ['a whole-line prefix with no end entry (sol)', [START, BLOCKED]],
    ['an attempt that never ended cleanly', [START, BLOCKED, END_CLEAN, START]],
    ['an end that served a page', [START, { ...END_CLEAN, pages: 1 }]],
    ['an end that served a read', [START, { ...END_CLEAN, reads: 2 }]],
    ['no start entry at all', [BLOCKED]],
    ['an end before its start (gemini)', [END_CLEAN, START, END_CLEAN]],
    ['two runs of the proxy at once (gemini)', [START, START, END_CLEAN, END_CLEAN]],
  ])("keeps the owner's session set for %s", (_name, entries) => {
    const w = world();
    writeLog(w.dir, entries);
    finishSocialRun(w.store, w.ctx, w.dir);
    expect(runIsUploadExposed(w.store, 'arun_1')).toBe(true);
  });

  it('leaves a run without a log as it is', () => {
    const w = world();
    finishSocialRun(w.store, w.ctx, w.dir);
    expect(listPolicyEvents(w.store, { workspaceId: w.ws.id })).toEqual([]);
    expect(runIsUploadExposed(w.store, 'arun_1')).toBe(true);
  });
});
