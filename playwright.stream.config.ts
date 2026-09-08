import { defineConfig } from '@playwright/test';

/** Isolated renderer fixtures: no application server, accounts, or user database. */
export default defineConfig({
  testDir: './src/__tests__/e2e',
  testMatch: ['message-window.spec.ts', 'message-list-window.spec.ts'],
  workers: 1,
  reporter: 'list',
  use: { headless: true },
});
