/**
 * @vitest-environment jsdom
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MeetAPIOperations } from "@/lib/models/meet-types";
import { meetMediaStateFrame } from "@/meet-core/src/meet-data-chat";
import { buildMeetControlMessage } from "@/meet-core/src/meet-control-messages";
import type { MeetRoomState } from "@/meet-core/src/use-meet-room-state";
import { useMeetCallSession } from "@/meet-core/src/use-meet-call-session";
import type { UseMeetRtcOptions } from "@/meet-core/src/use-meet-rtc";

let rtcOptions: UseMeetRtcOptions | null = null;

vi.mock("@/hooks/use-app-toast", () => ({
  useAppToast: () => ({
    show: vi.fn(),
    showSuccess: vi.fn(),
    showError: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

vi.mock("@/meet-core/src/use-meet-poll-handler", () => ({
  useMeetPollHandler: () => async () => {},
}));

vi.mock("@/meet-core/src/use-meet-inbound-media-hints", () => ({
  useMeetInboundMediaHints: () => {},
}));

vi.mock("@/meet-core/src/use-meet-local-media", () => ({
  useMeetLocalMedia: () => ({
    localVideoRef: { current: null },
    screenPreviewStream: null,
    audioInputs: [],
    audioOutputs: [],
    videoInputs: [],
    selectedMicId: null,
    selectedCamId: null,
    ensureLocalMedia: vi.fn(),
    stopLocalMedia: vi.fn(),
    toggleMic: vi.fn(),
    muteMic: vi.fn(),
    unmuteMic: vi.fn(),
    toggleVideo: vi.fn(),
    toggleScreenShare: vi.fn(),
    switchMic: vi.fn(),
    switchCamera: vi.fn(),
    getLocalStream: () => null,
  }),
}));

vi.mock("@/meet-core/src/use-meet-rtc", () => ({
  useMeetRtc: (options: UseMeetRtcOptions) => {
    rtcOptions = options;
    return {
      join: vi.fn(),
      updateJoinName: vi.fn(),
      retryRoomPeerConnections: vi.fn(),
      leave: vi.fn(),
      replaceAudioTrack: vi.fn(),
      replaceVideoTrack: vi.fn(),
      getPeerConnection: () => null,
      getRemoteStream: () => null,
      getPeerIds: () => [],
      getMyId: () => "self-1",
      getSessionKey: () => null,
      setEncodingPrefs: vi.fn(),
      isCameraSendingDisabled: () => false,
    };
  },
}));

function createRoom(signalingRoster: Map<string, string>): MeetRoomState {
  return {
    status: "in-call",
    statusRef: { current: "in-call" },
    selfIdRef: { current: "self-1" },
    waitingForAdmissionRef: { current: false },
    rosterRef: { current: new Map() },
    signalingRosterRef: { current: signalingRoster },
    peerNamesRef: { current: new Map() },
    peerInboundSampleRef: { current: new Map() },
    peerDisclosedMediaRef: { current: new Map() },
    peerMediaHintRef: { current: new Map() },
    refreshPeersRef: { current: () => {} },
    micOnRef: { current: true },
    videoOnRef: { current: false },
    screenOnRef: { current: false },
    cameraStoppedRef: { current: false },
    roomCodeRef: { current: "room-1" },
    displayNameRef: { current: "Alex" },
    setPeers: vi.fn(),
    setError: vi.fn(),
    setKnockers: vi.fn(),
    setEndedMessage: vi.fn(),
    setStatus: vi.fn(),
    setStartedAt: vi.fn(),
    setWaitingForAdmission: vi.fn(),
    setChatMessages: vi.fn(),
    setMicOn: vi.fn(),
    setVideoOn: vi.fn(),
    setScreenOn: vi.fn(),
    micOn: true,
    videoOn: false,
    screenOn: false,
  } as unknown as MeetRoomState;
}

function renderCallSession(
  signalingRoster: Map<string, string>,
  room: MeetRoomState = createRoom(signalingRoster),
  operations?: MeetAPIOperations,
): MeetRoomState {
  renderHook(() =>
    useMeetCallSession({
      room,
      rtc: { stunUrls: "", turnAvailable: false, forceRelay: false },
      operations,
      isGuestSession: false,
      leaveRef: { current: null },
    }),
  );
  return room;
}

describe("useMeetCallSession offer gate", () => {
  beforeEach(() => {
    rtcOptions = null;
  });

  it("answers an offer from an admitted roster row", () => {
    renderCallSession(new Map([["host-1", "Admin"]]));

    expect(rtcOptions?.shouldAcceptOffer?.("host-1")).toBe(true);
  });

  it("ignores a knocker's offer even though the server already rejects it", () => {
    renderCallSession(new Map([["knocker-1", "__wgw_knock__:Mallory"]]));

    expect(rtcOptions?.shouldAcceptOffer?.("knocker-1")).toBe(false);
  });

  it("ignores an offer from an id that is not in the roster", () => {
    renderCallSession(new Map([["host-1", "Admin"]]));

    expect(rtcOptions?.shouldAcceptOffer?.("forged-1")).toBe(false);
  });
});

describe("useMeetCallSession media state on the call data channel (#2542)", () => {
  beforeEach(() => {
    rtcOptions = null;
  });

  it("posts nothing over HTTP when a peer connects", () => {
    const chat = vi.fn(async () => ({}));
    renderCallSession(new Map(), undefined, { chat } as unknown as MeetAPIOperations);

    rtcOptions?.onPeerConnected?.("peer-2");

    expect(chat).not.toHaveBeenCalled();
  });

  it("hands the mesh this tab's mic, camera and screen while in the call", () => {
    const room = renderCallSession(new Map());

    expect(rtcOptions?.mediaState?.()).toEqual({ mic: true, camera: false, screen: false });
    room.videoOnRef.current = true;
    expect(rtcOptions?.mediaState?.()).toEqual({ mic: true, camera: true, screen: false });
    // A camera that stopped mid-call is off for a newcomer too (#2959).
    room.cameraStoppedRef.current = true;
    expect(rtcOptions?.mediaState?.()).toEqual({ mic: true, camera: false, screen: false });
    room.statusRef.current = "waiting";
    expect(rtcOptions?.mediaState?.()).toBeNull();
  });

  it("stores a media frame under the connection it arrived on", () => {
    const room = renderCallSession(new Map());
    const refresh = vi.fn();
    room.refreshPeersRef.current = refresh;

    rtcOptions?.onMeetData?.(
      "peer-2",
      JSON.stringify(meetMediaStateFrame({ mic: false, camera: true, screen: true })),
    );

    expect(room.peerDisclosedMediaRef.current.get("peer-2")).toEqual({
      mic: false,
      camera: true,
      screen: true,
    });
    expect(room.peerDisclosedMediaRef.current.size).toBe(1);
    expect(refresh).toHaveBeenCalled();
    expect(room.setChatMessages).not.toHaveBeenCalled();
  });

  it("does not run mute that arrives on the data channel", () => {
    const room = renderCallSession(new Map());
    const frame = {
      t: "chat",
      id: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
      text: buildMeetControlMessage({ kind: "mute", peerId: "self-1" }),
      ts: 1,
    };

    rtcOptions?.onMeetData?.("peer-2", JSON.stringify(frame));

    expect(room.peerDisclosedMediaRef.current.size).toBe(0);
    expect(room.setChatMessages).not.toHaveBeenCalled();
  });
});
