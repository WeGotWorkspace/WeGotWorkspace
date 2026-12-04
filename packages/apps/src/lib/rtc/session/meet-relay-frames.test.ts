import { describe, expect, it } from "vitest";
import { parseMeetDcMessage, parseMeetDcView } from "@/lib/rtc/session/meet-data-channel";
import {
  MEET_RELAY_FRAME_LIMITS,
  MEET_RELAY_MAX_KIDS,
  meetRelayFrame,
  parseMeetRelayFrame,
  type MeetRelayFrame,
} from "@/lib/rtc/session/meet-relay-frames";

const SHOWN = { on: true, w: 306, h: 191, dpr: 2, feat: false } as const;

function wire(frame: Record<string, unknown>): string {
  return JSON.stringify({ v: 1, ...frame });
}

describe("meetRelayFrame and parseMeetRelayFrame", () => {
  const frames: MeetRelayFrame[] = [
    { t: "relay-cap", ok: true },
    { t: "relay-cap", ok: false },
    { t: "relay-slot", mid: "3" },
    { t: "relay-plan", kids: { carol: SHOWN, dave: { on: false } }, up: 1_500_000 },
    { t: "relay-plan", kids: {}, up: 1_500_000 },
    { t: "relay-via", relay: "bob" },
    { t: "relay-via", relay: null },
    { t: "relay-ok" },
    { t: "relay-direct", why: "stall" },
    { t: "relay-direct", why: "link" },
    { t: "relay-direct", why: "start" },
    { t: "relay-health", lim: "cpu", enc: 3 },
    { t: "relay-health", lim: "none", enc: 0 },
  ];

  it("round-trips every frame type with v 1", () => {
    for (const frame of frames) {
      const raw = JSON.stringify(meetRelayFrame(frame));
      expect(JSON.parse(raw).v).toBe(1);
      expect(parseMeetRelayFrame(raw)).toEqual(frame);
    }
  });

  it("keeps every built frame within its raw size limit", () => {
    const longId = "a".repeat(64);
    const kids = Object.fromEntries(
      Array.from({ length: MEET_RELAY_MAX_KIDS }, (_, index) => [
        `${longId.slice(0, 63)}${index}`,
        { on: true, w: 8192, h: 8192, dpr: 3.75, feat: true },
      ]),
    );
    const largest: MeetRelayFrame[] = [
      { t: "relay-cap", ok: false },
      { t: "relay-slot", mid: "m".repeat(16) },
      { t: "relay-plan", kids, up: 10_000_000 },
      { t: "relay-via", relay: longId },
      { t: "relay-ok" },
      { t: "relay-direct", why: "start" },
      { t: "relay-health", lim: "bandwidth", enc: 64 },
    ];
    for (const frame of largest) {
      const raw = JSON.stringify(meetRelayFrame(frame));
      expect(new TextEncoder().encode(raw).length).toBeLessThanOrEqual(
        MEET_RELAY_FRAME_LIMITS[frame.t],
      );
      expect(parseMeetRelayFrame(raw)).toEqual(frame);
    }
  });

  it("drops a frame over its raw byte limit before parsing", () => {
    const padded = wire({ t: "relay-ok", pad: "x".repeat(40) });
    expect(parseMeetRelayFrame(padded)).toBeNull();
    const multiByte = wire({ t: "relay-cap", ok: true, pad: "é".repeat(20) });
    expect(multiByte.length).toBeLessThanOrEqual(64);
    expect(parseMeetRelayFrame(multiByte)).toBeNull();
  });

  it("holds the parsed type to its own limit when a nested field names a larger type", () => {
    const sneaky = JSON.stringify({
      x: { t: "relay-plan" },
      t: "relay-ok",
      v: 1,
      pad: "y".repeat(40),
    });
    expect(parseMeetRelayFrame(sneaky)).toBeNull();
  });

  it("ignores any version other than 1", () => {
    expect(parseMeetRelayFrame(JSON.stringify({ t: "relay-ok", v: 2 }))).toBeNull();
    expect(parseMeetRelayFrame(JSON.stringify({ t: "relay-ok" }))).toBeNull();
    expect(parseMeetRelayFrame(JSON.stringify({ t: "relay-ok", v: "1" }))).toBeNull();
  });

  it("returns null for non-relay frames, arrays and broken JSON", () => {
    expect(parseMeetRelayFrame(JSON.stringify({ t: "view", v: 1, on: false }))).toBeNull();
    expect(parseMeetRelayFrame(JSON.stringify({ t: "relay-nope", v: 1 }))).toBeNull();
    expect(parseMeetRelayFrame('{"t":"relay-ok","v":1')).toBeNull();
    expect(parseMeetRelayFrame(JSON.stringify([{ t: "relay-ok", v: 1 }]))).toBeNull();
    expect(parseMeetRelayFrame("not-json")).toBeNull();
  });

  it("drops unknown fields and never reads a sender field", () => {
    expect(parseMeetRelayFrame(wire({ t: "relay-cap", ok: true, from: "eve", src: "x" }))).toEqual({
      t: "relay-cap",
      ok: true,
    });
    expect(parseMeetRelayFrame(wire({ t: "relay-ok", x: 1 }))).toEqual({ t: "relay-ok" });
  });

  it("validates each body", () => {
    const bad = [
      { t: "relay-cap", ok: "yes" },
      { t: "relay-slot", mid: "" },
      { t: "relay-slot", mid: "a b" },
      { t: "relay-slot", mid: 3 },
      { t: "relay-plan", kids: [], up: 1_500_000 },
      { t: "relay-plan", kids: {}, up: 0 },
      { t: "relay-plan", kids: {}, up: 1.5 },
      { t: "relay-plan", kids: {} },
      { t: "relay-via", relay: "" },
      { t: "relay-via", relay: "bad id" },
      { t: "relay-via" },
      { t: "relay-direct", why: "bored" },
      { t: "relay-health", lim: "gpu", enc: 1 },
      { t: "relay-health", lim: "cpu", enc: -1 },
      { t: "relay-health", lim: "cpu", enc: 1.5 },
      { t: "relay-health", lim: "cpu", enc: 65 },
    ];
    for (const frame of bad) expect(parseMeetRelayFrame(wire(frame))).toBeNull();
  });

  it("checks child views with the view rules and drops invalid children only", () => {
    const parsed = parseMeetRelayFrame(
      wire({
        t: "relay-plan",
        kids: {
          carol: SHOWN,
          dave: { on: true, w: 0, h: 10, dpr: 1 },
          erin: { on: true, w: 10, h: 10, dpr: 9 },
          "bad id": SHOWN,
          frank: { on: false, w: 1 },
        },
        up: 1_500_000,
      }),
    );
    expect(parsed).toEqual({
      t: "relay-plan",
      kids: { carol: SHOWN, frank: { on: false } },
      up: 1_500_000,
    });
    // The child view parse is the `view` frame's own rule.
    expect(parseMeetDcView(JSON.stringify({ t: "view", v: 1, ...SHOWN }))).toEqual(SHOWN);
  });

  it("drops a plan that names more than F children", () => {
    const kids = Object.fromEntries(
      Array.from({ length: MEET_RELAY_MAX_KIDS + 1 }, (_, index) => [`kid${index}`, SHOWN]),
    );
    expect(parseMeetRelayFrame(wire({ t: "relay-plan", kids, up: 1_500_000 }))).toBeNull();
  });

  it("drops a child id equal to the receiving relay", () => {
    expect(
      parseMeetRelayFrame(
        wire({ t: "relay-plan", kids: { me: SHOWN, carol: SHOWN }, up: 1_500_000 }),
        {
          selfId: "me",
        },
      ),
    ).toEqual({ t: "relay-plan", kids: { carol: SHOWN }, up: 1_500_000 });
  });
});

describe("relay frames never reach chat", () => {
  it("parseMeetDcMessage returns null for every relay type", () => {
    for (const t of Object.keys(MEET_RELAY_FRAME_LIMITS)) {
      expect(
        parseMeetDcMessage(
          JSON.stringify({ t, v: 1, id: "01ARZ3NDEKTSV4RRFFQ", text: "x", ts: 1 }),
        ),
      ).toBeNull();
    }
  });
});
