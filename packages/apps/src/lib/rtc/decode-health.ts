/**
 * How well this device keeps up with the video it receives (#2815), from
 * stats the call already reads: the mesh path's inbound-rtp counters (read by
 * the inbound media poll) and the frames path's decode reports (pushed by the
 * codec worker). Nothing here polls; a reader takes what came in since its
 * last read.
 *
 * Every source reports running totals. A total that goes down (a new
 * connection, a new decoder) starts over from zero instead of counting back.
 */

export type RtcDecodeHealthTotals = {
  /** Video frames decoded since the last read, over every source. */
  decoded: number;
  /** Video frames dropped (before decode, or not shown in time) since the last read. */
  dropped: number;
  /** The longest decode queue any frames-path decoder reported since the last read. */
  queueMax: number;
};

type Counters = { decoded: number; dropped: number };

function grown(previous: number | undefined, now: number): number {
  if (previous === undefined || now < previous) return Math.max(0, now);
  return now - previous;
}

export class RtcDecodeHealth {
  private readonly last = new Map<unknown, Counters>();

  private sum: RtcDecodeHealthTotals = { decoded: 0, dropped: 0, queueMax: 0 };

  /** Running totals from one source: a peer connection, or one frames-path stream. */
  note(source: unknown, totals: Counters & { queue?: number }): void {
    const previous = this.last.get(source);
    this.sum.decoded += grown(previous?.decoded, totals.decoded);
    this.sum.dropped += grown(previous?.dropped, totals.dropped);
    if (totals.queue !== undefined) this.sum.queueMax = Math.max(this.sum.queueMax, totals.queue);
    this.last.set(source, { decoded: totals.decoded, dropped: totals.dropped });
  }

  /** The source is gone (peer left, stream closed); its next report starts from zero. */
  forget(source: unknown): void {
    this.last.delete(source);
  }

  /** What came in since the last call. */
  take(): RtcDecodeHealthTotals {
    const out = this.sum;
    this.sum = { decoded: 0, dropped: 0, queueMax: 0 };
    return out;
  }
}

/** The one instance per page: the call's stats readers write, the Meet grid reads. */
export const rtcDecodeHealth = new RtcDecodeHealth();
