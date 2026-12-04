/**
 * @file Pair-Keyed Known Non-US City Deny-List
 * @summary Keyed (city, US state code) deny-list for distinguishing genuine foreign cities from US homonyms (G7, L3)
 * @tags Location, Country, DenyList, Parser, L3
 */

export interface NonUsCityEntry {
  country: string;
  cities: ReadonlySet<string>;
}

export const NON_US_CITY_BY_CODE: Readonly<Record<string, NonUsCityEntry>> = {
  IN: {
    country: 'IN',
    cities: new Set([
      'bengaluru',
      'bangalore',
      'hyderabad',
      'delhi',
      'new delhi',
      'gurugram',
      'gurgaon',
      'mumbai',
      'pune',
      'noida',
      'chennai',
      'kolkata',
      'ahmedabad',
      'jaipur',
      'kochi',
    ]),
  },
  DE: {
    country: 'DE',
    cities: new Set([
      'stuttgart',
      'berlin',
      'munich',
      'hamburg',
      'frankfurt',
      'cologne',
      'dusseldorf',
      'nuremberg',
      'darmstadt',
    ]),
  },
  IL: {
    country: 'IL',
    cities: new Set([
      'tel aviv',
      'jerusalem',
      'haifa',
      'herzliya',
      'ramat gan',
      'petah tikva',
      'rehovot',
    ]),
  },
  CO: {
    country: 'CO',
    cities: new Set([
      'bogota',
      'medellin',
      'cali',
      'barranquilla',
      'cartagena',
    ]),
  },
  GEORGIA: {
    country: 'GE',
    cities: new Set([
      'tbilisi',
      'batumi',
    ]),
  },
  CA: {
    country: 'CA',
    cities: new Set([
      'toronto',
      'montreal',
      'calgary',
      'edmonton',
      'mississauga',
      'winnipeg',
    ]),
  },
};

/**
 * @summary Folds a city name to NFD-stripped, lower-case, space-normalized text with hyphens, underscores, and dots flattened
 */
export function foldCityName(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[-_.]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @summary Returns the foreign ISO country code when (city, code) is a known non-US pair, or null otherwise
 */
export function foreignCountryForCity(city: string | undefined, code: string): string | null {
  if (!city) return null;
  const key = code.toLowerCase() === 'georgia' ? 'GEORGIA' : code;
  const entry = NON_US_CITY_BY_CODE[key];
  return entry && entry.cities.has(foldCityName(city)) ? entry.country : null;
}
