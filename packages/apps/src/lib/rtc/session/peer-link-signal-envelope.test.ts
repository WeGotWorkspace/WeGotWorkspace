import { describe, expect, it } from "vitest";
import {
  parseRtcSignalEnvelope,
  RTC_SIGNAL_MAX_BYTES,
  rtcSignalTooLarge,
} from "@/lib/rtc/session/peer-link-signal-envelope";

const base = {
  v: 1,
  kind: "rtc-signal",
  channel: "meet",
  room: "chat-1",
  from: "a",
  to: "b",
  type: "offer",
  payload: { type: "offer", sdp: "v=0" },
};

const raw = (extra: Record<string, unknown> = {}) => JSON.stringify({ ...base, ...extra });

describe("parseRtcSignalEnvelope", () => {
  it("parses offer, answer and ice frames", () => {
    expect(parseRtcSignalEnvelope(raw())).toEqual(base);
    expect(parseRtcSignalEnvelope(raw({ type: "answer" }))?.type).toBe("answer");
    expect(parseRtcSignalEnvelope(raw({ type: "ice", payload: { candidates: [] } }))?.type).toBe(
      "ice",
    );
  });

  it("drops bye, chat and control types", () => {
    for (const type of ["bye", "chat", "control", "relay-hint", "yjs"]) {
      expect(parseRtcSignalEnvelope(raw({ type }))).toBeNull();
    }
  });

  it("drops other versions, kinds and unknown channels", () => {
    expect(parseRtcSignalEnvelope(raw({ v: 2 }))).toBeNull();
    expect(parseRtcSignalEnvelope(raw({ kind: "collab-reuse" }))).toBeNull();
    expect(parseRtcSignalEnvelope(raw({ channel: "nope" }))).toBeNull();
  });

  it("drops frames without room, from, to or payload", () => {
    for (const key of ["room", "from", "to"]) {
      expect(parseRtcSignalEnvelope(raw({ [key]: "" }))).toBeNull();
      expect(parseRtcSignalEnvelope(raw({ [key]: 1 }))).toBeNull();
    }
    expect(parseRtcSignalEnvelope(raw({ payload: null }))).toBeNull();
    expect(parseRtcSignalEnvelope(JSON.stringify({ ...base, payload: undefined }))).toBeNull();
  });

  it("drops malformed JSON and non-objects", () => {
    expect(parseRtcSignalEnvelope("{")).toBeNull();
    expect(parseRtcSignalEnvelope("null")).toBeNull();
    expect(parseRtcSignalEnvelope('"rtc-signal"')).toBeNull();
  });

  it("keeps only the known fields", () => {
    const parsed = parseRtcSignalEnvelope(raw({ user: "mallory" }));
    expect(parsed).not.toHaveProperty("user");
  });

  it("drops a frame over 32 KB before parsing", () => {
    const sdp = "x".repeat(RTC_SIGNAL_MAX_BYTES);
    expect(parseRtcSignalEnvelope(raw({ payload: { type: "offer", sdp } }))).toBeNull();
  });
});

describe("rtcSignalTooLarge", () => {
  it("counts UTF-8 bytes near the limit", () => {
    const ascii = "a".repeat(RTC_SIGNAL_MAX_BYTES);
    expect(rtcSignalTooLarge(ascii)).toBe(false);
    expect(rtcSignalTooLarge(`${ascii}a`)).toBe(true);
    // 3 bytes each in UTF-8: under the limit in characters, over it in bytes.
    expect(rtcSignalTooLarge("€".repeat(11_000))).toBe(true);
    expect(rtcSignalTooLarge("€".repeat(10_000))).toBe(false);
  });
});
