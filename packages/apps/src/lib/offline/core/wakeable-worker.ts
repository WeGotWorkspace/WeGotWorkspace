/**
 * The loop shared by the per-account queue workers (Drive uploads, imports):
 * `wake()` runs one `cycle()` at a time and runs it once more when a wake
 * arrived meanwhile; `whenIdle()` and `stop()` let tests and sign-out wait for
 * the last write. The worker wakes on `online` and `pageshow`.
 */
export abstract class WakeableWorker {
  protected readonly stopController = new AbortController();
  protected readonly cleanups: Array<() => void> = [];
  private active = false;
  private running: Promise<void> = Promise.resolve();
  private dirty = false;
  private idleWaiters: Array<() => void> = [];
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  protected constructor(private readonly label: string) {
    if (typeof window !== "undefined") {
      const onWakeEvent = () => this.wake();
      for (const name of ["online", "pageshow"] as const) {
        // `pageshow`: a page restored from the back-forward cache does not remount,
        // and its fallback lock was released on `pagehide`, so it must wake itself.
        window.addEventListener(name, onWakeEvent);
        this.cleanups.push(() => window.removeEventListener(name, onWakeEvent));
      }
    }
  }

  /** One pass over the queue. */
  protected abstract cycle(): Promise<void>;

  /** Called by `stop()` before it waits for the cycle: clear extra timers here. */
  protected clearTimers(): void {}

  /**
   * Every tab, not just the one that saw a hiccup, wakes when the next
   * waiting item is due (`null`: none waits): that tab may close before then.
   */
  protected wakeAt(due: number | null): void {
    if (due === null || this.stopController.signal.aborted) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(
      () => {
        this.retryTimer = null;
        this.wake();
      },
      Math.max(0, due - Date.now()),
    );
  }

  wake(): void {
    if (this.stopController.signal.aborted) return;
    if (this.active) {
      this.dirty = true;
      return;
    }
    this.active = true;
    this.running = this.cycle()
      .catch((error: unknown) => console.warn(`[${this.label}] worker cycle failed`, error))
      .finally(() => {
        this.active = false;
        if (this.dirty && !this.stopController.signal.aborted) {
          this.dirty = false;
          this.wake();
          return;
        }
        this.resolveIdle();
      });
  }

  /** Resolves once the worker has nothing left to do. For tests and diagnostics. */
  whenIdle(): Promise<void> {
    if (!this.active) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  /** Settles once the cycle in flight has made its last IndexedDB write. */
  async stop(): Promise<void> {
    this.stopController.abort();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.clearTimers();
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    await this.running;
    this.resolveIdle();
  }

  private resolveIdle(): void {
    for (const resolve of this.idleWaiters.splice(0)) resolve();
  }
}
