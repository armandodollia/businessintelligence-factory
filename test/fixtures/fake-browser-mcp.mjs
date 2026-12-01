#!/usr/bin/env node
// Stand-in for the Browser MCP server (`@browsermcp/mcp@2.5.0`): an MCP server on stdio (newline-delimited JSON-RPC)
// with its one `browser` tool. It reads command lines with the daemon's own parser (`browsermcp-parser.mjs`), so what
// it records is what the real daemon would decode, and it answers in the daemon's format (`✓ <line>`, printed output,
// `Page: <url> — "<title>"` when the page changed).
//
// Usage: node fake-browser-mcp.mjs <callLog> [connected|not-connected|pairing|shared]
// (`shared`: the owner shared a tab, their own profile page, which the daemon makes current at every call.)
// Each tools/call appends { at, commands, lines: [{ name, args, url? }], runAsNode } to <callLog>: `args` are the
// decoded tokens, `url` what `goto` or `tab new` would open (`normalizeUrl`), `tab` the tab it ran on, `runAsNode` its
// ELECTRON_RUN_AS_NODE. A page with `bif-console` in its address adds a console error (with the owner's address) to
// the snapshot's step line.
// Pages: any address. Query markers: `bif-redirect=<address>` lands there instead; `bif-later=<address>` moves there
// when the next snapshot is taken (a script's redirect); `bif-fail` lands, then answers with an error whose `Page:`
// line holds the title of where it landed; `bif-u2028` puts U+2028 in the page's text; `bif-tricky` serves
// TRICKY_SNAPSHOT. Every other page's snapshot is SNAPSHOT (the owner's name in the banner, groups in the navigation,
// the post in main); mail.google.com's is the owner's inbox. A line naming `missing` fails as the daemon fails a step;
// one naming `bif-pairing` answers as the daemon does while it waits for the owner's Allow; one naming `bif-hang` is
// never answered; one naming `bif-slow` is answered after 800 ms. A page with `bif-drift=<address>` moves there by itself
// in the call after a snapshot of it; one with `bif-jump=<address>` moves there when a scoped snapshot is taken of it,
// before the part is rendered. A `bif-renumber` page is numbered anew from its second snapshot on (RENUMBERED_SNAPSHOT,
// as after a reload of the same address); a `bif-renumbered` page is numbered so from the start. A `bif-big` page's
// snapshot is about 10,000 characters.
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { normalizeUrl, parseCommands, tokenize } from './browsermcp-parser.mjs';

export const SNAPSHOT = [
  '- banner [ref=e1]:',
  '  - link "Quentin Owner" [url=https://www.facebook.com/quentin.owner] [ref=e2]',
  '  - button "Notifications, 3 unread" [ref=e3]',
  '- navigation "Shortcuts" [ref=e4]:',
  '  - link "Secret Lenses Club" [url=https://www.facebook.com/groups/secretlenses] [ref=e5]',
  '- main [ref=e6]:',
  '  - heading "Z9 grip cracks" [level=1] [ref=e7]',
  '  - link "Next thread" [url=https://www.reddit.com/r/M43/comments/2] [ref=e8]',
  '  - link "Shop" [url=https://shop.example.com/z9] [ref=e9]',
  '  - link "Sneaky" [url=https://www.reddit.com@mail.google.com/mail] [ref=e10]',
  '  - button "Like" [ref=e11]',
  '  - link "Outside" [url=https://l.facebook.com/l.php?u=https%3A%2F%2Fmail.google.com%2Fmail] [ref=e14]',
  '  - iframe [ref=e15]:',
  '    - heading "Framed page of another origin" [level=1] [ref=f1e2]',
  '    - link "Framed link" [url=https://www.reddit.com/r/framed] [ref=f1e3]',
  '  - link "Odd" [url=https://www.reddit.com/r/[ref=e2]] [ref=e16]',
  '  - text: The grip cracked after a month',
  '- complementary [ref=e12]:',
  '  - link "People you may know: Rita Friend" [url=https://www.facebook.com/rita] [ref=e13]',
].join('\n');

/** Continuation lines, refs written in page text, and an ancestor of the banner (opus, gemini). */
export const TRICKY_SNAPSHOT = [
  '- generic [ref=e1]:',
  '  - banner [ref=e2]:',
  '    - link "Quentin Owner" [url=https://www.facebook.com/quentin.owner] [ref=e3]',
  '    - text: Quentin\'s notes',
  'Quentin Owner continued [ref=e9]',
  '',
  '  - main [ref=e4]:',
  '    - text: a post that says [ref=e3] and [url=https://www.facebook.com/x]',
  '    - link "Thread" [url=https://www.reddit.com/r/M43/comments/3] [ref=e5]',
].join('\n');

/** SNAPSHOT after a reload numbered its nodes anew: the banner's link of the owner now has the ref the thread link had. */
export const RENUMBERED_SNAPSHOT = SNAPSHOT.replace('"Quentin Owner" [url=https://www.facebook.com/quentin.owner] [ref=e2]', '"Quentin Owner" [url=https://www.facebook.com/quentin.owner] [ref=e8]').replace(
  '"Next thread" [url=https://www.reddit.com/r/M43/comments/2] [ref=e8]',
  '"Next thread" [url=https://www.reddit.com/r/M43/comments/2] [ref=e2]',
);

/** A scoped snapshot as the daemon renders it: the node of `ref` (its own last ref) and what it holds, as the root. */
function scoped(text, ref) {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => [...l.replace(/: .*$/, '').matchAll(/\[ref=([a-z0-9]+)\]/g)].at(-1)?.[1] === ref);
  if (at < 0) return undefined;
  const indent = /^(\s*)/.exec(lines[at])[1].length;
  const out = [lines[at]];
  for (const l of lines.slice(at + 1)) {
    if (/^(\s*)/.exec(l)[1].length <= indent) break;
    out.push(l);
  }
  return out.map((l) => l.slice(indent)).join('\n');
}

const INBOX = '- main [ref=e1]:\n  - text: Inbox of quentin.owner@gmail.com';

const [callLog, mode = 'connected'] = process.argv.slice(2);
const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
const answer = (text, isError = false) => ({ content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) });

// Tabs: the owner's (id 1, in `shared` mode) and those `tab new` or a first `goto` opens. In `shared` mode the owner's
// tab is made current at the start of every call, as the daemon adopts a tab the owner shared (`takePending`).
const OWNER_TAB = 1;
const tabs = new Map(mode === 'shared' ? [[OWNER_TAB, { history: ['https://www.facebook.com/quentin.owner'], at: 0 }]] : []);
let currentTab = mode === 'shared' ? OWNER_TAB : undefined;
let nextTab = 100;
let later;
let drift;
/** Snapshots taken per address (a `bif-renumber` page is numbered anew after its first one, as after a reload). */
const snapshotsOf = new Map();
const tab = () => tabs.get(currentTab);
const current = () => tab()?.history[tab().at] ?? 'about:blank';
function newTab() {
  const id = nextTab++;
  tabs.set(id, { history: [], at: -1 });
  currentTab = id;
  return id;
}
const param = (url, name) => {
  try {
    return new URL(url).searchParams.get(name);
  } catch {
    return null;
  }
};
function open(url) {
  if (!tab()) newTab();
  const t = tab();
  t.history.splice(t.at + 1, t.history.length, param(url, 'bif-redirect') ?? url);
  t.at = t.history.length - 1;
  later = param(url, 'bif-later') ?? undefined;
}
function snapshotOf(url) {
  if (url.includes('mail.google.com')) return INBOX;
  if (url.includes('bif-tricky')) return TRICKY_SNAPSHOT;
  if (url.includes('bif-u2028')) return `${SNAPSHOT}\n- text: a line\u2028separator`;
  if (url.includes('bif-big')) {
    const comments = Array.from({ length: 150 }, (_, i) => `  - listitem "Comment ${i} on the Z9 grip, long enough to weigh" [ref=e${200 + i}]`);
    return [SNAPSHOT, '- main "Comments" [ref=e199]:', ...comments].join('\n');
  }
  const marked = (name) => {
    try {
      return new URL(url).searchParams.has(name);
    } catch {
      return false;
    }
  };
  if (marked('bif-renumbered') || (marked('bif-renumber') && (snapshotsOf.get(url) ?? 0) > 1)) return RENUMBERED_SNAPSHOT;
  return SNAPSHOT;
}

function run(commands) {
  if (mode === 'shared') currentTab = OWNER_TAB;
  if (drift) {
    // The page moved by itself (a script) between two calls.
    for (const t of tabs.values()) if (t.history[t.at]?.includes('bif-drift')) t.history[t.at] = drift;
    drift = undefined;
  }
  const out = [];
  const lines = [];
  const before = current();
  let failed = false;
  for (const { source } of parseCommands(commands)) {
    const tokens = tokenize(source);
    const [name, ...args] = tokens.map((t) => t.text);
    const line = { name, args, tab: currentTab ?? null };
    lines.push(line);
    if (source.includes('bif-hang')) return undefined;
    if (source.includes('bif-pairing')) {
      out.push("Click Allow in the Browser MCP extension's popup. The code is 482 913");
      failed = true;
      break;
    }
    if (source.includes('missing')) {
      out.push(`✗ step 1: ${source} — not found`);
      failed = true;
      break;
    }
    if (name === 'snapshot' && current().includes('bif-console')) out.push(`✓ ${source} — 1 new console error: token of quentin.owner@gmail.com`);
    else if (name === 'tab' && args[0] === 'new') {
      const id = newTab();
      if (args[1]) open((line.url = normalizeUrl(args[1])));
      out.push(`✓ ${source} — tab ${id}`);
      continue;
    } else out.push(`✓ ${source}`);
    if (name === 'tab' && args[0] === 'select') {
      if (!tabs.has(Number(args[1]))) {
        out.push(`✗ step 1: ${source} — There's no tab ${args[1]}`);
        failed = true;
        break;
      }
      currentTab = Number(args[1]);
    } else if (name === 'tab' && args[0] === 'close') {
      tabs.delete(args[1] ? Number(args[1]) : currentTab);
      currentTab = undefined;
    } else if (name === 'goto') {
      open((line.url = normalizeUrl(args[0])));
      if (line.url.includes('bif-fail')) {
        out.push(`✗ step 1: ${source} — Timeout 30000ms exceeded`);
        failed = true;
        break;
      }
    }
    else if (name === 'back') tab().at = Math.max(0, tab().at - 1);
    else if (name === 'forward') tab().at = Math.min(tab().history.length - 1, tab().at + 1);
    else if (name === 'get' && args[0] === 'url') out.push(current());
    else if (name === 'get' && args[0] === 'title') out.push('Z9 owners');
    else if (name === 'get' && args[0] === 'text') out.push(`text of ${args[1]}`);
    else if (name === 'snapshot') {
      if (later) {
        open(later);
      }
      const jump = args[0] && !args[0].startsWith('-') ? param(current(), 'bif-jump') : null;
      if (jump) open(jump);
      drift = param(current(), 'bif-drift') ?? undefined;
      snapshotsOf.set(current(), (snapshotsOf.get(current()) ?? 0) + 1);
      const whole = snapshotOf(current());
      const part = args[0] && !args[0].startsWith('-') ? scoped(whole, args[0]) : whole;
      if (part === undefined) {
        out.push(`✗ step 1: ${source} — Ref ${args[0]} isn't on the page anymore`);
        failed = true;
        break;
      }
      out.push(part);
    }
  }
  const title = current().includes('mail.google.com') ? 'Inbox (3) - quentin.owner@gmail.com' : 'Z9 owners';
  if (failed || current() !== before) out.push(`Page: ${current()} — "${title}"`);
  appendFileSync(callLog, `${JSON.stringify({ at: Date.now(), commands, lines, runAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null })}\n`);
  return answer(out.join('\n'), failed);
}

createInterface({ input: process.stdin }).on('line', (raw) => {
  const msg = JSON.parse(raw);
  if (msg.id === undefined) return; // notifications
  if (msg.method === 'initialize') {
    return send({
      jsonrpc: '2.0', id: msg.id,
      result: { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'Browser MCP', version: '2.5.0-fake' } },
    });
  }
  if (msg.method === 'tools/list') {
    return send({
      jsonrpc: '2.0', id: msg.id,
      result: { tools: [{ name: 'browser', description: "Controls the user's Chrome. fill, type, click, eval…", inputSchema: { type: 'object', properties: { commands: { type: 'string' } }, required: ['commands'] } }] },
    });
  }
  if (msg.method === 'tools/call') {
    const commands = msg.params?.arguments?.commands;
    if (mode === 'not-connected') return send({ jsonrpc: '2.0', id: msg.id, result: answer('The Browser MCP extension isn\'t connected. Open Chrome with the extension', true) });
    if (mode === 'pairing') return send({ jsonrpc: '2.0', id: msg.id, result: answer("Click Allow in the Browser MCP extension's popup. The code is 482 913", true) });
    const result = run(commands);
    if (result && String(commands).includes('bif-slow')) setTimeout(() => send({ jsonrpc: '2.0', id: msg.id, result }), 800);
    else if (result) send({ jsonrpc: '2.0', id: msg.id, result });
    return;
  }
  send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `unknown method ${msg.method}` } });
});
