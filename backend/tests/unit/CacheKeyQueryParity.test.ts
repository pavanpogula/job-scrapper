/**
 * @file The jobs cache key is built from the same parse the database query runs (BF-038, search audit SA-18)
 * @summary Two requests that share a canonical key must send identical Prisma args, because the key is also the
 *          singleFlight / LRU / pre-rendered-generation key. Ports the audit's collision pairs (repeated params,
 *          isRemote=1, sortOrder=ASC, untrimmed filters, salaryMin=1e5) plus an end-to-end check that a crafted
 *          request can no longer hand its body to a concurrent home-page request.
 * @tags Unit Test, Cache, API, singleFlight, BF-038, BF-019, BF-020
 */

import request from 'supertest';
import app from '../../src/api/Server';
import { readThroughService } from '../../src/api/cache/ReadThrough';
import { canonicalJobsKey, isCacheableView } from '../../src/lib/cache/keys';
import { parseJobQueryParams } from '../../src/api/types';
import { queryJobs } from '../../src/api/db/queries';
import { mockJob } from '../../__mocks__/@prisma/client';
import sampleJob from '../fixtures/api/sample-job.json';

type RawQuery = Record<string, unknown>;

/** @summary Sorts every AND array (AND is order-free in SQL) so condition order alone never counts as a difference */
function normalizeAnd(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeAnd);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const n = normalizeAnd(v);
      out[k] = k === 'AND' && Array.isArray(n) ? [...n].sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y))) : n;
    }
    return out;
  }
  return value;
}

/** @summary The Prisma findMany args queryJobs sends for a raw Express query object (dates blanked) */
async function prismaArgsFor(raw: RawQuery): Promise<unknown> {
  const calls: unknown[] = [];
  const fakePrisma = {
    job: {
      findMany: async (args: unknown) => {
        calls.push(args);
        return [];
      },
      count: async () => 0,
    },
  };
  await queryJobs(fakePrisma as never, parseJobQueryParams(raw));
  return normalizeAnd(JSON.parse(JSON.stringify(calls[0], (_k, v) => (typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) ? 'DATE' : v))));
}

// Raw queries as Express delivers them (strings, repeated params as arrays), including every SA-18 collision
const QUERIES: RawQuery[] = [
  {},
  { page: '1', pageSize: '25', sortBy: 'publishedAt', sortOrder: 'desc' },
  { isRemote: '1' }, { isRemote: 'true' },
  { hasSalary: '1' }, { hasSalary: 'true' },
  { sortOrder: 'ASC' }, { sortOrder: 'asc' },
  { country: ' US' }, { country: 'US' }, { country: ['US', 'CA'] }, { country: 'CA' },
  { workplaceType: 'Remote ' }, { workplaceType: 'Remote' },
  { employmentType: ' FullTime' }, { employmentType: 'FullTime' },
  { salaryMin: '1e5' }, { salaryMin: '100000' }, { salaryMin: '1' }, { salaryMin: '-5' },
  { salaryMin: '80000', salaryInterval: '1 YEAR' }, { salaryMin: '80000', salaryInterval: ' 1 YEAR' },
  { search: ['react', 'x'] }, { search: 'react' }, { search: 'front end' }, { search: 'end front' },
  { postedWithin: ['1d', '7d'] }, { postedWithin: '1d' },
  { pageSize: '-5' }, { pageSize: '1' }, { pageSize: '25' }, { pageSize: '500' }, { pageSize: '100' },
  { page: '0' }, { page: ' 4 ' }, { page: '4' }, { page: '99999' }, { page: '5000' },
  { sortBy: 'title' }, { sortBy: 'company' }, { sortBy: ' company' }, { sortBy: 'salary', sortOrder: 'asc' },
  { company: ' acme ' }, { company: 'acme' },
  { source: ' LEVER ' }, { source: 'lever' }, { source: 'workday' },
  { experience: '3-5,0-2' }, { experience: ['0-2', '3-5'] }, { clearance: 'EXCLUDE' }, { clearance: 'exclude' },
];

describe('SA-18: same canonical key => same database query', () => {
  it('every pair of raw queries that shares a key sends identical Prisma args', async () => {
    const byKey = new Map<string, { raw: RawQuery; args: unknown }>();
    const collisions: string[] = [];
    for (const raw of QUERIES) {
      const key = canonicalJobsKey(raw);
      const args = await prismaArgsFor(raw);
      const seen = byKey.get(key);
      if (!seen) {
        byKey.set(key, { raw, args });
      } else if (JSON.stringify(seen.args) !== JSON.stringify(args)) {
        collisions.push(`${key}: ${JSON.stringify(seen.raw)} vs ${JSON.stringify(raw)}`);
      }
    }
    expect(collisions).toEqual([]);
  });

  it.each<[string, RawQuery, RawQuery]>([
    ['explicit defaults', {}, { page: '1', pageSize: '25', sortBy: 'publishedAt', sortOrder: 'desc' }],
    ['search word order', { search: 'front end' }, { search: 'end front' }],
    ['padded page number', { page: ' 4 ' }, { page: '4' }],
    ['postedWithin case', { postedWithin: ' 7D ' }, { postedWithin: '7d' }],
    ['experience list order', { experience: '3-5,0-2' }, { experience: ['0-2', '3-5'] }],
  ])('queries the database runs identically still share one key: %s', async (_name, a, b) => {
    expect(await prismaArgsFor(a)).toEqual(await prismaArgsFor(b));
    expect(canonicalJobsKey(a)).toBe(canonicalJobsKey(b));
  });

  it('Publisher-style views keep their keys (BF-019: write and read paths agree)', () => {
    expect(canonicalJobsKey({})).toBe('jobs?page=1');
    expect(canonicalJobsKey({ workplaceType: 'Remote', page: 3 })).toBe('jobs?page=3&workplaceType=Remote');
    expect(canonicalJobsKey({ hasSalary: true, page: 2 })).toBe('jobs?hasSalary=true&page=2');
    expect(canonicalJobsKey({ country: 'US', page: 1 })).toBe('jobs?country=US&page=1');
    expect(canonicalJobsKey({ experience: '10plus', page: 1 })).toBe('jobs?experience=10plus&page=1');
    expect(canonicalJobsKey({ clearance: 'exclude', page: 2 })).toBe('jobs?clearance=exclude&page=2');
    // The Publisher passes numbers and booleans; Express passes strings: same key
    expect(canonicalJobsKey({ page: 3, hasSalary: true })).toBe(canonicalJobsKey({ page: '3', hasSalary: 'true' }));
  });
});

describe('SA-18: end to end, a crafted request never answers a concurrent home-page request', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    readThroughService.resetCaches();
  });

  it('?search=react&search=x in flight does not hand its body to the home page', async () => {
    const homeJob = { ...sampleJob, id: '00000000-0000-4000-8000-000000000001', title: 'HOME PAGE JOB', publishedAt: new Date(), createdAt: new Date(), updatedAt: new Date() };
    const searchJob = { ...sampleJob, id: '00000000-0000-4000-8000-000000000002', title: 'SEARCH RESULT JOB', publishedAt: new Date(), createdAt: new Date(), updatedAt: new Date() };
    const hasSearch = (args: { where?: { AND?: unknown[] } }) => JSON.stringify(args?.where?.AND ?? []).includes('startsWith');
    mockJob.findMany.mockImplementation(async (args: { where?: { AND?: unknown[] } }) => {
      await new Promise((r) => setTimeout(r, 150));
      return hasSearch(args) ? [searchJob] : [homeJob];
    });
    mockJob.count.mockImplementation(async (args: { where?: { AND?: unknown[] } }) => {
      await new Promise((r) => setTimeout(r, 150));
      return hasSearch(args) ? 1 : 34000;
    });

    const crafted = request(app).get('/v1/jobs?search=react&search=x');
    const craftedDone = crafted.then((r) => r);
    await new Promise((r) => setTimeout(r, 30));
    const home = await request(app).get('/v1/jobs?page=1&pageSize=25&sortBy=publishedAt&sortOrder=desc');
    const craftedRes = await craftedDone;

    expect(home.body.data.map((d: { title: string }) => d.title)).toEqual(['HOME PAGE JOB']);
    expect(home.body.meta.total).toBe(34000);
    expect(craftedRes.body.data.map((d: { title: string }) => d.title)).toEqual(['SEARCH RESULT JOB']);
  });
});

describe('BF-042: a lone surrogate in any parameter never makes the key builder throw', () => {
  it.each([
    ['company', { company: 'acme\uD800' }],
    ['country', { country: 'a\uDC00' }],
    ['workplaceType', { workplaceType: '\uD83D' }],
    ['salaryInterval', { salaryMin: '100', salaryInterval: 'YEAR\uD800' }],
  ])('%s: key builds, stays distinct from the replacement character, and is never pre-rendered', (_name, raw) => {
    expect(() => canonicalJobsKey(raw)).not.toThrow();
    const replaced = Object.fromEntries(
      Object.entries(raw).map(([k, v]) => [k, String(v).replace(/[\uD800-\uDFFF]/g, '�')])
    );
    expect(canonicalJobsKey(raw)).not.toBe(canonicalJobsKey(replaced));
    expect(() => isCacheableView(canonicalJobsKey(raw))).not.toThrow();
    expect(isCacheableView(canonicalJobsKey(raw))).toBe(false);
  });

  it('well-formed values keep their exact keys', () => {
    expect(canonicalJobsKey({ company: 'acme', page: 2 })).toBe('jobs?company=acme&page=2');
    expect(canonicalJobsKey({ search: 'rust 🦀' })).toBe(`jobs?page=1&search=${encodeURIComponent('rust 🦀')}`);
  });
});
