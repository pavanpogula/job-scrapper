/**
 * @file JobAttributesClearance.test.ts
 * @summary Unit regression table, false-friend grouping, evidence invariant, and lexicon tests for clearance rules
 * @tags unit, enrichment, rules, clearance, job-attributes, BF-026
 */

import {
  detectClearance,
  CLEARANCE_FALSE_FRIENDS,
  CLEARANCE_STRONG_PATTERNS,
  CLEARANCE_NON_US_PATTERNS,
  CLEARANCE_WEAK_PATTERNS,
  CLEARANCE_NEGATION,
  CLEARANCE_PREFERRED,
} from '../../src/enrichment/rules/clearance';

type ClearanceCase = [name: string, text: string, required: boolean, ambiguous: boolean | undefined];

const mainCases: ClearanceCase[] = [
  ['active Secret', 'Must have an active Secret clearance', true, false],
  ['obtain and maintain Top Secret', 'Ability to obtain and maintain a Top Secret clearance', true, false],
  ['TS/SCI with polygraph', 'Active TS/SCI with full-scope polygraph', true, false],
  ['eligible for DoD clearance', 'Must be eligible for a DoD security clearance', true, false],
  ['must hold an active clearance', 'Must hold an active clearance', true, false],
  ['active clearance required', 'Active clearance required', true, false],
  ['DoD clearance required', 'DoD clearance required', true, false],
  ['government clearance required', 'Government clearance is required', true, false],
  ['federal clearance preferred', 'Federal clearance preferred', true, true],
  ['interim clearance acceptable', 'Interim clearance acceptable', true, false],
  ['ability to obtain a clearance', 'Ability to obtain a clearance', true, false],
  ['obtain and maintain a clearance', 'Must be able to obtain and maintain a clearance', true, false],
  ['bare clearance required (weak/low confidence)', 'Clearance required for this role', true, true],
  ['full scope poly required', 'Full scope poly required', true, false],
  ['CI poly required', 'CI poly required', true, false],
  ['eligible for Public Trust or Secret', 'Must be eligible for Public Trust or Secret eligibility', true, false],
  ['Public Trust', 'Public Trust required', true, false],
  ['polygraph alone', 'Willingness to undergo a polygraph examination', true, false],
  ['DOE Q clearance', 'An active DOE Q clearance is required', true, false],
  ['UK SC', 'You must hold or be able to obtain UK Security Check (SC) clearance', true, false],
  ['UK DV', 'Developed Vetting (DV) clearance required', true, false],
  ['UK BPSS', 'Successful candidates will undergo BPSS checks', true, false],
  ['NATO', 'NATO SECRET clearance required', true, false],
  ['Canadian Reliability', 'Must be able to obtain Government of Canada Reliability Status', true, false],
  ['Canadian Secret', 'Must hold a valid Canadian Secret clearance', true, false],
  ['Australian NV1', 'Must hold a current Australian Government NV1 security clearance', true, false],
  ['Australian Baseline', 'Ability to obtain a Baseline clearance', true, false],
  ['preferred clearance', 'Active Secret clearance preferred', true, true],
  ['negation: no clearance required', 'No security clearance required', false, false],
  ['negation: not required', 'Security clearance not required for this role', false, false],
  ['negation: beneficial but not required', 'A clearance is beneficial but not required', false, false],
  [
    'negation mixed with a requirement',
    'No clearance required to start.\nMust obtain a Secret clearance within 6 months',
    true,
    true,
  ],
  [
    'export control only',
    'This role requires access to export-controlled information (ITAR). Applicants must be U.S. persons.',
    false,
    false,
  ],
  ['no mention', 'We build developer tools.', false, false],
];

const falseFriendCases: ClearanceCase[] = [
  ['false friend: range clearance', 'Experience with range clearance procedures at test sites', false, undefined],
  ['false friend: low-clearance', 'Design low-clearance vehicle undercarriages', false, undefined],
  ['false friend: customs clearance', 'Prepare customs clearance documentation for imports', false, undefined],
  ['false friend: trade secret', 'Protect our trade secrets and IP', false, undefined],
  ['false friend: secret sauce', 'Our secret sauce is our people', false, undefined],
  ['false friend: SCIENCE', 'BS in COMPUTER SCIENCE required', false, undefined],
  ['false friend: polymer', 'Experience with polymer composites', false, undefined],
  ['false friend: poly-bag', 'Pack finished garments into a clear poly-bag for fulfillment', false, false],
  ['false friend: exact poly-bag', 'poly-bag', false, false],
  ['false friend: poly activité', 'Employé poly activité en magasin et logistique', false, false],
  ['false friend: exact poly activité', 'poly activité', false, false],
  [
    'false friend: bare poly in Cal Poly',
    'Graduated from Cal Poly with a BS in Engineering',
    false,
    false,
  ],
  [
    'false friend: background check clearance',
    'Employment is contingent upon a satisfactory background check clearance',
    false,
    false,
  ],
  [
    'false friend: criminal background check clearance',
    'Criminal background check clearance',
    false,
    false,
  ],
  [
    'false friend: fingerprinting clearance',
    'Must obtain FBI fingerprinting clearance prior to start date',
    false,
    false,
  ],
  [
    'false friend: child abuse register clearance',
    'Candidates must obtain PA Child Abuse Register clearance and state criminal clearances',
    false,
    false,
  ],
  [
    'false friend: customs clearance experience required',
    'Customs clearance experience required',
    false,
    false,
  ],
  [
    'false friend: regulatory clearance for medical devices',
    'Regulatory clearance for medical devices',
    false,
    false,
  ],
  ['false friend: clearance sale associate', 'Clearance sale associate', false, false],
  ['false friend: cleared the backlog verb', 'We cleared the backlog quickly', false, false],
];

describe('detectClearance', () => {
  it.each(mainCases)('clearance: %s', (_name, text, expectedRequired, expectedAmbiguous) => {
    const result = detectClearance(text);
    expect(result.required).toBe(expectedRequired);
    if (expectedAmbiguous !== undefined) {
      expect(result.ambiguous).toBe(expectedAmbiguous);
    }
  });

  describe('clearance: false friends', () => {
    it.each(falseFriendCases)('clearance: %s', (_name, text, expectedRequired, expectedAmbiguous) => {
      const result = detectClearance(text);
      expect(result.required).toBe(expectedRequired);
      if (expectedAmbiguous !== undefined) {
        expect(result.ambiguous).toBe(expectedAmbiguous);
      }
    });
  });

  it('clearance: evidence is the matching sentence', () => {
    const input = 'Must have an active Secret clearance';
    const result = detectClearance(input);
    expect(result.evidence).not.toBeNull();
    expect(result.evidence).toContain('Secret clearance');
    expect(input.replace(/\s+/g, ' ').trim()).toContain(result.evidence);
    expect((result.evidence ?? '').length).toBeLessThanOrEqual(160);
  });

  it('clearance: lexicon constants are exported, frozen and stateless', () => {
    const arrays = [
      CLEARANCE_FALSE_FRIENDS,
      CLEARANCE_STRONG_PATTERNS,
      CLEARANCE_NON_US_PATTERNS,
      CLEARANCE_WEAK_PATTERNS,
    ];
    for (const arr of arrays) {
      expect(Object.isFrozen(arr)).toBe(true);
      for (const re of arr) {
        expect(re.global).toBe(false);
        expect(re.sticky).toBe(false);
      }
    }

    expect(CLEARANCE_NEGATION.global).toBe(false);
    expect(CLEARANCE_NEGATION.sticky).toBe(false);
    expect(CLEARANCE_PREFERRED.global).toBe(false);
    expect(CLEARANCE_PREFERRED.sticky).toBe(false);

    expect(CLEARANCE_NON_US_PATTERNS.some((r) => r.test('NV1'))).toBe(true);
    expect(CLEARANCE_FALSE_FRIENDS.some((r) => r.test('range clearance'))).toBe(true);
  });
});

describe('SA-13: a form answer of none, or mission text about public trust, is not a clearance requirement', () => {
  it.each<[string, boolean]>([
    ['Security Clearance: None', false],
    ['Security Clearance Required: N/A', false],
    ['Clearance Required: No', false],
    ['Clearance: Not Applicable', false],
    ['Security clearance: none required', false],
    ['Our mission is to restore public trust in elections.', false],
    ['We build tools that help agencies earn public trust.', false],
    ['We maintain public trust in our platform through transparency.', false],
    // Real public-trust requirements stay required
    ['Public Trust required', true],
    ['Must be eligible for Public Trust or Secret eligibility', true],
    ['Ability to obtain and maintain a Public Trust clearance', true],
    ['This is a Public Trust position', true],
    ['Candidates must hold an active Public Trust', true],
    ['Must pass a Public Trust background investigation (MBI)', true],
    // A none answer in one field does not cancel a real requirement elsewhere
    ['Clearance: None. Active Secret clearance required for the second phase', true],
    // PR #96 review: real Public Trust requirements in every common phrasing stay required
    ['requires a Public Trust', true],
    ['This role requires a DHS Public Trust', true],
    ['Position requires Public Trust (High Risk)', true],
    ['Public Trust needed', true],
    ['Public Trust or higher', true],
    ['MBI Public Trust', true],
    ['CBP Public Trust', true],
    ['Moderate Risk Public Trust', true],
    ['must be able to pass a public trust', true],
    ['Must have or be able to get Public Trust', true],
    ['Requirements:\n- Public Trust\n- 5 years of Java', true],
    ['Clearance: Public Trust', true],
    ['Active Public Trust and Secret clearance', true],
    ['Must hold an active Public Trust in good standing', true],
    ['Active Public Trust with DHS or CBP required', true],
    ['Candidates must maintain public trust eligibility through the contract', true],
    // PR #96 review: a none answer for another field on the same line never cancels the clearance field
    ['Security Clearance: TS/SCI with Poly  Travel Required: None', true],
    ['Clearance: Secret | Relocation: No', true],
    // PR #96 second review: standard federal phrasings stay required
    ['Candidates must hold a Public Trust of Moderate Risk.', true],
    ['Must possess an active Public Trust of Tier 2 or higher.', true],
    ['Public Trust of 6C level required.', true],
    ['Ability to obtain a Public Trust of any level.', true],
    ['Active Public Trust in DHS required.', true],
    ['Candidates with an existing public trust in CBP.', true],
    ['Must have public trust in place.', true],
    ['Public Trust in progress acceptable.', true],
    ['Required: active Public Trust across multiple agencies.', true],
    ['Must protect public trust information.', true],
    ['Enhanced Public Trust required.', true],
    ['Increased Public Trust level (Tier 4) required.', true],
    ['Earned Public Trust (MBI) required.', true],
    ['Must have a Public Trust and Integrity check', true],
    // A none answer followed by a requirement on the same line, or the next line, stays required
    ['Clearance: None currently, must obtain Secret within 90 days', true],
    ['Security clearance: no, but must be able to obtain one', true],
    ['Clearance: No, but must obtain a Public Trust upon hire', true],
    ['Clearance: none - must obtain DoD Secret', true],
    ['Clearance (required): no, interim Secret granted at start', true],
    ['Job Type: Full-time Clearance: None Travel: 10% Must obtain Secret within 90 days of hire', true],
    ['Clearance: None\nMust obtain Secret within 90 days', true],
    // Software text is never a clearance
    ['Maintain TS code and React components', false],
    ['Hold TS/JS best practices to a high bar', false],
    ['Maintain secrets in GCP Secret Manager', false],
    ['Experience with Delinea Secret Server is a plus; maintain current Secret Server vaults', false],
    ['Must hold an active TS/SCI', true],
    // PR #96 third review: a requirement after a none answer always wins
    ['Clearance: None to start - Secret required after onboarding', true],
    ['Clearance: None to start; Secret required after onboarding', true],
    ['Clearance: N/A (Public Trust required)', true],
    ['Clearance: None, MBI public trust required', true],
    ['Clearance Required: No, Public Trust position', true],
    ['Clearance: No | Polygraph: Full Scope', true],
    ['Clearance Requirement: N/A, but this role requires a Top Secret', true],
    ['Clearance: None, position requires Top Secret', true],
    ['Clearance: None, US citizenship required for TS/SCI', true],
    ['Clearance: None, applicants should be clearable to Secret', true],
    ['Clearance: None, Top Secret preferred', true],
    ['Clearance: None, TS/SCI sponsorship provided', true],
    ['Clearance Level: No less than Secret', true],
    ['Required Clearance: No less than Top Secret', true],
    // PR #96 third review: DevOps "Secret" text is never a clearance
    ['You will maintain Kubernetes Secret objects and ConfigMaps', false],
    ['Services must hold the Secret material in an HSM', false],
    ['Rotate current Secret values', false],
    ['Build active Secret detection tooling', false],
    ['You will maintain our Secret scanning pipeline', false],
    ['Improve current Secret/Config management', false],
    ['Partner with our interim Secret Shopper vendor', false],
    // PR #96 fourth review: a second clearance-like field answered no never cancels the requirement before it
    ['Clearance: TS/SCI w/ Poly | Interim Clearance: N/A', true],
    ['Security Clearance: Active TS/SCI | Clearance Sponsorship: No', true],
    ['Clearance Required: Active Secret, Clearance Sponsorship: No', true],
    ['Security Clearance: Top Secret, Polygraph Clearance: None', true],
    ['Active Secret clearance required | Interim clearance: N/A', true],
    ['Desired clearance: Secret | Current clearance: None', true],
    ['Security Clearance: Secret\nClearance Sponsorship: No', true],
    ['Must have active Public Trust in process or adjudicated', true],
    ['Public Trust in process accepted', true],
    ['Must earn Public Trust designation', true],
    ['Ability to win public trust background investigation', true],
    ['Public Trust and Safety designation required', true],
    ['Create and maintain Kubernetes Secret', false],
    ['Securely obtain Secret upon pod startup', false],
    // a none field is trusted only as the posting's only clearance mention
    ['Location: Remote\nSecurity Clearance: None\nTravel: 10%', false],
    ['- Clearance Required: N/A', false],
    // more mission text
    ['We work to rebuild public trust and accountability in government.', false],
    ['Our platform helps cities build public trust with residents.', false],
  ])('%s -> required=%s', (text, required) => {
    expect(detectClearance(text).required).toBe(required);
  });
});
