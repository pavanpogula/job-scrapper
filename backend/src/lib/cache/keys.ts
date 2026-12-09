/**
 * @file Cache key definitions and canonical query helpers
 * @summary Standard keys for Upstash Redis jc:v1:* cache and canonical query builder
 * @tags cache, redis, keys, canonicalizer
 */

import { canonicalSearch } from '../search';
import { EXPERIENCE_BUCKETS } from '../../enrichment/buckets';
import { experienceParamString } from '../attrFilters';
import { parseJobQueryParams } from '../../api/types';
import {
  DEFAULT_PAGE_SIZE,
  effectivePage,
  effectivePageSize,
  effectiveSalaryMin,
  effectiveSortBy,
  effectiveSortOrder,
  isFlagOn,
} from '../../api/jobQueryRules';

export const KEY_PREFIX = 'jc:v1:';
export const KEY_CURRENT = 'jc:v1:current';
export const KEY_DETAILS_INDEX = 'jc:v1:details:index';
export const KEY_LAST_SCRAPE_AT = 'jc:v1:meta:lastScrapeAt';
export const KEY_LAST_PUBLISH = 'jc:v1:meta:lastPublish';
export const KEY_LOCK_PUBLISH = 'jc:v1:lock:publish';

/**
 * Returns the Redis key for a generation hash.
 * @param gen Generation identifier
 */
export function genKey(gen: string): string {
  return `jc:v1:gen:${gen}`;
}

/**
 * Returns the Redis key for a details shard hash (0..7), accepting either a shard number or job ID.
 * @param shardOrId Shard index (0..7) or job UUID
 */
export function detailsShardKey(shardOrId: number | string): string {
  const shard = typeof shardOrId === 'string' ? detailsShard(shardOrId) : shardOrId;
  return `jc:v1:details:${shard}`;
}

/**
 * Precomputed CRC32 lookup table (IEEE 802.3 standard).
 */
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC32_TABLE[i] = c;
}

/**
 * Computes the IEEE 802.3 standard CRC32 checksum for a string.
 * @param str Input string
 */
export function crc32(str: string): number {
  let crc = 0xffffffff;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    crc = (crc >>> 8) ^ CRC32_TABLE[(crc ^ code) & 0xff];
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Calculates the details shard index (0..7) for a given job UUID.
 * @param id Job identifier
 */
export function detailsShard(id: string): number {
  return crc32(id) % 8;
}

export const KNOWN_PARAMS = new Set([
  'search',
  'source',
  'workplaceType',
  'employmentType',
  'country',
  'isRemote',
  'hasSalary',
  'salaryMin',
  'salaryInterval',
  'page',
  'pageSize',
  'sortBy',
  'sortOrder',
  'company',
  'postedWithin',
  'experience',
  'clearance',
]);

const ALLOWED_WORKPLACE_TYPES = new Set(['Remote', 'Hybrid', 'OnSite']);
const ALLOWED_EMPLOYMENT_TYPES = new Set(['FullTime', 'PartTime', 'Contract', 'Intern', 'Temporary']);

/**
 * @summary Turns Publisher-style values (numbers, booleans) into the strings Express delivers, so both paths parse alike
 * @tags cache, canonicalizer, BF-038
 */
function asRequestQuery(query: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(query)) {
    out[k] = typeof v === 'number' || typeof v === 'boolean' ? String(v) : v;
  }
  return out;
}

/**
 * Normalizes a jobs query into the canonical values the database query actually runs.
 * Built from `parseJobQueryParams` (the same parse `/v1/jobs` hands to `queryJobs`) plus the shared rules in
 * `api/jobQueryRules.ts`, so two requests share a key only when they run the same query: the key is also the
 * singleFlight, LRU and pre-rendered-generation key (BF-038, search audit SA-18). Values the query uses verbatim
 * (workplaceType, employmentType, country, salaryInterval) are kept verbatim, never trimmed.
 * @param query Raw query object (Express req.query, or a Publisher view filter)
 * @tags cache, canonicalizer, BF-038, BF-019, BF-020
 */
export function parseJobsQuery(query: Record<string, unknown>): Record<string, string> {
  const params = parseJobQueryParams(asRequestQuery(query));
  const normalized: Record<string, string> = {};

  normalized.page = String(effectivePage(params.page));
  const pageSize = effectivePageSize(params.pageSize);
  if (pageSize !== DEFAULT_PAGE_SIZE) normalized.pageSize = String(pageSize);

  const sortBy = effectiveSortBy(params.sortBy);
  if (sortBy !== 'publishedAt') normalized.sortBy = sortBy;
  if (effectiveSortOrder(params.sortOrder) === 'asc') normalized.sortOrder = 'asc';

  // BF-020: same tokens in any order, case or spacing give identical results, so share one key
  if (typeof params.search === 'string') {
    const search = canonicalSearch(params.search);
    if (search) normalized.search = search;
  }

  if (params.workplaceType) normalized.workplaceType = params.workplaceType;
  if (params.employmentType) normalized.employmentType = params.employmentType;
  if (params.country) normalized.country = params.country;
  if (isFlagOn(params.hasSalary)) normalized.hasSalary = 'true';
  if (isFlagOn(params.isRemote)) normalized.isRemote = 'true';

  const salaryMin = effectiveSalaryMin(params.salaryMin);
  if (salaryMin !== null) {
    normalized.salaryMin = String(salaryMin);
    if (params.salaryInterval) normalized.salaryInterval = params.salaryInterval;
  }

  if (params.company && params.company.trim()) normalized.company = params.company.trim();
  if (params.postedWithin) normalized.postedWithin = params.postedWithin;
  if (params.source) normalized.source = params.source;

  const expStr = experienceParamString(params.experience ?? []);
  if (expStr) normalized.experience = expStr;
  if (params.clearance) normalized.clearance = params.clearance;

  return normalized;
}

/**
 * @summary encodeURIComponent that never throws: a lone UTF-16 surrogate (which encodeURIComponent rejects) is written
 *          as "%uXXXX", a form encodeURIComponent never produces, so distinct values keep distinct keys (BF-042, BF-038)
 * @tags cache, canonicalizer, BF-042
 */
function encodeKeyValue(value: string): string {
  try {
    return encodeURIComponent(value);
  } catch {
    let out = '';
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      const next = value.charCodeAt(i + 1);
      if (code >= 0xd800 && code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
        out += encodeURIComponent(value.slice(i, i + 2));
        i++;
      } else if (code >= 0xd800 && code <= 0xdfff) {
        out += `%u${code.toString(16).toUpperCase()}`;
      } else {
        out += encodeURIComponent(value[i]);
      }
    }
    return out;
  }
}

/**
 * Builds the canonical cache key for a jobs listing query.
 * @param query Raw query object
 */
export function canonicalJobsKey(query: Record<string, unknown>): string {
  const normalized = parseJobsQuery(query);
  const keys = Object.keys(normalized).sort();
  const pairs = keys.map((k) => `${k}=${encodeKeyValue(normalized[k])}`);
  return `jobs?${pairs.join('&')}`;
}

/**
 * Determines whether a query can be served from the pre-rendered cache.
 * Must be either the default view or a single allowed filter, with default pagination & sorting.
 * @param query Raw query object or canonical string
 */
export function isCacheableView(query: Record<string, any> | string): boolean {
  let parsedQuery: Record<string, any>;
  if (typeof query === 'string') {
    parsedQuery = {};
    const qs = query.includes('?') ? query.slice(query.indexOf('?') + 1) : query;
    for (const part of qs.split('&')) {
      if (!part) continue;
      const [k, v] = part.split('=');
      try {
        parsedQuery[decodeURIComponent(k)] = v ? decodeURIComponent(v) : '';
      } catch {
        // A "%uXXXX" lone-surrogate value (encodeKeyValue) is never a pre-rendered view: serve it from the DB (BF-042)
        return false;
      }
    }
  } else {
    parsedQuery = query;
  }

  const normalized = parseJobsQuery(parsedQuery);

  // Must not have search, salaryMin, or custom sort/pagination
  if (normalized.search) return false;
  if (normalized.salaryMin) return false;
  if (normalized.pageSize) return false;
  if (normalized.sortBy) return false;
  if (normalized.sortOrder) return false;

  // Filter keys present other than page
  const filterKeys = Object.keys(normalized).filter((k) => k !== 'page');

  // Default view (no filters) is cacheable
  if (filterKeys.length === 0) {
    return true;
  }

  // More than 1 filter is not cacheable in pre-rendered cache
  if (filterKeys.length > 1) {
    return false;
  }

  const singleFilter = filterKeys[0];
  const value = normalized[singleFilter];

  if (singleFilter === 'workplaceType') {
    return ALLOWED_WORKPLACE_TYPES.has(value);
  }
  if (singleFilter === 'employmentType') {
    return ALLOWED_EMPLOYMENT_TYPES.has(value);
  }
  if (singleFilter === 'country') {
    return value.length > 0;
  }
  if (singleFilter === 'hasSalary') {
    return value === 'true';
  }
  if (singleFilter === 'experience') {
    return (EXPERIENCE_BUCKETS as readonly string[]).includes(value);
  }
  if (singleFilter === 'clearance') {
    return value === 'required' || value === 'exclude';
  }

  return false;
}
