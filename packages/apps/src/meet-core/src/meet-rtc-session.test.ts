import { describe, expect, it, vi } from "vitest";
import type { CreateRtcSessionOptions } from "@/lib/rtc/session/create-rtc-session";
import { MeetRtcSession } from "@/meet-core/src/meet-rtc-session";
import { toSessionDescriptionPayload } from "@/lib/rtc/session/sdp";
import { parseMeetControlMessage } from "@/meet-core/src/meet-control-messages";
import type { MeetMediaState } from "@/meet-core/src/meet-data-chat";
import type { RtcSettings } from "@/lib/rtc/types";

const meshOptions = vi.hoisted(() => [] as CreateRtcSessionOptions[]);
/** When set, the next session gets this stub mesh instead of a real one. */
const meshStub = vi.hoisted(() => ({ current: null as null | (() => unknown) }));

vi.mock("@/lib/rtc/session/create-rtc-session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rtc/session/create-rtc-session")>();
  return {
    ...actual,
    createRtcSession: (options: CreateRtcSessionOptions) => {
      meshOptions.push(options);
      if (meshStub.current) return meshStub.current() as never;
      return actual.createRtcSession(options);
    },
  };
});

/** How often the lazily loaded stats beacon module was loaded in this file. */
const beaconLoads = vi.hoisted(() => ({ count: 0 }));

vi.mock("@/meet-core/src/meet-stats-beacon", () => {
  beaconLoads.count += 1;
  return { startMeetStatsBeacon: vi.fn(() => () => {}) };
});

const RTC_SETTINGS: RtcSettings = {
  stunUrls: "",
  turnAvailable: false,
  forceRelay: false,
};

const REMOTE_OFFER_WITH_OPUS =
  "v=0\r\no=-\r\ns=-\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10;useinbandfec=1\r\n";

function guestSignalingFetch() {
  return vi.fn(async (url: string, init: RequestInit) => {
    if (url.includes("/participants") && init.method === "POST") {
      return new Response(
        JSON.stringify({
          peerId: "GUESTPEER1",
          peers: [],
          sessionKey: "a".repeat(32),
        }),
        { status: 200 },
      );
    }
    if (url.includes("/events") && init.method === "GET") {
      return new Response(JSON.stringify({ peers: [], messages: [] }), { status: 200 });
    }
    if (url.includes("/participants/") && init.method === "DELETE") {
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
  });
}

describe("MeetRtcSession SDP wiring", () => {
  it("applies an inbound description with only Opus DTX and FEC added (#1626)", async () => {
    // Safari, Firefox and Chrome were measured against each other with video on
    // 2026-10-18 without the Meet SDP rewrite (#1345). Meet keeps the mesh default
    // and adds only the Opus fmtp parameters for DTX and FEC.
    const session = new MeetRtcSession({
      rtcSettings: RTC_SETTINGS,
      apiBase: "/api/v1/meet",
      fetchImpl: guestSignalingFetch(),
      getLocalStream: () => null,
    });
    await session.join({ room: "abcd-efgh-ijkl", peerId: "GUESTPEER1", name: "Guest" });

    const options = meshOptions.at(-1);
    expect(options?.channel).toBe("meet");
    const format = options?.formatInboundDescription ?? toSessionDescriptionPayload;
    const payload = { type: "offer", sdp: REMOTE_OFFER_WITH_OPUS };
    const plain = toSessionDescriptionPayload(payload, "offer");
    expect(format(payload, "offer")).toEqual({
      ...plain,
      sdp: plain?.sdp?.replace("useinbandfec=1", "useinbandfec=1;usedtx=1"),
    });

    await session.leave();
  });

  it("uses guest fetchImpl for signaling when provided", async () => {
    const fetchImpl = guestSignalingFetch();

    const session = new MeetRtcSession({
      rtcSettings: RTC_SETTINGS,
      apiBase: "/api/v1/meet",
      fetchImpl,
      getLocalStream: () => null,
    });

    const joined = await session.join({
      room: "abcd-efgh-ijkl",
      peerId: "GUESTPEER1",
      name: "Guest",
    });
    expect(joined.peerId).toBe("GUESTPEER1");
    expect(joined.sessionKey).toBe("a".repeat(32));
    expect(
      fetchImpl.mock.calls.some(
        ([url, init]) => url.includes("/participants") && init?.method === "POST",
      ),
    ).toBe(true);

    await session.leave();
  });
});

describe("MeetRtcSession view hints", () => {
  function videoPc() {
    const track = { kind: "video", id: "cam", enabled: true, contentHint: "" };
    const setParameters = vi.fn(async (_params: RTCRtpSendParameters) => {});
    const rtp = { track, getParameters: () => ({ encodings: [{}] }), setParameters };
    const pc = {
      iceConnectionState: "connected" as RTCIceConnectionState,
      getStats: vi.fn(async () => new Map()),
      getSenders: () => [rtp],
      createOffer: vi.fn(),
    } as unknown as RTCPeerConnection;
    return { pc, setParameters };
  }

  it("stores a view hint under the remote id of the connection it arrived on", async () => {
    const ada = videoPc();
    const bob = videoPc();
    const current: Record<string, RTCPeerConnection> = { ada: ada.pc, bob: bob.pc };
    meshStub.current = () => ({
      join: vi.fn(async () => ({ peerId: "me", peers: [], sessionKey: null, limits: {} })),
      getPeerIds: () => Object.keys(current),
      getPeerConnection: (id: string) => current[id] ?? null,
      getMyId: () => "me",
      sendJsonTo: vi.fn(),
      leave: vi.fn(async () => {}),
      sendByeToAll: vi.fn(async () => {}),
    });
    const onMeetData = vi.fn();
    const session = new MeetRtcSession({
      rtcSettings: RTC_SETTINGS,
      getLocalStream: () => null,
      onMeetData,
    });
    await session.join({ room: "room", peerId: "me", name: "Me" });
    const options = meshOptions.at(-1);
    const frame = JSON.stringify({ t: "view", v: 1, on: true, w: 121, h: 76, dpr: 2 });

    // A view frame from Ada's connection changes only Ada's link and never reaches chat.
    options?.onMeetData?.("ada", frame, ada.pc);
    await vi.waitFor(() =>
      expect(ada.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]?.maxBitrate).toBe(120_000),
    );
    expect(bob.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]?.maxBitrate).toBe(500_000);
    expect(onMeetData).not.toHaveBeenCalled();

    // A frame that names Bob in its payload is still Ada's: the connection decides.
    options?.onMeetData?.(
      "ada",
      JSON.stringify({ ...JSON.parse(frame), from: "bob", w: 1280, h: 720 }),
      ada.pc,
    );
    await vi.waitFor(() =>
      expect(ada.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]?.maxBitrate).toBe(500_000),
    );
    expect(bob.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]?.maxBitrate).toBe(500_000);

    // Chat still goes to the caller.
    const chat = JSON.stringify({ t: "chat", id: "01ARZ3NDEKTSV4RRFFQ69G5FAV", text: "hi", ts: 1 });
    options?.onMeetData?.("bob", chat, bob.pc);
    expect(onMeetData).toHaveBeenCalledWith("bob", chat);

    // Bob leaves: the hint is gone and a new link for Bob starts from today's profile.
    options?.onMeetData?.("bob", frame, bob.pc);
    await vi.waitFor(() =>
      expect(bob.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]?.maxBitrate).toBe(120_000),
    );
    // Bob leaves and the mesh still lists the same connection: the entry itself is gone.
    options?.onPeerRemoved?.("bob", "Bob", "bye");
    session.setEncodingPrefs({});
    await vi.waitFor(() =>
      expect(bob.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]?.maxBitrate).toBe(500_000),
    );

    meshStub.current = null;
    await session.leave();
  });

  it("routes a valid frames-cap to the relay tree, never to chat or the relay frames", async () => {
    const ada = videoPc();
    meshStub.current = () => ({
      join: vi.fn(async () => ({ peerId: "me", peers: [], sessionKey: null, limits: {} })),
      getPeerIds: () => ["ada"],
      getPeerConnection: () => ada.pc,
      getMyId: () => "me",
      sendJsonTo: vi.fn(),
      leave: vi.fn(async () => {}),
      sendByeToAll: vi.fn(async () => {}),
    });
    const onMeetData = vi.fn();
    const handleFrame = vi.fn();
    const handleFramesCap = vi.fn();
    const session = new MeetRtcSession({
      rtcSettings: RTC_SETTINGS,
      getLocalStream: () => null,
      onMeetData,
      relayTree: { handleFrame, handleFramesCap },
    });
    await session.join({ room: "room", peerId: "me", name: "Me" });
    const options = meshOptions.at(-1);

    options?.onMeetData?.(
      "ada",
      JSON.stringify({ t: "frames-cap", v: 1, ok: true, dec: [0] }),
      ada.pc,
    );
    options?.onMeetData?.("ada", JSON.stringify({ t: "frames-cap", v: 9 }), ada.pc);
    expect(onMeetData).not.toHaveBeenCalled();
    expect(handleFrame).not.toHaveBeenCalled();
    expect(handleFramesCap.mock.calls).toEqual([["ada", { ok: true, dec: [0] }, ada.pc]]);

    meshStub.current = null;
    await session.leave();
  });

  it("routes relay frames to the relay tree with the connection, never to chat", async () => {
    const ada = videoPc();
    meshStub.current = () => ({
      join: vi.fn(async () => ({ peerId: "me", peers: [], sessionKey: null, limits: {} })),
      getPeerIds: () => ["ada"],
      getPeerConnection: () => ada.pc,
      getMyId: () => "me",
      sendJsonTo: vi.fn(),
      leave: vi.fn(async () => {}),
      sendByeToAll: vi.fn(async () => {}),
    });
    const onMeetData = vi.fn();
    const handleFrame = vi.fn();
    const session = new MeetRtcSession({
      rtcSettings: RTC_SETTINGS,
      getLocalStream: () => null,
      onMeetData,
      relayTree: { handleFrame },
    });
    await session.join({ room: "room", peerId: "me", name: "Me" });
    const options = meshOptions.at(-1);

    options?.onMeetData?.("ada", JSON.stringify({ t: "relay-cap", v: 1, ok: true }), ada.pc);
    expect(handleFrame).toHaveBeenCalledWith("ada", { t: "relay-cap", ok: true }, ada.pc);

    // An invalid relay frame is dropped: it reaches neither the tree nor chat.
    options?.onMeetData?.("ada", JSON.stringify({ t: "relay-cap", v: 2, ok: true }), ada.pc);
    options?.onMeetData?.("ada", JSON.stringify({ t: "relay-via", v: 1, relay: 7 }), ada.pc);
    expect(handleFrame).toHaveBeenCalledTimes(1);
    expect(onMeetData).not.toHaveBeenCalled();

    // Chat that quotes a relay type is still chat.
    const chat = JSON.stringify({
      t: "chat",
      id: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
      text: '{"t":"relay-ok","v":1}',
      ts: 1,
    });
    options?.onMeetData?.("ada", chat, ada.pc);
    expect(onMeetData).toHaveBeenCalledWith("ada", chat);
    expect(handleFrame).toHaveBeenCalledTimes(1);

    meshStub.current = null;
    await session.leave();
  });

  it("drops relay frames when no relay tree runs (switch off)", async () => {
    const ada = videoPc();
    meshStub.current = () => ({
      join: vi.fn(async () => ({ peerId: "me", peers: [], sessionKey: null, limits: {} })),
      getPeerIds: () => ["ada"],
      getPeerConnection: () => ada.pc,
      getMyId: () => "me",
      sendJsonTo: vi.fn(),
      leave: vi.fn(async () => {}),
      sendByeToAll: vi.fn(async () => {}),
    });
    const onMeetData = vi.fn();
    const session = new MeetRtcSession({
      rtcSettings: RTC_SETTINGS,
      getLocalStream: () => null,
      onMeetData,
    });
    await session.join({ room: "room", peerId: "me", name: "Me" });
    meshOptions.at(-1)?.onMeetData?.("ada", JSON.stringify({ t: "relay-ok", v: 1 }), ada.pc);
    expect(onMeetData).not.toHaveBeenCalled();

    meshStub.current = null;
    await session.leave();
  });

  it("applies a burst of view frames at most four times a second per link", async () => {
    vi.useFakeTimers();
    try {
      const ada = videoPc();
      meshStub.current = () => ({
        join: vi.fn(async () => ({ peerId: "me", peers: [], sessionKey: null, limits: {} })),
        getPeerIds: () => ["ada"],
        getPeerConnection: () => ada.pc,
        getMyId: () => "me",
        sendJsonTo: vi.fn(),
        leave: vi.fn(async () => {}),
        sendByeToAll: vi.fn(async () => {}),
      });
      const session = new MeetRtcSession({ rtcSettings: RTC_SETTINGS, getLocalStream: () => null });
      await session.join({ room: "room", peerId: "me", name: "Me" });
      await vi.advanceTimersByTimeAsync(10);
      const before = ada.setParameters.mock.calls.length;
      const options = meshOptions.at(-1);
      for (let i = 0; i < 40; i += 1) {
        const w = 100 + i * 20;
        options?.onMeetData?.(
          "ada",
          JSON.stringify({ t: "view", v: 1, on: true, w, h: Math.round((w * 9) / 16), dpr: 1 }),
          ada.pc,
        );
        await vi.advanceTimersByTimeAsync(25);
      }
      await vi.advanceTimersByTimeAsync(1000);
      const applies = ada.setParameters.mock.calls.length - before;
      // 40 frames over one second: at most four applies, plus the trailing one.
      expect(applies).toBeLessThanOrEqual(5);
      // The last frame wins (880 × 495 → the 540 rung under a 720 ceiling).
      expect(ada.setParameters.mock.calls.at(-1)?.[0].encodings?.[0]?.maxBitrate).toBe(800_000);
      meshStub.current = null;
      await session.leave();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("MeetRtcSession media state on the call data channel (#2542)", () => {
  function stubMesh() {
    const sendJsonTo = vi.fn();
    meshStub.current = () => ({
      join: vi.fn(async () => ({ peerId: "me", peers: [], sessionKey: null, limits: {} })),
      getPeerIds: () => [],
      getPeerConnection: () => null,
      getMyId: () => "me",
      sendJsonTo,
      broadcastJson: vi.fn(),
      leave: vi.fn(async () => {}),
      sendByeToAll: vi.fn(async () => {}),
    });
    return sendJsonTo;
  }

  it("sends this tab's media state to the peer whose channel opened, only to that peer", async () => {
    const sendJsonTo = stubMesh();
    let state: MeetMediaState | null = {
      mic: true,
      camera: false,
      screen: false,
    };
    const session = new MeetRtcSession({
      rtcSettings: RTC_SETTINGS,
      getLocalStream: () => null,
      mediaState: () => state,
    });
    await session.join({ room: "room", peerId: "me", name: "Me" });
    const options = meshOptions.at(-1);

    options?.onMeetDataOpen?.("ada");

    const mediaSends = sendJsonTo.mock.calls.filter(
      ([, frame]) => (frame as { t?: string }).t === "chat",
    );
    expect(mediaSends).toHaveLength(1);
    const [remoteId, frame] = mediaSends[0] as [string, { text: string }];
    expect(remoteId).toBe("ada");
    expect(parseMeetControlMessage(frame.text)).toEqual({
      kind: "media",
      mic: true,
      camera: false,
      screen: false,
    });

    // Not in the call yet: nothing goes out; the join post covers that peer.
    state = null;
    options?.onMeetDataOpen?.("bob");
    expect(sendJsonTo.mock.calls.filter(([id]) => id === "bob")).toEqual([]);

    meshStub.current = null;
    await session.leave();
  });
});

describe("MeetRtcSession stats beacon", () => {
  const joinAndLeave = async () => {
    const session = new MeetRtcSession({
      rtcSettings: RTC_SETTINGS,
      apiBase: "/api/v1/meet",
      fetchImpl: guestSignalingFetch(),
      getLocalStream: () => null,
    });
    await session.join({ room: "abcd-efgh-ijkl", peerId: "GUESTPEER1", name: "Guest" });
    await session.leave();
  };

  // A test that ended before the lazy load finished failed the run: the module
  // then loaded after the environment was torn down.
  it("does not load the beacon when no link turned it on", async () => {
    await joinAndLeave();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(beaconLoads.count).toBe(0);
  });

  it("loads the beacon when a link turned it on", async () => {
    const stored = new Map<string, string>([["wgw.dev.meetStatsBeacon", "memory"]]);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    });
    try {
      await joinAndLeave();
      await vi.waitFor(() => expect(beaconLoads.count).toBe(1));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
