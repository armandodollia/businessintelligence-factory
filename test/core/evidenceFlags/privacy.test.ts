/**
 * Privacy of evidence-changed flags (design §8, R20): a flag row holds ids and kinds only, is never an
 * export line, and the user's feedback on a flag follows the export's upload rules; nothing crosses
 * business trees.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultConfig } from '../../../src/core/config/schema.js';
import { dismissFlag } from '../../../src/core/evidenceFlags/actions.js';
import { listFlags } from '../../../src/core/evidenceFlags/store.js';
import { sweepEvidenceFlags } from '../../../src/core/evidenceFlags/sweep.js';
import { retractFactByUser } from '../../../src/core/knowledge/facts.js';
import { exportTrainingData } from '../../../src/core/scoring/export.js';
import { openStore, type Store } from '../../../src/core/store/db.js';
import {
  artifact, competitor, DAY_MS, finding, flow, hypothesis, persona, recommendation, replaceFinding, tree, whatChanged,
} from './fixtures.js';

let store: Store;
beforeEach(() => {
  store = openStore(':memory:');
});
afterEach(() => store.close());

const sweep = (root: string) => sweepEvidenceFlags(store, structuredClone(defaultConfig), root).created;
const lines = (ws: string, includeUploads = false) =>
  exportTrainingData(ws, { store }, includeUploads)
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { type?: string; feedbackEvent?: { kind: string } });

describe('flags hold ids only', () => {
  it('a flag of every cause carries no stored text of the item, the fact or the screenshot', () => {
    const { root, child } = tree(store);
    const a = artifact(store, child, { title: 'Secret pricing page' });
    const b = artifact(store, child, { title: 'Secret pricing page again' });
    const f1 = finding(store, child, { claim: 'Claim one about Zephyr', subject: 'Zephyr' });
    const f2 = finding(store, child, { claim: 'Claim two about Zephyr', subject: 'Zephyr' });
    const f3 = finding(store, child, { claim: 'Claim three about Zephyr', subject: 'Zephyr', ttlDays: 1, createdAt: new Date(Date.now() - 5 * DAY_MS).toISOString() });
    const f4 = finding(store, child, { claim: 'Claim four about Zephyr', subject: 'Zephyr', evidence: [a.id] });
    recommendation(store, child, [f1.id, f2.id, f3.id, f4.id], { title: 'Undercut Zephyr', summary: 'Zephyr is pricey' });
    hypothesis(store, child, [a.id], { hypothesis: 'Zephyr churn' });
    persona(store, child, [a.id], { segment: 'Zephyr fans' });
    competitor(store, child, [a.id], { name: 'Zephyr Inc' });
    flow(store, child, root, [a.id], { name: 'Zephyr sign-up' });
    replaceFinding(store, f1, 'Claim one changed about Zephyr');
    retractFactByUser(store, f2.id, { actor: 'alice' });
    whatChanged(store, child, [{ prev: a.id, next: b.id }]);
    const created = sweep(root);
    expect(new Set(created.map((x) => x.cause))).toEqual(new Set(['fact_replaced', 'fact_retracted', 'fact_stale', 'fact_screenshot_changed', 'screenshot_changed']));
    expect(JSON.stringify(listFlags(store, { rootWorkspaceId: root }))).not.toMatch(/Zephyr|Secret|Claim|Undercut|pricey/);
  });
});

describe('the training export', () => {
  it('has no flag line; "still holds" is a feedback event line like any other', () => {
    const { root } = tree(store);
    const f = finding(store, root);
    recommendation(store, root, [f.id]);
    replaceFinding(store, f);
    const [flag] = sweep(root);
    expect(lines(root).some((l) => JSON.stringify(l).includes(flag!.id))).toBe(false);
    dismissFlag(store, flag!.id, { actor: 'alice' });
    const withFlag = lines(root).filter((l) => JSON.stringify(l).includes(flag!.id));
    expect(withFlag.map((l) => [l.type, l.feedbackEvent?.kind])).toEqual([['feedback_event', 'evidence_flag_dismiss']]);
  });

  it('leaves out "still holds" on a flag whose chain rests on an upload, unless uploads are included', () => {
    const { root } = tree(store);
    const a = artifact(store, root, { kind: 'upload', uploadDerived: true, mime: 'text/plain' });
    const b = artifact(store, root);
    competitor(store, root, [a.id]);
    whatChanged(store, root, [{ prev: a.id, next: b.id }]);
    const [flag] = sweep(root);
    expect(flag).toMatchObject({ uploadDerived: true });
    dismissFlag(store, flag!.id, { actor: 'alice' });
    const has = (include: boolean) => lines(root, include).some((l) => l.feedbackEvent?.kind === 'evidence_flag_dismiss');
    expect(has(false)).toBe(false);
    expect(has(true)).toBe(true);
  });
});
