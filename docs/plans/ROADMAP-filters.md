# Roadmap — Experience, Clearance and US-country filters (one combined plan)

> **Owner's single entry point.** It merges the two plans that were running side by side: **job-attributes** (`docs/plans/job-attributes/`, E1–E6: experience and clearance filters) and **location-country** (`docs/plans/location-country/`, L1–L6: a trustworthy US country filter). The detailed specs stay in those folders; this file says what runs in what order, who does it, and what must be true before each step. Written 2026-12-03.

## What you get at the end

On the live site, with no logins: filter ~180k jobs by **required years of experience**, by **security clearance required**, and by **United States**, where US includes remote jobs whose location text names no country, and never includes a job that is not US.

## How the two plans fit together

- **Same files, different data.** E4/E5 (API, cache, UI) and L5/L6 edit the same files: `queries.ts`, `contract.ts`, `types.ts`, `Publisher.ts`, `lib/cache/keys.ts`, `JobFiltersBar.tsx`, `labels.ts`, frontend `types/api.ts`.
- **So L5 and L6 are not new modules.** They are small *addenda* that extend what E4 and E5 create (`lib/attrFilters.ts`, `cache/detailIndex.ts`, the facets and the filter bar). One contract sync, one cache republish, one detail fingerprint.
- **Why not one giant PR:** E4 is ready now and only needs data that already exists (experience and clearance). The US filter needs columns that do not exist yet and a parser rollout that takes several scrape runs. Folding them together would delay the filters you can have first, and mixing a hash-changing parser fix into a large API PR makes it unreviewable.
- **So two tracks run in parallel, and join at L5:**

```
Track A (experience + clearance)             Track B (US country)
  E4 API  ─────────────┐                       L1 audit → (GitHub run) → L2 golden set
  Gemini backfill (GitHub)                              → L3 parser + _normVersion → L4 us-eligibility pass
                       │                                                              │
     deploy E4 backend ─┘                                                              │
  E5 UI → deploy frontend                                                              │
                       └──────────────► L5 API addendum (needs E4 merged + L4 backfilled)
                                        L6 UI + docs addendum (needs E5 merged)
                                        E6 release cut (covers both tracks)
```

## Step-by-step

Each Antigravity step is: paste the prompt, send Claude the PR link, Claude reviews against the checklist, you squash-merge when CI is green. Only one PR is merged at a time; the PR merged second is rebased by Claude (they share `CHANGELOG.md`, the explorer and `docs/agents/context.md`).

| # | Who | What | Prompt / action | Needs first | After it |
|---|---|---|---|---|---|
| 0 | done | Surrogate crash fix (BF-029, `#61`); location plan + L1 prompt (`#62`) | — | — | — |
| 1 | done (`#64`) | **E4 — API filters** (`experience`, `clearance`, facets, cache keys, detail fingerprint) | `Read docs/plans/job-attributes/E4-api-filters.md and implement it exactly.` (the context lines you were given earlier stay valid; E4 is unchanged by this merge) | E3 merged (yes) | Claude reviews with `REVIEW.md` "E4". Merge. **Do not deploy.** |
| 2 | You (GitHub) | **Gemini on CI**: secret `GEMINI_API_KEY` in environment `production`, variables `GEMINI_MAX_CALLS=300` then `GEMINI_ENABLED=true`, then dispatch **Daily scrape** with `enrich_backfill` until its summary says `Backfill complete: yes` (`ROLLOUT.md` Step 6). Never from your laptop. | GitHub UI | #61 merged (yes) | `remaining = 0` for experience/clearance |
| 3 | done (`#65`) | **L1 — location audit** (read-only CLI + `location_audit` dispatch) | `Read docs/plans/location-country/L1-audit.md and implement it exactly.` | `#62` merged (yes) | Claude reviews, you merge |
| 4 | done (`AUDIT.md`) | Dispatch **Daily scrape** with `location_audit` ticked; send Claude the step summary | GitHub UI | L1 merged | Claude commits it as `AUDIT.md` and writes L2 |
| 5 | done | Deploy E4 backend: **Deploy to Vercel**, `app = backend` (live API checked 2026-12-04: `experience=0-2` 23,149 of 180,968; `clearance=exclude` 171,237; facets present) | `ROLLOUT.md` Step 7 | steps 1 and 2 done | — |
| 6 | done (`#71`) | **E5 — UI filters** (`experience`, `clearance` filters & badges) | `Read docs/plans/job-attributes/E5-ui-filters.md and implement it exactly.` | E4 merged and deployed | Merged and deployed to frontend. Experience and clearance filters are live. |
| 7 | done (`#67`) | **L2 — golden set, `scope`, audit v2** | `Read docs/plans/location-country/L2-golden-scope.md and implement it exactly.` | step 4 (done) | Merged; audit v2 run, results in `AUDIT.md` |
| 8 | done (`#69`, audit 2026-12-04: null country 12,573 → 9,320, US 113,192 → 116,590) | **L3 — US-first places** (`(city, code)` deny-list, US city list, text patterns, `resolveJobPlace`, `_normVersion` bump; `isRemote` moved to L5) | `Read docs/plans/location-country/L3-us-first-places.md and implement it exactly.` | L2 merged | Merged & rolled out. |
| 9 | done (`#72`, `#73`, `#74`; `#75` closed, Gemini-only) | **L4 — US-eligibility pass** (`us*` columns, `enrich:us`, `US_ENRICH_ENABLED`, `us_enrich_backfill`, boilerplate/downgrade reporting; `Darmstadt, DE` deny-list fix) | `Read docs/plans/location-country/L4-us-eligibility.md and implement it exactly.` | L3 rolled out (yes) | Merged. `GEMINI_ENABLED=false` since 2026-12-07; `ENRICH_ENABLED=true` & `US_ENRICH_ENABLED=true` run rules only. |
| 10 | done (`#76`, live) | **L5 — API addendum** (`effectiveCountry`, `effectiveIsRemote`, `unknownCountry` facet, detail fingerprint) | Prompt with L5 overrides implemented and deployed | E4 merged, L4 backfilled | Merged (`#76`) and live on prod (`live_db` Postgres path; Redis unconfigured). |
| 11 | in progress (`docs/loc-6-ui-and-docs`) | **L6 — UI + docs addendum** (`Country not identified` count, `BF-030`, `ADR-0024`) | Extend Country select, `countryFacets.test.tsx`, `BF-030`, `ADR-0024`, ops/known-issues docs | E5 merged, L5 deployed | Merge, **Deploy to Vercel** `app = frontend` |
| 12 | Antigravity | **E6 — docs sweep and release cut** (covers both tracks) | `Read docs/plans/job-attributes/E6-rollout-and-release.md …` (Claude first adds the location track to its scope) | steps 6 and 11 deployed | Release |

Steps 1, 2 and 3 can run at the same time (different surfaces). Everything else follows the table order.

## What changes in the existing prompts

- **E4, E5:** unchanged. They run exactly as written.
- **L5, L6:** rewritten as addenda when their turn comes: "extend `lib/attrFilters.ts` / `cache/detailIndex.ts` / the facets / `JobFiltersBar` from E4/E5; do not create parallel modules". Line numbers come from the post-E4/E5 `main`.
- **E6:** gains the location track (BF-030, ADR-0024, the new workflow inputs and flags) before it runs.

## Decisions settled & runtime notes

- **D3 (settled 2026-12-04, owner):** only high-confidence `"us"` verdicts are shown under the US filter; low-confidence rows stay hidden and count under `unknownCountry`.
- **Gemini kill switch (2026-12-07):** `GEMINI_ENABLED=false` pending a free-model replacement (real Gemini spend ran ~2.2x estimate); `ENRICH_ENABLED=true` and `US_ENRICH_ENABLED=true` continue rules-only (`#75` closed as Gemini-only).
- **Redis in production:** `REDIS_URL` is not configured in prod (`generation: "live_db"` from Postgres + Edge CDN), so `publish_only` is skipped.

## Parked

- **Local job-search automation** (`job-search-automation` plan, in `git stash` as "untracked plans: job-search-automation, location-country"): resumes after step 12.

## Rules that apply to every step

- Production changes only through GitHub (scheduled or dispatched **Daily scrape**, **Deploy to Vercel**). No laptop commands against the production database, no local `enrich:jobs`.
- Agents never merge, never push `main`, never run raw `git push`/`gh`; they publish with `scripts/agents/push-branch.sh`. You review and merge.
- Every PR: `scripts/check-all.sh --no-install` green, explorer regenerated, CHANGELOG entry, Conventional Commit with a bulleted body.
- Deploys are manual only (ADR-0016): a merge never changes the live site.
