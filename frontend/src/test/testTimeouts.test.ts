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

  it('each test may run at least 20 s (default 5 s times out under CPU load)', () => {
    // vitest exposes the resolved config on the worker state
    const state = (globalThis as unknown as { __vitest_worker__?: { config?: { testTimeout?: number } } }).__vitest_worker__;
    expect(state?.config?.testTimeout ?? 0).toBeGreaterThanOrEqual(20000);
  });
});
