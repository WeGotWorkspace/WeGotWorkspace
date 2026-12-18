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
  hidden: null,
};

const CSS = `
#grid-wrap { position: relative; width: 100%; max-width: 480px; }
#grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; height: 72vh; overflow-y: auto; background: #111; padding: 6px; box-sizing: border-box; }
#grid .tile { position: relative; aspect-ratio: var(--tile-aspect, 4 / 5); background: #222; border-radius: 10px; overflow: hidden; }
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
  wrap.append(grid);
  const pip = document.createElement("video");
  pip.id = "pip";
  pip.muted = true;
  pip.playsInline = true;
  pip.autoplay = true;
  pip.srcObject = self;
  wrap.append(pip);
  document.getElementById("remote").replaceChildren(wrap);
  void pip.play().catch(() => {});

  const shownPeers = peers.slice(0, peers.length > maxTiles + 1 ? maxTiles : peers.length);
  const overflow = peers.slice(shownPeers.length);
  const tiles = [];
  shownPeers.forEach((peer, i) => {
    const el = document.createElement("div");
    el.className = `tile${i === speakerIndex ? " speaker" : ""}`;
    const label = document.createElement("div");
    label.className = "name";
    label.textContent = peer.id;
    const t = { peer, el, cls: "hidden", presented: 0, waitingSince: null, video: null, off: cameraOff.has(i), isSpeaker: i === speakerIndex };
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
      el.append(video);
      t.video = video;
      const tick = () => {
        t.presented += 1;
        if (t.waitingSince != null) {
          const ms = Math.round(performance.now() - t.waitingSince);
          t.waitingSince = null;
          ttff.push(ms);
          rec?.({ k: "event", what: "tile-first-frame", peer: peer.id, ms, cls: t.cls });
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
  let changes = 0;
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
      if (was === "hidden") t.waitingSince = performance.now();
    }
  };
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const t = tiles.find((x) => x.el === entry.target);
        if (!t) continue;
        const r = entry.intersectionRatio;
        const cls = r >= 0.9 ? (t.isSpeaker ? "speaker" : "visible") : r > 0 ? "partial" : "hidden";
        apply(t, cls);
      }
    },
    { root: grid, threshold: [0, 0.05, 0.5, 0.9, 1] },
  );
  for (const t of tiles) observer.observe(t.el);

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
        if (t.off || t.cls === "hidden") {
          t.presented = 0;
          continue;
        }
        (out[t.cls] ??= []).push(t.presented);
        t.presented = 0;
      }
      return out;
    },
    ttff,
    get changes() {
      return changes;
    },
    stop() {
      clearInterval(scrollTimer);
      observer.disconnect();
      for (const t of tiles) t.video?.pause();
      document.getElementById("remote").replaceChildren();
    },
  };
}
