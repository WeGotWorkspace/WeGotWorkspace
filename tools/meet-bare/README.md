# Meet bare lab (dev only)

A control test for Meet video without the app: plain HTML, one small module, one worker, a tiny Node
server. It answers "is this a phone or browser limit, or is it our code?" for #2959 (iPhone camera
drops while it sends frames) and #2961 (A06 encode too slow for frames). Nothing here is part of the
app build.

The encoder settings are copied from `packages/apps/src/lib/rtc/frames/` (`frames-tuning.ts`,
`frames-encoder.ts`, `frames-channels.ts`), not imported: VP9 `vp09.00.10.08` then VP8, `L1T3`
where supported, `latencyMode: "realtime"`, 30 fps, rungs 960x540 @ 1.2 Mbps, 640x360 @ 500 kbps,
320x180 @ 150 kbps, at most 2 frames queued in the encoder, 16 KiB pieces, deltas on an unordered
channel (id 2) and keys on an ordered one (id 3). Camera ask as in `meet-media-constraints.ts`
(1280x720, front). The capture path follows `frames-capture.ts`: `MediaStreamTrackProcessor` on the
page where it exists (Chrome), else a track clone read in the worker (Safari). Encode time is from
`encode()` to that frame's output, as the app's cost gate measures it (gate: p90 over 3 s above
13.3 ms). If those files change, update the copy.

## Files

| File | What |
|---|---|
| `server.mjs` | Serves the page, signaling (Server-Sent Events + POST), log upload to `out/<run>.jsonl` |
| `index.html`, `bare.js` | The page: `?role=sender`, `?role=bots`, `?role=bench` |
| `encoder-worker.js` | VideoEncoder per rung, encode times, mean luma of the camera frames |
| `bots.mjs` | Starts headless Chrome (one page with all receiving bots; optional sender or bench) |
| `summarize.mjs` | Markdown tables from a log |
| `queue.js` | `?role=queue`: the phone runs experiments one by one from `queues/<device>.json` (RTP, frames, receive tiles, codecs) and posts a summary per cell |
| `grid.js` | The phone call layout variant (`recv.ui: "grid"`): tile classes by visibility, out-of-view tiles stop their sender |
| `tile-worker.js`, `stamp-worker.js` | Canvas tiles off the main thread; RTP send-time stamps for latency |
| `matrix.mjs` | Writes a phone's queue cell by cell (one factor at a time, random order, drift baseline) and reads the results; `--phase receive\|routes\|grid2\|lean\|codec`, `--cool` waits for a cool phone, `--adb` reopens a stuck page |
| `ramp.mjs` | Peer-count ramp to a phone's break point, then a hold |
| `codecbits.js` | `?role=codecbits`: bits per codec at equal sharpness (luma PSNR) on the device's own camera clip, plus hardware encode/decode support |
| `screen.js`, `screen-run.mjs`, `make-screen-queue.mjs` | Screen-share bench on the Mac (Chrome window or Safari via safaridriver) |
| `a06-thermal.sh` | Phone temperature and thermal status log over adb |

Results of queue cells go to `results.*` in the `--results` folder, screen items to `screen-results.*`,
codec bits to `codecbits-results.*`. Queue files that `matrix.mjs` writes are gitignored.

The server listens on 127.0.0.1 only. A phone reaches it over `adb reverse tcp:5288 tcp:5288`, or
over a tunnel; the routes have no auth, so open a tunnel only for the run and stop it after.

## Roles

- `sender` (the phone): camera + mic over RTP to every bot (RTP video scaled to `rtpHeight`, default
  360, at 500 kbps, like grid tiles). Variants run one after another, `secs` each (default 300):
  1. RTP only.
  2. RTP + frames encoder at 960x540 to the first `fp` bots (default 3; their RTP video is inactive).
  3. Same at 320x180 @ 150 kbps (a starved encoder).
  4. Variant 2 + the encoder reads a track clone + send-budget churn (`setParameters`: viewers off
     and on, rungs down and up every 3 s, as #2936/#2944 do).
  5. Variant 4 + a second (small) rung encoder fed with `frame.clone()` + `applyConstraints` every 20 s.

  Every 250 ms it logs camera `readyState`/`muted`/`enabled`, the clone's state, frames the preview
  showed, frames into the encoder, encoder outputs, encode p50/p90, mean luma (black frames), and
  every 2 s the RTP `framesPerSecond` and quality limit per sender.
- `bots`: `n` receivers (bot1…botN) in one page; logs RTP decoded fps and frames fps per bot.
- `bench`: encode time per source, codec and rung, no peers. `srcs=camera,cpu-full,cpu-target`
  splits the cost: `camera` is the real path; `cpu-full` feeds CPU-memory frames at the camera's size
  (no camera readback, same scaling); `cpu-target` feeds frames already at the rung's size (the
  encode alone).

Query options: `room`, `run`, `tag`, `n`, `fp`, `secs`, `variants=1,2,3`, `codec`/`codecs`,
`rungs=r960,r640,r320`, `cam=1280x720`, `key` (keyframe every ms, default 2000: the app has no
fixed interval, keys come on request), `audio=0`, `stun=0`, `auto=1` (no Start tap).

## Run

```bash
node tools/meet-bare/server.mjs --port 5288
```

```bash
node tools/meet-bare/bots.mjs --port 5288 --room lab --n 9
```

- Mac reference: add `--sender "variants=1,2,3,4,5&secs=60&tag=mac"` (Chrome's fake camera).
- Android over USB: `adb reverse tcp:5288 tcp:5288`, open `http://localhost:5288/?role=bench`
  (or `?role=sender&room=lab&n=9`) in Chrome. Close other tabs that use the camera first: on the
  Samsung A06 a second tab with the camera gets a live, unmuted track with no frames.
- iPhone: Safari needs HTTPS, so run a tunnel to the port for the run only and never post its
  address anywhere. Media goes peer to peer, so the phone must reach the Mac (same Wi-Fi).

Logs land in `tools/meet-bare/out/` (ignored by git):

```bash
node tools/meet-bare/summarize.mjs tools/meet-bare/out/<run>.jsonl [tools/meet-bare/out/<bots run>.jsonl]
```

Stop the server and `bots.mjs` with Ctrl+C when done (bots.mjs stops its own Chrome processes).

## Screen-share bench (`?role=screen`)

Judges screen sharing apart from the camera. No camera, no peers: the page
draws a synthetic 1920x1080 screen (slides with 15 px text, a code block and a
scrolling pane; a new slide every 6 s; a barcode strip with the frame number)
and sends it inside the page, either over a loopback RTCPeerConnection pair
(the app's RTP share: contentHint, codec preference, maxBitrate,
maxFramerate, scale to the target height, maintain-resolution) or through
VideoEncoder → VideoDecoder with the link simulated at the item's bitrate.

Per item (`screen-results.csv` in the results folder): encode p50/p90, real
kbps, text PSNR (small-text area against the same frame drawn again: the
readability number), and slide-change arrival (first frame of the new slide,
and first frame within 1 dB of that slide's settled PSNR).

    node tools/meet-bare/make-screen-queue.mjs     # queues/mac-chrome.json + mac-safari.json
    node tools/meet-bare/server.mjs --results <folder>
    node tools/meet-bare/screen-run.mjs --browser chrome   # visible Chrome for Testing window
    node tools/meet-bare/screen-run.mjs --browser safari   # needs Develop › Allow Remote Automation

Bitrate at equal readability: read the sweep (300/600/1200/2500 kbps) per
codec and size, and compare the kbps each needs to reach the same text PSNR.
