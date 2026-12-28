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
  const { roomCodeRef, selfIdRef, statusRef, screenOnRef } = room;
  return useCallback(
    async (mic: boolean, camera: boolean, screen?: boolean) => {
      const chat = operationsRef.current?.chat;
      if (!chat || !roomCodeRef.current || !selfIdRef.current) return;
      if (statusRef.current !== "in-call") return;
      try {
        await chat({
          room: roomCodeRef.current,
          from: selfIdRef.current,
          text: buildMeetControlMessage({
            kind: "media",
            mic,
            camera,
            screen: screen ?? screenOnRef.current,
          }),
          sessionKey: sessionKeyRef.current() ?? undefined,
        });
      } catch {
        // Best-effort.
      }
    },
    [roomCodeRef, screenOnRef, selfIdRef, statusRef],
  );
}
