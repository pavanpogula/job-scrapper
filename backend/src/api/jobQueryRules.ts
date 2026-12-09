/**
 * @file The effective values queryJobs runs for paging, sorting and salary
 * @summary One home for the rules both the database query (api/db/queries.ts) and the jobs cache key
 *          (lib/cache/keys.ts) apply, so two requests that share a key always run the same query (BF-038, SA-18)
 * @tags API, Cache, Query, BF-038
 */

export const DEFAULT_PAGE_SIZE = 25;
export const MAX_PAGE = 5000;
export const MAX_PAGE_SIZE = 100;

/**
 * @summary Page number the query runs: integer prefix of the value, 1..5000, default 1
 * @tags API, Query, BF-038
 */
export function effectivePage(page: unknown): number {
  return Math.max(1, Math.min(MAX_PAGE, parseInt(String(page || '1'), 10) || 1));
}

/**
 * @summary Page size the query runs: integer prefix of the value, 1..100, default 25
 * @tags API, Query, BF-038
 */
export function effectivePageSize(pageSize: unknown): number {
  return Math.max(1, Math.min(MAX_PAGE_SIZE, parseInt(String(pageSize || String(DEFAULT_PAGE_SIZE)), 10) || DEFAULT_PAGE_SIZE));
}

/**
 * @summary Salary floor the query runs (integer prefix, >= 0), or null when there is none; salaryInterval only
 *          applies when this is not null (GAP-API-01)
 * @tags API, Query, BF-038
 */
export function effectiveSalaryMin(salaryMin: unknown): number | null {
  if (salaryMin === undefined || salaryMin === null || salaryMin === '') return null;
  const parsed = parseInt(String(salaryMin), 10);
  return !isNaN(parsed) && parsed >= 0 ? parsed : null;
}

/**
 * @summary Sort the query runs: 'company' and 'salary' are exact matches, anything else is the default publishedAt
 * @tags API, Query, BF-038
 */
export function effectiveSortBy(sortBy: unknown): 'company' | 'salary' | 'publishedAt' {
  return sortBy === 'company' || sortBy === 'salary' ? sortBy : 'publishedAt';
}

/**
 * @summary Sort direction the query runs: exactly 'asc', else 'desc'
 * @tags API, Query, BF-038
 */
export function effectiveSortOrder(sortOrder: unknown): 'asc' | 'desc' {
  return sortOrder === 'asc' ? 'asc' : 'desc';
}

/**
 * @summary True when a boolean filter is on, exactly as the query reads it ('true' or true)
 * @tags API, Query, BF-038
 */
export function isFlagOn(value: unknown): boolean {
  return value === 'true' || value === true;
}
