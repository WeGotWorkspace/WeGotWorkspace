/**
 * What the Lighthouse runner keeps from one result, and whether that result measured what the
 * speed floor is about (#3276). Pure, so it is tested without a browser.
 */

/** Scripts on a cold load are at least the entry chunk (~600 KiB gzip); less means a cache answered. */
export const MIN_COLD_SCRIPT_KIB = 100;

/** The numbers we keep from one Lighthouse result. Pure. */
export function summarizeLhr(lhr) {
  const a = lhr.audits;
  const reqs = a["network-requests"]?.details?.items ?? [];
  const scripts = reqs.filter((r) => r.resourceType === "Script");
  const sum = (list, k) => list.reduce((s, r) => s + (r[k] ?? 0), 0);
  const score = lhr.categories?.performance?.score;
  return {
    score: score == null ? null : Math.round(score * 100),
    fcp: Math.round(a["first-contentful-paint"]?.numericValue ?? 0),
    lcp: Math.round(a["largest-contentful-paint"]?.numericValue ?? 0),
    tbt: Math.round(a["total-blocking-time"]?.numericValue ?? 0),
    cls: Number((a["cumulative-layout-shift"]?.numericValue ?? 0).toFixed(3)),
    si: Math.round(a["speed-index"]?.numericValue ?? 0),
    jsWireKiB: Math.round(sum(scripts, "transferSize") / 1024),
    requests: reqs.length,
    finalUrl: lhr.finalDisplayedUrl ?? null,
    runtimeError: lhr.runtimeError?.code ?? null,
    warnings: lhr.runWarnings ?? [],
  };
}

/**
 * Why a run does not count, or null. A signed-in page that ended on the sign-in screen, a run
 * Lighthouse marked as failed, or scripts served from a cache would report a fast page that is
 * not one.
 * @param {ReturnType<typeof summarizeLhr>} summary
 * @param {{ signedOut?: boolean }} page
 */
export function measurementProblem(summary, page) {
  if (summary.runtimeError) return `Lighthouse runtime error ${summary.runtimeError}`;
  if (summary.score == null) return "no performance score";
  const finalPath = summary.finalUrl ? new URL(summary.finalUrl).pathname : "";
  if (!page.signedOut && finalPath.startsWith("/login")) return "ended on the sign-in screen (not signed in)";
  if (summary.jsWireKiB < MIN_COLD_SCRIPT_KIB) return `only ${summary.jsWireKiB} KiB of scripts on the wire (a cache answered; not a cold load)`;
  return null;
}
