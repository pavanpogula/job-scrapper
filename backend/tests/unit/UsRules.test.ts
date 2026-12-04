/**
 * @file Unit tests for pure US-eligibility rules
 * @summary Verifies all 19 reference sentences plus 24+ additional positives, near-misses, negation guards, and evidence truncation (L4)
 * @tags test, unit, enrichment, us-eligibility, rules
 */

import { extractUsEligibility } from '../../src/enrichment/us/rules';

interface RuleCase {
  label: string;
  title?: string;
  location?: string | null;
  descriptionPlain?: string;
  expectedVerdict: 'us' | null;
  expectedEvidence?: string;
}

const REFERENCE_CASES: RuleCase[] = [
  // 9 reference positives (1 intended miss on 'This is a remote position (US).' stays null -> model)
  {
    label: 'ref-pos-1: must be located in United States',
    descriptionPlain: 'You must be located in the United States to be considered.',
    expectedVerdict: 'us',
  },
  {
    label: 'ref-pos-2: must reside in the U.S.',
    descriptionPlain: 'Candidates must reside in the U.S.',
    expectedVerdict: 'us',
  },
  {
    label: 'ref-pos-3 (intended miss -> model): remote position (US)',
    descriptionPlain: 'This is a remote position (US).',
    expectedVerdict: null,
  },
  {
    label: 'ref-pos-4: Remote - US',
    descriptionPlain: 'Remote - US',
    expectedVerdict: 'us',
  },
  {
    label: 'ref-pos-5: Location: Remote, USA',
    descriptionPlain: 'Location: Remote, USA',
    expectedVerdict: 'us',
  },
  {
    label: 'ref-pos-6: open to candidates located in the United States',
    descriptionPlain: 'We are open to candidates located in the United States.',
    expectedVerdict: 'us',
  },
  {
    label: 'ref-pos-7: work remotely from anywhere in the continental US',
    descriptionPlain: 'Work remotely from anywhere in the continental US.',
    expectedVerdict: 'us',
  },
  {
    label: 'ref-pos-8: should be based in the US or Canada',
    descriptionPlain: 'Applicants should be based in the US or Canada.',
    expectedVerdict: 'us',
  },
  {
    label: 'ref-pos-9: Remote (United States)',
    descriptionPlain: 'Remote (United States)',
    expectedVerdict: 'us',
  },

  // 10 reference negatives
  {
    label: 'ref-neg-1: US-based customers',
    descriptionPlain: 'Our US-based customers love us.',
    expectedVerdict: null,
  },
  {
    label: 'ref-neg-2: located in Canada',
    descriptionPlain: 'You must be located in Canada.',
    expectedVerdict: null,
  },
  {
    label: 'ref-neg-3: negation guard not open',
    descriptionPlain: 'This role is not open to candidates located in the United States.',
    expectedVerdict: null,
  },
  {
    label: 'ref-neg-4: offices in the US and Europe',
    descriptionPlain: 'We have offices in the US and Europe.',
    expectedVerdict: null,
  },
  {
    label: 'ref-neg-5: remote supported across UK',
    descriptionPlain: 'Remote work is supported across the UK.',
    expectedVerdict: null,
  },
  {
    label: 'ref-neg-6: work authorization wording',
    descriptionPlain: 'Must be authorized to work in the US.',
    expectedVerdict: null,
  },
  {
    label: 'ref-neg-7: Eastern customer hours',
    descriptionPlain: 'Remote. Support US customers during Eastern hours.',
    expectedVerdict: null,
  },
  {
    label: 'ref-neg-8: Remote - Europe',
    descriptionPlain: 'Remote - Europe',
    expectedVerdict: null,
  },
  {
    label: 'ref-neg-9: negation guard in Europe (not the US)',
    descriptionPlain: 'Applicants must live in Europe (not the US).',
    expectedVerdict: null,
  },
  {
    label: 'ref-neg-10: US Pacific time zone overlap',
    descriptionPlain: 'Remote, US Pacific time zone overlap required for APAC team',
    expectedVerdict: null,
  },
];

const EXTRA_POSITIVES: RuleCase[] = [
  {
    label: 'extra-pos-1: Remote (U.S.) in location',
    location: 'Remote (U.S.)',
    expectedVerdict: 'us',
  },
  {
    label: 'extra-pos-2: Remote - USA in title',
    title: 'Staff Engineer (Remote - USA)',
    expectedVerdict: 'us',
  },
  {
    label: 'extra-pos-3: Remote, United States of America in location',
    location: 'Remote, United States of America',
    expectedVerdict: 'us',
  },
  {
    label: 'extra-pos-4: Remote - US or Canada (lookahead allows or)',
    location: 'Remote - US or Canada',
    expectedVerdict: 'us',
  },
  {
    label: 'extra-pos-5: Remote: U.S. only',
    location: 'Remote: U.S. only',
    expectedVerdict: 'us',
  },
  {
    label: 'extra-pos-6: em dash Remote — United States',
    location: 'Remote — United States',
    expectedVerdict: 'us',
  },
  {
    label: 'extra-pos-7: en dash Remote – U.S.A.',
    location: 'Remote – U.S.A.',
    expectedVerdict: 'us',
  },
  {
    label: 'extra-pos-8: work from home anywhere in the United States',
    descriptionPlain: 'You may work from home anywhere in the United States.',
    expectedVerdict: 'us',
  },
  {
    label: 'extra-pos-9: remote across continental United States',
    descriptionPlain: 'This team works remote across the continental United States.',
    expectedVerdict: 'us',
  },
  {
    label: 'extra-pos-10: required to currently reside in the U.S.',
    descriptionPlain: 'Team members are required to currently reside in the U.S.',
    expectedVerdict: 'us',
  },
  {
    label: 'extra-pos-11: available to applicants across the US',
    descriptionPlain: 'This role is available to applicants across the US.',
    expectedVerdict: 'us',
  },
  {
    label: 'extra-pos-12: Remote - US candidates',
    descriptionPlain: 'Remote - US candidates\nFull benefits provided.',
    expectedVerdict: 'us',
  },
  {
    label: 'extra-pos-13: need to live in the United States',
    descriptionPlain: 'You need to live in the United States.',
    expectedVerdict: 'us',
  },
];

const EXTRA_NEAR_MISSES: RuleCase[] = [
  {
    label: 'near-miss-1: cannot be located in the US (negation guard)',
    descriptionPlain: 'Candidates cannot be located in the US.',
    expectedVerdict: null,
  },
  {
    label: 'near-miss-2: outside the US (negation guard)',
    descriptionPlain: 'Must reside outside the United States for this role.',
    expectedVerdict: null,
  },
  {
    label: 'near-miss-3: excluding the US (negation guard)',
    descriptionPlain: 'Remote across Americas excluding the US.',
    expectedVerdict: null,
  },
  {
    label: 'near-miss-4: US ineligible (negation guard)',
    descriptionPlain: 'US applicants are ineligible even if remote across Americas.',
    expectedVerdict: null,
  },
  {
    label: 'near-miss-5: no longer open to candidates in the US',
    descriptionPlain: 'We are no longer open to candidates located in the US.',
    expectedVerdict: null,
  },
  {
    label: 'near-miss-6: US timezone preference only',
    descriptionPlain: 'Remote role collaborating during US East Coast hours.',
    expectedVerdict: null,
  },
  {
    label: 'near-miss-7: word boundary blocks US-something (US-East / USD)',
    descriptionPlain: 'Candidates must be located in the US-East data center.',
    expectedVerdict: null,
  },
  {
    label: 'near-miss-8: remote - US healthcare team (non-scope noun after US)',
    descriptionPlain: 'Remote - US healthcare clients portfolio.',
    expectedVerdict: null,
  },
  {
    label: 'near-miss-9: unable to hire in US',
    descriptionPlain: 'We are unable to hire candidates who must reside in the US.',
    expectedVerdict: null,
  },
  {
    label: 'near-miss-10: except in the United States',
    descriptionPlain: 'Available remotely in all regions except the United States.',
    expectedVerdict: null,
  },
  {
    label: 'near-miss-11: empty inputs',
    title: '',
    location: null,
    descriptionPlain: '',
    expectedVerdict: null,
  },
  {
    label: 'near-miss-12: lowercase pronoun "Remote, us"',
    location: 'Remote, us',
    expectedVerdict: null,
  },
  {
    label: 'near-miss-13: lowercase pronoun "must be located in us"',
    descriptionPlain: 'Applicants must be located in us to qualify.',
    expectedVerdict: null,
  },
];

const ALL_CASES: RuleCase[] = [...REFERENCE_CASES, ...EXTRA_POSITIVES, ...EXTRA_NEAR_MISSES];

describe('extractUsEligibility rules (L4)', () => {
  it('covers at least 40 test matrix rows', () => {
    expect(ALL_CASES.length).toBeGreaterThanOrEqual(40);
  });

  it.each(ALL_CASES)('$label', ({ title, location, descriptionPlain, expectedVerdict }) => {
    const result = extractUsEligibility({
      title,
      location,
      descriptionPlain,
    });

    if (expectedVerdict === null) {
      expect(result).toBeNull();
    } else {
      expect(result).not.toBeNull();
      expect(result?.verdict).toBe('us');
      expect(result?.evidence.length).toBeGreaterThan(0);
      expect(result?.evidence.length).toBeLessThanOrEqual(200);
    }
  });

  it('truncates matched sentence evidence to 200 characters', () => {
    const prefix = 'Candidates must be located in the United States ';
    const longSentence = `${prefix}${'x'.repeat(220)}.`;
    const result = extractUsEligibility({
      descriptionPlain: longSentence,
    });
    expect(result).toEqual({
      verdict: 'us',
      evidence: longSentence.slice(0, 200),
    });
    expect(result?.evidence.length).toBe(200);
  });

  it('skips a negated sentence and matches a subsequent non-negated sentence', () => {
    const text = [
      'This contract does not cover expenses outside the United States.',
      'Applicants must reside in the U.S.',
    ].join(' ');
    const result = extractUsEligibility({ descriptionPlain: text });
    expect(result).toEqual({
      verdict: 'us',
      evidence: 'Applicants must reside in the U.S.',
    });
  });
});
