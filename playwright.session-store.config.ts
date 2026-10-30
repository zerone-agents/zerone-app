import { defineConfig } from '@playwright/test';

// Deliberately does not reuse the developer's server, database or browser profile.
export default defineConfig({
  testDir: './src/__tests__/e2e',
  testMatch: 'session-store.spec.ts',
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 90000,
  reporter: 'list',
});
