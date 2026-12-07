// Cost of a second encode at the speaker (spike #2567). One Chromium, fake camera at
// 960x540/30 fps, encoders fed from MediaStreamTrackProcessor like the prototype.
// Phases of 15 s: nothing, VP8, AV1, VP9, VP8+AV1, VP8+VP9. Browser CPU per phase via CDP.
//   node dual-encode.mjs [headed]
const PW =
  process.env.PLAYWRIGHT ??
  "/Users/woutervroege/Sites/sabre-installer/node_modules/.pnpm/playwright@1.65.0/node_modules/playwright/index.mjs";
const { chromium } = await import(PW);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({
  headless: process.argv[2] !== "headed",
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream=fps=30"],
});
const page = await (await browser.newContext()).newPage();
await page.goto("http://127.0.0.1:47567/");
const cdp = await browser.newBrowserCDPSession();
const cpu = async () =>
  (await cdp.send("SystemInfo.getProcessInfo")).processInfo.reduce((a, x) => a + x.cpuTime, 0);

await page.evaluate(async () => {
  const s = await navigator.mediaDevices.getUserMedia({
    video: { width: 960, height: 540, frameRate: 30 },
  });
  const reader = new MediaStreamTrackProcessor({
    track: s.getVideoTracks()[0],
  }).readable.getReader();
  const W = (window.__w = { encs: [], stats: {} });
  W.set = (codecs) => {
    for (const e of W.encs) e.enc.close();
    W.encs = codecs.map((codec) => {
      const st = (W.stats[codec] = { out: 0, bytes: 0, err: null, hw: null });
      const enc = new VideoEncoder({
        output: (c) => {
          st.out++;
          st.bytes += c.byteLength;
        },
        error: (e) => {
          st.err = String(e);
        },
      });
      const cfg = {
        codec,
        width: 960,
        height: 540,
        bitrate: 1_200_000,
        framerate: 30,
        latencyMode: "realtime",
        scalabilityMode: "L1T3",
      };
      enc.configure(cfg);
      return { enc, codec };
    });
  };
  (async () => {
    let n = 0;
    for (;;) {
      const { value: f } = await reader.read();
      for (const e of W.encs)
        if (e.enc.state === "configured" && e.enc.encodeQueueSize < 3)
          e.enc.encode(f, { keyFrame: n % 300 === 0 });
      f.close();
      n++;
    }
  })();
});
const phases = [
  [],
  ["vp8"],
  ["av01.0.04M.08"],
  ["vp09.00.10.08"],
  ["avc1.42001f"],
  ["vp8", "av01.0.04M.08"],
  ["vp8", "vp09.00.10.08"],
];
const rows = [];
for (const codecs of phases) {
  await page.evaluate((c) => window.__w.set(c), codecs);
  await sleep(3000);
  const s0 = await page.evaluate(() => JSON.parse(JSON.stringify(window.__w.stats)));
  const c0 = await cpu();
  await sleep(15000);
  const c1 = await cpu();
  const s1 = await page.evaluate(() => JSON.parse(JSON.stringify(window.__w.stats)));
  rows.push({
    encoders: codecs.join(" + ") || "(none: capture only)",
    cpuMsPerS: Math.round(((c1 - c0) * 1000) / 15),
    fps: codecs.map((c) => +((s1[c].out - s0[c].out) / 15).toFixed(1)).join(" / "),
    kbps: codecs.map((c) => Math.round(((s1[c].bytes - s0[c].bytes) * 8) / 15 / 1000)).join(" / "),
    errors:
      codecs
        .map((c) => s1[c].err)
        .filter(Boolean)
        .join("; ") || undefined,
  });
  console.log(JSON.stringify(rows.at(-1)));
}
console.table(rows);
await browser.close();
