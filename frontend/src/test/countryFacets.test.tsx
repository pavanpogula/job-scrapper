/**
 * @file countryFacets.test.tsx
 * @summary Tests Country facet display formatting, unknownCountry entry visibility/non-selectability, keyboard nav, and US filter routing on desktop and mobile
 * @tags Integration Test, Frontend, Country, Facets, L6, BF-030
 */

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setupServer } from 'msw/node';
import { http, HttpResponse } from 'msw';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { MemoryRouter } from 'react-router-dom';
import { BrowsePage, formatCountryOption } from '../pages/BrowsePage';
import filterReducer from '../store/slices/filterSlice';
import themeReducer from '../store/slices/themeSlice';
import { jobsApi } from '../store/api/jobsApi';

const capturedJobUrls: URL[] = [];

function buildFacetsPayload(overrides?: { unknownCountry?: number | null }) {
  const payload: Record<string, unknown> = {
    workplaceTypes: [],
    employmentTypes: [],
    departments: [],
    countries: [
      { value: 'US', count: 118416 },
      { value: 'JP', count: 42 },
      { value: 'FR', count: 20 },
      { value: 'Somewhere Invalid', count: 5 }, // legacy unnormalized value
    ],
  };

  if (overrides?.unknownCountry === undefined) {
    payload.unknownCountry = 7544;
  } else if (overrides.unknownCountry !== null) {
    payload.unknownCountry = overrides.unknownCountry;
  }

  return payload;
}

const server = setupServer(
  http.get('*/v1/facets', () => {
    return HttpResponse.json(buildFacetsPayload());
  }),
  http.get('*/v1/jobs', ({ request }) => {
    const url = new URL(request.url);
    capturedJobUrls.push(url);
    const country = url.searchParams.get('country');
    return HttpResponse.json({
      data: [
        {
          id: 'test-job-1',
          ashbyId: 'ashby-1',
          title: 'Software Engineer',
          companySlug: 'acme',
          companyName: 'Acme Corp',
          publishedAt: '2026-10-20T12:00:00Z',
          country: country || 'JP',
          experienceMinYears: null,
          clearanceRequired: null,
          isListed: true,
          active: true,
        },
      ],
      meta: {
        total: 1,
        page: 1,
        pageSize: 25,
        totalPages: 1,
        hasNext: false,
        hasPrev: false,
      },
    });
  })
);

beforeAll(() => server.listen());
afterEach(() => {
  capturedJobUrls.length = 0;
  server.resetHandlers();
});
afterAll(() => server.close());

/**
 * @summary Creates an isolated Redux store for Country filter integration tests
 * @tags Test Helper, Redux, Frontend
 */
function createTestStore() {
  return configureStore({
    reducer: {
      [jobsApi.reducerPath]: jobsApi.reducer,
      filters: filterReducer,
      theme: themeReducer,
    },
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware().concat(jobsApi.middleware),
  });
}

/**
 * @summary Renders BrowsePage with Redux store and MemoryRouter at the given route
 * @tags Test Helper, Router, Frontend
 */
function renderBrowseAt(initialEntry = '/', store = createTestStore()) {
  const result = render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <BrowsePage />
      </MemoryRouter>
    </Provider>
  );
  return { ...result, store };
}

describe('P1-T21 & L6: Country options from facets with Intl.DisplayNames and unknownCountry', () => {
  describe('formatCountryOption', () => {
    it('formats ISO-2 code using Intl.DisplayNames', () => {
      expect(formatCountryOption('US')).toBe('United States');
      expect(formatCountryOption('GB')).toBe('United Kingdom');
      expect(formatCountryOption('JP')).toBe('Japan');
      expect(formatCountryOption('FR')).toBe('France');
    });

    it('falls back to raw value for malformed region codes without crashing', () => {
      expect(formatCountryOption('United States')).toBe('United States');
      expect(formatCountryOption('Somewhere Invalid')).toBe('Somewhere Invalid');
      expect(formatCountryOption('')).toBe('');
    });
  });

  describe('BrowsePage Country Filter Integration with MSW', () => {
    it('renders facet options formatted with display names and dispatches country selection', async () => {
      const store = createTestStore();
      const user = userEvent.setup();

      // Pre-fetch facets so the cache is immediately ready for BrowsePage
      await store.dispatch(jobsApi.endpoints.getFacets.initiate());
      renderBrowseAt('/', store);

      // Open the country select via its combobox role
      const countryCombobox = await screen.findByRole('combobox', { name: /Country/i });
      await user.click(countryCombobox);

      // Verify that 'Japan' (formatted from 'JP') and 'United States' (formatted from 'US') render
      const japanOption = await screen.findByRole('option', { name: 'Japan' });
      expect(japanOption).toBeInTheDocument();
      expect(await screen.findByRole('option', { name: 'United States' })).toBeInTheDocument();

      // Verify that unnormalized 'Somewhere Invalid' renders without crashing
      expect(await screen.findByRole('option', { name: 'Somewhere Invalid' })).toBeInTheDocument();

      // Select Japan
      await user.click(japanOption);

      // Verify Redux state updated to 'JP'
      await waitFor(() => {
        expect(store.getState().filters.country).toBe('JP');
      });
    });

    it('renders "Country not identified: 7,544" on desktop and is non-selectable via click or keyboard', async () => {
      const store = createTestStore();
      const user = userEvent.setup({ pointerEventsCheck: 0 });

      await store.dispatch(jobsApi.endpoints.getFacets.initiate());
      renderBrowseAt('/', store);

      await waitFor(() => expect(capturedJobUrls.length).toBeGreaterThanOrEqual(1));
      const initialRequestCount = capturedJobUrls.length;

      const countryCombobox = await screen.findByRole('combobox', { name: /Country/i });
      await user.click(countryCombobox);

      const unknownOption = await screen.findByRole('option', {
        name: /Country not identified: 7,544/,
      });
      expect(unknownOption).toBeInTheDocument();
      expect(unknownOption).toHaveAttribute('aria-disabled', 'true');
      expect(unknownOption).toHaveTextContent('These jobs appear under All Countries only.');
      expect(unknownOption).toHaveAttribute('title', 'These jobs appear under All Countries only.');

      // Attempting to click the disabled entry must not set filters.country or fire a new jobs request
      await user.click(unknownOption);
      fireEvent.click(unknownOption);
      expect(store.getState().filters.country).toBe('');
      expect(capturedJobUrls).toHaveLength(initialRequestCount);

      // Keyboard navigation: moving past the last selectable option skips the disabled entry
      const lastCountry = await screen.findByRole('option', { name: 'Somewhere Invalid' });
      lastCountry.focus();
      await user.keyboard('{ArrowDown}{Enter}');
      expect(store.getState().filters.country).not.toBe('__unknown_country__');
    });

    it('renders "Country not identified: 7,544" inside the mobile filter drawer and keeps it non-selectable', async () => {
      const originalMatchMedia = window.matchMedia;
      window.matchMedia = vi.fn().mockImplementation((query: string) => ({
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
        const store = createTestStore();
        const user = userEvent.setup({ pointerEventsCheck: 0 });

        await store.dispatch(jobsApi.endpoints.getFacets.initiate());
        renderBrowseAt('/', store);

        const drawerButton = await screen.findByRole('button', { name: /open filter options/i });
        await user.click(drawerButton);

        const mobileCombobox = await screen.findByRole('combobox', { name: /Country/i });
        await user.click(mobileCombobox);

        const listbox = await screen.findByRole('listbox');
        const unknownOption = within(listbox).getByRole('option', {
          name: /Country not identified: 7,544/,
        });
        expect(unknownOption).toHaveAttribute('aria-disabled', 'true');
        expect(unknownOption).toHaveTextContent('These jobs appear under All Countries only.');

        await user.click(unknownOption);
        fireEvent.click(unknownOption);
        expect(store.getState().filters.country).toBe('');
      } finally {
        window.matchMedia = originalMatchMedia;
      }
    });

    it('hides the unknown-country entry when unknownCountry is 0', async () => {
      server.use(
        http.get('*/v1/facets', () => HttpResponse.json(buildFacetsPayload({ unknownCountry: 0 })))
      );

      const store = createTestStore();
      const user = userEvent.setup();
      await store.dispatch(jobsApi.endpoints.getFacets.initiate());
      renderBrowseAt('/', store);

      const countryCombobox = await screen.findByRole('combobox', { name: /Country/i });
      await user.click(countryCombobox);

      expect(await screen.findByRole('option', { name: 'Japan' })).toBeInTheDocument();
      expect(screen.queryByRole('option', { name: /Country not identified/ })).not.toBeInTheDocument();
    });

    it('hides the unknown-country entry when the unknownCountry key is omitted (older API)', async () => {
      server.use(
        http.get('*/v1/facets', () => HttpResponse.json(buildFacetsPayload({ unknownCountry: null })))
      );

      const store = createTestStore();
      const user = userEvent.setup();
      await store.dispatch(jobsApi.endpoints.getFacets.initiate());
      renderBrowseAt('/', store);

      const countryCombobox = await screen.findByRole('combobox', { name: /Country/i });
      await user.click(countryCombobox);

      expect(await screen.findByRole('option', { name: 'Japan' })).toBeInTheDocument();
      expect(screen.queryByRole('option', { name: /Country not identified/ })).not.toBeInTheDocument();
    });

    it('keeps United States selectable and preserves ?country=US URL parameter requests', async () => {
      const store = createTestStore();
      const user = userEvent.setup();

      await store.dispatch(jobsApi.endpoints.getFacets.initiate());
      renderBrowseAt('/', store);

      const countryCombobox = await screen.findByRole('combobox', { name: /Country/i });
      await user.click(countryCombobox);

      const usOption = await screen.findByRole('option', { name: 'United States' });
      await user.click(usOption);

      await waitFor(() => {
        expect(store.getState().filters.country).toBe('US');
        expect(capturedJobUrls[capturedJobUrls.length - 1]?.searchParams.get('country')).toBe('US');
      });

      // Also verify deep link /?country=US immediately queries /v1/jobs?country=US
      capturedJobUrls.length = 0;
      const deepLinkStore = createTestStore();
      await deepLinkStore.dispatch(jobsApi.endpoints.getFacets.initiate());
      renderBrowseAt('/?country=US', deepLinkStore);

      await waitFor(() => {
        expect(deepLinkStore.getState().filters.country).toBe('US');
        expect(capturedJobUrls.some((u) => u.searchParams.get('country') === 'US')).toBe(true);
      });
    });
  });
});
