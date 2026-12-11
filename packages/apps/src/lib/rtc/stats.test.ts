import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SHARED_PEER_STATS_MAX_AGE_MS,
  selectedPairIsRelay,
  sharedPeerStats,
} from "@/lib/rtc/stats";

function stats(entries: Array<[string, Record<string, unknown>]>): RTCStatsReport {
  return new Map(entries) as unknown as RTCStatsReport;
}

function connection(report: RTCStatsReport): RTCPeerConnection {
  return { getStats: async () => report } as RTCPeerConnection;
}

describe("selectedPairIsRelay", () => {
  it("follows transport.selectedCandidatePairId when Chrome nominates more than one pair", async () => {
    const report = stats([
      ["transport", { type: "transport", selectedCandidatePairId: "pair-direct" }],
      ["pair-relay", { type: "candidate-pair", nominated: true, localCandidateId: "local-relay" }],
      [
        "pair-direct",
        { type: "candidate-pair", nominated: true, localCandidateId: "local-direct" },
      ],
      ["local-relay", { type: "local-candidate", candidateType: "relay" }],
      ["local-direct", { type: "local-candidate", candidateType: "host" }],
    ]);
    expect(await selectedPairIsRelay(connection(report))).toBe(false);

    const relaySelected = stats([
      ["transport", { type: "transport", selectedCandidatePairId: "pair-relay" }],
      ["pair-relay", { type: "candidate-pair", nominated: true, localCandidateId: "local-relay" }],
      [
        "pair-direct",
        { type: "candidate-pair", nominated: true, localCandidateId: "local-direct" },
      ],
      ["local-relay", { type: "local-candidate", candidateType: "relay" }],
      ["local-direct", { type: "local-candidate", candidateType: "host" }],
    ]);
    expect(await selectedPairIsRelay(connection(relaySelected))).toBe(true);
  });

  it("falls back to selected or nominated when the transport has no pair id", async () => {
    const selected = stats([
      ["pair", { type: "candidate-pair", selected: true, localCandidateId: "local" }],
      ["local", { type: "local-candidate", candidateType: "relay" }],
    ]);
    expect(await selectedPairIsRelay(connection(selected))).toBe(true);

    const nominated = stats([
      ["pair", { type: "candidate-pair", nominated: true, localCandidateId: "local" }],
      ["local", { type: "local-candidate", candidateType: "host" }],
    ]);
    expect(await selectedPairIsRelay(connection(nominated))).toBe(false);

    const idle = stats([
      ["pair", { type: "candidate-pair", localCandidateId: "local" }],
      ["local", { type: "local-candidate", candidateType: "relay" }],
    ]);
    expect(await selectedPairIsRelay(connection(idle))).toBe(false);
  });
});

describe("sharedPeerStats", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("gives readers of one connection the same report within the max age", async () => {
    vi.useFakeTimers();
    const getStats = vi.fn(async () => new Map() as unknown as RTCStatsReport);
    const pc = { getStats } as unknown as RTCPeerConnection;
    const first = await sharedPeerStats(pc);
    expect(await sharedPeerStats(pc)).toBe(first);
    expect(getStats).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(SHARED_PEER_STATS_MAX_AGE_MS);
    await sharedPeerStats(pc);
    expect(getStats).toHaveBeenCalledTimes(2);
  });

  it("reads again when the connection state changed since the cached report", async () => {
    vi.useFakeTimers();
    const getStats = vi.fn(async () => new Map() as unknown as RTCStatsReport);
    const pc = {
      getStats,
      iceConnectionState: "checking",
      connectionState: "connecting",
    } as unknown as RTCPeerConnection;
    await sharedPeerStats(pc);
    await sharedPeerStats(pc);
    expect(getStats).toHaveBeenCalledTimes(1);
    (pc as { iceConnectionState: string }).iceConnectionState = "connected";
    await sharedPeerStats(pc);
    expect(getStats).toHaveBeenCalledTimes(2);
  });

  it("drops the shared report on a link event, such as an ICE restart", async () => {
    const target = new EventTarget();
    const getStats = vi.fn(async () => new Map() as unknown as RTCStatsReport);
    const pc = Object.assign(target, {
      getStats,
      iceConnectionState: "connected",
      connectionState: "connected",
    }) as unknown as RTCPeerConnection;
    await sharedPeerStats(pc);
    await sharedPeerStats(pc);
    expect(getStats).toHaveBeenCalledTimes(1);
    target.dispatchEvent(new Event("icegatheringstatechange"));
    await sharedPeerStats(pc);
    expect(getStats).toHaveBeenCalledTimes(2);
  });

  it("reads again after a failed report", async () => {
    const getStats = vi
      .fn<() => Promise<RTCStatsReport>>()
      .mockRejectedValueOnce(new Error("closed"))
      .mockResolvedValue(new Map() as unknown as RTCStatsReport);
    const pc = { getStats } as unknown as RTCPeerConnection;
    await expect(sharedPeerStats(pc)).rejects.toThrow("closed");
    await sharedPeerStats(pc);
    expect(getStats).toHaveBeenCalledTimes(2);
  });
});
