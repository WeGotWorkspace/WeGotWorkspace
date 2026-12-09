import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import {
  runFramesDecode,
  type FramesDecodeRun,
} from "@/lib/rtc/frames/stories/frames-decode-harness";
import type { FramesRenderPath } from "@/lib/rtc/frames/frames-render";

/**
 * Browser test for the video frames decode path (#2633). Runs only where
 * WebCodecs exist (Storybook's Chromium); it shows a plain `<video>` and is
 * not a product surface.
 */
function DecodedVideo() {
  return (
    <video
      aria-label="Decoded frames"
      data-testid="frames-video"
      muted
      playsInline
      width={320}
      height={180}
    />
  );
}

const meta = {
  title: "Lib/RTC/Frames decode",
  component: DecodedVideo,
  tags: ["vitest-ci", "!autodocs"],
  parameters: { chromatic: { disableSnapshot: true } },
} satisfies Meta<typeof DecodedVideo>;

export default meta;
type Story = StoryObj<typeof meta>;

async function run(
  canvasElement: HTMLElement,
  path: FramesRenderPath,
  drop?: Parameters<typeof runFramesDecode>[0]["drop"],
): Promise<FramesDecodeRun> {
  const video = canvasElement.querySelector("video") as HTMLVideoElement;
  return runFramesDecode({ video, path, frames: 45, drop });
}

const hasWebCodecs = () =>
  typeof VideoEncoder !== "undefined" && typeof VideoDecoder !== "undefined";

/** Chrome's path: `MediaStreamTrackGenerator` on the main thread. */
export const MainThreadGenerator: Story = {
  play: async ({ canvasElement }) => {
    if (!hasWebCodecs() || !("MediaStreamTrackGenerator" in globalThis)) return;
    const result = await run(canvasElement, "generator-main");
    await expect(result.decoded).toBe(result.encoded);
    await expect(result.rendered).toBeGreaterThan(0);
    await expect(result.picture).toEqual({ width: 320, height: 180 });
  },
};

/** Firefox's path: a canvas and `captureStream()`. */
export const CanvasCapture: Story = {
  play: async ({ canvasElement }) => {
    if (!hasWebCodecs()) return;
    const result = await run(canvasElement, "canvas");
    await expect(result.decoded).toBe(result.encoded);
    await expect(result.rendered).toBe(result.decoded);
    await expect(result.picture).toEqual({ width: 320, height: 180 });
  },
};

/** Lost T2 and T1 frames: only what depends on them is skipped, and no keyframe is asked for. */
export const LostUpperLayers: Story = {
  play: async ({ canvasElement }) => {
    if (!hasWebCodecs() || !("MediaStreamTrackGenerator" in globalThis)) return;
    const result = await run(canvasElement, "generator-main", (seq, layer) => {
      return (layer === 2 && seq % 8 === 1) || (layer === 1 && seq === 10);
    });
    await expect(result.lost).toBeGreaterThan(0);
    await expect(result.skipped[0]).toBe(0);
    // Only the announce asked for a keyframe.
    await expect(result.keyAsks).toBe(1);
    await expect(result.skipped[2]).toBeGreaterThan(0);
    await expect(result.decoded).toBe(result.encoded - result.lost - result.skipped[2]);
    await expect(result.picture).toEqual({ width: 320, height: 180 });
  },
};

/** A lost T0: the receiver asks for a keyframe and the picture comes back. */
export const LostBaseLayer: Story = {
  play: async ({ canvasElement }) => {
    if (!hasWebCodecs() || !("MediaStreamTrackGenerator" in globalThis)) return;
    const result = await run(canvasElement, "generator-main", (seq, layer) => {
      return layer === 0 && seq === 12;
    });
    await expect(result.keyAsks).toBeGreaterThanOrEqual(2);
    await expect(result.skipped[0]).toBeGreaterThan(0);
    // Decoding resumed after the asked-for keyframe.
    await expect(result.decoded).toBeGreaterThan(result.encoded - 12);
    await expect(result.picture).toEqual({ width: 320, height: 180 });
  },
};
