#!/usr/bin/env node
// Reports a failed Security workflow on main on one GitHub issue, so a new
// advisory that turns main red is noticed the day it appears. Used by
// .github/workflows/security-signal.yml, which runs after every Security run
// on a push to main and after the nightly scheduled run.
//
// Advisories are published after code is merged, so main can go red with no
// code change (unzipper, 2026-12-07). The merge queue stays green; this is
// the only place the failure surfaces.
//
//   node tools/github/security-signal.mjs <run-id> <conclusion> [--dry-run] [--open-issue <n|none>]
//
// It opens the issue titled ISSUE_TITLE on a failure, comments on it while
// main stays red, and comments once when a run passes again. It never closes
// the issue, never blocks a push and never changes an ignore list.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { issueNumberFromUrl } from "./main-quality-guard.mjs";

export const ISSUE_TITLE = "main fails the Security workflow";
export const ISSUE_LABELS = ["type:bug", "area:platform"];
// Assigned, not only watched: GitHub always notifies an assignee, also on the phone.
export const ISSUE_ASSIGNEE = "woutervroege";
export const FAIL_MARKER = "<!-- security-signal:fail -->";
export const PASS_MARKER = "<!-- security-signal:pass -->";

/** @param {{ sha: string, runUrl: string, jobs: string[] }} input */
function details({ sha, runUrl, jobs }) {
  const failed =
    jobs.length > 0
      ? jobs.map((job) => `- ${job}`).join("\n")
      : "- (see the run log)";
  return [
    `Commit: \`${sha}\` · [workflow run](${runUrl})`,
    "",
    "Failed jobs:",
    failed,
  ].join("\n");
}

/** @param {{ sha: string, runUrl: string, jobs: string[] }} input */
export function issueBody(input) {
  return [
    FAIL_MARKER,
    "## Summary",
    "",
    "**What:** The Security workflow fails on the main branch, usually because a new advisory was published for a dependency.",
    "**Who notices:** Nobody directly. The merge queue stays green, but a release from this commit would ship the vulnerable dependency.",
    "**If we wait:** Releases are blocked, and every new advisory goes unseen behind this one.",
    "",
    "## Details",
    "",
    details(input),
    "",
    "## What should happen instead?",
    "",
    "The Security workflow passes on `main`. Fix the dependency in a pull request. When an `overrides` entry in the root `package.json` pins the package, bump the override: Dependabot cannot. See the red-main section in `.agents/skills/git-workflow/pull-requests.md`.",
    "",
    "Opened by `.github/workflows/security-signal.yml`. It comments here on every later failed run, and once when a run passes again. Close this issue by hand once the fix is merged.",
  ].join("\n");
}

/** @param {{ sha: string, runUrl: string, jobs: string[] }} input */
export function failureComment(input) {
  return [
    FAIL_MARKER,
    "`main` still fails the Security workflow.",
    "",
    details(input),
  ].join("\n");
}

/** @param {{ sha: string, runUrl: string }} input */
export function passComment({ sha, runUrl }) {
  return [
    PASS_MARKER,
    "The Security workflow passes on `main` again.",
    "",
    `Commit: \`${sha}\` · [workflow run](${runUrl})`,
    "",
    "Close this issue once the fix is confirmed.",
  ].join("\n");
}

/**
 * A run that is not the newest Security run on main says nothing: workflow_run
 * completions arrive out of order, and an older result must not clear or
 * re-open the issue for a newer commit.
 * @param {{ conclusion: string, openIssue: number | null, lastCommentBody?: string | null, isNewest?: boolean }} input
 * @returns {"create" | "comment-failure" | "comment-pass" | "none"}
 */
export function decideAction({
  conclusion,
  openIssue,
  lastCommentBody = null,
  isNewest = true,
}) {
  if (!isNewest) return "none";
  if (conclusion === "failure" || conclusion === "timed_out")
    return openIssue === null ? "create" : "comment-failure";
  if (conclusion !== "success" || openIssue === null) return "none";
  return lastCommentBody?.includes(PASS_MARKER) ? "none" : "comment-pass";
}

/**
 * @param {Array<{ number: number, title: string }>} issues
 * @returns {number | null} the oldest open issue with exactly ISSUE_TITLE
 */
export function pickOpenIssue(issues) {
  const numbers = issues
    .filter((issue) => issue.title === ISSUE_TITLE)
    .map((issue) => issue.number);
  return numbers.length === 0 ? null : Math.min(...numbers);
}

/** @param {Array<string | null | undefined>} bodies comment bodies, oldest first */
export function lastSignalComment(bodies) {
  return (
    bodies.findLast(
      (body) => body?.includes(FAIL_MARKER) || body?.includes(PASS_MARKER),
    ) ?? null
  );
}

/** @param {string[]} args @param {string} [input] */
function gh(args, input) {
  return execFileSync("gh", args, {
    encoding: "utf8",
    input,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "inherit"],
  });
}

/** @param {string[]} argv */
function main(argv) {
  const [runId, conclusion, ...rest] = argv;
  if (!/^\d+$/.test(runId ?? "") || !conclusion) {
    throw new Error(
      "usage: security-signal.mjs <run-id> <conclusion> [--dry-run] [--open-issue <n|none>]",
    );
  }
  const dryRun = rest.includes("--dry-run");
  const flag = rest.indexOf("--open-issue");
  const forced =
    flag === -1
      ? undefined
      : rest[flag + 1] === "none"
        ? null
        : Number(rest[flag + 1]);

  const search = `in:title "${ISSUE_TITLE}"`;
  const openIssue =
    forced !== undefined
      ? forced
      : pickOpenIssue(
          JSON.parse(
            gh([
              "issue",
              "list",
              "--state",
              "open",
              "--search",
              search,
              "--limit",
              "100",
              "--json",
              "number,title",
            ]),
          ),
        );
  const lastCommentBody =
    openIssue !== null && forced === undefined && conclusion === "success"
      ? lastSignalComment(
          JSON.parse(
            gh(["issue", "view", String(openIssue), "--json", "comments"]),
          ).comments.map((c) => c.body),
        )
      : null;
  const newest =
    forced !== undefined
      ? runId
      : String(
          JSON.parse(
            gh([
              "run",
              "list",
              "--workflow",
              "Security",
              "--branch",
              "main",
              "--limit",
              "1",
              "--json",
              "databaseId",
            ]),
          )[0]?.databaseId ?? runId,
        );
  const action = decideAction({
    conclusion,
    openIssue,
    lastCommentBody,
    isNewest: newest === runId,
  });

  const repository =
    process.env.GITHUB_REPOSITORY ?? "WeGotWorkspace/WeGotWorkspace";
  const server = process.env.GITHUB_SERVER_URL ?? "https://github.com";
  const input = {
    sha: process.env.HEAD_SHA ?? "unknown",
    runUrl: `${server}/${repository}/actions/runs/${runId}`,
    jobs: [],
  };
  if (action === "create" || action === "comment-failure") {
    if (!dryRun) {
      const run = JSON.parse(gh(["run", "view", runId, "--json", "jobs"]));
      input.jobs = run.jobs
        .filter((job) => job.conclusion === "failure")
        .map((job) => job.name);
    }
  }
  const body =
    action === "create"
      ? issueBody(input)
      : action === "comment-failure"
        ? failureComment(input)
        : action === "comment-pass"
          ? passComment(input)
          : null;

  console.log(
    `security-signal: ${conclusion}; open issue: ${openIssue ?? "none"}; action: ${action}`,
  );
  if (dryRun) {
    if (body) console.log(`\n${body}`);
    return;
  }
  if (action === "create") {
    const labels = ISSUE_LABELS.flatMap((label) => ["--label", label]);
    const number = issueNumberFromUrl(
      gh(
        [
          "issue",
          "create",
          "--title",
          ISSUE_TITLE,
          ...labels,
          "--assignee",
          ISSUE_ASSIGNEE,
          "--body-file",
          "-",
        ],
        body,
      ),
    );
    console.log(`Opened #${number}`);
    try {
      gh([
        "api",
        "-X",
        "PATCH",
        `repos/{owner}/{repo}/issues/${number}`,
        "-f",
        "type=Bug",
        "--silent",
      ]);
    } catch {
      console.log(
        `::warning::Could not set the Bug issue type on #${number}; the type:bug label is set.`,
      );
    }
  } else if (action !== "none") {
    gh(["issue", "comment", String(openIssue), "--body-file", "-"], body);
    console.log(`Commented on #${openIssue}`);
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main(process.argv.slice(2));
