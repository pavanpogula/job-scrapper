/**
 * @file The scrape report counts what the run wrote to the database (BF-043)
 * @summary Runs the real AshbyScraper.runAll with the real Greenhouse client (axios mocked) on the stateful Prisma
 *          double and checks jobsCreated / jobsUpdated / jobsReactivated / jobsUnchanged / jobsDeactivated. These
 *          fields existed in the report but nothing ever set them, so every run summary showed 0 / 0 / 0.
 * @tags Unit Test, Scraper, Telemetry, Report, BF-043
 */

jest.mock('axios');

import axios from 'axios';
import type { PrismaClient } from '@prisma/client';
import { AshbyScraper } from '../../src/core/Scraper';
import { GreenhouseClient } from '../../src/lib/ats/GreenhouseClient';
import type { AtsClient } from '../../src/lib/ats/AtsClient';
import type { AtsSource } from '../../src/lib/ats/source';
import { createStatefulPrisma } from '../helpers/prismaFactory';

const mockedAxios = axios as jest.Mocked<typeof axios>;
const RUN = { publish: false, saveTelemetry: false, recheckNotFound: false } as const;
const COMPANY = { slug: 'gh--acme', source: 'GREENHOUSE', atsToken: 'acme', status: 'ACTIVE', consecutiveNotFound: 0, consecutiveFailures: 0 };

/** @summary One Greenhouse board posting with the given id */
function posting(id: number) {
    return {
        id,
        title: `Engineer ${id}`,
        absolute_url: `https://job-boards.greenhouse.io/acme/jobs/${id}`,
        location: { name: 'Remote' },
        updated_at: '2026-12-01T00:00:00Z',
        first_published: '2026-11-01T00:00:00Z',
        content: '&lt;p&gt;x&lt;/p&gt;',
        departments: [],
        offices: []
    };
}

/** @summary A Greenhouse board response listing the given posting ids */
function board(...ids: number[]) {
    return { status: 200, data: { jobs: ids.map(posting) } };
}

/** @summary A stored Greenhouse job row for the stateful Prisma double */
function jobRow(ashbyId: string, active: boolean) {
    return { ashbyId, companySlug: 'gh--acme', source: 'GREENHOUSE', title: ashbyId, active, isListed: true, contentHash: 'old-' + ashbyId };
}

/** @summary Scraper over the stateful double with only the Greenhouse client */
function scraperFor(db: ReturnType<typeof createStatefulPrisma>) {
    return new AshbyScraper({
        prisma: db as unknown as PrismaClient,
        clients: new Map<AtsSource, AtsClient>([['greenhouse', new GreenhouseClient()]])
    });
}

beforeEach(() => {
    jest.clearAllMocks();
    mockedAxios.get.mockReset();
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('BF-043: the report counts created, updated, reactivated, unchanged and deactivated jobs', () => {
    it('counts a new job, a reopened job and a closed job', async () => {
        const db = createStatefulPrisma({
            companies: [COMPANY],
            // 222 is open in the DB but gone from the board; 333 was closed and is back on the board
            jobs: [jobRow('greenhouse:222', true), jobRow('greenhouse:333', false)]
        });
        mockedAxios.get.mockResolvedValue(board(111, 333));

        const report = await scraperFor(db).runAll({ ...RUN, slugs: ['gh--acme'], sources: ['greenhouse'] });

        expect(report.summary.jobsCreated).toBe(1);
        expect(report.summary.jobsUpdated).toBe(1);
        expect(report.summary.jobsReactivated).toBe(1);
        expect(report.summary.jobsUnchanged).toBe(0);
        expect(report.summary.jobsDeactivated).toBe(1);
        expect(db._data.jobs.get('greenhouse:222').active).toBe(false);
    });

    it('a second identical run counts every job as unchanged and writes nothing', async () => {
        const db = createStatefulPrisma({ companies: [COMPANY], jobs: [] });
        mockedAxios.get.mockResolvedValue(board(111, 333));
        await scraperFor(db).runAll({ ...RUN, slugs: ['gh--acme'], sources: ['greenhouse'] });

        const second = await scraperFor(db).runAll({ ...RUN, slugs: ['gh--acme'], sources: ['greenhouse'] });

        expect(second.summary.jobsCreated).toBe(0);
        expect(second.summary.jobsUpdated).toBe(0);
        expect(second.summary.jobsUnchanged).toBe(2);
        expect(second.summary.jobsDeactivated).toBe(0);
    });

    it('a failed deactivation write counts nothing as deactivated (BF-035 event still recorded)', async () => {
        const db = createStatefulPrisma({ companies: [COMPANY], jobs: [jobRow('greenhouse:222', true)] });
        mockedAxios.get.mockResolvedValue(board(111));
        (db.job.updateMany as jest.Mock).mockRejectedValueOnce(new Error('Connection terminated unexpectedly'));

        const report = await scraperFor(db).runAll({ ...RUN, slugs: ['gh--acme'], sources: ['greenhouse'] });

        expect(report.summary.jobsDeactivated).toBe(0);
        expect(report.events.some((e) => e.actionTaken === 'deactivation_failed')).toBe(true);
    });
});
