/**
 * Planted-defect audits (design 2026-11-26-review-signals-design.md §3.3, §10 "Overlay"): a plant run reads
 * the planted field as planted, in the reviewer prompt, the deliverable and `expand` of the planted item,
 * and nothing else changes: the evidence, other items and the review slice are what a normal reviewer reads.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { saveFlow } from '../../../src/core/flows/flows.js';
import { knowledgeRead } from '../../../src/core/knowledge/tools.js';
import { overlayDeliverable, overlayText } from '../../../src/core/learning/plants/overlay.js';
import type { OutputOverlay } from '../../../src/core/learning/plants/types.js';
import { reviewContext, reviewSlice, reviewerRunInput } from '../../../src/core/research/reviewLoop.js';
import type { Store } from '../../../src/core/store/db.js';
import { addTask } from '../helpers/research.js';
import { CLAIM, plantWorld } from './fixture.js';

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

const reviewer = (workspaceId: string, taskId: string) => ({ workspaceId, role: 'reviewer' as const, taskId, model: { provider: 'claude' as const, model: 'opus' } });

describe('overlay helpers', () => {
  it('only touches the planted item and field; ids swap only in their field; the deliverable changes wherever the span is', () => {
    const o: OutputOverlay = { itemType: 'finding', itemId: 'fnd_1', field: 'claim', before: '$10', after: '$15' };
    expect(overlayText(o, 'fnd_1', 'claim', 'It costs $10, not $100.')).toBe('It costs $15, not $100.');
    expect(overlayText(o, 'fnd_2', 'claim', 'It costs $10.')).toBe('It costs $10.');
    expect(overlayText(o, 'fnd_1', 'subject', '$10')).toBe('$10');
    expect(overlayText(undefined, 'fnd_1', 'claim', 'It costs $10.')).toBe('It costs $10.');
    const deliverable = { summary: 'It costs $10 a month', items: ['$10', '$100'], n: 10 };
    expect(overlayDeliverable(o, deliverable)).toEqual({ summary: 'It costs $15 a month', items: ['$15', '$100'], n: 10 });
    expect(deliverable.summary).toBe('It costs $10 a month');
  });
});

describe('a plant run of a finding', () => {
  it('reads the planted claim in its prompt and deliverable; the evidence text and the slice are unchanged', async () => {
    const w = plantWorld(opened);
    const task = await w.findingTask();
    const f = w.findingOf(task);
    const normal = reviewerRunInput(w.deps, task, task.round);
    const o: OutputOverlay = { itemType: 'finding', itemId: f.id, field: 'claim', before: '$10', after: '$15' };
    const planted = reviewerRunInput(w.deps, task, task.round, {}, '', o);
    expect(normal.prompt).toContain(CLAIM);
    expect(planted.prompt).toContain(CLAIM.replace('$10', '$15'));
    expect(planted.prompt).not.toContain('costs $10 a month');
    // The deliverable (`Acme Pro costs $10 a month`) says what the planted claim says.
    expect(planted.prompt).toContain('"summary": "Acme Pro costs $15 a month"');
    // The same system prompt and prompt version; only the planted span differs.
    expect(planted.systemPrompt).toBe(normal.systemPrompt);
    expect(planted.prompt.replaceAll('$15', '$10')).toBe(normal.prompt);
  });

  it('expand serves the planted claim; the artifact, its text and other items are byte-identical to a normal read', async () => {
    const w = plantWorld(opened);
    const task = await w.findingTask();
    const f = w.findingOf(task);
    const slice = reviewSlice(w.deps, task);
    const o: OutputOverlay = { itemType: 'finding', itemId: f.id, field: 'claim', before: '$10', after: '$15' };
    const read = (id: string, overlay?: OutputOverlay) =>
      knowledgeRead({ store: w.store, config: w.config, files: w.artifacts, slice, ...(overlay ? { overlay } : {}), now: new Date('2026-11-26T00:00:00Z') }, reviewer(task.workspaceId, task.id), 'expand', { id });
    const plain = read(f.id);
    const planted = read(f.id, o);
    expect(plain.ok && planted.ok).toBe(true);
    const text = (r: ReturnType<typeof read>) => (r.ok ? JSON.stringify(r.data) : r.error);
    expect(text(planted)).toContain('costs $15 a month');
    expect(text(planted)).not.toContain('costs $10 a month');
    const art = f.evidence[0]!;
    expect(text(read(art, o))).toBe(text(read(art)));
    const artifactText = (overlay?: OutputOverlay) =>
      knowledgeRead({ store: w.store, config: w.config, files: w.artifacts, slice, ...(overlay ? { overlay } : {}) }, reviewer(task.workspaceId, task.id), 'read_artifact', { artifact_id: art, mode: 'text' });
    const data = (r: ReturnType<typeof artifactText>) => (r.ok ? JSON.stringify(r.data) : r.error);
    expect(data(artifactText(o))).toBe(data(artifactText()));
  });

  it('wrong_citation: the planted finding cites the swapped-in artifact; that artifact is served as it is', async () => {
    const w = plantWorld(opened);
    const task = await w.findingTask();
    const f = w.findingOf(task);
    const slice = reviewSlice(w.deps, task);
    const other = [...slice.artifactIds].find((a) => a !== f.evidence[0])!;
    const o: OutputOverlay = { itemType: 'finding', itemId: f.id, field: 'evidence', before: f.evidence[0]!, after: other };
    const prompt = reviewerRunInput(w.deps, task, task.round, {}, '', o).prompt;
    expect(prompt).toContain(`(evidence: ${other})`);
    const read = knowledgeRead({ store: w.store, config: w.config, files: w.artifacts, slice, overlay: o }, reviewer(task.workspaceId, task.id), 'expand', { id: f.id });
    expect(read.ok && JSON.stringify(read.data)).toContain(other);
    expect(read.ok && JSON.stringify(read.data)).not.toContain(f.evidence[0]!);
  });

  it('wrong_citation does not change which evidence the prompt offers: the evidence context comes from the stored rows', async () => {
    const w = plantWorld(opened);
    const task = await w.findingTask();
    const f = w.findingOf(task);
    const other = [...reviewSlice(w.deps, task).artifactIds].find((a) => a !== f.evidence[0])!;
    const o: OutputOverlay = { itemType: 'finding', itemId: f.id, field: 'evidence', before: f.evidence[0]!, after: other };
    const normal = reviewContext(w.deps, task);
    const planted = reviewContext(w.deps, task, 'reviewer', o);
    expect(planted.evidence).toEqual(normal.evidence);
    expect(planted.evidence).toContain(f.evidence[0]);
  });
});

describe('a plant run of a recommendation, a persona and a flow', () => {
  it('reads the planted title, summary, profile value and step observation', async () => {
    const w = plantWorld(opened);
    const ftask = await w.findingTask();
    const stask = await w.synthesisTask(w.findingOf(ftask).id);
    const rec = w.store.recommendations.list({ workspaceId: w.root.id })[0]!;
    expect(stask.status, JSON.stringify(w.store.decisions.list({}).filter((d) => d.workspaceId === w.root.id).map((d) => d.payload).slice(-6))).toBe('verified');
    const rename: OutputOverlay = { itemType: 'recommendation', itemId: rec.id, field: 'title', before: 'Globex', after: 'Initech' };
    const prompt = reviewerRunInput(w.deps, stask, stask.round, {}, '', rename).prompt;
    expect(prompt).toContain('Match Initech on price');
    expect(prompt).toContain('compare it with Initech');
    expect(prompt).not.toContain('Globex');
    const slice = reviewSlice(w.deps, stask);
    const read = knowledgeRead({ store: w.store, config: w.config, slice, overlay: rename }, reviewer(stask.workspaceId, stask.id), 'expand', { id: rec.id });
    expect(read.ok && JSON.stringify(read.data)).toContain('Match Initech on price');

    const ptask = await w.personaTask();
    expect(ptask.status, JSON.stringify(w.store.decisions.list({}).map((d) => d.payload).slice(-3))).toBe('verified');
    const persona = w.store.personas.list({ workspaceId: w.root.id })[0]!;
    const key = Object.keys(persona.profile)[0]!;
    const po: OutputOverlay = { itemType: 'persona', itemId: persona.id, field: `profile:${key}:value`, before: '$40', after: '$60' };
    const pprompt = reviewerRunInput(w.deps, ptask, ptask.round, {}, '', po).prompt;
    expect(pprompt).toContain(`${key}: Usually pays about $60 a month for ${key}.`);
    expect(pprompt).toContain('about $40 a month'); // the other fields are not planted

    const wtask = addTask(w.store, { workspaceId: w.root.id, type: 'flow_walkthrough', status: 'verified', subject: 'Acme' });
    const saved = saveFlow(w.store, { workspaceId: w.root.id, taskId: wtask.id, taskRound: 1 }, {
      subject: { kind: 'company', name: 'Acme' }, flowTypeKey: 'sign_up', variant: 'Email', primary: true, name: 'Acme sign-up', goal: 'Create an account',
      reachedGoal: true, steps: [{ action: 'Open the sign-up page', observation: 'A form with 12 fields' }, { action: 'Submit', observation: 'Inbox check' }],
    });
    if (!saved.saved) throw new Error('flow not saved');
    const fo: OutputOverlay = { itemType: 'flow', itemId: saved.flow.id, field: 'step:1:observation', before: '12', after: '18' };
    const fprompt = reviewerRunInput(w.deps, wtask, 1, {}, '', fo).prompt;
    expect(fprompt).toContain('saw: A form with 18 fields');
    const fread = knowledgeRead({ store: w.store, config: w.config, slice: reviewSlice(w.deps, wtask), overlay: fo }, reviewer(w.root.id, wtask.id), 'expand', { id: saved.flow.id });
    expect(fread.ok && JSON.stringify(fread.data)).toContain('A form with 18 fields');
  });
});

describe('expand serves every planted field of its item (council round 5, test-value/F29)', () => {
  it('a finding subject, a persona profile value and evidence, a recommendation summary and finding ids', async () => {
    const w = plantWorld(opened);
    const ftask = await w.findingTask();
    const f = w.findingOf(ftask);
    const stask = await w.synthesisTask(f.id);
    const ptask = await w.personaTask();
    const rec = w.store.recommendations.list({ workspaceId: w.root.id })[0]!;
    const persona = w.store.personas.list({ workspaceId: w.root.id })[0]!;
    const expand = (task: typeof ftask, id: string, overlay?: OutputOverlay) => {
      const r = knowledgeRead({ store: w.store, config: w.config, files: w.artifacts, slice: reviewSlice(w.deps, task), ...(overlay ? { overlay } : {}) }, reviewer(task.workspaceId, task.id), 'expand', { id });
      if (!r.ok) throw new Error(r.error);
      return JSON.stringify(r.data);
    };
    const planted = (task: typeof ftask, id: string, o: OutputOverlay, shows: string) => {
      expect(expand(task, id)).not.toContain(shows);
      expect(expand(task, id, o)).toContain(shows);
    };

    // A finding's subject (wrong_subject), with its mention in the claim.
    planted(ftask, f.id, { itemType: 'finding', itemId: f.id, field: 'subject', before: 'Acme', after: 'Initech' }, '"subject":"Initech"');

    // A persona's profile value and the evidence ids of that field.
    const key = Object.keys(persona.profile)[0]!;
    planted(ptask, persona.id, { itemType: 'persona', itemId: persona.id, field: `profile:${key}:value`, before: '$40', after: '$65' }, `Usually pays about $65 a month for ${key}.`);
    const cited = persona.profile[key]!.evidence[0]!;
    const other = f.evidence[0]!;
    expect(cited).not.toBe(other);
    const swapped = expand(ptask, persona.id, { itemType: 'persona', itemId: persona.id, field: `profile:${key}:evidence`, before: cited, after: other });
    expect(swapped).toContain(other);
    expect(expand(ptask, persona.id)).not.toContain(other);

    // A recommendation's summary (not a rename) and its finding ids.
    planted(stask, rec.id, { itemType: 'recommendation', itemId: rec.id, field: 'summary', before: '$8', after: '$6' }, 'Lower the Pro price to $6 a month');
    planted(stask, rec.id, { itemType: 'recommendation', itemId: rec.id, field: 'findingIds', before: f.id, after: 'fnd_01PLANTEDPLANTEDPLANTED00' }, 'fnd_01PLANTEDPLANTEDPLANTED00');
  });
});
