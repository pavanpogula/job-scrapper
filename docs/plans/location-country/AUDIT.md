# Location audit — results and findings

Run: GitHub **Daily scrape** dispatch with `location_audit`, `main` @ `27cf262` (L1, PR #65), 2026-12-03. Active listed jobs only. Raw output first, findings below. No job titles, descriptions or URLs are in it.

## Raw output

### Headline

| Metric | Count | Share |
| --- | ---: | ---: |
| Active listed jobs | 181103 | 100.0% |
| Country = US | 113192 | 62.5% |
| Country = null | 12573 | 6.9% |
| Remote with null country | 4973 | 2.7% |
| Suspect US | 29856 | 16.5% |

### By country (top 25 + null)

| Country | Jobs |
| --- | ---: |
| US | 113192 |
| GB | 7374 |
| IN | 6013 |
| CA | 5463 |
| DE | 4174 |
| FR | 2739 |
| SG | 1691 |
| BR | 1680 |
| AU | 1439 |
| ES | 1319 |
| JP | 1274 |
| NL | 1242 |
| MX | 1062 |
| PL | 1024 |
| KR | 985 |
| IT | 962 |
| PH | 915 |
| IE | 866 |
| CH | 783 |
| CO | 761 |
| PT | 640 |
| IL | 625 |
| UA | 575 |
| AR | 536 |
| CN | 525 |
| (null) | 12573 |

### Null country by source

| Source | Jobs |
| --- | ---: |
| GREENHOUSE | 10190 |
| ASHBY | 1913 |
| LEVER | 470 |

### Top null-country locations

| Location | Source | isRemote | Jobs |
| --- | --- | --- | ---: |
| Remote | GREENHOUSE | true | 1911 |
| Remote | ASHBY | true | 272 |
| London | GREENHOUSE | false | 233 |
| World Wide - Remote | GREENHOUSE | true | 200 |
| San Francisco | GREENHOUSE | false | 172 |
| Chicago | GREENHOUSE | false | 157 |
| New York City | GREENHOUSE | false | 146 |
| Amsterdam | GREENHOUSE | false | 99 |
| Bengaluru | GREENHOUSE | false | 98 |
| Hong Kong | ASHBY | true | 95 |
| Remote Canada | GREENHOUSE | true | 94 |
| Home based - Worldwide | GREENHOUSE | false | 90 |
| Hong Kong | GREENHOUSE | false | 85 |
| Home based - EMEA | GREENHOUSE | false | 84 |
| Seoul | GREENHOUSE | false | 84 |
| Austin | GREENHOUSE | false | 74 |
| Columbia, MO (Headquarters) | GREENHOUSE | false | 73 |
| Bangalore, IND | GREENHOUSE | false | 71 |
| Home Based - Americas | GREENHOUSE | false | 65 |
| San Francisco, CA, New York, NY, Portland | GREENHOUSE | true | 61 |
| San Francisco | LEVER | false | 56 |
| São Paulo | GREENHOUSE | false | 55 |
| Hybrid | GREENHOUSE | false | 54 |
| Abu Dhabi, UAE | GREENHOUSE | false | 53 |
| San Francisco | ASHBY | false | 53 |
| Prague, Czech Republic | GREENHOUSE | false | 50 |
| Toronto | GREENHOUSE | false | 50 |
| King Abdullah Economic City, 02 | GREENHOUSE | false | 49 |
| Remote, Global | ASHBY | true | 48 |
| Tokyo | GREENHOUSE | false | 48 |
| 東京都中央区 | LEVER | false | 48 |
| Cardiff, London | GREENHOUSE | true | 47 |
| Remote (United States \| Canada) | ASHBY | true | 43 |
| Shanghai | GREENHOUSE | false | 41 |
| United States | ASHBY | true | 40 |
| Atwell | GREENHOUSE | false | 38 |
| Berlin | GREENHOUSE | false | 38 |
| Hong Kong, Hong Kong SAR | GREENHOUSE | false | 37 |
| Los Angeles | GREENHOUSE | false | 37 |
| Show Unit/Traveling Show | LEVER | false | 37 |

### Suspect US (ambiguous state/country token, no US text or ZIP) — top 30

| Location | Jobs |
| --- | ---: |
| San Francisco, CA | 1735 |
| Los Angeles, CA | 1310 |
| Boston, MA | 836 |
| Hawthorne, CA | 821 |
| Chicago, IL | 663 |
| Denver, CO | 574 |
| Palo Alto, CA | 496 |
| Atlanta, GA | 427 |
| Arlington, VA | 358 |
| Long Beach, CA | 337 |
| San Jose, CA | 315 |
| Mountain View, CA | 296 |
| Chantilly, VA | 280 |
| Irvine, CA | 266 |
| Foster City, CA | 264 |
| El Segundo, CA | 261 |
| Nashville, TN | 249 |
| Philadelphia, PA | 249 |
| Phoenix, AZ | 241 |
| Menlo Park, CA | 238 |
| Baltimore, MD | 232 |
| Memphis, TN | 231 |
| San Diego, CA | 229 |
| Raleigh, NC | 220 |
| Charlotte, NC | 213 |
| Pittsburgh, PA | 211 |
| Santa Clara, CA | 204 |
| Redlands, CA | 197 |
| Cambridge, MA | 185 |
| Westminster, CO | 180 |

### Remote flag vs workplaceType mismatch

| isRemote | workplaceType | Jobs |
| --- | --- | ---: |
| true | Hybrid | 8649 |
| true | (null) | 392 |
| true | OnSite | 64 |

## Findings

1. **Scale.** 12,573 jobs (6.9%) have no country; **81% are Greenhouse** (10,190), 1,913 Ashby, 470 Lever. 4,973 of the null-country jobs are remote (40%).
2. **US city names without a state are the largest fixable block.** `San Francisco` (172 + 56 + 53 across sources), `Chicago` (157), `New York City` (146), `Austin` (74), `Los Angeles` (37), `Columbia, MO (Headquarters)` (73; the parenthesis hides the state), plus long tails not shown. The first plan deferred the city list (G3); for a US-only filter a **US-only** city list is worth doing (the risk that justified deferring it was wrong non-US countries, which a US-only list does not produce).
3. **Multi-location strings.** `San Francisco, CA, New York, NY, Portland` (61) and `Remote (United States | Canada)` (43) resolve to nothing today; the "US wins" rule fixes them.
4. **Ashby text is ignored (G4 confirmed).** `United States` (40) and `San Francisco` (53) have no country on Ashby rows.
5. **Global and region-group remote (needs L4).** `Remote` 1,911 + 272, `World Wide - Remote` 200, `Home based - Worldwide` 90, `Remote, Global` 48, `Home based - EMEA` 84, `Home Based - Americas` 65. These can only be decided from the description.
6. **Non-US places** (London 233, Amsterdam 99, Bengaluru 98, Hong Kong, Seoul, Tokyo, Berlin, Toronto, `Remote Canada` 94 …) are correctly excluded from a US filter and are not worth a city list.
7. **"Suspect US" is too broad.** The top 30 of its 29,856 rows are all genuine US cities (`San Francisco, CA`, `Chicago, IL`, `Denver, CO` …). A guard that nulled every bare ambiguous code would erase about a quarter of the US jobs. The guard must be conservative (see 00-PLAN G7), and the **real** false-US rows (`Tel Aviv, IL`, `Munich, DE` style) are not in the head of this list: they are a rare tail, which audit v2 (L2) will expose.
8. **`isRemote` disagrees with `workplaceType` for 9,105 jobs (5.0%)**, mostly `isRemote = true` with `Hybrid` (8,649). A "remote" filter currently shows hybrid jobs. This was deferred as G10; the size says it should be addressed (its `contentHash` effect is already covered by the L3 `_normVersion` bump).

## Decisions taken from the audit

- G3 returns to scope as a **US-only city list** (L3).
- G10 returns to scope (L3), source of the mismatch to be broken down by audit v2 (L2).
- G7 guard stays conservative and is designed after audit v2 shows the real tail.
- L2 gets an "audit v2" task so one PR delivers both the golden set and the missing numbers.

---

# Audit v2 (second run, 2026-12-04, `main` @ `1cdafda`, PR #67)

Same live data as the first run (headline counts identical: 181,103 active listed jobs, 113,192 US, 12,573 null country, 29,856 "suspect US"). The new tables, summarised (the full text lives in the GitHub run `47278736370` summary and is not stored here):

## Raw numbers (new tables)

### Suspect US by code (all 27 codes; top shown)

| Code | Jobs | Distinct locations |
| --- | ---: | ---: |
| CA | 11104 | 406 |
| VA | 2200 | 130 |
| MA | 2168 | 170 |
| IL | 1726 | 186 |
| CO | 1460 | 73 |
| PA | 1376 | 209 |
| MD | 1167 | 108 |
| NC | 1122 | 123 |
| GA | 1119 | 153 |
| TN | 1045 | 149 |
| AZ | 707 | 56 |
| IN | 545 | 88 |
| Georgia (name) | 407 | 36 |
| DE | 146 | 17 |

### Suspect US with a known non-US city (seed list, name only): 25 jobs

| Location | Source | Jobs |
| --- | --- | ---: |
| Bengaluru, IN | GREENHOUSE | 7 |
| Hyderabad, IN | GREENHOUSE | 5 |
| Stuttgart, DE | GREENHOUSE | 5 |
| Delhi, IN | GREENHOUSE | 3 |
| Hamburg, PA | LEVER | 2 (**a real US town: false positive of a name-only list**) |
| Munich, DE | GREENHOUSE | 2 |
| Gurugram, IN | GREENHOUSE | 1 |

### Foreign-dominant codes, read in full

- **CO (73 locations, 1,460 jobs):** every location is a Colorado place (Denver, Boulder, Colorado Springs, Peterson SFB …). **No Bogota/Medellin.**
- **DE (17 locations, 146 jobs):** Delaware places plus `Stuttgart, DE` 5, `Berlin, DE` 4, `Munich, DE` 2 (11 jobs, Germany).
- **IL (186 locations, 1,726 jobs):** Illinois places plus `Tel-Aviv, IL` 2 (note the hyphen; 36 rarer locations were cut at the 150-row cap).
- **IN (88 locations, 545 jobs):** Indiana places plus `Bengaluru, IN` 7, `Hyderabad, IN` 5, `Delhi, IN` 3, `Gurugram, IN` 1 (16 jobs, India). `Peru, IN` is Peru, Indiana (US). `Remote, IN` (1) is ambiguous.
- **Georgia (36 locations, 407 jobs):** all Georgia, USA. **No Tbilisi.**

### Remote mismatch by source (9,105 jobs)

| Source | isRemote | workplaceType | Jobs |
| --- | --- | --- | ---: |
| ASHBY | true | Hybrid | 8465 |
| ASHBY | true | (null) | 392 |
| LEVER | true | Hybrid | 172 |
| LEVER | true | OnSite | 47 |
| ASHBY | true | OnSite | 15 |
| GREENHOUSE | true | Hybrid | 12 |
| GREENHOUSE | true | OnSite | 2 |

Locations are plain cities (`San Francisco` 1,190, `London` 623, `New York` 333, `Tokyo, Japan` 128 …), not strings containing "remote".

### Top null-country locations (120 rows): new US-resolvable strings

`Houston` 33, `Boston - Massachusetts` 32, `New York, NY (Hybrid)` 30, `AZ_Mesa_HQ` 25, `WA-Bellevue` 19, `NY, DC, Oakland` 19, `Betterment HQ - New York City` 21, `Office - Chicago` 17, `New York Office` 23, `San Francisco Bay Area` 23, `Emeryville` 17, `Seattle` (Lever) 17, `Washington, D.C.` 17, `Atlanta, GA preferred, Remote` 16, `Remote (US)` (Ashby) 22, `United States` (Ashby) 40 + 22. Country-name patterns: `Remote Canada` 94, `Canada (Remote)` 36, `Toronto, ON (Canada)` 31, `Remote UK` 34, `United Kingdom (Remote)` 25, `Brazil (Remote)` 23, `Germany (Remote)` 23, `Remote Germany` 22, `Remote Poland` 22, `Remote France` 17, `Remote Spain` 28, `Munich (Germany)` 17. Region-group / global: `AMER` 32, `North America` 32, `LATAM` 19, `APAC` 17, `Home Based - APAC` 18, `Remote - Europe` 26, `Europe` 16, `Global` 16, `Distributed` 27, `Remote - Global` 20.

## Corrections to the first findings

1. **False US is tiny.** Known false-US jobs: **25** (`Tel Aviv`/`Munich`/`Stuttgart`/`Bengaluru`/`Hyderabad`/`Delhi`/`Gurugram` + the 2 `Hamburg, PA` false positives), i.e. 0.014% of 181,103. The foreign-dominant codes were read in full and `Bogota`, `Medellin`, `Tbilisi` do not occur. The first-run suspicion that 29,856 rows were at risk was wrong; the guard is worth a small, pair-based deny-list, not more. Unknown tail: codes `CA` (406 locations), `VA`, `MA`, `PA` were not listed in full; accepted, size unknowable without a gazetteer.
2. **A name-only city list is wrong.** `Hamburg, PA` is real. The deny-list must be keyed by **(city, code)**: a city is foreign only with the code of its own country (`Bengaluru` + `IN`, `Stuttgart` + `DE`, `Tel Aviv` + `IL`).
3. **G10 was mis-diagnosed.** `isRemote` is **not** wrong because of the substring `remote`: 97% of the 9,105 mismatches are Ashby, where the API's own `isRemote` flag is `true` for Hybrid jobs (`San Francisco`, `London`, `New York`). Changing the stored value would alter `contentHash` for about 8,900 Ashby rows (Ashby has no `_normVersion` shield) and stamp them `detected`. **Decision: do not change stored `isRemote`.** The API's remote filter and the DTO use an *effective* remote (`workplaceType = 'Remote'`, or `isRemote` when `workplaceType` is null), added in the L5 API addendum.
4. **US-resolvable null-country jobs** that rules can recover: about 1,320 in the top 120 rows alone (city-only 800, state-in-text patterns 313, multi-location 80, `United States` / `Remote (US)` / `Remote (United States | Canada)` 127), more in the tail. The rest (global `Remote` 2,183, region groups, non-US cities) is for L4.

## Post-L3 audit (2026-12-04, `main` @ `e466e55`, after a full manual Ashby + Greenhouse scrape)

| Metric | Before L3 | After L3 |
| --- | ---: | ---: |
| Active listed jobs | 181,103 | 180,968 |
| Country = US | 113,192 | 116,590 |
| Country = null | 12,573 | 9,320 |
| Remote with null country | 4,973 | 3,544 |
| Suspect US | 29,856 | 29,793 |
| Suspect US with a known non-US city | (not measured) | 4 (`Berlin, DE`) |
| Null country by source | GH 10,190 / Ashby 1,913 / Lever 470 | GH 7,917 / Ashby 1,036 / Lever 367 |

Findings:

1. The null drop (3,253) is larger than the 1,320 the rules were sized for; suspect US moved by only 63 and the known-false-US table is 4 jobs, so the extra jobs did not come through the risky paths. Accepted.
2. `Darmstadt, DE` (26 jobs) is still US (Delaware's code); it is not in the deny-list. Fixed in L4 Task 0. `Berlin, DE` (4 jobs) is in the list but still US, probably through a US office (`resolveJobPlace` is by design "any US location means US"); L4 Task 0 proves or disproves it with a test.
3. What is left null is mostly what L4 is for: `Remote` (1,903 Greenhouse + 211 Ashby), `World Wide - Remote` (200), `Home based - Worldwide/EMEA/Americas`, `Remote, Global`, `North America`, `AMER`, `Distributed`, plus genuine non-US places (London 223, Bengaluru 96, Hong Kong, Amsterdam, Seoul …) that a US filter correctly excludes. A small tail of US places is still null (`Miami` 16, `Portland` 16, `Dallas` 12, `Denver` 12, `Boston, MA / Remote` 12, `Beverly Hills LAND, Beverly Hills, CA (HQ-L)` 13, `Downtown Los Angeles` 14, `IL-Northbrook` 12); L4's description pass covers them where the posting names the US.
4. `isRemote = true` with `Hybrid` is still 8,640 (Ashby 8,459). Unchanged by design; L5 fixes it at read time.

---

## After L5 (2026-12-06 live API check)

Measured from the live production `/v1/facets` API response on `2026-12-06` after L5 (`#76`) deployed (not from `location_audit` — `audit:location` reads the raw `Job.country` column, which L4 and L5 never write):

| Metric | Before L5 | After L5 (2026-12-06 API check) |
| --- | ---: | ---: |
| Effective `US` facet count | 116,742 | 118,416 |
| `facets.unknownCountry` | — | 7,544 |
