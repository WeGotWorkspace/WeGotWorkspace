import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createDriveShare,
  createDriveShareInvite,
  deleteDriveShare,
  deleteDriveShareInvite,
  fetchDriveShareAtPath,
  fetchDriveShareByPrincipal,
  fetchDriveSharedWithMe,
  patchDriveShare,
  revokeAllDrivePublicShares,
  searchDriveSharePrincipals,
} from "@/lib/api/wgw/drive-shares";

const { wgwFetch, wgwReadJson } = vi.hoisted(() => ({
  wgwFetch: vi.fn(),
  wgwReadJson: vi.fn(),
}));

vi.mock("@/lib/api/wgw/http", () => ({
  wgwFetch,
  wgwReadJson,
  wgwErrorMessageFromBody: (_body: string, status: number, statusText: string) =>
    `${status} ${statusText}`,
}));

function mockOkJson(payload: unknown): void {
  wgwFetch.mockResolvedValueOnce({ ok: true, status: 200 });
  wgwReadJson.mockResolvedValueOnce(payload);
}

describe("drive-shares client", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("GET shared-with-me sends no query and reads list", async () => {
    const entry = { path: "/a", time: 1_791_201_600, modifiedAt: "2026-10-05T12:00:00Z" };
    const row = { share: { path: "/users/alice/a" }, fileNodeId: "n1", entry };
    mockOkJson({ list: [row] });
    await expect(fetchDriveSharedWithMe()).resolves.toEqual([
      { ...row, entry: { path: "/a", time: 1_791_201_600 } },
    ]);
    expect(wgwFetch).toHaveBeenCalledWith("/files/shared-with-me", { signal: undefined });
  });

  it("GET shared-with-me takes an entry's time from the ISO modifiedAt", async () => {
    const entry = { path: "/a", time: 1, modifiedAt: "2026-10-05T12:00:00Z" };
    mockOkJson({ list: [{ share: { path: "/users/alice/a" }, fileNodeId: "n1", entry }] });
    const [row] = await fetchDriveSharedWithMe();
    expect(row?.entry.time).toBe(1_791_201_600);
  });

  it("GET at-path encodes the normalized virtual path", async () => {
    mockOkJson({ data: { path: "/users/demo.user/report.md" } });

    await fetchDriveShareAtPath("users/demo.user/report.md/");

    expect(wgwFetch).toHaveBeenCalledWith(
      "/files/shares/at-path?path=%2Fusers%2Fdemo.user%2Freport.md",
      { signal: undefined },
    );
  });

  it("GET by-principal includes principal and optional scope", async () => {
    const entry = { path: "/users/demo.user/report.md" };
    mockOkJson({ list: [entry], principal: "alice", queriedPrincipalType: "user" });

    await expect(fetchDriveShareByPrincipal("alice", "/users/demo.user")).resolves.toEqual({
      principal: "alice",
      queriedPrincipalType: "user",
      entries: [entry],
    });

    expect(wgwFetch).toHaveBeenCalledWith(
      "/files/shares/by-principal?principal=alice&scope=%2Fusers%2Fdemo.user",
      { signal: undefined },
    );
  });

  it("GET principals omits query when search is empty", async () => {
    const principal = { principal: "alice", type: "user" };
    mockOkJson({ list: [principal] });

    await expect(searchDriveSharePrincipals("   ")).resolves.toEqual([principal]);

    expect(wgwFetch).toHaveBeenCalledWith("/files/shares/principals", { signal: undefined });
  });

  it("POST create share sends JSON body", async () => {
    mockOkJson({
      data: {
        id: "share-1",
        path: "/users/demo.user/report.md",
        kind: "member",
        defaultAccess: "edit",
        hasPassword: false,
        myRights: {
          mayView: true,
          mayComment: true,
          mayReview: true,
          mayEditContent: true,
          mayManageStructure: true,
          mayShare: true,
        },
      },
    });

    await createDriveShare({
      path: "/users/demo.user/report.md",
      kind: "member",
      defaultAccess: "edit",
    });

    expect(wgwFetch).toHaveBeenCalledWith("/files/shares", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "/users/demo.user/report.md",
        kind: "member",
        defaultAccess: "edit",
      }),
      signal: undefined,
    });
  });

  it("PATCH share targets the share id path", async () => {
    mockOkJson({
      data: {
        id: "share-1",
        path: "/users/demo.user/report.md",
        kind: "member",
        defaultAccess: "view",
        hasPassword: false,
        myRights: {
          mayView: true,
          mayComment: true,
          mayReview: true,
          mayEditContent: true,
          mayManageStructure: true,
          mayShare: true,
        },
      },
    });

    await patchDriveShare("share-1", {
      updatedAt: "2026-07-01T10:00:00.000Z",
      defaultAccess: "view",
    });

    expect(wgwFetch).toHaveBeenCalledWith("/files/shares/share-1", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        updatedAt: "2026-07-01T10:00:00.000Z",
        defaultAccess: "view",
      }),
      signal: undefined,
    });
  });

  it("DELETE share and invite use encoded path segments", async () => {
    wgwFetch.mockResolvedValue({ ok: true, status: 200 });

    await deleteDriveShare("share-1");
    await deleteDriveShareInvite("share-1", "invite-1");

    expect(wgwFetch).toHaveBeenNthCalledWith(1, "/files/shares/share-1", {
      method: "DELETE",
      signal: undefined,
    });
    expect(wgwFetch).toHaveBeenNthCalledWith(2, "/files/shares/share-1/invites/invite-1", {
      method: "DELETE",
      signal: undefined,
    });
  });

  it("POST revoke-all public shares encodes the scope path", async () => {
    mockOkJson({ data: { revokedCount: 2, shareIds: ["a", "b"] } });

    await revokeAllDrivePublicShares("/users/demo.user/Projects");

    expect(wgwFetch).toHaveBeenCalledWith(
      "/files/shares/public/revoke-all?path=%2Fusers%2Fdemo.user%2FProjects",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        signal: undefined,
      },
    );
  });

  it("POST invite sends email and access in the body", async () => {
    mockOkJson({
      data: {
        id: "invite-1",
        email: "guest@example.com",
        access: "view",
        expiresAt: "2026-12-27T00:00:00.000Z",
        mailed: true,
        inviteLink: null,
        existingAccount: false,
      },
    });

    await createDriveShareInvite("share-1", {
      email: "guest@example.com",
      access: "view",
    });

    expect(wgwFetch).toHaveBeenCalledWith("/files/shares/share-1/invites", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "guest@example.com",
        access: "view",
      }),
      signal: undefined,
    });
  });

  it("a failed GET carries the HTTP status and keeps its message", async () => {
    wgwFetch.mockResolvedValueOnce(
      new Response("down", { status: 502, statusText: "Bad Gateway" }),
    );

    await expect(fetchDriveSharedWithMe()).rejects.toMatchObject({
      status: 502,
      message: "GET /files/shared-with-me failed (502): 502 Bad Gateway",
    });
  });
});
