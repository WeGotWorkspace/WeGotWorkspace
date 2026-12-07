// Measurement runner for the data-channel frames spike (#2567). Not product code.
//
//   node packages/apps/spikes/meet-dc-frames/measure.mjs
//
// One headless Chromium per participant (so CPU can be read per participant through
// CDP SystemInfo.getProcessInfo). "Hint 1" is the speaker with the barcode camera and
// the beep microphone from e2e/helpers/meet-latency.ts (imported unchanged); everyone
// else shows the speaker. The latency probe is the same one #2562 uses.
//
// Env: PEOPLE (6), RELAYS (2), CODEC (vp8), KBPS (1200), W/H (960/540), SYNC (1),
//      SETTLE_S (15), WINDOW_S (20), SCENARIOS (loss,slow,cut), OUT (results dir),
//      PLAYWRIGHT (path to playwright's index.mjs), REQUIRE_AC (1).
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  latencyInit,
  percentile,
  startLatencyProbe,
  stopLatencyProbe,
} from "../../e2e/helpers/meet-latency.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const env = (k, d) => process.env[k] ?? d;
const PEOPLE = Number(env("PEOPLE", 6));
const RELAYS = Number(env("RELAYS", 2));
const SETTLE_MS = Number(env("SETTLE_S", 15)) * 1000;
const WINDOW_MS = Number(env("WINDOW_S", 20)) * 1000;
const SCENARIOS = env("SCENARIOS", "loss,slow,cut").split(",").filter(Boolean);
const PORT = 47590;
const OUT = env("OUT", path.join(here, "results"));
const PW = env(
  "PLAYWRIGHT",
  "/Users/woutervroege/Sites/sabre-installer/node_modules/.pnpm/playwright@1.65.0/node_modules/playwright/index.mjs",
);
const { chromium } = await import(PW);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function battery() {
  const out = execFileSync("pmset", ["-g", "batt"]).toString();
  const pct = Number(/(\d+)%/.exec(out)?.[1] ?? -1);
  return {
    pct,
    charging: /AC Power/.test(out) && !/discharging/.test(out),
    raw: out.split("\n")[1]?.trim(),
  };
}
const bat0 = battery();
if (env("REQUIRE_AC", "1") === "1" && !bat0.charging) {
  console.error("Not on AC power / not charging:", bat0.raw);
  process.exit(3);
}

const server = spawn(process.execPath, [path.join(here, "server.mjs"), String(PORT)], {
  stdio: ["ignore", "pipe", "inherit"],
});
await sleep(800);
const room = `r${Date.now().toString(36)}`;
const q = new URLSearchParams({
  room,
  relays: String(RELAYS),
  codec: env("CODEC", "vp8"),
  kbps: env("KBPS", "1200"),
  w: env("W", "960"),
  h: env("H", "540"),
  sync: env("SYNC", "1"),
});

const people = [];
try {
  for (let i = 1; i <= PEOPLE; i++) {
    const role = i === 1 ? "speaker" : i <= 1 + RELAYS ? "relay" : "viewer";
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
    page.on("console", (m) => m.type() === "error" && console.log(`[hint-${i}]`, m.text()));
    const cdp = await browser.newBrowserCDPSession();
    const id = `hint-${i}`;
    await page.goto(
      `http://127.0.0.1:${PORT}/?${q}&id=${id}&name=${encodeURIComponent(`Hint ${i}`)}&role=${role}`,
    );
    people.push({ i, id, role, browser, page, cdp });
    await sleep(300);
  }

  // Everyone shows the speaker.
  const t0 = Date.now();
  for (;;) {
    const shown = await Promise.all(
      people
        .slice(1)
        .map((p) => p.page.evaluate(() => window.__dc.snapshot().receiver?.shown ?? 0)),
    );
    if (shown.every((n) => n > 30)) break;
    if (Date.now() - t0 > 45_000) {
      for (const p of people) {
        console.log(
          p.id,
          await p.page.evaluate(
            () =>
              document.getElementById("status").textContent +
              " | pcs " +
              JSON.stringify([...document.querySelectorAll("x")].length),
          ),
        );
      }
      throw new Error(`not everyone shows video: ${shown}`);
    }
    await sleep(1000);
  }
  console.log(
    `all ${PEOPLE - 1} viewers show video after ${Date.now() - t0} ms; settling ${SETTLE_MS / 1000} s`,
  );
  await sleep(SETTLE_MS);

  const cpu = async (p) => {
    const { processInfo } = await p.cdp.send("SystemInfo.getProcessInfo");
    return processInfo.reduce((a, x) => a + x.cpuTime, 0);
  };
  const snap = (p) => p.page.evaluate(() => window.__dc.snapshot());

  async function window_(label, during) {
    for (const p of people) await p.page.evaluate(() => window.__dc.resetStats());
    for (const p of people.slice(1)) await startLatencyProbe(p.page, "Hint 1");
    const cpu0 = await Promise.all(people.map(cpu));
    const s0 = await Promise.all(people.map(snap));
    const load0 = os.loadavg()[0];
    const w0 = Date.now();
    if (during) await during();
    await sleep(Math.max(0, WINDOW_MS - (Date.now() - w0)));
    const secs = (Date.now() - w0) / 1000;
    const cpu1 = await Promise.all(people.map(cpu));
    const s1 = await Promise.all(people.map(snap));
    const lat = [];
    for (const p of people.slice(1)) lat.push(await stopLatencyProbe(p.page));
    return { label, secs, load: [load0, os.loadavg()[0]], cpu0, cpu1, s0, s1, lat };
  }

  function summarize(w) {
    const rows = people.map((p, k) => {
      const a = w.s0[k],
        b = w.s1[k];
      const outKbps = Object.keys(b.outs).reduce(
        (sum, id) => sum + ((b.outs[id].bytes - (a.outs[id]?.bytes ?? 0)) * 8) / 1000 / w.secs,
        0,
      );
      const r0 = a.receiver ?? {},
        r1 = b.receiver ?? {};
      const lat = k > 0 ? w.lat[k - 1] : null;
      const shown = (r1.shown ?? 0) - (r0.shown ?? 0);
      return {
        who: p.id,
        role: p.role,
        parent: b.tree.parent[p.id] ?? "-",
        cpuMsPerS: Math.round(((w.cpu1[k] - w.cpu0[k]) * 1000) / w.secs),
        outKbps: Math.round(outKbps),
        encodeMsPerS: b.encoder
          ? Math.round((b.encoder.encodeMs - a.encoder.encodeMs) / w.secs)
          : null,
        decodeMsPerS: b.receiver ? Math.round((r1.decodeMs - r0.decodeMs) / w.secs) : null,
        forwardMsPerS: Math.round(((b.forwardMs - a.forwardMs) / w.secs) * 10) / 10,
        fps: Math.round((shown / w.secs) * 10) / 10,
        freezes: b.freezes,
        freezeMs: Math.round(b.freezeMs),
        maxGapMs: b.presented.length ? Math.max(...b.presented) : null,
        broken: (r1.broken ?? 0) - (r0.broken ?? 0),
        recoveriesMs: (r1.recoveries ?? []).slice((r0.recoveries ?? []).length),
        keyAsksUp: b.keyAsksUp - a.keyAsksUp,
        skipped: Object.values(b.outs)
          .map((o) => o.skipped.join("/"))
          .join(" "),
        lostSim:
          Object.values(b.outs).reduce((s, o) => s + o.lostSim, 0) -
          Object.values(a.outs).reduce((s, o) => s + o.lostSim, 0),
        target: b.target.length ? percentile(b.target, 50) : null,
        audioEst: b.audio.length ? percentile(b.audio, 50) : null,
        videoP50: lat ? percentile(lat.video, 50) : null,
        videoP95: lat ? percentile(lat.video, 95) : null,
        audioP50: lat ? percentile(lat.audio, 50) : null,
        videoN: lat ? lat.video.length : null,
        keys: b.encoder ? b.encoder.keys - a.encoder.keys : null,
        tl: b.encoder ? b.encoder.tl.map((n, l) => n - a.encoder.tl[l]).join("/") : null,
        encDropped: b.encoder ? b.encoder.dropped - a.encoder.dropped : null,
      };
    });
    const viewers = rows.slice(1);
    const group = (pred) => {
      const g = viewers.filter(pred);
      const ids = g.map((r) => r.who);
      const samples = w.lat.filter((_, k) => ids.includes(people[k + 1].id));
      const v = samples.flatMap((s) => s.video);
      const lip = g
        .filter((r) => r.videoP50 !== null && r.audioP50 !== null)
        .map((r) => r.videoP50 - r.audioP50);
      return {
        viewers: g.length,
        p50: percentile(v, 50),
        p95: percentile(v, 95),
        frames: v.length,
        audioP50: percentile(
          samples.flatMap((s) => s.audio),
          50,
        ),
        lipSync: percentile(lip, 50),
      };
    };
    return {
      rows,
      direct: group((r) => r.parent === "hint-1"),
      relayed: group((r) => r.parent !== "hint-1"),
    };
  }

  const results = {
    battery: [bat0],
    config: Object.fromEntries(q),
    people: PEOPLE,
    relays: RELAYS,
    windows: [],
  };
  const base = await window_("steady");
  results.windows.push({ label: base.label, load: base.load, ...summarize(base) });

  const relay = people.find((p) => p.role === "relay") ?? people[0];
  if (SCENARIOS.includes("loss")) {
    // 10% of delta pieces lost on one relay's outgoing links for 8 s.
    const w = await window_("loss10", async () => {
      await sleep(4000);
      await relay.page.evaluate(() => window.__dc.setLoss(0.1));
      await sleep(8000);
      await relay.page.evaluate(() => window.__dc.setLoss(0));
    });
    results.windows.push({ label: w.label, lossOn: relay.id, load: w.load, ...summarize(w) });
  }
  if (SCENARIOS.includes("slow")) {
    // One child of the relay gets a 250 kbps link for 10 s (the stream is ~600 kbps).
    const child = people.find((p) => p.role === "viewer");
    const w = await window_("slow250", async () => {
      await sleep(4000);
      await relay.page.evaluate((id) => window.__dc.setRate(250, id), child.id);
      await sleep(10000);
      await relay.page.evaluate((id) => window.__dc.setRate(0, id), child.id);
    });
    results.windows.push({ label: w.label, slowChild: child.id, load: w.load, ...summarize(w) });
  }
  if (SCENARIOS.includes("cut")) {
    // The relay stops passing frames on for 2 s (an outage), then resumes.
    const w = await window_("cut2s", async () => {
      await sleep(5000);
      await relay.page.evaluate(() => window.__dc.cut(2000));
    });
    results.windows.push({ label: w.label, cutOn: relay.id, load: w.load, ...summarize(w) });
  }
  results.battery.push(battery());

  fs.mkdirSync(OUT, { recursive: true });
  const file = path.join(OUT, `measure-${room}-${PEOPLE}p-${q.get("codec")}.json`);
  fs.writeFileSync(file, JSON.stringify(results, null, 1));
  for (const w of results.windows) {
    console.log(`\n== ${w.label} (load ${w.load.map((x) => x.toFixed(1)).join("→")})`);
    console.table(w.rows.map(({ recoveriesMs, ...r }) => ({ ...r, rec: recoveriesMs.join(",") })));
    console.log("direct ", JSON.stringify(w.direct));
    console.log("relayed", JSON.stringify(w.relayed));
  }
  console.log("battery", results.battery.map((b) => b.raw).join(" → "));
  console.log("written", file);
} finally {
  for (const p of people) await p.browser.close().catch(() => {});
  server.kill();
}
