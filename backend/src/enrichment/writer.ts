/**
 * @file Raw SQL Job Attribute Writer
 * @summary Updates enrichment attribute columns via single-statement unnest SQL without mutating updatedAt (BF-027)
 * @tags enrichment, writer, prisma, sql, job-attributes, BF-027, BF-029
 */

import { PrismaClient } from '@prisma/client';
import type { JobAttributes } from './types';
import { ATTRS_MODEL_VERSION, ATTRS_RULES_VERSION } from './version';

export interface AttributeWrite {
  id: string;
  attrs: JobAttributes;
  descHash: string;
  modelTried: boolean;
  /** attrsInputHash of the input this answer came from (BF-032); null when unknown */
  inputHash?: string | null;
  /** stored attrsModelVersion to keep when a stored model answer was kept and the model was not tried (BF-032) */
  keptModelVersion?: number | null;
}

const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * @summary Serializes evidence for jsonb, dropping lone UTF-16 surrogates that Postgres rejects (BF-029)
 */
function serializeEvidence(evidence: AttributeWrite['attrs']['evidence']): string {
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(evidence)) {
    if (typeof value === 'string') {
      clean[key] = value.replace(LONE_SURROGATE_RE, '');
    }
  }
  return JSON.stringify(clean);
}

/**
 * @summary Persists a batch of enrichment results via raw UPDATE FROM unnest, guarding active and contentHash
 */
export async function writeAttributes(
  prisma: PrismaClient,
  rows: AttributeWrite[]
): Promise<number> {
  if (rows.length === 0) {
    return 0;
  }

  const ids: string[] = [];
  const years: Array<number | null> = [];
  const clearance: boolean[] = [];
  const descHashes: string[] = [];
  const sources: string[] = [];
  const confidences: string[] = [];
  const evidence: string[] = [];
  // Non-null sentinels (-1, ''): Prisma infers raw-array parameter types from the values, so
  // null elements can be sent in the wrong binary format (22P03); NULLIF restores NULL in SQL.
  const modelVersions: number[] = [];
  const inputHashes: string[] = [];

  for (const row of rows) {
    ids.push(row.id);
    years.push(row.attrs.experienceMinYears);
    clearance.push(row.attrs.clearanceRequired);
    descHashes.push(row.descHash);
    sources.push(row.attrs.source);
    confidences.push(row.attrs.confidence);
    evidence.push(serializeEvidence(row.attrs.evidence));
    modelVersions.push(row.modelTried ? ATTRS_MODEL_VERSION : (row.keptModelVersion ?? -1));
    inputHashes.push(row.inputHash ?? '');
  }

  return prisma.$executeRaw`
    UPDATE "Job" AS j SET
      "experienceMinYears" = v.years,
      "clearanceRequired"  = v.clearance,
      "attrsVersion"       = ${ATTRS_RULES_VERSION}::int,
      "attrsDescHash"      = v.desc_hash,
      "attrsInputHash"     = NULLIF(v.input_hash, ''),
      "attrsSource"        = v.source,
      "attrsConfidence"    = v.confidence,
      "attrsEvidence"      = v.evidence::jsonb,
      "attrsModelVersion"  = NULLIF(v.model_version, -1)
    FROM unnest(
      ${ids}::text[], ${years}::int[], ${clearance}::boolean[], ${descHashes}::text[],
      ${sources}::text[], ${confidences}::text[], ${evidence}::text[], ${modelVersions}::int[],
      ${inputHashes}::text[]
    ) AS v(id, years, clearance, desc_hash, source, confidence, evidence, model_version, input_hash)
    WHERE j."id" = v.id
      AND j."active" = true
      AND j."contentHash" = v.desc_hash
  `;
}

/**
 * @summary Moves attrsDescHash forward for rows whose title + description did not change, keeping the stored answer (BF-032)
 * @tags enrichment, writer, sql, BF-032
 */
export async function carryAttributes(
  prisma: PrismaClient,
  rows: Array<{ id: string; descHash: string }>
): Promise<number> {
  if (rows.length === 0) {
    return 0;
  }
  const ids = rows.map((r) => r.id);
  const descHashes = rows.map((r) => r.descHash);
  return prisma.$executeRaw`
    UPDATE "Job" AS j SET
      "attrsDescHash" = v.desc_hash
    FROM unnest(${ids}::text[], ${descHashes}::text[]) AS v(id, desc_hash)
    WHERE j."id" = v.id
      AND j."active" = true
      AND j."contentHash" = v.desc_hash
  `;
}
