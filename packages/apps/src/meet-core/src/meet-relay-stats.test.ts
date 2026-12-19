// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MEET_RELAY_DEV_BUDGET_KEY,
  MEET_RELAY_DEV_KICK_IN_KEY,
  deviceMayRelay,
  deviceWeak,
  MEET_RELAY_DEV_LINK_ESTIMATE_KEY,
  meetRelayDevBudgetBps,
  meetRelayDevKickIn,
  meetRelayDevLinkEstimateCapBps,
} from "./meet-relay-stats";

describe("meetRelayDevLinkEstimateCapBps (#2961)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    localStorage.removeItem(MEET_RELAY_DEV_LINK_ESTIMATE_KEY);
  });

  it("caps each link's estimate in development builds only", () => {
    vi.stubEnv("DEV", true);
    expect(meetRelayDevLinkEstimateCapBps()).toBeNull();
    localStorage.setItem(MEET_RELAY_DEV_LINK_ESTIMATE_KEY, "900000");
    expect(meetRelayDevLinkEstimateCapBps()).toBe(900_000);
    localStorage.setItem(MEET_RELAY_DEV_LINK_ESTIMATE_KEY, "-1");
    expect(meetRelayDevLinkEstimateCapBps()).toBeNull();
    vi.stubEnv("DEV", false);
    localStorage.setItem(MEET_RELAY_DEV_LINK_ESTIMATE_KEY, "900000");
    expect(meetRelayDevLinkEstimateCapBps()).toBeNull();
  });
});

describe("meetRelayDevBudgetBps (#2936)", () => {
  beforeEach(() => {
    vi.stubEnv("DEV", true);
    localStorage.removeItem(MEET_RELAY_DEV_BUDGET_KEY);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    localStorage.removeItem(MEET_RELAY_DEV_BUDGET_KEY);
  });

  it("uses a whole, positive value, and nothing else", () => {
    expect(meetRelayDevBudgetBps()).toBeNull();
    localStorage.setItem(MEET_RELAY_DEV_BUDGET_KEY, "1700000");
    expect(meetRelayDevBudgetBps()).toBe(1_700_000);
    for (const value of ["", "0", "-1", "1.5", "abc", "20000000"]) {
      localStorage.setItem(MEET_RELAY_DEV_BUDGET_KEY, value);
      expect(meetRelayDevBudgetBps()).toBeNull();
    }
  });

  it("is off outside development builds", () => {
    vi.stubEnv("DEV", false);
    localStorage.setItem(MEET_RELAY_DEV_BUDGET_KEY, "1700000");
    expect(meetRelayDevBudgetBps()).toBeNull();
  });
});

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

describe("deviceWeak and deviceMayRelay (#2816)", () => {
  const DESKTOP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0.0.0 Safari/537.36";
  const PHONE = "Mozilla/5.0 (Linux; Android 14; SM-A236B) Chrome/131.0.0.0 Mobile Safari/537.36";

  it("counts a mobile user agent or a coarse pointer as weak", () => {
    expect(deviceWeak({ finePointer: true, userAgent: DESKTOP })).toBe(false);
    expect(deviceWeak({ finePointer: false, userAgent: DESKTOP })).toBe(true);
    expect(deviceWeak({ finePointer: true, userAgent: PHONE })).toBe(true);
  });

  it("leaves the pointer out when it is not known: only the user agent counts", () => {
    expect(deviceWeak({ finePointer: null, userAgent: DESKTOP })).toBe(false);
    expect(deviceWeak({ finePointer: null, userAgent: PHONE })).toBe(true);
  });

  it("lets only a strong desktop relay", () => {
    expect(deviceMayRelay({ cores: 8, finePointer: true, userAgent: DESKTOP })).toBe(true);
    expect(deviceMayRelay({ cores: 4, finePointer: true, userAgent: DESKTOP })).toBe(false);
    expect(deviceMayRelay({ cores: 8, finePointer: false, userAgent: DESKTOP })).toBe(false);
    expect(deviceMayRelay({ cores: 8, finePointer: true, userAgent: PHONE })).toBe(false);
  });
});
