import type { MeetDcView } from "@/lib/rtc/session/meet-data-channel";
import { MEET_RELAY_MAX_KIDS, type MeetRelayLimitation } from "@/lib/rtc/session/meet-relay-frames";

/**
 * Relay tree planner (#2562, spec `.agents/specs/2561-meet-relay-tree/`). Pure:
 * the sender's runtime feeds it what it knows and a clock reading, and gets
 * back which viewers relay, which children each relay serves, and who stays
 * direct. Every tuning value lives in `MEET_RELAY_TUNING`, so #2466 can
 * retune without touching logic.
 */
export const MEET_RELAY_TUNING = {
  /** The tree kicks in when more than this many viewers show the sender's camera (K). */
  kickInViewers: 4,
  /** Relays per sender (R), never more in this Epic. */
  maxRelays: 2,
  /** Children per relay (F). The wire frame refuses more. */
  maxChildren: MEET_RELAY_MAX_KIDS,
  /** `maxBitrate` of the uplift stream a relay gets from the sender. */
  upliftBps: 1_500_000,
  /** A child falls back after this long without a decoded relayed frame. */
  stallMs: 1000,
  /**
   * A child falls back when no relayed frame decoded this long after `relay-via`.
   * The clock runs only once the link to the relay is up, and starts again
   * when the relay's frames stream shows up (#2728): at call start both can
   * take seconds, and the child shows direct video meanwhile.
   */
  startTimeoutMs: 5000,
  /** A child falls back when no relayed frame decoded this long after `relay-via`, whatever restarted. */
  startMaxMs: 15_000,
  /** A child that fell back, and a relay that was dropped, stay out this long. */
  holdMs: 30_000,
  /** A relay reports its health this often. */
  healthIntervalMs: 2000,
  /** The sender drops a relay whose reports stay bad longer than this. */
  healthDropMs: 5000,
  /** The outgoing budget is the median over this window. */
  budgetWindowMs: 5000,
  /** The sender re-plans at least this often. */
  replanIntervalMs: 1000,
  /** A browser announces `relay-cap {ok: true}` only with at least this many logical cores. */
  minCores: 8,
} as const;

/** One remote that shows (or hid) the sender, as the sender sees it. */
export type RelayViewer = {
  id: string;
  /** Its last valid view hint for this sender. */
  view: MeetDcView;
  /** Its `relay-cap` to this sender: null when it never sent one. */
  cap: boolean | null;
  /** The sender's own link to it. */
  link: { connected: boolean; relayed: boolean };
  /** What its direct link costs today (its hint within today's ceiling), in bps. */
  directBps: number;
};

/** A relay's last health report, and since when its reports have been bad (null: good). */
export type RelayHealth = { lim: MeetRelayLimitation; enc: number; badSince: number | null };

export type RelayPlan = {
  /** Relay id → its children, in placement order. */
  relays: Map<string, string[]>;
  /** Shown viewers that stay on direct video, by id. */
  direct: string[];
  /** Relays dropped by this plan for bad health. The caller holds them out. */
  drops: string[];
};

export type RelayPlanInput = {
  now: number;
  cameraOn: boolean;
  sharing: boolean;
  viewers: readonly RelayViewer[];
  /** Median `availableOutgoingBitrate` over the window, or null while there is none. */
  budgetBps: number | null;
  health: ReadonlyMap<string, RelayHealth>;
  /** Dropped relays, until when they may not relay again. */
  relayHoldUntil: ReadonlyMap<string, number>;
  /** Children that fell back, until when they stay direct. */
  childHoldUntil: ReadonlyMap<string, number>;
  previous: RelayPlan | null;
  /**
   * What one relay link costs the sender, in bps. The RTP tree sends each
   * relay an uplift stream (`upliftBps`, the default); in frames mode a relay
   * gets the frame stream, so the caller passes its bitrate (#2634).
   */
  relayBps?: number;
  /**
   * Relays keep their own direct video next to what they forward (frames
   * mode, until a relay shows the frame stream in its own tile): their
   * direct cost counts too.
   */
  relaysKeepDirect?: boolean;
  /** Development builds' small e2e: kick in above this many viewers instead of K. */
  kickInViewers?: number;
  /**
   * Plan the share instead of the camera (#2639, frames mode only): a tree
   * while a share is live, over the viewers whose `view` for the presenter is
   * on (the share audience; while a share is live the tile shows it), with
   * the same K, R, F, eligibility, stickiness, holds and budget. The camera
   * plan still has no tree while a share is live.
   */
  share?: boolean;
};

export const EMPTY_RELAY_PLAN: RelayPlan = { relays: new Map(), direct: [], drops: [] };

/** A report is bad when the relay is CPU-limited or forwards to more children than planned. */
export function relayHealthBad(
  report: { lim: MeetRelayLimitation; enc: number },
  plannedChildren: number,
): boolean {
  return report.lim === "cpu" || report.enc > plannedChildren;
}

function byId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function held(until: ReadonlyMap<string, number>, id: string, now: number): boolean {
  return (until.get(id) ?? Number.NEGATIVE_INFINITY) > now;
}

/** Relays from the previous plan whose reports stayed bad too long. */
function healthDrops(input: RelayPlanInput): string[] {
  const drops: string[] = [];
  for (const id of input.previous?.relays.keys() ?? []) {
    const badSince = input.health.get(id)?.badSince ?? null;
    if (badSince !== null && input.now - badSince > MEET_RELAY_TUNING.healthDropMs) drops.push(id);
  }
  return drops.sort(byId);
}

/**
 * Sticky relays first, then the lowest id. On a tick that drops a relay only
 * the other current relays stay candidates: the spec moves the dropped
 * relay's children to them while they have room, else direct.
 */
function candidates(
  input: RelayPlanInput,
  shown: readonly RelayViewer[],
  drops: string[],
): string[] {
  const sticky = new Set(input.previous?.relays.keys() ?? []);
  const eligible = shown
    .filter(
      (viewer) =>
        viewer.cap === true &&
        viewer.link.connected &&
        !viewer.link.relayed &&
        !drops.includes(viewer.id) &&
        (drops.length === 0 || sticky.has(viewer.id)) &&
        !held(input.relayHoldUntil, viewer.id, input.now) &&
        !held(input.childHoldUntil, viewer.id, input.now) &&
        // A bad report rules a viewer out; a current relay keeps its place until the drop.
        (sticky.has(viewer.id) || (input.health.get(viewer.id)?.badSince ?? null) === null),
    )
    .map((viewer) => viewer.id);
  return eligible.sort((a, b) => Number(sticky.has(b)) - Number(sticky.has(a)) || byId(a, b));
}

/** Children kept with their previous relay first, then new ones on the emptiest relay. */
function placeChildren(
  relayIds: readonly string[],
  children: readonly string[],
  previous: RelayPlan | null,
): { relays: Map<string, string[]>; overflow: string[] } {
  const relays = new Map(relayIds.map((id) => [id, [] as string[]]));
  const before = new Map<string, string>();
  for (const [relay, kids] of previous?.relays ?? [])
    for (const kid of kids) before.set(kid, relay);
  const overflow: string[] = [];
  const fresh: string[] = [];
  for (const kid of children) {
    const kids = relays.get(before.get(kid) ?? "");
    if (kids && kids.length < MEET_RELAY_TUNING.maxChildren) kids.push(kid);
    else fresh.push(kid);
  }
  for (const kid of fresh) {
    let target: string[] | null = null;
    for (const id of relayIds) {
      const kids = relays.get(id) as string[];
      if (kids.length >= MEET_RELAY_TUNING.maxChildren) continue;
      if (!target || kids.length < target.length) target = kids;
    }
    if (target) target.push(kid);
    else overflow.push(kid);
  }
  return { relays, overflow };
}

/**
 * Plan the tree for this tick. No tree (empty `relays`) while the camera is
 * off, a share is live, K or fewer viewers show the camera, there is no
 * budget median yet, or not even one relay fits: a tree fits when it costs no
 * more than the budget, or less than sending everyone direct video. A share plan
 * (`share`) has a tree only while the share is live, by the same rules.
 */
export function planRelayTree(input: RelayPlanInput): RelayPlan {
  const drops = healthDrops(input);
  const shown = input.viewers.filter((viewer) => viewer.view.on);
  const allDirect = shown.map((viewer) => viewer.id).sort(byId);
  const budget = input.budgetBps;
  const kickIn = input.kickInViewers ?? MEET_RELAY_TUNING.kickInViewers;
  const live = input.share ? input.sharing : input.cameraOn && !input.sharing;
  const wanted = live && shown.length > kickIn;
  if (wanted && budget !== null) {
    const picks = candidates(input, shown, drops);
    // A viewer that never sent relay-cap (an older client) gets no relay frames: it stays direct.
    // So does one whose link to the sender is down: a peer that vanished without leaving.
    const capable = new Set(
      shown
        .filter((viewer) => viewer.cap !== null && viewer.link.connected)
        .map((viewer) => viewer.id),
    );
    const cost = new Map(shown.map((viewer) => [viewer.id, viewer.directBps]));
    // Without a tree every shown viewer gets direct video: that is what the
    // sender sends anyway. A tree that sends less than that only lowers the
    // uplink, so it is allowed even above the budget. The budget is one
    // link's estimate (`availableOutgoingBitrate` of a single connection), not
    // the whole uplink: on a phone with five viewers it read 1.2 Mbps while
    // the phone sent 2.9 Mbps of direct video.
    const allDirectBps = allDirect.reduce((sum, id) => sum + (cost.get(id) ?? 0), 0);
    for (let count = Math.min(MEET_RELAY_TUNING.maxRelays, picks.length); count >= 1; count -= 1) {
      const relayIds = picks.slice(0, count);
      const children = allDirect.filter(
        (id) =>
          capable.has(id) && !relayIds.includes(id) && !held(input.childHoldUntil, id, input.now),
      );
      const placed = placeChildren(relayIds, children, input.previous);
      for (const [id, kids] of placed.relays) if (kids.length === 0) placed.relays.delete(id);
      if (placed.relays.size === 0) continue;
      const served = new Set([...placed.relays.keys(), ...[...placed.relays.values()].flat()]);
      const direct = allDirect.filter((id) => !served.has(id));
      const paid = input.relaysKeepDirect ? [...direct, ...placed.relays.keys()] : direct;
      const directCost = paid.reduce((sum, id) => sum + (cost.get(id) ?? 0), 0);
      const relayBps = input.relayBps ?? MEET_RELAY_TUNING.upliftBps;
      const treeBps = placed.relays.size * relayBps + directCost;
      if (treeBps <= budget || treeBps < allDirectBps) {
        return { relays: placed.relays, direct, drops };
      }
    }
  }
  return { relays: new Map(), direct: allDirect, drops };
}
