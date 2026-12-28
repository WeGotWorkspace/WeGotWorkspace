import { useEffect, useRef } from "react";
import type { AppToastApi } from "@/hooks/use-app-toast";
import { meetLabels } from "@/meet-core/src/meet-labels";
import type { MeetRoomState } from "@/meet-core/src/use-meet-room-state";

/** How long the sharer's "paused while you were away" toast stays. */
const SHARE_PAUSED_TOAST_MS = 8000;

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

type MeetSharePauseRoom = Pick<
  MeetRoomState,
  "status" | "screenOn" | "screenPaused" | "setScreenPaused"
>;

/**
 * Our screen share pauses while this page is in the background (#2938). The
 * page's own visibility says so, not stalled frames: a still slide sends no
 * frames either. Every peer hears it on the call data channel with our media
 * state (a newcomer when its channel opens), and the share tile tells them
 * why the picture stopped. When the sharer comes back it clears, and a toast
 * tells them what the others saw.
 */
export function useMeetSharePause({
  room,
  broadcastMediaState,
  toast,
  pausesWhenHidden = meetSharePausesWhenHidden,
}: {
  room: MeetSharePauseRoom;
  broadcastMediaState: () => void;
  toast: Pick<AppToastApi, "show">;
  pausesWhenHidden?: () => boolean;
}): void {
  const { status, screenOn, screenPaused, setScreenPaused } = room;
  // Read at the moment the sharer comes back: a new toast object must not
  // restart the listener (a restart re-reads the page's visibility).
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const sharing = screenOn && status === "in-call";

  useEffect(() => {
    if (!sharing && screenPaused) setScreenPaused(false);
  }, [screenPaused, setScreenPaused, sharing]);

  useEffect(() => {
    if (!sharing || typeof document === "undefined" || !pausesWhenHidden()) return;
    let paused = false;
    const apply = (): void => {
      const hidden = document.visibilityState === "hidden";
      if (hidden === paused) return;
      paused = hidden;
      setScreenPaused(hidden);
      broadcastMediaState();
      if (!hidden) {
        toastRef.current.show(meetLabels.sharePausedForSharer, {
          severity: "info",
          duration: SHARE_PAUSED_TOAST_MS,
        });
      }
    };
    apply();
    document.addEventListener("visibilitychange", apply);
    // No resume on cleanup: the share can outlive this listener's inputs while the
    // page is still hidden. The effect above clears the flag once sharing ends.
    return () => document.removeEventListener("visibilitychange", apply);
  }, [broadcastMediaState, pausesWhenHidden, setScreenPaused, sharing]);
}
