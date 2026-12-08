/**
 * @file PlaceDiff.ts
 * @summary Read-only dry run for place-parser changes: recomputes each active job's place the way its ATS client does and reports stored vs recomputed country pairs (FP3)
 * @tags audit, location, place, read-only, FP3
 */

import { Prisma, PrismaClient } from '@prisma/client';
import { toIsoCountry } from '../lib/Country';
import { sanitizeText } from '../lib/Sanitizer';
import { GreenhouseOffice, parseGreenhouseOfficePostal } from '../lib/ats/GreenhouseClient';
import { resolveJobPlace, secondaryTexts } from '../lib/ats/place';

export interface PlaceDiffRow {
  id: string;
  source: string;
  country: string | null;
  region: string | null;
  city: string | null;
  locationName: string | null;
  /** only the place inputs: location, secondaryLocations, address.postalAddress, offices, country */
  placeMeta: unknown;
}

export interface RecomputedPlace {
  country: string | null;
  region: string | null;
  city: string | null;
}

export interface PlaceDiffReport {
  scanned: number;
  countryChanged: number;
  regionOrCityChanged: number;
  pairs: Array<{ from: string; to: string; count: number; examples: string[] }>;
}

type SecondaryList = ReadonlyArray<{ location?: string | null } | string | null | undefined>;

/**
 * @summary Narrows an unknown JSON value to a plain object (arrays and null become {})
 * @tags helper, FP3
 */
function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * @summary Recomputes a stored job's place with the same inputs its client uses: Ashby = location + secondaryLocations + raw postalAddress; Greenhouse = location + secondaryLocations + offices; Lever = location + secondaryLocations + explicit country
 * @tags place, audit, FP3
 */
export function recomputeStoredPlace(row: PlaceDiffRow): RecomputedPlace {
  const meta = record(row.placeMeta);
  const secondary = (Array.isArray(meta.secondaryLocations) ? meta.secondaryLocations : []) as SecondaryList;
  const source = row.source.toUpperCase();

  if (source === 'GREENHOUSE') {
    const offices = (Array.isArray(meta.offices) ? meta.offices : []) as GreenhouseOffice[];
    const p = parseGreenhouseOfficePostal(offices, row.locationName, secondary as ReadonlyArray<{ location?: string | null } | string>);
    return { country: p.country, region: p.region, city: p.city };
  }

  if (source === 'LEVER') {
    const explicitCountry = typeof meta.country === 'string' ? toIsoCountry(meta.country) : null;
    const p = resolveJobPlace({ primary: row.locationName, secondary: secondaryTexts(secondary), explicitCountry });
    return { country: p.country, region: p.region, city: p.city };
  }

  const primary = typeof meta.location === 'string' ? sanitizeText(meta.location) : row.locationName;
  const postal = record(record(meta.address).postalAddress);
  const structuredCountry = toIsoCountry(typeof postal.addressCountry === 'string' ? postal.addressCountry : null);
  const p = resolveJobPlace({
    primary,
    secondary: secondaryTexts(secondary),
    structured: structuredCountry
      ? {
          country: structuredCountry,
          region: typeof postal.addressRegion === 'string' ? sanitizeText(postal.addressRegion) : null,
          city: typeof postal.addressLocality === 'string' ? sanitizeText(postal.addressLocality) : null,
        }
      : null,
  });
  return { country: p.country, region: p.region, city: p.city };
}

/**
 * @summary Accumulates stored vs recomputed places into counts by "old country -> new country" with up to `maxExamples` location texts per pair
 * @tags place, audit, FP3
 */
export function summarizePlaceDiff(rows: PlaceDiffRow[], maxExamples = 20, into?: PlaceDiffReport): PlaceDiffReport {
  const report: PlaceDiffReport = into ?? { scanned: 0, countryChanged: 0, regionOrCityChanged: 0, pairs: [] };
  const byKey = new Map(report.pairs.map((p) => [`${p.from}\u0000${p.to}`, p]));
  for (const row of rows) {
    report.scanned += 1;
    const next = recomputeStoredPlace(row);
    if (next.country !== row.country) {
      report.countryChanged += 1;
      const from = row.country ?? '(none)';
      const to = next.country ?? '(none)';
      const key = `${from}\u0000${to}`;
      let pair = byKey.get(key);
      if (!pair) {
        pair = { from, to, count: 0, examples: [] };
        byKey.set(key, pair);
        report.pairs.push(pair);
      }
      pair.count += 1;
      const example = `[${row.source.toLowerCase()}] ${row.locationName ?? '(no location)'}`;
      if (pair.examples.length < maxExamples && !pair.examples.includes(example)) {
        pair.examples.push(example);
      }
    } else if (next.region !== row.region || next.city !== row.city) {
      report.regionOrCityChanged += 1;
    }
  }
  report.pairs.sort((a, b) => b.count - a.count);
  return report;
}

/**
 * @summary Keyset-reads active jobs (place columns and place inputs only, never descriptions) and summarizes the diff; read-only
 * @tags place, audit, sql, read-only, FP3
 */
export async function fetchPlaceDiff(
  prisma: PrismaClient,
  opts: { maxRows: number | null; batchSize?: number }
): Promise<PlaceDiffReport> {
  const batchSize = opts.batchSize ?? 2000;
  let report: PlaceDiffReport = { scanned: 0, countryChanged: 0, regionOrCityChanged: 0, pairs: [] };
  let afterId = '';
  for (;;) {
    const limit = opts.maxRows === null ? batchSize : Math.min(batchSize, opts.maxRows - report.scanned);
    if (limit <= 0) break;
    const rows = await prisma.$queryRaw<PlaceDiffRow[]>(Prisma.sql`
      SELECT j."id", j."source"::text AS "source", j."country", j."region", j."city",
             l."name" AS "locationName",
             jsonb_build_object(
               'location', j."metadata"->'location',
               'secondaryLocations', j."metadata"->'secondaryLocations',
               'address', j."metadata"->'address',
               'offices', j."metadata"->'offices',
               'country', j."metadata"->'country'
             ) AS "placeMeta"
      FROM "Job" j
      LEFT JOIN "Location" l ON l."id" = j."locationId"
      WHERE j."active" = true AND j."id" > ${afterId}
      ORDER BY j."id" ASC
      LIMIT ${limit}
    `);
    if (rows.length === 0) break;
    report = summarizePlaceDiff(rows, 20, report);
    afterId = rows[rows.length - 1].id;
  }
  return report;
}

/**
 * @summary Formats the place diff as Markdown: totals, then each country pair with its count and example location texts
 * @tags place, audit, FP3
 */
export function formatPlaceDiff(report: PlaceDiffReport): string {
  const lines = [
    '### Place diff (stored vs current parser, read-only)',
    `Scanned active jobs: ${report.scanned}. Country would change: ${report.countryChanged}. Only region/city would change: ${report.regionOrCityChanged}.`,
    '',
  ];
  for (const pair of report.pairs) {
    lines.push(`#### ${pair.from} -> ${pair.to}: ${pair.count}`);
    for (const ex of pair.examples) {
      lines.push(`- ${ex.replace(/\|/g, '\\|')}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
