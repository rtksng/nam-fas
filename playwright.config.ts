import { defineConfig, devices } from "@playwright/test";

import { e2eServerEnv, E2E_PORT } from "./tests/e2e/support/env";

/**
 * End-to-end tests run against a production build (`next build` + `next start`) on port 3100,
 * using the isolated E2E database (E2E_DATABASE_URL). Global setup migrates and resets that database
 * and creates a test administrator with generated credentials.
 */
export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "**/*.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  globalSetup: "./tests/e2e/support/global-setup.ts",
  use: {
    baseURL: `http://localhost:${E2E_PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    locale: "en-IN",
    timezoneId: "Asia/Kolkata",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: process.env.E2E_SKIP_BUILD
      ? `pnpm exec next start -p ${E2E_PORT}`
      : `pnpm build && pnpm exec next start -p ${E2E_PORT}`,
    url: `http://localhost:${E2E_PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 600_000,
    env: e2eServerEnv(),
    stdout: "ignore",
    stderr: "pipe",
  },
});
