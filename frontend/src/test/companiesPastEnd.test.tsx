/**
 * @file companiesPastEnd.test.tsx
 * @summary When results shrink between page loads, the companies directory moves to the last page instead of showing
 *          "No companies found" next to a non-zero total (BF-041, same as BF-037 on the jobs page)
 * @tags frontend, pagination, companies, msw, BF-041
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setupServer } from 'msw/node';
import { http, HttpResponse } from 'msw';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { MemoryRouter } from 'react-router-dom';
import { CompaniesPage } from '../pages/CompaniesPage';
import filterReducer from '../store/slices/filterSlice';
import themeReducer from '../store/slices/themeSlice';
import { jobsApi } from '../store/api/jobsApi';

const pagesRequested: number[] = [];

/** @summary One company card for a page */
const company = (name: string) => ({ slug: name.toLowerCase(), name, logoUrl: null, jobCount: 3 });

const server = setupServer(
  http.get('*/v1/companies', ({ request }) => {
    const page = Number(new URL(request.url).searchParams.get('page') || '1');
    pagesRequested.push(page);
    if (page === 1) return HttpResponse.json({ data: [company('Alpha')], total: 61, page: 1, pageSize: 30, totalPages: 3 });
    if (page === 2) return HttpResponse.json({ data: [company('Beta')], total: 31, page: 2, pageSize: 30, totalPages: 2 });
    // Companies stopped hiring between loads: page 3 no longer exists, the API returns no rows and the real total
    return HttpResponse.json({ data: [], total: 31, page: 3, pageSize: 30, totalPages: 2 });
  })
);

beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  pagesRequested.length = 0;
});
afterAll(() => server.close());

/** @summary Renders the directory with a fresh store */
function renderPage() {
  const store = configureStore({
    reducer: { [jobsApi.reducerPath]: jobsApi.reducer, filters: filterReducer, theme: themeReducer },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(jobsApi.middleware),
  });
  render(
    <Provider store={store}>
      <MemoryRouter>
        <CompaniesPage />
      </MemoryRouter>
    </Provider>
  );
}

describe('BF-041: companies directory page past the end', () => {
  it('moves to the last page and shows its companies, not "No companies found"', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Alpha');
    await user.click(screen.getByRole('button', { name: /go to page 3/i }));
    expect(await screen.findByText('Beta')).toBeInTheDocument();
    expect(pagesRequested).toContain(2);
    expect(screen.queryByText(/No companies found/)).toBeNull();
  });

  it('a pager click right after load is not reset to page 1 by the search debounce', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Alpha');
    await user.click(screen.getByRole('button', { name: /go to page 2/i }));
    expect(await screen.findByText('Beta')).toBeInTheDocument();
    // Past the debounce delay: still on page 2
    await new Promise((r) => setTimeout(r, 400));
    expect(screen.getByText('Beta')).toBeInTheDocument();
    expect(screen.queryByText('Alpha')).toBeNull();
  });

  it('an empty search result still shows "No companies found"', async () => {
    server.use(http.get('*/v1/companies', () => HttpResponse.json({ data: [], total: 0, page: 1, pageSize: 30, totalPages: 1 })));
    renderPage();
    await waitFor(() => expect(screen.getByText(/No companies found/)).toBeInTheDocument());
  });
});
