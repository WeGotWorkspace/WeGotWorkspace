import { defineConfig } from "@playwright/test";
import liveConfig from "./playwright.live.config.mjs";

/**
 * Mail against the dev Dovecot container (#401). Opt-in: set WGW_E2E_MAIL=1 and run the API
 * with WGW_IMIP_ALLOW_PRIVATE_HOSTS=true. One worker, because the specs share two mailboxes.
 */
export default defineConfig({
  ...liveConfig,
  testMatch: /mail-live\.spec\.ts$/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 240_000,
  expect: { timeout: 30_000 },
  use: { ...liveConfig.use, actionTimeout: 30_000 },
  webServer: process.env.WGW_APPS_E2E_NO_SERVER ? undefined : liveConfig.webServer,
});
