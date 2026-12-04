/**
 * @file Attribute Filters & Cache Parity Integration Tests (real PostgreSQL)
 * @summary Proves experience bucket ranges, unspecified, clearance=required/exclude (IS NOT TRUE), facets, and Publisher cache parity on real Postgres (BF-028)
 * @tags tests, integration, api, cache, job-attributes, postgres, BF-028
 *
 * Runs only when TEST_DATABASE_URL points at a localhost Postgres. A skipped suite is not a pass.
 */

import { execSync } from 'child_process';
import path from 'path';
import zlib from 'zlib';
import { PrismaClient } from '@prisma/client';
import { computeFacets, queryJobDetail, queryJobs } from '../../src/api/db/queries';
import { publishCacheGeneration } from '../../src/cache/Publisher';
import { EXPERIENCE_BUCKETS, type ExperienceBucket } from '../../src/enrichment/buckets';
import { KEY_CURRENT, detailsShardKey, genKey } from '../../src/lib/cache/keys';
import { FakeRedis } from '../helpers/fakeRedis';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const describeIfDb = TEST_DATABASE_URL ? describe : describe.skip;

const asWire = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

describeIfDb('BF-028: experience and clearance filters on real PostgreSQL', () => {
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
      data: { slug: 'attr-co', name: 'Attr Co', source: 'ASHBY', atsToken: 'attr-co' },
    });

    const seeds: Array<{
      title: string;
      attrsVersion: number | null;
      experienceMinYears: number | null;
      clearanceRequired: boolean | null;
      workplaceType: string;
      minute: number;
    }> = [
      { title: 'j1', attrsVersion: 1, experienceMinYears: 1, clearanceRequired: false, workplaceType: 'Remote', minute: 1 },
      { title: 'j2', attrsVersion: 1, experienceMinYears: 4, clearanceRequired: true, workplaceType: 'OnSite', minute: 2 },
      { title: 'j3', attrsVersion: 1, experienceMinYears: 7, clearanceRequired: false, workplaceType: 'Remote', minute: 3 },
      { title: 'j4', attrsVersion: 1, experienceMinYears: 12, clearanceRequired: true, workplaceType: 'Remote', minute: 4 },
      { title: 'j5', attrsVersion: 1, experienceMinYears: null, clearanceRequired: false, workplaceType: 'Remote', minute: 5 },
      { title: 'j6', attrsVersion: null, experienceMinYears: null, clearanceRequired: null, workplaceType: 'Remote', minute: 6 },
      { title: 'j7', attrsVersion: 1, experienceMinYears: 3, clearanceRequired: false, workplaceType: 'Hybrid', minute: 7 },
      { title: 'j8', attrsVersion: 1, experienceMinYears: 10, clearanceRequired: false, workplaceType: 'OnSite', minute: 8 },
      { title: 'j9', attrsVersion: null, experienceMinYears: null, clearanceRequired: null, workplaceType: 'OnSite', minute: 9 },
    ];

    await prisma.job.createMany({
      data: seeds.map((s) => ({
        ashbyId: `ashby-${s.title}`,
        source: 'ASHBY',
        externalId: `ashby-${s.title}`,
        title: s.title,
        applyUrl: `https://jobs.ashbyhq.com/attr-co/${s.title}/application`,
        companySlug: 'attr-co',
        workplaceType: s.workplaceType,
        employmentType: 'FullTime',
        country: 'US',
        publishedAt: new Date(Date.UTC(2026, 2, 1, 12, s.minute)),
        metadata: { descriptionHtml: `<p>${s.title}</p>`, descriptionPlain: s.title },
        contentHash: `hash-${s.title}`,
        attrsVersion: s.attrsVersion,
        experienceMinYears: s.experienceMinYears,
        clearanceRequired: s.clearanceRequired,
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

  it('exclude keeps unprocessed jobs', async () => {
    const excluded = await queryJobs(prisma, { clearance: 'exclude' });
    expect(titlesOf(excluded.data)).toEqual(['j1', 'j3', 'j5', 'j6', 'j7', 'j8', 'j9']);
    expect(excluded.meta.total).toBe(7);

    const required = await queryJobs(prisma, { clearance: 'required' });
    expect(titlesOf(required.data)).toEqual(['j2', 'j4']);
    expect(required.meta.total).toBe(2);
  });

  it('experience OR within, AND across', async () => {
    const res = await queryJobs(prisma, {
      experience: ['0-2', '10plus'],
      workplaceType: 'Remote',
    });
    expect(titlesOf(res.data)).toEqual(['j1', 'j4']);
  });

  it('unspecified means processed with no years', async () => {
    const res = await queryJobs(prisma, { experience: ['unspecified'] });
    expect(titlesOf(res.data)).toEqual(['j5']);
  });

  it('bucket edges', async () => {
    expect(titlesOf((await queryJobs(prisma, { experience: ['3-5'] })).data)).toEqual(['j2', 'j7']);
    expect(titlesOf((await queryJobs(prisma, { experience: ['10plus'] })).data)).toEqual(['j4', 'j8']);
    expect(titlesOf((await queryJobs(prisma, { experience: ['6-9'] })).data)).toEqual(['j3']);
  });

  it('facets include experience buckets', async () => {
    const facets = await computeFacets(prisma);
    expect(facets.experience).toEqual({
      '0-2': 1,
      '3-5': 2,
      '6-9': 1,
      '10plus': 2,
      unspecified: 1,
    });
    expect(Object.keys(facets.experience)).toEqual([...EXPERIENCE_BUCKETS]);
    expect(facets.clearance).toEqual({ required: 2, exclude: 7 });

    const excludeQuery = await queryJobs(prisma, { clearance: 'exclude' });
    expect(facets.clearance.exclude).toBe(excludeQuery.meta.total);
  });

  it('pre-rendered attribute views equal the DB path', async () => {
    const redis = new FakeRedis();
    const pub = await publishCacheGeneration({
      prisma,
      redis,
      runId: 'int-attr-views',
      scrapeFinishedAt: '2026-03-01T12:30:00.000Z',
    });
    expect(pub.status).toBe('published');
    const gen = await redis.get(KEY_CURRENT);
    expect(gen).toBeTruthy();

    const views: Array<{ field: string; params: { experience?: ExperienceBucket[]; clearance?: 'required' | 'exclude' } }> = [
      ...EXPERIENCE_BUCKETS.map((bucket) => ({
        field: `jobs?experience=${bucket}&page=1`,
        params: { experience: [bucket] },
      })),
      { field: 'jobs?clearance=required&page=1', params: { clearance: 'required' } },
      { field: 'jobs?clearance=exclude&page=1', params: { clearance: 'exclude' } },
    ];

    for (const view of views) {
      const raw = await redis.hgetBuffer(genKey(gen!), view.field);
      expect(raw).not.toBeNull();
      const cached = JSON.parse(zlib.gunzipSync(raw as Buffer).toString('utf8'));
      const db = asWire(await queryJobs(prisma, view.params));
      expect(cached).toEqual(db);
    }

    const j6Id = idsByTitle.get('j6')!;
    const shardRaw = await redis.hgetBuffer(detailsShardKey(j6Id), j6Id);
    expect(shardRaw).not.toBeNull();
    const cachedDetail = JSON.parse(zlib.gunzipSync(shardRaw as Buffer).toString('utf8'));
    const dbDetail = asWire({ data: await queryJobDetail(prisma, j6Id) });
    expect(cachedDetail).toEqual(dbDetail);
    expect(cachedDetail.data.experienceMinYears).toBeNull();
    expect(cachedDetail.data.clearanceRequired).toBeNull();
  });
});
