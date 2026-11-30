/**
 * The overlay of a plant (design 2026-11-26-review-signals-design.md §3.3): the planted field's new value,
 * applied in memory where a plant run reads the planted item's OWN fields. Pure: nothing here reads or
 * writes the store. Never applied to artifact text, chunks, quotes or other items, so the evidence a plant
 * run reads is the evidence a normal reviewer reads.
 *
 * Spans are matched at word boundaries: a span that starts (ends) with a letter or digit does not match
 * inside a longer word or number (`20` never matches inside `2026`). A mutator widens its span until its
 * first such match is the place it changed (`firstSpan`), so "the first occurrence" is always that place.
 */
import type { Finding, Persona, Recommendation } from '../../types.js';
import type { FlowStep } from '../../flows/types.js';
import type { OutputOverlay } from './types.js';

const WORD = /[\p{L}\p{N}_]/u;
const isWord = (c: string | undefined) => c !== undefined && WORD.test(c);

/** Whether `span` occurs in `text` at `i` with word boundaries at its word-character ends. */
function boundedAt(text: string, span: string, i: number): boolean {
  if (!span || text.slice(i, i + span.length) !== span) return false;
  if (isWord(span[0]) && isWord(text[i - 1])) return false;
  if (isWord(span[span.length - 1]) && isWord(text[i + span.length])) return false;
  return true;
}

/** Index of the first word-bounded occurrence of `span` in `text` at or after `from`, or -1. */
export function firstSpan(text: string, span: string, from = 0): number {
  if (!span) return -1;
  for (let i = text.indexOf(span, from); i >= 0; i = text.indexOf(span, i + 1)) if (boundedAt(text, span, i)) return i;
  return -1;
}

/** `text` with the first word-bounded occurrence of `before` replaced by `after` (unchanged when there is none). */
function replaceFirst(text: string, before: string, after: string): string {
  const i = firstSpan(text, before);
  return i < 0 ? text : text.slice(0, i) + after + text.slice(i + before.length);
}

/** `text` with every word-bounded occurrence of `before` replaced by `after`. */
function replaceAll(text: string, before: string, after: string): string {
  let out = '';
  let at = 0;
  for (let i = firstSpan(text, before); i >= 0; i = firstSpan(text, before, i + before.length)) {
    out += text.slice(at, i) + after;
    at = i + before.length;
  }
  return out + text.slice(at);
}

/**
 * A subject renamed (`wrong_subject`): the overlay field and the rendered fields it covers. Every
 * whole-word mention of the old name in them changes (a finding's subject and claim; a recommendation's
 * title and summary).
 */
const RENAMES: Record<string, readonly string[]> = { subject: ['subject', 'claim'], title: ['title', 'summary'] };

/** Whether the overlay is a rename (`wrong_subject`). */
export const isRename = (o: Pick<OutputOverlay, 'field'>): boolean => o.field in RENAMES;

/** The text of field `field` of item `itemId` as a plant run reads it. */
export function overlayText(o: OutputOverlay | undefined, itemId: string, field: string, text: string): string {
  if (!o || o.itemId !== itemId) return text;
  const covers = RENAMES[o.field];
  if (covers) return covers.includes(field) ? replaceAll(text, o.before, o.after) : text;
  return o.field === field ? replaceFirst(text, o.before, o.after) : text;
}

/** The ids of id field `field` of item `itemId` as a plant run reads them (`wrong_citation`). */
export function overlayIds(o: OutputOverlay | undefined, itemId: string, field: string, ids: string[]): string[] {
  if (!o || o.itemId !== itemId || o.field !== field) return ids;
  return ids.map((id) => (id === o.before ? o.after : id));
}

/**
 * The task's deliverable (`task.result`) as a plant run reads it: the planted span changed wherever it
 * appears in a string of it (word-bounded), so the reviewer reads one consistent output. `result`
 * itself is not changed.
 */
export function overlayDeliverable(o: OutputOverlay | undefined, result: unknown): unknown {
  if (!o || !o.before) return result;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return replaceAll(v, o.before, o.after);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(result);
}

// ---------------------------------------------------------------------------
// Rows as a plant run reads them (the review prompt). Each returns the row itself when the overlay is not
// about it, and a copy otherwise.

export function overlayFinding(o: OutputOverlay | undefined, f: Finding): Finding {
  if (!o || o.itemType !== 'finding' || o.itemId !== f.id) return f;
  return {
    ...f,
    subject: overlayText(o, f.id, 'subject', f.subject),
    claim: overlayText(o, f.id, 'claim', f.claim),
    evidence: overlayIds(o, f.id, 'evidence', f.evidence),
  };
}

export function overlayRecommendation(o: OutputOverlay | undefined, r: Recommendation): Recommendation {
  if (!o || o.itemType !== 'recommendation' || o.itemId !== r.id) return r;
  return {
    ...r,
    title: overlayText(o, r.id, 'title', r.title),
    summary: overlayText(o, r.id, 'summary', r.summary),
    findingIds: overlayIds(o, r.id, 'findingIds', r.findingIds),
  };
}

/** The overlay field of a persona profile field's value / evidence. */
export const profileField = (key: string, part: 'value' | 'evidence') => `profile:${key}:${part}`;
/** The overlay field of a flow step's observation. */
export const stepObservationField = (seq: number) => `step:${seq}:observation`;

export function overlayPersona(o: OutputOverlay | undefined, p: Persona): Persona {
  if (!o || o.itemType !== 'persona' || o.itemId !== p.id) return p;
  const profile = Object.fromEntries(
    Object.entries(p.profile).map(([k, v]) => [
      k,
      { ...v, value: overlayText(o, p.id, profileField(k, 'value'), v.value), evidence: overlayIds(o, p.id, profileField(k, 'evidence'), v.evidence) },
    ]),
  );
  return { ...p, profile };
}

export function overlaySteps(o: OutputOverlay | undefined, flowId: string, steps: FlowStep[]): FlowStep[] {
  if (!o || o.itemType !== 'flow' || o.itemId !== flowId) return steps;
  return steps.map((s) => (s.observation ? { ...s, observation: overlayText(o, flowId, stepObservationField(s.seq), s.observation) } : s));
}
