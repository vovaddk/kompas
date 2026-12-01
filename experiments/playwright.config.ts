import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: { ...devices['Desktop Chrome'], locale: 'uk-UA', trace: 'retain-on-failure' },
  projects: [
    { name: 'e2e', testDir: './e2e', testMatch: /.*\.e2e\.ts/ },
    { name: 'axe', testDir: './e2e', testMatch: /.*\.axe\.ts/ },
  ],
});
