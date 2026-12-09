/**
 * @file Core Ashby job scraper (High-Performance)
 * @summary Fetches jobs from Ashby API using adaptive concurrency, streaming batch DB writes, and stale job deactivation
 * @tags Core, Ashby API, Batch, Concurrent, High-Performance
 */

import { PrismaClient, Prisma } from '@prisma/client';
import crypto from 'crypto';
import { createLimiter, AdaptiveLimiter } from '../lib/Concurrency';
import {
    AshbyJob,
    extractSalary
} from '../lib/AshbyClient';
import {
    sanitizeJsonMetadata,
    sanitizeText
} from '../lib/Sanitizer';
import { toIsoCountry } from '../lib/Country';
import { ErrorTracker, ErrorReportDocument } from '../lib/ErrorTracker';
import { publishCacheGeneration, recordScrapeFinished } from '../cache/Publisher';
import { resolveLastUpdated, PrevJobState, extractNormVersion } from './ResolveLastUpdated';
import { AtsClient, BoardRef, NormalizedJob } from '../lib/ats/AtsClient';
import { AtsSource, DbAts, parseAtsSources, toAtsSource, ATS_SOURCES } from '../lib/ats/source';
import { DEFAULT_CLIENT_SOURCES, createAtsClient } from '../lib/ats/registry';
import { resolveJobPlace, secondaryTexts } from '../lib/ats/place';
import { parseLeverMaxBoards, selectCompanies } from './selectCompanies';

const prisma = new PrismaClient();

// Configuration
const CONCURRENCY_LIMIT = 15;  // Parallel API requests
const BATCH_SIZE = 100;        // Jobs per DB transaction

export interface ContentHashFields {
    title: string;
    location?: string | null;
    department?: string | null;
    salary?: {
        min?: number | null;
        max?: number | null;
        currency?: string | null;
        interval?: string | null;
    } | null;
    isRemote?: boolean;
    workplaceType?: string | null;
    employmentType?: string | null;
    publishedAt?: string | Date | null;
    applyUrl: string;
    isListed?: boolean;
    country?: string | null;
    region?: string | null;
    city?: string | null;
    descriptionHtml?: string | null;
    descriptionPlain?: string | null;
    team?: string | null;
    secondaryLocations?: Array<{ location?: string } | string> | null;
}

/**
 * @summary Deterministic JSON stringifier sorting object keys alphabetically
 */
export function stableStringify(val: any): string {
    if (val === null || typeof val !== 'object') {
        return JSON.stringify(val);
    }
    if (Array.isArray(val)) {
        return '[' + val.map(v => (v === undefined ? 'null' : stableStringify(v))).join(',') + ']';
    }
    const keys = Object.keys(val).sort();
    const parts: string[] = [];
    for (const key of keys) {
        const v = val[key];
        if (v !== undefined) {
            parts.push(`${JSON.stringify(key)}:${stableStringify(v)}`);
        }
    }
    return '{' + parts.join(',') + '}';
}

/**
 * @summary Computes 32-character MD5 content hash over explicit fields after sanitization
 */
export function computeJobContentHash(fields: ContentHashFields): string {
    const salaryMin = fields.salary?.min ?? null;
    const salaryMax = fields.salary?.max ?? null;
    const salaryCurrency = fields.salary?.currency ?? null;
    const salaryInterval = fields.salary?.interval ?? null;

    const secondary = Array.isArray(fields.secondaryLocations)
        ? fields.secondaryLocations
            .map(loc => (typeof loc === 'string' ? loc : loc?.location))
            .filter((loc): loc is string => Boolean(loc))
            .sort()
        : [];

    let publishedAtStr: string | null = null;
    if (fields.publishedAt instanceof Date) {
        publishedAtStr = fields.publishedAt.toISOString();
    } else if (typeof fields.publishedAt === 'string') {
        publishedAtStr = fields.publishedAt;
    }

    const canonical = {
        applyUrl: fields.applyUrl || '',
        city: fields.city ?? null,
        country: fields.country ?? null,
        department: fields.department ?? null,
        descriptionHtml: fields.descriptionHtml || '',
        descriptionPlain: fields.descriptionPlain || '',
        employmentType: fields.employmentType ?? null,
        isListed: fields.isListed !== false,
        isRemote: Boolean(fields.isRemote),
        location: fields.location ?? null,
        publishedAt: publishedAtStr,
        region: fields.region ?? null,
        salary: {
            currency: salaryCurrency,
            interval: salaryInterval,
            max: salaryMax,
            min: salaryMin
        },
        secondaryLocations: secondary,
        team: fields.team ?? null,
        title: fields.title || '',
        workplaceType: fields.workplaceType ?? null
    };

    return crypto.createHash('md5').update(stableStringify(canonical)).digest('hex');
}

/**
 * @summary Stable key over the structured place inputs that are not hashed (Ashby postal address, Greenhouse offices, Lever country)
 * @tags Freshness, Place, BF-031
 */
export function placeInputsKey(postalAddress: unknown, metadata: unknown): string {
    const isPlainObject = (v: unknown): v is Record<string, unknown> =>
        typeof v === 'object' && v !== null && !Array.isArray(v);
    // Prisma.DbNull / JsonNull are class instances, not plain JSON objects
    const postal = isPlainObject(postalAddress) && Object.getPrototypeOf(postalAddress) === Object.prototype ? postalAddress : null;
    const meta = isPlainObject(metadata) ? metadata : {};
    return stableStringify({
        postal,
        offices: meta.offices ?? null,
        country: meta.country ?? null
    });
}

/**
 * @summary True when a stored job's contentHash differs only because our parsed country/region/city changed and every unhashed structured place input is unchanged (Greenhouse/Lever parser-made postal excluded, SA-15)
 * @tags Freshness, Place, BF-031
 */
export function isPlaceOnlyChange(
    prev: (Pick<PrevJobState, 'contentHash' | 'country' | 'region' | 'city' | 'metadata'> & { postalAddress?: unknown }) | null | undefined,
    next: { contentHash: string; hashInput?: ContentHashFields; postalAddress?: unknown; metadata?: unknown; source?: string | null }
): boolean {
    if (!prev || !next.hashInput || prev.contentHash === next.contentHash) {
        return false;
    }
    // SA-15: Greenhouse/Lever postal is our own parser output, so it moves with country/region/city on a parser fix and
    // must not count as a structured source input. Ashby's postal is Ashby's own address and still counts.
    const postalCounts = !next.source || ATS_SOURCES[toAtsSource(next.source)].postalFromSource;
    const prevPostal = postalCounts ? prev.postalAddress : null;
    const nextPostal = postalCounts ? next.postalAddress : null;
    if (placeInputsKey(prevPostal, prev.metadata) !== placeInputsKey(nextPostal, next.metadata)) {
        return false;
    }
    const withStoredPlace = computeJobContentHash({
        ...next.hashInput,
        country: prev.country ?? null,
        region: prev.region ?? null,
        city: prev.city ?? null
    });
    return withStoredPlace === prev.contentHash;
}

/**
 * @summary When the source sent no publish date but the stored row has one, keeps the stored date and recomputes the hash
 * with it, so a date missing from one scrape is neither written as null nor counted as a content change (posted filter)
 * @tags Freshness, publishedAt
 */
export function withStoredPublishedAt<T extends { publishedAt: Date | null; contentHash: string; hashInput?: ContentHashFields }>(
    job: T,
    prev: { publishedAt?: Date | string | null } | null | undefined
): T {
    if (job.publishedAt || !prev?.publishedAt || !job.hashInput) {
        return job;
    }
    const stored = prev.publishedAt instanceof Date ? prev.publishedAt : new Date(prev.publishedAt);
    if (Number.isNaN(stored.getTime())) {
        return job;
    }
    const hashInput: ContentHashFields = { ...job.hashInput, publishedAt: stored.toISOString() };
    return { ...job, publishedAt: stored, hashInput, contentHash: computeJobContentHash(hashInput) };
}

/**
 * @summary Decides whether an existing row must be rewritten: hash changed, reactivated, or stored on an older normalizer version (B7 catch-up, BF-031)
 * @tags Freshness, Normalizer, BF-031
 */
export function needsExistingRowUpdate(
    prev: { contentHash: string; active: boolean; metadata?: unknown },
    next: { contentHash: string; metadata?: unknown }
): boolean {
    return prev.contentHash !== next.contentHash || !prev.active || extractNormVersion(prev.metadata) !== extractNormVersion(next.metadata);
}

/**
 * @summary Counts one written job on the tracker for the slow (per-row upsert) paths: no stored row = created, a
 *          stored row that needed a rewrite = updated (reactivated when it was closed), anything else = unchanged (BF-043)
 * @tags Telemetry, Report, BF-043
 */
function countWrite(
    tracker: ErrorTracker,
    prev: { contentHash: string; active: boolean; metadata?: unknown } | null | undefined,
    next: { contentHash: string; metadata?: unknown }
): void {
    if (!prev) {
        tracker.jobsCreated++;
    } else if (needsExistingRowUpdate(prev, next)) {
        tracker.jobsUpdated++;
        if (!prev.active) tracker.jobsReactivated++;
    } else {
        tracker.jobsUnchanged++;
    }
}

export interface ProcessedJob {
    ashbyId: string;
    externalId: string;
    source: DbAts;
    title: string;
    companySlug: string;
    departmentId: string | null;
    locationId: string | null;
    applyUrl: string;
    salaryMin: number | null;
    salaryMax: number | null;
    salaryCurrency: string | null;
    salaryInterval: string | null;
    isRemote: boolean;
    workplaceType: string | null;
    employmentType: string | null;
    publishedAt: Date | null;
    updatedAt?: Date | null;
    isListed: boolean;
    country: string | null;
    region: string | null;
    city: string | null;
    postalAddress: Prisma.InputJsonValue;
    metadata: Prisma.InputJsonValue;
    contentHash: string;
    fetchMode?: 'primary' | 'fallback' | 'none';
    /** Exact fields contentHash was computed from; lets batchUpsertJobs detect place-only changes (BF-031). */
    hashInput?: ContentHashFields;
}

export interface AshbyScraperOptions {
    clients?: Map<AtsSource, AtsClient>;
    prisma?: PrismaClient;
    leverMinIntervalMs?: number;
    leverInitialDelayMs?: number;
    leverDeadlineMs?: number;
}

export const DEFAULT_LEVER_DEADLINE_MS = 11 * 60_000;

/**
 * @summary High-performance scraper class with adaptive concurrency, 3-strike quarantine, stale job deactivation, and streaming batch DB writes
 */
export class AshbyScraper {
    private db: PrismaClient;
    private clients: Map<AtsSource, AtsClient>;
    private readonly leverMinIntervalMs?: number;
    private readonly leverInitialDelayMs?: number;
    private readonly leverDeadlineMs: number;
    private limiters = new Map<AtsSource, AdaptiveLimiter>();
    private departmentCache = new Map<string, string>();
    private departmentInFlight = new Map<string, Promise<string>>();
    private locationCache = new Map<string, string>();
    private locationInFlight = new Map<string, Promise<string>>();
    private companiesWithExistingJobs = new Set<string>();
    private hasLoadedExistingJobSlugs = false;

    constructor(options: AshbyScraperOptions = {}) {
        this.db = options.prisma ?? prisma;
        this.leverMinIntervalMs = options.leverMinIntervalMs;
        this.leverInitialDelayMs = options.leverInitialDelayMs;
        this.leverDeadlineMs = options.leverDeadlineMs ?? DEFAULT_LEVER_DEADLINE_MS;
        if (options.clients) {
            this.clients = new Map(options.clients);
        } else {
            this.clients = new Map<AtsSource, AtsClient>(
                DEFAULT_CLIENT_SOURCES.map(source => [source, createAtsClient(source)])
            );
        }
    }

    /**
     * @summary Gets or creates an adaptive concurrency limiter for a specific ATS source
     */
    public getLimiter(source: AtsSource, concurrency: number): AdaptiveLimiter {
        let limiter = this.limiters.get(source);
        if (!limiter) {
            const initialConcurrency =
                source === 'lever'
                    ? 1
                    : source === 'greenhouse'
                    ? Math.min(concurrency, 5)
                    : concurrency;
            limiter = createLimiter(initialConcurrency);
            this.limiters.set(source, limiter);
        }
        return limiter;
    }

    /**
     * @summary Deactivates jobs in the database that are no longer listed on the company's live board.
     *          A failed write rejects, so the caller can report it (BF-035, search audit SA-17)
     */
    public async deactivateStaleJobs(
        companySlug: string,
        activeAshbyIds: string[]
    ): Promise<number> {
        const updateManyFn = (this.db.job as any)?.updateMany;
        if (typeof updateManyFn !== 'function') return 0;

        const res = await updateManyFn({
            where: {
                companySlug,
                active: true,
                ashbyId: { notIn: activeAshbyIds }
            },
            data: { active: false }
        });
        return res?.count ?? 0;
    }

    /**
     * @summary Runs deactivateStaleJobs and records a failed write as a db_error event without counting it in
     *          dbErrors, so the report shows it while the run's exit code, enrichment and publish are unchanged
     *          (the next successful run closes the jobs) (BF-035, search audit SA-17). Closed jobs are counted in
     *          jobsDeactivated (BF-043)
     */
    private async deactivateStaleJobsReported(
        companySlug: string,
        activeIds: string[],
        tracker: ErrorTracker,
        source: AtsSource
    ): Promise<void> {
        try {
            tracker.jobsDeactivated += await this.deactivateStaleJobs(companySlug, activeIds);
        } catch (err: unknown) {
            tracker.recordEvent({
                category: 'db_error',
                source,
                companySlug,
                message: `Deactivating closed jobs failed: ${err instanceof Error ? err.message : String(err)}`,
                actionTaken: 'deactivation_failed'
            });
        }
    }

    /**
     * @summary Creates MD5 hash of job content for change detection over explicit sanitized fields
     */
    public generateHash(job: AshbyJob | ContentHashFields): string {
        if ('salary' in job && typeof (job as any).salary === 'object' && ('min' in (job as any).salary || 'max' in (job as any).salary)) {
            return computeJobContentHash(job as ContentHashFields);
        }
        const ashbyJob = job as AshbyJob;
        const salary = extractSalary(ashbyJob);
        const postal = ashbyJob.address?.postalAddress;
        const secondaryLocations = ashbyJob.secondaryLocations || (ashbyJob as any).metadata?.secondaryLocations || [];
        const structuredCountry = toIsoCountry(postal?.addressCountry);
        const resolvedPlace = resolveJobPlace({
            primary: sanitizeText(ashbyJob.location),
            secondary: secondaryTexts(secondaryLocations),
            structured:
                postal && structuredCountry
                    ? {
                        country: structuredCountry,
                        region: postal.addressRegion ? sanitizeText(postal.addressRegion) : null,
                        city: postal.addressLocality ? sanitizeText(postal.addressLocality) : null,
                    }
                    : null,
        });
        return computeJobContentHash({
            title: sanitizeText(ashbyJob.title),
            location: sanitizeText(ashbyJob.location) || null,
            department: sanitizeText(ashbyJob.department) || null,
            salary: {
                min: salary.min ?? null,
                max: salary.max ?? null,
                currency: salary.currency ?? null,
                interval: salary.interval ?? null
            },
            isRemote: Boolean(ashbyJob.isRemote),
            workplaceType: ashbyJob.workplaceType ?? null,
            employmentType: ashbyJob.employmentType ?? null,
            publishedAt: ashbyJob.publishedAt ? new Date(ashbyJob.publishedAt).toISOString() : null,
            applyUrl: ashbyJob.applyUrl || '',
            isListed: ashbyJob.isListed !== false,
            country: resolvedPlace.country,
            region: resolvedPlace.region,
            city: resolvedPlace.city,
            descriptionHtml: ashbyJob.descriptionHtml || (ashbyJob as any).metadata?.descriptionHtml || '',
            descriptionPlain: ashbyJob.descriptionPlain || (ashbyJob as any).metadata?.descriptionPlain || '',
            team: ashbyJob.team || (ashbyJob as any).metadata?.team || null,
            secondaryLocations
        });
    }

    /**
     * @summary Gets or creates department with in-memory caching and concurrent in-flight deduplication
     */
    private async getOrCreateDepartment(name: string): Promise<string | null> {
        if (!name) return null;

        // Check resolved cache first
        if (this.departmentCache.has(name)) {
            return this.departmentCache.get(name)!;
        }

        // Check in-flight promise to avoid concurrent P2002 upsert race
        if (this.departmentInFlight.has(name)) {
            return await this.departmentInFlight.get(name)!;
        }

        const promise = (async () => {
            try {
                const dept = await this.db.department.upsert({
                    where: { name },
                    update: {},
                    create: { name }
                });
                this.departmentCache.set(name, dept.id);
                return dept.id;
            } catch (err) {
                const findUniqueFn = (this.db.department as any)?.findUnique;
                if (typeof findUniqueFn === 'function') {
                    const existing = await findUniqueFn({ where: { name } });
                    if (existing?.id) {
                        this.departmentCache.set(name, existing.id);
                        return existing.id;
                    }
                }
                throw err;
            } finally {
                this.departmentInFlight.delete(name);
            }
        })();

        this.departmentInFlight.set(name, promise);
        return await promise;
    }

    /**
     * @summary Gets or creates location with in-memory caching, concurrent in-flight deduplication, and cross-process P2002 race recovery
     */
    private async getOrCreateLocation(name: string): Promise<string | null> {
        if (!name) return null;

        // Check resolved cache first
        if (this.locationCache.has(name)) {
            return this.locationCache.get(name)!;
        }

        // Check in-flight promise to avoid concurrent P2002 upsert race
        if (this.locationInFlight.has(name)) {
            return await this.locationInFlight.get(name)!;
        }

        const promise = (async () => {
            try {
                const loc = await this.db.location.upsert({
                    where: { name },
                    update: {},
                    create: { name }
                });
                this.locationCache.set(name, loc.id);
                return loc.id;
            } catch (err) {
                const findUniqueFn = (this.db.location as any)?.findUnique;
                if (typeof findUniqueFn === 'function') {
                    const existing = await findUniqueFn({ where: { name } });
                    if (existing?.id) {
                        this.locationCache.set(name, existing.id);
                        return existing.id;
                    }
                }
                throw err;
            } finally {
                this.locationInFlight.delete(name);
            }
        })();

        this.locationInFlight.set(name, promise);
        return await promise;
    }

    /**
     * @summary Processes jobs in batches using database transactions with per-job fallback on error, counting created,
     *          updated (reactivated), and unchanged jobs on the tracker once each batch's writes succeed (BF-043)
     */
    private async batchUpsertJobs(processedJobs: ProcessedJob[], tracker?: ErrorTracker) {
        if (processedJobs.length === 0) return;

        const buildUpsertArgs = (job: ProcessedJob, prev?: PrevJobState | null) => {
            const now = new Date();
            const createResolved = resolveLastUpdated(null, job, now);
            const updateResolved = resolveLastUpdated(
                prev,
                { ...job, placeOnlyChange: isPlaceOnlyChange(prev, job) },
                now
            );
            return {
                where: { ashbyId: job.ashbyId },
                create: {
                    ashbyId: job.ashbyId,
                    source: job.source ?? 'ASHBY',
                    externalId: job.externalId ?? job.ashbyId,
                    title: job.title,
                    companySlug: job.companySlug,
                    departmentId: job.departmentId ?? null,
                    locationId: job.locationId ?? null,
                    applyUrl: job.applyUrl,
                    salaryMin: job.salaryMin ?? null,
                    salaryMax: job.salaryMax ?? null,
                    salaryCurrency: job.salaryCurrency ?? null,
                    salaryInterval: job.salaryInterval ?? null,
                    isRemote: job.isRemote,
                    workplaceType: job.workplaceType ?? null,
                    employmentType: job.employmentType ?? null,
                    publishedAt: job.publishedAt ?? null,
                    isListed: job.isListed,
                    country: job.country ?? null,
                    region: job.region ?? null,
                    city: job.city ?? null,
                    postalAddress: job.postalAddress ?? Prisma.DbNull,
                    metadata: job.metadata,
                    contentHash: job.contentHash,
                    lastSeenAt: now,
                    lastUpdatedAt: createResolved.lastUpdatedAt,
                    lastUpdatedSource: createResolved.lastUpdatedSource,
                    active: true
                },
                update: {
                    source: job.source ?? 'ASHBY',
                    externalId: job.externalId ?? job.ashbyId,
                    title: job.title,
                    departmentId: job.departmentId ?? null,
                    locationId: job.locationId ?? null,
                    applyUrl: job.applyUrl,
                    salaryMin: job.salaryMin ?? null,
                    salaryMax: job.salaryMax ?? null,
                    salaryCurrency: job.salaryCurrency ?? null,
                    salaryInterval: job.salaryInterval ?? null,
                    isRemote: job.isRemote,
                    workplaceType: job.workplaceType ?? null,
                    employmentType: job.employmentType ?? null,
                    // A source that omits the date on one scrape must not wipe the stored first-publish date (posted filter)
                    ...(job.publishedAt ? { publishedAt: job.publishedAt } : {}),
                    isListed: job.isListed,
                    country: job.country ?? null,
                    region: job.region ?? null,
                    city: job.city ?? null,
                    postalAddress: job.postalAddress ?? Prisma.DbNull,
                    metadata: job.metadata,
                    contentHash: job.contentHash,
                    lastSeenAt: now,
                    updatedAt: now,
                    lastUpdatedAt: updateResolved.lastUpdatedAt,
                    lastUpdatedSource: updateResolved.lastUpdatedSource,
                    active: true
                }
            };
        };

        // Process in batches
        for (let i = 0; i < processedJobs.length; i += BATCH_SIZE) {
            const batch = processedJobs.slice(i, i + BATCH_SIZE);
            let succeededJobs: ProcessedJob[] = batch;

            try {
                const findManyFn = (this.db.job as any)?.findMany;
                const createManyFn = (this.db.job as any)?.createMany;

                if (typeof findManyFn === 'function' && typeof createManyFn === 'function') {
                    // Fast bulk path: 1 SELECT + 1 INSERT (createMany) for new jobs, only upserting changed existing jobs
                    const existingRows: { ashbyId: string; contentHash: string; active: boolean; lastUpdatedAt: Date | null; lastUpdatedSource: string | null; metadata?: any; country?: string | null; region?: string | null; city?: string | null; postalAddress?: unknown; publishedAt?: Date | null }[] = await findManyFn({
                        where: { ashbyId: { in: batch.map(j => j.ashbyId) } },
                        select: { ashbyId: true, contentHash: true, active: true, lastUpdatedAt: true, lastUpdatedSource: true, metadata: true, country: true, region: true, city: true, postalAddress: true, publishedAt: true }
                    });
                    const existingMap = new Map(existingRows.map(r => [r.ashbyId, r]));

                    const toCreate = batch.filter(j => !existingMap.has(j.ashbyId));
                    const toRawTouch: string[] = [];
                    const toUpdate: ProcessedJob[] = [];

                    for (const raw of batch) {
                        const prev = existingMap.get(raw.ashbyId);
                        if (!prev) continue;
                        const j = withStoredPublishedAt(raw, prev);

                        const prevIsRest = prev.metadata?._source === 'rest';
                        if (j.fetchMode === 'fallback' && prevIsRest) {
                            // A GraphQL result arriving over a REST row updates only active and lastSeenAt via raw SQL (updatedAt untouched)
                            toRawTouch.push(j.ashbyId);
                        } else if (needsExistingRowUpdate(prev, j)) {
                            toUpdate.push(j);
                        }
                    }

                    if (toRawTouch.length > 0 && typeof this.db.$executeRaw === 'function') {
                        const now = new Date();
                        await this.db.$executeRaw`UPDATE "Job" SET "active" = true, "lastSeenAt" = ${now} WHERE "ashbyId" = ANY(${toRawTouch})`.catch(() => {});
                    }

                    let createdCount = 0;
                    if (toCreate.length > 0) {
                        const now = new Date();
                        const createdRes = await createManyFn({
                            data: toCreate.map(job => {
                                const resolved = resolveLastUpdated(null, job, now);
                                return {
                                    ashbyId: job.ashbyId,
                                    source: job.source ?? 'ASHBY',
                                    externalId: job.externalId ?? job.ashbyId,
                                    title: job.title,
                                    companySlug: job.companySlug,
                                    departmentId: job.departmentId ?? null,
                                    locationId: job.locationId ?? null,
                                    applyUrl: job.applyUrl,
                                    salaryMin: job.salaryMin ?? null,
                                    salaryMax: job.salaryMax ?? null,
                                    salaryCurrency: job.salaryCurrency ?? null,
                                    salaryInterval: job.salaryInterval ?? null,
                                    isRemote: job.isRemote,
                                    workplaceType: job.workplaceType ?? null,
                                    employmentType: job.employmentType ?? null,
                                    publishedAt: job.publishedAt ?? null,
                                    isListed: job.isListed,
                                    country: job.country ?? null,
                                    region: job.region ?? null,
                                    city: job.city ?? null,
                                    postalAddress: job.postalAddress ?? Prisma.DbNull,
                                    metadata: job.metadata,
                                    contentHash: job.contentHash,
                                    lastSeenAt: now,
                                    lastUpdatedAt: resolved.lastUpdatedAt,
                                    lastUpdatedSource: resolved.lastUpdatedSource,
                                    active: true
                                };
                            }),
                            skipDuplicates: true
                        });
                        createdCount = typeof createdRes?.count === 'number' ? createdRes.count : toCreate.length;
                    }

                    if (toUpdate.length > 0) {
                        await this.db.$transaction(
                            toUpdate.map(job => this.db.job.upsert(buildUpsertArgs(job, existingMap.get(job.ashbyId))))
                        );
                    }

                    if (tracker) {
                        // A raw touch over a closed row reopens it ("active" = true): count it as reactivated (BF-043)
                        const reopenedByTouch = toRawTouch.filter(id => existingMap.get(id)?.active === false).length;
                        tracker.jobsCreated += createdCount;
                        tracker.jobsUpdated += toUpdate.length + reopenedByTouch;
                        tracker.jobsReactivated += toUpdate.filter(j => existingMap.get(j.ashbyId)?.active === false).length + reopenedByTouch;
                        tracker.jobsUnchanged += batch.length - toCreate.length - toUpdate.length - reopenedByTouch;
                    }
                } else {
                    // Standard transaction upsert path
                    const toRawTouch: string[] = [];
                    let reopenedByTouch = 0;
                    const toUpsert: { job: ProcessedJob; existing?: PrevJobState | null }[] = [];

                    for (const job of batch) {
                        const findUniqueFn = (this.db.job as any)?.findUnique;
                        let existing: (PrevJobState & { metadata?: { _source?: string } | null }) | null = null;
                        if (typeof findUniqueFn === 'function') {
                            existing = await findUniqueFn({
                                where: { ashbyId: job.ashbyId },
                                select: { ashbyId: true, contentHash: true, active: true, lastUpdatedAt: true, lastUpdatedSource: true, metadata: true, country: true, region: true, city: true, postalAddress: true, publishedAt: true }
                            });
                        }
                        if (job.fetchMode === 'fallback' && existing && existing.metadata?._source === 'rest') {
                            toRawTouch.push(job.ashbyId);
                            if (!existing.active) reopenedByTouch++;
                            continue;
                        }
                        toUpsert.push({ job: withStoredPublishedAt(job, existing), existing });
                    }

                    if (toRawTouch.length > 0 && typeof this.db.$executeRaw === 'function') {
                        const now = new Date();
                        await this.db.$executeRaw`UPDATE "Job" SET "active" = true, "lastSeenAt" = ${now} WHERE "ashbyId" = ANY(${toRawTouch})`.catch(() => {});
                    }

                    if (toUpsert.length > 0) {
                        await this.db.$transaction(
                            toUpsert.map(({ job, existing }) => this.db.job.upsert(buildUpsertArgs(job, existing)))
                        );
                    }
                    if (tracker) {
                        tracker.jobsUnchanged += toRawTouch.length - reopenedByTouch;
                        tracker.jobsUpdated += reopenedByTouch;
                        tracker.jobsReactivated += reopenedByTouch;
                        for (const { job, existing } of toUpsert) countWrite(tracker, existing, job);
                    }
                }
            } catch (batchErr: any) {
                console.warn(
                    `  ⚠️ [BatchError] Transaction failed for batch starting at index ${i} (${batchErr?.message || 'Unknown error'}). Falling back to per-job upsert...`
                );
                succeededJobs = [];
                for (const job of batch) {
                    try {
                        const findUniqueFn = (this.db.job as any)?.findUnique;
                        let existing: (PrevJobState & { metadata?: { _source?: string } | null }) | null = null;
                        if (typeof findUniqueFn === 'function') {
                            existing = await findUniqueFn({
                                where: { ashbyId: job.ashbyId },
                                select: { ashbyId: true, contentHash: true, active: true, lastUpdatedAt: true, lastUpdatedSource: true, metadata: true, country: true, region: true, city: true, postalAddress: true, publishedAt: true }
                            });
                        }
                        if (job.fetchMode === 'fallback' && existing && existing.metadata?._source === 'rest') {
                            const now = new Date();
                            if (typeof this.db.$executeRaw === 'function') {
                                await this.db.$executeRaw`UPDATE "Job" SET "active" = true, "lastSeenAt" = ${now} WHERE "ashbyId" = ${job.ashbyId}`.catch(() => {});
                            }
                            succeededJobs.push(job);
                            if (tracker && existing.active) {
                                tracker.jobsUnchanged++;
                            } else if (tracker) {
                                tracker.jobsUpdated++;
                                tracker.jobsReactivated++;
                            }
                            continue;
                        }
                        const fallbackJob = withStoredPublishedAt(job, existing);
                        await this.db.job.upsert(buildUpsertArgs(fallbackJob, existing));
                        succeededJobs.push(job);
                        if (tracker) countWrite(tracker, existing, fallbackJob);
                    } catch (jobErr: any) {
                        if (tracker) {
                            tracker.dbErrors++;
                            tracker.recordEvent({
                                category: 'db_error',
                                companySlug: job.companySlug,
                                jobId: job.ashbyId,
                                message: jobErr?.message || String(jobErr),
                                actionTaken: 'skipped_corrupt_job_in_fallback'
                            });
                        }
                        console.error(
                            `  ❌ [JobStoreError] Failed to store job ${job.ashbyId} (${job.companySlug}): ${jobErr?.message || jobErr}`
                        );
                    }
                }
            }
        }
    }

    /**
     * @summary Processes normalized jobs, resolving department and location and computing contentHash
     */
    private async processCompanyJobs(
        companySlug: string,
        jobs: NormalizedJob[],
        source: DbAts,
        fetchMode: 'primary' | 'fallback' | 'none'
    ): Promise<ProcessedJob[]> {
        if (jobs.length === 0) return [];

        const processedJobs: ProcessedJob[] = [];

        for (const job of jobs) {
            const cleanTitle = job.title;
            if (!cleanTitle || !job.externalId) {
                console.warn(`  ⚠️ [ValidationFilter] Skipping malformed job in ${companySlug} (id=${job.externalId})`);
                continue;
            }

            const cleanDept = job.department ? sanitizeText(job.department) : null;
            const cleanLoc = job.location ? sanitizeText(job.location) : null;
            const departmentId = cleanDept ? await this.getOrCreateDepartment(cleanDept) : null;
            const locationId = cleanLoc ? await this.getOrCreateLocation(cleanLoc) : null;

            const publishedAtStr = job.publishedAt ? job.publishedAt.toISOString() : null;

            // Generate contentHash AFTER sanitization over explicit field list
            const hashInput: ContentHashFields = {
                title: cleanTitle,
                location: cleanLoc || null,
                department: cleanDept || null,
                salary: {
                    min: job.salary?.min ?? null,
                    max: job.salary?.max ?? null,
                    currency: job.salary?.currency ?? null,
                    interval: job.salary?.interval ?? null
                },
                isRemote: Boolean(job.isRemote),
                workplaceType: job.workplaceType ?? null,
                employmentType: job.employmentType ?? null,
                publishedAt: publishedAtStr,
                applyUrl: job.applyUrl,
                isListed: job.isListed !== false,
                country: job.country ?? null,
                region: job.region ?? null,
                city: job.city ?? null,
                descriptionHtml: job.descriptionHtml || '',
                descriptionPlain: job.descriptionPlain || '',
                team: job.team ?? null,
                secondaryLocations: job.secondaryLocations || []
            };
            const hash = computeJobContentHash(hashInput);

            processedJobs.push({
                ashbyId: job.legacyKey,
                externalId: job.externalId,
                source,
                title: cleanTitle,
                companySlug,
                departmentId,
                locationId,
                applyUrl: job.applyUrl,
                salaryMin: job.salary?.min ?? null,
                salaryMax: job.salary?.max ?? null,
                salaryCurrency: job.salary?.currency ?? null,
                salaryInterval: job.salary?.interval ?? null,
                isRemote: job.isRemote,
                workplaceType: job.workplaceType ?? null,
                employmentType: job.employmentType ?? null,
                publishedAt: job.publishedAt ?? null,
                updatedAt: job.sourceUpdatedAt ?? null,
                isListed: job.isListed !== false,
                country: job.country ?? null,
                region: job.region ?? null,
                city: job.city ?? null,
                postalAddress: job.postal ? (sanitizeJsonMetadata(job.postal) ?? Prisma.DbNull) : Prisma.DbNull,
                metadata: (job.raw || {}) as Prisma.InputJsonValue,
                contentHash: hash,
                hashInput,
                fetchMode
            });
        }

        return processedJobs;
    }

    /**
     * @summary Entry point. Fetches companies concurrently with adaptive rate-limiting and streams batch writes to DB.
     */
    public async runAll(options: {
        slugs?: string[];
        sources?: AtsSource[];
        workerId?: number;
        concurrency?: number;
        leverMaxBoards?: number;
        saveTelemetry?: boolean;
        recheckNotFound?: boolean;
        publish?: boolean;
        force?: boolean;
        skipPublish?: boolean;
        redis?: any;
    } = {}): Promise<ErrorReportDocument> {
        const startTime = Date.now();
        const workerPrefix = options.workerId !== undefined ? `[Worker #${options.workerId} | PID ${process.pid}] ` : '';
        const concurrencyLimit = options.concurrency ?? CONCURRENCY_LIMIT;
        const shouldSaveTelemetry = options.saveTelemetry ?? (options.workerId === undefined);

        const sourcesFlag = process.argv.find(arg => arg.startsWith('--sources='));
        const slugsFlag = process.argv.find(arg => arg.startsWith('--slugs='));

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

        if (enabledSources.includes('lever') && !this.clients.has('lever')) {
            this.clients.set(
                'lever',
                createAtsClient('lever', {
                    minIntervalMs: this.leverMinIntervalMs ?? 1000,
                    initialDelayMs: this.leverInitialDelayMs ?? 0
                })
            );
        }

        let explicitSlugs = options.slugs;
        if (!explicitSlugs && slugsFlag) {
            explicitSlugs = slugsFlag.split('=')[1].split(',').map(s => s.trim()).filter(Boolean);
        }

        // Pre-warm department and location caches in 2 queries to avoid per-company round trips
        if (typeof (this.db.department as any)?.findMany === 'function') {
            const depts = await (this.db.department as any).findMany({ select: { id: true, name: true } }).catch(() => []);
            for (const d of depts || []) this.departmentCache.set(d.name, d.id);
        }
        if (typeof (this.db.location as any)?.findMany === 'function') {
            const locs = await (this.db.location as any).findMany({ select: { id: true, name: true } }).catch(() => []);
            for (const l of locs || []) this.locationCache.set(l.name, l.id);
        }
        if (typeof (this.db.job as any)?.findMany === 'function') {
            const activeSlugs = await (this.db.job as any)
                .findMany({ where: { active: true }, select: { companySlug: true }, distinct: ['companySlug'] })
                .catch(() => null);
            if (Array.isArray(activeSlugs)) {
                this.hasLoadedExistingJobSlugs = true;
                for (const row of activeSlugs) {
                    if (row?.companySlug) this.companiesWithExistingJobs.add(row.companySlug);
                }
            }
        }

        const isSundayUtc = new Date().getUTCDay() === 0;
        const recheckNotFound = options.recheckNotFound ?? (process.argv.includes('--recheck-not-found') || isSundayUtc);
        const statusFilter = recheckNotFound ? { in: ['ACTIVE', 'NOT_FOUND'] as any } : 'ACTIVE';

        const tracker = new ErrorTracker('db_scrape');

        let companies: Array<{
            slug: string;
            source: DbAts;
            atsToken: string | null;
            consecutiveNotFound?: number;
            consecutiveFailures?: number;
            pendingEmptySince?: Date | null;
        }> = [];

        if (explicitSlugs) {
            const rows = await this.db.company.findMany({
                where: { slug: { in: explicitSlugs } },
                select: {
                    slug: true,
                    source: true,
                    atsToken: true,
                    consecutiveNotFound: true,
                    consecutiveFailures: true,
                    pendingEmptySince: true
                }
            }).catch(() => [] as any[]);

            const rowMap = new Map(rows.map(r => [r.slug, r]));
            for (const slug of explicitSlugs) {
                const row = rowMap.get(slug);
                if (!row) {
                    tracker.recordEvent({
                        category: 'company_error',
                        companySlug: slug,
                        message: `Slug '${slug}' not found in database; skipping`,
                        actionTaken: 'skipped_unknown_slug'
                    });
                    continue;
                }
                const atsSource = toAtsSource(row.source);
                if (!enabledSources.includes(atsSource)) {
                    tracker.recordEvent({
                        category: 'company_error',
                        companySlug: slug,
                        message: `Source '${row.source}' is not enabled for slug '${slug}'; skipping`,
                        actionTaken: 'skipped_disabled_source'
                    });
                    continue;
                }
                if (!this.clients.has(atsSource)) {
                    tracker.recordEvent({
                        category: 'company_error',
                        companySlug: slug,
                        message: `No AtsClient registered for source '${atsSource}' for slug '${slug}'; skipping`,
                        actionTaken: 'skipped_unregistered_client'
                    });
                    continue;
                }
                companies.push(row);
            }
        } else {
            const { companies: rows } = await selectCompanies(this.db, {
                sources: enabledSources,
                statusFilter,
                leverMaxBoards: options.leverMaxBoards ?? parseLeverMaxBoards(process.argv),
                select: {
                    slug: true,
                    source: true,
                    atsToken: true,
                    consecutiveNotFound: true,
                    consecutiveFailures: true,
                    pendingEmptySince: true
                }
            }).catch(() => ({
                companies: [] as Array<{
                    slug: string;
                    source: DbAts;
                    atsToken: string | null;
                    consecutiveNotFound?: number;
                    consecutiveFailures?: number;
                    pendingEmptySince?: Date | null;
                }>
            }));

            companies = rows.filter(row => {
                const atsSource = toAtsSource(row.source);
                if (!this.clients.has(atsSource)) {
                    tracker.recordEvent({
                        category: 'company_error',
                        companySlug: row.slug,
                        message: `No AtsClient registered for source '${atsSource}'; skipping`,
                        actionTaken: 'skipped_unregistered_client'
                    });
                    return false;
                }
                return true;
            });
        }

        console.log(`🚀 ${workerPrefix}Starting HIGH-PERFORMANCE scrape for ${companies.length} companies`);
        console.log(`   ${workerPrefix}Concurrency: ${concurrencyLimit} | Batch Size: ${BATCH_SIZE}\n`);

        tracker.companiesAttempted = companies.length;

        let completed = 0;
        let totalProcessed = 0;
        const pendingJobs: ProcessedJob[] = [];
        let flushChain = Promise.resolve();

        const enqueueFlushIfNeeded = (force = false) => {
            while (pendingJobs.length >= BATCH_SIZE || (force && pendingJobs.length > 0)) {
                const chunkToWrite = pendingJobs.splice(0, BATCH_SIZE);
                flushChain = flushChain
                    .then(async () => {
                        await this.batchUpsertJobs(chunkToWrite, tracker);
                    })
                    .catch((err: any) => {
                        tracker.dbErrors++;
                        tracker.recordEvent({
                            category: 'db_error',
                            companySlug: 'system',
                            message: `Batch flush failed: ${err.message || String(err)}`,
                            actionTaken: 'batch_flush_failed'
                        });
                        console.error(`  ❌ ${workerPrefix}[DbFlushError] Batch flush failed: ${err.message || String(err)}`);
                    });
            }
        };

        const fetchPromises = companies.map(company => {
            const atsSource = toAtsSource(company.source);
            const client = this.clients.get(atsSource)!;
            const limit = this.getLimiter(atsSource, concurrencyLimit);
            const boardRef: BoardRef = {
                slug: company.slug,
                source: atsSource,
                atsToken: company.atsToken || company.slug
            };

            return limit(async () => {
                if (atsSource === 'lever' && Date.now() - startTime >= this.leverDeadlineMs) {
                    tracker.companiesAttempted = Math.max(0, tracker.companiesAttempted - 1);
                    tracker.recordSourceSkippedByDeadline('lever');
                    return;
                }
                tracker.recordSourceAttempt(atsSource);
                try {
                    const boardResult = await client.fetchBoard(boardRef, {
                        includeCompensation: true
                    });
                    completed++;

                    if (boardResult.rateLimited) {
                        tracker.rateLimitsEncountered++;
                        limit.onRateLimit();
                        tracker.recordEvent({
                            category: 'rate_limited',
                            source: atsSource,
                            companySlug: company.slug,
                            // Ashby text stays byte-identical: ReportClassifier fingerprints hash the message
                            message: atsSource === 'ashby'
                                ? 'HTTP 429 Too Many Requests received from Posting API'
                                : `HTTP 429 Too Many Requests received from ${ATS_SOURCES[atsSource].apiName}`,
                            actionTaken: 'throttled_concurrency'
                        });
                    } else {
                        limit.onSuccess();
                    }

                    if (boardResult.fetchMode === 'fallback') {
                        tracker.graphqlFallbacksUsed++;
                        tracker.recordEvent({
                            category: 'graphql_fallback',
                            source: atsSource,
                            companySlug: company.slug,
                            message: 'Posting API returned 404/403; recovered board via Ashby hosted GraphQL API',
                            actionTaken: `recovered_${boardResult.jobs.length}_jobs`
                        });
                    }

                    const now = new Date();

                    // Company health rules
                    if (boardResult.notFound) {
                        tracker.companiesNotFound++;
                        tracker.recordSourceNotFound(atsSource);
                        const consecutiveNotFound = (company.consecutiveNotFound ?? 0) + 1;
                        let isQuarantined = consecutiveNotFound >= 3;

                        if (isQuarantined) {
                            const updateManyFn = (this.db.job as any)?.updateMany;
                            let deactivateFailed = false;
                            let deactivateError: unknown = null;
                            if (typeof updateManyFn === 'function') {
                                try {
                                    const closed = await updateManyFn({
                                        where: { companySlug: company.slug, active: true },
                                        data: { active: false }
                                    });
                                    tracker.jobsDeactivated += closed?.count ?? 0;
                                } catch (err: unknown) {
                                    deactivateFailed = true;
                                    deactivateError = err;
                                }
                            }
                            if (deactivateFailed) {
                                // Never mark NOT_FOUND while its jobs are still active: weekday runs skip NOT_FOUND
                                // companies, so the jobs would stay listed until the Sunday recheck. The company stays
                                // ACTIVE and the next run retries the quarantine (BF-035, search audit SA-16)
                                isQuarantined = false;
                                const reason = deactivateError instanceof Error ? deactivateError.message : String(deactivateError);
                                tracker.recordEvent({
                                    category: 'db_error',
                                    source: atsSource,
                                    companySlug: company.slug,
                                    message: `Quarantine deferred: deactivating jobs failed: ${reason}`,
                                    actionTaken: 'quarantine_deferred'
                                });
                            }
                        }
                        if (isQuarantined) {
                            tracker.recordEvent({
                                category: 'company_quarantined',
                                source: atsSource,
                                companySlug: company.slug,
                                message: `Quarantined company after ${consecutiveNotFound} consecutive 404 responses; deactivated active jobs`,
                                actionTaken: 'status_not_found'
                            });
                        }

                        await this.db.company.update({
                            where: { slug: company.slug },
                            data: {
                                consecutiveNotFound,
                                lastCheckedAt: now,
                                ...(isQuarantined ? { status: 'NOT_FOUND' } : {})
                            }
                        }).catch(() => {});
                    } else if (boardResult.fetchMode === 'primary' || boardResult.fetchMode === 'fallback') {
                        const activeIds = boardResult.jobs.map(j => j.legacyKey);

                        if (activeIds.length === 0) {
                            let activeJobCount = 0;
                            if (typeof (this.db.job as any)?.count === 'function') {
                                activeJobCount = await (this.db.job as any).count({
                                    where: { companySlug: company.slug, active: true }
                                }).catch(() => 0);
                            }

                            if (activeJobCount >= 5 && !company.pendingEmptySince) {
                                // Defer deactivation for one run: record pendingEmptySince, emit suspicious_empty_board
                                await this.db.company.update({
                                    where: { slug: company.slug },
                                    data: {
                                        status: 'ACTIVE',
                                        consecutiveNotFound: 0,
                                        consecutiveFailures: 0,
                                        lastSuccessAt: now,
                                        lastCheckedAt: now,
                                        pendingEmptySince: now
                                    }
                                }).catch(() => {});

                                tracker.recordEvent({
                                    category: 'suspicious_empty_board',
                                    source: atsSource,
                                    companySlug: company.slug,
                                    message: `Company with ${activeJobCount} active jobs returned an empty board; deactivation deferred for one run`,
                                    actionTaken: 'deferred_deactivation'
                                });
                            } else {
                                // Either activeJobCount < 5 or already pendingEmptySince was set
                                await this.db.company.update({
                                    where: { slug: company.slug },
                                    data: {
                                        status: 'ACTIVE',
                                        consecutiveNotFound: 0,
                                        consecutiveFailures: 0,
                                        lastSuccessAt: now,
                                        lastCheckedAt: now,
                                        pendingEmptySince: null
                                    }
                                }).catch(() => {});

                                if (!this.hasLoadedExistingJobSlugs || this.companiesWithExistingJobs.has(company.slug)) {
                                    await this.deactivateStaleJobsReported(company.slug, activeIds, tracker, atsSource);
                                }
                            }
                        } else {
                            // Non-empty board: success resets strike counters and clears pendingEmptySince
                            await this.db.company.update({
                                where: { slug: company.slug },
                                data: {
                                    status: 'ACTIVE',
                                    consecutiveNotFound: 0,
                                    consecutiveFailures: 0,
                                    lastSuccessAt: now,
                                    lastCheckedAt: now,
                                    pendingEmptySince: null
                                }
                            }).catch(() => {});

                            // Touch lastSeenAt on existing jobs with one raw UPDATE per company
                            if (activeIds.length > 0 && typeof this.db.$executeRaw === 'function') {
                                await this.db.$executeRaw`UPDATE "Job" SET "lastSeenAt" = ${now} WHERE "companySlug" = ${company.slug} AND "ashbyId" = ANY(${activeIds})`.catch(() => {});
                            }

                            if (!this.hasLoadedExistingJobSlugs || this.companiesWithExistingJobs.has(company.slug)) {
                                await this.deactivateStaleJobsReported(company.slug, activeIds, tracker, atsSource);
                            }
                        }
                    } else {
                        // fetchMode === 'none' with notFound === false (fetch error, network, timeout, 5xx)
                        const consecutiveFailures = (company.consecutiveFailures ?? 0) + 1;

                        if (boardResult.failure) {
                            tracker.recordEvent({
                                category: 'api_error',
                                source: atsSource,
                                subkind: boardResult.failure.kind === 'timeout'
                                    ? 'timeout'
                                    : boardResult.failure.kind === 'network'
                                    ? 'network'
                                    : `http_${boardResult.failure.status || '5xx'}`,
                                companySlug: company.slug,
                                message: atsSource === 'ashby'
                                    ? `Posting API failed (${boardResult.failure.code || boardResult.failure.kind}) after ${boardResult.failure.attempts} attempts`
                                    : `${ATS_SOURCES[atsSource].apiName} failed (${boardResult.failure.code || boardResult.failure.kind}) after ${boardResult.failure.attempts} attempts`,
                                actionTaken: 'retry_exhausted',
                                httpStatus: boardResult.failure.status,
                                attempts: boardResult.failure.attempts
                            });
                        }

                        if (consecutiveFailures >= 7) {
                            tracker.recordEvent({
                                category: 'company_unreachable',
                                source: atsSource,
                                companySlug: company.slug,
                                message: `Company fetch failed ${consecutiveFailures} consecutive times`,
                                actionTaken: 'alert_unreachable'
                            });
                        }

                        await this.db.company.update({
                            where: { slug: company.slug },
                            data: {
                                consecutiveFailures,
                                lastCheckedAt: now
                            }
                        }).catch(() => {});
                    }

                    if (boardResult.validationIssues && boardResult.validationIssues.length > 0) {
                        tracker.recordValidationIssues(boardResult.validationIssues, atsSource);
                        const filteredCount = boardResult.validationIssues.filter(i => i.action === 'filtered').length;
                        if (filteredCount > 0) {
                            console.warn(
                                `  ⚠️ ${workerPrefix}[Sanitizer] ${boardResult.slug}: filtered ${filteredCount} malformed job record(s)`
                            );
                        }
                    }

                    if (boardResult.jobs.length > 0) {
                        tracker.companiesWithJobs++;
                        tracker.jobsCollected += boardResult.jobs.length;
                        tracker.recordSourceJobs(atsSource, boardResult.jobs.length);
                        const processed = await this.processCompanyJobs(
                            boardResult.slug,
                            boardResult.jobs,
                            company.source,
                            boardResult.fetchMode
                        );
                        totalProcessed += processed.length;
                        pendingJobs.push(...processed);
                        enqueueFlushIfNeeded(false);
                        if (companies.length <= 50) {
                            console.log(`  ✅ ${workerPrefix}${boardResult.slug}: ${boardResult.jobs.length} jobs (${processed.length} changed)`);
                        }
                    }

                    // Progress indicator every 50 companies
                    if (completed % 50 === 0 || completed === companies.length) {
                        console.log(
                            `📊 ${workerPrefix}Progress: ${completed}/${companies.length} companies | ${tracker.jobsCollected} jobs found (concurrency: ${limit.getConcurrency()})`
                        );
                    }
                } catch (err: any) {
                    completed++;
                    tracker.companiesFailed++;
                    tracker.recordEvent({
                        category: 'company_error',
                        source: atsSource,
                        companySlug: company.slug,
                        message: err.message || String(err),
                        actionTaken: 'skipped'
                    });
                    console.error(`  ❌ ${workerPrefix}[CompanyError] Failed processing ${company.slug}: ${err.message || String(err)}`);
                }
            });
        });

        await Promise.all(fetchPromises);

        console.log(`\n📦 ${workerPrefix}Flushing remaining jobs to database...`);
        enqueueFlushIfNeeded(true);
        await flushChain;

        const isIpcWorker = options.workerId !== undefined || process.argv.includes('--ipc-worker');
        const shouldPublish = options.publish ?? (!isIpcWorker);

        let cacheResult: any = undefined;
        let publishExitCode: number | null = null;

        if (shouldPublish) {
            const isSkipPublish = options.skipPublish ?? process.argv.includes('--skip-publish');
            if (isSkipPublish) {
                await recordScrapeFinished({
                    scrapeFinishedAt: new Date().toISOString(),
                    redis: options.redis
                });
                cacheResult = {
                    attempted: false,
                    status: 'skipped_flag',
                    durationMs: 0
                };
            } else {
                try {
                    const publishRes = await publishCacheGeneration({
                        runId: tracker.runId,
                        scrapeFinishedAt: new Date().toISOString(),
                        prisma,
                        redis: options.redis,
                        dryRun: process.argv.includes('--dry-run'),
                        force: options.force ?? process.argv.includes('--force')
                    });
                    cacheResult = publishRes;
                    if (publishRes.status !== 'published' && !publishRes.status.startsWith('skipped')) {
                        publishExitCode = 2;
                    }
                } catch (err: any) {
                    cacheResult = {
                        attempted: true,
                        status: 'failed',
                        durationMs: 0,
                        error: err.message || String(err)
                    };
                    publishExitCode = 2;
                }
            }
        }

        const report = tracker.buildReport();
        if (cacheResult) {
            report.cache = cacheResult;
        }
        if (publishExitCode !== null) {
            report.run.outcome = 'failed';
            report.run.exitCode = publishExitCode;
        }
        if (shouldSaveTelemetry) {
            const reportPath = tracker.saveReport();
            const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
            console.log(`\n✅ ${workerPrefix}Scrape complete in ${elapsed}s`);
            console.log(`   ${workerPrefix}Companies: ${companies.length} | Jobs processed: ${totalProcessed}`);
            if (reportPath) {
                console.log(`   📋 Telemetry & Error Report: ${reportPath}`);
            }
        } else {
            const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
            console.log(`✅ ${workerPrefix}Shard complete in ${elapsed}s (${totalProcessed} jobs processed)`);
        }

        return report;
    }
}

/**
 * @summary Builds AshbyScraper constructor options from an IPC worker message, honouring leverDeadlineMs when provided
 */
export function buildIpcScraperOptions(msg: {
    workerId: number;
    workerCount?: number;
    leverDeadlineMs?: number;
}): AshbyScraperOptions {
    const workerCount = Math.max(1, msg.workerCount ?? 1);
    return {
        leverMinIntervalMs: 1000 * workerCount,
        leverInitialDelayMs: Math.max(0, msg.workerId - 1) * 1000,
        ...(typeof msg.leverDeadlineMs === 'number' ? { leverDeadlineMs: msg.leverDeadlineMs } : {})
    };
}

if (require.main === module) {
    if (process.argv.includes('--ipc-worker')) {
        process.once('message', async (msg: { workerId: number; workerCount?: number; slugs: string[]; concurrency?: number; sources?: AtsSource[]; leverDeadlineMs?: number }) => {
            const scraper = new AshbyScraper(buildIpcScraperOptions(msg));
            try {
                const report = await scraper.runAll({
                    slugs: msg.slugs,
                    sources: msg.sources,
                    workerId: msg.workerId,
                    concurrency: msg.concurrency,
                    saveTelemetry: false,
                    publish: false
                });
                if (process.send) {
                    process.send({ type: 'worker_done', workerId: msg.workerId, report });
                }
                await prisma.$disconnect();
                process.exit(0);
            } catch (err: any) {
                if (process.send) {
                    process.send({ type: 'worker_error', workerId: msg.workerId, error: err?.message || String(err) });
                }
                await prisma.$disconnect();
                process.exit(1);
            }
        });
    } else {
        const scraper = new AshbyScraper();
        scraper.runAll({ publish: true })
            .then(async (report) => {
                await prisma.$disconnect();
                const code = report?.run?.exitCode ?? 0;
                process.exit(code);
            })
            .catch(async (e) => {
                console.error(e);
                await prisma.$disconnect();
                process.exit(1);
            });
    }
}
