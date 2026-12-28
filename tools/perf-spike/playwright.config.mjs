// Perf spike runner (measurement only). Expects the API on :9080 and `vite preview`
// of the production build on :4173 to be running already (see README.md).
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: /.*\.spec\.ts$/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30 * 60_000,
  reporter: "list",
  use: {
    baseURL: process.env.WGW_APPS_E2E_BASE_URL ?? "http://127.0.0.1:4173",
    trace: "off",
    actionTimeout: 15_000,
    launchOptions: {
      executablePath: process.env.SPIKE_CHROME ?? "/opt/pw-browsers/chromium",
      args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
    },
  },
});
