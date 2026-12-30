import assert from "node:assert/strict";
import test from "node:test";

import { measurementProblem, summarizeLhr } from "./lighthouse-summary.mjs";

const lhr = (overrides = {}) => ({
  categories: { performance: { score: 0.664 } },
  finalDisplayedUrl: "http://127.0.0.1:4180/overview",
  audits: {
    "first-contentful-paint": { numericValue: 4400.4 },
    "largest-contentful-paint": { numericValue: 6600.6 },
    "total-blocking-time": { numericValue: 52.2 },
    "cumulative-layout-shift": { numericValue: 0.04321 },
    "speed-index": { numericValue: 4400 },
    "network-requests": {
      details: {
        items: [
          { resourceType: "Script", transferSize: 600 * 1024 },
          { resourceType: "Script", transferSize: 20 * 1024 },
          { resourceType: "Stylesheet", transferSize: 50 * 1024 },
        ],
      },
    },
  },
  ...overrides,
});

test("summarizeLhr: score in points, rounded metrics, JS on the wire", () => {
  const s = summarizeLhr(lhr());
  assert.equal(s.score, 66);
  assert.equal(s.lcp, 6601);
  assert.equal(s.tbt, 52);
  assert.equal(s.cls, 0.043);
  assert.equal(s.jsWireKiB, 620);
  assert.equal(s.requests, 3);
});

test("measurementProblem: a good cold signed-in run counts", () => {
  assert.equal(measurementProblem(summarizeLhr(lhr()), {}), null);
});

test("measurementProblem: sign-in redirect, cached scripts, runtime error and no score do not count", () => {
  const onLogin = summarizeLhr(lhr({ finalDisplayedUrl: "http://127.0.0.1:4180/login?return=%2Foverview" }));
  assert.match(measurementProblem(onLogin, {}), /sign-in screen/);
  assert.equal(measurementProblem(onLogin, { signedOut: true }), null, "the sign-in page itself is fine");
  const cached = lhr();
  cached.audits["network-requests"].details.items = [{ resourceType: "Script", transferSize: 2048 }];
  assert.match(measurementProblem(summarizeLhr(cached), {}), /cache answered/);
  assert.match(measurementProblem(summarizeLhr(lhr({ runtimeError: { code: "NO_FCP" } })), {}), /NO_FCP/);
  assert.match(measurementProblem(summarizeLhr(lhr({ categories: { performance: { score: null } } })), {}), /no performance score/);
});
