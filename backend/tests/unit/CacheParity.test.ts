/**
 * @file Cache-versus-database parity tests
 * @summary Guards BF-019: every published cache body is byte-equivalent to what the DB fallback returns for the same request
 * @tags Testing, Cache, Parity, Publisher, ReadThrough
 */

import zlib from 'zlib';
import { FakeRedis } from '../helpers/fakeRedis';
import { createStatefulPrisma } from '../helpers/prismaFactory';
import { publishCacheGeneration } from '../../src/cache/Publisher';
import { KEY_CURRENT, genKey, detailsShardKey } from '../../src/lib/cache/keys';
import type { PrismaClient } from '@prisma/client';
import { queryJobs, queryJobDetail, computeFacets, queryCompanies, queryCompanyProfile } from '../../src/api/db/queries';
import { ReadThroughService } from '../../src/api/cache/ReadThrough';
import { matchesFilter, toJobListItem, type JobWithListRelations } from '../../src/api/contract';

const jobBase = {
  departmentId: 'eng',
  locationId: 'loc',
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: null,
  salaryInterval: null,
  isRemote: false,
  region: null,
  city: null,
  active: true,
  isListed: true,
  metadata: {},
  department: { name: 'Engineering' },
  location: { name: 'Remote' },
};

function makeJob(n: number) {
  const date = new Date(Date.UTC(2026, 0, 1, 0, n));
  return {
    ...jobBase,
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    ashbyId: `ashby-${n}`,
    title: `Engineer ${n}`,
    companySlug: n % 2 ? 'acme' : 'beta',
    workplaceType: n % 3 ? 'Remote' : 'OnSite',
    employmentType: 'FullTime',
    country: n % 2 ? 'US' : 'CA',
    attrsVersion: n % 4 ? 1 : null,
    experienceMinYears: n % 4 ? n % 13 : null,
    clearanceRequired: n % 4 ? n % 5 === 0 : null,
    contentHash: `hash-${n}`,
    publishedAt: date,
    createdAt: date,
    updatedAt: date,
    company: { name: n % 2 ? 'Acme' : 'Beta', logoUrl: null, slug: n % 2 ? 'acme' : 'beta' },
  };
}

async function readBody(redis: FakeRedis, gen: string, field: string): Promise<any> {
  const raw = await redis.hgetBuffer(genKey(gen), field);
  expect(raw).not.toBeNull();
  return JSON.parse(zlib.gunzipSync(raw as Buffer).toString('utf8'));
}

const asWire = (v: unknown) => JSON.parse(JSON.stringify(v));

describe('Cache and DB response parity (BF-019)', () => {
  let redis: FakeRedis;
  let prisma: any;

  beforeEach(() => {
    redis = new FakeRedis();
    prisma = createStatefulPrisma();
    for (let n = 1; n <= 30; n++) prisma.seed('job', makeJob(n));
    prisma.seed('company', { id: 'a', slug: 'acme', name: 'Acme', status: 'ACTIVE' });
    prisma.seed('company', { id: 'b', slug: 'beta', name: 'Beta', status: 'ACTIVE' });
  });

  async function publish(): Promise<string> {
    const res = await publishCacheGeneration({
      runId: 'parity-run',
      scrapeFinishedAt: '2026-01-01T12:00:00Z',
      prisma,
      redis: redis as any,
    });
    expect(res.status).toBe('published');
    return (await redis.get(KEY_CURRENT)) as string;
  }

  it('jobs pages match the DB path exactly, including meta.hasNext and meta.hasPrev', async () => {
    const gen = await publish();
    for (const page of [1, 2]) {
      const cached = await readBody(redis, gen, `jobs?page=${page}`);
      const db = asWire(await queryJobs(prisma, { page, pageSize: 25 } as any));
      expect(cached.meta).toEqual(db.meta);
      // The stateful Prisma mock ignores skip/take when select is set, so emulate the page window here.
      const dbIds = db.data.map((j: any) => j.id).slice((page - 1) * 25, page * 25);
      expect(cached.data.map((j: any) => j.id)).toEqual(dbIds);
    }
    const page1 = await readBody(redis, gen, 'jobs?page=1');
    expect(page1.meta.hasNext).toBe(true);
    expect(page1.meta.hasPrev).toBe(false);
  });

  it('facets are stored as the bare object the DB path returns', async () => {
    const gen = await publish();
    const cached = await readBody(redis, gen, 'facets');
    expect(cached).toEqual(asWire(await computeFacets(prisma)));
    expect(cached.data).toBeUndefined();
  });

  it('meta is stored bare with the DB-path field set', async () => {
    const gen = await publish();
    const cached = await readBody(redis, gen, 'meta');
    expect(Object.keys(cached).sort()).toEqual(
      ['activeJobs', 'generation', 'hiringCompanies', 'lastScrapeAt', 'withSalary'].sort()
    );
    expect(cached.activeJobs).toBe(30);
    expect(cached.hiringCompanies).toBe(2);
  });

  it('companies pages use the DB-path top-level shape', async () => {
    const gen = await publish();
    const cached = await readBody(redis, gen, 'companies?page=1');
    expect(cached).toEqual(asWire(await queryCompanies(prisma, { page: 1, pageSize: 30 })));
    expect(cached.meta).toBeUndefined();
  });

  it('caches every company page, not just the first 100 companies', async () => {
    const all = Array.from({ length: 250 }, (_, i) => ({
      id: `c${i}`,
      slug: `co-${String(i).padStart(3, '0')}`,
      name: `Company ${String(i).padStart(3, '0')}`,
      status: 'ACTIVE',
    }));
    prisma.company.findMany = jest.fn(async (args: any) => {
      const sorted = [...all].sort((x, y) => x.name.localeCompare(y.name));
      return sorted
        .slice(args.skip ?? 0, (args.skip ?? 0) + (args.take ?? sorted.length))
        .map((c) => ({ ...c, logoUrl: null, _count: { jobs: 0 } }));
    });
    prisma.company.count = jest.fn(async () => all.length);

    const gen = await publish();
    const lastPage = await readBody(redis, gen, 'companies?page=9');
    expect(lastPage.total).toBe(250);
    expect(lastPage.totalPages).toBe(9);
    expect(lastPage.data).toHaveLength(10);
    expect(lastPage.data[9].name).toBe('Company 249');
  });

  it('serves a cache hit with the same body the database fallback would return', async () => {
    const gen = await publish();
    const service = new ReadThroughService();
    service.setRedisClient(redis);
    const res: any = { setHeader: jest.fn() };
    const db = asWire(await computeFacets(prisma));
    const served = await service.serveView('facets', true, res, async () => db);
    expect(res.setHeader).toHaveBeenCalledWith('X-Cache', 'HIT');
    expect(served).toEqual(db);
    expect(gen).toBeDefined();
  });

  it('connects an idle lazyConnect client before the first command instead of falling back', async () => {
    await publish();
    let status = 'wait';
    const connect = jest.fn(async () => {
      status = 'ready';
    });
    const guarded = new Proxy(redis as any, {
      get(target, prop) {
        if (prop === 'status') return status;
        if (prop === 'connect') return connect;
        const value = target[prop];
        if (typeof value !== 'function') return value;
        return (...args: any[]) => {
          if (status !== 'ready') return Promise.reject(new Error("Stream isn't writeable and enableOfflineQueue options is false"));
          return value.apply(target, args);
        };
      },
    });
    const service = new ReadThroughService();
    service.setRedisClient(guarded);
    const res: any = { setHeader: jest.fn() };
    const db = asWire(await computeFacets(prisma));
    const [a, b] = await Promise.all([
      service.serveView('facets', true, res, async () => ({ fromDb: true })),
      service.serveView('facets', true, res, async () => ({ fromDb: true })),
    ]);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(a).toEqual(db);
    expect(b).toEqual(db);
    expect(res.setHeader).toHaveBeenCalledWith('X-Cache', 'HIT');
  });

  it('serves /v1/companies/lv--acme profile via DB path with Lever boardUrl and includes lv--acme in cached companies and facets', async () => {
    prisma.seed('company', {
      id: 'c-lv-acme',
      slug: 'lv--acme',
      name: 'Acme (Lever)',
      source: 'LEVER',
      atsToken: 'acme',
      logoUrl: null,
      status: 'ACTIVE',
      _count: { jobs: 1 },
    });
    const leverPublished = new Date(Date.UTC(2026, 0, 2, 0, 0));
    prisma.seed('job', {
      ...jobBase,
      id: '00000000-0000-4000-8000-000000000901',
      ashbyId: 'lever:77777777-7777-4777-8777-777777777777',
      externalId: '77777777-7777-4777-8777-777777777777',
      source: 'LEVER',
      title: 'Principal Systems Engineer',
      companySlug: 'lv--acme',
      workplaceType: 'Hybrid',
      employmentType: 'FullTime',
      country: 'US',
      contentHash: 'hash-lv-901',
      publishedAt: leverPublished,
      createdAt: leverPublished,
      updatedAt: leverPublished,
      company: {
        name: 'Acme (Lever)',
        logoUrl: null,
        slug: 'lv--acme',
        source: 'LEVER',
        atsToken: 'acme',
      },
    });

    const gen = await publish();
    const cachedCompanies = await readBody(redis, gen, 'companies?page=1');
    const dbCompanies = asWire(await queryCompanies(prisma, { page: 1, pageSize: 30 }));
    expect(cachedCompanies).toEqual(dbCompanies);

    const lvEntry = cachedCompanies.data.find((c: { slug?: string }) => c.slug === 'lv--acme');
    expect(lvEntry).toMatchObject({
      slug: 'lv--acme',
      source: 'lever',
      boardUrl: 'https://jobs.lever.co/acme',
      jobCount: 1,
    });

    const cachedFacets = await readBody(redis, gen, 'facets');
    expect(cachedFacets).toEqual(asWire(await computeFacets(prisma)));
    expect(cachedFacets.sources).toEqual(
      expect.arrayContaining([{ value: 'lever', count: 1 }])
    );

    const service = new ReadThroughService();
    service.setRedisClient(redis);
    const resMiss = { setHeader: jest.fn() };
    const expectedProfile = asWire(await queryCompanyProfile(prisma, 'lv--acme'));
    expect(expectedProfile).toMatchObject({
      slug: 'lv--acme',
      source: 'lever',
      boardUrl: 'https://jobs.lever.co/acme',
      jobCount: 1,
    });

    const servedProfile = await service.serveView(
      'company_profile:lv--acme',
      false,
      resMiss as unknown as Parameters<ReadThroughService['serveView']>[2],
      () => queryCompanyProfile(prisma, 'lv--acme')
    );
    expect(resMiss.setHeader).toHaveBeenCalledWith('X-Cache', 'MISS');
    expect(resMiss.setHeader).toHaveBeenCalledWith('X-Cache-Reason', 'view_not_cached');
    expect(asWire(servedProfile)).toEqual(expectedProfile);
  });

  it('cache body equals DB body with new fields', async () => {
    const gen = await publish();
    const cachedList = await readBody(redis, gen, 'jobs?page=1');
    const dbList = asWire(await queryJobs(prisma, { page: 1, pageSize: 25 }));
    expect(cachedList.data).toHaveLength(25);
    expect(cachedList.data).toEqual(dbList.data.slice(0, 25));

    for (const item of cachedList.data) {
      expect('experienceMinYears' in item).toBe(true);
      expect('clearanceRequired' in item).toBe(true);
    }

    // Check one processed job (n=1) and one unprocessed job (n=4) detail shard against DB path
    for (const n of [1, 4]) {
      const id = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
      const shardRaw = await redis.hgetBuffer(detailsShardKey(id), id);
      expect(shardRaw).not.toBeNull();
      const cachedDetail = JSON.parse(zlib.gunzipSync(shardRaw as Buffer).toString('utf8'));
      const dbDetail = asWire({ data: await queryJobDetail(prisma, id) });
      expect(cachedDetail).toEqual(dbDetail);
    }

    const cachedFacets = await readBody(redis, gen, 'facets');
    expect(cachedFacets).toEqual(asWire(await computeFacets(prisma)));
  });

  describe('L5 US-eligibility, effective remote, and facets parity', () => {
    it('matches Prisma where and matchesFilter on mapped DTOs across inferred-high/low/worldwide/stale-DE/null and country=US&isRemote=true combos', async () => {
      const p = createStatefulPrisma({
        companies: [{ id: 'a', slug: 'acme', name: 'Acme', status: 'ACTIVE' }],
      });
      const seeded = [
        { ...makeJob(101), id: '00000000-0000-4000-8000-000000000101', ashbyId: 'j101', companySlug: 'acme', country: 'US', usEligible: null, usConfidence: null, workplaceType: 'Remote', isRemote: false },
        { ...makeJob(102), id: '00000000-0000-4000-8000-000000000102', ashbyId: 'j102', companySlug: 'acme', country: null, usEligible: true, usConfidence: 'high', workplaceType: null, isRemote: true },
        { ...makeJob(103), id: '00000000-0000-4000-8000-000000000103', ashbyId: 'j103', companySlug: 'acme', country: null, usEligible: true, usConfidence: 'low', workplaceType: 'Hybrid', isRemote: true },
        { ...makeJob(104), id: '00000000-0000-4000-8000-000000000104', ashbyId: 'j104', companySlug: 'acme', country: null, usEligible: false, usConfidence: 'high', workplaceType: 'OnSite', isRemote: false },
        { ...makeJob(105), id: '00000000-0000-4000-8000-000000000105', ashbyId: 'j105', companySlug: 'acme', country: 'DE', usEligible: true, usConfidence: 'high', workplaceType: 'Hybrid', isRemote: true },
        { ...makeJob(106), id: '00000000-0000-4000-8000-000000000106', ashbyId: 'j106', companySlug: 'acme', country: null, usEligible: null, usConfidence: null, workplaceType: 'Remote', isRemote: false },
        { ...makeJob(107), id: '00000000-0000-4000-8000-000000000107', ashbyId: 'j107', companySlug: 'acme', country: null, usEligible: true, usConfidence: 'high', workplaceType: 'Hybrid', isRemote: true },
      ];
      for (const s of seeded) p.seed('job', s);

      const pPrisma = p as unknown as PrismaClient;
      const mappedDtos = seeded.map((s) => toJobListItem(s as unknown as JobWithListRelations));
      const filterUsIds = mappedDtos.filter((d) => matchesFilter(d, { country: 'US' })).map((d) => d.id).sort();
      const dbUs = await queryJobs(pPrisma, { country: 'US', pageSize: 100 });
      expect(dbUs.data.map((d) => d.id).sort()).toEqual(filterUsIds);
      expect(filterUsIds).toEqual([
        '00000000-0000-4000-8000-000000000101',
        '00000000-0000-4000-8000-000000000102',
        '00000000-0000-4000-8000-000000000107',
      ]);
      // Stale DE row with usEligible=true must remain DE, never US
      const deItem = mappedDtos.find((d) => d.id === '00000000-0000-4000-8000-000000000105')!;
      expect(deItem.country).toBe('DE');

      // Published cache country=US matches DB
      const pubRes = await publishCacheGeneration({
        runId: 'l5-parity',
        scrapeFinishedAt: '2026-01-01T12:00:00Z',
        prisma: p,
        redis,
      });
      expect(pubRes.status).toBe('published');
      const cachedUs = (await readBody(redis, pubRes.gen!, 'jobs?country=US&page=1')) as { data: Array<{ id: string }> };
      expect(cachedUs.data.map((d) => d.id).sort()).toEqual(filterUsIds);

      // country=US & isRemote=true combo must exclude Hybrid inferred-high row (107) and match DTO filter
      const dbUsRemote = await queryJobs(pPrisma, { country: 'US', isRemote: 'true', pageSize: 100 });
      const dtoUsRemoteIds = mappedDtos
        .filter((d) => matchesFilter(d, { country: 'US' }) && d.isRemote)
        .map((d) => d.id)
        .sort();
      expect(dbUsRemote.data.map((d) => d.id).sort()).toEqual(dtoUsRemoteIds);
      expect(dtoUsRemoteIds).toEqual([
        '00000000-0000-4000-8000-000000000101',
        '00000000-0000-4000-8000-000000000102',
      ]);
    });

    it('merges inferred-high US into facets.countries, preserves 20-cap + US presence, and satisfies sum(countries)+unknownCountry=total', async () => {
      // Case 1: Fewer than 20 countries, US bucket absent in raw countryGroups (created by inferred-high)
      const p1 = createStatefulPrisma({
        companies: [{ id: 'a', slug: 'acme', name: 'Acme', status: 'ACTIVE' }],
      });
      const rows1 = [
        { ...makeJob(201), id: '00000000-0000-4000-8000-000000000201', ashbyId: 'f1', companySlug: 'acme', country: 'GB', usEligible: null, usConfidence: null },
        { ...makeJob(202), id: '00000000-0000-4000-8000-000000000202', ashbyId: 'f2', companySlug: 'acme', country: 'GB', usEligible: null, usConfidence: null },
        { ...makeJob(203), id: '00000000-0000-4000-8000-000000000203', ashbyId: 'f3', companySlug: 'acme', country: null, usEligible: true, usConfidence: 'high' },
        { ...makeJob(204), id: '00000000-0000-4000-8000-000000000204', ashbyId: 'f4', companySlug: 'acme', country: null, usEligible: true, usConfidence: 'low' },
        { ...makeJob(205), id: '00000000-0000-4000-8000-000000000205', ashbyId: 'f5', companySlug: 'acme', country: null, usEligible: false, usConfidence: 'high' },
        { ...makeJob(206), id: '00000000-0000-4000-8000-000000000206', ashbyId: 'f6', companySlug: 'acme', country: null, usEligible: null, usConfidence: null },
        { ...makeJob(207), id: '00000000-0000-4000-8000-000000000207', ashbyId: 'f7', companySlug: 'acme', country: null, usEligible: true, usConfidence: null },
        // Inactive row must not count
        { ...makeJob(208), id: '00000000-0000-4000-8000-000000000208', ashbyId: 'f8', companySlug: 'acme', country: null, usEligible: true, usConfidence: 'high', active: false },
      ];
      for (const r of rows1) p1.seed('job', r);

      const p1Prisma = p1 as unknown as PrismaClient;
      const facets1 = await computeFacets(p1Prisma);
      const dbUs1 = await queryJobs(p1Prisma, { country: 'US', pageSize: 100 });
      const usBucket1 = facets1.countries.find((c) => c.value === 'US');
      expect(usBucket1).toEqual({ value: 'US', count: 1 });
      expect(usBucket1!.count).toBe(dbUs1.meta.total);
      expect(facets1.unknownCountry).toBe(4);
      const sumCountries = facets1.countries.reduce((acc, c) => acc + c.count, 0);
      expect(sumCountries + facets1.unknownCountry).toBe(7);

      const pub1 = await publishCacheGeneration({
        runId: 'l5-facets-parity',
        scrapeFinishedAt: '2026-01-01T12:00:00Z',
        prisma: p1,
        redis,
      });
      expect(pub1.status).toBe('published');
      const cachedFacets1 = await readBody(redis, pub1.gen!, 'facets');
      expect(cachedFacets1).toEqual(asWire(facets1));

      // Case 2: 22 distinct countries with US at rank 22 -> cap stays 20 and US is kept in top 20
      const p2 = createStatefulPrisma({
        companies: [{ id: 'a', slug: 'acme', name: 'Acme', status: 'ACTIVE' }],
      });
      const codes = ['AA', 'AB', 'AC', 'AD', 'AE', 'AF', 'AG', 'AH', 'AI', 'AJ', 'AK', 'AL', 'AM', 'AN', 'AO', 'AP', 'AQ', 'AR', 'AS', 'AT', 'AU'];
      let seq = 300;
      for (const code of codes) {
        for (let k = 0; k < 2; k++) {
          seq += 1;
          p2.seed('job', { ...makeJob(seq), id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`, ashbyId: `cap-${seq}`, companySlug: 'acme', country: code, usEligible: null, usConfidence: null });
        }
      }
      seq += 1;
      p2.seed('job', { ...makeJob(seq), id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`, ashbyId: `cap-${seq}`, companySlug: 'acme', country: null, usEligible: true, usConfidence: 'high' });

      const facets2 = await computeFacets(p2 as unknown as PrismaClient);
      expect(facets2.countries).toHaveLength(20);
      expect(facets2.countries.find((c) => c.value === 'US')).toEqual({ value: 'US', count: 1 });
    });

    it('computes effective isRemote identically across SQL filter, list DTO, and detail DTO', async () => {
      const p = createStatefulPrisma({
        companies: [{ id: 'a', slug: 'acme', name: 'Acme', status: 'ACTIVE' }],
      });
      const hybridFlag = { ...makeJob(401), id: '00000000-0000-4000-8000-000000000401', ashbyId: 'r1', companySlug: 'acme', workplaceType: 'Hybrid', isRemote: true };
      const nullFlag = { ...makeJob(402), id: '00000000-0000-4000-8000-000000000402', ashbyId: 'r2', companySlug: 'acme', workplaceType: null, isRemote: true };
      const onsiteFlag = { ...makeJob(403), id: '00000000-0000-4000-8000-000000000403', ashbyId: 'r3', companySlug: 'acme', workplaceType: 'OnSite', isRemote: true };
      const remoteNoFlag = { ...makeJob(404), id: '00000000-0000-4000-8000-000000000404', ashbyId: 'r4', companySlug: 'acme', workplaceType: 'Remote', isRemote: false };
      for (const j of [hybridFlag, nullFlag, onsiteFlag, remoteNoFlag]) p.seed('job', j);

      const pPrisma = p as unknown as PrismaClient;
      const listAll = await queryJobs(pPrisma, { pageSize: 100 });
      const listRemote = await queryJobs(pPrisma, { isRemote: 'true', pageSize: 100 });
      expect(listRemote.data.map((j) => j.id).sort()).toEqual([nullFlag.id, remoteNoFlag.id].sort());

      for (const item of listAll.data) {
        const detail = await queryJobDetail(pPrisma, item.id);
        expect(detail).not.toBeNull();
        expect(detail!.isRemote).toBe(item.isRemote);
      }

      const byId = new Map(listAll.data.map((d) => [d.id, d]));
      expect(byId.get(hybridFlag.id)!.isRemote).toBe(false);
      expect(byId.get(nullFlag.id)!.isRemote).toBe(true);
      expect(byId.get(onsiteFlag.id)!.isRemote).toBe(false);
      expect(byId.get(remoteNoFlag.id)!.isRemote).toBe(true);
    });
  });
});
