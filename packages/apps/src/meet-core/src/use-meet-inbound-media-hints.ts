import { useEffect, useRef } from "react";
import type { RefObject } from "react";
import {
  advancePeerInboundSample,
  type PeerInboundSample,
} from "@/meet-core/src/meet-inbound-media-hints";
import { readInboundMediaTotals } from "@/meet-core/src/meet-inbound-media-stats";
import { rtcDecodeHealth } from "@/lib/rtc/decode-health";
import type { useMeetRtc } from "@/meet-core/src/use-meet-rtc";

type MeetRtc = ReturnType<typeof useMeetRtc>;

type UseMeetInboundMediaHintsArgs = {
  enabled: boolean;
  meetRtc: MeetRtc;
  /** The room's refs; usually the room state itself. */
  refs: {
    peerInboundSampleRef: RefObject<Map<string, PeerInboundSample>>;
    peerMediaHintRef: RefObject<Map<string, { camera: boolean; mic: boolean }>>;
    /**
     * Peers that announced their camera and mic. Their announcement wins over
     * the stats guess, so they are not polled at all.
     */
    peerDisclosedMediaRef: RefObject<ReadonlyMap<string, unknown>>;
  };
  refreshPeers: () => void;
  onEnterInCall: () => void;
};

export function useMeetInboundMediaHints({
  enabled,
  meetRtc,
  refs,
  refreshPeers,
  onEnterInCall,
}: UseMeetInboundMediaHintsArgs) {
  const { peerInboundSampleRef, peerMediaHintRef, peerDisclosedMediaRef } = refs;
  const refreshPeersRef = useRef(refreshPeers);
  const onEnterInCallRef = useRef(onEnterInCall);
  refreshPeersRef.current = refreshPeers;
  onEnterInCallRef.current = onEnterInCall;

  useEffect(() => {
    if (!enabled) {
      peerInboundSampleRef.current.clear();
      peerMediaHintRef.current.clear();
      refreshPeersRef.current();
      return;
    }

    onEnterInCallRef.current();
    let cancelled = false;

    const sampleTick = async () => {
      if (cancelled) return;
      const peerIds = meetRtc.getPeerIds();
      await Promise.all(
        peerIds.map(async (id) => {
          const pc = meetRtc.getPeerConnection(id);
          // A peer that announced its camera and mic needs no guess from stats.
          if (!pc || pc.connectionState !== "connected" || peerDisclosedMediaRef.current.has(id)) {
            peerInboundSampleRef.current.delete(id);
            peerMediaHintRef.current.delete(id);
            rtcDecodeHealth.forget(id);
            return;
          }
          try {
            const totals = await readInboundMediaTotals(pc);
            // The tile budget (#2815) reads the same report: no stats read of its own.
            rtcDecodeHealth.note(id, {
              decoded: totals.videoFramesDecoded,
              dropped: totals.videoFramesDropped,
            });
            const result = advancePeerInboundSample(
              peerInboundSampleRef.current.get(id),
              totals,
              Date.now(),
            );
            if (result.kind === "too-soon") return;
            peerInboundSampleRef.current.set(id, result.sample);
            if (result.mediaHint) {
              peerMediaHintRef.current.set(id, result.mediaHint);
            } else {
              peerMediaHintRef.current.delete(id);
            }
          } catch {
            // Ignore stats read failures.
          }
        }),
      );
      refreshPeersRef.current();
    };

    const intervalId = window.setInterval(() => {
      void sampleTick();
    }, 650);
    void sampleTick();

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [enabled, meetRtc, peerInboundSampleRef, peerMediaHintRef, peerDisclosedMediaRef]);
}
