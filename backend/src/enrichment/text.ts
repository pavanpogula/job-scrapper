/**
 * @file Job Description Text & Hash Helpers
 * @summary Pure helpers to read normalized job description text from metadata and compute whitespace-normalized SHA-256 hashes
 * @tags enrichment, text, hash, sanitizer, job-attributes, BF-026
 */

import { createHash } from 'node:crypto';
import { sanitizeJobDescriptionPlain } from '../lib/Sanitizer';
import { US_MODEL_VERSION } from './version';

/**
 * @summary Extracts plain description text from Job.metadata without double-decoding already-sanitized descriptionPlain
 */
export function getDescriptionText(metadata: unknown): string {
  if (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata)) {
    return '';
  }

  const record = metadata as Record<string, unknown>;
  if (typeof record.descriptionPlain === 'string' && record.descriptionPlain.trim().length > 0) {
    return record.descriptionPlain;
  }

  if (typeof record.descriptionHtml === 'string' && record.descriptionHtml.trim().length > 0) {
    return sanitizeJobDescriptionPlain(undefined, record.descriptionHtml);
  }

  return '';
}

/**
 * @summary Computes a 64-char hex SHA-256 hash of whitespace-collapsed description text
 */
export function hashDescription(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  return createHash('sha256').update(normalized, 'utf8').digest('hex');
}

/**
 * @summary Hash of exactly what the attribute steps read (title + description text); place, salary and other fields are excluded (BF-032)
 * @tags enrichment, hash, BF-032
 */
export function attrsInputHash(title: string, descriptionPlain: string): string {
  return hashDescription(`${title}\n${descriptionPlain}`);
}

/**
 * @summary Hash of exactly what the US steps read (title, location name, workplace type, description text) plus the US model version (BF-032)
 * @tags enrichment, us-eligibility, hash, BF-032
 */
export function usInputHash(
  title: string,
  locationName: string | null,
  workplaceType: string | null,
  descriptionPlain: string
): string {
  return hashDescription(
    `us-model-v${US_MODEL_VERSION}\n${title}\n${locationName ?? ''}\n${workplaceType ?? ''}\n${descriptionPlain}`
  );
}
