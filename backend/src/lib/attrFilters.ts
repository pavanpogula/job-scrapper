/**
 * @file Shared experience and clearance attribute filter module
 * @summary Single source of truth for parsing, Prisma where building, and in-memory matching of experience and clearance filters
 * @tags filters, experience, clearance, job-attributes, BF-028
 */

import type { Prisma } from '@prisma/client';
import {
  EXPERIENCE_BUCKETS,
  type ExperienceBucket,
  bucketRange,
} from '../enrichment/buckets';

export type ClearanceFilter = 'required' | 'exclude';

export interface AttrRow {
  experienceMinYears: number | null;
  clearanceRequired: boolean | null;
  attrsVersion: number | null;
}

const EXPERIENCE_BUCKET_SET = new Set<string>(EXPERIENCE_BUCKETS);

/**
 * @summary Parses and canonicalizes an experience query param (string or array) into deduplicated, ordered buckets
 */
export function parseExperienceParam(raw: unknown): ExperienceBucket[] {
  const inputs: string[] = [];
  if (typeof raw === 'string') {
    inputs.push(raw);
  } else if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') {
        inputs.push(item);
      }
    }
  } else {
    return [];
  }

  const found = new Set<ExperienceBucket>();
  for (const chunk of inputs) {
    for (const part of chunk.split(',')) {
      const normalized = part.trim().toLowerCase();
      if (EXPERIENCE_BUCKET_SET.has(normalized)) {
        found.add(normalized as ExperienceBucket);
      }
    }
  }

  return EXPERIENCE_BUCKETS.filter((b) => found.has(b));
}

/**
 * @summary Parses a clearance query param ('required' | 'exclude'), ignoring invalid values
 */
export function parseClearanceParam(raw: unknown): ClearanceFilter | undefined {
  let str: string | undefined;
  if (typeof raw === 'string') {
    str = raw;
  } else if (Array.isArray(raw) && typeof raw[0] === 'string') {
    str = raw[0];
  } else {
    return undefined;
  }

  const normalized = str.trim().toLowerCase();
  if (normalized === 'required' || normalized === 'exclude') {
    return normalized;
  }
  return undefined;
}

/**
 * @summary Formats experience buckets into a canonical comma-separated string, or undefined if empty
 */
export function experienceParamString(buckets: ExperienceBucket[]): string | undefined {
  if (buckets.length === 0) return undefined;
  const set = new Set<ExperienceBucket>(buckets);
  const ordered = EXPERIENCE_BUCKETS.filter((b) => set.has(b));
  return ordered.length > 0 ? ordered.join(',') : undefined;
}

/**
 * @summary Builds Prisma JobWhereInput AND-conditions for experience buckets and clearance filters
 */
export function buildAttributeWhere(
  experience: ExperienceBucket[],
  clearance?: ClearanceFilter
): Prisma.JobWhereInput[] {
  const conditions: Prisma.JobWhereInput[] = [];

  if (experience.length > 0) {
    const branches: Prisma.JobWhereInput[] = experience.map((bucket) => {
      if (bucket === 'unspecified') {
        return { AND: [{ attrsVersion: { not: null } }, { experienceMinYears: null }] };
      }
      const { min, max } = bucketRange(bucket);
      return max === null
        ? { experienceMinYears: { gte: min } }
        : { experienceMinYears: { gte: min, lte: max } };
    });
    conditions.push({ OR: branches });
  }

  if (clearance === 'required') {
    conditions.push({ clearanceRequired: true });
  } else if (clearance === 'exclude') {
    conditions.push({ OR: [{ clearanceRequired: false }, { clearanceRequired: null }] });
  }

  return conditions;
}

/**
 * @summary Evaluates in-memory whether a job row matches experience buckets and clearance filters with identical semantics to buildAttributeWhere
 */
export function matchesAttributes(
  row: AttrRow,
  experience: ExperienceBucket[],
  clearance?: ClearanceFilter
): boolean {
  const years = row.experienceMinYears ?? null;
  const clr = row.clearanceRequired ?? null;
  const ver = row.attrsVersion ?? null;

  if (experience.length > 0) {
    const matchesExp = experience.some((bucket) => {
      if (bucket === 'unspecified') {
        return ver !== null && years === null;
      }
      if (years === null) return false;
      const { min, max } = bucketRange(bucket);
      return years >= min && (max === null || years <= max);
    });
    if (!matchesExp) return false;
  }

  if (clearance === 'required' && clr !== true) {
    return false;
  }
  if (clearance === 'exclude' && clr === true) {
    return false;
  }

  return true;
}

export interface EffectiveCountryRow {
  country?: string | null;
  usEligible?: boolean | null;
  usConfidence?: string | null;
}

export interface EffectiveRemoteRow {
  workplaceType?: string | null;
  isRemote?: boolean | null;
}

/**
 * @summary Computes effective ISO-3166 country: explicit country, else 'US' for high-confidence usEligible rows
 */
export function effectiveCountry(row: EffectiveCountryRow): string | null {
  return row.country ?? (row.usEligible === true && row.usConfidence === 'high' ? 'US' : null);
}

/**
 * @summary Computes effective remote flag: workplaceType === 'Remote' when set, else fallback to Boolean(isRemote)
 */
export function effectiveIsRemote(row: EffectiveRemoteRow): boolean {
  return row.workplaceType ? row.workplaceType === 'Remote' : Boolean(row.isRemote);
}

/**
 * @summary Builds Prisma AND-condition matching explicit US rows or null-country high-confidence US-eligible rows
 */
export function usCountryWhere(): Prisma.JobWhereInput {
  return {
    OR: [{ country: 'US' }, { country: null, usEligible: true, usConfidence: 'high' }],
  };
}

/**
 * @summary Builds Prisma AND-condition matching effective remote jobs without overwriting an existing top-level OR
 */
export function isRemoteWhere(): Prisma.JobWhereInput {
  return {
    OR: [{ workplaceType: 'Remote' }, { workplaceType: null, isRemote: true }],
  };
}

/**
 * @summary Builds Prisma where clause for active listed rows with null country and not high-confidence US-eligible (SQL 3-valued safe)
 */
export function unknownCountryWhere(): Prisma.JobWhereInput {
  return {
    country: null,
    OR: [
      { usEligible: null },
      { usEligible: false },
      { usConfidence: null },
      { usConfidence: { not: 'high' } },
    ],
  };
}
