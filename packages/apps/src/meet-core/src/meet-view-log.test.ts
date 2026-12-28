import { afterEach, describe, expect, it, vi } from "vitest";
import { setRtcDebugEnabled } from "@/lib/rtc/debug";
import {
  MeetSendStateLog,
  MeetViewLog,
  meetSendReason,
  meetViewSummary,
} from "@/meet-core/src/meet-view-log";
import type { MeetSendTree, StoredViewHint } from "@/meet-core/src/meet-send-encoding";
import { VIEW_HINT_TUNING } from "@/meet-core/src/meet-video-hints";

const pc = {} as RTCPeerConnection;
const GRID = { on: true, w: 183, h: 275, dpr: 2, feat: false } as const;

describe("MeetViewLog", () => {
  it("folds a repeat (a heartbeat) into the last entry and keeps the last 30", () => {
    const log = new MeetViewLog();
    log.add("ada", "sent", "off", 1000);
    log.add("ada", "sent", "off", 6000);
    log.add("ada", "sent", "183x275@2", 7000);
    expect(log.snapshot().ada).toEqual([
      { kind: "sent", text: "off", first: 1000, last: 6000, count: 2 },
      { kind: "sent", text: "183x275@2", first: 7000, last: 7000, count: 1 },
    ]);
    for (let i = 0; i < 40; i += 1) log.add("bob", "heard", `v${i}`, i);
    expect(log.snapshot().bob).toHaveLength(30);
    expect(meetViewSummary(null)).toBe("none");
  });
});

describe("meetSendReason", () => {
  const hints = (view: StoredViewHint["view"], at: number) =>
    new Map<string, StoredViewHint>([["ada", { pc, view, at }]]);
  const base = { remoteId: "ada", pc, cameraOn: true, tree: null as MeetSendTree | null };

  it("names why video to a link is off", () => {
    expect(meetSendReason({ ...base, hints: hints({ on: false }, 1000), now: 4000 })).toEqual({
      on: false,
      why: "view not shown, heard 3.0s ago",
    });
    expect(meetSendReason({ ...base, cameraOn: false, hints: new Map() }).why).toBe("camera off");
    const tree: MeetSendTree = {
      paused: new Set(),
      uplift: new Map(),
      capped: new Map([["ada", "off"]]),
    };
    expect(meetSendReason({ ...base, tree, hints: hints(GRID, 0), now: 0 })).toEqual({
      on: false,
      why: "send budget",
    });
  });

  it("says when a stale not-shown view lets video through, and when it is on", () => {
    const stale = meetSendReason({
      ...base,
      hints: hints({ on: false }, 0),
      now: VIEW_HINT_TUNING.staleOffMs + 1,
    });
    expect(stale.on).toBe(true);
    expect(stale.why).toContain("stale not-shown view");
    expect(meetSendReason({ ...base, hints: hints(GRID, 0), now: 0 })).toEqual({
      on: true,
      why: "view 183x275@2",
    });
    expect(meetSendReason({ ...base, hints: new Map() }).why).toBe("no view heard");
  });
});

describe("MeetSendStateLog", () => {
  afterEach(() => {
    setRtcDebugEnabled(false);
    vi.restoreAllMocks();
  });

  const context = { cameraOn: true, hints: new Map<string, StoredViewHint>(), tree: null };

  it("writes the send-state console line only with the Meet debug flag on", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const log = new MeetViewLog();
    const states = new MeetSendStateLog(log);

    setRtcDebugEnabled(false);
    states.note([{ remoteId: "ada", pc }], context);
    expect(info).not.toHaveBeenCalled();
    expect(log.snapshot().ada).toEqual([
      expect.objectContaining({ kind: "send", text: "on: no view heard" }),
    ]);

    setRtcDebugEnabled(true);
    states.note([{ remoteId: "bob", pc }], context);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith("[meet] send video to bob: on (no view heard)");
  });
});
