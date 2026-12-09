/**
 * @file pastEndPage.test.tsx
 * @summary A URL whose page is past the last page (shared, bookmarked or back/forward after results shrank) moves to the
 *          last page instead of showing "No postings found" next to a non-zero total (BF-037, search audit SA-21)
 * @tags frontend, pagination, msw, BF-037
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach } from 'vitest';
import { useEffect } from 'react';
import { render, screen, waitFor, act } from '@testing-library/react';
import { setupServer } from 'msw/node';
import { http, HttpResponse } from 'msw';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom';
import { BrowsePage } from '../pages/BrowsePage';
import filterReducer from '../store/slices/filterSlice';
import themeReducer from '../store/slices/themeSlice';
import { jobsApi } from '../store/api/jobsApi';
import jobsFixture from './fixtures/contract/jobs.default.json';

const requests: URLSearchParams[] = [];
const baseJob = jobsFixture.data[0];

const server = setupServer(
  http.get('*/v1/facets', () =>
    HttpResponse.json({ workplaceTypes: [], employmentTypes: [], departments: [], countries: [] })
  ),
  http.get('*/v1/jobs', ({ request }) => {
    const p = new URL(request.url).searchParams;
    requests.push(p);
    const pageNo = Number(p.get('page') || '1');
    if (p.get('search') === 'none') {
      return HttpResponse.json({
        data: [],
        meta: { total: 0, page: pageNo, pageSize: 25, totalPages: 1, hasNext: false, hasPrev: pageNo > 1 },
      });
    }
    // 30 matches = 2 pages. Past the end the API answers as it does live: no rows, the real total.
    const rows = pageNo <= 2 ? [{ ...baseJob, id: `job-p${pageNo}`, title: `Shrunk result, page ${pageNo}` }] : [];
    return HttpResponse.json({
      data: rows,
      meta: { total: 30, page: pageNo, pageSize: 25, totalPages: 2, hasNext: pageNo < 2, hasPrev: pageNo > 1 },
    });
  })
);

beforeAll(() => server.listen());
beforeEach(() => {
  requests.length = 0;
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const router: { navigate: NavigateFunction | null; search: string } = { navigate: null, search: '' };

/** Reports the router's navigate and current query string to the test after each render */
function RouterProbe() {
  const navigate = useNavigate();
  const { search } = useLocation();
  useEffect(() => {
    router.navigate = navigate;
    router.search = search;
  });
  return null;
}

/** @summary Renders BrowsePage with a fresh store; the last entry is the current URL */
function renderAt(...entries: string[]) {
  const store = configureStore({
    reducer: { [jobsApi.reducerPath]: jobsApi.reducer, filters: filterReducer, theme: themeReducer },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(jobsApi.middleware),
  });
  render(
    <Provider store={store}>
      <MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
        <RouterProbe />
        <BrowsePage />
      </MemoryRouter>
    </Provider>
  );
}

describe('SA-21: a page past the end', () => {
  it('moves to the last page and shows its jobs, not "No postings found"', async () => {
    renderAt('/?q=stale&page=3');
    expect(await screen.findByText('Shrunk result, page 2')).toBeTruthy();
    expect(new URLSearchParams(router.search).get('page')).toBe('2');
    expect(new URLSearchParams(router.search).get('q')).toBe('stale');
    expect(requests.some((r) => r.get('page') === '2')).toBe(true);
    expect(screen.queryByText(/No postings found/)).toBeNull();
  });

  it('replaces the history entry, so Back leaves the page instead of bouncing to the empty one', async () => {
    renderAt('/', '/?q=stale&page=3');
    await screen.findByText('Shrunk result, page 2');
    await act(async () => {
      router.navigate!(-1);
    });
    await waitFor(() => expect(router.search).toBe(''));
  });

  it('keeps a shared job selected (jobId) when it moves to the last page', async () => {
    renderAt('/?q=stale&page=3&jobId=shared-job');
    await screen.findByText('Shrunk result, page 2');
    const params = new URLSearchParams(router.search);
    expect(params.get('page')).toBe('2');
    expect(params.get('jobId')).toBe('shared-job');
  });

  it('a search with no matches still shows "No postings found" and keeps the URL', async () => {
    renderAt('/?q=none');
    expect(await screen.findByText(/No postings found matching "none"/)).toBeTruthy();
    expect(new URLSearchParams(router.search).get('page')).toBeNull();
  });
});
