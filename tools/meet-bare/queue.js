// Bare Meet lab, experiment queue (?role=queue&device=…&room=…). Dev only.
//
// The phone opens the page once. It keeps the camera and the peers to the
// bots open, asks the lab server for the next experiment (GET ./queue/next),
// runs it, posts a summary (POST ./queue/result) and asks again. The queue is
// a JSON file on the server, so experiments can be added or reordered while
// the phone runs.
//
// Experiment fields (all optional except id):
//   id, secs (45), warm (4, seconds left out of the summary)
//   kind: "call" (default) or "bench" (no peers, encoder only)
//   peers: bots that get media (0–9, default 9 for call, 0 for bench)
//   frames: { to: n relays (first n peers), cfg: preset (CONFIGS), rungs: ["r960"] }
//   bench: { cfg, rung } (shorthand for kind "bench")
//   rtp: { height, maxBitrate } for every RTP peer (default 360 / 500k)
//   rtpSplit: [{ count, height, maxBitrate }, …] in peer order (overrides rtp)
//   clone: true (encoder reads a track clone), path: "auto" | "main" | "worker"
//   churn: true (send-budget setParameters churn), constraints: true (applyConstraints)
//   cycleClone: [minMs, maxMs] stop the encoder's camera clone and start a
//     fresh one at random intervals, as the app does on Safari each time the
//     relay tree ends or the encoder restarts (needs lab version 2)
//   recv: { count, height, maxBitrate } bots that send their camera back, shown
//     as tiles (receive load, as in a call); off when absent
import {
  P,
  room,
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
} from "./bare.js";

const device = (P.get("device") ?? "unknown").replace(/[^a-zA-Z0-9._-]/g, "_");
// Bots dialled at start (?max=…, default 9; the ceiling runs use 20).
const MAX_PEERS = Math.min(24, Math.max(1, Number(P.get("max") ?? 9)));
// Head-to-head options: ?hdr=16 stamps frame pieces with the send time (lab
// server clock) and the codec; ?stamp=1 stamps RTP video (stamp-worker.js).
const HDR = P.get("hdr") === "16" ? 16 : HEADER;
let clockOffset = 0; // lab server clock minus this device's clock, ms
{
  let best = Infinity;
  for (let i = 0; i < 7; i += 1) {
    try {
      const t0 = Date.now();
      const server = Number(await (await fetch("./time", { cache: "no-store" })).text());
      const t1 = Date.now();
      if (t1 - t0 < best) {
        best = t1 - t0;
        clockOffset = Math.round(server - (t0 + t1) / 2);
      }
    } catch {
      // Older server.
    }
  }
}
const stampWorker = P.get("stamp") === "1" && typeof RTCRtpScriptTransform === "function" ? new Worker("./stamp-worker.js") : null;
// Page frame rate: requestAnimationFrame callbacks per second.
let rafCount = 0;
const rafTick = () => {
  rafCount += 1;
  requestAnimationFrame(rafTick);
};
requestAnimationFrame(rafTick);
/** Sent with every queue request: the server holds back items a page cannot run. */
const LAB_VERSION = 2;

/** Longest run of whole seconds in which one tile showed no frame. */
function longestZeroRun(perSecond) {
  let longest = 0;
  const width = Math.max(0, ...perSecond.map((row) => row.length));
  for (let tile = 0; tile < width; tile += 1) {
    let run = 0;
    for (const row of perSecond) {
      run = row[tile] === 0 ? run + 1 : 0;
      longest = Math.max(longest, run);
    }
  }
  return longest;
}
const median = (values) => percentile(values.filter((v) => typeof v === "number"), 0.5);
const round = (n, digits = 1) => (typeof n === "number" ? Math.round(n * 10 ** digits) / 10 ** digits : n);

status("Tap Start. Then leave this page in front with the screen on.");
await new Promise((resolve) => (P.get("auto") === "1" ? resolve() : button("Start", resolve)));
controls.textContent = "";
let wakeLock = null;
async function keepAwake() {
  try {
    wakeLock = await navigator.wakeLock?.request("screen");
  } catch {
    wakeLock = null;
  }
}
await keepAwake();
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && !wakeLock) void keepAwake();
});

// ---- camera ------------------------------------------------------------------

let stream = null;
let cam = null;
const cameraEvents = [];
async function openCamera() {
  stream = await navigator.mediaDevices.getUserMedia(cameraConstraints());
  cam = stream.getVideoTracks()[0];
  for (const name of ["mute", "unmute", "ended"]) {
    const track = cam;
    track.addEventListener(name, () => {
      cameraEvents.push({ what: `camera-${name}`, wall: Date.now() });
      rec({ k: "event", what: `camera-${name}`, track: trackState(track) });
    });
  }
  preview.srcObject = stream;
  await preview.play().catch(() => {});
  rec({ k: "start", device, settings: cam.getSettings(), label: cam.label });
}
await openCamera();
const watch = previewWatch(preview);
const { worker, caps } = await startWorker();
rec({ k: "caps", ...caps, mainProcessor: typeof globalThis.MediaStreamTrackProcessor === "function" });

// ---- peers -------------------------------------------------------------------

const peers = new Map();
// RTP codec for the next dials (matrix cells set it per cell; null = browser default).
let rtpCodec = null;
// Codec this phone asks to RECEIVE in (set on the back transceiver; null = default).
let recvCodec = null;
// Codec names: vp8, vp9, av1, h264 (any), h264-cb (constrained baseline 42e0..), h264-ch (constrained high 640c..).
function codecPrefs(all, name) {
  const [base, profile] = name.split("-");
  let want = all.filter((c) => c.mimeType.toLowerCase() === `video/${base}`);
  if (base === "h264" && profile) {
    const prefix = profile === "cb" ? "42e0" : profile === "ch" ? "640c" : profile === "b" ? "4200" : "4d";
    const exact = want.filter((c) => (c.sdpFmtpLine ?? "").includes(`profile-level-id=${prefix}`));
    if (exact.length) want = exact;
  }
  return want.length ? [...want, ...all.filter((c) => /rtx|red|ulpfec|flexfec/i.test(c.mimeType))] : null;
}
// Long tasks (main thread blocked > 50 ms), counted per cell.
let longTasks = [];
try {
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) longTasks.push({ at: performance.timeOrigin + e.startTime, ms: e.duration });
  }).observe({ type: "longtask", buffered: false });
} catch {
  // Not supported (Safari).
}
// Relay tree of the running cell ({ bot1: [children], … }) for re-parenting.
let tree = null;
const send = signaling(["sender"], async (message) => {
  if (message.type === "hello") for (const id of message.peers) dial(id);
  if (message.type === "join") for (const id of message.ids) dial(id, true);
  if (message.type === "msg") {
    const peer = peers.get(message.from);
    if (!peer) return;
    try {
      if (message.data.sdp) {
        await peer.pc.setRemoteDescription(message.data.sdp);
        // Candidates that overtook the answer (tunnel reordering) go in now.
        for (const cand of peer.pendingCands.splice(0)) await peer.pc.addIceCandidate(cand).catch(() => {});
      }
      if (message.data.cand) {
        if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(message.data.cand);
        else peer.pendingCands.push(message.data.cand);
      }
    } catch (error) {
      rec({ k: "event", what: "signal-error", peer: message.from, message: String(error) });
    }
  }
});
function dial(id, rejoin = false) {
  if (!id.startsWith("bot")) return;
  const index = Number(id.slice(3));
  if (!(index >= 1 && index <= MAX_PEERS)) return;
  if (peers.has(id)) {
    if (!rejoin) return;
    dropTile(peers.get(id));
    peers.get(id).pc.close();
  }
  const pc = new RTCPeerConnection({ iceServers });
  const videoTx = pc.addTransceiver(cam, { direction: "sendonly", streams: [stream] });
  if (rtpCodec) {
    const prefs = codecPrefs(RTCRtpSender.getCapabilities("video")?.codecs ?? [], rtpCodec);
    if (prefs) videoTx.setCodecPreferences(prefs);
    else rec({ k: "event", what: "codec-not-offered", dir: "send", codec: rtpCodec });
  }
  const video = videoTx.sender;
  if (stampWorker) video.transform = new RTCRtpScriptTransform(stampWorker, { side: "send", id, offset: clockOffset });
  for (const track of stream.getAudioTracks()) pc.addTransceiver(track, { direction: "sendonly", streams: [stream] });
  // Receive side: the bot answers this m-line sendonly and sends once asked.
  const back = pc.addTransceiver("video", { direction: "recvonly" });
  if (recvCodec) {
    const prefs = codecPrefs(RTCRtpReceiver.getCapabilities("video")?.codecs ?? [], recvCodec);
    if (prefs) back.setCodecPreferences(prefs);
    else rec({ k: "event", what: "codec-not-offered", dir: "recv", codec: recvCodec });
  }
  const delta = pc.createDataChannel("vdelta", { negotiated: true, id: 2, ordered: false, maxRetransmits: 0 });
  const key = pc.createDataChannel("vkey", { negotiated: true, id: 3, ordered: true });
  const peer = { id, index, pc, video, back, delta, key, role: "off", lastBytes: 0, lastEncoded: 0, framesBytes: 0, lastIn: 0, tile: null, recv: false, want: null, pendingCands: [] };
  peers.set(id, peer);
  pc.ontrack = (event) => {
    if (event.transceiver !== back) return;
    const tile = document.createElement("video");
    tile.muted = true;
    tile.playsInline = true;
    tile.autoplay = true;
    tile.style.width = "96px";
    tile.srcObject = new MediaStream([event.track]);
    document.getElementById("remote").append(tile);
    void tile.play().catch(() => {});
    peer.tile = { el: tile, presented: 0, track: event.track, mode: "video", shown: true, clone: null };
    // A track that arrives after the cell was set up takes the cell's mode.
    if (peer.want) {
      // In a grid cell a late tile cannot join the running grid: keep it off the page and log it.
      rec({ k: "event", what: "tile-late", peer: id, inGrid: peer.want.grid });
      setTile(peer, peer.want.grid ? "video" : peer.want.mode, peer.want.grid ? false : peer.want.shown);
      if (peer.tile.el) peer.tile.el.style.width = peer.want.css;
    }
    if ("requestVideoFrameCallback" in HTMLVideoElement.prototype) {
      const tick = () => {
        peer.tile.presented += 1;
        tile.requestVideoFrameCallback(tick);
      };
      tile.requestVideoFrameCallback(tick);
    }
  };
  pc.onicecandidate = (event) => event.candidate && send("sender", id, { cand: event.candidate.toJSON() });
  pc.onconnectionstatechange = () => {
    rec({ k: "event", what: "pc", peer: id, state: pc.connectionState });
    if (["disconnected", "failed", "closed"].includes(pc.connectionState)) reparent(id);
  };
  void (async () => {
    await pc.setLocalDescription();
    send("sender", id, { sdp: pc.localDescription });
    await setRtp(peer, { active: false });
  })();
}
// A relay is gone: hand its children to the surviving relay with the fewest
// (a plain stand-in for the app's planRelayTree; the lab has no full planner).
function reparent(lost) {
  if (!tree?.[lost]) return;
  const orphans = tree[lost];
  delete tree[lost];
  const alive = Object.keys(tree).filter((id) => peers.get(id)?.pc.connectionState === "connected");
  if (!alive.length || !orphans.length) {
    rec({ k: "event", what: "reparent-none", lost, orphans });
    return;
  }
  alive.sort((a, b) => tree[a].length - tree[b].length);
  const to = alive[0];
  tree[to] = [...tree[to], ...orphans];
  send("sender", `${to}x`, { adopt: orphans });
  rec({ k: "event", what: "reparent", lost, to, orphans });
}
function tileSpec(recv, index) {
  if (!recv?.layout) return null;
  let at = 0;
  for (const spec of recv.layout) {
    if (index < at + spec.count) return spec;
    at += spec.count;
  }
  return { name: "hidden" };
}
// Tiles: shown as <video> (default) or drawn from VideoFrames on a canvas by a
// worker; tiles past `visible` are detached and paused (track kept, as when
// paging a grid). Counts what is actually presented or drawn.
let tileWorker = null;
function tileWorkerFor() {
  if (tileWorker) return tileWorker;
  tileWorker = new Worker("./tile-worker.js");
  tileWorker.onmessage = (event) => {
    for (const [id, n] of Object.entries(event.data.counts ?? {})) {
      const peer = peers.get(id);
      if (peer?.tile) peer.tile.presented += n;
    }
  };
  return tileWorker;
}
function dropTile(peer) {
  const tile = peer.tile;
  if (!tile) return;
  if (tile.mode === "canvas") {
    tileWorkerFor().postMessage({ type: "remove", id: peer.id });
    tile.clone?.stop();
    tile.canvas?.remove();
  }
  tile.el.pause();
  tile.el.remove();
  peer.tile = null;
}
function setTile(peer, mode, shown) {
  const tile = peer.tile;
  if (!tile) return;
  if (tile.mode === mode && tile.shown === shown) return;
  if (tile.mode === "canvas") {
    tileWorkerFor().postMessage({ type: "remove", id: peer.id });
    tile.clone?.stop();
    tile.clone = null;
    tile.canvas?.remove();
    tile.canvas = null;
  }
  tile.el.pause();
  tile.el.remove();
  tile.mode = mode;
  tile.shown = shown;
  if (!shown) return;
  const remote = document.getElementById("remote");
  if (mode === "video") {
    remote.append(tile.el);
    void tile.el.play().catch(() => {});
    return;
  }
  if (typeof MediaStreamTrackProcessor !== "function") {
    rec({ k: "event", what: "canvas-tiles-unsupported" });
    remote.append(tile.el);
    void tile.el.play().catch(() => {});
    tile.mode = "video";
    return;
  }
  tile.clone = tile.track.clone();
  const canvas = document.createElement("canvas");
  canvas.style.width = "96px";
  remote.append(canvas);
  tile.canvas = canvas;
  const offscreen = canvas.transferControlToOffscreen();
  const readable = new MediaStreamTrackProcessor({ track: tile.clone }).readable;
  tileWorkerFor().postMessage({ type: "add", id: peer.id, readable, canvas: offscreen }, [readable, offscreen]);
}
const connected = () => [...peers.values()].filter((p) => p.pc.connectionState === "connected");
async function setRtp(peer, change) {
  try {
    const params = peer.video.getParameters();
    if (!params.encodings?.length) params.encodings = [{}];
    Object.assign(params.encodings[0], change);
    await peer.video.setParameters(params);
  } catch (error) {
    rec({ k: "event", what: "setParameters-error", peer: peer.id, message: String(error) });
  }
}
status("Connecting to the lab bots…");
for (let i = 0; i < 40 && connected().length < MAX_PEERS; i += 1) await sleep(500);
rec({ k: "event", what: "peers", connected: connected().length });

// ---- frames out ----------------------------------------------------------------

let frameId = 0;
function sendChunk(message) {
  const id = frameId++ >>> 0;
  const bytes = new Uint8Array(message.buf);
  const room_ = PIECE_BYTES - HDR;
  const count = Math.ceil(bytes.length / room_);
  if (count > 64) return;
  const pieces = [];
  for (let i = 0; i < count; i += 1) {
    const piece = new Uint8Array(HDR + Math.min(room_, bytes.length - i * room_));
    const view = new DataView(piece.buffer);
    view.setUint32(0, id);
    piece[4] = i;
    piece[5] = count;
    piece[6] = message.rung === "r960" ? 0 : message.rung === "r640" ? 1 : 2;
    piece[7] = message.key ? 1 : 0;
    if (HDR === 16) {
      const codec = workerConfigured?.codec ?? "";
      piece[6] |= (codec.startsWith("vp09") ? 0 : codec.startsWith("avc1") ? 2 : 1) << 4;
      view.setFloat64(8, Date.now() + clockOffset);
    }
    piece.set(bytes.subarray(i * room_, (i + 1) * room_), HDR);
    pieces.push(piece);
  }
  for (const peer of peers.values()) {
    if (peer.role !== "frames") continue;
    const channel = message.key ? peer.key : peer.delta;
    if (channel.readyState !== "open" || channel.bufferedAmount > 1_000_000) continue;
    for (const piece of pieces) channel.send(piece);
    peer.framesBytes += bytes.length;
  }
}
let workerStats = null;
let workerConfigured = null;
worker.onmessage = (message) => {
  const data = message.data;
  if (data.type === "stats") workerStats = data;
  else if (data.type === "chunk") sendChunk(data);
  else if (data.type === "event") {
    rec({ k: "event", ...data });
    if (data.what === "configured") workerConfigured = data;
    if (data.what === "unsupported") workerConfigured = { unsupported: true, rung: data.rung };
  }
};

// ---- one experiment -------------------------------------------------------------------

function rolesFor(exp, kind) {
  const peerCount = Math.min(MAX_PEERS, exp.peers ?? (kind === "bench" ? 0 : MAX_PEERS));
  const relays = Math.min(peerCount, exp.frames?.to ?? 0);
  const roles = new Map();
  const ordered = [...peers.values()].sort((a, b) => a.index - b.index);
  ordered.forEach((peer, i) => roles.set(peer, i < relays ? "frames" : i < peerCount ? "rtp" : "off"));
  return roles;
}

async function runExperiment(exp, position, total) {
  const kind = exp.bench ? "bench" : (exp.kind ?? "call");
  const secs = exp.secs ?? (kind === "bench" ? 30 : 45);
  const warm = exp.warm ?? 4;
  const frames = exp.bench ? { to: 0, cfg: exp.bench.cfg, rungs: [exp.bench.rung] } : exp.frames;
  const encoding = Boolean(frames?.rungs?.length) && (kind === "bench" || (frames.to ?? 0) > 0);
  status(`Running ${position}/${total}: ${exp.id}. Keep this page in front.`);
  rec({ k: "variant", v: exp.id, name: exp.id, exp });
  tree = exp.tree ? structuredClone(exp.tree) : null;
  // Matrix cells: a new RTP codec means new connections; then wait for the bots the cell needs.
  if ((exp.rtpCodec ?? null) !== rtpCodec || (exp.recvCodec ?? null) !== recvCodec) {
    rtpCodec = exp.rtpCodec ?? null;
    recvCodec = exp.recvCodec ?? null;
    for (const id of [...peers.keys()]) dial(id, true);
  }
  if (exp.needPeers) {
    const need = exp.needPeers;
    for (let i = 0; i < 60 && need.some((id) => peers.get(id)?.pc.connectionState !== "connected"); i += 1) await sleep(500);
    rec({ k: "event", what: "cell-peers", need: need.length, connected: need.filter((id) => peers.get(id)?.pc.connectionState === "connected").length });
  }

  if (cam.readyState !== "live") {
    rec({ k: "event", what: "camera-reopen" });
    await openCamera();
    for (const peer of peers.values()) await peer.video.replaceTrack(cam).catch(() => {});
  }
  const camHeight = cam.getSettings().height ?? 720;
  const camShort = Math.min(camHeight, cam.getSettings().width ?? 1280);
  const roles = rolesFor(exp, kind);
  const split = exp.rtpSplit?.flatMap((part) => Array.from({ length: part.count }, () => part)) ?? [];
  let rtpIndex = 0;
  for (const [peer, role] of roles) {
    peer.role = role;
    if (role === "rtp") {
      const want = split[rtpIndex++] ?? exp.rtp ?? { height: 360, maxBitrate: 500_000 };
      await setRtp(peer, {
        active: true,
        scaleResolutionDownBy: Math.max(1, camShort / want.height),
        maxBitrate: want.maxBitrate,
      });
    } else await setRtp(peer, { active: false });
  }
  // Receive load: the first `recv.count` peers send their camera back.
  const recvCount = Math.min(MAX_PEERS, exp.recv?.count ?? 0);
  // Tiles exist once ontrack fired; after a redial that takes a moment.
  for (let i = 0; i < 60; i += 1) {
    const pending = [...peers.values()].sort((a, b) => a.index - b.index).slice(0, recvCount).filter((peer) => !peer.tile);
    if (!pending.length) break;
    await sleep(500);
  }
  const byIndex = [...peers.values()].sort((a, b) => a.index - b.index);
  const tilesMissing = byIndex.slice(0, recvCount).filter((peer) => !peer.tile).length;
  if (tilesMissing) rec({ k: "event", what: "tiles-missing", count: tilesMissing });
  byIndex.forEach((peer, i) => {
    peer.recv = i < recvCount;
    // recv.layout: tile classes in order, e.g. [{ name: "full", count: 4, height: 360, fps: 15,
    // maxBitrate }, { name: "partial", count: 2, … }]; every tile after them is hidden and paused.
    const spec = tileSpec(exp.recv, i);
    const shown = peer.recv && (spec ? spec.name !== "hidden" : i < (exp.recv?.visible ?? recvCount));
    // pauseHidden: the bot stops sending for a tile this phone does not show.
    const sending = peer.recv && (shown || !(exp.recv?.pauseHidden || exp.recv?.layout));
    const want = spec && spec.name !== "hidden" ? spec : exp.recv ?? {};
    send("sender", peer.id, { back: { on: sending, height: want.height ?? 360, maxBitrate: want.maxBitrate ?? 500_000, fps: want.fps ?? null } });
    peer.tileClass = spec?.name ?? (shown ? "all" : "hidden");
    peer.want = { mode: exp.recv?.render ?? "video", shown, css: spec?.css ?? "96px", grid: exp.recv?.ui === "grid" };
    setTile(peer, exp.recv?.render ?? "video", shown);
    if (peer.tile) peer.tile.el.style.width = spec?.css ?? "96px";
    if (peer.tile) peer.tile.presented = 0;
  });
  // recv.ui "grid": the layout variant (grid.js) instead of bare tiles.
  let grid = null;
  if (exp.recv?.ui === "grid") {
    // Fresh module per cell, so a long-lived page never runs a stale grid.js.
    const { startGrid } = await import(`./grid.js?v=${Date.now()}`);
    const recvPeers = byIndex.filter((peer) => peer.recv && peer.tile);
    for (const peer of recvPeers) setTile(peer, "video", false);
    grid = startGrid({
      peers: recvPeers,
      self: stream,
      rec,
      opts: exp.recv.grid ?? {},
      setClass: (peer, cls) =>
        send("sender", peer.id, { back: cls ? { on: true, height: cls.height, maxBitrate: cls.maxBitrate, fps: cls.fps } : { on: false } }),
    });
  }
  const roleString = [...roles].sort(([a], [b]) => a.index - b.index).map(([, r]) => (r === "frames" ? "f" : r === "rtp" ? "r" : "-")).join("");

  let capture = null;
  workerConfigured = null;
  const startCapture = () => {
    const preset = CONFIGS[frames.cfg ?? "ours"] ?? CONFIGS.ours;
    return attachCapture(
      worker,
      caps,
      cam,
      exp.clone === true,
      {
        type: "start",
        codec: preset.codec,
        override: preset.override,
        send: kind !== "bench",
        keyEveryMs: Number(P.get("key") ?? 2000),
        rungs: frames.rungs.map((name) => RUNGS[name]),
      },
      exp.path ?? "auto",
    );
  };
  if (encoding) capture = startCapture();
  // Frames the encoder side got so far (sum of the worker's framesIn).
  let framesInTotal = 0;
  const cell = { running: true };
  let cloneCycles = 0;
  let cloneDead = 0;
  if (encoding && exp.cycleClone) {
    const [low, high] = exp.cycleClone;
    void (async () => {
      while (cell.running) {
        await sleep(low + Math.random() * (high - low));
        if (!cell.running) return;
        worker.postMessage({ type: "stop" });
        capture?.stop();
        await sleep(50);
        if (!cell.running) return;
        capture = startCapture();
        cloneCycles += 1;
        const before = framesInTotal;
        const cycle = cloneCycles;
        rec({ k: "event", what: "clone-cycle", cycle, cam: trackState(cam) });
        await sleep(2000);
        if (cell.running && framesInTotal === before) {
          cloneDead += 1;
          rec({ k: "event", what: "clone-dead", cycle, cam: trackState(cam) });
        }
      }
    })();
  }

  const timers = [];
  if (exp.churn) {
    let step = 0;
    timers.push(
      setInterval(() => {
        const rtpPeers = [...roles].filter(([, r]) => r === "rtp").map(([p]) => p);
        if (!rtpPeers.length) return;
        const peer = rtpPeers[step % rtpPeers.length];
        const mode = (step + Math.floor(step / rtpPeers.length)) % 3;
        step += 1;
        void setRtp(peer, mode === 0 ? { active: false } : mode === 1 ? { active: true, maxBitrate: 120_000 } : { active: true });
      }, 3000),
    );
  }
  if (exp.constraints) {
    let flip = false;
    timers.push(
      setInterval(() => {
        flip = !flip;
        cam.applyConstraints({ ...cameraConstraints().video, frameRate: { ideal: flip ? 24 : 30 } }).catch((error) =>
          rec({ k: "event", what: "applyConstraints-error", message: String(error) }),
        );
      }, 20_000),
    );
  }

  // Samples
  const startedAt = Date.now();
  const measureFrom = startedAt + warm * 1000;
  const samples = [];
  const rtpSamples = [];
  const recvSamples = [];
  const rafSamples = [];
  const byClass = {};
  rafCount = 0;
  const recvTimer = setInterval(() => {
    if (Date.now() >= measureFrom) rafSamples.push(rafCount);
    rafCount = 0;
    const fps = [];
    if (grid) {
      const got = grid.take();
      for (const [cls, list] of Object.entries(got)) {
        fps.push(...list);
        if (Date.now() >= measureFrom) (byClass[cls] ??= []).push(...list);
      }
    }
    for (const peer of peers.values()) {
      if (grid || !peer.recv || !peer.tile || !peer.tile.shown) continue;
      fps.push(peer.tile.presented);
      if (Date.now() >= measureFrom) (byClass[peer.tileClass] ??= []).push(peer.tile.presented);
      peer.tile.presented = 0;
    }
    if (Date.now() >= measureFrom && recvCount) recvSamples.push(fps);
  }, 1000);
  let lastPresented = watch.presented;
  for (const peer of peers.values()) peer.framesBytes = 0;
  const sampler = setInterval(() => {
    const presented = watch.presented - lastPresented;
    lastPresented = watch.presented;
    const w = workerStats;
    workerStats = null;
    framesInTotal += w?.framesIn ?? 0;
    const row = {
      k: "s",
      v: exp.id,
      cam: trackState(cam),
      copy: capture?.copy ? trackState(capture.copy) : (w?.track ?? null),
      shown: presented,
      lumaPreview: watch.luma,
      fin: w?.framesIn ?? null,
      lumaFrames: w?.luma ?? null,
      enc: w?.rungs.map((r) => [r.rung, r.in, r.out, r.p50, r.p90, r.drop, r.queue, r.state]) ?? null,
      vis: document.visibilityState,
    };
    rec(row);
    if (Date.now() >= measureFrom) samples.push({ ...row, times: w?.rungs.flatMap((r) => r.times) ?? [] });
    show(
      `${exp.id} (${position}/${total})  ${roleString}  path ${capture?.path ?? "-"}\n` +
        `camera ${cam.readyState} muted=${cam.muted}  preview ${presented * 4} fps  luma ${watch.luma}\n` +
        `encoder ${w ? w.rungs.map((r) => `${r.rung} in ${r.in * 4}/s out ${r.out * 4}/s p90 ${r.p90} ms`).join(" | ") : "-"}\n` +
        `peers ${connected().length}/${MAX_PEERS}`,
    );
  }, 250);
  const statsTimer = setInterval(async () => {
    const row = { k: "rtp", v: exp.id, peers: [], inKbps: 0, framesKbps: 0 };
    for (const peer of peers.values()) row.framesKbps += Math.round((peer.framesBytes * 8) / 2000);
    for (const peer of peers.values()) {
      if (peer.pc.connectionState !== "connected") continue;
      try {
        for (const s of (await peer.back.receiver.getStats()).values()) {
          if (s.type !== "inbound-rtp") continue;
          row.inKbps += Math.round((((s.bytesReceived ?? 0) - peer.lastIn) * 8) / 2000);
          peer.lastIn = s.bytesReceived ?? 0;
          // Decoder work per incoming stream, shown or not (does a detached tile still decode?).
          const decodedFps = ((s.framesDecoded ?? 0) - (peer.lastInDecoded ?? 0)) / 2;
          peer.lastInDecoded = s.framesDecoded ?? 0;
          if (peer.recv) (grid || peer.tile?.shown ? (row.decShown ??= []) : (row.decHidden ??= [])).push(decodedFps);
          // Decoder path: implementation, hardware flag, codec, ms per decoded frame.
          const decFrames = (s.framesDecoded ?? 0) - (peer.lastDecFrames ?? 0);
          const decMs = decFrames > 0 ? Math.round((((s.totalDecodeTime ?? 0) - (peer.lastDecTime ?? 0)) * 1000 * 10) / decFrames) / 10 : null;
          peer.lastDecFrames = s.framesDecoded ?? 0;
          peer.lastDecTime = s.totalDecodeTime ?? 0;
          if (peer.recv && decFrames > 0) {
            const mime = s.codecId ? (await peer.back.receiver.getStats()).get(s.codecId)?.mimeType ?? null : null;
            (row.dec ??= []).push([s.decoderImplementation ?? null, s.powerEfficientDecoder ?? null, mime, decMs]);
          }
        }
        for (const s of (await peer.video.getStats()).values()) {
          if (s.type !== "outbound-rtp" || s.kind !== "video") continue;
          const bytes = s.bytesSent ?? 0;
          const encoded = (s.framesEncoded ?? 0) - (peer.lastFramesEncoded ?? 0);
          const encMs = encoded > 0 ? Math.round((((s.totalEncodeTime ?? 0) - (peer.lastEncodeTime ?? 0)) * 1000 * 10) / encoded) / 10 : null;
          peer.lastFramesEncoded = s.framesEncoded ?? 0;
          peer.lastEncodeTime = s.totalEncodeTime ?? 0;
          const encMsPerS = Math.round((((s.totalEncodeTime ?? 0) - (peer.lastEncodeTimeAll ?? 0)) * 1000) / 2);
          peer.lastEncodeTimeAll = s.totalEncodeTime ?? 0;
          const codecName = s.codecId ? (await peer.video.getStats()).get(s.codecId)?.mimeType ?? null : null;
          row.peers.push([peer.id, peer.role, Math.round(((bytes - peer.lastBytes) * 8) / 2000), s.framesPerSecond ?? 0, s.qualityLimitationReason ?? null, s.frameHeight ?? null, Math.round((peer.framesBytes * 8) / 2000), encMs, s.encoderImplementation ?? null, encMsPerS, codecName, s.powerEfficientEncoder ?? null]);
          peer.lastBytes = bytes;
          peer.framesBytes = 0;
        }
      } catch {
        // Closed.
      }
    }
    for (const peer of peers.values()) peer.framesBytes = 0;
    rec(row);
    if (Date.now() >= measureFrom) rtpSamples.push(row);
  }, 2000);

  await sleep(secs * 1000);
  cell.running = false;
  clearInterval(sampler);
  clearInterval(statsTimer);
  clearInterval(recvTimer);
  const gridTtff = grid ? [...grid.ttff] : null;
  const gridSplits = grid ? [...grid.splits] : [];
  const gridUpgrades = grid ? [...grid.upgrades] : [];
  const gridChanges = grid?.changes ?? null;
  grid?.stop();
  for (const timer of timers) clearInterval(timer);
  if (encoding) {
    worker.postMessage({ type: "stop" });
    capture?.stop();
  }
  for (const peer of peers.values()) peer.role = "off";

  // Summary
  const q = (pred) => round(samples.filter(pred).length / 4);
  const times = samples.flatMap((s) => s.times);
  const p90s = samples.flatMap((s) => (s.enc ?? []).map((e) => e[4])).filter((x) => x !== null);
  const encRow = samples.find((s) => s.enc?.length)?.enc ?? [];
  const per = (role, field) => rtpSamples.flatMap((r) => r.peers.filter((p) => p[1] === role).map((p) => p[field]));
  const events = cameraEvents.filter((e) => e.wall >= startedAt);
  const cellLongTasks = longTasks.filter((t) => t.at >= measureFrom);
  longTasks = [];
  const frameMs = 1000 / (median(samples.map((s) => (s.fin ?? 0) * 4)) || 30);
  const qlr = {};
  for (const r of rtpSamples) for (const p of r.peers) if (p[1] === "rtp" && p[4]) qlr[p[4]] = (qlr[p[4]] ?? 0) + 1;
  return {
    id: exp.id,
    kind,
    device,
    startedAt,
    endedAt: Date.now(),
    warm,
    secs,
    roles: roleString,
    peersConnected: connected().length,
    path: capture?.path ?? null,
    cfg: encoding ? (frames.cfg ?? "ours") : null,
    codec: workerConfigured?.codec ?? (workerConfigured?.unsupported ? "unsupported" : null),
    latencyMode: workerConfigured?.latencyMode ?? null,
    hardwareAcceleration: workerConfigured?.hardwareAcceleration ?? null,
    hwAvailable: workerConfigured?.hwAvailable ?? null,
    layers: workerConfigured?.scalabilityMode ?? null,
    encodedSize: workerConfigured?.width ? `${workerConfigured.width}x${workerConfigured.height}` : null,
    cameraStates: [...new Set(samples.map((s) => (s.cam ?? []).join("/")))].join(" "),
    muteEvents: events.filter((e) => e.what === "camera-mute").length,
    endedEvents: events.filter((e) => e.what === "camera-ended").length,
    mutedS: q((s) => s.cam?.[1] === true),
    previewFps: median(samples.map((s) => s.shown * 4)),
    previewZeroS: q((s) => s.shown === 0),
    darkS: q((s) => s.lumaPreview !== null && s.lumaPreview < 16),
    hiddenS: q((s) => s.vis !== "visible"),
    encInFps: encoding ? median(samples.map((s) => (s.fin ?? 0) * 4)) : null,
    encOutFps: encoding ? encRow.map((e, i) => `${e[0]}:${median(samples.map((s) => (s.enc?.[i]?.[2] ?? 0) * 4))}`).join(" ") : null,
    encP50: encoding ? round(percentile(times, 0.5)) : null,
    encP90: encoding ? round(percentile(times, 0.9)) : null,
    overGate20Pct: encoding && p90s.length ? Math.round((p90s.filter((x) => x > 20).length / p90s.length) * 100) : null,
    overGatePct: encoding && p90s.length ? Math.round((p90s.filter((x) => x > GATE_MS).length / p90s.length) * 100) : null,
    // The camera's own frame time (50 ms at 20 fps): the hard limit, next to our 13.3 ms gate.
    frameBudgetMs: encoding ? round(frameMs, 0) : null,
    overFramePct: encoding && p90s.length ? Math.round((p90s.filter((x) => x > frameMs).length / p90s.length) * 100) : null,
    encInputZeroS: encoding ? q((s) => s.fin === 0) : null,
    encOutStallS: encoding ? q((s) => (s.enc ?? []).some((e) => e[1] > 0 && e[2] === 0)) : null,
    rtpKbpsPerPeer: median(per("rtp", 2)),
    rtpKbpsMax: per("rtp", 2).length ? Math.max(...per("rtp", 2)) : null,
    rtpFpsPerPeer: median(per("rtp", 3)),
    rtpHeights: [...new Set(per("rtp", 5))].join(" "),
    framesKbpsPerRelay: median(per("frames", 6)),
    cloneCycles: exp.cycleClone ? cloneCycles : null,
    cloneDead: exp.cycleClone ? cloneDead : null,
    rtpKbpsTotal: median(rtpSamples.map((r) => r.peers.filter((p) => p[1] === "rtp").reduce((sum, p) => sum + p[2], 0))),
    rtpFpsP10: per("rtp", 3).length ? round(percentile([...per("rtp", 3)].sort((a, b) => a - b), 0.1)) : null,
    rtpEncMs: median(per("rtp", 7).filter((x) => x != null)),
    rtpEncP90: per("rtp", 7).filter((x) => x != null).length ? round(percentile(per("rtp", 7).filter((x) => x != null).sort((a, b) => a - b), 0.9)) : null,
    rtpEncoder: [...new Set(per("rtp", 8).filter(Boolean))].join(" "),
    // Sender cost, whole phone: encode ms per second summed over all RTP encoders and the frames encoder.
    encMsPerSecRtp: median(rtpSamples.map((r) => r.peers.filter((p) => p[1] === "rtp").reduce((sum, p) => sum + (p[9] ?? 0), 0))),
    encMsPerSecFrames: encoding ? round(times.reduce((sum, t) => sum + t, 0) / Math.max(1, samples.length / 4), 0) : null,
    uploadKbps: median(rtpSamples.map((r) => r.peers.reduce((sum, p) => sum + (p[1] === "rtp" ? p[2] : 0), 0) + (r.framesKbps ?? 0))),
    clockOffsetMs: clockOffset,
    rtpCodecUsed: [...new Set(rtpSamples.flatMap((r) => r.peers.map((p) => p[10])).filter(Boolean))].join(" "),
    encPowerEfficient: [...new Set(rtpSamples.flatMap((r) => r.peers.map((p) => p[11])).filter((x) => x != null))].join(" "),
    qlrSplit: (() => {
      const all = Object.values(qlr).reduce((x, y) => x + y, 0);
      return all ? Object.entries(qlr).map(([k, n]) => `${k}:${Math.round((n / all) * 100)}%`).join(" ") : null;
    })(),
    recvDecoder: [...new Set(rtpSamples.flatMap((r) => (r.dec ?? []).map((d) => `${d[0]}${d[1] ? " hw" : d[1] === false ? " sw" : ""}`)))].join(", "),
    recvCodecUsed: [...new Set(rtpSamples.flatMap((r) => (r.dec ?? []).map((d) => d[2])).filter(Boolean))].join(" "),
    decodeMsPerFrame: median(rtpSamples.flatMap((r) => (r.dec ?? []).map((d) => d[3]).filter((x) => x != null))),
    longTasks: cellLongTasks.length,
    longTaskMsPerS: round(cellLongTasks.reduce((sum, t) => sum + t.ms, 0) / Math.max(1, secs - (measureFrom - startedAt) / 1000), 0),
    pageFps: median(rafSamples),
    pageFpsP10: rafSamples.length ? round(percentile([...rafSamples].sort((a, b) => a - b), 0.1)) : null,
    recvMaxFreezeS: recvCount ? longestZeroRun(recvSamples) : null,
    cpuLimitedPct: (() => {
      const all = Object.values(qlr).reduce((x, y) => x + y, 0);
      return all ? Math.round(((qlr.cpu ?? 0) / all) * 100) : 0;
    })(),
    recvTiles: recvCount || null,
    recvFps: recvCount ? median(recvSamples.flat()) : null,
    recvFreezeS: recvCount ? recvSamples.flat().filter((v) => v === 0).length : null,
    recvKbps: recvCount ? median(rtpSamples.map((r) => r.inKbps)) : null,
    decodeFpsShown: median(rtpSamples.flatMap((r) => r.decShown ?? [])),
    tileFirstFrameMs: gridTtff?.length ? `${round(percentile(gridTtff, 0.5), 0)}/${round(percentile(gridTtff, 0.9), 0)} (n=${gridTtff.length})` : null,
    tileClassChanges: gridChanges,
    // p50/p90 ms from the visibility signal: first packet / first decoded / first shown.
    tileFirstFrameSplit: gridSplits.length
      ? ["pkt", "dec", "shown"].map((k) => { const l = gridSplits.map((x) => x[k]).filter((x) => x != null); return l.length ? `${round(percentile(l, 0.5), 0)}/${round(percentile(l, 0.9), 0)}` : "-"; }).join(" | ")
      : null,
    tileUpgradeMs: gridUpgrades.length ? `${round(percentile(gridUpgrades, 0.5), 0)}/${round(percentile(gridUpgrades, 0.9), 0)} (n=${gridUpgrades.length})` : null,
    recvFpsByClass: Object.entries(byClass).map(([name, list]) => `${name}:${median(list)}`).join(" "),
    decodeFpsHidden: median(rtpSamples.flatMap((r) => r.decHidden ?? [])),
    qualityLimits: Object.entries(qlr).map(([k, v]) => `${k}:${v}`).join(" "),
  };
}

// ---- loop ----------------------------------------------------------------------

let done = 0;
for (;;) {
  let next;
  try {
    next = await (await fetch(`./queue/next?device=${device}&lab=${LAB_VERSION}`, { cache: "no-store" })).json();
  } catch {
    next = { wait: true };
  }
  if (next.wait || !next.exp) {
    status(`Waiting for experiments… (${done} done). Keep this page open.`);
    await upload();
    await sleep(next.retryMs ?? 10_000);
    continue;
  }
  let summary;
  try {
    summary = await runExperiment(next.exp, next.position, next.total);
  } catch (error) {
    summary = { id: next.exp.id, device, error: String(error) };
    rec({ k: "event", what: "experiment-error", id: next.exp.id, message: String(error) });
  }
  summary.ua = navigator.userAgent;
  await upload();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const res = await fetch("./queue/result", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ device, room, summary }),
      });
      if (res.ok) break;
    } catch {
      // Retry.
    }
    await sleep(2000);
  }
  done += 1;
  await sleep(1500);
}
