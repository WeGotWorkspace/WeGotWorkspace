// One incoming video stream (spike #2567): order, check, decode, hold, show.
//
// - Frames arrive unordered (deltas) or late (keyframes, reliable). They are decoded
//   in seq order. A missing seq is waited for at most `gapWaitMs`, then skipped.
// - A frame is decodable if it is a keyframe or the frame it needs (`ref`) was
//   decoded. A lost T2 costs one frame; a lost T0 breaks the chain until the next
//   keyframe, which is asked for (`onBroken`).
// - Jitter buffer and lip sync: a decoded frame is shown at
//   capture time (sender clock -> local clock) + `target`. `target` follows
//   max(video need, audio delay): video need is the p90 of capture-to-decoded over
//   the last 2 s; audio delay comes from the WebRTC audio receiver's stats
//   (`setAudioDelay`). So video waits for audio when audio is slower. When video
//   is the slower one, the caller can raise the audio receiver's jitterBufferTarget.

import { CODECS } from "./wire.js";

export class Receiver {
  constructor(renderer, { onBroken, gapWaitMs = 40, extraMs = 0 } = {}) {
    this.renderer = renderer;
    this.onBroken = onBroken ?? (() => {});
    this.gapWaitMs = gapWaitMs;
    this.extraMs = extraMs;
    this.pending = new Map(); // seq -> frame (not yet decoded)
    this.next = -1; // next seq to decode
    this.gapSince = 0;
    this.decoded = new Set();
    this.broken = true; // until the first keyframe
    this.decoder = null;
    this.codec = null;
    this.held = []; // decoded VideoFrames waiting for their time
    this.clockOffset = 0; // local wall - sender wall
    this.audioDelay = null;
    this.target = 80;
    this.need = [];
    this.stats = {
      frames: 0,
      keys: 0,
      decoded: 0,
      shown: 0,
      undecodable: 0,
      late: 0,
      skippedGaps: 0,
      broken: 0,
      decodeMs: 0,
      decodeErrors: 0,
      recoveries: [],
      target: [],
    };
    this.brokenAt = performance.now();
    this.decStart = new Map();
    this.timer = setInterval(() => this.tick(), 4);
  }

  setClockOffset(ms) {
    this.clockOffset = ms;
  }

  setAudioDelay(ms) {
    this.audioDelay = ms;
  }

  /** A complete frame from the wire. */
  push(frame) {
    this.stats.frames++;
    if (frame.key) this.stats.keys++;
    if (this.next !== -1 && frame.seq < this.next && !frame.key) return;
    if (frame.key && (this.broken || frame.seq > this.next)) {
      // Start (or restart) at a keyframe: drop everything older.
      for (const s of [...this.pending.keys()]) if (s < frame.seq) this.pending.delete(s);
      if (this.broken || this.next === -1) this.next = frame.seq;
    }
    this.pending.set(frame.seq, frame);
    this.pump();
  }

  ensureDecoder(frame) {
    const codec = CODECS[frame.codec];
    if (this.decoder && this.codec === codec && this.decoder.state === "configured") return;
    this.decoder?.close?.();
    this.codec = codec;
    this.decoder = new VideoDecoder({
      output: (vf) => this.decodedFrame(vf),
      error: (e) => {
        this.stats.decodeErrors++;
        console.warn("decoder", e);
        this.decoder = null;
        this.breakChain();
      },
    });
    this.decoder.configure({ codec, optimizeForLatency: true });
  }

  breakChain() {
    if (!this.broken) {
      this.broken = true;
      this.stats.broken++;
      this.brokenAt = performance.now();
    }
    this.onBroken();
  }

  pump(now = performance.now()) {
    while (this.pending.size) {
      if (this.next === -1) {
        // Nothing decoded yet: wait for a keyframe.
        const key = [...this.pending.values()].find((f) => f.key);
        if (!key) return;
        this.next = key.seq;
      }
      const f = this.pending.get(this.next);
      if (!f) {
        const later = [...this.pending.keys()].filter((s) => s > this.next);
        if (!later.length) return;
        if (!this.gapSince) this.gapSince = now;
        const laterKey = later.some((s) => this.pending.get(s).key);
        if (!laterKey && now - this.gapSince < this.gapWaitMs) return;
        this.stats.skippedGaps++;
        this.next = Math.min(...later);
        this.gapSince = 0;
        continue;
      }
      this.gapSince = 0;
      this.pending.delete(this.next);
      this.next++;
      const decodable = f.key || (!this.broken && this.decoded.has(f.ref));
      if (!decodable) {
        this.stats.undecodable++;
        if (f.tl === 0) this.breakChain();
        continue;
      }
      try {
        this.ensureDecoder(f);
        this.decStart.set(Math.round(f.capture * 1000), {
          t: performance.now(),
          capture: f.capture,
        });
        this.decoder.decode(
          new EncodedVideoChunk({
            type: f.key ? "key" : "delta",
            timestamp: Math.round(f.capture * 1000),
            data: f.data,
          }),
        );
        this.decoded.add(f.seq);
        if (this.decoded.size > 300) this.decoded.delete(Math.min(...this.decoded));
        if (f.key && this.broken) {
          this.broken = false;
          this.stats.recoveries.push(Math.round(performance.now() - this.brokenAt));
        }
      } catch (e) {
        this.stats.decodeErrors++;
        this.breakChain();
      }
    }
  }

  decodedFrame(vf) {
    const start = this.decStart.get(vf.timestamp);
    this.decStart.delete(vf.timestamp);
    const now = performance.now();
    if (start) this.stats.decodeMs += now - start.t;
    this.stats.decoded++;
    const captureLocal = vf.timestamp / 1000 + this.clockOffset;
    const wallNow = performance.timeOrigin + now;
    this.need.push({ at: now, ms: wallNow - captureLocal });
    this.held.push({ frame: vf, captureLocal });
    this.tick();
  }

  updateTarget(now) {
    while (this.need.length && now - this.need[0].at > 2000) this.need.shift();
    if (!this.need.length) return;
    const sorted = this.need.map((n) => n.ms).sort((a, b) => a - b);
    const p90 = sorted[Math.floor(sorted.length * 0.9)];
    const want = Math.max(p90 + 5, this.audioDelay ?? 0) + this.extraMs;
    // Move slowly: 2 ms per tick up, 0.5 ms down, so a burst does not make video jump.
    this.target += Math.max(-0.5, Math.min(2, want - this.target));
  }

  tick() {
    const now = performance.now();
    this.pump(now);
    this.updateTarget(now);
    const wallNow = performance.timeOrigin + now;
    this.held.sort((a, b) => a.captureLocal - b.captureLocal);
    while (this.held.length && this.held[0].captureLocal + this.target <= wallNow + 2) {
      const h = this.held.shift();
      if (this.held.length && this.held[0].captureLocal + this.target <= wallNow) {
        // A newer frame is due too: show only the newest.
        h.frame.close();
        this.stats.late++;
        continue;
      }
      this.renderer.write(h.frame);
      this.stats.shown++;
    }
    if (this.held.length > 30) {
      for (const h of this.held.splice(0, this.held.length - 30)) h.frame.close();
    }
  }

  close() {
    clearInterval(this.timer);
    this.decoder?.close?.();
    for (const h of this.held) h.frame.close();
  }
}
