/**
 * Playwright config for the pi-web e2e suite (S06-A-T01 / AWI-007).
 *
 * The suite drives a REAL pi-web instance (spawned by the spec itself on an
 * independent port with a mock model) — see ./pi-web-e2e.pw.ts.
 *
 * Browser resolution (this environment ships no playwright-downloaded browser
 * for the pinned playwright version):
 *   1. `PI_WEB_E2E_BROWSER` env var — explicit executable path;
 *   2. newest cached chromium headless shell under ~/.cache/ms-playwright
 *      (chromium_headless_shell-<rev>/chrome-headless-shell-linux64/...);
 *   3. fallback: channel "chrome" (system Google Chrome).
 * Headless + --no-sandbox: the suite must run in restricted/headless CI-style
 * environments.
 */
import { defineConfig } from "playwright/test";
import { resolveBrowserTarget } from "./helpers";

export default defineConfig({
  testDir: "./",
  // `.pw.ts` (not `*.spec.ts`/`*.test.ts`) keeps vitest from collecting this
  // suite — the file lives under test/e2e/ which vitest's `e2e` filter would
  // otherwise match by path.
  testMatch: /pi-web-e2e\.pw\.ts$/,
  timeout: 300_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  outputDir: "../../../test-results/playwright",
  use: {
    headless: true,
    launchOptions: {
      ...resolveBrowserTarget(),
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    },
    viewport: { width: 1280, height: 900 },
    actionTimeout: 25_000,
  },
});
