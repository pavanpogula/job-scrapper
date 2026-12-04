/**
 * @file Place Golden Set & Scope Unit Tests
 * @summary Pins parsePlace outputs, scope classification, fixture invariants, precision gate, and normalizer hash neutrality
 * @tags Unit Test, Location, Place, Golden, L2
 */

import * as fs from 'fs';
import * as path from 'path';
import { parsePlace, placeScope, PlaceScope, resolveJobPlace, secondaryTexts } from '../../src/lib/ats/place';
import { normalizeGreenhouseJob } from '../../src/lib/ats/GreenhouseClient';
import { normalizeLeverJob } from '../../src/lib/ats/LeverClient';
import { BoardRef } from '../../src/lib/ats/AtsClient';
import { ValidationIssue } from '../../src/lib/Sanitizer';

interface GoldenExpect {
  country?: string | null;
  region?: string | null;
  city?: string | null;
  postal?: Record<string, string> | null;
}

interface GoldenCurrent {
  country: string | null;
  region: string | null;
  city: string | null;
  scope: PlaceScope;
}

interface GoldenRow {
  group: string;
  text: string;
  expect: GoldenExpect;
  scope: PlaceScope;
  notUs?: boolean;
  pending?: 'L3' | 'deferred';
  note?: string;
  current?: GoldenCurrent;
}

const VALID_SCOPES = new Set<PlaceScope>(['country', 'region-group', 'global', null]);

const FIXTURE_PATH = path.join(__dirname, '../fixtures/place-golden.json');
const rows: GoldenRow[] = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8')) as GoldenRow[];

describe('Place golden set (L2)', () => {
  const activeRows = rows.filter((row) => !row.pending);
  const pendingRows = rows.filter((row) => Boolean(row.pending));
  const nonPendingNotUsRows = activeRows.filter((row) => row.notUs === true);

  describe('non-pending golden rows', () => {
    it.each(activeRows.map((row) => [row.group, row.text, row] as const))(
      '[%s] %s',
      (_group, _text, row) => {
        const parsed = parsePlace(row.text);
        if ('country' in row.expect) expect(parsed.country).toBe(row.expect.country);
        if ('region' in row.expect) expect(parsed.region).toBe(row.expect.region);
        if ('city' in row.expect) expect(parsed.city).toBe(row.expect.city);
        if ('postal' in row.expect) expect(parsed.postal).toEqual(row.expect.postal);
        expect(parsed.scope).toBe(row.scope);
      }
    );
  });

  describe('pending golden rows (current baseline pinned until L3)', () => {
    it.each(pendingRows.map((row) => [row.pending as string, row.text, row] as const))(
      '[%s] %s',
      (_pending, _text, row) => {
        const parsed = parsePlace(row.text);
        expect({
          country: parsed.country,
          region: parsed.region,
          city: parsed.city,
          scope: parsed.scope,
        }).toEqual(row.current);
      }
    );
  });

  describe('fixture invariants', () => {
    it('enforces required fields, unique texts, notUs/US consistency, and pending ceilings', () => {
      const seenTexts = new Set<string>();
      let l3Count = 0;
      let deferredCount = 0;

      for (const row of rows) {
        expect(typeof row.text).toBe('string');
        expect(row.text.length).toBeGreaterThan(0);
        expect(typeof row.group).toBe('string');
        expect(row.group.length).toBeGreaterThan(0);
        expect(typeof row.expect).toBe('object');
        expect(row.expect).not.toBeNull();
        expect(VALID_SCOPES.has(row.scope)).toBe(true);

        expect(seenTexts.has(row.text)).toBe(false);
        seenTexts.add(row.text);

        if (row.notUs) {
          expect(row.expect.country).not.toBe('US');
        }

        if (row.pending !== undefined) {
          expect(row.pending === 'L3' || row.pending === 'deferred').toBe(true);
          expect(row.current).toBeDefined();
          expect(typeof row.note).toBe('string');
          expect((row.note ?? '').trim().length).toBeGreaterThan(0);
          if (row.pending === 'L3') l3Count += 1;
          if (row.pending === 'deferred') deferredCount += 1;
        }
      }

      expect(l3Count).toBe(0);
      expect(deferredCount).toBe(2);
    });
  });

  describe('precision gate', () => {
    it.each(nonPendingNotUsRows.map((row) => [row.group, row.text] as const))(
      '[%s] %s never resolves to US',
      (_group, text) => {
        expect(parsePlace(text).country).not.toBe('US');
      }
    );
  });

  describe('hash neutrality & additive scope isolation', () => {
    it('returns exact keys [city, country, postal, region, scope] for every fixture row', () => {
      for (const row of rows) {
        expect(Object.keys(parsePlace(row.text)).sort()).toEqual([
          'city',
          'country',
          'postal',
          'region',
          'scope',
        ]);
      }
    });

    it('never leaks scope into normalized Greenhouse jobs', () => {
      const ref: BoardRef = { slug: 'gh--x', source: 'greenhouse', atsToken: 'x' };
      const normalized = normalizeGreenhouseJob(
        {
          id: 1,
          title: 'Engineer',
          location: { name: 'San Francisco, CA' },
          offices: [],
          content: '',
        },
        ref
      );

      expect(normalized).not.toBeNull();
      expect(JSON.stringify(normalized)).not.toContain('"scope"');
      expect(normalized?.country).toBe('US');
      expect(normalized?.region).toBe('CA');
      expect(normalized?.city).toBe('San Francisco');
    });

    it('never leaks scope into normalized Lever jobs', () => {
      const ref: BoardRef = { slug: 'lv--x', source: 'lever', atsToken: 'x' };
      const issues: ValidationIssue[] = [];
      const normalized = normalizeLeverJob(
        {
          id: '11111111-1111-4111-8111-111111111111',
          text: 'Engineer',
          categories: { location: 'San Francisco, CA' },
          hostedUrl: 'https://jobs.lever.co/x/11111111-1111-4111-8111-111111111111',
        },
        ref,
        issues
      );

      expect(normalized).not.toBeNull();
      expect(JSON.stringify(normalized)).not.toContain('"scope"');
      expect(normalized?.country).toBe('US');
      expect(normalized?.region).toBe('CA');
      expect(normalized?.city).toBe('San Francisco');
    });
  });

  describe('placeScope direct outcomes', () => {
    it('returns country when country is resolved regardless of text', () => {
      expect(placeScope('Remote - US', 'US')).toBe('country');
      expect(placeScope(null, 'DE')).toBe('country');
    });

    it('returns region-group for EMEA/APAC/LATAM/AMER/Americas/Europe patterns when country is null', () => {
      expect(placeScope('Remote - EMEA', null)).toBe('region-group');
      expect(placeScope('Home Based - Americas', null)).toBe('region-group');
      expect(placeScope('APAC', null)).toBe('region-group');
      expect(placeScope('AMER', null)).toBe('region-group');
    });

    it('returns global for Remote, distributed, and worldwide/anywhere patterns when country is null', () => {
      expect(placeScope('Remote', null)).toBe('global');
      expect(placeScope('Home based - Worldwide', null)).toBe('global');
      expect(placeScope('Anywhere', null)).toBe('global');
      expect(placeScope('Distributed', null)).toBe('global');
    });

    it('returns null for unresolved non-global place strings and undefined/null input', () => {
      expect(placeScope('London', null)).toBeNull();
      expect(placeScope(null, null)).toBeNull();
      expect(placeScope(undefined, null)).toBeNull();
    });
  });

  describe('secondaryTexts and resolveJobPlace', () => {
    it('extracts trimmed non-empty strings from string or {location} secondary arrays', () => {
      expect(secondaryTexts(null)).toEqual([]);
      expect(secondaryTexts([{ location: ' New York, NY ' }, '  ', { location: '' }, 'London, UK'])).toEqual([
        'New York, NY',
        'London, UK',
      ]);
    });

    it('lets structured US win, then US text, then structured non-US, then explicit country unless contradicted', () => {
      const usSecondaryWins = resolveJobPlace({
        primary: 'London, UK',
        secondary: ['New York, NY'],
      });
      expect(usSecondaryWins.country).toBe('US');
      expect(usSecondaryWins.region).toBe('NY');
      expect(usSecondaryWins.city).toBe('New York');

      const foreignStay = resolveJobPlace({
        primary: 'London, UK',
        secondary: ['Paris, France'],
      });
      expect(foreignStay.country).toBe('GB');

      const textBeatsExplicit = resolveJobPlace({
        primary: 'Toronto, ON',
        explicitCountry: 'US',
      });
      expect(textBeatsExplicit.country).toBe('CA');

      const explicitFillsRemote = resolveJobPlace({
        primary: 'Remote',
        explicitCountry: 'US',
      });
      expect(explicitFillsRemote.country).toBe('US');

      const structuredWinsNonUs = resolveJobPlace({
        primary: 'Tokyo',
        structured: { country: 'JP', region: 'Tokyo', city: 'Minato' },
      });
      expect(structuredWinsNonUs.country).toBe('JP');
      expect(structuredWinsNonUs.city).toBe('Minato');
    });
  });

  describe('fuzz stability', () => {
    it('never throws and always emits null or 2-letter uppercase country across 5,000 pseudo-random strings', () => {
      const chunks = [
        'a', 'b', 'c', 'd', 'e', 'i', 'l', 'n', 'o', 'r', 's', 't',
        'ñ', '東', '😀', '\ud83d',
        '_', '-', '–', ',', '(', ')', '|', '/', '.', ' ',
        '0', '1', '9',
        'US', 'CA', 'IL', 'Remote', 'Office', 'HQ', 'D.C.', 'preferred', 'Georgia',
      ];
      let state = 0x12345678;
      const nextRand = (): number => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state;
      };

      for (let i = 0; i < 5000; i++) {
        const partsCount = 1 + (nextRand() % 8);
        let input = '';
        for (let j = 0; j < partsCount; j++) {
          input += chunks[nextRand() % chunks.length];
        }
        const parsed = parsePlace(input);
        expect(parsed.country === null || /^[A-Z]{2}$/.test(parsed.country)).toBe(true);
      }
    });
  });
});
