/**
 * @file Read-Only Location & Country Audit Summarizer
 * @summary Aggregates active, listed job location/country groupings into structured audit metrics and Markdown tables
 * @tags Location, Country, Audit, ReadOnly
 */

import { PrismaClient } from '@prisma/client';
import { toIsoCountry } from '../lib/Country';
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
}

export const AMBIGUOUS_STATE_CODES: ReadonlySet<string> = new Set(
  Array.from(US_STATE_CODE_SET).filter((code) => toIsoCountry(code) === code),
);

const US_ZIP_REGEX = /\b\d{5}(?:-\d{4})?\b/;
const GEORGIA_NAME_REGEX = /^georgia$/i;

/**
 * @summary Checks whether a grouped row looks like a non-US location misclassified as US due to an ambiguous suffix
 */
function isSuspectUsRow(row: LocationGroupRow): boolean {
  if (row.country !== 'US' || row.location === null) return false;
  const trimmed = row.location.trim();
  if (trimmed.length === 0) return false;
  if (US_TEXT_REGEX.test(trimmed) || US_ZIP_REGEX.test(trimmed)) return false;

  const segments = trimmed.split(',');
  const lastPart = segments[segments.length - 1].trim();
  return AMBIGUOUS_STATE_CODES.has(lastPart) || GEORGIA_NAME_REGEX.test(lastPart);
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
  const mismatchMap = new Map<string, { isRemote: boolean; workplaceType: string | null; count: number }>();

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

    if (isSuspectUsRow(row) && row.location !== null) {
      suspectUsTotal += count;
      suspectLocationCounts.set(row.location, (suspectLocationCounts.get(row.location) ?? 0) + count);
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
    .slice(0, 40);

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
