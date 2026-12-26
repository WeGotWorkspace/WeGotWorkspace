import { holdCrossTabLock } from "@/lib/offline/core/cross-tab-lock";

/**
 * A tab that holds data in memory for an app in mode `off` announces itself, so a tab that
 * raises the mode can find every tab whose memory it must wait for (#2642). The announcement is
 * a Web Lock the tab holds until it closes: `navigator.locks.query()` lists the holders. There
 * is no way to list BroadcastChannel listeners, and a closed tab drops its lock by itself.
 */

const PRESENCE_PREFIX = "wgw-memory-tab:";

export const MEMORY_TAB_ID: string =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `tab-${Math.random().toString(36).slice(2)}`;

let announced = false;
/** The responders' on-demand loads, once started; settles when both are in place. */
let responders: Promise<unknown> | null = null;

/** Called when this tab starts keeping data in memory. Safe to call on every write. */
export function announceMemoryTab(): void {
  if (announced) return;
  announced = true;
  holdCrossTabLock(`${PRESENCE_PREFIX}${MEMORY_TAB_ID}`);
  // Loaded on demand: the responder pulls in the copy code, which needs the databases that
  // call this function.
  responders = Promise.allSettled([
    import("@/lib/offline/core/storage-mode-change").then((module) =>
      module.ensureStorageModeResponder(),
    ),
    import("@/lib/offline/core/memory-wipe-broadcast").then((module) =>
      module.ensureMemoryWipeResponder(),
    ),
  ]);
}

/**
 * Resolves once the responders `announceMemoryTab` loads are in place (at once when it was
 * never called). The test setup waits for it: a test file that ends while they still load
 * fails the run, because Vitest cannot load a module after the file's environment is gone.
 */
export async function memoryTabRespondersLoaded(): Promise<void> {
  await responders;
}

/** Ids of the other tabs that hold memory data. Empty without Web Locks. */
export async function otherMemoryTabIds(): Promise<string[]> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (!locks || typeof locks.query !== "function") return [];
  try {
    const { held = [] } = await locks.query();
    return held.flatMap((lock) =>
      lock.name?.startsWith(PRESENCE_PREFIX) && lock.name !== `${PRESENCE_PREFIX}${MEMORY_TAB_ID}`
        ? [lock.name.slice(PRESENCE_PREFIX.length)]
        : [],
    );
  } catch {
    return [];
  }
}
