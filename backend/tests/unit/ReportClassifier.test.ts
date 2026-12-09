/**
 * @file ReportClassifier Unit Tests (P1-T10 / LOOP-05 / TEST-07)
 * @summary Tests all classification rules R-*, deterministic fingerprint normalization, regression detection, and issue capping
 * @tags Unit Test, Classifier, Report, Rules, Fingerprint
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import {
    classifyReport,
    computeIssueFingerprint,
    normalizeMessage
} from '../../src/lib/ReportClassifier';
import { ErrorReportDocument } from '../../src/lib/ErrorTracker';

describe('ReportClassifier Unit Tests (P1-T10 / LOOP-05)', () => {
    let tmpDir: string;

    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'classifier-test-'));
    });

    afterEach(() => {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    function createBaseReport(): ErrorReportDocument {
        return {
            schemaVersion: '2.0',
            run: {
                runId: '20261024T060000Z-cluster-abc1234',
                mode: 'cluster',
                trigger: 'schedule',
                gitSha: 'abc1234',
                gitBranch: 'main',
                nodeVersion: 'v24.21.0',
                startedAt: '2026-10-24T06:00:00.000Z',
                completedAt: '2026-10-24T06:01:00.000Z',
                durationSeconds: 60,
                outcome: 'success',
                exitCode: 0
            },
            summary: {
                runId: '20261024T060000Z-cluster-abc1234',
                mode: 'cluster',
                startedAt: '2026-10-24T06:00:00.000Z',
                completedAt: '2026-10-24T06:01:00.000Z',
                durationSeconds: 60,
                companiesAttempted: 100,
                companiesWithJobs: 95,
                companiesNotFound: 5,
                companiesFailed: 0,
                graphqlFallbacksUsed: 2,
                rateLimitsEncountered: 0,
                jobsCollected: 2000,
                jobsSanitized: 0,
                jobsFilteredOut: 0,
                dbErrors: 0
            },
            categories: {},
            events: []
        };
    }

    test('fingerprint normalisation is stable across UUIDs, numbers, URLs, and hex hashes', () => {
        const msg1 = 'Failed to fetch job 12345678-1234-1234-1234-123456789abc from https://jobs.ashbyhq.com/acme/123 after 3 attempts with hash deadbeefcafe1234';
        const msg2 = 'Failed to fetch job 98765432-4321-4321-4321-abcdef123456 from https://jobs.ashbyhq.com/foo/456 after 7 attempts with hash abcdef1234567890';

        const norm1 = normalizeMessage(msg1);
        const norm2 = normalizeMessage(msg2);

        expect(norm1).toBe(norm2);
        expect(computeIssueFingerprint('api_error', 'fetch', 'id', msg1)).toBe(
            computeIssueFingerprint('api_error', 'fetch', 'id', msg2)
        );
    });

    test('R-INFRA-1: Prisma connection errors trigger infra_alert and suppress fixer', () => {
        const report = createBaseReport();
        report.events.push({
            id: 'ev-1',
            timestamp: new Date().toISOString(),
            category: 'db_error',
            companySlug: 'system',
            message: 'PrismaClientInitializationError: P1001: Can\'t reach database server',
            actionTaken: 'batch_flush_failed'
        });

        const res = classifyReport(report, { outputDir: tmpDir });
        expect(res.infraAlert).toBe(true);
        expect(res.actionable).toBe(false);
    });

    test('R-RUN-1: non-success outcome triggers actionable S1', () => {
        const report = createBaseReport();
        report.run.outcome = 'failed';
        report.run.exitCode = 1;

        const res = classifyReport(report, { outputDir: tmpDir });
        expect(res.actionable).toBe(true);
        expect(res.issues[0].rule).toBe('R-RUN-1');
        expect(res.issues[0].severity).toBe('S1');
    });

    test('R-DB-1: db_error triggers actionable S1', () => {
        const report = createBaseReport();
        report.events.push({
            id: 'ev-db',
            timestamp: new Date().toISOString(),
            category: 'db_error',
            companySlug: 'acme',
            message: 'Unique constraint failed on the fields: (`ashbyId`)',
            actionTaken: 'batch_flush_failed'
        });

        const res = classifyReport(report, { outputDir: tmpDir });
        expect(res.actionable).toBe(true);
        expect(res.issues[0].rule).toBe('R-DB-1');
        expect(res.issues[0].severity).toBe('S1');
    });

    test('R-VAL-1: new validation_filtered issue triggers actionable S2', () => {
        const report = createBaseReport();
        report.events.push({
            id: 'ev-val',
            timestamp: new Date().toISOString(),
            category: 'validation_filtered',
            subkind: 'id',
            companySlug: 'acme',
            field: 'id',
            message: 'Invalid ID: placeholder found',
            actionTaken: 'filtered'
        });

        const res = classifyReport(report, { outputDir: tmpDir });
        expect(res.actionable).toBe(true);
        expect(res.issues[0].rule).toBe('R-VAL-1');
        expect(res.issues[0].severity).toBe('S2');
    });

    test('R-VAL-2: new validation_sanitized with count >= 50 triggers actionable S3', () => {
        const report = createBaseReport();
        for (let i = 0; i < 55; i++) {
            report.events.push({
                id: `ev-san-${i}`,
                timestamp: new Date().toISOString(),
                category: 'validation_sanitized',
                subkind: 'applyUrl',
                companySlug: `company-${i}`,
                field: 'applyUrl',
                message: 'Invalid URL scheme replaced with canonical Ashby URL',
                actionTaken: 'sanitized'
            });
        }

        const res = classifyReport(report, { outputDir: tmpDir });
        expect(res.actionable).toBe(true);
        expect(res.issues[0].rule).toBe('R-VAL-2');
        expect(res.issues[0].severity).toBe('S3');
    });

    test('R-API-1 vs R-API-2: transient api_error on 1 company is noise, > 5% is actionable S2', () => {
        // Transient 1 company: noise
        const reportNoise = createBaseReport();
        reportNoise.events.push({
            id: 'ev-api-noise',
            timestamp: new Date().toISOString(),
            category: 'api_error',
            companySlug: 'acme',
            message: '504 Gateway Timeout',
            actionTaken: 'retry'
        });
        const resNoise = classifyReport(reportNoise, { outputDir: tmpDir });
        expect(resNoise.actionable).toBe(false);

        // > 5% companies: actionable
        const reportActionable = createBaseReport();
        for (let i = 1; i <= 6; i++) {
            reportActionable.events.push({
                id: `ev-api-${i}`,
                timestamp: new Date().toISOString(),
                category: 'api_error',
                companySlug: `company-${i}`,
                message: '500 Internal Server Error',
                actionTaken: 'retry'
            });
        }
        const resActionable = classifyReport(reportActionable, { outputDir: tmpDir });
        expect(resActionable.actionable).toBe(true);
        expect(resActionable.issues[0].rule).toBe('R-API-1');
    });

    test('R-CO-1: company_error triggers actionable S2', () => {
        const report = createBaseReport();
        report.events.push({
            id: 'ev-co',
            timestamp: new Date().toISOString(),
            category: 'company_error',
            companySlug: 'failing-corp',
            message: 'Syntax error in GraphQL query response',
            actionTaken: 'skipped'
        });

        const res = classifyReport(report, { outputDir: tmpDir });
        expect(res.actionable).toBe(true);
        expect(res.issues[0].rule).toBe('R-CO-1');
        expect(res.issues[0].severity).toBe('S2');
    });

    test('R-REGRESS-1: previously resolved fingerprint triggers regressed S1 priority', () => {
        const historyPath = path.join(tmpDir, 'run-history.json');
        const regressedMsg = 'Recurring corrupt data payload in company';
        const fp = computeIssueFingerprint('validation_filtered', 'id', 'id', regressedMsg);

        // Seed history where fp was resolved
        fs.writeFileSync(
            historyPath,
            JSON.stringify([
                {
                    runId: 'old-run-1',
                    startedAt: '2026-10-23T00:00:00.000Z',
                    durationSeconds: 60,
                    outcome: 'success',
                    companiesWithJobs: 10,
                    jobsCollected: 100,
                    fingerprints: [],
                    resolvedFingerprints: [fp]
                }
            ]),
            'utf8'
        );

        const report = createBaseReport();
        report.events.push({
            id: 'ev-regress',
            timestamp: new Date().toISOString(),
            category: 'validation_filtered',
            subkind: 'id',
            field: 'id',
            companySlug: 'acme',
            message: regressedMsg,
            actionTaken: 'filtered'
        });

        const res = classifyReport(report, { outputDir: tmpDir, runHistoryPath: historyPath });
        expect(res.actionable).toBe(true);
        expect(res.issues[0].status).toBe('regressed');
        expect(res.issues[0].severity).toBe('S1');
        expect(res.issues[0].rule).toBe('R-REGRESS-1');
    });

    test('R-RECUR-1: open PR matching fingerprint suppresses fixer trigger', () => {
        const msg = 'Some duplicate job id error';
        const fp = computeIssueFingerprint('validation_filtered', 'id', 'id', msg);

        const report = createBaseReport();
        report.events.push({
            id: 'ev-open',
            timestamp: new Date().toISOString(),
            category: 'validation_filtered',
            subkind: 'id',
            field: 'id',
            companySlug: 'acme',
            message: msg,
            actionTaken: 'filtered'
        });

        const res = classifyReport(report, {
            outputDir: tmpDir,
            openPrs: [
                {
                    headRefName: 'auto-fix/20261023T000000Z',
                    body: `Auto-fix PR\n<!-- fp:${fp} -->`
                }
            ]
        });

        expect(res.actionable).toBe(false);
        expect(res.issues).toHaveLength(0);
    });

    test('issues list is capped at 3 actionable items', () => {
        const report = createBaseReport();
        // Add 5 distinct categories of errors
        report.events.push(
            { id: '1', timestamp: new Date().toISOString(), category: 'company_error', companySlug: 'c1', message: 'Err 1', actionTaken: 'skipped' },
            { id: '2', timestamp: new Date().toISOString(), category: 'company_error', companySlug: 'c2', message: 'Err 2', actionTaken: 'skipped' },
            { id: '3', timestamp: new Date().toISOString(), category: 'company_error', companySlug: 'c3', message: 'Err 3', actionTaken: 'skipped' },
            { id: '4', timestamp: new Date().toISOString(), category: 'company_error', companySlug: 'c4', message: 'Err 4', actionTaken: 'skipped' },
            { id: '5', timestamp: new Date().toISOString(), category: 'company_error', companySlug: 'c5', message: 'Err 5', actionTaken: 'skipped' }
        );

        const res = classifyReport(report, { outputDir: tmpDir });
        expect(res.issues.length).toBeLessThanOrEqual(3);
    });

    test('source-aware BF mapping: Greenhouse api_error maps to BF-023 (not BF-001) while Ashby maps to BF-001', () => {
        const ghReport = createBaseReport();
        for (let i = 1; i <= 6; i++) {
            ghReport.events.push({
                id: `ev-gh-${i}`,
                timestamp: new Date().toISOString(),
                category: 'api_error',
                source: 'greenhouse',
                companySlug: `gh--co-${i}`,
                message: 'Greenhouse Board API failed (http/503/3) after 3 attempts',
                actionTaken: 'retry_exhausted'
            });
        }
        const ghRes = classifyReport(ghReport, { outputDir: tmpDir });
        expect(ghRes.actionable).toBe(true);
        expect(ghRes.issues[0].relatedBF).toEqual(['BF-023']);
        expect(ghRes.issues[0].relatedBF).not.toContain('BF-001');

        const ashbyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'classifier-ashby-'));
        try {
            const ashbyReport = createBaseReport();
            for (let i = 1; i <= 6; i++) {
                ashbyReport.events.push({
                    id: `ev-ashby-${i}`,
                    timestamp: new Date().toISOString(),
                    category: 'api_error',
                    source: 'ashby',
                    companySlug: `ashby-co-${i}`,
                    message: 'Posting API failed (http/503/3) after 3 attempts',
                    actionTaken: 'retry_exhausted'
                });
            }
            const ashbyRes = classifyReport(ashbyReport, { outputDir: ashbyDir });
            expect(ashbyRes.actionable).toBe(true);
            expect(ashbyRes.issues[0].relatedBF).toEqual(['BF-001']);
        } finally {
            fs.rmSync(ashbyDir, { recursive: true, force: true });
        }
    });

    test('source-aware BF mapping: Lever api_error and lv-- slug map to BF-024 (not BF-001)', () => {
        const leverReport = createBaseReport();
        for (let i = 1; i <= 6; i++) {
            leverReport.events.push({
                id: `ev-lv-${i}`,
                timestamp: new Date().toISOString(),
                category: 'api_error',
                source: 'lever',
                companySlug: `lv--co-${i}`,
                message: 'Lever Postings API failed (http/503/3) after 3 attempts',
                actionTaken: 'retry_exhausted'
            });
        }
        const leverRes = classifyReport(leverReport, { outputDir: tmpDir });
        expect(leverRes.actionable).toBe(true);
        expect(leverRes.issues[0].relatedBF).toEqual(['BF-024']);
        expect(leverRes.issues[0].relatedBF).not.toContain('BF-001');
    });

    describe('BF-043: the run summary shows real write counts, the active-job alarm works, and no error category is hidden', () => {
        /** @summary Writes a one-entry run history whose previous run had the given active job counts */
        function historyWith(dbActiveJobs: number, activeBySource?: Record<string, number>): string {
            const historyPath = path.join(tmpDir, 'run-history.json');
            fs.writeFileSync(historyPath, JSON.stringify([{
                runId: 'prev', startedAt: '2026-10-24T04:00:00.000Z', durationSeconds: 60, outcome: 'success',
                companiesWithJobs: 95, jobsCollected: 2000, dbActiveJobs, ...(activeBySource ? { activeBySource } : {}), fingerprints: []
            }]), 'utf8');
            return historyPath;
        }

        /** @summary A report that scraped the given sources and measured the given active counts per source */
        function measured(scraped: string[], activeBySource: Record<string, number>): ErrorReportDocument {
            const report = createBaseReport();
            report.summary.bySource = Object.fromEntries(scraped.map((src) => [src, { companiesAttempted: 10, companiesWithJobs: 10, jobsCollected: 100, notFound: 0, apiErrors: 0 }]));
            report.summary.dbActiveJobsBySource = activeBySource;
            report.summary.dbActiveJobsAfter = Object.values(activeBySource).reduce((a, b) => a + b, 0);
            return report;
        }

        const rules = (res: ReturnType<typeof classifyReport>) => res.issues.map((i) => i.rule);

        test('created / updated / deactivated and DB active jobs show the measured numbers and the change', () => {
            const report = createBaseReport();
            Object.assign(report.summary, { jobsCreated: 12, jobsUpdated: 30, jobsDeactivated: 5, dbActiveJobsAfter: 990 });

            const res = classifyReport(report, { outputDir: tmpDir, runHistoryPath: historyWith(1000) });

            expect(res.markdownSummary).toContain('| Created / updated / deactivated | 12 / 30 / 5 |');
            expect(res.markdownSummary).toContain('| DB active jobs | 990 | 1000 | -10 |');
        });

        test('counts that were not measured show "—", never jobs collected or 0', () => {
            const res = classifyReport(createBaseReport(), { outputDir: tmpDir });

            expect(res.markdownSummary).toContain('| Created / updated / deactivated | — |');
            expect(res.markdownSummary).toContain('| DB active jobs | — |');
            expect(res.markdownSummary).not.toContain('| DB active jobs | 2000');
        });

        test('R-GATE-2 fires when the scraped sources\' active jobs fall more than 20%, including all the way to 0', () => {
            for (const after of [{ ashby: 300, greenhouse: 400 }, { ashby: 0 }, {}] as Record<string, number>[]) {
                const res = classifyReport(measured(['ashby', 'greenhouse'], after), {
                    outputDir: tmpDir, runHistoryPath: historyWith(1000, { ashby: 500, greenhouse: 500 })
                });
                expect(rules(res)).toContain('R-GATE-2');
            }
        });

        test('R-GATE-2 stays quiet for a small drop, an unmeasured count, or a history entry without per-source counts', () => {
            const small = classifyReport(measured(['ashby', 'greenhouse'], { ashby: 450, greenhouse: 450 }), {
                outputDir: tmpDir, runHistoryPath: historyWith(1000, { ashby: 500, greenhouse: 500 })
            });
            expect(rules(small)).not.toContain('R-GATE-2');

            const unmeasured = createBaseReport();
            unmeasured.summary.bySource = measured(['ashby'], {}).summary.bySource;
            const res = classifyReport(unmeasured, { outputDir: tmpDir, runHistoryPath: historyWith(1000, { ashby: 1000 }) });
            expect(rules(res)).not.toContain('R-GATE-2');

            // History written before per-source counts (or by a fixture run) is no baseline
            const legacy = classifyReport(measured(['ashby'], { ashby: 10 }), { outputDir: tmpDir, runHistoryPath: historyWith(34050) });
            expect(rules(legacy)).not.toContain('R-GATE-2');
        });

        test('R-GATE-2: a source rollback in runbook order (variable off, a run, then deactivate_source) does not alarm', () => {
            // Previous run already skipped Lever (variable off) but Lever jobs were still active; then the rollback closed them
            const history = historyWith(180000, { ashby: 30000, greenhouse: 70000, lever: 80000 });
            const afterRollback = classifyReport(measured(['ashby', 'greenhouse'], { ashby: 30000, greenhouse: 70000 }), {
                outputDir: tmpDir, runHistoryPath: history
            });
            expect(rules(afterRollback)).not.toContain('R-GATE-2');

            // A real drop in a source the run did scrape still alarms
            const realDrop = classifyReport(measured(['ashby', 'greenhouse'], { ashby: 30000, greenhouse: 40000 }), {
                outputDir: tmpDir, runHistoryPath: historyWith(180000, { ashby: 30000, greenhouse: 70000, lever: 80000 })
            });
            expect(rules(realDrop)).toContain('R-GATE-2');
        });

        test('a manual one-source run does not hide the next run\'s drop: counts are global, so every scraped source compares', () => {
            const res = classifyReport(measured(['ashby', 'greenhouse', 'lever'], { ashby: 30000, greenhouse: 70000, lever: 10000 }), {
                outputDir: tmpDir, runHistoryPath: historyWith(180000, { ashby: 30000, greenhouse: 70000, lever: 80000 })
            });
            expect(rules(res)).toContain('R-GATE-2');
        });

        test('R-GATE-2 checks each scraped source on its own: a big drop in one source is not hidden by the others', () => {
            const res = classifyReport(measured(['ashby', 'greenhouse'], { ashby: 4000, greenhouse: 30000 }), {
                outputDir: tmpDir, runHistoryPath: historyWith(42000, { ashby: 12000, greenhouse: 30000 })
            });
            expect(rules(res)).toContain('R-GATE-2');
            expect(res.issues.find((i) => i.rule === 'R-GATE-2')?.suggestedAction).toContain('ashby 12000 -> 4000');
        });

        test('R-GATE-2 ignores a source below 100 active jobs before the run, and a source enabled for the first time', () => {
            const tiny = classifyReport(measured(['ashby', 'lever'], { ashby: 30000, lever: 10 }), {
                outputDir: tmpDir, runHistoryPath: historyWith(30090, { ashby: 30000, lever: 90 })
            });
            expect(rules(tiny)).not.toContain('R-GATE-2');

            const firstRun = classifyReport(measured(['ashby', 'lever'], { ashby: 30000, lever: 60000 }), {
                outputDir: tmpDir, runHistoryPath: historyWith(30000, { ashby: 30000 })
            });
            expect(rules(firstRun)).not.toContain('R-GATE-2');
        });

        test('R-GATE-2 compares with the latest run that has per-source counts, so a fixture run in between hides nothing', () => {
            const historyPath = path.join(tmpDir, 'run-history.json');
            const entry = (runId: string, extra: Record<string, unknown>) => ({
                runId, startedAt: '2026-10-24T04:00:00.000Z', durationSeconds: 60, outcome: 'success',
                companiesWithJobs: 95, jobsCollected: 2000, fingerprints: [], ...extra
            });
            fs.writeFileSync(historyPath, JSON.stringify([
                entry('real', { dbActiveJobs: 10000, activeBySource: { ashby: 10000 } }),
                entry('fixture', {})
            ]), 'utf8');

            const res = classifyReport(measured(['ashby'], { ashby: 6000 }), { outputDir: tmpDir, runHistoryPath: historyPath });

            expect(rules(res)).toContain('R-GATE-2');
        });

        test('run history stores the per-source active counts for the next run', () => {
            const historyPath = historyWith(1000, { ashby: 1000 });
            classifyReport(measured(['ashby'], { ashby: 990 }), { outputDir: tmpDir, runHistoryPath: historyPath });
            const saved = JSON.parse(fs.readFileSync(historyPath, 'utf8'));
            expect(saved[saved.length - 1].activeBySource).toEqual({ ashby: 990 });
            expect(saved[saved.length - 1].dbActiveJobs).toBe(990);
        });

        test('noise lists api errors with the per-source split instead of hiding them', () => {
            const report = createBaseReport();
            report.categories = { api_error: { count: 104 }, rate_limited: { count: 3 } };
            report.summary.bySource = {
                greenhouse: { companiesAttempted: 80, companiesWithJobs: 70, jobsCollected: 1500, notFound: 2, apiErrors: 104 },
                ashby: { companiesAttempted: 20, companiesWithJobs: 20, jobsCollected: 500, notFound: 0, apiErrors: 0 }
            };

            const res = classifyReport(report, { outputDir: tmpDir });

            expect(res.markdownSummary).toContain('not_found 5 · graphql_fallback 2 · api_error 104 (greenhouse 104) · rate_limited 3\n');
        });

        test('a previous run that never measured active jobs (history written before BF-043 stores 0) shows "—", not +N', () => {
            const report = createBaseReport();
            report.summary.dbActiveJobsAfter = 180000;

            const res = classifyReport(report, { outputDir: tmpDir, runHistoryPath: historyWith(0) });

            expect(res.markdownSummary).toContain('| DB active jobs | 180000 | — | — |');
        });

        test('an infra alert lists no actionable issues, so its db_error stays visible under noise', () => {
            const report = createBaseReport();
            report.categories = { db_error: { count: 1 } };
            report.events.push({
                id: 'ev-infra', timestamp: new Date().toISOString(), category: 'db_error', companySlug: 'system',
                message: "PrismaClientInitializationError: P1001: Can't reach database server", actionTaken: 'batch_flush_failed'
            });

            const res = classifyReport(report, { outputDir: tmpDir });

            expect(res.infraAlert).toBe(true);
            expect(res.markdownSummary).toContain('not_found 5 · graphql_fallback 2 · db_error 1\n');
        });

        test('the fixture reports carry no active-job counts, so a fixture run never trips or resets R-GATE-2', () => {
            for (const name of ['clean-run.json', 'actionable.json']) {
                const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/reports', name), 'utf8'));
                expect(fixture.summary.dbActiveJobsAfter).toBeUndefined();
                expect(fixture.summary.dbActiveJobsBefore).toBeUndefined();
            }
        });

        test('a category already listed as actionable is not repeated under noise', () => {
            const report = createBaseReport();
            report.categories = { company_error: { count: 1 } };
            report.events.push({
                id: 'ev-co', timestamp: new Date().toISOString(), category: 'company_error',
                companySlug: 'acme', message: 'Unexpected response shape', actionTaken: 'skipped'
            });

            const res = classifyReport(report, { outputDir: tmpDir });

            expect(res.markdownSummary).toContain('not_found 5 · graphql_fallback 2\n');
        });
    });
});
