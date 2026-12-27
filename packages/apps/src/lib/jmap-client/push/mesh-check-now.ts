import type { InboundWake } from "@/lib/live/wake/wake-relay";

export type { InboundWake } from "@/lib/live/wake/wake-relay";

/**
 * What a mesh offers push (#1662, #1943, room wakes #2982): a throttled, targeted `check-now`
 * send, the wakes peers sent this tab (with the room and sender), and whether the mesh is
 * linked. The presence store implements it today; collab and Meet meshes plug in the same way
 * (#2983). `src/lib` holds only the port, so lib code never imports a `*-core` package.
 */
export type MeshCheckNowPort = {
  /** Nudge these users' browsers. Unknown or offline users just miss it. */
  sendCheckNow(usernames: readonly string[]): void;
  /** A peer sent this tab a `check-now`; returns the unsubscribe function. */
  subscribeCheckNow(listener: (wake: InboundWake) => void): () => void;
  /** Whether this mesh carries `room` (presence: Team and Project rooms). */
  holdsRoom?(room: string): boolean;
  /** Wake every linked peer in `room` except this user's own peers (throttled per room). */
  sendRoomWake?(room: string): void;
  /**
   * True while this browser's mesh has an open data channel to a peer of
   * another user. Every tab knows it, also one that does not dial the mesh.
   */
  meshLinked(): boolean;
  /**
   * True while every other user's peer in this mesh's rooms is linked (#2523 section 8): their
   * UI writes reach this browser as wakes. A room with no other peer online is complete. A mesh
   * without a roster leaves it out and counts as complete.
   */
  meshComplete?(): boolean;
  /** Called when `meshLinked()` or `meshComplete()` changes; returns the unsubscribe function. */
  subscribeMeshLinked(listener: () => void): () => void;
};

const ports = new Set<MeshCheckNowPort>();
const portListeners = new Set<() => void>();

function portsChanged(): void {
  for (const listener of [...portListeners]) listener();
}

/** A mesh (the presence provider, later collab and Meet) registers here; returns the unregister function. */
export function registerMeshCheckNowPort(next: MeshCheckNowPort): () => void {
  ports.add(next);
  portsChanged();
  return () => {
    if (!ports.delete(next)) return;
    portsChanged();
  };
}

/**
 * After a successful write: ask these users' browsers to check the server now.
 * Send only to users known to share the written data or named by the server as
 * notified. Without a mesh this does nothing; the event source still delivers.
 */
export function sendMeshCheckNow(usernames: readonly string[]): void {
  if (usernames.length === 0) return;
  for (const port of ports) port.sendCheckNow(usernames);
}

/**
 * Wake these rooms (#2982): each room goes to the meshes that carry it. A room no mesh of this
 * tab carries is skipped, so a collaborator's Project write sends no Team-room wake.
 */
export function sendMeshRoomWake(rooms: readonly string[]): void {
  for (const room of rooms) {
    for (const port of ports) {
      if (port.holdsRoom?.(room) && port.sendRoomWake) port.sendRoomWake(room);
    }
  }
}

/** Calls `listener` for every `check-now` this tab receives, across store swaps. */
export function subscribeMeshCheckNow(listener: (wake: InboundWake) => void): () => void {
  const detach = new Map<MeshCheckNowPort, () => void>();
  const attach = () => {
    for (const [port, stop] of detach) {
      if (ports.has(port)) continue;
      stop();
      detach.delete(port);
    }
    for (const port of ports) {
      if (!detach.has(port)) detach.set(port, port.subscribeCheckNow(listener));
    }
  };
  attach();
  portListeners.add(attach);
  return () => {
    portListeners.delete(attach);
    for (const stop of detach.values()) stop();
    detach.clear();
  };
}

/** Whether this browser's mesh is linked; false while no mesh runs. */
export function meshLinked(): boolean {
  for (const port of ports) if (port.meshLinked()) return true;
  return false;
}

/**
 * Whether the doorbell may use its slow class (#2984): linked to someone, and complete in every
 * mesh. One colleague whose link is missing keeps this browser on the regular interval, so their
 * writes are never one slow interval late (the safe failure).
 */
export function meshSlowClassReady(): boolean {
  if (!meshLinked()) return false;
  for (const port of ports) if (port.meshComplete?.() === false) return false;
  return true;
}

/** Calls `listener` when `meshLinked()` or `meshSlowClassReady()` may have changed, across store swaps. */
export function subscribeMeshLinked(listener: () => void): () => void {
  const detach = new Map<MeshCheckNowPort, () => void>();
  const sync = (notify: boolean) => {
    let changed = false;
    for (const [port, stop] of detach) {
      if (ports.has(port)) continue;
      stop();
      detach.delete(port);
      changed = true;
    }
    for (const port of ports) {
      if (detach.has(port)) continue;
      detach.set(port, port.subscribeMeshLinked(listener));
      changed = true;
    }
    if (notify && changed) listener();
  };
  sync(false);
  const onPorts = () => sync(true);
  portListeners.add(onPorts);
  return () => {
    portListeners.delete(onPorts);
    for (const stop of detach.values()) stop();
    detach.clear();
  };
}
