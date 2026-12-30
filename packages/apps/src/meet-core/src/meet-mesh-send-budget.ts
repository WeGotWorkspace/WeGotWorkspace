import type { MeetDcView } from "@/lib/rtc/session/meet-data-channel";
import {
  fitSendBudgetSteps,
  sendBudgetCost,
  type SendBudgetLink,
  type SendBudgetTier,
} from "@/lib/rtc/session/send-budget";
import { VIDEO_PROFILE_SPECS, type VideoProfile } from "@/lib/rtc/video-profile";
import { MeetAudioSendMeter, videoBudgetBps } from "@/meet-core/src/meet-relay-audio";
import { linkConnected } from "@/meet-core/src/meet-relay-host";
import type { MeetRelayStats } from "@/meet-core/src/meet-relay-stats";
import type { MeetSendTree, StoredViewHint } from "@/meet-core/src/meet-send-encoding";
import {
  MeetEncodeGovernor,
  type EncodeCap,
  type EncodeGovernorState,
  type EncodeLink,
} from "@/meet-core/src/meet-encode-governor";
import { HINT_RUNGS, SMALL_LINK_BPS, viewBitrateBps } from "@/meet-core/src/meet-video-hints";

/**
 * The plain mesh's send budget: without the relay tree (release builds)
 * nothing else holds a sender's total upload, and every link only follows the
 * browser's estimate for that link. With many viewers seeing the sender
 * large, the links together ask for more than the uplink carries (11 viewers
 * at the 540 rung: about 5.5 Mbps up).
 *
 * The budget is the sum of every link's `availableOutgoingBitrate` (one
 * link's estimate is not the uplink), its median over a window, less a
 * margin: on a shared uplink the links' estimates together read above it.
 * Audio comes off first and is never touched. The video links share the rest
 * through `fitSendBudget`: featured (pinned or speaker) views first, then the
 * larger views; a link that does not fit in full steps down the hint rungs
 * (resolution and frame rate) before the small rung, and goes off only when
 * even the small rung does not fit.
 */
export const MESH_SEND_BUDGET_TUNING = {
  sampleMs: 1000,
  /** The median of the summed estimates over this window. */
  windowMs: 5000,
  /** Share of the summed estimates held to: they read 10-30% above a shaped uplink. */
  margin: 0.85,
} as const;

export type MeetMeshSendBudgetHost = {
  clock: {
    now: () => number;
    setInterval: (fn: () => void, ms: number) => unknown;
    clearInterval: (id: unknown) => void;
  };
  stats: Pick<MeetRelayStats, "outgoingBitrate" | "audioSent">;
  /** Every remote person's connection. */
  links: () => ReadonlyArray<{ id: string; pc: RTCPeerConnection | null }>;
  hints: () => ReadonlyMap<string, StoredViewHint>;
  /** The ceiling a link with this view is sent within (peer count, admin, low data). */
  ceiling: (view: MeetDcView | null) => VideoProfile;
  cameraOn: () => boolean;
  /** A screen share is live: it goes to every viewer, camera on or off. */
  sharing: () => boolean;
  micOn: () => boolean;
  /** A fixed budget (development builds' e2e), or null. */
  fixedBudgetBps: () => number | null;
  refreshEncodings: () => void;
  /**
   * Every link whose camera encoding is active, with its encoder sample, for
   * the encode governor (#3023). Absent: no governor.
   */
  encodeLinks?: () => Promise<EncodeLink[]>;
};

/** The hint rungs above the small rung, best first, in bps. */
const STEP_RUNGS_BPS = HINT_RUNGS.map((rung) => rung.maxBitrate)
  .filter((bps) => bps > SMALL_LINK_BPS)
  .sort((a, b) => b - a);

/** What a hinted camera link costs at most under the encode cap: the cap's rung, in bps. */
function encodeCapBps(cap: EncodeCap | null): number {
  if (!cap) return Infinity;
  const rung = HINT_RUNGS.filter((step) => step.height <= cap.height).at(-1);
  return rung?.maxBitrate ?? SMALL_LINK_BPS;
}

/**
 * The budget's links: every connected link that is shown this sender's camera,
 * or its live share. A share ignores the view's size and costs the profile's
 * bitrate (as `relayDirectBps` prices it); only a view that is off costs nothing.
 * A hinted camera link costs no more than the encode cap's rung (#3023).
 */
export function meshBudgetLinks(
  links: ReadonlyArray<{ id: string; pc: RTCPeerConnection | null }>,
  hints: ReadonlyMap<string, StoredViewHint>,
  ceiling: (view: MeetDcView | null) => VideoProfile,
  sharing = false,
  cap: EncodeCap | null = null,
): SendBudgetLink[] {
  const out: SendBudgetLink[] = [];
  for (const { id, pc } of links) {
    if (!linkConnected(pc)) continue;
    const stored = hints.get(id);
    const view = stored && stored.pc === pc ? stored.view : null;
    if (view && !view.on) continue;
    const profile = ceiling(view);
    const wantBps = sharing
      ? (VIDEO_PROFILE_SPECS[profile].maxBitrate ?? 0)
      : view
        ? Math.min(viewBitrateBps(view, profile), encodeCapBps(cap))
        : viewBitrateBps(view, profile);
    if (wantBps <= 0) continue;
    out.push({
      id,
      wantBps,
      // Featured first; among the rest the larger want goes first (`fitSendBudget`).
      rank: view?.on && view.feat ? 1 : 0,
      stepsBps: STEP_RUNGS_BPS.filter((bps) => bps < wantBps),
    });
  }
  return out;
}

/** The median of `values`, or null for none. */
function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

export type MeetMeshSendBudgetState = {
  /** The video budget the last fit held to, or null (nothing capped). */
  budgetBps: number | null;
  /** What the last fit planned for video, in bps. */
  plannedBps: number;
  /** The audio reserve taken off first, in bps. */
  audioBps: number;
  /** Links not in full: "small", "off", or the rung they were stepped to (bps). */
  caps: Record<string, "small" | "off" | number>;
  /** The encode governor (#3023): its level (-1 none) and last judgement. */
  encode: EncodeGovernorState;
};

export class MeetMeshSendBudget {
  private timer: unknown = null;
  private samples: Array<{ at: number; bps: number }> = [];
  private since: number | null = null;
  private tiers = new Map<string, SendBudgetTier>();
  private steps = new Map<string, number>();
  private sig = "[]";
  private sampling = false;
  private readonly audio = new MeetAudioSendMeter();
  private last = { budgetBps: null as number | null, plannedBps: 0, audioBps: 0 };
  private readonly governor = new MeetEncodeGovernor();

  constructor(private readonly host: MeetMeshSendBudgetHost) {}

  start(): void {
    this.stop();
    this.timer = this.host.clock.setInterval(() => {
      void this.tick();
    }, MESH_SEND_BUDGET_TUNING.sampleMs);
  }

  stop(): void {
    if (this.timer !== null) this.host.clock.clearInterval(this.timer);
    this.timer = null;
    this.samples = [];
    this.since = null;
    this.tiers = new Map();
    this.steps = new Map();
    this.sig = "[]";
    this.governor.reset();
  }

  /** The per-link caps `applyMeetSendEncodings` applies. */
  sendTree(): MeetSendTree {
    const capped = new Map<string, "small" | "off">();
    for (const [id, tier] of this.tiers) {
      if (tier !== "full" && !this.steps.has(id)) capped.set(id, tier);
    }
    return {
      paused: new Set(),
      uplift: new Map(),
      capped,
      steps: new Map(this.steps),
      encodeCap: this.governor.cap(),
    };
  }

  state(): MeetMeshSendBudgetState {
    const caps: MeetMeshSendBudgetState["caps"] = {};
    for (const [id, tier] of this.tiers) {
      if (tier !== "full") caps[id] = this.steps.get(id) ?? tier;
    }
    return { ...this.last, caps, encode: this.governor.state() };
  }

  /** One sample, then a fit. */
  async tick(): Promise<void> {
    if (this.sampling) return;
    this.sampling = true;
    try {
      // The encoder first: on a page too busy to keep up, the uplink sample below
      // can take seconds, and the encode cap is what frees the page.
      const capChanged = await this.govern();
      await this.sample();
      this.fit(capChanged);
    } catch {
      // One bad sample skips this fit; the next tick tries again.
    } finally {
      this.sampling = false;
    }
  }

  private async sample(): Promise<void> {
    const now = this.host.clock.now();
    const connected = this.host
      .links()
      .map((link) => link.pc)
      .filter((pc): pc is RTCPeerConnection => linkConnected(pc));
    await this.audio.sample(
      connected,
      this.host.micOn(),
      this.host.stats.audioSent ?? (async () => null),
    );
    if (this.host.fixedBudgetBps() !== null) return;
    let sum = 0;
    let missing = connected.length === 0;
    for (const pc of connected) {
      let bps: number | null;
      try {
        bps = await this.host.stats.outgoingBitrate(pc);
      } catch {
        bps = null;
      }
      // A link without an estimate (Firefox, a link just up): no sum this time.
      if (bps === null) missing = true;
      else sum += bps;
    }
    this.samples = this.samples.filter(
      (sample) => now - sample.at <= MESH_SEND_BUDGET_TUNING.windowMs,
    );
    if (!missing) {
      this.samples.push({ at: now, bps: sum });
      if (this.since === null) this.since = now;
    }
    // One tick without a sum keeps the window; it starts over only once it is empty.
    if (this.samples.length === 0) this.since = null;
  }

  /** One encode sample; true when the encode cap changed. */
  private async govern(): Promise<boolean> {
    if (!this.host.encodeLinks || !this.host.cameraOn()) {
      // No camera: nothing to judge, and the camera starts over uncapped.
      const had = this.governor.cap() !== null;
      this.governor.reset();
      return had;
    }
    const start = this.host.clock.now();
    const links = await this.host.encodeLinks();
    const now = this.host.clock.now();
    return this.governor.observe(now, links, now - start);
  }

  /** The uplink budget, or null until samples cover a whole window. */
  private budgetBps(): number | null {
    const fixed = this.host.fixedBudgetBps();
    if (fixed !== null) return fixed;
    const now = this.host.clock.now();
    if (this.since === null || now - this.since < MESH_SEND_BUDGET_TUNING.windowMs) return null;
    const sum = median(this.samples.map((sample) => sample.bps));
    return sum === null ? null : sum * MESH_SEND_BUDGET_TUNING.margin;
  }

  private fit(capChanged = false): void {
    const sharing = this.host.sharing();
    const links =
      sharing || this.host.cameraOn()
        ? meshBudgetLinks(
            this.host.links(),
            this.host.hints(),
            this.host.ceiling,
            sharing,
            this.governor.cap(),
          )
        : [];
    const audioBps = this.audio.reserveBps();
    const budgetBps = videoBudgetBps(this.budgetBps(), audioBps);
    const fit = fitSendBudgetSteps(links, budgetBps, SMALL_LINK_BPS, this.tiers, this.steps);
    this.tiers = fit.tiers;
    this.steps = fit.steps;
    this.last = {
      budgetBps,
      plannedBps: sendBudgetCost(links, fit.tiers, SMALL_LINK_BPS, fit.steps),
      audioBps,
    };
    const sig = JSON.stringify(Object.entries(this.state().caps).sort());
    if (sig === this.sig && !capChanged) return;
    this.sig = sig;
    this.host.refreshEncodings();
  }
}
