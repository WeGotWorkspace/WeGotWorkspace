import { selectedPairIsRelay, sharedPeerStats } from "@/lib/rtc/stats";
import { MEET_RELAY_TUNING } from "@/meet-core/src/meet-relay-plan";

/**
 * What the relay tree reads from the browser (#2562). Injected, so the
 * runtime's role changes can be tested with fakes.
 */
export type MeetRelayStats = {
  /** `availableOutgoingBitrate` of the selected candidate pair, or null when missing. */
  outgoingBitrate: (pc: RTCPeerConnection) => Promise<number | null>;
  /**
   * Bytes sent so far on `pc` (outbound RTP plus data channels), or null.
   * The budget's fallback where the browser has no `availableOutgoingBitrate`
   * (Firefox): what this tab already sends is a lower bound on its uplink.
   */
  bytesSent: (pc: RTCPeerConnection) => Promise<number | null>;
  pairRelayed: (pc: RTCPeerConnection) => Promise<boolean>;
  framesDecoded: (receiver: RTCRtpReceiver) => Promise<number>;
  frameHeight: (receiver: RTCRtpReceiver) => Promise<number | null>;
  /** `qualityLimitationReason` of the sender's outbound RTP, or null. */
  limitation: (sender: RTCRtpSender) => Promise<string | null>;
  /**
   * The microphone's `media-source` totals on `pc` (`totalAudioEnergy`,
   * `totalSamplesDuration`), or null. The relay priority's speaking check (#2816).
   */
  micEnergy?: (pc: RTCPeerConnection) => Promise<{ energy: number; duration: number } | null>;
  /**
   * Bytes sent so far by the audio outbound RTP on `pc`, with the report's own
   * timestamp (a shared report can be older than the tick), or null: a weak
   * device's audio reserve.
   */
  audioSent?: (pc: RTCPeerConnection) => Promise<{ bytes: number; at: number } | null>;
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
  const report = await sharedPeerStats(pc);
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
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
    const cap = meetRelayDevLinkEstimateCapBps();
    return cap === null ? value : Math.min(value, cap);
  },
  bytesSent: async (pc) => {
    let total = 0;
    let found = false;
    (await sharedPeerStats(pc)).forEach((entry) => {
      const stat = entry as Stat;
      if (stat.type !== "outbound-rtp" && stat.type !== "data-channel") return;
      if (typeof stat.bytesSent !== "number") return;
      total += stat.bytesSent;
      found = true;
    });
    return found ? total : null;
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
  micEnergy: async (pc) => {
    let found: { energy: number; duration: number } | null = null;
    (await sharedPeerStats(pc)).forEach((entry) => {
      const stat = entry as Stat;
      if (found || stat.type !== "media-source" || stat.kind !== "audio") return;
      const energy = stat.totalAudioEnergy;
      const duration = stat.totalSamplesDuration;
      if (typeof energy === "number" && typeof duration === "number") found = { energy, duration };
    });
    return found;
  },
  audioSent: async (pc) => {
    let bytes = 0;
    let at: number | null = null;
    (await sharedPeerStats(pc)).forEach((entry) => {
      const stat = entry as Stat;
      if (stat.type !== "outbound-rtp" || stat.kind !== "audio") return;
      if (typeof stat.bytesSent !== "number" || typeof stat.timestamp !== "number") return;
      bytes += stat.bytesSent;
      at = stat.timestamp;
    });
    return at === null ? null : { bytes, at };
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

/**
 * Development builds only, for a small e2e (one speaker, one relay, one
 * child): the tree kicks in above this many viewers instead of
 * `MEET_RELAY_TUNING.kickInViewers`. Unset in every other build.
 */
export const MEET_RELAY_DEV_KICK_IN_KEY = "wgw.dev.meetRelayKickIn";

/**
 * Development builds only, for the weak-uplink e2e (#2936): this tab's
 * outgoing budget in bps, as if its uplink measured that, whatever the
 * browser estimates. Unset in every other build.
 */
export const MEET_RELAY_DEV_BUDGET_KEY = "wgw.dev.meetRelayBudgetBps";

/**
 * Development builds only, for the weak-uplink e2e (#2961): each link's
 * `availableOutgoingBitrate` is read as at most this many bps, as a phone's
 * links estimate one link's worth of its uplink. Unlike the fixed budget,
 * the tab still sums and medians its links' estimates. Unset in every other build.
 */
export const MEET_RELAY_DEV_LINK_ESTIMATE_KEY = "wgw.dev.meetLinkEstimateCapBps";

function meetRelayDevBps(key: string): number | null {
  if (!import.meta.env.DEV) return null;
  try {
    const raw = globalThis.localStorage?.getItem(key)?.trim();
    if (!raw) return null;
    const value = Number(raw);
    return Number.isInteger(value) && value > 0 && value <= MEET_RELAY_DEV_BUDGET_BPS
      ? value
      : null;
  } catch {
    return null;
  }
}

export function meetRelayDevBudgetBps(): number | null {
  return meetRelayDevBps(MEET_RELAY_DEV_BUDGET_KEY);
}

export function meetRelayDevLinkEstimateCapBps(): number | null {
  return meetRelayDevBps(MEET_RELAY_DEV_LINK_ESTIMATE_KEY);
}

export function meetRelayDevKickIn(): number | null {
  if (!import.meta.env.DEV) return null;
  try {
    const raw = globalThis.localStorage?.getItem(MEET_RELAY_DEV_KICK_IN_KEY)?.trim();
    // Unset or empty keeps the production kick-in: `Number("")` is 0 (#2833).
    if (!raw) return null;
    const value = Number(raw);
    return Number.isInteger(value) && value >= 0 && value < MEET_RELAY_TUNING.kickInViewers
      ? value
      : null;
  } catch {
    return null;
  }
}

export function meetRelayDevOverride(): boolean {
  if (!import.meta.env.DEV) return false;
  try {
    return globalThis.localStorage?.getItem(MEET_RELAY_DEV_OVERRIDE_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * A phone or coarse-pointer device (#2816): it never relays and asks for
 * relays first. `finePointer: null` leaves the pointer out: only the user
 * agent counts.
 */
export function deviceWeak(env: { finePointer: boolean | null; userAgent: string }): boolean {
  if (/Mobi|Android|iPhone|iPad|iPod/i.test(env.userAgent)) return true;
  return env.finePointer === false;
}

/** A desktop with a fine pointer, a non-mobile user agent and at least 8 logical cores. */
export function deviceMayRelay(env: {
  cores: number | undefined;
  finePointer: boolean;
  userAgent: string;
}): boolean {
  if (deviceWeak(env)) return false;
  return (env.cores ?? 0) >= MEET_RELAY_TUNING.minCores;
}

/**
 * A phone or coarse-pointer device (#2816). With the development override
 * only a mobile user agent counts: test runners may report no fine pointer.
 */
export function browserWeakDevice(): boolean {
  const userAgent = globalThis.navigator?.userAgent ?? "";
  if (meetRelayDevOverride()) return deviceWeak({ finePointer: null, userAgent });
  const finePointer = globalThis.matchMedia?.("(pointer: fine)").matches ?? false;
  return deviceWeak({ finePointer, userAgent });
}

export function browserMayRelay(): boolean {
  if (meetRelayDevOverride()) return true;
  return deviceMayRelay({
    cores: globalThis.navigator?.hardwareConcurrency,
    finePointer: globalThis.matchMedia?.("(pointer: fine)").matches ?? false,
    userAgent: globalThis.navigator?.userAgent ?? "",
  });
}
