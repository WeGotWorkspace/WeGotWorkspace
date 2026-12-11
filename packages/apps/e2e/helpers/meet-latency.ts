// Glass-to-glass delay for the relay tree measurement (#2562). All tabs run on
// one machine and share one wall clock. A tab on another device (the Android
// phone of #2640) sets `window.__wgwClockOffsetMs` (its clock minus this
// machine's), and every time the probe draws or reads is moved onto this clock.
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
import type { BrowserContext, Page } from "@playwright/test";

const COLS = 8;
const ROWS = 5;

export type LatencySamples = { video: number[]; audio: number[] };

/** Before the page opens. The speaker gets the barcode camera and the beep microphone. */
export function latencyInit(speaker: boolean, fps = 30) {
  return async (context: BrowserContext): Promise<void> => {
    await context.addInitScript(
      ({ isSpeaker, cols, rows, fps }) => {
        if (!isSpeaker) return;
        const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async (constraints) => {
          const stream = new MediaStream();
          if (constraints?.video) {
            const camera = document.createElement("video");
            camera.muted = true;
            camera.srcObject = await original({ video: constraints.video });
            void camera.play();
            const canvas = document.createElement("canvas");
            canvas.width = 1280;
            canvas.height = 720;
            const g = canvas.getContext("2d") as CanvasRenderingContext2D;
            const cw = canvas.width / 2 / cols;
            const ch = canvas.height / 2 / rows;
            const draw = () => {
              if (camera.readyState >= 2) g.drawImage(camera, 0, 0, canvas.width, canvas.height);
              const ts =
                (Date.now() -
                  ((window as unknown as { __wgwClockOffsetMs?: number }).__wgwClockOffsetMs ??
                    0)) >>>
                0;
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
            setInterval(draw, Math.round(1000 / fps));
            for (const track of canvas.captureStream(fps).getVideoTracks()) stream.addTrack(track);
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
              const on =
                (Date.now() -
                  ((window as unknown as { __wgwClockOffsetMs?: number }).__wgwClockOffsetMs ??
                    0)) %
                  1000 <
                80;
              gain.gain.setValueAtTime(on ? 0.8 : 0, audio.currentTime);
            }, 2);
            for (const track of out.stream.getAudioTracks()) stream.addTrack(track);
          }
          if (stream.getTracks().length === 0) return original(constraints);
          return stream;
        };
      },
      { isSpeaker: speaker, cols: COLS, rows: ROWS, fps },
    );
  };
}

/** Start sampling `name`'s tile on this viewer. */
export async function startLatencyProbe(page: Page, name: string): Promise<void> {
  await page.evaluate(
    ({ who, cols, rows }) => {
      const samples = { video: [] as number[], audio: [] as number[] };
      const probe = { samples, stop: false };
      (window as unknown as { __latency: typeof probe }).__latency = probe;
      const offset = () =>
        (window as unknown as { __wgwClockOffsetMs?: number }).__wgwClockOffsetMs ?? 0;
      const tileVideo = () => {
        const tile = [...document.querySelectorAll(".meet-peer-tile")].find(
          (node) => node.querySelector(".meet-peer-tile__name")?.textContent?.trim() === who,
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
              const shownAt = performance.timeOrigin + meta.expectedDisplayTime - offset();
              const ts = decode(video);
              if (ts !== null) {
                const delay = ((Math.round(shownAt) >>> 0) - ts) >>> 0;
                if (delay < 5000) samples.video.push(delay);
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
        const now = Date.now() - offset();
        if (Math.sqrt(power / buffer.length) < 0.05) return;
        // An onset is the first loud read after 400 ms of quiet; the beep left at the whole second.
        if (now - loudAt > 400) samples.audio.push(now % 1000);
        loudAt = now;
      }, 10);
    },
    { who: name, cols: COLS, rows: ROWS },
  );
}

/** Stop sampling and return what was collected. */
export async function stopLatencyProbe(page: Page): Promise<LatencySamples> {
  return page.evaluate(() => {
    const probe = (window as unknown as { __latency?: { samples: LatencySamples; stop: boolean } })
      .__latency;
    if (!probe) return { video: [], audio: [] };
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
