import type { NetClass } from "@/lib/rtc/net-probe";
import { shouldRequestRelay } from "@/lib/rtc/session/relay-policy";

/** Initiator restarts ICE after the link has been disconnected this long. */
export const DISCONNECT_RESTART_MS = 2_000;

/**
 * Offer/answer or an ICE restart that is still not `connected` asks for a relay.
 * This is the wait for a pair whose signaling rides a presence link (#2543).
 */
export const RELAY_ASK_MS = 2_000;

/**
 * Relay wait for a Meet pair that signals over PHP (guests, other Teams, link
 * fallback). Its slow start is signaling, not the network, so it waits longer.
 */
export const RELAY_ASK_PHP_MS = 5_000;

/** A relay apply that is still not `connected` re-dials relay-only. */
export const RECOVERY_TIMEOUT_MS = 8_000;

/** A stable link may try relay again after this, if it later fails. */
export const RELAY_RESET_STABLE_MS = 60_000;

/**
 * The offering side rebuilds a link (new connection, new offer) that is still
 * not `connected` this long after its offer, ICE restart or relay apply
 * (#2937). Later rebuilds of the same pair wait twice as long, up to the cap.
 */
export const REBUILD_AFTER_MS = 12_000;
export const REBUILD_MAX_MS = 60_000;
/** A `failed` link that was not rebuilt yet: long enough for a relay answer to land first. */
export const REBUILD_FAILED_MS = 3_000;
/**
 * After signaling comes back, a link that is still down gets this long (not its
 * backed-off deadline): a signal lost in the outage must not cost a minute.
 */
export const REBUILD_AFTER_SIGNALING_MS = 6_000;

/** What the rebuild decisions read about a pair's current connection. */
export type RebuildLinkState = {
  /** Its offer is still on its way to the server: rebuilding would only queue another. */
  offerSending: boolean;
  /** `failed`, or its offer could not be sent: nothing but a rebuild brings it back. */
  broken: boolean;
};

export type IceRecoveryPorts = {
  isInitiator: (remoteId: string) => boolean;
  remoteNet: (remoteId: string) => NetClass | undefined;
  localNet: () => NetClass | undefined;
  alreadyRequested: (remoteId: string) => boolean;
  markRequested: (remoteId: string) => void;
  restartIce: (remoteId: string) => void;
  requestRelay: (remoteId: string, reason: "timeout" | "failed") => void;
  resetRelayFallback: (remoteId: string) => void;
  /** Relay wait for this pair; undefined means RELAY_ASK_MS. Read again when the timer fires. */
  relayWaitMs?: (remoteId: string) => number | undefined;
  /**
   * True while the pair's connection is up. A wait that ends on a connected pair asks
   * for nothing: a renegotiation after connect (a second offer/answer) re-arms the
   * wait, and its relay ask would be a wasted request (#2818).
   * Also holds for `restartAll`: while a stale path still reads `connected`, the ask
   * waits for `disconnected` or `failed`. Recovery is a few seconds later, by design.
   */
  isConnected?: (remoteId: string) => boolean;
  /**
   * Replace the pair's connection with a new one and offer again (#2937). Only
   * the offering side is asked. Without it, a stuck link is never rebuilt here.
   */
  rebuild?: (remoteId: string) => void;
  /** The pair's current connection; undefined when there is none. */
  link?: (remoteId: string) => RebuildLinkState | undefined;
  schedule?: typeof setTimeout;
  cancel?: typeof clearTimeout;
};

/**
 * Disconnect, network-change, and give-up timers for one mesh. The mesh owns
 * the peer connections; this only decides when to restart or ask for a relay.
 */
export class IceRecovery {
  private readonly disconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();

  private readonly giveUpTimers = new Map<string, ReturnType<typeof setTimeout>>();

  private readonly armedAt = new Map<string, number>();

  private readonly stableTimers = new Map<string, ReturnType<typeof setTimeout>>();

  private readonly rebuildTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /** Rebuilds since the pair was last connected. */
  private readonly rebuilds = new Map<string, number>();

  constructor(private readonly ports: IceRecoveryPorts) {}

  onConnected(remoteId: string): void {
    this.clear(this.disconnectTimers, remoteId);
    this.clear(this.giveUpTimers, remoteId);
    this.clear(this.stableTimers, remoteId);
    this.clear(this.rebuildTimers, remoteId);
    this.rebuilds.delete(remoteId);
    this.stableTimers.set(
      remoteId,
      this.schedule(() => {
        this.stableTimers.delete(remoteId);
        this.ports.resetRelayFallback(remoteId);
      }, RELAY_RESET_STABLE_MS),
    );
  }

  onDisconnected(remoteId: string): void {
    if (this.disconnectTimers.has(remoteId)) return;
    this.disconnectTimers.set(
      remoteId,
      this.schedule(() => {
        this.disconnectTimers.delete(remoteId);
        if (!this.ports.isInitiator(remoteId)) return;
        this.ports.restartIce(remoteId);
        this.armGiveUp(remoteId);
        this.armRebuild(remoteId);
      }, DISCONNECT_RESTART_MS),
    );
  }

  /** First offer or answer: give the pair its relay wait before a relay request. */
  onSignaled(remoteId: string): void {
    if (!this.rebuildTimers.has(remoteId)) this.armRebuild(remoteId);
    if (this.giveUpTimers.has(remoteId)) return;
    this.armGiveUp(remoteId);
  }

  /** TURN landed on the connection: the relay gets its full try before a rebuild. */
  onRelayApplied(remoteId: string): void {
    if (this.rebuildTimers.has(remoteId)) this.armRebuild(remoteId);
  }

  /**
   * Signaling works again after polls failed (#2937): broken links (failed, or
   * their offer never got out) are rebuilt now. Any other link still down gets a
   * short deadline instead of its backed-off one; ICE often heals a
   * `disconnected` one before that.
   */
  onSignalingBack(remoteIds: readonly string[]): void {
    for (const remoteId of remoteIds) {
      if (this.ports.isConnected?.(remoteId) === true) continue;
      this.rebuilds.delete(remoteId);
      if (this.ports.link?.(remoteId)?.broken === true) this.rebuildNow(remoteId);
      else this.armRebuild(remoteId, REBUILD_AFTER_SIGNALING_MS);
    }
  }

  /** The pair left (bye, roster, local removal): no timer may act on it any more. */
  forget(remoteId: string): void {
    for (const timers of [this.disconnectTimers, this.giveUpTimers, this.rebuildTimers]) {
      this.clear(timers, remoteId);
    }
    this.rebuilds.delete(remoteId);
  }

  /**
   * A link answer cut the pair's wait short while its timer was sleeping for the
   * longer one: keep the deadline measured from the original arm, and ask now if
   * it has passed. Not for a fallback, which lengthens the wait.
   */
  onWaitShortened(remoteId: string): void {
    const armedAt = this.armedAt.get(remoteId);
    if (armedAt === undefined || !this.giveUpTimers.has(remoteId)) return;
    this.clear(this.giveUpTimers, remoteId);
    const rest = armedAt + this.relayWait(remoteId) - Date.now();
    if (rest > 0) {
      this.waitUntilDue(remoteId, armedAt, rest);
      return;
    }
    this.requestIfNeeded(remoteId, "timeout");
  }

  /**
   * `failed` never heals by itself. The relay request goes first; the rebuild
   * follows soon (#2937: after a frozen browser every link lands here, and
   * clearing the disconnect timer used to leave them failed for good).
   */
  onFailed(remoteId: string): void {
    this.clear(this.disconnectTimers, remoteId);
    this.requestIfNeeded(remoteId, "failed");
    const timer = this.rebuildTimers.get(remoteId);
    const soon = (this.rebuilds.get(remoteId) ?? 0) === 0;
    if (soon || timer === undefined)
      this.armRebuild(remoteId, soon ? REBUILD_FAILED_MS : undefined);
  }

  /** `online` and `navigator.connection` `change`: every peer, then an immediate poll. */
  restartAll(remoteIds: readonly string[]): void {
    for (const remoteId of remoteIds) {
      this.clear(this.disconnectTimers, remoteId);
      this.ports.restartIce(remoteId);
      this.armGiveUp(remoteId);
      this.armRebuild(remoteId);
    }
  }

  dispose(): void {
    for (const timers of [
      this.disconnectTimers,
      this.giveUpTimers,
      this.stableTimers,
      this.rebuildTimers,
    ]) {
      for (const remoteId of [...timers.keys()]) this.clear(timers, remoteId);
    }
  }

  /** (Re)start the pair's rebuild deadline, on the offering side only. */
  private armRebuild(remoteId: string, firstDelay?: number): void {
    if (!this.ports.rebuild || !this.ports.isInitiator(remoteId)) return;
    this.clear(this.rebuildTimers, remoteId);
    const done = this.rebuilds.get(remoteId) ?? 0;
    const delay = firstDelay ?? Math.min(REBUILD_AFTER_MS * 2 ** done, REBUILD_MAX_MS);
    this.rebuildTimers.set(
      remoteId,
      this.schedule(() => {
        this.rebuildTimers.delete(remoteId);
        if (this.ports.isConnected?.(remoteId) === true) return;
        // Offline, the last offer hangs: wait for it instead of stacking new ones.
        if (this.ports.link?.(remoteId)?.offerSending === true) {
          this.armRebuild(remoteId);
          return;
        }
        this.rebuildNow(remoteId);
      }, delay),
    );
  }

  private rebuildNow(remoteId: string): void {
    if (!this.ports.rebuild || !this.ports.isInitiator(remoteId)) return;
    this.clear(this.rebuildTimers, remoteId);
    this.clear(this.disconnectTimers, remoteId);
    const count = (this.rebuilds.get(remoteId) ?? 0) + 1;
    // The mesh drops the old connection, which `forget`s the pair: count after.
    this.ports.rebuild(remoteId);
    this.rebuilds.set(remoteId, count);
    // The next deadline counts from this rebuild, whether or not its offer got out.
    this.armRebuild(remoteId);
  }

  private armGiveUp(remoteId: string): void {
    this.clear(this.giveUpTimers, remoteId);
    // Never sleep past the short wait: a link answer can shorten the wait after this read.
    const armedAt = Date.now();
    this.armedAt.set(remoteId, armedAt);
    this.waitUntilDue(remoteId, armedAt, Math.min(this.relayWait(remoteId), RELAY_ASK_MS));
  }

  /**
   * The pair's wait can change while the timer runs (a link answer shortens it, a
   * fallback to PHP lengthens it), so the wait is read again on fire and the
   * timer re-arms for the rest.
   */
  private waitUntilDue(remoteId: string, armedAt: number, delay: number): void {
    this.giveUpTimers.set(
      remoteId,
      this.schedule(() => {
        this.giveUpTimers.delete(remoteId);
        const rest = armedAt + this.relayWait(remoteId) - Date.now();
        if (rest > 0) {
          this.waitUntilDue(remoteId, armedAt, rest);
          return;
        }
        this.requestIfNeeded(remoteId, "timeout");
      }, delay),
    );
  }

  private relayWait(remoteId: string): number {
    return this.ports.relayWaitMs?.(remoteId) ?? RELAY_ASK_MS;
  }

  private requestIfNeeded(remoteId: string, reason: "timeout" | "failed"): void {
    if (this.ports.alreadyRequested(remoteId)) return;
    if (reason === "timeout" && this.ports.isConnected?.(remoteId) === true) return;
    const local = this.ports.localNet();
    if (!local) return;
    if (
      !shouldRequestRelay(local, this.ports.remoteNet(remoteId), this.ports.isInitiator(remoteId))
    ) {
      return;
    }
    this.ports.markRequested(remoteId);
    this.ports.requestRelay(remoteId, reason);
  }

  private schedule(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
    return (this.ports.schedule ?? setTimeout.bind(globalThis))(fn, ms);
  }

  private clear(timers: Map<string, ReturnType<typeof setTimeout>>, remoteId: string): void {
    const timer = timers.get(remoteId);
    if (timer === undefined) return;
    (this.ports.cancel ?? clearTimeout.bind(globalThis))(timer);
    timers.delete(remoteId);
  }
}
