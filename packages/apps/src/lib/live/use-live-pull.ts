import { useEffect, useRef } from "react";
import { NO_PUSH_TYPES } from "@/lib/api/wgw/no-push-types";
import { useJmapStateChange, type JmapPushHubLike } from "@/lib/api/wgw/use-jmap-state-change";
import { LIVE_SOURCES, type LiveSourceName } from "./sources";
import { createRingCoalescer, type RingCoalescer } from "./ring-coalescer";

/** The newest states a ring brought, as the hub hands them to a listener. */
export type LiveRing = { states: Record<string, string>; accountId?: string };

export type UseLivePullOptions = {
  /** False while there is nothing to pull yet (signed out, no owner): no subscription. */
  enabled?: boolean;
  /** Changing this builds a new coalescer (a new adapter, a new subject). */
  scope?: unknown;
  /** What the listener answers while not enabled (default false). */
  idleAnswer?: boolean;
  /** Runs after each ring has been offered to the pull. */
  afterRing?: () => void;
  hub?: JmapPushHubLike | null;
};

/**
 * The ring listener of a live source (#2586): subscribes to the push types
 * `LIVE_SOURCES[name]` declares and hands each ring to `pull` through the
 * source's coalescer. `pull` resolves false (or throws) when the sync failed,
 * so the server sends the type again; `void` confirms. Sources whose pull is
 * an adapter use `useLiveSource`, which adds the shared seat and backup poll.
 */
export function useLivePull(
  name: LiveSourceName,
  pull: (ring: LiveRing) => Promise<boolean | void> | boolean | void,
  { enabled = true, scope = null, idleAnswer = false, afterRing, hub }: UseLivePullOptions = {},
): void {
  const source = LIVE_SOURCES[name];
  const latest = useRef({ pull, afterRing });
  useEffect(() => {
    latest.current = { pull, afterRing };
  }, [pull, afterRing]);
  const latestRing = useRef<LiveRing>({ states: {} });
  const coalescer = useRef<RingCoalescer | null>(null);

  useEffect(() => {
    if (!enabled) return undefined;
    const created = createRingCoalescer(
      async () => latest.current.pull(latestRing.current),
      source.coalesce.minGapMs,
    );
    coalescer.current = created;
    return () => {
      created.dispose();
      coalescer.current = null;
    };
  }, [enabled, scope, source.coalesce.minGapMs]);

  useJmapStateChange(
    enabled ? source.pushTypes : NO_PUSH_TYPES,
    async (states, accountId) => {
      const current = coalescer.current;
      if (!enabled || !current) return idleAnswer;
      latestRing.current = { states, accountId };
      const result = await current.ring();
      latest.current.afterRing?.();
      return result;
    },
    hub,
  );
}
