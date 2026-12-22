import { describe, expect, it } from "vitest";
import { docsCollabRoomKey } from "@/lib/collab/docs-collab-persistence";
import {
  addressBookWakeTargets,
  collectionWakeTargets,
  documentWakeTargets,
  drivePathWakeTargets,
  projectWakeTarget,
  type WakeProject,
} from "./wake-targets";

const projects: WakeProject[] = [
  { id: "p1", teamSlug: "studio", resources: { driveFolderPath: "groups/studio/Launch" } },
  { id: "p2", teamSlug: "studio", resources: { driveFolderPath: null } },
];

describe("wake targets (#2983)", () => {
  it("a Team collection wakes its Team, a Project collection its Project and Team", () => {
    expect(collectionWakeTargets({ scope: "group", groupSlug: "studio" }, projects)).toEqual([
      { room: "team", teamSlug: "studio" },
    ]);
    expect(
      collectionWakeTargets({ scope: "group", groupSlug: "studio", projectId: "p1" }, projects),
    ).toEqual([{ room: "project", projectId: "p1", teamSlug: "studio" }]);
  });

  it("a collaborator's Project collection finds the Team through the Projects it knows", () => {
    // A collaborator may see no groupSlug; the Project list still names the Team.
    expect(collectionWakeTargets({ projectId: "p2" }, projects)).toEqual([
      { room: "project", projectId: "p2", teamSlug: "studio" },
    ]);
    expect(projectWakeTarget("unknown", null, projects)).toEqual({
      room: "project",
      projectId: "unknown",
      teamSlug: null,
    });
  });

  it("a personal collection wakes only Teams it is granted to; user grants stay named", () => {
    expect(
      collectionWakeTargets(
        {
          scope: "personal",
          shareWith: {
            alice: { mayRead: true },
            "groups/ops": { mayRead: true },
            "groups/x": null,
          },
        },
        projects,
      ),
    ).toEqual([{ room: "team", teamSlug: "ops" }]);
    expect(collectionWakeTargets({ scope: "personal" }, projects)).toEqual([]);
    expect(collectionWakeTargets(null, projects)).toEqual([]);
  });

  it("a Team address book is woken by its id", () => {
    expect(addressBookWakeTargets("group-studio")).toEqual([{ room: "team", teamSlug: "studio" }]);
    expect(addressBookWakeTargets("default")).toEqual([]);
    expect(addressBookWakeTargets("shared-abc")).toEqual([]);
  });

  it("a Drive path inside a Project folder wakes the Project, a Team folder the Team", () => {
    const project = [{ room: "project", projectId: "p1", teamSlug: "studio" }];
    expect(drivePathWakeTargets("/groups/studio/Launch", projects)).toEqual(project);
    expect(drivePathWakeTargets("/groups/studio/Launch/brief/a.md", projects)).toEqual(project);
    expect(drivePathWakeTargets("/groups/studio/Launchpad/a.md", projects)).toEqual([
      { room: "team", teamSlug: "studio" },
    ]);
    expect(drivePathWakeTargets("/users/ada/notes.md", projects)).toEqual([]);
    expect(drivePathWakeTargets("", projects)).toEqual([]);
  });

  it("a document thread wakes the document's room and its folder's room", () => {
    expect(documentWakeTargets("/groups/studio/Launch/brief.md", projects)).toEqual([
      { room: "doc", collabRoom: "groups/studio/Launch/brief.md" },
      { room: "project", projectId: "p1", teamSlug: "studio" },
    ]);
    expect(documentWakeTargets("/users/ada/private.md", projects)).toEqual([
      { room: "doc", collabRoom: "users/ada/private.md" },
    ]);
  });

  it("names the doc room as the collab session does", () => {
    for (const path of ["/groups/studio/Launch/brief.md", "users/ada//x.md", "/Shared/a b.md"]) {
      expect(documentWakeTargets(path, [])[0]).toEqual({
        room: "doc",
        collabRoom: docsCollabRoomKey(path),
      });
    }
  });
});
