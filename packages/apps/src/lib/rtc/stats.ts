type CandidatePairStats = RTCStats & {
  selected?: boolean;
  nominated?: boolean;
  localCandidateId?: string;
};

type TransportStats = RTCStats & {
  selectedCandidatePairId?: string;
};

/**
 * How old a shared `getStats` report may be. One relay-tree tick reads the
 * bitrate, the relayed pair and the bytes sent of each link; with this they
 * share one report per link instead of each building its own. Below the
 * tree's 1 s tick, so a tick never reuses the previous tick's report.
 */
export const SHARED_PEER_STATS_MAX_AGE_MS = 500;

type SharedReport = {
  at: number;
  /** Connection state the report was built under; a change makes it stale. */
  state: string;
  report: Promise<RTCStatsReport>;
};

const sharedReports = new WeakMap<RTCPeerConnection, SharedReport>();

function connectionStateKey(pc: RTCPeerConnection): string {
  return `${pc.iceConnectionState}|${pc.connectionState}`;
}

function monotonicNow(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

/**
 * `pc.getStats()`, shared by every reader of the same connection within
 * `maxAgeMs`. Building a full report costs main-thread time on a phone for
 * each call; readers that only need the same counters should not pay it twice.
 * A report is not reused across an ICE or connection state change, so a read
 * right after an ICE restart sees the new pair.
 */
export function sharedPeerStats(
  pc: RTCPeerConnection,
  maxAgeMs = SHARED_PEER_STATS_MAX_AGE_MS,
): Promise<RTCStatsReport> {
  const now = monotonicNow();
  const cached = sharedReports.get(pc);
  const state = connectionStateKey(pc);
  if (cached && cached.state === state && now - cached.at < maxAgeMs) return cached.report;
  const report = pc.getStats();
  const entry = { at: now, state, report };
  sharedReports.set(pc, entry);
  report.catch(() => {
    if (sharedReports.get(pc) === entry) sharedReports.delete(pc);
  });
  return report;
}

/**
 * `getStats` selected pair is a relay. Re-run after every ICE restart.
 *
 * Chrome omits `pair.selected` and can mark more than one pair `nominated`.
 * `transport.selectedCandidatePairId` is the pair actually in use.
 */
export async function selectedPairIsRelay(pc: RTCPeerConnection): Promise<boolean> {
  const stats = await sharedPeerStats(pc);
  const selectedId = selectedCandidatePairId(stats);
  if (selectedId) {
    const pair = stats.get(selectedId);
    if (!pair || pair.type !== "candidate-pair") return false;
    return pairUsesRelay(stats, pair as CandidatePairStats);
  }
  let relay = false;
  stats.forEach((report) => {
    if (report.type !== "candidate-pair") return;
    const pair = report as CandidatePairStats;
    if (!pair.selected && !pair.nominated) return;
    if (pairUsesRelay(stats, pair)) relay = true;
  });
  return relay;
}

function selectedCandidatePairId(stats: RTCStatsReport): string | null {
  let selectedId: string | null = null;
  stats.forEach((report) => {
    if (selectedId || report.type !== "transport") return;
    const id = (report as TransportStats).selectedCandidatePairId;
    if (typeof id === "string" && id.length > 0) selectedId = id;
  });
  return selectedId;
}

function pairUsesRelay(stats: RTCStatsReport, pair: CandidatePairStats): boolean {
  const local = pair.localCandidateId ? stats.get(pair.localCandidateId) : undefined;
  const kind = local && "candidateType" in local ? String(local.candidateType) : "";
  return kind === "relay";
}
