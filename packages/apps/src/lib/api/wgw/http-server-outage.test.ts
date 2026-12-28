// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServerUnavailableError } from "@/lib/api/api-error";
import { RESPONSE_HEADERS_TIMEOUT_MS } from "@/lib/api/wgw/response-headers-timeout";
import {
  isServerUnreachableError,
  resetConnectivityHubForTests,
} from "@/lib/offline/core/browser-online";
import { resetAuthRefreshLockForTests } from "./auth-refresh-lock";
import { uploadJmapPart } from "./drive-blob-jmap";
import type { DriveJmapSession } from "./drive-jmap";
import {
  resetWgwSessionStateForTests,
  wgwFetch,
  wgwHasAuthenticatedSession,
  WgwSessionRenewalError,
} from "./http";

const originalFetch = globalThis.fetch;

function makeJwt(exp: number): string {
  const encode = (value: object) =>
    btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ exp })}.signature`;
}

function installSession(accessExpiresAt: number): void {
  window.localStorage.setItem("wgw.api.access_token", makeJwt(Math.floor(accessExpiresAt / 1_000)));
  window.localStorage.setItem("wgw.api.session_kind", "member");
  window.localStorage.setItem("wgw.api.access_expires_at", String(accessExpiresAt));
  window.localStorage.setItem("wgw.api.refresh_expires_at", String(Date.now() + 3_600_000));
}

function hostDown(status = 503): Response {
  return new Response("<html><body>Service Unavailable</body></html>", {
    status,
    headers: { "Content-Type": "text/html" },
  });
}

beforeEach(() => {
  vi.stubEnv("VITE_WGW_USE_LIVE_API", "1");
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  window.localStorage.clear();
  resetAuthRefreshLockForTests();
  resetWgwSessionStateForTests();
});

afterEach(() => {
  vi.unstubAllEnvs();
  globalThis.fetch = originalFetch;
  resetConnectivityHubForTests();
  resetAuthRefreshLockForTests();
  resetWgwSessionStateForTests();
  window.localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("wgwFetch during a server outage (#3194)", () => {
  it.each([502, 503, 504])("turns a host %i into ServerUnavailableError", async (status) => {
    installSession(Date.now() + 3_600_000);
    globalThis.fetch = vi.fn(async () => hostDown(status)) as typeof fetch;

    const error = await wgwFetch("/tasks").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ServerUnavailableError);
    expect((error as ServerUnavailableError).status).toBe(status);
    expect(isServerUnreachableError(error)).toBe(true);
  });

  it("returns the app's own JSON 503 and a 500 to the caller", async () => {
    installSession(Date.now() + 3_600_000);
    globalThis.fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: "busy", code: "lock_unavailable" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        }),
    ) as typeof fetch;
    await expect(wgwFetch("/tasks")).resolves.toHaveProperty("status", 503);

    globalThis.fetch = vi.fn(async () => hostDown(500)) as typeof fetch;
    await expect(wgwFetch("/tasks")).resolves.toHaveProperty("status", 500);
  });

  it("keeps the session when the refresh meets a server that is down", async () => {
    installSession(Date.now() - 60_000);
    globalThis.fetch = vi.fn(async () => hostDown()) as typeof fetch;

    const error = await wgwFetch("/tasks").catch((e: unknown) => e);

    expect(error).not.toBeInstanceOf(WgwSessionRenewalError);
    expect(isServerUnreachableError(error)).toBe(true);
    expect(wgwHasAuthenticatedSession()).toBe(true);
  });

  it("fails a read the server never answers like a network failure", async () => {
    vi.useFakeTimers();
    installSession(Date.now() + 3_600_000);
    globalThis.fetch = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
    ) as typeof fetch;

    const result = wgwFetch("/tasks").catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(RESPONSE_HEADERS_TIMEOUT_MS);

    expect(isServerUnreachableError(await result)).toBe(true);
  });

  function neverAnswers(): void {
    globalThis.fetch = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
    ) as typeof fetch;
  }

  it("fails a write the server never answers like a network failure", async () => {
    vi.useFakeTimers();
    installSession(Date.now() + 3_600_000);
    neverAnswers();

    const result = wgwFetch("/tasks/items/t1", { method: "PUT", body: "{}" }).catch(
      (e: unknown) => e,
    );
    await vi.advanceTimersByTimeAsync(RESPONSE_HEADERS_TIMEOUT_MS);

    expect(isServerUnreachableError(await result)).toBe(true);
  });

  it("keeps waiting for a request that opts out of the timeout", async () => {
    vi.useFakeTimers();
    installSession(Date.now() + 3_600_000);
    neverAnswers();

    let settled = false;
    void wgwFetch("/admin/updates/backups", { method: "POST", noResponseTimeout: true }).then(
      () => (settled = true),
      () => (settled = true),
    );
    await vi.advanceTimersByTimeAsync(RESPONSE_HEADERS_TIMEOUT_MS * 2);

    expect(settled).toBe(false);
  });

  it("keeps waiting for a Drive part sent without progress reporting", async () => {
    vi.useFakeTimers();
    installSession(Date.now() + 3_600_000);
    neverAnswers();

    const session = {
      accountId: "a1",
      uploadUrl: "/jmap/upload/{accountId}/",
    } as unknown as DriveJmapSession;
    let settled = false;
    void uploadJmapPart(session, new Blob(["x"]), { mediaType: "text/plain" }).then(
      () => (settled = true),
      () => (settled = true),
    );
    await vi.advanceTimersByTimeAsync(RESPONSE_HEADERS_TIMEOUT_MS * 2);

    expect(settled).toBe(false);
  });
});
