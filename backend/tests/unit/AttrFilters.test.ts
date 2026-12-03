/**
 * @file Unit tests for shared experience and clearance attribute filter module
 * @summary Validates parsing, Prisma where building, and in-memory matching parity for BF-028
 * @tags tests, unit, api, filters, job-attributes, BF-028
 */

import {
  parseExperienceParam,
  parseClearanceParam,
  experienceParamString,
  buildAttributeWhere,
  matchesAttributes,
} from '../../src/lib/attrFilters';

describe('attrFilters (BF-028)', () => {
  it('parses, de-duplicates and orders experience buckets', () => {
    expect(parseExperienceParam('10plus, 0-2,0-2')).toEqual(['0-2', '10plus']);
    expect(parseExperienceParam(['3-5', '6-9'])).toEqual(['3-5', '6-9']);
    expect(parseExperienceParam('UNSPECIFIED')).toEqual(['unspecified']);
    expect(experienceParamString(['10plus', '0-2', '10plus'])).toBe('0-2,10plus');
    expect(experienceParamString([])).toBeUndefined();
  });

  it('invalid experience value ignored', () => {
    expect(parseExperienceParam('junior,3-5')).toEqual(['3-5']);
    expect(parseExperienceParam('10+')).toEqual([]);
    expect(parseExperienceParam(42)).toEqual([]);
    expect(parseClearanceParam('maybe')).toBeUndefined();
    expect(parseClearanceParam(' Exclude ')).toBe('exclude');
    expect(parseClearanceParam([' REQUIRED '])).toBe('required');
    expect(parseClearanceParam(123)).toBeUndefined();
  });

  it('experience OR within: one OR over bucket ranges', () => {
    expect(buildAttributeWhere(['0-2', '10plus'])).toEqual([
      { OR: [{ experienceMinYears: { gte: 0, lte: 2 } }, { experienceMinYears: { gte: 10 } }] },
    ]);
    expect(buildAttributeWhere(['unspecified'])).toEqual([
      { OR: [{ AND: [{ attrsVersion: { not: null } }, { experienceMinYears: null }] }] },
    ]);
  });

  it('clearance exclude is IS NOT TRUE, never = false alone', () => {
    expect(buildAttributeWhere([], 'exclude')).toEqual([
      { OR: [{ clearanceRequired: false }, { clearanceRequired: null }] },
    ]);
    expect(buildAttributeWhere([], 'required')).toEqual([{ clearanceRequired: true }]);
    expect(buildAttributeWhere([])).toEqual([]);
  });

  it('matcher agrees with the where semantics', () => {
    const unprocessed = { experienceMinYears: null, clearanceRequired: null, attrsVersion: null };
    const processedNull = { experienceMinYears: null, clearanceRequired: false, attrsVersion: 1 };
    expect(matchesAttributes(unprocessed, [], 'exclude')).toBe(true);
    expect(matchesAttributes(unprocessed, ['unspecified'])).toBe(false);
    expect(matchesAttributes(processedNull, ['unspecified'])).toBe(true);
    expect(
      matchesAttributes({ experienceMinYears: 10, clearanceRequired: true, attrsVersion: 1 }, ['10plus'], 'required')
    ).toBe(true);
    expect(matchesAttributes({ experienceMinYears: 2, clearanceRequired: true, attrsVersion: 1 }, ['3-5'])).toBe(false);
  });
});
