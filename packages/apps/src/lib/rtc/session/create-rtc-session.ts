import type { RtcSessionBinding } from "@/lib/rtc/session/bindings";
import type { PeerLinksOptions, PeerLinkTransport } from "@/lib/rtc/session/peer-link-signal";
import {
  RtcPeerMesh,
  type InitiatorRule,
  type RtcPeerMeshOptions,
} from "@/lib/rtc/session/peer-mesh";
import { getPrincipalLinkRegistry } from "@/lib/rtc/session/principal-link-registry";
import {
  createRtcSignalingClient,
  type CreateRtcSignalingClientOptions,
} from "@/lib/rtc/signaling/create-client";
import {
  DEFAULT_RTC_POLL_INTERVALS,
  MEET_RTC_POLL_INTERVALS,
  type RtcPollIntervals,
  type RtcSettings,
  type SignalingChannel,
} from "@/lib/rtc/types";

export type { InitiatorRule };

export type CreateRtcSessionSignalingOptions = Omit<CreateRtcSignalingClientOptions, "channel">;

export type CreateRtcSessionOptions = {
  channel: SignalingChannel;
  room: string;
  rtcSettings: RtcSettings;
  refreshRtcSettings?: RtcPeerMeshOptions["refreshRtcSettings"];
  onRtcSettings?: RtcPeerMeshOptions["onRtcSettings"];
  binding?: RtcSessionBinding;
  signaling?: CreateRtcSessionSignalingOptions;
  pollIntervals?: RtcPollIntervals;
  iceCandidatePoolSize?: number;
  initiatorRule?: InitiatorRule;
  recoverOnUnknownPeer?: boolean;
  formatInboundDescription?: RtcPeerMeshOptions["formatInboundDescription"];
  formatOutboundDescription?: RtcPeerMeshOptions["formatOutboundDescription"];
  onLinkChange?: () => void;
  onPollData?: RtcPeerMeshOptions["onPollData"];
  shouldConnectToPeer?: RtcPeerMeshOptions["shouldConnectToPeer"];
  linkedElsewhere?: RtcPeerMeshOptions["linkedElsewhere"];
  shouldAcceptOffer?: RtcPeerMeshOptions["shouldAcceptOffer"];
  shouldHandleRtcSignals?: RtcPeerMeshOptions["shouldHandleRtcSignals"];
  onPeerRemoved?: RtcPeerMeshOptions["onPeerRemoved"];
  onConnectionFailed?: RtcPeerMeshOptions["onConnectionFailed"];
  onPollError?: RtcPeerMeshOptions["onPollError"];
  onPeerConnected?: RtcPeerMeshOptions["onPeerConnected"];
  onRelayOutcome?: RtcPeerMeshOptions["onRelayOutcome"];
  onUnknownPeer?: RtcPeerMeshOptions["onUnknownPeer"];
  onSendFailed?: RtcPeerMeshOptions["onSendFailed"];
  onDialFailed?: RtcPeerMeshOptions["onDialFailed"];
  onDialOk?: RtcPeerMeshOptions["onDialOk"];
  onMeetData?: RtcPeerMeshOptions["onMeetData"];
  onMeetDataOpen?: RtcPeerMeshOptions["onMeetDataOpen"];
  /**
   * Turn on offer, answer and ICE over the Team presence links
   * (`peer-link-signal.ts`). `admit` is the app's admission rule; `links`
   * defaults to this tab's presence link registry (tests inject their own).
   */
  peerLinks?: PeerLinksOptions & { links?: PeerLinkTransport };
};

const CHANNEL_INITIATOR: Partial<Record<SignalingChannel, InitiatorRule>> = {
  collab: "lowerId",
  meet: "higherId",
};

const CHANNEL_POLL_INTERVALS: Partial<Record<SignalingChannel, RtcPollIntervals>> = {
  meet: MEET_RTC_POLL_INTERVALS,
};

/** Configure `RtcPeerMesh` + `HttpSignalingClient` for a signaling channel. */
export function createRtcSession(options: CreateRtcSessionOptions): RtcPeerMesh {
  const signaling = createRtcSignalingClient({
    channel: options.channel,
    ...options.signaling,
  });

  return new RtcPeerMesh({
    channel: options.channel,
    room: options.room,
    signaling,
    rtcSettings: options.rtcSettings,
    refreshRtcSettings: options.refreshRtcSettings,
    onRtcSettings: options.onRtcSettings,
    binding: options.binding,
    pollIntervals:
      options.pollIntervals ??
      CHANNEL_POLL_INTERVALS[options.channel] ??
      DEFAULT_RTC_POLL_INTERVALS,
    iceCandidatePoolSize: options.iceCandidatePoolSize,
    initiatorRule: options.initiatorRule ?? CHANNEL_INITIATOR[options.channel] ?? "lowerId",
    recoverOnUnknownPeer: options.recoverOnUnknownPeer ?? true,
    formatInboundDescription: options.formatInboundDescription,
    formatOutboundDescription: options.formatOutboundDescription,
    onLinkChange: options.onLinkChange,
    onPollData: options.onPollData,
    shouldConnectToPeer: options.shouldConnectToPeer,
    linkedElsewhere: options.linkedElsewhere,
    shouldAcceptOffer: options.shouldAcceptOffer,
    shouldHandleRtcSignals: options.shouldHandleRtcSignals,
    onPeerRemoved: options.onPeerRemoved,
    onConnectionFailed: options.onConnectionFailed,
    onPollError: options.onPollError,
    onPeerConnected: options.onPeerConnected,
    onRelayOutcome: options.onRelayOutcome,
    onUnknownPeer: options.onUnknownPeer,
    onSendFailed: options.onSendFailed,
    onDialFailed: options.onDialFailed,
    onDialOk: options.onDialOk,
    onMeetData: options.onMeetData,
    onMeetDataOpen: options.onMeetDataOpen,
    peerLinks: options.peerLinks && {
      admit: options.peerLinks.admit,
      links: options.peerLinks.links ?? getPrincipalLinkRegistry(),
    },
  });
}
