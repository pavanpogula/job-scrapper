/**
 * @file Read-Only Location & Country Audit Summarizer
 * @summary Aggregates active, listed job location/country groupings into structured audit metrics and Markdown tables
 * @tags Location, Country, Audit, ReadOnly
 */

import { PrismaClient } from '@prisma/client';
import { toIsoCountry } from '../lib/Country';
import { NON_US_CITY_SEED } from '../lib/ats/nonUsCities';
import { US_STATE_CODE_SET, US_TEXT_REGEX } from '../lib/ats/place';

export interface LocationGroupRow {
  country: string | null;
  isRemote: boolean;
  workplaceType: string | null;
  source: string;
  location: string | null;
  n: number;
}

export interface LocationAuditReport {
  totalActiveListed: number;
  usCount: number;
  nullCountryCount: number;
  remoteNoCountry: number;
  byCountry: Array<{ country: string | null; count: number }>;
  noCountryBySource: Array<{ source: string; count: number }>;
  topNullCountryLocations: Array<{ location: string; source: string; isRemote: boolean; count: number }>;
  suspectUs: {
    total: number;
    top: Array<{ location: string; count: number }>;
  };
  remoteFlagMismatch: Array<{ isRemote: boolean; workplaceType: string | null; count: number }>;
  suspectUsByCode: Array<{ code: string; count: number; distinctLocations: number }>;
  suspectUsKnownNonUsCity: {
    total: number;
    top: Array<{ location: string; source: string; count: number }>;
  };
  suspectUsForeignDominant: Array<{
    code: string;
    rows: Array<{ location: string; count: number }>;
    omitted: number;
  }>;
  remoteFlagMismatchBySource: Array<{
    source: string;
    isRemote: boolean;
    workplaceType: string | null;
    count: number;
  }>;
  remoteFlagMismatchLocations: Array<{
    location: string;
    source: string;
    workplaceType: string | null;
    count: number;
  }>;
}

export const AMBIGUOUS_STATE_CODES: ReadonlySet<string> = new Set(
  Array.from(US_STATE_CODE_SET).filter((code) => toIsoCountry(code) === code),
);

const US_ZIP_REGEX = /\b\d{5}(?:-\d{4})?\b/;
const GEORGIA_NAME_REGEX = /^georgia$/i;
const FOREIGN_DOMINANT_CODES = ['CO', 'DE', 'IL', 'IN', 'Georgia'] as const;
const FOREIGN_DOMINANT_CAP = 150;

/**
 * @summary Returns the trailing ambiguous US state code (or 'Georgia') for suspect US rows, or null otherwise
 */
function getSuspectUsCode(row: LocationGroupRow): string | null {
  if (row.country !== 'US' || row.location === null) return null;
  const trimmed = row.location.trim();
  if (trimmed.length === 0) return null;
  if (US_TEXT_REGEX.test(trimmed) || US_ZIP_REGEX.test(trimmed)) return null;

  const segments = trimmed.split(',');
  const lastPart = segments[segments.length - 1].trim();
  if (AMBIGUOUS_STATE_CODES.has(lastPart)) return lastPart;
  if (GEORGIA_NAME_REGEX.test(lastPart)) return 'Georgia';
  return null;
}

/**
 * @summary Normalizes the city portion before the last comma to lower-case, diacritic-free text for deny-list lookup
 */
function normalizeCityPart(location: string): string {
  const commaIdx = location.lastIndexOf(',');
  if (commaIdx === -1) return '';
  return location
    .slice(0, commaIdx)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\./g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @summary Summarizes grouped active listed job rows into structured country, null-country, suspect-US, and remote-mismatch audit metrics
 */
export function summarizeLocationGroups(rows: LocationGroupRow[]): LocationAuditReport {
  let totalActiveListed = 0;
  let usCount = 0;
  let nullCountryCount = 0;
  let remoteNoCountry = 0;
  let suspectUsTotal = 0;

  const countryCounts = new Map<string, number>();
  const noCountrySourceCounts = new Map<string, number>();
  const nullLocationMap = new Map<string, { location: string; source: string; isRemote: boolean; count: number }>();
  const suspectLocationCounts = new Map<string, number>();
  const suspectCodeCounts = new Map<string, { count: number; locations: Map<string, number> }>();
  let suspectKnownNonUsTotal = 0;
  const suspectKnownNonUsMap = new Map<string, { location: string; source: string; count: number }>();
  const mismatchMap = new Map<string, { isRemote: boolean; workplaceType: string | null; count: number }>();
  const mismatchBySourceMap = new Map<
    string,
    { source: string; isRemote: boolean; workplaceType: string | null; count: number }
  >();
  const mismatchLocationMap = new Map<
    string,
    { location: string; source: string; workplaceType: string | null; count: number }
  >();

  for (const row of rows) {
    const count = Number(row.n);
    totalActiveListed += count;

    if (row.country === 'US') {
      usCount += count;
    }

    if (row.country === null) {
      nullCountryCount += count;
      if (row.isRemote || row.workplaceType === 'Remote') {
        remoteNoCountry += count;
      }

      noCountrySourceCounts.set(row.source, (noCountrySourceCounts.get(row.source) ?? 0) + count);

      const locLabel = row.location ?? '(null)';
      const locKey = `${locLabel}\u0000${row.source}\u0000${row.isRemote ? '1' : '0'}`;
      const existingLoc = nullLocationMap.get(locKey);
      if (existingLoc) {
        existingLoc.count += count;
      } else {
        nullLocationMap.set(locKey, { location: locLabel, source: row.source, isRemote: row.isRemote, count });
      }
    } else {
      countryCounts.set(row.country, (countryCounts.get(row.country) ?? 0) + count);
    }

    const suspectCode = getSuspectUsCode(row);
    if (suspectCode !== null && row.location !== null) {
      suspectUsTotal += count;
      suspectLocationCounts.set(row.location, (suspectLocationCounts.get(row.location) ?? 0) + count);

      const codeEntry = suspectCodeCounts.get(suspectCode) ?? {
        count: 0,
        locations: new Map<string, number>(),
      };
      codeEntry.count += count;
      codeEntry.locations.set(row.location, (codeEntry.locations.get(row.location) ?? 0) + count);
      suspectCodeCounts.set(suspectCode, codeEntry);

      const cityKey = normalizeCityPart(row.location);
      if (cityKey && NON_US_CITY_SEED.has(cityKey)) {
        suspectKnownNonUsTotal += count;
        const knownKey = `${row.location}\u0000${row.source}`;
        const existingKnown = suspectKnownNonUsMap.get(knownKey);
        if (existingKnown) {
          existingKnown.count += count;
        } else {
          suspectKnownNonUsMap.set(knownKey, { location: row.location, source: row.source, count });
        }
      }
    }

    const isMismatch =
      (row.isRemote && row.workplaceType !== 'Remote') ||
      (!row.isRemote && row.workplaceType === 'Remote');
    if (isMismatch) {
      const mismatchKey = `${row.isRemote ? '1' : '0'}\u0000${row.workplaceType ?? '__NULL__'}`;
      const existingMismatch = mismatchMap.get(mismatchKey);
      if (existingMismatch) {
        existingMismatch.count += count;
      } else {
        mismatchMap.set(mismatchKey, { isRemote: row.isRemote, workplaceType: row.workplaceType, count });
      }

      const sourceKey = `${row.source}\u0000${mismatchKey}`;
      const existingBySource = mismatchBySourceMap.get(sourceKey);
      if (existingBySource) {
        existingBySource.count += count;
      } else {
        mismatchBySourceMap.set(sourceKey, {
          source: row.source,
          isRemote: row.isRemote,
          workplaceType: row.workplaceType,
          count,
        });
      }

      const mismatchLocLabel = row.location ?? '(null)';
      const mismatchLocKey = `${mismatchLocLabel}\u0000${row.source}\u0000${row.workplaceType ?? '__NULL__'}`;
      const existingMismatchLoc = mismatchLocationMap.get(mismatchLocKey);
      if (existingMismatchLoc) {
        existingMismatchLoc.count += count;
      } else {
        mismatchLocationMap.set(mismatchLocKey, {
          location: mismatchLocLabel,
          source: row.source,
          workplaceType: row.workplaceType,
          count,
        });
      }
    }
  }

  const topNonNullCountries = Array.from(countryCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 25)
    .map(([country, count]) => ({ country, count }));

  const byCountry: Array<{ country: string | null; count: number }> = [
    ...topNonNullCountries,
    { country: null, count: nullCountryCount },
  ];

  const noCountryBySource = Array.from(noCountrySourceCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([source, count]) => ({ source, count }));

  const topNullCountryLocations = Array.from(nullLocationMap.values())
    .sort(
      (a, b) =>
        b.count - a.count ||
        a.location.localeCompare(b.location) ||
        a.source.localeCompare(b.source) ||
        Number(a.isRemote) - Number(b.isRemote),
    )
    .slice(0, 120);

  const suspectUsTop = Array.from(suspectLocationCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 30)
    .map(([location, count]) => ({ location, count }));

  const remoteFlagMismatch = Array.from(mismatchMap.values()).sort(
    (a, b) =>
      b.count - a.count ||
      (a.workplaceType ?? '\uffff').localeCompare(b.workplaceType ?? '\uffff') ||
      Number(a.isRemote) - Number(b.isRemote),
  );

  const suspectUsByCode = Array.from(suspectCodeCounts.entries())
    .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .map(([code, entry]) => ({
      code,
      count: entry.count,
      distinctLocations: entry.locations.size,
    }));

  const suspectUsKnownNonUsTop = Array.from(suspectKnownNonUsMap.values())
    .sort((a, b) => b.count - a.count || a.location.localeCompare(b.location) || a.source.localeCompare(b.source))
    .slice(0, 60);

  const suspectUsForeignDominant = FOREIGN_DOMINANT_CODES.map((code) => {
    const entry = suspectCodeCounts.get(code);
    if (!entry) {
      return { code, rows: [], omitted: 0 };
    }
    const sorted = Array.from(entry.locations.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([location, count]) => ({ location, count }));
    return {
      code,
      rows: sorted.slice(0, FOREIGN_DOMINANT_CAP),
      omitted: Math.max(0, sorted.length - FOREIGN_DOMINANT_CAP),
    };
  });

  const remoteFlagMismatchBySource = Array.from(mismatchBySourceMap.values()).sort(
    (a, b) =>
      b.count - a.count ||
      a.source.localeCompare(b.source) ||
      (a.workplaceType ?? '\uffff').localeCompare(b.workplaceType ?? '\uffff') ||
      Number(a.isRemote) - Number(b.isRemote),
  );

  const remoteFlagMismatchLocations = Array.from(mismatchLocationMap.values())
    .sort(
      (a, b) =>
        b.count - a.count ||
        a.location.localeCompare(b.location) ||
        a.source.localeCompare(b.source) ||
        (a.workplaceType ?? '\uffff').localeCompare(b.workplaceType ?? '\uffff'),
    )
    .slice(0, 40);

  return {
    totalActiveListed,
    usCount,
    nullCountryCount,
    remoteNoCountry,
    byCountry,
    noCountryBySource,
    topNullCountryLocations,
    suspectUs: {
      total: suspectUsTotal,
      top: suspectUsTop,
    },
    remoteFlagMismatch,
    suspectUsByCode,
    suspectUsKnownNonUsCity: {
      total: suspectKnownNonUsTotal,
      top: suspectUsKnownNonUsTop,
    },
    suspectUsForeignDominant,
    remoteFlagMismatchBySource,
    remoteFlagMismatchLocations,
  };
}

/**
 * @summary Escapes pipe characters and collapses newlines for safe GFM Markdown table cells
 */
function escapeCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/**
 * @summary Formats a percentage share of totalActiveListed without dividing by zero
 */
function formatShare(part: number, total: number): string {
  if (total === 0) return '0.0%';
  return `${((part / total) * 100).toFixed(1)}%`;
}

/**
 * @summary Formats a LocationAuditReport as aggregate-only Markdown tables for stdout and GitHub step summaries
 */
export function formatLocationAudit(report: LocationAuditReport): string {
  const lines: string[] = [
    '### Location audit',
    '',
    '| Metric | Count | Share |',
    '| --- | ---: | ---: |',
    `| Active listed jobs | ${report.totalActiveListed} | 100.0% |`,
    `| Country = US | ${report.usCount} | ${formatShare(report.usCount, report.totalActiveListed)} |`,
    `| Country = null | ${report.nullCountryCount} | ${formatShare(report.nullCountryCount, report.totalActiveListed)} |`,
    `| Remote with null country | ${report.remoteNoCountry} | ${formatShare(report.remoteNoCountry, report.totalActiveListed)} |`,
    `| Suspect US | ${report.suspectUs.total} | ${formatShare(report.suspectUs.total, report.totalActiveListed)} |`,
    '',
    '#### By country (top 25 + null)',
    '',
    '| Country | Jobs |',
    '| --- | ---: |',
    ...report.byCountry.map((row) => `| ${row.country === null ? '(null)' : escapeCell(row.country)} | ${row.count} |`),
    '',
    '#### Null country by source',
    '',
    '| Source | Jobs |',
    '| --- | ---: |',
    ...(report.noCountryBySource.length > 0
      ? report.noCountryBySource.map((row) => `| ${escapeCell(row.source)} | ${row.count} |`)
      : ['| (none) | 0 |']),
    '',
    '#### Top null-country locations',
    '',
    '| Location | Source | isRemote | Jobs |',
    '| --- | --- | --- | ---: |',
    ...(report.topNullCountryLocations.length > 0
      ? report.topNullCountryLocations.map(
          (row) => `| ${escapeCell(row.location)} | ${escapeCell(row.source)} | ${row.isRemote} | ${row.count} |`,
        )
      : ['| (none) | - | - | 0 |']),
    '',
    '#### Suspect US (ambiguous state/country token, no US text or ZIP)',
    '',
    '| Location | Jobs |',
    '| --- | ---: |',
    ...(report.suspectUs.top.length > 0
      ? report.suspectUs.top.map((row) => `| ${escapeCell(row.location)} | ${row.count} |`)
      : ['| (none) | 0 |']),
    '',
    '#### Remote flag vs workplaceType mismatch',
    '',
    '| isRemote | workplaceType | Jobs |',
    '| --- | --- | ---: |',
    ...(report.remoteFlagMismatch.length > 0
      ? report.remoteFlagMismatch.map(
          (row) => `| ${row.isRemote} | ${row.workplaceType === null ? '(null)' : escapeCell(row.workplaceType)} | ${row.count} |`,
        )
      : ['| (none) | - | 0 |']),
    '',
    '#### Suspect US by code',
    '',
    '| Code | Jobs | Distinct locations |',
    '| --- | ---: | ---: |',
    ...(report.suspectUsByCode.length > 0
      ? report.suspectUsByCode.map((row) => `| ${escapeCell(row.code)} | ${row.count} | ${row.distinctLocations} |`)
      : ['| (none) | 0 | 0 |']),
    '',
    '#### Suspect US with a known non-US city',
    '',
    `Total jobs: ${report.suspectUsKnownNonUsCity.total}`,
    '',
    '| Location | Source | Jobs |',
    '| --- | --- | ---: |',
    ...(report.suspectUsKnownNonUsCity.top.length > 0
      ? report.suspectUsKnownNonUsCity.top.map(
          (row) => `| ${escapeCell(row.location)} | ${escapeCell(row.source)} | ${row.count} |`,
        )
      : ['| (none) | - | 0 |']),
    '',
    '#### Suspect US, foreign-dominant codes',
    ...report.suspectUsForeignDominant.flatMap((section) => [
      '',
      `##### ${section.code}`,
      '',
      '| Location | Jobs |',
      '| --- | ---: |',
      ...(section.rows.length > 0
        ? [
            ...section.rows.map((row) => `| ${escapeCell(row.location)} | ${row.count} |`),
            ...(section.omitted > 0 ? [`| … ${section.omitted} more | |`] : []),
          ]
        : ['| (none) | 0 |']),
    ]),
    '',
    '#### Remote mismatch by source',
    '',
    '| Source | isRemote | workplaceType | Jobs |',
    '| --- | --- | --- | ---: |',
    ...(report.remoteFlagMismatchBySource.length > 0
      ? report.remoteFlagMismatchBySource.map(
          (row) =>
            `| ${escapeCell(row.source)} | ${row.isRemote} | ${row.workplaceType === null ? '(null)' : escapeCell(row.workplaceType)} | ${row.count} |`,
        )
      : ['| (none) | - | - | 0 |']),
    '',
    '#### Remote mismatch locations',
    '',
    '| Location | Source | workplaceType | Jobs |',
    '| --- | --- | --- | ---: |',
    ...(report.remoteFlagMismatchLocations.length > 0
      ? report.remoteFlagMismatchLocations.map(
          (row) =>
            `| ${escapeCell(row.location)} | ${escapeCell(row.source)} | ${row.workplaceType === null ? '(null)' : escapeCell(row.workplaceType)} | ${row.count} |`,
        )
      : ['| (none) | - | - | 0 |']),
  ];

  return lines.join('\n');
}

/**
 * @summary Queries grouped active listed job location/country counts using a strictly read-only aggregate SQL query
 */
export async function fetchLocationGroups(prisma: PrismaClient): Promise<LocationGroupRow[]> {
  return prisma.$queryRaw<LocationGroupRow[]>`
    SELECT j."country", j."isRemote", j."workplaceType", j."source"::text AS "source", l."name" AS "location", count(*)::int AS "n"
    FROM "Job" j LEFT JOIN "Location" l ON l."id" = j."locationId"
    WHERE j."active" = true AND j."isListed" = true
    GROUP BY 1, 2, 3, 4, 5
  `;
}
