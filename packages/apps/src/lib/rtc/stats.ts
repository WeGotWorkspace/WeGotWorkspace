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

type SharedReport = { at: number; state: string; report: Promise<RTCStatsReport> };

const sharedReports = new WeakMap<RTCPeerConnection, SharedReport>();
const watched = new WeakSet<object>();

/** Events after which the selected pair may differ: a shared report from before is dropped. */
const LINK_EVENTS = [
  "iceconnectionstatechange",
  "connectionstatechange",
  "icegatheringstatechange",
  "signalingstatechange",
] as const;

function monotonicNow(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function linkState(pc: RTCPeerConnection): string {
  return `${pc.iceConnectionState}/${pc.connectionState}`;
}

/** Drop `pc`'s shared report on any ICE or connection change, and when the selected pair moves. */
function watchLink(pc: RTCPeerConnection): void {
  const drop = () => sharedReports.delete(pc);
  if (!watched.has(pc) && typeof pc.addEventListener === "function") {
    watched.add(pc);
    for (const type of LINK_EVENTS) pc.addEventListener(type, drop);
  }
  const ice = pc.sctp?.transport?.iceTransport ?? pc.getSenders?.()[0]?.transport?.iceTransport;
  if (ice && !watched.has(ice) && typeof ice.addEventListener === "function") {
    watched.add(ice);
    ice.addEventListener("selectedcandidatepairchange", drop);
  }
}

/**
 * `pc.getStats()`, shared by every reader of the same connection within
 * `maxAgeMs`. Building a full report costs main-thread time on a phone for
 * each call; readers that only need the same counters should not pay it twice.
 * A report never outlives an ICE restart, a state change or a new selected
 * pair, so a reader that runs on a link change still sees the current link.
 */
export function sharedPeerStats(
  pc: RTCPeerConnection,
  maxAgeMs = SHARED_PEER_STATS_MAX_AGE_MS,
): Promise<RTCStatsReport> {
  watchLink(pc);
  const now = monotonicNow();
  const state = linkState(pc);
  const cached = sharedReports.get(pc);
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
