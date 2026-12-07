// One outgoing video link: this tab -> one child (spike #2567).
//
// Rate control per link, with no re-encode:
// - Before each delta, look at what is still queued on this link's channels.
//   Above `budget` bytes the frame is skipped on THIS link only.
// - Skipping follows the temporal layers (L1T3: T0 T2 T1 T2 T0 ...):
//   a T2 frame is skipped alone; a skipped T1 also skips the T2 after it
//   (until the next T0); a skipped T0 breaks the chain, so the link waits for
//   the next keyframe and asks upstream for one once its queue has drained.
// - A keyframe always goes (reliable channel). A child that joins or
//   recovers starts in `needKey`.
// Different children of the same sender can thus run at 30, 15 or 7.5 fps
// from the same encoded stream.

import { toPieces } from "./wire.js";

export class LinkOut {
  /**
   * @param {string} childId
   * @param {RTCDataChannel} keyCh reliable, ordered
   * @param {RTCDataChannel} deltaCh unordered, maxRetransmits 0
   * @param {(reason: string) => void} wantKey asks upstream (encoder or parent) for a keyframe
   */
  constructor(childId, keyCh, deltaCh, wantKey, opts = {}) {
    this.childId = childId;
    this.keyCh = keyCh;
    this.deltaCh = deltaCh;
    this.wantKey = wantKey;
    // ~150 ms of a 1.2 Mbps stream. Above this the link is behind.
    this.budget = opts.budget ?? 24 * 1024;
    this.needKey = true;
    this.skipUpper = false;
    this.keyAskedAt = -1e9;
    this.rate = Infinity; // bytes per ms, unknown until the queue builds
    this.sentSince = 0;
    /** Test hook: drop this share of delta pieces before sending (simulated loss). */
    this.lossRate = 0;
    this.stats = {
      frames: 0,
      bytes: 0,
      keys: 0,
      skipped: [0, 0, 0],
      waitKey: 0,
      lostSim: 0,
      keyAsks: 0,
    };
  }

  queued() {
    return (
      (this.keyCh.bufferedAmount ?? 0) +
      (this.deltaCh.bufferedAmount ?? 0) +
      (this.shaped?.bytes ?? 0)
    );
  }

  /**
   * Test hook: pretend this link carries only `kbps` (a slow child). Pieces wait in a
   * JS queue drained at that rate; `queued()` counts it like bufferedAmount. 0 = off.
   */
  setRate(kbps) {
    if (this.shaped) clearInterval(this.shaped.timer);
    this.shaped = null;
    if (!kbps) return;
    const q = { items: [], bytes: 0, credit: 0, kbps, timer: 0 };
    q.timer = setInterval(() => {
      q.credit = Math.min(q.credit + (kbps * 1000) / 8 / 100, 32 * 1024);
      while (q.items.length && q.items[0].p.byteLength <= q.credit) {
        const { ch, p } = q.items.shift();
        q.credit -= p.byteLength;
        q.bytes -= p.byteLength;
        if (ch.readyState === "open") ch.send(p);
      }
    }, 10);
    this.shaped = q;
  }

  put(ch, p) {
    this.sentSince += p.byteLength;
    if (!this.shaped) return ch.send(p);
    this.shaped.items.push({ ch, p });
    this.shaped.bytes += p.byteLength;
  }

  open() {
    return this.keyCh.readyState === "open" && this.deltaCh.readyState === "open";
  }

  /**
   * Bytes this link moved per ms lately (EWMA), from how fast its queue drains.
   * On a fast link the queue stays near zero; the budget then sits at its cap.
   */
  budgetNow(now) {
    const q = this.queued();
    if (this.lastQ !== undefined && now > this.lastAt) {
      const sentBytes = this.sentSince - (q - this.lastQ);
      const dt = now - this.lastAt;
      if (dt > 20) {
        // Only a busy link tells its rate; an idle one says nothing.
        if (this.lastQ > 0) {
          const sample = sentBytes / dt;
          this.rate = Number.isFinite(this.rate) ? this.rate * 0.8 + sample * 0.2 : sample;
        } else if (q === 0) this.rate = Math.min(Infinity, this.rate * 1.05); // idle: slowly forget a low rate
        this.lastQ = q;
        this.lastAt = now;
        this.sentSince = 0;
      }
    } else {
      this.lastQ = q;
      this.lastAt = now;
      this.sentSince = 0;
    }
    this.stats.rateKbps = Number.isFinite(this.rate) ? Math.round(this.rate * 8) : null;
    return Math.max(4 * 1024, Math.min(this.budget, this.rate * 120));
  }

  /** Ask for a keyframe at most once per 500 ms, and only once the queue is low. */
  askKey(reason, now) {
    if (now - this.keyAskedAt < 500 || this.queued() > this.budgetNow(now) / 4) return;
    this.keyAskedAt = now;
    this.stats.keyAsks++;
    this.wantKey(reason);
  }

  /** frame: {seq, ref, key, tl, codec, capture, data, pieces?} */
  send(frame, now = performance.now()) {
    if (!this.open()) return;
    if (frame.key) {
      for (const p of frame.pieces ?? toPieces(frame)) this.put(this.keyCh, p);
      this.needKey = false;
      this.skipUpper = false;
      this.stats.keys++;
      this.stats.frames++;
      this.stats.bytes += frame.data.byteLength;
      return;
    }
    if (this.needKey) {
      this.stats.waitKey++;
      this.askKey("wait", now);
      return;
    }
    if (frame.tl === 0) this.skipUpper = false;
    else if (this.skipUpper) {
      this.stats.skipped[frame.tl]++;
      return;
    }
    // Budget follows the link: ~120 ms of what it actually drained lately.
    const budget = this.budgetNow(now);
    const q = this.queued();
    // Drop from the top layer down: T2 above half the budget, T1 above the budget,
    // T0 only far above it (losing T0 costs a keyframe, which is the worst thing
    // to push through a slow link).
    const limit = frame.tl === 2 ? budget / 2 : frame.tl === 1 ? budget : budget * 3;
    if (q > limit) {
      this.stats.skipped[frame.tl]++;
      if (frame.tl === 0) {
        this.needKey = true;
        this.askKey("behind", now);
      } else if (frame.tl === 1) this.skipUpper = true;
      return;
    }
    for (const p of frame.pieces ?? toPieces(frame)) {
      if (this.lossRate > 0 && Math.random() < this.lossRate) {
        this.stats.lostSim++;
        continue;
      }
      this.put(this.deltaCh, p);
    }
    this.stats.frames++;
    this.stats.bytes += frame.data.byteLength;
  }

  /** The child lost the chain (its decoder cannot go on): wait for a keyframe. */
  childBroken(now = performance.now()) {
    this.needKey = true;
    this.askKey("child", now);
  }
}
