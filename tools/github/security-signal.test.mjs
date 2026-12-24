import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { hasSummary } from "./issue-summary.mjs";
import {
  FAIL_MARKER,
  ISSUE_ASSIGNEE,
  ISSUE_TITLE,
  PASS_MARKER,
  decideAction,
  failureComment,
  issueBody,
  lastSignalComment,
  passComment,
  pickOpenIssue,
} from "./security-signal.mjs";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const workflow = readFileSync(
  path.join(repoRoot, ".github/workflows/security-signal.yml"),
  "utf8",
);
const input = {
  sha: "abc",
  runUrl: "https://github.com/o/r/actions/runs/1",
  jobs: ["SCA (Trivy)"],
};

test("a failed run opens the issue, or comments while one is open", () => {
  assert.equal(
    decideAction({ conclusion: "failure", openIssue: null }),
    "create",
  );
  assert.equal(
    decideAction({ conclusion: "timed_out", openIssue: null }),
    "create",
  );
  assert.equal(
    decideAction({ conclusion: "failure", openIssue: 7 }),
    "comment-failure",
  );
});

test("a pass is reported once, and only when an issue is open", () => {
  assert.equal(
    decideAction({ conclusion: "success", openIssue: null }),
    "none",
  );
  assert.equal(
    decideAction({
      conclusion: "success",
      openIssue: 7,
      lastCommentBody: FAIL_MARKER,
    }),
    "comment-pass",
  );
  assert.equal(
    decideAction({
      conclusion: "success",
      openIssue: 7,
      lastCommentBody: PASS_MARKER,
    }),
    "none",
  );
});

test("a cancelled or skipped run says nothing", () => {
  assert.equal(decideAction({ conclusion: "cancelled", openIssue: 7 }), "none");
  assert.equal(
    decideAction({ conclusion: "skipped", openIssue: null }),
    "none",
  );
});

test("a run older than the newest Security run on main says nothing", () => {
  assert.equal(
    decideAction({
      conclusion: "success",
      openIssue: 7,
      lastCommentBody: FAIL_MARKER,
      isNewest: false,
    }),
    "none",
  );
  assert.equal(
    decideAction({ conclusion: "failure", openIssue: 7, isNewest: false }),
    "none",
  );
  assert.equal(
    decideAction({ conclusion: "failure", openIssue: null, isNewest: false }),
    "none",
  );
});

test("the issue body passes the Summary check and names the failed job", () => {
  assert.ok(hasSummary(issueBody(input)));
  assert.match(issueBody(input), /SCA \(Trivy\)/);
  assert.match(failureComment(input), /SCA \(Trivy\)/);
  assert.match(passComment(input), new RegExp(PASS_MARKER));
});

test("only the exact title and the latest marked comment count", () => {
  assert.equal(
    pickOpenIssue([
      { number: 9, title: ISSUE_TITLE },
      { number: 4, title: ISSUE_TITLE },
      { number: 2, title: "other" },
    ]),
    4,
  );
  assert.equal(pickOpenIssue([{ number: 2, title: "other" }]), null);
  assert.equal(
    lastSignalComment([FAIL_MARKER, "thanks", PASS_MARKER, "reply"]),
    PASS_MARKER,
  );
});

test("the workflow reacts to Security on main only, with the least permissions", () => {
  assert.match(workflow, /workflows: \[Security\]/);
  assert.match(workflow, /head_branch == 'main'/);
  assert.match(workflow, /issues: write/);
  assert.doesNotMatch(workflow, /contents: write/);
});

test("the issue is assigned to a code owner, so GitHub always notifies them", () => {
  const owners = readFileSync(
    path.join(repoRoot, ".github/CODEOWNERS"),
    "utf8",
  );
  assert.ok(owners.includes(`@${ISSUE_ASSIGNEE}`));
});
