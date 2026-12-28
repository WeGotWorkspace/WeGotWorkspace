import { beforeEach, describe, expect, it, vi } from "vitest";
import { createWgwAppPasswordOperations } from "@/lib/api/wgw/app-passwords";
import { fetchWgwUnifiedSearch } from "@/lib/api/wgw/search";
import { listSettingsMcpGrants } from "@/lib/api/wgw/settings";

/**
 * List responses carry their items in `list` (#3120). The fakes send only `list`, so a
 * reader that still reads an old key (`grants`, `appPasswords`, `data.results`) fails
 * here. Version history pages over JMAP (#3225): see `file-versions.test.ts`.
 */
const { wgwFetch, wgwReadJson } = vi.hoisted(() => ({
  wgwFetch: vi.fn(),
  wgwReadJson: vi.fn(),
}));

vi.mock("@/lib/api/wgw/http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/wgw/http")>()),
  wgwFetch,
  wgwReadJson,
}));

function mockOkJson(payload: unknown): void {
  wgwFetch.mockResolvedValueOnce({ ok: true, status: 200 });
  wgwReadJson.mockResolvedValueOnce(payload);
}

describe("list response readers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("GET /search/results reads the top-level list and paging fields", async () => {
    const result = { id: 7, sourceType: "file", sourceKey: "users/bob/a.md", title: "a.md" };
    const filters = { categories: ["document"], pathPrefix: "users/bob" };
    mockOkJson({
      list: [result],
      query: "a",
      limit: 20,
      offset: 40,
      hasMore: true,
      nextCursor: "next-page",
      sources: ["files"],
      filters,
    });

    await expect(
      fetchWgwUnifiedSearch({ q: "a", limit: 20, cursor: "this-page" }),
    ).resolves.toEqual({
      query: "a",
      limit: 20,
      nextCursor: "next-page",
      sources: ["files"],
      filters,
      results: [result],
    });
    expect(wgwFetch).toHaveBeenCalledWith("/search/results?q=a&limit=20&cursor=this-page", {
      method: "GET",
      signal: undefined,
    });
  });

  it("GET /settings/mcp-grants reads list", async () => {
    const grant = { clientId: "abc", clientName: "Claude" };
    mockOkJson({ list: [grant] });

    await expect(listSettingsMcpGrants()).resolves.toEqual([grant]);
  });

  it("GET /settings/app-passwords reads list", async () => {
    const password = { id: 1, name: "Calendar" };
    mockOkJson({ list: [password] });

    await expect(createWgwAppPasswordOperations().list()).resolves.toEqual([password]);
  });
});
