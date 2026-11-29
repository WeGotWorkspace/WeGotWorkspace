import {
  MEET_DC_VIEW_DPR_MAX,
  MEET_DC_VIEW_DPR_MIN,
  MEET_DC_VIEW_SIZE_MAX,
  meetDcViewFrame,
  type MeetDcViewFrame,
} from "@/lib/rtc/session/meet-data-channel";
import {
  fpsForView,
  rungForView,
  rungStepDownClears,
  VIEW_HINT_TUNING,
  type ShownView,
} from "@/meet-core/src/meet-video-hints";

/**
 * Receiver side of video hints (#2463). Each surface that shows a remote's
 * video registers an element; the registry derives one view per remote (the
 * largest element, featured if any is) and tells that remote's connection,
 * with a short debounce for a step up and a hold for a step down.
 *
 * Shown is a layout fact, never a media fact: a tile registers while it is
 * mounted with playback, whether or not frames arrive. Until #2464 the
 * registry never reports "not shown".
 */

export type MeetViewTransport = {
  /** Send on the Meet data channel to this remote; dropped while it is closed. */
  send: (remoteId: string, frame: MeetDcViewFrame) => void;
};

export type MeetViewRegistryDeps = {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
  /** `window.devicePixelRatio`, read when a frame is built. */
  dpr: () => number;
};

export type MeetViewEntry = {
  /** The element's size in CSS pixels (`getBoundingClientRect`). */
  update: (size: { w: number; h: number }) => void;
  unregister: () => void;
};

type ElementView = { w: number; h: number; featured: boolean };

type Pending = { kind: "up" | "down"; timer: unknown };

type RemoteState = {
  elements: Map<number, ElementView>;
  sent: ShownView | null;
  sentAt: number;
  pending: Pending | null;
};

type Step = "up" | "down" | "same";

function clampSize(value: number): number {
  return Math.min(MEET_DC_VIEW_SIZE_MAX, Math.max(1, Math.round(value)));
}

function clampDpr(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(MEET_DC_VIEW_DPR_MAX, Math.max(MEET_DC_VIEW_DPR_MIN, value));
}

function compare(current: number, next: number): Step {
  if (next > current) return "up";
  if (next < current) return "down";
  return "same";
}

/**
 * Whether `next` is a step up or down from what the sender last heard. Uses
 * the sender's own ladder, so both sides agree on what a step is. A rung step
 * down also needs the band, so a tile resting on a boundary does not flap.
 */
export function viewStep(sent: ShownView | null, next: ShownView): Step {
  if (!sent) return "up";
  const fromRung = rungForView(sent);
  const toRung = rungForView(next);
  let rung = compare(fromRung.height, toRung.height);
  if (rung === "down" && !rungStepDownClears(next, toRung)) rung = "same";
  const steps = [
    compare(Number(sent.feat), Number(next.feat)),
    rung,
    compare(fpsForView(sent), fpsForView(next)),
  ];
  if (steps.includes("up")) return "up";
  if (steps.includes("down")) return "down";
  return "same";
}

export class MeetViewRegistry {
  private transport: MeetViewTransport | null = null;

  private readonly remotes = new Map<string, RemoteState>();

  private nextElementId = 1;

  constructor(private readonly deps: MeetViewRegistryDeps) {}

  /** The call session connects the registry to its data channels. */
  attach(transport: MeetViewTransport): void {
    this.transport = transport;
  }

  /** The call ended: forget what each sender heard. Registered tiles stay. */
  detach(transport?: MeetViewTransport): void {
    if (transport && this.transport !== transport) return;
    this.transport = null;
    for (const state of this.remotes.values()) {
      this.cancel(state);
      state.sent = null;
      state.sentAt = Number.NEGATIVE_INFINITY;
    }
  }

  register(remoteId: string, options: { featured: boolean }): MeetViewEntry {
    const id = this.nextElementId++;
    const state = this.state(remoteId);
    state.elements.set(id, { w: 0, h: 0, featured: options.featured });
    return {
      update: (size) => {
        const element = state.elements.get(id);
        if (!element) return;
        element.w = size.w;
        element.h = size.h;
        this.evaluate(remoteId);
      },
      unregister: () => {
        state.elements.delete(id);
        this.evaluate(remoteId);
      },
    };
  }

  /**
   * A new Meet data channel to this remote opened. Its sender starts from
   * today's profile, so the current view goes out at once.
   */
  channelOpened(remoteId: string): void {
    const state = this.state(remoteId);
    this.cancel(state);
    state.sent = null;
    state.sentAt = Number.NEGATIVE_INFINITY;
    const view = this.currentView(state);
    if (view) this.send(remoteId, state, view);
  }

  private state(remoteId: string): RemoteState {
    let state = this.remotes.get(remoteId);
    if (!state) {
      state = {
        elements: new Map(),
        sent: null,
        sentAt: Number.NEGATIVE_INFINITY,
        pending: null,
      };
      this.remotes.set(remoteId, state);
    }
    return state;
  }

  /**
   * The largest registered element, featured if any is. An element that
   * measures 0 adds no size: the last size sent stands, or 1 × 1.
   */
  private currentView(state: RemoteState): ShownView | null {
    if (state.elements.size === 0) return null;
    let largest: ElementView | null = null;
    let featured = false;
    for (const element of state.elements.values()) {
      featured ||= element.featured;
      if (element.w <= 0 || element.h <= 0) continue;
      if (!largest || element.w * element.h > largest.w * largest.h) largest = element;
    }
    const size = largest ?? state.sent ?? { w: 1, h: 1 };
    return {
      on: true,
      w: clampSize(size.w),
      h: clampSize(size.h),
      dpr: clampDpr(this.deps.dpr()),
      feat: featured,
    };
  }

  private evaluate(remoteId: string): void {
    const state = this.state(remoteId);
    const view = this.currentView(state);
    const step = view ? viewStep(state.sent, view) : "same";
    if (step === "same") {
      this.cancel(state);
      return;
    }
    if (step === "up") {
      // Debounce: a resize burst ends in one frame for the settled size.
      this.cancel(state);
      this.schedule(remoteId, state, "up", VIEW_HINT_TUNING.upDebounceMs);
      return;
    }
    // Down: the lower state must hold; further changes that stay lower keep the clock.
    if (state.pending?.kind === "down") return;
    this.cancel(state);
    this.schedule(remoteId, state, "down", VIEW_HINT_TUNING.downHoldMs);
  }

  private schedule(remoteId: string, state: RemoteState, kind: Pending["kind"], ms: number): void {
    const timer = this.deps.setTimeout(() => {
      state.pending = null;
      this.fire(remoteId, state, kind);
    }, ms);
    state.pending = { kind, timer };
  }

  private fire(remoteId: string, state: RemoteState, kind: Pending["kind"]): void {
    const view = this.currentView(state);
    if (!view || viewStep(state.sent, view) === "same") return;
    const wait = state.sentAt + VIEW_HINT_TUNING.minIntervalMs - this.deps.now();
    if (wait > 0) {
      this.schedule(remoteId, state, kind, wait);
      return;
    }
    this.send(remoteId, state, view);
  }

  private send(remoteId: string, state: RemoteState, view: ShownView): void {
    const transport = this.transport;
    if (!transport) return;
    transport.send(remoteId, meetDcViewFrame(view));
    state.sent = view;
    state.sentAt = this.deps.now();
  }

  private cancel(state: RemoteState): void {
    if (state.pending) this.deps.clearTimeout(state.pending.timer);
    state.pending = null;
  }
}

/**
 * One registry for the page: a browser tab is in at most one call, and tiles
 * reach it without threading the session through the stage.
 */
export const meetViewRegistry = new MeetViewRegistry({
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id as ReturnType<typeof setTimeout>),
  dpr: () => (typeof window === "undefined" ? 1 : window.devicePixelRatio),
});
