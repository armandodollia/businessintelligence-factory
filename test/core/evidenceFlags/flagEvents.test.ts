/**
 * Which flags a feedback event acts on, and when such an event is upload-derived (council round 6, test-value/F33):
 * `flagIdsOfEvent` reads `flagId` and `flagIds` of both sides; `flagEventUploadDerived` is true when any of those flags
 * served upload-derived text, for "still holds" and for a re-synthesis whose clicked flag is public while another
 * flag of the item, queued with it, is not.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultConfig } from '../../../src/core/config/schema.js';
import { dismissFlag } from '../../../src/core/evidenceFlags/actions.js';
import { flagEventUploadDerived, flagIdsOfEvent, flagsOfEvent } from '../../../src/core/evidenceFlags/store.js';
import { sweepEvidenceFlags } from '../../../src/core/evidenceFlags/sweep.js';
import { listFeedback, recordFeedback } from '../../../src/core/feedback/events.js';
import { exportExclusion, exportTrainingData } from '../../../src/core/scoring/export.js';
import { buildBundle } from '../../../src/core/feedbackBundle/bundle.js';
import { openStore, type Store } from '../../../src/core/store/db.js';
import { finding, recommendation, replaceFinding, tree } from './fixtures.js';

let store: Store;
beforeEach(() => {
  store = openStore(':memory:');
});
afterEach(() => store.close());

const excluded = () => {
  const ex = exportExclusion(store);
  return (id: string) => ex.has(id);
};

describe('flagIdsOfEvent', () => {
  it('reads flagId and flagIds of the before and after, once each, strings only', () => {
    expect(flagIdsOfEvent({ beforeJson: { flagId: 'evf_a' } })).toEqual(['evf_a']);
    expect(flagIdsOfEvent({ afterJson: { flagId: 'evf_a', flagIds: ['evf_a', 'evf_b', 7, null] } })).toEqual(['evf_a', 'evf_b']);
    expect(flagIdsOfEvent({ beforeJson: { flagId: 'evf_a' }, afterJson: { flagIds: ['evf_c'] } })).toEqual(['evf_a', 'evf_c']);
    expect(flagIdsOfEvent({ beforeJson: { flagId: 3 }, afterJson: { flagIds: 'evf_x' } })).toEqual([]);
    expect(flagIdsOfEvent({})).toEqual([]);
    expect(flagIdsOfEvent({ afterJson: { include: true } })).toEqual([]);
  });
});

/** A recommendation citing two facts: `pub` replaced by a public version, `up` by an upload-derived one. */
function twoFlags() {
  const { root } = tree(store);
  const pub = finding(store, root);
  const up = finding(store, root, { claim: 'Acme Pro has 3 tiers' });
  const rec = recommendation(store, root, [pub.id, up.id]);
  replaceFinding(store, pub);
  const next = replaceFinding(store, up, 'Acme Pro has 4 tiers');
  store.findings.update(next.id, { uploadDerived: true });
  const flags = sweepEvidenceFlags(store, structuredClone(defaultConfig), root).created;
  const of = (citedId: string) => flags.find((f) => f.citedId === citedId)!;
  return { root, rec, public: of(pub.id), upload: of(up.id) };
}

describe('flagEventUploadDerived', () => {
  it('"still holds" on an upload-derived flag is upload-derived; on a public flag it is not', () => {
    const t = twoFlags();
    expect(t.public.uploadDerived).toBe(false);
    expect(t.upload.uploadDerived).toBe(true);
    dismissFlag(store, t.public.id, { actor: 'alice', reason: 'PUBLICHELD' });
    dismissFlag(store, t.upload.id, { actor: 'alice', reason: 'UPLOADHELD' });
    const [onPublic, onUpload] = listFeedback(store, { kind: 'evidence_flag_dismiss' });
    expect(flagsOfEvent(store, onPublic!).map((f) => f.id)).toEqual([t.public.id]);
    expect(flagEventUploadDerived(store, onPublic!, excluded())).toBe(false);
    expect(flagEventUploadDerived(store, onUpload!, excluded())).toBe(true);
    const out = exportTrainingData(t.root, { store });
    expect(out).toContain('PUBLICHELD');
    expect(out).not.toContain('UPLOADHELD');
  });

  it('a re-synthesis clicked on the public flag is upload-derived when another flag it queued is', () => {
    const t = twoFlags();
    const resynth = (flagIds: string[], reason: string) =>
      recordFeedback(store, {
        workspaceId: t.public.workspaceId, actor: 'alice', kind: 'evidence_flag_resynthesize', targetType: 'recommendation', targetId: t.rec.id,
        afterJson: { flagId: t.public.id, flagIds, action: 'resynthesize', taskId: 'tsk_x', pipelineId: 'pip_x', researchRunId: 'rrun_x' }, reason,
      });
    const both = resynth([t.public.id, t.upload.id], 'BOTHMARK');
    const alone = resynth([t.public.id], 'ALONEMARK');
    expect(flagEventUploadDerived(store, both, excluded())).toBe(true);
    expect(flagEventUploadDerived(store, alone, excluded())).toBe(false);
    const out = exportTrainingData(t.root, { store });
    expect(out).not.toContain('BOTHMARK');
    expect(out).toContain('ALONEMARK');
  });
});

describe('round 7, privacy/F17: an exported flag action carries the flag id and status, never the flag', () => {
  it('the training export and the bundle project a "still holds" and a re-synthesize event to ids and status', () => {
    const store = openStore(':memory:');
    try {
      const { root } = tree(store);
      const f = finding(store, root);
      recommendation(store, root, [f.id]);
      replaceFinding(store, f, 'Acme Pro costs $12 a month');
      const [flag] = sweepEvidenceFlags(store, defaultConfig, root).created;
      expect(flag!.uploadDerived).toBe(false);
      recordFeedback(store, {
        workspaceId: flag!.workspaceId, actor: 'alice', kind: 'evidence_flag_resynthesize', targetType: flag!.itemType, targetId: flag!.itemId,
        beforeJson: flag, afterJson: { flagId: flag!.id, flagIds: [flag!.id], action: flag!.action, taskId: 'tsk_x', pipelineId: 'pip_x', researchRunId: 'rrun_x', note: 'CHAINMARK' },
      });
      dismissFlag(store, flag!.id, { actor: 'alice', reason: 'still true' });
      const lines = exportTrainingData(root, { store }).split('\n').filter(Boolean).map((l) => JSON.parse(l) as { type: string; feedbackEvent?: Record<string, unknown> });
      const events = lines.filter((l) => l.type === 'feedback_event' && String(l.feedbackEvent!.kind).startsWith('evidence_flag_')).map((l) => l.feedbackEvent!);
      expect(events.map((e) => e.kind).sort()).toEqual(['evidence_flag_dismiss', 'evidence_flag_resynthesize']);
      for (const e of events) {
        expect(e.beforeJson).toEqual({ flagId: flag!.id, status: 'open' });
        expect(JSON.stringify(e)).not.toMatch(/"chain"|"cause"|CHAINMARK|citedId/);
      }
      expect(events.find((e) => e.kind === 'evidence_flag_dismiss')).toMatchObject({ reason: 'still true', afterJson: { flagId: flag!.id, status: 'dismissed' } });
      expect(events.find((e) => e.kind === 'evidence_flag_resynthesize')!.afterJson).toEqual({
        flagId: flag!.id, flagIds: [flag!.id], action: flag!.action, taskId: 'tsk_x', pipelineId: 'pip_x', researchRunId: 'rrun_x',
      });
      const bundle = JSON.stringify(buildBundle({ store, config: defaultConfig }, { level: 'with_texts', appVersion: '0.1.0', platform: { os: 'darwin', arch: 'arm64', node: '25.0.0' } }));
      expect(bundle).not.toMatch(/CHAINMARK|"chain"/);
    } finally {
      store.close();
    }
  });
});
