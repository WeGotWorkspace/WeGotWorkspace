import { useCallback, type MutableRefObject } from "react";
import { syncMeetLocalTrackEnabled } from "@/meet-core/src/meet-local-track-enabled";
import {
  buildMeetAudioConstraints,
  meetLocalMediaGumConstraints,
} from "@/meet-core/src/meet-media-constraints";

type StreamRef = MutableRefObject<MediaStream | null>;
type FlagRef = MutableRefObject<boolean>;

/**
 * Open the local stream for a join. With neither mic nor camera wanted (#2951)
 * `getUserMedia` rejects the request, so the join is receive-only: an empty
 * stream. The links reserve empty send slots, and turning the mic or camera on
 * later opens it and fills them.
 */
export async function openMeetLocalStream(
  micOn: boolean,
  videoOn: boolean,
  micId: string | null,
  camId: string | null,
): Promise<MediaStream> {
  if (!micOn && !videoOn) return new MediaStream();
  return navigator.mediaDevices.getUserMedia(
    meetLocalMediaGumConstraints({ micOn, videoOn, micId, camId }),
  );
}

/**
 * Mic on after a join without it (#2951): open only the mic and fill the
 * links' audio slot. Nothing is kept when the call ended during the prompt, a
 * mic arrived meanwhile, or the mic was turned off again.
 */
export async function openMissingMeetMic(
  current: MediaStream,
  deps: {
    localStreamRef: StreamRef;
    micOnRef: FlagRef;
    selectedMicId: string | null;
    meetRtc: { replaceAudioTrack: (track: MediaStreamTrack) => Promise<void> };
  },
): Promise<void> {
  const updated = await navigator.mediaDevices.getUserMedia({
    audio: buildMeetAudioConstraints(deps.selectedMicId ?? undefined),
    video: false,
  });
  const track = updated.getAudioTracks()[0];
  if (!track) return;
  const stale = deps.localStreamRef.current !== current || current.getAudioTracks().length > 0;
  if (stale || !deps.micOnRef.current) {
    track.stop();
    return;
  }
  current.addTrack(track);
  await deps.meetRtc.replaceAudioTrack(track);
}

export type MeetMicToggleDeps = {
  micOnRef: FlagRef;
  videoOnRef: FlagRef;
  cameraStoppedRef?: FlagRef;
  localStreamRef: StreamRef;
  setMicOn: (on: boolean) => void;
  setError: (message: string) => void;
  ensureLocalMedia: () => Promise<MediaStream>;
  currentMediaWanted: () => { mic: boolean; video: boolean };
  announceMediaPresence: (mic: boolean, video: boolean) => Promise<unknown> | void;
};

/** The mic button: mute or unmute, or open the mic when the join had none (#2951). */
export function useMeetMicToggle({
  micOnRef,
  videoOnRef,
  cameraStoppedRef,
  localStreamRef,
  setMicOn,
  setError,
  ensureLocalMedia,
  currentMediaWanted,
  announceMediaPresence,
}: MeetMicToggleDeps): () => void {
  return useCallback(() => {
    const next = !micOnRef.current;
    // Write first: `ensureLocalMedia` reads `micOnRef` to decide on opening the mic.
    setMicOn(next);
    const stream = localStreamRef.current;
    if (next && stream && stream.getAudioTracks().length === 0) {
      void ensureLocalMedia().then(
        (opened) => {
          const wanted = currentMediaWanted();
          syncMeetLocalTrackEnabled(opened, wanted);
          void announceMediaPresence(wanted.mic, wanted.video);
        },
        (e: unknown) => {
          setMicOn(false);
          setError(e instanceof Error ? e.message : String(e));
        },
      );
      return;
    }
    stream?.getAudioTracks().forEach((track) => {
      track.enabled = next;
    });
    void announceMediaPresence(next, videoOnRef.current && cameraStoppedRef?.current !== true);
  }, [
    announceMediaPresence,
    currentMediaWanted,
    ensureLocalMedia,
    localStreamRef,
    micOnRef,
    setError,
    setMicOn,
    videoOnRef,
    cameraStoppedRef,
  ]);
}
