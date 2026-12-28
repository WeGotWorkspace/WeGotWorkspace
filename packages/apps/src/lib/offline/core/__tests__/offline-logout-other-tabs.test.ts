// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetWgwSessionStateForTests, wgwLogout } from "@/lib/api/wgw/http";

const tabs = vi.hoisted(() => ({ ids: [] as string[], acked: false }));
vi.mock("@/lib/offline/core/memory-tab-presence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/offline/core/memory-tab-presence")>()),
  otherMemoryTabIds: async () => tabs.ids,
}));
vi.mock("@/lib/offline/core/memory-wipe-broadcast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/offline/core/memory-wipe-broadcast")>()),
  wipeMemoryInOtherTabs: async () => tabs.acked,
}));

const LOGGED_OUT_KEY = "wgw.api.logged_out";
const originalFetch = globalThis.fetch;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubEnv("VITE_WGW_USE_LIVE_API", "1");
  window.localStorage.clear();
  window.localStorage.setItem("wgw.api.session_kind", "member");
  window.localStorage.setItem("wgw.api.access_token", "a.b.c");
  resetWgwSessionStateForTests();
  tabs.ids = [];
  tabs.acked = false;
  fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  vi.unstubAllEnvs();
  globalThis.fetch = originalFetch;
  resetWgwSessionStateForTests();
  window.localStorage.clear();
});

describe("wgwLogout with another tab holding memory", () => {
  it("does not revoke, and lets sign-out be retried, while a tab stays announced and does not ack", async () => {
    tabs.ids = ["other-tab"];
    await expect(wgwLogout()).rejects.toThrow();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(LOGGED_OUT_KEY)).toBeNull();
    expect(window.localStorage.getItem("wgw.api.access_token")).toBe("a.b.c");
  });

  it("goes on when the tab that did not ack has closed meanwhile", async () => {
    await expect(wgwLogout()).resolves.toBeUndefined();
    expect(window.localStorage.getItem(LOGGED_OUT_KEY)).toBe("1");
  });
});
