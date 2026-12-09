/**
 * @file Shared ATS Place & Employment Type Heuristics
 * @summary Parses free-text job locations into structured country/region/city/scope, merges primary/secondary/structured job places via resolveJobPlace, and infers employment type from job titles
 * @tags ATS, Location, Place, EmploymentType, Shared, ADR-0021, ADR-0022
 */

import { toIsoCountry } from '../Country';
import { sanitizeText } from '../Sanitizer';
import { NormalizedPostal } from './AtsClient';
import { foldCityName, foreignCountryForCity } from './nonUsCities';

const US_STATE_NAMES = [
  'alabama', 'alaska', 'arizona', 'arkansas', 'california', 'colorado', 'connecticut', 'delaware',
  'district of columbia', 'florida', 'georgia', 'hawaii', 'idaho', 'illinois', 'indiana', 'iowa', 'kansas',
  'kentucky', 'louisiana', 'maine', 'maryland', 'massachusetts', 'michigan', 'minnesota', 'mississippi',
  'missouri', 'montana', 'nebraska', 'nevada', 'new hampshire', 'new jersey', 'new mexico', 'new york',
  'north carolina', 'north dakota', 'ohio', 'oklahoma', 'oregon', 'pennsylvania', 'rhode island',
  'south carolina', 'south dakota', 'tennessee', 'texas', 'utah', 'vermont', 'virginia', 'washington',
  'west virginia', 'wisconsin', 'wyoming',
];
const US_STATE_NAME_SET = new Set(US_STATE_NAMES);
const CA_PROVINCE_CODE_SET = new Set(['AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT']);
const US_MARKER_REGEX = /^(?:us|usa|u\.s\.a?\.?|united states)$/i;
export const US_STATE_CODE_SET = new Set([
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY',
  'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH',
  'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY',
]);
// Case-sensitive codes so the English word "us" never matches
export const US_TEXT_REGEX = /\b(?:[Uu]nited [Ss]tates|USA|US)\b|\bU\.S\./;

const US_CITY_LIST: Readonly<Record<string, readonly [string | null, string]>> = {
  'san francisco': ['San Francisco', 'CA'],
  'san francisco bay area': [null, 'CA'],
  chicago: ['Chicago', 'IL'],
  'new york city': ['New York City', 'NY'],
  austin: ['Austin', 'TX'],
  'los angeles': ['Los Angeles', 'CA'],
  houston: ['Houston', 'TX'],
  seattle: ['Seattle', 'WA'],
  boston: ['Boston', 'MA'],
  emeryville: ['Emeryville', 'CA'],
  // Aliases (FP3); none has a non-US namesake
  nyc: ['New York City', 'NY'],
  sf: ['San Francisco', 'CA'],
  'sf bay area': [null, 'CA'],
  'bay area': [null, 'CA'],
  'new york metropolitan area': [null, 'NY'],
};

// "Remote, IN" / "Remote, DE": India or Indiana, Germany or Delaware; left to the US-eligibility step (FP3)
const REMOTE_AMBIGUOUS_CODES = new Set(['IN', 'DE']);
// Multi-place separators, tried only when no country was found (FP3)
const MULTI_PLACE_SPLIT_RE = /\s*\|\s*|\s+\/\s+|\s*;\s*|\s+[-–]\s+|\s+&\s+|\s+or\s+/i;

// Ambiguous US state codes (CA=Canada, CO=Colombia, DE=Germany, IL=Israel, IN=India) must not rewrite leading prefixes
const PREFIX_BLOCKED = new Set(['CA', 'CO', 'DE', 'IL', 'IN']);

export type PlaceScope = 'country' | 'region-group' | 'global' | null;

export interface ResolvedPlace {
  postal: NormalizedPostal | null;
  country: string | null;
  region: string | null;
  city: string | null;
  scope: PlaceScope;
}

/**
 * @summary True when a place part is a US state: an upper-case 2-letter code ("CA", "IL") or a full state name
 */
function isUsState(part: string, allowName: boolean): boolean {
  if (US_STATE_CODE_SET.has(part)) return true;
  return allowName && US_STATE_NAME_SET.has(part.toLowerCase());
}

/**
 * @summary Pre-normalises real-world ATS place strings (qualifiers, HQ prefixes, D.C., US-/ST- prefixes, Remote/trailing country forms)
 */
function normalise(raw: string): string {
  let t = sanitizeText(raw).replace(/_/g, ' ');
  // qualifiers in parentheses, and any parenthetical naming an HQ or office ("(SF HQ)", FP3)
  t = t.replace(/\s*\((?:headquarters|hq|hybrid|remote|onsite|on-site|office|preferred)\)/gi, '');
  // keep a country inside it ("(US Office)" -> "(US)", "(Office: France)" -> "(France)"), drop the rest
  t = t.replace(/\s*\(([^()]*\b(?:hq|headquarters|office)\b[^()]*)\)/gi, (_m, inner: string) => {
    const rest = inner.replace(/\b(?:hq|headquarters|office)\b\s*:?/gi, ' ').replace(/\s+/g, ' ').trim();
    return rest && toIsoCountry(rest) ? ` (${rest})` : '';
  });
  // "Hybrid - ", "Hybrid: ", "Onsite - " prefixes are read like "Remote - " (FP3)
  t = t.replace(/^\s*(?:hybrid|on-?site|in[- ]office)\s*[-–:]\s*/i, '');
  // office/HQ prefix with company: keep last dash segment
  if (/\b(?:hq|office|headquarters)\b/i.test(t) && /\s[-–]\s/.test(t)) {
    t = t.split(/\s+[-–]\s+/).pop() ?? t;
  }
  t = t.replace(/\b(?:HQ|Headquarters|Office)\b/gi, ' ').replace(/(\b[A-Z]{2})\s+preferred\b/g, '$1');
  t = t.replace(/\bWashington,?\s*D\.?C\.?(?=$|[\s,])/g, 'Washington, DC').replace(/,\s*D\.C\.?(?=$|[\s,])/g, ', DC');
  t = t.replace(/\s+/g, ' ').trim();
  // US prefixes
  let m = t.match(/^US\s*[-–]\s*([A-Z]{2})\s*[-–]\s*(.+)$/);
  if (m && US_STATE_CODE_SET.has(m[1])) {
    t = `${m[2]}, ${m[1]}`;
  } else if ((m = t.match(/^US\s*[-–]\s*(.+)$/))) {
    t = `${m[1]}, US`;
  } else if ((m = t.match(/^([A-Z]{2})\s*[-]\s*([A-Za-z].*)$/)) && US_STATE_CODE_SET.has(m[1]) && !PREFIX_BLOCKED.has(m[1])) {
    t = `${m[2]}, ${m[1]}`;
  } else if (
    (m = t.match(/^([A-Z]{2}) ([A-Z][a-z].*)$/)) &&
    US_STATE_CODE_SET.has(m[1]) &&
    !PREFIX_BLOCKED.has(m[1]) &&
    /^AZ Mesa|^[A-Z]{2} [A-Z]/.test(t) &&
    raw.includes('_')
  ) {
    t = `${m[2]}, ${m[1]}`;
  }
  // City - State name
  m = t.match(/^(.+?)\s+[-–]\s+([A-Za-z ]+)$/);
  if (m && US_STATE_NAME_SET.has(m[2].toLowerCase())) {
    t = `${m[1]}, ${m[2]}`;
  }
  // Remote <Country>
  m = t.match(/^remote\s+([A-Za-z .]+)$/i);
  if (m && toIsoCountry(m[1])) {
    t = m[1];
  }
  // trailing (Country)
  m = t.match(/^(.*?)\s*\(([^()]+)\)\s*$/);
  if (m && m[1] && toIsoCountry(m[2])) {
    t = `${m[1]}, ${m[2]}`;
  }
  return t;
}

// "(US hours)", "(US time zones)", "(US company)": a working-hours note, not a location (search audit SA-05).
// Text that names only a way of working, no place: "", "Remote", "Hybrid or Remote", "On-site"
const WORK_MODE_ONLY_RE = /^(?:(?:remote|hybrid|on-?site|in[- ]office|flexible|or|and|[/&,-])\s*)*$/i;
const WORKING_HOURS_NOTE_RE = /\s*\([^)]*\b(?:hours?|time ?zones?|timezones?|company|overlap)\b[^)]*\)/gi;

/**
 * @summary True when the text is a list of two or more countries that includes the US ("US/Canada", "US, Canada",
 * "United States / Canada"): a job open in several countries including the US is US (ADR-0024 US-first, SA-05)
 * @tags Place, Country, SA-05
 */
function isUsCountryList(text: string): boolean {
  const isos = countryListIsos(text);
  return isos !== null && isos.includes('US');
}

/**
 * @summary ISO codes of a list of two or more countries ("US/UK", "US, Mexico"), or null when any item is not a country
 * @tags Place, Country, SA-05
 */
function countryListIsos(text: string): string[] | null {
  const items = text
    .split(/\s*(?:\/|,|&|\bor\b|\band\b)\s*/i)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (items.length < 2) return null;
  const isos = items.map((item) => (US_MARKER_REGEX.test(item) ? 'US' : toIsoCountry(item)));
  return isos.every((iso): iso is string => Boolean(iso)) ? (isos as string[]) : null;
}

/**
 * @summary True when a multi-place string ("SF | NYC", "London or New York", "SF, NYC") names a US place in one segment.
 * Separator segments are parsed in full, skipping bare 2-letter codes (unless a city alias like SF) and segments that
 * are a country name ("Georgia or Armenia"); a comma list counts only when every part is a known US city ("SF, NYC"),
 * so "Boston, Lincolnshire" stays unresolved (FP3)
 * @tags place, parser, multi-location, FP3
 */
function isUsMultiPlace(norm: string): boolean {
  const isUsCity = (seg: string): boolean => Boolean(US_CITY_LIST[foldCityName(seg)]?.[0]);
  const segments = norm.split(MULTI_PLACE_SPLIT_RE).map((s) => s.trim()).filter((s) => s.length > 0);
  if (segments.length >= 2) {
    for (const seg of segments) {
      if (/^[A-Za-z]{2}$/.test(seg) && !isUsCity(seg)) continue;
      if (!seg.includes(',') && toIsoCountry(seg) && toIsoCountry(seg) !== 'US') continue;
      if (parsePlace(seg).country === 'US') return true;
    }
  }
  const commaSegments = norm.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
  return commaSegments.length >= 2 && commaSegments.every(isUsCity);
}

/**
 * @summary How wide a place string is: a country, a region group (EMEA, AMER), global (Remote, Distributed), or unknown
 */
export function placeScope(text: string | null | undefined, country: string | null): PlaceScope {
  if (country) return 'country';
  if (typeof text !== 'string') return null;
  const t = sanitizeText(text).toLowerCase();
  if (/\b(emea|apac|latam|amer|americas|north america|south america|europe|asia pacific)\b/.test(t)) return 'region-group';
  if (/\b(worldwide|world wide|global|globally|anywhere|distributed)\b/.test(t) || /^remote$/.test(t)) return 'global';
  return null;
}

/**
 * @summary Parses a "City, Region, Country" style place string from the right into country, region, city, and scope.
 * A trailing US state ("Chicago, IL", "Atlanta, Georgia", "Alabama") maps to US unless the preceding city matches
 * the pair-keyed foreign deny-list ("Tel Aviv, IL" -> IL, "Tbilisi, Georgia" -> GE); US-only city names and
 * multi-location strings containing a US place resolve to US when no country suffix is found directly.
 */
export function parsePlace(text: string | null | undefined): ResolvedPlace {
  const empty: ResolvedPlace = { postal: null, country: null, region: null, city: null, scope: placeScope(text, null) };
  if (typeof text !== 'string') return empty;

  const raw = normalise(text);
  const notes = raw.match(WORKING_HOURS_NOTE_RE) ?? [];
  const norm = raw.replace(WORKING_HOURS_NOTE_RE, '').trim();
  if (!norm) return empty;
  const usPlace: ResolvedPlace = { postal: { addressCountry: 'US' }, country: 'US', region: null, city: null, scope: 'country' };
  // "US/Canada", "Remote - US/Canada": a country list that includes the US (SA-05)
  const listText = norm.replace(/^remote\s*[-–:(]\s*/i, '').replace(/\)$/, '');
  if (isUsCountryList(listText)) return usPlace;
  // "SF or Remote (US/Canada)": a list in parentheses counts only when the text outside names no place of its own,
  // so "Hyderabad, India (US/UK)" (client markets) stays India and "Remote - LATAM (US/Canada)" stays LATAM
  const paren = /\(([^)]*)\)/.exec(norm);
  if (paren && isUsCountryList(paren[1])) {
    const outsideText = norm.replace(paren[0], ' ').replace(/\s+/g, ' ').trim();
    const outside = parsePlaceText(outsideText, text);
    if (outside.country || outside.scope === 'region-group') return outside;
    // Only a bare work mode ("Remote (US/Canada)") lets the list decide; a city the parser cannot place
    // ("Toronto (US/Canada)", "London (US/UK)") stays unresolved rather than becoming US (SA-05 second review)
    return WORK_MODE_ONLY_RE.test(outsideText) ? usPlace : empty;
  }
  const result = parsePlaceText(norm, text);
  // A stripped working-hours note may have been the only sign that a code meant a foreign country
  // ("Remote, CO (Colombia hours)", "Remote, CA (Canadian company)"): never answer US from such text (SA-05 review)
  if (notes.length > 0 && result.country === 'US') {
    const noteNamesOtherCountry = notes.some((note) =>
      note
        .replace(/[()]/g, ' ')
        .split(/[\s,/-]+/)
        .some((word) => {
          const iso = word.length >= 3 ? toIsoCountry(word) : null;
          return Boolean(iso) && iso !== 'US';
        })
    );
    const fromAmbiguousCode = result.region !== null && /^[A-Z]{2}$/.test(result.region) && Boolean(toIsoCountry(result.region));
    if (noteNamesOtherCountry || fromAmbiguousCode) return empty;
  }
  return result;
}

/**
 * @summary Core place parse of already-normalised text (no working-hours notes, no country-list shortcuts)
 * @tags Place, Country
 */
function parsePlaceText(norm: string, text: string): ResolvedPlace {
  const empty: ResolvedPlace = { postal: null, country: null, region: null, city: null, scope: placeScope(text, null) };
  if (!norm) return empty;
  // "Remote - IN" / "Remote (DE)": India or Indiana, Germany or Delaware (FP3)
  const remoteCode = /^remote\s*[-–:(]\s*([A-Za-z]{2})\)?$/i.exec(norm.trim());
  if (remoteCode && REMOTE_AMBIGUOUS_CODES.has(remoteCode[1].toUpperCase())) return empty;
  const parts = norm
    .split(',')
    // "Remote - California" / "Remote (U.S.)" -> "California" / "U.S."
    .map((p) =>
      sanitizeText(p)
        .replace(/^remote\s*[-–:(]\s*/i, '')
        .replace(/\)$/, '')
        // US ZIP suffix: "NC - 27410" -> "NC", "TX 78701" -> "TX", a lone "10036" -> ""
        .replace(/\s*[-–]?\s*\b\d{5}(?:-\d{4})?\s*$/, '')
        .replace(/[\s.,–-]+$/, '')
        .trim()
    )
    .filter((p) => p.length > 0 && p.toLowerCase() !== 'n/a')
    // "Atlanta GA" / "Denver CO" / "Toronto ON" -> ["Atlanta", "GA"] so the region code is recognised
    .flatMap((p) => {
      // ...but not "BC - CA" / "CA - US" (a region code followed by its country, SA-05)
      const m = /^[A-Z]{2}\s*[-–]\s*\S/.test(p) ? null : p.match(/^(.+?)\s+([A-Z]{2})$/);
      return m && (US_STATE_CODE_SET.has(m[2]) || CA_PROVINCE_CODE_SET.has(m[2])) ? [m[1], m[2]] : [p];
    });
  if (parts.length === 0) return empty;

  let country: string | null = null;
  let region: string | null = null;
  let countryIdx = -1;

  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i];
    if (/\bremote\b/i.test(part) && i > 0) continue;
    // Full state names only count at the end of a short string ("Atlanta, Georgia"), so
    // "Tbilisi, Tbilisi, Georgia" style three-part strings keep their country.
    // "Remote, US, Georgia": a US marker right before it makes Georgia the state, not the country
    const afterUsMarker = i > 0 && US_MARKER_REGEX.test(parts[i - 1]);
    // "New York, New York - Stamford, Connecticut": another part is a US state too (FP3)
    const otherUsState = parts.some(
      (p, j) => j !== i && (isUsState(p, true) || isUsState(p.split(/\s+[-–]\s+/)[0], true))
    );
    if (
      REMOTE_AMBIGUOUS_CODES.has(part) &&
      i === parts.length - 1 &&
      i > 0 &&
      parts.slice(0, i).every((p) => /^remote$/i.test(p))
    ) {
      return empty;
    }
    // "Fremont, CA - US" / "Toronto, ON - Canada" / "Vancouver, BC - CA": a region code followed by its own country.
    // Without this the company-suffix split below read "CA - US" as Canada and "BC - CA" as California (SA-05).
    const coded = /^([A-Z]{2})\s*[-–]\s*(.+)$/.exec(part);
    if (coded) {
      const suffix = US_MARKER_REGEX.test(coded[2]) ? 'US' : toIsoCountry(coded[2]);
      if (suffix === 'US' && US_STATE_CODE_SET.has(coded[1])) {
        country = 'US';
        region = coded[1];
        countryIdx = i;
        break;
      }
      if (suffix === 'CA' && CA_PROVINCE_CODE_SET.has(coded[1])) {
        country = 'CA';
        region = coded[1];
        countryIdx = i;
        break;
      }
    }
    if (isUsState(part, parts.length <= 2 || i < parts.length - 1 || afterUsMarker || otherUsState)) {
      const foreign = foreignCountryForCity(parts[i - 1], part);
      if (foreign) {
        country = foreign;
        countryIdx = i;
        break;
      }
      country = 'US';
      region = part;
      countryIdx = i;
      break;
    }
    if (CA_PROVINCE_CODE_SET.has(part)) {
      country = 'CA';
      region = part;
      countryIdx = i;
      break;
    }
    // "United Kingdom - Deliveroo" (company suffix) and "Sao Paulo / SP / Brazil" (slash list) also name a country
    const iso =
      toIsoCountry(part) ?? toIsoCountry(part.split(/\s+[-–]\s+/)[0]) ?? toIsoCountry(part.split(/\s*\/\s*/).pop());
    if (iso) {
      country = iso;
      countryIdx = i;
      break;
    }
    if (/\bremote\b/i.test(part)) continue;
    break;
  }

  if (countryIdx === -1) {
    const whole = foldCityName(norm);
    const knownCity = US_CITY_LIST[whole];
    if (knownCity) {
      return {
        postal: {
          addressCountry: 'US',
          addressRegion: knownCity[1],
          ...(knownCity[0] ? { addressLocality: knownCity[0] } : {}),
        },
        country: 'US',
        region: knownCity[1],
        city: knownCity[0],
        scope: 'country',
      };
    }
    const tokens = [...norm.matchAll(/(?:^|,\s*)([A-Z]{2})(?=\s*(?:,|$))/g)]
      .map((match) => match[1])
      .filter((code) => US_STATE_CODE_SET.has(code));
    if (US_TEXT_REGEX.test(norm) || new Set(tokens).size >= 2 || isUsMultiPlace(norm)) {
      return {
        postal: { addressCountry: 'US' },
        country: 'US',
        region: null,
        city: null,
        scope: 'country',
      };
    }
    return empty;
  }

  const before = parts.slice(0, countryIdx).filter((p) => !/^remote\b/i.test(p) && !US_MARKER_REGEX.test(p));
  if (!region && before.length >= 2) {
    region = before.slice(1).join(', ');
  }
  // Address-style parts ("Hawthorne at Friendly - 900 Hobbs Rd - Greensboro") keep only the last " - " segment.
  // With a matched US state the city is the part right before it ("1114 Avenue, NYC, NY" -> NYC).
  const rawCity =
    before.length === 0 ? null : region === parts[countryIdx] ? before[before.length - 1] : before[0];
  let city = rawCity ? (rawCity.split(/\s+[-–]\s+/).pop() ?? rawCity).trim() || null : null;
  if (country === 'US' && !city && parts.length === 1) {
    const knownSingle = US_CITY_LIST[foldCityName(parts[0])];
    if (knownSingle && knownSingle[0]) {
      city = knownSingle[0];
    }
  }

  const postal: NormalizedPostal = {};
  if (country) postal.addressCountry = country;
  if (region) postal.addressRegion = region;
  if (city) postal.addressLocality = city;
  return { postal, country, region, city, scope: placeScope(text, country) };
}

/**
 * @summary Extracts trimmed non-empty location strings from a secondaryLocations array
 */
export function secondaryTexts(
  list: ReadonlyArray<{ location?: string | null } | string | null | undefined> | null | undefined,
): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const item of list) {
    const raw = typeof item === 'string' ? item : item?.location;
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed.length > 0) out.push(trimmed);
    }
  }
  return out;
}

/**
 * @summary Resolves one consistent job place from primary text, secondary locations, explicit ATS country, and structured postal data ("US wins")
 */
export function resolveJobPlace(input: {
  primary?: string | null;
  secondary?: ReadonlyArray<string | null | undefined>;
  explicitCountry?: string | null;
  structured?: { country?: string | null; region?: string | null; city?: string | null } | null;
}): ResolvedPlace {
  const texts = [input.primary, ...(input.secondary ?? [])].map((t) => parsePlace(t));
  const us = texts.find((p) => p.country === 'US');
  const build = (country: string | null, region: string | null, city: string | null): ResolvedPlace => {
    const postal: NormalizedPostal = {};
    if (country) postal.addressCountry = country;
    if (region) postal.addressRegion = region;
    if (city) postal.addressLocality = city;
    return {
      postal: country || region || city ? postal : null,
      country,
      region,
      city,
      scope: placeScope(input.primary, country),
    };
  };

  const st = input.structured;
  if (st && st.country === 'US') {
    return build('US', st.region ?? null, st.city ?? null);
  }
  if (us) return us;

  const first = texts.find((p) => p.country);
  if (st && st.country) {
    return build(st.country, st.region ?? null, st.city ?? null);
  }

  const explicit = input.explicitCountry ?? null;
  if (explicit) {
    if (first && first.country !== explicit) return first;
    return build(explicit, first?.region ?? null, first?.city ?? null);
  }

  return first ?? texts[0] ?? build(null, null, null);
}

/**
 * @summary Infers employmentType from job title when explicit ATS field is absent
 */
export function inferEmploymentTypeFromTitle(title: string): string | null {
  if (/\bintern(ship)?\b/i.test(title)) return 'Intern';
  if (/\bcontract(or)?\b/i.test(title)) return 'Contract';
  if (/\bpart[- ]time\b/i.test(title)) return 'PartTime';
  return null;
}
