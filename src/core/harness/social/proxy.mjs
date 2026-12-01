#!/usr/bin/env node
/**
 * The social pacing proxy: an MCP server on stdio that an agent CLI starts as the `social` server of a social run.
 * It starts the Browser MCP server (`@browsermcp/mcp`, which drives the owner's own Chrome, logged in as the owner) as
 * its upstream and offers the agent the upstream's one tool, `browser`, with a grammar of its own (`GRAMMAR`). It is the
 * one place that keeps the owner's accounts read only, by construction rather than by instruction:
 *
 * - Nothing the agent writes reaches the browser. Each line is parsed here, checked, and a new line is built from the
 *   checked parts only (a validated address, a ref seen in a served snapshot, a number, a fixed word), in a form the
 *   daemon's tokenizer reads as plain words (no quotes or brackets), so it decodes exactly what was checked.
 * - No click, key, typing or pointer input is ever sent: a link is followed by `open <ref>`, which sends `goto` to the
 *   address of that link in the last snapshot served; scrolling uses the daemon's `scroll`, which moves the page
 *   without input events.
 * - Only the social sites (`sites`), and never a redirector or a page that changes the owner's state by being opened
 *   (`REDIRECTORS`, `STATE_CHANGING_SEGMENTS`): an address is checked before it is opened, and where the page really
 *   is is asked before and after every command; off the list, the proxy goes back (or closes its tab), returns nothing
 *   of the page and refuses.
 * - The owner's own areas stay out: the banner, navigation and complementary landmarks (name, avatar, notifications,
 *   groups, people) are dropped from every snapshot, and refs inside them are never usable. A snapshot is the only
 *   thing read from a page; a browser error reaches the agent as a fixed status, never in the browser's words.
 * - Nothing is returned that the log does not hold: an `allowed` entry is written before what it lets through. Log
 *   entries hold a fixed reason code, a host and a known command name, never an address or the page's words. A `start`
 *   and, on a clean exit (no call in flight), an `end` entry with what was served frame each run of the proxy.
 * - At most `MAX_READ_CHARS` returned per call, and a part read by a ref only while the ref still names what it named.
 * - Only its own tab: the first page is opened with `tab new`, and every line sent names that tab first (`tab select`),
 *   so a tab the owner shares into the session (which the daemon makes current) is never acted on.
 * - A human pace: a random pause in [minActionDelayMs, maxActionDelayMs] before each line, one line at a time; at most
 *   `maxPagesPerMinute` page changes in any minute (the proxy waits for the budget, logged as `paused`).
 * - A log: one JSON line per judged command in `logPath`, which BIF records as policy events; it also seeds the page
 *   budget when a run's CLI is restarted. `heartbeatPath` is touched while a call runs, so a long paced call is never
 *   taken for an idle run.
 *
 * Plain JavaScript with no dependencies (`node proxy.mjs <config.json>`); the config is written by `socialServer`
 * (social/run.ts). MCP over stdio is newline-delimited JSON-RPC.
 */
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** The upstream's one tool, offered under the same name. */
const BROWSER_TOOL = 'browser';
/** Most lines one call may hold: each waits up to `maxActionDelayMs` (and for the page budget). */
const MAX_LINES_PER_CALL = 10;
/** Commands that change the page: counted against the budget, and the page's address is checked after them. */
const PAGE_COMMANDS = new Set(['goto', 'open', 'back', 'forward']);
/**
 * Nodes dropped from every snapshot with all they hold: the landmarks of the owner's own areas, and every frame (a
 * frame's origin cannot be told from a snapshot, and a cross-origin frame's content is in it).
 */
const OWNER_LANDMARKS = /^(\s*)- (banner|navigation|complementary|iframe)\b/;
/** A node line of a snapshot: its indent. Any other line continues the text of the node before it. */
const NODE_LINE = /^(\s*)- /;
/** A node line's role and quoted name; its own attributes follow, up to its text (`: …`), its children (`:`) or a cut (` …`). */
const NODE_HEAD = /^\s*- [^\s:"]+(?: "(?:\\.|[^"\\])*")?/;
/**
 * Outbound-link wrappers and redirectors on the social sites: opening one sends the owner's Chrome to whatever address
 * it carries. One list; a host entry covers its subdomains, a path entry that path and below.
 */
const REDIRECTORS = [
  { host: 'l.facebook.com' }, { host: 'lm.facebook.com' }, { host: 'facebook.com', path: '/l.php' },
  { host: 'l.instagram.com' }, { host: 'l.threads.net' }, { host: 'out.reddit.com' },
  { host: 't.co' }, { host: 'lnkd.in' }, { host: 'linkedin.com', path: '/redir' }, { host: 'linkedin.com', path: '/safety/go' },
  { host: 'youtube.com', path: '/redirect' },
];
/**
 * Path segments (without a file extension: `logout.php` is `logout`) of pages that change the owner's state just by
 * being opened: log in or out, share or post, authorize an app, subscribe, settings. One list.
 */
const STATE_CHANGING_SEGMENTS =
  /^(logout|log_out|logoff|signout|sign_out|login|log_in|signin|intent|share|sharer|oauth|oauth2|dialog|subscription|subscriptions|subscription_center|subscribe|unsubscribe|settings)$/i;
/** How long one command of the browser may take before the proxy answers for it (above the daemon's 45 s page step). */
const SEND_DEADLINE_MS = 60_000;
/** A ref the agent may use: one of the page's own document (`e12`), never one inside a frame (`f1e3`). */
const REF = /^e\d+$/;
/** The most one call returns, in characters (a snapshot included): below what the CLI keeps out of the run's context. */
const MAX_READ_CHARS = 20_000;
/** Characters the daemon's tokenizer reads specially inside a word, or that end it. */
const UNSAFE_IN_WORD = /[\s"'`()[\]{}\\]/g;
/** Environment variables meant for the desktop app's own program, never for the upstream. */
const RUN_AS_NODE_VARS = ['ELECTRON_RUN_AS_NODE', 'ELECTRON_NO_ASAR'];
/** Why commands of the upstream that are not in `GRAMMAR` are refused. */
const REFUSED = {
  click: 'clicks are never sent: follow a link with `open <ref>`',
  press: 'key presses are never sent: scroll with `scroll down`',
  hover: 'pointer input is never sent',
  drag: 'pointer input is never sent',
  fill: 'it types into the page',
  type: 'it types into the page',
  select: 'it changes a form field',
  check: 'it changes a form field',
  uncheck: 'it changes a form field',
  upload: 'it uploads files',
  dialog: 'it answers a page dialog',
  download: 'it writes files',
  pdf: 'it writes files',
  eval: 'it runs code in the page',
  cdp: 'it sends raw browser commands',
  console: "it reads the page's console, which can hold the owner's session data",
  requests: "it reads the page's network traffic, which can hold the owner's session data",
  request: "it reads the page's network traffic, which can hold the owner's session data",
  reload: 'reloading is not reading',
  find: 'it reads the whole page, the owner\'s own areas included: use `snapshot`',
  screenshot: 'pixels of a part can hold the owner\'s own areas: use `snapshot`',
  tab: 'only `tab close` (your own tab) is offered',
  browser: "it reaches the owner's other browsers",
  help: 'the commands are in this tool\'s description',
};
/**
 * The command names a log entry may hold: the grammar's, those refused by name, and the proxy's own (`browser` for a
 * whole call, `proxy` for its start and end). Anything else the agent wrote first on a line (an address, a name) is
 * logged as `unknown`, so it never reaches the policy events, their prompts or the lessons.
 */
const GRAMMAR_COMMANDS = ['goto', 'open', 'back', 'forward', 'scroll', 'snapshot', 'get', 'wait', 'tab'];
const LOGGED_COMMANDS = new Set([...GRAMMAR_COMMANDS, ...Object.keys(REFUSED), BROWSER_TOOL, 'proxy']);
const loggedCommand = (command) => (LOGGED_COMMANDS.has(command) ? command : 'unknown');
const GRAMMAR = [
  'goto <url>                     opens a page of the social sites (in a tab of your own the first time)',
  'open <ref>                     follows the link <ref> of the last snapshot',
  'back | forward',
  'scroll down|up [<px>] | scroll top|bottom | scroll <ref>',
  `snapshot [<ref>] [--depth N] [--max N]   the page as an accessibility tree with refs (the one way to read it; at most ${MAX_READ_CHARS} characters)`,
  'get url',
  'wait <ms>                      at most 10000',
  'tab close                      closes your tab when you are done',
];

/** The command lines of a call, as the upstream reads them (a string, or an array of strings; split on line ends only). */
function commandLines(commands) {
  const entries = Array.isArray(commands) ? commands.map(String) : typeof commands === 'string' ? [commands] : [];
  return entries.flatMap((e) => e.split(/\r?\n/)).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

/**
 * Why the page at `url` may not be opened or read, or undefined when it may: anything but http and https, a user name
 * or password in it, a host outside `sites`, a redirector, or a page that changes the owner's state.
 */
function pageProblem(url, sites) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { code: 'not_web_address', reason: 'only http and https addresses are opened' };
  if (url.username || url.password) return { code: 'user_in_address', reason: 'an address with a user name or password is never opened' };
  const host = url.hostname.toLowerCase();
  if (!isSocialHost(host, sites)) return { code: 'not_social_site', host, reason: `${host} is not a social site: read it with the research browser, never the owner's Chrome` };
  const path = url.pathname.toLowerCase();
  const under = (h) => host === h || host.endsWith(`.${h}`);
  if (REDIRECTORS.some((r) => under(r.host) && (!r.path || path === r.path || path.startsWith(`${r.path}/`)))) {
    return { code: 'redirector', host, reason: `${host}${url.pathname} is a redirector: open the address it points to only if that is a social site` };
  }
  if (url.pathname.split('/').some((seg) => STATE_CHANGING_SEGMENTS.test(decodeURIComponent(seg).replace(/\.[a-z]+$/i, '')))) {
    return { code: 'account_page', host, reason: `${url.pathname} is a page that changes the owner's account (log in or out, share, authorize, settings)` };
  }
  return undefined;
}

/** The words of a line; text in double or single quotes is one word without them. */
function words(line) {
  return (line.match(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\S+/g) ?? []).map((w) => (/^(["']).*\1$/.test(w) ? w.slice(1, -1) : w));
}

/**
 * A web address the proxy may send, as `{ href, host }`, or `{ reason }`. `base`: the address of the page a relative
 * link is on. Refused: anything but http and https, user names or passwords in the address, backslashes and control
 * characters, and hosts outside `sites`. `href` holds no character the daemon's tokenizer reads specially.
 */
function checkedAddress(raw, sites, base) {
  if (typeof raw !== 'string' || !raw) return { code: 'bad_argument', reason: 'a web address is needed' };
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) return { code: 'not_web_address', reason: 'the address holds a backslash or a control character' };
  let url;
  try {
    url = base ? new URL(raw, base) : new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return { code: 'not_web_address', reason: 'that is not a web address' };
  }
  let problem;
  try {
    problem = pageProblem(url, sites);
  } catch {
    problem = { code: 'not_web_address', reason: 'that is not a web address' };
  }
  if (problem) return problem;
  const host = url.hostname.toLowerCase();
  const href = url.href.replace(UNSAFE_IN_WORD, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
  return { href, host };
}

/** Whether `host` is one of `sites` or below one of them (`www.reddit.com` is `reddit.com`). */
function isSocialHost(host, sites) {
  return sites.some((s) => host === s || host.endsWith(`.${s}`));
}

/** `--max N|all` and `--depth N` as canonical words, or a reason. */
function readFlags(flags, allowed) {
  const out = [];
  for (let i = 0; i < flags.length; i++) {
    const name = flags[i];
    const value = flags[i + 1];
    if (!allowed.includes(name)) return { reason: `${name} is not offered` };
    if (name === '--max' && /^[1-9]\d{0,4}$/.test(value ?? '') && Number(value) <= MAX_READ_CHARS) out.push(name, value);
    else if (name === '--depth' && /^[1-9]\d?$/.test(value ?? '')) out.push(name, value);
    else return { reason: `${name} takes a number${name === '--max' ? ` up to ${MAX_READ_CHARS}` : ''}` };
    i++;
  }
  return { flags: out };
}

/**
 * The plan for one agent line: `{ ok: true, command, send?, href?, page?, snapshot?, url?, closes? }` (`send`: the line
 * built for the upstream; `href`: the checked address a page command opens; `page`: it changes the page; `url`: answered
 * from the proxy's own check; `closes`: closes its tab) or `{ ok: false, command, code, reason, site? }` (`code`: the
 * fixed reason the log keeps). `state`: the address of the page, the refs of the snapshots served on it and those dropped
 * (`{ url, links: Map<ref, address|undefined>, dropped: Set<ref> }`).
 */
function plan(line, sites, state) {
  const [name = '', ...args] = words(line);
  const command = name.toLowerCase();
  const refused = (reason, site, code = 'not_offered') => ({ ok: false, command, code, reason, ...(site ? { site } : {}) });
  const knownRef = (ref) => REF.test(ref ?? '') && state.links.has(ref) && !state.dropped?.has(ref);
  const positional = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
  const flags = args.filter((a, i) => a.startsWith('--') || (i > 0 && args[i - 1].startsWith('--')));
  switch (command) {
    case 'goto': {
      if (args.length !== 1) return refused('goto takes one address', undefined, 'bad_argument');
      const a = checkedAddress(args[0], sites);
      return a.reason ? refused(a.reason, a.host, a.code) : { ok: true, command, href: a.href, page: true };
    }
    case 'open': {
      if (args.length !== 1 || !knownRef(args[0])) return refused('open takes a ref of the last snapshot (outside the page\'s banner, navigation, side areas and frames)', undefined, 'unknown_ref');
      const target = state.links.get(args[0]);
      if (target === ANY_LINK) return { ok: true, command, page: true };
      if (!target) return refused(`${args[0]} is not a link`, undefined, 'unknown_ref');
      const a = checkedAddress(target, sites, state.url);
      return a.reason ? refused(a.reason, a.host, a.code) : { ok: true, command, href: a.href, page: true };
    }
    case 'back':
    case 'forward':
      return args.length ? refused(`${command} takes nothing`) : { ok: true, command, send: command, page: true };
    case 'scroll': {
      const [what, px] = args;
      if (['down', 'up'].includes(what) && (px === undefined || /^[1-9]\d{0,4}$/.test(px)) && args.length <= 2) return { ok: true, command, send: ['scroll', what, ...(px ? [px] : [])].join(' ') };
      if (['top', 'bottom'].includes(what) && args.length === 1) return { ok: true, command, send: `scroll ${what}` };
      if (args.length === 1 && knownRef(what)) return { ok: true, command, send: `scroll ${what}` };
      return refused('scroll takes down|up [<px>], top|bottom, or a ref of the last snapshot', undefined, 'unknown_ref');
    }
    case 'snapshot': {
      if (positional.length > 1 || (positional[0] !== undefined && !knownRef(positional[0]))) return refused('snapshot takes at most one ref of the last snapshot', undefined, 'unknown_ref');
      const f = readFlags(flags, ['--depth', '--max']);
      return f.reason
        ? refused(f.reason, undefined, 'bad_argument')
        : { ok: true, command, send: ['snapshot', ...positional, ...f.flags].join(' '), snapshot: true, ...(positional[0] ? { scope: positional[0] } : {}) };
    }
    case 'get':
      return args.length === 1 && args[0] === 'url' ? { ok: true, command, url: true } : refused('get takes url only: read the page with `snapshot`');
    case 'wait':
      return args.length === 1 && /^\d{1,5}$/.test(args[0]) && Number(args[0]) <= 10_000 ? { ok: true, command, send: `wait ${Number(args[0])}` } : refused('wait takes a number of ms, at most 10000');
    case 'tab':
      if (args.length === 1 && args[0] === 'close') return { ok: true, command, closes: true };
      return refused(REFUSED.tab);
    default:
      return refused(REFUSED[command] ? `${command} is refused: ${REFUSED[command]}` : `${command || '(empty)'} is not a command of this tool`);
  }
}

/**
 * A snapshot's node lines without the owner's areas and frames: every banner, navigation, complementary and iframe node
 * and all it holds. Nothing but node lines is kept. Returns the text, the refs left (each with the address of its link,
 * undefined for anything but a link, and its head), the refs dropped, and the root node of the read (its ref and head).
 * A ref is read only from a node line's own attributes (the last), never its text.
 */
/** A node line's role and quoted name, without its indent: what a ref named when it was served. */
const headOf = (line) => (NODE_HEAD.exec(line)?.[0] ?? '').replace(/^\s*- /, '');

/** The first node of a read, which a scoped snapshot renders as its root: its own ref and head. */
function rootOf(text) {
  const line = text.split('\n').find((l) => NODE_LINE.test(l));
  if (!line) return undefined;
  const rest = line.slice(NODE_HEAD.exec(line)?.[0].length ?? line.length);
  const end = rest.search(/: |:$| \u2026$/);
  const ref = [...(end < 0 ? rest : rest.slice(0, end)).matchAll(/\[ref=((?:f\d+)?e\d+)\]/g)].at(-1)?.[1];
  return { ref, head: headOf(line) };
}

function withoutOwnerAreas(text) {
  const kept = [];
  const links = new Map();
  const dropped = new Set();
  const heads = new Map();
  const own = (line) => {
    const rest = line.slice(NODE_HEAD.exec(line)?.[0].length ?? line.length);
    const end = rest.search(/: |:$| \u2026$/);
    const attrs = end < 0 ? rest : rest.slice(0, end);
    // The node's own ref is the last of its attributes (the daemon writes it after the others, a url included).
    return {
      ref: [...attrs.matchAll(/\[ref=((?:f\d+)?e\d+)\]/g)].at(-1)?.[1],
      url: /^ \[url=(\S+?)\](?= \[|$)/.exec(attrs)?.[1],
    };
  };
  let dropBelow = -1;
  let cut = false;
  for (const line of text.split('\n')) {
    const node = NODE_LINE.exec(line);
    if (!node) {
      // Only node lines are returned: not the daemon's other output (its step lines, console notes, the page line),
      // and not text continuing a node over more lines.
      if (line.startsWith('\u2026 cut at')) cut = true;
      continue;
    }
    const indent = node[1].length;
    if (dropBelow >= 0 && indent > dropBelow) {
      const { ref } = own(line);
      if (ref) dropped.add(ref);
      continue;
    }
    dropBelow = -1;
    const { ref, url } = own(line);
    if (OWNER_LANDMARKS.test(line)) {
      dropBelow = indent;
      if (ref) dropped.add(ref);
      continue;
    }
    kept.push(line);
    if (ref) {
      links.set(ref, /^\s*- link\b/.test(line) ? url : undefined);
      heads.set(ref, headOf(line));
    }
  }
  if (cut) kept.push(`(cut: read a part with \`snapshot <ref>\`)`);
  return { text: kept.join('\n'), links, dropped, heads, root: rootOf(text) };
}

/**
 * Refs as an upfront check sees them: every ref may still come from a snapshot earlier in the same call, so only the
 * check at the line's turn (with the refs then served) decides; links are taken to be on the social sites.
 */
const ANY_LINK = Symbol('a link of a snapshot not served yet');
const ANY_REF = { has: (ref) => REF.test(ref), get: () => ANY_LINK };

/** The pause before one line, uniform in [min, max] ms. */
const pauseMs = (min, max) => Math.round(min + (max - min) * Math.random());

/** The wait until another page change fits `maxPerMinute` (0 when it does now), from the times of the last ones. */
function budgetWaitMs(times, now, maxPerMinute) {
  const recent = times.filter((t) => now - t < 60_000).sort((a, b) => a - b);
  return recent.length < maxPerMinute ? 0 : 60_000 - (now - recent[recent.length - maxPerMinute]);
}

/** The text of an upstream answer. */
const textOf = (result) => (result?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');

/** Calls `onMessage` with each JSON message of a stream of newline-delimited JSON, split on `\n` only (as MCP writes it). */
function onJsonLines(stream, onMessage) {
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    buffer += chunk;
    for (let nl = buffer.indexOf('\n'); nl >= 0; nl = buffer.indexOf('\n')) {
      const line = buffer.slice(0, nl).replace(/\r$/, '');
      buffer = buffer.slice(nl + 1);
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      onMessage(msg);
    }
  });
}

/** Runs the proxy for the config at `configPath` on this process's stdin and stdout. */
function main(configPath) {
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  const sites = config.sites;
  const sendDeadlineMs = config.sendDeadlineMs ?? SEND_DEADLINE_MS;
  /** Appends one entry to the log; false when it could not be written. */
  const log = (entry) => {
    try {
      appendFileSync(config.logPath, `${JSON.stringify({ at: new Date().toISOString(), ...entry, command: loggedCommand(entry.command) })}\n`);
      return true;
    } catch {
      return false;
    }
  };
  // Page changes of this run's earlier CLI attempts count against the budget too.
  const earlier = (() => {
    try {
      return existsSync(config.logPath) ? readFileSync(config.logPath, 'utf8').split('\n') : [];
    } catch {
      return []; // an unreadable log: no earlier page changes known (and nothing will be returned, see `log`)
    }
  })();
  const pageTimes = earlier.flatMap((l) => {
    try {
      const e = JSON.parse(l);
      return e && e.decision === 'allowed' && PAGE_COMMANDS.has(e.command) ? [Date.parse(e.at)] : [];
    } catch {
      return [];
    }
  });
  /** The proxy's own tab (`tabId`), the address of its page, and the refs of the snapshots served on it. */
  const state = { tabId: undefined, url: undefined, links: new Map(), dropped: new Set(), heads: new Map() };
  /** What this run of the proxy let through, for its `end` entry. */
  const served = { pages: 0, reads: 0 };
  log({ decision: 'start', command: 'proxy' });
  const newPage = (url) => {
    state.url = url;
    state.links = new Map();
    state.dropped = new Set();
    state.heads = new Map();
  };

  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !RUN_AS_NODE_VARS.includes(k.toUpperCase())));
  const upstream = spawn(config.upstream.command, config.upstream.args, {
    env, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
    ...(config.upstream.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
  });
  upstream.stdin.on('error', () => {}); // a closed upstream ends this process below, not an EPIPE throw
  upstream.on('exit', (code, signal) => process.exit(signal ? 1 : (code ?? 1)));
  upstream.on('error', (e) => {
    process.stderr.write(`social proxy: could not start the Browser MCP server: ${e.message}\n`);
    process.exit(1);
  });
  const toClient = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
  const toUpstream = (msg) => upstream.stdin.write(`${JSON.stringify(msg)}\n`);

  /**
   * Until when the call in progress is making progress: a pause or the page budget it waits out, or a command of the
   * browser within its deadline. The heartbeat is written only until then, so a stuck call goes quiet.
   */
  let progressUntil = 0;
  const progressFor = (ms) => (progressUntil = Math.max(progressUntil, Date.now() + ms));
  const sleep = (ms) => {
    progressFor(ms);
    return new Promise((r) => setTimeout(r, ms));
  };

  /** Requests the proxy sends upstream itself, by id. Each is answered within `sendDeadlineMs`, by the browser or as an error. */
  const own = new Map();
  let ownSeq = 0;
  const send = (commands) =>
    new Promise((resolve) => {
      const id = `bif-social-${++ownSeq}`;
      progressFor(sendDeadlineMs);
      const timer = setTimeout(() => {
        own.delete(id);
        resolve({ content: [{ type: 'text', text: 'no answer in time' }], isError: true });
      }, sendDeadlineMs);
      own.set(id, (answer) => {
        clearTimeout(timer);
        resolve(answer.result ?? { content: [{ type: 'text', text: answer.error?.message ?? 'no answer' }], isError: true });
      });
      toUpstream({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: BROWSER_TOOL, arguments: { commands } } });
    });

  /** Sends `commands` on the proxy's own tab: the daemon makes that tab current first, whatever the session's is. */
  const onOwnTab = (commands) => send(`tab select ${state.tabId}\n${commands}`);

  /** Where the proxy's own page is now and whether it may be read: `{ ok, url?, host? }`. */
  async function pageNow() {
    const answer = await onOwnTab('get url');
    const url = answer.isError ? undefined : textOf(answer).split('\n').map((l) => l.trim()).find((l) => /^(https?:|about:)/.test(l));
    if (!url) return { ok: false, host: 'a page that is not a web address' };
    let problem;
    try {
      problem = pageProblem(new URL(url), sites);
    } catch {
      problem = { reason: 'not a web address' };
    }
    return problem ? { ok: false, url, host: problem.host ?? 'a page that is not a web address' } : { ok: true, url, host: new URL(url).hostname.toLowerCase() };
  }

  /** Leaves a page of its own tab that may not be read: back, and the tab is closed when that is no readable page either. */
  async function leave() {
    pageTimes.push(Date.now());
    await onOwnTab('back');
    const back = await pageNow();
    if (back.ok) newPage(back.url);
    else await closeOwnTab();
  }

  /** Closes the proxy's own tab (by its id: never another). */
  async function closeOwnTab() {
    const answer = state.tabId === undefined ? undefined : await send(`tab close ${state.tabId}`);
    state.tabId = undefined;
    newPage(undefined);
    return answer;
  }

  /** A browser error as the agent sees it: a fixed status, never the browser's own words. */
  const fixedError = (command, result) => {
    const said = textOf(result);
    const status = (config.errorStatuses ?? []).find((e) => new RegExp(e.pattern, 'i').test(said))?.text;
    return `✗ ${command}: ${status ?? 'the browser could not do that'}.`;
  };

  /** One line, run: the text the agent gets, and whether the call stops there. */
  async function runLine(line, p, pause) {
    const refuse = (site, code, text) => {
      log({ decision: 'blocked', command: p.command, ...(site ? { site } : {}), detail: code });
      return { text, stop: true };
    };
    const allowed = (site) => log({ decision: 'allowed', command: p.command, ...(site ? { site } : {}), detail: `after a ${pause} ms pause` });
    if (p.closes) {
      if (state.tabId === undefined) return { text: '✓ tab close (no tab of its own was open)', stop: false };
      const answer = await closeOwnTab();
      if (!allowed()) return { text: '✗ the log could not be written: nothing more is run.', stop: true };
      return answer.isError ? { text: fixedError(p.command, answer), stop: true } : { text: '✓ tab close', stop: false };
    }
    if (p.command !== 'goto' && state.tabId === undefined) {
      return refuse(undefined, 'no_own_page', `✗ ${p.command}: open a page with \`goto\` first (the proxy never reads a tab it did not open).`);
    }
    let result;
    if (state.tabId === undefined) {
      // The first page: a blank tab of the proxy's own first, whose id binds every later line to it.
      const opened = await send('tab new');
      const id = /\btab (\d+)\b/.exec(textOf(opened).split('\n').find((l) => l.startsWith('✓ tab new')) ?? '')?.[1];
      if (opened.isError || !id) return refuse(undefined, 'browser_error', opened.isError ? fixedError(p.command, opened) : `✗ ${p.command}: the browser opened no tab of its own.`);
      state.tabId = Number(id);
    }
    {
      if (!p.page && !p.url) {
        // Where the page is before it is read: a page can move by itself (a script, a refresh).
        const before = await pageNow();
        if (!before.ok) {
          await leave();
          return refuse(before.host, 'left_page', `✗ ${p.command}: the page had moved to ${before.host}, which may not be read, so the proxy left it. Nothing after it was run.`);
        }
        if (before.url !== state.url) newPage(before.url);
      }
      // Planned again now that the page is known: a ref of a document that is gone is never sent.
      const now = plan(line, sites, state);
      if (!now.ok) return refuse(now.site, now.code, `✗ ${now.command}: ${now.reason}. Nothing after it was run.`);
      if (!now.url) result = await onOwnTab(now.page ? (now.href ? `goto ${now.href}` : now.command) : now.send);
    }
    // Where the page is after the command, whatever it answered: nothing of a page that may not be read is returned.
    const after = await pageNow();
    if (!after.ok) {
      await leave();
      return refuse(after.host, 'left_page', `✗ ${p.command}: the page went to ${after.host}, which may not be read, so the proxy left it. Nothing after it was run.`);
    }
    // A page that moved while it was read: what was read is of a social page, but its refs may be of either document.
    const moved = !p.page && after.url !== state.url;
    if (p.page || moved) newPage(after.url);
    if (result?.isError) return refuse(after.host, 'browser_error', fixedError(p.command, result));
    let text = p.page ? `✓ ${p.command} — ${after.url}` : p.url ? after.url : `✓ ${p.send}`;
    let read;
    if (p.snapshot) {
      read = withoutOwnerAreas(textOf(result));
      const scope = p.scope;
      if (scope && (moved || read.root?.ref !== scope || read.root?.head !== state.heads.get(scope))) {
        // A part read by a ref that no longer names what it named when it was served (the page moved, or a reload
        // numbered its nodes anew): it may be any node, one of the owner's areas included, rendered without its parent.
        return refuse(after.host, 'stale_ref', `✗ ${p.command}: ${scope} no longer names the part it named, so nothing of it is returned: take a new full snapshot.`);
      }
      text = moved ? `${read.text}\n(the page moved while it was read: take a new snapshot before using refs)` : read.text;
      if (moved) read = undefined;
    }
    // Written before anything of the page is returned; nothing is returned when it cannot be written.
    if (!allowed(after.host)) return { text: `✗ ${p.command}: the log could not be written, so nothing of the page is returned.`, stop: true };
    served[p.page ? 'pages' : 'reads']++;
    if (read) {
      for (const [ref, url] of read.links) state.links.set(ref, url);
      for (const [ref, head] of read.heads) state.heads.set(ref, head);
      for (const ref of read.dropped) state.dropped.add(ref);
    }
    return { text, stop: false };
  }

  async function runBrowserCall(id, params) {
    const lines = commandLines(params.arguments?.commands);
    if (lines.length > MAX_LINES_PER_CALL) {
      log({ decision: 'blocked', command: 'browser', detail: 'too_many_lines' });
      return refuse(id, `At most ${MAX_LINES_PER_CALL} command lines per call: social browsing goes one step at a time.`);
    }
    // What can be refused before anything runs is: a command outside the grammar, an address that is not allowed.
    const refusedNow = lines.map((line) => plan(line, sites, { url: state.url, links: ANY_REF })).find((p) => !p.ok);
    if (refusedNow) {
      log({ decision: 'blocked', command: refusedNow.command, ...(refusedNow.site ? { site: refusedNow.site } : {}), detail: refusedNow.code });
      return refuse(id, `Nothing was run. ✗ ${refusedNow.command}: ${refusedNow.reason}.`);
    }
    const content = [];
    let isError = false;
    let returned = 0;
    for (const line of lines) {
      // Planned when its turn comes: a ref must be from the snapshots served on this page.
      const p = plan(line, sites, state);
      if (!p.ok) {
        log({ decision: 'blocked', command: p.command, ...(p.site ? { site: p.site } : {}), detail: p.code });
        content.push({ type: 'text', text: `✗ ${p.command}: ${p.reason}. Nothing after it was run.` });
        isError = true;
        break;
      }
      const pause = pauseMs(config.minActionDelayMs, config.maxActionDelayMs);
      await sleep(pause);
      if (p.page) {
        const wait = budgetWaitMs(pageTimes, Date.now(), config.maxPagesPerMinute);
        if (wait > 0) {
          log({ decision: 'paused', command: p.command, detail: `page budget: waited ${wait} ms` });
          await sleep(wait);
        }
        pageTimes.push(Date.now());
      }
      const ran = await runLine(line, p, pause);
      // One budget for everything a call returns: the CLI keeps a larger result out of the run's context, in a file
      // a social run cannot open.
      if (returned + ran.text.length > MAX_READ_CHARS) {
        content.push({ type: 'text', text: `✗ ${p.command}: this call has returned what one call may (${MAX_READ_CHARS} characters): read less per call.` });
        isError = true;
        break;
      }
      returned += ran.text.length;
      content.push({ type: 'text', text: ran.text });
      if (ran.stop) {
        isError = true;
        break;
      }
    }
    toClient({ jsonrpc: '2.0', id, result: { content, ...(isError ? { isError: true } : {}) } });
  }

  const listing = new Set();
  let queue = Promise.resolve();
  /** Calls received and not answered yet. */
  let busy = 0;
  const refuse = (id, text) => toClient({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError: true } });

  onJsonLines(process.stdin, (msg) => {
    if (msg.method === 'tools/list' && msg.id !== undefined) listing.add(msg.id);
    if (msg.method === 'tools/call' && msg.id !== undefined) {
      const params = msg.params ?? {};
      if (params.name !== BROWSER_TOOL) {
        log({ decision: 'blocked', command: 'unknown', detail: 'not_offered' });
        return refuse(msg.id, `The social browser offers only the \`${BROWSER_TOOL}\` tool.`);
      }
      const heartbeat = setInterval(() => {
        if (Date.now() < progressUntil) writeHeartbeat(config.heartbeatPath);
      }, 5_000);
      busy++;
      queue = queue
        .then(() => {
          progressFor(0);
          writeHeartbeat(config.heartbeatPath);
          return runBrowserCall(msg.id, params);
        })
        .catch((e) => refuse(msg.id, `social proxy error: ${e.message}`))
        .finally(() => {
          busy--;
          clearInterval(heartbeat);
        });
      return;
    }
    toUpstream(msg);
  });
  // A clean end: the CLI stops the server (Claude Code 2.1.332 sends SIGINT at exit; it does not close stdin first) or
  // closes its input while no call is in flight. The `end` entry says what this run of the proxy served, for the
  // owner-session flag; stopped during a call, it writes none, and the run stays private.
  const end = () => {
    if (busy === 0) log({ decision: 'end', command: 'proxy', pages: served.pages, reads: served.reads });
    process.exit(0);
  };
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, end);
  process.stdin.on('end', () => void queue.finally(end));

  onJsonLines(upstream.stdout, (msg) => {
    const mine = msg.id !== undefined && msg.method === undefined ? own.get(msg.id) : undefined;
    if (mine) {
      own.delete(msg.id);
      return mine(msg);
    }
    // An answer to one of the proxy's own requests that came after its deadline: dropped, never passed on.
    if (typeof msg.id === 'string' && msg.id.startsWith('bif-social-')) return;
    if (msg.method === undefined && listing.delete(msg.id) && Array.isArray(msg.result?.tools)) {
      msg.result.tools = msg.result.tools.filter((t) => t.name === BROWSER_TOOL);
      for (const tool of msg.result.tools) {
        tool.description =
          "Reads social and community sites in the owner's own Chrome, logged in as the owner, read only. One command per line " +
          `(at most ${MAX_LINES_PER_CALL}), run one at a time with a pause before each, at most ${config.maxPagesPerMinute} page changes a minute. ` +
          `Only these sites (and their subdomains): ${sites.join(', ')}; never a link redirector or a page that changes the account (log out, share, settings). ` +
          'Nothing types, clicks or presses keys: follow a link with `open <ref>`, and buttons such as "See more" cannot be pressed. ' +
          `The page's banner, navigation and side areas (the owner's own) are left out of snapshots.\n${GRAMMAR.join('\n')}`;
        tool.inputSchema = { type: 'object', properties: { commands: { type: 'string', description: 'Command lines, one per line' } }, required: ['commands'] };
      }
    }
    toClient(msg);
  });
}

/** Marks a call in progress (BIF touches the run's idle watchdog while this file is fresh). */
function writeHeartbeat(path) {
  try {
    if (path) writeFileSync(path, String(Date.now()));
  } catch {
    // best effort
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv[2]);
