import { useEffect, useMemo, useRef } from "react";
import { defaultJmapPushHub } from "@/lib/api/wgw/jmap-push";
import { useJmapStateChange, type JmapPushHubLike } from "@/lib/api/wgw/use-jmap-state-change";
import { createPullCoalescer, type PullCoalescer } from "./pull-coalescer";

/**
 * A doorbell source that pulls through the coalescer (#2520): subscribes to `types` only while
 * `enabled`, and turns every ring into one coalesced pull. The listener answers at once (`true`),
 * so the push hub confirms the state and does not offer it again; a failed pull stays dirty in
 * the coalescer and is retried on the next gap. Returns the coalescer so a pull made elsewhere
 * (the first one on mount, a backup poll) can count towards the gap.
 */
export function useCoalescedDoorbell({
  types,
  enabled,
  pull,
  minGapMs,
  idleGapMs,
  hub = defaultJmapPushHub(),
}: {
  types: readonly string[];
  enabled: boolean;
  pull: () => Promise<boolean | void> | boolean | void;
  minGapMs: number;
  idleGapMs: number;
  hub?: JmapPushHubLike | null;
}): PullCoalescer {
  const pullRef = useRef(pull);
  pullRef.current = pull;
  // Created in the effect, so a re-run of effects (Strict Mode) never meets a disposed coalescer.
  const current = useRef<PullCoalescer | null>(null);
  useEffect(() => {
    const created = createPullCoalescer({ pull: () => pullRef.current(), minGapMs, idleGapMs });
    current.current = created;
    return () => {
      created.dispose();
      current.current = null;
    };
  }, [idleGapMs, minGapMs]);
  const coalescer = useMemo<PullCoalescer>(
    () => ({
      ring: () => current.current?.ring(),
      noteExternalPull: () => current.current?.noteExternalPull(),
      pullNow: (options) => current.current?.pullNow(options) ?? Promise.resolve(false),
      dispose: () => current.current?.dispose(),
    }),
    [],
  );
  const subscribed = useMemo(() => (enabled ? types : []), [enabled, types]);
  useJmapStateChange(
    subscribed,
    () => {
      coalescer.ring();
      return true;
    },
    hub,
  );
  return coalescer;
}
