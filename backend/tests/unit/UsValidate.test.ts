/**
 * @file Unit tests for US-eligibility prompt builder and verdict validator
 * @summary Verifies prompt formatting, description trimming, verbatim evidence substring checks, verdict cue checks, downgrading, and storage mapping (L4)
 * @tags test, unit, enrichment, us-eligibility, prompt, validation
 */

import {
  buildUsUserPrompt,
  trimDescriptionForUs,
  US_DESCRIPTION_MAX_CHARS,
  US_RESPONSE_SCHEMA,
  US_SYSTEM_PROMPT,
} from '../../src/enrichment/us/prompt';
import {
  isGenericLocation,
  UsModelAnswer,
  UsValidationInput,
  validateUsAnswer,
} from '../../src/enrichment/us/validate';

interface ValidateCase {
  label: string;
  input: UsValidationInput;
  answer: UsModelAnswer;
  expected: {
    eligible: boolean | null;
    confidence: 'high' | 'low';
    evidence: string | null;
    downgraded: boolean;
  };
}

const VALIDATION_CASES: ValidateCase[] = [
  {
    label: 'valid us verdict with United States cue in description',
    input: {
      title: 'Backend Engineer',
      locationName: 'Remote',
      descriptionPlain: 'This role is open to candidates based in the United States.',
    },
    answer: {
      verdict: 'us',
      evidence: 'open to candidates based in the United States.',
    },
    expected: {
      eligible: true,
      confidence: 'high',
      evidence: 'open to candidates based in the United States.',
      downgraded: false,
    },
  },
  {
    label: 'valid us verdict matching U.S. cue from locationName',
    input: {
      title: 'Platform Engineer',
      locationName: 'Remote (U.S.)',
      descriptionPlain: 'Build scalable distributed systems.',
    },
    answer: {
      verdict: 'us',
      evidence: 'Remote (U.S.)',
    },
    expected: {
      eligible: true,
      confidence: 'high',
      evidence: 'Remote (U.S.)',
      downgraded: false,
    },
  },
  {
    label: 'valid us verdict confirmed by parsePlace (San Francisco, CA)',
    input: {
      title: 'Staff Engineer',
      locationName: 'San Francisco, CA',
      descriptionPlain: 'Join our core product engineering team.',
    },
    answer: {
      verdict: 'us',
      evidence: 'San Francisco, CA',
    },
    expected: {
      eligible: true,
      confidence: 'high',
      evidence: 'San Francisco, CA',
      downgraded: false,
    },
  },
  {
    label: 'valid worldwide verdict with worldwide cue',
    input: {
      title: 'Product Designer',
      locationName: 'Remote',
      descriptionPlain: 'We hire team members anywhere in the world.',
    },
    answer: {
      verdict: 'worldwide',
      evidence: 'hire team members anywhere in the world.',
    },
    expected: {
      eligible: true,
      confidence: 'low',
      evidence: 'hire team members anywhere in the world.',
      downgraded: false,
    },
  },
  {
    label: 'valid worldwide verdict with globally cue',
    input: {
      title: 'Security Engineer',
      locationName: 'Remote - Global',
      descriptionPlain: 'Work globally from home.',
    },
    answer: {
      verdict: 'worldwide',
      evidence: 'Work globally from home.',
    },
    expected: {
      eligible: true,
      confidence: 'low',
      evidence: 'Work globally from home.',
      downgraded: false,
    },
  },
  {
    label: 'valid not_us verdict confirmed by non-US parsePlace country (Berlin, Germany)',
    input: {
      title: 'Data Engineer',
      locationName: 'Berlin, Germany',
      descriptionPlain: 'Join our Berlin engineering hub.',
    },
    answer: {
      verdict: 'not_us',
      evidence: 'Berlin, Germany',
    },
    expected: {
      eligible: false,
      confidence: 'high',
      evidence: 'Berlin, Germany',
      downgraded: false,
    },
  },
  {
    label: 'valid not_us verdict confirmed by restriction wording (Europe only)',
    input: {
      title: 'Frontend Engineer',
      locationName: 'Remote',
      descriptionPlain: 'Remote position open to applicants in Europe only.',
    },
    answer: {
      verdict: 'not_us',
      evidence: 'open to applicants in Europe only.',
    },
    expected: {
      eligible: false,
      confidence: 'high',
      evidence: 'open to applicants in Europe only.',
      downgraded: false,
    },
  },
  {
    label: 'valid not_us verdict with India location phrase',
    input: {
      title: 'QA Engineer',
      locationName: 'Remote',
      descriptionPlain: 'Candidates must be located in India.',
    },
    answer: {
      verdict: 'not_us',
      evidence: 'Candidates must be located in India.',
    },
    expected: {
      eligible: false,
      confidence: 'high',
      evidence: 'Candidates must be located in India.',
      downgraded: false,
    },
  },
  {
    label: 'valid unclear verdict with null evidence is not downgraded',
    input: {
      title: 'Solutions Architect',
      locationName: 'Remote',
      descriptionPlain: 'Work with enterprise clients.',
    },
    answer: {
      verdict: 'unclear',
      evidence: null,
    },
    expected: {
      eligible: null,
      confidence: 'low',
      evidence: null,
      downgraded: false,
    },
  },
  {
    label: 'valid unclear verdict with empty evidence is normalized to null without downgrade',
    input: {
      title: 'Solutions Architect',
      locationName: 'Remote',
      descriptionPlain: 'Work with enterprise clients.',
    },
    answer: {
      verdict: 'unclear',
      evidence: '   ',
    },
    expected: {
      eligible: null,
      confidence: 'low',
      evidence: null,
      downgraded: false,
    },
  },
  {
    label: 'hallucinated evidence not in posting downgrades to unclear',
    input: {
      title: 'Backend Engineer',
      locationName: 'Remote',
      descriptionPlain: 'Build APIs with TypeScript and Postgres.',
    },
    answer: {
      verdict: 'us',
      evidence: 'You must reside in the United States.',
    },
    expected: {
      eligible: null,
      confidence: 'low',
      evidence: null,
      downgraded: true,
    },
  },
  {
    label: 'us quote containing only Eastern time downgrades to unclear',
    input: {
      title: 'Support Engineer',
      locationName: 'Remote',
      descriptionPlain: 'Remote role overlapping with Eastern time working hours.',
    },
    answer: {
      verdict: 'us',
      evidence: 'overlapping with Eastern time working hours.',
    },
    expected: {
      eligible: null,
      confidence: 'low',
      evidence: null,
      downgraded: true,
    },
  },
  {
    label: 'us quote containing only EST timezone downgrades to unclear',
    input: {
      title: 'Support Engineer',
      locationName: 'Remote',
      descriptionPlain: 'Must collaborate closely during EST business hours.',
    },
    answer: {
      verdict: 'us',
      evidence: 'collaborate closely during EST business hours.',
    },
    expected: {
      eligible: null,
      confidence: 'low',
      evidence: null,
      downgraded: true,
    },
  },
  {
    label: 'worldwide quote without a worldwide word downgrades to unclear',
    input: {
      title: 'Platform Engineer',
      locationName: 'Distributed',
      descriptionPlain: 'Our engineering organization works as a remote distributed team.',
    },
    answer: {
      verdict: 'worldwide',
      evidence: 'works as a remote distributed team.',
    },
    expected: {
      eligible: null,
      confidence: 'low',
      evidence: null,
      downgraded: true,
    },
  },
  {
    label: 'not_us quote without foreign place or restriction downgrades to unclear',
    input: {
      title: 'Developer Advocate',
      locationName: 'Remote',
      descriptionPlain: 'Supports developer ecosystems across time zones.',
    },
    answer: {
      verdict: 'not_us',
      evidence: 'Supports developer ecosystems across time zones.',
    },
    expected: {
      eligible: null,
      confidence: 'low',
      evidence: null,
      downgraded: true,
    },
  },
  {
    label: 'empty evidence with us verdict downgrades to unclear',
    input: {
      title: 'Remote US Engineer',
      locationName: 'Remote - US',
      descriptionPlain: 'Build software.',
    },
    answer: {
      verdict: 'us',
      evidence: '',
    },
    expected: {
      eligible: null,
      confidence: 'low',
      evidence: null,
      downgraded: true,
    },
  },
  {
    label: 'null evidence with not_us verdict downgrades to unclear',
    input: {
      title: 'Engineer',
      locationName: 'London, UK',
      descriptionPlain: 'London based.',
    },
    answer: {
      verdict: 'not_us',
      evidence: null,
    },
    expected: {
      eligible: null,
      confidence: 'low',
      evidence: null,
      downgraded: true,
    },
  },
  {
    label: 'short evidence under 6 chars downgrades to unclear',
    input: {
      title: 'Engineer',
      locationName: 'USA',
      descriptionPlain: 'Join US',
    },
    answer: {
      verdict: 'us',
      evidence: 'USA',
    },
    expected: {
      eligible: null,
      confidence: 'low',
      evidence: null,
      downgraded: true,
    },
  },
  {
    label: 'overlong evidence > 300 chars downgrades to unclear',
    input: {
      title: 'Engineer',
      locationName: 'Remote - United States',
      descriptionPlain: `Candidates in the United States ${'a'.repeat(300)} may apply.`,
    },
    answer: {
      verdict: 'us',
      evidence: `Candidates in the United States ${'a'.repeat(300)} may apply.`,
    },
    expected: {
      eligible: null,
      confidence: 'low',
      evidence: null,
      downgraded: true,
    },
  },
  {
    label: 'whitespace, curly quotes, and en-dash differences match via normalizeForMatch',
    input: {
      title: 'Staff   Engineer',
      locationName: 'Remote \u2013 United States',
      descriptionPlain: 'We\u2019re hiring across\n  the   United   States.',
    },
    answer: {
      verdict: 'us',
      evidence: "We're hiring across the United States.",
    },
    expected: {
      eligible: true,
      confidence: 'high',
      evidence: "We're hiring across the United States.",
      downgraded: false,
    },
  },
  {
    label: 'stored evidence is trimmed to 200 characters while 250-char quote passes validation',
    input: {
      title: 'Principal Engineer',
      locationName: 'Remote',
      descriptionPlain: `Open to candidates located in the United States ${'z'.repeat(210)}.`,
    },
    answer: {
      verdict: 'us',
      evidence: `  Open to candidates located in the United States ${'z'.repeat(200)}  `,
    },
    expected: {
      eligible: true,
      confidence: 'high',
      evidence: `Open to candidates located in the United States ${'z'.repeat(200)}`.slice(0, 200),
      downgraded: false,
    },
  },
  {
    label: 'us quote containing only lowercase pronoun "us" (Join us...) downgrades to unclear',
    input: {
      title: 'Product Engineer',
      locationName: 'Remote',
      descriptionPlain: 'Join us in building the future of work.',
    },
    answer: {
      verdict: 'us',
      evidence: 'Join us in building the future of work.',
    },
    expected: {
      eligible: null,
      confidence: 'low',
      evidence: null,
      downgraded: true,
    },
  },
  {
    label: 'us quote containing only lowercase pronoun "us" (Contact us...) downgrades to unclear',
    input: {
      title: 'Product Engineer',
      locationName: 'Remote',
      descriptionPlain: 'Contact us to learn more about this role.',
    },
    answer: {
      verdict: 'us',
      evidence: 'Contact us to learn more',
    },
    expected: {
      eligible: null,
      confidence: 'low',
      evidence: null,
      downgraded: true,
    },
  },
  {
    label: 'valid us verdict with uppercase Remote (US)',
    input: {
      title: 'Backend Engineer',
      locationName: 'Remote (US)',
      descriptionPlain: 'Build distributed services.',
    },
    answer: {
      verdict: 'us',
      evidence: 'Remote (US)',
    },
    expected: {
      eligible: true,
      confidence: 'high',
      evidence: 'Remote (US)',
      downgraded: false,
    },
  },
  {
    label: 'valid us verdict with lowercase "united states"',
    input: {
      title: 'Backend Engineer',
      locationName: 'Remote',
      descriptionPlain: 'open to candidates in the united states',
    },
    answer: {
      verdict: 'us',
      evidence: 'open to candidates in the united states',
    },
    expected: {
      eligible: true,
      confidence: 'high',
      evidence: 'open to candidates in the united states',
      downgraded: false,
    },
  },
  {
    label: 'London + E-Verify boilerplate downgrades to unclear',
    input: {
      title: 'Backend Engineer',
      locationName: 'London',
      descriptionPlain: 'Carta uses E-Verify in the United States for employment authorization.',
    },
    answer: {
      verdict: 'us',
      evidence: 'Carta uses E-Verify in the United States for employment authorization.',
    },
    expected: {
      eligible: null,
      confidence: 'low',
      evidence: null,
      downgraded: true,
    },
  },
  {
    label: 'London + bare US mention ("remote team across the US and Europe") downgrades to unclear',
    input: {
      title: 'Product Engineer',
      locationName: 'London',
      descriptionPlain: 'Collaborate with a remote team across the US and Europe.',
    },
    answer: {
      verdict: 'us',
      evidence: 'remote team across the US and Europe',
    },
    expected: {
      eligible: null,
      confidence: 'low',
      evidence: null,
      downgraded: true,
    },
  },
  {
    label: 'Remote + "spread across the U.S." remains us/high',
    input: {
      title: 'Staff Engineer',
      locationName: 'Remote',
      descriptionPlain: 'Our engineering org is spread across the U.S.',
    },
    answer: {
      verdict: 'us',
      evidence: 'spread across the U.S.',
    },
    expected: {
      eligible: true,
      confidence: 'high',
      evidence: 'spread across the U.S.',
      downgraded: false,
    },
  },
  {
    label: 'Remote + "must be located in the US" remains us/high',
    input: {
      title: 'Backend Engineer',
      locationName: 'Remote',
      descriptionPlain: 'Candidates must be located in the US.',
    },
    answer: {
      verdict: 'us',
      evidence: 'must be located in the US',
    },
    expected: {
      eligible: true,
      confidence: 'high',
      evidence: 'must be located in the US',
      downgraded: false,
    },
  },
  {
    label: 'non-generic ambiguous location ("Columbus Bilingual Central") + US state/city ("Columbus, Ohio") passes as us/high',
    input: {
      title: 'Operations Specialist',
      locationName: 'Columbus Bilingual Central',
      descriptionPlain: 'This position is based in Columbus, Ohio.',
    },
    answer: {
      verdict: 'us',
      evidence: 'Columbus, Ohio',
    },
    expected: {
      eligible: true,
      confidence: 'high',
      evidence: 'Columbus, Ohio',
      downgraded: false,
    },
  },
  {
    label: 'Remote + E-Verify boilerplate downgrades to unclear',
    input: {
      title: 'Backend Engineer',
      locationName: 'Remote',
      descriptionPlain: 'Carta uses E-Verify in the United States for employment authorization.',
    },
    answer: {
      verdict: 'us',
      evidence: 'Carta uses E-Verify in the United States for employment authorization.',
    },
    expected: {
      eligible: null,
      confidence: 'low',
      evidence: null,
      downgraded: true,
    },
  },
  {
    label: 'Remote + equal opportunity / EEO boilerplate downgrades to unclear',
    input: {
      title: 'Backend Engineer',
      locationName: 'Remote',
      descriptionPlain: 'We are an equal opportunity employer in the United States (EEO).',
    },
    answer: {
      verdict: 'us',
      evidence: 'We are an equal opportunity employer in the United States (EEO).',
    },
    expected: {
      eligible: null,
      confidence: 'low',
      evidence: null,
      downgraded: true,
    },
  },
  {
    label: 'Remote + 401(k)/benefits/health insurance/stipend boilerplate downgrades to unclear',
    input: {
      title: 'Backend Engineer',
      locationName: 'Remote',
      descriptionPlain: 'US benefits include 401(k) matching, health insurance, and wellness stipend.',
    },
    answer: {
      verdict: 'us',
      evidence: 'US benefits include 401(k) matching, health insurance, and wellness stipend.',
    },
    expected: {
      eligible: null,
      confidence: 'low',
      evidence: null,
      downgraded: true,
    },
  },
  {
    label: 'Remote + headquartered in / offices in boilerplate downgrades to unclear',
    input: {
      title: 'Backend Engineer',
      locationName: 'Remote',
      descriptionPlain: 'Company is headquartered in the US with offices in Europe.',
    },
    answer: {
      verdict: 'us',
      evidence: 'Company is headquartered in the US with offices in Europe.',
    },
    expected: {
      eligible: null,
      confidence: 'low',
      evidence: null,
      downgraded: true,
    },
  },
  {
    label: 'Remote + "authorized to work in the United States" is allowed as us/high',
    input: {
      title: 'Backend Engineer',
      locationName: 'Remote',
      descriptionPlain: 'Must be authorized to work in the United States.',
    },
    answer: {
      verdict: 'us',
      evidence: 'Must be authorized to work in the United States.',
    },
    expected: {
      eligible: true,
      confidence: 'high',
      evidence: 'Must be authorized to work in the United States.',
      downgraded: false,
    },
  },
  {
    label: 'London + rules-grade evidence ("Candidates must be located in the US.") passes as us/high',
    input: {
      title: 'Backend Engineer',
      locationName: 'London',
      descriptionPlain: 'Candidates must be located in the US.',
    },
    answer: {
      verdict: 'us',
      evidence: 'Candidates must be located in the US.',
    },
    expected: {
      eligible: true,
      confidence: 'high',
      evidence: 'Candidates must be located in the US.',
      downgraded: false,
    },
  },
  {
    label: 'Remote + "Houston Texas" passes via city-state recall cue',
    input: {
      title: 'Field Engineer',
      locationName: 'Remote',
      descriptionPlain: 'Houston Texas',
    },
    answer: {
      verdict: 'us',
      evidence: 'Houston Texas',
    },
    expected: {
      eligible: true,
      confidence: 'high',
      evidence: 'Houston Texas',
      downgraded: false,
    },
  },
  {
    label: 'Remote + "This role is based in Houston Texas." passes via city-state recall cue',
    input: {
      title: 'Field Engineer',
      locationName: 'Remote',
      descriptionPlain: 'This role is based in Houston Texas.',
    },
    answer: {
      verdict: 'us',
      evidence: 'This role is based in Houston Texas.',
    },
    expected: {
      eligible: true,
      confidence: 'high',
      evidence: 'This role is based in Houston Texas.',
      downgraded: false,
    },
  },
  {
    label: 'Remote + "Austin TX" passes via city-state recall cue',
    input: {
      title: 'Backend Engineer',
      locationName: 'Remote',
      descriptionPlain: 'Austin TX',
    },
    answer: {
      verdict: 'us',
      evidence: 'Austin TX',
    },
    expected: {
      eligible: true,
      confidence: 'high',
      evidence: 'Austin TX',
      downgraded: false,
    },
  },
  {
    label: 'Remote + "Based in Austin TX for this role." passes via city-state recall cue',
    input: {
      title: 'Backend Engineer',
      locationName: 'Remote',
      descriptionPlain: 'Based in Austin TX for this role.',
    },
    answer: {
      verdict: 'us',
      evidence: 'Based in Austin TX for this role.',
    },
    expected: {
      eligible: true,
      confidence: 'high',
      evidence: 'Based in Austin TX for this role.',
      downgraded: false,
    },
  },
  {
    label: 'Remote + "Work from Austin, TX with travel." passes via city-state recall cue',
    input: {
      title: 'Solutions Engineer',
      locationName: 'Remote',
      descriptionPlain: 'Work from Austin, TX with travel.',
    },
    answer: {
      verdict: 'us',
      evidence: 'Work from Austin, TX with travel.',
    },
    expected: {
      eligible: true,
      confidence: 'high',
      evidence: 'Work from Austin, TX with travel.',
      downgraded: false,
    },
  },
  {
    label: 'Remote + "Salt Lake City Utah" passes via city-state recall cue',
    input: {
      title: 'Support Engineer',
      locationName: 'Remote',
      descriptionPlain: 'Relocation to Salt Lake City Utah available.',
    },
    answer: {
      verdict: 'us',
      evidence: 'Salt Lake City Utah',
    },
    expected: {
      eligible: true,
      confidence: 'high',
      evidence: 'Salt Lake City Utah',
      downgraded: false,
    },
  },
  {
    label: 'Remote + "Charleston West Virginia" passes via multi-word state cue',
    input: {
      title: 'Operations Lead',
      locationName: 'Remote',
      descriptionPlain: 'Hub in Charleston West Virginia.',
    },
    answer: {
      verdict: 'us',
      evidence: 'Charleston West Virginia',
    },
    expected: {
      eligible: true,
      confidence: 'high',
      evidence: 'Charleston West Virginia',
      downgraded: false,
    },
  },
  {
    label: 'Remote + "Lunch stipend (NYC office)" downgrades via boilerplate guard before city-state recall',
    input: {
      title: 'Product Engineer',
      locationName: 'Remote',
      descriptionPlain: 'Perks include Lunch stipend (NYC office).',
    },
    answer: {
      verdict: 'us',
      evidence: 'Lunch stipend (NYC office)',
    },
    expected: {
      eligible: null,
      confidence: 'low',
      evidence: null,
      downgraded: true,
    },
  },
  {
    label: 'Remote + "401(k) matching in Austin TX" downgrades via boilerplate guard before city-state recall',
    input: {
      title: 'Product Engineer',
      locationName: 'Remote',
      descriptionPlain: 'Benefits include 401(k) matching in Austin TX.',
    },
    answer: {
      verdict: 'us',
      evidence: '401(k) matching in Austin TX',
    },
    expected: {
      eligible: null,
      confidence: 'low',
      evidence: null,
      downgraded: true,
    },
  },
  {
    label: 'London + "Houston Texas" still downgrades via #74 non-US-location guard',
    input: {
      title: 'Product Engineer',
      locationName: 'London',
      descriptionPlain: 'Collaborate with our Houston Texas team.',
    },
    answer: {
      verdict: 'us',
      evidence: 'Collaborate with our Houston Texas team',
    },
    expected: {
      eligible: null,
      confidence: 'low',
      evidence: null,
      downgraded: true,
    },
  },
];

describe('validateUsAnswer (L4)', () => {
  it('covers at least 20 validation table rows', () => {
    expect(VALIDATION_CASES.length).toBeGreaterThanOrEqual(20);
  });

  it.each(VALIDATION_CASES)('$label', ({ input, answer, expected }) => {
    const out = validateUsAnswer(input, answer);
    expect({
      eligible: out.eligible,
      confidence: out.confidence,
      evidence: out.evidence,
      downgraded: out.downgraded,
    }).toEqual(expected);
  });

  it('rejects individual boilerplate categories (EEO, stipend, 401k, health insurance, offices in)', () => {
    const snippets = [
      'US EEO policy applies to all applicants.',
      'Annual home-office stipend for US employees.',
      '401k retirement match in the US.',
      'Comprehensive US health insurance coverage.',
      'We have offices in the United States and Japan.',
    ];
    for (const quote of snippets) {
      const out = validateUsAnswer(
        { title: 'Engineer', locationName: 'Remote', descriptionPlain: quote },
        { verdict: 'us', evidence: quote }
      );
      expect({ quote, downgraded: out.downgraded, verdict: out.verdict }).toEqual({
        quote,
        downgraded: true,
        verdict: 'unclear',
      });
    }
  });

  it('identifies generic locations accurately', () => {
    for (const generic of [
      null,
      undefined,
      '',
      '  ',
      'Remote',
      'HYBRID',
      'worldwide',
      'Anywhere',
      'Anywhere in the World',
      'distributed',
      'Flexible',
    ]) {
      expect(isGenericLocation(generic)).toBe(true);
    }
    for (const specific of ['London', 'Remote - Europe', 'Columbus Bilingual Central']) {
      expect(isGenericLocation(specific)).toBe(false);
    }
  });

  it('rejects company/institution names, foreign pairs, and false state-code acronyms for verdict us', () => {
    const falsePositives = [
      'Texas Instruments',
      'Built with Texas Instruments',
      'Join Texas Instruments',
      'Acme Texas Instruments',
      'Georgia Tech',
      'West Virginia University',
      'Berlin DE',
      'Tel Aviv IL',
      'Tbilisi Georgia',
      'User ID required',
      'Kotlin OR Swift',
    ];
    for (const quote of falsePositives) {
      const out = validateUsAnswer(
        { title: 'Engineer', locationName: 'Remote', descriptionPlain: quote },
        { verdict: 'us', evidence: quote }
      );
      expect({ quote, downgraded: out.downgraded, verdict: out.verdict }).toEqual({
        quote,
        downgraded: true,
        verdict: 'unclear',
      });
    }
  });
});

describe('US prompt helpers (L4)', () => {
  it('exposes the strict schema with four verdicts and no additionalProperties', () => {
    expect(US_RESPONSE_SCHEMA).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: ['verdict', 'evidence'],
    });
    expect(US_SYSTEM_PROMPT).toContain('"us"');
    expect(US_SYSTEM_PROMPT).toContain('"worldwide"');
    expect(US_SYSTEM_PROMPT).toContain('"not_us"');
    expect(US_SYSTEM_PROMPT).toContain('"unclear"');
    expect(US_SYSTEM_PROMPT).toContain('boilerplate');
    expect(US_SYSTEM_PROMPT).toContain('office lists');
  });

  it('returns description untouched when <= maxChars and trims keeping first 1500 chars + cue lines in order', () => {
    const short = 'Remote (US) role with competitive pay.';
    expect(trimDescriptionForUs(short, US_DESCRIPTION_MAX_CHARS)).toBe(short);

    const head = 'Header overview. '.padEnd(1600, 'a');
    const fillerLine = 'Daily team collaboration and product roadmap planning. '.repeat(90);
    const cue1 = 'Location: applicants must reside in the United States.';
    const cue2 = 'Time zone flexibility across EMEA is limited.';
    const full = [head, fillerLine, cue1, fillerLine, cue2].join('\n');

    const trimmed = trimDescriptionForUs(full, 2000);
    expect(trimmed.length).toBeLessThanOrEqual(2000);
    expect(trimmed.startsWith(head.slice(0, 1500))).toBe(true);
    const idx1 = trimmed.indexOf(cue1);
    const idx2 = trimmed.indexOf(cue2);
    expect(idx1).toBeGreaterThan(-1);
    expect(idx2).toBeGreaterThan(idx1);
  });

  it('does not treat lowercase pronoun "us" lines as cue lines when trimming', () => {
    const head = 'Header overview. '.padEnd(1550, 'a');
    const filler = 'Collaborate closely across product design and telemetry. '.repeat(12);
    const pronounLine = 'Join us to build modern developer tools.';
    const abbrevLine = 'Open to US engineering candidates.';
    const trimmed = trimDescriptionForUs([head, filler, pronounLine, abbrevLine].join('\n'), 2000);
    expect(trimmed).not.toContain(pronounLine);
    expect(trimmed).toContain(abbrevLine);
  });

  it('formats buildUsUserPrompt with locationName or "none" and workplaceType or "unknown"', () => {
    const withFields = buildUsUserPrompt({
      title: 'Backend Engineer',
      locationName: 'Remote',
      workplaceType: 'Remote',
      descriptionPlain: 'Apply today.',
    });
    expect(withFields).toContain('Job title: Backend Engineer');
    expect(withFields).toContain('Location: Remote');
    expect(withFields).toContain('Workplace: Remote');
    expect(withFields).toContain('Apply today.');

    const withFallbacks = buildUsUserPrompt({
      title: 'Frontend Engineer',
      locationName: null,
      workplaceType: null,
      descriptionPlain: 'Join us.',
    });
    expect(withFallbacks).toContain('Location: none');
    expect(withFallbacks).toContain('Workplace: unknown');
  });
});
