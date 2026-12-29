// Spike only. Question 3: a newcomer joins a meshed room either all over PHP
// (today) or with one PHP handshake to an introducer and every other offer and
// answer relayed over data channels (design A). Real Chromium WebRTC, real PHP routes.
//   node run-relay.mjs [out.json]
// Env: WGW_SPIKE_APP (http://127.0.0.1:4173), SIZES (5,10,20), REPS (5), MODES (php,relay,relay-unsigned)
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const APP = process.env.WGW_SPIKE_APP ?? "http://127.0.0.1:4173";
const SIZES = (process.env.SIZES ?? "5,10,20").split(",").map(Number);
const REPS = Number(process.env.REPS ?? 5);
const MODES = (process.env.MODES ?? "php,relay,relay-unsigned").split(",");
const DROP = Number(process.env.RELAY_DROP ?? 0);            // chance the introducer drops a forwarded frame
const INTRO_LEAVES = process.env.INTRO_LEAVES === "1";       // introducer leaves right after the newcomer linked to it
const WINDOW_MS = 20_000;
const PAGE_JS = fs.readFileSync(path.join(import.meta.dirname, "peer-page.js"), "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function token(user) {
  const res = await fetch(`${APP}/api/v1/auth/token`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: user, password: "storybook-dev" }) });
  if (!res.ok) throw new Error(`login ${user} ${res.status}`);
  return (await res.json()).access_token;
}
async function newRoom(tag) {
  const p = `groups/team/spike-relay-${tag}-${Date.now()}.md`;
  const res = await fetch(`${APP.replace("4173", "9080")}/files/${p}`, { method: "PUT",
    headers: { Authorization: `Basic ${Buffer.from("admin:storybook-dev").toString("base64")}` }, body: "# relay" });
  if (!res.ok) throw new Error(`PUT ${res.status}`);
  return `f_${Buffer.from(p).toString("base64url")}`;
}

async function openPeers(browser, n, tokens) {
  const peers = [];
  for (let i = 0; i < n; i++) {
    const context = await browser.newContext();
    await context.route(`${APP}/__spike/peer.html`, (r) => r.fulfill({ contentType: "text/html", body: "<!doctype html><title>peer</title>" }));
    const page = await context.newPage();
    await page.goto(`${APP}/__spike/peer.html`);
    await page.addScriptTag({ content: PAGE_JS });
    peers.push({ i, context, page, user: `spike${String(i + 1).padStart(2, "0")}`, token: tokens[i] });
  }
  return peers;
}

async function trial(browser, n, mode, tokens, rep) {
  const room = await newRoom(`${mode}-${n}-${rep}`);
  const peers = await openPeers(browser, n, tokens);
  const byId = new Map();
  const ring = (id) => { const p = byId.get(id); if (p) setTimeout(() => p.page.evaluate(() => spike.ring()).catch(() => {}), Math.random() * 3000); };
  for (const p of peers) await p.page.exposeFunction("spikeRing", ring);
  try {
    for (const p of peers) {
      await p.page.evaluate((c) => { spike.cfg = c; }, { room, token: p.token, name: p.user, mode: "php", sign: mode === "relay",
        answerWaitMs: 2500, routeWaitMs: 6000 });
      p.key = await p.page.evaluate(() => spike.loadKey());
      p.thumb = await p.page.evaluate(() => spike.thumb);
    }
    const existing = peers.slice(0, n - 1), newcomer = peers[n - 1];
    for (const p of existing) { p.id = (await p.page.evaluate(() => spike.join())).peerId; byId.set(p.id, p); }
    // Bootstrap the existing mesh over PHP (not measured).
    for (const p of existing) await p.page.evaluate(() => spike.kickPoll(2));
    // Every page dials its higher peers one after the other; pages run in parallel.
    await Promise.all(existing.map((pa, a) => pa.page.evaluate(async (ids) => { for (const id of ids) await spike.dial(id, null); },
      existing.slice(a + 1).map((pb) => pb.id))));
    for (const p of existing) await p.page.evaluate(() => spike.kickPoll(10));
    // Under CPU load a pair can fail to link; a room missing at most one link per peer still counts.
    const minLinks = n >= 15 ? n - 3 : n - 2;
    await Promise.all(existing.map((p) => p.page.waitForFunction((k) => spike.opened.size >= k, minLinks, { timeout: 180_000 })));
    await Promise.all(existing.map((p) => p.page.waitForFunction(() => spike.pollMs === Infinity, null, { timeout: 30_000 }).catch(() => {})));
    const bootLinks = await Promise.all(existing.map((p) => p.page.evaluate(() => spike.opened.size)));
    // Measured join.
    const thumbs = Object.fromEntries(existing.map((p) => [p.id, p.thumb]));
    for (const p of peers) await p.page.evaluate(([m, d]) => {
      spike.cfg.mode = m.startsWith("relay") ? "relay" : "php"; spike.cfg.sign = m === "relay"; spike.relayDrop = d;
      spike.counts = { join: 0, poll: 0, send: 0, leave: 0 }; spike.fallbacks = 0; spike.relayed = 0; spike.signTimes = []; spike.verifyTimes = [];
    }, [mode, DROP]);
    const t0 = Date.now();
    newcomer.id = (await newcomer.page.evaluate(() => { spike.t0 = performance.now(); return spike.join(); })).peerId;
    byId.set(newcomer.id, newcomer);
    thumbs[newcomer.id] = newcomer.thumb;
    for (const p of peers) await p.page.evaluate((t) => { spike.thumbs = new Map(Object.entries(t)); }, thumbs); // `spk` in the roster
    for (const p of existing) ring(p.id); // the join changes the roster: every member's doorbell rings
    const intro = existing[0];
    if (mode === "php") {
      for (const p of existing) await newcomer.page.evaluate((id) => spike.dial(id, null), p.id);
      await newcomer.page.evaluate(() => spike.kickPoll(5));
    } else {
      await newcomer.page.evaluate((id) => spike.dial(id, null), intro.id);
      await newcomer.page.evaluate(() => spike.kickPoll(5));
      await newcomer.page.waitForFunction((id) => spike.opened.has(id), intro.id, { timeout: 30_000 });
      if (INTRO_LEAVES) setTimeout(() => intro.page.evaluate(() => spike.leave()).catch(() => {}), 50);
      for (const p of existing.slice(1)) await newcomer.page.evaluate(([id, via]) => spike.dial(id, via), [p.id, intro.id]);
    }
    const want = INTRO_LEAVES && mode !== "php" ? n - 2 : n - 1;
    let joinMs = null;
    try {
      await newcomer.page.waitForFunction((k) => [...spike.opened.keys()].filter((id) => spike.roster.has(id)).length >= k, want, { timeout: WINDOW_MS });
      joinMs = await newcomer.page.evaluate(() => Math.max(...[...spike.opened.entries()].filter(([id]) => spike.roster.has(id)).map(([, t]) => t)) - spike.t0);
    } catch {}
    await sleep(Math.max(0, WINDOW_MS - (Date.now() - t0)));
    const stats = await Promise.all(peers.map((p) => p.page.evaluate(() => spike.stats()).catch(() => null)));
    const sum = (k) => stats.reduce((a, s) => a + (s?.counts[k] ?? 0), 0);
    const ns = stats[n - 1];
    return {
      n, mode, rep, joinMs, linked: ns.opened, bootLinksMin: Math.min(...bootLinks),
      php: { join: sum("join"), poll: sum("poll"), send: sum("send"), total: sum("join") + sum("poll") + sum("send") },
      newcomerPhp: ns.counts, fallbacks: stats.reduce((a, s) => a + (s?.fallbacks ?? 0), 0), relayed: stats.reduce((a, s) => a + (s?.relayed ?? 0), 0),
      signMs: stats.flatMap((s) => s?.sign ?? []), verifyMs: stats.flatMap((s) => s?.verify ?? []), keyLoad: newcomer.key,
    };
  } finally {
    await Promise.all(peers.map((p) => p.page.evaluate(() => spike.leave()).catch(() => {})));
    await Promise.all(peers.map((p) => p.context.close().catch(() => {})));
  }
}

async function main() {
  const dbg = (...a) => process.env.DEBUG && console.log("[dbg]", ...a);
  const browser = await chromium.launch({ args: ["--disable-features=WebRtcHideLocalIpsWithMdns"] });
  dbg("launched");
  const maxN = Math.max(...SIZES);
  const tokens = [];
  for (let i = 0; i < maxN; i++) tokens.push(await token(`spike${String(i + 1).padStart(2, "0")}`));
  const rows = [];
  // Sign/verify cost on a description-sized payload, first in a fresh browser key.
  dbg("tokens");
  const [bp] = await openPeers(browser, 1, tokens);
  dbg("bench page");
  await bp.page.evaluate((c) => { spike.cfg = c; }, { room: "bench", sign: true });
  const keyFirst = await bp.page.evaluate(() => spike.loadKey());
  const keyAgain = await bp.page.evaluate(() => spike.loadKey());
  const bench = {};
  for (const bytes of [600, 2500, 6000]) bench[bytes] = await bp.page.evaluate((b) => spike.bench(200, b), bytes);
  await bp.context.close();
  console.log("key", keyFirst, keyAgain, "bench", JSON.stringify(bench));
  const out = process.argv[2];
  const failed = [];
  for (const n of SIZES) for (let rep = 0; rep < REPS; rep++) for (const mode of MODES) {
    try {
      const r = await trial(browser, n, mode, tokens, rep);
      console.log(JSON.stringify({ ...r, signMs: r.signMs.length, verifyMs: r.verifyMs.length }));
      rows.push(r);
    } catch (e) {
      // Most often the existing room did not finish linking under CPU load: not a join result.
      console.log(JSON.stringify({ n, mode, rep, error: String(e.message).split("\n")[0] }));
      failed.push({ n, mode, rep, error: String(e.message).split("\n")[0] });
    }
    if (out) fs.writeFileSync(out, JSON.stringify({ drop: DROP, introLeaves: INTRO_LEAVES, keyFirst, keyAgain, bench, rows, failed }, null, 2));
  }
  await browser.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
