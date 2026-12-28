#!/usr/bin/env node
// Start headless Chrome pages for the bare Meet lab (#2959, #2961). Dev only.
// One page holds all receiving bots (bot1…botN). With --sender, a second page
// plays the phone with Chrome's fake camera (the Mac reference run).
// Stops its own Chrome processes on Ctrl+C / SIGTERM.
//
// Usage: node tools/meet-bare/bots.mjs [--port 5288] [--room lab] [--n 9]
//          [--sender "variants=1,2&secs=60&tag=mac"] [--bench "secs=10&tag=mac"]
//          [--chrome <path to Chrome binary>] [--query "<extra bots page parameters>"] [--label bots]
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const port = Number(arg("--port", 5288));
const room = arg("--room", "lab");
const n = Number(arg("--n", 9));
const senderQuery = arg("--sender", null);
const benchQuery = arg("--bench", null);
// --query "ids=bot1&relayTo=bot6,bot7&hdr=16": extra parameters for the bots page.
const botsQuery = arg("--query", "");
const label = arg("--label", "bots");

function findChrome() {
  const explicit = arg("--chrome", process.env.MEET_BARE_CHROME);
  if (explicit) return explicit;
  const cache = join(homedir(), "Library/Caches/ms-playwright");
  if (existsSync(cache)) {
    const builds = readdirSync(cache)
      .filter((name) => /^chromium-\d+$/.test(name))
      .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
    for (const build of builds) {
      for (const arch of ["chrome-mac-arm64", "chrome-mac", "chrome-mac-x64"]) {
        const path = join(cache, build, arch, "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
        if (existsSync(path)) return path;
      }
      const linux = join(cache, build, "chrome-linux/chrome");
      if (existsSync(linux)) return linux;
    }
  }
  throw new Error("No Chrome found: pass --chrome or MEET_BARE_CHROME");
}

const chrome = findChrome();
const children = [];
const profiles = [];

function launch(url, label) {
  const profile = mkdtempSync(join(tmpdir(), "meet-bare-"));
  profiles.push(profile);
  const child = spawn(
    chrome,
    [
      "--headless=new",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      "--autoplay-policy=no-user-gesture-required",
      "--disable-features=WebRtcHideLocalIpsWithMdns",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--remote-debugging-port=0",
      url,
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  child.stderr.on("data", (data) => {
    const text = String(data);
    if (/DevTools listening|ERROR:.*(gpu|vaapi)/i.test(text)) return;
    process.stderr.write(`[${label}] ${text}`);
  });
  child.on("exit", (code) => console.log(`${label} exited (${code})`));
  children.push(child);
  console.log(`${label}: pid ${child.pid} ${url}`);
  return child;
}

const base = `http://127.0.0.1:${port}/?room=${encodeURIComponent(room)}`;
if (n > 0) launch(`${base}&role=bots&n=${n}&run=${label}-${room}-${Date.now()}${botsQuery ? `&${botsQuery}` : ""}`, label);
if (senderQuery) {
  // Headless has no user to tap Start: the page clicks it itself with ?auto=1.
  setTimeout(() => launch(`${base}&role=sender&n=${n}&auto=1&${senderQuery}`, "sender"), 2000);
}
if (benchQuery) launch(`${base}&role=bench&auto=1&${benchQuery}`, "bench");

function stop() {
  for (const child of children) if (child.exitCode === null) child.kill("SIGTERM");
  setTimeout(() => {
    for (const profile of profiles) rmSync(profile, { recursive: true, force: true });
    process.exit(0);
  }, 1500);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
