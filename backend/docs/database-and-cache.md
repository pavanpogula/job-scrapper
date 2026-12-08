# 05 · Database & Cache

Schema file: [../prisma/schema.prisma](../prisma/schema.prisma) ·
Provider: **PostgreSQL** (`url = env("DATABASE_URL")`) · Generator: `prisma-client-js` (Prisma 5.22) ·
Sync method: `npx prisma db push` (no `prisma/migrations/` folder).

Postgres object names are exactly the Prisma names (PascalCase, must be double-quoted in raw SQL): tables `"Company"`,
`"Department"`, `"Location"`, `"Job"`; enum types `"CompanyStatus"`, `"Ats"`.

## 1. ER Diagram

```mermaid
erDiagram
    Company ||--o{ Job : "slug = companySlug"
    Department |o--o{ Job : "id = departmentId"
    Location |o--o{ Job : "id = locationId"

    Company {
        String id PK "uuid()"
        String slug UK "e.g. 1password"
        String name "nullable; = slug on seed/discover"
        String logoUrl "nullable; set by discover --enrich"
        CompanyStatus status "default ACTIVE"
        DateTime createdAt "default now()"
    }
    Department {
        String id PK "uuid()"
        String name UK
    }
    Location {
        String id PK "uuid()"
        String name UK
    }
    Job {
        String id PK "uuid()"
        String ashbyId UK "Ashby job id"
        String title
        String applyUrl
        String companySlug FK "-> Company.slug"
        String departmentId FK "nullable"
        String locationId FK "nullable"
        Float salaryMin "nullable"
        Float salaryMax "nullable"
        String salaryCurrency "nullable"
        String salaryInterval "nullable ('1 YEAR', '1 HOUR', etc.)"
        Boolean isRemote "default false"
        String workplaceType "nullable ('Remote', 'OnSite', 'Hybrid')"
        String employmentType "nullable ('FullTime', 'Contract', etc.)"
        DateTime publishedAt "nullable (indexed)"
        DateTime lastUpdatedAt "nullable (freshness timestamp)"
        String lastUpdatedSource "nullable ('ashby', 'detected', 'published', 'firstSeen')"
        Boolean isListed "default true"
        String country "nullable (indexed)"
        String region "nullable"
        String city "nullable (indexed)"
        Json postalAddress "nullable jsonb"
        Json metadata "sanitized raw Ashby job"
        String contentHash "md5 across 16 fields"
        Int experienceMinYears "nullable (indexed)"
        Boolean clearanceRequired "nullable (indexed)"
        Int attrsVersion "nullable"
        Int attrsModelVersion "nullable"
        String attrsDescHash "nullable (contentHash snapshot)"
        String attrsInputHash "nullable (title+description hash)"
        String attrsSource "nullable ('rules'|'model')"
        String attrsConfidence "nullable ('high'|'low')"
        Json attrsEvidence "nullable jsonb ({years?, clearance?})"
        Boolean active "default true"
        DateTime createdAt "default now()"
        DateTime updatedAt "@updatedAt"
    }
```

## 2. Models (exact field list from `schema.prisma`)

### `enum Ats`
| Value | Set by | Meaning |
|---|---|---|
| `ASHBY` | `@default`, `Seed.ts`, `CdxWorker.ts` | Ashby ATS job board postings and company profiles |
| `GREENHOUSE` | Future Greenhouse client / seed | Greenhouse ATS job board postings (`gh--` company slug prefix) |
| `LEVER` | Lever client / seed (ADR-0022) | Lever ATS job board postings (`lv--` company slug prefix) |

### `enum CompanyStatus`
| Value | Set by | Meaning |
|---|---|---|
| `ACTIVE` | `@default`, `Seed.ts` (`createMany`) | Scraped by `scrape`, `scrape:parallel`, `scrape:csv` (all filter `status = 'ACTIVE'`) |
| `NOT_FOUND` | `AshbyScraper.recordNotFoundStrike()` in `Scraper.ts` | Excluded from future scrapes; no automatic recovery |
| `REDIRECTED` | — (never written) | Reserved |

> ⚠️ **Strike counter is in-memory and per run.** `runAll()` calls `recordNotFoundStrike(slug, 3)` when Ashby returns
> `404` *and* the GraphQL fallback finds no board. The strike `Map` is reset every process start and each company is
> fetched once per run, so in practice the threshold of 3 is never reached and `NOT_FOUND` is not written by normal
> `scrape` / `scrape:parallel` runs (only by direct calls such as the private `fetchJobs(slug, 1)` helper, which `runAll`
> does not use). `tracker.companiesNotFound` in the telemetry still counts these 404s.

### `Company`
| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `slug` | `String` | `@unique` — natural key; FK target of `Job.companySlug`; Ashby slug, `gh--<token>` for Greenhouse, or `lv--<token>` for Lever |
| `name` | `String?` | `= slug` on seed / discover; real name via `npm run discover -- --enrich` |
| `logoUrl` | `String?` | set only by `--enrich` (`theme.logoWordmarkImageUrl` → `theme.logoSquareImageUrl`) |
| `source` | `Ats` | `@default(ASHBY)` — ATS provider provenance (`ASHBY`, `GREENHOUSE`, or `LEVER`) |
| `atsToken` | `String?` | native board token (lower-case for Ashby/Greenhouse, exact case for Lever); unique with source |
| `status` | `CompanyStatus` | `@default(ACTIVE)` |
| `jobs` | `Job[]` | back-relation |
| `createdAt` | `DateTime` | `@default(now())` |

Indexed on `[source, status]`. Natural unique on `(source, atsToken)` created via SQL in G1 (`Company_source_atsToken_key`), declared in G2.

No `updatedAt` on `Company`.

### `Department` / `Location`
| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `name` | `String` | `@unique` (sanitized string from Ashby, e.g. `"Engineering"`, `"Remote"`, `"London, UK"`) |
| `jobs` | `Job[]` | back-relation |

No timestamps. Rows are only created by `Scraper.ts` (`getOrCreateDepartment/Location`): startup pre-warm of all rows into
an in-memory `Map`, in-flight `Promise` de-duplication, `upsert({ where: { name }, update: {}, create: { name } })`, and a
`findUnique` fallback that recovers from cross-process `P2002` unique-constraint races during `npm run scrape:parallel`.
Empty names (`""`) are not stored → `departmentId`/`locationId = null`.

### `Job`
| Field | Type | Attributes / notes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `ashbyId` | `String` | `@unique` — legacy global unique key (Ashby UUID, `greenhouse:<id>`, or `lever:<uuid>`) |
| `source` | `Ats` | `@default(ASHBY)` — ATS provider provenance (`ASHBY`, `GREENHOUSE`, or `LEVER`) |
| `externalId` | `String?` | native ATS job identifier (unique with source) |
| `title` | `String` | `sanitizeText(job.title)`; jobs with empty title or id are skipped |
| `applyUrl` | `String` | `sanitizeJobUrl(job.applyUrl, slug, id, true)` → fallback `https://jobs.ashbyhq.com/{slug}/{id}/application` |
| `companySlug` | `String` | FK → `Company.slug` (relation `company`) |
| `departmentId` | `String?` | FK → `Department.id` (relation `department`) |
| `locationId` | `String?` | FK → `Location.id` (relation `location`) |
| `salaryMin` / `salaryMax` | `Float?` | from `extractSalary()` |
| `salaryCurrency` | `String?` | from `extractSalary()` (`currencyCode`) |
| `salaryInterval` | `String?` | from `extractSalary()` (`interval`: `'1 YEAR'`, `'1 HOUR'`, `'1 MONTH'`, etc.) |
| `isRemote` | `Boolean` | `@default(false)` — from `job.isRemote` or sanitized remote detection |
| `workplaceType` | `String?` | `'Remote'`, `'OnSite'`, `'Hybrid'` (from Ashby `workplaceType`) |
| `employmentType` | `String?` | `'FullTime'`, `'Contract'`, `'PartTime'`, `'Intern'`, `'Temporary'` |
| `publishedAt` | `DateTime?` | when the job was published (99.94% coverage; indexed) |
| `lastUpdatedAt` | `DateTime?` | resolved freshness timestamp (monotonic; from Ashby update, content-hash change detection, or published date) |
| `lastUpdatedSource` | `String?` | provenance of `lastUpdatedAt`: `'ashby'`, `'detected'`, `'published'`, or `'firstSeen'` |
| `isListed` | `Boolean` | `@default(true)` — `false` means reachable only by direct link |
| `country` | `String?` | ISO-3166-1 alpha-2 2-letter uppercase code normalized from `job.address.postalAddress.addressCountry` via `toIsoCountry()` (indexed; `null` if unresolvable) |
| `region` | `String?` | State/region code from `addressRegion` |
| `city` | `String?` | Locality from `addressLocality` (indexed) |
| `postalAddress` | `Json?` | Full normalized postal address object |
| `metadata` | `Json` (Postgres `jsonb`) | `sanitizeJsonMetadata(job)` — whole sanitized Ashby job object |
| `contentHash` | `String` | `md5` across 16 fields (`title`, `location`, `department`, `salary.min`, `salary.max`, `salary.currency`, `salary.interval`, `isRemote`, `workplaceType`, `employmentType`, `publishedAt`, `applyUrl`, `isListed`, `country`, `region`, `city`) |
| `experienceMinYears` | `Int?` | Minimum required years of experience extracted by enrichment (`0..30`, or `null` when unspecified / unprocessed; indexed) |
| `clearanceRequired` | `Boolean?` | Security clearance requirement or eligibility flag (`true`/`false`, `null` when unprocessed; indexed) |
| `attrsVersion` | `Int?` | Rules version (`ATTRS_RULES_VERSION`) that produced the values (`IS NULL` = unprocessed) |
| `attrsModelVersion` | `Int?` | Model version (`ATTRS_MODEL_VERSION`) at which the LLM fallback was last tried, or of a kept model answer (`null` when not tried for the current input) |
| `attrsDescHash` | `String?` | The job's `contentHash` when it was processed (00-PLAN Amendment) |
| `attrsInputHash` | `String?` | sha256 of title + description text the stored answer came from; equal input = answer carried forward (BF-032) |
| `attrsSource` | `String?` | Enrichment source (`'rules'` \| `'model'`) |
| `attrsConfidence` | `String?` | Enrichment confidence (`'high'` \| `'low'`) |
| `attrsEvidence` | `Json?` (Postgres `jsonb`) | Short original-text evidence snippets (`{ years?: string; clearance?: string }`, each `<= 160` chars) for audits |
| `usEligible` | `Boolean?` | Stored US-eligibility answer for null-country jobs (`true`, `false`, or `null` for `unclear` / unprocessed; written only by `enrich:us`) |
| `usConfidence` | `String?` | US-eligibility confidence (`'high'` \| `'low'`) |
| `usSource` | `String?` | US-eligibility source (`'rules'` \| `'model'`) |
| `usEvidence` | `String?` | Verbatim supporting quote (`<= 200` chars) from title, location, or description (`null` for `unclear`) |
| `usDescHash` | `String?` | The job's `contentHash` at the time the US verdict was written |
| `usInputHash` | `String?` | sha256 of `US_MODEL_VERSION` + title + location name + workplace type + description text of the stored verdict; model verdicts with equal input are carried forward (BF-032) |
| `active` | `Boolean` | `@default(true)`; `true` on every create/update, `false` via `deactivateStaleJobs()` |
| `createdAt` | `DateTime` | `@default(now())` |
| `updatedAt` | `DateTime` | `@updatedAt` (also set explicitly to `new Date()` on update) |

**Indexes:** unique `ashbyId`; composite indexes:
- `@@index([active, isListed, publishedAt(sort: Desc), createdAt(sort: Desc), id])` (accelerates default filtered & sorted query)
- `@@index([active, isListed, workplaceType, publishedAt(sort: Desc)])`
- `@@index([active, isListed, employmentType, publishedAt(sort: Desc)])`
- `@@index([active, isListed, country, publishedAt(sort: Desc)])`
- `@@index([companySlug, active])` (replaces superseded `@@index([companySlug])`)
- `@@index([active, lastSeenAt])` (accelerates stale job deactivation)
- `@@index([active, attrsVersion])` (accelerates enrichment picker scans)
- `@@index([active, usEligible])` (accelerates US-eligibility enrichment picker and query scans)
- Single-column indexes preserved: `@@index([departmentId])`, `@@index([locationId])`, `@@index([isRemote])`, `@@index([city])`, `@@index([experienceMinYears])`, `@@index([clearanceRequired])`.
(Plus unique indexes on `Company.slug`, `Department.name`, `Location.name`.)

**Enrichment columns note (ADR-0023, L4):** `experienceMinYears`, `clearanceRequired`, `attrs*`, and `us*` (`usEligible`, `usConfidence`, `usSource`, `usEvidence`, `usDescHash`) are not part of `contentHash`; they are written only by `enrich:jobs` (E2) or `enrich:us` (L4) with raw SQL so `updatedAt` / `lastUpdatedAt` stay untouched, and `attrsVersion IS NULL` indicates an unprocessed attribute job.

**US-eligibility verdict storage (L4):**

| Verdict | Meaning | `usEligible` | `usConfidence` |
|---|---|---|---|
| `us` | Posting states job is in, or open to people in, the US (verbatim quote proves it) | `true` | `high` |
| `worldwide` | Posting states anyone anywhere can apply, with no US-specific statement (verbatim quote proves it) | `true` | `low` |
| `not_us` | Posting restricts the job to non-US places (verbatim quote proves it) | `false` | `high` |
| `unclear` | Anything else, and any model answer whose quote fails validation | `null` | `low` |

**Relations / referential actions:** none declared, so Prisma defaults apply — `Job.company` (required):
`onDelete: Restrict`; `Job.department` / `Job.location` (optional): `onDelete: SetNull`; all `onUpdate: Cascade`.
Deleting a `Company` therefore requires deleting its jobs first (done in `DbClean.ts`).

### Write paths for `Job` (in `Scraper.ts` → `batchUpsertJobs()`)
1. Jobs are buffered and flushed in chunks of `BATCH_SIZE = 100` through a serialized promise chain.
2. **Fast path:** `job.findMany({ ashbyId in batch })` → new IDs go to one `job.createMany({ skipDuplicates: true })`;
   existing rows are upserted in a `$transaction` **only** if `contentHash` differs or `active = false`. Unchanged rows
   are not written (DB-side change detection, works even without Redis).
3. If the Prisma client lacks `findMany`/`createMany` (e.g. some test mocks) → `$transaction` of upserts for the whole batch.
4. If the batch throws → per-job `upsert` fallback; failures are logged as `db_error` events and skipped.
5. `deactivateStaleJobs(slug, liveIds)`: `job.updateMany({ companySlug, active: true, ashbyId notIn liveIds } → active=false)`
   after every successful REST/GraphQL fetch, but only for companies that had active jobs at start-up (pre-loaded via
   `findMany({ where: { active: true }, distinct: ['companySlug'] })`). Not run when the fetch failed (`source: 'none'`).

## 3. API → DB Field Mapping (in `Scraper.ts` & `AshbyClient.ts`)

| Ashby field | DB column | Notes |
|---|---|---|
| `id` | `Job.ashbyId` | |
| `title` | `Job.title` | sanitized; updated on change |
| `applyUrl` | `Job.applyUrl` | sanitized / canonical fallback; updated on change |
| `department` | `Department.name` → `Job.departmentId` | GraphQL fallback: team name via `teamId` |
| `location` | `Location.name` → `Job.locationId` | GraphQL fallback: `locationName` |
| `compensation.summaryComponents[]` (`compensationType: 'Salary'`) → `compensation.compensationTiers[].components[]` → legacy `compensationTier` | `salaryMin/Max/Currency` | `extractSalary()`; REST is called with `?includeCompensation=true`. GraphQL fallback only returns `compensationTierSummary` (text) → salary columns stay `null` |
| *(entire sanitized object)* | `Job.metadata` | updated on change |
| — | `Job.companySlug` | from the company being scraped |

`ScraperCSV.ts` never writes to the DB (it only reads `Company` slugs).

## 4. Redis Cache (`jc:v1:*`)

The caching layer uses Upstash Redis via `src/lib/cache/RedisClient.ts` to power generation-based read-through caching for the REST API and scraper deduplication.

### Client Factory & Roles
- **API Client (`role: 'api'`):** Read-only client used by Express on Vercel. `enableOfflineQueue: false`, `commandTimeout: 1000ms`, `connectTimeout: 2000ms`, `lazyConnect: true`. Returns `null` if `REDIS_URL` is omitted.
- **Publisher Client (`role: 'publisher'`):** Batch write client used by `cache:publish` CLI and the scraper cluster coordinator. `enableOfflineQueue: true`, `maxRetriesPerRequest: 3`, `commandTimeout: 10000ms`.
- **Circuit Breaker:** `src/api/cache/Breaker.ts` protects the application from Redis latency and rate limits, entering cooldown after 3 consecutive failures or on Upstash budget exhaustion.

### Key Schema

| Key | Redis Type | Purpose | TTL |
|---|---|---|---|
| `jc:v1:current` | string | Pointer storing active generation ID (`g<iso>-<hash>`) | Persistent |
| `jc:v1:meta:lastScrapeAt` | string | ISO timestamp of the last completed scrape run | Persistent |
| `jc:v1:meta:lastPublish` | string | JSON record of the last publish status and shard metrics | Persistent |
| `jc:v1:lock:publish` | string | Mutex preventing concurrent cache publications | 600s (10 min) |
| `jc:v1:gen:<gen>` | hash | Precomputed gzip-compressed views (`__manifest`, `meta`, `facets`, `companies`, `jobs?<query>`) | 900s on retirement |
| `jc:v1:details:<shard>` | hash | Sharded job details (shards 0..7 partitioned via CRC32) | Persistent |
| `jc:v1:details:index` | hash | Job id → `contentHash:attrsFingerprint` (Publisher-only diff index) | Persistent |

**Attribute-aware detail rewrites (BF-028):** `Publisher.ts` computes `detailIndexValue` (`<contentHash>:<sha256(attrsVersion|experienceMinYears|clearanceRequired).slice(0,12)>`) via `src/cache/detailIndex.ts` so enriched jobs whose `contentHash` did not change still have their detail shard rewritten on the next publish after enrichment. While production Redis is unconfigured, the Publisher returns `skipped_not_configured` and this diff is inert; once Redis is enabled, the first publish encountering legacy bare-`contentHash` index entries rewrites every active detail once (same volume as a Sunday full rewrite) and subsequent publishes rewrite only content- or attribute-changed jobs.

### Legacy Key Migration
The historical un-namespaced keys (`job:<ashbyId>:hash`) are purged using:
```bash
npm run cache:purge-legacy
```

## 5. Multi-Source ATS & Two-Step Uniques (ADR-0021)

To support Greenhouse alongside Ashby without data loss aborts during `prisma db push`:
- **Additive provenance columns:** `Job.source` (`ASHBY`|`GREENHOUSE`), `Job.externalId` (native ATS id), `Company.source`, and `Company.atsToken` (lowercased board token).
- **Legacy global key:** `Job.ashbyId` remains the `@unique` key (`greenhouse:<id>` for Greenhouse rows).
- **Company slug scheme:** Ashby keeps native slugs (e.g. `deel`), while Greenhouse uses permanent `gh--<token>` slugs (e.g. `gh--stripe`). Slugs with `--` are rejected by Ashby discovery and seed scripts.
- **Two-step unique migration:** G1 creates unique indexes via raw SQL (`db:backfill-source` / `BackfillSource.ts`), ensuring `prisma db push` stays safe without `--accept-data-loss`. G2 declares `@@unique([source, externalId])` and `@@unique([source, atsToken])` in Prisma schema once rows and SQL indexes are already aligned.

## 5. Useful SQL (for `db:menu` option 7)

```sql
SELECT "companySlug", COUNT(*) FROM "Job" WHERE active GROUP BY 1 ORDER BY 2 DESC LIMIT 20;
SELECT status, COUNT(*) FROM "Company" GROUP BY 1;
SELECT title, "salaryMin", "salaryMax", "salaryCurrency" FROM "Job" WHERE "salaryMax" IS NOT NULL ORDER BY "salaryMax" DESC LIMIT 20;
SELECT title, metadata->'compensation'->>'scrapeableCompensationSalarySummary' AS pay FROM "Job"
 WHERE metadata->'compensation' IS NOT NULL LIMIT 20;
SELECT l.name, COUNT(*) FROM "Job" j JOIN "Location" l ON l.id = j."locationId" GROUP BY 1 ORDER BY 2 DESC LIMIT 20;
```
