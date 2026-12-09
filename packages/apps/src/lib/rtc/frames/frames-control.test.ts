import { describe, expect, it } from "vitest";
import {
  framesControlText,
  parseFramesControl,
  type FramesControl,
} from "@/lib/rtc/frames/frames-control";

const STREAM: FramesControl = {
  t: "stream",
  idx: 3,
  sender: "ada_1",
  kind: "camera",
  rung: 0,
  codec: 1,
  w: 960,
  h: 540,
};

describe("vctl control messages", () => {
  it("round-trips every message type", () => {
    const messages: FramesControl[] = [
      STREAM,
      { ...STREAM, kind: "share", rung: 2 },
      { t: "key", idx: 255 },
      { t: "ping", a: 1_765_000_000_000.5 },
      { t: "pong", a: 1, b: 2.5 },
      { t: "rung", sender: "bob", want: "small" },
      { t: "rung", sender: "relay", want: "both" },
    ];
    for (const message of messages)
      expect(parseFramesControl(framesControlText(message))).toEqual(message);
  });

  it("drops unknown fields, also when building", () => {
    const raw = JSON.stringify({ t: "key", idx: 1, from: "forged", extra: true });
    expect(parseFramesControl(raw)).toEqual({ t: "key", idx: 1 });
    const built = framesControlText({ t: "key", idx: 1, extra: 1 } as FramesControl);
    expect(JSON.parse(built)).toEqual({ t: "key", idx: 1 });
  });

  it("drops a message over 256 bytes before parsing", () => {
    const raw = JSON.stringify({ t: "key", idx: 1, pad: "x".repeat(256) });
    expect(parseFramesControl(raw)).toBeNull();
    // Multi-byte text counts in bytes, not characters.
    const wide = JSON.stringify({ t: "key", idx: 1, pad: "é".repeat(120) });
    expect(wide.length).toBeLessThanOrEqual(256);
    expect(parseFramesControl(wide)).toBeNull();
  });

  it("drops invalid messages", () => {
    const bad = [
      "not json",
      "[]",
      "null",
      JSON.stringify({ t: "nope" }),
      JSON.stringify({ t: "key", idx: 256 }),
      JSON.stringify({ t: "key", idx: 1.5 }),
      JSON.stringify({ ...STREAM, codec: 2 }),
      JSON.stringify({ ...STREAM, sender: "bad id!" }),
      JSON.stringify({ ...STREAM, kind: "screen" }),
      JSON.stringify({ ...STREAM, rung: 3 }),
      JSON.stringify({ ...STREAM, w: 0 }),
      JSON.stringify({ ...STREAM, h: 9000 }),
      JSON.stringify({ t: "ping", a: "1" }),
      JSON.stringify({ t: "pong", a: 1 }),
      JSON.stringify({ t: "rung", sender: "bob", want: "large" }),
    ];
    for (const raw of bad) expect(parseFramesControl(raw)).toBeNull();
    expect(parseFramesControl(new ArrayBuffer(4))).toBeNull();
  });
});
