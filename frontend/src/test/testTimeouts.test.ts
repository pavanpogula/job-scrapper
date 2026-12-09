/**
 * @file testTimeouts.test.ts
 * @summary Guards the shared test timeouts: Testing Library async waits and the per-test limit are long enough that
 *          the MUI + MSW suites do not time out when the machine is busy (e.g. under scripts/check-all.sh)
 * @tags tests, flakiness, setup
 */
import { getConfig } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

describe('shared test timeouts', () => {
  it('Testing Library waitFor/findBy wait at least 4 s (default 1 s times out under CPU load)', () => {
    expect(getConfig().asyncUtilTimeout).toBeGreaterThanOrEqual(4000);
  });

  it('each test and hook may run at least 20 s (default 5 s times out under CPU load)', () => {
    // __vitest_worker__ is Vitest's internal worker state (not public API; checked on Vitest 5.0.5). If an upgrade
    // renames it, this test fails loudly (values read as 0) rather than passing wrongly.
    const state = (
      globalThis as unknown as { __vitest_worker__?: { config?: { testTimeout?: number; hookTimeout?: number } } }
    ).__vitest_worker__;
    expect(state?.config?.testTimeout ?? 0).toBeGreaterThanOrEqual(20000);
    expect(state?.config?.hookTimeout ?? 0).toBeGreaterThanOrEqual(20000);
  });
});
