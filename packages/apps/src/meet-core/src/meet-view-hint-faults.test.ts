import { describe, expect, it } from "vitest";
import { parseMeetDcView, type MeetDcViewFrame } from "@/lib/rtc/session/meet-data-channel";
import {
  STALE_OFF_VIEW,
  viewHintForLink,
  type MeetViewHints,
} from "@/meet-core/src/meet-send-encoding";
import { VIEW_HINT_TUNING } from "@/meet-core/src/meet-video-hints";
import { MeetViewRegistry } from "@/meet-core/src/meet-view-registry";

/**
 * The view hint path end to end on one manual clock, with faults injected on
 * the wire (the frozen phone tiles after joins, found by the stability
 * matrix): the viewer's registry, the Meet data channel between the two
 * tabs, and the sender's hint store that decides `encodings[0].active`.
 *
 * The wire is `closed` (the frame is dropped and the sender says so),
 * `lossy` (the frame is lost though the send looked fine), `stalled` (frames
 * wait and arrive in order when the stall ends: SCTP is reliable) or `open`.
 * `renegotiate()` gives the link a new peer connection; its old hints stop
 * applying.
 *
 * Every case asks one thing: once the fault ends, does a tile in view get
 * video again within a heartbeat (`refreshMs`), and never later than a stale
 * hint's age (`staleOffMs`)?
 */
function link() {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const wire = { mode: "closed" as "closed" | "lossy" | "stalled" | "open" };
  const queue: MeetDcViewFrame[] = [];
  let pc = {} as RTCPeerConnection;
  const hints: MeetViewHints = new Map();
  const deliver = (frame: MeetDcViewFrame) => {
    const view = parseMeetDcView(JSON.stringify(frame));
    if (view) hints.set("ada", { pc, view, at: now });
  };
  const registry = new MeetViewRegistry({
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id as number);
    },
    dpr: () => 1,
    documentHidden: () => false,
  });
  registry.attach({
    send: (_remoteId, frame) => {
      if (wire.mode === "closed") return false;
      if (wire.mode === "stalled") queue.push({ ...frame });
      else if (wire.mode === "open") deliver({ ...frame });
      return true;
    },
  });
  // The session ticks the registry on its own interval, from the join.
  let nextBeat = VIEW_HINT_TUNING.settleTickMs;
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      const beatDue = nextBeat <= end && (!due || nextBeat <= due[1].at);
      if (beatDue) {
        now = nextBeat;
        nextBeat += VIEW_HINT_TUNING.settleTickMs;
        registry.tick();
        continue;
      }
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].fn();
    }
    now = end;
  };
  /** Whether the sender's encoding to this viewer is active now. */
  const sending = () => {
    const view = viewHintForLink({ remoteId: "ada", pc }, hints, now);
    return view === null || view.on;
  };
  /** Milliseconds until the sender sends video to this viewer again, up to `limit`. */
  const msUntilSending = (limit: number) => {
    for (let waited = 0; waited <= limit; waited += 50) {
      if (sending()) return waited;
      advance(50);
    }
    return Number.POSITIVE_INFINITY;
  };
  // Where the tile really is; the observers may not have said so.
  const geometry = { inView: true };
  const tile = registry.register("ada", {
    featured: false,
    recheck: () => tile.setInView(geometry.inView),
  });
  tile.update({ w: 183, h: 275 });
  return {
    registry,
    wire,
    geometry,
    tile,
    hints,
    advance,
    sending,
    msUntilSending,
    now: () => now,
    open: () => {
      wire.mode = "open";
      registry.channelOpened("ada");
    },
    endStall: () => {
      wire.mode = "open";
      for (const frame of queue.splice(0)) deliver(frame);
    },
    renegotiate: () => {
      pc = {} as RTCPeerConnection;
    },
  };
}

/** A heartbeat plus the step-up debounce and the per-link rate limit. */
const HEAL_MS =
  VIEW_HINT_TUNING.refreshMs + VIEW_HINT_TUNING.upDebounceMs + VIEW_HINT_TUNING.minIntervalMs;

/** The settle tick plus the step-up debounce and the per-link rate limit: under 2 s. */
const SETTLED_HEAL_MS =
  VIEW_HINT_TUNING.settleTickMs + VIEW_HINT_TUNING.upDebounceMs + VIEW_HINT_TUNING.minIntervalMs;

/** Hide the tile until the sender has heard "not shown". */
function hearOff(l: ReturnType<typeof link>) {
  l.geometry.inView = false;
  l.tile.setInView(false);
  l.advance(VIEW_HINT_TUNING.downHoldMs + VIEW_HINT_TUNING.minIntervalMs);
  expect(l.sending()).toBe(false);
}

describe("view hints under faults", () => {
  it("a tile in view before the link connects gets video as soon as the channel opens", () => {
    const l = link();
    l.advance(8_000);
    l.open();
    expect(l.sending()).toBe(true);
    // And it stays on through the heartbeats.
    l.advance(30_000);
    expect(l.sending()).toBe(true);
  });

  it("a view sent before the channel opens is not lost: the latest one goes out on open", () => {
    const l = link();
    l.tile.setInView(false);
    l.advance(3_000);
    l.geometry.inView = true;
    l.tile.setInView(true);
    l.advance(1_000);
    l.open();
    expect(l.sending()).toBe(true);
  });

  it("an opening nobody noticed (no channelOpened) heals on the next heartbeat", () => {
    const l = link();
    l.open();
    hearOff(l);
    // The channel closes and opens again without an open event reaching the registry.
    l.wire.mode = "closed";
    l.geometry.inView = true;
    l.tile.setInView(true);
    l.advance(1_000);
    l.wire.mode = "open";
    expect(l.msUntilSending(HEAL_MS)).toBeLessThanOrEqual(HEAL_MS);
  });

  it("a lost shown-hint on the wire heals on the next heartbeat", () => {
    const l = link();
    l.open();
    hearOff(l);
    l.wire.mode = "lossy";
    l.geometry.inView = true;
    l.tile.setInView(true);
    l.advance(VIEW_HINT_TUNING.upDebounceMs + VIEW_HINT_TUNING.minIntervalMs);
    l.wire.mode = "open";
    expect(l.sending()).toBe(false);
    expect(l.msUntilSending(HEAL_MS)).toBeLessThanOrEqual(HEAL_MS);
  });

  it("after renegotiation the sender does not keep the old connection's not-shown hint", () => {
    const l = link();
    l.open();
    hearOff(l);
    l.geometry.inView = true;
    l.tile.setInView(true);
    l.renegotiate();
    // Old hints do not apply to the new connection: today's profile, so video.
    expect(l.sending()).toBe(true);
    l.open();
    expect(l.sending()).toBe(true);
  });

  it("a 15 s stall delivers the latest view when it ends", () => {
    const l = link();
    l.open();
    hearOff(l);
    l.wire.mode = "stalled";
    l.geometry.inView = true;
    l.tile.setInView(true);
    l.advance(15_000);
    l.endStall();
    expect(l.sending()).toBe(true);
  });

  it("a 15 s stall that drops the channel heals within a heartbeat of it coming back", () => {
    const l = link();
    l.open();
    hearOff(l);
    l.wire.mode = "closed";
    l.geometry.inView = true;
    l.tile.setInView(true);
    l.advance(15_000);
    l.wire.mode = "open";
    expect(l.msUntilSending(HEAL_MS)).toBeLessThanOrEqual(HEAL_MS);
  });

  it("a viewer that says nothing more never keeps the sender off longer than a stale hint's age", () => {
    const l = link();
    l.open();
    hearOff(l);
    // The viewer goes silent (an old client, or a wire that stays lossy).
    l.wire.mode = "lossy";
    l.geometry.inView = true;
    l.tile.setInView(true);
    const waited = l.msUntilSending(VIEW_HINT_TUNING.staleOffMs + 1_000);
    expect(waited).toBeLessThanOrEqual(VIEW_HINT_TUNING.staleOffMs + 50);
    expect(viewHintForLink({ remoteId: "ada", pc: {} as RTCPeerConnection }, l.hints)).toBeNull();
    expect(STALE_OFF_VIEW.on).toBe(true);
  });

  it("a tile really out of view stays paused: the heartbeat keeps its not-shown hint fresh", () => {
    const l = link();
    l.open();
    hearOff(l);
    l.advance(VIEW_HINT_TUNING.staleOffMs * 5);
    expect(l.sending()).toBe(false);
  });

  it("a tile that comes into view without an observer event heals within 2 s of the grid reflowing", () => {
    const l = link();
    l.open();
    hearOff(l);
    l.advance(VIEW_HINT_TUNING.settleMs);
    // The grid reflowed and moved the tile into view; the observers said nothing.
    l.geometry.inView = true;
    l.registry.settle();
    expect(SETTLED_HEAL_MS).toBeLessThan(2_000);
    expect(l.msUntilSending(2_000)).toBeLessThan(2_000);
  });

  it("the same miss with no grid event at all heals within one heartbeat", () => {
    const l = link();
    l.open();
    hearOff(l);
    l.advance(VIEW_HINT_TUNING.settleMs);
    l.geometry.inView = true;
    expect(l.msUntilSending(HEAL_MS)).toBeLessThanOrEqual(HEAL_MS);
  });

  it("a lost shown-hint while the call settles (joins) heals within 2 s", () => {
    const l = link();
    l.open();
    hearOff(l);
    l.registry.settle();
    l.wire.mode = "lossy";
    l.geometry.inView = true;
    l.tile.setInView(true);
    l.advance(VIEW_HINT_TUNING.upDebounceMs + VIEW_HINT_TUNING.minIntervalMs);
    l.wire.mode = "open";
    expect(l.sending()).toBe(false);
    expect(l.msUntilSending(2_000)).toBeLessThan(2_000);
  });

  it("settled, a link that changes nothing hears its view once per heartbeat, not every tick", () => {
    const l = link();
    const frames: number[] = [];
    l.registry.attach({ send: () => void frames.push(l.now()) });
    l.open();
    l.advance(VIEW_HINT_TUNING.settleMs + VIEW_HINT_TUNING.refreshMs);
    const start = frames.length;
    l.advance(VIEW_HINT_TUNING.refreshMs * 4);
    expect(frames.length - start).toBeLessThanOrEqual(4);
    expect(frames.length - start).toBeGreaterThanOrEqual(3);
  });
});
