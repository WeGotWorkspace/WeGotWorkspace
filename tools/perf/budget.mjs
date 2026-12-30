#!/usr/bin/env node
/**
 * Speed-floor CLI (#3276) over the results the runners write (`<dir>/lighthouse`, `<dir>/ready`,
 * `<dir>/renders`). Rules: budget-rules.mjs; policy: .agents/POLICY.md ("Speed floor").
 *
 *   node tools/perf/budget.mjs check <dir> [--report-only | --gate]
 *       Tables to <dir>/summary.md, medians to <dir>/summary.json, the tables to
 *       $GITHUB_STEP_SUMMARY and `failed` / `gating` to $GITHUB_OUTPUT when set. Exit 1 when a
 *       page fails and the baseline's `phase` is "gating" (or --gate); never with --report-only.
 *   node tools/perf/budget.mjs update <dir> [<dir> ...] [--reason "..."]
 *       Raise Lighthouse floors and lower ready ceilings to the worst of the given runs.
 *   node tools/perf/budget.mjs seed <dir> [<dir> ...] --reason "..."
 *       Like update, and gives pages without a number their first one (from CI runs only).
 *   node tools/perf/budget.mjs compare <base-dir> <head-dir>
 *       Side-by-side medians of two runs (for example main and a branch), to stdout.
 */
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkLighthouse,
  checkReady,
  formatScore,
  hasFailure,
  mediansByPage,
  updateLighthouse,
  updateReady,
} from "./budget-rules.mjs";
import { PAGES } from "./pages.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
export const LIGHTHOUSE_BASELINE = path.join(here, "lighthouse-baseline.json");
export const READY_BASELINE = path.join(here, "ready-baseline.json");
const label = Object.fromEntries(PAGES.map((p) => [p.key, p.label]));
const order = (a, b) => PAGES.findIndex((p) => p.key === a) - PAGES.findIndex((p) => p.key === b);

function readRuns(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /-\d+\.json$/.test(f))
    .map((f) => JSON.parse(readFileSync(path.join(dir, f), "utf8")));
}

/** Medians per page of one results folder. */
export function readResults(dir) {
  const lhRuns = readRuns(path.join(dir, "lighthouse"));
  const readyRuns = readRuns(path.join(dir, "ready"));
  const metric = (runs, pick) => mediansByPage(runs, pick);
  const renders = {};
  const rendersDir = path.join(dir, "renders");
  if (existsSync(rendersDir)) {
    for (const f of readdirSync(rendersDir).filter((x) => x.endsWith(".json"))) {
      const r = JSON.parse(readFileSync(path.join(rendersDir, f), "utf8"));
      renders[r.page] = r.error ? { error: r.error } : { commits: r.cold.commits, rendered: r.cold.rendered, mounted: r.cold.mounted, top: r.cold.top };
    }
  }
  const lhRange = {};
  for (const r of lhRuns) {
    if (typeof r.score !== "number") continue;
    const x = (lhRange[r.page] ??= { min: r.score, max: r.score });
    x.min = Math.min(x.min, r.score);
    x.max = Math.max(x.max, r.score);
  }
  return {
    lighthouse: {
      score: metric(lhRuns, (r) => r.score),
      lcp: metric(lhRuns, (r) => r.lcp),
      tbt: metric(lhRuns, (r) => r.tbt),
      cls: metric(lhRuns, (r) => r.cls),
      jsWireKiB: metric(lhRuns, (r) => r.jsWireKiB),
      range: lhRange,
      versions: [...new Set(lhRuns.map((r) => r.lighthouse).filter(Boolean))],
      chrome: [...new Set(lhRuns.map((r) => r.chrome?.match(/(?:Headless)?Chrome\/[\d.]+/)?.[0]).filter(Boolean))],
    },
    ready: {
      cold: metric(readyRuns, (r) => r.cold?.readyMs),
      warm: metric(readyRuns, (r) => r.warm?.readyMs),
      apiRequests: metric(readyRuns, (r) => r.cold?.requests?.api),
      duplicates: metric(readyRuns, (r) => r.cold?.requests?.duplicates),
      errors: Object.fromEntries(readyRuns.filter((r) => r.error).map((r) => [r.page, r.error])),
    },
    renders,
  };
}

const s = (ms) => (ms == null ? "–" : `${(ms / 1000).toFixed(1)} s`);
const n = (v) => (v == null ? "–" : formatScore(Math.round(v * 10) / 10));
const ms = (v) => (v == null ? "–" : `${Math.round(v)} ms`);
const kib = (v) => (v == null ? "–" : `${Math.round(v)} KiB`);
const status = (row) => (row.status === "fail" ? `**fail**: ${row.why}` : row.status);

/** Markdown tables and check rows for one results folder. Pure apart from its inputs. */
export function summarize(results, lhBaseline, readyBaseline) {
  const lhRows = checkLighthouse(lhBaseline, results.lighthouse.score).sort((a, b) => order(a.page, b.page));
  const readyRows = checkReady(readyBaseline, results.ready.cold).sort((a, b) => order(a.view, b.view));
  const L = results.lighthouse;
  const lines = [
    `### Lighthouse: target ${lhBaseline.target}, median of the runs per page`,
    "",
    `${lhBaseline.preset}. Margin: ${lhBaseline.margin} points below the floor; at or above ${lhBaseline.target}, ${lhBaseline.target} is the minimum.` +
      (L.versions.length ? ` Measured with Lighthouse ${L.versions.join(", ")} on ${L.chrome.join(", ") || "Chromium"}.` : ""),
    "",
    "| Page | Score | Target | Floor | Check | Runs (min–max) | LCP | TBT | CLS | JS on the wire |",
    "|---|---|---|---|---|---|---|---|---|---|",
  ];
  for (const r of lhRows) {
    const range = L.range[r.page] ? `${L.score[r.page]?.values.length ?? 0} (${L.range[r.page].min}–${L.range[r.page].max})` : "–";
    lines.push(
      `| ${label[r.page] ?? r.page} | ${n(r.score)} | ${r.target} | ${r.floor ?? "–"} | ${status(r)} | ${range} | ${s(L.lcp[r.page]?.median)} | ${ms(L.tbt[r.page]?.median)} | ${L.cls[r.page]?.median ?? "–"} | ${kib(L.jsWireKiB[r.page]?.median)} |`,
    );
  }
  const R = results.ready;
  lines.push(
    "",
    "### Ready: until the user's own content shows, median of the runs per view",
    "",
    `Cold: a fresh browser profile. Warm: a reload with the service worker and IndexedDB filled. Margin: ${Math.round(readyBaseline.margin.ratio * 100)}% or ${readyBaseline.margin.minMs} ms over the ceiling, whichever is larger. Requests and renders are for the cold load until ready plus 3 s; renders come from one extra run with the React hook on.`,
    "",
    "| View | Cold ready | Ceiling | Check | Warm ready | API requests (duplicates) | React commits / renders |",
    "|---|---|---|---|---|---|---|",
  );
  for (const r of readyRows) {
    const rd = results.renders[r.view];
    const renders = rd ? (rd.error ? "error" : `${rd.commits} / ${rd.rendered}`) : "–";
    lines.push(
      `| ${label[r.view] ?? r.view} | ${s(r.ms)} | ${r.ceiling == null ? "–" : s(r.ceiling)} | ${status(r)} | ${s(R.warm[r.view]?.median)} | ${n(R.apiRequests[r.view]?.median)} (${n(R.duplicates[r.view]?.median)}) | ${renders} |`,
    );
  }
  const errors = Object.entries(R.errors);
  if (errors.length) lines.push("", "Ready errors (last per view):", "", ...errors.map(([k, e]) => `- ${k}: ${e}`));
  return { markdown: `${lines.join("\n")}\n`, lhRows, readyRows };
}

/** Markdown comparison of two results folders (base first). */
export function compareMarkdown(base, head) {
  const pages = [...new Set([...Object.keys(base.lighthouse.score), ...Object.keys(head.lighthouse.score), ...Object.keys(base.ready.cold), ...Object.keys(head.ready.cold)])].sort(order);
  const d = (a, b, digits = 0) => (a == null || b == null ? "" : ` (${b - a >= 0 ? "+" : ""}${(b - a).toFixed(digits)})`);
  const lines = [
    "| Page | Score base → head | LCP base → head | TBT base → head | Cold ready base → head | Warm ready base → head | API requests base → head |",
    "|---|---|---|---|---|---|---|",
  ];
  for (const p of pages) {
    const g = (r, group, k) => r[group][k]?.[p]?.median ?? null;
    const sb = g(base, "lighthouse", "score"), sh = g(head, "lighthouse", "score");
    const lb = g(base, "lighthouse", "lcp"), lh = g(head, "lighthouse", "lcp");
    const tb = g(base, "lighthouse", "tbt"), th = g(head, "lighthouse", "tbt");
    const cb = g(base, "ready", "cold"), ch = g(head, "ready", "cold");
    const wb = g(base, "ready", "warm"), wh = g(head, "ready", "warm");
    const ab = g(base, "ready", "apiRequests"), ah = g(head, "ready", "apiRequests");
    lines.push(
      `| ${label[p] ?? p} | ${n(sb)} → ${n(sh)}${d(sb, sh)} | ${s(lb)} → ${s(lh)} | ${ms(tb)} → ${ms(th)}${d(tb, th)} | ${s(cb)} → ${s(ch)}${d(cb, ch)} | ${s(wb)} → ${s(wh)} | ${n(ab)} → ${n(ah)} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
const flag = (args, name) => {
  const i = args.indexOf(name);
  return i === -1 ? null : args.splice(i, 2)[1] ?? "";
};

function main(argv) {
  const args = [...argv];
  const command = args.shift();
  const rest = args.filter((a) => a !== "--report-only" && a !== "--gate");
  const reason = flag(rest, "--reason");
  const lhBaseline = readJson(LIGHTHOUSE_BASELINE);
  const readyBaseline = readJson(READY_BASELINE);
  if (command === "check") {
    const dir = rest[0];
    if (!dir) throw new Error("usage: budget.mjs check <results-dir> [--report-only]");
    // The phase lives in the (code-owner reviewed) baseline; the flags override it for local runs.
    const gating = args.includes("--gate") || (!args.includes("--report-only") && lhBaseline.phase === "gating");
    const reportOnly = !gating;
    const results = readResults(dir);
    const { markdown, lhRows, readyRows } = summarize(results, lhBaseline, readyBaseline);
    const failed = hasFailure(lhRows, { missingFails: gating }) || hasFailure(readyRows, { missingFails: gating });
    const verdict = failed
      ? reportOnly
        ? "Report-only: pages below their floor or over their ready ceiling are listed above; nothing fails yet."
        : "Speed floor exceeded: see the rows marked fail. Loosening a number is a hand edit with a reason (.agents/POLICY.md)."
      : "Every measured page is within its floor and ready ceiling.";
    const body = `## Speed floor\n\n${markdown}\n${verdict}\n`;
    writeFileSync(path.join(dir, "summary.md"), body);
    writeJson(path.join(dir, "summary.json"), { lighthouse: lhRows, ready: readyRows, medians: results });
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, body);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `failed=${failed}\ngating=${gating}\n`);
    console.log(body);
    return failed && !reportOnly ? 1 : 0;
  }
  if (command === "update" || command === "seed") {
    if (!rest.length) throw new Error(`usage: budget.mjs ${command} <results-dir> [...] [--reason "..."]`);
    if (command === "seed" && !reason) throw new Error("seed needs --reason (which CI runs the numbers come from)");
    const runs = rest.map(readResults);
    const opts = { seed: command === "seed", reason: reason ?? "" };
    const lh = updateLighthouse(lhBaseline, runs.map((r) => r.lighthouse.score), opts);
    const ready = updateReady(readyBaseline, runs.map((r) => r.ready.cold), opts);
    writeJson(LIGHTHOUSE_BASELINE, lh.baseline);
    writeJson(READY_BASELINE, ready.baseline);
    console.log([...lh.changes.map((c) => `lighthouse ${c}`), ...ready.changes.map((c) => `ready ${c}`)].join("\n") || "No number moved.");
    return 0;
  }
  if (command === "compare") {
    if (rest.length !== 2) throw new Error("usage: budget.mjs compare <base-dir> <head-dir>");
    console.log(compareMarkdown(readResults(rest[0]), readResults(rest[1])));
    return 0;
  }
  throw new Error("usage: budget.mjs check|update|seed|compare ... (see the header of tools/perf/budget.mjs)");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 2;
  }
}
