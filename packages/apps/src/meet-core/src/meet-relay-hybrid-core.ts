/**
 * Hybrid forwarding (#2566), the part that runs in the relay's worker. Pure:
 * the worker feeds it encoded frames and gets back what to write, so the
 * rules are unit tested without a browser.
 *
 * Every camera receiver on a relay has a transform ("in"), and every relay
 * slot sender has one ("out"). The browsers drop a frame that is written from
 * one connection into a sender on another, so forwarding uses a carrier: the
 * slot sender encodes a cheap picture, and each of its own frames takes the
 * data of the next frame forwarded from the sender ("swap"). With nothing
 * queued the own frame is dropped.
 *
 * Per child:
 * - `pass`: the slot sender re-encodes the camera (#2562); own frames go out.
 * - `arming`: still re-encoded, waiting for the sender's next keyframe.
 * - `fwd`: own frames carry forwarded frames. From here the slot sender
 *   encodes the carrier, so an own frame is never sent as it is.
 * - `resync`: the child lost a frame; own frames are dropped until the
 *   sender's next keyframe.
 * - `leaving`: back to re-encoding; the slot's own encoder is asked for a
 *   keyframe, and forwarded frames go on until it makes one with the camera
 *   on the slot again (a keyframe of the carrier would show a grey frame).
 *
 * Watchdog: a child in `fwd` that got no forwarded frame for a
 * while is reported `stalled`; the main thread sends it back to re-encoding.
 */

export type HybridFrame = {
  type?: string;
  data: ArrayBuffer;
  getMetadata?: () => { mimeType?: string };
};

export type HybridKidMode = "pass" | "arming" | "fwd" | "resync" | "leaving";

export type HybridIo = {
  now: () => number;
  /** Ask the sender for a keyframe on the stream this relay receives. */
  requestKey: (src: string) => void;
  /** Make the carrier for `src` produce one own frame now. */
  tick: (src: string) => void;
  /** Ask the slot towards `kid` to encode a keyframe of its own. */
  ownKey: (kid: string) => void;
  /** A message to the main thread. */
  post: (message: HybridEvent) => void;
};

export type HybridEvent =
  | { type: "started"; kid: string; seq: number }
  | { type: "left"; kid: string }
  /** No forwarded frame went to this child for `watchdogMs`. */
  | { type: "stalled"; kid: string }
  /** The sender's codec differs from the slot's: this child is only re-encoded. */
  | { type: "codec"; kid: string };

export const HYBRID_TUNING = {
  /** A backlog this long is dropped, and the child waits for a keyframe. */
  maxQueue: 8,
  /** A backlog of at least this many frames counts as lagging. */
  lagQueue: 2,
  /** Lagging this long asks the sender for a keyframe to catch up at. */
  lagMs: 300,
  /** At most one catch-up keyframe request per sender this often. */
  lagKeyGapMs: 2000,
  /**
   * A child leaving forwarding passes own frames after this long without an
   * own keyframe. Until then the forwarded stream goes on, so the child keeps
   * a picture it can decode.
   */
  leaveTimeoutMs: 2000,
  /** While arming, ask the sender for a keyframe again this often (a request can get lost). */
  armRetryMs: 1000,
  /** Mode changes kept for the e2e and the measurement, newest last. */
  logSize: 40,
  /** A forwarded child that got no frame this long is reported stalled. */
  watchdogMs: 600,
  /** At most one extra carrier frame per sender this often, to drain a backlog. */
  extraTickMs: 8,
} as const;

type Item = { data: ArrayBuffer; key: boolean; mime: string | null };

type Kid = {
  src: string;
  mode: HybridKidMode;
  queue: Item[];
  modeAt: number;
  lagSince: number | null;
  askedAt: number;
  /** The main thread's number for the request that armed this child, echoed in `started`. */
  seq: number;
  /** Last forwarded frame out, or the start of forwarding. */
  outAt: number;
  /** The stall was reported; reset when the child forwards again. */
  stallSent: boolean;
  /** While leaving: the slot encodes the camera again, so its own keyframe is a real one. */
  cameraOn: boolean;
  stats: HybridKidStats;
};

export type HybridLogEntry = { at: number; kid: string; mode: HybridKidMode };

export type HybridKidStats = {
  forwarded: number;
  dropped: number;
  catchUps: number;
  keyRequests: number;
  plis: number;
  overflows: number;
  /** Ms from asking to forward to the first forwarded frame, or null. */
  firstMs: number | null;
};

function mimeOf(frame: HybridFrame): string | null {
  try {
    return frame.getMetadata?.().mimeType?.toLowerCase() ?? null;
  } catch {
    return null;
  }
}

export class HybridCore {
  private readonly inSrc = new Map<string, string>();
  private readonly outKid = new Map<string, string>();
  private readonly kids = new Map<string, Kid>();
  private readonly lastLagKey = new Map<string, number>();
  private readonly lastExtraTick = new Map<string, number>();
  private readonly inFrames = new Map<string, number>();
  private readonly log: HybridLogEntry[] = [];

  constructor(private readonly io: HybridIo) {}

  /** A camera receiver's transform belongs to `src` (null: to no one this tab relays for). */
  bindIn(tok: string, src: string | null): void {
    if (src === null) this.inSrc.delete(tok);
    else this.inSrc.set(tok, src);
  }

  /** A relay slot sender's transform is the one towards `kid`. */
  bindOut(tok: string, kid: string | null): void {
    for (const [other, id] of this.outKid)
      if (id === kid && other !== tok) this.outKid.delete(other);
    if (kid === null) this.outKid.delete(tok);
    else this.outKid.set(tok, kid);
  }

  /** Forward `src` to `kid` unchanged (`fw`), or re-encode for it. */
  setKid(kid: string, src: string, fw: boolean, seq = 0): void {
    const now = this.io.now();
    let state = this.kids.get(kid);
    if (state && state.src !== src) {
      this.kids.delete(kid);
      state = undefined;
    }
    if (!state) {
      state = {
        src,
        mode: "pass",
        queue: [],
        modeAt: now,
        lagSince: null,
        askedAt: Number.NEGATIVE_INFINITY,
        seq,
        outAt: now,
        stallSent: false,
        cameraOn: false,
        stats: {
          forwarded: 0,
          dropped: 0,
          catchUps: 0,
          keyRequests: 0,
          plis: 0,
          overflows: 0,
          firstMs: null,
        },
      };
      this.kids.set(kid, state);
    }
    if (fw && (state.mode === "pass" || state.mode === "leaving")) {
      // From `leaving` the slot still sends forwarded frames: wait for a keyframe again.
      this.setMode(state, "arming", now, kid);
      state.seq = seq;
      state.stats.firstMs = null;
      this.askKey(state);
    } else if (fw && state.mode === "arming") {
      state.seq = seq;
    } else if (!fw && state.mode === "arming") {
      this.setMode(state, "pass", now, kid);
    } else if (!fw && (state.mode === "fwd" || state.mode === "resync")) {
      this.setMode(state, "leaving", now, kid);
      state.cameraOn = false;
      this.io.ownKey(kid);
    }
  }

  /** The slot towards a leaving `kid` encodes the camera again. */
  cameraOn(kid: string): void {
    const state = this.kids.get(kid);
    if (state?.mode !== "leaving" || state.cameraOn) return;
    state.cameraOn = true;
    this.io.ownKey(kid);
  }

  /** Watchdog, run every few hundred ms: report forwarded children that got no frame. */
  check(): void {
    const now = this.io.now();
    for (const [kid, state] of this.kids) {
      // `resync` drops own frames on purpose until the keyframe, and before the
      // first forwarded frame the carrier may not exist yet: neither is a stall.
      if (state.mode !== "fwd" || state.stats.forwarded === 0) continue;
      if (state.stallSent || now - state.outAt < HYBRID_TUNING.watchdogMs) continue;
      state.stallSent = true;
      this.io.post({ type: "stalled", kid });
    }
  }

  dropKid(kid: string): void {
    this.kids.delete(kid);
  }

  mode(kid: string): HybridKidMode | null {
    return this.kids.get(kid)?.mode ?? null;
  }

  /** The child asked its relay slot for a keyframe (a PLI or FIR). */
  pli(kid: string): void {
    const state = this.kids.get(kid);
    if (!state) return;
    state.stats.plis += 1;
    if (state.mode !== "fwd" && state.mode !== "resync") return;
    this.setMode(state, "resync", this.io.now(), kid);
    this.askKey(state);
  }

  /**
   * Whether a camera receiver's frames are needed here: a child of its sender
   * is forwarded or waits to be. Otherwise the worker pipes them straight on.
   */
  needsIn(tok: string): boolean {
    const src = this.inSrc.get(tok);
    if (src === undefined) return false;
    for (const state of this.kids.values()) {
      if (state.src === src && state.mode !== "pass") return true;
    }
    return false;
  }

  /** A frame from a camera receiver; the caller writes it through to the decoder. */
  onIn(tok: string, frame: HybridFrame): void {
    const src = this.inSrc.get(tok);
    if (src === undefined) return;
    this.inFrames.set(src, (this.inFrames.get(src) ?? 0) + 1);
    const key = frame.type === "key";
    const now = this.io.now();
    let item: Item | null = null;
    let carried = false;
    for (const [kid, state] of this.kids) {
      if (state.src !== src || state.mode === "pass") continue;
      if (state.mode === "arming" || state.mode === "resync") {
        if (!key) {
          if (now - state.askedAt >= HYBRID_TUNING.armRetryMs) this.askKey(state);
          continue;
        }
        if (state.mode === "arming") this.io.post({ type: "started", kid, seq: state.seq });
        this.setMode(state, "fwd", now, kid);
      }
      if (key && state.queue.length > 0) {
        // Catch up: the carrier makes one frame per forwarded frame, so a
        // backlog never drains by itself. At a keyframe, jump to it.
        state.stats.catchUps += 1;
        state.queue.length = 0;
      }
      item ??= { data: frame.data.slice(0), key, mime: mimeOf(frame) };
      state.queue.push(item);
      if (state.queue.length > HYBRID_TUNING.maxQueue) {
        state.queue.length = 0;
        state.stats.overflows += 1;
        this.setMode(state, "resync", now, kid);
        this.askKey(state);
        continue;
      }
      this.noteLag(state);
      carried = true;
    }
    if (carried) this.io.tick(src);
  }

  /** An own frame from a relay slot sender: returns what to send, or null to drop it. */
  onOut(tok: string, own: HybridFrame): HybridFrame | null {
    const kid = this.outKid.get(tok);
    const state = kid === undefined ? undefined : this.kids.get(kid);
    if (!state || kid === undefined || state.mode === "pass") return own;
    const now = this.io.now();
    if (state.mode === "arming") return own;
    if (state.mode === "resync") {
      state.stats.dropped += 1;
      return null;
    }
    if (state.mode === "leaving") {
      const ownKey = own.type === "key" && state.cameraOn;
      if (ownKey || now - state.modeAt > HYBRID_TUNING.leaveTimeoutMs) {
        this.setMode(state, "pass", now, kid);
        state.queue.length = 0;
        this.io.post({ type: "left", kid });
        return own;
      }
    }
    const item = state.queue.shift();
    if (!item) {
      state.stats.dropped += 1;
      return null;
    }
    const ownMime = mimeOf(own);
    if (item.mime && ownMime && item.mime !== ownMime) {
      // Only reachable while the slot still re-encodes: a carrier frame is never sent as is.
      this.setMode(state, "pass", now, kid);
      state.queue.length = 0;
      this.io.post({ type: "codec", kid });
      return own;
    }
    own.data = item.data.slice(0);
    state.stats.forwarded += 1;
    state.outAt = now;
    if (state.stats.firstMs === null) state.stats.firstMs = Math.round(now - state.modeAt);
    if (state.queue.length > 0) this.extraTick(state.src, now);
    this.noteLag(state);
    return own;
  }

  stats(): {
    kids: Record<string, HybridKidStats & { mode: HybridKidMode; queue: number }>;
    inFrames: Record<string, number>;
    log: HybridLogEntry[];
  } {
    const kids: Record<string, HybridKidStats & { mode: HybridKidMode; queue: number }> =
      Object.create(null);
    for (const [kid, state] of this.kids) {
      kids[kid] = { ...state.stats, mode: state.mode, queue: state.queue.length };
    }
    return { kids, inFrames: Object.fromEntries(this.inFrames), log: [...this.log] };
  }

  private setMode(state: Kid, mode: HybridKidMode, now: number, kid: string): void {
    if (state.mode !== mode) {
      this.log.push({ at: Math.round(now), kid, mode });
      if (this.log.length > HYBRID_TUNING.logSize) this.log.shift();
    }
    if (mode !== "leaving" && mode !== "fwd") state.queue.length = 0;
    // `firstMs` counts from asking to forward, not from the keyframe that started it.
    if (mode !== "fwd" || state.mode === "resync") state.modeAt = now;
    if (mode === "fwd" && state.mode === "arming") {
      state.outAt = now;
      state.stallSent = false;
    }
    state.mode = mode;
    state.lagSince = null;
  }

  private askKey(state: Kid): void {
    state.askedAt = this.io.now();
    state.stats.keyRequests += 1;
    this.io.requestKey(state.src);
  }

  /** A backlog that stays asks for a keyframe to catch up at, at most every 2 s per sender. */
  private noteLag(state: Kid): void {
    if (state.mode !== "fwd" || state.queue.length < HYBRID_TUNING.lagQueue) {
      state.lagSince = null;
      return;
    }
    const now = this.io.now();
    state.lagSince ??= now;
    if (now - state.lagSince < HYBRID_TUNING.lagMs) return;
    const last = this.lastLagKey.get(state.src) ?? Number.NEGATIVE_INFINITY;
    if (now - last < HYBRID_TUNING.lagKeyGapMs) return;
    this.lastLagKey.set(state.src, now);
    state.lagSince = null;
    this.askKey(state);
  }

  private extraTick(src: string, now: number): void {
    const last = this.lastExtraTick.get(src) ?? Number.NEGATIVE_INFINITY;
    if (now - last < HYBRID_TUNING.extraTickMs) return;
    this.lastExtraTick.set(src, now);
    this.io.tick(src);
  }
}
