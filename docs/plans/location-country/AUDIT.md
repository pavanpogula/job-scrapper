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
