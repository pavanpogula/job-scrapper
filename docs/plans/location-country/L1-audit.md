# L1 — Read-only location audit: `audit:location` CLI and `location_audit` dispatch (Antigravity prompt)

> Paste into Antigravity: `Read docs/plans/location-country/L1-audit.md and implement it exactly.`
> Shared spec: `docs/plans/location-country/00-PLAN.md`. Where this prompt is more specific, this prompt wins.
> Line references were checked on 2026-12-03 against `origin/main` `78ab612`; re-confirm them before editing.

**Goal:** one read-only command that measures how countries, remote flags and location strings look in the live data, runnable only on GitHub (a `location_audit` dispatch of **Daily scrape**), so the owner can decide the size of L2–L4 from real numbers.

**Architecture:** `fetchLocationGroups(prisma)` runs one pinned aggregate SQL query; `summarizeLocationGroups(rows)` is a pure function that turns the grouped rows into a `LocationAuditReport`; `formatLocationAudit(report)` renders Markdown; `LocationAuditCli.ts` prints it to stdout and appends it to `$GITHUB_STEP_SUMMARY` when set. The workflow gets a boolean dispatch input that runs only this step, the same way `enrich_backfill` runs only the attribute backfill.

## WHY

- The plan's gap list (G1, G7, G10, G13) is based on code reading. Only real counts tell us whether a gap affects 10 jobs or 10,000, and the L3 parser fix's side effects (D6 in 00-PLAN) scale with `suspectUs`.
- The owner never runs a database command against production from a laptop (`backend/.env` points at production). So the audit must run inside the workflow.

## HARD RULES

- **Read-only.** No `INSERT`, `UPDATE`, `DELETE`, `$executeRaw`, Prisma `create`/`update`/`upsert`/`delete` anywhere in the new code. Only the one pinned `$queryRaw` below.
- Never connect to production. Every command that can reach a database runs after the LOCAL-DB block below, in the same shell.
- Never read, print, stage or commit `.env*`, `apikeys/`, `output/`, `backend/output/`, `.vercel/`.
- Output contains only aggregates and location strings. Never print job titles, descriptions, URLs, company slugs or ids.
- Do not change `parsePlace`, `toIsoCountry`, the scraper, `contentHash`, the API, or any existing step's behaviour for runs without `location_audit`.
- Agent rules: edit only `docs/agents/rules/*.md`, then `node scripts/agents/sync-shells.mjs`. Never edit `.claude/rules/` or `.agents/rules/` by hand.
- Never push to `main`, never merge, never force-push; publish only with `scripts/agents/push-branch.sh`.
- Every new file and exported function gets a JSDoc `@file` / `@summary` / `@tags` block. No new `any`.

## PRECONDITION

- Branch `feat/loc-1-audit` from `origin/main`. STOP and report if `origin/main` does not contain `docs/plans/location-country/00-PLAN.md`.
- STOP and report if `.github/workflows/scrape-daily.yml` no longer has the `enrich_backfill` input or the steps named below (`Enrich active companies metadata`, `Run scrape or fixture`, `Classify scrape telemetry`, `Enrich job attributes`, `Backfill job attributes`).
- Integration tests need a local Postgres, e.g. `docker run --rm -d -p 5432:5432 -e POSTGRES_USER=test -e POSTGRES_PASSWORD=test -e POSTGRES_DB=loc_test postgres:17.5`, then:

```bash
# LOCAL-DB block: run in the same shell before any command that can reach a database (backend/.env is auto-loaded and points at production)
export DATABASE_URL='postgresql://test:test@localhost:5432/loc_test'
export TEST_DATABASE_URL='postgresql://test:test@localhost:5432/loc_test'
case "$DATABASE_URL" in *localhost*|*127.0.0.1*) ;; *) echo "not local" >&2; exit 1;; esac
case "$TEST_DATABASE_URL" in *localhost*|*127.0.0.1*) ;; *) echo "not local" >&2; exit 1;; esac
```

## File structure

| File | Action | Responsibility |
|---|---|---|
| `backend/src/utils/LocationAudit.ts` | create | `LocationGroupRow`, `LocationAuditReport`, `fetchLocationGroups`, `summarizeLocationGroups`, `formatLocationAudit`, `AMBIGUOUS_STATE_CODES` |
| `backend/src/utils/LocationAuditCli.ts` | create | `main()` guarded by `require.main === module` (pattern: `backend/src/enrichment/EnrichCli.ts:164`) |
| `backend/src/lib/ats/place.ts` | modify | export the existing `US_STATE_CODE_SET` (add `export`, nothing else) |
| `backend/package.json` | modify | script `"audit:location": "npx ts-node src/utils/LocationAuditCli.ts"` |
| `backend/tests/unit/LocationAudit.test.ts` | create | pure-function tests |
| `backend/tests/integration/LocationAudit.test.ts` | create | real SQL against local Postgres (pattern: `backend/tests/integration/EnrichPass.test.ts:17-27`, `describeIfDb`) |
| `.github/workflows/scrape-daily.yml` | modify | input `location_audit`, step `Location audit`, skip conditions |
| `scripts/repo-tests/toggles.test.mjs` | modify | append one test |
| `docs/agents/rules/ci-and-workflows.md` | modify | rule 9 (then sync shells) |
| `backend/docs/cli-commands.md`, `docs/deployment-and-operations.md`, `docs/agents/context.md`, `CHANGELOG.md`, `backend/docs/project-explorer.html` | modify | docs |

### Task 1: Pure summary (test first)

**Interfaces:**

```ts
export interface LocationGroupRow {
  country: string | null; isRemote: boolean; workplaceType: string | null;
  source: string; location: string | null; n: number;
}
export interface LocationAuditReport {
  totalActiveListed: number;
  usCount: number;
  nullCountryCount: number;
  remoteNoCountry: number;                                   // isRemote || workplaceType === 'Remote', country null
  byCountry: { country: string | null; count: number }[];    // top 25 by count, then null always included
  noCountryBySource: { source: string; count: number }[];
  topNullCountryLocations: { location: string; source: string; isRemote: boolean; count: number }[]; // top 40
  suspectUs: { total: number; top: { location: string; count: number }[] };                          // top 30
  remoteFlagMismatch: { isRemote: boolean; workplaceType: string | null; count: number }[];
}
export const AMBIGUOUS_STATE_CODES: ReadonlySet<string>; // US state codes c where toIsoCountry(c) === c
export function summarizeLocationGroups(rows: LocationGroupRow[]): LocationAuditReport;
export function formatLocationAudit(report: LocationAuditReport): string;
```

**Definitions (pinned):**
- `suspectUs`: `country === 'US'`, the location string has no US marker (`US_TEXT_REGEX` from `place.ts`) and no 5-digit ZIP, and its last comma-separated part, trimmed, is either a code in `AMBIGUOUS_STATE_CODES` or the word `Georgia` (any case).
- `remoteFlagMismatch`: groups where `isRemote === true && workplaceType !== 'Remote'`, or `isRemote === false && workplaceType === 'Remote'`, summed by `(isRemote, workplaceType)`.
- Sorting: count descending, then string ascending; `null` sorts last.

- [ ] **Step 1:** Write `backend/tests/unit/LocationAudit.test.ts` with fixture rows (`remote` = `isRemote: true, workplaceType: 'Remote'`; `onsite` = `isRemote: false, workplaceType: 'OnSite'`; `source: 'ASHBY'` unless stated): `{US, remote, 'Remote - US', 10}`, `{null, remote, 'Remote', 7}`, `{null, onsite, 'London', 3}`, `{GB, onsite, 'London, UK', 4}`, `{US, onsite, 'Tel Aviv, IL', 2}`, `{US, onsite, 'Tbilisi, Georgia', 1}`, `{US, onsite, 'Chicago, IL 60601', 5}`, `{US, onsite, 'Austin, TX', 6}`, `{null, isRemote false, workplaceType 'Remote', 'Anywhere', 2}`. Assert: `totalActiveListed 40`, `usCount 24`, `nullCountryCount 12`, `remoteNoCountry 9`, `suspectUs.total 3` (Tel Aviv 2 + Tbilisi 1; Chicago has a ZIP, TX is not ambiguous, `Remote - US` has a US marker), `AMBIGUOUS_STATE_CODES` contains `IL`, `DE`, `CO`, `IN`, `CA`, `GA` and not `TX`, `NY`; `remoteFlagMismatch` equals exactly `[{isRemote:false, workplaceType:'Remote', count:2}]`; `formatLocationAudit` output contains no `http`.
- [ ] **Step 2:** `npm --prefix backend test -- LocationAudit` → FAIL (module missing).
- [ ] **Step 3:** Implement `summarizeLocationGroups`, `formatLocationAudit` (Markdown: a heading `### Location audit`, then one table per report field, location strings escaped for `|`), `AMBIGUOUS_STATE_CODES`.
- [ ] **Step 4:** Run → PASS.

### Task 2: Pinned query and CLI

**Pinned query** (`prisma.$queryRaw` tagged template, nothing interpolated):

```sql
SELECT j."country", j."isRemote", j."workplaceType", j."source"::text AS "source", l."name" AS "location", count(*)::int AS "n"
FROM "Job" j LEFT JOIN "Location" l ON l."id" = j."locationId"
WHERE j."active" = true AND j."isListed" = true
GROUP BY 1, 2, 3, 4, 5
```

- [ ] **Step 1:** Integration test (`describeIfDb`, localhost guard as in `EnrichPass.test.ts:25-27`): insert 3 companies/locations/jobs (one inactive, one unlisted, one active listed), call `fetchLocationGroups` → exactly one group with `n: 1`; then `summarizeLocationGroups` on it. Run under the LOCAL-DB block: `npm --prefix backend run test:integration -- LocationAudit` → FAIL.
- [ ] **Step 2:** Implement `fetchLocationGroups` and `LocationAuditCli.ts` (`dotenv.config({ quiet: true })`, one `PrismaClient`, print `formatLocationAudit` to stdout, `fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n')` when set, `$disconnect` in `finally`, exit 1 with a short message on error, never print the connection string). Add the npm script.
- [ ] **Step 3:** Run unit and integration tests → PASS. Run `npm --prefix backend run audit:location` under the LOCAL-DB block against the local test DB → prints the tables.

### Task 3: Workflow dispatch

- [ ] **Step 1 (test first):** append to `scripts/repo-tests/toggles.test.mjs` a test `scrape-daily.yml has a read-only location_audit dispatch` asserting: input `location_audit` exists, `type: boolean`, `default: false`; a step named `Location audit` with `if: inputs.location_audit == true` and `timeout-minutes` ≤ 15 whose `run` is `npm run audit:location` and which receives no `GEMINI_*` env; the steps `Enrich active companies metadata`, `Run scrape or fixture`, `Classify scrape telemetry`, `Enrich job attributes`, `Backfill job attributes` each have an `if` containing `inputs.location_audit != true`; the input count under `workflow_dispatch.inputs` is ≤ 25. Run `node --test scripts/repo-tests/toggles.test.mjs` → FAIL.
- [ ] **Step 2:** In `scrape-daily.yml`: add the input after `enrich_budget_min` (description: `Read-only location/country audit: run audit:location alone (no scrape, no classify, no enrichment)`); add `&& inputs.location_audit != true` to the five `if` conditions above (lines ~153, 159, 206, 211, 235); add the step `Location audit` right after `Backfill job attributes`. Keep the existing comment above "Classify scrape telemetry" accurate (mention the audit). The `fixer` job needs no change: it runs only when classify reports `actionable == 'true'`.
- [ ] **Step 3:** Run the toggles test → PASS; run `node --test scripts/repo-tests/workflows.test.mjs`.

### Task 4: Docs

- `docs/agents/rules/ci-and-workflows.md`: add rule 9 — "The `location_audit` dispatch runs only `Location audit` (read-only `audit:location`); every scrape, classify and enrichment step is skipped." Then `node scripts/agents/sync-shells.mjs` and `node scripts/agents/sync-shells.mjs --check`.
- `backend/docs/cli-commands.md`: `npm run audit:location` section (read-only, what each table means, runs on GitHub via `location_audit`).
- `docs/deployment-and-operations.md`: add `location_audit` to the inputs list (line ~54) and a short "Location audit" paragraph next to the job attribute backfill paragraph.
- `docs/agents/context.md`: add `npm run audit:location` to "CLI Commands".
- `CHANGELOG.md` `[Unreleased]`: `feat(audit)` entry (part of the location plan; BF-030 is written in L6, not here).
- `npm --prefix backend run docs:generate`.

## VERIFY

```bash
scripts/check-all.sh --no-install
node scripts/agents/sync-shells.mjs --check
git diff origin/main --stat
grep -rnE "executeRaw|\.update\(|\.upsert\(|\.delete\(|\.create\(" backend/src/utils/LocationAudit*.ts   # must print nothing
```

If only UI tests listed in `frontend/docs/known-issues.md` #FE-05 time out, run `npm --prefix frontend run check` alone and report both results.

## COMMIT

One commit, e.g. `feat(audit): read-only location/country audit and location_audit dispatch`, bulleted body (root cause: the plan's gaps are unmeasured; changes; tests; docs), ending with the attribution lines from the session. Then `scripts/agents/push-branch.sh` and report the PR link.

## DONE when

- All checks green; the PR description lists the files, the pinned query, and the exact owner step: **Actions → Daily scrape → Run workflow → `location_audit` = true**, then paste the step summary into `docs/plans/location-country/AUDIT.md`.
