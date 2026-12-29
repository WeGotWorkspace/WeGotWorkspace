import { isRtcDebugEnabled } from "@/lib/rtc/debug";
import type { MeetDcView } from "@/lib/rtc/session/meet-data-channel";
import {
  meetViewHintStale,
  type MeetSendTree,
  type StoredViewHint,
} from "@/meet-core/src/meet-send-encoding";

/**
 * A short history per remote of the view frames this tab sent and heard, and
 * of its video to that remote going on or off with the cause. Small and kept
 * in every build; while the Meet debug flag is on, a stability run can read why
 * a link paused (`globalThis.__wgwMeetViewLog()`). A repeat of the last entry (a
 * heartbeat) only moves its time and counts up.
 */
export type MeetViewLogEntry = {
  kind: "sent" | "heard" | "send";
  text: string;
  /** Epoch ms of the first and the latest time. */
  first: number;
  last: number;
  count: number;
};

const KEEP = 30;

export class MeetViewLog {
  private readonly entries = new Map<string, MeetViewLogEntry[]>();

  add(remoteId: string, kind: MeetViewLogEntry["kind"], text: string, now = Date.now()): void {
    const list = this.entries.get(remoteId) ?? [];
    const last = list.at(-1);
    if (last && last.kind === kind && last.text === text) {
      last.last = now;
      last.count += 1;
    } else {
      list.push({ kind, text, first: now, last: now, count: 1 });
      if (list.length > KEEP) list.splice(0, list.length - KEEP);
    }
    this.entries.set(remoteId, list);
  }

  forget(remoteId: string): void {
    this.entries.delete(remoteId);
  }

  clear(): void {
    this.entries.clear();
  }

  snapshot(): Record<string, MeetViewLogEntry[]> {
    return Object.fromEntries(
      [...this.entries].map(([id, list]) => [id, list.map((entry) => ({ ...entry }))]),
    );
  }
}

/** A view frame in a few characters: off, or size, dpr and featured. */
export function meetViewSummary(view: MeetDcView | null): string {
  if (view === null) return "none";
  if (!view.on) return "off";
  return `${view.w}x${view.h}@${view.dpr}${view.feat ? " feat" : ""}`;
}

/**
 * Whether this tab sends video to `remoteId` now, and why: the order in which
 * `applyMeetSendEncodings` decides it.
 */
export function meetSendReason(input: {
  remoteId: string;
  pc: RTCPeerConnection;
  cameraOn: boolean;
  hints: ReadonlyMap<string, StoredViewHint>;
  tree: MeetSendTree | null;
  now?: number;
}): { on: boolean; why: string } {
  const { remoteId, pc, tree } = input;
  const now = input.now ?? Date.now();
  if (!input.cameraOn) return { on: false, why: "camera off" };
  if (tree?.paused.has(remoteId)) return { on: false, why: "relayed frames" };
  if (tree?.uplift.has(remoteId)) return { on: true, why: "relay uplift" };
  const stored = input.hints.get(remoteId);
  const hint = stored && stored.pc === pc ? stored : null;
  const age = hint?.at === undefined ? "" : `, heard ${((now - hint.at) / 1000).toFixed(1)}s ago`;
  if (!hint)
    return { on: true, why: stored ? "view heard on an older connection" : "no view heard" };
  if (!hint.view.on) {
    if (meetViewHintStale(hint, now))
      return { on: true, why: `stale not-shown view${age}: small rung` };
    return { on: false, why: `view not shown${age}` };
  }
  const capped = tree?.capped?.get(remoteId);
  if (capped === "off") return { on: false, why: "send budget" };
  return {
    on: true,
    why: `view ${meetViewSummary(hint.view)}${capped ? ` (budget: ${capped})` : ""}`,
  };
}

/**
 * Per link, whether video goes on or off and why: a log entry on every
 * apply, and with the Meet debug flag on, one console line when the state
 * changes (camera off is every link at once, so the log is enough).
 */
export class MeetSendStateLog {
  private readonly states = new Map<string, string>();

  constructor(private readonly log: MeetViewLog) {}

  note(
    links: readonly { remoteId: string; pc: RTCPeerConnection }[],
    context: {
      cameraOn: boolean;
      hints: ReadonlyMap<string, StoredViewHint>;
      tree: MeetSendTree | null;
    },
  ): void {
    for (const { remoteId, pc } of links) {
      const { on, why } = meetSendReason({ remoteId, pc, ...context });
      const state = on ? "on" : "off";
      if (this.states.get(remoteId) !== state) {
        this.states.set(remoteId, state);
        if (context.cameraOn && isRtcDebugEnabled())
          console.info(`[meet] send video to ${remoteId}: ${on ? "on" : "OFF"} (${why})`);
      }
      this.log.add(remoteId, "send", `${state}: ${why.replace(/, heard [0-9.]+s ago/, "")}`);
    }
  }

  clear(): void {
    this.states.clear();
  }
}
