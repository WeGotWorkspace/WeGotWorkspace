import { useCallback, useMemo, useRef } from "react";
import type { VideoLimits } from "@/meet-core/src/meet-video-sender";
import type { MeetRoomState } from "@/meet-core/src/use-meet-room-state";

type Announce = (mic: boolean, camera: boolean) => Promise<void>;

/**
 * The camera must stay off: the instance ceiling blocks it, or it stopped
 * mid-call and waits for Restart camera (#2959). Nothing else, such as a
 * device change, may open it meanwhile.
 */
export function meetCameraGate(blocked: { current: boolean }, stopped: { current: boolean }) {
  return {
    get current() {
      return blocked.current || stopped.current;
    },
  };
}

/**
 * The instance ceiling `audio` blocks the camera: close the gate, say so in
 * the toolbar, and turn the camera off. Any other ceiling opens the gate.
 */
export function applyMeetVideoLimits(
  limits: VideoLimits,
  blockedRef: { current: boolean },
  setSendingDisabled: (blocked: boolean) => void,
  setVideoOn: (on: boolean) => void,
): void {
  const blocked = limits.maxVideoProfile === "audio";
  blockedRef.current = blocked;
  setSendingDisabled(blocked);
  if (blocked) setVideoOn(false);
}

/**
 * Wiring for a camera that stopped and could not reopen (#2959): a stable
 * gate for local media, and the give-up handler for the RTC session. The
 * handler announces camera off itself, because Meet may have unmounted
 * (mini-player) and no effect is left to do it.
 */
export function useMeetStoppedCamera(
  room: Pick<MeetRoomState, "cameraStoppedRef" | "setCameraStopped" | "micOnRef" | "videoOnRef">,
  blockedRef: { current: boolean },
) {
  const announceRef = useRef<Announce | null>(null);
  const { cameraStoppedRef, setCameraStopped, micOnRef, videoOnRef } = room;
  const gate = useMemo(
    () => meetCameraGate(blockedRef, cameraStoppedRef),
    [blockedRef, cameraStoppedRef],
  );
  const onStopped = useCallback(() => {
    setCameraStopped(true);
    void announceRef.current?.(micOnRef.current, false);
  }, [micOnRef, setCameraStopped]);
  /** Post our current media over HTTP, also after Meet unmounted (#2938 share pause). */
  const announceNow = useCallback(() => {
    void announceRef.current?.(micOnRef.current, videoOnRef.current);
  }, [micOnRef, videoOnRef]);
  return { gate, onStopped, announceNow, announceRef };
}
