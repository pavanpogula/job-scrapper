/**
 * @file PlaceDiff.test.ts
 * @summary FP3 step 0: the read-only place diff recomputes each source's place with its client's inputs and groups country changes
 * @tags unit, audit, place, FP3
 */

import { formatPlaceDiff, recomputeStoredPlace, summarizePlaceDiff, PlaceDiffRow } from '../../src/utils/PlaceDiff';
import { parseLocationAuditArgs } from '../../src/utils/LocationAuditCli';

function row(over: Partial<PlaceDiffRow>): PlaceDiffRow {
  return { id: 'j', source: 'ASHBY', country: null, region: null, city: null, locationName: null, placeMeta: {}, ...over };
}

describe('FP3: recomputeStoredPlace', () => {
  it('Ashby uses the raw postal address (structured US wins)', () => {
    const r = recomputeStoredPlace(row({ locationName: 'Remote', placeMeta: { location: 'Remote', address: { postalAddress: { addressCountry: 'United States', addressRegion: 'California' } } } }));
    expect(r.country).toBe('US');
  });

  it('Ashby uses secondary locations', () => {
    const r = recomputeStoredPlace(row({ locationName: 'London', placeMeta: { location: 'London', secondaryLocations: [{ location: 'NYC' }] } }));
    expect(r.country).toBe('US');
  });

  it('Greenhouse uses offices; the stored postalAddress (our own output) is not read', () => {
    const r = recomputeStoredPlace(row({ source: 'GREENHOUSE', locationName: 'Remote', placeMeta: { offices: [{ location: 'Toronto, ON' }] } }));
    expect(r.country).toBe('CA');
  });

  it('Lever uses the explicit country', () => {
    const r = recomputeStoredPlace(row({ source: 'LEVER', locationName: 'Remote', placeMeta: { country: 'DE' } }));
    expect(r.country).toBe('DE');
  });
});

describe('FP3: summarizePlaceDiff', () => {
  it('counts country pairs with deduplicated examples and region/city-only changes', () => {
    const report = summarizePlaceDiff([
      row({ id: 'a', locationName: 'NYC', placeMeta: { location: 'NYC' } }),
      row({ id: 'b', locationName: 'NYC', placeMeta: { location: 'NYC' } }),
      row({ id: 'c', country: 'US', region: 'IN', locationName: 'Remote, IN', placeMeta: { location: 'Remote, IN' } }),
      row({ id: 'd', country: 'US', region: 'TX', city: 'Austin', locationName: 'Austin, TX', placeMeta: { location: 'Austin, TX' } }),
      row({ id: 'e', country: 'US', region: null, city: null, locationName: 'Austin, TX', placeMeta: { location: 'Austin, TX' } }),
    ]);
    expect(report.scanned).toBe(5);
    expect(report.countryChanged).toBe(3);
    expect(report.regionOrCityChanged).toBe(1);
    expect(report.pairs[0]).toEqual({ from: '(none)', to: 'US', count: 2, examples: ['[ashby] NYC'] });
    expect(report.pairs[1]).toMatchObject({ from: 'US', to: '(none)', count: 1 });
    expect(formatPlaceDiff(report)).toContain('#### (none) -> US: 2');
  });
});

describe('FP3: audit:location args', () => {
  it('parses --diff and --max-rows and rejects unknown flags', () => {
    expect(parseLocationAuditArgs([])).toEqual({ diff: false, maxRows: null });
    expect(parseLocationAuditArgs(['--diff', '--max-rows=10'])).toEqual({ diff: true, maxRows: 10 });
    expect(() => parseLocationAuditArgs(['--max-rows=0'])).toThrow();
    expect(() => parseLocationAuditArgs(['--nope'])).toThrow();
  });
});
