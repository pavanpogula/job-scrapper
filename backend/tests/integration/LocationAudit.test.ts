/**
 * @file Integration tests for LocationAudit SQL query against real PostgreSQL
 * @summary Verifies fetchLocationGroups filters active+listed jobs, joins Location, and pairs with summarizeLocationGroups and formatLocationAudit
 * @tags Location, Country, Audit, IntegrationTest, Postgres
 */

import { execSync } from 'child_process';
import path from 'path';
import { PrismaClient } from '@prisma/client';
import {
  fetchLocationGroups,
  formatLocationAudit,
  summarizeLocationGroups,
} from '../../src/utils/LocationAudit';
import { fetchPlaceDiff } from '../../src/utils/PlaceDiff';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const describeIfDb = TEST_DATABASE_URL ? describe : describe.skip;

describeIfDb('LocationAudit SQL integration on real PostgreSQL', () => {
  let isolatedUrl: string;
  let prisma: PrismaClient;

  beforeAll(() => {
    const url = new URL(TEST_DATABASE_URL as string);
    if (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
      throw new Error(`TEST_DATABASE_URL must point to localhost, got ${url.hostname}`);
    }
    url.searchParams.set('schema', 'loc_audit_test');
    isolatedUrl = url.toString();

    execSync('npx prisma db push --skip-generate --force-reset', {
      cwd: path.resolve(__dirname, '../..'),
      env: { ...process.env, DATABASE_URL: isolatedUrl },
      stdio: 'pipe',
    });

    prisma = new PrismaClient({ datasources: { db: { url: isolatedUrl } } });
  }, 120_000);

  afterAll(async () => {
    if (prisma) {
      await prisma.job.deleteMany({});
      await prisma.location.deleteMany({});
      await prisma.company.deleteMany({});
      await prisma.$disconnect();
    }
  });

  beforeEach(async () => {
    await prisma.job.deleteMany({});
    await prisma.location.deleteMany({});
    await prisma.company.deleteMany({});
  });

  it('counts only active and listed jobs grouped by country, remote flags, source, and location name', async () => {
    await prisma.company.create({
      data: {
        slug: 'loc-audit-co',
        name: 'Loc Audit Co',
        source: 'GREENHOUSE',
        atsToken: 'loc-audit-co',
      },
    });

    const locIl = await prisma.location.create({ data: { name: 'Tel Aviv, IL' } });
    const locRemote = await prisma.location.create({ data: { name: 'Remote' } });

    // Inactive job: must be excluded
    await prisma.job.create({
      data: {
        id: 'job-inactive',
        ashbyId: 'gh:inactive',
        source: 'GREENHOUSE',
        title: 'Inactive Engineer',
        applyUrl: 'https://example.com/1',
        companySlug: 'loc-audit-co',
        locationId: locIl.id,
        country: 'US',
        isRemote: false,
        workplaceType: 'OnSite',
        active: false,
        isListed: true,
        metadata: {},
        contentHash: 'h1',
      },
    });

    // Unlisted job: must be excluded
    await prisma.job.create({
      data: {
        id: 'job-unlisted',
        ashbyId: 'gh:unlisted',
        source: 'GREENHOUSE',
        title: 'Unlisted Engineer',
        applyUrl: 'https://example.com/2',
        companySlug: 'loc-audit-co',
        locationId: locRemote.id,
        country: null,
        isRemote: true,
        workplaceType: 'Remote',
        active: true,
        isListed: false,
        metadata: {},
        contentHash: 'h2',
      },
    });

    // Active + listed job: must be included
    await prisma.job.create({
      data: {
        id: 'job-active-listed',
        ashbyId: 'gh:active',
        source: 'GREENHOUSE',
        title: 'Listed Engineer',
        applyUrl: 'https://example.com/3',
        companySlug: 'loc-audit-co',
        locationId: locIl.id,
        country: 'US',
        isRemote: false,
        workplaceType: 'OnSite',
        active: true,
        isListed: true,
        metadata: {},
        contentHash: 'h3',
      },
    });

    const groups = await fetchLocationGroups(prisma);
    expect(groups).toEqual([
      {
        country: 'US',
        isRemote: false,
        workplaceType: 'OnSite',
        source: 'GREENHOUSE',
        location: 'Tel Aviv, IL',
        n: 1,
      },
    ]);

    const report = summarizeLocationGroups(groups);
    expect(report.totalActiveListed).toBe(1);
    expect(report.suspectUs.total).toBe(1);

    const md = formatLocationAudit(report);
    expect(md).toContain('Tel Aviv, IL');
    expect(md).not.toMatch(/http/i);
  });

  it('FP3: fetchPlaceDiff reads place inputs read-only and pages over active jobs', async () => {
    await prisma.company.create({ data: { slug: 'diff-co', name: 'Diff Co', source: 'ASHBY', atsToken: 'diff-co' } });
    const nyc = await prisma.location.create({ data: { name: 'NYC' } });
    const base = { source: 'ASHBY' as const, title: 'Engineer', companySlug: 'diff-co', isRemote: false, isListed: true, contentHash: 'h' };
    for (const [i, active] of [[1, true], [2, true], [3, false]] as const) {
      await prisma.job.create({
        data: {
          ...base,
          id: `diff-${i}`,
          ashbyId: `diff-${i}`,
          applyUrl: `https://example.com/d${i}`,
          locationId: nyc.id,
          active,
          country: null,
          metadata: { location: 'NYC', descriptionPlain: 'never read', secondaryLocations: [] },
        },
      });
    }
    const before = await prisma.job.findMany({ orderBy: { id: 'asc' } });
    const report = await fetchPlaceDiff(prisma, { maxRows: null, batchSize: 1 });
    expect(report).toMatchObject({ scanned: 2, countryChanged: 2 });
    expect(report.pairs[0]).toMatchObject({ from: '(none)', to: 'US', count: 2, examples: ['[ashby] NYC'] });
    const after = await prisma.job.findMany({ orderBy: { id: 'asc' } });
    expect(after).toEqual(before);
  });
});
