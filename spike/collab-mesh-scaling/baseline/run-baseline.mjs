// Spike only. Nulmeting (question 1): N headless browsers, each its own user,
// in one Docs room of the real app against a local stack. The PHP request log
// (stack/router.php) is the source of the counts; this script only drives the
// browsers and writes the phase windows.
//
//   node run-baseline.mjs <peers> [outDir]
//
// Env: WGW_SPIKE_APP (default http://127.0.0.1:4173), WGW_SPIKE_API (http://127.0.0.1:9080),
//      WGW_SPIKE_REST_S (60), WGW_SPIKE_TYPE_S (60), WGW_SPIKE_JOIN_GAP_MS (2000).
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const N = Number(process.argv[2] ?? 2);
const OUT = process.argv[3] ?? path.join(import.meta.dirname, "..", "results", "baseline");
const APP = process.env.WGW_SPIKE_APP ?? "http://127.0.0.1:4173";
const API = process.env.WGW_SPIKE_API ?? "http://127.0.0.1:9080";
const REST_S = Number(process.env.WGW_SPIKE_REST_S ?? 60);
const TYPE_S = Number(process.env.WGW_SPIKE_TYPE_S ?? 60);
const JOIN_GAP_MS = Number(process.env.WGW_SPIKE_JOIN_GAP_MS ?? 2000);
const PASSWORD = "storybook-dev";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const users = Array.from({ length: N }, (_, i) => `spike${String(i + 1).padStart(2, "0")}`);

async function token(user) {
  for (let i = 0; i < 6; i++) {
    const res = await fetch(`${API}/api/v1/auth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: user, password: PASSWORD }),
    });
    if (res.status === 429) { await sleep(5000); continue; }
    if (!res.ok) throw new Error(`login ${user}: ${res.status}`);
    const cookie = (res.headers.getSetCookie?.() ?? []).find((c) => c.startsWith("wgw_refresh="));
    return { access: (await res.json()).access_token, refresh: cookie?.split(";")[0].slice(12) ?? null };
  }
  throw new Error("login rate limited");
}

async function putDoc(apiPath, body) {
  const auth = `Basic ${Buffer.from(`admin:${PASSWORD}`).toString("base64")}`;
  const res = await fetch(`${API}/files${apiPath}`, {
    method: "PUT",
    headers: { Authorization: auth, "Content-Type": "text/markdown; charset=utf-8" },
    body,
  });
  if (!res.ok) throw new Error(`PUT ${apiPath}: ${res.status}`);
}

// Counts data channels that opened and are still open, per page.
const DC_PROBE = () => {
  const Native = window.RTCPeerConnection;
  if (!Native || window.__spikeDc) return;
  window.__spikeDc = { open: 0, opened: 0, firstOpenAt: 0, pcs: 0 };
  const watch = (dc) => {
    dc.addEventListener("open", () => {
      window.__spikeDc.open++; window.__spikeDc.opened++;
      window.__spikeDc.firstOpenAt ||= performance.now();
    });
    dc.addEventListener("close", () => { window.__spikeDc.open--; });
  };
  window.RTCPeerConnection = class extends Native {
    constructor(...a) {
      super(...a);
      window.__spikeDc.pcs++;
      this.addEventListener("datachannel", (e) => watch(e.channel));
    }
    createDataChannel(...a) { const dc = super.createDataChannel(...a); watch(dc); return dc; }
  };
};

async function openPeer(browser, user, url) {
  const { access, refresh } = await token(user);
  const context = await browser.newContext({ baseURL: APP, viewport: { width: 1200, height: 800 } });
  if (refresh) {
    await context.addCookies([{ name: "wgw_refresh", value: refresh, domain: new URL(APP).hostname,
      path: "/api/v1/auth", httpOnly: true, sameSite: "Strict" }]);
  }
  await context.addInitScript(({ a }) => {
    localStorage.setItem("wgw.api.access_token", a);
    localStorage.setItem("wgw.api.session_kind", "member");
  }, { a: access });
  await context.addInitScript(DC_PROBE);
  if (process.env.RTC_DEBUG === "1") {
    await context.addInitScript(() => { window.__WGW_RTC_TEST_OVERRIDES__ = { debug: true }; });
  }
  const page = await context.newPage();
  page.on("pageerror", () => {});
  if (process.env.RTC_DEBUG === "1") {
    const sink = fs.createWriteStream(path.join(OUT, `rtc-${N}-${user}.log`));
    page.on("console", async (msg) => {
      const text = msg.text();
      if (!text.startsWith("[rtc]") || /\[dc-(send|recv)\]/.test(text)) return;
      const args = await Promise.all(msg.args().slice(1).map((a) => a.jsonValue().catch(() => null)));
      sink.write(`${Date.now()} ${text.split(" ")[0]} ${JSON.stringify(args)}\n`);
    });
  }
  await page.goto(url);
  return { user, context, page };
}

async function dcState(peer) {
  return peer.page.evaluate(() => window.__spikeDc ?? null).catch(() => null);
}

async function typeFor(peer, seconds, tag) {
  const editor = peer.page.locator(".ProseMirror[contenteditable='true']").first();
  await editor.click();
  await peer.page.evaluate(() => {
    const root = document.querySelector(".ProseMirror");
    root?.editor?.commands.focus("end");
  });
  await peer.page.keyboard.press("Enter");
  const until = Date.now() + seconds * 1000;
  let n = 0;
  // About 5 characters a second, a word at a time: a steady typist.
  while (Date.now() < until) {
    await peer.page.keyboard.type(`${tag}${n++} `, { delay: 150 });
  }
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const stamp = Date.now();
  const apiPath = `/groups/team/spike-baseline-${N}-${stamp}.md`;
  await putDoc(apiPath, "# Spike baseline\n\nShared intro.\n");
  const url = `/docs?file=${encodeURIComponent(apiPath.slice(1))}`;
  const browser = await chromium.launch({ args: ["--disable-features=WebRtcHideLocalIpsWithMdns"] });
  const phases = [];
  const mark = (name) => { phases.push({ name, at: Date.now() / 1000 }); console.log(new Date().toISOString(), name); };
  const peers = [];
  try {
    mark("join:start");
    for (const user of users) {
      peers.push(await openPeer(browser, user, url));
      await sleep(JOIN_GAP_MS);
    }
    await Promise.all(peers.map((p) => p.page.locator(".ProseMirror").first().waitFor({ timeout: 60_000 })));
    mark("join:all-open");
    // Settle: a fixed window after the last peer opened the document. When the mesh is
    // complete is read from the request log (the room stops polling) and the [rtc] logs.
    await sleep(Number(process.env.WGW_SPIKE_JOIN_SETTLE_S ?? 60) * 1000);
    const states = await Promise.all(peers.map(dcState));
    mark("join:meshed");
    const meshed = states.map((s) => s?.open ?? 0);
    mark("rest:start");
    await sleep(REST_S * 1000);
    mark("rest:end");
    mark("type1:start");
    await typeFor(peers[0], TYPE_S, "a");
    mark("type1:end");
    await sleep(8000); // last save lands
    const typists = peers.slice(0, Math.min(3, N));
    mark("type3:start");
    await Promise.all(typists.map((p, i) => typeFor(p, TYPE_S, String.fromCharCode(98 + i))));
    mark("type3:end");
    await sleep(8000);
    mark("rest2:start");
    await sleep(REST_S * 1000);
    mark("rest2:end");
    const after = await Promise.all(peers.map(dcState));
    fs.writeFileSync(path.join(OUT, `phases-${N}.json`), JSON.stringify({
      peers: N, users, apiPath, joinGapMs: JOIN_GAP_MS, phases,
      dataChannelsOpenAtMeshed: meshed, dataChannelsOpenAtEnd: after.map((s) => s?.open ?? 0),
      typists: typists.map((p) => p.user),
    }, null, 2));
  } finally {
    mark("leave");
    await Promise.all(peers.map((p) => p.context.close().catch(() => {})));
    await browser.close();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
