import { useEffect, useState } from "react";

/** `mm:ss`, or `h:mm:ss` from one hour on. */
export function formatMeetElapsed(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const pad = (n: number) => n.toString().padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function labelAt(startedAt: number | null, now: number): string {
  return startedAt ? formatMeetElapsed((now - startedAt) / 1000) : formatMeetElapsed(0);
}

/**
 * The call's running time as a label, ticking once a second. Only the
 * component that shows the timer re-renders: the call store no longer
 * publishes a new snapshot every second.
 */
export function useMeetElapsedLabel(startedAt: number | null): string {
  const [label, setLabel] = useState(() => labelAt(startedAt, Date.now()));
  useEffect(() => {
    setLabel(labelAt(startedAt, Date.now()));
    if (!startedAt) return;
    const id = window.setInterval(() => setLabel(labelAt(startedAt, Date.now())), 1000);
    return () => window.clearInterval(id);
  }, [startedAt]);
  return label;
}
