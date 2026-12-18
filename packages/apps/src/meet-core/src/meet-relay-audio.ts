import { linkConnected, type MeetRelayTreeHost } from "@/meet-core/src/meet-relay-host";

/**
 * A weak device's audio reserve (#2839): what its microphone sends to every
 * peer comes off the uplink budget before video is planned, so the planned
 * video plus the audio stays within it.
 */
export const AUDIO_RESERVE_TUNING = {
  /** One Opus stream when nothing is measured yet, in bps. */
  opusBps: 24_000,
} as const;

/**
 * Measures the audio send per link from its `bytesSent` counter. A link with
 * no reading yet counts as one Opus stream while the microphone is on.
 */
export class MeetAudioSendMeter {
  private last = new WeakMap<RTCPeerConnection, { at: number; bytes: number }>();
  private reserve = 0;

  /** Audio bps to reserve, from the last `sample`. */
  reserveBps(): number {
    return this.reserve;
  }

  /** Samples the host's connected links. */
  sampleHost(host: Pick<MeetRelayTreeHost, "peerIds" | "pc" | "clock" | "micOn" | "stats">) {
    const links = host.peerIds().map((id) => host.pc(id));
    return this.sample(
      links.filter((pc) => linkConnected(pc)) as RTCPeerConnection[],
      host.clock.now(),
      host.micOn?.() ?? false,
      host.stats.audioBytesSent ?? (async () => null),
    );
  }

  async sample(
    links: readonly RTCPeerConnection[],
    now: number,
    micOn: boolean,
    read: (pc: RTCPeerConnection) => Promise<number | null>,
  ): Promise<void> {
    let total = 0;
    for (const pc of links) {
      let bytes: number | null;
      try {
        bytes = await read(pc);
      } catch {
        bytes = null;
      }
      const before = this.last.get(pc);
      if (bytes !== null) this.last.set(pc, { at: now, bytes });
      const measured =
        bytes !== null && before && now > before.at && bytes >= before.bytes
          ? ((bytes - before.bytes) * 8 * 1000) / (now - before.at)
          : null;
      total += measured ?? (micOn ? AUDIO_RESERVE_TUNING.opusBps : 0);
    }
    this.reserve = total;
  }
}

/** The budget left for video once the audio reserve is taken off; null stays null. */
export function videoBudgetBps(budgetBps: number | null, audioBps: number): number | null {
  return budgetBps === null ? null : Math.max(0, budgetBps - audioBps);
}
