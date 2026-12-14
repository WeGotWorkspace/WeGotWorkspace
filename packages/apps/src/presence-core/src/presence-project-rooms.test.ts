import { afterEach, describe, expect, it, vi } from "vitest";
import type { RtcPeerDescriptor } from "@/lib/rtc/types";
import {
  PRESENCE_DEDUPE_WINDOW_MS,
  PROJECT_ROOM_LINGER_MS,
  PresenceEnvelopeDedupe,
  ProjectRoomLinger,
  planProjectRooms,
  presenceProjectRoom,
  roomsForBroadcast,
  type ProjectRoomSource,
} from "@/presence-core/src/presence-project-rooms";
import type { PresenceEnvelope, PresenceMeshEvent } from "@/presence-core/src/presence-types";
import {
  TeamPresenceSession,
  type TeamRoomSession,
} from "@/presence-core/src/team-presence-session";

const TEAM = "groups.t1";
const LAUNCH = presenceProjectRoom("p-launch");
const LAUNCH_CHANNEL = "chat-launch";

const launch: ProjectRoomSource = {
  id: "p-launch",
  teamSlug: "t1",
  hasCollaborators: true,
  archived: false,
  resources: { channelId: LAUNCH_CHANNEL },
};

afterEach(() => {
  vi.useRealTimers();
});

describe("planProjectRooms", () => {
  const inside: ProjectRoomSource = { ...launch, id: "p-inside", hasCollaborators: false };
  const archived: ProjectRoomSource = { ...launch, id: "p-old", archived: true };

  it("gives a collaborator every Project room, and a member only the Projects they have open", () => {
    const projects = [launch, inside, archived];

    expect(planProjectRooms(projects, new Set(), new Set()).rooms).toEqual([LAUNCH]);
    expect(planProjectRooms(projects, new Set(["t1"]), new Set()).rooms).toEqual([]);
    expect(planProjectRooms(projects, new Set(["t1"]), new Set(["p-launch"])).rooms).toEqual([
      LAUNCH,
    ]);
    // No collaborators, or archived: no room, even when open.
    expect(
      planProjectRooms(projects, new Set(["t1"]), new Set(["p-inside", "p-old"])).rooms,
    ).toEqual([]);
  });

  it("maps only the channels of Projects that have a room", () => {
    const { channelRooms } = planProjectRooms(
      [
        launch,
        { ...launch, id: "p-inside", hasCollaborators: false, resources: { channelId: "chat-x" } },
      ],
      new Set(["t1"]),
      new Set(),
    );
    expect([...channelRooms]).toEqual([[LAUNCH_CHANNEL, LAUNCH]]);
  });
});

describe("roomsForBroadcast", () => {
  const channelRooms = new Map([[LAUNCH_CHANNEL, LAUNCH]]);
  const message = {
    id: "m1",
    channelId: LAUNCH_CHANNEL,
    authorId: "dave",
    authorName: "Dave",
    body: "hi",
    createdAt: 1,
  };

  it("sends every presence event type only where it belongs", () => {
    const rooms = [TEAM, LAUNCH];
    const cases: Array<[PresenceEnvelope, string[]]> = [
      [{ v: 1, kind: "presence", status: "away" }, [TEAM, LAUNCH]],
      [{ v: 1, kind: "chat", id: "c1", body: "team only", ts: 1 }, [TEAM]],
      [{ v: 1, kind: "typing" }, [TEAM]],
      [{ v: 1, kind: "typing", channel: LAUNCH_CHANNEL }, [TEAM, LAUNCH]],
      [{ v: 1, kind: "typing", channel: "chat-other" }, [TEAM]],
      [{ v: 1, kind: "channel-message", message }, [TEAM, LAUNCH]],
      [{ v: 1, kind: "channel-message", message: { ...message, channelId: "chat-other" } }, [TEAM]],
      [
        {
          v: 1,
          kind: "channel-message-patch",
          id: "m1",
          channel: LAUNCH_CHANNEL,
          body: "b",
          editedAt: 2,
        },
        [TEAM, LAUNCH],
      ],
      [
        { v: 1, kind: "channel-message-destroy", id: "m1", channel: LAUNCH_CHANNEL },
        [TEAM, LAUNCH],
      ],
      [
        {
          v: 1,
          kind: "channel-reaction",
          messageId: "m1",
          channel: LAUNCH_CHANNEL,
          emoji: "👍",
          on: true,
        },
        [TEAM, LAUNCH],
      ],
      [{ v: 1, kind: "call-active", channel: LAUNCH_CHANNEL, active: true }, [TEAM, LAUNCH]],
      [{ v: 1, kind: "check-now" }, [TEAM]],
      [{ v: 1, kind: "meet-join-hint", room: LAUNCH_CHANNEL }, [TEAM]],
    ];
    for (const [envelope, expected] of cases) {
      expect(roomsForBroadcast(envelope, rooms, channelRooms), envelope.kind).toEqual(expected);
    }
  });

  it("sends a collaborator's events to their Project room only", () => {
    expect(
      roomsForBroadcast({ v: 1, kind: "typing", channel: LAUNCH_CHANNEL }, [LAUNCH], channelRooms),
    ).toEqual([LAUNCH]);
    expect(
      roomsForBroadcast({ v: 1, kind: "chat", id: "c", body: "x", ts: 1 }, [LAUNCH], channelRooms),
    ).toEqual([]);
  });
});

describe("PresenceEnvelopeDedupe", () => {
  it("drops the copy from a second room, keeps a repeat over the same room", () => {
    let now = 1_000;
    const dedupe = new PresenceEnvelopeDedupe(() => now);
    const typing: PresenceEnvelope = { v: 1, kind: "typing", channel: LAUNCH_CHANNEL };

    expect(dedupe.accept("Dave", TEAM, typing)).toBe(true);
    expect(dedupe.accept("dave", LAUNCH, typing)).toBe(false);
    expect(dedupe.accept("dave", TEAM, typing)).toBe(true);
    now += PRESENCE_DEDUPE_WINDOW_MS + 1;
    expect(dedupe.accept("dave", LAUNCH, typing)).toBe(true);
  });

  it("applies a presence copy from every room: each room has its own peer id", () => {
    const dedupe = new PresenceEnvelopeDedupe(() => 1_000);
    const away: PresenceEnvelope = { v: 1, kind: "presence", status: "away" };

    expect(dedupe.accept("dave", TEAM, away)).toBe(true);
    expect(dedupe.accept("dave", LAUNCH, away)).toBe(true);
  });
});

describe("ProjectRoomLinger", () => {
  it("keeps a room 30 s after its view closes, and keeps it when reopened in time", () => {
    vi.useFakeTimers();
    const changes: string[][] = [];
    const linger = new ProjectRoomLinger((rooms) => changes.push(rooms));

    linger.update([LAUNCH]);
    linger.update([]);
    expect(linger.rooms()).toEqual([LAUNCH]);
    vi.advanceTimersByTime(PROJECT_ROOM_LINGER_MS - 1);
    linger.update([LAUNCH]);
    vi.advanceTimersByTime(PROJECT_ROOM_LINGER_MS);
    expect(linger.rooms()).toEqual([LAUNCH]);

    linger.update([]);
    vi.advanceTimersByTime(PROJECT_ROOM_LINGER_MS);
    expect(linger.rooms()).toEqual([]);
    expect(changes).toEqual([[LAUNCH], []]);
  });
});

/**
 * One room of one tab on a fake network: a broadcast reaches the same room of every other tab
 * that holds it, as the signaling room would.
 */
class NetRoom implements TeamRoomSession {
  readonly received: PresenceEnvelope[] = [];

  private readonly listeners = new Set<(event: PresenceMeshEvent) => void>();

  constructor(
    readonly net: Map<string, NetRoom[]>,
    readonly room: string,
    readonly user: string,
  ) {
    net.set(room, [...(net.get(room) ?? []), this]);
  }

  get peerId(): string {
    return `${this.user}@${this.room}`;
  }

  async join(): Promise<{ peerId: string }> {
    return { peerId: this.peerId };
  }

  async leave(): Promise<void> {}

  broadcast(envelope: PresenceEnvelope): void {
    for (const other of this.net.get(this.room) ?? []) {
      if (other !== this) other.deliver(this.peerId, envelope);
    }
  }

  sendTo(peerId: string, envelope: PresenceEnvelope): void {
    const target = (this.net.get(this.room) ?? []).find((room) => room.peerId === peerId);
    target?.deliver(this.peerId, envelope);
  }

  deliver(peerId: string, envelope: PresenceEnvelope): void {
    for (const listener of this.listeners) listener({ type: "envelope", peerId, envelope });
  }

  getRoomPeers(): RtcPeerDescriptor[] {
    return (this.net.get(this.room) ?? [])
      .filter((room) => room !== this)
      .map((room) => ({ id: room.peerId, name: room.user, user: room.user }));
  }

  isLinked(): boolean {
    return true;
  }

  onEvent(listener: (event: PresenceMeshEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  ownPeers(): { room: string; peerId: string }[] {
    return [{ room: this.room, peerId: this.peerId }];
  }

  setSteadyScale(): void {}
}

function tab(net: Map<string, NetRoom[]>, user: string, rooms: string[]) {
  const channelRooms = new Map([[LAUNCH_CHANNEL, LAUNCH]]);
  const dedupe = new PresenceEnvelopeDedupe();
  const session = new TeamPresenceSession({
    createRoomSession: (room) => new NetRoom(net, room, user),
    route: (envelope, held) => roomsForBroadcast(envelope, held, channelRooms),
    acceptEnvelope: (sender, room, envelope) => dedupe.accept(sender, room, envelope),
  });
  const received: PresenceEnvelope[] = [];
  session.onEvent((event) => {
    if (event.type === "envelope") received.push(event.envelope);
  });
  session.setRooms(rooms);
  return { session, received };
}

describe("a member's Project-channel event", () => {
  it("reaches a Team member without the Project open, a member with it open and a collaborator, once each", async () => {
    const net = new Map<string, NetRoom[]>();
    const dave = tab(net, "dave", [TEAM, LAUNCH]);
    const bob = tab(net, "bob", [TEAM]);
    const erin = tab(net, "erin", [TEAM, LAUNCH]);
    const gina = tab(net, "gst-gina", [LAUNCH]);
    await Promise.all([dave, bob, erin, gina].map(({ session }) => session.join("x")));

    const typing: PresenceEnvelope = { v: 1, kind: "typing", channel: LAUNCH_CHANNEL };
    dave.session.broadcast(typing);

    expect(bob.received).toEqual([typing]);
    expect(erin.received).toEqual([typing]);
    expect(gina.received).toEqual([typing]);
  });

  it("from a collaborator reaches only the Project room", async () => {
    const net = new Map<string, NetRoom[]>();
    const gina = tab(net, "gst-gina", [LAUNCH]);
    const bob = tab(net, "bob", [TEAM]);
    const dave = tab(net, "dave", [TEAM, LAUNCH]);
    await Promise.all([gina, bob, dave].map(({ session }) => session.join("x")));

    gina.session.broadcast({ v: 1, kind: "typing", channel: LAUNCH_CHANNEL });
    gina.session.broadcast({ v: 1, kind: "chat", id: "c", body: "team chat", ts: 1 });

    expect(bob.received).toEqual([]);
    expect(dave.received).toEqual([{ v: 1, kind: "typing", channel: LAUNCH_CHANNEL }]);
  });

  it("sent to one user goes over one room only", async () => {
    const net = new Map<string, NetRoom[]>();
    const dave = tab(net, "dave", [TEAM, LAUNCH]);
    const erin = tab(net, "erin", [TEAM, LAUNCH]);
    await Promise.all([dave, erin].map(({ session }) => session.join("x")));
    const envelope: PresenceEnvelope = {
      v: 1,
      kind: "channel-message",
      message: {
        id: "m1",
        channelId: LAUNCH_CHANNEL,
        authorId: "dave",
        authorName: "Dave",
        body: "hi",
        createdAt: 1,
      },
    };

    for (const peer of dave.session.peersForUsername("erin"))
      dave.session.sendTo(peer.id, envelope);

    expect(erin.received).toEqual([envelope]);
  });
});
