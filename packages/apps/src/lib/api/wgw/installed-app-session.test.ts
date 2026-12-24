// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/wgw/http", () => ({
  wgwApiBaseUrl: vi.fn(() => "/api/v1"),
  wgwApplyMemberTokens: vi.fn(),
  wgwHasAuthenticatedSession: vi.fn(() => false),
  wgwLiveApiEnabled: vi.fn(() => true),
}));
vi.mock("@/lib/api/wgw/logged-out-marker", () => ({ readLoggedOutMarker: vi.fn(() => false) }));
vi.mock("@/lib/offline/core/browser-online", () => ({ readBrowserOnline: vi.fn(() => true) }));

import {
  wgwApplyMemberTokens,
  wgwHasAuthenticatedSession,
  wgwLiveApiEnabled,
} from "@/lib/api/wgw/http";
import { readLoggedOutMarker } from "@/lib/api/wgw/logged-out-marker";
import { readBrowserOnline } from "@/lib/offline/core/browser-online";
import {
  resetInstalledAppSessionForTests,
  wgwRestoreInstalledAppSession,
  wgwRunsAsInstalledApp,
} from "@/lib/api/wgw/installed-app-session";

const tokens = { access_token: "a.b.c", expires_in: 3600, refresh_expires_in: 1209600 };

function setStandalone(standalone: boolean): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({ matches: standalone && query === "(display-mode: standalone)" })),
  );
}

describe("wgwRestoreInstalledAppSession", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetInstalledAppSessionForTests();
    vi.mocked(wgwHasAuthenticatedSession).mockReturnValue(false);
    vi.mocked(wgwLiveApiEnabled).mockReturnValue(true);
    vi.mocked(wgwApplyMemberTokens).mockReset();
    vi.mocked(readLoggedOutMarker).mockReturnValue(false);
    vi.mocked(readBrowserOnline).mockReturnValue(true);
    fetchMock = vi.fn(async () => new Response(JSON.stringify(tokens), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    setStandalone(true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("forks a session of its own from the copied cookie", async () => {
    vi.mocked(wgwApplyMemberTokens).mockImplementation(() => {
      vi.mocked(wgwHasAuthenticatedSession).mockReturnValue(true);
    });

    await expect(wgwRestoreInstalledAppSession()).resolves.toBe(true);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/v1/auth/fork");
    expect(init).toMatchObject({ method: "POST", credentials: "same-origin" });
    expect(wgwApplyMemberTokens).toHaveBeenCalledWith(tokens);
  });

  it("does nothing in a browser tab", async () => {
    setStandalone(false);

    await expect(wgwRestoreInstalledAppSession()).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does nothing in a mock build", async () => {
    vi.mocked(wgwLiveApiEnabled).mockReturnValue(false);

    await expect(wgwRestoreInstalledAppSession()).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does nothing after the user signed out", async () => {
    vi.mocked(readLoggedOutMarker).mockReturnValue(true);

    await expect(wgwRestoreInstalledAppSession()).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("gives up on a call that never answers so the app can render", async () => {
    vi.useFakeTimers();
    try {
      let timeoutMs = 0;
      vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
        timeoutMs = ms;
        const controller = new AbortController();
        setTimeout(() => controller.abort(), ms);
        return controller.signal;
      });
      fetchMock.mockImplementation(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () =>
              reject(new DOMException("", "TimeoutError")),
            );
          }),
      );

      const result = wgwRestoreInstalledAppSession();
      await vi.advanceTimersByTimeAsync(60_000);

      await expect(result).resolves.toBe(false);
      expect(timeoutMs).toBeGreaterThan(0);
      expect(timeoutMs).toBeLessThan(60_000);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it("does not spend its one try while offline", async () => {
    vi.mocked(readBrowserOnline).mockReturnValue(false);
    await expect(wgwRestoreInstalledAppSession()).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    vi.mocked(readBrowserOnline).mockReturnValue(true);
    vi.mocked(wgwApplyMemberTokens).mockImplementation(() => {
      vi.mocked(wgwHasAuthenticatedSession).mockReturnValue(true);
    });
    await expect(wgwRestoreInstalledAppSession()).resolves.toBe(true);
  });

  it("falls back to the form once when the copy is refused", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ code: "unauthorized" }), { status: 401 }),
    );

    await expect(wgwRestoreInstalledAppSession()).resolves.toBe(false);
    await expect(wgwRestoreInstalledAppSession()).resolves.toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(wgwApplyMemberTokens).not.toHaveBeenCalled();
  });

  it("treats a network failure as signed out", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));

    await expect(wgwRestoreInstalledAppSession()).resolves.toBe(false);
  });

  it("skips the call when a session already exists", async () => {
    vi.mocked(wgwHasAuthenticatedSession).mockReturnValue(true);

    await expect(wgwRestoreInstalledAppSession()).resolves.toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("wgwRunsAsInstalledApp", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (window.navigator as Navigator & { standalone?: boolean }).standalone;
  });

  it("reads the standalone display mode", () => {
    setStandalone(true);
    expect(wgwRunsAsInstalledApp()).toBe(true);
    setStandalone(false);
    expect(wgwRunsAsInstalledApp()).toBe(false);
  });

  it("reads navigator.standalone on iOS", () => {
    setStandalone(false);
    Object.defineProperty(window.navigator, "standalone", { value: true, configurable: true });
    expect(wgwRunsAsInstalledApp()).toBe(true);
  });
});
