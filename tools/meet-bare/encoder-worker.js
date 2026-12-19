// Bare Meet lab: the frames encoder in a worker (#2959, #2961). Dev only.
// Settings are copied from src/lib/rtc/frames/frames-tuning.ts and
// frames-encoder.ts (pickConfig): VP9 "vp09.00.10.08" first, then VP8;
// L1T3 where supported, latencyMode "realtime", 30 fps; a camera frame is
// dropped while the encoder holds more than 2. Encode time = encode() call
// to the output callback of that frame, as the app's cost gate measures it.

const CODECS = { vp9: "vp09.00.10.08", vp8: "vp8" };
const MAX_ENCODE_QUEUE = 2;
const STATS_WINDOW_MS = 3000;

let codec = "vp9";
let rungs = [];
let send = false;
let keyEveryMs = 0;
let reader = null;
let track = null;
let framesIn = 0;
let luma = null;
let lumaAt = 0;
let lumaCanvas = null;
let synthetic = null;

/**
 * Frames made in CPU memory (I420), no camera: tells the encode itself apart
 * from reading back and scaling a camera frame.
 */
function startSynthetic({ width, height, fps }) {
  const ySize = width * height;
  const size = ySize + 2 * (width / 2) * (height / 2);
  const noise = new Uint8Array(size * 2);
  let seed = 7;
  for (let i = 0; i < noise.length; i += 1) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    noise[i] = i % 64 < 32 ? (seed >> 16) & 0xff : 128;
  }
  let index = 0;
  const timer = setInterval(() => {
    const offset = (index * 997) % size;
    const data = noise.slice(offset, offset + size);
    index += 1;
    onFrame(new VideoFrame(data, { format: "I420", codedWidth: width, codedHeight: height, timestamp: Math.round(performance.now() * 1000) }));
  }, 1000 / fps);
  return () => clearInterval(timer);
}

self.postMessage({
  type: "caps",
  workerProcessor: typeof self.MediaStreamTrackProcessor === "function",
  videoEncoder: typeof self.VideoEncoder === "function",
});

function even(n) {
  return Math.max(2, Math.round(n / 2) * 2);
}

function fit(width, height, max) {
  const scale = Math.min(1, max.width / width, max.height / height);
  return { width: even(width * scale), height: even(height * scale) };
}

/** Bench config presets (?cfgs=): overrides on top of our config. */
let override = {};

async function pickConfig(name, size, bitrate) {
  const base = {
    codec: CODECS[name],
    width: size.width,
    height: size.height,
    bitrate,
    framerate: 30,
    latencyMode: "realtime",
    ...override,
  };
  for (const candidate of [{ ...base, scalabilityMode: "L1T3" }, base]) {
    try {
      if ((await VideoEncoder.isConfigSupported(candidate)).supported) return candidate;
    } catch {
      // Try the next one.
    }
  }
  return null;
}

/** Whether this browser offers a hardware or a software encoder for `cfg`. */
async function encoderKinds(cfg) {
  const kinds = {};
  for (const hardwareAcceleration of ["prefer-hardware", "prefer-software"]) {
    try {
      kinds[hardwareAcceleration] = (await VideoEncoder.isConfigSupported({ ...cfg, hardwareAcceleration })).supported === true;
    } catch {
      kinds[hardwareAcceleration] = false;
    }
  }
  return kinds;
}

function event(what, extra = {}) {
  self.postMessage({ type: "event", what, ...extra });
}

function newRung(spec) {
  return {
    ...spec,
    enc: null,
    configuring: false,
    cfg: null,
    forceKey: true,
    keyAt: 0,
    pending: new Map(),
    samples: [],
    fresh: [],
    in: 0,
    out: 0,
    bytes: 0,
    drop: 0,
    keys: 0,
    errors: 0,
  };
}

async function configure(rung, frame) {
  rung.configuring = true;
  const size = fit(frame.displayWidth, frame.displayHeight, rung);
  const cfg = await pickConfig(codec, size, rung.bitrate);
  if (!rungs.includes(rung)) return;
  if (!cfg) {
    rung.configuring = false;
    rung.errors += 1;
    event("unsupported", { rung: rung.label });
    return;
  }
  try {
    const enc = new VideoEncoder({
      output: (chunk) => output(rung, chunk),
      error: (error) => {
        rung.errors += 1;
        rung.enc = null;
        rung.configuring = false;
        event("encoder-error", { rung: rung.label, message: String(error) });
      },
    });
    enc.configure(cfg);
    rung.enc = enc;
    rung.cfg = cfg;
    rung.forceKey = true;
    const kinds = await encoderKinds(cfg);
    event("configured", {
      hardwareAcceleration: cfg.hardwareAcceleration ?? "no-preference",
      latencyMode: cfg.latencyMode,
      hwAvailable: kinds["prefer-hardware"],
      swAvailable: kinds["prefer-software"],
      rung: rung.label,
      codec: cfg.codec,
      width: cfg.width,
      height: cfg.height,
      bitrate: cfg.bitrate,
      scalabilityMode: cfg.scalabilityMode ?? null,
    });
  } catch (error) {
    rung.errors += 1;
    event("configure-failed", { rung: rung.label, message: String(error) });
  }
  rung.configuring = false;
}

function output(rung, chunk) {
  const now = performance.now();
  const start = rung.pending.get(chunk.timestamp);
  rung.pending.delete(chunk.timestamp);
  if (start !== undefined) {
    rung.samples.push([now, now - start]);
    rung.fresh.push(Math.round((now - start) * 10) / 10);
  }
  rung.out += 1;
  rung.bytes += chunk.byteLength;
  if (chunk.type === "key") rung.keys += 1;
  if (!send) return;
  const buf = new ArrayBuffer(chunk.byteLength);
  chunk.copyTo(buf);
  self.postMessage(
    { type: "chunk", rung: rung.label, key: chunk.type === "key", ts: chunk.timestamp, buf },
    [buf],
  );
}

function sampleLuma(frame) {
  const now = performance.now();
  if (now - lumaAt < 1000) return;
  lumaAt = now;
  try {
    lumaCanvas ??= new OffscreenCanvas(32, 18);
    const ctx = lumaCanvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(frame, 0, 0, 32, 18);
    const data = ctx.getImageData(0, 0, 32, 18).data;
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) {
      sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    }
    luma = Math.round(sum / (data.length / 4));
  } catch {
    luma = null;
  }
}

function onFrame(frame) {
  framesIn += 1;
  sampleLuma(frame);
  const now = performance.now();
  for (const rung of rungs) {
    if (!rung.enc && !rung.configuring) void configure(rung, frame);
  }
  const ready = rungs.filter((rung) => rung.enc && rung.enc.state === "configured");
  if (ready.length === 0) {
    frame.close();
    return;
  }
  ready.forEach((rung, index) => {
    const copy = index === ready.length - 1 ? frame : frame.clone();
    try {
      if (rung.enc.encodeQueueSize > MAX_ENCODE_QUEUE) {
        rung.drop += 1;
        return;
      }
      const key = rung.forceKey || (keyEveryMs > 0 && now - rung.keyAt >= keyEveryMs);
      rung.pending.set(copy.timestamp, performance.now());
      rung.enc.encode(copy, { keyFrame: key });
      rung.in += 1;
      if (key) {
        rung.forceKey = false;
        rung.keyAt = now;
      }
    } catch (error) {
      rung.errors += 1;
      event("encode-throw", { rung: rung.label, message: String(error) });
    } finally {
      copy.close();
    }
  });
}

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

function trackState(t) {
  return t ? [t.readyState, t.muted, t.enabled] : null;
}

function stats() {
  const now = performance.now();
  const rows = rungs.map((rung) => {
    rung.samples = rung.samples.filter(([at]) => now - at <= STATS_WINDOW_MS);
    for (const [ts, at] of rung.pending) if (now - at > 2000) rung.pending.delete(ts);
    const sorted = rung.samples.map(([, ms]) => ms).sort((a, b) => a - b);
    const row = {
      rung: rung.label,
      w: rung.cfg?.width ?? null,
      h: rung.cfg?.height ?? null,
      sm: rung.cfg?.scalabilityMode ?? null,
      state: rung.enc?.state ?? (rung.configuring ? "configuring" : "none"),
      in: rung.in,
      out: rung.out,
      bytes: rung.bytes,
      drop: rung.drop,
      keys: rung.keys,
      errors: rung.errors,
      queue: rung.enc?.encodeQueueSize ?? null,
      p50: round(percentile(sorted, 0.5)),
      p90: round(percentile(sorted, 0.9)),
      times: rung.fresh,
    };
    rung.in = 0;
    rung.out = 0;
    rung.bytes = 0;
    rung.drop = 0;
    rung.keys = 0;
    rung.fresh = [];
    return row;
  });
  self.postMessage({ type: "stats", framesIn, luma, track: trackState(track), rungs: rows });
  framesIn = 0;
}

function round(n) {
  return n === null ? null : Math.round(n * 10) / 10;
}

function closeRungs() {
  for (const rung of rungs) {
    try {
      if (rung.enc && rung.enc.state !== "closed") rung.enc.close();
    } catch {
      // Already closed.
    }
  }
  rungs = [];
}

async function readTrack(t) {
  track = t;
  for (const name of ["mute", "unmute", "ended"]) {
    t.addEventListener(name, () => event(`clone-${name}`, { track: trackState(t) }));
  }
  const processor = new self.MediaStreamTrackProcessor({ track: t });
  reader = processor.readable.getReader();
  for (;;) {
    let result;
    try {
      result = await reader.read();
    } catch (error) {
      event("reader-error", { message: String(error) });
      break;
    }
    if (result.done) {
      event("reader-done", { track: trackState(t) });
      break;
    }
    onFrame(result.value);
  }
}

setInterval(stats, 250);

self.onmessage = (message) => {
  const data = message.data;
  if (data.type === "start") {
    closeRungs();
    codec = data.codec ?? "vp9";
    override = data.override ?? {};
    send = data.send === true;
    keyEveryMs = data.keyEveryMs ?? 0;
    rungs = data.rungs.map(newRung);
    if (data.track) void readTrack(data.track);
    if (data.synthetic) synthetic = startSynthetic(data.synthetic);
  } else if (data.type === "frame") {
    onFrame(data.frame);
  } else if (data.type === "key") {
    for (const rung of rungs) rung.forceKey = true;
  } else if (data.type === "stop") {
    closeRungs();
    synthetic?.();
    synthetic = null;
    if (reader) reader.cancel().catch(() => {});
    reader = null;
    if (track) track.stop();
    track = null;
  }
};
