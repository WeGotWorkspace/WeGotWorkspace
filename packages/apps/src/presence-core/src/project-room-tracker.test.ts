import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ProjectsSnapshot,
  ProjectsStore,
  WorkspaceProject,
} from "@/lib/projects/projects-store";
import { PROJECT_ROOM_LINGER_MS } from "@/presence-core/src/presence-project-rooms";
import { ProjectRoomTracker } from "@/presence-core/src/project-room-tracker";

function project(id: string, teamSlug: string, hasCollaborators = true): WorkspaceProject {
  return {
    id,
    teamSlug,
    teamName: teamSlug,
    slug: id,
    name: id,
    color: null,
    isDefault: false,
    archived: false,
    archivedAt: null,
    mayManage: false,
    hasCollaborators,
    resources: {
      calendarId: null,
      taskListId: null,
      notebookId: null,
      channelId: `chat-${id}`,
      driveFolderId: null,
      driveFolderPath: null,
    },
  } as WorkspaceProject;
}

function fakeStore(projects: WorkspaceProject[]) {
  let snapshot: ProjectsSnapshot = { status: "ready", projects, teams: [], archived: [] };
  const listeners = new Set<() => void>();
  const load = vi.fn(async () => true);
  const store = {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    load,
  } as unknown as ProjectsStore;
  return {
    store,
    load,
    set(next: WorkspaceProject[]) {
      snapshot = { ...snapshot, projects: next };
      for (const listener of listeners) listener();
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

function tracker(
  store: ProjectsStore,
  views: { filteredProjectId: string | null; open: string[] },
) {
  let notify = () => {};
  const changes: string[][] = [];
  const instance: ProjectRoomTracker = new ProjectRoomTracker({
    store,
    onChange: () => changes.push(instance.rooms()),
    readViews: () => ({
      filteredProjectId: views.filteredProjectId,
      openChannelIds: new Set(views.open),
    }),
    subscribeViews: (listener) => {
      notify = listener;
      return () => {};
    },
  });
  return { instance, changes, viewsChanged: () => notify() };
}

describe("ProjectRoomTracker", () => {
  it("joins a collaborator's Project rooms at once and a member's only while a view is open", () => {
    vi.useFakeTimers();
    const fake = fakeStore([
      project("launch", "t1"),
      project("inside", "t1", false),
      project("away", "t2"),
    ]);
    const views = { filteredProjectId: null as string | null, open: [] as string[] };
    const { instance, viewsChanged } = tracker(fake.store, views);

    instance.setTeamRooms(["groups.t1"]);
    instance.start();
    // t2 is not one of the user's Teams: they collaborate on "away".
    expect(instance.rooms()).toEqual(["projects.away"]);

    views.filteredProjectId = "launch";
    viewsChanged();
    expect(instance.rooms()).toEqual(["projects.away", "projects.launch"]);

    views.filteredProjectId = null;
    views.open = ["chat-launch"];
    viewsChanged();
    expect(instance.rooms()).toEqual(["projects.away", "projects.launch"]);

    views.open = [];
    viewsChanged();
    vi.advanceTimersByTime(PROJECT_ROOM_LINGER_MS);
    expect(instance.rooms()).toEqual(["projects.away"]);
  });

  it("drops a refused room at once and reads the Projects again", () => {
    const fake = fakeStore([project("away", "t2")]);
    const { instance, changes } = tracker(fake.store, { filteredProjectId: null, open: [] });
    instance.start();
    changes.length = 0;

    instance.refused("projects.away");

    // The session is told to leave at once, before the Projects list is read again.
    expect(changes).toEqual([[]]);
    expect(fake.load).toHaveBeenCalled();
    fake.set([]);
    expect(instance.rooms()).toEqual([]);
  });

  it("routes a Project-channel event to the Project room only for Projects with a room", () => {
    const fake = fakeStore([project("launch", "t1"), project("inside", "t1", false)]);
    const { instance } = tracker(fake.store, { filteredProjectId: "launch", open: [] });
    instance.setTeamRooms(["groups.t1"]);
    instance.start();
    const rooms = ["groups.t1", "projects.launch"];

    expect(instance.route({ v: 1, kind: "typing", channel: "chat-launch" }, rooms)).toEqual(rooms);
    expect(instance.route({ v: 1, kind: "typing", channel: "chat-inside" }, rooms)).toEqual([
      "groups.t1",
    ]);
  });
});
