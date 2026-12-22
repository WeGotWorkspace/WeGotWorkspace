import { CheckNowThrottle } from "@/lib/jmap-client/push/check-now-throttle";
import type { InboundWake, MeshCheckNowPort } from "@/lib/jmap-client/push/mesh-check-now";
import { docWakeRoom } from "@/lib/live/wake/wake-rooms";
import { parseWakeEnvelope, wakeEnvelope } from "@/lib/live/wake/wake-envelope";
import type { DocsCollabMeshMessage } from "./docs-collab-types";

/** The collab mesh message that carries a room wake: the wake envelope under `type: "wake"`. */
export function docsCollabWakeMessage(): DocsCollabMeshMessage {
  return { type: "wake", ...wakeEnvelope() };
}

export type DocsCollabRoomWakeOptions = {
  /** The collab room key (`docsCollabRoomKey`), the same one the writer names. */
  room: string;
  /** This user's name; a wake from one of their own devices is dropped (#2980 section 3). */
  selfUsername: () => string | null;
  /** Broadcast on this tab's collab mesh, or false when this tab holds no mesh. */
  broadcast: (msg: DocsCollabMeshMessage) => boolean;
  /** Ask the tab that holds the mesh to send the wake (another tab of this document). */
  forwardToMeshTab: () => void;
  now?: () => number;
  setTimeoutFn?: (callback: () => void, ms: number) => unknown;
  clearTimeoutFn?: (handle: unknown) => void;
};

/**
 * Room wakes over a document's collab mesh (#2983, `doc` in #2980 "How apps plug in"). Everyone
 * with the document open is on the roster, guests included, so a thread reply or mention in it
 * reaches a guest at once. The wake is the content-free envelope; the receiver's own bell read
 * decides what it may see. One wake per room per gap from this tab.
 */
export class DocsCollabRoomWake implements MeshCheckNowPort {
  private readonly token: string;

  private readonly throttle: CheckNowThrottle;

  private readonly listeners = new Set<(wake: InboundWake) => void>();

  constructor(private readonly options: DocsCollabRoomWakeOptions) {
    this.token = docWakeRoom(options.room);
    this.throttle = new CheckNowThrottle({
      send: () => this.sendNow(),
      normalize: (key) => key,
      now: options.now,
      setTimeoutFn: options.setTimeoutFn,
      clearTimeoutFn: options.clearTimeoutFn,
    });
  }

  /** Named wakes stay on presence (#1662); a document room has no names. */
  sendCheckNow(): void {}

  holdsRoom(room: string): boolean {
    return room === this.token;
  }

  sendRoomWake(room: string): void {
    if (this.holdsRoom(room)) this.throttle.request([room]);
  }

  /** Send now, unthrottled: a wake another tab of this document asked this tab to send. */
  sendNow(): void {
    if (!this.options.broadcast(docsCollabWakeMessage())) this.options.forwardToMeshTab();
  }

  subscribeCheckNow(listener: (wake: InboundWake) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * A collab mesh message. Returns true when it was a wake (handled or dropped). The sender is
   * the roster's user for the peer, never a claim from the message.
   */
  onMeshMessage(msg: DocsCollabMeshMessage): boolean {
    if (msg.type !== "wake") return false;
    if (!parseWakeEnvelope(msg)) return true;
    const sender = msg.trust?.user?.trim() ?? "";
    if (!sender) return true;
    const self = this.options.selfUsername()?.trim().toLowerCase();
    if (self && sender.toLowerCase() === self) return true;
    for (const listener of [...this.listeners]) {
      listener({ room: this.token, sender, heardOnOwnMesh: true });
    }
    return true;
  }

  /**
   * The bell's linked class is still Team presence only; a document link starts counting with
   * the slow class (#2984).
   */
  meshLinked(): boolean {
    return false;
  }

  subscribeMeshLinked(): () => void {
    return () => {};
  }

  dispose(): void {
    this.throttle.dispose();
    this.listeners.clear();
  }
}
