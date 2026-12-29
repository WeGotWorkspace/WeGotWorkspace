// Spike only. Part 2: N collaborators in one book document, in the real app on the local stack.
// Each peer is its own headless browser context, signed in as its own user (spike01…, added by
// stack/seed-users.php). Pattern after spike/collab-mesh-scaling/baseline/run-baseline.mjs.
//
//   node spike/docs-book-scale/collab.mjs <peers> [pages=500]
//
// Phases: join one by one (each waits for the previous to be editable), settle, everyone types in
// a different chapter for TYPE_S (peers 1 and 2 in the same paragraph), rest, then one more person
// joins the busy document. Per peer: typing latency, time until a remote edit shows, CPU share,
// heap growth. Requests and server time per person come from the stack's request log.
import fs from "node:fs";
import { execSync } from "node:child_process";
import { PAGE_HELPERS, chromium, copyBook, dav, docsUrl, newUserContext, pct, sleep, writeJson } from "./lib.mjs";

const N = Number(process.argv[2] ?? 2);
const PAGES = Number(process.argv[3] ?? 500);
const TYPE_S = Number(process.env.SPIKE_TYPE_S ?? 60);
const SETTLE_S = Number(process.env.SPIKE_SETTLE_S ?? 30);
const REST_S = Number(process.env.SPIKE_REST_S ?? 20);
const users = Array.from({ length: N + 1 }, (_, i) => `spike${String(i + 1).padStart(2, "0")}`);

// Per page: key latency, and when a remote marker word (zq<peer>w<n>k; not "x", which the typography rule turns into × between digits) first shows in the editor.
const COLLAB_PROBE = () => {
  const C = (window.__c = { keys: [], seen: {}, armed: false });
  addEventListener("keydown", (e) => {
    const t0 = e.timeStamp;
    requestAnimationFrame(() => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => C.keys.push(performance.now() - t0);
      ch.port2.postMessage(0);
    });
  }, true);
  window.__armSeen = () => {
    if (C.armed) return;
    const ed = window.__book.editor();
    if (!ed) return;
    C.armed = true;
    ed.on("transaction", ({ transaction: tr }) => {
      const ysync = [...tr.meta ? Object.keys(tr.meta) : []];
      const remote = tr.getMeta("y-sync$") ?? Object.entries(tr.meta ?? {}).find(([k]) => k.startsWith("y-sync"))?.[1];
      if (!remote?.isChangeOrigin || !tr.docChanged) return;
      const now = Date.now();
      for (const step of tr.steps) {
        const from = Math.min(tr.doc.content.size, tr.mapping.map(step.from ?? 0));
        let text = "";
        // The changed range in the new document (y-sync replaces whole paragraphs).
        const to = Math.min(tr.doc.content.size, from + (step.slice?.size ?? 0) + 2);
        try { text = tr.doc.textBetween(from, to, " "); } catch { continue; }
        for (const m of text.matchAll(/zq(\d+)w(\d+)k/g)) if (!C.seen[m[0]]) C.seen[m[0]] = now;
      }
      void ysync;
    });
  };
};

let DOC = null;

async function openPeer(browser, user, idx) {
  const ctx = await newUserContext(browser, user, { viewport: { width: 1200, height: 800 } });
  await ctx.addInitScript(PAGE_HELPERS);
  await ctx.addInitScript(COLLAB_PROBE);
  const page = await ctx.newPage();
  page.setDefaultTimeout(900_000);
  page.on("pageerror", () => {});
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Performance.enable");
  const t0 = Date.now();
  await page.goto(docsUrl(DOC));
  await page.locator(".ProseMirror[contenteditable='true']").first().waitFor({ timeout: 900_000 });
  const editableMs = Date.now() - t0;
  await page.evaluate(() => window.__armSeen());
  return { user, idx, ctx, page, cdp, editableMs, joinedAt: t0 };
}

async function metrics(peer) {
  const { metrics: m } = await peer.cdp.send("Performance.getMetrics");
  const get = (n) => m.find((x) => x.name === n)?.value ?? 0;
  return { taskS: get("TaskDuration"), scriptS: get("ScriptDuration"), layoutS: get("LayoutDuration"), heapMb: get("JSHeapUsedSize") / 1048576, at: Date.now() };
}

async function heapAfterGc(peer) {
  await peer.cdp.send("HeapProfiler.enable");
  await peer.cdp.send("HeapProfiler.collectGarbage");
  const { usedSize } = await peer.cdp.send("Runtime.getHeapUsage");
  return +(usedSize / 1048576).toFixed(1);
}

/** Paragraph target per peer: peers 0 and 1 share one paragraph, the others get their own chapter. */
async function placeCaret(peer, slot, slots) {
  await peer.page.evaluate(({ slot, slots }) => {
    const ed = window.__book.editor();
    const heads = [];
    ed.state.doc.descendants((node, pos) => {
      if (node.type.name === "heading" && node.attrs.level === 1) heads.push(pos);
      return node.isBlock && node.type.name !== "paragraph";
    });
    const head = heads[Math.floor((slot / slots) * heads.length)] ?? 1;
    // The first paragraph after this chapter heading.
    let target = null;
    ed.state.doc.nodesBetween(head, ed.state.doc.content.size, (node, pos) => {
      if (target != null) return false;
      if (node.type.name === "paragraph" && pos > head) { target = pos + node.nodeSize - 1; return false; }
      return true;
    });
    ed.chain().focus().setTextSelection(target ?? head + 1).scrollIntoView().run();
  }, { slot, slots });
}

async function typeLoop(peer, until, marks) {
  let n = 0;
  while (Date.now() < until) {
    // The marker word comes first, so even a very slow document gets one timed remote edit.
    const word = n % 4 === 0 ? `zq${peer.idx}w${n}k` : "words";
    for (const ch of ` ${word}`) {
      if (!word.startsWith("zq") && Date.now() >= until) break;
      await peer.page.keyboard.type(ch);
      await sleep(170);
    }
    if (word.startsWith("zq")) marks[word] = Date.now();
    n++;
  }
}

/** Per phase, from the stack's request log: requests per minute per person, saves, 412s, PHP time. */
function requestStats(phases, names) {
  const file = process.env.WGW_SPIKE_REQLOG;
  if (!file || !fs.existsSync(file)) return null;
  const rows = fs.readFileSync(file, "utf8").trim().split("\n").map((l) => l.split("\t"))
    .filter((f) => names.includes(f[6]));
  const at = (n) => phases.find((p) => p.name === n)?.at;
  const windows = [["join", "join:start", "join:all-editable"], ["settle", "join:all-editable", "settle:end"],
    ["typing", "type:start", "type:end"], ["rest", "rest:start", "rest:end"], ["late join", "late-join:start", "late-join:editable"]];
  return windows.filter(([, a, b]) => at(a) && at(b)).map(([phase, a, b]) => {
    const from = at(a), to = at(b), min = (to - from) / 60;
    const inWin = rows.filter((f) => +f[0] >= from && +f[0] < to);
    const people = new Set(inWin.map((f) => f[6])).size || 1;
    const puts = inWin.filter((f) => f[3] === "PUT" && f[4].endsWith("/files/collaboration"));
    const byKind = {};
    for (const f of inWin) {
      const k = f[4].includes("/rooms/") ? (f[4].includes("p_groups") ? "presence room" : "doc room") : f[4].includes("/jmap") ? (f[4].includes("events") ? "push" : "jmap") : f[4].includes("collaboration") ? `collab ${f[3]}` : "other";
      byKind[k] = (byKind[k] ?? 0) + 1;
    }
    return {
      phase, minutes: +min.toFixed(2), people, requests: inWin.length,
      perPersonPerMin: +(inWin.length / people / min).toFixed(1),
      putsPerMin: +(puts.length / min).toFixed(1), put412PerMin: +(puts.filter((f) => f[2] === "412").length / min).toFixed(1),
      putBytesPerMin: Math.round(puts.reduce((s, f) => s + (+f[8] || 0), 0) / min),
      phpSPerMin: +(inWin.reduce((s, f) => s + +f[1], 0) / 1000 / min).toFixed(1),
      byKindPerMin: Object.fromEntries(Object.entries(byKind).map(([k, v]) => [k, +(v / min).toFixed(1)])),
    };
  });
}

function serverStats(samples, phases) {
  const at = (n) => phases.find((p) => p.name === n)?.at;
  const win = (a, b) => {
    const xs = samples.filter((x) => x.at >= at(a) && x.at <= at(b));
    if (xs.length < 2) return null;
    return { cpuShare: +((xs.at(-1).cpuS - xs[0].cpuS) / (xs.at(-1).at - xs[0].at)).toFixed(2), rssMbMax: Math.max(...xs.map((x) => x.rssMb)) };
  };
  return { join: win("join:start", "join:all-editable"), typing: win("type:start", "type:end"), lateJoin: win("late-join:start", "late-join:editable") };
}

async function main() {
  const browser = await chromium.launch({ args: ["--disable-features=WebRtcHideLocalIpsWithMdns"] });
  const phases = [];
  const mark = (name) => { phases.push({ name, at: Date.now() / 1000 }); console.log(new Date().toISOString(), name); };
  const peers = [];
  // Server side: PHP worker CPU seconds and resident memory, every 5 s.
  const server = [];
  const sampler = setInterval(() => {
    try {
      const rows = execSync("ps -C php -o rss=,times=", { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
      server.push({ at: Date.now() / 1000, rssMb: Math.round(rows.reduce((a, r) => a + r[0], 0) / 1024), cpuS: rows.reduce((a, r) => a + r[1], 0) });
    } catch {}
  }, 5000);
  const out = { peers: N, pages: PAGES, typeS: TYPE_S, users: users.slice(0, N) };
  DOC = await copyBook(PAGES, `collab${N}x${Date.now() % 1e6}`);
  out.copy = DOC;
  try {
    mark("join:start");
    for (let i = 0; i < N; i++) {
      peers.push(await openPeer(browser, users[i], i));
      console.log("joined", users[i], peers.at(-1).editableMs, "ms");
    }
    mark("join:all-editable");
    await sleep(SETTLE_S * 1000);
    mark("settle:end");
    const before = await Promise.all(peers.map(metrics));
    const heap0 = await Promise.all(peers.map(heapAfterGc));
    // Same paragraph for peers 0 and 1, then one chapter per peer.
    const slots = Math.max(1, N - 1);
    for (const p of peers) await placeCaret(p, p.idx <= 1 ? 0 : p.idx - 1, slots);
    await Promise.all(peers.map((p) => p.page.evaluate(() => { window.__c.keys = []; })));
    await sleep(1500);
    const marks = {};
    mark("type:start");
    const until = Date.now() + TYPE_S * 1000;
    await Promise.all(peers.map((p) => typeLoop(p, until, marks)));
    mark("type:end");
    await sleep(8000);
    const after = await Promise.all(peers.map(metrics));
    const heap1 = await Promise.all(peers.map(heapAfterGc));
    const perPeer = [];
    for (const [i, p] of peers.entries()) {
      const { keys, seen } = await p.page.evaluate(() => ({ keys: window.__c.keys, seen: window.__c.seen }));
      const lags = Object.entries(seen).filter(([m]) => marks[m] && !m.startsWith(`zq${p.idx}w`)).map(([m, t]) => t - marks[m]);
      const wall = (after[i].at - before[i].at) / 1000;
      perPeer.push({
        user: p.user, joinEditableMs: p.editableMs, keys: keys.length,
        keyP50: pct(keys, 50), keyP95: pct(keys, 95), keyMax: pct(keys, 100),
        remoteSeen: lags.length, remoteP50: pct(lags, 50), remoteP95: pct(lags, 95), remoteMax: pct(lags, 100),
        cpuShare: +((after[i].taskS - before[i].taskS) / wall).toFixed(2),
        scriptShare: +((after[i].scriptS - before[i].scriptS) / wall).toFixed(2),
        layoutShare: +((after[i].layoutS - before[i].layoutS) / wall).toFixed(2),
        heapBeforeMb: heap0[i], heapAfterMb: heap1[i],
      });
    }
    out.markers = Object.keys(marks).length;
    out.perPeer = perPeer;
    console.log(JSON.stringify(perPeer, null, 1));
    mark("rest:start");
    await sleep(REST_S * 1000);
    mark("rest:end");
    // One more person opens the busy document while two keep typing.
    mark("late-join:start");
    const typing = Date.now() + 40_000;
    const busy = Promise.all(peers.slice(0, 2).map((p) => typeLoop(p, typing, {})));
    const late = await openPeer(browser, users[N], N);
    mark("late-join:editable");
    await busy;
    out.lateJoin = { user: late.user, editableMs: late.editableMs, heapMb: await heapAfterGc(late) };
    console.log("late join", out.lateJoin);
    peers.push(late);
    await sleep(10_000);
    mark("end");
  } finally {
    out.phases = phases;
    out.requests = requestStats(phases, users.slice(0, N + 1));
    clearInterval(sampler);
    out.server = serverStats(server, phases);
    writeJson(`collab-${N}-${PAGES}.json`, out);
    await Promise.all(peers.map((p) => p.ctx.close().catch(() => {})));
    await browser.close();
    await dav("DELETE", DOC).catch(() => {});
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
