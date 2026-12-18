/** A manual clock for the forwarding tests (#2546): timers run only when `advance` passes them. */
export class ManualClock {
  now = 0;

  private seq = 0;

  private readonly timers = new Map<number, { at: number; fn: () => void }>();

  scheduleTimeout = (fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
    this.seq += 1;
    this.timers.set(this.seq, { at: this.now + ms, fn });
    return this.seq as unknown as ReturnType<typeof setTimeout>;
  };

  cancelTimeout = (timer: ReturnType<typeof setTimeout>): void => {
    this.timers.delete(timer as unknown as number);
  };

  advance(ms: number): void {
    const until = this.now + ms;
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | undefined;
      for (const entry of this.timers)
        if (entry[1].at <= until && (!next || entry[1].at < next[1].at)) next = entry;
      if (!next) break;
      this.timers.delete(next[0]);
      this.now = next[1].at;
      next[1].fn();
    }
    this.now = until;
  }

  pending(): number {
    return this.timers.size;
  }
}
