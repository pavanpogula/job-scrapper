/**
 * @file Attribute-aware detail cache index helpers
 * @summary Computes deterministic attribute fingerprints and composite jc:v1:details:index values for Publisher diffing
 * @tags cache, redis, publisher, detail-index, job-attributes, BF-028
 */

import crypto from 'crypto';
import { effectiveCountry, effectiveIsRemote } from '../lib/attrFilters';

export interface DetailIndexRow {
  contentHash: string;
  attrsVersion: number | null;
  experienceMinYears: number | null;
  clearanceRequired: boolean | null;
  country?: string | null;
  usEligible?: boolean | null;
  usConfidence?: string | null;
  workplaceType?: string | null;
  isRemote?: boolean | null;
}

/**
 * @summary Computes a 12-char sha256 fingerprint of attribute and effective country/remote overrides while preserving legacy hashes when unchanged
 */
export function attrsFingerprint(row: Omit<DetailIndexRow, 'contentHash'>): string {
  const version = row.attrsVersion ?? null;
  const years = row.experienceMinYears ?? null;
  const clearance = row.clearanceRequired ?? null;
  let payload = `${version}|${years}|${clearance}`;
  if ((row.country ?? null) === null && effectiveCountry(row) === 'US') {
    payload += '|c:US';
  }
  const effRemote = effectiveIsRemote(row);
  const rawRemote = Boolean(row.isRemote);
  if (effRemote !== rawRemote) {
    payload += `|r:${effRemote ? 1 : 0}`;
  }
  return crypto
    .createHash('sha256')
    .update(payload)
    .digest('hex')
    .slice(0, 12);
}

/**
 * @summary Builds the composite jc:v1:details:index value combining contentHash and attribute fingerprint
 */
export function detailIndexValue(row: DetailIndexRow): string {
  return `${row.contentHash}:${attrsFingerprint(row)}`;
}
