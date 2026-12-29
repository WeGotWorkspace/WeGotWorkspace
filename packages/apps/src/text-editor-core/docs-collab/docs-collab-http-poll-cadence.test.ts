import { describe, expect, it } from "vitest";
import {
  httpFallbackFailedDials,
  httpFallbackPollDelayMs,
  httpFallbackPollStep,
  YJS_HTTP_BACKOFF_AFTER_FAILED_DIALS,
  YJS_HTTP_BACKOFF_AFTER_QUIET_MS,
  YJS_HTTP_DIAL_WINDOW_MS,
  YJS_HTTP_SLOW_POLL_MS,
} from "./docs-collab-http-poll-cadence";

describe("httpFallbackPollStep", () => {
  it("is off without a peer on the HTTP path", () => {
    expect(httpFallbackPollStep(1_000, 0, [])).toEqual({ mode: "off", changesAt: null });
  });

  it("goes fast, idle, then slow as the document stays quiet", () => {
    expect(httpFallbackPollStep(29_999, 0, [0])).toEqual({ mode: "fast", changesAt: 30_000 });
    expect(httpFallbackPollStep(30_000, 0, [0])).toEqual({
      mode: "idle",
      changesAt: YJS_HTTP_BACKOFF_AFTER_QUIET_MS,
    });
    expect(httpFallbackPollStep(YJS_HTTP_BACKOFF_AFTER_QUIET_MS - 1, 0, [0]).mode).toBe("idle");
    expect(httpFallbackPollStep(YJS_HTTP_BACKOFF_AFTER_QUIET_MS, 0, [0])).toEqual({
      mode: "slow",
      changesAt: null,
    });
  });

  it("is fast again from the moment of an edit, however long the pair has failed", () => {
    expect(httpFallbackPollStep(900_000, 900_000, [0]).mode).toBe("fast");
  });

  it("does not back off before every peer on the path has failed its dials", () => {
    // Quiet for long, but the second peer joined the HTTP path 5 s ago: one failed dial.
    const now = 500_000;
    const joined = now - 5_000;
    expect(httpFallbackFailedDials(now - joined)).toBe(1);
    const failedAt = joined + (YJS_HTTP_BACKOFF_AFTER_FAILED_DIALS - 1) * YJS_HTTP_DIAL_WINDOW_MS;
    expect(httpFallbackPollStep(now, 0, [0, joined])).toEqual({
      mode: "idle",
      changesAt: failedAt,
    });
    expect(httpFallbackFailedDials(failedAt - joined)).toBe(YJS_HTTP_BACKOFF_AFTER_FAILED_DIALS);
    expect(httpFallbackPollStep(failedAt, 0, [0, joined]).mode).toBe("slow");
  });
});

describe("httpFallbackPollDelayMs", () => {
  it("gives each mode its delay", () => {
    expect(httpFallbackPollDelayMs("fast")).toBe(1_000);
    expect(httpFallbackPollDelayMs("idle")).toBe(2_000);
    expect(httpFallbackPollDelayMs("slow")).toBe(YJS_HTTP_SLOW_POLL_MS);
  });
});
