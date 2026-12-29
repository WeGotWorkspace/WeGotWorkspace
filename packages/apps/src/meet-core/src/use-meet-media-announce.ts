import { useCallback, useRef } from "react";
import type { MeetAPIOperations } from "@/lib/models/meet-types";
import { buildMeetControlMessage } from "@/meet-core/src/meet-control-messages";
import type { MeetRoomState } from "@/meet-core/src/use-meet-room-state";

/**
 * Post our mic, camera and screen state to the room once (HTTP control text).
 * Newcomers read it on the call data channel instead (#2542). Best effort:
 * peers may still infer it from tracks or RTP stats.
 */
export function useMeetMediaAnnounce({
  room,
  operations,
  sessionKey,
}: {
  room: MeetRoomState;
  operations?: MeetAPIOperations;
  sessionKey: () => string | null;
}) {
  const operationsRef = useRef(operations);
  operationsRef.current = operations;
  const sessionKeyRef = useRef(sessionKey);
  sessionKeyRef.current = sessionKey;
  const { roomCodeRef, selfIdRef, statusRef, screenOnRef, cameraStoppedRef, screenPausedRef } =
    room;
  // One post at a time: the mailbox order is the call order, and the stopped
  // and paused flags are read when a post goes out, not when it was queued.
  const tailRef = useRef<Promise<void>>(Promise.resolve());
  return useCallback(
    (mic: boolean, camera: boolean, screen?: boolean): Promise<void> => {
      const post = async () => {
        const chat = operationsRef.current?.chat;
        if (!chat || !roomCodeRef.current || !selfIdRef.current) return;
        if (statusRef.current !== "in-call") return;
        const sharing = screen ?? screenOnRef.current;
        try {
          await chat({
            room: roomCodeRef.current,
            from: selfIdRef.current,
            text: buildMeetControlMessage({
              kind: "media",
              mic,
              // A camera that stopped (#2959) is off for everyone, whoever posts.
              camera: camera && !cameraStoppedRef.current,
              screen: sharing,
              // A post while the share is paused must not clear the pause (#2938).
              ...(sharing && screenPausedRef.current ? { screenPaused: true } : {}),
            }),
            sessionKey: sessionKeyRef.current() ?? undefined,
          });
        } catch {
          // Best-effort.
        }
      };
      const next = tailRef.current.then(post);
      tailRef.current = next;
      return next;
    },
    [cameraStoppedRef, roomCodeRef, screenOnRef, screenPausedRef, selfIdRef, statusRef],
  );
}
