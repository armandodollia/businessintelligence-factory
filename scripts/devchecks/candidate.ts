/**
 * The candidate of a prompt-change replay (design 2026-11-26-review-signals-design.md §6.1, ruling R27):
 * what the `new` arm changes in the reviewer system prompt the `old` arm is started with.
 *
 * - `append`: the text added at the end.
 * - `lesson`: a pending reviewer lesson proposal of the case's business tree (another tree's answers like an
 *   unknown one), its rule tagged with its marker as it would be once accepted: a strengthening replaces
 *   its rule's line with the next version; a new rule gets a candidate marker and joins the lessons section
 *   after the active rules (exactly the prompt the accepted rule gives), or starts the section at the end of
 *   the prompt when the tree has no active reviewer rule.
 * - `replace_base`: the `reviewer.md` text inside the prompt replaced; refused when it is not found.
 */
import { createHash } from 'node:crypto';
import { LESSONS_HEADING, lessonsSection, markerPrefix, ruleLine } from '../../src/core/learning/lessons/appendix.js';
import { lessonRepos } from '../../src/core/learning/lessons/store.js';
import type { LessonAction } from '../../src/core/learning/lessons/types.js';
import { promptTemplate } from '../../src/core/prompts/index.js';
import type { Store } from '../../src/core/store/db.js';

export type Candidate = { kind: 'append'; text: string } | { kind: 'lesson'; proposalId: string } | { kind: 'replace_base'; text: string };

export class CandidateError extends Error {
  override name = 'CandidateError';
}

/** Proposal actions that put a rule in the prompt. */
const RULE_ACTIONS: ReadonlySet<LessonAction> = new Set(['add', 'strengthen', 'prompt_edit']);

/** The marker a new rule of proposal `proposalId` is replayed with (a real one is drawn only when it is accepted). */
export function candidateMarker(proposalId: string): string {
  return `L-${createHash('sha256').update(proposalId).digest('hex').slice(0, 6).toUpperCase()}`;
}

/**
 * The prompt line of the proposal's rule, and the marker of the rule it strengthens. A proposal of another
 * business tree than the case's (`rootWorkspaceId`) answers like an unknown one: nothing crosses trees (§8).
 */
function proposedRule(store: Store, rootWorkspaceId: string, proposalId: string): { line: string; replaces?: string } {
  const repos = lessonRepos(store);
  const p = repos.proposals.get(proposalId);
  if (!p || p.rootWorkspaceId !== rootWorkspaceId) throw new CandidateError(`lesson proposal '${proposalId}' not found`);
  if (p.status !== 'pending') throw new CandidateError(`lesson proposal '${proposalId}' is ${p.status}, not pending`);
  if (p.role !== 'reviewer') throw new CandidateError(`lesson proposal '${proposalId}' is for the ${p.role}: the replay covers the reviewer`);
  if (!RULE_ACTIONS.has(p.action)) throw new CandidateError(`lesson proposal '${proposalId}' (${p.action}) puts no rule in the prompt`);
  if (p.action !== 'strengthen') return { line: ruleLine({ marker: candidateMarker(p.id), version: 1, text: p.text }) };
  const rule = p.ruleId ? repos.rules.get(p.ruleId) : undefined;
  if (!rule) throw new CandidateError(`lesson proposal '${proposalId}' strengthens rule '${p.ruleId ?? ''}', which is not found`);
  return { line: ruleLine({ marker: rule.marker, version: rule.version + 1, text: p.text }), replaces: rule.marker };
}

function withLesson(systemPrompt: string, rule: { line: string; replaces?: string }): string {
  const lines = systemPrompt.split('\n');
  const at = lines.indexOf(LESSONS_HEADING);
  if (at < 0) return `${systemPrompt.trimEnd()}\n\n${lessonsSection([rule.line])}`;
  let first = at + 1;
  while (first < lines.length && !lines[first]!.startsWith('- [')) first++;
  let end = first;
  while (end < lines.length && lines[end]!.startsWith('- [')) end++;
  const rules = lines.slice(first, end);
  const own = rule.replaces === undefined ? -1 : rules.findIndex((l) => l.startsWith(`- ${markerPrefix(rule.replaces!)}`));
  if (own >= 0) rules[own] = rule.line;
  else rules.push(rule.line);
  return [...lines.slice(0, first), ...rules, ...lines.slice(end)].join('\n');
}

/**
 * The reviewer system prompt `systemPrompt` of a case in business tree `rootWorkspaceId` with the candidate
 * applied. Throws `CandidateError` when it cannot be.
 */
export function applyCandidate(store: Store, rootWorkspaceId: string, systemPrompt: string, candidate: Candidate): string {
  switch (candidate.kind) {
    case 'append':
      return `${systemPrompt.trimEnd()}\n\n${candidate.text.trim()}`;
    case 'lesson':
      return withLesson(systemPrompt, proposedRule(store, rootWorkspaceId, candidate.proposalId));
    case 'replace_base': {
      const base = promptTemplate('reviewer').trimEnd();
      if (!systemPrompt.includes(base)) throw new CandidateError('the reviewer.md text is not in the reviewer prompt: nothing to replace');
      return systemPrompt.replace(base, () => candidate.text.trimEnd());
    }
  }
}
