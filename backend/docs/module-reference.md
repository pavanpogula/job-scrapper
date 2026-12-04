# 06 · Module Reference (file-by-file)

Base path: `/Users/pavanreddy/Documents/anti-gravity/job-scrapper`. Line numbers (`Lnn`) are the declaration line in the
tree as of 2026-10-22; every exported symbol of every module in `src/` and `scripts/` is listed. Symbols marked
*(private)* are module-internal or `private` class members.

## Dependency Graph (internal imports)

```mermaid
flowchart TD
    Scraper["core/Scraper.ts"] --> Concurrency["lib/Concurrency.ts"]
    Scraper --> Redis["lib/Redis.ts"]
    Scraper --> AC["lib/AshbyClient.ts"]
    Scraper --> San["lib/Sanitizer.ts"]
    Scraper --> ET["lib/ErrorTracker.ts"]
    Cluster["core/ClusterScraper.ts"] --> ET
    Cluster -. "fork --ipc-worker" .-> Scraper
    ScraperCSV["core/ScraperCSV.ts"] --> Concurrency
    ScraperCSV --> GDO["lib/GoogleDriveOAuth.ts"]
    ScraperCSV --> AC
    ScraperCSV --> San
    ScraperCSV --> ET
    AC --> San
    San -. "type AshbyJob" .-> AC
    ET -. "type ValidationIssue" .-> San
    Cdx["discovery/CdxWorker.ts"] --> AC
    Seed["utils/Seed.ts"] --> Companies["config/Companies.ts"]
    DbClean["database/DbClean.ts"] --> Cdx
    ProcessCdx["utils/ProcessCdxData.ts"] --> Cdx
```

Every file that touches the DB creates its **own** `new PrismaClient()` at module scope (`Scraper`, `ClusterScraper`,
`ScraperCSV`, `CdxWorker`, `Seed`, `Verify`, `DbClean`, `DbInspect`, `DbMenu`).

---

## `../src/core/`

### [Scraper.ts](../src/core/Scraper.ts) — DB scraper (`npm run scrape`, cluster worker)
| Symbol | Line | Description |
|---|---|---|
| `CONCURRENCY_LIMIT = 15`, `BATCH_SIZE = 100` *(private)* | L26-27 | Default HTTP concurrency; jobs per DB write batch |
| `interface ProcessedJob` *(private)* | L29 | Sanitized row ready for `createMany`/upsert (incl. `salaryMin/Max/Currency`, `metadata`, `contentHash`) |
| `export class AshbyScraper` | L46 | Holds `departmentCache`/`locationCache` (name→id), `departmentInFlight`/`locationInFlight` (Promise dedupe), `notFoundStrikes`, `companiesWithExistingJobs`, `hasLoadedExistingJobSlugs`, `isRedisConnected` |
| `initRedis()` *(private)* | L59 | Connects Redis if status `wait`; sets `isRedisConnected` |
| `recordNotFoundStrike(slug, maxStrikes = 3)` | L75 | Increments in-memory strike count; on `>= maxStrikes` sets `Company.status = NOT_FOUND` (errors ignored); returns `true` if quarantined |
| `deactivateStaleJobs(slug, activeAshbyIds)` | L95 | `job.updateMany` → `active=false` for active jobs not in the live list; returns count (0 on error) |
| `fetchJobs(slug, maxNotFoundStrikes = 1)` *(private)* | L120 | Thin wrapper over `fetchAshbyBoardWithFallback` with strike handling; **not used by `runAll()`** (tests only) |
| `generateHash(job)` *(private)* | L148 | md5 of `title\|location\|department\|salary.min\|salary.max` |
| `getOrCreateDepartment(name)` *(private)* | L157 | Cache → in-flight Promise → `upsert`; on error `findUnique` recovery (P2002); `null` for empty name |
| `getOrCreateLocation(name)` *(private)* | L201 | Same as above for `Location` |
| `filterChangedJobs(jobs)` *(private)* | L245 | Per-job Redis `GET job:<id>:hash` compare; keeps all jobs when Redis is down |
| `batchUpsertJobs(jobs, tracker?)` *(private)* | L266 | Per 100: `findMany` + `createMany(skipDuplicates)` for new, `$transaction(upsert)` for changed/inactive; per-job fallback on error; Redis pipeline `SET … EX 604800` |
| `processCompanyJobs(slug, jobs)` *(private)* | L395 | Change filter → sanitize text/URL/metadata, resolve dept/location ids, `extractSalary` → `ProcessedJob[]` |
| `runAll({ slugs?, workerId?, concurrency?, saveTelemetry? })` | L440 | Orchestrator: pre-warm caches, adaptive limiter (`lever` capped at 1), lazy `lever` client init, `selectCompanies` (`--lever-max-boards`), `leverDeadlineMs`, streaming flush chain, telemetry; returns `ErrorReportDocument` |
| `require.main` guard | L594 | `--ipc-worker`: wait for one IPC message (incl. `workerCount`), derive Lever pacer interval/delay, run shard, reply `worker_done` / `worker_error`; otherwise `runAll()` |

### [selectCompanies.ts](../src/core/selectCompanies.ts) — Shared Active Company Selection & Lever Cap
| Symbol | Description |
|---|---|
| `DEFAULT_LEVER_MAX_BOARDS = 600` | Default per-run cap on Lever boards (`--lever-max-boards=N`) |
| `parseLeverMaxBoards(argv?, defaultValue?)` | Parses `--lever-max-boards=N\|all` (`>= 1` or `Infinity`), falling back to `defaultValue` (`600`) |
| `selectCompanies(db, options)` | Queries non-Lever sources uncapped + Lever ordered by oldest `lastCheckedAt` (`nulls: 'first'`) up to `leverCap` (bypassed when `explicitSlugs` is set) |

### [ClusterScraper.ts](../src/core/ClusterScraper.ts) — Multi-process coordinator (`npm run scrape:parallel`)
| Symbol | Line | Description |
|---|---|---|
| `resolveWorkerCount(argv, totalItems, cpuCount = os.cpus().length)` | L18 | `--workers=N` (N ≥ 1) or default `min(4, max(2, cpuCount))`; capped at `totalItems` (min 1) |
| `partitionSlugs(slugs, workerCount)` | L35 | Round-robin shards; empty shards removed |
| `orderStages(sources)` / `parseLeverStageMinutes(argv)` / `runStage(source, ctx)` / `runStagedScrape(...)` / `finalizeRun(...)` | — | BF-025: registry-order stages, `--lever-stage-min` parser (1-120, default 70), exported `runStage` / `StageResult`, the staged coordinator (one source per stage, Lever 1 worker with `leverDeadlineMs`, failure isolation), and the shared `executeShards` + `finalizeRun` merge/BF-017/publish tail |
| `runWorkerShard(workerId, slugs, perWorkerConcurrency, sources?, workerCount?)` *(private)* | L49 | `fork(Scraper.ts, ['--ipc-worker'])` (adds `-r ts-node/register` if needed), sends `{ workerId, workerCount, slugs, concurrency, sources }`, resolves on `worker_done`; rejects on `worker_error`, child `error`, or `exit` before a message |
| `runClusterScrape(argv = process.argv)` | L101 | Selects ACTIVE companies via `selectCompanies()` (`--lever-max-boards`), computes per-worker concurrency, runs shards in parallel, `mergeReports` + `saveMergedReport`; returns merged report or `null` |
| `require.main` guard | L148 | Exit 1 on failure |

### [ScraperCSV.ts](../src/core/ScraperCSV.ts) — CSV scraper (`npm run scrape:csv`)
| Symbol | Line | Description |
|---|---|---|
| `CONCURRENCY_LIMIT = 15` *(private)* | L19 | Adaptive limiter start value |
| `interface JobRecord` | L21 | CSV row: `company, title, link, publishedDate, location, department` |
| `fetchJobsForCompany(slug, tracker?, onRateLimit?, onSuccess?)` | L33 | `fetchAshbyBoardWithFallback(includeCompensation=false)`, forwards telemetry/limiter callbacks, maps to sanitized `JobRecord[]` |
| `escapeCSV(value)` | L81 | Strips `\x00`; quotes + doubles `"` when value has `,` `"` `\n` `\r` |
| `formatCSVRow(job)` | L93 | 6-column escaped CSV line |
| `uploadToGoogleDrive(path)` *(private)* | L107 | Wraps service-account `uploadWithOAuth(path, GOOGLE_DRIVE_FOLDER_ID)` |
| `scrapeToCSV()` | L115 | Orchestrator: stream to `output/jobs_<date>.csv`, save `csv_scrape` telemetry, optional `--upload-cloud` |
| `require.main` guard | L221 | `scrapeToCSV().catch(console.error)` (exit code 0 on failure) |

## `../src/discovery/`

### [CdxWorker.ts](../src/discovery/CdxWorker.ts) — `npm run discover`
| Symbol | Line | Description |
|---|---|---|
| `CDX_API_URL`, `COMMON_CRAWL_INDEX_URL` *(private)* | L13-14 | `http://web.archive.org/cdx/search/cdx`; `https://index.commoncrawl.org/CC-MAIN-2024-51-index` |
| `VALID_SLUG_REGEX`, `BLOCKLIST` *(private)* | L20-22 | `^[a-z0-9]+(?:-[a-z0-9]+)*$`; blocklist: login, api, feed, jobs, careers, admin, dashboard, search, assets, static, fonts, css, js, favicon, robots.txt, null, undefined, true, false, 0x, 100vh, 500ms, void, embed, application, apply, graphql, non-user-graphql, posting-api, sitemap.xml, manifest.json, health, status, privacy, terms, oauth, auth, webhook, webhooks, internal, nan |
| `isValidSlug(slug)` | L34 | **Shared validator** (length 2–50, regex, blocklist, not all digits); used by DbClean, ProcessCdxData |
| `fetchAshbyUrls(limit = 1000)` *(private)* | L55 | Wayback CDX call; returns URL strings, `[]` on error |
| `fetchCommonCrawlUrls()` | L79 | CommonCrawl JSONL index call (15 s timeout); returns URL strings, `[]` on error |
| `extractCompanySlug(url)` | L112 | First path segment → decode, lowercase, strip quotes → `isValidSlug` or `null` |
| `enrichCompanyMetadata(slug)` | L139 | `fetchOrganizationMetadata` → `company.update({ name?, logoUrl? })`; returns success boolean |
| `fetchWithRetry(fn, retries, delayOrOpts)` | — | Shared HTTP retry helper with exponential backoff, optional 429 `Retry-After` honoring, and custom 5xx backoff delays |
| `runDiscovery(options)` | — | Dispatches to Ashby, Greenhouse, or Lever (`runLeverDiscovery`) discovery based on `--source` |
| `require.main` guard | — | Reads `--source`, `--common-crawl`, `--enrich`, `--budget`, `--time-budget-min` |

### [LeverDiscovery.ts](../src/discovery/LeverDiscovery.ts) — Lever Wayback CDX Discovery (`--source=lever`)
| Symbol | Description |
|---|---|
| `extractLeverToken(rawUrl)` | Pure token extractor for `jobs.lever.co` URLs preserving case, `.`, `&`; rejects EU host, reserved segments, bad encodings |
| `loadLeverDiscoveryState(filePath?)` / `saveLeverDiscoveryState(state, filePath?)` | Reads/writes `backend/output/lever-discovery-state.json` safely without printing contents; missing/corrupt files start fresh |
| `harvestLeverWayback(state, options)` | Iterates `a…z`, `0…9` Wayback CDX prefixes with `showResumeKey`, `>= 1 s` pacing, 503/429 retry, two-char split fallback, and 50 % deadline |
| `selectLeverValidationCandidates(tokens, knownTokens, nowMs?)` | Orders unseeded candidates: never-checked first, then rejections (`empty`, `not_found`, `dead_board`, `error`) older than 30 days oldest-first |
| `runLeverDiscovery(options)` | Orchestrates Wayback harvest + `LeverClient.validateSite` (`<= 1 req/s`), `allocateCompanySlug` upsert, optional enrichment, and `$GITHUB_STEP_SUMMARY` output |

## `../src/enrichment/`

### [types.ts](../src/enrichment/types.ts) — Job Attribute Enrichment Types
| Symbol | Description |
|---|---|
| `AttrsConfidence` / `AttrsSource` | Confidence (`'high' \| 'low'`) and source (`'rules' \| 'model'`) union types |
| `EnrichmentInput` | Input shape `{ id, title, descriptionPlain }` consumed by extractors |
| `JobAttributes` | Extracted attributes `{ experienceMinYears, clearanceRequired, confidence, source, evidence }` |

### [version.ts](../src/enrichment/version.ts) — Enrichment Version Constant
| Symbol | Description |
|---|---|
| `ATTRS_VERSION` | Positive integer version (`2`) written to `Job.attrsVersion` once enriched (bumped in `BF-026` to re-process v1 rows) |

### [buckets.ts](../src/enrichment/buckets.ts) — Experience Filter Buckets
| Symbol | Description |
|---|---|
| `EXPERIENCE_BUCKETS` | Frozen ordered bucket list `['0-2', '3-5', '6-9', '10plus', 'unspecified']` |
| `ExperienceBucket` / `BucketRange` | Bucket union type and inclusive `{ min, max }` numeric range |
| `bucketRange(bucket)` | Maps numeric experience bucket (`0-2`, `3-5`, `6-9`, `10plus`) to min/max bounds |
| `bucketOf(years)` | Maps `null` or integer `>= 0` years to its `ExperienceBucket` (throws `RangeError` otherwise) |

### [text.ts](../src/enrichment/text.ts) — Description Text & Hash Helpers
| Symbol | Description |
|---|---|
| `getDescriptionText(metadata)` | Extracts `descriptionPlain` or lazily strips `descriptionHtml` via `sanitizeJobDescriptionPlain` |
| `hashDescription(text)` | Computes 64-char hex SHA-256 hash of whitespace-collapsed description text (for evidence checks & tests) |

### [rules/years.ts](../src/enrichment/rules/years.ts) — Years of Experience Rules
| Symbol | Description |
|---|---|
| `YearsResult` / `ExtractMinYearsOptions` | `{ value: number \| null, evidence: string \| null, ambiguous: boolean }` and optional `{ title?: string }` (checked only for multi-level cues, never for year numbers) |
| `extractMinYears(text, opts?)` | Pure line/section extractor over normalized description text; parses spelled-out and repeated-`years` ranges, ignores blurbs/money/age/hyphenated adjectives, marks multi-level postings ambiguous, and scopes unparsed-years checks per qualifying sentence |

### [rules/clearance.ts](../src/enrichment/rules/clearance.ts) — Security Clearance Rules
| Symbol | Description |
|---|---|
| `ClearanceResult` | `{ required: boolean, evidence: string \| null, ambiguous: boolean }` |
| `CLEARANCE_*` constants | Six frozen stateless lexicon exports (`CLEARANCE_FALSE_FRIENDS`, `CLEARANCE_STRONG_PATTERNS`, `CLEARANCE_NON_US_PATTERNS`, `CLEARANCE_WEAK_PATTERNS`, `CLEARANCE_NEGATION`, `CLEARANCE_PREFERRED`) stripping expanded non-security false friends first, matching `polygraph`/qualified `poly` without bare `poly`, and restoring weak bare `clearance` |
| `detectClearance(text)` | Sentence-scoped detector for US and allied security clearances stripping background/fingerprinting/child-abuse/physical/customs/regulatory false friends and respecting negations |
| `containsClearanceKeyword(text)` | False-friend-stripped predicate verifying a clearance keyword exists (for model evidence validation and prompt trimming) |

### [rules/index.ts](../src/enrichment/rules/index.ts) — Rules Combiner
| Symbol | Description |
|---|---|
| `extractAttributesByRules(input)` | Combines `extractMinYears(descriptionPlain, { title })` and `detectClearance(title + descriptionPlain)` into `JobAttributes` with `source: 'rules'` |

### [model/ModelClient.ts](../src/enrichment/model/ModelClient.ts) — Model Client Contract (E3, BF-027)
| Symbol | Description |
|---|---|
| `ModelAnswer` / `ModelClient` / `ModelUsage` | Structured classifier output shape, client interface (`classify`), and cumulative token/call counters |
| `ModelErrorKind` / `ModelCallError` | Safe redacted error wrapper (`responded` for `bad_json`/`blocked`; `fatal` for `400`/`401`/`402`/`403`/`404`) without leaking API keys or HTTP config |

### [model/prompt.ts](../src/enrichment/model/prompt.ts) — Model Prompt & Schema (E3, BF-027)
| Symbol | Description |
|---|---|
| `MODEL_DESCRIPTION_MAX_CHARS` / `SYSTEM_PROMPT` / `MODEL_RESPONSE_SCHEMA` | `6000`-char cap, verbatim classification prompt, and strict 4-field JSON Schema |
| `trimDescriptionForModel(text, maxChars?)` / `buildUserPrompt(input, maxChars?)` | Requirement-first line scorer (`2` years/clearance cues, `1` requirement sections, `0` other) preserving original order |

### [model/validate.ts](../src/enrichment/model/validate.ts) — Deterministic Answer Validation (E3, BF-027)
| Symbol | Description |
|---|---|
| `normalizeForMatch(s)` | NFKC, curly quote/dash normalization, whitespace collapse, and lowercase transform |
| `validateModelAnswer(input, answer)` | Rejects answers unless evidence substrings (6–300 chars), year tokens/words (`0–30`), clearance keywords, and unambiguous rules clearances all agree |

### [model/GeminiClient.ts](../src/enrichment/model/GeminiClient.ts) — Gemini REST Client (E3, BF-027)
| Symbol | Description |
|---|---|
| `DEFAULT_GEMINI_MODEL` / `GEMINI_ENDPOINT` / `MINIMAL_THINKING_MODELS` | `'gemini-3.1-flash-lite'`, v1beta `generateContent` endpoint, and minimal-thinking allowlist |
| `class GeminiClient` | Axios structured-output client using `x-goog-api-key`, `408`/`429`/`5xx`/timeout retries, `onRateLimit`, and token tracking |

### [model/modelStep.ts](../src/enrichment/model/modelStep.ts) — Model Enrichment Step (E3, BF-027)
| Symbol | Description |
|---|---|
| `MODEL_CONCURRENCY` / `ModelStopReason` / `ModelStep` | Concurrency-4 step (`name: 'model'`) routing only low-confidence rows under `maxCalls` and `deadlineAt`, cold-start fatal probe, and never-throw error degradation |
| `buildModelStep(env, opts)` | Env-gated step factory requiring both `GEMINI_ENABLED === 'true'` and non-empty `GEMINI_API_KEY` |

### [model/ModelEvalCli.ts](../src/enrichment/model/ModelEvalCli.ts) — Owner-Only Golden Eval CLI (E3, BF-027)
| Symbol | Description |
|---|---|
| `runModelEval(argv, env, deps?)` | Offline DB-free CLI comparing rules-only vs rules+validated-model precision/recall and token cost on the golden set |

### [step.ts](../src/enrichment/step.ts) — Step Contract & Registry
| Symbol | Description |
|---|---|
| `PickedJob` / `EnrichCounts` / `StepRunContext` | Picked row shape, shared run counters (incl. `modelTokensIn`/`modelTokensOut`), and batch context passed across steps |
| `EnrichmentStep` / `StepOptions` / `StepFactory` | Step interface (`name: 'rules' \| 'model'`, optional `exhausted`, `run`) and factory contract |
| `DEFAULT_STEP_FACTORIES` | Default factory list (`createRulesStep`, `buildModelStep`) |
| `buildSteps(opts, factories?)` | Instantiates non-null enabled steps in registry order |
| `isModelEnabled(steps)` / `hasModelStep(steps)` / `emptyCounts()` | Picking/counting helpers and zeroed counter constructor |

### [rulesStep.ts](../src/enrichment/rulesStep.ts) — Rules Pipeline Step
| Symbol | Description |
|---|---|
| `createRulesStep()` | Wraps `extractAttributesByRules` for batch execution and increments `rulesHigh` / `rulesLow` counters |

### [picker.ts](../src/enrichment/picker.ts) — Keyset SQL Picker
| Symbol | Description |
|---|---|
| `PickedJob` *(re-export)* | Canonical `PickedJob` type exported for external pipeline consumers |
| `pickJobsForEnrichment(prisma, opts)` | Keyset-paginated SQL query over `id > afterId` projecting only `descriptionPlain` or `descriptionHtml` |
| `countPickable(prisma, opts)` | Exact `COUNT(*)` using the shared `pickableWhere` SQL fragment |

### [writer.ts](../src/enrichment/writer.ts) — Raw-SQL Batch Writer
| Symbol | Description |
|---|---|
| `AttributeWrite` | Batch write payload `{ id, attrs, descHash, modelTried }` |
| `writeAttributes(prisma, rows)` | Parameterized `UPDATE "Job" ... FROM unnest(...)` touching only the 8 attribute columns while guarding `active` and `contentHash` |

### [run.ts](../src/enrichment/run.ts) — Enrichment Pass Runner
| Symbol | Description |
|---|---|
| `ENRICH_BATCH_SIZE` | Default batch size constant (`500`) |
| `StopReason` / `EnrichOptions` / `EnrichDeps` / `EnrichResult` | Runner configuration, injectable test deps, and result types (incl. `modelStoppedBy`) |
| `runEnrichment(prisma, opts, deps?)` | Executes sequential keyset batches under budget/`--max-jobs` limits, copies model tokens/stop reason, supports `--dry-run`, and counts `remaining` |

### [report.ts](../src/enrichment/report.ts) — Report & Step Summary
| Symbol | Description |
|---|---|
| `EnrichReport` | Version `'enrich-1'` JSON report schema (`run`, `counts` incl. `modelStoppedBy` and token totals, `remaining`, `descBytes`) |
| `writeEnrichReport(report, baseDir?)` | Writes `reports/<YYYY-MM>/enrich-<runId>.json` and `latest-enrich.json` (never writes `latest-error-report.json`) |
| `formatEnrichSummary(report)` | Renders the pinned Markdown summary tables (`Model stopped by`, `Model tokens in`/`out`) and `Backfill complete:` status line |

### [EnrichCli.ts](../src/enrichment/EnrichCli.ts) — `npm run enrich:jobs`
| Symbol | Description |
|---|---|
| `EnrichCliArgs` / `parseEnrichArgs(argv)` | Strict CLI flag parser (`--max-jobs`, `--all`, `--budget-min`, `--dry-run`, `--model-max-calls`) |
| `main(argv?)` | Entrypoint calling `dotenv.config`, running `runEnrichment`, writing reports, and appending `$GITHUB_STEP_SUMMARY` |
| `require.main` guard | Exits `0` on success (`budget`/`maxJobs`/`done`/`--dry-run`) or `1` with redacted DB error message |

## `../src/lib/`

### [ats/AtsClient.ts](../src/lib/ats/AtsClient.ts) — ATS Client Interface & Normalized Models
| Symbol | Description |
|---|---|
| `type AtsSource` | `'ashby' \| 'greenhouse' \| 'lever'` |
| `interface BoardRef` | `{ slug: string, source: AtsSource, atsToken: string }` |
| `interface NormalizedJob` | Neutral normalized job model with `externalId`, `legacyKey`, `title`, `salary`, `applyUrl`, etc. |
| `interface BoardFetchResult` | Result of board fetch with `fetchMode: 'primary' \| 'fallback' \| 'none'`, `jobs: NormalizedJob[]`, `notFound`, `rateLimited` |
| `interface CompanyMetadataResult` | Result of company metadata fetch with `status`, `name`, `logoUrl`, `retryAfterSeconds` |
| `interface CanonicalUrls` | Canonical `jobUrl`, `applyUrl`, `boardUrl` |
| `interface AtsClient` | Neutral client interface: `fetchBoard`, `fetchCompanyMetadata`, `canonicalUrls` |

### [ats/registry.ts](../src/lib/ats/registry.ts) — ATS Client Factory & Registry
| Symbol | Description |
|---|---|
| `DEFAULT_CLIENT_SOURCES` | Sources with eager client initialization (`['ashby', 'greenhouse']`) |
| `createAtsClient(source, leverOpts?)` | Factory instantiating `AshbyAtsClient`, `GreenhouseClient`, or `LeverClient` (accepting `LeverClientOptions` when `source === 'lever'`) |

### [ats/LeverClient.ts](../src/lib/ats/LeverClient.ts) — Lever ATS Adapter & Normalizer (BF-024)
| Symbol | Description |
|---|---|
| `normalizeLeverJob(raw, ref, issues?)` | Pure field mapping & validation converting a raw Lever posting to `NormalizedJob` (`legacyKey = lever:<uuid>`, `department -> team` fallback, commitment map, raw HTML body + `lists[]` + `salaryDescription` + `additional`, plain-unit salary excluding `one-time`, shared `resolveJobPlace`, `_normVersion: 2`) |
| `extractLeverLogo(html)` | Extracts header logo `<img alt="... logo">` URL hosted on `lever-client-logos.s3.*.amazonaws.com` (never `og:image`) |
| `class LeverClient implements AtsClient` | Serialized pacer (`minIntervalMs`, `initialDelayMs`, `timeoutMs`), `fetchBoard` (HTTP status 404/429 handling, `unexpected_body`, retry pacing), `validateSite` (`live \| empty \| not_found \| dead_board \| error`), `fetchCompanyMetadata`, `canonicalUrls` |

### [ats/place.ts](../src/lib/ats/place.ts) — Shared ATS Place & Employment Type Heuristics
| Symbol | Description |
|---|---|
| `US_STATE_CODE_SET` | Set of 2-letter US state and DC postal codes |
| `US_TEXT_REGEX` | Case-sensitive regex matching `United States`, `USA`, `US`, `U.S.` |
| `PlaceScope` / `ResolvedPlace` | Scope union (`'country' \| 'region-group' \| 'global' \| null`) and resolved place result shape |
| `placeScope(text, country)` | Classifies place breadth (`country`, `region-group` incl. `amer`, `global` incl. `distributed`, or `null`) |
| `parsePlace(text)` | Normalises qualifiers/prefixes/parens and parses `"City, Region, Country"` into `postal`, `country`, `region`, `city`, `scope` (with pair-keyed non-US city deny-list, `US_CITY_LIST`, `PREFIX_BLOCKED`, and US-wins multi-location scan) |
| `secondaryTexts(list)` | Extracts trimmed non-empty strings from string or `{ location }` secondary location entries |
| `resolveJobPlace(input)` | Single resolver merging primary text, secondary locations, structured postal address, and explicit ATS country ("US wins" across text candidates and structured US) |
| `inferEmploymentTypeFromTitle(title)` | Infers `Intern` / `PartTime` / `Contract` / `Temporary` from job titles |

### [ats/nonUsCities.ts](../src/lib/ats/nonUsCities.ts) — Pair-Keyed Known Non-US City Deny-List
| Symbol | Description |
|---|---|
| `NON_US_CITY_BY_CODE` | Map keyed by US state code (`IN`, `DE`, `IL`, `CO`, `GEORGIA`, `CA`) holding known foreign cities and target ISO country |
| `foldCityName(raw)` | NFD-strips diacritics, lower-cases, converts `-`/`_`/`.` to spaces, and collapses whitespace |
| `foreignCountryForCity(city, code)` | Returns foreign ISO country when `(city, code)` matches `NON_US_CITY_BY_CODE`, else `null` |

### [ats/slug.ts](../src/lib/ats/slug.ts) — Collision-Safe Company Slug Allocator
| Symbol | Description |
|---|---|
| `allocateCompanySlug(db, source, token)` | Reuses existing `(source, atsToken)` slug or allocates unique `companySlug(source, token)` with `-2`, `-3`... suffix on collision |

### [ats/AshbyAtsClient.ts](../src/lib/ats/AshbyAtsClient.ts) — Ashby ATS Adapter
| Symbol | Description |
|---|---|
| `normalizeAshbyJob(job, companySlug, sourceMode)` | Pure field mapping converting raw `AshbyJob` to `NormalizedJob` (uses `resolveJobPlace` across location, secondaryLocations, and `postalAddress`) |
| `class AshbyAtsClient implements AtsClient` | Implements `fetchBoard` via `fetchAshbyBoardWithFallback`, `fetchCompanyMetadata` via `fetchOrganizationMetadata`, and canonical URLs |

### [ats/GreenhouseClient.ts](../src/lib/ats/GreenhouseClient.ts) — Greenhouse ATS Adapter & Normalizer (BF-023)
| Symbol | Description |
|---|---|
| `normalizeGreenhouseJob(raw, ref, issues?)` | Pure field mapping & validation converting a raw Greenhouse job post to `NormalizedJob` (`legacyKey = greenhouse:<id>`, single-pass entity unescape, cents→units salary, `resolveJobPlace` + fuller-office refinement, `_normVersion: 2`) |
| `class GreenhouseClient implements AtsClient` | Implements `fetchBoard` (`GET /v1/boards/{token}/jobs?content=true&pay_transparency=true`), `fetchCompanyMetadata` (`GET /v1/boards/{token}`), and `canonicalUrls` |

### [ats/http.ts](../src/lib/ats/http.ts) — Shared ATS HTTP Retry & Failure Helpers
| Symbol | Description |
|---|---|
| `MAX_RETRY_AFTER_SECONDS = 10` | Maximum `Retry-After` delay cap in seconds |
| `isRetryableError(error)` | Returns `true` for HTTP 429/500/502/503/504 and `ECONNABORTED`/`ETIMEDOUT`/`ECONNRESET` |
| `parseRetryAfterSeconds(headers)` | Parses numeric or HTTP-date `Retry-After` header capped at 10 s |
| `computeRetryDelayMs(attempt, baseDelayMs, retryAfterSeconds)` | Computes retry delay using `Retry-After` or exponential backoff + jitter |
| `classifyFetchFailure(error, attempts)` | Classifies exhausted retry errors into `{ kind: 'http' \| 'timeout' \| 'network', status?, code?, attempts }` |

### [ats/source.ts](../src/lib/ats/source.ts) — ATS Source Mappings & Validation
| Symbol | Description |
|---|---|
| `SUPPORTED_ATS_SOURCES` | `['ashby', 'greenhouse', 'lever'] as const` |
| `API_SOURCES` | `['ashby', 'greenhouse'] as const` (gating public API and frontend filter) |
| `ATS_SOURCES` | Single source of truth registry table mapping sources to descriptors (db enum, label, slugPrefix, legacyKeyPrefix, apiName) |
| `toDbAts(source)` | Converts lowercase `AtsSource` to uppercase Prisma `DbAts` enum (`'ASHBY'`, `'GREENHOUSE'`, `'LEVER'`) |
| `toAtsSource(dbAts)` | Converts DB enum/string to `AtsSource`, defaulting to `'ashby'` |
| `isAtsSource(value)` | Type-guard checking whether string is a valid `AtsSource` |
| `parseAtsSources(raw)` | Parses comma-separated sources string, deduplicating and validating each against supported sources |
| `companySlug(source, token)` | Generates canonical company slug with prefix and source-specific character sanitization |
| `tokenFromSlug(slug)` | Extracts ATS board token by stripping non-empty registered prefix |
| `sourceFromSlug(slug)` | Resolves ATS source by matching non-empty registered prefix |

### [ats/urls.ts](../src/lib/ats/urls.ts) — Pure ATS URL Builders (No HTTP Imports)
| Symbol | Description |
|---|---|
| `jobUrl(source, token, externalId)` | Generates canonical public job posting URL |
| `boardUrl(source, token)` | Generates canonical public company board URL |
| `applyUrl(source, token, externalId)` | Generates canonical direct application URL |

### [AshbyClient.ts](../src/lib/AshbyClient.ts)
| Symbol | Line | Description |
|---|---|---|
| `BROWSER_HEADERS` | L13 | Chrome 131 `User-Agent`, `Accept`, `Accept-Language` to avoid WAF/bot 403s |
| `interface AshbyCompensationComponent` | L20 | `compensationType, interval?, currencyCode?, minValue?, maxValue?` |
| `interface AshbyJob` | L28 | Job shape (REST + GraphQL-mapped), incl. `compensation` and legacy `compensationTier` |
| `interface AshbyBoardFetchResult` | L54 | `{ slug, jobs, notFound, rateLimited?, source: 'rest'\|'graphql'\|'none', validationIssues? }` |
| `interface AshbyOrganizationMetadata` | L63 | `{ name?, logoUrl? }` |
| `GRAPHQL_URL`, `GRAPHQL_JOB_BOARD_QUERY` *(private)* | L68-70 | Hosted GraphQL endpoint and `ApiJobBoardWithTeams` query |
| `isRetryableError(error)` | L99 | `true` for HTTP 429/500/502/503/504 and `ECONNABORTED`/`ETIMEDOUT`/`ECONNRESET` |
| `extractSalary(job)` | L115 | `{ min, max, currency }` from `summaryComponents` → `compensationTiers` → legacy `compensationTier`, else `{}` |
| `fetchFromAshbyGraphQL(slug)` | L163 | POST to hosted GraphQL (10 s, no retry), maps postings/teams to `AshbyJob`, sanitizes; `{ boardExists, jobs }` |
| `fetchOrganizationMetadata(slug)` | L224 | GET hosted board HTML, parses `window.__appData.organization` → name + wordmark/square logo; `null` on failure |
| `fetchAshbyBoardWithFallback(slug, { includeCompensation = false, maxRetries = 2, baseDelayMs = 300 })` | L258 | REST GET (10 s) with backoff+jitter retries, `sanitizeJobBatch()`, GraphQL fallback on 404/403/400 |

### [Sanitizer.ts](../src/lib/Sanitizer.ts)
| Symbol | Line | Description |
|---|---|---|
| `interface ValidationIssue` | L9 | `{ companySlug, jobId, field, reason, action: 'filtered'\|'sanitized' }` |
| `interface SanitizeBatchResult` | L17 | `{ validJobs, issues }` |
| `INVALID_ID_VALUES`, `INVALID_ID_CHARS_REGEX`, `CONTROL_AND_NULL_REGEX`, `NULL_AND_SURROGATE_REGEX`, `HTML_ENTITIES` *(private)* | L23-32 | Placeholder ids (`null`, `undefined`, `nan`, `true`, `false`, `[object object]`); forbidden id chars (whitespace `< > ' " \ ? #`); control/null/lone-surrogate matchers; entity map |
| `decodeHtmlEntities(input)` | L46 | Decodes `&amp; &lt; &gt; &quot; &#39; &#x27; &apos; &nbsp;` |
| `sanitizeText(value)` | L56 | Non-string → `''`; control/null/surrogate → space; decode entities; collapse whitespace; trim |
| `sanitizeJobDescriptionHtml(html)` | L65 | Strips null/surrogates, `<script\|style\|iframe\|object\|embed>`, inline `on*=` handlers, neutralises `javascript:`/`vbscript:` `href`/`src`, replaces ≥1 KB base64 data URIs |
| `sanitizeJobDescriptionPlain(plain, fallbackHtml?)` | L85 | Uses plain text or tag-stripped sanitized HTML; removes control chars, normalises newlines |
| `sanitizeJobUrl(rawUrl, slug, jobId, isApplyUrl = false, onIssue?)` | L110 | Keeps valid `http(s)` (relative paths resolved against `https://jobs.ashbyhq.com`); otherwise canonical `https://jobs.ashbyhq.com/{slug}/{id}[/application]` and calls `onIssue` |
| `sanitizePublishedDate(rawDate)` | L156 | Leading `YYYY-MM-DD` if parseable, else `undefined` |
| `sanitizeJsonMetadata(value)` | L169 | Recursive JSON-safe copy: strips null/surrogates, non-finite numbers → `null`, drops `undefined`/functions/symbols, sanitizes nested `descriptionHtml`/`descriptionPlain` |
| `validateAndSanitizeJob(rawJob, slug, issues = [])` | L212 | Filters non-objects, bad ids (empty, >128 chars, placeholder, forbidden chars), empty/placeholder titles; sanitizes fields/URLs/metadata; `isRemote` also true when location contains "remote" |
| `sanitizeJobBatch(rawJobs, slug)` | L314 | Non-array → issue; filters duplicate ids; returns `{ validJobs, issues }` |

### [ErrorTracker.ts](../src/lib/ErrorTracker.ts)
| Symbol | Line | Description |
|---|---|---|
| `interface RecordedErrorEvent` | L11 | `{ timestamp, category: 'api_error'\|'graphql_fallback'\|'validation_issue'\|'db_error', companySlug, jobId?, field?, message, actionTaken, samplePayload? }` (`api_error` is currently never emitted) |
| `interface RunTelemetrySummary` | L22 | `runId, mode, startedAt, completedAt, durationSeconds` + 9 counters |
| `interface ErrorReportDocument` | L39 | `{ schemaVersion: '1.0', summary, events }` |
| `MAX_EVENTS_STORED = 500` *(private)* | L45 | Event cap (per tracker and per merged report) |
| `export class ErrorTracker(mode = 'db_scrape')` | L50 | Public counters: `companiesAttempted, companiesWithJobs, companiesNotFound, graphqlFallbacksUsed, rateLimitsEncountered, jobsCollected, jobsSanitized, jobsFilteredOut, dbErrors` |
| `recordEvent(event)` | L78 | Adds timestamped event unless cap reached |
| `recordValidationIssues(issues)` | L89 | `filtered` → `jobsFilteredOut++`, else `jobsSanitized++`; records a `validation_issue` event each |
| `buildReport()` | L111 | Builds `ErrorReportDocument` (`runId: run_<startMs>`) |
| `saveReport(outputDir = <cwd>/output)` | L138 | Writes `error-report_<YYYY-MM-DD>.json` + `latest-error-report.json`; returns latest path or `null` |
| `static mergeReports(reports, startedAtMs, mode = 'db_scrape')` | L162 | Sums counters across worker reports, concatenates events (≤500), `runId: cluster_run_<ms>` |
| `static saveMergedReport(report, outputDir?)` | L216 | Same file outputs as `saveReport` for a merged report |

### [Concurrency.ts](../src/lib/Concurrency.ts)
| Symbol | Line | Description |
|---|---|---|
| `interface AdaptiveLimiterOptions` | L7 | `minConcurrency?` (default 2), `recoveryThreshold?` (default 25), `defaultCooldownMs?` (default 2000) |
| `interface AdaptiveLimiter` | L13 | Callable `limit(fn)` plus `onRateLimit(cooldownMs?)`, `onSuccess()`, `getConcurrency()`, `getActiveCount()` |
| `createLimiter(concurrency, options?)` | L27 | p-limit-style queue (CommonJS-friendly); `onRateLimit` halves concurrency (≥ min) and pauses dispatch for the cooldown (timer `unref`'d); `onSuccess` +1 after N consecutive successes; task errors propagate to the caller |
| `chunk(array, size)` | L109 | Splits an array into fixed-size chunks — **unused** in `../src/` (tested only) |

### [Redis.ts](../src/lib/Redis.ts)
| Symbol | Line | Description |
|---|---|---|
| `redisUrl` *(private)* | L26 | `REDIS_URL` or `redis://localhost:6379` (module calls `dotenv.config()`) |
| `redis` | L52 | ioredis client, `lazyConnect: true`; `retryStrategy` returns `min(times*50, 2000)` ms (linear 50/100/150) and gives up after 3 retries |
| `error` handler | L80 | Silences `ECONNREFUSED`, logs other errors |

### [GoogleDriveOAuth.ts](../src/lib/GoogleDriveOAuth.ts) (service account)
| Symbol | Line | Description |
|---|---|---|
| `SCOPES`, `CREDENTIALS_PATH` *(private)* | L12-13 | `…/auth/drive`; `apikeys/google-credentials.json` |
| `authorize()` *(private)* | L18 | JWT auth from credentials file; `null` (with setup help) if missing |
| `uploadWithOAuth(filePath, folderId?)` | L49 | `files.create` as `text/csv`, `supportsAllDrives`; returns link or `null` (quota hint on failure); throws if JWT `authorize()` fails |
| `listFiles()` | L107 | Logs first 10 files (debug) |

### [GoogleDriveUserOAuth.ts](../src/lib/GoogleDriveUserOAuth.ts) (user OAuth2)
| Symbol | Line | Description |
|---|---|---|
| `SCOPES`, `CREDENTIALS_PATH`, `TOKEN_PATH` *(private)* | L21-23 | `…/auth/drive.file`; `apikeys/oauth-credentials.json`; `apikeys/oauth-token.json` |
| `getAuthenticatedClient()` *(private)* | L28 | Loads creds/token, refreshes expired token, else starts consent |
| `getNewToken(client)` *(private)* | L79 | Terminal consent flow (interactive; unsuitable for unattended cron on first run) |
| `askQuestion(q)` *(private)* | L110 | readline prompt helper |
| `uploadWithUserOAuth(filePath, folderId?)` | L128 | Upload owned by the user; MIME by extension |
| `listUserFiles()` | L183 | Logs 10 most recently modified files with owner |

## `../src/database/`

### [DbMenu.ts](../src/database/DbMenu.ts) — `npm run db:menu`
No exports; **runs on import** (L244-245). *(private)* `MENU` (L16), `showDashboard` (L34), `showJobsPerCompany` (L51, top 15),
`showTopSalaries` (L70, top 10), `searchJobs` (L97, 10 rows, case-insensitive), `showLocations` (L133, top 10),
`showGhostCompanies` (L161), `runSqlQuery` (L184, `$queryRawUnsafe`, 50 rows shown), `prompt` (L214, menu loop, option 8 exits).

### [DbInspect.ts](../src/database/DbInspect.ts) — `npm run db:inspect`
No exports; **runs on import** (L66). *(private)* `inspectDatabase()` (L14) — `information_schema` tables/columns + `COUNT(*)` (skips `_`-prefixed tables).

### [DbClean.ts](../src/database/DbClean.ts) — `npm run db:clean`
| Symbol | Line | Description |
|---|---|---|
| `cleanDatabase()` | L15 | Finds companies failing `isValidSlug`; dry-run unless `--execute`, then deletes their jobs, then the companies |
| `require.main` guard | L76 | Safe to import |

## `../src/utils/`

| File | Symbol | Line | Description |
|---|---|---|---|
| [Seed.ts](../src/utils/Seed.ts) | `loadTargetSlugs(useExtractedFile = false)` | L17 | `extracted-slugs.json` (cwd) when flag set and file is an array, else `TARGET_COMPANIES` |
| | `seed({ useExtractedSlugs? })` | L33 | Memory diff vs existing slugs, then `company.createMany({ status: 'ACTIVE' }, skipDuplicates)` |
| | `require.main` guard | L70 | Reads `--all` |
| [SeedGreenhouse.ts](../src/utils/SeedGreenhouse.ts) | `parseSeedGreenhouseTokens(argv)` | L26 | Parses comma-separated token list from CLI args or falls back to `CURATED_GREENHOUSE_BOARDS` |
| | `seedGreenhouse(options?)` | L53 | Validates each token via `GreenhouseClient.fetchCompanyMetadata` and upserts `Company` (`slug = gh--<token>`, `source = GREENHOUSE`) by `source_atsToken` |
| [SeedLever.ts](../src/utils/SeedLever.ts) | `LEVER_TOKEN_REGEX`, `parseLeverSeedTokens(args)` | L15-28 | Case-preserving Lever token validator and CLI parser (falls back to `CURATED_LEVER_BOARDS`) |
| | `seedLever(options?)` | L64 | Validates `'live'` status via `LeverClient.validateSite`, allocates `lv--<sanitized>` slug with `allocateCompanySlug()`, and upserts `Company` (`source = LEVER`) by `source_atsToken` |
| [ProcessCdxData.ts](../src/utils/ProcessCdxData.ts) | `processRawCDXData(rows)` (exported at L131) | L17 | Filters raw CDX rows to valid slugs, prints `TARGET_COMPANIES` block, writes `extracted-slugs.json`, returns sorted slugs |
| | `inputFile` *(private)* | L11 | `process.argv[2]`, read at module load |
| | `require.main` guard | L119 | Reads/parses the input file, or prints usage |
| [Verify.ts](../src/utils/Verify.ts) | `interface DbVerificationReport` | L11 | 12 count/integrity fields |
| | `verifyDatabase()` | L29 | Table/status counts, top-15 companies, 500-job integrity sample, top-5 USD salaries → report |
| | `require.main` guard | L132 | Exit 1 on error |

## `../src/config/`

- [Companies.ts](../src/config/Companies.ts) — `TARGET_COMPANIES: string[]` (L10): `deel`, `remote`, `reddit`, `multiverse`, `1password`, `abridge`, `go-augment` (`go-augment` exercises the GraphQL fallback). Note: at time of analysis `remote` returned 404 and `deel`/`reddit` returned 0 jobs from Ashby.
- [GreenhouseBoards.ts](../src/config/GreenhouseBoards.ts) — `CURATED_GREENHOUSE_BOARDS: readonly string[]`: `discord`, `figma`, `gitlab`, `airbnb`, `stripe`.
- [LeverBoards.ts](../src/config/LeverBoards.ts) — `CURATED_LEVER_BOARDS: readonly string[]`: `spotify`, `palantir`, `zoox`, `matchgroup`, `outreach`.

## `../scripts/`

| File | Symbol | Line | Description |
|---|---|---|---|
| [GenerateDocs.ts](../scripts/GenerateDocs.ts) (`npm run docs:generate`) | `FunctionDoc`, `FileDoc` *(private interfaces)* | L10-16 | Parsed doc shapes |
| | `getFileIcon(path)` | L27 | Icon/colour by path keyword |
| | `EXCLUDED_DIRS` | L46 | `node_modules, dist, .git, docs, output, .vscode, apikeys` |
| | `discoverFiles(dir)` | L49 | Recursive `.ts` (non-`.d.ts`) / `.prisma` file finder |
| | `parseJSDoc(content)` | L85 | File `@file/@summary/@tags` + function-level summaries |
| | `parsePrismaSchema(content)` | L177 | Models + fields |
| | `generateHTML(docs)` / `generateTreeHTML(docs)` | L225 / L423 | Builds the explorer page and file tree |
| | `main()` | L491 | Writes `backend/docs/project-explorer.html`; **runs on import** (L545), no exports |
| [generate-readme.ts](../scripts/generate-readme.ts) (no npm script) | `interface JobRow` | L10 | Parsed CSV row |
| | `sanitizeMarkdownCell(text)` | L22 | Newlines → space, `\|` → `\\|` (backslash-escaped pipe) |
| | `parseCSV(content)` | L32 | Quote-aware CSV parser (skips header/blank lines) |
| | `generateMarkdownTable(jobs)` | L78 | `JOBS.md` table with truncation and safe links |
| | `main()` *(private)* | L109 | Newest `output/jobs_*.csv` → `JOBS.md`; `require.main` guard L141 |
| [BuildJobAttributeFixtures.ts](../scripts/BuildJobAttributeFixtures.ts) | `parseArgs` / `sha256` / `main` | — | Fetches live postings via production ATS normalizers into `backend/tests/fixtures/job-attributes/{jobs,labels}.json` (manual script, never run in CI) |

## Coding Conventions

- PascalCase file names for modules (`Scraper.ts`, `DbMenu.ts`); kebab-case for some scripts (`generate-readme.ts`).
- Every file starts with a JSDoc block: `@file`, `@summary`, `@tags` (consumed by `GenerateDocs.ts`). Exception:
  `GoogleDriveUserOAuth.ts` has no `@tags`, and its functions (and `processRawCDXData`) lack `@summary`.
- Every function/method/class gets a JSDoc `@summary` (ESLint `jsdoc/require-jsdoc` warns otherwise; ESLint only lints `src/`).
- Emoji-rich console logging; no logging library.
- `any` is allowed (`@typescript-eslint/no-explicit-any: off`); unused vars prefixed `_` are ignored.
