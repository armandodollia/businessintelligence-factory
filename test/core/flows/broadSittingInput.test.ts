/**
 * Flip detection (design 2026-11-26-review-signals-design.md §6.2): `broadSittingInput` builds the stage-1
 * sittings of the ranking round with an explicit order seed. With no seed they are the round's own prompts,
 * and those are what they were before it existed (pinned).
 */
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { BifConfig } from '../../../src/core/config/schema.js';
import { broadSittingInput, runFlowRanking } from '../../../src/core/flows/round.js';
import type { AgentRequest } from '../../../src/core/research/deps.js';
import type { Store } from '../../../src/core/store/db.js';
import type { ModelRef } from '../../../src/core/types.js';
import { firstWins, flowSetup, pairsOf } from './flowFixture.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

/** Ids differ between runs: each is replaced by its order of first appearance. */
function normalized(text: string): string {
  const seen = new Map<string, string>();
  return text.replace(/(?<![A-Za-z0-9])[a-z]{2,6}_[0-9A-HJKMNP-TV-Z]{26}(?![0-9A-Za-z])/g, (id) => {
    if (!seen.has(id)) seen.set(id, `<id${seen.size + 1}>`);
    return seen.get(id)!;
  });
}

const sha = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
const row = (r: { systemPrompt: string; prompt: string; model: ModelRef; effort?: string }) => normalized(JSON.stringify([r.systemPrompt, r.prompt, r.model, r.effort ?? null]));

const plain = (c: BifConfig) => void (c.flows = { maxFocusedComparisons: 0, maxFlowsPerSitting: 3 });
const seats = (c: BifConfig) => {
  plain(c);
  c.personaPanel = { seats: [{ provider: 'claude', model: 'sonnet' }, { provider: 'codex', model: 'gpt-6.1-sol', effort: 'medium' }] };
};

describe('broadSittingInput', () => {
  for (const [label, config, pinned] of [
    ['flows.model', plain, 'e53b71e2b24caf62'],
    ['persona panel seats', seats, 'c31c0a575f3d0abe'],
  ] as const) {
    it(`with no seed is what the round asks each persona at stage 1 (${label}), and those prompts are unchanged`, async () => {
      const t = flowSetup(opened, config);
      const personas = [t.persona('smb'), t.persona('ops')];
      for (const n of ['Acme', 'Globex', 'Initech', 'Hooli']) t.flow(n);
      const built = personas.flatMap((p) => broadSittingInput(t.deps, p, t.typeId));
      t.answer(firstWins);
      await runFlowRanking('ws_a', t.deps);
      const runs = t.personaRuns() as Array<AgentRequest & { model: ModelRef; effort?: string; promptVersion: string }>;
      expect(runs).toHaveLength(12);
      expect(runs.map(row).sort()).toEqual(built.map(row).sort());
      expect(runs.map((r) => r.promptVersion).sort()).toEqual(built.map((b) => b.promptVersion).sort());
      // The reads each sitting logs, as they are (same store, same ids): the flows shown and the persona whose
      // agent.md is the system prompt (a persona resting on an upload makes the sitting upload-exposed).
      const reads = (r: { promptReads?: unknown }) => JSON.stringify(r.promptReads ?? []);
      expect(runs.map(reads).sort()).toEqual(built.map(reads).sort());
      for (const b of built) {
        const reader = personas.find((p) => b.systemPrompt.includes(`name: ${p.slug}`))!;
        expect(b.promptReads.flatMap((r) => r.results)).toContainEqual({ id: reader.id, kind: 'persona' });
      }
      expect(sha(runs.map(row).sort().join('\n'))).toBe(pinned);
      // Every pair of the four flows is asked once, in the sitting its prompt lists.
      for (const b of built) expect(pairsOf(b.prompt)).toEqual(b.pairs);
      expect(built.filter((b) => b.systemPrompt.includes('name: smb')).flatMap((b) => b.pairs)).toHaveLength(6);
    });
  }

  it('another seed shows the same pairs in another order', () => {
    const t = flowSetup(opened, plain);
    const p = t.persona('smb');
    for (const n of ['Acme', 'Globex', 'Initech', 'Hooli', 'Umbrella']) t.flow(n);
    const key = (pairs: Array<[string, string]>) => pairs.map((x) => x.join('|')).sort();
    const own = broadSittingInput(t.deps, p, t.typeId);
    const flipped = broadSittingInput(t.deps, p, t.typeId, { seed: `${p.id}#flip1` });
    expect(key(flipped.flatMap((s) => s.pairs))).toEqual(key(own.flatMap((s) => s.pairs)));
    expect(flipped.map((s) => s.prompt)).not.toEqual(own.map((s) => s.prompt));
    expect(broadSittingInput(t.deps, p, t.typeId, { seed: p.id }).map((s) => s.prompt)).toEqual(own.map((s) => s.prompt));
    expect(t.requests).toHaveLength(0);
  });

  it('shows the step expectations at stage 1 as the round does: the misses only, with the flip seed too (review signals integration)', () => {
    const t = flowSetup(opened, plain);
    const p = t.persona('smb');
    t.flow('Acme', 'ws_a', {
      steps: [
        { action: 'Open the sign-up page', observation: 'A form with a phone field', expected: 'A form asking for an email', expectation: 'not_met', mismatch: 'asked_more' },
        { action: 'Submit the form', observation: 'A check-your-inbox screen', expected: 'A message to check the inbox', expectation: 'met' },
      ],
    });
    for (const n of ['Globex', 'Initech']) t.flow(n);
    for (const seed of [undefined, `${p.id}#flip1`]) {
      const prompts = broadSittingInput(t.deps, p, t.typeId, seed ? { seed } : {}).map((x) => x.prompt).join('\n');
      expect(prompts).toContain('   Expected: A form asking for an email');
      expect(prompts).toContain('   Not as expected: asked for more than expected');
      expect(prompts).not.toContain('A message to check the inbox');
    }
  });
});
