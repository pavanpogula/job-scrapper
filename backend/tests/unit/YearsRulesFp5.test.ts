/**
 * @file YearsRulesFp5.test.ts
 * @summary FP5: "Bonus points" is not a pay line, a bare REQUIRED heading opens a required section, pay lines with a real bonus stay skipped
 * @tags unit, enrichment, job-attributes, rules, FP5, BF-026
 */

import { extractAttributesByRules } from '../../src/enrichment/rules';
import { ATTRS_MODEL_VERSION, ATTRS_RULES_VERSION } from '../../src/enrichment/version';

/**
 * @summary Minimum years the rules extract from a description (title fixed)
 * @tags test-helper, FP5
 */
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
    'Yearly bonus. 9 year cliff',
    'Discretionary bonus and RSUs. Stock vests over 4 years.',
    'Retention bonus paid over 3 years',
    'Base salary plus annual bonus; 3 years vesting',
    'Bonus eligible, 2 year cliff',
    'Signing bonus paid over 2 years',
  ])('a pay line with "bonus" outside a Compensation heading is still skipped: "%s"', (payLine) => {
    expect(years(`Requirements\n- 4+ years of backend experience\nWhat we offer\n${payLine}`)).toBe(4);
  });

  it('a pay-bonus line under requirements keeps high confidence with no years', () => {
    const out = extractAttributesByRules({ id: 'x', title: 'Engineer', descriptionPlain: 'Requirements\n- Strong SQL\n- Relocation bonus paid over 2 years' });
    expect(out).toMatchObject({ experienceMinYears: null, confidence: 'high' });
  });

  it.each(['REQUIRED SKILLS', 'Required Experience:'])('"%s" heading also opens a required section', (heading) => {
    expect(years(`About us\nWe help executives.\n${heading}\n- 5+ years in data engineering`)).toBe(5);
  });

  it('bumps only the rules version (FP5 made it 3; later rule fixes only raise it)', () => {
    expect(ATTRS_RULES_VERSION).toBeGreaterThanOrEqual(3);
    expect(ATTRS_MODEL_VERSION).toBe(2);
  });
});
