#!/usr/bin/env node
// Head-to-head on the bare lab (dev only): one phone sends to 9 viewers in a
// 10-person call, three ways, same rung, same receive load:
//   A  RTP mesh: the phone encodes per peer, RTP 360p/500k to all 9
//   B  frames tree: the phone encodes once (VP8 640) to 2 relays (bot1, bot2);
//      the relays forward to the other 7 (bot1 → bot3–bot6, bot2 → bot7–bot9)
//   C  hybrid as in the app: frames to 2 relays, each forwarding to 2
//      (bot1 → bot6, bot7; bot2 → bot8, bot9), RTP 360p/500k to bot3–bot5
// Every viewer sends 180p/150k back (the phone shows 9 tiles in all three).
// Each relay runs in its own headless Chrome so its CPU and upload show
// apart. Frames carry a send time (?hdr=16) and RTP video does too
// (?stamp=1), so viewers log send→decoded latency (frames) and send→received
// latency plus jitter buffer (RTP).
// Between runs the phone cools down with Chrome closed (adb), and the order
// alternates (A B C, then C B A) against heat drift.
// Phone logs (temperature, thermal status, load, battery) come from
// a06-thermal.sh; battery drain needs the cable out (adb over WiFi).
//
// Usage: node tools/meet-bare/hh.mjs --device a06h --queues <dir> --results <dir>
//          [--order ABC] [--secs 600] [--cool 600] [--adb <serial or ip:port>]
//          [--port 5288] [--room hh]
import { spawn, execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const device = arg("--device", "a06h");
const queueFile = join(arg("--queues", join(here, "queues")), `${device}.json`);
const resultsDir = arg("--results", join(here, "out"));
const order = [...arg("--order", "ABC")];
const secs = Number(arg("--secs", 600));
const cool = Number(arg("--cool", 600));
const serial = arg("--adb", null);
const port = Number(arg("--port", 5288));
const room = arg("--room", "hh");
const logFile = join(resultsDir, `hh-${device}.jsonl`);

const RTP = { height: 360, maxBitrate: 500_000 };
const RECV = { count: 9, height: 180, maxBitrate: 150_000 };
const FRAMES = { to: 2, cfg: "vp8-rt", rungs: ["r640"] };
const VARIANTS = {
  A: { item: { peers: 9, rtp: RTP }, relays: {} },
  B: { item: { peers: 2, frames: FRAMES }, relays: { bot1: ["bot3", "bot4", "bot5", "bot6"], bot2: ["bot7", "bot8", "bot9"] } },
  C: { item: { peers: 5, frames: FRAMES, rtp: RTP }, relays: { bot1: ["bot6", "bot7"], bot2: ["bot8", "bot9"] } },
};
const COMMON = "hdr=16&stamp=1";

function line(text, extra = {}) {
  console.log(`${new Date().toTimeString().slice(0, 8)} ${text}`);
  appendFileSync(logFile, JSON.stringify({ wall: Date.now(), text, ...extra }) + "\n");
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function startBots(label, n, query) {
  const child = spawn(process.execPath, [join(here, "bots.mjs"), "--port", String(port), "--room", room, "--n", String(n), "--label", label, "--query", query], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  return child;
}

/** CPU % of a process and all its descendants (one `ps` sample). */
function treeCpu(rootPid) {
  const rows = execFileSync("ps", ["-A", "-o", "pid=,ppid=,%cpu="], { encoding: "utf8" })
    .trim()
    .split("\n")
    .map((l) => l.trim().split(/\s+/).map(Number));
  const kids = new Map();
  for (const [pid, ppid] of rows) kids.set(ppid, [...(kids.get(ppid) ?? []), pid]);
  const cpu = new Map(rows.map(([pid, , c]) => [pid, c]));
  let total = 0;
  const stack = [rootPid];
  while (stack.length) {
    const pid = stack.pop();
    total += cpu.get(pid) ?? 0;
    stack.push(...(kids.get(pid) ?? []));
  }
  return Math.round(total);
}

function adb(...rest) {
  if (!serial) return "";
  try {
    return execFileSync("adb", ["-s", serial, ...rest], { encoding: "utf8" });
  } catch (error) {
    line(`adb ${rest.join(" ")} failed: ${String(error).slice(0, 120)}`);
    return "";
  }
}
const phoneUrl = `http://localhost:${port}/?role=queue&device=${device}&room=${room}&max=9&${COMMON}`;
function openPhonePage() {
  adb("shell", "input", "keyevent", "KEYCODE_WAKEUP");
  adb("shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", phoneUrl, "com.android.chrome");
}
function closePhonePage() {
  adb("shell", "am", "force-stop", "com.android.chrome");
}

async function resultFor(id) {
  const file = join(resultsDir, "results.jsonl");
  for (;;) {
    if (existsSync(file)) {
      for (const row of readFileSync(file, "utf8").trim().split("\n").reverse()) {
        try {
          const parsed = JSON.parse(row);
          if (parsed.device === device && parsed.id === id) return parsed;
        } catch {
          // Partial line.
        }
      }
    }
    await sleep(3000);
  }
}

const queue = [];
writeFileSync(queueFile, "[]\n");
for (const [i, name] of order.entries()) {
  const v = VARIANTS[name];
  // Viewers: one page for every non-relay bot, one page per relay.
  const relayIds = Object.keys(v.relays);
  const leafIds = ["bot1", "bot2", "bot3", "bot4", "bot5", "bot6", "bot7", "bot8", "bot9"].filter((id) => !relayIds.includes(id));
  const pages = [startBots(`hh${name}-leaves`, leafIds.length, `ids=${leafIds.join(",")}&leaf=1&${COMMON}`)];
  await sleep(3000);
  const relayPages = relayIds.map((id) => ({ id, child: startBots(`hh${name}-${id}`, 1, `ids=${id}&relayTo=${v.relays[id].join(",")}&${COMMON}`) }));
  pages.push(...relayPages.map((r) => r.child));
  if (i === 0 || serial) {
    openPhonePage();
    line(`${name}: phone page opened`);
  }
  await sleep(20_000); // phone dials the 9 bots
  const id = `hh-${name}-${i + 1}-${order.join("")}`;
  queue.push({ id, kind: "call", warm: 30, secs, recv: RECV, ...v.item });
  writeFileSync(queueFile, JSON.stringify(queue, null, 2) + "\n");
  line(`${name}: running ${secs} s`, { variant: name, item: queue.at(-1) });
  const cpu = new Map(relayPages.map((r) => [r.id, []]));
  const leafCpu = [];
  const timer = setInterval(() => {
    for (const r of relayPages) cpu.get(r.id).push(treeCpu(r.child.pid));
    leafCpu.push(treeCpu(pages[0].pid));
  }, 5000);
  const row = await resultFor(id);
  clearInterval(timer);
  const med = (list) => (list.length ? [...list].sort((a, b) => a - b)[list.length >> 1] : null);
  const relayCpu = Object.fromEntries([...cpu].map(([k, list]) => [k, med(list)]));
  line(
    `${name} done: upload ${row.uploadKbps} kbps, encode ${row.encMsPerSecRtp ?? 0}+${row.encMsPerSecFrames ?? 0} ms/s, rAF ${row.pageFps}, ` +
      `tiles ${row.recvFps} fps, relay CPU ${JSON.stringify(relayCpu)} (leaves page ${med(leafCpu)}%)`,
    { variant: name, id, relayCpu, leafCpuMedian: med(leafCpu), row },
  );
  for (const page of pages) page.kill("SIGTERM");
  await sleep(3000);
  if (i < order.length - 1) {
    closePhonePage();
    line(`cool down ${cool} s${serial ? " (Chrome closed on the phone)" : " (phone page idle; close it by hand for a real cool-down)"}`);
    await sleep(cool * 1000);
    if (!serial) line("reopen the phone page now");
  }
}
closePhonePage();
line("head-to-head done");
