/**
 * Council round 14, direction A (privacy/F16, privacy/F10): ONE upload predicate for reads and exports. Text this
 * branch serves is judged by who wrote it, at query time, by the export's own rule: an artifact's labels (a caption a
 * `describe_artifact` call wrote), an entity's names (an alias, a display name: by the records that attest them), a
 * step's expected text. A sweep over every read path: X is served while its writer is public; then a separate artifact
 * the writer read is classified as an upload, so the writer is upload-exposed; then
 * (a) a fresh read marks X upload-derived,
 * (b) the run that read X earlier is upload-exposed,
 * (c) that run's Decision quoting X without refs is not in the default export,
 * (d) X itself is not in the default export.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { synthesisBriefing, promptReadsOf } from '../../../src/core/knowledge/briefing.js';
import { ensureEntity } from '../../../src/core/knowledge/entityKeys.js';
import { mergeEntities, renameEntity } from '../../../src/core/knowledge/entities.js';
import { servedIsUploadDerived } from '../../../src/core/knowledge/provenance.js';
import { recordPromptReads } from '../../../src/core/knowledge/promptReads.js';
import { recordRetrieval, runIsUploadExposed } from '../../../src/core/knowledge/retrievalLog.js';
import { flowToolHandlers } from '../../../src/core/flows/tools.js';
import type { RunContext } from '../../../src/core/harness/tokens.js';
import { runAgent, type ResearchDeps } from '../../../src/core/research/deps.js';
import { reviewerRunInput } from '../../../src/core/research/reviewLoop.js';
import { exportTrainingData } from '../../../src/core/scoring/export.js';
import { knowledgeRead } from '../../../src/core/knowledge/tools.js';
import type { Store } from '../../../src/core/store/db.js';
import { knowledgeRepos, newId } from '../../../src/core/store/repos.js';
import { createWorkspace } from '../../../src/core/workspace/tree.js';
import { addTask, researchSetup } from '../helpers/research.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

/** A served read is marked as resting on an upload: a card or briefing line, a response header, a hit's flags or a read's flag. */
const marked = (served: unknown): boolean => /\[upload\]|"upload":true|"uploadDerived":true|"flags":\[[^\]]*"upload"/.test(JSON.stringify(served));

function world() {
  const t = researchSetup(opened, { extraHandlers: () => flowToolHandlers() });
  const root = createWorkspace(t.store, { name: 'Acme', sector: 'saas' }).id;
  /** A new run of a new task of `type`. */
  const runOf = (type: 'news_scan' | 'flow_walkthrough' | 'synthesize_recommendations' = 'news_scan', role: RunContext['role'] = 'worker'): RunContext => {
    const task = addTask(t.store, { workspaceId: root, type, status: 'running' });
    const id = newId('arun');
    t.store.agentRuns.insert({ id, workspaceId: root, taskId: task.id, role, model: task.model, token: id, status: 'running', startedAt: new Date().toISOString() });
    return { agentRunId: id, workspaceId: root, role, model: task.model, promptVersion: 'pv', taskId: task.id };
  };
  const page = (text: string) => t.artifacts.save({ workspaceId: root, kind: 'text', mime: 'text/plain', bytes: text });
  // The writer: a run that read a memo, public when it was read.
  const writer = runOf();
  const memo = page('a memo the writer read');
  recordRetrieval({ store: t.store }, { workspaceId: root, agentRunId: writer.agentRunId, taskId: writer.taskId!, role: 'worker' }, {
    tool: 'read_artifact', query: memo.id, scope: 'node', results: [{ id: memo.id, kind: 'artifact' }], pieces: [], tokensReturned: 10, latencyMs: 1, uploadDerived: false,
  });
  /** The memo is classified as an upload (identical upload bytes): the writer is upload-exposed from now on. */
  const classify = () => t.store.artifacts.update(memo.id, { uploadDerived: true });
  const call = async (ctx: RunContext, tool: Parameters<typeof t.handle>[1], input: Record<string, unknown>) => {
    const r = (await t.handle(ctx, tool, input)) as { ok: boolean; data?: unknown; error?: string };
    expect(r.ok, r.error).toBe(true);
    return r.data;
  };
  /** A fact of `entityId` saved by the task of `ctx` (verified, usable), citing a public page. */
  const fact = (ctx: RunContext, entityId: string, claim: string) =>
    t.store.findings.insert({
      id: newId('fnd'), workspaceId: root, runId: 'rrun_1', taskId: ctx.taskId!, subject: 'Acme', claim, criteria: {}, evidence: [page(`source of ${claim}`).id],
      status: 'verified', createdAt: new Date().toISOString(), lifecycle: 'current', entityId,
    });
  const entity = (name: string) => ensureEntity(t.store, { rootWorkspaceId: root, workspaceId: root, kind: 'competitor', name }).entity;
  return { t, root, runOf, page, writer, classify, call, fact, entity };
}

type World = ReturnType<typeof world>;
/** One served text X: its quotable mark, how a run reads it (and what the read served), and ids that serve it. */
type Served = { mark: string; read: (w: World, ctx: RunContext) => Promise<unknown>; ids: string[] };

/** A caption the writer wrote on a public page (`describe_artifact`). */
async function caption(w: World): Promise<Pick<Served, 'mark' | 'ids'> & { artifactId: string }> {
  const a = w.page('Rival pricing page: Pro costs 10 a month');
  const mark = 'CAPMARK the Pro plan is about to double';
  await w.call(w.writer, 'describe_artifact', { artifact_id: a.id, description: mark });
  return { mark, ids: [a.id], artifactId: a.id };
}

/** An alias only the writer's fact attests: a loser named by it merged into a public survivor. */
function alias(w: World): Pick<Served, 'mark' | 'ids'> & { entityId: string } {
  const survivor = w.entity('Vandelay');
  w.fact(w.runOf(), survivor.id, 'Vandelay sells imports');
  const loser = w.entity('Zorvex');
  w.fact(w.writer, loser.id, 'Zorvex sells exports');
  mergeEntities(w.t.store, survivor.id, loser.id, 'alice');
  return { mark: 'Zorvex', ids: [loser.id], entityId: survivor.id };
}

const WALK = { subject: { kind: 'company', name: 'Acme' }, flow_type_key: 'sign_up', variant: 'Email', primary: true, name: 'Sign up', goal: 'Create an account', reached_goal: true };
/** The walk's two steps, the first with `expected` text (held) when given. */
const steps = (expected?: string) =>
  ['Open the sign-up page', 'Fill the form'].map((action, i) => ({ action, observation: 'seen', ...(i === 0 && expected ? { expected, expectation: 'met' } : {}) }));

const READS: Array<{ name: string; make: (w: World) => Promise<Served> }> = [
  {
    name: 'read_artifact, outline: a caption',
    make: async (w) => {
      const c = await caption(w);
      return { ...c, read: (x, ctx) => x.call(ctx, 'read_artifact', { artifact_id: c.artifactId, mode: 'outline' }) };
    },
  },
  {
    name: 'read_artifact, text: a caption',
    make: async (w) => {
      const c = await caption(w);
      return { ...c, read: (x, ctx) => x.call(ctx, 'read_artifact', { artifact_id: c.artifactId, mode: 'text' }) };
    },
  },
  {
    name: 'expand of the artifact: a caption',
    make: async (w) => {
      const c = await caption(w);
      return { ...c, read: (x, ctx) => x.call(ctx, 'expand', { id: c.artifactId }) };
    },
  },
  {
    name: 'search over artifacts: a caption',
    make: async (w) => {
      const c = await caption(w);
      return { ...c, read: (x, ctx) => x.call(ctx, 'search', { query: 'CAPMARK', kinds: ['artifact'] }) };
    },
  },
  {
    name: 'the reviewer prompt: expected text of the flow under review',
    make: async (w) => {
      const mark = 'REVMARK a two-field form';
      w.t.store.tasks.update(w.writer.taskId!, { type: 'flow_walkthrough' });
      const saved = (await w.call(w.writer, 'save_flow', { ...WALK, steps: steps(mark) })) as { flow: { id: string } };
      return {
        mark, ids: [saved.flow.id],
        read: async (x, ctx) => {
          const input = reviewerRunInput(x.t.deps, x.t.store.tasks.get(x.writer.taskId!)!, 1);
          recordPromptReads({ store: x.t.store }, ctx, input.promptReads);
          return { prompt: input.prompt, reads: input.promptReads };
        },
      };
    },
  },
  {
    name: 'get_card: an alias',
    make: async (w) => {
      const a = alias(w);
      return { ...a, read: (x, ctx) => x.call(ctx, 'get_card', { entity_id: a.entityId }) };
    },
  },
  {
    name: 'expand of the entity: an alias',
    make: async (w) => {
      const a = alias(w);
      return { ...a, read: (x, ctx) => x.call(ctx, 'expand', { id: a.entityId }) };
    },
  },
  {
    name: 'a briefing: an entity name only the writer\'s fact attests',
    make: async (w) => {
      const e = w.entity('Quorblex');
      w.fact(w.writer, e.id, 'Quorblex cut its prices');
      return {
        mark: 'Quorblex', ids: [e.id],
        read: async (x, ctx) => {
          const b = synthesisBriefing({ store: x.t.store, config: x.t.config }, { workspaceId: x.root, role: 'synthesizer' });
          recordPromptReads({ store: x.t.store }, ctx, promptReadsOf(b));
          return b;
        },
      };
    },
  },
  {
    name: 'expand of a flow: expected text the writer filled',
    make: async (w) => {
      const saved = (await w.call(w.runOf('flow_walkthrough'), 'save_flow', { ...WALK, steps: steps() })) as { flow: { id: string } };
      const mark = 'EXPMARK a one-field form';
      w.t.store.tasks.update(w.writer.taskId!, { type: 'flow_walkthrough' });
      await w.call(w.writer, 'save_flow', { ...WALK, steps: steps(mark) });
      return { mark, ids: [saved.flow.id], read: (x, ctx) => x.call(ctx, 'expand', { id: saved.flow.id }) };
    },
  },
];

describe('round 14, direction A: what a later-exposed writer wrote is upload-derived on every read path, at read and export time', () => {
  for (const { name, make } of READS) {
    it(name, async () => {
      const w = world();
      const x = await make(w);
      // Served while the writer is public: not marked, the reader not exposed, its quote exported.
      const reader = w.runOf('synthesize_recommendations');
      const before = await x.read(w, reader);
      expect(JSON.stringify(before)).toContain(x.mark.split(' ')[0]);
      expect(marked(before)).toBe(false);
      expect(runIsUploadExposed(w.t.store, reader.agentRunId)).toBe(false);
      await w.call(reader, 'log_decision', { what: `Use this: ${x.mark}`, why: 'it was served', confidence: 0.5 });
      expect(exportTrainingData(w.root, { store: w.t.store })).toContain(`Use this: ${x.mark}`);

      w.classify();

      // (a) a fresh read marks X
      expect(marked(await x.read(w, w.runOf('synthesize_recommendations')))).toBe(true);
      for (const id of x.ids) expect(servedIsUploadDerived(w.t.store, id)).toBe(true);
      // (b) the earlier reader is exposed
      expect(runIsUploadExposed(w.t.store, reader.agentRunId)).toBe(true);
      // (c) its Decision quoting X is not in the default export, (d) nor is X
      const exported = exportTrainingData(w.root, { store: w.t.store });
      expect(exported).not.toContain(x.mark.split(' ')[0]);
      const refs = knowledgeRepos(w.t.store).retrievalEvents.list({ workspaceId: w.root }).flatMap((e) => e.resultIds.map((r) => r.id));
      for (const id of new Set([...x.ids, ...refs.filter((r) => r.startsWith('enr_'))])) expect(exported).not.toContain(id);
      // Kept with includeUploads: the quote was there to leave out.
      expect(exportTrainingData(w.root, { store: w.t.store }, true)).toContain(`Use this: ${x.mark}`);
    });
  }
});

/** Council round 15, test-value/F65: a label's writer is judged as a task too (`writerIsExposed`'s task arm). */
describe('round 15, test-value/F65: a caption is judged by the task of the run that wrote it', () => {
  it('a public run R of task T writes a caption; another run of T reads an upload: the caption is upload-derived and its reader exposed', async () => {
    const w = world();
    const r = w.runOf();
    const a = w.page('Rival pricing page');
    await w.call(r, 'describe_artifact', { artifact_id: a.id, description: 'TASKMARK the caption' });
    const reader = w.runOf('synthesize_recommendations');
    await w.call(reader, 'read_artifact', { artifact_id: a.id, mode: 'outline' });
    expect(runIsUploadExposed(w.t.store, reader.agentRunId)).toBe(false);
    // Another run of T reads an upload: T is upload-exposed, R itself is not.
    const other = newId('arun');
    w.t.store.agentRuns.insert({ id: other, workspaceId: w.root, taskId: r.taskId!, role: 'worker', model: r.model, token: other, status: 'running', startedAt: new Date().toISOString() });
    const upload = w.page('an uploaded deck');
    w.t.store.artifacts.update(upload.id, { uploadDerived: true });
    recordRetrieval({ store: w.t.store }, { workspaceId: w.root, agentRunId: other, taskId: r.taskId!, role: 'worker' }, {
      tool: 'read_artifact', query: upload.id, scope: 'node', results: [{ id: upload.id, kind: 'artifact' }], pieces: [], tokensReturned: 10, latencyMs: 1, uploadDerived: true,
    });
    expect(runIsUploadExposed(w.t.store, r.agentRunId)).toBe(false);
    expect(servedIsUploadDerived(w.t.store, a.id)).toBe(true);
    expect(runIsUploadExposed(w.t.store, reader.agentRunId)).toBe(true);
    expect(exportTrainingData(w.root, { store: w.t.store })).not.toContain('TASKMARK');
  });
});

/**
 * Council round 15, direction A2 (privacy/F10 = correctness privacy/F16; privacy/F16): a read records what it served,
 * by opaque references to the exact pieces (each served label's write, each served name's reference, each served
 * expected text's step), and the retrieval replay judges those, not the item's current label or name. So text replaced
 * after the read keeps the provenance of what the reader actually got.
 */
describe('round 15, direction A2: a read records the pieces it served', () => {
  it('a caption replaced after the read, then its writer classified: the earlier reader is exposed and its quote left out', async () => {
    const w = world();
    // A public run saved the page; the writer captioned it (filling an empty caption).
    const saver = w.runOf();
    const page = w.t.artifacts.save({ workspaceId: w.root, kind: 'text', mime: 'text/plain', bytes: 'Rival pricing page', agentRunId: saver.agentRunId, taskId: saver.taskId! });
    const c = { mark: 'CAPMARK the Pro plan is about to double', artifactId: page.id };
    await w.call(w.writer, 'describe_artifact', { artifact_id: c.artifactId, description: c.mark });
    const reader = w.runOf('synthesize_recommendations');
    await w.call(reader, 'read_artifact', { artifact_id: c.artifactId, mode: 'outline' });
    await w.call(reader, 'log_decision', { what: `Use this: ${c.mark}`, why: 'it was served', confidence: 0.5 });
    // The saving run replaces the caption: the row serves the new one now.
    await w.call(saver, 'describe_artifact', { artifact_id: c.artifactId, description: 'NEWCAP a plain pricing page' });
    expect(JSON.stringify(w.t.store.artifacts.get(c.artifactId))).not.toContain('CAPMARK');
    w.classify();
    expect(runIsUploadExposed(w.t.store, reader.agentRunId)).toBe(true);
    expect(exportTrainingData(w.root, { store: w.t.store })).not.toContain('CAPMARK');
    expect(exportTrainingData(w.root, { store: w.t.store }, true)).toContain(`Use this: ${c.mark}`);
    // A reader of the new caption only is not exposed by the old writer.
    const later = w.runOf('synthesize_recommendations');
    await w.call(later, 'read_artifact', { artifact_id: c.artifactId, mode: 'outline' });
    expect(runIsUploadExposed(w.t.store, later.agentRunId)).toBe(false);
  });

  it('an entity renamed (a public record attests the new name), then its old name\'s only writer classified: the earlier reader is exposed', async () => {
    const w = world();
    const e = w.entity('Quorblex');
    w.fact(w.writer, e.id, 'Quorblex cut its prices');
    const reader = w.runOf('synthesize_recommendations');
    const card = await w.call(reader, 'get_card', { entity_id: e.id });
    expect(JSON.stringify(card)).toContain('Quorblex');
    await w.call(reader, 'log_decision', { what: 'Watch Quorblex closely', why: 'it was served', confidence: 0.5 });
    renameEntity(w.t.store, e.id, 'Zentrix Labs');
    w.fact(w.runOf(), e.id, 'Zentrix Labs hired a sales team');
    w.classify();
    expect(runIsUploadExposed(w.t.store, reader.agentRunId)).toBe(true);
    expect(exportTrainingData(w.root, { store: w.t.store })).not.toContain('Watch Quorblex closely');
    // A card now serves the old name as an alias, marked as resting on an upload.
    const now = await w.call(w.runOf('synthesize_recommendations'), 'get_card', { entity_id: e.id });
    expect(JSON.stringify(now)).toContain('Zentrix Labs');
    expect(marked(now)).toBe(true);
  });

  it('an old-format read (no recorded pieces) is judged by the current labels, as before', async () => {
    const w = world();
    const c = await caption(w);
    const reader = w.runOf('synthesize_recommendations');
    recordRetrieval({ store: w.t.store }, { workspaceId: w.root, agentRunId: reader.agentRunId, taskId: reader.taskId!, role: 'worker' }, {
      tool: 'read_artifact', query: c.artifactId, scope: 'node', results: [{ id: c.artifactId, kind: 'artifact' }], pieces: [], tokensReturned: 10, latencyMs: 1, uploadDerived: false,
    });
    w.t.store.db.prepare('DELETE FROM retrieval_pieces WHERE retrieval_event_id IN (SELECT id FROM retrieval_events WHERE agent_run_id = ?)').run(reader.agentRunId);
    expect(runIsUploadExposed(w.t.store, reader.agentRunId)).toBe(false);
    w.classify();
    expect(runIsUploadExposed(w.t.store, reader.agentRunId)).toBe(true);
  });
});

/**
 * Council round 16 (privacy/F10, privacy/F16): every piece of text a read renders is recorded at render time by the
 * code that renders it, and the read logs exactly those pieces (never re-resolved from the ids later).
 */
describe('round 16: a read logs the pieces its renderer served', () => {
  it('privacy/F10: expand serves a duplicate capture\'s own caption; its writer classified later exposes the reader', async () => {
    const w = world();
    const saver = w.runOf();
    const bytes = 'Rival pricing page, the same bytes twice';
    const page = w.t.artifacts.save({
      workspaceId: w.root, kind: 'text', mime: 'text/plain', bytes, description: 'a plain pricing page', agentRunId: saver.agentRunId, taskId: saver.taskId!,
    });
    // The writer captures the same bytes again with its own caption: the row keeps the first one.
    w.t.artifacts.save({
      workspaceId: w.root, kind: 'text', mime: 'text/plain', bytes, title: 'DUPTITLE', note: 'DUPNOTE', description: 'DUPMARK the Pro plan doubles',
      agentRunId: w.writer.agentRunId, taskId: w.writer.taskId!,
    });
    expect(JSON.stringify(w.t.store.artifacts.get(page.id))).not.toContain('DUP');
    const reader = w.runOf('synthesize_recommendations');
    expect(JSON.stringify(await w.call(reader, 'expand', { id: page.id }))).toContain('DUPMARK');
    await w.call(reader, 'log_decision', { what: 'Use this: DUPMARK the Pro plan doubles', why: 'it was served', confidence: 0.5 });
    expect(runIsUploadExposed(w.t.store, reader.agentRunId)).toBe(false);
    w.classify();
    expect(runIsUploadExposed(w.t.store, reader.agentRunId)).toBe(true);
    expect(exportTrainingData(w.root, { store: w.t.store })).not.toContain('DUPMARK');
    // A reader of the row's own labels only (read_artifact lists no capture) is not exposed by the duplicate's writer.
    const other = w.runOf('synthesize_recommendations');
    await w.call(other, 'read_artifact', { artifact_id: page.id, mode: 'outline' });
    expect(runIsUploadExposed(w.t.store, other.agentRunId)).toBe(false);
  });

  it('privacy/F16: a briefing renders a name, the entity is renamed while the run waits to start: the read logs the name it rendered', async () => {
    const w = world();
    const e = w.entity('Quorblex');
    w.fact(w.writer, e.id, 'It cut its prices');
    const reader = w.runOf('synthesize_recommendations');
    const b = synthesisBriefing({ store: w.t.store, config: w.t.config }, { workspaceId: w.root, role: 'synthesizer' });
    expect(b.section).toContain('Quorblex');
    // Queued (waiting for budget or a worker slot): the entity is renamed and a public record attests the new name.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const supervisor = {
      run: async (opts: { ctx: Omit<RunContext, 'agentRunId'>; beforeStart?: (ctx: RunContext) => void }) => {
        await gate;
        opts.beforeStart?.({ ...opts.ctx, agentRunId: reader.agentRunId, ...(reader.taskId ? { taskId: reader.taskId } : {}) });
        return { agentRunId: reader.agentRunId, exitCode: 0, events: [], status: 'succeeded' as const, attempts: 1 };
      },
    } as unknown as ResearchDeps['supervisor'];
    const started = runAgent({ ...w.t.deps, supervisor }, {
      kind: 'work', role: 'synthesizer', workspaceId: w.root, round: 1, attempt: 1, prompt: b.section, systemPrompt: 's', model: reader.model,
      needsBrowser: false, promptVersion: 'pv', promptReads: promptReadsOf(b),
    });
    renameEntity(w.t.store, e.id, 'Zentrix Labs');
    w.fact(w.runOf(), e.id, 'Zentrix Labs hired a sales team');
    release();
    await started;
    w.classify();
    expect(runIsUploadExposed(w.t.store, reader.agentRunId)).toBe(true);
  });
});

/**
 * Council round 17, privacy/F10 + gemini/G2 (export): the export judges each retrieval event it writes by the pieces the
 * read recorded, through the writer-aware predicate, for a user's read (no run to be exposed) as for an agent's.
 */
describe('round 17: an exported retrieval event is judged by the pieces it served', () => {
  const exportedReads = (w: World): string[] =>
    exportTrainingData(w.root, { store: w.t.store })
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { type: string; retrievalEvent?: { id: string } })
      .filter((l) => l.type === 'retrieval_event')
      .map((l) => l.retrievalEvent!.id);
  const asUser = (w: World, tool: 'search' | 'get_card', input: Record<string, unknown>) => {
    const r = knowledgeRead({ store: w.t.store, config: w.t.config, files: w.t.artifacts }, { workspaceId: w.root, role: 'user' }, tool, input as never);
    expect(r.ok).toBe(true);
    return r as Extract<typeof r, { ok: true }>;
  };

  it('a user\'s search served a caption; its writer classified later: the read leaves the default export', async () => {
    const w = world();
    const c = await caption(w);
    const read = asUser(w, 'search', { query: 'CAPMARK', kinds: ['artifact'] });
    expect(JSON.stringify(read.data)).toContain('CAPMARK');
    expect(exportedReads(w)).toContain(read.retrievalEventId);
    w.classify();
    expect(servedIsUploadDerived(w.t.store, c.artifactId)).toBe(true);
    expect(exportedReads(w)).not.toContain(read.retrievalEventId);
  });

  it('a user\'s card served an old name; the entity is renamed (publicly attested), then the old name\'s writer classified: the read leaves the export', async () => {
    const w = world();
    const e = w.entity('Quorblex');
    w.fact(w.writer, e.id, 'Quorblex cut its prices');
    const read = asUser(w, 'get_card', { entity_id: e.id });
    expect(JSON.stringify(read.data)).toContain('Quorblex');
    renameEntity(w.t.store, e.id, 'Zentrix Labs');
    w.fact(w.runOf(), e.id, 'Zentrix Labs hired a sales team');
    w.classify();
    expect(exportedReads(w)).not.toContain(read.retrievalEventId);
    // A user's card of the new name only stays in.
    const later = asUser(w, 'search', { query: 'Zentrix', kinds: ['fact'] });
    expect(exportedReads(w)).toContain(later.retrievalEventId);
  });
});

/**
 * Council round 17, privacy/F10 (c): a line whose text comes from a piece other than its row's own labels (another
 * capture's caption or flow name, a subject's name) is marked by that piece's writer too, and the read logged with
 * `uploadDerived` true.
 */
describe('round 17: a line rendered from a duplicate capture is marked by the capture\'s writer', () => {
  const lastRead = (w: World, runId: string) =>
    knowledgeRepos(w.t.store).retrievalEvents.list({ workspaceId: w.root }).filter((e) => e.agentRunId === runId).at(-1)!;
  /** A public run saves a page of entity Vandelay walking "Sign up"; the writer captures the same bytes as "DUPFLOW". */
  function duplicated(w: World) {
    const saver = w.runOf();
    const e = w.entity('Vandelay');
    w.fact(saver, e.id, 'Vandelay sells imports');
    const bytes = 'Rival sign-up page, the same bytes twice';
    const page = w.t.artifacts.save({
      workspaceId: w.root, kind: 'screenshot', mime: 'image/png', bytes, title: 'Sign-up page', flow: 'Sign up', step: 1, note: 'first', description: 'a sign-up form', entityId: e.id,
      agentRunId: saver.agentRunId, taskId: saver.taskId!,
    });
    w.t.artifacts.save({
      workspaceId: w.root, kind: 'screenshot', mime: 'image/png', bytes, title: 'DUPTITLE', flow: 'DUPFLOW', step: 2, note: 'DUPNOTE', description: 'DUPMARK the Pro plan doubles', entityId: e.id,
      agentRunId: w.writer.agentRunId, taskId: w.writer.taskId!,
    });
    w.classify();
    expect(servedIsUploadDerived(w.t.store, page.id)).toBe(false);
    return { page, entityId: e.id };
  }

  it('expand of the artifact: the duplicate capture\'s item is marked upload and the read is logged upload-derived', async () => {
    const w = world();
    const { page } = duplicated(w);
    const reader = w.runOf('synthesize_recommendations');
    const out = (await w.call(reader, 'expand', { id: page.id })) as { items: Array<Record<string, unknown>> };
    const dup = out.items.find((i) => i.type === 'capture' && JSON.stringify(i).includes('DUPMARK'))!;
    expect(dup.upload).toBe(true);
    expect(out.items.find((i) => i.type === 'capture' && i.title === 'Sign-up page')!.upload).toBeUndefined();
    expect(lastRead(w, reader.agentRunId).uploadDerived).toBe(true);
  });

  it('get_card: the flow line named by the duplicate capture is marked [upload] and the read is logged upload-derived', async () => {
    const w = world();
    const { entityId } = duplicated(w);
    const reader = w.runOf('synthesize_recommendations');
    const card = JSON.stringify(await w.call(reader, 'get_card', { entity_id: entityId }));
    expect(card).toMatch(/flow \\"DUPFLOW\\"[^"]*\[upload\]/);
    expect(card).not.toMatch(/flow \\"Sign up\\"[^"]*\[upload\]/);
    expect(lastRead(w, reader.agentRunId).uploadDerived).toBe(true);
  });
});

describe('round 17: the reviewer prompt\'s flow line is marked by its subject\'s name', () => {
  it('a flow whose subject name only the exposed writer\'s task attests: the outputs read is upload-derived', async () => {
    const w = world();
    w.t.store.tasks.update(w.writer.taskId!, { type: 'flow_walkthrough' });
    await w.call(w.writer, 'save_flow', { ...WALK, subject: { kind: 'competitor', name: 'Quorblex' }, steps: steps() });
    const outputs = () => reviewerRunInput(w.t.deps, w.t.store.tasks.get(w.writer.taskId!)!, 1).promptReads.find((r) => r.query.startsWith('review outputs'))!;
    expect(outputs().uploadDerived).toBe(false);
    w.classify();
    expect(outputs().uploadDerived).toBe(true);
  });
});

describe('round 17: the retrieval log ORs the listed pieces into a read\'s flag', () => {
  it('a renderer that listed an upload-derived piece without flagging its line: the read is stored upload-derived', () => {
    const w = world();
    const page = w.t.artifacts.save({ workspaceId: w.root, kind: 'text', mime: 'text/plain', bytes: 'a page', title: 'NETMARK', agentRunId: w.writer.agentRunId, taskId: w.writer.taskId! });
    w.classify();
    const capture = knowledgeRepos(w.t.store).artifactCaptures.list({ artifactId: page.id })[0]!;
    const ev = recordRetrieval({ store: w.t.store }, { workspaceId: w.root, role: 'user' }, {
      tool: 'expand', query: page.id, scope: 'node', results: [], pieces: [{ kind: 'capture', id: capture.id }], tokensReturned: 1, latencyMs: 1, uploadDerived: false,
    });
    expect(ev.uploadDerived).toBe(true);
  });
});

/**
 * Council round 17, correctness/F28: `read_flow_catalog` serves the node's subjects by name. The read is logged with
 * the names' pieces, so a reader of a name only an exposed writer's records attest is exposed.
 */
describe('round 17: read_flow_catalog logs the names it served (correctness/F28)', () => {
  it('a competitor subject named only by the writer\'s competitor row: the catalog reader is exposed once the writer is', async () => {
    const w = world();
    const e = w.entity('Quorblex');
    const now = new Date().toISOString();
    w.t.store.competitors.insert({
      id: newId('cmp'), workspaceId: w.root, name: 'Quorblex', threat: 3, directness: 3, comparison: { pricing: 3, onboarding: 3, ux: 3, features: 3 },
      evidence: [w.page('Quorblex pricing').id], taskId: w.writer.taskId!, entityId: e.id, createdAt: now, updatedAt: now, status: 'verified',
    });
    const reader = w.runOf('flow_walkthrough');
    expect(JSON.stringify(await w.call(reader, 'read_flow_catalog', {}))).toContain('Quorblex');
    const reads = knowledgeRepos(w.t.store).retrievalEvents.list({ workspaceId: w.root }).filter((x) => x.agentRunId === reader.agentRunId);
    expect(reads.map((x) => x.resultIds.map((r) => r.id)).flat()).toContain(e.id);
    expect(runIsUploadExposed(w.t.store, reader.agentRunId)).toBe(false);
    w.classify();
    expect(runIsUploadExposed(w.t.store, reader.agentRunId)).toBe(true);
  });

  it('sibling: save_flow answering "exists" lists the current flows\' variants; a screenshot of one classified later exposes the walker', async () => {
    const w = world();
    const shot = w.t.artifacts.save({ workspaceId: w.root, kind: 'screenshot', mime: 'image/png', bytes: 'sign-up screenshot' });
    const first = steps().map((s, i) => (i === 0 ? { ...s, artifact_id: shot.id } : s));
    await w.call(w.runOf('flow_walkthrough'), 'save_flow', { ...WALK, variant: 'VARMARK email', steps: first });
    const walker = w.runOf('flow_walkthrough');
    const other = [{ action: 'Open the sign-up page', observation: 'a different form' }];
    const answer = (await w.call(walker, 'save_flow', { ...WALK, variant: 'VARMARK email', steps: other })) as { saved: boolean; reason?: string };
    expect(answer).toMatchObject({ saved: false, reason: 'exists' });
    expect(JSON.stringify(answer)).toContain('VARMARK');
    expect(runIsUploadExposed(w.t.store, walker.agentRunId)).toBe(false);
    w.t.store.artifacts.update(shot.id, { uploadDerived: true });
    expect(runIsUploadExposed(w.t.store, walker.agentRunId)).toBe(true);
  });
});
