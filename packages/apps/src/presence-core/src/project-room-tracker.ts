import { teamWakeRoom } from "@/lib/live/wake/wake-rooms";
import { projectsStore, type ProjectsStore } from "@/lib/projects/projects-store";
import {
  PresenceEnvelopeDedupe,
  ProjectRoomLinger,
  planProjectRooms,
  presenceProjectRoom,
  roomsForBroadcast,
} from "@/presence-core/src/presence-project-rooms";
import type { PresenceEnvelope } from "@/presence-core/src/presence-types";
import {
  readFilteredProjectId,
  readOpenChannelIds,
  subscribeProjectRoomViews,
} from "@/lib/presence/project-room-views";

const GROUP_ROOM_PREFIX = "groups.";

export type ProjectRoomTrackerOptions = {
  /** The held Project rooms changed. */
  onChange: () => void;
  store?: ProjectsStore;
  readViews?: () => { filteredProjectId: string | null; openChannelIds: ReadonlySet<string> };
  subscribeViews?: (listener: () => void) => () => void;
};

function readViews() {
  return { filteredProjectId: readFilteredProjectId(), openChannelIds: readOpenChannelIds() };
}

/**
 * The Project rooms of the tab that holds the presence rooms (#2841 chunk D-apps): follows the
 * Projects list, the user's Teams and the open Project views, and routes and dedupes envelopes
 * for {@link TeamPresenceSession}.
 */
export class ProjectRoomTracker {
  private readonly store: ProjectsStore;

  private readonly linger: ProjectRoomLinger;

  private readonly dedupe = new PresenceEnvelopeDedupe();

  private channelRooms = new Map<string, string>();

  private teamSlugs = new Set<string>();

  private unsubscribers: Array<() => void> = [];

  constructor(private readonly options: ProjectRoomTrackerOptions) {
    this.store = options.store ?? projectsStore();
    this.linger = new ProjectRoomLinger(() => options.onChange());
  }

  start(): void {
    if (this.unsubscribers.length > 0) return;
    this.unsubscribers = [
      this.store.subscribe(() => this.plan()),
      (this.options.subscribeViews ?? subscribeProjectRoomViews)(() => this.plan()),
    ];
    // No read of its own: the shell's ProjectsSync loads the list once per tab, and a second
    // read here doubled /projects for five apps in one browser (projects-room-reads-shared).
    this.plan();
  }

  stop(): void {
    for (const unsubscribe of this.unsubscribers) unsubscribe();
    this.unsubscribers = [];
    this.linger.stop();
  }

  /** The user's own Team rooms (`groups.{slug}`): their Projects are member Projects. */
  setTeamRooms(rooms: readonly string[]): void {
    this.teamSlugs = new Set(
      rooms
        .filter((room) => room.startsWith(GROUP_ROOM_PREFIX))
        .map((room) => room.slice(GROUP_ROOM_PREFIX.length)),
    );
    this.plan();
  }

  rooms(): string[] {
    return this.linger.rooms();
  }

  route = (envelope: PresenceEnvelope, rooms: readonly string[]): string[] =>
    roomsForBroadcast(envelope, rooms, this.channelRooms);

  acceptEnvelope = (sender: string, room: string, envelope: PresenceEnvelope): boolean =>
    this.dedupe.accept(sender, room, envelope);

  /**
   * The Team room of a Project room, when that Team is one of this user's own (a member), else
   * null (a collaborator, or a Project not in the list). The collaborator relay reads it (#2982).
   */
  teamRoomOf = (projectRoom: string): string | null => {
    if (!this.linger.rooms().includes(projectRoom)) return null;
    const project = this.store
      .getSnapshot()
      .projects.find((entry) => presenceProjectRoom(entry.id) === projectRoom);
    if (!project || !this.teamSlugs.has(project.teamSlug)) return null;
    return teamWakeRoom(project.teamSlug);
  };

  /** A Project room refused us (collaborator removed, Project archived): read the list again. */
  refused(room: string): void {
    this.linger.dropNow(room);
    void this.store.load();
  }

  private plan(): void {
    const { projects } = this.store.getSnapshot();
    const views = (this.options.readViews ?? readViews)();
    const wanted = new Set<string>();
    if (views.filteredProjectId) wanted.add(views.filteredProjectId);
    for (const project of projects) {
      const channel = project.resources.channelId;
      if (channel && views.openChannelIds.has(channel)) wanted.add(project.id);
    }
    const plan = planProjectRooms(projects, this.teamSlugs, wanted);
    this.channelRooms = plan.channelRooms;
    this.linger.update(plan.rooms);
  }
}
