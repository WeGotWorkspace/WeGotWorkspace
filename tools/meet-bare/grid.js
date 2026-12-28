// Bare lab, "layout" variant of the phone page (dev only; plain DOM and CSS,
// no framework, no app code). Roughly the app's phone call layout:
// - a 2-column grid in a scroller: 2 rows of full tiles fit, the third row
//   shows partly; tiles scroll in and out of view;
// - up to `maxTiles` participant tiles, then one overflow tile with an avatar
//   stack "+N" for everyone else (no video);
// - self as a small picture-in-picture; the active speaker outlined;
// - a camera-off participant shows an avatar; tiles are filled (cover, the
//   video cropped) with one tile aspect for everyone (opts.aspect "1/1" or "4/5").
// What each tile gets follows what the user sees (IntersectionObserver):
// fully in view → visible (360p/15), partly → partial (180p/10), out of view
// → hidden (the bot stops sending), the speaker in view → 540p/15.
// When a tile comes into view it logs the time until its first frame.

const CLASSES = {
  speaker: { height: 540, fps: 15, maxBitrate: 1_200_000 },
  visible: { height: 360, fps: 15, maxBitrate: 500_000 },
  partial: { height: 180, fps: 10, maxBitrate: 150_000 },
  // opts.prefetch: the row just below view already gets a small stream, so
  // scrolling it in only swaps quality.
  prefetch: { height: 90, fps: 5, maxBitrate: 60_000 },
  hidden: null,
};

const CSS = `
#grid-wrap { position: relative; width: 100%; max-width: 480px; }
#grid { display: grid; grid-template-columns: 1fr 1fr; grid-auto-rows: max-content; align-content: start; gap: 6px; height: 72vh; overflow-y: auto; background: #111; padding: 6px; box-sizing: border-box; }
#grid .tile { position: relative; align-self: start; aspect-ratio: var(--tile-aspect, 4 / 5); background: #222; border-radius: 10px; overflow: hidden; }
#grid .tile video { width: 100%; height: 100%; object-fit: cover; background: #000; }
#grid .tile.speaker { outline: 3px solid #22c55e; outline-offset: -3px; }
#grid .tile .name { position: absolute; left: 6px; bottom: 6px; color: #fff; font: 12px sans-serif; background: #0008; padding: 1px 5px; border-radius: 4px; }
#grid .avatar, #grid .stack span { display: grid; place-items: center; border-radius: 50%; background: #475569; color: #fff; font: 600 20px sans-serif; }
#grid .avatar { position: absolute; inset: 0; margin: auto; width: 64px; height: 64px; }
#grid .stack { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; }
#grid .stack span { width: 40px; height: 40px; margin-left: -10px; border: 2px solid #222; font-size: 14px; }
#grid .more { position: absolute; bottom: 14px; width: 100%; text-align: center; color: #fff; font: 600 16px sans-serif; }
#pip { position: absolute; right: 12px; bottom: 12px; width: 25%; aspect-ratio: 3 / 4; object-fit: cover; border-radius: 8px; border: 2px solid #fff; background: #000; }
`;

/**
 * @param {object} o
 * @param {Array} o.peers recv peers in order ({ id, tile: { track } })
 * @param {MediaStream} o.self own camera stream (PiP)
 * @param {(peer, cls) => void} o.setClass tell the bot what to send (null = stop)
 * @param {object} o.opts { maxTiles = 7, speaker = 0, cameraOff = [], scrollEveryS = 0 }
 */
// One-factor cost switches (opts): fit "contain"; plain (no radius, outline,
// label backgrounds); pip false; labels false.
const PLAIN = `#grid .tile, #grid .tile .name, #pip { border-radius: 0 !important; } #grid .tile.speaker { outline: none !important; } #grid .tile .name { background: none !important; } #pip { border: 0 !important; }`;

export function startGrid({ peers, self, setClass, opts = {}, rec }) {
  const maxTiles = opts.maxTiles ?? 7;
  const speakerIndex = opts.speaker ?? 0;
  const cameraOff = new Set(opts.cameraOff ?? []);
  if (!document.getElementById("grid-css")) {
    const style = document.createElement("style");
    style.id = "grid-css";
    style.textContent = CSS;
    document.head.append(style);
  }
  const wrap = document.createElement("div");
  wrap.id = "grid-wrap";
  const grid = document.createElement("div");
  grid.id = "grid";
  grid.style.setProperty("--tile-aspect", (opts.aspect ?? "4/5").replace("/", " / "));
  const extra = document.createElement("style");
  extra.textContent = [
    opts.fit === "contain" ? "#grid .tile video { object-fit: contain !important; }" : "",
    opts.plain ? PLAIN : "",
    opts.labels === false ? "#grid .tile .name { display: none; }" : "",
    opts.avatarUntilFrame ? "#grid .tile.waiting video { visibility: hidden; } #grid .tile .avatar.under { z-index: 0; } #grid .tile video { position: relative; z-index: 1; }" : "",
  ].join("\n");
  wrap.append(extra);
  wrap.append(grid);
  const pip = document.createElement("video");
  pip.id = "pip";
  pip.muted = true;
  pip.playsInline = true;
  pip.autoplay = true;
  pip.srcObject = self;
  if (opts.pip !== false) wrap.append(pip);
  document.getElementById("remote").replaceChildren(wrap);
  // The whole grid on screen, as in the app (the page's camera check sits above it).
  wrap.scrollIntoView({ block: "end" });
  if (opts.pip !== false) void pip.play().catch(() => {});

  const shownPeers = peers.slice(0, peers.length > maxTiles + 1 ? maxTiles : peers.length);
  const overflow = peers.slice(shownPeers.length);
  const tiles = [];
  shownPeers.forEach((peer, i) => {
    const el = document.createElement("div");
    el.className = `tile${i === speakerIndex ? " speaker" : ""}`;
    const label = document.createElement("div");
    label.className = "name";
    label.textContent = peer.id;
    const t = { peer, el, cls: null, presented: 0, waitingSince: null, video: null, off: cameraOff.has(i), isSpeaker: i === speakerIndex };
    if (t.off) {
      const avatar = document.createElement("div");
      avatar.className = "avatar";
      avatar.textContent = peer.id.slice(-2).toUpperCase();
      el.append(avatar);
    } else {
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.autoplay = true;
      video.srcObject = new MediaStream([peer.tile.track]);
      if (opts.avatarUntilFrame) {
        const avatar = document.createElement("div");
        avatar.className = "avatar under";
        avatar.textContent = peer.id.slice(-2).toUpperCase();
        el.append(avatar);
        el.classList.add("waiting");
      }
      el.append(video);
      t.video = video;
      const tick = (now, meta) => {
        t.presented += 1;
        if (t.waitingSince != null) {
          const ms = Math.round(performance.now() - t.waitingSince);
          t.waitingSince = null;
          el.classList.remove("waiting");
          ttff.push(ms);
          const split = t.split;
          t.split = null;
          if (split) splits.push({ pkt: split.pkt, dec: split.dec, shown: ms });
          rec?.({ k: "event", what: "tile-first-frame", peer: peer.id, ms, cls: t.cls, pkt: split?.pkt, dec: split?.dec });
        }
        // Quality swap (prefetch → visible): time until a frame at the new size shows.
        if (t.upgradeSince != null && meta?.height >= t.upgradeHeight * 0.9) {
          const ms = Math.round(performance.now() - t.upgradeSince);
          t.upgradeSince = null;
          upgrades.push(ms);
          rec?.({ k: "event", what: "tile-upgrade", peer: peer.id, ms, height: meta.height });
        }
        video.requestVideoFrameCallback(tick);
      };
      video.requestVideoFrameCallback(tick);
    }
    el.append(label);
    grid.append(el);
    tiles.push(t);
  });
  if (overflow.length) {
    const el = document.createElement("div");
    el.className = "tile";
    const stack = document.createElement("div");
    stack.className = "stack";
    for (const peer of overflow.slice(0, 3)) {
      const a = document.createElement("span");
      a.textContent = peer.id.slice(-2).toUpperCase();
      stack.append(a);
    }
    const more = document.createElement("div");
    more.className = "more";
    more.textContent = `+${overflow.length}`;
    el.append(stack, more);
    grid.append(el);
  }
  // Everyone in the overflow: no video at all.
  for (const peer of overflow) setClass(peer, null);

  const ttff = [];
  const splits = [];
  const upgrades = [];
  let changes = 0;
  // Split time-to-first-frame: signal sent → first packet → first decoded
  // frame (getStats polled every 50 ms) → first shown frame (rVFC).
  const trackSplit = async (t) => {
    const receiver = t.peer.pc?.getReceivers().find((r) => r.track === t.peer.tile.track);
    if (!receiver) return;
    const read = async () => {
      for (const s of (await receiver.getStats()).values()) if (s.type === "inbound-rtp") return s;
      return null;
    };
    const start = performance.now();
    const base = await read();
    const split = { pkt: null, dec: null };
    t.split = split;
    while (performance.now() - start < 5000 && t.cls !== "hidden") {
      const s = await read();
      const ms = Math.round(performance.now() - start);
      if (split.pkt == null && s && (s.packetsReceived ?? 0) > (base?.packetsReceived ?? 0)) split.pkt = ms;
      if (split.dec == null && s && (s.framesDecoded ?? 0) > (base?.framesDecoded ?? 0)) split.dec = ms;
      if (split.pkt != null && split.dec != null) return;
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const apply = (t, cls) => {
    if (t.cls === cls) return;
    const was = t.cls;
    t.cls = cls;
    changes += 1;
    if (t.off) return setClass(t.peer, null);
    setClass(t.peer, CLASSES[cls]);
    if (cls === "hidden") {
      t.video?.pause();
      t.waitingSince = null;
    } else {
      void t.video?.play().catch(() => {});
      if (was === "hidden") {
        t.waitingSince = performance.now();
        if (opts.avatarUntilFrame) t.el.classList.add("waiting");
        void trackSplit(t);
      } else if (was === "prefetch" && CLASSES[cls].height > CLASSES.prefetch.height) {
        t.upgradeSince = performance.now();
        t.upgradeHeight = CLASSES[cls].height;
      }
    }
  };
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const t = tiles.find((x) => x.el === entry.target);
        if (!t) continue;
        t.ratio = entry.intersectionRatio;
        decide(t);
      }
    },
    { root: grid, threshold: [0, 0.05, 0.5, 0.9, 1] },
  );
  const decide = (t) => {
    const r = t.ratio ?? 0;
    const cls = r >= 0.9 ? (t.isSpeaker ? "speaker" : "visible") : r > 0 ? "partial" : opts.prefetch && t.near ? "prefetch" : "hidden";
    apply(t, cls);
  };
  for (const t of tiles) observer.observe(t.el);
  // Prefetch: a second observer with the root grown by one screen below.
  const nearObserver = opts.prefetch
    ? new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const t = tiles.find((x) => x.el === entry.target);
            if (!t) continue;
            t.near = entry.isIntersecting;
            decide(t);
          }
        },
        { root: grid, rootMargin: "0px 0px 60% 0px", threshold: [0] },
      )
    : null;
  if (nearObserver) for (const t of tiles) nearObserver.observe(t.el);

  // Scroll like a user: one row down every `scrollEveryS`, back up at the end.
  let scrollTimer = null;
  if (opts.scrollEveryS) {
    let dir = 1;
    scrollTimer = setInterval(() => {
      const row = (tiles[0]?.el.getBoundingClientRect().height ?? 200) + 6;
      if (grid.scrollTop + grid.clientHeight >= grid.scrollHeight - 2) dir = -1;
      if (grid.scrollTop <= 0) dir = 1;
      grid.scrollBy({ top: dir * row, behavior: "smooth" });
    }, opts.scrollEveryS * 1000);
  }

  return {
    /** Frames presented per tile class since the last call (fps when called once a second). */
    take() {
      const out = {};
      for (const t of tiles) {
        if (t.off || !t.cls || t.cls === "hidden") {
          t.presented = 0;
          continue;
        }
        (out[t.cls] ??= []).push(t.presented);
        t.presented = 0;
      }
      return out;
    },
    ttff,
    splits,
    upgrades,
    get changes() {
      return changes;
    },
    stop() {
      clearInterval(scrollTimer);
      observer.disconnect();
      nearObserver?.disconnect();
      for (const t of tiles) t.video?.pause();
      document.getElementById("remote").replaceChildren();
    },
  };
}
