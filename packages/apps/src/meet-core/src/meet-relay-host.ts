import type { StoredViewHint } from "@/meet-core/src/meet-send-encoding";
import type { MeetRelayStats } from "@/meet-core/src/meet-relay-stats";
import type { VideoLimits } from "@/meet-core/src/meet-video-sender";

/** Timers for the relay tree. Tests drive a fake clock. */
export type MeetRelayClock = {
  now: () => number;
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (id: unknown) => void;
};

/** What the relay tree (#2562) needs from the call. */
export type MeetRelayTreeHost = {
  clock: MeetRelayClock;
  stats: MeetRelayStats;
  myId: () => string | null;
  /** Remote peer ids in the call. */
  peerIds: () => string[];
  pc: (remoteId: string) => RTCPeerConnection | null;
  remoteStream: (remoteId: string) => MediaStream | null;
  /** A frame on the Meet data channel to one remote; dropped while it is closed. */
  send: (remoteId: string, frame: object) => void;
  /** View hints remotes sent this tab, with the connection each came on. */
  hints: () => ReadonlyMap<string, StoredViewHint>;
  /** The user's camera toggle, and the instance ceiling not being `audio`. */
  cameraOn: () => boolean;
  sharing: () => boolean;
  lowData: () => boolean;
  limits: () => VideoLimits;
  refreshEncodings: () => void;
  addRelaySlot: (remoteId: string) => Promise<string | null>;
  /** This side makes the offers on the link to `remoteId` (the mesh initiator). */
  offers: (remoteId: string) => boolean;
  /** Re-bind the video elements that show `stream` after a track swap. */
  rebind: (stream: MediaStream) => void;
  /** This browser may relay (desktop, 8 cores; or the development override). */
  mayRelay: () => boolean;
  /**
   * A phone or coarse-pointer device (#2816), whatever the development
   * override says: it never relays, and asks for relays first.
   */
  weakDevice?: () => boolean;
  /** The microphone is on: only then can this tab count as speaking. */
  micOn?: () => boolean;
  /** An injected outgoing budget (development override), else null: measure it. */
  fixedBudgetBps: () => number | null;
  /** Development builds' small e2e: the tree's kick-in threshold, or null for K. */
  kickInViewers?: () => number | null;
};

export function linkConnected(pc: RTCPeerConnection | null): boolean {
  return pc?.connectionState === "connected";
}
