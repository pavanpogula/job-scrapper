# 04 · CLI Commands (Entry Points)

All scripts run through `npx ts-node` — no build required. Pass extra args after `--`, e.g. `npm run db:clean -- --execute`.
Every flag below is parsed with a plain `process.argv.includes(...)` / `startsWith(...)` check (`process:cdx` reads the
positional `process.argv[2]`) — there is no argument
parser, so unknown flags are silently ignored and typos (e.g. `--excute`) fall back to the default behaviour.

## Summary Table

| Command | Entry file | Needs DB | Needs Redis | Network | Writes | Exit code on failure |
|---|---|:-:|:-:|---|---|---|
| `npm run seed [-- --all]` | `src/utils/Seed.ts` | ✅ | — | — | `Company` rows | 0 (`.catch(console.error)`) |
| `npm run seed:greenhouse [-- token1,token2]` | `src/utils/SeedGreenhouse.ts` | ✅ | — | Greenhouse Board API | `Company` rows (`gh--<token>`, `source=GREENHOUSE`) | 1 |
| `npm run seed:lever [-- token1,token2]` | `src/utils/SeedLever.ts` | ✅ | — | Lever Postings API + Hosted HTML | `Company` rows (`lv--<sanitized>`, `source=LEVER`) | 1 |
| `npm run discover [-- --source=ashby\|greenhouse\|lever] [-- --common-crawl] [-- --enrich] [-- --budget=N\|all] [-- --time-budget-min=M]` | `src/discovery/CdxWorker.ts` (`LeverDiscovery.ts`) | ✅ | — | CommonCrawl / Wayback CDX / Lever API | `Company` rows + `output/lever-discovery-state.json` | 1 |
| `npm run process:cdx -- <file.json>` | `src/utils/ProcessCdxData.ts` | — | — | — | `./extracted-slugs.json` (CWD) | non-zero only on thrown read/parse error |
| `npm run scrape [-- --sources=s1,s2] [-- --slugs=a,b] [-- --lever-max-boards=N]` | `src/core/Scraper.ts` | ✅ | optional | Ashby / Greenhouse / Lever APIs | `Job`, `Department`, `Location`, `Company.status`, Redis `job:*:hash`, `output/latest-error-report.json`, `output/error-report_YYYY-MM-DD.json` | 1 |
| `npm run scrape:parallel [-- --workers=N] [-- --sources=s1,s2] [-- --slugs=a,b] [-- --lever-max-boards=N\|all] [-- --staged [-- --lever-stage-min=N]]` | `src/core/ClusterScraper.ts` (forks `Scraper.ts --ipc-worker`) | ✅ | optional | Ashby / Greenhouse / Lever APIs | same as `scrape`, report merged across workers | 1 |
| `npm run scrape:csv` | `src/core/ScraperCSV.ts` | ✅ (read) | — | Ashby REST (+ GraphQL fallback) | `output/jobs_YYYY-MM-DD.csv`, `output/latest-error-report.json`, `output/error-report_YYYY-MM-DD.json` | 0 (`.catch(console.error)`) |
| `npm run scrape:csv -- --upload-cloud` | same | ✅ (read) | — | Ashby + Google Drive | CSV + Drive file (service account) | 0 |
| `npm run db:menu` | `src/database/DbMenu.ts` | ✅ | — | — | read-only (unless raw SQL in option 7 mutates!) | 0 |
| `npm run db:inspect` | `../src/database/DbInspect.ts` | ✅ | — | — | read-only | 0 (errors caught & logged) |
| `npm run db:clean` | `../src/database/DbClean.ts` | ✅ | — | — | nothing (dry run) | 0 (errors caught & logged) |
| `npm run db:clean -- --execute` | same | ✅ | — | — | **deletes** `Job` + `Company` rows with invalid slugs | 0 |
| `npm run db:backfill-source` | `src/database/BackfillSource.ts` | ✅ | — | — | backfills `externalId` & `atsToken`, creates unique indexes | 1 |
| `npm run source:deactivate -- <source> [--dry-run] [--i-know]` | `src/database/SourceDeactivate.ts` | ✅ | — | — | deactivates all active jobs for source (`active=false`) | 1 |
| `npm run enrich:companies [-- --concurrency=N] [-- --limit=N] [-- --force] [-- --sources=s1,s2]` | `../src/utils/EnrichCompanies.ts` | ✅ | — | Ashby / Greenhouse / Lever boards | updates `Company.name`, `Company.logoUrl` & `lastEnrichedAt` | 1 |
| `npm run enrich:jobs [-- --max-jobs=N\|--all] [-- --budget-min=M] [-- --dry-run] [-- --model-max-calls=N]` | `src/enrichment/EnrichCli.ts` | ✅ | — | — | updates `Job` attribute columns via raw SQL (`updatedAt` untouched) + `output/latest-enrich.json` & `output/reports/<YYYY-MM>/enrich-<runId>.json` | 1 |
| `npm run verify` | `../src/utils/Verify.ts` | ✅ | — | — | read-only (console report) | 1 |
| `npm run audit:location` | `src/utils/LocationAuditCli.ts` | ✅ (read) | — | — | read-only (Markdown tables to stdout + `$GITHUB_STEP_SUMMARY`) | 1 |
| `npm run api:start` | `../src/api/Server.ts` | ✅ | — | — | HTTP server on port 3001 with rate limiting and static UI serving | 1 |
| `npm run prisma:studio` | Prisma CLI (`npx prisma studio`) | ✅ | — | — | GUI (can edit rows) | — |
| `npm run docs:generate` | `../scripts/GenerateDocs.ts` | — | — | — | `backend/docs/project-explorer.html` | 0 (`.catch(console.error)`) |
| `npm run lint` / `npm run lint:fix` | `npx eslint ../src/ --ext .ts [--fix]` | — | — | — | (`lint:fix`: rewrites `../src/` files) | non-zero only on lint **errors** (warnings pass) |
| `npm test` | `jest` (`jest.config.js`) | — (Prisma mocked) | — (mocked) | — (axios mocked) | nothing | non-zero on failing test |
| `npx tsc --noEmit -p .` | TypeScript compiler | — | — | — | nothing (type-check `../src/**/*` only) | non-zero on type error |
| `npx ts-node scripts/generate-readme.ts` | *(no npm script)* | — | — | — | `JOBS.md` (repo root) | 1 if no `jobs_*.csv`; otherwise 0 |

Prisma CLI (not wrapped): `npx prisma generate`, `npx prisma db push` (no `prisma/migrations/` folder exists — the schema
is synced with `db push`, not `migrate`).

Verification gate used by `AGENTS.md`: `npx tsc --noEmit -p . && npm run lint && npm test`
(at the 2026-10-22 analysis: 16 suites / 79 tests passing).

---

## Details

### `npm run seed [-- --all]` — `src/utils/Seed.ts`
- Flag: `--all` → reads `extracted-slugs.json` from `process.cwd()` (`loadTargetSlugs(true)`). Without the flag (or if
  the file is missing / not a JSON array) it **silently falls back** to `TARGET_COMPANIES` in `src/config/Companies.ts`
  (currently 7 slugs: `deel`, `remote`, `reddit`, `multiverse`, `1password`, `abridge`, `go-augment`).
- 1× `company.findMany({ select: { slug } })` → in-memory diff → 1× `company.createMany({ skipDuplicates: true })`
  with `name = slug`, `status = 'ACTIVE'`.
- Output: `📊 Found N existing companies in DB.`, `📝 Found M NEW companies to insert.`, `✅ Seed complete.` — or
  `✅ No new companies to add.`
- Prereq: `DATABASE_URL`, tables created (`npx prisma db push`).

### `npm run seed:greenhouse [-- discord,figma,gitlab,airbnb,stripe]` — `src/utils/SeedGreenhouse.ts`
- Positional or `--tokens=` argument: comma-separated list of Greenhouse board tokens. Defaults to `CURATED_GREENHOUSE_BOARDS` in `src/config/GreenhouseBoards.ts` (`discord`, `figma`, `gitlab`, `airbnb`, `stripe`).
- Validates each token against `GET https://boards-api.greenhouse.io/v1/boards/{token}` via `GreenhouseClient.fetchCompanyMetadata(token)`.
- When `status === 'ok'`, upserts `Company { slug: 'gh--' + token, source: 'GREENHOUSE', atsToken: token, name, status: 'ACTIVE' }` by `source_atsToken`. Skips `not_found` or `error` boards.
- Not run in CI; for local throwaway DB testing before G6 production enablement.

### `npm run seed:lever [-- spotify,palantir,zoox,matchgroup,outreach]` — `src/utils/SeedLever.ts`
- Positional or `--tokens=` argument: comma-separated list of case-sensitive Lever site tokens (`/^[A-Za-z0-9][A-Za-z0-9._&-]{0,79}$/`). Defaults to `CURATED_LEVER_BOARDS` in `src/config/LeverBoards.ts` (`spotify`, `palantir`, `zoox`, `matchgroup`, `outreach`).
- Validates each token via `LeverClient.validateSite(token)` (both Postings API and hosted HTML board must succeed and have jobs — skips `'empty'`, `'not_found'`, `'dead_board'`, and `'error'`).
- Allocates a permanent collision-free slug via `allocateCompanySlug(db, 'lever', token)` (`lv--<sanitized>`, preserving exact `atsToken`), fetches metadata (name + header logo URL), and upserts `Company` by `source_atsToken`.
- Not run in CI; for local throwaway DB testing before L5 production enablement.

### `npm run discover [-- --source=ashby|greenhouse|lever] [-- --common-crawl] [-- --enrich] [-- --budget=N|all] [-- --time-budget-min=M]` — `src/discovery/CdxWorker.ts` (`LeverDiscovery.ts`)
- Flags:
  * `--source=ashby|greenhouse|lever` (default `ashby`): select ATS discovery mode.
  * `--common-crawl`: in Ashby mode, also queries CommonCrawl index (`CC-MAIN-2024-51`).
  * `--enrich`: fetches and updates display name and company logo (for Lever, fetched on insert only while time remains; otherwise `enrich:companies` fills it later).
  * `--budget=N|all`: how many candidate tokens to validate this run (positive integer or `all`; applies to `greenhouse` and `lever`, default `500`).
  * `--time-budget-min=M`: total time budget in minutes (`1–120`; applies to `greenhouse` default `20` and `lever` default `100`). Invalid `--budget` or `--time-budget-min` exits `1`.
- **Ashby Mode (`--source=ashby`, default):**
  * Queries Wayback CDX (`http://web.archive.org/cdx/search/cdx`, `url=jobs.ashbyhq.com/*`, `collapse=urlkey`, `limit=1000`).
  * Slugs go through `extractCompanySlug()` → `isValidSlug()`; upserted sequentially (`source: 'ASHBY'`).
  * With `--enrich`, fetches `https://jobs.ashbyhq.com/{slug}` HTML for name and logo.
- **Greenhouse Mode (`--source=greenhouse`):**
  * Discovers latest Common Crawl crawl id from `https://index.commoncrawl.org/collinfo.json` (fallback `CC-MAIN-2024-51`).
  * Queries Common Crawl paged CDX index across 4 hosts (`job-boards.greenhouse.io`, `boards.greenhouse.io`, `job-boards.eu.greenhouse.io`, `boards.eu.greenhouse.io`) with `showNumPages=true` and `page=0..N-1` with 504 retry and prefix fallbacks.
  * Extracts tokens via `extractGreenhouseToken()` (including `embed/job_board?for=<token>`), enforces regex `^[a-z0-9][a-z0-9_-]{1,59}$`.
  * Filters out tokens already in DB (`source: 'GREENHOUSE'`). Validates at most 500 new tokens per run by default, 5 at a time (a 429 slows all of them down). Stops cleanly at the 20-minute time budget. Example for a full local pass: `npm run discover -- --source=greenhouse --enrich --budget=all --time-budget-min=40`.
  * Validates with `GET https://boards-api.greenhouse.io/v1/boards/{token}` at ≤ 5 concurrent (200 → upsert `gh--<token>`, 404 → drop, 429 → back off).
  * With `--enrich`, fetches the board's own uploaded logo from the hosted board HTML (`og:image` or header `<img>`), accepted only when it is on the Greenhouse logo path; banners on other CDNs are ignored (initials shown).
  * Prints discovery summary to console and appends to `$GITHUB_STEP_SUMMARY` when running in GitHub Actions.
  * Discovered Greenhouse boards stay hidden from public company APIs and Redis cache until jobs are scraped.
- **Lever Mode (`--source=lever`, `src/discovery/LeverDiscovery.ts`):**
  * Defaults: `--time-budget-min=100` (100 min: harvest gets at most 50 %, validation gets the rest), `--budget=500`.
  * Harvests Wayback CDX across prefixes `a…z`, `0…9` (`url=jobs.lever.co/{p}&matchType=prefix&fl=original&collapse=urlkey&from=<currentYear-2>&limit=20000&showResumeKey=true`), continuing via `&resumeKey=<key>` at `>= 1 s` pacing with 3× 30–60 s retries (`503`/`504`/timeout), `429 Retry-After`, and one-level split into two-character prefixes (`a0…a9`, `aa…az`, `a-`, `a.`, `a_`, `a%26`) on persistent failure.
  * Extracts case-preserving tokens via `extractLeverToken()` (rejects `jobs.eu.lever.co`, reserved segments, and malformed encodings).
  * Resumes harvest progress (`nextPrefix`, `resumeKey`) and validation history (`outcome`, `checkedAt`) from `backend/output/lever-discovery-state.json` (missing/corrupt starts fresh at `a`; never printed). When all prefixes complete, sets `completedAt` and starts the next cycle from `a` on the following run.
  * Excludes tokens already in DB (`source = 'LEVER'`, exact `atsToken`), then validates never-checked tokens first followed by rejections (`empty`/`not_found`/`dead_board`/`error`) older than 30 days (oldest first) via `LeverClient.validateSite()` (`<= 1 req/s`, concurrency `1`).
  * Seeds **only** `'live'` sites (API `>= 1` posting **and** board page HTTP `200`) with permanent collision-safe `lv--<sanitized>` slugs via `allocateCompanySlug()`, upserted by `(source, atsToken)` (`status = 'ACTIVE'`). Discovered empty Lever boards stay hidden from public endpoints until L5 scraping fills them.
  * Prints console summary and appends Markdown summary (`Harvest complete: yes/no`, prefixes queried/failed, Wayback rows read, unique tokens found, already known, validated, live, empty, not_found, dead_board, errors, left by budget/time) to `$GITHUB_STEP_SUMMARY`.

### `npm run process:cdx -- <path>` — `src/utils/ProcessCdxData.ts`
- Positional arg: `process.argv[2]` = path to a raw CDX JSON file (array-of-arrays, `[["original"],["url"],...]`).
- Without a path: prints usage (which still references the old name `process-cdx-data.ts`) and exits 0.
- Filters: header row, bare root URL, `.well-known*`, `$`/`%` prefixes, wildcards, pure numbers, UUIDs, ≥20-char hex
  strings, CSS values (`100vh`, `500ms`…), length < 2, then `isValidSlug()`.
- Output: valid-slug count, a `TARGET_COMPANIES = [...]` code block on stdout (prompt still says
  `src/config/companies.ts` — real file is `Companies.ts`), rejected count; writes **sorted** `extracted-slugs.json`
  to the **current working directory** (not repo root if run elsewhere).
- No DB access (but it imports `CdxWorker.ts`, which constructs an unused `PrismaClient`).

### `npm run scrape` — `src/core/Scraper.ts`
- Flags:
  * `--sources=ashby[,greenhouse,lever]`: comma-separated ATS sources to scrape (default: `ashby`). Unknown source exits 1. Enabling `lever` instantiates `LeverClient` lazily.
  * `--slugs=slug1,slug2`: explicit list of company slugs to scrape. Unknown or disabled-source slugs are skipped with error tracker events. Bypasses `--lever-max-boards`.
  * `--lever-max-boards=N`: positive integer cap on Lever boards scraped per run (default `600`), selected oldest `lastCheckedAt` first (`nulls: 'first'`).
  * `--staged`: opt-in staged mode (BF-025). Runs each enabled source as its own stage in registry order (ashby, greenhouse, lever), then publishes the cache once. A failed stage does not stop later stages, but any failed worker still skips the publish and exits 1 (BF-017). Without the flag nothing changes. The Lever stage always uses 1 worker.
  * `--lever-max-boards=all`: no Lever cap. In staged mode the default cap is `3000`; outside staged mode it stays `600`.
  * `--lever-stage-min=N`: staged only, whole minutes 1-120 (default `70`). The Lever stage stops starting boards at `N - 5` minutes (at least 1 minute) and its worker watchdog is `N + 5` minutes. Invalid values exit 1; without `--staged` the flag is ignored with a warning.
  * Example: `npm run scrape:parallel -- --staged --sources=ashby,greenhouse,lever --workers=4 --skip-publish`
  * `--ipc-worker`: internal (used by `scrape:parallel`): waits for IPC message `{ workerId, workerCount, slugs, concurrency, sources }`, scrapes assigned shard with `leverMinIntervalMs = 1000 * workerCount` and staggered `leverInitialDelayMs = (workerId - 1) * 1000`, replies `worker_done` / `worker_error`.
- Scrapes every `Company` with `status = 'ACTIVE'` matching enabled sources. Concurrency 15 (adaptive per-source limiter; `lever` forced to concurrency 1 + serialized pacer + `leverDeadlineMs` default 11m), DB batch 100.
- Startup pre-warm: loads all `Department`/`Location` rows into memory and the distinct `companySlug`s that have
  `active = true` jobs (used to skip the stale-job `updateMany` for companies that never had jobs).
- Per company: dispatches to registered `AtsClient` (`fetchBoard(boardRef)`). For Ashby: `GET https://api.ashbyhq.com/posting-api/job-board/{atsToken}?includeCompensation=true` with retry, GraphQL fallback on `404/403/400`; 404 after fallback counts as a NOT_FOUND strike (threshold 3, in-memory per run); successful fetch → `deactivateStaleJobs()`.
- Logs: start banner (company count, concurrency, batch size, `Redis: ✅ Connected` / `⚠️ Disabled`);
  `✅ slug: N jobs (M changed)` per company **only when ≤ 50 companies are scraped**; `[Sanitizer] slug: filtered N…`
  warnings; `📊 Progress: X/Y companies | J jobs found (concurrency: C)` **every 50 companies** and at the end;
  `📦 Flushing remaining jobs to database...`; `✅ Scrape complete in Ns`; `Companies: N | Jobs processed: M`;
  `📋 Telemetry & Error Report: <path>`.
- Exit code 1 on unhandled error (after `prisma.$disconnect()`).

### `npm run scrape:parallel [-- --workers=N]` — `src/core/ClusterScraper.ts`
- Flags:
  * `--workers=N` (integer ≥ 1; invalid values ignored). Default = `min(4, max(2, os.cpus().length))`. The result is capped at the number of active companies (`resolveWorkerCount()`).
  * `--sources=ashby[,greenhouse,lever]`: comma-separated ATS sources (default: `ashby`). Unknown source exits 1.
  * `--slugs=slug1,slug2`: explicit list of company slugs to scrape across workers (bypasses `--lever-max-boards`).
  * `--lever-max-boards=N`: positive integer cap on Lever boards selected by the coordinator per run (default `600`, oldest `lastCheckedAt` first).
- Loads `ACTIVE` companies filtered by enabled sources once via `selectCompanies()`, disconnects Prisma, splits them with source interleaving round-robin (`partitionSlugs()`), passes `workerCount` so Lever workers stay ≤ 1 req/s aggregate, and forks one child per
  shard: `fork(path.join(__dirname, 'Scraper.ts'), ['--ipc-worker'], { execArgv, stdio: [..., 'ipc'] })`, where `execArgv`
  reuses `process.execArgv` if it already contains `ts-node`, otherwise appends `-r ts-node/register`.
- Per-worker HTTP concurrency: **12** when > 100 active companies, otherwise `max(5, ceil(20 / shards))`.
- Each worker has its own Prisma client, Redis connection and department/location caches (cross-process `P2002` races
  are recovered via `findUnique`).
- Merges the returned reports via `ErrorTracker.mergeReports()` (`runId = cluster_run_<ms>`) and writes them with
  `ErrorTracker.saveMergedReport()`.
- If **any** worker fails or exits early, `Promise.all` rejects → `❌ Cluster scrape failed` → exit 1 and **no** merged
  report is written (surviving workers' DB writes are kept).
- Logs: `⚡ MULTI-PROCESS CLUSTER SCRAPER` banner (companies, worker count, CPU cores, per-worker concurrency), worker
  logs prefixed `[Worker #i | PID p]`, final `🏁 MULTI-PROCESS SCRAPE COMPLETE` summary.
- If no active companies: prints `⚠️ No active companies found in database. Run: npm run seed` and exits 0.
- The 34,035-job / 141.3 s benchmark in `docs/README.md` was run with `-- --workers=8`.

### `npm run scrape:csv [-- --upload-cloud]` — `src/core/ScraperCSV.ts`
- Reads `ACTIVE` slugs from the DB; fetches **without** `includeCompensation`; concurrency 15 (adaptive). No Redis.
- Writes `output/jobs_YYYY-MM-DD.csv` (format in [08](./outputs-and-artifacts.md#1-csv-format)).
- Logs `✅ slug: N jobs` for **every** company with jobs and `📊 Progress: X/Y companies (J jobs so far)` every 100.
- File name uses the **UTC** date (`new Date().toISOString()`), so evening runs in US time zones get the next day's
  date; same-UTC-day reruns overwrite the file.
- Always writes the telemetry report (`mode: "csv_scrape"`), which **overwrites** the `latest-error-report.json` of a
  previous DB scrape.
- If 0 jobs in total: deletes the empty CSV and returns (no upload).
- `--upload-cloud`: uploads via service-account JWT (`uploadWithOAuth()` in `src/lib/GoogleDriveOAuth.ts`) into
  `GOOGLE_DRIVE_FOLDER_ID` (`mimeType text/csv`, `supportsAllDrives: true`). Without the flag prints
  `💡 Tip: Add --upload-cloud to upload to Google Drive`.
- Does **not** mark 404 companies `NOT_FOUND`.
- Errors are caught with `.catch(console.error)` → process exits 0 even on failure.

### `npm run db:menu` — `src/database/DbMenu.ts`
Interactive `readline` loop (`Select an option [1-8]`). Runs on import (no `require.main` guard).

| Option | Query |
|---|---|
| `1` Dashboard | `count()` of Company, Job (**all**, incl. inactive), Department, Location |
| `2` Jobs per company | `job.groupBy(companySlug)` top 15 (incl. inactive jobs) |
| `3` Top salaries | top 10 by `salaryMax desc` where `salaryMax not null` (any currency) |
| `4` Search by title | case-insensitive `contains`, first 10 |
| `5` Location breakdown | `job.groupBy(locationId)` top 10, names resolved via `location.findMany` |
| `6` Ghost companies | companies with **zero** `Job` rows (first 20 printed) |
| `7` Raw SQL | `$queryRawUnsafe(sql)`, first 50 rows shown |
| `8` Exit | disconnect + `process.exit(0)` |

> Prisma table names are PascalCase and must be quoted in raw SQL, e.g. `SELECT * FROM "Job" LIMIT 5;`.

### `npm run db:inspect` — `src/database/DbInspect.ts`
- Lists `information_schema.tables` in schema `public` (skipping names starting with `_`), prints each table's columns
  (`column_name`, `data_type`, `is_nullable`) via `console.table`, and `SELECT COUNT(*)` row counts.
- Runs on import (no `require.main` guard).

### `npm run db:clean [-- --execute]` — `src/database/DbClean.ts`
- Flag: `--execute` (anything else = dry run). Applies `isValidSlug()` to every company; prints up to 15 invalid slugs.
- `--execute`: `job.deleteMany({ companySlug in invalidSlugs })` then `company.deleteMany({ id in invalidIds })`.
- ⚠️ *Note:* `README.md` used to describe this as "remove old jobs"; it actually purges companies with *invalid slugs*
  (and their dependent jobs), not aged records.

### `npm run enrich:companies [-- --concurrency=N] [-- --limit=N] [-- --force] [-- --sources=s1,s2]` — `src/utils/EnrichCompanies.ts`
- Flags:
  * `--concurrency=N`: HTTP request concurrency (default 15).
  * `--limit=N`: Maximum number of companies to enrich (non-Ashby sources `GREENHOUSE` and `LEVER` are capped at `200` per source per run).
  * `--force`: Force enrichment for all companies, not just those missing name or logo.
  * `--sources=ashby[,greenhouse,lever]`: comma-separated ATS sources to enrich (default: `ashby`). Unknown source exits 1.
- For `ASHBY`, queries active hiring companies lacking `name`/`logoUrl`. For `GREENHOUSE` and `LEVER`, queries `ACTIVE` boards missing `logoUrl` or `name` (or `name = slug`), throttled to at most once every 7 days via `Company.lastEnrichedAt`. Dispatches each company to its source's registered `AtsClient.fetchCompanyMetadata` (for `lever`, lazily constructed at `<= 1 req/s`). Unregistered sources are skipped and counted.

### `npm run enrich:jobs [-- --max-jobs=N|--all] [-- --budget-min=M] [-- --dry-run] [-- --model-max-calls=N]` — `src/enrichment/EnrichCli.ts`
- **Job attribute enrichment** (populates `Job.experienceMinYears`, `clearanceRequired`, `attrs*`; distinct from `enrich:companies`, which updates `Company` display names and logos).
- Flags (unknown flags throw and exit `1`):
  * `--max-jobs=N`: Cap picked jobs per invocation (`N >= 1`, default `20000`).
  * `--all`: Remove the job cap (`maxJobs = null`); cannot be combined with `--max-jobs`.
  * `--budget-min=M`: Wall-time budget in minutes (`1..130`, default `10`; step deadline leaves a 30 s margin).
  * `--dry-run`: Pick and classify jobs without executing raw-SQL writes; still advances keyset cursor and reports `remaining` (`written: 0`).
  * `--model-max-calls=N`: Hard cap on Gemini API calls enforced across batches by `ModelStep` when `GEMINI_ENABLED=true` and `GEMINI_API_KEY` is set (`0..100000`, default `2000`; scheduled CI passes `300` unless `GEMINI_MAX_CALLS` overrides).
- Exit codes: `0` on clean completion (including budget/max-jobs stops and `--dry-run`), `1` on invalid flags or DB/runtime error (redacts DB credentials in stderr).
- Writes `output/latest-enrich.json` and `output/reports/<YYYY-MM>/enrich-<runId>.json` (never writes `latest-error-report.json`), and appends Markdown summary to `$GITHUB_STEP_SUMMARY` when set.
- **Localhost DB safety:** `EnrichCli` calls `dotenv.config()` inside `main()` and `backend/.env` may point at production. For local runs or testing, always set and guard a localhost URL in the same shell:
  ```bash
  export DATABASE_URL='postgresql://test:test@localhost:5432/enrich_test?schema=enrich_rehearsal'
  case "$DATABASE_URL" in *localhost*|*127.0.0.1*) ;; *) echo "not local" >&2; exit 1;; esac
  npm run enrich:jobs -- --dry-run --budget-min=1
  ```
- Examples:
  * Scheduled CI pass: `npm run enrich:jobs -- --budget-min=10 --model-max-calls=$MAX_CALLS`
  * Manual CI backfill: `npm run enrich:jobs -- --all --budget-min=120 --model-max-calls=$MAX_CALLS`
  * Local dry run: `npm run enrich:jobs -- --dry-run --budget-min=1`

### `npm run enrich:us [-- --max-jobs=N|--all] [-- --budget-min=M] [-- --dry-run] [-- --model-max-calls=N]` — `src/enrichment/us/UsEnrichCli.ts`
- **US-eligibility enrichment pass (L4)** (populates `Job.usEligible`, `usConfidence`, `usSource`, `usEvidence`, `usDescHash` for active, listed, `country IS NULL` jobs whose `usDescHash` differs from `contentHash`).
- Flags (strict base-10 integer parsing matching `enrich:jobs`; unknown flags or `--all` + `--max-jobs` exit `1`):
  * `--max-jobs=N`: Cap picked jobs per invocation (`N >= 1`, default `20000`).
  * `--all`: Remove job cap (`maxJobs = null`).
  * `--budget-min=M`: Wall-time budget in minutes (`1..130`, default `10`; model step stops 30 s early).
  * `--dry-run`: Classify without writing (`writeUsEligibility` skipped, `written: 0`), reporting `remaining` and the 20-row evidence sample.
  * `--model-max-calls=N`: Gemini call cap (`0..100000`, default `300`) when `GEMINI_ENABLED=true` and `GEMINI_API_KEY` is set; errored or capped model rows stay unwritten so the next run picks them again.
- Writes `output/latest-enrich-us.json` and `output/reports/<YYYY-MM>/enrich-us-<runId>.json` (`schemaVersion: 'enrich-us-1'`), prints Markdown counts + estimated token cost + deterministic seeded 20-row evidence sample (`locationName`, `verdict`, `source`, `<=120`-char `evidence`), and appends it to `$GITHUB_STEP_SUMMARY`.
- **Localhost DB safety:** Always export and guard a localhost `DATABASE_URL` in the same shell (same guard as `enrich:jobs` above).

### `npm run enrich:input-hash [-- --dry-run] [-- --max-rows=N] [-- --batch-size=N]` — `src/enrichment/InputHashCli.ts`
- **One-off backfill (BF-032, owner only, production-affecting):** fills `attrsInputHash` / `usInputHash` only for rows the model answered or tried (`attrsModelVersion IS NOT NULL` / `usSource = 'model'`) and whose desc hash still equals `contentHash`; other rows fill on their next enrichment. Raw SQL guarded by `contentHash`; never touches `updatedAt`.
- Run `npx prisma db push --skip-generate` first if the columns do not exist yet. Prints counts only (`scanned`, `attrsFilled`, `usFilled`).

### `npm run enrich:model-eval [-- --set=holdout|tune|all] [-- --limit=N] [-- --all-jobs] [-- --max-calls=N] [-- --price-in=N] [-- --price-out=N]` — `src/enrichment/model/ModelEvalCli.ts`
- **Owner-only, paid evaluation tool (never run in CI or by agents):** Scores rules-only vs rules+validated-model precision/recall on the local golden set (`tests/fixtures/job-attributes/{jobs,labels}.json`) and prints estimated cost per call and per 2,000 calls.
- Opens **no database connection** and does **not** load `.env`; requires `GEMINI_API_KEY` exported in the caller's own shell (exits `1` without sending any request when unset). Writes summary lines to stdout only (no files, never prints descriptions or keys).
- Flags:
  * `--set=holdout|tune|all`: Golden-set split to evaluate (default: `holdout`).
  * `--limit=N`: Maximum filtered jobs to score (`>= 1`, default: `50`).
  * `--all-jobs`: Evaluate all labelled jobs in the split instead of only low-confidence rules rows (default: `false`, low-confidence only).
  * `--max-calls=N`: Model call cap for evaluation (`>= 0`, default: `100`).
  * `--price-in=N` / `--price-out=N`: Token prices in USD per 1M tokens (defaults: `0.25` input / `1.50` output).

### `npm run source:deactivate -- <source> [--dry-run] [--i-know]` — `src/database/SourceDeactivate.ts`
- Emergency rollback CLI to deactivate all jobs for an ATS source (e.g. `greenhouse`) by setting `active = false`.
- Leaves `Company.status` unchanged (empty Greenhouse boards remain hidden from public API listings and profiles via G5 rule).
- Refuses to deactivate primary source `ashby` without `--i-know`.
- `--dry-run`: only queries and prints active and total counts without mutating the database.
- Used in `.github/workflows/scrape-daily.yml` via `deactivate_source` input to allow rolling back from GitHub Actions without production credentials.

### `npm run verify` — `src/utils/Verify.ts`
- Prints counts: `Company` total / `ACTIVE` / `NOT_FOUND`; `Job` total / active / inactive / with salary
  (`salaryMin not null`); `Department`; `Location`.
- Top 15 companies by job count (with status).
- Integrity audit on a **sample of the first 500 jobs** (not the whole table): empty titles, `applyUrl` not matching
  `^https?://`, metadata JSON containing `\u0000`.
- Top 5 `USD` salaries (`salaryMax desc`) with location.
- Final line: `✅ Database Integrity Check PASSED (0 data errors)` or `⚠️ Database Integrity Issues Detected`
  (exit code is 0 either way; 1 only on exceptions).

### `npm run audit:location` — `src/utils/LocationAuditCli.ts`
- **Strictly read-only location and country audit:** runs one aggregate `SELECT ... GROUP BY` query (`fetchLocationGroups`) over `Job.active = true AND Job.isListed = true`, joins `"Location"` on `locationId`, performs zero writes, and prints aggregate Markdown tables to stdout while appending them to `$GITHUB_STEP_SUMMARY` when set.
- **Privacy & safety:** prints only aggregate counts and location strings (never job titles, descriptions, URLs, company slugs, or IDs), escapes `|` inside table cells, and redacts database URLs before printing any error to stderr (exits `1`).
- **Tables produced:**
  * Summary counts & shares (`Active listed jobs`, `Country = US`, `Country = null`, `Remote with null country`, `Suspect US`).
  * `By country (top 25 + null)`: top 25 non-null ISO country counts followed by `(null)`.
  * `Null country by source`: null-country job counts grouped by ATS `source`.
  * `Top null-country locations`: top 120 `(location, source, isRemote)` combinations where `country` is `NULL`.
  * `Suspect US`: top 30 `country = 'US'` location strings that lack a US text marker (`US_TEXT_REGEX`) and 5-digit ZIP code, and end in an ISO-colliding state code (`AMBIGUOUS_STATE_CODES`, e.g. `IL`, `DE`, `CO`, `IN`, `CA`, `GA`) or `Georgia`.
  * `Remote flag vs workplaceType mismatch`: counts grouped by `(isRemote, workplaceType)` where `isRemote` and `workplaceType === 'Remote'` disagree.
  * `Suspect US by code`: suspect US job counts and distinct location counts grouped by trailing ambiguous state code / `Georgia`.
  * `Suspect US with a known non-US city`: suspect US rows whose normalized city part matches `NON_US_CITY_SEED` (`Total jobs` + top 60 `(Location, Source, Jobs)`).
  * `Suspect US, foreign-dominant codes`: full distinct suspect location lists for `CO`, `DE`, `IL`, `IN`, and `Georgia` (capped at 150 per code with an omitted count row).
  * `Remote mismatch by source` and `Remote mismatch locations`: mismatch totals grouped by `(source, isRemote, workplaceType)` and top 40 `(location, source, workplaceType)` rows.
- **`--diff [--max-rows=N]` (FP3, read-only):** instead of the tables, recomputes every active job's place the way its client does (Ashby: location + `secondaryLocations` + raw `address.postalAddress` from `metadata`; Greenhouse: `parseGreenhouseOfficePostal` with `metadata.offices`; Lever: `metadata.country`) and prints counts by `stored country -> recomputed country` with up to 20 location examples per pair, plus the number of rows where only region/city would change. Reads only place columns and place inputs (never descriptions); run it from a branch to size a parser change before merging.
- **Production vs local:** In production, run **Actions → Daily scrape → Run workflow → `location_audit` = true** (all scrape, classify, and enrichment steps are skipped). For local testing, export and guard a localhost DB URL in the same shell:
  ```bash
  export DATABASE_URL='postgresql://test:test@localhost:5432/loc_test?schema=public'
  case "$DATABASE_URL" in *localhost*|*127.0.0.1*) ;; *) echo "not local" >&2; exit 1;; esac
  npm --prefix backend run audit:location
  ```

### `npm run docs:generate` — `scripts/GenerateDocs.ts`
- Recursively scans the **whole project root** for `*.ts` (not `*.d.ts`) and `*.prisma`, excluding the directories
  `node_modules`, `dist`, `.git`, `docs`, `output`, `.vscode`, `apikeys` (so `../src/`, `../scripts/`, `backend/tests/`, `backend/__mocks__/`
  and `../prisma/` are all included).
- Parses the JSDoc `@file` / `@summary` / `@tags` header and per-function `@summary`; for `.prisma`, models and fields.
- Writes `docs/project-explorer.html` (creates `docs/` if missing). Runs on import (`main().catch(console.error)`, no
  `require.main` guard).

### `npm run lint` / `npm run lint:fix`
- `npx eslint ../src/ --ext .ts` — only `../src/` is linted (`.eslintrc.json` additionally ignores `scripts/`, `docs/`,
  `dist/`, `*.js`). `tests/` and `__mocks__/` are not linted. JSDoc rules (`jsdoc/require-jsdoc`,
  `jsdoc/check-tag-names` allowing `@file`, `@summary`, `@tags`, `@example`, `@configuration`, `@behavior`) are
  **warnings**, so they never fail the command.

### `npm test`
- `jest` with `ts-jest` (`isolatedModules: true` → transpile only, **no type checking** of tests), `roots: ['<rootDir>/tests']`,
  `testMatch: **/*.test.ts`, `clearMocks: true`.
- `@prisma/client` is globally mapped to `__mocks__/@prisma/client.ts`, so no database or Prisma engine is needed.
  Individual tests also `jest.mock('axios')`, `jest.mock('../../src/lib/Redis')`, `fs`, and `googleapis`.
- Suites: `tests/unit/*.test.ts` (14) and `tests/e2e/*.test.ts` (2), fixtures in `tests/fixtures/`.

### `npx ts-node scripts/generate-readme.ts` *(no npm script shortcut)*
- Reads `<repo>/output/` (resolved from `__dirname`, not CWD), picks the last `jobs_*.csv` by name sort.
- Parses it with a minimal CSV parser (quoted fields, `""` escapes, `\r\n`/`\r` normalised) and writes **all** rows (no
  row cap) as a Markdown table to `<repo>/JOBS.md`. It splits on newlines **before** quote handling, so a quoted field
  containing a newline is split into two rows (the current exporter never emits one because `sanitizeText()` collapses
  whitespace, but the Dec-2025 CSVs contain one such title, which is why the committed `JOBS.md` shows 29,911 rows
  from a 29,910-record CSV). Format in [08](./outputs-and-artifacts.md#2-jobsmd).
- Exits 1 with `❌ No job CSV files found in output/` when no CSV exists (throws → logged, exit 0, if `output/` itself
  is missing).


