/**
 * Council round 13, test-value/F56 = correctness/F25 = privacy/F20: the upload provenance does not depend on the order
 * the walk meets records in. Round 12's walk cached a `false` computed while a node up the stack was still in progress,
 * so a record read early in a cycle stayed "public" for the rest of the walk although the cycle reached an upload.
 * The walk now answers with plain reachability of a direct upload over the same edges (an entity name keeps its rule:
 * upload-only when no public usable reference attests it), and a cycle with no upload anywhere is not derived.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { RunContext } from '../../../src/core/harness/tokens.js';
import { ensureEntity } from '../../../src/core/knowledge/entityKeys.js';
import {
  entityIsUploadOnly, entityNamePiece, entityReferences, expectedPiece, itemIsUploadDerived, mergeSuggestionIsUploadOnly, type ServedPiece,
} from '../../../src/core/knowledge/provenance.js';
import { flowSteps } from '../../../src/core/flows/flows.js';
import { newProvenanceWalk } from '../../../src/core/knowledge/provenanceWalk.js';
import { recordRetrieval, runIsUploadExposed } from '../../../src/core/knowledge/retrievalLog.js';
import { LessonPrivacy } from '../../../src/core/learning/lessons/privacy.js';
import { exportExclusion } from '../../../src/core/scoring/export.js';
import type { Store } from '../../../src/core/store/db.js';
import { knowledgeRepos, newId } from '../../../src/core/store/repos.js';
import type { RetrievalResultRef } from '../../../src/core/types.js';
import { artifact, finding, flow, task, tree } from '../evidenceFlags/fixtures.js';
import { researchSetup } from '../helpers/research.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

function world() {
  const s = researchSetup(opened);
  const { root } = tree(s.store);
  const store = s.store;
  /** A worker run of a new task. */
  const run = (): RunContext => {
    const t = task(store, root, { phase: 'deep_dives', type: 'flow_walkthrough', status: 'running' });
    const id = newId('run');
    store.agentRuns.insert({ id, workspaceId: root, taskId: t.id, role: 'worker', model: t.model, token: id, status: 'done', startedAt: new Date().toISOString() });
    return { agentRunId: id, taskId: t.id, workspaceId: root, role: 'worker', model: t.model, promptVersion: 'pv' };
  };
  /**
   * `ctx` read `ids`, in that order, in one logged read, with what a read of them renders (council round 16): an
   * entity's name, a flow's expected texts.
   */
  const read = (ctx: RunContext, ids: string[]) =>
    recordRetrieval({ store }, ctx, {
      tool: 'get_card', query: 'q', scope: 'node', latencyMs: 1, tokensReturned: 10, uploadDerived: false,
      pieces: ids.flatMap((id): ServedPiece[] => {
        const e = knowledgeRepos(store).entities.get(id);
        if (e) return [entityNamePiece(store, e.id, e.name)];
        return id.startsWith('flw_') ? flowSteps(store, id).filter((x) => x.expected).map((x) => expectedPiece(id, x.seq)) : [];
      }),
      results: ids.map((id): RetrievalResultRef => ({ id, kind: id.startsWith('ent_') ? 'entity' : id.startsWith('flw_') ? 'flow' : 'artifact' })),
    });
  /** A flow version (of `subject`, or of an entity of its own) whose one step's expected text `writer` wrote. */
  const flowBy = (writer: RunContext, subject?: string) => {
    const f = flow(store, root, root, [artifact(store, root).id], subject ? { subjectEntityId: subject } : {});
    store.db
      .prepare("UPDATE flow_steps SET expected = 'A short form', expectation = 'met', expected_run_id = ?, expected_task_id = ? WHERE flow_id = ?")
      .run(writer.agentRunId!, writer.taskId!, f.id);
    return f.id;
  };
  const upload = () => artifact(store, root, { uploadDerived: true }).id;
  return { s, store, root, run, read, flowBy, upload };
}

describe('round 13: the provenance walk is order-independent reachability (test-value/F56 = correctness/F25 = privacy/F20)', () => {
  for (const order of ['[B, U]', '[U, B]'] as const) {
    it(`the probe: flows A and B of Zorblax, B's writer read A, A's writer read ${order}: both derived, Zorblax upload-only, a reader of it exposed`, () => {
      const { store, root, run, read, flowBy, upload } = world();
      const zorblax = ensureEntity(store, { rootWorkspaceId: root, workspaceId: root, kind: 'competitor', name: 'Zorblax' }).entity;
      const wA = run();
      const wB = run();
      const a = flowBy(wA, zorblax.id);
      const b = flowBy(wB, zorblax.id);
      const u = upload();
      read(wB, [a]);
      read(wA, order === '[B, U]' ? [b, u] : [u, b]);
      // Run C read Zorblax's card, and its task saved a finding.
      const c = run();
      read(c, [zorblax.id]);
      const f = finding(store, root, { taskId: c.taskId! });

      // Every entry point, asked first in a fresh walk, and the entity's references in one shared walk.
      expect(itemIsUploadDerived(store, a)).toBe(true);
      expect(itemIsUploadDerived(store, b)).toBe(true);
      expect(entityIsUploadOnly(store, zorblax.id)).toBe(true);
      expect(entityReferences(store, zorblax.id).filter((r) => r.kind === 'flow').map((r) => r.derived)).toEqual([true, true]);
      expect(runIsUploadExposed(store, c.agentRunId!)).toBe(true);
      const ex = exportExclusion(store);
      expect(ex.has(a)).toBe(true);
      expect(ex.has(b)).toBe(true);
      expect(ex.has(zorblax.id)).toBe(true);
      expect(ex.has(f.id)).toBe(true);
      expect(new LessonPrivacy(store).blocked(f.id)).toBe(true);
    });
  }

  it('one shared walk answers the same whichever record it is asked about first', () => {
    const { store, root, run, read, flowBy, upload } = world();
    const zorblax = ensureEntity(store, { rootWorkspaceId: root, workspaceId: root, kind: 'competitor', name: 'Zorblax' }).entity;
    const wA = run();
    const wB = run();
    const a = flowBy(wA, zorblax.id);
    const b = flowBy(wB, zorblax.id);
    read(wB, [a]);
    read(wA, [b, upload()]);
    const ids = [a, b, zorblax.id, wA.agentRunId!, wB.agentRunId!];
    const ask = (id: string, walk: ReturnType<typeof newProvenanceWalk>) =>
      id.startsWith('run_') ? runIsUploadExposed(store, id, walk) : itemIsUploadDerived(store, id, walk);
    for (const first of ids) {
      const walk = newProvenanceWalk();
      ask(first, walk);
      expect(ids.map((id) => ask(id, walk))).toEqual([true, true, true, true, true]);
    }
  });

  it('a merge suggestion shares the walk: either entity upload-only through the cycle makes it upload-only (test-value minor)', () => {
    const { store, root, run, read, flowBy, upload } = world();
    const zorblax = ensureEntity(store, { rootWorkspaceId: root, workspaceId: root, kind: 'competitor', name: 'Zorblax' }).entity;
    const other = ensureEntity(store, { rootWorkspaceId: root, workspaceId: root, kind: 'competitor', name: 'Zorblax Inc' }).entity;
    flowBy(run(), other.id); // the candidate is publicly attested
    const wA = run();
    const wB = run();
    const a = flowBy(wA, zorblax.id);
    const b = flowBy(wB, zorblax.id);
    read(wB, [a]);
    read(wA, [b, upload()]);
    const now = new Date().toISOString();
    const suggestion = knowledgeRepos(store).entityMergeSuggestions.insert({
      id: newId('ems'), rootWorkspaceId: root, entityId: other.id, candidateId: zorblax.id, score: 0.9, status: 'open', createdAt: now,
    });
    expect(itemIsUploadDerived(store, other.id)).toBe(false);
    expect(mergeSuggestionIsUploadOnly(store, suggestion.id)).toBe(true);
    expect(itemIsUploadDerived(store, suggestion.id)).toBe(true);
  });

  it('a merge suggestion shares the walk: a run shown the suggestion that then wrote a flow of its entity is a cycle that ends', () => {
    const { store, root, run, read, flowBy, upload } = world();
    const zorblax = ensureEntity(store, { rootWorkspaceId: root, workspaceId: root, kind: 'competitor', name: 'Zorblax' }).entity;
    const other = ensureEntity(store, { rootWorkspaceId: root, workspaceId: root, kind: 'competitor', name: 'Zorblax Inc' }).entity;
    flowBy(run(), other.id);
    const suggestion = knowledgeRepos(store).entityMergeSuggestions.insert({
      id: newId('ems'), rootWorkspaceId: root, entityId: other.id, candidateId: zorblax.id, score: 0.9, status: 'open', createdAt: new Date().toISOString(),
    });
    // The suggestion -> Zorblax -> its flow -> the flow's writer -> the suggestion it was shown.
    const writer = run();
    read(writer, [suggestion.id]);
    flowBy(writer, zorblax.id);
    expect(mergeSuggestionIsUploadOnly(store, suggestion.id)).toBe(false);
    expect(itemIsUploadDerived(store, suggestion.id)).toBe(false);
    expect(runIsUploadExposed(store, writer.agentRunId!)).toBe(false);
    // An upload the writer read as well reaches the whole cycle.
    read(writer, [upload()]);
    expect(itemIsUploadDerived(store, zorblax.id)).toBe(true);
    expect(itemIsUploadDerived(store, suggestion.id)).toBe(true);
  });

  it('test-value/F57: a pure cycle with no upload anywhere is not derived (public)', () => {
    const { store, root, run, read, flowBy } = world();
    const zorblax = ensureEntity(store, { rootWorkspaceId: root, workspaceId: root, kind: 'competitor', name: 'Zorblax' }).entity;
    const wA = run();
    const wB = run();
    const a = flowBy(wA, zorblax.id);
    const b = flowBy(wB, zorblax.id);
    read(wA, [b, zorblax.id]);
    read(wB, [a, zorblax.id]);
    for (const id of [a, b, zorblax.id]) expect(itemIsUploadDerived(store, id)).toBe(false);
    expect(runIsUploadExposed(store, wA.agentRunId!)).toBe(false);
    expect(runIsUploadExposed(store, wB.agentRunId!)).toBe(false);
    expect(entityIsUploadOnly(store, zorblax.id)).toBe(false);
    const ex = exportExclusion(store);
    for (const id of [a, b, zorblax.id]) expect(ex.has(id)).toBe(false);
  });

  it('every read order and question order on small random graphs matches a brute-force reachability oracle', () => {
    const { store, run, read, flowBy, upload } = world();
    let seed = 13;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const shuffle = <T>(xs: T[]): T[] => {
      const out = [...xs];
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [out[i], out[j]] = [out[j]!, out[i]!];
      }
      return out;
    };
    let graphs = 0;
    let derivedSeen = 0;
    for (let g = 0; g < 24; g++) {
      const n = 2 + (g % 4); // 2 to 5 flows
      // Flow i's writer reads some flows (a cycle is likely) and maybe the upload.
      const reads = Array.from({ length: n }, () => Array.from({ length: n }, (_, j) => j).filter(() => rand() < 0.45));
      const readsUpload = Array.from({ length: n }, () => rand() < 0.2);
      // The oracle: flow i is derived iff an upload is reachable from it (flow -> its writer -> what the writer read).
      const reaches = (i: number, seen = new Set<number>()): boolean => {
        if (seen.has(i)) return false;
        seen.add(i);
        return readsUpload[i]! || reads[i]!.some((j) => reaches(j, seen));
      };
      const expected = Array.from({ length: n }, (_, i) => reaches(i));
      for (let perm = 0; perm < 3; perm++) {
        const writers = Array.from({ length: n }, () => run());
        const flows = writers.map((w) => flowBy(w));
        const u = upload();
        writers.forEach((w, i) => read(w, shuffle([...reads[i]!.map((j) => flows[j]!), ...(readsUpload[i] ? [u] : [])])));
        // Each flow asked alone, then all of them in one shared walk in a random order.
        expect(flows.map((f) => itemIsUploadDerived(store, f))).toEqual(expected);
        const walk = newProvenanceWalk();
        const asked = new Map(shuffle(flows.map((f, i) => [f, i] as const)).map(([f, i]) => [i, itemIsUploadDerived(store, f, walk)]));
        expect(flows.map((_, i) => asked.get(i))).toEqual(expected);
        expect(writers.map((w) => runIsUploadExposed(store, w.agentRunId!))).toEqual(expected);
        graphs++;
      }
      derivedSeen += expected.filter(Boolean).length;
    }
    expect(graphs).toBe(72);
    expect(derivedSeen).toBeGreaterThan(5); // the graphs exercise both answers
  });
});
