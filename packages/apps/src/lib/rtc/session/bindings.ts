import { FrameReassembler, ingestDataChannelData } from "@/lib/rtc/session/data-channel-frames";
import {
  adoptRelaySlotFromTrack,
  openIdleMediaSendSlots,
  reserveMediaSendSlots,
} from "@/lib/rtc/session/media-send-slots";
import type { RtcLinkState } from "@/lib/rtc/types";

/** The mesh's look at the channel first (forwarded signaling, #2546); `frame` true consumes it. */
export type DataChannelTap = {
  frame: (remoteId: string, json: string) => boolean;
  open: (remoteId: string) => void;
};

export type MediaBindingOptions = {
  getLocalStream: () => MediaStream | null;
  onRemoteStream?: (remoteId: string, stream: MediaStream) => void;
  /** A track on the relay slot (#2562). It never joins the person's remote stream. */
  onRelaySlotTrack?: (remoteId: string, track: MediaStreamTrack) => void;
};

export function createMediaBinding(options: MediaBindingOptions) {
  return {
    kind: "media" as const,
    attach(pc: RTCPeerConnection, remoteId: string, initiator = false): MediaStream {
      const localStream = options.getLocalStream();
      if (localStream) {
        for (const track of localStream.getTracks()) {
          pc.addTrack(track, localStream);
        }
      }
      // The answerer opens its slots in `prepareAnswer`: an offer only reuses
      // transceivers that `addTrack` created.
      if (initiator) reserveMediaSendSlots(pc, localStream);
      const remoteStream = new MediaStream();
      pc.ontrack = (event) => {
        const track = event.track;
        if (adoptRelaySlotFromTrack(pc, event)) {
          options.onRelaySlotTrack?.(remoteId, track);
          return;
        }
        if (track && !remoteStream.getTracks().includes(track)) {
          remoteStream.addTrack(track);
        }
        event.streams[0]?.getTracks().forEach((t) => {
          if (!remoteStream.getTracks().includes(t)) {
            remoteStream.addTrack(t);
          }
        });
        options.onRemoteStream?.(remoteId, remoteStream);
      };
      return remoteStream;
    },
    /** Runs after the remote offer is applied, before the answer is created. */
    prepareAnswer(pc: RTCPeerConnection): void {
      openIdleMediaSendSlots(pc);
    },
  };
}

export type DataBindingOptions = {
  label: string;
  onOpen?: (remoteId: string, channel: RTCDataChannel) => void;
  onMessage?: (remoteId: string, json: string, payload: Uint8Array | null) => void;
  onClose?: (remoteId: string) => void;
};

export function createDataBinding(options: DataBindingOptions) {
  const reassembler = new FrameReassembler();
  const attachChannel = (remoteId: string, channel: RTCDataChannel, tap?: DataChannelTap) => {
    channel.binaryType = "arraybuffer";
    channel.onopen = () => {
      tap?.open(remoteId);
      options.onOpen?.(remoteId, channel);
    };
    channel.onclose = () => {
      reassembler.dropRemote(remoteId);
      options.onClose?.(remoteId);
    };
    channel.onmessage = (event) => {
      const decoded = ingestDataChannelData(reassembler, remoteId, event.data);
      if (!decoded) return;
      if (decoded.payload === null && tap?.frame(remoteId, decoded.json)) return;
      options.onMessage?.(remoteId, decoded.json, decoded.payload);
    };
    return channel;
  };

  return {
    kind: "data" as const,
    label: options.label,
    attachInitiator(pc: RTCPeerConnection, remoteId: string, tap?: DataChannelTap): RTCDataChannel {
      return attachChannel(remoteId, pc.createDataChannel(options.label), tap);
    },
    attachReceiver(
      pc: RTCPeerConnection,
      remoteId: string,
      onChannel?: (channel: RTCDataChannel) => void,
      tap?: DataChannelTap,
    ): void {
      pc.ondatachannel = (event) => {
        if (event.channel.label !== options.label) return;
        onChannel?.(event.channel);
        attachChannel(remoteId, event.channel, tap);
      };
    },
    linkState(channel: RTCDataChannel | null, pc: RTCPeerConnection): RtcLinkState {
      if (channel?.readyState === "open") return "connected";
      const ice = pc.iceConnectionState;
      if (ice === "connected" || ice === "completed") return "connecting";
      if (ice === "failed") return "failed";
      if (ice === "disconnected") return "disconnected";
      if (ice === "closed") return "closed";
      return "connecting";
    },
  };
}

export type RtcSessionBinding =
  ReturnType<typeof createMediaBinding> | ReturnType<typeof createDataBinding>;
