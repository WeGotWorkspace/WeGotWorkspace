#!/usr/bin/env node
/**
 * Whether a change needs the API tests (the api-quality job, and the api part
 * of `pnpm run ci:local`). Prints `api_tests=<bool>` for $GITHUB_OUTPUT.
 *
 * - push (main) and merge_group: always. The full suite guards main.
 * - pull requests labeled run-full-ci: always.
 * - any other pull request: only when it changes a file the API tests or
 *   checks read (API_TEST_INPUTS). A pull request that changes only the apps,
 *   docs or JS tooling skips them; the merge queue still runs them.
 *
 * Usage:
 *   EVENT=… LABELS='["…"]' BASE_SHA=… HEAD_SHA=… node tools/api-scope.mjs
 *   node tools/api-scope.mjs --local   # this branch against origin/main
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gitChangedPaths } from "./coverage-scope.mjs";

/**
 * Paths whose change needs the API tests. A trailing slash is a folder.
 * Root package.json holds the ci:quality:api script; the file-size ratchet
 * and the CLI-name lint run in the API gate; compose.dev.yml and
 * docker/dovecot/ build the IMAP test server. The rest are files outside
 * packages/api that the API tests read (deploy layout, .htaccess and ini
 * parity, docs, the yjs the lockfile pins, app sources a test parses).
 */
export const API_TEST_INPUTS = [
  "packages/api/",
  "packages/openapi-types/",
  ".github/workflows/ci.yml",
  "package.json",
  "compose.dev.yml",
  "docker/dovecot/",
  "docker/php/",
  "apps/wegotworkspace/",
  "INSTALL.md",
  "docs/architecture/jmap-push.md",
  "packages/apps/src/lib/pwa-icon-cache-version.json",
  "packages/apps/src/lib/jmap-client/contacts/JmapContactsClient.ts",
  "packages/apps/scripts/sync-runtime-app-builds.mjs",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tools/api-scope.mjs",
  "tools/coverage-scope.mjs",
  "tools/cli-names/",
  "tools/file-size-ratchet.mjs",
  "tools/file-size-baseline.tsv",
  "tools/install-api-test-yjs.sh",
  "tools/with-root-env.sh",
];

/**
 * @param {string[]} paths repository-relative changed paths
 * @returns {boolean}
 */
export function apiTestsNeededForPaths(paths) {
  return paths.some((file) =>
    API_TEST_INPUTS.some((input) =>
      input.endsWith("/") ? file.startsWith(input) : file === input,
    ),
  );
}

/**
 * @param {{ event: string, labels: string[], changedPaths: () => string[] }} input
 * @returns {boolean}
 */
export function apiTestsNeeded({ event, labels, changedPaths }) {
  if (event !== "pull_request") return true;
  if (labels.includes("run-full-ci")) return true;
  return apiTestsNeededForPaths(changedPaths());
}

function localChangedPaths() {
  const base = execFileSync("git", ["merge-base", "origin/main", "HEAD"], {
    encoding: "utf8",
  }).trim();
  return gitChangedPaths(base, "HEAD");
}

function main() {
  let needed;
  if (process.argv.includes("--local")) {
    needed = apiTestsNeededForPaths(localChangedPaths());
  } else {
    const labels = JSON.parse(process.env.LABELS || "[]");
    needed = apiTestsNeeded({
      event: process.env.EVENT ?? "",
      labels: Array.isArray(labels) ? labels : [],
      changedPaths: () =>
        gitChangedPaths(process.env.BASE_SHA, process.env.HEAD_SHA),
    });
  }
  process.stdout.write(`api_tests=${needed}\n`);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
