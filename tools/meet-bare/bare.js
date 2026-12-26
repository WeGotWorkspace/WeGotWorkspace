// Bare Meet lab page (#2959, #2961). Dev only: no app code, no framework.
//
// Roles (?role=…):
// - sender: the phone. Camera + mic over plain RTP to every bot, and in the
//   frames variants the camera also through VideoEncoder → DataChannel to the
//   first `fp` bots (their RTP video is set inactive, as in the app).
// - bots: one page holds `n` receiving peers (bot1…botN).
// - bench: encode time per rung and codec, no peers.
// Every 250 ms the sender logs track state, frames delivered, encoder in/out
// and encode time; logs go to the lab server (POST /log) every 5 s.
//
// Settings copied from src/lib/rtc (not imported): frames-tuning.ts relay
// rungs 960x540 @ 1.2 Mbps, 640x360 @ 500 kbps, 320x180 @ 150 kbps; 30 fps;
// VP9 then VP8; L1T3; 16 KiB pieces; deltas on an unordered channel (id 2),
// keys on an ordered one (id 3). Camera: meet-media-constraints.ts.
// The app has no fixed keyframe interval (keys come on request); the lab asks
// one every `key` ms (default 2000) to stand in for receiver asks.

const P = new URLSearchParams(location.search);
const role = P.get("role") ?? "menu";
const room = P.get("room") ?? "lab";
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const run = P.get("run") ?? `${role}-${P.get("tag") ?? "x"}-${stamp}`;
const iceServers = P.get("stun") === "0" ? [] : [{ urls: "stun:stun.nextcloud.com:443" }];

const RUNGS = {
  r960: { label: "r960", width: 960, height: 540, bitrate: 1_200_000 },
  r640: { label: "r640", width: 640, height: 360, bitrate: 500_000 },
  r320: { label: "r320", width: 320, height: 180, bitrate: 150_000 },
};
const VARIANTS = {
  1: { name: "rtp-only", frames: [] },
  2: { name: "rtp+frames-960", frames: ["r960"] },
  3: { name: "rtp+frames-320@150k", frames: ["r320"] },
  4: { name: "rtp+frames-960+clone+send-budget", frames: ["r960"], clone: true, churn: true },
  5: {
    name: "4+small-rung+applyConstraints",
    frames: ["r960", "r320"],
    clone: true,
    churn: true,
    constraints: true,
  },
};
/**
 * Bench encoder configs (?cfgs=). "ours" is exactly what frames-encoder.ts
 * asks for: VP9 "vp09.00.10.08", L1T3 where supported, latencyMode
 * "realtime", no hardwareAcceleration (= "no-preference").
 */
const CONFIGS = {
  ours: { codec: "vp9", override: {} },
  "vp9-quality": { codec: "vp9", override: { latencyMode: "quality" } },
  "vp9-hw": { codec: "vp9", override: { hardwareAcceleration: "prefer-hardware" } },
  "vp9-sw": { codec: "vp9", override: { hardwareAcceleration: "prefer-software" } },
  "vp8-rt": { codec: "vp8", override: {} },
  "vp8-hw": { codec: "vp8", override: { hardwareAcceleration: "prefer-hardware" } },
  "vp8-sw": { codec: "vp8", override: { hardwareAcceleration: "prefer-software" } },
  "vp8-quality": { codec: "vp8", override: { latencyMode: "quality" } },
  "h264-hw": {
    codec: "vp9",
    override: { codec: "avc1.42E01F", avc: { format: "annexb" }, hardwareAcceleration: "prefer-hardware" },
  },
  "h264-any": { codec: "vp9", override: { codec: "avc1.42E01F", avc: { format: "annexb" } } },
};
const PIECE_BYTES = 16 * 1024;
const HEADER = 8;
// Camera ask: the app's 1280x720 unless ?cam=WxH.
const camSize = (P.get("cam") ?? "1280x720").split("x").map(Number);
const GATE_MS = (1000 / 30) * 0.4;

const statusEl = document.getElementById("status");
const outEl = document.getElementById("out");
const controls = document.getElementById("controls");
const preview = document.getElementById("preview");

// ---- log -------------------------------------------------------------------

const lines = [];
let uploaded = 0;
let uploading = null;
function rec(line) {
  lines.push({ t: Math.round(performance.now()), wall: Date.now(), ...line });
}
async function upload(final = false) {
  while (uploading) await uploading;
  uploading = sendBatch(final);
  try {
    await uploading;
  } finally {
    uploading = null;
  }
}
async function sendBatch(final) {
  const batch = lines.slice(uploaded);
  if (batch.length === 0 && !final) return;
  const body = JSON.stringify({ run, role, ua: navigator.userAgent, final, lines: batch });
  try {
    const res = await fetch("./log", { method: "POST", headers: { "content-type": "application/json" }, body });
    if (res.ok) uploaded += batch.length;
  } catch {
    // Next round.
  }
}
setInterval(() => void upload(), 5000);
addEventListener("pagehide", () => {
  rec({ k: "event", what: "pagehide" });
  navigator.sendBeacon?.(
    "./log",
    new Blob([JSON.stringify({ run, role, ua: navigator.userAgent, final: true, lines: lines.slice(uploaded) })], {
      type: "application/json",
    }),
  );
});
document.addEventListener("visibilitychange", () => rec({ k: "event", what: "visibility", state: document.visibilityState }));
function status(text) {
  statusEl.textContent = text;
}
function show(text) {
  outEl.textContent = text;
}

// Page errors go to the log, so a cell that stops reporting says why.
addEventListener("error", (e) => rec({ k: "event", what: "page-error", msg: String(e.message), at: `${e.filename}:${e.lineno}` }));
addEventListener("unhandledrejection", (e) => rec({ k: "event", what: "page-error", msg: String(e.reason?.stack ?? e.reason).slice(0, 400) }));

// ---- signaling ---------------------------------------------------------------

function signaling(ids, onMessage) {
  const source = new EventSource(`./sig?room=${encodeURIComponent(room)}&id=${ids.join(",")}`);
  source.onmessage = (event) => onMessage(JSON.parse(event.data));
  source.onerror = () => rec({ k: "event", what: "signaling-error" });
  return (from, to, data) =>
    fetch("./sig", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ room, from, to, data }),
    }).catch(() => {});
}

// ---- shared helpers ------------------------------------------------------------

function trackState(track) {
  return track ? [track.readyState, track.muted, track.enabled] : null;
}
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}
function button(label, onClick) {
  const el = document.createElement("button");
  el.textContent = label;
  el.onclick = onClick;
  controls.append(el);
  return el;
}

function cameraConstraints() {
  return {
    audio: P.get("audio") === "0" ? false : { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: { width: { ideal: camSize[0] }, height: { ideal: camSize[1] }, facingMode: "user" },
  };
}

/** Counts frames the preview presents (requestVideoFrameCallback) and its mean luma. */
function previewWatch(video) {
  const state = { presented: 0, luma: null };
  if ("requestVideoFrameCallback" in HTMLVideoElement.prototype) {
    const tick = () => {
      state.presented += 1;
      video.requestVideoFrameCallback(tick);
    };
    video.requestVideoFrameCallback(tick);
  }
  const canvas = document.createElement("canvas");
  canvas.width = 32;
  canvas.height = 18;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  setInterval(() => {
    try {
      if (video.readyState < 2) return;
      ctx.drawImage(video, 0, 0, 32, 18);
      const data = ctx.getImageData(0, 0, 32, 18).data;
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      state.luma = Math.round(sum / (data.length / 4));
    } catch {
      state.luma = null;
    }
  }, 1000);
  return state;
}

/** The encoder worker plus the capture path the app would pick. */
async function startWorker() {
  const worker = new Worker("./encoder-worker.js");
  const caps = await new Promise((resolve) => {
    worker.addEventListener("message", function first(message) {
      if (message.data.type !== "caps") return;
      worker.removeEventListener("message", first);
      resolve(message.data);
    });
  });
  return { worker, caps };
}

/**
 * Feed `track` into the worker. Path as the app picks it (frames-capture.ts):
 * processor-main where the page has MediaStreamTrackProcessor (Chrome), else
 * processor-worker with a clone (Safari). `clone` forces a clone on Chrome too.
 */
function attachCapture(worker, caps, track, clone, startMessage, want = "auto") {
  const mainProcessor = typeof globalThis.MediaStreamTrackProcessor === "function";
  // `want` forces a path: "worker" (track clone read in the worker) or "main".
  if ((want === "worker" && !caps.workerProcessor) || (want === "main" && !mainProcessor)) {
    return { path: `unsupported:${want}`, copy: null, stop() {} };
  }
  if ((want === "worker" || !mainProcessor) && caps.workerProcessor) {
    const copy = track.clone();
    worker.postMessage({ ...startMessage, track: copy }, [copy]);
    return { path: "processor-worker", copy: null, stop() {} };
  }
  worker.postMessage(startMessage);
  if (!mainProcessor) {
    rec({ k: "event", what: "no-processor" });
    return { path: "none", copy: null, stop() {} };
  }
  const source = clone ? track.clone() : track;
  const reader = new MediaStreamTrackProcessor({ track: source }).readable.getReader();
  let stopped = false;
  void (async () => {
    for (;;) {
      let result;
      try {
        result = await reader.read();
      } catch (error) {
        rec({ k: "event", what: "reader-error", message: String(error) });
        return;
      }
      if (result.done || stopped) {
        result.value?.close();
        if (!stopped) rec({ k: "event", what: "reader-done", track: trackState(source) });
        return;
      }
      worker.postMessage({ type: "frame", frame: result.value }, [result.value]);
    }
  })();
  return {
    path: clone ? "processor-main-clone" : "processor-main",
    copy: clone ? source : null,
    stop() {
      stopped = true;
      reader.cancel().catch(() => {});
      if (clone) source.stop();
    },
  };
}

// ---- sender --------------------------------------------------------------------

async function sender() {
  status("Tap Start. Keep this page in front, screen on, until it says Done.");
  await new Promise((resolve) => (P.get("auto") === "1" ? resolve() : button("Start", resolve)));
  controls.textContent = "";
  try {
    await navigator.wakeLock?.request("screen");
  } catch {
    // Not fatal.
  }
  const fp = Number(P.get("fp") ?? 3);
  const n = Number(P.get("n") ?? 9);
  const secs = Number(P.get("secs") ?? 300);
  const keyEveryMs = Number(P.get("key") ?? 2000);
  const codec = P.get("codec") ?? "vp9";
  const order = (P.get("variants") ?? "1,2,3,4,5").split(",").map(Number).filter((v) => VARIANTS[v]);
  const rtpHeight = Number(P.get("rtpHeight") ?? 360);

  const stream = await navigator.mediaDevices.getUserMedia(cameraConstraints());
  const cam = stream.getVideoTracks()[0];
  const settings = cam.getSettings();
  rec({ k: "start", n, fp, secs, keyEveryMs, codec, order, rtpHeight, settings, label: cam.label });
  for (const name of ["mute", "unmute", "ended"]) {
    cam.addEventListener(name, () => rec({ k: "event", what: `camera-${name}`, track: trackState(cam) }));
  }
  preview.srcObject = stream;
  await preview.play().catch(() => {});
  const watch = previewWatch(preview);
  const scaleDown = Math.max(1, (settings.height ?? 720) / rtpHeight);

  // Peers
  const peers = new Map();
  const send = signaling(["sender"], async (message) => {
    if (message.type === "hello") for (const id of message.peers) maybeDial(id);
    if (message.type === "join") for (const id of message.ids) maybeDial(id, true);
    if (message.type === "msg") {
      const peer = peers.get(message.from);
      if (!peer) return;
      const data = message.data;
      try {
        if (data.sdp) {
          await peer.pc.setRemoteDescription(data.sdp);
          // Candidates that overtook the answer (tunnel reordering) go in now.
          for (const cand of (peer.pendingCands ?? []).splice(0)) await peer.pc.addIceCandidate(cand).catch(() => {});
        }
        if (data.cand) {
          if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(data.cand);
          else (peer.pendingCands ??= []).push(data.cand);
        }
      } catch (error) {
        rec({ k: "event", what: "signal-error", peer: message.from, message: String(error) });
      }
    }
  });
  function maybeDial(id, rejoin = false) {
    if (!id.startsWith("bot")) return;
    if (peers.has(id)) {
      if (!rejoin) return;
      peers.get(id).pc.close();
      peers.delete(id);
    }
    const index = Number(id.slice(3));
    if (!(index >= 1 && index <= n)) return;
    void dial(id, index);
  }
  async function dial(id, index) {
    const pc = new RTCPeerConnection({ iceServers });
    const video = pc.addTransceiver(cam, { direction: "sendonly", streams: [stream] }).sender;
    for (const track of stream.getAudioTracks()) pc.addTransceiver(track, { direction: "sendonly", streams: [stream] });
    const delta = pc.createDataChannel("vdelta", { negotiated: true, id: 2, ordered: false, maxRetransmits: 0 });
    const key = pc.createDataChannel("vkey", { negotiated: true, id: 3, ordered: true });
    const peer = { id, index, pc, video, delta, key, frames: index <= fp, lastEncoded: 0, sentFrames: 0, skipped: 0 };
    peers.set(id, peer);
    pc.onicecandidate = (event) => event.candidate && send("sender", id, { cand: event.candidate.toJSON() });
    pc.onconnectionstatechange = () => rec({ k: "event", what: "pc", peer: id, state: pc.connectionState });
    await pc.setLocalDescription();
    send("sender", id, { sdp: pc.localDescription });
    await sleep(0);
    void setRtp(peer, { active: true });
  }
  async function setRtp(peer, change) {
    try {
      const params = peer.video.getParameters();
      if (!params.encodings?.length) params.encodings = [{}];
      Object.assign(params.encodings[0], { scaleResolutionDownBy: scaleDown, maxBitrate: 500_000 }, change);
      await peer.video.setParameters(params);
    } catch (error) {
      rec({ k: "event", what: "setParameters-error", peer: peer.id, message: String(error) });
    }
  }

  // Frames out
  let frameId = 0;
  function sendChunk(message) {
    const id = frameId++ >>> 0;
    const bytes = new Uint8Array(message.buf);
    const room = PIECE_BYTES - HEADER;
    const count = Math.ceil(bytes.length / room);
    if (count > 64) return;
    const pieces = [];
    for (let i = 0; i < count; i += 1) {
      const piece = new Uint8Array(HEADER + Math.min(room, bytes.length - i * room));
      const view = new DataView(piece.buffer);
      view.setUint32(0, id);
      piece[4] = i;
      piece[5] = count;
      piece[6] = message.rung === "r960" ? 0 : message.rung === "r640" ? 1 : 2;
      piece[7] = message.key ? 1 : 0;
      piece.set(bytes.subarray(i * room, (i + 1) * room), HEADER);
      pieces.push(piece);
    }
    for (const peer of peers.values()) {
      if (!peer.frames) continue;
      const channel = message.key ? peer.key : peer.delta;
      if (channel.readyState !== "open" || channel.bufferedAmount > 1_000_000) {
        peer.skipped += 1;
        continue;
      }
      for (const piece of pieces) channel.send(piece);
      peer.sentFrames += 1;
    }
  }

  // Sampling
  let current = null;
  let workerStats = null;
  let rtp = { fps: null, qlr: {}, impl: null };
  let lastPresented = 0;
  const tally = new Map();
  setInterval(() => {
    if (!current) return;
    const presented = watch.presented - lastPresented;
    lastPresented = watch.presented;
    const w = workerStats;
    workerStats = null;
    const row = {
      k: "s",
      v: current.id,
      cam: trackState(cam),
      copy: current.capture?.copy ? trackState(current.capture.copy) : (w?.track ?? null),
      shown: presented,
      lumaPreview: watch.luma,
      fin: w?.framesIn ?? null,
      lumaFrames: w?.luma ?? null,
      enc: w?.rungs.map((r) => [r.rung, r.in, r.out, r.p50, r.p90, r.drop, r.queue, r.state]) ?? null,
      rtpFps: rtp.fps,
      qlr: rtp.qlr,
      vis: document.visibilityState,
    };
    rec(row);
    const t = tally.get(current.id);
    t.samples += 1;
    if (cam.muted) t.mutedSamples += 1;
    if (cam.readyState !== "live") t.endedSamples += 1;
    if (presented === 0) t.zeroShown += 1;
    if (watch.luma !== null && watch.luma < 16) t.darkSamples += 1;
    if (w) {
      if (w.framesIn === 0 && current.spec.frames.length) t.zeroIn += 1;
      for (const r of w.rungs) {
        if (r.in > 0 && r.out === 0) t.outStall += 1;
        t.times.push(...r.times);
      }
    }
    show(
      `${current.spec.name} (${current.id}/${order.length})  path ${current.capture?.path ?? "-"}\n` +
        `camera ${cam.readyState} muted=${cam.muted}  preview ${presented * 4} fps  luma ${watch.luma}\n` +
        `encoder ${w ? w.rungs.map((r) => `${r.rung} in ${r.in * 4}/s out ${r.out * 4}/s p90 ${r.p90} ms`).join(" | ") : "-"}\n` +
        `rtp encoded ${rtp.fps ?? "-"} fps  peers ${[...peers.values()].filter((p) => p.pc.connectionState === "connected").length}/${n}\n\n` +
        [...tally.entries()]
          .map(
            ([id, s]) =>
              `v${id} ${VARIANTS[id].name}: muted ${s.mutedSamples / 4}s, ended ${s.endedSamples / 4}s, no preview frames ${s.zeroShown / 4}s, dark ${s.darkSamples / 4}s, encoder in=0 ${s.zeroIn / 4}s, out stall ${s.outStall / 4}s, p90 ${percentile(s.times, 0.9)} ms`,
          )
          .join("\n"),
    );
  }, 250);
  setInterval(async () => {
    let encoded = 0;
    let fps = 0;
    const qlr = {};
    let impl = null;
    for (const peer of peers.values()) {
      if (peer.pc.connectionState !== "connected") continue;
      try {
        const report = await peer.video.getStats();
        for (const s of report.values()) {
          if (s.type !== "outbound-rtp" || s.kind !== "video") continue;
          const delta = (s.framesEncoded ?? 0) - peer.lastEncoded;
          peer.lastEncoded = s.framesEncoded ?? 0;
          encoded += delta;
          fps += s.framesPerSecond ?? 0;
          qlr[s.qualityLimitationReason ?? "?"] = (qlr[s.qualityLimitationReason ?? "?"] ?? 0) + 1;
          impl = s.encoderImplementation ?? impl;
        }
      } catch {
        // Closed.
      }
    }
    rtp = { fps: Math.round(fps), encodedPerSec: encoded / 2, qlr, impl };
    rec({ k: "rtp", v: current?.id ?? null, ...rtp, frames: [...peers.values()].map((p) => [p.id, p.sentFrames, p.skipped]) });
    for (const peer of peers.values()) {
      peer.sentFrames = 0;
      peer.skipped = 0;
    }
  }, 2000);

  status(`Waiting for ${n} peers…`);
  const waitUntil = performance.now() + 30_000;
  while ([...peers.values()].filter((p) => p.pc.connectionState === "connected").length < n && performance.now() < waitUntil) {
    await sleep(500);
  }
  rec({ k: "event", what: "peers", connected: [...peers.values()].filter((p) => p.pc.connectionState === "connected").length });

  const { worker, caps } = await startWorker();
  rec({ k: "caps", ...caps, mainProcessor: typeof globalThis.MediaStreamTrackProcessor === "function" });
  worker.onmessage = (message) => {
    const data = message.data;
    if (data.type === "stats") workerStats = data;
    else if (data.type === "chunk") sendChunk(data);
    else if (data.type === "event") rec({ k: "event", ...data });
  };

  for (const [position, id] of order.entries()) {
    const spec = VARIANTS[id];
    tally.set(id, { samples: 0, mutedSamples: 0, endedSamples: 0, zeroShown: 0, darkSamples: 0, zeroIn: 0, outStall: 0, times: [] });
    status(`Running ${position + 1}/${order.length}: ${spec.name}. Keep the page in front.`);
    rec({ k: "variant", v: id, name: spec.name });
    for (const peer of peers.values()) await setRtp(peer, { active: !(spec.frames.length && peer.frames) });
    current = { id, spec, capture: null };
    if (spec.frames.length) {
      current.capture = attachCapture(worker, caps, cam, spec.clone === true, {
        type: "start",
        codec,
        send: true,
        keyEveryMs,
        rungs: spec.frames.map((name) => RUNGS[name]),
      });
      rec({ k: "event", what: "capture", path: current.capture.path });
    }
    const timers = [];
    if (spec.churn) {
      // Send budget (#2936/#2944): viewers switch off and on, rungs step down and up.
      let step = 0;
      timers.push(
        setInterval(() => {
          const rtpPeers = [...peers.values()].filter((p) => !p.frames);
          if (rtpPeers.length === 0) return;
          const peer = rtpPeers[step % rtpPeers.length];
          // Rotate the mode per round, so every viewer gets off, scaled and on in turn.
          const mode = (step + Math.floor(step / rtpPeers.length)) % 3;
          step += 1;
          const change =
            mode === 0
              ? { active: false }
              : mode === 1
                ? { active: true, scaleResolutionDownBy: scaleDown * 2, maxBitrate: 120_000 }
                : { active: true };
          rec({ k: "event", what: "churn", peer: peer.id, change });
          void setRtp(peer, change);
        }, 3000),
      );
    }
    if (spec.constraints) {
      let flip = false;
      timers.push(
        setInterval(() => {
          flip = !flip;
          const frameRate = flip ? 24 : 30;
          cam
            .applyConstraints({ width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: frameRate } })
            .then(() => rec({ k: "event", what: "applyConstraints", frameRate, settings: cam.getSettings() }))
            .catch((error) => rec({ k: "event", what: "applyConstraints-error", message: String(error) }));
        }, 20_000),
      );
    }
    await sleep(secs * 1000);
    for (const timer of timers) clearInterval(timer);
    worker.postMessage({ type: "stop" });
    current.capture?.stop();
    await upload();
    await sleep(3000);
  }
  current = null;
  rec({ k: "done", tally: Object.fromEntries([...tally].map(([id, s]) => [id, { ...s, times: undefined, p50: percentile(s.times, 0.5), p90: percentile(s.times, 0.9) }])) });
  await upload(true);
  status("Done. Thank you — you can close this page.");
}

// ---- bots ----------------------------------------------------------------------

function bots() {
  const n = Number(P.get("n") ?? 9);
  // ?ids=bot3,bot4 picks the bot ids (head-to-head: relays run in their own pages).
  const ids = P.get("ids") ? P.get("ids").split(",") : Array.from({ length: n }, (_, i) => `bot${i + 1}`);
  // Head-to-head extras (all optional):
  // - ?leaf=1: every bot also takes frames from a relay bot on id `<id>r`.
  // - ?relayTo=bot5,bot6: this page's (single) bot forwards the frames it
  //   gets from the sender to these leaves, unchanged, as a relay does.
  // - ?hdr=16: frame pieces carry a send time (bytes 8–15) and the codec in
  //   byte 6's high nibble; bots then decode frames and log latency.
  // - ?stamp=1: RTP video from the sender carries a send time (stamp-worker.js).
  const leaf = P.get("leaf") === "1";
  const relayTo = (P.get("relayTo") ?? "").split(",").filter(Boolean);
  const relaySelf = relayTo.length ? `${ids[0]}x` : null;
  const hdr = Number(P.get("hdr") ?? HEADER);
  const stampWorker = P.get("stamp") === "1" && typeof RTCRtpScriptTransform === "function" ? new Worker("./stamp-worker.js") : null;
  const rtpLatency = new Map(); // peer id -> ms[] this second
  if (stampWorker) {
    stampWorker.onmessage = (event) => {
      for (const [id, list] of Object.entries(event.data.byPeer)) rtpLatency.set(id, [...(rtpLatency.get(id) ?? []), ...list]);
    };
  }
  const children = new Map(); // leaf signaling id -> { pc, delta, key, bytes }
  let forwardedBytes = 0;
  status(`${ids.length} bots in room ${room}${relayTo.length ? `, relaying to ${relayTo.join(",")}` : ""}`);
  const peers = new Map();
  const remote = document.getElementById("remote");
  // Video back to the phone (receive load, ?role=queue only): Chrome's fake
  // camera, sent on the phone's recvonly m-line once the phone asks for it.
  let backTrack = null;
  const backCamera = () =>
    (backTrack ??= navigator.mediaDevices
      .getUserMedia({ audio: false, video: { width: 960, height: 540, frameRate: 30 } })
      .then((s) => s.getVideoTracks()[0]));
  // Over a tunnel a candidate can overtake its offer and land on the old
  // connection. Keep the last few seconds of candidates per bot and add them
  // again to the connection a new offer makes.
  const recentCandidates = new Map();
  const sigIds = [...ids, ...(leaf ? ids.map((id) => `${id}r`) : []), ...(relaySelf ? [relaySelf] : [])];
  const send = signaling(sigIds, async (message) => {
    if (message.type !== "msg") return;
    if (relaySelf && message.to === relaySelf && message.data.adopt) {
      // The sender re-parents another relay's children to this relay.
      rec({ k: "event", what: "adopt", children: message.data.adopt });
      for (const child of message.data.adopt) void dialChild(`${child}r`);
      return;
    }
    if (relaySelf && message.to === relaySelf) {
      const child = children.get(message.from);
      if (!child) return;
      try {
        if (message.data.sdp) await child.pc.setRemoteDescription(message.data.sdp);
        if (message.data.cand) await child.pc.addIceCandidate(message.data.cand).catch(() => {});
      } catch (error) {
        rec({ k: "event", what: "relay-signal-error", child: message.from, message: String(error) });
      }
      return;
    }
    let peer = peers.get(message.to);
    const data = message.data;
    if (data.cand) {
      const now = Date.now();
      const list = (recentCandidates.get(message.to) ?? []).filter((c) => now - c.at < 5000);
      list.push({ cand: data.cand, at: now });
      recentCandidates.set(message.to, list);
    }
    if (data.back && peer?.back) {
      const { on, height = 360, maxBitrate = 500_000, fps = null } = data.back;
      try {
        await peer.back.sender.replaceTrack(on ? await backCamera() : null);
        const params = peer.back.sender.getParameters();
        if (!params.encodings?.length) params.encodings = [{}];
        Object.assign(params.encodings[0], { active: on, scaleResolutionDownBy: Math.max(1, 540 / height), maxBitrate });
        if (fps) params.encodings[0].maxFramerate = fps;
        else delete params.encodings[0].maxFramerate;
        await peer.back.sender.setParameters(params);
      } catch (error) {
        rec({ k: "event", what: "back-error", peer: message.to, message: String(error) });
      }
      return;
    }
    if (data.sdp?.type === "offer") {
      peer?.pc.close();
      peer = makePeer(message.to, message.from);
      peers.set(message.to, peer);
    }
    if (!peer) return;
    try {
      if (data.sdp) {
        await peer.pc.setRemoteDescription(data.sdp);
        if (data.sdp.type === "offer") {
          // A second video m-line is the phone asking to receive: answer it
          // sendonly, with no track until the phone turns it on.
          const videos = peer.pc.getTransceivers().filter((t) => t.receiver.track.kind === "video");
          if (videos.length > 1) {
            peer.back = videos[1];
            peer.back.direction = "sendonly";
          }
          await peer.pc.setLocalDescription();
          send(message.to, message.from, { sdp: peer.pc.localDescription });
          for (const { cand } of recentCandidates.get(message.to) ?? []) {
            await peer.pc.addIceCandidate(cand).catch(() => {});
          }
        }
      }
      if (data.cand) await peer.pc.addIceCandidate(data.cand).catch(() => {});
    } catch (error) {
      rec({ k: "event", what: "signal-error", peer: message.to, message: String(error) });
    }
  });
  function makePeer(id, remoteId) {
    const pc = new RTCPeerConnection({ iceServers });
    const peer = {
      id,
      pc,
      fromSender: remoteId === "sender",
      frames: 0,
      keys: 0,
      bytes: 0,
      partial: new Map(),
      lastDecoded: 0,
      video: null,
      // hdr=16 decoding
      assembling: new Map(),
      decoder: null,
      stamps: new Map(),
      decodedFrames: 0,
      latency: [],
      lastJbDelay: 0,
      lastJbCount: 0,
    };
    pc.onicecandidate = (event) => event.candidate && send(id, remoteId, { cand: event.candidate.toJSON() });
    pc.onconnectionstatechange = () => rec({ k: "event", what: "pc", peer: id, state: pc.connectionState });
    pc.ontrack = (event) => {
      if (event.track.kind !== "video") return;
      if (stampWorker && peer.fromSender) {
        event.receiver.transform = new RTCRtpScriptTransform(stampWorker, { side: "recv", id });
      }
      if (!peer.video) {
        peer.video = document.createElement("video");
        peer.video.muted = true;
        peer.video.playsInline = true;
        peer.video.autoplay = true;
        remote.append(peer.video);
      }
      peer.video.srcObject = event.streams[0] ?? new MediaStream([event.track]);
    };
    for (const [label, id2, ordered] of [["vdelta", 2, false], ["vkey", 3, true]]) {
      const channel = pc.createDataChannel(label, ordered ? { negotiated: true, id: id2, ordered } : { negotiated: true, id: id2, ordered, maxRetransmits: 0 });
      channel.binaryType = "arraybuffer";
      channel.onmessage = (event) => {
        const piece = new Uint8Array(event.data);
        if (relayTo.length && peer.fromSender) forward(piece, ordered);
        if (hdr === 16) takePiece(peer, piece);
        const frame = new DataView(piece.buffer).getUint32(0);
        const count = piece[5];
        peer.bytes += piece.length;
        const got = (peer.partial.get(frame) ?? 0) + 1;
        if (got >= count) {
          peer.partial.delete(frame);
          peer.frames += 1;
          if (piece[7]) peer.keys += 1;
        } else peer.partial.set(frame, got);
        if (peer.partial.size > 64) peer.partial.delete(peer.partial.keys().next().value);
      };
    }
    return peer;
  }
  // Relay: pass each piece on to every leaf, on the same kind of channel.
  function forward(piece, ordered) {
    for (const child of children.values()) {
      const channel = ordered ? child.key : child.delta;
      if (channel.readyState !== "open" || channel.bufferedAmount > 1_000_000) continue;
      channel.send(piece);
      forwardedBytes += piece.length;
    }
  }
  async function dialChild(leafId) {
    const pc = new RTCPeerConnection({ iceServers });
    const delta = pc.createDataChannel("vdelta", { negotiated: true, id: 2, ordered: false, maxRetransmits: 0 });
    const key = pc.createDataChannel("vkey", { negotiated: true, id: 3, ordered: true });
    children.set(leafId, { pc, delta, key });
    pc.onicecandidate = (event) => event.candidate && send(relaySelf, leafId, { cand: event.candidate.toJSON() });
    pc.onconnectionstatechange = () => rec({ k: "event", what: "relay-child", child: leafId, state: pc.connectionState });
    await pc.setLocalDescription();
    send(relaySelf, leafId, { sdp: pc.localDescription });
  }
  if (relaySelf) setTimeout(() => relayTo.forEach((child) => void dialChild(`${child}r`)), 1500);
  // hdr=16: assemble pieces into frames, decode, and keep send→decoded latency.
  const CODEC_NAMES = ["vp09.00.10.08", "vp8", "avc1.42E01F"];
  function takePiece(peer, piece) {
    const view = new DataView(piece.buffer, piece.byteOffset, piece.byteLength);
    const frameId = view.getUint32(0);
    const index = piece[4];
    const count = piece[5];
    let entry = peer.assembling.get(frameId);
    if (!entry) {
      entry = { parts: new Array(count), got: 0, key: piece[7] === 1, sent: view.getFloat64(8), codec: CODEC_NAMES[piece[6] >> 4] ?? "vp8" };
      peer.assembling.set(frameId, entry);
      if (peer.assembling.size > 32) peer.assembling.delete(peer.assembling.keys().next().value);
    }
    if (entry.parts[index]) return;
    entry.parts[index] = piece.subarray(16);
    entry.got += 1;
    if (entry.got < count) return;
    peer.assembling.delete(frameId);
    const size = entry.parts.reduce((sum, part) => sum + part.length, 0);
    const data = new Uint8Array(size);
    let at = 0;
    for (const part of entry.parts) {
      data.set(part, at);
      at += part.length;
    }
    if (!peer.decoder || peer.decoder.state === "closed") {
      if (!entry.key) return;
      peer.decoder = new VideoDecoder({
        output: (frame) => {
          const sent = peer.stamps.get(frame.timestamp);
          peer.stamps.delete(frame.timestamp);
          if (sent) peer.latency.push(Date.now() - sent);
          peer.decodedFrames += 1;
          frame.close();
        },
        error: (error) => {
          rec({ k: "event", what: "bot-decoder-error", peer: peer.id, message: String(error) });
          peer.decoder = null;
        },
      });
      peer.decoder.configure({ codec: entry.codec });
    }
    peer.stamps.set(frameId, entry.sent);
    if (peer.stamps.size > 64) peer.stamps.delete(peer.stamps.keys().next().value);
    try {
      peer.decoder.decode(new EncodedVideoChunk({ type: entry.key ? "key" : "delta", timestamp: frameId, data }));
    } catch (error) {
      rec({ k: "event", what: "bot-decode-error", peer: peer.id, message: String(error) });
      peer.decoder?.close();
      peer.decoder = null;
    }
  }
  const p = (list, q) => (list.length ? Math.round(percentile(list, q)) : null);
  setInterval(async () => {
    const rows = [];
    for (const peer of peers.values()) {
      let decoded = null;
      let size = null;
      let jbMs = null;
      let backFps = null;
      try {
        for (const s of (await peer.pc.getStats()).values()) {
          if (s.type === "inbound-rtp" && s.kind === "video") {
            decoded = (s.framesDecoded ?? 0) - peer.lastDecoded;
            peer.lastDecoded = s.framesDecoded ?? 0;
            size = s.frameHeight ?? null;
            const emitted = (s.jitterBufferEmittedCount ?? 0) - peer.lastJbCount;
            if (emitted > 0) jbMs = Math.round((((s.jitterBufferDelay ?? 0) - peer.lastJbDelay) * 1000) / emitted);
            peer.lastJbDelay = s.jitterBufferDelay ?? 0;
            peer.lastJbCount = s.jitterBufferEmittedCount ?? 0;
          }
          if (s.type === "outbound-rtp" && s.kind === "video" && peer.back && s.framesPerSecond != null) backFps = s.framesPerSecond;
        }
      } catch {
        // Closed.
      }
      const rtpLat = rtpLatency.get(peer.id) ?? [];
      rtpLatency.delete(peer.id);
      // 7 decoded frames, 8/9 frame latency p50/p90, 10/11 RTP latency p50/p90 (to the receiver,
      // before the jitter buffer), 12 jitter buffer ms, 13 relay forward kbps (page total)
      rows.push([
        peer.id, peer.pc.connectionState, decoded, size, peer.frames, peer.keys, peer.bytes,
        hdr === 16 ? peer.decodedFrames : null, p(peer.latency, 0.5), p(peer.latency, 0.9),
        p(rtpLat, 0.5), p(rtpLat, 0.9), jbMs, relayTo.length ? Math.round((forwardedBytes * 8) / 1000) : null,
        backFps, // 14: fps this bot sends back to the phone (its tile)
      ]);
      peer.decodedFrames = 0;
      peer.latency = [];
      peer.frames = 0;
      peer.keys = 0;
      peer.bytes = 0;
    }
    forwardedBytes = 0;
    rec({ k: "bots", rows });
    show(rows.map((r) => `${r[0]} ${r[1]} rtp ${r[2]} fps @${r[3]}p  frames ${r[4]} fps keys ${r[5]}`).join("\n"));
  }, 1000);
}

// ---- bench ---------------------------------------------------------------------

async function bench() {
  status("Tap Start. Keep this page in front until it says Done.");
  await new Promise((resolve) => (P.get("auto") === "1" ? resolve() : button("Start", resolve)));
  controls.textContent = "";
  try {
    await navigator.wakeLock?.request("screen");
  } catch {
    // Not fatal.
  }
  const secs = Number(P.get("secs") ?? 20);
  // ?cfgs= runs config presets instead of plain codecs.
  const codecs = P.get("cfgs")
    ? P.get("cfgs").split(",").filter((c) => CONFIGS[c])
    : (P.get("codecs") ?? "vp9,vp8").split(",");
  const rungs = (P.get("rungs") ?? "r960,r640,r320").split(",").filter((r) => RUNGS[r]);
  // camera: the real path. cpu-full: CPU frames at the camera's size (no
  // camera readback, same scaling). cpu-target: CPU frames already at the
  // rung's size (the encode alone).
  const sources = (P.get("srcs") ?? "camera").split(",");
  const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: cameraConstraints().video });
  const cam = stream.getVideoTracks()[0];
  preview.srcObject = stream;
  await preview.play().catch(() => {});
  rec({ k: "start", settings: cam.getSettings(), label: cam.label, secs, codecs, rungs });
  const { worker, caps } = await startWorker();
  rec({ k: "caps", ...caps, mainProcessor: typeof globalThis.MediaStreamTrackProcessor === "function" });
  const results = [];
  const camSettings = cam.getSettings();
  for (const source of sources) {
  for (const codec of codecs) {
    for (const name of rungs) {
      status(`Measuring ${source} ${codec} ${name}…`);
      const times = [];
      let windowsOver = 0;
      let windows = 0;
      let inFrames = 0;
      let outFrames = 0;
      let drops = 0;
      let sm = null;
      let size = null;
      let measuring = false;
      worker.onmessage = (message) => {
        const data = message.data;
        if (data.type === "event") rec({ k: "event", codec, rung: name, ...data });
        if (data.type === "event" && data.what === "configured") configured = data;
        if (data.type === "event" && data.what === "unsupported") configured = { unsupported: true };
        if (data.type !== "stats" || !measuring) return;
        const r = data.rungs[0];
        if (!r) return;
        times.push(...r.times);
        inFrames += r.in;
        outFrames += r.out;
        drops += r.drop;
        sm = r.sm;
        size = r.w ? `${r.w}x${r.h}` : size;
        if (r.p90 !== null) {
          windows += 1;
          if (r.p90 > GATE_MS) windowsOver += 1;
        }
        rec({ k: "b", source, codec, rung: name, in: r.in, out: r.out, p50: r.p50, p90: r.p90, drop: r.drop, q: r.queue });
      };
      const preset = CONFIGS[codec];
      const start = preset
        ? { type: "start", codec: preset.codec, override: preset.override, send: false, keyEveryMs: 2000, rungs: [RUNGS[name]] }
        : { type: "start", codec, send: false, keyEveryMs: 2000, rungs: [RUNGS[name]] };
      let configured = null;
      let capture;
      if (source === "camera") capture = attachCapture(worker, caps, cam, false, start);
      else {
        const full = { width: camSettings.width ?? 1280, height: camSettings.height ?? 720 };
        const fitted = (() => {
          const scale = Math.min(1, RUNGS[name].width / full.width, RUNGS[name].height / full.height);
          return { width: Math.round((full.width * scale) / 2) * 2, height: Math.round((full.height * scale) / 2) * 2 };
        })();
        const size = source === "cpu-full" ? full : fitted;
        worker.postMessage({ ...start, synthetic: { ...size, fps: 30 } });
        capture = { path: `${source} ${size.width}x${size.height}`, stop() {} };
      }
      await sleep(3000);
      measuring = true;
      await sleep(secs * 1000);
      measuring = false;
      worker.postMessage({ type: "stop" });
      capture.stop();
      const row = {
        source,
        codec,
        rung: name,
        size,
        sm,
        path: capture.path,
        n: times.length,
        p50: percentile(times, 0.5),
        p90: percentile(times, 0.9),
        max: times.length ? Math.max(...times) : null,
        inFps: Math.round(inFrames / secs),
        outFps: Math.round(outFrames / secs),
        drops,
        overGateShare: windows ? Math.round((windowsOver / windows) * 100) / 100 : null,
        config: configured,
      };
      results.push(row);
      rec({ k: "bench", ...row });
      show(results.map((r) => `${r.source} ${r.codec} ${r.rung} ${r.size} ${r.sm ?? "no layers"}: p50 ${r.p50} p90 ${r.p90} max ${r.max} ms, out ${r.outFps} fps, over gate ${r.overGateShare}`).join("\n"));
      await upload();
      await sleep(1000);
    }
  }
  }
  rec({ k: "done" });
  await upload(true);
  status("Done. You can close this page.");
}

// ---- start ---------------------------------------------------------------------

export {
  P,
  room,
  run,
  iceServers,
  RUNGS,
  CONFIGS,
  PIECE_BYTES,
  HEADER,
  GATE_MS,
  preview,
  controls,
  rec,
  upload,
  status,
  show,
  signaling,
  trackState,
  sleep,
  percentile,
  button,
  cameraConstraints,
  previewWatch,
  startWorker,
  attachCapture,
};

if (role === "queue") void import("./queue.js");
else if (role === "screen") void import("./screen.js");
else if (role === "codecbits") void import("./codecbits.js").then((m) => m.codecbits()).catch((error) => { rec({ k: "event", what: "fatal", message: String(error) }); status(`Error: ${error}`); void upload(true); });
else if (role === "sender") void sender().catch((error) => { rec({ k: "event", what: "fatal", message: String(error) }); status(`Error: ${error}`); void upload(true); });
else if (role === "bots") bots();
else if (role === "bench") void bench().catch((error) => { rec({ k: "event", what: "fatal", message: String(error) }); status(`Error: ${error}`); void upload(true); });
else status("Pick a role: ?role=queue, ?role=sender, ?role=bots or ?role=bench");
