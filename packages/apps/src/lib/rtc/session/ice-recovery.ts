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

  private readonly stableTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly ports: IceRecoveryPorts) {}

  onConnected(remoteId: string): void {
    this.clear(this.disconnectTimers, remoteId);
    this.clear(this.giveUpTimers, remoteId);
    this.clear(this.stableTimers, remoteId);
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
      }, DISCONNECT_RESTART_MS),
    );
  }

  /** First offer or answer: give the pair its relay wait before a relay request. */
  onSignaled(remoteId: string): void {
    if (this.giveUpTimers.has(remoteId)) return;
    this.armGiveUp(remoteId);
  }

  onFailed(remoteId: string): void {
    this.clear(this.disconnectTimers, remoteId);
    this.requestIfNeeded(remoteId, "failed");
  }

  /** `online` and `navigator.connection` `change`: every peer, then an immediate poll. */
  restartAll(remoteIds: readonly string[]): void {
    for (const remoteId of remoteIds) {
      this.clear(this.disconnectTimers, remoteId);
      this.ports.restartIce(remoteId);
      this.armGiveUp(remoteId);
    }
  }

  dispose(): void {
    for (const timers of [this.disconnectTimers, this.giveUpTimers, this.stableTimers]) {
      for (const remoteId of [...timers.keys()]) this.clear(timers, remoteId);
    }
  }

  private armGiveUp(remoteId: string): void {
    this.clear(this.giveUpTimers, remoteId);
    // Never sleep past the short wait: a link answer can shorten the wait after this read.
    this.waitUntilDue(remoteId, Date.now(), Math.min(this.relayWait(remoteId), RELAY_ASK_MS));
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
