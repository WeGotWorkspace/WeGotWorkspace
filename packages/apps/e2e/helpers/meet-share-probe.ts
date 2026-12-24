// Shared by the frames share spec (#2639): a fake screen to share, and a probe
// on a viewer that times every frame it shows and reads the send time back
// out of the picture, plus OCR of the shared text and main-thread CPU.
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import type { CDPSession, Page } from "@playwright/test";

/** The fake screen: 1920×1080 and a bar of 32 blocks of 24 px near the bottom. */
const SCREEN = { width: 1920, height: 1080, barX: 24, barY: 1040, block: 24, bits: 32 };

type ShareWindow = {
  __share?: { mode: "move" | "still"; top: number; rows: number; lines: string[] };
};

/**
 * Replace getDisplayMedia on `page` with a canvas: lines of 16 px monospace
 * text (a document), and a bar that encodes `Date.now()` (low 32 bits) when the
 * picture was drawn. "move" scrolls 60 px/s and redraws 30 times a second;
 * "still" snaps to a whole line, draws once and then never again, so the
 * capture yields no frames (a still screen).
 */
export async function fakeScreen(page: Page): Promise<void> {
  await page.evaluate((screen) => {
    const w = window as unknown as ShareWindow;
    const words = (
      "plan budget quarter revenue margin forecast release milestone review owner status risk " +
      "issue merge deploy cache latency bandwidth meeting agenda notes decision action team " +
      "design layout screen presenter camera encoder decoder bitrate framerate resolution " +
      "readable table column value total average median sample result report summary customer " +
      "invoice payment contract sprint backlog roadmap"
    ).split(" ");
    let seed = 2639;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const lines: string[] = [];
    for (let line = 0; line < 400; line += 1) {
      const count = 6 + Math.floor(random() * 8);
      const parts: string[] = [];
      for (let k = 0; k < count; k += 1) {
        parts.push(
          random() < 0.18
            ? String(Math.floor(random() * 90000 + 1000))
            : (words[Math.floor(random() * words.length)] as string),
        );
      }
      lines.push(parts.join(" "));
    }
    const lineHeight = 22;
    const top = 70;
    const rows = Math.floor((screen.barY - 20 - top) / lineHeight);
    const share = { mode: "move" as "move" | "still", top: 0, rows, lines };
    w.__share = share;
    let px = 0;
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = document.createElement("canvas");
      canvas.width = screen.width;
      canvas.height = screen.height;
      const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
      const draw = () => {
        ctx.fillStyle = "#fbfbf8";
        ctx.fillRect(0, 0, screen.width, screen.height);
        ctx.fillStyle = "#1c1c1c";
        ctx.font = "bold 26px Helvetica, Arial, sans-serif";
        ctx.fillText("Quarterly review, shared notes", 24, 40);
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, top - 4, screen.width, rows * lineHeight + 8);
        ctx.clip();
        ctx.font = "16px Menlo, monospace";
        const first = Math.floor(px / lineHeight);
        const shift = px % lineHeight;
        share.top = first;
        for (let row = 0; row <= rows; row += 1) {
          const index = first + row;
          const text = `${String(index + 1).padStart(3, " ")}  ${lines[index % lines.length]}`;
          ctx.fillText(text, 24, top + row * lineHeight + 14 - shift);
        }
        ctx.restore();
        const now = Date.now() % 4294967296;
        for (let bit = 0; bit < screen.bits; bit += 1) {
          const on = Math.floor(now / 2 ** (screen.bits - 1 - bit)) % 2 === 1;
          ctx.fillStyle = on ? "#000" : "#fff";
          ctx.fillRect(screen.barX + bit * screen.block, screen.barY, screen.block, screen.block);
        }
      };
      let drawnStill = false;
      window.setInterval(() => {
        if (share.mode === "move") {
          drawnStill = false;
          px += 2;
          draw();
        } else if (!drawnStill) {
          drawnStill = true;
          px = Math.round(px / lineHeight) * lineHeight;
          draw();
        }
      }, 33);
      draw();
      return canvas.captureStream();
    };
  }, SCREEN);
}

/** Switch the fake screen between scrolling and still. */
export async function screenMode(page: Page, mode: "move" | "still"): Promise<void> {
  await page.evaluate((next) => {
    const share = (window as unknown as ShareWindow).__share;
    if (share) share.mode = next;
  }, mode);
}

type ProbeWindow = {
  __probe?: { frames: number[]; delays: Array<[number, number]>; timer: number; stop: boolean };
};

/**
 * On a viewer: time every frame `name`'s tile shows (requestVideoFrameCallback,
 * across element and track swaps) and read the bar, for the delay from the
 * presenter's canvas to this screen. One machine, one clock.
 */
export async function startShareProbe(page: Page, name: string): Promise<void> {
  await page.evaluate(
    ({ who, screen }) => {
      const w = window as unknown as ProbeWindow;
      if (w.__probe) {
        w.__probe.stop = true;
        clearInterval(w.__probe.timer);
      }
      const probe = {
        frames: [] as number[],
        delays: [] as Array<[number, number]>,
        timer: 0,
        stop: false,
      };
      w.__probe = probe;
      const bar = document.createElement("canvas");
      bar.width = screen.bits * screen.block;
      bar.height = screen.block;
      const ctx = bar.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
      let current: HTMLVideoElement | null = null;
      const find = () => {
        const tile = [...document.querySelectorAll(".meet-peer-tile")].find(
          (node) =>
            node.querySelector(".meet-peer-tile__name")?.textContent?.includes(who) ?? false,
        );
        return (
          tile?.querySelector<HTMLVideoElement>(".meet-peer-tile__media:not(.sr-only) video") ??
          null
        );
      };
      const read = (video: HTMLVideoElement): number | null => {
        const sx = video.videoWidth / screen.width;
        const sy = video.videoHeight / screen.height;
        if (!sx || !sy) return null;
        ctx.drawImage(
          video,
          screen.barX * sx,
          screen.barY * sy,
          screen.bits * screen.block * sx,
          screen.block * sy,
          0,
          0,
          bar.width,
          bar.height,
        );
        const data = ctx.getImageData(0, 0, bar.width, bar.height).data;
        let value = 0;
        for (let bit = 0; bit < screen.bits; bit += 1) {
          const x = bit * screen.block + (screen.block >> 1);
          const at = ((screen.block >> 1) * bar.width + x) * 4;
          const light = ((data[at] ?? 0) + (data[at + 1] ?? 0) + (data[at + 2] ?? 0)) / 3;
          value = value * 2 + (light < 128 ? 1 : 0);
        }
        return value;
      };
      const watch = (video: HTMLVideoElement) => {
        const onFrame = () => {
          if (probe.stop || video !== current) return;
          const shownAt = Date.now() % 4294967296;
          probe.frames.push(performance.now());
          const sent = read(video);
          if (sent !== null) {
            let delay = shownAt - sent;
            if (delay < -2147483648) delay += 4294967296;
            if (delay >= 0 && delay < 10_000) probe.delays.push([performance.now(), delay]);
          }
          video.requestVideoFrameCallback(onFrame);
        };
        video.requestVideoFrameCallback(onFrame);
      };
      probe.timer = window.setInterval(() => {
        const video = find();
        if (video && video !== current) {
          current = video;
          watch(video);
        }
      }, 100);
    },
    { who: name, screen: SCREEN },
  );
}

export type ShareReport = {
  fps: number;
  longestMs: number;
  freezes: number;
  delayP50Ms: number | null;
  delayP90Ms: number | null;
  delayMaxMs: number | null;
  delaySamples: number;
};

/** What the probe saw between `from` and now (page `performance.now()`). */
export async function shareReport(page: Page, from: number): Promise<ShareReport> {
  return page.evaluate((start) => {
    const probe = (window as unknown as ProbeWindow).__probe ?? { frames: [], delays: [] };
    const end = performance.now();
    const frames = probe.frames.filter((at) => at >= start);
    const gaps: number[] = [];
    let previous = start;
    for (const at of frames) {
      gaps.push(at - previous);
      previous = at;
    }
    gaps.push(end - previous);
    const delays = probe.delays
      .filter(([at]) => at >= start)
      .map(([, delay]) => delay)
      .sort((a, b) => a - b);
    const pick = (share: number) =>
      delays.length ? Math.round(delays[Math.floor((delays.length - 1) * share)] as number) : null;
    return {
      fps: Math.round((frames.length / Math.max(0.001, (end - start) / 1000)) * 10) / 10,
      longestMs: Math.round(Math.max(0, ...gaps)),
      freezes: gaps.filter((gap) => gap >= 500).length,
      delayP50Ms: pick(0.5),
      delayP90Ms: pick(0.9),
      delayMaxMs: pick(1),
      delaySamples: delays.length,
    };
  }, from);
}

export type ReadableReport = {
  width: number;
  height: number;
  expectedWords: number;
  recallPct: number | null;
  file: string;
};

/**
 * Save the frame `name`'s tile shows on `viewer` as a PNG at its own size and
 * OCR it with tesseract (null recall without tesseract): the share of the
 * words on the presenter's screen that come back. Call while the screen is still.
 */
export async function readableText(
  viewer: Page,
  presenter: Page,
  name: string,
  file: string,
): Promise<ReadableReport> {
  const shot = await viewer.evaluate((who) => {
    const tile = [...document.querySelectorAll(".meet-peer-tile")].find(
      (node) => node.querySelector(".meet-peer-tile__name")?.textContent?.includes(who) ?? false,
    );
    const video = tile?.querySelector<HTMLVideoElement>(
      ".meet-peer-tile__media:not(.sr-only) video",
    );
    if (!video?.videoWidth) return null;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0);
    return { width: canvas.width, height: canvas.height, png: canvas.toDataURL("image/png") };
  }, name);
  if (!shot) throw new Error(`no video for ${name} to read`);
  writeFileSync(file, Buffer.from(shot.png.split(",")[1] as string, "base64"));
  const share = await presenter.evaluate(() => (window as unknown as ShareWindow).__share ?? null);
  if (!share) throw new Error("no fake screen on the presenter");
  const expected = new Map<string, number>();
  let expectedWords = 0;
  for (let row = 0; row < share.rows; row += 1) {
    for (const word of (share.lines[(share.top + row) % share.lines.length] as string).split(" ")) {
      if (word.length < 3) continue;
      expected.set(word, (expected.get(word) ?? 0) + 1);
      expectedWords += 1;
    }
  }
  const tesseract = [
    "/opt/homebrew/bin/tesseract",
    "/usr/local/bin/tesseract",
    "/usr/bin/tesseract",
  ]
    .filter((bin) => existsSync(bin))
    .at(0);
  let recallPct: number | null = null;
  if (tesseract) {
    const text = execFileSync(tesseract, [file, "stdout", "--psm", "6"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    let hits = 0;
    for (const word of text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []) {
      const left = expected.get(word) ?? 0;
      if (left > 0) {
        hits += 1;
        expected.set(word, left - 1);
      }
    }
    recallPct = Math.round((100 * hits) / Math.max(1, expectedWords));
  }
  return { width: shot.width, height: shot.height, expectedWords, recallPct, file };
}

/** Main-thread busy time of a page: call `rate()` twice for ms of work per second between. */
export async function mainThread(page: Page): Promise<{ rate: () => Promise<number> }> {
  const cdp: CDPSession = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const read = async () => {
    const { metrics } = await cdp.send("Performance.getMetrics");
    return {
      busy: metrics.find((metric) => metric.name === "TaskDuration")?.value ?? 0,
      at: Date.now(),
    };
  };
  let last = await read();
  return {
    rate: async () => {
      const next = await read();
      const msPerS = ((next.busy - last.busy) * 1000) / Math.max(0.001, (next.at - last.at) / 1000);
      last = next;
      return Math.round(msPerS);
    },
  };
}
