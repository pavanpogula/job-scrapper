# ADR-0025: Export the job-search slice after each scheduled scrape as a GitHub Actions artifact

- Status: Accepted
- Date: 2026-12-08
- Deciders: owner, Claude (search & export correctness audit)
- Related: [ADR-0016](./ADR-0016-manual-vercel-deploys.md), [ADR-0019](./ADR-0019-company-profile-and-filters.md), [ADR-0023](./ADR-0023-job-attribute-enrichment.md), [ADR-0024](./ADR-0024-us-eligibility-and-effective-country.md), search & export correctness audit of 2026-12-08 (findings SA-01, SA-04, SA-25; branch `audit/search-correctness`)

## Context
The owner's job search reads a daily export of matching jobs (US, posted in the last day, software titles, years ≤ 5 or unknown, no clearance), produced by `export_jobs.py`, a read-only, standard-library Python script that shells out to `psql`. On 2026-12-08 the export ran on the owner's Mac from a launchd job (`scheduled.sh` → `run_pipeline.sh --no-scrape --ai --export-lever`: enrich attributes, enrich US eligibility, export) at :30 after each scheduled scrape.

The search & export audit found that this job never ran:
- macOS privacy protection (TCC) blocks launchd-started `/bin/bash` from reading `~/Documents`, so launchd exits 126 (`scheduled.sh: Operation not permitted`) at every slot (SA-01).
- `scheduled.sh` never sends its failure notification, because `exit 1` inside the `{ … } >> log` brace group ends the script first (SA-25).
- `--ai` was a silent no-op, because no `GEMINI_API_KEY` is set (SA-04).

Every export so far was run by hand. Meanwhile the same enrichment already runs in CI after each scrape (`Enrich job attributes` / `Enrich US eligibility`, `ENRICH_ENABLED` / `US_ENRICH_ENABLED`, rules only since ADR-0024 §7), so the Mac's enrichment pass repeated work.

## Options Considered
1. **Keep the Mac launchd job, fix permissions.** This needs Full Disk Access for `/bin/bash` (granted to every bash script launchd runs) plus a plist change; it still depends on the laptop being awake and on time.
2. **Export in CI, publish to S3.** This is robust and gives a stable location, but it needs an AWS account, a bucket with public access blocked, an OIDC role for CI and a read-only key on the Mac. It is the most setup, and one misconfigured policy makes the bucket public.
3. **Export in CI, publish to Google Drive.** The repo has old Drive OAuth code, but refresh tokens of OAuth apps in "testing" mode expire after 7 days (silent breakage), and the Drive sync folder on the Mac is privacy-protected like `~/Documents`.
4. **CI only enriches; the Mac runs the export on demand.** This stores nothing new, but it is not hands-off: the owner must trigger the export.
5. **Export in CI, publish as a GitHub Actions artifact; the Mac pulls it with `gh` (chosen).** No new account or secret: CI already holds `DATABASE_URL`, and the owner's `gh` login reads the artifact.

## Decision
Option 5:
- `scrape-daily.yml` gains **Export jobs for the job search**, right after `Enrich US eligibility`, followed by **Upload job export artifact**.
- The export is gated by repo variable `EXPORT_ENABLED == 'true'` (default off). It skips on the same dispatch modes as enrichment (backfills, location audit, fixture, rollback, publish-only) and when the scrape exit code is `1`.
- The export and the upload are both `continue-on-error: true`; the export and upload have `timeout-minutes` 2 and 1, so it never fails the scrape and fits the scheduled worst case: 115 min, which is the 2-hour cadence minus 5 (repo test).
- It runs `scripts/job-export/export_jobs.py --within ${EXPORT_WITHIN:-1d} --sources ashby,greenhouse,lever` inside `BEGIN READ ONLY`, and **never with `--hide-applied`**: the applied-jobs tracker is private and stays on the owner's Mac.
- The artifact is named `job-export` and holds `jobs-latest.json` and `jobs-latest.csv`, with 3-day retention.
- On the Mac, a pull script downloads the newest `job-export` artifact with `gh`, hides already-applied jobs with whole-token key matching, and writes the same `out/jobs-latest.*` files that the shortlist step already reads. The batch skill runs it first.
- Enrichment stays in the existing CI steps. The Mac launchd job is retired.

## Consequences
- **Invariants:**
  - The export step has no secret in its own `env`; `DATABASE_URL` comes from the job env, and `GEMINI_API_KEY` still reaches only the four enrichment steps.
  - The export is read-only: the transaction is `BEGIN READ ONLY`, so Postgres rejects any write.
  - The CI export never hides applied jobs.
  - The artifact contains only `jobs-latest.*` and is kept 3 days.
  - Guarded by `scripts/repo-tests/toggles.test.mjs` (step order, gates, no secrets, upload only on success, retention, worst-case budget) and `scripts/repo-tests/job-export.test.mjs`, which runs the 32 Python unit tests of `scripts/job-export/tests/`, including SQL tests against a throwaway local Postgres (in CI they must run, not skip).
- **Code location:** `scripts/job-export/export_jobs.py` is a copy of `Job-Search/job-export/export_jobs.py`. A change to the export rules must be made in both copies until the owner retires the manual copy.
- **Visibility:** the repo is public, so its artifacts can be downloaded by any signed-in GitHub user. The artifact holds only public job postings (title, company, location, dates, salary, description, apply URL) and no applied-jobs information.
- **Freshness:**
  - A new file lands about 1 h 40 min after each scheduled scrape starts, 7 times a day.
  - Overnight, the 7 PM run's file stays the newest until about 8:40 AM.
  - `EXPORT_WITHIN` widens the window without a code change.
  - The window semantics (first publish date vs first seen) are still owner decision 1 of the audit (SA-02).
- **Rollback:** set `EXPORT_ENABLED=false`; the scrape is unaffected. The manual `run_pipeline.sh` path still works.
