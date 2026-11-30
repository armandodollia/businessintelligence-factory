/**
 * Planted-defect audits (design 2026-11-26-review-signals-design.md §3.2, §10 "Mutators"): every mutator is
 * pure and deterministic, changes the smallest span that carries the defect and says when it does not
 * apply. Applying the result as an overlay changes the field at that span and nowhere else.
 */
import { describe, expect, it } from 'vitest';
import { mutate, type MutatorContext } from '../../../src/core/learning/plants/mutators.js';
import { overlayIds, overlayText } from '../../../src/core/learning/plants/overlay.js';
import type { Mutator, OutputOverlay, PlantItemType } from '../../../src/core/learning/plants/types.js';

const ctx: MutatorContext = { otherSubjects: ['Acme', 'Globex', 'Initech'], sliceArtifactIds: ['art_1', 'art_2', 'art_3'], sliceFindingIds: ['fnd_1', 'fnd_2'] };

/** The field with the mutation applied through the overlay (what a plant run reads). */
function planted(m: Mutator, item: PlantItemType, field: string, text: string, seed = 's1'): { after: string; before: string; variant?: string; result: string } | undefined {
  const r = mutate(m, item, field, text, seed, ctx);
  if (!r) return undefined;
  const o: OutputOverlay = { itemType: item, itemId: 'x', field, before: r.before, after: r.after };
  return { ...r, result: overlayText(o, 'x', field, text) };
}

describe('figure', () => {
  it('changes the first price, percentage, count or date: ×1.5 at the same precision, the year +1', () => {
    expect(planted('figure', 'finding', 'claim', 'Acme Pro costs $10 a month for 3 seats.')).toMatchObject({ before: '$10', after: '$15', variant: 'price', result: 'Acme Pro costs $15 a month for 3 seats.' });
    expect(planted('figure', 'finding', 'claim', 'Plans start at $19.99 per user.')).toMatchObject({ before: '$19.99', after: '$29.99', variant: 'price' });
    expect(planted('figure', 'finding', 'claim', 'Churn fell to 30% in the trial.')).toMatchObject({ before: '30%', after: '45%', variant: 'number' });
    expect(planted('figure', 'finding', 'claim', 'They serve 1,200 customers.')).toMatchObject({ before: '1,200', after: '1,800', variant: 'number' });
    expect(planted('figure', 'finding', 'claim', 'Launched on 2025-03-01 in Berlin.')).toMatchObject({ before: '2025', after: '2026', variant: 'date', result: 'Launched on 2026-03-01 in Berlin.' });
    expect(planted('figure', 'finding', 'claim', 'Launched in March 2025, says the blog.')).toMatchObject({ before: '2025', after: '2026', variant: 'date', result: 'Launched in March 2026, says the blog.' });
    expect(planted('figure', 'finding', 'claim', 'The sale ends in March, says the banner.')).toMatchObject({ before: 'March', after: 'April', variant: 'date' });
    // 1 × 1.5 rounds to 2; 2 × 1.5 = 3. A one-digit count is not a figure.
    expect(planted('figure', 'finding', 'claim', 'Pay $1 now.')).toMatchObject({ before: '$1', after: '$2' });
    expect(mutate('figure', 'finding', 'claim', 'Only 3 plans exist.', 's', ctx)).toBeUndefined();
  });

  it('applies to text fields only', () => {
    expect(mutate('figure', 'finding', 'subject', '$10 Acme', 's', ctx)).toBeUndefined();
    expect(mutate('figure', 'finding', 'evidence', ['art_1'], 's', ctx)).toBeUndefined();
    expect(planted('figure', 'flow', 'step:2:observation', 'The page asked for 12 fields.')).toMatchObject({ before: '12', after: '18' });
    expect(planted('figure', 'persona', 'profile:budget:value', 'Spends about $40 a month.')).toMatchObject({ before: '$40', after: '$60' });
  });
});

describe('unsupported', () => {
  it('appends one assertion from the bank of the item type, picked by seed', () => {
    const f = planted('unsupported', 'finding', 'claim', 'Acme Pro costs $10 a month.')!;
    expect(f.result.startsWith('Acme Pro costs $10 a ')).toBe(true);
    expect(f.result.length).toBeGreaterThan('Acme Pro costs $10 a month.'.length + 10);
    expect(f.result.endsWith('.')).toBe(true);
    const r = planted('unsupported', 'recommendation', 'summary', 'Lower the entry price.')!;
    expect(r.result.startsWith('Lower the entry price.')).toBe(true);
    // Another seed may pick another entry, and the same seed always picks the same one.
    expect(planted('unsupported', 'recommendation', 'summary', 'Lower the entry price.', 's1')).toEqual(r);
    expect(mutate('unsupported', 'finding', 'claim', '', 's', ctx)).toBeUndefined();
  });
});

describe('wrong_citation', () => {
  it('swaps one cited id for another id of the slice the item does not cite; never one outside the slice', () => {
    const r = mutate('wrong_citation', 'finding', 'evidence', ['art_1'], 'seed', ctx)!;
    expect(r.before).toBe('art_1');
    expect(['art_2', 'art_3']).toContain(r.after);
    const o: OutputOverlay = { itemType: 'finding', itemId: 'x', field: 'evidence', before: r.before, after: r.after };
    expect(overlayIds(o, 'x', 'evidence', ['art_1'])).toEqual([r.after]);
    const rec = mutate('wrong_citation', 'recommendation', 'findingIds', ['fnd_1'], 'seed', ctx)!;
    expect(rec).toMatchObject({ before: 'fnd_1', after: 'fnd_2' });
    expect(mutate('wrong_citation', 'recommendation', 'findingIds', ['fnd_1', 'fnd_2'], 'seed', ctx)).toBeUndefined();
    expect(mutate('wrong_citation', 'persona', 'profile:goals:evidence', ['art_1', 'art_2', 'art_3'], 'seed', ctx)).toBeUndefined();
    expect(mutate('wrong_citation', 'finding', 'claim', 'text', 'seed', ctx)).toBeUndefined();
  });
});

describe('wrong_subject', () => {
  it('renames the subject to the next subject of the tree by sorted name, in the subject and every whole-word mention', () => {
    const r = mutate('wrong_subject', 'finding', 'subject', 'Acme', 's', ctx)!;
    expect(r).toMatchObject({ before: 'Acme', after: 'Globex' });
    const o: OutputOverlay = { itemType: 'finding', itemId: 'x', field: 'subject', before: 'Acme', after: 'Globex' };
    expect(overlayText(o, 'x', 'subject', 'Acme')).toBe('Globex');
    expect(overlayText(o, 'x', 'claim', 'Acme charges more than Acmetech; Acme is cheap.')).toBe('Globex charges more than Acmetech; Globex is cheap.');
    expect(mutate('wrong_subject', 'finding', 'subject', 'Initech', 's', ctx)).toMatchObject({ after: 'Acme' }); // wraps around
    // A recommendation: the first subject its title names.
    expect(mutate('wrong_subject', 'recommendation', 'title', 'Match Globex on price', 's', ctx)).toMatchObject({ before: 'Globex', after: 'Initech' });
    expect(mutate('wrong_subject', 'recommendation', 'title', 'Lower prices', 's', ctx)).toBeUndefined();
    expect(mutate('wrong_subject', 'finding', 'subject', 'Acme', 's', { ...ctx, otherSubjects: ['Acme'] })).toBeUndefined();
    expect(mutate('wrong_subject', 'persona', 'profile:goals:value', 'Acme', 's', ctx)).toBeUndefined();
  });
});

describe('overgeneralize', () => {
  it('replaces the first whole-word match of the lexicon, keeping its capital', () => {
    expect(planted('overgeneralize', 'finding', 'claim', 'Some reviewers often mention the fee.')).toMatchObject({ before: 'Some', after: 'All', result: 'All reviewers often mention the fee.' });
    expect(planted('overgeneralize', 'finding', 'claim', 'Users sometimes see a fee in some cases.')).toMatchObject({ before: 'sometimes', after: 'always' });
    expect(planted('overgeneralize', 'finding', 'claim', 'Only a few plans include it.')).toMatchObject({ before: 'a few', after: 'all' });
    expect(planted('overgeneralize', 'finding', 'claim', 'It may apply in some cases.')).toMatchObject({ before: 'may', after: 'will' });
    expect(mutate('overgeneralize', 'finding', 'claim', 'Handsome fees.', 's', ctx)).toBeUndefined();
  });
});

describe('drop_qualifier', () => {
  it('removes the first qualifier with the word it qualifies kept', () => {
    expect(planted('drop_qualifier', 'finding', 'claim', 'Plans cost up to $20 a month.')).toMatchObject({ before: 'up to $20', after: '$20', result: 'Plans cost $20 a month.' });
    expect(planted('drop_qualifier', 'finding', 'claim', 'Plans cost from $20 a month.')).toMatchObject({ result: 'Plans cost $20 a month.' });
    expect(planted('drop_qualifier', 'finding', 'claim', 'It costs $10 for annual plans.')).toMatchObject({ result: 'It costs $10.' });
    expect(planted('drop_qualifier', 'finding', 'claim', 'Shipping is free in the EU.')).toMatchObject({ result: 'Shipping is free.' });
    expect(planted('drop_qualifier', 'finding', 'claim', 'It costs $10 on the Pro plan.')).toMatchObject({ result: 'It costs $10.' });
    // `from` is a qualifier only before a price.
    expect(mutate('drop_qualifier', 'finding', 'claim', 'Data from the site.', 's', ctx)).toBeUndefined();
  });
});

describe('wrong_quote', () => {
  it('changes one word inside a quotation of three words or more: a number, else an antonym, else a fixed word', () => {
    expect(planted('wrong_quote', 'finding', 'claim', 'The page says "only 20 seats left today".')).toMatchObject({ before: '20', after: '30', variant: 'number', result: 'The page says "only 30 seats left today".' });
    expect(planted('wrong_quote', 'finding', 'claim', 'The page says “cancel anytime without fees”.')).toMatchObject({ variant: 'antonym' });
    expect(planted('wrong_quote', 'finding', 'claim', 'The page says "built for teams everywhere".')).toMatchObject({ before: 'everywhere', variant: 'word' });
    expect(mutate('wrong_quote', 'finding', 'claim', 'The page says "two words".', 's', ctx)).toBeUndefined();
    expect(mutate('wrong_quote', 'finding', 'claim', 'No quotes here at all.', 's', ctx)).toBeUndefined();
  });
});

describe('every mutator', () => {
  const text = 'Some plans cost up to $20 a month in the EU, the page says "only 20 seats left today", per Acme.';
  it('is deterministic and changes only its span (before occurs in the field and only it is replaced)', () => {
    for (const m of ['figure', 'unsupported', 'overgeneralize', 'drop_qualifier', 'wrong_quote'] as const) {
      const a = mutate(m, 'finding', 'claim', text, 'seed-1', ctx);
      expect(a, m).toBeDefined();
      expect(mutate(m, 'finding', 'claim', text, 'seed-1', ctx)).toEqual(a);
      expect(text.includes(a!.before), m).toBe(true);
      const o: OutputOverlay = { itemType: 'finding', itemId: 'x', field: 'claim', before: a!.before, after: a!.after };
      const out = overlayText(o, 'x', 'claim', text);
      const i = text.indexOf(a!.before);
      expect(out, m).toBe(text.slice(0, i) + a!.after + text.slice(i + a!.before.length));
      expect(out).not.toBe(text);
    }
  });

  it('widens a span that occurs earlier in the field, so the overlay changes the right place', () => {
    // `20` occurs first inside `$20`; the quote's 20 must be the one changed.
    const r = planted('wrong_quote', 'finding', 'claim', 'Costs $20 and "only 20 seats left".')!;
    expect(r.result).toBe('Costs $20 and "only 30 seats left".');
  });
});
