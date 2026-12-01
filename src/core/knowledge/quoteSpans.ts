import { squashText } from './extract/normalize.js';
import { REDACTED } from '../store/redact.js';

/** The passages a quote match covers: indexes of the first and the last in the document's passage order. */
export type QuoteSpan = { first: number; last: number };

/**
 * A document's passages as quotes are matched in them: each passage whitespace-insensitive (`squashText`), joined with
 * one space (none for a passage with no text), and where each starts. Prepared once per document: it is the costly part.
 */
export type QuoteDocument = { joined: string; starts: number[] };

/** `QuoteDocument` of passages `texts`, in order. */
export function quoteDocument(texts: readonly string[]): QuoteDocument {
  const starts: number[] = [];
  let joined = '';
  for (const t of texts) {
    const part = squashText(t);
    if (part && joined) joined += ' ';
    starts.push(joined.length);
    joined += part;
  }
  return { joined, starts };
}

/**
 * The first match of `pieces` in order in a document's passages (`doc`) that lies wholly in passages `allowed`
 * (all when not given): each piece found with `indexOf` after the previous one, whitespace-insensitively
 * (`squashText`), with no window. Linear: starts of the first piece are tried in order, every later piece's position
 * only moves forward, and when a piece is missing from where it is looked for, no later start can match. A start in a
 * passage not allowed, or one whose match runs into such a passage, moves the search to the next allowed passage after
 * it: every later start in the same allowed run ends at least as far, so it would run into it too.
 */
function firstSpan(doc: QuoteDocument, pieces: readonly string[], allowed?: readonly boolean[]): QuoteSpan | undefined {
  if (!pieces.length) return undefined;
  const { joined, starts } = doc;
  const count = starts.length;
  // The last passage starting at or before `pos` (passages with no text start where the next one does).
  const passageAt = (pos: number): number => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const ok = (i: number) => allowed?.[i] ?? true;
  // From each passage: the first passage not allowed at or after it, and the first allowed one after that.
  const blockedFrom: number[] = new Array(count);
  const allowedAfter: number[] = new Array(count);
  for (let i = count - 1, blocked = count, next = count; i >= 0; i--) {
    allowedAfter[i] = next;
    if (!ok(i)) blocked = i;
    else next = i;
    blockedFrom[i] = blocked;
  }
  const found = pieces.map(() => -1);
  for (let from = 0; ; ) {
    const at = joined.indexOf(pieces[0]!, from);
    if (at < 0) return undefined;
    const first = passageAt(at);
    let end = at + pieces[0]!.length;
    for (let i = 1; i < pieces.length; i++) {
      if (found[i]! < end) found[i] = joined.indexOf(pieces[i]!, end);
      if (found[i]! < 0) return undefined;
      end = found[i]! + pieces[i]!.length;
    }
    const last = passageAt(end - 1);
    const blocked = blockedFrom[first]!;
    if (blocked > last) return { first, last };
    const next = allowedAfter[blocked]!;
    if (next >= count) return undefined;
    from = Math.max(at + 1, starts[next]!);
  }
}

/** The first passage span where `quote` occurs as written (whitespace-insensitive): where a quote being saved starts. */
export function quoteSpan(texts: readonly string[], quote: string): QuoteSpan | undefined {
  const q = squashText(quote);
  return q ? firstSpan(quoteDocument(texts), [q]) : undefined;
}

/**
 * The first span where a stored quote occurs in `doc` wholly in passages `allowed` (by index), a `[redacted]` in it matching any
 * text (the secret it stands for, as stored quotes are redacted after they were verified). A mark at either end only
 * widens the span, so the span is that of the literal pieces between. A quote with no literal text matches nothing.
 */
export function redactedQuoteSpan(doc: QuoteDocument, quote: string, allowed: readonly boolean[]): QuoteSpan | undefined {
  const pieces = squashText(quote)
    .split(REDACTED)
    .filter((p) => p.trim());
  return firstSpan(doc, pieces, allowed);
}
