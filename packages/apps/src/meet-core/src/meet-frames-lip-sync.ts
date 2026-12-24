import {
  framesAudioExtraMs,
  framesSyncBrowser,
  FramesAudioSync,
  type FramesAudioReceiver,
} from "@/lib/rtc/frames/frames-audio-sync";
import { FramesClock } from "@/lib/rtc/frames/frames-clock";
import type { FramesSyncReport } from "@/lib/rtc/frames/frames-sync";

/**
 * Lip sync on the frames carrier's receive path (#2636, spec "Lip sync"). One
 * entry per sender whose frames this tab decodes:
 *
 * - a `FramesClock` to that sender: pings go on `vctl` over this tab's OWN
 *   link to the sender, also when its frames come through a relay (relays
 *   never touch capture times);
 * - a `FramesAudioSync` on the sender's audio receiver of the direct
 *   connection: how late its audio plays, and a hold on it where video is the
 *   slower one.
 *
 * About once a second `poll` hands both to the stream's decoder
 * (`setSync`) and holds audio back to the decoder's video delay. Without a
 * pong yet, frames show as soon as they decode.
 */

/** The decoder side of one received stream (`FramesVideoIn` fits). */
export type MeetLipSyncVideo = {
  setSync(offset: number | null, audio: number | null): void;
  readonly syncReport: FramesSyncReport | null;
};

export type MeetFramesLipSyncHost = {
  /** This page's wall clock, ms (`framesWallNow`). */
  wallNow: () => number;
  /** Send `text` on `vctl` of this tab's own link to `sender`; false while there is none. */
  sendControl: (sender: string, text: string) => boolean;
  /** The sender's audio receiver on the direct connection, or null. */
  audioReceiver: (sender: string) => FramesAudioReceiver | null;
  /** Extra audio delay the stats leave out, ms (per browser, plus output latency). */
  extraMs: () => number;
};

/** What the debug stats show per sender. */
export type MeetLipSyncReport = {
  /** Sender clock minus this one, ms; null until the first pong. */
  offset: number | null;
  rtt: number | null;
  /** Audio delay measured, ms. */
  audio: number | null;
  /** `jitterBufferTarget` set to hold audio back, ms; null when left alone. */
  held: number | null;
  /** The decoder's state; `lipSync` < 0 means video ahead of audio. */
  sync: FramesSyncReport | null;
};

type Entry = {
  clock: FramesClock;
  audio: FramesAudioSync | null;
  receiver: FramesAudioReceiver | null;
};

export class MeetFramesLipSync {
  private readonly entries = new Map<string, Entry>();
  private polling = false;

  constructor(private readonly host: MeetFramesLipSyncHost) {}

  /** Frames of `sender` are decoded here now. */
  track(sender: string): void {
    if (this.entries.has(sender)) return;
    this.entries.set(sender, { clock: new FramesClock(), audio: null, receiver: null });
  }

  /** No longer decoding `sender`: let its audio go back to the browser's own buffer. */
  untrack(sender: string): void {
    const entry = this.entries.get(sender);
    if (!entry) return;
    this.entries.delete(sender);
    releaseHold(entry);
  }

  stop(): void {
    for (const sender of [...this.entries.keys()]) this.untrack(sender);
  }

  /** From the carrier's timer; each clock sends at most one ping per interval. */
  ping(): void {
    const now = this.host.wallNow();
    for (const [sender, entry] of this.entries) {
      entry.clock.expire(now);
      const text = entry.clock.ping(now);
      // No open link yet: try again on the next tick, not a whole interval later.
      if (text && !this.host.sendControl(sender, text)) entry.clock.unsent(now);
    }
  }

  /** A pong on the link to `sender`. Ignored unless it answers a ping of ours. */
  pong(sender: string, a: number, b: number): void {
    this.entries.get(sender)?.clock.pong(a, b, this.host.wallNow());
  }

  /** About once a second: measure audio, hand both delays to each decoder, hold audio back. */
  async poll(video: (sender: string) => MeetLipSyncVideo | null): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      for (const [sender, entry] of [...this.entries]) {
        const stream = video(sender);
        if (!stream) continue;
        this.bindAudio(sender, entry);
        const audio = entry.audio ? await entry.audio.poll(entry.clock.rtt) : null;
        if (this.entries.get(sender) !== entry) continue;
        stream.setSync(entry.clock.offset, audio);
        entry.audio?.holdFor(stream.syncReport?.video ?? null);
      }
    } finally {
      this.polling = false;
    }
  }

  report(sender: string, video: MeetLipSyncVideo | null): MeetLipSyncReport | null {
    const entry = this.entries.get(sender);
    if (!entry) return null;
    return {
      offset: entry.clock.offset,
      rtt: entry.clock.rtt,
      audio: entry.audio?.delay ?? null,
      held: entry.audio?.heldMs ?? null,
      sync: video?.syncReport ?? null,
    };
  }

  /** The audio receiver can change with a new connection: measure the current one. */
  private bindAudio(sender: string, entry: Entry): void {
    const receiver = this.host.audioReceiver(sender);
    if (receiver === entry.receiver) return;
    releaseHold(entry);
    entry.receiver = receiver;
    entry.audio = receiver ? new FramesAudioSync({ receiver, extraMs: this.host.extraMs }) : null;
  }
}

function releaseHold(entry: Entry): void {
  if (!entry.receiver || entry.audio?.heldMs == null) return;
  try {
    entry.receiver.jitterBufferTarget = null;
  } catch {
    // A receiver that went with its connection.
  }
}

/** The extra audio delay of this browser: its correction, plus the output latency where known. */
export function browserAudioExtraMs(outputLatency: number | null = null): number {
  const nav = globalThis.navigator as
    (Navigator & { userAgentData?: { brands?: readonly { brand: string }[] } }) | undefined;
  const browser = framesSyncBrowser(nav?.userAgent ?? "", nav?.userAgentData?.brands ?? []);
  return framesAudioExtraMs(browser, outputLatency);
}

/** The audio receiver of `pc`'s first live audio track. */
export function audioReceiverOf(pc: RTCPeerConnection | null): RTCRtpReceiver | null {
  if (!pc) return null;
  return pc.getReceivers().find((receiver) => receiver.track?.kind === "audio") ?? null;
}
