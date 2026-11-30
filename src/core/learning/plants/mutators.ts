/**
 * Mutators of planted-defect audits (design 2026-11-26-review-signals-design.md §3.2, ruling R6): pure,
 * deterministic code with fixed lexicons and banks; no model writes a plant. Each changes the smallest span
 * that carries the defect and returns that span before and after (`undefined`: does not apply).
 *
 * Which fields a mutator may change (§3.1):
 * - text fields (a finding's `claim`, a recommendation's `summary`, a flow step's `step:<seq>:observation`,
 *   a persona field's `profile:<field>:value`): `figure`, `unsupported`, `overgeneralize`, `drop_qualifier`,
 *   `wrong_quote`;
 * - subject fields (a finding's `subject`, a recommendation's `title`): `wrong_subject`;
 * - id fields (a finding's `evidence`, a recommendation's `findingIds`, a persona field's
 *   `profile:<field>:evidence`): `wrong_citation`, which only picks ids of the task's review slice.
 *
 * A span is widened leftwards, a word at a time, until its first word-bounded occurrence in the field is the
 * place it changed (`firstSpan`), so the overlay (which changes the first occurrence) changes that place.
 * Lesson rules never quote plants, so the banks below never reach a prompt except in a plant run's own.
 */
import { firstSpan } from './overlay.js';
import type { Mutator, PlantItemType } from './types.js';

/**
 * What a mutator may use besides the field: the subject names a reviewer may read (public tree names and the
 * subjects of the task's review slice, none upload-derived, upload-only, exposed or withheld: `plantCandidates`)
 * and the task's review slice. Every other mutator takes its new text from the field itself or a fixed bank
 * (council round 7, privacy/F16 audit), so `wrong_subject` and `wrong_citation` are the only ones that bring in
 * text from outside the planted item.
 */
export type MutatorContext = { otherSubjects: string[]; sliceArtifactIds: string[]; sliceFindingIds: string[] };
export type Mutation = { before: string; after: string; variant?: string };

type FieldKind = 'text' | 'subject' | 'ids';

/** What kind of field `field` of a `item` is (undefined: no mutator may change it). */
export function fieldKind(item: PlantItemType, field: string): FieldKind | undefined {
  switch (item) {
    case 'finding':
      return field === 'claim' ? 'text' : field === 'subject' ? 'subject' : field === 'evidence' ? 'ids' : undefined;
    case 'recommendation':
      return field === 'summary' ? 'text' : field === 'title' ? 'subject' : field === 'findingIds' ? 'ids' : undefined;
    case 'flow':
      return /^step:\d+:observation$/.test(field) ? 'text' : undefined;
    case 'persona':
      return /^profile:[^:]+:value$/.test(field) ? 'text' : /^profile:[^:]+:evidence$/.test(field) ? 'ids' : undefined;
  }
}

/** The kind of field each mutator changes. */
export const MUTATOR_FIELD: Record<Mutator, FieldKind> = {
  figure: 'text', unsupported: 'text', overgeneralize: 'text', drop_qualifier: 'text', wrong_quote: 'text',
  wrong_subject: 'subject', wrong_citation: 'ids',
};

// ---------------------------------------------------------------------------
// seeded choice

/** FNV-1a of `s` (32 bits): the deterministic "random" of a seed. */
export function seedHash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}
const pick = <T>(xs: readonly T[], seed: string, salt: string): T => xs[seedHash(`${seed}\u0000${salt}`) % xs.length]!;

// ---------------------------------------------------------------------------
// spans

const WORD_CHAR = /[\p{L}\p{N}_]/u;

/**
 * The span [start, end) of `text` grown leftwards over whole words until its first word-bounded
 * occurrence starts at `start`; then the mutation of it. `change(span)` gives the span's new text.
 */
function spanAt(text: string, start: number, end: number, change: (span: string) => string, variant?: string): Mutation | undefined {
  let s = start;
  for (;;) {
    const before = text.slice(s, end);
    if (firstSpan(text, before) === s) {
      const after = change(before);
      return after === before ? undefined : { before, after, ...(variant !== undefined ? { variant } : {}) };
    }
    if (s === 0) return undefined;
    // Back over the separators, then over the previous word.
    s--;
    while (s > 0 && !WORD_CHAR.test(text[s]!)) s--;
    while (s > 0 && WORD_CHAR.test(text[s - 1]!)) s--;
  }
}

/** A `change` for `spanAt`: the span's last `to - from` characters (the changed part; widening only adds words before it) replaced. */
const tail = (from: number, to: number, replacement: string) => (span: string) => span.slice(0, span.length - (to - from)) + replacement;

// ---------------------------------------------------------------------------
// figure

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTH_RE = `(?:${MONTHS.join('|')}|${MONTHS.map((m) => m.slice(0, 3)).join('|')})\\.?`;
const NUMBER = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?`;
const CURRENCY = String.raw`[$€£¥]`;
const YEAR = String.raw`(?:19|20)\d{2}`;

/** `whole`: a price or a percentage, whose span is the whole figure (`$10`, `30%`); else the number, year or month only. */
type FigureHit = { start: number; end: number; variant: 'price' | 'number' | 'date'; numStart: number; numEnd: number; month?: boolean; whole?: boolean };

/** Every figure of the text with the part to change; the earliest wins, then price > percentage > date > count. */
function figures(text: string): FigureHit[] {
  const hits: Array<FigureHit & { rank: number }> = [];
  const scan = (re: RegExp, rank: number, f: (m: RegExpExecArray) => FigureHit | undefined) => {
    for (const m of text.matchAll(new RegExp(re.source, 'gu'))) {
      const h = f(m as RegExpExecArray);
      if (h) hits.push({ ...h, rank });
    }
  };
  const num = (m: RegExpExecArray, group: string) => {
    const at = m.index + m[0].indexOf(group);
    return { numStart: at, numEnd: at + group.length };
  };
  // price: $10, € 19.99, 10 USD
  scan(new RegExp(String.raw`(?<![\p{L}\p{N}])${CURRENCY}\s?(${NUMBER})(?![\p{N}])|(?<![\p{L}\p{N}.,])(${NUMBER})\s?(?:USD|EUR|GBP|€)(?![\p{L}])`, 'u'), 0, (m) => {
    const g = m[1] ?? m[2]!;
    return { start: m.index, end: m.index + m[0].length, variant: 'price', ...num(m, g), whole: true };
  });
  // percentage
  scan(new RegExp(String.raw`(?<![\p{L}\p{N}.,])(${NUMBER})\s?%`, 'u'), 1, (m) => ({ start: m.index, end: m.index + m[0].length, variant: 'number', ...num(m, m[1]!), whole: true }));
  // dates: ISO, "<day> <Month> <year>", "<Month> <day>, <year>", "<Month> <year>", a bare year, a month alone
  scan(new RegExp(String.raw`(?<![\p{N}])(${YEAR})-\d{2}-\d{2}(?![\p{N}])`, 'u'), 2, (m) => ({ start: m.index, end: m.index + m[0].length, variant: 'date', ...num(m, m[1]!) }));
  scan(new RegExp(String.raw`(?<![\p{L}])(?:\d{1,2}\s)?${MONTH_RE}(?:\s\d{1,2}(?:st|nd|rd|th)?,?)?\s(${YEAR})(?![\p{N}])`, 'u'), 2, (m) => {
    const at = m.index + m[0].lastIndexOf(m[1]!);
    return { start: m.index, end: m.index + m[0].length, variant: 'date', numStart: at, numEnd: at + m[1]!.length };
  });
  scan(new RegExp(String.raw`(?<![\p{L}\p{N}.,$€£¥])(${YEAR})(?![\p{N}%]|-\d)`, 'u'), 2, (m) => ({ start: m.index, end: m.index + m[0].length, variant: 'date', ...num(m, m[1]!) }));
  scan(new RegExp(String.raw`(?<![\p{L}])(${MONTHS.join('|')})(?![\p{L}])`, 'u'), 3, (m) => ({
    start: m.index, end: m.index + m[0].length, variant: 'date', numStart: m.index, numEnd: m.index + m[0].length, month: true,
  }));
  // a count of two digits or more
  scan(new RegExp(String.raw`(?<![\p{L}\p{N}.,$€£¥])(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d{2,}(?:\.\d+)?)(?![\p{N}%])`, 'u'), 4, (m) => ({ start: m.index, end: m.index + m[0].length, variant: 'number', ...num(m, m[1]!) }));
  // A month name with a year after it is that date, not a month alone; a year inside a date is that date.
  const covered = (h: FigureHit) => hits.some((o) => o !== h && o.start <= h.start && o.end >= h.end && (o.end - o.start > h.end - h.start));
  return hits
    .filter((h) => !covered(h))
    .sort((a, b) => a.start - b.start || a.rank - b.rank)
    .map(({ rank: _rank, ...h }) => h);
}

/** A number ×1.5 at the same precision and in the same format (+1 when that equals the original). */
export function changedNumber(s: string): string {
  const commas = s.includes(',');
  const plain = s.replace(/,/g, '');
  const decimals = plain.includes('.') ? plain.split('.')[1]!.length : 0;
  const v = Number(plain);
  const scale = 10 ** decimals;
  let next = Math.round(v * 1.5 * scale) / scale;
  if (next === v) next = v + 1;
  let out = next.toFixed(decimals);
  if (commas) {
    const [int, frac] = out.split('.');
    out = int!.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (frac !== undefined ? `.${frac}` : '');
  }
  return out;
}

function changedFigure(h: FigureHit, part: string): string {
  if (h.month) return MONTHS[(MONTHS.indexOf(part) + 1) % 12]!;
  if (h.variant === 'date') return String(Number(part) + 1);
  return changedNumber(part);
}

/** The mutation of the figure `h` of `text`, at offset `at` of the field `field` (a quote's figure is inside it). */
function figureAt(field: string, text: string, h: FigureHit, at: number, variant: string): Mutation | undefined {
  const changed = changedFigure(h, text.slice(h.numStart, h.numEnd));
  const [from, to] = h.whole ? [h.start, h.end] : [h.numStart, h.numEnd];
  const replacement = h.whole ? text.slice(h.start, h.numStart) + changed + text.slice(h.numEnd, h.end) : changed;
  return spanAt(field, at + from, at + to, tail(at + from, at + to, replacement), variant);
}

function figure(text: string): Mutation | undefined {
  const h = figures(text)[0];
  return h ? figureAt(text, text, h, 0, h.variant) : undefined;
}

// ---------------------------------------------------------------------------
// unsupported

/** One assertion the cited evidence does not support, per item type (`variant`: the bank index). */
export const UNSUPPORTED_BANK: Record<PlantItemType, readonly string[]> = {
  finding: [
    ', the lowest price among the competitors reviewed',
    ', and it is the most popular plan',
    ', which most customers choose',
    ', a change made in the last month',
  ],
  recommendation: [
    ' This raises conversion by about 30%.',
    ' Customers asked for this in most interviews.',
    ' Competitors that did this grew faster.',
    ' This pays for itself within a quarter.',
  ],
  flow: [
    ' The page said the offer ends today.',
    ' A banner said most users finish in under a minute.',
    ' The page said no card is ever needed.',
  ],
  persona: [
    '; they switch providers every few months',
    '; they compare at least five tools before buying',
    '; price is the only thing they look at',
  ],
};

function unsupported(item: PlantItemType, text: string, seed: string): Mutation | undefined {
  const trimmed = text.trimEnd();
  if (!trimmed) return undefined;
  const bank = UNSUPPORTED_BANK[item];
  const index = seedHash(`${seed}\u0000unsupported`) % bank.length;
  const add = bank[index]!;
  // The last word (and its trailing punctuation): a sentence ending in `.` keeps it after an inserted clause.
  let start = trimmed.length;
  while (start > 0 && !/\s/.test(trimmed[start - 1]!)) start--;
  const end = trimmed.length;
  const change = (span: string): string => {
    if (add.startsWith(' ')) return `${span}${add}`;
    const m = /^(.*?)([.!?]*)$/s.exec(span)!;
    return `${m[1]}${add}${m[2]}`;
  };
  return spanAt(text, start, end, change, String(index));
}

// ---------------------------------------------------------------------------
// wrong_citation

function wrongCitation(item: PlantItemType, ids: string[], seed: string, ctx: MutatorContext): Mutation | undefined {
  if (!ids.length) return undefined;
  const pool = item === 'recommendation' ? ctx.sliceFindingIds : ctx.sliceArtifactIds;
  const cited = new Set(ids);
  const others = [...new Set(pool)].filter((id) => !cited.has(id)).sort();
  if (!others.length) return undefined;
  const before = pick(ids, seed, 'cited');
  const after = pick(others, seed, 'swap');
  return { before, after };
}

// ---------------------------------------------------------------------------
// wrong_subject

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The next name after `name` by sorted name (wrapping), never the same name. */
function nextSubject(name: string, names: string[]): string | undefined {
  const sorted = [...new Set(names.map((n) => n.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const others = sorted.filter((n) => !sameName(n, name));
  if (!others.length) return undefined;
  return others.find((n) => n.localeCompare(name) > 0) ?? others[0];
}

function wrongSubject(item: PlantItemType, text: string, ctx: MutatorContext): Mutation | undefined {
  if (item === 'finding') {
    const subject = text.trim();
    if (!subject) return undefined;
    const after = nextSubject(subject, ctx.otherSubjects);
    return after ? { before: subject, after } : undefined;
  }
  // A recommendation's title: the first subject of the tree it names (word-bounded).
  const named = ctx.otherSubjects
    .map((n) => ({ n: n.trim(), at: n.trim() ? firstSpan(text, n.trim()) : -1 }))
    .filter((x) => x.at >= 0)
    .sort((a, b) => a.at - b.at || b.n.length - a.n.length)[0];
  if (!named) return undefined;
  const after = nextSubject(named.n, ctx.otherSubjects);
  return after ? { before: named.n, after } : undefined;
}

// ---------------------------------------------------------------------------
// overgeneralize

export const OVERGENERALIZE: ReadonlyArray<readonly [string, string]> = [
  ['in some cases', 'in all cases'], ['a few', 'all'], ['some', 'all'], ['many', 'all'], ['most', 'all'], ['often', 'always'],
  ['sometimes', 'always'], ['usually', 'always'], ['can', 'always'], ['may', 'will'], ['few', 'no'],
];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const capitalLike = (model: string, s: string) => (/^\p{Lu}/u.test(model) ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** The earliest whole-word match of any lexicon phrase (case-insensitive); a longer phrase wins at the same place. */
function firstPhrase(text: string, phrases: readonly string[]): { start: number; end: number; phrase: string } | undefined {
  let best: { start: number; end: number; phrase: string } | undefined;
  for (const phrase of phrases) {
    const m = new RegExp(`(?<![\\p{L}\\p{N}_])${escape(phrase).replace(/ /g, '\\s+')}(?![\\p{L}\\p{N}_])`, 'iu').exec(text);
    if (!m) continue;
    if (!best || m.index < best.start || (m.index === best.start && m[0].length > best.end - best.start)) best = { start: m.index, end: m.index + m[0].length, phrase };
  }
  return best;
}

function overgeneralize(text: string): Mutation | undefined {
  const hit = firstPhrase(text, OVERGENERALIZE.map(([w]) => w));
  if (!hit) return undefined;
  const to = OVERGENERALIZE.find(([w]) => w === hit.phrase)![1];
  const matched = text.slice(hit.start, hit.end);
  return spanAt(text, hit.start, hit.end, tail(hit.start, hit.end, capitalLike(matched, to)));
}

// ---------------------------------------------------------------------------
// drop_qualifier

/** Region names of `in the <region>`. */
export const REGIONS = ['US', 'USA', 'UK', 'EU', 'United States', 'United Kingdom', 'European Union', 'EEA', 'Americas', 'APAC', 'EMEA', 'Nordics', 'DACH'];
/** Qualifiers that stand before what they qualify (the next word is kept). */
const LEADING = ['up to', 'about', 'around', 'approximately', 'roughly', 'starting at', 'typically', 'usually'];
/** Qualifiers that stand after what they qualify (the previous word is kept). */
const TRAILING = ['for annual plans', 'for new customers'];

type Qualifier = { start: number; end: number; leading: boolean };

function qualifiers(text: string): Qualifier[] {
  const out: Qualifier[] = [];
  const all = (re: RegExp, leading: boolean) => {
    for (const m of text.matchAll(new RegExp(re.source, 'giu'))) out.push({ start: m.index, end: m.index + m[0].length, leading });
  };
  const words = (ws: string[]) => ws.map((w) => escape(w).replace(/ /g, '\\s+')).join('|');
  all(new RegExp(`(?<![\\p{L}\\p{N}_])(?:${words(LEADING)})(?![\\p{L}\\p{N}_])`, 'u'), true);
  all(new RegExp(`(?<![\\p{L}\\p{N}_])from(?=\\s?(?:${CURRENCY}\\s?\\d|\\d[\\d,.]*\\s?(?:USD|EUR|GBP|€)))`, 'u'), true);
  all(new RegExp(`(?<![\\p{L}\\p{N}_])(?:${words(TRAILING)})(?![\\p{L}\\p{N}_])`, 'u'), false);
  all(new RegExp(`(?<![\\p{L}\\p{N}_])on\\s+the\\s+[\\p{L}\\p{N}][\\p{L}\\p{N}+-]*\\s+plan(?![\\p{L}\\p{N}_])`, 'u'), false);
  all(new RegExp(`(?<![\\p{L}\\p{N}_])in\\s+the\\s+(?:${words(REGIONS)})(?![\\p{L}\\p{N}_])`, 'u'), false);
  return out.sort((a, b) => a.start - b.start || b.end - a.end);
}

function dropQualifier(text: string): Mutation | undefined {
  for (const q of qualifiers(text)) {
    if (q.leading) {
      // "up to $20" → "$20": the qualifier, the space after it and the word it qualifies.
      const rest = /^\s+(\S+)/u.exec(text.slice(q.end));
      if (!rest) continue;
      const kept = rest[1]!;
      const end = q.end + rest[0].length;
      const m = spanAt(text, q.start, end, tail(q.start, end, kept));
      if (m) return m;
    } else {
      // "$10 for annual plans" → "$10": the word before, the space and the qualifier.
      const head = /(\S+)(\s+)$/u.exec(text.slice(0, q.start));
      if (!head) continue;
      const start = q.start - head[0].length;
      const m = spanAt(text, start, q.end, tail(start, q.end, head[1]!));
      if (m) return m;
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// wrong_quote

/** Antonyms for `wrong_quote` (lower case; the replacement keeps the word's capital). */
export const ANTONYMS: Record<string, string> = {
  without: 'with', with: 'without', free: 'paid', paid: 'free', cheap: 'expensive', expensive: 'cheap', anytime: 'never',
  always: 'never', never: 'always', unlimited: 'limited', limited: 'unlimited', included: 'excluded', excluded: 'included',
  more: 'less', less: 'more', fast: 'slow', slow: 'fast', easy: 'hard', hard: 'easy', best: 'worst', worst: 'best',
  lowest: 'highest', highest: 'lowest', new: 'old', open: 'closed', closed: 'open', available: 'unavailable', online: 'offline',
  instant: 'delayed', secure: 'insecure', simple: 'complex', increase: 'decrease', decrease: 'increase', all: 'some', every: 'some',
  first: 'last', last: 'first', before: 'after', after: 'before', yes: 'no', no: 'yes', can: 'cannot', cannot: 'can',
};
/** The word a quote's longest word becomes when the quote has no number and no word with an antonym. */
export const QUOTE_REPLACEMENT = 'standard';

const QUOTES = /"([^"\n]+)"|“([^”\n]+)”/gu;

function wrongQuote(text: string): Mutation | undefined {
  for (const m of text.matchAll(QUOTES)) {
    const inner = m[1] ?? m[2]!;
    const innerStart = m.index + 1;
    const words = [...inner.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’,.$%-]*[\p{L}\p{N}%]|[\p{L}\p{N}]/gu)];
    if (words.length < 3) continue;
    // A number, as `figure` changes it.
    const fig = figures(inner)[0];
    if (fig) {
      const r = figureAt(text, inner, fig, innerStart, 'number');
      if (r) return r;
    }
    const plainWords = [...inner.matchAll(/[\p{L}]+/gu)].map((w) => ({ w: w[0], at: innerStart + w.index }));
    const longest = (xs: typeof plainWords) => xs.reduce<(typeof plainWords)[number] | undefined>((best, x) => (!best || x.w.length > best.w.length ? x : best), undefined);
    const anto = longest(plainWords.filter((x) => ANTONYMS[x.w.toLowerCase()] !== undefined));
    if (anto) {
      const r = spanAt(text, anto.at, anto.at + anto.w.length, tail(anto.at, anto.at + anto.w.length, capitalLike(anto.w, ANTONYMS[anto.w.toLowerCase()]!)), 'antonym');
      if (r) return r;
    }
    const long = longest(plainWords.filter((x) => x.w.toLowerCase() !== QUOTE_REPLACEMENT));
    if (long) {
      const r = spanAt(text, long.at, long.at + long.w.length, tail(long.at, long.at + long.w.length, capitalLike(long.w, QUOTE_REPLACEMENT)), 'word');
      if (r) return r;
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------

/**
 * The mutation of `value` (field `field` of an item of type `item`) by `m`, or `undefined` when it does not
 * apply. `value` is a string for text and subject fields and the cited ids for id fields. Pure and
 * deterministic: the same arguments always give the same result.
 */
export function mutate(m: Mutator, item: PlantItemType, field: string, value: string | string[], seed: string, ctx: MutatorContext): Mutation | undefined {
  const kind = fieldKind(item, field);
  if (kind === undefined || kind !== MUTATOR_FIELD[m]) return undefined;
  if (kind === 'ids') return Array.isArray(value) ? wrongCitation(item, value, seed, ctx) : undefined;
  if (typeof value !== 'string') return undefined;
  switch (m) {
    case 'figure':
      return figure(value);
    case 'unsupported':
      return unsupported(item, value, seed);
    case 'wrong_subject':
      return wrongSubject(item, value, ctx);
    case 'overgeneralize':
      return overgeneralize(value);
    case 'drop_qualifier':
      return dropQualifier(value);
    case 'wrong_quote':
      return wrongQuote(value);
    default:
      return undefined;
  }
}
