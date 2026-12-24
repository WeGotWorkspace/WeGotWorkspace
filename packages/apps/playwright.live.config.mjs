import { defineConfig } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { liveTierSpecPattern } from "./e2e/live-tier.mjs";

const packageRoot = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(packageRoot, "..", "..");
const baseURL = process.env.WGW_APPS_E2E_BASE_URL ?? "http://127.0.0.1:5173";
const authFile = path.join(packageRoot, "e2e", ".auth", "admin.json");

export default defineConfig({
  testDir: "./e2e",
  testMatch: liveTierSpecPattern,
  globalSetup: "./e2e/global-setup-live.mjs",
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // The nightly job runs the live tier in shards with a 60-minute timeout. A
  // shard that runs long ends here with a report instead of being cancelled.
  globalTimeout: process.env.CI ? 50 * 60_000 : 0,
  timeout: 90_000,
  expect: { timeout: 20_000 },
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL,
    storageState: authFile,
    ignoreHTTPSErrors: process.env.WGW_APPS_E2E_IGNORE_HTTPS === "1",
    trace: "on-first-retry",
    launchOptions: {
      args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
    },
  },
  webServer: process.env.WGW_APPS_E2E_NO_SERVER
    ? undefined
    : [
        {
          command: "env WGW_DISABLE_LOGIN_THROTTLE=1 bash scripts/dev-php-server.sh",
          url: "http://127.0.0.1:9080/api/v1/health",
          reuseExistingServer: !process.env.CI,
          timeout: 120_000,
          cwd: path.join(packageRoot, "..", "api"),
        },
        {
          // Non-login shell so CI keeps setup-node and setup-php on PATH.
          // `dev:app` is an @wgw/apps script; the repo root package has none.
          command: `bash -c "cd ${repoRoot} && php packages/api/artisan wgw:dev-install && env VITE_WGW_USE_LIVE_API=1 VITE_WGW_API_BASE_URL=/api/v1 WGW_PROXY_TARGET=http://127.0.0.1:9080 pnpm --filter @wgw/apps run dev:app"`,
          url: baseURL,
          reuseExistingServer: !process.env.CI,
          timeout: 120_000,
          cwd: packageRoot,
        },
      ],
});
