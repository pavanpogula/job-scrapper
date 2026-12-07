# Location & Country Correctness (US-first) Implementation Plan

> **For agentic workers (Antigravity):** each PR has its own self-contained prompt file `L<n>-*.md` in this folder. Run them **in order**; the owner squash-merges each before the next starts. Owner pastes: `Read docs/plans/location-country/L<n>-….md and implement it exactly.` This file is the shared spec; where a prompt file is more specific, the prompt file wins.

## Status (2026-12-07)

- **Execution order for this plan together with job-attributes E4–E6: `docs/plans/ROADMAP-filters.md`.** L5 and L6 below are *addenda* to E4 and E5: they extend the modules E4/E5 create and never add parallel ones.
- Revision 3. Re-scoped to **US jobs only**, extended with US-eligibility inference from the job description, and checked by two independent verification agents against the code (findings applied; see "Verification record").
- **Progress:** **L1 merged** (`#65`), **L2 merged** (`#67`, audit v2), **L3 merged** (`#69`, rolled out), **L4 merged** (`#72`, `#73`, `#74`; `#75` closed as Gemini-only), **L5 merged and live** (`#76`, extending E4 `#64`), **L6 in progress** (`docs/loc-6-ui-and-docs`, extending E5 `#71`).
- **Production runtime notes (2026-12-07):** `REDIS_URL` is not configured in production (API serves `generation: "live_db"` directly from Postgres; `publish_only` is skipped); `GEMINI_ENABLED=false` since `2026-12-07` (`ENRICH_ENABLED=true`, `US_ENRICH_ENABLED=true` run rules only).
- Owner decisions: **D3 settled 2026-12-04** (show only high-confidence US jobs).

**Goal:** Picking **United States** in the country filter returns every job that genuinely belongs to the US, including remote jobs whose location text names no country, and never returns a job that is not US. A job whose country cannot be established is left out of the US filter; it is never guessed.

**Architecture:** Measure first (read-only audit, run on GitHub), pin behaviour with a golden set, then: an ambiguity guard plus "any US location means US" in the shared place resolver, shipped with a normalizer-version bump so the regular scrape rewrites changed rows without touching freshness → a **US-eligibility enrichment pass** for jobs with no country (rules on the description, then Gemini only when unsure, every answer validated) in enrichment-owned columns → the API filter, facets and cache use one effective-country mapper → UI and docs. Scraper-owned columns (`country`, `region`, `city`) stay deterministic; everything inferred lives in columns the scraper never writes.

**Tech Stack:** TypeScript, Prisma/PostgreSQL (raw SQL for enrichment writes), **Jest** in `backend/` (`@prisma/client` is mocked by `backend/__mocks__/@prisma/client.ts`; DB behaviour is tested in `backend/tests/integration/` under the LOCAL-DB guard), Express 5, React 19 + Redux Toolkit (frontend: Vitest + MSW, tests in `frontend/src/test/`), GitHub Actions.

## Global Constraints

- **Production runs only through GitHub.** The owner never runs a database command against production from a laptop (`backend/.env` points at production). Every production read or write in this plan is a **Daily scrape** run (scheduled or dispatched). Agents never connect to production; every DB command in a prompt starts with the LOCAL-DB block from `docs/plans/job-attributes/E2-enrich-pass.md:75-81`.
- `country` is always a 2-letter uppercase ISO-3166 alpha-2 code or `null`; never a name, never `UK` (use `GB`).
- **A false US is worse than a missing US**, where the evidence is actually ambiguous (a bare `Remote`, a city nobody can place). It does not justify nulling `City, ST` strings: the audit shows those are overwhelmingly genuine US rows, so the parser keeps them US and removes **known** non-US cities via a deny-list (G7).
- Any location (primary or secondary) that resolves to the US makes the job's `country` `US` ("US wins"). Non-US jobs keep the primary location's country; no list of countries is stored.
- Scraper-owned vs enrichment-owned: the scraper writes `country`/`region`/`city`; the US-eligibility pass writes only its own columns via raw SQL; the scraper's upsert never names them. Neither touches `updatedAt`; enrichment never touches `contentHash` or `lastUpdated*` (ADR-0018).
- `computeJobContentHash` and its 17 fields are unchanged (BF-011).
- Every new file/function gets a JSDoc `@file` / `@summary` / `@tags` block. No new `any` (`scripts/any-ratchet.mjs`). No existing test weakened.
- Every PR ends with `scripts/check-all.sh --no-install` green (if only UI tests listed in `frontend/docs/known-issues.md` #FE-05 time out, re-run `npm --prefix frontend run check` alone and report both results), `npm --prefix backend run docs:generate` committed, a `CHANGELOG.md` `[Unreleased]` entry, and a Conventional Commit with a bulleted body (root cause, changes, tests, docs).
- Work on a feature branch off `origin/main`; publish only with `scripts/agents/push-branch.sh`. Never merge, never push `main`. Deploys stay manual (ADR-0016).
- Ids: **BF-030** and **ADR-0024** for this whole plan (BF-028 is reserved by job-attributes E4/E5, BF-029 is the enrichment surrogate fix; `docs/decisions/` ends at ADR-0023). Confirm both are still free before writing them.
- Agent rules are edited only in `docs/agents/rules/*.md`, then `node scripts/agents/sync-shells.mjs` regenerates `.claude/rules/` and `.agents/rules/` (`--check` must pass).
- Workflow changes follow `docs/agents/rules/ci-and-workflows.md`; new feature flags default **off** and are added to `scripts/repo-tests/toggles.test.mjs`. `workflow_dispatch` allows at most 25 inputs (14 exist today).

## Known gaps

Scope: **US** = needed for a US-only filter; **Defer** = only helps to say "not US" (a null country is already excluded from the US filter) or is not worth the churn now.

| # | Gap | Scope | Where (verified 2026-12-03) |
|---|---|---|---|
| G1 | Plain `Remote` / `Anywhere` / `Worldwide` leaves `country = NULL`, so a country filter hides it | US | `place.ts:79,104,108` |
| G2 | Region-group strings (`North America`, `Americas`, `EMEA`, `APAC`, `LATAM`, `Europe`) resolve to nothing; they must also never become US | US | `place.ts` (`Remote - Americas`, `Remote (EMEA)`, `EMEA` → null today) |
| G3 | City-only strings resolve to nothing or to region only. **US-only part is in scope** (audit: `San Francisco`, `Chicago`, `New York City`, `Austin`, `Los Angeles`, `Columbia, MO (Headquarters)`); non-US cities (`London`, `Amsterdam`…) stay deferred | **US** (US cities only) / Defer (rest) | `place.ts` (`London` → null; `New York` → US with region "New York", city null). Audit: 10,190 of 12,573 null-country jobs are Greenhouse |
| G4 | Ashby uses only `address.postalAddress`; the free-text `location` is not parsed when it is absent | US | live path `AshbyAtsClient.ts:63,106` → `Scraper.ts:625-650`. `Scraper.ts:245-274` is `generateHash` (used by `ScraperCore.test.ts:98`, `ScraperRunAll.test.ts:182`): keep it in step, never delete it |
| G5 | `secondaryLocations` never contribute to `country`: a job in London and New York is GB only | US | all three clients; `parsePlace` does not split `;` |
| G6 | `toIsoCountry` misses names (Turkey, Czech Republic, UAE, Korea…) | **Defer** | `Country.ts` |
| G7 | Ambiguous 2-letter codes: the US-state check runs before the country check, so a non-US city with a bare code becomes US | US, **low volume** | `place.ts` (US-state check before `toIsoCountry`). **Audit v2:** 25 known false-US jobs (0.014%): `Bengaluru, IN` 7, `Hyderabad, IN` 5, `Stuttgart, DE` 5, `Delhi, IN` 3, `Munich, DE` 2, `Gurugram, IN` 1, plus `Berlin, DE` 4 and `Tel-Aviv, IL` 2 seen in the full lists; `Bogota, CO` and `Tbilisi, Georgia` do **not** occur. The 27 ambiguous codes carry 29,856 jobs that are overwhelmingly genuine US places, so the fix is a small **(city, code)** deny-list, never a rule that nulls a bare code. Name-only lists are wrong (`Hamburg, PA` is a real town). Also recorded, not fixed (not a false US): `NL`, `SK`, `PE` resolve to Canada (Amsterdam, Bratislava, Lima) |
| G8 | Lever: explicit `raw.country` always beats the parsed country | US | `LeverClient.ts:305-307` |
| G9 | Greenhouse: with several offices, the same-city office or the **first parsed office** wins, so a mixed US/Canada list can give `CA`; the US-text fallback runs only when no office parses | US | `GreenhouseClient.ts:200-207` |
| G10 | `isRemote` disagrees with `workplaceType` for 9,105 jobs (5.0%); a remote filter shows hybrid jobs | **US**, but fixed at read time in L5, **not** in the scraper | Audit v2: 97% Ashby, where the API's own `isRemote` is `true` for Hybrid jobs (`San Francisco`, `London`). Not the substring in `Sanitizer.ts:348`. Changing the stored value would alter `contentHash` for about 8,900 Ashby rows (no `_normVersion` shield) and mark them `detected`; so L3 leaves `isRemote` alone and L5 defines an *effective remote* (`workplaceType = 'Remote'`, else `isRemote` when `workplaceType` is null) for the API filter and the DTO |
| G11 | Facet `countries` is capped at 20 and counts only non-null countries; no count of jobs with no country | US | `queries.ts:210,237-240` |
| G12 | Existing rows keep the old parser's values until they are rewritten | US | handled by the L3 normalizer-version bump (no separate backfill) |
| G13 | Jobs whose location names no country cannot reach the US filter | US | L4 |
| G14 | A `contentHash` change makes the next scrape stamp `lastUpdatedSource = 'detected'`, `lastUpdatedAt = now` for Greenhouse/Lever (their `sourceUpdatedAt` is null, `GreenhouseClient.ts:435`, `LeverClient.ts:406`); Ashby rows take Ashby's own date (rule 2) and never move backwards (rule 5) | US | `ResolveLastUpdated.ts`. Rule 6: when `metadata._normVersion` changes, the row is rewritten but keeps its stored `lastUpdated*` |
| G15 | The `country` filter runs in two places that must agree (SQL `queries.ts:68`; in-memory `matchesFilter` `contract.ts:279-289` used by `Publisher.ts:316-327` for pre-rendered `country=XX` views from `facets.countries.slice(0, 20)`) | US | L5 |
| G16 | The job-attribute picker re-picks a row when `attrsDescHash IS DISTINCT FROM contentHash` (`picker.ts`); a re-picked low-confidence row whose model call is skipped by the cap gets the rules answer and `attrsModelVersion = NULL` (`writer.ts`) | US | accepted cost, sized by L1 (see D6) |
| G17 | The Publisher rewrites a cached job detail only when its index value differs from `contentHash` (`Publisher.ts:410-413`) or on Sundays; values outside `contentHash` (like `usEligible`) would leave the cached detail stale (BF-019) | US | L5 extends E4's detail fingerprint |

## Decisions

- **D1 (settled):** no list-of-countries column. Any US location means US.
- **D2 (settled):** jobs with no country are inferred from the description; if nothing is found they are excluded from the US filter.
- **D3 (settled 2026-12-04, owner):** only high-confidence US verdicts are shown under the US filter; `worldwide`, `unclear` and low-confidence answers stay out and count as `unknownCountry`. Verdicts are stored in four states (`L4-us-eligibility.md`), so this can change later without a re-run.
- **D4 (settled by verification):** no new DTO field. The list/detail mapper emits `country = job.country ?? (usEligible === true && usConfidence === 'high' ? 'US' : null)`. Both selects (`LIST_SELECT`, `DETAIL_SELECT`) gain `usEligible` and `usConfidence`, so the Publisher snapshot and the DB path map identically and `matchesFilter` stays unchanged. Known limit (documented in L6): text search (BF-020) matches location text, so searching "United States" does not find inferred-US jobs.
- **D5 (settled by verification):** no place backfill script. L3 bumps the Greenhouse and Lever `_normVersion` (1 → 2) so the regular scrape rewrites every changed row from fresh source data with the scraper's own inputs, and rule 6 keeps `lastUpdated*`. Ashby rows keep Ashby's date under rules 2 and 5. Trade-off: a row whose hash did not change keeps `_normVersion: 1` in `metadata`; its next genuine content change is treated as a version bump once (freshness not advanced that one time). Accepted as the repo's designed mechanism (ADR-0021 rule 6). Inactive rows are not rewritten (they are never shown).
- **D6:** G16 cost is accepted: rows whose country changes are re-picked by the attribute pass; rules answers are deterministic (unchanged); only low-confidence rows among them spend model calls again. L1's `suspectUs` count sizes it before L3 merges.

## Review Focus

- `country=US` and `isRemote=true` together: exactly the US-remote set, including inferred-US remote jobs; no foreign remote leakage.
- `Remote - Americas`, `Remote (EMEA)`, `Remote - Canada`: never US from location parsing.
- `Tel Aviv, IL`, `Munich, DE`, `Bogota, CO`, `Mumbai, IN`, `Tbilisi, Georgia` → not US; `Vancouver, CA` → `null` (Vancouver, WA exists; never guess); `Atlanta, GA`, `Denver, CO`, `Chicago, IL`, `Atlanta, Georgia` → US.
- Cache HIT and DB responses are identical for `country=US` (api-cache rule 2), including job details after `enrich:us` (G17).
- After the L3 rollout scrape: no flood of `detected` updates.

---

## PR sequence

| PR | Prompt | Branch | Content | Changes prod rows? | Gate before starting |
|---|---|---|---|---|---|
| L1 | `L1-audit.md` | `feat/loc-1-audit` | Read-only audit CLI + `location_audit` workflow dispatch | No | none |
| — | owner | — | Dispatch `location_audit`, paste the step summary into `AUDIT.md` | No | L1 merged |
| L2 | `L2-golden-scope.md` (to write) | `test/loc-2-golden-scope` | Golden set + `parsePlace` `scope` (remote / region group) | No (`scope` not stored) | `AUDIT.md` committed |
| L3 | `L3-us-first-places.md` (to write) | `fix/loc-3-us-first-places` | Ambiguity guard, `resolveJobPlace` ("US wins"), G4/G8/G9, `_normVersion` bump | **Yes**, at the next scrape (`country`, `contentHash`) | L2 merged |
| L4 | **Done (`#72`–`#74`; `#75` closed, Gemini-only)** | `feat/loc-4-us-eligibility` | Columns, `enrich:us` pass, workflow step + dispatch, summary/precision fixes | Yes (new columns only) | L3 rolled out |
| L5 | **Done (`#76`, live)** | `fix/loc-5-us-filter-api` | Selects, mapper, filter, facets, detail fingerprint, contract sync | No (read path) | L4 backfilled; job-attributes **E4** merged |
| L6 | **In progress** | `docs/loc-6-ui-and-docs` | UI count of unknown country, docs, BF-030, ADR-0024 | No | L5 deployed; job-attributes **E5** merged |

### L1 — audit (prompt written: `L1-audit.md`)

Read-only `npm run audit:location` (logic in a pure function over fetched rows so Jest can test it without SQL) plus a `location_audit` boolean dispatch input on `scrape-daily.yml` that runs only the audit and writes it to the step summary. Outputs: countries (top + null), US count, null-country count, remote-with-no-country, null-country by source, top null-country location strings, `suspectUs` (US rows whose location ends in a bare ambiguous code or the name `Georgia` with no US marker or ZIP; sizes G7 and D6), and `remoteFlagMismatch` (`isRemote` vs `workplaceType`; sizes G10).

### L2 — golden set, `scope`, audit v2 (prompt written: `L2-golden-scope.md`)

- `backend/tests/fixtures/place-golden.json` + `backend/tests/unit/PlaceGolden.test.ts`: 100+ rows built from `AUDIT.md` (real strings), each with an exact `expect` or `notUs: true`; rows the current parser gets wrong carry `"pending": "L3"` with the wanted value. A precision gate: no `notUs` row may resolve to US unless it is pending.
- `parsePlace` gains an additive `scope: 'country' | 'region-group' | 'global' | null`. Hash-neutral: `country`, `region`, `city` are unchanged for every row.
- **Audit v2** (pure function only, no SQL change): suspect-US rows by source, a rare-string tail of the suspect rows (count ≤ 5, where real false-US rows such as `Tel Aviv, IL` live), and `remoteFlagMismatch` by source. The owner re-runs `location_audit` after L2 merges; the numbers size the L3 guard and the G10 fix.

### L3 — US-first places (prompt written: `L3-us-first-places.md`)

Scope was cut to what the audit measured. Three tasks, one PR, one `_normVersion` bump:

- **Parser rules (`place.ts`):** a small **(city, code)** deny-list for the foreign-dominant codes (`IN`, `DE`, `IL`, `CO`, `Georgia`, plus `CA`) so `Bengaluru, IN` is India and `Hamburg, PA` stays US (G7); a US-only city list from the audit (`San Francisco`, `Chicago`, `New York City`, `Austin`, `Los Angeles`, `Houston`, `Seattle`, `Boston`, `Emeryville`) (G3); text normalisations measured in the audit (`(Headquarters)`/`(Hybrid)` parentheses, `Office`/`HQ`/`preferred` words, `D.C.`, `US - City`, `ST-City`, `City - State name`, `Remote Canada`, `Canada (Remote)`, `Munich (Germany)`); and an intra-string "US wins" scan for multi-location strings (G1/G2 are already covered by `scope` from L2).
- **`resolveJobPlace`:** Ashby free-text fallback (G4), secondary locations (G5), Lever explicit-country conflicts (G8), Greenhouse offices (G9): "any US location means US".
- **Normalizer version (D5):** Greenhouse and Lever `_normVersion` 1 → 2 so rule 6 keeps `lastUpdated*`.
- **Not in L3:** `isRemote` (moved to L5, see G10), `toIsoCountry` gaps (G6), any non-US city list, any schema or workflow change.
- **Sizing:** about 1,300 null-country jobs are recoverable by these rules (`AUDIT.md`), about 25 false-US jobs change to their real country, none to null.


### L4 — US-eligibility pass (prompt: `L4-us-eligibility.md`)

- Schema (additive, nullable, no `@@unique`, outside `contentHash`, per `docs/agents/rules/prisma-schema.md`): `usEligible Boolean?`, `usConfidence String?` (`high|low`), `usSource String?` (`rules|model`), `usEvidence String?`, `usDescHash String?`, index `(active, usEligible)`.
- `usDescHash = contentHash` (there is no `descriptionPlain` column; the text lives in `Job.metadata`, and `contentHash` already covers description, location and country); picker: `active AND "isListed" AND country IS NULL AND "usDescHash" IS DISTINCT FROM "contentHash"`; a job that later gains a country is simply never picked again (the mapper prefers `country`).
- Pure `extractUsEligibility({title, location, descriptionPlain})` → `{eligible, confidence, evidence}`; model step reuses the E3 Gemini client, call cap and deadline; a model answer is accepted only if its evidence quote appears verbatim in the description; writer is one raw `UPDATE … FROM unnest` touching only the five `us*` columns. Put the code under `backend/src/enrichment/us/` (`enrichment-raw-sql.test.mjs` already scans `backend/src/enrichment/**`). Rule 9 (canonical `docs/agents/rules/scraper-invariants.md` + sync) gains one line for the `us*` writer.
- Workflow: post-scrape step `Enrich US eligibility` gated by new variable `US_ENRICH_ENABLED` (default off, `continue-on-error: true`, after `Enrich job attributes`), and dispatch input `us_enrich_backfill` (runs it alone, like `enrich_backfill`). Update `toggles.test.mjs`, `docs/agents/rules/ci-and-workflows.md` (+ sync), `docs/deployment-and-operations.md`, `backend/docs/cli-commands.md`, `backend/docs/database-and-cache.md`.

### L5 — API addendum to E4 (prompt to write after job-attributes E4 merges)

Extend `backend/src/lib/attrFilters.ts`, `backend/src/cache/detailIndex.ts`, the E4 facets and the E4 selects; do not create parallel modules. E4 itself is not changed by this plan.


- **Effective remote (G10):** the `isRemote=true` filter becomes `workplaceType = 'Remote' OR (workplaceType IS NULL AND isRemote = true)` in `queries.ts` and `matchesFilter` (BF-019 parity); the DTO `isRemote` is the same effective value; stored columns and `contentHash` are untouched. A parity test uses the audit shapes (Ashby `isRemote=true` + `Hybrid` is not remote; `isRemote=true` + `null` is remote).
- Add `usEligible`, `usConfidence` to `LIST_SELECT` and `DETAIL_SELECT` (`contract.ts`); D4 mapper.
- `country=US`: `andConditions.push({ OR: [{ country: 'US' }, { country: null, usEligible: true, usConfidence: 'high' }] })`; other countries unchanged. The filter-key builder lives in `backend/src/lib/cache/keys.ts` (a single `country` filter is cacheable).
- Facets: US bucket = `country = 'US'` plus inferred-high with the same `active`/`isListed` filter as the views; re-sort after adding; drop the 20 cap in `computeFacets` (the Publisher keeps its own `slice(0, 20)`); new `facets.unknownCountry` = active listed jobs with `country IS NULL` and **not** inferred-high.
- G17: extend E4's detail index value (`contentHash:attrsFingerprint`, `docs/plans/job-attributes/E4-api-filters.md:136`) with `usEligible` and `usConfidence`; test that changing only `usEligible` rewrites the cached detail.
- Tests: `CacheParity.test.ts` (same fixtures through the Prisma `where` object and through `matchesFilter` on mapped DTOs), `ApiTypes.test.ts`, `backend/tests/contract/ContractFixtures.test.ts`, and an integration test under the LOCAL-DB guard for the real SQL.
- `api-contract-sync` steps 1–6 in the same PR.

### L6 — UI and docs addendum to E5 (prompt to write after job-attributes E5 merges)

Extend the E5 filter bar and labels; do not add a second filter component.


- `frontend/src/test/countryFacets.test.tsx` (exists): show `unknownCountry` as a count; no 20-country cap exists in the frontend (`JobFiltersBar.tsx`), so no test for one.
- BF-030 entry (invariants: false-US guard, US wins, enrichment-owned `us*` columns, effective-country mapper parity, detail fingerprint), ADR-0024, `docs/testing.md` §6, `docs/agents/context.md` (+ sync), `backend/docs/known-issues.md` (search limit from D4, stale `postalAddress` column note), explorer.

## Rollout (owner, GitHub only)

1. **L1:** merge → **Actions → Daily scrape → Run workflow** with `location_audit = true` → copy the step summary into `docs/plans/location-country/AUDIT.md` (Claude or Antigravity commits it on a docs branch).
2. **L2:** merge (no row changes).
3. **L3:** merge. The next scheduled scrape rewrites changed rows (rule 6 keeps freshness). Verify in that run's step summary that updates are in line with a normal run (no thousands of extra `detected`), then dispatch `location_audit` again and compare `suspectUs` and null-country counts with `AUDIT.md`.
4. **L4:** merge. The columns reach the database at the next run's "Sync database schema" step (it runs for every run, including dispatches). Then dispatch `us_enrich_backfill = true` until its summary says complete, and check the summary's 20-row evidence sample. Set `US_ENRICH_ENABLED = true` for new jobs.
5. **L5:** merge → **Deploy to Vercel** `app = backend` → if Redis is configured, dispatch `publish_only = true` (the detail fingerprint makes every changed detail rewrite) → spot-check `/v1/jobs?country=US` and `/v1/jobs?country=US&isRemote=true` totals.
6. **L6:** merge → **Deploy to Vercel** `app = frontend` → dispatch `location_audit` once more and attach the before/after to `AUDIT.md`.

Rollback: L5 → redeploy the previous backend. L4 columns are inert without L5 (`US_ENRICH_ENABLED = false` stops writes). L3 → revert the PR and bump `_normVersion` again (3) so the next scrape restores the old values without a freshness flood.

## Review checklist (owner or Claude, per PR)

- L1: no write statement anywhere in the audit; the workflow input skips scrape/classify/enrich steps exactly like `enrich_backfill`; the step summary has only aggregates and location strings (no URLs, no descriptions).
- L2: no `country`/`region`/`city` change for non-pending golden rows; `scope` not persisted anywhere.
- L3: every Review Focus string tested; `_normVersion` bumped only for Greenhouse/Lever; `generateHash` still mirrors the Ashby path; no new freshness writes.
- L4: writer touches only `us*` columns; evidence quote verified verbatim; flag default off; key passed only to the enrichment steps.
- L5: selects include both new fields; DB vs cache parity test; detail fingerprint test; contract fixtures regenerated and synced.
- L6: BF-030/ADR-0024 written once; agent shells in sync.

## Verification record (2026-12-03)

Two independent read-only agents checked revision 2 (code truth; implementability). Applied in revision 3:
- Confirmed: G1, G7 (with real `parsePlace` outputs), G8, G10, G11, G15, G16, queries `andConditions`, Publisher `slice(0,20)`, `attrsDescHash` = `contentHash`, `publish_only` runs "Sync database schema", `deploy.yml` input `app` (both/frontend/backend), `sync-shells --check` and `docs-links` pass.
- Corrected: G4 (no dead Ashby path; `generateHash` is test-used), G9 (first office wins, not "nothing"), filter keys live in `lib/cache/keys.ts`, `enrichment-raw-sql.test.mjs` only scans `src/enrichment/`, test file names (`AshbyClient.test.ts`, `CacheParity.test.ts`, `ApiTypes.test.ts`; no `ApiQueries.test.ts`), Prisma is mocked in unit tests, the frontend has no 20-country cap, `Tbilisi, Georgia` and `Vancouver, CA` are false US today, `London; New York` cannot pass without a city list (inputs changed), Task 4 rows that already pass are regression rows, `SCRAPE_ENABLED=false` would also block dispatches (so no "pause the scrape" step).
- New in revision 3: production only through GitHub (audit and enrichment as dispatch inputs; no laptop DB commands), no backfill script (D5 normalizer bump via rule 6), detail-cache fingerprint (G17), selects must include the new fields, `usDescHash` on title + description, ids BF-030 / ADR-0024, one prompt file per PR.

## Not yet verified

- That every Ashby row carries a source `updatedAt` (otherwise it takes rule 2's `detected` path): L3 test with a fixture lacking it, and the L3 rollout check.
- Exact line numbers for L5/L6 after E4/E5 merge.
- Whether production has Redis configured (project notes say no; then cache publishing is inert and rollout step 5's `publish_only` is skipped).
