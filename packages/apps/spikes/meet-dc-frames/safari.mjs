// Safari in the data-channel frames harness (spike #2567). Real Safari through safaridriver
// (Develop > Allow Remote Automation), the others headless Chromium.
//
//   node packages/apps/spikes/meet-dc-frames/safari.mjs viewer   # Safari is a child of a Chromium relay
//   node packages/apps/spikes/meet-dc-frames/safari.mjs speaker  # Safari encodes (canvas camera + beep)
//   node packages/apps/spikes/meet-dc-frames/safari.mjs relay    # Safari passes frames on to two Chromium children
//
// Keep the Safari window in view: Safari pauses a covered window.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  latencyInit,
  percentile,
  startLatencyProbe,
  stopLatencyProbe,
} from "../../e2e/helpers/meet-latency.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const MODE = process.argv[2] ?? "viewer";
const PORT = 47591;
const PW =
  process.env.PLAYWRIGHT ??
  "/Users/woutervroege/Sites/sabre-installer/node_modules/.pnpm/playwright@1.65.0/node_modules/playwright/index.mjs";
const { chromium } = await import(PW);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WINDOW_MS = 20_000;

const server = spawn(process.execPath, [path.join(here, "server.mjs"), String(PORT)], {
  stdio: "ignore",
});
const driver = spawn("safaridriver", ["-p", "4735"]);
await sleep(1500);
const wd = async (method, p, body) =>
  (
    await fetch(`http://127.0.0.1:4735${p}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    })
  ).json();
const room = `s${Date.now().toString(36)}`;
const base = `http://127.0.0.1:${PORT}/?room=${room}&relays=1&mdnsfix=1&codec=${process.env.CODEC ?? "vp8"}`;

const chromes = [];
let sid = null;
try {
  const session = await wd("POST", "/session", {
    capabilities: { alwaysMatch: { browserName: "safari" } },
  });
  sid = session.value?.sessionId;
  if (!sid) throw new Error("no Safari session: " + JSON.stringify(session).slice(0, 300));
  const exec = async (script, args = []) =>
    (await wd("POST", `/session/${sid}/execute/sync`, { script, args })).value;

  // Roles: speaker hint-1, relay hint-2, viewers hint-3/4. One of them is Safari.
  const safariRole = { viewer: 4, speaker: 1, relay: 2 }[MODE];
  const roles = { 1: "speaker", 2: "relay", 3: "viewer", 4: "viewer" };
  for (let i = 1; i <= 4; i++) {
    const url = `${base}&id=hint-${i}&name=Hint%20${i}&role=${roles[i]}${i === 1 && i === safariRole ? "&fakecam=1" : ""}`;
    if (i === safariRole) {
      await wd("POST", `/session/${sid}/url`, { url });
    } else {
      const browser = await chromium.launch({
        args: [
          "--use-fake-ui-for-media-stream",
          "--use-fake-device-for-media-stream",
          "--autoplay-policy=no-user-gesture-required",
        ],
      });
      const context = await browser.newContext({ viewport: { width: 1100, height: 760 } });
      await latencyInit(i === 1)(context);
      const page = await context.newPage();
      await page.goto(url);
      chromes.push({ i, browser, page });
    }
    await sleep(500);
  }
  const t0 = Date.now();
  const safariSnap = () =>
    exec("return window.__dc && JSON.stringify(window.__dc.snapshot())").then((s) =>
      s ? JSON.parse(s) : null,
    );
  for (;;) {
    const c = await Promise.all(
      chromes
        .filter((x) => x.i !== 1)
        .map((x) => x.page.evaluate(() => window.__dc.snapshot().receiver?.shown ?? 0)),
    );
    const s = safariRole === 1 ? 999 : ((await safariSnap())?.receiver?.shown ?? 0);
    if (c.every((n) => n > 30) && s > 30) break;
    if (Date.now() - t0 > 45_000) throw new Error(`no video: chrome ${c} safari ${s}`);
    await sleep(1000);
  }
  console.log(`video everywhere after ${Date.now() - t0} ms`);
  await sleep(8000);

  // Safari viewer: the same barcode + beep sampling as e2e/helpers/meet-latency.ts (copied: that
  // helper drives Playwright pages, Safari is driven through WebDriver).
  if (safariRole !== 1) {
    await exec(`
      window.__dc.resetStats();
      const S = { video: [], audio: [] }; window.__lat = S;
      const video = document.querySelector('.meet-peer-tile video');
      const c = document.createElement('canvas'); c.width = 160; c.height = 100;
      const g = c.getContext('2d', { willReadFrequently: true });
      let n = 0;
      const cb = (now, meta) => {
        if (++n % 3 === 0) {
          g.drawImage(video, 0, 0, 160, 100);
          const d = g.getImageData(0, 0, 80, 50).data; const b = [0,0,0,0,0];
          for (let i = 0; i < 40; i++) { const x = (i % 8) * 10 + 5, y = Math.floor(i / 8) * 10 + 5, at = (y * 80 + x) * 4;
            const l = 0.299 * d[at] + 0.587 * d[at + 1] + 0.114 * d[at + 2]; b[i >> 3] = (b[i >> 3] << 1) | (l > 128 ? 1 : 0); }
          if (((b[0] + b[1] + b[2] + b[3]) & 255) === b[4]) {
            const ts = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
            const delay = ((Math.round(performance.timeOrigin + meta.expectedDisplayTime) >>> 0) - ts) >>> 0;
            if (delay < 5000) S.video.push(delay);
          }
        }
        video.requestVideoFrameCallback(cb);
      };
      video.requestVideoFrameCallback(cb);
      const track = video.srcObject.getAudioTracks()[0];
      if (track) {
        const ac = new AudioContext(); ac.resume(); const an = ac.createAnalyser(); an.fftSize = 256;
        ac.createMediaStreamSource(new MediaStream([track])).connect(an);
        const buf = new Float32Array(256); let loud = 0;
        setInterval(() => { an.getFloatTimeDomainData(buf); let p = 0; for (const v of buf) p += v * v;
          const now = Date.now(); if (Math.sqrt(p / 256) < 0.05) return; if (now - loud > 400) S.audio.push(now % 1000); loud = now; }, 10);
      }
      return true;`);
  }
  for (const c of chromes.filter((x) => x.i !== 1)) {
    await c.page.evaluate(() => window.__dc.resetStats());
    await startLatencyProbe(c.page, "Hint 1");
  }
  const s0 = await safariSnap();
  await sleep(WINDOW_MS);
  const s1 = await safariSnap();
  const visibility = await exec("return document.visibilityState");
  const lat = safariRole !== 1 ? await exec("return window.__lat") : null;
  const rows = [];
  for (const c of chromes.filter((x) => x.i !== 1)) {
    const l = await stopLatencyProbe(c.page);
    const s = await c.page.evaluate(() => window.__dc.snapshot());
    rows.push({
      who: `hint-${c.i} chrome`,
      parent: s.tree.parent[`hint-${c.i}`],
      fps: +(s.presented.length / (WINDOW_MS / 1000)).toFixed(1),
      freezes: s.freezes,
      videoP50: percentile(l.video, 50),
      videoP95: percentile(l.video, 95),
      audioP50: percentile(l.audio, 50),
      n: l.video.length,
    });
  }
  if (lat) {
    rows.push({
      who: `hint-${safariRole} SAFARI`,
      parent: s1.tree.parent[`hint-${safariRole}`],
      fps: +(s1.presented.length / (WINDOW_MS / 1000)).toFixed(1),
      freezes: s1.freezes,
      videoP50: percentile(lat.video, 50),
      videoP95: percentile(lat.video, 95),
      audioP50: percentile(lat.audio, 50),
      n: lat.video.length,
    });
  }
  const out = {
    mode: MODE,
    room,
    visibility,
    safari: {
      ua: s1.ua,
      capturePath: s1.capturePath,
      renderPath: s1.renderPath,
      encoderCfg: s1.encoderCfg,
      encoder: s1.encoder,
      receiver: s1.receiver,
      outs: s1.outs,
      target: s1.target.slice(-5),
      audioEst: s1.audio.slice(-5),
      forwardMs: s1.forwardMs - (s0?.forwardMs ?? 0),
    },
    rows,
  };
  fs.mkdirSync(path.join(here, "results"), { recursive: true });
  const file = path.join(here, "results", `safari-${MODE}-${room}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 1));
  console.table(rows);
  console.log(JSON.stringify(out.safari, null, 1).slice(0, 2500));
  console.log("safari visibility at end:", visibility, "written", file);
} finally {
  if (sid) await wd("DELETE", `/session/${sid}`).catch(() => {});
  driver.kill();
  for (const c of chromes) await c.browser.close().catch(() => {});
  server.kill();
}
