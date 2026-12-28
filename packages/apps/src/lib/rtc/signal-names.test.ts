import { describe, expect, it } from "vitest";
import { canonicalSignal, hasCap, withLegacyCaps } from "@/lib/rtc/signal-names";

describe("signal names in the #3144 window", () => {
  it("reads every renamed signal under its snake_case name", () => {
    expect(
      [
        "ice-batch",
        "meet-dc",
        "relay-jit",
        "since-ack",
        "yjs-http",
        "relay-hint",
        "yjs-sv",
        "udp-blocked",
      ].map(canonicalSignal),
    ).toEqual([
      "ice_batch",
      "meet_dc",
      "relay_jit",
      "since_ack",
      "yjs_http",
      "relay_hint",
      "yjs_sv",
      "udp_blocked",
    ]);
    expect(canonicalSignal("offer")).toBe("offer");
    expect(canonicalSignal("yjs_sv")).toBe("yjs_sv");
  });

  it("finds a cap on a roster from an old peer, a new peer, or the server's both-names list", () => {
    expect(hasCap(["bin", "ice-batch"], "ice_batch")).toBe(true);
    expect(hasCap(["bin", "ice_batch"], "ice_batch")).toBe(true);
    expect(hasCap(["ice_batch", "ice-batch"], "ice_batch")).toBe(true);
    expect(hasCap(["bin"], "ice_batch")).toBe(false);
    expect(hasCap(undefined, "ice_batch")).toBe(false);
  });

  it("adds the old name of each renamed cap for a join", () => {
    expect(withLegacyCaps(["bin", "since_ack", "ice_batch"])).toEqual([
      "bin",
      "since_ack",
      "ice_batch",
      "since-ack",
      "ice-batch",
    ]);
  });
});
