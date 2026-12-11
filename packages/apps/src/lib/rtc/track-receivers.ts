/**
 * The receiver of each remote track, filled in `ontrack`. A speech meter reads
 * the level WebRTC already computes for that receiver
 * (`getSynchronizationSources().audioLevel`) instead of running its own
 * analyser on the decoded audio.
 */
const receivers = new WeakMap<MediaStreamTrack, RTCRtpReceiver>();

export function rememberTrackReceiver(track: MediaStreamTrack, receiver: RTCRtpReceiver): void {
  receivers.set(track, receiver);
}

export function receiverOfTrack(track: MediaStreamTrack): RTCRtpReceiver | null {
  return receivers.get(track) ?? null;
}

/** One synchronization source as far as a level read needs it. */
export type RtpLevelSource = { audioLevel?: number; rtpTimestamp?: number; timestamp?: number };

/** What a level probe keeps between samples. */
export type RtpLevelState = { rtpTimestamp: number | null; sameTicks: number };

/**
 * Samples in a row without a new packet before a source counts as silent.
 * A sender that stops (muted track, lost link) keeps its last level in
 * `getSynchronizationSources` for up to 10 s; this drops it after 300 ms.
 */
export const RTP_LEVEL_STALE_TICKS = 3;

export function createRtpLevelState(): RtpLevelState {
  return { rtpTimestamp: null, sameTicks: 0 };
}

/**
 * The 0–1 linear level of the loudest source, or 0 when no packet arrived
 * since the last few samples. `audioLevel` is 10^(dBov/20), the same scale as
 * the RMS of an analyser's samples, so the meter's thresholds stay as they are.
 */
export function rtpSpeechLevel(sources: readonly RtpLevelSource[], state: RtpLevelState): number {
  let level = 0;
  let newest: number | null = null;
  for (const source of sources) {
    if (typeof source.audioLevel === "number" && source.audioLevel > level) {
      level = source.audioLevel;
    }
    if (typeof source.rtpTimestamp === "number") newest = source.rtpTimestamp;
  }
  if (newest !== null && newest === state.rtpTimestamp) state.sameTicks += 1;
  else state.sameTicks = 0;
  state.rtpTimestamp = newest;
  return state.sameTicks >= RTP_LEVEL_STALE_TICKS ? 0 : level;
}
