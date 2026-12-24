import { createMemoryHistory } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";
import { createWeGotWorkspaceRouter } from "@/wegotworkspace/src/wegotworkspace-routes";
import shellRoutes from "../../../../api/app/Ui/shell-routes.json";

/*
 * The server answers a hard refresh only for the top-level paths in
 * packages/api/app/Ui/shell-routes.json; every other path falls through to
 * WebDAV and answers 404. This keeps that file and the real router in step.
 * Add a new top-level route to the router, and this test fails until the same
 * path is in the JSON file.
 */
/** Router paths the server serves another way: /install has its own dist, /mail is an unshipped redirect. */
const NOT_ON_THE_SHELL_LIST = new Set(["/install", "/mail"]);

function topLevel(path: string): string {
  const segment = path.split("/").filter(Boolean)[0];
  return segment === undefined ? "/" : `/${segment}`;
}

describe("shell routes the server must answer on a hard refresh", () => {
  const router = createWeGotWorkspaceRouter({ mode: "live", history: createMemoryHistory() });
  const routerPrefixes = new Set(
    Object.keys(router.routesByPath)
      .map(topLevel)
      .filter((prefix) => !NOT_ON_THE_SHELL_LIST.has(prefix)),
  );
  const listed = new Set<string>(shellRoutes);

  it("lists every top-level route of the router", () => {
    expect([...routerPrefixes].filter((prefix) => !listed.has(prefix)).sort()).toEqual([]);
  });

  it("lists no path the router does not have", () => {
    expect([...listed].filter((prefix) => !routerPrefixes.has(prefix)).sort()).toEqual([]);
  });

  it("sees the suite home views and the apps", () => {
    for (const prefix of ["/overview", "/today", "/activity", "/tasks", "/drive"]) {
      expect(routerPrefixes.has(prefix)).toBe(true);
    }
  });
});
