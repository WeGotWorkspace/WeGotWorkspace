#!/usr/bin/env node
// Open the screen-share bench (?role=screen) in a real browser window on this
// Mac. Dev only. It pulls its items from queues/<device>.json on the lab server.
// Chrome: a visible (not headless) Chrome for Testing window with its own
// profile, so the GPU and hardware encoders are as in a normal Chrome.
// Safari: through safaridriver (Develop › Allow Remote Automation must be on).
// Stops only what it started on Ctrl+C / SIGTERM.
//
// Usage: node tools/meet-bare/screen-run.mjs --browser chrome|safari [--port 5288]
//          [--device mac-chrome] [--chrome <path to Chrome binary>]
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const browser = arg("--browser", "chrome");
const port = Number(arg("--port", 5288));
const device = arg("--device", `mac-${browser}`);
const url = `http://127.0.0.1:${port}/?role=screen&device=${device}&tag=${device}`;

function findChrome() {
  const explicit = arg("--chrome", process.env.MEET_BARE_CHROME);
  if (explicit) return explicit;
  const cache = join(homedir(), "Library/Caches/ms-playwright");
  const builds = existsSync(cache)
    ? readdirSync(cache).filter((name) => /^chromium-\d+$/.test(name)).sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]))
    : [];
  for (const build of builds) {
    const path = join(cache, build, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
    if (existsSync(path)) return path;
  }
  throw new Error("No Chrome for Testing found: pass --chrome or MEET_BARE_CHROME");
}

let stop = async () => {};
if (browser === "chrome") {
  const profile = mkdtempSync(join(tmpdir(), "meet-bare-screen-"));
  const child = spawn(
    findChrome(),
    [
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--autoplay-policy=no-user-gesture-required",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
      "--window-size=900,700",
      url,
    ],
    { stdio: "ignore" },
  );
  console.log(`chrome pid ${child.pid} ${url}`);
  child.on("exit", (code) => {
    console.log(`chrome exited (${code})`);
    rmSync(profile, { recursive: true, force: true });
    process.exit(0);
  });
  stop = async () => child.kill("SIGTERM");
} else if (browser === "safari") {
  const driverPort = 4455;
  const driver = spawn("safaridriver", ["-p", String(driverPort)], { stdio: "ignore" });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const base = `http://127.0.0.1:${driverPort}`;
  const session = await (
    await fetch(`${base}/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ capabilities: { alwaysMatch: { browserName: "safari" } } }),
    })
  ).json();
  const id = session.value?.sessionId;
  if (!id) throw new Error(`safaridriver: ${JSON.stringify(session).slice(0, 300)}`);
  await fetch(`${base}/session/${id}/url`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url }) });
  console.log(`safari session ${id} ${url}`);
  stop = async () => {
    await fetch(`${base}/session/${id}`, { method: "DELETE" }).catch(() => {});
    driver.kill("SIGTERM");
  };
} else {
  throw new Error("--browser chrome|safari");
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    await stop();
    process.exit(0);
  });
}
setInterval(() => {}, 1 << 30);
