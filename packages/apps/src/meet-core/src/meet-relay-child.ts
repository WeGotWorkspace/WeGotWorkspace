import { FramesSlowWatch, framesStallTimeoutMs } from "@/lib/rtc/frames/frames-recovery";
import { relaySlotOf } from "@/lib/rtc/session/media-send-slots";
import { meetRelayFrame, type MeetRelayDirectWhy } from "@/lib/rtc/session/meet-relay-frames";
import { linkConnected, type MeetRelayTreeHost } from "@/meet-core/src/meet-relay-host";
import { MEET_RELAY_TUNING } from "@/meet-core/src/meet-relay-plan";

/**
 * Frames carrier (#2634): what the child shows of a sender through a relay
 * as encoded frames. Null while the relay announced no stream for that sender.
 */
export type MeetRelayFramesSource = {
  progress(
    sender: string,
    relay: string,
  ): {
    frames: number;
    /**
     * The sender's frames the decoded ones stand for (their seq steps, #2727);
     * grows faster than `frames` while the relay thins the stream for this link.
     */
    sent?: number;
    track: MediaStreamTrack | null;
    kind?: "camera" | "share";
  } | null;
  /** The child no longer takes `sender` through a relay: stop decoding it. */
  release(sender: string): void;
  /**
   * The link to `sender`'s relay could not carry its frames (#2638): the
   * small rung (`"small"`), or direct video (`"direct"`) when the small rung
   * is what this tab gets already. Absent: direct video.
   */
  slow?(sender: string): "small" | "direct";
};

type RelayedRead = {
  carrier: "rtp" | "frames";
  frames: number;
  /** Frames only: the sender's frames those stand for. */
  sent?: number;
  track: MediaStreamTrack | null;
  /** Frames only: camera or share (#2639). */
  kind?: "camera" | "share";
};

/** At most this many slow-watch samples per child tick (a tick is 200 ms). */
const SLOW_SAMPLES_MAX = 60;

/** How long a child keeps showing frames after the tree ended, while direct video resumes. */
export const MEET_RELAY_FRAMES_TAIL_MS = 2000;

type ChildState = {
  relay: string;
  viaAt: number;
  /**
   * The start timeout counts from here, once the link to the relay is up:
   * `relay-via`, or when that link came up after it, and once more when the
   * relay's frames stream shows up (#2728). `startMaxMs` from `viaAt` caps it.
   */
  startAt: number;
  /** The link to the relay was connected at `relay-via` or since. */
  linkSeen: boolean;
  /** Which carrier the counts below come from; null until first read. */
  carrier: "rtp" | "frames" | null;
  /** Frames decoded on the relay slot when `relay-via` came; -1 until first read. */
  baseline: number;
  lastFrames: number;
  /** Frames only: `sent` at the last read, for the slow watch. */
  lastSent: number;
  lastProgressAt: number;
  /**
   * No progress for this long is a stall: 1 s on RTP, 0.9–1.2 s drawn per
   * frames stream (#2635), so a relay's children do not all fall back at once.
   */
  stallMs: number;
  /**
   * Frames only: a camera link under a quarter of the frame rate for 3 s
   * falls back too. A share has none: it sends 8 fps or fewer, and a slow
   * link thins it to 2 fps by design (#2639).
   */
  slow: FramesSlowWatch | null;
  /** Frames only: what the stream carries, as last read; its stall timeout follows it. */
  kind: "camera" | "share" | null;
  swapped: boolean;
  directTrack: MediaStreamTrack | null;
  relayedTrack: MediaStreamTrack | null;
  /**
   * Frames mode, tree ended (`relay-via` null): when, and the direct
   * receiver's decoded count then. The child swaps back once direct video
   * decodes again, or after 2 s.
   */
  ending: { at: number; direct: number } | null;
};

/**
 * Child role (#2562): show a sender's camera from the relay that sender
 * named. The tile keeps showing the sender; only the track inside the
 * sender's stream changes, after relayed frames decode. Falls back to direct
 * video on a 1 s stall, a relay link that is down, or no start within 5 s
 * (counted from when the relay link is up, and again from when its frames
 * stream shows up; at most 15 s after `relay-via`), and then ignores relay
 * roles for that sender for 30 s.
 */
export class MeetRelayChild {
  private readonly states = new Map<string, ChildState>();
  /** Senders held direct after a fallback: until when, and why it fell back. */
  private readonly holdUntil = new Map<string, { until: number; why: MeetRelayDirectWhy }>();
  private ticking = false;

  constructor(
    private readonly host: MeetRelayTreeHost,
    private readonly frames: MeetRelayFramesSource | null = null,
  ) {}

  /** The relay `sender` named for this tab, also while frames end: the only one trusted for it. */
  relayOf(sender: string): string | null {
    return this.states.get(sender)?.relay ?? null;
  }

  /** For tests and the e2e: sender → relay this tab shows it through. */
  served(): Record<string, { relay: string; swapped: boolean }> {
    return Object.fromEntries(
      [...this.states].map(([sender, state]) => [
        sender,
        { relay: state.relay, swapped: state.swapped },
      ]),
    );
  }

  /** `relay-via` from `sender`, over the sender's own connection. */
  onVia(sender: string, relay: string | null): void {
    const state = this.states.get(sender);
    if (relay === null) {
      if (state?.swapped && state.carrier === "frames" && !state.ending) {
        // Make before break: keep the frames until direct video runs again.
        state.ending = { at: this.host.clock.now(), direct: -1 };
        return;
      }
      if (state) this.end(sender, state);
      return;
    }
    const now = this.host.clock.now();
    const hold = this.holdUntil.get(sender);
    if (hold && hold.until > now) {
      // Held direct after a fallback the sender may not have heard of (its relay
      // left first): say so, or the sender counts this tab as served and never
      // sends this via again. The reason is the fallback's own, not a new start (#2728).
      if (relay !== sender && relay !== this.host.myId()) this.refuse(sender, relay, hold.why);
      return;
    }
    if (relay === sender || relay === this.host.myId()) return;
    if (!this.host.peerIds().includes(relay)) return;
    if (state?.relay === relay && !state.ending) {
      // The sender sends `relay-via` again until it hears `relay-ok` (#2729): say it again.
      if (state.swapped) this.host.send(sender, meetRelayFrame({ t: "relay-ok", relay }));
      return;
    }
    if (state) this.end(sender, state);
    this.states.set(sender, {
      relay,
      viaAt: now,
      startAt: now,
      linkSeen: linkConnected(this.host.pc(relay)),
      carrier: null,
      baseline: -1,
      lastFrames: -1,
      lastSent: 0,
      lastProgressAt: now,
      stallMs: MEET_RELAY_TUNING.stallMs,
      slow: null,
      kind: null,
      swapped: false,
      directTrack: null,
      relayedTrack: null,
      ending: null,
    });
  }

  peerLeft(remoteId: string): void {
    if (this.states.has(remoteId)) this.frames?.release(remoteId);
    this.states.delete(remoteId);
    this.holdUntil.delete(remoteId);
    for (const [sender, state] of [...this.states]) {
      if (state.relay === remoteId) this.fallBack(sender, state, "link");
    }
  }

  stop(): void {
    for (const [sender, state] of [...this.states]) this.end(sender, state);
    this.states.clear();
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      for (const [sender, state] of [...this.states]) await this.check(sender, state);
    } finally {
      this.ticking = false;
    }
  }

  private async check(sender: string, state: ChildState): Promise<void> {
    if (state.ending) {
      await this.checkEnding(sender, state);
      return;
    }
    const pc = this.host.pc(state.relay);
    const connected = linkConnected(pc);
    const read = await this.readRelayed(sender, state.relay, pc);
    if (this.states.get(sender) !== state) return;
    const now = this.host.clock.now();
    const frames = read?.frames ?? 0;
    const sent = read?.sent ?? frames;
    if (connected && !state.linkSeen) {
      // The link to the relay came up after `relay-via` (call start): the start counts from now.
      state.linkSeen = true;
      state.startAt = now;
    }
    if (read?.carrier === "frames" && state.carrier !== "frames" && !state.swapped) {
      // A frames stream is new for this via: everything it shows counts, and
      // its first keyframe gets the whole start timeout from now (#2728).
      state.startAt = now;
      state.carrier = "frames";
      state.baseline = 0;
      state.lastFrames = frames;
      state.lastSent = sent;
      this.watchKind(state, read.kind ?? "camera");
      if (frames > 0) state.lastProgressAt = now;
    } else if (
      read?.carrier === "frames" &&
      state.carrier === "frames" &&
      read.kind !== undefined &&
      read.kind !== state.kind
    ) {
      // Camera to share or back (#2639): a new stream with its own timeout, timed from now.
      this.watchKind(state, read.kind);
      state.lastFrames = frames;
      state.lastSent = sent;
      state.lastProgressAt = now;
    } else if (state.baseline < 0) {
      state.carrier = read?.carrier ?? null;
      state.baseline = frames;
      state.lastFrames = frames;
      state.lastSent = sent;
    } else if (state.carrier === "frames" && frames < state.lastFrames) {
      // The decoder started over (a new stream from the relay): count from here.
      state.lastFrames = frames;
      state.lastSent = sent;
    } else if (frames > state.lastFrames) {
      // One sample per frame shown since the last tick, for the slow watch, each
      // with its share of the sender's frames over that time (#2727).
      const shown = frames - state.lastFrames;
      const each = read?.sent === undefined ? 1 : Math.max(0, sent - state.lastSent) / shown;
      for (let n = Math.min(shown, SLOW_SAMPLES_MAX); n > 0; n -= 1) {
        state.slow?.shown(now, each);
      }
      state.lastFrames = frames;
      state.lastSent = sent;
      state.lastProgressAt = now;
    }
    if (!state.swapped) {
      if (!pc) this.fallBack(sender, state, "link");
      else if (read?.track && connected && frames > state.baseline) {
        this.swapIn(sender, state, read.track);
      } else if (
        (state.linkSeen && now - state.startAt > MEET_RELAY_TUNING.startTimeoutMs) ||
        now - state.viaAt > MEET_RELAY_TUNING.startMaxMs
      ) {
        this.fallBack(sender, state, "start");
      }
      return;
    }
    if (read?.track && read.track !== state.relayedTrack && frames > 0) {
      this.retrack(sender, state, read.track);
    }
    if (!connected) this.fallBack(sender, state, "link");
    else if (now - state.lastProgressAt > state.stallMs) this.fallBack(sender, state, "stall");
    else if (state.slow?.tick(now)) {
      // A slow link moves to the small rung first (#2638); already there, direct
      // video, never a frozen picture.
      if (this.frames?.slow?.(sender) === "small") state.slow.reset(now);
      else this.fallBack(sender, state, "stall");
    } else if (read?.track) this.keepSwapped(sender, state, read.track);
  }

  /**
   * After the swap the tile must keep showing `relayed` (#2729). A later
   * `ontrack` adds the sender's direct track back to its stream, and the
   * direct link is paused: the tile would freeze while frames still decode.
   * A new decoder output track replaces the old one the same way.
   */
  private keepSwapped(sender: string, state: ChildState, relayed: MediaStreamTrack): void {
    const stream = this.host.remoteStream(sender);
    if (!stream) return;
    const video = stream.getVideoTracks();
    if (video.length === 1 && video[0] === relayed) return;
    for (const track of video) if (track !== relayed) stream.removeTrack(track);
    if (!video.includes(relayed)) stream.addTrack(relayed);
    state.relayedTrack = relayed;
    this.host.rebind(stream);
  }

  /** The stall timeout and slow watch of a frames stream of this kind. */
  private watchKind(state: ChildState, kind: "camera" | "share"): void {
    state.kind = kind;
    state.stallMs = framesStallTimeoutMs(kind);
    state.slow = kind === "share" ? null : new FramesSlowWatch({ onSlow: () => {} });
  }

  /** The relay's stream started over on a new track: show that one instead. */
  private retrack(sender: string, state: ChildState, relayed: MediaStreamTrack): void {
    const stream = this.host.remoteStream(sender);
    if (!stream) return;
    if (state.relayedTrack) stream.removeTrack(state.relayedTrack);
    if (!stream.getTracks().includes(relayed)) stream.addTrack(relayed);
    state.relayedTrack = relayed;
    this.host.rebind(stream);
  }

  /** What the relay shows of `sender`: its frames stream when it announced one, else the slot. */
  private async readRelayed(
    sender: string,
    relay: string,
    pc: RTCPeerConnection | null,
  ): Promise<RelayedRead | null> {
    const framesIn = this.frames?.progress(sender, relay) ?? null;
    if (framesIn) return { carrier: "frames", ...framesIn };
    const slot = pc ? relaySlotOf(pc) : null;
    if (!slot) return null;
    let frames = 0;
    try {
      frames = await this.host.stats.framesDecoded(slot.receiver);
    } catch {
      frames = 0;
    }
    return { carrier: "rtp", frames, track: slot.receiver.track };
  }

  /** Frames mode after the tree ended: swap back once direct video decodes, or after 2 s. */
  private async checkEnding(sender: string, state: ChildState): Promise<void> {
    const ending = state.ending;
    if (!ending) return;
    const receiver = this.directReceiverOf(sender);
    let direct = 0;
    if (receiver) {
      try {
        direct = await this.host.stats.framesDecoded(receiver);
      } catch {
        direct = 0;
      }
    }
    if (this.states.get(sender) !== state || state.ending !== ending) return;
    const now = this.host.clock.now();
    if (ending.direct < 0) {
      ending.direct = direct;
      if (now - ending.at <= MEET_RELAY_FRAMES_TAIL_MS) return;
    }
    if (direct > ending.direct || now - ending.at > MEET_RELAY_FRAMES_TAIL_MS) {
      this.end(sender, state);
    }
  }

  private swapIn(sender: string, state: ChildState, relayed: MediaStreamTrack): void {
    const stream = this.host.remoteStream(sender);
    if (!stream) return;
    const direct = stream.getVideoTracks().filter((track) => track !== relayed);
    for (const track of direct) stream.removeTrack(track);
    if (!stream.getTracks().includes(relayed)) stream.addTrack(relayed);
    state.directTrack = direct[0] ?? null;
    state.relayedTrack = relayed;
    state.swapped = true;
    state.lastProgressAt = this.host.clock.now();
    state.slow?.reset(state.lastProgressAt);
    this.host.rebind(stream);
    this.host.send(sender, meetRelayFrame({ t: "relay-ok", relay: state.relay }));
  }

  /** The sender's own camera receiver on its direct link. */
  private directReceiverOf(sender: string): RTCRtpReceiver | null {
    const pc = this.host.pc(sender);
    if (!pc) return null;
    const slot = relaySlotOf(pc);
    const transceiver = pc
      .getTransceivers()
      .find((candidate) => candidate !== slot && candidate.receiver.track?.kind === "video");
    return transceiver?.receiver ?? null;
  }

  /** The sender's own camera track, when the swap kept no reference. */
  private directTrackOf(sender: string): MediaStreamTrack | null {
    return this.directReceiverOf(sender)?.track ?? null;
  }

  /** Stop taking `sender` through its relay: swap back and stop decoding its frames. */
  private end(sender: string, state: ChildState): void {
    this.swapBack(sender, state);
    if (this.states.get(sender) === state) this.states.delete(sender);
    this.frames?.release(sender);
  }

  private swapBack(sender: string, state: ChildState): void {
    if (!state.swapped) return;
    state.swapped = false;
    const stream = this.host.remoteStream(sender);
    if (!stream) return;
    const direct = state.directTrack ?? this.directTrackOf(sender);
    if (state.relayedTrack) stream.removeTrack(state.relayedTrack);
    if (direct && !stream.getTracks().includes(direct)) stream.addTrack(direct);
    this.host.rebind(stream);
  }

  private fallBack(sender: string, state: ChildState, why: MeetRelayDirectWhy): void {
    this.end(sender, state);
    this.holdUntil.set(sender, { until: this.host.clock.now() + MEET_RELAY_TUNING.holdMs, why });
    this.refuse(sender, state.relay, why);
  }

  /** `relay-direct` to the sender and the relay: this tab stays on direct video. */
  private refuse(sender: string, relay: string, why: MeetRelayDirectWhy): void {
    const frame = meetRelayFrame({ t: "relay-direct", why, sender });
    this.host.send(sender, frame);
    this.host.send(relay, frame);
  }
}
