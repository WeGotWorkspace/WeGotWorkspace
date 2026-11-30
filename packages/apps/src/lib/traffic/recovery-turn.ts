import { createBrowserSlots } from "@/lib/offline/core/background-sync-pacer";
import { randomSpreadMs } from "@/lib/traffic/jitter";

/**
 * Turns for the tabs of one browser that come back after a lost connection
 * (#2284). The tab the user looks at re-reads at once; every other tab waits
 * for its own turn, one `RECOVERY_TURN_SPACING_MS` after the previous one, so
 * five apps do not send their catch-up reads in the same seconds. The next free
 * turn lives in localStorage behind a Web Lock, shared by all tabs.
 */
export const RECOVERY_TURN_SPACING_MS = 8_000;
/** The first waiting tab starts this long after the connection came back, plus up to the same again. */
export const RECOVERY_TURN_FIRST_DELAY_MS = 2_000;

let slots: ReturnType<typeof createBrowserSlots> | undefined;

/** Milliseconds this tab waits before it treats the connection as back. */
export async function claimRecoveryDelayMs(now: () => number = Date.now): Promise<number> {
  const at = now() + RECOVERY_TURN_FIRST_DELAY_MS + randomSpreadMs(RECOVERY_TURN_FIRST_DELAY_MS);
  slots ??= createBrowserSlots({
    slot: "wgw.recoveryTurn.nextAt",
    hold: "wgw.recoveryTurn.heldUntil",
    lock: "wgw.recoveryTurn",
  });
  const claim = await slots.claim(at, RECOVERY_TURN_SPACING_MS, "first");
  const slot = "slot" in claim ? claim.slot : claim.heldUntil;
  return Math.max(0, slot - now());
}
