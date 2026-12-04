import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMediaBinding } from "@/lib/rtc/session/bindings";
import { addRelaySlot, relaySlotOf } from "@/lib/rtc/session/media-send-slots";

describe("createMediaBinding", () => {
  beforeEach(() => {
    class MockMediaStream {
      private tracks: MediaStreamTrack[] = [];

      addTrack(track: MediaStreamTrack) {
        if (!this.tracks.includes(track)) this.tracks.push(track);
      }

      getTracks() {
        return this.tracks;
      }
    }

    vi.stubGlobal("MediaStream", MockMediaStream);
  });

  it("notifies onRemoteStream when ontrack fires", () => {
    const onRemoteStream = vi.fn();
    const binding = createMediaBinding({
      getLocalStream: () => null,
      onRemoteStream,
    });

    const pc = {
      addTrack: vi.fn(),
      ontrack: null as RTCPeerConnection["ontrack"],
    } as unknown as RTCPeerConnection;

    const remoteStream = binding.attach(pc, "REMOTE1");
    expect(pc.ontrack).toBeTypeOf("function");

    const track = { kind: "audio" } as MediaStreamTrack;
    pc.ontrack?.({
      track,
      streams: [],
    } as unknown as RTCTrackEvent);

    expect(remoteStream.getTracks()).toContain(track);
    expect(onRemoteStream).toHaveBeenCalledWith("REMOTE1", remoteStream);
  });

  it("keeps a relay slot track out of the remote stream on the offering side", () => {
    const onRelaySlotTrack = vi.fn();
    const onRemoteStream = vi.fn();
    const binding = createMediaBinding({
      getLocalStream: () => null,
      onRemoteStream,
      onRelaySlotTrack,
    });
    const slot = { receiver: {}, sender: {} } as unknown as RTCRtpTransceiver;
    const pc = {
      addTrack: vi.fn(),
      addTransceiver: () => slot,
      ontrack: null as RTCPeerConnection["ontrack"],
    } as unknown as RTCPeerConnection;
    const remoteStream = binding.attach(pc, "REMOTE1");
    addRelaySlot(pc);
    const track = { kind: "video" } as MediaStreamTrack;
    pc.ontrack?.({ track, streams: [], transceiver: slot } as unknown as RTCTrackEvent);
    expect(onRelaySlotTrack).toHaveBeenCalledWith("REMOTE1", track);
    expect(remoteStream.getTracks()).not.toContain(track);
    expect(onRemoteStream).not.toHaveBeenCalled();
  });

  it("adopts a track on the wgw-relay stream as the relay slot on the answering side", () => {
    const onRelaySlotTrack = vi.fn();
    const binding = createMediaBinding({ getLocalStream: () => null, onRelaySlotTrack });
    const pc = {
      addTrack: vi.fn(),
      ontrack: null as RTCPeerConnection["ontrack"],
    } as unknown as RTCPeerConnection;
    const remoteStream = binding.attach(pc, "REMOTE1");
    const slot = { mid: "2" } as RTCRtpTransceiver;
    const relayStream = { id: "wgw-relay", getTracks: () => [] } as unknown as MediaStream;
    const track = { kind: "video" } as MediaStreamTrack;
    pc.ontrack?.({ track, streams: [relayStream], transceiver: slot } as unknown as RTCTrackEvent);
    expect(onRelaySlotTrack).toHaveBeenCalledWith("REMOTE1", track);
    expect(remoteStream.getTracks()).not.toContain(track);
    expect(relaySlotOf(pc)).toBe(slot);
  });

  it("hands the relay slot and every other remote video receiver to their hooks (#2566)", () => {
    const onRelaySlot = vi.fn();
    const onRemoteVideo = vi.fn();
    const binding = createMediaBinding({ getLocalStream: () => null, onRelaySlot, onRemoteVideo });
    const pc = {
      addTrack: vi.fn(),
      ontrack: null as RTCPeerConnection["ontrack"],
    } as unknown as RTCPeerConnection;
    binding.attach(pc, "REMOTE1");
    const relayStream = { id: "wgw-relay", getTracks: () => [] } as unknown as MediaStream;
    const slot = { mid: "2" } as RTCRtpTransceiver;
    const video = { kind: "video" } as MediaStreamTrack;
    const audio = { kind: "audio" } as MediaStreamTrack;
    const camera = { receiver: { track: video } } as unknown as RTCRtpTransceiver;
    pc.ontrack?.({
      track: video,
      streams: [relayStream],
      transceiver: slot,
    } as unknown as RTCTrackEvent);
    pc.ontrack?.({
      track: video,
      streams: [],
      transceiver: camera,
      receiver: camera.receiver,
    } as unknown as RTCTrackEvent);
    pc.ontrack?.({
      track: audio,
      streams: [],
      transceiver: {},
      receiver: {},
    } as unknown as RTCTrackEvent);
    expect(onRelaySlot).toHaveBeenCalledWith(slot);
    expect(onRemoteVideo).toHaveBeenCalledTimes(1);
    expect(onRemoteVideo).toHaveBeenCalledWith(camera.receiver);
  });

  it("delivers a wgw-relay track nowhere without a relay slot handler", () => {
    const binding = createMediaBinding({ getLocalStream: () => null });
    const pc = {
      addTrack: vi.fn(),
      ontrack: null as RTCPeerConnection["ontrack"],
    } as unknown as RTCPeerConnection;
    const remoteStream = binding.attach(pc, "REMOTE1");
    const relayStream = { id: "wgw-relay", getTracks: () => [] } as unknown as MediaStream;
    const track = { kind: "video" } as MediaStreamTrack;
    pc.ontrack?.({ track, streams: [relayStream], transceiver: {} } as unknown as RTCTrackEvent);
    expect(remoteStream.getTracks()).not.toContain(track);
  });

  it("reserves a video send slot on the initiator side of an audio-only join", () => {
    const audio = { kind: "audio" } as MediaStreamTrack;
    const local = {
      getTracks: () => [audio],
      getAudioTracks: () => [audio],
      getVideoTracks: () => [],
    } as unknown as MediaStream;
    const binding = createMediaBinding({ getLocalStream: () => local });
    const initiatorPc = {
      addTrack: vi.fn(),
      addTransceiver: vi.fn(),
    } as unknown as RTCPeerConnection;
    const answererPc = {
      addTrack: vi.fn(),
      addTransceiver: vi.fn(),
    } as unknown as RTCPeerConnection;

    binding.attach(initiatorPc, "REMOTE1", true);
    binding.attach(answererPc, "REMOTE2", false);

    expect(initiatorPc.addTrack).toHaveBeenCalledWith(audio, local);
    expect(initiatorPc.addTransceiver).toHaveBeenCalledWith("video", {
      direction: "sendrecv",
      streams: [local],
    });
    // The answerer only opens the slots its offer brings, in `prepareAnswer`.
    expect(answererPc.addTransceiver).not.toHaveBeenCalled();
  });
});
