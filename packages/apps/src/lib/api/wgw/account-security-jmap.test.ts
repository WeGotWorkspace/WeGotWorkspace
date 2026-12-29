import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SECURITY = "urn:wgw:jmap:account-security";
const CORE = "urn:ietf:params:jmap:core";

const { wgwFetch } = vi.hoisted(() => ({ wgwFetch: vi.fn() }));

vi.mock("@/lib/api/wgw/http", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/wgw/http")>("@/lib/api/wgw/http");
  return { ...actual, wgwApiBaseUrl: () => "/api/v1", wgwFetch };
});

import {
  listAccountSecurity,
  resetAccountSecurityJmapClientForTests,
} from "@/lib/api/wgw/account-security-jmap";
import { createWgwAppPasswordOperations } from "@/lib/api/wgw/app-passwords";
import { listSettingsMcpGrants, revokeSettingsMcpGrant } from "@/lib/api/wgw/settings";
import { WgwRequestError } from "@/lib/api/wgw/request-error";

type Invocation = [string, Record<string, unknown>, string];

const session = {
  capabilities: { [CORE]: { maxObjectsInGet: 500 }, [SECURITY]: {} },
  accounts: { bob: { name: "bob", isPersonal: true, isReadOnly: false, accountCapabilities: {} } },
  primaryAccounts: { [SECURITY]: "bob" },
  username: "bob",
  apiUrl: "/api/v1/jmap",
  downloadUrl: "/api/v1/jmap/download/{accountId}/{blobId}/{name}?type={type}",
  uploadUrl: "/api/v1/jmap/upload/{accountId}",
  eventSourceUrl: "/api/v1/jmap/eventsource",
  state: "s1",
};

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

/** Serves the session and answers each method call with `answer`; records every request. */
function serve(answer: (call: Invocation) => Record<string, unknown>) {
  const requests: Invocation[][] = [];
  wgwFetch.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/jmap/session") return json(session);
    const { methodCalls } = JSON.parse(String(init?.body)) as { methodCalls: Invocation[] };
    requests.push(methodCalls);
    return json({
      methodResponses: methodCalls.map((call): Invocation => [call[0], answer(call), call[2]]),
      sessionState: "s1",
    });
  });
  return requests;
}

describe("account security over JMAP (#3229)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAccountSecurityJmapClientForTests();
  });
  afterEach(() => resetAccountSecurityJmapClientForTests());

  it("lists app passwords with one query page and its get in one request", async () => {
    const row = { id: "7", name: "Calendar" };
    const requests = serve(([name]) =>
      name === "AppPassword/query"
        ? { ids: ["7"], position: 0, total: 1, queryState: "q1" }
        : { state: "a1", list: [row], notFound: [] },
    );

    await expect(createWgwAppPasswordOperations().list()).resolves.toEqual([row]);

    expect(requests).toHaveLength(1);
    const [query, get] = requests[0]!;
    expect(query[0]).toBe("AppPassword/query");
    expect(query[1]).toMatchObject({ accountId: "bob", position: 0, limit: 100 });
    expect(get[0]).toBe("AppPassword/get");
    expect(get[1]["#ids"]).toEqual({ resultOf: query[2], name: "AppPassword/query", path: "/ids" });
  });

  it("pages through a list longer than one page until total", async () => {
    const all = Array.from({ length: 5 }, (_, i) => ({ id: `d${i}` }));
    const requests: Invocation[][] = [];
    // Each request answers one page: the query's ids and their get.
    wgwFetch.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/jmap/session") return json(session);
      const { methodCalls } = JSON.parse(String(init?.body)) as { methodCalls: Invocation[] };
      requests.push(methodCalls);
      const position = Number(methodCalls[0]![1].position);
      const ids = all.slice(position, position + 2);
      return json({
        methodResponses: [
          ["Device/query", { ids: ids.map((d) => d.id), position, total: 5 }, "q"],
          ["Device/get", { state: "d1", list: ids, notFound: [] }, "g"],
        ],
        sessionState: "s1",
      });
    });

    await expect(listAccountSecurity("Device", { limit: 2 })).resolves.toEqual(all);
    expect(requests.map((calls) => calls[0]![1].position)).toEqual([0, 2, 4]);
  });

  it("refuses a list that never reaches total instead of returning part of it", async () => {
    let requests = 0;
    wgwFetch.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/jmap/session") return json(session);
      const { methodCalls } = JSON.parse(String(init?.body)) as { methodCalls: Invocation[] };
      requests += 1;
      const position = Number(methodCalls[0]![1].position);
      return json({
        methodResponses: [
          ["Device/query", { ids: [`d${position}`], position, total: 1_000_000 }, "q"],
          ["Device/get", { state: "d1", list: [{ id: `d${position}` }], notFound: [] }, "g"],
        ],
        sessionState: "s1",
      });
    });

    await expect(listAccountSecurity("Device", { limit: 1 })).rejects.toThrow(/more than 50 pages/);
    expect(requests).toBe(50);
  });

  it("creates an app password and hands back the secret from the create response", async () => {
    const requests = serve(() => ({
      newState: "a2",
      created: { new: { id: "8", name: "Phone", password: "abcd-efgh" } },
    }));

    const created = await createWgwAppPasswordOperations().create({
      name: "Phone",
      currentPassword: "secret",
    });

    expect(created).toMatchObject({ id: "8", password: "abcd-efgh" });
    const [[name, args]] = requests[0]!;
    expect(name).toBe("AppPassword/set");
    expect(args.create).toEqual({ new: { name: "Phone", currentPassword: "secret" } });
  });

  it("maps a refused create to the error the REST route gave", async () => {
    serve(() => ({
      notCreated: { new: { type: "forbidden", code: "current_password_invalid" } },
    }));

    const error = await createWgwAppPasswordOperations()
      .create({ name: "Phone", currentPassword: "wrong" })
      .catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(WgwRequestError);
    expect(error).toMatchObject({ status: 403, code: "current_password_invalid" });
  });

  it("revokes an app password with a destroy", async () => {
    const requests = serve(() => ({ newState: "a3", destroyed: ["7"] }));

    await createWgwAppPasswordOperations().revoke("7");

    expect(requests[0]![0]![0]).toBe("AppPassword/set");
    expect(requests[0]![0]![1].destroy).toEqual(["7"]);
  });

  it("counts an app password that is already gone as revoked", async () => {
    serve(() => ({ newState: "a3", notDestroyed: { "7": { type: "notFound" } } }));

    await expect(createWgwAppPasswordOperations().revoke("7")).resolves.toBeUndefined();
  });

  it("throws when a revoke is refused for another reason", async () => {
    serve(() => ({ notDestroyed: { abc: { type: "forbidden", code: "forbidden" } } }));

    const app = await createWgwAppPasswordOperations()
      .revoke("abc")
      .catch((cause: unknown) => cause);
    const grant = await revokeSettingsMcpGrant("abc").catch((cause: unknown) => cause);

    for (const error of [app, grant]) {
      expect(error).toBeInstanceOf(WgwRequestError);
      expect(error).toMatchObject({ status: 403, code: "forbidden" });
    }
  });

  it("lists and revokes AI assistant grants", async () => {
    const grant = { id: "abc", clientId: "abc", clientName: "Claude" };
    const requests = serve(([name]) => {
      if (name === "McpGrant/query") return { ids: ["abc"], position: 0, total: 1 };
      if (name === "McpGrant/get") return { state: "m1", list: [grant], notFound: [] };
      return { newState: "m2", destroyed: ["abc"] };
    });

    await expect(listSettingsMcpGrants()).resolves.toEqual([grant]);
    await revokeSettingsMcpGrant("abc");

    expect(requests.map((calls) => calls.map(([name]) => name))).toEqual([
      ["McpGrant/query", "McpGrant/get"],
      ["McpGrant/set"],
    ]);
  });
});
