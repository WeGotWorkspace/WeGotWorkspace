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
  // The session's heartbeat runs on its own interval, from the join.
  let nextBeat = VIEW_HINT_TUNING.refreshMs;
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      const beatDue = nextBeat <= end && (!due || nextBeat <= due[1].at);
      if (beatDue) {
        now = nextBeat;
        nextBeat += VIEW_HINT_TUNING.refreshMs;
        registry.refresh();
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
  const tile = registry.register("ada", { featured: false });
  tile.update({ w: 183, h: 275 });
  return {
    registry,
    wire,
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

/** Hide the tile until the sender has heard "not shown". */
function hearOff(l: ReturnType<typeof link>) {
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
});
