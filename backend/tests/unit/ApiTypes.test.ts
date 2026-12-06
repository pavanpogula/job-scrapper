/**
 * @file ApiTypes Type-Level and Runtime Validation Suite
 * @summary Validates public DTO types, type-level Equal<> assertions, query return signatures, and runtime error guards
 * @tags API, Types, DTO, Contracts, Tests
 */

import {
  LIST_SELECT,
  DETAIL_SELECT,
  toJobListItem,
  toJobDetail,
  type JobWithListRelations,
  type JobWithDetailRelations,
} from '../../src/api/contract';
import {
  queryJobs,
  queryJobDetail,
  computeFacets,
  queryCompanies,
} from '../../src/api/db/queries';
import {
  isHttpError,
  parseJobQueryParams,
  parseCompanyQueryParams,
} from '../../src/api/types';
import type {
  JobListItemDTO,
  JobDetailDTO,
  CompanyDetailDTO,
  CompanySummaryDTO,
  CompaniesResponseDTO,
  PaginationMetaDTO,
  JobsResponseDTO,
  FacetCountDTO,
  FacetsResponseDTO,
  MetaResponseDTO,
  HealthResponseDTO,
  ErrorResponseDTO,
  HttpError,
} from '../../src/api/types';
import type { AtsSource } from '../../src/lib/ats/source';
import type { ExperienceBucket } from '../../src/enrichment/buckets';

// ============================================================================
// Type-Level Testing Utilities (Equal & Expect)
// ============================================================================

export type Equal<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends
  (<T>() => T extends Y ? 1 : 2) ? true : false;

export type Expect<T extends true> = T;

// 1. Mapper return types match DTOs
type _TestToJobListItem = Expect<Equal<ReturnType<typeof toJobListItem>, JobListItemDTO>>;
type _TestToJobDetail = Expect<Equal<ReturnType<typeof toJobDetail>, JobDetailDTO>>;

// 2. Query function return promises match response DTOs
type _TestQueryJobs = Expect<Equal<ReturnType<typeof queryJobs>, Promise<JobsResponseDTO>>>;
type _TestQueryJobDetail = Expect<Equal<ReturnType<typeof queryJobDetail>, Promise<JobDetailDTO | null>>>;
type _TestComputeFacets = Expect<Equal<ReturnType<typeof computeFacets>, Promise<FacetsResponseDTO>>>;
type _TestQueryCompanies = Expect<Equal<ReturnType<typeof queryCompanies>, Promise<CompaniesResponseDTO>>>;

// 3. Field nullability & typing checks on JobListItemDTO
type _TestJobId = Expect<Equal<JobListItemDTO['id'], string>>;
type _TestJobSource = Expect<Equal<JobListItemDTO['source'], AtsSource>>;
type _TestJobExternalId = Expect<Equal<JobListItemDTO['externalId'], string>>;
type _TestJobTitle = Expect<Equal<JobListItemDTO['title'], string>>;
type _TestJobIsRemote = Expect<Equal<JobListItemDTO['isRemote'], boolean>>;
type _TestJobSalaryMin = Expect<Equal<JobListItemDTO['salaryMin'], number | null>>;
type _TestJobPublishedAt = Expect<Equal<JobListItemDTO['publishedAt'], string | null>>;
type _TestJobLastUpdatedAt = Expect<Equal<JobListItemDTO['lastUpdatedAt'], string | null>>;
type _TestJobLastUpdatedSource = Expect<Equal<JobListItemDTO['lastUpdatedSource'], 'ashby' | 'detected' | 'published' | 'firstSeen' | null>>;
type _TestJobExperienceMinYears = Expect<Equal<JobListItemDTO['experienceMinYears'], number | null>>;
type _TestJobClearanceRequired = Expect<Equal<JobListItemDTO['clearanceRequired'], boolean | null>>;

// 4. JobDetailDTO fields
type _TestDetailSource = Expect<Equal<JobDetailDTO['source'], AtsSource>>;
type _TestDetailExternalId = Expect<Equal<JobDetailDTO['externalId'], string>>;
type _TestDetailSecondaryLocs = Expect<Equal<JobDetailDTO['secondaryLocations'], string[]>>;
type _TestDetailCompany = Expect<Equal<JobDetailDTO['company'], CompanyDetailDTO | null>>;
type _TestDetailLastUpdatedAt = Expect<Equal<JobDetailDTO['lastUpdatedAt'], string | null>>;
type _TestDetailLastUpdatedSource = Expect<Equal<JobDetailDTO['lastUpdatedSource'], 'ashby' | 'detected' | 'published' | 'firstSeen' | null>>;
type _TestDetailExperienceMinYears = Expect<Equal<JobDetailDTO['experienceMinYears'], number | null>>;
type _TestDetailClearanceRequired = Expect<Equal<JobDetailDTO['clearanceRequired'], boolean | null>>;
type _TestCompanyDetailSource = Expect<Equal<CompanyDetailDTO['source'], AtsSource>>;
type _TestCompanyDetailBoardUrl = Expect<Equal<CompanyDetailDTO['boardUrl'], string>>;

// 5. Facet types
type _TestFacetsSources = Expect<Equal<FacetsResponseDTO['sources'], FacetCountDTO[]>>;
type _TestFacetsCountries = Expect<Equal<FacetsResponseDTO['countries'], FacetCountDTO[]>>;
type _TestFacetsUnknownCountry = Expect<Equal<FacetsResponseDTO['unknownCountry'], number>>;
type _TestFacetsHasSalary = Expect<Equal<FacetsResponseDTO['hasSalary'], { yes: number; no: number }>>;
type _TestFacetsExperience = Expect<Equal<FacetsResponseDTO['experience'], Record<ExperienceBucket, number>>>;
type _TestFacetsClearance = Expect<Equal<FacetsResponseDTO['clearance'], { required: number; exclude: number }>>;

// 6. Meta & Health
type _TestMetaActiveJobs = Expect<Equal<MetaResponseDTO['activeJobs'], number>>;
type _TestHealthStatus = Expect<Equal<HealthResponseDTO['status'], 'ok' | 'degraded'>>;

// 7. Error response
type _TestErrorMsg = Expect<Equal<ErrorResponseDTO['error'], string>>;

// 8. CompanySummary and PaginationMeta DTOs
type _TestCompanySummary = Expect<Equal<CompanySummaryDTO['name'], string | null>>;
type _TestCompanySummarySource = Expect<Equal<CompanySummaryDTO['source'], AtsSource>>;
type _TestCompanySummaryBoardUrl = Expect<Equal<CompanySummaryDTO['boardUrl'], string>>;
type _TestPaginationTotal = Expect<Equal<PaginationMetaDTO['total'], number>>;
type _TestHttpError = Expect<Equal<HttpError['status'], number>>;

// ============================================================================
// Runtime Unit Tests
// ============================================================================

describe('ApiTypes Runtime Validations (P7)', () => {
  describe('isHttpError', () => {
    it('returns true for objects with a numeric status property', () => {
      const err: HttpError = Object.assign(new Error('Overloaded'), {
        status: 503,
        code: 'UPSTREAM_UNAVAILABLE',
        retryAfterSeconds: 5,
      });

      expect(isHttpError(err)).toBe(true);
      if (isHttpError(err)) {
        expect(err.status).toBe(503);
        expect(err.code).toBe('UPSTREAM_UNAVAILABLE');
        expect(err.retryAfterSeconds).toBe(5);
      }
    });

    it('returns false for generic errors without a numeric status', () => {
      expect(isHttpError(new Error('Normal error'))).toBe(false);
      expect(isHttpError({ message: 'No status' })).toBe(false);
      expect(isHttpError(null)).toBe(false);
      expect(isHttpError(undefined)).toBe(false);
      expect(isHttpError('some string')).toBe(false);
      expect(isHttpError({ status: '503' })).toBe(false);
    });
  });

  describe('parseJobQueryParams', () => {
    it('sanitizes and parses query string arguments into typed JobQueryParams', () => {
      const raw = {
        search: '  Engineer  ',
        workplaceType: 'Remote',
        employmentType: 'FullTime',
        country: 'US',
        isRemote: 'true',
        hasSalary: 'true',
        salaryMin: '100000',
        salaryInterval: '1 YEAR',
        sortBy: 'salary',
        sortOrder: 'asc',
        page: '2',
        pageSize: '50',
      };

      const parsed = parseJobQueryParams(raw);
      expect(parsed).toEqual({
        search: '  Engineer  ',
        workplaceType: 'Remote',
        employmentType: 'FullTime',
        country: 'US',
        isRemote: 'true',
        hasSalary: 'true',
        salaryMin: '100000',
        salaryInterval: '1 YEAR',
        sortBy: 'salary',
        sortOrder: 'asc',
        page: '2',
        pageSize: '50',
      });
    });

    it('handles arrays and missing properties cleanly', () => {
      const raw = {
        search: ['First', 'Second'],
        unrelated: 'ignored',
      };

      const parsed = parseJobQueryParams(raw);
      expect(parsed.search).toBe('First');
      expect((parsed as Record<string, unknown>).unrelated).toBeUndefined();
    });

    it('parses source parameter and ignores unknown sources', () => {
      expect(parseJobQueryParams({ source: 'ashby' }).source).toBe('ashby');
      expect(parseJobQueryParams({ source: 'GREENHOUSE' }).source).toBe('greenhouse');
      expect(parseJobQueryParams({ source: 'lever' }).source).toBe('lever');
      expect(parseJobQueryParams({ source: 'LEVER' }).source).toBe('lever');
      expect(parseJobQueryParams({ source: 'workday' }).source).toBeUndefined();
      expect(parseJobQueryParams({ source: 'unknown' }).source).toBeUndefined();
    });

    it('parses experience and clearance parameters and drops invalid values', () => {
      expect(parseJobQueryParams({ experience: '10plus,0-2', clearance: 'Required' })).toEqual({
        experience: ['0-2', '10plus'],
        clearance: 'required',
      });
      expect(parseJobQueryParams({ experience: ['3-5', '6-9'] })).toEqual({
        experience: ['3-5', '6-9'],
      });
      const invalid = parseJobQueryParams({ experience: 'junior', clearance: 'x' });
      expect('experience' in invalid).toBe(false);
      expect('clearance' in invalid).toBe(false);
    });
  });

  describe('parseCompanyQueryParams', () => {
    it('parses company query parameters accurately', () => {
      const raw = {
        search: 'Acme',
        page: '3',
        pageSize: '10',
      };

      const parsed = parseCompanyQueryParams(raw);
      expect(parsed).toEqual({
        search: 'Acme',
        page: '3',
        pageSize: '10',
      });
    });
  });

  describe('job attribute DTO mapping (BF-028)', () => {
    it('maps experienceMinYears and clearanceRequired, null when unprocessed', () => {
      const now = new Date('2026-03-01T12:00:00.000Z');
      const baseListRow = {
        id: '00000000-0000-4000-8000-000000000001',
        ashbyId: 'ashby-1',
        source: 'ASHBY',
        externalId: 'ashby-1',
        title: 'Engineer',
        companySlug: 'acme',
        departmentId: null,
        locationId: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        salaryInterval: null,
        isRemote: false,
        workplaceType: 'Remote',
        employmentType: 'FullTime',
        publishedAt: now,
        lastUpdatedAt: now,
        lastUpdatedSource: 'published',
        applyUrl: 'https://jobs.ashbyhq.com/acme/1/application',
        country: 'US',
        usEligible: null,
        usConfidence: null,
        region: null,
        city: null,
        isListed: true,
        createdAt: now,
        updatedAt: now,
        company: { name: 'Acme', logoUrl: null },
        department: null,
        location: null,
      };

      const populatedList = toJobListItem({
        ...baseListRow,
        experienceMinYears: 5,
        clearanceRequired: true,
      } as unknown as JobWithListRelations);
      expect(populatedList.experienceMinYears).toBe(5);
      expect(populatedList.clearanceRequired).toBe(true);

      const unprocessedList = toJobListItem(baseListRow as unknown as JobWithListRelations);
      expect('experienceMinYears' in unprocessedList).toBe(true);
      expect('clearanceRequired' in unprocessedList).toBe(true);
      expect(unprocessedList.experienceMinYears).toBeNull();
      expect(unprocessedList.clearanceRequired).toBeNull();

      const baseDetailRow = {
        ...baseListRow,
        active: true,
        metadata: { descriptionHtml: '', descriptionPlain: '' },
        company: {
          name: 'Acme',
          slug: 'acme',
          logoUrl: null,
          source: 'ASHBY',
          atsToken: 'acme',
          _count: { jobs: 1 },
        },
      };

      const populatedDetail = toJobDetail({
        ...baseDetailRow,
        experienceMinYears: 5,
        clearanceRequired: true,
      } as unknown as JobWithDetailRelations);
      expect(populatedDetail.experienceMinYears).toBe(5);
      expect(populatedDetail.clearanceRequired).toBe(true);

      const unprocessedDetail = toJobDetail(baseDetailRow as unknown as JobWithDetailRelations);
      expect('experienceMinYears' in unprocessedDetail).toBe(true);
      expect('clearanceRequired' in unprocessedDetail).toBe(true);
      expect(unprocessedDetail.experienceMinYears).toBeNull();
      expect(unprocessedDetail.clearanceRequired).toBeNull();
    });

    it('maps us* and effective isRemote identically for LIST_SELECT and DETAIL_SELECT without exposing us* fields', () => {
      expect(LIST_SELECT.usEligible).toBe(true);
      expect(LIST_SELECT.usConfidence).toBe(true);
      expect(LIST_SELECT.workplaceType).toBe(true);
      expect(DETAIL_SELECT.usEligible).toBe(true);
      expect(DETAIL_SELECT.usConfidence).toBe(true);
      expect(DETAIL_SELECT.workplaceType).toBe(true);

      const now = new Date('2026-03-01T12:00:00.000Z');
      const cases = [
        { country: null, usEligible: true, usConfidence: 'high', workplaceType: 'Remote', isRemote: false, expCountry: 'US', expRemote: true },
        { country: null, usEligible: true, usConfidence: 'low', workplaceType: 'Hybrid', isRemote: true, expCountry: null, expRemote: false },
        { country: null, usEligible: false, usConfidence: 'high', workplaceType: 'OnSite', isRemote: true, expCountry: null, expRemote: false },
        { country: 'DE', usEligible: true, usConfidence: 'high', workplaceType: null, isRemote: true, expCountry: 'DE', expRemote: true },
        { country: null, usEligible: null, usConfidence: null, workplaceType: null, isRemote: false, expCountry: null, expRemote: false },
      ];

      for (const c of cases) {
        const listRow = {
          id: '00000000-0000-4000-8000-000000000099',
          ashbyId: 'ashby-99',
          source: 'ASHBY',
          externalId: 'ashby-99',
          title: 'Engineer',
          companySlug: 'acme',
          departmentId: null,
          locationId: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          salaryInterval: null,
          experienceMinYears: null,
          clearanceRequired: null,
          isRemote: c.isRemote,
          workplaceType: c.workplaceType,
          employmentType: 'FullTime',
          publishedAt: now,
          lastUpdatedAt: now,
          lastUpdatedSource: 'published',
          applyUrl: 'https://jobs.ashbyhq.com/acme/99/application',
          country: c.country,
          usEligible: c.usEligible,
          usConfidence: c.usConfidence,
          region: null,
          city: null,
          isListed: true,
          createdAt: now,
          updatedAt: now,
          company: { name: 'Acme', logoUrl: null },
          department: null,
          location: null,
        } as unknown as JobWithListRelations;

        const detailRow = {
          ...listRow,
          active: true,
          metadata: { descriptionHtml: '', descriptionPlain: '' },
          company: {
            name: 'Acme',
            slug: 'acme',
            logoUrl: null,
            source: 'ASHBY',
            atsToken: 'acme',
            _count: { jobs: 1 },
          },
        } as unknown as JobWithDetailRelations;

        const listDto = toJobListItem(listRow);
        const detailDto = toJobDetail(detailRow);
        expect(listDto.country).toBe(c.expCountry);
        expect(detailDto.country).toBe(c.expCountry);
        expect(listDto.isRemote).toBe(c.expRemote);
        expect(detailDto.isRemote).toBe(c.expRemote);
        expect('usEligible' in listDto).toBe(false);
        expect('usConfidence' in listDto).toBe(false);
        expect('usEligible' in detailDto).toBe(false);
        expect('usConfidence' in detailDto).toBe(false);
      }
    });
  });
});
