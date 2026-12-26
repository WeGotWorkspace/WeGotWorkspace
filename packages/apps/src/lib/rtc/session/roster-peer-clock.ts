import { GIVE_UP_AFTER_FAILED_DIALS } from "@/lib/rtc/session/ice-recovery";
import type { MeshPollCadenceSnapshot } from "@/lib/rtc/session/poll-cadence";
import type { RtcLinkState } from "@/lib/rtc/types";

/**
 * How long a rostered peer may hold a room at the fast poll without a link.
 * A peer that can never link (a page that closed without its leave beacon, or
 * a browser whose WebRTC stays down) would otherwise keep the room polling at
 * the connecting cadence until the server times it out, or forever (#2156).
 */
export const UNLINKED_PEER_FAST_WINDOW_MS = 20_000;

/**
 * How long a dial may ride the signaling lane (#2419, #2460). A healthy dial
 * links in a few seconds; a peer that has not linked by then, or whose link
 * failed, polls at the fast cadence but from the background budget, so a stale
 * roster entry cannot push a room past the host's per-IP limit.
 */
export const LANE_DIAL_MS = 6_000;

/**
 * Remembers when each rostered peer appeared and when a link to it last
 * dropped. The poll cadence reads it to tell a peer that is still being
 * dialled from one that is not going to link.
 */
export class RosterPeerClock {
  private readonly pendingSince = new Map<string, number>();

  private readonly linked = new Set<string>();

  /** Failed dials per peer since it was last connected (`IceRecovery`, #2985). */
  private readonly failedDials = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  /** The roster a poll or join returned, without this peer itself. */
  noteRoster(peerIds: readonly string[]): void {
    const now = this.now();
    const next = new Set(peerIds);
    for (const id of next) {
      if (!this.pendingSince.has(id)) this.pendingSince.set(id, now);
    }
    for (const id of [...this.pendingSince.keys()]) {
      if (next.has(id)) continue;
      this.pendingSince.delete(id);
      this.linked.delete(id);
      this.failedDials.delete(id);
    }
  }

  /**
   * A dial of this peer failed while signaling worked. After the second the
   * peer has likely vanished (a lid closed for good): it stops holding the room
   * at the fast poll and on the signaling lane until it connects again or
   * leaves the roster (#2985).
   */
  noteFailedDial(peerId: string, count: number): void {
    this.failedDials.set(peerId, count);
  }

  /** The peer connected again. */
  noteDialOk(peerId: string): void {
    this.failedDials.delete(peerId);
  }

  /** This clock as `IceRecovery`'s dial port, also telling a caller with its own clock. */
  withListener(listener: {
    onDialFailed?: (peerId: string, count: number) => void;
    onDialOk?: (peerId: string) => void;
  }): Pick<RosterPeerClock, "noteFailedDial" | "noteDialOk"> {
    return {
      noteFailedDial: (peerId, count) => {
        this.noteFailedDial(peerId, count);
        listener.onDialFailed?.(peerId, count);
      },
      noteDialOk: (peerId) => {
        this.noteDialOk(peerId);
        listener.onDialOk?.(peerId);
      },
    };
  }

  private givenUp(peerId: string): boolean {
    return (this.failedDials.get(peerId) ?? 0) >= GIVE_UP_AFTER_FAILED_DIALS;
  }

  /**
   * Milliseconds this peer has been waiting for a link. A link that drops
   * starts a fresh wait, so a reconnect gets the fast poll again.
   */
  private unlinkedForMs(peerId: string, linkedNow: boolean): number {
    const now = this.now();
    if (linkedNow) {
      this.linked.add(peerId);
      return 0;
    }
    if (this.linked.delete(peerId) || !this.pendingSince.has(peerId)) {
      this.pendingSince.set(peerId, now);
    }
    return now - (this.pendingSince.get(peerId) ?? now);
  }

  /** True while an unlinked peer is new enough to deserve the fast poll. */
  isDialing(peerId: string, linkedNow: boolean): boolean {
    if (linkedNow) {
      this.unlinkedForMs(peerId, true);
      return false;
    }
    const waited = this.unlinkedForMs(peerId, false);
    return !this.givenUp(peerId) && waited < UNLINKED_PEER_FAST_WINDOW_MS;
  }

  /**
   * True while a dial is fresh enough for the signaling lane: unlinked for less
   * than `LANE_DIAL_MS`, and its link has not failed or closed. A rejoin or a
   * dropped link starts a fresh dial.
   */
  isFreshDial(peerId: string, linkedNow: boolean, state: RtcLinkState | null): boolean {
    if (linkedNow) {
      this.unlinkedForMs(peerId, true);
      return false;
    }
    const waited = this.unlinkedForMs(peerId, false);
    if (state === "failed" || state === "closed" || this.givenUp(peerId)) return false;
    return waited < LANE_DIAL_MS;
  }

  /** The clock's answers for a `MeshPollCadenceSnapshot`. */
  cadenceHooks(): Pick<MeshPollCadenceSnapshot, "isDialing" | "isFreshDial"> {
    return {
      isDialing: (peerId, linkedNow) => this.isDialing(peerId, linkedNow),
      isFreshDial: (peerId, linkedNow, state) => this.isFreshDial(peerId, linkedNow, state),
    };
  }

  /**
   * Records the links as they change, so a drop starts its wait now and not
   * at the next poll, which may be 40 s away. True when a link dropped.
   */
  noteLinks(peerIds: readonly string[], isLinked: (peerId: string) => boolean): boolean {
    let dropped = false;
    for (const id of peerIds) {
      const linkedNow = isLinked(id);
      if (!linkedNow && this.linked.has(id)) dropped = true;
      this.isDialing(id, linkedNow);
    }
    return dropped;
  }

  reset(): void {
    this.pendingSince.clear();
    this.linked.clear();
    this.failedDials.clear();
  }
}
