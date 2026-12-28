import { describe, expect, it, vi } from "vitest";
import { createMeetCallStore } from "@/meet-core/src/meet-call-store";

describe("MeetCallStore", () => {
  it("updates the snapshot immutably and notifies subscribers", () => {
    const store = createMeetCallStore();
    const listener = vi.fn();
    store.subscribe(listener);

    const before = store.getSnapshot();
    store.setStatus("in-call");

    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot()).not.toBe(before);
    expect(store.getSnapshot().status).toBe("in-call");
    expect(before.status).toBe("idle");
  });

  it("supports functional updates", () => {
    const store = createMeetCallStore();
    store.setMicOn(true);
    store.setMicOn((prev) => !prev);
    expect(store.getSnapshot().micOn).toBe(false);

    store.setChatMessages([
      { id: "1", fromPeerId: "a", fromName: "A", body: "hi", ts: 0, isSelf: false },
    ]);
    store.setChatMessages((prev) => prev.filter((line) => line.id !== "1"));
    expect(store.getSnapshot().chatMessages).toEqual([]);
  });

  it("records whether this peer can admit a knock", () => {
    const store = createMeetCallStore();
    const listener = vi.fn();
    store.subscribe(listener);

    expect(store.getSnapshot().canModerateKnocks).toBe(false);
    store.setCanModerateKnocks(true);
    expect(store.getSnapshot().canModerateKnocks).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    store.setCanModerateKnocks(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("skips notifications when the value is unchanged", () => {
    const store = createMeetCallStore();
    const listener = vi.fn();
    store.subscribe(listener);

    store.setStatus("idle");
    expect(listener).not.toHaveBeenCalled();
  });

  it("applies mic and camera flags to existing local tracks synchronously", () => {
    const store = createMeetCallStore();
    const audio = { kind: "audio", enabled: true };
    const video = { kind: "video", enabled: true };
    store.localStreamRef.current = {
      getAudioTracks: () => [audio],
      getVideoTracks: () => [video],
    } as unknown as MediaStream;

    store.setMicOn(false);
    store.setVideoOn(false);

    expect(audio.enabled).toBe(false);
    expect(video.enabled).toBe(false);
  });

  it("mirrors setter writes into the corresponding refs synchronously", () => {
    const store = createMeetCallStore();

    store.setStatus("preparing");
    store.setRoomCode("abcd-efgh-ijkl");
    store.setSelfId("peer-1");
    store.setWaitingForAdmission(true);
    store.setMicOn(false);
    store.setVideoOn(false);
    store.setScreenOn(true);

    expect(store.statusRef.current).toBe("preparing");
    expect(store.roomCodeRef.current).toBe("abcd-efgh-ijkl");
    expect(store.selfIdRef.current).toBe("peer-1");
    expect(store.waitingForAdmissionRef.current).toBe(true);
    expect(store.micOnRef.current).toBe(false);
    expect(store.videoOnRef.current).toBe(false);
    expect(store.screenOnRef.current).toBe(true);
  });

  it("initializes the display name once; user edits win afterwards", () => {
    const store = createMeetCallStore();

    store.initializeDisplayName("Alice");
    expect(store.getSnapshot().displayName).toBe("Alice");
    expect(store.displayNameRef.current).toBe("Alice");

    // Remount with a different default must not clobber the first value.
    store.initializeDisplayName("Guest");
    expect(store.getSnapshot().displayName).toBe("Alice");

    store.setDisplayName("Custom");
    store.initializeDisplayName("Alice");
    expect(store.getSnapshot().displayName).toBe("Custom");
  });

  it("does not lock in an empty display name default", () => {
    const store = createMeetCallStore();
    store.initializeDisplayName("  ");
    store.initializeDisplayName("Alice");
    expect(store.getSnapshot().displayName).toBe("Alice");
  });

  it("refreshes an initialized default once the real identity resolves", () => {
    const store = createMeetCallStore();
    const listener = vi.fn();
    store.subscribe(listener);

    // Pre-bootstrap mount latches the placeholder.
    store.initializeDisplayName("Guest");
    expect(store.getSnapshot().displayName).toBe("Guest");

    store.refreshDisplayName("Admin User");
    expect(store.getSnapshot().displayName).toBe("Admin User");
    expect(store.displayNameRef.current).toBe("Admin User");
    expect(listener).toHaveBeenCalled();

    // A later default (e.g. remount before the next bootstrap) must not clobber it.
    store.initializeDisplayName("Guest");
    expect(store.getSnapshot().displayName).toBe("Admin User");
  });

  it("never refreshes over a user-edited display name, and ignores blanks", () => {
    const store = createMeetCallStore();

    store.setDisplayName("Custom");
    store.refreshDisplayName("Admin User");
    expect(store.getSnapshot().displayName).toBe("Custom");

    const fresh = createMeetCallStore();
    fresh.initializeDisplayName("Guest");
    fresh.refreshDisplayName("   ");
    expect(fresh.getSnapshot().displayName).toBe("Guest");
  });

  it("resets peer maps and idle media defaults", () => {
    const store = createMeetCallStore();
    store.rosterRef.current.set("p1", "Peer");
    store.peerNamesRef.current.set("p1", "Peer");
    store.participantRosterDiffReadyRef.current = true;
    store.peerDisclosedMediaRef.current.set("p1", { mic: true, camera: true });
    store.setScreenOn(true);
    store.setMicOn(false);
    store.setVideoOn(false);

    store.resetPeerMaps();
    store.resetIdleMediaDefaults();

    expect(store.rosterRef.current.size).toBe(0);
    expect(store.peerNamesRef.current.size).toBe(0);
    expect(store.participantRosterDiffReadyRef.current).toBe(false);
    expect(store.peerDisclosedMediaRef.current.size).toBe(0);
    expect(store.getSnapshot()).toMatchObject({ screenOn: false, micOn: true, videoOn: true });
  });

  it("keeps session holders stable for closures that outlive a mount", () => {
    const store = createMeetCallStore();
    const localStreamRef = store.localStreamRef;
    const leaveRef = store.leaveRef;

    const leave = vi.fn(async () => {});
    leaveRef.current = leave;

    // A later reader (e.g. mini-player) sees the same holders.
    expect(store.localStreamRef).toBe(localStreamRef);
    expect(store.leaveRef.current).toBe(leave);
  });

  it("exposes shared mic/camera toggles that update the same snapshot both UIs read", () => {
    const store = createMeetCallStore();
    const listener = vi.fn();
    store.subscribe(listener);

    store.toggleMicRef.current = () => {
      store.setMicOn((prev) => !prev);
    };
    store.toggleVideoRef.current = () => {
      store.setVideoOn((prev) => !prev);
    };

    expect(store.getSnapshot().micOn).toBe(true);
    expect(store.getSnapshot().videoOn).toBe(true);

    store.toggleMicRef.current();
    store.toggleVideoRef.current();

    expect(store.getSnapshot()).toMatchObject({ micOn: false, videoOn: false });
    expect(listener).toHaveBeenCalledTimes(2);

    // Full Meet and mini-player both subscribe to getSnapshot — same source of truth.
    store.toggleMicRef.current();
    expect(store.getSnapshot().micOn).toBe(true);
  });

  it("persists the live call channel so a remount can restore in-call chrome", () => {
    const store = createMeetCallStore();
    store.setStatus("in-call");
    store.setLiveCallChannelId("chat-design");
    store.setLiveCallChannelKind("channel");
    store.setCallLabel("Design");
    store.setCallUiParked(true);

    expect(store.getSnapshot()).toMatchObject({
      liveCallChannelId: "chat-design",
      liveCallChannelKind: "channel",
      callLabel: "Design",
      callUiParked: true,
    });
  });

  it("clears resume keys when the call returns to idle (hang up outside /meet)", () => {
    const store = createMeetCallStore();
    store.setStatus("in-call");
    store.setLiveCallChannelId("dm:alice");
    store.setLiveCallChannelKind("dm");
    store.setCallLabel("Alice");
    store.setCallUiParked(true);
    store.setCallUiLayout("collapsed");
    store.setMiniPlayerPosition({ x: 48, y: 96 });

    store.setStatus("idle");

    expect(store.getSnapshot()).toMatchObject({
      status: "idle",
      liveCallChannelId: null,
      liveCallChannelKind: null,
      callLabel: null,
      callUiParked: false,
      callUiLayout: null,
      miniPlayerPosition: null,
    });
  });

  it("keeps collapsed vs expanded chrome until hang-up", () => {
    const store = createMeetCallStore();
    store.setStatus("in-call");
    store.setCallUiLayout("collapsed");
    expect(store.getSnapshot().callUiLayout).toBe("collapsed");
    store.setCallUiLayout("side-by-side");
    expect(store.getSnapshot().callUiLayout).toBe("side-by-side");
  });

  it("keeps a dragged mini-player offset until the call ends", () => {
    const store = createMeetCallStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.setStatus("in-call");
    store.setMiniPlayerPosition({ x: 40, y: 80 });
    expect(store.getSnapshot().miniPlayerPosition).toEqual({ x: 40, y: 80 });
    listener.mockClear();
    store.setMiniPlayerPosition({ x: 40, y: 80 });
    expect(listener).not.toHaveBeenCalled();
  });

  it("ends a stopped camera when the camera is turned off, from any surface (#2959)", () => {
    const store = createMeetCallStore();
    store.setCameraStopped(true);
    store.setVideoOn(true);
    expect(store.getSnapshot().cameraStopped).toBe(true);
    store.setVideoOn(false);
    expect(store.getSnapshot().cameraStopped).toBe(false);
    expect(store.cameraStoppedRef.current).toBe(false);
  });
});
