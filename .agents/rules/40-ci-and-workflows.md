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
5. **Feature Toggles:** Scheduled workflows include feature flags (`SCRAPE_ENABLED`, `FIXER_ENABLED`, `DISCOVERY_ENABLED`, `DISCOVERY_GREENHOUSE_ENABLED`, `DISCOVERY_LEVER_ENABLED`, `GREENHOUSE_ENABLED`, `LEVER_ENABLED`, `STAGED_SCRAPE`, `ENRICH_ENABLED`, `GEMINI_ENABLED`) controlled by repository variables.
6. **Manual Deploys Only:** `.github/workflows/deploy.yml` is the only path to Vercel (ADR-0016). It stays `workflow_dispatch`-only, runs `verify` (`scripts/check-all.sh`) before any deploy, deploys backend before frontend with the pinned Vercel CLI, and keeps `VERCEL_*` secrets in the `vercel-production` environment of the deploy jobs. Both `vercel.json` files keep `git.deploymentEnabled: false` and no `ignoreCommand`.
7. **Scrape timeout vs cadence:** the `scrape` job `timeout-minutes` (150) must stay at least 20 minutes below the cron cadence (3 hours). Change the workflow, `docs/deployment-and-operations.md` and `scripts/repo-tests/toggles.test.mjs` together.
8. **Job attribute enrichment step:** Job attribute enrichment (`Enrich job attributes`) runs after `Classify scrape telemetry`, has `continue-on-error: true`, and never runs when the scrape exit code is 1; the `enrich_backfill` dispatch runs `Backfill job attributes` alone.
9. **Location audit dispatch:** The `location_audit` dispatch runs only `Location audit` (read-only `audit:location`); every scrape, classify and enrichment step is skipped.
