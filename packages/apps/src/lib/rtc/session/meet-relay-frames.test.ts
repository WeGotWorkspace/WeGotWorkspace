import { describe, expect, it } from "vitest";
import { parseMeetDcMessage, parseMeetDcView } from "@/lib/rtc/session/meet-data-channel";
import {
  isMeetFramesCapType,
  meetFramesCapFrame,
  MEET_RELAY_FRAME_LIMITS,
  MEET_RELAY_MAX_KIDS,
  meetRelayFrame,
  meetRelayFrameType,
  parseMeetFramesCap,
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
    { t: "relay-plan", kids: { carol: SHOWN }, up: 1_200_000, c: "frames" },
    { t: "relay-via", relay: "bob" },
    { t: "relay-via", relay: null },
    { t: "relay-ok", relay: "bob" },
    { t: "relay-direct", why: "stall", sender: "alice" },
    { t: "relay-direct", why: "link", sender: "alice" },
    { t: "relay-direct", why: "start", sender: "alice" },
    { t: "relay-health", lim: "cpu", enc: 3 },
    { t: "relay-health", lim: "none", enc: 0 },
    { t: "relay-prio", p: 0 },
    { t: "relay-prio", p: 3 },
  ];

  it("drops a relay-prio outside 0-3 (#2816)", () => {
    for (const p of [-1, 4, 1.5, "2", null]) {
      expect(parseMeetRelayFrame(JSON.stringify({ t: "relay-prio", p, v: 1 }))).toBeNull();
    }
  });

  it("keeps only the frames carrier marker of a plan", () => {
    const plan = { t: "relay-plan", kids: { carol: SHOWN }, up: 1_200_000 };
    expect(parseMeetRelayFrame(wire({ ...plan, c: "rtp" }))).toEqual(plan);
    expect(parseMeetRelayFrame(wire({ ...plan, c: 1 }))).toEqual(plan);
  });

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
      { t: "relay-plan", kids, up: 10_000_000, c: "frames" },
      { t: "relay-via", relay: longId },
      { t: "relay-ok", relay: longId },
      { t: "relay-direct", why: "start", sender: longId },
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
    const padded = wire({ t: "relay-ok", relay: "bob", pad: "x".repeat(140) });
    expect(parseMeetRelayFrame(padded)).toBeNull();
    const multiByte = wire({ t: "relay-cap", ok: true, pad: "é".repeat(20) });
    expect(multiByte.length).toBeLessThanOrEqual(64);
    expect(parseMeetRelayFrame(multiByte)).toBeNull();
  });

  it("holds the parsed type to its own limit when a nested field names a larger type", () => {
    const sneaky = JSON.stringify({
      x: { t: "relay-plan" },
      t: "relay-ok",
      relay: "bob",
      v: 1,
      pad: "y".repeat(140),
    });
    expect(parseMeetRelayFrame(sneaky)).toBeNull();
  });

  it("ignores any version other than 1", () => {
    const ok = { t: "relay-ok", relay: "bob" };
    expect(parseMeetRelayFrame(JSON.stringify({ ...ok, v: 2 }))).toBeNull();
    expect(parseMeetRelayFrame(JSON.stringify(ok))).toBeNull();
    expect(parseMeetRelayFrame(JSON.stringify({ ...ok, v: "1" }))).toBeNull();
  });

  it("returns null for non-relay frames, arrays and broken JSON", () => {
    expect(parseMeetRelayFrame(JSON.stringify({ t: "view", v: 1, on: false }))).toBeNull();
    expect(parseMeetRelayFrame(JSON.stringify({ t: "relay-nope", v: 1 }))).toBeNull();
    expect(parseMeetRelayFrame('{"t":"relay-ok","relay":"bob","v":1')).toBeNull();
    expect(parseMeetRelayFrame(JSON.stringify([{ t: "relay-ok", relay: "bob", v: 1 }]))).toBeNull();
    expect(parseMeetRelayFrame("not-json")).toBeNull();
  });

  it("drops unknown fields and never reads a from field", () => {
    expect(parseMeetRelayFrame(wire({ t: "relay-cap", ok: true, from: "eve", src: "x" }))).toEqual({
      t: "relay-cap",
      ok: true,
    });
    expect(parseMeetRelayFrame(wire({ t: "relay-ok", relay: "bob", x: 1 }))).toEqual({
      t: "relay-ok",
      relay: "bob",
    });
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
      { t: "relay-ok" },
      { t: "relay-ok", relay: "bad id" },
      { t: "relay-ok", relay: null },
      { t: "relay-direct", why: "bored", sender: "alice" },
      { t: "relay-direct", why: "stall" },
      { t: "relay-direct", why: "stall", sender: "" },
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

  it("keeps a child named __proto__ as its own entry, never as the prototype", () => {
    const raw = `{"v":1,"t":"relay-plan","up":1500000,"kids":{"__proto__":{"on":false},"carol":${JSON.stringify(SHOWN)}}}`;
    const parsed = parseMeetRelayFrame(raw);
    expect(parsed?.t).toBe("relay-plan");
    const kids = (parsed as Extract<MeetRelayFrame, { t: "relay-plan" }>).kids;
    expect(Object.keys(kids).sort()).toEqual(["__proto__", "carol"]);
    expect(Object.hasOwn(kids, "__proto__")).toBe(true);
    expect((kids as Record<string, unknown>).feat).toBeUndefined();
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

describe("meetRelayFrameType", () => {
  it("names the relay type from the text without parsing", () => {
    expect(meetRelayFrameType('{"v":1,"t":"relay-ok","relay":"bob"}')).toBe("relay-ok");
    expect(meetRelayFrameType('{"t" : "relay-plan", broken')).toBe("relay-plan");
    expect(meetRelayFrameType('{"t":"relay-nope","v":1}')).toBeNull();
    expect(meetRelayFrameType('{"t":"chat","text":"\\"t\\":\\"relay-ok\\""}')).toBeNull();
    expect(meetRelayFrameType('{"t":"view","v":1,"on":false}')).toBeNull();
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

describe("frames-cap", () => {
  it("round-trips and is not chat, a view or a relay frame", () => {
    const raw = JSON.stringify(meetFramesCapFrame({ ok: true, dec: [1, 0] }));
    expect(JSON.parse(raw)).toEqual({ t: "frames-cap", v: 1, ok: true, dec: [1, 0] });
    expect(parseMeetFramesCap(raw)).toEqual({ ok: true, dec: [1, 0] });
    expect(isMeetFramesCapType(raw)).toBe(true);
    expect(parseMeetDcMessage(raw)).toBeNull();
    expect(parseMeetDcView(raw)).toBeNull();
    expect(meetRelayFrameType(raw)).toBeNull();
    expect(parseMeetRelayFrame(raw)).toBeNull();
  });

  it("drops a frame over 128 bytes before parsing", () => {
    const raw = JSON.stringify({ t: "frames-cap", v: 1, ok: true, dec: [0], pad: "x".repeat(80) });
    expect(raw.length).toBeGreaterThan(128);
    expect(parseMeetFramesCap(raw)).toBeNull();
  });

  it("leaves out codec ids this build does not know, such as reserved AV1", () => {
    const raw = JSON.stringify({ t: "frames-cap", v: 1, ok: true, dec: [2, 0, 0, 9], extra: 1 });
    expect(parseMeetFramesCap(raw)).toEqual({ ok: true, dec: [0] });
  });

  it("drops an invalid frame", () => {
    const bad = [
      { t: "frames-cap", v: 2, ok: true, dec: [0] },
      { t: "frames-cap", v: 1, ok: "yes", dec: [0] },
      { t: "frames-cap", v: 1, ok: true },
      { t: "frames-cap", v: 1, ok: true, dec: [0, -1] },
      { t: "frames-cap", v: 1, ok: true, dec: [0, 1.5] },
      { t: "frames-cap", v: 1, ok: true, dec: [0, 1, 2, 3, 4, 5, 6, 7, 8] },
    ];
    for (const frame of bad) expect(parseMeetFramesCap(JSON.stringify(frame))).toBeNull();
    expect(parseMeetFramesCap("not json")).toBeNull();
  });

  it("does not take chat that quotes the type for a capability frame", () => {
    const chat = JSON.stringify({
      t: "chat",
      id: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
      text: '{"t":"frames-cap","v":1,"ok":true,"dec":[0]}',
      ts: 1,
    });
    expect(isMeetFramesCapType(chat)).toBe(false);
    expect(parseMeetFramesCap(chat)).toBeNull();
  });
});
