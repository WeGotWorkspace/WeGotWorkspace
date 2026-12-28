// Bare Meet lab, codec bits bench (?role=codecbits&device=…). Dev only.
//
// Question: how many bits does each camera codec need for the same
// sharpness at 360p/15 on this device (matters for 4G upload), and what does
// the encoder cost here.
//
// Method: capture 2 s of this device's own camera once (30 frames at 15
// fps, 640x360), then for each codec × bitrate encode those frames with
// VideoEncoder (realtime, constant bitrate, one keyframe) twice through,
// decode them with VideoDecoder and score the second pass against the
// source (luma PSNR). Interpolate the bitrate that reaches 34 / 36 / 38 dB.
// WebCodecs, not WebRTC: same browser codecs, but WebRTC's rate control
// differs, so read the numbers as relative between codecs on one device.
//
// Also reports what the browser says about each codec here
// (MediaCapabilities: supported / smooth / powerEfficient, for encode and
// decode) and which encoder WebCodecs used (prefer-hardware supported?).

import { P, rec, upload, status } from "./bare.js";

const device = (P.get("device") ?? "unknown").replace(/[^a-zA-Z0-9._-]/g, "_");
const W = 640;
const H = 360;
const FPS = 15;
const FRAMES = 30;
const RATES = (P.get("rates") ?? "120,200,300,450,700,1000").split(",").map(Number);
const CODECS = [
  { name: "vp8", wc: "vp8", mc: 'video/webm; codecs="vp8"' },
  { name: "vp9", wc: "vp09.00.10.08", mc: 'video/webm; codecs="vp09.00.10.08"' },
  { name: "h264-cb", wc: "avc1.42e01f", mc: 'video/mp4; codecs="avc1.42e01f"' },
  { name: "h264-ch", wc: "avc1.640c1f", mc: 'video/mp4; codecs="avc1.640c1f"' },
  { name: "av1", wc: "av01.0.04M.08", mc: 'video/mp4; codecs="av01.0.04M.08"' },
];
const TARGETS = [34, 36, 38];

async function captureClip() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { width: W, height: H, frameRate: 30 } });
  const track = stream.getVideoTracks()[0];
  const frames = [];
  let last = -Infinity;
  if (typeof MediaStreamTrackProcessor === "undefined") {
    // Safari on the main thread: draw a playing <video> instead.
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play();
    await new Promise((r) => setTimeout(r, 1000));
    while (frames.length < FRAMES) {
      const canvas = new OffscreenCanvas(W, H);
      canvas.getContext("2d").drawImage(video, 0, 0, W, H);
      frames.push(canvas.transferToImageBitmap());
      await new Promise((r) => setTimeout(r, 1000 / FPS));
    }
    track.stop();
    return frames;
  }
  const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
  // Skip the first second (exposure settles), then keep one frame per 1/15 s.
  const start = performance.now();
  while (frames.length < FRAMES) {
    const { value } = await reader.read();
    const now = performance.now();
    if (now - start > 1000 && now - last >= 1000 / FPS - 3) {
      const canvas = new OffscreenCanvas(W, H);
      canvas.getContext("2d").drawImage(value, 0, 0, W, H);
      frames.push(canvas.transferToImageBitmap());
      last = now;
    }
    value.close();
  }
  track.stop();
  return frames;
}

function luma(bitmapOrFrame) {
  const canvas = new OffscreenCanvas(W, H);
  const g = canvas.getContext("2d", { willReadFrequently: true });
  g.drawImage(bitmapOrFrame, 0, 0, W, H);
  const d = g.getImageData(0, 0, W, H).data;
  const y = new Float32Array(W * H);
  for (let i = 0, j = 0; i < d.length; i += 4, j += 1) y[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  return y;
}
function psnr(a, b) {
  let se = 0;
  for (let i = 0; i < a.length; i += 1) se += (a[i] - b[i]) ** 2;
  const mse = se / a.length;
  return mse === 0 ? 99 : 10 * Math.log10((255 * 255) / mse);
}

async function run(codec, kbps, clip, refs) {
  const config = { codec: codec.wc, width: W, height: H, bitrate: kbps * 1000, framerate: FPS, latencyMode: "realtime", bitrateMode: "constant" };
  if (codec.wc.startsWith("avc1")) config.avc = { format: "annexb" };
  const support = await VideoEncoder.isConfigSupported(config).catch(() => ({ supported: false }));
  if (!support.supported) return null;
  const decoded = [];
  let decoderConfig = null;
  const decoder = new VideoDecoder({
    output: (frame) => {
      decoded.push({ ts: frame.timestamp, y: luma(frame) });
      frame.close();
    },
    error: (e) => rec({ k: "event", what: "codecbits-decode-error", codec: codec.name, message: String(e) }),
  });
  const chunks = [];
  const encMs = [];
  const sentAt = new Map();
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      encMs.push(performance.now() - sentAt.get(chunk.timestamp));
      if (meta?.decoderConfig && !decoderConfig) {
        decoderConfig = meta.decoderConfig;
        decoder.configure(decoderConfig);
      }
      chunks.push({ ts: chunk.timestamp, bytes: chunk.byteLength, key: chunk.type === "key" });
      if (decoderConfig) decoder.decode(chunk);
    },
    error: (e) => rec({ k: "event", what: "codecbits-encode-error", codec: codec.name, message: String(e) }),
  });
  encoder.configure(config);
  // Two passes over the clip at real time spacing; only the second is scored.
  for (let pass = 0; pass < 2; pass += 1) {
    for (let i = 0; i < clip.length; i += 1) {
      const ts = Math.round(((pass * clip.length + i) * 1e6) / FPS);
      const frame = new VideoFrame(clip[i], { timestamp: ts });
      sentAt.set(ts, performance.now());
      encoder.encode(frame, { keyFrame: pass === 0 && i === 0 });
      frame.close();
      await new Promise((r) => setTimeout(r, 1000 / FPS));
    }
  }
  await encoder.flush();
  await decoder.flush().catch(() => {});
  encoder.close();
  decoder.close();
  const second = (ts) => ts >= Math.round((clip.length * 1e6) / FPS);
  const scored = decoded.filter((d) => second(d.ts));
  const values = scored.map((d) => psnr(refs[Math.round((d.ts * FPS) / 1e6) % clip.length], d.y));
  const bytes = chunks.filter((c) => second(c.ts)).reduce((s, c) => s + c.bytes, 0);
  const realKbps = Math.round((bytes * 8) / (clip.length / FPS) / 1000);
  const sorted = [...values].sort((a, b) => a - b);
  const enc = [...encMs].sort((a, b) => a - b);
  return {
    kbps,
    realKbps,
    psnr: Math.round((values.reduce((s, v) => s + v, 0) / Math.max(1, values.length)) * 10) / 10,
    psnrP10: Math.round((sorted[Math.floor(sorted.length * 0.1)] ?? 0) * 10) / 10,
    frames: scored.length,
    encP50: Math.round((enc[Math.floor(enc.length * 0.5)] ?? 0) * 10) / 10,
    encP90: Math.round((enc[Math.floor(enc.length * 0.9)] ?? 0) * 10) / 10,
  };
}

/** Bitrate (real kbps) at which PSNR reaches `target`, by linear interpolation. */
function bitsFor(points, target) {
  const ok = points.filter(Boolean).sort((a, b) => a.realKbps - b.realKbps);
  for (let i = 1; i < ok.length; i += 1) {
    const a = ok[i - 1];
    const b = ok[i];
    if (a.psnr < target && b.psnr >= target) return Math.round(a.realKbps + ((target - a.psnr) / (b.psnr - a.psnr)) * (b.realKbps - a.realKbps));
  }
  if (ok[0] && ok[0].psnr >= target) return `<${ok[0].realKbps}`;
  return ok.length ? `>${ok.at(-1).realKbps}` : null;
}

async function capabilities(codec) {
  const out = {};
  const video = { contentType: codec.mc, width: W, height: H, bitrate: 400_000, framerate: FPS };
  try {
    const d = await navigator.mediaCapabilities.decodingInfo({ type: "webrtc", video: { ...video, contentType: codec.mc.replace(/^video\/(webm|mp4); codecs="([^"]+)".*/, (_, c, n) => `video/${n.startsWith("avc") ? "H264" : n.startsWith("av01") ? "AV1" : n.startsWith("vp09") ? "VP9" : "VP8"}`) } });
    out.decode = `${d.supported ? "yes" : "no"}${d.smooth ? " smooth" : ""}${d.powerEfficient ? " hw" : ""}`;
  } catch (e) {
    out.decode = `? ${String(e).slice(0, 40)}`;
  }
  try {
    const e = await navigator.mediaCapabilities.encodingInfo({ type: "webrtc", video: { ...video, contentType: codec.mc.replace(/^video\/(webm|mp4); codecs="([^"]+)".*/, (_, c, n) => `video/${n.startsWith("avc") ? "H264" : n.startsWith("av01") ? "AV1" : n.startsWith("vp09") ? "VP9" : "VP8"}`) } });
    out.encode = `${e.supported ? "yes" : "no"}${e.smooth ? " smooth" : ""}${e.powerEfficient ? " hw" : ""}`;
  } catch (e) {
    out.encode = `? ${String(e).slice(0, 40)}`;
  }
  const base = { codec: codec.wc, width: W, height: H, bitrate: 400_000, framerate: FPS };
  if (codec.wc.startsWith("avc1")) base.avc = { format: "annexb" };
  for (const hw of ["prefer-hardware", "prefer-software"]) {
    const s = await VideoEncoder.isConfigSupported({ ...base, hardwareAcceleration: hw }).catch(() => ({ supported: false }));
    out[hw === "prefer-hardware" ? "wcHwEnc" : "wcSwEnc"] = s.supported;
  }
  return out;
}

export async function codecbits() {
  status("Codec bits bench: tap Start, keep the camera on a normal scene.");
  const button = document.createElement("button");
  button.textContent = "Start";
  button.style.cssText = "font-size:20px;padding:10px 20px";
  document.body.append(button);
  await new Promise((r) => (P.get("auto") === "1" ? r() : button.addEventListener("click", r, { once: true })));
  button.remove();
  status("Capturing 2 s of camera…");
  const clip = await captureClip();
  const refs = clip.map((b) => luma(b));
  // Clip stats: a dark, flat or still clip makes every codec look the same.
  const meanOf = (y) => y.reduce((x, v) => x + v, 0) / y.length;
  const clipMeanY = Math.round(meanOf(refs[0]));
  const clipSdY = Math.round(Math.sqrt(refs[0].reduce((x, v) => x + (v - clipMeanY) ** 2, 0) / refs[0].length));
  const clipMotion = Math.round(meanOf(refs.at(-1).map((v, i) => Math.abs(v - refs[0][i]))) * 10) / 10;
  const clipStats = { clipMeanY, clipSdY, clipMotion };
  if (clipMeanY < 30 || clipSdY < 12) {
    status(`Camera clip too dark or flat (mean ${clipMeanY}, sd ${clipSdY}). Point the camera at a normal lit scene and reload.`);
    rec({ k: "event", what: "clip-rejected", ...clipStats });
    await upload(true);
    return;
  }
  const results = [];
  for (const codec of CODECS) {
    const caps = await capabilities(codec);
    const points = [];
    for (const kbps of RATES) {
      status(`${codec.name} at ${kbps} kbps…`);
      points.push(await run(codec, kbps, clip, refs));
    }
    const ok = points.filter(Boolean);
    const summary = {
      kind: "codecbits",
      id: `bits-${codec.name}`,
      codec: codec.name,
      ...clipStats,
      ...caps,
      supported: ok.length > 0,
      ...Object.fromEntries(TARGETS.map((t) => [`kbpsAt${t}dB`, ok.length ? bitsFor(ok, t) : null])),
      encP90At300: ok.find((p) => p.kbps === 300)?.encP90 ?? null,
      curve: ok.map((p) => `${p.realKbps}k:${p.psnr}dB/${p.encP90}ms`).join(" "),
      ua: navigator.userAgent,
    };
    results.push(summary);
    rec({ k: "codecbits", ...summary });
    await fetch("./queue/result", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ device, room: "bits", summary }) });
  }
  await upload(true);
  status(`Done. ${results.map((r) => `${r.codec}: 36 dB at ${r.kbpsAt36dB ?? "-"} kbps`).join("; ")}`);
}
