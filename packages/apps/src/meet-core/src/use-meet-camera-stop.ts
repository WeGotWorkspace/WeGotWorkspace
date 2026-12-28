import { useCallback, useEffect, useState } from "react";
import { releaseMeetCamera } from "@/meet-core/src/meet-local-track-enabled";
import type { MeetRoomState } from "@/meet-core/src/use-meet-room-state";

type MeetCameraStopRoom = Pick<
  MeetRoomState,
  | "status"
  | "videoOn"
  | "cameraStopped"
  | "setCameraStopped"
  | "setError"
  | "micOnRef"
  | "videoOnRef"
>;

/**
 * Our camera stopped mid-call and opening it again gave up (#2959). The
 * session released it, so nothing goes out; here the room hears "camera off"
 * (everyone else sees the camera-off avatar), and the user gets a one-tap
 * restart. Restart opens the camera as turning it on does (`ensureLocalMedia`
 * finds no camera track, opens one and puts it on every link). Turning the
 * camera off clears the state: on again opens a new one the same way.
 */
export function useMeetCameraStop({
  room,
  announce,
  ensureLocalMedia,
  getLocalStream,
}: {
  room: MeetCameraStopRoom;
  announce: (mic: boolean, camera: boolean) => Promise<void>;
  ensureLocalMedia: () => Promise<MediaStream>;
  getLocalStream?: () => MediaStream | null;
}) {
  const [restarting, setRestarting] = useState(false);
  const { status, videoOn, cameraStopped, setCameraStopped, setError, micOnRef, videoOnRef } = room;
  const inCall = status === "in-call";

  useEffect(() => {
    if (cameraStopped && inCall) void announce(micOnRef.current, false);
  }, [announce, cameraStopped, inCall, micOnRef]);

  useEffect(() => {
    if (cameraStopped && (!videoOn || !inCall)) setCameraStopped(false);
  }, [cameraStopped, inCall, setCameraStopped, videoOn]);

  const restartCamera = useCallback(async () => {
    setRestarting(true);
    setCameraStopped(false);
    try {
      const stream = await ensureLocalMedia();
      // On only when a camera really opened (an admin limit keeps it closed).
      const live = stream.getVideoTracks().some((track) => track.readyState === "live");
      void announce(micOnRef.current, videoOnRef.current && live);
    } catch (e: unknown) {
      // `ensureLocalMedia` may have added the camera before `replaceTrack` failed.
      releaseMeetCamera(getLocalStream?.());
      setCameraStopped(true);
      setError(e instanceof Error ? e.message : "Could not turn the camera on.");
    } finally {
      setRestarting(false);
    }
  }, [
    announce,
    ensureLocalMedia,
    getLocalStream,
    micOnRef,
    setCameraStopped,
    setError,
    videoOnRef,
  ]);

  return {
    /** Show the "camera stopped" notice: the camera is wanted and stopped. */
    cameraStopped: cameraStopped && videoOn && inCall,
    restartingCamera: restarting,
    restartCamera,
  };
}
