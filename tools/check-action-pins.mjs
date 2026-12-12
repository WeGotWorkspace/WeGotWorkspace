#!/usr/bin/env node
/**
 * GitHub Actions pin guard.
 *
 * Every external action in .github/workflows/*.yml and
 * .github/review-loop/<name>/action.yml must be pinned to a full commit SHA,
 * with the release as a trailing comment:
 *
 *   uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
 *
 * A tag or branch can be moved by whoever controls the action's repository.
 * A commit SHA cannot. Dependabot (github-actions entry) bumps the SHA and
 * the comment together.
 *
 * Exempt:
 * - local actions and workflows (`./...`) and `docker://` images;
 * - this repository's own reusable workflows (WeGotWorkspace/WeGotWorkspace),
 *   which run code we review here anyway.
 *
 * Usage: check-action-pins.mjs [repo-root]
 * Exits 0 when every external `uses:` is pinned, 1 otherwise.
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const defaultRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

const OWN_PREFIXES = ["WeGotWorkspace/WeGotWorkspace/"];

// Temporary: the Chromatic job leaves with #2845. Drop this entry when it lands.
const PENDING_REMOVAL = ["chromaui/action@"];

/**
 * Check one file's text. Returns a list of "line: message" strings.
 */
export function checkActionPins(text) {
  const errors = [];
  const lines = text.split("\n");
  lines.forEach((line, index) => {
    const match = line.match(
      /^\s*-?\s*uses:\s*["']?([^\s"'#]+)["']?\s*(#.*)?$/,
    );
    if (!match) return;
    const [, ref, comment] = match;
    if (ref.startsWith("./") || ref.startsWith("docker://")) return;
    if (OWN_PREFIXES.some((prefix) => ref.startsWith(prefix))) return;
    if (PENDING_REMOVAL.some((prefix) => ref.startsWith(prefix))) return;
    const at = ref.lastIndexOf("@");
    const version = at === -1 ? "" : ref.slice(at + 1);
    if (!/^[0-9a-f]{40}$/.test(version)) {
      errors.push(`${index + 1}: ${ref} is not pinned to a full commit SHA`);
      return;
    }
    if (!comment || !/^#\s*\S/.test(comment)) {
      errors.push(
        `${index + 1}: ${ref} needs a trailing "# <version>" comment`,
      );
    }
  });
  return errors;
}

/** Workflow and composite-action files under .github. */
export function actionFiles(root) {
  const files = [];
  const workflows = path.join(root, ".github/workflows");
  for (const name of readdirSync(workflows)) {
    if (/\.ya?ml$/.test(name)) files.push(path.join(workflows, name));
  }
  const loop = path.join(root, ".github/review-loop");
  if (existsSync(loop)) {
    for (const entry of readdirSync(loop, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      for (const name of ["action.yml", "action.yaml"]) {
        const file = path.join(loop, entry.name, name);
        if (existsSync(file)) files.push(file);
      }
    }
  }
  return files.sort();
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.argv[2] || defaultRoot;
  const failures = [];
  for (const file of actionFiles(root)) {
    for (const error of checkActionPins(readFileSync(file, "utf8"))) {
      failures.push(`${path.relative(root, file)}:${error}`);
    }
  }
  if (failures.length > 0) {
    console.error("GitHub Actions pin check failed:\n");
    for (const failure of failures) console.error(`  ${failure}`);
    console.error(
      "\nPin external actions to a full commit SHA with the version as a comment," +
        "\nfor example: uses: actions/checkout@<40-hex sha> # v7.0.1" +
        "\nResolve the tag with: gh api repos/<owner>/<repo>/git/ref/tags/<tag>" +
        " (dereference annotated tags via git/tags/<sha>).",
    );
    process.exit(1);
  }
  console.log("GitHub Actions are pinned to commit SHAs");
}
