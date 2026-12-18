// Bare Meet lab, screen-share bench (?role=screen&device=…). Dev only.
//
// Pulls items from the lab queue like ?role=queue, but needs no camera and
// no peers. Each item shares a synthetic 1920x1080 "screen" (slides with
// small text, a code block and a scrolling pane; the slide changes every
// `slideEveryS`) and sends it one of two ways, both inside this page:
// - path "rtp": loopback RTCPeerConnection pair, as the app's RTP share:
//   track.contentHint, setCodecPreferences, maxBitrate, maxFramerate,
//   scaleResolutionDownBy to the target height, degradationPreference
//   "maintain-resolution" (the app's text mode).
// - path "frames": VideoEncoder → VideoDecoder, as the frames relay; the
//   link is simulated at the item's bitrate (a frame arrives when the bytes
//   before it have drained at that rate).
//
// What it reports per item: encode p90, real bitrate, text sharpness (PSNR
// of the small-text area against the same frame drawn again from scratch,
// the "readability" number), and how fast a slide change arrives (first
// frame of the new slide, and first frame within 1 dB of that slide's
// settled sharpness).
//
// App settings this copies (meet-video-sender.ts, meet-screen-optimize.ts):
// target height 720, 8 fps in text mode (4 in low data), contentHint
// "detail", maintain-resolution.

import { P, rec, upload, status, sleep, percentile } from "./bare.js";

const device = (P.get("device") ?? "unknown").replace(/[^a-zA-Z0-9._-]/g, "_");
const LAB_VERSION = 3;
const SRC_W = 1920;
const SRC_H = 1080;
const STRIP_H = 32; // barcode strip at the top, left out of every PSNR
const BITS = 24; // 16 bits frame number + 8 bits slide
const BLOCK = 24; // source pixels per barcode bit
// The small-text block (source pixels); the readability PSNR uses this area.
const TEXT_AREA = { x: 80, y: 260, w: 1080, h: 560 };

const CODECS = {
  vp9: { mime: "video/VP9", wc: "vp09.00.10.08" },
  vp8: { mime: "video/VP8", wc: "vp8" },
  // Baseline level 4.0 covers 1920x1080 (3.1 stops at 1280x720).
  h264: { mime: "video/H264", wc: "avc1.420028" },
};

// ---- synthetic screen ------------------------------------------------------------

const WORDS = (
  "budget review sprint owner draft agenda release offline calendar contact " +
  "invoice quarter decision follow-up storage sync server meeting notes team " +
  "project risk scope design launch metrics latency bitrate encoder relay " +
  "camera screen share slide readable layout column summary action item"
).split(" ");

function prng(seed) {
  let s = seed * 2654435761 >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

function sentence(rand, n) {
  const words = [];
  for (let i = 0; i < n; i += 1) words.push(WORDS[Math.floor(rand() * WORDS.length)]);
  const text = words.join(" ");
  return text[0].toUpperCase() + text.slice(1) + ".";
}

/** One slide, drawn once and kept (source size). */
function slideCanvas(index) {
  const c = new OffscreenCanvas(SRC_W, SRC_H);
  const g = c.getContext("2d");
  const rand = prng(index + 1);
  g.fillStyle = index % 2 ? "#f4f6fa" : "#ffffff";
  g.fillRect(0, 0, SRC_W, SRC_H);
  g.fillStyle = "#1d4ed8";
  g.fillRect(0, STRIP_H, SRC_W, 8);
  g.fillStyle = "#111827";
  g.font = "bold 52px sans-serif";
  g.fillText(`Slide ${index + 1}: ${sentence(rand, 4).slice(0, -1)}`, 80, 140);
  g.font = "24px sans-serif";
  g.fillStyle = "#374151";
  g.fillText(sentence(rand, 12), 80, 200);
  // Small text: 15 px body copy in two columns, the part that must stay readable.
  g.font = "15px sans-serif";
  g.fillStyle = "#111827";
  for (let col = 0; col < 2; col += 1) {
    for (let line = 0; line < 26; line += 1) {
      g.fillText(sentence(rand, 9), TEXT_AREA.x + col * 560, TEXT_AREA.y + 20 + line * 21);
    }
  }
  // Code block.
  g.fillStyle = "#0f172a";
  g.fillRect(80, 860, 1080, 170);
  g.font = "16px monospace";
  g.fillStyle = "#e2e8f0";
  for (let line = 0; line < 7; line += 1) {
    g.fillText(`const ${WORDS[(index + line) % WORDS.length]} = await load("${WORDS[(index * 3 + line) % WORDS.length]}", ${line * 7});`, 100, 890 + line * 21);
  }
  return c;
}

/** The scrolling pane on the right: a tall strip of numbered lines. */
let scrollStrip = null;
function scrollCanvas() {
  if (scrollStrip) return scrollStrip;
  const c = new OffscreenCanvas(600, 4000);
  const g = c.getContext("2d");
  const rand = prng(999);
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, 600, 4000);
  g.font = "14px sans-serif";
  g.fillStyle = "#1f2937";
  for (let line = 0; line < 190; line += 1) g.fillText(`${line + 1}. ${sentence(rand, 7)}`, 12, 20 + line * 21);
  scrollStrip = c;
  return c;
}

const slides = new Map();
function slideFor(index) {
  if (!slides.has(index)) {
    if (slides.size > 4) slides.delete(slides.keys().next().value);
    slides.set(index, slideCanvas(index));
  }
  return slides.get(index);
}

/** Draw source frame `n` (deterministic: the reference draws it again). */
function drawFrame(g, n, exp) {
  const slide = Math.floor(n / Math.round(exp.slideEveryS * exp.fps));
  g.drawImage(slideFor(slide), 0, 0);
  // Scrolling pane: `scrollPxS` source pixels per second.
  const offset = Math.round((n / exp.fps) * exp.scrollPxS) % (4000 - 760);
  g.fillStyle = "#cbd5e1";
  g.fillRect(1238, 258, 604, 764);
  g.drawImage(scrollCanvas(), 0, offset, 600, 760, 1240, 260, 600, 760);
  // Barcode: frame number and slide, white strip, black blocks.
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, SRC_W, STRIP_H);
  const code = ((n & 0xffff) << 8) | (slide & 0xff);
  g.fillStyle = "#000000";
  for (let bit = 0; bit < BITS; bit += 1) if (code & (1 << (BITS - 1 - bit))) g.fillRect(8 + bit * BLOCK, 4, BLOCK, STRIP_H - 8);
  return slide;
}

/** Read the barcode from a received frame drawn at scale `s`. */
function readCode(data, width, s) {
  let code = 0;
  const y = Math.round((STRIP_H / 2) * s);
  for (let bit = 0; bit < BITS; bit += 1) {
    const x = Math.round((8 + bit * BLOCK + BLOCK / 2) * s);
    const i = (y * width + x) * 4;
    const luma = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    code = (code << 1) | (luma < 128 ? 1 : 0);
  }
  return { n: code >>> 8, slide: code & 0xff };
}

function lumaPsnr(a, b, width, rect) {
  let sum = 0;
  let count = 0;
  for (let y = rect.y; y < rect.y + rect.h; y += 1) {
    for (let x = rect.x; x < rect.x + rect.w; x += 1) {
      const i = (y * width + x) * 4;
      const la = 0.299 * a[i] + 0.587 * a[i + 1] + 0.114 * a[i + 2];
      const lb = 0.299 * b[i] + 0.587 * b[i + 1] + 0.114 * b[i + 2];
      sum += (la - lb) ** 2;
      count += 1;
    }
  }
  const mse = sum / Math.max(1, count);
  return mse === 0 ? 99 : Math.round(10 * Math.log10((255 * 255) / mse) * 10) / 10;
}

// ---- measuring what arrives --------------------------------------------------------

/**
 * Compares received frames with the source drawn again at the same size.
 * Every frame near a slide change is scored, otherwise about two a second.
 */
function makeJudge(exp, sentAt) {
  const samples = []; // { n, slide, at, psnr, fullPsnr }
  const firstSeen = new Map(); // slide -> wall ms of its first received frame
  const ref = new OffscreenCanvas(SRC_W, SRC_H);
  const refG = ref.getContext("2d", { willReadFrequently: true });
  let scaled = null;
  let lastScored = 0;
  let readErrors = 0;
  return {
    samples,
    firstSeen,
    get readErrors() {
      return readErrors;
    },
    /** `source` is anything drawImage takes (video element, VideoFrame). */
    frame(source, width, height, at) {
      if (!scaled || scaled.width !== width || scaled.height !== height) {
        scaled = { width, height, rx: new OffscreenCanvas(width, height), got: new OffscreenCanvas(width, height) };
        scaled.rxG = scaled.rx.getContext("2d", { willReadFrequently: true });
        scaled.gotG = scaled.got.getContext("2d", { willReadFrequently: true });
      }
      const s = width / SRC_W;
      scaled.gotG.drawImage(source, 0, 0, width, height);
      const got = scaled.gotG.getImageData(0, 0, width, height).data;
      const { n, slide } = readCode(got, width, s);
      if (!sentAt.has(n)) {
        readErrors += 1;
        return;
      }
      if (!firstSeen.has(slide)) firstSeen.set(slide, at);
      const changeAt = sentAt.get(Math.round(slide * exp.slideEveryS * exp.fps)) ?? 0;
      const nearChange = at - changeAt < 3000;
      if (!nearChange && at - lastScored < 500) return;
      lastScored = at;
      drawFrame(refG, n, exp);
      scaled.rxG.drawImage(ref, 0, 0, width, height);
      const want = scaled.rxG.getImageData(0, 0, width, height).data;
      const area = {
        x: Math.round(TEXT_AREA.x * s),
        y: Math.round(TEXT_AREA.y * s),
        w: Math.round(TEXT_AREA.w * s),
        h: Math.round(TEXT_AREA.h * s),
      };
      const full = { x: 0, y: Math.round((STRIP_H + 8) * s), w: width, h: height - Math.round((STRIP_H + 8) * s) };
      samples.push({ n, slide, at, psnr: lumaPsnr(got, want, width, area), fullPsnr: lumaPsnr(got, want, width, full) });
    },
    /** Per slide change: first frame, and first frame within 1 dB of settled. */
    slideTimes() {
      const out = [];
      for (const [slide, seenAt] of firstSeen) {
        if (slide === 0) continue;
        const changeAt = sentAt.get(Math.round(slide * exp.slideEveryS * exp.fps));
        if (changeAt == null) continue;
        const ofSlide = samples.filter((x) => x.slide === slide);
        const settled = ofSlide.filter((x) => x.at - changeAt > 2000).map((x) => x.psnr).sort((a, b) => a - b);
        if (settled.length < 2) continue;
        const target = settled[Math.floor(settled.length / 2)] - 1;
        const sharp = ofSlide.find((x) => x.psnr >= target);
        out.push({ slide, firstMs: Math.round(seenAt - changeAt), sharpMs: sharp ? Math.round(sharp.at - changeAt) : null });
      }
      return out;
    },
  };
}

// ---- the two paths ---------------------------------------------------------------

async function runRtp(exp, canvas, sentAt, judge, ctl) {
  const track = canvas.captureStream(0).getVideoTracks()[0];
  track.contentHint = exp.hint ?? "";
  ctl.requestFrame = () => track.requestFrame?.();
  const a = new RTCPeerConnection();
  const b = new RTCPeerConnection();
  a.onicecandidate = (e) => e.candidate && b.addIceCandidate(e.candidate).catch(() => {});
  b.onicecandidate = (e) => e.candidate && a.addIceCandidate(e.candidate).catch(() => {});
  const tx = a.addTransceiver(track, { direction: "sendonly" });
  const caps = RTCRtpSender.getCapabilities("video")?.codecs ?? [];
  const want = caps.filter((c) => c.mimeType === CODECS[exp.codec].mime);
  if (!want.length) throw new Error(`codec ${exp.codec} not offered`);
  // H.264: prefer constrained baseline packetization mode 1, as browsers pick by default.
  want.sort((x, y) => (y.sdpFmtpLine ?? "").includes("packetization-mode=1") - (x.sdpFmtpLine ?? "").includes("packetization-mode=1"));
  tx.setCodecPreferences([...want, ...caps.filter((c) => /rtx|red|ulpfec/i.test(c.mimeType))]);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.style.width = "320px";
  document.getElementById("remote").replaceChildren(video);
  b.ontrack = (e) => {
    video.srcObject = new MediaStream([e.track]);
    void video.play().catch(() => {});
  };
  await a.setLocalDescription();
  await b.setRemoteDescription(a.localDescription);
  await b.setLocalDescription();
  await a.setRemoteDescription(b.localDescription);
  const params = tx.sender.getParameters();
  params.degradationPreference = exp.degradation ?? "maintain-resolution";
  params.encodings[0].maxBitrate = exp.kbps * 1000;
  params.encodings[0].maxFramerate = exp.fps;
  params.encodings[0].scaleResolutionDownBy = SRC_H / exp.height;
  await tx.sender.setParameters(params);
  let running = true;
  const onFrame = (now, meta) => {
    if (!running) return;
    judge.frame(video, meta.width, meta.height, performance.now());
    video.requestVideoFrameCallback(onFrame);
  };
  video.requestVideoFrameCallback(onFrame);
  // getStats once a second: encode time per frame, real bitrate, size.
  const perSecond = [];
  let last = null;
  ctl.stats = async () => {
    const report = await a.getStats();
    for (const r of report.values()) {
      if (r.type !== "outbound-rtp" || r.kind !== "video") continue;
      const codec = report.get(r.codecId)?.mimeType ?? null;
      if (last && r.framesEncoded > last.framesEncoded) {
        const frames = r.framesEncoded - last.framesEncoded;
        perSecond.push({
          encMs: ((r.totalEncodeTime - last.totalEncodeTime) * 1000) / frames,
          kbps: ((r.bytesSent - last.bytesSent) * 8) / (r.timestamp - last.timestamp),
          fps: (frames * 1000) / (r.timestamp - last.timestamp),
          height: r.frameHeight,
          limit: r.qualityLimitationReason,
          encoder: r.encoderImplementation,
          power: r.powerEfficientEncoder,
          codec,
        });
      }
      last = r;
    }
  };
  ctl.finish = () => {
    running = false;
    a.close();
    b.close();
    track.stop();
    const warm = perSecond.slice(2);
    const enc = warm.map((x) => x.encMs).sort((x, y) => x - y);
    return {
      encP50: round1(percentile(enc, 0.5)),
      encP90: round1(percentile(enc, 0.9)),
      kbps: Math.round(median(warm.map((x) => x.kbps))),
      sentFps: round1(median(warm.map((x) => x.fps))),
      encodedHeight: median(warm.map((x) => x.height)),
      encoder: warm.at(-1)?.encoder ?? null,
      powerEfficient: warm.at(-1)?.power ?? null,
      codecUsed: warm.at(-1)?.codec ?? null,
      qualityLimits: countBy(warm.map((x) => x.limit)),
    };
  };
}

async function runFrames(exp, canvas, sentAt, judge, ctl) {
  const width = Math.round((SRC_W * exp.height) / SRC_H);
  const height = exp.height;
  const scaledSrc = new OffscreenCanvas(width, height);
  const scaledG = scaledSrc.getContext("2d");
  const config = {
    codec: CODECS[exp.codec].wc,
    width,
    height,
    bitrate: exp.kbps * 1000,
    framerate: exp.fps,
    latencyMode: "realtime",
    ...(exp.hint ? { contentHint: exp.hint } : {}),
    ...(exp.codec === "h264" ? { avc: { format: "annexb" } } : {}),
    ...(exp.codec === "vp9" ? { scalabilityMode: "L1T1" } : {}),
  };
  const support = await VideoEncoder.isConfigSupported(config).catch(() => ({ supported: false }));
  if (!support.supported) throw new Error(`frames: ${exp.codec} ${width}x${height} not supported`);
  const started = new Map(); // timestamp (frame n) -> encode() wall time
  const encTimes = [];
  let bytes = 0;
  let linkFreeAt = 0;
  let keys = 0;
  const arrival = new Map(); // frame n -> simulated arrival (wall ms)
  const decoder = new VideoDecoder({
    output: (frame) => {
      const at = arrival.get(frame.timestamp) ?? performance.now();
      arrival.delete(frame.timestamp);
      judge.frame(frame, frame.displayWidth, frame.displayHeight, Math.max(at, performance.now()));
      frame.close();
    },
    error: (e) => rec({ k: "event", what: "decoder-error", message: String(e) }),
  });
  decoder.configure({ codec: config.codec, codedWidth: width, codedHeight: height });
  const encoder = new VideoEncoder({
    output: (chunk) => {
      const now = performance.now();
      const t0 = started.get(chunk.timestamp);
      started.delete(chunk.timestamp);
      if (t0 != null) encTimes.push(now - t0);
      bytes += chunk.byteLength;
      if (chunk.type === "key") keys += 1;
      // Simulated link at the item's bitrate: the frame arrives when its bytes have drained.
      linkFreeAt = Math.max(linkFreeAt, now) + (chunk.byteLength * 8) / exp.kbps;
      arrival.set(chunk.timestamp, linkFreeAt);
      const delay = linkFreeAt - now;
      setTimeout(() => {
        if (decoder.state === "configured") decoder.decode(chunk);
      }, delay);
    },
    error: (e) => rec({ k: "event", what: "encoder-error", message: String(e) }),
  });
  encoder.configure(config);
  let n0 = null;
  ctl.requestFrame = (n) => {
    if (encoder.encodeQueueSize > 2) return; // as the app: drop rather than queue
    scaledG.drawImage(canvas, 0, 0, width, height);
    const frame = new VideoFrame(scaledSrc, { timestamp: n });
    started.set(n, performance.now());
    if (n0 == null) n0 = n;
    encoder.encode(frame, { keyFrame: n === n0 });
    frame.close();
  };
  const t0 = performance.now();
  ctl.stats = async () => {};
  ctl.finish = async () => {
    await encoder.flush().catch(() => {});
    encoder.close();
    await sleep(500);
    if (decoder.state !== "closed") decoder.close();
    const enc = encTimes.slice(exp.fps * 2).sort((x, y) => x - y);
    const secs = (performance.now() - t0) / 1000;
    return {
      encP50: round1(percentile(enc, 0.5)),
      encP90: round1(percentile(enc, 0.9)),
      kbps: Math.round((bytes * 8) / secs / 1000),
      sentFps: round1(encTimes.length / secs),
      encodedHeight: height,
      encoder: `webcodecs ${support.config?.hardwareAcceleration ?? ""}`.trim(),
      powerEfficient: null,
      codecUsed: config.codec,
      keys,
      qualityLimits: "",
    };
  };
}

// ---- one item --------------------------------------------------------------------

async function runItem(exp, position, total) {
  exp = { fps: 8, height: 720, kbps: 1200, hint: "detail", path: "rtp", codec: "vp9", secs: 30, slideEveryS: 6, scrollPxS: 60, ...exp };
  status(`Screen ${position}/${total}: ${exp.id}`);
  rec({ k: "event", what: "screen-start", exp });
  const canvas = document.createElement("canvas");
  canvas.width = SRC_W;
  canvas.height = SRC_H;
  canvas.style.width = "320px";
  document.getElementById("controls").replaceChildren(canvas);
  const g = canvas.getContext("2d");
  const sentAt = new Map(); // frame n -> wall ms it was drawn
  const judge = makeJudge(exp, sentAt);
  const ctl = {};
  if (exp.path === "frames") await runFrames(exp, canvas, sentAt, judge, ctl);
  else await runRtp(exp, canvas, sentAt, judge, ctl);
  const start = performance.now();
  let n = 0;
  let statsAt = start;
  while (performance.now() - start < exp.secs * 1000) {
    const due = start + (n * 1000) / exp.fps;
    const wait = due - performance.now();
    if (wait > 0) await sleep(wait);
    drawFrame(g, n, exp);
    sentAt.set(n, performance.now());
    ctl.requestFrame(n);
    n += 1;
    if (performance.now() - statsAt >= 1000) {
      statsAt = performance.now();
      await ctl.stats();
    }
  }
  await sleep(1500); // let the last slide arrive
  const sent = await ctl.finish();
  const steady = judge.samples.filter((x) => {
    const changeAt = sentAt.get(Math.round(x.slide * exp.slideEveryS * exp.fps)) ?? 0;
    return x.at - changeAt > 2000;
  });
  const times = judge.slideTimes();
  const summary = {
    id: exp.id,
    kind: "screen",
    path: exp.path,
    codec: exp.codec,
    hint: exp.hint,
    height: exp.height,
    fps: exp.fps,
    kbpsCap: exp.kbps,
    ...sent,
    textPsnr: round1(median(steady.map((x) => x.psnr))),
    textPsnrP10: round1(percentile(steady.map((x) => x.psnr).sort((a, b) => a - b), 0.1)),
    fullPsnr: round1(median(steady.map((x) => x.fullPsnr))),
    recvFps: round1(judge.firstSeen.size ? countRecv(judge) / exp.secs : 0),
    slideFirstMs: median(times.map((x) => x.firstMs)),
    slideSharpMs: median(times.map((x) => x.sharpMs).filter((x) => x != null)),
    slideSharpMaxMs: Math.max(0, ...times.map((x) => x.sharpMs ?? 0)),
    slideChanges: times.length,
    readErrors: judge.readErrors,
  };
  rec({ k: "event", what: "screen-summary", summary, times });
  document.getElementById("remote").replaceChildren();
  return summary;
}

function countRecv(judge) {
  // Samples are thinned away from changes; count frames by unique frame number seen near changes instead.
  return new Set(judge.samples.map((x) => x.n)).size;
}
function median(values) {
  const v = values.filter((x) => x != null && !Number.isNaN(x)).sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : null;
}
function round1(x) {
  return x == null ? null : Math.round(x * 10) / 10;
}
function countBy(values) {
  const out = {};
  for (const v of values) if (v) out[v] = (out[v] ?? 0) + 1;
  return Object.entries(out).map(([k, v]) => `${k}:${v}`).join(" ");
}

// ---- loop ------------------------------------------------------------------------

let done = 0;
for (;;) {
  let next;
  try {
    next = await (await fetch(`./queue/next?device=${device}&lab=${LAB_VERSION}`, { cache: "no-store" })).json();
  } catch {
    next = { wait: true };
  }
  if (next.wait || !next.exp) {
    status(`Waiting for screen items… (${done} done). Keep this page open.`);
    await upload();
    await sleep(next.retryMs ?? 10_000);
    continue;
  }
  let summary;
  try {
    summary = await runItem(next.exp, next.position, next.total);
  } catch (error) {
    summary = { id: next.exp.id, kind: "screen", error: String(error) };
    rec({ k: "event", what: "experiment-error", id: next.exp.id, message: String(error) });
  }
  summary.ua = navigator.userAgent;
  await upload();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const res = await fetch("./queue/result", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ device, room: "screen", summary }),
      });
      if (res.ok) break;
    } catch {
      // Retry.
    }
    await sleep(2000);
  }
  done += 1;
  await sleep(1000);
}
