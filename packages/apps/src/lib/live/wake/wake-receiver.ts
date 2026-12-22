/** At most one early bell read per this gap on `shared` (#2523; same as `PushTiming.wakeGapMs`). */
export const WAKE_GAP_MS = 2_000;

/** At most this many early bell reads per {@link WAKE_BUDGET_WINDOW_MS} per browser (#2980 Decision 3). */
export const WAKE_BUDGET = 20;

export const WAKE_BUDGET_WINDOW_MS = 60_000;

/**
 * Wakes this soon after a read count as copies of the wake that caused it: the same write heard
 * from several relaying members, or over two rooms. One relay hop takes milliseconds, so N relays
 * cost one early read (#2980 Decision 5). A later wake inside the gap is a new write and gets the
 * trailing read.
 */
export const WAKE_COPY_WINDOW_MS = 500;

export type RoomWakeReceiverOptions = {
  /** One early bell read. The leader's event source reconnects now. */
  fire: () => void;
  gapMs?: number;
  budget?: number;
  budgetWindowMs?: number;
  copyWindowMs?: number;
  now?: () => number;
  setTimeoutFn?: (callback: () => void, ms: number) => unknown;
  clearTimeoutFn?: (handle: unknown) => void;
};

/**
 * The receive side of room wakes, run by the bell leader of the browser (spec section 4).
 *
 * - Coalescer: the first wake fires at once. Copies that land within {@link WAKE_COPY_WINDOW_MS}
 *   are dropped; later wakes inside the gap merge into one read when the gap ends, so a flood
 *   costs at most one early read per gap and the last write never waits for the regular read.
 * - Budget: at most {@link WAKE_BUDGET} early reads in any {@link WAKE_BUDGET_WINDOW_MS}. Above
 *   that, wakes are dropped; the regular bell read catches up. This bounds what a hostile or buggy
 *   peer can make a browser spend (4 regular + 20 early stays under 30 a minute).
 *
 * The count lives in this browser only; nothing is counted on the server.
 */
export class RoomWakeReceiver {
  readonly #fire: () => void;
  readonly #gapMs: number;
  readonly #budget: number;
  readonly #windowMs: number;
  readonly #copyWindowMs: number;
  readonly #now: () => number;
  readonly #setTimeout: (callback: () => void, ms: number) => unknown;
  readonly #clearTimeout: (handle: unknown) => void;
  /** When the early reads in the budget window fired, oldest first. */
  readonly #fired: number[] = [];
  #lastFiredAt = Number.NEGATIVE_INFINITY;
  #timer: unknown = null;
  #disposed = false;

  constructor(options: RoomWakeReceiverOptions) {
    this.#fire = options.fire;
    this.#gapMs = options.gapMs ?? WAKE_GAP_MS;
    this.#budget = options.budget ?? WAKE_BUDGET;
    this.#windowMs = options.budgetWindowMs ?? WAKE_BUDGET_WINDOW_MS;
    this.#copyWindowMs = options.copyWindowMs ?? WAKE_COPY_WINDOW_MS;
    this.#now = options.now ?? (() => Date.now());
    this.#setTimeout = options.setTimeoutFn ?? ((callback, ms) => setTimeout(callback, ms));
    this.#clearTimeout =
      options.clearTimeoutFn ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  /** A wake arrived (from this tab's meshes or forwarded by another tab). */
  admit(): void {
    if (this.#disposed || this.#timer !== null) return;
    const now = this.#now();
    if (now - this.#lastFiredAt < this.#copyWindowMs) return;
    const wait = this.#lastFiredAt + this.#gapMs - now;
    if (wait <= 0) {
      this.#tryFire(now);
      return;
    }
    this.#timer = this.#setTimeout(() => {
      this.#timer = null;
      if (!this.#disposed) this.#tryFire(this.#now());
    }, wait);
  }

  /** Early reads still allowed in the current budget window. */
  remaining(): number {
    this.#prune(this.#now());
    return Math.max(0, this.#budget - this.#fired.length);
  }

  dispose(): void {
    this.#disposed = true;
    if (this.#timer !== null) this.#clearTimeout(this.#timer);
    this.#timer = null;
  }

  #tryFire(now: number): void {
    this.#prune(now);
    if (this.#fired.length >= this.#budget) return;
    this.#fired.push(now);
    this.#lastFiredAt = now;
    this.#fire();
  }

  #prune(now: number): void {
    while (this.#fired.length > 0 && now - this.#fired[0]! >= this.#windowMs) this.#fired.shift();
  }
}
