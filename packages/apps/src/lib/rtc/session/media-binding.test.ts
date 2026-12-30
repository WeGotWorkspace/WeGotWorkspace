import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMediaBinding, linkSendTracks } from "@/lib/rtc/session/media-binding";
import {
  addRelaySlot,
  relaySlotOf,
  reserveMediaSendSlots,
} from "@/lib/rtc/session/media-send-slots";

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

  it("adds the track the other links send in place of the stream's own (#3210)", () => {
    const mic = { kind: "audio", readyState: "live" } as MediaStreamTrack;
    const camera = { kind: "video", readyState: "live" } as MediaStreamTrack;
    const screen = { kind: "video", readyState: "live" } as MediaStreamTrack;
    const local = new MediaStream();
    local.addTrack(mic);
    local.addTrack(camera);
    const binding = createMediaBinding({ getLocalStream: () => local });
    const addTrack = vi.fn();
    const addTransceiver = vi.fn();
    const pc = { addTrack, addTransceiver, ontrack: null } as unknown as RTCPeerConnection;
    binding.attach(pc, "REMOTE1", true, new Map([["video", screen]]));
    expect(addTrack.mock.calls).toEqual([
      [mic, local],
      [screen, local],
    ]);
    expect(addTransceiver).not.toHaveBeenCalled();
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

function track(
  kind: "audio" | "video",
  readyState: MediaStreamTrackState = "live",
): MediaStreamTrack {
  return { kind, readyState } as MediaStreamTrack;
}

function stream(...tracks: MediaStreamTrack[]): MediaStream {
  return { getTracks: () => tracks } as unknown as MediaStream;
}

describe("linkSendTracks", () => {
  it("starts a new link from the screen share the other links send, not the camera (#3210)", () => {
    const mic = track("audio");
    const camera = track("video");
    const screen = track("video");
    expect(linkSendTracks(stream(mic, camera), new Map([["video", screen]]))).toEqual([
      mic,
      screen,
    ]);
  });

  it("falls back to the stream's own track once the replaced one ended", () => {
    const mic = track("audio");
    const camera = track("video");
    const ended = track("video", "ended");
    expect(linkSendTracks(stream(mic, camera), new Map([["video", ended]]))).toEqual([mic, camera]);
    expect(linkSendTracks(stream(mic, camera))).toEqual([mic, camera]);
  });

  it("sends a share without a camera, and reserves no extra video slot for it", () => {
    const mic = track("audio");
    const screen = track("video");
    const local = stream(mic);
    const tracks = linkSendTracks(local, new Map([["video", screen]]));
    expect(tracks).toEqual([mic, screen]);
    const addTransceiver = vi.fn();
    reserveMediaSendSlots({ addTransceiver } as unknown as RTCPeerConnection, local, tracks);
    expect(addTransceiver).not.toHaveBeenCalled();
  });
});
