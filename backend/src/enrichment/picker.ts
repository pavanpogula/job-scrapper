/**
 * @file Enrichment Job Picker
 * @summary Keyset-paginated SQL picker and count helper with contentHash change detection (BF-027)
 * @tags enrichment, picker, prisma, sql, job-attributes, BF-027
 */

import { Prisma, PrismaClient } from '@prisma/client';
import { attrsInputHash, getDescriptionText } from './text';
import { ATTRS_MODEL_VERSION, ATTRS_RULES_VERSION } from './version';
import type { PickedJob, StoredAttrs } from './step';
import type { AttrsConfidence, AttrsSource, JobAttributes } from './types';

export type { PickedJob } from './step';

interface PickedRow {
  id: string;
  title: string;
  contentHash: string;
  attrsConfidence: string | null;
  attrsVersion: number | null;
  attrsModelVersion: number | null;
  attrsSource: string | null;
  attrsInputHash: string | null;
  experienceMinYears: number | null;
  clearanceRequired: boolean | null;
  attrsEvidence: unknown;
  metadata: unknown;
}

interface CountRow {
  n: number;
}

/**
 * @summary Builds the shared SQL WHERE fragment for pickable active jobs inside function scope
 */
function pickableWhere(modelEnabled: boolean): Prisma.Sql {
  return Prisma.sql`
    j."active" = true
    AND (
      j."attrsVersion" IS NULL
      OR j."attrsVersion" < ${ATTRS_RULES_VERSION}
      OR j."attrsDescHash" IS DISTINCT FROM j."contentHash"
      OR (${modelEnabled}::boolean
          AND j."attrsConfidence" = 'low'
          AND (j."attrsModelVersion" IS NULL OR j."attrsModelVersion" < ${ATTRS_MODEL_VERSION}))
    )
  `;
}

/**
 * @summary Normalizes database attrsConfidence values to the AttrsConfidence union or null
 */
function toAttrsConfidence(raw: string | null): AttrsConfidence | null {
  if (raw === 'high' || raw === 'low') {
    return raw;
  }
  return null;
}

/**
 * @summary Maps the stored attribute columns of a picked row (BF-032)
 * @tags enrichment, picker, BF-032
 */
function toStoredAttrs(row: PickedRow): StoredAttrs {
  const source: AttrsSource | null =
    row.attrsSource === 'rules' || row.attrsSource === 'model' ? row.attrsSource : null;
  const evidence: JobAttributes['evidence'] = {};
  if (typeof row.attrsEvidence === 'object' && row.attrsEvidence !== null) {
    const raw = row.attrsEvidence as Record<string, unknown>;
    if (typeof raw.years === 'string') evidence.years = raw.years;
    if (typeof raw.clearance === 'string') evidence.clearance = raw.clearance;
  }
  return {
    inputHash: row.attrsInputHash,
    version: row.attrsVersion,
    modelVersion: row.attrsModelVersion,
    source,
    experienceMinYears: row.experienceMinYears,
    clearanceRequired: row.clearanceRequired === true,
    evidence,
  };
}

/**
 * @summary Keyset-picks a batch of active jobs needing enrichment, projecting only the description key needed, with the stored answer and input hash (BF-032)
 * @tags enrichment, picker, BF-032
 */
export async function pickJobsForEnrichment(
  prisma: PrismaClient,
  opts: { limit: number; afterId?: string; modelEnabled: boolean }
): Promise<PickedJob[]> {
  const afterId = opts.afterId ?? '';
  const whereClause = pickableWhere(opts.modelEnabled);

  const rows = await prisma.$queryRaw<PickedRow[]>`
    SELECT j."id", j."title", j."contentHash", j."attrsConfidence",
           j."attrsVersion", j."attrsModelVersion", j."attrsSource", j."attrsInputHash",
           j."experienceMinYears", j."clearanceRequired", j."attrsEvidence",
           CASE WHEN COALESCE(btrim(j."metadata"->>'descriptionPlain'), '') <> ''
                THEN jsonb_build_object('descriptionPlain', j."metadata"->'descriptionPlain')
                ELSE jsonb_build_object('descriptionHtml',  j."metadata"->'descriptionHtml')
           END AS "metadata"
    FROM "Job" j
    WHERE j."id" > ${afterId} AND ${whereClause}
    ORDER BY j."id" ASC
    LIMIT ${opts.limit}
  `;

  return rows.map((row) => {
    const descriptionPlain = getDescriptionText(row.metadata);
    return {
      id: row.id,
      title: row.title,
      descriptionPlain,
      attrsConfidence: toAttrsConfidence(row.attrsConfidence),
      descHash: row.contentHash,
      inputHash: attrsInputHash(row.title, descriptionPlain),
      stored: toStoredAttrs(row),
    };
  });
}

/**
 * @summary Counts all active jobs currently matching the picker selection criteria
 */
export async function countPickable(
  prisma: PrismaClient,
  opts: { modelEnabled: boolean }
): Promise<number> {
  const whereClause = pickableWhere(opts.modelEnabled);
  const rows = await prisma.$queryRaw<CountRow[]>`
    SELECT COUNT(*)::int AS "n" FROM "Job" j WHERE ${whereClause}
  `;
  return rows[0]?.n ?? 0;
}
