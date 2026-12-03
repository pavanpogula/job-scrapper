/**
 * @file Attribute-aware detail cache index helpers
 * @summary Computes deterministic attribute fingerprints and composite jc:v1:details:index values for Publisher diffing
 * @tags cache, redis, publisher, detail-index, job-attributes, BF-028
 */

import crypto from 'crypto';

export interface DetailIndexRow {
  contentHash: string;
  attrsVersion: number | null;
  experienceMinYears: number | null;
  clearanceRequired: boolean | null;
}

/**
 * @summary Computes a 12-char sha256 fingerprint of job attribute columns, normalizing missing/undefined fields to null
 */
export function attrsFingerprint(row: Omit<DetailIndexRow, 'contentHash'>): string {
  const version = row.attrsVersion ?? null;
  const years = row.experienceMinYears ?? null;
  const clearance = row.clearanceRequired ?? null;
  return crypto
    .createHash('sha256')
    .update(`${version}|${years}|${clearance}`)
    .digest('hex')
    .slice(0, 12);
}

/**
 * @summary Builds the composite jc:v1:details:index value combining contentHash and attribute fingerprint
 */
export function detailIndexValue(row: DetailIndexRow): string {
  return `${row.contentHash}:${attrsFingerprint(row)}`;
}
