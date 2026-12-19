import type { MeetDcView } from "@/lib/rtc/session/meet-data-channel";
import { MEET_RELAY_MAX_KIDS, type MeetRelayLimitation } from "@/lib/rtc/session/meet-relay-frames";
import { fitSendBudget, sendBudgetCost, type SendBudgetTier } from "@/lib/rtc/session/send-budget";
import { SMALL_LINK_BPS } from "@/meet-core/src/meet-video-hints";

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
  /**
   * A weak device's links start their estimates low and grow them as they
   * send (#2961). For this long after the first sample its send budget steps
   * viewers down to the small rung, never off: a viewer sees the speaker from
   * the start, and the budget grows from there.
   */
  budgetWarmUpMs: 30_000,
  /** The sender re-plans at least this often. */
  replanIntervalMs: 1000,
  /** A browser announces `relay-cap {ok: true}` only with at least this many logical cores. */
  minCores: 8,
  /**
   * A relay rung better than the last plan's (#2936) is taken only while the
   * tree costs at most this share of the budget.
   */
  rungUpHeadroom: 0.9,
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
  /**
   * What one relay link was priced at (one of `relayRungs`, #2936): the
   * sender sends its relays that rung. Absent without a tree.
   */
  relayBps?: number;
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
   * Lower rungs a relay link may be priced at when the top one does not fit
   * (#2936), best first, each in bps. The first entry stands in for
   * `relayBps`. A frames sender passes its main rung and the steps below it.
   */
  relayRungs?: readonly number[];
  /**
   * The direct send budget (#2839) can step a direct link down to this (the
   * small rung). When set, a tree that does not fit at full direct cost is
   * tried again with every paid direct link at this floor, on each relay rung;
   * and when still none fits, the cheapest tree is taken when it costs less
   * than every shown viewer at the floor directly.
   */
  directFloorBps?: number;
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
 * budget median yet, or not even one relay fits the budget. A share plan
 * (`share`) has a tree only while the share is live, by the same rules.
 *
 * With `directFloorBps` (#2839, #2936) a weak uplink still gets a tree: a
 * tree is tried with direct links at the floor and on lower relay rungs, and
 * at last the cheapest tree is taken when it sends less than all-direct.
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
    const floor = input.directFloorBps;
    const rungs = input.relayRungs?.length
      ? input.relayRungs
      : [input.relayBps ?? MEET_RELAY_TUNING.upliftBps];
    const trees: Array<{ relays: Map<string, string[]>; direct: string[]; paid: string[] }> = [];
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
      trees.push({ relays: placed.relays, direct, paid });
    }
    const directCost = (ids: readonly string[], atFloor: boolean): number =>
      ids.reduce((sum, id) => {
        const bps = cost.get(id) ?? 0;
        return sum + (atFloor && floor !== undefined ? Math.min(bps, floor) : bps);
      }, 0);
    const price = (tree: (typeof trees)[number], rung: number, atFloor: boolean): number =>
      tree.relays.size * rung + directCost(tree.paid, atFloor);
    const take = (tree: (typeof trees)[number], rung: number): RelayPlan => ({
      relays: tree.relays,
      direct: tree.direct,
      drops,
      relayBps: rung,
    });
    // Back up to a better rung than the last plan's only with headroom, so a wobbling budget
    // does not reconfigure the encoder every second.
    const before = input.previous?.relays.size ? input.previous.relayBps : undefined;
    const fits = (tree: (typeof trees)[number], rung: number, atFloor: boolean): boolean =>
      price(tree, rung, atFloor) <=
      (before !== undefined && rung > before ? budget * MEET_RELAY_TUNING.rungUpHeadroom : budget);
    // Today's rule first: the top rung with every paid direct link in full.
    const top = rungs[0] as number;
    for (const tree of trees) if (fits(tree, top, false)) return take(tree, top);
    if (floor !== undefined) {
      // The direct send budget steps direct links down: the best rung first, then most relays.
      for (const rung of rungs)
        for (const tree of trees) if (fits(tree, rung, true)) return take(tree, rung);
      // Over budget either way: the cheapest tree still sends less than all-direct at the floor.
      const bottom = rungs[rungs.length - 1] as number;
      let best: (typeof trees)[number] | null = null;
      for (const tree of trees) {
        if (!best || price(tree, bottom, true) < price(best, bottom, true)) best = tree;
      }
      if (best && price(best, bottom, true) < directCost(allDirect, true)) {
        return take(best, bottom);
      }
    }
  }
  return { relays: new Map(), direct: allDirect, drops };
}

/** The direct send budget's floor (#2839): the bottom hint rung. */
export const DIRECT_FLOOR_BPS = SMALL_LINK_BPS;

/**
 * The direct send budget for a plan (#2839): what is left of the budget after
 * the relay links goes to direct video, the featured (pinned) tiles first.
 * Every other direct link steps down to the small rung, or off when even that
 * does not fit. Children that took relayed frames (`paused`) cost nothing;
 * planned children still on direct video go last but keep the small rung, as
 * they move to the relay soon (or fall back within the start timeout).
 * On RTP a relay's link carries the uplift, priced with the relays; in
 * frames mode the relay keeps its direct video, and that link is capped too.
 * A null budget caps nothing.
 */
export function fitPlanBudget(input: {
  viewers: readonly RelayViewer[];
  plan: RelayPlan;
  framesMode: boolean;
  budgetBps: number | null;
  paused: ReadonlyMap<string, unknown> | ReadonlySet<string>;
  /** What one relay link costs; the RTP uplift when absent. */
  relayBps?: number;
  previous?: ReadonlyMap<string, SendBudgetTier>;
  /** The budget still warms up (#2961): every link keeps at least the small rung. */
  warmingUp?: boolean;
}): { tiers: Map<string, SendBudgetTier>; sendBps: number } {
  const { plan, framesMode } = input;
  const children = new Set([...plan.relays.values()].flat());
  const links = input.viewers
    .filter(
      (viewer) =>
        viewer.view.on &&
        !input.paused.has(viewer.id) &&
        (framesMode || !plan.relays.has(viewer.id)),
    )
    .map((viewer) => ({
      id: viewer.id,
      wantBps: viewer.directBps,
      // A planned child goes last even when it pins this sender: relayed frames come soon.
      rank: children.has(viewer.id) ? -1 : viewer.view.on && viewer.view.feat ? 1 : 0,
      // Until its relayed frames show, its direct video is all it has; and no
      // viewer goes off while the budget warms up.
      keepSmall: children.has(viewer.id) || (input.warmingUp ?? false),
    }));
  const relayBps = plan.relays.size * (input.relayBps ?? MEET_RELAY_TUNING.upliftBps);
  const left = input.budgetBps === null ? null : Math.max(0, input.budgetBps - relayBps);
  const tiers = fitSendBudget(links, left, DIRECT_FLOOR_BPS, input.previous);
  return { tiers, sendBps: relayBps + sendBudgetCost(links, tiers, DIRECT_FLOOR_BPS) };
}
