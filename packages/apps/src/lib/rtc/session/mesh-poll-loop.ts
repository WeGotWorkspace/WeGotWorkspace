import {
  isUnchangedPollResponse,
  type HttpSignalingPollInput,
  type HttpSignalingPollResponse,
  type HttpSignalingPollResult,
} from "@/lib/rtc/signaling/http-client";
import {
  hasStableCollabTopology,
  isAnyPeerFreshDial,
  steadyPollDelayMs,
  type MeshPollCadenceSnapshot,
} from "@/lib/rtc/session/poll-cadence";
import {
  pushHeartbeatCovers,
  pushHeartbeatIncludes,
  registerPushHeartbeatPeer,
} from "@/lib/rtc/session/push-heartbeat-peers";
import { signalLane } from "@/lib/traffic/signaling-lane-client";
import { pushRoomDoorbell, type RoomDoorbell } from "@/lib/rtc/session/room-doorbell";
import type { RtcPollIntervals } from "@/lib/rtc/types";

/**
 * Join/poll timer for one mesh. Kept off `RtcPeerMesh` so that file stays
 * under the 800-line ceiling.
 */
export type MeshPollLoopContext = {
  myId: () => string | null;
  poll: (input: HttpSignalingPollInput) => Promise<HttpSignalingPollResponse>;
  pollInput: () => Omit<HttpSignalingPollInput, "peerId">;
  setRosterSig: (sig: string | null) => void;
  onPoll: (data: HttpSignalingPollResult) => Promise<void>;
  pollIntervals: () => RtcPollIntervals;
  cadence: () => MeshPollCadenceSnapshot;
  shouldRecover: (error: unknown) => boolean;
  recover: () => Promise<void>;
  onPollError?: (error: unknown) => void;
  onPollRoundTrip?: (elapsedMs: number) => void;
  /** A poll got through after one or more failed: signaling works again (#2937). */
  onPollRecovered?: () => void;
  /**
   * Told whether signaling answers: each poll or send that got a response, each
   * poll that failed (the mesh's offer gate, #2985).
   */
  health?: () => { noteOk: () => void; noteFailed: () => void } | null;
  isVisible: () => boolean;
  log: (event: string, details?: unknown) => void;
  scheduleTimeout: typeof setTimeout;
  cancelTimeout: typeof clearTimeout;
  /**
   * The push doorbell (#2294). Undefined takes this browser's push hub; null turns it off,
   * so the room keeps its own cadence.
   */
  doorbell?: RoomDoorbell | null;
};

/** Below the worker's call window (45 s), so the doorbell read keeps its lane for the whole call. */
const MEET_CALL_KEEPALIVE_MS = 15_000;

/**
 * Kicked polls per minute that skip the service worker's background queue (#2804).
 * A kick means a dial is waiting on this poll: a doorbell ring for a newcomer, a
 * presence-link offer from a peer not on the roster yet, a peer hint or a reuse
 * fallback. Behind a full queue such a poll waited for seconds, up to the
 * governor's 30 s. A priority poll is the same request, sent sooner, and the
 * worker still charges it to the background budget.
 */
export const PRIORITY_POLLS_PER_MINUTE = 6;
const PRIORITY_WINDOW_MS = 60_000;

/**
 * A poll in flight this long is taken as hung when a send gets through (#2937):
 * 5 s after polls failed, else 30 s (the service worker may hold a poll that long).
 */
export const STUCK_AFTER_FAIL_MS = 5_000;
export const STUCK_MS = 30_000;

/**
 * A dial gets priority polls this long after its first kick. Kicks that keep
 * coming after that (a dial that is not going to link) queue as before, until
 * the loop has gone this long without a kick and a new dial starts.
 */
export const PRIORITY_DIAL_MS = 30_000;

/**
 * Push connecting polls a room once only when its last good poll started longer ago
 * than this. A newcomer who joined in the gap rings nothing (the first push state is a
 * baseline), but a room that polled just before (a page load, a push drop with the room
 * on its own 4 s cadence) has no gap worth a request: a burst of one poll per room at
 * connect emptied the shared background budget and held the chat and notes pulls behind it.
 */
export const PUSH_CONNECT_FRESH_MS = 5_000;

export class MeshPollLoop {
  private pollTimer: ReturnType<typeof setTimeout> | null = null;

  private pollInFlight = false;

  /** The last poll failed; the next one that gets through reports recovery. */
  private pollFailed = false;

  /** Start of the poll in flight, and its number: an abandoned poll's result is dropped. */
  private pollStartedAt = 0;
  private pollGeneration = 0;

  /** Start of the last poll that got an answer, for `PUSH_CONNECT_FRESH_MS`. */
  private lastOkPollStartedAt = 0;

  private pendingKick = false;

  /** The next poll was kicked: it may skip the background queue. */
  private priorityWanted = false;

  /** When recent priority polls went, for `PRIORITY_POLLS_PER_MINUTE`. */
  private priorityAt: number[] = [];

  /** First and latest kick of the dial in flight, for `PRIORITY_DIAL_MS`. */
  private dialKickedAt: { first: number; last: number } | null = null;

  /** The armed timer is a non-steady (kicked or connecting) poll. */
  private kickedTimerPending = false;

  private lastLoggedPollDelayMs: number | null = null;

  /** Between the first schedule and `stop()` / `release()`: a ring may poll. */
  private running = false;

  private readonly doorbell: RoomDoorbell | null;

  private doorbellCleanup: (() => void) | null = null;

  /** Re-sends the Meet `call` signal to the worker (#2419). */
  private callKeepAlive: ReturnType<typeof setTimeout> | null = null;

  /** This loop's peer as named on push reads (#2287), and its release. */
  private heartbeat: { peer: string; release: () => void } | null = null;

  constructor(private readonly context: MeshPollLoopContext) {
    this.doorbell = context.doorbell === undefined ? pushRoomDoorbell() : context.doorbell;
  }

  onVisibilityChange(): void {
    if (!this.context.myId()) return;
    if (this.context.isVisible()) {
      this.context.log("visibility-poll-restore");
      this.schedule(false);
      return;
    }
    // Reschedule so the hidden backoff (when applicable) kicks in without waiting a tick.
    this.schedule(true);
  }

  schedule(steady = false): void {
    if (!this.context.myId()) return;
    this.clearTimer();
    this.running = true;
    this.listenToDoorbell();
    const intervals = this.context.pollIntervals();
    const base = this.context.cadence();
    this.signalLane(base, steady);
    const pushHeartbeat = this.doorbell !== null && this.holdHeartbeat(base.channel);
    const cadence = { ...base, doorbell: this.doorbell?.connected === true, pushHeartbeat };
    const delay = steady ? steadyPollDelayMs(intervals, cadence) : intervals.connectingMs;
    this.logDelay(delay, steady, cadence);
    this.kickedTimerPending = !steady;
    // No steady poll: push reads keep the peer alive; a ring or a status change wakes us.
    if (!Number.isFinite(delay)) return;
    // An abandoned poll (`onSendOk`) must not reschedule: `kick()` armed its replacement.
    this.pollTimer = this.context.scheduleTimeout(() => {
      void this.pollOnce()
        .catch((e: unknown) => this.pollFailedOwned(e))
        .then((o) => {
          if (o) this.schedule(!this.takeKick());
        });
    }, delay);
  }

  private pollFailedOwned(error: unknown): boolean {
    this.handlePollError(error);
    return true;
  }

  /** Poll as soon as possible. Deferred when a poll is already in flight, never dropped. */
  kick(): void {
    this.priorityWanted = true;
    const now = Date.now();
    const dial = this.dialKickedAt;
    this.dialKickedAt =
      dial && now - dial.last < PRIORITY_DIAL_MS
        ? { first: dial.first, last: now }
        : { first: now, last: now };
    if (this.pollInFlight) {
      this.pendingKick = true;
      return;
    }
    this.schedule(false);
  }

  /**
   * A signaling send got through (#2937): HTTP works again. Poll now if polls were
   * failing, instead of waiting for a ring. A poll still hanging from the outage
   * (sent into a dead network) is abandoned, not waited out to its 45 s timeout.
   */
  onSendOk(): void {
    this.context.health?.()?.noteOk();
    const age = Date.now() - this.pollStartedAt;
    const stuck = this.pollInFlight && age >= (this.pollFailed ? STUCK_AFTER_FAIL_MS : STUCK_MS);
    if (!this.pollFailed && !stuck) return;
    if (stuck) {
      this.context.log("poll-abandoned", { ageMs: age });
      this.pollGeneration += 1;
      this.pollInFlight = false;
    }
    this.kick();
  }

  /** One priority poll for a kick, within its dial's window and the minute's cap. */
  private takePriority(now: number): boolean {
    if (!this.priorityWanted) return false;
    this.priorityWanted = false;
    const dial = this.dialKickedAt;
    if (!dial || now - dial.first > PRIORITY_DIAL_MS) return false;
    this.priorityAt = this.priorityAt.filter((at) => now - at < PRIORITY_WINDOW_MS);
    if (this.priorityAt.length >= PRIORITY_POLLS_PER_MINUTE) return false;
    this.priorityAt.push(now);
    return true;
  }

  private takeKick(): boolean {
    const kicked = this.pendingKick;
    this.pendingKick = false;
    return kicked;
  }

  /**
   * Signaling lane (#2419): every room tells the worker while a peer is still being
   * dialled, so its polls skip the background queue; a join is quick, and once linked
   * the peers talk over WebRTC. A Meet room also says it is in a call.
   */
  private signalLane(base: MeshPollCadenceSnapshot, steady: boolean): void {
    if (!steady && isAnyPeerFreshDial(base)) signalLane("negotiating");
    if (base.channel !== "meet") return;
    signalLane("call");
    // Behind the doorbell a quiet room schedules nothing, yet the worker's call
    // window is short: re-send it while the room runs.
    this.callKeepAlive ??= setTimeout(() => {
      this.callKeepAlive = null;
      if (this.running) this.signalLane(this.context.cadence(), true);
    }, MEET_CALL_KEEPALIVE_MS);
  }

  private dropCallKeepAlive(): void {
    if (this.callKeepAlive === null) return;
    clearTimeout(this.callKeepAlive);
    this.callKeepAlive = null;
  }

  stop(): void {
    if (this.running && this.context.cadence().channel === "meet") signalLane("left");
    this.dropCallKeepAlive();
    this.running = false;
    this.clearTimer();
    this.dropHeartbeat();
  }

  /** Names this loop's current peer on push reads; true when push carries its heartbeat. */
  private holdHeartbeat(channel: MeshPollCadenceSnapshot["channel"]): boolean {
    const peerId = this.context.myId();
    if (!peerId || !pushHeartbeatCovers(channel)) {
      this.dropHeartbeat();
      return false;
    }
    const peer = `${channel}:${peerId}`;
    if (this.heartbeat?.peer !== peer) {
      this.dropHeartbeat();
      this.heartbeat = { peer, release: registerPushHeartbeatPeer(channel, peerId) };
    }
    // Past the header's cap the push read does not name this peer: keep polling.
    return pushHeartbeatIncludes(channel, peerId);
  }

  private dropHeartbeat(): void {
    this.heartbeat?.release();
    this.heartbeat = null;
  }

  private clearTimer(): void {
    if (this.pollTimer === null) return;
    this.context.cancelTimeout(this.pollTimer);
    this.pollTimer = null;
    this.kickedTimerPending = false;
  }

  /** Drop the in-flight guard, the logged delay and the doorbell so the next join polls cleanly. */
  release(): void {
    if (this.running && this.context.cadence().channel === "meet") signalLane("left");
    this.dropCallKeepAlive();
    this.running = false;
    this.pollInFlight = false;
    this.pendingKick = false;
    this.priorityWanted = false;
    this.dialKickedAt = null;
    this.lastLoggedPollDelayMs = null;
    this.doorbellCleanup?.();
    this.doorbellCleanup = null;
    this.dropHeartbeat();
  }

  /**
   * A ring polls at once (a newcomer, a leaver or a message for this tab's peer); a status
   * change reschedules, so the heartbeat (or no poll at all, #2287) starts when push
   * connects and the room's own cadence comes back as soon as it drops.
   */
  private listenToDoorbell(): void {
    const doorbell = this.doorbell;
    if (!doorbell || this.doorbellCleanup) return;
    const unsubscribeRing = doorbell.subscribe(() => {
      if (!this.running) return;
      this.context.log("doorbell-ring");
      // A ring means a newcomer: the poll that finds them rides the lane too.
      signalLane("negotiating");
      this.kick();
    });
    const unsubscribeStatus = doorbell.subscribeStatus((connected) => {
      if (!this.running) return;
      // The first state on a push stream is only its baseline. A newcomer who joined
      // between this room's last poll and the connect rings nothing, and a quiet room
      // behind the doorbell polls at the heartbeat at most: poll once when push connects,
      // unless this room polled just before (`PUSH_CONNECT_FRESH_MS`).
      const catchUp = connected && this.connectCatchUpDue();
      if (catchUp && this.pollInFlight) this.pendingKick = true;
      // A kicked poll already armed must not slip to the heartbeat: the ring that arrives
      // with the response that connects push is delivered before the status change.
      if (this.pollInFlight || this.kickedTimerPending) return;
      this.schedule(!catchUp);
    });
    this.doorbellCleanup = () => {
      unsubscribeRing();
      unsubscribeStatus();
    };
  }

  /** The poll in flight, or else the last one answered, started too long ago to cover the gap. */
  private connectCatchUpDue(): boolean {
    const since = this.pollInFlight ? this.pollStartedAt : this.lastOkPollStartedAt;
    return Date.now() - since > PUSH_CONNECT_FRESH_MS;
  }

  private logDelay(delay: number, steady: boolean, cadence: MeshPollCadenceSnapshot): void {
    if (this.lastLoggedPollDelayMs === delay) return;
    this.lastLoggedPollDelayMs = delay;
    this.context.log("poll-interval", {
      delayMs: delay,
      steady,
      connectingMs: this.context.pollIntervals().connectingMs,
      idleCollab: hasStableCollabTopology(cadence),
    });
  }

  private handlePollError(error: unknown): void {
    if (this.context.shouldRecover(error)) {
      void this.context.recover();
      return;
    }
    this.context.log("poll-failed", { error });
    this.pollFailed = true;
    this.context.health?.()?.noteFailed();
    this.context.onPollError?.(error);
  }

  /** Resolves false when the poll was abandoned: a newer poll owns the loop. */
  private async pollOnce(): Promise<boolean> {
    const peerId = this.context.myId();
    if (!peerId || this.pollInFlight) return true;
    this.pollInFlight = true;
    const generation = ++this.pollGeneration;
    const started = Date.now();
    this.pollStartedAt = started;
    const priority = this.takePriority(started);
    try {
      const data = await this.context
        .poll({ ...this.context.pollInput(), peerId, ...(priority ? { priority } : {}) })
        .catch((error: unknown) => {
          if (generation === this.pollGeneration) throw error;
          return null;
        });
      // Abandoned while it hung (`onSendOk`): a newer poll owns the loop.
      if (data === null || generation !== this.pollGeneration) return false;
      this.lastOkPollStartedAt = started;
      this.context.health?.()?.noteOk();
      this.context.onPollRoundTrip?.(Math.max(0, Date.now() - started));
      if (this.pollFailed) {
        this.pollFailed = false;
        this.context.log("poll-recovered");
        this.context.onPollRecovered?.();
      }
      if (isUnchangedPollResponse(data)) {
        this.context.log("poll-unchanged", { status: 204 });
        return true;
      }
      this.context.log("poll-changed", { status: 200, peerCount: data.peers.length });
      this.context.setRosterSig(typeof data.rosterSig === "string" ? data.rosterSig : null);
      await this.context.onPoll(data);
      return generation === this.pollGeneration;
    } finally {
      if (generation === this.pollGeneration) this.pollInFlight = false;
    }
  }
}
