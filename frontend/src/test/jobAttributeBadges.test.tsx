/**
 * @file jobAttributeBadges.test.tsx
 * @summary Tests Clearance required badge and <N>+ yrs chip rendering on JobCard, JobDetailPanel, and shared quietBadgeSx on SourceBadge
 * @tags Component Test, Frontend, Badges, Experience, Clearance, MSW
 */

import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { setupServer } from 'msw/node';
import { http, HttpResponse } from 'msw';
import { JobCard } from '../components/jobs/JobCard';
import { JobDetailPanel } from '../components/jobs/JobDetailPanel';
import { SourceBadge } from '../components/common/SourceBadge';
import { jobsApi } from '../store/api/jobsApi';
import filterReducer from '../store/slices/filterSlice';
import themeReducer from '../store/slices/themeSlice';
import type { JobDetail, JobListItem } from '../types/api';

const baseJob: JobListItem = {
  id: '00000000-0000-4000-8000-000000000001',
  ashbyId: 'ashby-1',
  source: 'ashby',
  title: 'Senior Systems Engineer',
  companySlug: 'acme-corp',
  companyName: 'Acme Corporation',
  companyLogoUrl: null,
  department: 'Engineering',
  location: 'Reston, VA',
  country: 'US',
  region: 'VA',
  city: 'Reston',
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
  experienceMinYears: null,
  clearanceRequired: null,
  applyUrl: 'https://jobs.ashbyhq.com/acme-corp/1/apply',
  isListed: true,
  createdAt: null,
  updatedAt: null,
};

const detailJobs: Record<string, JobDetail> = {
  A: {
    ...baseJob,
    id: 'A',
    title: 'Cleared Systems Lead',
    experienceMinYears: 7,
    clearanceRequired: true,
    jobUrl: 'https://jobs.ashbyhq.com/acme-corp/A',
    active: true,
    team: null,
    descriptionHtml: '<p>Build cleared platforms</p>',
    descriptionPlain: 'Build cleared platforms',
    secondaryLocations: [],
    companyJobCount: 3,
    company: { name: 'Acme Corporation', slug: 'acme-corp', logoUrl: null },
  },
  B: {
    ...baseJob,
    id: 'B',
    title: 'Unprocessed Engineer',
    experienceMinYears: null,
    clearanceRequired: null,
    jobUrl: 'https://jobs.ashbyhq.com/acme-corp/B',
    active: true,
    team: null,
    descriptionHtml: '<p>Build web apps</p>',
    descriptionPlain: 'Build web apps',
    secondaryLocations: [],
    companyJobCount: 3,
    company: { name: 'Acme Corporation', slug: 'acme-corp', logoUrl: null },
  },
};

const server = setupServer(
  http.get('*/v1/jobs/:id', ({ params }) => {
    const found = detailJobs[String(params.id)];
    if (!found) return new HttpResponse(null, { status: 404 });
    return HttpResponse.json(found);
  })
);

beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function createStore() {
  return configureStore({
    reducer: {
      [jobsApi.reducerPath]: jobsApi.reducer,
      filters: filterReducer,
      theme: themeReducer,
    },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(jobsApi.middleware),
  });
}

function renderCard(job: JobListItem) {
  return render(
    <Provider store={createStore()}>
      <MemoryRouter>
        <JobCard job={job} />
      </MemoryRouter>
    </Provider>
  );
}

describe('JobAttributeBadges & detail attribute chips', () => {
  it.each([
    [5, true, ['5+ yrs', 'Clearance required']],
    [null, true, ['Clearance required']],
    [3, false, ['3+ yrs']],
    [null, false, []],
    [null, null, []],
  ] as const)('card: years=%s clearance=%s -> %j', (years, clr, expected) => {
    renderCard({ ...baseJob, experienceMinYears: years, clearanceRequired: clr });
    expect(
      screen.queryAllByTestId(/experience-chip|clearance-badge/).map((n) => n.textContent)
    ).toEqual(expected);
  });

  it('detail panel shows both chips for a known job and none for an unprocessed job', async () => {
    const store = createStore();
    const { rerender } = render(
      <Provider store={store}>
        <MemoryRouter>
          <JobDetailPanel jobId="A" />
        </MemoryRouter>
      </Provider>
    );

    expect(await screen.findByTestId('experience-chip')).toHaveTextContent('7+ yrs');
    expect(screen.getByTestId('clearance-badge')).toHaveTextContent('Clearance required');

    rerender(
      <Provider store={store}>
        <MemoryRouter>
          <JobDetailPanel jobId="B" />
        </MemoryRouter>
      </Provider>
    );

    await screen.findByText('Unprocessed Engineer');
    expect(screen.queryByTestId('experience-chip')).toBeNull();
    expect(screen.queryByTestId('clearance-badge')).toBeNull();
  });

  it('keeps SourceBadge styles unchanged after extracting quietBadgeSx', () => {
    render(<SourceBadge source="lever" />);
    const el = screen.getByTestId('source-badge');
    expect(el).toHaveTextContent('via Lever');
    expect(getComputedStyle(el).borderRadius).toBe('4px');
  });
});
