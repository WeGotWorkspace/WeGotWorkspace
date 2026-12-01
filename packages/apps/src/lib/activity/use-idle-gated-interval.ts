import { useEffect, useRef } from "react";
import { installUserActivity, onUserResumed, userIsIdle } from "@/lib/activity/user-activity";

/**
 * A safety refresh that rests while nobody uses the workspace (#2284, idle
 * budget). Runs `tick` every `intervalMs`, but skips the beat while the browser
 * is idle (no input in any tab for two minutes) and `pauseWhenIdle` is true.
 * The first input after idle runs `tick` at once, so a user who returns sees
 * fresh data without waiting for the next beat. The timer itself sends nothing.
 */
export function useIdleGatedInterval(
  tick: () => void,
  intervalMs: number,
  pauseWhenIdle: boolean,
  enabled = true,
): void {
  const tickRef = useRef(tick);
  tickRef.current = tick;
  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    installUserActivity();
    const timer = window.setInterval(() => {
      if (pauseWhenIdle && userIsIdle()) return;
      tickRef.current();
    }, intervalMs);
    const stopResume = pauseWhenIdle ? onUserResumed(() => tickRef.current()) : undefined;
    return () => {
      window.clearInterval(timer);
      stopResume?.();
    };
  }, [enabled, intervalMs, pauseWhenIdle]);
}
