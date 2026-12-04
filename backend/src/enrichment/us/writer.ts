/**
 * @file Raw SQL US-eligibility writer
 * @summary Persists us* enrichment columns via single-statement unnest SQL without touching updatedAt, contentHash, lastUpdated*, or attrs* (L4)
 * @tags enrichment, us-eligibility, writer, prisma, sql, bf-029, L4
 */

import { PrismaClient } from '@prisma/client';
import type { UsConfidence } from './validate';

export type UsVerdictSource = 'rules' | 'model';

export interface UsEligibilityWrite {
  id: string;
  eligible: boolean | null;
  confidence: UsConfidence;
  source: UsVerdictSource;
  evidence: string | null;
  descHash: string;
}

const LONE_SURROGATE_RE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * @summary Strips lone UTF-16 surrogates from nullable evidence strings before writing to PostgreSQL (BF-029)
 */
function cleanEvidence(raw: string | null): string | null {
  if (raw === null) {
    return null;
  }
  return raw.replace(LONE_SURROGATE_RE, '');
}

/**
 * @summary Persists a batch of US-eligibility verdicts via raw UPDATE FROM unnest, guarding active, country IS NULL, and contentHash
 */
export async function writeUsEligibility(
  prisma: PrismaClient,
  rows: UsEligibilityWrite[]
): Promise<number> {
  if (rows.length === 0) {
    return 0;
  }

  const ids: string[] = [];
  const eligible: Array<boolean | null> = [];
  const confidence: string[] = [];
  const source: string[] = [];
  const evidence: Array<string | null> = [];
  const descHashes: string[] = [];

  for (const row of rows) {
    ids.push(row.id);
    eligible.push(row.eligible);
    confidence.push(row.confidence);
    source.push(row.source);
    evidence.push(cleanEvidence(row.evidence));
    descHashes.push(row.descHash);
  }

  return prisma.$executeRaw`
    UPDATE "Job" AS j SET
      "usEligible"   = v.eligible,
      "usConfidence" = v.confidence,
      "usSource"     = v.source,
      "usEvidence"   = v.evidence,
      "usDescHash"   = v.desc_hash
    FROM unnest(
      ${ids}::text[],
      ${eligible}::boolean[],
      ${confidence}::text[],
      ${source}::text[],
      ${evidence}::text[],
      ${descHashes}::text[]
    ) AS v(id, eligible, confidence, source, evidence, desc_hash)
    WHERE j."id" = v.id
      AND j."active" = true
      AND j."country" IS NULL
      AND j."contentHash" = v.desc_hash
  `;
}
