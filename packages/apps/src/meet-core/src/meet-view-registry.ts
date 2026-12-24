import {
  MEET_SHOWN_RATIO,
  meetViewTiles,
  type MeetViewTile,
} from "@/meet-core/src/meet-visible-share";
import { isRtcDebugEnabled } from "@/lib/rtc/debug";
import {
  MEET_DC_VIEW_DPR_MAX,
  MEET_DC_VIEW_DPR_MIN,
  MEET_DC_VIEW_SIZE_MAX,
  meetDcViewFrame,
  type MeetDcView,
  type MeetDcViewFrame,
} from "@/lib/rtc/session/meet-data-channel";
import { clampVideoProfile, type VideoProfile } from "@/lib/rtc/video-profile";
import {
  fitFeaturedView,
  fpsForView,
  rungForView,
  rungStepDownClears,
  viewBitrateBps,
  viewerBudgetBps,
  viewerTotalBps,
  VIEW_HINT_TUNING,
  type ViewerCall,
} from "@/meet-core/src/meet-video-hints";
import { profileForPeerCount } from "@/meet-core/src/meet-video-sender";

/**
 * Receiver side of video hints (#2463, #2464). Each surface that shows a
 * remote's video registers an element; the registry derives one view per
 * remote (the largest element, featured if any is) and tells that remote's
 * connection, with a short debounce for a step up and a hold for a step down.
 *
 * Shown is a layout fact, never a media fact: a tile registers while it is
 * mounted with playback, whether or not frames arrive. A remote with no
 * registered element, and every remote while the document is hidden, is not
 * shown: its sender pauses video to this viewer (#2464). So is an element
 * scrolled out of view in the stage grid or the filmstrip. A remote video in
 * picture-in-picture counts as one small shown tile, also while hidden.
 *
 * A featured view is kept within the viewer's total: today's bitrate for
 * every remote person. Only the featured request is lowered for that, at
 * once when the total is over, so the receiver never waits out a hold.
 */

/** What the registry needs from the call for the viewer total. */
export type MeetViewCall = { remotePeers: number; maxVideoProfile: VideoProfile };

/** After a change that may move tiles, the re-check waits this long: the visibility observers report first. */
const SETTLE_RECHECK_MS = 250;

/**
 * While a grid scrolls, tiles measure again at most this often, and once this
 * long after the last scroll event (#2977). Long enough that the visibility
 * observers report first; short enough that a scroll-in they miss asks for
 * video within a frame or two of the heartbeat's one second.
 */
const SCROLL_RECHECK_MS = 100;

export type MeetViewTransport = {
  /**
   * Send on the Meet data channel to this remote. Returns false when the frame
   * was dropped (the channel is not open): the view then still counts as
   * unsent and goes out once the channel opens. A transport that returns
   * nothing counts as delivered.
   */
  send: (remoteId: string, frame: MeetDcViewFrame) => boolean | void;
  /** The call now. Absent: no viewer total is kept (featured views go out as measured). */
  call?: () => MeetViewCall;
};

export type MeetViewRegistryDeps = {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
  /** `window.devicePixelRatio`, read when a frame is built. */
  dpr: () => number;
  /** `document.visibilityState === "hidden"`. Absent: always visible. */
  documentHidden?: () => boolean;
  /**
   * The tiles on the page that show this remote's video, each with its share
   * on screen (`meetViewTiles`). Absent: no DOM check.
   */
  tiles?: (remoteId: string) => MeetViewTile[];
  /** A touch device (`(pointer: coarse)`): grid tiles get `VIEW_HINT_TUNING.touchGridCap`. */
  touch?: () => boolean;
};

export type MeetViewEntry = {
  /**
   * The element's size in CSS pixels (`getBoundingClientRect`); `partial`
   * when only part of the tile is in view (under the call controls).
   */
  update: (size: { w: number; h: number; partial?: boolean }) => void;
  /** The tile letterboxes the camera (`object-fit: contain`) instead of filling it. */
  setContain: (on: boolean) => void;
  /** The element holds the document's picture-in-picture video. */
  setPictureInPicture: (on: boolean) => void;
  /** Whether any of the element is in view; false once it is scrolled away. */
  setInView: (on: boolean) => void;
  unregister: () => void;
};

type ElementView = {
  w: number;
  h: number;
  featured: boolean;
  partial: boolean;
  contain: boolean;
  pip: boolean;
  inView: boolean;
  recheck?: () => void;
  /** The element itself, for the DOM check's evidence. */
  node?: () => Element | null;
};

type Pending = { kind: "up" | "down" | "forced"; timer: unknown };

type RemoteState = {
  elements: Map<number, ElementView>;
  /** What this remote's sender last heard; null: nothing yet, it sends today's profile. */
  sent: MeetDcView | null;
  sentAt: number;
  /** The tile size at the last send while shown, kept for an element that measures 0. */
  lastSize: { w: number; h: number } | null;
  /** This remote left the call; its tile may unmount a moment later. */
  left: boolean;
  /** The data channel opened in the current attach; leftovers of an earlier call are not. */
  open: boolean;
  pending: Pending | null;
  /**
   * A tile of this remote that is on screen while no registered element
   * says so (the DOM check): its size, until a check finds none in view.
   */
  domTile: { w: number; h: number } | null;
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
 * Not shown is below every rung; a sender that heard nothing sends today's
 * profile, so "not shown" is a step down from there too.
 */
export function viewStep(sent: MeetDcView | null, next: MeetDcView): Step {
  if (!next.on) return sent === null || sent.on ? "down" : "same";
  if (!sent || !sent.on) return "up";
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

  private settleUntil = Number.NEGATIVE_INFINITY;
  private lastBeat = Number.NEGATIVE_INFINITY;
  private recheckQueued = false;
  private scrollRecheckQueued = false;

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
      state.open = false;
    }
  }

  /**
   * `recheck`: the element measures again whether it is in view, on every
   * heartbeat (`refresh`), so a missed visibility event never leaves it
   * marked as scrolled away.
   */
  register(
    remoteId: string,
    options: {
      featured: boolean;
      contain?: boolean;
      recheck?: () => void;
      node?: () => Element | null;
    },
  ): MeetViewEntry {
    const id = this.nextElementId++;
    const state = this.state(remoteId);
    state.elements.set(id, {
      w: 0,
      h: 0,
      featured: options.featured,
      partial: false,
      contain: options.contain === true,
      pip: false,
      inView: true,
      recheck: options.recheck,
      node: options.node,
    });
    this.changed(remoteId);
    return {
      update: (size) => {
        const element = state.elements.get(id);
        if (!element) return;
        element.w = size.w;
        element.h = size.h;
        element.partial = size.partial === true;
        this.changed(remoteId);
      },
      setContain: (on) => {
        const element = state.elements.get(id);
        if (!element || element.contain === on) return;
        element.contain = on;
        this.changed(remoteId);
      },
      setPictureInPicture: (on) => {
        const element = state.elements.get(id);
        if (!element || element.pip === on) return;
        element.pip = on;
        this.changed(remoteId);
      },
      setInView: (on) => {
        const element = state.elements.get(id);
        if (!element || element.inView === on) return;
        element.inView = on;
        this.changed(remoteId);
      },
      unregister: () => {
        state.elements.delete(id);
        if (state.left && state.elements.size === 0) {
          // The last tile of someone who left: forget them.
          if (this.remotes.get(remoteId) === state) this.remotes.delete(remoteId);
          return;
        }
        this.changed(remoteId);
      },
    };
  }

  /**
   * A new Meet data channel to this remote opened. Its sender starts from
   * today's profile, so a shown view goes out at once; "not shown" waits out
   * the hold, so a tile that mounts right after the channel costs nothing.
   */
  channelOpened(remoteId: string): void {
    this.settle();
    const state = this.state(remoteId);
    this.cancel(state);
    state.left = false;
    state.open = true;
    state.sent = null;
    state.sentAt = Number.NEGATIVE_INFINITY;
    const view = this.viewFor(remoteId, state);
    if (view.on) this.send(remoteId, state, view);
    else this.evaluate(remoteId, true);
  }

  /** The document was hidden or shown again (`visibilitychange`). */
  visibilityChanged(): void {
    this.settle();
    for (const remoteId of [...this.remotes.keys()]) this.evaluate(remoteId, true);
  }

  /**
   * Heartbeat (`VIEW_HINT_TUNING.refreshMs`): every link hears its current
   * view again, so a frame that was lost, a channel whose opening went
   * unnoticed, or a sender that forgot, heals without waiting for the next
   * change. A link with a step pending waits for that step instead; a closed
   * channel drops the frame and nothing counts as sent.
   */
  refresh(): void {
    this.beat(VIEW_HINT_TUNING.refreshMs);
  }

  /**
   * Call every `VIEW_HINT_TUNING.settleTickMs`. While the call settles
   * (`settle`), each tick is a beat; otherwise one beat per `refreshMs`.
   */
  tick(): void {
    const now = this.deps.now();
    const settling = now < this.settleUntil;
    if (!settling && now - this.lastBeat < VIEW_HINT_TUNING.refreshMs) return;
    this.beat(settling ? VIEW_HINT_TUNING.settleTickMs : VIEW_HINT_TUNING.refreshMs);
  }

  /**
   * Tiles may have moved (a join or leave, the grid reflowed): every tile
   * measures again shortly, after the visibility observers had their turn,
   * and the call settles for `settleMs`.
   */
  settle(): void {
    this.settleUntil = this.deps.now() + VIEW_HINT_TUNING.settleMs;
    if (this.recheckQueued) return;
    this.recheckQueued = true;
    this.deps.setTimeout(() => {
      this.recheckQueued = false;
      this.recheckAll();
    }, SETTLE_RECHECK_MS);
  }

  /**
   * A grid scrolled: every tile measures again shortly (#2977). In the
   * stability runs the in-view and prefetch observers sometimes missed a
   * scroll-in, and the tile waited for the heartbeat's re-check. Calls while
   * one is queued add nothing, so a long scroll measures every
   * `SCROLL_RECHECK_MS` and once after it stops.
   */
  scrolled(): void {
    if (this.scrollRecheckQueued) return;
    this.scrollRecheckQueued = true;
    this.deps.setTimeout(() => {
      this.scrollRecheckQueued = false;
      this.recheckAll();
    }, SCROLL_RECHECK_MS);
  }

  /**
   * Every tile measures again now. For the grid right after it reordered
   * (a layout effect): IntersectionObserver misses some keyed moves, so a
   * tile moved into view must not wait for the observers or the next beat.
   */
  recheckNow(): void {
    this.recheckAll();
  }

  private recheckAll(): void {
    for (const state of [...this.remotes.values()]) {
      for (const element of [...state.elements.values()]) element.recheck?.();
    }
  }

  /**
   * Every tile measures again, the page's own tiles are checked against what
   * the registry reports, then every link hears its view (not one sent
   * within half `period`).
   */
  private beat(period: number): void {
    this.lastBeat = this.deps.now();
    this.recheckAll();
    this.domCheck();
    if (!this.transport) return;
    for (const [remoteId, state] of this.remotes) {
      if (state.left || state.pending) continue;
      // Half a period: a frame sent just after the last beat is still
      // repeated on this one, so a loss heals within one period.
      if (this.deps.now() - state.sentAt < period / 2) continue;
      this.send(remoteId, state, this.viewFor(remoteId, state));
    }
  }

  /**
   * The page is the truth: a remote reported not shown while one of its
   * tiles is on screen counts as shown at that tile's size, and the console
   * says what the registry held for it (stability evidence: a tile that
   * never registered, an element no longer in the page, or one whose
   * observers missed the move). Found again on every beat until a
   * registered element reports it, or no tile of it is on screen.
   */
  private domCheck(): void {
    const tiles = this.deps.tiles;
    if (!tiles || this.deps.documentHidden?.() === true) return;
    for (const [remoteId, state] of [...this.remotes]) {
      if (state.left) continue;
      const before = state.domTile;
      const reported = this.reportedShown(state);
      const onScreen = reported
        ? []
        : tiles(remoteId).filter((tile) => tile.share >= MEET_SHOWN_RATIO);
      if (onScreen.length === 0) {
        state.domTile = null;
        if (before) this.changed(remoteId);
        continue;
      }
      const tile = onScreen.reduce((a, b) => (b.share > a.share ? b : a));
      state.domTile = { w: tile.w, h: tile.h };
      if (before || !isRtcDebugEnabled()) {
        this.changed(remoteId);
        continue;
      }
      const held = [...state.elements.values()].map((element) => {
        const node = element.node?.() ?? null;
        return `{in view ${element.inView}, same node ${node === tile.node}, in page ${node?.isConnected ?? "?"}}`;
      });
      console.info(
        `[meet] view DOM check: ${remoteId} tile on screen (share ${tile.share.toFixed(2)})` +
          ` but reported not shown; registered: ${held.length === 0 ? "none" : held.join(", ")}`,
      );
      this.changed(remoteId);
    }
  }

  /** Whether a registered element (not the DOM check) counts this remote as shown. */
  private reportedShown(state: RemoteState): boolean {
    for (const element of state.elements.values()) if (element.pip || element.inView) return true;
    return false;
  }

  /** The elements registered for this remote (evidence and tests), null where unknown. */
  nodes(remoteId: string): Array<Element | null> {
    const state = this.remotes.get(remoteId);
    return state ? [...state.elements.values()].map((element) => element.node?.() ?? null) : [];
  }

  /** People joined or left, or the limits changed: the viewer total moved. */
  callChanged(): void {
    this.recheckFeatured(null);
  }

  /**
   * This remote left the call. It sends nothing any more, so it counts as 0 in
   * the viewer total at once, also while its tile is still mounted; the entry
   * goes when its last tile unmounts.
   */
  peerLeft(remoteId: string): void {
    this.settle();
    const state = this.remotes.get(remoteId);
    if (!state) return;
    this.cancel(state);
    if (state.elements.size === 0) this.remotes.delete(remoteId);
    else {
      state.left = true;
      state.open = false;
      state.sent = { on: false };
    }
    this.recheckFeatured(remoteId);
  }

  private state(remoteId: string): RemoteState {
    let state = this.remotes.get(remoteId);
    if (!state) {
      state = {
        elements: new Map(),
        sent: null,
        sentAt: Number.NEGATIVE_INFINITY,
        lastSize: null,
        left: false,
        open: false,
        pending: null,
        domTile: null,
      };
      this.remotes.set(remoteId, state);
    }
    return state;
  }

  /**
   * What this viewer shows of the remote: the largest registered element,
   * featured if any is. An element that measures 0 adds no size: the last size
   * sent stands, or 1 × 1. An element scrolled out of view does not count.
   * While the document is hidden only a picture-in-picture video counts, as
   * one small tile.
   */
  private shownView(state: RemoteState): MeetDcView {
    const hidden = this.deps.documentHidden?.() === true;
    let shown = false;
    let featured = false;
    type Considered = { w: number; h: number; partial?: boolean; contain?: boolean };
    let largest: Considered | null = null;
    const consider = (size: Considered) => {
      if (size.w <= 0 || size.h <= 0) return;
      if (!largest || size.w * size.h > largest.w * largest.h) largest = size;
    };
    for (const element of state.elements.values()) {
      if (element.pip) {
        shown = true;
        consider(VIEW_HINT_TUNING.pictureInPictureTile);
        continue;
      }
      if (hidden || !element.inView) continue;
      shown = true;
      featured ||= element.featured;
      consider(element);
    }
    // A tile on screen that no registered element reports (the DOM check).
    if (!shown && !hidden && state.domTile) {
      shown = true;
      consider(state.domTile);
    }
    if (!shown) return { on: false };
    const size: Considered = largest ?? state.lastSize ?? { w: 1, h: 1 };
    // What this viewer can use (VIEW_HINT_TUNING): none for a featured tile.
    const cap = featured
      ? null
      : size.partial
        ? VIEW_HINT_TUNING.partialCap
        : this.deps.touch?.()
          ? VIEW_HINT_TUNING.touchGridCap
          : null;
    return {
      on: true,
      w: clampSize(size.w),
      h: clampSize(size.h),
      dpr: clampDpr(this.deps.dpr()),
      feat: featured,
      ...(size.contain ? { contain: true } : {}),
      ...(cap ? { maxH: cap.maxH, maxFps: cap.maxFps } : {}),
    };
  }

  /** The view to report: what is shown, with a featured request fitted to the viewer total. */
  private viewFor(remoteId: string, state: RemoteState): MeetDcView {
    const view = this.shownView(state);
    if (!view.on || !view.feat) return view;
    const total = this.viewerTotal(remoteId);
    return total ? fitFeaturedView(view, total.others, total.call) : view;
  }

  /**
   * Everyone but the featured remote, each at the larger of what its sender
   * heard and what is about to be sent, so the total holds while a step down
   * waits out its hold or a step up its debounce.
   */
  private viewerTotal(
    featuredId: string,
  ): { call: ViewerCall; others: Array<MeetDcView | null> } | null {
    const shape = this.transport?.call?.();
    if (!shape) return null;
    const call: ViewerCall = {
      remotePeers: shape.remotePeers,
      perLink: clampVideoProfile(profileForPeerCount(shape.remotePeers), shape.maxVideoProfile),
      featuredCeiling: clampVideoProfile(profileForPeerCount(1), shape.maxVideoProfile),
    };
    const others: Array<MeetDcView | null> = [];
    for (const [remoteId, state] of this.remotes) {
      if (remoteId === featuredId || state.left || !state.open) continue;
      const shown = this.shownView(state);
      const heavier =
        viewBitrateBps(shown, call.perLink) > viewBitrateBps(state.sent, call.perLink)
          ? shown
          : state.sent;
      others.push(heavier);
    }
    return { call, others };
  }

  /**
   * The featured request the sender heard is above the viewer total now, and
   * the fitted request is lower: that step cannot wait.
   */
  private overBudget(remoteId: string, state: RemoteState): boolean {
    const sent = state.sent;
    if (!sent?.on || !sent.feat) return false;
    const total = this.viewerTotal(remoteId);
    if (!total) return false;
    if (viewerTotalBps(sent, total.others, total.call) <= viewerBudgetBps(total.call)) return false;
    const next = this.viewFor(remoteId, state);
    return !next.on || rungForView(next).height < rungForView(sent).height;
  }

  /** One remote's view changed: report it, then re-check every featured request. */
  private changed(remoteId: string): void {
    this.evaluate(remoteId, true);
    this.recheckFeatured(remoteId);
  }

  /** Another link moved: a featured request may have to drop now, or may rise again. */
  private recheckFeatured(exceptId: string | null): void {
    for (const [remoteId, state] of this.remotes) {
      if (remoteId === exceptId) continue;
      const shown = this.shownView(state);
      if (shown.on && shown.feat) this.evaluate(remoteId, false);
    }
  }

  /**
   * `restart`: this remote's own view changed, so a pending step up restarts
   * its debounce. A re-check for the viewer total leaves it running.
   */
  private evaluate(remoteId: string, restart: boolean): void {
    const state = this.state(remoteId);
    if (state.left) return;
    if (this.overBudget(remoteId, state)) {
      // The viewer total is over now: lower the featured request at once,
      // without the hold and without the band.
      this.cancel(state);
      this.fire(remoteId, state, true);
      return;
    }
    const view = this.viewFor(remoteId, state);
    const step = viewStep(state.sent, view);
    if (step === "same") {
      this.cancel(state);
      return;
    }
    if (step === "up" && state.sent?.on === false) {
      // Back in view from "not shown" (scrolled in, a join moved it up): the
      // sender is paused, so every millisecond here is a frozen tile. No
      // resize burst to wait out and no rate limit; the hold before "not
      // shown" already keeps a flapping tile to one frame per hold.
      this.cancel(state);
      this.send(remoteId, state, view);
      return;
    }
    if (step === "up") {
      // Debounce: a resize burst ends in one frame for the settled size.
      if (!restart && state.pending?.kind === "up") return;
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
      // A forced step re-checks the total when its turn comes; it may have cleared.
      if (kind === "forced") this.evaluate(remoteId, false);
      else this.fire(remoteId, state, false);
    }, ms);
    state.pending = { kind, timer };
  }

  private fire(remoteId: string, state: RemoteState, forced: boolean): void {
    const view = this.viewFor(remoteId, state);
    const step = viewStep(state.sent, view);
    if (!forced && step === "same") return;
    const wait = state.sentAt + VIEW_HINT_TUNING.minIntervalMs - this.deps.now();
    if (wait > 0) {
      const kind = forced ? "forced" : step === "up" ? "up" : "down";
      this.schedule(remoteId, state, kind, wait);
      return;
    }
    this.send(remoteId, state, view);
  }

  private send(remoteId: string, state: RemoteState, view: MeetDcView): void {
    const transport = this.transport;
    if (!transport) return;
    // Re-enters through recheckFeatured -> evaluate -> fire -> send; minIntervalMs ends the loop.
    if (transport.send(remoteId, meetDcViewFrame(view)) === false) {
      // Dropped: the sender heard nothing. channelOpened, or the next
      // heartbeat, sends it again.
      state.open = false;
      return;
    }
    state.open = true;
    state.sent = view;
    state.sentAt = this.deps.now();
    // The tile's own size, not a featured request lowered for the total.
    const shown = this.shownView(state);
    if (shown.on) state.lastSize = { w: shown.w, h: shown.h };
    this.recheckFeatured(remoteId);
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
  touch: () => Boolean(globalThis.matchMedia?.("(pointer: coarse)").matches),
  documentHidden: () => typeof document !== "undefined" && document.visibilityState === "hidden",
  tiles: meetViewTiles,
});

// A hidden tab reports nothing shown (#2464). Its own senders are not touched.
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => meetViewRegistry.visibilityChanged());
}
