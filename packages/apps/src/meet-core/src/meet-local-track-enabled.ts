/** Apply current mic/camera intent onto an already-captured local stream. */
export function syncMeetLocalTrackEnabled(
  stream: MediaStream | null | undefined,
  enabled: { mic: boolean; video: boolean },
): void {
  if (!stream) return;
  for (const track of stream.getAudioTracks()) track.enabled = enabled.mic;
  for (const track of stream.getVideoTracks()) track.enabled = enabled.video;
}

/**
 * Camera off (#2779): stop the camera's tracks and take them out of the local
 * stream. A disabled track keeps the camera open (the OS indicator stays on)
 * and still sends black frames; a stopped one sends nothing. Turning the
 * camera on again finds no video track and opens a new one
 * (`ensureLocalMedia`), which fills the link's video slot with `replaceTrack`.
 * A screen share has its own stream and is not touched. Returns how many
 * tracks it stopped.
 */
export function releaseMeetCamera(stream: MediaStream | null | undefined): number {
  if (!stream) return 0;
  const tracks = stream.getVideoTracks();
  for (const track of tracks) {
    stream.removeTrack(track);
    track.enabled = false; // `stop()` leaves it true, and a sender keeps the track
    track.stop();
  }
  return tracks.length;
}

/** The camera toggle on a captured stream: on enables its tracks, off releases them. */
export function setMeetCameraOn(
  stream: MediaStream | null | undefined,
  cameraTrackRef: { current: MediaStreamTrack | null },
  on: boolean,
): void {
  if (on) {
    for (const track of stream?.getVideoTracks() ?? []) track.enabled = true;
  } else if (releaseMeetCamera(stream) > 0) {
    cameraTrackRef.current = null;
  }
}
