import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createWgwAdminOperations,
  fetchAdminLiveBootstrap,
  resetAdminDataForTests,
} from "@/lib/api/wgw/admin";
import { resetAdminDirectoryClientForTests } from "@/lib/api/wgw/admin-directory";
import {
  wgwFetch,
  wgwFetchPrincipal,
  wgwInvalidateAccountReads,
  wgwReadJson,
} from "@/lib/api/wgw/http";
import { WgwSessionRenewalError } from "@/lib/api/wgw/session-renewal-error";

vi.mock("@/lib/api/wgw/http", () => ({
  wgwApiBaseUrl: () => "/api/v1",
  wgwFetch: vi.fn(),
  wgwFetchPrincipal: vi.fn(),
  wgwInvalidateAccountReads: vi.fn(),
  wgwSettingsStateRead: { invalidate: vi.fn() },
  wgwReadJson: vi.fn(),
  wgwSignedInUsername: () => "admin",
  wgwIsGuestSession: () => false,
  wgwGuestSharePath: () => null,
}));

const fetchMock = vi.mocked(wgwFetch);
const principalMock = vi.mocked(wgwFetchPrincipal);

function statusError(message: string, status: number): Error {
  return Object.assign(new Error(message), { status });
}

/** Runs the bootstrap to its end, retries included, and returns what it threw. */
async function bootstrapFailure(): Promise<unknown> {
  const outcome = fetchAdminLiveBootstrap().then(
    () => null,
    (error: unknown) => error,
  );
  await vi.advanceTimersByTimeAsync(10_000);
  return outcome;
}

function adminStateCalls(): number {
  return fetchMock.mock.calls.filter(([path]) => path === "/admin/state").length;
}

describe("fetchAdminLiveBootstrap retry", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(wgwReadJson).mockResolvedValue({ lines: [] });
    principalMock.mockResolvedValue({
      user: { username: "admin", displayName: "Admin", email: "" },
    } as Awaited<ReturnType<typeof wgwFetchPrincipal>>);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.resetAllMocks();
  });

  it("retries while the admin state answers 503", async () => {
    let stateAttempts = 0;
    fetchMock.mockImplementation(async (path) => {
      if (path !== "/admin/state") return new Response("{}", { status: 200 });
      stateAttempts += 1;
      return new Response("", { status: stateAttempts === 1 ? 503 : 500 });
    });

    const error = await bootstrapFailure();

    expect(adminStateCalls()).toBe(2);
    expect(error).toMatchObject({ message: "GET /admin/state failed (500)" });
  });

  it("does not retry another status", async () => {
    fetchMock.mockImplementation(async (path) =>
      path === "/admin/state"
        ? new Response("", { status: 500 })
        : new Response("{}", { status: 200 }),
    );

    await bootstrapFailure();

    expect(adminStateCalls()).toBe(1);
  });

  it("retries on status 503 when the text does not name it", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));
    // A session renewal that hit a 5xx: status 503, and a sentence for the user.
    principalMock
      .mockRejectedValueOnce(new WgwSessionRenewalError())
      .mockRejectedValueOnce(statusError("Unauthorized", 401));

    const error = await bootstrapFailure();

    expect(principalMock).toHaveBeenCalledTimes(2);
    expect(error).toMatchObject({ message: "Unauthorized" });
  });

  it("does not retry when only the text mentions 503", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));
    principalMock.mockRejectedValue(statusError("Upstream said HTTP 503", 502));

    await bootstrapFailure();

    expect(principalMock).toHaveBeenCalledTimes(1);
  });
});

type Invocation = [string, Record<string, unknown>, string];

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

/**
 * A fake server: the JMAP session, `POST /jmap` answered by `answer` per invocation (the
 * directory reads answer one empty page), and `{}` for every REST read.
 */
function serve(answer: (call: Invocation) => Invocation | null = () => null): Invocation[][] {
  const requests: Invocation[][] = [];
  fetchMock.mockImplementation(async (path, init) => {
    if (path === "/jmap/session") return Response.json(SESSION);
    if (path === "/jmap") {
      const calls = (JSON.parse(String(init?.body)) as { methodCalls: Invocation[] }).methodCalls;
      requests.push(calls);
      const methodResponses = calls.map((call) => {
        const own = answer(call);
        if (own) return own;
        const [name, , id] = call;
        if (name.endsWith("/query")) return [name, { ids: [], total: 0, position: 0 }, id];
        if (name.endsWith("/get")) return [name, { list: [] }, id];
        return [name, {}, id];
      });
      return Response.json({ methodResponses, sessionState: "s1" });
    }
    return new Response("{}", { status: 200 });
  });
  vi.mocked(wgwReadJson).mockResolvedValue({ lines: [] });
  return requests;
}

function setError(error: Record<string, unknown>, bucket = "notUpdated") {
  return ([name, , id]: Invocation): Invocation | null =>
    name.endsWith("/set") ? [name, { [bucket]: { x: error } }, id] : null;
}

describe("admin users and Teams over JMAP", () => {
  beforeEach(() => {
    resetAdminDirectoryClientForTests();
    resetAdminDataForTests();
  });
  afterEach(() => vi.resetAllMocks());

  it("writes and reads both lists back in one request", async () => {
    const requests = serve();
    // Without earlier data the write ends with a full read, which the fake cannot answer.
    await createWgwAdminOperations()
      .createUser({
        username: "bob",
        password: "long-enough-pw",
        displayName: "Bob",
        groups: ["principals/groups/ops", "not-a-team"],
      })
      .catch(() => undefined);

    const [write] = requests;
    expect(write?.map(([name]) => name)).toEqual([
      "AdminUser/set",
      "AdminUser/query",
      "AdminUser/get",
      "AdminTeam/query",
      "AdminTeam/get",
    ]);
    expect(write?.[0]?.[1]).toMatchObject({
      accountId: "admin",
      create: { new: { username: "bob", teamIds: { ops: true }, isAdmin: false } },
    });
  });

  it("drops the shared account reads after a write, and keeps them when it fails", async () => {
    serve();
    await createWgwAdminOperations()
      .updateGroup("principals/groups/team", { displayName: "T" })
      .catch(() => undefined);
    expect(wgwInvalidateAccountReads).toHaveBeenCalledTimes(1);

    vi.mocked(wgwInvalidateAccountReads).mockClear();
    resetAdminDirectoryClientForTests();
    serve(setError({ type: "forbidden", description: "No." }, "notDestroyed"));
    await expect(createWgwAdminOperations().deleteGroup("team")).rejects.toMatchObject({
      status: 400,
    });
    expect(wgwInvalidateAccountReads).not.toHaveBeenCalled();
  });

  it("sends a team's members as an id set and a two-factor reset as mfaEnabled false", async () => {
    const requests = serve();
    const ops = createWgwAdminOperations();
    await ops
      .updateGroup("principals/groups/ops", { members: ["principals/Bob", "carol"] })
      .catch(() => undefined);
    await ops.resetUserMfa("bob").catch(() => undefined);

    expect(requests[0]?.[0]?.[1]).toMatchObject({
      update: { ops: { memberIds: { bob: true, carol: true } } },
    });
    const userWrite = requests.find((calls) => calls[0]?.[0] === "AdminUser/set");
    expect(userWrite?.[0]?.[1]).toMatchObject({ update: { bob: { mfaEnabled: false } } });
  });

  it("throws the SetError as the REST error: its description, 400, the type as code", async () => {
    serve(
      setError(
        { type: "invalidProperties", description: "That username is already taken." },
        "notCreated",
      ),
    );
    await expect(
      createWgwAdminOperations().createUser({ username: "bob", password: "x", displayName: "B" }),
    ).rejects.toMatchObject({
      message: "That username is already taken.",
      status: 400,
      code: "invalidProperties",
    });
  });

  it("maps notFound to 404", async () => {
    serve(setError({ type: "notFound", description: "AdminUser not found." }));
    await expect(createWgwAdminOperations().resetUserMfa("nobody")).rejects.toMatchObject({
      status: 404,
      code: "notFound",
    });
  });

  it("passes the status of a refused request on", async () => {
    fetchMock.mockImplementation(async (path) =>
      path === "/jmap/session" ? Response.json(SESSION) : new Response("boom", { status: 502 }),
    );
    await expect(createWgwAdminOperations().deleteUser("bob")).rejects.toMatchObject({
      message: "AdminUser/set failed (502)",
      status: 502,
    });
  });
});
