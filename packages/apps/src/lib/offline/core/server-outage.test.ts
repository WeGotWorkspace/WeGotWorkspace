// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, isServerOutageResponse, ServerUnavailableError } from "@/lib/api/api-error";
import {
  responseHeadersTimeoutError,
  withResponseHeadersTimeout,
} from "@/lib/api/wgw/response-headers-timeout";
import {
  getConnectivitySnapshot,
  isServerUnreachableError,
  probeBrowserReachable,
  readOfflineReason,
  REACHABILITY_PROBE_TIMEOUT_MS,
  reportReachability,
  reportServerOutage,
  resetConnectivityHubForTests,
  setPushHealthy,
  subscribeBrowserOnline,
} from "@/lib/offline/core/browser-online";
import { setReachabilityProbeUrl } from "@/lib/offline/core/reachability-probe-url";

function response(status: number, contentType?: string): Response {
  return new Response(null, {
    status,
    headers: contentType ? { "Content-Type": contentType } : {},
  });
}

/** A fetch that never answers, but rejects with an AbortError when its signal aborts. */
function hangingFetch() {
  return vi.fn(
    (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")),
        );
      }),
  );
}

describe("isServerOutageResponse (#3194)", () => {
  it.each([502, 503, 504])("is true for a %i from the host (HTML or no body)", (status) => {
    expect(isServerOutageResponse(response(status, "text/html; charset=utf-8"))).toBe(true);
    expect(isServerOutageResponse(response(status))).toBe(true);
  });

  it("is false for the app's own 503 with a JSON body", () => {
    expect(isServerOutageResponse(response(503, "application/problem+json"))).toBe(false);
    expect(isServerOutageResponse(response(503, "application/json"))).toBe(false);
  });

  it.each([200, 400, 404, 500])("is false for a %i", (status) => {
    expect(isServerOutageResponse(response(status, "text/html"))).toBe(false);
  });
});

describe("isServerUnreachableError (#3194)", () => {
  it("is true for a request that never reached the server", () => {
    expect(isServerUnreachableError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isServerUnreachableError(responseHeadersTimeoutError())).toBe(true);
  });

  it("is true for a host answer that the server is down", () => {
    expect(isServerUnreachableError(new ServerUnavailableError(503))).toBe(true);
  });

  it("is false for the app answering with an error, and for an abort", () => {
    expect(isServerUnreachableError(new ApiError("boom", 500))).toBe(false);
    expect(isServerUnreachableError(new ApiError("busy", 503, "lock_unavailable"))).toBe(false);
    expect(isServerUnreachableError(new ApiError("gone", 404))).toBe(false);
    expect(isServerUnreachableError(new DOMException("Aborted", "AbortError"))).toBe(false);
  });
});

describe("readOfflineReason (#3194)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("is null while online, the server while the device is online, else the device", () => {
    expect(readOfflineReason(true)).toBeNull();
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    expect(readOfflineReason(false)).toBe("server");
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    expect(readOfflineReason(false)).toBe("device");
  });
});

describe("probeBrowserReachable (#3194)", () => {
  beforeEach(() => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  });

  afterEach(() => {
    setReachabilityProbeUrl(null);
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("asks the registered API health URL", async () => {
    setReachabilityProbeUrl(() => "/api/v1/health");
    const fetchMock = vi.fn(async () => response(200, "application/json"));
    vi.stubGlobal("fetch", fetchMock);

    await expect(probeBrowserReachable()).resolves.toBe(true);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toMatch(/\/api\/v1\/health$/);
  });

  it("counts a host answer that the server is down as unreachable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(503, "text/html")),
    );
    await expect(probeBrowserReachable()).resolves.toBe(false);
  });

  it("counts the app's own JSON 503 and a 500 as reachable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(503, "application/json")),
    );
    await expect(probeBrowserReachable()).resolves.toBe(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(500, "text/html")),
    );
    await expect(probeBrowserReachable()).resolves.toBe(true);
  });

  it("counts a server that does not answer in time as unreachable", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", hangingFetch());
    const result = probeBrowserReachable();
    await vi.advanceTimersByTimeAsync(REACHABILITY_PROBE_TIMEOUT_MS);
    await expect(result).resolves.toBe(false);
  });
});

describe("withResponseHeadersTimeout (#3194)", () => {
  afterEach(() => vi.useRealTimers());

  it("fails a request without response headers like a network failure", async () => {
    vi.useFakeTimers();
    const send = hangingFetch();
    const result = withResponseHeadersTimeout((init) => send("/x", init), {}, 1_000);
    const assertion = expect(result).rejects.toSatisfy(isServerUnreachableError);
    await vi.advanceTimersByTimeAsync(1_000);
    await assertion;
  });

  it("keeps the caller's abort an abort", async () => {
    const send = hangingFetch();
    const controller = new AbortController();
    const result = withResponseHeadersTimeout(
      (init) => send("/x", init),
      { signal: controller.signal },
      1_000,
    );
    controller.abort();
    const error = await result.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DOMException);
    expect((error as DOMException).name).toBe("AbortError");
    expect(isServerUnreachableError(error)).toBe(false);
  });

  it("stops timing once the headers arrive", async () => {
    vi.useFakeTimers();
    const ok = response(200);
    const result = await withResponseHeadersTimeout(async () => ok, {}, 1_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(result).toBe(ok);
  });
});

describe("reportServerOutage (#3194)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(503, "text/html")),
    );
  });

  afterEach(() => {
    resetConnectivityHubForTests();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("takes the tab offline at once, even while push is healthy", async () => {
    const unsubscribe = subscribeBrowserOnline(() => undefined);
    reportReachability(true);
    setPushHealthy(true);
    expect(getConnectivitySnapshot()).toBe(true);

    // One failed push round only counts while push is healthy...
    reportReachability(false);
    expect(getConnectivitySnapshot()).toBe(true);
    // ...but the host saying the server is down is proof.
    reportServerOutage();
    expect(getConnectivitySnapshot()).toBe(false);
    unsubscribe();
  });

  it("comes back when the server answers again", async () => {
    const unsubscribe = subscribeBrowserOnline(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    reportServerOutage();
    expect(getConnectivitySnapshot()).toBe(false);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(200, "application/json")),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getConnectivitySnapshot()).toBe(true);
    unsubscribe();
  });
});
