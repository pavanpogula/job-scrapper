/**
 * @file LastUpdated Unit Test Suite
 * @summary Validates resolveLastUpdated rules: new jobs, hash changes, reactivation, raw touch, invalid dates, and monotonicity
 * @tags Unit Test, Freshness, LastUpdated, Scraper
 */

import {
  resolveLastUpdated,
  PrevJobState,
  NextJobInput,
} from '../../src/core/ResolveLastUpdated';
import { computeJobContentHash } from '../../src/core/Scraper';

describe('resolveLastUpdated', () => {
  const baseNow = new Date('2026-10-26T12:00:00.000Z');

  describe('Rule 1: New Jobs (!prev)', () => {
    it('sets lastUpdatedAt to Ashby update time with source ashby when present and valid', () => {
      const ashbyDate = new Date('2026-10-25T10:00:00.000Z');
      const next: NextJobInput = {
        contentHash: 'hash-1',
        updatedAt: ashbyDate,
        publishedAt: new Date('2026-10-20T10:00:00.000Z'),
      };

      const result = resolveLastUpdated(null, next, baseNow);
      expect(result.lastUpdatedAt).toEqual(ashbyDate);
      expect(result.lastUpdatedSource).toBe('ashby');
    });

    it('falls back to publishedAt with source published when updatedAt is absent or invalid', () => {
      const pubDate = new Date('2026-10-20T10:00:00.000Z');
      const nextWithInvalidAshby: NextJobInput = {
        contentHash: 'hash-1',
        updatedAt: 'not-a-valid-date',
        publishedAt: pubDate,
      };

      const result = resolveLastUpdated(null, nextWithInvalidAshby, baseNow);
      expect(result.lastUpdatedAt).toEqual(pubDate);
      expect(result.lastUpdatedSource).toBe('published');
    });

    it('falls back to now with source firstSeen when publishedAt is absent (e.g. GraphQL-only rows)', () => {
      const nextGraphQL: NextJobInput = {
        contentHash: 'hash-graphql',
        updatedAt: null,
        publishedAt: null,
      };

      const result = resolveLastUpdated(null, nextGraphQL, baseNow);
      expect(result.lastUpdatedAt).toEqual(baseNow);
      expect(result.lastUpdatedSource).toBe('firstSeen');
    });
  });

  describe('Rule 2: Existing Jobs with Changed contentHash', () => {
    const prev: PrevJobState = {
      active: true,
      contentHash: 'old-hash',
      lastUpdatedAt: new Date('2026-10-20T00:00:00.000Z'),
      lastUpdatedSource: 'published',
    };

    it('uses Ashby update time with source ashby when present and valid', () => {
      const ashbyDate = new Date('2026-10-26T11:00:00.000Z');
      const next: NextJobInput = {
        contentHash: 'new-hash',
        updatedAt: ashbyDate,
        publishedAt: new Date('2026-10-20T00:00:00.000Z'),
      };

      const result = resolveLastUpdated(prev, next, baseNow);
      expect(result.lastUpdatedAt).toEqual(ashbyDate);
      expect(result.lastUpdatedSource).toBe('ashby');
    });

    it('uses scrape time (now) with source detected when Ashby update time is missing', () => {
      const next: NextJobInput = {
        contentHash: 'new-hash',
        publishedAt: new Date('2026-10-20T00:00:00.000Z'),
      };

      const result = resolveLastUpdated(prev, next, baseNow);
      expect(result.lastUpdatedAt).toEqual(baseNow);
      expect(result.lastUpdatedSource).toBe('detected');
    });
  });

  describe('Rule 3: Existing Jobs with Unchanged contentHash but Re-activated', () => {
    it('keeps stored value when stored lastUpdatedAt is present', () => {
      const storedDate = new Date('2026-10-21T08:00:00.000Z');
      const prev: PrevJobState = {
        active: false,
        contentHash: 'same-hash',
        lastUpdatedAt: storedDate,
        lastUpdatedSource: 'published',
      };
      const next: NextJobInput = {
        active: true,
        contentHash: 'same-hash',
        publishedAt: new Date('2026-10-21T08:00:00.000Z'),
      };

      const result = resolveLastUpdated(prev, next, baseNow);
      expect(result.lastUpdatedAt).toEqual(storedDate);
      expect(result.lastUpdatedSource).toBe('published');
    });

    it('initializes per Rule 1 when stored lastUpdatedAt is null', () => {
      const prev: PrevJobState = {
        active: false,
        contentHash: 'same-hash',
        lastUpdatedAt: null,
        lastUpdatedSource: null,
      };
      const pubDate = new Date('2026-10-21T08:00:00.000Z');
      const next: NextJobInput = {
        active: true,
        contentHash: 'same-hash',
        publishedAt: pubDate,
      };

      const result = resolveLastUpdated(prev, next, baseNow);
      expect(result.lastUpdatedAt).toEqual(pubDate);
      expect(result.lastUpdatedSource).toBe('published');
    });
  });

  describe('Rule 4: Raw Touch & Unchanged Rows', () => {
    it('never changes lastUpdatedAt on isRawTouch', () => {
      const storedDate = new Date('2026-10-22T08:00:00.000Z');
      const prev: PrevJobState = {
        active: true,
        contentHash: 'old-hash',
        lastUpdatedAt: storedDate,
        lastUpdatedSource: 'detected',
      };
      const next: NextJobInput = {
        contentHash: 'different-hash',
        isRawTouch: true,
      };

      const result = resolveLastUpdated(prev, next, baseNow);
      expect(result.lastUpdatedAt).toEqual(storedDate);
      expect(result.lastUpdatedSource).toBe('detected');
    });

    it('never changes lastUpdatedAt when hash is unchanged and already active', () => {
      const storedDate = new Date('2026-10-22T08:00:00.000Z');
      const prev: PrevJobState = {
        active: true,
        contentHash: 'same-hash',
        lastUpdatedAt: storedDate,
        lastUpdatedSource: 'detected',
      };
      const next: NextJobInput = {
        active: true,
        contentHash: 'same-hash',
      };

      const result = resolveLastUpdated(prev, next, baseNow);
      expect(result.lastUpdatedAt).toEqual(storedDate);
      expect(result.lastUpdatedSource).toBe('detected');
    });
  });

  describe('Rule 5: Monotonicity (Never Move Backwards)', () => {
    it('keeps stored timestamp if computed candidate is earlier than stored', () => {
      const storedDate = new Date('2026-10-26T15:00:00.000Z'); // Later than baseNow
      const prev: PrevJobState = {
        active: true,
        contentHash: 'old-hash',
        lastUpdatedAt: storedDate,
        lastUpdatedSource: 'detected',
      };
      const next: NextJobInput = {
        contentHash: 'new-hash',
        // Ashby gives an older date
        updatedAt: new Date('2026-10-25T10:00:00.000Z'),
      };

      const result = resolveLastUpdated(prev, next, baseNow);
      expect(result.lastUpdatedAt).toEqual(storedDate);
      expect(result.lastUpdatedSource).toBe('detected');
    });

    it('advances timestamp if computed candidate is later than stored', () => {
      const storedDate = new Date('2026-10-20T10:00:00.000Z');
      const prev: PrevJobState = {
        active: true,
        contentHash: 'old-hash',
        lastUpdatedAt: storedDate,
        lastUpdatedSource: 'published',
      };
      const next: NextJobInput = {
        contentHash: 'new-hash',
      };

      const result = resolveLastUpdated(prev, next, baseNow);
      expect(result.lastUpdatedAt).toEqual(baseNow);
      expect(result.lastUpdatedSource).toBe('detected');
    });
  });

  describe('Invalid Dates Handling', () => {
    it('handles invalid string dates in next gracefully', () => {
      const next: NextJobInput = {
        contentHash: 'hash-1',
        updatedAt: 'invalid-date',
        publishedAt: 'another-invalid-date',
      };

      const result = resolveLastUpdated(null, next, baseNow);
      expect(result.lastUpdatedAt).toEqual(baseNow);
      expect(result.lastUpdatedSource).toBe('firstSeen');
    });

    it('handles invalid Date objects with NaN timestamp gracefully', () => {
      const invalidDate = new Date('invalid');
      const next: NextJobInput = {
        contentHash: 'hash-1',
        updatedAt: invalidDate,
        publishedAt: invalidDate,
      };

      const result = resolveLastUpdated(null, next, baseNow);
      expect(result.lastUpdatedAt).toEqual(baseNow);
      expect(result.lastUpdatedSource).toBe('firstSeen');
    });
  });

  describe('Rule 6: _normVersion Normalizer Drift Guard (G3 / ADR-0021)', () => {
    it('preserves stored lastUpdatedAt and lastUpdatedSource when contentHash changes alongside _normVersion bump', () => {
      const storedDate = new Date('2026-10-18T08:00:00.000Z');
      const prev: PrevJobState = {
        active: true,
        contentHash: 'hash-v1',
        lastUpdatedAt: storedDate,
        lastUpdatedSource: 'published',
        metadata: { _ats: 'greenhouse', _normVersion: 1 },
      };
      const next: NextJobInput = {
        contentHash: 'hash-v2',
        publishedAt: storedDate,
        updatedAt: null,
        metadata: { _ats: 'greenhouse', _normVersion: 2 },
      };

      const result = resolveLastUpdated(prev, next, baseNow);
      expect(result.lastUpdatedAt).toEqual(storedDate);
      expect(result.lastUpdatedSource).toBe('published');
    });

    it('advances lastUpdatedAt to now (detected) when contentHash changes and _normVersion is unchanged', () => {
      const storedDate = new Date('2026-10-18T08:00:00.000Z');
      const prev: PrevJobState = {
        active: true,
        contentHash: 'hash-old',
        lastUpdatedAt: storedDate,
        lastUpdatedSource: 'published',
        metadata: { _ats: 'greenhouse', _normVersion: 1 },
      };
      const next: NextJobInput = {
        contentHash: 'hash-edited',
        publishedAt: storedDate,
        updatedAt: null,
        metadata: { _ats: 'greenhouse', _normVersion: 1 },
      };

      const result = resolveLastUpdated(prev, next, baseNow);
      expect(result.lastUpdatedAt).toEqual(baseNow);
      expect(result.lastUpdatedSource).toBe('detected');
    });

    it('keeps Ashby rows without _normVersion unaffected on contentHash change', () => {
      const storedDate = new Date('2026-10-18T08:00:00.000Z');
      const prev: PrevJobState = {
        active: true,
        contentHash: 'ashby-old',
        lastUpdatedAt: storedDate,
        lastUpdatedSource: 'published',
        metadata: { _source: 'rest' },
      };
      const next: NextJobInput = {
        contentHash: 'ashby-new',
        publishedAt: storedDate,
        metadata: { _source: 'rest' },
      };

      const result = resolveLastUpdated(prev, next, baseNow);
      expect(result.lastUpdatedAt).toEqual(baseNow);
      expect(result.lastUpdatedSource).toBe('detected');
    });

    it('never produces lastUpdatedSource = ashby for Greenhouse jobs (sourceUpdatedAt is null)', () => {
      const pubDate = new Date('2026-10-15T12:00:00.000Z');
      const created = resolveLastUpdated(
        null,
        {
          contentHash: 'gh-hash-1',
          publishedAt: pubDate,
          updatedAt: null,
          metadata: { _ats: 'greenhouse', _normVersion: 1 },
        },
        baseNow
      );
      expect(created.lastUpdatedSource).toBe('published');
      expect(created.lastUpdatedSource).not.toBe('ashby');

      const updated = resolveLastUpdated(
        {
          active: true,
          contentHash: 'gh-hash-1',
          lastUpdatedAt: pubDate,
          lastUpdatedSource: 'published',
          metadata: { _ats: 'greenhouse', _normVersion: 1 },
        },
        {
          contentHash: 'gh-hash-2',
          publishedAt: pubDate,
          updatedAt: null,
          metadata: { _ats: 'greenhouse', _normVersion: 1 },
        },
        baseNow
      );
      expect(updated.lastUpdatedSource).toBe('detected');
      expect(updated.lastUpdatedSource).not.toBe('ashby');
    });

    it('preserves stored lastUpdated* with real computeJobContentHash when country changes alongside _normVersion 1 -> 2', () => {
      const storedDate = new Date('2026-10-18T08:00:00.000Z');
      const baseFields = {
        title: 'Software Engineer',
        location: 'San Francisco',
        department: 'Engineering',
        salary: null,
        isListed: true,
        applyUrl: 'https://boards.greenhouse.io/acme/jobs/1',
        descriptionHtml: '<p>Build things</p>',
        descriptionPlain: 'Build things',
        team: null,
        secondaryLocations: [],
      };
      const v1Hash = computeJobContentHash({ ...baseFields, country: null, region: null, city: null });
      const v2Hash = computeJobContentHash({ ...baseFields, country: 'US', region: 'CA', city: 'San Francisco' });
      expect(v2Hash).not.toBe(v1Hash);

      const prev: PrevJobState = {
        active: true,
        contentHash: v1Hash,
        lastUpdatedAt: storedDate,
        lastUpdatedSource: 'published',
        metadata: { _ats: 'greenhouse', _normVersion: 1 },
      };
      const next: NextJobInput = {
        active: true,
        contentHash: v2Hash,
        publishedAt: storedDate,
        updatedAt: null,
        metadata: { _ats: 'greenhouse', _normVersion: 2 },
      };

      const result = resolveLastUpdated(prev, next, baseNow);
      expect(result.lastUpdatedAt).toEqual(storedDate);
      expect(result.lastUpdatedSource).toBe('published');
    });
  });

  describe('Rule 7: place-only change from our own parser (BF-031)', () => {
    const storedDate = new Date('2026-09-01T00:00:00.000Z');
    const prev: PrevJobState = {
      active: true,
      contentHash: 'hash-old-parser',
      lastUpdatedAt: storedDate,
      lastUpdatedSource: 'published',
      metadata: { _source: 'rest' },
    };

    it('keeps the stored lastUpdatedAt and source when only our parsed place changed', () => {
      const next: NextJobInput = {
        contentHash: 'hash-new-parser',
        publishedAt: storedDate,
        metadata: { _source: 'rest' },
        placeOnlyChange: true,
      };
      const result = resolveLastUpdated(prev, next, baseNow);
      expect(result.lastUpdatedAt).toEqual(storedDate);
      expect(result.lastUpdatedSource).toBe('published');
    });

    it('initialises per rule 1 when the stored date is null', () => {
      const pub = new Date('2026-08-01T00:00:00.000Z');
      const result = resolveLastUpdated(
        { ...prev, lastUpdatedAt: null, lastUpdatedSource: null },
        { contentHash: 'hash-new-parser', publishedAt: pub, placeOnlyChange: true },
        baseNow
      );
      expect(result.lastUpdatedAt).toEqual(pub);
      expect(result.lastUpdatedSource).toBe('published');
    });

    it('still bumps to detected when the hash changed and placeOnlyChange is false', () => {
      const result = resolveLastUpdated(
        prev,
        { contentHash: 'hash-employer-edit', publishedAt: storedDate, metadata: { _source: 'rest' }, placeOnlyChange: false },
        baseNow
      );
      expect(result.lastUpdatedAt).toEqual(baseNow);
      expect(result.lastUpdatedSource).toBe('detected');
    });

    it('uses a newer source update time over the stored date (source ashby)', () => {
      const sourceDate = new Date('2026-10-20T00:00:00.000Z');
      const result = resolveLastUpdated(
        prev,
        { contentHash: 'hash-new-parser', updatedAt: sourceDate, metadata: { _source: 'rest' }, placeOnlyChange: true },
        baseNow
      );
      expect(result.lastUpdatedAt).toEqual(sourceDate);
      expect(result.lastUpdatedSource).toBe('ashby');
    });

    it('ignores placeOnlyChange when the hash did not change', () => {
      const result = resolveLastUpdated(
        prev,
        { contentHash: 'hash-old-parser', placeOnlyChange: true, metadata: { _source: 'rest' } },
        baseNow
      );
      expect(result.lastUpdatedAt).toEqual(storedDate);
    });
  });

  describe('B7: a real edit after the row caught up to the new _normVersion (BF-031)', () => {
    it('bumps to detected once stored and scraped versions match', () => {
      const storedDate = new Date('2026-10-01T00:00:00.000Z');
      const prev: PrevJobState = {
        active: true,
        contentHash: 'h-old',
        lastUpdatedAt: storedDate,
        lastUpdatedSource: 'published',
        metadata: { _normVersion: 3 },
      };
      const result = resolveLastUpdated(prev, { contentHash: 'h-employer-edited', metadata: { _normVersion: 3 } }, baseNow);
      expect(result.lastUpdatedAt).toEqual(baseNow);
      expect(result.lastUpdatedSource).toBe('detected');
    });
  });
});
