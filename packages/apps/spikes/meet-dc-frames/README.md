# Spike #2567: camera frames over data channels (WebCodecs)

Not product code. A local harness to find out whether encoded video frames can travel over
data channels, relayed without a re-encode, instead of as WebRTC video tracks.

## What it does

- **Speaker** (`client/encoder.js`, `client/capture.js`)
  - Captures the camera:
    - Chrome: `MediaStreamTrackProcessor` on the main thread.
    - Safari: the same processor, in a worker.
    - Firefox: a hidden `<video>` with `requestVideoFrameCallback`.
  - Encodes once with `VideoEncoder`: one rung (default VP8 960×540, 1.2 Mbps), `L1T3` temporal layers, keyframes on demand.
- **Wire** (`client/wire.js`)
  - Each frame is split into pieces of at most 16 KB, each with a 28-byte header: seq, the frame it depends on, layer, capture time.
  - Each link has three negotiated data channels:
    - `vkey`: reliable and ordered, for keyframes;
    - `vdelta`: unordered with `maxRetransmits: 0`, for deltas;
    - `vctl`: JSON control (keyframe requests, clock pings).
- **Per-link rate control** (`client/link-out.js`)
  - Before each delta, the link compares its queue (`bufferedAmount`) with a budget of about 120 ms of what the link drained lately.
  - It drops T2 frames first, then T1. T0 goes only far over budget, because losing T0 costs a keyframe.
  - One encoded stream can thus reach different children at 30, 15 or 7.5 fps.
- **Relay** (`client/main.js`, `forward`): passes the same pieces on to its children and decodes them for itself. The tree is one level deep.
- **Viewer** (`client/receiver.js`, `client/render.js`)
  - Orders frames and checks that each one is decodable from its `ref`. A lost T0 asks for a keyframe.
  - Decodes with `VideoDecoder` and shows the frame at capture time + target.
  - The target is max(p90 of the video delay, the audio delay from the WebRTC receiver's stats). When video is the slower one, the audio `jitterBufferTarget` is raised. This is lip sync against the audio, which stays a WebRTC track.
  - Output goes into a track: `MediaStreamTrackGenerator` (Chrome), `VideoTrackGenerator` in a worker (Safari), or a canvas (Firefox).

The tile uses the app's class names, so the #2562 probe (`e2e/helpers/meet-latency.ts`,
barcode + beep) runs unchanged.

## Run

```bash
# 6 people (speaker, 2 relays, 3 viewers), steady + 10% loss + slow 250 kbps child + 2 s relay outage
node packages/apps/spikes/meet-dc-frames/measure.mjs
# variants
SYNC=0 SCENARIOS= node packages/apps/spikes/meet-dc-frames/measure.mjs        # raw video delay
CODEC=avc1.42001f node packages/apps/spikes/meet-dc-frames/measure.mjs        # H.264
node packages/apps/spikes/meet-dc-frames/safari.mjs viewer|relay|speaker      # real Safari via safaridriver
python3 packages/apps/spikes/meet-dc-frames/show.py packages/apps/spikes/meet-dc-frames/results/<file>.json
```

The runner stops if the Mac is not charging (`REQUIRE_AC=0` overrides). It needs Playwright from the
main checkout (`PLAYWRIGHT=<path to playwright/index.mjs>`). It runs one headless Chromium per
participant, so CPU per participant comes from CDP `SystemInfo.getProcessInfo`.

## Test hooks (`window.__dc`)

- `setLoss(rate, childId?)`: drop that share of delta pieces on my outgoing links.
- `setRate(kbps, childId?)`: a JS rate limiter on a link (a slow child on one Mac).
- `cut(ms)`: a relay stops passing frames on, then resumes.
- `snapshot()`: all counters.

## Second level (not built)

A relay's child can itself be a relay: `forward()` already sends to whoever lists this tab as parent.
What a second level would need:

- the planner to hand out grandchildren;
- a keyframe request that travels up more than one hop (each hop already throttles it to 1 per 300–500 ms);
- each relay's rate control works per link already, so a slow grandchild only thins its own link.

The cost per level is one more 16 KB-piece copy and roughly the measured ~0 ms of delay per hop.

## Probe (phase 1 and codec tests)

`probe/probe.html` is the browser check from phase 1 plus the codec tests. It covers:

- capture and display paths;
- data channels;
- WebCodecs support;
- paced decode;
- `mediaCapabilities`;
- whether an encoder is really hardware;
- PSNR against bitrate.

Serve the folder over HTTP and open it with `?auto=1&only=mediaCaps,pacedDecode,encodeHw,quality`. Results go to `POST /result`, so without the phase 1 server (kept outside the repo) they only appear on the page.

`probe/dual-encode.mjs` measures the speaker's CPU for one and for two encoders. It expects the probe page on `127.0.0.1:47567`.
