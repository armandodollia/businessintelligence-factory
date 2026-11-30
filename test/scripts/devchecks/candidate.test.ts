/**
 * Prompt-change replay (design 2026-11-26-review-signals-design.md §6.1): the `new` arm's reviewer system
 * prompt is the `old` one with the candidate applied: `--append`, `--lesson` (a pending proposal's rule
 * with its marker) and `--replace-base` (the reviewer.md text replaced).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { applyCandidate, CandidateError, candidateMarker } from '../../../scripts/devchecks/candidate.js';
import { LESSONS_HEADING, lessonsSection } from '../../../src/core/learning/lessons/appendix.js';
import { lessonRepos } from '../../../src/core/learning/lessons/store.js';
import type { LessonProposal, LessonRule } from '../../../src/core/learning/lessons/types.js';
import { promptTemplate } from '../../../src/core/prompts/index.js';
import { reviewerSystemPrompt } from '../../../src/core/research/systemPrompts.js';
import { calibrationScope } from '../../../src/core/scoring/calibration.js';
import type { Store } from '../../../src/core/store/db.js';
import { newId } from '../../../src/core/store/repos.js';
import { createWorkspace } from '../../../src/core/workspace/tree.js';
import { researchSetup } from '../../core/helpers/research.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

const NOW = '2026-11-26T10:00:00.000Z';

function world() {
  const s = researchSetup(opened);
  const ws = createWorkspace(s.store, { name: 'Acme', sector: 'saas' });
  /** The reviewer system prompt of a news scan in this tree, as `reviewerRunInput` builds it. */
  const prompt = () => reviewerSystemPrompt(s.config, calibrationScope(s.store, s.config, ws.id), 'news_scan');
  const rule = (marker: string, text: string, extra: Partial<LessonRule> = {}): LessonRule =>
    lessonRepos(s.store).rules.insert({
      id: newId('lrule'), rootWorkspaceId: ws.id, role: 'reviewer', category: 'outcome:weak-review', marker, text, strength: 1, version: 1,
      status: 'active', source: 'engine', actor: 'local-user', createdAt: NOW, changedAt: NOW, ...extra,
    });
  const proposal = (extra: Partial<LessonProposal> = {}): LessonProposal =>
    lessonRepos(s.store).proposals.insert({
      id: newId('lprop'), rootWorkspaceId: ws.id, role: 'reviewer', action: 'add', category: 'plant:figure', text: 'Check every figure against its source.',
      rationale: 'missed plants', evidence: [], stats: {}, source: 'engine', status: 'pending', createdAt: NOW, ...extra,
    });
  return { ...s, ws, prompt, rule, proposal };
}

describe('applyCandidate', () => {
  it('--append adds the text at the end', () => {
    const w = world();
    const old = w.prompt();
    expect(applyCandidate(w.store, w.ws.id, old, { kind: 'append', text: '  Fail a figure without a source.\n' })).toBe(`${old.trimEnd()}\n\nFail a figure without a source.`);
  });

  it('--replace-base replaces the reviewer.md text and keeps the rest; a prompt without it is refused', () => {
    const w = world();
    const old = w.prompt();
    const base = promptTemplate('reviewer').trimEnd();
    const next = applyCandidate(w.store, w.ws.id, old, { kind: 'replace_base', text: '# Reviewer v2\nJudge with $& care.\n' });
    expect(next).toBe(old.replace(base, () => '# Reviewer v2\nJudge with $& care.'));
    expect(next).not.toContain(base);
    expect(() => applyCandidate(w.store, w.ws.id, 'a prompt without the reviewer text', { kind: 'replace_base', text: 'x' })).toThrow(CandidateError);
  });

  it('--lesson with active rules: the pending rule joins the lessons section exactly as it would once accepted', () => {
    const w = world();
    w.rule('L-AAAAAA', 'Judge only against the brief.');
    const old = w.prompt();
    expect(old).toContain(LESSONS_HEADING);
    const p = w.proposal();
    const next = applyCandidate(w.store, w.ws.id, old, { kind: 'lesson', proposalId: p.id });
    // The same prompt as when the proposal is accepted under the candidate's marker.
    w.rule(candidateMarker(p.id), p.text);
    expect(next).toBe(w.prompt());
  });

  it('--lesson that strengthens a rule replaces that rule\'s line with its next version', () => {
    const w = world();
    const r = w.rule('L-BBBBBB', 'Judge only against the brief.');
    w.rule('L-CCCCCC', 'Name the missing evidence.');
    const old = w.prompt();
    const p = w.proposal({ action: 'strengthen', ruleId: r.id, text: 'Judge only against the brief, and say which part.' });
    const next = applyCandidate(w.store, w.ws.id, old, { kind: 'lesson', proposalId: p.id });
    // The same prompt as when the strengthening is accepted: the rule keeps its place, at its next version.
    lessonRepos(w.store).rules.update(r.id, { version: 2, text: p.text });
    expect(next).toBe(w.prompt());
    expect(next).toContain('- [L-BBBBBB.v2] Judge only against the brief, and say which part.');
    expect(next).not.toContain('L-BBBBBB.v1');
  });

  it('--lesson without a lessons section adds one with the rule at the end', () => {
    const w = world();
    const old = w.prompt();
    expect(old).not.toContain(LESSONS_HEADING);
    const p = w.proposal({ action: 'prompt_edit', source: 'retro' });
    expect(applyCandidate(w.store, w.ws.id, old, { kind: 'lesson', proposalId: p.id })).toBe(
      `${old.trimEnd()}\n\n${lessonsSection([`- [${candidateMarker(p.id)}.v1] ${p.text}`])}`,
    );
  });

  it('refuses a proposal that is unknown, decided, of another role or not a rule', () => {
    const w = world();
    const old = w.prompt();
    const lesson = (proposalId: string) => () => applyCandidate(w.store, w.ws.id, old, { kind: 'lesson', proposalId });
    expect(lesson('lprop_nope')).toThrow(/not found/);
    expect(lesson(w.proposal({ status: 'accepted' }).id)).toThrow(/pending/);
    expect(lesson(w.proposal({ role: 'worker' }).id)).toThrow(/reviewer/);
    expect(lesson(w.proposal({ action: 'retire' }).id)).toThrow(/rule/);
  });
});
