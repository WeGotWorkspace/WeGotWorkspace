// Is Safari's AV1 broken in the encoder or in the decoder? (spike #2567)
// Encode the same synthetic frames in Safari and in Chrome, decode each stream in both,
// and score every decode against the encoding browser's own source pixels (640x360 luma).
//   node xcheck.mjs [codec]   (needs serve.mjs on 47567 and Safari remote automation)
const PW =
  process.env.PLAYWRIGHT ??
  "/Users/woutervroege/Sites/sabre-installer/node_modules/.pnpm/playwright@1.65.0/node_modules/playwright/index.mjs";
const { chromium } = await import(PW);
import { spawn } from "node:child_process";
const CODEC = process.argv[2] ?? "av01.0.04M.08";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const W = 640,
  H = 360,
  N = 60,
  FROM = 30;

// Runs in the page (probe.html globals: frameFromCanvas, encCfg, sleep).
const LIB = `
window.__x = {
  b64(u8) { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); },
  unb64(s) { const b = atob(s); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; },
  luma(src, g) { g.drawImage(src, 0, 0, ${W}, ${H}); const d = g.getImageData(0, 0, ${W}, ${H}).data; const y = new Uint8Array(${W * H});
    for (let i = 0, j = 0; j < y.length; i += 4, j++) y[j] = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]); return y; },
  async enc(codec, kbps) {
    const cv = document.createElement("canvas"); cv.width = ${W}; cv.height = ${H}; const g = cv.getContext("2d", { willReadFrequently: true });
    const chunks = []; let cfg = null, err = null;
    const e = new VideoEncoder({ output: (c, m) => { const b = new Uint8Array(c.byteLength); c.copyTo(b); chunks.push({ type: c.type, ts: c.timestamp, d: this.b64(b) }); if (m?.decoderConfig) cfg = m.decoderConfig; }, error: x => { err = String(x); } });
    e.configure({ ...encCfg(codec, ${W}, ${H}), bitrate: kbps * 1000 });
    const src = []; const t0 = performance.now();
    for (let i = 0; i < ${N}; i++) { const f = frameFromCanvas(i, ${W}, ${H}); if (i >= ${FROM}) src.push(this.b64(this.luma(f, g))); e.encode(f, { keyFrame: i === 0 }); f.close();
      await sleep(Math.max(0, t0 + (i + 1) * 33.33 - performance.now())); }
    await e.flush(); e.close();
    const c = cfg ? { codec: cfg.codec, description: cfg.description ? this.b64(new Uint8Array(cfg.description.buffer ?? cfg.description)) : undefined } : { codec };
    return JSON.stringify({ chunks, cfg: c, src, err, bytes: chunks.reduce((a, x) => a + atob(x.d).length, 0) });
  },
  async dec(json) {
    const { chunks, cfg, src } = JSON.parse(json);
    const cv = document.createElement("canvas"); cv.width = ${W}; cv.height = ${H}; const g = cv.getContext("2d", { willReadFrequently: true });
    const out = new Map(); let err = null, fmt = null;
    const d = new VideoDecoder({ output: f => { fmt = f.format + " " + f.codedWidth + "x" + f.codedHeight + " " + JSON.stringify(f.colorSpace?.toJSON?.() ?? {}); out.set(f.timestamp, this.luma(f, g)); f.close(); }, error: x => { err = String(x); } });
    d.configure({ codec: cfg.codec, description: cfg.description ? this.unb64(cfg.description) : undefined });
    for (const c of chunks) d.decode(new EncodedVideoChunk({ type: c.type, timestamp: c.ts, data: this.unb64(c.d) }));
    await d.flush(); d.close();
    const ps = []; let same = 0, prev = null;
    for (let i = ${FROM}; i < ${N}; i++) {
      const y = out.get(i * 33333); if (!y) continue; const s = this.unb64(src[i - ${FROM}]);
      let m = 0; for (let k = 0; k < y.length; k++) { const e = y[k] - s[k]; m += e * e; } m /= y.length; ps.push(m ? 10 * Math.log10(65025 / m) : 99);
      if (prev) { let diff = 0; for (let k = 0; k < y.length; k += 97) diff += Math.abs(y[k] - prev[k]); if (diff === 0) same++; } prev = y;
    }
    return JSON.stringify({ decoded: out.size, psnr: ps.length ? +(ps.reduce((a, b) => a + b, 0) / ps.length).toFixed(2) : null, sameAsPrevious: same, fmt, err });
  },
};
return true;`;

const driver = spawn("safaridriver", ["-p", "4736"]);
await sleep(1500);
const wd = async (m, p, b) =>
  (
    await fetch(`http://127.0.0.1:4736${p}`, {
      method: m,
      headers: { "content-type": "application/json" },
      body: b ? JSON.stringify(b) : undefined,
    })
  ).json();
const sess = await wd("POST", "/session", {
  capabilities: { alwaysMatch: { browserName: "safari" } },
});
const sid = sess.value?.sessionId;
if (!sid) {
  console.error("no Safari session", JSON.stringify(sess).slice(0, 300));
  driver.kill();
  process.exit(1);
}
const browser = await chromium.launch();
try {
  await wd("POST", `/session/${sid}/url`, { url: "http://127.0.0.1:47567/" });
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:47567/");
  const safari = async (expr) =>
    (
      await wd("POST", `/session/${sid}/execute/async`, {
        script: `const done = arguments[arguments.length - 1]; (async () => { ${expr} })().then(done, e => done("ERR " + e));`,
        args: [],
      })
    ).value;
  await safari(LIB);
  await page.evaluate((lib) => new Function(lib)(), LIB);
  const rows = [];
  for (const kbps of [300, 900]) {
    const sEnc = await safari(`return await window.__x.enc(${JSON.stringify(CODEC)}, ${kbps})`);
    const cEnc = await page.evaluate(([c, k]) => window.__x.enc(c, k), [CODEC, kbps]);
    for (const [encBy, json] of [
      ["safari", sEnc],
      ["chrome", cEnc],
    ]) {
      const meta = JSON.parse(json);
      const kb = Math.round((meta.bytes * 8) / (N / 30) / 1000);
      const bySafari = JSON.parse(
        await safari(`return await window.__x.dec(${JSON.stringify(json)})`),
      );
      const byChrome = JSON.parse(await page.evaluate((j) => window.__x.dec(j), json));
      rows.push({
        kbps,
        encBy,
        actualKbps: kb,
        encErr: meta.err,
        decSafari: bySafari.psnr,
        safariStale: bySafari.sameAsPrevious,
        decChrome: byChrome.psnr,
        chromeStale: byChrome.sameAsPrevious,
      });
      console.log(
        JSON.stringify(rows.at(-1)),
        "| safari fmt",
        bySafari.fmt,
        bySafari.err ?? "",
        "| chrome fmt",
        byChrome.fmt,
        byChrome.err ?? "",
      );
    }
  }
  console.table(rows);
} finally {
  await wd("DELETE", `/session/${sid}`).catch(() => {});
  driver.kill();
  await browser.close();
}
