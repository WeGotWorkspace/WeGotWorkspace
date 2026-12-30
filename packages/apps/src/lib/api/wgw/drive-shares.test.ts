import { beforeEach, describe, expect, it, vi } from "vitest";
import { createWgwDriveShareOperations } from "@/lib/api/wgw/drive-shares";
import {
  FILE_SHARE_PAGE_SIZE,
  fetchDriveSharedWithMe,
  resetDriveSharesJmapClientForTests,
  createDriveShare,
  createDriveShareInvite,
  deleteDriveShare,
  deleteDriveShareInvite,
  fetchDriveShareAtPath,
  fetchDriveShareByPrincipal,
  patchDriveShare,
  resendDriveShareInvite,
  revokeAllDrivePublicShares,
  searchDriveSharePrincipals,
} from "@/lib/api/wgw/drive-share-jmap";
import {
  CORE_CAPABILITY,
  FILESHARE_CAPABILITY,
  JmapClient,
  type JmapRequest,
} from "@/lib/jmap-client";

const { wgwFetch, connectingDriveJmapClient } = vi.hoisted(() => ({
  wgwFetch: vi.fn(),
  connectingDriveJmapClient: vi.fn<() => Promise<unknown> | null>(() => null),
}));

vi.mock("@/lib/api/wgw/drive-jmap", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/wgw/drive-jmap")>()),
  connectingDriveJmapClient,
}));

vi.mock("@/lib/api/wgw/http", () => ({
  wgwFetch,
  wgwApiBaseUrl: () => "/api/v1",
  wgwReadJson: vi.fn(),
  wgwErrorMessageFromBody: (_body: string, status: number) => String(status),
}));

const ACCOUNT = "demo.user";

const RIGHTS = {
  mayView: true,
  mayComment: true,
  mayReview: true,
  mayEditContent: true,
  mayManageStructure: true,
  mayShare: true,
};

function ownerShare(extra: Record<string, unknown> = {}) {
  return {
    id: "share-1",
    path: "/users/demo.user/report.md",
    kind: "member",
    defaultAccess: "edit",
    hasPassword: false,
    myRights: RIGHTS,
    isOwner: true,
    viaGroup: null,
    entry: null,
    fileNodeId: null,
    invites: [],
    ...extra,
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function sessionBody() {
  return {
    capabilities: { [CORE_CAPABILITY]: { maxObjectsInGet: 500 }, [FILESHARE_CAPABILITY]: {} },
    accounts: {
      [ACCOUNT]: {
        name: ACCOUNT,
        isPersonal: true,
        isReadOnly: false,
        accountCapabilities: { [FILESHARE_CAPABILITY]: {} },
      },
    },
    primaryAccounts: { [FILESHARE_CAPABILITY]: ACCOUNT },
    username: ACCOUNT,
    apiUrl: "/api/v1/jmap",
    downloadUrl: "/api/v1/jmap/download/{accountId}/{blobId}/{name}",
    uploadUrl: "/api/v1/jmap/upload/{accountId}",
    eventSourceUrl: "/api/v1/jmap/eventsource",
    state: "s1",
  };
}

type Answer = (args: Record<string, unknown>) => [string, Record<string, unknown>];

/** Answers each method by name; records every JMAP request body. */
function serve(answers: Record<string, Answer>): JmapRequest[] {
  const requests: JmapRequest[] = [];
  wgwFetch.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/jmap/session") return json(sessionBody());
    if (path === "/jmap") {
      const body = JSON.parse(String(init?.body)) as JmapRequest;
      requests.push(body);
      return json({
        sessionState: "s1",
        methodResponses: body.methodCalls.map(([name, args, id]) => {
          const answer = answers[name];
          if (!answer) throw new Error(`unexpected ${name}`);
          const [responseName, responseArgs] = answer(args);
          return [responseName, responseArgs, id];
        }),
      });
    }
    throw new Error(`unexpected request ${path}`);
  });
  return requests;
}

function calls(requests: JmapRequest[]) {
  return requests.flatMap((request) => request.methodCalls.map(([name, args]) => [name, args]));
}

describe("drive-shares client over JMAP", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    connectingDriveJmapClient.mockReturnValue(null);
    resetDriveSharesJmapClientForTests();
  });

  it("shared-with-me is one FileShare query page with a back-referenced get", async () => {
    const entry = {
      path: "/a",
      name: "a",
      type: "file",
      time: 1,
      modifiedAt: "2026-10-05T12:00:00Z",
    };
    const requests = serve({
      "FileShare/query": () => ["FileShare/query", { ids: ["s1"], total: 1, queryState: "fs1-a" }],
      "FileShare/get": () => [
        "FileShare/get",
        {
          state: "fs1-a",
          notFound: [],
          list: [
            {
              ...ownerShare({ id: "s1", path: "/users/alice/a" }),
              isOwner: false,
              viaGroup: "team",
              entry,
              fileNodeId: "n1",
            },
          ],
        },
      ],
    });

    const [row] = await fetchDriveSharedWithMe();

    expect(requests).toHaveLength(1);
    expect(calls(requests)).toEqual([
      [
        "FileShare/query",
        {
          accountId: ACCOUNT,
          filter: { isOwner: false },
          position: 0,
          limit: FILE_SHARE_PAGE_SIZE,
        },
      ],
      [
        "FileShare/get",
        {
          accountId: ACCOUNT,
          "#ids": { resultOf: "q", name: "FileShare/query", path: "/ids" },
        },
      ],
    ]);
    expect(row?.share).not.toHaveProperty("isOwner");
    expect(row?.share).not.toHaveProperty("invites");
    expect(row?.share.path).toBe("/users/alice/a");
    expect(row?.viaGroup).toBe("team");
    expect(row?.fileNodeId).toBe("n1");
    // The entry's time comes from the ISO modifiedAt.
    expect(row?.entry?.time).toBe(1_791_201_600);
  });

  it("asks for the next page until total is reached", async () => {
    const all = Array.from({ length: FILE_SHARE_PAGE_SIZE + 3 }, (_, i) => `s${i}`);
    const requests = serve({
      "FileShare/query": (args) => {
        const position = args.position as number;
        const limit = args.limit as number;
        return [
          "FileShare/query",
          { ids: all.slice(position, position + limit), position, total: all.length },
        ];
      },
      // The fake has no result references: each get answers its query's page.
      "FileShare/get": () => {
        const page = calls(requests).filter(([name]) => name === "FileShare/query").length - 1;
        const ids = all.slice(page * FILE_SHARE_PAGE_SIZE, (page + 1) * FILE_SHARE_PAGE_SIZE);
        return [
          "FileShare/get",
          {
            notFound: [],
            list: ids.map((id) => ({ ...ownerShare({ id }), isOwner: false })),
          },
        ];
      },
    });

    const rows = await fetchDriveSharedWithMe();

    expect(requests).toHaveLength(2);
    expect(
      calls(requests)
        .filter(([name]) => name === "FileShare/query")
        .map(([, args]) => {
          const window = args as { position?: number; limit?: number };
          return [window.position, window.limit];
        }),
    ).toEqual([
      [0, FILE_SHARE_PAGE_SIZE],
      [FILE_SHARE_PAGE_SIZE, FILE_SHARE_PAGE_SIZE],
    ]);
    expect(rows.map((row) => row.share.id)).toEqual(all);
  });

  it("a spent write budget is a 429 rate_limited", async () => {
    serve({
      "FileShareInvite/set": () => [
        "FileShareInvite/set",
        { newState: "fs1-a", notCreated: { i: { type: "rateLimit" } } },
      ],
    });

    await expect(
      createDriveShareInvite("share-1", { email: "gina@outside.example", access: "view" }),
    ).rejects.toMatchObject({ status: 429, code: "rate_limited" });
  });

  it("at-path asks FileSharePath/get for the normalized path", async () => {
    const requests = serve({
      "FileSharePath/get": (args) => [
        "FileSharePath/get",
        {
          list: [
            { id: (args.ids as string[])[0], path: "/users/demo.user/report.md", myRights: RIGHTS },
          ],
        },
      ],
    });

    await expect(fetchDriveShareAtPath("users/demo.user/report.md/")).resolves.toEqual({
      path: "/users/demo.user/report.md",
      myRights: RIGHTS,
    });
    expect(calls(requests)).toEqual([
      ["FileSharePath/get", { accountId: ACCOUNT, ids: ["/users/demo.user/report.md"] }],
    ]);
  });

  it("at-path goes over Drive's JMAP client when Drive has the Session: no second Session fetch", async () => {
    const requests = serve({
      "FileSharePath/get": (args) => [
        "FileSharePath/get",
        {
          list: [
            { id: (args.ids as string[])[0], path: "/users/demo.user/report.md", myRights: RIGHTS },
          ],
        },
      ],
    });
    const drive = new JmapClient({
      sessionUrl: "/jmap/session",
      fetch: (input, init) =>
        wgwFetch(
          new URL(String(input), "http://localhost").pathname.replace(/^\/api\/v1/, ""),
          init ?? {},
        ),
    });
    await drive.connect();
    connectingDriveJmapClient.mockReturnValue(Promise.resolve(drive));
    wgwFetch.mockClear();

    await expect(fetchDriveShareAtPath("/users/demo.user/report.md")).resolves.toEqual({
      path: "/users/demo.user/report.md",
      myRights: RIGHTS,
    });
    expect(wgwFetch.mock.calls.map(([path]) => path)).toEqual(["/jmap"]);
    expect(requests).toHaveLength(1);
  });

  it("at-path fetches its own Session when Drive has none yet", async () => {
    serve({
      "FileSharePath/get": (args) => [
        "FileSharePath/get",
        {
          list: [
            { id: (args.ids as string[])[0], path: "/users/demo.user/report.md", myRights: RIGHTS },
          ],
        },
      ],
    });

    await fetchDriveShareAtPath("/users/demo.user/report.md");
    expect(wgwFetch.mock.calls.map(([path]) => path)).toEqual(["/jmap/session", "/jmap"]);
  });

  it("at-path answers 403 for a view without rights", async () => {
    serve({
      "FileSharePath/get": (args) => [
        "FileSharePath/get",
        { list: [{ id: (args.ids as string[])[0], path: "/users/alice/secret.md" }] },
      ],
    });

    await expect(fetchDriveShareAtPath("/users/alice/secret.md")).rejects.toMatchObject({
      status: 403,
    });
  });

  it("at-path answers 403 for a path the caller may not share", async () => {
    serve({
      "FileSharePath/get": (args) => ["FileSharePath/get", { list: [], notFound: args.ids }],
    });

    await expect(fetchDriveShareAtPath("/users/alice/secret.md")).rejects.toMatchObject({
      status: 403,
    });
  });

  it("by-principal sends principal and normalized scope", async () => {
    const entry = { path: "/users/demo.user/report.md" };
    const requests = serve({
      "FileShare/byPrincipal": () => [
        "FileShare/byPrincipal",
        { state: "fs1-a", principal: "alice", queriedPrincipalType: "user", list: [entry] },
      ],
    });

    await expect(fetchDriveShareByPrincipal(" alice ", "users/demo.user/")).resolves.toEqual({
      principal: "alice",
      queriedPrincipalType: "user",
      entries: [entry],
    });
    expect(calls(requests)).toEqual([
      [
        "FileShare/byPrincipal",
        { accountId: ACCOUNT, principal: "alice", scope: "/users/demo.user" },
      ],
    ]);
  });

  it("principal search sends the trimmed query", async () => {
    const principal = { principal: "alice", type: "user" };
    const requests = serve({
      "FileShare/searchPrincipals": () => ["FileShare/searchPrincipals", { list: [principal] }],
    });

    await expect(searchDriveSharePrincipals("  al ")).resolves.toEqual([principal]);
    expect(calls(requests)).toEqual([
      ["FileShare/searchPrincipals", { accountId: ACCOUNT, query: "al" }],
    ]);
  });

  it("the share operations load the dialog's calls on first use and send them", async () => {
    const principal = { principal: "alice", type: "user" };
    const requests = serve({
      "FileShare/searchPrincipals": () => ["FileShare/searchPrincipals", { list: [principal] }],
    });

    await expect(createWgwDriveShareOperations().searchPrincipals("al")).resolves.toEqual([
      principal,
    ]);
    expect(calls(requests)).toEqual([
      ["FileShare/searchPrincipals", { accountId: ACCOUNT, query: "al" }],
    ]);
  });

  it("create sends the body as a FileShare/set create and strips JMAP-only fields", async () => {
    const requests = serve({
      "FileShare/set": () => ["FileShare/set", { newState: "fs1-b", created: { s: ownerShare() } }],
    });

    const share = await createDriveShare({
      path: "/users/demo.user/report.md",
      kind: "member",
      defaultAccess: "edit",
    });

    expect(share).toEqual({
      id: "share-1",
      path: "/users/demo.user/report.md",
      kind: "member",
      defaultAccess: "edit",
      hasPassword: false,
      myRights: RIGHTS,
    });
    expect(calls(requests)).toEqual([
      [
        "FileShare/set",
        {
          accountId: ACCOUNT,
          create: {
            s: { path: "/users/demo.user/report.md", kind: "member", defaultAccess: "edit" },
          },
        },
      ],
    ]);
  });

  it("patch turns each shareWith entry into an escaped pointer", async () => {
    const requests = serve({
      "FileShare/set": () => [
        "FileShare/set",
        { newState: "fs1-b", updated: { "share-1": ownerShare({ defaultAccess: "view" }) } },
      ],
    });

    await patchDriveShare("share-1", {
      updatedAt: "2026-07-01T10:00:00.000Z",
      defaultAccess: "view",
      shareWith: { alice: { access: "edit" }, "group:a/b~c": null },
    });

    expect(calls(requests)).toEqual([
      [
        "FileShare/set",
        {
          accountId: ACCOUNT,
          update: {
            "share-1": {
              updatedAt: "2026-07-01T10:00:00.000Z",
              defaultAccess: "view",
              "shareWith/alice": { access: "edit" },
              "shareWith/group:a~1b~0c": null,
            },
          },
        },
      ],
    ]);
  });

  it("a stateMismatch keeps the share_conflict status and code", async () => {
    serve({
      "FileShare/set": () => [
        "FileShare/set",
        {
          newState: "fs1-a",
          notUpdated: {
            "share-1": { type: "stateMismatch", description: "Share changed elsewhere." },
          },
        },
      ],
    });

    await expect(
      patchDriveShare("share-1", { updatedAt: "2026-07-01T10:00:00.000Z" }),
    ).rejects.toMatchObject({
      status: 409,
      code: "share_conflict",
      message: expect.stringContaining("share_conflict"),
    });
  });

  it("delete destroys the share and the invite by id", async () => {
    const requests = serve({
      "FileShare/set": () => ["FileShare/set", { newState: "fs1-b", destroyed: ["share-1"] }],
      "FileShareInvite/set": () => [
        "FileShareInvite/set",
        { newState: "fs1-c", destroyed: ["invite-1"] },
      ],
    });

    await deleteDriveShare("share-1");
    await deleteDriveShareInvite("share-1", "invite-1");

    expect(calls(requests)).toEqual([
      ["FileShare/set", { accountId: ACCOUNT, destroy: ["share-1"] }],
      ["FileShareInvite/set", { accountId: ACCOUNT, destroy: ["invite-1"] }],
    ]);
  });

  it("a refused destroy throws with the REST status", async () => {
    serve({
      "FileShare/set": () => [
        "FileShare/set",
        { newState: "fs1-a", notDestroyed: { "share-1": { type: "notFound" } } },
      ],
    });

    await expect(deleteDriveShare("share-1")).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    });
  });

  it("invite create sends shareId, email and access; resend is an update", async () => {
    const invite = {
      id: "invite-1",
      email: "guest@example.com",
      access: "view",
      expiresAt: "2026-12-27T00:00:00.000Z",
      mailed: true,
      inviteLink: null,
      existingAccount: false,
    };
    const requests = serve({
      "FileShareInvite/set": (args) =>
        args.create
          ? ["FileShareInvite/set", { created: { i: { shareId: "share-1", ...invite } } }]
          : ["FileShareInvite/set", { updated: { "invite-1": { shareId: "share-1", ...invite } } }],
    });

    await expect(
      createDriveShareInvite("share-1", { email: "guest@example.com", access: "view" }),
    ).resolves.toEqual(invite);
    await expect(resendDriveShareInvite("share-1", "invite-1")).resolves.toEqual(invite);

    expect(calls(requests)).toEqual([
      [
        "FileShareInvite/set",
        {
          accountId: ACCOUNT,
          create: { i: { shareId: "share-1", email: "guest@example.com", access: "view" } },
        },
      ],
      ["FileShareInvite/set", { accountId: ACCOUNT, update: { "invite-1": { resend: true } } }],
    ]);
  });

  it("revoke-all public sends the normalized path", async () => {
    const requests = serve({
      "FileShare/revokePublic": () => [
        "FileShare/revokePublic",
        { oldState: "a", newState: "b", revokedCount: 2, shareIds: ["a", "b"] },
      ],
    });

    await expect(revokeAllDrivePublicShares("users/demo.user/Projects/")).resolves.toEqual({
      revokedCount: 2,
      shareIds: ["a", "b"],
    });
    expect(calls(requests)).toEqual([
      ["FileShare/revokePublic", { accountId: ACCOUNT, path: "/users/demo.user/Projects" }],
    ]);
  });

  it("a method error carries the matching REST status", async () => {
    serve({
      "FileShare/searchPrincipals": () => ["error", { type: "forbidden" }],
    });

    await expect(searchDriveSharePrincipals("al")).rejects.toMatchObject({ status: 403 });
  });

  it("a failed transport keeps the HTTP status", async () => {
    wgwFetch.mockImplementation(async (path: string) => {
      if (path === "/jmap/session") return json(sessionBody());
      return new Response("down", { status: 502, statusText: "Bad Gateway" });
    });

    await expect(fetchDriveSharedWithMe()).rejects.toMatchObject({ status: 502 });
  });
});
