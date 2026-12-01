/**
 * The social pacing proxy (`harness/social/proxy.mjs`), run as an agent CLI runs it: started from the `social` server
 * entry `socialServer` builds, over stdio, in front of a fake Browser MCP server (`fixtures/fake-browser-mcp.mjs`) that
 * decodes every line with the daemon's own parser (`fixtures/browsermcp-parser.mjs`, from @browsermcp/mcp@2.5.0), so
 * the tests see what the real daemon would open.
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, describe, expect, it } from 'vitest';
import { socialHeartbeatPath, socialLogPath, socialServer } from '../../../src/core/harness/social/run.js';
import type { SocialSettings } from '../../../src/core/harness/social/settings.js';
// @ts-expect-error a plain JavaScript fixture (the daemon's parser), without types
import { normalizeUrl, parseCommands, tokenize } from '../../fixtures/browsermcp-parser.mjs';

const FAKE_UPSTREAM = join(import.meta.dirname, '../../fixtures/fake-browser-mcp.mjs');

const SETTINGS: SocialSettings = {
  enabled: true, sites: ['reddit.com', 'facebook.com'], minActionDelayMs: 0, maxActionDelayMs: 0, maxPagesPerMinute: 30, maxRuns: 1,
};

type Answer = { isError?: boolean; content: Array<{ type: string; text?: string }> };
type UpstreamCall = { at: number; commands: string; lines: Array<{ name: string; args: string[]; url?: string }>; runAsNode: string | null };
type Logged = { at: string; decision: string; command: string; site?: string; detail?: string };

const clients: Client[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close();
});

const lines = <T>(path: string): T[] => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as T) : []);

/** A proxy in front of the fake upstream. `sent()`: what the upstream decoded, line by line; `log()`: the proxy's log. */
/** The proxy's process, from the client's transport (to stop it as the CLI does). */
const transports = new WeakMap<Client, StdioClientTransport>();

async function proxy(
  settings: Partial<SocialSettings> = {},
  opts: { seedLog?: Logged[]; env?: Record<string, string>; mode?: string; configPatch?: Record<string, unknown> } = {},
) {
  const runDir = mkdtempSync(join(tmpdir(), 'bif-social-proxy-'));
  const callLog = join(runDir, 'upstream-calls.jsonl');
  if (opts.seedLog) writeFileSync(socialLogPath(runDir), opts.seedLog.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const social = socialServer({ ...SETTINGS, ...settings }, runDir, { cmd: process.execPath, args: [FAKE_UPSTREAM, callLog, ...(opts.mode ? [opts.mode] : [])] });
  for (const f of social.files) writeFileSync(f.path, JSON.stringify({ ...(JSON.parse(f.content) as object), ...opts.configPatch }));
  const entry = social.server as { command: string; args: string[] };
  const client = new Client({ name: 'test', version: '1' });
  clients.push(client);
  const transport = new StdioClientTransport({ command: entry.command, args: entry.args, stderr: 'ignore', env: { ...getDefaultEnvironment(), ...opts.env } });
  transports.set(client, transport);
  await client.connect(transport);
  return {
    runDir,
    browse: async (commands: string | string[], timeout?: number) =>
      (await client.callTool({ name: 'browser', arguments: { commands } }, undefined, timeout ? { timeout } : undefined)) as Answer,
    calls: () => lines<UpstreamCall>(callLog),
    sent: () => lines<UpstreamCall>(callLog).flatMap((c) => c.lines),
    /** The judged commands of the log (without the proxy's `start` and `end` entries). */
    log: () => lines<Logged>(socialLogPath(runDir)).filter((l) => l.decision !== 'start' && l.decision !== 'end'),
    rawLog: () => lines<Logged>(socialLogPath(runDir)),
    client,
  };
}

const textOf = (a: Answer) => a.content.map((c) => c.text ?? '').join('\n');
const names = (sent: Array<{ name: string; args: string[] }>) => sent.map((l) => [l.name, ...l.args].join(' '));
/** What the browser was asked to do, without the proxy's own `get url` checks. */
const acts = (sent: Array<{ name: string; args: string[] }>) => names(sent).filter((l) => l !== 'get url' && !l.startsWith('tab select '));
/** The browser's commands that do something to a page: its own tab's opening, checks and selections left out. */
const pageActs = (sent: Array<{ name: string; args: string[] }>) => acts(sent).filter((l) => l !== 'tab new');
/** The calls that ran one of the agent's lines (not the proxy's own `get url` checks or the opening of its tab). */
const lineCalls = (calls: UpstreamCall[]) => calls.filter((c) => !/\nget url$/.test(c.commands) && c.commands !== 'tab new');

describe('the social proxy decodes addresses as the daemon does (S1)', () => {
  it.each([
    ['goto "https://www.reddit.com@mail.google.com/mail"', 'user name'],
    ["goto 'https://www.reddit.com@mail.google.com/mail'", 'user name'],
    ['goto https://www.reddit.com@mail.google.com/mail', 'user name'],
    ['goto "https://user:pw@www.reddit.com/"', 'user name'],
    ['goto "https:\\/\\/mail.google.com"', 'backslash'],
    ['goto "https://www.reddit.com\\@mail.google.com"', 'backslash'],
    ['goto https://mail.google.com#.reddit.com', 'mail.google.com is not a social site'],
    ['goto https://reddit.com.evil.io/r/x', 'reddit.com.evil.io is not a social site'],
    ['goto https://notreddit.com', 'notreddit.com is not a social site'],
    ['goto javascript:alert(1)', 'only http and https'],
    ['goto file:///etc/passwd', 'only http and https'],
    ['goto https://www.reddit.com/ https://mail.google.com', 'goto takes one address'],
  ])('refuses %s before anything runs', async (line, why) => {
    const p = await proxy();
    const answer = await p.browse(`snapshot\n${line}`);
    expect(answer.isError).toBe(true);
    expect(textOf(answer)).toMatch(/^Nothing was run\./);
    expect(textOf(answer)).toContain(why);
    expect(p.calls()).toEqual([]);
    expect(p.log()).toEqual([expect.objectContaining({ decision: 'blocked', command: 'goto' })]);
  });

  it.each([
    'goto "https://www.reddit.com/r/a b(c)\'d[e]{f}`g"',
    "goto 'https://old.reddit.com/r/M43?q=\"x\"'",
    'goto www.reddit.com/r/M43',
    'goto HTTPS://WWW.REDDIT.COM/r/M43',
  ])('sends %s as one plain word the daemon decodes to a reddit.com page', async (line) => {
    const p = await proxy();
    expect((await p.browse(line)).isError).toBeFalsy();
    const call = p.calls().find((c) => c.lines.some((l) => l.name === 'goto'))!;
    // The line the daemon got, read by its own parser: two words, the second unquoted, opening the checked host.
    const cmd = (parseCommands(call.commands) as Array<{ source: string }>).find((c) => c.source.startsWith('goto'))!;
    const tokens = tokenize(cmd.source) as Array<{ text: string; quoted: boolean }>;
    expect(tokens.map((t) => t.quoted)).toEqual([false, false]);
    expect(new URL(normalizeUrl(tokens[1]!.text)).hostname).toMatch(/(^|\.)reddit\.com$/);
    expect(call.lines.find((l) => l.name === 'goto')!.url).toBe(tokens[1]!.text);
  });

  it('reads an array of command lines as the daemon does, one line per entry (never joined with commas)', async () => {
    const p = await proxy();
    expect((await p.browse(['goto reddit.com/r/a', 'scroll down'])).isError).toBeFalsy();
    expect(pageActs(p.sent())).toEqual(['goto https://reddit.com/r/a', 'scroll down']);
  });
});

describe('no click or key reaches the page; links are followed by goto (S2)', () => {
  it.each([
    ['click e8', 'clicks are never sent'],
    ['click getByText(\'Like\')', 'clicks are never sent'],
    ['press PageDown', 'key presses are never sent'],
    ['press Enter', 'key presses are never sent'],
    ['hover e8', 'pointer input'],
    ['drag e1 e2', 'pointer input'],
    ['fill e12 "great camera"', 'types into the page'],
    ['type "hello"', 'types into the page'],
    ['select e4 "public"', 'form field'],
    ['check e5', 'form field'],
    ['upload e3 ~/secret.txt', 'uploads files'],
    ['dialog accept', 'dialog'],
    ['download https://reddit.com/x.zip', 'writes files'],
    ['pdf page.pdf', 'writes files'],
    ['eval "() => document.cookie"', 'runs code'],
    ['cdp Runtime.evaluate', 'raw browser commands'],
    ['requests --filter api', 'network traffic'],
    ['reload', 'reloading is not reading'],
    ['find "Quentin"', "owner's own areas"],
    ['tab list', 'only `tab close`'],
    ['tab new https://reddit.com', 'only `tab close`'],
    ['browser list', "owner's other browsers"],
    ['help', "tool's description"],
    ['screenshot', 'use `snapshot`'],
    ['screenshot e7', 'use `snapshot`'],
    ['screenshot --path ~/shot.png', 'use `snapshot`'],
    ['get text e6', 'get takes url only'],
    ['get title', 'get takes url only'],
    ['scroll down --in e6', 'scroll takes'],
    ['frobnicate', 'not a command of this tool'],
  ])('refuses %s', async (line, why) => {
    const p = await proxy();
    const answer = await p.browse(`goto reddit.com\n${line}`);
    expect(answer.isError).toBe(true);
    expect(textOf(answer)).toContain(why);
    expect(p.calls()).toEqual([]);
  });

  it('open <ref> sends goto to the link of the last snapshot; nothing else of the page is ever clicked', async () => {
    const p = await proxy();
    expect((await p.browse('goto https://www.reddit.com/r/M43/comments/1\nsnapshot\nopen e8')).isError).toBeFalsy();
    expect(pageActs(p.sent())).toEqual(['goto https://www.reddit.com/r/M43/comments/1', 'snapshot', 'goto https://www.reddit.com/r/M43/comments/2']);
    expect(p.log().filter((l) => l.decision === 'allowed').map((l) => l.command)).toEqual(['goto', 'snapshot', 'open']);
  });

  it.each([
    ['open e9', 'shop.example.com is not a social site'],
    ['open e10', 'user name'],
    ['open e11', 'e11 is not a link'],
    ['open e2', 'a ref of the last snapshot'],
    ['open e99', 'a ref of the last snapshot'],
  ])('%s is refused: off the sites, not a link, in the owner\'s areas or never served', async (line, why) => {
    const p = await proxy();
    const answer = await p.browse(`goto https://www.reddit.com/r/M43\nsnapshot\n${line}`);
    expect(answer.isError).toBe(true);
    expect(textOf(answer)).toContain(why);
    expect(pageActs(p.sent())).toEqual(['goto https://www.reddit.com/r/M43', 'snapshot']);
  });

  it('refs are of the page they were served on: after a page change they need a new snapshot', async () => {
    const p = await proxy();
    const answer = await p.browse('goto https://www.reddit.com/r/M43\nsnapshot\nopen e8\nscroll e7');
    expect(answer.isError).toBe(true);
    expect(textOf(answer)).toContain('scroll takes down|up [<px>], top|bottom, or a ref of the last snapshot');
  });

  it('scrolls with the daemon\'s scroll (no input events), in canonical words', async () => {
    const p = await proxy();
    expect((await p.browse('goto reddit.com\nsnapshot\nscroll down\nscroll up 400\nscroll bottom\nscroll e7\nwait 500')).isError).toBeFalsy();
    expect(pageActs(p.sent()).slice(2)).toEqual(['scroll down', 'scroll up 400', 'scroll bottom', 'scroll e7', 'wait 500']);
  });
});

describe('where the page really is (S3)', () => {
  it('a page that redirects off the social sites is left at once: the proxy goes back and refuses', async () => {
    const p = await proxy();
    const away = encodeURIComponent('https://mail.google.com/mail');
    const answer = await p.browse(`goto https://www.reddit.com/r/M43\ngoto https://www.reddit.com/out?bif-redirect=${away}\nsnapshot`);
    expect(answer.isError).toBe(true);
    expect(textOf(answer)).toContain('the page went to mail.google.com, which may not be read, so the proxy left it');
    expect(pageActs(p.sent()).slice(1)).toEqual([`goto https://www.reddit.com/out?bif-redirect=${away}`, 'back']);
    expect(p.log().at(-1)).toMatchObject({ decision: 'blocked', command: 'goto', site: 'mail.google.com' });
  });

  it('with no social page to go back to, it closes its tab', async () => {
    const p = await proxy();
    const away = encodeURIComponent('https://example.com/');
    expect((await p.browse(`goto https://www.reddit.com/out?bif-redirect=${away}`)).isError).toBe(true);
    // Its own tab, by its id: never one it did not open.
    expect(acts(p.sent())).toEqual(['tab new', `goto https://www.reddit.com/out?bif-redirect=${away}`, 'back', 'tab close 100']);
  });

  it('back and forward are checked too', async () => {
    const p = await proxy();
    await p.browse('goto https://www.reddit.com/r/a\ngoto https://www.reddit.com/r/b\nback\nforward');
    expect(names(p.sent()).filter((l) => l === 'get url')).toHaveLength(4);
    expect(p.log().map((l) => [l.command, l.site])).toEqual([['goto', 'www.reddit.com'], ['goto', 'www.reddit.com'], ['back', 'www.reddit.com'], ['forward', 'www.reddit.com']]);
  });
});

describe("the owner's own areas never reach the agent (S6)", () => {
  it('drops the banner, navigation and side areas from a snapshot, and their refs are never usable', async () => {
    const p = await proxy();
    const answer = await p.browse('goto https://www.facebook.com/groups/z9\nsnapshot');
    const text = textOf(answer);
    for (const owner of ['Quentin Owner', 'Notifications', 'Secret Lenses Club', 'Rita Friend', 'banner', 'navigation', 'complementary']) expect(text).not.toContain(owner);
    expect(text).toContain('- main [ref=e6]:');
    expect(text).toContain('Z9 grip cracks');
    for (const line of ['open e2', 'snapshot e4', 'scroll e3', 'scroll e13']) {
      const refused = await p.browse(line);
      expect(refused.isError, line).toBe(true);
    }
    expect((await p.browse('snapshot e6\nscroll e7')).isError).toBeFalsy();
  });
});

describe('pace, budget and log', () => {
  it('pauses before every line, within [min, max]', async () => {
    const p = await proxy({ minActionDelayMs: 150, maxActionDelayMs: 200 });
    const started = Date.now();
    await p.browse('goto reddit.com\nsnapshot\nscroll down');
    const calls = lineCalls(p.calls());
    expect(calls).toHaveLength(3);
    expect(calls[0]!.at - started).toBeGreaterThanOrEqual(140);
    expect(calls[1]!.at - calls[0]!.at).toBeGreaterThanOrEqual(140);
    expect(calls[2]!.at - calls[1]!.at).toBeGreaterThanOrEqual(140);
  });

  it('waits for the page budget (logged as paused, not blocked), counting the page changes of earlier attempts', async () => {
    // 57 s ago: the budget frees in about 3 s, after the proxy has started even on a loaded machine.
    const recent = new Date(Date.now() - 57_000).toISOString();
    const p = await proxy({ maxPagesPerMinute: 2 }, {
      seedLog: [
        { at: recent, decision: 'allowed', command: 'goto', site: 'www.reddit.com' },
        { at: recent, decision: 'allowed', command: 'open', site: 'www.reddit.com' },
      ],
    });
    const started = Date.now();
    expect((await p.browse('goto reddit.com/r/c')).isError).toBeFalsy();
    expect(Date.now() - started).toBeGreaterThanOrEqual(500);
    const paused = p.log().filter((l) => l.decision === 'paused');
    expect(paused).toEqual([expect.objectContaining({ command: 'goto', detail: expect.stringMatching(/^page budget: waited \d+ ms$/) })]);
    expect(p.log().filter((l) => l.decision === 'blocked')).toEqual([]);
  }, 15_000);

  it('touches its heartbeat while a call runs', async () => {
    const p = await proxy();
    await p.browse('goto reddit.com');
    expect(existsSync(socialHeartbeatPath(p.runDir))).toBe(true);
  });

  it('refuses more than 10 lines in one call, and any tool but browser', async () => {
    const p = await proxy();
    const many = await p.browse(Array.from({ length: 11 }, () => 'scroll down').join('\n'));
    expect(textOf(many)).toContain('At most 10 command lines per call');
    const other = (await p.client.callTool({ name: 'cdp', arguments: {} })) as Answer;
    expect(other.isError).toBe(true);
    expect(p.calls()).toEqual([]);
  });

  it("describes its own grammar, not the daemon's", async () => {
    const p = await proxy();
    const { tools } = await p.client.listTools();
    expect(tools.map((t) => t.name)).toEqual(['browser']);
    expect(tools[0]!.description).toContain('open <ref>');
    expect(tools[0]!.description).toContain('Only these sites (and their subdomains): reddit.com, facebook.com');
    expect(tools[0]!.description).not.toMatch(/\bfill\b|\beval\b|\bclick </);
  });

  it("never passes the desktop app's run-as-Node variables on to the Browser MCP server", async () => {
    const p = await proxy({}, { env: { ELECTRON_RUN_AS_NODE: '1' } });
    await p.browse('goto reddit.com');
    expect(p.calls()[0]!.runAsNode).toBeNull();
  });
});

describe('the page is checked before and after every command (T1)', () => {
  const away = encodeURIComponent('https://mail.google.com/mail');

  it("a page that moves by itself after it loaded is never returned: the owner's inbox stays out (opus)", async () => {
    const p = await proxy();
    const answer = await p.browse(`goto https://www.facebook.com/groups/z9?bif-later=${away}\nsnapshot`);
    expect(answer.isError).toBe(true);
    expect(textOf(answer)).not.toMatch(/Inbox|quentin\.owner/);
    expect(textOf(answer)).toContain('the page went to mail.google.com, which may not be read, so the proxy left it');
    expect(pageActs(p.sent())).toContain('back');
    expect(p.log().at(-1)).toMatchObject({ decision: 'blocked', command: 'snapshot', site: 'mail.google.com' });
  });

  it("an erroring page command is checked too, and its answer (with the page's title) is never returned", async () => {
    const p = await proxy();
    const failed = await p.browse(`goto https://www.reddit.com/r/a?bif-fail&bif-redirect=${away}`);
    expect(textOf(failed)).not.toMatch(/Inbox|quentin\.owner|Timeout/);
    expect(textOf(failed)).toContain('mail.google.com, which may not be read');
    const q = await proxy();
    const onSite = await q.browse('goto https://www.reddit.com/r/a?bif-fail');
    expect(textOf(onSite)).toBe('✗ goto: the browser could not do that.');
  });

  it.each([
    'https://l.facebook.com/l.php?u=https%3A%2F%2Fmail.google.com',
    'https://lm.facebook.com/l.php?u=https%3A%2F%2Fmail.google.com',
    'https://www.facebook.com/l.php?u=https%3A%2F%2Fmail.google.com',
    'https://out.reddit.com/t3_abc?url=https%3A%2F%2Fmail.google.com',
    'https://www.youtube.com/redirect?q=https%3A%2F%2Fmail.google.com',
    'https://www.linkedin.com/redir/redirect?url=https%3A%2F%2Fmail.google.com',
  ])('refuses the redirector %s before opening it', async (address) => {
    const p = await proxy({ sites: ['reddit.com', 'facebook.com', 'youtube.com', 'linkedin.com'] });
    const answer = await p.browse(`goto ${address}`);
    expect(textOf(answer)).toMatch(/^Nothing was run\..*is a redirector/);
    expect(p.calls()).toEqual([]);
  });

  it('refuses to follow a link of the page through a redirector (opus)', async () => {
    const p = await proxy();
    const answer = await p.browse('goto https://www.facebook.com/groups/z9\nsnapshot\nopen e14');
    expect(textOf(answer)).toContain('l.facebook.com/l.php is a redirector');
    expect(pageActs(p.sent())).toEqual(['goto https://www.facebook.com/groups/z9', 'snapshot']);
  });

  it.each([
    'https://www.facebook.com/logout.php',
    'https://x.com/intent/post?text=hi',
    'https://www.reddit.com/settings/account',
    'https://www.facebook.com/sharer/sharer.php?u=https%3A%2F%2Fexample.com',
    'https://www.facebook.com/dialog/oauth?client_id=1',
    'https://www.youtube.com/subscription_center?add_user=x',
    'https://www.linkedin.com/oauth/v2/authorization',
    'https://discord.com/oauth2/authorize?client_id=1',
  ])('refuses %s: opening it changes the owner\'s account', async (address) => {
    const p = await proxy({ sites: ['reddit.com', 'facebook.com', 'youtube.com', 'linkedin.com', 'x.com', 'discord.com'] });
    expect(textOf(await p.browse(`goto ${address}`))).toContain("changes the owner's account");
    expect(p.calls()).toEqual([]);
  });

  it('reads nothing of a tab the owner shared into the session before the run opened its own page (opus)', async () => {
    const p = await proxy({}, { mode: 'shared' });
    for (const line of ['snapshot', 'scroll down', 'back', 'get url']) {
      const answer = await p.browse(line);
      expect(textOf(answer), line).toContain('open a page with `goto` first');
    }
    expect(p.calls()).toEqual([]);
  });
});

describe('U+2028 and a browser that does not answer (T2)', () => {
  it('answers a snapshot whose text holds U+2028 (a line separator inside one message)', async () => {
    const p = await proxy();
    const answer = await p.browse('goto https://www.facebook.com/groups/z9?bif-u2028\nsnapshot', 5000);
    expect(answer.isError).toBeFalsy();
    expect(textOf(answer)).toContain('a line\u2028separator');
  });

  it('answers a call whose text holds U+2028', async () => {
    const p = await proxy();
    // U+2028 is white space to the proxy's reading of a line: two words, so refused, but answered.
    const answer = await p.browse('goto https://www.reddit.com/r/a\u2028b', 5000);
    expect(textOf(answer)).toContain('goto takes one address');
  });

  it('answers within its deadline when the browser never does', async () => {
    const p = await proxy({}, { configPatch: { sendDeadlineMs: 300 } });
    const started = Date.now();
    const answer = await p.browse('goto https://www.reddit.com/r/a\ngoto https://www.reddit.com/r/bif-hang\nsnapshot', 5000);
    expect(Date.now() - started).toBeLessThan(4000);
    expect(textOf(answer)).toContain('✗ goto: the browser could not do that.');
    expect(pageActs(p.sent())).not.toContain('snapshot');
  });
});

describe('only the filtered snapshot is read, and errors are fixed statuses (T3)', () => {
  it('drops continuation lines of the owner\'s areas and never takes a ref from page text (opus, gemini)', async () => {
    const p = await proxy();
    const answer = await p.browse('goto https://www.facebook.com/groups/z9?bif-tricky\nsnapshot');
    expect(textOf(answer)).not.toContain('Quentin');
    for (const line of ['open e3', 'open e9', 'scroll e2']) expect((await p.browse(line)).isError, line).toBe(true);
    // An ancestor of the banner may be read, but its banner is dropped from that read too.
    const ancestor = await p.browse('snapshot e1');
    expect(ancestor.isError).toBeFalsy();
    expect(textOf(ancestor)).not.toContain('Quentin');
    expect((await p.browse('open e5')).isError).toBeFalsy();
  });

  it("gives a browser error as a fixed status, never the browser's words (the pairing code included)", async () => {
    const p = await proxy();
    const answer = await p.browse('goto https://www.reddit.com/r/a\ngoto https://www.reddit.com/r/bif-pairing');
    expect(textOf(answer)).toContain('✗ goto: needs pairing approval.');
    expect(textOf(answer)).not.toContain('482 913');
  });
});

describe('the log comes first (T4)', () => {
  it('returns nothing of a page when its log entry cannot be written', async () => {
    const p = await proxy({}, { configPatch: { logPath: tmpdir() } });
    const answer = await p.browse('goto https://www.facebook.com/groups/z9\nsnapshot');
    expect(answer.isError).toBe(true);
    expect(textOf(answer)).toContain('the log could not be written');
    expect(textOf(answer)).not.toContain('Z9 grip cracks');
  });
});

describe('frames, refs and its own tab (U1, U2)', () => {
  it('drops every frame with all it holds, and refs inside a frame are never usable (sol)', async () => {
    const p = await proxy();
    const answer = await p.browse('goto https://www.facebook.com/groups/z9\nsnapshot');
    expect(textOf(answer)).not.toMatch(/Framed|iframe|f1e/);
    for (const line of ['open f1e3', 'scroll e15', 'snapshot e15']) expect((await p.browse(line)).isError, line).toBe(true);
  });

  it('never uses a ref of a document that is gone: a page that moved while it was read leaves no refs (sol)', async () => {
    const p = await proxy();
    const elsewhere = encodeURIComponent('https://www.reddit.com/r/elsewhere');
    const read = await p.browse(`goto https://www.reddit.com/r/a?bif-drift=${elsewhere}\nsnapshot`);
    expect(textOf(read)).toContain('the page moved while it was read');
    const scoped = await p.browse('snapshot e6');
    expect(textOf(scoped)).toContain('ref of the last snapshot');
    expect(pageActs(p.sent())).not.toContain('snapshot e6');
  });

  it("acts only on a tab of its own, never on a tab the owner shared, which the daemon makes current (sol, opus)", async () => {
    const p = await proxy({}, { mode: 'shared' });
    expect((await p.browse('goto https://www.reddit.com/r/a\nsnapshot\nscroll down')).isError).toBeFalsy();
    const onOwnerTab = p.sent().filter((l) => (l as { tab?: number | null }).tab === 1 && !(l.name === 'tab' && ['new', 'select'].includes(l.args[0]!)));
    expect(onOwnerTab).toEqual([]);
  });
});

describe('only snapshot node lines; fixed reasons; late answers dropped; the last ref (U4)', () => {
  it("returns only the snapshot's node lines: a console note with the owner's address stays out (sol)", async () => {
    const p = await proxy();
    const text = textOf(await p.browse('goto https://www.reddit.com/r/a?bif-console\nsnapshot'));
    const read = text.slice(text.indexOf('\n') + 1);
    expect(read).not.toContain('quentin.owner');
    expect(read.split('\n').every((l) => /^\s*- /.test(l))).toBe(true);
  });

  it('logs a fixed reason and the host only, never the address (sol)', async () => {
    const p = await proxy();
    await p.browse('goto https://www.facebook.com/settings/secret-path-xyz');
    const away = encodeURIComponent('https://mail.google.com/mail/u/0/private-label');
    await p.browse(`goto https://www.reddit.com/r/a?bif-redirect=${away}`);
    const logged = JSON.stringify(p.rawLog());
    expect(logged).not.toMatch(/secret-path-xyz|private-label|\/mail/);
    expect(p.log().filter((l) => l.decision === 'blocked').map((l) => [l.detail, l.site])).toEqual([
      ['account_page', 'www.facebook.com'], ['left_page', 'mail.google.com'],
    ]);
  });

  it('drops an answer of the browser that comes after its deadline instead of passing it on (opus)', async () => {
    const p = await proxy({}, { configPatch: { sendDeadlineMs: 300 } });
    const errors: unknown[] = [];
    p.client.onerror = (e) => errors.push(e);
    await p.browse('goto https://www.reddit.com/r/a\ngoto https://www.reddit.com/r/bif-slow', 5000);
    await new Promise((r) => setTimeout(r, 1200));
    expect(errors).toEqual([]);
  });

  it("reads a node's own ref as the last of its attributes (opus)", async () => {
    const p = await proxy();
    await p.browse('goto https://www.facebook.com/groups/z9\nsnapshot');
    expect((await p.browse('open e16')).isError).toBeFalsy();
    expect(pageActs(p.sent()).at(-1)).toBe('goto https://www.reddit.com/r/%5Bref=e2%5D');
  });
});

describe('a clean exit records what was served (U5)', () => {
  it('writes a start entry, and an end entry with the pages and reads it served when the CLI closes it', async () => {
    const p = await proxy();
    await p.browse('goto https://www.reddit.com/r/a\nsnapshot\nscroll down');
    await p.client.close();
    for (const end = Date.now() + 3000; !p.rawLog().some((l) => l.decision === 'end'); await new Promise((r) => setTimeout(r, 20))) {
      if (Date.now() > end) throw new Error('no end entry');
    }
    const raw = p.rawLog() as Array<Logged & { pages?: number; reads?: number }>;
    expect(raw[0]).toMatchObject({ decision: 'start', command: 'proxy' });
    expect(raw.at(-1)).toMatchObject({ decision: 'end', command: 'proxy', pages: 1, reads: 2 });
  });
});

describe('round 4: scoped reads, logged names, one budget per call', () => {
  it("withholds a scoped read whose ref names another node after a reload numbered the page anew (opus F1)", async () => {
    const p = await proxy();
    await p.browse('goto https://www.reddit.com/r/a?bif-renumber\nsnapshot');
    const part = await p.browse('snapshot e8');
    expect(part.isError).toBe(true);
    expect(textOf(part)).not.toContain('Quentin');
    expect(textOf(part)).toContain('e8 no longer names the part it named');
    expect(p.log().at(-1)).toMatchObject({ decision: 'blocked', command: 'snapshot', detail: 'stale_ref' });
  });

  it('never returns a scoped read during which the page moved (opus F1)', async () => {
    const p = await proxy();
    const there = encodeURIComponent('https://www.reddit.com/r/b?bif-renumbered');
    await p.browse(`goto https://www.reddit.com/r/a?bif-jump=${there}\nsnapshot`);
    const part = await p.browse('snapshot e8');
    expect(part.isError).toBe(true);
    expect(textOf(part)).not.toContain('Quentin');
    // It was sent (e8 named the thread link when it was served), and its answer withheld.
    expect(pageActs(p.sent())).toContain('snapshot e8');
  });

  it('returns a scoped read whose ref still names what it named', async () => {
    const p = await proxy();
    await p.browse('goto https://www.reddit.com/r/a\nsnapshot');
    const part = await p.browse('snapshot e6');
    expect(part.isError).toBeFalsy();
    expect(textOf(part)).toMatch(/^- main \[ref=e6\]:\n {2}- heading "Z9 grip cracks"/);
  });

  it.each([
    'https://www.reddit.com/r/private-thing',
    'quentin.owner@gmail.com',
    'Quentin',
  ])('logs a first word it does not know (%s) as `unknown`, never verbatim (opus F2)', async (word) => {
    const p = await proxy();
    await p.browse(`${word} something`);
    await p.client.callTool({ name: word, arguments: {} });
    expect(JSON.stringify(p.rawLog())).not.toContain(word);
    expect(p.log().map((l) => l.command)).toEqual(['unknown', 'unknown']);
  });

  it('gives one call one budget for all it returns, and stops with "read less per call" when it is spent (opus F3)', async () => {
    const p = await proxy();
    const answer = await p.browse(['goto https://www.reddit.com/r/a?bif-big', 'snapshot', 'snapshot', 'snapshot', 'wait 10'].join('\n'));
    expect(textOf(answer).length).toBeLessThanOrEqual(20_000 + 200);
    expect(answer.isError).toBe(true);
    expect(textOf(answer)).toContain('read less per call');
    // Nothing after the budget was spent was run.
    expect(pageActs(p.sent())).not.toContain('wait 10');
  });

  it.skipIf(process.platform === 'win32')('writes its end entry when stopped with SIGINT while idle, as Claude Code 2.1.332 stops MCP servers', async () => {
    const p = await proxy();
    await p.browse('goto https://www.reddit.com/r/a');
    process.kill(transports.get(p.client)!.pid!, 'SIGINT');
    for (const end = Date.now() + 3000; !p.rawLog().some((l) => l.decision === 'end'); await new Promise((r) => setTimeout(r, 20))) {
      if (Date.now() > end) throw new Error('no end entry');
    }
    expect(p.rawLog().at(-1)).toMatchObject({ decision: 'end', pages: 1, reads: 0 });
  });

  it.skipIf(process.platform === 'win32')('writes no end entry when stopped during a call: the run stays private', async () => {
    const p = await proxy({ minActionDelayMs: 1500, maxActionDelayMs: 1500 });
    const call = p.browse('goto https://www.reddit.com/r/a').catch(() => undefined);
    await new Promise((r) => setTimeout(r, 300));
    process.kill(transports.get(p.client)!.pid!, 'SIGINT');
    await call;
    await new Promise((r) => setTimeout(r, 300));
    expect(p.rawLog().some((l) => l.decision === 'end')).toBe(false);
  });
});
