/**
 * Flip detection (design 2026-11-26-review-signals-design.md §6.2): `personaReadInput` is the one builder of a
 * persona's first read of a recommendation. The panel starts its runs with it, so the flip check reads with
 * the prompt the panel uses, and the panel's prompts are what they were before it existed (pinned).
 */
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { BifConfig } from '../../../src/core/config/schema.js';
import { personaReadInput, runPersonaPanel } from '../../../src/core/market/panel.js';
import type { AgentRequest } from '../../../src/core/research/deps.js';
import type { Store } from '../../../src/core/store/db.js';
import type { ModelRef } from '../../../src/core/types.js';
import { CODEX, SONNET, panelFixture, recIdOf, whoOf } from './panelFixture.js';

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

/** The hash of every panel run's (system prompt, prompt, model, effort), in a stable order. */
function runsHash(runs: AgentRequest[]): string {
  const rows = runs
    .map((r) => {
      const x = r as AgentRequest & { model: ModelRef; effort?: string };
      return normalized(JSON.stringify([whoOf(r), recIdOf(r), x.systemPrompt, x.prompt, x.model, x.effort ?? null]));
    })
    .sort();
  return sha(rows.join('\n'));
}

const configured = (c: BifConfig) => void (c.personaPanel = { rounds: 2, baseline: false, seats: [SONNET, CODEX] });

describe('personaReadInput', () => {
  for (const [label, config, pinned] of [
    // Pinned again in review signals round 7 (privacy/F15: the recommendation is fenced); before: 33b2f84586ded5c7, 93e8b20075434dad.
    ['the panel of before', undefined, 'c7607b53bb8d5e3b'],
    ['a configured panel', configured, '7d420a46a8afaed8'],
  ] as const) {
    it(`is what ${label} starts each first read with, and those prompts are unchanged`, async () => {
      const t = await panelFixture(opened, config);
      // Built before the panel runs (the panel writes nothing a first read is built from).
      const personas = t.store.personas.list({ workspaceId: 'ws_a' });
      const built = new Map<string, ReturnType<typeof personaReadInput>>();
      for (const recId of ['rec_1', 'rec_2']) for (const p of personas) built.set(`${p.slug}|${recId}`, personaReadInput(t.deps, t.store.recommendations.get(recId)!, p));
      await runPersonaPanel('ws_a', t.deps);
      const runs = t.runs();
      expect(runs).toHaveLength(6);
      for (const r of runs) {
        const x = r as AgentRequest & { model: ModelRef; effort?: string; promptVersion: string };
        const input = built.get(`${whoOf(r)}|${recIdOf(r)}`)!;
        expect({ systemPrompt: x.systemPrompt, prompt: x.prompt, model: x.model, effort: x.effort, promptVersion: x.promptVersion, promptReads: x.promptReads }).toEqual({
          systemPrompt: input.systemPrompt, prompt: input.prompt, model: input.model, effort: input.effort, promptVersion: input.promptVersion, promptReads: input.promptReads,
        });
        expect(input.promptReads.map((read) => read.results)).toEqual([[{ id: recIdOf(r), kind: 'record' }], [{ id: t.persona(whoOf(r)).id, kind: 'persona' }]]);
      }
      expect(runsHash(runs)).toBe(pinned);
    });
  }
});
