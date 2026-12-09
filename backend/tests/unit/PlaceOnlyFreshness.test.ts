/**
 * @file Place-only freshness and normalizer catch-up helpers (BF-031)
 * @summary Pure tests for isPlaceOnlyChange and needsExistingRowUpdate used by batchUpsertJobs
 * @tags Unit Test, Freshness, LastUpdated, Scraper, BF-031
 */

import { computeJobContentHash, isPlaceOnlyChange, needsExistingRowUpdate, placeInputsKey, withStoredPublishedAt } from '../../src/core/Scraper';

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

  it('is false when a structured place input the hash does not cover changed (employer edit)', () => {
    const hashInput = { ...fields, country: 'CA', region: null, city: null };
    const contentHash = computeJobContentHash(hashInput);
    const prevWithPostal = { ...prev, postalAddress: { addressCountry: 'US' }, metadata: { _source: 'rest' } };
    // Ashby structured address moved US -> CA
    expect(isPlaceOnlyChange(prevWithPostal, { contentHash, hashInput, postalAddress: { addressCountry: 'CA' }, metadata: { _source: 'rest' } })).toBe(false);
    // Greenhouse offices changed
    const ghPrev = { ...prev, postalAddress: null, metadata: { offices: [{ name: 'New York' }] } };
    expect(isPlaceOnlyChange(ghPrev, { contentHash, hashInput, postalAddress: null, metadata: { offices: [{ name: 'Toronto' }] } })).toBe(false);
    // Lever explicit country changed
    const lvPrev = { ...prev, postalAddress: null, metadata: { country: 'US' } };
    expect(isPlaceOnlyChange(lvPrev, { contentHash, hashInput, postalAddress: null, metadata: { country: 'CA' } })).toBe(false);
    // Same structured inputs (key order differs after a jsonb round trip) -> still place-only
    const same = { ...prev, postalAddress: { addressRegion: 'ON', addressCountry: 'CA' }, metadata: { offices: [{ name: 'Toronto', id: 1 }] } };
    expect(isPlaceOnlyChange(same, { contentHash, hashInput, postalAddress: { addressCountry: 'CA', addressRegion: 'ON' }, metadata: { offices: [{ id: 1, name: 'Toronto' }] } })).toBe(true);
  });

  it('SA-15: Greenhouse/Lever postal is our own parser output, so a parser fix that moves it stays place-only', () => {
    // "Fremont, CA - US" used to parse as Canada; the parser fix moves country, region, city and postal together.
    const hashInput = { ...fields, country: 'US', region: 'CA', city: 'Fremont' };
    const contentHash = computeJobContentHash(hashInput);
    const prevCa = { ...prev, postalAddress: { addressCountry: 'CA', addressLocality: 'Fremont' } };
    const nextUs = { addressCountry: 'US', addressRegion: 'CA', addressLocality: 'Fremont' };
    const ghMeta = { offices: [{ name: 'Fremont' }] };
    expect(isPlaceOnlyChange({ ...prevCa, metadata: ghMeta }, { contentHash, hashInput, postalAddress: nextUs, metadata: ghMeta, source: 'GREENHOUSE' })).toBe(true);
    const lvMeta = { country: 'US' };
    expect(isPlaceOnlyChange({ ...prevCa, metadata: lvMeta }, { contentHash, hashInput, postalAddress: nextUs, metadata: lvMeta, source: 'LEVER' })).toBe(true);
    // Their real structured inputs still count: Greenhouse offices or Lever explicit country changed -> not place-only
    expect(isPlaceOnlyChange({ ...prevCa, metadata: ghMeta }, { contentHash, hashInput, postalAddress: nextUs, metadata: { offices: [{ name: 'Toronto' }] }, source: 'GREENHOUSE' })).toBe(false);
    expect(isPlaceOnlyChange({ ...prevCa, metadata: lvMeta }, { contentHash, hashInput, postalAddress: nextUs, metadata: { country: 'CA' }, source: 'LEVER' })).toBe(false);
    // Ashby postal comes from Ashby itself: an address change there is an employer edit, never place-only
    expect(isPlaceOnlyChange({ ...prevCa, metadata: {} }, { contentHash, hashInput, postalAddress: nextUs, metadata: {}, source: 'ASHBY' })).toBe(false);
    // No source given (older callers): postal still counts, the strict pre-SA-15 behaviour
    expect(isPlaceOnlyChange({ ...prevCa, metadata: {} }, { contentHash, hashInput, postalAddress: nextUs, metadata: {} })).toBe(false);
  });

  it('placeInputsKey treats null, undefined and a Prisma DbNull-like object alike', () => {
    expect(placeInputsKey(null, undefined)).toBe(placeInputsKey(undefined, {}));
    expect(placeInputsKey({ addressCountry: 'US' }, null)).not.toBe(placeInputsKey(null, null));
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

describe('withStoredPublishedAt (posted filter)', () => {
  const stored = new Date('2026-09-01T00:00:00.000Z');
  const hashInput = { ...fields, publishedAt: null, country: null, region: null, city: null };
  const job = { publishedAt: null, contentHash: computeJobContentHash(hashInput), hashInput };
  const prev = { contentHash: computeJobContentHash({ ...hashInput, publishedAt: stored.toISOString() }), publishedAt: stored };

  it('a missing source date takes the stored date and its hash, so it is not a content change', () => {
    const next = withStoredPublishedAt(job, prev);
    expect(next.publishedAt).toEqual(stored);
    expect(next.contentHash).toBe(prev.contentHash);
  });

  it('leaves the job alone when the source sent a date, there is no stored date, or no stored row', () => {
    const dated = { ...job, publishedAt: new Date('2026-12-01T00:00:00.000Z') };
    expect(withStoredPublishedAt(dated, prev)).toBe(dated);
    expect(withStoredPublishedAt(job, { ...prev, publishedAt: null })).toBe(job);
    expect(withStoredPublishedAt(job, null)).toBe(job);
  });
});
