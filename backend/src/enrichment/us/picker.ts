/**
 * @file US-eligibility job picker
 * @summary Keyset-paginated SQL picker and count helper for active, listed, null-country jobs needing US-eligibility classification (L4)
 * @tags enrichment, us-eligibility, picker, prisma, sql, L4
 */

import { Prisma, PrismaClient } from '@prisma/client';
import { getDescriptionText, usInputHash } from '../text';

export interface UsPickedJob {
  id: string;
  title: string;
  descHash: string;
  workplaceType: string | null;
  locationName: string | null;
  descriptionPlain: string;
  /** usInputHash of the current title + location name + description (BF-032); absent in older callers */
  inputHash?: string;
  /** stored usInputHash (BF-032) */
  storedInputHash?: string | null;
  /** stored usSource (BF-032) */
  storedSource?: string | null;
}

interface UsPickedRow {
  id: string;
  title: string;
  contentHash: string;
  workplaceType: string | null;
  locationName: string | null;
  usSource: string | null;
  usInputHash: string | null;
  metadata: unknown;
}

interface CountRow {
  n: number;
}

/**
 * @summary Shared SQL WHERE predicate for active, listed, null-country jobs whose usDescHash differs from contentHash
 */
function pickableUsWhere(): Prisma.Sql {
  return Prisma.sql`
    j."active" = true
    AND j."isListed" = true
    AND j."country" IS NULL
    AND j."usDescHash" IS DISTINCT FROM j."contentHash"
  `;
}

/**
 * @summary Keyset-picks a batch of null-country jobs needing US-eligibility classification, joining Location for locationName
 */
export async function pickJobsForUs(
  prisma: PrismaClient,
  opts: { limit: number; afterId?: string }
): Promise<UsPickedJob[]> {
  const afterId = opts.afterId ?? '';
  const whereClause = pickableUsWhere();

  const rows = await prisma.$queryRaw<UsPickedRow[]>`
    SELECT j."id",
           j."title",
           j."contentHash",
           j."workplaceType",
           j."usSource",
           j."usInputHash",
           l."name" AS "locationName",
           CASE WHEN COALESCE(btrim(j."metadata"->>'descriptionPlain'), '') <> ''
                THEN jsonb_build_object('descriptionPlain', j."metadata"->'descriptionPlain')
                ELSE jsonb_build_object('descriptionHtml',  j."metadata"->'descriptionHtml')
           END AS "metadata"
    FROM "Job" j
    LEFT JOIN "Location" l ON l."id" = j."locationId"
    WHERE j."id" > ${afterId} AND ${whereClause}
    ORDER BY j."id" ASC
    LIMIT ${opts.limit}
  `;

  return rows.map((row) => {
    const descriptionPlain = getDescriptionText(row.metadata);
    return {
      id: row.id,
      title: row.title,
      descHash: row.contentHash,
      workplaceType: row.workplaceType,
      locationName: row.locationName,
      descriptionPlain,
      inputHash: usInputHash(row.title, row.locationName, row.workplaceType, descriptionPlain),
      storedInputHash: row.usInputHash,
      storedSource: row.usSource,
    };
  });
}

/**
 * @summary Counts all active, listed, null-country jobs currently pending US-eligibility enrichment
 */
export async function countPendingUs(prisma: PrismaClient): Promise<number> {
  const whereClause = pickableUsWhere();
  const rows = await prisma.$queryRaw<CountRow[]>`
    SELECT COUNT(*)::int AS "n" FROM "Job" j WHERE ${whereClause}
  `;
  return rows[0]?.n ?? 0;
}
