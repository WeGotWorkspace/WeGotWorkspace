/**
 * Direct send budget (#2839): a sender's direct video to all its viewers
 * together never goes above its measured uplink budget. When the links do not
 * all fit, the most important few keep what they asked for ("full"), the rest
 * get the small rung ("small"), and when even that does not fit, the least
 * important get no video ("off"). The most important link, and a link with
 * `keepSmall`, always keep at least the small rung.
 *
 * A link may name rungs between what it wants and the small rung
 * (`stepsBps`): one that cannot go back to full then takes the best of those
 * that fits, so a budget a little short of a full link steps it down instead
 * of dropping it to the small rung (the plain mesh, #2969).
 *
 * Pure: the caller says what each link wants and how important it is.
 */

export const SEND_BUDGET_TUNING = {
  /**
   * A link that was not full on the last fit moves up only while the total
   * stays under this share of the budget, so a budget that wobbles around one
   * link's cost does not flip that link every second.
   */
  upgradeHeadroom: 0.9,
} as const;

export type SendBudgetLink = {
  id: string;
  /** What this link sends without a cap (its hint within today's ceiling), in bps. */
  wantBps: number;
  /** Higher goes first: a featured (pinned) tile above a grid tile. */
  rank: number;
  /**
   * Never off, even over budget: a link on its way to relayed video keeps
   * the small rung until the relay's frames show (make before break).
   */
  keepSmall?: boolean;
  /**
   * Rungs between `wantBps` and the small rung, in bps, best first. A link
   * that does not fit in full takes the best of them that fits.
   */
  stepsBps?: readonly number[];
};

/** Tiers, and for links stepped to a rung between full and small, that rung in bps. */
export type SendBudgetFit = {
  tiers: Map<string, SendBudgetTier>;
  /** Stepped links: tier "small" in `tiers`, sent at this many bps. */
  steps: Map<string, number>;
};

export type SendBudgetTier = "full" | "small" | "off";

function costOf(link: SendBudgetLink, tier: SendBudgetTier, smallBps: number): number {
  if (tier === "off") return 0;
  return tier === "full" ? link.wantBps : Math.min(link.wantBps, smallBps);
}

/**
 * The tier of every link. All "full" while the wants fit (or there is no
 * budget). Otherwise: by rank, then links that were full before, then the
 * largest want, then id. Every link in that order gets the small rung while
 * it fits; then the same order moves up to full until the first one that
 * does not fit.
 */
export function fitSendBudget(
  links: readonly SendBudgetLink[],
  budgetBps: number | null,
  smallBps: number,
  previous: ReadonlyMap<string, SendBudgetTier> = new Map(),
): Map<string, SendBudgetTier> {
  return fitSendBudgetSteps(links, budgetBps, smallBps, previous).tiers;
}

/**
 * `fitSendBudget` with the rungs links name in `stepsBps`. A stepped link
 * moves up a rung only within the headroom, like a link moving up to full.
 * `previousSteps`: the last fit's steps.
 */
export function fitSendBudgetSteps(
  links: readonly SendBudgetLink[],
  budgetBps: number | null,
  smallBps: number,
  previous: ReadonlyMap<string, SendBudgetTier> = new Map(),
  previousSteps: ReadonlyMap<string, number> = new Map(),
): SendBudgetFit {
  const tiers = new Map<string, SendBudgetTier>(links.map((link) => [link.id, "full"]));
  const steps = new Map<string, number>();
  const total = links.reduce((sum, link) => sum + link.wantBps, 0);
  if (budgetBps === null || total <= budgetBps) return { tiers, steps };
  const order = [...links].sort(
    (a, b) =>
      b.rank - a.rank ||
      Number(previous.get(b.id) === "full") - Number(previous.get(a.id) === "full") ||
      b.wantBps - a.wantBps ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  let spent = 0;
  for (const [index, link] of order.entries()) {
    const small = costOf(link, "small", smallBps);
    // The first link keeps the small rung even on a budget below it.
    if (index === 0 || link.keepSmall || spent + small <= budgetBps) {
      tiers.set(link.id, link.wantBps <= smallBps ? "full" : "small");
      spent += small;
    } else {
      tiers.set(link.id, "off");
    }
  }
  for (const link of order) {
    if (tiers.get(link.id) !== "small") continue;
    const small = costOf(link, "small", smallBps);
    // What it sent on the last fit: a rung up from there needs the headroom.
    const before =
      previous.get(link.id) === "full"
        ? link.wantBps
        : (previousSteps.get(link.id) ?? (previous.get(link.id) === "small" ? small : 0));
    const rungs = [
      link.wantBps,
      ...(link.stepsBps ?? []).filter((bps) => bps < link.wantBps && bps > small),
    ];
    let placed = false;
    for (const bps of rungs) {
      const next = spent - small + bps;
      const limit = bps <= before ? budgetBps : budgetBps * SEND_BUDGET_TUNING.upgradeHeadroom;
      if (next > limit) continue;
      if (bps === link.wantBps) tiers.set(link.id, "full");
      else steps.set(link.id, bps);
      spent = next;
      placed = true;
      break;
    }
    if (!placed) break;
  }
  return { tiers, steps };
}

/** What the links cost at these tiers, in bps. */
export function sendBudgetCost(
  links: readonly SendBudgetLink[],
  tiers: ReadonlyMap<string, SendBudgetTier>,
  smallBps: number,
  steps: ReadonlyMap<string, number> = new Map(),
): number {
  return links.reduce(
    (sum, link) =>
      sum + (steps.get(link.id) ?? costOf(link, tiers.get(link.id) ?? "full", smallBps)),
    0,
  );
}
