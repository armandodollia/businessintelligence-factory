/**
 * Flip detection perturbations (design 2026-11-26-review-signals-design.md §6.2, R29): a recommendation with
 * its summary sentences and cited findings reordered, and the code check of a model paraphrase.
 */
import { describe, expect, it } from 'vitest';
import { changeClasses, lostTokens, paraphrasePrompt, reorderRecommendation } from '../../../scripts/devchecks/perturb.js';

const REC = {
  title: 'Cut onboarding to one screen',
  summary: 'At sign-up Acme asks for 7 fields. A rival, Globex, asks for 2. Drop the company size field. Ask for the rest after the first invoice.',
  findingIds: ['fnd_01AAAAAAAAAAAAAAAAAAAAAAAA', 'fnd_01BBBBBBBBBBBBBBBBBBBBBBBB', 'fnd_01CCCCCCCCCCCCCCCCCCCCCCCC'],
};

const sentences = (s: string) => s.split(/(?<=[.!?])\s+/).sort();

describe('reorderRecommendation', () => {
  it('keeps the title and every sentence and finding, in another order, the same for the same seed', () => {
    const a = reorderRecommendation(REC, 'seed-1');
    expect(a.title).toBe(REC.title);
    expect(sentences(a.summary)).toEqual(sentences(REC.summary));
    expect(a.summary).not.toBe(REC.summary);
    expect([...a.findingIds].sort()).toEqual([...REC.findingIds].sort());
    expect(a.findingIds).not.toEqual(REC.findingIds);
    expect(reorderRecommendation(REC, 'seed-1')).toEqual(a);
  });

  it('leaves a one-sentence summary as it is', () => {
    expect(reorderRecommendation({ ...REC, summary: 'Drop one field.', findingIds: [] }, 's').summary).toBe('Drop one field.');
  });
});

describe('lostTokens', () => {
  it('names the numbers, capitalised words and ids the paraphrase dropped, then the capitalised words it added', () => {
    const before = `${REC.summary} See fnd_01AAAAAAAAAAAAAAAAAAAAAAAA and the SMB plan at $1,200.`;
    const kept = 'At sign-up Acme wants 7 fields. A rival, Globex, wants 2. Drop the company size field. Ask for the rest once the first invoice is paid. See fnd_01AAAAAAAAAAAAAAAAAAAAAAAA and the SMB plan at $1,200.';
    expect(lostTokens(before, kept)).toEqual([]);
    const lost = 'At sign-up Acme wants seven fields while a rival wants 2. Remove the size field. See the plan at $1,200.';
    expect(lostTokens(before, lost)).toEqual(['7', 'A', 'Globex', 'Drop', 'Ask', 'fnd_01AAAAAAAAAAAAAAAAAAAAAAAA', 'SMB', 'Remove']);
  });

  describe('round 8, correctness/F7 (orchestrator ruling): every capitalised token, case-sensitive, as a multiset, nothing excused', () => {
    it('Make and Zapier: a swapped, dropped or added name is refused whatever verb follows', () => {
      for (const verb of ['integrates', 'can integrate', 'will integrate', 'should integrate', 'could integrate', 'has integrated', 'already integrates', 'plugs in', 'works']) {
        expect(lostTokens(`Make ${verb} with Salesforce.`, `Zapier ${verb} with Salesforce.`), verb).toEqual(['Make', 'Zapier']);
        expect(lostTokens(`Zapier ${verb} with Salesforce.`, `Make ${verb} with Salesforce.`), verb).toEqual(['Zapier', 'Make']);
      }
      expect(lostTokens('Make integrates with Salesforce.', 'The tool integrates with Salesforce.')).toEqual(['Make', 'The']);
      expect(lostTokens('Make is the cheaper tool.', 'The cheaper tool is Zapier.')).toEqual(['Make', 'The', 'Zapier']);
      expect(lostTokens('Acme costs $10 a month.', 'Acme costs $10 a month, like Globex.')).toEqual(['Globex']);
    });

    it('a name lost from a compound subject is refused', () => {
      expect(lostTokens('Make and Zapier both integrate with Salesforce.', 'Zapier integrates with Salesforce.')).toEqual(['Make']);
      expect(lostTokens('Zapier and Make both integrate with Salesforce.', 'Zapier integrates with Salesforce.')).toEqual(['Make']);
      expect(lostTokens('Make and Zapier both integrate with Salesforce. We make it easy.', 'Zapier integrates with Salesforce. We make it easy.')).toEqual(['Make']);
    });

    it('a sentence-initial word is compared like any other: no verb, starter or function-word list excuses it', () => {
      // "Make" (the company) became the plain verb "make": the case changed, so it is lost.
      expect(lostTokens('Make can export reports. We can make backups.', 'You can make exports of reports. We can make backups.')).toEqual(['Make', 'You']);
      expect(lostTokens('Next charges 5 pounds.', 'It charges 5 pounds.')).toEqual(['Next', 'It']);
      expect(lostTokens('Drop the field. Ask later.', 'Drop the field and ask afterwards.')).toEqual(['Ask']);
      expect(lostTokens('The form is long. We should cut it.', 'Our form is long, so cut it.')).toEqual(['The', 'We', 'Our']);
      expect(lostTokens('Make the form shorter for Acme.', 'You should make the form shorter for Acme.')).toEqual(['Make', 'You']);
      expect(lostTokens('The pricing page is long.', 'Pricing: the page is long.')).toEqual(['The', 'Pricing']);
    });

    it('a faithful paraphrase that keeps every capitalised word as often is accepted', () => {
      expect(lostTokens('Make can export reports. We can make backups.', 'Make is able to export reports. We are able to make backups.')).toEqual([]);
      expect(lostTokens('Next charges 5 pounds.', 'Next asks for 5 pounds.')).toEqual([]);
      expect(lostTokens('Drop the size field at Acme. Ask Globex buyers for 3 fields.', 'Drop the field for size at Acme. Ask the buyers at Globex for 3 fields.')).toEqual([]);
      expect(lostTokens('The form is long. We should cut it.', 'The form is too long. We should shorten it.')).toEqual([]);
    });

    it('the paraphrase prompt asks to keep each sentence opener and every capitalised word unchanged', () => {
      const prompt = paraphrasePrompt('rec_1', 'Make can export reports.');
      expect(prompt).toContain('Keep every sentence and the first word of each sentence unchanged');
      expect(prompt).toContain('with the same spelling and capital letter, as many times as the text has it');
      expect(prompt).toContain('Do not add a capitalised word');
    });

    it('a word repeated with a capital needs as many capitalised copies', () => {
      expect(lostTokens('Stripe charges 3%. Stripe is popular.', 'Stripe charges 3% and is popular.')).toEqual(['Stripe']);
      expect(lostTokens('Stripe charges 3%. Fees are high.', 'Fees are high: 3% per charge.')).toEqual(['Stripe']);
    });
  });

  describe('round 9, correctness/F7: numbers and ids are whole tokens counted as multisets', () => {
    const ID_A = 'fnd_01AAAAAAAAAAAAAAAAAAAAAAAA';
    it('a repeated number changed in one place is lost', () => {
      expect(lostTokens('Acme wants 5 fields and Globex wants 5 fields.', 'Acme wants 5 fields and Globex wants 6 fields.')).toEqual(['5']);
      expect(lostTokens('Acme wants 5 fields and Globex wants 5 fields.', 'Acme and Globex each want 5 fields.')).toEqual(['5']);
    });

    it('an id cited twice and kept once is lost', () => {
      expect(lostTokens(`See ${ID_A}. Acme rests on ${ID_A}.`, `See ${ID_A}. Acme rests on it.`)).toEqual([ID_A]);
    });

    it('an id replaced by a longer id that starts with it is lost', () => {
      expect(lostTokens(`See ${ID_A}.`, `See ${ID_A}B.`)).toEqual([ID_A]);
      expect(lostTokens(`See ${ID_A}.`, `See x${ID_A}.`)).toEqual([ID_A]);
    });

    it('a number inside a longer number is lost', () => {
      expect(lostTokens('Acme costs 10 a month.', 'Acme costs 100 a month.')).toEqual(['10']);
      expect(lostTokens('Acme costs 1.5 a month.', 'Acme costs 1.55 a month.')).toEqual(['1.5']);
    });

    it('the same numbers and ids as often, in any order, are kept', () => {
      expect(lostTokens(`See ${ID_A}: Acme wants 5 and Globex 7, then 5 again.`, `See ${ID_A}: Globex wants 7 and Acme 5, then 5 again.`)).toEqual([]);
    });
  });

  describe('round 10, correctness/F7 and test-value/F52: tokens are Unicode words, signed numbers and whole ids', () => {
    it('a capitalised word with an accent is a capitalised word: Élan -> du is lost', () => {
      expect(lostTokens('Élan charges 5 a month.', 'du charges 5 a month.')).toEqual(['Élan']);
      expect(lostTokens('The price is 5.', 'Ökonom says the price is 5.')).toEqual(['The', 'Ökonom']);
      expect(lostTokens('Élan charges 5 a month.', 'Élan charges 5 each month.')).toEqual([]);
    });

    it('a number keeps its sign: -5 -> +5 and -5 -> 5 are lost', () => {
      expect(lostTokens('Acme moved -5 points.', 'Acme moved +5 points.')).toEqual(['-5']);
      expect(lostTokens('Acme moved -5 points.', 'Acme moved 5 points.')).toEqual(['-5']);
      expect(lostTokens('Acme moved \u22125 points.', 'Acme moved -5 points.')).toEqual(['\u22125']);
      expect(lostTokens('Acme moved 5-10 points.', 'Acme moved 5 to 10 points.')).toEqual([]);
    });

    it('a number inside a word is not that number: 12 -> x12 is lost, and x12 is a token of its own', () => {
      expect(lostTokens('Acme has 12 plans.', 'Acme has x12 plans.')).toEqual(['12']);
      expect(lostTokens('Acme ships x12 boards.', 'Acme ships x13 boards.')).toEqual(['x12']);
      expect(lostTokens('Acme ships x12 boards.', 'Acme ships 12 boards.')).toEqual(['x12']);
    });

    it('an id with an underscore suffix is another id: fnd_Abc123 -> fnd_Abc123_suffix is lost', () => {
      // Since round 14 the id that comes in is an added capitalised token too ("Abc123" opens with a capital).
      expect(lostTokens('See fnd_Abc123 now.', 'See fnd_Abc123_suffix now.')).toEqual(['fnd_Abc123', 'fnd_Abc123_suffix']);
      expect(lostTokens('See fnd_Abc123_suffix now.', 'See fnd_Abc123 now.')).toEqual(['fnd_Abc123_suffix', 'fnd_Abc123']);
    });

    it('F52: 1,200 and 1200 are different numbers', () => {
      expect(lostTokens('Acme has 1,200 users.', 'Acme has 1200 users.')).toEqual(['1,200']);
      expect(lostTokens('Acme has 1200 users.', 'Acme has 1,200 users.')).toEqual(['1200']);
    });
  });

  describe('round 11, correctness/F7: digits of any script and decomposed accents', () => {
    it('Arabic-Indic digits are numbers: \u0661\u0662 -> \u0661\u0663 is lost, as is \u0661\u0662 -> x\u0661\u0662', () => {
      expect(lostTokens('Acme has \u0661\u0662 plans.', 'Acme has \u0661\u0663 plans.')).toEqual(['\u0661\u0662']);
      expect(lostTokens('Acme has \u0661\u0662 plans.', 'Acme has x\u0661\u0662 plans.')).toEqual(['\u0661\u0662']);
      expect(lostTokens('Acme has \u0661\u0662 plans.', 'Acme offers \u0661\u0662 plans.')).toEqual([]);
    });

    it('a decomposed accent is part of its word: A + U+0301 lan -> A + U+0300 lan is lost (as the composed word)', () => {
      expect(lostTokens('A\u0301lan charges 5 a month.', 'A\u0300lan charges 5 a month.')).toEqual(['\u00c1lan', '\u00c0lan']);
      expect(lostTokens('Ze\u0301bra charges 5 a month.', 'Zebra charges 5 a month.')).toEqual(['Z\u00e9bra', 'Zebra']);
    });

    it('the same word composed in one text and decomposed in the other is the same word', () => {
      expect(lostTokens('\u00c1lan charges 5 a month.', 'A\u0301lan charges 5 each month.')).toEqual([]);
      expect(lostTokens('A\u0301lan charges 5 a month.', '\u00c1lan charges 5 each month.')).toEqual([]);
    });
  });

  describe('round 12, correctness/F7: titlecase letters and whole capitalised tokens', () => {
    it('a word opening with a titlecase letter is capitalised: \u01c5ura -> dura is lost, and an added one is caught', () => {
      expect(lostTokens('\u01c5ura charges 5 a month.', 'dura charges 5 a month.')).toEqual(['\u01c5ura']);
      expect(lostTokens('The price is 5.', 'The price is 5 at \u01c8ubljana.')).toEqual(['\u01c8ubljana']);
      expect(lostTokens('\u01c5ura charges 5 a month.', '\u01c5ura charges 5 each month.')).toEqual([]);
    });

    it('a capitalised word is a whole token: ACME -> ACME_foo is lost both ways, like an id or a number', () => {
      expect(lostTokens('ACME ships 5 boards.', 'ACME_foo ships 5 boards.')).toEqual(['ACME', 'ACME_foo']);
      expect(lostTokens('ACME_foo ships 5 boards.', 'ACME ships 5 boards.')).toEqual(['ACME_foo', 'ACME']);
      expect(lostTokens('ACME_foo ships 5 boards.', 'ACME_foo ships 5 each boards.')).toEqual([]);
    });

    it('a capitalised part after an underscore makes the token count: x_ACME -> x_ACMF is lost', () => {
      expect(lostTokens('Ship x_ACME today.', 'Ship x_ACMF today.')).toEqual(['x_ACME', 'x_ACMF']);
      expect(lostTokens('Ship x_acme today.', 'Ship x_acmf today.')).toEqual([]);
    });

    it('a token with a digit and an underscore is a whole token: v2_ACME -> v2 is lost', () => {
      expect(lostTokens('Run v2_ACME today.', 'Run v2 today.')).toEqual(['v2_ACME']);
    });
  });

  describe('round 13, correctness/F7: a token is a maximal run of letters, marks, digits and underscores', () => {
    it('a capitalised token opening with an underscore counts: _ACME is lost and added', () => {
      expect(lostTokens('_ACME offers imports.', 'that vendor offers imports.')).toEqual(['_ACME']);
      expect(lostTokens('that vendor offers imports.', '_ACME offers imports.')).toEqual(['_ACME']);
      expect(lostTokens('_ACME offers imports.', '_ACME sells imports.')).toEqual([]);
    });

    it('test-value/F58: a lowercase token with a digit and an underscore is a whole token: v2_acme -> v2 is lost', () => {
      expect(lostTokens('Run v2_acme today.', 'Run v2 today.')).toEqual(['v2_acme']);
    });
  });

  describe('round 14, correctness/F7: capitals are counted on every token, numbers are every \\p{N}', () => {
    it('a capitalised token shaped like an id counts: brand_ACMECORP added is caught', () => {
      expect(changeClasses('Buy now.', 'Buy from brand_ACMECORP now.')).toEqual(['added a capitalised word']);
      expect(lostTokens('Buy from brand_ACMECORP now.', 'Buy now.')).toEqual(['brand_ACMECORP']);
      expect(lostTokens('Buy from brand_ACMECORP now.', 'Buy from brand_ACMECORP today.')).toEqual([]);
    });

    it('a vulgar fraction, a letterlike numeral or a superscript is a number: \u00bd -> \u00be is lost', () => {
      expect(changeClasses('Pay \u00bd now.', 'Pay \u00be now.')).toEqual(['lost a number']);
      expect(lostTokens('Pay \u00bd now.', 'Pay \u00be now.')).toEqual(['\u00bd']);
      expect(lostTokens('Pay x\u00b2 now.', 'Pay x\u00b3 now.')).toEqual(['x\u00b2']);
      expect(lostTokens('Pay \u00bd now.', 'Pay \u00bd today.')).toEqual([]);
    });
  });

  describe('round 15, correctness/F7: a number may open with its decimal separator', () => {
    it('.5 and 5 are different numbers, both ways, and ,5 too', () => {
      expect(changeClasses('Pay .5 now.', 'Pay 5 now.')).toEqual(['lost a number']);
      expect(lostTokens('Pay .5 now.', 'Pay 5 now.')).toEqual(['.5']);
      expect(lostTokens('Pay 5 now.', 'Pay .5 now.')).toEqual(['5']);
      expect(lostTokens('Pay ,5 now.', 'Pay 5 now.')).toEqual([',5']);
      expect(lostTokens('Pay -.5 now.', 'Pay .5 now.')).toEqual(['-.5']);
      expect(lostTokens('Pay .5 now.', 'Pay .5 today.')).toEqual([]);
    });

    it('a signed fraction keeps its sign: -\u00bd -> \u00bd is lost, and \u2212\u00bd -> -\u00bd', () => {
      expect(lostTokens('Pay -\u00bd now.', 'Pay \u00bd now.')).toEqual(['-\u00bd']);
      expect(lostTokens('Pay \u2212\u00bd now.', 'Pay -\u00bd now.')).toEqual(['\u2212\u00bd']);
      expect(lostTokens('Pay -\u00bd now.', 'Pay -\u00bd today.')).toEqual([]);
    });
  });
});
