import type { MeetDcView } from "@/lib/rtc/session/meet-data-channel";
import { MEET_RELAY_MAX_KIDS, type MeetRelayLimitation } from "@/lib/rtc/session/meet-relay-frames";
import { rungForView } from "@/meet-core/src/meet-video-hints";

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
  /** A child falls back when no relayed frame decoded this long after `relay-via`. */
  startTimeoutMs: 5000,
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
  /**
   * Hybrid (#2566): a child whose tile asks for at least this rung gets the
   * sender's uplift stream unchanged; smaller tiles are re-encoded.
   */
  forwardMinHeight: 540,
  /**
   * A child starts being forwarded only while the relay's measured upload
   * keeps this share free after it; one already forwarded stays until the
   * upload no longer covers it. Without this margin a wobbling measurement
   * switches children back and forth, and each switch risks a freeze.
   */
  forwardStartShare: 0.8,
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
  /** Its `relay-cap` says it can pass the stream on unchanged (#2566). Missing: it cannot. */
  forward?: boolean;
  /** Its measured upload from its `relay-cap`, in bps. Missing or null: not measured yet. */
  upBps?: number | null;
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
  /** Children whose relay passes the sender's stream on unchanged (#2566); the rest re-encode. */
  forwarded: Set<string>;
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
};

export const EMPTY_RELAY_PLAN: RelayPlan = {
  relays: new Map(),
  direct: [],
  drops: [],
  forwarded: new Set(),
};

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

/** The tile asks for the top rungs: a large tile, worth the sender's stream unchanged. */
export function viewWantsForward(view: MeetDcView): boolean {
  return view.on && rungForView(view).height >= MEET_RELAY_TUNING.forwardMinHeight;
}

/**
 * Sticky relays first, then the most measured upload, then the lowest id. On
 * a tick that drops a relay only the other current relays stay candidates:
 * the spec moves the dropped relay's children to them while they have room,
 * else direct.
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
  const upload = new Map(shown.map((viewer) => [viewer.id, viewer.upBps ?? -1]));
  return eligible.sort(
    (a, b) =>
      Number(sticky.has(b)) - Number(sticky.has(a)) ||
      (upload.get(b) as number) - (upload.get(a) as number) ||
      byId(a, b),
  );
}

/**
 * Re-encoded children cost their own hint; a relay whose measured upload no
 * longer covers that hands its last children to another relay with room in
 * count and upload. Without a measurement nothing moves (the #2562 rule).
 */
function rebalance(
  relays: Map<string, string[]>,
  byViewer: ReadonlyMap<string, RelayViewer>,
): void {
  const cost = (kids: readonly string[]) =>
    kids.reduce((sum, kid) => sum + (byViewer.get(kid)?.directBps ?? 0), 0);
  const upload = (relay: string) => byViewer.get(relay)?.upBps ?? null;
  for (const [relay, kids] of relays) {
    const budget = upload(relay);
    if (budget === null) continue;
    while (kids.length > 0 && cost(kids) > budget) {
      const kid = kids[kids.length - 1] as string;
      const kidCost = byViewer.get(kid)?.directBps ?? 0;
      const target = [...relays].find(([other, theirs]) => {
        const room = upload(other);
        return (
          other !== relay &&
          room !== null &&
          theirs.length < MEET_RELAY_TUNING.maxChildren &&
          cost(theirs) + kidCost <= room
        );
      });
      if (!target) break;
      kids.pop();
      target[1].push(kid);
    }
  }
}

/**
 * Hybrid (#2566): per relay that can forward and has a measured upload,
 * children with a large tile get the sender's stream unchanged (it costs the
 * uplift bitrate) while the relay's upload covers it. Children forwarded last
 * time go first and keep their place up to the full upload; a new one needs
 * the start margin free. The rest are re-encoded.
 */
function forwardedChildren(
  relays: ReadonlyMap<string, string[]>,
  byViewer: ReadonlyMap<string, RelayViewer>,
  previous: RelayPlan | null,
): Set<string> {
  const forwarded = new Set<string>();
  for (const [relay, kids] of relays) {
    const host = byViewer.get(relay);
    const budget = host?.upBps ?? null;
    if (!host?.forward || budget === null) continue;
    let spent = kids.reduce((sum, kid) => sum + (byViewer.get(kid)?.directBps ?? 0), 0);
    const wanted = kids.filter((kid) => {
      const view = byViewer.get(kid)?.view;
      return view ? viewWantsForward(view) : false;
    });
    const before = previous?.forwarded ?? new Set<string>();
    wanted.sort((a, b) => Number(before.has(b)) - Number(before.has(a)));
    for (const kid of wanted) {
      const extra = MEET_RELAY_TUNING.upliftBps - (byViewer.get(kid)?.directBps ?? 0);
      const room = before.has(kid) ? budget : budget * MEET_RELAY_TUNING.forwardStartShare;
      if (spent + extra > room) continue;
      spent += extra;
      forwarded.add(kid);
    }
  }
  return forwarded;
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
 * budget median yet, or not even one relay fits the budget.
 */
export function planRelayTree(input: RelayPlanInput): RelayPlan {
  const drops = healthDrops(input);
  const shown = input.viewers.filter((viewer) => viewer.view.on);
  const allDirect = shown.map((viewer) => viewer.id).sort(byId);
  const budget = input.budgetBps;
  const wanted = input.cameraOn && !input.sharing && shown.length > MEET_RELAY_TUNING.kickInViewers;
  if (wanted && budget !== null) {
    const picks = candidates(input, shown, drops);
    // A viewer that never sent relay-cap (an older client) gets no relay frames: it stays direct.
    const capable = new Set(
      shown.filter((viewer) => viewer.cap !== null).map((viewer) => viewer.id),
    );
    const cost = new Map(shown.map((viewer) => [viewer.id, viewer.directBps]));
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
      const directCost = direct.reduce((sum, id) => sum + (cost.get(id) ?? 0), 0);
      if (placed.relays.size * MEET_RELAY_TUNING.upliftBps + directCost <= budget) {
        const byViewer = new Map(shown.map((viewer) => [viewer.id, viewer]));
        rebalance(placed.relays, byViewer);
        // A relay that lost every child pays no uplift and is not a relay any more.
        const emptied: string[] = [];
        for (const [id, kids] of placed.relays) {
          if (kids.length > 0) continue;
          placed.relays.delete(id);
          emptied.push(id);
        }
        const forwarded = forwardedChildren(placed.relays, byViewer, input.previous);
        return {
          relays: placed.relays,
          direct: [...direct, ...emptied].sort(byId),
          drops,
          forwarded,
        };
      }
    }
  }
  return { relays: new Map(), direct: allDirect, drops, forwarded: new Set() };
}
