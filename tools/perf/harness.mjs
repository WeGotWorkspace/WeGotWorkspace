/**
 * Helpers both runners share (#3276), without side effects on import.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** Clear the API request budget of the seeded users between page runs (local checkout only). */
export function resetBudget() {
  try {
    execFileSync("php", ["artisan", "wgw:e2e-reset-api-budget", "admin", "member"], {
      cwd: path.join(repoRoot, "packages/api"),
      stdio: "ignore",
    });
  } catch {
    // Not a local checkout (or no PHP): the runners still work, they may hit the API budget.
  }
}

/**
 * Browser launch options: PERF_CHROME when set (a local Chromium), otherwise the full Chromium
 * build of the repo's pinned Playwright in new headless mode (channel "chromium", not the
 * headless shell), the build the Lighthouse floors are measured on.
 */
export function chromeOptions(env = process.env) {
  return env.PERF_CHROME ? { executablePath: env.PERF_CHROME } : { channel: "chromium" };
}
