# 10 · Bug-Fix Registry, Regression Guards & Improvement Log

> **Purpose:** This is the **mandatory checklist and decision log** for any human developer or **Bug-Fix Agent** changing this repository.
> Every scrape run makes `ErrorTracker` (`src/lib/ErrorTracker.ts`) write telemetry and captured errors to `output/latest-error-report.json`.
> Before applying any new fix, the agent **must** check that none of the **Regression Invariants** below would be broken.
>
> _Registry last audited against the code: 2026-10-22 (HEAD `89a1fd2`). Each entry cites where the fix lives and whether a test actually guards its invariant._

---

## 🤖 Bug-Fix Agent Protocol

All bug-fix workflows follow the mandatory 9-step self-healing protocol documented in [`docs/self-healing-loop.md`](./self-healing-loop.md). This registry serves as the authoritative checklist of Regression Invariants (`BF-001` through `BF-020+`). Every fix must check and preserve all invariants below before committing.

---

## 🛡️ Regression Guard Registry

Guard status legend: ✅ an existing test fails if the invariant breaks · ⚠️ partially guarded · ❌ no test guards it.
The clause-by-clause test mapping and coverage numbers are in [`11-testing-guide.md` §5–§6](./testing.md#6-bf--regression-invariants--guarding-tests). `src/core` has about 31.6 % statement coverage, and `runAll()`, `runClusterScrape()` and `scrapeToCSV()` have no tests.

| ID | Commit | Summary | Guard status |
|---|---|---|---|
| BF-001 | `f872356` | REST 404/403/400 → GraphQL fallback, browser headers | ⚠️ (404 only, headers unchecked) |
| BF-002 | `f872356` | `\u0000` / surrogate / script stripping before `jsonb` | ✅ |
| BF-003 | `f872356` | URL validation + canonical fallback | ✅ |
| BF-004 | `f872356` | Validation pre-filter + per-job batch fallback | ✅ |
| BF-005 | `f872356` | Real salary extraction, null-clearing on removal | ✅ |
| BF-006 | `f872356` | Dept/location dedupe, streaming flushes, stale-job deactivation, 3-strike quarantine | ✅ |
| BF-007 | `f872356` | CSV / Markdown escaping | ⚠️ (newline/CRLF untested) |
| BF-008 | `f872356`, `2cce729`, HEAD | Multi-process cluster scraper (watchdog, allSettled, report saved on worker failure) | ✅ |
| BF-009 | `747d8d1`, `635e69d` | CSV-mode telemetry parity, `verify` auditor | ⚠️ (forwarding untested, Verify counts only) |
| BF-010 | `627dfae` | Bulk `createMany` fast path, cache pre-warming | ❌ none, see 11-testing-guide.md |
| BF-011 | `2cdced2` | Structured field promotion, GraphQL preservation, company enrichment, and full-field hash (#31) | ✅ (`ContentHash.test.ts` 17 cases, `extractSalary` interval, unit tests) |
| BF-012 | `831ae95` | React UI with RTK Query and Backend REST API with Dual Rate Limiting | ✅ (`tests/unit/ApiServer.test.ts`, rate limit and security headers) |
| BF-013 | `632c83c` | Security hardening, facets API implementation, and filter OR-clobber fix | ✅ (`tests/unit/ApiServer.test.ts`; DOMPurify XSS tests in P5-T07) |
| BF-014 | `55465a0` | Limiter pause timer event loop retention (SCR-09) | ✅ (`tests/unit/ConcurrencyExit.test.ts`) |
| BF-015 | `8895d95` | Posting API failure classification, 429 rate limit scoping, and Retry-After header honoring (SCR-11/12) | ✅ (`tests/unit/AshbyClient.test.ts`, `ScraperRunAll.test.ts`) |
| BF-016 | `38f4f01` | GraphQL source preservation against REST overwrite and empty board deactivation deferral (SCR-16/17) | ✅ (`tests/unit/ScraperRunAll.test.ts`) |
| BF-017 | HEAD | Cache publishing orchestration, worker failure isolation, and exit code contract (CACHE-04, GAP-OPS-06) | ✅ (`tests/unit/ClusterScraper.test.ts`, `ScraperRunAll.test.ts`) |
| BF-023 | HEAD | Greenhouse board fetch & normalization, `greenhouse:<id>` deactivation safety, `_normVersion` freshness rule, and source-aware telemetry (ADR-0021) | ✅ (`GreenhouseClient.test.ts`, `GreenhouseCoexistence.test.ts`, `LastUpdated.test.ts`, `ErrorTrackerV2.test.ts`, `ReportClassifier.test.ts`) |
| BF-024 | HEAD | Lever Postings API (`v0`) client & normalizer, ≤1 req/s pacer, `--lever-max-boards` selection cap & `leverDeadlineMs` budget, collision-safe slug allocator, and `bySource.lever` telemetry (ADR-0022) | ✅ (`LeverClient.test.ts`, `LeverCoexistence.test.ts`, `ErrorTrackerV2.test.ts`, `ReportClassifier.test.ts`) |
| BF-025 | HEAD | Staged scrape (`--staged`): one source per stage in registry order, failed stage never stops later stages, one cache publish at the end, Lever 1 worker with its own deadline, per-source wall time telemetry (ADR-0022) | ✅ (`StagedScrape.test.ts`, `ClusterScraper.test.ts`) |
| BF-026 | HEAD | Job attribute extraction rules (`ATTRS_RULES_VERSION = 3` (FP5; `ATTRS_VERSION` alias)): polygraph/qualified-poly matching (no bare `poly`), expanded non-security clearance false-friend stripping with full agency/active/interim/obtain recall + weak bare `clearance`, spelled-out ranges, age exclusions, multi-level low confidence, sentence-scoped unparsed-years check, and 249-job golden set (ADR-0023) | ✅ (`JobAttributesYears.test.ts`, `JobAttributesClearance.test.ts`, `JobAttributesGolden.test.ts`, `JobAttributesBuckets.test.ts`, `JobAttributesNotExposed.test.ts`) |
| BF-027 | HEAD | Job attribute enrichment pass + E3 model step: keyset picker, raw `UPDATE … FROM unnest` writer (never mutates `updatedAt`/`contentHash`/`lastUpdated*`), budget/max-jobs stop, `remaining`, isolated report `latest-enrich.json`; E3 model step only for low confidence, validated answers (evidence substring, years 0–30 with number in evidence, clearance keyword), call cap, deadline, transport errors not marked tried, picker drops model rows once exhausted, key never logged (ADR-0023) | ✅ (`ModelValidate`, `ModelPrompt`, `GeminiClient`, `ModelStep`, `ModelEval`, `EnrichPass` unit & integration, `toggles.test.mjs`, `settings-allowlist.test.mjs`, `enrichment-raw-sql.test.mjs`) |
| BF-029 | HEAD | Enrichment writer: lone UTF-16 surrogate in `attrsEvidence` (evidence sliced mid-emoji) failed the whole batch with Postgres `22P02`; `serializeEvidence` now strips lone surrogates | ✅ (`EnrichEvidenceSurrogate`) |
| BF-030 | HEAD | US-eligibility inference (`us*` outside `contentHash`), read-path `effectiveCountry`/`effectiveIsRemote`, `unknownCountry` facet/UI count, and detail fingerprint (ADR-0024) | ✅ (`UsFilterApi`, `CacheParity`, `ApiTypes`, `ApiServer`, `Publisher`, `ContractFixtures`, `countryFacets`, `Us*`, `enrichment-raw-sql`) |
| BF-031 | HEAD | Place-only freshness: parser-driven `country`/`region`/`city` changes keep `lastUpdatedAt`; rows on an older `_normVersion` are rewritten once so the next real edit is detected | ✅ (`LastUpdated`, `PlaceOnlyFreshness`, `ScraperRunAll`) |
| BF-032 | HEAD | Enrichment input hashes: unchanged title/description (US: + location name) carry stored answers forward; stored model answers are never replaced by a low rules result; split rules/model versions | ✅ (`EnrichInputHash`, `EnrichPass` integration, `enrichment-raw-sql`, `settings-allowlist`) |

### BF-001: Posting API 404/403 for boards that are live in the browser
- **Symptom:** Companies return `404`/`403` from `api.ashbyhq.com/posting-api/job-board/<slug>` but show live jobs at `jobs.ashbyhq.com/<slug>`.
- **Root cause & fix:** Ashby's external posting API is opt-in. Added `fetchAshbyBoardWithFallback()`: it sends `BROWSER_HEADERS`, retries `429`/`5xx`/`ECONNABORTED`/`ETIMEDOUT`/`ECONNRESET` with exponential backoff + jitter (`maxRetries = 2`, base 300 ms), and on a final `404`/`403`/`400` calls `fetchFromAshbyGraphQL()` (`POST https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiJobBoardWithTeams`).
- **Implemented in:** `src/lib/AshbyClient.ts` (`fetchAshbyBoardWithFallback`, `fetchFromAshbyGraphQL`, `isRetryableError`, `BROWSER_HEADERS`). `fetchAshbyBoardWithFallback()` is used by `Scraper.runAll()`, `ScraperCSV.fetchJobsForCompany()` and the dead `Scraper.fetchJobs()`. *(Correction: `CdxWorker` enrichment does **not** use it. `fetchOrganizationMetadata()` is a separate single `GET https://jobs.ashbyhq.com/<slug>` with `BROWSER_HEADERS`, no retries and no fallback.)*
- **Regression Invariant:** `notFound: true` is returned **only** for a REST `404` **after** GraphQL also reports no board. A `403`/`400` that GraphQL cannot recover returns `notFound: false`. Every Ashby request sends `BROWSER_HEADERS`.
- **Guarding tests:** `tests/unit/AshbyClient.test.ts` ("recover jobs via GraphQL when Posting API returns 404", "retry on HTTP 429", `isRetryableError`), `tests/e2e/ScraperPipeline.test.ts` (fallback + telemetry).
- **⚠️ Unguarded:** only 404 → GraphQL is tested. 403 and 400 → GraphQL, 404 + GraphQL miss → `notFound: true`, and the fact that `BROWSER_HEADERS` are sent are not asserted (see 11-testing-guide.md §6).
- **Known gaps:** GraphQL jobs have no salary numbers, `publishedAt` or descriptions, and their validation issues are dropped (09 #32). A `403` is also counted as a rate limit (09 #34).

### BF-002: PostgreSQL `jsonb` crashes on corrupt descriptions / metadata
- **Symptom:** A whole 100-job `$transaction` aborts when `Job.metadata` contains `\u0000` or a lone UTF-16 surrogate.
- **Root cause & fix:** Postgres `jsonb` rejects those code points. Added recursive `sanitizeJsonMetadata()`, `sanitizeJobDescriptionHtml()` and `sanitizeJobDescriptionPlain()`, plus `sanitizeText()` for single-line fields.
- **Implemented in:** `src/lib/Sanitizer.ts`. Applied in `validateAndSanitizeJob()` (inside `sanitizeJobBatch()`, called by `AshbyClient`) and again in `Scraper.processCompanyJobs()` (`sanitizeJsonMetadata(job)`).
- **Regression Invariant:** Every string anywhere in `Job.metadata` has `\u0000` and lone surrogates removed. The `descriptionHtml` value additionally has `<script>`/`<style>`/`<iframe>`/`<object>`/`<embed>`, inline `on*=` handlers, `javascript:`/`vbscript:` `href`/`src`, and base64 data URIs of 1 KB or more stripped. `descriptionPlain` falls back to tag-stripped HTML. `title`/`department`/`location`/`employmentType` go through `sanitizeText()` (control chars removed, entities decoded, whitespace collapsed). *(Correction: the earlier wording said script/style stripping applied to "every string". It applies only to the two description keys.)*
- **Guarding tests:** `tests/unit/Sanitizer.test.ts` (null bytes, lone surrogates, tags, handlers, base64, nested descriptions) ✅.
- **Regression Invariant:** When a source posting removes compensation or workplaceType fields, `batchUpsertJobs` explicitly sets them to `null` (not `undefined`) so Prisma clears the database columns. `postalAddress` uses `Prisma.DbNull` to write SQL NULL.

### BF-003: Broken / relative / unsafe `jobUrl` and `applyUrl`
- **Symptom:** Missing, relative, placeholder (`"undefined"`, `"null"`) or `javascript:` URLs.
- **Root cause & fix:** `sanitizeJobUrl()` parses with `new URL()`, resolves `/`-relative paths against `https://jobs.ashbyhq.com`, rejects `javascript:`/`data:`/`vbscript:`/`file:`/`mailto:` and non-http(s) protocols, and otherwise falls back to `https://jobs.ashbyhq.com/{slug}/{id}[/application]`.
- **Implemented in:** `src/lib/Sanitizer.ts` `sanitizeJobUrl()`. Called from `validateAndSanitizeJob()` (which records a `sanitized` issue), `Scraper.processCompanyJobs()` (`applyUrl`) and `ScraperCSV.fetchJobsForCompany()` (`jobUrl` → CSV "Job Link").
- **Regression Invariant:** `Job.applyUrl` and the CSV `Job Link` are always absolute `http(s)://` URLs. Invalid input falls back to the canonical Ashby URL and logs a `sanitized` validation issue.
- **Guarding tests:** `tests/unit/Sanitizer.test.ts`.

### BF-004: One corrupt record aborts a whole DB batch
- **Symptom:** A single constraint error inside `prisma.$transaction(batch)` rolled back all 100 jobs.
- **Root cause & fix:** Malformed records are pre-filtered (`validateAndSanitizeJob()` / `sanitizeJobBatch()`: non-objects, invalid/placeholder IDs, empty titles, duplicate IDs). `batchUpsertJobs()` wraps each batch in `try/catch`, and on failure retries each job individually with `upsert`, logging `[BatchError]` → `[JobStoreError]` and recording a `db_error` event (`skipped_corrupt_job_in_fallback`).
- **Implemented in:** `src/lib/Sanitizer.ts`, `src/core/Scraper.ts` `batchUpsertJobs()`.
- **Regression Invariant:** Any error in a batch (either the `createMany` fast path or the `$transaction` path) must fall back to per-job upserts so the valid jobs are still saved. Only failing `ashbyId`s are skipped and counted in `tracker.dbErrors`.
- **Guarding tests:** `tests/unit/ScraperCore.test.ts` ("fall back to per-job upserts and isolate failing job"), `tests/unit/Sanitizer.test.ts`. ⚠️ Only on the legacy `$transaction` branch. The fallback after a failing `createMany` (BF-010 path) and `tracker.dbErrors` are not asserted.

### BF-005: Salary columns always `NULL`
- **Symptom:** `salaryMin` / `salaryMax` / `salaryCurrency` were always `NULL`.
- **Root cause & fix:** The scraper read a non-existent `job.compensationTier`. Added `extractSalary()`, which tries `compensation.summaryComponents`, then `compensation.compensationTiers[].components`, then the legacy `compensationTier`. REST requests use `?includeCompensation=true` in DB mode.
- **Implemented in:** `src/lib/AshbyClient.ts` `extractSalary()`. Used by `Scraper.generateHash()` and `Scraper.processCompanyJobs()` → `buildUpsertArgs` / `createMany` data.
- **Regression Invariant:** `extractSalary()` supports all 3 shapes and uses only components with `compensationType === 'Salary'` and a non-null min or max. Its `min`/`max` go into `generateHash()`, and `min`/`max`/`currency` go into `create`, `update` and `createMany`. *(Correction: `salaryCurrency` is written but is **not** part of the hash, see 09 #31.)*
- **Guarding tests:** `tests/unit/AshbyClient.test.ts` (all 3 shapes + empty) ✅; `tests/unit/ScraperRunAll.test.ts` (guards explicit `salaryMin === null` payload when source removes salary) ✅.

### BF-006: Dept/Location upsert races, unbounded memory, stale jobs left active
- **Symptom:** Concurrent `P2002` crashes on `Department`/`Location`, all ~30k jobs buffered until the end of the run, and closed jobs staying `active = true`.
- **Root cause & fix:** Added `departmentInFlight` / `locationInFlight` Promise maps in front of `departmentCache` / `locationCache`. Added streaming flushes (`enqueueFlushIfNeeded()` chunks of `BATCH_SIZE = 100`, serialized through `flushChain`), `deactivateStaleJobs()` after every successful `rest`/`graphql` fetch, and `recordNotFoundStrike()` (3-strike `NOT_FOUND`).
- **Implemented in:** `src/core/Scraper.ts` (`getOrCreateDepartment`, `getOrCreateLocation`, `runAll`, `deactivateStaleJobs`, `recordNotFoundStrike`).
- **Regression Invariant:** Concurrent `getOrCreateDepartment`/`getOrCreateLocation` calls for the same name share one in-flight Promise. Pending jobs are flushed every 100 and at the end. Jobs are deactivated **only** after a successful board fetch (never on `source: 'none'`).
- **Guarding tests:** `tests/unit/CompanyHealth.test.ts` (guards 3-strike quarantine, weekly Sunday recheck, success reset counters) ✅; `tests/unit/ScraperRunAll.test.ts` (guards 100-job streaming flush and `deactivateStaleJobs()` stale job deactivation) ✅.
- **⚠️ Unguarded / known broken:**
  - Concurrent in-flight dedupe has no test (no `Promise.all([get(x), get(x)])` → 1 upsert check).
  - *(Resolved in P1-T07)* 3-strike quarantine persisted on `Company.consecutiveNotFound` and rechecks on Sunday.
  - *(Resolved in P1-T04 / D-06)* Jobs that reappear after deactivation are now reactivated properly; Redis change detection was removed so the DB `!prev.active` check reactivates returning jobs cleanly.

### BF-007: CSV / `JOBS.md` corruption from quotes, CRLF and pipes
- **Symptom:** Escaped quotes (`""`), `\r\n` and `|` in titles/locations broke CSV parsing and the Markdown table.
- **Root cause & fix:** `escapeCSV()` strips `\x00` and quotes on `,` `"` `\n` `\r`. `parseCSV()` normalizes CRLF and unescapes `""` inside quoted fields. `sanitizeMarkdownCell()` escapes `\|` and flattens newlines. `generateMarkdownTable()` percent-encodes `)` and whitespace in links.
- **Implemented in:** `src/core/ScraperCSV.ts` (`escapeCSV`, `formatCSVRow`), `scripts/generate-readme.ts` (`parseCSV`, `sanitizeMarkdownCell`, `generateMarkdownTable`).
- **Regression Invariant:** `parseCSV()` unescapes `""` inside quoted fields and handles `\r\n`. Every `JOBS.md` cell is passed through `sanitizeMarkdownCell()`. *(Limitation: `parseCSV()` splits lines before parsing quotes, so quoted multi-line fields are not supported. New CSVs are safe only because `sanitizeText()` removes newlines first. The committed `JOBS.md`, built from a pre-sanitizer CSV, already has one split row (29,911 rows from 29,910 records), see 09 #42.)*
- **Guarding tests:** `tests/unit/GenerateReadme.test.ts`, `tests/unit/ScraperCSV.test.ts`, `tests/e2e/ScraperPipeline.test.ts` (`""` and `\|` ✅). ⚠️ Newline flattening in Markdown cells and `\r\n` handling in `parseCSV()` have no test.

### BF-008: Single-process bottleneck & cross-process unique races
- **Symptom:** One Node event loop limited throughput, and multiple processes raced on `Department`/`Location` inserts.
- **Root cause & fix:** `ClusterScraper.ts` (`npm run scrape:parallel [-- --workers=N]`, default `min(4, max(2, cpus))`) forks `Scraper.ts --ipc-worker` children, shards slugs round-robin with `partitionSlugs()`, and merges results with `ErrorTracker.mergeReports()` + `saveMergedReport()`. `getOrCreateDepartment/Location` catch the upsert error and recover with `findUnique`.
- **Implemented in:** `src/core/ClusterScraper.ts` (`resolveWorkerCount`, `partitionSlugs`, `runWorkerShard`, `runClusterScrape`; added in `2cce729`), `src/core/Scraper.ts` (`--ipc-worker` handler, `runAll({ saveTelemetry })`, `findUnique` P2002 recovery; these landed earlier in `f872356`, and `2cce729` did not touch `Scraper.ts`), `src/lib/ErrorTracker.ts` (`mergeReports`/`saveMergedReport`, also from `f872356`).
- **Regression Invariant:** Workers run with `saveTelemetry: false` (also the default when `workerId` is set) and send `{ type: 'worker_done', report }` or `{ type: 'worker_error' }` over IPC. `runClusterScrape` coordinates via `Promise.allSettled`, watchdog timeout sends `SIGTERM` then `SIGKILL`, signal handlers forward to children, and a partial or failed merged report is always saved with exit code 1 on worker failure.
- **Guarding tests:** `tests/unit/ClusterScraper.test.ts` (`resolveWorkerCount`, `partitionSlugs`, `mergeReports`, `1 of 2 fails → report saved, exit 1`, `timeout → SIGTERM then SIGKILL`), `tests/unit/ScraperCore.test.ts` (P2002 recovery).

### BF-009: CSV-mode telemetry under-reported fallbacks; `verify` incomplete
- **Symptom:** `csv_scrape` reports showed `graphqlFallbacksUsed: 0` even when boards (e.g. `go-augment`) were recovered via GraphQL, and `Verify.ts` skipped `Location`.
- **Root cause & fix:** `fetchJobsForCompany()` ignored `source`, `rateLimited`, `notFound` and `validationIssues`. It now takes `tracker`, `onRateLimit` and `onSuccess`, and `scrapeToCSV()` wires them to the `ErrorTracker` and the `AdaptiveLimiter`. `verifyDatabase()` was upgraded in `635e69d` to count all 4 tables, ACTIVE/NOT_FOUND companies and salary coverage, and to audit a 500-job sample.
- **Implemented in:** `src/core/ScraperCSV.ts` `fetchJobsForCompany()` / `scrapeToCSV()`, `src/utils/Verify.ts` `verifyDatabase()`.
- **Regression Invariant:** When a tracker is passed, `fetchJobsForCompany()` records `graphql_fallback` events, `rateLimitsEncountered`, `companiesNotFound` and `validationIssues`, and calls `onRateLimit`/`onSuccess`. `verifyDatabase()` returns counts for all 4 tables and the three integrity counters (`emptyTitles`, `invalidApplyUrls`, `nullByteMetadataIssues`). *(Correction: it reports defects but does not fail or exit non-zero on them.)*
- **Guarding tests:** `tests/unit/Verify.test.ts` ✅. `tests/unit/ScraperCSV.test.ts` calls `fetchJobsForCompany()` **without** a tracker, so the forwarding invariant is ❌ unguarded.
- **Known gap:** on the GraphQL path `validationIssues` is always undefined, because `fetchFromAshbyGraphQL()` drops them (09 #32).

### BF-010: Full 3,072-company WAN scrape bottlenecked on per-row queries
- **Symptom:** About 34,000 individual `prisma.job.upsert` calls and 3,072 `deactivateStaleJobs` round trips over WAN.
- **Root cause & fix:** `batchUpsertJobs()` now runs one `findMany` per batch, `createMany({ skipDuplicates: true })` for new `ashbyId`s, and `$transaction(upsert)` only for existing rows whose `contentHash` changed or that are `!active`. It falls back to the plain `$transaction(upsert)` path when `findMany`/`createMany` are unavailable. `runAll()` pre-warms `departmentCache`/`locationCache` and loads `companiesWithExistingJobs` (distinct `companySlug` of active jobs) to skip `deactivateStaleJobs()` for companies with no prior active jobs. `ClusterScraper` uses 12 requests per worker when there are more than 100 companies. Result: 34,035 jobs / 1,747 companies in 141.3 s with `--workers=8`.
- **Implemented in:** `src/core/Scraper.ts` (`batchUpsertJobs`, `runAll` pre-warm), `src/core/ClusterScraper.ts` (`perWorkerConcurrency`).
- **Regression Invariant:** When `prisma.job.findMany` and `prisma.job.createMany` exist, new IDs go through `createMany` and only changed or inactive existing rows are upserted. Unchanged rows cause no write. The `catch` per-job fallback (BF-004) still wraps both paths.
- **Guarding tests:** `tests/unit/ScraperRunAll.test.ts` (asserts `createMany({ skipDuplicates: true })` fast-path handles newly discovered IDs in 100-job chunks).
- **Known gap:** because the hash covers only five fields, "unchanged" can hide real changes (09 #31; resolved in BF-011).

### BF-011: Promotion of structured Posting API fields, GraphQL field preservation, company enrichment, and full change detection
- **Symptom:** Salary filters could not distinguish between hourly ($60/hr) and yearly ($150,000/yr) rates; `isRemote`, `workplaceType`, `country`, `city`, and `publishedAt` were trapped in JSONB without first-class database columns or indexes; GraphQL fallback dropped `workplaceType` and `secondaryLocations`; `generateHash()` ignored 11 stored fields (#31); and active hiring companies had unpopulated `name` (= slug) and null `logoUrl`.
- **Root cause & fix:**
  1. Extended `prisma/schema.prisma` with indexed columns `salaryInterval`, `isRemote`, `workplaceType`, `employmentType`, `publishedAt`, `isListed`, `country`, `region`, `city`, `postalAddress` and ran `npx prisma db push`.
  2. Promoted `extractSalary()` in `src/lib/AshbyClient.ts` to parse interval (`1 YEAR`, `1 HOUR`, etc.); updated `fetchFromAshbyGraphQL()` to map `workplaceType`, `secondaryLocations`, and return GraphQL `validationIssues`.
  3. Extended `generateHash()` in `src/core/Scraper.ts` across all 16 fields, resolving known issue #31.
  4. Backfilled active jobs in Postgres with structured columns.
  5. Built and executed `EnrichCompanies.ts` (`npm run enrich:companies`) which concurrently enriched 1,729 / 1,747 active hiring companies (99.0%) with real names and logos in 30.77s.
- **Implemented in:** `prisma/schema.prisma`, `src/lib/AshbyClient.ts`, `src/lib/Sanitizer.ts`, `src/core/Scraper.ts`, `src/utils/EnrichCompanies.ts`.
- **Regression Invariant:** `extractSalary()` returns `interval` whenever present; `generateHash()` hashes all 16 fields; `validateAndSanitizeJob()` preserves `workplaceType` and defaults `isListed` to true; `fetchFromAshbyGraphQL()` preserves `workplaceType` and `secondaryLocations`.
- **Guarding tests:** `tests/unit/AshbyClient.test.ts` (`extractSalary` with interval and legacy shape).
- **Known gap:** GraphQL fallback list endpoints do not provide `publishedAt` or descriptions (only 22 jobs affected, addressable via single-posting GraphQL queries if needed).

### BF-012: React UI with RTK Query and Backend REST API with Dual Rate Limiting
- **Symptom:** No web UI or REST API existed to query the 34,000+ jobs directly; un-debounced search fired rapid-fire queries that overwhelmed rate limits; duplicate in-flight queries occurred in React StrictMode.
- **Root cause & fix:**
  1. Built React 19 + TypeScript + Vite 6 + Redux Toolkit + RTK Query + MUI v6 UI (`frontend/`) with responsive desktop ledger and mobile drawer layouts.
  2. Built Express REST API (`src/api/Server.ts`, `npm run api:start`) connecting directly to Neon PostgreSQL with structured pagination, filtering, facets, and SPA static serving.
  3. Enforced a dual-layer rolling rate limit of 10 requests / 60 seconds (backend sliding window middleware + frontend `rateLimitSlice` in Redux and `baseQueryWithRateLimit`).
  4. Implemented 400ms search input debouncing on Browse and Companies pages to eliminate keystroke spam.
  5. Implemented 10-minute Redux caching (`keepUnusedDataFor: 600`) so revisited pages consume zero rate limit quota.
  6. Added security hardening: HTTP security headers, DoS query capping at 100 chars, trust proxy configuration, and periodic rate-limiter map pruning.
- **Implemented in:** `src/api/Server.ts`, `frontend/` (`src/store/`, `src/pages/`, `src/components/`, `src/theme/`).
- **Regression Invariant:** `baseQueryWithRateLimit` gates requests based on `state.rateLimit.timestamps`; `jobsApi` endpoints cache for 600 seconds; Express server enforces 10 req/min with `Retry-After` header.
- **Guarding tests:** Unit tests pass (79 tests). Frontend verified via production build (`npm --prefix frontend run build`).

### BF-013: Security hardening, facets API implementation, and filter OR-clobber fix
- **Symptom:** Combining `search` with `hasSalary` clobbered the Prisma `where.OR` clause, returning broken search results; `/v1/facets` was defined in types and API contract but not implemented in Express; client IP resolution was vulnerable to header spoofing; `descriptionHtml` lacked client-side DOMPurify sanitization.
- **Root cause & fix:**
  1. Refactored `src/api/Server.ts` query builder to accumulate conditions in `where.AND = andConditions`, preserving both multi-field search and `hasSalary` filters simultaneously.
  2. Implemented `GET /v1/facets` using Prisma `groupBy` across workplace types, employment types, top 20 countries, and salary counts.
  3. Installed `dompurify` in `frontend` and wrapped all HTML description injection in `DOMPurify.sanitize()` for defense-in-depth against Stored XSS.
  4. Added Content-Security-Policy (CSP) headers to Express responses.
  5. Fixed SPA routing fallback in Express to support `HEAD` requests and check `req.accepts('html')`.
  6. Corrected client IP resolution to prioritize `req.ip` under `trust proxy` to prevent client header spoofing.
- **Implemented in:** `src/api/Server.ts`, `frontend/src/pages/JobDetailPage.tsx`, `frontend/package.json`.
- **Regression Invariant:** Combined search + salary filters use `where.AND` and do not clobber; `/v1/facets` returns workplaceTypes, employmentTypes, countries, and hasSalary; `JobDetailPage` sanitizes HTML via DOMPurify.
- **Guarding tests:** Verified via Jest unit suites (79 tests) and live API endpoint verification.

### BF-014: Limiter unref pause timer premature process exit
- **Symptom:** Limiter rate-limit cooldown paused execution with `pauseTimer.unref()`, causing Node.js to see no active handles and exit prematurely with remaining queued tasks unexecuted (e.g. `tasksDone=2/4`).
- **Root cause & fix:** Removed `pauseTimer.unref()` from `src/lib/Concurrency.ts`. The cooldown timer now properly maintains active reference in the Node.js event loop until cooldown completes and queued tasks resume.
- **Implemented in:** `src/lib/Concurrency.ts`.
- **Regression Invariant:** Rate limit cooldown timer must retain the Node.js event loop so in-flight and queued tasks are never abandoned by early process exit.
- **Guarding tests:** `tests/unit/ConcurrencyExit.test.ts` running `tests/fixtures/limiter-exit.ts` (asserts `tasksDone=4/4` and exit code 0).

### BF-015: Posting API failure classification, 429 rate limit scoping, and Retry-After header honoring
- **Symptom:** Exhausted 5xx/timeout/network errors on Ashby board fetch silently returned `{ source: 'none', notFound: false }` without emitting any error event, masking network dropouts as empty boards. In addition, HTTP 403 on posting-api was incorrectly classified as rate-limiting (`sawRateLimit = true`), unnecessarily halving concurrency even when GraphQL fallback succeeded, and upstream `Retry-After` headers were ignored.
- **Root cause & fix:**
  1. Updated `AshbyBoardFetchResult` in `src/lib/AshbyClient.ts` to include structured `failure?: { kind: 'http' | 'timeout' | 'network'; status?: number; code?: string; attempts: number }`.
  2. Only HTTP 429 sets `sawRateLimit = true`. 403/400 now cleanly attempt GraphQL fallback without penalizing concurrency.
  3. Extracted and parsed `Retry-After` header on HTTP 429, capping delay at 10 seconds.
  4. Both `Scraper.ts` and `ScraperCSV.ts` now emit `api_error` events when `failure` is present and `rate_limited` when `rateLimited` is true.
- **Implemented in:** `src/lib/AshbyClient.ts`, `src/core/Scraper.ts`, `src/core/ScraperCSV.ts`.
- **Regression Invariant:** Only HTTP 429 triggers `sawRateLimit`; Retry-After header is honored (capped at 10 s); exhausted network/http failures emit `api_error` with failure details and attempt counts.
- **Guarding tests:** `tests/unit/AshbyClient.test.ts` (403/400 fallback, BROWSER_HEADERS on GET/POST, 503×3 failure, ETIMEDOUT timeout, 403 rateLimited: false, Retry-After capping), `tests/unit/ScraperRunAll.test.ts` (records api_error event).

### BF-016: GraphQL source preservation against REST overwrite and empty board deactivation deferral
- **Symptom:** If a company temporarily fell back to GraphQL, less detailed GraphQL records overwrote richer REST records (e.g. descriptions, publishedAt, salary intervals) in Postgres. In addition, a single transient empty `200` response from Ashby would immediately deactivate all active jobs for companies with substantial listings.
- **Root cause & fix:**
  1. Stamped `metadata._source` ('rest' or 'graphql') during job processing.
  2. When a GraphQL result arrives over an existing REST row, the scraper executes only a raw SQL update setting `active = true` and `lastSeenAt = now`, leaving `updatedAt` and rich REST content intact.
  3. Added `pendingEmptySince` to `Company` model in Prisma schema.
  4. When a company with ≥ 5 active jobs returns an empty board (200 OK, 0 jobs), deactivation is deferred for one run, recording `pendingEmptySince` and emitting `suspicious_empty_board`. If the board is empty on the second consecutive run, deactivation proceeds and `pendingEmptySince` is reset.
- **Implemented in:** `prisma/schema.prisma`, `src/core/Scraper.ts`.
- **Regression Invariant:** GraphQL fallback never overwrites rich REST job content or bumps `updatedAt`; empty boards for companies with ≥ 5 active jobs defer deactivation for one scrape cycle and record `suspicious_empty_board`.
- **Guarding tests:** `tests/unit/ScraperRunAll.test.ts` (`-t "graphql does not overwrite rest content"` and `-t "empty board deferred one run"`).

### BF-017: Cache publishing orchestration, worker failure isolation, and exit code contract
- **Symptom:** Without coordination between scrapers and the Redis publisher, partial worker failures in cluster mode could publish corrupted or incomplete cache generations, and exit codes did not distinguish between scraper crashes (exit 1) and cache publication failures / sanity gate trips (exit 2). In addition, debug runs with `--skip-publish` failed to update `meta:lastScrapeAt`.
- **Root cause & fix:**
  1. Updated `ClusterScraper.ts` so `publishCacheGeneration()` is invoked only after `Promise.allSettled()` confirms 100% of workers succeeded.
  2. If any worker failed or timed out, cache publication is skipped (`skipped_incomplete_run`), `meta:lastScrapeAt` is untouched, and process exits 1.
  3. When scraping succeeds but cache publishing fails or trips the sanity gate (`gated`), `exitCode = 2` is emitted (GAP-OPS-06).
  4. Both `ClusterScraper.ts` and `Scraper.ts` honor `--skip-publish` by calling `recordScrapeFinished()` and setting cache status to `skipped_flag` with exit code 0.
- **Implemented in:** `src/core/ClusterScraper.ts`, `src/core/Scraper.ts`, `src/cache/Publisher.ts`.
- **Regression Invariant:** Cache publishing is never attempted if any worker fails; cache publication failure or sanity gate tripping yields exit code 2; `--skip-publish` records scrape timestamp and yields exit code 0.
- **Guarding tests:** `tests/unit/ClusterScraper.test.ts` (all ok -> publish once exit 0; 1 worker fails -> publish skipped exit 1; publish fails -> exit 2; skip-publish -> exit 0), `tests/unit/ScraperRunAll.test.ts` (`-t "standalone runAll honors publish: true and skipPublish"`).

### BF-018: API cache read-through parity, detail sharding, and negative 404 LRU cache
- **Symptom:** Direct PostgreSQL queries on every API request risked exhausting serverless connection pools and Neon compute quotas. Uncached detail lookups on nonexistent IDs triggered repetitive database queries.
- **Root cause & fix:**
  1. Implemented `ReadThroughService` (`src/api/cache/ReadThrough.ts`) serving lists, facets, companies, and meta through Upstash Redis generations with in-process LRU cache.
  2. Implemented detail shard lookup querying `jc:v1:details:<shard>` (8 shards via `CRC32(id) % 8`) and `jc:v1:details:index` fallback.
  3. Added 10-minute in-process negative LRU cache for confirmed 404 lookups.
  4. Non-UUID IDs return 404 immediately with zero database and zero Redis operations.
  5. Backpressure protection via `DbGuard` (max 3 concurrent active DB queries, 10 queue, 503 backpressure) and `singleFlight` deduplication.
- **Implemented in:** `src/api/cache/ReadThrough.ts`, `src/api/middleware/dbGuard.ts`, `src/api/middleware/cacheControl.ts`, `src/api/Server.ts`.
- **Regression Invariant:** All cacheable views return identical payload contract to direct DB queries; detail queries lookup CRC32 shard hashes; confirmed 404s are negatively cached for 10 minutes; non-UUID IDs execute zero I/O; concurrent DB queries are capped at 3 with single-flight deduplication.
- **Guarding tests:** `tests/unit/ReadThrough.test.ts`, `tests/unit/Hardening.test.ts`, `tests/unit/HealthMeta.test.ts`, `tests/unit/ApiServer.test.ts`.

### BF-019: Cache/DB body parity, full companies cache, and API Redis cold-start connect
- **Symptom:** Once a cache generation was live, the UI would receive `{data: facets}` / `{data: meta}` instead of the bare objects the DB path returns, cached job pages lacked `hasNext`/`hasPrev`, `/v1/companies` used a different `meta` layout, and later company pages came back empty. After every serverless cold start the first Redis commands were rejected.
- **Root cause & fix:**
  1. `Publisher.ts` serialized bodies in its own shape; it now stores exactly what `queryJobs`, `computeFacets` and `queryCompanies` return (bare facets/meta, top-level company paging, `hasNext`/`hasPrev` on every job page).
  2. `queryCompanies` was called once with `pageSize: 100`; `fetchAllCompanies()` now pages until `totalPages`.
  3. The API client is `lazyConnect` with `enableOfflineQueue:false`; `ReadThroughService.getReadyClient()` connects an idle (`wait`/`end`) client once through a shared promise and records a breaker failure if connecting fails.
  4. `/v1/meta` DB fallback counts `hiringCompanies` over `active AND isListed` jobs, like the publisher.
- **Implemented in:** `src/cache/Publisher.ts`, `src/api/cache/ReadThrough.ts`, `src/api/Server.ts`.
- **Regression Invariant:** For every cached view, the gunzipped cache body equals the DB-path body for the same request (ignoring `meta.lastScrapeAt`/`generation`); every ACTIVE company page is cached; an idle API Redis client is connected before the first command.
- **Guarding tests:** `tests/unit/CacheParity.test.ts`, `tests/unit/HealthMeta.test.ts`.

### BF-020: Job search matches all words, in any order, at word starts
- **Symptom:** Multi-word searches silently dropped most matching jobs. Live on 2026-10-26: `senior software engineer` returned 678 jobs, `senior engineer` only 106 (missing every "Senior Software Engineer"), `software engineer senior` returned 0, and `SF` returned 310 including noise such as titles containing "Tran**sf**er".
- **Root cause & fix:** `queryJobs` matched the whole search text as one substring of title, company, department or location. `src/lib/search.ts` now splits the text into lowercase tokens (edge punctuation stripped; `c++`, `c#`, `node.js`, `r&d` kept; max 8 tokens of 50 chars, 100-char input) and requires **every** token to start a word (field start, or after space, `-`, `(`, `/`, `,`, `&`) in **any** of title, company name, department name or location name. LIKE wildcards (`%`, `_`, `\`) are escaped so they match literally. Cache keys canonicalise the search (sorted tokens), so equivalent searches share one entry; searches are still never pre-rendered.
- **Implemented in:** `src/lib/search.ts`, `src/api/db/queries.ts`, `src/lib/cache/keys.ts`; UI placeholder in `frontend/src/pages/BrowsePage.tsx`.
- **Regression Invariant:** For any search, `/v1/jobs` returns exactly the visible jobs in which every token starts a word in title, company, department or location; filters only narrow the result; walking every page returns each match exactly once with `meta.total` equal to the match count, in a stable order.
- **Guarding tests:** `tests/integration/Search.test.ts` (real PostgreSQL, independent reference matcher), `tests/unit/SearchTokenize.test.ts`, `tests/unit/ApiServer.test.ts`, `frontend/src/test/searchBox.test.tsx`.

### BF-021: Companies totalPages floor 1 across DB and Redis Publisher (O5)
- **Symptom:** When no companies matched or the company list was empty, `queryCompanies` returned `totalPages: 0` while cached/publisher paths produced `totalPages: 1`, breaking cache parity.
- **Root cause & fix:** Aligned `queryCompanies` in `src/api/db/queries.ts` and `publishCacheGeneration` in `src/cache/Publisher.ts` to compute `totalPages: Math.max(1, Math.ceil(total / limit))`.
- **Implemented in:** `backend/src/api/db/queries.ts`, `backend/src/cache/Publisher.ts`.
- **Regression Invariant:** For `/v1/companies`, `totalPages` is always >= 1 regardless of whether the result set is empty or whether served from database or cache.
- **Guarding tests:** `backend/tests/unit/ApiServer.test.ts` (`returns 200 with empty list when no companies match`), `backend/tests/contract/ContractFixtures.test.ts`.

### BF-022: Unrecognized /v1/* routes return JSON 404 envelope (O14)
- **Symptom:** Requesting unknown routes under `/v1/*` produced Express default HTML 404 pages instead of structured JSON error envelopes expected by API clients.
- **Root cause & fix:** Added a terminal catch-all router middleware on `/v1` returning `{ "error": "Not found" }` with HTTP 404 status.
- **Implemented in:** `backend/src/api/Server.ts`.
- **Regression Invariant:** Any request to an unknown `/v1/*` route returns status 404 with JSON `{ "error": "Not found" }` and `Cache-Control: no-store`.
- **Guarding tests:** `backend/tests/unit/ApiServer.test.ts` (`returns JSON 404 for unknown /v1 routes`).

### BF-023: Greenhouse board fetch & normalization (ADR-0021)
- **Symptom:** Greenhouse Job Board API differs structurally from Ashby: 404 body messages differ across endpoints (`/jobs` returns `"Job not found"` vs `/v1/boards/{t}` returning `"Job board not found"`), `content` is HTML-entity-escaped once, `pay_input_ranges` reports compensation in integer cents with `"Hourly"` only in the range title/blurb, `internal_job_id` repeats across distinct job posts, raw numeric `id`s would mass-deactivate `greenhouse:<id>` rows if passed directly to `deactivateStaleJobs`, and future normalizer changes would mark every Greenhouse job as freshly `'detected'` without a normalization version guard.
- **Root cause & fix:**
  1. Implemented `GreenhouseClient` (`backend/src/lib/ats/GreenhouseClient.ts`) and shared retry helper `backend/src/lib/ats/http.ts`. 404/`notFound` is decided strictly by HTTP status 404 (never by body text); only HTTP 429 sets `rateLimited: true` with `Retry-After` capped at 10 s.
  2. Implemented pure `normalizeGreenhouseJob(raw, ref)` mapping `externalId = String(id)`, `legacyKey = "greenhouse:" + id`, single-pass HTML entity unescaping (`decodeHtmlEntities` in `Sanitizer.ts`) before HTML/plain sanitization, cents÷100 salary extraction with hourly title/blurb detection, multi-location splitting, right-to-left office location parsing, `sourceUpdatedAt: null`, and `raw` (`Job.metadata`) carrying `descriptionHtml`, `descriptionPlain`, `jobUrl`, `team: null`, `secondaryLocations`, `_source: 'rest'`, `_ats: 'greenhouse'`, `_normVersion: 1`, `updated_at`, `departments`, `offices`, `metadata` (dropping escaped `content`). Never dedupes on `internal_job_id`.
  3. Extended `resolveLastUpdated` (`backend/src/core/ResolveLastUpdated.ts`) with the `_normVersion` rule: when `contentHash` changes and `prev.metadata._normVersion !== next.metadata._normVersion`, keep stored `lastUpdatedAt` and `lastUpdatedSource`.
  4. Extended `ErrorTracker` with optional `source` on events and `summary.bySource` (merged across workers), and made `ReportClassifier` source-aware (`BF-023` for Greenhouse instead of Ashby's `BF-001`) while keeping Ashby message strings byte-identical.
- **Implemented in:** `backend/src/lib/ats/GreenhouseClient.ts`, `backend/src/lib/ats/http.ts`, `backend/src/lib/Sanitizer.ts`, `backend/src/core/ResolveLastUpdated.ts`, `backend/src/core/Scraper.ts`, `backend/src/lib/ErrorTracker.ts`, `backend/src/lib/ReportClassifier.ts`, `backend/src/utils/SeedGreenhouse.ts`.
- **Regression Invariant:** Greenhouse 404 is detected by HTTP status only; `content` is HTML-unescaped once and dropped from `raw`; `raw` includes `descriptionHtml`/`descriptionPlain`/`jobUrl`/`team`/`secondaryLocations`/`_normVersion`; `activeIds` passed to `deactivateStaleJobs` are `greenhouse:<id>` `legacyKey` values; scraping one source never touches or deactivates another source's jobs; `_normVersion` changes preserve `lastUpdatedAt`/`lastUpdatedSource`; Ashby telemetry strings remain byte-identical.
- **Guarding tests:** `backend/tests/unit/GreenhouseClient.test.ts`, `backend/tests/integration/GreenhouseCoexistence.test.ts`, `backend/tests/unit/LastUpdated.test.ts`, `backend/tests/unit/ErrorTrackerV2.test.ts`, `backend/tests/unit/ReportClassifier.test.ts`.

### BF-024: Lever Postings API (`v0`) client, normalization & ≤1 req/s scrape budget (ADR-0022)
- **Symptom / Need:** Lever (`jobs.lever.co/<site>`) requires case-preserving URL-encoded site names (`AIFund`, `arcteryx.com`, `1840&Company`), `Crawl-delay: 1` compliance across single-process and cluster runs, dead-board detection (API 200 vs hosted HTML 404), non-array 200 detection, raw HTML assembly (`description` + `lists[]` + `salaryDescription` + `additional`, never HTML-entity-unescaped), plain-unit salary normalization (skipping `one-time`), `lever:<uuid>` deactivation keys, and cluster deadline / board-count capping without delaying other ATS sources or existing tests.
- **Root cause & fix:**
  1. Implemented `LeverClient` (`backend/src/lib/ats/LeverClient.ts`) behind `AtsClient` (`source = 'lever'`) with a per-instance serialized pacer (`minIntervalMs` default `1000`, `initialDelayMs` default `0`, `timeoutMs` default `60000`), HTTP status-based 404/429 handling (`parseRetryAfterSeconds` capped at 10s), `unexpected_body` on non-array `200`, `validateSite()` (`live | empty | not_found | dead_board | error`), and header-img logo extraction (ignoring `og:image` banner).
  2. Implemented `normalizeLeverJob(raw, ref, issues?)` mapping `externalId = id`, `legacyKey = "lever:" + id`, deduping by `id`, `department -> team` fallback, `categories.commitment` mapping (`Scholarship`→`Intern`, `"International"`≠`Intern`), shared `parsePlace` (`src/lib/ats/place.ts`), `createdAt` ms→ISO (`sourceUpdatedAt: null`), plain-unit salary (`one-time`→null), raw HTML joining, and stripping `lists`/`opening`/`additional`/`salaryDescription` keys from `raw` metadata.
  3. Added `allocateCompanySlug()` (`backend/src/lib/ats/slug.ts`), shared `selectCompanies()` (`backend/src/core/selectCompanies.ts`) enforcing `--lever-max-boards` (default `600`, oldest `lastCheckedAt` nulls-first, bypassed on `--slugs`), `leverDeadlineMs` (default 11m + `bySource.lever.skippedByDeadline` in `ErrorTracker.ts`), limiter concurrency `1` for Lever, `workerCount` IPC propagation, lazy `'lever'` registration (disabled by default), `npm run seed:lever`, and `BF-024` telemetry mapping in `ReportClassifier.ts`.
- **Implemented in:** `backend/src/lib/ats/LeverClient.ts`, `backend/src/lib/ats/place.ts`, `backend/src/lib/ats/slug.ts`, `backend/src/lib/ats/registry.ts`, `backend/src/core/selectCompanies.ts`, `backend/src/core/Scraper.ts`, `backend/src/core/ClusterScraper.ts`, `backend/src/lib/ErrorTracker.ts`, `backend/src/lib/ReportClassifier.ts`, `backend/src/utils/EnrichCompanies.ts`, `backend/src/utils/SeedLever.ts`, `backend/src/config/LeverBoards.ts`.
- **Regression Invariant:** Lever requests never exceed 1 req/s aggregate; retries also wait on the pacer; `activeIds` passed to `deactivateStaleJobs` are `lever:<uuid>` `legacyKey` values; scraping one source never touches another source's jobs; `DEFAULT_CLIENT_SOURCES` and default `--sources` keep Lever disabled by default; Ashby and Greenhouse suites remain unchanged and green.
- **Guarding tests:** `backend/tests/unit/LeverClient.test.ts`, `backend/tests/unit/AtsRegistry.test.ts`, `backend/tests/integration/LeverCoexistence.test.ts`, `backend/tests/unit/ErrorTrackerV2.test.ts`, `backend/tests/unit/ReportClassifier.test.ts`.

### BF-025: Staged scrape, one source at a time with a single publish (ADR-0022)
- **Symptom / Need:** Lever needs about 50 minutes per pass at <= 1 request/s, while Ashby and Greenhouse need 6-8 minutes each. In one interleaved run Lever was capped (600 boards, 11 minutes) and a slow source delayed the others.
- **Root cause & fix:** Added opt-in `--staged` to `scrape:parallel` (`runStagedScrape` in `ClusterScraper.ts`): each enabled source is a stage run in registry order (`orderStages`: ashby, greenhouse, lever); a stage selects its own boards (`selectCompanies`), shards them, and runs its own workers. The Lever stage always uses 1 worker, sends `leverDeadlineMs` (stage minutes minus 5) in the IPC message and has a worker watchdog of stage minutes plus 5 (`--lever-stage-min`, default 70; `--lever-max-boards=all` removes the cap, staged default 3000). All stages' worker reports are merged once and `finalizeRun` applies the unchanged BF-017 policy: any failed worker means no publish and exit 1; otherwise one publish after the last stage.
- **Implemented in:** `backend/src/core/ClusterScraper.ts` (`runStage`, `StageResult`, `runStagedScrape`, `finalizeRun`, `orderStages`, `parseLeverStageMinutes`), `backend/src/core/selectCompanies.ts` (`all`), `backend/src/core/Scraper.ts` (worker honours `leverDeadlineMs`), `backend/src/lib/ErrorTracker.ts` (`durationMs`, `boardsAvailable`, `boardsCap`, worker `stage`), `backend/src/lib/ReportClassifier.ts` (By Source columns, staged `worker_failed` S1 rule, and consecutive `skippedByDeadline` S2 rule `R-TIME-1`).
- **Regression Invariant:** without `--staged` the run is unchanged (same shards, IPC keys, logs, report). A failed stage never stops later stages; the cache is published at most once, after the last stage; the Lever stage uses 1 worker and never raises the request rate.
- **Guarding tests:** `backend/tests/unit/StagedScrape.test.ts`, `backend/tests/unit/ClusterScraper.test.ts`, `backend/tests/unit/ErrorTrackerV2.test.ts`, `backend/tests/unit/SourceDeactivate.test.ts`.

### BF-026: Job attribute rules extractor and golden set (ADR-0023)
- **Symptom / Need:** Job seekers need reliable structured filtering on minimum required years of experience and security clearance across Ashby, Greenhouse, and Lever boards without title-guessing false positives, company-blurb leaks, age/non-security false positives, or negated-clearance errors.
- **Root cause & fix:** Added additive nullable `Job` columns and indexes (`experienceMinYears`, `clearanceRequired`, `attrsVersion`, `attrsModelVersion`, `attrsDescHash`, `attrsSource`, `attrsConfidence`, `attrsEvidence`), pure rules-first extraction modules under `backend/src/enrichment/` (`types.ts`, `version.ts`, `buckets.ts`, `text.ts`, `rules/{years,clearance,index}.ts`), and a 249-job production-normalized golden set (`tune=148`, `holdout=101`, `clr+=49`, `holdout clr+=22`, `holdout yrs=82`, 242 blindly labelled + 7 named real-data regression cases) in `backend/tests/fixtures/job-attributes/`. Bumped `ATTRS_VERSION` to `2` after real-data hardening: `detectClearance` strips background/criminal/fingerprinting/child-abuse/childcare/customs/regulatory/clearance-sale false friends first, removes bare `poly` (matching only `polygraph` and qualified `ci`/`full-scope`/`lifestyle`/`counter-intelligence poly`, so `"poly-bag"`/`"poly activité"` never match), and keeps strong `(security|government|federal|dod|doe|personnel|active|interim) clearance` / `obtain/eligible ... clearance` / `Secret`/`TS`/`SCI`/`Public Trust`/allied patterns plus weak bare `clearance`; `extractMinYears` scans `descriptionPlain` only for numbers (using `opts.title` strictly for multi-level ambiguity cues like `"all levels"` or `"Senior/Staff"`), supports spelled-out/repeated-`years` ranges (`"Four (4) years to seven (7) years"` → `4`, `"Between four (4) years and seven (7) years"` → `4`), rejects age phrases (`"years of age"`, `"years old"`, `"years or older"`, `"minimum age of N years"`), marks multi-level postings low confidence, and scopes unparsed-years checks per sentence on qualifying sections after stripping rejected rate/duration/age spans so pay-transparency footers (`"per year, depending on experience"`) and blurbs do not falsely escalate empty-evidence rows to `low` confidence.
- **Implemented in:** `backend/prisma/schema.prisma`, `backend/src/enrichment/{types,version,buckets,text}.ts`, `backend/src/enrichment/rules/{years,clearance,index}.ts`, `backend/scripts/BuildJobAttributeFixtures.ts`, `backend/tests/helpers/goldenScore.ts`.
- **Regression Invariant:** rules are pure; `ATTRS_RULES_VERSION = 3` (FP5; `ATTRS_VERSION` alias) triggers re-enrichment of older rows; years P/R >= 0.90 and clearance P/R >= 0.90 on the frozen holdout; every DESIGN §2 / §6.2 and real-data failure mode (poly-bag/poly activité, background/fingerprinting/child-abuse clearances, spelled-out parenthetical ranges, age phrases, multi-level postings, sentence-scoped unparsed-years confidence) has named unit and golden-set cases; `extractMinYears` never reads year numbers from `title`; the API does not expose attribute columns until E4.
- **FP5 note (2026-12-08):** "Bonus points if …" no longer marks a line as pay (`MONEY_LINE_RE` keeps `bonus` as pay except "bonus points/qualifications/skills/if/for"), a bare `REQUIRED` / `Required Skills` style heading opens a required section, and `ATTRS_RULES_VERSION` is 3 (`ATTRS_MODEL_VERSION` stays 2, so stored model answers are kept, BF-032); three `synthetic:fp5-*` tune rows guard it.
- **Guarding tests:** `backend/tests/unit/YearsRulesFp5.test.ts`, `backend/tests/unit/JobAttributesYears.test.ts`, `backend/tests/unit/JobAttributesClearance.test.ts`, `backend/tests/unit/JobAttributesGolden.test.ts`, `backend/tests/unit/JobAttributesBuckets.test.ts`, `backend/tests/unit/JobAttributesText.test.ts`, `backend/tests/unit/JobAttributesNotExposed.test.ts`, `backend/tests/integration/JobAttributesSchema.test.ts`.

### BF-027: Job attribute enrichment pass (ADR-0023)
- **Symptom / Need:** E1 added nullable columns and pure rules, but active jobs had no attribute values populated, and any enrichment pass using Prisma `update`/`updateMany` would bump `@updatedAt` (exposed in list/detail DTOs) or download full `metadata` blobs against Neon's 5 GB/month egress limit.
- **Root cause & fix:** Implemented `npm run enrich:jobs` (`EnrichCli.ts`, `run.ts`, `step.ts`, `rulesStep.ts`, `picker.ts`, `writer.ts`, `report.ts`) and E3 optional Gemini model step (`model/{ModelClient,prompt,validate,GeminiClient,modelStep,ModelEvalCli}.ts`, `containsClearanceKeyword` in `rules/clearance.ts`): `pickJobsForEnrichment` keyset-pages by `id` (batch 500), projects only `descriptionPlain` (or `descriptionHtml` fallback), and evaluates `attrsVersion` / `attrsDescHash IS DISTINCT FROM contentHash` / low-confidence model retry in SQL; `writeAttributes` executes a single parameterized `UPDATE "Job" ... FROM unnest(...)` touching only the 8 attribute columns while guarding `active = true` and `contentHash = v.desc_hash` (refusing stale writes) and resetting `attrsModelVersion = NULL` when `modelTried` is false (and `ATTRS_VERSION` when true); `ModelStep` routes only `confidence === 'low'` rows under `maxCalls` and `deadlineAt` when `GEMINI_ENABLED=true` and `GEMINI_API_KEY` is non-empty, `validateModelAnswer` checks evidence substrings (6–300 chars), integer years `0–30` matching token/word + unit, clearance keywords, and unambiguous rules clearances, and errors degrade cleanly to rules without failing the run; `runEnrichment` enforces `--budget-min` / `--max-jobs` / `--dry-run`, propagates `modelStoppedBy` and token counts, and counts `remaining`; `scrape-daily.yml` adds a post-classify `continue-on-error` step behind `ENRICH_ENABLED` (default off) plus a manual `enrich_backfill` dispatch writing an isolated report (`output/latest-enrich.json`) never read by `report:classify` or the fixer, passing `GEMINI_*` env vars only to the two job-attribute enrichment steps.
- **Implemented in:** `backend/src/enrichment/{step,rulesStep,picker,writer,run,report,EnrichCli}.ts`, `backend/src/enrichment/model/{ModelClient,prompt,validate,GeminiClient,modelStep,ModelEvalCli}.ts`, `backend/src/enrichment/rules/clearance.ts`, `backend/src/lib/ErrorTracker.ts` (`generateRunId` `'enrich'` mode), `backend/package.json`, `.github/workflows/scrape-daily.yml`.
- **Regression Invariant:** raw-SQL writes never touch `updatedAt`, `contentHash`, `lastUpdatedAt`, or `lastUpdatedSource`; no Prisma `update`/`updateMany`/`upsert` on `Job` inside `backend/src/enrichment/`; picker re-picks when `contentHash` changes; stale post-pick writes are skipped; budget/max-jobs stop cleanly with exit 0; enrichment reports never overwrite `latest-error-report.json`; E3: model step only for low confidence, validated answers (evidence substring, years 0–30 with number in evidence, clearance keyword), call cap, deadline, transport errors not marked tried, picker drops model rows once the step is exhausted, key never logged or sent to non-enrichment steps.
- **Guarding tests:** `backend/tests/unit/ModelValidate.test.ts`, `backend/tests/unit/ModelPrompt.test.ts`, `backend/tests/unit/GeminiClient.test.ts`, `backend/tests/unit/ModelStep.test.ts`, `backend/tests/unit/EnrichPass.test.ts`, `backend/tests/unit/ModelEval.test.ts`, `backend/tests/integration/EnrichPass.test.ts`, `scripts/repo-tests/toggles.test.mjs`, `scripts/repo-tests/settings-allowlist.test.mjs`, `scripts/repo-tests/enrichment-raw-sql.test.mjs`.

### BF-028: Experience and clearance API filters, facets, and attribute-aware detail cache (ADR-0023)
- **Symptom / Need:** E1–E3 stored `experienceMinYears` and `clearanceRequired` on `Job`, but nothing exposed them on the REST API, `/v1/facets`, or Redis cache. Naive integration posed three traps: (1) unknown query params collapsed to `jobs?page=1` in `canonicalJobsKey`, risking serving the unfiltered default page from cache; (2) Prisma `{ clearanceRequired: { not: true } }` drops `NULL` unprocessed rows in SQL; (3) enrichment columns sit outside `contentHash` (BF-011), so `Publisher` would leave stale detail bodies in Redis for up to a week after enrichment.
- **Root cause & fix:**
  1. Created shared pure module `backend/src/lib/attrFilters.ts` (`parseExperienceParam`, `parseClearanceParam`, `experienceParamString`, `buildAttributeWhere`, `matchesAttributes`) so DB queries and cache pre-rendering share exact filter semantics (`experience` buckets OR-ed within, AND-ed across; `unspecified` = `attrsVersion IS NOT NULL AND experienceMinYears IS NULL`; `clearance=exclude` = `OR: [{ clearanceRequired: false }, { clearanceRequired: null }]`; invalid values silently dropped).
  2. Added `experience` and `clearance` to `KNOWN_PARAMS`, `parseJobsQuery`, `isCacheableView` (pre-rendering the 5 `experience=<bucket>` views and 2 `clearance` views; multi-bucket/combined queries use DB path), and `parseJobQueryParams`.
  3. Added nullable `experienceMinYears` and `clearanceRequired` (never `attrs*`) to `LIST_SELECT`, `DETAIL_SELECT`, `JobListItemDTO`, `JobDetailDTO`, `toJobListItem`, `toJobDetail`, contract fixtures, and `frontend/src/types/api.ts`; added global `experience` and `clearance` counts to `FacetsResponseDTO` and `computeFacets` (`exclude = totalActive - required`).
  4. Added `backend/src/cache/detailIndex.ts` (`attrsFingerprint` + `detailIndexValue`) and updated `Publisher.ts` to diff/write `contentHash:attrsFingerprint` via an O(1) Map lookup and pre-render the 7 attribute views.
- **Implemented in:** `backend/src/lib/attrFilters.ts`, `backend/src/cache/detailIndex.ts`, `backend/src/api/{types,contract}.ts`, `backend/src/api/db/queries.ts`, `backend/src/lib/cache/keys.ts`, `backend/src/cache/Publisher.ts`, `frontend/src/types/api.ts`, `frontend/src/lib/labels.ts`, `frontend/src/store/slices/filterSlice.ts`, `frontend/src/hooks/useJobFilters.ts`, `frontend/src/store/api/jobsApi.ts`, `frontend/src/components/jobs/JobFiltersBar.tsx`, `frontend/src/components/common/{JobAttributeBadges,quietBadgeSx,SourceBadge}.tsx`, `frontend/src/components/jobs/{JobCard,JobDetailPanel}.tsx`, `backend/tests/fixtures/contract/*`, `frontend/src/test/fixtures/contract/*`.
- **Regression Invariant:** Cache bodies match DB bodies byte-for-byte including `experienceMinYears`, `clearanceRequired`, and `experience`/`clearance` facets (BF-019); `clearance=exclude` keeps unprocessed (`NULL`) jobs; `experience=unspecified` excludes unprocessed (`attrsVersion IS NULL`) jobs; `attrs*` columns never reach public DTOs or fixtures; filtered requests never serve the default cached page; detail shards are rewritten on the next publish when attributes change even if `contentHash` is unchanged; UI keeps URL ↔ state ↔ request synced in canonical order, ignores invalid params, omits empty arrays, displays global facet counts safely when absent, and hides badges when attributes are null/false.
- **Guarding tests:** `backend/tests/unit/AttrFilters.test.ts`, `backend/tests/unit/CacheKeys.test.ts`, `backend/tests/unit/ApiTypes.test.ts`, `backend/tests/unit/ApiServer.test.ts`, `backend/tests/unit/Publisher.test.ts`, `backend/tests/unit/CacheParity.test.ts`, `backend/tests/unit/ReadThrough.test.ts`, `backend/tests/unit/JobAttributesNotExposed.test.ts`, `backend/tests/integration/AttributeFilters.test.ts`, `backend/tests/contract/ContractFixtures.test.ts`, `frontend/src/test/contract.test.ts`, `frontend/src/test/jobAttributes.test.ts`, `frontend/src/test/attributeFilters.test.tsx`, `frontend/src/test/jobAttributeBadges.test.tsx`.

### BF-029: Enrichment evidence lone surrogates (jsonb 22P02)
- **Symptom:** `npm run enrich:jobs` aborted with `invalid input syntax for type json … Unicode low surrogate must follow a high surrogate`; no rows from the batch were written and reruns hit the same row.
- **Root cause & fix:** Evidence snippets are cut at 160 UTF-16 code units (`rules/years.ts`, `rules/clearance.ts`); a cut inside an emoji leaves a lone surrogate, serialized by `JSON.stringify` as `\ud83d`, which Postgres `jsonb` rejects. `writer.ts` `serializeEvidence` removes lone surrogates before serializing (valid pairs preserved), covering rules and model evidence alike.
- **Implemented in:** `backend/src/enrichment/writer.ts`.
- **Regression Invariant:** every `attrsEvidence` string written is well-formed UTF-16; one bad evidence string never fails a batch.
- **Guarding tests:** `backend/tests/unit/EnrichEvidenceSurrogate.test.ts`.

### BF-030: US-eligibility inference, effective country/remote read-path mapping, and unknownCountry facet (ADR-0024)
- **Symptom / Need:** After L3 parser improvements, ~9,320 active listed jobs still had `country = NULL` (mostly bare `Remote`, global/regional labels, or ambiguous city strings) while `isRemote` disagreed with `workplaceType` for Hybrid Ashby rows; meanwhile writing inferred countries back into `Job.country` or mutating `Job.isRemote` would alter `contentHash` and trigger false `detected` freshness updates or break deterministic scraper semantics.
- **Root cause & fix:**
  1. Added nullable `us*` columns (`usEligible`, `usConfidence`, `usSource`, `usEvidence`, `usDescHash`) and `Job_active_usEligible_idx` on `Job` outside `computeJobContentHash`, populated exclusively by `npm run enrich:us` (`backend/src/enrichment/us/`) via raw SQL (`writer.ts`), with `parsePlace` + boilerplate guards in `validate.ts`.
  2. Added shared read-path helpers (`effectiveCountry`, `effectiveIsRemote`, `usCountryWhere`, `isRemoteWhere`, NULL-safe `unknownCountryWhere`) in `backend/src/lib/attrFilters.ts`; selected `usEligible` and `usConfidence` in `LIST_SELECT` / `DETAIL_SELECT` and mapped `country` and `isRemote` identically in `toJobListItem` / `toJobDetail` (`contract.ts`) without adding new job DTO fields.
  3. Updated `queryJobs` (`country=US`, `isRemote=true` via `andConditions`) and `computeFacets` (`queries.ts`) to fold inferred-high rows into the `'US'` bucket while preserving the 20-country cap with `'US'` kept in the top 20 and exposing additive `unknownCountry: number`.
  4. Extended `attrsFingerprint` (`backend/src/cache/detailIndex.ts`) and `Publisher.ts` to append `|c:US` and/or `|r:<0|1>` only when effective values differ from stored ones, keeping unmodified detail hashes byte-identical.
  5. Extended desktop and mobile Country `<Select>` menus in `frontend/src/components/jobs/JobFiltersBar.tsx` with a disabled, informational `"Country not identified: {n}"` entry (`facets?.unknownCountry ?? 0`, hidden when `<= 0` or omitted).
- **Implemented in:** `backend/prisma/schema.prisma`, `backend/src/enrichment/us/{rules,prompt,validate,picker,writer,usModelStep,run,report,UsEnrichCli}.ts`, `backend/src/lib/attrFilters.ts`, `backend/src/api/{types,contract,db/queries}.ts`, `backend/src/cache/{detailIndex,Publisher}.ts`, `frontend/src/types/api.ts`, `frontend/src/components/jobs/JobFiltersBar.tsx`.
- **Regression Invariant:**
  1. Only high-confidence US inference counts (`low`, `worldwide`, and `unclear` never become `'US'`).
  2. An explicit non-null `country` always wins over any `us*` verdict.
  3. `us*` columns are written only by enrichment raw SQL (`backend/src/enrichment/us/writer.ts`), never by the scraper or API.
  4. `toJobListItem` and `toJobDetail` map `country` and `isRemote` through shared helpers `effectiveCountry` and `effectiveIsRemote`; SQL uses `usCountryWhere`, `isRemoteWhere`, and the NULL-safe `unknownCountryWhere`.
  5. Detail fingerprint (`attrsFingerprint`) is unchanged for rows whose effective values equal stored ones (`|c:US` and `|r:<0|1>` suffixes appear only when they differ).
  6. Facets: `US` bucket includes inferred-high rows; 20-country cap is kept with `US` forced into the top 20; `unknownCountry` equals active listed null-country rows that are not inferred-high.
- **Guarding tests:** `backend/tests/integration/UsFilterApi.test.ts`, `backend/tests/unit/CacheParity.test.ts`, `backend/tests/unit/ApiTypes.test.ts`, `backend/tests/unit/ApiServer.test.ts`, `backend/tests/unit/Publisher.test.ts`, `backend/tests/contract/ContractFixtures.test.ts`, `frontend/src/test/contract.test.ts`, `frontend/src/test/countryFacets.test.tsx`, `backend/tests/unit/{UsRules,UsValidate,UsModelStep,UsEnrichPass}.test.ts`, `scripts/repo-tests/enrichment-raw-sql.test.mjs`.


### BF-031: Place-only changes keep lastUpdatedAt; normalizer versions catch up
- **Symptom:** After the L3/L4 parser merges (#69, #72) hundreds of weeks-old Ashby jobs were stamped `lastUpdatedSource = 'detected'` (e.g. ~203 at 2026-12-04 ~09:50Z) and showed as new in "posted within" filters; separately, Greenhouse/Lever rows whose hash did not change at a `_normVersion` bump kept the old version in `metadata`, so rule 6 swallowed their next genuine employer edit.
- **Root cause & fix:** `contentHash` includes the parsed `country`/`region`/`city`, so any parser change looked like a posting change; Ashby has no `_normVersion`. `processCompanyJobs` now keeps the exact hash input on `ProcessedJob.hashInput`; `batchUpsertJobs` selects the stored place and `postalAddress`; `isPlaceOnlyChange` requires the unhashed structured place inputs (Ashby postal address, Greenhouse `metadata.offices`, Lever `metadata.country`, compared via `placeInputsKey`) to be unchanged and re-hashes the new input with the stored place: equal to the stored hash means only our parsing changed; a newer source `updatedAt` still wins, and `resolveLastUpdated` rule 7 keeps the stored dates. `needsExistingRowUpdate` also rewrites rows whose stored `_normVersion` differs (dates kept by rule 4), so versions catch up in one scrape.
- **Implemented in:** `backend/src/core/{ResolveLastUpdated,Scraper}.ts`.
- **Regression Invariant:** a change limited to parsed place fields never moves `lastUpdatedAt`; any other hashed change (description, title, location text, salary) still sets `'detected'`; after a scrape, every scraped row stores the current `_normVersion`.
- **Guarding tests:** `backend/tests/unit/LastUpdated.test.ts` (rule 7, B7), `backend/tests/unit/PlaceOnlyFreshness.test.ts`, `backend/tests/unit/ScraperRunAll.test.ts` (BF-031 scrape run).

### BF-032: Enrichment reuses answers when its input did not change
- **Symptom:** Any `contentHash` change (place parser, salary, apply URL) re-picked jobs for `enrich:jobs` / `enrich:us`; with the model off, the rules-only writer replaced accepted model answers (source `model`, high) by rules `low`/`null`, and with the model on the same postings were paid for again.
- **Root cause & fix:** pickers key on `contentHash`, which covers far more than the text the steps read. New `attrsInputHash` (title + description text) and `usInputHash` (title + location name + workplace type + description text + `US_MODEL_VERSION`) record the input of the stored answer. A picked attribute row whose input and `attrsVersion` are unchanged and that is not due a model retry is carried forward (only `attrsDescHash` moves, `carryAttributes`); a US row with a stored model verdict and unchanged input moves only `usDescHash` (`carryUsEligibility`), rules-decided US rows are recomputed. After the rules step and before the model step, a stored current-version model answer with the same input replaces a `low` rules result (`keepStoredModelAnswers`); a row the current model version tried and rejected keeps its `low` answer and tried marker; neither is sent to the model again, and the writer keeps their `attrsModelVersion`. `ATTRS_VERSION` is split into `ATTRS_RULES_VERSION` and `ATTRS_MODEL_VERSION` so a rules-only change never re-asks the model. Bumping `US_MODEL_VERSION` stops US verdicts from being carried. One-off `enrich:input-hash` fills the hashes for rows the model answered or tried.
- **Implemented in:** `backend/src/enrichment/{version,text,step,picker,writer,run,report,EnrichCli,InputHashCli}.ts`, `backend/src/enrichment/us/{picker,writer,run,report,UsEnrichCli}.ts`, `backend/prisma/schema.prisma`.
- **Regression Invariant:** a stored model answer survives any rules-only run while its title and description are unchanged; a changed description always re-runs the steps; never-tried low rows are still sent to the model; enrichment writes stay raw SQL (BF-027).
- **Guarding tests:** `backend/tests/unit/EnrichInputHash.test.ts`, `backend/tests/integration/EnrichPass.test.ts` (carry writer, backfill), `scripts/repo-tests/enrichment-raw-sql.test.mjs`, `scripts/repo-tests/settings-allowlist.test.mjs`.

### BF-033: Place-only freshness holds for Greenhouse and Lever too (search audit SA-15)
- **Symptom:** a place-parser fix that moved a Greenhouse or Lever job's parsed country (for example "Fremont, CA - US" read as Canada, then fixed) stamped `lastUpdatedSource = 'detected'` and `lastUpdatedAt = now`, so the job showed as "updated" in "Posted or updated" and in `export_jobs.py --include-updated`. BF-031 promised such parser-only changes keep their dates. Ashby rows were not affected.
- **Root cause & fix:** `isPlaceOnlyChange` compares `placeInputsKey(postalAddress, metadata)` before and after. Greenhouse (`GreenhouseClient.ts`) and Lever (`LeverClient.ts`) fill `postalAddress` from our own `resolveJobPlace` output, so the postal moved together with country/region/city and the key never matched. The registry entry gets `postalFromSource` (Ashby `true`, Greenhouse/Lever `false`), and `isPlaceOnlyChange` drops the postal from the key when the job's source sets it to `false`. Greenhouse offices and Lever's explicit country still count as structured inputs.
- **Implemented in:** `backend/src/lib/ats/source.ts` (`AtsSourceInfo.postalFromSource`), `backend/src/core/Scraper.ts` (`isPlaceOnlyChange`).
- **Regression Invariant:** a change of a parser-made postal never blocks a place-only change; an Ashby address change, a Greenhouse office change or a Lever explicit-country change still sets `'detected'`.
- **Guarding tests:** `backend/tests/unit/PlaceOnlyFreshness.test.ts` ("SA-15: Greenhouse/Lever postal is our own parser output…"), `backend/tests/unit/AtsSource.test.ts` (registry shape).

### BF-034: US state codes, US country lists and working-hours notes in the place parser (search audit SA-05)
- **Symptom:**
  - Jobs located "Fremont, CA - US" or "Santa Ana, CA - USA" were stored as Canada. The same happened for DE (Germany), AZ (Azerbaijan), VA (Vatican), GA (Gabon) and others. Such rows never reached the US filter or `enrich:us`.
  - "US/Canada", "US, Canada" and "Remote - US/Canada" were stored as Canada, and "US/UK" as the UK.
  - "Vancouver, BC - CA" was stored as **US** (California).
  - "Canada (US time zones)", "Mexico (US hours)" and "Remote - Brazil (US company)" were stored as **US**.
  - The live audit found 21 rows stored as CA with US text (12 software).
- **Root cause & fix:** three causes in `parsePlace`.
  - **"City, ST - US" was read through the company-suffix split.** The fix: a two-letter region code followed by its own country (`CA - US`, `ON - Canada`, `BC - CA`) resolves to that country and region, and the "Atlanta GA" splitter no longer splits it.
  - **A comma or slash list took its last country.** The fix: `isUsCountryList` makes a list of two or more countries that includes the US resolve to US, matching the US-first rule (ADR-0024; owner, 2026-12-03). It also applies inside a parenthetical.
  - **The US text fallback fired on working-hours notes.** The fix: `WORKING_HOURS_NOTE_RE` strips "(… hours / time zone / company / overlap …)" before parsing, so the named country wins. "Remote (US hours)" alone now stays unresolved, which is safer than a false US.
- **Implemented in:** `backend/src/lib/ats/place.ts`.
- **Review hardening (adversarial review of PR #90):**
  - Stripping a note must not turn "Remote, CO (Colombia hours)" or "Remote, CA (Canadian company)" into a US state. When a stripped note names a non-US country, or the US answer came from a code that is also a country code, the result is unresolved.
  - A country list in parentheses counts only when the text outside names no place: "Hyderabad, India (US/UK)" stays India, and "Remote - LATAM (US/Canada)" stays LATAM.
  - Second review: only a bare work mode ("Remote (US/Canada)") lets a bracketed US list decide. A city the parser cannot place ("Toronto (US/Canada)", "London (US/UK)") gives unresolved, never US.
  - `parsePlace` is now a wrapper (notes, list shortcuts, post-check) around the unchanged core `parsePlaceText`.
- **Regression Invariant:** a region code with its own country suffix keeps that country; a country list that names the US is US unless the text outside it names a place; a working-hours note never makes a place US; every earlier golden row is unchanged.
- **Guarding tests:** `backend/tests/unit/PlaceGolden.test.ts`. There are 39 new rows in groups `sa05-us-forms` and `sa05-not-us`; the 25 `notUs` rows are in the precision gate.
- **Data effect:** `country` is hashed, so the next scrape rewrites only the affected rows. BF-033 keeps their `lastUpdatedAt` for Greenhouse and Lever too. No `_normVersion` bump.

### BF-035: Failed deactivation writes are reported, and a failed quarantine never hides jobs (search audit SA-16, SA-17)
- **Symptom:**
  - SA-17: when the `updateMany` that closes stale jobs failed (for example a Neon connection reset), `deactivateStaleJobs` swallowed the error and returned `0`. The closed jobs stayed listed, the company was marked a fresh success, and the run report said nothing.
  - SA-16: on the 3rd consecutive 404, the quarantine's deactivation error was also swallowed (`.catch(() => {})`), yet the company was set to `NOT_FOUND`. Weekday runs never select `NOT_FOUND` companies, so its jobs stayed active until the Sunday recheck.
- **Root cause & fix (`backend/src/core/Scraper.ts`):**
  - `deactivateStaleJobs` now rejects on a failed write. `runAll()` calls it through `deactivateStaleJobsReported`, which records a `db_error` event (`actionTaken: deactivation_failed`) without incrementing `tracker.dbErrors`. The report shows it and the classifier flags it (R-DB-1, or an infra alert for connection errors), but the exit code, enrichment, export and publish are unchanged. The next successful run closes the jobs.
  - The quarantine deactivates first and sets `NOT_FOUND` (plus the `company_quarantined` event) only when that write succeeded. Otherwise it records `db_error` (`quarantine_deferred`) and leaves the company `ACTIVE` with its strike count saved, so the next run retries.
- **Regression Invariant:** a deactivation write failure is never silent, and a company is never `NOT_FOUND` while its jobs are still active.
- **Guarding tests:** `backend/tests/unit/DeactivationErrors.test.ts`. The SA-17 event test has a control showing the same run deactivates when the write succeeds; the SA-16 test runs a deferred quarantine, then a completed one.

### BF-036: "Company (A–Z)" sorts by company name, not slug (search audit SA-20)
- **Symptom:** sorting by company put Greenhouse companies under G and Lever companies under L, because their slugs start `gh--` and `lv--`. On live page 2 the order was "Generate" (Ashby), then "Lume Deodorant" (`gh--…`), then "3MG Roofing". Greenhouse and Lever are 84.8% of the 1-day US set.
- **Root cause & fix:** `queryJobs` ordered by `companySlug` (`backend/src/api/db/queries.ts`). It now orders by `company.name`, with nameless companies last in both directions, then `companySlug` (keeps one company's jobs together), then `id` (stable paging, BF-020).
- **Regression Invariant:** `sortBy=company` follows the company's display name, and paging never loses or repeats a job.
- **Guarding tests:**
  - `backend/tests/integration/Search.test.ts`, "SA-20" asc and desc on real Postgres. Both failed before the fix; the paging walk is unchanged.
  - `backend/tests/unit/ApiServer.test.ts` pins the Prisma `orderBy`.
- **Effect:** API change, so it is live only after the owner runs **Deploy to Vercel**.

### BF-037: A page past the end moves to the last page (search audit SA-21)
- **Symptom:** a URL with `page=N` past the last page showed "No postings found" next to a non-zero result count, with no pager and no way back. Live, `page=3` of a 2-page search returned 0 rows with a total of 31. Filter changes always reset to page 1, so the trigger is a shared, bookmarked or back/forward URL after the results shrank (for example a `postedWithin=1d` view aging out), or jobs closing between page loads.
- **Root cause & fix:**
  - **Cause:** `BrowsePage` drove the empty state from `jobs.length === 0` and rendered the pager only when there were rows.
  - **Fix:** when the settled response has no rows, a non-zero total and `page > totalPages`, the page calls `updateUrl({ page: totalPages }, { replace: true, preserveJobId: true })`, so a shared job stays selected. The empty state is held back meanwhile.
- **Regression Invariant:** a non-zero total never shows "No postings found". The move replaces history, so Back never returns to the empty page or loops.
- **Not covered:** pages past the API's 5000-page cap (SA-19) return rows, so this change does not touch them; SA-19 is an owner decision.
- **Guarding tests:** `frontend/src/test/pastEndPage.test.tsx`. The move and the Back behaviour tests failed before the fix; the no-match control passes.
- **Effect:** UI change, so it is live only after the owner runs **Deploy to Vercel**.

### BF-038: The jobs cache key is built from the database query's own parse (search audit SA-18)
- **Symptom:** `canonicalJobsKey` normalized the URL differently from `parseJobQueryParams` + `queryJobs`, so two requests needing different rows could share one key. The key is also the `singleFlight` key on every `/v1/jobs` request, with or without Redis. In the audit's end-to-end check, a crafted `?search=react&search=x` in flight handed its search results to a concurrent home-page request with `s-maxage=3600`. The guard found 13 colliding pairs:
  - **Values the database ignores but the key accepted:** `isRemote=1` and `hasSalary=1` (the database reads only `true`); `sortOrder=ASC`; `pageSize=-5` (key 25, database 1).
  - **Values the key trimmed but the database uses verbatim:** `country`, `workplaceType`, `employmentType`, `salaryInterval`, `sortBy`.
  - **`salaryMin=1e5`:** the key read 100000, the database reads 1.
  - **Repeated params:** the key dropped them; the database takes the first value.
- **Root cause & fix:** two parsers.
  - `parseJobsQuery` (`backend/src/lib/cache/keys.ts`) now runs `parseJobQueryParams`, then the rules `queryJobs` uses, moved into `backend/src/api/jobQueryRules.ts`: `effectivePage`, `effectivePageSize`, `effectiveSalaryMin`, `effectiveSortBy`, `effectiveSortOrder` and `isFlagOn`.
  - `queryJobs` and the Server's page number use the same helpers.
  - Numbers and booleans from the Publisher are stringified first, so the write and read paths keep identical keys (BF-019).
- **Behaviour:** the API returns the same results as before; only keys changed.
  - `hasSalary=1` now shares the unfiltered key, because the database never filtered on it.
  - A padded `country` gets its own key and is served from the database.
- **Regression Invariant:** two requests share a jobs key only if they send identical Prisma args.
- **Guarding tests:**
  - `backend/tests/unit/CacheKeyQueryParity.test.ts`: a key-sharing property over 50 raw queries, which failed first with 13 collisions; database-equivalent pairs still share a key; plus the end-to-end home-page check.
  - `CacheKeys.test.ts`: two rows that encoded the collision were corrected.
- **Effect:** API change, so it is live only after the owner runs **Deploy to Vercel**. Prod has no Redis, so no republish is needed.

### BF-039: A long emoji search no longer returns 500 (found by the BF-038 review)
- **Symptom:** a search cut at 100 characters, or a word cut at 50, that split an emoji left a lone UTF-16 high surrogate. `encodeURIComponent` in `canonicalJobsKey` then threw "URI malformed" and `/v1/jobs` answered 500. Examples: `'a'.repeat(49) + '😀'`, or 49 × `'b '` followed by `'x😀'`.
- **Root cause & fix:**
  - **Cause:** `tokenizeSearch` (`backend/src/lib/search.ts`) cut with `String.slice`, which counts UTF-16 units.
  - **Fix:** a `cutAt` helper drops a trailing high surrogate after each cut. Whole emoji are kept.
  - **Same bug, companies search:** `/v1/companies` (`queryCompanies`) cut its search at 100 with `slice`. Postgres rejected the lone surrogate and the request failed with 500, confirmed on a local Postgres. It now uses `cutAt` too.
- **Regression Invariant:** search tokens and `canonicalSearch` are always well-formed UTF-16.
- **Guarding tests:**
  - `backend/tests/unit/SearchTokenize.test.ts`, "BF-039" (3 cases failed first, plus a whole-emoji control).
  - `backend/tests/integration/Search.test.ts`, "BF-039" on real Postgres: `/v1/companies` and `/v1/jobs` answer 200 (the companies case returned 500 first).
- **Effect:** API change, so it is live only after the owner runs **Deploy to Vercel**.

### BF-041: The companies pages handle a page past the end, and a quick pager click is not reset
- **Symptom:**
  - On the companies directory and a company's job list, when results shrank between page loads the user saw an empty page. The directory said "No companies found" next to a count; the company job list showed nothing, and showed no pager when only one page was left. This is the same bug as BF-037 on the jobs page, which the BF-037 review noted.
  - The directory's 300 ms search debounce also ran once on load and reset the page to 1, so a pager click within 300 ms of load was bounced back.
- **Root cause & fix:**
  - **Past the end:** `CompaniesPage.tsx` and `DepartmentGroups.tsx` keep their page in local state. When the settled response has no rows, a non-zero total and `page > totalPages`, they now set the page to `totalPages`, adjusting state during render so it runs once. The empty state waits meanwhile.
  - **Debounce:** the debounce now resets to page 1 only when the trimmed search text actually changed.
- **Regression Invariant:** a non-zero total never shows an empty company list, and a pager click is never undone by the search debounce.
- **Guarding tests:**
  - `frontend/src/test/companiesPastEnd.test.tsx`: the past-end and debounce tests failed before the fix; an empty-search control keeps "No companies found".
  - `frontend/src/test/companyJobsTab.test.tsx` "BF-041": the company job list moves to the last page; this failed without the clamp.
- **Effect:** UI change, so it is live only after the owner runs **Deploy to Vercel**. (BF-040 is reserved by the open PR #96.)

### BF-042: The jobs cache key never throws on a lone surrogate (hardening, found by the BF-038 review)
- **Symptom:** `canonicalJobsKey` used `encodeURIComponent`, which throws "URI malformed" on a lone UTF-16 surrogate in any value (company, country, workplaceType, salaryInterval …). HTTP cannot deliver one today, because Express turns invalid UTF-8 into U+FFFD, so this guards in-process callers and future parsers.
- **Root cause & fix (`backend/src/lib/cache/keys.ts`):**
  - `encodeKeyValue` falls back to encoding a lone surrogate as `%uXXXX`. `encodeURIComponent` never produces that form, so distinct values keep distinct keys (BF-038).
  - `isCacheableView` returns false (DB path) for a value it cannot decode.
  - Well-formed values keep their exact keys.
- **Regression Invariant:** building or classifying a jobs key never throws, and distinct values never share a key.
- **Guarding tests:** `backend/tests/unit/CacheKeyQueryParity.test.ts` "BF-042" (4 cases failed first; well-formed key control).
- **Effect:** API code. Behaviour is unchanged for every real request; it ships with the next **Deploy to Vercel**.

### BF-043: The scrape summary shows real write counts, the active-job alarm works, and no error category is hidden
- **Symptom:** every scrape summary showed "Created / updated / deactivated 0 / 0 / 0" and "DB active jobs 0". The 104 Greenhouse API errors in the 2026-12-09 run appeared only in the By Source table: "Noise" listed `not_found` and `graphql_fallback` only.
- **Root cause:**
  - The report fields `jobsCreated`, `jobsUpdated`, `jobsUnchanged`, `jobsReactivated`, `jobsDeactivated` and `dbActiveJobsAfter` were designed (plan 07) but nothing ever set them.
  - So R-GATE-2 ("DB active jobs down more than 20% against the previous run") could never fire, and in production, with no Redis, the publish sanity gate does not run either. A run that closed most jobs would have passed silently.
  - The gate also treated a measured 0 as "no data".
- **Fix:**
  - `Scraper.batchUpsertJobs` counts created, updated (reactivated) and unchanged jobs once each batch's writes succeed. Stale and quarantine deactivations add the rows actually closed.
  - `ClusterScraper.finalizeRun` counts `active = true` jobs after the workers finish. A failed count leaves the field unset and never changes the outcome.
  - The classifier prints "—" for anything not measured (never jobs collected) and the Δ against the previous run. R-GATE-2 runs whenever the count was measured, including 0.
  - "Noise" lists every other category with a count, with the per-source split for `api_error`.
  - Test double: `$executeRaw` reopens a job only when the SQL sets `"active"`, like Postgres; a lastSeenAt-only touch no longer does.
  - `finalizeRun` counts active jobs per source (one `GROUP BY source`), and history stores `activeBySource`. R-GATE-2 checks each source this run scraped on its own (more than 20% down from at least 100 active jobs) against the latest earlier run that has per-source counts. A source switched off and rolled back in runbook order (variable off, then `deactivate_source`, which skips classify) is not scraped, so it never alarms; a drop in any scraped source does, even when other sources hold steady or right after a manual one-source run. (Rolling back in the other order lets a scheduled run in between scrape the source again and may alarm once: follow the runbook order.)
  - The report fixtures (`clean-run.json`, `actionable.json`) carry no active-job counts, and the gate passes over history entries without per-source counts, so a `fixture_report` run neither trips nor resets it.
  - History written before this fix stores 0 for "never measured"; the summary shows "—" for it, not "+N".
- **Known approximation:** if a batch's fast path inserts new jobs and then its update transaction fails, the per-row retry counts those jobs as unchanged (telemetry only).
- **Not changed:** R-API-1 still measures 5% against all companies attempted, not per source (owner decision: a per-source share would start the fixer more often).
- **Regression Invariant:** the run summary's write counts and active-job count come from the database writes and a count, never from defaults. The drop alarm runs on every measured count.
- **Guarding tests:**
  - `backend/tests/unit/ScrapeWriteCounts.test.ts` (2 cases failed first).
  - `ReportClassifier.test.ts` "BF-043" (4 cases failed first).
  - `ClusterScraper.test.ts` "BF-043" (failed first).
- **Effect:** scraper and report only (no API change). It applies from the next scheduled scrape after merge; the alarm can first fire on the run after that, since it needs a previous measured count.

---

## 📈 Improvement Log & Future Packaging Roadmap

### Completed improvements (referred to as "v1.1.0". `package.json` still reads `1.0.0` and there are no tags)
- **Adaptive concurrency (`src/lib/Concurrency.ts`):** `onRateLimit()` halves concurrency (floor 2) and pauses for 2 s. `onSuccess()` adds 1 back after 25 consecutive successes.
- **Multi-source discovery (`src/discovery/CdxWorker.ts`, `src/utils/Seed.ts`):** CommonCrawl index (`--common-crawl`, first page of `CC-MAIN-2024-51` only), `window.__appData` name/logo enrichment (`--enrich`), a larger slug `BLOCKLIST`, and `seed -- --all` from `extracted-slugs.json` (3,072 slugs).
- **Automated telemetry (`src/lib/ErrorTracker.ts`):** every DB, cluster or CSV scrape writes `output/latest-error-report.json` for the Bug-Fix Agent.
- **Database auditor (`src/utils/Verify.ts`, `635e69d`):** `npm run verify` reports table counts, salary coverage and sample integrity.

### Next phase: turning the toolkit into an application (after stabilization)
Once all company scrapes are stable through the Bug-Fix Agent loop above, there are three ways to package this for end users:

1. **Recommended: React web app (Next.js or Vite + Express/Fastify)**
   - **Why:** It reuses the existing TypeScript code, Prisma schema and Neon PostgreSQL database.
   - **What it adds:** A dashboard to browse and filter about 34k jobs by title, salary, remote status, company and location, plus a "Run Scraper" button with live progress and a `latest-error-report.json` viewer.
2. **Desktop app (Electron or Tauri + React):** wraps the React UI and the Node.js scraper into a standalone macOS (`.dmg`) or Windows (`.exe`) app.
3. **Standalone CLI executable (Node Single Executable Applications / `pkg`):** bundles the CLI into a single `job-scraper` binary that needs no local Node.js install.
