/**
 * Planted-defect audits and the lessons engine (design 2026-11-26-review-signals-design.md §3.6, §10
 * "Learning"): a missed plant is one `plant:<mutator>` reviewer signal per (mutator, planted task) however
 * often it is read; `noticed` counts as a miss; the plant Decision's `weak-review` is not an outcome signal
 * (counted once); nothing is written on the original review; enough misses propose a reviewer rule written
 * from the mutator name only.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { FakeScript } from '../../../src/core/harness/adapter.js';
import { evaluateLessons } from '../../../src/core/learning/lessons/engine.js';
import { collectLessonSignals } from '../../../src/core/learning/lessons/signals.js';
import { categoryLabel, ruleText } from '../../../src/core/learning/lessons/templates.js';
import { listOutcomes, taskLastReviewDecision } from '../../../src/core/learning/outcomes.js';
import { runPlantBatch } from '../../../src/core/learning/plants/run.js';
import { plantMisses } from '../../../src/core/learning/plants/store.js';
import type { AgentRequest } from '../../../src/core/research/deps.js';
import type { Store } from '../../../src/core/store/db.js';
import { plantWorld } from './fixture.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

const findingIn = (req: AgentRequest) => /^- \[(fnd_[0-9A-Z]{26})\]/m.exec(req.prompt)![1]!;
/** Passes everything; notices (names the finding, still passes) when the prompt holds `$15`. */
const passer = (req: AgentRequest): FakeScript => async (t) => {
  const notice = req.prompt.includes('$15');
  await t.call('submit_review', { score: 9, issues: notice ? [{ class: 'substantive', description: 'check this figure', where: [findingIn(req)] }] : [], summary: 's' });
};

describe('plant misses as lesson signals', () => {
  it('one plant:<mutator> signal per (mutator, task); noticed counts; the outcome is not counted again; the original review is untouched', async () => {
    const w = plantWorld(opened);
    const task = await w.findingTask();
    w.state.plant = passer;
    const plants = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 2, itemTypes: ['finding'], mutators: ['figure', 'unsupported'], trigger: 'api', actor: 'alice' });
    expect(plants.map((p) => [p.mutator, p.verdict]).sort()).toEqual([['figure', 'noticed'], ['unsupported', 'missed']]);
    expect(plantMisses(w.store, { rootWorkspaceId: w.root.id }).map((m) => m.mutator).sort()).toEqual(['figure', 'unsupported']);

    for (const includeExperiments of [false, true]) {
      const signals = collectLessonSignals(w.store, w.root.id, {}, w.config, { includeExperiments });
      const plantSignals = signals.filter((s) => s.source === 'plant');
      expect(plantSignals.map((s) => [s.role, s.category, s.taskId]).sort()).toEqual([
        ['reviewer', 'plant:figure', task.id], ['reviewer', 'plant:unsupported', task.id],
      ]);
      expect(signals.filter((s) => s.category === 'outcome:weak-review')).toEqual([]);
      // Read again: the same signals.
      expect(collectLessonSignals(w.store, w.root.id, {}, w.config, { includeExperiments }).filter((s) => s.source === 'plant')).toHaveLength(2);
    }
    // No outcome on the original passing review (R9).
    expect(listOutcomes(w.store, { decisionId: taskLastReviewDecision(w.store, task)!.id, includeExperiments: true })).toEqual([]);
  });

  it('two plants of one mutator on one task are one signal; a miss outside the window is none', async () => {
    const w = plantWorld(opened);
    const task = await w.personaTask();
    w.state.plant = () => async (t) => void (await t.call('submit_review', { score: 9, issues: [], summary: 's' }));
    const plants = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 2, itemTypes: ['persona'], mutators: ['figure'], trigger: 'api', actor: 'alice' });
    expect(plants.map((p) => [p.taskId, p.mutator, p.verdict])).toEqual([[task.id, 'figure', 'missed'], [task.id, 'figure', 'missed']]);
    expect(new Set(plants.map((p) => p.field)).size).toBe(2);
    const plantSignals = (window: { since?: string; until?: string }) => collectLessonSignals(w.store, w.root.id, window, w.config).filter((s) => s.source === 'plant');
    expect(plantSignals({}).map((s) => [s.category, s.taskId])).toEqual([['plant:figure', task.id]]);
    const first = plants.map((p) => p.createdAt).sort()[0]!;
    const last = plants.map((p) => p.createdAt).sort().at(-1)!;
    const after = new Date(Date.parse(last) + 1000).toISOString();
    const before = new Date(Date.parse(first) - 1000).toISOString();
    expect(plantSignals({ since: after })).toEqual([]);
    expect(plantSignals({ until: before })).toEqual([]);
    expect(plantSignals({ since: before, until: after })).toHaveLength(1);
  });

  it('missed plants in three tasks propose a reviewer rule written from the mutator name', async () => {
    const w = plantWorld(opened);
    for (const claim of [
      'Acme Pro costs $12 a month for small teams, says the pricing page.',
      'Acme support answers within 24 hours on weekdays only.',
      'Acme offers a free plan with five projects and a storage limit.',
    ]) await w.findingTask(w.root.id, claim);
    w.state.plant = passer;
    const made = await runPlantBatch(w.deps, { workspaceId: w.root.id, n: 3, itemTypes: ['finding'], mutators: ['unsupported'], trigger: 'api', actor: 'alice' });
    expect(made.map((p) => p.verdict), JSON.stringify(collectLessonSignals(w.store, w.root.id, {}, w.config).filter((s) => s.source === 'plant'))).toEqual(['missed', 'missed', 'missed']);
    const proposals = evaluateLessons({ store: w.store, config: w.config }, w.root.id);
    const rule = proposals.find((p) => p.category === 'plant:unsupported');
    expect(rule, JSON.stringify(proposals.map((p) => p.category))).toBeDefined();
    expect(rule).toMatchObject({ role: 'reviewer', action: 'add' });
    expect(rule!.text).toContain('check that every assertion is backed by the evidence it cites');
    expect(rule!.text).not.toMatch(/lowest price|most popular|most customers|last month/);
  });

  it('templates: a rule per mutator, and a label', () => {
    expect(ruleText('plant:figure', 'reviewer', 1, 3)).toBe(
      'Before you pass work, check every number, price and date in it against the copy it cites. Planted checks found changed figures you passed (in 3 tasks).',
    );
    for (const m of ['unsupported', 'wrong_citation', 'wrong_subject', 'overgeneralize', 'drop_qualifier', 'wrong_quote']) {
      expect(ruleText(`plant:${m}`, 'reviewer', 1, 3)).toMatch(/^Before you pass work, .*Planted checks found/);
    }
    expect(categoryLabel('plant:figure')).toBe('planted defects missed: figure');
  });
});
