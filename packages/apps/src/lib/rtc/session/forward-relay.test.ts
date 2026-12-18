import { describe, expect, it } from "vitest";

import { FWD_SENDER_BURST } from "@/lib/rtc/session/forward-budget";
import { fwdSendFrame, type FwdFrame } from "@/lib/rtc/session/forward-frame";
import { FWD_HOLD_MS, FWD_HOLD_PER_TARGET, ForwardRelay } from "@/lib/rtc/session/forward-relay";
import { ManualClock } from "@/lib/rtc/session/test-utils/manual-clock";

function harness(state: { roster?: string[]; open?: string[]; connecting?: string[] } = {}) {
  const clock = new ManualClock();
  const roster = new Set(state.roster ?? ["a", "b", "c"]);
  const open = new Set(state.open ?? ["a", "b"]);
  const connecting = new Set(state.connecting ?? []);
  const sent: Array<{ to: string; frame: FwdFrame }> = [];
  const relay = new ForwardRelay({
    onRoster: (id) => roster.has(id),
    open: (id) => open.has(id),
    connecting: (id) => connecting.has(id),
    sendFrame: (to, frame) => {
      if (!open.has(to)) return false;
      sent.push({ to, frame });
      return true;
    },
    scheduleTimeout: clock.scheduleTimeout,
    cancelTimeout: clock.cancelTimeout,
    now: () => clock.now,
    log: () => {},
  });
  return { clock, roster, open, connecting, sent, relay };
}

const offer = { type: "offer", sdp: "v=0" };

describe("ForwardRelay (#2546 sponsor)", () => {
  it("stamps from with the channel the send arrived on and forwards it unchanged", () => {
    const { relay, sent } = harness();
    relay.handleSend("a", fwdSendFrame("b", "offer", offer));
    expect(sent).toEqual([
      {
        to: "b",
        frame: { t: "fwd", v: 1, op: "deliver", from: "a", to: "b", type: "offer", payload: offer },
      },
    ]);
  });

  it("one send produces at most one deliver; over budget it nacks once a second", () => {
    const { relay, sent, clock } = harness();
    for (let i = 0; i < FWD_SENDER_BURST + 4; i += 1)
      relay.handleSend("a", fwdSendFrame("b", "ice", {}));
    const delivers = sent.filter((s) => s.frame.op === "deliver");
    const nacks = sent.filter((s) => s.frame.op === "nack");
    expect(delivers).toHaveLength(FWD_SENDER_BURST);
    expect(nacks).toEqual([
      { to: "a", frame: { t: "fwd", v: 1, op: "nack", to: "b", reason: "budget" } },
    ]);
    clock.advance(1_000);
    relay.handleSend("a", fwdSendFrame("c", "ice", {}));
    expect(sent.at(-1)?.frame).toMatchObject({ op: "nack", reason: "no-route" });
  });

  it("nacks a send for an unknown or own target, or from a peer off the roster", () => {
    const { relay, sent } = harness();
    relay.handleSend("a", fwdSendFrame("zed", "offer", offer));
    relay.handleSend("a", fwdSendFrame("a", "offer", offer));
    expect(sent.map((s) => s.frame)).toEqual([
      { t: "fwd", v: 1, op: "nack", to: "zed", reason: "no-route" },
      { t: "fwd", v: 1, op: "nack", to: "a", reason: "no-route" },
    ]);
  });

  it("holds frames for a peer it is connecting to, then delivers on open", () => {
    const { relay, sent, open, connecting, clock } = harness({ connecting: ["c"] });
    relay.handleSend("a", fwdSendFrame("c", "offer", offer));
    relay.handleSend("a", fwdSendFrame("c", "ice", {}));
    expect(sent).toHaveLength(0);
    open.add("c");
    connecting.delete("c");
    relay.onChannelOpen("c");
    expect(sent.map((s) => [s.to, s.frame.op, (s.frame as { type?: string }).type])).toEqual([
      ["c", "deliver", "offer"],
      ["c", "deliver", "ice"],
    ]);
    expect(clock.pending()).toBe(0);
  });

  it("nacks held frames after the hold time and beyond the hold bound", () => {
    const { relay, sent, clock } = harness({ connecting: ["c"] });
    for (let i = 0; i < FWD_HOLD_PER_TARGET + 1; i += 1) {
      relay.handleSend(i < 8 ? "a" : "b", fwdSendFrame("c", "ice", {}));
    }
    expect(sent.map((s) => s.frame)).toContainEqual({
      t: "fwd",
      v: 1,
      op: "nack",
      to: "c",
      reason: "budget",
    });
    clock.advance(FWD_HOLD_MS);
    const timeouts = sent.filter((s) => s.frame.op === "nack" && s.frame.reason === "hold-timeout");
    expect(timeouts.map((s) => s.to)).toEqual(["a", "b"]);
  });

  it("drops what waited for a peer that left, and forgets the leaver's frames", () => {
    const { relay, sent, roster, clock } = harness({ connecting: ["c"] });
    relay.handleSend("a", fwdSendFrame("c", "offer", offer));
    relay.handleSend("b", fwdSendFrame("c", "offer", offer));
    roster.delete("b");
    relay.forgetGone(roster);
    expect(sent).toHaveLength(0);
    roster.delete("c");
    relay.forgetGone(roster);
    expect(sent.map((s) => [s.to, s.frame.op])).toEqual([["a", "nack"]]);
    expect(clock.pending()).toBe(0);
  });
});
