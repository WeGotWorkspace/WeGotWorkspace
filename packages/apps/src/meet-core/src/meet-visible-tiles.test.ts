import { describe, expect, it } from "vitest";
import {
  MEET_VISIBLE_TILES_TUNING as T,
  meetDeviceClassForWidth,
  meetEveryoneFits,
  meetVisibleTileLimit,
  nextMeetSpeechTurn,
  selectMeetVisibleTiles,
  type MeetSpeechTurn,
  type MeetVisibleTilesInput,
} from "@/meet-core/src/meet-visible-tiles";

const people = ["a", "b", "c", "d", "e", "f"];
const NOW = 100_000;

function select(overrides: Partial<MeetVisibleTilesInput>): string[] {
  return selectMeetVisibleTiles({
    remoteIds: people,
    limit: 4,
    mandatory: [],
    speech: {},
    previous: [],
    shownSince: {},
    now: NOW,
    ...overrides,
  });
}

/** Shown long ago, so the minimum time no longer protects anyone. */
const settled = (ids: readonly string[]) => Object.fromEntries(ids.map((id) => [id, 0]));

describe("meetDeviceClassForWidth", () => {
  it("uses the stage width, with phone below 640 and tablet below 1024", () => {
    expect(meetDeviceClassForWidth(390)).toBe("phone");
    expect(meetDeviceClassForWidth(639)).toBe("phone");
    expect(meetDeviceClassForWidth(640)).toBe("tablet");
    expect(meetDeviceClassForWidth(1023)).toBe("tablet");
    expect(meetDeviceClassForWidth(1024)).toBe("desktop");
  });

  it("gives 4 remote videos on a phone, 6 on a tablet and 9 on a desktop", () => {
    expect(meetVisibleTileLimit("phone")).toBe(4);
    expect(meetVisibleTileLimit("tablet")).toBe(6);
    expect(meetVisibleTileLimit("desktop")).toBe(9);
  });
});

describe("meetEveryoneFits", () => {
  it("never hides exactly one person, on every device class", () => {
    for (const deviceClass of ["phone", "tablet", "desktop"] as const) {
      const limit = meetVisibleTileLimit(deviceClass);
      expect(meetEveryoneFits(limit, limit)).toBe(true);
      expect(meetEveryoneFits(limit + 1, limit)).toBe(true);
      expect(meetEveryoneFits(limit + 2, limit)).toBe(false);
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

describe("selectMeetVisibleTiles", () => {
  it("shows everyone when they fit", () => {
    expect(select({ remoteIds: ["a", "b", "c"] })).toEqual(["a", "b", "c"]);
  });

  it("shows everyone when hiding would leave exactly one person out", () => {
    expect(select({ remoteIds: ["a", "b", "c", "d", "e"] })).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("hides two or more people once there are more than the limit plus one", () => {
    expect(select({})).toHaveLength(4);
  });

  it("fills the slots in join order when nobody has spoken", () => {
    expect(select({})).toEqual(["a", "b", "c", "d"]);
  });

  it("always shows the pinned person and the presenter", () => {
    expect(select({ mandatory: ["f", "e"] })).toEqual(["a", "b", "e", "f"]);
  });

  it("returns tiles in join order, not in claim order", () => {
    const shown = select({
      mandatory: ["f"],
      previous: ["a", "b", "c"],
      shownSince: settled(["a", "b", "c"]),
    });
    expect(shown).toEqual(["a", "b", "c", "f"]);
  });

  it("does not promote speech shorter than the promotion delay", () => {
    const previous = ["a", "b", "c", "d"];
    const speech = { f: { since: NOW - T.promoteAfterMs + 1, last: NOW } };
    expect(select({ previous, shownSince: settled(previous), speech })).toEqual(previous);
  });

  it("gives a promoted speaker the slot of the person silent the longest", () => {
    const previous = ["a", "b", "c", "d"];
    const speech = {
      a: { since: null, last: NOW - 60_000 },
      b: { since: null, last: NOW - 10_000 },
      c: { since: null, last: NOW - 20_000 },
      d: { since: null, last: NOW - 30_000 },
      f: { since: NOW - T.promoteAfterMs, last: NOW },
    };
    expect(select({ previous, shownSince: settled(previous), speech })).toEqual([
      "b",
      "c",
      "d",
      "f",
    ]);
  });

  it("keeps a shown person who spoke within the hold time", () => {
    const previous = ["a", "b", "c", "d"];
    const recent = { since: null, last: NOW - T.holdMs + 1 };
    const speech = {
      a: recent,
      b: recent,
      c: recent,
      d: recent,
      f: { since: NOW - 5000, last: NOW },
    };
    expect(select({ previous, shownSince: settled(previous), speech })).toEqual(previous);
  });

  it("keeps a tile that just got its slot for the minimum time", () => {
    const previous = ["a", "b", "c", "d"];
    const shownSince = { ...settled(previous), d: NOW - T.minShownMs + 1 };
    const speech = {
      a: { since: null, last: NOW - 1000 },
      b: { since: null, last: NOW - 1000 },
      c: { since: null, last: NOW - 1000 },
      f: { since: NOW - 2000, last: NOW },
    };
    expect(select({ previous, shownSince, speech })).toEqual(previous);
  });

  it("ranks someone never heard below anyone who spoke", () => {
    const previous = ["a", "b", "c", "d"];
    const speech = { a: { since: null, last: NOW - 60_000 } };
    expect(select({ previous, shownSince: settled(previous), speech, mandatory: ["f"] })).toEqual([
      "a",
      "b",
      "c",
      "f",
    ]);
  });

  it("keeps recent speakers when a pin takes a slot", () => {
    const previous = ["a", "b", "c", "d"];
    const speech = {
      a: { since: null, last: NOW - 30_000 },
      b: { since: null, last: NOW - 20_000 },
      c: { since: null, last: NOW - 10_000 },
      d: { since: null, last: NOW - 40_000 },
    };
    expect(select({ previous, shownSince: settled(previous), speech, mandatory: ["f"] })).toEqual([
      "a",
      "b",
      "c",
      "f",
    ]);
  });

  it("ignores ids that are no longer in the call", () => {
    expect(
      select({ mandatory: ["gone"], previous: ["gone", "a"], shownSince: { gone: NOW } }),
    ).toEqual(["a", "b", "c", "d"]);
  });

  it("shows nobody when there are no slots", () => {
    expect(select({ limit: 0 })).toEqual([]);
  });
});
