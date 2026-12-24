import { describe, expect, it } from "vitest";
import type { WorkspaceProject } from "@/lib/projects/projects-store";
import { fileSourceOf } from "@/wegotworkspace/src/dashboard/dashboard-files";

const project = (name: string, folder: string, color: string): WorkspaceProject =>
  ({
    id: name,
    name,
    color,
    resources: { driveFolderPath: folder },
  }) as unknown as WorkspaceProject;

describe("fileSourceOf", () => {
  it("picks the longest matching folder prefix, not the longest name", () => {
    const outer = project("A very long outer name", "groups/studio/Work", "#111111");
    const inner = project("Inner", "groups/studio/Work/Inner", "#222222");
    expect(fileSourceOf("/groups/studio/Work/Inner/plan.txt", [outer, inner], [])).toEqual({
      label: "Inner",
      color: "#222222",
    });
    expect(fileSourceOf("/groups/studio/Work/other.txt", [outer, inner], [])).toEqual({
      label: "A very long outer name",
      color: "#111111",
    });
  });

  it("falls back to the Team, and shows nothing for personal files", () => {
    const teams = [{ slug: "studio", displayName: "Studio" }];
    expect(fileSourceOf("/groups/studio/x.txt", [], teams)).toEqual({ label: "Studio" });
    expect(fileSourceOf("/users/me/x.txt", [], teams)).toBeUndefined();
  });
});
