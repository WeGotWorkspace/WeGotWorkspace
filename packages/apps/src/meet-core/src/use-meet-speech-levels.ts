import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { createRtpLevelState, receiverOfTrack, rtpSpeechLevel } from "@/lib/rtc/track-receivers";
import { meetMicRms, smoothMeetMicLevel } from "@/meet-core/src/meet-mic-level";

/** How often the mini-player samples local and remote speech. */
export const MEET_MINI_PLAYER_LEVEL_SAMPLE_MS = 100;

export type MeetSpeechSource = {
  id: string;
  stream: MediaStream | null;
  /** When false the level stays 0 (mic muted or not yet announced). */
  enabled: boolean;
};

export function meetSpeechSourceSignature(sources: readonly MeetSpeechSource[]): string {
  return sources
    .map((source) => {
      const tracks = liveAudioTracks(source)
        .map((track) => track.id)
        .join("+");
      return `${source.id}:${tracks}`;
    })
    .join("|");
}

function liveAudioTracks(source: MeetSpeechSource): MediaStreamTrack[] {
  if (!source.enabled || !source.stream) return [];
  return source.stream.getAudioTracks().filter((track) => track.readyState === "live");
}

/** One source's raw 0–1 level, read once per sample. */
type MeetLevelProbe = { id: string; read: () => number };

/** A probe on the receiver's synchronization sources, or null when the track has no known receiver. */
function rtpLevelProbe(id: string, tracks: readonly MediaStreamTrack[]): MeetLevelProbe | null {
  for (const track of tracks) {
    const receiver = receiverOfTrack(track);
    if (!receiver || typeof receiver.getSynchronizationSources !== "function") continue;
    const state = createRtpLevelState();
    return {
      id,
      read: () => {
        try {
          return rtpSpeechLevel(receiver.getSynchronizationSources(), state);
        } catch {
          return 0;
        }
      },
    };
  }
  return null;
}

/** One AudioContext with an analyser per source; null when the browser refuses one. */
function analyserGraph(
  sources: readonly { id: string; stream: MediaStream }[],
): { context: AudioContext; probes: MeetLevelProbe[]; close: () => void } | null {
  if (typeof AudioContext === "undefined") return null;
  let context: AudioContext;
  try {
    context = new AudioContext();
  } catch {
    // Browsers can refuse a new context; silence keeps the last preview subject.
    return null;
  }
  const media: MediaStreamAudioSourceNode[] = [];
  const probes = sources.flatMap((source) => {
    try {
      const input = context.createMediaStreamSource(source.stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      input.connect(analyser);
      media.push(input);
      const samples = new Uint8Array(analyser.fftSize);
      return [
        {
          id: source.id,
          read: () => {
            analyser.getByteTimeDomainData(samples);
            return meetMicRms(samples);
          },
        },
      ];
    } catch {
      // Ended or video-only streams cannot feed an analyser; that peer stays at 0.
      return [];
    }
  });
  if (probes.length === 0) {
    void context.close();
    return null;
  }
  return {
    context,
    probes,
    close: () => {
      for (const node of media) node.disconnect();
      void context.close();
    },
  };
}

/** A level as published: rounded to 0.01, or 0/1 around `threshold` when one is given. */
export function meetPublishedSpeechLevel(smoothed: number, threshold?: number): number {
  if (threshold !== undefined) return smoothed >= threshold ? 1 : 0;
  return Math.round(smoothed * 100) / 100;
}

/**
 * Smoothed 0–1 speech levels for the mini-player and the expanded stage.
 * Samples only while `active`, so a parked stage does not keep an audio graph.
 * Remote levels come from `RTCRtpReceiver.getSynchronizationSources()`, which
 * WebRTC fills per packet anyway; only the local mic needs an AudioContext.
 *
 * With `threshold`, a level is published as 1 (speaking) or 0, so state only
 * changes when someone starts or stops speaking. The stage only needs that;
 * publishing every 0.01 step re-rendered the whole stage ten times a second.
 * `samplesRef` still receives the latest published levels on every sample,
 * also when none changed, for a consumer that keeps its own clock.
 */
export function useMeetSpeechLevels(
  sources: readonly MeetSpeechSource[],
  active: boolean,
  options: {
    threshold?: number;
    samplesRef?: MutableRefObject<Readonly<Record<string, number>>>;
  } = {},
): Readonly<Record<string, number>> {
  const { threshold, samplesRef } = options;
  const [levels, setLevels] = useState<Readonly<Record<string, number>>>({});
  // Latest streams for the effect without restarting it when only the array identity changes.
  const sourcesRef = useRef(sources);
  sourcesRef.current = sources;
  const signature = meetSpeechSourceSignature(sources);

  useEffect(() => {
    if (samplesRef) samplesRef.current = {};
    if (!active) {
      setLevels({});
      return;
    }

    const audible = sourcesRef.current.flatMap((source) => {
      const tracks = liveAudioTracks(source);
      if (!source.stream || tracks.length === 0) return [];
      return [{ id: source.id, stream: source.stream, tracks }];
    });
    if (audible.length === 0) {
      setLevels({});
      return;
    }

    // Remote tracks read the level WebRTC computes per packet; only the rest
    // (the local mic, or a browser without the API) needs an audio graph.
    const rtpProbes: MeetLevelProbe[] = [];
    const analysed: typeof audible = [];
    for (const source of audible) {
      const probe = rtpLevelProbe(source.id, source.tracks);
      if (probe) rtpProbes.push(probe);
      else analysed.push(source);
    }
    const graph = analysed.length > 0 ? analyserGraph(analysed) : null;
    const nodes = [...rtpProbes, ...(graph?.probes ?? [])];

    if (nodes.length === 0) {
      graph?.close();
      setLevels({});
      return;
    }

    const displayed = new Map<string, number>();
    const published = new Map<string, number>();
    let cancelled = false;

    const tick = () => {
      if (cancelled) return;
      const next: Record<string, number> = {};
      let changed = false;
      for (const node of nodes) {
        const smoothed = smoothMeetMicLevel(displayed.get(node.id) ?? 0, node.read());
        displayed.set(node.id, smoothed);
        const quantized = meetPublishedSpeechLevel(smoothed, threshold);
        next[node.id] = quantized;
        if (published.get(node.id) !== quantized) changed = true;
        published.set(node.id, quantized);
      }
      if (samplesRef) samplesRef.current = next;
      if (changed) setLevels(next);
    };

    const intervalId = window.setInterval(tick, MEET_MINI_PLAYER_LEVEL_SAMPLE_MS);
    if (graph) {
      void graph.context
        .resume()
        .then(() => {
          if (!cancelled) tick();
        })
        .catch(() => {
          // Autoplay policy can reject resume. The interval still samples if the context starts.
        });
    } else {
      tick();
    }

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      graph?.close();
    };
  }, [active, signature, threshold, samplesRef]);

  return levels;
}
