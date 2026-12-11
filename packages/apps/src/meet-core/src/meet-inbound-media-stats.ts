import { sharedPeerStats } from "@/lib/rtc/stats";

export type InboundMediaTotals = {
  videoBytes: number;
  audioBytes: number;
  videoFramesDecoded: number;
  /** Video frames dropped before decode or not shown in time (#2815 tile budget). */
  videoFramesDropped: number;
  /** Sum of `totalAudioEnergy` across audio inbound-rtp reports when the stat exists. */
  audioEnergy: number | null;
};

/** Aggregate inbound RTP counters for heuristic remote camera/mic indicators. */
export async function readInboundMediaTotals(pc: RTCPeerConnection): Promise<InboundMediaTotals> {
  const stats = await sharedPeerStats(pc);
  let videoBytes = 0;
  let audioBytes = 0;
  let videoFramesDecoded = 0;
  let videoFramesDropped = 0;
  let audioEnergySum = 0;
  let sawAudioEnergy = false;

  stats.forEach((report) => {
    if (report.type !== "inbound-rtp") return;
    const r = report as {
      kind?: string;
      bytesReceived?: number;
      framesDecoded?: number;
      framesDropped?: number;
      totalAudioEnergy?: number;
    };
    if (r.kind === "video") {
      videoBytes += r.bytesReceived ?? 0;
      videoFramesDecoded += r.framesDecoded ?? 0;
      videoFramesDropped += r.framesDropped ?? 0;
    } else if (r.kind === "audio") {
      audioBytes += r.bytesReceived ?? 0;
      if (typeof r.totalAudioEnergy === "number") {
        audioEnergySum += r.totalAudioEnergy;
        sawAudioEnergy = true;
      }
    }
  });

  return {
    videoBytes,
    audioBytes,
    videoFramesDecoded,
    videoFramesDropped,
    audioEnergy: sawAudioEnergy ? audioEnergySum : null,
  };
}
