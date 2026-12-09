# Testing Guide & Repository Test Map

> **Purpose:** The comprehensive map and execution guide for the testing pyramid across all monorepo workspaces:
> - Backend Jest Suite: [`backend/docs/testing.md`](../backend/docs/testing.md)
> - Frontend Vitest Suite: [`frontend/docs/testing.md`](../frontend/docs/testing.md)
> - Repo-Level Node 24 Native Test Harness: `scripts/repo-tests/`
> - Regression Invariants & BF Tracking: [`docs/bug-fix-log.md`](./bug-fix-log.md)

---

## 0. Testing Map Across Workspaces

The monorepo enforces verification at three distinct tiers:
1. **Backend (`backend/`):** Jest suites covering scrapers, enrichment rules/pass, clustering, sanitizers, Redis cache, database operations, and Express REST endpoints (`tests/unit/`, `tests/e2e/`, `tests/contract/`, `tests/integration/`). Details in [`backend/docs/testing.md`](../backend/docs/testing.md).
2. **Frontend (`frontend/`):** Vitest suites covering React components, Redux state slices, MSW network mocking, and URL parameter handling. Details in [`frontend/docs/testing.md`](../frontend/docs/testing.md).
3. **Repository Harness (`scripts/repo-tests/`):** Zero-dependency Node 24 native tests (`node --test`) validating root layout invariants, secrets hygiene, CI workflow gate triggers, enrichment raw-SQL invariants (`enrichment-raw-sql.test.mjs`), fixer tool permissions, and file tracking manifests.

The single canonical check command for all workspaces is:
```bash
scripts/check-all.sh --no-install
```

---

## 1. Running the Tests

| Goal | Command |
|---|---|
| Whole suite (unit + e2e) | `npm test` (runs `jest`) |
| Verbose list of test names | `npx jest --verbose` (`npm test -- --verbose` works too) |
| Quiet run (hide the many `console.log` lines from source modules) | `npx jest --silent` |
| One file | `npm --prefix backend test -- backend/tests/unit/Sanitizer.test.ts` |
| One folder | `npm --prefix backend test -- backend/tests/e2e` |
| One test or `describe` (regex on the full name) | `npx jest -t "three-strike NOT_FOUND"` |
| One test inside one file | `npm --prefix backend test -- backend/tests/unit/ScraperCore.test.ts -t "P2002"` |
| Watch mode | `npx jest --watch` |
| Coverage, terminal only | `npx jest --coverage --coverageReporters=text-summary --coverageReporters=text` |
| Coverage including files no test imports | add `--roots='<rootDir>' --collectCoverageFrom='backend/src/**/*.ts' --collectCoverageFrom='backend/scripts/**/*.ts'`. Without `--roots`, `collectCoverageFrom` alone changes nothing: `roots: ['<rootDir>/tests']` keeps unimported `backend/src/` files out of Jest's file map, so the totals stay the same |
| Machine-readable results | `npx jest --json --outputFile=/tmp/jest.json` |

> ⚠️ `--coverage` writes a `coverage/` directory at the repo root, and **`coverage/` is not in `.gitignore`**.
> Delete it after use (`rm -rf coverage`) or pass `--coverageDirectory=<somewhere outside the repo>`, and never commit it.

The mandatory verification gate (`AGENTS.md`) is:

```bash
scripts/check-all.sh --no-install
```

This gate runs `backend check:all` (`build`, `typecheck`, `typecheck:test`, `lint`, `test`, `docs:check`), `frontend check` (`typecheck`, `lint`, `test`, `build`), and all `repo-tests`. A type error in `backend/tests/`, `backend/__mocks__/` or `backend/scripts/` will fail the `typecheck:test` step. To run individual checks:
```bash
npm --prefix backend run typecheck:test
npm --prefix frontend run check
node --test scripts/repo-tests/*.test.mjs
```

### 1.1 Jest / ts-jest configuration (`jest.config.js`)

| Setting | Value | Effect |
|---|---|---|
| `preset` / `transform` | `ts-jest` with an **inline** tsconfig (`es2020`, `commonjs`, `strict`, `esModuleInterop`) | Tests use their own compiler options. The root `tsconfig.json` is **not** used. |
| `isolatedModules` (ts-jest option) | `true` | Fast transpile-only, no type checking. Every run prints a deprecation warning: ts-jest wants this moved into a tsconfig. |
| `testEnvironment` | `node` | No DOM. |
| `roots` / `testMatch` | `<rootDir>/tests`, `**/*.test.ts` | Only `tests/unit/*.test.ts` and `tests/e2e/*.test.ts` run. |
| `clearMocks` | `true` | `mockClear()` runs before every test: call history is reset, but implementations and queued `mock*Once` values are **not** removed (see §7). |
| `moduleNameMapper` | `^@prisma/client$ → <rootDir>/__mocks__/@prisma/client.ts` | Any import of Prisma gets the manual mock, so no Prisma engine or database is needed. |
| `modulePathIgnorePatterns` | `output`, `documentation`, `node_modules` | Keeps generated artifacts out of the module map. |

Versions: `jest@30.5.2` with `ts-jest@29.4.15`. These majors don't match (ts-jest 29 declares a Jest 29 peer
dependency). It works today, but upgrading ts-jest to 30 is the clean fix.

---

## 2. How Mocking Works

No test touches the network, a database, Redis, Google, or a child process. Every boundary is replaced as follows.

### 2.1 Prisma: two layers

1. **Global manual mock** `__mocks__/@prisma/client.ts`, wired up through `moduleNameMapper`. It exports a
   `PrismaClient` class whose instances all share the same singleton delegates:
   - `company`: `findMany`, `createMany`, `deleteMany`, `upsert`, `update`, `count`
   - `job`: `findMany`, `deleteMany`, `updateMany`, `upsert`, `count`, `groupBy` (**no `createMany`**)
   - `department` / `location`: `findMany`, `upsert` (returns `{id:'mock-dept-id'}` / `{id:'mock-loc-id'}`), `count`
   - `$transaction`, `$disconnect`, `$queryRaw`, `$queryRawUnsafe`

   All of these return empty or zero results by default. They are exported as `mockCompany`, `mockJob`,
   `mockDepartment` and `mockLocation`, but **no test imports them**. The suites that rely on this layer only need
   `new PrismaClient()` to succeed when a module is imported: `ClusterScraper.test`, `ScraperCSV.test`,
   `ProcessCdxData.test` (through `CdxWorker`) and `e2e/ScraperPipeline.test`.

2. **Per-file factory override.** Suites that make assertions on DB calls declare their own
   `jest.mock('@prisma/client', () => ({ PrismaClient: jest.fn().mockImplementation(() => ({...})) }))`. This
   replaces the mapped module for that file. They use these files: `CdxWorker`, `DbClean`, `Seed`, `ScraperCore`,
   `Verify`, and `e2e/DiscoveryPipeline`.

   **The pattern is required.** Every source module runs `const prisma = new PrismaClient()` at import time, and
   `jest.mock` is hoisted above the `const mockX = jest.fn()` declarations. Each delegate is therefore written as a
   lazy forwarder, `findMany: (...args) => mockFindMany(...args)`, so the `mockX` variable is read when the delegate
   is called, not when the factory runs. Referencing `mockFindMany` directly inside the factory would capture
   `undefined`.

   Delegates a factory leaves out are `undefined` on purpose. `Scraper.ts` feature-detects with
   `typeof (prisma.job as any)?.findMany === 'function'`. Because `ScraperCore.test`'s factory defines no
   `job.findMany`, `job.createMany`, `job.updateMany`, `department.findMany` or `location.findMany`, these code paths
   are switched off in that suite: the BF-010 bulk `createMany` fast path, `deactivateStaleJobs()`, and cache
   pre-warming.

### 2.2 Other dependencies

| Dependency | How it is mocked | Where |
|---|---|---|
| `axios` | `jest.mock('axios')` automock with `mockedAxios = axios as jest.Mocked<typeof axios>`. Tests queue `get`/`post` results with `mockResolvedValueOnce` / `mockRejectedValueOnce` and set `isAxiosError.mockReturnValueOnce(true)` for HTTP-status errors. An un-stubbed `axios.post` returns `undefined`, which `fetchFromAshbyGraphQL()` treats as "board doesn't exist". | AshbyClient, CdxWorker, ScraperCSV, ScraperCore, e2e/ScraperPipeline |
| Redis (`src/lib/Redis.ts`) | `jest.mock('../../src/lib/Redis', () => ({ redis: { status:'ready', connect, get, pipeline: () => ({ set, exec }), quit } }))`. The real ioredis client is never built. Tests flip `(scraper as any).isRedisConnected` directly instead of calling `initRedis()`. | ScraperCore only |
| `fs` | `jest.mock('fs')` full automock (`existsSync`, `readFileSync`, `createReadStream`, `writeFileSync` return `undefined` unless stubbed), **or** a partial mock `{ ...jest.requireActual('fs'), writeFileSync: jest.fn() }`, so `extracted-slugs.json` is never written. `ErrorTracker.test` uses the **real** `fs` with a `fs.mkdtempSync(os.tmpdir())` directory that it removes in `finally`. | GoogleDrive, ProcessCdxData (full); e2e/DiscoveryPipeline (partial); ErrorTracker (real fs + temp dir) |
| `googleapis` | Factory mock: `google.auth.JWT` (with `authorize`), `google.auth.OAuth2` (with `setCredentials`, `generateAuthUrl`, `getToken`, `refreshAccessToken`), and `google.drive()` returning `files.create` / `files.list` stubs. | GoogleDrive only. **`ScraperCSV.test` and `e2e/ScraperPipeline.test` load the real `googleapis`** through `ScraperCSV → GoogleDriveOAuth`. That accounts for most of their ~1 s file time, though it makes no network calls. |
| `child_process` | **Not mocked, and never exercised.** `ClusterScraper.test` imports only the pure helpers (`resolveWorkerCount`, `partitionSlugs`). `runWorkerShard()` / `fork()` and the `--ipc-worker` branch of `Scraper.ts` have no tests. | — |
| `../../src/config/Companies` | Factory mock that replaces `TARGET_COMPANIES` with a 3–4 slug list. | Seed, e2e/DiscoveryPipeline |
| `process.argv` | Overwritten per test and restored in `afterAll` (`DbClean` reads `--execute` at call time). | DbClean |
| `console` | `jest.spyOn(console, 'log' / 'warn' / 'error').mockImplementation(() => {})`. Used in Verify and in the BF-004 test in ScraperCore, which also asserts that `warn` and `error` were called. | Verify, ScraperCore |
| Timers / randomness | **Real** `setTimeout` and `Math.random`. Retry tests pass `baseDelayMs: 1`, so they wait about 1–100 ms of jitter. | AshbyClient, Concurrency |

### 2.3 Fixtures (`tests/fixtures/`)

| File | Contents | Used by |
|---|---|---|
| `ashby-sample.json` | A Posting-API-shaped board (`apiVersion:"1"`, `jobs[2]`) for `1password`. One job has `compensation.summaryComponents` (Salary, USD 180,000–240,000) and one is a Remote job with no compensation. | **No test** |
| `cdx-sample.json` | A Wayback CDX `fl=original` array: header row, root URL, `1password` (root + job path), `abridge`, `multiverse`, and junk (`login`, `careers`, `123456`, `.well-known/security.txt`, `100vh`, `a`, a 40-char hex id). | **No test** |
| `job-attributes/{jobs,labels}.json` | 249 multi-ATS postings (`tune=148`, `holdout=101`: 242 live postings via `scripts/BuildJobAttributeFixtures.ts` + 7 named real-data regression postings) labelled per DESIGN §6.2. | `unit/JobAttributesGolden.test.ts` |
| `job-attributes/model-step.json` | 3 hand-written fixture postings (`low-a`, `low-b`, `high-c`) for model step routing and answer replacement. | `unit/ModelStep.test.ts` |

Both fixtures are orphaned. Every test builds its payload inline. They are good candidates for future
`fetchAshbyBoardWithFallback` / `processRawCDXData` tests (load them with `require('../fixtures/…json')`).

---

## 3. Test File → Module → Behaviours Covered

Each `describe ▸ it` group is summarised in the "Behaviours" column. The count in brackets is the number of tests.

| Test file | Module(s) under test | Behaviours covered | Notable mocks |
|---|---|---|---|
| `unit/AshbyClient.test.ts` [9] | `src/lib/AshbyClient.ts` | **extractSalary** [4]: `summaryComponents` Salary row (ignores null-valued `EquityCashValue`); `compensationTiers[].components` fallback (GBP); legacy `compensationTier`; no compensation → `{}`. **isRetryableError** [2]: 429/503/`ECONNABORTED`/`ETIMEDOUT` → true; 404 and plain `Error` → false. **fetchFromAshbyGraphQL** [1]: maps `jobPostings` + `teams` to `AshbyJob` (team name becomes department, `isRemote` from `workplaceType`, canonical apply URL). **fetchAshbyBoardWithFallback** [2]: REST 404 → GraphQL recovery (`source:'graphql'`, `notFound:false`); REST 429 → retry → REST success (`axios.get` called twice). | `axios` automock |
| `unit/CdxWorker.test.ts` [7] | `src/discovery/CdxWorker.ts` | **isValidSlug** [5]: accepts real slugs; length bounds 2–50; regex rejects leading/trailing/double dash, `_`, `.`, spaces, uppercase, `@`; rejects the original 23 blocklist words; rejects pure numerics (`123-abc` allowed). **runDiscovery** [2]: CDX rows → dedup → filter `login` and numerics → exactly 2 `company.upsert({where,update:{},create})` calls; CDX network error resolves without upserting. | `axios`, Prisma factory (`company.upsert`) |
| `unit/ClusterScraper.test.ts` [4] | `src/core/ClusterScraper.ts`, `ErrorTracker.mergeReports` | **resolveWorkerCount** [2]: `--workers=N`, capped at the company count; default of 4 on 8 CPUs and 2 on 2 CPUs. **partitionSlugs** [1]: 7 slugs over 3 shards in round-robin order. **ErrorTracker.mergeReports** [1]: sums every summary counter across 2 worker reports and concatenates events. | Global Prisma mock (import only) |
| `unit/Concurrency.test.ts` [7] | `src/lib/Concurrency.ts` | **createLimiter** [3]: never more than N in flight and reaches exactly N (10 tasks × 30 ms, limit 3); a rejected task doesn't block later ones; `onRateLimit(0)` halves concurrency (10→5→2, floor `minConcurrency`), and `recoveryThreshold` successes add +1. **chunk** [4]: uneven split, exact split, empty array, size larger than the array. | none (real timers) |
| `unit/DbClean.test.ts` [3] | `src/database/DbClean.ts` | Dry run (no `--execute`) lists invalid slugs and deletes nothing; `--execute` deletes `job.deleteMany` **before** `company.deleteMany` with the right `in:` lists; all-valid DB → no deletes. `$disconnect` always called. | Prisma factory, `process.argv` |
| `unit/ErrorTracker.test.ts` [2] | `src/lib/ErrorTracker.ts` | `recordValidationIssues` increments `jobsFilteredOut`/`jobsSanitized` by `action` and records one event per issue, plus `recordEvent`, giving 3 events; `buildReport` schema `1.0`. `saveReport(tmpDir)` returns the path of `latest-error-report.json`, and the JSON on disk round-trips. *(The title says "and dated report", but the dated `error-report_YYYY-MM-DD.json` is never asserted.)* | real `fs` + temp dir |
| `unit/GenerateReadme.test.ts` [6] | `scripts/generate-readme.ts` | **parseCSV** [3]: plain rows; commas inside quoted fields; blank lines skipped. **generateMarkdownTable** [3]: header, total count, row format, `[Apply →](link)`; truncation (company/location 20→17+`...`, title 40→37+`...`, department 15→12+`...`); `""` unescaping plus `\|` escaping in cells (BF-007). | none |
| `unit/GoogleDrive.test.ts` [5] | `src/lib/GoogleDriveOAuth.ts`, `src/lib/GoogleDriveUserOAuth.ts` | **Service account** [3]: missing `apikeys/google-credentials.json` → `null`, no upload; upload returns `webViewLink`, `parents:[folderId]`, `supportsAllDrives:true`; "storage quota" error → `null`. **User OAuth** [2]: missing `oauth-credentials.json` → `null`; valid creds + unexpired token → upload returns the link. | `fs` automock, `googleapis` factory |
| `unit/ProcessCdxData.test.ts` [2] | `src/utils/ProcessCdxData.ts` | Filters header, root, `.well-known`, `$`/`%` prefixes, `*`, numbers, UUIDs, ≥20-char hex, CSS units (`100vw`, `750ms`), 1-char slugs, and blocklisted words. Result is sorted and deduped, and `writeFileSync('extracted-slugs.json', …)` is asserted. Also checks URI decoding and quote stripping (`%22acme-corp%22`, `'linear'`). | `fs` automock (global Prisma via CdxWorker import) |
| `unit/Sanitizer.test.ts` [8] | `src/lib/Sanitizer.ts` | **sanitizeText**: `\u0000`/control chars → space, HTML entities decoded, whitespace collapsed, `null` → `''`. **sanitizeJobDescriptionHtml**: strips `<script>`, `<style>`, `<iframe>`, `onclick=`, `javascript:` hrefs, null bytes; base64 ≥1 KB → `data:removed;base64,`. **sanitizeJobDescriptionPlain**: falls back to tag-stripped HTML. **sanitizeJobUrl** [2]: valid https kept; relative path resolved against `jobs.ashbyhq.com`; `javascript:`, malformed and empty input → canonical URL plus 3 `onIssue` callbacks. **sanitizePublishedDate**: ISO → `YYYY-MM-DD`; garbage/null → `undefined`. **sanitizeJsonMetadata**: recursive null-byte strip, nested `descriptionHtml` sanitised, empty `descriptionPlain` rebuilt from the HTML. **sanitizeJobBatch / validateAndSanitizeJob**: filters `null`, `'undefined'` id, id with spaces, blank title, duplicate id (5 `filtered`), and sanitises the survivor's title, department and both URLs (2 `sanitized`). | none |
| `unit/ScraperCSV.test.ts` [8] | `src/core/ScraperCSV.ts` | **escapeCSV** [5]: plain; commas; `"` doubling; `\n`; combined. **formatCSVRow** [1]: 6-column escaped line. **fetchJobsForCompany** [2]: REST jobs → `JobRecord` (canonical link, date trimmed, null fields → `''`); network error → `[]`. *(Title says "404, 500, network", but only a generic `Error` is tested. No `tracker` argument is ever passed.)* | `axios` (global Prisma, real `googleapis`) |
| `unit/ScraperCore.test.ts` [12] | `src/core/Scraper.ts` (`AshbyScraper`) | **fetchJobs** [2]: REST 404 + GraphQL miss → `company.update({status:'NOT_FOUND'})` (strike threshold 1); generic error → `[]` with status untouched. **getOrCreateDepartment/Location** [3]: second call served from memory cache; empty name → `null`, no query; `upsert` throws a P2002-style error → `findUnique` fallback id returned. **generateHash** [1]: deterministic 32-char MD5. **filterChangedJobs** [3]: cached hash equal → skipped; different → kept; Redis disabled → everything kept and `redis.get` never called. **batchUpsertJobs** [2]: 150 jobs → 2 `$transaction` calls + 2 Redis pipelines; `$transaction` throws → per-job fallback, 4 `job.upsert` calls (2 while building the batch + 2 retries), one failing job logged via `console.error` (BF-004). **recordNotFoundStrike** [1]: strikes 1–2 → `false` and no update; strike 3 → `true` + `NOT_FOUND`. | `axios`, Prisma factory (no `job.findMany/createMany/updateMany`), Redis factory, console spies |
| `unit/Seed.test.ts` [2] | `src/utils/Seed.ts` | Memory diff: `findMany({select:{slug:true}})`, then **one** `createMany({data:[new…], skipDuplicates:true})` with `status:'ACTIVE'`; nothing new → `createMany` not called. | Prisma factory, `Companies` mock |
| `unit/Verify.test.ts` [1] | `src/utils/Verify.ts` | `verifyDatabase()` maps the 9 parallel `count()` calls to the report fields (relies on `Promise.all` order: company ×3, job ×4, dept, loc); one clean sample job → `emptyTitles = invalidApplyUrls = nullByteMetadataIssues = 0`. | Prisma factory, `console.log` spy |
| `e2e/DiscoveryPipeline.test.ts` [1] | `ProcessCdxData` → `Seed` → `DbClean` | See §4.1. | Prisma factory, `Companies` mock, partial `fs` |
| `e2e/ScraperPipeline.test.ts` [2] | `ScraperCSV` → `generate-readme`; `AshbyClient` + `Sanitizer` + `ErrorTracker` | See §4.2. | `axios` (global Prisma) |
| `unit/JobAttributesBuckets.test.ts` [16] | `src/enrichment/{buckets,version}.ts` | Ordered `EXPERIENCE_BUCKETS`, URL safety, `bucketRange`, `bucketOf`, `0..30` exhaustiveness, `ATTRS_VERSION === 3` (rules version, FP5). | none |
| `unit/JobAttributesText.test.ts` [5] | `src/enrichment/text.ts` | `getDescriptionText` plain/HTML fallback and `hashDescription` SHA-256 whitespace normalization. | none |
| `unit/JobAttributesYears.test.ts` [44] | `src/enrichment/rules/years.ts` | 43-row regression table (spelled-out/parenthetical/repeated-`years` ranges, number words, age exclusions, blurbs, money, preferred, degree paths, multi-level low confidence, sentence-scoped unparsed-years check, >30) and original-line en-dash evidence invariant. | none |
| `unit/JobAttributesClearance.test.ts` [56] | `src/enrichment/rules/clearance.ts` | 54-row US/agency/obtain/qualified-poly/non-US/negation/false-friend (`poly-bag`, `poly activité`, `background check clearance`, `fingerprinting clearance`, `child abuse register clearance`, `regulatory clearance`, `clearance sale`)/ITAR table, sentence evidence invariant, and frozen stateless lexicon exports. | none |
| `unit/JobAttributesGolden.test.ts` [26] | `src/enrichment/rules/index.ts`, `tests/helpers/goldenScore.ts` | Combiner unit cases (incl. empty description), `scoreYears` FP+FN rule, 249-job golden-set integrity invariants (`<= 15%` board cap), 8 real-data regression checks, and >= 0.90 P/R / >= 0.95 high-confidence / <= 35% low-share gates. | fixture JSONs (`fs.readFileSync`) |
| `unit/JobAttributesNotExposed.test.ts` [3] | `src/api/contract.ts`, `src/cache/Publisher.ts`, `backend/prisma/schema.prisma` | Temporary E1 guard confirming enrichment columns are absent from API/cache contracts and `computeJobContentHash` until E4. | none |
| `integration/JobAttributesSchema.test.ts` [6] | `backend/prisma/schema.prisma`, `tests/integration/fixtures/schema.pre-e1.prisma` | Real-Postgres additive `db push --skip-generate`, data preservation, idempotency, all 8 nullable columns, and 3 enrichment indexes. | real PostgreSQL (`TEST_DATABASE_URL`) |
| `unit/EnrichPass.test.ts` [30] | `src/enrichment/{step,rulesStep,run,report,EnrichCli}.ts`, `src/lib/ErrorTracker.ts` | Default step registry order/dropping (`GEMINI_ENABLED` + `GEMINI_API_KEY`), rules step counts, keyset `afterId` pagination, budget/max-jobs stops, dry run, `modelTried` / `attrsModelVersion` propagation, exhausted-model picker cutoff & `remaining` counts, model error resilience, token/stop reason counters, CLI flag parsing/validation, isolated `latest-enrich.json` report writing, `generateRunId('enrich')`, and Markdown summary formatting. | fake pick/write/count/clock, mocked `ModelClient`, `os.tmpdir()` |
| `unit/ModelValidate.test.ts` [10] | `src/enrichment/model/{ModelClient,validate}.ts`, `src/enrichment/rules/clearance.ts` | `validateModelAnswer` evidence normalization/bounds, year tokens/words (`0–30`), `containsClearanceKeyword` (false-friend stripping without negation), unambiguous rules clearance override rejection, and `ModelCallError` `fatal`/`responded`/redaction contracts. | none |
| `unit/ModelPrompt.test.ts` [4] | `src/enrichment/model/prompt.ts` | Requirement-first line trimming within 6,000 chars preserving original order, unchanged short text, fenced user prompt formatting, and 4-field `MODEL_RESPONSE_SCHEMA` structure. | none |
| `unit/GeminiClient.test.ts` [9] | `src/enrichment/model/GeminiClient.ts` | Structured-output REST payload (`x-goog-api-key`, `minimal` thinking gating per model), retries on `408`/`429`/`5xx`/timeout with `onRateLimit`, non-retryable `402` fatal error, `bad_json`/`blocked` parsing, token usage counters, and API key non-leakage in thrown errors. | `axios` automock |
| `unit/ModelStep.test.ts` [11] | `src/enrichment/model/modelStep.ts` | Low-confidence routing only, `maxCalls` (`0` and N) & `deadlineAt` stops, cold-start fatal probe (`402`), transport vs 200 `modelTried` semantics, answer validation acceptance/rejection, and `buildModelStep` flag+key gating without leaking keys. | mocked `ModelClient`, `model-step.json` fixture |
| `unit/ModelEval.test.ts` [3] | `src/enrichment/model/ModelEvalCli.ts` | Missing `GEMINI_API_KEY` refusal without network call, golden-set P/R + token/cost summary with injected client, `--all-jobs` and invalid flag handling. | `axios` automock, injected `ModelClient` |
| `integration/EnrichPass.test.ts` [17] | `src/enrichment/{picker,writer,run}.ts`, `tests/integration/enrichSeed.ts` | Real-Postgres picker SQL criteria & keyset pagination, single-key description projection & HTML fallback, SQL `contentHash` re-pick, raw `UPDATE … FROM unnest` leaving `updatedAt`/`contentHash`/`lastUpdatedAt` untouched, stale `contentHash`/inactive skips, `attrsModelVersion` set/reset, 500-row batch, idempotent `runEnrichment`, budget stop, dry run, and `remaining` count parity. | real PostgreSQL (`TEST_DATABASE_URL`, `schema=enrich_pass`) |
| `repo-tests/enrichment-raw-sql.test.mjs` [1] | `backend/src/enrichment/**` | Static check asserting no enrichment file calls `job.update`/`updateMany`/`upsert` and `writer.ts` uses `$executeRaw` + `FROM unnest(`. | real `fs` |

### 3.1 Full test name inventory (79)

<details><summary>Expand: every <code>describe ▸ it</code> as Jest reports it</summary>

- **AshbyClient Unit Tests**
  - extractSalary ▸ should extract salary from Ashby summaryComponents · should fall back to compensationTiers components when summaryComponents is missing · should support legacy compensationTier shape · should return empty object when no compensation is present
  - isRetryableError ▸ should return true for 429 and 5xx HTTP status codes and timeout codes · should return false for 404 or generic errors
  - fetchFromAshbyGraphQL ▸ should map GraphQL jobPostings and teams into AshbyJob objects
  - fetchAshbyBoardWithFallback ▸ should recover jobs via GraphQL when Posting API returns 404 (e.g. go-augment) · should retry on HTTP 429 and succeed on subsequent attempt
- **CdxWorker**
  - isValidSlug ▸ should accept valid company slugs · should reject slugs that are too short or too long · should reject slugs violating regex pattern · should reject blocklisted keywords · should reject purely numeric strings
  - runDiscovery ▸ should fetch CDX URLs, extract valid slugs, and upsert each slug into Prisma · should handle CDX API network failures gracefully without crashing
- **ClusterScraper Unit Tests**
  - resolveWorkerCount ▸ should parse --workers=N flag and cap at total company count · should default to min(4, cpuCount) when no --workers flag is passed *(title is inaccurate: the code is `min(4, max(2, cpuCount))`, see §7)*
  - partitionSlugs ▸ should distribute slugs evenly across shards using round-robin partitioning
  - ErrorTracker.mergeReports ▸ should aggregate metrics and events across multiple OS worker reports
- **Concurrency Utilities**
  - createLimiter ▸ should limit maximum concurrent executions to the specified limit · should propagate errors from tasks and continue processing subsequent tasks · should dynamically throttle concurrency on rate limit and recover after consecutive successes
  - chunk ▸ should split an array into chunks of the specified size · should handle exact division · should return an empty array when given an empty array · should return a single chunk when size is greater than array length
- **DbClean Unit Tests** ▸ should identify invalid slugs in dry-run mode without deleting any records · should delete dependent jobs first, then delete companies when --execute is passed · should do nothing if all companies have valid slugs
- **ErrorTracker Unit Tests** ▸ should record validation issues, fallback events, and counters into a structured report · should write latest-error-report.json and dated report to disk
- **GenerateReadme Unit Tests**
  - parseCSV ▸ should parse standard CSV content into structured JobRow objects · should correctly handle commas inside quoted field values · should ignore empty lines in CSV
  - generateMarkdownTable ▸ should generate markdown table with total count and apply links · should truncate fields exceeding column character limits · should unescape doubled quotes in CSV and escape pipe characters in Markdown cells
- **GoogleDrive Upload Helpers**
  - GoogleDriveOAuth (Service Account JWT) ▸ should return null with helpful setup instructions if credentials file is missing · should upload CSV and return webViewLink when credentials are present · should handle storage quota error and return null
  - GoogleDriveUserOAuth (User OAuth Consent Flow) ▸ should return null if oauth-credentials.json is missing · should upload file and return link when credentials and token exist
- **ProcessCdxData** ▸ should filter out system paths, wildcards, numbers, UUIDs, hex strings, and CSS units · should decode URI components and strip quotes from slugs
- **Sanitizer & Validator Unit Tests**
  - sanitizeText ▸ should strip null bytes, control chars, decode HTML entities, and collapse whitespace
  - sanitizeJobDescriptionHtml ▸ should strip script, style, iframe tags, inline event handlers, null bytes, and huge base64 strings
  - sanitizeJobDescriptionPlain ▸ should fallback to stripping HTML when plain text is missing and remove null bytes
  - sanitizeJobUrl ▸ should keep valid https URLs and resolve relative paths against jobs.ashbyhq.com · should fallback to canonical Ashby URL and record issue when URL is missing, unsafe, or malformed
  - sanitizePublishedDate ▸ should extract valid YYYY-MM-DD and reject invalid dates
  - sanitizeJsonMetadata ▸ should recursively strip null bytes and sanitize nested descriptionHtml/descriptionPlain
  - validateAndSanitizeJob & sanitizeJobBatch ▸ should filter out malformed jobs (missing id/title, placeholder id, duplicates) and sanitize valid ones
- **ScraperCSV Unit Tests**
  - escapeCSV ▸ should return unquoted string when no special characters exist · should quote values containing commas · should escape double quotes by doubling them and wrapping in quotes · should quote values containing newlines · should handle combination of commas, quotes, and newlines
  - formatCSVRow ▸ should format a JobRecord into an escaped 6-column CSV line
  - fetchJobsForCompany ▸ should fetch jobs from Ashby API and map to JobRecord format · should return empty array when Ashby API request fails (404, 500, network)
- **AshbyScraper Unit Tests**
  - fetchJobs error handling ▸ should mark company status as NOT_FOUND when Ashby returns HTTP 404 · should return empty jobs array on general network failure without altering company status
  - getOrCreateDepartment and getOrCreateLocation in-memory caching ▸ should query Prisma on first department lookup, then hit memory cache on second · should return null if department or location name is empty or undefined · should recover from cross-process P2002 unique constraint race via findUnique fallback
  - generateHash ▸ should generate consistent md5 hash for identical job payloads
  - filterChangedJobs ▸ should skip job when hash matches Redis cache · should include job when hash differs from Redis cache · should retain all jobs when Redis is disabled
  - batchUpsertJobs ▸ should batch database transactions into chunks of BATCH_SIZE (100) and update Redis pipeline · should fall back to per-job upserts and isolate failing job when a batch transaction throws
  - three-strike NOT_FOUND quarantine ▸ should only mark company NOT_FOUND on the 3rd strike when maxStrikes is 3
- **Seed Unit Tests** ▸ should find existing companies, diff in memory, and insert only new companies · should skip createMany if all target companies already exist in the database
- **Verify Database Auditor Unit Tests** ▸ should return accurate table counts and 0 integrity issues for clean jobs
- **E2E: Discovery to Seeding & Clean Pipeline** ▸ should run end-to-end: parse CDX data -> seed new companies -> verify clean database state
- **E2E: Scraper to CSV to Markdown Pipeline** ▸ should execute end-to-end flow: fetch from Ashby -> format CSV -> parse CSV -> render JOBS.md table · should execute E2E fallback, data sanitization, and ErrorTracker telemetry for bug-fix agent

</details>

---

## 4. End-to-End Flows

The "E2E" suites are **in-process integration tests**. They chain real module functions together, but all I/O is
mocked. They never spawn the CLI entry points (`require.main === module` blocks), so `scrapeToCSV()`,
`AshbyScraper.runAll()`, `runClusterScrape()` and `main()` in `generate-readme.ts` are not run by any test.

### 4.1 `tests/e2e/DiscoveryPipeline.test.ts`: Discovery → Seed → Clean

1. **CDX parsing.** `processRawCDXData()` is given 6 rows (header, `1password`, `deel`, `multiverse`, `login`,
   `123456`) and returns `['1password','deel','multiverse']`, sorted. `fs.writeFileSync` is a partial mock, so
   `extracted-slugs.json` is never written.
2. **Seeding (memory diff).** `company.findMany` returns `[{slug:'deel'}]`. `seed()` (with `TARGET_COMPANIES`
   mocked to `['deel','1password','multiverse']`) calls `createMany` once with `1password` and `multiverse`,
   `status:'ACTIVE'` and `skipDuplicates:true`.
3. **Cleanup verification.** `company.findMany` returns the 3 seeded rows. `cleanDatabase()` runs in dry-run mode
   (the test doesn't set `--execute`), finds no invalid slugs, and asserts that neither `job.deleteMany` nor
   `company.deleteMany` was called.

> ⚠️ **The steps don't actually hand data to each other.** The slugs from step 1 are never passed to `seed()`.
> `seed()` reads the mocked `TARGET_COMPANIES` (or `extracted-slugs.json` only with `useExtractedSlugs:true`, which the
> test doesn't use). Step 3 uses a hand-written `findMany` result instead of the step-2 `createMany` payload. The
> chain looks connected only because the fixtures share the same three slugs. Step 3 also cannot fail on deletes,
> because dry-run never deletes.

### 4.2 `tests/e2e/ScraperPipeline.test.ts`: Scrape → CSV → JOBS.md, plus the fallback/telemetry path

**Test 1: CSV/Markdown pipeline (REST path)**
1. `axios.get` (Posting API) returns 2 jobs for `1password`.
2. `fetchJobsForCompany('1password')` → `fetchAshbyBoardWithFallback` → `sanitizeJobBatch` → 2 `JobRecord`s
   (canonical link, `publishedAt` trimmed to `YYYY-MM-DD`).
3. The test builds CSV text itself from a hard-coded header plus `formatCSVRow`. `scrapeToCSV()`'s streaming writer
   is **not** used. It asserts quoting of `"Toronto, ON"` and `"Senior Frontend Developer, Core Web"`.
4. `parseCSV()` round-trips the 2 titles.
5. `generateMarkdownTable()` produces the header, `**Total Jobs: 2**`, and two rows, with `Frontend Engineering`
   truncated to `Frontend Eng...`.

**Test 2: GraphQL fallback + sanitisation + telemetry (BF-001 / BF-002 / BF-009 shape)**
1. `axios.get` rejects with `{response:{status:404}}` and `isAxiosError → true`, so REST fails with no retry.
2. `axios.post` (GraphQL `ApiJobBoardWithTeams`) returns team `Core &amp; Platform` and 2 postings: `id:'undefined'`
   (corrupt) and `aug-101`, whose title contains `|` and `\u0000`.
3. `fetchAshbyBoardWithFallback('go-augment', {includeCompensation:true})` returns `source:'graphql'` and 1 job. The
   corrupt id is filtered, the title becomes `AI Engineer | Agents` (null byte stripped), and the department becomes
   `Core & Platform` (entity decoded).
4. The **test itself** increments `tracker.graphqlFallbacksUsed` and calls `recordEvent`, then asserts the report.
   This shows the shape `ErrorTracker` expects. It does **not** prove that `Scraper.ts` or `ScraperCSV.ts` forward the
   event, because their wiring isn't run.

---

## 5. Coverage Map

Measured with
`npx jest --coverage --coverageReporters=text-summary --coverageReporters=text` (re-run 2026-10-22; adding
`--collectCoverageFrom` without `--roots` gives identical numbers, see §1). Only files imported by some test appear.

**Totals (instrumented files): Statements 61.24 % (779/1272) · Branches 54.74 % (369/674) · Functions 56.49 % (87/154) · Lines 61.97 % (740/1194).**

| File | % Stmts | % Branch | % Funcs | % Lines | Uncovered lines |
|---|---:|---:|---:|---:|---|
| `src/lib/Sanitizer.ts` | 90.83 | 80.55 | 92.30 | 93.69 | 142-143, 177, 185, 206, 319-326 |
| `src/database/DbClean.ts` | 91.89 | 75.00 | 100 | 93.75 | 70, 77 |
| `src/utils/ProcessCdxData.ts` | 88.40 | 87.50 | 100 | 89.06 | 120-127 |
| `src/lib/AshbyClient.ts` | 84.26 | 73.26 | 88.88 | 86.74 | 217, 227-251 |
| `src/utils/Verify.ts` | 83.72 | 65.21 | 33.33 | 90.00 | 133-138 |
| `src/lib/Concurrency.ts` | 81.66 | 63.63 | 81.81 | 85.45 | 76-84 |
| `src/lib/ErrorTracker.ts` | 79.41 | 42.85 | 85.71 | 80.59 | 141, 155, 220-235 |
| `src/lib/GoogleDriveOAuth.ts` | 76.27 | 50.00 | 50.00 | 77.19 | 42, 108-130 |
| `src/utils/Seed.ts` | 75.75 | 50.00 | 83.33 | 74.19 | 19-23, 71-74 |
| `scripts/generate-readme.ts` | 69.84 | 66.66 | 75.00 | 70.49 | 110-138, 142 |
| `src/discovery/CdxWorker.ts` | 66.27 | 59.45 | 50.00 | 64.10 | 80-105, 132, 140-155, 165-166, 192, 196, 204-213 |
| `src/lib/GoogleDriveUserOAuth.ts` | 51.11 | 46.42 | 25.00 | 51.13 | 57-65, 73-119, 175-176, 184-207 |
| `src/core/Scraper.ts` | 32.85 | 21.62 | 32.43 | 33.33 | 60-68, 99-113, 136, 167, 188, 205-239, 311-345, 365-366, 399-590, 595-629 |
| `src/core/ClusterScraper.ts` | 30.86 | 20.00 | 37.50 | 28.94 | 54-90, 102-145, 149-152 |
| `src/core/ScraperCSV.ts` | 28.86 | 42.55 | 33.33 | 29.03 | 44-45, 47, 51-52, 61, 65, 108-109, 116-216, 222 |
| **Not imported by any test (0 %, missing from the report):** `src/lib/Redis.ts` (always mocked), `src/config/Companies.ts` (always mocked), `src/database/DbMenu.ts`, `src/database/DbInspect.ts`, `scripts/GenerateDocs.ts` | — | — | — | — | entire file |

By directory: `src/lib` 77.8 % stmts · `src/utils` 84.1 % · `src/database` 91.9 % (DbClean only) · `src/discovery`
66.3 % · **`src/core` 31.6 %** · `scripts` 69.8 % (generate-readme only).

### 5.1 Untested or weakly tested code (by function)

**`src/core/Scraper.ts` (`AshbyScraper`). The production write path is mostly untested.**
- `runAll()` (L440-591) has **no test at all**. That covers cache pre-warming (`department/location.findMany`),
  `companiesWithExistingJobs` pre-loading, the adaptive-limiter wiring (`onRateLimit`/`onSuccess`), the incremental
  `enqueueFlushIfNeeded()` 100-job streaming and `flushChain` ordering, GraphQL/notFound/validation telemetry,
  `saveTelemetry` defaulting, and the worker log prefix.
- `deactivateStaleJobs()` (L95-115): untested (the factory has no `job.updateMany`).
- `processCompanyJobs()` (L395-435): untested. It covers title/id skip, sanitizer calls, salary mapping into
  `ProcessedJob`, and `sanitizeJsonMetadata` on metadata.
- `batchUpsertJobs()` **BF-010 fast path** (L309-347: `findMany` → `createMany({skipDuplicates})` →
  `$transaction` only for changed or inactive rows): never runs. The tests only reach the legacy
  `$transaction(upsert)` branch (L350). Upsert `create`/`update` arguments (salary fields, `active:true`) are never
  inspected, and the `tracker.dbErrors` / `db_error` event in the fallback is never asserted (no tracker is passed).
- `initRedis()` (L59-70): untested (tests set `isRedisConnected` directly).
- In-flight Promise deduplication (L166-167 / L210-211) is untested; the cache test runs sequentially.
- `getOrCreateLocation()` P2002 recovery (L224-232) is untested (only the department path is).
- The `--ipc-worker` and CLI `require.main` blocks (L594-631) are untested.
- `fetchJobs()` (L120-143) is **dead code**. Nothing in `src/` calls it (`runAll` calls
  `fetchAshbyBoardWithFallback` directly with a 3-strike threshold), yet two tests exercise it.

**`src/core/ClusterScraper.ts`**: `runWorkerShard()` (fork, IPC `worker_done`/`worker_error`, `error`/`exit`
handling, `settled` guard) and `runClusterScrape()` (empty-DB early return, `perWorkerConcurrency` formula,
`saveMergedReport`) are untested. `resolveWorkerCount` with `cpuCount = 1` (the default floor is 2) and an invalid
`--workers=abc` are also untested.

**`src/core/ScraperCSV.ts`**: `scrapeToCSV()` (L115-216: stream writer, header, limiter, `--upload-cloud`,
telemetry save) and `uploadToGoogleDrive()` are untested. In `fetchJobsForCompany()`, every `tracker` /
`onRateLimit` / `onSuccess` branch (L43-66, the BF-009 fix) is uncovered because no test passes a tracker. `\r`
quoting in `escapeCSV` and null-byte stripping are untested.

**`src/lib/AshbyClient.ts`**: `fetchOrganizationMetadata()` (L224-253, `window.__appData` parsing) is untested.
No test covers the 403/400 → GraphQL fallback, 404 + GraphQL miss → `notFound:true` / `source:'none'`, exhausting
`maxRetries` on 5xx, `rateLimited:true` propagation, the GraphQL "no jobBoard" branch, or that `BROWSER_HEADERS`
are actually sent.

**`src/lib/Concurrency.ts`**: the cooldown pause (`isPaused`, `pauseTimer`, `unref`, L76-84) is untested. Every
test uses `cooldownMs = 0`, and `getActiveCount()` is never called.

**`src/lib/ErrorTracker.ts`**: `ErrorTracker.saveMergedReport()` (L216-237), the `saveReport` failure → `null`
branch, `MAX_EVENTS_STORED` capping in `recordEvent`/`mergeReports`, and the dated report file are untested.

**`src/lib/Sanitizer.ts`**: lone UTF-16 surrogate stripping (the BF-002 invariant), non-http protocol rejection
(`ftp:` → L141-143), non-finite number → `null` (L177), arrays inside metadata (L185), the non-array
`sanitizeJobBatch` payload (L319-326), the >128-char id limit, and `decodeHtmlEntities` case-insensitivity are
untested.

**`src/discovery/CdxWorker.ts`**: `fetchCommonCrawlUrls()` (JSONL parsing), `enrichCompanyMetadata()`, and the
`includeCommonCrawl` / `enrichMetadata` options of `runDiscovery()` are untested, as are the per-slug upsert failure
branch and the CLI flags. The 18 newer `BLOCKLIST` entries (`embed`, `application`, `apply`, `graphql`,
`non-user-graphql`, `posting-api`, `sitemap.xml`, `health`, `status`, `privacy`, `terms`, `oauth`, `auth`, `webhook(s)`,
`internal`, `nan`, …) are not asserted. `extractCompanySlug()` is only reached indirectly.

**`src/utils/Seed.ts`**: `loadTargetSlugs(true)` (the `--all` / `extracted-slugs.json` path) is untested.
**`src/utils/Verify.ts`**: no test covers a dirty dataset (non-zero `emptyTitles`, `invalidApplyUrls` or
`nullByteMetadataIssues`) or the "Integrity Issues Detected" branch.
**`src/database/DbClean.ts`**: the error-catch branch and the >15 invalid-slug "…and N more" message are untested.
**Google Drive**: `listFiles()`, `listUserFiles()`, the expired-token refresh and refresh-failure re-auth (which
calls `fs.unlinkSync` and recurses), and `getNewToken()`/`askQuestion()` (interactive readline) are untested. The
`credentials.web` shape and the MIME-type map are untested too.
**`scripts/generate-readme.ts`**: `main()` (finding the latest `output/jobs_*.csv`, writing `JOBS.md`) is untested.
`sanitizeMarkdownCell` newline handling and `)`/whitespace link encoding are untested.
**No tests at all**: `src/lib/Redis.ts` (`retryStrategy`, ECONNREFUSED suppression), `src/database/DbMenu.ts`,
`src/database/DbInspect.ts` (both run on import and can't be imported safely), and `scripts/GenerateDocs.ts`
(`parseJSDoc`, `parsePrismaSchema`, `discoverFiles`). `GenerateDocs` is what `npm run docs:generate` relies on.

---

## 6. BF-* Regression Invariants → Guarding Tests

The "Guarding Tests" column in doc 10 lists files. The table below checks what those files actually assert.
✅ = asserted · 🟡 = partially asserted · ❌ = no test enforces it.

| ID | Invariant (abridged) | Test(s) that actually guard it | Status / gap |
|---|---|---|---|
| **BF-001** | Never mark `NOT_FOUND` on a posting-api 404 without trying `fetchFromAshbyGraphQL()`; a 403/400 that GraphQL cannot recover returns `notFound: false`; always send `BROWSER_HEADERS`. | `AshbyClient ▸ fetchAshbyBoardWithFallback ▸ should recover jobs via GraphQL when Posting API returns 404`, `▸ should send BROWSER_HEADERS on GET and POST requests`, `▸ should fall back to GraphQL on 403 and 400 without setting rateLimited`. | ✅ 404/403/400 → GraphQL ✅; `BROWSER_HEADERS` on GET and POST ✅. |
| **BF-002** | Strip `\u0000`, lone surrogates, `<script>/<style>/<iframe>`, inline JS, and >1 KB base64 from metadata and text. | `Sanitizer ▸ sanitizeText`, `▸ sanitizeJobDescriptionHtml`, `▸ sanitizeJobDescriptionPlain`, `▸ sanitizeJsonMetadata`. | ✅ Lone UTF-16 surrogates guarded in `Sanitizer.test.ts`. |
| **BF-003** | `applyUrl` / CSV link always an absolute http(s) URL; invalid → canonical + `sanitized` issue. | `Sanitizer ▸ sanitizeJobUrl` (both), `▸ sanitizeJobBatch` (2 `sanitized` issues); `ScraperCSV ▸ fetchJobsForCompany` (canonical link). | ✅ Non-http protocol (`ftp:`) branch untested (minor). |
| **BF-004** | `batchUpsertJobs()` catches errors and retries each job; failing company isolated; flush chain failure does not drop later batches. | `ScraperRunAll ▸ isolates a failing company`, `ScraperRunAll ▸ flush failure does not drop later batches`, `ScraperCore ▸ batchUpsertJobs ▸ should fall back to per-job upserts…` | ✅ Guarded by `ScraperRunAll.test.ts` (company task isolation and flush chain continuity) and `ScraperCore.test.ts`. |
| **BF-005** | `extractSalary()` supports 3 shapes and feeds `generateHash`, `create` and `update` (incl. `salaryCurrency`); null-clearing on removal. | `AshbyClient ▸ extractSalary` ×4; `ScraperRunAll ▸ clears removed salary`. | 🟡 The 3 shapes ✅; null-clearing on removal ✅. Salary inside the hash ❌ (planned: P1-T06). |
| **BF-006** | Concurrent `getOrCreateDepartment/Location` for the same name share one in-flight Promise; closed jobs deactivated on a successful fetch; 3-strike quarantine persisted and weekly recheck. | `ScraperRunAll ▸ deactivates stale jobs`, `CompanyHealth ▸ quarantine after 3 consecutive runs`, `▸ sunday recheck includes NOT_FOUND`. | ✅ `deactivateStaleJobs()` ✅, 100-job streaming flush ✅, 3-strike quarantine & Sunday recheck ✅. |
| **BF-007** | `parseCSV()` unescapes `""`; `generateMarkdownTable()` escapes `\|` and newlines. | `GenerateReadme ▸ …unescape doubled quotes… escape pipe…`, `▸ commas inside quoted`; `ScraperCSV ▸ escapeCSV` ×5. | 🟡 `""` and `\|` ✅. **Newline escaping in Markdown cells ❌.** `\r\n` handling in `parseCSV` ❌. |
| **BF-008** | Multi-process cluster scraper coordinates via `allSettled`, watchdog kills stalled workers with SIGTERM then SIGKILL, partial report saved on failure with exit 1. | `ClusterScraper ▸ 1 of 2 fails → report saved, exit 1`, `▸ timeout → SIGTERM then SIGKILL`, `▸ partitionSlugs`, `▸ resolveWorkerCount`, `▸ ErrorTracker.mergeReports`; `ScraperCore ▸ …P2002…findUnique`. | ✅ **Guarded by `ClusterScraper.test.ts`** and `ScraperCore.test.ts`. |
| **BF-009** | `fetchJobsForCompany()` forwards `graphql_fallback`, `rateLimited`, `notFound` and `validationIssues` to the tracker; `verifyDatabase()` validates 4 tables and 0 defects. | `Verify ▸ should return accurate table counts…`; `ScraperCSV ▸ fetchJobsForCompany` (no tracker). The e2e test increments the tracker **by hand**. | ❌ for the `ScraperCSV` half: **no test passes a `tracker` to `fetchJobsForCompany()`**, so the forwarding code (L43-66) has 0 % coverage. `verifyDatabase` 4-table counts ✅. Defect *detection* ❌. |
| **BF-010** | `batchUpsertJobs()` uses `createMany` for new ids when available, runs `$transaction(upsert)` only for changed existing rows, and keeps the BF-004 fallback. | `ScraperRunAll ▸ 250 jobs flush in 3 chunks (100, 100, 50) and populate via createMany fast path`. | ✅ **Guarded by `ScraperRunAll.test.ts`.** |
| **BF-011** | Promotion of structured Posting API fields, GraphQL field preservation, company enrichment, and explicit full change detection hash after sanitization. | `ContentHash ▸ 17 cases`; `AshbyClient ▸ extractSalary`; `EnrichCompanies`. | ✅ **Guarded by `ContentHash.test.ts` (17 cases).** Changes on every stored field alter hash; key order is invariant; volatile metadata (`_source`) ignored. |
| **BF-012** | React UI with RTK Query and Backend REST API with Dual Rate Limiting (10 req/min sliding window, security headers, in-process cache). | `ApiServer ▸ Middleware & Error Handling ▸ enforces rate limiter`, `▸ sets standard security headers`, `▸ contract snapshots`. | ✅ **Guarded by `tests/unit/ApiServer.test.ts`.** |
| **BF-013** | Security hardening, facets API implementation, and filter OR-clobber fix (where.AND accumulation, DOMPurify HTML sanitization). | `ApiServer ▸ GET /v1/facets`, `▸ GET /v1/jobs ▸ applies search filter`. | ✅ **Guarded by `tests/unit/ApiServer.test.ts` (API half); DOMPurify guarded in UI suites.** |
| **BF-014** | Limiter pause timer retains event loop so rate limit cooldowns never drop queued tasks due to early process exit. | `ConcurrencyExit ▸ limiter must not let the process exit early when paused` | ✅ **Guarded by `tests/unit/ConcurrencyExit.test.ts`** running `tests/fixtures/limiter-exit.ts` (`tasksDone=4/4`, exit code 0). |
| **BF-015** | Only HTTP 429 triggers `sawRateLimit`; Retry-After header is honored (capped at 10 s); exhausted network/http failures emit `api_error` with failure details and attempt counts. | `AshbyClient ▸ fetchAshbyBoardWithFallback ▸ should return failure info http/503/3 when 503 retries are exhausted`, `▸ should honor Retry-After header and cap at 10 seconds`, `ScraperRunAll ▸ records api_error event when posting API request fails`. | ✅ **Guarded by `tests/unit/AshbyClient.test.ts` and `tests/unit/ScraperRunAll.test.ts`.** |
| **BF-016** | GraphQL fallback never overwrites rich REST job content or bumps `updatedAt`; empty boards for companies with ≥ 5 active jobs defer deactivation for one scrape cycle and record `suspicious_empty_board`. | `ScraperRunAll ▸ graphql does not overwrite rest content`, `▸ empty board deferred one run`. | ✅ **Guarded by `tests/unit/ScraperRunAll.test.ts`.** |
| **BF-020** | Job search: every token (lowercased, edge punctuation stripped) must start a word in title, company, department or location; any order; LIKE wildcards literal; filters only narrow; every page walk returns each match once with `meta.total` equal to the match count. | `tests/integration/Search.test.ts` (real PostgreSQL: 50+ queries vs an independent reference matcher, filter intersections, pagination walks over 4 page sizes × 5 sorts), `SearchTokenize.test.ts`, `ApiServer ▸ applies the BF-020 all-words search filter`, frontend `searchBox.test.tsx`. | ✅ Guarded on real PostgreSQL in CI (`npm run test:integration`). |
| **BF-021** | Companies `totalPages` floor 1 across DB and Redis Publisher (O5). Empty company sets return `totalPages: 1`. | `ApiServer ▸ queryCompanies ▸ returns 200 with empty list when no companies match`, `ContractFixtures ▸ verifies GET /v1/companies`. | ✅ Guarded in unit and contract suites. |
| **BF-022** | Unrecognized `/v1/*` routes return standard JSON 404 envelope `{ "error": "Not found" }` (O14). | `ApiServer ▸ Unknown Route Handling (O14) ▸ returns JSON 404 for unknown /v1 routes`. | ✅ Guarded in unit suite. |
| **BF-023** | Greenhouse board fetch & normalization: status-based 404, 429-only rateLimited + 10s Retry-After cap, single-pass HTML entity unescape, cents→units + hourly interval, multi-location + right-to-left office postal parsing, `raw` metadata keys for API/hash (`descriptionHtml`, `descriptionPlain`, `jobUrl`, `team`, `secondaryLocations`, `_normVersion: 1`, no escaped `content`), no `internal_job_id` dedupe, `greenhouse:<id>` deactivation safety, cross-source coexistence, `_normVersion` freshness rule, and source-aware telemetry (`bySource`, `BF-023`). | `GreenhouseClient.test.ts` (19 unit + scraper deactivation/telemetry tests on recorded fixtures), `tests/integration/GreenhouseCoexistence.test.ts` (real PostgreSQL cross-source coexistence & uniqueness), `LastUpdated.test.ts` (`_normVersion` rule), `ErrorTrackerV2.test.ts` (`bySource` merge), `ReportClassifier.test.ts` (`BF-023` mapping). | ✅ Guarded in unit and real-Postgres integration suites. |
| **BF-024** | Lever Postings API (`v0`) client & normalization: status-based 404, non-array 200 `unexpected_body`, URL-encoded case-sensitive tokens, 429-only `rateLimited` + 10s `Retry-After` cap, serialized pacer (1 req/s × `workerCount`, staggered start, retries also paced), `lever:<uuid>` `legacyKey` deactivation safety, commitment→`employmentType` mapping (`Scholarship`→`Intern`, `"International"`≠`Intern`), raw HTML assembly (`description` + `lists[]` + `salaryDescription` + `additional`, no entity unescape, no `lists`/`opening`/`additional` in `raw`), plain-unit salary (`one-time`→null), shared `parsePlace`, header-img logo extraction (`og:image` banner excluded), `validateSite` dead-board detection, `allocateCompanySlug` collision suffixes, `--lever-max-boards` `selectCompanies` cap + `leverDeadlineMs` deadline skip, and `BF-024` telemetry. | `LeverClient.test.ts` (unit, pacer/deadline fake-timer, deactivation, `selectCompanies`, `ClusterScraper` IPC, and `seedLever` tests on recorded fixtures), `AtsRegistry.test.ts`, `tests/integration/LeverCoexistence.test.ts` (real PostgreSQL cross-source coexistence, shared UUID `(source, externalId)`, `allocateCompanySlug`), `ErrorTrackerV2.test.ts` (`skippedByDeadline` merge), `ReportClassifier.test.ts` (`BF-024` mapping). | ✅ Guarded in unit and real-Postgres integration suites. |
| **BF-025** | Staged scrape (`--staged`): stages run ashby -> greenhouse -> lever one fully after the other, a failed stage never stops later stages and skips the publish (BF-017), exactly one publish after the last stage, Lever stage = 1 worker with `leverDeadlineMs` and a stage+5 min watchdog, `--lever-max-boards=all`, `--lever-stage-min` validation, single signal listener, empty-stage skip, unchanged interleaved IPC payload, per-source `durationMs`/`boardsAvailable`/`boardsCap` merge = max, By Source columns, and `R-TIME-1` consecutive `skippedByDeadline` S2 rule | `StagedScrape.test.ts`, `SourceDeactivate.test.ts` |
| **BF-026** | Job attribute extraction (ADR-0023, `ATTRS_RULES_VERSION = 3` (FP5; `ATTRS_VERSION` alias)): pure rules over normalized descriptions (`extractMinYears` description-only for numbers with optional `title` strictly for multi-level ambiguity cues; `detectClearance` title + description stripping background/fingerprinting/child-abuse/customs/regulatory/clearance-sale false friends first, matching `polygraph`/qualified `poly` without bare `poly`, and keeping agency/active/interim/obtain strong patterns + weak bare `clearance`), spelled-out/repeated-`years` ranges, age phrase exclusions, sentence-scoped unparsed-years check on qualifying lines, fixed `EXPERIENCE_BUCKETS`, frozen stateless clearance lexicons, original-text `<= 160` char evidence substrings, `attrs*` columns outside `computeJobContentHash` and unexposed in API/cache until E4, and 249-job golden-set holdout/tune P/R >= 0.90 (high-confidence >= 0.95, low-share <= 35%). | `JobAttributesYears.test.ts`, `JobAttributesClearance.test.ts`, `JobAttributesGolden.test.ts`, `JobAttributesBuckets.test.ts`, `JobAttributesText.test.ts`, `JobAttributesNotExposed.test.ts`, `tests/integration/JobAttributesSchema.test.ts`. | ✅ Guarded in unit and real-Postgres integration suites., `backend/tests/unit/YearsRulesFp5.test.ts` |
| **BF-027** | Job attribute enrichment pass (ADR-0023): keyset SQL picker (`attrsVersion` null/old, `attrsDescHash IS DISTINCT FROM contentHash`, low + model untried), single-statement raw `UPDATE … FROM unnest` writer that never mutates `updatedAt`/`contentHash`/`lastUpdated*` and skips stale/inactive rows, budget/max-jobs stop, `remaining` count, and isolated `latest-enrich.json` report never read by `report:classify`. E3: model step only for low confidence, validated answers (evidence substring, years 0–30 with number in evidence, clearance keyword), call cap, deadline, transport errors not marked tried, picker drops model rows once the step is exhausted, key never logged. | `ModelValidate.test.ts`, `ModelPrompt.test.ts`, `GeminiClient.test.ts`, `ModelStep.test.ts`, `EnrichPass.test.ts` (`tests/unit` & `tests/integration`), `ModelEval.test.ts`, `toggles.test.mjs`, `settings-allowlist.test.mjs`, `enrichment-raw-sql.test.mjs`. | ✅ Guarded in unit, real-Postgres integration, and repo suites. |
| **BF-028** | Experience and clearance API/cache filters, facets, and attribute-aware detail index (ADR-0023): shared `lib/attrFilters.ts` parses/orders `experience` (`0-2`, `3-5`, `6-9`, `10plus`, `unspecified`, invalid dropped) and `clearance` (`required` \| `exclude` = `IS NOT TRUE`, keeping `NULL` rows), canonicalizes cache keys, exposes only `experienceMinYears`/`clearanceRequired` on list/detail DTOs (never `attrs*`), computes global `experience`/`clearance` facets, pre-renders the 7 single-value attribute views, and hashes attributes into `jc:v1:details:index` (`contentHash:attrsFingerprint`). UI: URL ↔ state ↔ request for `experience`/`clearance`, invalid values ignored, canonical order, Clear all, counts, badges render nothing for null. | `AttrFilters.test.ts`, `CacheKeys.test.ts`, `ApiTypes.test.ts`, `ApiServer.test.ts`, `Publisher.test.ts`, `CacheParity.test.ts`, `ReadThrough.test.ts`, `JobAttributesNotExposed.test.ts`, `tests/integration/AttributeFilters.test.ts`, `ContractFixtures.test.ts`, frontend `jobAttributes.test.ts`, `attributeFilters.test.tsx`, `jobAttributeBadges.test.tsx`. | ✅ Guarded in unit, real-Postgres integration, contract, and frontend suites. |
| **ADR-0018** | Job `lastUpdatedAt`/`lastUpdatedSource`: new job → Ashby time, else `publishedAt` (`published`), else now (`firstSeen`); content-hash change → now (`detected`); unchanged rows and GraphQL raw touches never change it; never moves backwards; content hash unaffected; API falls back to `publishedAt` for null columns; cards render the label. | `LastUpdated ▸ Rules 1–5 + invalid dates` (13), `ScraperRunAll ▸ lastUpdatedAt resolution rules during scrape runs`, `ContentHash` (unchanged), `ApiGolden`/`ApiServer` snapshots, frontend `formatJobFreshness.test.ts`, `jobFreshness.test.tsx`. | ✅ Guarded backend + frontend. |
| **ADR-0019** | Company profile endpoint (`GET /v1/companies/:slug`), company slug filter (`GET /v1/jobs?company=<slug>`), and posting recency filter (`GET /v1/jobs?postedWithin=1d|7d|30d`). Unknown slug format `/^[a-z0-9-]{1,100}$/` or non-ACTIVE company returns 404. `sort=jobs` ranks by open jobs only, uses its own cache key and is never pre-rendered; profile top-10 departments/locations are the true top 10 by open jobs. | `ApiServer ▸ GET /v1/companies/:slug` (found, 404, bad slug), `ApiServer ▸ applies company filter`, `ApiServer ▸ applies postedWithin filter`, `ApiServer ▸ applies sort=jobs`, `CacheKeys ▸ company/postedWithin`, `ContractFixtures`, `Search.test.ts`., `tests/integration/Companies.test.ts` (real PostgreSQL) | ✅ Guarded backend + contract + frontend types. |
| **Place golden set (L2)** | `backend/tests/fixtures/place-golden.json` (260 rows; 32 `fp3-gaps` rows added by FP3, 39 `sa05-*` rows by BF-034) pins `parsePlace` outputs (`country`, `region`, `city`, `postal`, `scope`): **0 pending `L3`**, **2 `deferred`**, and non-pending `notUs` rows pass the precision gate (`country !== 'US'`). Rule: **new parser rule = new golden row first**; edit rows only via a reviewed PR and never delete a row to make a test pass. | `PlaceGolden.test.ts` (260 fixture rows, 5,000-string fuzz, hash neutrality in Greenhouse/Lever normalizers, `resolveJobPlace`, `placeScope`), client suites, `LocationAudit.test.ts` (`NON_US_CITY_BY_CODE` + audit v2). | ✅ Guarded in unit and real-Postgres audit tests. |
| **BF-030** | US-eligibility inference & effective country/remote mapping (ADR-0024): only high-confidence US verdicts (`usEligible=true`, `usConfidence='high'`) become `US`; explicit `country` always beats `us*`; `us*` written only by enrichment raw SQL (`writer.ts`); `toJobListItem`/`toJobDetail` map `country`/`isRemote` via `effectiveCountry`/`effectiveIsRemote`, SQL uses `usCountryWhere`, `isRemoteWhere`, and NULL-safe `unknownCountryWhere`; detail `attrsFingerprint` unchanged when effective === stored (`|c:US`/`|r:<0\|1>` suffixes only when different); facets merge inferred-high into `US`, keep top-20 cap with `US` forced in, expose `unknownCountry` (`null`-country not inferred high); UI shows disabled `"Country not identified: {n}"` footer on desktop/mobile when `> 0`. | `tests/integration/UsFilterApi.test.ts`, `CacheParity.test.ts`, `ApiTypes.test.ts`, `ApiServer.test.ts`, `Publisher.test.ts`, `ContractFixtures.test.ts`, frontend `contract.test.ts` & `countryFacets.test.tsx`, `UsRules.test.ts`, `UsValidate.test.ts`, `UsModelStep.test.ts`, `UsEnrichPass.test.ts`, `enrichment-raw-sql.test.mjs`. | ✅ Guarded in unit, real-Postgres integration, contract, repo, and frontend suites. |
| **BF-031** | Place-only freshness: when `contentHash` changes only because our parsed `country`/`region`/`city` changed (`isPlaceOnlyChange`), `resolveLastUpdated` rule 7 keeps stored `lastUpdatedAt`/`lastUpdatedSource`; real edits still set `'detected'`; rows on an older `_normVersion` are rewritten once (`needsExistingRowUpdate`) so rule 6 no longer hides the next real edit. | `LastUpdated.test.ts`, `PlaceOnlyFreshness.test.ts`, `ScraperRunAll.test.ts` | ✅ Guarded in unit and scrape-run suites. |
| **BF-032** | Enrichment input hashes: unchanged title/description (US: + location name) carry the stored answer forward (only the desc hash moves); a stored current-version model answer replaces a `low` rules result and a rejected row keeps its tried marker; never-tried low rows still go to the model; rules and model versions are separate | `backend/tests/unit/EnrichInputHash.test.ts`, `backend/tests/integration/EnrichPass.test.ts` |
| **BF-033** | Place-only freshness per source: Greenhouse/Lever `postalAddress` is parser output (`ATS_SOURCES[src].postalFromSource = false`), so a parser fix that moves it stays place-only (BF-031 rule 7); Ashby address, Greenhouse offices and Lever explicit country changes still count as edits | `PlaceOnlyFreshness.test.ts`, `AtsSource.test.ts` | ✅ Guarded in unit suite. |
| **BF-034** | Place parser US forms: `"City, ST - US/USA"` keeps the US state (was read as a country: CA→Canada, DE→Germany, AZ→Azerbaijan); `"BC - CA"`/`"ON - Canada"` stay Canada; a country list that includes the US (`US/Canada`, `US, Canada`, `(US/Canada)`) is US (ADR-0024 US-first); working-hours notes (`(US hours)`, `(US time zones)`, `(US company)`) are not locations, so they never make a foreign place US, and when a stripped note named a foreign country or the US came from a code that is also a country code (`CO`, `AR`, `IL`, `CA`…) the answer is unresolved, never US; a country list in parentheses never overrides a place named outside it, and with a city the parser cannot place (`Toronto (US/Canada)`) the answer is unresolved; only a bare work mode (`Remote (US/Canada)`) lets the list decide | `PlaceGolden.test.ts` (`sa05-us-forms`, `sa05-not-us` rows; precision gate) | ✅ Guarded in unit suite. |
| **BF-035** | Deactivation write failures are visible: a failed stale-job deactivation records a `db_error` event (`deactivation_failed`) without counting in `dbErrors` (exit code, enrichment and publish unchanged); a failed quarantine deactivation never marks the company `NOT_FOUND` (`quarantine_deferred`), so the next run retries instead of leaving its jobs listed until the Sunday recheck | `DeactivationErrors.test.ts` (SA-17 event + control; SA-16 deferred then completed quarantine) | ✅ Guarded in unit suite. |
| **BF-036** | `sortBy=company` orders by company **name** (nulls last in both directions), then slug, then id, never by slug (Greenhouse/Lever slugs start `gh--`/`lv--` and filed those companies under G and L) | `Search.test.ts` (real Postgres: "SA-20" asc/desc order + the paging walk), `ApiServer.test.ts` (Prisma `orderBy`) | ✅ Guarded in unit and real-Postgres tests. |
| **BF-037** | A page past the end (no rows, non-zero total, `page > totalPages`) moves to the last page with a **replaced** history entry (Back leaves, never bounces to the empty page); a real no-match search still shows "No postings found" and keeps its URL | `frontend/src/test/pastEndPage.test.tsx` | ✅ Guarded in frontend suite. |
| **BF-038** | The jobs cache key (also the `singleFlight`, LRU and pre-rendered-generation key) is built from the same `parseJobQueryParams` parse and shared `api/jobQueryRules.ts` rules (`effectivePage`, `effectivePageSize`, `effectiveSalaryMin`, `effectiveSortBy`, `effectiveSortOrder`, `isFlagOn`) that `queryJobs` runs: two requests share a key **only** if they send identical Prisma args; Publisher (numbers/booleans) and Express (strings) inputs give the same key (BF-019) | `CacheKeyQueryParity.test.ts` (key-sharing property over 50 raw queries incl. repeated params, `isRemote=1`, `sortOrder=ASC`, untrimmed filters, `salaryMin=1e5`, `pageSize=-5`; DB-equivalent pairs still share; end-to-end home-page poisoning), `CacheKeys.test.ts` | ✅ Guarded in unit suite. |
| **BF-039** | Search text and tokens cut at `MAX_SEARCH_LENGTH` / `MAX_TOKEN_LENGTH` never end in half an emoji (a lone high surrogate), so `canonicalJobsKey`'s `encodeURIComponent` never throws and `/v1/jobs` never returns 500 for a long emoji search; the `/v1/companies` search cut uses the same `cutAt` | `SearchTokenize.test.ts` ("BF-039": token cut, text cut, emoji at the limit; whole emoji kept), `Search.test.ts` (real Postgres: `/v1/companies` and `/v1/jobs` answer 200) | ✅ Guarded in unit and real-Postgres tests. |
| **BF-041** | Companies directory and company-page job list: a page past the end (no rows, non-zero total, `page > totalPages`) moves to the last page instead of an empty list (as BF-037); the directory's search debounce resets to page 1 only when the search text changes, so a pager click right after load is not bounced back | `frontend/src/test/companiesPastEnd.test.tsx`, `frontend/src/test/companyJobsTab.test.tsx` ("BF-041") | ✅ Guarded in frontend suite. |
| **BF-042** | `canonicalJobsKey` never throws: a lone UTF-16 surrogate in any value is written as `%uXXXX` (a form `encodeURIComponent` never produces, so keys stay distinct, BF-038), and `isCacheableView` treats an undecodable value as not pre-rendered (DB path) | `CacheKeyQueryParity.test.ts` ("BF-042": company/country/workplaceType/salaryInterval; well-formed keys unchanged) | ✅ Guarded in unit suite. |
| **BF-043** | The run summary's created / updated / reactivated / unchanged / deactivated counts come from the scraper's successful writes, and "DB active jobs" from a count after the workers finish ("—" when not measured, never jobs collected); R-GATE-2 checks each scraped source on its own (> 20% down from >= 100 active, including to 0) against the latest run with per-source counts (no alarm after a source rollback in runbook order; fixture and older entries are passed over); "Noise" lists every unlisted event category (api_error with its per-source split) | `ScrapeWriteCounts.test.ts`; `ReportClassifier.test.ts` "BF-043"; `ClusterScraper.test.ts` "BF-043" |

**Invariants without an effective test:** BF-010 (entirely), BF-006 (in-flight dedup, stale deactivation, streaming
flush), BF-009 (ScraperCSV tracker forwarding), BF-008 (`saveTelemetry:false`/IPC), plus the sub-clauses marked
❌ above in BF-001 (403/400, `BROWSER_HEADERS`), BF-002 (surrogates) and BF-005 (salary inside the hash and the upsert
payload).

---

## 7. Gotchas, Flaky Spots & Oddities

- **Unused fixtures.** `tests/fixtures/ashby-sample.json` and `cdx-sample.json` are never loaded (§2.3).
- **Real timers.** `Concurrency ▸ should limit maximum concurrent executions` relies on 30 ms `setTimeout`s and
  asserts `maxSeenActive === 3`. This is deterministic in practice but slow-ish (~150 ms). The 429 retry test uses
  real jitter `Math.random()*100` (up to ~100 ms). Neither has failed so far. Use `jest.useFakeTimers()` if they
  ever flake under CI load.
- **`clearMocks` keeps queued `*Once` values.** If a test queues `mockResolvedValueOnce` and the code under test
  doesn't consume it, the value **leaks into the next test** in the same file. Several suites call
  `jest.clearAllMocks()` explicitly, which has the same limitation. Use `mockReset()` (or `resetMocks: true`) when a
  test may not consume what it queued.
- **Shared global Prisma singletons.** Every `new PrismaClient()` from the manual mock shares the same `jest.fn()`
  objects, across modules within one test file.
- **Private-method testing.** `ScraperCore.test` reaches into internals with `(scraper as any).fetchJobs /
  generateHash / filterChangedJobs / batchUpsertJobs / getOrCreate*` and sets `isRedisConnected` directly. Renaming a
  private member breaks the tests without any type error, because of `isolatedModules` and `any`.
- **Implementation-coupled count.** The BF-004 test expects `job.upsert` to be called 4 times: 2 from
  `batch.map(job => prisma.job.upsert(...))` while the `$transaction` array is built, plus 2 retries. A refactor of
  how the transaction array is built will change that number.
- **Dead code under test.** `AshbyScraper.fetchJobs()` is only called from tests (§5.1).
- **Over-claiming titles.** "should return empty array when Ashby API request fails (404, 500, network)" only
  tests a generic network error. "should write latest-error-report.json and dated report" never checks the dated file.
  "should default to min(4, cpuCount)": the code is actually `min(4, max(2, cpuCount))`, so 1 CPU gives 2 workers.
- **Real `googleapis` load.** `ScraperCSV.test` and `e2e/ScraperPipeline.test` import the real googleapis package
  through `GoogleDriveOAuth`, which adds about 1 s each.
- **Noisy output.** Source modules log heavily (emoji progress lines, CDX slug listings). Use `--silent` to read
  results.

### 7.1 Docs that contradicted actual test behaviour (all fixed)

No open contradictions as of the 2026-10-22 second-round docs sweep. *Fixed, listed here for history:*
`AGENTS.md`'s verification gate implied `tsc --noEmit -p .` + lint verify the whole change (it now notes they cover
`src/` only, §1); `02-architecture-and-workflows.md` §8 said ESLint enforces JSDoc (it now says `jsdoc/require-jsdoc`
is `"warn"` and the convention is review-only, 09 #44); `01-overview` said "Jest 29" (installed: 30.5.2); 09 #14
said "49 tests" (now 79); 10 listed `ScraperCore`/`ClusterScraper`/`Concurrency`/`ScraperCSV` tests as guarding
BF-010, BF-006 and BF-009, which they don't. 10 now marks those invariants ❌/⚠️.

---

## 8. Conventions for Adding Tests

1. **Placement and naming.**
   - Unit tests go in `tests/unit/<ModuleName>.test.ts`, named after the source file (`Sanitizer.ts` →
     `Sanitizer.test.ts`). `ScraperCore.test.ts` (for `Scraper.ts`) and `GoogleDrive.test.ts` (two modules) are the
     existing exceptions.
   - Cross-module flows go in `tests/e2e/<Flow>Pipeline.test.ts`.
   - Fixtures go in `tests/fixtures/*.json`.
   - Only `*.test.ts` under `tests/` is collected. Files elsewhere (e.g. `src/**/*.spec.ts`) are ignored.
2. **Header block.** Every existing test file and `__mocks__/@prisma/client.ts` starts with the project's JSDoc
   header. ESLint doesn't lint `tests/`, but `npm run docs:generate` (`scripts/GenerateDocs.ts`) walks the whole repo,
   including `tests/` and `__mocks__/`, and uses this block in `docs/project-explorer.html`. Keep the convention:
   ```ts
   /**
    * @file <Module> Unit Tests
    * @summary <one line: what behaviours this suite guards>
    * @tags Unit Test, <Area>, <Keywords>
    */
   ```
   Use `@tags E2E, Pipeline, …` for e2e files. Individual `it` callbacks don't need JSDoc.
3. **Structure.** Use one top-level `describe('<Module> Unit Tests')`, one nested `describe` per exported function
   or behaviour, and `it('should …')` sentences. Name BF-related tests after the invariant, and add the test name
   to the "Guarding Tests" column of doc 10 when you add a `BF-XXX` entry.
4. **Mocking recipe.**
   - Prisma: rely on the global mock if you only need imports to succeed. If you assert DB calls, declare
     `const mockX = jest.fn()` at file top and a `jest.mock('@prisma/client', …)` factory that forwards lazily
     (`(...a) => mockX(...a)`). **Include every delegate the code feature-detects**, or the branch will silently
     never run (see BF-010). If you add delegates to `__mocks__/@prisma/client.ts`, remember that this changes
     behaviour for every suite that relies on it.
   - HTTP: `jest.mock('axios')`, then queue `mockResolvedValueOnce` / `mockRejectedValueOnce({ isAxiosError:true,
     response:{status} })` together with `mockedAxios.isAxiosError.mockReturnValueOnce(true)`. Pass
     `baseDelayMs: 1` to retry paths.
   - Redis: mock `../../src/lib/Redis` the same way `ScraperCore.test` does. Never let the real ioredis client load.
   - Filesystem: use `jest.mock('fs')` or a partial `requireActual` mock. When real files are needed, write only
     under `fs.mkdtempSync(os.tmpdir())` and clean up in `finally`. **Never write to `output/`, `apikeys/`,
     `extracted-slugs.json` or `.env`.**
   - Never import `src/database/DbMenu.ts` or `DbInspect.ts`, which run on import. For other entry modules, import
     the exported function. The `require.main === module` guard keeps the CLI from starting.
5. **Determinism.** No real network, DB or clock dependence. Prefer `jest.useFakeTimers()` for cooldown and backoff
   logic, and restore any `process.argv` or `console` spies in `afterEach`/`afterAll`.
6. **Before committing,** run `npx tsc --noEmit -p . && npm run lint && npm test`. Make sure `coverage/` isn't staged,
   update test counts in `01-overview.md`, `04-cli-commands.md` and this file, and run `npm run docs:generate`, since
   new test files show up in the explorer.

### 8.1 Highest-value tests to add next

1. **BF-010**: give a `ScraperCore` factory `job.findMany` and `job.createMany`, then assert that new ids go to
   `createMany({skipDuplicates:true})`, unchanged ones are skipped, and changed or inactive ones go to
   `$transaction`.
2. **BF-006**: `await Promise.all([dept('X'), dept('X')])` → `department.upsert` called once. Also call
   `deactivateStaleJobs('s', ['a'])` and assert the `updateMany` `notIn` arguments.
3. **BF-009**: call `fetchJobsForCompany(slug, tracker, onRL, onOK)` for the GraphQL, 429 and validation-issue cases
   and assert the tracker counters and events.
4. **BF-001**: cover 403 and 400 → GraphQL, assert `headers: BROWSER_HEADERS` on `axios.get` and `axios.post`, and
   check that 404 + GraphQL miss gives `notFound:true`.
5. **`runAll()`** with 2–3 slugs: streaming flush, `saveTelemetry:false` writing nothing (spy on
   `ErrorTracker.prototype.saveReport`), and limiter `onRateLimit` on `rateLimited`.
6. **BF-002**: a lone-surrogate case (`'a\uD800b'`) in `sanitizeJsonMetadata` and `sanitizeText`.
7. Load the orphaned fixtures in `AshbyClient`/`ProcessCdxData` tests.
