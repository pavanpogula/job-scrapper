/**
 * @file Unit tests for Redis Cache Publisher and Cache CLI helpers
 * @summary Validates publishCacheGeneration, sanity gate, detail diffing, atomic swap, and CLI utilities
 * @tags Testing, Cache, Publisher, Redis, SanityGate
 */

import { FakeRedis } from '../helpers/fakeRedis';
import { createStatefulPrisma } from '../helpers/prismaFactory';
import {
  publishCacheGeneration,
  recordScrapeFinished,
  runCacheStatus,
  runCachePurgeLegacy,
  CachePublishResult,
} from '../../src/cache/Publisher';
import {
  attrsFingerprint,
  detailIndexValue,
  type DetailIndexRow,
} from '../../src/cache/detailIndex';
import { EXPERIENCE_BUCKETS } from '../../src/enrichment/buckets';
import {
  KEY_CURRENT,
  KEY_DETAILS_INDEX,
  KEY_LAST_SCRAPE_AT,
  KEY_LAST_PUBLISH,
  KEY_LOCK_PUBLISH,
  genKey,
  detailsShardKey,
} from '../../src/lib/cache/keys';
import zlib from 'zlib';

describe('Publisher - publishCacheGeneration (P2-T03)', () => {
  let fakeRedis: FakeRedis;
  let mockPrisma: any;

  beforeEach(() => {
    fakeRedis = new FakeRedis();
    mockPrisma = createStatefulPrisma();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const sampleJobs = [
    {
      id: '11111111-1111-1111-1111-111111111111',
      ashbyId: 'ashby-1',
      title: 'Senior Frontend Engineer',
      companySlug: 'acme',
      departmentId: 'eng',
      locationId: 'loc-ny',
      salaryMin: 120000,
      salaryMax: 160000,
      salaryCurrency: 'USD',
      salaryInterval: 'YEAR',
      isRemote: true,
      workplaceType: 'Remote',
      employmentType: 'FullTime',
      country: 'US',
      region: 'NY',
      city: 'New York',
      active: true,
      isListed: true,
      contentHash: 'hash-1',
      publishedAt: new Date('2026-01-01T10:00:00Z'),
      createdAt: new Date('2026-01-01T10:00:00Z'),
      updatedAt: new Date('2026-01-01T10:00:00Z'),
      metadata: { descriptionHtml: '<p>Great job</p>' },
      company: { name: 'Acme Corp', logoUrl: 'https://logo.png', slug: 'acme' },
      department: { name: 'Engineering' },
      location: { name: 'New York' },
    },
    {
      id: '22222222-2222-2222-2222-222222222222',
      ashbyId: 'ashby-2',
      title: 'Backend Engineer',
      companySlug: 'beta',
      departmentId: 'eng',
      locationId: 'loc-sf',
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      salaryInterval: null,
      isRemote: false,
      workplaceType: 'OnSite',
      employmentType: 'Contract',
      country: 'CA',
      region: 'ON',
      city: 'Toronto',
      active: true,
      isListed: true,
      contentHash: 'hash-2',
      publishedAt: new Date('2026-01-02T10:00:00Z'),
      createdAt: new Date('2026-01-02T10:00:00Z'),
      updatedAt: new Date('2026-01-02T10:00:00Z'),
      metadata: { descriptionHtml: '<p>Backend work</p>' },
      company: { name: 'Beta Ltd', logoUrl: 'https://logo2.png', slug: 'beta' },
      department: { name: 'Engineering' },
      location: { name: 'Toronto' },
    },
  ];

  it('skips publication when REDIS_URL is not configured and no redis client is provided', async () => {
    const prevEnv = process.env.REDIS_URL;
    delete process.env.REDIS_URL;
    try {
      const res = await publishCacheGeneration({
        runId: 'run-no-redis',
        scrapeFinishedAt: '2026-01-01T12:00:00Z',
        prisma: mockPrisma,
      });
      expect(res.status).toBe('skipped_not_configured');
      expect(res.attempted).toBe(false);
    } finally {
      process.env.REDIS_URL = prevEnv;
    }
  });

  it('skips publication when publish lock is held by another process', async () => {
    await fakeRedis.set(KEY_LOCK_PUBLISH, 'other-run', 'PX', 900000, 'NX');

    const res = await publishCacheGeneration({
      runId: 'my-run',
      scrapeFinishedAt: '2026-01-01T12:00:00Z',
      prisma: mockPrisma,
      redis: fakeRedis,
    });

    expect(res.status).toBe('skipped_locked');
    expect(res.attempted).toBe(true);
  });

  it('performs dry-run without writing any keys to Redis', async () => {
    for (const job of sampleJobs) {
      mockPrisma.seed('job', job);
    }
    mockPrisma.seed('company', { id: 'acme-id', slug: 'acme', name: 'Acme Corp', status: 'ACTIVE' });
    mockPrisma.seed('company', { id: 'beta-id', slug: 'beta', name: 'Beta Ltd', status: 'ACTIVE' });

    const initialKeyCount = (await fakeRedis.dbsize());

    const res = await publishCacheGeneration({
      runId: 'dry-run-123',
      scrapeFinishedAt: '2026-01-01T12:00:00Z',
      prisma: mockPrisma,
      redis: fakeRedis,
      dryRun: true,
    });

    expect(res.status).toBe('published');
    expect(res.jobCount).toBe(2);
    expect(res.companiesWithJobs).toBe(2);
    expect(await fakeRedis.dbsize()).toBe(initialKeyCount);
    expect(await fakeRedis.get(KEY_CURRENT)).toBeNull();
  });

  it('publishes a full cache generation and executes atomic swap', async () => {
    for (const job of sampleJobs) {
      mockPrisma.seed('job', job);
    }
    mockPrisma.seed('company', { id: 'acme-id', slug: 'acme', name: 'Acme Corp', status: 'ACTIVE' });
    mockPrisma.seed('company', { id: 'beta-id', slug: 'beta', name: 'Beta Ltd', status: 'ACTIVE' });

    const res = await publishCacheGeneration({
      runId: 'full-run-1',
      scrapeFinishedAt: '2026-01-01T12:00:00Z',
      prisma: mockPrisma,
      redis: fakeRedis,
    });

    expect(res.status).toBe('published');
    expect(res.gen).toBeDefined();

    // Verify current pointer points to generation
    const current = await fakeRedis.get(KEY_CURRENT);
    expect(current).toBe(res.gen);

    // Verify manifest
    const manifestRaw = await fakeRedis.hget(genKey(res.gen!), '__manifest');
    expect(manifestRaw).toBeDefined();
    const manifest = JSON.parse(manifestRaw!);
    expect(manifest.gen).toBe(res.gen);
    expect(manifest.views.default.total).toBe(2);

    // Verify default view page 1 exists and gunzips to valid JSON
    const page1Raw = await fakeRedis.hgetBuffer(genKey(res.gen!), 'jobs?page=1');
    expect(page1Raw).toBeDefined();
    const page1 = JSON.parse(zlib.gunzipSync(page1Raw!).toString('utf8'));
    expect(page1.data).toHaveLength(2);
    expect(page1.meta.total).toBe(2);

    // Verify details index was written
    const indexRaw = await fakeRedis.hgetall(KEY_DETAILS_INDEX);
    expect(indexRaw[sampleJobs[0].id]).toBe(
      detailIndexValue({
        contentHash: sampleJobs[0].contentHash,
        attrsVersion: null,
        experienceMinYears: null,
        clearanceRequired: null,
      })
    );
    expect(indexRaw[sampleJobs[1].id]).toBe(
      detailIndexValue({
        contentHash: sampleJobs[1].contentHash,
        attrsVersion: null,
        experienceMinYears: null,
        clearanceRequired: null,
      })
    );

    // Verify detail was written to shard
    const shard0Key = detailsShardKey(sampleJobs[0].id);
    const detailRaw = await fakeRedis.hgetBuffer(shard0Key, sampleJobs[0].id);
    expect(detailRaw).toBeDefined();
    const detail = JSON.parse(zlib.gunzipSync(detailRaw!).toString('utf8'));
    expect(detail.data.title).toBe(sampleJobs[0].title);

    // Verify last scrape and last publish metadata
    expect(await fakeRedis.get(KEY_LAST_SCRAPE_AT)).toBe('2026-01-01T12:00:00Z');
    const lastPubRaw = await fakeRedis.get(KEY_LAST_PUBLISH);
    expect(lastPubRaw).toBeDefined();
    const lastPub = JSON.parse(lastPubRaw!);
    expect(lastPub.gen).toBe(res.gen);
    expect(lastPub.jobCount).toBe(2);

    // Verify publish lock was released
    expect(await fakeRedis.get(KEY_LOCK_PUBLISH)).toBeNull();
  });

  describe('Sanity Gate (GAP-SCR-18)', () => {
    it('trips sanity gate when active jobs drop by > 30% from last publish', async () => {
      // Seed previous publish metadata indicating 100 jobs and 10 companies
      await fakeRedis.set(
        KEY_LAST_PUBLISH,
        JSON.stringify({
          gen: 'old-gen',
          jobCount: 100,
          companiesWithJobs: 10,
        })
      );
      await fakeRedis.set(KEY_CURRENT, 'old-gen');

      // Provide only 60 active jobs (40% drop > 30% limit)
      for (let i = 0; i < 60; i++) {
        mockPrisma.seed('job', {
          ...sampleJobs[0],
          id: `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`,
          ashbyId: `ashby-${i}`,
          contentHash: `hash-${i}`,
        });
      }

      const res = await publishCacheGeneration({
        runId: 'gated-run',
        scrapeFinishedAt: '2026-01-01T12:00:00Z',
        prisma: mockPrisma,
        redis: fakeRedis,
      });

      expect(res.status).toBe('gated');
      expect(await fakeRedis.get(KEY_CURRENT)).toBe('old-gen'); // Unchanged
      expect(await fakeRedis.get(KEY_LAST_SCRAPE_AT)).toBe('2026-01-01T12:00:00Z'); // Scrape time still recorded
      expect(await fakeRedis.get(KEY_LOCK_PUBLISH)).toBeNull(); // Lock released
    });

    it('bypasses sanity gate when force option is true', async () => {
      await fakeRedis.set(
        KEY_LAST_PUBLISH,
        JSON.stringify({
          gen: 'old-gen',
          jobCount: 100,
          companiesWithJobs: 10,
        })
      );
      await fakeRedis.set(KEY_CURRENT, 'old-gen');

      // Provide only 10 jobs (90% drop)
      for (let i = 0; i < 10; i++) {
        mockPrisma.seed('job', {
          ...sampleJobs[0],
          id: `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`,
          ashbyId: `ashby-${i}`,
          contentHash: `hash-${i}`,
        });
      }

      const res = await publishCacheGeneration({
        runId: 'force-run',
        scrapeFinishedAt: '2026-01-01T12:00:00Z',
        prisma: mockPrisma,
        redis: fakeRedis,
        force: true,
      });

      expect(res.status).toBe('published');
      expect(await fakeRedis.get(KEY_CURRENT)).toBe(res.gen);
    });

    it('trips per-source sanity gate when a source with baseline >= 100 drops > 30%', async () => {
      // Baseline: Ashby 200 jobs, Greenhouse 150 jobs (total 350)
      await fakeRedis.set(
        KEY_LAST_PUBLISH,
        JSON.stringify({
          gen: 'old-gen',
          jobCount: 350,
          companiesWithJobs: 20,
          bySource: {
            ashby: 200,
            greenhouse: 150,
          },
        })
      );
      await fakeRedis.set(KEY_CURRENT, 'old-gen');

      // Now Ashby has 200 jobs (100%), but Greenhouse drops to 90 jobs (40% drop > 30% limit)
      // Total jobs: 290 (82.8% of 350, so global gate does not trip)
      for (let i = 0; i < 200; i++) {
        mockPrisma.seed('job', {
          ...sampleJobs[0],
          id: `10000000-0000-0000-0000-${String(i).padStart(12, '0')}`,
          ashbyId: `ashby-${i}`,
          source: 'ASHBY',
          contentHash: `hash-a-${i}`,
        });
      }
      for (let i = 0; i < 90; i++) {
        mockPrisma.seed('job', {
          ...sampleJobs[0],
          id: `20000000-0000-0000-0000-${String(i).padStart(12, '0')}`,
          ashbyId: `greenhouse:${i}`,
          source: 'GREENHOUSE',
          contentHash: `hash-g-${i}`,
        });
      }

      const res = await publishCacheGeneration({
        runId: 'per-source-gated-run',
        scrapeFinishedAt: '2026-01-01T12:00:00Z',
        prisma: mockPrisma,
        redis: fakeRedis,
      });

      expect(res.status).toBe('gated');
      expect(await fakeRedis.get(KEY_CURRENT)).toBe('old-gen');
    });

    it('does not gate for a new source with no previous baseline or baseline < 100', async () => {
      // Previous publish had only Ashby (no Greenhouse baseline)
      await fakeRedis.set(
        KEY_LAST_PUBLISH,
        JSON.stringify({
          gen: 'old-gen',
          jobCount: 200,
          companiesWithJobs: 1,
          bySource: {
            ashby: 200,
          },
        })
      );
      await fakeRedis.set(KEY_CURRENT, 'old-gen');

      // Now Ashby has 190 jobs (stable), and Greenhouse has 10 jobs (newly introduced)
      for (let i = 0; i < 190; i++) {
        mockPrisma.seed('job', {
          ...sampleJobs[0],
          id: `10000000-0000-0000-0000-${String(i).padStart(12, '0')}`,
          ashbyId: `ashby-${i}`,
          source: 'ASHBY',
          contentHash: `hash-a-${i}`,
        });
      }
      for (let i = 0; i < 10; i++) {
        mockPrisma.seed('job', {
          ...sampleJobs[0],
          id: `20000000-0000-0000-0000-${String(i).padStart(12, '0')}`,
          ashbyId: `greenhouse:${i}`,
          source: 'GREENHOUSE',
          contentHash: `hash-g-${i}`,
        });
      }

      const res = await publishCacheGeneration({
        runId: 'new-source-run',
        scrapeFinishedAt: '2026-01-01T12:00:00Z',
        prisma: mockPrisma,
        redis: fakeRedis,
      });

      expect(res.status).toBe('published');
      expect(res.bySource).toEqual({ ashby: 190, greenhouse: 10 });
    });

    it('trips the per-source gate when Lever with baseline >= 100 drops > 30%, and does not gate a first Lever publish', async () => {
      await fakeRedis.set(
        KEY_LAST_PUBLISH,
        JSON.stringify({
          gen: 'old-gen',
          jobCount: 350,
          companiesWithJobs: 20,
          bySource: { ashby: 200, lever: 150 },
        })
      );
      await fakeRedis.set(KEY_CURRENT, 'old-gen');
      for (let i = 0; i < 200; i++) {
        mockPrisma.seed('job', {
          ...sampleJobs[0],
          id: `10000000-0000-0000-0000-${String(i).padStart(12, '0')}`,
          ashbyId: `ashby-${i}`,
          source: 'ASHBY',
          contentHash: `hash-a-${i}`,
        });
      }
      for (let i = 0; i < 90; i++) {
        mockPrisma.seed('job', {
          ...sampleJobs[0],
          id: `30000000-0000-0000-0000-${String(i).padStart(12, '0')}`,
          ashbyId: `lever:00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
          source: 'LEVER',
          contentHash: `hash-l-${i}`,
        });
      }

      const gated = await publishCacheGeneration({
        runId: 'lever-gated-run',
        scrapeFinishedAt: '2026-01-01T12:00:00Z',
        prisma: mockPrisma,
        redis: fakeRedis,
      });
      expect(gated.status).toBe('gated');
      expect(await fakeRedis.get(KEY_CURRENT)).toBe('old-gen');

      // First Lever publish: previous baseline has no Lever entry, so the same 90 Lever jobs must not gate
      await fakeRedis.set(
        KEY_LAST_PUBLISH,
        JSON.stringify({ gen: 'old-gen', jobCount: 200, companiesWithJobs: 1, bySource: { ashby: 200 } })
      );
      const first = await publishCacheGeneration({
        runId: 'lever-first-run',
        scrapeFinishedAt: '2026-01-01T13:00:00Z',
        prisma: mockPrisma,
        redis: fakeRedis,
      });
      expect(first.status).toBe('published');
      expect(first.bySource).toEqual({ ashby: 200, lever: 90 });
    });
  });

  describe('Detail Diffing and Purging', () => {
    it('purges removed jobs from details shards and details index', async () => {
      const removedId = '99999999-9999-9999-9999-999999999999';
      const removedShard = detailsShardKey(removedId);

      // Pre-seed index and shard with old job
      await fakeRedis.hset(KEY_DETAILS_INDEX, removedId, 'old-hash');
      await fakeRedis.hset(removedShard, removedId, Buffer.from('old-data'));

      mockPrisma.seed('job', sampleJobs[0]);
      mockPrisma.seed('company', { id: 'acme-id', slug: 'acme', name: 'Acme Corp', status: 'ACTIVE' });

      const res = await publishCacheGeneration({
        runId: 'diff-purge-run',
        scrapeFinishedAt: '2026-01-01T12:00:00Z',
        prisma: mockPrisma,
        redis: fakeRedis,
      });

      expect(res.status).toBe('published');
      expect(res.detailsDeleted).toBe(1);

      // Verify removed job is gone from index and shard
      expect(await fakeRedis.hget(KEY_DETAILS_INDEX, removedId)).toBeNull();
      expect(await fakeRedis.hget(removedShard, removedId)).toBeNull();
    });

    it('detail rewritten when attrs change', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'], now: new Date('2026-01-07T12:00:00Z') });

      mockPrisma.seed('job', {
        ...sampleJobs[0],
        attrsVersion: 1,
        experienceMinYears: 5,
        clearanceRequired: false,
      });
      mockPrisma.seed('job', {
        ...sampleJobs[1],
        attrsVersion: 1,
        experienceMinYears: 5,
        clearanceRequired: false,
      });
      mockPrisma.seed('company', { id: 'acme-id', slug: 'acme', name: 'Acme Corp', status: 'ACTIVE' });
      mockPrisma.seed('company', { id: 'beta-id', slug: 'beta', name: 'Beta Ltd', status: 'ACTIVE' });

      const first = await publishCacheGeneration({
        runId: 'attrs-run-1',
        scrapeFinishedAt: '2026-01-07T12:00:00Z',
        prisma: mockPrisma,
        redis: fakeRedis,
      });
      expect(first.status).toBe('published');
      expect(first.detailsWritten).toBe(2);

      // Re-seed job 1 with updated experienceMinYears, same ashbyId and contentHash
      mockPrisma.seed('job', {
        ...sampleJobs[0],
        attrsVersion: 1,
        experienceMinYears: 7,
        clearanceRequired: false,
      });

      const second = await publishCacheGeneration({
        runId: 'attrs-run-2',
        scrapeFinishedAt: '2026-01-07T13:00:00Z',
        prisma: mockPrisma,
        redis: fakeRedis,
      });
      expect(second.status).toBe('published');
      expect(second.detailsWritten).toBe(1);

      const shardRaw = await fakeRedis.hgetBuffer(detailsShardKey(sampleJobs[0].id), sampleJobs[0].id);
      expect(shardRaw).not.toBeNull();
      const detailBody = JSON.parse(zlib.gunzipSync(shardRaw!).toString('utf8'));
      expect(detailBody.data.experienceMinYears).toBe(7);

      const indexRaw = await fakeRedis.hgetall(KEY_DETAILS_INDEX);
      expect(indexRaw[sampleJobs[0].id]).toBe(
        `hash-1:${attrsFingerprint({ attrsVersion: 1, experienceMinYears: 7, clearanceRequired: false })}`
      );

      const third = await publishCacheGeneration({
        runId: 'attrs-run-3',
        scrapeFinishedAt: '2026-01-07T14:00:00Z',
        prisma: mockPrisma,
        redis: fakeRedis,
      });
      expect(third.status).toBe('published');
      expect(third.detailsWritten).toBe(0);
    });

    it('legacy bare-contentHash index rewrites every detail once', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'], now: new Date('2026-01-07T12:00:00Z') });

      for (const job of sampleJobs) {
        mockPrisma.seed('job', job);
        await fakeRedis.hset(KEY_DETAILS_INDEX, job.id, job.contentHash);
      }
      mockPrisma.seed('company', { id: 'acme-id', slug: 'acme', name: 'Acme Corp', status: 'ACTIVE' });
      mockPrisma.seed('company', { id: 'beta-id', slug: 'beta', name: 'Beta Ltd', status: 'ACTIVE' });

      const first = await publishCacheGeneration({
        runId: 'legacy-index-1',
        scrapeFinishedAt: '2026-01-07T12:00:00Z',
        prisma: mockPrisma,
        redis: fakeRedis,
      });
      expect(first.status).toBe('published');
      expect(first.detailsWritten).toBe(2);

      const second = await publishCacheGeneration({
        runId: 'legacy-index-2',
        scrapeFinishedAt: '2026-01-07T13:00:00Z',
        prisma: mockPrisma,
        redis: fakeRedis,
      });
      expect(second.status).toBe('published');
      expect(second.detailsWritten).toBe(0);
    });

    it('publishes the seven attribute views with manifest entries', async () => {
      const attrJobs = [
        { ...sampleJobs[0], id: '00000000-0000-4000-8000-000000000101', ashbyId: 'a-101', title: 'J-0-2', attrsVersion: 1, experienceMinYears: 1, clearanceRequired: false },
        { ...sampleJobs[0], id: '00000000-0000-4000-8000-000000000102', ashbyId: 'a-102', title: 'J-3-5', attrsVersion: 1, experienceMinYears: 4, clearanceRequired: true },
        { ...sampleJobs[0], id: '00000000-0000-4000-8000-000000000103', ashbyId: 'a-103', title: 'J-6-9', attrsVersion: 1, experienceMinYears: 7, clearanceRequired: false },
        { ...sampleJobs[0], id: '00000000-0000-4000-8000-000000000104', ashbyId: 'a-104', title: 'J-10plus', attrsVersion: 1, experienceMinYears: 12, clearanceRequired: true },
        { ...sampleJobs[0], id: '00000000-0000-4000-8000-000000000105', ashbyId: 'a-105', title: 'J-unspec', attrsVersion: 1, experienceMinYears: null, clearanceRequired: false },
        { ...sampleJobs[0], id: '00000000-0000-4000-8000-000000000106', ashbyId: 'a-106', title: 'J-unproc', attrsVersion: null, experienceMinYears: null, clearanceRequired: null },
      ];
      for (const j of attrJobs) mockPrisma.seed('job', j);
      mockPrisma.seed('company', { id: 'acme-id', slug: 'acme', name: 'Acme Corp', status: 'ACTIVE' });

      const res = await publishCacheGeneration({
        runId: 'attr-views-run',
        scrapeFinishedAt: '2026-01-07T12:00:00Z',
        prisma: mockPrisma,
        redis: fakeRedis,
      });
      expect(res.status).toBe('published');

      const manifestRaw = await fakeRedis.hget(genKey(res.gen!), '__manifest');
      const manifest = JSON.parse(manifestRaw!);
      for (const bucket of EXPERIENCE_BUCKETS) {
        expect(manifest.views[`experience=${bucket}`]).toBeDefined();
      }
      expect(manifest.views['clearance=required']).toBeDefined();
      expect(manifest.views['clearance=exclude']).toBeDefined();

      const tenPlusRaw = await fakeRedis.hgetBuffer(genKey(res.gen!), 'jobs?experience=10plus&page=1');
      const tenPlusBody = JSON.parse(zlib.gunzipSync(tenPlusRaw!).toString('utf8'));
      expect(tenPlusBody.data.map((j: { id: string }) => j.id)).toEqual(['00000000-0000-4000-8000-000000000104']);

      const unspecRaw = await fakeRedis.hgetBuffer(genKey(res.gen!), 'jobs?experience=unspecified&page=1');
      const unspecBody = JSON.parse(zlib.gunzipSync(unspecRaw!).toString('utf8'));
      expect(unspecBody.data.map((j: { id: string }) => j.id)).toEqual(['00000000-0000-4000-8000-000000000105']);

      const excludeRaw = await fakeRedis.hgetBuffer(genKey(res.gen!), 'jobs?clearance=exclude&page=1');
      const excludeBody = JSON.parse(zlib.gunzipSync(excludeRaw!).toString('utf8'));
      expect(excludeBody.data.map((j: { id: string }) => j.id)).toContain('00000000-0000-4000-8000-000000000106');
      expect(excludeBody.data).toHaveLength(4);
    });
  });

  describe('detailIndex (BF-028)', () => {
    it('computes deterministic 12-char sha256 attribute fingerprints and composite index values', () => {
      expect(attrsFingerprint({ attrsVersion: null, experienceMinYears: null, clearanceRequired: null })).toBe(
        '919c9fc98db9'
      );
      expect(attrsFingerprint({ attrsVersion: 1, experienceMinYears: 5, clearanceRequired: true })).toBe(
        '0e7e3fdf5922'
      );
      expect(attrsFingerprint({ attrsVersion: 1, experienceMinYears: null, clearanceRequired: false })).toBe(
        'bc6d5587bbbc'
      );
      expect(
        detailIndexValue({
          contentHash: 'hash-1',
          attrsVersion: 1,
          experienceMinYears: 5,
          clearanceRequired: true,
        })
      ).toBe('hash-1:0e7e3fdf5922');
    });

    it('missing attribute keys fingerprint like nulls', () => {
      expect(attrsFingerprint({} as unknown as Omit<DetailIndexRow, 'contentHash'>)).toBe('919c9fc98db9');
    });

    it('keeps legacy fingerprint unchanged when country is explicit/null-non-US and effectiveIsRemote matches Boolean(isRemote)', () => {
      expect(
        attrsFingerprint({
          attrsVersion: 1,
          experienceMinYears: 5,
          clearanceRequired: true,
          country: 'US',
          usEligible: true,
          usConfidence: 'high',
          workplaceType: 'Remote',
          isRemote: true,
        })
      ).toBe('0e7e3fdf5922');

      expect(
        attrsFingerprint({
          attrsVersion: null,
          experienceMinYears: null,
          clearanceRequired: null,
          country: null,
          usEligible: true,
          usConfidence: 'low',
          workplaceType: 'OnSite',
          isRemote: false,
        })
      ).toBe('919c9fc98db9');
    });

    it('rewrites cached detail on effective-country flip, workplaceType flip, or isRemote flip without rewriting unrelated rows', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'], now: new Date('2026-01-07T12:00:00Z') });

      const jUs = {
        ...sampleJobs[0],
        id: '00000000-0000-4000-8000-000000000201',
        ashbyId: 'ashby-201',
        country: null as string | null,
        usEligible: null as boolean | null,
        usConfidence: null as string | null,
        workplaceType: 'Remote',
        isRemote: true,
      };
      const jWorkplace = {
        ...sampleJobs[0],
        id: '00000000-0000-4000-8000-000000000202',
        ashbyId: 'ashby-202',
        country: 'CA',
        workplaceType: 'Hybrid',
        isRemote: true,
      };
      const jIsRemote = {
        ...sampleJobs[1],
        id: '00000000-0000-4000-8000-000000000203',
        ashbyId: 'ashby-203',
        country: 'DE',
        workplaceType: 'Hybrid' as string | null,
        isRemote: true,
      };
      const jUnrelated = {
        ...sampleJobs[1],
        id: '00000000-0000-4000-8000-000000000204',
        ashbyId: 'ashby-204',
        country: 'FR',
        workplaceType: 'OnSite',
        isRemote: false,
      };

      for (const j of [jUs, jWorkplace, jIsRemote, jUnrelated]) mockPrisma.seed('job', j);
      mockPrisma.seed('company', { id: 'acme-id', slug: 'acme', name: 'Acme Corp', status: 'ACTIVE' });
      mockPrisma.seed('company', { id: 'beta-id', slug: 'beta', name: 'Beta Ltd', status: 'ACTIVE' });

      const baseline = await publishCacheGeneration({
        runId: 'l5-detail-1',
        scrapeFinishedAt: '2026-01-07T12:00:00Z',
        prisma: mockPrisma,
        redis: fakeRedis,
      });
      expect(baseline.detailsWritten).toBe(4);
      const unrelatedIdxBefore = await fakeRedis.hget(KEY_DETAILS_INDEX, jUnrelated.id);

      // 1. Flip only usEligible/usConfidence -> effective country becomes US
      mockPrisma.seed('job', { ...jUs, usEligible: true, usConfidence: 'high' });
      const afterUsFlip = await publishCacheGeneration({
        runId: 'l5-detail-2',
        scrapeFinishedAt: '2026-01-07T13:00:00Z',
        prisma: mockPrisma,
        redis: fakeRedis,
      });
      expect(afterUsFlip.detailsWritten).toBe(1);
      expect(await fakeRedis.hget(KEY_DETAILS_INDEX, jUnrelated.id)).toBe(unrelatedIdxBefore);
      const usDetail = JSON.parse(
        zlib.gunzipSync((await fakeRedis.hgetBuffer(detailsShardKey(jUs.id), jUs.id))!).toString('utf8')
      );
      expect(usDetail.data.country).toBe('US');

      // 2. Flip only workplaceType (Hybrid+isRemote:true -> Remote+isRemote:true)
      mockPrisma.seed('job', { ...jWorkplace, workplaceType: 'Remote' });
      const afterWpFlip = await publishCacheGeneration({
        runId: 'l5-detail-3',
        scrapeFinishedAt: '2026-01-07T14:00:00Z',
        prisma: mockPrisma,
        redis: fakeRedis,
      });
      expect(afterWpFlip.detailsWritten).toBe(1);
      const wpDetail = JSON.parse(
        zlib.gunzipSync((await fakeRedis.hgetBuffer(detailsShardKey(jWorkplace.id), jWorkplace.id))!).toString('utf8')
      );
      expect(wpDetail.data.isRemote).toBe(true);

      // 3. Flip only isRemote (workplaceType='Hybrid', isRemote: true -> false clears |r:0 override)
      mockPrisma.seed('job', { ...jIsRemote, isRemote: false });
      const afterRemoteFlip = await publishCacheGeneration({
        runId: 'l5-detail-4',
        scrapeFinishedAt: '2026-01-07T15:00:00Z',
        prisma: mockPrisma,
        redis: fakeRedis,
      });
      expect(afterRemoteFlip.detailsWritten).toBe(1);
      const remDetail = JSON.parse(
        zlib.gunzipSync((await fakeRedis.hgetBuffer(detailsShardKey(jIsRemote.id), jIsRemote.id))!).toString('utf8')
      );
      expect(remDetail.data.isRemote).toBe(false);
      expect(await fakeRedis.hget(KEY_DETAILS_INDEX, jUnrelated.id)).toBe(unrelatedIdxBefore);

      // 4. Steady state rewrites 0 details
      const steady = await publishCacheGeneration({
        runId: 'l5-detail-5',
        scrapeFinishedAt: '2026-01-07T16:00:00Z',
        prisma: mockPrisma,
        redis: fakeRedis,
      });
      expect(steady.detailsWritten).toBe(0);
    });
  });

  describe('recordScrapeFinished', () => {
    it('records timestamp to meta:lastScrapeAt', async () => {
      await recordScrapeFinished({
        scrapeFinishedAt: '2026-05-01T10:00:00Z',
        redis: fakeRedis,
      });
      expect(await fakeRedis.get(KEY_LAST_SCRAPE_AT)).toBe('2026-05-01T10:00:00Z');
    });
  });

  describe('CLI Helpers', () => {
    it('runs cache:status and formats report', async () => {
      await fakeRedis.set(KEY_CURRENT, 'gen-status-test');
      await fakeRedis.set(KEY_LAST_SCRAPE_AT, '2026-01-01T12:00:00Z');
      await fakeRedis.set(
        KEY_LAST_PUBLISH,
        JSON.stringify({
          gen: 'gen-status-test',
          runId: 'run-1',
          publishedAt: '2026-01-01T12:01:00Z',
          status: 'published',
          jobCount: 120,
          commands: 45,
        })
      );
      await fakeRedis.hset(
        genKey('gen-status-test'),
        '__manifest',
        JSON.stringify({
          gen: 'gen-status-test',
          views: { default: { total: 120, pagesCached: 5 } },
          details: { count: 120 },
        })
      );

      const statusOutput = await runCacheStatus(fakeRedis);
      expect(statusOutput).toContain('Current Generation: gen-status-test');
      expect(statusOutput).toMatch(/Status:\s+published/);
      expect(statusOutput).toMatch(/Jobs:\s+120/);
    });

    it('runs cache:purge-legacy and unlinks legacy keys', async () => {
      await fakeRedis.set('job:ashby-1:hash', 'hash-1');
      await fakeRedis.set('job:ashby-2:hash', 'hash-2');
      await fakeRedis.set('other:key', 'val');

      const purged = await runCachePurgeLegacy(fakeRedis);
      expect(purged).toBe(2);
      expect(await fakeRedis.get('job:ashby-1:hash')).toBeNull();
      expect(await fakeRedis.get('other:key')).toBe('val');
    });
  });
});
