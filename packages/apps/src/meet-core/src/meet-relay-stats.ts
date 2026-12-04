import { selectedPairIsRelay } from "@/lib/rtc/stats";
import { MEET_RELAY_TUNING } from "@/meet-core/src/meet-relay-plan";

/**
 * What the relay tree reads from the browser (#2562). Injected, so the
 * runtime's role changes can be tested with fakes.
 */
export type MeetRelayStats = {
  /** `availableOutgoingBitrate` of the selected candidate pair, or null when missing. */
  outgoingBitrate: (pc: RTCPeerConnection) => Promise<number | null>;
  pairRelayed: (pc: RTCPeerConnection) => Promise<boolean>;
  framesDecoded: (receiver: RTCRtpReceiver) => Promise<number>;
  frameHeight: (receiver: RTCRtpReceiver) => Promise<number | null>;
  /** `qualityLimitationReason` of the sender's outbound RTP, or null. */
  limitation: (sender: RTCRtpSender) => Promise<string | null>;
};

type Stat = RTCStats & Record<string, unknown>;

function firstOf(report: RTCStatsReport, type: string): Stat | null {
  let found: Stat | null = null;
  report.forEach((entry) => {
    if (!found && entry.type === type) found = entry as Stat;
  });
  return found;
}

async function selectedPair(pc: RTCPeerConnection): Promise<Stat | null> {
  const report = await pc.getStats();
  const transport = firstOf(report, "transport");
  const id = transport?.selectedCandidatePairId;
  if (typeof id === "string" && id) return (report.get(id) as Stat | undefined) ?? null;
  let nominated: Stat | null = null;
  report.forEach((entry) => {
    const pair = entry as Stat;
    if (!nominated && pair.type === "candidate-pair" && pair.nominated === true) nominated = pair;
  });
  return nominated;
}

export const browserRelayStats: MeetRelayStats = {
  outgoingBitrate: async (pc) => {
    const value = (await selectedPair(pc))?.availableOutgoingBitrate;
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
  },
  pairRelayed: (pc) => selectedPairIsRelay(pc),
  framesDecoded: async (receiver) => {
    const value = firstOf(await receiver.getStats(), "inbound-rtp")?.framesDecoded;
    return typeof value === "number" ? value : 0;
  },
  frameHeight: async (receiver) => {
    const value = firstOf(await receiver.getStats(), "inbound-rtp")?.frameHeight;
    return typeof value === "number" && value > 0 ? value : null;
  },
  limitation: async (sender) => {
    const value = firstOf(await sender.getStats(), "outbound-rtp")?.qualityLimitationReason;
    return typeof value === "string" ? value : null;
  },
};

/**
 * Development builds only, for the multi-browser e2e: makes this browser
 * eligible as a relay whatever its cores, pointer and user agent, and injects
 * an outgoing budget that fits two relays. Fake devices on CI runners often
 * report no `availableOutgoingBitrate`. It does not turn the tree on: only the
 * admin switch does, so the e2e can prove the switch keeps it off.
 */
export const MEET_RELAY_DEV_OVERRIDE_KEY = "wgw.dev.meetRelayTree";

export const MEET_RELAY_DEV_BUDGET_BPS = 10_000_000;

export function meetRelayDevOverride(): boolean {
  if (!import.meta.env.DEV) return false;
  try {
    return globalThis.localStorage?.getItem(MEET_RELAY_DEV_OVERRIDE_KEY) === "1";
  } catch {
    return false;
  }
}

/** A desktop with a fine pointer, a non-mobile user agent and at least 8 logical cores. */
export function deviceMayRelay(env: {
  cores: number | undefined;
  finePointer: boolean;
  userAgent: string;
}): boolean {
  if (!env.finePointer) return false;
  if (/Mobi|Android|iPhone|iPad|iPod/i.test(env.userAgent)) return false;
  return (env.cores ?? 0) >= MEET_RELAY_TUNING.minCores;
}

export function browserMayRelay(): boolean {
  if (meetRelayDevOverride()) return true;
  return deviceMayRelay({
    cores: globalThis.navigator?.hardwareConcurrency,
    finePointer: globalThis.matchMedia?.("(pointer: fine)").matches ?? false,
    userAgent: globalThis.navigator?.userAgent ?? "",
  });
}
