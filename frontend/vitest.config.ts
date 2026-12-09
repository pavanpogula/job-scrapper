/// <reference types="vitest" />
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  define: {
    'import.meta.env.VITE_API_BASE_URL': JSON.stringify('http://localhost:3000'),
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    // The MUI + MSW suites need more than the 5 s default when the machine is busy (scripts/check-all.sh runs the
    // backend suite first); a real failure still fails, only later. Guarded by src/test/testTimeouts.test.ts.
    testTimeout: 20000,
    hookTimeout: 20000,
    exclude: ['**/node_modules/**', '**/e2e/**', '**/dist/**'],
  },
});
