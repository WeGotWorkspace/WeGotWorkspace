import type { RtcSessionBinding } from "@/lib/rtc/session/bindings";
import type { PeerLinksOptions, PeerLinkTransport } from "@/lib/rtc/session/peer-link-signal";
import type { RelayRequestOutcome } from "@/lib/rtc/session/relay-request";
import type {
  HttpSignalingClient,
  HttpSignalingJoinResult,
  HttpSignalingPollResult,
} from "@/lib/rtc/signaling/http-client";
import type {
  RtcPeerDescriptor,
  RtcPollIntervals,
  RtcSettings,
  SignalingChannel,
} from "@/lib/rtc/types";

export type InitiatorRule = "lowerId" | "higherId";

export type RtcMeshVisibilityPort = {
  getState: () => DocumentVisibilityState;
  subscribe: (listener: () => void) => () => void;
};

/** Injection seams for tests: peer connections, timers, and tab visibility. */
export type RtcPeerMeshPorts = {
  createPeerConnection?: (config: RTCConfiguration) => RTCPeerConnection;
  setTimeout?: typeof setTimeout;
  clearTimeout?: typeof clearTimeout;
  visibility?: RtcMeshVisibilityPort;
};

export function defaultVisibilityPort(): RtcMeshVisibilityPort | null {
  if (typeof document === "undefined") return null;
  return {
    getState: () => document.visibilityState,
    subscribe: (listener) => {
      document.addEventListener("visibilitychange", listener);
      return () => document.removeEventListener("visibilitychange", listener);
    },
  };
}

export type RtcMeshJoinResult = {
  peerId: string;
  peers: RtcPeerDescriptor[];
  sessionKey?: string | null;
  limits?: HttpSignalingJoinResult["rtc"];
  ticket?: string;
  superseded?: true;
};

export type RtcPeerMeshOptions = {
  channel: SignalingChannel;
  room: string;
  signaling: HttpSignalingClient;
  rtcSettings: RtcSettings;
  binding?: RtcSessionBinding;
  pollIntervals?: RtcPollIntervals;
  iceCandidatePoolSize?: number;
  initiatorRule?: InitiatorRule;
  recoverOnUnknownPeer?: boolean;
  ports?: RtcPeerMeshPorts;
  formatInboundDescription?: (
    payload: unknown,
    fallbackType: RTCSdpType,
  ) => RTCSessionDescriptionInit | null;
  formatOutboundDescription?: (description: RTCSessionDescriptionInit) => RTCSessionDescriptionInit;
  onLinkChange?: () => void;
  onUnknownPeer?: () => void;
  shouldConnectToPeer?: (peer: RtcPeerDescriptor) => boolean;
  /** A peer linked through another channel (collab reuse); the poll cadence counts it as linked. */
  linkedElsewhere?: (peerId: string) => boolean;
  shouldHandleRtcSignals?: () => boolean;
  onPollData?: (data: HttpSignalingPollResult) => void | Promise<void>;
  onPeerRemoved?: (remoteId: string, name: string, reason: "bye" | "roster") => void;
  onConnectionFailed?: (remoteId: string, name: string) => void;
  onPollError?: (error: unknown) => void;
  onPeerConnected?: (remoteId: string) => void;
  /** A data-channel send threw. The caller should resync that peer. */
  onSendFailed?: (remoteId: string) => void;
  /**
   * A dial of this peer failed while signaling worked (`count` since it last
   * connected), or it connected again. For a caller with its own poll clock
   * (presence): the give-up after the second failed dial must reach it (#2985).
   */
  onDialFailed?: (remoteId: string, count: number) => void;
  onDialOk?: (remoteId: string) => void;
  /** Relay request finished. The Meet UI maps the outcome onto its copy. */
  onRelayOutcome?: (remoteId: string, name: string, outcome: RelayRequestOutcome) => void;
  /** When false, inbound offers are dropped without creating a peer connection. */
  shouldAcceptOffer?: (from: string) => boolean;
  /**
   * Text from the negotiated Meet data channel. The sender is the remote peer
   * id; `pc` is the connection whose channel carried it.
   */
  onMeetData?: (remoteId: string, data: string, pc: RTCPeerConnection) => void;
  /** The Meet data channel to this peer opened (first connect or a reconnect). */
  onMeetDataOpen?: (remoteId: string) => void;
  /**
   * Called once a join has produced a session key, before relay prep and the
   * first dial. Guest Meet uses it to read the room configuration an anonymous
   * bootstrap could not reach (#1219). Returning null keeps the current
   * settings; a rejection never fails the join.
   */
  refreshRtcSettings?: (input: { sessionKey: string }) => Promise<RtcSettings | null>;
  /** The settings actually in force after a refresh changed them. */
  onRtcSettings?: (settings: RtcSettings) => void;
  /**
   * Offer, answer and ICE over the Team presence links where both people have
   * one (`peer-link-signal.ts`); PHP for every other pair. Off when absent.
   */
  peerLinks?: PeerLinksOptions & { links: PeerLinkTransport };
};
