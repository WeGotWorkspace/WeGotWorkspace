/**
 * Relay worker for hybrid forwarding (#2566). The rules live in
 * `HybridCore`; this file only connects them to the browser:
 *
 * - `rtctransform` events: a camera receiver ("in") or relay slot sender
 *   ("out") transform, each with a token made when it was created. Chromium
 *   never runs a transform that was set later, so every one is set up front
 *   and bound to a person afterwards.
 * - Camera receivers pipe their frames on natively (`pipeTo`), and are read
 *   frame by frame only while a child of their sender is forwarded or waits
 *   to be, so a tab that forwards nothing pays almost nothing.
 * - Carrier clock: per sender a `MediaStreamTrackGenerator` writable from the
 *   main thread. A tiny frame is written whenever a forwarded frame arrives,
 *   so the carrier's own frame follows at once, with no page timer and no
 *   wait for the relay's own decode.
 */
import { HybridCore, type HybridFrame } from "@/meet-core/src/meet-relay-hybrid-core";

type Transformer = {
  readable: ReadableStream<HybridFrame>;
  writable: WritableStream<HybridFrame>;
  options?: { role?: string; tok?: string };
  sendKeyFrameRequest?: () => Promise<void>;
  generateKeyFrame?: () => Promise<unknown>;
};

type WorkerScope = {
  onrtctransform: ((event: { transformer: Transformer }) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage: (message: unknown) => void;
};

const scope = self as unknown as WorkerScope;

/** Carrier picture: tiny, so its own encode costs almost nothing. */
const CARRIER_W = 64;
const CARRIER_H = 36;
/** Watchdog tick; every fourth one also posts stats. */
const CHECK_MS = 250;
const STATS_EVERY = 4;

const inTransformers = new Map<string, Transformer>();
const outTransformers = new Map<string, Transformer>();
/** Child → token of its relay slot sender's transform. */
const kidToken = new Map<string, string>();
const srcToken = new Map<string, string>();
const carriers = new Map<string, WritableStreamDefaultWriter<VideoFrame>>();
const carrierPixels = new Uint8Array((CARRIER_W * CARRIER_H * 3) / 2).fill(128);
let lastTimestamp = 0;
/** For the e2e: transforms that ran, and frames each role saw, bound or not. */
const seen = { inTransforms: 0, outTransforms: 0, inFrames: 0, outFrames: 0, carrierFrames: 0 };
/** For the measurement: frame gaps over 400 ms per transform (wall clock ms), newest last. */
const gaps: Array<{ at: number; role: string; tok: string; ms: number }> = [];
const lastFrameAt = new Map<string, number>();
function noteFrame(role: string, tok: string): void {
  const now = Date.now();
  const key = `${role}:${tok}`;
  const last = lastFrameAt.get(key);
  lastFrameAt.set(key, now);
  if (last === undefined || now - last < 400) return;
  gaps.push({ at: now, role, tok, ms: now - last });
  if (gaps.length > 60) gaps.shift();
}

const core = new HybridCore({
  now: () => performance.now(),
  requestKey: (src) => {
    const tok = srcToken.get(src);
    const transformer = tok === undefined ? undefined : inTransformers.get(tok);
    void transformer?.sendKeyFrameRequest?.().catch(() => {});
  },
  tick: (src) => writeCarrierFrame(src),
  ownKey: (kid) => {
    const tok = kidToken.get(kid);
    const transformer = tok === undefined ? undefined : outTransformers.get(tok);
    void transformer?.generateKeyFrame?.().catch(() => {});
  },
  post: (message) => scope.postMessage(message),
});

function writeCarrierFrame(src: string): void {
  const writer = carriers.get(src);
  if (!writer) return;
  // Microseconds, strictly increasing: the encoder drops a frame that goes back in time.
  lastTimestamp = Math.max(lastTimestamp + 1, Math.round(performance.now() * 1000));
  let frame: VideoFrame;
  seen.carrierFrames += 1;
  try {
    frame = new VideoFrame(carrierPixels, {
      format: "I420",
      codedWidth: CARRIER_W,
      codedHeight: CARRIER_H,
      timestamp: lastTimestamp,
    });
  } catch {
    return;
  }
  writer.write(frame).catch(() => {
    frame.close();
    if (carriers.get(src) === writer) carriers.delete(src);
  });
}

/** Camera receivers piped natively, with the switch that stops each pipe. */
const nativePipes = new Map<string, AbortController>();

function runIn(transformer: Transformer, tok: string): void {
  seen.inTransforms += 1;
  inTransformers.set(tok, transformer);
  pipeNative(transformer, tok);
}

/** Frames go straight from the receiver to its decoder, until `readIn` is needed. */
function pipeNative(transformer: Transformer, tok: string): void {
  const stop = new AbortController();
  nativePipes.set(tok, stop);
  transformer.readable
    .pipeTo(transformer.writable, {
      signal: stop.signal,
      preventAbort: true,
      preventCancel: true,
      preventClose: true,
    })
    .then(
      () => inTransformers.delete(tok),
      () => {
        if (nativePipes.get(tok) === stop) nativePipes.delete(tok);
        if (stop.signal.aborted) readIn(transformer, tok);
        else inTransformers.delete(tok);
      },
    );
}

/** Read each frame for forwarding; back to the native pipe once no child needs them. */
function readIn(transformer: Transformer, tok: string): void {
  const reader = transformer.readable.getReader();
  const writer = transformer.writable.getWriter();
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      seen.inFrames += 1;
      noteFrame("in", tok);
      try {
        core.onIn(tok, value);
      } catch {
        // Forwarding never stops the relay's own picture.
      }
      await writer.write(value).catch(() => {});
      if (!core.needsIn(tok)) {
        reader.releaseLock();
        writer.releaseLock();
        pipeNative(transformer, tok);
        return;
      }
    }
    inTransformers.delete(tok);
  })();
}

/** A child's mode or a binding changed: read the receivers that are needed now. */
function syncPipes(): void {
  for (const [tok, stop] of nativePipes) {
    if (core.needsIn(tok)) {
      nativePipes.delete(tok);
      stop.abort();
    }
  }
}

function runOut(transformer: Transformer, tok: string): void {
  seen.outTransforms += 1;
  outTransformers.set(tok, transformer);
  const reader = transformer.readable.getReader();
  const writer = transformer.writable.getWriter();
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      seen.outFrames += 1;
      noteFrame("out", tok);
      let out: HybridFrame | null = value;
      try {
        out = core.onOut(tok, value);
      } catch {
        out = value;
      }
      if (out) await writer.write(out).catch(() => {});
    }
    outTransformers.delete(tok);
  })();
}

scope.onrtctransform = (event) => {
  const transformer = event.transformer;
  const role = transformer.options?.role;
  const tok = String(transformer.options?.tok ?? "");
  if (!tok) return;
  if (role === "in") runIn(transformer, tok);
  else if (role === "out") runOut(transformer, tok);
};

scope.onmessage = (event) => {
  const message = event.data as Record<string, unknown>;
  switch (message.type) {
    case "bindIn": {
      const tok = String(message.tok);
      const src = typeof message.src === "string" ? message.src : null;
      for (const [other, token] of srcToken) if (token === tok) srcToken.delete(other);
      if (src !== null) srcToken.set(src, tok);
      core.bindIn(tok, src);
      syncPipes();
      break;
    }
    case "bindOut": {
      const tok = String(message.tok);
      const kid = typeof message.kid === "string" ? message.kid : null;
      for (const [other, token] of kidToken) if (token === tok) kidToken.delete(other);
      if (kid !== null) kidToken.set(kid, tok);
      core.bindOut(tok, kid);
      break;
    }
    case "kid":
      core.setKid(
        String(message.kid),
        String(message.src),
        message.fw === true,
        Number(message.seq ?? 0),
      );
      syncPipes();
      break;
    case "dropKid":
      core.dropKid(String(message.kid));
      break;
    case "camera":
      core.cameraOn(String(message.kid));
      break;
    case "pli":
      core.pli(String(message.kid));
      break;
    case "carrier": {
      const src = String(message.src);
      const writable = message.writable as WritableStream<VideoFrame> | undefined;
      carriers.get(src)?.releaseLock();
      if (writable) carriers.set(src, writable.getWriter());
      else carriers.delete(src);
      break;
    }
  }
};

let checks = 0;
setInterval(() => {
  core.check();
  checks += 1;
  if (checks % STATS_EVERY === 0) scope.postMessage({ type: "stats", ...core.stats(), seen, gaps });
}, CHECK_MS);
