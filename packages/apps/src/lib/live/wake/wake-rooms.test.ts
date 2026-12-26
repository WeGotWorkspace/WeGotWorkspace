import { describe, expect, it } from "vitest";
import { presenceProjectRoom } from "@/presence-core/src/presence-project-rooms";
import { presenceGroupRoom } from "@/presence-core/src/presence-types";
import { pickWakeRooms, projectWakeRoom, teamWakeRoom } from "./wake-rooms";

describe("wake room picker", () => {
  it("uses the presence room tokens", () => {
    expect(teamWakeRoom("studio")).toBe(presenceGroupRoom("studio"));
    expect(projectWakeRoom("p1")).toBe(presenceProjectRoom("p1"));
  });

  it("wakes the Team room for a Team write", () => {
    expect(pickWakeRooms([{ room: "team", teamSlug: "studio" }])).toEqual(["groups.studio"]);
  });

  it("wakes the Project room and its Team room for a Project write", () => {
    expect(pickWakeRooms([{ room: "project", projectId: "p1", teamSlug: "studio" }])).toEqual([
      "groups.studio",
      "projects.p1",
    ]);
    expect(pickWakeRooms([{ room: "project", projectId: "p1", teamSlug: null }])).toEqual([
      "projects.p1",
    ]);
  });

  it("wakes a document's collab room and a call's room, deduped", () => {
    expect(
      pickWakeRooms([
        { room: "doc", collabRoom: "groups/studio/plan.md" },
        { room: "doc", collabRoom: "groups/studio/plan.md" },
        { room: "meet", meetRoom: "meet.room-1" },
        { room: "team", teamSlug: "studio" },
      ]),
    ).toEqual(["doc:groups/studio/plan.md", "groups.studio", "meet.room-1"]);
  });

  it("sends nothing for the reserved own room", () => {
    expect(pickWakeRooms([{ room: "own" }])).toEqual([]);
  });
});
