// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWgwProjectOperations } from "@/lib/api/wgw/projects";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import { createAccountReads } from "@/lib/api/wgw/shared-account-read";
import { resetCrossTabLockForTests } from "@/lib/cross-tab/cross-tab-lock";

const wgwFetch = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/wgw/http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/wgw/http")>()),
  wgwFetch,
}));

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => wgwFetch.mockReset());

let who = "ada";
function reads() {
  return createAccountReads({
    fetch: (path, init) => (init ? wgwFetch(path, init) : wgwFetch(path)),
    readJson: (res) => res.json(),
    identity: () => who,
  });
}
function operationsWith(account = reads()) {
  return createWgwProjectOperations(account);
}
const urls = () => wgwFetch.mock.calls.map((call) => call[0]);

/** The `UserSettings/get` answer (JMAP, #3221) that carries the Teams. */
function userSettings(groups: unknown[]): Response {
  return json({
    methodResponses: [
      [
        "UserSettings/get",
        { state: "u1", list: [{ id: "singleton", username: "ada", groups }] },
        "get",
      ],
    ],
  });
}

beforeEach(() => {
  who = "ada";
  window.localStorage.clear();
  resetCrossTabLockForTests();
});

describe("createWgwProjectOperations", () => {
  it("lists active or archived Projects", async () => {
    wgwFetch.mockImplementation(async () => json({ list: [{ id: "p1" }] }));
    const operations = operationsWith();
    expect(await operations.list()).toEqual([{ id: "p1" }]);
    await operations.list({ archived: true });
    expect(wgwFetch.mock.calls.map((call) => call[0])).toEqual([
      "/projects",
      "/projects?archived=1",
    ]);
  });

  it("reads Team slugs, names and role from UserSettings", async () => {
    wgwFetch.mockImplementation(async () =>
      userSettings([
        { id: "principals/groups/design", displayName: "Design", isTeamAdmin: true },
        { id: "principals/groups/sales/", displayName: "Sales" },
      ]),
    );
    expect(await operationsWith().listTeams()).toEqual({
      username: "ada",
      teams: [
        { slug: "design", displayName: "Design", isTeamAdmin: true },
        { slug: "sales", displayName: "Sales", isTeamAdmin: false },
      ],
    });
  });

  it("posts a create and patches by id", async () => {
    wgwFetch.mockImplementation(async () => json({ id: "p1" }, 201));
    const operations = operationsWith();
    await operations.create({ teamSlug: "design", name: "Brand" });
    await operations.patch("p1", { name: "Brand book" });
    await operations.archive("p1");
    await operations.unarchive("p1");
    await operations.purge("p1");
    const [create, patch, archive, unarchive, purge] = wgwFetch.mock.calls;
    expect(create?.[0]).toBe("/projects");
    expect(create?.[1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ teamSlug: "design", name: "Brand" }),
    });
    expect(patch?.[0]).toBe("/projects/p1");
    expect(patch?.[1]).toMatchObject({ method: "PATCH" });
    expect(archive?.[0]).toBe("/projects/p1/archive");
    expect(unarchive?.[0]).toBe("/projects/p1/unarchive");
    expect(purge?.[0]).toBe("/projects/p1");
    expect(purge?.[1]).toMatchObject({ method: "DELETE" });
  });

  it("turns every failure into a WgwRequestError with the status", async () => {
    wgwFetch.mockImplementation(async () => json({ error: "Only a team admin can do this" }, 403));
    const failure = await operationsWith()
      .archive("p1")
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(WgwRequestError);
    expect((failure as WgwRequestError).status).toBe(403);
  });

  describe("shared list reads", () => {
    it("reads /projects and UserSettings once for any number of callers", async () => {
      wgwFetch.mockImplementation(async (path: string) =>
        path === "/projects" ? json({ list: [{ id: "p1" }] }) : userSettings([]),
      );
      const operations = operationsWith();
      await Promise.all([1, 2, 3, 4, 5].map(() => operations.list()));
      await Promise.all([1, 2, 3].map(() => operations.listTeams()));
      await operations.list();
      expect(urls().sort()).toEqual(["/jmap", "/projects"]);
    });

    it("a Project ring reads the Projects again, never the settings (#3221)", async () => {
      wgwFetch.mockImplementation(async (path: string) =>
        path === "/projects" ? json({ list: [] }) : userSettings([]),
      );
      const operations = operationsWith();
      await operations.listTeams();
      await operations.listTeams({ state: "S1" });
      await operations.listTeams({ state: "S2" });
      expect(urls()).toEqual(["/jmap"]);
    });

    it("reads once per push state, and again for a newer one", async () => {
      wgwFetch.mockImplementation(async () => json({ list: [] }));
      const operations = operationsWith();
      await Promise.all([1, 2, 3].map(() => operations.list({ state: "S1" })));
      await operations.list({ state: "S1" });
      expect(urls()).toEqual(["/projects"]);
      await operations.list({ state: "S2" });
      expect(urls()).toEqual(["/projects", "/projects"]);
    });

    it("a write drops the shared list, so the next read asks the server", async () => {
      wgwFetch.mockImplementation(async (path: string, init?: RequestInit) =>
        init?.method === "POST" ? json({ id: "p2" }, 201) : json({ list: [] }),
      );
      const operations = operationsWith();
      await operations.list();
      await operations.create({ teamSlug: "design", name: "Brand" });
      await operations.list();
      expect(urls()).toEqual(["/projects", "/projects", "/projects"]);
    });

    it("never hands one account's list to the next one signed in", async () => {
      wgwFetch.mockImplementation(async () => json({ list: [{ id: who }] }));
      const account = reads();
      const operations = operationsWith(account);
      expect(await operations.list()).toEqual([{ id: "ada" }]);
      who = "bob";
      expect(await operations.list()).toEqual([{ id: "bob" }]);
      account.invalidateAll();
      expect(await operations.list()).toEqual([{ id: "bob" }]);
      expect(urls()).toEqual(["/projects", "/projects", "/projects"]);
    });

    it("keeps archived Projects out of the shared list", async () => {
      wgwFetch.mockImplementation(async () => json({ list: [] }));
      const operations = operationsWith();
      await operations.list();
      await operations.list({ archived: true });
      await operations.list({ archived: true });
      expect(urls()).toEqual(["/projects", "/projects?archived=1", "/projects?archived=1"]);
    });

    it("answers a failed shared read with a WgwRequestError carrying the status", async () => {
      wgwFetch.mockImplementation(async () => json({ error: "no" }, 401));
      const failure = await operationsWith()
        .list()
        .catch((error: unknown) => error);
      expect((failure as WgwRequestError).status).toBe(401);
    });
  });
});
