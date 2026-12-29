import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addRelaySlot,
  adoptRelaySlot,
  linkSendTracks,
  mediaSenderFor,
  openIdleMediaSendSlots,
  RELAY_SLOT_STREAM_ID,
  relaySlotOf,
  reserveMediaSendSlots,
  withRelaySlotStream,
} from "@/lib/rtc/session/media-send-slots";

type Kind = "audio" | "video";

function track(kind: Kind, readyState: MediaStreamTrackState = "live"): MediaStreamTrack {
  return { kind, readyState } as MediaStreamTrack;
}

function stream(...tracks: MediaStreamTrack[]): MediaStream {
  return {
    getTracks: () => tracks,
    getAudioTracks: () => tracks.filter((t) => t.kind === "audio"),
    getVideoTracks: () => tracks.filter((t) => t.kind === "video"),
  } as unknown as MediaStream;
}

function transceiver(
  kind: string,
  direction: RTCRtpTransceiverDirection,
  senderTrack: MediaStreamTrack | null = null,
): RTCRtpTransceiver {
  return {
    direction,
    receiver: { track: { kind } },
    sender: { track: senderTrack },
  } as unknown as RTCRtpTransceiver;
}

function pcWith(transceivers: RTCRtpTransceiver[]): RTCPeerConnection {
  return {
    getTransceivers: () => transceivers,
    getSenders: () => transceivers.map((t) => t.sender),
  } as unknown as RTCPeerConnection;
}

describe("reserveMediaSendSlots", () => {
  it("adds a send-receive video slot when the local stream is audio only", () => {
    const addTransceiver = vi.fn();
    const local = stream(track("audio"));
    reserveMediaSendSlots({ addTransceiver } as unknown as RTCPeerConnection, local);
    expect(addTransceiver).toHaveBeenCalledTimes(1);
    expect(addTransceiver).toHaveBeenCalledWith("video", {
      direction: "sendrecv",
      streams: [local],
    });
  });

  it("adds both slots without a local stream and none when both kinds are sent", () => {
    const empty = vi.fn();
    reserveMediaSendSlots({ addTransceiver: empty } as unknown as RTCPeerConnection, null);
    expect(empty.mock.calls.map(([kind]) => kind)).toEqual(["audio", "video"]);

    const full = vi.fn();
    reserveMediaSendSlots(
      { addTransceiver: full } as unknown as RTCPeerConnection,
      stream(track("audio"), track("video")),
    );
    expect(full).not.toHaveBeenCalled();
  });
});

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

describe("openIdleMediaSendSlots", () => {
  it("answers an offered slot this side does not send yet as send-receive", () => {
    const video = transceiver("video", "recvonly");
    openIdleMediaSendSlots(pcWith([video]));
    expect(video.direction).toBe("sendrecv");
  });

  it("leaves slots that already send, and non-media transceivers, alone", () => {
    const sending = transceiver("audio", "recvonly", track("audio"));
    const inactive = transceiver("video", "inactive");
    const other = transceiver("application", "recvonly");
    openIdleMediaSendSlots(pcWith([sending, inactive, other]));
    expect(sending.direction).toBe("recvonly");
    expect(inactive.direction).toBe("inactive");
    expect(other.direction).toBe("recvonly");
  });
});

describe("mediaSenderFor", () => {
  it("prefers the sender that already carries the kind", () => {
    const camera = track("video");
    const live = transceiver("video", "sendrecv", camera);
    const slot = transceiver("video", "sendrecv");
    expect(mediaSenderFor(pcWith([slot, live]), "video")).toBe(live.sender);
  });

  it("falls back to an empty send slot after an audio-only join", () => {
    const audio = transceiver("audio", "sendrecv", track("audio"));
    const slot = transceiver("video", "sendrecv");
    expect(mediaSenderFor(pcWith([audio, slot]), "video")).toBe(slot.sender);
  });

  it("returns null when the only slot cannot send", () => {
    expect(mediaSenderFor(pcWith([transceiver("video", "recvonly")]), "video")).toBeNull();
  });
});

describe("relay slot", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "MediaStream",
      class {
        id = "random";
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("adds one send-receive video transceiver and knows it as the slot", () => {
    const slot = transceiver("video", "sendrecv");
    const addTransceiver = vi.fn(() => slot);
    const pc = { addTransceiver, getTransceivers: () => [slot] } as unknown as RTCPeerConnection;
    expect(relaySlotOf(pc)).toBeNull();
    expect(addRelaySlot(pc)).toBe(slot);
    expect(addTransceiver).toHaveBeenCalledWith("video", {
      direction: "sendrecv",
      streams: [expect.anything()],
    });
    expect(relaySlotOf(pc)).toBe(slot);
    // A second call keeps the one slot.
    expect(addRelaySlot(pc)).toBe(slot);
    expect(addTransceiver).toHaveBeenCalledTimes(1);
  });

  it("starts a replaced connection without a slot", () => {
    const slot = transceiver("video", "sendrecv");
    const first = { addTransceiver: () => slot } as unknown as RTCPeerConnection;
    addRelaySlot(first);
    const second = { addTransceiver: vi.fn() } as unknown as RTCPeerConnection;
    expect(relaySlotOf(first)).toBe(slot);
    expect(relaySlotOf(second)).toBeNull();
  });

  it("adopts the slot on the answering side by mid", () => {
    const camera = { ...transceiver("video", "sendrecv"), mid: "1" } as RTCRtpTransceiver;
    const slot = { ...transceiver("video", "sendrecv"), mid: "3" } as RTCRtpTransceiver;
    const pc = pcWith([camera, slot]);
    expect(adoptRelaySlot(pc, "9")).toBeNull();
    expect(adoptRelaySlot(pc, "3")).toBe(slot);
    expect(relaySlotOf(pc)).toBe(slot);
    // A later frame with another mid never moves the slot.
    expect(adoptRelaySlot(pc, "1")).toBeNull();
    expect(relaySlotOf(pc)).toBe(slot);
  });

  it("is never returned by mediaSenderFor, empty or forwarding", () => {
    const slot = transceiver("video", "sendrecv");
    const camera = transceiver("video", "sendrecv");
    const pc = {
      addTransceiver: () => slot,
      getTransceivers: () => [slot, camera],
      getSenders: () => [slot.sender, camera.sender],
    } as unknown as RTCPeerConnection;
    addRelaySlot(pc);
    expect(mediaSenderFor(pc, "video")).toBe(camera.sender);
    (slot.sender as { track: MediaStreamTrack | null }).track = track("video");
    expect(mediaSenderFor(pc, "video")).toBe(camera.sender);
  });

  it("names the slot's stream wgw-relay in the signaled offer only", () => {
    const sdp = [
      "v=0",
      "m=audio 9 UDP/TLS/RTP/SAVPF 111",
      "a=mid:0",
      "a=msid:camstream audiotrack",
      "m=video 9 UDP/TLS/RTP/SAVPF 96",
      "a=mid:1",
      "a=msid:camstream videotrack",
      "a=ssrc:111 msid:camstream videotrack",
      "m=video 9 UDP/TLS/RTP/SAVPF 96",
      "a=mid:2",
      "a=msid:{random-id} slottrack",
      "a=ssrc:222 msid:{random-id} slottrack",
      "",
    ].join("\r\n");
    const out = withRelaySlotStream({ type: "offer", sdp }, "2");
    expect(out.type).toBe("offer");
    expect(out.sdp).toContain(`a=msid:${RELAY_SLOT_STREAM_ID} slottrack`);
    expect(out.sdp).toContain(`a=ssrc:222 msid:${RELAY_SLOT_STREAM_ID} slottrack`);
    expect(out.sdp).toContain("a=msid:camstream videotrack");
    expect(out.sdp).toContain("a=ssrc:111 msid:camstream videotrack");
    expect(out.sdp).toContain("a=msid:camstream audiotrack");
  });
});
