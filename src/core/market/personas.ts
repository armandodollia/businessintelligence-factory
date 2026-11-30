import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { writeFileAtomic, writeFileOnCommit } from '../store/stagedFiles.js';
import type { ExtraToolHandler, ToolResult } from '../harness/tools/handlers.js';
import type { ToolInput, ToolName } from '../harness/tools/registry.js';
import { redactIdentitySecrets } from '../identity/identities.js';
import { loadPrompt } from '../prompts/index.js';
import { PERSONA_FIELDS } from '../scoring/criteria.js';
import type { Store } from '../store/db.js';
import { newId } from '../store/repos.js';
import type { Decision, Persona, PersonaProfileField } from '../types.js';
import { audiencesOf, scopeOf } from '../workspace/tree.js';
import { activeAdjustments } from '../personas/store.js';
import { compileAgentMd, compileStakeholderMd } from './agentMd.js';
import { rulingsProblem } from './panelRounds.js';
// knowledge store KS-3
import { linkPersona } from '../knowledge/entityLinks.js';
import { keepBeforeResave } from '../research/resaves.js';

export type MarketToolOptions = {
  /** Data root (`data/`); agent.md files go to `<dataDir>/<workspaceId>/personas/<slug>.md`. */
  dataDir: string;
};

const fail = (error: string): ToolResult => ({ ok: false, error });

/** Lowercase, dash-separated slug; empty when nothing usable remains. */
export function slugify(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '');
}

/** Absolute agent.md path of a persona (always the latest version). */
export function agentMdPath(dataDir: string, workspaceId: string, slug: string): string {
  return join(resolve(dataDir), workspaceId, 'personas', `${slug}.md`);
}

/** Versioned agent.md path next to the latest one: `<slug>.v<N>.md`. */
export function versionedAgentMdPath(latestPath: string, version: number): string {
  return latestPath.replace(/\.md$/, '') + `.v${version}.md`;
}

/**
 * The persona's agent.md as its row compiles now (framed to its workspace scope, with its active adjustments). A
 * stakeholder persona compiles with `compileStakeholderMd` (stakeholder design §6), named after its competitor when it
 * has one. A user persona (user persona design §5) has no agent.md: ''. The database row is the source of truth: every
 * reader of a persona's system prompt takes it from here, never from the file (council round 9, correctness/F22).
 */
export function compilePersonaMd(store: Store, persona: Persona): string {
  if (persona.kind === 'user') return '';
  const ws = store.workspaces.get(persona.workspaceId);
  const scope = ws ? { scopeName: scopeOf(ws).name } : {};
  const adjustments = activeAdjustments(store, persona.id);
  const competitor = persona.subjectId ? store.competitors.get(persona.subjectId) : undefined;
  return persona.kind === 'stakeholder'
    ? compileStakeholderMd(persona, { ...scope, ...(competitor ? { competitorName: competitor.name } : {}), adjustments })
    : compileAgentMd(persona, { ...scope, adjustments });
}

/**
 * Compiles the persona's agent.md (`compilePersonaMd`) and writes it as `<slug>.v<version>.md` (kept per version, spec
 * §8b.3) and as `persona.agentMdPath` (`<slug>.md`, a copy of the latest version, so CLIs always load one stable
 * path), with the caller's transaction (`writeFileOnCommit`): a write that fails rolls the row back, and the files
 * change only once the row has committed. Returns the text ('' for a user persona).
 */
export function writeAgentMd(store: Store, persona: Persona): string {
  const md = compilePersonaMd(store, persona);
  if (persona.kind === 'user') return md;
  writeFileOnCommit(store, versionedAgentMdPath(persona.agentMdPath, persona.version), md);
  writeFileOnCommit(store, persona.agentMdPath, md);
  return md;
}

/**
 * Puts every persona's files right from its row (at boot, after interrupted tasks were put back): the active agent.md
 * is what the row compiles, the versioned file of the row's version exists, and a versioned file of a later version
 * (a save that never committed, or one a restore took back before a crash) is removed. Returns the ids put right.
 */
export function reconcileAgentMds(store: Store): string[] {
  const fixed: string[] = [];
  for (const persona of store.personas.list()) {
    if (persona.kind === 'user' || !persona.agentMdPath) continue;
    const md = compilePersonaMd(store, persona);
    let changed = false;
    if (!sameText(persona.agentMdPath, md)) {
      writeFileAtomic(persona.agentMdPath, md);
      changed = true;
    }
    const versioned = versionedAgentMdPath(persona.agentMdPath, persona.version);
    if (!existsSync(versioned)) {
      writeFileAtomic(versioned, md);
      changed = true;
    }
    for (const later of laterVersions(persona)) {
      rmSync(later, { force: true });
      changed = true;
    }
    if (changed) fixed.push(persona.id);
  }
  return fixed;
}

function sameText(path: string, text: string): boolean {
  return existsSync(path) && readFileSync(path).equals(Buffer.from(text));
}

/** The versioned agent.md files next to the persona's active one of a version after the row's. */
function laterVersions(persona: Persona): string[] {
  const dir = dirname(persona.agentMdPath);
  if (!existsSync(dir)) return [];
  const stem = basename(persona.agentMdPath, '.md');
  return readdirSync(dir)
    .map((f) => ({ f, m: /^(.*)\.v(\d+)\.md$/.exec(f) }))
    .filter(({ m }) => m !== null && m[1] === stem && Number(m[2]) > persona.version)
    .map(({ f }) => join(dir, f));
}

/**
 * Worker instructions for `persona_profile` tasks (`prompts/persona_profile.md`). Meant to be
 * appended to the worker system prompt for that task type.
 */
export function personaProfileInstructions(): { text: string; version: string } {
  return loadPrompt('persona_profile');
}

/**
 * `save_persona` handler (market research workers). The dispatcher's zod schema already requires
 * `audience` and every `PERSONA_FIELDS` entry with `{value, confidence 0–1, evidence ≥ 1}`; fields may
 * cite the same artifacts (typical for `personality_values` and `voice`, drawn from the same reviews).
 * Here: every evidence id must exist in the workspace's business tree. Upserts by `(workspace, slug)`,
 * bumps `version`, rewrites `data/<ws>/personas/<slug>.md`, and logs a `score` Decision with the
 * per-field confidences (each ratable), refs = persona + evidence.
 */
export function savePersonaHandler(opts: MarketToolOptions): ExtraToolHandler {
  return async (ctx, raw, deps) => {
    const input = raw as ToolInput<'save_persona'>;
    const { store, artifacts, events } = deps;
    const slug = slugify(input.slug ?? input.segment);
    if (!slug) return fail('slug: cannot derive a slug (use letters or digits)');
    const ws = store.workspaces.get(ctx.workspaceId);
    const audiences = ws ? audiencesOf(ws) : [];
    if (!audiences.includes(input.audience)) {
      return fail(`audience '${input.audience}' is not an audience of this workspace (audiences: ${audiences.join(', ') || 'none'})`);
    }

    const profile: Record<string, PersonaProfileField> = {};
    for (const f of PERSONA_FIELDS) {
      const v = input.profile[f];
      profile[f] = { value: v.value, confidence: v.confidence, evidence: [...new Set(v.evidence)] };
    }
    const allEvidence = [...new Set(PERSONA_FIELDS.flatMap((f) => profile[f]!.evidence))];
    const missing = artifacts.exists(ctx.workspaceId, allEvidence);
    if (missing.length) {
      return fail(`evidence references unknown artifacts (not in this workspace's business tree): ${missing.join(', ')}`);
    }

    const { persona, decision } = store.transaction(() => {
      const existing = store.personas.list({ workspaceId: ctx.workspaceId, slug })[0];
      const task = ctx.taskId ? store.tasks.get(ctx.taskId) : undefined;
      const owner = task && task.workspaceId === ctx.workspaceId ? task : undefined;
      const path = agentMdPath(opts.dataDir, ctx.workspaceId, slug);
      const version = (existing?.version ?? 0) + 1;
      // Saved over another task's persona: kept as it is (row and agent.md) until this task verifies it (spec §4.4).
      if (existing && owner) {
        keepBeforeResave(store, {
          taskId: owner.id, itemType: 'persona', itemId: existing.id, ownedByTask: existing.taskId === owner.id,
          files: [path, versionedAgentMdPath(path, version), existing.agentMdPath],
        });
      }
      const persona: Persona = {
        id: existing?.id ?? newId('per'),
        workspaceId: ctx.workspaceId,
        slug,
        segment: input.segment,
        profile,
        agentMdPath: path,
        version,
        audience: input.audience,
        // Review tracking (migration 11): this save is pending until its task's review loop ends.
        status: 'pending',
        taskId: owner?.id,
        taskRound: owner?.round,
      };
      if (existing) store.personas.update(persona.id, persona);
      else store.personas.insert(persona);
      linkPersona(store, { ...persona, entityId: existing?.entityId }, { agentRunId: ctx.agentRunId }); // knowledge store KS-3

      const decision: Decision = {
        id: newId('dec'),
        workspaceId: ctx.workspaceId,
        agentRunId: ctx.agentRunId,
        role: ctx.role,
        model: ctx.model,
        kind: 'score',
        payload: redactIdentitySecrets(store, ctx.workspaceId, {
          tool: 'save_persona',
          personaId: persona.id,
          slug,
          segment: input.segment,
          audience: input.audience,
          version: persona.version,
          confidence: Object.fromEntries(PERSONA_FIELDS.map((f) => [f, profile[f]!.confidence])),
        }),
        refs: [persona.id, ...allEvidence],
        promptVersion: ctx.promptVersion,
        createdAt: new Date().toISOString(),
      };
      store.decisions.insert(decision);
      // Staged here (a failed write rolls the row and decision back), in place once they and the snapshot commit.
      writeAgentMd(store, persona);
      return { persona, decision };
    });
    events.emit({ type: 'decision', workspaceId: ctx.workspaceId, decision });
    return {
      ok: true,
      data: { personaId: persona.id, slug, version: persona.version, agentMdPath: persona.agentMdPath },
    };
  };
}

/**
 * `submit_persona_feedback` handler (persona panel runs). Only validates that the recommendation
 * belongs to this workspace and, for a read of a configured panel, the rulings (`rulingsProblem`); the
 * dispatcher writes the `persona_feedback` Decision on success and `runPersonaPanel` attaches the
 * feedback to the recommendation (it knows which persona ran).
 */
export const submitPersonaFeedbackHandler: ExtraToolHandler = async (ctx, raw, deps) => {
  const input = raw as ToolInput<'submit_persona_feedback'>;
  const rec = deps.store.recommendations.get(input.recommendation_id);
  if (!rec || rec.workspaceId !== ctx.workspaceId) {
    return fail(`recommendation '${input.recommendation_id}' not found in this workspace`);
  }
  // A read of a configured panel: rulings only on the earlier concerns its prompt lists (persona panel design §7).
  const refused = rulingsProblem(ctx.agentRunId, input.rulings);
  if (refused) return fail(refused);
  return { ok: true, data: { recorded: true, recommendationId: rec.id, simulated: true } };
};

/**
 * Task 12 tool handlers, to pass as (part of) `createToolHandlers({ extraHandlers })`:
 * `save_persona`, `submit_persona_feedback`.
 */
export function marketToolHandlers(opts: MarketToolOptions): Partial<Record<ToolName, ExtraToolHandler>> {
  return {
    save_persona: savePersonaHandler(opts),
    submit_persona_feedback: submitPersonaFeedbackHandler,
  };
}
