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
});
