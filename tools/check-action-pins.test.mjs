import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";

import { checkActionPins, actionFiles } from "./check-action-pins.mjs";

const SHA = "3d3c42e5aac5ba805825da76410c181273ba90b1";

test("accepts a SHA pin with a version comment", () => {
  assert.deepEqual(
    checkActionPins(`    - uses: actions/checkout@${SHA} # v7.0.1\n`),
    [],
  );
  assert.deepEqual(
    checkActionPins(`        uses: github/codeql-action/init@${SHA} # v4.39.6`),
    [],
  );
});

test("rejects a tag pin", () => {
  assert.deepEqual(checkActionPins("    - uses: actions/checkout@v7\n"), [
    "1: actions/checkout@v7 is not pinned to a full commit SHA",
  ]);
});

test("rejects a short SHA and a branch", () => {
  assert.equal(checkActionPins("uses: a/b@3d3c42e").length, 1);
  assert.equal(checkActionPins("uses: a/b@main").length, 1);
});

test("rejects a SHA without a version comment", () => {
  assert.deepEqual(checkActionPins(`uses: a/b@${SHA}`), [
    `1: a/b@${SHA} needs a trailing "# <version>" comment`,
  ]);
});

test("skips local actions, docker images and this repository's workflows", () => {
  const text = [
    "uses: ./loop/.github/review-loop/agent",
    "uses: ./.github/workflows/ci.yml",
    "uses: docker://alpine:3",
    "uses: WeGotWorkspace/WeGotWorkspace/.github/workflows/review-loop-fix-job.yml@main",
  ].join("\n");
  assert.deepEqual(checkActionPins(text), []);
});

test("ignores uses: inside comments and prose", () => {
  assert.deepEqual(checkActionPins("# Every job uses: the same runner\n"), []);
});

test("finds workflow and review-loop action files", () => {
  const root = mkdtempSync(path.join(tmpdir(), "action-pins-"));
  try {
    mkdirSync(path.join(root, ".github/workflows"), { recursive: true });
    mkdirSync(path.join(root, ".github/review-loop/agent"), {
      recursive: true,
    });
    writeFileSync(path.join(root, ".github/workflows/ci.yml"), "");
    writeFileSync(path.join(root, ".github/workflows/README.md"), "");
    writeFileSync(path.join(root, ".github/review-loop/agent/action.yml"), "");
    assert.deepEqual(
      actionFiles(root).map((file) => path.relative(root, file)),
      [".github/review-loop/agent/action.yml", ".github/workflows/ci.yml"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
