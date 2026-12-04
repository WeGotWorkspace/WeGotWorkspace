import { FrameReassembler, ingestDataChannelData } from "@/lib/rtc/session/data-channel-frames";
import {
  adoptRelaySlotFromTrack,
  openIdleMediaSendSlots,
  reserveMediaSendSlots,
} from "@/lib/rtc/session/media-send-slots";
import type { RtcLinkState } from "@/lib/rtc/types";

export type MediaBindingOptions = {
  getLocalStream: () => MediaStream | null;
  onRemoteStream?: (remoteId: string, stream: MediaStream) => void;
  /** A track on the relay slot (#2562). It never joins the person's remote stream. */
  onRelaySlotTrack?: (remoteId: string, track: MediaStreamTrack) => void;
  /**
   * The relay slot on the answering side, and every other video receiver, as
   * each transceiver is created (#2566). Chromium runs an encoded transform
   * only when it is set in the same turn its transceiver is created; one the
   * remote offer creates is first seen in `ontrack`, before the answer.
   */
  onRelaySlot?: (slot: RTCRtpTransceiver) => void;
  onRemoteVideo?: (receiver: RTCRtpReceiver) => void;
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
      // Transceivers made here (own tracks, reserved slots) carry the far side's video later.
      if (options.onRemoteVideo && typeof pc.getTransceivers === "function") {
        for (const transceiver of pc.getTransceivers()) {
          if (transceiver.receiver.track?.kind === "video") {
            options.onRemoteVideo(transceiver.receiver);
          }
        }
      }
      const remoteStream = new MediaStream();
      pc.ontrack = (event) => {
        const track = event.track;
        if (adoptRelaySlotFromTrack(pc, event)) {
          options.onRelaySlot?.(event.transceiver);
          options.onRelaySlotTrack?.(remoteId, track);
          return;
        }
        // A transceiver the remote offer created: this is the first moment it is seen.
        if (track?.kind === "video" && event.receiver) options.onRemoteVideo?.(event.receiver);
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
  const attachChannel = (remoteId: string, channel: RTCDataChannel) => {
    channel.binaryType = "arraybuffer";
    channel.onopen = () => options.onOpen?.(remoteId, channel);
    channel.onclose = () => {
      reassembler.dropRemote(remoteId);
      options.onClose?.(remoteId);
    };
    channel.onmessage = (event) => {
      const decoded = ingestDataChannelData(reassembler, remoteId, event.data);
      if (decoded) options.onMessage?.(remoteId, decoded.json, decoded.payload);
    };
    return channel;
  };

  return {
    kind: "data" as const,
    label: options.label,
    attachInitiator(pc: RTCPeerConnection, remoteId: string): RTCDataChannel {
      return attachChannel(remoteId, pc.createDataChannel(options.label));
    },
    attachReceiver(
      pc: RTCPeerConnection,
      remoteId: string,
      onChannel?: (channel: RTCDataChannel) => void,
    ): void {
      pc.ondatachannel = (event) => {
        if (event.channel.label !== options.label) return;
        onChannel?.(event.channel);
        attachChannel(remoteId, event.channel);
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
