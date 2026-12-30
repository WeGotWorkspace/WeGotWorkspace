/**
 * Speed-floor rules (#3276), pure functions so they are unit-tested without a browser.
 *
 * Lighthouse: every page has a floor (`tools/perf/lighthouse-baseline.json`). `check` fails a page
 * when its median score is below the floor by more than the margin (the file's, or the page's own
 * `margin` when it has one). Once a floor is at or above
 * the target (80), the target is a hard minimum: the page also fails below 80, margin or not.
 * `update` only raises floors (never above 100, never down); a page whose lowest median is at or
 * above the target gets a floor of at least the target.
 *
 * Ready: every view has a ceiling in ms (`tools/perf/ready-baseline.json`). `check` fails a view
 * when its median cold `ready` time is above the ceiling by more than the margin
 * (the larger of a ratio and a fixed number of ms; a view may carry its own `margin`). `update` only lowers ceilings.
 *
 * `update` takes the medians of one or more runs (for example the last three nightlies) and moves
 * a number only as far as the worst of them, so one lucky run cannot tighten a budget on noise.
 */

export const TARGET = 80;
export const MAX_SCORE = 100;

/**
 * A page needs good runs in more than half of its attempts (3 of 5); fewer is a failed
 * measurement, not a fast page.
 */
export function enoughRuns(good, attempts) {
  return good > 0 && good * 2 > attempts;
}

/** Median of the finite numbers in `values`; null when there are none. */
export function median(values) {
  const xs = values.filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  if (xs.length === 0) return null;
  const mid = xs.length >> 1;
  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}

/**
 * Group run records by page and take the median of `field`.
 * @param {{ page: string, error?: string, [k: string]: unknown }[]} runs
 * @param {(run: any) => number | null | undefined} pickValue
 * @returns {Record<string, { median: number | null, values: number[], errors: number }>}
 */
export function mediansByPage(runs, pickValue) {
  const out = {};
  for (const run of runs) {
    const row = (out[run.page] ??= { median: null, values: [], errors: 0 });
    const value = run.error ? null : pickValue(run);
    if (typeof value === "number" && Number.isFinite(value)) row.values.push(value);
    else row.errors += 1;
  }
  for (const row of Object.values(out)) row.median = enoughRuns(row.values.length, row.values.length + row.errors) ? median(row.values) : null;
  return out;
}

/** Lowest median score a page may have before `check` fails it. */
export function scoreThreshold(floor, margin, target = TARGET) {
  const loose = floor - margin;
  return floor >= target ? Math.max(target, loose) : loose;
}

/** "at target" or "below target (score, gap N)". */
export function targetLabel(score, target = TARGET) {
  if (score == null) return "no score";
  return score >= target ? "at target" : `below target (${formatScore(score)}, gap ${formatScore(target - score)})`;
}

export function formatScore(n) {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/**
 * @param {{ target: number, margin: number, pages: Record<string, { floor: number | null }> }} baseline
 * @param {Record<string, { median: number | null }>} medians
 */
export function checkLighthouse(baseline, medians) {
  const target = baseline.target ?? TARGET;
  const keys = [...new Set([...Object.keys(baseline.pages), ...Object.keys(medians)])];
  return keys.map((page) => {
    const floor = baseline.pages[page]?.floor ?? null;
    const score = medians[page]?.median ?? null;
    const row = { page, score, floor, threshold: null, target: targetLabel(score, target) };
    if (!medians[page]) return { ...row, target: "–", status: "not measured" };
    if (score == null) return { ...row, status: "fail", why: "fewer than half of its runs measured" };
    if (floor == null) return { ...row, status: "no floor" };
    // A page may carry a wider margin of its own (a loosening: hand edit with a reason).
    const margin = baseline.pages[page]?.margin ?? baseline.margin;
    const threshold = scoreThreshold(floor, margin, target);
    if (score < threshold) {
      const why =
        floor >= target && threshold === target
          ? `below the target ${target}, which is this page's hard minimum`
          : `more than ${margin} points below its floor ${floor}`;
      return { ...row, threshold, status: "fail", why };
    }
    return { ...row, threshold, status: "pass" };
  });
}

/** The lowest median per page over several runs (pages missing from any run are left out). */
function worstOf(mediansList, pick) {
  const out = {};
  const pages = new Set(mediansList.flatMap((m) => Object.keys(m)));
  for (const page of pages) {
    const values = mediansList.map((m) => m[page]?.median);
    if (values.some((v) => typeof v !== "number")) continue;
    out[page] = pick(values);
  }
  return out;
}

/**
 * Raise floors only. With `seed`, a page without a floor gets one (the first baseline from CI);
 * without it, such a page is left alone.
 * @returns {{ baseline: object, changes: string[] }}
 */
export function updateLighthouse(baseline, mediansList, { seed = false, reason = "" } = {}) {
  const target = baseline.target ?? TARGET;
  const worst = worstOf(mediansList, (vs) => Math.min(...vs));
  const pages = structuredClone(baseline.pages);
  const changes = [];
  for (const [page, low] of Object.entries(worst)) {
    const current = pages[page]?.floor ?? null;
    if (current == null && !seed) continue;
    let next = Math.min(MAX_SCORE, Math.floor(low));
    if (low >= target) next = Math.max(next, target);
    if (current != null) next = Math.max(current, next);
    if (next === current) continue;
    pages[page] = { ...pages[page], floor: next, reason: reason || pages[page]?.reason || "" };
    changes.push(`${page}: ${current ?? "none"} → ${next}`);
  }
  return { baseline: { ...baseline, pages }, changes };
}

/** Highest median `ready` time a view may have before `check` fails it. */
export function readyLimit(ceilingMs, margin) {
  return ceilingMs + Math.max(margin.minMs, Math.round(ceilingMs * margin.ratio));
}

/**
 * @param {{ margin: { ratio: number, minMs: number }, views: Record<string, { ceilingMs: number | null }> }} baseline
 * @param {Record<string, { median: number | null }>} medians
 */
export function checkReady(baseline, medians) {
  const keys = [...new Set([...Object.keys(baseline.views), ...Object.keys(medians)])];
  return keys.map((view) => {
    const ceiling = baseline.views[view]?.ceilingMs ?? null;
    const ms = medians[view]?.median ?? null;
    const row = { view, ms, ceiling, limit: null };
    if (!medians[view]) return { ...row, status: "not measured" };
    if (ms == null) return { ...row, status: "fail", why: "fewer than half of its runs measured" };
    if (ceiling == null) return { ...row, status: "no ceiling" };
    const limit = readyLimit(ceiling, baseline.views[view]?.margin ?? baseline.margin);
    if (ms > limit) return { ...row, limit, status: "fail", why: `slower than its ceiling ${ceiling} ms plus the margin` };
    return { ...row, limit, status: "pass" };
  });
}

/** Lower ceilings only; `seed` gives a view without a ceiling its first one. */
export function updateReady(baseline, mediansList, { seed = false, reason = "" } = {}) {
  const worst = worstOf(mediansList, (vs) => Math.max(...vs));
  const views = structuredClone(baseline.views);
  const changes = [];
  for (const [view, high] of Object.entries(worst)) {
    const current = views[view]?.ceilingMs ?? null;
    if (current == null && !seed) continue;
    const measured = Math.ceil(high);
    const next = current == null ? measured : Math.min(current, measured);
    if (next === current) continue;
    views[view] = { ...views[view], ceilingMs: next, reason: reason || views[view]?.reason || "" };
    changes.push(`${view}: ${current ?? "none"} → ${next} ms`);
  }
  return { baseline: { ...baseline, views }, changes };
}

/**
 * Whether a check result set fails the job. With `missingFails` (gating), a page that has a floor
 * or ceiling but was not measured fails too: a crashed runner is not a pass. Without it (local
 * runs of a few pages, report-only), unmeasured pages are only listed.
 */
export function hasFailure(rows, { missingFails = false } = {}) {
  return rows.some(
    (r) => r.status === "fail" || (missingFails && r.status === "not measured" && (r.floor ?? r.ceiling) != null),
  );
}
