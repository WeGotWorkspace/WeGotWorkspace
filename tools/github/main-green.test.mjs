import assert from "node:assert/strict";
import test from "node:test";

import { verdict } from "./main-green.mjs";

const run = (
  workflowName,
  status,
  conclusion,
  createdAt = "2026-12-09T08:00:00Z",
  event = "push",
) => ({
  name: "feat: a commit subject",
  workflowName,
  event,
  status,
  conclusion,
  createdAt,
});
const green = [
  run("Security", "completed", "success"),
  run("CI", "completed", "success"),
];

test("all green passes, skipped runs included", () => {
  assert.deepEqual(
    verdict([...green, run("Edge build", "completed", "skipped")]),
    { ok: true, problems: [] },
  );
});

test("a failed run fails, naming it", () => {
  const { ok, problems } = verdict([
    run("Security", "completed", "failure"),
    run("CI", "completed", "success"),
  ]);
  assert.equal(ok, false);
  assert.deepEqual(problems, ["Security: failure"]);
});

test("a run still going fails", () => {
  assert.deepEqual(
    verdict([...green, run("CI MySQL (full)", "in_progress", null)]).problems,
    ["CI MySQL (full): still in_progress"],
  );
});

test("a green rerun clears an older failure", () => {
  const rerun = [
    run("Security", "completed", "failure", "2026-12-09T08:00:00Z"),
    run("Security", "completed", "success", "2026-12-09T09:00:00Z"),
    green[1],
  ];
  assert.equal(verdict(rerun).ok, true);
});

test("a commit without Security or CI is not checked yet", () => {
  assert.deepEqual(verdict([]).problems, [
    "Security: no run for this commit",
    "CI: no run for this commit",
  ]);
});

test("runs started by another workflow are ignored, in progress or failed", () => {
  const started = (status, conclusion) =>
    run("Security signal", status, conclusion, undefined, "workflow_run");
  assert.equal(verdict([...green, started("in_progress", null)]).ok, true);
  assert.equal(verdict([...green, started("completed", "failure")]).ok, true);
  assert.equal(
    verdict([
      ...green,
      run(
        "Review loop - CI feedback",
        "completed",
        "failure",
        undefined,
        "workflow_run",
      ),
    ]).ok,
    true,
  );
});

test("runs started by issues or pull_request_target are ignored", () => {
  assert.equal(
    verdict([
      ...green,
      run("Require issue summary", "in_progress", null, undefined, "issues"),
      run(
        "Review loop - cleanup",
        "completed",
        "failure",
        undefined,
        "pull_request_target",
      ),
    ]).ok,
    true,
  );
});

test("workflows are told apart by workflowName, not the run title", () => {
  const { problems } = verdict([
    { ...run("Security", "completed", "failure"), name: "same title" },
    { ...run("CI", "completed", "success"), name: "same title" },
  ]);
  assert.deepEqual(problems, ["Security: failure"]);
});
