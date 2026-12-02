import { withCrossTabLock } from "@/lib/offline/core/cross-tab-lock";

/**
 * Runs offline-version work of one collab room in order: a capture, a base
 * write after a save and an upload never interleave on the same run. Within a
 * tab a promise chain orders them; a per-room Web Lock orders them across the
 * tabs of this browser, which share the account database. A failed task does
 * not stop the ones after it. Never nest: the lock is not re-entrant.
 */
const tails = new Map<string, Promise<unknown>>();

export function serialPerRoom<T>(room: string, task: () => Promise<T>): Promise<T> {
  const locked = () => withCrossTabLock(`wgw-versions-room:${room}`, task);
  const previous = tails.get(room) ?? Promise.resolve();
  const next = previous.then(locked, locked);
  const tail = next.catch(() => undefined);
  tails.set(room, tail);
  void tail.then(() => {
    if (tails.get(room) === tail) tails.delete(room);
  });
  return next;
}
