/**
 * Direct send budget (#2839): a sender's direct video to all its viewers
 * together never goes above its measured uplink budget. When the links do not
 * all fit, the most important few keep what they asked for ("full"), the rest
 * get the small rung ("small"), and when even that does not fit, the least
 * important get no video ("off"). The most important link, and a link with
 * `keepSmall`, always keep at least the small rung.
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
  const tiers = new Map<string, SendBudgetTier>(links.map((link) => [link.id, "full"]));
  const total = links.reduce((sum, link) => sum + link.wantBps, 0);
  if (budgetBps === null || total <= budgetBps) return tiers;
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
    const next = spent - costOf(link, "small", smallBps) + link.wantBps;
    const limit =
      previous.get(link.id) === "full" ? budgetBps : budgetBps * SEND_BUDGET_TUNING.upgradeHeadroom;
    if (next > limit) break;
    tiers.set(link.id, "full");
    spent = next;
  }
  return tiers;
}

/** What the links cost at these tiers, in bps. */
export function sendBudgetCost(
  links: readonly SendBudgetLink[],
  tiers: ReadonlyMap<string, SendBudgetTier>,
  smallBps: number,
): number {
  return links.reduce((sum, link) => sum + costOf(link, tiers.get(link.id) ?? "full", smallBps), 0);
}
