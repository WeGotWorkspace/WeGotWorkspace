// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadCalendarDirectoryGroups } from "@/lib/api/wgw/calendar";
import {
  resetWgwSessionStateForTests,
  wgwFetchPrincipal,
  wgwSettingsStateRead,
  wgwUserSettingsRead,
} from "@/lib/api/wgw/http";
import { fetchSettingsLiveBootstrap, saveSettingsProfile } from "@/lib/api/wgw/settings";
import { resetCrossTabLockForTests } from "@/lib/cross-tab/cross-tab-lock";
import { resetConnectivityHubForTests, setPushHealthy } from "@/lib/offline/core/browser-online";

const originalFetch = globalThis.fetch;

function base64url(value: string): string {
  return btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function installSession(): void {
  const exp = Math.floor(Date.now() / 1_000) + 3600;
  const jwt = `${base64url('{"alg":"HS256"}')}.${base64url(JSON.stringify({ exp, sub: "alice" }))}.sig`;
  const at = Date.now() + 60 * 60_000;
  window.localStorage.setItem("wgw.api.access_token", jwt);
  window.localStorage.setItem("wgw.api.session_kind", "member");
  window.localStorage.setItem("wgw.api.access_expires_at", String(at));
  window.localStorage.setItem("wgw.api.refresh_expires_at", String(at));
}

/** The server's `UserSettings` singleton; `displayName` and the state move with each save. */
let server = { displayName: "Alice", state: "s1" };

const userSettings = () => ({
  id: "singleton",
  username: "alice",
  displayName: server.displayName,
  email: "alice@example.test",
  origin: "local",
  projectCollaborator: false,
  groups: [{ id: "g1", displayName: "Team", memberCount: 2, isTeamAdmin: false }],
  isAdmin: false,
  logoutUrl: "/api/v1/auth/logout",
  mcpEnabled: false,
  mfa: { enabled: false, recoveryCodesRemaining: 0 },
});

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

type Call = [string, Record<string, unknown>, string];

describe("one shared UserSettings read for settings and me (JMAP, #3221)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  const methods: string[] = [];
  const count = (method: string) => methods.filter((name) => name === method).length;

  beforeEach(() => {
    window.localStorage.clear();
    resetCrossTabLockForTests();
    resetConnectivityHubForTests();
    resetWgwSessionStateForTests();
    installSession();
    server = { displayName: "Alice", state: "s1" };
    methods.length = 0;
    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.endsWith("/jmap") || init?.method !== "POST") {
        return new Response("{}", { status: 404 });
      }
      const body = JSON.parse(String(init.body)) as { methodCalls: Call[] };
      const responses = body.methodCalls.map(([name, args, id]): Call => {
        methods.push(name);
        if (name === "UserSettings/set") {
          const patch = (args.update as { singleton: { displayName?: string } }).singleton;
          if (patch.displayName) server = { displayName: patch.displayName, state: "s2" };
          return [name, { updated: { singleton: null }, newState: server.state }, id];
        }
        return [name, { accountId: "alice", state: server.state, list: [userSettings()] }, id];
      });
      return json({ methodResponses: responses, sessionState: "x" });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
  });

  it("five concurrent app bootstraps cause one UserSettings/get and no REST read", async () => {
    await Promise.all([
      wgwFetchPrincipal(),
      wgwFetchPrincipal(),
      loadCalendarDirectoryGroups(),
      wgwFetchPrincipal(),
      fetchSettingsLiveBootstrap(),
    ]);
    await wgwFetchPrincipal();
    expect(count("UserSettings/get")).toBe(1);
    expect(fetchMock.mock.calls.every((call) => String(call[0]).endsWith("/jmap"))).toBe(true);
  });

  it("a settings write replaces the shared value for every later reader without a new read", async () => {
    expect((await fetchSettingsLiveBootstrap()).data.user.username).toBe("alice");
    const saved = await saveSettingsProfile({ displayName: "Alice B" });
    expect(saved.user.displayName).toBe("Alice B");
    // The set and its get travel in one request.
    expect(fetchMock).toHaveBeenCalledTimes(2);

    expect(await loadCalendarDirectoryGroups()).toHaveLength(1);
    expect((await wgwFetchPrincipal()).user.displayName).toBe("Alice B");
    expect(count("UserSettings/get")).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("while push is healthy the kept answer does not age out: an idle tab reads nothing", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    setPushHealthy(true);
    await wgwSettingsStateRead.read();
    vi.setSystemTime(Date.now() + 60 * 60_000);
    await wgwSettingsStateRead.read();
    await wgwFetchPrincipal();
    expect(count("UserSettings/get")).toBe(1);
  });

  it("while push is down the kept answer ages out after a minute, as before", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await wgwSettingsStateRead.read();
    vi.setSystemTime(Date.now() + 61_000);
    await wgwSettingsStateRead.read();
    expect(count("UserSettings/get")).toBe(2);
  });

  it("a push ring reads once for a new state, never for the state already kept", async () => {
    setPushHealthy(true);
    const heard: unknown[] = [];
    const stop = wgwSettingsStateRead.subscribe((json) => heard.push(json.user));
    await wgwSettingsStateRead.read();

    await wgwUserSettingsRead.refreshForState("s1");
    expect(count("UserSettings/get")).toBe(1);
    expect(heard).toEqual([]);

    server = { displayName: "Alice Elsewhere", state: "s3" };
    await wgwUserSettingsRead.refreshForState("s3");
    await wgwUserSettingsRead.refreshForState("s3");
    expect(count("UserSettings/get")).toBe(2);
    expect(heard).toEqual([
      { username: "alice", displayName: "Alice Elsewhere", email: "alice@example.test" },
    ]);
    expect((await wgwFetchPrincipal()).user.displayName).toBe("Alice Elsewhere");
    stop();
  });
});
