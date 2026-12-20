import { describe, expect, it, vi } from "vitest";
import {
  encodeBinaryFrames,
  encodeDataChannelMessage,
} from "@/lib/rtc/session/data-channel-frames";
import {
  MEET_DATA_CHANNEL_ID,
  MEET_DATA_CHANNEL_INIT,
  MEET_UNRELIABLE_DATA_CHANNEL_ID,
  MEET_DC_VIEW_MAX_BYTES,
  isMeetDcPoke,
  meetDcPokeFrame,
  meetDcViewFrame,
  openMeetDataChannel,
  parseMeetDcMessage,
  parseMeetDcView,
  parseMeetDcViewBody,
} from "@/lib/rtc/session/meet-data-channel";

const CLIENT_ID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";

describe("parseMeetDcMessage", () => {
  it("reads a chat frame and ignores a sender field", () => {
    expect(
      parseMeetDcMessage(
        JSON.stringify({
          t: "chat",
          id: CLIENT_ID,
          text: "hello",
          ts: 10,
          from: "forged",
          name: "Mallory",
        }),
      ),
    ).toEqual({ id: CLIENT_ID, text: "hello", ts: 10 });
  });

  it("ignores reserved and unknown types", () => {
    for (const t of ["vad", "caps", "rank", "sig", "nope"]) {
      expect(parseMeetDcMessage(JSON.stringify({ t, id: CLIENT_ID, text: "x", ts: 1 }))).toBeNull();
    }
    expect(parseMeetDcMessage("not-json")).toBeNull();
    expect(parseMeetDcMessage(JSON.stringify({ t: "chat", id: "", text: "x", ts: 1 }))).toBeNull();
  });

  it("does not treat a poke frame as chat", () => {
    expect(parseMeetDcMessage(JSON.stringify(meetDcPokeFrame()))).toBeNull();
  });
});

describe("parseMeetDcViewBody", () => {
  it("checks a view body without type or version, for frames that carry views", () => {
    expect(parseMeetDcViewBody({ on: true, w: 306, h: 191, dpr: 2 })).toEqual({
      on: true,
      w: 306,
      h: 191,
      dpr: 2,
      feat: false,
    });
    expect(parseMeetDcViewBody({ on: false, w: 1 })).toEqual({ on: false });
    expect(parseMeetDcViewBody({ on: true, w: 0, h: 1, dpr: 1 })).toBeNull();
    expect(parseMeetDcViewBody({ on: true, w: 1, h: 1, dpr: 9 })).toBeNull();
    expect(parseMeetDcViewBody({ on: true, w: 1, h: 1, dpr: 1, feat: "yes" })).toBeNull();
    expect(parseMeetDcViewBody({ on: "yes" })).toBeNull();
  });
});

describe("parseMeetDcView", () => {
  const shown = { t: "view", v: 1, on: true, w: 306, h: 191, dpr: 2, feat: false };

  it("parses a view frame and ignores sender and unknown fields", () => {
    expect(
      parseMeetDcView(
        JSON.stringify({ ...shown, from: "forged", to: "x", peerId: "p", name: "M", extra: 1 }),
      ),
    ).toEqual({ on: true, w: 306, h: 191, dpr: 2, feat: false });
    expect(
      parseMeetDcView(JSON.stringify({ t: "view", v: 1, on: true, w: 1, h: 1, dpr: 1 })),
    ).toEqual({ on: true, w: 1, h: 1, dpr: 1, feat: false });
    expect(
      parseMeetDcView(
        JSON.stringify(meetDcViewFrame({ on: true, w: 8192, h: 8192, dpr: 4, feat: true })),
      ),
    ).toEqual({ on: true, w: 8192, h: 8192, dpr: 4, feat: true });
  });

  it("carries the fit and the viewer's caps, and drops bad ones", () => {
    const capped = {
      on: true as const,
      w: 183,
      h: 274,
      dpr: 2,
      feat: false,
      contain: true,
      maxH: 360,
      maxFps: 15,
    };
    expect(parseMeetDcView(JSON.stringify(meetDcViewFrame(capped)))).toEqual(capped);
    // Absent fields stay absent; a false contain is not sent.
    expect(
      meetDcViewFrame({ ...capped, contain: false, maxH: undefined, maxFps: undefined }),
    ).toEqual({
      t: "view",
      v: 1,
      on: true,
      w: 183,
      h: 274,
      dpr: 2,
      feat: false,
    });
    for (const bad of [
      { contain: "yes" },
      { maxH: 0 },
      { maxH: 1.5 },
      { maxFps: 0 },
      { maxFps: 61 },
      { maxFps: 7.5 },
    ])
      expect(parseMeetDcView(JSON.stringify({ ...shown, ...bad }))).toBeNull();
  });

  it("drops a view frame over 256 bytes before parsing", () => {
    const parse = vi.spyOn(JSON, "parse");
    const padded = JSON.stringify({ ...shown, pad: "x".repeat(MEET_DC_VIEW_MAX_BYTES) });
    expect(padded.length).toBeGreaterThan(MEET_DC_VIEW_MAX_BYTES);
    expect(parseMeetDcView(padded)).toBeNull();
    // Multi-byte text counts in bytes, not characters.
    const wide = JSON.stringify({ ...shown, pad: "é".repeat(100) });
    expect(wide.length).toBeLessThanOrEqual(MEET_DC_VIEW_MAX_BYTES);
    expect(parseMeetDcView(wide)).toBeNull();
    expect(parse).not.toHaveBeenCalled();
    parse.mockRestore();
  });

  it("drops a view frame with another version, a bad type or an out-of-range size", () => {
    const bad: Record<string, unknown>[] = [
      { ...shown, v: 2 },
      { ...shown, v: "1" },
      { ...shown, t: "views" },
      { ...shown, on: "yes" },
      { ...shown, w: 0 },
      { ...shown, h: 8193 },
      { ...shown, w: 10.5 },
      { ...shown, h: "191" },
      { ...shown, dpr: 0.25 },
      { ...shown, dpr: 6 },
      { ...shown, dpr: null },
      { ...shown, feat: "no" },
    ];
    for (const frame of bad) expect(parseMeetDcView(JSON.stringify(frame))).toBeNull();
    expect(parseMeetDcView("not-json")).toBeNull();
    expect(parseMeetDcView(JSON.stringify(["view"]))).toBeNull();
    expect(parseMeetDcView(JSON.stringify(meetDcPokeFrame()))).toBeNull();
  });

  it("reads no size from a view frame that is not shown", () => {
    expect(parseMeetDcView(JSON.stringify({ t: "view", v: 1, on: false, w: 0, dpr: 99 }))).toEqual({
      on: false,
    });
    expect(parseMeetDcView(JSON.stringify(meetDcViewFrame({ on: false })))).toEqual({ on: false });
  });

  it("does not treat a view frame as chat", () => {
    expect(parseMeetDcMessage(JSON.stringify(shown))).toBeNull();
    expect(
      parseMeetDcMessage(JSON.stringify({ ...shown, id: CLIENT_ID, text: "x", ts: 1 })),
    ).toBeNull();
  });
});

describe("isMeetDcPoke", () => {
  it("accepts only t=poke with v=1", () => {
    expect(isMeetDcPoke(JSON.stringify({ t: "poke", v: 1 }))).toBe(true);
    expect(isMeetDcPoke(JSON.stringify(meetDcPokeFrame()))).toBe(true);
  });

  it("rejects chat frames, poke without v, non-JSON, and arrays", () => {
    expect(isMeetDcPoke(JSON.stringify({ t: "chat", id: CLIENT_ID, text: "hello", ts: 10 }))).toBe(
      false,
    );
    expect(isMeetDcPoke(JSON.stringify({ t: "poke" }))).toBe(false);
    expect(isMeetDcPoke("not-json")).toBe(false);
    expect(isMeetDcPoke(JSON.stringify(["poke"]))).toBe(false);
  });
});

describe("openMeetDataChannel", () => {
  it("creates the negotiated meet channel and does not open id 2", () => {
    const createDataChannel = vi.fn(() => ({
      label: "meet",
      binaryType: "blob" as BinaryType,
      onmessage: null as ((event: MessageEvent) => void) | null,
    }));
    const pc = { createDataChannel } as unknown as RTCPeerConnection;
    const onText = vi.fn();
    const channel = openMeetDataChannel(pc, onText);

    expect(createDataChannel).toHaveBeenCalledTimes(1);
    expect(createDataChannel).toHaveBeenCalledWith("meet", MEET_DATA_CHANNEL_INIT);
    expect(MEET_DATA_CHANNEL_INIT.id).toBe(MEET_DATA_CHANNEL_ID);
    expect(MEET_DATA_CHANNEL_INIT.id).not.toBe(MEET_UNRELIABLE_DATA_CHANNEL_ID);

    channel.onmessage?.({
      data: JSON.stringify({ t: "chat", id: CLIENT_ID, text: "hi", ts: 1 }),
    } as MessageEvent);
    expect(onText).not.toHaveBeenCalled();

    const json = JSON.stringify({ t: "chat", id: CLIENT_ID, text: "hi", ts: 1 });
    const frame = encodeBinaryFrames(encodeDataChannelMessage(json), 1)[0];
    if (!frame) throw new Error("expected a meet frame");
    channel.onmessage?.({ data: frame } as MessageEvent);
    expect(onText).toHaveBeenCalledTimes(1);
    expect(onText).toHaveBeenCalledWith(json);

    channel.onmessage?.({ data: new ArrayBuffer(4) } as MessageEvent);
    expect(onText).toHaveBeenCalledTimes(1);
  });

  it("reports when the channel opens, for a view re-send", () => {
    const channel = {
      label: "meet",
      binaryType: "blob" as BinaryType,
      onmessage: null as ((event: MessageEvent) => void) | null,
      onopen: null as ((event: Event) => void) | null,
    };
    const pc = { createDataChannel: vi.fn(() => channel) } as unknown as RTCPeerConnection;
    const onOpen = vi.fn();
    openMeetDataChannel(pc, vi.fn(), onOpen);
    expect(onOpen).not.toHaveBeenCalled();
    channel.onopen?.(new Event("open"));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
