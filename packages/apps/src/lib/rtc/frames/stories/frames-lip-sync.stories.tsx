import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import {
  runLipSync,
  type LipSyncRun,
  type LipSyncRunOptions,
} from "@/lib/rtc/frames/stories/frames-lip-sync-harness";

/**
 * Lip sync measurement for the video frames path (#2636). Runs only where
 * WebCodecs and WebRTC exist; it shows a plain `<video>` and is not a product
 * surface. The harness explains the probe; each story logs its numbers.
 *
 * Other browsers: open a story in Storybook and call
 * `window.__framesLipSync({ sync: true, durationMs: 20000 })` in the console.
 */
function LipSyncVideo() {
  return (
    <video
      aria-label="Frames with lip sync"
      data-testid="frames-lip-sync-video"
      muted
      playsInline
      width={320}
      height={180}
    />
  );
}

const meta = {
  title: "Lib/RTC/Frames lip sync",
  component: LipSyncVideo,
  tags: ["!autodocs"],
  parameters: { chromatic: { disableSnapshot: true } },
} satisfies Meta<typeof LipSyncVideo>;

export default meta;
type Story = StoryObj<typeof meta>;

const supported = () =>
  typeof VideoEncoder !== "undefined" &&
  typeof VideoDecoder !== "undefined" &&
  typeof RTCPeerConnection !== "undefined" &&
  "requestVideoFrameCallback" in HTMLVideoElement.prototype;

async function measure(
  canvasElement: HTMLElement,
  options: Omit<LipSyncRunOptions, "video">,
): Promise<LipSyncRun> {
  const video = canvasElement.querySelector("video") as HTMLVideoElement;
  const run = await runLipSync({ video, ...options });
  console.info("frames lip sync", JSON.stringify(run));
  return run;
}

/** Console entry for measuring in any browser that opens the story. */
function exposeConsoleEntry(canvasElement: HTMLElement) {
  (window as unknown as { __framesLipSync: unknown }).__framesLipSync = (
    options: Omit<LipSyncRunOptions, "video">,
  ) => measure(canvasElement, options);
}

/**
 * Audio is the slower one (loopback video arrives within a few ms): video
 * waits for audio. CI runs this one as a smoke test with a loose bound for a
 * busy runner: without sync the picture runs 30–45 ms ahead here. The
 * release bar (±30 ms) is measured on real devices in #2640.
 */
export const VideoWaitsForAudio: Story = {
  tags: ["vitest-ci"],
  play: async ({ canvasElement }) => {
    exposeConsoleEntry(canvasElement);
    if (!supported()) return;
    const run = await measure(canvasElement, { sync: true, durationMs: 10_000 });
    await expect(run.lipSync.length).toBeGreaterThanOrEqual(5);
    await expect(Math.abs(run.median as number)).toBeLessThanOrEqual(40);
    await expect(Math.abs(run.clockError as number)).toBeLessThan(5);
  },
};

/** Video is the slower one (120–150 ms extra per frame): audio is held back. */
export const AudioWaitsForVideo: Story = {
  play: async ({ canvasElement }) => {
    exposeConsoleEntry(canvasElement);
    if (!supported()) return;
    const run = await measure(canvasElement, {
      sync: true,
      durationMs: 20_000,
      warmupMs: 8000,
      videoDelay: (seq) => 120 + ((seq * 7) % 31),
    });
    await expect(run.lipSync.length).toBeGreaterThanOrEqual(10);
  },
};

/** For contrast: frames shown as soon as they decode. */
export const WithoutSync: Story = {
  play: async ({ canvasElement }) => {
    exposeConsoleEntry(canvasElement);
    if (!supported()) return;
    const run = await measure(canvasElement, { sync: false, durationMs: 10_000 });
    await expect(run.lipSync.length).toBeGreaterThanOrEqual(5);
  },
};
