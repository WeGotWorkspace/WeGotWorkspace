import { describe, expect, it, vi } from "vitest";
import {
  MEET_VISIBLE_TILES_OVERRIDE_EVENT,
  MEET_VISIBLE_TILES_OVERRIDE_KEY,
  MEET_VISIBLE_TILES_TUNING as T,
  meetDeviceClassForWidth,
  meetTuningAllowed,
  meetVisibleTileLimit,
  meetVisibleTilesOverride,
  setMeetVisibleTilesOverride,
  nextMeetSpeechTurn,
  type MeetSpeechTurn,
} from "@/meet-core/src/meet-visible-tiles";

describe("meetDeviceClassForWidth", () => {
  it("uses the stage width, with phone below 640 and tablet below 1024", () => {
    expect(meetDeviceClassForWidth(390)).toBe("phone");
    expect(meetDeviceClassForWidth(639)).toBe("phone");
    expect(meetDeviceClassForWidth(640)).toBe("tablet");
    expect(meetDeviceClassForWidth(1023)).toBe("tablet");
    expect(meetDeviceClassForWidth(1024)).toBe("desktop");
  });

  it("gives 6 remote videos on a phone, 9 on a tablet and 12 on a desktop", () => {
    expect(meetVisibleTileLimit("phone")).toBe(6);
    expect(meetVisibleTileLimit("tablet")).toBe(9);
    expect(meetVisibleTileLimit("desktop")).toBe(12);
  });
});

describe("meetVisibleTilesOverride", () => {
  const storage = (value: string | null) => ({ getItem: () => value });

  it("reads a whole number from 1 to 24", () => {
    expect(meetVisibleTilesOverride(storage("6"), true)).toBe(6);
    expect(meetVisibleTilesOverride(storage(" 8 "), true)).toBe(8);
    expect(meetVisibleTilesOverride(storage("1"), true)).toBe(1);
    expect(meetVisibleTilesOverride(storage("24"), true)).toBe(24);
  });

  it("ignores a missing, invalid or out-of-range value", () => {
    for (const value of [null, "", "0", "25", "4.5", "-3", "six", "6px"]) {
      expect(meetVisibleTilesOverride(storage(value), true)).toBeNull();
    }
  });

  it("is ignored where the build does not allow tuning", () => {
    expect(meetVisibleTilesOverride(storage("6"), false)).toBeNull();
  });

  it("survives a storage that throws", () => {
    const throwing = {
      getItem: () => {
        throw new Error("blocked");
      },
    };
    expect(meetVisibleTilesOverride(throwing, true)).toBeNull();
  });

  it("survives storage whose global cannot even be read", () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      get() {
        throw new Error("blocked");
      },
      configurable: true,
    });
    try {
      expect(meetVisibleTilesOverride(undefined, false)).toBeNull();
      expect(meetVisibleTilesOverride(undefined, true)).toBeNull();
      expect(meetVisibleTileLimit("phone")).toBe(6);
    } finally {
      if (original) Object.defineProperty(globalThis, "localStorage", original);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  it("is allowed in development builds and builds with VITE_WGW_MEET_TUNING=1 only", () => {
    expect(meetTuningAllowed({ DEV: true })).toBe(true);
    expect(meetTuningAllowed({ DEV: false, VITE_WGW_MEET_TUNING: "1" })).toBe(true);
    expect(meetTuningAllowed({ DEV: false })).toBe(false);
    expect(meetTuningAllowed({ DEV: false, VITE_WGW_MEET_TUNING: "0" })).toBe(false);
  });

  function fakeStorage() {
    const map = new Map<string, string>();
    return {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, value),
      removeItem: (key: string) => void map.delete(key),
    };
  }

  it("replaces the limit of every device class", () => {
    const fake = fakeStorage();
    vi.stubGlobal("localStorage", fake);
    try {
      fake.setItem(MEET_VISIBLE_TILES_OVERRIDE_KEY, "6");
      expect(meetVisibleTileLimit("phone")).toBe(6);
      expect(meetVisibleTileLimit("tablet")).toBe(6);
      expect(meetVisibleTileLimit("desktop")).toBe(6);
      fake.removeItem(MEET_VISIBLE_TILES_OVERRIDE_KEY);
      expect(meetVisibleTileLimit("phone")).toBe(6);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("writes only a whole number from 1 to 24 and clears anything else", () => {
    const fake = fakeStorage();
    vi.stubGlobal("localStorage", fake);
    vi.stubGlobal("dispatchEvent", () => true);
    try {
      setMeetVisibleTilesOverride(8);
      for (const bad of [25, 8.5, 0, Number.NaN]) {
        setMeetVisibleTilesOverride(bad);
        expect(fake.getItem(MEET_VISIBLE_TILES_OVERRIDE_KEY)).toBeNull();
        setMeetVisibleTilesOverride(8);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("sets and clears the override and tells a running call", () => {
    const fake = fakeStorage();
    const dispatched: string[] = [];
    vi.stubGlobal("localStorage", fake);
    vi.stubGlobal("dispatchEvent", (event: Event) => dispatched.push(event.type));
    try {
      setMeetVisibleTilesOverride(8);
      expect(fake.getItem(MEET_VISIBLE_TILES_OVERRIDE_KEY)).toBe("8");
      expect(meetVisibleTileLimit("phone")).toBe(8);
      setMeetVisibleTilesOverride(null);
      expect(fake.getItem(MEET_VISIBLE_TILES_OVERRIDE_KEY)).toBeNull();
      expect(meetVisibleTileLimit("phone")).toBe(6);
      expect(dispatched).toEqual([
        MEET_VISIBLE_TILES_OVERRIDE_EVENT,
        MEET_VISIBLE_TILES_OVERRIDE_EVENT,
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("nextMeetSpeechTurn", () => {
  it("starts a turn on speech and keeps its start while speech goes on", () => {
    const first = nextMeetSpeechTurn(undefined, true, 1000);
    expect(first).toEqual({ since: 1000, last: 1000 });
    expect(nextMeetSpeechTurn(first, true, 1300)).toEqual({ since: 1000, last: 1300 });
  });

  it("keeps the turn over a short pause between words", () => {
    const turn: MeetSpeechTurn = { since: 1000, last: 1300 };
    expect(nextMeetSpeechTurn(turn, false, 1300 + T.speechGapMs)).toBe(turn);
  });

  it("ends the turn after a longer silence but remembers when they last spoke", () => {
    const turn: MeetSpeechTurn = { since: 1000, last: 1300 };
    expect(nextMeetSpeechTurn(turn, false, 1301 + T.speechGapMs)).toEqual({
      since: null,
      last: 1300,
    });
  });
});
