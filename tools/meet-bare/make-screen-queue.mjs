#!/usr/bin/env node
// Writes the screen-share queues (queues/mac-chrome.json, queues/mac-safari.json).
// Dev only. Items, 30 s each, all with the app's text mode unless stated:
// 1. Bitrate sweep: path rtp/frames × VP9/VP8/H.264 × 1080p/720p ×
//    300/600/1200/2500 kbps at 8 fps (the app's text-mode rate), contentHint "detail".
// 2. Frame rate: 5 and 15 fps at 720p, 1200 kbps.
// 3. Content hint: "" / "text" / "motion" next to "detail" (RTP, 720p, 1200 kbps).
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const items = [];
const add = (item) => items.push({ lab: 3, secs: 30, slideEveryS: 6, scrollPxS: 60, ...item });
for (const path of ["rtp", "frames"]) {
  for (const codec of ["vp9", "vp8", "h264"]) {
    for (const height of [1080, 720]) {
      for (const kbps of [300, 600, 1200, 2500]) {
        add({ id: `scr-${path}-${codec}-${height}p-8fps-${kbps}k`, path, codec, height, fps: 8, kbps, hint: "detail" });
      }
    }
  }
}
for (const path of ["rtp", "frames"]) {
  for (const codec of ["vp9", "vp8", "h264"]) {
    for (const fps of [5, 15]) add({ id: `scr-${path}-${codec}-720p-${fps}fps-1200k`, path, codec, height: 720, fps, kbps: 1200, hint: "detail" });
  }
}
for (const codec of ["vp9", "h264"]) {
  for (const hint of ["", "text", "motion"]) {
    add({ id: `scr-rtp-${codec}-720p-8fps-1200k-hint-${hint || "none"}`, path: "rtp", codec, height: 720, fps: 8, kbps: 1200, hint });
  }
}
for (const device of ["mac-chrome", "mac-safari"]) {
  writeFileSync(join(here, "queues", `${device}.json`), JSON.stringify(items, null, 2) + "\n");
}
console.log(`${items.length} items per browser`);
