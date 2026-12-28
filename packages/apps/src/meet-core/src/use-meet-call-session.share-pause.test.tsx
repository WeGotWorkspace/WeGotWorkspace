/**
 * @vitest-environment jsdom
 */
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createMeetCallStore } from "@/meet-core/src/meet-call-store";
import type { MeetRoomState } from "@/meet-core/src/use-meet-room-state";
import { useMeetCallSession } from "@/meet-core/src/use-meet-call-session";

const toastApi = { show: vi.fn(), showSuccess: vi.fn(), showError: vi.fn(), dismiss: vi.fn() };

vi.mock("@/hooks/use-app-toast", () => ({
  useAppToast: () => toastApi,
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
  useMeetRtc: () => ({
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
  }),
}));

function createRoom(): MeetRoomState {
  return {
    status: "in-call",
    statusRef: { current: "in-call" },
    selfIdRef: { current: "self-1" },
    waitingForAdmissionRef: { current: false },
    peerNamesRef: { current: new Map() },
    peerInboundSampleRef: { current: new Map() },
    peerDisclosedMediaRef: { current: new Map() },
    peerMediaHintRef: { current: new Map() },
    refreshPeersRef: { current: () => {} },
    micOnRef: { current: true },
    videoOnRef: { current: false },
    screenOnRef: { current: true },
    screenPausedRef: { current: false },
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
    screenOn: true,
    screenPaused: false,
  } as unknown as MeetRoomState;
}

function mediaOf(chat: ReturnType<typeof vi.fn>, call: number) {
  const text = (chat.mock.calls[call]?.[0] as { text: string }).text;
  return JSON.parse(text.slice(text.indexOf("{"))) as Record<string, unknown>;
}

describe("useMeetCallSession share pause over HTTP media (#2938)", () => {
  it("posts a pause and resume as HTTP media after the session unmounted", async () => {
    const chat = vi.fn(async () => {});
    const room = createRoom();
    const rtc = { stunUrls: "", turnAvailable: false, forceRelay: false };
    const leaveRef = { current: null };
    const operations = { chat } as never;
    const callStore = createMeetCallStore();
    const { unmount } = renderHook(() =>
      useMeetCallSession({ room, rtc, isGuestSession: false, leaveRef, operations, callStore }),
    );
    expect(chat).not.toHaveBeenCalled();
    unmount();

    room.screenPausedRef.current = true;
    callStore.announceMediaRef.current?.();
    await vi.waitFor(() => expect(chat).toHaveBeenCalledTimes(1));
    expect(mediaOf(chat, 0)).toMatchObject({ kind: "media", screen: true, screenPaused: true });

    room.screenPausedRef.current = false;
    callStore.announceMediaRef.current?.();
    await vi.waitFor(() => expect(chat).toHaveBeenCalledTimes(2));
    expect(mediaOf(chat, 1).screenPaused).toBeUndefined();
  });

  it("sends media one post at a time and reads the pause flag when a post goes out", async () => {
    const releases: Array<() => void> = [];
    const chat = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releases.push(resolve);
        }),
    );
    const room = createRoom();
    const rtc = { stunUrls: "", turnAvailable: false, forceRelay: false };
    const leaveRef = { current: null };
    const operations = { chat } as never;
    const callStore = createMeetCallStore();
    renderHook(() =>
      useMeetCallSession({ room, rtc, isGuestSession: false, leaveRef, operations, callStore }),
    );

    callStore.announceMediaRef.current?.(); // share start, slow
    await vi.waitFor(() => expect(chat).toHaveBeenCalledTimes(1));
    room.screenPausedRef.current = true;
    callStore.announceMediaRef.current?.(); // pause, queued behind it
    await Promise.resolve();
    expect(chat).toHaveBeenCalledTimes(1);

    releases[0]?.();
    await vi.waitFor(() => expect(chat).toHaveBeenCalledTimes(2));
    expect(mediaOf(chat, 1)).toMatchObject({ screenPaused: true });
    releases[1]?.();
  });
});
