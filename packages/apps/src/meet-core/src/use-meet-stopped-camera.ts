import { useCallback, useMemo, useRef } from "react";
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
 * Wiring for a camera that stopped and could not reopen (#2959): a stable
 * gate for local media, and the give-up handler for the RTC session. The
 * handler announces camera off itself, because Meet may have unmounted
 * (mini-player) and no effect is left to do it.
 */
export function useMeetStoppedCamera(
  room: Pick<MeetRoomState, "cameraStoppedRef" | "setCameraStopped" | "micOnRef">,
  blockedRef: { current: boolean },
) {
  const announceRef = useRef<Announce | null>(null);
  const { cameraStoppedRef, setCameraStopped, micOnRef } = room;
  const gate = useMemo(
    () => meetCameraGate(blockedRef, cameraStoppedRef),
    [blockedRef, cameraStoppedRef],
  );
  const onStopped = useCallback(() => {
    setCameraStopped(true);
    void announceRef.current?.(micOnRef.current, false);
  }, [micOnRef, setCameraStopped]);
  return { gate, onStopped, announceRef };
}
