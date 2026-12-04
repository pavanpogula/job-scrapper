/**
 * @file Unit tests for LocationAudit pure summarization and formatting
 * @summary Verifies AMBIGUOUS_STATE_CODES, country/source rollups, suspect-US heuristics, remote flag mismatches, and Markdown formatting
 * @tags Location, Country, Audit, UnitTest
 */

import {
  AMBIGUOUS_STATE_CODES,
  formatLocationAudit,
  LocationGroupRow,
  summarizeLocationGroups,
} from '../../src/utils/LocationAudit';
import {
  foldCityName,
  foreignCountryForCity,
  NON_US_CITY_BY_CODE,
} from '../../src/lib/ats/nonUsCities';

describe('LocationAudit', () => {
  const sampleRows: LocationGroupRow[] = [
    { country: 'US', isRemote: true, workplaceType: 'Remote', source: 'ASHBY', location: 'Remote - US', n: 10 },
    { country: null, isRemote: true, workplaceType: 'Remote', source: 'ASHBY', location: 'Remote', n: 7 },
    { country: null, isRemote: false, workplaceType: 'OnSite', source: 'ASHBY', location: 'London', n: 3 },
    { country: 'GB', isRemote: false, workplaceType: 'OnSite', source: 'ASHBY', location: 'London, UK', n: 4 },
    { country: 'US', isRemote: false, workplaceType: 'OnSite', source: 'ASHBY', location: 'Tel Aviv, IL', n: 2 },
    { country: 'US', isRemote: false, workplaceType: 'OnSite', source: 'ASHBY', location: 'Tbilisi, Georgia', n: 1 },
    { country: 'US', isRemote: false, workplaceType: 'OnSite', source: 'ASHBY', location: 'Chicago, IL 60601', n: 5 },
    { country: 'US', isRemote: false, workplaceType: 'OnSite', source: 'ASHBY', location: 'Austin, TX', n: 6 },
    { country: null, isRemote: false, workplaceType: 'Remote', source: 'ASHBY', location: 'Anywhere | EMEA', n: 2 },
  ];

  it('computes active totals, country breakdown, null-country rollups, and suspectUs metrics', () => {
    const report = summarizeLocationGroups(sampleRows);

    expect(report.totalActiveListed).toBe(40);
    expect(report.usCount).toBe(24);
    expect(report.nullCountryCount).toBe(12);
    expect(report.remoteNoCountry).toBe(9);
    expect(report.suspectUs.total).toBe(3);
    expect(report.suspectUs.top).toEqual([
      { location: 'Tel Aviv, IL', count: 2 },
      { location: 'Tbilisi, Georgia', count: 1 },
    ]);

    expect(report.byCountry).toEqual([
      { country: 'US', count: 24 },
      { country: 'GB', count: 4 },
      { country: null, count: 12 },
    ]);

    expect(report.noCountryBySource).toEqual([
      { source: 'ASHBY', count: 12 },
    ]);

    expect(report.topNullCountryLocations).toEqual([
      { location: 'Remote', source: 'ASHBY', isRemote: true, count: 7 },
      { location: 'London', source: 'ASHBY', isRemote: false, count: 3 },
      { location: 'Anywhere | EMEA', source: 'ASHBY', isRemote: false, count: 2 },
    ]);
  });

  it('derives AMBIGUOUS_STATE_CODES containing colliding ISO country codes and excluding non-colliding US codes', () => {
    for (const code of ['IL', 'DE', 'CO', 'IN', 'CA', 'GA']) {
      expect(AMBIGUOUS_STATE_CODES.has(code)).toBe(true);
    }
    for (const code of ['TX', 'NY']) {
      expect(AMBIGUOUS_STATE_CODES.has(code)).toBe(false);
    }
  });

  it('flags remoteFlagMismatch rows in both directions and sorts null last on ties', () => {
    const sampleReport = summarizeLocationGroups(sampleRows);
    expect(sampleReport.remoteFlagMismatch).toEqual([
      { isRemote: false, workplaceType: 'Remote', count: 2 },
    ]);

    const reverseMismatch = summarizeLocationGroups([
      { country: 'US', isRemote: true, workplaceType: 'OnSite', source: 'ASHBY', location: 'Austin, TX', n: 5 },
      { country: 'US', isRemote: true, workplaceType: null, source: 'LEVER', location: 'Remote - US', n: 5 },
    ]);
    expect(reverseMismatch.remoteFlagMismatch).toEqual([
      { isRemote: true, workplaceType: 'OnSite', count: 5 },
      { isRemote: true, workplaceType: null, count: 5 },
    ]);
  });

  it('normalizes null locations to (null) and caps byCountry at top 25 + null', () => {
    const manyCountries: LocationGroupRow[] = Array.from({ length: 30 }, (_, idx) => ({
      country: `C${String(idx).padStart(2, '0')}`,
      isRemote: false,
      workplaceType: 'OnSite',
      source: 'ASHBY',
      location: 'City',
      n: 30 - idx,
    }));
    manyCountries.push({
      country: null,
      isRemote: false,
      workplaceType: null,
      source: 'GREENHOUSE',
      location: null,
      n: 1,
    });

    const report = summarizeLocationGroups(manyCountries);
    expect(report.byCountry).toHaveLength(26);
    expect(report.byCountry[0]).toEqual({ country: 'C00', count: 30 });
    expect(report.byCountry[24]).toEqual({ country: 'C24', count: 6 });
    expect(report.byCountry[25]).toEqual({ country: null, count: 1 });
    expect(report.topNullCountryLocations).toEqual([
      { location: '(null)', source: 'GREENHOUSE', isRemote: false, count: 1 },
    ]);
  });

  it('formats Markdown starting with ### Location audit, escaping pipes, and omitting URLs', () => {
    const report = summarizeLocationGroups(sampleRows);
    const md = formatLocationAudit(report);

    expect(md.startsWith('### Location audit')).toBe(true);
    expect(md).toContain('Anywhere \\| EMEA');
    expect(md).not.toMatch(/http/i);
  });

  describe('NON_US_CITY_BY_CODE', () => {
    it('contains non-empty lower-case, diacritic-free, hyphen-free city names keyed by code', () => {
      const codes = Object.keys(NON_US_CITY_BY_CODE);
      expect(codes).toEqual(['IN', 'DE', 'IL', 'CO', 'GEORGIA', 'CA']);

      for (const code of codes) {
        const entry = NON_US_CITY_BY_CODE[code];
        expect(entry.cities.size).toBeGreaterThan(0);
        for (const city of entry.cities) {
          expect(city).toBe(foldCityName(city));
          expect(city).not.toContain('-');
        }
      }
    });

    it('resolves known foreign (city, code) pairs while preserving US state homonyms', () => {
      expect(foreignCountryForCity('Bengaluru', 'IN')).toBe('IN');
      expect(foreignCountryForCity('Hamburg', 'DE')).toBe('DE');
      expect(foreignCountryForCity('Hamburg', 'PA')).toBeNull();
      expect(foreignCountryForCity('Bogotá', 'CO')).toBe('CO');
      expect(foreignCountryForCity('Tbilisi', 'Georgia')).toBe('GE');
      expect(foreignCountryForCity('Toronto', 'CA')).toBe('CA');
      expect(foreignCountryForCity('San Francisco', 'CA')).toBeNull();
      expect(foreignCountryForCity(undefined, 'IN')).toBeNull();
    });
  });

  describe('Audit v2 sections', () => {
    it('builds suspect-by-code, known-non-US-city, foreign-dominant, and remote-mismatch breakdowns', () => {
      const rows: LocationGroupRow[] = [
        { country: 'US', isRemote: false, workplaceType: 'OnSite', source: 'GREENHOUSE', location: 'Tel Aviv, IL', n: 5 },
        { country: 'US', isRemote: false, workplaceType: 'OnSite', source: 'ASHBY', location: 'Munich, DE', n: 4 },
        { country: 'US', isRemote: false, workplaceType: 'OnSite', source: 'LEVER', location: 'Bogotá, CO', n: 3 },
        { country: 'US', isRemote: false, workplaceType: 'OnSite', source: 'ASHBY', location: 'Tbilisi, Georgia', n: 2 },
        { country: 'US', isRemote: false, workplaceType: 'OnSite', source: 'ASHBY', location: 'Hamburg, DE', n: 2 },
        { country: 'US', isRemote: false, workplaceType: 'OnSite', source: 'ASHBY', location: 'Hamburg, PA', n: 4 },
        { country: 'US', isRemote: false, workplaceType: 'OnSite', source: 'ASHBY', location: 'Chicago, IL 60601', n: 9 },
        { country: 'US', isRemote: false, workplaceType: 'OnSite', source: 'ASHBY', location: 'Evanston, IL', n: 1 },
        { country: 'US', isRemote: false, workplaceType: 'Remote', source: 'GREENHOUSE', location: 'Anywhere | EMEA', n: 6 },
        { country: null, isRemote: true, workplaceType: null, source: 'LEVER', location: null, n: 3 },
      ];

      const report = summarizeLocationGroups(rows);

      expect(report.suspectUsByCode).toEqual([
        { code: 'DE', count: 6, distinctLocations: 2 },
        { code: 'IL', count: 6, distinctLocations: 2 },
        { code: 'PA', count: 4, distinctLocations: 1 },
        { code: 'CO', count: 3, distinctLocations: 1 },
        { code: 'Georgia', count: 2, distinctLocations: 1 },
      ]);

      expect(report.suspectUsKnownNonUsCity).toEqual({
        total: 16,
        top: [
          { location: 'Tel Aviv, IL', source: 'GREENHOUSE', count: 5 },
          { location: 'Munich, DE', source: 'ASHBY', count: 4 },
          { location: 'Bogotá, CO', source: 'LEVER', count: 3 },
          { location: 'Hamburg, DE', source: 'ASHBY', count: 2 },
          { location: 'Tbilisi, Georgia', source: 'ASHBY', count: 2 },
        ],
      });
      expect(report.suspectUsKnownNonUsCity.top.some((r) => r.location === 'Hamburg, PA')).toBe(false);

      const ilSection = report.suspectUsForeignDominant.find((s) => s.code === 'IL');
      const deSection = report.suspectUsForeignDominant.find((s) => s.code === 'DE');
      const gaSection = report.suspectUsForeignDominant.find((s) => s.code === 'Georgia');
      expect(ilSection?.rows).toEqual([
        { location: 'Tel Aviv, IL', count: 5 },
        { location: 'Evanston, IL', count: 1 },
      ]);
      expect(deSection?.rows).toEqual([
        { location: 'Munich, DE', count: 4 },
        { location: 'Hamburg, DE', count: 2 },
      ]);
      expect(gaSection?.rows).toEqual([{ location: 'Tbilisi, Georgia', count: 2 }]);
      expect(report.suspectUsForeignDominant.map((s) => s.code)).toEqual(['CO', 'DE', 'IL', 'IN', 'Georgia']);

      expect(report.remoteFlagMismatchBySource).toEqual([
        { source: 'GREENHOUSE', isRemote: false, workplaceType: 'Remote', count: 6 },
        { source: 'LEVER', isRemote: true, workplaceType: null, count: 3 },
      ]);

      expect(report.remoteFlagMismatchLocations).toEqual([
        { location: 'Anywhere | EMEA', source: 'GREENHOUSE', workplaceType: 'Remote', count: 6 },
        { location: '(null)', source: 'LEVER', workplaceType: null, count: 3 },
      ]);

      const md = formatLocationAudit(report);
      for (const heading of [
        '### Location audit',
        '#### By country (top 25 + null)',
        '#### Null country by source',
        '#### Top null-country locations',
        '#### Suspect US (ambiguous state/country token, no US text or ZIP)',
        '#### Remote flag vs workplaceType mismatch',
        '#### Suspect US by code',
        '#### Suspect US with a known non-US city',
        'Total jobs: 16',
        '#### Suspect US, foreign-dominant codes',
        '##### IL',
        '##### DE',
        '##### Georgia',
        '#### Remote mismatch by source',
        '#### Remote mismatch locations',
      ]) {
        expect(md).toContain(heading);
      }
      expect(md).not.toContain('Chicago, IL 60601');
      expect(md).not.toMatch(/http/i);
    });

    it('caps topNullCountryLocations at 120 and foreign-dominant sections at 150 with an omitted count row', () => {
      const rows: LocationGroupRow[] = [
        ...Array.from({ length: 130 }, (_, idx) => ({
          country: null,
          isRemote: false,
          workplaceType: 'OnSite',
          source: 'ASHBY',
          location: `NullCity-${String(idx).padStart(3, '0')}`,
          n: 200 - idx,
        })),
        ...Array.from({ length: 160 }, (_, idx) => ({
          country: 'US',
          isRemote: false,
          workplaceType: 'OnSite',
          source: 'ASHBY',
          location: `Town-${String(idx).padStart(3, '0')}, CO`,
          n: 300 - idx,
        })),
      ];

      const report = summarizeLocationGroups(rows);
      expect(report.topNullCountryLocations).toHaveLength(120);

      const coSection = report.suspectUsForeignDominant.find((s) => s.code === 'CO');
      expect(coSection?.rows).toHaveLength(150);
      expect(coSection?.omitted).toBe(10);

      const md = formatLocationAudit(report);
      expect(md).toContain('| … 10 more | |');
      expect(md).not.toMatch(/http/i);
    });
  });
});
