import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { compareMarkdown, readResults, summarize } from "./budget.mjs";

const lhBaseline = {
  phase: "report-only",
  target: 80,
  margin: 5,
  preset: "test preset",
  pages: { home: { floor: 66 }, tasks: { floor: 80 }, chat: { floor: null } },
};
const readyBaseline = { margin: { ratio: 0.25, minMs: 500 }, views: { home: { ceilingMs: 1500 }, tasks: { ceilingMs: 4000 } } };

function fixture(scores, readyMs) {
  const dir = mkdtempSync(path.join(tmpdir(), "perf-budget-test-"));
  mkdirSync(path.join(dir, "lighthouse"));
  mkdirSync(path.join(dir, "ready"));
  for (const [page, list] of Object.entries(scores)) {
    list.forEach((score, i) =>
      writeFileSync(
        path.join(dir, "lighthouse", `${page}-${i + 1}.json`),
        JSON.stringify(score == null ? { page, run: i + 1, error: "boom" } : { page, run: i + 1, score, lcp: 5000, tbt: 100, cls: 0.01, jsWireKiB: 650, lighthouse: "13.9.1" }),
      ),
    );
  }
  for (const [page, list] of Object.entries(readyMs)) {
    list.forEach((ms, i) =>
      writeFileSync(
        path.join(dir, "ready", `${page}-${i + 1}.json`),
        JSON.stringify({ page, run: i + 1, cold: { readyMs: ms, requests: { api: 20, duplicates: 2 } }, warm: { readyMs: ms / 2 } }),
      ),
    );
  }
  return dir;
}

test("readResults + summarize: medians, target labels and checks per page", (t) => {
  const dir = fixture(
    { home: [60, 66, 59, 65, 70], tasks: [79, 78, 81, 79, 77], chat: [30, null, 31, 29, 30] },
    { home: [1400, 2500, 2600, 2700, 1300], tasks: [3000, 3100, 2900, 3050, 2950] },
  );
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const results = readResults(dir);
  assert.equal(results.lighthouse.score.home.median, 65);
  assert.equal(results.lighthouse.score.chat.median, 30);
  assert.equal(results.ready.cold.home.median, 2500);

  const { markdown, lhRows, readyRows } = summarize(results, lhBaseline, readyBaseline);
  const lh = Object.fromEntries(lhRows.map((r) => [r.page, r]));
  assert.equal(lh.home.status, "pass");
  assert.equal(lh.home.target, "below target (65, gap 15)");
  assert.equal(lh.tasks.status, "fail", "floor 80 makes 80 the hard minimum");
  assert.equal(lh.chat.status, "no floor");
  const ready = Object.fromEntries(readyRows.map((r) => [r.view, r]));
  assert.equal(ready.home.status, "fail");
  assert.equal(ready.tasks.status, "pass");
  assert.match(markdown, /\| Home \| 65 \| below target \(65, gap 15\) \| 66 \| pass \| 5 \(59–70\) \|/);
  assert.match(markdown, /\| Tasks \| 79 \| below target \(79, gap 1\) \| 80 \| \*\*fail\*\*: below the target 80/);
  assert.match(markdown, /Measured with Lighthouse 13\.9\.1/);
});

test("compareMarkdown: base → head with the change", (t) => {
  const base = fixture({ home: [60, 61, 62] }, { home: [2000, 2100, 2200] });
  const head = fixture({ home: [70, 71, 72] }, { home: [1000, 1100, 1200] });
  t.after(() => {
    rmSync(base, { recursive: true, force: true });
    rmSync(head, { recursive: true, force: true });
  });
  const md = compareMarkdown(readResults(base), readResults(head));
  assert.match(md, /\| Home \| 61 → 71 \(\+10\) \|/);
  assert.match(md, /2\.1 s → 1\.1 s \(-1000\)/);
});
