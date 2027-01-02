import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { apiTestsNeeded, apiTestsNeededForPaths } from "./api-scope.mjs";

const never = () => {
  throw new Error("no diff expected");
};

describe("apiTestsNeededForPaths", () => {
  it("an API change needs the API tests", () => {
    assert.equal(
      apiTestsNeededForPaths(["packages/api/app/Services/Drive/Drive.php"]),
      true,
    );
  });

  it("files the API gate reads need them too", () => {
    for (const file of [
      ".github/workflows/ci.yml",
      "package.json",
      "compose.dev.yml",
      "docker/dovecot/Dockerfile",
      "packages/openapi-types/generated/schema.ts",
      "tools/file-size-baseline.tsv",
      "tools/cli-names/lint.mjs",
      "apps/wegotworkspace/.htaccess",
      "apps/wegotworkspace/example.htaccess",
      "INSTALL.md",
      "docker/php/uploads.ini",
      "docs/architecture/jmap-push.md",
      "packages/apps/src/lib/pwa-icon-cache-version.json",
      "packages/apps/src/lib/jmap-client/contacts/JmapContactsClient.ts",
      "packages/apps/scripts/sync-runtime-app-builds.mjs",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
    ]) {
      assert.equal(apiTestsNeededForPaths([file]), true, file);
    }
  });

  it("apps, docs and JS tooling do not", () => {
    assert.equal(
      apiTestsNeededForPaths([
        "packages/apps/src/lib/api/client.ts",
        "packages/apps/package.json",
        "docs/install.md",
        ".agents/skills/testing/SKILL.md",
        ".github/workflows/nightly-live-e2e.yml",
        "tools/perf/budget.mjs",
        "tools/bundle-size-baseline.json",
      ]),
      false,
    );
  });

  it("a folder entry does not match a sibling with the same prefix", () => {
    assert.equal(apiTestsNeededForPaths(["packages/api-docs/x.md"]), false);
    assert.equal(apiTestsNeededForPaths(["tools/cli-names-old.mjs"]), false);
  });
});

describe("apiTestsNeeded", () => {
  it("a push to main and the merge queue always run them", () => {
    for (const event of ["push", "merge_group"]) {
      assert.equal(
        apiTestsNeeded({ event, labels: [], changedPaths: never }),
        true,
        event,
      );
    }
  });

  it("run-full-ci runs them on any pull request", () => {
    assert.equal(
      apiTestsNeeded({
        event: "pull_request",
        labels: ["run-full-ci"],
        changedPaths: never,
      }),
      true,
    );
  });

  it("a pull request follows its diff", () => {
    const pr = (paths) =>
      apiTestsNeeded({
        event: "pull_request",
        labels: ["ready-for-human"],
        changedPaths: () => paths,
      });
    assert.equal(pr(["packages/apps/src/ui/button.tsx"]), false);
    assert.equal(pr(["packages/api/routes/api.php"]), true);
  });
});
