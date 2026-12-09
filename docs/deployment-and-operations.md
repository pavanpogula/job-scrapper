# Deployment & Operations Runbook

This document details account quotas, secrets management, CI/CD workflows, edge configurations, and operational runbooks for the **Ashby Job Scraper** platform.

---

## 1. Cloud Accounts & Free tier Limits

*(Quotas verified as of 2026-10-24)*

| Provider | Service / Tier | Quotas & Limits | Key Invariants |
|---|---|---|---|
| **Vercel** | Hobby (Free tier) | • 1M edge/serverless invocations/month<br>• 4 CPU-hours execution time/month<br>• 1 custom WAF rate limit rule (per region) | Functions region set to `iad1` (US East) matching Neon & Upstash to minimize round-trip latency. Max function duration: 15s. |
| **Neon** | Serverless PostgreSQL (Free tier) | • Neon compute-hours: 100 Compute Unit (CU) hours/month<br>• 1 GB storage<br>• 5 GB data egress/month | All serverless API connections **must** route through the pgBouncer pooled URL (`*-pooler.*.neon.tech`) with `?sslmode=require&pgbouncer=true`. |
| **Upstash** | Serverless Redis (Free tier) | • Budget cap: 10,000 commands/day<br>• 256 MB data storage<br>• 1 concurrent connection pool | Optional & currently **not configured** in production (API runs on Postgres `live_db` + Vercel Edge CDN). When enabled, uses double-buffered generation swap (`jc:v1:*`) and LRU caching with Circuit breaker cooldown on `budget_exhausted`. |
| **GitHub** | Actions (Free tier) | • Public repo (this repo): standard runners are free and unlimited; private repos get 2,000 minutes/month<br>• One job may run up to 6 h, 20 jobs run at once, cache 10 GB per repo (entries unused for 7 days are evicted), scheduled workflows stop after 60 days without repo activity<br>• Standard 2-core runners (`ubuntu-24.04`) *(verify at docs.github.com/actions)* | Scheduled scrape runs 7 times a day (every 2 hours, 7 AM to 7 PM PST), staged (Ashby, Greenhouse, Lever), about 75-85 minutes each, so about 9-10 runner hours a day. The repository is public, so standard runners do not count against the 2,000-minute quota. |

---

## 2. Secrets Matrix

The matrix below documents where every secret is configured and consumed:

| Secret Name | GitHub `production` Env | GitHub `fixer` Env | Vercel Project Env | Local `.env` | Purpose |
|---|:---:|:---:|:---:|:---:|---|
| `DATABASE_URL` | ✅ | — | ✅ | ✅ | PostgreSQL connection string (pooled for Vercel, direct/pooled for scraper). |
| `REDIS_URL` | Optional (unset) | — | Optional (unset) | Optional | Upstash Redis connection string (`rediss://...`); not configured in current production (API serves Postgres `generation: "live_db"`). |
| `ANTHROPIC_API_KEY` | — | ✅ | — | — | API key for automated Claude fixer agent workflow (`P4`). |
| `FIXER_APP_CLIENT_ID` | — | ✅ | — | — | GitHub App client ID for opening automated pull requests. |
| `FIXER_APP_PRIVATE_KEY` | — | ✅ | — | — | GitHub App private key for authenticating fix PR pushes. |
| `CORS_ORIGINS` | — | — | ✅ | Optional | Comma-separated list of allowed origins (default `https://www.boolean.page,https://job-scrapper-ui.vercel.app,http://localhost:3000`). |
| `HEALTH_TOKEN` | — | — | ✅ | Optional | Bearer secret enabling deep database ping via `/health?deep=1`. |
| `VERCEL_TOKEN` | — | — | — | — | Vercel access token used **only** by `deploy.yml`; stored in the GitHub `vercel-production` environment (never in the scraper env). |
| `VERCEL_ORG_ID` | — | — | — | — | Vercel team ID (`boolean6`) for `deploy.yml`; `vercel-production` environment. |
| `VERCEL_PROJECT_ID_FRONTEND` / `VERCEL_PROJECT_ID_BACKEND` | — | — | — | — | Project IDs of `job-scrapper-ui` / `job-scrapper-api` for `deploy.yml`; `vercel-production` environment. |
| `GOOGLE_DRIVE_FOLDER_ID`| — | — | — | Optional | Folder ID for optional cloud CSV uploads (`scrape:csv -- --upload-cloud`). |
| `GEMINI_API_KEY` | ✅ | — | — | Shell only (owner) | Gemini Developer API key for optional enrichment (`Enrich job attributes`, `Backfill job attributes`, `Enrich US eligibility`, and `Backfill US eligibility` steps only, plus local owner `enrich:model-eval`). |

---

## 3. Workflows

### 3.1 PR Continuous Integration (`.github/workflows/backend-ci.yml`, `frontend-ci.yml`, `repo-ci.yml`)
- **Triggers:** Pull requests and pushes targeting `main`, `plan/**`, or `auto-fix/**`.
- **Environment:** Node 24 (`.nvmrc`), Ubuntu 24.04 runner.
- **Architecture:** Split monorepo workflows with path-based change detection and gate jobs:
  1. `backend-ci.yml`: Runs on `backend/**` changes -> `backend-gate`.
  2. `frontend-ci.yml`: Runs on `frontend/**` changes -> `frontend-gate`.
  3. `repo-ci.yml`: Always runs root repo-tests, pinned actionlint, and fixer scope checks -> `repo-gate`.

### 3.2 Daily Scheduled Scraper (`.github/workflows/scrape-daily.yml`)
- **Triggers:** Cron schedule `0 1,3,15,17,19,21,23 * * *` (since 2026-12-08) and manual `workflow_dispatch`. GitHub cron is UTC only: the hours are 7, 9 and 11 AM and 1, 3, 5 and 7 PM Pacific Standard Time (7 runs a day, every 2 hours, none between 7 PM and 7 AM). During daylight time (PDT) every run is 1 hour later. The owner's Mac runs enrichment (with AI) and the job export at :30 of the next hour (8:30 AM to 8:30 PM local time), outside this repo. Scheduled runs pass `--lever-stage-min=45` unless `lever_stage_min` is set, so a run fits the 2-hour cadence.
- **Per-run counters now move faster:** the scraper counts consecutive runs, not days. A company is quarantined after 3 consecutive 404 runs (about 6 hours of daytime runs, was 3 days) and reported after 7 consecutive failed runs (about 1 day, was 1 week). The thresholds themselves are unchanged.
- **Inputs:** `staged` (boolean), `lever_max_boards` (digits or `all`), `lever_stage_min` (digits), `workers` (default 4), `skip_publish`, `publish_only`, `recheck_not_found`, `skip_fixer`, `fixture_report`, `sources` (comma-separated, e.g. `ashby,greenhouse`), `force_publish` (boolean), `deactivate_source` (`none` / `greenhouse` / `lever`), `enrich_backfill` (boolean: runs `enrich:jobs --all` alone, skipping company enrichment/scrape/classify; works with `ENRICH_ENABLED` off), `enrich_budget_min` (backfill budget minutes `1–130`, default `'120'`), `location_audit` (boolean: read-only `audit:location` alone, skipping company enrichment/scrape/classify/job enrichment), `us_enrich_backfill` (boolean: runs `enrich:us --all` alone, skipping company enrichment/scrape/classify/attribute enrichment; needs `GEMINI_ENABLED` and a key for the model pass), `us_enrich_max_calls` (string `0–20000`, default `'3000'`, Gemini call cap for `us_enrich_backfill` only).
- **Source Configuration (`GREENHOUSE_ENABLED`, `LEVER_ENABLED`):**
  - Effective sources: `inputs.sources` if set, else `ashby`, plus `greenhouse` when `vars.GREENHOUSE_ENABLED == 'true'` and `lever` when `vars.LEVER_ENABLED == 'true'` (a job-level `format()` expression).
  - Passed as `--sources=<effective>` to `scrape:parallel` and `enrich:companies`.
- **Steps:**
  1. Syncs database schema (`npx prisma db push --skip-generate`).
  2. Backfills multi-source columns and validates uniqueness (`npm run db:backfill-source`, `continue-on-error: true`).
  3. Emergency source rollback if requested (`npm run source:deactivate -- <source>` when `inputs.deactivate_source != 'none'`).
  4. Restores historical scrape run cache (`output/run-history.json`).
  5. Runs `npm run enrich:companies -- --sources=<effective>` to update display names and logos (skipped on `enrich_backfill=true`, `us_enrich_backfill=true`, or `location_audit=true`).
  6. Executes `npm run scrape:parallel -- --workers=4 --sources=<effective>` with automatic Redis cache publishing when `REDIS_URL` is configured (skipped on `enrich_backfill=true`, `us_enrich_backfill=true`, or `location_audit=true`).
  7. Classifies error telemetry via `npm run report:classify` and writes metrics (including `summary.bySource`) to GitHub Actions step summary (skipped on `enrich_backfill=true`, `us_enrich_backfill=true`, or `location_audit=true`).
  7b. Enrich job attributes (`vars.ENRICH_ENABLED == 'true'`, `continue-on-error: true`, `--budget-min=10`, `--model-max-calls=300` unless `vars.GEMINI_MAX_CALLS` is set; skipped on `fixture_report`, `deactivate_source`, `publish_only`, `enrich_backfill`, `us_enrich_backfill`, `location_audit`, or scrape exit code `1`). When `inputs.enrich_backfill == true && inputs.location_audit != true && inputs.us_enrich_backfill != true`, runs `Backfill job attributes` (`--all --budget-min=ENRICH_BUDGET_INPUT`) instead. Both steps receive `GEMINI_ENABLED` (`vars.GEMINI_ENABLED`), `GEMINI_MODEL` (`vars.GEMINI_MODEL`, default `gemini-3.1-flash-lite`), `GEMINI_MAX_CALLS_VAR` (`vars.GEMINI_MAX_CALLS`), and `GEMINI_API_KEY` (`secrets.GEMINI_API_KEY` from `environment: production`).
  7c. Location audit (`npm run audit:location`, `if: inputs.location_audit == true`, 10-min timeout, no Gemini env): runs the read-only location/country aggregate audit and writes Markdown tables to the step summary.
  7d. Enrich US eligibility (`vars.US_ENRICH_ENABLED == 'true'`, `continue-on-error: true`, `timeout-minutes: 15`, `--budget-min=10 --model-max-calls=$MAX_CALLS` using `vars.GEMINI_MAX_CALLS` default 300; same skip gates as `7b`). Runs directly after `Enrich job attributes`.
  7e. Backfill US eligibility (`inputs.us_enrich_backfill == true && inputs.enrich_backfill != true && inputs.location_audit != true`, `timeout-minutes: 140`): runs `npm run enrich:us -- --all --budget-min=$ENRICH_BUDGET_INPUT --model-max-calls=$MAX_CALLS` where `MAX_CALLS` comes only from `inputs.us_enrich_max_calls` (`0–20000`, default `3000`; ignores `vars.GEMINI_MAX_CALLS`). `GEMINI_API_KEY` is wired strictly to `7b` and `7d`/`7e` (these 4 steps only).
  7f. Export jobs for the job search (ADR-0025; `vars.EXPORT_ENABLED == 'true'`, `continue-on-error: true`, `timeout-minutes: 2`, same skip gates as `7b`, runs right after `Enrich US eligibility`): `python3 -I -B scripts/job-export/export_jobs.py --within ${EXPORT_WITHIN:-1d} --sources ashby,greenhouse,lever` in one `BEGIN READ ONLY` transaction (`DATABASE_URL` from the job env, no other secret), never `--hide-applied`. Installs `postgresql-client` only if `psql` is missing. Writes the export summary (counts only) to the step summary. An invalid `vars.EXPORT_WITHIN` (must match `^[0-9]{1,3}[hdw]$` and be 1 hour to 90 days, like `parse_within`) falls back to `1d` with a step-summary warning.
  7g. Upload job export artifact (`if: steps.export.outcome == 'success'`, `continue-on-error: true`, `timeout-minutes: 1`; a failed export instead writes a warning to the step summary): artifact `job-export` with `jobs-latest.json` and `jobs-latest.csv`, 3-day retention. The owner's Mac pulls the newest one before an apply batch.
  8. Uploads `scrape-report-<runId>` artifact (30-day retention, including any `enrich-<runId>.json`).
  9. On failure (`exitCode = 1` or infra alert), runs `scripts/ci/alert-issue.sh` to create or update a `scrape-alert` issue.
  10. Chains to the automated Claude fixer job when actionable issues are detected.

#### Staged scrape and Lever (ADR-0022, BF-025)

- **Variables (both default off):** `STAGED_SCRAPE=true` makes the scheduled run staged (also available as the dispatch input `staged`); `LEVER_ENABLED=true` adds Lever to the effective sources. A staged run scrapes Ashby, then Greenhouse, then Lever, each as its own stage (Lever with 1 worker), merges the reports once and publishes the cache once. Without `STAGED_SCRAPE`, Lever (if enabled) runs interleaved and limited to 600 boards / 11 minutes.
- **Dispatch flags:** `lever_max_boards` (digits or `all`, default 3000 when staged) and `lever_stage_min` (1-120, default 70) become `--lever-max-boards` / `--lever-stage-min` only when set and valid; an invalid value is ignored and a warning is written to the step summary. They reach the shell through env vars, never interpolated into the script.
- **Timing (expected / worst case):**

| Part | Expected | Worst case (hard stop) |
|---|---|---|
| checkout, `npm ci`, prisma, typecheck, `db push` | 3 min | 5 min |
| enrichment (Greenhouse up to 200 + Lever up to 200 boards) | 4-7 min | 8 min |
| Ashby stage (~1,700 boards) | 6 min | 15 min (worker watchdog) |
| Greenhouse stage (~1,700 boards) | 8 min | 15 min (worker watchdog) |
| Lever stage (~1,800 boards, <= 1 request/s, 1 worker) | 40-50 min | 50 min on scheduled runs (`--lever-stage-min=45` + 5); 75 min with the code default 70 |
| classify, artifacts, cache saves | 1 min | 2 min |
| job attribute enrichment (`ENRICH_ENABLED=true`) | 0–10 min | 12 min |
| job export + upload (`EXPORT_ENABLED=true`, ADR-0025) | under 1 min | 3 min (step timeouts 2 + 1) |
| **Total** | **~75-85 min** | **~115 min** scheduled (~135 min with the default Lever stage) |

  The `scrape` job has `timeout-minutes: 150` for hand-dispatched backfills (up to 130 minutes). A scheduled run's worst case (~115 min) stays below the 2-hour cadence minus 5 minutes (repo test). Runs are serialized by the workflow-level `scrape-production` concurrency group: a run that overruns only delays the next one, but that group holds only one pending run, so a newer pending run cancels an older one. With a 45-minute Lever stage, boards not reached are skipped (`skippedByDeadline`) until a later run.
- **Job attribute backfill (ADR-0023, BF-027):** Before enabling `ENRICH_ENABLED=true` on scheduled scrapes, run **Actions → Daily scrape → Run workflow** with `enrich_backfill=true` and `enrich_budget_min=120` (skip if another `scrape-production` run is Queued/Waiting, so the newer dispatch does not cancel it). Inspect the step summary table (`picked`, `written`, `remaining`) and repeat `enrich_backfill` runs until the summary reports `Backfill complete: yes (remaining = 0)`. Once complete, set repository variable `ENRICH_ENABLED=true` for automatic post-scrape 10-minute passes (rollback: set `ENRICH_ENABLED=false`).
  - *Neon egress watch (5 GB/month free tier):* the initial ~128.5k-job backfill reads roughly **0.6–1.3 GB** (more where `descriptionHtml` fallback is used), and scheduled runs read `descBytes` per pass — check the Neon usage page after completing the backfill and watch `Description bytes read` in scheduled summaries.
- **Job export artifact (ADR-0025):** each scheduled scrape can upload the owner's job-search slice (US, posted in the window, software titles, years ≤ 5 or unknown, no clearance; all three sources) as the `job-export` artifact. It replaces the Mac launchd enrich + export job, which macOS privacy protection blocked.
  - **Enable:** confirm `ENRICH_ENABLED=true` and `US_ENRICH_ENABLED=true` (rules only while `GEMINI_ENABLED=false`), then set `EXPORT_ENABLED=true`. Optional `EXPORT_WITHIN` (default `1d`, e.g. `2d`). The next scheduled run shows a "Job export" block in its step summary and a `job-export` artifact.
  - **Pull (owner's Mac):** `Job-Search/job-export/pull_export.py` downloads the newest `job-export` artifact with `gh` (read-only), hides already-applied jobs using the local tracker, and writes `out/jobs-latest.json` / `.csv` for the shortlist. The tracker never leaves the Mac; the CI export never uses `--hide-applied`.
  - **Visibility:** this repo is public, so any signed-in GitHub user can download the artifact. It holds only public job-posting fields.
  - **Two copies:** `scripts/job-export/export_jobs.py` is a copy of `Job-Search/job-export/export_jobs.py`; change both together. Its Python tests run in `scripts/check-all.sh` and Repo CI through `scripts/repo-tests/job-export.test.mjs`.
  - **Rollback:** set `EXPORT_ENABLED=false` (the scrape is unaffected).
- **Location audit (read-only):** Run **Actions → Daily scrape → Run workflow** with `location_audit=true` to execute `npm run audit:location` alone (company enrichment, scrape, classify, and job attribute enrichment/backfill are all skipped). It runs one read-only aggregate `GROUP BY` query over active, listed jobs and writes country, null-country, suspect-US, and remote-mismatch Markdown tables to the step summary.
- **Free GitHub Actions:** this repo is public, so standard runners are free and unlimited; a staged run is about 80 minutes x 7 runs = about 9 hours of runner time a day (unchanged by the 2-hour schedule, which keeps 7 runs). If the repo were ever made private, the 2,000 free minutes a month would cover only about 25 staged runs.
- **Lever load:** at most about 1,800 requests per run (fewer when the 45-minute stage ends early), about 12,600 a day, always <= 1 request/s. If Lever asks for less, lower `lever_max_boards` or the schedule; never raise the rate.
- **How to enable:**
  1. Set repo variable `STAGED_SCRAPE=true` (Lever still off). The next scheduled run is staged ashby -> greenhouse; compare per-stage wall time and counts in the step summary with the previous run.
  2. Measure Lever: Actions -> **Daily scrape** -> Run workflow with `sources=ashby,greenhouse,lever`, `staged=true`, `skip_publish=true`. This is a real write (Lever jobs are refreshed in the database). Check per-stage time, Lever boards scraped/available/cap, errors by source and `skippedByDeadline`; tune `lever_stage_min` if the Lever stage ends near its deadline.
  3. If healthy, set repo variable `LEVER_ENABLED=true`; the next scheduled run includes Lever.
- **How to roll back:** set `LEVER_ENABLED=false`, then run **Daily scrape** with `deactivate_source=lever` (hides Lever jobs; skips scraping and classify), then, only if Redis is configured, `publish_only=true` + `force_publish=true`. Set `STAGED_SCRAPE=false` to return to the interleaved run. Lever companies stay in the database, hidden while they have no active jobs.
- **Order of operations:** deploy the backend that knows a new enum value before anything writes it to the production database.

#### How to Enable, Measure, and Roll Back Greenhouse

- **How to Enable Greenhouse:**
  1. Measure with dry run: Actions → **Daily scrape** → Run workflow with `sources=ashby,greenhouse`, `skip_publish=true`. This writes Greenhouse jobs to the database without publishing to Redis cache. Verify job counts, duration, and telemetry.
  2. If healthy, set GitHub repository variable `GREENHOUSE_ENABLED=true`. Subsequent daily cron runs will automatically scrape and publish both Ashby and Greenhouse boards.
- **Per-Source Sanity Gate:**
  `Publisher.ts` tracks active jobs `bySource`. If any source with a baseline ≥ 100 jobs drops > 30%, the sanity gate trips and exits with code 2. A new source with no previous baseline never gates.
- **How to Roll Back:**
  1. Set repo variable `GREENHOUSE_ENABLED=false` (or run workflow with `sources=ashby`).
  2. Run **Daily scrape** with `deactivate_source=greenhouse`. This runs `npm run source:deactivate -- greenhouse` to set `active=false` on all Greenhouse jobs and skips scraping and the telemetry classify step (a rollback run has no scrape report, so classify would exit 1 and turn the run red). The result is printed in the run's step summary ("Deactivated N active jobs"). Empty Greenhouse companies remain hidden from public API listings.
  3. If Redis cache needs immediate updating, run **Daily scrape** with `publish_only=true` and `force_publish=true` (`--force` bypasses the per-source drop sanity gate to reset the baseline to Ashby-only).

---

### 3.3 Manual Deploys (`.github/workflows/deploy.yml`)
Vercel's own git deploys are **off** (`"git": { "deploymentEnabled": false }` in `frontend/vercel.json` and
`backend/vercel.json`), so pushes to `main` or any branch never change the live site. Deploys happen only when
the owner runs this workflow (ADR-0016).

- **Trigger:** GitHub → Actions → **Deploy to Vercel** → Run workflow. Inputs: `app` (`both` / `frontend` /
  `backend`), `target` (`production` / `preview`), `ref` (branch, tag or commit SHA; default `main`).
- **Jobs:** `verify` runs `scripts/check-all.sh` (install, builds, typecheck, lint, all tests) on `ref`. Only if it
  is green, `deploy-backend` then `deploy-frontend` run `vercel pull` → `vercel build` → `vercel deploy --prebuilt`
  with the pinned Vercel CLI, from the repo root (each project's Root Directory is a Vercel setting). The backend
  goes first because the frontend proxies `/v1/*` and `/health` to it.
- **After a production deploy** each job runs `scripts/smoke/smoke.mjs` against
  `https://job-scrapper-api-eight.vercel.app` (backend) and `https://www.boolean.page` (frontend).
  Preview URLs sit behind Vercel login, so preview runs only print the URL (open it in your browser). A frontend
  preview still proxies to the **production** backend domain.
- **Secrets:** GitHub environment `vercel-production` (see §2). Optionally add the owner as a required reviewer
  there to get an approval click before every deploy.

#### How to deploy
1. Merge your work to `main` (CI must be green).
2. Optional: run with `target=preview` and check the printed URL in your browser.
3. Run with `app=both`, `target=production`. Both smoke steps must print `PASSED`.

#### How to roll back
- **Fastest:** Vercel dashboard → project → Deployments → previous deployment → **Instant Rollback**
  (Hobby: only the immediately previous deployment) or **Promote to Production**.
- **Any commit:** run the workflow again with `ref=<older commit SHA>`.
- **Turn git deploys back on:** revert the PR that added `deploymentEnabled: false`.

### 3.4 Weekly Discovery Workflow (`.github/workflows/discover-weekly.yml`)
- **Triggers:** Cron schedule `0 4 * * 0` (04:00 UTC every Sunday) and manual `workflow_dispatch`.
- **Inputs:** `common_crawl` (boolean, default true), `enrich` (boolean, default true).
- **Concurrency:** `group: discovery-pipeline`, non-overlapping runs (do **not** set a job-level `concurrency:` on child jobs inside the same workflow group).
- **Jobs:**
  1. `discover`: Discovers and seeds new Ashby companies from Wayback CDX (+ Common Crawl). Gated by `vars.DISCOVERY_ENABLED != 'false'`. Syncs DB schema with `npx prisma db push --skip-generate` before running discovery.
  2. `discover-greenhouse`: Discovers and seeds new Greenhouse companies from Common Crawl paged CDX index (`--source=greenhouse --enrich`). Runs after the Ashby job (`needs: discover`). Gated by repo variable `vars.DISCOVERY_GREENHOUSE_ENABLED == 'true'` (default off). Runs schema sync (`prisma db push`), then `npm run discover -- --source=greenhouse --enrich` with a 30-minute timeout. Outputs summary to step summary. Discovered companies remain hidden from public endpoints until jobs are scraped in G6.
  3. `discover-lever`: Discovers and seeds new Lever companies from Wayback Machine CDX (`--source=lever --enrich`). Runs after `discover-greenhouse` (`needs: discover-greenhouse`, `if: always() && vars.DISCOVERY_LEVER_ENABLED == 'true'`, default off) with `timeout-minutes: 120` and no job-level `concurrency:`. Restores `backend/output/lever-discovery-state.json` via `actions/cache/restore@v6` (`key: lever-discovery-v1-${{ github.run_id }}`, `restore-keys: lever-discovery-v1-`), syncs schema (`npx prisma db push --skip-generate`), runs `npm run discover -- --source=lever --enrich` (100-min default time budget: 50 % harvest / 50 % validation, 500-token validation budget), and always saves the state cache via `actions/cache/save@v6` (`if: always()`). Appends harvest status, prefix counts, Wayback rows read, unique tokens found (the board-count estimate once harvest completes), and validation counts (`live`, `empty`, `not_found`, `dead_board`, `left by budget/time`) to `$GITHUB_STEP_SUMMARY`. Discovered Lever companies remain hidden from `/v1/companies` until they have jobs and are scraped only after `LEVER_ENABLED=true` (or by a manual `sources=lever` run).

---

## 4. Vercel & Edge Deployment (`frontend/vercel.json`, `backend/vercel.json`)

Two Vercel projects (ADR-0014), both with git deploys disabled (deploys run via §3.3):

- **`job-scrapper-api`** (Root Directory `backend`, `https://job-scrapper-api-eight.vercel.app`): region `iad1`,
  `buildCommand` = `npm run build` (Prisma generate), serverless function `api/index.ts` (`maxDuration` 15),
  rewrites `/v1/(.*)` and `/health` → `/api/index`, headers `X-Frame-Options`, `Referrer-Policy`,
  `X-Content-Type-Options`.
- **`job-scrapper-ui`** (Root Directory `frontend`, `https://www.boolean.page`; `boolean.page` 308-redirects to `www`,
  and `https://job-scrapper-ui.vercel.app` still works): Vite build to `dist`,
  rewrites `/v1/*` and `/health` to the backend domain and everything else to `/index.html`, headers
  `Content-Security-Policy`, `X-Frame-Options`, `Referrer-Policy`, `X-Content-Type-Options`, `Permissions-Policy`.

The two `vercel.json` files are the source of truth; `scripts/repo-tests/vercel-config.test.mjs` guards them.

### Edge Caching & Purging
- **Lists / Facets / Companies / Meta:** `max-age=60, s-maxage=3600` with `Vercel-Cache-Tag: jobs-v1` (data changes only when a scrape finishes, a few times a day). No `stale-while-revalidate` and no `stale-if-error`: after one hour the edge must refetch, so a visitor never sees data older than **1 hour**, and a `source:deactivate` rollback shows within that hour without any purge.
- **Job Detail:** `s-maxage=3600, stale-while-revalidate=86400` with `Vercel-Cache-Tag: jobs-v1`.
- **Bypass with a degraded cache** (`circuit_open`, `budget_exhausted`, `no_generation`, `missing_generation`, `redis_error`, `timeout`, `connect_failed`): `s-maxage=60, stale-while-revalidate=600`. Only when Redis is not configured at all (`X-Cache-Reason: not_configured`, today's production state) the long list policy applies, because the edge cache is then the only cache. A configured Redis that cannot connect answers `connect_failed` and keeps the short rule.
- **Cache Invalidation:** When `REDIS_URL` is configured, atomic generation pointer swap in Upstash Redis (`jc:v1:*`) invalidates cache atomically on every publish run; in current production (`REDIS_URL` unset), Edge CDN expiry (`s-maxage=3600`) governs freshness. External Vercel Edge API purging via `VERCEL_TOKEN` was retired in P3a.

---

## 5. GitHub Repository Configuration & Labels

### Public Repository Governance
The repository is public and licensed under [MIT](../LICENSE) (code only; scraped job postings belong to the
companies that published them). Outsiders can fork and open pull requests but cannot push or merge; only the owner
has write access. Policy files: [`.github/CODEOWNERS`](../.github/CODEOWNERS),
[`.github/SECURITY.md`](../.github/SECURITY.md), [`.github/CONTRIBUTING.md`](../.github/CONTRIBUTING.md),
[`.github/dependabot.yml`](../.github/dependabot.yml).

### Branch Protection (`main`)
The rulesets live in [`.github/rulesets/`](../.github/rulesets/) as JSON. GitHub does not read them from the
repo: import each one under **Settings → Rules → Rulesets → New ruleset → Import a ruleset**, and re-import after
editing.
- **`main-protection.json`** (default branch): no deletion, no force push, linear history, every change through a
  pull request (squash or rebase, conversations resolved), and the status checks `backend-gate`, `frontend-gate`,
  `repo-gate` from GitHub Actions must pass on an up-to-date branch. Required approvals are **0**: the owner (and
  agents, which use the owner's credentials) author the PRs, and GitHub never lets an author approve their own PR.
- **Bypass:** repository admins in **pull request** mode only, so the owner can merge a PR in an emergency without
  waiting for checks but cannot push to `main` directly.
- **`tags-protection.json`** (`v*`): only admins may create, move or delete release tags.

Because agents use the owner's git credentials, GitHub cannot tell an agent push from an owner push; the
"never `main`" rule is enforced by the agent permission settings and the push script (ADR-0017), and the ruleset is
the server-side backstop.

### Actions & Repository Settings (set in the GitHub UI)
- **Actions → General:** fork PR workflows require approval for **all** external contributors; default
  `GITHUB_TOKEN` permission **read**; Actions may **not** create or approve pull requests; allowed actions limited
  to GitHub-owned, verified creators and `anthropics/claude-code-action@*`.
- **Workflows:** every workflow declares a top-level `permissions:` block (guarded by
  `scripts/repo-tests/workflows.test.mjs`). No workflow uses `pull_request_target` or runs PR code with secrets.
- **Environments:** `production`, `vercel-production` and `fixer` accept deployments from `main` only (deploy.yml
  can still roll back an older SHA, because the job runs on `main`). `vercel-production` has the owner as required
  reviewer; `production` and `fixer` do not, since the scheduled scrape, discovery and fixer jobs must run unattended.
- **Code security:** secret scanning with push protection, Dependabot alerts and security updates, CodeQL default
  setup, and private vulnerability reporting are on.
- **General:** squash and rebase merges only; delete head branches automatically.

### Issue & PR Labels
- `auto-fix`: Pull requests generated by the self-healing Claude agent.
- `needs-human`: Issues requiring human triage after repeated fix attempts.
- `scrape-alert`: Issues tracking scrape pipeline failures or infrastructure alerts.
- `fix-failed`: Issues tracking failed agent fix attempts.

---

## 6. Operational Runbooks

### Runbook 1: Cache Empty or Corrupted (when `REDIS_URL` is configured)
**Symptom:** API returns `X-Cache: BYPASS` with `X-Cache-Reason: no_generation` or `missing_generation` (note: when `REDIS_URL` is unset as in current production, `/health` reports `not_configured`, `publish_only` is a no-op, and the `Classify` step fails on `publish_only`).
**Remediation:**
1. Navigate to GitHub Actions → **Daily scrape** workflow.
2. Click **Run workflow** → Select `main` branch.
3. Check `publish_only` = `true`.
4. Run workflow. The publisher will compute manifest, diff detail rows, and atomically swap pointer `jc:v1:current`.
5. Verify via CLI locally or API: `npm run cache:status`.

### Runbook 2: Upstash Quota Exhaustion (`budget_exhausted`)
**Symptom:** `/health` reports `cache.state: budget_exhausted`, API serves from PostgreSQL with `X-Cache: BYPASS`.
**Remediation:**
1. Check Upstash console for daily command count.
2. Verify CDN cache headers (`s-maxage=3600` on `/v1/jobs` and on `/v1/jobs/:id`). Ensure requests are hitting edge CDN rather than penetrating to serverless origins.
3. If legitimate traffic increased, upgrade Upstash database tier or adjust in-process LRU cache TTLs in `src/api/cache/ReadThrough.ts`.

### Runbook 3: Upstash Instance Archived Due to Inactivity
**Symptom:** Redis client throws connection timeout / unresolvable host.
**Remediation:**
1. Log into Upstash Console and un-archive the database, or create a replacement database.
2. Update `REDIS_URL` in GitHub Repository Secrets (for `production` environment) and Vercel Project Settings.
3. Run `npm run cache:publish` to populate the new instance.

### Runbook 4: Neon Compute Hours Exhausted
**Symptom:** Prisma throws `Can't reach database server at ...-pooler.neon.tech`.
**Remediation:**
1. Inspect Neon console CU-hours consumption.
2. Verify `/health` is not being pinged with `?deep=1` by external monitors. External monitors must hit shallow `/health` which makes 0 DB queries when cache is warm.
3. Ensure all Vercel instances connect using `-pooler` endpoint to leverage pgBouncer connection pooling.

### Runbook 5: Scrape Daily Failures
**Symptom:** GitHub Actions sends an alert issue labelled `scrape-alert`.
**Remediation:**
1. Open the failed run in GitHub Actions.
2. Download the `scrape-report-<runId>` artifact.
3. Check `latest-error-report.json` for categorised errors:
   - `auth_401` / `forbidden_403`: Company ATS slug may have changed or gone private.
   - `schema_validation`: Board format changed; inspect logged `validationIssues`.
   - `network_timeout`: Ashby API latency; check adaptive concurrency and rate limiting.
4. Run locally with fixture to reproduce: `npm run report:install-fixture -- <artifact-path>`.

### Runbook 6: Gemini errors or spend
**Symptom:** `enrich:jobs` logs `Model step stopped: Gemini returned HTTP <status>; rules answers kept for the rest of the run.` or high `modelErrors` / spend approaches budget. Note that `enrich:jobs` continues writing rules answers and exits `0`.
**Remediation:**
- **Immediate kill switch:** Set repository variable `GEMINI_ENABLED=false` (rules still run cleanly on every job).
- **HTTP 402 (prepay balance $0):** Add prepay credits in AI Studio if resuming model enrichment is desired (leaving auto-reload off keeps prepay as a hard cap).
- **HTTP 403 (key revoked / billing / API restriction):** Create/restrict a new key to **Gemini API only** in AI Studio, update `GEMINI_API_KEY` in the `production` environment secrets, verify with one run, then disable/delete the old key.
- **HTTP 404 (`model_not_found`):** Check live models in AI Studio (`https://aistudio.google.com/docs/models`) and update repository variable `GEMINI_MODEL` to a current Flash-Lite ID (or leave unset after updating code default).

### Owner setup: Gemini developer account

Do this yourself. **Never paste the key into a chat, an issue, a PR, or a file in the repo.**

0. **Model id:** Check https://aistudio.google.com/docs/models for a stable Flash-Lite id (default: `gemini-3.1-flash-lite`).
1. **Google Cloud project:** Go to https://console.cloud.google.com/ → project picker → **New project** → e.g. `boolean-enrichment` → **Create** (or reuse an existing project).
2. **Open Google AI Studio:** Sign in at https://aistudio.google.com/ with the same Google account, open **Dashboard → Projects**, and import the project if needed.
3. **Enable billing (paid tier):** In AI Studio **API keys** or **Projects**, click **Set up billing**. New accounts default to **Prepay**: buy the minimum credit (**$5–$10**) and **leave auto-reload off**. At `$0` balance every call fails with HTTP 402 and stops cleanly (`modelStoppedBy = 'fatal'`), acting as a hard spend ceiling. (Paid tier prompts are not used to improve Google products.)
4. **Project spend cap (extra guard):** AI Studio → **Spend** → **Monthly spend cap** → **Edit spend cap** → e.g. **$10** (experimental, ~10-minute overage latency).
5. **Budget alert:** https://console.cloud.google.com/ → **Billing** → **Budgets & alerts** → **$10 / month** at **50% / 90% / 100%** actual spend. (Alerts only; prepay balance + `--model-max-calls` + workflow time budget bound actual spend.)
6. **Create & restrict the API key:** AI Studio → **API keys** → **Create API key**, then hover **Unrestricted** → **Add restrictions** → **Restrict to Gemini API only** (do not restrict via the generic Cloud Console list).
7. **Local eval before enabling (owner shell only):**
   ```bash
   read -s GEMINI_API_KEY && export GEMINI_API_KEY
   npm --prefix backend run enrich:model-eval -- --set=holdout --limit=50
   # Optional check if account has 2.5 access:
   GEMINI_MODEL=gemini-2.5-flash-lite npm --prefix backend run enrich:model-eval -- --limit=20
   unset GEMINI_API_KEY
   ```
   Result for this account (2026-12-03): `gemini-2.5-flash-lite` returns HTTP 404 (access limited to past users), so leave `GEMINI_MODEL` unset (`gemini-3.1-flash-lite`).
8. **GitHub secret:** Repo **Settings → Environments → `production` → Environment secrets → Add secret** → name `GEMINI_API_KEY` (never add to `fixer` or repository-level secrets).
9. **Repo variables:** **Settings → Secrets and variables → Actions → Variables**: leave `GEMINI_MAX_CALLS` empty to start (`300` calls/run fallback ≈ `$0.23`), optional `GEMINI_MODEL`, and finally set `GEMINI_ENABLED=true`. Watch `modelCalls`, `modelAccepted`, `modelRejected`, `modelErrors`, `modelStoppedBy`, and token totals in the next run's step summary.
10. **Rotate (every 90 days) & revoke:** Create new restricted key → update `production` secret → after one green run, disable then delete the old key. On suspected leak/runaway spend, set `GEMINI_ENABLED=false` first and delete the key immediately in AI Studio.
