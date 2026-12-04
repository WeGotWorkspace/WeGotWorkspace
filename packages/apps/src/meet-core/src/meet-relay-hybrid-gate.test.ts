import { describe, expect, it } from "vitest";
import { HYBRID_GATE_TUNING, HybridLinkGate } from "@/meet-core/src/meet-relay-hybrid-gate";
import { MEET_RELAY_TUNING } from "@/meet-core/src/meet-relay-plan";

const STREAM = MEET_RELAY_TUNING.upliftBps;
const ROOM = STREAM * (1 + HYBRID_GATE_TUNING.startMargin);
const PROBING = { forward: false, probe: true };
const FORWARD = { forward: true, probe: false };
const REENCODE = { forward: false, probe: false };

/** Opens the gate for `kid` at `t`; returns the time it opened. */
function open(gate: HybridLinkGate, kid: string, t = 0): number {
  gate.decide(kid, true, ROOM, t);
  const at = t + HYBRID_GATE_TUNING.confirmMs;
  expect(gate.decide(kid, true, ROOM, at)).toEqual(FORWARD);
  return at;
}

describe("HybridLinkGate", () => {
  it("re-encodes a child the plan does not forward, without probing", () => {
    expect(new HybridLinkGate().decide("kid", false, 10_000_000, 0)).toEqual(REENCODE);
  });

  it("probes while the link has no measured rate yet", () => {
    expect(new HybridLinkGate().decide("kid", true, null, 0)).toEqual(PROBING);
  });

  it("probes while the link carries only the stream, without the margin", () => {
    const gate = new HybridLinkGate();
    expect(gate.decide("kid", true, ROOM - 1, 0)).toEqual(PROBING);
    expect(gate.decide("kid", true, ROOM - 1, 5000)).toEqual(PROBING);
  });

  it("forwards once the link has kept room for the stream long enough", () => {
    const gate = new HybridLinkGate();
    expect(gate.decide("kid", true, ROOM, 0)).toEqual(PROBING);
    expect(gate.decide("kid", true, ROOM, HYBRID_GATE_TUNING.confirmMs - 1)).toEqual(PROBING);
    expect(gate.decide("kid", true, ROOM, HYBRID_GATE_TUNING.confirmMs)).toEqual(FORWARD);
  });

  it("starts the wait over when the room dips", () => {
    const gate = new HybridLinkGate();
    gate.decide("kid", true, ROOM, 0);
    gate.decide("kid", true, ROOM - 1, 600);
    gate.decide("kid", true, ROOM, 700);
    expect(gate.decide("kid", true, ROOM, 1200)).toEqual(PROBING);
    expect(gate.decide("kid", true, ROOM, 1700)).toEqual(FORWARD);
  });

  it("keeps forwarding through a short drop below the stream", () => {
    const gate = new HybridLinkGate();
    const at = open(gate, "kid");
    expect(gate.decide("kid", true, STREAM - 1, at + 100)).toEqual(FORWARD);
    expect(gate.decide("kid", true, STREAM, at + 1000)).toEqual(FORWARD);
    expect(gate.decide("kid", true, STREAM - 1, at + 2000)).toEqual(FORWARD);
  });

  it("keeps forwarding while the rate is unknown", () => {
    const gate = new HybridLinkGate();
    const at = open(gate, "kid");
    expect(gate.decide("kid", true, null, at + 10_000)).toEqual(FORWARD);
  });

  it("hands the child back when the link stays below the stream", () => {
    const gate = new HybridLinkGate();
    const at = open(gate, "kid");
    gate.decide("kid", true, STREAM - 1, at + 100);
    expect(gate.decide("kid", true, STREAM - 1, at + 100 + HYBRID_GATE_TUNING.dropMs)).toEqual(
      REENCODE,
    );
  });

  it("does not try again until the cooldown is over, then probes", () => {
    const gate = new HybridLinkGate();
    const at = open(gate, "kid");
    gate.decide("kid", true, STREAM - 1, at);
    const back = at + HYBRID_GATE_TUNING.dropMs;
    gate.decide("kid", true, STREAM - 1, back);
    expect(gate.decide("kid", true, ROOM, back + HYBRID_GATE_TUNING.cooldownMs - 1)).toEqual(
      REENCODE,
    );
    expect(gate.decide("kid", true, ROOM, back + HYBRID_GATE_TUNING.cooldownMs)).toEqual(PROBING);
  });

  it("re-encodes after the watchdog, and waits the cooldown", () => {
    const gate = new HybridLinkGate();
    const at = open(gate, "kid");
    gate.stalled("kid", at + 500);
    expect(gate.decide("kid", true, ROOM, at + 600)).toEqual(REENCODE);
    const after = at + 500 + HYBRID_GATE_TUNING.cooldownMs;
    expect(gate.decide("kid", true, ROOM, after)).toEqual(PROBING);
    expect(gate.decide("kid", true, ROOM, after + HYBRID_GATE_TUNING.confirmMs)).toEqual(FORWARD);
  });

  it("starts over when the plan stops forwarding the child", () => {
    const gate = new HybridLinkGate();
    const at = open(gate, "kid");
    expect(gate.decide("kid", false, ROOM, at + 100)).toEqual(REENCODE);
    expect(gate.decide("kid", true, ROOM, at + 200)).toEqual(PROBING);
  });

  it("keeps each child's link apart", () => {
    const gate = new HybridLinkGate();
    const at = open(gate, "a");
    gate.stalled("a", at);
    expect(gate.decide("b", true, ROOM, at)).toEqual(PROBING);
    expect(gate.decide("b", true, ROOM, at + HYBRID_GATE_TUNING.confirmMs)).toEqual(FORWARD);
  });

  it("forgets a child that left", () => {
    const gate = new HybridLinkGate();
    const at = open(gate, "kid");
    gate.stalled("kid", at);
    gate.drop("kid");
    expect(gate.decide("kid", true, ROOM, at + 1)).toEqual(PROBING);
  });
});
