import { describe, expect, it } from "vitest";
import {
  linkRow,
  namedPlan,
  receiverReport,
  type StatEntry,
  tileGaps,
  trackRow,
  trimFramesState,
} from "@/meet-core/src/meet-stats-beacon";
import {
  meetClearEncodeCostFromLink,
  MEET_STATS_BEACON_KEY,
  meetStatsBeaconTarget,
} from "@/meet-core/src/meet-stats-link";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

describe("meetStatsBeaconTarget", () => {
  it("is off in a release build, whatever is stored or asked", () => {
    const storage = memoryStorage({ [MEET_STATS_BEACON_KEY]: "console" });
    expect(meetStatsBeaconTarget({ allowed: false, search: "?meetStats=console", storage })).toBe(
      null,
    );
  });

  it("stores a target from the query and keeps it", () => {
    const storage = memoryStorage();
    expect(
      meetStatsBeaconTarget({ allowed: true, search: "?meetStats=/__meet-stats", storage }),
    ).toBe("/__meet-stats");
    expect(meetStatsBeaconTarget({ allowed: true, search: "", storage })).toBe("/__meet-stats");
  });

  it("turns off with any other value, and never posts to another host", () => {
    const storage = memoryStorage({ [MEET_STATS_BEACON_KEY]: "memory" });
    expect(meetStatsBeaconTarget({ allowed: true, search: "?meetStats=off", storage })).toBe(null);
    expect(storage.data.has(MEET_STATS_BEACON_KEY)).toBe(false);
    for (const value of ["//evil.test/x", "https://evil.test/x", "/a b"]) {
      expect(
        meetStatsBeaconTarget({
          allowed: true,
          search: `?meetStats=${encodeURIComponent(value)}`,
          storage,
        }),
      ).toBe(null);
    }
  });
});

describe("meetClearEncodeCostFromLink", () => {
  const key = "wgw.rtc.frames.encodeCost.v1";

  it("forgets the remembered encode cost when the link asks", () => {
    const storage = memoryStorage({ [key]: "{}", other: "kept" });
    expect(
      meetClearEncodeCostFromLink({ allowed: true, search: "?meetClearEncodeCost", storage }),
    ).toBe(true);
    expect(storage.data.has(key)).toBe(false);
    expect(storage.data.get("other")).toBe("kept");
  });

  it("keeps it without the flag, and in a release build", () => {
    const storage = memoryStorage({ [key]: "{}" });
    expect(meetClearEncodeCostFromLink({ allowed: true, search: "?meetStats=x", storage })).toBe(
      false,
    );
    expect(
      meetClearEncodeCostFromLink({ allowed: false, search: "?meetClearEncodeCost", storage }),
    ).toBe(false);
    expect(storage.data.has(key)).toBe(true);
  });
});

describe("tileGaps", () => {
  it("counts steady frames without freezes", () => {
    const times = Array.from({ length: 30 }, (_, i) => 1000 + i * 33);
    expect(tileGaps(times, 1000, 2000, 990)).toEqual({ frames: 30, freezes: 0, longest: 43 });
  });

  it("counts a gap of 500 ms or more as a freeze, the tail included", () => {
    expect(tileGaps([1000, 1033, 1600, 1633], 1000, 2200, 990)).toEqual({
      frames: 4,
      freezes: 2,
      longest: 567,
    });
  });

  it("does not count the time before a new tile's first frame", () => {
    expect(tileGaps([1800, 1833], 1000, 1850, null).freezes).toBe(0);
    expect(tileGaps([], 1000, 2000, null)).toEqual({ frames: 0, freezes: 1, longest: 1000 });
  });
});

describe("trimFramesState", () => {
  it("keeps the choice and, per sender, relay, rung asked, rung shown and codec", () => {
    expect(
      trimFramesState({
        sending: { choice: { carrier: "frames", codec: 1 }, small: true, targets: ["a", "b"] },
        receiving: { s1: { relay: "r1", want: "main", rung: 0, codec: 1, shown: 99 } },
      }),
    ).toEqual({
      send: {
        choice: { carrier: "frames", codec: 1 },
        gate: null,
        small: true,
        targets: 2,
        encoding: null,
        kind: null,
        failed: [],
        lastStop: null,
        stall: null,
      },
      recv: { s1: ["r1", "main", 0, 1] },
    });
    expect(trimFramesState(null)).toBe(null);
  });

  it("keeps what the camera watchdog last found (#2959)", () => {
    const stall = { kind: "encoder", framesIn: 150, framesOut: 0, action: "restart" };
    expect(trimFramesState({ sending: { stall } })).toMatchObject({ send: { stall } });
  });
});

describe("namedPlan", () => {
  it("names each viewer and keeps the rest", () => {
    const plan = {
      budgetBps: 2_000_000,
      viewers: [["A1", true, true, false, true, 150_000]] as Array<[string, ...unknown[]]>,
    };
    expect(namedPlan(plan, new Map([["A1", "Hint 1"]]))).toEqual({
      budgetBps: 2_000_000,
      viewers: [["Hint 1", true, true, false, true, 150_000]],
    });
    expect(namedPlan(null, new Map())).toBeNull();
  });
});

function stats(...list: StatEntry[]): Map<string, StatEntry> {
  return new Map(list.map((entry) => [entry.id, entry]));
}

describe("linkRow", () => {
  const pc = { connectionState: "connected", iceConnectionState: "connected" } as const;

  it("reads the selected pair: candidate types, protocol, RTT and outgoing estimate", () => {
    const entries = stats(
      { id: "T", type: "transport", dtlsState: "connected", selectedCandidatePairId: "P" },
      {
        id: "P",
        type: "candidate-pair",
        localCandidateId: "L",
        remoteCandidateId: "R",
        currentRoundTripTime: 0.012,
        availableOutgoingBitrate: 2_284_000,
      },
      { id: "L", type: "local-candidate", candidateType: "host", protocol: "udp" },
      { id: "R", type: "remote-candidate", candidateType: "srflx" },
    );
    expect(linkRow("Hint 1", pc, entries)).toEqual([
      "Hint 1",
      "connected",
      "connected",
      "connected",
      "host",
      "srflx",
      "udp",
      12,
      2284,
    ]);
  });

  it("falls back to the nominated pair, and leaves the rest empty without one", () => {
    const nominated = stats(
      { id: "T", type: "transport", dtlsState: "connected" },
      {
        id: "P",
        type: "candidate-pair",
        nominated: true,
        state: "succeeded",
        localCandidateId: "L",
        remoteCandidateId: "R",
      },
      { id: "L", type: "local-candidate", candidateType: "host", protocol: "udp" },
      { id: "R", type: "remote-candidate", candidateType: "host" },
    );
    expect(linkRow("A23", pc, nominated).slice(4)).toEqual(["host", "host", "udp", null, null]);

    const checking = { connectionState: "connecting", iceConnectionState: "checking" } as const;
    expect(
      linkRow("A06", checking, stats({ id: "T", type: "transport", dtlsState: "new" })),
    ).toEqual(["A06", "connecting", "checking", "new", "", "", "", null, null]);
  });
});

describe("receiverReport", () => {
  const outbound: StatEntry = { id: "O", type: "outbound-rtp", remoteId: "RI" };

  it("reads loss and RTT from the receiver's report", () => {
    const entries = stats(outbound, {
      id: "RI",
      type: "remote-inbound-rtp",
      fractionLost: 0.0234,
      packetsLost: 17,
      roundTripTime: 0.0455,
    });
    expect(receiverReport(entries, outbound)).toEqual({ loss: 0.023, lost: 17, rtt: 46 });
  });

  it("is null until the first report arrives", () => {
    expect(receiverReport(stats(outbound), outbound)).toEqual({
      loss: null,
      lost: null,
      rtt: null,
    });
  });
});

describe("trackRow", () => {
  const camera = {
    id: "cam",
    kind: "video",
    readyState: "live",
    muted: false,
    enabled: true,
    getSettings: () => ({ width: 1280, height: 720, frameRate: 29.97 }),
  } as const;

  it("reports the camera's state and capture settings", () => {
    expect(trackRow(camera)).toEqual(["camera", "live", false, true, 1280, 720, 30]);
  });

  it("names the share by its track id, and reads an ended or muted track", () => {
    expect(trackRow({ ...camera, id: "share" }, "share")[0]).toBe("screen");
    expect(
      trackRow({
        id: "mic",
        kind: "audio",
        readyState: "ended",
        muted: true,
        enabled: false,
      }),
    ).toEqual(["audio", "ended", true, false, 0, 0, 0]);
  });
});
