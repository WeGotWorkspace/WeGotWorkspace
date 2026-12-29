// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveSettingsProfile } from "@/lib/api/wgw/settings";
import { resetWgwSessionStateForTests } from "@/lib/api/wgw/http";

const ACCESS_TOKEN_KEY = "wgw.api.access_token";
const SESSION_KIND_KEY = "wgw.api.session_kind";
const ACCESS_EXPIRES_AT_KEY = "wgw.api.access_expires_at";
const REFRESH_EXPIRES_AT_KEY = "wgw.api.refresh_expires_at";

const originalFetch = globalThis.fetch;

function base64url(value: string): string {
  const encoded = btoa(unescape(encodeURIComponent(value)));
  return encoded.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function makeJwt(exp: number): string {
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64url(JSON.stringify({ exp, sub: "alice" }));
  return `${header}.${payload}.signature`;
}

function installSession(sessionKind: "member" | "guest" = "member"): void {
  const expiresAt = Date.now() + 60 * 60_000;
  window.localStorage.setItem(ACCESS_TOKEN_KEY, makeJwt(Math.floor(Date.now() / 1_000) + 3600));
  window.localStorage.setItem(SESSION_KIND_KEY, sessionKind);
  window.localStorage.setItem(ACCESS_EXPIRES_AT_KEY, String(expiresAt));
  window.localStorage.setItem(REFRESH_EXPIRES_AT_KEY, String(expiresAt));
}

/** Access token still valid, but inside the 180s client refresh margin. */
function installSessionInsideRefreshMargin(): void {
  const accessTtlMs = 60_000;
  const expiresAt = Date.now() + accessTtlMs;
  window.localStorage.setItem(ACCESS_TOKEN_KEY, makeJwt(Math.floor(Date.now() / 1_000) + 60));
  window.localStorage.setItem(SESSION_KIND_KEY, "member");
  window.localStorage.setItem(ACCESS_EXPIRES_AT_KEY, String(expiresAt));
  window.localStorage.setItem(REFRESH_EXPIRES_AT_KEY, String(Date.now() + 14 * 24 * 60 * 60_000));
}

/** `UserSettings/set` then `UserSettings/get` in one JMAP answer (#3221); `refused` is a SetError. */
function settingsSetResponse(refused?: Record<string, unknown>): Response {
  const set = refused
    ? { notUpdated: { singleton: refused } }
    : { updated: { singleton: null }, newState: "s2" };
  const object = {
    id: "singleton",
    username: "alice",
    displayName: "Alice Example",
    email: "alice@example.test",
    groups: [],
    logoutUrl: "/api/v1/auth/logout",
    mcpEnabled: false,
  };
  return new Response(
    JSON.stringify({
      methodResponses: [
        ["UserSettings/set", set, "set"],
        ["UserSettings/get", { state: "s2", list: [object] }, "get"],
      ],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

/** The patch the save sent as the update of `singleton`. */
function profileRequestBody(fetchMock: ReturnType<typeof vi.fn>): Record<string, unknown> {
  const call = fetchMock.mock.calls.find((entry) => String(entry[0]).endsWith("/jmap"));
  expect(call).toBeTruthy();
  const body = JSON.parse(String((call?.[1] as RequestInit).body)) as {
    using: string[];
    methodCalls: [string, { accountId: string; update: { singleton: Record<string, unknown> } }][];
  };
  expect(body.using).toContain("urn:wgw:jmap:settings");
  expect(body.methodCalls[0]?.[0]).toBe("UserSettings/set");
  expect(body.methodCalls[0]?.[1].accountId).toBe("alice");
  return body.methodCalls[0]?.[1].update.singleton ?? {};
}

beforeEach(() => {
  window.localStorage.clear();
  resetWgwSessionStateForTests();
  vi.restoreAllMocks();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetWgwSessionStateForTests();
  window.localStorage.clear();
});

describe("saveSettingsProfile", () => {
  it("sends the profile body without a refresh token when the password changes", async () => {
    installSession("member");
    const fetchMock = vi.fn(async () => settingsSetResponse());
    globalThis.fetch = fetchMock as typeof fetch;

    await saveSettingsProfile({
      displayName: "Alice Example",
      password: "newpassword12",
      currentPassword: "secret",
    });

    const body = profileRequestBody(fetchMock);
    expect(body).toMatchObject({
      displayName: "Alice Example",
      password: "newpassword12",
      currentPassword: "secret",
    });
    expect(body).not.toHaveProperty("refreshToken");
  });

  it("omits refreshToken when the password is unchanged", async () => {
    installSession("member");
    const fetchMock = vi.fn(async () => settingsSetResponse());
    globalThis.fetch = fetchMock as typeof fetch;

    await saveSettingsProfile({
      displayName: "Alice Example",
      email: "alice@example.test",
    });

    const body = profileRequestBody(fetchMock);
    expect(body).toMatchObject({
      displayName: "Alice Example",
      email: "alice@example.test",
    });
    expect(body).not.toHaveProperty("refreshToken");
  });

  it("sends nothing for a share-link guest session: it has no account to save", async () => {
    installSession("guest");
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => settingsSetResponse());
    globalThis.fetch = fetchMock as typeof fetch;

    await expect(
      saveSettingsProfile({
        displayName: "Guest",
        password: "newpassword12",
        currentPassword: "secret",
      }),
    ).rejects.toMatchObject({ status: 401 });
    expect(fetchMock.mock.calls.some((entry) => String(entry[0]).endsWith("/jmap"))).toBe(false);
  });

  it.each([
    [
      {
        type: "forbidden",
        code: "current_password_invalid",
        description: "Current password is incorrect.",
      },
      403,
      "current_password_invalid",
    ],
    [
      {
        type: "invalidProperties",
        code: "bad_request",
        properties: ["email"],
        description: "That email address is already in use by another account.",
      },
      400,
      "bad_request",
    ],
    [
      {
        type: "rateLimit",
        code: "throttled",
        retryAfter: 60,
        description: "Too many login attempts.",
      },
      429,
      "throttled",
    ],
  ])(
    "throws a refusal with the status and code the REST call used (%o)",
    async (refused, status, code) => {
      installSession("member");
      globalThis.fetch = vi.fn(async () => settingsSetResponse(refused)) as typeof fetch;

      await expect(
        saveSettingsProfile({ email: "x@example.test", currentPassword: "y" }),
      ).rejects.toMatchObject({
        status,
        code,
        message: refused.description,
      });
    },
  );

  it("refreshes inside the access-token margin and still omits refreshToken", async () => {
    installSessionInsideRefreshMargin();
    const rotatedAccess = makeJwt(Math.floor(Date.now() / 1_000) + 3600);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/auth/refresh")) {
        return new Response(
          JSON.stringify({
            access_token: rotatedAccess,
            expires_in: 3600,
            refreshExpiresIn: 1209600,
            token_type: "Bearer",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/jmap")) return settingsSetResponse();
      return new Response("unexpected", { status: 500 });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    await saveSettingsProfile({
      displayName: "Alice Example",
      password: "newpassword12",
      currentPassword: "secret",
    });

    const body = profileRequestBody(fetchMock);
    expect(body).toMatchObject({
      displayName: "Alice Example",
      password: "newpassword12",
      currentPassword: "secret",
    });
    expect(body).not.toHaveProperty("refreshToken");
  });
});
