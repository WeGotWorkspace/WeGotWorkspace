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
 * Measures the audio send per link from its `bytesSent` counter, timed by the
 * report's own timestamp. A link with no reading yet counts as one Opus stream
 * while the microphone is on.
 */
export class MeetAudioSendMeter {
  private last = new WeakMap<RTCPeerConnection, { at: number; bytes: number }>();
  private rates = new WeakMap<RTCPeerConnection, number>();
  private reserve = 0;

  /** Audio bps to reserve, from the last `sample`. */
  reserveBps(): number {
    return this.reserve;
  }

  /** Samples the host's connected links. */
  sampleHost(host: Pick<MeetRelayTreeHost, "peerIds" | "pc" | "micOn" | "stats">) {
    const links = host.peerIds().map((id) => host.pc(id));
    return this.sample(
      links.filter((pc) => linkConnected(pc)) as RTCPeerConnection[],
      host.micOn?.() ?? false,
      host.stats.audioSent ?? (async () => null),
    );
  }

  async sample(
    links: readonly RTCPeerConnection[],
    micOn: boolean,
    read: (pc: RTCPeerConnection) => Promise<{ bytes: number; at: number } | null>,
  ): Promise<void> {
    let total = 0;
    for (const pc of links) {
      let reading: { bytes: number; at: number } | null;
      try {
        reading = await read(pc);
      } catch {
        reading = null;
      }
      const before = this.last.get(pc);
      if (reading) this.last.set(pc, reading);
      const measured =
        reading && before && reading.at > before.at && reading.bytes >= before.bytes
          ? ((reading.bytes - before.bytes) * 8 * 1000) / (reading.at - before.at)
          : null;
      // The same report again (a shared report younger than its max age): keep the last rate.
      const kept = reading && before && reading.at === before.at ? this.rates.get(pc) : undefined;
      total += measured ?? kept ?? (micOn ? AUDIO_RESERVE_TUNING.opusBps : 0);
      if (measured !== null) this.rates.set(pc, measured);
    }
    this.reserve = total;
  }
}

/** The budget left for video once the audio reserve is taken off; null stays null. */
export function videoBudgetBps(budgetBps: number | null, audioBps: number): number | null {
  return budgetBps === null ? null : Math.max(0, budgetBps - audioBps);
}
