# L2 — Place golden set, `scope`, and audit v2 (Antigravity prompt)

> Paste into Antigravity: `Read docs/plans/location-country/L2-golden-scope.md and implement it exactly.`
> Shared spec: `docs/plans/location-country/00-PLAN.md`. Measured data: `docs/plans/location-country/AUDIT.md`. Where this prompt is more specific, this prompt wins.
> The seed rows were generated on 2026-12-03 by running the live `parsePlace` on `origin/main` `27cf262`; every non-pending row passes today and every pending row fails today. Re-run the tests before you change anything to confirm that.

**Goal:** three things in one PR, none of which change any stored value.

1. **Golden set:** a fixture of 123 real location strings with the wanted result, and a Jest test that pins `parsePlace` to it. L3 will fix the `pending` rows and must not break the rest.
2. **`scope`:** `parsePlace` also reports *how wide* the place is (`country`, `region-group`, `global` or `null`). Additive only.
3. **Audit v2:** more tables in the existing `audit:location` output, so the owner can see the real false-US rows (the audit's "Suspect US" count is 29,856, but the head of that list is genuine US cities) and why `isRemote` disagrees with `workplaceType` (9,105 jobs).

## WHY

- `AUDIT.md` shows the plan's first guard design would null `San Francisco, CA` and about 29,000 genuine US jobs. The replacement is a deny-list of known non-US cities (see 00-PLAN, G7). To size it and to review it we need the real rare strings, which need audit v2.
- A golden set is the only safe way to change `parsePlace` in L3: a parser edit that fixes `Tel Aviv, IL` must not silently break `Chicago, IL`.
- `scope` lets L3/L4 tell `Remote` (global) from `Remote - EMEA` (region) from `Remote - US` (country) without re-parsing text.

## HARD RULES

- **No behaviour change.** `parsePlace` must return exactly the same `country`, `region`, `city`, `postal` for every input as before. Only a new `scope` property is added. `toIsoCountry`, `Sanitizer`, `contentHash`, the scrapers, the API, the cache and every workflow stay untouched.
- **Read-only audit.** No SQL change at all (`fetchLocationGroups` and its single pinned `$queryRaw` stay byte-identical). No `INSERT`, `UPDATE`, `DELETE`, `$executeRaw`, or Prisma writes.
- Never connect to production. Any command that can reach a database runs after the LOCAL-DB block used in the L1 integration test, in the same shell.
- Never read, print, stage or commit `.env*`, `apikeys/`, `output/`, `backend/output/`, `.vercel/`.
- Audit output contains only aggregates and location strings. Never job titles, descriptions, URLs, company slugs or ids.
- **Never delete or loosen a golden row to make a test pass.** A row that fails today is marked `pending`, never removed. The seed already has every pending row; do not add pending rows yourself.
- Agent rules: edit only `docs/agents/rules/*.md`, then run `node scripts/agents/sync-shells.mjs`. Never edit `.claude/rules/` or `.agents/rules/` by hand.
- Never push to `main`, never merge, never force-push; publish only with `scripts/agents/push-branch.sh`.
- Every new file and exported function gets a JSDoc `@file` / `@summary` / `@tags` block. No new `any`.

## PRECONDITION

- Branch `feat/loc-2-golden-scope` from `origin/main`. STOP and report if `origin/main` does not contain `docs/plans/location-country/AUDIT.md` and `docs/plans/location-country/L2-place-golden.seed.json`.
- STOP and report if `backend/src/utils/LocationAudit.ts` no longer exports `summarizeLocationGroups`, `formatLocationAudit`, `fetchLocationGroups`, `AMBIGUOUS_STATE_CODES`.
- Before editing, run `npm --prefix backend test -- LocationAudit` and confirm it passes.

## TASK 1 — the golden fixture

1. `git mv docs/plans/location-country/L2-place-golden.seed.json backend/tests/fixtures/place-golden.json` (one copy only; the docs folder keeps no duplicate).
2. Row shape (already used by the seed):
   ```json
   { "group": "false-us", "text": "Tel Aviv, IL",
     "expect": { "country": "IL", "city": "Tel Aviv" }, "scope": "country",
     "notUs": true, "pending": "L3", "note": "…",
     "current": { "country": "US", "region": "IL", "city": "Tel Aviv", "scope": "country" } }
   ```
   - `expect` lists only the fields the row locks; an absent field is not checked.
   - `pending` is `"L3"` (L3 must fix it) or `"deferred"` (wrong today, not planned). A pending row carries `current`, the wrong output recorded today.
   - `notUs: true` means the string is not a US place.
3. **Do not add rows** except US `City, ST` rows that pass today, in group `us-city-state` (the seed has 35; add up to 15 more from well-known US cities with a plain state code, e.g. `Austin, TX`, `Seattle, WA` are already there, so pick others). Do not touch the existing rows, and do not alter `expect` to match a different output.

## TASK 2 — `scope` in `parsePlace`

In `backend/src/lib/ats/place.ts`, add an exported type and an additive return property. The reference implementation (it is what the seed was generated with) is:

```ts
export type PlaceScope = 'country' | 'region-group' | 'global' | null;

/** @summary How wide a place string is: a country, a region group (EMEA), global (Remote), or unknown */
export function placeScope(text: string | null | undefined, country: string | null): PlaceScope {
  if (country) return 'country';
  if (typeof text !== 'string') return null;
  const t = sanitizeText(text).toLowerCase();
  if (/\b(emea|apac|latam|americas|north america|south america|europe|asia pacific)\b/.test(t)) return 'region-group';
  if (/\b(worldwide|world wide|global|globally|anywhere)\b/.test(t) || /^remote$/.test(t)) return 'global';
  return null;
}
```

- `parsePlace` returns `{ postal, country, region, city, scope }`, with `scope: placeScope(text, country)` (including the early `empty` return; `scope` is `null` for non-string input).
- The existing return type annotation gains `scope: PlaceScope`. Nothing else in the function changes.
- Do **not** touch `GreenhouseClient.ts` or `LeverClient.ts`: they destructure only `country`, `region`, `city`, `postal`, so the new property cannot reach stored data or the hash.

## TASK 3 — `PlaceGolden.test.ts`

`backend/tests/unit/PlaceGolden.test.ts` (Jest; follow `LocationAudit.test.ts` style, tag `L2`):

1. **Non-pending rows:** for each field present in `expect`, `parsePlace(text)[field]` equals it; `parsePlace(text).scope` equals the row's `scope`.
2. **Pending rows:** `parsePlace(text)` equals `current` for `country`, `region`, `city` and `scope`. (This records today's wrong output; when L3 fixes a row it must delete `pending` and `current`, which flips the row to rule 1.)
3. **Data checks on the fixture itself:** every row has `text`, `group`, `expect`, `scope`; every `pending` row has `current` and `note`; `pending` is `L3` or `deferred`; no `notUs` row has `expect.country === 'US'`; no two rows share a `text`; at most 20 `L3` pending rows and exactly 2 `deferred` rows (a guard against quietly parking new failures).
4. **Precision gate:** for every non-pending `notUs` row, `parsePlace(text).country !== 'US'`.
5. **Hash neutrality:** for every row, the `country`, `region`, `city` and `postal` that `parsePlace` returns must equal the values the same call returned before `scope` existed; pin this by asserting `Object.keys(parsePlace(text)).sort()` equals `['city','country','postal','region','scope']` for every row, and by one test each that builds a normalized job with `normalizeGreenhouseJob` and `normalizeLeverJob` (reuse the smallest raw posting already used in `GreenhouseClient.test.ts` / `LeverClient.test.ts`, with location `San Francisco, CA`) and asserts `JSON.stringify(normalizedJob)` does not contain `"scope"` and that its `country`, `region`, `city` are `US`, `CA`, `San Francisco`.
6. `placeScope` direct tests for the four outcomes plus `undefined`.

## TASK 4 — audit v2 (`backend/src/utils/LocationAudit.ts`, pure code only)

`LocationGroupRow` is unchanged, so every new table is computed from the rows `fetchLocationGroups` already returns. Extend `LocationAuditReport`, `summarizeLocationGroups` and `formatLocationAudit`; keep every existing field and table in the same order and with the same text so `AUDIT.md` stays comparable. New sections are appended **after** the existing ones, in this order:

1. `#### Suspect US by code`: for each ambiguous code (and the pseudo-code `Georgia`, the full name), columns `Code | Jobs | Distinct locations`, sorted by jobs desc. The code is the last comma-separated part, trimmed, exactly as `isSuspectUsRow` computes it today.
2. `#### Suspect US with a known non-US city`: suspect rows whose **city part** (the text before the last comma, folded to lower case, diacritics removed with `normalize('NFD')` and a combining-mark strip, `.` and extra spaces collapsed) is in `NON_US_CITY_SEED`; columns `Location | Source | Jobs`, top 60 by jobs desc, plus a total line `Total jobs: N`. Source comes from the row.
3. `#### Suspect US, foreign-dominant codes`: for each of `CO`, `DE`, `IL`, `IN`, `Georgia`: a sub-table `Location | Jobs`, **all** distinct suspect locations for that code, jobs desc then name, capped at 150 per code with a final `… N more` row when cut. (These codes have few genuine US cities, so reading the whole list finds the real false-US rows.)
4. `#### Remote mismatch by source`: `Source | isRemote | workplaceType | Jobs` for rows counted by the existing mismatch rule.
5. `#### Remote mismatch locations`: top 40 `Location | Source | workplaceType | Jobs` among mismatch rows (location `(null)` when null).
6. The existing `Top null-country locations` table limit changes from 40 to 120 (it feeds the L3 US city list).

`NON_US_CITY_SEED`: new file `backend/src/lib/ats/nonUsCities.ts` exporting `NON_US_CITY_SEED: ReadonlySet<string>` of lower-case, diacritic-free city names, with a JSDoc header that says "seed for the L3 non-US deny-list (G7); contains only names whose (city, state code) pairing is overwhelmingly foreign". Use exactly these names and add no others (L3 extends it from the audit result):
`tel aviv, jerusalem, haifa, herzliya, ramat gan, petah tikva, rehovot, munich, hamburg, frankfurt, cologne, dusseldorf, stuttgart, nuremberg, bogota, medellin, cali, barranquilla, cartagena, mumbai, bangalore, bengaluru, hyderabad, pune, delhi, new delhi, gurgaon, gurugram, noida, chennai, kolkata, ahmedabad, jaipur, kochi, tbilisi, batumi, casablanca, rabat, marrakech, tunis, baku, buenos aires, rosario, tirana, vientiane, valletta, podgorica, ulaanbaatar`.
(Deliberately excluded because a US place shares the name: Dublin, Paris, London, Lima, Athens, Rome, Berlin, Cambridge, Birmingham, Manchester, Portland, Vancouver, Richmond, Hamilton, Columbia, Salem, Madrid.) Export-and-test: a unit test asserts the set is non-empty, every entry is lower case and contains no diacritics, and none of the excluded names is in it.

Tests (`backend/tests/unit/LocationAudit.test.ts`, extend; keep every existing assertion): synthetic rows covering every new table: a `Tel Aviv, IL` row appears in tables 2 and 3 (code `IL`), `Munich, DE` likewise, `Tbilisi, Georgia` appears in the `Georgia` section, `Chicago, IL 60601` is not suspect, a mismatch row appears in tables 4 and 5, the 150 cap prints the `… N more` row (generate 160 `CO` rows), and `formatLocationAudit` output still has every old heading. Update `backend/tests/integration/LocationAudit.test.ts` only if its assertions break; add assertions, never remove them. No output may contain a URL or `http`.

## DOCS (same PR)

- `CHANGELOG.md` `[Unreleased]`: one entry (golden set, `scope`, audit v2; root cause = no way to pin parser behaviour or find the real false-US rows; guarded by `PlaceGolden.test.ts`, `LocationAudit.test.ts`).
- `backend/docs/cli-commands.md`: list the new `audit:location` sections.
- `docs/testing.md` §6: a short "Place golden set (L2)" entry: file, the pending/deferred rule, the precision gate, "edit rows only via a reviewed PR; never delete a row to make a test pass".
- `docs/agents/context.md`: one bullet under Components/Regression Invariants for `place-golden.json` and `placeScope`; refresh its "Last updated" line.
- `docs/agents/rules/scraper-invariants.md`: add rule 10: *"`backend/tests/fixtures/place-golden.json` pins `parsePlace`; a failing row is fixed in the parser or marked pending in a reviewed PR, never deleted, and `parsePlace` keeps returning `country`/`region`/`city`/`postal` unchanged when new fields are added."* Then `node scripts/agents/sync-shells.mjs` and commit the generated shells.
- `docs/plans/location-country/00-PLAN.md`: in the status line change "L2 written" to "L2 implemented in the open PR (L2-golden-scope.md)"; touch nothing else.
- Regenerate the explorer: `npm --prefix backend run docs:generate`.

## VERIFY

1. `npm --prefix backend test -- PlaceGolden LocationAudit` green, and `npm --prefix backend run test:integration -- LocationAudit` green under the LOCAL-DB guard.
2. `git diff origin/main -- backend/src/lib/ats/place.ts` shows only the `PlaceScope` type, `placeScope`, the return type and the `scope` property.
3. `git diff origin/main -- backend/src/utils/LocationAudit.ts | grep -nE "queryRaw|\\$execute|INSERT|UPDATE|DELETE"` prints nothing new (the one existing `$queryRaw` is unchanged).
4. `scripts/check-all.sh --no-install` green; `node --test scripts/repo-tests/*.test.mjs` green; `node scripts/agents/sync-shells.mjs --check` green.
5. Publish with `scripts/agents/push-branch.sh`, then post the PR link. The PR body must list: the number of rows by `group`, the number of `pending` rows (expect 18 `L3`, 2 `deferred`), and confirm "no `parsePlace` output other than the new `scope` changed".

## AFTER MERGE (owner, on GitHub)

Run **Daily scrape → Run workflow** with only `location_audit` ticked again, and send the run summary. The new sections size the L3 deny-list and show why `isRemote` and `workplaceType` disagree.
