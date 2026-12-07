import { describe, expect, it } from "vitest";
import { isPwaNavigateFallbackDenied } from "@/lib/offline/core/pwa-navigate-fallback-denylist";

describe("isPwaNavigateFallbackDenied", () => {
  it("lets SPA routes use the index.html navigation fallback", () => {
    expect(isPwaNavigateFallbackDenied("/drive")).toBe(false);
    expect(isPwaNavigateFallbackDenied("/settings/assistants")).toBe(false);
  });

  it("sends MCP OAuth consent and discovery to the network", () => {
    expect(
      isPwaNavigateFallbackDenied(
        "/oauth/authorize?response_type=code&client_id=https%3A%2F%2Fclaude.ai%2Foauth%2Fmcp-oauth-client-metadata",
      ),
    ).toBe(true);
    expect(isPwaNavigateFallbackDenied("/oauth/session")).toBe(true);
    expect(isPwaNavigateFallbackDenied("/mcp")).toBe(true);
    expect(isPwaNavigateFallbackDenied("/.well-known/oauth-authorization-server")).toBe(true);
    expect(isPwaNavigateFallbackDenied("/.well-known/oauth-protected-resource/mcp")).toBe(true);
  });

  it("sends workspace sign-in provider endpoints to the network", () => {
    expect(isPwaNavigateFallbackDenied("/oidc/authorize?client_id=x&response_type=code")).toBe(
      true,
    );
    expect(isPwaNavigateFallbackDenied("/oidc/logout?id_token_hint=x")).toBe(true);
    expect(isPwaNavigateFallbackDenied("/.well-known/openid-configuration")).toBe(true);
    expect(isPwaNavigateFallbackDenied("/oidc-notes")).toBe(false);
  });

  it("sends the MCP OAuth sign-in step to the network", () => {
    expect(isPwaNavigateFallbackDenied("/login?return=%2Foauth%2Fauthorize&intent=abc")).toBe(true);
    expect(isPwaNavigateFallbackDenied("/login?return=/oauth/authorize&intent=abc")).toBe(true);
    expect(isPwaNavigateFallbackDenied("/login?intent=abc&return=%2Foauth%2Fauthorize")).toBe(true);
    expect(isPwaNavigateFallbackDenied("/login")).toBe(false);
    expect(isPwaNavigateFallbackDenied("/login?return=%2Fdrive")).toBe(false);
  });

  it("keeps existing API and apps aliases on the network", () => {
    expect(isPwaNavigateFallbackDenied("/api/v1/health")).toBe(true);
    expect(isPwaNavigateFallbackDenied("/apps/shell/index.html")).toBe(true);
  });
});
