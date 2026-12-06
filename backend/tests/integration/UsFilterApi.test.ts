/**
 * @file US-Eligibility & Effective-Remote API Integration Tests (real PostgreSQL)
 * @summary Proves country=US inferred-high OR filter, effective isRemote OR filter, 3-valued SQL unknownCountry facets, and Publisher cache parity on real Postgres (L5)
 * @tags tests, integration, api, cache, location, us-eligibility, postgres, L5
 *
 * Runs only when TEST_DATABASE_URL points at a localhost Postgres. A skipped suite is not a pass.
 */

import { execSync } from 'child_process';
import path from 'path';
import zlib from 'zlib';
import { PrismaClient } from '@prisma/client';
import { computeFacets, queryJobDetail, queryJobs } from '../../src/api/db/queries';
import { publishCacheGeneration } from '../../src/cache/Publisher';
import { KEY_CURRENT, detailsShardKey, genKey } from '../../src/lib/cache/keys';
import { FakeRedis } from '../helpers/fakeRedis';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const describeIfDb = TEST_DATABASE_URL ? describe : describe.skip;

const asWire = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

describeIfDb('L5: US-eligibility country filter, effective remote, and facets on real PostgreSQL', () => {
  let prisma: PrismaClient;
  const idsByTitle = new Map<string, string>();

  beforeAll(async () => {
    const url = TEST_DATABASE_URL as string;
    const host = new URL(url).hostname;
    if (host !== 'localhost' && host !== '127.0.0.1') {
      throw new Error(`TEST_DATABASE_URL must point at localhost/127.0.0.1, got host "${host}"`);
    }
    execSync('npx prisma db push --skip-generate --accept-data-loss', {
      cwd: path.resolve(__dirname, '../..'),
      env: { ...process.env, DATABASE_URL: url },
      stdio: 'pipe',
    });

    prisma = new PrismaClient({ datasources: { db: { url } } });
    await prisma.job.deleteMany();
    await prisma.company.deleteMany();
    await prisma.department.deleteMany();
    await prisma.location.deleteMany();

    await prisma.company.create({
      data: { slug: 'us-co', name: 'US Co', source: 'ASHBY', atsToken: 'us-co' },
    });

    const seeds = [
      { title: 'u1-explicit-us-remote', country: 'US', usEligible: null, usConfidence: null, workplaceType: 'Remote', isRemote: false, minute: 1 },
      { title: 'u2-inferred-high-nullwp', country: null, usEligible: true, usConfidence: 'high', workplaceType: null, isRemote: true, minute: 2 },
      { title: 'u3-inferred-high-hybrid', country: null, usEligible: true, usConfidence: 'high', workplaceType: 'Hybrid', isRemote: true, minute: 3 },
      { title: 'u4-inferred-low', country: null, usEligible: true, usConfidence: 'low', workplaceType: 'Remote', isRemote: true, minute: 4 },
      { title: 'u5-not-us-high', country: null, usEligible: false, usConfidence: 'high', workplaceType: 'Remote', isRemote: true, minute: 5 },
      { title: 'u6-stale-de-high', country: 'DE', usEligible: true, usConfidence: 'high', workplaceType: 'OnSite', isRemote: true, minute: 6 },
      { title: 'u7-null-all', country: null, usEligible: null, usConfidence: null, workplaceType: 'OnSite', isRemote: false, minute: 7 },
      { title: 'u8-null-conf', country: null, usEligible: true, usConfidence: null, workplaceType: null, isRemote: false, minute: 8 },
    ];

    await prisma.job.createMany({
      data: seeds.map((s) => ({
        ashbyId: `ashby-${s.title}`,
        source: 'ASHBY',
        externalId: `ashby-${s.title}`,
        title: s.title,
        applyUrl: `https://jobs.ashbyhq.com/us-co/${s.title}/application`,
        companySlug: 'us-co',
        workplaceType: s.workplaceType,
        employmentType: 'FullTime',
        country: s.country,
        usEligible: s.usEligible,
        usConfidence: s.usConfidence,
        isRemote: s.isRemote,
        publishedAt: new Date(Date.UTC(2026, 2, 1, 12, s.minute)),
        metadata: { descriptionHtml: `<p>${s.title}</p>`, descriptionPlain: s.title },
        contentHash: `hash-${s.title}`,
      })),
    });

    const rows = await prisma.job.findMany({ select: { id: true, title: true } });
    for (const row of rows) {
      idsByTitle.set(row.title, row.id);
    }
  }, 120_000);

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  const titlesOf = (items: Array<{ title: string }>): string[] =>
    items.map((j) => j.title).sort();

  it('filters country=US, isRemote=true, and country=US&isRemote=true via effective SQL rules', async () => {
    const usOnly = await queryJobs(prisma, { country: 'US' });
    expect(titlesOf(usOnly.data)).toEqual([
      'u1-explicit-us-remote',
      'u2-inferred-high-nullwp',
      'u3-inferred-high-hybrid',
    ]);
    for (const item of usOnly.data) {
      expect(item.country).toBe('US');
    }

    const remoteOnly = await queryJobs(prisma, { isRemote: 'true' });
    expect(titlesOf(remoteOnly.data)).toEqual([
      'u1-explicit-us-remote',
      'u2-inferred-high-nullwp',
      'u4-inferred-low',
      'u5-not-us-high',
    ]);

    const usRemote = await queryJobs(prisma, { country: 'US', isRemote: 'true' });
    expect(titlesOf(usRemote.data)).toEqual([
      'u1-explicit-us-remote',
      'u2-inferred-high-nullwp',
    ]);
  });

  it('computes facets with merged US count, 3-valued unknownCountry, and total conservation', async () => {
    const facets = await computeFacets(prisma);
    expect(facets.countries).toEqual([
      { value: 'US', count: 3 },
      { value: 'DE', count: 1 },
    ]);
    expect(facets.unknownCountry).toBe(4); // u4, u5, u7, u8 (must include NULL usEligible/usConfidence)
    const sumCountries = facets.countries.reduce((sum, c) => sum + c.count, 0);
    expect(sumCountries + facets.unknownCountry).toBe(8);
  });

  it('maintains cache vs DB parity for country=US, facets, and mapped job details', async () => {
    const redis = new FakeRedis();
    const pub = await publishCacheGeneration({
      prisma,
      redis,
      runId: 'int-l5-us',
      scrapeFinishedAt: '2026-03-01T12:30:00.000Z',
    });
    expect(pub.status).toBe('published');
    const gen = await redis.get(KEY_CURRENT);
    expect(gen).toBeTruthy();

    const cachedUsRaw = await redis.hgetBuffer(genKey(gen!), 'jobs?country=US&page=1');
    expect(cachedUsRaw).not.toBeNull();
    expect(JSON.parse(zlib.gunzipSync(cachedUsRaw!).toString('utf8'))).toEqual(
      asWire(await queryJobs(prisma, { country: 'US' }))
    );

    const cachedFacetsRaw = await redis.hgetBuffer(genKey(gen!), 'facets');
    expect(cachedFacetsRaw).not.toBeNull();
    expect(JSON.parse(zlib.gunzipSync(cachedFacetsRaw!).toString('utf8'))).toEqual(
      asWire(await computeFacets(prisma))
    );

    const u3Id = idsByTitle.get('u3-inferred-high-hybrid')!;
    const detailRaw = await redis.hgetBuffer(detailsShardKey(u3Id), u3Id);
    expect(detailRaw).not.toBeNull();
    const cachedDetail = JSON.parse(zlib.gunzipSync(detailRaw!).toString('utf8'));
    expect(cachedDetail).toEqual(asWire({ data: await queryJobDetail(prisma, u3Id) }));
    expect(cachedDetail.data.country).toBe('US');
    expect(cachedDetail.data.isRemote).toBe(false);
  });
});
