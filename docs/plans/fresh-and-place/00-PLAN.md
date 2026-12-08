# Freshness, place and enrichment-reuse fixes (FP1–FP6)

Written 2026-12-08 from a code trace of `main` at `de32464` (backend code identical to `origin/main` `ced3f8c`, which added BF-030 / ADR-0024; next free ids BF-031, BF-032), checked twice against the code. Every phase is one branch and one PR; the owner merges and deploys. Paste one phase at a time into Antigravity: `Read docs/plans/fresh-and-place/00-PLAN.md and implement phase FPn exactly.`

## Why
| # | Problem | Where | Effect |
|---|---|---|---|
| B1 | A change to **our** place parser changes `contentHash`, so `resolveLastUpdated` stamps the job "updated now" (rule 2). Greenhouse and Lever are protected only while someone remembers to bump `_normVersion`; Ashby has no version at all. | `backend/src/core/ResolveLastUpdated.ts` rules 2 and 6; `Scraper.ts` `processCompanyJobs` hashes `country`/`region`/`city` | Old jobs show as fresh on the site ("Date Posted") and in the job export. Clusters seen: ~203 old Ashby jobs stamped 2026-12-04 ~09:50Z and ~67 at ~23:10Z, right after #69/#72. |
| B2 | Both enrichment pickers re-pick a row whenever `contentHash` changes, even when the text they read did not change. The attribute writer then overwrites the row: a rules-only run replaces a paid model answer with a low-confidence rules answer and clears `attrsModelVersion`; the next `--ai` run pays again. | `enrichment/picker.ts` (`attrsDescHash IS DISTINCT FROM contentHash`), `enrichment/writer.ts` (always writes source/confidence/modelVersion), `enrichment/us/picker.ts` (`usDescHash`) | Wasted model calls after every parser change, salary edit or sanitizer change; the scheduled runs are rules-only, so they silently discard Gemini answers. Matters more on free tiers (daily request caps). |
| B3 | Parser gaps: `NYC`, `SF \| NYC \| Seattle`, `Hybrid - SF, NYC`, `San Francisco / New York / Remote`, `New York, New York - Stamford, Connecticut`, `San Francisco, CA (SF HQ)` give no country; `Remote, IN` is read as Indiana. | `backend/src/lib/ats/place.ts` `normalise`, `parsePlace` | US jobs missing from the US filter; the US validator rejects true US evidence because it uses `parsePlace`. |
| B4 | US validator accepts time-zone evidence ("alignment with U.S. Eastern time zones") as US, and rejects evidence that starts with the prompt label `Location:`. | `enrichment/us/validate.ts` `satisfiesVerdictCue`, `matchesNormalizedPosting`; prompt label at `us/prompt.ts:92` | False US for global roles; lost true answers. |
| B5 | Experience rules miss "6+ years … Bonus points if …" (`MONEY_LINE_RE` treats "bonus" as pay) and a bare `REQUIRED` heading (`REQ_HEADING_RE`). Both come out `null` with **high** confidence, so the model never sees them. | `enrichment/rules/years.ts` | Jobs needing 6+ years pass the "≤ 5 years" filter. |
| B7 | Rule 6 swallows the next real edit after a `_normVersion` bump. The version lives only in `metadata`, which is not hashed; a row whose hash did not change at the bump is never rewritten (`Scraper.ts:482` updates only on hash change or reactivation), so it keeps the old version. Its next genuine employer edit then has `prev v2 ≠ next v3` and rule 6 keeps the old date. Reproduced with `resolveLastUpdated`. | `ResolveLastUpdated.ts` rule 6; `Scraper.ts` `toUpdate` filter | Greenhouse rows (v2→v3 in #72) and Lever rows (v1→v2 in #69) lose their first real update after each bump: edited jobs never surface in "posted within". |
| B6 | Site filter is labelled "Date Posted" but filters on `lastUpdatedAt`; the export has no "newly posted" option. | `frontend/src/components/jobs/JobFiltersBar.tsx`, `api/db/queries.ts:113` | Misleading; owner wants new postings. |

Known, not fixed here (record in `backend/docs/known-issues.md`): an Ashby board that flips between the Posting API and the GraphQL fallback changes the hash (fallback has no description), so the next REST fetch stamps "detected" and re-enriches; rule 6 also hides a real edit that lands in the same scrape as a `_normVersion` bump.

## Order (do not reorder)
FP1 → deploy → FP2 → deploy → (owner runs FP3 dry-run count) → FP3 → deploy → scrape → FP4 → FP5 → FP6. FP3 before FP1 would re-stamp every job whose country changes; FP5 before FP2 would make one rules-only run wipe every stored model answer.

## AI usage (estimates; real Gemini cost ≈ 2.2× the code's estimate)
Measured per call: attributes ≈ $0.0004 (227 calls ≈ $0.09 on 2026-12-08), US ≈ $0.00025 (114 calls). Low-confidence share of new jobs ≈ 9.5% (223 of 2,383).

| Change | Without FP2 | With FP2 |
|---|---|---|
| FP1 | none (hash and pickers unchanged) | none |
| FP3 rollout, N rows change country | rules re-run on all N (free); `--ai` re-asks ≈ 0.095·N low rows ≈ $0.00004·N (N = 5,000 → ~475 calls, ~$0.19). Rows going null→US leave the US queue (saves future calls); `Remote, IN` rows enter it. | model rows keep their answers; only rows never sent to a model are asked |
| FP5 if done by bumping `ATTRS_VERSION` (today's mechanism) | every active row re-picked (rules ~4 s per 1,000 rows); every low row and every model-answered row re-asked: ≈ 9,500+ calls ≈ $3.80+ per 100k active rows, ~19 `--ai` runs at 500 calls; any rules-only run in between wipes all stored model answers | only `ATTRS_RULES_VERSION` bumps; rules re-run; stored model answers kept; ≈ 0 extra calls |
| FP1 B7 catch-up | none (hash unchanged, enrichment not re-picked) | none |
| Ongoing | each employer edit of a low or null-country row re-asks the model | only real description/title/location edits re-ask |

Owner, read-only, to put real numbers on this (Neon SQL editor):
```sql
SELECT count(*) FILTER (WHERE active)                                   AS active,
       count(*) FILTER (WHERE active AND "attrsConfidence" = 'low')     AS attrs_low,
       count(*) FILTER (WHERE active AND "attrsSource" = 'model')       AS attrs_model,
       count(*) FILTER (WHERE active AND "usSource" = 'model')          AS us_model
FROM "Job";

-- B1 size: old jobs stamped "detected" in the 2026-12-04 windows (timestamps are UTC)
SELECT source, count(*) FROM "Job"
WHERE active AND "lastUpdatedSource" = 'detected'
  AND "lastUpdatedAt" >= '2026-12-04 00:00' AND "lastUpdatedAt" < '2026-12-05 06:00'
  AND "publishedAt" < '2026-11-27'
GROUP BY 1;

-- B7 size: rows still on an old normalizer version (each will lose its next real edit)
SELECT source, metadata->>'_normVersion' AS v, count(*) FROM "Job"
WHERE active AND source IN ('GREENHOUSE', 'LEVER') GROUP BY 1, 2 ORDER BY 1, 2;

-- FP3 decision: how many jobs use an ambiguous "Remote, XX" location
SELECT l.name, count(*) FROM "Job" j JOIN "Location" l ON l.id = j."locationId"
WHERE j.active AND l.name ~* '^remote\s*[,-]\s*(IN|DE|CA|CO|IL)$'
GROUP BY 1 ORDER BY 2 DESC;
```
Do not rewrite past `lastUpdatedAt` values: old values are not stored, false and real bumps cannot be told apart, and they age out of the 1d/7d windows.

---

## FP1 — keep `lastUpdatedAt` when only our place parsing changed (BF-031)
Branch `fix/fp1-place-only-freshness` from `origin/main`. TDD: write the failing tests first.

1. `ResolveLastUpdated.ts`: add `placeOnlyChange?: boolean` to `NextJobInput`. New rule, placed after rule 6 and before rule 2: if the hash changed and `next.placeOnlyChange === true`, return the stored `lastUpdatedAt`/`lastUpdatedSource`; when the stored date is null, fall back to rule 1 (`resolveLastUpdated(null, next, now)`). Update the rules comment block.
2. `Scraper.ts`:
   - `ProcessedJob` gets optional `hashInput?: ContentHashFields`. In `processCompanyJobs` build the object passed to `computeJobContentHash` once, pass it to the hash, and store it on the processed job.
   - Add `country: true, region: true, city: true` to the three `select` blocks in `batchUpsertJobs` (lines ~466, ~547, ~580) and to the `existingRows` type; extend `PrevJobState` with optional `country`, `region`, `city`.
   - In `buildUpsertArgs` compute `placeOnlyChange = !!prev && !!job.hashInput && prev.contentHash !== job.contentHash && computeJobContentHash({ ...job.hashInput, country: prev.country ?? null, region: prev.region ?? null, city: prev.city ?? null }) === prev.contentHash` and pass it in the `next` argument of `resolveLastUpdated`. Do not change what is written for `country`/`region`/`city`/`contentHash` (the new place and hash are still stored, so enrichment behaviour is unchanged).
   - No change to `generateHash`, the create path, raw touches, or `computeJobContentHash`.
   - B7: in the fast path, also put a row in `toUpdate` when its stored `metadata._normVersion` differs from the scraped one (hash unchanged). Rule 4 already keeps its dates (hash unchanged), so the first scrape after a bump rewrites those rows once and the version catches up; stale rows from #69/#72 catch up on the next scrape. The standard and per-job paths already upsert every row. Expect one larger write on that scrape (size = B7 SQL above).
   - Keep FP1 to place fields only. Greenhouse/Lever `isRemote`, `workplaceType` and `employmentType` are also derived by our code, but an employer edit can change them without changing any hashed raw text, so substituting them would hide real edits; changes to those derivations keep using a `_normVersion` bump, which B7 makes safe.
3. Tests:
   - B7: a v2-stored row with unchanged hash scraped by v3 code is rewritten with metadata v3 and unchanged dates; after that, a real edit bumps (source `detected`).
   - `tests/unit/LastUpdated.test.ts`: place-only change keeps stored date and source; place-only with stored null date initialises per rule 1; hash change with `placeOnlyChange` false still bumps (rule 2); rule 6 unchanged.
   - Scraper-level test (pattern of `ScraperRunAll.test.ts`): existing row stored with `country: null` and the old hash; same posting scraped where the parser now yields `US` → row updated with country `US` and the new hash, `lastUpdatedAt` unchanged. Same scenario with an edited description → `lastUpdatedAt` = now, source `detected`. Same with edited location text → bumped.
4. Docs: `docs/bug-fix-log.md` BF-031 row (guarded by the tests above), `docs/testing.md` §6, `CHANGELOG.md` Unreleased, `backend/docs/architecture-and-workflows.md` freshness rules, `docs/agents/context.md` Regression Invariants one line (respect its 6,144-byte budget), known-issues entry for the GraphQL-flip case. `npm --prefix backend run docs:generate`; `scripts/check-all.sh --no-install`.

Acceptance: all checks green; no change to any snapshot or contract fixture.

## FP2 — reuse enrichment results when the inputs did not change (BF-032)
Branch `fix/fp2-enrich-input-hash`. Additive schema only (rule 7: no `@@unique`, no `--accept-data-loss`).

1. Schema: `Job.attrsInputHash String?`, `Job.usInputHash String?`. The scheduled scrape runs `prisma db push` as its first step; before the first **local** enrich run on the new code the owner runs `npx prisma db push --skip-generate` (or waits for one scheduled run), otherwise the pickers fail on a missing column.
2. Input hashes (pure helpers in `enrichment/text.ts`, using the existing whitespace-normalising `hashDescription` style), over exactly the text the steps read (`getDescriptionText` output, so the HTML fallback counts): attributes = `title + "\n" + description`; US = `title + "\n" + (locationName ?? "") + "\n" + description`.
2a. Split the version: `ATTRS_RULES_VERSION` (what `attrsVersion` stores; picker clause `attrsVersion < …`) and `ATTRS_MODEL_VERSION` (prompt/validator version; the picker's model-retry clause and the writer's `attrsModelVersion`). Both start at 2. A rules-only change bumps only the first, so it never re-asks the model.
3. Pickers select the stored input hash, `attrsVersion`, `attrsSource`, `attrsConfidence`, `attrsModelVersion` (US: `usSource`, `usInputHash`). The SQL picking conditions do not change.
4. `enrichment/run.ts` before the steps: a picked job whose stored `attrsInputHash` equals its computed input hash, whose `attrsVersion = ATTRS_VERSION`, and which is not being picked for a model retry (model enabled, low, `attrsModelVersion` null or older) is **carried forward**: write only `attrsDescHash = contentHash` (new raw-SQL function in `writer.ts`, same `WHERE active AND contentHash = v.desc_hash` guard, same columns rule BF-027) and count `carried`. Everything else runs as today and also writes `attrsInputHash`.
5. Never downgrade a model answer: after the rules step and **before the model step**, for a job whose rules result is `low` and whose stored `attrsSource = 'model'`, `attrsModelVersion = ATTRS_MODEL_VERSION` and `attrsInputHash` equals the computed input hash, put the stored attributes into `prior` (confidence `high`, source `model`), so the model step skips it. The writer must then keep `attrsModelVersion` for that row (today it writes `NULL` whenever `modelTried` is false, `writer.ts`), e.g. pass a per-row `modelVersion` instead of a boolean. If the rules now give `high`, the rules answer wins. This is what makes FP5 safe; without it, a version bump re-asks every model row (their stored version would no longer match) and a rules-only run wipes the answers.
6. US run (`us/run.ts`): same carry-forward for `usInputHash` (write only `usDescHash = contentHash`). Rules-decided rows are recomputed as today (free).
7. One-off backfill CLI `enrich:input-hash` (read titles/descriptions in keyset batches, `--max-rows`, `--dry-run`): fills `attrsInputHash`/`usInputHash` **only** for rows where `attrsSource = 'model'` or `usSource = 'model'` and the stored desc hash equals `contentHash`. Other rows fill naturally on their next enrichment.
8. Report: add `carried` to both summaries and `latest-enrich*.json`; update `toggles.test.mjs`/report tests as needed.
9. Tests: carry-forward when only salary/place changed; re-run when description changed; model answer kept when rules give low; model retry still happens for never-tried low rows; writer raw-SQL test (`enrichment-raw-sql.test.mjs`) still passes (no Prisma writes on `Job`, no `updatedAt`/`contentHash`/`lastUpdated*`). Docs: BF-032, ADR-0023 addendum, CHANGELOG, known-issues, context.md line.

## FP3 — parser gaps (after FP1 is live)
Branch `fix/fp3-place-gaps`. Rule 10 applies: golden rows are added, never deleted.

0. Read-only dry run first: add `--diff` to `audit:location` (`src/utils/LocationAuditCli.ts`): for active rows recompute the place **the same way each client does**, or the diff reports false changes: Ashby = location name + `metadata.secondaryLocations` + `postalAddress`; Greenhouse = export and reuse `parseGreenhouseOfficePostal` (`GreenhouseClient.ts:172`) with `metadata.offices` and `metadata.secondaryLocations`; Lever = `explicitCountry` from `toIsoCountry(metadata.country)` (`LeverClient.ts:304`). Print counts by `old country → new country` plus 20 examples per pair. Owner runs it against prod before and after the code change; the difference is N for the AI table above.
1. `normalise`: drop any parenthetical that contains `HQ`, `Headquarters` or `Office` (`San Francisco, CA (SF HQ)`); treat a leading `Hybrid -`/`Hybrid:`/`Onsite -` like the existing `Remote -` prefix.
2. `US_CITY_LIST`: add aliases `nyc` → New York City NY, `sf` → San Francisco CA, `sf bay area`/`bay area` → CA, `new york metropolitan area` → NY. No entry may have a non-US namesake.
3. Multi-place strings, only when no country was found: split the normalised text on `|`, ` / `, `;`, ` - `, ` & `, ` or `; parse each segment with `parsePlace`; ignore segments that are a bare 2-letter code; if any segment is US return US with no city/region ("US wins", same as the existing scan).
4. Full state name as the last of 3+ parts counts when another part is also a US state name or code (`New York, New York - Stamford, Connecticut`); keep the Tbilisi rule otherwise.
5. `Remote, IN` and `Remote, DE` (only `Remote` before an ambiguous code) resolve to no country, so the US step decides. Leave `CA`, `CO`, `IL` as US unless the owner's SQL above says otherwise.
6. Golden rows for every example here plus negatives: `Paris, TX` US, `Toronto, CA` CA, `Vancouver, BC` CA, `London or New York` US, `Mexico City` not US, `Tbilisi, Georgia` GE.
7. No `_normVersion` bump needed after FP1 (place-only changes no longer bump dates); bump it anyway only if a non-place field changes. Docs: CHANGELOG, place section of `backend/docs/architecture-and-workflows.md`, AUDIT follow-ups.

## FP4 — US validator guards
Branch `fix/fp4-us-validator`.
1. In `validateUsAnswer`, strip a leading prompt label from the evidence before the verbatim match. The labels `us/prompt.ts:91-93` emits are `Job title:`, `Location:` and `Workplace:`.
2. For verdict `us`, remove time-zone phrases before the cue test (`U.S. Eastern/Central/Mountain/Pacific time zone(s)`, `US time zones`, `EST/EDT/CST/CDT/MST/MDT/PST/PDT`, `ET/CT/MT/PT` next to "time"/"hours"); if no US cue remains, downgrade with reason `no_us_cue`.
3. Tests with the three real examples from 2026-12-08 (time-zone → unclear; `San Francisco, CA (SF HQ)` → us after FP3; `Location: APAC` label → verbatim match succeeds). CHANGELOG, known-issues.

## FP5 — experience rule misses (after FP2 is live)
Branch `fix/fp5-years-rules`.
1. `MONEY_LINE_RE`: `bonus` counts as pay only next to pay words (`bonus` + `%|\$|target|eligible|plan|structure|annual|signing|equity|compensation`), not `Bonus points`.
2. `REQ_HEADING_RE`: accept a bare `Required` / `Requirements:` heading line.
3. Golden rows in `JobAttributesGolden` for both real texts (Render "6+ years … Bonus points if…" → 6; Chief "REQUIRED / - 5+ years in data engineering" → 5) plus a pay line with "annual bonus" still skipped; P/R ≥ 0.90 holds (BF-026).
4. Bump `ATTRS_RULES_VERSION` to 3 (not `ATTRS_MODEL_VERSION`) so every row's rules re-run. With FP2 live, stored model answers stay; run the first backfill with `GEMINI_ENABLED=false`. Size: every active row is re-read (about 5.8 KB of description per row, so roughly 1.5 GB per 250k rows from Neon) and rules take about 4 s per 1,000 rows; the owner runs one `enrich:jobs --all --budget-min=60` locally rather than leaving it to the 10-minute scheduled budget. Note the detail fingerprint (`cache/detailIndex.ts`) includes `attrsVersion`, so every detail entry changes; harmless without Redis. CHANGELOG, BF-026 note.

## FP6 — wording and export
Branch `fix/fp6-posted-label` (frontend only, no API change): rename the "Date Posted" pill/label to "Posted or updated" (desktop and mobile; 3 occurrences in `frontend/src`), update UI tests and `frontend/docs/frontend-ui.md`. Keep `postedWithin` semantics. Owner decision, open: a separate "Newly posted" filter on `publishedAt` would need an additive API param (api-contract-sync rule) and is a bigger change; the rename is the minimum.

## Review log
- 2026-12-08 second review: added B7 (reproduced); FP2 split rules/model versions, moved the "keep model answer" check before the model step and fixed the writer's `attrsModelVersion = NULL`; FP3 dry run uses per-client inputs; FP4 real label names; FP5 bumps only the rules version and states the read volume; FP2 schema-push note for local runs. Rejected: substituting Greenhouse/Lever workplace/employment fields in FP1 (would hide real edits); rewriting past dates (cannot tell false from real); giving Ashby a `_normVersion` (B7 shows why version-in-metadata is fragile).
- Accepted trade-off in FP1: if an employer changes only Ashby's structured address (not the location text), the country changes without a date bump.
- Pre-existing, not in scope: a bare `Georgia` (or `Georgia - Remote` after FP3) reads as the US state; `db:normalize-countries` rewrites `contentHash`, which re-picks enrichment (manual script, rarely run).
Job-Search `job-export` (local, not this repo): `--new-only` filters on `publishedAt` instead of `freshAt`; add an `otherLocations` column from `metadata.secondaryLocations`.
