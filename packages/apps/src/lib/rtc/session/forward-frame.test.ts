import { describe, expect, it } from "vitest";

import {
  FWD_MAX_BYTES,
  fwdDeliverFrame,
  fwdSendFrame,
  fwdTooLarge,
  isFwdFrameText,
  parseFwdFrame,
} from "@/lib/rtc/session/forward-frame";

const offer = { type: "offer", sdp: "v=0\r\n" };

describe("forward-frame (#2546)", () => {
  it("round-trips send, deliver and nack", () => {
    const send = fwdSendFrame("bob", "offer", offer);
    expect(parseFwdFrame(JSON.stringify(send))).toEqual(send);
    const deliver = fwdDeliverFrame("alice", send);
    expect(deliver).toMatchObject({ op: "deliver", from: "alice", to: "bob", type: "offer" });
    expect(parseFwdFrame(JSON.stringify(deliver))).toEqual(deliver);
    const nack = { t: "fwd", v: 1, op: "nack", to: "bob", reason: "budget" };
    expect(parseFwdFrame(JSON.stringify(nack))).toEqual(nack);
  });

  it("drops every type other than offer, answer and ice", () => {
    for (const type of ["bye", "chat", "control", "relay", "admit", "mute", ""]) {
      const raw = JSON.stringify({ t: "fwd", v: 1, op: "send", to: "bob", type, payload: {} });
      expect(parseFwdFrame(raw)).toBeNull();
    }
    for (const type of ["offer", "answer", "ice"]) {
      const raw = JSON.stringify({ t: "fwd", v: 1, op: "send", to: "bob", type, payload: {} });
      expect(parseFwdFrame(raw)).not.toBeNull();
    }
  });

  it("drops a send that carries from, and a deliver without a valid from", () => {
    const send = {
      t: "fwd",
      v: 1,
      op: "send",
      from: "eve",
      to: "bob",
      type: "offer",
      payload: offer,
    };
    expect(parseFwdFrame(JSON.stringify(send))).toBeNull();
    const deliver = {
      t: "fwd",
      v: 1,
      op: "deliver",
      from: "a b",
      to: "bob",
      type: "offer",
      payload: offer,
    };
    expect(parseFwdFrame(JSON.stringify(deliver))).toBeNull();
  });

  it("drops other versions, unknown ops, bad ids, bad payloads and bad nack reasons", () => {
    const base = { t: "fwd", v: 1, op: "send", to: "bob", type: "offer", payload: offer };
    const bad = [
      { ...base, v: 2 },
      { ...base, op: "relay" },
      { ...base, to: "../x" },
      { ...base, to: "x".repeat(81) },
      { ...base, payload: "sdp" },
      { ...base, payload: null },
      { t: "fwd", v: 1, op: "nack", to: "bob", reason: "because" },
      [base],
    ];
    for (const row of bad) expect(parseFwdFrame(JSON.stringify(row))).toBeNull();
    expect(parseFwdFrame("{not json")).toBeNull();
  });

  it("drops a frame over the size limit before parsing", () => {
    const sdp = "a".repeat(FWD_MAX_BYTES);
    const raw = JSON.stringify(fwdSendFrame("bob", "offer", { type: "offer", sdp }));
    expect(fwdTooLarge(raw)).toBe(true);
    expect(parseFwdFrame(raw)).toBeNull();
    expect(fwdTooLarge("é".repeat(FWD_MAX_BYTES / 2 + 1))).toBe(true);
    expect(fwdTooLarge("é".repeat(FWD_MAX_BYTES / 4))).toBe(false);
  });

  it("recognises fwd messages by the decoded t, whatever the key order", () => {
    expect(isFwdFrameText(JSON.stringify(fwdSendFrame("bob", "ice", {})))).toBe(true);
    expect(isFwdFrameText('{ "op":"send", "t" : "fwd" }')).toBe(true);
    expect(isFwdFrameText(JSON.stringify({ t: "chat", text: "fwd" }))).toBe(false);
    expect(isFwdFrameText(JSON.stringify({ t: "chat", text: '"fwd"' }))).toBe(false);
    expect(isFwdFrameText('"fwd"')).toBe(false);
    expect(isFwdFrameText('{"t":"fwd"')).toBe(false);
  });
});
