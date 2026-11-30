/**
 * The cause chain as served (design 2026-11-26-review-signals-design.md §4.2, §8): a flag stores ids and
 * change kinds only; a reader gets each link with the served text of its id (`servedLine`: the tree's
 * identity secrets redacted, then cut), so the upload, withholding and redaction rules of the store
 * apply as everywhere. A link to private research (a copy only withheld own-stakeholder research
 * captured, a finding of a withheld task) is served without its text (`withheld: true`).
 */
import { artifactLabelWriters } from '../evidence/artifacts.js';
import { flowRepos } from '../flows/repos.js';
import { servedLine } from '../knowledge/texts.js';
import { exportExclusion } from '../scoring/export.js';
import { artifactWithheld, withholding } from '../stakeholders/withheld.js';
import type { Store } from '../store/db.js';
import { rootOf } from '../workspace/tree.js';
import { flaggedItem, flagRepo, flagServesUpload, inTreeArtifact, recordServedWriters } from './store.js';
import type { ChainLink, EvidenceFlag } from './types.js';

/** Longest served label of a link. */
const LABEL_MAX = 160;
const GONE = 'no longer stored';

export type ServedLink = ChainLink & { label: string; withheld?: true; refLabel?: string; byLabel?: string };

/**
 * Keeps on each of `flags` what it serves now (council rounds 9 and 11, privacy/F10): who wrote the labels its chain
 * serves (`chainWriters`, kept for good, so a writer classified upload-exposed later counts at export time), and its
 * stored bit, which becomes true and stays so once what it serves is upload-derived or an exposed output (a sticky
 * shortcut). Run whenever a chain is served (`servedChains`) and when a person acts on a flag (`actions.ts`), so a
 * reason written about what the person read follows what they read, whatever the labels become later. Returns the
 * flags as they are now.
 */
export function keepServedUploadBit(store: Store, flags: EvidenceFlag[]): EvidenceFlag[] {
  let exclusion: ReturnType<typeof exportExclusion> | undefined;
  const excluded = (id: string) => (exclusion ??= exportExclusion(store)).has(id);
  return flags.map((f) => {
    recordServedWriters(store, f.id, chainWriters(store, f));
    // Set once what it serves is upload-derived; cleared only when a foreign link alone set it (council round 17, F26).
    const serves = flagServesUpload(store, f, excluded);
    return serves !== f.uploadDerived ? flagRepo(store).update(f.id, { uploadDerived: serves }) : f;
  });
}

/**
 * The runs and tasks that wrote the labels a flag's chain serves now (`servedChain`): an artifact's label writers
 * (`artifactLabelWriters`), the task of a finding, a flow version or a flagged item (a persona or competitor row is
 * saved again in place by another task), for each link and the replacement or new capture it names. A schedule's name
 * is the person's own.
 */
function chainWriters(store: Store, flag: Pick<EvidenceFlag, 'chain' | 'rootWorkspaceId'>): string[] {
  const known = (id: string) => inTreeArtifact(store, flag.rootWorkspaceId, id);
  const of = (kind: ChainLink['kind'], id: string): Array<string | undefined> => {
    switch (kind) {
      case 'artifact':
        return known(id) ? artifactLabelWriters(store, id) : [];
      case 'finding':
        return [store.findings.get(id)?.taskId];
      case 'flow':
        return [flowRepos(store).flows.get(id)?.taskId];
      default:
        return [flaggedItem(store, kind, id)?.row.taskId];
    }
  };
  const out = new Set<string>();
  for (const link of flag.chain) {
    for (const w of of(link.kind, link.id)) if (w) out.add(w);
    if (link.ref && (link.change === 'replaced_by' || link.change === 'new_capture')) {
      for (const w of of(link.change === 'replaced_by' ? 'finding' : 'artifact', link.ref)) if (w) out.add(w);
    }
  }
  return [...out];
}

/** The chains of `flags` as served (`servedChain`), after keeping what each served (`keepServedUploadBit`). */
export function servedChains(store: Store, workspaceId: string, flags: EvidenceFlag[]): Array<{ flag: EvidenceFlag; chain: ServedLink[] }> {
  return keepServedUploadBit(store, flags).map((flag) => ({ flag, chain: servedChain(store, workspaceId, flag) }));
}

/** The chain of one flag with its labels; a page gets it through `servedChains`, which keeps what it served. */
export function servedChain(store: Store, workspaceId: string, flag: Pick<EvidenceFlag, 'chain'>): ServedLink[] {
  const w = withholding(store);
  const line = (text: string) => servedLine(store, workspaceId, text, LABEL_MAX);
  const root = rootOf(store, workspaceId);

  /** The served label of a link's id, or `undefined` when it is withheld. */
  const labelOf = (kind: ChainLink['kind'], id: string): string | undefined => {
    switch (kind) {
      case 'artifact': {
        // Another tree's artifact is an unknown id before anything else is looked up (round 15, direction C2).
        const a = inTreeArtifact(store, root, id);
        if (!a) return GONE;
        if (artifactWithheld(store, id)) return undefined;
        return line(a.title ?? a.description ?? a.sourceUrl ?? a.kind);
      }
      case 'finding': {
        const f = store.findings.get(id);
        if (!f) return GONE;
        if (w.task(store.tasks.get(f.taskId))) return undefined;
        return line(`${f.subject}: ${f.claim}`);
      }
      case 'flow': {
        const f = flowRepos(store).flows.get(id);
        return f ? line(f.name) : GONE;
      }
      default: {
        const item = flaggedItem(store, kind, id);
        if (!item) return GONE;
        switch (item.type) {
          case 'recommendation':
            return line(item.row.title);
          case 'hypothesis':
            return line(item.row.hypothesis);
          case 'persona':
            return line(item.row.segment);
          case 'competitor':
            return line(item.row.name);
          default:
            return GONE;
        }
      }
    }
  };

  return flag.chain.map((link) => {
    const label = labelOf(link.kind, link.id);
    if (label === undefined) return { ...link, label: 'withheld', withheld: true as const };
    const out: ServedLink = { ...link, label };
    // The new version of a replaced fact, or the new capture of a screenshot.
    if (link.ref && (link.change === 'replaced_by' || link.change === 'new_capture')) {
      const ref = labelOf(link.change === 'replaced_by' ? 'finding' : 'artifact', link.ref);
      if (ref !== undefined && ref !== GONE) out.refLabel = ref;
    }
    if (link.by?.startsWith('sch_')) {
      const s = store.schedules.get(link.by);
      if (s) out.byLabel = line(s.name);
    }
    return out;
  });
}
