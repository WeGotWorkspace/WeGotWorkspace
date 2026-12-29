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
 * `HEAL_WAIT_MS` after the answer, and runs only if the link is still down.
 *
 * Signaling "answered": a poll or a send of this mesh got a response from the
 * server. A failed poll marks it down until the next response.
 *
 * Only recovery is held, never a join: a pair that has not linked yet is a dial,
 * and an answer just before the drop counts as signaling being up. In a call
 * that is busy joining, sends answer all the time; held steps there cost the
 * 10-person join 10 s (#2985 follow-up). An outage still holds: ICE needs about
 * 5 s without packets to drop a link, longer than `RECENT_ANSWER_MS`.
 */

/** After signaling comes back, how long a link gets to heal before an offer. */
export const HEAL_WAIT_MS = 2_500;

/** An answer this soon after a step started waiting: signaling was up, no heal wait. */
export const QUICK_ANSWER_MS = 2_000;

/** An answer this soon before a pair went down still says signaling is up. */
export const RECENT_ANSWER_MS = 2_000;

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

  /** A poll failed and nothing answered since (a failed send does not count). */
  private failed = false;

  /** Since when a step waits for signaling; null when none does. */
  private waitingSince: number | null = null;

  /** The network changed: the next answer starts the heal wait. */
  private held = false;

  /** No recovery step before this (the heal wait after signaling came back). */
  private healUntil = Number.NEGATIVE_INFINITY;

  /** A network change: every pair waits for an answer after this, and the heal wait. */
  private heldSince = Number.NEGATIVE_INFINITY;

  /** Pairs that linked at least once: only their steps are recovery. */
  private readonly linked = new Set<string>();

  /** When each pair's link went down (disconnected or failed). */
  private readonly downAt = new Map<string, number>();

  /** Deferred steps per pair, by kind; a later step of a kind replaces the earlier one. */
  private readonly deferred = new Map<string, Map<string, Step>>();

  /** When each pair's first deferred step started waiting. */
  private readonly deferredAt = new Map<string, number>();

  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  private kickTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly ports: OfferGatePorts = {}) {}

  /** Signaling answered (a poll or a send got a response). */
  noteOk(): void {
    const now = this.now();
    const waited = this.waitingSince === null ? null : now - this.waitingSince;
    if (this.failed || this.held || (waited !== null && waited >= QUICK_ANSWER_MS)) {
      this.healUntil = now + HEAL_WAIT_MS;
      this.ports.log?.("offer-gate-back", { waitedMs: waited, healWaitMs: HEAL_WAIT_MS });
      this.armFlush(HEAL_WAIT_MS);
    } else if (waited !== null) {
      this.armFlush(0);
    }
    this.waitingSince = null;
    this.failed = false;
    this.held = false;
    this.lastOkAt = now;
    this.clearKick();
  }

  /** A poll failed: signaling is down until a poll or send answers again. */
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

  /** The pair's link went down; the first moment counts until it is up again. */
  noteDown(remoteId: string): void {
    if (!this.downAt.has(remoteId)) this.downAt.set(remoteId, this.now());
  }

  /** The pair's link is up: nothing deferred for it is needed any more. */
  noteUp(remoteId: string): void {
    this.linked.add(remoteId);
    this.downAt.delete(remoteId);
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
   * True when a step for the pair may run now: the pair never linked (a dial,
   * not a recovery), or signaling answered after (or just before) the pair went
   * down and no heal wait is running.
   */
  ready(remoteId: string): boolean {
    if (!this.linked.has(remoteId)) return true;
    if (this.failed || this.now() < this.healUntil) return false;
    const since = this.downAt.get(remoteId) ?? Number.NEGATIVE_INFINITY;
    if (this.lastOkAt === Number.NEGATIVE_INFINITY || this.lastOkAt < this.heldSince) return false;
    return this.lastOkAt >= since - RECENT_ANSWER_MS;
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
    if (this.now() < this.healUntil) {
      this.armFlush(this.healUntil - this.now());
      return false;
    }
    this.startWaiting();
    return false;
  }

  dispose(): void {
    this.deferred.clear();
    this.deferredAt.clear();
    this.downAt.clear();
    this.linked.clear();
    if (this.flushTimer !== null) this.cancel(this.flushTimer);
    this.flushTimer = null;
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

  /** Flush after `delay`, but never before a running heal wait is over. */
  private armFlush(delay: number): void {
    if (this.flushTimer !== null) this.cancel(this.flushTimer);
    const due = Math.max(this.now() + delay, this.healUntil);
    this.flushTimer = this.schedule(
      () => {
        this.flushTimer = null;
        this.flush();
      },
      Math.max(0, due - this.now()),
    );
  }

  /** Run every deferred step whose pair may go now. */
  private flush(): void {
    for (const [remoteId, steps] of [...this.deferred]) {
      if (!this.ready(remoteId)) continue;
      // A heal wait that ended after the step started waiting: an outage.
      const outage = this.healUntil >= (this.deferredAt.get(remoteId) ?? Number.POSITIVE_INFINITY);
      this.dropDeferred(remoteId);
      for (const step of steps.values()) step(true, outage);
    }
    if (this.deferred.size > 0) this.startWaiting();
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
