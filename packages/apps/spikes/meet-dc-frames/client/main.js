// One participant of the data-channel frames spike (#2567).
//
// URL: /?room=r&id=hint-1&name=Hint%201&role=speaker|relay|viewer|direct&relays=2
//      &codec=vp8&w=960&h=540&kbps=1200&sync=1&forward=1
// - Everyone connects to everyone (mesh). Audio stays a WebRTC track (speaker -> everyone, N-1).
// - The speaker encodes once with WebCodecs and sends the frames over data channels to its
//   children in the tree (relays and direct viewers). Relays pass frames on unchanged to
//   their own children, and decode them for themselves.
// - Per link: channel 10 "vkey" reliable+ordered (keyframes), channel 11 "vdelta"
//   unordered with maxRetransmits 0 (deltas), channel 12 "vctl" reliable (JSON control).
// window.__dc exposes stats and test hooks for the runner.

import { startCapture, capturePath } from "./capture.js";
import { makeEncoder } from "./encoder.js";
import { LinkOut } from "./link-out.js";
import { Receiver } from "./receiver.js";
import { makeRenderer, renderPath } from "./render.js";
import { Reassembler, toPieces } from "./wire.js";

const q = new URLSearchParams(location.search);
const ROOM = q.get("room") ?? "default";
const ME = q.get("id") ?? `p-${Math.random().toString(36).slice(2, 8)}`;
const NAME = q.get("name") ?? ME;
const ROLE = q.get("role") ?? "viewer";
const SYNC = q.get("sync") !== "0";
const statusEl = document.getElementById("status");

const peers = new Map(); // id -> {pc, key, delta, ctl, name, out: LinkOut|null, pendingIce: []}
let tree = { speaker: null, relays: [], parent: {} };
let localStream = null;
let encoder = null;
let receiver = null;
let speakerName = null;
const reasm = new Map(); // peer id -> Reassembler (frames from that parent)
const S = {
  id: ME,
  name: NAME,
  role: ROLE,
  ua: navigator.userAgent,
  capturePath: null,
  renderPath: null,
  encoderCfg: null,
  forwardMs: 0,
  forwarded: 0,
  keyAsksUp: 0,
  keyAsksFromChildren: 0,
  presented: [],
  freezes: 0,
  freezeMs: 0,
  audio: [],
  target: [],
};

function status() {
  const lines = [
    `${NAME} (${ROLE}) room ${ROOM}`,
    `links: ${[...peers].map(([id, p]) => `${id}:${p.pc.connectionState}/${p.key.readyState}`).join(" ")}`,
    `parent: ${tree.parent[ME] ?? "-"}  children: ${children().join(", ") || "-"}`,
  ];
  if (encoder) lines.push(`enc ${JSON.stringify(encoder.stats)}`);
  if (receiver)
    lines.push(
      `rx ${JSON.stringify({ ...receiver.stats, recoveries: receiver.stats.recoveries.length, target: Math.round(receiver.target), audioDelay: receiver.audioDelay })}`,
    );
  for (const [id, p] of peers)
    if (p.out)
      lines.push(
        `-> ${id} ${JSON.stringify({ ...p.out.stats, q: p.out.queued(), needKey: p.out.needKey })}`,
      );
  statusEl.textContent = lines.join("\n");
}
setInterval(status, 1000);

// ---------- signalling ----------
const post = (path, data) =>
  fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data),
  });
const signal = (to, data) => post("/signal", { room: ROOM, from: ME, to, data });

function children() {
  return Object.entries(tree.parent)
    .filter(([, p]) => p === ME)
    .map(([c]) => c);
}

function makePeer(id, name) {
  const pc = new RTCPeerConnection({ iceServers: [] });
  const key = pc.createDataChannel("vkey", { negotiated: true, id: 10, ordered: true });
  const delta = pc.createDataChannel("vdelta", {
    negotiated: true,
    id: 11,
    ordered: false,
    maxRetransmits: 0,
  });
  const ctl = pc.createDataChannel("vctl", { negotiated: true, id: 12, ordered: true });
  for (const ch of [key, delta]) {
    ch.binaryType = "arraybuffer";
    ch.onmessage = (e) => onPiece(id, e.data);
  }
  ctl.onmessage = (e) => onControl(id, JSON.parse(e.data));
  ctl.onopen = () => {
    // A new link to my parent: ask for a keyframe right away.
    if (tree.parent[ME] === id) ctl.send(JSON.stringify({ t: "key", why: "join" }));
  };
  const p = { pc, key, delta, ctl, name, out: null, pendingIce: [], audioReceiver: null };
  if (localStream) for (const t of localStream.getAudioTracks()) pc.addTrack(t, localStream);
  pc.onicecandidate = (e) => e.candidate && signal(id, { candidate: e.candidate.toJSON() });
  pc.ontrack = (e) => {
    if (e.track.kind !== "audio") return;
    p.audioReceiver = e.receiver;
    if (id === tree.speaker) attachSpeakerAudio(e.track, e.receiver);
  };
  peers.set(id, p);
  if (ME < id) {
    (async () => {
      await pc.setLocalDescription(await pc.createOffer({ offerToReceiveAudio: true }));
      signal(id, { sdp: pc.localDescription.toJSON() });
    })();
  }
  return p;
}

// Test plumbing: with a VPN on, mDNS host names of another browser on this Mac do not
// resolve. `mdnsfix=1` points them at 127.0.0.1 (same machine only).
const MDNS = /[0-9a-f-]{36}\.local/g;
function fixMdns(data) {
  if (q.get("mdnsfix") !== "1") return data;
  if (data.sdp)
    return { sdp: { type: data.sdp.type, sdp: data.sdp.sdp.replace(MDNS, "127.0.0.1") } };
  if (data.candidate?.candidate)
    return {
      candidate: {
        ...data.candidate,
        candidate: data.candidate.candidate.replace(MDNS, "127.0.0.1"),
      },
    };
  return data;
}

async function onSignal(from, raw) {
  const data = fixMdns(raw);
  const p = peers.get(from) ?? makePeer(from, from);
  if (data.sdp) {
    await p.pc.setRemoteDescription(data.sdp);
    for (const c of p.pendingIce.splice(0)) await p.pc.addIceCandidate(c).catch(() => {});
    if (data.sdp.type === "offer") {
      await p.pc.setLocalDescription(await p.pc.createAnswer());
      signal(from, { sdp: p.pc.localDescription.toJSON() });
    }
  } else if (data.candidate) {
    if (p.pc.remoteDescription) await p.pc.addIceCandidate(data.candidate).catch(() => {});
    else p.pendingIce.push(data.candidate);
  }
}

function onTree(t) {
  tree = t;
  speakerName = null;
  for (const [id, p] of peers) {
    const isChild = tree.parent[id] === ME;
    if (isChild && !p.out) {
      p.out = new LinkOut(id, p.key, p.delta, (why) => wantKeyUpstream(why));
    } else if (!isChild && p.out) p.out = null;
  }
  const sp = peers.get(tree.speaker);
  if (sp?.audioReceiver) attachSpeakerAudio(sp.audioReceiver.track, sp.audioReceiver);
}

function connect() {
  const events = new EventSource(
    `/events?room=${encodeURIComponent(ROOM)}&id=${encodeURIComponent(ME)}&name=${encodeURIComponent(NAME)}&role=${ROLE}&relays=${q.get("relays") ?? ""}`,
  );
  events.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === "peers") {
      for (const peer of m.peers) {
        if (peer.id !== ME && !peers.has(peer.id)) makePeer(peer.id, peer.name);
        if (peer.role === "speaker") speakerName = peer.name;
        const p = peers.get(peer.id);
        if (p) p.name = peer.name;
      }
      for (const [id, p] of peers) {
        if (!m.peers.some((x) => x.id === id)) {
          p.pc.close();
          peers.delete(id);
        }
      }
    } else if (m.t === "tree") onTree(m);
    else if (m.t === "signal") onSignal(m.from, m.data);
  };
}

// ---------- control ----------
function sendCtl(id, msg) {
  const p = peers.get(id);
  if (p?.ctl.readyState === "open") p.ctl.send(JSON.stringify(msg));
}

let lastKeyUp = -1e9;
function wantKeyUpstream(why) {
  if (encoder) return encoder.requestKey();
  const parent = tree.parent[ME];
  const now = performance.now();
  if (!parent || now - lastKeyUp < 300) return;
  lastKeyUp = now;
  S.keyAsksUp++;
  sendCtl(parent, { t: "key", why });
}

function onControl(from, m) {
  if (m.t === "key") {
    S.keyAsksFromChildren++;
    const p = peers.get(from);
    if (p?.out) p.out.childBroken();
    else wantKeyUpstream("child");
  } else if (m.t === "ping") {
    sendCtl(from, { t: "pong", a: m.a, b: performance.timeOrigin + performance.now() });
  } else if (m.t === "pong") {
    const now = performance.timeOrigin + performance.now();
    const rtt = now - m.a;
    // local - speaker clock, NTP style; keep the sample with the smallest RTT.
    if (!clock.best || rtt < clock.best.rtt) clock.best = { rtt, offset: (m.a + now) / 2 - m.b };
    receiver?.setClockOffset(clock.best.offset);
  }
}
const clock = { best: null };
setInterval(() => {
  if (tree.speaker && tree.speaker !== ME)
    sendCtl(tree.speaker, { t: "ping", a: performance.timeOrigin + performance.now() });
  if (clock.best) clock.best.rtt *= 1.05; // let a newer sample win after a while
}, 1000);

// ---------- frames ----------
function onPiece(from, buf) {
  if (tree.parent[ME] !== from) return; // only from my parent
  let r = reasm.get(from);
  if (!r) reasm.set(from, (r = new Reassembler(800)));
  const frame = r.push(buf);
  if (!frame) return;
  forward(frame);
  ensureReceiver().push(frame);
}

/** Pass a frame on unchanged (same pieces) to my children. */
function forward(frame) {
  if (q.get("forward") === "0") return;
  const t0 = performance.now();
  for (const id of children()) {
    const p = peers.get(id);
    if (p?.out && !cut.active) p.out.send(frame, t0);
  }
  S.forwardMs += performance.now() - t0;
  S.forwarded++;
}
const cut = { active: false };

function ensureReceiver() {
  if (receiver) return receiver;
  const renderer = makeRenderer();
  S.renderPath = renderer.path;
  receiver = new Receiver(renderer, { onBroken: () => wantKeyUpstream("broken") });
  if (clock.best) receiver.setClockOffset(clock.best.offset);
  renderer.track.then((track) => showTile(track));
  return receiver;
}

// ---------- tile (same markup as the app, so the #2562 latency probe works unchanged) ----------
let tileVideo = null;
let speakerAudio = null;
function showTile(videoTrack) {
  const tile = document.createElement("div");
  tile.className = "meet-peer-tile";
  tile.innerHTML = `<div class="meet-peer-tile__media"><video autoplay playsinline></video></div><span class="meet-peer-tile__name"></span>`;
  tile.querySelector(".meet-peer-tile__name").textContent =
    speakerName ?? peers.get(tree.speaker)?.name ?? "speaker";
  tileVideo = tile.querySelector("video");
  tileVideo.srcObject = new MediaStream(speakerAudio ? [videoTrack, speakerAudio] : [videoTrack]);
  document.getElementById("tiles").appendChild(tile);
  void tileVideo.play().catch(() => {});
  watchPresented(tileVideo);
}

function attachSpeakerAudio(track, rtpReceiver) {
  speakerAudio = track;
  if (tileVideo && !tileVideo.srcObject.getAudioTracks().length)
    tileVideo.srcObject.addTrack(track);
  // Chrome only decodes remote audio that plays somewhere.
  const a = new Audio();
  a.srcObject = new MediaStream([track]);
  a.volume = 0.01;
  void a.play().catch(() => {});
  watchAudio(rtpReceiver);
}

/** Audio delay from the WebRTC receiver's stats, fed to the video jitter buffer (lip sync). */
function watchAudio(rtpReceiver) {
  let last = null;
  setInterval(async () => {
    const stats = await rtpReceiver.getStats();
    let jb = null,
      rtt = null;
    stats.forEach((r) => {
      if (r.type === "inbound-rtp" && r.kind === "audio") {
        if (last && r.jitterBufferEmittedCount > last.n)
          jb = ((r.jitterBufferDelay - last.d) / (r.jitterBufferEmittedCount - last.n)) * 1000;
        last = { d: r.jitterBufferDelay, n: r.jitterBufferEmittedCount };
      }
      if (r.type === "candidate-pair" && r.nominated && r.currentRoundTripTime !== undefined)
        rtt = r.currentRoundTripTime * 1000;
    });
    if (jb === null) return;
    const audioDelay = jb + (rtt ?? 0) / 2 + 20; // + one 20 ms packet
    S.audio.push(Math.round(audioDelay));
    if (S.audio.length > 600) S.audio.shift();
    if (SYNC) receiver?.setAudioDelay(audioDelay);
    if (receiver) S.target.push(Math.round(receiver.target));
    // Video slower than audio: hold audio back too (Chrome: jitterBufferTarget).
    if (SYNC && receiver && "jitterBufferTarget" in rtpReceiver) {
      const videoNeed = receiver.target;
      const want = Math.max(0, Math.min(400, videoNeed - (rtt ?? 0) / 2 - 20));
      rtpReceiver.jitterBufferTarget = want > jb + 15 ? want : null;
    }
  }, 1000);
}

/** Freezes as WebRTC counts them: a frame shown for more than max(3 x average, average + 150 ms). */
function watchPresented(video) {
  let lastT = 0;
  let avg = 33;
  const cb = (now) => {
    if (lastT) {
      const d = now - lastT;
      if (d > Math.max(3 * avg, avg + 150)) {
        S.freezes++;
        S.freezeMs += d;
      }
      avg = avg * 0.95 + Math.min(d, 200) * 0.05;
      S.presented.push(Math.round(d));
      if (S.presented.length > 3000) S.presented.shift();
    }
    lastT = now;
    video.requestVideoFrameCallback(cb);
  };
  video.requestVideoFrameCallback(cb);
}

// ---------- speaker ----------
/**
 * `fakecam=1`: a canvas camera with the same wall-clock barcode and beep as
 * e2e/helpers/meet-latency.ts, for browsers we cannot give a fake device
 * (Safari under WebDriver would show a permission prompt).
 */
function fakeCamera() {
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 720;
  const g = canvas.getContext("2d");
  const cols = 8,
    rows = 5,
    cw = canvas.width / 2 / cols,
    ch = canvas.height / 2 / rows;
  let n = 0;
  const draw = () => {
    n++;
    g.fillStyle = `hsl(${(n * 2) % 360} 40% 40%)`;
    g.fillRect(0, 0, canvas.width, canvas.height);
    for (let k = 0; k < 30; k++) {
      g.fillStyle = `hsl(${(k * 47 + n) % 360} 60% 50%)`;
      g.fillRect((k * 97 + n * 4) % canvas.width, 360 + ((k * 53) % 300), 80, 60);
    }
    const ts = Date.now() >>> 0;
    const bytes = [ts >>> 24, (ts >>> 16) & 255, (ts >>> 8) & 255, ts & 255];
    const sum = bytes.reduce((a, b) => a + b, 0) & 255;
    const bits = [];
    for (const byte of [...bytes, sum])
      for (let bit = 7; bit >= 0; bit -= 1) bits.push((byte >> bit) & 1);
    bits.forEach((bit, i) => {
      g.fillStyle = bit ? "#fff" : "#000";
      g.fillRect((i % cols) * cw, Math.floor(i / cols) * ch, cw, ch);
    });
  };
  draw();
  setInterval(draw, 33);
  const stream = canvas.captureStream(30);
  const audio = new AudioContext();
  void audio.resume();
  const tone = audio.createOscillator();
  tone.frequency.value = 880;
  const gain = audio.createGain();
  gain.gain.value = 0;
  const out = audio.createMediaStreamDestination();
  tone.connect(gain).connect(out);
  tone.start();
  setInterval(
    () => gain.gain.setValueAtTime(Date.now() % 1000 < 80 ? 0.8 : 0, audio.currentTime),
    2,
  );
  for (const t of out.stream.getAudioTracks()) stream.addTrack(t);
  return stream;
}

async function startSpeaker() {
  localStream =
    q.get("fakecam") === "1"
      ? fakeCamera()
      : await navigator.mediaDevices.getUserMedia({
          video: { width: 1280, height: 720, frameRate: 30 },
          audio: true,
        });
  encoder = await makeEncoder(
    {
      codec: q.get("codec") ?? "vp8",
      width: Number(q.get("w") ?? 960),
      height: Number(q.get("h") ?? 540),
      bitrate: Number(q.get("kbps") ?? 1200) * 1000,
    },
    (frame) => {
      frame.pieces = toPieces(frame);
      forward(frame);
    },
  );
  S.encoderCfg = encoder.cfg;
  const track = localStream.getVideoTracks()[0];
  const cap = startCapture(track.clone(), (f, wall) => encoder.encode(f, wall));
  S.capturePath = cap.path;
}

window.__dc = {
  S,
  snapshot() {
    const outs = {};
    for (const [id, p] of peers) if (p.out) outs[id] = { ...p.out.stats, queued: p.out.queued() };
    return {
      ...S,
      tree,
      clock: clock.best,
      encoder: encoder ? { ...encoder.stats } : null,
      receiver: receiver
        ? { ...receiver.stats, target: receiver.target, audioDelay: receiver.audioDelay }
        : null,
      outs,
      reasmDropped: [...reasm.values()].reduce((a, r) => a + r.dropped, 0),
    };
  },
  /** Simulated loss on my outgoing links (share of delta pieces dropped). */
  setLoss(rate, childId) {
    for (const [id, p] of peers) if (p.out && (!childId || childId === id)) p.out.lossRate = rate;
  },
  /** Test hook: limit my link to one child (or all) to `kbps`; 0 = off. */
  setRate(kbps, childId) {
    for (const [id, p] of peers) if (p.out && (!childId || childId === id)) p.out.setRate(kbps);
  },
  /** Stop passing frames on for `ms` (a relay outage), then resume. */
  cut(ms) {
    cut.active = true;
    setTimeout(() => {
      cut.active = false;
      for (const p of peers.values()) if (p.out) p.out.needKey = true;
    }, ms);
  },
  resetStats() {
    S.presented = [];
    S.freezes = 0;
    S.freezeMs = 0;
    S.audio = [];
    S.target = [];
  },
  capturePath: capturePath(),
  renderPath: renderPath(),
};

if (ROLE === "speaker") {
  startSpeaker()
    .then(connect)
    .catch((e) => (statusEl.textContent = "speaker failed: " + e));
} else connect();
