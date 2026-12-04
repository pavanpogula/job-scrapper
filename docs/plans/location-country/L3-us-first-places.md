# L3 — US-first places: parser rules, `resolveJobPlace`, normalizer version (Antigravity prompt)

> Paste into Antigravity: `Read docs/plans/location-country/L3-us-first-places.md and implement it exactly.`
> Shared spec: `docs/plans/location-country/00-PLAN.md`. Measured data: `docs/plans/location-country/AUDIT.md` (both runs). Where this prompt is more specific, this prompt wins.
> A **verified reference implementation** is in `docs/plans/location-country/L3-place-reference.ts.txt`. It was run on 2026-12-04 against all 138 golden rows (0 regressions, all 18 pending `L3` rows fixed), the 49 new rows in `L3-new-golden-rows.json` (all pass) and a 20,000-string fuzz (no throw). Port it; do not invent different rules. Where this prompt and the reference disagree, stop and report.

**Goal:** make the US filter's input data right, without changing anything the audit showed to be fine.

1. **Parser rules** in `place.ts`: a small **(city, code)** deny-list so `Bengaluru, IN` is India but `Hamburg, PA` stays US (G7); a US-only city list (G3); the text patterns the audit measured; "US wins" for multi-location strings.
2. **`resolveJobPlace`**: one resolver used by the Ashby, Greenhouse and Lever clients so free text, structured addresses, offices and secondary locations agree (G4, G5, G8, G9).
3. **`_normVersion` 1 → 2** on Greenhouse and Lever, so the regular scrape rewrites changed rows without moving `lastUpdatedAt`.

About 1,300 null-country jobs become US and about 25 false-US jobs get their real country (`AUDIT.md`). Nothing else may change.

## WHY (from the audit)

- 12,573 jobs have no country, 81% Greenhouse; the largest fixable block is US city names without a state (`San Francisco` 302, `Chicago` 157, `New York City` 163, `Austin` 74 …).
- "Suspect US" is 29,856 jobs but they are almost all real US places. Only **25 jobs** are known false-US. A rule that nulls bare ambiguous codes would delete real jobs; a name-only city list would break `Hamburg, PA`. So the deny-list is keyed by **(city, code)**.
- Ashby ignores free text (`United States`, `Remote (US)`, `San Francisco`), Lever lets an explicit country beat the text, Greenhouse picks the first office: all three need one shared resolver.

## HARD RULES

- **Do not touch** `Sanitizer.ts`, `computeJobContentHash` / the 17-field content hash (BF-011), `ResolveLastUpdated.ts`, `isRemote` or `workplaceType` anywhere (the `isRemote` fix is L5 and read-time only, see 00-PLAN G10), `toIsoCountry` / `Country.ts` (G6 deferred), the API, the cache, the enrichment code, Prisma schema, workflows.
- **No non-US city list and no country guesses** beyond the data tables below. Do not add cities because they look plausible.
- Every row in `backend/tests/fixtures/place-golden.json` that passes today must still pass; **never delete or loosen a row**. The 18 `L3` pending rows must flip to normal rows; the 2 `deferred` rows stay.
- No new `any`. Every new file and exported function gets a JSDoc `@file` / `@summary` / `@tags` block. Preserve existing docstrings.
- TDD: write the failing tests first (Task 3), then the code.
- Agent rules: edit only `docs/agents/rules/*.md`, then `node scripts/agents/sync-shells.mjs`. Never edit `.claude/rules/` or `.agents/rules/` by hand.
- Never read, print, stage or commit `.env*`, `apikeys/`, `output/`, `backend/output/`, `.vercel/`. Never connect to production; DB tests run under the LOCAL-DB guard only.
- Never push to `main`, never merge, never force-push; publish only with `scripts/agents/push-branch.sh`.

## PRECONDITION

- Branch `feat/loc-3-us-first-places` from `origin/main`. STOP and report if `origin/main` lacks `backend/tests/fixtures/place-golden.json`, `backend/src/lib/ats/nonUsCities.ts`, `docs/plans/location-country/L3-place-reference.ts.txt` or `docs/plans/location-country/L3-new-golden-rows.json`.
- Run `npm --prefix backend test -- PlaceGolden LocationAudit GreenhouseClient LeverClient AshbyClient LastUpdated` first and confirm green.
- Commit after each task so the PR reads in order.

## TASK 1 — data module (`backend/src/lib/ats/nonUsCities.ts`)

Replace the L2 `NON_US_CITY_SEED` with the pair table from the reference (`NON_US_CITY_BY_CODE`): per code `IN`, `DE`, `IL`, `CO`, `GEORGIA` (the full state name `Georgia`), `CA`, a `country` and a set of lower-case, diacritic-free, hyphen-free city names. Exports: `NON_US_CITY_BY_CODE`, `foldCityName(raw)` (NFD strip, lower case, `-`, `_` and `.` to space, collapse spaces), `foreignCountryForCity(city, code)` returning the country or `null`. Use **exactly** the cities in the reference; add none.

Switch `LocationAudit.ts` table 2 ("Suspect US with a known non-US city") to `foreignCountryForCity(cityPart, code)` so `Hamburg, PA` is no longer listed and `Bengaluru, IN` is. Update `backend/tests/unit/LocationAudit.test.ts` (including its `NON_US_CITY_SEED` describe block, which becomes a `NON_US_CITY_BY_CODE` block): the old name-only assertions are replaced, not weakened (a test asserts `Hamburg, PA` is **not** flagged and `Hamburg, DE` is). Keep every other audit table unchanged.

## TASK 2 — golden fixture first (tests before code)

1. Merge the 49 rows of `docs/plans/location-country/L3-new-golden-rows.json` into `backend/tests/fixtures/place-golden.json` (append, keep order and fields), then `git rm` the new-rows file.
2. For the 18 rows with `"pending": "L3"`: delete `pending` and `current`, keep `note`. The 2 `deferred` rows are untouched.
3. `backend/tests/unit/PlaceGolden.test.ts`: change the guard "at most 20 `L3` pending rows and exactly 2 `deferred`" to "**0** `L3` pending rows and exactly 2 `deferred`"; keep every other check. Add `placeScope` cases for `AMER` (`region-group`) and `Distributed` (`global`).
4. Add a fuzz-style test: 5,000 pseudo-random strings (fixed seed, alphabet from the reference run: letters, `ñ`, `東`, `😀`, a lone `\ud83d`, `_ - – , ( ) | / .`, digits, `US CA IL Remote Office HQ D.C. preferred Georgia`) never make `parsePlace` throw and always give `country` that is `null` or two upper-case letters.
5. Run: the new and flipped rows must fail now, everything else passes.

## TASK 3 — `place.ts`

Port the reference into `backend/src/lib/ats/place.ts`. Required shape:

- `parsePlace` keeps its signature and return shape (`postal`, `country`, `region`, `city`, `scope`). The existing main loop stays; only these things change, in this order: a `normalise()` step before the comma split (qualifier parentheses, `Office`/`HQ`/`Headquarters`, `_`, `preferred`, `D.C.`, `US -`/`US-CA-` prefixes, `ST-City` prefix for non-ambiguous codes only, `City - State name`, `Remote <Country>`, trailing `(Country)`); the deny-list check inside the US-state branch (a US code whose preceding part is a foreign city for that code resolves to that country, region `null`); and, **only when no country was found**, the US city list, then the "US wins" scan (a US marker anywhere, or two or more distinct US state-code tokens).
- The **`PREFIX_BLOCKED`** set (`CA`, `CO`, `DE`, `IL`, `IN`) must stay: those prefixes are ambiguous and must not be rewritten.
- `placeScope`: add `amer` to the region-group words and `distributed` to the global words. Nothing else changes in it.
- `resolveJobPlace({ primary, secondary?, explicitCountry?, structured? })` exactly as in the reference, exported, with JSDoc. Order: structured US wins; any text candidate that is US wins; structured non-US; explicit country unless a text country contradicts it; first text country; else empty.
- `US_CITY_LIST` holds exactly: `san francisco`, `san francisco bay area`, `chicago`, `new york city`, `austin`, `los angeles`, `houston`, `seattle`, `boston`, `emeryville`. Names with a major non-US namesake or a second US state (`portland`, `columbia`, `cambridge`, `london`, `paris`, `birmingham`, `richmond`, `springfield` …) are **not** on it.
- Update the comment near the old `place.ts:41` that documents `Tbilisi, Georgia` as US.

Gate: `npx jest PlaceGolden` is fully green and the fuzz test passes.

## TASK 4 — the three clients

Use `resolveJobPlace`; keep every other behaviour of each client. Small helper `secondaryTexts(list)` (maps `Array<{location?: string} | string>` to non-empty strings) goes in `place.ts` with a unit test.

- **`AshbyAtsClient.ts`** (the block that sets `cleanCountry`, `cleanRegion`, `cleanCity`): `resolveJobPlace({ primary: cleanLoc, secondary: secondaryTexts(job.secondaryLocations ?? cleanMetadata.secondaryLocations), structured: postal && toIsoCountry(postal.addressCountry) ? { country: toIsoCountry(postal.addressCountry), region: cleanRegion-from-postal, city: cleanCity-from-postal } : null })`. The returned `postal` field stays the raw postal object.
- **`Scraper.ts` `generateHash`** (the test-only mirror of the Ashby path, near `country: toIsoCountry(postal?.addressCountry)`): make the same call so it stays in step with the client. Do not delete it. If `ScraperCore.test.ts` or `ScraperRunAll.test.ts` expected values change, list the cases in the PR body.
- **`GreenhouseClient.ts` `parseGreenhouseOfficePostal`**: add a `secondaryLocations` parameter; compute `place = resolveJobPlace({ primary: locationText, secondary: [...secondaryTexts(secondaryLocations), ...offices.map(o => o?.location)] })`; keep the "fuller office" refinement (same country and same city as an office that has a region and city: use the office) and keep the final US-text fallback. Greenhouse `isRemote` / `workplaceType` stay as they are.
- **`LeverClient.ts`** (the block with `const country = explicitCountry ?? parsedPlace.country`): `resolveJobPlace({ primary: location, secondary: secondaryTexts(secondaryLocations), explicitCountry })`; `region`, `city`, `postal` come from the result.

Tests (add to the existing suites, do not create parallel ones): primary `London, UK` + secondary `New York, NY` → US/NY/New York; `London, UK` + `Paris, France` → GB; Lever `country: 'US'` + `Toronto, ON` → CA; Lever `country: 'US'` + `Remote` → US; Greenhouse `Remote` with offices `Toronto, Canada` and `New York, NY` → US; Ashby without `postalAddress` and `location: "Berlin, Germany"` → DE; Ashby `location: "United States"` without postal → US; Ashby with postal CA/ON/Toronto and a secondary `New York, NY` → US; Ashby with a US postal keeps its region and city; the existing same-city "fuller office" Greenhouse test still passes. Existing tests that asserted the old G8/G9 behaviour may change, and each such change is listed in the PR body.

## TASK 5 — normalizer version

`_normVersion: 1` → `2` in `GreenhouseClient.ts` and `LeverClient.ts`; update `GreenhouseClient.test.ts` and `LeverClient.test.ts` (they assert `1`). Do not edit `ResolveLastUpdated.ts`; `LastUpdated.test.ts` Rule 6 already proves a version bump keeps `lastUpdatedAt` and `lastUpdatedSource`. Add one test there that uses the real `_normVersion` 1 → 2 pair with a changed `country` in `contentHash` input and asserts the stored `lastUpdated*` are kept.

## DOCS (same PR)

- `CHANGELOG.md` `[Unreleased]`: one entry (root cause: city-only and pattern strings left 12,573 jobs without a country, 25 jobs were false US, three clients resolved places three ways; guarded by `PlaceGolden.test.ts`, the client suites, `LastUpdated.test.ts`).
- `docs/testing.md` §6 place-golden entry: 0 pending `L3`, 2 deferred; the rule "new parser rule = new golden row first".
- `docs/agents/context.md` (+ "Last updated" line) and `docs/agents/rules/scraper-invariants.md` rule 10: add "deny-list is keyed by (city, code); a US city list entry needs no non-US namesake; `resolveJobPlace` is the only place that merges text, structured, offices and secondary locations". Then `node scripts/agents/sync-shells.mjs`.
- `backend/docs/module-reference.md`: `resolveJobPlace`, `nonUsCities.ts`.
- `docs/plans/location-country/00-PLAN.md`: status line "L3 implemented in the open PR"; nothing else.
- `npm --prefix backend run docs:generate`.

## VERIFY

1. `git diff origin/main --stat` shows no change in `Sanitizer.ts`, `ResolveLastUpdated.ts`, `Country.ts`, `backend/prisma/`, `backend/src/api/`, `backend/src/cache/`, `backend/src/enrichment/`, `.github/`.
2. `git diff origin/main | grep -nE "^[+-].*(isRemote|workplaceType)"` prints nothing from `src/` files.
3. `npm --prefix backend test` green; the content-hash tests (BF-011) green; `scripts/check-all.sh --no-install` green; `node --test scripts/repo-tests/*.test.mjs` green; `node scripts/agents/sync-shells.mjs --check` green.
4. Publish with `scripts/agents/push-branch.sh`. The PR body lists: golden rows (total, 0 pending `L3`, 2 deferred), tests that changed because they asserted old G8/G9 behaviour, and "no change to `isRemote`, `workplaceType`, `contentHash` inputs other than `country`/`region`/`city`".

## AFTER MERGE (owner, GitHub only)

1. **Do not deploy anything.** Nothing live changes yet.
2. The next scheduled **Daily scrape** rewrites changed rows. In its step summary, check that the number of updated jobs is in line with a normal run (no jump of thousands). Greenhouse and Lever rows keep `lastUpdatedAt` (Rule 6). A few hundred Ashby rows whose country becomes US may be stamped `detected`, which is accepted.
3. Then dispatch **Daily scrape** with only `location_audit` and send me the summary. Expected: `Country = null` falls from 12,573 by about 1,300, "Suspect US with a known non-US city" is 0, `Country = US` rises by about the same amount.
