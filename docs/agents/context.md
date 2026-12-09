# Agent Context

Authoritative quick context for AI coding agents. Last updated: 2026-12-08 (ADR-0025).

## Components & Entry Points
- **Scraper:** `backend/src/core/Scraper.ts` (single process / IPC worker), `backend/src/core/ClusterScraper.ts` (parallel OS worker coordinator), `backend/src/core/ScraperCSV.ts` (streaming CSV exporter).
- **Cache Publisher:** `backend/src/cache/Publisher.ts` (atomic generation swap, sanity gating, details diffing), `backend/src/cache/CacheCli.ts`.
- **Backend API:** `backend/src/api/Server.ts` (Express 5 REST API), `backend/src/api/contract.ts`, `backend/src/api/db/queries.ts`, `backend/src/api/cache/ReadThrough.ts` (LRU + Redis read-through), `backend/src/api/middleware/dbGuard.ts` (concurrency guard & deduplication), `backend/src/api/middleware/cacheControl.ts` (CDN caching headers), `backend/api/index.ts` (Vercel serverless entry point).
- **Frontend UI:** `frontend/` (React 19, TypeScript, Vite, Redux Toolkit, MUI 9; B.O.O.L.E.A.N).

## CLI Commands
- `npm run scrape:parallel [-- --workers=N]`: Multi-worker scrape into Postgres + cache publish.
- `npm run scrape` / `scrape:csv`: Single-process scrape / stream active jobs to `output/` CSV.
- `npm run api:start`: Express REST API on port 3001.
- `npm run verify` / `report:classify`: Audit DB counts & integrity / classify scrape report.
- `npm run cache:publish [--dry-run] [--force]` / `cache:status` / `cache:purge-legacy`: Redis generation CLI.
- `npm run enrich:jobs [-- --all --budget-min=M --dry-run]`: Attribute enrichment (`output/latest-enrich.json`).
- `npm run enrich:us [-- --all --budget-min=M --dry-run]`: US-eligibility pass (`output/latest-enrich-us.json`).
- `npm run audit:location`: Read-only aggregate audit of countries, remote flags, and locations.
- `npm --prefix frontend run check`: UI typecheck, lint, tests, and build.

## Data & Cache Facts
- **Change Detection:** PostgreSQL `contentHash` over 17 explicit fields in `batchUpsertJobs` (P1-T04).
- **Freshness Detection:** `lastUpdatedAt` / `lastUpdatedSource` (`'ashby'|'detected'|'published'|'firstSeen'`); hash changes set `'detected'` without altering `computeJobContentHash` (ADR-0018).
- **Cache Generations:** Upstash Redis `jc:v1:*` keys (swap via MULTI/EXEC; 8 detail hashes). **Prod note:** `REDIS_URL` is unset in prod (`live_db` Postgres path + Edge CDN; `/health` `not_configured`).
- **REST Endpoints:** `/v1/jobs`, `/v1/jobs/:id`, `/v1/companies`, `/v1/companies/:slug`, `/v1/facets`, `/v1/meta`, `/health` (shallow, 0 DB/Redis warm). Unknown `/v1/*` returns JSON 404 (O14).
- **Backpressure & Concurrency:** `DbGuard` limits active DB queries to 3 (queue 10; 503 + Retry-After on backpressure) and coalesces identical DB queries via `singleFlight`.
- **Telemetry:** Runs write `output/reports/<YYYY-MM>/<runId>.json` (ErrorTracker v2) and `output/latest-<mode>.json`.
- **Multi-source (ADR-0021, ADR-0022):** `Job.source`/`externalId`, `Company.source`/`atsToken`; `ashbyId` = legacy key; Greenhouse via `GREENHOUSE_ENABLED` (drop > 30% gate from baseline >= 100); Lever via `LEVER_ENABLED`, staged scrape via `STAGED_SCRAPE` (both default off).
- **Job export (ADR-0025):** scrape uploads read-only `job-export` artifact (`EXPORT_ENABLED`); Mac pulls via `gh`.
- **Job attributes & US eligibility (ADR-0023, ADR-0024):** `experienceMinYears`, `clearanceRequired`, `attrs*`, and `us*` live on `Job` outside `contentHash` (raw-SQL `enrich:jobs` / `enrich:us`). `GEMINI_ENABLED=false` since 2026-12-07 (rules-only). Read path maps effective `country`/`isRemote`, `unknownCountry`, and `|c:US`/`|r:` detail fingerprint suffixes.

## Regression Invariants (doc 10)
- **BF-001…BF-020:** see `docs/testing.md` §6 (BF-011 17-field content hash, BF-013 filter AND, BF-017 publish + exit codes, BF-019 cache = DB bodies).
- **BF-023:** Greenhouse fetch & normalizer (`greenhouse:<id>` legacyKey, single unescape, cents/hourly salary, `_normVersion` freshness, `bySource` telemetry; guarded: `GreenhouseClient.test.ts`, `GreenhouseCoexistence.test.ts`).
- **BF-024:** Lever fetch & normalizer (`lever:<uuid>` legacyKey, ≤1 req/s pacer, cap 600 + `leverDeadlineMs`, `allocateCompanySlug`, `bySource.lever`; guarded: `LeverClient.test.ts`, `LeverCoexistence.test.ts`).
- **BF-025:** Staged scrape (`--staged`: one source per stage, failed stage never stops later ones, one publish; guarded: `StagedScrape.test.ts`).
- **BF-026:** Job attribute rules are pure; golden-set P/R ≥ 0.90 (guarded: `JobAttributesGolden.test.ts`).
- **BF-027:** Enrichment pass (raw-SQL writes never touch updatedAt/contentHash/lastUpdated*; picker re-picks on contentHash change; guarded: `EnrichPass.test.ts`).
- **BF-028:** experience/clearance filters + facets; exclude = IS NOT TRUE; detail index = contentHash:attrs (see testing §6).
- **BF-029:** Enrichment evidence is well-formed UTF-16 before jsonb (lone surrogates stripped in `writer.ts`; guarded: `EnrichEvidenceSurrogate.test.ts`).
- **BF-030:** Only high-conf `us*` maps `'US'`; explicit `country` wins; shared `effectiveCountry`/`effectiveIsRemote`, `unknownCountry` facet + UI count, `|c:US`/`|r:` fingerprint (ADR-0024).
- **BF-031/033:** parser-only `country`/`region`/`city` changes keep `lastUpdatedAt` (rule 7; GH/Lever postal ignored); old `_normVersion` rows rewritten once.
- **BF-032:** unchanged title/description (+US location) carry enrichment answers; model answers never lost to low rules; `ATTRS_RULES_VERSION`/`ATTRS_MODEL_VERSION`.
- **Place golden (L3):** `place-golden.json` (0 L3, 2 deferred) + `resolveJobPlace` merges text/structured/offices/secondary; `(city, code)` deny-list, namesake-free US city list.

## Top Gotchas
1. **Executes on import:** `DbMenu.ts`, `DbInspect.ts`, `GenerateDocs.ts`—never import elsewhere.
2. **Checks:** `scripts/check-all.sh --no-install` verifies backend, frontend, and repo rules.
3. **Exit codes:** Scrapers exit 0 clean, 1 hard fail, 2 scrape ok + publish fail/sanity gate.
4. **`JOBS.md`:** 5 MB snapshot—never read whole file into memory.
5. **Deploys:** Manual only (`deploy.yml`, ADR-0016); Vercel git deploys stay off.
