import assert from "node:assert/strict";
import test from "node:test";

import {
  checkLighthouse,
  checkReady,
  hasFailure,
  median,
  mediansByPage,
  readyLimit,
  scoreThreshold,
  targetLabel,
  updateLighthouse,
  updateReady,
} from "./budget-rules.mjs";

const lh = (pages, margin = 5) => ({ target: 80, margin, pages });
const m = (values) => Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { median: v }]));

test("median: odd, even, empty and non-numbers", () => {
  assert.equal(median([5, 1, 3]), 3);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([]), null);
  assert.equal(median([null, Number.NaN, 7, undefined]), 7);
});

test("mediansByPage: median of five, errors counted, half or fewer good runs is no median", () => {
  const runs = [
    ...[60, 62, 70, 61, 59].map((score) => ({ page: "home", score })),
    { page: "chat", score: 30 },
    { page: "chat", error: "timeout" },
    { page: "chat", score: null },
    { page: "chat", score: 31 },
  ];
  const out = mediansByPage(runs, (r) => r.score);
  assert.equal(out.home.median, 61);
  assert.deepEqual(out.chat, { median: null, values: [30, 31], errors: 2 });
  const one = mediansByPage([{ page: "login", score: 70 }], (r) => r.score);
  assert.equal(one.login.median, 70, "a single local run counts");
  const three = mediansByPage([{ page: "x", v: 1 }, { page: "x", v: 3 }, { page: "x", v: 2 }, { page: "x", error: "e" }, { page: "x", error: "e" }], (r) => r.v);
  assert.equal(three.x.median, 2, "3 of 5 is enough");
});

test("scoreThreshold: margin below the target, hard 80 once the floor reached it", () => {
  assert.equal(scoreThreshold(66, 5), 61);
  assert.equal(scoreThreshold(80, 5), 80);
  assert.equal(scoreThreshold(92, 5), 87);
  assert.equal(scoreThreshold(83, 5), 80);
});

test("checkLighthouse: within the margin passes, beyond it fails", () => {
  const rows = checkLighthouse(lh({ home: { floor: 66 }, chat: { floor: 30 } }), m({ home: 61, chat: 24.5 }));
  assert.deepEqual(
    rows.map((r) => [r.page, r.status]),
    [["home", "pass"], ["chat", "fail"]],
  );
  assert.match(rows[1].why, /more than 5 points below its floor 30/);
  assert.equal(hasFailure(rows), true);
});

test("checkLighthouse: a page whose floor reached 80 fails below 80 even within the margin", () => {
  const [row] = checkLighthouse(lh({ tasks: { floor: 82 } }), m({ tasks: 79 }));
  assert.equal(row.status, "fail");
  assert.match(row.why, /hard minimum/);
  const [ok] = checkLighthouse(lh({ tasks: { floor: 82 } }), m({ tasks: 80 }));
  assert.equal(ok.status, "pass");
});

test("checkLighthouse: no floor, not measured and a failed measurement", () => {
  const rows = checkLighthouse(lh({ mail: { floor: 50 }, sheets: { floor: null } }), {
    sheets: { median: 90 },
    docs: { median: null },
  });
  const by = Object.fromEntries(rows.map((r) => [r.page, r.status]));
  assert.deepEqual(by, { mail: "not measured", sheets: "no floor", docs: "fail" });
});

test("targetLabel: at target, or below target with score and gap", () => {
  assert.equal(targetLabel(80), "at target");
  assert.equal(targetLabel(93), "at target");
  assert.equal(targetLabel(66), "below target (66, gap 14)");
  assert.equal(targetLabel(48.5), "below target (48.5, gap 31.5)");
  assert.equal(targetLabel(null), "no score");
});

test("updateLighthouse: raises to the worst of several runs, never lowers", () => {
  const base = lh({ home: { floor: 60, reason: "seed" }, chat: { floor: 35, reason: "seed" } });
  const { baseline, changes } = updateLighthouse(base, [m({ home: 66, chat: 30 }), m({ home: 64, chat: 31 })], { reason: "nightly" });
  assert.equal(baseline.pages.home.floor, 64);
  assert.equal(baseline.pages.home.reason, "nightly");
  assert.equal(baseline.pages.chat.floor, 35);
  assert.deepEqual(changes, ["home: 60 → 64"]);
  assert.equal(base.pages.home.floor, 60, "input is not mutated");
});

test("updateLighthouse: pins a page at or above 80 to at least 80, caps at 100", () => {
  const base = lh({ tasks: { floor: 70 }, sheets: { floor: 99 }, login: { floor: 85 } });
  const { baseline } = updateLighthouse(base, [m({ tasks: 80.5, sheets: 100, login: 81 })]);
  assert.equal(baseline.pages.tasks.floor, 80);
  assert.equal(baseline.pages.sheets.floor, 100);
  assert.equal(baseline.pages.login.floor, 85, "a floor above 80 stays");
});

test("updateLighthouse: a page missing from one run is not raised; seed adds missing floors", () => {
  const base = lh({ home: { floor: 50 } });
  assert.deepEqual(updateLighthouse(base, [m({ home: 70 }), m({})]).changes, []);
  const seeded = updateLighthouse(base, [m({ home: 70, notes: 44.5 })], { seed: true, reason: "CI run 1" });
  assert.equal(seeded.baseline.pages.notes.floor, 44);
  assert.equal(seeded.baseline.pages.home.floor, 70);
  assert.equal(updateLighthouse(base, [m({ notes: 44 })]).baseline.pages.notes, undefined);
});

test("readyLimit: the larger of the ratio and the fixed margin", () => {
  const margin = { ratio: 0.25, minMs: 500 };
  assert.equal(readyLimit(1000, margin), 1500);
  assert.equal(readyLimit(10_000, margin), 12_500);
});

test("checkReady: slower than ceiling plus margin fails", () => {
  const base = { margin: { ratio: 0.25, minMs: 500 }, views: { tasks: { ceilingMs: 10_000 }, home: { ceilingMs: 1600 } } };
  const rows = checkReady(base, m({ tasks: 12_400, home: 2200 }));
  assert.deepEqual(
    rows.map((r) => [r.view, r.status, r.limit]),
    [["tasks", "pass", 12_500], ["home", "fail", 2100]],
  );
});

test("updateReady: lowers to the worst of several runs, never raises", () => {
  const base = { margin: { ratio: 0.25, minMs: 500 }, views: { tasks: { ceilingMs: 10_000 }, home: { ceilingMs: 1500 } } };
  const { baseline, changes } = updateReady(base, [m({ tasks: 4000, home: 1800 }), m({ tasks: 4500.2, home: 1400 })]);
  assert.equal(baseline.views.tasks.ceilingMs, 4501);
  assert.equal(baseline.views.home.ceilingMs, 1500);
  assert.deepEqual(changes, ["tasks: 10000 → 4501 ms"]);
  const seeded = updateReady(base, [m({ notes: 3000 })], { seed: true });
  assert.equal(seeded.baseline.views.notes.ceilingMs, 3000);
});

test("a page or view with a margin of its own uses it instead of the file's", () => {
  const [wide] = checkLighthouse(lh({ contacts: { floor: 45, margin: 15 } }), m({ contacts: 31 }));
  assert.equal(wide.status, "pass");
  assert.equal(wide.threshold, 30);
  const [narrow] = checkLighthouse(lh({ contacts: { floor: 45, margin: 15 } }), m({ contacts: 29 }));
  assert.match(narrow.why, /more than 15 points below its floor 45/);
  const ready = { margin: { ratio: 0.25, minMs: 500 }, views: { mail: { ceilingMs: 3000, margin: { ratio: 0.5, minMs: 500 } } } };
  assert.equal(checkReady(ready, m({ mail: 4400 }))[0].status, "pass");
  assert.equal(checkReady(ready, m({ mail: 4600 }))[0].status, "fail");
});

test("hasFailure: an unmeasured page with a floor fails only when gating", () => {
  const rows = checkLighthouse(lh({ mail: { floor: 30 }, notes: { floor: null } }), {});
  assert.equal(hasFailure(rows), false);
  assert.equal(hasFailure(rows, { missingFails: true }), true);
  const noFloor = checkLighthouse(lh({ notes: { floor: null } }), {});
  assert.equal(hasFailure(noFloor, { missingFails: true }), false);
  const ready = checkReady({ margin: { ratio: 0.25, minMs: 500 }, views: { mail: { ceilingMs: 3000 } } }, {});
  assert.equal(hasFailure(ready, { missingFails: true }), true);
});
