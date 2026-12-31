import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CALENDARS_CAPABILITY,
  CORE_CAPABILITY,
  DRIVE_CONTEXT_CAPABILITY,
  FILENODE_CAPABILITY,
  FILESHARE_CAPABILITY,
  FILENODE_STARS_CAPABILITY,
  type JmapRequest,
} from "@/lib/jmap-client";

const { wgwFetch, wgwReadJson, wgwIsGuestSession, wgwGuestSharePath, wgwFetchPrincipal } =
  vi.hoisted(() => ({
    wgwFetch: vi.fn(),
    wgwReadJson: vi.fn(),
    wgwIsGuestSession: vi.fn(() => false),
    wgwGuestSharePath: vi.fn(() => null as string | null),
    wgwFetchPrincipal: vi.fn(),
  }));

vi.mock("@/lib/api/wgw/http", () => ({
  wgwFetch,
  wgwReadJson,
  wgwIsGuestSession,
  wgwApiBaseUrl: () => "/api/v1",
  wgwErrorMessageFromBody: (_body: string, status: number) => String(status),
  wgwFetchPrincipal,
  wgwGuestSharePath,
  wgwSignedInUsername: () => "alice",
}));

import {
  driveEntryFromRest,
  createWgwDriveOperations,
  GUEST_STRUCTURE_UNAVAILABLE,
  GUEST_UPLOAD_UNAVAILABLE,
  fetchDriveLiveBootstrap,
  resetDriveJmapSessionForTests,
} from "@/lib/api/wgw/drive";
import { resetDriveSharesJmapClientForTests } from "@/lib/api/wgw/drive-share-jmap";
import {
  DRIVE_READ_BLOB_MAX_BYTES,
  DriveFileTooLargeToOpenError,
  DriveTransportError,
  driveJmapSession,
  FileNodeNotFoundError,
  FileNodeRootUnavailableError,
  resolveDownloadableFileNode,
  UnsupportedDrivePathError,
} from "@/lib/api/wgw/drive-jmap";
import { stubAnchorClicks } from "@/lib/api/wgw/native-download.fixtures";

const ACCOUNT_ID = "bob";
const HOME_ID = "fn-home";
const DOCS_ID = "fn-docs";
const FILE_ID = "fn-readme";
const SHARE_ROOT_ID = "fn-share-root";
const SHARE_CHILD_ID = "fn-share-plan";
const README_DIR_ID = "fn-readme-dir";
const TRASHED_README_ID = "fn-trashed-readme";
let sharedRootPath = "/users/alice/workspace";
let hideHomeNode = false;
let uploadStatus = 201;
let downloadStatus = 200;
let readmeSize = 12;
let readmeBlobId = "fnb-fn-readme-aaaaaaaa";

function jmapSessionBody() {
  return {
    capabilities: {
      [CORE_CAPABILITY]: { maxSizeUpload: 25_000_000 },
      [CALENDARS_CAPABILITY]: {},
      [FILENODE_CAPABILITY]: {},
      [FILESHARE_CAPABILITY]: {},
      [FILENODE_STARS_CAPABILITY]: {},
      [DRIVE_CONTEXT_CAPABILITY]: {},
    },
    accounts: {
      [ACCOUNT_ID]: {
        name: ACCOUNT_ID,
        isPersonal: true,
        isReadOnly: false,
        accountCapabilities: {
          [FILENODE_CAPABILITY]: {},
          [FILESHARE_CAPABILITY]: {},
          [FILENODE_STARS_CAPABILITY]: {},
          [DRIVE_CONTEXT_CAPABILITY]: { name: "Bob", role: "user", roots: ["/users", "/groups"] },
        },
      },
    },
    primaryAccounts: {
      [CALENDARS_CAPABILITY]: ACCOUNT_ID,
      [FILENODE_CAPABILITY]: ACCOUNT_ID,
      [FILESHARE_CAPABILITY]: ACCOUNT_ID,
    },
    username: ACCOUNT_ID,
    apiUrl: "/jmap",
    downloadUrl: "/jmap/download/{accountId}/{blobId}/{name}?type={type}",
    uploadUrl: "/jmap/upload/{accountId}",
    eventSourceUrl: "/jmap/eventsource",
    state: "1",
  };
}

function homeNode() {
  return {
    id: HOME_ID,
    parentId: null,
    nodeType: "directory",
    blobId: null,
    name: ACCOUNT_ID,
    size: null,
    type: null,
    myRights: {
      mayRead: true,
      mayAddChildren: true,
      mayRename: true,
      mayDelete: true,
      mayModifyContent: true,
      mayShare: false,
    },
  };
}

function docsNode() {
  return {
    id: DOCS_ID,
    parentId: HOME_ID,
    nodeType: "directory",
    blobId: null,
    name: "Docs",
    size: null,
    type: null,
  };
}

function fileNode() {
  return {
    id: FILE_ID,
    parentId: HOME_ID,
    nodeType: "file",
    blobId: readmeBlobId,
    name: "readme.md",
    size: readmeSize,
    type: "text/markdown",
  };
}

function shareRootNode() {
  return {
    id: SHARE_ROOT_ID,
    parentId: "fn-alice-home",
    nodeType: "directory",
    blobId: null,
    name: "workspace",
    size: null,
    type: null,
  };
}

function shareChildNode() {
  return {
    id: SHARE_CHILD_ID,
    parentId: SHARE_ROOT_ID,
    nodeType: "file",
    blobId: "fnb-fn-share-plan-bbbbbbbb",
    name: "plan.md",
    size: 8,
    type: "text/markdown",
  };
}

/** A folder whose name matches a search, and a trashed file whose name does too. */
function searchOnlyNodes() {
  return [
    {
      id: README_DIR_ID,
      parentId: HOME_ID,
      nodeType: "directory",
      blobId: null,
      name: "Readme notes",
      size: null,
      type: null,
    },
    {
      id: TRASHED_README_ID,
      parentId: HOME_ID,
      nodeType: "file",
      blobId: "fnb-fn-trashed-cccccccc",
      name: "readme-old.md",
      size: 3,
      type: "text/markdown",
    },
  ];
}

const NODE_PATHS: Record<string, string> = {
  [README_DIR_ID]: "/users/bob/Readme notes",
  [TRASHED_README_ID]: "/users/bob/.Trash/readme-old.md",
  [FILE_ID]: "/users/bob/readme.md",
  [SHARE_CHILD_ID]: "/users/alice/workspace/plan.md",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function handleJmap(body: JmapRequest) {
  const byId = new Map<
    string,
    ReturnType<typeof homeNode> | ReturnType<typeof docsNode> | ReturnType<typeof fileNode>
  >([
    [HOME_ID, homeNode()],
    [DOCS_ID, docsNode()],
    [FILE_ID, fileNode()],
    [SHARE_ROOT_ID, shareRootNode()],
    [SHARE_CHILD_ID, shareChildNode()],
    ...searchOnlyNodes().map((node) => [node.id, node] as const),
  ]);
  let lastQueryIds: string[] = [];
  // A stars or name search query answers nodes with their tree `path`.
  let withPaths = false;
  const responses = body.methodCalls.map(([name, args, id]) => {
    if (name === "FileShare/query") {
      return [name, { accountId: ACCOUNT_ID, queryState: "fs1", ids: ["share-1"], total: 1 }, id];
    }
    if (name === "FileShare/get") {
      return [
        name,
        {
          accountId: ACCOUNT_ID,
          state: "fs1",
          notFound: [],
          list: [
            {
              id: "share-1",
              path: sharedRootPath,
              isOwner: false,
              viaGroup: null,
              fileNodeId: SHARE_ROOT_ID,
              entry: { path: "/users/alice/workspace", name: "workspace", type: "dir" },
              invites: [],
            },
          ],
        },
        id,
      ];
    }
    if (name === "FileNode/query") {
      const filter = (args.filter ?? {}) as {
        isTopLevel?: boolean;
        parentId?: string;
        name?: string;
        nameMatch?: string;
        isStarred?: boolean;
      };
      let ids: string[] = [];
      withPaths = filter.isStarred === true || filter.nameMatch !== undefined;
      if (filter.isStarred === true) ids = [FILE_ID, SHARE_CHILD_ID];
      else if (filter.nameMatch !== undefined)
        ids = [TRASHED_README_ID, FILE_ID, README_DIR_ID].filter((nodeId) =>
          byId
            .get(nodeId)!
            .name.toLowerCase()
            .includes(filter.nameMatch!.replaceAll("*", "").replaceAll("\\", "").toLowerCase()),
        );
      else if (filter.isTopLevel) ids = hideHomeNode ? [] : [HOME_ID];
      else if (filter.parentId === HOME_ID && filter.name === "Docs") ids = [DOCS_ID];
      else if (filter.parentId === HOME_ID && filter.name === "readme.md") ids = [FILE_ID];
      else if (filter.name) ids = [];
      else if (filter.parentId === HOME_ID) ids = [DOCS_ID, FILE_ID];
      else if (filter.parentId === SHARE_ROOT_ID) ids = [SHARE_CHILD_ID];
      lastQueryIds = ids;
      return [name, { accountId: ACCOUNT_ID, ids, queryState: "1" }, id];
    }
    if (name === "FileNode/get") {
      const requested = Array.isArray(args.ids)
        ? (args.ids as string[])
        : args["#ids"]
          ? lastQueryIds
          : [...byId.keys()];
      const list = requested
        .map((nodeId) => byId.get(nodeId))
        .filter(Boolean)
        .map((node) => (withPaths ? { ...node, path: NODE_PATHS[node!.id] } : node));
      return [name, { accountId: ACCOUNT_ID, state: "1", list, notFound: [] }, id];
    }
    if (name === "FileNode/set") {
      return [
        name,
        {
          accountId: ACCOUNT_ID,
          newState: "2",
          created: args.create ? { d0: { ...docsNode() }, f0: { ...fileNode() } } : undefined,
          destroyed: args.destroy ?? [],
          updated: args.update ?? {},
        },
        id,
      ];
    }
    return [name, { accountId: ACCOUNT_ID }, id];
  });
  return { methodResponses: responses, sessionState: "1" };
}

function mockSignedInFetch() {
  wgwFetch.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/jmap/session") return jsonResponse(jmapSessionBody());
    if (path === "/jmap") {
      const body = JSON.parse(String(init?.body)) as JmapRequest;
      return jsonResponse(handleJmap(body));
    }
    if (path === "/jmap/upload/bob") {
      return jsonResponse({ blobId: "jb-uploaded", type: "text/plain", size: 1 }, uploadStatus);
    }
    if (path === "/jmap/download-tickets/bob" && init?.method === "POST") {
      return jsonResponse(
        {
          url: "https://drive.example.test/api/v1/jmap/download-ticket/secret/readme.md",
          idleExpires: "2099-01-01T00:30:00Z",
          absoluteExpires: "2099-01-02T00:00:00Z",
        },
        201,
      );
    }
    if (path === "/jmap/folder-download-tickets/bob" && init?.method === "POST") {
      return jsonResponse(
        {
          url: "https://drive.example.test/api/v1/jmap/folder-download-ticket/secret/Docs.zip",
          name: "Docs.zip",
          idleExpires: "2099-01-01T00:30:00Z",
          absoluteExpires: "2099-01-02T00:00:00Z",
        },
        201,
      );
    }
    if (path.startsWith("/jmap/download/")) {
      return new Response(downloadStatus === 200 ? "hello" : "nope", { status: downloadStatus });
    }
    // Drive context, stars and search are JMAP since #3222; listings and content since #1500.
    if (
      path.startsWith("/files/context") ||
      path.startsWith("/files/star") ||
      path.startsWith("/files/children") ||
      path.startsWith("/files/directories") ||
      path.startsWith("/files/content") ||
      path === "/files" ||
      path.startsWith("/files?")
    ) {
      throw new Error(`signed-in ops must not call ${init?.method ?? "GET"} ${path}`);
    }
    return jsonResponse({});
  });
  wgwReadJson.mockImplementation(async (res: Response) => res.json());
}

describe("createWgwDriveOperations FileNode cutover", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sharedRootPath = "/users/alice/workspace";
    hideHomeNode = false;
    uploadStatus = 201;
    downloadStatus = 200;
    readmeSize = 12;
    readmeBlobId = "fnb-fn-readme-aaaaaaaa";
    resetDriveJmapSessionForTests();
    resetDriveSharesJmapClientForTests();
    wgwIsGuestSession.mockReturnValue(false);
    wgwGuestSharePath.mockReturnValue(null);
    mockSignedInFetch();
  });

  it("lists and creates folders via FileNode without REST tree I/O", async () => {
    const ops = createWgwDriveOperations("/users/bob");
    const listed = await ops.listDirectory("/users/bob");
    expect(listed.directory.files.some((entry) => entry.name === "Docs")).toBe(true);
    expect(listed.directory.files.find((entry) => entry.name === "Docs")?.nodeId).toBe(DOCS_ID);
    expect(listed.directory.files.find((entry) => entry.name === "readme.md")?.nodeId).toBe(
      FILE_ID,
    );

    await ops.createFolder({ cwd: "/users/bob", name: "Docs" }, { refreshState: false });

    const paths = wgwFetch.mock.calls.map((call) => String(call[0]));
    expect(paths.some((path) => path.includes("/files/children"))).toBe(false);
    expect(paths.some((path) => path.includes("/files/directories"))).toBe(false);
    expect(paths.some((path) => path === "/jmap")).toBe(true);
    expect(listed.user).toEqual({
      username: ACCOUNT_ID,
      name: "Bob",
      role: "user",
      roots: ["/users", "/groups"],
    });
  });

  it("reads the drive user from the JMAP Session: no request of its own for many blob reads", async () => {
    const ops = createWgwDriveOperations("/users/bob");
    await Promise.all([
      ops.readFileBlob("/users/bob/readme.md"),
      ops.readFileBlob("/users/bob/readme.md"),
      ops.readFileBlob("/users/bob/readme.md"),
    ]);
    await ops.readFileBlob("/users/bob/readme.md");

    const sessionCalls = wgwFetch.mock.calls.filter((call) => String(call[0]) === "/jmap/session");
    expect(sessionCalls).toHaveLength(1);
    const downloads = wgwFetch.mock.calls.filter((call) =>
      String(call[0]).startsWith("/jmap/download/"),
    );
    expect(downloads).toHaveLength(4);
  });

  it("reads file bytes via fnb download and rejects uploads over maxSizeUpload", async () => {
    const ops = createWgwDriveOperations("/users/bob");
    const blob = await ops.readFileBlob("/users/bob/readme.md");
    expect(await blob.text()).toBe("hello");

    const huge = new File([new Uint8Array(25_000_001)], "huge.bin");
    await expect(ops.uploadFiles({ cwd: "/users/bob", files: [huge] })).rejects.toThrow(
      /maxSizeUpload/,
    );

    const paths = wgwFetch.mock.calls.map((call) => String(call[0]));
    expect(paths.some((path) => path.startsWith("/jmap/download/"))).toBe(true);
    expect(paths.some((path) => path.includes("/files/content"))).toBe(false);
  });

  it("downloads through a ticket the browser fetches natively, never building a Blob", async () => {
    const { clicked, restore } = stubAnchorClicks();
    readmeSize = 4 * 1024 * 1024 * 1024;
    try {
      const ops = createWgwDriveOperations("/users/bob");
      await ops.downloadFile("/users/bob/readme.md");
    } finally {
      restore();
    }

    const ticketCall = wgwFetch.mock.calls.find(
      (call) => String(call[0]) === "/jmap/download-tickets/bob",
    );
    expect(JSON.parse(String((ticketCall?.[1] as RequestInit).body))).toEqual({
      blobId: "fnb-fn-readme-aaaaaaaa",
      name: "readme.md",
      type: "text/markdown",
    });
    const paths = wgwFetch.mock.calls.map((call) => String(call[0]));
    expect(paths.some((path) => path.startsWith("/jmap/download/"))).toBe(false);
    expect(clicked).toEqual([
      {
        href: "https://drive.example.test/api/v1/jmap/download-ticket/secret/readme.md",
        download: "readme.md",
      },
    ]);
  });

  it("downloads a folder as a zip through a folder ticket, never building a Blob", async () => {
    const clicked: Array<{ href: string; download: string }> = [];
    vi.stubGlobal("document", {
      createElement: () => {
        const anchor = {
          href: "",
          download: "",
          rel: "",
          style: {} as Record<string, string>,
          click: () => clicked.push({ href: anchor.href, download: anchor.download }),
          remove: () => undefined,
        };
        return anchor;
      },
      body: { append: () => undefined },
    });
    try {
      const ops = createWgwDriveOperations("/users/bob");
      expect(ops.downloadFolder).toBeTypeOf("function");
      await ops.downloadFolder?.("/users/bob/Docs");
    } finally {
      vi.unstubAllGlobals();
    }

    const ticketCall = wgwFetch.mock.calls.find(
      (call) => String(call[0]) === "/jmap/folder-download-tickets/bob",
    );
    expect((ticketCall?.[1] as RequestInit).method).toBe("POST");
    expect(JSON.parse(String((ticketCall?.[1] as RequestInit).body))).toEqual({ nodeId: DOCS_ID });
    const paths = wgwFetch.mock.calls.map((call) => String(call[0]));
    expect(paths.some((path) => path.startsWith("/jmap/download"))).toBe(false);
    expect(clicked).toEqual([
      {
        href: "https://drive.example.test/api/v1/jmap/folder-download-ticket/secret/Docs.zip",
        download: "Docs.zip",
      },
    ]);
  });

  it("downloads several selected items as one zip through a selection ticket", async () => {
    const clicked: Array<{ href: string; download: string }> = [];
    vi.stubGlobal("document", {
      createElement: () => {
        const anchor = {
          href: "",
          download: "",
          rel: "",
          style: {} as Record<string, string>,
          click: () => clicked.push({ href: anchor.href, download: anchor.download }),
          remove: () => undefined,
        };
        return anchor;
      },
      body: { append: () => undefined },
    });
    try {
      const ops = createWgwDriveOperations("/users/bob");
      await ops.downloadSelection?.(["/users/bob/Docs", "/users/bob/readme.md"], "Personal");
    } finally {
      vi.unstubAllGlobals();
    }

    const ticketCall = wgwFetch.mock.calls.find(
      (call) => String(call[0]) === "/jmap/folder-download-tickets/bob",
    );
    expect(JSON.parse(String((ticketCall?.[1] as RequestInit).body))).toEqual({
      nodeIds: [DOCS_ID, FILE_ID],
      name: "Personal",
    });
    expect(clicked).toHaveLength(1);
  });

  it("refuses to read a file above the in-memory limit, and says it is too large to open", async () => {
    readmeSize = DRIVE_READ_BLOB_MAX_BYTES + 1;
    const ops = createWgwDriveOperations("/users/bob");

    await expect(ops.readFileBlob("/users/bob/readme.md")).rejects.toBeInstanceOf(
      DriveFileTooLargeToOpenError,
    );
    await expect(ops.readFileBlob("/users/bob/readme.md")).rejects.toThrow(
      /too large to open in the browser/,
    );
    const paths = wgwFetch.mock.calls.map((call) => String(call[0]));
    expect(paths.some((path) => path.startsWith("/jmap/download/"))).toBe(false);
  });

  function guestFileEntry(dir: string, name: string) {
    return {
      type: "file" as const,
      path: `${dir}/${name}`,
      name,
      size: 1,
      time: 0,
      permissions: 0,
      myRights: {
        mayView: true,
        mayComment: false,
        mayReview: false,
        mayEditContent: false,
        mayManageStructure: false,
        mayShare: false,
      },
    };
  }

  it("keeps guest tree I/O on REST children and content", async () => {
    wgwIsGuestSession.mockReturnValue(true);
    wgwGuestSharePath.mockReturnValue("/users/bob/Test");
    wgwFetch.mockImplementation(async (path: string) => {
      if (path.startsWith("/files/children")) {
        return jsonResponse({
          location: "/users/bob/Test",
          list: [guestFileEntry("/users/bob/Test", "readme.md")],
        });
      }
      if (path.startsWith("/files/content")) return new Response("guest", { status: 200 });
      if (path === "/files/context" || path === "/files/starred") {
        return new Response("forbidden", { status: 403 });
      }
      return jsonResponse({});
    });

    const ops = createWgwDriveOperations("/users/bob/Test");
    const listed = await ops.listDirectory("/users/bob/Test");
    expect(listed.directory.files[0]?.name).toBe("readme.md");
    expect(listed.directory.files[0]?.nodeId).toBeUndefined();
    expect(listed.user.role).toBe("guest");
    const blob = await ops.readFileBlob("/users/bob/Test/readme.md");
    expect(await blob.text()).toBe("guest");
    await expect(ops.listStars()).resolves.toEqual([]);

    const paths = wgwFetch.mock.calls.map((call) => String(call[0]));
    expect(paths.some((path) => path.includes("/files/children"))).toBe(true);
    expect(paths.some((path) => path.includes("/files/content"))).toBe(true);
    expect(paths.some((path) => path === "/jmap")).toBe(false);
    expect(paths.some((path) => path === "/files/context")).toBe(false);
    expect(paths.some((path) => path === "/files/starred")).toBe(false);
  });

  it("reads the guest listing's top-level list and location (#3120)", async () => {
    wgwIsGuestSession.mockReturnValue(true);
    wgwGuestSharePath.mockReturnValue("/users/bob/Test");
    wgwFetch.mockImplementation(async (path: string) => {
      if (path.startsWith("/files/children")) {
        return jsonResponse({
          location: "/users/bob/Test",
          list: [
            guestFileEntry("/users/bob/Test", "a.md"),
            guestFileEntry("/users/bob/Test", "b.md"),
          ],
        });
      }
      return jsonResponse({});
    });

    const ops = createWgwDriveOperations("/users/bob/Test");
    const listed = await ops.listDirectory("/users/bob/Test");
    expect(listed.cwd).toBe("/users/bob/Test");
    expect(listed.directory.location).toBe("/users/bob/Test");
    const all = await ops.listAllDirectoryEntries?.("/users/bob/Test");
    expect(all?.map((entry) => entry.name)).toEqual(["a.md", "b.md"]);
  });

  it("signed-in search is a FileNode/query on the name, with the glob characters escaped", async () => {
    const ops = createWgwDriveOperations("/users/bob");
    const found = await ops.search("readme", { limit: 20 });
    // Folders match too (as the REST search did), first among names that start with
    // the query; the trashed match never shows.
    expect(found.map((entry) => entry.path)).toEqual([
      "/users/bob/Readme notes",
      "/users/bob/readme.md",
    ]);
    expect(found[1]?.nodeId).toBe(FILE_ID);

    await ops.search("a*b");
    const queries = wgwFetch.mock.calls
      .filter((call) => String(call[0]) === "/jmap")
      .flatMap((call) => (JSON.parse(String(call[1]?.body)) as JmapRequest).methodCalls)
      .filter(([name]) => name === "FileNode/query")
      .map(([, args]) => args as { filter: Record<string, unknown>; limit?: number });
    expect(queries[0]?.filter).toEqual({ nameMatch: "*readme*" });
    expect(queries[1]?.filter.nameMatch).toBe("*a\\*b*");
    expect(await ops.search("r")).toEqual([]);
  });

  it("a fresh download lookup reads the current blobId, not the one this tab listed", async () => {
    const ops = createWgwDriveOperations("/users/bob");
    await ops.listDirectory("/users/bob");
    // Another device saves a new version; this tab's cache still holds the old blobId.
    readmeBlobId = "fnb-fn-readme-bbbbbbbb";
    const session = await driveJmapSession();
    const cached = await resolveDownloadableFileNode(session, "/users/bob/readme.md", "bob");
    expect(cached.blobId).toBe("fnb-fn-readme-aaaaaaaa");
    const fresh = await resolveDownloadableFileNode(
      session,
      "/users/bob/readme.md",
      "bob",
      undefined,
      { fresh: true },
    );
    expect(fresh.blobId).toBe("fnb-fn-readme-bbbbbbbb");
  });

  it("signed-in search drops hidden matches before it applies the limit", async () => {
    const ops = createWgwDriveOperations("/users/bob");
    // The trashed match comes first from the server; one visible slot still holds a visible hit.
    const found = await ops.search("readme", { limit: 1 });
    expect(found.map((entry) => entry.path)).toEqual(["/users/bob/Readme notes"]);
    const query = wgwFetch.mock.calls
      .filter((call) => String(call[0]) === "/jmap")
      .flatMap((call) => (JSON.parse(String(call[1]?.body)) as JmapRequest).methodCalls)
      .find(([name]) => name === "FileNode/query");
    expect((query?.[1] as { limit?: number }).limit).toBeGreaterThan(1);
  });

  it("lists, resolves and sets stars over FileNode, in one request for the starred view", async () => {
    const ops = createWgwDriveOperations("/users/bob");
    expect(await ops.listStars()).toEqual([
      "/users/bob/readme.md",
      "/users/alice/workspace/plan.md",
    ]);
    const jmapCallsAfterStars = wgwFetch.mock.calls.filter((call) => call[0] === "/jmap").length;
    const entries = await ops.listEntriesByPaths(["/users/bob/readme.md"]);
    expect(entries.map((entry) => entry.nodeId)).toEqual([FILE_ID]);
    // The stars answer already held the entry: no second FileNode round trip.
    expect(wgwFetch.mock.calls.filter((call) => call[0] === "/jmap")).toHaveLength(
      jmapCallsAfterStars,
    );

    await ops.setStar({ path: "/users/bob/readme.md", starred: false });
    const sets = wgwFetch.mock.calls
      .filter((call) => String(call[0]) === "/jmap")
      .flatMap((call) => (JSON.parse(String(call[1]?.body)) as JmapRequest).methodCalls)
      .filter(([name]) => name === "FileNode/set");
    expect(sets.at(-1)?.[1]).toMatchObject({ update: { [FILE_ID]: { isStarred: false } } });
    const using = wgwFetch.mock.calls
      .filter((call) => String(call[0]) === "/jmap")
      .map((call) => (JSON.parse(String(call[1]?.body)) as JmapRequest).using);
    expect(using.every((urns) => urns.includes(FILENODE_STARS_CAPABILITY))).toBe(true);
  });

  it("downloads a guest file through a guest ticket, never fetching content into a Blob", async () => {
    wgwIsGuestSession.mockReturnValue(true);
    wgwGuestSharePath.mockReturnValue("/users/bob/Test");
    const ticketUrl = "https://drive.example.test/api/v1/jmap/download-ticket/guest/big.mp4";
    wgwFetch.mockImplementation(async (path: string) => {
      if (path === "/files/download-tickets") {
        return jsonResponse({ url: ticketUrl, idleExpires: "", absoluteExpires: "" }, 201);
      }
      throw new Error(`guest download must not call ${path}`);
    });
    const blobSpy = vi.spyOn(Response.prototype, "blob");
    const { clicked, restore } = stubAnchorClicks();
    try {
      const ops = createWgwDriveOperations("/users/bob/Test");
      await ops.downloadFile(" users/bob/Test/big.mp4 ");
    } finally {
      restore();
      blobSpy.mockRestore();
    }

    expect(wgwFetch).toHaveBeenCalledTimes(1);
    const [path, init] = wgwFetch.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/files/download-tickets");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ path: "/users/bob/Test/big.mp4" });
    expect(blobSpy).not.toHaveBeenCalled();
    expect(clicked).toEqual([{ href: ticketUrl, download: "big.mp4" }]);
  });

  it("refuses a guest read whose Content-Length is above the in-memory limit", async () => {
    wgwIsGuestSession.mockReturnValue(true);
    wgwGuestSharePath.mockReturnValue("/users/bob/Test");
    const cancel = vi.fn();
    wgwFetch.mockImplementation(async () => {
      const body = new ReadableStream<Uint8Array>({ cancel });
      const size = String(DRIVE_READ_BLOB_MAX_BYTES + 1);
      return new Response(body, { headers: { "Content-Length": size } });
    });

    const ops = createWgwDriveOperations("/users/bob/Test");
    await expect(ops.readFileBlob("/users/bob/Test/big.mp4")).rejects.toMatchObject({
      name: "DriveFileTooLargeToOpenError",
      fileName: "big.mp4",
    });
    expect(cancel).toHaveBeenCalled();
  });

  it("refuses guest uploads before sending any request", async () => {
    wgwIsGuestSession.mockReturnValue(true);
    wgwGuestSharePath.mockReturnValue("/users/bob/Test");
    const ops = createWgwDriveOperations("/users/bob/Test");
    const file = new File(["x"], "note.md", { type: "text/markdown" });

    await expect(ops.checkUploadReady()).rejects.toThrow(GUEST_UPLOAD_UNAVAILABLE);
    await expect(ops.uploadFiles({ cwd: "/users/bob/Test", files: [file] })).rejects.toThrow(
      GUEST_UPLOAD_UNAVAILABLE,
    );
    expect(wgwFetch).not.toHaveBeenCalled();
  });

  it("refuses guest folder, file, rename, move and delete before sending any request", async () => {
    wgwIsGuestSession.mockReturnValue(true);
    wgwGuestSharePath.mockReturnValue("/users/bob/Test");
    const ops = createWgwDriveOperations("/users/bob/Test");

    await expect(ops.createFolder({ cwd: "/users/bob/Test", name: "New" })).rejects.toThrow(
      GUEST_STRUCTURE_UNAVAILABLE,
    );
    await expect(ops.createFile({ cwd: "/users/bob/Test", name: "a.md" })).rejects.toThrow(
      GUEST_STRUCTURE_UNAVAILABLE,
    );
    await expect(
      ops.renameItem({ destination: "/users/bob/Test", from: "/users/bob/Test/a.md", to: "b.md" }),
    ).rejects.toThrow(GUEST_STRUCTURE_UNAVAILABLE);
    await expect(
      ops.renameItem({
        destination: "/users/bob/Test/Sub",
        from: "/users/bob/Test/a.md",
        to: "a.md",
      }),
    ).rejects.toThrow(GUEST_STRUCTURE_UNAVAILABLE);
    await expect(ops.deleteItems(["/users/bob/Test/a.md"])).rejects.toThrow(
      GUEST_STRUCTURE_UNAVAILABLE,
    );
    await expect(ops.deleteItems(["/users/bob/Test/a.md", "/users/bob/Test/b.md"])).rejects.toThrow(
      GUEST_STRUCTURE_UNAVAILABLE,
    );
    expect(wgwFetch).not.toHaveBeenCalled();
  });

  it("bootstraps a folder share by listing the shared directory", async () => {
    wgwIsGuestSession.mockReturnValue(true);
    wgwGuestSharePath.mockReturnValue("/users/bob/Test");
    wgwFetchPrincipal.mockResolvedValue({
      user: { username: "share:abc", displayName: "Guest", initials: "G" },
    });
    wgwFetch.mockImplementation(async (path: string) => {
      if (path === "/files/children?path=%2Fusers%2Fbob%2FTest") {
        return jsonResponse({
          location: "/users/bob/Test",
          list: [guestFileEntry("/users/bob/Test", "inside.md")],
        });
      }
      if (
        path.startsWith("/files/children?path=%2Fusers%2Fbob&") ||
        path === "/files/children?path=%2Fusers%2Fbob"
      ) {
        return new Response("denied", { status: 400 });
      }
      if (path === "/files/context" || path === "/files/starred") {
        return new Response("forbidden", { status: 403 });
      }
      return jsonResponse({});
    });

    const bootstrap = await fetchDriveLiveBootstrap();
    expect(bootstrap.data.directory.files.map((entry) => entry.name)).toEqual(["inside.md"]);
    expect(bootstrap.data.user.username).toBe("bob");

    const childPaths = wgwFetch.mock.calls.map((call) => String(call[0]));
    expect(childPaths.some((path) => path.includes("path=%2Fusers%2Fbob%2FTest"))).toBe(true);
    expect(childPaths.some((path) => path === "/files/children?path=%2Fusers%2Fbob")).toBe(false);
  });

  it("lists a shared folder through the share root FileNode", async () => {
    const ops = createWgwDriveOperations("/users/bob");
    const listed = await ops.listDirectory("/users/alice/workspace");
    expect(listed.directory.files.map((entry) => entry.name)).toEqual(["plan.md"]);

    const queries = wgwFetch.mock.calls
      .filter((call) => call[0] === "/jmap")
      .map((call) => JSON.parse(String(call[1]?.body)) as JmapRequest);
    const parentQueries = queries.flatMap((body) =>
      body.methodCalls.filter(([name, args]) => {
        if (name !== "FileNode/query") return false;
        const filter = (args.filter ?? {}) as { parentId?: string };
        return filter.parentId === SHARE_ROOT_ID;
      }),
    );
    expect(parentQueries.length).toBeGreaterThan(0);
    expect(
      queries.some((body) => body.methodCalls.some(([name]) => name === "FileShare/query")),
    ).toBe(true);
  });

  it("reloads share roots after the owner renames the share", async () => {
    const ops = createWgwDriveOperations("/users/bob");
    const first = await ops.listDirectory("/users/alice/workspace");
    expect(first.directory.files.map((entry) => entry.name)).toEqual(["plan.md"]);

    sharedRootPath = "/users/alice/workspace-renamed";
    const renamed = await ops.listDirectory("/users/alice/workspace-renamed");
    expect(renamed.directory.files.map((entry) => entry.name)).toEqual(["plan.md"]);

    await expect(ops.listDirectory("/users/alice/workspace/plan.md")).rejects.toBeInstanceOf(
      UnsupportedDrivePathError,
    );
  });

  it("resolves a starred share root whose parent the caller cannot list", async () => {
    const ops = createWgwDriveOperations("/users/bob");
    const entries = await ops.listEntriesByPaths([
      "/users/alice/workspace",
      "/users/alice/workspace/plan.md",
      "/users/carol/secret.md",
    ]);

    expect(entries.map((entry) => [entry.path, entry.nodeId])).toEqual([
      ["/users/alice/workspace", SHARE_ROOT_ID],
      ["/users/alice/workspace/plan.md", SHARE_CHILD_ID],
    ]);
  });

  it("rejects an unknown foreign path", async () => {
    const ops = createWgwDriveOperations("/users/bob");
    await expect(ops.listDirectory("/users/carol/secret")).rejects.toMatchObject({
      name: "UnsupportedDrivePathError",
      status: 404,
    });
  });

  it("reports a missing FileNode as 404 for list, rename, trash, and upload", async () => {
    const ops = createWgwDriveOperations("/users/bob");
    const missing = "/users/bob/gone.md";
    const file = new File(["x"], "note.md", { type: "text/markdown" });

    await expect(ops.listDirectory(missing)).rejects.toMatchObject({
      name: "FileNodeNotFoundError",
      status: 404,
      message: `FileNode not found: ${missing}`,
    });
    await expect(
      ops.renameItem({ from: missing, destination: "/users/bob", to: "kept.md" }),
    ).rejects.toBeInstanceOf(FileNodeNotFoundError);
    await expect(ops.deleteItems([missing])).rejects.toMatchObject({ status: 404 });
    await expect(ops.uploadFiles({ cwd: missing, files: [file] })).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      ops.renameItem({
        from: "/users/bob/readme.md",
        destination: "/users/bob/missing-dir",
        to: "readme.md",
      }),
    ).rejects.toMatchObject({
      name: "FileNodeNotFoundError",
      status: 404,
      message: "FileNode not found: /users/bob/missing-dir",
    });
  });

  it("reports a missing home root without an HTTP status", async () => {
    hideHomeNode = true;
    const ops = createWgwDriveOperations("/users/bob");
    const error = await ops.listDirectory("/users/bob").then(
      () => {
        throw new Error("expected listDirectory to reject");
      },
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(FileNodeRootUnavailableError);
    expect(error).not.toBeInstanceOf(FileNodeNotFoundError);
    expect(error).toMatchObject({
      name: "FileNodeRootUnavailableError",
      message: "FileNode root unavailable: /users/bob",
    });
    expect((error as { status?: number }).status).toBeUndefined();
  });

  it("carries the HTTP status when an upload or a download fails", async () => {
    const ops = createWgwDriveOperations("/users/bob");
    const file = new File(["x"], "note.md", { type: "text/markdown" });

    uploadStatus = 413;
    await expect(ops.uploadFiles({ cwd: "/users/bob", files: [file] })).rejects.toBeInstanceOf(
      DriveTransportError,
    );
    await expect(ops.uploadFiles({ cwd: "/users/bob", files: [file] })).rejects.toMatchObject({
      status: 413,
      message: "POST /jmap/upload failed (413)",
    });

    uploadStatus = 201;
    downloadStatus = 502;
    await expect(ops.readFileBlob("/users/bob/readme.md")).rejects.toMatchObject({
      name: "DriveTransportError",
      status: 502,
      message: "GET /jmap/download failed (502)",
    });
  });
});

// These REST failures carry their status since #1646. The message is unchanged;
// the outbox and the folder listing now classify on `status` instead of text.
describe("Drive REST failures carry the HTTP status", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetDriveJmapSessionForTests();
    wgwIsGuestSession.mockReturnValue(false);
    wgwGuestSharePath.mockReturnValue(null);
  });

  it("a guest folder listing", async () => {
    wgwIsGuestSession.mockReturnValue(true);
    wgwGuestSharePath.mockReturnValue("/users/bob/Test");
    wgwFetch.mockImplementation(async () => new Response("busy", { status: 503 }));

    const ops = createWgwDriveOperations("/users/bob/Test");
    await expect(ops.listDirectory("/users/bob/Test")).rejects.toMatchObject({
      name: "Error",
      status: 503,
      message: "GET /files/children failed (503)",
    });
  });
});

describe("driveEntryFromRest", () => {
  const base = {
    type: "file" as const,
    path: "/users/alice/a.md",
    name: "a.md",
    size: 1,
    permissions: 0,
    myRights: {
      mayView: true,
      mayComment: true,
      mayReview: true,
      mayEditContent: true,
      mayManageStructure: true,
      mayShare: true,
    },
  };

  it("reads the time from the ISO modifiedAt", () => {
    const entry = driveEntryFromRest({ ...base, time: 1, modifiedAt: "2026-12-25T19:13:57Z" });
    expect(entry.time).toBe(1_798_226_037);
    expect("modifiedAt" in entry).toBe(false);
  });

  it("keeps time when a row has no modifiedAt", () => {
    const row = { ...base, time: 42 } as unknown as Parameters<typeof driveEntryFromRest>[0];
    expect(driveEntryFromRest(row).time).toBe(42);
  });
});
