/**
 * Calm reconnects (#2985): one mesh makes no recovery offer while its signaling
 * is down, and waits a little once it is back.
 *
 * During an outage every link drops at once. The ICE restarts, rebuilds and
 * relay asks the mesh used to make then sat in the network stack and went out
 * together on resume, about three offers per pair, while the links healed by
 * themselves within a second of the resume (traffic spike X3b, X4). So a
 * recovery step for a pair runs only once signaling has answered after that
 * pair went down. A healthy mesh has that answer at once: the drop itself asks
 * for a poll. When the step had to wait, and the answer was slow, failed first
 * or followed a network change, signaling was down: the step then also waits
 * `HEAL_WAIT_MS` after the answer, and runs only if the link is still down. A
 * link that reached `failed` meanwhile waits only `FAILED_HEAL_WAIT_MS`: if it
 * heals, it does so right after the answer. After a network change every pair
 * waits the full `HEAL_WAIT_MS`.
 *
 * Signaling "answered": a poll or a send of this mesh got a response from the
 * server. A failed poll marks it down until the next response.
 */

/** After signaling comes back, how long a link gets to heal before an offer. */
export const HEAL_WAIT_MS = 2_500;

/**
 * The heal wait of a pair whose link went `failed` while signaling was down.
 * Such a link comes back as `disconnected` on resume and heals within a few
 * hundred ms of signaling's answer if it can (4 people), or not at all (8).
 */
export const FAILED_HEAL_WAIT_MS = 800;

/** An answer this soon after a step started waiting: signaling was up, no heal wait. */
export const QUICK_ANSWER_MS = 2_000;

/** While a step waits for signaling, the mesh is asked to poll this often. */
export const WAIT_KICK_MS = 10_000;

export type OfferGatePorts = {
  /** Ask the mesh for a poll: its answer is what opens the gate. */
  kickPoll?: () => void;
  now?: () => number;
  schedule?: typeof setTimeout;
  cancel?: typeof clearTimeout;
  log?: (event: string, details?: unknown) => void;
};

/**
 * A recovery step. `deferred`: it waited for the gate. `outage`: it waited
 * through a heal wait, so signaling was down and the drop was the network's,
 * not the peer's.
 */
type Step = (deferred: boolean, outage: boolean) => void;

export class OfferGate {
  /** When signaling last answered. */
  private lastOkAt = Number.NEGATIVE_INFINITY;

  /** A poll or send failed and nothing answered since. */
  private failed = false;

  /** Since when a step waits for signaling; null when none does. */
  private waitingSince: number | null = null;

  /** The network changed: the next answer starts the heal wait. */
  private held = false;

  /** When signaling came back after being down: the heal waits count from here. */
  private backAt = Number.NEGATIVE_INFINITY;

  /** The last comeback followed a network change: every pair gets the full wait. */
  private backFromNetwork = false;

  /** A network change: every pair waits for an answer after this, and the heal wait. */
  private heldSince = Number.NEGATIVE_INFINITY;

  /** When each pair's link went down (disconnected or failed). */
  private readonly downAt = new Map<string, number>();

  /** Pairs whose link reached `failed` since it went down. */
  private readonly failedLinks = new Set<string>();

  /** Deferred steps per pair, by kind; a later step of a kind replaces the earlier one. */
  private readonly deferred = new Map<string, Map<string, Step>>();

  /** When each pair's first deferred step started waiting. */
  private readonly deferredAt = new Map<string, number>();

  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  private flushDue = Number.POSITIVE_INFINITY;

  private kickTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly ports: OfferGatePorts = {}) {}

  /** Signaling answered (a poll or a send got a response). */
  noteOk(): void {
    const now = this.now();
    const waited = this.waitingSince === null ? null : now - this.waitingSince;
    if (this.failed || this.held || (waited !== null && waited >= QUICK_ANSWER_MS)) {
      this.backAt = now;
      this.backFromNetwork = this.held;
      this.ports.log?.("offer-gate-back", {
        waitedMs: waited,
        healWaitMs: HEAL_WAIT_MS,
        failedHealWaitMs: this.held ? HEAL_WAIT_MS : FAILED_HEAL_WAIT_MS,
      });
      this.armFlush(this.held ? HEAL_WAIT_MS : FAILED_HEAL_WAIT_MS);
    } else if (waited !== null) {
      this.armFlush(0);
    }
    this.waitingSince = null;
    this.failed = false;
    this.held = false;
    this.lastOkAt = now;
    this.clearKick();
  }

  /** A poll or send failed: signaling is down until it answers again. */
  noteFailed(): void {
    this.failed = true;
  }

  /**
   * The network changed (`online`, a new connection type): signaling must answer
   * after this, and the heal wait run, before any pair's next step.
   */
  hold(): void {
    this.heldSince = this.now();
    this.held = true;
  }

  /**
   * The pair's link went down; the first moment counts until it is up again.
   * `failed`: it reached `failed` (a shorter heal wait once signaling is back).
   */
  noteDown(remoteId: string, failed = false): void {
    if (!this.downAt.has(remoteId)) this.downAt.set(remoteId, this.now());
    if (failed) this.failedLinks.add(remoteId);
  }

  /** The pair's link is up: nothing deferred for it is needed any more. */
  noteUp(remoteId: string): void {
    this.downAt.delete(remoteId);
    this.failedLinks.delete(remoteId);
    this.dropDeferred(remoteId);
  }

  /**
   * The pair's connection was closed (it left, or a rebuild replaced it): its
   * deferred steps go. When it went down stays, so a new connection to the same
   * peer still waits for signaling.
   */
  forget(remoteId: string): void {
    this.dropDeferred(remoteId);
  }

  /**
   * True when a recovery step for the pair may run now: signaling answered
   * after the pair went down, and no heal wait is running.
   */
  ready(remoteId: string): boolean {
    if (this.failed || this.now() < this.healEnd(remoteId)) return false;
    const since = this.downAt.get(remoteId) ?? Number.NEGATIVE_INFINITY;
    // A poll answered in the same instant as the drop still counts (fake clocks).
    return (
      this.lastOkAt > Number.NEGATIVE_INFINITY && this.lastOkAt >= Math.max(since, this.heldSince)
    );
  }

  /**
   * Run a recovery step for the pair now when the gate is open, or once it
   * opens. The step must check the link itself: by then it may have healed.
   * True when it ran now.
   */
  run(remoteId: string, kind: string, step: Step): boolean {
    if (this.ready(remoteId)) {
      step(false, false);
      return true;
    }
    let steps = this.deferred.get(remoteId);
    if (!steps) {
      steps = new Map();
      this.deferred.set(remoteId, steps);
      this.deferredAt.set(remoteId, this.now());
    }
    if (!steps.has(kind)) this.ports.log?.("offer-gate-deferred", { remoteId, kind });
    steps.set(kind, step);
    if (this.now() < this.healEnd(remoteId)) {
      this.armFlush(this.healEnd(remoteId) - this.now());
      return false;
    }
    this.startWaiting();
    return false;
  }

  dispose(): void {
    this.deferred.clear();
    this.deferredAt.clear();
    this.downAt.clear();
    this.failedLinks.clear();
    if (this.flushTimer !== null) this.cancel(this.flushTimer);
    this.flushTimer = null;
    this.flushDue = Number.POSITIVE_INFINITY;
    this.clearKick();
  }

  /** Ask for a poll: its answer opens the gate (after the heal wait). */
  private startWaiting(): void {
    this.waitingSince ??= this.now();
    if (this.kickTimer !== null) return;
    this.ports.kickPoll?.();
    this.armKick();
  }

  private armKick(): void {
    if (this.kickTimer !== null) return;
    this.kickTimer = this.schedule(() => {
      this.kickTimer = null;
      if (this.deferred.size === 0) return;
      this.ports.kickPoll?.();
      this.armKick();
    }, WAIT_KICK_MS);
  }

  private clearKick(): void {
    if (this.kickTimer === null) return;
    this.cancel(this.kickTimer);
    this.kickTimer = null;
  }

  /** The end of the pair's heal wait (in the past when none runs). */
  private healEnd(remoteId: string): number {
    const short = !this.backFromNetwork && this.failedLinks.has(remoteId);
    return this.backAt + (short ? FAILED_HEAL_WAIT_MS : HEAL_WAIT_MS);
  }

  /** Flush after `delay`; an earlier flush already armed stays. */
  private armFlush(delay: number): void {
    const due = this.now() + Math.max(0, delay);
    if (this.flushTimer !== null) {
      if (this.flushDue <= due) return;
      this.cancel(this.flushTimer);
    }
    this.flushDue = due;
    this.flushTimer = this.schedule(
      () => {
        this.flushTimer = null;
        this.flushDue = Number.POSITIVE_INFINITY;
        this.flush();
      },
      Math.max(0, delay),
    );
  }

  /** Run every deferred step whose pair may go now. */
  private flush(): void {
    for (const [remoteId, steps] of [...this.deferred]) {
      if (!this.ready(remoteId)) continue;
      // A heal wait that ended after the step started waiting: an outage.
      const outage =
        this.backAt + HEAL_WAIT_MS >= (this.deferredAt.get(remoteId) ?? Number.POSITIVE_INFINITY);
      this.dropDeferred(remoteId);
      for (const step of steps.values()) step(true, outage);
    }
    if (this.deferred.size === 0) return;
    // Pairs still in their heal wait go when it ends; the rest wait for signaling.
    const now = this.now();
    const healing = [...this.deferred.keys()]
      .map((remoteId) => this.healEnd(remoteId))
      .filter((end) => end > now);
    if (healing.length > 0) this.armFlush(Math.min(...healing) - now);
    else this.startWaiting();
  }

  private dropDeferred(remoteId: string): void {
    this.deferred.delete(remoteId);
    this.deferredAt.delete(remoteId);
  }

  private now(): number {
    return (this.ports.now ?? Date.now)();
  }

  private schedule(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
    return (this.ports.schedule ?? setTimeout.bind(globalThis))(fn, ms);
  }

  private cancel(timer: ReturnType<typeof setTimeout>): void {
    (this.ports.cancel ?? clearTimeout.bind(globalThis))(timer);
  }
}
