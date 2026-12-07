import { defineConfig } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.dirname(fileURLToPath(import.meta.url));
export default defineConfig({
  testDir: "./e2e",
  testMatch: /zz-vcf-import-repro\.spec\.ts/,
  globalSetup: "./e2e/global-setup-live.mjs",
  workers: 1, retries: 0, reporter: "list", timeout: 1_900_000,
  use: { baseURL: "http://127.0.0.1:5188", storageState: path.join(root, "e2e", ".auth", "admin.json") },
});
