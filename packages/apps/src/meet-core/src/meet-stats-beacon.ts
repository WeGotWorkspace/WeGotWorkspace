// Real-device measurement (#2630): a compact summary of how video plays in this
// call, every 5 s, for devices nobody can drive from a harness (an iPhone in
// Safari). Development and tuning builds only (`meetTuningAllowed`); a release
// build never starts it.
//
// Turned on per browser: open any page with `?meetStats=<target>` (stored in
// `localStorage`), `?meetStats=off` turns it off again. Targets:
// - a same-origin path such as `/__meet-stats`: each summary is POSTed there
//   (a measurement proxy saves it; the app's own servers have no such route);
// - `console`: each summary is logged as `[meet-stats] {…}`;
// - `memory`: kept only in `globalThis.__wgwMeetStats` (the last 60), which
//   every target fills too, for a harness that reads the page.
//
// What one summary holds (see `MeetStatsSummary`):
// - per video tile on screen: frames drawn per second (`requestVideoFrameCallback`),
//   the decoded frame size, freezes (no new frame for 500 ms or more) and the
//   longest gap, the tile's size on screen, and when its first frame showed;
// - per connection: inbound video over RTP (codec, decoder, size, fps, freezes,
//   kbps) and outbound video (encoder, size, fps, what limits it, kbps);
// - the frames carrier when the call has one: the encoder's choice, and per
//   sender the relay, rung and codec this tab receives;
// - the page: animation frames per second, long tasks, CPU pressure where the
//   browser reports it, visibility;
// - the local tracks (`cam`: kind, state, capture size and rate) and their
//   state changes since the last summary (`cev`);
// - events since the last summary: a tile's first frame, its frame size
//   changing, and its size on screen changing (a pin, a speaker switch).
import { probeMeetStatsCaps, type MeetStatsCaps } from "@/meet-core/src/meet-stats-caps";
import type { MeetStatsTarget } from "@/meet-core/src/meet-stats-link";

export const MEET_STATS_INTERVAL_MS = 5_000;
/** A gap with no new frame at least this long counts as a freeze. */
export const MEET_STATS_FREEZE_MS = 500;
const KEEP = 60;
const EVENTS_MAX = 200;

export type MeetStatsTile = {
  /** The name on the tile. */
  n: string;
  /** Decoded frame size of the last frame drawn. */
  w: number;
  h: number;
  /** Frames drawn per second over the interval. */
  fps: number;
  /** Gaps of `MEET_STATS_FREEZE_MS` or more, and the longest gap, ms. */
  frz: number;
  gap: number;
  /** The tile's video on screen, CSS px. */
  cw: number;
  ch: number;
  /** When the tile first drew a frame, ms after the beacon started; null before. */
  first: number | null;
};

export type MeetStatsInbound = {
  /** Sender name (or id), codec, decoder implementation, power efficient. */
  p: string;
  codec: string;
  impl: string;
  pe: boolean | null;
  w: number;
  h: number;
  fps: number;
  /** Freezes the browser counted over the interval, and their total ms. */
  frz: number;
  frzMs: number;
  kbps: number;
};

export type MeetStatsOutbound = {
  p: string;
  rid: string;
  codec: string;
  impl: string;
  pe: boolean | null;
  w: number;
  h: number;
  fps: number;
  limit: string;
  kbps: number;
  /**
   * From the receiver's RTCP reports (`remote-inbound-rtp`): packets lost in
   * the last report, as a fraction 0–1; total packets lost; round trip ms.
   * Null until the first report arrives.
   */
  loss: number | null;
  lost: number | null;
  rtt: number | null;
};

export type MeetStatsSummary = {
  kind: "wgw-meet-stats";
  v: 1;
  /** Wall clock, and ms since the beacon started. */
  at: number;
  t: number;
  ua: string;
  me: string;
  people: number;
  page: {
    visible: boolean;
    rafFps: number;
    longTaskMs: number | null;
    pressure: string | null;
    dpr: number;
    vw: number;
    vh: number;
  };
  tiles: MeetStatsTile[];
  in: MeetStatsInbound[];
  out: MeetStatsOutbound[];
  /** Data channel bytes of the frames carrier, kbps in and out. */
  framesKbps: { in: number; out: number };
  frames: unknown;
  /**
   * The relay tree's last plan inputs as this sender saw them (viewer ids
   * replaced by names), or null: why it has a tree or stays direct.
   */
  plan: unknown;
  /** What this browser can do for video (once per call; null until the probe ends). */
  caps: MeetStatsCaps | null;
  /** [t, tile name, kind, a, b]: `first` (w, h), `size` (w, h), `css` (cw, ch). */
  ev: Array<[number, string, "first" | "size" | "css", number, number]>;
  /**
   * Per peer connection: [name, connection, ice, dtls, local candidate type,
   * remote candidate type, protocol, rtt ms, available outgoing kbps].
   */
  links: Array<
    [string, string, string, string, string, string, string, number | null, number | null]
  >;
  /** Link state changes since the last summary: [t, name, connection, ice]. */
  lev: Array<[number, string, string, string]>;
  /**
   * The local tracks (camera, share, microphone) at summary time:
   * [kind, readyState, muted, enabled, width, height, frame rate]. A camera that
   * iOS interrupts can stay `live` and unmuted while it delivers no frames (#2959).
   */
  cam: Array<[string, string, boolean, boolean, number, number, number]>;
  /** Local track state changes since the last summary: [t, kind, readyState, muted, enabled]. */
  cev: Array<[number, string, string, boolean, boolean]>;
};

export type MeetStatsSource = {
  connections: () => Array<{ remoteId: string; pc: RTCPeerConnection }>;
  /** Remote id → display name. */
  names: () => Map<string, string>;
  myName: () => string;
  /** The frames carrier's state (trimmed by the beacon), or null. */
  frames: () => unknown;
  /** The relay tree's last plan inputs, or null. */
  plan?: () => { viewers?: Array<[string, ...unknown[]]> } | null;
  /** The local media tracks, the share included. */
  localTracks?: () => MediaStreamTrack[];
  /** The share's track id, to tell it from the camera. */
  screenTrackId?: () => string | null;
};

type FrameWatch = {
  video: HTMLVideoElement;
  name: string;
  /** Presented-frame times (performance.now) since the last summary. */
  times: number[];
  lastAt: number | null;
  /** The last frame before the current interval. */
  prevAt: number | null;
  presented: number | null;
  presentedAtSummary: number | null;
  w: number;
  h: number;
  cw: number;
  ch: number;
  stopped: boolean;
};

/** Frames drawn, freezes and the longest gap between `from` and `to` from presented-frame times. */
export function tileGaps(
  times: readonly number[],
  from: number,
  to: number,
  lastBefore: number | null,
): { frames: number; freezes: number; longest: number } {
  // A tile that starts inside the interval has no gap before its first frame.
  let previous = lastBefore ?? times[0] ?? from;
  let freezes = 0;
  let longest = 0;
  for (const at of times) {
    const gap = at - previous;
    if (gap >= MEET_STATS_FREEZE_MS) freezes += 1;
    longest = Math.max(longest, gap);
    previous = at;
  }
  const tail = to - previous;
  if (tail >= MEET_STATS_FREEZE_MS) freezes += 1;
  longest = Math.max(longest, tail);
  return { frames: times.length, freezes, longest: Math.round(longest) };
}

export type StatEntry = Record<string, unknown> & { id: string; type: string };

const num = (value: unknown): number => (typeof value === "number" ? value : 0);
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const bool = (value: unknown): boolean | null => (typeof value === "boolean" ? value : null);
const round1 = (value: number) => Math.round(value * 10) / 10;

/** One row of `cam`: a local track's kind (the share as `screen`), state and capture settings. */
export function trackRow(
  track: Pick<MediaStreamTrack, "id" | "kind" | "readyState" | "muted" | "enabled"> & {
    getSettings?: () => MediaTrackSettings;
  },
  screenId: string | null = null,
): MeetStatsSummary["cam"][number] {
  const settings = track.getSettings?.() ?? {};
  const kind = track.kind === "video" ? (track.id === screenId ? "screen" : "camera") : track.kind;
  return [
    kind,
    track.readyState,
    track.muted,
    track.enabled,
    num(settings.width),
    num(settings.height),
    round1(num(settings.frameRate)),
  ];
}

/**
 * One row of `links`: the connection's states, the selected candidate pair
 * (falling back to the nominated, succeeded pair) and its RTT and outgoing estimate.
 */
export function linkRow(
  name: string,
  pc: Pick<RTCPeerConnection, "connectionState" | "iceConnectionState">,
  entries: Map<string, StatEntry>,
): MeetStatsSummary["links"][number] {
  let dtls = "";
  let pairId = "";
  for (const entry of entries.values()) {
    if (entry.type === "transport") {
      dtls = str(entry.dtlsState);
      pairId = str(entry.selectedCandidatePairId);
    }
  }
  let pair = entries.get(pairId);
  if (!pair) {
    for (const entry of entries.values()) {
      if (entry.type === "candidate-pair" && entry.nominated && entry.state === "succeeded") {
        pair = entry;
      }
    }
  }
  const local = pair ? entries.get(str(pair.localCandidateId)) : undefined;
  const remote = pair ? entries.get(str(pair.remoteCandidateId)) : undefined;
  const rtt = pair ? num(pair.currentRoundTripTime) : 0;
  const out = pair ? num(pair.availableOutgoingBitrate) : 0;
  return [
    name,
    pc.connectionState,
    pc.iceConnectionState,
    dtls,
    str(local?.candidateType),
    str(remote?.candidateType),
    str(local?.protocol),
    rtt > 0 ? Math.round(rtt * 1000) : null,
    out > 0 ? Math.round(out / 1000) : null,
  ];
}

/** Loss and RTT for one outbound stream, from the receiver's `remote-inbound-rtp` report. */
export function receiverReport(
  entries: Map<string, StatEntry>,
  outbound: StatEntry,
): Pick<MeetStatsOutbound, "loss" | "lost" | "rtt"> {
  const report = entries.get(str(outbound.remoteId));
  if (!report) return { loss: null, lost: null, rtt: null };
  const rtt = num(report.roundTripTime);
  return {
    loss: Math.round(num(report.fractionLost) * 1000) / 1000,
    lost: num(report.packetsLost),
    rtt: rtt > 0 ? Math.round(rtt * 1000) : null,
  };
}

/** Trim the frames carrier's state to what a summary needs. */
export function trimFramesState(state: unknown): unknown {
  if (!state || typeof state !== "object") return null;
  const s = state as {
    sending?: {
      choice?: unknown;
      gate?: unknown;
      small?: unknown;
      targets?: unknown[];
      encoding?: unknown;
      kind?: unknown;
      failed?: unknown;
      lastStop?: unknown;
      stall?: unknown;
    };
    receiving?: Record<
      string,
      { relay?: unknown; want?: unknown; rung?: unknown; codec?: unknown }
    >;
  };
  const receiving: Record<string, unknown[]> = {};
  for (const [sender, entry] of Object.entries(s.receiving ?? {})) {
    receiving[sender] = [
      entry.relay ?? null,
      entry.want ?? null,
      entry.rung ?? null,
      entry.codec ?? null,
    ];
  }
  return {
    send: s.sending
      ? {
          choice: s.sending.choice ?? null,
          gate: s.sending.gate ?? null,
          small: s.sending.small ?? null,
          targets: s.sending.targets?.length ?? 0,
          encoding: s.sending.encoding ?? null,
          kind: s.sending.kind ?? null,
          failed: s.sending.failed ?? [],
          lastStop: s.sending.lastStop ?? null,
          stall: s.sending.stall ?? null,
        }
      : null,
    recv: receiving,
  };
}

/** The plan inputs with each viewer id replaced by its display name. */
export function namedPlan(
  plan: { viewers?: Array<[string, ...unknown[]]> } | null,
  names: ReadonlyMap<string, string>,
): unknown {
  if (!plan) return null;
  return {
    ...plan,
    viewers: (plan.viewers ?? []).map(([id, ...rest]) => [names.get(id) ?? id, ...rest]),
  };
}

/**
 * Start the beacon. Returns a stop function. `post` and `intervalMs` are
 * injectable for the unit test; the browser defaults are used otherwise.
 */
export function startMeetStatsBeacon(
  source: MeetStatsSource,
  target: MeetStatsTarget,
  deps: { post?: (summary: MeetStatsSummary) => void; intervalMs?: number } = {},
): () => void {
  const started = performance.now();
  const intervalMs = deps.intervalMs ?? MEET_STATS_INTERVAL_MS;
  const watches = new Map<HTMLVideoElement, FrameWatch>();
  const firstByName = new Map<string, number>();
  const events: MeetStatsSummary["ev"] = [];
  const previousBytes = new Map<string, number>();
  let previousFrames = { in: 0, out: 0 };
  let lastSummaryAt = started;
  let caps: MeetStatsCaps | null = null;
  // After the call settles: the probe opens a worker and a peer connection of its own.
  const capsTimer = setTimeout(() => {
    probeMeetStatsCaps().then(
      (found) => {
        caps = found;
      },
      () => {},
    );
  }, 3_000);
  let stopped = false;
  const sinceStart = (at: number) => Math.round(at - started);
  const event = (name: string, kind: "first" | "size" | "css", a: number, b: number) => {
    if (events.length < EVENTS_MAX) events.push([sinceStart(performance.now()), name, kind, a, b]);
  };

  // Page health: animation frames, long tasks, CPU pressure.
  let rafFrames = 0;
  let rafHandle = 0;
  const raf = () => {
    rafFrames += 1;
    rafHandle = requestAnimationFrame(raf);
  };
  rafHandle = requestAnimationFrame(raf);
  let longTaskMs: number | null = null;
  let longTasks: PerformanceObserver | null = null;
  try {
    if (PerformanceObserver.supportedEntryTypes?.includes("longtask")) {
      longTaskMs = 0;
      longTasks = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) longTaskMs = (longTaskMs ?? 0) + entry.duration;
      });
      longTasks.observe({ type: "longtask" });
    }
  } catch {
    longTasks = null;
  }
  let pressure: string | null = null;
  let pressureObserver: { disconnect: () => void } | null = null;
  const Pressure = (
    globalThis as {
      PressureObserver?: new (callback: (records: Array<{ state: string }>) => void) => {
        observe: (source: string) => Promise<void>;
        disconnect: () => void;
      };
    }
  ).PressureObserver;
  if (Pressure) {
    try {
      const observer = new Pressure((records) => {
        pressure = records[records.length - 1]?.state ?? pressure;
      });
      observer.observe("cpu").catch(() => {});
      pressureObserver = observer;
    } catch {
      pressureObserver = null;
    }
  }

  const tileName = (video: HTMLVideoElement): string | null => {
    const tile = video.closest(".meet-peer-tile");
    if (!tile) return null;
    return tile.querySelector(".meet-peer-tile__name")?.textContent?.trim() || "?";
  };

  const arm = (watch: FrameWatch) => {
    const video = watch.video as HTMLVideoElement & {
      requestVideoFrameCallback?: (
        callback: (
          now: number,
          meta: { width: number; height: number; presentedFrames: number },
        ) => void,
      ) => number;
    };
    if (!video.requestVideoFrameCallback) return;
    const next = () =>
      video.requestVideoFrameCallback!((now, meta) => {
        if (watch.stopped || stopped) return;
        watch.times.push(now);
        watch.lastAt = now;
        watch.presented = meta.presentedFrames;
        if (!firstByName.has(watch.name)) {
          firstByName.set(watch.name, sinceStart(now));
          event(watch.name, "first", meta.width, meta.height);
        }
        if (meta.width !== watch.w || meta.height !== watch.h) {
          if (watch.w !== 0) event(watch.name, "size", meta.width, meta.height);
          watch.w = meta.width;
          watch.h = meta.height;
        }
        next();
      });
    next();
  };

  // Find tile videos (a re-render can swap the element); new ones get a frame watch.
  const scan = () => {
    const seen = new Set<HTMLVideoElement>();
    for (const video of document.querySelectorAll<HTMLVideoElement>(
      ".meet-peer-tile .meet-peer-tile__media:not(.sr-only) video",
    )) {
      const name = tileName(video);
      if (!name) continue;
      seen.add(video);
      let watch = watches.get(video);
      if (!watch) {
        watch = {
          video,
          name,
          times: [],
          lastAt: null,
          prevAt: null,
          presented: null,
          presentedAtSummary: null,
          w: 0,
          h: 0,
          cw: 0,
          ch: 0,
          stopped: false,
        };
        watches.set(video, watch);
        arm(watch);
      }
      watch.name = name;
      const cw = Math.round(video.clientWidth);
      const ch = Math.round(video.clientHeight);
      if (cw !== watch.cw || ch !== watch.ch) {
        event(name, "css", cw, ch);
        watch.cw = cw;
        watch.ch = ch;
      }
    }
    for (const [video, watch] of watches) {
      if (!seen.has(video)) {
        watch.stopped = true;
        watches.delete(video);
      }
    }
  };
  const linkStates = new Map<string, string>();
  const linkEvents: MeetStatsSummary["lev"] = [];
  const scanLinks = () => {
    const names = source.names();
    for (const { remoteId, pc } of source.connections()) {
      const state = `${pc.connectionState}/${pc.iceConnectionState}`;
      if (linkStates.get(remoteId) === state) continue;
      linkStates.set(remoteId, state);
      linkEvents.push([
        sinceStart(performance.now()),
        names.get(remoteId) ?? remoteId,
        pc.connectionState,
        pc.iceConnectionState,
      ]);
      if (linkEvents.length > EVENTS_MAX) linkEvents.shift();
    }
  };
  const trackStates = new Map<string, string>();
  const trackEvents: MeetStatsSummary["cev"] = [];
  const scanTracks = () => {
    const screenId = source.screenTrackId?.() ?? null;
    for (const track of source.localTracks?.() ?? []) {
      const [kind, readyState, muted, enabled] = trackRow(track, screenId);
      const state = `${readyState}/${muted}/${enabled}`;
      if (trackStates.get(track.id) === state) continue;
      trackStates.set(track.id, state);
      trackEvents.push([sinceStart(performance.now()), kind, readyState, muted, enabled]);
      if (trackEvents.length > EVENTS_MAX) trackEvents.shift();
    }
  };
  const scanTimer = setInterval(() => {
    scan();
    scanLinks();
    scanTracks();
  }, 250);
  scan();

  const rtpStats = async (now: number) => {
    const names = source.names();
    const inbound: MeetStatsInbound[] = [];
    const outbound: MeetStatsOutbound[] = [];
    let framesIn = 0;
    let framesOut = 0;
    const links: MeetStatsSummary["links"] = [];
    const seconds = Math.max(0.001, (now - lastSummaryAt) / 1000);
    const rate = (key: string, bytes: number) => {
      const before = previousBytes.get(key);
      previousBytes.set(key, bytes);
      return before === undefined ? 0 : Math.round(((bytes - before) * 8) / 1000 / seconds);
    };
    for (const { remoteId, pc } of source.connections()) {
      if (pc.connectionState === "closed") continue;
      let report: RTCStatsReport;
      try {
        report = await pc.getStats();
      } catch {
        continue;
      }
      const entries = new Map<string, StatEntry>();
      report.forEach((entry: StatEntry) => entries.set(entry.id, entry));
      const codecOf = (entry: StatEntry) =>
        str(entries.get(str(entry.codecId))?.mimeType).replace(/^video\//, "");
      const who = names.get(remoteId) ?? remoteId;
      links.push(linkRow(who, pc, entries));
      for (const entry of entries.values()) {
        if (entry.type === "inbound-rtp" && entry.kind === "video") {
          const frzKey = `${remoteId}:${entry.id}:frz`;
          const frzMsKey = `${remoteId}:${entry.id}:frzMs`;
          const frz =
            num(entry.freezeCount) - (previousBytes.get(frzKey) ?? num(entry.freezeCount));
          const frzMs =
            num(entry.totalFreezesDuration) * 1000 -
            (previousBytes.get(frzMsKey) ?? num(entry.totalFreezesDuration) * 1000);
          previousBytes.set(frzKey, num(entry.freezeCount));
          previousBytes.set(frzMsKey, num(entry.totalFreezesDuration) * 1000);
          inbound.push({
            p: who,
            codec: codecOf(entry),
            impl: str(entry.decoderImplementation),
            pe: bool(entry.powerEfficientDecoder),
            w: num(entry.frameWidth),
            h: num(entry.frameHeight),
            fps: round1(num(entry.framesPerSecond)),
            frz,
            frzMs: Math.round(frzMs),
            kbps: rate(`${remoteId}:${entry.id}`, num(entry.bytesReceived)),
          });
        }
        if (entry.type === "outbound-rtp" && entry.kind === "video") {
          const kbps = rate(`${remoteId}:${entry.id}`, num(entry.bytesSent));
          if (num(entry.frameWidth) === 0 && kbps === 0) continue;
          outbound.push({
            p: who,
            rid: str(entry.rid),
            codec: codecOf(entry),
            impl: str(entry.encoderImplementation),
            pe: bool(entry.powerEfficientEncoder),
            w: num(entry.frameWidth),
            h: num(entry.frameHeight),
            fps: round1(num(entry.framesPerSecond)),
            limit: str(entry.qualityLimitationReason),
            kbps,
            ...receiverReport(entries, entry),
          });
        }
        if (entry.type === "data-channel" && (entry.label === "vkey" || entry.label === "vdelta")) {
          framesIn += num(entry.bytesReceived);
          framesOut += num(entry.bytesSent);
        }
      }
    }
    const framesKbps = {
      in: Math.max(0, Math.round(((framesIn - previousFrames.in) * 8) / 1000 / seconds)),
      out: Math.max(0, Math.round(((framesOut - previousFrames.out) * 8) / 1000 / seconds)),
    };
    previousFrames = { in: framesIn, out: framesOut };
    return { inbound, outbound, framesKbps, links };
  };

  const deliver =
    deps.post ??
    ((summary: MeetStatsSummary) => {
      const store = globalThis as { __wgwMeetStats?: MeetStatsSummary[] };
      const kept = (store.__wgwMeetStats ??= []);
      kept.push(summary);
      if (kept.length > KEEP) kept.splice(0, kept.length - KEEP);
      if (target === "console") {
        console.info("[meet-stats]", JSON.stringify(summary));
      } else if (target.startsWith("/")) {
        void fetch(target, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(summary),
          keepalive: true,
          credentials: "omit",
        }).catch(() => {});
      }
    });

  let running = false;
  const summarize = async () => {
    if (stopped || running) return;
    running = true;
    try {
      const now = performance.now();
      const rtp = await rtpStats(now);
      const tiles: MeetStatsTile[] = [];
      for (const watch of watches.values()) {
        const gaps = tileGaps(watch.times, lastSummaryAt, now, watch.prevAt);
        // Presented frames count every frame the compositor showed, also when callbacks were skipped.
        const presented =
          watch.presented !== null && watch.presentedAtSummary !== null
            ? watch.presented - watch.presentedAtSummary
            : gaps.frames;
        watch.presentedAtSummary = watch.presented;
        tiles.push({
          n: watch.name,
          w: watch.w,
          h: watch.h,
          fps: round1(
            Math.max(presented, gaps.frames) / Math.max(0.001, (now - lastSummaryAt) / 1000),
          ),
          frz: gaps.freezes,
          gap: gaps.longest,
          cw: watch.cw,
          ch: watch.ch,
          first: firstByName.get(watch.name) ?? null,
        });
        watch.times = [];
        watch.prevAt = watch.lastAt;
      }
      const seconds = Math.max(0.001, (now - lastSummaryAt) / 1000);
      const summary: MeetStatsSummary = {
        kind: "wgw-meet-stats",
        v: 1,
        at: Date.now(),
        t: sinceStart(now),
        ua: navigator.userAgent,
        me: source.myName(),
        people: source.connections().length + 1,
        page: {
          visible: document.visibilityState === "visible",
          rafFps: round1(rafFrames / seconds),
          longTaskMs: longTaskMs === null ? null : Math.round(longTaskMs),
          pressure,
          dpr: globalThis.devicePixelRatio ?? 1,
          vw: globalThis.innerWidth ?? 0,
          vh: globalThis.innerHeight ?? 0,
        },
        tiles,
        in: rtp.inbound,
        out: rtp.outbound,
        framesKbps: rtp.framesKbps,
        frames: trimFramesState(source.frames()),
        plan: namedPlan(source.plan?.() ?? null, source.names()),
        caps,
        ev: events.splice(0),
        links: rtp.links,
        lev: linkEvents.splice(0),
        cam: (source.localTracks?.() ?? []).map((track) =>
          trackRow(track, source.screenTrackId?.() ?? null),
        ),
        cev: trackEvents.splice(0),
      };
      rafFrames = 0;
      if (longTaskMs !== null) longTaskMs = 0;
      lastSummaryAt = now;
      deliver(summary);
    } finally {
      running = false;
    }
  };
  const summaryTimer = setInterval(() => void summarize(), intervalMs);

  return () => {
    stopped = true;
    clearTimeout(capsTimer);
    clearInterval(scanTimer);
    clearInterval(summaryTimer);
    cancelAnimationFrame(rafHandle);
    longTasks?.disconnect();
    pressureObserver?.disconnect();
    for (const watch of watches.values()) watch.stopped = true;
    watches.clear();
  };
}
