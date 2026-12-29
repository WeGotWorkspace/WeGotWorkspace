// @vitest-environment jsdom
import { describe, expect, it, expectTypeOf, vi } from "vitest";
import type { Project } from "@wgw/openapi-types/projects-types";
import { createMockProjectOperations } from "@/lib/api/mock/projects";
import { createWgwProjectOperations } from "@/lib/api/wgw/projects";
import { createAccountReads } from "@/lib/api/wgw/shared-account-read";
import type { WorkspaceProject } from "@/lib/projects/projects-store";

const wgwFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/wgw/http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/wgw/http")>()),
  wgwFetch,
}));

/** Minimal OpenAPI-shaped Project: every field the API sends. */
const apiProject = {
  id: "01hzzzzzzzzzzzzzzzzzzzzzzz",
  teamSlug: "design",
  slug: "website",
  name: "Website",
  color: "#3b82f6",
  isDefault: false,
  archived: false,
  archivedAt: null,
  mayManage: true,
  hasCollaborators: false,
  resources: {
    calendarId: "1",
    taskListId: "2",
    notebookId: "3",
    channelId: "4",
    driveFolderId: "5",
    driveFolderPath: "groups/design/Website",
  },
} satisfies Project;

describe("Projects UI ↔ OpenAPI contract", () => {
  it("the workspace Project is the API Project plus the Team name", () => {
    expectTypeOf<WorkspaceProject>().toEqualTypeOf<Project & { teamName: string }>();
  });

  it("the list answer is the API's Project objects", () => {
    expectTypeOf<
      Awaited<ReturnType<ReturnType<typeof createWgwProjectOperations>["list"]>>
    >().toEqualTypeOf<Project[]>();
  });

  it("the live client hands the API rows over unchanged", async () => {
    // Project/query then Project/get (#3226): the rows of the get go through as they are.
    wgwFetch.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            methodResponses: [
              ["Project/query", { ids: [apiProject.id], total: 1, position: 0 }, "q"],
              ["Project/get", { state: "S1", list: [apiProject] satisfies Project[] }, "g"],
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );
    const reads = createAccountReads({
      fetch: (path, init) => wgwFetch(path, init),
      readJson: (res) => res.json(),
      identity: () => "ada",
    });
    reads.resetForTests();
    expect(await createWgwProjectOperations(reads).list()).toEqual([apiProject]);
  });

  it("the mock source sends the same fields as the API", async () => {
    const [row] = await createMockProjectOperations().list();
    expect(Object.keys(row ?? {}).sort()).toEqual(Object.keys(apiProject).sort());
    expect(Object.keys(row?.resources ?? {}).sort()).toEqual(
      Object.keys(apiProject.resources).sort(),
    );
  });
});
