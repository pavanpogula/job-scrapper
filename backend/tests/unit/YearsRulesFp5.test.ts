/**
 * @file YearsRulesFp5.test.ts
 * @summary FP5: "Bonus points" is not a pay line, a bare REQUIRED heading opens a required section, pay lines with a real bonus stay skipped
 * @tags unit, enrichment, job-attributes, rules, FP5, BF-026
 */

import { extractAttributesByRules } from '../../src/enrichment/rules';
import { ATTRS_MODEL_VERSION, ATTRS_RULES_VERSION } from '../../src/enrichment/version';

function years(descriptionPlain: string): number | null {
  return extractAttributesByRules({ id: 'x', title: 'Engineer', descriptionPlain }).experienceMinYears;
}

describe('FP5 years rules', () => {
  it('reads years on a line that also says "Bonus points if"', () => {
    expect(years("What you'll need\n6+ years of experience building distributed systems. Bonus points if you know Kubernetes.")).toBe(6);
  });

  it.each(['REQUIRED', 'Required', 'Required:'])('a bare "%s" heading opens a required section', (heading) => {
    expect(years(`About us\nWe help executives.\n${heading}\n- 5+ years in data engineering\nNICE TO HAVE\n- dbt`)).toBe(5);
  });

  it.each([
    'Base salary plus annual bonus; 3 years vesting',
    'Bonus eligible, 2 year cliff',
    '10% bonus target after 1 year',
    'Signing bonus paid over 2 years',
  ])('still skips the pay line "%s"', (payLine) => {
    expect(years(`Requirements\n- 4+ years of backend experience\nCompensation\n${payLine}`)).toBe(4);
  });

  it('bumps only the rules version', () => {
    expect(ATTRS_RULES_VERSION).toBe(3);
    expect(ATTRS_MODEL_VERSION).toBe(2);
  });
});
