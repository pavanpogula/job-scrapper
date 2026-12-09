/**
 * @file Stateful Prisma mock factory for unit and integration testing
 * @summary In-memory database emulator matching PrismaClient contracts for Job, Company, Department, and Location
 * @tags Testing, Prisma, Mock, Factory
 */

export interface StatefulPrismaData {
    companies?: any[];
    jobs?: any[];
    departments?: any[];
    locations?: any[];
}

const FILTER_CLAUSE_KEYS = new Set([
    'experienceMinYears',
    'clearanceRequired',
    'attrsVersion',
    'country',
    'usEligible',
    'usConfidence',
    'workplaceType',
    'isRemote',
]);

function isAttrClause(clause: unknown): boolean {
    if (!clause || typeof clause !== 'object' || Array.isArray(clause)) return false;
    const obj = clause as Record<string, unknown>;
    const keys = Object.keys(obj);
    if (keys.length === 0) return false;
    for (const key of keys) {
        if (FILTER_CLAUSE_KEYS.has(key)) {
            continue;
        }
        if ((key === 'OR' || key === 'AND') && Array.isArray(obj[key])) {
            const arr = obj[key] as unknown[];
            if (arr.length > 0 && arr.every((c) => isAttrClause(c))) {
                continue;
            }
        }
        return false;
    }
    return true;
}

function matchesScalarOrNot(actualRaw: unknown, val: unknown): boolean {
    const actual = actualRaw === undefined ? null : actualRaw;
    if (val === null) {
        return actual === null;
    }
    if (typeof val === 'object' && val !== null && 'not' in val) {
        const target = (val as { not: unknown }).not;
        if (target === null) {
            return actual !== null;
        }
        // SQL three-valued logic: NULL <> X evaluates to UNKNOWN (falsy)
        return actual !== null && actual !== target;
    }
    return actual === val;
}

function matchesAttrClause(jobRow: Record<string, unknown>, clause: Record<string, unknown>): boolean {
    for (const [key, val] of Object.entries(clause)) {
        if (key === 'OR' && Array.isArray(val)) {
            if (!val.some((sub) => sub && typeof sub === 'object' && matchesAttrClause(jobRow, sub as Record<string, unknown>))) {
                return false;
            }
            continue;
        }
        if (key === 'AND' && Array.isArray(val)) {
            if (!val.every((sub) => sub && typeof sub === 'object' && matchesAttrClause(jobRow, sub as Record<string, unknown>))) {
                return false;
            }
            continue;
        }
        if (
            key === 'clearanceRequired' ||
            key === 'country' ||
            key === 'usEligible' ||
            key === 'usConfidence' ||
            key === 'workplaceType'
        ) {
            if (!matchesScalarOrNot(jobRow[key] ?? null, val)) return false;
            continue;
        }
        if (key === 'isRemote') {
            if (Boolean(jobRow.isRemote) !== val) return false;
            continue;
        }
        if (key === 'attrsVersion') {
            if (!matchesScalarOrNot(jobRow.attrsVersion ?? null, val)) return false;
            continue;
        }
        if (key === 'experienceMinYears') {
            const actual = (jobRow.experienceMinYears ?? null) as number | null;
            if (val === null) {
                if (actual !== null) return false;
            } else if (typeof val === 'object' && val !== null) {
                const range = val as { gte?: number; lte?: number; not?: unknown };
                if ('not' in range && range.not === null) {
                    if (actual === null) return false;
                } else {
                    if (actual === null || typeof actual !== 'number') return false;
                    if (range.gte !== undefined && actual < range.gte) return false;
                    if (range.lte !== undefined && actual > range.lte) return false;
                }
            } else if (actual !== val) {
                return false;
            }
            continue;
        }
    }
    return true;
}

export function createStatefulPrisma(initialData: StatefulPrismaData = {}) {
    const companies = new Map<string, any>();
    const jobs = new Map<string, any>();
    const departments = new Map<string, any>();
    const locations = new Map<string, any>();

    // Seed initial data
    if (initialData.companies) {
        initialData.companies.forEach(c => companies.set(c.slug, { ...c }));
    }
    if (initialData.jobs) {
        initialData.jobs.forEach(j => jobs.set(j.ashbyId || j.id, { ...j }));
    }
    if (initialData.departments) {
        initialData.departments.forEach(d => departments.set(d.name, { ...d }));
    }
    if (initialData.locations) {
        initialData.locations.forEach(l => locations.set(l.name, { ...l }));
    }

    const jobCalls = {
        findMany: [] as any[],
        createMany: [] as any[],
        updateMany: [] as any[],
        upsert: [] as any[],
        count: [] as any[],
        groupBy: [] as any[]
    };

    const companyCalls = {
        findMany: [] as any[],
        update: [] as any[],
        updateMany: [] as any[],
        count: [] as any[]
    };

    const job: any = {
        findMany: jest.fn(async (args?: any) => {
            jobCalls.findMany.push(args);
            let result = Array.from(jobs.values());

            if (args?.where) {
                const w = args.where;
                if (w.active !== undefined) {
                    result = result.filter(j => j.active === w.active);
                }
                if (w.isListed !== undefined) {
                    result = result.filter(j => j.isListed === w.isListed);
                }
                if (w.companySlug !== undefined) {
                    result = result.filter(j => j.companySlug === w.companySlug);
                }
                if (w.source !== undefined) {
                    result = result.filter(j => (j.source || 'ASHBY') === w.source);
                }
                if (w.clearanceRequired !== undefined) {
                    result = result.filter(j => (j.clearanceRequired ?? null) === w.clearanceRequired);
                }
                if (w.country !== undefined) {
                    result = result.filter(j => matchesScalarOrNot(j.country ?? null, w.country));
                }
                if (w.usEligible !== undefined) {
                    result = result.filter(j => matchesScalarOrNot(j.usEligible ?? null, w.usEligible));
                }
                if (w.usConfidence !== undefined) {
                    result = result.filter(j => matchesScalarOrNot(j.usConfidence ?? null, w.usConfidence));
                }
                if (w.workplaceType !== undefined) {
                    result = result.filter(j => matchesScalarOrNot(j.workplaceType ?? null, w.workplaceType));
                }
                if (w.isRemote !== undefined) {
                    result = result.filter(j => Boolean(j.isRemote) === w.isRemote);
                }
                if (w.attrsVersion?.not === null) {
                    result = result.filter(j => j.attrsVersion !== null && j.attrsVersion !== undefined);
                }
                if (Array.isArray(w.AND)) {
                    for (const andEntry of w.AND) {
                        if (isAttrClause(andEntry)) {
                            result = result.filter(j => matchesAttrClause(j as Record<string, unknown>, andEntry as Record<string, unknown>));
                        }
                    }
                }
                if (w.publishedAt?.not === null) {
                    result = result.filter(j => j.publishedAt !== null && j.publishedAt !== undefined);
                }
                if (typeof w.id === 'string') {
                    result = result.filter(j => j.id === w.id);
                }
                if (typeof w.ashbyId === 'string') {
                    result = result.filter(j => j.ashbyId === w.ashbyId);
                }
                if (Array.isArray(w.OR)) {
                    result = result.filter(j => {
                        return w.OR.some((cond: Record<string, unknown>) => {
                            if (!cond) return false;
                            if (isAttrClause(cond)) {
                                return matchesAttrClause(j as Record<string, unknown>, cond);
                            }
                            if (cond.id && j.id === cond.id) return true;
                            if (cond.ashbyId && j.ashbyId === cond.ashbyId) return true;
                            const sMin = cond.salaryMin as Record<string, unknown> | undefined;
                            if (sMin?.not === null && j.salaryMin !== null && j.salaryMin !== undefined) return true;
                            const sMax = cond.salaryMax as Record<string, unknown> | undefined;
                            if (sMax?.not === null && j.salaryMax !== null && j.salaryMax !== undefined) return true;
                            const lUp = cond.lastUpdatedAt as Record<string, unknown> | undefined;
                            if (lUp?.gte && j.lastUpdatedAt && new Date(j.lastUpdatedAt) >= new Date(lUp.gte as string | Date)) return true;
                            if (cond.AND && Array.isArray(cond.AND)) {
                                return cond.AND.every((andCond: Record<string, unknown>) => {
                                    if (andCond.lastUpdatedAt === null && j.lastUpdatedAt === null) return true;
                                    const pub = andCond.publishedAt as Record<string, unknown> | undefined;
                                    if (pub?.gte && j.publishedAt && new Date(j.publishedAt) >= new Date(pub.gte as string | Date)) return true;
                                    return false;
                                });
                            }
                            return false;
                        });
                    });
                }
                if (w.ashbyId?.in) {
                    const set = new Set(w.ashbyId.in);
                    result = result.filter(j => set.has(j.ashbyId));
                }
                if (w.id?.in) {
                    const set = new Set(w.id.in);
                    result = result.filter(j => set.has(j.id));
                }
                if (w.ashbyId?.notIn) {
                    const set = new Set(w.ashbyId.notIn);
                    result = result.filter(j => !set.has(j.ashbyId));
                }
            }

            if (args?.orderBy) {
                if (args.orderBy.publishedAt === 'desc') {
                    result.sort((a, b) => {
                        const timeA = a.publishedAt ? new Date(a.publishedAt).getTime() : 0;
                        const timeB = b.publishedAt ? new Date(b.publishedAt).getTime() : 0;
                        return timeB - timeA;
                    });
                }
            }

            if (args?.select) {
                return result.map(j => {
                    const selected: any = {};
                    for (const key of Object.keys(args.select)) {
                        if (args.select[key]) {
                            selected[key] = j[key];
                        }
                    }
                    return selected;
                });
            }

            if (args?.skip !== undefined || args?.take !== undefined) {
                const skip = args.skip || 0;
                const take = args.take !== undefined ? args.take : result.length;
                result = result.slice(skip, skip + take);
            }

            return result;
        }),

        findFirst: jest.fn(async (args?: any) => {
            const list = await job.findMany({ ...args, take: 1 });
            return list[0] || null;
        }),

        findUnique: jest.fn(async (args: any) => {
            const key = args?.where?.ashbyId || args?.where?.id;
            return jobs.get(key) || null;
        }),

        createMany: jest.fn(async (args: { data: any[]; skipDuplicates?: boolean }) => {
            jobCalls.createMany.push(args);
            let count = 0;
            for (const item of args.data) {
                const key = item.ashbyId || item.id;
                if (args.skipDuplicates && jobs.has(key)) {
                    continue;
                }
                jobs.set(key, { id: `id-${key}`, ...item, createdAt: new Date(), updatedAt: new Date() });
                count++;
            }
            return { count };
        }),

        updateMany: jest.fn(async (args: { where: any; data: any }) => {
            jobCalls.updateMany.push(args);
            let count = 0;
            const w = args.where;
            for (const [key, current] of jobs.entries()) {
                let matches = true;
                if (w.companySlug && current.companySlug !== w.companySlug) matches = false;
                if (w.source && (current.source || 'ASHBY') !== w.source) matches = false;
                if (w.ashbyId?.notIn && w.ashbyId.notIn.includes(current.ashbyId)) matches = false;
                if (w.active !== undefined && current.active !== w.active) matches = false;

                if (matches) {
                    jobs.set(key, { ...current, ...args.data, updatedAt: new Date() });
                    count++;
                }
            }
            return { count };
        }),

        upsert: jest.fn(async (args: { where: any; create: any; update: any }) => {
            jobCalls.upsert.push(args);
            const key = args.where.ashbyId || args.where.id;
            const existing = jobs.get(key);
            if (existing) {
                const updated = { ...existing, ...args.update, updatedAt: new Date() };
                jobs.set(key, updated);
                return updated;
            } else {
                const created = { id: `id-${key}`, ...args.create, createdAt: new Date(), updatedAt: new Date() };
                jobs.set(key, created);
                return created;
            }
        }),

        count: jest.fn(async (args?: any) => {
            jobCalls.count.push(args);
            const list = await job.findMany(args);
            return list.length;
        }),

        aggregate: jest.fn(async (args?: { where?: { active?: boolean } }) => {
            const where = args?.where ?? {};
            let latest: Date | null = null;
            for (const j of jobs.values()) {
                if (where.active !== undefined && j.active !== where.active) continue;
                const seen = j.lastSeenAt ? new Date(j.lastSeenAt) : null;
                if (seen && (!latest || seen > latest)) latest = seen;
            }
            return { _max: { lastSeenAt: latest } };
        }),

        groupBy: jest.fn(async (args: any) => {
            jobCalls.groupBy.push(args);
            const field = args.by[0];
            const counts = new Map<unknown, number>();
            for (const j of jobs.values()) {
                if (args.where?.active !== undefined && j.active !== args.where.active) continue;
                if (args.where?.isListed !== undefined && j.isListed !== args.where.isListed) continue;
                if (args.where?.companySlug !== undefined && j.companySlug !== args.where.companySlug) continue;
                if (args.where?.source !== undefined && (j.source || 'ASHBY') !== args.where.source) continue;
                if (args.where?.attrsVersion?.not === null && (j.attrsVersion === null || j.attrsVersion === undefined)) continue;
                if (args.where?.clearanceRequired !== undefined && (j.clearanceRequired ?? null) !== args.where.clearanceRequired) continue;
                if (args.where?.[field]?.not === null && (j[field] === null || j[field] === undefined)) continue;
                const rawVal = field === 'source' ? (j.source || 'ASHBY') : j[field];
                if (rawVal === undefined) continue;
                if (rawVal === null && args.where?.[field]?.not === null) continue;
                counts.set(rawVal, (counts.get(rawVal) || 0) + 1);
            }
            return Array.from(counts.entries()).map(([k, c]) => ({
                [field]: k,
                _count: { [field]: c, _all: c }
            }));
        })
    };

    const company: any = {
        findMany: jest.fn(async (args?: any) => {
            companyCalls.findMany.push(args);
            let result = Array.from(companies.values());
            if (args?.where?.status) {
                if (typeof args.where.status === 'string') {
                    result = result.filter(c => c.status === args.where.status);
                } else if (args.where.status?.in) {
                    const set = new Set(args.where.status.in);
                    result = result.filter(c => set.has(c.status));
                }
            }
            if (args?.where?.source) {
                if (typeof args.where.source === 'string') {
                    result = result.filter(c => (c.source || 'ASHBY') === args.where.source);
                } else if (args.where.source?.in) {
                    const set = new Set(args.where.source.in);
                    result = result.filter(c => set.has(c.source || 'ASHBY'));
                }
            }
            if (args?.where?.slug) {
                if (typeof args.where.slug === 'string') {
                    result = result.filter(c => c.slug === args.where.slug);
                } else if (args.where.slug?.in) {
                    const set = new Set(args.where.slug.in);
                    result = result.filter(c => set.has(c.slug));
                }
            }
            if (args?.where?.NOT) {
                const notCond = args.where.NOT;
                if ((notCond.source === 'GREENHOUSE' || notCond.source?.not === 'ASHBY') && notCond.jobs?.none) {
                    result = result.filter(c => {
                        const src = c.source || 'ASHBY';
                        if (notCond.source?.not === 'ASHBY') {
                            if (src === 'ASHBY') return true;
                        } else if (src !== 'GREENHOUSE') {
                            return true;
                        }
                        const hasJobs = Array.from(jobs.values()).some(j =>
                            j.companySlug === c.slug &&
                            (notCond.jobs.none.active === undefined || j.active === notCond.jobs.none.active) &&
                            (notCond.jobs.none.isListed === undefined || j.isListed === notCond.jobs.none.isListed)
                        );
                        return hasJobs;
                    });
                }
            }
            if (args?.orderBy) {
                const orders = Array.isArray(args.orderBy) ? args.orderBy : [args.orderBy];
                result.sort((a, b) => {
                    for (const order of orders) {
                        if (order.jobs?._count) {
                            const countA = a._count?.jobs ?? (Array.from(jobs.values()).filter(j => j.companySlug === a.slug && j.active && j.isListed).length);
                            const countB = b._count?.jobs ?? (Array.from(jobs.values()).filter(j => j.companySlug === b.slug && j.active && j.isListed).length);
                            const diff = order.jobs._count === 'desc' ? countB - countA : countA - countB;
                            if (diff !== 0) return diff;
                        }
                        if (order.name) {
                            const nameA = a.name || '';
                            const nameB = b.name || '';
                            const diff = order.name === 'desc' ? nameB.localeCompare(nameA) : nameA.localeCompare(nameB);
                            if (diff !== 0) return diff;
                        }
                        if (order.slug) {
                            const slugA = a.slug || '';
                            const slugB = b.slug || '';
                            const diff = order.slug === 'desc' ? slugB.localeCompare(slugA) : slugA.localeCompare(slugB);
                            if (diff !== 0) return diff;
                        }
                        if (order.lastCheckedAt) {
                            const dir = typeof order.lastCheckedAt === 'string' ? order.lastCheckedAt : order.lastCheckedAt.sort;
                            const nulls = typeof order.lastCheckedAt === 'object' ? order.lastCheckedAt.nulls : undefined;
                            const aTime = a.lastCheckedAt ? new Date(a.lastCheckedAt).getTime() : null;
                            const bTime = b.lastCheckedAt ? new Date(b.lastCheckedAt).getTime() : null;
                            if (aTime === null && bTime !== null) return nulls === 'last' ? 1 : -1;
                            if (aTime !== null && bTime === null) return nulls === 'last' ? -1 : 1;
                            if (aTime !== null && bTime !== null) {
                                const diff = dir === 'desc' ? bTime - aTime : aTime - bTime;
                                if (diff !== 0) return diff;
                            }
                        }
                    }
                    return 0;
                });
            }

            if (args?.skip !== undefined || args?.take !== undefined) {
                const skip = args.skip || 0;
                const take = args.take !== undefined ? args.take : result.length;
                result = result.slice(skip, skip + take);
            }

            if (args?.select) {
                return result.map(c => {
                    const item: any = {};
                    for (const k of Object.keys(args.select)) {
                        if (k === '_count') {
                            const activeListedJobs = Array.from(jobs.values()).filter(j => j.companySlug === c.slug && j.active && j.isListed).length;
                            item._count = { jobs: c._count?.jobs ?? activeListedJobs };
                        } else if (args.select[k]) {
                            item[k] = c[k] !== undefined ? c[k] : null;
                        }
                    }
                    return item;
                });
            }
            return result;
        }),

        findUnique: jest.fn(async (args: any) => {
            const slug = args?.where?.slug;
            if (slug !== undefined) {
                return companies.get(slug) || null;
            }
            const srcToken = args?.where?.source_atsToken;
            if (srcToken) {
                return Array.from(companies.values()).find(
                    c => (c.source || 'ASHBY') === srcToken.source && c.atsToken === srcToken.atsToken
                ) || null;
            }
            return null;
        }),

        findFirst: jest.fn(async (args?: any) => {
            const list = await company.findMany(args);
            return list[0] || null;
        }),

        update: jest.fn(async (args: { where: { slug?: string; id?: string }; data: any }) => {
            companyCalls.update.push(args);
            const slug = args.where.slug;
            const existing = companies.get(slug!);
            if (existing) {
                const updated = { ...existing, ...args.data };
                companies.set(slug!, updated);
                return updated;
            }
            return null;
        }),

        updateMany: jest.fn(async (args: any) => {
            companyCalls.updateMany.push(args);
            return { count: 0 };
        }),

        count: jest.fn(async (args?: any) => {
            companyCalls.count.push(args);
            const list = await company.findMany({ where: args?.where });
            return list.length;
        })
    };

    const department = {
        upsert: jest.fn(async (args: any) => {
            const name = args.where.name;
            let existing = departments.get(name);
            if (!existing) {
                existing = { id: `dept-${name.toLowerCase().replace(/\s+/g, '-')}`, name };
                departments.set(name, existing);
            }
            return existing;
        }),
        findUnique: jest.fn(async (args: any) => departments.get(args.where.name) || null),
        findMany: jest.fn(async (args?: { where?: Record<string, unknown>; select?: Record<string, unknown> }) => {
            let result = Array.from(departments.values());
            const jobsSome = (args?.where?.jobs as Record<string, unknown> | undefined)?.some as Record<string, unknown> | undefined;
            if (jobsSome?.companySlug) {
                const slug = jobsSome.companySlug as string;
                return result.map(d => {
                    const count = Array.from(jobs.values()).filter(j => j.companySlug === slug && j.active && j.isListed && (j.departmentId === d.id || j.department?.name === d.name)).length;
                    return { id: d.id, name: d.name, _count: { jobs: count } };
                }).filter(d => d._count.jobs > 0);
            }
            if (args?.select) {
                return result.map(d => {
                    const item: Record<string, unknown> = {};
                    if (args.select?.name) item.name = d.name;
                    if (args.select?.id) item.id = d.id;
                    if (args.select?._count) {
                        item._count = d._count || { jobs: 0 };
                    }
                    return item;
                });
            }
            return result;
        }),
    };

    const location = {
        upsert: jest.fn(async (args: any) => {
            const name = args.where.name;
            let existing = locations.get(name);
            if (!existing) {
                existing = { id: `loc-${name.toLowerCase().replace(/\s+/g, '-')}`, name };
                locations.set(name, existing);
            }
            return existing;
        }),
        findUnique: jest.fn(async (args: any) => locations.get(args.where.name) || null),
        findMany: jest.fn(async (args?: { where?: Record<string, unknown>; select?: Record<string, unknown> }) => {
            let result = Array.from(locations.values());
            const jobsSome = (args?.where?.jobs as Record<string, unknown> | undefined)?.some as Record<string, unknown> | undefined;
            if (jobsSome?.companySlug) {
                const slug = jobsSome.companySlug as string;
                return result.map(l => {
                    const count = Array.from(jobs.values()).filter(j => j.companySlug === slug && j.active && j.isListed && (j.locationId === l.id || j.location?.name === l.name)).length;
                    return { id: l.id, name: l.name, _count: { jobs: count } };
                }).filter(l => l._count.jobs > 0);
            }
            if (args?.select) {
                return result.map(l => {
                    const item: Record<string, unknown> = {};
                    if (args.select?.name) item.name = l.name;
                    if (args.select?.id) item.id = l.id;
                    if (args.select?._count) {
                        item._count = l._count || { jobs: 0 };
                    }
                    return item;
                });
            }
            return result;
        }),
    };

    const $transaction = jest.fn(async (promisesOrFn: any) => {
        if (Array.isArray(promisesOrFn)) {
            return Promise.all(promisesOrFn);
        }
        if (typeof promisesOrFn === 'function') {
            return promisesOrFn({ job, company, department, location });
        }
        return [];
    });

    const $executeRaw = jest.fn(async (strings: any, ...values: any[]) => {
        const sql = Array.isArray(strings) ? strings.join('?') : String(strings);
        if (sql.includes('UPDATE "Job"') || sql.includes('UPDATE Job')) {
            // Like Postgres: only a statement that sets "active" reopens a job; a lastSeenAt-only touch never does (BF-043)
            const reopen = sql.includes('"active" = true');
            const touched = (existing: Record<string, unknown>) => ({ ...existing, ...(reopen ? { active: true } : {}), lastSeenAt: new Date() });
            for (const val of values) {
                if (typeof val === 'string' && jobs.has(val)) {
                    const existing = jobs.get(val);
                    jobs.set(val, touched(existing));
                } else if (Array.isArray(val)) {
                    for (const id of val) {
                        if (jobs.has(id)) {
                            const existing = jobs.get(id);
                            jobs.set(id, touched(existing));
                        }
                    }
                }
            }
        }
        return 1;
    });
    const $queryRaw = jest.fn(async () => []);
    const $disconnect = jest.fn(async () => undefined);

    return {
        job,
        company,
        department,
        location,
        $transaction,
        $executeRaw,
        $queryRaw,
        $disconnect,
        seed: (type: 'company' | 'job' | 'department' | 'location', item: any) => {
            if (type === 'company') companies.set(item.slug || item.id, { ...item });
            if (type === 'job') jobs.set(item.ashbyId || item.id, { ...item });
            if (type === 'department') departments.set(item.name || item.id, { ...item });
            if (type === 'location') locations.set(item.name || item.id, { ...item });
        },
        // Inspections
        _data: {
            companies,
            jobs,
            departments,
            locations
        },
        _calls: {
            job: jobCalls,
            company: companyCalls
        }
    };
}
