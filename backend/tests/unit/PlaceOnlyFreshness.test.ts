/**
 * @file Place-only freshness and normalizer catch-up helpers (BF-031)
 * @summary Pure tests for isPlaceOnlyChange and needsExistingRowUpdate used by batchUpsertJobs
 * @tags Unit Test, Freshness, LastUpdated, Scraper, BF-031
 */

import { computeJobContentHash, isPlaceOnlyChange, needsExistingRowUpdate } from '../../src/core/Scraper';

const fields = {
  title: 'Software Engineer',
  location: 'SF | NYC',
  department: 'Engineering',
  salary: { min: 100, max: 200, currency: 'USD', interval: 'YEAR' },
  isRemote: false,
  workplaceType: null,
  employmentType: 'FullTime',
  publishedAt: '2026-09-01T00:00:00.000Z',
  applyUrl: 'https://example.com/apply',
  isListed: true,
  descriptionHtml: '<p>d</p>',
  descriptionPlain: 'd',
  team: null,
  secondaryLocations: [],
};

describe('isPlaceOnlyChange (BF-031)', () => {
  const oldPlace = { country: null, region: null, city: null };
  const prev = { active: true, contentHash: computeJobContentHash({ ...fields, ...oldPlace }), ...oldPlace };

  it('is true when only the parsed place differs from the stored row', () => {
    const hashInput = { ...fields, country: 'US', region: null, city: null };
    expect(isPlaceOnlyChange(prev, { contentHash: computeJobContentHash(hashInput), hashInput })).toBe(true);
  });

  it('is false when any other hashed field changed', () => {
    const hashInput = { ...fields, descriptionPlain: 'd2', country: 'US', region: null, city: null };
    expect(isPlaceOnlyChange(prev, { contentHash: computeJobContentHash(hashInput), hashInput })).toBe(false);
  });

  it('is false when the hash did not change, when there is no stored row, or no hash input', () => {
    const hashInput = { ...fields, ...oldPlace };
    expect(isPlaceOnlyChange(prev, { contentHash: prev.contentHash, hashInput })).toBe(false);
    expect(isPlaceOnlyChange(null, { contentHash: 'x', hashInput })).toBe(false);
    expect(isPlaceOnlyChange(prev, { contentHash: 'x' })).toBe(false);
  });

  it('treats a missing stored place as null', () => {
    const hashInput = { ...fields, country: 'US', region: 'CA', city: 'San Francisco' };
    const prevNoPlace = { active: true, contentHash: prev.contentHash };
    expect(isPlaceOnlyChange(prevNoPlace, { contentHash: computeJobContentHash(hashInput), hashInput })).toBe(true);
  });
});

describe('needsExistingRowUpdate (B7 catch-up)', () => {
  const base = { active: true, contentHash: 'h', metadata: { _normVersion: 2 } };

  it('updates when the hash changed or the row was inactive', () => {
    expect(needsExistingRowUpdate(base, { contentHash: 'h2', metadata: { _normVersion: 2 } })).toBe(true);
    expect(needsExistingRowUpdate({ ...base, active: false }, { contentHash: 'h', metadata: { _normVersion: 2 } })).toBe(true);
  });

  it('updates an unchanged row still stored on an older normalizer version', () => {
    expect(needsExistingRowUpdate(base, { contentHash: 'h', metadata: { _normVersion: 3 } })).toBe(true);
  });

  it('skips an unchanged active row on the current version, and Ashby rows without a version', () => {
    expect(needsExistingRowUpdate(base, { contentHash: 'h', metadata: { _normVersion: 2 } })).toBe(false);
    expect(needsExistingRowUpdate({ active: true, contentHash: 'h', metadata: { _source: 'rest' } }, { contentHash: 'h', metadata: { _source: 'rest' } })).toBe(false);
  });
});
