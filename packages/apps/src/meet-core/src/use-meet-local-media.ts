import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import {
  isDisplayCaptureSupported,
  isDisplayCaptureUnsupportedError,
  isDisplayCaptureUserCancel,
} from "@/meet-core/src/meet-display-capture";
import { readMeetLowData, subscribeMeetLowData } from "@/lib/meet-low-data";
import { sendLiveMeetCamera } from "@/meet-core/src/meet-camera-reopen";
import { meetLabels } from "@/meet-core/src/meet-labels";
import {
  applyScreenOptimize,
  screenCaptureConstraints,
} from "@/meet-core/src/meet-screen-optimize";
import { screenContentHint, type ScreenOptimize } from "@/meet-core/src/meet-video-sender";
import {
  releaseMeetCamera,
  setMeetCameraOn,
  syncMeetLocalTrackEnabled,
} from "@/meet-core/src/meet-local-track-enabled";
import {
  buildMeetAudioConstraints,
  buildMeetVideoConstraints,
} from "@/meet-core/src/meet-media-constraints";
import {
  openMeetLocalStream,
  openMissingMeetMic,
  useMeetMicToggle,
} from "@/meet-core/src/meet-local-mic";
import type { useMeetRtc } from "@/meet-core/src/use-meet-rtc";
import { useMeetMediaDevices } from "@/meet-core/src/use-meet-media-devices";

/** Screen share is always optimized for detail. There is no user choice. */
const SCREEN_MODE: ScreenOptimize = "text";
/** The camera is optimized for motion. */
const CAMERA_CONTENT_HINT = "motion";
const SCREEN_CONTENT_HINT = screenContentHint(SCREEN_MODE);

type MeetRtc = ReturnType<typeof useMeetRtc>;

/**
 * Suite-level holders (from `MeetCallStore`): local media survives route unmounts
 * when provided; otherwise per-mount refs are used (mock/Storybook behavior).
 */
export type MeetLocalMediaHolders = {
  localStream: { current: MediaStream | null };
  screenStream: { current: MediaStream | null };
  cameraTrack: { current: MediaStreamTrack | null };
  selectedMicId: { current: string | null };
  selectedCamId: { current: string | null };
};

type UseMeetLocalMediaArgs = {
  meetRtc: MeetRtc;
  mediaHolders?: MeetLocalMediaHolders;
  micOn: boolean;
  videoOn: boolean;
  screenOn: boolean;
  setMicOn: (value: boolean | ((prev: boolean) => boolean)) => void;
  setVideoOn: (value: boolean | ((prev: boolean) => boolean)) => void;
  setScreenOn: (value: boolean | ((prev: boolean) => boolean)) => void;
  setError: (value: string | null) => void;
  announceMediaPresence: (mic: boolean, camera: boolean, screen?: boolean) => Promise<void>;
  /** Instance ceiling `audio`: the camera must stay off. */
  cameraBlockedRef?: MutableRefObject<boolean>;
  micOnRef: MutableRefObject<boolean>;
  videoOnRef: MutableRefObject<boolean>;
  screenOnRef: MutableRefObject<boolean>;
};

export function useMeetLocalMedia({
  meetRtc,
  mediaHolders,
  micOn,
  videoOn,
  screenOn,
  setMicOn,
  setVideoOn,
  setScreenOn,
  setError,
  announceMediaPresence,
  cameraBlockedRef,
  micOnRef,
  videoOnRef,
  screenOnRef: _screenOnRef,
}: UseMeetLocalMediaArgs) {
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const fallbackLocalStreamRef = useRef<MediaStream | null>(null);
  const fallbackCameraTrackRef = useRef<MediaStreamTrack | null>(null);
  const fallbackScreenStreamRef = useRef<MediaStream | null>(null);
  const localStreamRef = mediaHolders?.localStream ?? fallbackLocalStreamRef;
  const cameraTrackRef = mediaHolders?.cameraTrack ?? fallbackCameraTrackRef;
  const screenStreamRef = mediaHolders?.screenStream ?? fallbackScreenStreamRef;
  // Rehydrate mid-call state (e.g. an ongoing screen share) after a route remount.
  const [screenPreviewStream, setScreenPreviewStream] = useState<MediaStream | null>(
    () => screenStreamRef.current,
  );
  const screenInFlightRef = useRef(false);
  const { audioInputs, audioOutputs, videoInputs, refreshDeviceList } = useMeetMediaDevices();
  const [selectedMicId, setSelectedMicIdState] = useState<string | null>(
    () => mediaHolders?.selectedMicId.current ?? null,
  );
  const [selectedCamId, setSelectedCamIdState] = useState<string | null>(
    () => mediaHolders?.selectedCamId.current ?? null,
  );

  const selectedMicHolderRef = useRef(mediaHolders?.selectedMicId ?? null);
  const selectedCamHolderRef = useRef(mediaHolders?.selectedCamId ?? null);

  const setSelectedMicId = useCallback((deviceId: string | null) => {
    if (selectedMicHolderRef.current) selectedMicHolderRef.current.current = deviceId;
    setSelectedMicIdState(deviceId);
  }, []);

  const setSelectedCamId = useCallback((deviceId: string | null) => {
    if (selectedCamHolderRef.current) selectedCamHolderRef.current.current = deviceId;
    setSelectedCamIdState(deviceId);
  }, []);

  const cameraAllowed = useCallback(() => cameraBlockedRef?.current !== true, [cameraBlockedRef]);

  /**
   * What the user wants right now. Read after every `getUserMedia`: the prompt
   * can stay open for seconds, and the toggles may have changed meanwhile.
   */
  const currentMediaWanted = useCallback(
    () => ({ mic: micOnRef.current, video: videoOnRef.current && cameraAllowed() }),
    [cameraAllowed, micOnRef, videoOnRef],
  );

  const cameraSwitchRef = useRef<Promise<void> | null>(null);

  const ensureLocalMedia = useCallback(async () => {
    // A switch in flight leaves the stream without a camera for a moment: wait,
    // or an empty video list reads as "open the camera again".
    if (cameraSwitchRef.current) await cameraSwitchRef.current.catch(() => undefined);
    const mic = micOnRef.current;
    const video = videoOnRef.current && cameraAllowed();
    const current = localStreamRef.current;
    if (current) {
      if (mic && current.getAudioTracks().length === 0) {
        await openMissingMeetMic(current, { localStreamRef, micOnRef, selectedMicId, meetRtc });
      }
      if (video && current.getVideoTracks().length === 0) {
        const updated = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: buildMeetVideoConstraints(selectedCamId ?? undefined),
        });
        const track = updated.getVideoTracks()[0];
        // The toggle and the shell's mount effect can both open a camera, and the
        // call may have ended during the prompt: keep at most one camera track.
        const stale = localStreamRef.current !== current || current.getVideoTracks().length > 0;
        if (track && (stale || !currentMediaWanted().video)) track.stop();
        else if (track) {
          current.addTrack(track);
          track.contentHint = CAMERA_CONTENT_HINT;
          cameraTrackRef.current = track;
          // A live screen share keeps the video slot; `stopScreenShare` restores the camera.
          if (!screenStreamRef.current) {
            if (localVideoRef.current) localVideoRef.current.srcObject = current;
            await meetRtc.replaceVideoTrack(track);
          }
        }
      }
      syncMeetLocalTrackEnabled(current, currentMediaWanted());
      return current;
    }
    const stream = await openMeetLocalStream(mic, video, selectedMicId, selectedCamId);
    if (!currentMediaWanted().video) releaseMeetCamera(stream);
    localStreamRef.current = stream;
    cameraTrackRef.current = stream.getVideoTracks()[0] ?? null;
    if (cameraTrackRef.current) cameraTrackRef.current.contentHint = CAMERA_CONTENT_HINT;
    syncMeetLocalTrackEnabled(stream, currentMediaWanted());
    if (localVideoRef.current) localVideoRef.current.srcObject = stream;
    void refreshDeviceList(); // Never await: Firefox holds the list until the page has focus.
    return stream;
  }, [
    cameraAllowed,
    cameraTrackRef,
    currentMediaWanted,
    localStreamRef,
    micOnRef,
    refreshDeviceList,
    meetRtc,
    screenStreamRef,
    selectedCamId,
    selectedMicId,
    videoOnRef,
  ]);

  const stopLocalMedia = useCallback(() => {
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    screenStreamRef.current?.getTracks().forEach((track) => track.stop());
    localStreamRef.current = null;
    screenStreamRef.current = null;
    setScreenPreviewStream(null);
    cameraTrackRef.current = null;
    if (localVideoRef.current) localVideoRef.current.srcObject = null;
  }, [cameraTrackRef, localStreamRef, screenStreamRef]);

  const toggleMic = useMeetMicToggle({
    micOnRef,
    videoOnRef,
    localStreamRef,
    setMicOn,
    setError,
    ensureLocalMedia,
    currentMediaWanted,
    announceMediaPresence,
  });

  /** Host remote-mute: force the local mic off. No-op when already muted. */
  const muteMic = useCallback((): boolean => {
    if (!micOnRef.current) return false;
    localStreamRef.current?.getAudioTracks().forEach((track) => {
      track.enabled = false;
    });
    setMicOn(false);
    void announceMediaPresence(false, videoOnRef.current);
    return true;
  }, [announceMediaPresence, localStreamRef, micOnRef, setMicOn, videoOnRef]);

  /**
   * Remote unmute is not applied. Forcing `track.enabled = true` would open
   * the mic without consent. Local unmute stays on `toggleMic` until a
   * consent UI exists.
   */
  const unmuteMic = useCallback((): boolean => false, []);

  const toggleVideo = useCallback(() => {
    const next = !videoOnRef.current;
    if (next && !cameraAllowed()) return;
    // Write first: `ensureLocalMedia` reads `videoOnRef` to decide on opening the camera.
    setVideoOn(next);
    if (next && (localStreamRef.current?.getVideoTracks().length ?? 0) === 0) {
      void ensureLocalMedia().then(
        (stream) => {
          const wanted = currentMediaWanted();
          syncMeetLocalTrackEnabled(stream, wanted);
          void announceMediaPresence(wanted.mic, wanted.video);
        },
        (e: unknown) => {
          setVideoOn(false);
          setError(e instanceof Error ? e.message : "Could not turn the camera on.");
        },
      );
      return;
    }
    setMeetCameraOn(localStreamRef.current, cameraTrackRef, next);
    void announceMediaPresence(micOnRef.current, next);
  }, [
    announceMediaPresence,
    cameraAllowed,
    cameraTrackRef,
    currentMediaWanted,
    ensureLocalMedia,
    localStreamRef,
    micOnRef,
    setError,
    setVideoOn,
    videoOnRef,
  ]);

  const publishScreen = useCallback(
    (trackId: string | null) => {
      meetRtc.setEncodingPrefs({ screenMode: SCREEN_MODE, screenTrackId: trackId });
    },
    [meetRtc],
  );

  const stopAllScreenTracks = useCallback(() => {
    screenStreamRef.current?.getTracks().forEach((track) => track.stop());
    screenStreamRef.current = null;
  }, [screenStreamRef]);

  const stopScreenShare = useCallback(async () => {
    stopAllScreenTracks();
    setScreenPreviewStream(null);
    await sendLiveMeetCamera(cameraTrackRef, localStreamRef.current, meetRtc.replaceVideoTrack);
    setScreenOn(false);
    publishScreen(null);
    void announceMediaPresence(micOnRef.current, videoOnRef.current, false);
  }, [
    announceMediaPresence,
    cameraTrackRef,
    localStreamRef,
    micOnRef,
    publishScreen,
    meetRtc,
    stopAllScreenTracks,
    setScreenOn,
    videoOnRef,
  ]);

  const startScreenShare = useCallback(async () => {
    // One request at a time: a second click while the picker is open, or while
    // a share is live, must not open another picker.
    if (screenInFlightRef.current || screenStreamRef.current) return;
    if (!isDisplayCaptureSupported()) {
      setError(meetLabels.shareScreenUnsupported);
      return;
    }
    screenInFlightRef.current = true;
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: screenCaptureConstraints(SCREEN_MODE, readMeetLowData()),
      });
      screenStreamRef.current = stream;
      setScreenPreviewStream(stream);
      const track = stream.getVideoTracks()[0];
      if (!track) {
        stopAllScreenTracks();
        setScreenPreviewStream(null);
        return;
      }
      track.contentHint = SCREEN_CONTENT_HINT;
      publishScreen(track.id);
      await meetRtc.replaceVideoTrack(track);
      track.onended = () => {
        void stopScreenShare();
      };
      setScreenOn(true);
      void announceMediaPresence(micOnRef.current, videoOnRef.current, true);
    } catch (e) {
      if (isDisplayCaptureUserCancel(e)) return;
      if (isDisplayCaptureUnsupportedError(e)) {
        setError(meetLabels.shareScreenUnsupported);
        return;
      }
      setError(e instanceof Error ? e.message : meetLabels.shareScreenFailed);
    } finally {
      screenInFlightRef.current = false;
    }
  }, [
    announceMediaPresence,
    micOnRef,
    publishScreen,
    meetRtc,
    screenStreamRef,
    setError,
    setScreenOn,
    stopAllScreenTracks,
    stopScreenShare,
    videoOnRef,
  ]);

  const toggleScreenShare = useCallback(async () => {
    if (screenOn || screenStreamRef.current) await stopScreenShare();
    else await startScreenShare();
  }, [screenOn, screenStreamRef, startScreenShare, stopScreenShare]);

  useEffect(() => {
    return subscribeMeetLowData(() => {
      const track = screenStreamRef.current?.getVideoTracks()[0];
      if (!track) return;
      void applyScreenOptimize(track, SCREEN_MODE, readMeetLowData());
    });
  }, [screenStreamRef]);

  const switchMic = useCallback(
    async (deviceId: string) => {
      setSelectedMicId(deviceId);
      const stream = localStreamRef.current;
      if (!stream) return;
      try {
        const updated = await navigator.mediaDevices.getUserMedia({
          audio: buildMeetAudioConstraints(deviceId),
          video: false,
        });
        const track = updated.getAudioTracks()[0];
        if (!track) return;
        track.enabled = micOnRef.current;
        const previous = stream.getAudioTracks()[0];
        if (previous && previous.id !== track.id) {
          stream.removeTrack(previous);
          previous.stop();
        }
        if (!stream.getAudioTracks().includes(track)) stream.addTrack(track);
        await meetRtc.replaceAudioTrack(track);
        void refreshDeviceList();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not switch microphone.");
      }
    },
    [localStreamRef, micOnRef, refreshDeviceList, meetRtc, setError, setSelectedMicId],
  );

  /**
   * Switch cameras (#3018). Stop the old camera first, then open the new one:
   * a phone that can open one camera at a time (Galaxy A06) rejects a second
   * with `NotReadableError`. If the new camera does not open, the old one is
   * opened again. The selection follows the camera that really sends. Taps
   * run one after the other.
   */
  const switchCamera = useCallback(
    (deviceId: string) => {
      const run = async () => {
        const stream = localStreamRef.current;
        const previous = stream?.getVideoTracks()[0];
        // No camera open (camera off, or before the lobby): the next open uses the choice.
        if (!stream || !previous) return setSelectedCamId(deviceId);
        const previousId = previous.getSettings?.().deviceId || selectedCamId;
        if (previousId === deviceId) return setSelectedCamId(deviceId);

        const place = async (track: MediaStreamTrack): Promise<boolean> => {
          // Off during the prompt (#2779), or the call ended: keep nothing open.
          if (
            !currentMediaWanted().video ||
            localStreamRef.current !== stream ||
            stream.getVideoTracks().length > 0
          ) {
            track.stop();
            return false;
          }
          track.contentHint = CAMERA_CONTENT_HINT;
          track.enabled = previous.enabled;
          stream.addTrack(track);
          cameraTrackRef.current = track;
          if (!screenStreamRef.current) {
            // The camera is open and in the stream either way (no session in the
            // lobby): a failed sender swap must not reopen or close the camera.
            try {
              await meetRtc.replaceVideoTrack(track);
            } catch (e) {
              setError(e instanceof Error ? e.message : "Could not switch camera.");
            }
            if (localVideoRef.current) localVideoRef.current.srcObject = stream;
          }
          return true;
        };
        const open = async (id: string | null) => {
          const opened = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: buildMeetVideoConstraints(id ?? undefined),
          });
          const track = opened.getVideoTracks()[0];
          if (!track) throw new Error("Could not switch camera.");
          return track;
        };

        stream.removeTrack(previous);
        previous.stop();
        if (cameraTrackRef.current === previous) cameraTrackRef.current = null;
        let opened: MediaStreamTrack;
        try {
          opened = await open(deviceId);
        } catch (e) {
          setError(e instanceof Error ? e.message : "Could not switch camera.");
          try {
            await place(await open(previousId));
            setSelectedCamId(previousId);
          } catch {
            // Neither camera opens: the camera is off now, and says so.
            releaseMeetCamera(stream);
            cameraTrackRef.current = null;
            setVideoOn(false);
            void announceMediaPresence(micOnRef.current, false);
          }
          return;
        }
        await place(opened);
        setSelectedCamId(deviceId);
        void refreshDeviceList();
      };
      const busy = cameraSwitchRef.current;
      const next = (busy ? busy.then(run, run) : run()).finally(() => {
        if (cameraSwitchRef.current === next) cameraSwitchRef.current = null;
      });
      cameraSwitchRef.current = next;
      return next;
    },
    [
      announceMediaPresence,
      cameraTrackRef,
      currentMediaWanted,
      localStreamRef,
      meetRtc,
      micOnRef,
      refreshDeviceList,
      screenStreamRef,
      selectedCamId,
      setError,
      setSelectedCamId,
      setVideoOn,
    ],
  );

  // A toggle switched off from anywhere (instance video limit, call reset) must
  // stop sending. Only ever switches off: turning a device on needs the user.
  useEffect(() => {
    const stream = localStreamRef.current;
    if (!stream) return;
    if (!micOn) for (const track of stream.getAudioTracks()) track.enabled = false;
    if (!videoOn) setMeetCameraOn(stream, cameraTrackRef, false);
  }, [cameraTrackRef, localStreamRef, micOn, videoOn]);

  const getLocalStream = useCallback(() => localStreamRef.current, [localStreamRef]);

  return {
    localVideoRef,
    getLocalStream,
    screenPreviewStream,
    audioInputs,
    audioOutputs,
    videoInputs,
    selectedMicId,
    selectedCamId,
    ensureLocalMedia,
    stopLocalMedia,
    toggleMic,
    muteMic,
    unmuteMic,
    toggleVideo,
    toggleScreenShare,
    startScreenShare,
    stopScreenShare,
    switchMic,
    switchCamera,
  };
}
