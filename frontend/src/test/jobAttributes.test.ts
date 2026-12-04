/**
 * @file jobAttributes.test.ts
 * @summary Unit tests for experience bucket constants, exact copy labels, chip formatting, and URL parse/serialize helpers
 * @tags Unit Test, Frontend, Experience, Clearance, URL
 */

import { describe, it, expect } from 'vitest';
import { EXPERIENCE_BUCKETS } from '../types/api';
import {
  CLEARANCE_BADGE_TEXT,
  CLEARANCE_LABELS,
  EXPERIENCE_LABELS,
  formatExperienceChip,
  parseClearanceParam,
  parseExperienceParam,
  serializeExperience,
} from '../lib/labels';

describe('Job attribute labels and URL helpers', () => {
  it('maps every bucket and clearance option to its exact label', () => {
    expect(EXPERIENCE_BUCKETS.map((b) => EXPERIENCE_LABELS[b])).toEqual([
      '0–2 yrs',
      '3–5 yrs',
      '6–9 yrs',
      '10+ yrs',
      'Not specified',
    ]);
    expect([
      CLEARANCE_LABELS[''],
      CLEARANCE_LABELS.required,
      CLEARANCE_LABELS.exclude,
    ]).toEqual(['Any', 'Required', 'Exclude']);
    expect(CLEARANCE_BADGE_TEXT).toBe('Clearance required');
  });

  it('formats the years chip only for finite numbers', () => {
    expect(formatExperienceChip(5)).toBe('5+ yrs');
    expect(formatExperienceChip(0)).toBe('0+ yrs');
    expect(formatExperienceChip(null)).toBeNull();
    expect(formatExperienceChip(undefined)).toBeNull();
    expect(formatExperienceChip(Number.NaN)).toBeNull();
  });

  it('parses experience: drops unknown values, dedupes, and returns canonical order', () => {
    expect(parseExperienceParam('10plus,0-2,banana,0-2')).toEqual(['0-2', '10plus']);
    expect(parseExperienceParam(' 10PLUS , Unspecified')).toEqual(['10plus', 'unspecified']);
    expect(parseExperienceParam('')).toEqual([]);
    expect(parseExperienceParam(null)).toEqual([]);
    expect(parseExperienceParam('__proto__,constructor')).toEqual([]);
  });

  it('drops 10+ typed with a literal plus', () => {
    expect(parseExperienceParam(new URLSearchParams('experience=10+').get('experience'))).toEqual([]);
  });

  it('parses clearance like the API and ignores anything else', () => {
    expect(parseClearanceParam('required')).toBe('required');
    expect(parseClearanceParam('REQUIRED')).toBe('required');
    expect(parseClearanceParam(' Exclude ')).toBe('exclude');
    expect(parseClearanceParam('maybe')).toBe('');
    expect(parseClearanceParam(null)).toBe('');
  });

  it('serializes in canonical order', () => {
    expect(serializeExperience(['unspecified', '3-5'])).toBe('3-5,unspecified');
    expect(serializeExperience([])).toBe('');
  });
});
