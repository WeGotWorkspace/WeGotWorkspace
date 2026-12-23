import type { vi } from "vitest";
import type { MeetViewTile } from "@/meet-core/src/meet-visible-share";
import {
  MeetViewRegistry,
  meetViewRegistry,
  type MeetViewCall,
} from "@/meet-core/src/meet-view-registry";

export type SentViewFrame = { remoteId: string; frame: Record<string, unknown>; at: number };

/**
 * A view registry on a manual clock and timers, so nothing waits for real
 * time. `state` changes the receiver's dpr, touch, document visibility and the
 * page's tiles (the DOM check), and
 * `drop` makes the transport drop frames (a closed channel); `call` turns on
 * the viewer total.
 */
export function viewRegistryHarness(options: { dpr?: number; call?: MeetViewCall } = {}) {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const sent: SentViewFrame[] = [];
  const state = {
    dpr: options.dpr ?? 1,
    hidden: false,
    drop: false,
    /** A touch device: grid tiles carry the touch caps. */
    touch: false,
    /** The page's tiles per remote, for the DOM check. */
    tiles: {} as Record<string, MeetViewTile[]>,
  };
  const registry = new MeetViewRegistry({
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id as number);
    },
    dpr: () => state.dpr,
    documentHidden: () => state.hidden,
    touch: () => state.touch,
    tiles: (remoteId) => state.tiles[remoteId] ?? [],
  });
  const call = options.call;
  registry.attach({
    send: (remoteId, frame) => {
      if (state.drop) return false;
      sent.push({ remoteId, frame: { ...frame }, at: now });
      return true;
    },
    ...(call ? { call: () => call } : {}),
  });
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].fn();
    }
    now = end;
  };
  return { registry, sent, advance, state };
}

/**
 * Spy on the page's registry and list the registrations that are still live
 * (registered and not yet unregistered), in order.
 */
export function trackViewRegistrations(
  spyOn: typeof vi.spyOn,
): () => Array<{ remoteId: string; featured: boolean }> {
  const live = new Map<number, { remoteId: string; featured: boolean }>();
  let next = 0;
  const register = meetViewRegistry.register.bind(meetViewRegistry);
  spyOn(meetViewRegistry, "register").mockImplementation((remoteId, options) => {
    const id = next++;
    live.set(id, { remoteId, featured: options.featured });
    const entry = register(remoteId, options);
    return {
      ...entry,
      unregister: () => {
        live.delete(id);
        entry.unregister();
      },
    };
  });
  return () => [...live.values()];
}
