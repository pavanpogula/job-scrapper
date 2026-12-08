/**
 * @file attributeFilters.test.tsx
 * @summary Integration tests for Experience & Security clearance filters: URL sync, request params, desktop pills, counts, Clear all, keyboard accessibility, and mobile drawer
 * @tags Integration Test, Frontend, Filters, Experience, Clearance, MSW
 */

import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from 'vitest';
import { useEffect } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setupServer } from 'msw/node';
import { http, HttpResponse } from 'msw';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { ThemeProvider, createTheme } from '@mui/material';
import { BrowsePage } from '../pages/BrowsePage';
import { JobFiltersBar } from '../components/jobs/JobFiltersBar';
import { MOCK_FACETS } from '../mocks/mockData';
import filterReducer from '../store/slices/filterSlice';
import themeReducer from '../store/slices/themeSlice';
import { buildJobsQueryParams, jobsApi } from '../store/api/jobsApi';
import type { FacetsData } from '../types/api';

const capturedRequests: URLSearchParams[] = [];

const defaultFacets: FacetsData = {
  workplaceTypes: [],
  employmentTypes: [],
  departments: [],
  countries: [],
  unknownCountry: 0,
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

  const view = render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[initialUrl]}>
        <LocationRecorder />
        <BrowsePage />
      </MemoryRouter>
    </Provider>
  );

  return { ...view, store };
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

  it('shows experience options with exact labels and facet counts', async () => {
    const user = userEvent.setup();
    renderBrowseAt('/');
    await user.click(await screen.findByRole('button', { name: 'Experience' }));
    const menu = screen.getByRole('menu', { name: 'Experience' });
    const items = within(menu).getAllByRole('menuitemcheckbox');
    expect(items.map((item) => item.getAttribute('aria-label'))).toEqual([
      '0–2 yrs, 120 jobs',
      '3–5 yrs, 340 jobs',
      '6–9 yrs, 210 jobs',
      '10+ yrs, 90 jobs',
      'Not specified, 400 jobs',
    ]);
  });

  it('multi-select updates URL and request in canonical order while keeping the menu open', async () => {
    const user = userEvent.setup();
    renderBrowseAt('/');
    await user.click(await screen.findByRole('button', { name: 'Experience' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: /^10\+ yrs/ }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: /^3–5 yrs/ }));

    await waitFor(() => {
      expect(currentSearch).toContain('experience=3-5%2C10plus');
      expect(capturedRequests[capturedRequests.length - 1]?.get('experience')).toBe('3-5,10plus');
    });
    expect(screen.getByRole('menuitemcheckbox', { name: /^3–5 yrs/ })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('Experience: 2 selected')).toBeInTheDocument();
  });

  it('clearance Exclude updates URL and request; chip shows and deletes', async () => {
    const user = userEvent.setup();
    const { store } = renderBrowseAt('/');
    await user.click(await screen.findByRole('button', { name: 'Security clearance' }));
    expect(screen.getByRole('menuitem', { name: 'Required, 55 jobs' })).toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'Exclude, 1,105 jobs' }));

    await waitFor(() => expect(capturedRequests[capturedRequests.length - 1]?.get('clearance')).toBe('exclude'));
    const activeChip = screen.getByText('Clearance: Exclude').closest('.MuiChip-root') as HTMLElement;
    expect(activeChip).toBeInTheDocument();

    await user.click(within(activeChip).getByTestId('ClearIcon'));
    await waitFor(() => {
      expect(currentSearch).toBe('');
      expect(store.getState().filters.clearance).toBe('');
    });
    expect(screen.getByRole('button', { name: 'Security clearance' })).toBeInTheDocument();
    const qs = new URLSearchParams(buildJobsQueryParams(store.getState().filters));
    expect(qs.has('clearance')).toBe(false);
  });

  it('active chips render from the URL', async () => {
    renderBrowseAt('/?experience=6-9&clearance=required');
    expect(await screen.findByText('Experience: 6–9 yrs')).toBeInTheDocument();
    expect(screen.getByText('Clearance: Required')).toBeInTheDocument();
  });

  it('Clear all resets both filters, the URL and the request', async () => {
    const user = userEvent.setup();
    const { store } = renderBrowseAt('/?experience=0-2,unspecified&clearance=required');
    await user.click(await screen.findByRole('button', { name: /clear all/i }));
    await waitFor(() => {
      expect(currentSearch).toBe('');
      expect(store.getState().filters.experience).toEqual([]);
      expect(store.getState().filters.clearance).toBe('');
    });
    const qs = new URLSearchParams(buildJobsQueryParams(store.getState().filters));
    expect(qs.has('experience')).toBe(false);
    expect(qs.has('clearance')).toBe(false);
    expect(screen.getByRole('button', { name: 'Experience' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Security clearance' })).toBeInTheDocument();
  });

  it('renders without experience facets (old facets body)', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('*/v1/facets', () =>
        HttpResponse.json({
          workplaceTypes: [],
          employmentTypes: [],
          departments: [],
          countries: [],
          hasSalary: { yes: 0, no: 0 },
        })
      )
    );
    renderBrowseAt('/');
    await user.click(await screen.findByRole('button', { name: 'Experience' }));
    expect(screen.getByRole('menuitemcheckbox', { name: '0–2 yrs' })).toBeInTheDocument();
  });

  it('mobile drawer (390px) has labelled Experience multi-select and Security clearance select', () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn((query: string) => ({
      matches: query.includes('max-width'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia;

    try {
      const onUpdateFilters = vi.fn();
      const onClearFilters = vi.fn();

      render(
        <ThemeProvider theme={createTheme()}>
          <JobFiltersBar
            filters={{ experience: [], clearance: '' }}
            facets={MOCK_FACETS}
            onUpdateFilters={onUpdateFilters}
            onClearFilters={onClearFilters}
          />
        </ThemeProvider>
      );

      fireEvent.click(screen.getByRole('button', { name: /open filter options/i }));
      fireEvent.mouseDown(screen.getByLabelText('Experience'));
      const expListbox = screen.getByRole('listbox');
      expect(
        within(expListbox)
          .getAllByRole('option')
          .map((o) => o.querySelector('.MuiListItemText-primary')?.textContent)
      ).toEqual(['0–2 yrs', '3–5 yrs', '6–9 yrs', '10+ yrs', 'Not specified']);

      fireEvent.click(within(expListbox).getAllByRole('option')[3]);
      expect(onUpdateFilters).toHaveBeenCalledWith({ experience: ['10plus'], page: 1 });
      fireEvent.keyDown(expListbox, { key: 'Escape' });

      fireEvent.mouseDown(screen.getByLabelText('Security clearance'));
      const clrListbox = screen.getByRole('listbox');
      expect(within(clrListbox).getAllByRole('option').map((o) => o.textContent)).toEqual([
        'Any',
        'Required',
        'Exclude',
      ]);
      fireEvent.click(within(clrListbox).getByRole('option', { name: 'Required' }));
      expect(onUpdateFilters).toHaveBeenCalledWith({ clearance: 'required', page: 1 });
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('keyboard: Enter opens Experience menu, Space toggles, Escape closes and refocuses the pill', async () => {
    const user = userEvent.setup();
    renderBrowseAt('/');
    const pill = await screen.findByRole('button', { name: 'Experience' });
    pill.focus();
    await user.keyboard('{Enter}');
    const first = within(screen.getByRole('menu', { name: 'Experience' })).getAllByRole('menuitemcheckbox')[0];
    await waitFor(() => expect(first).toHaveFocus());
    await user.keyboard(' ');
    await waitFor(() => expect(capturedRequests[capturedRequests.length - 1]?.get('experience')).toBe('0-2'));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: /^Experience: 0–2 yrs/ })).toHaveFocus();
  });

  it('FP6: the recency filter is labelled "Posted or updated" (desktop and mobile)', () => {
    const { unmount } = render(
      <ThemeProvider theme={createTheme()}>
        <JobFiltersBar filters={{ experience: [], clearance: '' }} facets={MOCK_FACETS} onUpdateFilters={vi.fn()} onClearFilters={vi.fn()} />
      </ThemeProvider>
    );
    expect(screen.getByText('Posted or updated')).toBeInTheDocument();
    expect(screen.queryByText(/date posted/i)).toBeNull();
    unmount();

    const active = render(
      <ThemeProvider theme={createTheme()}>
        <JobFiltersBar filters={{ experience: [], clearance: '', postedWithin: '1d' }} facets={MOCK_FACETS} onUpdateFilters={vi.fn()} onClearFilters={vi.fn()} />
      </ThemeProvider>
    );
    expect(screen.getByText('Posted or updated: past 24h')).toBeInTheDocument();
    active.unmount();

    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn((query: string) => ({
      matches: query.includes('max-width'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia;
    try {
      render(
        <ThemeProvider theme={createTheme()}>
          <JobFiltersBar filters={{ experience: [], clearance: '' }} facets={MOCK_FACETS} onUpdateFilters={vi.fn()} onClearFilters={vi.fn()} />
        </ThemeProvider>
      );
      fireEvent.click(screen.getByRole('button', { name: /open filter options/i }));
      expect(screen.getByLabelText('Posted or updated')).toBeInTheDocument();
      expect(screen.queryByText(/date posted/i)).toBeNull();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });
});
