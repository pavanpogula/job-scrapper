/**
 * @file Deactivation write failures are visible and never leave a quarantined company with active jobs (BF-035)
 * @summary Runs the real AshbyScraper.runAll with the real Greenhouse client (axios mocked) on the stateful Prisma
 *          double. A failed stale-job deactivation records a db_error event (exit code unchanged); a failed quarantine
 *          deactivation does not mark the company NOT_FOUND, so the next run retries (search audit SA-16, SA-17)
 * @tags Unit Test, Scraper, Deactivation, Quarantine, BF-035, BF-006, ADR-0009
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

/** @summary One stored active Greenhouse job row for the stateful Prisma double */
function jobRow(ashbyId: string, companySlug: string) {
    return { ashbyId, companySlug, source: 'GREENHOUSE', title: ashbyId, active: true, isListed: true, contentHash: 'h-' + ashbyId };
}

/** @summary A Greenhouse board response listing only job 111 */
const boardWith111 = {
    status: 200,
    data: { jobs: [{ id: 111, title: 'Engineer', absolute_url: 'https://job-boards.greenhouse.io/acme/jobs/111', location: { name: 'Remote' }, updated_at: '2026-12-01T00:00:00Z', first_published: '2026-11-01T00:00:00Z', content: '&lt;p&gt;x&lt;/p&gt;', departments: [], offices: [] }] }
};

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

describe('SA-17: a failed stale-job deactivation is reported', () => {
    it('records a db_error event for the company and keeps the run exit code (dbErrors unchanged)', async () => {
        const db = createStatefulPrisma({
            companies: [{ slug: 'gh--acme', source: 'GREENHOUSE', atsToken: 'acme', status: 'ACTIVE', consecutiveNotFound: 0, consecutiveFailures: 0 }],
            jobs: [jobRow('greenhouse:111', 'gh--acme'), jobRow('greenhouse:222', 'gh--acme')]
        });
        mockedAxios.get.mockResolvedValue(boardWith111);
        (db.job.updateMany as jest.Mock).mockRejectedValueOnce(new Error('Connection terminated unexpectedly'));

        const report = await scraperFor(db).runAll({ ...RUN, slugs: ['gh--acme'], sources: ['greenhouse'] });

        const event = report.events.find((e) => e.category === 'db_error' && e.companySlug === 'gh--acme');
        expect(event).toBeDefined();
        expect(event?.actionTaken).toBe('deactivation_failed');
        expect(event?.message).toContain('Connection terminated unexpectedly');
        expect(report.summary.dbErrors).toBe(0);
        // The closed job is still active this run; the next successful run closes it
        expect(db._data.jobs.get('greenhouse:222').active).toBe(true);
    });

    it('control: when the write succeeds the closed job is deactivated and nothing is reported', async () => {
        const db = createStatefulPrisma({
            companies: [{ slug: 'gh--acme', source: 'GREENHOUSE', atsToken: 'acme', status: 'ACTIVE', consecutiveNotFound: 0, consecutiveFailures: 0 }],
            jobs: [jobRow('greenhouse:111', 'gh--acme'), jobRow('greenhouse:222', 'gh--acme')]
        });
        mockedAxios.get.mockResolvedValue(boardWith111);
        const report = await scraperFor(db).runAll({ ...RUN, slugs: ['gh--acme'], sources: ['greenhouse'] });
        expect(db._data.jobs.get('greenhouse:222').active).toBe(false);
        expect(db._data.jobs.get('greenhouse:111').active).toBe(true);
        expect(report.events.some((e) => e.category === 'db_error')).toBe(false);
    });
});

describe('SA-16: a failed quarantine deactivation never leaves active jobs on a NOT_FOUND company', () => {
    it('keeps the company selectable and retries the quarantine on the next run', async () => {
        const db = createStatefulPrisma({
            companies: [{ slug: 'gh--gone', source: 'GREENHOUSE', atsToken: 'gone', status: 'ACTIVE', consecutiveNotFound: 2, consecutiveFailures: 0 }],
            jobs: [jobRow('greenhouse:9', 'gh--gone')]
        });
        mockedAxios.get.mockRejectedValue({ isAxiosError: true, response: { status: 404 } });
        (db.job.updateMany as jest.Mock).mockRejectedValueOnce(new Error('Connection terminated unexpectedly'));
        const scraper = scraperFor(db);

        // Strike 3: quarantine is due, but closing the jobs fails
        const first = await scraper.runAll({ ...RUN, sources: ['greenhouse'] });
        expect(db._data.companies.get('gh--gone').status).toBe('ACTIVE');
        // The strike is saved, so the next run is still past the threshold and retries
        expect(db._data.companies.get('gh--gone').consecutiveNotFound).toBe(3);
        expect(db._data.jobs.get('greenhouse:9').active).toBe(true);
        expect(first.events.some((e) => e.category === 'company_quarantined')).toBe(false);
        expect(first.events.find((e) => e.category === 'db_error' && e.companySlug === 'gh--gone')?.actionTaken).toBe('quarantine_deferred');

        // Next run (the company is still ACTIVE, so it is selected): the write succeeds and the quarantine completes
        const second = await scraper.runAll({ ...RUN, sources: ['greenhouse'] });
        expect(db._data.jobs.get('greenhouse:9').active).toBe(false);
        expect(db._data.companies.get('gh--gone').status).toBe('NOT_FOUND');
        expect(second.events.some((e) => e.category === 'company_quarantined')).toBe(true);
    });
});
