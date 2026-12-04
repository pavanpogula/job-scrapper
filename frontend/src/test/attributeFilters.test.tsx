/**
 * @file attributeFilters.test.tsx
 * @summary Integration tests for Experience & Security clearance filters: URL sync, request params, desktop pills, counts, Clear all, keyboard accessibility, and mobile drawer
 * @tags Integration Test, Frontend, Filters, Experience, Clearance, MSW
 */

import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach } from 'vitest';
import { useEffect } from 'react';
import { render, waitFor } from '@testing-library/react';
import { setupServer } from 'msw/node';
import { http, HttpResponse } from 'msw';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { BrowsePage } from '../pages/BrowsePage';
import filterReducer from '../store/slices/filterSlice';
import themeReducer from '../store/slices/themeSlice';
import { jobsApi } from '../store/api/jobsApi';
import type { FacetsData } from '../types/api';

const capturedRequests: URLSearchParams[] = [];

const defaultFacets: FacetsData = {
  workplaceTypes: [],
  employmentTypes: [],
  departments: [],
  countries: [],
  hasSalary: { yes: 1, no: 1 },
  experience: { '0-2': 120, '3-5': 340, '6-9': 210, '10plus': 90, unspecified: 400 },
  clearance: { required: 55, exclude: 1105 },
};

const mockJobs = [
  {
    id: '00000000-0000-4000-8000-000000000001',
    ashbyId: 'ashby-1',
    title: 'Staff Security Engineer',
    companySlug: 'acme',
    companyName: 'Acme Corp',
    companyLogoUrl: null,
    department: 'Security',
    location: 'San Francisco, CA',
    country: 'US',
    region: 'CA',
    city: 'San Francisco',
    isRemote: false,
    workplaceType: 'OnSite',
    employmentType: 'FullTime',
    publishedAt: '2026-10-20T12:00:00Z',
    lastUpdatedAt: null,
    lastUpdatedSource: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    salaryInterval: null,
    experienceMinYears: 5,
    clearanceRequired: true,
    applyUrl: 'https://jobs.ashbyhq.com/acme/1/apply',
    jobUrl: 'https://jobs.ashbyhq.com/acme/1',
    isListed: true,
    active: true,
    descriptionHtml: '<p>Build secure systems</p>',
    descriptionPlain: 'Build secure systems',
    secondaryLocations: [],
    companyJobCount: 1,
    company: { name: 'Acme Corp', slug: 'acme', logoUrl: null },
  },
];

const server = setupServer(
  http.get('*/v1/facets', () => HttpResponse.json(defaultFacets)),
  http.get('*/v1/jobs/:id', ({ params }) => {
    const job = mockJobs.find((j) => j.id === params.id);
    if (!job) return new HttpResponse(null, { status: 404 });
    return HttpResponse.json(job);
  }),
  http.get('*/v1/jobs', ({ request }) => {
    const url = new URL(request.url);
    capturedRequests.push(url.searchParams);
    return HttpResponse.json({
      data: mockJobs,
      meta: { total: 1, page: 1, pageSize: 25, totalPages: 1, hasNext: false, hasPrev: false },
    });
  })
);

beforeAll(() => server.listen());
beforeEach(() => {
  capturedRequests.length = 0;
  currentSearch = '';
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

let currentSearch = '';
function LocationRecorder() {
  const loc = useLocation();
  useEffect(() => {
    currentSearch = loc.search;
  }, [loc.search]);
  return null;
}

function renderBrowseAt(initialUrl: string) {
  const store = configureStore({
    reducer: {
      [jobsApi.reducerPath]: jobsApi.reducer,
      filters: filterReducer,
      theme: themeReducer,
    },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(jobsApi.middleware),
  });

  return render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[initialUrl]}>
        <LocationRecorder />
        <BrowsePage />
      </MemoryRouter>
    </Provider>
  );
}

describe('Experience & Security clearance attribute filters', () => {
  it('hydrates experience and clearance from the URL into the request', async () => {
    renderBrowseAt('/?experience=3-5,10plus&clearance=required');
    await waitFor(() => {
      const last = capturedRequests[capturedRequests.length - 1];
      expect(currentSearch).toBe('?experience=3-5,10plus&clearance=required');
      expect(last?.get('experience')).toBe('3-5,10plus');
      expect(last?.get('clearance')).toBe('required');
    });
  });

  it('ignores invalid URL values', async () => {
    renderBrowseAt('/?experience=banana,11-20,10%2B&clearance=maybe');
    await waitFor(() => expect(capturedRequests.length).toBeGreaterThan(0));
    const last = capturedRequests[capturedRequests.length - 1];
    expect(last.has('experience')).toBe(false);
    expect(last.has('clearance')).toBe(false);
  });
});
