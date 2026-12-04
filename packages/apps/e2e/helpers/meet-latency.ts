// Glass-to-glass delay for the relay tree measurement (#2562). All tabs run on
// one machine and share one wall clock.
//
// The speaker's camera is a canvas: Chromium's own fake camera picture, with
// the wall clock drawn as a barcode over its top-left quarter on every frame
// (32 bits of `Date.now()` and an 8-bit checksum, 8 × 5 cells). The rest of
// the picture keeps the usual encoder load.
// A viewer decodes the barcode on every third frame its tile presents
// (`requestVideoFrameCallback`), so one sample is the time from drawing to
// display. The speaker's microphone is a tone that sounds for 80 ms at every
// whole second; a viewer reads the speaker's audio track every 10 ms and marks
// each beep. Audio time is taken where Web Audio sees it, without the sound
// card's own output delay. Lip sync is a viewer's video delay minus its audio
// delay: below zero, video arrives before audio.
//
// Picture quality (#2566): with `pattern`, the speaker's camera is a test
// picture drawn from the clock instead of Chromium's fake camera. A viewer
// that reads a barcode can draw the same picture again for that time and
// compare the lower half of its tile with it (luma PSNR, about once a
// second). Both pictures are scaled to the decoded size by the canvas, while
// the speaker's encoder scales with its own filter, so the number is lower
// than a codec PSNR; it is meant for comparing paths in the same run.
import type { BrowserContext, Page } from "@playwright/test";

const COLS = 8;
const ROWS = 5;

export type LatencySamples = { video: number[]; audio: number[]; psnr: number[] };

/**
 * The test picture for time `ts` (ms): moving stripes, circles and text, so
 * the encoder has detail and motion. Defined on `window.__wgwPattern` by an
 * init script, so the speaker and every viewer draw the same thing.
 */
const PATTERN_SCRIPT = `window.__wgwPattern = function (g, ts, w, h) {
  var t = ts / 1000;
  var stripes = 16;
  var sw = w / stripes;
  var shift = (t * 60) % sw;
  for (var i = -1; i < stripes; i += 1) {
    g.fillStyle = "hsl(" + ((i * 22 + t * 40) % 360) + ",60%,50%)";
    g.fillRect(i * sw + shift, 0, sw + 1, h);
  }
  for (var c = 0; c < 6; c += 1) {
    g.fillStyle = "hsl(" + ((c * 60 + t * 25) % 360) + ",80%,35%)";
    g.beginPath();
    g.arc(w * (0.5 + 0.4 * Math.sin(t * 0.7 + c)), h * (0.5 + 0.4 * Math.cos(t * 0.9 + c * 1.3)),
      h * 0.08, 0, Math.PI * 2);
    g.fill();
  }
  g.fillStyle = "#111";
  g.font = Math.round(h / 20) + "px sans-serif";
  for (var l = 0; l < 6; l += 1) {
    var x = ((t * 40 + l * 97) % (w / 2)) - w / 4;
    g.fillText("Relay quality 0123456789 ABCDEFGHIJ abcdefghij", x, h * (0.55 + l * 0.075));
  }
};`;

/**
 * Before the page opens. The speaker gets the barcode camera and the beep
 * microphone; with `pattern`, its camera shows the test picture. With
 * `quietViewers`, everyone else gets a still, tiny camera: viewers turn their
 * camera off once they are in, and at 15 people the joins alone (every
 * camera sent to every peer) would overload one machine.
 */
export function latencyInit(
  speaker: boolean,
  options: { pattern?: boolean; quietViewers?: boolean } = {},
) {
  return async (context: BrowserContext): Promise<void> => {
    if (options.pattern) await context.addInitScript({ content: PATTERN_SCRIPT });
    await context.addInitScript(
      ({ isSpeaker, cols, rows, pattern, quietViewers }) => {
        const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        if (!isSpeaker) {
          if (!quietViewers) return;
          navigator.mediaDevices.getUserMedia = async (constraints) => {
            if (!constraints?.video) return original(constraints);
            const stream = constraints.audio
              ? await original({ audio: constraints.audio })
              : new MediaStream();
            const still = document.createElement("canvas");
            still.width = 160;
            still.height = 90;
            const g = still.getContext("2d") as CanvasRenderingContext2D;
            g.fillStyle = "#345";
            g.fillRect(0, 0, still.width, still.height);
            for (const track of still.captureStream(1).getVideoTracks()) stream.addTrack(track);
            return stream;
          };
          return;
        }
        navigator.mediaDevices.getUserMedia = async (constraints) => {
          const stream = new MediaStream();
          if (constraints?.video) {
            const camera = document.createElement("video");
            camera.muted = true;
            if (!pattern) {
              camera.srcObject = await original({ video: constraints.video });
              void camera.play();
            }
            const drawPattern = (
              window as unknown as {
                __wgwPattern?: (
                  g: CanvasRenderingContext2D,
                  ts: number,
                  w: number,
                  h: number,
                ) => void;
              }
            ).__wgwPattern;
            const canvas = document.createElement("canvas");
            canvas.width = 1280;
            canvas.height = 720;
            const g = canvas.getContext("2d") as CanvasRenderingContext2D;
            const cw = canvas.width / 2 / cols;
            const ch = canvas.height / 2 / rows;
            const draw = () => {
              const ts = Date.now() >>> 0;
              if (pattern && drawPattern) drawPattern(g, ts, canvas.width, canvas.height);
              else if (camera.readyState >= 2) {
                g.drawImage(camera, 0, 0, canvas.width, canvas.height);
              }
              const bytes = [ts >>> 24, (ts >>> 16) & 255, (ts >>> 8) & 255, ts & 255];
              const sum = bytes.reduce((a, b) => a + b, 0) & 255;
              const bits: number[] = [];
              for (const byte of [...bytes, sum]) {
                for (let bit = 7; bit >= 0; bit -= 1) bits.push((byte >> bit) & 1);
              }
              bits.forEach((bit, index) => {
                g.fillStyle = bit ? "#fff" : "#000";
                g.fillRect((index % cols) * cw, Math.floor(index / cols) * ch, cw, ch);
              });
            };
            draw();
            setInterval(draw, 33);
            for (const track of canvas.captureStream(30).getVideoTracks()) stream.addTrack(track);
          }
          if (constraints?.audio) {
            const audio = new AudioContext();
            void audio.resume();
            const tone = audio.createOscillator();
            tone.frequency.value = 880;
            const gain = audio.createGain();
            gain.gain.value = 0;
            const out = audio.createMediaStreamDestination();
            tone.connect(gain).connect(out);
            tone.start();
            setInterval(() => {
              const on = Date.now() % 1000 < 80;
              gain.gain.setValueAtTime(on ? 0.8 : 0, audio.currentTime);
            }, 2);
            for (const track of out.stream.getAudioTracks()) stream.addTrack(track);
          }
          if (stream.getTracks().length === 0) return original(constraints);
          return stream;
        };
      },
      {
        isSpeaker: speaker,
        cols: COLS,
        rows: ROWS,
        pattern: options.pattern === true,
        quietViewers: options.quietViewers === true,
      },
    );
  };
}

/**
 * Start sampling `name`'s tile on this viewer. With `psnr`, the speaker must
 * show the test picture (`latencyInit(true, { pattern: true })`).
 */
export async function startLatencyProbe(
  page: Page,
  name: string,
  options: { psnr?: boolean } = {},
): Promise<void> {
  await page.evaluate(
    ({ who, cols, rows, psnr }) => {
      const samples = { video: [] as number[], audio: [] as number[], psnr: [] as number[] };
      const probe = { samples, stop: false };
      (window as unknown as { __latency: typeof probe }).__latency = probe;
      const tileVideo = () => {
        const tile = [...document.querySelectorAll(".meet-peer-tile")].find((node) =>
          node.querySelector(".meet-peer-tile__name")?.textContent?.includes(who),
        );
        return tile?.querySelector<HTMLVideoElement>(".meet-peer-tile__media:not(.sr-only) video");
      };
      // The barcode fills the frame's top-left quarter: 10 × 10 px per cell at this size.
      const canvas = document.createElement("canvas");
      canvas.width = cols * 20;
      canvas.height = rows * 20;
      const g = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
      const decode = (video: HTMLVideoElement): number | null => {
        g.drawImage(video, 0, 0, canvas.width, canvas.height);
        const { data } = g.getImageData(0, 0, cols * 10, rows * 10);
        const bytes = [0, 0, 0, 0, 0];
        for (let index = 0; index < cols * rows; index += 1) {
          const x = (index % cols) * 10 + 5;
          const y = Math.floor(index / cols) * 10 + 5;
          const at = (y * cols * 10 + x) * 4;
          const luma = 0.299 * data[at]! + 0.587 * data[at + 1]! + 0.114 * data[at + 2]!;
          const byte = Math.floor(index / 8);
          bytes[byte] = (bytes[byte]! << 1) | (luma > 128 ? 1 : 0);
        }
        const sum = (bytes[0]! + bytes[1]! + bytes[2]! + bytes[3]!) & 255;
        if (sum !== bytes[4]) return null;
        return ((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>> 0;
      };
      // Quality: draw the test picture for the decoded time at the tile's decoded size and
      // compare the lower half (the barcode sits in the top-left quarter).
      const drawPattern = (
        window as unknown as {
          __wgwPattern?: (g: CanvasRenderingContext2D, ts: number, w: number, h: number) => void;
        }
      ).__wgwPattern;
      const full = document.createElement("canvas");
      full.width = 1280;
      full.height = 720;
      const fullG = full.getContext("2d") as CanvasRenderingContext2D;
      const got = document.createElement("canvas");
      const gotG = got.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
      const ref = document.createElement("canvas");
      const refG = ref.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
      let lastPsnr = 0;
      const quality = (video: HTMLVideoElement, ts: number): number | null => {
        const w = video.videoWidth;
        const h = video.videoHeight;
        if (!drawPattern || w < 16 || h < 16) return null;
        drawPattern(fullG, ts, full.width, full.height);
        for (const c of [got, ref]) {
          if (c.width !== w) c.width = w;
          if (c.height !== h) c.height = h;
        }
        gotG.drawImage(video, 0, 0, w, h);
        refG.drawImage(full, 0, 0, w, h);
        const top = Math.floor(h / 2);
        const a = gotG.getImageData(0, top, w, h - top).data;
        const b = refG.getImageData(0, top, w, h - top).data;
        let sum = 0;
        for (let at = 0; at < a.length; at += 4) {
          const ya = 0.299 * a[at]! + 0.587 * a[at + 1]! + 0.114 * a[at + 2]!;
          const yb = 0.299 * b[at]! + 0.587 * b[at + 1]! + 0.114 * b[at + 2]!;
          sum += (ya - yb) * (ya - yb);
        }
        const mse = sum / (a.length / 4);
        return mse === 0 ? 99 : 10 * Math.log10((255 * 255) / mse);
      };
      // Video: a sample on every third presented frame (a readback per frame in ten tabs
      // would load the machine being measured). A tile re-render swaps the element, so
      // re-arm; an older chain stops when a newer one starts.
      let armed: HTMLVideoElement | null = null;
      let lastCallback = 0;
      let chain = 0;
      let frame = 0;
      const arm = () => {
        const video = tileVideo();
        if (!video || probe.stop) return;
        armed = video;
        chain += 1;
        const mine = chain;
        const next = () =>
          video.requestVideoFrameCallback((_now, meta) => {
            if (probe.stop || mine !== chain) return;
            lastCallback = Date.now();
            frame += 1;
            if (frame % 3 === 0) {
              const shownAt = performance.timeOrigin + meta.expectedDisplayTime;
              const ts = decode(video);
              if (ts !== null) {
                const delay = ((Math.round(shownAt) >>> 0) - ts) >>> 0;
                if (delay < 5000) samples.video.push(delay);
                if (psnr && Date.now() - lastPsnr >= 1000) {
                  lastPsnr = Date.now();
                  const value = quality(video, ts);
                  if (value !== null) samples.psnr.push(Math.round(value * 10) / 10);
                }
              }
            }
            next();
          });
        next();
      };
      arm();
      const watchdog = setInterval(() => {
        if (probe.stop) return clearInterval(watchdog);
        if (Date.now() - lastCallback > 500 || armed !== tileVideo()) arm();
      }, 250);
      // Audio: the onset of each beep in the speaker's own audio track.
      const track = (tileVideo()?.srcObject as MediaStream | null)?.getAudioTracks()[0];
      if (!track) return;
      const audio = new AudioContext();
      void audio.resume();
      const analyser = audio.createAnalyser();
      analyser.fftSize = 256;
      audio.createMediaStreamSource(new MediaStream([track])).connect(analyser);
      const buffer = new Float32Array(analyser.fftSize);
      let loudAt = 0;
      const poll = setInterval(() => {
        if (probe.stop) {
          clearInterval(poll);
          void audio.close();
          return;
        }
        analyser.getFloatTimeDomainData(buffer);
        let power = 0;
        for (const value of buffer) power += value * value;
        const now = Date.now();
        if (Math.sqrt(power / buffer.length) < 0.05) return;
        // An onset is the first loud read after 400 ms of quiet; the beep left at the whole second.
        if (now - loudAt > 400) samples.audio.push(now % 1000);
        loudAt = now;
      }, 10);
    },
    { who: name, cols: COLS, rows: ROWS, psnr: options.psnr === true },
  );
}

/** Stop sampling and return what was collected. */
export async function stopLatencyProbe(page: Page): Promise<LatencySamples> {
  return page.evaluate(() => {
    const probe = (window as unknown as { __latency?: { samples: LatencySamples; stop: boolean } })
      .__latency;
    if (!probe) return { video: [], audio: [], psnr: [] };
    probe.stop = true;
    return probe.samples;
  });
}

export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] as number;
}
