// Local-only (not committed): live tier on this worktree's own ports.
import base from "./playwright.live.config.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(packageRoot, "..", "..");

export default {
  ...base,
  reporter: "list",
  testMatch: /drive-inbound-big\.local\.spec\.ts/,
  timeout: 300_000,
  use: { ...base.use, baseURL: "http://127.0.0.1:5261" },
  webServer: [
    {
      command: `bash -c "cd ${repoRoot} && tools/with-root-env.sh -- php packages/api/artisan wgw:schema-migrate && cd apps/wegotworkspace && exec env -u SABRE_BUILD_DIR WGW_DISABLE_LOGIN_THROTTLE=1 PHP_CLI_SERVER_WORKERS=8 php -d display_errors=0 -d post_max_size=32M -d upload_max_filesize=32M -S 127.0.0.1:9261 -t . index.php"`,
      url: "http://127.0.0.1:9261/api/v1/health",
      reuseExistingServer: true,
      timeout: 120_000,
    },
    {
      command: `bash -c "cd ${repoRoot} && tools/with-root-env.sh run 'export VITE_WGW_USE_LIVE_API=1 VITE_WGW_API_BASE_URL=/api/v1 WGW_PROXY_TARGET=http://127.0.0.1:9261 && cd packages/apps && pnpm exec vite dev --port 5261 --strictPort'"`,
      url: "http://127.0.0.1:5261",
      reuseExistingServer: true,
      timeout: 120_000,
    },
  ],
};
