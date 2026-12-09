import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }),
});

// waitFor/findBy default to 1 s, which times out under CPU load (flaky searchBox, companyJobsTab, countryFacets
// tests in scripts/check-all.sh). 4 s keeps them stable; guarded by testTimeouts.test.ts.
configure({ asyncUtilTimeout: 4000 });

afterEach(() => {
  cleanup();
});
