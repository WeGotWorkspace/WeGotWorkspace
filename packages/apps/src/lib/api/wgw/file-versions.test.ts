import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createNamedFileVersion,
  fetchFileVersionContent,
  fetchFileVersions,
  FileVersionsRequestError,
  resetFileVersionBlobIdsForTests,
  uploadFileVersionCheckpoints,
} from "@/lib/api/wgw/file-versions";
import { renameFileVersion, restoreFileVersionOnServer } from "@/lib/api/wgw/file-versions-panel";
import { JmapMethodError, VERSIONS_CAPABILITY } from "@/lib/jmap-client";

/**
 * Version history over JMAP (#3225): which calls each action sends, how a
 * page maps to `position`/`total`, and how errors keep the server's status
 * and code.
 */
const { request, call, wgwFetch } = vi.hoisted(() => ({
  request: vi.fn(),
  call: vi.fn(),
  wgwFetch: vi.fn(),
}));

vi.mock("@/lib/api/wgw/drive-jmap", () => ({
  driveJmapSession: async () => ({
    accountId: "bob",
    downloadUrl: "/api/v1/jmap/download/{accountId}/{blobId}/{name}?type={type}",
    client: { request, call },
  }),
  expandJmapUrl: (template: string, vars: Record<string, string>) =>
    template.replace(/\{(\w+)\}/g, (_: string, key: string) => encodeURIComponent(vars[key] ?? "")),
  toApiRelativePath: (url: string) => url.replace(/^\/api\/v1/, ""),
}));

vi.mock("@/lib/api/wgw/http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/wgw/http")>()),
  wgwFetch,
}));

function version(versionId: string, blobId = `fvb-${versionId}-0000000000000000`) {
  return { id: versionId, versionId, nodeId: "fn-1", blobId, label: "edit" };
}

function pageResponse(ids: string[], total: number) {
  return {
    methodResponses: [
      ["FileVersion/query", { ids, total, position: 0 }, "q"],
      ["FileVersion/get", { list: ids.map((id) => version(id)), notFound: [] }, "g"],
    ],
  };
}

describe("file versions over JMAP", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetFileVersionBlobIdsForTests();
  });

  it("lists one page with FileVersion/query and get, and pages by position", async () => {
    request.mockResolvedValueOnce(pageResponse(["v3", "v2"], 3));

    await expect(fetchFileVersions("fn-1", { before: "4", limit: 2 })).resolves.toEqual({
      versions: [version("v3"), version("v2")],
      nextBefore: null,
    });
    const [calls, using] = request.mock.calls[0]!;
    expect(using).toContain(VERSIONS_CAPABILITY);
    expect(calls[0]).toEqual([
      "FileVersion/query",
      { accountId: "bob", filter: { nodeId: "fn-1" }, position: 4, limit: 2 },
      "q",
    ]);
    expect(calls[1][0]).toBe("FileVersion/get");
    expect(calls[1][1]["#ids"]).toEqual({ resultOf: "q", name: "FileVersion/query", path: "/ids" });
  });

  it("returns the next position while the total is not reached", async () => {
    request.mockResolvedValueOnce(pageResponse(["v3", "v2"], 5));

    await expect(fetchFileVersions("fn-1", { limit: 2 })).resolves.toMatchObject({
      nextBefore: "2",
    });
  });

  it("reads a page longer than one get allows in gets of at most 500 ids, in query order", async () => {
    const ids = Array.from({ length: 501 }, (_, i) => `v${i}`);
    request.mockResolvedValueOnce({
      methodResponses: [["FileVersion/query", { ids, total: 501, position: 0 }, "q"]],
    });
    call.mockImplementation(async (_method: string, args: { ids: string[] }) => ({
      list: [...args.ids].reverse().map((id) => version(id)),
      notFound: [],
    }));

    const page = await fetchFileVersions("fn-1", { limit: 501 });

    expect(request.mock.calls[0]![0]).toHaveLength(1);
    expect(call.mock.calls.map(([method, args]) => [method, args.ids.length])).toEqual([
      ["FileVersion/get", 500],
      ["FileVersion/get", 1],
    ]);
    expect(page.versions.map((v) => v.versionId)).toEqual(ids);
    expect(page.nextBefore).toBeNull();
  });

  it("reads content from the blob of a listed version, keeping a byte order mark", async () => {
    request.mockResolvedValueOnce(pageResponse(["v1"], 1));
    await fetchFileVersions("fn-1");
    const bytes = new TextEncoder().encode("\uFEFFa,b\n");
    wgwFetch.mockResolvedValueOnce(new Response(bytes, { status: 200 }));

    await expect(fetchFileVersionContent("v1")).resolves.toBe("\uFEFFa,b\n");
    expect(call).not.toHaveBeenCalled();
    expect(wgwFetch).toHaveBeenCalledWith(
      "/jmap/download/bob/fvb-v1-0000000000000000/version.txt?type=text%2Fplain",
      {},
    );
  });

  it("looks up the blob of a version it has not listed, and drops the mark when asked", async () => {
    call.mockResolvedValueOnce({ list: [version("v9", "fvb-v9-1111111111111111")] });
    wgwFetch.mockResolvedValueOnce(new Response("\uFEFF# Title\n", { status: 200 }));

    await expect(fetchFileVersionContent("v9", undefined, { keepBom: false })).resolves.toBe(
      "# Title\n",
    );
    expect(call).toHaveBeenCalledWith(
      "FileVersion/get",
      { accountId: "bob", ids: ["v9"], properties: ["versionId", "blobId"] },
      { using: expect.arrayContaining([VERSIONS_CAPABILITY]) },
    );
  });

  it("turns a refused download into a not_found error", async () => {
    call.mockResolvedValueOnce({ list: [version("v9")] });
    wgwFetch.mockResolvedValueOnce(new Response("{}", { status: 404 }));

    await expect(fetchFileVersionContent("v9")).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    });
  });

  it("asks FileVersion/get again once when a remembered blob answers 404", async () => {
    request.mockResolvedValueOnce(pageResponse(["v1"], 1));
    await fetchFileVersions("fn-1");
    call.mockResolvedValueOnce({ list: [version("v1", "fvb-v1-2222222222222222")] });
    wgwFetch
      .mockResolvedValueOnce(new Response("{}", { status: 404 }))
      .mockResolvedValueOnce(new Response("new text", { status: 200 }));

    await expect(fetchFileVersionContent("v1")).resolves.toBe("new text");
    expect(wgwFetch).toHaveBeenLastCalledWith(
      "/jmap/download/bob/fvb-v1-2222222222222222/version.txt?type=text%2Fplain",
      {},
    );
  });

  it("keeps the status, code and head of a rebase conflict", async () => {
    call.mockRejectedValueOnce(
      new JmapMethodError("FileVersion/importCheckpoints", "c1", {
        type: "conflict",
        status: 409,
        code: "base_missing",
        headVersionId: "v7",
      }),
    );

    const error = await uploadFileVersionCheckpoints({
      nodeId: "fn-1",
      baseVersionId: "v1",
      baseSha256: "0".repeat(64),
      checkpoints: [],
    } as never).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FileVersionsRequestError);
    expect(error).toMatchObject({ status: 409, code: "base_missing", headVersionId: "v7" });
  });

  it("maps a notFound method error without extras to 404 not_found", async () => {
    call.mockRejectedValueOnce(
      new JmapMethodError("FileVersion/restore", "c1", { type: "notFound" }),
    );

    await expect(restoreFileVersionOnServer("v1")).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    });
  });

  it("names a version with FileVersion/set create and reports a set error", async () => {
    call.mockResolvedValueOnce({ created: { named: version("v5") } });
    await expect(createNamedFileVersion("fn-1", "Draft")).resolves.toEqual(version("v5"));
    expect(call).toHaveBeenCalledWith(
      "FileVersion/set",
      { accountId: "bob", create: { named: { nodeId: "fn-1", name: "Draft" } } },
      expect.anything(),
    );

    call.mockResolvedValueOnce({
      notCreated: { named: { type: "rateLimit", status: 429, code: "rate_limited" } },
    });
    await expect(createNamedFileVersion("fn-1", "Draft")).rejects.toMatchObject({
      status: 429,
      code: "rate_limited",
    });
  });

  it("renames with FileVersion/set update and reads the record back", async () => {
    request.mockResolvedValueOnce({
      methodResponses: [
        ["FileVersion/set", { updated: { v5: null } }, "s"],
        ["FileVersion/get", { list: [{ ...version("v5"), name: "Final" }] }, "g"],
      ],
    });

    await expect(renameFileVersion("v5", "Final")).resolves.toMatchObject({ name: "Final" });
    expect(request.mock.calls[0]![0][0]).toEqual([
      "FileVersion/set",
      { accountId: "bob", update: { v5: { name: "Final" } } },
      "s",
    ]);
  });

  it("restores with FileVersion/restore", async () => {
    call.mockResolvedValueOnce({ restored: version("v8"), beforeRestoreVersionId: "v6" });

    await expect(restoreFileVersionOnServer("v2")).resolves.toEqual({
      restored: version("v8"),
      beforeRestoreVersionId: "v6",
    });
    expect(call).toHaveBeenCalledWith(
      "FileVersion/restore",
      { accountId: "bob", id: "v2" },
      expect.anything(),
    );
  });
});
