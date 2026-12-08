/**
 * @file UsValidatorGuards.test.ts
 * @summary FP4: US validator strips prompt labels before the verbatim match and ignores time-zone phrases as US cues
 * @tags unit, enrichment, us-eligibility, validator, FP4
 */

import { stripPromptLabel, stripTimeZonePhrases, validateUsAnswer } from '../../src/enrichment/us/validate';
import { classifyDowngradeReason } from '../../src/enrichment/us/usModelStep';

describe('FP4: prompt labels', () => {
  it('strips the labels the US prompt emits', () => {
    expect(stripPromptLabel('Location: New York, NY')).toBe('New York, NY');
    expect(stripPromptLabel('Job title: Engineer (US)')).toBe('Engineer (US)');
    expect(stripPromptLabel('Workplace: Remote')).toBe('Workplace: Remote');
    expect(stripPromptLabel('Must be located in the US')).toBe('Must be located in the US');
  });

  it('a "Location:" quote is matched verbatim and accepted', () => {
    const input = { title: 'Engineer', locationName: 'New York, NY', descriptionPlain: 'We build things.' };
    const answer = { verdict: 'us' as const, evidence: 'Location: New York, NY' };
    const out = validateUsAnswer(input, answer);
    expect(out).toMatchObject({ verdict: 'us', eligible: true, confidence: 'high', evidence: 'New York, NY', downgraded: false });
  });

  it('a "Location: APAC" quote is verbatim (not counted as not_verbatim)', () => {
    const input = { title: 'Engineer', locationName: 'APAC', descriptionPlain: 'Join our team.' };
    expect(classifyDowngradeReason(input, { verdict: 'not_us', evidence: 'Location: APAC' })).not.toBe('not_verbatim');
  });
});

describe('FP4: time-zone phrases are not US cues', () => {
  it.each([
    'Must work U.S. Eastern time zone hours',
    'Overlap with US time zones required',
    'Available 9-5 PST',
    'Collaborate during Pacific Time hours',
    'Work hours 9am-5pm ET',
  ])('"%s" alone downgrades a us verdict with no_us_cue', (evidence) => {
    const input = { title: 'Engineer', locationName: 'Remote', descriptionPlain: `About the role. ${evidence}. Great team.` };
    const answer = { verdict: 'us' as const, evidence };
    const out = validateUsAnswer(input, answer);
    expect(out).toMatchObject({ verdict: 'unclear', eligible: null, downgraded: true });
    expect(classifyDowngradeReason(input, answer)).toBe('no_us_cue');
  });

  it('a real US cue next to a time zone still passes', () => {
    const evidence = 'Must be based in the United States and work Pacific Time hours';
    const input = { title: 'Engineer', locationName: 'Remote', descriptionPlain: `Role. ${evidence}.` };
    expect(validateUsAnswer(input, { verdict: 'us', evidence })).toMatchObject({ verdict: 'us', confidence: 'high' });
  });

  it.each([
    ['Full time role in Stamford, CT', 'Remote'],
    ['Full-time, Helena, MT', 'Remote'],
    ['Part time hours in Hartford, CT', 'Remote'],
  ])('state codes CT/MT next to "time"/"hours" are kept: "%s"', (evidence, locationName) => {
    const input = { title: 'Engineer', locationName, descriptionPlain: `Role. ${evidence}.` };
    expect(validateUsAnswer(input, { verdict: 'us', evidence })).toMatchObject({ verdict: 'us', confidence: 'high' });
  });

  it('a Workplace quote is not accepted as verbatim evidence', () => {
    const input = { title: 'Engineer', locationName: 'Remote', descriptionPlain: 'We work remotely.' };
    expect(validateUsAnswer(input, { verdict: 'unclear', evidence: 'Workplace: Remote' }).evidence).toBeNull();
  });

  it('stripTimeZonePhrases leaves unrelated text alone', () => {
    expect(stripTimeZonePhrases('Remote in the US')).toBe('Remote in the US');
    expect(stripTimeZonePhrases('PT Barnum Inc. builds tents')).toBe('PT Barnum Inc. builds tents');
  });
});

