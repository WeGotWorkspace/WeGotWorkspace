import type { HybridEvent, HybridKidStats } from "@/meet-core/src/meet-relay-hybrid-core";

/**
 * Hybrid forwarding (#2566), main thread side. A relay passes the sender's
 * uplift stream on unchanged to children with a large tile, and re-encodes
 * for the rest (#2562). Chromium only, and only while the relay tree switch
 * is on: other browsers keep the re-encode path until they have their own
 * measured run.
 *
 * Chromium runs an encoded transform only when it was set as the sender or
 * receiver was created, so the call hands every camera receiver and relay
 * slot sender to `attachReceiver` / `attachSender` at creation. Each gets a
 * transform with a token; the relay binds tokens to people when it forwards.
 */

type MeetHybridWorker = {
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
  terminate: () => void;
  onmessage: ((event: MessageEvent) => void) | null;
};

type TransformCtor = new (worker: never, options: Record<string, unknown>) => unknown;

type TrackGenerator = MediaStreamTrack & { writable: WritableStream };

type GeneratorCtor = new (init: { kind: "video" }) => TrackGenerator;

export type MeetRelayHybridDeps = {
  createWorker: () => MeetHybridWorker;
  Transform: TransformCtor;
  Generator: GeneratorCtor;
  /** Children whose slot reports a new PLI or FIR (`pliCount + firCount` went up). */
  keyRequests: (sender: RTCRtpSender) => Promise<number>;
  /** A child started or stopped getting forwarded frames: apply its slot again. */
  onChange: () => void;
};

export type HybridKidState = "re-encode" | "arming" | "forwarding";

type WorkerStats = {
  kids: Record<string, HybridKidStats & { mode: string; queue: number }>;
  inFrames: Record<string, number>;
  /** The worker's last mode changes, newest last. */
  log?: Array<{ at: number; kid: string; mode: string }>;
  /** Frame gaps over 400 ms per transform (wall clock), newest last. */
  gaps?: Array<{ at: number; role: string; tok: string; ms: number }>;
  /** Transforms that ran and frames each role saw, bound or not. */
  seen?: Record<string, number>;
};

/** Carrier encoding: room for the forwarded stream in the pacer, any frame rate. */
export const HYBRID_CARRIER_ENCODING = { maxBitrate: 2_000_000, maxFramerate: 60 } as const;

/** Chromium: encoded transforms on senders and receivers, and track generators. */
export function browserSupportsHybrid(env: {
  userAgent: string;
  hasTransform: boolean;
  hasGenerator: boolean;
}): boolean {
  if (!env.hasTransform || !env.hasGenerator) return false;
  // Firefox and Safari have transforms, but forwarding there waits for its own measured run.
  return /Chrome\//.test(env.userAgent) && !/Firefox\//.test(env.userAgent);
}

/**
 * Development builds only: `0` turns forwarding off while the relay tree
 * stays on, so the measurement can compare the re-encode tree with hybrid.
 */
export const MEET_RELAY_HYBRID_DEV_KEY = "wgw.dev.meetRelayHybrid";

export function hybridDevOff(): boolean {
  if (!import.meta.env.DEV) return false;
  try {
    return globalThis.localStorage?.getItem(MEET_RELAY_HYBRID_DEV_KEY) === "0";
  } catch {
    return false;
  }
}

/** The browser's own pieces, or null where forwarding is not available. */
export function browserHybridDeps(onChange: () => void): MeetRelayHybridDeps | null {
  const g = globalThis as unknown as {
    RTCRtpScriptTransform?: TransformCtor;
    MediaStreamTrackGenerator?: GeneratorCtor;
    navigator?: { userAgent?: string };
  };
  const supported = browserSupportsHybrid({
    userAgent: g.navigator?.userAgent ?? "",
    hasTransform: typeof g.RTCRtpScriptTransform === "function",
    hasGenerator: typeof g.MediaStreamTrackGenerator === "function",
  });
  if (!supported || hybridDevOff()) return null;
  return {
    createWorker: () =>
      new Worker(new URL("./meet-relay-hybrid.worker.ts", import.meta.url), {
        type: "module",
      }) as unknown as MeetHybridWorker,
    Transform: g.RTCRtpScriptTransform as TransformCtor,
    Generator: g.MediaStreamTrackGenerator as GeneratorCtor,
    keyRequests: async (sender) => {
      let count = 0;
      (await sender.getStats()).forEach((entry: Record<string, unknown>) => {
        if (entry.type !== "outbound-rtp") return;
        count += Number(entry.pliCount ?? 0) + Number(entry.firCount ?? 0);
      });
      return count;
    },
    onChange,
  };
}

export class MeetRelayHybrid {
  private worker: MeetHybridWorker | null = null;
  private readonly tokens = new WeakMap<RTCRtpSender | RTCRtpReceiver, string>();
  private tokenSeq = 0;
  private readonly boundIn = new Map<string, string>();
  private readonly boundOut = new Map<string, string>();
  /** Per child: the sender and whether it should be forwarded, as last told to the worker. */
  private readonly kids = new Map<string, { src: string; fw: boolean; seq: number }>();
  private seq = 0;
  private readonly started = new Set<string>();
  /** Children whose slot uses another codec than the sender's stream: re-encode only. */
  private readonly codecMismatch = new Set<string>();
  private readonly carriers = new Map<string, TrackGenerator>();
  private readonly keySeen = new Map<string, number>();
  /** Children the worker's watchdog reported, not yet taken by the relay. */
  private readonly stalledKids = new Set<string>();
  /** Children leaving forwarding whose slot does not yet encode the camera again. */
  private readonly awaitingCamera = new Set<string>();
  private latest: WorkerStats | null = null;

  constructor(private readonly deps: MeetRelayHybridDeps) {}

  /** A camera receiver was just created. */
  attachReceiver(receiver: RTCRtpReceiver): void {
    this.attach(receiver, "in");
  }

  /** A relay slot sender was just created. */
  attachSender(sender: RTCRtpSender): void {
    this.attach(sender, "out");
  }

  /** Whether `src`'s camera receiver here and `kid`'s slot sender both got a transform. */
  canForward(kid: string, receiver: RTCRtpReceiver | null, sender: RTCRtpSender): boolean {
    if (this.codecMismatch.has(kid)) return false;
    return Boolean(receiver && this.tokens.has(receiver) && this.tokens.has(sender));
  }

  /**
   * Re-encode (`fw` false) or forward `src` to `kid`. Returns where the child
   * stands: still re-encoded, waiting for a keyframe, or forwarded.
   */
  setKid(
    kid: string,
    src: string,
    receiver: RTCRtpReceiver,
    sender: RTCRtpSender,
    fw: boolean,
  ): HybridKidState {
    this.bind("bindIn", receiver, src, this.boundIn);
    this.bind("bindOut", sender, kid, this.boundOut);
    const known = this.kids.get(kid);
    if (!known || known.src !== src || known.fw !== fw) {
      // Forwarding starts again only at the worker's next `started` for this request.
      this.started.delete(kid);
      // PLIs counted while the child was re-encoded are not new once it is forwarded again.
      this.keySeen.delete(kid);
      if (known?.fw && !fw) this.awaitingCamera.add(kid);
      if (fw) this.awaitingCamera.delete(kid);
      this.seq += 1;
      this.kids.set(kid, { src, fw, seq: this.seq });
      this.post({ type: "kid", kid, src, fw, seq: this.seq });
    }
    if (!fw) return "re-encode";
    return this.started.has(kid) ? "forwarding" : "arming";
  }

  /** The child left the plan: its slot goes back to plain re-encoding. */
  dropKid(kid: string): void {
    if (!this.kids.delete(kid)) return;
    this.started.delete(kid);
    this.keySeen.delete(kid);
    this.stalledKids.delete(kid);
    this.awaitingCamera.delete(kid);
    this.post({ type: "dropKid", kid });
  }

  /** Whether the watchdog reported `kid` since the last call. */
  takeStalled(kid: string): boolean {
    return this.stalledKids.delete(kid);
  }

  /**
   * The slot towards `kid` encodes the camera again: a child leaving
   * forwarding may now switch at the slot's own keyframe.
   */
  cameraOn(kid: string): void {
    if (this.awaitingCamera.delete(kid)) this.post({ type: "camera", kid });
  }

  /** The cheap track a forwarding slot encodes for `src`: frames follow forwarded frames. */
  carrier(src: string): MediaStreamTrack | null {
    const known = this.carriers.get(src);
    if (known && known.readyState !== "ended") return known;
    let generator: TrackGenerator;
    try {
      generator = new this.deps.Generator({ kind: "video" });
    } catch {
      return null;
    }
    this.carriers.set(src, generator);
    this.post({ type: "carrier", src, writable: generator.writable }, [
      generator.writable as unknown as Transferable,
    ]);
    return generator;
  }

  /** The relay stopped relaying for `src`: its carrier ends. */
  releaseSource(src: string): void {
    const carrier = this.carriers.get(src);
    if (!carrier) return;
    this.carriers.delete(src);
    carrier.stop();
    this.post({ type: "carrier", src });
  }

  /**
   * Chromium fires no `keyframerequest` on the transform, so a child's PLI
   * would only reach the carrier's encoder. Read it from the slot's stats and
   * turn it into a keyframe request towards the sender.
   */
  async checkKeyRequests(forwarding: ReadonlyMap<string, RTCRtpSender>): Promise<void> {
    for (const [kid, sender] of forwarding) {
      let count: number;
      try {
        count = await this.deps.keyRequests(sender);
      } catch {
        continue;
      }
      const seen = this.keySeen.get(kid);
      this.keySeen.set(kid, count);
      if (seen !== undefined && count > seen && this.started.has(kid)) {
        this.post({ type: "pli", kid });
      }
    }
  }

  /** For the e2e and the measurement: the worker's last per-child counts. */
  stats(): WorkerStats | null {
    return this.latest;
  }

  stop(): void {
    for (const src of [...this.carriers.keys()]) this.releaseSource(src);
    this.worker?.terminate();
    this.worker = null;
    this.kids.clear();
    this.started.clear();
    this.boundIn.clear();
    this.boundOut.clear();
  }

  private attach(endpoint: RTCRtpSender | RTCRtpReceiver, role: "in" | "out"): void {
    if (this.tokens.has(endpoint)) return;
    this.tokenSeq += 1;
    const tok = String(this.tokenSeq);
    try {
      (endpoint as unknown as { transform: unknown }).transform = new this.deps.Transform(
        this.ensureWorker() as never,
        { role, tok },
      );
    } catch {
      return;
    }
    this.tokens.set(endpoint, tok);
  }

  private bind(
    type: "bindIn" | "bindOut",
    endpoint: RTCRtpSender | RTCRtpReceiver,
    who: string,
    bound: Map<string, string>,
  ): void {
    const tok = this.tokens.get(endpoint);
    if (tok === undefined || bound.get(tok) === who) return;
    bound.set(tok, who);
    this.post(type === "bindIn" ? { type, tok, src: who } : { type, tok, kid: who });
  }

  private ensureWorker(): MeetHybridWorker {
    if (this.worker) return this.worker;
    const worker = this.deps.createWorker();
    worker.onmessage = (event) =>
      this.onWorker(event.data as HybridEvent | ({ type: "stats" } & WorkerStats));
    this.worker = worker;
    return worker;
  }

  private onWorker(message: HybridEvent | ({ type: "stats" } & WorkerStats)): void {
    switch (message.type) {
      case "started": {
        // A start for an older request (fw turned off and on since) is stale.
        const known = this.kids.get(message.kid);
        if (!known?.fw || known.seq !== message.seq) return;
        this.started.add(message.kid);
        this.deps.onChange();
        return;
      }
      case "left":
        return;
      case "stalled":
        if (!this.kids.get(message.kid)?.fw) return;
        this.stalledKids.add(message.kid);
        this.deps.onChange();
        return;
      case "codec":
        this.codecMismatch.add(message.kid);
        this.started.delete(message.kid);
        this.deps.onChange();
        return;
      case "stats":
        this.latest = {
          kids: message.kids,
          inFrames: message.inFrames,
          seen: message.seen,
          log: message.log,
          gaps: message.gaps,
        };
        return;
    }
  }

  private post(message: Record<string, unknown>, transfer?: Transferable[]): void {
    this.ensureWorker().postMessage(message, transfer);
  }
}
