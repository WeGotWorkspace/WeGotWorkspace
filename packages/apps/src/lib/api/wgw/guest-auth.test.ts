/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  forgetAccountOrigin,
  isExternalAccount,
  rememberAccountOrigin,
} from "@/lib/api/wgw/external-account";
import { liveGuestAuthOperations } from "@/lib/api/wgw/guest-auth";

vi.mock("@/lib/api/wgw/http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/wgw/http")>()),
  wgwLiveApiEnabled: () => true,
  wgwApiBaseUrl: () => "http://api.test",
  wgwApplyMemberTokens: vi.fn(),
}));

function respond(status: number, body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(body), { status })),
  );
}

describe("guest sign-in remembers the account origin", () => {
  beforeEach(() => {
    forgetAccountOrigin();
    rememberAccountOrigin("local");
  });
  afterEach(() => {
    forgetAccountOrigin();
    vi.unstubAllGlobals();
  });

  it("after accepting an invitation", async () => {
    expect(isExternalAccount()).toBe(false);
    respond(200, { share: { path: "/a/b.md" } });
    await liveGuestAuthOperations.acceptInvitation("t".repeat(64));
    expect(isExternalAccount()).toBe(true);
  });

  it("after a sign-in link", async () => {
    expect(isExternalAccount()).toBe(false);
    respond(200, {});
    await liveGuestAuthOperations.signInWithLink("t".repeat(64));
    expect(isExternalAccount()).toBe(true);
  });

  it("not when the request fails", async () => {
    respond(410, { code: "invite_expired" });
    await expect(liveGuestAuthOperations.signInWithLink("t")).rejects.toThrow();
    expect(isExternalAccount()).toBe(false);
  });
});

describe("failure mapping", () => {
  it.each([
    [409, "existing_account", "existing_account"],
    [409, "invite_dormant", "dormant"],
    [409, undefined, "dormant"],
  ] as const)("maps %s %s to %s", async (status, code, reason) => {
    respond(status, code ? { code } : {});
    await expect(liveGuestAuthOperations.acceptInvitation("t")).rejects.toMatchObject({ reason });
  });
});
