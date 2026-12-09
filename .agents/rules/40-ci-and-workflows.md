---
trigger: glob
globs: ".github/**, scripts/ci/**"
description: "CI workflows, path filtering, and status gate invariants"
---
<!-- GENERATED from docs/agents/rules/ci-and-workflows.md - DO NOT EDIT DIRECTLY -->

# CI & Workflow Invariants
1. **Parallel Monorepo Workflows:** CI is split into `.github/workflows/backend-ci.yml`, `frontend-ci.yml`, and `repo-ci.yml`.
2. **Path Filtering & Gates:** Every workflow uses path-based change detection via a `changes` job, and must define a final gate job (`backend-gate`, `frontend-gate`, `repo-gate`) using `if: always()` that checks all other jobs.
3. **Actionlint Pinning:** `actionlint` runs exclusively in `repo-ci` with a pinned version and SHA-256 verification; never add actionlint to `scripts/check-all.sh`.
4. **Fixer Scope Verification:** `scripts/ci/check-fixer-scope.sh` enforces file modification boundaries on `auto-fix/*` branches.
5. **Feature Toggles:** Scheduled workflows include feature flags (`SCRAPE_ENABLED`, `FIXER_ENABLED`, `DISCOVERY_ENABLED`, `DISCOVERY_GREENHOUSE_ENABLED`, `DISCOVERY_LEVER_ENABLED`, `GREENHOUSE_ENABLED`, `LEVER_ENABLED`, `STAGED_SCRAPE`, `ENRICH_ENABLED`, `US_ENRICH_ENABLED`, `GEMINI_ENABLED`, `EXPORT_ENABLED`) controlled by repository variables.
6. **Manual Deploys Only:** `.github/workflows/deploy.yml` is the only path to Vercel (ADR-0016). It stays `workflow_dispatch`-only, runs `verify` (`scripts/check-all.sh`) before any deploy, deploys backend before frontend with the pinned Vercel CLI, and keeps `VERCEL_*` secrets in the `vercel-production` environment of the deploy jobs. Both `vercel.json` files keep `git.deploymentEnabled: false` and no `ignoreCommand`.
7. **Scrape timeout vs cadence:** the `scrape` job `timeout-minutes` (150) must stay at least 20 minutes below the cron cadence (3 hours). Change the workflow, `docs/deployment-and-operations.md` and `scripts/repo-tests/toggles.test.mjs` together.
8. **Job attribute & US eligibility enrichment steps:** `Enrich job attributes` (`ENRICH_ENABLED`) and `Enrich US eligibility` (`US_ENRICH_ENABLED`) run after `Classify scrape telemetry`, have `continue-on-error: true`, and never run when scrape exit code is `1`. The `enrich_backfill` dispatch runs `Backfill job attributes` alone, and `us_enrich_backfill` (with `us_enrich_max_calls`) runs `Backfill US eligibility` alone (both skip company enrichment, scrape, classify, and the other enrichment steps). `GEMINI_API_KEY` reaches **only** those four enrichment steps and no others (`scripts/repo-tests/toggles.test.mjs`).
9. **Location audit dispatch:** The `location_audit` dispatch runs only `Location audit` (read-only `audit:location`); every scrape, classify and enrichment step is skipped.
10. **Job export artifact (ADR-0025):** `Export jobs for the job search` (`EXPORT_ENABLED`) runs right after `Enrich US eligibility` with the same skip gates, `continue-on-error: true`; export + upload `timeout-minutes` total ≤ 3 (counted in the scheduled worst case); a failed export writes a step-summary warning. It runs `scripts/job-export/export_jobs.py` read-only, never with `--hide-applied`, and has no secret in its own env. `Upload job export artifact` runs only on export success and is `continue-on-error: true`: artifact `job-export`, `jobs-latest.*` only, 1–7 days retention (`scripts/repo-tests/toggles.test.mjs`). The script is a copy of `Job-Search/job-export/export_jobs.py`; its Python tests run through `scripts/repo-tests/job-export.test.mjs`.
