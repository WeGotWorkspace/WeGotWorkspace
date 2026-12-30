import type { AppToastApi } from "@/hooks/use-app-toast";
import { meetLabels } from "@/meet-core/src/meet-labels";
import { meetSharePauseLabels } from "@/meet-core/src/meet-share-pause-labels";

/** How long the sharer's "paused while you were away" toast stays, with time to read why. */
const SHARE_PAUSED_TOAST_MS = 12_000;

/**
 * Whether a screen share stops while this page is in the background. iPhone
 * and iPad Safari send the share at 1–2 fps or not at all once another app is
 * in front (#2938); a desktop browser keeps capturing a hidden tab. A device
 * with a coarse pointer and no hover that can share its screen is a phone or
 * tablet (Android browsers offer no screen share), without reading the user agent.
 */
export function meetSharePausesWhenHidden(
  win: Pick<Window, "matchMedia"> | undefined = typeof window === "undefined" ? undefined : window,
): boolean {
  return win?.matchMedia?.("(pointer: coarse) and (hover: none)").matches === true;
}

export type MeetSharePauseHost = {
  /** We share our screen right now. */
  sharing: () => boolean;
  /** This device stops the share in the background (`meetSharePausesWhenHidden`). */
  pausesWhenHidden: () => boolean;
  /** The pause started or ended: keep it where the media state reads it. */
  changed: (paused: boolean) => void;
  /** Send our media state to every open link. */
  broadcast: () => void;
  doc?: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;
};

/**
 * Our screen share pauses while this page is in the background (#2938). The
 * page's own visibility says so, not stalled frames: a still slide sends no
 * frames either. It lives with the call, not with the Meet route, so it keeps
 * working from the mini player. Every peer hears it with our media state on
 * the call data channel (a newcomer when its channel opens). Coming back
 * clears it. Stopping the watch (the call ended) changes nothing.
 */
export function watchMeetSharePause(host: MeetSharePauseHost): () => void {
  const doc = host.doc ?? (typeof document === "undefined" ? undefined : document);
  if (!doc) return () => {};
  let paused = false;
  const apply = (): void => {
    const hidden = doc.visibilityState === "hidden";
    if (hidden === paused) return;
    if (hidden && (!host.sharing() || !host.pausesWhenHidden())) return;
    paused = hidden;
    host.changed(hidden);
    host.broadcast();
  };
  doc.addEventListener("visibilitychange", apply);
  return () => doc.removeEventListener("visibilitychange", apply);
}

/**
 * Keep the pause in the call store, post it as HTTP media too, and tell the
 * sharer when they are back, with why a phone pauses its share (#3210).
 * The HTTP post lands after the share start in each peer's mailbox, so an
 * older media message cannot clear the pause on their next poll (the data
 * channel alone does not order against HTTP).
 */
export function applyMeetSharePause(
  paused: boolean,
  setScreenPaused: (paused: boolean) => void,
  toast: Pick<AppToastApi, "show">,
  announce?: () => void,
): void {
  setScreenPaused(paused);
  announce?.();
  if (paused) return;
  toast.show(meetLabels.sharePausedForSharer, {
    severity: "info",
    description: meetSharePauseLabels.why,
    duration: SHARE_PAUSED_TOAST_MS,
  });
}
