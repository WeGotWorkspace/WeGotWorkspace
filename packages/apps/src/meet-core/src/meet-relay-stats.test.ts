// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MEET_RELAY_DEV_KICK_IN_KEY, meetRelayDevKickIn } from "./meet-relay-stats";

describe("meetRelayDevKickIn (#2833)", () => {
  beforeEach(() => {
    vi.stubEnv("DEV", true);
    localStorage.removeItem(MEET_RELAY_DEV_KICK_IN_KEY);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    localStorage.removeItem(MEET_RELAY_DEV_KICK_IN_KEY);
  });

  it("keeps the production kick-in when the key is unset or empty", () => {
    expect(meetRelayDevKickIn()).toBeNull();
    localStorage.setItem(MEET_RELAY_DEV_KICK_IN_KEY, "");
    expect(meetRelayDevKickIn()).toBeNull();
    localStorage.setItem(MEET_RELAY_DEV_KICK_IN_KEY, "  ");
    expect(meetRelayDevKickIn()).toBeNull();
  });

  it("uses an explicit value below the production kick-in", () => {
    localStorage.setItem(MEET_RELAY_DEV_KICK_IN_KEY, "0");
    expect(meetRelayDevKickIn()).toBe(0);
    localStorage.setItem(MEET_RELAY_DEV_KICK_IN_KEY, "2");
    expect(meetRelayDevKickIn()).toBe(2);
  });

  it("ignores values that are not a whole number below the production kick-in", () => {
    for (const value of ["4", "9", "-1", "1.5", "abc"]) {
      localStorage.setItem(MEET_RELAY_DEV_KICK_IN_KEY, value);
      expect(meetRelayDevKickIn()).toBeNull();
    }
  });

  it("is off outside development builds", () => {
    vi.stubEnv("DEV", false);
    localStorage.setItem(MEET_RELAY_DEV_KICK_IN_KEY, "1");
    expect(meetRelayDevKickIn()).toBeNull();
  });
});
