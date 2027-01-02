import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_DIRECTORY_PAGE_SIZE,
  fetchAdminDirectory,
  resetAdminDirectoryClientForTests,
  updateAdminUser,
} from "@/lib/api/wgw/admin-directory";
import { wgwFetch } from "@/lib/api/wgw/http";

vi.mock("@/lib/api/wgw/http", () => ({
  wgwApiBaseUrl: () => "/api/v1",
  wgwFetch: vi.fn(),
  wgwSignedInUsername: () => "admin",
  wgwIsGuestSession: () => false,
  wgwGuestSharePath: () => null,
}));

type Invocation = [string, Record<string, unknown>, string];

const fetchMock = vi.mocked(wgwFetch);

const SESSION = {
  capabilities: {
    "urn:ietf:params:jmap:core": {},
    "urn:ietf:params:jmap:tasks": {},
    "urn:wgw:jmap:admin": {},
  },
  primaryAccounts: { "urn:wgw:jmap:admin": "admin" },
  apiUrl: "/api/v1/jmap",
  state: "s1",
};

const user = (n: number) => ({
  id: `u${n}`,
  username: `u${n}`,
  email: "",
  displayName: `User ${n}`,
  teamIds: n === 0 ? { ops: true } : {},
  createdAt: null,
  enabled: n !== 1,
  isAdmin: n === 0,
  mfaEnabled: false,
});

/** A server with `userCount` users and one Team; records every JMAP request. */
function serve(userCount: number): Invocation[][] {
  const users = Array.from({ length: userCount }, (_, n) => user(n));
  const requests: Invocation[][] = [];
  fetchMock.mockImplementation(async (path, init) => {
    if (path === "/jmap/session") return Response.json(SESSION);
    const calls = (JSON.parse(String(init?.body)) as { methodCalls: Invocation[] }).methodCalls;
    requests.push(calls);
    const pages = new Map<string, number>();
    const methodResponses = calls.map(([name, args, id]) => {
      const type = name.split("/")[0] ?? "";
      const all =
        type === "AdminUser"
          ? users
          : [
              {
                id: "ops",
                name: "ops",
                displayName: "Ops",
                memberIds: {},
                teamAdminIds: { u0: true },
              },
            ];
      if (name.endsWith("/query")) {
        const position = Number(args.position ?? 0);
        pages.set(type, position);
        const ids = all
          .slice(position, position + ADMIN_DIRECTORY_PAGE_SIZE)
          .map((record) => record.id);
        return [name, { ids, total: all.length, position }, id];
      }
      if (name.endsWith("/get")) {
        const position = pages.get(type) ?? 0;
        return [name, { list: all.slice(position, position + ADMIN_DIRECTORY_PAGE_SIZE) }, id];
      }
      return [
        name,
        { notUpdated: { u0: { type: "invalidProperties", description: "Nope." } } },
        id,
      ];
    });
    return Response.json({ methodResponses, sessionState: "s1" });
  });
  return requests;
}

describe("admin directory over JMAP", () => {
  beforeEach(() => resetAdminDirectoryClientForTests());
  afterEach(() => vi.resetAllMocks());

  it("reads both lists in one request and maps them to the page's shapes", async () => {
    const requests = serve(2);

    const directory = await fetchAdminDirectory();

    expect(requests).toHaveLength(1);
    expect(directory.users[0]).toEqual({
      id: "u0",
      username: "u0",
      email: "",
      displayName: "User 0",
      groups: ["principals/groups/ops"],
      createdAt: null,
      enabled: true,
      isAdmin: true,
      mfaEnabled: false,
    });
    expect(directory.users[1]?.enabled).toBe(false);
    expect(directory.groups).toEqual([
      { id: "principals/groups/ops", name: "ops", displayName: "Ops", teamAdmins: ["u0"] },
    ]);
  });

  it("asks one page at a time until the total, Teams only on the first", async () => {
    const requests = serve(ADMIN_DIRECTORY_PAGE_SIZE + 3);

    const directory = await fetchAdminDirectory();

    expect(directory.users).toHaveLength(ADMIN_DIRECTORY_PAGE_SIZE + 3);
    expect(directory.groups).toHaveLength(1);
    expect(requests).toHaveLength(2);
    expect(requests[1]?.map(([name]) => name)).toEqual(["AdminUser/query", "AdminUser/get"]);
    expect(requests[1]?.[0]?.[1]).toMatchObject({ position: ADMIN_DIRECTORY_PAGE_SIZE });
  });

  it("sends groups as teamIds and throws the SetError description", async () => {
    const requests = serve(1);

    await expect(
      updateAdminUser("u0", { groups: ["principals/groups/ops"], displayName: "Zero" }),
    ).rejects.toMatchObject({ message: "Nope.", status: 400, code: "invalidProperties" });
    expect(requests[0]?.[0]?.[1]).toMatchObject({
      update: { u0: { displayName: "Zero", teamIds: { ops: true } } },
    });
  });
});
