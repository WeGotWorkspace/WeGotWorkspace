import { describe, expect, it, vi } from "vitest";
import { LANE_DIAL_MS, RosterPeerClock, UNLINKED_PEER_FAST_WINDOW_MS } from "./roster-peer-clock";

describe("RosterPeerClock", () => {
  it("gives a new unlinked peer the fast window, then lets it go", () => {
    let now = 1_000;
    const clock = new RosterPeerClock(() => now);
    clock.noteRoster(["ghost"]);
    expect(clock.isDialing("ghost", false)).toBe(true);
    now += UNLINKED_PEER_FAST_WINDOW_MS - 1;
    expect(clock.isDialing("ghost", false)).toBe(true);
    now += 1;
    expect(clock.isDialing("ghost", false)).toBe(false);
  });

  it("starts a fresh window when a link drops", () => {
    let now = 0;
    const clock = new RosterPeerClock(() => now);
    clock.noteRoster(["bea"]);
    now += 60_000;
    expect(clock.isDialing("bea", true)).toBe(false);
    now += 60_000;
    expect(clock.isDialing("bea", false)).toBe(true);
    now += UNLINKED_PEER_FAST_WINDOW_MS;
    expect(clock.isDialing("bea", false)).toBe(false);
  });

  it("dates a drop from when the links are noted, not from the next poll", () => {
    let now = 0;
    const clock = new RosterPeerClock(() => now);
    clock.noteRoster(["bea", "cas"]);
    expect(clock.noteLinks(["bea", "cas"], () => true)).toBe(false);
    now = 50_000;
    expect(clock.noteLinks(["bea", "cas"], (id) => id === "cas")).toBe(true);
    expect(clock.noteLinks(["bea", "cas"], (id) => id === "cas")).toBe(false);
    now = 50_000 + UNLINKED_PEER_FAST_WINDOW_MS;
    expect(clock.isDialing("bea", false)).toBe(false);
  });

  it("forgets a peer that left the roster", () => {
    let now = 0;
    const clock = new RosterPeerClock(() => now);
    clock.noteRoster(["bea"]);
    now += UNLINKED_PEER_FAST_WINDOW_MS;
    expect(clock.isDialing("bea", false)).toBe(false);
    clock.noteRoster([]);
    clock.noteRoster(["bea"]);
    expect(clock.isDialing("bea", false)).toBe(true);
  });

  it("tells a listener about failed and successful dials as it records them (#2985)", () => {
    const clock = new RosterPeerClock(() => 0);
    const onDialFailed = vi.fn();
    const onDialOk = vi.fn();
    const port = clock.withListener({ onDialFailed, onDialOk });
    clock.noteRoster(["gone"]);
    port.noteFailedDial("gone", 2);
    expect(onDialFailed).toHaveBeenCalledWith("gone", 2);
    expect(clock.isDialing("gone", false)).toBe(false);
    port.noteDialOk("gone");
    expect(onDialOk).toHaveBeenCalledWith("gone");
    expect(clock.isDialing("gone", false)).toBe(true);
  });

  describe("isFreshDial (#2460)", () => {
    it("ends the lane for a failed dial, but keeps the fast window", () => {
      let now = 0;
      const clock = new RosterPeerClock(() => now);
      clock.noteRoster(["ghost"]);
      expect(clock.isFreshDial("ghost", false, "connecting")).toBe(true);
      now = 1_000;
      expect(clock.isFreshDial("ghost", false, "failed")).toBe(false);
      expect(clock.isFreshDial("ghost", false, "closed")).toBe(false);
      expect(clock.isDialing("ghost", false)).toBe(true);
    });

    it("ends the lane once a dial has waited LANE_DIAL_MS", () => {
      let now = 0;
      const clock = new RosterPeerClock(() => now);
      clock.noteRoster(["ghost"]);
      now = LANE_DIAL_MS - 1;
      expect(clock.isFreshDial("ghost", false, null)).toBe(true);
      now = LANE_DIAL_MS;
      expect(clock.isFreshDial("ghost", false, null)).toBe(false);
      expect(clock.isDialing("ghost", false)).toBe(true);
    });

    it("keeps a slow but successful dial on the lane until it links", () => {
      let now = 0;
      const clock = new RosterPeerClock(() => now);
      clock.noteRoster(["bea"]);
      now = LANE_DIAL_MS - 500;
      expect(clock.isFreshDial("bea", false, "connecting")).toBe(true);
      now = LANE_DIAL_MS - 100;
      expect(clock.isFreshDial("bea", true, "connected")).toBe(false);
    });

    it("gives a rejoin and a dropped link a fresh dial", () => {
      let now = 0;
      const clock = new RosterPeerClock(() => now);
      clock.noteRoster(["bea"]);
      now = 30_000;
      expect(clock.isFreshDial("bea", false, "failed")).toBe(false);
      clock.noteRoster([]);
      clock.noteRoster(["bea"]);
      expect(clock.isFreshDial("bea", false, null)).toBe(true);
      expect(clock.isFreshDial("bea", true, "connected")).toBe(false);
      now = 90_000;
      expect(clock.isFreshDial("bea", false, "disconnected")).toBe(true);
    });
  });

  describe("a peer that vanished (#2985)", () => {
    it("stops holding the fast poll and the lane after the second failed dial", () => {
      let now = 0;
      const clock = new RosterPeerClock(() => now);
      clock.noteRoster(["gone"]);
      expect(clock.isDialing("gone", true)).toBe(false);
      now = 1_000;
      // The lid closed: the link drops (a fresh wait), the first dial fails.
      expect(clock.isDialing("gone", false)).toBe(true);
      clock.noteFailedDial("gone", 1);
      expect(clock.isDialing("gone", false)).toBe(true);
      expect(clock.isFreshDial("gone", false, "disconnected")).toBe(true);
      clock.noteFailedDial("gone", 2);
      expect(clock.isDialing("gone", false)).toBe(false);
      expect(clock.isFreshDial("gone", false, "disconnected")).toBe(false);
      // A redial later (the presence retry) does not bring the fast poll back.
      now = 30_000;
      expect(clock.isDialing("gone", false)).toBe(false);
    });

    it("forgets the failed dials once the peer connects or leaves", () => {
      let now = 0;
      const clock = new RosterPeerClock(() => now);
      clock.noteRoster(["bea", "cy"]);
      clock.noteFailedDial("bea", 2);
      clock.noteFailedDial("cy", 2);
      clock.noteDialOk("bea");
      now = 1_000;
      expect(clock.isDialing("bea", false)).toBe(true);
      clock.noteRoster(["bea"]);
      clock.noteRoster(["bea", "cy"]);
      expect(clock.isDialing("cy", false)).toBe(true);
    });
  });
});
