/** A frame from a sender not on the roster yet waits this long for a poll. */
export const ROSTER_WAIT_MS = 6_000;

/** Waiting frames pull a poll forward at most this often (and once per poll cycle). */
export const ROSTER_KICK_MIN_MS = 1_000;

/** Per channel: at most this many unknown senders, and this many frames, wait at once. */
export const ROSTER_WAIT_MAX_SENDERS = 2;
export const ROSTER_WAIT_MAX_FRAMES = 16;

export type RosterWaitQueueOptions = {
  scheduleTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  cancelTimeout: (timer: ReturnType<typeof setTimeout>) => void;
  kickPoll: () => void;
  now: () => number;
  onExpired: (sender: string, frames: number) => void;
};

type Entry<T> = { items: T[]; channels: string[]; timer: ReturnType<typeof setTimeout> };

/**
 * Frames from senders the server roster does not list yet (the sender joined
 * after our last poll), as in #2540 fallback rule 5: bounded per channel they
 * arrived on, never asking the sender, and pulling the next regular poll forward
 * at most once per cycle and never faster than once a second, so a peer that
 * makes up sender ids cannot raise this tab's poll rate or fill its memory.
 */
export class RosterWaitQueue<T> {
  private readonly entries = new Map<string, Entry<T>>();

  private lastKickAt = Number.NEGATIVE_INFINITY;

  private kickedThisCycle = false;

  constructor(private readonly options: RosterWaitQueueOptions) {}

  /** Queue one frame. False: over the bounds for that channel, dropped. */
  add(sender: string, channel: string, item: T): boolean {
    const entry = this.entries.get(sender);
    if (this.framesOn(channel) >= ROSTER_WAIT_MAX_FRAMES) return false;
    if (entry) {
      entry.items.push(item);
      entry.channels.push(channel);
    } else {
      if (this.sendersOn(channel) >= ROSTER_WAIT_MAX_SENDERS) return false;
      const timer = this.options.scheduleTimeout(() => {
        const current = this.entries.get(sender);
        if (current?.timer !== timer) return;
        this.entries.delete(sender);
        this.options.onExpired(sender, current.items.length);
      }, ROSTER_WAIT_MS);
      this.entries.set(sender, { items: [item], channels: [channel], timer });
    }
    this.requestRoster();
    return true;
  }

  /** Take the frames of every waiting sender that is now on the roster, in arrival order. */
  release(known: ReadonlySet<string>): T[][] {
    const out: T[][] = [];
    for (const [sender, entry] of [...this.entries]) {
      if (!known.has(sender)) continue;
      this.options.cancelTimeout(entry.timer);
      this.entries.delete(sender);
      out.push(entry.items);
    }
    return out;
  }

  /** A poll round trip finished: the next waiting frame may pull a poll forward again. */
  onPollCycle(): void {
    this.kickedThisCycle = false;
  }

  clear(): void {
    for (const entry of this.entries.values()) this.options.cancelTimeout(entry.timer);
    this.entries.clear();
  }

  private sendersOn(channel: string): number {
    let count = 0;
    for (const entry of this.entries.values()) if (entry.channels[0] === channel) count += 1;
    return count;
  }

  private framesOn(channel: string): number {
    let count = 0;
    for (const entry of this.entries.values()) {
      for (const id of entry.channels) if (id === channel) count += 1;
    }
    return count;
  }

  private requestRoster(): void {
    const now = this.options.now();
    if (this.kickedThisCycle || now - this.lastKickAt < ROSTER_KICK_MIN_MS) return;
    this.kickedThisCycle = true;
    this.lastKickAt = now;
    this.options.kickPoll();
  }
}
