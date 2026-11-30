/**
 * One walk of the upload provenance: every recursive step (`itemIsUploadDerived`, `runIsUploadExposed`, the entity
 * name rule and the references it reads) shares one of these, so a cycle (a flow judged by its writer run, the run by
 * what it read, an entity it read by the records naming it, among them the flow) ends instead of starting a fresh
 * walk at each hop (council round 12, correctness/F25).
 *
 * The answer does not depend on the order the walk meets the records in (council round 13, test-value/F56 =
 * correctness/F25 = privacy/F20). Each node is a monotone function of the nodes it reads: an item is derived when it
 * is a direct upload or reaches one (its evidence, its writer runs, a run's reads), and an entity name is upload-only
 * when no public usable reference attests it. The walk answers with the least fixed point of those functions over
 * the nodes the question reaches: for the item and run nodes that is plain reachability of a direct upload, and a
 * cycle with no upload on it is not derived.
 *
 * How: a top-level question is evaluated in passes. Within a pass each node is computed once; a node reached again
 * while it is being computed (a cycle back) reads the value the previous pass gave it (`false` in the first). A pass
 * that read no cycle-back value different from the value its node ended with is exact, and every node it computed is
 * settled. Otherwise the next pass starts from this pass's values. Values only grow from pass to pass and never pass
 * the fixed point, so a `true` is final as soon as it is computed, and a `false` only when its pass is exact.
 * A walk lives for one top-level question by default, so a later classification is seen by the next question.
 */
export type ProvenanceWalk = {
  /** Exact answers: every `true` as soon as it is found, a `false` once its pass is exact. */
  readonly settled: Map<string, boolean>;
  /** This pass's values. */
  readonly pass: Map<string, boolean>;
  /** The previous pass's values, read on a cycle back. */
  readonly previous: Map<string, boolean>;
  /** The value each cycle back read in this pass. */
  readonly cycleReads: Map<string, boolean>;
  readonly inProgress: Set<string>;
};

export const newProvenanceWalk = (): ProvenanceWalk => ({
  settled: new Map(), pass: new Map(), previous: new Map(), cycleReads: new Map(), inProgress: new Set(),
});

/** The value of node `key` in `walk` (see the module doc); `compute` reads the nodes it depends on through `walk`. */
export function walkNode(walk: ProvenanceWalk, key: string, compute: () => boolean): boolean {
  const settled = walk.settled.get(key);
  if (settled !== undefined) return settled;
  return walk.inProgress.size === 0 ? settle(walk, key, compute) : visit(walk, key, compute);
}

/** A top-level question: passes until one is exact, then every value of that pass is settled. */
function settle(walk: ProvenanceWalk, key: string, compute: () => boolean): boolean {
  for (;;) {
    walk.pass.clear();
    walk.cycleReads.clear();
    const value = visit(walk, key, compute);
    const exact = [...walk.cycleReads].every(([k, read]) => read === (walk.pass.get(k) ?? read));
    if (exact) {
      for (const [k, v] of walk.pass) walk.settled.set(k, v);
      walk.pass.clear();
      walk.previous.clear();
      walk.cycleReads.clear();
      return value;
    }
    for (const [k, v] of walk.pass) walk.previous.set(k, v);
  }
}

function visit(walk: ProvenanceWalk, key: string, compute: () => boolean): boolean {
  const known = walk.pass.get(key);
  if (known !== undefined) return known;
  if (walk.inProgress.has(key)) {
    const read = walk.previous.get(key) ?? false;
    walk.cycleReads.set(key, read);
    return read;
  }
  walk.inProgress.add(key);
  let value: boolean;
  try {
    value = compute();
  } finally {
    walk.inProgress.delete(key);
  }
  walk.pass.set(key, value);
  if (value) walk.settled.set(key, true);
  return value;
}
