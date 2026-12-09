/**
 * @file Multi-Process Cluster Job Scraper Coordinator
 * @summary Partitions active companies across multiple OS child processes (fork) with watchdog timeouts, signal forwarding, and telemetry aggregation
 * @tags Core, Multi-Process, Cluster, Child Process, Parallel, High-Performance, Watchdog
 */

import { fork, ChildProcess } from 'child_process';
import * as os from 'os';
import * as path from 'path';
import { PrismaClient, type Prisma } from '@prisma/client';
import { ErrorReportDocument, ErrorTracker } from '../lib/ErrorTracker';
import { publishCacheGeneration, recordScrapeFinished } from '../cache/Publisher';
import { AtsSource, SUPPORTED_ATS_SOURCES, parseAtsSources, toAtsSource } from '../lib/ats/source';
import { parseLeverMaxBoards, selectCompanies } from './selectCompanies';

const prisma = new PrismaClient();

export interface WorkerResult {
    workerId: number;
    pid?: number;
    companies: number;
    status: 'ok' | 'failed' | 'timeout';
    durationSeconds: number;
    error?: string;
    report?: ErrorReportDocument;
    /** Staged scrape only: the source this worker scraped */
    stage?: AtsSource;
}

export interface StageResult {
    source: AtsSource;
    companies: number;
    workerCount: number;
    durationMs: number;
    results: WorkerResult[];
    failed: boolean;
    leverAvailable?: number;
    leverCap?: number;
}

export interface StageContext {
    argv: string[];
    options: ClusterScrapeOptions;
    statusFilter: Prisma.CompanyWhereInput['status'];
    explicitSlugs?: string[];
    leverMaxBoards: number;
    leverStageMin: number;
    activeChildren: Set<ChildProcess>;
    stageIndex?: number;
    totalStages?: number;
}

export interface ClusterScrapeOptions {
    sources?: AtsSource[];
    slugs?: string[];
    leverMaxBoards?: number;
    /** Opt-in staged mode: one source per stage, one publish at the end (BF-025) */
    staged?: boolean;
    /** Staged mode: Lever stage length in minutes (1-120, default 70) */
    leverStageMin?: number;
    workerTimeoutMs?: number;
    killGracePeriodMs?: number;
    saveTelemetry?: boolean;
    skipPublish?: boolean;
    force?: boolean;
    dryRun?: boolean;
    redis?: any;
}

/**
 * @summary Parses --workers=N from CLI arguments, defaulting to min(4, max(2, CPU cores))
 * @param argv Command line arguments
 * @param totalItems Total number of companies to scrape
 * @param cpuCount Number of available CPU cores
 * @returns Resolved worker count
 */
export function resolveWorkerCount(argv: string[], totalItems: number, cpuCount: number = os.cpus().length): number {
    const flag = argv.find(arg => arg.startsWith('--workers='));
    let requested = Math.min(4, Math.max(2, cpuCount));

    if (flag) {
        const parsed = parseInt(flag.split('=')[1], 10);
        if (!Number.isNaN(parsed) && parsed >= 1) {
            requested = parsed;
        }
    }

    return Math.max(1, Math.min(requested, Math.max(1, totalItems)));
}

export const DEFAULT_LEVER_STAGE_MIN = 70;
export const STAGED_LEVER_MAX_BOARDS = 3000;
const LEVER_STAGE_DEADLINE_MARGIN_MIN = 5;

/**
 * @summary Parses --lever-stage-min=N (integer 1-120, default 70); returns null when the value is invalid
 */
export function parseLeverStageMinutes(argv: string[]): number | null {
    const flag = argv.find(arg => arg.startsWith('--lever-stage-min='));
    if (!flag) return DEFAULT_LEVER_STAGE_MIN;
    const raw = (flag.split('=')[1] ?? '').trim();
    if (!/^\d+$/.test(raw)) return null;
    const parsed = parseInt(raw, 10);
    return parsed >= 1 && parsed <= 120 ? parsed : null;
}

/**
 * @summary Orders enabled sources by registry order (ashby, greenhouse, lever), whatever order the caller typed
 */
export function orderStages(sources: AtsSource[]): AtsSource[] {
    return SUPPORTED_ATS_SOURCES.filter(s => sources.includes(s));
}

export type PartitionItem = string | { slug: string; source?: string };

/**
 * @summary Distributes company slugs evenly across N worker shards using round-robin partitioning with source interleaving
 * @param items Array of company slugs or objects with slug and source
 * @param workerCount Number of worker shards
 * @returns 2D array of company slugs partitioned by shard
 */
export function partitionSlugs(items: PartitionItem[], workerCount: number): string[][] {
    if (items.length === 0) return [];
    const count = Math.max(1, Math.min(workerCount, items.length));
    const shards: string[][] = Array.from({ length: count }, () => []);

    const hasObjectWithSource = items.some(
        item => typeof item === 'object' && item !== null && item.source
    );

    if (hasObjectWithSource) {
        // Group by source
        const bySource = new Map<string, string[]>();
        for (const item of items) {
            const slug = typeof item === 'string' ? item : item.slug;
            const source = (typeof item === 'object' && item !== null && item.source) ? item.source : 'unknown';
            if (!bySource.has(source)) {
                bySource.set(source, []);
            }
            bySource.get(source)!.push(slug);
        }

        // Distribute each source evenly across shards
        for (const [, sourceSlugs] of bySource) {
            sourceSlugs.forEach((slug, idx) => {
                shards[idx % count].push(slug);
            });
        }
    } else {
        items.forEach((item, idx) => {
            const slug = typeof item === 'string' ? item : item.slug;
            shards[idx % count].push(slug);
        });
    }

    return shards.filter(s => s.length > 0);
}

/**
 * @summary Spawns a single OS worker process with watchdog timeout and resolves with WorkerResult
 * @param workerId Numeric ID of worker
 * @param slugs Company slugs assigned to worker
 * @param perWorkerConcurrency HTTP concurrency within worker
 * @param options Timeout and lifecycle callbacks
 * @returns Promise resolving to WorkerResult
 */
export function runWorkerShard(
    workerId: number,
    slugs: string[],
    perWorkerConcurrency: number,
    options: {
        workerTimeoutMs?: number;
        killGracePeriodMs?: number;
        sources?: AtsSource[];
        workerCount?: number;
        leverDeadlineMs?: number;
        onSpawn?: (child: ChildProcess) => void;
    } = {}
): Promise<WorkerResult> {
    return new Promise((resolve) => {
        const startTime = Date.now();
        const scraperPath = path.join(__dirname, 'Scraper.ts');
        const hasTsNode = process.execArgv.some(arg => arg.includes('ts-node'));
        const execArgv = hasTsNode ? process.execArgv : [...process.execArgv, '-r', 'ts-node/register'];

        const child = fork(scraperPath, ['--ipc-worker'], {
            execArgv,
            stdio: ['inherit', 'inherit', 'inherit', 'ipc']
        });

        if (options.onSpawn) {
            options.onSpawn(child);
        }

        let settled = false;
        let isTimeout = false;

        const timeoutMs = options.workerTimeoutMs ??
            (process.env.SCRAPE_WORKER_TIMEOUT_MS ? parseInt(process.env.SCRAPE_WORKER_TIMEOUT_MS, 10) : 900000);
        const graceMs = options.killGracePeriodMs ?? 10000;

        // Watchdog: SIGTERM on timeout, then SIGKILL after grace period
        const watchdogTimer = setTimeout(() => {
            if (!settled) {
                isTimeout = true;
                console.warn(`  ⚠️ [Watchdog] Worker #${workerId} exceeded timeout (${timeoutMs}ms). Sending SIGTERM...`);
                try {
                    child.kill('SIGTERM');
                } catch {
                    // child might have already exited
                }

                const killTimer = setTimeout(() => {
                    if (!settled) {
                        console.error(`  ❌ [Watchdog] Worker #${workerId} did not exit after SIGTERM grace period. Sending SIGKILL...`);
                        try {
                            child.kill('SIGKILL');
                        } catch {
                            // ignore kill error
                        }
                    }
                }, graceMs);

                if (typeof killTimer.unref === 'function') {
                    killTimer.unref();
                }
            }
        }, timeoutMs);

        const cleanupAndResolve = (result: WorkerResult) => {
            if (!settled) {
                settled = true;
                clearTimeout(watchdogTimer);
                resolve(result);
            }
        };

        child.on('message', (msg: any) => {
            const duration = Number(((Date.now() - startTime) / 1000).toFixed(1));
            if (msg?.type === 'worker_done') {
                cleanupAndResolve({
                    workerId,
                    pid: child.pid,
                    companies: slugs.length,
                    status: 'ok',
                    durationSeconds: duration,
                    report: msg.report as ErrorReportDocument
                });
            } else if (msg?.type === 'worker_error') {
                cleanupAndResolve({
                    workerId,
                    pid: child.pid,
                    companies: slugs.length,
                    status: 'failed',
                    durationSeconds: duration,
                    error: msg.error || 'Worker execution error'
                });
            }
        });

        child.on('error', err => {
            const duration = Number(((Date.now() - startTime) / 1000).toFixed(1));
            cleanupAndResolve({
                workerId,
                pid: child.pid,
                companies: slugs.length,
                status: isTimeout ? 'timeout' : 'failed',
                durationSeconds: duration,
                error: err.message || String(err)
            });
        });

        child.on('exit', (code, signal) => {
            const duration = Number(((Date.now() - startTime) / 1000).toFixed(1));
            if (code === 0 && !isTimeout) {
                // If message hasn't delivered worker_done, still resolve cleanly
                cleanupAndResolve({
                    workerId,
                    pid: child.pid,
                    companies: slugs.length,
                    status: 'ok',
                    durationSeconds: duration
                });
            } else {
                cleanupAndResolve({
                    workerId,
                    pid: child.pid,
                    companies: slugs.length,
                    status: isTimeout ? 'timeout' : 'failed',
                    durationSeconds: duration,
                    error: isTimeout
                        ? `Worker timed out after ${timeoutMs}ms (signal=${signal})`
                        : `Worker #${workerId} exited with code ${code} (signal=${signal})`
                });
            }
        });

        try {
            child.send({
                workerId,
                workerCount: options.workerCount ?? 1,
                slugs,
                concurrency: perWorkerConcurrency,
                sources: options.sources,
                ...(options.leverDeadlineMs !== undefined ? { leverDeadlineMs: options.leverDeadlineMs } : {})
            });
        } catch (err: any) {
            cleanupAndResolve({
                workerId,
                pid: child.pid,
                companies: slugs.length,
                status: 'failed',
                durationSeconds: 0,
                error: `Failed sending work to child: ${err.message || String(err)}`
            });
        }
    });
}

/** Active job counts, total and per source, from one read-only GROUP BY (BF-043) */
interface ActiveJobCounts {
    total: number;
    bySource: Partial<Record<AtsSource, number>>;
}

/** Longest wait for an active-job count before the report goes without it (BF-043) */
const ACTIVE_COUNT_TIMEOUT_MS = 60_000;

/**
 * @summary Counts active jobs in the database per source (one read-only GROUP BY), before the workers start and after
 *          they finish, for the report's "DB active jobs" row and the R-GATE-2 drop alarm; a failed or slow (> 60 s)
 *          count returns undefined and never changes the run outcome (BF-043)
 * @tags Telemetry, Report, BF-043
 */
async function countActiveJobs(): Promise<ActiveJobCounts | undefined> {
    let timer: NodeJS.Timeout | undefined;
    try {
        const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`timed out after ${ACTIVE_COUNT_TIMEOUT_MS / 1000} s`)), ACTIVE_COUNT_TIMEOUT_MS);
            timer.unref?.();
        });
        const rows = await Promise.race([
            prisma.job.groupBy({ by: ['source'], where: { active: true }, _count: { _all: true } }),
            timeout
        ]);
        const bySource: Partial<Record<AtsSource, number>> = {};
        let total = 0;
        for (const row of rows) {
            const n = row._count._all;
            const src = toAtsSource(row.source);
            bySource[src] = (bySource[src] ?? 0) + n;
            total += n;
        }
        return { total, bySource };
    } catch (err: unknown) {
        console.warn(`⚠️  Could not count active jobs for the report: ${err instanceof Error ? err.message : String(err)}`);
        return undefined;
    } finally {
        if (timer) clearTimeout(timer);
    }
}

/**
 * @summary Merges worker reports, applies the BF-017 failure policy, publishes the cache once (unless skipped), saves telemetry and prints the run summary; shared by the interleaved and staged runs
 */
async function finalizeRun(params: {
    results: WorkerResult[];
    workersSpawned: number;
    startedAtMs: number;
    argv: string[];
    options: ClusterScrapeOptions;
    decorate?: (report: ErrorReportDocument) => void;
    /** Active job counts measured before the workers started (BF-043) */
    activeBefore?: ActiveJobCounts;
}): Promise<ErrorReportDocument> {
    const { results, workersSpawned, startedAtMs, argv, options } = params;

    const successfulReports = results
        .filter(w => w.status === 'ok' && w.report)
        .map(w => w.report!);

    const hasFailures = results.some(w => w.status !== 'ok');

    const mergedReport = ErrorTracker.mergeReports(successfulReports, startedAtMs, 'cluster');
    mergedReport.run.workers = workersSpawned;
    mergedReport.workers = results.map(r => ({
        workerId: r.workerId,
        pid: r.pid,
        companies: r.companies,
        status: r.status,
        durationSeconds: r.durationSeconds,
        error: r.error,
        ...(r.stage ? { stage: r.stage } : {})
    }));
    params.decorate?.(mergedReport);
    const active = await countActiveJobs();
    mergedReport.summary.dbActiveJobsBefore = params.activeBefore?.total;
    mergedReport.summary.dbActiveJobsBySourceBefore = params.activeBefore?.bySource;
    mergedReport.summary.dbActiveJobsAfter = active?.total;
    mergedReport.summary.dbActiveJobsBySource = active?.bySource;

    if (hasFailures) {
        mergedReport.run.outcome = 'failed';
        mergedReport.run.exitCode = 1;
        mergedReport.cache = {
            attempted: false,
            status: 'skipped_incomplete_run',
            durationMs: 0
        };

        for (const failedWorker of results.filter(w => w.status !== 'ok')) {
            if (!mergedReport.categories['worker_failed']) {
                mergedReport.categories['worker_failed'] = { count: 0 };
            }
            mergedReport.categories['worker_failed'].count++;
            mergedReport.events.push({
                timestamp: new Date().toISOString(),
                category: 'worker_failed',
                companySlug: `worker-${failedWorker.workerId}`,
                message: `${failedWorker.stage ? `Stage ${failedWorker.stage}: ` : ''}Worker #${failedWorker.workerId} ${failedWorker.status}: ${failedWorker.error || 'failure during scrape'}`,
                actionTaken: failedWorker.status
            });
        }
    } else {
        const isSkipPublish = argv.includes('--skip-publish') || options.skipPublish;
        if (isSkipPublish) {
            await recordScrapeFinished({
                scrapeFinishedAt: new Date().toISOString(),
                redis: options.redis
            });
            mergedReport.cache = {
                attempted: false,
                status: 'skipped_flag',
                durationMs: 0
            };
            mergedReport.run.outcome = 'success';
            mergedReport.run.exitCode = 0;
        } else {
            try {
                const publishResult = await publishCacheGeneration({
                    runId: mergedReport.run.runId,
                    scrapeFinishedAt: new Date().toISOString(),
                    prisma,
                    redis: options.redis,
                    dryRun: argv.includes('--dry-run') || options.dryRun,
                    force: argv.includes('--force') || options.force
                });
                mergedReport.cache = publishResult;
                if (publishResult.status === 'published' || publishResult.status.startsWith('skipped')) {
                    mergedReport.run.outcome = 'success';
                    mergedReport.run.exitCode = 0;
                } else {
                    mergedReport.run.outcome = 'failed';
                    mergedReport.run.exitCode = 2;
                }
            } catch (err: any) {
                mergedReport.cache = {
                    attempted: true,
                    status: 'failed',
                    durationMs: 0,
                    error: err.message || String(err)
                };
                mergedReport.run.outcome = 'failed';
                mergedReport.run.exitCode = 2;
            }
        }
    }

    const savedPath = ErrorTracker.saveMergedReport(mergedReport);

    console.log(`\n🏁 MULTI-PROCESS SCRAPE COMPLETE in ${mergedReport.summary.durationSeconds}s`);
    console.log(`   Workers Spawned        : ${workersSpawned} (Success: ${results.filter(r => r.status === 'ok').length}, Failed: ${results.filter(r => r.status !== 'ok').length})`);
    console.log(`   Companies Attempted    : ${mergedReport.summary.companiesAttempted}`);
    console.log(`   Companies With Jobs    : ${mergedReport.summary.companiesWithJobs}`);
    console.log(`   GraphQL Fallbacks Used : ${mergedReport.summary.graphqlFallbacksUsed}`);
    console.log(`   Total Jobs Collected   : ${mergedReport.summary.jobsCollected}`);
    console.log(`   Jobs Sanitized/Filtered: ${mergedReport.summary.jobsSanitized} / ${mergedReport.summary.jobsFilteredOut}`);
    if (savedPath) {
        console.log(`   📋 Aggregated Telemetry: ${savedPath}`);
    }

    return mergedReport;
}

/**
 * @summary Converts settled worker promises into WorkerResults, optionally tagging each with its stage source
 */
function settledToResults(
    settled: PromiseSettledResult<WorkerResult>[],
    shards: string[][],
    stage?: AtsSource
): WorkerResult[] {
    return settled.map((s, idx) => {
        if (s.status === 'fulfilled') {
            return stage ? { ...s.value, stage } : s.value;
        }
        return {
            workerId: idx + 1,
            companies: shards[idx].length,
            status: 'failed' as const,
            durationSeconds: 0,
            error: s.reason?.message || String(s.reason),
            ...(stage ? { stage } : {})
        };
    });
}

/**
 * @summary Registers single SIGINT/SIGTERM listeners forwarding signals to active children and returns cleanup callback
 */
function registerSignalForwarders(activeChildren: Set<ChildProcess>): () => void {
    const forwardSignal = (signal: 'SIGINT' | 'SIGTERM') => {
        console.warn(`\n⚠️  Coordinator received ${signal}. Forwarding to ${activeChildren.size} active worker processes...`);
        for (const child of activeChildren) {
            try {
                child.kill(signal);
            } catch {
                // child may have already exited
            }
        }
    };
    const sigintListener = () => forwardSignal('SIGINT');
    const sigtermListener = () => forwardSignal('SIGTERM');
    process.once('SIGINT', sigintListener);
    process.once('SIGTERM', sigtermListener);
    return () => {
        process.removeListener('SIGINT', sigintListener);
        process.removeListener('SIGTERM', sigtermListener);
    };
}

/**
 * @summary Partitions selected companies into worker shards, spawns processes with child tracking, and collects WorkerResults
 */
async function executeShards(params: {
    companies: Array<{ slug: string; source?: string }>;
    workerCount: number;
    sources: AtsSource[];
    activeChildren: Set<ChildProcess>;
    workerTimeoutMs?: number;
    killGracePeriodMs?: number;
    leverDeadlineMs?: number;
    stage?: AtsSource;
    onBeforeSpawn?: (shardsCount: number, perWorkerConcurrency: number) => void;
}): Promise<WorkerResult[]> {
    const {
        companies,
        workerCount,
        sources,
        activeChildren,
        workerTimeoutMs,
        killGracePeriodMs,
        leverDeadlineMs,
        stage,
        onBeforeSpawn
    } = params;

    const shards = partitionSlugs(companies, workerCount);
    const perWorkerConcurrency = companies.length > 100 ? 12 : Math.max(5, Math.ceil(20 / shards.length));
    onBeforeSpawn?.(shards.length, perWorkerConcurrency);

    let settled: PromiseSettledResult<WorkerResult>[];
    try {
        settled = await Promise.allSettled(
            shards.map((shardSlugs, idx) =>
                runWorkerShard(idx + 1, shardSlugs, perWorkerConcurrency, {
                    workerTimeoutMs,
                    killGracePeriodMs,
                    sources,
                    workerCount: shards.length,
                    leverDeadlineMs,
                    onSpawn: child => activeChildren.add(child)
                })
            )
        );
    } finally {
        activeChildren.clear();
    }

    return settledToResults(settled, shards, stage);
}

/**
 * @summary Executes one source stage (select, shard with 1 worker for Lever, run shards, collect StageResult)
 */
export async function runStage(source: AtsSource, ctx: StageContext): Promise<StageResult> {
    const isLever = source === 'lever';
    const hasLabel = ctx.stageIndex !== undefined && ctx.totalStages !== undefined;
    const label = hasLabel ? `${ctx.stageIndex}/${ctx.totalStages}` : '';

    const { companies, leverAvailable, leverCap } = await selectCompanies(prisma, {
        sources: [source],
        statusFilter: ctx.statusFilter,
        explicitSlugs: ctx.explicitSlugs,
        leverMaxBoards: ctx.leverMaxBoards,
        select: { slug: true, source: true }
    });

    if (companies.length === 0) {
        console.log(`⏭  Stage ${label ? `${label} ` : ''}${source}: no active companies, skipped`);
        return {
            source,
            companies: 0,
            workerCount: 0,
            durationMs: 0,
            results: [],
            failed: false,
            ...(isLever ? { leverAvailable, leverCap } : {})
        };
    }

    // Lever's 1 req/s Crawl-delay limit is global, so extra workers add no throughput; force 1 worker.
    const workerCount = isLever ? 1 : resolveWorkerCount(ctx.argv, companies.length);
    const stopStartingMs = isLever
        ? Math.max(60_000, (ctx.leverStageMin - LEVER_STAGE_DEADLINE_MARGIN_MIN) * 60_000)
        : undefined;
    const watchdogMs = isLever
        ? (ctx.leverStageMin + LEVER_STAGE_DEADLINE_MARGIN_MIN) * 60_000
        : ctx.options.workerTimeoutMs;

    const stageStart = Date.now();
    const results = await executeShards({
        companies,
        workerCount,
        sources: [source],
        activeChildren: ctx.activeChildren,
        workerTimeoutMs: watchdogMs,
        killGracePeriodMs: ctx.options.killGracePeriodMs,
        leverDeadlineMs: stopStartingMs,
        stage: source,
        onBeforeSpawn: shardsCount => {
            console.log(`▶ Stage ${label ? `${label}: ` : ''}${source} (${companies.length} boards, ${shardsCount} worker(s))`);
        }
    });

    const durationMs = Date.now() - stageStart;
    const okCount = results.filter(r => r.status === 'ok').length;
    console.log(
        `✔ Stage ${label ? `${label}: ` : ''}${source} done in ${(durationMs / 1000).toFixed(1)}s (${okCount}/${results.length} workers ok)\n`
    );

    return {
        source,
        companies: companies.length,
        workerCount: results.length,
        durationMs,
        results,
        failed: results.some(r => r.status !== 'ok'),
        ...(isLever ? { leverAvailable, leverCap } : {})
    };
}

/**
 * @summary Staged scrape (BF-025): runs each enabled source as its own stage in registry order (ashby, greenhouse, lever), isolates stage failures, then merges and publishes once. The Lever stage always uses 1 worker because its 1 request/s limit is global.
 */
async function runStagedScrape(params: {
    argv: string[];
    options: ClusterScrapeOptions;
    enabledSources: AtsSource[];
    explicitSlugs?: string[];
    startedAtMs: number;
}): Promise<ErrorReportDocument | null> {
    const { argv, options, enabledSources, explicitSlugs, startedAtMs } = params;

    const leverStageMin =
        options.leverStageMin !== undefined ? options.leverStageMin : parseLeverStageMinutes(argv);
    if (
        leverStageMin === null ||
        typeof leverStageMin !== 'number' ||
        !Number.isInteger(leverStageMin) ||
        leverStageMin < 1 ||
        leverStageMin > 120
    ) {
        console.error('❌ Invalid --lever-stage-min: use a whole number of minutes from 1 to 120');
        process.exit(1);
    }
    const leverMaxBoards = options.leverMaxBoards ?? parseLeverMaxBoards(argv, STAGED_LEVER_MAX_BOARDS);
    const stages = orderStages(enabledSources);

    const isSundayUtc = new Date().getUTCDay() === 0;
    const recheckNotFound = argv.includes('--recheck-not-found') || isSundayUtc;
    const statusFilter: Prisma.CompanyWhereInput['status'] = recheckNotFound ? { in: ['ACTIVE', 'NOT_FOUND'] } : 'ACTIVE';

    console.log(`⚡ STAGED CLUSTER SCRAPER: ${stages.join(' → ')}\n`);
    const activeBefore = await countActiveJobs();

    const activeChildren = new Set<ChildProcess>();
    const unregisterSignals = registerSignalForwarders(activeChildren);

    const allResults: WorkerResult[] = [];
    const stageStats: StageResult[] = [];
    let totalWorkers = 0;

    try {
        try {
            for (let i = 0; i < stages.length; i++) {
                const stageResult = await runStage(stages[i], {
                    argv,
                    options,
                    statusFilter,
                    explicitSlugs,
                    leverMaxBoards,
                    leverStageMin,
                    activeChildren,
                    stageIndex: i + 1,
                    totalStages: stages.length
                });
                if (stageResult.companies === 0) {
                    continue;
                }
                allResults.push(...stageResult.results);
                totalWorkers += stageResult.workerCount;
                stageStats.push(stageResult);
            }
        } finally {
            unregisterSignals();
        }

        if (stageStats.length === 0) {
            console.log('⚠️  No active companies found in database. Run: npm run seed');
            return null;
        }

        return await finalizeRun({
            results: allResults,
            workersSpawned: totalWorkers,
            startedAtMs,
            argv,
            options,
            activeBefore,
            decorate: merged => {
                const bySource = (merged.summary.bySource = merged.summary.bySource || {});
                for (const stat of stageStats) {
                    const entry = (bySource[stat.source] = bySource[stat.source] || {
                        companiesAttempted: 0,
                        companiesWithJobs: 0,
                        jobsCollected: 0,
                        notFound: 0,
                        apiErrors: 0
                    });
                    entry.durationMs = stat.durationMs;
                    if (stat.source === 'lever') {
                        if (typeof stat.leverAvailable === 'number') entry.boardsAvailable = stat.leverAvailable;
                        if (typeof stat.leverCap === 'number' && Number.isFinite(stat.leverCap)) {
                            entry.boardsCap = stat.leverCap;
                        }
                    }
                }
            }
        });
    } finally {
        await prisma.$disconnect();
    }
}

/**
 * @summary Entry point for multi-process scraping across OS worker processes with signal forwarding and fault tolerance
 * @param argv Command line arguments
 * @param options Cluster scraping options
 * @returns Aggregated ErrorReportDocument or null if no companies found
 */
export async function runClusterScrape(
    argv: string[] = process.argv,
    options: ClusterScrapeOptions = {}
): Promise<ErrorReportDocument | null> {
    const startedAtMs = Date.now();

    const sourcesFlag = argv.find(arg => arg.startsWith('--sources='));
    const slugsFlag = argv.find(arg => arg.startsWith('--slugs='));

    let enabledSources: AtsSource[];
    if (options.sources && options.sources.length > 0) {
        enabledSources = options.sources;
    } else if (sourcesFlag) {
        const raw = sourcesFlag.split('=')[1];
        try {
            enabledSources = parseAtsSources(raw);
        } catch (err: unknown) {
            console.error(`❌ ${(err as Error).message}`);
            process.exit(1);
        }
    } else {
        enabledSources = ['ashby'];
    }

    let explicitSlugs = options.slugs;
    if (!explicitSlugs && slugsFlag) {
        explicitSlugs = slugsFlag.split('=')[1].split(',').map(s => s.trim()).filter(Boolean);
    }

    if (argv.includes('--staged') || options.staged === true) {
        return runStagedScrape({ argv, options, enabledSources, explicitSlugs, startedAtMs });
    }
    if (argv.some(arg => arg.startsWith('--lever-stage-min=')) || options.leverStageMin !== undefined) {
        console.warn('⚠️  --lever-stage-min only applies with --staged; ignored.');
    }

    const isSundayUtc = new Date().getUTCDay() === 0;
    const recheckNotFound = argv.includes('--recheck-not-found') || isSundayUtc;
    const statusFilter: Prisma.CompanyWhereInput['status'] = recheckNotFound ? { in: ['ACTIVE', 'NOT_FOUND'] } : 'ACTIVE';

    try {
        const { companies } = await selectCompanies(prisma, {
            sources: enabledSources,
            statusFilter,
            explicitSlugs,
            leverMaxBoards: options.leverMaxBoards ?? parseLeverMaxBoards(argv),
            select: { slug: true, source: true }
        });

        if (companies.length === 0) {
            console.log('⚠️  No active companies found in database. Run: npm run seed');
            return null;
        }

        const workerCount = resolveWorkerCount(argv, companies.length);
        const activeBefore = await countActiveJobs();
        const activeChildren = new Set<ChildProcess>();
        const unregisterSignals = registerSignalForwarders(activeChildren);

        let results: WorkerResult[];
        try {
            results = await executeShards({
                companies,
                workerCount,
                sources: enabledSources,
                activeChildren,
                workerTimeoutMs: options.workerTimeoutMs,
                killGracePeriodMs: options.killGracePeriodMs,
                onBeforeSpawn: (shardsCount, perWorkerConcurrency) => {
                    console.log(`⚡ MULTI-PROCESS CLUSTER SCRAPER`);
                    console.log(`   Active Companies : ${companies.length}`);
                    console.log(`   OS Worker Procs  : ${shardsCount} (CPU cores available: ${os.cpus().length})`);
                    console.log(`   Per-Worker HTTP  : ${perWorkerConcurrency} concurrent requests\n`);
                }
            });
        } finally {
            unregisterSignals();
        }

        return await finalizeRun({ results, workersSpawned: results.length, startedAtMs, argv, options, activeBefore });
    } finally {
        await prisma.$disconnect();
    }
}

if (require.main === module) {
    runClusterScrape()
        .then(report => {
            const exitCode = report?.run.exitCode ?? 0;
            process.exit(exitCode);
        })
        .catch(err => {
            console.error('❌ Cluster scrape fatal error:', err);
            process.exit(1);
        });
}
