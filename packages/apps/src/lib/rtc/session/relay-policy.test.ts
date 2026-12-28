import { describe, expect, it } from "vitest";
import { canonicalNetClass } from "@/lib/rtc/net-probe";
import { needsRelayPrecheck, shouldRequestRelay } from "@/lib/rtc/session/relay-policy";

describe("shouldRequestRelay", () => {
  it("never asks when both sides are open", () => {
    expect(shouldRequestRelay("open", "open", true)).toBe(false);
    expect(shouldRequestRelay("open", "open", false)).toBe(false);
  });

  it("asks only the worse path, and the initiator on a non-open tie", () => {
    expect(shouldRequestRelay("udp_blocked", "open", false)).toBe(true);
    expect(shouldRequestRelay("open", "symmetric", true)).toBe(false);
    expect(shouldRequestRelay("symmetric", "symmetric", true)).toBe(true);
    expect(shouldRequestRelay("symmetric", "symmetric", false)).toBe(false);
    expect(shouldRequestRelay("unknown", undefined, true)).toBe(true);
  });
});

describe("needsRelayPrecheck", () => {
  it("is only symmetric or udp_blocked", () => {
    expect(needsRelayPrecheck("symmetric")).toBe(true);
    expect(needsRelayPrecheck("udp_blocked")).toBe(true);
    expect(needsRelayPrecheck("open")).toBe(false);
    expect(needsRelayPrecheck("unknown")).toBe(false);
    expect(needsRelayPrecheck(undefined)).toBe(false);
  });
});

describe("canonicalNetClass (#3144)", () => {
  it("reads the old roster spelling as the new class", () => {
    expect(canonicalNetClass("udp-blocked")).toBe("udp_blocked");
    expect(canonicalNetClass("udp_blocked")).toBe("udp_blocked");
    expect(canonicalNetClass("open")).toBe("open");
    expect(canonicalNetClass(undefined)).toBeUndefined();
  });

  it("asks for the relay against a remote the server still names udp-blocked", () => {
    expect(shouldRequestRelay("open", canonicalNetClass("udp-blocked"), true)).toBe(false);
    expect(shouldRequestRelay("symmetric", canonicalNetClass("udp-blocked"), true)).toBe(false);
    expect(shouldRequestRelay("udp_blocked", canonicalNetClass("udp-blocked"), true)).toBe(true);
  });
});
