/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import type { InboundWake } from "@/lib/jmap-client/push/mesh-check-now";
import type { RtcPeerDescriptor } from "@/lib/rtc/types";
import {
  parsePresenceEnvelope,
  serializePresenceEnvelope,
} from "@/presence-core/src/presence-envelope";
import { createPresenceStore, type PresenceStore } from "@/presence-core/src/presence-store";
import type { PresenceEnvelope, PresenceMeshEvent } from "@/presence-core/src/presence-types";
import {
  TeamPresenceSession,
  type TeamRoomSession,
} from "@/presence-core/src/team-presence-session";

/**
 * Room wakes over real presence stores and multi-room sessions (#2982). Rooms are an in-memory
 * network: every message goes through the wire parser, like a data channel.
 */
class Net {
  readonly rooms = new Map<string, Map<string, NetRoom>>();

  /** Every envelope sent, as `room sender->receiver`. */
  readonly log: string[] = [];

  join(room: NetRoom): void {
    const peers = this.rooms.get(room.room) ?? new Map<string, NetRoom>();
    peers.set(room.peerId, room);
    this.rooms.set(room.room, peers);
    for (const other of peers.values()) other.emit({ type: "roster" });
  }

  peersOf(room: string, exceptPeerId: string): RtcPeerDescriptor[] {
    return [...(this.rooms.get(room)?.values() ?? [])]
      .filter((peer) => peer.peerId !== exceptPeerId)
      .map((peer) => ({ id: peer.peerId, user: peer.user, name: peer.user }));
  }

  deliver(room: string, from: NetRoom, toPeerId: string, envelope: PresenceEnvelope): void {
    const target = this.rooms.get(room)?.get(toPeerId);
    if (!target) return;
    const wire = parsePresenceEnvelope(serializePresenceEnvelope(envelope));
    if (!wire) return;
    this.log.push(`${room} ${from.user}->${target.user}`);
    target.emit({ type: "envelope", peerId: from.peerId, envelope: wire });
  }
}

class NetRoom implements TeamRoomSession {
  private readonly listeners = new Set<(event: PresenceMeshEvent) => void>();

  constructor(
    private readonly net: Net,
    readonly room: string,
    readonly peerId: string,
    readonly user: string,
  ) {}

  async join(): Promise<{ peerId: string }> {
    this.net.join(this);
    return { peerId: this.peerId };
  }

  async leave(): Promise<void> {}

  broadcast(envelope: PresenceEnvelope): void {
    for (const peer of this.getRoomPeers()) this.sendTo(peer.id, envelope);
  }

  sendTo(peerId: string, envelope: PresenceEnvelope): void {
    this.net.deliver(this.room, this, peerId, envelope);
  }

  getRoomPeers(): RtcPeerDescriptor[] {
    return this.net.peersOf(this.room, this.peerId);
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

  emit(event: PresenceMeshEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}

type Browser = { store: PresenceStore; wakes: InboundWake[] };

const stores: PresenceStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.stop();
});

/** A browser of `user` holding `rooms`; members of Team `studio` relay for Project `p1`. */
async function browser(
  net: Net,
  user: string,
  rooms: string[],
  tab = "1",
  relay = rooms.includes("groups.studio"),
): Promise<Browser> {
  const store = createPresenceStore({
    createSession: () => {
      const session = new TeamPresenceSession({
        createRoomSession: (room) => new NetRoom(net, room, `${user}-${tab}-${room}`, user),
      });
      session.setRooms(rooms);
      return session;
    },
    joinMode: "eager",
    visibility: null,
    wakeRelayTeamRoomOf: relay
      ? (room) => (room === "projects.p1" ? "groups.studio" : null)
      : undefined,
  });
  stores.push(store);
  const wakes: InboundWake[] = [];
  store.subscribeCheckNow((wake) => wakes.push(wake));
  store.start({ username: user, displayName: user });
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { store, wakes };
}

describe("room wakes over presence", () => {
  it("a collaborator write reaches a member who has only the Team room open, relayed once", async () => {
    const net = new Net();
    const carol = await browser(net, "carol", ["projects.p1"]); // collaborator
    const mia = await browser(net, "mia", ["groups.studio", "projects.p1"]); // member, Project open
    const max = await browser(net, "max", ["groups.studio"]); // member, Project not open

    carol.store.sendRoomWake("projects.p1");

    expect(mia.wakes).toEqual([{ room: "projects.p1", sender: "carol", heardOnOwnMesh: true }]);
    expect(max.wakes).toEqual([{ room: "groups.studio", sender: "mia", heardOnOwnMesh: true }]);
    expect(carol.wakes).toEqual([]);
    expect(net.log).toEqual(["projects.p1 carol->mia", "groups.studio mia->max"]);
  });

  it("every member in both rooms relays once, and nobody relays a relayed wake", async () => {
    const net = new Net();
    const carol = await browser(net, "carol", ["projects.p1"]);
    const mia = await browser(net, "mia", ["groups.studio", "projects.p1"]);
    const noor = await browser(net, "noor", ["groups.studio", "projects.p1"]);
    const max = await browser(net, "max", ["groups.studio"]);

    carol.store.sendRoomWake("projects.p1");

    // Max gets one copy per relaying member; his bell leader merges them in one wake gap.
    expect(max.wakes.map((w) => `${w.room} ${w.sender}`).sort()).toEqual([
      "groups.studio mia",
      "groups.studio noor",
    ]);
    // Mia and Noor hear each other's relay in the Team room and do not forward it again.
    expect(net.log.filter((line) => line.startsWith("groups.studio"))).toHaveLength(4);
    expect(mia.wakes.map((w) => `${w.room} ${w.sender}`).sort()).toEqual([
      "groups.studio noor",
      "projects.p1 carol",
    ]);
    expect(noor.wakes).toHaveLength(2);
  });

  it("a member's Project write wakes both rooms and is not relayed", async () => {
    const net = new Net();
    const carol = await browser(net, "carol", ["projects.p1"]);
    const mia = await browser(net, "mia", ["groups.studio", "projects.p1"]);
    const max = await browser(net, "max", ["groups.studio"]);

    mia.store.sendRoomWake("groups.studio");
    mia.store.sendRoomWake("projects.p1");

    expect(carol.wakes).toEqual([{ room: "projects.p1", sender: "mia", heardOnOwnMesh: true }]);
    expect(max.wakes).toEqual([{ room: "groups.studio", sender: "mia", heardOnOwnMesh: true }]);
    expect(net.log).toEqual(["groups.studio mia->max", "projects.p1 mia->carol"]);
  });

  it("skips the writer's own other devices and rooms this tab does not hold", async () => {
    const net = new Net();
    const mia = await browser(net, "mia", ["groups.studio"]);
    const miaPhone = await browser(net, "mia", ["groups.studio"], "phone");
    const max = await browser(net, "max", ["groups.studio"]);

    mia.store.sendRoomWake("groups.studio");
    mia.store.sendRoomWake("groups.other");
    mia.store.sendRoomWake("f_doc");

    expect(miaPhone.wakes).toEqual([]);
    expect(max.wakes).toEqual([{ room: "groups.studio", sender: "mia", heardOnOwnMesh: true }]);
    expect(net.log).toEqual(["groups.studio mia->max"]);
  });

  it("sends at most one wake per room per gap", async () => {
    const net = new Net();
    const mia = await browser(net, "mia", ["groups.studio"]);
    const max = await browser(net, "max", ["groups.studio"]);

    for (let i = 0; i < 5; i++) mia.store.sendRoomWake("groups.studio");

    expect(max.wakes).toHaveLength(1);
  });
});
