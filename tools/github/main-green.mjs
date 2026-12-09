#!/usr/bin/env node
// Exits 0 when every workflow run on a commit has finished green, 1 when one
// failed or is still running, 2 on a usage error. Used by
// tools/release-wegotworkspace.sh, so a release never ships from a red main.
//
//   node tools/github/main-green.mjs <sha>
//
// Skipped runs pass: the review loop and path filters skip runs on purpose.
// Only the newest run of each workflow counts, so a green rerun clears an
// earlier failure. Runs started by another workflow (event workflow_run: the
// review loop, the security signal) are ignored; GitHub records them on the
// default branch's HEAD, but they report on pull requests, not on the commit.
// A commit with no Security or CI run is not checked yet and fails. Runs are
// keyed by workflowName: `name` is the run title, the commit subject here.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REQUIRED = ["Security", "CI"];
export const LIMIT = 100;
const GOOD = new Set(["success", "skipped", "neutral"]);

/**
 * @param {Array<{ workflowName: string, event?: string, status: string, conclusion: string | null, createdAt: string }>} runs
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function verdict(runs) {
  const latest = new Map();
  for (const run of runs) {
    if (run.event === "workflow_run") continue;
    const seen = latest.get(run.workflowName);
    if (!seen || run.createdAt > seen.createdAt)
      latest.set(run.workflowName, run);
  }
  const problems = REQUIRED.filter((name) => !latest.has(name)).map(
    (name) => `${name}: no run for this commit`,
  );
  for (const run of latest.values()) {
    if (run.status !== "completed")
      problems.push(`${run.workflowName}: still ${run.status}`);
    else if (!GOOD.has(run.conclusion ?? ""))
      problems.push(`${run.workflowName}: ${run.conclusion}`);
  }
  return { ok: problems.length === 0, problems };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const sha = process.argv[2];
  if (!/^[0-9a-f]{40}$/.test(sha ?? "")) {
    console.error("usage: main-green.mjs <40-character commit sha>");
    process.exit(2);
  }
  const out = execFileSync(
    "gh",
    [
      "run",
      "list",
      "--commit",
      sha,
      "--limit",
      String(LIMIT),
      "--json",
      "workflowName,event,status,conclusion,createdAt",
    ],
    { encoding: "utf8" },
  );
  const runs = JSON.parse(out);
  if (runs.length >= LIMIT) {
    console.error(
      `main is not checked on ${sha.slice(0, 8)}: ${runs.length} runs listed, the list may be incomplete.`,
    );
    process.exit(1);
  }
  const { ok, problems } = verdict(runs);
  if (ok) console.log(`main is green on ${sha.slice(0, 8)}`);
  else {
    console.error(`main is not green on ${sha.slice(0, 8)}:`);
    for (const problem of problems) console.error(`  - ${problem}`);
  }
  process.exit(ok ? 0 : 1);
}
